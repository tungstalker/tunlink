import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_PATH = fileURLToPath(new URL('../public/app.js', import.meta.url));
const src = readFileSync(APP_PATH, 'utf8');

const START = 'window.submitFeedbackComment = async function';
const END = 'window.aiAnalyzeFeedbackPost = async function';

function sliceSubmitFeedbackComment(text) {
  const i = text.indexOf(START);
  assert.notEqual(i, -1, 'window.submitFeedbackComment definition not found in public/app.js');
  const j = text.indexOf(END, i + START.length);
  assert.notEqual(j, -1, 'window.aiAnalyzeFeedbackPost definition not found after submitFeedbackComment');
  return text.slice(i, j);
}

test('submitFeedbackComment is guarded by try/catch', () => {
  const fn = sliceSubmitFeedbackComment(src);
  assert.ok(fn.includes('try {'), 'expected try { block');
  assert.ok(fn.includes('catch (err)'), 'expected catch (err) block');
  assert.ok(fn.includes('err?.message'), 'expected err?.message fallback');
});

test('submitFeedbackComment uses safeReadJson instead of raw res.json()', () => {
  const fn = sliceSubmitFeedbackComment(src);
  assert.ok(!fn.includes('res.json('), 'raw res.json( must not be used inside submitFeedbackComment');
  assert.ok(fn.includes('safeReadJson(res)'), 'expected safeReadJson(res)');
});

test('submitFeedbackComment surfaces failure responses', () => {
  const fn = sliceSubmitFeedbackComment(src);
  assert.ok(fn.includes('out?.ok'), 'expected optional chaining on out?.ok');
  assert.ok(fn.includes('out?.error'), 'expected out?.error in failure message');
  assert.ok(fn.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} in failure message');
});
