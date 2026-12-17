import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);
const START = "document.getElementById('btn-cd-launch')?.addEventListener('click', async () => {";
const END = "document.getElementById('btn-cd-install')?.addEventListener('click',";

async function loadLaunchSegment() {
  const full = await readFile(APP_URL, 'utf8');
  const startIdx = full.indexOf(START);
  assert.notEqual(startIdx, -1, 'btn-cd-launch click handler not found in public/app.js');
  let endIdx = full.indexOf(END, startIdx + START.length);
  if (endIdx === -1) endIdx = full.length;
  return full.slice(startIdx, endIdx);
}

test('btn-cd-launch handler wraps slotApiFetch in try/catch', async () => {
  const src = await loadLaunchSegment();
  assert.ok(src.includes('try {'), 'handler must open a try block');
  assert.ok(src.includes('catch (err)'), 'handler must catch the error object');
  assert.ok(src.includes('slotApiFetch'), 'handler must still call slotApiFetch');
});

test('btn-cd-launch handler uses safeReadJson instead of raw res.json()', async () => {
  const src = await loadLaunchSegment();
  assert.ok(!src.includes('res.json('), 'handler must not call res.json() directly');
  assert.ok(src.includes('safeReadJson(res)'), 'handler must parse via safeReadJson(res)');
});

test('btn-cd-launch handler surfaces error details and HTTP status fallback', async () => {
  const src = await loadLaunchSegment();
  assert.ok(src.includes('data?.error'), 'handler must read data?.error');
  assert.ok(src.includes('HTTP ${res.status}'), 'handler must include HTTP status fallback');
  assert.ok(src.includes('err?.message'), 'handler must surface err?.message');
  assert.ok(src.includes("'error'"), 'handler must mark failure toasts with error type');
});
