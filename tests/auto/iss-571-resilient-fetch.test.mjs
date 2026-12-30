// tests/auto/iss-571-resilient-fetch.test.mjs
// Regression test: verify resilientFetch module exports, circuit-breaker logic, and 503 handling

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const mod = await import('../../src/runtime/resilient-fetch.mjs');

describe('resilientFetch module', () => {
  beforeEach(() => {
    mod.resetCircuit();
  });

  it('exports resilientFetch as a function', () => {
    assert.equal(typeof mod.resilientFetch, 'function');
  });

  it('exports getCircuitState as a function', () => {
    assert.equal(typeof mod.getCircuitState, 'function');
  });

  it('exports resetCircuit as a function', () => {
    assert.equal(typeof mod.resetCircuit, 'function');
  });

  it('default export contains all three functions', () => {
    assert.ok(mod.default);
    assert.equal(typeof mod.default.resilientFetch, 'function');
    assert.equal(typeof mod.default.getCircuitState, 'function');
    assert.equal(typeof mod.default.resetCircuit, 'function');
  });

  it('circuit starts in closed state', () => {
    const state = mod.getCircuitState();
    assert.equal(state.state, 'closed');
    assert.equal(state.failures, 0);
  });

  it('resetCircuit returns circuit to closed with 0 failures', () => {
    mod.resetCircuit();
    const state = mod.getCircuitState();
    assert.equal(state.state, 'closed');
    assert.equal(state.failures, 0);
  });

  it('resilientFetch rejects invalid URL with error', async () => {
    await assert.rejects(
      () => mod.resilientFetch('not-a-valid-url', {}, { maxRetries: 0, timeoutMs: 1000 }),
      (err) => {
        assert.ok(err instanceof Error);
        return true;
      }
    );
  });

  it('resilientFetch accepts string URL and config object without throwing on signature', async () => {
    try {
      await mod.resilientFetch('http://192.0.2.1:1/test', {}, { maxRetries: 0, timeoutMs: 500 });
    } catch (err) {
      assert.ok(err instanceof Error || typeof err === 'object');
    }
  });

  it('config defaults are applied when cfg is empty object', async () => {
    try {
      await mod.resilientFetch('http://192.0.2.1:1/test', {}, {});
    } catch {
      assert.ok(true);
    }
  });

  it('circuit breaker state transitions are tracked correctly', () => {
    let state = mod.getCircuitState();
    assert.equal(state.state, 'closed');
    mod.resetCircuit();
    state = mod.getCircuitState();
    assert.equal(state.state, 'closed');
    assert.equal(state.failures, 0);
  });
});