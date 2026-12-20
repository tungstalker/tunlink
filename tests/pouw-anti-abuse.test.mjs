// Adversarial & security tests for TunLink PoUW Anti-Abuse Guard (shadow/testnet mode).
// Run: node --test tests/pouw-anti-abuse.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  generateWallet,
  sha256Hex,
  openPouwSystem,
  resetPouwSystem,
  MAX_DEPTH_CAP,
  MAX_FANOUT_CAP,
  createRootTaskEnvelope,
  createSubtaskEnvelope,
  validateTaskProvenance,
  ProvenanceRegistry,
  cosineSimilarity,
  textToVector,
  PouwLoopGuard,
  runDeterministicChecks,
  selectBlindVerifiers,
  buildBlindVerificationPacket,
  maybeInjectCanary,
  evaluateCanaryVerdict,
  signVerdict,
  validateSignedVerdict,
  computeVerdictCommitHash,
  CommitRevealCoordinator,
  MIN_VESTING_MS,
  MAX_VESTING_MS,
  PouwVestingLedger,
  PouwAntiAbuseGuard
} from '../ledger/index.mjs';
import { decomposeTask, POUW_MAX_FANOUT, POUW_MAX_DEPTH } from '../src/task-decomposer.mjs';
import { buildEconomyHealthReport } from '../src/swarm-economy-gateway.mjs';

function makeTempDir(label = 'pouw-guard') {
  return fs.mkdtempSync(path.join(os.tmpdir(), `tunlink-${label}-`));
}

function cleanupDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

// ---------------------------------------------------------------------------
// 1. Task Provenance & Reward Pool Cap
// ---------------------------------------------------------------------------

test('provenance: HUMAN and EXTERNAL_API roots with Ed25519/HMAC gateway_sig open reward_pool', () => {
  const gwWallet = generateWallet();
  const hmacSecret = 'super-secret-gateway-hmac-key-0123';
  const now = 1_770_000_000_000;

  const humanRoot = createRootTaskEnvelope({
    task_id: 'root-human-1',
    origin_type: 'HUMAN',
    owner_id: 'user-a',
    creator_id: 'user-a',
    reward_pool: 100,
    max_depth: 2,
    max_fanout: 5,
    ttl_seconds: 3600,
    created_at: now,
    wallet: gwWallet
  });
  const extRoot = createRootTaskEnvelope({
    task_id: 'root-ext-1',
    origin_type: 'EXTERNAL_API',
    owner_id: 'api-client-1',
    creator_id: 'api-client-1',
    reward_pool: 80,
    ttl_seconds: 3600,
    created_at: now,
    hmacSecret,
    scheme: 'hmac-sha256'
  });

  const reg = new ProvenanceRegistry({
    gatewayPublicKey: gwWallet.publicKeyPem,
    hmacSecret,
    clock: () => now + 1000
  });
  assert.equal(reg.registerRoot(humanRoot).ok, true);
  assert.equal(reg.registerRoot(extRoot).ok, true);
  assert.equal(reg.getRootRemaining('root-human-1'), 100);
  assert.equal(reg.getRootRemaining('root-ext-1'), 80);
});

test('provenance: AGENT_INTERNAL cannot mint new reward_pool and must conserve root pool', () => {
  const gwWallet = generateWallet();
  const now = 1_770_000_000_000;
  const reg = new ProvenanceRegistry({ gatewayPublicKey: gwWallet.publicKeyPem, clock: () => now + 500 });

  const root = createRootTaskEnvelope({
    task_id: 'root-1',
    origin_type: 'HUMAN',
    owner_id: 'owner-1',
    creator_id: 'owner-1',
    reward_pool: 100,
    created_at: now,
    wallet: gwWallet
  });
  assert.equal(reg.registerRoot(root).ok, true);

  // Forged AGENT_INTERNAL trying to open a fresh reward_pool.
  const forgedMint = createSubtaskEnvelope(root, {
    task_id: 'sub-mint',
    creator_id: 'agent-1',
    allocated_reward: 10,
    created_at: now
  });
  forgedMint.reward_pool = 500;
  const mintRes = reg.registerChild(forgedMint);
  assert.equal(mintRes.ok, false);
  assert.equal(mintRes.code, 'INTERNAL_MINT_FORBIDDEN');

  // Valid split from root pool.
  const sub1 = createSubtaskEnvelope(root, {
    task_id: 'sub-1',
    creator_id: 'agent-1',
    worker_id: 'node-b',
    allocated_reward: 60,
    created_at: now,
    wallet: gwWallet
  });
  const res1 = reg.registerChild(sub1);
  assert.equal(res1.ok, true);
  assert.equal(res1.remaining, 40);

  // Over-allocation exceeding remaining 40.
  const sub2 = createSubtaskEnvelope(root, {
    task_id: 'sub-2',
    creator_id: 'agent-1',
    worker_id: 'node-c',
    allocated_reward: 50,
    created_at: now,
    wallet: gwWallet
  });
  const res2 = reg.registerChild(sub2);
  assert.equal(res2.ok, false);
  assert.equal(res2.code, 'REWARD_POOL_EXHAUSTED');
});

