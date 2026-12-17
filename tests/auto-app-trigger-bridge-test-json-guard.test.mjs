import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no eval / new Function / vm / process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START_MARK = 'async function triggerBridgeTest(';
const END_MARK = "document.getElementById('btn-cb-tg-pair')";

function extractTriggerBridgeTest(source) {
  const start = source.indexOf(START_MARK);
  assert.ok(start >= 0, 'Không tìm thấy hàm triggerBridgeTest trong public/app.js');
  const end = source.indexOf(END_MARK, start);
  assert.ok(end > start, 'Không tìm thấy mốc kết thúc btn-cb-tg-pair sau triggerBridgeTest');
  return source.slice(start, end);
}

test('triggerBridgeTest bọc toàn bộ fetch trong try/catch', () => {
  const handlerSrc = extractTriggerBridgeTest(appSrc);
  assert.ok(handlerSrc.includes('try {'), 'triggerBridgeTest phải mở khối try {');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'triggerBridgeTest phải có } catch (err) {');
  assert.ok(handlerSrc.includes('err?.message'), 'catch phải dùng err?.message an toàn');
});

test('triggerBridgeTest dùng safeReadJson thay cho await res.json()', () => {
  const handlerSrc = extractTriggerBridgeTest(appSrc);
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Phải parse JSON bằng await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Không được dùng await res.json() trong triggerBridgeTest');
});

test('triggerBridgeTest dùng optional chaining và guard res.ok && data', () => {
  const handlerSrc = extractTriggerBridgeTest(appSrc);
  assert.ok(handlerSrc.includes('data?.chatBridge'), 'Phải kiểm tra data?.chatBridge');
  assert.ok(handlerSrc.includes('res.ok && data'), 'Phải kiểm tra res.ok && data trước khi hiển thị thành công');
  assert.ok(handlerSrc.includes('data?.error'), 'Phải dùng data?.error khi báo lỗi');
});

test('safeReadJson helper vẫn tồn tại trong public/app.js', () => {
  assert.ok(appSrc.includes('safeReadJson'), 'public/app.js phải định nghĩa/sử dụng safeReadJson');
});
