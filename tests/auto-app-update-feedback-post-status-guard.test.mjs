import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_PATH = fileURLToPath(new URL('../public/app.js', import.meta.url));
const START = 'window.updateFeedbackPostStatus = async function';
const END = 'window.submitFeedbackComment = async function';

function sliceTarget() {
  const full = readFileSync(APP_PATH, 'utf8');
  const start = full.indexOf(START);
  assert.notEqual(start, -1, 'public/app.js must define window.updateFeedbackPostStatus');
  const end = full.indexOf(END, start);
  assert.notEqual(end, -1, 'public/app.js must define window.submitFeedbackComment after updateFeedbackPostStatus');
  return full.slice(start, end);
}

test('updateFeedbackPostStatus wraps slotApiFetch in try/catch', () => {
  const src = sliceTarget();
  assert.ok(src.includes('try {'), 'expected try { guard');
  assert.ok(src.includes('catch (err)'), 'expected catch (err) handler');
  assert.ok(src.includes('err?.message'), 'expected err?.message fallback');
  assert.ok(src.includes('slotApiFetch'), 'expected slotApiFetch call');
  assert.ok(src.includes('/api/feedback/status'), 'expected /api/feedback/status endpoint');
});

test('updateFeedbackPostStatus uses safeReadJson instead of res.json()', () => {
  const src = sliceTarget();
  assert.equal(src.includes('res.json('), false, 'must not call res.json() directly');
  assert.ok(src.includes('safeReadJson(res)'), 'expected safeReadJson(res)');
});

test('updateFeedbackPostStatus surfaces failure responses', () => {
  const src = sliceTarget();
  assert.ok(src.includes('out?.ok'), 'expected optional chaining on out?.ok');
  assert.ok(src.includes('out?.error'), 'expected out?.error in failure toast');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP status in failure toast');
});
