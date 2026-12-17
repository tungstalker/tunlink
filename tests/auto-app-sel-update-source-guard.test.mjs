import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const SRC = readFileSync(APP_URL, 'utf8');

const START = "document.getElementById('sel-update-source')?.addEventListener('change', async (e) => {";
const END = "document.getElementById('sel-autoupdate-interval')?.addEventListener('change',";

function handlerBlock() {
  const start = SRC.indexOf(START);
  assert.notEqual(start, -1, 'sel-update-source change handler not found in public/app.js');
  const end = SRC.indexOf(END, start);
  assert.notEqual(end, -1, 'sel-autoupdate-interval anchor not found after sel-update-source handler');
  return SRC.slice(start, end);
}

test('sel-update-source handler wraps slotApiFetch in try/catch', () => {
  const block = handlerBlock();
  assert.ok(block.includes('try {'), 'expected try { guard around slotApiFetch');
  assert.ok(block.includes('catch (err)'), 'expected catch (err) for network failures');
});

test('sel-update-source handler parses response body with safeReadJson', () => {
  const block = handlerBlock();
  assert.ok(block.includes('safeReadJson(res)'), 'expected safeReadJson(res) to parse response safely');
  assert.ok(block.includes('out?.error'), 'expected out?.error to surface server error message');
});

test('sel-update-source handler reports HTTP status and network error message', () => {
  const block = handlerBlock();
  assert.ok(block.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback in error toast');
  assert.ok(block.includes('err?.message'), 'expected err?.message in catch branch toast');
});

test('sel-update-source handler still posts updateSourcePreference to /api/config', () => {
  const block = handlerBlock();
  assert.ok(block.includes("slotApiFetch('/api/config'"), 'expected slotApiFetch call to /api/config');
  assert.ok(block.includes('updateSourcePreference'), 'expected updateSourcePreference payload key');
});
