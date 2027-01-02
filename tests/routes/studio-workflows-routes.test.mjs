import test from 'node:test';
import assert from 'node:assert/strict';
import { handleStudioWorkflowsRoutes } from '../../src/routes/studio-workflows-routes.mjs';

test('handleStudioWorkflowsRoutes handles missing phase or incorrect prefix', async () => {
  const req = { method: 'GET', url: new URL('http://localhost/api/other') };
  let sent = false;
  const res = {
    writeHead: () => {},
    end: () => {},
    headersSent: false
  };
  const ctx = { pathname: '/api/other', sendJson: () => { sent = true; } };
  const handled = await handleStudioWorkflowsRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
  assert.strictEqual(sent, false);
});

test('handleStudioWorkflowsRoutes returns 503 when unifiedWebAiBridge is missing', async () => {
  const req = { method: 'GET', url: new URL('http://localhost/api/studio/web-ai/status') };
  let statusCode = null;
  let jsonBody = null;
  const res = {};
  const ctx = {
    pathname: '/api/studio/web-ai/status',
    url: new URL('http://localhost/api/studio/web-ai/status'),
    unifiedWebAiBridge: null,
    sendJson: (r, status, data) => {
      statusCode = status;
      jsonBody = data;
    }
  };
  const handled = await handleStudioWorkflowsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 503);
  assert.strictEqual(jsonBody.ok, false);
});

test('handleStudioWorkflowsRoutes returns templates for valid productId', async () => {
  const req = { method: 'GET', url: new URL('http://localhost/api/studio/workflows/templates?productId=video') };
  let jsonBody = null;
  const res = {};
  const ctx = {
    pathname: '/api/studio/workflows/templates',
    url: new URL('http://localhost/api/studio/workflows/templates?productId=video'),
    studioWorkflows: {
      listTemplates: (id) => [`template-${id}`],
      listSavedAutomations: () => []
    },
    sendJson: (r, status, data) => { jsonBody = data; }
  };
  const handled = await handleStudioWorkflowsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.deepEqual(jsonBody.templates, ['template-video']);
});

test('handleStudioWorkflowsRoutes returns 400 on workflow plan failure', async () => {
  const req = { method: 'POST', url: new URL('http://localhost/api/studio/workflows/plan') };
  let statusCode = null;
  const res = {};
  const ctx = {
    pathname: '/api/studio/workflows/plan',
    readJsonBody: async () => ({ productId: 'video' }),
    studioStorage: { getRouting: () => ({}) },
    planWorkflowFromPrompt: async () => { throw new Error('Plan failed'); },
    sendJson: (r, status, data) => { statusCode = status; }
  };
  const handled = await handleStudioWorkflowsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 400);
});
