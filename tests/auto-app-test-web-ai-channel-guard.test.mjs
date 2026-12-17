import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const src = readFileSync(APP_URL, 'utf8');

const START = 'window.testWebAiChannel = async (id) => {';
const END = 'window.openWebAiChannel = async (id) => {';

function fnSource() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'window.testWebAiChannel definition missing in public/app.js');
  const end = src.indexOf(END, start + START.length);
  assert.ok(end > start, 'window.openWebAiChannel boundary missing after testWebAiChannel');
  return src.slice(start, end);
}

test('testWebAiChannel wraps fetch in try/catch', () => {
  const fn = fnSource();
  assert.ok(fn.includes('try {'), 'expected try { inside testWebAiChannel');
  assert.ok(fn.includes('catch (err)'), 'expected catch (err) inside testWebAiChannel');
});

test('testWebAiChannel uses safeReadJson instead of raw res.json()', () => {
  const fn = fnSource();
  assert.equal(fn.includes('res.json('), false, 'raw res.json() must be removed from testWebAiChannel');
  assert.ok(fn.includes('safeReadJson(res)'), 'expected safeReadJson(res) inside testWebAiChannel');
});

test('testWebAiChannel reports HTTP status and error message', () => {
  const fn = fnSource();
  assert.ok(fn.includes('data?.error'), 'expected data?.error fallback');
  assert.ok(fn.includes('HTTP ${res.status}'), 'expected HTTP status fallback text');
  assert.ok(fn.includes('err?.message'), 'expected err?.message in catch branch');
});

test('public/app.js keeps guard tokens', () => {
  assert.ok(src.includes('try {'));
  assert.ok(src.includes('catch (err)'));
  assert.ok(src.includes('safeReadJson(res)'));
  assert.ok(src.includes('data?.error'));
  assert.ok(src.includes('HTTP ${res.status}'));
  assert.ok(src.includes('err?.message'));
});
