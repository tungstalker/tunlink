import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = "document.getElementById('eco-dispatch-form')?.addEventListener('submit'";
const END = "document.getElementById('cb-tg-form')";

function sliceHandler(source) {
  const start = source.indexOf(START);
  assert.ok(start >= 0, 'eco-dispatch-form submit handler not found in public/app.js');
  const end = source.indexOf(END, start);
  assert.ok(end > start, 'cb-tg-form anchor not found after eco-dispatch-form handler');
  return source.slice(start, end);
}

test('eco-dispatch-form parses response via safeReadJson (no raw res.json())', () => {
  const handlerSrc = sliceHandler(src);
  assert.match(handlerSrc, /await\s+safeReadJson\(res\)/, 'handler must use await safeReadJson(res)');
  assert.doesNotMatch(handlerSrc, /await\s+res\.json\(\)/, 'handler must not use raw await res.json()');
});

test('eco-dispatch-form guards res.ok && data and uses optional chaining for error', () => {
  const handlerSrc = sliceHandler(src);
  assert.match(handlerSrc, /res\.ok\s*&&\s*data/, 'handler must check res.ok && data');
  assert.match(handlerSrc, /data\?\.error/, 'handler must read data?.error');
});

test('eco-dispatch-form has catch(err) with err?.message and preserves finally re-enable', () => {
  const handlerSrc = sliceHandler(src);
  assert.match(handlerSrc, /\}\s*catch\s*\(err\)\s*\{/, 'handler must include a catch (err) block');
  assert.match(handlerSrc, /err\?\.message/, 'catch block must surface err?.message');
  assert.match(handlerSrc, /\}\s*finally\s*\{/, 'handler must preserve the finally block');
  assert.match(handlerSrc, /if\s*\(btn\)\s*btn\.disabled\s*=\s*false;/, 'finally must re-enable submit button');
});

test('eco-dispatch-form null-guards outBox before writing HTML', () => {
  const handlerSrc = sliceHandler(src);
  const writes = handlerSrc.match(/outBox\.innerHTML\s*=/g) || [];
  const guards = handlerSrc.match(/if\s*\(outBox\)/g) || [];
  assert.ok(writes.length >= 2, 'expected at least two outBox.innerHTML writes (success + error)');
  assert.ok(guards.length >= writes.length, `expected outBox null-guards (${guards.length}) >= writes (${writes.length})`);
});
