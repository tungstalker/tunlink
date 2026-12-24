import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaskLeaseManager, TASK_LEASE_STATES } from '../src/task-lease-manager.mjs';
import { rankNodesForTask, routeTaskWithFallback } from '../src/capability-routing.mjs';
import { buildAiRoster, isLocalCapableRosterNode } from '../src/swarm.mjs';

test('Case 1: node crash mid-task triggers lease_expired, escrow refund, failover, and checkpoint resume', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-lease-'));
  try {
    let nowMs = 100_000;
    const offlineNodes = [];
    const expiredEscrows = [];
    const requeuedEvents = [];

    const mgr = new TaskLeaseManager({
      dataDir: tmpDir,
      config: { leaseTtlMs: 25_000, pickupTimeoutMs: 45_000, inferenceTimeoutMs: 120_000, maxAttempts: 3 },
      nowFn: () => nowMs,
      onNodeOffline: (nodeId, reason) => offlineNodes.push({ nodeId, reason }),
      onLeaseExpired: (info) => expiredEscrows.push(info),
      onTaskRequeued: (task, info) => requeuedEvents.push({ taskId: task.taskId, ...info })
    });

    const { task } = mgr.createTask({
      taskId: 'task-crash-1',
      jobId: 'job-pouw-1',
      escrowId: 'escrow-mkt-1',
      instruction: 'Multi-step agent task',
      requiredContext: 8192
    });

    const leaseA = mgr.acquireLease(task.taskId, 'node-a');
    assert.equal(leaseA.ok, true);
    assert.equal(leaseA.attemptId, 1);

    // Worker A picks up and saves step 1 & step 2 checkpoints
    nowMs += 3000;
    const hb1 = mgr.heartbeat(task.taskId, 1, {
      phase: 'running',
      progress: 33,
      currentStep: 'step-1',
      checkpoint: {
        stepIndex: 1,
        messages: [{ role: 'user', content: 'start' }],
        toolOutputs: [{ tool: 'read', out: 'ok-1' }]
      }
    });
    assert.equal(hb1.accepted, true);
    assert.equal(hb1.phase, 'running');

    nowMs += 4000;
    const cp2 = mgr.saveCheckpoint(task.taskId, 1, {
      stepIndex: 2,
      messages: [
        { role: 'user', content: 'start' },
        { role: 'assistant', content: 'step 1 done' }
      ],
      toolOutputs: [{ tool: 'read', out: 'ok-1' }, { tool: 'calc', out: '42' }]
    });
    assert.equal(cp2.ok, true);
    assert.equal(cp2.stepIndex, 2);

    // Node A crashes silently -> advance clock past lease_ttl (25s)
    nowMs += 26_000;
    const sweep = mgr.sweepExpiredLeases(nowMs);
    assert.equal(sweep.expired.length, 1);
    assert.equal(sweep.requeued.length, 1);
    assert.deepEqual(offlineNodes, [{ nodeId: 'node-a', reason: 'lease_expired' }]);
    assert.equal(expiredEscrows.length, 1);
    assert.equal(expiredEscrows[0].jobId, 'job-pouw-1');
    assert.equal(expiredEscrows[0].escrowId, 'escrow-mkt-1');
    assert.equal(expiredEscrows[0].reason, 'lease_expired');
    assert.equal(requeuedEvents[0].resumeCheckpoint.stepIndex, 2);

    // Dispatch to Node B -> receives attemptId=2 and latest checkpoint at step 2
    const leaseB = mgr.acquireLease(task.taskId, 'node-b');
    assert.equal(leaseB.ok, true);
    assert.equal(leaseB.attemptId, 2);
    assert.equal(leaseB.resumeCheckpoint.stepIndex, 2);
    assert.equal(leaseB.resumeCheckpoint.toolOutputs.length, 2);
    assert.equal(leaseB.resumeCheckpoint.toolOutputs[1].out, '42');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Case 2: fencing token drops late ghost worker heartbeat and result (split-brain protection)', () => {
  let nowMs = 10_000;
  const mgr = new TaskLeaseManager({
    config: { leaseTtlMs: 20_000 },
    nowFn: () => nowMs
  });

  mgr.createTask({ taskId: 'task-split-1', instruction: 'split brain test' });
  const leaseA = mgr.acquireLease('task-split-1', 'node-a');
  assert.equal(leaseA.attemptId, 1);

  // Node A disconnects/lags -> failover grants attemptId = 2 to Node B
  nowMs += 25_000;
  mgr.sweepExpiredLeases(nowMs);
  const leaseB = mgr.acquireLease('task-split-1', 'node-b');
  assert.equal(leaseB.attemptId, 2);

  // Ghost worker Node A wakes up with stale attemptId = 1
  const ghostHb = mgr.heartbeat('task-split-1', 1, { phase: 'running', progress: 99 });
  assert.equal(ghostHb.accepted, false);
  assert.equal(ghostHb.reason, 'STALE_ATTEMPT');

  const ghostRes = mgr.submitResult('task-split-1', 1, { text: 'stale result from ghost' });
  assert.equal(ghostRes.accepted, false);
  assert.equal(ghostRes.dropped, true);
  assert.equal(ghostRes.reason, 'STALE_ATTEMPT');

  // Fresh worker Node B submits attemptId = 2
  const freshRes = mgr.submitResult('task-split-1', 2, { text: 'fresh result from node-b' });
  assert.equal(freshRes.accepted, true);
  assert.equal(mgr.getTask('task-split-1').status, TASK_LEASE_STATES.COMPLETED);
  assert.deepEqual(mgr.getTask('task-split-1').result, { text: 'fresh result from node-b' });
});

