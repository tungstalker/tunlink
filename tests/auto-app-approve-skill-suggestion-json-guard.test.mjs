import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY.
// No `new Function`, no `eval`, no `vm`, no `process.cwd()`.
const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = join(HERE, '..', 'public', 'app.js');
const SRC = readFileSync(APP_JS, 'utf8');

const START_MARK = 'window.approveSkillSuggestion = async function';
const END_MARK = 'window.rejectSkillSuggestion';

const startIdx = SRC.indexOf(START_MARK);
const endIdx = startIdx >= 0 ? SRC.indexOf(END_MARK, startIdx + START_MARK.length) : -1;
const slice = startIdx >= 0 && endIdx > startIdx ? SRC.slice(startIdx, endIdx) : '';

test('handler slice can be located between approve and reject handlers', () => {
  assert.ok(startIdx >= 0, 'missing window.approveSkillSuggestion in public/app.js');
  assert.ok(endIdx > startIdx, 'missing window.rejectSkillSuggestion boundary after approveSkillSuggestion');
  assert.ok(slice.length > 0, 'handler slice is empty');
});

test('parses response with safeReadJson(res) instead of bare res.json()', () => {
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res) in approveSkillSuggestion');
  assert.ok(!/await\s+res\.json\s*\(\s*\)/.test(slice), 'bare `await res.json()` must be removed');
});

test('guards data with optional chaining', () => {
  assert.ok(slice.includes('res.ok && data?.ok'), 'expected `res.ok && data?.ok`');
  assert.ok(slice.includes('data?.error'), 'expected `data?.error` fallback');
  assert.ok(!/\bdata\.ok\b/.test(slice), 'unguarded `data.ok` must not remain');
});

test('surfaces HTTP status when the server response has no error message', () => {
  assert.ok(slice.includes('HTTP ${res.status}'), 'expected `HTTP ${res.status}` in fallback toast message');
});

test('wraps the fetch in try/catch and toasts the failure', () => {
  assert.ok(slice.includes('try {'), 'expected a try { block');
  const catchIdx = slice.indexOf('catch (err)');
  assert.ok(catchIdx >= 0, 'expected catch (err) block');
  const tail = slice.slice(catchIdx);
  assert.ok(tail.includes('showToast'), 'catch block must call showToast');
  assert.ok(tail.includes('err?.message'), 'catch block should use err?.message');
});

test('still refreshes memory/RAG UI on success', () => {
  assert.ok(slice.includes('refreshMemoryRagUi(true)'), 'expected refreshMemoryRagUi(true) on success path');
});

test('keeps the approve endpoint contract intact', () => {
  assert.ok(slice.includes('/api/skills/suggestions/'), 'expected approve endpoint path');
  assert.ok(slice.includes('encodeURIComponent(id)'), 'expected encodeURIComponent(id)');
  assert.ok(slice.includes("method: 'POST'"), 'expected POST method');
});
