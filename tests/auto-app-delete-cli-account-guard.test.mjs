import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const SRC = readFileSync(APP_URL, 'utf8');

const START = 'window.deleteCliAccount = async (id) => {';
const END = 'function renderWatchdog() {';

function handlerSource() {
  const start = SRC.indexOf(START);
  assert.notEqual(start, -1, 'window.deleteCliAccount handler not found in public/app.js');
  const end = SRC.indexOf(END, start);
  assert.ok(end > start, 'renderWatchdog anchor not found after deleteCliAccount handler');
  return SRC.slice(start, end);
}

test('deleteCliAccount guards fetch with try/catch', () => {
  const src = handlerSource();
  assert.ok(src.includes('try {'), 'missing try block');
  assert.ok(src.includes('catch (err)'), 'missing catch (err) block');
});

test('deleteCliAccount parses response safely and checks res.ok', () => {
  const src = handlerSource();
  assert.ok(src.includes('safeReadJson(res)'), 'missing safeReadJson(res)');
  assert.ok(src.includes('res.ok'), 'missing res.ok check');
});

test('deleteCliAccount reports HTTP and network failures', () => {
  const src = handlerSource();
  assert.ok(src.includes('out?.error'), 'missing out?.error fallback');
  assert.ok(src.includes('HTTP ${res.status}'), 'missing HTTP status fallback');
  assert.ok(src.includes('err?.message'), 'missing err?.message fallback');
});
