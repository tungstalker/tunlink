import test from 'node:test';
import assert from 'node:assert/strict';
import { handleStudioTasksChatRoutes } from '../../src/routes/studio-tasks-chat-routes.mjs';

test('studio-tasks-chat-routes ignores non-matching paths', async () => {
  let responded = false;
  const req = { method: 'GET', url: new URL('http://localhost/api/other') };
  const res = {
    writeHead: () => res,
    end: () => { responded = true; }
  };
  const ctx = { pathname: '/api/other', phase: 'auth' };
  const handled = await handleStudioTasksChatRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
  assert.strictEqual(responded, false);
});

test('studio-tasks-chat-routes handles chat state GET successfully', async () => {
  let responseStatus = 0;
  let responseBody = null;
  const req = { method: 'GET', url: new URL('http://localhost/api/studio/chat/state?projectId=p1&productId=video') };
  const res = {
    writeHead: (code) => { responseStatus = code; return res; },
    end: (data) => { responseBody = JSON.parse(data); }
  };
  const ctx = {
    pathname: '/api/studio/chat/state',
    phase: 'auth',
    url: req.url,
    sendJson: (r, status, data) => {
      responseStatus = status;
      responseBody = data;
    },
    studioChat: {
      listConversations: () => [{ id: 'conv-1', productId: 'video' }],
      getConversation: (id) => ({ id, productId: 'video', messages: [] })
    }
  };
  const handled = await handleStudioTasksChatRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(responseStatus, 200);
  assert.strictEqual(responseBody.ok, true);
  assert.strictEqual(responseBody.projectId, 'p1');
  assert.strictEqual(responseBody.productId, 'video');
});
