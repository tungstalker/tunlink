import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function / eval / vm / process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = "document.getElementById('memory-add-form')";
const END = 'const peerLiveTelemetryCache = {};';

const startIdx = src.indexOf(START);
const endIdx = startIdx >= 0 ? src.indexOf(END, startIdx) : -1;

test('memory-add-form handler slice is locatable in public/app.js', () => {
  assert.ok(startIdx >= 0, 'start marker (memory-add-form handler) not found');
  assert.ok(endIdx > startIdx, 'end marker (peerLiveTelemetryCache) not found after start marker');
});

const slice = src.slice(startIdx, endIdx > startIdx ? endIdx : src.length);

test('handler parses response via safeReadJson(res), not bare res.json()', () => {
  assert.match(slice, /safeReadJson\(res\)/, 'expected safeReadJson(res) usage');
  assert.ok(
    !/await\s+res\.json\(\)/.test(slice),
    'bare `await res.json()` must be removed from the memory-add-form handler'
  );
});

test('handler guards data with optional chaining', () => {
  assert.ok(slice.includes('res.ok && data?.ok'), 'expected `res.ok && data?.ok`');
  assert.ok(slice.includes('data?.error'), 'expected `data?.error` fallback');
});

test('handler surfaces HTTP status when payload is unusable', () => {
  assert.ok(slice.includes('HTTP ${res.status}'), 'expected `HTTP ${res.status}` in fallback toast');
});

test('handler wraps fetch in try/catch and toasts the error', () => {
  assert.ok(slice.includes('try {'), 'expected try block');
  const catchIdx = slice.indexOf('catch (err)');
  assert.ok(catchIdx > -1, 'expected catch (err) block');
  const tail = slice.slice(catchIdx);
  assert.ok(tail.includes('showToast'), 'catch block must call showToast');
  assert.match(tail, /err\?\.message/, 'catch block must use err?.message safely');
});

test('handler keeps success side effects (reset + refresh)', () => {
  assert.ok(slice.includes('e.target.reset()'), 'form reset must be preserved');
  assert.ok(slice.includes('refreshMemoryRagUi(true)'), 'memory UI refresh must be preserved');
});
