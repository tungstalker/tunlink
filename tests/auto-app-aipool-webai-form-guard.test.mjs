import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);
const START = "document.getElementById('aipool-webai-form')?.addEventListener('submit', async (e) => {";
const END = "window.testWebAiChannel = async (id) => {";

async function loadHandlerSource() {
  const full = await readFile(APP_URL, 'utf8');
  const start = full.indexOf(START);
  assert.ok(start >= 0, 'start marker for aipool-webai-form submit handler not found');
  const end = full.indexOf(END, start);
  assert.ok(end > start, 'end marker for aipool-webai-form submit handler not found');
  return full.slice(start, end);
}

test('aipool-webai-form submit handler wraps fetch in try/catch', async () => {
  const src = await loadHandlerSource();
  assert.ok(src.includes('try {'), 'handler must wrap fetch in a try block');
  assert.ok(src.includes('catch (err)'), 'handler must catch errors from fetch');
});

test('aipool-webai-form submit handler uses safeReadJson instead of res.json()', async () => {
  const src = await loadHandlerSource();
  assert.ok(!src.includes('res.json('), 'handler must not call res.json() directly');
  assert.ok(src.includes('safeReadJson(res)'), 'handler must parse the response via safeReadJson(res)');
});

test('aipool-webai-form submit handler surfaces error details and HTTP status fallback', async () => {
  const src = await loadHandlerSource();
  assert.ok(src.includes('data?.error'), 'handler must surface data?.error when present');
  assert.ok(src.includes('HTTP ${res.status}'), 'handler must fall back to the HTTP status when no error message exists');
  assert.ok(src.includes('err?.message'), 'handler must surface err?.message on network failure');
});
