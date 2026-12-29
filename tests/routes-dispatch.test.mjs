import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchModularRoutes } from '../src/routes/index.mjs';

function createMockRes() {
  const state = { status: 0, headers: {}, body: '' };
  return {
    state,
    writeHead(status, headers = {}) {
      state.status = status;
      state.headers = headers;
    },
    end(payload = '') {
      state.body = payload;
    }
  };
}

function createMockSendJson() {
  const sent = [];
  const sendJson = (res, status, data, headers = {}) => {
    sent.push({ status, data, headers });
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
    res.end(JSON.stringify(data));
  };
  return { sent, sendJson };
}

test('health-routes handles GET /health, GET /api/health, and /.well-known/ai-node.json in public phase', async () => {
  for (const pathname of ['/health', '/api/health']) {
    const res = createMockRes();
    const { sent, sendJson } = createMockSendJson();
    const handled = await dispatchModularRoutes(
      { method: 'GET', headers: {} },
      res,
      {
        phase: 'public',
        pathname,
        sendJson,
        detectAdminPrivileged: async () => ({ admin_privileged: true, method: 'sudo' }),
        getOsUsername: () => 'tester',
        appVersion: '5.25.267',
        serverBootId: 'boot-1',
        serverStartedAt: '2026-12-29T00:00:00Z',
        updater: { state: { status: 'idle' } },
        config: { nodeId: 'node-a', nodeName: 'Node A', machineId: 'm-1' },
        getMachineHardwareId: () => 'hw-1',
        computePhysicalHostId: () => 'phys-1',
        tunnel: { getActivePublicUrl: () => '' },
        readBootIdentity: () => ({ mismatch: false }),
        readDiskHealth: () => ({ level: 'ok', volumes: [], warnings: [] })
      }
    );
    assert.equal(handled, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].status, 200);
    assert.equal(sent[0].data.status, 'ok');
    assert.equal(sent[0].data.version, '5.25.267');
    assert.equal(sent[0].headers['Cache-Control'], 'no-store');
  }

  const res = createMockRes();
  const { sent, sendJson } = createMockSendJson();
  const handledManifest = await dispatchModularRoutes(
    { method: 'GET', headers: {} },
    res,
    {
      phase: 'public',
      pathname: '/.well-known/ai-node.json',
      sendJson,
      config: {},
      appVersion: '5.25.267',
      getLocalProfile: async () => ({ ollama: { models: [] } }),
      buildAiNodeManifest: async () => ({ app: 'TunLink', version: '5.25.267' })
    }
  );
  assert.equal(handledManifest, true);
  assert.equal(sent[0].status, 200);
  assert.equal(sent[0].data.app, 'TunLink');
});

