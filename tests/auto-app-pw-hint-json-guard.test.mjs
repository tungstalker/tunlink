import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Đọc tĩnh source — KHÔNG dùng process.cwd(), KHÔNG dùng vm/eval/new Function
const src = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'),
  'utf8'
);

const start = src.indexOf("document.getElementById('btn-show-pw-hint')?.addEventListener('click'");
const end = src.indexOf("document.getElementById('btn-login-2fa-back')", start);

 test('handler btn-show-pw-hint tồn tại và cắt được đoạn mã', () => {
  assert.ok(start >= 0, 'Không tìm thấy handler btn-show-pw-hint trong public/app.js');
  assert.ok(end > start, 'Không tìm thấy mốc btn-login-2fa-back sau handler btn-show-pw-hint');
});

const handlerSrc = src.slice(start, end);

test('btn-show-pw-hint dùng safeReadJson(res) thay cho await res.json()', () => {
  assert.match(handlerSrc, /await\s+safeReadJson\(res\)/, 'Thiếu await safeReadJson(res)');
  assert.doesNotMatch(handlerSrc, /await\s+res\.json\(\)/, 'Vẫn còn await res.json() — có thể throw khi body không phải JSON');
});

test('btn-show-pw-hint guard !res.ok || !data', () => {
  assert.match(handlerSrc, /!res\.ok\s*\|\|\s*!data/, 'Thiếu guard !res.ok || !data');
});

test('btn-show-pw-hint dùng optional chaining data?.error', () => {
  assert.match(handlerSrc, /data\?\.error/, 'Thiếu data?.error khi data có thể là null');
});

test('safeReadJson helper vẫn được định nghĩa trong public/app.js', () => {
  assert.match(src, /function\s+safeReadJson\s*\(/, 'Không tìm thấy định nghĩa safeReadJson');
});
