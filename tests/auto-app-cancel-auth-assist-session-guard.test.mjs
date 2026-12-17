import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const appPath = resolve(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = 'window.cancelAuthAssistSession = async function';
const END = 'function renderAuthAssistUi()';

function sliceCancelFn() {
  const i = src.indexOf(START);
  assert.notEqual(i, -1, 'window.cancelAuthAssistSession definition not found in public/app.js');
  let j = src.indexOf(END, i + START.length);
  if (j === -1) j = src.length;
  return src.slice(i, j);
}

test('cancelAuthAssistSession guards slotApiFetch with try/catch', () => {
  const fn = sliceCancelFn();
  assert.ok(fn.includes('try {'), 'expected a try { block');
  assert.ok(fn.includes('catch (err)'), 'expected a catch (err) block');
  assert.ok(fn.includes('err?.message'), 'expected err?.message fallback');
  assert.ok(fn.includes('await slotApiFetch'), 'expected slotApiFetch call');
});

test('cancelAuthAssistSession parses response with safeReadJson and reports errors', () => {
  const fn = sliceCancelFn();
  assert.ok(fn.includes('safeReadJson(res)'), 'expected safeReadJson(res)');
  assert.ok(fn.includes('!res.ok'), 'expected res.ok check');
  assert.ok(fn.includes('out?.ok === false'), 'expected out?.ok === false check');
  assert.ok(fn.includes('out?.error'), 'expected out?.error message');
  assert.ok(fn.includes('HTTP ${res.status}'), 'expected HTTP status fallback');
});

test('cancelAuthAssistSession still refreshes the session list', () => {
  const fn = sliceCancelFn();
  assert.ok(fn.includes('pollAuthAssistSessions()'), 'expected pollAuthAssistSessions() call');
});
