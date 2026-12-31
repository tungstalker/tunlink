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

test('stripEscalationTitlePrefixes handles empty and prefixed titles', () => {
  assert.strictEqual(stripEscalationTitlePrefixes(''), '');
  assert.strictEqual(stripEscalationTitlePrefixes(null), '');
  assert.strictEqual(stripEscalationTitlePrefixes('Self-Evolve Policy Escalation: Fix bug (iss-123)'), 'Fix bug');
  assert.strictEqual(stripEscalationTitlePrefixes('Overnight Evolver Escalation - Refactor module'), 'Refactor module');
  assert.strictEqual(stripEscalationTitlePrefixes('Plain title'), 'Plain title');
});

test('buildEscalationTopicDedupeKey generates topic or task key', () => {
  const key1 = buildEscalationTopicDedupeKey({
    title: 'Fix authentication token expiry validation bug in server',
    taskGoal: 'Ensure token expiry is correctly validated'
  });
  assert.ok(key1.startsWith('evolution-escalation:topic:'));

  const key2 = buildEscalationTopicDedupeKey({
    taskKey: 'my-custom-task'
  });
  assert.strictEqual(key2, 'evolution-escalation:my-custom-task');
});

test('EvolutionStrikeTracker tracks strikes, success, and resets', () => {
  const tracker = new EvolutionStrikeTracker({ maxStrikes: 2 });
  assert.strictEqual(tracker.getStrikes('task-a'), 0);

  const r1 = tracker.recordFailure('task-a', { reason: 'fail 1', tier: 1 });
  assert.strictEqual(r1.strikes, 1);
  assert.strictEqual(r1.shouldEscalate, false);

  const r2 = tracker.recordFailure('task-a', { reason: 'fail 2', tier: 1 });
  assert.strictEqual(r2.strikes, 2);
  assert.strictEqual(r2.shouldEscalate, true);

  tracker.recordSuccess('task-a');
  assert.strictEqual(tracker.getStrikes('task-a'), 0);

  tracker.recordFailure('task-b', { reason: 'b1' });
  tracker.reset();
  assert.strictEqual(tracker.getStrikes('task-b'), 0);
});

test('buildEvolutionEscalationPayload builds correct payload structure', () => {
  const payload = buildEvolutionEscalationPayload({
    taskKey: 'task-100',
    title: 'Gate failure',
    taskGoal: 'Fix gate',
    changedFiles: ['src/foo.mjs'],
    gateResult: {
      decision: 'FAILED',
      tier: 2,
      summary: 'Size guard violation',
      checks: {
        sizeGuard: { ok: false, violations: [{ path: 'src/foo.mjs', loc: 450, maxLoc: 400 }] }
      }
    },
    strikes: 2,
    maxStrikes: 2
  });
  assert.strictEqual(payload.title, 'Gate failure');
  assert.strictEqual(payload.kind, 'ai_advice');
  assert.ok(payload.detail.includes('TaskKey: task-100'));
  assert.ok(payload.detail.includes('SizeGuard:'));
  assert.ok(payload.dedupeKey);
});

test('findMatchingPendingEscalation and upsertEvolutionEscalation manage help requests', () => {
  const items = [];
  const mockHelpRequests = {
    items,
    list: () => items,
    create: (p) => {
      const item = { id: 'hr-1', status: 'pending', attempts: 1, ...p };
      items.push(item);
      return item;
    },
    get: (id) => items.find((x) => x.id === id)
  };

  const payload = {
    title: 'Fix parsing bug',
    taskGoal: 'Fix parsing bug in module',
    dedupeKey: 'evolution-escalation:topic:fix-parsing-bug',
    detail: 'TaskKey: t1\nStrikes: 2/2',
    severity: 'high'
  };

  const res1 = upsertEvolutionEscalation(mockHelpRequests, payload);
  assert.strictEqual(res1.created, true);
  assert.strictEqual(res1.merged, false);
  assert.ok(res1.item);

  // Second upsert should match and merge
  const res2 = upsertEvolutionEscalation(mockHelpRequests, { ...payload, detail: 'TaskKey: t1\nRetry attempt 2' });
  assert.strictEqual(res2.created, false);
  assert.strictEqual(res2.merged, true);
  assert.strictEqual(res2.item.attempts, 2);

  const found = findMatchingPendingEscalation(mockHelpRequests, payload);
  assert.ok(found);
  assert.strictEqual(found.id, 'hr-1');
});