test('provenance: enforces max_depth <= 2 and max_fanout <= 5', () => {
  const gwWallet = generateWallet();
  const now = 1_770_000_000_000;
  const reg = new ProvenanceRegistry({ gatewayPublicKey: gwWallet.publicKeyPem, clock: () => now + 500 });

  const root = createRootTaskEnvelope({
    task_id: 'root-tree',
    origin_type: 'HUMAN',
    owner_id: 'owner-1',
    creator_id: 'owner-1',
    reward_pool: 100,
    max_depth: MAX_DEPTH_CAP,
    max_fanout: MAX_FANOUT_CAP,
    created_at: now,
    wallet: gwWallet
  });
  assert.equal(reg.registerRoot(root).ok, true);

  // Fanout 1..5 pass, 6th rejected.
  let lastSub = null;
  for (let i = 1; i <= 5; i++) {
    const sub = createSubtaskEnvelope(root, {
      task_id: `sub-f-${i}`,
      creator_id: 'agent-coord',
      worker_id: `worker-${i}`,
      allocated_reward: 5,
      created_at: now,
      wallet: gwWallet
    });
    assert.equal(reg.registerChild(sub).ok, true);
    lastSub = sub;
  }
  const fanout6 = createSubtaskEnvelope(root, {
    task_id: 'sub-f-6',
    creator_id: 'agent-coord',
    worker_id: 'worker-6',
    allocated_reward: 5,
    created_at: now,
    wallet: gwWallet
  });
  const fanoutRes = reg.registerChild(fanout6);
  assert.equal(fanoutRes.ok, false);
  assert.equal(fanoutRes.code, 'MAX_FANOUT_EXCEEDED');

  // Depth 2 passes, depth 3 rejected.
  const depth2 = createSubtaskEnvelope(lastSub, {
    task_id: 'sub-d2',
    creator_id: 'worker-5',
    worker_id: 'worker-leaf',
    allocated_reward: 5,
    created_at: now,
    wallet: gwWallet
  });
  assert.equal(reg.registerChild(depth2).ok, true);

  const depth3 = createSubtaskEnvelope(depth2, {
    task_id: 'sub-d3',
    creator_id: 'worker-leaf',
    worker_id: 'worker-too-deep',
    allocated_reward: 1,
    created_at: now,
    wallet: gwWallet
  });
  const d3Res = reg.registerChild(depth3);
  assert.equal(d3Res.ok, false);
  assert.equal(d3Res.code, 'MAX_DEPTH_EXCEEDED');
});

test('provenance: blocks self-dealing, expired TTL, and forged gateway_sig', () => {
  const gwWallet = generateWallet();
  const attackerWallet = generateWallet();
  const now = 1_770_000_000_000;

  const selfDeal = createRootTaskEnvelope({
    task_id: 't-self',
    origin_type: 'HUMAN',
    owner_id: 'node-x',
    creator_id: 'node-x',
    worker_id: 'node-x',
    reward_pool: 10,
    ttl_seconds: 60,
    created_at: now,
    wallet: gwWallet
  });
  const sRes = validateTaskProvenance(selfDeal, { nowMs: now + 1000, gatewayPublicKey: gwWallet.publicKeyPem });
  assert.equal(sRes.ok, false);
  assert.equal(sRes.code, 'SELF_DEALING_FORBIDDEN');

  const expired = createRootTaskEnvelope({
    task_id: 't-exp',
    origin_type: 'HUMAN',
    owner_id: 'user-1',
    creator_id: 'user-1',
    reward_pool: 10,
    ttl_seconds: 30,
    created_at: now,
    wallet: gwWallet
  });
  const eRes = validateTaskProvenance(expired, { nowMs: now + 31_000, gatewayPublicKey: gwWallet.publicKeyPem });
  assert.equal(eRes.ok, false);
  assert.equal(eRes.code, 'TASK_TTL_EXPIRED');

  const forged = createRootTaskEnvelope({
    task_id: 't-forged',
    origin_type: 'HUMAN',
    owner_id: 'user-1',
    creator_id: 'user-1',
    reward_pool: 10,
    ttl_seconds: 300,
    created_at: now,
    wallet: attackerWallet
  });
  const fRes = validateTaskProvenance(forged, { nowMs: now + 1000, gatewayPublicKey: gwWallet.publicKeyPem });
  assert.equal(fRes.ok, false);
  assert.equal(fRes.code, 'INVALID_GATEWAY_SIG');
});

