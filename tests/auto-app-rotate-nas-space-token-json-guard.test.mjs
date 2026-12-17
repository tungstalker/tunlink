import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');
const appJsSrc = readFileSync(appJsPath, 'utf8');

const START_MARKER = 'window.rotateNasSpaceToken = async function';
const END_MARKER = 'window.deleteNasSpace';

function extractHandlerSrc(src) {
  const start = src.indexOf(START_MARKER);
  assert.notEqual(start, -1, 'Không tìm thấy window.rotateNasSpaceToken trong public/app.js');
  const end = src.indexOf(END_MARKER, start + START_MARKER.length);
  assert.notEqual(end, -1, 'Không tìm thấy mốc window.deleteNasSpace sau handler rotateNasSpaceToken');
  return src.slice(start, end);
}

const handlerSrc = extractHandlerSrc(appJsSrc);

test('rotateNasSpaceToken: handler được tìm thấy và không rỗng', () => {
  assert.ok(handlerSrc.length > 0, 'handlerSrc phải có nội dung');
  assert.ok(handlerSrc.includes('/rotate-token'), 'handler phải gọi endpoint rotate-token');
});

test('rotateNasSpaceToken: có khối try/catch bao quanh fetch + parse JSON', () => {
  assert.ok(handlerSrc.includes('try {'), 'handler phải có `try {`');
  assert.ok(
    /\}\s*catch\s*\(\s*err\s*\)\s*\{/.test(handlerSrc),
    'handler phải có `} catch (err) {`'
  );
  assert.ok(handlerSrc.includes('err?.message'), 'catch phải dùng err?.message an toàn');
});

test('rotateNasSpaceToken: dùng safeReadJson(res) thay cho await res.json()', () => {
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'handler phải dùng `await safeReadJson(res)`');
  assert.ok(
    !handlerSrc.includes('await res.json()'),
    'handler không được dùng `await res.json()` (dễ throw khi response không phải JSON)'
  );
});

test('rotateNasSpaceToken: guard res.ok && data và fallback data?.error', () => {
  assert.ok(handlerSrc.includes('res.ok && data'), 'handler phải kiểm tra `res.ok && data`');
  assert.ok(handlerSrc.includes('data?.error'), 'nhánh lỗi phải dùng optional chaining `data?.error`');
  assert.ok(
    handlerSrc.includes('Không thể xoay vòng NAS Token'),
    'phải có thông báo fallback tiếng Việt khi không có data/error'
  );
});
