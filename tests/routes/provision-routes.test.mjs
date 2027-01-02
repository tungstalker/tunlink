import test from 'node:test';
import assert from 'node:assert/strict';
import { handleProvisionRoutes } from '../../src/routes/provision-routes.mjs';

test('handleProvisionRoutes - GET /api/provision/approvals returns empty list when no hook', async () => {
  const req = { method: 'GET' };
  const res = {};
  let sentStatus, sentBody;
  const ctx = {
    pathname: '/api/provision/approvals',
    sendJson: (r, status, body) => { sentStatus = status; sentBody = body; }
  };

  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentStatus, 200);
  assert.deepEqual(sentBody, { ok: true, items: [] });
});

test('handleProvisionRoutes - POST /api/provision/model blocks raw shell', async () => {
  const req = { method: 'POST' };
  const res = {};
  let sentStatus, sentBody;
  const ctx = {
    pathname: '/api/provision/model',
    readJsonBody: async () => ({ shell: 'rm -rf /' }),
    sendJson: (r, status, body) => { sentStatus = status; sentBody = body; }
  };

  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentStatus, 400);
  assert.strictEqual(sentBody.code, 'RAW_SHELL_FORBIDDEN');
});

test('handleProvisionRoutes - returns false for non-provision path', async () => {
  const req = { method: 'GET' };
  const res = {};
  const ctx = { pathname: '/api/other' };
  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
});

test('handleProvisionRoutes - phase guard returns false outside auth phase', async () => {
  const req = { method: 'GET' };
  const res = {};
  const ctx = { phase: 'boot', pathname: '/api/provision/approvals' };
  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
});

test('handleProvisionRoutes - GET approvals uses hook and status filter', async () => {
  const req = { method: 'GET' };
  const res = {};
  let sentStatus, sentBody;
  const hook = {
    listApprovals: ({ status }) => [{ id: 'a1', status }]
  };
  const ctx = {
    pathname: '/api/provision/approvals',
    provisionHook: hook,
    url: { searchParams: new URLSearchParams('status=pending') },
    sendJson: (r, status, body) => { sentStatus = status; sentBody = body; }
  };

  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentStatus, 200);
  assert.deepEqual(sentBody, { ok: true, items: [{ id: 'a1', status: 'pending' }] });
});

test('handleProvisionRoutes - POST approve uses hook and dryRun flag', async () => {
  const req = { method: 'POST' };
  const res = {};
  let sentStatus, sentBody;
  const hook = {
    approveCard: async (id, opts) => ({ ok: true, id, dryRun: opts.dryRun })
  };
  const ctx = {
    pathname: '/api/provision/approvals/card-1/approve',
    provisionHook: hook,
    readJsonBody: async () => ({ dryRun: true }),
    sendJson: (r, status, body) => { sentStatus = status; sentBody = body; }
  };

  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentStatus, 200);
  assert.deepEqual(sentBody, { ok: true, id: 'card-1', dryRun: true });
});

test('handleProvisionRoutes - POST approve returns 503 without hook', async () => {
  const req = { method: 'POST' };
  const res = {};
  let sentStatus, sentBody;
  const ctx = {
    pathname: '/api/provision/approvals/card-1/approve',
    readJsonBody: async () => ({}),
    sendJson: (r, status, body) => { sentStatus = status; sentBody = body; }
  };

  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentStatus, 503);
  assert.deepEqual(sentBody, { ok: false, error: 'Provision hook unavailable' });
});

test('handleProvisionRoutes - POST reject forwards session and reason', async () => {
  const req = { method: 'POST' };
  const res = {};
  let sentStatus, sentBody;
  const hook = {
    rejectCard: (id, opts) => ({ ok: false, statusCode: 409, error: 'rejected', id, sessionId: opts.sessionId, reason: opts.reason })
  };
  const ctx = {
    pathname: '/api/provision/approvals/card-2/reject',
    provisionHook: hook,
    readJsonBody: async () => ({ sessionId: 'session-1', reason: 'not needed' }),
    sendJson: (r, status, body) => { sentStatus = status; sentBody = body; }
  };

  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentStatus, 409);
  assert.deepEqual(sentBody, {
    ok: false,
    statusCode: 409,
    error: 'rejected',
    id: 'card-2',
    sessionId: 'session-1',
    reason: 'not needed'
  });
});

test('handleProvisionRoutes - POST ensure uses hook and normalizes body', async () => {
  const req = { method: 'POST' };
  const res = {};
  let sentStatus, sentBody;
  const hook = {
    ensureCapability: async (input) => ({ capability: input.capability, installed: true, roster: input.roster })
  };
  const ctx = {
    pathname: '/api/provision/ensure',
    provisionHook: hook,
    readJsonBody: async () => ({
      capability: 'vision',
      roster: ['worker-a'],
      swarmFactSheets: [{ id: 'sheet-1' }],
      sessionId: 'session-2',
      dryRun: true
    }),
    sendJson: (r, status, body) => { sentStatus = status; sentBody = body; }
  };

  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentStatus, 200);
  assert.deepEqual(sentBody, {
    ok: true,
    capability: 'vision',
    installed: true,
    roster: ['worker-a']
  });
});

test('handleProvisionRoutes - POST ensure returns 503 without hook', async () => {
  const req = { method: 'POST' };
  const res = {};
  let sentStatus, sentBody;
  const ctx = {
    pathname: '/api/provision/ensure',
    readJsonBody: async () => ({}),
    sendJson: (r, status, body) => { sentStatus = status; sentBody = body; }
  };

  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentStatus, 503);
  assert.deepEqual(sentBody, { ok: false, error: 'Provision hook unavailable' });
});

test('handleProvisionRoutes - POST model pulls through safe executor', async () => {
  const req = { method: 'POST' };
  const res = {};
  let sentStatus, sentBody;
  let pullArgs;
  const ctx = {
    pathname: '/api/provision/model',
    readJsonBody: async () => ({ engine: 'ollama', model_id: 'llama3', target_slot_id: 'gpu1' }),
    executeSafeModelPull: async (args) => {
      pullArgs = args;
      return { ok: true, model: args.model_id };
    },
    sendJson: (r, status, body) => { sentStatus = status; sentBody = body; }
  };

  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentStatus, 200);
  assert.deepEqual(sentBody, { ok: true, model: 'llama3' });
  assert.deepEqual(pullArgs, {
    engine: 'ollama',
    model_id: 'llama3',
    target_slot_id: 'gpu1',
    ollamaBaseUrl: 'http://127.0.0.1:11435'
  });
});

test('handleProvisionRoutes - POST model returns 503 without executor', async () => {
  const req = { method: 'POST' };
  const res = {};
  let sentStatus, sentBody;
  const ctx = {
    pathname: '/api/provision/model',
    readJsonBody: async () => ({ engine: 'ollama', model_id: 'llama3' }),
    sendJson: (r, status, body) => { sentStatus = status; sentBody = body; }
  };

  const handled = await handleProvisionRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentStatus, 503);
  assert.deepEqual(sentBody, { ok: false, error: 'Model pull executor unavailable' });
});
