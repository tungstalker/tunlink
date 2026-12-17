import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection only: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = readFileSync(join(repoRoot, 'public', 'app.js'), 'utf8');

const START = "document.getElementById('btn-nas-test-form')?.addEventListener('click'";
const END = 'window.testSavedNasDrive';

function handlerSource() {
  const start = appSrc.indexOf(START);
  assert.notEqual(start, -1, 'Không tìm thấy handler btn-nas-test-form trong public/app.js');
  const end = appSrc.indexOf(END, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc window.testSavedNasDrive');
  return appSrc.slice(start, end);
}

test('btn-nas-test-form: fetch được bọc trong try/catch an toàn', () => {
  const handlerSrc = handlerSource();
  assert.ok(handlerSrc.includes('try {'), 'handler phải có khối "try {"');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'handler phải có khối "} catch (err) {"');
  assert.ok(handlerSrc.includes('err?.message'), 'catch phải dùng err?.message thay cho err.message');
});

test('btn-nas-test-form: dùng safeReadJson thay cho res.json() trực tiếp', () => {
  const handlerSrc = handlerSource();
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'handler phải gọi "await safeReadJson(res)"');
  assert.ok(!handlerSrc.includes('await res.json()'), 'handler không được gọi "await res.json()" trực tiếp');
});

test('btn-nas-test-form: guard data null và dùng data?.error', () => {
  const handlerSrc = handlerSource();
  assert.ok(handlerSrc.includes('res.ok && data && data.ok'), 'phải kiểm tra "res.ok && data && data.ok"');
  assert.ok(handlerSrc.includes('data?.error'), 'phải dùng "data?.error" khi hiển thị lỗi');
});
