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
