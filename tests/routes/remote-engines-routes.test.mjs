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

test('handleRemoteEnginesRoutes - POST /api/engines/remote registers engine successfully', async () => {
  const req = { method: 'POST' };
  const res = { statusCode: 200, body: null };
  const ctx = {
    pathname: '/api/engines/remote',
    readJsonBody: async () => ({ node_name: 'test-node', engine: 'splash', host: '100.64.0.1', port: 8000 }),
    remoteEngineRegistry: {
      register: async (data) => ({ ok: true, entry: { nodeId: 'test-node', ...data } })
    },
    sendJson: (r, code, data) => { r.statusCode = code; r.body = data; },
    invalidateSystemProfileCache: () => {}
  };

  const handled = await handleRemoteEnginesRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(res.statusCode, 201);
  assert.strictEqual(res.body.ok, true);
  assert.strictEqual(res.body.engine.nodeId, 'test-node');
});

test('handleRemoteEnginesRoutes - POST /api/engines/remote handles registration failure', async () => {
  const req = { method: 'POST' };
  const res = { statusCode: 200, body: null };
  const ctx = {
    pathname: '/api/engines/remote',
    readJsonBody: async () => ({}),
    remoteEngineRegistry: {
      register: async () => ({ ok: false, statusCode: 400, error: 'Invalid payload' })
    },
    sendJson: (r, code, data) => { r.statusCode = code; r.body = data; }
  };

  const handled = await handleRemoteEnginesRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.ok, false);
});

test('handleRemoteEnginesRoutes - POST probe remote engine successfully and on error', async () => {
  const req = { method: 'POST' };
  const res1 = { statusCode: 200, body: null };
  const ctx1 = {
    pathname: '/api/engines/remote/my-node/probe',
    remoteEngineRegistry: {
      probe: async (id) => ({ ok: true, entry: { nodeId: id, status: 'healthy' } })
    },
    sendJson: (r, code, data) => { r.statusCode = code; r.body = data; }
  };

  const handled1 = await handleRemoteEnginesRoutes(req, res1, ctx1);
  assert.strictEqual(handled1, true);
  assert.strictEqual(res1.statusCode, 200);
  assert.strictEqual(res1.body.engine.status, 'healthy');

  const res2 = { statusCode: 200, body: null };
  const ctx2 = {
    pathname: '/api/engines/remote/unknown/probe',
    remoteEngineRegistry: {
      probe: async () => ({ ok: false, statusCode: 404, error: 'Not found' })
    },
    sendJson: (r, code, data) => { r.statusCode = code; r.body = data; }
  };

  const handled2 = await handleRemoteEnginesRoutes(req, res2, ctx2);
  assert.strictEqual(handled2, true);
  assert.strictEqual(res2.statusCode, 404);
});

test('handleRemoteEnginesRoutes - DELETE remove remote engine successfully and on error', async () => {
  const req = { method: 'DELETE' };
  const res1 = { statusCode: 200, body: null };
  const ctx1 = {
    pathname: '/api/engines/remote/my-node',
    remoteEngineRegistry: {
      remove: (id) => ({ ok: true, removed: id })
    },
    sendJson: (r, code, data) => { r.statusCode = code; r.body = data; }
  };

  const handled1 = await handleRemoteEnginesRoutes(req, res1, ctx1);
  assert.strictEqual(handled1, true);
  assert.strictEqual(res1.statusCode, 200);
  assert.strictEqual(res1.body.removed, 'my-node');

  const res2 = { statusCode: 200, body: null };
  const ctx2 = {
    pathname: '/api/engines/remote/missing',
    remoteEngineRegistry: {
      remove: () => ({ ok: false, statusCode: 404, error: 'Not found' })
    },
    sendJson: (r, code, data) => { r.statusCode = code; r.body = data; }
  };

  const handled2 = await handleRemoteEnginesRoutes(req, res2, ctx2);
  assert.strictEqual(handled2, true);
  assert.strictEqual(res2.statusCode, 404);
});
