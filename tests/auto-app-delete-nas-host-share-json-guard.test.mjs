import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection only: no eval / new Function / vm / process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const source = readFileSync(appPath, 'utf8');

const START = 'window.deleteNasHostShare = async function';
const END = "document.getElementById('nas-preset')?.addEventListener";

const startIdx = source.indexOf(START);
const endIdx = startIdx >= 0 ? source.indexOf(END, startIdx + START.length) : -1;

test('deleteNasHostShare block can be located in public/app.js', () => {
  assert.ok(startIdx >= 0, 'start marker not found: ' + START);
  assert.ok(endIdx > startIdx, 'end marker not found after start marker');
});

const block = source.slice(startIdx, endIdx > startIdx ? endIdx : startIdx + 4000);

test('uses safeReadJson(res) and no bare await res.json()', () => {
  assert.ok(block.includes('safeReadJson(res)'), 'expected safeReadJson(res)');
  assert.ok(!block.includes('await res.json()'), 'bare await res.json() must be removed');
});

test('wraps the DELETE fetch in a try/catch guard', () => {
  assert.ok(block.includes('try {'), 'expected try {');
  assert.ok(block.includes('catch (err)'), 'expected catch (err)');
});

test('guards optional data access and reports HTTP status', () => {
  assert.ok(block.includes('res.ok && data?.ok'), 'expected res.ok && data?.ok');
  assert.ok(block.includes('data?.error'), 'expected data?.error');
  assert.ok(block.includes('HTTP ${res.status}'), 'expected HTTP ${res.status}');
});

test('catch branch surfaces err?.message through showToast', () => {
  assert.ok(block.includes('err?.message'), 'expected err?.message');
  assert.ok(block.includes('showToast'), 'expected showToast usage');
});
