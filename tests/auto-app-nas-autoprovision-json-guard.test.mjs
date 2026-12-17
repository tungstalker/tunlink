import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection only: no dynamic code execution, no process.cwd().
const appPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START_MARK = "document.getElementById('btn-nas-autoprovision')?.addEventListener('click'";
const END_MARK = "document.getElementById('btn-nas-sync-swarm')";

function extractAutoprovisionHandler() {
  const start = appSrc.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy handler btn-nas-autoprovision trong public/app.js');
  const end = appSrc.indexOf(END_MARK, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc btn-nas-sync-swarm sau handler btn-nas-autoprovision');
  return appSrc.slice(start, end);
}

test('btn-nas-autoprovision: fetch được bọc trong try/catch', () => {
  const handlerSrc = extractAutoprovisionHandler();
  assert.ok(handlerSrc.includes('try {'), 'Handler phải có khối `try {`');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'Handler phải có khối `} catch (err) {`');
  assert.ok(handlerSrc.includes('err?.message'), 'Catch phải dùng `err?.message` an toàn');
});

test('btn-nas-autoprovision: dùng safeReadJson thay cho res.json()', () => {
  const handlerSrc = extractAutoprovisionHandler();
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Handler phải parse JSON bằng `await safeReadJson(res)`');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Handler không được dùng `await res.json()` trần');
});

test('btn-nas-autoprovision: guard res.ok && data và data?.error', () => {
  const handlerSrc = extractAutoprovisionHandler();
  assert.ok(handlerSrc.includes('res.ok && data'), 'Handler phải kiểm tra `res.ok && data` trước khi dùng data');
  assert.ok(handlerSrc.includes('data?.error'), 'Nhánh lỗi phải dùng optional chaining `data?.error`');
});
