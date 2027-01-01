import test from 'node:test';
import assert from 'node:assert/strict';
import { handleOrchestratorRoutingRoutes } from '../../src/routes/orchestrator-routing-routes.mjs';

test('handleOrchestratorRoutingRoutes ignores non-matching paths or phase', async () => {
  const req = { method: 'GET' };
  const res = {};
  const ctx = { pathname: '/api/other', phase: 'auth' };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
});

test('handleOrchestratorRoutingRoutes returns 503 if stores unavailable', async () => {
  let statusCode;
  let responsePayload;
  const req = { method: 'GET' };
  const res = {};
  const ctx = {
    pathname: '/api/routing/orchestrator',
    phase: 'auth',
    sendJson: (r, status, payload) => {
      statusCode = status;
      responsePayload = payload;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 503);
  assert.strictEqual(responsePayload.ok, false);
});

test('handleOrchestratorRoutingRoutes handles GET with store fallback and profileSessions', async () => {
  let statusCode;
  let responsePayload;
  const req = { method: 'GET', headers: {} };
  const res = {};
  const store = {
    getConfig: () => ({ mode: 'autonomous' })
  };
  const profileSessions = {
    extractClientIdFromRequest: () => 'client-123',
    getClientSession: () => ({ activeProfile: 'customProfile' })
  };
  const ctx = {
    pathname: '/api/routing/orchestrator',
    phase: 'auth',
    orchestratorBrainStore: store,
    profileSessions,
    url: new URL('http://localhost/api/routing/orchestrator?taskType=general'),
    sendJson: (r, status, payload) => {
      statusCode = status;
      responsePayload = payload;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 200);
  assert.strictEqual(responsePayload.ok, true);
  assert.strictEqual(responsePayload.profile_id, 'customprofile');
  assert.deepStrictEqual(responsePayload.config, { mode: 'autonomous' });
});

test('handleOrchestratorRoutingRoutes handles PATCH with settingsStore and profile resolution', async () => {
  let statusCode;
  let responsePayload;
  const req = { method: 'PATCH', headers: { 'x-tunlink-memory-profile': 'WorkProfile' } };
  const res = {};
  const settingsStore = {
    getSettings: (profile) => ({ orchestrator_brain: { mode: 'manual', profile } }),
    updateSettings: (profile, patch) => ({
      ok: true,
      settings: { orchestrator_brain: { ...patch.orchestrator_brain, profile } }
    })
  };
  const ctx = {
    pathname: '/api/routing/orchestrator',
    phase: 'auth',
    profileSettingsStore: settingsStore,
    url: new URL('http://localhost/api/routing/orchestrator'),
    readJsonBody: async () => ({ mode: 'hybrid' }),
    sendJson: (r, status, payload) => {
      statusCode = status;
      responsePayload = payload;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 200);
  assert.strictEqual(responsePayload.ok, true);
  assert.strictEqual(responsePayload.profile_id, 'workprofile');
  assert.strictEqual(responsePayload.config.mode, 'hybrid');
});

test('handleOrchestratorRoutingRoutes handles invalid JSON body on PATCH/POST', async () => {
  let statusCode;
  let responsePayload;
  const req = { method: 'POST' };
  const res = {};
  const store = { getConfig: () => ({}) };
  const ctx = {
    pathname: '/api/routing/orchestrator',
    phase: 'auth',
    orchestratorBrainStore: store,
    readJsonBody: async () => { throw new Error('Bad JSON'); },
    sendJson: (r, status, payload) => {
      statusCode = status;
      responsePayload = payload;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 400);
  assert.strictEqual(responsePayload.ok, false);
  assert.strictEqual(responsePayload.error, 'Invalid JSON request body');
});

test('handleOrchestratorRoutingRoutes rejects non-object JSON body', async () => {
  let statusCode;
  let responsePayload;
  const req = { method: 'POST' };
  const res = {};
  const store = { getConfig: () => ({}) };
  const ctx = {
    pathname: '/api/routing/orchestrator',
    phase: 'auth',
    orchestratorBrainStore: store,
    readJsonBody: async () => ['not', 'an', 'object'],
    sendJson: (r, status, payload) => {
      statusCode = status;
      responsePayload = payload;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 400);
  assert.strictEqual(responsePayload.ok, false);
  assert.strictEqual(responsePayload.error, 'Request body must be a JSON object');
});

test('handleOrchestratorRoutingRoutes handles store update failure', async () => {
  let statusCode;
  let responsePayload;
  const req = { method: 'PATCH' };
  const res = {};
  const store = {
    updateConfig: () => ({ ok: false, error: 'Update rejected' })
  };
  const ctx = {
    pathname: '/api/routing/orchestrator',
    phase: 'auth',
    orchestratorBrainStore: store,
    url: new URL('http://localhost/api/routing/orchestrator'),
    readJsonBody: async () => ({ mode: 'invalid' }),
    sendJson: (r, status, payload) => {
      statusCode = status;
      responsePayload = payload;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 400);
  assert.strictEqual(responsePayload.ok, false);
  assert.strictEqual(responsePayload.error, 'Update rejected');
});
