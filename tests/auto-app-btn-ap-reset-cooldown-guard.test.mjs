import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const src = readFileSync(APP_URL, 'utf8');

const START = "document.getElementById('btn-ap-reset-cooldown')?.addEventListener('click', async () => {";
const END = "document.getElementById('aipool-account-form')?.addEventListener('submit',";

function handlerSource() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'missing btn-ap-reset-cooldown click handler start marker');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'missing handler end marker (aipool-account-form submit)');
  return src.slice(start, end);
}

test('btn-ap-reset-cooldown handler wraps fetch in try/catch', () => {
  const handler = handlerSource();
  assert.ok(handler.includes('try {'), 'handler must open a try block');
  assert.ok(handler.includes('catch (err)'), 'handler must catch network failures');
});

test('btn-ap-reset-cooldown handler parses response with safeReadJson', () => {
  const handler = handlerSource();
  assert.ok(handler.includes('safeReadJson(res)'), 'handler must parse via safeReadJson(res)');
});

test('btn-ap-reset-cooldown handler checks res.ok before success toast', () => {
  const handler = handlerSource();
  assert.ok(handler.includes('res.ok'), 'handler must check res.ok');
  assert.ok(handler.includes('HTTP ${res.status}'), 'handler must report HTTP status on failure');
});

test('btn-ap-reset-cooldown handler surfaces server and network errors', () => {
  const handler = handlerSource();
  assert.ok(handler.includes('out?.error'), 'handler must surface server error message');
  assert.ok(handler.includes('err?.message'), 'handler must surface network error message');
});
