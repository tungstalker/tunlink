import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(APP, 'utf8');

const MARKER = "document.getElementById('btn-cloud-mkdir')?.addEventListener('click'";

function extractHandler(source) {
  const start = source.indexOf(MARKER);
  assert.ok(start >= 0, 'Không tìm thấy handler btn-cloud-mkdir trong public/app.js');
  const end = source.indexOf('\n});', start);
  assert.ok(end > start, 'Không tìm thấy dấu kết thúc handler btn-cloud-mkdir');
  return source.slice(start, end + 4);
}

function setup(opts = {}) {
  const {
    nasActiveSpaceId = '',
    driveValue = 'drive-1',
    pathValue = 'docs',
    promptValue = 'new-folder',
    fetchImpl
  } = opts;

  const handlerCode = extractHandler(src);
  const toasts = [];
  const calls = { nas: [], cloud: [] };
  let handler = null;

  const ctx = {
    console,
    encodeURIComponent,
    prompt: () => promptValue,
    fetch: fetchImpl,
    document: {
      getElementById(id) {
        if (id === 'btn-cloud-mkdir') return { addEventListener: (_evt, fn) => { handler = fn; } };
        if (id === 'cloud-browser-path') return { value: pathValue };
        if (id === 'cloud-browser-drive') return { value: driveValue };
        return null;
      }
    },
    safeReadJson: async (res) => {
      try { return await res.json(); } catch { return null; }
    },
    showToast: (m) => toasts.push(String(m)),
    browseNasSpace: (...a) => calls.nas.push(a),
    browseCloudCurrent: (...a) => calls.cloud.push(a),
    nasActiveSpaceId,
    nasActiveSpaceArea: 'private'
  };

  vm.createContext(ctx);
  vm.runInContext(handlerCode, ctx);
  assert.equal(typeof handler, 'function', 'Handler btn-cloud-mkdir không được đăng ký');
  return { handler, toasts, calls };
}

test('handler btn-cloud-mkdir dùng safeReadJson + try/catch, không còn await res.json() trần', () => {
  const code = extractHandler(src);
  assert.ok(!/await\s+res\.json\(\)/.test(code), 'Vẫn còn await res.json() không an toàn');
  assert.equal((code.match(/safeReadJson\(res\)/g) || []).length, 2, 'Cần đúng 2 lần dùng safeReadJson(res)');
  assert.match(code, /try\s*\{/, 'Thiếu khối try');
  assert.match(code, /catch\s*\(/, 'Thiếu khối catch');
  assert.match(code, /data\?\.error/, 'Thiếu guard data?.error');
  assert.match(code, /res\.status/, 'Thiếu fallback HTTP status');
  assert.ok(!/\$\{data\.error\}/.test(code), 'Vẫn còn truy cập data.error trực tiếp');
});

test('phản hồi lỗi không phải JSON (HTTP 500) không làm crash handler', async () => {
  const { handler, toasts } = setup({
    fetchImpl: async () => ({
      ok: false,
      status: 500,
      json: async () => { throw new SyntaxError('Unexpected token < in JSON'); }
    })
  });
  await handler();
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /HTTP 500/);
});

test('fetch reject (mất mạng) được bắt bởi try/catch', async () => {
  const { handler, toasts } = setup({
    fetchImpl: async () => { throw new Error('network down'); }
  });
  await handler();
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /network down/);
});

test('luồng thành công vẫn báo toast và refresh danh sách Cloud', async () => {
  const { handler, toasts, calls } = setup({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })
  });
  await handler();
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /Đã tạo thư mục docs\/new-folder/);
  assert.equal(calls.cloud.length, 1);
  assert.equal(calls.nas.length, 0);
});

test('nhánh NAS space dùng safeReadJson và hiển thị data.error, không refresh khi lỗi', async () => {
  const { handler, toasts, calls } = setup({
    nasActiveSpaceId: 'space-1',
    fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ error: 'Không có quyền' }) })
  });
  await handler();
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /Không có quyền/);
  assert.equal(calls.nas.length, 0);
});

test('nhánh NAS thành công gọi browseNasSpace với path hiện tại', async () => {
  const { handler, toasts, calls } = setup({
    nasActiveSpaceId: 'space-1',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })
  });
  await handler();
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /Đã tạo thư mục docs\/new-folder/);
  assert.equal(calls.nas.length, 1);
  assert.deepEqual(calls.nas[0], ['space-1', 'private', 'docs']);
});
