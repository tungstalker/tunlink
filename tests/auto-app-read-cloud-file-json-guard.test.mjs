import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START = 'window.readCloudFileToEditor = async function';
const END = 'window.deleteCloudFileEntry';

function sliceReadHandler(src) {
  const start = src.indexOf(START);
  assert.notEqual(start, -1, 'missing window.readCloudFileToEditor in public/app.js');
  const end = src.indexOf(END, start + START.length);
  assert.notEqual(end, -1, 'missing window.deleteCloudFileEntry after readCloudFileToEditor');
  return src.slice(start, end);
}

test('readCloudFileToEditor: JSON parse guard + try/catch', () => {
  const handlerSrc = sliceReadHandler(appSrc);
  assert.ok(handlerSrc.includes('try {'), 'handler must be wrapped in try {');
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'handler must use await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'handler must not use raw await res.json()');
  assert.ok(handlerSrc.includes('!res.ok || !data'), 'handler must check !res.ok || !data');
  assert.ok(handlerSrc.includes('data?.error'), 'handler must use data?.error');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'handler must have } catch (err) {');
  assert.ok(handlerSrc.includes('err?.message'), 'handler must use err?.message');
  assert.ok(handlerSrc.includes('data.name || relPath'), 'toast must fall back to relPath');
});

test('readCloudFileToEditor: fetch + safeReadJson nằm bên trong try block', () => {
  const handlerSrc = sliceReadHandler(appSrc);
  const tryIdx = handlerSrc.indexOf('try {');
  const fetchIdx = handlerSrc.indexOf('await fetch(endpoint');
  const jsonIdx = handlerSrc.indexOf('await safeReadJson(res)');
  const catchIdx = handlerSrc.indexOf('} catch (err) {');
  assert.ok(tryIdx !== -1, 'try block missing');
  assert.ok(fetchIdx > tryIdx, 'fetch must be inside try');
  assert.ok(jsonIdx > tryIdx, 'safeReadJson must be inside try');
  assert.ok(catchIdx > jsonIdx, 'catch must follow safeReadJson');
});
