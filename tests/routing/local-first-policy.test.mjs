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

test('isLocalFirstTask correctly identifies valid tasks', () => {
  assert.equal(isLocalFirstTask('llm'), true);
  assert.equal(isLocalFirstTask('LLM'), true);
  assert.equal(isLocalFirstTask('map-1'), true);
  assert.equal(isLocalFirstTask('map-42'), true);
  assert.equal(isLocalFirstTask('analysis'), true);
  assert.equal(isLocalFirstTask('writing'), true);
  assert.equal(isLocalFirstTask('coding'), true);
  assert.equal(isLocalFirstTask('review'), true);
  assert.equal(isLocalFirstTask('test'), true);
  assert.equal(isLocalFirstTask('unsupported'), false);
  assert.equal(isLocalFirstTask(''), false);
  assert.equal(isLocalFirstTask(null), false);
  assert.equal(isLocalFirstTask(123), false);
});

test('roundRobinM6Index handles valid and edge indices', () => {
  assert.equal(roundRobinM6Index(0, 2), 0);
  assert.equal(roundRobinM6Index(1, 2), 1);
  assert.equal(roundRobinM6Index(2, 2), 0);
  assert.equal(roundRobinM6Index(-1, 2), 1);
  assert.equal(roundRobinM6Index(5, 0), -1);
  assert.equal(roundRobinM6Index('abc', 2), 0);
});

test('isMacMiniM6Available validates node state and slots', () => {
  const validNode = {
    nodeName: 'Quangs-Mac-Mini.local',
    splashActive: true,
    slots: 1,
    maxSlots: 4,
  };
  assert.equal(isMacMiniM6Available(validNode), true);

  const offlineNode = {
    nodeName: 'Quangs-Mac-Mini.local',
    splashActive: false,
  };
  assert.equal(isMacMiniM6Available(offlineNode), false);

  const fullNode = {
    nodeName: 'Tungs-Mac-Mini.local',
    online: true,
    slots: 4,
    maxSlots: 4,
  };
  assert.equal(isMacMiniM6Available(fullNode), false);

  const invalidPlatformNode = {
    nodeName: 'Random-PC',
    platform: 'win32',
    online: true,
  };
  assert.equal(isMacMiniM6Available(invalidPlatformNode), false);
  assert.equal(isMacMiniM6Available(null), false);
  assert.equal(isMacMiniM6Available({}), false);
});

test('getAvailableMacMiniM6 filters correctly', () => {
  const nodes = [
    { nodeName: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0, maxSlots: 4 },
    { nodeName: 'Other-PC', online: true },
    { nodeName: 'Tungs-Mac-Mini.local', splashActive: false, slots: 0, maxSlots: 4 },
  ];
  const available = getAvailableMacMiniM6(nodes);
  assert.equal(available.length, 1);
  assert.equal(available[0].nodeName, 'Quangs-Mac-Mini.local');
  assert.deepEqual(getAvailableMacMiniM6(null), []);
});

test('resolveLocalFirstWorker handles strategy and fallback', () => {
  const nodes = [
    { nodeId: 'm6-1', nodeName: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0, maxSlots: 4 },
  ];

  const res1 = resolveLocalFirstWorker('llm', nodes, 0, {});
  assert.equal(res1.strategy, 'local-first');
  assert.equal(res1.nodeId, 'm6-1');
  assert.equal(res1.engine, 'splash');

  const resForceCloud = resolveLocalFirstWorker('llm', nodes, 0, { forceCloud: true });
  assert.equal(resForceCloud.strategy, 'fallback');
  assert.equal(resForceCloud.engine, 'external-api');

  const resUnsupportedTask = resolveLocalFirstWorker('unknown-task', nodes, 0, {});
  assert.equal(resUnsupportedTask.strategy, 'fallback');

  const resNoNodes = resolveLocalFirstWorker('llm', [], 0, {});
  assert.equal(resNoNodes.strategy, 'fallback');
});

test('getM6Status reports counts and names accurately', () => {
  const nodes = [
    { nodeName: 'Quangs-Mac-Mini.local', splashActive: true, slots: 0, maxSlots: 4 },
    { nodeName: 'Tungs-Mac-Mini.local', splashActive: false },
    { nodeName: 'Generic-Node', online: true },
  ];
  const status = getM6Status(nodes);
  assert.equal(status.totalM6, 2);
  assert.equal(status.availableM6, 1);
  assert.deepEqual(status.names, ['Quangs-Mac-Mini.local']);
  assert.deepEqual(getM6Status(null), { totalM6: 0, availableM6: 0, names: [] });
});
