import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Đọc file theo vị trí file test (KHÔNG dùng process.cwd())
const APP_JS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(APP_JS, 'utf8');

// Trích xuất DUY NHẤT thân hàm window.killRemoteProcess (static, không eval)
const FN_RE = /window\.killRemoteProcess\s*=\s*async function\s*\([^)]*\)\s*\{[\s\S]*?\n\};/;

function getKillRemoteProcessSource() {
  const m = src.match(FN_RE);
  return m ? m[0] : '';
}

test('window.killRemoteProcess tồn tại trong public/app.js', () => {
  assert.ok(FN_RE.test(src), 'không tìm thấy window.killRemoteProcess');
});

test('window.killRemoteProcess bọc try/catch quanh meshOrLocalFetch', () => {
  const fn = getKillRemoteProcessSource();
  assert.ok(fn.length > 0, 'không trích xuất được thân hàm window.killRemoteProcess');
  assert.match(fn, /try\s*\{/);
  assert.match(fn, /catch\s*\(\s*err\s*\)/);
  assert.match(fn, /meshOrLocalFetch\(targetNodeId,\s*\{/);
});

test('window.killRemoteProcess dùng safeReadJson(res) thay cho res.json()', () => {
  const fn = getKillRemoteProcessSource();
  assert.match(fn, /await\s+safeReadJson\(res\)/);
  assert.doesNotMatch(fn, /await\s+res\.json\(\)/);
});

test('handleControlPermissionError nhận data || {} thay vì data có thể null', () => {
  const fn = getKillRemoteProcessSource();
  assert.match(fn, /handleControlPermissionError\(res,\s*data\s*\|\|\s*\{\}/);
});

test('thông báo lỗi dùng data?.error kèm fallback an toàn', () => {
  const fn = getKillRemoteProcessSource();
  assert.match(fn, /!res\.ok\s*\|\|\s*!data/);
  assert.match(fn, /data\?\.error/);
  assert.match(fn, /err\?\.message/);
});

test('giữ nguyên hành vi cũ: confirm, kill_process và reload danh sách tiến trình', () => {
  const fn = getKillRemoteProcessSource();
  assert.match(fn, /confirm\(/);
  assert.match(fn, /action:\s*'kill_process'/);
  assert.match(fn, /document\.getElementById\('btn-load-procs'\)\.click\(\)/);
});

test('safeReadJson vẫn được định nghĩa trong public/app.js', () => {
  assert.match(src, /function\s+safeReadJson\s*\(/);
});
