import test from 'node:test';
import assert from 'node:assert/strict';
import { handleProvisionRoutes } from '../../src/routes/provision-routes.mjs';

test('handleProvisionRoutes - GET /api/provision/approvals returns empty list when no hook', async () => {
  const req = { method: 'GET' };
  const res = {};
  let sentStatus, sentBody;
  const ctx = {
    pathname: '/api/provision/approvals',
    sendJson: (r, status, body) => { sentStatus = status; sentBody = body; }
  };

  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentStatus, 200);
  assert.deepEqual(sentBody, { ok: true, items: [] });
});

test('handleProvisionRoutes - POST /api/provision/model blocks raw shell', async () => {
  const req = { method: 'POST' };
  const res = {};
  let sentStatus, sentBody;
  const ctx = {
    pathname: '/api/provision/model',
    readJsonBody: async () => ({ shell: 'rm -rf /' }),
    sendJson: (r, status, body) => { sentStatus = status; sentBody = body; }
  };

  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentStatus, 400);
  assert.strictEqual(sentBody.code, 'RAW_SHELL_FORBIDDEN');
});

test('handleProvisionRoutes - returns false for non-provision path', async () => {
  const req = { method: 'GET' };
  const res = {};
  const ctx = { pathname: '/api/other' };
  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
});