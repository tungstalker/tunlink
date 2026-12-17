import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const appPath = resolve(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = 'async function confirmLeaveSwarm(';
const END = 'function updateRemoteJoinSwarmBanner()';

function handlerSlice() {
  const start = src.indexOf(START);
  assert.notEqual(start, -1, 'Khong tim thay "async function confirmLeaveSwarm(" trong public/app.js');
  const end = src.indexOf(END, start);
  assert.notEqual(end, -1, 'Khong tim thay "function updateRemoteJoinSwarmBanner()" sau confirmLeaveSwarm');
  return src.slice(start, end);
}

test('confirmLeaveSwarm dung safeReadJson(res) thay cho res.json() truyen thong', () => {
  const slice = handlerSlice();
  assert.ok(slice.includes('safeReadJson(res)'), 'thieu safeReadJson(res)');
  assert.match(slice, /await\s+safeReadJson\(\s*res\s*\)/, 'thieu "await safeReadJson(res)"');
  assert.ok(
    !/await\s+res\.json\(\s*\)/.test(slice),
    'confirmLeaveSwarm van con "await res.json()" (khong guard JSON loi)'
  );
});

test('confirmLeaveSwarm guard null data va fallback HTTP status', () => {
  const slice = handlerSlice();
  assert.ok(slice.includes('!res.ok || !data || data.ok === false'), 'thieu guard "!data" trong dieu kien that bai');
  assert.ok(slice.includes('data?.error'), 'thieu optional chaining "data?.error"');
  assert.ok(slice.includes('HTTP ${res.status}'), 'thieu fallback "HTTP ${res.status}"');
});

test('confirmLeaveSwarm catch guard an toan va refresh mesh', () => {
  const slice = handlerSlice();
  assert.ok(slice.includes('err?.message'), 'thieu guard "err?.message" trong catch');
  assert.ok(slice.includes('await fetchMesh()'), 'thieu "await fetchMesh()" sau khi roi Swarm thanh cong');
});
