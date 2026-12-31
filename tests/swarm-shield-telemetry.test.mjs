import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchWithRetryAndCircuitBreaker,
  getCircuitBreakerStatus,
  resetCircuitBreaker
} from '../src/runtime/swarm-shield-telemetry.mjs';

test('fetchWithRetryAndCircuitBreaker success case', async () => {
  resetCircuitBreaker();
  const mockFetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true }) });
  const res = await fetchWithRetryAndCircuitBreaker('http://localhost/test', {}, mockFetch);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
});

test('fetchWithRetryAndCircuitBreaker retries and trips circuit breaker', async () => {
  resetCircuitBreaker();
  let calls = 0;
  const failingFetch = async () => {
    calls++;
    throw new Error('Network failure');
  };

  let errorThrown = null;
  try {
    await fetchWithRetryAndCircuitBreaker('http://localhost/fail', { retries: 1, backoffMs: 10 }, failingFetch);
  } catch (err) {
    errorThrown = err;
  }

  assert.ok(errorThrown);
  assert.equal(calls, 2);

  // Trip the breaker fully (threshold is 3)
  try { await fetchWithRetryAndCircuitBreaker('http://localhost/fail', { retries: 0 }, failingFetch); } catch {}
  try { await fetchWithRetryAndCircuitBreaker('http://localhost/fail', { retries: 0 }, failingFetch); } catch {}

  const cb = getCircuitBreakerStatus();
  assert.equal(cb.state, 'OPEN');
});
