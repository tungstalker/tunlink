import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = 'async function submitRenameSwarm(';
const END = 'async function confirmLeaveSwarm(';

const start = src.indexOf(START);
const end = start >= 0 ? src.indexOf(END, start + START.length) : -1;

test('submitRenameSwarm slice can be located inside public/app.js', () => {
  assert.ok(start >= 0, 'khong tim thay "async function submitRenameSwarm(" trong public/app.js');
  assert.ok(end > start, 'khong tim thay "async function confirmLeaveSwarm(" sau submitRenameSwarm');
});

const slice = start >= 0 && end > start ? src.slice(start, end) : '';

test('submitRenameSwarm dung safeReadJson(res) thay cho await res.json() tran', () => {
  assert.ok(slice.includes('safeReadJson(res)'), 'thieu safeReadJson(res)');
  assert.ok(!slice.includes('await res.json()'), 'con await res.json() tran trong submitRenameSwarm');
});

test('submitRenameSwarm guard payload null/ok=false va hien thi ma HTTP', () => {
  assert.ok(slice.includes('!res.ok || !data || data.ok === false'), 'thieu guard !data');
  assert.ok(slice.includes('data?.error'), 'thieu optional chaining data?.error');
  assert.ok(slice.includes('HTTP ${res.status}'), 'thieu ma HTTP ${res.status} trong thong bao loi');
});

test('submitRenameSwarm catch guard dung err?.message', () => {
  assert.ok(slice.includes('err?.message'), 'thieu err?.message trong catch');
  assert.match(slice, /catch\s*\(err\)\s*\{[\s\S]*?err\?\.message/, 'catch(err) khong dung err?.message');
});

test('submitRenameSwarm van lam moi bang await fetchMesh()', () => {
  assert.ok(slice.includes('await fetchMesh()'), 'thieu await fetchMesh() sau khi doi ten thanh cong');
});
