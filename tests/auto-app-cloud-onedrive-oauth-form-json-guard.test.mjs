import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY — no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');
const appJs = readFileSync(appJsPath, 'utf8');

const START = "document.getElementById('cloud-onedrive-oauth-form')?.addEventListener('submit'";
const END = "document.getElementById('cloud-add-drive-form')";

const startIdx = appJs.indexOf(START);
const endIdx = startIdx === -1 ? -1 : appJs.indexOf(END, startIdx + START.length);

test('handler cloud-onedrive-oauth-form tồn tại trong public/app.js', () => {
  assert.notEqual(startIdx, -1, 'Thiếu handler cloud-onedrive-oauth-form trong public/app.js');
  assert.notEqual(endIdx, -1, 'Không tìm thấy mốc cloud-add-drive-form sau handler OneDrive');
});

const handlerSrc = startIdx !== -1 && endIdx !== -1 ? appJs.slice(startIdx, endIdx) : '';

test('handler bọc try/catch quanh fetch', () => {
  assert.ok(handlerSrc.includes('try {'), 'Handler phải bọc `try {`');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'Handler phải có `} catch (err) {`');
  assert.ok(handlerSrc.includes('err?.message'), 'catch phải dùng `err?.message`');
});

test('handler parse JSON an toàn bằng safeReadJson', () => {
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Phải dùng `await safeReadJson(res)`');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Không được dùng `await res.json()` trần trong handler OneDrive');
});

test('handler kiểm tra res.ok && data và fallback data?.error', () => {
  assert.ok(handlerSrc.includes('res.ok && data'), 'Phải kiểm tra `res.ok && data`');
  assert.ok(handlerSrc.includes('data?.error'), 'Phải dùng `data?.error` khi báo lỗi');
});

test('handler không vượt quá phạm vi cloud-onedrive-oauth-form', () => {
  assert.ok(handlerSrc.length > 0 && handlerSrc.length < 2000, 'Độ dài đoạn handler bất thường: ' + handlerSrc.length);
  assert.ok(!handlerSrc.includes('cloud-google-oauth-form'), 'Handler không được chứa handler Google OAuth');
  assert.ok(!handlerSrc.includes('cloud-drive-kind'), 'Handler không được lan sang handler gắn ổ Cloud');
});