// ---------------------------------------------------------------------------
// 2. Loop Guard, Semantic Dedup & Daily Cap
// ---------------------------------------------------------------------------

test('loop-guard: exact duplicate blocked, semantic duplicate (>0.92) caught, distinct/other-owner allowed', () => {
  const now = 1_770_000_000_000;
  const guardReject = new PouwLoopGuard({ semanticThreshold: 0.92, onSemanticDuplicate: 'reject', clock: () => now });

  const first = guardReject.checkPrompt({ owner_id: 'user-1', prompt: 'Summarize the distributed consensus protocol safety properties clearly' });
  assert.equal(first.ok, true);
  assert.equal(first.reward_eligible, true);

  // Exact duplicate (case/punctuation insensitive).
  const dup = guardReject.checkPrompt({ owner_id: 'user-1', prompt: '  SUMMARIZE the distributed consensus protocol safety properties clearly!! ' });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, 'EXACT_DUPLICATE_PROMPT');

  // Near-duplicate embedding vector with cosine > 0.92.
  const vecA = [0.9, 0.4, 0.1, 0.2];
  const vecB = [0.91, 0.39, 0.11, 0.19];
  assert.ok(cosineSimilarity(vecA, vecB) > 0.92);
  assert.equal(guardReject.checkPrompt({ owner_id: 'user-2', prompt: 'alpha task', embedding: vecA }).ok, true);
  const semDup = guardReject.checkPrompt({ owner_id: 'user-2', prompt: 'alpha task paraphrased', embedding: vecB });
  assert.equal(semDup.ok, false);
  assert.equal(semDup.code, 'SEMANTIC_DUPLICATE');

  // High-overlap lexical textToVector near-duplicate.
  const baseText = 'Analyze the tailscale network routing configuration for multi gpu swarm nodes';
  const nearText = 'Analyze the tailscale network routing configuration for multi gpu swarm node';
  assert.ok(cosineSimilarity(textToVector(baseText), textToVector(nearText)) > 0.92);

  // Different topic / different owner passes (reusing distinct fixture theme from node-9888bc6c).
  const distinct = guardReject.checkPrompt({ owner_id: 'user-1', prompt: 'What is the best way to prepare for a software engineering job interview?' });
  assert.equal(distinct.ok, true);

  // no_reward mode lets task run without paying rewards.
  const guardNoRew = new PouwLoopGuard({ onSemanticDuplicate: 'no_reward', clock: () => now });
  guardNoRew.checkPrompt({ owner_id: 'user-3', prompt: 'vec base', embedding: vecA });
  const semSoft = guardNoRew.checkPrompt({ owner_id: 'user-3', prompt: 'vec near', embedding: vecB });
  assert.equal(semSoft.ok, true);
  assert.equal(semSoft.reward_eligible, false);
  assert.equal(semSoft.duplicate, true);
});

test('loop-guard: hard token_budget, max_retries, wall_clock_timeout, and daily UTC cap', () => {
  let now = Date.UTC(2026, 11, 20, 23, 50, 0);
  const guard = new PouwLoopGuard({ dailyCap: 100, mode: 'shadow', clock: () => now });

  guard.registerRootBudget({
    root_task_id: 'root-b',
    token_budget: 1000,
    max_retries: 2,
    wall_clock_timeout_ms: 10_000,
    created_at: now
  });
  assert.equal(guard.recordTokens('root-b', 600).ok, true);
  assert.equal(guard.recordTokens('root-b', 500).code, 'TOKEN_BUDGET_EXCEEDED');

  assert.equal(guard.recordRetry('root-b').ok, true);
  assert.equal(guard.recordRetry('root-b').ok, true);
  assert.equal(guard.recordRetry('root-b').code, 'MAX_RETRIES_EXCEEDED');

  now += 15_000;
  assert.equal(guard.checkRootLimits('root-b', { nowMs: now }).code, 'WALL_CLOCK_TIMEOUT');

  // Daily cap enforcement + UTC midnight rollover.
  assert.equal(guard.checkAndConsumeDailyCap(70, { nowMs: now }).ok, true);
  assert.equal(guard.checkAndConsumeDailyCap(40, { nowMs: now }).code, 'DAILY_REWARD_CAP_EXCEEDED');
  now = Date.UTC(2026, 11, 21, 0, 5, 0);
  assert.equal(guard.checkAndConsumeDailyCap(90, { nowMs: now }).ok, true);
});

