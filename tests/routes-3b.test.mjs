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

test('/api/vm/* routes run only in peer-control phase and enforce vm:admin ACL', async () => {
  const baseCtx = {
    phase: 'peer-control',
    config: { nodeId: 'node-1', nodeName: 'Node 1', controlPin: '1234' },
    auth: { isLocal: true, peerNodeId: 'node-1' },
    getVmLocationsSafe: async () => ({ nasHubLocation: { rootPath: '/tmp/hub' } }),
    getCatalogWithNasStatus: () => ({ templates: [] }),
    getHubDownloadJobs: () => [{ id: 'job-1' }],
    isPeerScopeAllowed: () => false,
    VM_AUTH_SCOPES: ['vm:control', 'vm:admin']
  };

  for (const pathname of ['/api/vm/catalog', '/api/vm/locations', '/api/vm/images/jobs', '/api/vm/auth/status']) {
    const { sent, sendJson } = createSendJson();
    const handled = await dispatchModularRoutes(
      { method: 'GET', headers: {} },
      createMockRes(),
      { ...baseCtx, pathname, url: new URL(`http://localhost${pathname}`), sendJson }
    );
    assert.equal(handled, true, `expected handled=true for ${pathname}`);
    assert.equal(sent[0].status, 200);
    assert.equal(sent[0].data.ok, true);
  }

  // Remote peer without vm:admin -> 403
  const { sent: denySent, sendJson: denySend } = createSendJson();
  const denyHandled = await dispatchModularRoutes(
    { method: 'PUT', headers: {} },
    createMockRes(),
    {
      ...baseCtx,
      auth: { isLocal: false, peerNodeId: 'peer-x' },
      pathname: '/api/vm/locations',
      url: new URL('http://localhost/api/vm/locations'),
      sendJson: denySend
    }
  );
  assert.equal(denyHandled, true);
  assert.equal(denySent[0].status, 403);
  assert.equal(denySent[0].data.code, 'VM_ADMIN_REQUIRED');

  // Wrong phases must return false (ACL isolation)
  for (const badPhase of ['pre-auth', 'public', 'auth', 'peer']) {
    const { sendJson } = createSendJson();
    const handled = await dispatchModularRoutes(
      { method: 'GET', headers: {} },
      createMockRes(),
      { ...baseCtx, phase: badPhase, pathname: '/api/vm/catalog', url: new URL('http://localhost/api/vm/catalog'), sendJson }
    );
    assert.equal(handled, false);
  }
});

test('/api/memory/* routes run in auth phase and preserve DELETE /entries vs local order', async () => {
  const deleted = [];
  const baseCtx = {
    phase: 'auth',
    config: { nodeId: 'node-1', nodeName: 'Node 1', memoryAutoInject: true, memoryInjectMaxTokens: 600 },
    saveConfig: () => {},
    localMemory: {
      getPublicState: () => ({ count: 0 }),
      deleteMemory: (id) => { deleted.push(['local', id]); return { ok: true, id }; }
    },
    resolveSwarmMemoryHostTarget: async () => ({ isRemoteHost: false, activeSwarmId: 'sw-1' }),
    maybeProxyMemoryToHost: async () => false,
    getActiveSwarmId: () => 'sw-1',
    centralMemoryProfiles: {
      listProfiles: () => [{ slug: 'default' }],
      getServiceForProfile: () => ({
        profile: { slug: 'default' },
        service: {
          delete: async ({ id }) => { deleted.push(['mcp', id]); return { ok: true, id }; },
          stats: async () => ({ total: 0 })
        }
      })
    },
    enforceProfileAuth: () => true
  };

  for (const [method, pathname, body] of [
    ['GET', '/api/memory/state', null],
    ['GET', '/api/memory/profiles', null],
    ['POST', '/api/memory/config', { memoryInjectMaxTokens: 800 }],
    ['DELETE', '/api/memory/entries/id-1', null],
    ['DELETE', '/api/memory/id-2', null]
  ]) {
    const { sent, sendJson } = createSendJson();
    const handled = await dispatchModularRoutes(
      { method, headers: {} },
      createMockRes(),
      { ...baseCtx, pathname, url: new URL(`http://localhost${pathname}`), sendJson, readJsonBody: async () => body || {} }
    );
    assert.equal(handled, true, `expected handled=true for ${method} ${pathname}`);
    assert.equal(sent[0].status, 200);
  }
  assert.deepEqual(deleted, [['mcp', 'id-1'], ['local', 'id-2']]);

  const wrongPhase = await dispatchModularRoutes(
    { method: 'GET', headers: {} },
    createMockRes(),
    { ...baseCtx, phase: 'peer-control', pathname: '/api/memory/state', url: new URL('http://localhost/api/memory/state'), sendJson: createSendJson().sendJson }
  );
  assert.equal(wrongPhase, false);
});

test('/api/ext-api/* routes run in auth phase across state and keys handlers', async () => {
  const baseCtx = {
    phase: 'auth',
    config: { nodeId: 'node-1', nodeName: 'Node 1' },
    getActiveSwarmId: () => 'sw-1',
    getLinkedNodes: async () => [],
    isNodeInSwarm: () => true,
    findLinkedTarget: () => null,
    buildExternalApiEndpoints: async () => ({ swarmV1Url: 'http://example.com/v1', machines: [] }),
    buildIntegrationSnippets: ({ apiKey }) => ({ curl: apiKey }),
    externalApi: {
      getPublicState: () => ({ settings: {}, keys: [], recentLogs: [] }),
      upsertSyncedKey: (rec) => ({ id: rec?.id || 'k-sync' }),
      createKey: () => ({ key: { id: 'k1', scopeType: 'machine' }, secret: 'sk-test' }),
      exportKeyRecordForSync: () => null,
      toggleKey: (id, enabled) => ({ id, enabled, scopeType: 'machine' }),
      getKeyById: (id) => ({ id, scopeType: 'machine' }),
      deleteKey: (id) => ({ ok: true, id }),
      revealKeySecret: () => ({ secret: '', key: null })
    }
  };

  for (const [method, pathname, body] of [
    ['GET', '/api/ext-api/state', null],
    ['POST', '/api/ext-api/sync-key', { action: 'upsert', record: { id: 'k-sync' } }],
    ['POST', '/api/ext-api/keys', { scopeType: 'machine', name: 'Demo' }],
    ['POST', '/api/ext-api/keys/k1/toggle', { enabled: false }],
    ['DELETE', '/api/ext-api/keys/k1', null],
    ['POST', '/api/ext-api/snippets', { apiKey: 'sk-demo' }]
  ]) {
    const { sent, sendJson } = createSendJson();
    const handled = await dispatchModularRoutes(
      { method, headers: {} },
      createMockRes(),
      { ...baseCtx, pathname, url: new URL(`http://localhost${pathname}`), sendJson, readJsonBody: async () => body || {} }
    );
    assert.equal(handled, true, `expected handled=true for ${method} ${pathname}`);
    assert.equal(sent[0].status, 200);
  }

  const wrongPhase = await dispatchModularRoutes(
    { method: 'GET', headers: {} },
    createMockRes(),
    { ...baseCtx, phase: 'public', pathname: '/api/ext-api/state', url: new URL('http://localhost/api/ext-api/state'), sendJson: createSendJson().sendJson }
  );
  assert.equal(wrongPhase, false);
});
