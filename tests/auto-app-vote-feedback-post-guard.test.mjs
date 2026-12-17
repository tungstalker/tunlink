import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_PATH = fileURLToPath(new URL('../public/app.js', import.meta.url));
const FULL = readFileSync(APP_PATH, 'utf8');

const START = 'window.voteFeedbackPost = async function';
const END = 'window.updateFeedbackPostStatus = async function';

function sliceVoteFeedbackPost() {
  const i = FULL.indexOf(START);
  assert.ok(i >= 0, 'voteFeedbackPost definition not found in public/app.js');
  const j = FULL.indexOf(END, i + START.length);
  assert.ok(j > i, 'updateFeedbackPostStatus boundary not found after voteFeedbackPost');
  return FULL.slice(i, j);
}

test('voteFeedbackPost wraps slotApiFetch in try/catch', () => {
  const src = sliceVoteFeedbackPost();
  assert.ok(src.includes('try {'), 'missing try { guard around slotApiFetch');
  assert.ok(src.includes('catch (err)'), 'missing catch (err) handler');
  assert.ok(src.includes('err?.message'), 'missing err?.message fallback in catch branch');
});

test('voteFeedbackPost uses safeReadJson instead of raw res.json()', () => {
  const src = sliceVoteFeedbackPost();
  assert.ok(!src.includes('res.json('), 'still calls raw res.json() instead of safeReadJson');
  assert.ok(src.includes('safeReadJson(res)'), 'missing safeReadJson(res) call');
});

test('voteFeedbackPost guards optional chaining and surfaces failures', () => {
  const src = sliceVoteFeedbackPost();
  assert.ok(src.includes('out?.ok'), 'missing out?.ok guard');
  assert.ok(src.includes('out?.error'), 'missing out?.error message extraction');
  assert.ok(src.includes('HTTP ${res.status}'), 'missing HTTP status fallback message');
  assert.ok(src.includes('showToast('), 'missing showToast feedback for failure path');
  assert.ok(src.includes('fetchFeedbackForum()'), 'missing refresh on success path');
});

test('voteFeedbackPost still posts to the feedback vote endpoint', () => {
  const src = sliceVoteFeedbackPost();
  assert.ok(src.includes("slotApiFetch('/api/feedback/vote'"), 'missing slotApiFetch vote endpoint call');
  assert.ok(src.includes("method: 'POST'"), 'missing POST method');
  assert.ok(src.includes('JSON.stringify({ postId })'), 'missing postId body payload');
});
