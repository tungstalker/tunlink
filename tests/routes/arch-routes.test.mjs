import test from 'node:test';
import assert from 'node:assert/strict';
import { handleArchRoutes } from '../../src/routes/arch-routes.mjs';

function createMockRes() {
  let statusCode = 200;
  let headers = {};
  let body = '';
  return {
    writeHead(status, hdrs = {}) {
      statusCode = status;
      headers = { ...headers, ...hdrs };
    },
    end(chunk) {
      if (chunk) body += chunk.toString();
    },
    getStatus() { return statusCode; },
    getHeaders() { return headers; },
    getBody() { return body; }
  };
}

test('handleArchRoutes - pre-auth phase: direct /arch/ markdown consumption', async () => {
  const req = { method: 'GET' };
  const res = createMockRes();
  const ctx = {
    phase: 'pre-auth',
    prePathname: '/arch/1234567890abcdef.md',
    preSearch: '',
    archLinkManager: {
      consumeRequest({ token, clientIp }) {
        if (token === '1234567890abcdef') {
          return { status: 200, headers: { 'Content-Type': 'text/markdown' }, ok: true, markdown: '# Arch Map' };
        }
        return { status: 404, headers: {}, ok: false };
      }
    },
    getClientIp: () => '127.0.0.1'
  };

  const handled = await handleArchRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(res.getStatus(), 200);
  assert.equal(res.getBody(), '# Arch Map');
});

test('handleArchRoutes - pre-auth phase: 429 rate limit or invalid token', async () => {
  const req = { method: 'GET' };
  const res = createMockRes();
  const ctx = {
    phase: 'pre-auth',
    prePathname: '/arch/invalidtoken12345.md',
    preSearch: '',
    archLinkManager: {
      consumeRequest() {
        return { status: 429, headers: {}, ok: false };
      }
    },
    getClientIp: () => '127.0.0.1'
  };

  const handled = await handleArchRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(res.getStatus(), 429);
  assert.equal(res.getBody(), 'Too Many Requests');
});

test('handleArchRoutes - pre-auth phase: slot route local arch consumption', async () => {
  const req = { method: 'GET' };
  const res = createMockRes();
  const ctx = {
    phase: 'pre-auth',
    prePathname: '/s/node1/arch/1234567890abcdef.md',
    preSearch: '',
    config: { nodeId: 'node1' },
    parseSlotRoute(pathname) {
      return { slotStr: 'node1', restPath: '/arch/1234567890abcdef.md' };
    },
    syncNodeSlots() {
      return { slotToNode: { node1: 'node1' } };
    },
    archLinkManager: {
      consumeRequest() {
        return { status: 200, headers: {}, ok: true, markdown: '# Slot Arch' };
      }
    },
    getClientIp: () => '127.0.0.1'
  };

  const handled = await handleArchRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(res.getStatus(), 200);
  assert.equal(res.getBody(), '# Slot Arch');
});

test('handleArchRoutes - pre-auth phase: slot route target node not found', async () => {
  const req = { method: 'GET' };
  const res = createMockRes();
  const ctx = {
    phase: 'pre-auth',
    prePathname: '/s/missing/arch/test.md',
    config: { nodeId: 'node1' },
    parseSlotRoute() {
      return { slotStr: 'missing', restPath: '/arch/test.md' };
    },
    syncNodeSlots() {
      return { slotToNode: {} };
    }
  };

  const handled = await handleArchRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(res.getStatus(), 404);
  assert.equal(res.getBody(), 'Not Found');
});

test('handleArchRoutes - auth phase: audit log GET endpoint', async () => {
  const req = { method: 'GET' };
  const res = createMockRes();
  let sentJsonCalled = false;
  const ctx = {
    phase: 'auth',
    pathname: '/api/admin/arch-link/audit',
    archLinkManager: {
      getActiveCount: () => 2,
      getAuditLog: () => [{ action: 'create' }]
    },
    sendJson(resObj, status, payload) {
      sentJsonCalled = true;
      resObj.writeHead(status, { 'Content-Type': 'application/json' });
      resObj.end(JSON.stringify(payload));
    }
  };

  const handled = await handleArchRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(sentJsonCalled, true);
  assert.equal(res.getStatus(), 200);
  const data = JSON.parse(res.getBody());
  assert.equal(data.ok, true);
  assert.equal(data.activeCount, 2);
});

