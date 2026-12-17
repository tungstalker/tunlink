import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);
const START = 'window.toggleAiProvider = async (id, enabled) => {';
const END = 'window.deleteAiProvider = async (id) => {';

async function readToggleSlice() {
  const src = await readFile(APP_URL, 'utf8');
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'toggleAiProvider definition not found in public/app.js');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'deleteAiProvider anchor not found after toggleAiProvider');
  return src.slice(start, end);
}

test('toggleAiProvider guards fetch with try/catch', async () => {
  const slice = await readToggleSlice();
  assert.ok(slice.includes('try {'), 'expected try { block');
  assert.ok(slice.includes('catch (err)'), 'expected catch (err) block');
});

test('toggleAiProvider reads response via safeReadJson and checks res.ok', async () => {
  const slice = await readToggleSlice();
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res) call');
  assert.ok(slice.includes('res.ok'), 'expected res.ok check');
  assert.ok(slice.includes('out?.ok !== false'), 'expected out?.ok !== false check');
});

test('toggleAiProvider surfaces error details in toast', async () => {
  const slice = await readToggleSlice();
  assert.ok(slice.includes('out?.error'), 'expected out?.error fallback');
  assert.ok(slice.includes('HTTP ${res.status}'), 'expected HTTP status fallback');
  assert.ok(slice.includes('err?.message'), 'expected err?.message fallback');
});

test('toggleAiProvider only refreshes mesh on success', async () => {
  const slice = await readToggleSlice();
  const okIdx = slice.indexOf('fetchMesh();');
  const tryIdx = slice.indexOf('try {');
  assert.ok(okIdx > tryIdx, 'fetchMesh() should be inside the guarded try block');
});
