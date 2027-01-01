import test from 'node:test';
import assert from 'node:assert/strict';
import { handleHealthMonitorIncident } from '../../src/runtime/swarm-shield.mjs';

test('handleHealthMonitorIncident gracefully manages peer_not_found incidents', () => {
  const res = handleHealthMonitorIncident({
    type: 'HEALTH_MONITOR_FAIL',
    peerId: 'peer-999',
    reason: 'peer_not_found'
  });
  assert.strictEqual(res.handled, true);
  assert.strictEqual(res.status, 'ignored_missing_peer');
  assert.strictEqual(res.peerId, 'peer-999');
});

test('handleHealthMonitorIncident ignores unrelated incidents', () => {
  const res = handleHealthMonitorIncident({
    type: 'UNKNOWN_INCIDENT',
    peerId: 'peer-100',
    reason: 'unknown'
  });
  assert.strictEqual(res.handled, false);
  assert.strictEqual(res.status, 'unhandled');
});
