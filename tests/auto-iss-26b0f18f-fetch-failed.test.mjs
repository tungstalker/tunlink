import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const SERVER_URL = new URL('../src/server.mjs', import.meta.url);

// Tách nguyên văn hàm từ src/server.mjs (không import module vì server.mjs tự chạy listener).
function extractFn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `Thiếu hàm ${name}() trong src/server.mjs`);
  const end = src.indexOf('\n}', start);
  assert.ok(end > start, `Không tìm thấy dấu đóng của hàm ${name}()`);
  return src.slice(start, end + 2);
}

async function loadHelpers() {
  const src = await readFile(SERVER_URL, 'utf8');
  const code = `${extractFn(src, 'describeFetchFailure')}\n\n${extractFn(src, 'sendNormalizedError')}`;
  return new Function(`${code}\nreturn { describeFetchFailure, sendNormalizedError };`)();
}

function fakeRes() {
  return {
    headersSent: false,
    writableEnded: false,
    statusCode: 0,
    headers: null,
    body: '',
    destroyed: false,
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers || {};
      this.headersSent = true;
      return this;
    },
    end(chunk) {
      this.writableEnded = true;
      this.body = chunk == null ? '' : String(chunk);
      return this;
    },
    destroy() {
      this.destroyed = true;
      return this;
    }
  };
}

function silentConsole(fn) {
  const orig = console.error;
  console.error = () => {};
  try {
    return fn();
  } finally {
    console.error = orig;
  }
}

test('describeFetchFailure: TypeError("fetch failed") -> upstream_unreachable', async () => {
  const { describeFetchFailure } = await loadHelpers();
  const info = describeFetchFailure(new TypeError('fetch failed'));
  assert.equal(info.code, 'upstream_unreachable');
  assert.ok(info.message && info.message.length > 0);
});

test('describeFetchFailure: ánh xạ cause code của undici', async () => {
  const { describeFetchFailure } = await loadHelpers();
  const mk = (code) => Object.assign(new TypeError('fetch failed'), { cause: { code } });
  assert.equal(describeFetchFailure(mk('ECONNREFUSED')).code, 'peer_unreachable');
  assert.equal(describeFetchFailure(mk('ENOTFOUND')).code, 'peer_dns');
  assert.equal(describeFetchFailure(mk('ETIMEDOUT')).code, 'upstream_timeout');
  assert.equal(describeFetchFailure(mk('UND_ERR_HEADERS_TIMEOUT')).code, 'upstream_timeout');
  assert.equal(describeFetchFailure(mk('ECONNRESET')).code, 'peer_closed');
  const abort = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
  assert.equal(describeFetchFailure(abort).code, 'upstream_timeout');
});

test('POST /api/ai/v1/chat/completions: fetch failed -> 502 JSON OpenAI-style (không còn 500)', async () => {
  const { sendNormalizedError } = await loadHelpers();
  const req = { method: 'POST', url: '/api/ai/v1/chat/completions', headers: { host: '127.0.0.1:48788' } };
  const res = fakeRes();
  const out = silentConsole(() => sendNormalizedError(req, res, new TypeError('fetch failed')));
  assert.equal(out.handled, true);
  assert.equal(res.statusCode, 502);
  assert.notEqual(res.statusCode, 500);
  assert.ok(String(res.headers['Content-Type']).includes('application/json'));
  const body = JSON.parse(res.body);
  assert.equal(body.error.type, 'server_error');
  assert.equal(body.error.code, 'upstream_unreachable');
  assert.ok(body.error.message && body.error.message.length > 0);
});

test('route nội bộ khác: fetch failed -> 502 { ok:false, error, code }', async () => {
  const { sendNormalizedError } = await loadHelpers();
  const req = { method: 'POST', url: '/api/ai-pool/chat', headers: { host: 'peer.local' } };
  const res = fakeRes();
  silentConsole(() => sendNormalizedError(req, res, Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })));
  assert.equal(res.statusCode, 502);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, false);
  assert.equal(body.code, 'peer_unreachable');
  assert.ok(body.error);
});

test('đã gửi header rồi thì không ghi đè, không ném lỗi', async () => {
  const { sendNormalizedError } = await loadHelpers();
  const res = fakeRes();
  res.headersSent = true;
  const out = silentConsole(() =>
    sendNormalizedError({ method: 'POST', url: '/api/ai/v1/chat/completions', headers: {} }, res, new TypeError('fetch failed'))
  );
  assert.equal(out.handled, false);
  assert.equal(res.statusCode, 0);
  assert.equal(res.body, '');
});

test('src/server.mjs: handleRequest được bọc và ủy quyền cho handleRequestInner', async () => {
  const src = await readFile(SERVER_URL, 'utf8');
  assert.ok(src.includes('async function handleRequest(req, res) {'), 'Thiếu wrapper handleRequest');
  assert.ok(src.includes('return await handleRequestInner(req, res);'), 'Wrapper không gọi handleRequestInner');
  assert.ok(src.includes('async function handleRequestInner(req, res) {'), 'Thiếu handleRequestInner');
  assert.ok(src.includes('function sendNormalizedError(req, res, err) {'), 'Thiếu sendNormalizedError');
});