test('handleArchRoutes - auth phase: create arch-link POST endpoint with auth check failure', async () => {
  const req = { method: 'POST' };
  const res = createMockRes();
  let sentJsonCalled = false;
  const ctx = {
    phase: 'auth',
    pathname: '/api/admin/arch-link',
    clientIp: '127.0.0.1',
    readJsonBody: async () => ({ swarmPassword: 'wrong' }),
    verifyArchLinkSwarmPassword: () => ({ ok: false, status: 401, code: 'INVALID_PASSWORD', error: 'Bad password', remainingAttempts: 3 }),
    archLinkManager: {
      getAuditLog: () => []
    },
    sendJson(resObj, status, payload) {
      sentJsonCalled = true;
      resObj.writeHead(status, { 'Content-Type': 'application/json' });
      resObj.end(JSON.stringify(payload));
    }
  };

  const handled = await handleArchRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(sentJsonCalled, true);
  assert.equal(res.getStatus(), 401);
  const data = JSON.parse(res.getBody());
  assert.equal(data.ok, false);
  assert.equal(data.code, 'INVALID_PASSWORD');
});

test('handleArchRoutes - auth phase: create arch-link POST endpoint success', async () => {
  const req = { method: 'POST', headers: {} };
  const res = createMockRes();
  let sentJsonCalled = false;
  const ctx = {
    phase: 'auth',
    pathname: '/api/admin/arch-link',
    clientIp: '127.0.0.1',
    readJsonBody: async () => ({ swarmPassword: 'correct' }),
    verifyArchLinkSwarmPassword: () => ({ ok: true }),
    createOnlineOrLocalArchLink: async () => ({ ok: true, url: 'http://localhost/arch/xyz.md' }),
    sendJson(resObj, status, payload) {
      sentJsonCalled = true;
      resObj.writeHead(status, { 'Content-Type': 'application/json' });
      resObj.end(JSON.stringify(payload));
    }
  };

  const handled = await handleArchRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(sentJsonCalled, true);
  assert.equal(res.getStatus(), 200);
  const data = JSON.parse(res.getBody());
  assert.equal(data.ok, true);
  assert.equal(data.url, 'http://localhost/arch/xyz.md');
});

test('handleArchRoutes - auth phase: delete arch-link DELETE endpoint', async () => {
  const req = { method: 'DELETE' };
  const res = createMockRes();
  let sentJsonCalled = false;
  const ctx = {
    phase: 'auth',
    pathname: '/api/admin/arch-link',
    archLinkManager: {
      revokeAll: () => ({ revokedCount: 5 }),
      getAuditLog: () => []
    },
    config: { nodeId: 'node1' },
    getActiveSwarmId: () => 'swarm-1',
    resolveSwarmHostNodeId: () => 'node1',
    getLinkedNodes: async () => [],
    sendJson(resObj, status, payload) {
      sentJsonCalled = true;
      resObj.writeHead(status, { 'Content-Type': 'application/json' });
      resObj.end(JSON.stringify(payload));
    }
  };

  const handled = await handleArchRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(sentJsonCalled, true);
  assert.equal(res.getStatus(), 200);
  const data = JSON.parse(res.getBody());
  assert.equal(data.ok, true);
  assert.equal(data.revokedCount, 5);
});

test('handleArchRoutes - peer phase: publish arch link POST endpoint', async () => {
  const req = { method: 'POST', headers: {} };
  const res = createMockRes();
  let sentJsonCalled = false;
  const ctx = {
    phase: 'peer',
    pathname: '/api/swarm/arch-link/publish',
    tunnel: { getActivePublicUrl: () => 'http://pub.url' },
    config: { publicUrl: '', nodeId: 'node1', nodeName: 'Node 1' },
    readJsonBody: async () => ({ markdown: '# Test Arch' }),
    resolvePublicArchBaseUrl: () => ({ baseUrl: 'http://pub.url', isLocalOnly: false, source: 'tunnel' }),
    archLinkManager: {
      createLink: () => ({ url: 'http://pub.url/arch/abc.md', path: '/arch/abc.md', expiresAt: Date.now() + 1000, maxReads: 10 })
    },
    sendJson(resObj, status, payload) {
      sentJsonCalled = true;
      resObj.writeHead(status, { 'Content-Type': 'application/json' });
      resObj.end(JSON.stringify(payload));
    }
  };

  const handled = await handleArchRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(sentJsonCalled, true);
  assert.equal(res.getStatus(), 200);
  const data = JSON.parse(res.getBody());
  assert.equal(data.ok, true);
  assert.equal(data.hostedOnNodeId, 'node1');
});

