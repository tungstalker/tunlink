import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePeerAiEnginesRoutes } from '../../src/routes/peer-ai-engines-routes.mjs';

test('handlePeerAiEnginesRoutes - phase or method mismatch', async () => {
  const req = { method: 'GET' };
  const res = { statusCode: 200, headers: {}, end() {}, writeHead() {} };
  const ctx = { phase: 'peer-control', pathname: '/api/peer-ai/start-ollama' };
  const handled = await handlePeerAiEnginesRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
});

test('handlePeerAiEnginesRoutes - start-ollama success', async () => {
  const req = { method: 'POST' };
  let jsonCode = 0;
  let jsonPayload = null;
  const res = {};
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/start-ollama',
    config: { preferredLocalEngine: 'none' },
    saveConfig: () => {},
    sendJson: (_, code, payload) => { jsonCode = code; jsonPayload = payload; },
    readJsonBody: async () => ({ sudoPassword: 'secret' }),
    detectGpu: async () => ({ count: 1 }),
    switchLocalAiRuntime: async () => ({ ok: true, actions: ['Ollama started'] }),
    maybeSaveValidSudoPassword: () => {},
    invalidateSystemProfileCache: () => {},
    desktopTunnelClient: { pushProfilesNow: async () => {} }
  };

  const handled = await handlePeerAiEnginesRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(jsonCode, 200);
  assert.strictEqual(jsonPayload.ok, true);
  assert.strictEqual(jsonPayload.message, 'Ollama started');
});

test('handlePeerAiEnginesRoutes - stop-strata success', async () => {
  const req = { method: 'POST' };
  let jsonCode = 0;
  let jsonPayload = null;
  const res = {};
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/stop-strata',
    config: { preferredLocalEngine: 'strata', strataUrl: 'http://127.0.0.1:11435' },
    saveConfig: () => {},
    sendJson: (_, code, payload) => { jsonCode = code; jsonPayload = payload; },
    stopLocalStrata: async () => ({ ok: true }),
    syncLocalStrataInPool: async () => {},
    getOllamaDetails: async () => ({ available: false }),
    invalidateSystemProfileCache: () => {},
    desktopTunnelClient: { pushProfilesNow: async () => {} }
  };

  const handled = await handlePeerAiEnginesRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(jsonCode, 200);
  assert.strictEqual(jsonPayload.ok, true);
});

test('handlePeerAiEnginesRoutes - set-local-engine invalid engine', async () => {
  const req = { method: 'POST' };
  let jsonCode = 0;
  let jsonPayload = null;
  const res = {};
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/set-local-engine',
    config: {},
    sendJson: (_, code, payload) => { jsonCode = code; jsonPayload = payload; },
    readJsonBody: async () => ({ engine: 'invalid-engine' })
  };

  const handled = await handlePeerAiEnginesRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(jsonCode, 400);
  assert.strictEqual(jsonPayload.error, 'Động cơ không hợp lệ.');
});

test('handlePeerAiEnginesRoutes - local-ai-config invalid numCtx', async () => {
  const req = { method: 'POST' };
  let jsonCode = 0;
  let jsonPayload = null;
  const res = {};
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/local-ai-config',
    config: {},
    sendJson: (_, code, payload) => { jsonCode = code; jsonPayload = payload; },
    readJsonBody: async () => ({ ollamaNumCtx: 500 })
  };

  const handled = await handlePeerAiEnginesRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(jsonCode, 400);
  assert.match(jsonPayload.error, /num_ctx/);
});
