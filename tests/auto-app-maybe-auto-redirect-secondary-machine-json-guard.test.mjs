import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const appPath = resolve(here, '..', 'public', 'app.js');

const START = 'async function maybeAutoRedirectSecondaryMachine(';
const END = 'function safeReloadAfterUpdate(';

function readAppSource() {
  return readFileSync(appPath, 'utf8');
}

function sliceTargetFn(full) {
  const start = full.indexOf(START);
  assert.notEqual(start, -1, 'maybeAutoRedirectSecondaryMachine() not found in public/app.js');
  const end = full.indexOf(END, start);
  assert.notEqual(end, -1, 'safeReloadAfterUpdate() not found after maybeAutoRedirectSecondaryMachine()');
  return full.slice(start, end);
}

test('maybeAutoRedirectSecondaryMachine no longer calls raw r.json()', () => {
  const src = sliceTargetFn(readAppSource());
  assert.equal(src.includes('r.json('), false, 'raw r.json() must be removed from maybeAutoRedirectSecondaryMachine');
});

test('maybeAutoRedirectSecondaryMachine parses via safeReadJson(r)', () => {
  const src = sliceTargetFn(readAppSource());
  assert.equal(src.includes('safeReadJson(r)'), true, 'expected safeReadJson(r) guard in maybeAutoRedirectSecondaryMachine');
});

test('maybeAutoRedirectSecondaryMachine uses optional chaining on info', () => {
  const src = sliceTargetFn(readAppSource());
  assert.equal(src.includes('info?.matched'), true, 'expected info?.matched optional chaining in maybeAutoRedirectSecondaryMachine');
});
