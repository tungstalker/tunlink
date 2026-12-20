import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeNodeReputation,
  quoteComputeTask,
  buildX402PaymentChallenge,
  verifyX402PaymentProof,
  decodeX402Header,
  SwarmEconomyGateway,
  buildEconomyHealthReport
} from '../src/swarm-economy-gateway.mjs';
import { handleTunLinkMcpRpc } from '../src/studio-products.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('quoteComputeTask enforces non-custodial testnet invariants and 1% fee split', () => {
  const q = quoteComputeTask({
    deliverableType: 'code',
    complexityScore: 80,
    hardwareTier: 'workstation_gpu',
    estimatedDurationSec: 30,
    rail: 'base-sepolia',
    reputation: { completedJobs: 15, verifiedJobs: 15, stakeTla: 120, avgLatencyMs: 1800 }
  });
  assert.equal(q.ok, true);
  assert.equal(q.custodial, false);
  assert.equal(q.fiatEnabled, false);
  assert.equal(q.networkMode, 'testnet');
  assert.equal(q.rail.id, 'base-sepolia');
  assert.equal(q.rail.asset, 'USDC');
  assert.equal(q.protocolFeeBps, 100);
  assert.equal(q.feeUsdcMicroUnits + q.providerNetUsdcMicroUnits, q.usdcMicroUnits);
  assert.equal(q.reputation.tier, 'trusted');
});

test('computeNodeReputation penalizes slashing & blocks low-trust Sybil history', () => {
  const good = computeNodeReputation({ completedJobs: 12, verifiedJobs: 12, stakeTla: 100, avgLatencyMs: 1500 });
  const bad = computeNodeReputation({ completedJobs: 5, verifiedJobs: 1, failedJobs: 4, slashedCount: 1, stakeTla: 0 });
  assert.equal(good.tier, 'trusted');
  assert.equal(good.antiSybilPassed, true);
  assert.equal(bad.tier, 'slashed');
  assert.equal(bad.antiSybilPassed, false);
  assert.ok(bad.flags.includes('SLASHED_HISTORY'));
  assert.ok(good.score > bad.score);
});

test('x402 challenge & verification enforce amount, recipient, expiry and replay protection', () => {
  const q = quoteComputeTask({ deliverableType: 'summarization', complexityScore: 50, rail: 'solana-devnet' });
  const ch = buildX402PaymentChallenge({
    resource: '/v1/chat/completions',
    quote: q,
    payTo: 'SoLTestRecipient111111111111',
    expiresInSec: 300,
    nowSec: 1_000_000
  });
  assert.equal(ch.httpStatus, 402);
  const decoded = decodeX402Header(ch.headers['X-PAYMENT-REQUIRED']);
  assert.equal(decoded.x402Version, 1);
  assert.equal(decoded.custodial, false);
  assert.equal(decoded.accepts[0].network, 'solana-devnet');

  const validProof = {
    network: 'solana-devnet',
    asset: 'USDC',
    payTo: 'SoLTestRecipient111111111111',
    amount: String(q.usdcMicroUnits),
    payer: 'SoLPayerAddr222222222222',
    nonce: ch.nonce,
    signature: 'sig_testnet_placeholder_123456'
  };

  assert.equal(verifyX402PaymentProof({ challenge: ch, paymentProof: validProof, nowSec: 1_000_050 }).ok, true);
  assert.equal(verifyX402PaymentProof({ challenge: ch, paymentProof: validProof, nowSec: 1_000_500 }).code, 'CHALLENGE_EXPIRED');
  assert.equal(verifyX402PaymentProof({ challenge: ch, paymentProof: { ...validProof, amount: '1' }, nowSec: 1_000_050 }).code, 'INSUFFICIENT_AMOUNT');
  assert.equal(verifyX402PaymentProof({ challenge: ch, paymentProof: { ...validProof, payTo: 'wrong' }, nowSec: 1_000_050 }).code, 'RECIPIENT_MISMATCH');
  assert.equal(verifyX402PaymentProof({ challenge: ch, paymentProof: validProof, usedNonces: new Set([ch.nonce]), nowSec: 1_000_050 }).code, 'REPLAY_DETECTED');
});

