import test from 'node:test';
import assert from 'node:assert/strict';
import { handleBridgeSyncRoutes, FileBridgeOutbox } from '../../src/routes/bridge-sync-routes.mjs';

test('FileBridgeOutbox instantiation and methods', () => {
  const outbox = new FileBridgeOutbox({
    metaPath: '/tmp/tunlink-test-outbox.json',
    spoolDir: '/tmp/tunlink-test-spool'
  });
  assert.equal(typeof outbox.list, 'function');
  assert.equal(typeof outbox.enqueue, 'function');
  assert.equal(typeof outbox.flushPending, 'function');
  const items = outbox.list();
  assert.ok(Array.isArray(items));
});

test('handleBridgeSyncRoutes GET /api/mesh/bridge/sync', async () => {
  let statusCode = 0;
  let responseBody = null;
  const req = { method: 'GET' };
  const res = {
    writeHead(code) { statusCode = code; },
    end(payload) { responseBody = JSON.parse(payload); }
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/mesh/bridge/sync',
    url: new URL('http://localhost/api/mesh/bridge/sync?localOnly=1'),
    sendJson: (r, code, data) => {
      statusCode = code;
      responseBody = data;
    },
    bridge: { getState: () => ({ notes: [] }) },
    config: {}
  };
  const handled = await handleBridgeSyncRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusCode, 200);
  assert.equal(responseBody.ok, true);
  assert.ok(responseBody.bridge);
});

test('handleBridgeSyncRoutes POST /api/mesh/bridge/retry validation', async () => {
  let statusCode = 0;
  let responseBody = null;
  const req = { method: 'POST' };
  const res = {};
  const ctx = {
    phase: 'auth',
    pathname: '/api/mesh/bridge/retry',
    readJsonBody: async () => ({ kind: '', id: '' }),
    sendJson: (r, code, data) => {
      statusCode = code;
      responseBody = data;
    }
  };
  const handled = await handleBridgeSyncRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusCode, 400);
  assert.equal(responseBody.ok, false);
});
