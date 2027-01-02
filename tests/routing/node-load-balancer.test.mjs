import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSynthesisOrAnalysisSubtask,
  selectStrongestSynthesisWorker,
  getNodeActiveLoad,
  rankEqualTierWithLoadBalance,
  pickLeastBusyBalancedNode,
  distributeWaveSubtasksAcrossNodes,
  resetLoadBalancerCursors
} from '../../src/routing/node-load-balancer.mjs';

test('isSynthesisOrAnalysisSubtask detects synthesis and rejects shell/non-llm', () => {
  assert.strictEqual(isSynthesisOrAnalysisSubtask(null), false);
  assert.strictEqual(isSynthesisOrAnalysisSubtask({ engine: 'shell' }), false);
  assert.strictEqual(isSynthesisOrAnalysisSubtask({ engine: 'bash' }), false);
  assert.strictEqual(isSynthesisOrAnalysisSubtask({ role: 'researcher', title: 'tổng hợp kết quả' }), true);
  assert.strictEqual(isSynthesisOrAnalysisSubtask({ instruction: 'phân tích dữ liệu hệ thống' }), true);
});

test('getNodeActiveLoad handles null/undefined and invalid structures safely', () => {
  const l1 = getNodeActiveLoad(null);
  assert.strictEqual(l1.active, 0);
  assert.strictEqual(l1.maxConcurrency, 4);
  assert.strictEqual(l1.hasCapacity, true);

  const l2 = getNodeActiveLoad({ activeWorkCount: 5, maxConcurrency: 5, busy: true });
  assert.strictEqual(l2.active, 5);
  assert.strictEqual(l2.maxConcurrency, 5);
  assert.strictEqual(l2.hasCapacity, false);
});

test('rankEqualTierWithLoadBalance balances equal-tier nodes and rotates via cursor', () => {
  resetLoadBalancerCursors();
  const entries = [
    { nodeId: 'node-a', score: 90, node: { nodeId: 'node-a', activeWorkCount: 2, maxConcurrency: 4, models: ['llama3'] } },
    { nodeId: 'node-b', score: 90, node: { nodeId: 'node-b', activeWorkCount: 0, maxConcurrency: 4, models: ['llama3'] } }
  ];

  const ranked1 = rankEqualTierWithLoadBalance(entries, { poolKey: 'test-pool' });
  assert.strictEqual(ranked1[0].nodeId, 'node-b');

  const ranked2 = rankEqualTierWithLoadBalance(entries, { poolKey: 'test-pool' });
  assert.strictEqual(ranked2.length, 2);
});

test('pickLeastBusyBalancedNode filters offline/unhealthy nodes and returns best', () => {
  const entries = [
    { nodeId: 'node-offline', score: 95, node: { nodeId: 'node-offline', online: false, activeWorkCount: 0 } },
    { nodeId: 'node-healthy', score: 85, node: { nodeId: 'node-healthy', online: true, activeWorkCount: 1 } }
  ];

  const picked = pickLeastBusyBalancedNode(entries);
  assert.ok(picked);
  assert.strictEqual(picked.nodeId, 'node-healthy');

  assert.strictEqual(pickLeastBusyBalancedNode([]), null);
  assert.strictEqual(pickLeastBusyBalancedNode(null), null);
});

test('distributeWaveSubtasksAcrossNodes splits subtasks across active nodes', () => {
  const subtasks = [{ id: 'sub-1' }, { id: 'sub-2' }];
  const nodes = [
    { nodeId: 'node-1', score: 90, activeWorkCount: 0, maxConcurrency: 4 },
    { nodeId: 'node-2', score: 90, activeWorkCount: 0, maxConcurrency: 4 }
  ];

  const distributed = distributeWaveSubtasksAcrossNodes(subtasks, nodes);
  assert.strictEqual(distributed.length, 2);
  assert.ok(distributed[0].node);
  assert.ok(distributed[1].node);
});

test('selectStrongestSynthesisWorker returns null when roster is empty or lacks models', () => {
  const worker = selectStrongestSynthesisWorker([], { activeLoadByNode: null, excludeNodeIds: null });
  assert.strictEqual(worker, null);
});
