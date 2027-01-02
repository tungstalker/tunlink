import test from 'node:test';
import assert from 'node:assert/strict';
import {
  stripEscalationTitlePrefixes,
  buildEscalationTopicDedupeKey,
  EvolutionStrikeTracker,
  buildEvolutionEscalationPayload,
  findMatchingPendingEscalation,
  upsertEvolutionEscalation
} from '../../src/evolution/escalation-bridge.mjs';

test('stripEscalationTitlePrefixes handles empty, null, and prefixed titles with various tags', () => {
  assert.strictEqual(stripEscalationTitlePrefixes(''), '');
  assert.strictEqual(stripEscalationTitlePrefixes(null), '');
  assert.strictEqual(stripEscalationTitlePrefixes(undefined), '');
  assert.strictEqual(stripEscalationTitlePrefixes('Self-Evolve Policy Escalation: Fix bug (iss-123)'), 'Fix bug');
  assert.strictEqual(stripEscalationTitlePrefixes('Overnight Evolver Escalation - Refactor module (cycle-456)'), 'Refactor module');
  assert.strictEqual(stripEscalationTitlePrefixes('Evolution Gate Escalation: Test failure (evo-789)'), 'Test failure');
  assert.strictEqual(stripEscalationTitlePrefixes('Khắc phục lỗi: Lỗi kết nối (iss-999)'), 'Lỗi kết nối');
  assert.strictEqual(stripEscalationTitlePrefixes('Cần hỗ trợ: Cấu hình (cycle-001)'), 'Cấu hình');
  assert.strictEqual(stripEscalationTitlePrefixes('Plain title'), 'Plain title');
});

test('buildEscalationTopicDedupeKey generates topic or task key based on tokens and fallback', () => {
  const key1 = buildEscalationTopicDedupeKey({
    title: 'Fix authentication token expiry validation bug in server',
    taskGoal: 'Ensure token expiry is correctly validated'
  });
  assert.ok(key1.startsWith('evolution-escalation:topic:'));

  const key2 = buildEscalationTopicDedupeKey({
    taskKey: 'my-custom-task'
  });
  assert.strictEqual(key2, 'evolution-escalation:my-custom-task');

  const key3 = buildEscalationTopicDedupeKey({
    title: 'A',
    taskGoal: 'B',
    taskKey: 'fallback-task'
  });
  assert.strictEqual(key3, 'evolution-escalation:fallback-task');
});

test('EvolutionStrikeTracker tracks strikes, success, history, and resets', () => {
  const tracker = new EvolutionStrikeTracker({ maxStrikes: 2 });
  assert.strictEqual(tracker.getStrikes(''), 0);
  assert.strictEqual(tracker.getStrikes('task-a'), 0);

  const r1 = tracker.recordFailure('task-a', { reason: 'fail 1', tier: 1, decision: 'FAILED' });
  assert.strictEqual(r1.strikes, 1);
  assert.strictEqual(r1.shouldEscalate, false);
  assert.strictEqual(r1.taskKey, 'task-a');

  const r2 = tracker.recordFailure('task-a', { reason: 'fail 2', tier: 2 });
  assert.strictEqual(r2.strikes, 2);
  assert.strictEqual(r2.shouldEscalate, true);
  assert.equal(r2.history.length, 2);

  const succ = tracker.recordSuccess('task-a');
  assert.strictEqual(succ.reset, true);
  assert.strictEqual(tracker.getStrikes('task-a'), 0);

  const succEmpty = tracker.recordSuccess('');
  assert.strictEqual(succEmpty.reset, false);

  tracker.recordFailure('task-b', { reason: 'b1' });
  tracker.reset('task-b');
  assert.strictEqual(tracker.getStrikes('task-b'), 0);

  tracker.recordFailure('task-c', { reason: 'c1' });
  tracker.reset();
  assert.strictEqual(tracker.getStrikes('task-c'), 0);
});

test('buildEvolutionEscalationPayload builds correct payload structure with gate failures and arch link', () => {
  const payload = buildEvolutionEscalationPayload({
    taskKey: 'task-100',
    title: 'Gate failure',
    taskGoal: 'Fix gate',
    changedFiles: ['src/foo.mjs', '', '  '],
    archLinkUrl: 'http://localhost:3000/arch/link-123',
    gateResult: {
      decision: 'FAILED',
      tier: 2,
      summary: 'Size guard violation',
      checks: {
        policy: { allowed: false, decision: 'BLOCKED', blockedFiles: ['src/bar.mjs'] },
        sizeGuard: { ok: false, violations: [{ path: 'src/foo.mjs', loc: 450, maxLoc: 400 }] },
        boundaries: { ok: false, error: 'boundary violation' },
        tests: { ok: false, error: 'test failure' }
      }
    },
    strikes: 2,
    maxStrikes: 2,
    source: { jobId: 'job-99', subtaskId: 'sub-1', nodeName: 'TestNode', engine: 'evolution-gate', by: 'TestRunner' },
    attemptedSteps: ['Custom step 1']
  });
  assert.strictEqual(payload.title, 'Gate failure');
  assert.strictEqual(payload.kind, 'ai_advice');
  assert.ok(payload.detail.includes('TaskKey: task-100'));
  assert.ok(payload.detail.includes('SizeGuard:'));
  assert.ok(payload.detail.includes('Policy: BLOCKED'));
  assert.ok(payload.detail.includes('Ephemeral Arch Link: http://localhost:3000/arch/link-123'));
  assert.ok(payload.dedupeKey);
  assert.ok(payload.attemptedSteps.includes('Custom step 1'));
});

