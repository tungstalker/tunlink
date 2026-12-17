import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_JS = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');

const START = "document.getElementById('chk-auto-model-switch')?.addEventListener('change',";
const END = "document.getElementById('btn-wd-mobile-update')?.addEventListener('click',";

function readHandlerSource() {
  const src = readFileSync(APP_JS, 'utf8');
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'chk-auto-model-switch change handler not found in public/app.js');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'anchor btn-wd-mobile-update click handler not found after chk-auto-model-switch handler');
  return src.slice(start, end);
}

test('chk-auto-model-switch handler wraps fetch in try/catch', () => {
  const src = readHandlerSource();
  assert.ok(src.includes('try {'), 'handler must open a try block');
  assert.ok(src.includes('catch (err)'), 'handler must catch errors from fetch');
});

test('chk-auto-model-switch handler parses the response via safeReadJson', () => {
  const src = readHandlerSource();
  assert.ok(src.includes('safeReadJson(res)'), 'handler must parse the response with safeReadJson(res)');
});

test('chk-auto-model-switch handler rolls back the checkbox on failure', () => {
  const src = readHandlerSource();
  assert.ok(src.includes('e.target.checked = !enabled'), 'handler must revert the checkbox when saving fails');
});

test('chk-auto-model-switch handler surfaces server and network errors', () => {
  const src = readHandlerSource();
  assert.ok(src.includes('out?.error'), 'handler must surface out?.error from the API payload');
  assert.ok(src.includes('HTTP ${res.status}'), 'handler must surface the HTTP status code');
  assert.ok(src.includes('err?.message'), 'handler must surface err?.message on network failure');
});

test('chk-auto-model-switch handler keeps the success path intact', () => {
  const src = readHandlerSource();
  assert.ok(src.includes('/api/ai-control/auto-model-switch'), 'handler must still POST to the auto-model-switch endpoint');
  assert.ok(src.includes('res.ok && out?.ok !== false'), 'handler must require res.ok and out?.ok !== false before success toast');
  assert.ok(src.includes('showToast('), 'handler must still report the result via showToast');
});
