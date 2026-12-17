import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = 'window.generateSkillSuggestions = async function';
const END = 'window.approveSkillSuggestion';

function handlerSlice() {
  const start = src.indexOf(START);
  assert.notEqual(start, -1, 'Không tìm thấy window.generateSkillSuggestions trong public/app.js');
  const end = src.indexOf(END, start + START.length);
  assert.notEqual(end, -1, 'Không tìm thấy mốc window.approveSkillSuggestion sau handler');
  const slice = src.slice(start, end);
  assert.ok(slice.length > 0 && slice.length < 4000, 'Slice handler bất thường: ' + slice.length);
  return slice;
}

test('generateSkillSuggestions parse JSON an toàn bằng safeReadJson(res)', () => {
  const slice = handlerSlice();
  assert.ok(slice.includes('safeReadJson(res)'), 'Handler phải dùng safeReadJson(res)');
  assert.ok(!/await\s+res\.json\(\s*\)/.test(slice), 'Handler không được dùng bare await res.json()');
});

test('generateSkillSuggestions bọc try/catch và không ném lỗi ra ngoài', () => {
  const slice = handlerSlice();
  assert.ok(slice.includes('try {'), 'Thiếu khối try {');
  assert.ok(slice.includes('catch (err)'), 'Thiếu khối catch (err)');
  const catchIdx = slice.indexOf('catch (err)');
  const catchBlock = slice.slice(catchIdx);
  assert.ok(catchBlock.includes('showToast('), 'catch (err) phải gọi showToast');
  assert.ok(catchBlock.includes('err?.message'), 'catch (err) phải dùng err?.message an toàn');
});

test('generateSkillSuggestions dùng optional chaining và báo kèm mã HTTP', () => {
  const slice = handlerSlice();
  assert.ok(slice.includes('res.ok && data?.ok'), 'Thiếu điều kiện res.ok && data?.ok');
  assert.ok(slice.includes('data?.error'), 'Thiếu data?.error khi hiển thị lỗi');
  assert.ok(slice.includes('HTTP ${res.status}'), 'Thiếu mã HTTP ${res.status} trong thông báo lỗi');
});

test('generateSkillSuggestions vẫn refreshMemoryRagUi(true) khi thành công', () => {
  const slice = handlerSlice();
  assert.ok(slice.includes('refreshMemoryRagUi(true)'), 'Thiếu refreshMemoryRagUi(true)');
  assert.ok(slice.includes('/api/skills/suggestions/generate'), 'Endpoint trích xuất đề xuất bị thay đổi');
});