// ---------------------------------------------------------------------------
// 3. Hardened Cross-Node Verification
// ---------------------------------------------------------------------------

test('verifier: deterministic checks run before AI verifier (schema, regex, unit test, latency)', () => {
  const task = {
    jsonSchema: { required: ['summary', 'score'], properties: { summary: { type: 'string' }, score: { type: 'integer' } } },
    regexPatterns: ['^\\{'],
    minDurationMs: 50,
    maxDurationMs: 5000,
    unitTestFn: (_raw, parsed) => parsed && parsed.score >= 0 && parsed.score <= 100
  };
  assert.equal(runDeterministicChecks(task, JSON.stringify({ summary: 'ok', score: 90 }), { durationMs: 200 }).ok, true);
  assert.equal(runDeterministicChecks(task, 'not json', { durationMs: 200 }).ok, false);
  assert.equal(runDeterministicChecks(task, JSON.stringify({ summary: 'ok', score: 150 }), { durationMs: 200 }).ok, false);
  assert.equal(runDeterministicChecks(task, JSON.stringify({ summary: 'ok', score: 90 }), { durationMs: 5 }).ok, false);
});

test('verifier: blind assignment excludes owner, creator, worker, same subnet, quarantined & strips worker_id', () => {
  const task = {
    task_id: 'blind-1',
    owner_id: 'owner-a',
    creator_id: 'agent-c',
    worker_id: 'worker-w',
    worker_node_id: 'node-w',
    worker_ip: '100.64.1.10'
  };
  const candidates = [
    { node_id: 'node-same-subnet', owner_id: 'other-1', ip: '100.64.1.99', quarantined: false },
    { node_id: 'node-same-owner', owner_id: 'owner-a', ip: '100.64.2.5', quarantined: false },
    { node_id: 'node-quarantined', owner_id: 'other-2', ip: '100.64.3.5', quarantined: true },
    { node_id: 'node-valid', owner_id: 'other-3', ip: '100.64.4.7', quarantined: false }
  ];
  const sel = selectBlindVerifiers(task, candidates, 1, { rng: () => 0 });
  assert.equal(sel.ok, true);
  assert.equal(sel.verifiers.length, 1);
  assert.equal(sel.verifiers[0].node_id, 'node-valid');

  const packet = buildBlindVerificationPacket(task, { answer: 42 });
  assert.equal('worker_id' in packet.task, false);
  assert.equal('worker_node_id' in packet.task, false);
  assert.equal('owner_id' in packet.task, false);
  assert.equal('worker_ip' in packet.task, false);
  assert.equal(packet.blind, true);
});

