import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePeerAiModelsRoutes } from '../../src/routes/peer-ai-models-routes.mjs';

test('handlePeerAiModelsRoutes ignores wrong phase', async () => {
  const req = { method: 'POST', url: new URL('http://localhost/api/peer-ai/emergency-stop'), headers: {} };
  const res = { writeHead() {}, end() {}, statusCode: 200, headersSent: false };
  const ctx = { phase: 'wrong-phase', pathname: '/api/peer-ai/emergency-stop' };
  const handled = await handlePeerAiModelsRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
});

test('handlePeerAiModelsRoutes ignores non-matching pathname', async () => {
  const req = { method: 'POST', url: new URL('http://localhost/api/other/path'), headers: {} };
  const res = { writeHead() {}, end() {}, statusCode: 200, headersSent: false };
  const ctx = { phase: 'peer-control', pathname: '/api/other/path' };
  const handled = await handlePeerAiModelsRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
});

test('handlePeerAiModelsRoutes handles emergency-stop successfully', async () => {
  const req = { method: 'POST', url: new URL('http://localhost/api/peer-ai/emergency-stop'), headers: {} };
  let jsonSent = null;
  const res = {};
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/emergency-stop',
    runLocalEmergencyStopAndClean: async () => ({ ok: true, stopped: true }),
    sendJson: (r, code, data) => { jsonSent = { code, data }; }
  };
  const handled = await handlePeerAiModelsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(jsonSent.code, 200);
  assert.strictEqual(jsonSent.data.ok, true);
  assert.strictEqual(jsonSent.data.stopped, true);
});

test('handlePeerAiModelsRoutes handles ext-api lookup-key-hash successfully', async () => {
  const req = { method: 'POST', url: new URL('http://localhost/api/peer-ai/ext-api/lookup-key-hash'), headers: {} };
  let jsonSent = null;
  const res = {};
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/ext-api/lookup-key-hash',
    config: { nodeId: 'node-1', nodeName: 'Alpha' },
    readJsonBody: async () => ({ keyHash: 'abcdef' }),
    externalApi: {
      findKeyByHash: (hash) => (hash === 'abcdef' ? { id: 1 } : null),
      sanitizeKeyForUi: (k) => ({ id: k.id, masked: true })
    },
    sendJson: (r, code, data) => { jsonSent = { code, data }; }
  };
  const handled = await handlePeerAiModelsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(jsonSent.code, 200);
  assert.strictEqual(jsonSent.data.found, true);
  assert.deepStrictEqual(jsonSent.data.key, { id: 1, masked: true });
});

test('handlePeerAiModelsRoutes handles set-role successfully', async () => {
  const req = { method: 'POST', url: new URL('http://localhost/api/peer-ai/set-role'), headers: {} };
  let jsonSent = null;
  let savedConfig = null;
  const res = {};
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/set-role',
    config: { aiRole: 'auto' },
    saveConfig: (c) => { savedConfig = c; },
    invalidateSystemProfileCache: () => {},
    desktopTunnelClient: { pushProfilesNow: async () => {} },
    readJsonBody: async () => ({ aiRole: 'primary' }),
    sendJson: (r, code, data) => { jsonSent = { code, data }; }
  };
  const handled = await handlePeerAiModelsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(jsonSent.code, 200);
  assert.strictEqual(jsonSent.data.aiRole, 'primary');
  assert.strictEqual(savedConfig.aiRole, 'primary');
});

test('handlePeerAiModelsRoutes handles switch-model successfully', async () => {
  const req = { method: 'POST', url: new URL('http://localhost/api/peer-ai/switch-model'), headers: {} };
  let jsonSent = null;
  let savedConfig = null;
  const res = {};
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/switch-model',
    config: { nodeId: 'node-1', ollamaUrl: 'http://localhost:11434', activeModel: 'llama3', defaultModel: 'llama3' },
    readJsonBody: async () => ({ model: 'llama3:8b', preload: true, unloadOthers: true }),
    switchOllamaModel: async () => ({ ok: true, model: 'llama3:8b' }),
    saveConfig: (c) => { savedConfig = c; },
    invalidateSystemProfileCache: () => {},
    activityMatrix: { clearNodeRecentActivity: () => {} },
    desktopTunnelClient: { pushProfilesNow: async () => {} },
    sendJson: (r, code, data) => { jsonSent = { code, data }; }
  };
  const handled = await handlePeerAiModelsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(jsonSent.code, 200);
  assert.strictEqual(jsonSent.data.ok, true);
  assert.strictEqual(savedConfig.activeModel, 'llama3:8b');
});

test('handlePeerAiModelsRoutes handles unload-model successfully', async () => {
  const req = { method: 'POST', url: new URL('http://localhost/api/peer-ai/unload-model'), headers: {} };
  let jsonSent = null;
  const res = {};
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/unload-model',
    config: { ollamaUrl: 'http://localhost:11434' },
    readJsonBody: async () => ({ model: 'llama3' }),
    unloadOllamaModel: async () => ({ ok: true, unloaded: true }),
    invalidateSystemProfileCache: () => {},
    desktopTunnelClient: { pushProfilesNow: async () => {} },
    sendJson: (r, code, data) => { jsonSent = { code, data }; }
  };
  const handled = await handlePeerAiModelsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(jsonSent.code, 200);
  assert.strictEqual(jsonSent.data.unloaded, true);
});

test('handlePeerAiModelsRoutes handles pull-model successfully', async () => {
  const req = { method: 'POST', url: new URL('http://localhost/api/peer-ai/pull-model'), headers: {} };
  let jsonSent = null;
  const res = {};
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/pull-model',
    config: { ollamaUrl: 'http://localhost:11434' },
    readJsonBody: async () => ({ model: 'llama3' }),
    getLocalProfile: async () => ({ gpu: { vramGb: 8 } }),
    startPullOllamaModelVerified: async () => ({ ok: true, pulled: true }),
    sendJson: (r, code, data) => { jsonSent = { code, data }; }
  };
  const handled = await handlePeerAiModelsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(jsonSent.code, 200);
  assert.strictEqual(jsonSent.data.pulled, true);
});
