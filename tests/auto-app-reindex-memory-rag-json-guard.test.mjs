import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY — no dynamic evaluation, no cwd dependence.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_JS = path.join(HERE, '..', 'public', 'app.js');

const START = 'window.reindexMemoryRag = async function';
const END = 'window.searchMemoryRag';

const src = fs.readFileSync(APP_JS, 'utf8');

function reindexSlice() {
  const start = src.indexOf(START);
  assert.notEqual(start, -1, 'Không tìm thấy window.reindexMemoryRag trong public/app.js');
  const end = src.indexOf(END, start + START.length);
  assert.notEqual(end, -1, 'Không tìm thấy mốc window.searchMemoryRag sau reindexMemoryRag');
  const slice = src.slice(start, end);
  assert.ok(slice.length > 0 && slice.length < 4000, 'Khoanh vùng source của reindexMemoryRag bất thường');
  return slice;
}

test('reindexMemoryRag dùng safeReadJson(res) thay cho await res.json() trần', () => {
  const slice = reindexSlice();
  assert.match(slice, /safeReadJson\(res\)/, 'phải parse JSON bằng safeReadJson(res)');
  assert.ok(!slice.includes('await res.json()'), 'không được còn await res.json() trần (dễ throw khi body không phải JSON)');
});

test('reindexMemoryRag guard kết quả bằng optional chaining', () => {
  const slice = reindexSlice();
  assert.ok(slice.includes('res.ok && data?.ok'), 'phải kiểm tra res.ok && data?.ok');
  assert.ok(slice.includes('data?.error'), 'phải dùng data?.error khi hiển thị lỗi');
});

test('reindexMemoryRag có fallback HTTP status khi server không trả error', () => {
  const slice = reindexSlice();
  assert.ok(slice.includes('HTTP ${res.status}'), 'phải có fallback `HTTP ${res.status}`');
});

test('reindexMemoryRag bọc try/catch và báo lỗi qua showToast', () => {
  const slice = reindexSlice();
  assert.ok(slice.includes('try {'), 'phải có khối try {');
  const catchAt = slice.indexOf('catch (err)');
  assert.notEqual(catchAt, -1, 'phải có catch (err)');
  const tail = slice.slice(catchAt, catchAt + 400);
  assert.ok(tail.includes('showToast('), 'catch (err) phải gọi showToast');
  assert.ok(tail.includes('err?.message'), 'catch phải dùng err?.message an toàn');
});

test('reindexMemoryRag giữ nguyên hành vi thành công', () => {
  const slice = reindexSlice();
  assert.ok(slice.includes('refreshMemoryRagUi(true)'), 'phải giữ refreshMemoryRagUi(true)');
  assert.ok(slice.includes('/api/memory/reindex'), 'phải vẫn gọi endpoint /api/memory/reindex');
  assert.ok(slice.includes("method: 'POST'"), 'phải vẫn là POST');
  assert.ok(slice.includes('data.totalChunks'), 'phải vẫn báo số totalChunks');
});

test('bản thân test chỉ dùng static inspection (không eval/vm/cwd)', () => {
  const self = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const banned = ['new' + ' Function', 'ev' + 'al(', "require('" + 'vm' + "')", 'process.' + 'cwd()'];
  for (const token of banned) {
    assert.ok(!self.includes(token), 'test không được dùng ' + token);
  }
  assert.ok(self.includes('fileURLToPath'), 'phải định vị file bằng fileURLToPath');
});
