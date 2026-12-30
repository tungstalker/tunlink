import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  dispatchModularRoutes,
  CANVIX_HEALTH_PATH,
  CANVIX_CONFIG_PATH
} from '../src/routes/index.mjs';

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

test('canvix health returns unconfigured HTTP 200 without calling fetch or leaking token', async () => {
  const secretToken = 'mock-secret-token-unconfigured-999';
  let fetchCalled = false;
  const res = createMockRes();
  const { sent, sendJson } = createMockSendJson();

  const handled = await dispatchModularRoutes(
    { method: 'GET', headers: {} },
    res,
    {
      phase: 'auth',
      pathname: CANVIX_HEALTH_PATH,
      sendJson,
      env: { CANVIX_URL: '', CANVIX_MCP_TOKEN: secretToken },
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error('should not be called');
      }
    }
  );

  assert.equal(handled, true);
  assert.equal(fetchCalled, false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].status, 200);
  assert.deepEqual(sent[0].data, {
    configured: false,
    online: false,
    url: '',
    mcpEnabled: false,
    latencyMs: null,
    version: null
  });
  assert.equal(sent[0].headers['Cache-Control'], 'no-store');
  assert.equal(res.state.body.includes(secretToken), false);
});

test('canvix health returns online HTTP 200 from internal /api/health?v=2 without leaking token', async () => {
  const secretToken = 'mock-secret-token-online-123';
  const calls = [];
  const res = createMockRes();
  const { sent, sendJson } = createMockSendJson();

  const handled = await dispatchModularRoutes(
    { method: 'GET', headers: {} },
    res,
    {
      phase: 'auth',
      pathname: CANVIX_HEALTH_PATH,
      sendJson,
      env: {
        CANVIX_URL: 'https://canvix.example.com/',
        CANVIX_INTERNAL_URL: 'http://127.0.0.1:4100/',
        CANVIX_MCP_TOKEN: secretToken
      },
      fetchImpl: async (url, opts) => {
        calls.push({ url, opts });
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'ok', version: '2.4.1' })
        };
      }
    }
  );

  assert.equal(handled, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:4100/api/health?v=2');
  assert.equal(JSON.stringify(calls[0].opts?.headers || {}).includes(secretToken), false);
  assert.ok(calls[0].opts?.signal instanceof AbortSignal);

  assert.equal(sent[0].status, 200);
  assert.equal(sent[0].data.configured, true);
  assert.equal(sent[0].data.online, true);
  assert.equal(sent[0].data.url, 'https://canvix.example.com');
  assert.equal(sent[0].data.mcpEnabled, true);
  assert.equal(typeof sent[0].data.latencyMs, 'number');
  assert.ok(sent[0].data.latencyMs >= 0);
  assert.equal(sent[0].data.version, '2.4.1');
  assert.equal(res.state.body.includes(secretToken), false);
});

test('canvix health falls back to /api/health when ?v=2 returns 404', async () => {
  const calls = [];
  const res = createMockRes();
  const { sent, sendJson } = createMockSendJson();

  const handled = await dispatchModularRoutes(
    { method: 'GET', headers: {} },
    res,
    {
      phase: 'auth',
      pathname: CANVIX_HEALTH_PATH,
      sendJson,
      env: { CANVIX_URL: 'https://canvix.example.com' },
      fetchImpl: async (url) => {
        calls.push(url);
        if (url.endsWith('?v=2')) {
          return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, version: '1.9.0' }) };
      }
    }
  );

  assert.equal(handled, true);
  assert.deepEqual(calls, [
    'https://canvix.example.com/api/health?v=2',
    'https://canvix.example.com/api/health'
  ]);
  assert.equal(sent[0].status, 200);
  assert.equal(sent[0].data.configured, true);
  assert.equal(sent[0].data.online, true);
  assert.equal(sent[0].data.mcpEnabled, false);
  assert.equal(sent[0].data.version, '1.9.0');
});

