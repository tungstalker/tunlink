import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateForceDelegateGuard } from '../../src/routing/force-delegate-guard.mjs';

test('evaluateForceDelegateGuard with empty and malformed requests returns deterministic shape', () => {
  const r1 = evaluateForceDelegateGuard('', { roster: null, fallbackNode: null });
  assert.equal(r1.allow, true);
  assert.equal(r1.forceDelegate, false);
  assert.equal(typeof r1.reason, 'string');

  const r2 = evaluateForceDelegateGuard('chạy df -h', { roster: [], fallbackNode: null });
  assert.equal(r2.allow, true);
  assert.equal(r2.forceDelegate, true);
  assert.equal(typeof r2.matchedRule, 'string');
  assert.ok(Array.isArray(r2.suggestedSubtasks));
});
