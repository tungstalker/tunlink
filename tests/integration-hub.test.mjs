/**
 * TunLink Connect & Integration Hub — integration tests (node:test).
 *
 * Runs the real hub router on an ephemeral HTTP port with a fake AI generator
 * and a real local sink for outbound tools. No GPU, no external network.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createIntegrationHub } from '../hub/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

let dataDir;
let hub;
let server;
let baseUrl;
let sinkServer;
let sinkUrl;
let sinkPort;
const sinkRequests = [];

function listen(serverInstance) {
  return new Promise((resolve) => {
    serverInstance.listen(0, '127.0.0.1', () => resolve(serverInstance.address().port));
  });
}

function closeServer(serverInstance) {
  return new Promise((resolve) => {
    try {
      serverInstance.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

async function jsonRequest(pathname, { method = 'GET', key = '', body = null, headers = {} } = {}) {
  const hdrs = { ...headers };
  if (key) hdrs.Authorization = `Bearer ${key}`;
  if (body !== null) hdrs['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: hdrs,
    body: body !== null ? JSON.stringify(body) : undefined
  });
  let data = null;
  try {
    data = await res.json();
  } catch {}
  return { status: res.status, data, headers: res.headers };
}

async function adminRequest(pathname, { method = 'GET', body = null } = {}) {
  return jsonRequest(`/api/hub${pathname}`, { method, body });
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-hub-test-'));

  // Outbound sink: behaves like a customer REST endpoint.
  sinkServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    sinkRequests.push({ url: req.url, method: req.method, raw });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, received: true }));
  });
  sinkPort = await listen(sinkServer);
  sinkUrl = `http://127.0.0.1:${sinkPort}/events`;

  let counter = 0;
  hub = createIntegrationHub({
    dataDir,
    publicDir: PUBLIC_DIR,
    version: '9.9.9-test',
    hubName: 'test-node',
    isAdmin: () => true,
    listModels: async () => [
      { id: 'qwen2.5-coder:14b', owned_by: 'tun-ubun-3080' },
      { id: 'qwen4:35b-a3b', owned_by: 'tun-ubun-3080' },
      { id: 'node/1/qwen2.5-coder:14b', owned_by: 'tun-ubun-3080' }
    ],
    generate: async ({ messages = [], onDelta = null, signal = null } = {}) => {
      counter += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(signal?.aborted, false, 'gateway must not abort while the client is still reading');
      const prompt = String(messages[messages.length - 1]?.content || '');
      const reply = `[fake-ai ${counter}] ${prompt.slice(0, 80)}`;
      if (onDelta) {
        onDelta({ content: '[fake-ai] ' });
        onDelta({ content: prompt.slice(0, 20) });
      }
      return {
        reply,
        model: 'fake-model',
        servedBy: 'test-node',
        nodeId: 'node-test'
      };
    }
  });

  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${sinkPort}`);
    try {
      const handled = await hub.handleHttp({
        req,
        res,
        url,
        pathname: url.pathname,
        clientIp: '127.0.0.1'
      });
      if (!handled) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'not found' }));
      }
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    }
  });
  const port = await listen(server);
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  hub?.flush?.();
  await closeServer(server);
  await closeServer(sinkServer);
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {}
});

test('GET /hub trả 200 và tải đầy đủ studio + CSS', async () => {
  const page = await fetch(`${baseUrl}/hub`);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /TunLink Connect/);
  assert.match(html, /Integration Hub/);

  const css = await fetch(`${baseUrl}/hub.css`);
  const cssText = await css.text();
  assert.equal(css.status, 200);
  assert.match(cssText, /TunLink Connect/);

  const js = await fetch(`${baseUrl}/hub.js`);
  const jsText = await js.text();
  assert.equal(js.status, 200);
  assert.match(jsText, /openCreateKey/);
});

test('tạo API key, /v1/models với key hợp lệ trả danh sách model', async () => {
  const created = await adminRequest('/keys', {
    method: 'POST',
    body: { name: 'Cursor test', app: 'Cursor', tier: 'standard', allowedModels: '*' }
  });
  assert.equal(created.status, 200);
  assert.ok(created.data.secret.startsWith('sk-hub-'));
  assert.equal(created.data.key.name, 'Cursor test');
  const secret = created.data.secret;

  const models = await jsonRequest('/v1/models', { key: secret });
  assert.equal(models.status, 200);
  assert.equal(models.data.object, 'list');
  const ids = models.data.data.map((m) => m.id);
  assert.ok(ids.includes('swarm/auto'));
  assert.ok(ids.includes('qwen2.5-coder:14b'));
  assert.ok(ids.includes('node/1/qwen2.5-coder:14b') || ids.some((id) => id.startsWith('node/')));
});

test('key sai hoặc bị thu hồi trả 401', async () => {
  const bad = await jsonRequest('/v1/models', { key: 'sk-hub-not-a-real-key' });
  assert.equal(bad.status, 401);
  assert.equal(bad.data.error.code, 'INVALID_API_KEY');

  const created = await adminRequest('/keys', {
    method: 'POST',
    body: { name: 'Revoked key', app: 'Custom App', tier: 'standard' }
  });
  const secret = created.data.secret;
  const id = created.data.key.id;

  const beforeRevoke = await jsonRequest('/v1/models', { key: secret });
  assert.equal(beforeRevoke.status, 200);

  const revoked = await adminRequest(`/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
  assert.equal(revoked.status, 200);
  assert.ok(revoked.data.key.revokedAt);

  const afterRevoke = await jsonRequest('/v1/models', { key: secret });
  assert.equal(afterRevoke.status, 401);
  assert.equal(afterRevoke.data.error.code, 'API_KEY_REVOKED');
});

test('POST /v1/chat/completions trả đúng chuẩn OpenAI và chặn model ngoài allow-list', async () => {
  const created = await adminRequest('/keys', {
    method: 'POST',
    body: { name: 'Chat key', app: 'n8n', tier: 'standard', allowedModels: 'swarm/*' }
  });
  const secret = created.data.secret;

  const chat = await jsonRequest('/v1/chat/completions', {
    method: 'POST',
    key: secret,
    body: { model: 'swarm/auto', messages: [{ role: 'user', content: 'Xin chào TunLink' }] }
  });
  assert.equal(chat.status, 200);
  assert.equal(chat.data.object, 'chat.completion');
  assert.equal(chat.data.choices[0].message.role, 'assistant');
  assert.match(chat.data.choices[0].message.content, /fake-ai/);
  assert.ok(chat.data.usage.total_tokens > 0);
  assert.equal(chat.headers.get('x-tunlink-hub'), '1');

  const blocked = await jsonRequest('/v1/chat/completions', {
    method: 'POST',
    key: secret,
    body: { model: 'qwen2.5-coder:14b', messages: [{ role: 'user', content: 'hi' }] }
  });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.error.code, 'MODEL_NOT_ALLOWED');
});

test('streaming SSE trả chunk và [DONE]', async () => {
  const created = await adminRequest('/keys', {
    method: 'POST',
    body: { name: 'Stream key', app: 'VS Code / Continue', tier: 'standard' }
  });
  const secret = created.data.secret;

  const res = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'swarm/auto',
      stream: true,
      messages: [{ role: 'user', content: 'stream test' }]
    })
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
  const text = await res.text();
  assert.match(text, /data: \{/);
  assert.match(text, /chat\.completion\.chunk/);
  assert.match(text, /data: \[DONE\]/);
  assert.match(text, /"content"/);
});

test('rate limit theo key trả 429', async () => {
  const created = await adminRequest('/keys', {
    method: 'POST',
    body: { name: 'Rate key', app: 'Custom App', tier: 'free', rpmLimit: 2, dailyRequestLimit: 100 }
  });
  const secret = created.data.secret;
  assert.equal((await jsonRequest('/v1/models', { key: secret })).status, 200);
  assert.equal((await jsonRequest('/v1/models', { key: secret })).status, 200);
  const third = await jsonRequest('/v1/models', { key: secret });
  assert.equal(third.status, 429);
  assert.equal(third.data.error.code, 'RATE_LIMITED');
});

test('webhook end-to-end: sự kiện ngoài → AI → outbound action', async () => {
  const tool = await adminRequest('/tools', {
    method: 'POST',
    body: {
      name: 'Sink REST',
      type: 'rest',
      config: {
        url: sinkUrl,
        method: 'POST',
        bodyTemplate: '{"event":"{{event}}","text":{{text}},"data":{{payload}}}'
      }
    }
  });
  assert.equal(tool.status, 200);
  const toolId = tool.data.tool.id;

  const conn = await adminRequest('/connectors', {
    method: 'POST',
    body: {
      name: 'Booking webhook',
      type: 'generic',
      secret: 'whsec_test_123',
      model: 'swarm/auto',
      promptTemplate: 'Sự kiện {{event}} từ {{connector.name}}: {{text}} | {{payload}}',
      targetToolIds: [toolId]
    }
  });
  assert.equal(conn.status, 200);
  const connectorId = conn.data.connector.id;
  assert.ok(conn.data.webhookUrl.includes(`/hub/webhook/${connectorId}`));

  const wrong = await fetch(`${baseUrl}/hub/webhook/${connectorId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-hub-secret': 'wrong' },
    body: JSON.stringify({ event: 'new_booking', text: 'Khách đặt 2 đêm' })
  });
  assert.equal(wrong.status, 401);

  sinkRequests.length = 0;
  const res = await fetch(`${baseUrl}/hub/webhook/${connectorId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-hub-secret': 'whsec_test_123' },
    body: JSON.stringify({
      event: 'new_booking',
      text: 'Khách Nguyễn Văn A đặt phòng Deluxe 2 đêm',
      payload: { name: 'Nguyễn Văn A', room: 'Deluxe', nights: 2 }
    })
  });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.ok, true);
  assert.equal(out.connectorId, connectorId);
  assert.equal(out.event, 'new_booking');
  assert.match(out.reply, /fake-ai/);
  assert.equal(out.deliveries.length, 1);
  assert.equal(out.deliveries[0].ok, true);

  const evts = await adminRequest(`/connectors/${connectorId}/events`);
  assert.equal(evts.status, 200);
  assert.equal(evts.data.events.length, 1);
  assert.equal(evts.data.events[0].event, 'new_booking');

  assert.equal(sinkRequests.length, 1, 'outbound tool phải nhận đúng 1 request');
  const sent = JSON.parse(sinkRequests[0].raw);
  assert.equal(sent.event, 'new_booking');
  assert.equal(sent.data.payload.name, 'Nguyễn Văn A');
  assert.match(sent.text, /fake-ai/);
});

test('connector đang tắt trả 403 và test connector trả các bước', async () => {
  const tools = await adminRequest('/state');
  const toolId = tools.data.tools[0].id;

  const conn = await adminRequest('/connectors', {
    method: 'POST',
    body: { name: 'Toggle me', type: 'custom', secret: 's3cret', targetToolIds: [toolId] }
  });
  const id = conn.data.connector.id;

  const testOut = await adminRequest(`/connectors/${id}/test`, { method: 'POST' });
  assert.equal(testOut.status, 200);
  assert.ok(Array.isArray(testOut.data.steps));
  assert.ok(testOut.data.steps.some((s) => s.name.includes('Sink REST')));

  const off = await adminRequest(`/connectors/${id}`, { method: 'PATCH', body: { enabled: false } });
  assert.equal(off.status, 200);

  const res = await fetch(`${baseUrl}/hub/webhook/${id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-hub-secret': 's3cret' },
    body: JSON.stringify({ text: 'hello' })
  });
  assert.equal(res.status, 403);

  const events = await adminRequest(`/connectors/${id}/events`);
  assert.equal(events.status, 200);
  assert.ok(Array.isArray(events.data.events));
});