test('verifier: canary catches rubber-stamp verifier, rejects raw booleans, verifies commit-reveal consensus', () => {
  const v1 = generateWallet();
  const v2 = generateWallet();
  const now = 1_770_000_000_000;

  // Canary injection & rubber-stamp detection.
  const canary = maybeInjectCanary({ task_id: 't-can' }, { answer: 'good' }, { canaryRate: 0.08, forceCanary: true });
  assert.equal(canary.isCanary, true);
  const badVerdict = signVerdict(v1, {
    task_id: 't-can',
    output_hash: sha256Hex('bad'),
    verdict: 'PASS',
    checks: ['blind-pass'],
    reason_short: 'looks fine'
  });
  const canEval = evaluateCanaryVerdict(canary, badVerdict);
  assert.equal(canEval.ok, false);
  assert.equal(canEval.code, 'CANARY_FAILED');
  assert.equal(canEval.penalized, true);

  // Bare boolean verdict rejected.
  assert.equal(validateSignedVerdict(true, { verifierPublicKey: v1.publicKeyPem }).code, 'RAW_BOOLEAN_VERDICT_REJECTED');
  assert.equal(validateSignedVerdict(false, { verifierPublicKey: v1.publicKeyPem }).code, 'RAW_BOOLEAN_VERDICT_REJECTED');

  // Commit-reveal for high-value task (>= 2 verifiers).
  const cr = new CommitRevealCoordinator({ clock: () => now });
  const outHash = sha256Hex('verified-output');
  assert.equal(cr.createSession({ task_id: 'hv-1', output_hash: outHash, minVerifiers: 2 }).ok, true);

  const s1 = 'salt-one-123';
  const s2 = 'salt-two-456';
  const vd1 = signVerdict(v1, { task_id: 'hv-1', output_hash: outHash, verdict: 'PASS', checks: ['schema'], reason_short: 'ok' });
  const vd2 = signVerdict(v2, { task_id: 'hv-1', output_hash: outHash, verdict: 'PASS', checks: ['schema'], reason_short: 'ok' });

  assert.equal(cr.commit({ task_id: 'hv-1', verifier_id: v1.walletAddress, commit_hash: computeVerdictCommitHash({ task_id: 'hv-1', output_hash: outHash, verdict: 'PASS', salt: s1 }) }).ok, true);
  assert.equal(cr.commit({ task_id: 'hv-1', verifier_id: v2.walletAddress, commit_hash: computeVerdictCommitHash({ task_id: 'hv-1', output_hash: outHash, verdict: 'PASS', salt: s2 }) }).ok, true);

  // Wrong salt rejected.
  assert.equal(cr.reveal({ task_id: 'hv-1', verifier_id: v1.walletAddress, verdictObj: vd1, salt: 'wrong-salt', verifierPublicKey: v1.publicKeyPem }).code, 'COMMIT_HASH_MISMATCH');
  // Valid reveals achieve PASS consensus.
  assert.equal(cr.reveal({ task_id: 'hv-1', verifier_id: v1.walletAddress, verdictObj: vd1, salt: s1, verifierPublicKey: v1.publicKeyPem }).ok, true);
  assert.equal(cr.reveal({ task_id: 'hv-1', verifier_id: v2.walletAddress, verdictObj: vd2, salt: s2, verifierPublicKey: v2.publicKeyPem }).ok, true);
  const consensus = cr.getConsensus('hv-1');
  assert.equal(consensus.settled, true);
  assert.equal(consensus.status, 'PASS');
});

// ---------------------------------------------------------------------------
// 4. Vesting Escrow (24-72h Pending), Quarantine & Offline local_credit
// ---------------------------------------------------------------------------

