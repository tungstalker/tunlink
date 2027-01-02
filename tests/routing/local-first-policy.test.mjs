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

import localFirstPolicy from '../../src/routing/local-first-policy.mjs';
const mockNodes = [
  { nodeName: 'Quangs-Mac-Mini.local', online: true, splashActive: true, slots: 2, maxSlots: 4 },
  { nodeName: 'Tungs-Mac-Mini.local', online: true, splashActive: true, slots: 3, maxSlots: 4 },
  { nodeName: 'Other-Node.local', online: true, splashActive: true, slots: 1, maxSlots: 2 },
];

const mockTaskType = 'llm';

// Test isMacMiniM6Available
const testNode1 = { nodeName: 'Quangs-Mac-Mini.local', online: true, splashActive: true, slots: 2, maxSlots: 4 };
const testNode2 = { nodeName: 'Other-Node.local', online: true, splashActive: true, slots: 1, maxSlots: 2 };

test('isMacMiniM6Available should return true for a valid Mac Mini M6 node', () => {
  assert.strictEqual(localFirstPolicy.isMacMiniM6Available(testNode1), true);
});

test('isMacMiniM6Available should return false for a non-Mac Mini M6 node', () => {
  assert.strictEqual(localFirstPolicy.isMacMiniM6Available(testNode2), false);
});

// Test getAvailableMacMiniM6
const availableNodes = localFirstPolicy.getAvailableMacMiniM6(mockNodes);

test('getAvailableMacMiniM6 should return an array of available Mac Mini M6 nodes', () => {
  assert.strictEqual(availableNodes.length, 2);
  assert.strictEqual(availableNodes[0].nodeName, 'Quangs-Mac-Mini.local');
  assert.strictEqual(availableNodes[1].nodeName, 'Tungs-Mac-Mini.local');
});

// Test isLocalFirstTask
const validTaskType = 'llm';
const invalidTaskType = 'invalid-task';

test('isLocalFirstTask should return true for a valid local-first task type', () => {
  assert.strictEqual(localFirstPolicy.isLocalFirstTask(validTaskType), true);
});

test('isLocalFirstTask should return false for an invalid local-first task type', () => {
  assert.strictEqual(localFirstPolicy.isLocalFirstTask(invalidTaskType), false);
});

// Test roundRobinM6Index
const callIndex = 0;
const nodeCount = 2;

test('roundRobinM6Index should return the correct index for round-robin distribution', () => {
  assert.strictEqual(localFirstPolicy.roundRobinM6Index(callIndex, nodeCount), 0);
});

// Test resolveLocalFirstWorker
const resolvedWorker = localFirstPolicy.resolveLocalFirstWorker(mockTaskType, mockNodes, callIndex);

test('resolveLocalFirstWorker should return a valid local-first worker node', () => {
  assert.strictEqual(resolvedWorker.strategy, 'local-first');
  assert.strictEqual(resolvedWorker.node.nodeName, 'Quangs-Mac-Mini.local');
  assert.strictEqual(resolvedWorker.nodeId, 'Quangs-Mac-Mini.local');
  assert.strictEqual(resolvedWorker.engine, 'splash');
});

// Test getM6Status
const m6Status = localFirstPolicy.getM6Status(mockNodes);

test('getM6Status should return the correct M6 status', () => {
  assert.strictEqual(m6Status.totalM6, 2);
  assert.strictEqual(m6Status.availableM6, 2);
  assert.deepStrictEqual(m6Status.names, ['Quangs-Mac-Mini.local', 'Tungs-Mac-Mini.local']);
});

test('isMacMiniM6Available handles extreme edge cases', () => {
  assert.strictEqual(isMacMiniM6Available({}), false);
  assert.strictEqual(isMacMiniM6Available({ nodeName: 'Unknown' }), false);
  assert.strictEqual(isMacMiniM6Available({ nodeName: 'Quangs-Mac-Mini.local', online: true, slots: 5, maxSlots: 4 }), false);
});

test('resolveLocalFirstWorker handles null/undefined inputs gracefully', () => {
  const res = resolveLocalFirstWorker(null, null, 0, null);
  assert.strictEqual(res.strategy, 'fallback');
  assert.strictEqual(res.engine, 'external-api');
});

test('isLocalFirstTask handles non-string inputs', () => {
  assert.strictEqual(isLocalFirstTask(123), false);
  assert.strictEqual(isLocalFirstTask({}), false);
  assert.strictEqual(isLocalFirstTask(undefined), false);
});

test('roundRobinM6Index handles non-numeric callIndex', () => {
  assert.strictEqual(roundRobinM6Index('abc', 2), 0);
  assert.strictEqual(roundRobinM6Index(NaN, 2), 0);
});

test('getM6Status handles non-array input', () => {
  const status = getM6Status('not-an-array');
  assert.strictEqual(status.totalM6, 0);
  assert.strictEqual(status.availableM6, 0);
  assert.deepStrictEqual(status.names, []);
});

test('isLocalFirstTask correctly identifies tasks', () => {
  assert.equal(isLocalFirstTask('llm'), true);
  assert.equal(isLocalFirstTask('MAP-1'), true);
  assert.equal(isLocalFirstTask('unknown-task'), false);
  assert.equal(isLocalFirstTask(null), false);
});

