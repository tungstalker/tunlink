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

test('isLocalFirstTask identifies valid and invalid task types', () => {
  assert.strictEqual(isLocalFirstTask('llm'), true);
  assert.strictEqual(isLocalFirstTask('MAP-1'), true);
  assert.strictEqual(isLocalFirstTask('analysis'), true);
  assert.strictEqual(isLocalFirstTask('unknown-task'), false);
  assert.strictEqual(isLocalFirstTask(null), false);
  assert.strictEqual(isLocalFirstTask(123), false);
});

test('roundRobinM6Index computes correct indices and handles edge cases', () => {
  assert.strictEqual(roundRobinM6Index(0, 2), 0);
  assert.strictEqual(roundRobinM6Index(1, 2), 1);
  assert.strictEqual(roundRobinM6Index(2, 2), 0);
  assert.strictEqual(roundRobinM6Index(-1, 2), 1);
  assert.strictEqual(roundRobinM6Index(5, 0), -1);
});

test('isMacMiniM6Available checks availability of M6 nodes correctly', () => {
  const validNode = {
    name: 'Quangs-Mac-Mini.local',
    splashActive: true,
    slots: 1,
    maxSlots: 4
  };
  assert.strictEqual(isMacMiniM6Available(validNode), true);

  const fullNode = {
    name: 'Quangs-Mac-Mini.local',
    splashActive: true,
    slots: 4,
    maxSlots: 4
  };
  assert.strictEqual(isMacMiniM6Available(fullNode), false);

  const offlineNode = {
    name: 'Tungs-Mac-Mini.local',
    splashActive: false,
    slots: 0,
    maxSlots: 4
  };
  assert.strictEqual(isMacMiniM6Available(offlineNode), false);

  assert.strictEqual(isMacMiniM6Available(null), false);
  assert.strictEqual(isMacMiniM6Available({}), false);
});

test('getAvailableMacMiniM6 filters list of nodes', () => {
  const nodes = [
    { name: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0, maxSlots: 4 },
    { name: 'Other-Node', splashActive: true, slots: 0, maxSlots: 4 },
    { name: 'Tungs-Mac-Mini.local', splashActive: false, slots: 0, maxSlots: 4 },
  ];
  const available = getAvailableMacMiniM6(nodes);
  assert.strictEqual(available.length, 1);
  assert.strictEqual(available[0].name, 'Quangs-Mac-Mini.local');
});

test('resolveLocalFirstWorker returns local-first strategy when M6 available, fallback otherwise', () => {
  const nodes = [
    { name: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0, maxSlots: 4 }
  ];

  const res = resolveLocalFirstWorker('llm', nodes, 0);
  assert.strictEqual(res.strategy, 'local-first');
  assert.strictEqual(res.engine, 'splash');
  assert.strictEqual(res.nodeId, 'Quangs-Mac-Mini.local');

  const resFallbackTask = resolveLocalFirstWorker('unknown-task', nodes, 0);
  assert.strictEqual(resFallbackTask.strategy, 'fallback');
  assert.strictEqual(resFallbackTask.engine, 'external-api');

  const resForceCloud = resolveLocalFirstWorker('llm', nodes, 0, { forceCloud: true });
  assert.strictEqual(resForceCloud.strategy, 'fallback');

  const resEmptyNodes = resolveLocalFirstWorker('llm', [], 0);
  assert.strictEqual(resEmptyNodes.strategy, 'fallback');
});

test('getM6Status reports status correctly', () => {
  const nodes = [
    { name: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0, maxSlots: 4 },
    { name: 'Tungs-Mac-Mini.local', splashActive: false, slots: 0, maxSlots: 4 },
    { name: 'Random-Node', online: true }
  ];
  const status = getM6Status(nodes);
  assert.strictEqual(status.totalM6, 2);
  assert.strictEqual(status.availableM6, 1);
  assert.deepStrictEqual(status.names, ['Quangs-Mac-Mini.local']);

  assert.deepStrictEqual(getM6Status(null), { totalM6: 0, availableM6: 0, names: [] });
});