test('SwarmEconomyGateway persists challenges and blocks nonce replay', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-economy-'));
  try {
    const gw = new SwarmEconomyGateway({ dataDir: tmpDir });
    const status = gw.getStatus();
    assert.equal(status.custodial, false);
    assert.equal(status.fiatEnabled, false);
    assert.equal(status.networkMode, 'testnet');

    const { quote, challenge } = gw.createQuoteAndChallenge({
      deliverableType: 'extraction',
      rail: 'base-sepolia',
      payTo: '0xTestPayTo'
    });
    const proof = {
      network: 'base-sepolia',
      asset: 'USDC',
      payTo: '0xTestPayTo',
      amount: String(quote.usdcMicroUnits),
      payer: '0xTestPayer',
      nonce: challenge.nonce,
      signature: '0xsig_dryrun_abcdef123456'
    };

    const first = gw.verifyProof({ nonce: challenge.nonce, paymentProof: proof });
    assert.equal(first.ok, true);
    assert.equal(first.dryRun, true);

    const replay = gw.verifyProof({ challenge, paymentProof: proof });
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'REPLAY_DETECTED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('server.mjs wires /api/economy/* routes and spec doc exists', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const specExists = fs.existsSync(path.join(ROOT_DIR, 'docs', 'SWARM_CRYPTO_ECONOMY_SPEC.md'));
  assert.equal(specExists, true);
  assert.match(serverJs, /\/api\/economy\/status/);
  assert.match(serverJs, /\/api\/economy\/health/);
  assert.match(serverJs, /\/api\/economy\/quote/);
  assert.match(serverJs, /\/api\/economy\/x402\/verify/);
  assert.match(serverJs, /\/api\/economy\/reputation/);
});

test('buildEconomyHealthReport aggregates subsystems & degrades safely on failure', () => {
  const healthy = buildEconomyHealthReport({
    economy: { getStatus: () => ({ custodial: false, fiatEnabled: false, quotesCount: 3, verifiedCount: 2, rails: [{}, {}] }) },
    marketplace: { getStatus: () => ({ custodial: false, fiatEnabled: false, openListings: 4, activeEscrows: 1, settledTrades: 2 }) },
    settlement: { getStatus: () => ({ custodial: false, fiatEnabled: false, batchesCount: 1, stats: { claimsVerified: 1 }, anchor: { found: true, height: 10 } }) }
  });
  assert.equal(healthy.ok, true);
  assert.equal(healthy.status, 'healthy');
  assert.equal(healthy.invariants.enforced, true);
  assert.equal(healthy.checks.x402Gateway.quotesCount, 3);
  assert.equal(healthy.checks.settlementBridge.anchorHeight, 10);

  const degraded = buildEconomyHealthReport({
    economy: { getStatus: () => { throw new Error('disk busy'); } },
    marketplace: { getStatus: () => ({ custodial: false, fiatEnabled: false, openListings: 0, activeEscrows: 0, settledTrades: 0 }) },
    settlement: { getStatus: () => ({ custodial: false, fiatEnabled: false, batchesCount: 0, stats: {}, anchor: { found: false } }) }
  });
  assert.equal(degraded.ok, false);
  assert.equal(degraded.status, 'degraded');
  assert.equal(degraded.checks.x402Gateway.ok, false);
  assert.match(degraded.checks.x402Gateway.error, /disk busy/);
});

test('MCP exposes read/quote-only non-custodial Economy & Marketplace tools', async () => {
  const listRes = await handleTunLinkMcpRpc({ body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, ctx: {} });
  const names = (listRes.result?.tools || []).map((t) => t.name);
  for (const name of ['tunlink_economy_health', 'tunlink_economy_quote', 'tunlink_marketplace_list']) {
    assert.ok(names.includes(name), `Missing MCP tool ${name}`);
  }

  const ctx = {
    economyHealthFn: () => ({ ok: true, status: 'healthy', invariants: { custodial: false, fiatEnabled: false } }),
    economyQuoteFn: (o) => ({ quote: quoteComputeTask(o), challenge: buildX402PaymentChallenge({ quote: quoteComputeTask(o) }) }),
    marketplaceListFn: (o) => [{ id: 'lst_1', category: o.category || 'compute', status: 'open', custodial: false }]
  };

  const h = await handleTunLinkMcpRpc({ body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'tunlink_economy_health', arguments: {} } }, ctx });
  assert.equal(h.result?.structuredContent?.status, 'healthy');

  const q = await handleTunLinkMcpRpc({ body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'tunlink_economy_quote', arguments: { deliverableType: 'code', complexityScore: 999, rail: 'solana-devnet' } } }, ctx });
  assert.equal(q.result?.structuredContent?.custodial, false);
  assert.equal(q.result?.structuredContent?.quote?.rail?.id, 'solana-devnet');
  assert.equal(q.result?.structuredContent?.quote?.pricing?.complexityScore, 100);

  const l = await handleTunLinkMcpRpc({ body: { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'tunlink_marketplace_list', arguments: { category: 'token', limit: 500 } } }, ctx });
  assert.equal(l.result?.structuredContent?.custodial, false);
  assert.equal(l.result?.structuredContent?.count, 1);
});
