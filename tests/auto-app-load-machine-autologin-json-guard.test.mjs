import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const source = readFileSync(appPath, 'utf8');

const START_MARKER = 'async function loadMachineAutoLogin(';
const END_MARKER = "document.getElementById('msw-grid')?.addEventListener";

const startIdx = source.indexOf(START_MARKER);
const endIdx = startIdx >= 0 ? source.indexOf(END_MARKER, startIdx + START_MARKER.length) : -1;

const slice = startIdx >= 0 && endIdx > startIdx ? source.slice(startIdx, endIdx) : '';

test('loadMachineAutoLogin slice can be located in public/app.js', () => {
  assert.ok(startIdx >= 0, 'start marker not found: ' + START_MARKER);
  assert.ok(endIdx > startIdx, 'end marker not found after start: ' + END_MARKER);
  assert.ok(slice.length > 0, 'slice is empty');
});

test('loadMachineAutoLogin parses the response via safeReadJson(res)', () => {
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res) in loadMachineAutoLogin');
});

test('loadMachineAutoLogin has no bare await res.json()', () => {
  assert.equal(
    slice.includes('await res.json()'),
    false,
    'bare `await res.json()` must not remain in loadMachineAutoLogin'
  );
});

test('loadMachineAutoLogin guards on !res.ok || !data', () => {
  assert.ok(slice.includes('!res.ok || !data'), 'expected guard `!res.ok || !data`');
});

test('loadMachineAutoLogin keeps CONTROL_PERMISSION_REQUIRED handling', () => {
  assert.ok(slice.includes('CONTROL_PERMISSION_REQUIRED'), 'expected CONTROL_PERMISSION_REQUIRED branch');
  assert.ok(slice.includes('res.status === 403'), 'expected 403 status check');
});
