import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'),
  'utf8'
);

const start = src.indexOf("document.getElementById('btn-autopush-now')?.addEventListener('click'");
const end = src.indexOf('async function rotateVerifiedOwnPin(', start);
const handlerSrc = src.slice(start, end);

test('btn-autopush-now handler tồn tại trong public/app.js', () => {
  assert.ok(start >= 0, 'không tìm thấy handler btn-autopush-now');
  assert.ok(end > start, 'không tìm thấy mốc kết thúc rotateVerifiedOwnPin');
  assert.ok(handlerSrc.length > 0, 'handlerSrc rỗng');
});

test('btn-autopush-now dùng safeReadJson thay cho res.json()', () => {
  assert.ok(
    handlerSrc.includes('await safeReadJson(res)'),
    'handler phải gọi await safeReadJson(res)'
  );
  assert.ok(
    !handlerSrc.includes('await res.json()'),
    'handler vẫn còn await res.json() — có thể ném SyntaxError khi response không phải JSON'
  );
});

test('btn-autopush-now có guard !res.ok || !data', () => {
  assert.ok(
    handlerSrc.includes('!res.ok || !data'),
    'thiếu guard !res.ok || !data'
  );
});

test('btn-autopush-now dùng optional chaining an toàn', () => {
  assert.ok(handlerSrc.includes('data?.error'), 'thiếu data?.error');
  assert.ok(handlerSrc.includes('err?.message'), 'thiếu err?.message');
});

test('btn-autopush-now giữ finally để mở lại nút', () => {
  assert.ok(handlerSrc.includes('finally'), 'thiếu khối finally');
  assert.ok(handlerSrc.includes('btn.disabled = false'), 'finally không bật lại btn.disabled');
});

test('safeReadJson vẫn được định nghĩa trong public/app.js', () => {
  assert.ok(
    src.includes('async function safeReadJson(res)'),
    'hàm tiện ích safeReadJson(res) không còn tồn tại'
  );
});
