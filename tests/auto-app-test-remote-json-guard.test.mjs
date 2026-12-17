import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Đọc tĩnh source (KHÔNG dùng process.cwd(), KHÔNG dùng vm/eval/new Function)
const src = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'),
  'utf8'
);

const start = src.indexOf("document.getElementById('btn-test-remote').addEventListener('click'");
const end = src.indexOf("document.getElementById('btn-header-guide')", start);
const handlerSrc = start >= 0 && end > start ? src.slice(start, end) : '';

test('btn-test-remote: tìm được đoạn handler trong public/app.js', () => {
  assert.ok(start >= 0, 'Không tìm thấy handler btn-test-remote trong public/app.js');
  assert.ok(end > start, 'Không tìm thấy mốc kết thúc btn-header-guide sau handler btn-test-remote');
  assert.ok(handlerSrc.length > 0, 'Đoạn handler rỗng');
});

test('btn-test-remote: dùng safeReadJson thay cho res.json()', () => {
  assert.match(handlerSrc, /await\s+safeReadJson\(res\)/, 'Thiếu await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Vẫn còn await res.json() không an toàn');
});

test('btn-test-remote: có try/catch/finally đầy đủ', () => {
  assert.match(handlerSrc, /try\s*\{/);
  assert.match(handlerSrc, /catch\s*\(err\)/);
  assert.match(handlerSrc, /finally\s*\{/);
});

test('btn-test-remote: guard !data và optional chaining an toàn', () => {
  assert.match(handlerSrc, /!res\.ok\s*\|\|\s*!data/, 'Thiếu guard !res.ok || !data');
  assert.match(handlerSrc, /data\?\.error/, 'Thiếu data?.error');
  assert.match(handlerSrc, /err\?\.message/, 'Thiếu err?.message');
});

test('btn-test-remote: safeReadJson phải tồn tại trong app.js', () => {
  assert.match(src, /async\s+function\s+safeReadJson\s*\(\s*res\s*\)/, 'Thiếu định nghĩa safeReadJson(res)');
});

test('btn-test-remote: không đọc trực tiếp data.error / data.nodeName khi data có thể null', () => {
  assert.ok(
    !/showToast\(`❌ \$\{data\.error\}`\)/.test(handlerSrc),
    'Vẫn dùng data.error trực tiếp (crash khi data === null)'
  );
});
