import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaskLeaseManager, TASK_LEASE_STATES } from '../src/task-lease-manager.mjs';
import {
  PostTaskEvolutionManager,
  PROPOSAL_TYPES,
  validateProposalJson
} from '../src/post-task-evolution.mjs';

function makeTmpDir(prefix = 'tunlink-durable-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('validateProposalJson enforces schema, max_steps, forbidden paths, and safe testCode', () => {
  assert.deepEqual(PROPOSAL_TYPES, ['prompt_patch', 'routing_rule', 'skill_draft', 'test_case']);
  assert.equal(validateProposalJson({
    id: 'p-1',
    title: 'Better routing',
    type: 'routing_rule',
    summary: 'Prefer RTX 3080 for coding',
    max_steps: 4
  }).valid, true);

  assert.equal(validateProposalJson(null).valid, false);
  assert.equal(validateProposalJson({ id: '', title: 'x', type: 'routing_rule', summary: 's', max_steps: 2 }).valid, false);
  assert.equal(validateProposalJson({ id: 'p-2', title: 'x', type: 'unknown', summary: 's', max_steps: 2 }).valid, false);
  assert.equal(validateProposalJson({ id: 'p-3', title: 'x', type: 'prompt_patch', summary: 's', max_steps: 12 }).valid, false);
  assert.equal(validateProposalJson({ id: 'p-4', title: 'x', type: 'prompt_patch', summary: 'edit src/auth.mjs', max_steps: 2 }).valid, false);
  assert.equal(validateProposalJson({ id: 'p-5', title: 'x', type: 'test_case', summary: 's', max_steps: 2, testCode: 'import cp from "child_process";' }).valid, false);
  assert.equal(validateProposalJson({ id: 'p-6', title: 'x', type: 'test_case', summary: 's', max_steps: 2, testCode: 'fs.rmSync("/tmp/x")' }).valid, false);
  assert.equal(validateProposalJson({ id: 'p-7', title: 'x', type: 'test_case', summary: 's', max_steps: 2, testCode: 'process.exit(1)' }).valid, false);
});

