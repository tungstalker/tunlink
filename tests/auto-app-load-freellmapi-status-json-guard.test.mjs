import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(here);
const appPath = join(repoRoot, 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = 'async function loadFreeLlmApiStatus(';
const END = 'async function installFreeLlmApi()';

function getSlice() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'missing loadFreeLlmApiStatus in public/app.js');
  const end = src.indexOf(END, start + START.length);
  assert.ok(end > start, 'missing installFreeLlmApi() boundary after loadFreeLlmApiStatus');
  return src.slice(start, end);
}

test('loadFreeLlmApiStatus parses the status response via safeReadJson', () => {
  const slice = getSlice();
  assert.ok(slice.includes('const d = await safeReadJson(res);'), 'expected `const d = await safeReadJson(res);`');
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res) usage');
});

test('loadFreeLlmApiStatus contains no bare await res.json()', () => {
  const slice = getSlice();
  assert.ok(
    !/await\s+res\.json\s*\(\s*\)/.test(slice),
    'bare `await res.json()` must be replaced by safeReadJson(res)'
  );
});

test('loadFreeLlmApiStatus guards null payload and keeps HTTP status fallback', () => {
  const slice = getSlice();
  assert.ok(slice.includes('!res.ok || !d'), 'expected combined guard `!res.ok || !d`');
  assert.ok(slice.includes('d?.error'), 'expected optional chaining `d?.error`');
  assert.ok(slice.includes('HTTP ${res.status}'), 'expected `HTTP ${res.status}` fallback message');
});

test('loadFreeLlmApiStatus keeps error handling and polling cleanup', () => {
  const slice = getSlice();
  assert.ok(slice.includes('catch (err)'), 'expected catch (err) block');
  assert.ok(slice.includes('scheduleFreeLlmApiPoll(false)'), 'expected poll cleanup on failure');
  assert.ok(slice.includes('pill-err'), 'expected error pill state');
});

test('safeReadJson helper is available in public/app.js', () => {
  const occurrences = src.split('safeReadJson').length - 1;
  assert.ok(occurrences >= 2, 'safeReadJson helper should be defined and used in public/app.js');
});
