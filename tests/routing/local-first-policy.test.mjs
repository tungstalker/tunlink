import test from 'node:test';
import assert from 'node:assert/strict';
import localFirstPolicy from '../../src/routing/local-first-policy.mjs';

const { isMacMiniM6Available, getAvailableMacMiniM6, isLocalFirstTask, roundRobinM6Index, resolveLocalFirstWorker, getM6Status } = localFirstPolicy;

const mockNodes = [
  { nodeName: 'Quangs-Mac-Mini.local', online: true, splashActive: true, slots: 2, maxSlots: 4 },
  { nodeName: 'Tungs-Mac-Mini.local', online: true, splashActive: true, slots: 3, maxSlots: 4 },
  { nodeName: 'Other-Node.local', online: true, splashActive: true, slots: 2, maxSlots: 4 },
];

const mockTaskType = 'llm';

// Test isMacMiniM6Available
{
  test('should return true for a valid Mac Mini M6 node', () => {
    const node = { nodeName: 'Quangs-Mac-Mini.local', online: true, splashActive: true, slots: 2, maxSlots: 4 };
    assert.strictEqual(isMacMiniM6Available(node), true);
  });

  test('should return false for a non-Mac Mini M6 node', () => {
    const node = { nodeName: 'Other-Node.local', online: true, splashActive: true, slots: 2, maxSlots: 4 };
    assert.strictEqual(isMacMiniM6Available(node), false);
  });
}

// Test getAvailableMacMiniM6
{
  test('should return available Mac Mini M6 nodes', () => {
    const availableNodes = getAvailableMacMiniM6(mockNodes);
    assert.strictEqual(availableNodes.length, 2);
    assert.strictEqual(availableNodes[0].nodeName, 'Quangs-Mac-Mini.local');
    assert.strictEqual(availableNodes[1].nodeName, 'Tungs-Mac-Mini.local');
  });
}

// Test isLocalFirstTask
{
  test('should return true for a local-first task type', () => {
    assert.strictEqual(isLocalFirstTask(mockTaskType), true);
  });

  test('should return false for a non-local-first task type', () => {
    assert.strictEqual(isLocalFirstTask('other-task'), false);
  });
}

// Test roundRobinM6Index
{
  test('should return a valid index for round-robin distribution', () => {
    assert.strictEqual(roundRobinM6Index(0, 2), 0);
    assert.strictEqual(roundRobinM6Index(1, 2), 1);
    assert.strictEqual(roundRobinM6Index(2, 2), 0);
  });
}

// Test resolveLocalFirstWorker
{
  test('should resolve a local-first worker for a valid task type', () => {
    const result = resolveLocalFirstWorker(mockTaskType, mockNodes);
    assert.strictEqual(result.strategy, 'local-first');
    assert.strictEqual(result.node.nodeName, 'Quangs-Mac-Mini.local');
  });

  test('should fallback to external-api for a non-local-first task type', () => {
    const result = resolveLocalFirstWorker('other-task', mockNodes);
    assert.strictEqual(result.strategy, 'fallback');
    assert.strictEqual(result.node, null);
  });
}

// Test getM6Status
{
  test('should return correct M6 status', () => {
    const status = getM6Status(mockNodes);
    assert.strictEqual(status.totalM6, 2);
    assert.strictEqual(status.availableM6, 2);
    assert.strictEqual(status.names[0], 'Quangs-Mac-Mini.local');
    assert.strictEqual(status.names[1], 'Tungs-Mac-Mini.local');
  });
}
