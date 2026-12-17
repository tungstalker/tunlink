import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Đọc tĩnh nguồn — KHÔNG dùng process.cwd(), KHÔNG dùng vm/eval/new Function
const src = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'),
  'utf8'
);

const start = src.indexOf("document.getElementById('btn-quick-tunnel').addEventListener('click'");
const end = src.indexOf("document.getElementById('btn-stop-tunnel')", start);
const handlerSrc = start >= 0 && end > start ? src.slice(start, end) : '';

test('btn-quick-tunnel handler tồn tại và được cắt đúng đoạn', () => {
  assert.ok(start >= 0, 'Không tìm thấy handler btn-quick-tunnel trong public/app.js');
  assert.ok(end > start, 'Không tìm thấy mốc btn-stop-tunnel phía sau handler btn-quick-tunnel');
  assert.ok(handlerSrc.includes('finally {'), 'Đoạn cắt phải chứa khối finally');
});

test('btn-quick-tunnel dùng safeReadJson thay cho res.json()', () => {
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Thiếu `await safeReadJson(res)`');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Vẫn còn `await res.json()` — phải dùng safeReadJson(res)');
});

test('btn-quick-tunnel có guard !res.ok || !data || !data.ok và optional chaining', () => {
  assert.ok(
    handlerSrc.includes('!res.ok || !data || !data.ok'),
    'Thiếu guard `!res.ok || !data || !data.ok`'
  );
  assert.ok(handlerSrc.includes('data?.error'), 'Thiếu `data?.error`');
  assert.ok(handlerSrc.includes('data?.remote?.lastError'), 'Thiếu `data?.remote?.lastError`');
});

test('btn-quick-tunnel có catch (err) + err?.message và finally khôi phục nút', () => {
  assert.ok(/try\s*\{/.test(handlerSrc), 'Thiếu khối `try {`');
  assert.ok(/catch\s*\(err\)/.test(handlerSrc), 'Thiếu khối `catch (err)`');
  assert.ok(handlerSrc.includes('err?.message'), 'Thiếu `err?.message` trong catch');
  assert.ok(/finally\s*\{/.test(handlerSrc), 'Thiếu khối `finally {`');
  assert.ok(handlerSrc.includes("btn.disabled = false"), 'finally phải khôi phục btn.disabled = false');
  assert.ok(handlerSrc.includes("btn.textContent = '🚀 Quick Tunnel miễn phí'"), 'finally phải khôi phục nhãn nút');
});

test('catch xuất hiện trước finally trong handler', () => {
  const catchAt = handlerSrc.indexOf('catch (err)');
  const finallyAt = handlerSrc.indexOf('finally {');
  assert.ok(catchAt >= 0 && finallyAt > catchAt, 'Thứ tự try/catch/finally không hợp lệ');
});
