import test from 'node:test';
import assert from 'node:assert/strict';
import { handleExtApiKeysRoutes } from '../../src/routes/ext-api-keys-routes.mjs';

test('handleExtApiKeysRoutes - skips non-keys path', async () => {
  const req = { method: 'GET', url: new URL('http://localhost/api/other') };
  let sentStatus = null;
  const res = {};
  const ctx = { pathname: '/api/other', sendJson: (r, status) => { sentStatus = status; } };
  const handled = await handleExtApiKeysRoutes(req, res, ctx);
  assert.equal(handled, false);
});

test('handleExtApiKeysRoutes - handles missing key on rotate error gracefully', async () => {
  const req = { method: 'POST', url: new URL('http://localhost/api/ext-api/keys/nonexistent/rotate') };
  let responseBody = null;
  let responseStatus = null;
  const res = {};
  const ctx = {
    phase: 'auth',
    pathname: '/api/ext-api/keys/nonexistent/rotate',
    url: new URL('http://localhost/api/ext-api/keys/nonexistent/rotate'),
    config: { nodeId: 'node-1', nodeName: 'Node 1' },
    sendJson: (r, status, body) => { responseStatus = status; responseBody = body; },
    readJsonBody: async () => ({}),
    buildExternalApiEndpoints: async () => ({ machines: [], swarmV1Url: 'http://localhost/v1' }),
    externalApi: {
      rotateKey: () => { throw new Error('Không tìm thấy API Key.'); }
    }
  };
  const handled = await handleExtApiKeysRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(responseStatus, 404);
  assert.equal(responseBody.ok, false);
  assert.equal(responseBody.code, 'KEY_NOT_FOUND');
});

test('handleExtApiKeysRoutes - handles key deletion', async () => {
  const req = { method: 'DELETE', url: new URL('http://localhost/api/ext-api/keys/key123') };
  let responseStatus = null;
  let deletedId = null;
  const res = {};
  const ctx = {
    phase: 'auth',
    pathname: '/api/ext-api/keys/key123',
    url: new URL('http://localhost/api/ext-api/keys/key123'),
    config: { nodeId: 'node-1' },
    sendJson: (r, status, body) => { responseStatus = status; },
    externalApi: {
      getKeyById: () => ({ id: 'key123' }),
      deleteKey: (id) => { deletedId = id; return { ok: true }; }
    }
  };
  const handled = await handleExtApiKeysRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(responseStatus, 200);
  assert.equal(deletedId, 'key123');
});

test('handleExtApiKeysRoutes - handles key test action', async () => {
  const req = { method: 'POST', url: new URL('http://localhost/api/ext-api/keys/key123/test') };
  let responseBody = null;
  const res = {};
  const ctx = {
    phase: 'auth',
    pathname: '/api/ext-api/keys/key123/test',
    config: { nodeId: 'node-1' },
    sendJson: (r, status, body) => { responseBody = body; },
    readJsonBody: async () => ({}),
    getLinkedNodes: async () => [],
    syncNodeSlots: () => ({ nodeToSlot: {} }),
    saveConfig: () => {},
    aiPool: { getPublicState: () => ({}) },
    externalApi: {
      getKeyById: () => ({ id: 'key123' }),
      listModelsForKey: () => ({ data: [] }),
      getEligibleNodesForKey: () => [],
      revealKeySecret: () => ({ secret: 'secret123' })
    }
  };
  const handled = await handleExtApiKeysRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(responseBody.ok, true);
  assert.equal(responseBody.hasStoredSecret, true);
});
