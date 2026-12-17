import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = "document.getElementById('cloud-add-drive-form')?.addEventListener('submit'";
const END = 'window.toggleCloudDriveFlag';

function getHandlerSrc() {
  const start = src.indexOf(START);
  assert.notEqual(start, -1, 'missing cloud-add-drive-form submit handler in public/app.js');
  const end = src.indexOf(END, start);
  assert.notEqual(end, -1, 'missing window.toggleCloudDriveFlag boundary after handler');
  return src.slice(start, end);
}

test('cloud-add-drive-form: fetch + JSON parse nằm trong try/catch', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(handlerSrc.includes('try {'), 'handler phải bọc `try {`');
  const tryIdx = handlerSrc.indexOf('try {');
  const fetchIdx = handlerSrc.indexOf("fetch('/api/cloud/drives'");
  assert.ok(fetchIdx !== -1, 'handler phải gọi fetch /api/cloud/drives');
  assert.ok(fetchIdx > tryIdx, 'fetch phải nằm bên trong khối try');
  assert.match(handlerSrc, /catch\s*\(\s*err\s*\)\s*\{/, 'handler phải có catch (err)');
});

test('cloud-add-drive-form: dùng safeReadJson(res) thay cho res.json()', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'phải dùng `await safeReadJson(res)`');
  assert.ok(!handlerSrc.includes('await res.json()'), 'không được dùng `await res.json()` trong handler này');
});

test('cloud-add-drive-form: guard res.ok && data và fallback thông báo lỗi an toàn', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(handlerSrc.includes('if (res.ok && data)'), 'phải guard `res.ok && data`');
  assert.ok(handlerSrc.includes('data?.error'), 'phải dùng optional chaining `data?.error`');
  assert.ok(!handlerSrc.includes('${data.error}'), 'không được truy cập `data.error` trực tiếp');
  assert.ok(handlerSrc.includes('err?.message'), 'khối catch phải dùng `err?.message`');
  assert.ok(handlerSrc.includes('Không thể gắn ổ Cloud'), 'phải có thông báo fallback khi thiếu dữ liệu');
});
