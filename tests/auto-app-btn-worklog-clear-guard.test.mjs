import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_JS = new URL('../public/app.js', import.meta.url);
const START = "document.getElementById('btn-worklog-clear')?.addEventListener('click', async () => {";
const END = "document.getElementById('btn-worklog-settings')?.addEventListener('click',";

async function readHandlerSlice() {
  const src = await readFile(APP_JS, 'utf8');
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'btn-worklog-clear click handler not found in public/app.js');
  const end = src.indexOf(END, start + START.length);
  assert.ok(end > start, 'btn-worklog-settings marker not found after clear handler');
  return src.slice(start, end);
}

test('btn-worklog-clear handler wraps fetch in try/catch', async () => {
  const slice = await readHandlerSlice();
  assert.ok(slice.includes('try {'), 'expected try { in btn-worklog-clear handler');
  assert.ok(slice.includes('catch (err)'), 'expected catch (err) in btn-worklog-clear handler');
});

test('btn-worklog-clear handler parses response via safeReadJson', async () => {
  const slice = await readHandlerSlice();
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res) in btn-worklog-clear handler');
  assert.ok(slice.includes('out?.error'), 'expected out?.error in btn-worklog-clear handler');
});

test('btn-worklog-clear handler surfaces HTTP status and network error details', async () => {
  const slice = await readHandlerSlice();
  assert.ok(slice.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback in btn-worklog-clear handler');
  assert.ok(slice.includes('err?.message'), 'expected err?.message fallback in btn-worklog-clear handler');
});

test('btn-worklog-clear handler still posts to the clear endpoint', async () => {
  const slice = await readHandlerSlice();
  assert.ok(slice.includes("fetch('/api/worklog/clear'"), 'expected fetch of /api/worklog/clear');
  assert.ok(slice.includes("method: 'POST'"), 'expected POST method for clear request');
});
