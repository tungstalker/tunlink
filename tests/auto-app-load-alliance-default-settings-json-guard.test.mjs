import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = join(HERE, '..', 'public', 'app.js');
const SRC = readFileSync(APP_JS, 'utf8');

const START_MARKER = 'async function loadAllianceDefaultSettings()';
const END_MARKER = "document.getElementById('btn-request-control-access')";
const MAX_SLICE = 6000;

function getHandlerSlice() {
  const start = SRC.indexOf(START_MARKER);
  assert.notEqual(start, -1, 'loadAllianceDefaultSettings handler not found in public/app.js');
  let end = SRC.indexOf(END_MARKER, start);
  if (end === -1) end = start + 2500;
  end = Math.min(end, start + MAX_SLICE, SRC.length);
  return SRC.slice(start, end);
}

test('loadAllianceDefaultSettings still fetches /api/alliance/defaults', () => {
  const slice = getHandlerSlice();
  assert.match(slice, /await fetch\('\/api\/alliance\/defaults'\)/);
  assert.match(slice, /if \(!res\.ok\) return;/);
});

test('loadAllianceDefaultSettings parses the response through safeReadJson', () => {
  const slice = getHandlerSlice();
  assert.ok(
    slice.includes('safeReadJson(res)'),
    'expected `safeReadJson(res)` inside loadAllianceDefaultSettings'
  );
});

test('loadAllianceDefaultSettings bails out when JSON parsing fails', () => {
  const slice = getHandlerSlice();
  assert.ok(
    slice.includes('if (!data) return;'),
    'expected null-guard `if (!data) return;` after safeReadJson'
  );
  const guardIdx = slice.indexOf('if (!data) return;');
  const useIdx = slice.indexOf('data.defaultChatAlliance');
  assert.ok(useIdx > guardIdx, 'null-guard must run before data.defaultChatAlliance is read');
});

test('loadAllianceDefaultSettings keeps reading defaultChatAlliance', () => {
  const slice = getHandlerSlice();
  assert.ok(
    slice.includes('data.defaultChatAlliance'),
    'expected `data.defaultChatAlliance` usage to be preserved'
  );
});

test('loadAllianceDefaultSettings has no bare await res.json()', () => {
  const slice = getHandlerSlice();
  assert.equal(
    slice.includes('await res.json()'),
    false,
    'bare `await res.json()` must be removed from loadAllianceDefaultSettings'
  );
});

test('safeReadJson helper is available in public/app.js', () => {
  assert.match(
    SRC,
    /(?:function\s+safeReadJson|safeReadJson\s*=)/,
    'safeReadJson helper definition not found in public/app.js'
  );
});