test('Case 3: two-phase timeout separates pickup_timeout (cold start) from inference_timeout', () => {
  let nowMs = 0;
  const mgr = new TaskLeaseManager({
    config: { leaseTtlMs: 10_000, pickupTimeoutMs: 30_000, inferenceTimeoutMs: 50_000, maxAttempts: 3 },
    nowFn: () => nowMs
  });

  // Phase 1: cold-start loading heartbeats survive past lease_ttl, expire at pickup_timeout
  mgr.createTask({ taskId: 'task-cold', instruction: 'cold start' });
  mgr.acquireLease('task-cold', 'node-a');
  for (const t of [8_000, 16_000, 24_000]) {
    nowMs = t;
    const hb = mgr.heartbeat('task-cold', 1, { phase: 'loading' });
    assert.equal(hb.accepted, true);
    assert.equal(mgr.sweepExpiredLeases(nowMs).expired.length, 0);
  }
  nowMs = 31_000;
  const pickupSweep = mgr.sweepExpiredLeases(nowMs);
  assert.equal(pickupSweep.expired.length, 1);
  assert.equal(pickupSweep.expired[0].reason, 'pickup_timeout');

  // Phase 2: after ackPickup (running), exceeds inference_timeout despite active heartbeats
  nowMs = 100_000;
  mgr.createTask({ taskId: 'task-inf', instruction: 'long inference' });
  mgr.acquireLease('task-inf', 'node-b');
  nowMs = 102_000;
  mgr.ackPickup('task-inf', 1);
  for (const t of [110_000, 120_000, 130_000, 140_000, 149_000]) {
    nowMs = t;
    mgr.heartbeat('task-inf', 1, { phase: 'running' });
    assert.equal(mgr.sweepExpiredLeases(nowMs).expired.length, 0);
  }
  nowMs = 153_000; // > 102_000 + 50_000
  const infSweep = mgr.sweepExpiredLeases(nowMs);
  assert.equal(infSweep.expired.length, 1);
  assert.equal(infSweep.expired[0].reason, 'inference_timeout');
});