test('arch-routes handles pre-auth, auth, and peer phases with strict phase isolation', async () => {
  const token = 'A'.repeat(32);
  const archLinkManager = {
    consumeRequest: ({ token: t }) => ({
      ok: t === token,
      status: t === token ? 200 : 404,
      markdown: '# arch',
      headers: { 'Content-Type': 'text/markdown; charset=utf-8' }
    }),
    getActiveCount: () => 1,
    getAuditLog: () => [{ action: 'created', ok: true }],
    revokeAll: () => ({ revokedCount: 2 }),
    createLink: () => ({ url: 'https://example.com/arch/x.md', path: '/arch/x.md', expiresAt: '2026-12-30T00:00:00Z', maxReads: 2 })
  };

  // pre-auth /arch/<token>.md
  const preRes = createMockRes();
  const preHandled = await dispatchModularRoutes(
    { method: 'GET', headers: {} },
    preRes,
    { phase: 'pre-auth', prePathname: `/arch/${token}.md`, preSearch: '', archLinkManager, getClientIp: () => '127.0.0.1' }
  );
  assert.equal(preHandled, true);
  assert.equal(preRes.state.status, 200);
  assert.equal(preRes.state.body, '# arch');

  // Wrong phase must return false
  const wrongPhase = await dispatchModularRoutes(
    { method: 'GET', headers: {} },
    createMockRes(),
    { phase: 'auth', pathname: `/arch/${token}.md`, prePathname: `/arch/${token}.md`, archLinkManager }
  );
  assert.equal(wrongPhase, false);

  // auth GET /api/admin/arch-link/audit
  const auditRes = createMockRes();
  const { sent: auditSent, sendJson: auditSend } = createMockSendJson();
  const auditHandled = await dispatchModularRoutes(
    { method: 'GET', headers: {} },
    auditRes,
    { phase: 'auth', pathname: '/api/admin/arch-link/audit', sendJson: auditSend, archLinkManager }
  );
  assert.equal(auditHandled, true);
  assert.equal(auditSent[0].data.activeCount, 1);

  // peer DELETE /api/swarm/arch-link/revoke
  const revRes = createMockRes();
  const { sent: revSent, sendJson: revSend } = createMockSendJson();
  const revHandled = await dispatchModularRoutes(
    { method: 'DELETE', headers: {} },
    revRes,
    { phase: 'peer', pathname: '/api/swarm/arch-link/revoke', sendJson: revSend, archLinkManager, config: { nodeId: 'n1' } }
  );
  assert.equal(revHandled, true);
  assert.equal(revSent[0].data.revokedCount, 2);
});

test('help-routes handles /api/help-requests and /api/help/requests and returns false for unknown routes', async () => {
  const helpRequests = {
    counts: () => ({ open: 1 }),
    list: () => [{ id: 'h-1', status: 'open' }],
    create: (body) => ({ id: 'h-2', ...body }),
    respond: async (id, opts) => ({ id, ...opts })
  };

  const listRes = createMockRes();
  const { sent: listSent, sendJson: listSend } = createMockSendJson();
  const listHandled = await dispatchModularRoutes(
    { method: 'GET', headers: {} },
    listRes,
    {
      phase: 'auth',
      pathname: '/api/help-requests',
      url: new URL('http://localhost/api/help-requests?status=open'),
      sendJson: listSend,
      helpRequests
    }
  );
  assert.equal(listHandled, true);
  assert.equal(listSent[0].status, 200);
  assert.equal(listSent[0].data.items[0].id, 'h-1');

  const createRes = createMockRes();
  const { sent: createSent, sendJson: createSend } = createMockSendJson();
  const createHandled = await dispatchModularRoutes(
    { method: 'POST', headers: {} },
    createRes,
    {
      phase: 'auth',
      pathname: '/api/help/requests',
      url: new URL('http://localhost/api/help/requests'),
      sendJson: createSend,
      readJsonBody: async () => ({ title: 'Need token' }),
      helpRequests
    }
  );
  assert.equal(createHandled, true);
  assert.equal(createSent[0].data.item.id, 'h-2');

  const respondRes = createMockRes();
  const { sent: respondSent, sendJson: respondSend } = createMockSendJson();
  const respondHandled = await dispatchModularRoutes(
    { method: 'POST', headers: {} },
    respondRes,
    {
      phase: 'auth',
      pathname: '/api/help-requests/h-1/respond',
      url: new URL('http://localhost/api/help-requests/h-1/respond'),
      sendJson: respondSend,
      readJsonBody: async () => ({ responseText: 'done' }),
      helpRequests
    }
  );
  assert.equal(respondHandled, true);
  assert.equal(respondSent[0].data.responseText, 'done');

  // Unmatched routes must return false across phases
  for (const phase of ['pre-auth', 'public', 'auth', 'peer']) {
    const res = createMockRes();
    const handled = await dispatchModularRoutes(
      { method: 'GET', headers: {} },
      res,
      { phase, pathname: '/api/does-not-exist', prePathname: '/api/does-not-exist', sendJson: listSend }
    );
    assert.equal(handled, false);
  }
});
