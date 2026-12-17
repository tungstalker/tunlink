import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_PATH = fileURLToPath(new URL('../public/app.js', import.meta.url));
const full = readFileSync(APP_PATH, 'utf8');

const START = 'async function loadNasHostState(';
const END = 'function renderNasHostSection()';

function sliceSection(source) {
  const start = source.indexOf(START);
  assert.notEqual(start, -1, 'loadNasHostState declaration not found in public/app.js');
  const end = source.indexOf(END, start);
  assert.notEqual(end, -1, 'renderNasHostSection declaration not found after loadNasHostState');
  const section = source.slice(start, end);
  assert.ok(section.length > 0, 'sliced loadNasHostState section is empty');
  return section;
}

const src = sliceSection(full);

test('loadNasHostState no longer calls res.json() directly', () => {
  assert.equal(src.includes('res.json('), false);
});

test('loadNasHostState parses the response via safeReadJson(res)', () => {
  assert.ok(src.includes('safeReadJson(res)'), 'expected safeReadJson(res) in loadNasHostState');
});

test('loadNasHostState guards data.ok and data.error with optional chaining', () => {
  assert.ok(src.includes('data?.ok'), 'expected data?.ok in loadNasHostState');
  assert.ok(src.includes('data?.error'), 'expected data?.error in loadNasHostState');
});

test('loadNasHostState keeps the HTTP status fallback message', () => {
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback in loadNasHostState');
});

test('loadNasHostState guards err.message with optional chaining', () => {
  assert.ok(src.includes('err?.message'), 'expected err?.message in loadNasHostState');
});
