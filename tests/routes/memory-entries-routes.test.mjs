import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMemoryEntriesRoutes } from '../../src/routes/memory-entries-routes.mjs';

test('handleMemoryEntriesRoutes should return false for non-memory routes', async () => {
  const req = { method: 'GET' };
  const res = {};
  const ctx = { pathname: '/api/other' };
  const result = await handleMemoryEntriesRoutes(req, res, ctx);
  assert.strictEqual(result, false);
});

test('handleMemoryEntriesRoutes should handle GET /api/memory/config', async () => {
  const req = { method: 'GET' };
  const res = {
    writeHead: () => {},
    end: (data) => {
      const json = JSON.parse(data);
      assert.strictEqual(json.source, 'local');
    }
  };
  const ctx = {
    pathname: '/api/memory/config',
    url: { searchParams: new Map() },
    config: { nodeId: 'test-node' },
    buildMcpMemoryConfigPayload: async () => ({}),
    sendJson: (res, status, data) => {
      assert.strictEqual(status, 200);
      assert.strictEqual(data.source, 'local');
    },
    resolveSwarmMemoryHostTarget: async () => ({ isRemoteHost: false })
  };
  const result = await handleMemoryEntriesRoutes(req, res, ctx);
  assert.strictEqual(result, true);
});

test('handleMemoryEntriesRoutes should handle POST /api/memory/config', async () => {
  const req = { method: 'POST' };
  const res = {};
  const ctx = {
    pathname: '/api/memory/config',
    url: { searchParams: new Map() },
    config: { memoryAutoInject: false },
    saveConfig: (c) => { assert.strictEqual(c.memoryAutoInject, true); },
    readJsonBody: async () => ({ memoryAutoInject: true }),
    sendJson: (res, status, data) => {
      assert.strictEqual(status, 200);
      assert.strictEqual(data.memoryAutoInject, true);
    },
    resolveSwarmMemoryHostTarget: async () => ({ isRemoteHost: false })
  };
  const result = await handleMemoryEntriesRoutes(req, res, ctx);
  assert.strictEqual(result, true);
});

test('handleMemoryEntriesRoutes should handle DELETE /api/memory/:id fallback', async () => {
  const req = { method: 'DELETE' };
  const res = {};
  const ctx = {
    pathname: '/api/memory/123',
    localMemory: {
      deleteMemory: (id) => ({ ok: true, id }),
      getPublicState: () => ({ count: 0 })
    },
    sendJson: (res, status, data) => {
      assert.strictEqual(status, 200);
      assert.strictEqual(data.id, '123');
      assert.strictEqual(data.ok, true);
    }
  };
  const result = await handleMemoryEntriesRoutes(req, res, ctx);
  assert.strictEqual(result, true);
});
