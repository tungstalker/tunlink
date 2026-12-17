import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = readFileSync(join(repoRoot, 'public', 'app.js'), 'utf8');

const START = "document.getElementById('nas-add-space-form')?.addEventListener('submit'";
const END = 'window.cycleNasSpaceScope';

function getHandlerSrc() {
  const start = appSrc.indexOf(START);
  assert.notEqual(start, -1, 'Không tìm thấy submit handler của #nas-add-space-form trong public/app.js');
  const end = appSrc.indexOf(END, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc window.cycleNasSpaceScope sau handler');
  return appSrc.slice(start, end);
}

test('nas-add-space-form: submit handler bọc try/catch quanh fetch', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(handlerSrc.includes('try {'), 'handler phải có khối "try {"');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'handler phải có khối "} catch (err) {"');
  assert.ok(handlerSrc.includes('err?.message'), 'khối catch phải dùng err?.message để hiển thị lỗi an toàn');
});

test('nas-add-space-form: dùng safeReadJson(res) thay cho await res.json()', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'handler phải parse response bằng await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'handler không được dùng await res.json() (dễ throw khi response không phải JSON)');
});

test('nas-add-space-form: guard res.ok && data và fallback data?.error', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(handlerSrc.includes('res.ok && data'), 'handler phải kiểm tra đồng thời res.ok && data');
  assert.ok(handlerSrc.includes('data?.error'), 'nhánh lỗi phải dùng optional chaining data?.error');
  assert.ok(!handlerSrc.includes('${data.error}'), 'không được truy cập data.error trực tiếp trong template literal');
});
