import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appJsPath = path.resolve(here, '..', 'public', 'app.js');
const appJs = readFileSync(appJsPath, 'utf8');

const START = 'async function submitNasHostSharePayload';
const END = 'window.quickShareDiskAsNas = async function';

function sliceSubmitNasHostSharePayload() {
  const start = appJs.indexOf(START);
  assert.notEqual(start, -1, 'missing START marker: ' + START);
  const end = appJs.indexOf(END, start + START.length);
  assert.notEqual(end, -1, 'missing END marker: ' + END);
  return appJs.slice(start, end);
}

test('submitNasHostSharePayload slice is found in public/app.js', () => {
  const src = sliceSubmitNasHostSharePayload();
  assert.ok(src.length > 0, 'expected non-empty function slice');
});

test('no raw .json( calls remain in submitNasHostSharePayload', () => {
  const src = sliceSubmitNasHostSharePayload();
  assert.equal(src.includes('.json('), false, 'raw .json( call must be replaced by safeReadJson');
});

test('all three responses are parsed via safeReadJson', () => {
  const src = sliceSubmitNasHostSharePayload();
  assert.ok(src.includes('safeReadJson(res)'), 'expected safeReadJson(res)');
  assert.ok(src.includes('safeReadJson(credRes)'), 'expected safeReadJson(credRes)');
  assert.ok(src.includes('safeReadJson(hubRegRes)'), 'expected safeReadJson(hubRegRes)');
});

test('response fields are read with optional chaining', () => {
  const src = sliceSubmitNasHostSharePayload();
  assert.ok(src.includes('data?.ok'), 'expected data?.ok');
  assert.ok(src.includes('data?.error'), 'expected data?.error');
  assert.ok(src.includes('hubRegData?.cloudHub'), 'expected hubRegData?.cloudHub');
});

test('HTTP status fallback message is preserved', () => {
  const src = sliceSubmitNasHostSharePayload();
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback');
});
