import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const FULL = readFileSync(APP_PATH, 'utf8');

const START = 'window.browseNasSpace = async function';
const END = 'function renderNasHub(';

function sliceBrowseNasSpace() {
  const start = FULL.indexOf(START);
  assert.ok(start >= 0, 'missing window.browseNasSpace definition');
  const end = FULL.indexOf(END, start + START.length);
  assert.ok(end > start, 'missing renderNasHub boundary');
  return FULL.slice(start, end);
}

test('browseNasSpace slice can be located in public/app.js', () => {
  assert.ok(sliceBrowseNasSpace().length > 0);
});

test('browseNasSpace no longer calls res.json() directly', () => {
  const src = sliceBrowseNasSpace();
  assert.equal(src.includes('res.json('), false);
});

test('browseNasSpace parses response via safeReadJson(res)', () => {
  assert.ok(sliceBrowseNasSpace().includes('safeReadJson(res)'));
});

test('browseNasSpace guards on !res.ok || !data', () => {
  assert.ok(sliceBrowseNasSpace().includes('!res.ok || !data'));
});

test('browseNasSpace reads error with optional chaining data?.error', () => {
  assert.ok(sliceBrowseNasSpace().includes('data?.error'));
});

test('browseNasSpace surfaces HTTP status in fallback message', () => {
  assert.ok(sliceBrowseNasSpace().includes('HTTP ${res.status}'));
});

test('browseNasSpace wraps fetch and DOM update in try/catch', () => {
  const src = sliceBrowseNasSpace();
  assert.ok(src.includes('try {'));
  assert.ok(src.includes('catch (err)'));
  assert.ok(src.includes('err?.message'));
});
