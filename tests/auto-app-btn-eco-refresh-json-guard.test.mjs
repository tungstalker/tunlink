import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const APP_JS = join(ROOT, 'public', 'app.js');

const START = "document.getElementById('btn-eco-refresh')?.addEventListener";
const END = 'window.launchEcoApp = async function';

async function handlerSlice() {
  const src = await readFile(APP_JS, 'utf8');
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'btn-eco-refresh click handler missing in public/app.js');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'window.launchEcoApp anchor missing after btn-eco-refresh handler');
  return src.slice(start, end);
}

test('btn-eco-refresh: parses response JSON via safeReadJson (no bare res.json)', async () => {
  const slice = await handlerSlice();
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res) in btn-eco-refresh handler');
  assert.ok(!/await\s+res\.json\(\)/.test(slice), 'bare await res.json() must be removed from btn-eco-refresh handler');
});

test('btn-eco-refresh: fetch is wrapped in try/catch guard', async () => {
  const slice = await handlerSlice();
  assert.ok(slice.includes('try {'), 'expected try { guard in btn-eco-refresh handler');
  assert.ok(slice.includes('catch (err)'), 'expected catch (err) guard in btn-eco-refresh handler');
  assert.ok(slice.includes('err?.message'), 'expected err?.message fallback in btn-eco-refresh handler');
});

test('btn-eco-refresh: guards on res.ok && data && meshData', async () => {
  const slice = await handlerSlice();
  assert.ok(slice.includes('res.ok && data && meshData'), 'expected res.ok && data && meshData guard');
});

test('btn-eco-refresh: reports HTTP status and surfaces errors via showToast', async () => {
  const slice = await handlerSlice();
  assert.ok(slice.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} in error toast');
  assert.ok(slice.includes('showToast'), 'expected showToast usage in btn-eco-refresh handler');
});
