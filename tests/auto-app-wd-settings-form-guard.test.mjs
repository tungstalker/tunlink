import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const FULL = readFileSync(APP_URL, 'utf8');

const START = "document.getElementById('wd-settings-form')?.addEventListener('submit', async (e) => {";
const END = "document.getElementById('btn-wd-scan')?.addEventListener('click',";

function handlerSource() {
  const start = FULL.indexOf(START);
  assert.notEqual(start, -1, 'wd-settings-form submit handler anchor not found in public/app.js');
  const end = FULL.indexOf(END, start);
  assert.notEqual(end, -1, 'btn-wd-scan click handler anchor not found after wd-settings-form handler');
  return FULL.slice(start, end);
}

test('wd-settings-form submit handler wraps slotApiFetch in try/catch', () => {
  const src = handlerSource();
  assert.ok(src.includes('slotApiFetch'), 'handler must still call slotApiFetch');
  assert.ok(src.includes('try {'), 'handler must open a try block');
  assert.ok(src.includes('catch (err)'), 'handler must catch errors');
});

test('wd-settings-form submit handler parses response via safeReadJson', () => {
  const src = handlerSource();
  assert.ok(src.includes('safeReadJson(res)'), 'handler must parse response with safeReadJson(res)');
  assert.ok(src.includes('out?.ok !== false'), 'handler must treat out.ok === false as failure');
});

test('wd-settings-form submit handler shows error toast on failure', () => {
  const src = handlerSource();
  assert.ok(src.includes('showToast('), 'handler must surface a toast');
  assert.ok(src.includes("out?.error"), 'error toast must include server error message');
  assert.ok(src.includes('HTTP ${res.status}'), 'error toast must fall back to HTTP status');
  assert.ok(src.includes("'error'"), 'error toast must use the error toast variant');
});

test('wd-settings-form submit handler keeps success path', () => {
  const src = handlerSource();
  assert.ok(src.includes('res.ok'), 'handler must still check res.ok');
  assert.ok(src.includes('focusedSlotSettings = null'), 'handler must reset focused slot settings cache');
  assert.ok(src.includes('fetchMesh()'), 'handler must refresh mesh after saving');
});
