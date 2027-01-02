import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeModelId,
  resolveEnginePort,
  resolveEngineConcurrency,
  fingerprintEngineEndpoint,
  isTailscaleIp,
  isPrivateLanIp,
  isTailscaleMagicDns,
  isBlockedSsrfHost,
  validateAndPinRemoteEndpoint,
  redactAuthHeaders,
  sanitizeEnginePublicView
} from '../../src/engines/engine-policy.mjs';

test('sanitizeModelId filters out dangerous or invalid model IDs', () => {
  assert.equal(sanitizeModelId('gpt-4o'), 'gpt-4o');
  assert.equal(sanitizeModelId('  llama3:latest  '), 'llama3:latest');
  assert.equal(sanitizeModelId('-invalid'), '');
  assert.equal(sanitizeModelId('foo..bar'), '');
  assert.equal(sanitizeModelId('foo bar'), '');
});

test('resolveEnginePort handles explicit overrides, env vars, and defaults', () => {
  assert.equal(resolveEnginePort('ollama', {}, 11500), 11500);
  assert.equal(resolveEnginePort('ollama', { TUNLINK_OLLAMA_PORT: '12000' }, 0), 12000);
  assert.equal(resolveEnginePort('splash', {}, 0), 8000);
});

test('resolveEngineConcurrency parses explicit overrides and limits', () => {
  assert.equal(resolveEngineConcurrency('ollama', {}, 8), 8);
  assert.equal(resolveEngineConcurrency('ollama', {}, 0), 1);
});

test('isTailscaleIp, isPrivateLanIp, isTailscaleMagicDns and isBlockedSsrfHost evaluate network safety', () => {
  assert.equal(isTailscaleIp('100.64.0.1'), true);
  assert.equal(isTailscaleIp('192.168.1.1'), false);
  assert.equal(isPrivateLanIp('192.168.1.50'), true);
  assert.equal(isPrivateLanIp('10.0.0.1'), true);
  assert.equal(isTailscaleMagicDns('my-node.ts.net'), true);
  assert.equal(isBlockedSsrfHost('localhost'), true);
  assert.equal(isBlockedSsrfHost('127.0.0.1'), true);
});

test('validateAndPinRemoteEndpoint blocks non-Tailscale / non-LAN hosts or invalid protocols', () => {
  const resBlocked = validateAndPinRemoteEndpoint({ baseUrl: 'http://example.com:8000', engine: 'splash' });
  assert.equal(resBlocked.ok, false);
  assert.equal(resBlocked.code, 'SSRF_BLOCKED');

  const resValid = validateAndPinRemoteEndpoint({ baseUrl: 'http://100.64.0.10:8000', engine: 'splash' });
  assert.equal(resValid.ok, true);
  assert.equal(resValid.pinned_host, '100.64.0.10');
});

test('redactAuthHeaders redacts bearer tokens and sensitive keys', () => {
  const text = 'Authorization: Bearer secret-token-value-1234';
  const redacted = redactAuthHeaders(text, ['secret-token-value-1234']);
  assert.match(redacted, /REDACTED/);
  assert.equal(redacted.includes('secret-token-value-1234'), false);

  const objRedacted = redactAuthHeaders({ authorization: 'Bearer abc', api_key: 'key123', normal: 'safe' });
  assert.equal(objRedacted.authorization, '[REDACTED]');
  assert.equal(objRedacted.api_key, '[REDACTED]');
  assert.equal(objRedacted.normal, 'safe');
});

test('sanitizeEnginePublicView removes sensitive keys and exposes key state', () => {
  const sanitized = sanitizeEnginePublicView({ name: 'Splash', api_key: 'sk-secret', port_squatted_by: null }, { hasKey: true });
  assert.equal(sanitized.api_key_state, 'SET');
  assert.equal(sanitized.api_key, undefined);
});

test('redactAuthHeaders handles object input recursively', () => {
  const input = {
    headers: { Authorization: 'Bearer secret123' },
    nested: { api_key: 'secret123' },
    data: 'Bearer secret123'
  };
  const redacted = redactAuthHeaders(input, ['secret123']);
  assert.strictEqual(redacted.headers.Authorization, '[REDACTED]');
  assert.strictEqual(redacted.nested.api_key, '[REDACTED]');
  assert.strictEqual(redacted.data, 'Bearer [REDACTED]');
});