test('canvix health handles timeout and network errors safely with HTTP 200 and no token leak', async () => {
  const secretToken = 'mock-secret-token-offline-456';

  // Timeout error should not trigger redundant fallback request
  const timeoutCalls = [];
  const timeoutRes = createMockRes();
  const timeoutOut = createMockSendJson();
  await dispatchModularRoutes(
    { method: 'GET', headers: {} },
    timeoutRes,
    {
      phase: 'auth',
      pathname: CANVIX_HEALTH_PATH,
      sendJson: timeoutOut.sendJson,
      env: { CANVIX_URL: 'https://canvix.example.com', CANVIX_MCP_TOKEN: secretToken },
      fetchImpl: async (url) => {
        timeoutCalls.push(url);
        const err = new Error('The operation timed out');
        err.name = 'TimeoutError';
        throw err;
      }
    }
  );
  assert.equal(timeoutCalls.length, 1);
  assert.equal(timeoutOut.sent[0].status, 200);
  assert.deepEqual(timeoutOut.sent[0].data, {
    configured: true,
    online: false,
    url: 'https://canvix.example.com',
    mcpEnabled: true,
    latencyMs: null,
    version: null
  });
  assert.equal(timeoutRes.state.body.includes(secretToken), false);

  // Network offline error
  const offlineCalls = [];
  const offlineRes = createMockRes();
  const offlineOut = createMockSendJson();
  await dispatchModularRoutes(
    { method: 'GET', headers: {} },
    offlineRes,
    {
      phase: 'auth',
      pathname: CANVIX_HEALTH_PATH,
      sendJson: offlineOut.sendJson,
      env: { CANVIX_URL: 'https://canvix.example.com', CANVIX_MCP_TOKEN: secretToken },
      fetchImpl: async (url) => {
        offlineCalls.push(url);
        throw new TypeError('fetch failed');
      }
    }
  );
  assert.equal(offlineCalls.length, 2);
  assert.equal(offlineOut.sent[0].status, 200);
  assert.equal(offlineOut.sent[0].data.online, false);
  assert.equal(offlineOut.sent[0].data.latencyMs, null);
  assert.equal(offlineOut.sent[0].data.version, null);
  assert.equal(offlineRes.state.body.includes(secretToken), false);
});

test('canvix health tolerates non-JSON 200 response and respects auth phase isolation', async () => {
  const res = createMockRes();
  const { sent, sendJson } = createMockSendJson();

  const publicHandled = await dispatchModularRoutes(
    { method: 'GET', headers: {} },
    createMockRes(),
    { phase: 'public', pathname: CANVIX_HEALTH_PATH, sendJson }
  );
  assert.equal(publicHandled, false);

  const authHandled = await dispatchModularRoutes(
    { method: 'GET', headers: {} },
    res,
    {
      phase: 'auth',
      pathname: CANVIX_HEALTH_PATH,
      sendJson,
      env: { CANVIX_URL: 'https://canvix.example.com' },
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => { throw new SyntaxError('Unexpected token O in JSON'); }
      })
    }
  );
  assert.equal(authHandled, true);
  assert.equal(sent[0].status, 200);
  assert.equal(sent[0].data.online, true);
  assert.equal(sent[0].data.version, null);
});

