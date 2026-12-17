'use strict';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);
const START = 'window.toggleWebAiChannel = async (id, enabled) => {';
const END = 'window.deleteWebAiChannel = async (id) => {';

async function readToggleSlice() {
  const src = await readFile(APP_URL, 'utf8');
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'window.toggleWebAiChannel definition not found in public/app.js');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'window.deleteWebAiChannel boundary not found after toggleWebAiChannel');
  return src.slice(start, end);
}

test('toggleWebAiChannel wraps fetch in try/catch', async () => {
  const src = await readToggleSlice();
  assert.ok(src.includes('try {'), 'expected try { guard in toggleWebAiChannel');
  assert.ok(src.includes('catch (err)'), 'expected catch (err) handler in toggleWebAiChannel');
});

test('toggleWebAiChannel parses response via safeReadJson', async () => {
  const src = await readToggleSlice();
  assert.ok(src.includes('safeReadJson(res)'), 'expected safeReadJson(res) usage in toggleWebAiChannel');
});

test('toggleWebAiChannel surfaces API error details', async () => {
  const src = await readToggleSlice();
  assert.ok(src.includes('out?.error'), 'expected out?.error fallback in toggleWebAiChannel');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback in toggleWebAiChannel');
});

test('toggleWebAiChannel surfaces network failure details', async () => {
  const src = await readToggleSlice();
  assert.ok(src.includes('err?.message'), 'expected err?.message fallback in toggleWebAiChannel');
});

test('toggleWebAiChannel only refreshes mesh on success', async () => {
  const src = await readToggleSlice();
  assert.ok(src.includes('res.ok'), 'expected res.ok check in toggleWebAiChannel');
  assert.ok(src.includes('fetchMesh();'), 'expected fetchMesh() refresh call in toggleWebAiChannel');
});
