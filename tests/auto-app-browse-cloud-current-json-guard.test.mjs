import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const appPath = path.resolve(here, '..', 'public', 'app.js');

function sliceBrowseCloudCurrent(full) {
  const start = full.indexOf('async function browseCloudCurrent(');
  assert.ok(start >= 0, 'browseCloudCurrent function not found in public/app.js');
  const end = full.indexOf('window.selectAndBrowseCloudDrive = function', start);
  assert.ok(end > start, 'slice end marker (window.selectAndBrowseCloudDrive) not found after browseCloudCurrent');
  return full.slice(start, end);
}

test('browseCloudCurrent does not call res.json() directly', async () => {
  const full = await readFile(appPath, 'utf8');
  const src = sliceBrowseCloudCurrent(full);
  assert.equal(src.includes('res.json('), false, 'browseCloudCurrent must not use raw res.json()');
});

test('browseCloudCurrent parses JSON via safeReadJson(res)', async () => {
  const full = await readFile(appPath, 'utf8');
  const src = sliceBrowseCloudCurrent(full);
  assert.ok(src.includes('safeReadJson(res)'), 'expected safeReadJson(res) call');
});

test('browseCloudCurrent guards on !res.ok || !data with optional chaining and HTTP status fallback', async () => {
  const full = await readFile(appPath, 'utf8');
  const src = sliceBrowseCloudCurrent(full);
  assert.ok(src.includes('!res.ok || !data'), 'expected guard "!res.ok || !data"');
  assert.ok(src.includes('data?.error'), 'expected optional chaining "data?.error"');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP status fallback in error message');
});

test('browseCloudCurrent wraps fetch and DOM update in try/catch', async () => {
  const full = await readFile(appPath, 'utf8');
  const src = sliceBrowseCloudCurrent(full);
  assert.ok(src.includes('try {'), 'expected try block');
  assert.ok(src.includes('catch (err)'), 'expected catch (err) block');
  assert.ok(src.includes('err?.message'), 'expected err?.message usage in catch handler');
});
