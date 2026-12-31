import test from 'node:test';
import assert from 'node:assert/strict';
import { handleOrchestratorRoutingRoutes } from '../../src/routes/orchestrator-routing-routes.mjs';

test('handleOrchestratorRoutingRoutes ignores non-matching phase or pathname', async () => {
  const req = { method: 'GET' };
  const res = {};
  const ctx = { phase: 'action', pathname: '/other' };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, false);
});

test('handleOrchestratorRoutingRoutes returns 503 if stores are unavailable', async () => {
  let status = null;
  let body = null;
  const req = { method: 'GET' };
  const res = {};
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    sendJson: (r, s, b) => { status = s; body = b; }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(status, 503);
  assert.equal(body.ok, false);
});

test('handleOrchestratorRoutingRoutes handles GET request successfully with store', async () => {
  let status = null;
  let body = null;
  const req = { method: 'GET', headers: {} };
  const res = {};
  const store = {
    getConfig: () => ({ mode: 'adaptive', fallback_model: 'test-model' })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: store,
    url: new URL('http://localhost/api/routing/orchestrator?taskType=general'),
    sendJson: (r, s, b) => { status = s; body = b; }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.profile_id, 'default');
  assert.equal(body.config.mode, 'adaptive');
});

test('handleOrchestratorRoutingRoutes handles PATCH request successfully with settingsStore', async () => {
  let status = null;
  let body = null;
  const req = { method: 'PATCH', headers: {} };
  const res = {};
  const settingsStore = {
    getSettings: () => ({ orchestrator_brain: { mode: 'adaptive' } }),
    updateSettings: (profileId, patch) => ({
      ok: true,
      settings: { orchestrator_brain: { mode: patch.orchestrator_brain.mode } }
    })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    profileSettingsStore: settingsStore,
    readJsonBody: async () => ({ mode: 'deterministic' }),
    sendJson: (r, s, b) => { status = s; body = b; }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.config.mode, 'deterministic');
});
