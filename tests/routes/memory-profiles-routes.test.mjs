import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMemoryProfilesRoutes } from '../../src/routes/memory-profiles-routes.mjs';

function makeRes() {
  const res = { statusCode: 0, body: null };
  return res;
}

function makeCtx(overrides = {}) {
  const profiles = [{ slug: 'default', name: 'Default' }];
  const ctx = {
    phase: 'auth',
    pathname: '',
    url: new URL('http://localhost/api/memory/state'),
    config: { nodeId: 'node-1', nodeName: 'host', httpPort: 48788 },
    sendJson: (res, status, body) => { res.statusCode = status; res.body = body; },
    readJsonBody: async () => ({}),
    dataDir: '/tmp/data',
    rootDir: '/tmp/root',
    localMemory: {
      getPublicState: () => ({ items: [] }),
      search: async () => ({ results: [] }),
      addMemory: async (b) => ({ id: 1, ...b }),
      reindex: async () => ({ ok: true })
    },
    obsidianVault: { vaultDir: '/tmp/vault' },
    learningSignals: {},
    selfEvolve: {},
    resolveSwarmMemoryHostTarget: async () => ({ isRemoteHost: false, activeSwarmId: 'swarm-1' }),
    maybeProxyMemoryToHost: async () => false,
    getActiveSwarmId: () => 'swarm-1',
    centralMemoryProfiles: {
      listProfiles: () => profiles,
      getProfile: (slug) => profiles.find((p) => p.slug === slug) || null,
      upsertProfile: (body) => ({ ok: true, profile: { slug: body.slug || 'new', name: body.name || 'New' } }),
      deleteProfile: async (slug) => ({ ok: true, slug })
    },
    enforceProfileAuth: () => true,
    handleProfileActionRoute: async () => false,
    buildRemoteBrainAdapter: () => ({}),
    getAntigravitySyncStatus: async () => ({}),
    syncToAntigravity: async () => ({}),
    handleBrainApiRequest: async () => {},
    profileSessions: {
      extractClientIdFromRequest: () => 'client-1',
      getClientSession: () => ({ activeProfile: 'default', expiresAt: 0 }),
      extractTokenFromRequest: () => '',
      validateSession: () => true,
      lockProfile: () => {}
    },
    profileSettingsStore: {
      getSettings: () => ({}),
      updateSettings: () => ({ ok: true }),
      deleteSettings: () => {}
    },
    ownerSovereignty: { requireOwnerSession: () => ({ ok: true }) }
  };
  return { ...ctx, ...overrides };
}

function makeReq(method) {
  return { method, headers: {} };
}

test('handleMemoryProfilesRoutes returns false for non-memory path', async () => {
  const ctx = makeCtx({ pathname: '/api/other', url: new URL('http://localhost/api/other') });
  const res = makeRes();
  const out = await handleMemoryProfilesRoutes(makeReq('GET'), res, ctx);
  assert.equal(out, false);
});

test('handleMemoryProfilesRoutes GET /api/memory/state returns 200', async () => {
  const ctx = makeCtx({ pathname: '/api/memory/state', url: new URL('http://localhost/api/memory/state') });
  const res = makeRes();
  const out = await handleMemoryProfilesRoutes(makeReq('GET'), res, ctx);
  assert.equal(out, true);
  assert.equal(res.statusCode, 200);
});

test('handleMemoryProfilesRoutes GET /api/memory/profiles returns 200', async () => {
  const ctx = makeCtx({ pathname: '/api/memory/profiles', url: new URL('http://localhost/api/memory/profiles') });
  const res = makeRes();
  const out = await handleMemoryProfilesRoutes(makeReq('GET'), res, ctx);
  assert.equal(out, true);
  assert.equal(res.statusCode, 200);
});

test('handleMemoryProfilesRoutes should handle DELETE /api/memory/profiles/:slug', async () => {
  const ctx = makeCtx({ pathname: '/api/memory/profiles/test-slug', url: new URL('http://localhost/api/memory/profiles/test-slug') });
  const res = makeRes();
  const out = await handleMemoryProfilesRoutes(makeReq('DELETE'), res, ctx);
  assert.equal(out, true);
  assert.equal(res.statusCode, 200);
});

test('handleMemoryProfilesRoutes ignores non-matching path', async () => {
  const req = { method: 'GET', url: 'http://localhost/api/other' };
  let headersSent = false;
  let responseBody = null;
  const res = {
    get headersSent() { return headersSent; },
    writeHead: () => { headersSent = true; },
    end: (b) => { responseBody = b; }
  };
  const ctx = { pathname: '/api/other' };
  const handled = await handleMemoryProfilesRoutes(req, res, ctx);
  assert.equal(handled, false);
});

test('handleMemoryProfilesRoutes handles GET /api/memory/state safely', async () => {
  const req = { method: 'GET', url: 'http://localhost/api/memory/state' };
  let statusCode = 200;
  let payload = null;
  const res = {
    headersSent: false,
    writeHead: (code) => { statusCode = code; },
    end: (b) => { payload = JSON.parse(b); }
  };
  const localMemory = {
    getPublicState: () => ({ status: 'ok', itemsCount: 12 })
  };
  const ctx = { pathname: '/api/memory/state', localMemory };
  const handled = await handleMemoryProfilesRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusCode, 200);
  assert.equal(payload.status, 'ok');
});

test('memory profiles routes defensive input validation', async () => {
  const { handleMemoryProfilesRoutes } = await import('../../src/routes/memory-profiles-routes.mjs');
  let status = 0;
  let payload = null;
  const res = {
    headersSent: false,
    writeHead: (s) => { status = s; },
    end: (str) => { try { payload = JSON.parse(str); } catch { payload = str; } }
  };
  const req = { method: 'GET', headers: {} };
  const ctx = {
    phase: 'auth',
    pathname: '/api/memory/search',
    url: { searchParams: null },
    sendJson: (r, s, p) => {
      status = s;
      payload = p;
    }
  };
  const handled = await handleMemoryProfilesRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(status, 400);
  assert.strictEqual(payload.ok, false);
});

test('handleMemoryProfilesRoutes handles null/invalid input gracefully', async () => {
  const res = { 
    headersSent: false, 
    writeHead: () => {}, 
    end: () => {} 
  };
  const ctx = { pathname: '/api/memory/search' };
  const req = { method: 'GET' };
  
  const result = await handleMemoryProfilesRoutes(req, res, ctx);
  assert.strictEqual(result, true);
});

test('handleMemoryProfilesRoutes validates search parameters', async () => {
  const captured = [];
  const res = { 
    headersSent: false, 
    writeHead: (status) => captured.push(status), 
    end: (body) => captured.push(body) 
  };
  const ctx = { pathname: '/api/memory/search', url: null };
  const req = { method: 'GET' };
  
  await handleMemoryProfilesRoutes(req, res, ctx);
  assert.strictEqual(captured[0], 400);
  assert.ok(captured[1].includes('Invalid search request parameters'));
});
