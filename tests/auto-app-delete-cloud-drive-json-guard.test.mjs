import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection only: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appJsPath, 'utf8');

const START_MARK = 'window.deleteCloudDrive = async function';
const END_MARK = 'async function browseCloudCurrent(';

function sliceDeleteCloudDriveHandler(src) {
  const start = src.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy window.deleteCloudDrive trong public/app.js');
  const end = src.indexOf(END_MARK, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc "async function browseCloudCurrent("');
  return src.slice(start, end);
}

test('window.deleteCloudDrive bọc try/catch quanh fetch', () => {
  const handlerSrc = sliceDeleteCloudDriveHandler(appSrc);
  assert.ok(handlerSrc.includes('try {'), 'Handler phải có khối try {');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'Handler phải có khối } catch (err) {');
});

test('window.deleteCloudDrive dùng safeReadJson thay cho await res.json()', () => {
  const handlerSrc = sliceDeleteCloudDriveHandler(appSrc);
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Handler phải dùng await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Handler không được dùng await res.json() trần');
});

test('window.deleteCloudDrive guard !res.ok || !data và hiển thị data?.error', () => {
  const handlerSrc = sliceDeleteCloudDriveHandler(appSrc);
  assert.ok(handlerSrc.includes('!res.ok || !data'), 'Handler phải kiểm tra !res.ok || !data');
  assert.ok(handlerSrc.includes('data?.error'), 'Handler phải dùng data?.error cho thông báo lỗi');
});

test('window.deleteCloudDrive báo lỗi thân thiện từ err?.message', () => {
  const handlerSrc = sliceDeleteCloudDriveHandler(appSrc);
  assert.ok(handlerSrc.includes('err?.message'), 'Handler phải dùng err?.message trong catch');
  assert.ok(handlerSrc.includes('Lỗi gỡ ổ Cloud'), 'Handler phải có thông báo lỗi gỡ ổ Cloud');
});