test('vesting: holds pending 24-72h, revokes & quarantines on fraud, blocks offline local_credit conversion', () => {
  const dir = makeTempDir('vesting');
  let now = 1_770_000_000_000;
  try {
    const vl = new PouwVestingLedger({ dataDir: dir, holdMs: 1000, clock: () => now });
    // Hold time is clamped to [24h, 72h] in production mode.
    assert.equal(vl.defaultHoldMs, MIN_VESTING_MS);

    const cred = vl.creditPending({ rewardId: 'r1', taskId: 't1', workerId: 'node-good', amount: 50, nowMs: now });
    assert.equal(cred.ok, true);
    assert.equal(cred.reward.unlockAt, now + MIN_VESTING_MS);

    // Cannot confirm early.
    assert.equal(vl.confirmReward('r1', { nowMs: now + 3600_000 }).code, 'VESTING_NOT_MATURED');

    // Confirms after 24h.
    now += MIN_VESTING_MS + 1000;
    const conf = vl.confirmReward('r1', { nowMs: now });
    assert.equal(conf.ok, true);
    assert.equal(conf.account.confirmed, 50);

    // Penalize revokes pending & quarantines node.
    vl.creditPending({ rewardId: 'r2', taskId: 't2', workerId: 'node-bad', amount: 75, holdMs: MAX_VESTING_MS, nowMs: now });
    const pen = vl.penalizeNode({ nodeId: 'node-bad', reason: 'canary-rubber-stamp', scorePenalty: 30, nowMs: now });
    assert.equal(pen.ok, true);
    assert.equal(pen.revokedAmount, 75);
    assert.equal(pen.quarantined, true);
    assert.equal(pen.reputation_score, 30);
    assert.equal(vl.getAccount('node-bad').pending, 0);
    assert.equal(vl.getAccount('node-bad').revoked, 75);

    // Offline single-node local_credit is strictly non-convertible.
    const off = vl.creditLocal('node-offline', 40, { taskId: 't-off', nowMs: now });
    assert.equal(off.ok, true);
    assert.equal(off.bucket, 'local_credit');
    assert.equal(off.convertible, false);
    const conv = vl.convertLocalCreditToSwarmToken({ nodeId: 'node-offline', amount: 40 });
    assert.equal(conv.ok, false);
    assert.equal(conv.code, 'LOCAL_CREDIT_NON_CONVERTIBLE');
  } finally {
    cleanupDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 5. End-to-End Guard + openPouwSystem Shadow Mode + Task Decomposer
// ---------------------------------------------------------------------------

test('e2e: PouwAntiAbuseGuard canary penalty, openPouwSystem shadow wiring, and task-decomposer caps', () => {
  const dir = makeTempDir('e2e');
  const gwWallet = generateWallet();
  const verifierWallet = generateWallet();
  const now = 1_770_000_000_000;
  try {
    const guard = new PouwAntiAbuseGuard({
      dataDir: dir,
      mode: 'shadow',
      gatewayPublicKey: gwWallet.publicKeyPem,
      clock: () => now
    });
    const root = createRootTaskEnvelope({
      task_id: 'e2e-root',
      origin_type: 'HUMAN',
      owner_id: 'alice',
      creator_id: 'alice',
      reward_pool: 100,
      created_at: now,
      wallet: gwWallet
    });
    const adm = guard.admitTask({ envelope: root, prompt: 'Generate a compliant security checklist', budget: { token_budget: 2000, max_retries: 2, wall_clock_timeout_ms: 60000 } });
    assert.equal(adm.ok, true);

    const credit = guard.verifyAndCredit({
      task: { task_id: 'e2e-root', root_task_id: 'e2e-root' },
      output: 'Valid structured checklist output',
      workerId: verifierWallet.walletAddress,
      amount: 40
    });
    assert.equal(credit.ok, true);

    const can = guard.prepareCanary({ task_id: 'e2e-can' }, { ok: true }, { forceCanary: true });
    const badV = signVerdict(verifierWallet, {
      task_id: 'e2e-can',
      output_hash: sha256Hex('bad'),
      verdict: 'PASS',
      checks: [],
      reason_short: 'rubber stamped'
    });
    const canRes = guard.recordCanaryVerdict(can.canaryId, badV);
    assert.equal(canRes.ok, false);
    assert.equal(canRes.penalty.revokedAmount, 40);
    assert.equal(canRes.penalty.quarantined, true);

    // openPouwSystem exposes shadow guard without touching SurvivalLedger chain schema.
    const sys = openPouwSystem({ dataDir: dir, password: 'test-password-12345', difficulty: 1 });
    assert.ok(sys.guard);
    assert.equal(sys.engine.status().guard.mode, 'shadow');
    const health = buildEconomyHealthReport({ pouwGuard: sys.guard });
    assert.equal(health.checks.pouwGuard.ok, true);
    assert.equal(health.checks.pouwGuard.mode, 'shadow');

    // task-decomposer respects POUW_MAX_FANOUT (5) and POUW_MAX_DEPTH (2).
    const longBullets = Array.from({ length: 8 }, (_, i) => `- Analyze subsystem module number ${i + 1} with detailed verification requirements and clear metrics.`).join('\n');
    const decOk = decomposeTask(longBullets, {
      maxParts: 8,
      minChars: 100,
      provenance: { task_id: 'p0', root_task_id: 'p0', owner_id: 'alice', depth: 0, max_depth: POUW_MAX_DEPTH, max_fanout: POUW_MAX_FANOUT, reward_pool: 100 }
    });
    assert.ok(decOk.parts.length <= POUW_MAX_FANOUT);
    assert.equal(decOk.parts[0].provenance.origin_type, 'AGENT_INTERNAL');
    assert.equal(decOk.parts[0].provenance.depth, 1);

    const decBlocked = decomposeTask(longBullets, {
      maxParts: 4,
      minChars: 100,
      provenance: { task_id: 'p2', root_task_id: 'p0', owner_id: 'alice', depth: 2, max_depth: POUW_MAX_DEPTH, max_fanout: POUW_MAX_FANOUT, reward_pool: 0 }
    });
    assert.equal(decBlocked.blocked, true);
    assert.equal(decBlocked.code, 'MAX_DEPTH_EXCEEDED');
  } finally {
    resetPouwSystem(dir);
    cleanupDir(dir);
  }
});
