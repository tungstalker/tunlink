import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Đọc tĩnh file nguồn — KHÔNG dùng process.cwd(), KHÔNG dùng vm/eval/new Function
const src = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'),
  'utf8'
);

const start = src.indexOf("document.getElementById('change-web-password-form')?.addEventListener('submit'");
const end = src.indexOf("document.getElementById('btn-request-human-reset')", start);

test('handler change-web-password-form tồn tại và có mốc kết thúc', () => {
  assert.ok(start >= 0, 'Không tìm thấy handler change-web-password-form trong public/app.js');
  assert.ok(end > start, 'Không tìm thấy mốc kết thúc btn-request-human-reset sau handler');
});

test('change-web-password-form dùng safeReadJson + guard !data + catch(err)', () => {
  const handlerSrc = src.slice(start, end);

  // Cấu trúc try/catch/finally
  assert.match(handlerSrc, /try\s*\{/);
  assert.match(handlerSrc, /catch\s*\(err\)/);
  assert.match(handlerSrc, /finally\s*\{/);

  // Parse JSON an toàn
  assert.match(handlerSrc, /await safeReadJson\(res\)/);
  assert.ok(
    !handlerSrc.includes('await res.json()'),
    'Handler vẫn còn `await res.json()` — có thể ném lỗi khi body không phải JSON'
  );

  // Guard response rỗng/lỗi
  assert.match(handlerSrc, /!res\.ok \|\| !data/);
  assert.match(handlerSrc, /data\?\.error/);

  // Thông báo lỗi từ exception
  assert.match(handlerSrc, /err\?\.message/);

  // finally vẫn reset nút
  assert.match(handlerSrc, /finally\s*\{[\s\S]*btn\.disabled = false;[\s\S]*\}/);
});
