import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const full = readFileSync(appPath, 'utf8');

const START = 'async function submitPairKeypad()';
const END = "document.getElementById('pair-numpad-grid')?.addEventListener('click',";

const startIdx = full.indexOf(START);
const endIdx = startIdx >= 0 ? full.indexOf(END, startIdx + START.length) : -1;

const src = startIdx >= 0
  ? full.slice(startIdx, endIdx > startIdx ? endIdx : full.length)
  : '';

test('submitPairKeypad source slice can be located in public/app.js', () => {
  assert.ok(startIdx >= 0, 'start marker "async function submitPairKeypad()" not found');
  assert.ok(endIdx > startIdx, 'end marker for pair-numpad-grid listener not found');
  assert.ok(src.length > 0, 'submitPairKeypad slice is empty');
});

test('submitPairKeypad parses JSON via safeReadJson instead of raw res.json()', () => {
  assert.equal(src.includes('res.json('), false, 'raw res.json( call must be removed');
  assert.ok(src.includes('safeReadJson(res)'), 'safeReadJson(res) must be used');
});

test('submitPairKeypad guards against null/undefined JSON payload', () => {
  assert.ok(src.includes('!res.ok || !data'), 'must check !res.ok || !data');
  assert.ok(src.includes('data?.error'), 'must use optional chaining on data?.error');
});

test('submitPairKeypad surfaces HTTP status in error message', () => {
  assert.ok(src.includes('HTTP ${res.status}'), 'error message must include HTTP ${res.status}');
});

test('submitPairKeypad catch block uses optional chaining on err', () => {
  assert.ok(src.includes('err?.message'), 'catch block must use err?.message');
});