test('buildEvolutionEscalationPayload handles missing gateResult and defaults cleanly', () => {
  const payload = buildEvolutionEscalationPayload({
    taskKey: '',
    title: '',
    taskGoal: '',
    gateResult: null
  });
  assert.ok(payload.title.includes('Evolution Gate Escalation'));
  assert.ok(payload.detail.includes('TaskKey: evolution-task'));
  assert.ok(payload.blockerError);
});

test('findMatchingPendingEscalation and upsertEvolutionEscalation manage help requests and merging', () => {
  const items = [];
  const mockHelpRequests = {
    items,
    list: () => items,
    create: (p) => {
      const item = { id: 'hr-1', status: 'pending', attempts: 1, ...p };
      items.push(item);
      return item;
    },
    get: (id) => items.find((x) => x.id === id),
    _save: () => {}
  };

  const payload = {
    title: 'Fix parsing bug',
    taskGoal: 'Fix parsing bug in module',
    dedupeKey: 'evolution-escalation:topic:fix-parsing-bug',
    detail: 'TaskKey: t1\nStrikes: 2/2',
    severity: 'high',
    blockerError: 'Initial blocker'
  };

  const res1 = upsertEvolutionEscalation(mockHelpRequests, payload);
  assert.strictEqual(res1.created, true);
  assert.strictEqual(res1.merged, false);
  assert.ok(res1.item);

  // Second upsert should match dedupeKey and merge
  const res2 = upsertEvolutionEscalation(mockHelpRequests, {
    ...payload,
    detail: 'TaskKey: t1\nRetry attempt 2',
    blockerError: 'Updated blocker',
    severity: 'high',
    attemptedSteps: ['New retry step']
  });
  assert.strictEqual(res2.created, false);
  assert.strictEqual(res2.merged, true);
  assert.strictEqual(res2.item.attempts, 2);
  assert.ok(res2.item.detail.includes('Cập nhật lần 2'));

  const found = findMatchingPendingEscalation(mockHelpRequests, payload);
  assert.ok(found);
  assert.strictEqual(found.id, 'hr-1');

  // Upsert with null helpRequests
  const resNull = upsertEvolutionEscalation(null, payload);
  assert.strictEqual(resNull.ok, false);

  // Find matching with empty pending items
  const emptyHelpRequests = { items: [], list: () => [], get: () => null };
  assert.strictEqual(findMatchingPendingEscalation(emptyHelpRequests, payload), null);
  assert.strictEqual(findMatchingPendingEscalation(null, payload), null);
});

test('findMatchingPendingEscalation matches by semantic proposal duplication if dedupeKey differs', () => {
  const items = [
    {
      id: 'hr-semantic',
      status: 'pending',
      title: 'Resolve memory leak in parser',
      taskGoal: 'Fix memory leak'
    }
  ];
  const mockHelpRequests = { items, list: () => items };
  const found = findMatchingPendingEscalation(mockHelpRequests, {
    title: 'Resolve memory leak in parser',
    taskGoal: 'Fix memory leak',
    dedupeKey: 'evolution-escalation:different-key'
  });
  assert.ok(found);
  assert.strictEqual(found.id, 'hr-semantic');
});

