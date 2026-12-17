import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no new Function, no eval, no vm, no cwd.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appJsPath, 'utf8');

const START_MARK = 'window.deleteNasDropFolderUi = async function';
const END_MARK = 'async function uploadFilesToNasChunked()';

function extractHandler(src) {
  const start = src.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy window.deleteNasDropFolderUi trong public/app.js');
  const end = src.indexOf(END_MARK, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc "async function uploadFilesToNasChunked()"');
  return src.slice(start, end);
}

const handlerSrc = extractHandler(appSrc);

test('deleteNasDropFolderUi vẫn giữ bước xác nhận trước khi xóa', () => {
  assert.ok(handlerSrc.includes('if (!confirm('), 'Handler phải giữ confirm() trước khi gọi DELETE');
});

test('deleteNasDropFolderUi bọc fetch trong try/catch', () => {
  assert.ok(handlerSrc.includes('try {'), 'Handler phải có "try {"');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'Handler phải có "} catch (err) {"');
});

test('deleteNasDropFolderUi dùng safeReadJson thay cho res.json()', () => {
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Handler phải dùng "await safeReadJson(res)"');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Handler không được dùng "await res.json()" trực tiếp');
});

test('deleteNasDropFolderUi chỉ coi là thành công khi res.ok && data', () => {
  assert.ok(handlerSrc.includes('res.ok && data'), 'Handler phải kiểm tra "res.ok && data"');
});

test('deleteNasDropFolderUi đọc lỗi an toàn bằng data?.error', () => {
  assert.ok(handlerSrc.includes('data?.error'), 'Handler phải dùng "data?.error" thay cho "data.error"');
});

test('deleteNasDropFolderUi báo lỗi an toàn từ err?.message', () => {
  assert.ok(handlerSrc.includes('err?.message'), 'Handler phải dùng "err?.message" trong catch');
});
