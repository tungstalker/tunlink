import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'),
  'utf8'
);

const start = src.indexOf("document.getElementById('btn-2fa-disable')?.addEventListener('click'");
const end = src.indexOf('// Swarm Invite Codes & Pairing Password Management', start);

function getHandlerSrc() {
  assert.ok(start >= 0, 'Không tìm thấy handler btn-2fa-disable trong public/app.js');
  assert.ok(end > start, 'Không tìm thấy mốc kết thúc handler (// Swarm Invite Codes & Pairing Password Management)');
  return src.slice(start, end);
}

test('btn-2fa-disable dùng safeReadJson(res) thay cho await res.json()', () => {
  const handlerSrc = getHandlerSrc();
  assert.match(handlerSrc, /await safeReadJson\(res\)/, 'Thiếu await safeReadJson(res)');
  assert.ok(
    !handlerSrc.includes('await res.json()'),
    'Handler vẫn còn await res.json() — có thể ném SyntaxError khi body rỗng/không phải JSON'
  );
});

test('btn-2fa-disable có guard !data trước khi đọc data.ok', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(
    handlerSrc.includes('!res.ok || !data || !data.ok'),
    'Thiếu guard `!data` trong điều kiện kiểm tra phản hồi'
  );
});

test('btn-2fa-disable dùng optional chaining cho data?.error và err?.message', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(handlerSrc.includes('data?.error'), 'Thiếu `data?.error` khi hiển thị lỗi API');
  assert.ok(handlerSrc.includes('err?.message'), 'Thiếu `err?.message` trong khối catch');
});

test('btn-2fa-disable giữ nguyên finally giải phóng nút', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(handlerSrc.includes('} finally {'), 'Thiếu khối finally');
  assert.ok(handlerSrc.includes('btn.disabled = false;'), 'finally không khôi phục btn.disabled');
});
