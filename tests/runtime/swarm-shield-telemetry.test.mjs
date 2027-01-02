import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHIELD_ACTIVE_GUARDS,
  getCircuitBreakerStatus,
  resetCircuitBreaker,
  fetchWithRetryAndCircuitBreaker,
  collectUnsafeBindsFromNodes,
  getSwarmShieldTelemetry,
  extractFileUriPaths,
  guardBoundaryPayload
} from '../../src/runtime/swarm-shield-telemetry.mjs';

test('swarm-shield-telemetry constants and exports', () => {
  assert.ok(Array.isArray(SHIELD_ACTIVE_GUARDS));
  assert.ok(SHIELD_ACTIVE_GUARDS.includes('bind'));
  assert.ok(SHIELD_ACTIVE_GUARDS.includes('path'));
  assert.ok(SHIELD_ACTIVE_GUARDS.includes('secret'));
  assert.ok(SHIELD_ACTIVE_GUARDS.includes('loop'));
});

test('circuit breaker initial and reset state', () => {
  resetCircuitBreaker();
  const status = getCircuitBreakerStatus();
  assert.strictEqual(status.state, 'CLOSED');
  assert.strictEqual(status.failures, 0);
});

test('fetchWithRetryAndCircuitBreaker success on first try', async () => {
  resetCircuitBreaker();
  const mockFetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true }) });
  const res = await fetchWithRetryAndCircuitBreaker('http://localhost:8080/api/health', {}, mockFetch);
  assert.strictEqual(res.ok, true);
});

test('collectUnsafeBindsFromNodes handles nodes with security warnings', () => {
  const nodes = [
    {
      nodeId: 'node-1',
      nodeName: 'alpha',
      security_warnings: [
        { host: '0.0.0.0', port: 3000, service: 'api', severity: 'error', message: 'public bind' }
      ]
    }
  ];
  const binds = collectUnsafeBindsFromNodes(nodes);
  assert.strictEqual(Array.isArray(binds), true);
  assert.strictEqual(binds.length, 1);
  assert.strictEqual(binds[0].host, '0.0.0.0');
  assert.strictEqual(binds[0].port, 3000);
  assert.strictEqual(binds[0].severity, 'error');
});

test('getSwarmShieldTelemetry returns correct structure', () => {
  const telemetry = getSwarmShieldTelemetry({ nodes: [], unsafeBinds: [] });
  assert.ok(telemetry);
  assert.strictEqual(typeof telemetry.status, 'string');
  assert.ok(Array.isArray(telemetry.active_guards));
  assert.ok(Array.isArray(telemetry.unsafe_binds));
  assert.ok(Array.isArray(telemetry.recent_events));
  assert.strictEqual(typeof telemetry.redacted_count, 'number');
  assert.strictEqual(typeof telemetry.blocked_count, 'number');
});

test('extractFileUriPaths extracts file URIs correctly', () => {
  const text = 'Check file:///etc/passwd and file:///var/log/syslog for details.';
  const paths = extractFileUriPaths(text);
  assert.ok(Array.isArray(paths));
  assert.ok(paths.includes('/etc/passwd'));
  assert.ok(paths.includes('/var/log/syslog'));
});

test('guardBoundaryPayload cleans and guards payload successfully', () => {
  const payload = guardBoundaryPayload({
    boundary: 'external',
    prompt: 'Hello world',
    systemPrompt: 'You are an assistant',
    messages: [{ role: 'user', content: 'Test message' }],
    allowedRoots: ['/tmp']
  });
  assert.strictEqual(payload.ok, true);
  assert.strictEqual(payload.blocked, false);
  assert.strictEqual(payload.prompt, 'Hello world');
  assert.strictEqual(payload.boundary, 'external');
});

test('fetchWithRetryAndCircuitBreaker success on first attempt', async () => {
  resetCircuitBreaker();
  const mockFetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true }) });
  const res = await fetchWithRetryAndCircuitBreaker('https://example.com/api', {}, mockFetch);
  assert.strictEqual(res.ok, true);
});

test('fetchWithRetryAndCircuitBreaker retries and succeeds', async () => {
  resetCircuitBreaker();
  let attempts = 0;
  const mockFetch = async () => {
    attempts++;
    if (attempts < 2) {
      return { ok: false, status: 500 };
    }
    return { ok: true, status: 200 };
  };
  const res = await fetchWithRetryAndCircuitBreaker('https://example.com/api', { retries: 2, backoffMs: 10 }, mockFetch);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(attempts, 2);
});

test('fetchWithRetryAndCircuitBreaker opens circuit breaker on repeated failures', async () => {
  resetCircuitBreaker();
  const mockFetch = async () => {
    throw new Error('Network failure');
  };
  for (let i = 0; i < 3; i++) {
    await assert.rejects(
      () => fetchWithRetryAndCircuitBreaker('https://example.com/api', { retries: 0 }, mockFetch),
      /Network failure/
    );
  }
  const status = getCircuitBreakerStatus();
  assert.strictEqual(status.state, 'OPEN');
});

test('fetchWithRetryAndCircuitBreaker counts exhausted non-ok HTTP responses toward circuit breaker', async () => {
  resetCircuitBreaker();
  const mockFetch = async () => ({ ok: false, status: 503 });
  for (let i = 0; i < 3; i++) {
    const res = await fetchWithRetryAndCircuitBreaker('https://example.com/api', { retries: 0 }, mockFetch);
    assert.strictEqual(res.ok, false);
  }
  const status = getCircuitBreakerStatus();
  assert.strictEqual(status.failures, 3);
  assert.strictEqual(status.state, 'OPEN');
  resetCircuitBreaker();
});
