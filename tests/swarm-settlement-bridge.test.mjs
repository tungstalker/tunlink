import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  hashClaimLeaf,
  buildMerkleTree,
  verifyMerkleProof,
  SwarmSettlementBridge
} from '../src/swarm-settlement-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('Merkle tree supports 1, 2, and 3 (odd) leaves and rejects tampering', () => {
  for (const count of [1, 2, 3]) {
    const leaves = Array.from({ length: count }, (_, i) =>
      hashClaimLeaf({
        claimId: `c_${i}`,
        walletAddress: `TLA1_WALLET_${i}`,
        destinationAddress: `0xDest000${i}`,
        rail: 'base-sepolia',
        amountTla: 100 * (i + 1),
        amountUsdcMicro: 50_000 * (i + 1)
      })
    );
    const tree = buildMerkleTree(leaves);
    assert.ok(tree.root.length === 64);
    leaves.forEach((leaf, idx) => {
      assert.equal(verifyMerkleProof({ leafHash: leaf, proof: tree.proofs[idx], root: tree.root }), true);
    });
    assert.equal(verifyMerkleProof({ leafHash: 'deadbeef', proof: tree.proofs[0], root: tree.root }), false);
    assert.equal(verifyMerkleProof({ leafHash: leaves[0], proof: tree.proofs[0], root: '0'.repeat(64) }), false);
  }
});

test('SwarmSettlementBridge anchors batches, generates proofs & blocks double-claims', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-settle-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'pouw-ledger.anchor.json'),
      JSON.stringify({ height: 42, blockHash: 'bh_test_42', stateHash: 'sh_test_42' }),
      'utf8'
    );

    const bridge = new SwarmSettlementBridge({ dataDir: tmpDir });
    const status = bridge.getStatus();
    assert.equal(status.custodial, false);
    assert.equal(status.fiatEnabled, false);
    assert.equal(status.dryRunOnly, true);
    assert.equal(status.networkMode, 'testnet');
    assert.equal(status.anchor.found, true);
    assert.equal(status.anchor.height, 42);

    const batch = bridge.createBatch({
      rail: 'solana-devnet',
      claims: [
        { walletAddress: 'TLA1_NODE_A', destinationAddress: 'SoLNodeA111111', amountTla: 400 },
        { walletAddress: 'TLA1_NODE_B', destinationAddress: 'SoLNodeB222222', amountTla: 600 },
        { walletAddress: 'TLA1_NODE_C', destinationAddress: 'SoLNodeC333333', amountTla: 200 }
      ]
    });
    assert.equal(batch.status, 'ready_testnet');
    assert.equal(batch.anchor.height, 42);

    // Duplicate wallet in same batch rejected
    assert.throws(
      () => bridge.createBatch({
        rail: 'base-sepolia',
        claims: [
          { walletAddress: 'TLA1_DUP', destinationAddress: '0x1111', amountTla: 10 },
          { walletAddress: 'TLA1_DUP', destinationAddress: '0x2222', amountTla: 20 }
        ]
      }),
      /Trùng walletAddress/
    );

    const proofRes = bridge.getClaimProof({ batchId: batch.id, walletAddress: 'TLA1_NODE_B' });
    assert.equal(proofRes.ok, true);
    assert.equal(proofRes.merkleRoot, batch.merkleRoot);

    // Tampered proof rejected
    const badClaim = bridge.verifyAndRecordClaim({
      batchId: batch.id,
      walletAddress: 'TLA1_NODE_B',
      proof: ['f'.repeat(64)]
    });
    assert.equal(badClaim.ok, false);
    assert.equal(badClaim.code, 'INVALID_MERKLE_PROOF');

    // Valid claim succeeds in dry-run mode
    const okClaim = bridge.verifyAndRecordClaim({
      batchId: batch.id,
      walletAddress: 'TLA1_NODE_B',
      proof: proofRes.proof
    });
    assert.equal(okClaim.ok, true);
    assert.equal(okClaim.dryRunOnly, true);
    assert.equal(okClaim.claim.status, 'claimed_dryrun');

    // Double-claim blocked
    const dupClaim = bridge.verifyAndRecordClaim({
      batchId: batch.id,
      walletAddress: 'TLA1_NODE_B',
      proof: proofRes.proof
    });
    assert.equal(dupClaim.ok, false);
    assert.equal(dupClaim.code, 'ALREADY_CLAIMED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('server.mjs wires /api/settlement/* and ABI spec marks spec_only_not_deployed', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const abi = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'docs', 'contracts', 'SETTLEMENT_ESCROW_ABI.json'), 'utf8'));
  assert.equal(abi.status, 'spec_only_not_deployed');
  assert.equal(abi.custodial, false);
  assert.match(serverJs, /\/api\/settlement\/status/);
  assert.match(serverJs, /\/api\/settlement\/batches/);
  assert.match(serverJs, /\/api\/settlement\/proof/);
  assert.match(serverJs, /\/api\/settlement\/claim\/verify/);
  assert.match(serverJs, /\/api\/settlement\/contract-spec/);
  assert.match(serverJs, /\/api\/settlement\/batches\/from-escrows/);

  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const allianceJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'alliance.js'), 'utf8');
  assert.match(indexHtml, /id="mkt-settlement-viewer"/);
  assert.match(indexHtml, /id="stl-batches-body"/);
  assert.match(indexHtml, /id="stl-proof-output"/);
  assert.match(indexHtml, /id="btn-stl-wallet-summary"/);
  assert.match(indexHtml, /id="btn-stl-create-from-escrows"/);
  assert.match(allianceJs, /\/api\/settlement\/batches\/from-escrows/);
  assert.match(allianceJs, /\/api\/marketplace\/wallet/);
  assert.match(allianceJs, /\/api\/settlement\/batches/);
  assert.match(allianceJs, /\/api\/settlement\/proof/);
  assert.match(allianceJs, /\/api\/settlement\/claim\/verify/);
});

test('SwarmSettlementBridge sanitizes NaN/Infinity config and corrupt stats, and saves atomically', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-stl-nan-'));
  try {
    const storePath = path.join(tmpDir, 'swarm-settlement-bridge.json');
    fs.writeFileSync(storePath, JSON.stringify({
      batches: [],
      claimedKeys: [],
      stats: { batchesCreated: 'bad', claimsVerified: 'oops', totalClaimedUsdcMicro: 'NaN' }
    }), 'utf8');
    const bridge = new SwarmSettlementBridge({
      dataDir: tmpDir,
      tokenUsdRate: 'abc',
      maxBatches: Infinity
    });
    assert.equal(Number.isFinite(bridge.tokenUsdRate) && bridge.tokenUsdRate > 0, true);
    assert.equal(bridge.maxBatches, 100);
    const status = bridge.getStatus();
    assert.equal(status.stats.batchesCreated, 0);
    assert.equal(status.stats.claimsVerified, 0);
    assert.equal(status.stats.totalClaimedUsdcMicro, 0);
    assert.equal(status.stats.totalClaimedUsdc, 0);
    bridge._save();
    const files = fs.readdirSync(tmpDir);
    assert.deepEqual(files, ['swarm-settlement-bridge.json']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
