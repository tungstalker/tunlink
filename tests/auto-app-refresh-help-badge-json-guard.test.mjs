import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no process.cwd(), no node:vm, no eval, no new Function.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');

const appSrc = await readFile(appJsPath, 'utf8');

const START_MARK = 'async function refreshHelpBadge()';
const END_MARK = 'window.refreshHelpBadge = refreshHelpBadge;';

function sliceRefreshHelpBadge(source) {
  const start = source.indexOf(START_MARK);
  assert.notEqual(start, -1, 'refreshHelpBadge declaration not found in public/app.js');
  const end = source.indexOf(END_MARK, start);
  assert.notEqual(end, -1, 'window.refreshHelpBadge assignment not found after refreshHelpBadge');
  return source.slice(start, end);
}

test('refreshHelpBadge parses the response through safeReadJson', () => {
  const handlerSrc = sliceRefreshHelpBadge(appSrc);
  assert.match(
    handlerSrc,
    /await\s+safeReadJson\(\s*res\s*\)/,
    'refreshHelpBadge must use await safeReadJson(res) instead of raw res.json()'
  );
});

test('refreshHelpBadge no longer calls res.json() directly', () => {
  const handlerSrc = sliceRefreshHelpBadge(appSrc);
  assert.doesNotMatch(
    handlerSrc,
    /await\s+res\.json\(\s*\)/,
    'refreshHelpBadge must not call await res.json() (unguarded JSON parse)'
  );
});

test('refreshHelpBadge bails out when the JSON payload is unusable', () => {
  const handlerSrc = sliceRefreshHelpBadge(appSrc);
  assert.match(
    handlerSrc,
    /if\s*\(\s*!data\s*\)\s*return\s*;/,
    'refreshHelpBadge must return early when safeReadJson yields null'
  );
});

test('refreshHelpBadge still reads counts.pending for the badge count', () => {
  const handlerSrc = sliceRefreshHelpBadge(appSrc);
  assert.match(
    handlerSrc,
    /data\?\.counts\?\.pending/,
    'refreshHelpBadge must keep reading data?.counts?.pending'
  );
});

test('safeReadJson helper is defined in public/app.js', () => {
  assert.match(
    appSrc,
    /async\s+function\s+safeReadJson\s*\(\s*res\s*\)\s*\{/,
    'safeReadJson helper must exist for refreshHelpBadge to use'
  );
});
