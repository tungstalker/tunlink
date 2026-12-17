import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const full = readFileSync(APP_URL, 'utf8');

const START = "document.getElementById('fb-create-form')?.addEventListener('submit',";
const END = 'let authAssistSessionsCache = [];';

function sliceHandler(src) {
  const start = src.indexOf(START);
  assert.notEqual(start, -1, 'fb-create-form submit handler not found in public/app.js');
  const end = src.indexOf(END, start);
  assert.notEqual(end, -1, 'anchor "let authAssistSessionsCache = [];" not found after fb-create-form handler');
  return src.slice(start, end);
}

const src = sliceHandler(full);

test('fb-create-form submit handler wraps slotApiFetch in try/catch', () => {
  assert.ok(src.includes('try {'), 'expected try { guard around slotApiFetch');
  assert.ok(src.includes('catch (err)'), 'expected catch (err) guard');
  assert.ok(src.includes('err?.message'), 'expected err?.message fallback in catch block');
});

test('fb-create-form submit handler uses safeReadJson instead of res.json()', () => {
  assert.ok(!src.includes('res.json('), 'handler must not call res.json() directly');
  assert.ok(src.includes('safeReadJson(res)'), 'handler must use safeReadJson(res)');
});

test('fb-create-form submit handler guards optional fields and reports HTTP status', () => {
  assert.ok(src.includes('out?.ok'), 'expected out?.ok optional chaining guard');
  assert.ok(src.includes('out?.error'), 'expected out?.error optional chaining guard');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP status code in failure toast');
});
