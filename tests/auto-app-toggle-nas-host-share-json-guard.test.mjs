/**
 * Regression test - iss-eb0f498a (evolve round 1/3)
 *
 * Bug: window.toggleNasHostShare in public/app.js calls `await res.json()` bare and
 * has no try/catch around the fetch + state update. When the server/proxy returns a
 * non-JSON body (HTML login gate, 502 page, empty body) or the network fails,
 * res.json() throws SyntaxError / fetch rejects -> unhandled rejection, no toast is
 * shown and the NAS share state silently desyncs.
 *
 * Expected fix: use the hoisted `safeReadJson(res)` helper, optional chaining
 * (`data?.ok`, `data?.error`, `data.share?.name`), wrap the whole body in try/catch
 * and surface `err?.message` plus the HTTP status in the fallback message.
 *
 * NOTE: only ASCII code tokens are asserted (no Vietnamese literals) and
 * process.cwd is never used - paths are resolved from import.meta.url.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = resolve(HERE, '..', 'public', 'app.js');
const full = readFileSync(APP_JS, 'utf8');

const START_MARK = 'window.toggleNasHostShare = async function';
const END_MARK = 'window.showNasHostMountGuide = async function';

// Slice the source from the start of toggleNasHostShare up to showNasHostMountGuide,
// then narrow it down to just the toggleNasHostShare function body via brace counting.
function extractToggleFn(source) {
  const start = source.indexOf(START_MARK);
  assert.notEqual(start, -1, 'missing marker: ' + START_MARK);
  const limit = source.indexOf(END_MARK, start);
  assert.notEqual(limit, -1, 'missing marker: ' + END_MARK);
  const braceStart = source.indexOf('{', start);
  assert.ok(braceStart !== -1 && braceStart < limit, 'missing opening brace for ' + START_MARK);
  let depth = 0;
  for (let i = braceStart; i < limit; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error('unbalanced braces inside ' + START_MARK);
}

const src = extractToggleFn(full);

test('static: toggleNasHostShare no longer calls bare res.json()', () => {
  assert.ok(!src.includes('res.json('), 'toggleNasHostShare still calls res.json() directly');
});

test('static: toggleNasHostShare reads the body via safeReadJson(res)', () => {
  assert.ok(src.includes('safeReadJson(res)'), 'missing safeReadJson(res) call');
  assert.ok(src.includes('await safeReadJson(res)'), 'safeReadJson(res) must be awaited');
});

test('static: toggleNasHostShare guards the payload with optional chaining', () => {
  assert.ok(src.includes('data?.ok'), 'missing data?.ok guard');
  assert.ok(src.includes('data?.error'), 'missing data?.error guard');
  assert.ok(src.includes('data.share?.name'), 'missing data.share?.name guard');
});

test('static: toggleNasHostShare reports the HTTP status in the fallback message', () => {
  assert.ok(src.includes('HTTP ${res.status}'), 'missing HTTP ${res.status} in fallback toast');
});

test('static: toggleNasHostShare wraps fetch + state update in try/catch', () => {
  assert.ok(src.includes('try {'), 'missing try { block');
  assert.ok(src.includes('catch (err)'), 'missing catch (err) block');
  assert.ok(src.includes('err?.message'), 'missing err?.message fallback');
  const tryIdx = src.indexOf('try {');
  const fetchIdx = src.indexOf('await fetch(');
  const catchIdx = src.indexOf('catch (err)');
  assert.ok(fetchIdx !== -1, 'missing await fetch( call');
  assert.ok(tryIdx < fetchIdx && fetchIdx < catchIdx, 'fetch must sit inside the try block');
});
