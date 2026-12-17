import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static-only regression test: KHÔNG dùng new Function / KHÔNG gọi DOM handler,
// chỉ đọc source public/chat.js và kiểm tra cấu trúc guard JSON.
const here = dirname(fileURLToPath(import.meta.url));
const chatJsPath = resolve(here, '..', 'public', 'chat.js');
const src = readFileSync(chatJsPath, 'utf8');

function extractBlock(startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.notEqual(start, -1, `Thiếu đoạn mở đầu: ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `Thiếu đoạn kết thúc: ${endMarker}`);
  return src.slice(start, end + endMarker.length);
}

const ctxBlock = extractBlock(
  'async function saveContextSettings(',
  "document.getElementById('btn-save-ctx')"
);

const loginBlock = extractBlock(
  "document.getElementById('login-form').addEventListener('submit'",
  'showChatView();'
);

test('chat.js vẫn còn helper safeReadJson(res)', () => {
  assert.match(src, /function\s+safeReadJson\s*\(/);
});

test('saveContextSettings dùng safeReadJson(res), không còn await res.json() trần', () => {
  assert.match(ctxBlock, /await\s+safeReadJson\(res\)/);
  assert.doesNotMatch(ctxBlock, /await\s+res\.json\(\)/);
});

test('saveContextSettings chặn response rỗng/HTML (502/504) bằng guard !data', () => {
  assert.match(ctxBlock, /if\s*\(\s*!res\.ok\s*\|\|\s*!data\s*\)/);
  assert.match(ctxBlock, /data\?\.error/);
  assert.match(ctxBlock, /Không lưu được cài đặt ngữ cảnh/);
});

test('saveContextSettings có try/catch cho fetch', () => {
  assert.match(ctxBlock, /try\s*\{/);
  assert.match(ctxBlock, /catch\s*\(\s*err\s*\)/);
});

test('login-form dùng safeReadJson(res), không còn await res.json() trần', () => {
  assert.match(loginBlock, /await\s+safeReadJson\(res\)/);
  assert.doesNotMatch(loginBlock, /await\s+res\.json\(\)/);
});

test('login-form bọc fetch trong try/catch và báo lỗi kết nối máy chủ', () => {
  const tryIdx = loginBlock.indexOf('try {');
  const fetchIdx = loginBlock.indexOf("fetch('/api/auth/login'");
  const fallbackIdx = loginBlock.indexOf("fetch('/api/chat/login'");
  const catchIdx = loginBlock.indexOf('catch (err)');
  assert.ok(tryIdx !== -1, 'Thiếu try { trong login-form');
  assert.ok(fetchIdx !== -1, 'Thiếu fetch /api/auth/login');
  assert.ok(fallbackIdx !== -1, 'Thiếu fetch fallback /api/chat/login');
  assert.ok(catchIdx !== -1, 'Thiếu catch (err) trong login-form');
  assert.ok(tryIdx < fetchIdx, 'try phải đứng trước fetch');
  assert.ok(catchIdx > fallbackIdx, 'catch phải đứng sau cả 2 lần fetch');
  assert.match(loginBlock, /Lỗi kết nối máy chủ!/);
});

test('login-form dùng data?.error với fallback an toàn', () => {
  assert.match(loginBlock, /data\?\.error\s*\|\|\s*'Sai mật khẩu hoặc mã PIN!'/);
});
