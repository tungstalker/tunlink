import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const appUrl = new URL('../public/app.js', import.meta.url);
const src = readFileSync(appUrl, 'utf8');

const START = 'window.deleteAiProvider = async (id) => {';
const END = 'const WEB_AI_CLIENT_PRESETS = {';

function guardSlice() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'window.deleteAiProvider definition not found in public/app.js');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'end marker "const WEB_AI_CLIENT_PRESETS = {" not found after deleteAiProvider');
  return src.slice(start, end);
}

test('deleteAiProvider wraps fetch in try/catch', () => {
  const slice = guardSlice();
  assert.ok(slice.includes('try {'), 'expected try { guard');
  assert.ok(slice.includes('catch (err)'), 'expected catch (err) handler');
});

test('deleteAiProvider validates response via safeReadJson and res.ok', () => {
  const slice = guardSlice();
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res) usage');
  assert.ok(slice.includes('res.ok'), 'expected res.ok check');
  assert.ok(slice.includes("method: 'DELETE'"), 'expected DELETE fetch call');
});

test('deleteAiProvider surfaces server and network error messages', () => {
  const slice = guardSlice();
  assert.ok(slice.includes('out?.error'), 'expected out?.error fallback');
  assert.ok(slice.includes('HTTP ${res.status}'), 'expected HTTP status fallback');
  assert.ok(slice.includes('err?.message'), 'expected err?.message fallback');
  assert.ok(slice.includes("'error'"), 'expected error toast variant');
});
