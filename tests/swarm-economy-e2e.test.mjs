import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SwarmEconomyGateway,
  buildEconomyHealthReport
} from '../src/swarm-economy-gateway.mjs';
import { SwarmMarketplaceManager } from '../src/swarm-marketplace.mjs';
import { SwarmSettlementBridge } from '../src/swarm-settlement-bridge.mjs';
import { handleTunLinkMcpRpc } from '../src/studio-products.mjs';
import { isAllowedPortalSlotApiPath } from '../src/slots.mjs';

test('E2E Non-Custodial Economy Pipeline: x402 -> Marketplace -> Escrow -> Batch -> Merkle -> Health -> MCP', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-eco-e2e-'));
  try {
    // Seed ledger anchor
    fs.writeFileSync(
      path.join(tmpDir, 'pouw-ledger.anchor.json'),
      JSON.stringify({ height: 99, blockHash: 'bh_e2e_99', stateHash: 'sh_e2e_99' }),
      'utf8'
    );

    const economy = new SwarmEconomyGateway({ dataDir: tmpDir });
    const marketplace = new SwarmMarketplaceManager({ dataDir: tmpDir });
    const settlement = new SwarmSettlementBridge({ dataDir: tmpDir });

    // 1. x402 quote & verify
    const { quote, challenge } = economy.createQuoteAndChallenge({
      deliverableType: 'code',
      hardwareTier: 'workstation_gpu',
      complexityScore: 70,
      rail: 'base-sepolia',
      payTo: '0xE2ETreasury'
    });
    assert.equal(quote.custodial, false);
    const verified = economy.verifyProof({
      nonce: challenge.nonce,
      paymentProof: {
        network: 'base-sepolia',
        asset: 'USDC',
        payTo: '0xE2ETreasury',
        amount: String(quote.usdcMicroUnits),
        payer: '0xE2EBuyer',
        nonce: challenge.nonce,
        signature: '0xsig_e2e_valid_123456'
      }
    });
    assert.equal(verified.ok, true);

    // 2. P2P listing -> match -> settle with PoUW hash
    const listing = marketplace.createListing({
      category: 'compute',
      side: 'sell',
      sellerWallet: 'TLA1_E2E_SELLER',
      amountTla: quote.tlaAmount,
      priceUsdc: quote.usdcAmount,
      rail: 'base-sepolia'
    });
    const { escrow } = marketplace.matchListing({
      listingId: listing.id,
      buyerWallet: 'TLA1_E2E_BUYER'
    });
    const settled = marketplace.settleEscrow({
      escrowId: escrow.id,
      pouwOutputHash: 'sha256_e2e_verified_output_999'
    });
    assert.equal(settled.escrow.status, 'settled');

    // 3. Wallet revenue & export settled escrow into Merkle batch (blocks double-batch)
    const wallet = marketplace.getWalletSummary('TLA1_E2E_SELLER');
    assert.equal(wallet.settledTrades, 1);
    assert.equal(wallet.earnedTla, quote.tlaAmount);

    const pending = marketplace.listSettledEscrowsForBatch({ rail: 'base-sepolia' });
    assert.equal(pending.claims.length, 1);
    const batch = settlement.createBatch({ claims: pending.claims, rail: 'base-sepolia' });
    assert.equal(batch.anchor.height, 99);
    assert.equal(marketplace.markEscrowsBatched(pending.escrowIds, batch.id), 1);
    assert.equal(marketplace.listSettledEscrowsForBatch({ rail: 'base-sepolia' }).claims.length, 0);

    // 4. Merkle proof & claim verify (blocks double-claim)
    const proofRes = settlement.getClaimProof({ batchId: batch.id, walletAddress: 'TLA1_E2E_SELLER' });
    assert.equal(proofRes.ok, true);
    const claimOk = settlement.verifyAndRecordClaim({
      batchId: batch.id,
      walletAddress: 'TLA1_E2E_SELLER',
      proof: proofRes.proof
    });
    assert.equal(claimOk.ok, true);
    const claimDup = settlement.verifyAndRecordClaim({
      batchId: batch.id,
      walletAddress: 'TLA1_E2E_SELLER',
      proof: proofRes.proof
    });
    assert.equal(claimDup.code, 'ALREADY_CLAIMED');

    // 5. Unified Health Report
    const health = buildEconomyHealthReport({ economy, marketplace, settlement });
    assert.equal(health.ok, true);
    assert.equal(health.status, 'healthy');
    assert.equal(health.checks.x402Gateway.verifiedCount, 1);
    assert.equal(health.checks.marketplace.settledTrades, 1);
    assert.equal(health.checks.settlementBridge.claimsVerified, 1);
    assert.equal(health.checks.settlementBridge.anchorHeight, 99);

    // 6. MCP read/quote-only tools
    const mcpRes = await handleTunLinkMcpRpc({
      body: { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'tunlink_economy_health', arguments: {} } },
      ctx: { economyHealthFn: () => health }
    });
    assert.equal(mcpRes.result?.structuredContent?.status, 'healthy');

    // 7. Portal slot proxy allowlist
    for (const p of ['/api/economy/health', '/api/marketplace/status', '/api/settlement/batches']) {
      assert.equal(isAllowedPortalSlotApiPath(p), true, `Expected portal slot allow for ${p}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