test('Case 4: idempotency key deduplicates completed tasks and blocks side-effect double execution', () => {
  let nowMs = 1000;
  const mgr = new TaskLeaseManager({
    config: { leaseTtlMs: 10_000, maxAttempts: 3 },
    nowFn: () => nowMs
  });

  // Stateless task retries freely
  mgr.createTask({ taskId: 't-stateless', sideEffect: false, idempotencyKey: 'stateless-1' });
  mgr.acquireLease('t-stateless', 'node-a');
  nowMs += 15_000;
  const s1 = mgr.sweepExpiredLeases(nowMs);
  assert.equal(s1.requeued.length, 1);

  // Completed idempotency key deduplicates repeat submission
  mgr.acquireLease('t-stateless', 'node-b');
  mgr.submitResult('t-stateless', 2, { answer: 'done' });
  const dup = mgr.createTask({ taskId: 't-stateless-retry', idempotencyKey: 'stateless-1' });
  assert.equal(dup.deduplicated, true);
  assert.deepEqual(dup.result, { answer: 'done' });

  // Side-effect task committed before crash must NOT auto-retry
  mgr.createTask({ taskId: 't-pay', sideEffect: true, idempotencyKey: 'pay-123' });
  mgr.acquireLease('t-pay', 'node-a');
  mgr.heartbeat('t-pay', 1, { phase: 'running', sideEffectCommitted: true });
  nowMs += 15_000;
  const s2 = mgr.sweepExpiredLeases(nowMs);
  assert.equal(s2.requeued.length, 0);
  assert.equal(s2.failed.length, 1);
  assert.equal(s2.failed[0].reason, 'SIDE_EFFECT_UNCERTAIN_AFTER_CRASH');

  const blocked = mgr.acquireLease('t-pay', 'node-b');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'SIDE_EFFECT_ALREADY_COMMITTED');
});

test('Case 5: capability-aware routing filters DRAINED & low-VRAM nodes and falls back to cloud/queue', () => {
  const rawNodes = [
    {
      nodeId: 'node-gaming',
      nodeName: 'RTX-4090-Host',
      online: true,
      gpu: { name: 'RTX 4090', vramGb: 24 },
      ram: { totalGb: 64 },
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }] },
      hostSensor: {
        node_state: 'DRAINED',
        vram_free: 2,
        max_ctx: 0,
        active_model_tier: 'evicted'
      }
    },
    {
      nodeId: 'node-weak',
      nodeName: 'Laptop-4GB',
      online: true,
      gpu: { name: 'GTX 1650', vramGb: 4 },
      ram: { totalGb: 16 },
      ollama: { available: true, models: [{ name: 'qwen2.5:3b' }] },
      hostSensor: {
        node_state: 'READY',
        vram_free: 4,
        max_ctx: 4096,
        active_model_tier: 'light'
      }
    }
  ];

  const roster = buildAiRoster(rawNodes);
  assert.equal(isLocalCapableRosterNode(roster[0]), false);
  assert.equal(isLocalCapableRosterNode(roster[1]), true);

  // Heavy 16K context / 10GB free VRAM task rejects both DRAINED and weak backup node
  const ranked = rankNodesForTask(roster, {
    requiredContext: 16384,
    minVramFreeGb: 10,
    requireLocal: true
  });
  assert.equal(ranked.length, 0);

  const cloudRoute = routeTaskWithFallback(roster, {
    requiredContext: 16384,
    minVramFreeGb: 10,
    allowCloudFallback: true
  });
  assert.equal(cloudRoute.target, 'cloud');

  const queueRoute = routeTaskWithFallback(roster, {
    requiredContext: 16384,
    minVramFreeGb: 10,
    allowCloudFallback: false,
    queueIfNoLocal: true
  });
  assert.equal(queueRoute.target, 'queue');

  // TaskLeaseManager.dispatchTask honors fallback_cloud cleanly
  const mgr = new TaskLeaseManager();
  mgr.createTask({
    taskId: 'heavy-16k',
    requiredContext: 16384,
    minVramFreeGb: 10,
    allowCloudFallback: true
  });
  const dispatched = mgr.dispatchTask('heavy-16k', roster);
  assert.equal(dispatched.action, 'fallback_cloud');
  assert.equal(mgr.getTask('heavy-16k').status, TASK_LEASE_STATES.FALLBACK_CLOUD);
});
