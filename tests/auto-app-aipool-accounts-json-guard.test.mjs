import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_JS = path.resolve(__dirname, '..', 'public', 'app.js');
const src = fs.readFileSync(APP_JS, 'utf8');

// STATIC ASSERTIONS ONLY: tách 3 đoạn theo mốc chuỗi duy nhất.
// KHÔNG chạy DOM handler trong Node, KHÔNG dùng eval / new Function / import public/app.js.
//
// Khắc phục lỗi vòng trước: đoạn kiểm tra trước đây cắt từ `const res = await fetch`
// nên mất `try {` (nằm NGAY TRƯỚC fetch) => /try\s*\{/ không khớp.
// Nay bắt đầu từ `try {` bao quanh fetch và kết thúc sau `catch (err)`.
function blockFor(marker, label) {
  const idx = src.indexOf(marker);
  assert.ok(idx >= 0, `[${label}] Thiếu mốc trong public/app.js: ${marker}`);

  const fetchStart = src.lastIndexOf('const res = await fetch', idx);
  assert.ok(fetchStart >= 0, `[${label}] Không tìm thấy fetch trước mốc: ${marker}`);
  assert.ok(idx - fetchStart < 2500, `[${label}] Lời gọi fetch cách mốc quá xa: ${marker}`);

  const tryStart = src.lastIndexOf('try {', fetchStart);
  assert.ok(tryStart >= 0 && fetchStart - tryStart < 400, `[${label}] fetch không được bọc trong try { }`);

  const catchStart = src.indexOf('catch (err)', idx);
  assert.ok(catchStart >= 0 && catchStart - idx < 900, `[${label}] Thiếu catch (err) sau mốc: ${marker}`);

  return {
    label,
    whole: src.slice(tryStart, catchStart + 400),
    tryBlock: src.slice(tryStart, catchStart)
  };
}

test('aipool-account-form: safeReadJson + try/catch, không còn res.json() trần', () => {
  const b = blockFor('Lỗi thêm tài khoản', 'aipool-account-form');
  assert.match(b.whole, /try\s*\{/);
  assert.match(b.whole, /catch\s*\(\s*err\s*\)/);
  assert.match(b.tryBlock, /await safeReadJson\(res\)/);
  assert.doesNotMatch(b.tryBlock, /await res\.json\(\)/);
  assert.match(b.tryBlock, /data\?\.error/);
  assert.match(b.tryBlock, /!res\.ok \|\| !data/);
});

test('loginCliAccount: res.ok && data + safeReadJson + try/catch', () => {
  const b = blockFor('Không mở được cửa sổ đăng nhập', 'loginCliAccount');
  assert.match(b.whole, /try\s*\{/);
  assert.match(b.whole, /catch\s*\(\s*err\s*\)/);
  assert.match(b.tryBlock, /await safeReadJson\(res\)/);
  assert.doesNotMatch(b.tryBlock, /await res\.json\(\)/);
  assert.match(b.tryBlock, /res\.ok && data/);
  assert.match(b.whole, /data\?\.error/);
});

test('changeCliAccountPassword: safeReadJson + try/catch', () => {
  const b = blockFor('Lỗi đổi mật khẩu', 'changeCliAccountPassword');
  assert.match(b.whole, /try\s*\{/);
  assert.match(b.whole, /catch\s*\(\s*err\s*\)/);
  assert.match(b.tryBlock, /await safeReadJson\(res\)/);
  assert.doesNotMatch(b.tryBlock, /await res\.json\(\)/);
  assert.match(b.tryBlock, /data\?\.error/);
  assert.match(b.tryBlock, /!res\.ok \|\| !data/);
});

test('safeReadJson vẫn được định nghĩa và dùng >= 3 lần cho res', () => {
  assert.match(src, /async function safeReadJson\(res\)/);
  const n = (src.match(/await safeReadJson\(res\)/g) || []).length;
  assert.ok(n >= 3, `Kỳ vọng >= 3 lời gọi safeReadJson(res), thực tế ${n}`);
});