test('canvix config POST/GET persists UI config, preserves or clears token, and never leaks token', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-canvix-cfg-'));
  const secretToken = 'mock-ui-secret-token-777';
  const fetchCalls = [];
  const fetchImpl = async (url) => {
    fetchCalls.push(url);
    return {
      ok: true,
      status: 200,
      json: async () => ({ status: 'ok', version: '3.0.0' })
    };
  };

  try {
    // Save full config
    const postRes = createMockRes();
    const postOut = createMockSendJson();
    const postHandled = await dispatchModularRoutes(
      { method: 'POST', headers: {} },
      postRes,
      {
        phase: 'auth',
        pathname: CANVIX_CONFIG_PATH,
        sendJson: postOut.sendJson,
        dataDir: tmpDir,
        env: {},
        fetchImpl,
        readJsonBody: async () => ({
          url: 'https://canvix.example.com/',
          internalUrl: 'http://127.0.0.1:4100/',
          mcpToken: secretToken
        })
      }
    );
    assert.equal(postHandled, true);
    assert.equal(postOut.sent[0].status, 200);
    assert.equal(postOut.sent[0].data.ok, true);
    assert.deepEqual(postOut.sent[0].data.config, {
      url: 'https://canvix.example.com',
      internalUrl: 'http://127.0.0.1:4100',
      mcpEnabled: true,
      source: 'ui'
    });
    assert.equal(postOut.sent[0].data.health.online, true);
    assert.equal(postOut.sent[0].data.health.version, '3.0.0');
    assert.equal(postRes.state.body.includes(secretToken), false);
    assert.equal(fetchCalls[0], 'http://127.0.0.1:4100/api/health?v=2');

    // GET config never leaks token
    const getRes = createMockRes();
    const getOut = createMockSendJson();
    await dispatchModularRoutes(
      { method: 'GET', headers: {} },
      getRes,
      { phase: 'auth', pathname: CANVIX_CONFIG_PATH, sendJson: getOut.sendJson, dataDir: tmpDir, env: {} }
    );
    assert.equal(getOut.sent[0].status, 200);
    assert.deepEqual(getOut.sent[0].data, {
      ok: true,
      url: 'https://canvix.example.com',
      internalUrl: 'http://127.0.0.1:4100',
      mcpEnabled: true,
      source: 'ui'
    });
    assert.equal(getRes.state.body.includes(secretToken), false);

    // Update URL with empty token preserves existing token
    const updOut = createMockSendJson();
    await dispatchModularRoutes(
      { method: 'POST', headers: {} },
      createMockRes(),
      {
        phase: 'auth',
        pathname: CANVIX_CONFIG_PATH,
        sendJson: updOut.sendJson,
        dataDir: tmpDir,
        env: {},
        fetchImpl,
        readJsonBody: async () => ({
          url: 'https://canvix-2.example.com',
          internalUrl: '',
          mcpToken: ''
        })
      }
    );
    assert.equal(updOut.sent[0].data.config.url, 'https://canvix-2.example.com');
    assert.equal(updOut.sent[0].data.config.mcpEnabled, true);

    // Clear token and URL reverts to unconfigured
    const clrOut = createMockSendJson();
    await dispatchModularRoutes(
      { method: 'POST', headers: {} },
      createMockRes(),
      {
        phase: 'auth',
        pathname: CANVIX_CONFIG_PATH,
        sendJson: clrOut.sendJson,
        dataDir: tmpDir,
        env: {},
        fetchImpl,
        readJsonBody: async () => ({
          url: '',
          internalUrl: '',
          clearMcpToken: true
        })
      }
    );
    assert.equal(clrOut.sent[0].data.config.mcpEnabled, false);
    assert.equal(clrOut.sent[0].data.config.source, 'none');
    assert.equal(clrOut.sent[0].data.health.configured, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('canvix config POST rejects invalid URL schemes with HTTP 400', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-canvix-bad-'));
  try {
    const out = createMockSendJson();
    await dispatchModularRoutes(
      { method: 'POST', headers: {} },
      createMockRes(),
      {
        phase: 'auth',
        pathname: CANVIX_CONFIG_PATH,
        sendJson: out.sendJson,
        dataDir: tmpDir,
        env: {},
        readJsonBody: async () => ({ url: 'javascript:alert(1)' })
      }
    );
    assert.equal(out.sent[0].status, 400);
    assert.equal(out.sent[0].data.ok, false);
    assert.equal(fs.existsSync(path.join(tmpDir, 'canvix-config.json')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