test('escalation-bridge edge cases: empty inputs, strikes reset, and detail truncation', () => {
  const tracker = new EvolutionStrikeTracker({ maxStrikes: 1 });
  assert.strictEqual(tracker.getStrikes(''), 0);
  tracker.recordFailure('', { reason: '' });
  assert.strictEqual(tracker.getStrikes(''), 0);

  const payload = buildEvolutionEscalationPayload({
    taskKey: 'task-edge',
    title: 'A'.repeat(300),
    taskGoal: '',
    changedFiles: ['src/a.mjs', null, ''],
    gateResult: { decision: 'FAILED', summary: 'X'.repeat(5000), checks: { policy: { allowed: false, decision: 'BLOCKED', blockedFiles: ['src/a.mjs'] } } },
    attemptedSteps: Array.from({ length: 20 }, (_, i) => `Step ${i}`)
  });
  assert.ok(payload.title.length <= 180);
  assert.ok(payload.detail.length <= 4000);

  const items = [];
  const mockHR = {
    items,
    list: () => items,
    create: (p) => { const item = { id: 'hr-edge', status: 'pending', ...p }; items.push(item); return item; },
    get: (id) => items.find(x => x.id === id)
  };
  // Force long detail to test truncation in upsert
  const longPayload = {
    title: 'Long Detail Escalation',
    taskGoal: 'Test detail truncation',
    dedupeKey: 'evolution-escalation:long-detail',
    detail: 'A'.repeat(5000),
    severity: 'high'
  };
  upsertEvolutionEscalation(mockHR, longPayload);
  const res = upsertEvolutionEscalation(mockHR, {
    ...longPayload,
    detail: 'B'.repeat(1000)
  });
  assert.strictEqual(res.merged, true);
  assert.ok(res.item.detail.length <= 4000);
});

test('escalation-bridge extra coverage for failure branch and edge inputs', () => {
  const tracker = new EvolutionStrikeTracker({ maxStrikes: 2 });
  const res = tracker.recordFailure(null, { reason: '', tier: 'invalid' });
  assert.strictEqual(res.strikes, 1);
  assert.strictEqual(res.taskKey, 'default');

  const payload = buildEvolutionEscalationPayload({
    taskKey: 'task-extra',
    gateResult: { decision: 'FAILED', checks: { sizeGuard: { ok: false, reason: 'too large' } } }
  });
  assert.ok(payload.blockerError.includes('too large'));
});

test('escalation-bridge boundary validation and extra resilience checks', () => {
  const tracker = new EvolutionStrikeTracker({ maxStrikes: 3 });
  const failureInfo = tracker.recordFailure('resilience-task', { reason: 'boundary test', tier: 3, decision: 'BLOCKED' });
  assert.strictEqual(failureInfo.strikes, 1);
  assert.strictEqual(failureInfo.shouldEscalate, false);
  const cleanTitleResult = stripEscalationTitlePrefixes('Khắc phục lỗi: Boundary check failure (iss-555)');
  assert.strictEqual(cleanTitleResult, 'Boundary check failure');
});

test('escalation-bridge robustness for malformed helpRequests store without create', () => {
  const malformedHR = { get: () => null, list: () => [], items: [] };
  const res = upsertEvolutionEscalation(malformedHR, { title: 'Test Escalation' });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.created, false);
});

test('escalation-bridge explicit strike count verification for strict equality', () => {
  const tracker = new EvolutionStrikeTracker({ maxStrikes: 2 });
  const first = tracker.recordFailure('strict-task', { reason: 'test-reason' });
  assert.strictEqual(first.strikes, 1);
  const second = tracker.recordFailure('strict-task', { reason: 'test-reason-2' });
  assert.strictEqual(second.strikes, 2);
  assert.strictEqual(second.shouldEscalate, true);
});

test('escalation-bridge additional deep edge cases for null and malformed payloads', () => {
  const tracker = new EvolutionStrikeTracker({ maxStrikes: 1 });
  const resNullTask = tracker.recordFailure(null, { reason: null });
  assert.strictEqual(resNullTask.taskKey, 'default');
  assert.strictEqual(resNullTask.strikes, 1);

  const payload = buildEvolutionEscalationPayload({
    taskKey: '',
    title: '',
    taskGoal: '',
    changedFiles: null,
    gateResult: { decision: 'PASSED', checks: {} },
    attemptedSteps: null
  });
  assert.ok(payload.title);
  assert.ok(payload.taskGoal);
  assert.strictEqual(payload.source.nodeName, 'Local Evolution');
});

test('escalation-bridge validates payload structure and field constraints defensively', async () => {
  const payload = buildEvolutionEscalationPayload({
    taskKey: 'task-defensive',
    title: 'Defensive test',
    taskGoal: null,
    changedFiles: ['src/valid.mjs']
  });
  assert.strictEqual(typeof payload.taskGoal, 'string');
  assert.strictEqual(payload.detail.includes('Changed files: src/valid.mjs'), true);
});

test('escalation-bridge handles asynchronous handler failures and malformed inputs', async () => {
  const failingHR = {
    items: [],
    list: () => [],
    create: () => { throw new Error('Async store failure'); },
    get: () => null
  };
  let errorCaught = false;
  try {
    upsertEvolutionEscalation(failingHR, { title: 'Failure test', dedupeKey: 'evo-fail' });
  } catch (err) {
    errorCaught = true;
    assert.ok(err.message.includes('Async store failure'));
  }
  assert.strictEqual(errorCaught, true);
});
