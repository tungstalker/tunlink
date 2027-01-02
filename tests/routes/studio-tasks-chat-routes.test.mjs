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

test('studio-tasks-chat-routes handles POST /api/studio/chat/append with valid input', async () => {
  let responseStatus = 0;
  let responseBody = null;
  const req = { method: 'POST', url: new URL('http://localhost/api/studio/chat/append') };
  const res = { writeHead: () => res, end: (d) => { responseBody = JSON.parse(d); } };
  const ctx = {
    pathname: '/api/studio/chat/append',
    phase: 'auth',
    readJsonBody: async () => ({ conversationId: 'c1', userMessage: 'Hello' }),
    sendJson: (r, status, data) => { responseStatus = status; responseBody = data; },
    studioChat: {
      ensureConversation: () => ({ id: 'c1' }),
      appendMessage: (id, msg) => ({ id: 'm1', ...msg }),
      getConversation: (id) => ({ id, messages: [{ id: 'm1', content: 'Hello' }] })
    }
  };
  const handled = await handleStudioTasksChatRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(responseStatus, 200);
  assert.strictEqual(responseBody.ok, true);
  assert.strictEqual(responseBody.userMessage.content, 'Hello');
});

test('studio-tasks-chat-routes handles POST /api/studio/tasks/start validation error', async () => {
  let responseStatus = 0;
  let responseBody = null;
  const req = { method: 'POST', url: new URL('http://localhost/api/studio/tasks/start') };
  const res = { writeHead: () => res, end: (d) => { responseBody = JSON.parse(d); } };
  const ctx = {
    pathname: '/api/studio/tasks/start',
    phase: 'auth',
    readJsonBody: async () => ({}),
    sendJson: (r, status, data) => { responseStatus = status; responseBody = data; }
  };
  globalThis.__tunlinkStudioTasks = { listTasks: () => [] };
  const handled = await handleStudioTasksChatRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(responseStatus, 400);
  assert.strictEqual(responseBody.ok, false);
  delete globalThis.__tunlinkStudioTasks;
});
