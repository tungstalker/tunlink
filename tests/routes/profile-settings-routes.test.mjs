import test from 'node:test';
import assert from 'node:assert/strict';
import { handleProfileSettingsRoutes } from '../../src/routes/profile-settings-routes.mjs';

test('profile settings routes handles non-matching path gracefully', async () => {
  let status = null;
  let body = null;
  const req = { method: 'GET' };
  const res = {};
  const ctx = {
    phase: 'auth',
    pathname: '/api/other',
    sendJson: (r, s, b) => { status = s; body = b; }
  };
  const handled = await handleProfileSettingsRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
});

test('profile settings routes validates settings object type on patch/post', async () => {
  let status = null;
  let body = null;
  const req = { method: 'PATCH' };
  const res = {};
  const ctx = {
    phase: 'auth',
    pathname: '/api/profiles/settings',
    readJsonBody: async () => ({ settings: 'not-an-object' }),
    sendJson: (r, s, b) => { status = s; body = b; }
  };
  const handled = await handleProfileSettingsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(status, 400);
  assert.strictEqual(body.code, 'INVALID_SETTINGS_OBJECT');
});

test('handleProfileSettingsRoutes rejects invalid payloads', async () => {
  const res = { statusCode: 200, body: null };
  const ctx = {
    pathname: '/api/profiles/settings',
    sendJson: (r, code, b) => { r.statusCode = code; r.body = b; },
    readJsonBody: async () => 'not-an-object'
  };
  const req = { method: 'POST' };
  const { handleProfileSettingsRoutes } = await import('../../src/routes/profile-settings-routes.mjs');
  const handled = await handleProfileSettingsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.code, 'INVALID_JSON_BODY');
});

test('handleProfileSettingsRoutes rejects array as body', async () => {
  const res = { statusCode: 200, body: null };
  const ctx = {
    pathname: '/api/profiles/settings',
    sendJson: (r, code, b) => { r.statusCode = code; r.body = b; },
    readJsonBody: async () => []
  };
  const req = { method: 'POST' };
  const { handleProfileSettingsRoutes } = await import('../../src/routes/profile-settings-routes.mjs');
  const handled = await handleProfileSettingsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(res.statusCode, 400);
});
