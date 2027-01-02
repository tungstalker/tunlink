import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePeerAiMemoryRoutes } from '../../src/routes/peer-ai-memory-routes.mjs';

test('peer-ai-memory-routes: handles profile session requests', async () => {
  const mockRes = { statusCode: 200, body: null };
  const mockCtx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/memory/profiles/session',
    url: new URL('http://localhost/api/peer-ai/memory/profiles/session?profile=default'),
    profileSessions: {
      extractClientIdFromRequest: () => 'test-client',
      getClientSession: () => ({ activeProfile: 'default', expiresAt: 9999999999 }),
      extractTokenFromRequest: () => 'valid-token',
      validateSession: () => true
    },
    centralMemoryProfiles: {
      getProfile: () => ({ password_hash: 'hash' })
    },
    sendJson: (res, code, data) => { res.statusCode = code; res.body = data; }
  };

  const req = { method: 'GET', headers: {} };
  const handled = await handlePeerAiMemoryRoutes(req, mockRes, mockCtx);
  assert.strictEqual(handled, true);
  assert.strictEqual(mockRes.body.ok, true);
  assert.strictEqual(mockRes.body.profile, 'default');
});

test('peer-ai-memory-routes: rejects invalid phase', async () => {
  const mockCtx = { phase: 'wrong-phase' };
  const handled = await handlePeerAiMemoryRoutes({}, {}, mockCtx);
  assert.strictEqual(handled, false);
});

test('peer-ai-memory-routes: handles config GET', async () => {
  const mockRes = { statusCode: 200, body: null };
  const mockCtx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/memory/config',
    url: new URL('http://localhost/api/peer-ai/memory/config'),
    buildMcpMemoryConfigPayload: async () => ({ ok: true, config: {} }),
    sendJson: (res, code, data) => { res.statusCode = code; res.body = data; }
  };

  const req = { method: 'GET' };
  const handled = await handlePeerAiMemoryRoutes(req, mockRes, mockCtx);
  assert.strictEqual(handled, true);
  assert.strictEqual(mockRes.body.ok, true);
});

test('peer-ai-memory-routes: handles missing service gracefully', async () => {
  const mockRes = { statusCode: 200, body: null };
  const mockCtx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/memory/entries',
    url: new URL('http://localhost/api/peer-ai/memory/entries?profile=missing'),
    enforceProfileAuth: () => true,
    centralMemoryProfiles: {
      getServiceForProfile: () => { throw new Error('SERVICE_OFFLINE'); }
    },
    sendJson: (res, code, data) => { res.statusCode = code; res.body = data; }
  };

  const req = { method: 'GET' };
  const handled = await handlePeerAiMemoryRoutes(req, mockRes, mockCtx);
  assert.strictEqual(handled, true);
  assert.strictEqual(mockRes.statusCode, 400);
  assert.strictEqual(mockRes.body.ok, false);
  assert.strictEqual(mockRes.body.code, 'MEMORY_ERROR');
});

test('peer-ai-memory-routes: handles config POST with validation', async () => {
  const mockRes = { statusCode: 200, body: null };
  const mockCtx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/memory/config',
    readJsonBody: async () => ({ memoryAutoInject: true, memoryInjectMaxTokens: 1500 }),
    saveConfig: (cfg) => { mockCtx.savedConfig = cfg; },
    sendJson: (res, code, data) => { res.statusCode = code; res.body = data; }
  };

  const req = { method: 'POST' };
  const handled = await handlePeerAiMemoryRoutes(req, mockRes, mockCtx);
  assert.strictEqual(handled, true);
  assert.strictEqual(mockRes.body.ok, true);
  assert.strictEqual(mockRes.body.memoryInjectMaxTokens, 1500);
  assert.strictEqual(mockCtx.savedConfig.memoryInjectMaxTokens, 1500);
});

test('peer-ai-memory-routes: enforces profile auth for DELETE', async () => {
  const mockRes = { statusCode: 200, body: null };
  const mockCtx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/memory/profiles/test-profile',
    enforceProfileAuth: () => false,
    sendJson: (res, code, data) => { res.statusCode = code; res.body = data; }
  };

  const req = { method: 'DELETE' };
  const handled = await handlePeerAiMemoryRoutes(req, mockRes, mockCtx);
  assert.strictEqual(handled, true);
});