test('roundRobinM6Index handles indices and bounds', () => {
  assert.equal(roundRobinM6Index(0, 2), 0);
  assert.equal(roundRobinM6Index(1, 2), 1);
  assert.equal(roundRobinM6Index(2, 2), 0);
  assert.equal(roundRobinM6Index(5, 0), -1);
});

test('isMacMiniM6Available validates node state correctly', () => {
  const validNode = {
    name: 'Quangs-Mac-Mini.local',
    splashActive: true,
    slots: 1,
    maxSlots: 4,
  };
  assert.equal(isMacMiniM6Available(validNode), true);

  const offlineNode = {
    name: 'Quangs-Mac-Mini.local',
    splashActive: false,
  };
  assert.equal(isMacMiniM6Available(offlineNode), false);

  const invalidNode = null;
  assert.equal(isMacMiniM6Available(invalidNode), false);
});

test('resolveLocalFirstWorker routes correctly or falls back', () => {
  const nodes = [
    {
      name: 'Tungs-Mac-Mini.local',
      splashActive: true,
      slots: 0,
      maxSlots: 4,
    },
  ];

  const res = resolveLocalFirstWorker('llm', nodes, 0);
  assert.equal(res.strategy, 'local-first');
  assert.equal(res.nodeId, 'Tungs-Mac-Mini.local');

  const fallbackRes = resolveLocalFirstWorker('unknown-task', nodes, 0);
  assert.equal(fallbackRes.strategy, 'fallback');
  assert.equal(fallbackRes.node, null);
});

test('getM6Status reports counts and names accurately', () => {
  const nodes = [
    { name: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0, maxSlots: 4 },
    { name: 'OtherNode.local', online: true },
  ];
  const status = getM6Status(nodes);
  assert.equal(status.totalM6, 1);
  assert.equal(status.availableM6, 1);
  assert.deepEqual(status.names, ['Quangs-Mac-Mini.local']);
});

test('isLocalFirstTask handles invalid inputs gracefully', () => {
  assert.strictEqual(isLocalFirstTask(null), false);
  assert.strictEqual(isLocalFirstTask(''), false);
  assert.strictEqual(isLocalFirstTask(123), false);
  assert.strictEqual(isLocalFirstTask('llm'), true);
  assert.strictEqual(isLocalFirstTask('MAP-1'), true);
  assert.strictEqual(isLocalFirstTask('unknown'), false);
});

test('isMacMiniM6Available validates node health and slots', () => {
  assert.strictEqual(isMacMiniM6Available(null), false);
  assert.strictEqual(isMacMiniM6Available({}), false);

  const validNode = {
    nodeName: 'Quangs-Mac-Mini.local',
    online: true,
    slots: 1,
    maxSlots: 4,
  };
  assert.strictEqual(isMacMiniM6Available(validNode), true);

  const overloadedNode = {
    nodeName: 'Quangs-Mac-Mini.local',
    online: true,
    slots: 4,
    maxSlots: 4,
  };
  assert.strictEqual(isMacMiniM6Available(overloadedNode), false);
});

test('roundRobinM6Index computes correct indices', () => {
  assert.strictEqual(roundRobinM6Index(0, 2), 0);
  assert.strictEqual(roundRobinM6Index(1, 2), 1);
  assert.strictEqual(roundRobinM6Index(2, 2), 0);
  assert.strictEqual(roundRobinM6Index(-1, 2), 1);
  assert.strictEqual(roundRobinM6Index(0, 0), -1);
});

test('resolveLocalFirstWorker fallback and success paths', () => {
  const res1 = resolveLocalFirstWorker('unknown-task', []);
  assert.strictEqual(res1.strategy, 'fallback');
  assert.strictEqual(res1.engine, 'external-api');

  const nodes = [
    {
      nodeName: 'Tungs-Mac-Mini.local',
      online: true,
      slots: 0,
      maxSlots: 4,
    },
  ];
  const res2 = resolveLocalFirstWorker('llm', nodes);
  assert.strictEqual(res2.strategy, 'local-first');
  assert.strictEqual(res2.nodeId, 'Tungs-Mac-Mini.local');
});

test('getM6Status returns correct counters and names', () => {
  const nodes = [
    { nodeName: 'Quangs-Mac-Mini.local', online: true, slots: 0, maxSlots: 2 },
    { nodeName: 'OtherNode.local', online: true, slots: 0, maxSlots: 2 },
  ];
  const status = getM6Status(nodes);
  assert.strictEqual(status.totalM6, 1);
  assert.strictEqual(status.availableM6, 1);
  assert.deepStrictEqual(status.names, ['Quangs-Mac-Mini.local']);
});

test('local-first-policy handles empty and malformed options safely', () => {
  const result = resolveLocalFirstWorker('llm', [], 0, null);
  assert.strictEqual(result.strategy, 'fallback');
  assert.strictEqual(result.engine, 'external-api');
  const emptyRes = resolveLocalFirstWorker({});
  assert.strictEqual(emptyRes.strategy, 'fallback');
});

