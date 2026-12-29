import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchModularRoutes } from '../src/routes/index.mjs';

function createMockRes() {
  const state = { status: 0, headers: {}, body: '' };
  return {
    state,
    writeHead(status, headers = {}) { state.status = status; state.headers = headers; },
    end(payload = '') { state.body = payload; }
  };
}

function createSendJson() {
  const sent = [];
  const sendJson = (res, status, data, headers = {}) => {
    sent.push({ status, data, headers });
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
    res.end(JSON.stringify(data));
  };
  return { sent, sendJson };
}

test('/api/studio/* routes run in auth phase across catalog, tasks/chat, and workflows modules', async () => {
  const baseCtx = {
    phase: 'auth',
    config: { nodeId: 'n1', nodeName: 'Node 1', projects: [] },
    appVersion: '5.25.269',
    dataDir: '/tmp',
    rootDir: process.cwd(),
    getLinkedNodes: async () => [],
    detectLocalStudioApps: async () => [],
    studioModules: { listModules: async () => [] },
    STUDIO_PRODUCTS: [],
    studioCompanions: { listCompanions: () => [], listJobs: () => [] },
    getToolsStatus: async () => ({}),
    loadToolBenchmarks: () => ({}),
    buildStudioToolsCatalog: () => [],
    TOOL_CATEGORIES: [],
    getBestToolByCategory: () => ({}),
    studioStorage: {
      readSavedFile: async () => ({ entry: { filename: 'demo.html', mimeType: 'text/html' }, buffer: Buffer.from('<h1>x</h1>') })
    },
    studioChat: { listConversations: () => [], getConversation: () => null },
    studioWorkflows: { listTemplates: () => [], listSavedAutomations: () => [] },
    unifiedWebAiBridge: { getStatus: () => ({ ok: true }) },
    skyDiveAgent: { getStatus: () => ({ ok: true, active: false }) }
  };

  for (const pathname of [
    '/api/studio/overview',
    '/api/studio/tools-catalog',
    '/api/studio/files/preview',
    '/api/studio/chat/state',
    '/api/studio/tasks',
    '/api/studio/workflows/templates',
    '/api/studio/web-ai/status',
    '/api/studio/skydive/status'
  ]) {
    const res = createMockRes();
    const { sent, sendJson } = createSendJson();
    const handled = await dispatchModularRoutes(
      { method: 'GET', headers: {} },
      res,
      { ...baseCtx, pathname, url: new URL(`http://localhost${pathname}`), sendJson }
    );
    assert.equal(handled, true, `expected handled=true for ${pathname}`);
    if (pathname === '/api/studio/files/preview') {
      assert.equal(res.state.status, 200);
      assert.equal(res.state.headers['X-Content-Type-Options'], 'nosniff');
      assert.equal(res.state.headers['Content-Security-Policy'], "sandbox; default-src 'none'");
      assert.match(res.state.headers['Content-Disposition'], /^attachment;/);
    } else {
      assert.equal(sent[0].status, 200);
    }
  }

  // Wrong phase returns false
  for (const badPhase of ['pre-auth', 'public', 'peer', 'peer-control']) {
    const handled = await dispatchModularRoutes(
      { method: 'GET', headers: {} },
      createMockRes(),
      { ...baseCtx, phase: badPhase, pathname: '/api/studio/overview', url: new URL('http://localhost/api/studio/overview'), sendJson: createSendJson().sendJson }
    );
    assert.equal(handled, false);
  }
});

test('/api/peer-ai/* routes run only in peer-control phase across all 5 modules', async () => {
  const baseCtx = {
    phase: 'peer-control',
    auth: { isLocal: false, peerNodeId: 'peer-1' },
    config: { nodeId: 'n1', nodeName: 'Node 1' },
    saveConfig: () => {},
    rootDir: process.cwd(),
    externalApi: { findKeyByHash: () => null, sanitizeKeyForUi: (x) => x },
    getPullProgressByModel: () => null,
    getPullProgress: () => ({}),
    invalidateSystemProfileCache: () => {},
    desktopTunnelClient: { pushProfilesNow: async () => {} },
    projectContextManager: { getContext: () => ({ projectId: 'p1' }) },
    centralMemoryProfiles: { listProfiles: () => [{ slug: 'default' }] }
  };

  for (const [method, pathname, body, expectedStatus] of [
    ['POST', '/api/peer-ai/ext-api/lookup-key-hash', { keyHash: 'abc' }, 200],
    ['GET', '/api/peer-ai/pull-status', null, 200],
    ['POST', '/api/peer-ai/set-role', { aiRole: 'worker' }, 200],
    ['GET', '/api/peer-ai/projects/context?projectId=p1', null, 200],
    ['GET', '/api/peer-ai/memory/profiles', null, 200],
    ['GET', '/api/peer-ai/model-lab/export-blob', null, 400]
  ]) {
    const u = new URL(`http://localhost${pathname}`);
    const { sent, sendJson } = createSendJson();
    const handled = await dispatchModularRoutes(
      { method, headers: {}, setTimeout: () => {} },
      createMockRes(),
      { ...baseCtx, pathname: u.pathname, url: u, sendJson, readJsonBody: async () => body || {} }
    );
    assert.equal(handled, true, `expected handled=true for ${method} ${u.pathname}`);
    assert.equal(sent[0].status, expectedStatus);
  }

  // Wrong phase returns false (strict post-ACL isolation)
  for (const badPhase of ['pre-auth', 'public', 'auth', 'peer']) {
    const handled = await dispatchModularRoutes(
      { method: 'GET', headers: {} },
      createMockRes(),
      { ...baseCtx, phase: badPhase, pathname: '/api/peer-ai/pull-status', url: new URL('http://localhost/api/peer-ai/pull-status'), sendJson: createSendJson().sendJson }
    );
    assert.equal(handled, false);
  }
});