test('TaskLeaseManager persists JSONL + snapshot, survives simulated restart, and resumes checkpoint to DONE', () => {
  const tmpDir = makeTmpDir('tunlink-restart-');
  try {
    let nowMs = 1_000_000;
    const traces = [];
    const mgr1 = new TaskLeaseManager({
      dataDir: tmpDir,
      config: { leaseTtlMs: 25_000, maxAttempts: 3, maxFailuresPerNode: 2 },
      nowFn: () => nowMs,
      onTaskComplete: (t) => traces.push(t)
    });

    mgr1.createTask({ taskId: 'dur-1', instruction: 'multi-step build', idempotencyKey: 'idem-dur-1' });
    const l1 = mgr1.acquireLease('dur-1', 'node-a');
    assert.equal(l1.ok, true);
    assert.equal(l1.attemptId, 1);

    nowMs += 3000;
    const cp = mgr1.saveCheckpoint('dur-1', 1, {
      step_index: 2,
      tool_calls: [{ tool: 'read_file', path: 'a.js' }],
      output: { partial: 'ok' },
      idempotency_key: 'step-2-idem'
    });
    assert.equal(cp.ok, true);
    assert.equal(cp.status, TASK_LEASE_STATES.CHECKPOINTED);
    assert.equal(fs.existsSync(path.join(tmpDir, 'task-lease-journal.jsonl')), true);
    assert.equal(fs.existsSync(path.join(tmpDir, 'task-lease-state.json')), true);

    // Append a corrupted trailing line to simulate mid-write crash
    fs.appendFileSync(path.join(tmpDir, 'task-lease-journal.jsonl'), '{"broken":', 'utf8');

    // Simulate process restart with new manager instance
    const mgr2 = new TaskLeaseManager({
      dataDir: tmpDir,
      config: { leaseTtlMs: 25_000, maxAttempts: 3, maxFailuresPerNode: 2 },
      nowFn: () => nowMs,
      onTaskComplete: (t) => traces.push(t)
    });

    const restored = mgr2.getTask('dur-1');
    assert.ok(restored);
    assert.equal(restored.status, TASK_LEASE_STATES.CHECKPOINTED);
    assert.equal(restored.checkpoints.length, 1);
    assert.equal(restored.checkpoints[0].step_index, 2);
    assert.equal(restored.checkpoints[0].idempotency_key, 'step-2-idem');

    // Worker A dies -> watchdog expires lease -> requeues
    nowMs += 26_000;
    const sweep = mgr2.sweepExpiredLeases(nowMs);
    assert.equal(sweep.requeued.length, 1);
    assert.equal(mgr2.getTask('dur-1').history.some((h) => h.event === TASK_LEASE_STATES.FAILED_RETRYABLE), true);

    // Worker B resumes with attemptId=2 -> verifying -> completed
    const l2 = mgr2.acquireLease('dur-1', 'node-b');
    assert.equal(l2.attemptId, 2);
    assert.equal(l2.resumeCheckpoint.step_index, 2);

    const ver = mgr2.markVerifying('dur-1', 2, { check: 'unit' });
    assert.equal(ver.status, TASK_LEASE_STATES.VERIFYING);

    const done = mgr2.submitResult('dur-1', 2, { ok: true });
    assert.equal(done.accepted, true);
    assert.equal(mgr2.getTask('dur-1').status, TASK_LEASE_STATES.COMPLETED);
    assert.equal(traces.length, 1);
    assert.equal(traces[0].status, 'pass');
    assert.equal(traces[0].retries, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('2 failures on one node exclude that node and fall back to another node or cloud', () => {
  let nowMs = 50_000;
  const mgr = new TaskLeaseManager({
    config: { leaseTtlMs: 10_000, maxAttempts: 4, maxFailuresPerNode: 2 },
    nowFn: () => nowMs
  });

  mgr.createTask({ taskId: 'fb-1', instruction: 'code task', allowCloudFallback: true });

  // Failure 1 on node-a: NOT excluded yet
  mgr.acquireLease('fb-1', 'node-a');
  nowMs += 11_000;
  mgr.sweepExpiredLeases(nowMs);
  assert.equal(mgr.getTask('fb-1').failedNodes.includes('node-a'), false);
  assert.equal(mgr.getTask('fb-1').nodeFailureCounts['node-a'], 1);

  // Failure 2 on node-a: now excluded!
  mgr.acquireLease('fb-1', 'node-a');
  nowMs += 11_000;
  mgr.sweepExpiredLeases(nowMs);
  assert.equal(mgr.getTask('fb-1').failedNodes.includes('node-a'), true);

  // Dispatch with only node-a available -> cloud fallback
  const onlyA = [{
    nodeId: 'node-a',
    nodeName: 'NodeA',
    online: true,
    vramGb: 24,
    ollamaAvailable: true,
    hostSensor: { node_state: 'READY', vram_free: 20, max_ctx: 32768 }
  }];
  const dispatched = mgr.dispatchTask('fb-1', onlyA);
  assert.equal(dispatched.action, 'fallback_cloud');
  assert.equal(mgr.getTask('fb-1').status, TASK_LEASE_STATES.FALLBACK_CLOUD);
});

test('checkStepApproval does not block normal steps and pauses only when require_approval=true', () => {
  const mgr = new TaskLeaseManager();
  mgr.createTask({ taskId: 'app-1', instruction: 'approval test' });
  const l1 = mgr.acquireLease('app-1', 'node-a');

  const auto = mgr.checkStepApproval('app-1', l1.attemptId, { step_index: 1, title: 'read' });
  assert.equal(auto.approved, true);
  assert.equal(auto.paused, false);

  const paused = mgr.checkStepApproval('app-1', l1.attemptId, { step_index: 2, title: 'deploy prod', require_approval: true });
  assert.equal(paused.approved, false);
  assert.equal(paused.paused, true);
  assert.equal(mgr.getTask('app-1').status, TASK_LEASE_STATES.PAUSED_APPROVAL);

  // While paused, sweep does NOT expire it
  assert.equal(mgr.sweepExpiredLeases(Date.now() + 999_999).expired.length, 0);

  // Approve resumes to QUEUED
  const resumed = mgr.approveStep('app-1', { approver: 'tun' });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.status, TASK_LEASE_STATES.QUEUED);
});

test('PostTaskEvolutionManager enforces idle-only guard, sandbox tests, gatekeeper approval, nightly cap=3, and 2-failure cooldown', async () => {
  const tmpDir = makeTmpDir('tunlink-evo-');
  try {
    let nowMs = 1_000_000;
    let hostState = 'GAMING';
    let mainQueueEmpty = true;
    const telegramAlerts = [];
    const savedNotes = [];
    let reflectorImpl = async () => [
      {
        id: 'tc-1',
        title: 'Sanity test case',
        type: 'test_case',
        summary: 'Verify math helper',
        max_steps: 2,
        testCode: "import test from 'node:test'; import assert from 'node:assert/strict'; test('ok', () => assert.equal(2+2, 4));"
      },
      {
        id: 'pp-1',
        title: 'Improve prompt',
        type: 'prompt_patch',
        summary: 'Always cite exact line numbers',
        max_steps: 3
      },
      {
        id: 'extra-ignored',
        title: 'Third proposal must be dropped',
        type: 'routing_rule',
        summary: 'Should not run',
        max_steps: 2
      }
    ];

    const evo = new PostTaskEvolutionManager({
      dataDir: tmpDir,
      nowFn: () => nowMs,
      getHostState: () => hostState,
      isMainQueueEmpty: () => mainQueueEmpty,
      reflectorFn: (traces) => reflectorImpl(traces),
      notifyTelegramFn: async (msg) => telegramAlerts.push(msg),
      localMemory: { addNote: (n) => savedNotes.push(n) }
    });

    evo.enqueueTaskTrace({ taskId: 't-1', goal: 'fix bug', steps: 2, errors: [], retries: 0, latencyMs: 500, status: 'pass' });

    // Blocked while GAMING
    assert.equal(evo.canRunCycle(nowMs).reason, 'HOST_NOT_IDLE');

    // Blocked while main queue busy
    hostState = 'IDLE';
    mainQueueEmpty = false;
    assert.equal(evo.canRunCycle(nowMs).reason, 'MAIN_QUEUE_NOT_EMPTY');

    // Allowed when IDLE + main queue empty
    mainQueueEmpty = true;
    const r1 = await evo.runCycle({ nowMs });
    assert.equal(r1.ok, true);
    assert.equal(r1.results.length, 2); // capped at 2!

    const tc = r1.results.find((x) => x.id === 'tc-1');
    const pp = r1.results.find((x) => x.id === 'pp-1');
    assert.equal(tc.status, 'auto_saved');
    assert.equal(tc.sandboxPassed, true);
    assert.equal(fs.existsSync(tc.approvedPath), true);
    assert.equal(savedNotes.length, 1);

    assert.equal(pp.status, 'pending_approval');
    assert.equal(telegramAlerts.length, 1);

    const appOut = evo.approveProposal('pp-1', { approver: 'tun', nowMs });
    assert.equal(appOut.ok, true);
    assert.equal(appOut.proposal.status, 'approved');

    // Enforce maxCyclesPerNight = 3
    nowMs += 60_000;
    evo.enqueueTaskTrace({ taskId: 't-2', goal: 'g2', steps: 1, status: 'pass' });
    assert.equal((await evo.runCycle({ nowMs })).ok, true); // cycle 2

    nowMs += 60_000;
    evo.enqueueTaskTrace({ taskId: 't-3', goal: 'g3', steps: 1, status: 'pass' });
    assert.equal((await evo.runCycle({ nowMs })).ok, true); // cycle 3

    nowMs += 60_000;
    evo.enqueueTaskTrace({ taskId: 't-4', goal: 'g4', steps: 1, status: 'pass' });
    const blockedNight = await evo.runCycle({ nowMs });
    assert.equal(blockedNight.ok, false);
    assert.equal(blockedNight.reason, 'MAX_CYCLES_PER_NIGHT_REACHED');

    // Advance past night window -> test 2 consecutive failures trigger 45m cooldown
    nowMs += 13 * 60 * 60 * 1000;
    reflectorImpl = async () => [];
    const f1 = await evo.runCycle({ nowMs });
    assert.equal(f1.ok, false);
    assert.equal(f1.enteredCooldown, false);

    nowMs += 60_000;
    evo.enqueueTaskTrace({ taskId: 't-5', goal: 'g5', steps: 1, status: 'fail' });
    const f2 = await evo.runCycle({ nowMs });
    assert.equal(f2.ok, false);
    assert.equal(f2.enteredCooldown, true);
    assert.equal(evo.canRunCycle(nowMs + 1000).reason, 'IN_COOLDOWN');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PostTaskEvolutionManager hard-blocks at >= 80% disk cap and prunes traces/sandbox', async () => {
  const tmpDir = makeTmpDir('tunlink-evo-disk-');
  try {
    const evo = new PostTaskEvolutionManager({
      dataDir: tmpDir,
      config: { maxTracesFileBytes: 1024, maxSandboxDirs: 2 },
      getHostState: () => 'IDLE',
      isMainQueueEmpty: () => true,
      checkDiskGuardFn: () => ({
        allowed: false,
        maxUsedPercent: 80,
        blockedBy: [{ path: '/', usedPercent: 84 }],
        reason: 'disk >= 80%'
      }),
      reflectorFn: async () => []
    });
    evo.enqueueTaskTrace({ taskId: 't-disk', goal: 'test', steps: 1, status: 'pass' });
    assert.equal(evo.canRunCycle().reason, 'DISK_CAP_EXCEEDED');
    const forced = await evo.runCycle({ force: true });
    assert.equal(forced.skipped, true);
    assert.equal(forced.reason, 'DISK_CAP_EXCEEDED');

    // Create 4 sandbox dirs and verify pruning keeps at most 2
    for (let i = 1; i <= 4; i += 1) {
      const d = path.join(evo.sandboxDir, `sb-${i}`);
      fs.mkdirSync(d, { recursive: true });
      const t = new Date(Date.now() - (5 - i) * 60_000);
      fs.utimesSync(d, t, t);
    }
    evo._pruneSandboxDirs();
    assert.equal(fs.readdirSync(evo.sandboxDir).length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
