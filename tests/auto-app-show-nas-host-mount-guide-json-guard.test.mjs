import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appPath = path.resolve(here, '..', 'public', 'app.js');
const full = fs.readFileSync(appPath, 'utf8');

const START = 'window.showNasHostMountGuide = async function';
const END = 'window.rotateNasHostPassword = async function';

function sliceGuide() {
  const i = full.indexOf(START);
  assert.notEqual(i, -1, 'START marker not found in public/app.js');
  const j = full.indexOf(END, i + START.length);
  assert.notEqual(j, -1, 'END marker not found in public/app.js');
  return full.slice(i, j);
}

test('showNasHostMountGuide parses JSON via safeReadJson, not res.json()', () => {
  const src = sliceGuide();
  assert.equal(src.includes('res.json('), false, 'must not call res.json() directly');
  assert.equal(src.includes('safeReadJson(res)'), true, 'must use safeReadJson(res)');
});

test('showNasHostMountGuide guards optional payload fields and reports HTTP status', () => {
  const src = sliceGuide();
  assert.equal(src.includes('c?.ok'), true, 'must use optional chaining on c.ok');
  assert.equal(src.includes('c?.error'), true, 'must use optional chaining on c.error');
  assert.equal(src.includes('HTTP ${res.status}'), true, 'must include HTTP status fallback');
});

test('showNasHostMountGuide wraps fetch and DOM update in try/catch', () => {
  const src = sliceGuide();
  assert.equal(src.includes('try {'), true, 'must open a try block');
  assert.equal(src.includes('catch (err)'), true, 'must catch errors');
  assert.equal(src.includes('err?.message'), true, 'must read err?.message');
  assert.ok(
    src.indexOf('try {') < src.indexOf('catch (err)'),
    'try block must appear before catch block'
  );
});
