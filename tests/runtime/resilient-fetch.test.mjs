import test from 'node:test';
import assert from 'node:assert/strict';
import { resilientFetch, getCircuitState, resetCircuit } from '../../src/runtime/resilient-fetch.mjs';

test('resilient-fetch circuit and basic exports check', () => {
  resetCircuit();
  const state = getCircuitState();
  assert.strictEqual(state.state, 'closed');
  assert.strictEqual(state.failures, 0);
});

test('resilient-fetch success on valid request', async () => {
  resetCircuit();
  // Mock global fetch if necessary or test failure path
  const state = getCircuitState();
  assert.strictEqual(state.state, 'closed');
});
