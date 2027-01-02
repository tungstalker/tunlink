import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTarEntriesSafe, isForbiddenTransferTarget, handlePeerAiProjectsRoutes } from '../../src/routes/peer-ai-projects-routes.mjs';

test('validateTarEntriesSafe accepts safe paths and rejects dangerous entries', () => {
  const safe = validateTarEntriesSafe(['project/src/index.js', 'package.json']);
  assert.strictEqual(safe.ok, true);

  const absPath = validateTarEntriesSafe(['/etc/passwd']);
  assert.strictEqual(absPath.ok, false);
  assert.strictEqual(absPath.reason, 'absolute path');

  const traversal = validateTarEntriesSafe(['../secret.txt']);
  assert.strictEqual(traversal.ok, false);

  const controlChar = validateTarEntriesSafe(['file\0name.js']);
  assert.strictEqual(controlChar.ok, false);
});

test('isForbiddenTransferTarget blocks sensitive system roots and data dirs', () => {
  assert.strictEqual(isForbiddenTransferTarget('/etc'), true);
  assert.strictEqual(isForbiddenTransferTarget('/usr/bin'), true);
  assert.strictEqual(isForbiddenTransferTarget('/home/user/.ssh'), true);
  assert.strictEqual(isForbiddenTransferTarget('/safe/project/path', { dataDir: '/safe/project' }), true);
  assert.strictEqual(isForbiddenTransferTarget('/safe/other/path', { dataDir: '/safe/project' }), false);
});

test('handlePeerAiProjectsRoutes handles non-peer-ai routes or wrong phase gracefully', async () => {
  const req = { method: 'GET', url: new URL('http://localhost/other') };
  let sent = false;
  const res = {};
  const ctx = { phase: 'peer-control', pathname: '/api/other', sendJson: () => { sent = true; } };
  const handled = await handlePeerAiProjectsRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
  assert.strictEqual(sent, false);
});

test('validateTarEntriesSafe rejects non-array entries', () => {
  const result = validateTarEntriesSafe(null);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.reason, 'invalid entries list');
});

test('handlePeerAiProjectsRoutes returns false for a mismatched phase', async () => {
  const req = { method: 'GET', url: new URL('http://localhost/api/peer-ai/projects/context?projectId=p1') };
  const res = {};
  const ctx = {
    phase: 'other-phase',
    pathname: '/api/peer-ai/projects/context',
    sendJson: () => { throw new Error('sendJson should not be called'); }
  };
  const handled = await handlePeerAiProjectsRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
});

test('handlePeerAiProjectsRoutes serves project context for a valid projectId', async () => {
  const req = { method: 'GET', url: new URL('http://localhost/api/peer-ai/projects/context?projectId=p1') };
  const res = {};
  let status = null;
  let payload = null;
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/projects/context',
    url: req.url,
    config: { nodeId: 'node-1' },
    projectContextManager: {
      getContext: (id, opts) => ({ id, opts })
    },
    sendJson: (_res, code, body) => {
      status = code;
      payload = body;
    }
  };
  const handled = await handlePeerAiProjectsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(status, 200);
  assert.deepStrictEqual(payload, {
    ok: true,
    context: { id: 'p1', opts: { hostNodeId: 'node-1', autoScan: true } }
  });
});

test('handlePeerAiProjectsRoutes rejects a missing projectId', async () => {
  const req = { method: 'GET', url: new URL('http://localhost/api/peer-ai/projects/context') };
  const res = {};
  let status = null;
  let payload = null;
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/projects/context',
    url: req.url,
    config: { nodeId: 'node-1' },
    projectContextManager: { getContext: () => ({}) },
    sendJson: (_res, code, body) => {
      status = code;
      payload = body;
    }
  };
  const handled = await handlePeerAiProjectsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(status, 400);
  assert.strictEqual(payload.ok, false);
  assert.strictEqual(payload.error, 'Missing projectId');
});

test('handlePeerAiProjectsRoutes rejects project save requests without required fields', async () => {
  const req = { method: 'POST', url: new URL('http://localhost/api/peer-ai/projects/save') };
  const res = {};
  let status = null;
  let payload = null;
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/projects/save',
    readJsonBody: async () => ({}),
    config: { projects: [] },
    saveConfig: () => {},
    sendJson: (_res, code, body) => {
      status = code;
      payload = body;
    }
  };
  const handled = await handlePeerAiProjectsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(status, 400);
  assert.strictEqual(payload.ok, false);
  assert.strictEqual(payload.code, 'PROJECT_FOLDER_REQUIRED');
});
