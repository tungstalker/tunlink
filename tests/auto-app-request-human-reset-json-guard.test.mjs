// Regression test (iss-823e0dff): handler #btn-request-human-reset trong public/app.js
// phải dùng safeReadJson() thay vì .json() trực tiếp, chặn response rỗng/không phải JSON
// và có catch để không vỡ khi fetch lỗi mạng. Nút luôn được mở khoá lại ở finally.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appPath = path.join(__dirname, '..', 'public', 'app.js');
const src = fs.readFileSync(appPath, 'utf8');

const MARKER = "document.getElementById('btn-request-human-reset')?.addEventListener('click'";

function matchBrace(source, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractHandlerSource() {
  const markerIdx = src.indexOf(MARKER);
  assert.notEqual(markerIdx, -1, 'Thiếu handler #btn-request-human-reset trong public/app.js');
  const arrowIdx = src.indexOf('async () =>', markerIdx);
  assert.notEqual(arrowIdx, -1, 'Handler #btn-request-human-reset không phải async arrow function');
  const bodyStart = src.indexOf('{', arrowIdx);
  const bodyEnd = matchBrace(src, bodyStart);
  assert.notEqual(bodyEnd, -1, 'Không tìm thấy dấu đóng của handler #btn-request-human-reset');
  return src.slice(arrowIdx, bodyEnd + 1);
}

const handlerSrc = extractHandlerSource();

test('handler dùng safeReadJson cho /api/auth/session', () => {
  assert.match(handlerSrc, /const sData = await safeReadJson\(sRes\);/);
  assert.doesNotMatch(handlerSrc, /await sRes\.json\(\)/);
  assert.match(handlerSrc, /localUiNonce = sData\?\.localUiNonce \|\| null;/);
});

test('handler dùng safeReadJson cho /api/auth/localhost-reset/request', () => {
  assert.match(handlerSrc, /const data = await safeReadJson\(res\);/);
  assert.doesNotMatch(handlerSrc, /await res\.json\(\)/);
});

test('handler chặn response rỗng / không phải JSON', () => {
  assert.match(handlerSrc, /if \(!res\.ok \|\| !data\) \{/);
  assert.match(handlerSrc, /data\?\.error/);
  assert.doesNotMatch(handlerSrc, /\$\{data\.error/);
});

test('handler có catch + finally để không vỡ và luôn mở khoá nút', () => {
  assert.match(handlerSrc, /\}\s*catch\s*\(/);
  assert.match(handlerSrc, /\}\s*finally\s*\{\s*btn\.disabled = false;\s*\}/);
});

function makeRes({ ok = true, status = 200, body = null, throws = false } = {}) {
  return {
    ok,
    status,
    json: async () => {
      if (throws) throw new SyntaxError('Unexpected token < in JSON at position 0');
      return body;
    }
  };
}

async function runHandler({ session, request, fetchImpl } = {}) {
  const toasts = [];
  const btn = { disabled: false };
  const elements = {
    'btn-request-human-reset': btn,
    'localhost-reset-confirm-form': { classList: { remove() {}, add() {} } },
    'input-human-reset-code': { value: '', focus() {} },
    'input-human-reset-hint': { value: '' },
    'human-reset-countdown': { textContent: '' }
  };
  const fetched = [];
  const sandbox = {
    document: { getElementById: (id) => (id in elements ? elements[id] : null) },
    fetch: async (url) => {
      fetched.push(url);
      if (fetchImpl) return fetchImpl(url);
      if (url === '/api/auth/session') return session;
      return request;
    },
    safeReadJson: async (res) => {
      try {
        const value = await res.json();
        return value === undefined ? null : value;
      } catch {
        return null;
      }
    },
    showToast: (msg) => {
      toasts.push(msg);
      return true;
    },
    setInterval: () => 1,
    clearInterval: () => {},
    meshData: null,
    localUiNonce: null,
    activeHumanResetChallengeId: null,
    humanResetTimer: null
  };
  const ctx = vm.createContext(sandbox);
  const fn = vm.runInContext('(' + handlerSrc + ')', ctx);
  await fn();
  return { toasts, btn, fetched, sandbox, elements };
}

test('session trả HTML (không phải JSON) -> không ném lỗi, vẫn gọi API request', async () => {
  const out = await runHandler({
    session: makeRes({ ok: true, body: null, throws: true }),
    request: makeRes({ ok: true, body: { challengeId: 'abc', expiresInSec: 90 } })
  });
  assert.deepEqual(out.fetched, ['/api/auth/session', '/api/auth/localhost-reset/request']);
  assert.equal(out.sandbox.localUiNonce, null);
  assert.equal(out.sandbox.activeHumanResetChallengeId, 'abc');
  assert.equal(out.btn.disabled, false);
});

test('request trả HTML + HTTP 500 -> hiện toast lỗi, không ném lỗi', async () => {
  const out = await runHandler({
    session: makeRes({ ok: true, body: { localUiNonce: 'n1' } }),
    request: makeRes({ ok: false, status: 500, body: null, throws: true })
  });
  assert.equal(out.toasts.length, 1);
  assert.match(out.toasts[0], /Không mở được cửa sổ xác nhận/);
  assert.equal(out.btn.disabled, false);
  assert.equal(out.sandbox.activeHumanResetChallengeId, null);
});

test('request trả 200 nhưng body rỗng -> không ném lỗi, hiện toast lỗi', async () => {
  const out = await runHandler({
    session: makeRes({ ok: true, body: { localUiNonce: 'n1' } }),
    request: makeRes({ ok: true, status: 200, body: null, throws: true })
  });
  assert.equal(out.toasts.length, 1);
  assert.match(out.toasts[0], /Không mở được cửa sổ xác nhận/);
  assert.equal(out.btn.disabled, false);
});

test('fetch lỗi mạng -> catch bắt được, nút được mở khoá lại', async () => {
  const out = await runHandler({
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    }
  });
  assert.equal(out.toasts.length, 1);
  assert.match(out.toasts[0], /Failed to fetch/);
  assert.equal(out.btn.disabled, false);
});

test('luồng bình thường vẫn mở form xác nhận và gán challengeId', async () => {
  const out = await runHandler({
    session: makeRes({ ok: true, body: { localUiNonce: 'n1' } }),
    request: makeRes({ ok: true, body: { challengeId: 'ch-1', expiresInSec: 90 } })
  });
  assert.equal(out.sandbox.localUiNonce, 'n1');
  assert.equal(out.sandbox.activeHumanResetChallengeId, 'ch-1');
  assert.equal(out.elements['input-human-reset-hint'].value, '');
  assert.match(out.toasts[out.toasts.length - 1], /Đã bật cửa sổ xác nhận/);
});
