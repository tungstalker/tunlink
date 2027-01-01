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

test('isMacMiniM6Available handles invalid or non-object inputs safely', () => {
  assert.equal(isMacMiniM6Available(null), false);
  assert.equal(isMacMiniM6Available(undefined), false);
  assert.equal(isMacMiniM6Available('not-an-object'), false);
  assert.equal(isMacMiniM6Available({}), false);
});

test('isMacMiniM6Available recognizes Mac Mini M6 nodes correctly', () => {
  const validNode = {
    nodeName: 'Quangs-Mac-Mini.local',
    online: true,
    slots: 1,
    maxSlots: 4,
  };
  assert.equal(isMacMiniM6Available(validNode), true);

  const offlineNode = {
    nodeName: 'Quangs-Mac-Mini.local',
    online: false,
    slots: 0,
    maxSlots: 4,
  };
  assert.equal(isMacMiniM6Available(offlineNode), false);

  const saturatedNode = {
    nodeName: 'Tungs-Mac-Mini.local',
    online: true,
    slots: 4,
    maxSlots: 4,
  };
  assert.equal(isMacMiniM6Available(saturatedNode), false);
});

test('getAvailableMacMiniM6 filters node lists accurately', () => {
  const nodes = [
    { nodeName: 'Quangs-Mac-Mini.local', online: true, slots: 0, maxSlots: 4 },
    { nodeName: 'GenericLinux.local', online: true, slots: 0, maxSlots: 4 },
    { nodeName: 'Tungs-Mac-Mini.local', online: false, slots: 0, maxSlots: 4 },
  ];
  const avail = getAvailableMacMiniM6(nodes);
  assert.equal(avail.length, 1);
  assert.equal(avail[0].nodeName, 'Quangs-Mac-Mini.local');
});

test('isLocalFirstTask validates task categories', () => {
  assert.equal(isLocalFirstTask('llm'), true);
  assert.equal(isLocalFirstTask('coding'), true);
  assert.equal(isLocalFirstTask('map-1'), true);
  assert.equal(isLocalFirstTask('map-99'), true);
  assert.equal(isLocalFirstTask('external-call'), false);
  assert.equal(isLocalFirstTask(null), false);
});

test('roundRobinM6Index distributes call indices evenly', () => {
  assert.equal(roundRobinM6Index(0, 2), 0);
  assert.equal(roundRobinM6Index(1, 2), 1);
  assert.equal(roundRobinM6Index(2, 2), 0);
  assert.equal(roundRobinM6Index(0, 0), -1);
});

test('resolveLocalFirstWorker returns local-first strategy or fallback', () => {
  const nodes = [
    { nodeId: 'm1', nodeName: 'Quangs-Mac-Mini.local', online: true, slots: 0, maxSlots: 4 },
  ];

  const res = resolveLocalFirstWorker('llm', nodes, 0, {});
  assert.equal(res.strategy, 'local-first');
  assert.equal(res.nodeId, 'm1');

  const fallbackRes = resolveLocalFirstWorker('unknown-task', nodes, 0, {});
  assert.equal(fallbackRes.strategy, 'fallback');
  assert.equal(fallbackRes.engine, 'external-api');

  const forcedCloud = resolveLocalFirstWorker('llm', nodes, 0, { forceCloud: true });
  assert.equal(forcedCloud.strategy, 'fallback');
});

test('getM6Status returns correct tally', () => {
  const nodes = [
    { nodeName: 'Quangs-Mac-Mini.local', online: true, slots: 1, maxSlots: 4 },
    { nodeName: 'OtherNode.local', online: true, slots: 0, maxSlots: 4 },
  ];
  const status = getM6Status(nodes);
  assert.equal(status.totalM6, 1);
  assert.equal(status.availableM6, 1);
  assert.deepEqual(status.names, ['Quangs-Mac-Mini.local']);
});

test('additional edge cases for local-first-policy input safety and robustness', () => {
  const resNull = resolveLocalFirstWorker(null, null, undefined, null);
  assert.equal(resNull.strategy, 'fallback');
  const resInvalid = resolveLocalFirstWorker(123, 'not-an-array', -5, 'not-an-object');
  assert.equal(resInvalid.strategy, 'fallback');
  assert.deepEqual(getM6Status(null), { totalM6: 0, availableM6: 0, names: [] });
  assert.equal(roundRobinM6Index(NaN, 3), 0);
});

test('getAvailableMacMiniM6 returns empty array for non-array input', () => {
  assert.deepEqual(getAvailableMacMiniM6(null), []);
  assert.deepEqual(getAvailableMacMiniM6(undefined), []);
  assert.deepEqual(getAvailableMacMiniM6('nodes'), []);
  assert.deepEqual(getAvailableMacMiniM6({}), []);
});

test('resolveLocalFirstWorker handles empty node list and missing options', () => {
  const res = resolveLocalFirstWorker('llm', [], 0);
  assert.equal(res.strategy, 'fallback');
  assert.equal(res.node, null);
  assert.equal(res.nodeId, null);
  assert.equal(res.engine, 'external-api');
});

test('resolveLocalFirstWorker treats missing allNodes as empty', () => {
  const res = resolveLocalFirstWorker('llm', undefined, 5, undefined);
  assert.equal(res.strategy, 'fallback');
});

test('isLocalFirstTask rejects empty and non-string values', () => {
  assert.equal(isLocalFirstTask(''), false);
  assert.equal(isLocalFirstTask(0), false);
  assert.equal(isLocalFirstTask({}), false);
  assert.equal(isLocalFirstTask([]), false);
});

test('roundRobinM6Index returns -1 for non-positive node counts', () => {
  assert.equal(roundRobinM6Index(5, 0), -1);
  assert.equal(roundRobinM6Index(5, -3), -1);
  assert.equal(roundRobinM6Index(5, null), -1);
});
