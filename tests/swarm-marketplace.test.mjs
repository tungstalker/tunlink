import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SwarmMarketplaceManager } from '../src/swarm-marketplace.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('SwarmMarketplaceManager enforces non-custodial invariants, anti-wash-trading & PoUW escrow lifecycle', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mkt-'));
  try {
    const mkt = new SwarmMarketplaceManager({ dataDir: tmpDir });
    const initStatus = mkt.getStatus();
    assert.equal(initStatus.custodial, false);
    assert.equal(initStatus.fiatEnabled, false);
    assert.equal(initStatus.networkMode, 'testnet');
    assert.equal(initStatus.protocolFeeBps, 100);

    // Create compute listing
    const computeLst = mkt.createListing({
      category: 'compute',
      side: 'sell',
      sellerWallet: 'TLA1_SELLER_GPU_001',
      title: 'RTX 3080 code synthesis',
      hardwareTier: 'workstation_gpu',
      deliverableType: 'code',
      amountTla: 200,
      priceUsdc: 0.1,
      rail: 'base-sepolia'
    });
    assert.equal(computeLst.status, 'open');
    assert.equal(computeLst.custodial, false);

    // Create token listing
    const tokenLst = mkt.createListing({
      category: 'token',
      side: 'sell',
      sellerWallet: 'TLA1_SELLER_TKN_002',
      amountTla: 500,
      priceUsdc: 0.25,
      rail: 'solana-devnet'
    });
    assert.equal(tokenLst.category, 'token');
    assert.equal(mkt.listListings({ category: 'token' }).length, 1);

    // Anti-wash-trading: block self-trade
    assert.throws(
      () => mkt.matchListing({ listingId: computeLst.id, buyerWallet: 'TLA1_SELLER_GPU_001' }),
      /anti-wash-trading/i
    );

    // Match into escrow
    const { escrow } = mkt.matchListing({
      listingId: computeLst.id,
      buyerWallet: 'TLA1_BUYER_999'
    });
    assert.equal(escrow.status, 'locked');
    assert.equal(escrow.treasuryPayTo, 'TLA1_TREASURY');
    assert.equal(escrow.feeUsdcMicroUnits + escrow.sellerNetUsdcMicroUnits, escrow.priceUsdcMicro);

    // Settle requires PoUW output hash
    assert.throws(
      () => mkt.settleEscrow({ escrowId: escrow.id, pouwOutputHash: '' }),
      /pouwOutputHash/i
    );

    const settled = mkt.settleEscrow({
      escrowId: escrow.id,
      pouwOutputHash: 'sha256_abc123def4567890'
    });
    assert.equal(settled.escrow.status, 'settled');
    assert.equal(settled.listing.status, 'filled');

    const wallet = mkt.getWalletSummary('TLA1_SELLER_GPU_001');
    assert.equal(wallet.settledTrades, 1);
    assert.equal(wallet.earnedTla, 200);
    assert.ok(wallet.earnedUsdc > 0);

    // Export settled escrows into batch candidates & block double-batching
    const pending = mkt.listSettledEscrowsForBatch({ rail: 'base-sepolia' });
    assert.equal(pending.claims.length, 1);
    assert.equal(pending.claims[0].walletAddress, 'TLA1_SELLER_GPU_001');
    assert.equal(pending.claims[0].amountTla, 200);
    assert.equal(mkt.markEscrowsBatched(pending.escrowIds, 'batch_test_01'), 1);
    assert.equal(mkt.listSettledEscrowsForBatch({ rail: 'base-sepolia' }).claims.length, 0);

    // Safe CSV export + formula injection neutralization
    const csv = mkt.exportEscrowsCsv({ status: 'settled', wallet: 'TLA1_SELLER_GPU_001' });
    assert.match(csv, /^escrow_id,listing_id,category,side,rail,status,seller_wallet/);
    assert.match(csv, /TLA1_SELLER_GPU_001/);
    assert.match(csv, /batch_test_01/);
    const formulaLst = mkt.createListing({ category: 'token', side: 'sell', sellerWallet: '=SUM(1,2)', amountTla: 10, priceUsdc: 0.01 });
    const formulaMatch = mkt.matchListing({ listingId: formulaLst.id, buyerWallet: 'TLA1_SAFE_BUYER' });
    mkt.settleEscrow({ escrowId: formulaMatch.escrow.id, pouwOutputHash: 'sha256_formula_test_01' });
    const formulaCsv = mkt.exportEscrowsCsv({ status: 'settled', wallet: '=SUM(1,2)' });
    assert.match(formulaCsv, /"'=SUM\(1,2\)"/);

    // Refund re-opens listing
    const match2 = mkt.matchListing({ listingId: tokenLst.id, buyerWallet: 'TLA1_BUYER_888' });
    const refunded = mkt.refundEscrow({ escrowId: match2.escrow.id, reason: 'timeout' });
    assert.equal(refunded.escrow.status, 'refunded');
    assert.equal(refunded.listing.status, 'open');

    // Only owner can cancel
    assert.throws(() => mkt.cancelListing({ listingId: tokenLst.id, actorWallet: 'TLA1_ATTACKER' }));
    assert.equal(mkt.cancelListing({ listingId: tokenLst.id, actorWallet: 'TLA1_SELLER_TKN_002' }).status, 'cancelled');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('server.mjs and /alliance UI wire /api/marketplace/* endpoints and panel', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const allianceJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'alliance.js'), 'utf8');
  const allianceCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'alliance.css'), 'utf8');

  assert.match(serverJs, /\/api\/marketplace\/status/);
  assert.match(serverJs, /\/api\/marketplace\/listings/);
  assert.match(serverJs, /\/api\/marketplace\/escrow\/match/);
  assert.match(serverJs, /\/api\/marketplace\/escrow\/settle/);
  assert.match(serverJs, /\/api\/marketplace\/escrow\/refund/);
  assert.match(serverJs, /\/api\/marketplace\/wallet/);
  assert.match(serverJs, /\/api\/marketplace\/escrows\/export\.csv/);

  assert.match(indexHtml, /id="alliance-marketplace-panel"/);
  assert.match(indexHtml, /id="lnk-mkt-export-csv"/);
  assert.match(indexHtml, /id="mkt-create-form"/);
  assert.match(indexHtml, /id="mkt-health-pill"/);
  assert.match(indexHtml, /id="btn-mkt-x402-quote"/);
  assert.match(indexHtml, /id="mkt-filter-q"/);
  assert.match(indexHtml, /id="mkt-filter-category"/);
  assert.match(indexHtml, /id="mkt-filter-rail"/);
  assert.match(indexHtml, /id="mkt-filter-status"/);
  assert.match(allianceJs, /initAllianceMarketplacePanel/);
  assert.match(allianceJs, /renderFilteredListings/);
  assert.match(allianceJs, /\/api\/economy\/health/);
  assert.match(allianceJs, /\/api\/economy\/quote/);
  assert.match(allianceCss, /\.mkt-panel/);
  assert.match(allianceCss, /\.mkt-health-pill\.is-healthy/);
});
