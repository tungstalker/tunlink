import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const APP_JS = join(ROOT, 'public', 'app.js');

const START_MARK = "document.getElementById('join-mode-direct')?.addEventListener('submit'";
const END_MARK = "document.getElementById('join-swarm-hub-url')?.addEventListener";

function readJoinModeDirectSlice() {
  const src = readFileSync(APP_JS, 'utf8');
  const start = src.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy handler submit của join-mode-direct trong public/app.js');
  const end = src.indexOf(END_MARK, start + START_MARK.length);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc (join-swarm-hub-url submit) trong public/app.js');
  const slice = src.slice(start, end);
  assert.ok(slice.length > 200, 'Đoạn mã handler join-mode-direct submit bị cắt ngắn bất thường');
  return slice;
}

test('join-mode-direct: đọc phản hồi bằng safeReadJson(res), không dùng await res.json() trần', () => {
  const slice = readJoinModeDirectSlice();
  assert.ok(slice.includes('safeReadJson(res)'), 'Phải dùng safeReadJson(res) thay cho res.json()');
  assert.ok(!slice.includes('await res.json()'), 'Không được dùng await res.json() trần (throw khi body không phải JSON)');
});

test('join-mode-direct: dùng optional chaining cho data?.error và data?.paired', () => {
  const slice = readJoinModeDirectSlice();
  assert.ok(slice.includes('data?.error'), 'Thiếu data?.error khi hiển thị lỗi từ server');
  assert.ok(!slice.includes('data.error ||'), 'Vẫn còn truy cập data.error không an toàn');
  assert.ok(slice.includes('data?.paired'), 'Thiếu data?.paired khi chọn thông báo toast');
  assert.ok(!slice.includes('showToast(data.paired'), 'Vẫn còn truy cập data.paired không an toàn');
});

test('join-mode-direct: thông báo lỗi fallback kèm mã HTTP', () => {
  const slice = readJoinModeDirectSlice();
  assert.ok(slice.includes('HTTP ${res.status}'), 'Thiếu mã HTTP trong thông báo lỗi ghép đôi');
});

test('join-mode-direct: catch guard dùng err?.message với fallback', () => {
  const slice = readJoinModeDirectSlice();
  assert.ok(slice.includes('err?.message'), 'Thiếu err?.message trong khối catch');
  assert.ok(!slice.includes('${err.message}'), 'Vẫn còn dùng ${err.message} không an toàn');
});

test('join-mode-direct: nút submit được mở lại sau khi hoàn tất', () => {
  const slice = readJoinModeDirectSlice();
  assert.ok(slice.includes('btn.disabled = false'), 'Thiếu btn.disabled = false (finally) để không kẹt nút');
});
