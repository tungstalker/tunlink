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
