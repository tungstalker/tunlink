import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no new Function, no eval, no vm, no cwd.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const HANDLER_START = "document.getElementById('cloud-backup-policy-form')?.addEventListener('submit";
const HANDLER_END = 'window.restoreCloudBackup';

function extractHandler(source) {
  const start = source.indexOf(HANDLER_START);
  assert.notEqual(start, -1, 'Khong tim thay submit handler cua #cloud-backup-policy-form trong public/app.js');
  const end = source.indexOf(HANDLER_END, start);
  assert.notEqual(end, -1, 'Khong tim thay moc ket thuc window.restoreCloudBackup sau handler');
  assert.ok(end > start, 'Moc ket thuc phai nam sau moc bat dau');
  return source.slice(start, end);
}

const handlerSrc = extractHandler(appSrc);

test('cloud-backup-policy-form: submit handler duoc boc trong try/catch', () => {
  assert.ok(handlerSrc.includes('try {'), 'handler phai co khoi try {');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'handler phai co } catch (err) {');
  assert.ok(handlerSrc.includes('err?.message'), 'nhanh catch phai dung err?.message an toan');
});

test('cloud-backup-policy-form: parse JSON an toan bang safeReadJson', () => {
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'phai dung await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'khong duoc dung await res.json() tran');
});

test('cloud-backup-policy-form: guard res.ok && data va data?.error', () => {
  assert.ok(handlerSrc.includes('res.ok && data'), 'phai kiem tra res.ok && data');
  assert.ok(handlerSrc.includes('data?.error'), 'phai dung data?.error khi bao loi');
});

test('cloud-backup-policy-form: giu nguyen hanh vi cu cua endpoint policy', () => {
  assert.ok(handlerSrc.includes("fetch('/api/cloud/backup/policy'"), 'phai goi dung endpoint /api/cloud/backup/policy');
  assert.ok(handlerSrc.includes('JSON.stringify(payload)'), 'phai gui payload da chuan hoa');
  assert.ok(handlerSrc.includes('renderCloudHub()'), 'phai render lai Cloud Hub sau khi luu');
  assert.ok(handlerSrc.includes("document.getElementById('cloud-pol-pass').value = ''"), 'phai xoa o mat khau sau khi luu');
});
