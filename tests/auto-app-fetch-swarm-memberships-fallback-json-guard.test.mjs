import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const source = readFileSync(appPath, 'utf8');

const START = 'async function fetchSwarmMembershipsFallback()';
const END = 'function populateSwarmSelectElement(';

function handlerSlice() {
  const start = source.indexOf(START);
  assert.notEqual(start, -1, 'fetchSwarmMembershipsFallback() must exist in public/app.js');
  const end = source.indexOf(END, start + START.length);
  assert.notEqual(end, -1, 'populateSwarmSelectElement() marker must follow fetchSwarmMembershipsFallback()');
  const slice = source.slice(start, end);
  assert.ok(slice.length > 0, 'handler slice must not be empty');
  return slice;
}

test('fetchSwarmMembershipsFallback parses response via safeReadJson(res)', () => {
  const slice = handlerSlice();
  assert.ok(
    slice.includes('safeReadJson(res)'),
    'expected `safeReadJson(res)` inside fetchSwarmMembershipsFallback()'
  );
});

test('fetchSwarmMembershipsFallback has no bare `await res.json()`', () => {
  const slice = handlerSlice();
  const bareJson = /await\s+res\.json\s*\(\s*\)/.exec(slice);
  assert.equal(
    bareJson,
    null,
    `found bare \`await res.json()\` in fetchSwarmMembershipsFallback(): ${bareJson && bareJson[0]}`
  );
});

test('fetchSwarmMembershipsFallback keeps swarms array guard and re-render', () => {
  const slice = handlerSlice();
  assert.ok(slice.includes('Array.isArray(data?.swarms)'), 'missing `Array.isArray(data?.swarms)` guard');
  assert.ok(slice.includes('renderMultiSwarmUI()'), 'missing `renderMultiSwarmUI()` re-render call');
  assert.ok(slice.includes('swarmMembershipsFallback = data;'), 'missing swarmMembershipsFallback assignment');
});

test('fetchSwarmMembershipsFallback still guards fetch + non-ok response', () => {
  const slice = handlerSlice();
  assert.ok(slice.includes("const res = await fetch('/api/swarm/memberships');"), 'missing memberships fetch call');
  assert.ok(slice.includes('if (!res.ok) return;'), 'missing `if (!res.ok) return;` guard');
  assert.ok(slice.includes('swarmFallbackAttempted = true;'), 'missing swarmFallbackAttempted flag');
});

test('safeReadJson helper is available in public/app.js', () => {
  assert.ok(
    /function\s+safeReadJson\s*\(/.test(source) || /const\s+safeReadJson\s*=/.test(source),
    'safeReadJson helper must be defined in public/app.js'
  );
});
