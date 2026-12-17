import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_PATH = path.join(__dirname, '..', 'public', 'app.js');
const src = readFileSync(APP_PATH, 'utf8');

const MARKER = 'window.restoreCloudBackup = async function';

function extractAssignment(source) {
  const start = source.indexOf(MARKER);
  if (start < 0) return null;
  const end = source.indexOf('\n};', start);
  if (end < 0) return null;
  return source.slice(start, end + 3);
}

const assignment = extractAssignment(src);
assert.ok(assignment, 'public/app.js phải còn định nghĩa window.restoreCloudBackup');

const fnSrc = assignment.replace(/^window\.restoreCloudBackup\s*=\s*/, '').replace(/;\s*$/, '');

function buildRunner({ fetchImpl, confirmImpl = () => true, promptImpl = () => '' }) {
  const toasts = [];
  const state = { meshCalls: 0, confirmCalls: 0 };
  const safeReadJson = async (res) => {
    try {
      const data = await res.json();
      return (data && typeof data === 'object') ? data : null;
    } catch {
      return null;
    }
  };
  const factory = new Function(
    'fetch', 'prompt', 'confirm', 'showToast', 'fetchMesh', 'safeReadJson',
    `return (${fnSrc});`
  );
  const fn = factory(
    fetchImpl,
    promptImpl,
    (...args) => { state.confirmCalls += 1; return confirmImpl(...args); },
    (msg) => toasts.push(String(msg)),
    () => { state.meshCalls += 1; },
    safeReadJson
  );
  return { fn, toasts, state };
}

function jsonResponse({ ok = true, status = 200, body = '{}' }) {
  return {
    ok,
    status,
    async json() { return JSON.parse(body); }
  };
}

function htmlResponse({ ok = true, status = 200 }) {
  return {
    ok,
    status,
    async json() { throw new SyntaxError('Unexpected token < in JSON at position 0'); }
  };
}

test('restoreCloudBackup không còn gọi .json() thô trên response', () => {
  assert.ok(fnSrc.includes('safeReadJson'), 'phải dùng safeReadJson để parse JSON');
  assert.ok(!/previewRes\.json\(\)/.test(fnSrc), 'không được gọi previewRes.json() trực tiếp');
  assert.ok(!/(^|[^.\w])res\.json\(\)/.test(fnSrc), 'không được gọi res.json() trực tiếp');
});

test('restoreCloudBackup bọc try/catch và guard availableFiles', () => {
  assert.ok(/\btry\s*\{/.test(fnSrc), 'phải có khối try');
  assert.ok(/\bcatch\b/.test(fnSrc), 'phải có khối catch');
  assert.ok(/Array\.isArray\(preview\.availableFiles\)/.test(fnSrc), 'phải guard availableFiles bằng Array.isArray');
  assert.ok(!/preview\.availableFiles\.length/.test(fnSrc), 'không truy cập .length trực tiếp trên availableFiles');
  assert.ok(!/preview\.availableFiles\.join/.test(fnSrc), 'không gọi .join trực tiếp trên availableFiles');
});

test('preview trả HTML (không phải JSON) thì báo lỗi, không mở hộp thoại xác nhận', async () => {
  const { fn, toasts, state } = buildRunner({
    fetchImpl: async () => htmlResponse({ ok: true })
  });
  await fn('bk-1', 'none');
  assert.equal(state.confirmCalls, 0);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /❌/);
});

test('preview thiếu availableFiles vẫn xác nhận được và khôi phục an toàn khi response lỗi JSON', async () => {
  const { fn, toasts, state } = buildRunner({
    fetchImpl: async (url, opts) => {
      const body = JSON.parse(opts.body);
      if (body.dryRun) {
        return jsonResponse({ ok: true, body: JSON.stringify({ device: { nodeName: 'PC-1' } }) });
      }
      return jsonResponse({ ok: true, body: JSON.stringify({ message: 'Đã khôi phục xong' }) });
    }
  });
  await fn('bk-2', 'none');
  assert.equal(state.confirmCalls, 1);
  assert.equal(state.meshCalls, 1);
  assert.match(toasts[0], /✅/);
});

test('fetch ném lỗi mạng thì được bắt và báo toast, không làm crash', async () => {
  const { fn, toasts, state } = buildRunner({
    fetchImpl: async () => { throw new TypeError('Failed to fetch'); }
  });
  await fn('bk-3', 'none');
  assert.equal(state.confirmCalls, 0);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /❌/);
});

test('lỗi có JSON nhưng res.ok=false thì hiển thị error từ server', async () => {
  const { fn, toasts, state } = buildRunner({
    fetchImpl: async (url, opts) => {
      const body = JSON.parse(opts.body);
      if (body.dryRun) {
        return jsonResponse({ ok: true, body: JSON.stringify({ availableFiles: ['a.txt'] }) });
      }
      return jsonResponse({ ok: false, status: 500, body: JSON.stringify({ error: 'hết dung lượng' }) });
    }
  });
  await fn('bk-4', 'none');
  assert.equal(state.meshCalls, 0);
  assert.match(toasts[0], /hết dung lượng/);
});
