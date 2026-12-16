// Regression test cho iss-8731e844:
// Proxy Shared Local AI (/api/ai/*, ví dụ /api/ai/api/chat) không còn trả thông điệp
// thô "fetch failed" khi upstream (peer / Ollama / External API) không gọi được.
// Test này trích xuất trực tiếp describeFetchFailure() và khối catch (aiProxyErr)
// từ src/server.mjs rồi chạy trong VM với stub, nên không cần boot server thật.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'src', 'server.mjs'), 'utf8');

function matchBrace(source, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractFunctionSource(name) {
  const start = SRC.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `Thiếu hàm ${name}() trong src/server.mjs`);
  const open = SRC.indexOf('{', start);
  const close = matchBrace(SRC, open);
  assert.notEqual(close, -1, `Không đọc được thân hàm ${name}()`);
  return SRC.slice(start, close + 1);
}

function extractCatchBody(marker) {
  const start = SRC.indexOf(marker);
  assert.notEqual(start, -1, `Thiếu khối ${marker} trong src/server.mjs`);
  const open = SRC.indexOf('{', start + marker.length);
  const close = matchBrace(SRC, open);
  assert.notEqual(close, -1, `Không đọc được thân khối ${marker}`);
  return SRC.slice(open + 1, close);
}

const describeFetchFailure = vm.runInNewContext(`(${extractFunctionSource('describeFetchFailure')})`);

function netError(message, causeCode, name = 'TypeError') {
  const err = new Error(message);
  err.name = name;
  if (causeCode) err.cause = { code: causeCode };
  return err;
}

function runAiProxyCatch(err) {
  const body = extractCatchBody('catch (aiProxyErr)');
  const sent = [];
  const flows = [];
  const ctx = {
    describeFetchFailure,
    sendJson: (res, status, payload) => {
      sent.push({ status, payload });
      return payload;
    },
    matrix: { endFlow: (id, meta) => flows.push({ id, meta }) },
    flowId: 'flow-test',
    reqEngine: 'ollama',
    res: {},
    aiProxyErr: err
  };
  vm.createContext(ctx);
  vm.runInContext(`(function aiProxyCatch() {\n${body}\n})()`, ctx);
  assert.equal(sent.length, 1, 'catch phải trả về đúng một phản hồi JSON');
  return { response: sent[0], flows };
}

test('describeFetchFailure: fetch failed + ECONNREFUSED -> peer_unreachable', () => {
  const info = describeFetchFailure(netError('fetch failed', 'ECONNREFUSED'));
  assert.equal(info.code, 'peer_unreachable');
  assert.ok(info.message && info.message !== 'fetch failed');
});

test('describeFetchFailure: AbortError/TimeoutError -> upstream_timeout', () => {
  const info = describeFetchFailure(netError('This operation was aborted', '', 'TimeoutError'));
  assert.equal(info.code, 'upstream_timeout');
});

test('describeFetchFailure: fetch failed trần -> upstream_unreachable', () => {
  const info = describeFetchFailure(netError('fetch failed'));
  assert.equal(info.code, 'upstream_unreachable');
  assert.notEqual(info.message, 'fetch failed');
});

test('describeFetchFailure: ENOTFOUND -> peer_dns', () => {
  const info = describeFetchFailure(netError('fetch failed', 'ENOTFOUND'));
  assert.equal(info.code, 'peer_dns');
});

test('describeFetchFailure: ECONNRESET -> peer_closed', () => {
  const info = describeFetchFailure(netError('socket hang up', 'ECONNRESET'));
  assert.equal(info.code, 'peer_closed');
});

test('describeFetchFailure: ETIMEDOUT -> upstream_timeout', () => {
  const info = describeFetchFailure(netError('connect ETIMEDOUT', 'ETIMEDOUT'));
  assert.equal(info.code, 'upstream_timeout');
});

test('catch (aiProxyErr) phải dùng describeFetchFailure và bỏ thông điệp thô', () => {
  const body = extractCatchBody('catch (aiProxyErr)');
  assert.match(body, /describeFetchFailure\(aiProxyErr\)/, 'catch phải gọi helper chuẩn hoá lỗi');
  assert.doesNotMatch(body, /aiProxyErr\?\.message\s*\|\|/, 'không được trả message thô của lỗi upstream');
  assert.doesNotMatch(body, /'UPSTREAM_TIMEOUT'\s*:\s*'UPSTREAM_ERROR'/, 'không còn code hardcode cũ');
});

test('proxy /api/ai/*: fetch failed -> 502 + code peer_unreachable (không còn text thô)', () => {
  const { response, flows } = runAiProxyCatch(netError('fetch failed', 'ECONNREFUSED'));
  assert.equal(response.status, 502);
  assert.equal(response.payload.error.code, 'peer_unreachable');
  assert.equal(response.payload.code, 'peer_unreachable');
  assert.equal(response.payload.error.upstream, true);
  assert.notEqual(response.payload.error.message, 'fetch failed');
  assert.ok(response.payload.error.message.length > 10, 'thông điệp phải rõ nguyên nhân');
  assert.equal(flows.length, 1);
  assert.equal(flows[0].meta.status, 'error');
  assert.notEqual(flows[0].meta.detail, 'fetch failed');
});

test('proxy /api/ai/*: timeout -> 504 + upstream_timeout', () => {
  const { response } = runAiProxyCatch(netError('This operation was aborted', '', 'TimeoutError'));
  assert.equal(response.status, 504);
  assert.equal(response.payload.error.code, 'upstream_timeout');
});

test('proxy /api/ai/*: lỗi DNS -> 502 + peer_dns', () => {
  const { response } = runAiProxyCatch(netError('fetch failed', 'ENOTFOUND'));
  assert.equal(response.status, 502);
  assert.equal(response.payload.error.code, 'peer_dns');
});

test('route /api/ai/ vẫn là Shared Local AI Proxy hợp lệ (không xoá tiền tố)', () => {
  assert.ok(SRC.includes('/api/ai/'), 'route /api/ai/ phải còn tồn tại trong src/server.mjs');
});
