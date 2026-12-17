import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'),
  'utf8'
);

const start = src.indexOf("document.getElementById('btn-stop-tunnel').addEventListener('click'");
const end = src.indexOf("document.getElementById('btn-copy-remote')", start);

 test('tìm thấy handler btn-stop-tunnel và mốc btn-copy-remote phía sau', () => {
  assert.ok(start >= 0, 'Không tìm thấy handler btn-stop-tunnel trong public/app.js');
  assert.ok(end > start, 'Không tìm thấy mốc btn-copy-remote sau btn-stop-tunnel');
});

const handlerSrc = src.slice(start, end);

test('handler btn-stop-tunnel được bọc try/catch', () => {
  assert.ok(handlerSrc.includes('try {'), 'Thiếu try { trong handler btn-stop-tunnel');
  assert.ok(handlerSrc.includes('catch (err)'), "Thiếu catch (err) trong handler btn-stop-tunnel");
});

test('handler btn-stop-tunnel dùng safeReadJson(res) thay vì res.json() thô', () => {
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Thiếu await safeReadJson(res)');
  assert.ok(!/await\s+res\.json\(\)/.test(handlerSrc), 'Vẫn còn gọi res.json() trực tiếp');
});

test('handler btn-stop-tunnel báo lỗi khi !res.ok thay vì return im lặng', () => {
  assert.ok(handlerSrc.includes('!res.ok'), 'Thiếu kiểm tra !res.ok');
  assert.ok(handlerSrc.includes('data?.error'), 'Thiếu lấy data?.error để hiển thị');
  assert.ok(!/if\s*\(\s*!res\.ok\s*\)\s*return\s*;/.test(handlerSrc), 'Vẫn return im lặng khi !res.ok');
});

test('handler btn-stop-tunnel bắt exception mạng bằng err?.message', () => {
  assert.ok(handlerSrc.includes('err?.message'), 'Thiếu err?.message trong catch');
});

test('safeReadJson vẫn được định nghĩa trong public/app.js', () => {
  assert.ok(
    src.includes('async function safeReadJson(res)'),
    'Hàm safeReadJson(res) không còn tồn tại'
  );
});
