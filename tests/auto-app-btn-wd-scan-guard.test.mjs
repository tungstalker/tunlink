import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);
const START = "document.getElementById('btn-wd-scan')?.addEventListener('click', async () => {";
const END = "document.querySelectorAll('.wd-preset-btn').forEach(";

async function handlerSource() {
  const src = await readFile(APP_URL, 'utf8');
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'btn-wd-scan click handler not found in public/app.js');
  const end = src.indexOf(END, start + START.length);
  assert.ok(end > start, 'wd-preset-btn anchor not found after btn-wd-scan handler');
  return src.slice(start, end);
}

test('btn-wd-scan guard wraps slotApiFetch in try/catch', async () => {
  const src = await handlerSource();
  assert.ok(src.includes('try {'), 'expected try { in btn-wd-scan handler');
  assert.ok(src.includes('catch (err)'), 'expected catch (err) in btn-wd-scan handler');
});

test('btn-wd-scan guard parses error body with safeReadJson', async () => {
  const src = await handlerSource();
  assert.ok(src.includes('safeReadJson(res)'), 'expected safeReadJson(res) in btn-wd-scan handler');
  assert.ok(src.includes('out?.error'), 'expected out?.error fallback in btn-wd-scan handler');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback in btn-wd-scan handler');
});

test('btn-wd-scan guard surfaces network error message', async () => {
  const src = await handlerSource();
  assert.ok(src.includes('err?.message'), 'expected err?.message in btn-wd-scan catch block');
});
