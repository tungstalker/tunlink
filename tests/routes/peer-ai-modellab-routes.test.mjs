import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePeerAiModelLabRoutes } from '../../src/routes/peer-ai-modellab-routes.mjs';

test('handlePeerAiModelLabRoutes returns false on phase mismatch', async () => {
  const req = { method: 'GET' };
  const res = {};
  const ctx = { phase: 'other', pathname: '/api/peer-ai/model-lab/inspect-model' };
  const out = await handlePeerAiModelLabRoutes(req, res, ctx);
  assert.strictEqual(out, false);
});

test('handlePeerAiModelLabRoutes returns false on non-matching pathname', async () => {
  const req = { method: 'GET' };
  const res = {};
  const ctx = { phase: 'peer-control', pathname: '/api/other' };
  const out = await handlePeerAiModelLabRoutes(req, res, ctx);
  assert.strictEqual(out, false);
});

test('handlePeerAiModelLabRoutes returns 400 when inspect-model missing model param', async () => {
  let status = null;
  let body = null;
  const req = { method: 'GET' };
  const res = {};
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/model-lab/inspect-model',
    url: new URL('http://localhost/api/peer-ai/model-lab/inspect-model'),
    sendJson: (r, s, b) => { status = s; body = b; return true; },
    readJsonBody: async () => ({}),
    rootDir: process.cwd(),
    config: {}
  };
  const out = await handlePeerAiModelLabRoutes(req, res, ctx);
  assert.strictEqual(out, true);
  assert.strictEqual(status, 400);
  assert.ok(body && body.ok === false);
});

test('handlePeerAiModelLabRoutes returns 400 on invalid benchmark payload', async () => {
  let status = null; let body = null;
  const req = { method: 'POST' };
  const res = {};
  const ctx = {
    phase: 'peer-control', pathname: '/api/peer-ai/model-lab/benchmark-local',
    url: new URL('http://localhost/api/peer-ai/model-lab/benchmark-local'),
    sendJson: (r, s, b) => { status = s; body = b; return true; },
    readJsonBody: async () => 42,
    config: {}, getLocalProfile: async () => ({})
  };
  const out = await handlePeerAiModelLabRoutes(req, res, ctx);
  assert.strictEqual(out, true);
  assert.strictEqual(status, 400);
  assert.ok(body && body.ok === false);
});

test('handlePeerAiModelLabRoutes returns 400 on invalid model type in delete-model', async () => {
  let status = null; let body = null;
  const req = { method: 'POST' };
  const res = {};
  const ctx = {
    phase: 'peer-control', pathname: '/api/peer-ai/model-lab/delete-model',
    url: new URL('http://localhost/api/peer-ai/model-lab/delete-model'),
    sendJson: (r, s, b) => { status = s; body = b; return true; },
    readJsonBody: async () => ({ model: 123 }),
    config: {}, saveConfig: () => {}, invalidateSystemProfileCache: () => {},
    desktopTunnelClient: { pushProfilesNow: async () => {} },
    deleteOllamaModel: async () => ({ ok: true }), getOllamaDetails: async () => ({ models: [] })
  };
  const out = await handlePeerAiModelLabRoutes(req, res, ctx);
  assert.strictEqual(out, true);
  assert.strictEqual(status, 400);
  assert.ok(body && body.ok === false);
});

test('handlePeerAiModelLabRoutes returns 400 on invalid finalize-model payload', async () => {
  let status = null; let body = null;
  const req = { method: 'POST' };
  const res = {};
  const ctx = {
    phase: 'peer-control', pathname: '/api/peer-ai/model-lab/finalize-model',
    url: new URL('http://localhost/api/peer-ai/model-lab/finalize-model'),
    sendJson: (r, s, b) => { status = s; body = b; return true; },
    readJsonBody: async () => null,
    config: {}
  };
  const out = await handlePeerAiModelLabRoutes(req, res, ctx);
  assert.strictEqual(out, true);
  assert.strictEqual(status, 400);
  assert.ok(body && body.ok === false);
});
