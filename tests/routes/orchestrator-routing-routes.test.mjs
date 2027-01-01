import test from 'node:test';
import assert from 'node:assert/strict';
import { handleOrchestratorRoutingRoutes } from '../../src/routes/orchestrator-routing-routes.mjs';

test('handleOrchestratorRoutingRoutes - ignores non-matching path or phase', async () => {
  const req = { method: 'GET' };
  let jsonCalled = false;
  const res = {};
  const ctx = {
    phase: 'post-auth',
    pathname: '/api/other',
    sendJson: () => { jsonCalled = true; }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, false);
  assert.equal(jsonCalled, false);
});

test('handleOrchestratorRoutingRoutes - returns 503 if both store and settingsStore unavailable', async () => {
  const req = { method: 'GET' };
  const res = {};
  let statusSent, dataSent;
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    sendJson: (r, status, data) => {
      statusSent = status;
      dataSent = data;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusSent, 503);
  assert.equal(dataSent.ok, false);
  assert.match(dataSent.error, /OrchestratorBrainStore unavailable/);
});

test('handleOrchestratorRoutingRoutes - GET request with store fallback', async () => {
  const req = { method: 'GET' };
  const res = {};
  let statusSent, dataSent;
  const store = {
    getConfig: () => ({ mode: 'adaptive', fallback_order: ['mock-a'] })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    url: new URL('http://localhost/api/routing/orchestrator?taskType=code'),
    orchestratorBrainStore: store,
    sendJson: (r, status, data) => {
      statusSent = status;
      dataSent = data;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusSent, 200);
  assert.equal(dataSent.ok, true);
  assert.equal(dataSent.profile_id, 'default');
  assert.deepEqual(dataSent.config, { mode: 'adaptive', fallback_order: ['mock-a'] });
});

test('handleOrchestratorRoutingRoutes - PATCH request with invalid JSON body returns 400', async () => {
  const req = { method: 'PATCH' };
  const res = {};
  let statusSent, dataSent;
  const store = {
    updateConfig: () => ({ ok: true })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: store,
    readJsonBody: async () => { throw new Error('Bad JSON'); },
    sendJson: (r, status, data) => {
      statusSent = status;
      dataSent = data;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusSent, 400);
  assert.equal(dataSent.ok, false);
  assert.match(dataSent.message, /Invalid JSON request body/);
});

test('handleOrchestratorRoutingRoutes - PATCH request with array body returns 400', async () => {
  const req = { method: 'PATCH' };
  const res = {};
  let statusSent, dataSent;
  const store = {
    updateConfig: () => ({ ok: true })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: store,
    readJsonBody: async () => ([1, 2, 3]),
    sendJson: (r, status, data) => {
      statusSent = status;
      dataSent = data;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusSent, 400);
  assert.equal(dataSent.ok, false);
  assert.match(dataSent.message, /Request body must be a JSON object/);
});

test('handleOrchestratorRoutingRoutes - PATCH request successfully updates config via store', async () => {
  const req = { method: 'PATCH' };
  const res = {};
  let statusSent, dataSent;
  let updatedPatch = null;
  const store = {
    updateConfig: (patch) => {
      updatedPatch = patch;
      return { ok: true, config: { mode: patch.mode } };
    }
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: store,
    readJsonBody: async () => ({ mode: 'cost_minimized', profile: 'custom-prof' }),
    sendJson: (r, status, data) => {
      statusSent = status;
      dataSent = data;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusSent, 200);
  assert.equal(dataSent.ok, true);
  assert.equal(dataSent.profile_id, 'custom-prof');
  assert.deepEqual(updatedPatch, { mode: 'cost_minimized' });
});

test('handleOrchestratorRoutingRoutes - handles invalid profile ID formats', async () => {
  const req = { method: 'GET' };
  const res = {};
  let statusSent, dataSent;
  const store = {
    getConfig: () => ({ mode: 'adaptive' })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    url: new URL('http://localhost/api/routing/orchestrator?profile=inval!d'),
    orchestratorBrainStore: store,
    sendJson: (r, status, data) => {
      statusSent = status;
      dataSent = data;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusSent, 400);
  assert.equal(dataSent.ok, false);
  assert.match(dataSent.message, /Invalid profile ID format/);
});

test('handleOrchestratorRoutingRoutes - POST request with profile sessions client session active profile', async () => {
  const req = { method: 'POST', headers: { 'x-tunlink-memory-profile': '' } };
  const res = {};
  let statusSent, dataSent;
  const store = {
    updateConfig: (patch) => ({ ok: true, config: patch })
  };
  const profileSessions = {
    extractClientIdFromRequest: () => 'client-123',
    getClientSession: (id) => id === 'client-123' ? { activeProfile: 'session-prof' } : null
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: store,
    profileSessions,
    readJsonBody: async () => ({ mode: 'adaptive' }),
    sendJson: (r, status, data) => {
      statusSent = status;
      dataSent = data;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusSent, 200);
  assert.equal(dataSent.ok, true);
  assert.equal(dataSent.profile_id, 'session-prof');
});

test('handleOrchestratorRoutingRoutes - settingsStore update failure returns correct status', async () => {
  const req = { method: 'PATCH' };
  const res = {};
  let statusSent, dataSent;
  const settingsStore = {
    updateSettings: () => ({ ok: false, statusCode: 422, error: 'Unprocessable settings' })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    profileSettingsStore: settingsStore,
    readJsonBody: async () => ({ mode: 'cost_minimized' }),
    sendJson: (r, status, data) => {
      statusSent = status;
      dataSent = data;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusSent, 422);
  assert.equal(dataSent.ok, false);
  assert.equal(dataSent.error, 'Unprocessable settings');
});

test('handleOrchestratorRoutingRoutes - GET request with resolveOrchestratorBrainState custom function', async () => {
  const req = { method: 'GET' };
  const res = {};
  let statusSent, dataSent;
  const store = {
    getConfig: () => ({ mode: 'adaptive' })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    url: new URL('http://localhost/api/routing/orchestrator?taskType=general'),
    orchestratorBrainStore: store,
    resolveOrchestratorBrainState: async (storeRef, taskType, profileId) => ({
      config: { mode: 'custom-resolved' },
      resolved: { model: 'test-model' },
      candidates: ['test-model']
    }),
    sendJson: (r, status, data) => {
      statusSent = status;
      dataSent = data;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusSent, 200);
  assert.equal(dataSent.ok, true);
  assert.equal(dataSent.profile_id, 'default');
  assert.deepEqual(dataSent.config, { mode: 'custom-resolved' });
  assert.deepEqual(dataSent.resolved, { model: 'test-model' });
});

test('handleOrchestratorRoutingRoutes - PATCH request with missing body or invalid profile validation error returns 400', async () => {
  const req = { method: 'PATCH' };
  const res = {};
  let statusSent, dataSent;
  const store = {
    updateConfig: () => ({ ok: true })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: store,
    readJsonBody: async () => ({ profile: 'inval!d_prof' }),
    sendJson: (r, status, data) => {
      statusSent = status;
      dataSent = data;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusSent, 400);
  assert.equal(dataSent.ok, false);
  assert.match(dataSent.message, /Invalid profile ID format/);
});
