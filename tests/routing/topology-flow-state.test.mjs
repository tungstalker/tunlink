import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeNodeAlias, normalizeTopologyEdge } from '../../src/routing/topology-flow-state.mjs';

test('sanitizeNodeAlias handles safe and unsafe input correctly', () => {
  const res1 = sanitizeNodeAlias('<script>alert(1)</script>SafeNode');
  assert.equal(res1.ok, true);
  assert.equal(res1.alias, 'alert(1)SafeNode');

  const res2 = sanitizeNodeAlias('   ');
  assert.equal(res2.ok, true);
  assert.equal(res2.alias, '');
});

test('normalizeTopologyEdge handles peer_not_found robustly', () => {
  const edge = normalizeTopologyEdge({
    status: 'peer_not_found',
    source_id: 'node-a',
    target_id: 'node-b',
    task_id: 'task-123'
  });
  assert.equal(edge.status, 'error');
  assert.equal(edge.active, false);
  assert.equal(edge.target_id, 'node-b');
});
