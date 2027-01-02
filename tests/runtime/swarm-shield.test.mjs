import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkPathAllowed,
  validateServiceBind,
  checkLoopBreaker,
  redactSecrets
} from '../../src/runtime/swarm-shield.mjs';

test('checkPathAllowed handles null input', () => {
  const r = checkPathAllowed(null);
  assert.equal(r.allowed, false);
});

test('checkPathAllowed handles null options', () => {
  const r = checkPathAllowed('/tmp/foo', null);
  assert.equal(typeof r.allowed, 'boolean');
});

test('validateServiceBind handles null host', () => {
  const r = validateServiceBind(null, 80);
  assert.equal(r.allowed, false);
});

test('checkLoopBreaker handles null taskId', () => {
  const r = checkLoopBreaker(null);
  assert.equal(r.allowed, false);
});

test('redactSecrets handles null', () => {
  assert.equal(redactSecrets(null), '');
});

test('validateServiceBind handles invalid inputs gracefully', () => {
  const result = validateServiceBind('', null, 'test-svc', { audit: false });
  assert.strictEqual(result.allowed, false);
  assert.strictEqual(result.code, 'INVALID_BIND_HOST');
});

test('validateServiceBind handles invalid port range', () => {
  const result = validateServiceBind('127.0.0.1', 99999, 'test-svc', { audit: false });
  assert.strictEqual(result.allowed, false);
  assert.strictEqual(result.code, 'INVALID_PORT');
});
