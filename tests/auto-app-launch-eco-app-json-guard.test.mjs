import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = join(HERE, '..', 'public', 'app.js');

const START = 'window.launchEcoApp = async function';
const END = 'window.installEcoApp = async function';

const src = readFileSync(APP_JS, 'utf8');
const startIdx = src.indexOf(START);
const endIdx = src.indexOf(END, startIdx + START.length);

test('public/app.js exposes window.launchEcoApp before window.installEcoApp', () => {
  assert.ok(startIdx >= 0, 'window.launchEcoApp definition not found');
  assert.ok(endIdx > startIdx, 'window.installEcoApp boundary not found after launchEcoApp');
});

const slice = (startIdx >= 0 && endIdx > startIdx) ? src.slice(startIdx, endIdx) : '';

test('launchEcoApp parses the response with safeReadJson(res)', () => {
  assert.ok(slice.length > 0, 'handler slice is empty');
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res) call');
});

test('launchEcoApp has no bare await res.json()', () => {
  assert.equal(slice.includes('await res.json()'), false, 'bare await res.json() must be removed');
});

test('launchEcoApp wraps the request in try/catch', () => {
  assert.ok(slice.includes('try {'), 'expected try { guard');
  assert.ok(slice.includes('catch (err)'), 'expected catch (err) guard');
});

test('launchEcoApp guards optional data fields and reports HTTP status', () => {
  assert.ok(slice.includes('data?.ecosystem'), 'expected data?.ecosystem guard');
  assert.ok(slice.includes('data?.error'), 'expected data?.error guard');
  assert.ok(slice.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback message');
  assert.ok(slice.includes('err?.message'), 'expected err?.message fallback');
  assert.ok(slice.includes('showToast'), 'expected showToast feedback');
});
