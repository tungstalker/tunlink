import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function / eval / vm / process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(here);
const appPath = join(repoRoot, 'public', 'app.js');
const source = readFileSync(appPath, 'utf8');

const START = 'async function triggerQuickJoinCurrentSwarm()';
const END = 'let joinModalProbedAgent = null;';

const startIdx = source.indexOf(START);
const endIdx = startIdx >= 0 ? source.indexOf(END, startIdx + START.length) : -1;

const slice = startIdx >= 0 && endIdx > startIdx ? source.slice(startIdx, endIdx) : '';

test('triggerQuickJoinCurrentSwarm slice is locatable in public/app.js', () => {
  assert.ok(startIdx >= 0, 'missing start marker: ' + START);
  assert.ok(endIdx > startIdx, 'missing end marker after start: ' + END);
  assert.ok(slice.length > 200 && slice.length < 20000, 'unexpected slice size: ' + slice.length);
});

test('invite-create response is parsed via safeReadJson with optional chaining', () => {
  assert.ok(slice.includes('safeReadJson(invRes)'), 'expected safeReadJson(invRes)');
  assert.ok(!slice.includes('invRes.json()'), 'bare invRes.json() must be removed');
  assert.ok(slice.includes('invData?.invite?.token'), 'expected invData?.invite?.token');
  assert.ok(slice.includes('invData?.token'), 'expected invData?.token');
});

test('join response is parsed via safeReadJson and guarded', () => {
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res)');
  assert.ok(!slice.includes('res.json()'), 'bare res.json() must be removed');
  assert.ok(slice.includes('!res.ok || !data?.ok'), 'expected guarded ok check !res.ok || !data?.ok');
  assert.ok(slice.includes('data?.error'), 'expected optional chaining on data.error');
  assert.ok(slice.includes('HTTP ${res.status}'), 'expected HTTP status fallback in toast');
});

test('catch guard tolerates errors without a message', () => {
  assert.ok(slice.includes('err?.message'), 'expected err?.message guard');
  assert.ok(slice.includes('Không thể kết nối Swarm'), 'expected fallback connection message');
  assert.ok(!slice.includes('${err.message}'), 'unguarded err.message must be removed');
});

test('slice stays scoped to triggerQuickJoinCurrentSwarm', () => {
  assert.ok(slice.startsWith(START));
  assert.ok(!slice.includes(END));
});
