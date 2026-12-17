import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);
const START = "document.getElementById('nodename-form').addEventListener('submit', async (e) => {";
const END = "document.getElementById('task-form')?.addEventListener('submit',";

async function readHandlerSlice() {
  const src = await readFile(APP_URL, 'utf8');
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'nodename-form submit handler anchor not found in public/app.js');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'task-form submit handler anchor not found after nodename-form handler');
  return src.slice(start, end);
}

test('nodename-form submit handler wraps slotApiFetch in try/catch', async () => {
  const src = await readHandlerSlice();
  assert.ok(src.includes('try {'), 'expected a try block around the fetch call');
  assert.ok(src.includes('catch (err)'), 'expected a catch (err) block for network failures');
});

test('nodename-form submit handler parses error body via safeReadJson', async () => {
  const src = await readHandlerSlice();
  assert.ok(src.includes('safeReadJson(res)'), 'expected safeReadJson(res) to parse the response');
  assert.ok(src.includes('out?.error'), 'expected out?.error fallback in the error toast');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback in the error toast');
});

test('nodename-form submit handler surfaces connection errors', async () => {
  const src = await readHandlerSlice();
  assert.ok(src.includes('err?.message'), 'expected err?.message fallback in the catch branch');
});

test('nodename-form submit handler keeps success behavior intact', async () => {
  const src = await readHandlerSlice();
  assert.ok(src.includes("slotApiFetch('/api/config'"), 'expected slotApiFetch POST to /api/config');
  assert.ok(src.includes("method: 'POST'"), 'expected POST method');
  assert.ok(src.includes("document.getElementById('input-node-name').value = ''"), 'expected input clearing on success');
  assert.ok(src.includes('fetchMesh()'), 'expected mesh refresh on success');
});
