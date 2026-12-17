import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const appPath = join(root, 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = "document.getElementById('evolve-report-form')?.addEventListener";
const END = "document.getElementById('evolve-settings-form')?.addEventListener";

const startIdx = src.indexOf(START);
const endIdx = startIdx >= 0 ? src.indexOf(END, startIdx + START.length) : -1;

test('evolve-report-form handler slice can be located in public/app.js', () => {
  assert.ok(startIdx >= 0, 'start marker not found: ' + START);
  assert.ok(endIdx > startIdx, 'end marker not found after start: ' + END);
});

const slice = startIdx >= 0 && endIdx > startIdx ? src.slice(startIdx, endIdx) : '';

test('handler parses response with safeReadJson(res), not bare await res.json()', () => {
  assert.ok(slice.includes('safeReadJson(res)'), 'missing safeReadJson(res)');
  assert.equal(slice.includes('await res.json()'), false, 'bare await res.json() must be removed');
});

test('handler wraps fetch in try/catch guard', () => {
  assert.ok(slice.includes('try {'), 'missing try {');
  assert.ok(slice.includes('catch (err)'), 'missing catch (err)');
});

test('handler guards success branch with res.ok && data', () => {
  assert.ok(slice.includes('res.ok && data'), 'missing res.ok && data');
});

test('handler uses optional chaining on error payload with HTTP status fallback', () => {
  assert.ok(slice.includes('data?.error'), 'missing data?.error');
  assert.ok(slice.includes('HTTP ${res.status}'), 'missing HTTP ${res.status} fallback');
});

test('catch branch surfaces err?.message via showToast', () => {
  assert.ok(slice.includes('err?.message'), 'missing err?.message');
  assert.ok(slice.includes('showToast'), 'missing showToast');
});

test('handler still resets the form on success', () => {
  assert.ok(slice.includes('e.target.reset()'), 'missing e.target.reset()');
});
