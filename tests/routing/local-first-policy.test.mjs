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

test('isMacMiniM6Available validates node descriptors and availability', () => {
  assert.equal(isMacMiniM6Available(null), false);
  assert.equal(isMacMiniM6Available({}), false);
  assert.equal(isMacMiniM6Available({ nodeName: 'Unknown-PC', online: true }), false);
  
  const validNode = {
    nodeName: 'Quangs-Mac-Mini.local',
    splashActive: true,
    slots: 1,
    maxSlots: 4,
  };
  assert.equal(isMacMiniM6Available(validNode), true);

  const overloadedNode = {
    nodeName: 'Tungs-Mac-Mini.local',
    splashActive: true,
    slots: 4,
    maxSlots: 4,
  };
  assert.equal(isMacMiniM6Available(overloadedNode), false);
});

test('getAvailableMacMiniM6 filters correctly', () => {
  const nodes = [
    { nodeName: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0, maxSlots: 4 },
    { nodeName: 'Other-PC.local', online: true },
    { nodeName: 'Tungs-Mac-Mini.local', splashActive: false, online: false },
  ];
  const avail = getAvailableMacMiniM6(nodes);
  assert.equal(avail.length, 1);
  assert.equal(avail[0].nodeName, 'Quangs-Mac-Mini.local');
});

test('isLocalFirstTask identifies qualified task types', () => {
  assert.equal(isLocalFirstTask('llm'), true);
  assert.equal(isLocalFirstTask('MAP-1'), true);
  assert.equal(isLocalFirstTask('map-5'), true);
  assert.equal(isLocalFirstTask('writing'), true);
  assert.equal(isLocalFirstTask('database-backup'), false);
  assert.equal(isLocalFirstTask(null), false);
});

test('roundRobinM6Index computes stable indexes', () => {
  assert.equal(roundRobinM6Index(0, 3), 0);
  assert.equal(roundRobinM6Index(1, 3), 1);
  assert.equal(roundRobinM6Index(3, 3), 0);
  assert.equal(roundRobinM6Index(-1, 3), 1);
  assert.equal(roundRobinM6Index(2, 0), -1);
});

test('resolveLocalFirstWorker returns proper routing strategy', () => {
  const nodes = [
    { nodeName: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0, maxSlots: 4 },
  ];

  const resLocal = resolveLocalFirstWorker('llm', nodes, 0);
  assert.equal(resLocal.strategy, 'local-first');
  assert.equal(resLocal.engine, 'splash');
  assert.equal(resLocal.nodeId, 'Quangs-Mac-Mini.local');

  const resForceCloud = resolveLocalFirstWorker('llm', nodes, 0, { forceCloud: true });
  assert.equal(resForceCloud.strategy, 'fallback');
  assert.equal(resForceCloud.engine, 'external-api');

  const resNonLocalTask = resolveLocalFirstWorker('sql-query', nodes, 0);
  assert.equal(resNonLocalTask.strategy, 'fallback');
});

test('getM6Status returns correct cluster summary', () => {
  const nodes = [
    { nodeName: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0, maxSlots: 4 },
    { nodeName: 'Tungs-Mac-Mini.local', splashActive: false, online: false },
    { nodeName: 'Generic-Node', online: true },
  ];
  const status = getM6Status(nodes);
  assert.equal(status.totalM6, 2);
  assert.equal(status.availableM6, 1);
  assert.deepEqual(status.names, ['Quangs-Mac-Mini.local']);
});
