import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY.
// No new Function, no eval, no vm, no process.cwd().
const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = join(HERE, '..', 'public', 'app.js');

const START = 'async function loadMachineSoftware(';
const END = "document.getElementById('msw-filter-bar')?.addEventListener";

const source = readFileSync(APP_JS, 'utf8');
const startIdx = source.indexOf(START);
const endIdx = startIdx >= 0 ? source.indexOf(END, startIdx + START.length) : -1;
const slice = startIdx >= 0 && endIdx > startIdx ? source.slice(startIdx, endIdx) : '';

test('locates the loadMachineSoftware slice inside public/app.js', () => {
  assert.ok(startIdx >= 0, 'start marker not found: ' + START);
  assert.ok(endIdx > startIdx, 'end marker not found: ' + END);
  assert.ok(slice.length > 0, 'empty slice');
});

test('loadMachineSoftware parses the response via safeReadJson(res)', () => {
  assert.ok(
    slice.includes('safeReadJson(res)'),
    'expected safeReadJson(res) inside loadMachineSoftware'
  );
});

test('loadMachineSoftware guards with !res.ok || !data', () => {
  assert.ok(
    slice.includes('!res.ok || !data'),
    'expected !res.ok || !data inside loadMachineSoftware'
  );
});

test('loadMachineSoftware keeps CONTROL_PERMISSION_REQUIRED handling', () => {
  const hasCode = slice.includes('CONTROL_PERMISSION_REQUIRED');
  const hasHelper = slice.includes('handleControlPermissionError');
  assert.ok(
    hasCode || hasHelper,
    'expected CONTROL_PERMISSION_REQUIRED (or handleControlPermissionError) inside loadMachineSoftware'
  );
});

test('loadMachineSoftware has no bare await res.json()', () => {
  const bare = slice.match(/await\s+res\.json\(\)(?!\s*\.catch)/g);
  assert.equal(bare, null, 'found bare await res.json() in loadMachineSoftware');
});

test('loadMachineSoftware hardened block matches the expected shape', () => {
  const hardened =
    /const\s+data\s*=\s*await\s+safeReadJson\(res\)\s*;\s*if\s*\(\s*!res\.ok\s*\|\|\s*!data\s*\)\s*\{/;
  assert.ok(hardened.test(slice), 'expected hardened safeReadJson + guard sequence');
});
