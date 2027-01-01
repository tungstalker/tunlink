import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isMacMiniM6Available,
  getAvailableMacMiniM6,
  isLocalFirstTask,
  roundRobinM6Index,
  resolveLocalFirstWorker,
  getM6Status,
} from '../../src/routing/local-first-policy.mjs';

test('isLocalFirstTask handles standard and map tasks', () => {
  assert.strictEqual(isLocalFirstTask('llm'), true);
  assert.strictEqual(isLocalFirstTask('map-1'), true);
  assert.strictEqual(isLocalFirstTask('map-42'), true);
  assert.strictEqual(isLocalFirstTask('unknown-task'), false);
  assert.strictEqual(isLocalFirstTask(null), false);
});

test('roundRobinM6Index handles edge cases safely', () => {
  assert.strictEqual(roundRobinM6Index(0, 2), 0);
  assert.strictEqual(roundRobinM6Index(1, 2), 1);
  assert.strictEqual(roundRobinM6Index(2, 2), 0);
  assert.strictEqual(roundRobinM6Index(5, 0), -1);
  assert.strictEqual(roundRobinM6Index(-3, 2), 1);
});

test('isMacMiniM6Available validates node online status and slots', () => {
  const validNode = {
    nodeName: 'Quangs-Mac-Mini.local',
    splashActive: true,
    slots: 1,
    maxSlots: 4,
  };
  assert.strictEqual(isMacMiniM6Available(validNode), true);

  const busyNode = {
    nodeName: 'Tungs-Mac-Mini.local',
    online: true,
    slots: 4,
    maxSlots: 4,
  };
  assert.strictEqual(isMacMiniM6Available(busyNode), false);

  const malformed = null;
  assert.strictEqual(isMacMiniM6Available(malformed), false);
});

test('resolveLocalFirstWorker handles malformed inputs and fallback gracefully', () => {
  const result1 = resolveLocalFirstWorker('llm', null, 0, null);
  assert.strictEqual(result1.strategy, 'fallback');
  assert.strictEqual(result1.engine, 'external-api');

  const m6Node = {
    nodeName: 'Quangs-Mac-Mini.local',
    splashActive: true,
    slots: 0,
    maxSlots: 4,
  };
  const result2 = resolveLocalFirstWorker('llm', [m6Node], 0, { forceCloud: true });
  assert.strictEqual(result2.strategy, 'fallback');

  const result3 = resolveLocalFirstWorker('llm', [m6Node], 0, {});
  assert.strictEqual(result3.strategy, 'local-first');
  assert.strictEqual(result3.nodeId, 'Quangs-Mac-Mini.local');
});

test('getM6Status computes metrics without throwing', () => {
  const status = getM6Status('not-an-array');
  assert.deepStrictEqual(status, { totalM6: 0, availableM6: 0, names: [] });
});

test('getAvailableMacMiniM6 handles non-array inputs and filters correctly', () => {
  assert.deepStrictEqual(getAvailableMacMiniM6(null), []);
  assert.deepStrictEqual(getAvailableMacMiniM6({}), []);
  const validNode = { nodeName: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0 };
  const invalidNode = { nodeName: 'Random-PC', online: true, slots: 0 };
  const res = getAvailableMacMiniM6([validNode, invalidNode]);
  assert.strictEqual(res.length, 1);
  assert.strictEqual(res[0].nodeName, 'Quangs-Mac-Mini.local');
});

test('getM6Status computes status for valid nodes array', () => {
  const nodes = [
    { nodeName: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0 },
    { nodeName: 'Tungs-Mac-Mini.local', splashActive: false, slots: 4 },
    { nodeName: 'Other-Node.local', online: true, slots: 0 }
  ];
  const status = getM6Status(nodes);
  assert.strictEqual(status.totalM6, 2);
  assert.strictEqual(status.availableM6, 1);
  assert.deepStrictEqual(status.names, ['Quangs-Mac-Mini.local']);
});
