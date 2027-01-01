import test from 'node:test';
import assert from 'node:assert/strict';
import { handleOrchestratorRoutingRoutes } from '../../src/routes/orchestrator-routing-routes.mjs';

test('handleOrchestratorRoutingRoutes - phase and pathname filtering', async () => {
  let handled = false;
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    end(payload) { this.body = payload; }
  };

  // Non-auth phase when ctx.phase is set to something else
  handled = await handleOrchestratorRoutingRoutes({ method: 'GET' }, res, { phase: 'post-auth', pathname: '/api/routing/orchestrator' });
  assert.equal(handled, false);

  // Wrong pathname
  handled = await handleOrchestratorRoutingRoutes({ method: 'GET' }, res, { phase: 'auth', pathname: '/api/other' });
  assert.equal(handled, false);
});

test('handleOrchestratorRoutingRoutes - 503 when stores are missing', async () => {
  let status = null;
  let sentBody = null;
  const res = {
    statusCode: 200,
    setHeader() {},
    end() {}
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    sendJson(r, code, data) {
      status = code;
      sentBody = data;
    }
  };

  const handled = await handleOrchestratorRoutingRoutes({ method: 'GET' }, res, ctx);
  assert.equal(handled, true);
  assert.equal(status, 503);
  assert.equal(sentBody.ok, false);
  assert.match(sentBody.error, /OrchestratorBrainStore unavailable/);
});

test('handleOrchestratorRoutingRoutes - GET request success with store', async () => {
  let status = null;
  let sentBody = null;
  const res = {};
  const store = {
    getConfig() { return { mode: 'balanced', candidates: [] }; }
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: store,
    url: new URL('http://localhost/api/routing/orchestrator?taskType=code&profile=custom-profile'),
    sendJson(r, code, data) {
      status = code;
      sentBody = data;
    }
  };

  const handled = await handleOrchestratorRoutingRoutes({ method: 'GET' }, res, ctx);
  assert.equal(handled, true);
  assert.equal(status, 200);
  assert.equal(sentBody.ok, true);
  assert.equal(sentBody.profile_id, 'custom-profile');
  assert.equal(sentBody.config.mode, 'balanced');
});

test('handleOrchestratorRoutingRoutes - PATCH request handling invalid JSON body', async () => {
  let status = null;
  let sentBody = null;
  const res = {};
  const store = {};
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: store,
    async readJsonBody() {
      throw new Error('Unexpected token in JSON');
    },
    sendJson(r, code, data) {
      status = code;
      sentBody = data;
    }
  };

  const handled = await handleOrchestratorRoutingRoutes({ method: 'PATCH' }, res, ctx);
  assert.equal(handled, true);
  assert.equal(status, 400);
  assert.equal(sentBody.ok, false);
  assert.equal(sentBody.error, 'Invalid JSON request body');
});

test('handleOrchestratorRoutingRoutes - PATCH request handling non-object body', async () => {
  let status = null;
  let sentBody = null;
  const res = {};
  const store = {};
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: store,
    async readJsonBody() {
      return ['not-an-object'];
    },
    sendJson(r, code, data) {
      status = code;
      sentBody = data;
    }
  };

  const handled = await handleOrchestratorRoutingRoutes({ method: 'POST' }, res, ctx);
  assert.equal(handled, true);
  assert.equal(status, 400);
  assert.equal(sentBody.ok, false);
  assert.match(sentBody.error, /must be a JSON object/);
});

test('handleOrchestratorRoutingRoutes - PATCH request successfully updates store config', async () => {
  let status = null;
  let sentBody = null;
  let updatedConfig = null;
  const res = {};
  const store = {
    updateConfig(patch) {
      updatedConfig = patch;
      return { ok: true, config: { mode: patch.mode } };
    }
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: store,
    async readJsonBody() {
      return { mode: 'speed', profile_id: 'test-user', taskType: 'chat' };
    },
    sendJson(r, code, data) {
      status = code;
      sentBody = data;
    }
  };

  const handled = await handleOrchestratorRoutingRoutes({ method: 'PATCH' }, res, ctx);
  assert.equal(handled, true);
  assert.equal(status, 200);
  assert.equal(sentBody.ok, true);
  assert.equal(sentBody.profile_id, 'test-user');
  assert.deepEqual(updatedConfig, { mode: 'speed' });
});
