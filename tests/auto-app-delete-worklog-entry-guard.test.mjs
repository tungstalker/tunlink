import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);
const START = 'window.deleteWorklogEntry = async function (id) {';
const END = "document.getElementById('worklog-filter-node')?.addEventListener('change',";

async function readDeleteWorklogSlice() {
  const src = await readFile(APP_URL, 'utf8');
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'khong tim thay window.deleteWorklogEntry trong public/app.js');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'khong tim thay neo worklog-filter-node sau deleteWorklogEntry');
  return src.slice(start, end);
}

test('deleteWorklogEntry guards fetch with try/catch', async () => {
  const slice = await readDeleteWorklogSlice();
  assert.ok(slice.includes('try {'), 'thieu try { quanh fetch');
  assert.ok(slice.includes('catch (err)'), 'thieu catch (err)');
});

test('deleteWorklogEntry parses response body via safeReadJson', async () => {
  const slice = await readDeleteWorklogSlice();
  assert.ok(slice.includes('safeReadJson(res)'), 'thieu safeReadJson(res)');
});

test('deleteWorklogEntry reports server-side error details', async () => {
  const slice = await readDeleteWorklogSlice();
  assert.ok(slice.includes('out?.error'), 'thieu out?.error');
  assert.ok(slice.includes('HTTP ${res.status}'), 'thieu HTTP ${res.status}');
});

test('deleteWorklogEntry reports network failure details', async () => {
  const slice = await readDeleteWorklogSlice();
  assert.ok(slice.includes('err?.message'), 'thieu err?.message');
});
