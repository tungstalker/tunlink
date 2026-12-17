import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');
const appJs = readFileSync(appJsPath, 'utf8');

const START = "document.getElementById('cloud-google-oauth-form')?.addEventListener('submit'";
const END = "document.getElementById('cloud-onedrive-oauth-form')";

function sliceHandler(src) {
  const start = src.indexOf(START);
  assert.notEqual(start, -1, 'Không tìm thấy handler cloud-google-oauth-form trong public/app.js');
  const end = src.indexOf(END, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc cloud-onedrive-oauth-form để kết thúc handler');
  const handlerSrc = src.slice(start, end);
  assert.ok(handlerSrc.length > 0, 'handlerSrc rỗng');
  return handlerSrc;
}

test('cloud-google-oauth-form submit handler được bọc try/catch', () => {
  const handlerSrc = sliceHandler(appJs);
  assert.ok(handlerSrc.includes('try {'), 'handler phải bắt đầu bằng try {');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'handler phải có } catch (err) {');
  assert.ok(handlerSrc.includes('err?.message'), 'catch phải dùng err?.message an toàn');
  assert.match(handlerSrc, /try\s*\{/);
});

test('cloud-google-oauth-form dùng safeReadJson thay cho res.json()', () => {
  const handlerSrc = sliceHandler(appJs);
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'handler phải dùng await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'handler không được dùng await res.json()');
});

test('cloud-google-oauth-form kiểm tra res.ok && data và dùng data?.error', () => {
  const handlerSrc = sliceHandler(appJs);
  assert.ok(handlerSrc.includes('res.ok && data'), 'handler phải kiểm tra res.ok && data');
  assert.ok(handlerSrc.includes('data?.error'), 'handler phải dùng data?.error');
});