test('handleArchRoutes - peer phase: markdown validation failure on publish', async () => {
  const req = { method: 'POST', headers: {} };
  const res = createMockRes();
  let sentJsonCalled = false;
  const ctx = {
    phase: 'peer',
    pathname: '/api/swarm/arch-link/publish',
    readJsonBody: async () => ({ markdown: '' }),
    sendJson(resObj, status, payload) {
      sentJsonCalled = true;
      resObj.writeHead(status, { 'Content-Type': 'application/json' });
      resObj.end(JSON.stringify(payload));
    }
  };

  const handled = await handleArchRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(sentJsonCalled, true);
  assert.equal(res.getStatus(), 400);
  const data = JSON.parse(res.getBody());
  assert.equal(data.ok, false);
});

test('handleArchRoutes - peer phase: revoke DELETE endpoint', async () => {
  const req = { method: 'DELETE' };
  const res = createMockRes();
  let sentJsonCalled = false;
  const ctx = {
    phase: 'peer',
    pathname: '/api/swarm/arch-link/revoke',
    archLinkManager: {
      revokeAll: () => ({ revokedCount: 2 })
    },
    config: { nodeId: 'node1' },
    sendJson(resObj, status, payload) {
      sentJsonCalled = true;
      resObj.writeHead(status, { 'Content-Type': 'application/json' });
      resObj.end(JSON.stringify(payload));
    }
  };

  const handled = await handleArchRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(sentJsonCalled, true);
  assert.equal(res.getStatus(), 200);
  const data = JSON.parse(res.getBody());
  assert.equal(data.ok, true);
  assert.equal(data.revokedCount, 2);
});

test('handleArchRoutes - edge case: null or invalid ctx/req/res arguments', async () => {
  const handled1 = await handleArchRoutes(null, null, null);
  assert.equal(handled1, false);
  const handled2 = await handleArchRoutes({}, {}, null);
  assert.equal(handled2, false);
});

test('handleArchRoutes - auth phase: POST /api/admin/arch-link with non-string swarmPassword and readJsonBody rejection fallback', async () => {
  const req = { method: 'POST', headers: {} };
  const res = createMockRes();
  let sentJsonCalled = false;
  let verifiedPassword = null;
  const ctx = {
    phase: 'auth',
    pathname: '/api/admin/arch-link',
    clientIp: '127.0.0.1',
    readJsonBody: async () => { throw new Error('Invalid JSON'); },
    verifyArchLinkSwarmPassword: (params) => {
      verifiedPassword = params.swarmPassword;
      return { ok: false, status: 401, code: 'INVALID_PASSWORD', error: 'Missing password', remainingAttempts: 2 };
    },
    archLinkManager: {
      getAuditLog: () => [{ action: 'failed_auth' }]
    },
    sendJson(resObj, status, payload) {
      sentJsonCalled = true;
      resObj.writeHead(status, { 'Content-Type': 'application/json' });
      resObj.end(JSON.stringify(payload));
    }
  };

  const handled = await handleArchRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(sentJsonCalled, true);
  assert.equal(res.getStatus(), 401);
  assert.equal(verifiedPassword, undefined);
  const data = JSON.parse(res.getBody());
  assert.equal(data.ok, false);
  assert.equal(data.code, 'INVALID_PASSWORD');
});

test('handleArchRoutes - auth phase: POST /api/admin/arch-link with non-string swarmPassword type (number/object/null)', async () => {
  for (const badPassword of [12345, { secret: 'bad' }, null, [1, 2], true]) {
    const req = { method: 'POST', headers: {} };
    const res = createMockRes();
    let lastChecked = null;
    const ctx = {
      phase: 'auth',
      pathname: '/api/admin/arch-link',
      clientIp: '10.0.0.1',
      readJsonBody: async () => ({ swarmPassword: badPassword }),
      verifyArchLinkSwarmPassword: (params) => {
        lastChecked = params.swarmPassword;
        return { ok: false, status: 401, code: 'INVALID_PASSWORD', error: 'Invalid password type' };
      },
      archLinkManager: {
        getAuditLog: () => []
      },
      sendJson(resObj, status, payload) {
        resObj.writeHead(status, { 'Content-Type': 'application/json' });
        resObj.end(JSON.stringify(payload));
      }
    };

    const handled = await handleArchRoutes(req, res, ctx);
    assert.equal(handled, true);
    assert.equal(res.getStatus(), 401);
    assert.equal(lastChecked, badPassword);
  }
});