test('resolveLocalFirstWorker handles edge cases with zero nodes and non-object options', () => {
  const res = resolveLocalFirstWorker('llm', [], 0, null);
  assert.strictEqual(res.strategy, 'fallback');
  assert.strictEqual(res.engine, 'external-api');
});

test('isMacMiniM6Available handles nodes with null or missing slots and platform metadata', () => {
  const node = { nodeName: 'Quangs-Mac-Mini.local', online: true, platform: 'darwin', slots: null, maxSlots: null };
  assert.strictEqual(isMacMiniM6Available(node), true);
});

test('localFirstPolicy additional defensive edge case verification', () => {
  const extremeRes = resolveLocalFirstWorker('llm', [{ nodeName: 'Quangs-Mac-Mini.local', online: true, slots: 0, maxSlots: 4 }], NaN);
  assert.strictEqual(extremeRes.strategy, 'local-first');
  const statusEdge = getM6Status([{ nodeId: 'unknown-id' }]);
  assert.strictEqual(statusEdge.totalM6, 0);
  assert.strictEqual(isLocalFirstTask('   '), false);
});

test('isLocalFirstTask handles valid and invalid task types', () => {
  assert.strictEqual(isLocalFirstTask('llm'), true);
  assert.strictEqual(isLocalFirstTask('LLM'), true);
  assert.strictEqual(isLocalFirstTask('map-1'), true);
  assert.strictEqual(isLocalFirstTask('map-99'), true);
  assert.strictEqual(isLocalFirstTask('coding'), true);
  assert.strictEqual(isLocalFirstTask('unknown-task'), false);
  assert.strictEqual(isLocalFirstTask(null), false);
  assert.strictEqual(isLocalFirstTask(123), false);
});

test('roundRobinM6Index calculates correct ring index', () => {
  assert.strictEqual(roundRobinM6Index(0, 3), 0);
  assert.strictEqual(roundRobinM6Index(1, 3), 1);
  assert.strictEqual(roundRobinM6Index(3, 3), 0);
  assert.strictEqual(roundRobinM6Index(-1, 3), 1);
  assert.strictEqual(roundRobinM6Index(0, 0), -1);
  assert.strictEqual(roundRobinM6Index(2, 'invalid'), -1);
});

test('isMacMiniM6Available validates node availability correctly', () => {
  assert.strictEqual(isMacMiniM6Available(null), false);
  assert.strictEqual(isMacMiniM6Available({}), false);
  
  const validM6 = {
    nodeName: 'Quangs-Mac-Mini.local',
    splashActive: true,
    slots: 1,
    maxSlots: 4,
  };
  assert.strictEqual(isMacMiniM6Available(validM6), true);

  const overloadedM6 = {
    nodeName: 'Quangs-Mac-Mini.local',
    splashActive: true,
    slots: 4,
    maxSlots: 4,
  };
  assert.strictEqual(isMacMiniM6Available(overloadedM6), false);

  const offlineM6 = {
    nodeName: 'Quangs-Mac-Mini.local',
    splashActive: false,
  };
  assert.strictEqual(isMacMiniM6Available(offlineM6), false);
});

test('getAvailableMacMiniM6 filters available nodes', () => {
  const nodes = [
    { nodeName: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0, maxSlots: 4 },
    { nodeName: 'Other-Node.local', online: true },
    { nodeName: 'Tungs-Mac-Mini.local', splashActive: false },
  ];
  const avail = getAvailableMacMiniM6(nodes);
  assert.strictEqual(avail.length, 1);
  assert.strictEqual(avail[0].nodeName, 'Quangs-Mac-Mini.local');
  assert.deepEqual(getAvailableMacMiniM6(null), []);
});

test('resolveLocalFirstWorker resolves strategies correctly', () => {
  const nodes = [
    { nodeId: 'm6-1', nodeName: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0, maxSlots: 4 },
  ];

  const resLocal = resolveLocalFirstWorker('llm', nodes, 0);
  assert.strictEqual(resLocal.strategy, 'local-first');
  assert.strictEqual(resLocal.nodeId, 'm6-1');

  const resCloud = resolveLocalFirstWorker('llm', nodes, 0, { forceCloud: true });
  assert.strictEqual(resCloud.strategy, 'fallback');
  assert.strictEqual(resCloud.engine, 'external-api');

  const resUnknownTask = resolveLocalFirstWorker('unknown', nodes, 0);
  assert.strictEqual(resUnknownTask.strategy, 'fallback');
});

test('getM6Status computes correct statistics', () => {
  const nodes = [
    { nodeName: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0, maxSlots: 4 },
    { nodeName: 'Tungs-Mac-Mini.local', splashActive: false },
    { nodeName: 'Random.local', online: true },
  ];
  const status = getM6Status(nodes);
  assert.strictEqual(status.totalM6, 2);
  assert.strictEqual(status.availableM6, 1);
  assert.deepEqual(status.names, ['Quangs-Mac-Mini.local']);
  assert.deepEqual(getM6Status(null), { totalM6: 0, availableM6: 0, names: [] });
});
