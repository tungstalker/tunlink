import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isMacMiniM6Available,
  getAvailableMacMiniM6,
  isLocalFirstTask,
  roundRobinM6Index,
  resolveLocalFirstWorker,
  getM6Status
} from '../../src/routing/local-first-policy.mjs';

test('Local-First Policy tests', async (t) => {
  await t.test('isMacMiniM6Available returns false on missing or invalid node', () => {
    assert.strictEqual(isMacMiniM6Available(null), false);
    assert.strictEqual(isMacMiniM6Available(undefined), false);
    assert.strictEqual(isMacMiniM6Available({}), false);
  });

  await t.test('isLocalFirstTask identifies valid tasks', () => {
    assert.strictEqual(isLocalFirstTask('llm'), true);
    assert.strictEqual(isLocalFirstTask('map-1'), true);
    assert.strictEqual(isLocalFirstTask('unknown-task'), false);
    assert.strictEqual(isLocalFirstTask(null), false);
  });

  await t.test('roundRobinM6Index computes correct indices', () => {
    assert.strictEqual(roundRobinM6Index(0, 2), 0);
    assert.strictEqual(roundRobinM6Index(1, 2), 1);
    assert.strictEqual(roundRobinM6Index(2, 0), -1);
  });

  await t.test('resolveLocalFirstWorker falls back when no M6 nodes available', () => {
    const res = resolveLocalFirstWorker('llm', [], 0);
    assert.strictEqual(res.strategy, 'fallback');
    assert.strictEqual(res.engine, 'external-api');
  });

  await t.test('getM6Status counts correctly', () => {
    const status = getM6Status([{ name: 'Quangs-Mac-Mini.local', splashActive: true }]);
    assert.strictEqual(status.totalM6, 1);
    assert.strictEqual(status.availableM6, 1);
  });
});
