import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const appUrl = new URL('../public/app.js', import.meta.url);
const fullSource = readFileSync(appUrl, 'utf8');

const START = "document.getElementById('btn-web-logout')?.addEventListener('click', async () => {";
const END = 'window.revokeTrustedDevice = async function';

const startIdx = fullSource.indexOf(START);
const endIdx = fullSource.indexOf(END, startIdx + START.length);

test('btn-web-logout handler block is locatable in public/app.js', () => {
  assert.ok(startIdx >= 0, 'logout click handler start marker not found');
  assert.ok(endIdx > startIdx, 'revokeTrustedDevice end marker not found after handler');
});

const src = (startIdx >= 0 && endIdx > startIdx) ? fullSource.slice(startIdx, endIdx) : '';

test('logout handler wraps fetch in try/catch', () => {
  assert.ok(src.includes('try {'), 'missing try block');
  assert.ok(src.includes('catch (err)'), 'missing catch (err) block');
});

test('logout handler checks res.ok and parses body with safeReadJson', () => {
  assert.ok(src.includes('safeReadJson(res)'), 'missing safeReadJson(res)');
  assert.ok(src.includes('res.ok'), 'missing res.ok check');
  assert.ok(src.includes('out?.error'), 'missing out?.error fallback');
  assert.ok(src.includes('HTTP ${res.status}'), 'missing HTTP status fallback');
});

test('logout handler reports failures through toast instead of silent success', () => {
  assert.ok(src.includes('showToast('), 'missing showToast error reporting');
  assert.ok(src.includes("'error'"), 'missing error toast variant');
  assert.ok(src.includes('err?.message'), 'missing err?.message network fallback');
});

test('logout handler still gates UI transition behind a successful response', () => {
  assert.ok(src.includes('showWebLoginGate('), 'missing showWebLoginGate call');
  assert.ok(src.includes('detectLoginGateSwarmState('), 'missing detectLoginGateSwarmState call');
  assert.ok(src.includes('return;'), 'missing early return on failure');
});
