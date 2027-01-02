import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOrchestratorStatusView, normalizeMetrics } from '../../public/orchestrator-state-ui.js';

test('normalizeMetrics handles null/undefined input gracefully', () => {
  const result = normalizeMetrics(null);
  assert.strictEqual(result.latencyMs, 0);
  assert.strictEqual(result.hasData, false);
});

test('buildOrchestratorStatusView handles malformed state objects', () => {
  const result = buildOrchestratorStatusView(undefined);
  assert.strictEqual(typeof result, 'object');
  assert.strictEqual(result.activeBrainId, 'default');
  assert.strictEqual(result.isUnavailable, true);
});

test('buildOrchestratorStatusView handles partial peerHealer data', () => {
  const state = { peerHealer: { status: 'active' } };
  const result = buildOrchestratorStatusView(state);
  assert.strictEqual(result.hasPeerHealer, true);
});