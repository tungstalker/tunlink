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

test('isMacMiniM6Available handles invalid inputs', () => {
  assert.strictEqual(isMacMiniM6Available(null), false);
  assert.strictEqual(isMacMiniM6Available(undefined), false);
  assert.strictEqual(isMacMiniM6Available({}), false);
});

test('isMacMiniM6Available detects valid M6 nodes', () => {
  const validNode = {
    nodeName: 'Quangs-Mac-Mini.local',
    online: true,
    splashActive: true,
    slots: 1,
    maxSlots: 4,
  };
  assert.strictEqual(isMacMiniM6Available(validNode), true);

  const busyNode = {
    nodeName: 'Tungs-Mac-Mini.local',
    online: true,
    splashActive: true,
    slots: 4,
    maxSlots: 4,
  };
  assert.strictEqual(isMacMiniM6Available(busyNode), false);
});

test('getAvailableMacMiniM6 filters correctly', () => {
  const nodes = [
    { nodeName: 'Quangs-Mac-Mini.local', online: true, splashActive: true, slots: 0, maxSlots: 4 },
    { nodeName: 'Offline-Box', online: false },
    { nodeName: 'Tungs-Mac-Mini.local', online: true, splashActive: true, slots: 4, maxSlots: 4 },
  ];
  const available = getAvailableMacMiniM6(nodes);
  assert.strictEqual(available.length, 1);
  assert.strictEqual(available[0].nodeName, 'Quangs-Mac-Mini.local');
});

test('isLocalFirstTask identifies valid tasks', () => {
  assert.strictEqual(isLocalFirstTask('llm'), true);
  assert.strictEqual(isLocalFirstTask('MAP-1'), true);
  assert.strictEqual(isLocalFirstTask('map-5'), true);
  assert.strictEqual(isLocalFirstTask('analysis'), true);
  assert.strictEqual(isLocalFirstTask('writing'), true);
  assert.strictEqual(isLocalFirstTask('unknown-task'), false);
  assert.strictEqual(isLocalFirstTask(null), false);
});

test('roundRobinM6Index computes correct indices', () => {
  assert.strictEqual(roundRobinM6Index(0, 3), 0);
  assert.strictEqual(roundRobinM6Index(1, 3), 1);
  assert.strictEqual(roundRobinM6Index(3, 3), 0);
  assert.strictEqual(roundRobinM6Index(-1, 3), 1);
  assert.strictEqual(roundRobinM6Index(0, 0), -1);
});

test('resolveLocalFirstWorker handles fallbacks and selections', () => {
  const nodes = [
    { nodeName: 'Quangs-Mac-Mini.local', online: true, splashActive: true, slots: 0, maxSlots: 4 },
  ];
  
  const resCloud = resolveLocalFirstWorker('llm', nodes, 0, { forceCloud: true });
  assert.strictEqual(resCloud.strategy, 'fallback');
  assert.strictEqual(resCloud.engine, 'external-api');

  const resTask = resolveLocalFirstWorker('unknown-task', nodes, 0);
  assert.strictEqual(resTask.strategy, 'fallback');

  const resLocal = resolveLocalFirstWorker('llm', nodes, 0);
  assert.strictEqual(resLocal.strategy, 'local-first');
  assert.strictEqual(resLocal.nodeId, 'Quangs-Mac-Mini.local');
});

test('getM6Status reports correct metrics', () => {
  const nodes = [
    { nodeName: 'Quangs-Mac-Mini.local', online: true, splashActive: true, slots: 0, maxSlots: 4 },
    { nodeName: 'Other-Node', online: true },
  ];
  const status = getM6Status(nodes);
  assert.strictEqual(status.totalM6, 1);
  assert.strictEqual(status.availableM6, 1);
  assert.deepEqual(status.names, ['Quangs-Mac-Mini.local']);
  
  assert.deepEqual(getM6Status(null), { totalM6: 0, availableM6: 0, names: [] });
});
