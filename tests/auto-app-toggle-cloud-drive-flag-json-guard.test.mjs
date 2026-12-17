import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY — no dynamic code execution, no process.cwd().
const APP_JS_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'public',
  'app.js'
);

const START_MARKER = 'window.toggleCloudDriveFlag = async function';
const END_MARKER = 'window.deleteCloudDrive';

function readHandlerSource() {
  const src = readFileSync(APP_JS_PATH, 'utf8');
  const start = src.indexOf(START_MARKER);
  assert.notEqual(start, -1, 'public/app.js phải định nghĩa window.toggleCloudDriveFlag');
  const end = src.indexOf(END_MARKER, start);
  assert.notEqual(end, -1, 'public/app.js phải có window.deleteCloudDrive sau toggleCloudDriveFlag để cắt phạm vi handler');
  return src.slice(start, end);
}

test('toggleCloudDriveFlag: không dùng await res.json() trực tiếp', () => {
  const handlerSrc = readHandlerSource();
  assert.ok(
    !handlerSrc.includes('await res.json()'),
    'Handler không được gọi await res.json() vì response có thể không phải JSON'
  );
});

test('toggleCloudDriveFlag: dùng safeReadJson(res) để parse JSON an toàn', () => {
  const handlerSrc = readHandlerSource();
  assert.ok(
    handlerSrc.includes('await safeReadJson(res)'),
    'Handler phải parse response bằng await safeReadJson(res)'
  );
});

test('toggleCloudDriveFlag: guard !res.ok || !data và hiển thị data?.error', () => {
  const handlerSrc = readHandlerSource();
  assert.ok(
    handlerSrc.includes('!res.ok || !data'),
    'Handler phải guard cả HTTP lỗi lẫn body rỗng (!res.ok || !data)'
  );
  assert.ok(
    handlerSrc.includes('data?.error'),
    'Handler phải dùng data?.error khi báo lỗi cho người dùng'
  );
});

test('toggleCloudDriveFlag: bọc try/catch và báo lỗi qua err?.message', () => {
  const handlerSrc = readHandlerSource();
  assert.ok(handlerSrc.includes('try {'), 'Handler phải được bọc trong try {');
  assert.ok(
    handlerSrc.includes('} catch (err) {'),
    'Handler phải có } catch (err) { để bắt lỗi fetch/parse'
  );
  assert.ok(
    handlerSrc.includes('err?.message'),
    'Handler phải dùng err?.message khi báo lỗi'
  );
});

test('toggleCloudDriveFlag: vẫn cập nhật cloudHub và toast thành công', () => {
  const handlerSrc = readHandlerSource();
  assert.ok(handlerSrc.includes('meshData.cloudHub = data.cloudHub'), 'Phải cập nhật meshData.cloudHub');
  assert.ok(handlerSrc.includes("lastCloudHubFp = '';"), 'Phải reset lastCloudHubFp');
  assert.ok(handlerSrc.includes('renderCloudHub();'), 'Phải gọi renderCloudHub()');
  assert.ok(
    handlerSrc.includes('Đã cập nhật quyền ổ Cloud!'),
    'Phải giữ toast thành công hiện có'
  );
});
