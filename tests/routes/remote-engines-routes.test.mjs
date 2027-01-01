import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRemoteEnginesRoutes } from '../../src/routes/remote-engines-routes.mjs';

test('handleRemoteEnginesRoutes - GET /api/engines/remote returns empty list when registry missing', async () => {
  const req = { method: 'GET' };
  const res = { statusCode: 200, body: null };
  const ctx = {
    pathname: '/api/engines/remote',
    sendJson: (r, code, data) => { r.statusCode = code; r.body = data; }
  };

  const handled = await handleRemoteEnginesRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, engines: [] });
});

test('handleRemoteEnginesRoutes - POST /api/engines/remote returns 501 when registry missing', async () => {
  const req = { method: 'POST' };
  const res = { statusCode: 200, body: null };
  const ctx = {
    pathname: '/api/engines/remote',
    sendJson: (r, code, data) => { r.statusCode = code; r.body = data; }
  };

  const handled = await handleRemoteEnginesRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(res.statusCode, 501);
  assert.strictEqual(res.body.ok, false);
});

test('handleRemoteEnginesRoutes - GET /api/macos/bootstrap-info returns valid structure', async () => {
  const req = { method: 'GET', headers: { host: 'localhost:48788' } };
  const res = { statusCode: 200, body: null };
  const ctx = {
    pathname: '/api/macos/bootstrap-info',
    config: { httpPort: 48788 },
    sendJson: (r, code, data) => { r.statusCode = code; r.body = data; }
  };

  const handled = await handleRemoteEnginesRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(res.statusCode, 200);
  assert.ok(res.body.oneLiner.includes('curl'));
  assert.ok(res.body.bootstrapUrl.includes('macos-worker-bootstrap.sh'));
});