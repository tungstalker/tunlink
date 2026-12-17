import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appJsPath, 'utf8');

const FN_START = 'async function refreshNasDropsList(';
const FN_END = 'window.copyTextValue = async function';

function extractRefreshNasDropsList() {
  const start = appSrc.indexOf(FN_START);
  assert.notEqual(start, -1, 'refreshNasDropsList definition not found in public/app.js');
  const end = appSrc.indexOf(FN_END, start);
  assert.notEqual(end, -1, 'anchor "window.copyTextValue = async function" not found after refreshNasDropsList');
  return appSrc.slice(start, end);
}

test('refreshNasDropsList parses response via safeReadJson', () => {
  const fnSrc = extractRefreshNasDropsList();
  assert.match(
    fnSrc,
    /await\s+safeReadJson\(\s*res\s*\)/,
    'refreshNasDropsList must use `await safeReadJson(res)` for hardened JSON parsing'
  );
});

test('refreshNasDropsList no longer calls raw res.json()', () => {
  const fnSrc = extractRefreshNasDropsList();
  assert.equal(
    /await\s+res\.json\(\s*\)/.test(fnSrc),
    false,
    'refreshNasDropsList must not contain `await res.json()` anymore'
  );
});

test('refreshNasDropsList bails out when JSON payload is invalid', () => {
  const fnSrc = extractRefreshNasDropsList();
  assert.ok(
    fnSrc.includes('if (!data) return;'),
    'refreshNasDropsList must guard with `if (!data) return;` after safeReadJson'
  );
});

test('safeReadJson helper is available in public/app.js', () => {
  assert.match(
    appSrc,
    /function\s+safeReadJson\s*\(/,
    'safeReadJson helper must be defined in public/app.js'
  );
});
