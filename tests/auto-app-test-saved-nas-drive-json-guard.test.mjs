import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const APP_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const appSrc = readFileSync(APP_PATH, 'utf8');

const START_MARKER = 'window.testSavedNasDrive = async function';
const END_MARKER = "document.getElementById('nas-drive-form')";

function getHandlerSrc() {
  const start = appSrc.indexOf(START_MARKER);
  assert.ok(start !== -1, 'Khong tim thay window.testSavedNasDrive trong public/app.js');
  const end = appSrc.indexOf(END_MARKER, start);
  assert.ok(end !== -1, 'Khong tim thay moc ket thuc cua handler testSavedNasDrive');
  return appSrc.slice(start, end);
}

test('safeReadJson helper exists in public/app.js', () => {
  assert.ok(
    /async\s+function\s+safeReadJson\s*\(\s*res\s*\)/.test(appSrc),
    'safeReadJson(res) phai ton tai de handler dung duoc'
  );
});

test('window.testSavedNasDrive wraps fetch in try/catch and uses safeReadJson', () => {
  const handlerSrc = getHandlerSrc();

  assert.ok(handlerSrc.includes('try {'), 'handler phai co khoi try {');
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'handler phai dung await safeReadJson(res)');
  assert.ok(
    !handlerSrc.includes('await res.json()'),
    'handler khong duoc dung await res.json() truc tiep'
  );
  assert.ok(handlerSrc.includes('data?.cloudHub'), 'handler phai guard data?.cloudHub');
  assert.ok(handlerSrc.includes('res.ok && data'), 'handler phai kiem tra res.ok && data truoc khi bao thanh cong');
  assert.ok(handlerSrc.includes('data?.error'), 'handler phai dung data?.error khi bao loi');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'handler phai co } catch (err) {');
  assert.ok(handlerSrc.includes('err?.message'), 'handler phai dung err?.message trong catch');
  assert.ok(
    handlerSrc.includes("fetch('/api/cloud/nas/test'"),
    'handler van phai goi dung endpoint /api/cloud/nas/test'
  );
});
