import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = resolve(HERE, '..', 'public', 'app.js');

const START_MARK = 'async function loadGpuFan(';
const END_MARK = 'async function saveGpuFan(';

const src = readFileSync(APP_JS, 'utf8');
const startIdx = src.indexOf(START_MARK);
const endIdx = startIdx === -1 ? -1 : src.indexOf(END_MARK, startIdx + START_MARK.length);
const slice = startIdx !== -1 && endIdx !== -1 ? src.slice(startIdx, endIdx) : '';

test('can locate the loadGpuFan slice in public/app.js', () => {
  assert.notEqual(startIdx, -1, 'khong tim thay "async function loadGpuFan(" trong public/app.js');
  assert.notEqual(endIdx, -1, 'khong tim thay "async function saveGpuFan(" sau loadGpuFan');
  assert.ok(endIdx > startIdx, 'saveGpuFan phai nam sau loadGpuFan');
  assert.ok(slice.length > 200, 'slice loadGpuFan qua ngan, sai bien gioi');
});

test('loadGpuFan parses the response with safeReadJson(res)', () => {
  assert.ok(slice.includes('safeReadJson(res)'), 'loadGpuFan phai goi safeReadJson(res)');
  assert.ok(
    slice.includes('const d = await safeReadJson(res);'),
    'loadGpuFan phai gan d = await safeReadJson(res);'
  );
});

test('loadGpuFan has no bare await res.json()', () => {
  const bareJson = /await\s+res\.json\s*\(\s*\)/.test(slice);
  assert.equal(bareJson, false, 'loadGpuFan van con "await res.json()" tran - phai dung safeReadJson(res)');
});

test('loadGpuFan guards on !res.ok || !d and reads d?.error safely', () => {
  assert.ok(slice.includes('!res.ok || !d'), 'thieu dieu kien "!res.ok || !d"');
  assert.ok(slice.includes('d?.error'), 'thieu optional chaining "d?.error"');
  assert.ok(
    slice.includes("if (!res.ok || !d) throw new Error(d?.error || ('HTTP ' + res.status));"),
    'dong guard loi khong dung dang yeu cau'
  );
});

test('loadGpuFan keeps its catch (err) handler', () => {
  assert.ok(slice.includes('catch (err)'), 'loadGpuFan phai con khoi "catch (err)"');
});

test('loadGpuFan still targets the gpu fan endpoints via meshOrLocalFetch', () => {
  assert.ok(slice.includes('meshOrLocalFetch(id'), 'loadGpuFan phai goi meshOrLocalFetch(id, ...)');
  assert.ok(slice.includes("localPath: '/api/gpu/fan'"), 'thieu localPath /api/gpu/fan');
  assert.ok(
    slice.includes("meshPath: '/api/mesh/gpu/fan?nodeId='"),
    'thieu meshPath /api/mesh/gpu/fan?nodeId='
  );
});

test('safeReadJson helper exists in public/app.js', () => {
  assert.ok(src.includes('safeReadJson'), 'public/app.js khong co safeReadJson');
});
