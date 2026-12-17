import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Đọc file theo vị trí file test (KHÔNG dùng process.cwd())
const APP_JS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(APP_JS, 'utf8');

const MARKER = "document.getElementById('btn-ctrl-open-url').addEventListener('click'";

function extractHandler(source) {
  const start = source.indexOf(MARKER);
  assert.notEqual(start, -1, 'Không tìm thấy handler btn-ctrl-open-url trong public/app.js');
  const end = source.indexOf('\n});', start);
  assert.notEqual(end, -1, 'Không tìm thấy dấu kết thúc handler btn-ctrl-open-url');
  return source.slice(start, end + '\n});'.length);
}

const handler = extractHandler(src);

test('btn-ctrl-open-url: có try/catch bao quanh lời gọi meshOrLocalFetch', () => {
  const tryIdx = handler.indexOf('try {');
  const catchIdx = handler.indexOf('catch (err)');
  const fetchIdx = handler.indexOf('meshOrLocalFetch(');
  assert.ok(tryIdx !== -1, 'Thiếu `try {`');
  assert.ok(catchIdx !== -1, 'Thiếu `catch (err)`');
  assert.ok(fetchIdx !== -1, 'Thiếu lời gọi meshOrLocalFetch');
  assert.ok(tryIdx < fetchIdx, '`try {` phải đứng trước lời gọi meshOrLocalFetch');
  assert.ok(fetchIdx < catchIdx, '`catch (err)` phải đứng sau lời gọi meshOrLocalFetch');
});

test('btn-ctrl-open-url: dùng safeReadJson(res) thay cho res.json()', () => {
  assert.match(handler, /await\s+safeReadJson\(res\)/, 'Thiếu `await safeReadJson(res)`');
  assert.doesNotMatch(handler, /await\s+res\.json\(\)/, 'Vẫn còn `await res.json()` — sẽ crash khi body không phải JSON');
});

test('btn-ctrl-open-url: guard !res.ok || !data và fallback error an toàn', () => {
  assert.match(handler, /!res\.ok\s*\|\|\s*!data/, 'Thiếu điều kiện `!res.ok || !data`');
  assert.match(handler, /handleControlPermissionError\(res,\s*data\s*\|\|\s*\{\}/, 'handleControlPermissionError phải nhận `data || {}`');
  assert.match(handler, /data\?\.error/, 'Thiếu fallback `data?.error`');
  assert.doesNotMatch(handler, /showToast\(`❌ \$\{data\.error\}`\)/, 'Không được dùng `data.error` trực tiếp');
});

test('btn-ctrl-open-url: giữ nguyên endpoint và action điều khiển', () => {
  assert.match(handler, /localPath:\s*'\/api\/control\/exec'/);
  assert.match(handler, /meshPath:\s*'\/api\/mesh\/control'/);
  assert.match(handler, /action:\s*'open_url'/);
  assert.match(handler, /method:\s*'POST'/);
});

test('safeReadJson phải được định nghĩa trong public/app.js', () => {
  assert.match(src, /function\s+safeReadJson|safeReadJson\s*=/, 'Không tìm thấy định nghĩa safeReadJson');
});
