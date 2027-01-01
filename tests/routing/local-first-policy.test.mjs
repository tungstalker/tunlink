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

test('isMacMiniM6Available handles non-objects and invalid nodes safely', () => {
  assert.equal(isMacMiniM6Available(null), false);
  assert.equal(isMacMiniM6Available(undefined), false);
  assert.equal(isMacMiniM6Available('string'), false);
  assert.equal(isMacMiniM6Available({}), false);
  assert.equal(isMacMiniM6Available({ name: 'Quangs-Mac-Mini.local', online: false }), false);
});

test('isMacMiniM6Available correctly detects valid online Mac Mini M6', () => {
  const node = {
    name: 'Quangs-Mac-Mini.local',
    online: true,
    slots: 1,
    maxSlots: 4,
  };
  assert.equal(isMacMiniM6Available(node), true);
});

test('getAvailableMacMiniM6 filters non-arrays and unavailable nodes', () => {
  assert.deepEqual(getAvailableMacMiniM6(null), []);
  assert.deepEqual(getAvailableMacMiniM6('not-array'), []);
  
  const nodes = [
    { name: 'Quangs-Mac-Mini.local', online: true, slots: 0, maxSlots: 4 },
    { name: 'OtherNode', online: true, slots: 0, maxSlots: 4 },
    { name: 'Tungs-Mac-Mini.local', online: false, slots: 0, maxSlots: 4 },
  ];
  const available = getAvailableMacMiniM6(nodes);
  assert.equal(available.length, 1);
  assert.equal(available[0].name, 'Quangs-Mac-Mini.local');
});

test('isLocalFirstTask validates task types correctly', () => {
  assert.equal(isLocalFirstTask('llm'), true);
  assert.equal(isLocalFirstTask('MAP-1'), true);
  assert.equal(isLocalFirstTask('map-99'), true);
  assert.equal(isLocalFirstTask('analysis'), true);
  assert.equal(isLocalFirstTask('unsupported-task'), false);
  assert.equal(isLocalFirstTask(null), false);
  assert.equal(isLocalFirstTask(123), false);
});

test('roundRobinM6Index calculates indices properly', () => {
  assert.equal(roundRobinM6Index(0, 2), 0);
  assert.equal(roundRobinM6Index(1, 2), 1);
  assert.equal(roundRobinM6Index(2, 2), 0);
  assert.equal(roundRobinM6Index(0, 0), -1);
  assert.equal(roundRobinM6Index(-5, 3), 2);
});

test('resolveLocalFirstWorker respects forceCloud and unsupported tasks', () => {
  const nodes = [{ name: 'Quangs-Mac-Mini.local', online: true, slots: 0, maxSlots: 4 }];
  const res1 = resolveLocalFirstWorker('llm', nodes, 0, { forceCloud: true });
  assert.equal(res1.strategy, 'fallback');
  assert.equal(res1.engine, 'external-api');

  const res2 = resolveLocalFirstWorker('unknown-task', nodes, 0);
  assert.equal(res2.strategy, 'fallback');
});

test('resolveLocalFirstWorker successfully routes to local M6 node', () => {
  const nodes = [{ name: 'Quangs-Mac-Mini.local', online: true, slots: 0, maxSlots: 4, nodeId: 'm6-1' }];
  const res = resolveLocalFirstWorker('llm', nodes, 0);
  assert.equal(res.strategy, 'local-first');
  assert.equal(res.nodeId, 'm6-1');
});

test('getM6Status returns correct summaries for invalid or valid inputs', () => {
  assert.deepEqual(getM6Status(null), { totalM6: 0, availableM6: 0, names: [] });
  
  const nodes = [
    { name: 'Quangs-Mac-Mini.local', online: true, slots: 0, maxSlots: 4 },
    { name: 'Tungs-Mac-Mini.local', online: false, slots: 0, maxSlots: 4 },
    { name: 'OtherNode', online: true, slots: 0, maxSlots: 4 },
  ];
  const status = getM6Status(nodes);
  assert.equal(status.totalM6, 2);
  assert.equal(status.availableM6, 1);
  assert.deepEqual(status.names, ['Quangs-Mac-Mini.local']);
});
