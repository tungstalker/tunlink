import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);
const START = 'window.deleteWebAiChannel = async (id) => {';
const END = 'let apDragActive = false;';

async function readDeleteWebAiChannelSlice() {
  const src = await readFile(APP_URL, 'utf8');
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'public/app.js must define window.deleteWebAiChannel');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'public/app.js must contain the apDragActive anchor after window.deleteWebAiChannel');
  return src.slice(start, end);
}

test('deleteWebAiChannel wraps fetch in try/catch', async () => {
  const slice = await readDeleteWebAiChannelSlice();
  assert.ok(slice.includes('try {'), 'expected try { guard');
  assert.ok(slice.includes('catch (err)'), 'expected catch (err) handler');
});

test('deleteWebAiChannel parses response safely and checks res.ok', async () => {
  const slice = await readDeleteWebAiChannelSlice();
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res) usage');
  assert.ok(slice.includes('res.ok'), 'expected res.ok check');
  assert.ok(slice.includes('out?.ok !== false'), 'expected out?.ok !== false check');
});

test('deleteWebAiChannel surfaces error details in toast', async () => {
  const slice = await readDeleteWebAiChannelSlice();
  assert.ok(slice.includes('out?.error'), 'expected out?.error fallback');
  assert.ok(slice.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback');
  assert.ok(slice.includes('err?.message'), 'expected err?.message in catch branch');
  assert.ok(slice.includes("'error'"), 'expected error toast type');
});
