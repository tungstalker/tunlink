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

test('handleOrchestratorRoutingRoutes ignores non-matching path or phase', async () => {
  const req = { method: 'GET' };
  let jsonCalled = false;
  const res = {};
  const ctx = {
    phase: 'post-auth',
    pathname: '/api/other',
    sendJson: () => { jsonCalled = true; }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
  assert.strictEqual(jsonCalled, false);
});

test('handleOrchestratorRoutingRoutes returns 503 if stores unavailable', async () => {
  const req = { method: 'GET' };
  let status = null;
  let payload = null;
  const res = {};
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: null,
    profileSettingsStore: null,
    sendJson: (r, s, p) => { status = s; payload = p; }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(status, 503);
  assert.strictEqual(payload.ok, false);
  assert.match(payload.error, /unavailable/i);
});

test('handleOrchestratorRoutingRoutes handles GET request with settingsStore', async () => {
  const req = { method: 'GET', headers: {} };
  let status = null;
  let payload = null;
  const res = {};
  const settingsStore = {
    getSettings: (profileId) => ({
      orchestrator_brain: { mode: 'auto', profile: profileId }
    })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    profileSettingsStore: settingsStore,
    url: new URL('http://localhost/api/routing/orchestrator?profile=default'),
    sendJson: (r, s, p) => { status = s; payload = p; }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(status, 200);
  assert.strictEqual(payload.ok, true);
  assert.strictEqual(payload.profile_id, 'default');
  assert.deepStrictEqual(payload.config, { mode: 'auto', profile: 'default' });
});

test('handleOrchestratorRoutingRoutes handles PATCH request successfully', async () => {
  const req = { method: 'PATCH', headers: {} };
  let status = null;
  let payload = null;
  const res = {};
  const settingsStore = {
    updateSettings: (profileId, patch) => ({
      ok: true,
      settings: { orchestrator_brain: { ...patch.orchestrator_brain, updated: true } }
    })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    profileSettingsStore: settingsStore,
    url: new URL('http://localhost/api/routing/orchestrator'),
    readJsonBody: async () => ({ mode: 'manual', taskType: 'general' }),
    sendJson: (r, s, p) => { status = s; payload = p; }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(status, 200);
  assert.strictEqual(payload.ok, true);
  assert.strictEqual(payload.config.mode, 'manual');
  assert.strictEqual(payload.config.updated, true);
});

test('handleOrchestratorRoutingRoutes returns 400 on invalid JSON body', async () => {
  const req = { method: 'PATCH', headers: {} };
  let status = null;
  let payload = null;
  const res = {};
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: { getConfig: () => ({}) },
    readJsonBody: async () => { throw new Error('Syntax error'); },
    sendJson: (r, s, p) => { status = s; payload = p; }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(status, 400);
  assert.strictEqual(payload.ok, false);
  assert.strictEqual(payload.code, 'INVALID_JSON');
});

test('handleOrchestratorRoutingRoutes - gracefully handles peer_not_found / HEALTH_MONITOR_FAIL during state resolution', async () => {
  const req = { method: 'PATCH', headers: {} };
  let status = null;
  let payload = null;
  const res = {};
  const settingsStore = {
    updateSettings: (profileId, patch) => ({
      ok: true,
      settings: { orchestrator_brain: patch.orchestrator_brain }
    })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    profileSettingsStore: settingsStore,
    url: new URL('http://localhost/api/routing/orchestrator'),
    readJsonBody: async () => ({ mode: 'adaptive', taskType: 'general' }),
    resolveOrchestratorBrainState: async () => {
      throw new Error('HEALTH_MONITOR_FAIL: peer_not_found for node-77');
    },
    sendJson: (r, s, p) => { status = s; payload = p; }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(status, 200);
  assert.strictEqual(payload.ok, true);
  assert.strictEqual(payload.status, 'degraded');
  assert.match(payload.warning, /HEALTH_MONITOR_FAIL/);
});

test('handleOrchestratorRoutingRoutes - returns false for unsupported method on matching path', async () => {
  const req = { method: 'DELETE' };
  const res = {};
  let jsonCalled = false;
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: { getConfig: () => ({ mode: 'adaptive' }) },
    sendJson: () => { jsonCalled = true; }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
  assert.strictEqual(jsonCalled, false);
});

const defaultCtx = {
  pathname: '/api/routing/orchestrator',
  url: new URL('http://localhost/api/routing/orchestrator'),
  sendJson: (_res, _status, body) => body,
  orchestratorBrainStore: {
    getConfig: () => ({ config: {}, resolved: null, candidates: [] }),
    updateConfig: () => ({ ok: true, config: {} }),
  },
  profileSessions: {
    extractClientIdFromRequest: () => '',
    getClientSession: () => ({ activeProfile: 'default' }),
  },
};

const makeMockReq = (overrides = {}) => ({
  method: 'GET',
  url: 'http://localhost/api/routing/orchestrator',
  headers: {},
  ...overrides,
});

const makeMockRes = () => ({
  statusCode: null,
  sent: null,
  json: null,
  setHeader: () => {},
  end: (data) => { this.sent = data; },
});

test('handleOrchestratorRoutingRoutes returns false for non-matching pathname', async () => {
  const req = makeMockReq();
  const res = makeMockRes();
  const ctx = { ...defaultCtx, pathname: '/api/other' };
  const result = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(result, false);
});

test('handleOrchestratorRoutingRoutes handles GET config request', async () => {
  const req = makeMockReq({ method: 'GET' });
  const res = makeMockRes();
  const ctx = { ...defaultCtx };
  const result = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(result, true);
});

test('handleOrchestratorRoutingRoutes handles POST config update', async () => {
  const req = makeMockReq({ method: 'POST' });
  const res = makeMockRes();
  const ctx = { ...defaultCtx };
  const result = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(typeof result, 'boolean');
});

test('handleOrchestratorRoutingRoutes handles missing orchestratorBrainStore gracefully', async () => {
  const req = makeMockReq();
  const res = makeMockRes();
  const ctx = { ...defaultCtx, orchestratorBrainStore: null };
  const result = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(typeof result, 'boolean');
});

test('handleOrchestratorRoutingRoutes handles missing profileSessions gracefully', async () => {
  const req = makeMockReq();
  const res = makeMockRes();
  const ctx = { ...defaultCtx, profileSessions: null };
  const result = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(typeof result, 'boolean');
});

test('handleOrchestratorRoutingRoutes passes through non-matching path', async () => {
  const req = { method: 'GET', headers: {} };
  const res = { statusCode: 200, headers: {}, writeHead() {}, end() {} };
  let sent = false;
  const ctx = {
    phase: 'auth',
    pathname: '/api/other',
    sendJson: () => { sent = true; }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, false);
  assert.equal(sent, false);
});

test('handleOrchestratorRoutingRoutes handles GET with missing store and settingsStore', async () => {
  const req = { method: 'GET', headers: {} };
  const res = { statusCode: 200, headers: {}, writeHead() {}, end() {} };
  let sentStatus = null;
  let sentBody = null;
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    sendJson: (resObj, status, body) => {
      sentStatus = status;
      sentBody = body;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(sentStatus, 503);
  assert.equal(sentBody.ok, false);
});

test('handleOrchestratorRoutingRoutes successfully retrieves orchestrator routing config on GET', async () => {
  const req = { method: 'GET', headers: {} };
  const res = {};
  let sentStatus = null;
  let sentBody = null;
  const mockStore = {
    getConfig: () => ({ mode: 'autonomous', fallback: 'balanced' })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: mockStore,
    sendJson: (_, status, body) => {
      sentStatus = status;
      sentBody = body;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(sentStatus, 200);
  assert.equal(sentBody.ok, true);
  assert.equal(sentBody.config.mode, 'autonomous');
});

test('handleOrchestratorRoutingRoutes returns false on missing req/res/ctx', async () => {
  const handled = await handleOrchestratorRoutingRoutes(null, null, null);
  assert.strictEqual(handled, false);
});

test('handleOrchestratorRoutingRoutes ignores unmatched path', async () => {
  let sent = false;
  const res = {};
  const ctx = {
    pathname: '/api/other',
    sendJson: () => { sent = true; }
  };
  const handled = await handleOrchestratorRoutingRoutes({}, res, ctx);
  assert.strictEqual(handled, false);
  assert.strictEqual(sent, false);
});

test('handleOrchestratorRoutingRoutes handles missing stores with 503', async () => {
  let statusCode = 0;
  let payload = null;
  const res = {};
  const ctx = {
    pathname: '/api/routing/orchestrator',
    sendJson: (r, status, data) => {
      statusCode = status;
      payload = data;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes({}, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 503);
  assert.strictEqual(payload.ok, false);
  assert.strictEqual(payload.error, 'OrchestratorBrainStore unavailable');
});

test('handleOrchestratorRoutingRoutes handles GET with store successfully', async () => {
  let statusCode = 0;
  let payload = null;
  const res = {};
  const store = {
    getConfig: () => ({ mode: 'autonomous' })
  };
  const ctx = {
    pathname: '/api/routing/orchestrator',
    orchestratorBrainStore: store,
    sendJson: (r, status, data) => {
      statusCode = status;
      payload = data;
    },
    url: new URL('http://localhost/api/routing/orchestrator?taskType=code')
  };
  const handled = await handleOrchestratorRoutingRoutes({ method: 'GET' }, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 200);
  assert.strictEqual(payload.ok, true);
  assert.strictEqual(payload.profile_id, 'default');
  assert.deepEqual(payload.config, { mode: 'autonomous' });
});

test('handleOrchestratorRoutingRoutes - returns false for non-matching pathname', async () => {
  const req = { method: 'GET' };
  const res = {};
  const ctx = { pathname: '/api/other', phase: 'auth', sendJson: () => {} };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, false);
});

test('handleOrchestratorRoutingRoutes - returns 503 when stores are missing', async () => {
  let statusCode = 0;
  let responseData = null;
  const req = { method: 'GET' };
  const res = {};
  const ctx = {
    pathname: '/api/routing/orchestrator',
    phase: 'auth',
    sendJson: (r, status, data) => {
      statusCode = status;
      responseData = data;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusCode, 503);
  assert.equal(responseData.ok, false);
});

test('handleOrchestratorRoutingRoutes - handles GET successfully with default store', async () => {
  let statusCode = 0;
  let responseData = null;
  const req = { method: 'GET', headers: {} };
  const res = {};
  const store = {
    getConfig: () => ({ mode: 'balanced' })
  };
  const ctx = {
    pathname: '/api/routing/orchestrator',
    phase: 'auth',
    orchestratorBrainStore: store,
    url: new URL('http://localhost/api/routing/orchestrator'),
    sendJson: (r, status, data) => {
      statusCode = status;
      responseData = data;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusCode, 200);
  assert.equal(responseData.ok, true);
  assert.equal(responseData.profile_id, 'default');
});

test('handleOrchestratorRoutingRoutes - validates profileId format on GET', async () => {
  let statusCode = 0;
  let responseData = null;
  const req = { method: 'GET', headers: {} };
  const res = {};
  const ctx = {
    pathname: '/api/routing/orchestrator',
    phase: 'auth',
    orchestratorBrainStore: { getConfig: () => ({}) },
    url: new URL('http://localhost/api/routing/orchestrator?profile_id=INVALID!PROFILE!ID'),
    sendJson: (r, status, data) => {
      statusCode = status;
      responseData = data;
    }
  };
  const handled = await handleOrchestratorRoutingRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusCode, 400);
  assert.equal(responseData.ok, false);
  assert.equal(responseData.code, 'INVALID_PROFILE_ID');
});
