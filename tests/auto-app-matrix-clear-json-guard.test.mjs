import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START_MARK = "document.getElementById('btn-matrix-clear')?.addEventListener('click'";
const END_MARK = "document.getElementById('btn-side-matrix-clear')";

function extractMatrixClearHandler() {
  const start = appSrc.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy handler btn-matrix-clear trong public/app.js');
  const end = appSrc.indexOf(END_MARK, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc btn-side-matrix-clear sau handler btn-matrix-clear');
  return appSrc.slice(start, end);
}

test('btn-matrix-clear handler bọc try/catch quanh fetch', () => {
  const handlerSrc = extractMatrixClearHandler();
  assert.ok(handlerSrc.includes('try {'), 'handler phải bắt đầu bằng khối try {');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'handler phải có khối } catch (err) {');
  assert.ok(handlerSrc.includes('err?.message'), 'catch phải dùng err?.message để an toàn khi err null/undefined');
});

test('btn-matrix-clear handler dùng safeReadJson thay cho res.json()', () => {
  const handlerSrc = extractMatrixClearHandler();
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'handler phải dùng await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'handler không được gọi await res.json() trực tiếp');
});

test('btn-matrix-clear handler kiểm tra !res.ok || !data và báo lỗi thân thiện', () => {
  const handlerSrc = extractMatrixClearHandler();
  assert.ok(handlerSrc.includes('!res.ok || !data'), 'handler phải kiểm tra !res.ok || !data');
  assert.ok(handlerSrc.includes('data?.error'), 'handler phải dùng data?.error làm thông báo lỗi ưu tiên');
  assert.ok(handlerSrc.includes('showToast('), 'handler phải thông báo cho người dùng qua showToast');
});

test('btn-matrix-clear handler vẫn gọi đúng API và render bản đồ ma trận', () => {
  const handlerSrc = extractMatrixClearHandler();
  assert.ok(handlerSrc.includes("fetch('/api/matrix/clear'"), 'handler vẫn phải gọi POST /api/matrix/clear');
  assert.ok(handlerSrc.includes('renderAiMatrix(data.liveMatrix)'), 'handler vẫn phải renderAiMatrix(data.liveMatrix) khi thành công');
});
