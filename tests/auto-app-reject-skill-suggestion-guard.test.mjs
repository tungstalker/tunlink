import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_PATH = fileURLToPath(new URL('../public/app.js', import.meta.url));
const FULL = readFileSync(APP_PATH, 'utf8');

const START = 'window.rejectSkillSuggestion = async function';
const END = 'window.deleteMemoryItem = async function';

function rejectSkillSuggestionSource() {
  const i = FULL.indexOf(START);
  assert.ok(i >= 0, 'anchor START not found: ' + START);
  const j = FULL.indexOf(END, i + START.length);
  assert.ok(j > i, 'anchor END not found after START: ' + END);
  return FULL.slice(i, j);
}

test('rejectSkillSuggestion wraps fetch in try/catch', () => {
  const src = rejectSkillSuggestionSource();
  assert.ok(src.includes('try {'), 'missing try {');
  assert.ok(src.includes('catch (err)'), 'missing catch (err)');
  assert.ok(src.includes('err?.message'), 'missing err?.message');
});

test('rejectSkillSuggestion parses error details via safeReadJson', () => {
  const src = rejectSkillSuggestionSource();
  assert.ok(src.includes('safeReadJson(res)'), 'missing safeReadJson(res)');
  assert.ok(src.includes('out?.error'), 'missing out?.error');
  assert.ok(src.includes('HTTP ${res.status}'), 'missing HTTP ${res.status}');
});

test('rejectSkillSuggestion keeps success path guarded by res.ok', () => {
  const src = rejectSkillSuggestionSource();
  assert.ok(src.includes('res.ok && out?.ok !== false'), 'missing res.ok && out?.ok !== false guard');
  assert.ok(src.includes('refreshMemoryRagUi(true)'), 'missing refreshMemoryRagUi(true)');
});
