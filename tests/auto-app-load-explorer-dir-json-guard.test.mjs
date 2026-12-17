import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_PATH = fileURLToPath(new URL('../public/app.js', import.meta.url));
const START_MARKER = 'async function loadExplorerDir(';
const END_MARKER = 'window.browseExplorerPath = function';

function readExplorerDirSource() {
  const full = readFileSync(APP_PATH, 'utf8');
  const start = full.indexOf(START_MARKER);
  assert.ok(start >= 0, 'START marker not found: ' + START_MARKER);
  const end = full.indexOf(END_MARKER, start);
  assert.ok(end > start, 'END marker not found after loadExplorerDir: ' + END_MARKER);
  return full.slice(start, end);
}

test('loadExplorerDir does not call raw res.json()', () => {
  const src = readExplorerDirSource();
  assert.equal(src.includes('res.json('), false, 'raw res.json( must be removed from loadExplorerDir');
});

test('loadExplorerDir parses JSON via safeReadJson(res)', () => {
  const src = readExplorerDirSource();
  assert.ok(src.includes('safeReadJson(res)'), 'expected safeReadJson(res) in loadExplorerDir');
});

test('loadExplorerDir guards against null/undefined payload', () => {
  const src = readExplorerDirSource();
  assert.ok(src.includes('!res.ok || !data'), 'expected "!res.ok || !data" guard in loadExplorerDir');
});

test('loadExplorerDir uses optional chaining on data.error with HTTP status fallback', () => {
  const src = readExplorerDirSource();
  assert.ok(src.includes('data?.error'), 'expected data?.error in loadExplorerDir');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP status fallback text in loadExplorerDir');
});

test('loadExplorerDir catch block uses optional chaining on err.message', () => {
  const src = readExplorerDirSource();
  assert.ok(src.includes('err?.message'), 'expected err?.message in loadExplorerDir catch block');
});
