import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);
const START = "document.getElementById('chk-clipboard-sync').addEventListener('change', async (e) => {";
const END = "document.getElementById('btn-sync-now')?.addEventListener('click',";

async function readHandlerSource() {
  const src = await readFile(APP_URL, 'utf8');
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'chk-clipboard-sync change handler not found in public/app.js');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'handler end marker (btn-sync-now) not found after chk-clipboard-sync handler');
  return src.slice(start, end);
}

test('chk-clipboard-sync change handler wraps fetch in try/catch', async () => {
  const src = await readHandlerSource();
  assert.ok(src.includes('try {'), 'missing try { guard around fetch');
  assert.ok(src.includes('catch (err)'), 'missing catch (err) guard for network failures');
});

test('chk-clipboard-sync change handler parses response via safeReadJson', async () => {
  const src = await readHandlerSource();
  assert.ok(src.includes('safeReadJson(res)'), 'missing safeReadJson(res) error body parsing');
  assert.ok(src.includes('out?.error'), 'missing out?.error detail in failure toast');
  assert.ok(src.includes('HTTP ${res.status}'), 'missing HTTP status fallback in failure toast');
});

test('chk-clipboard-sync change handler rolls back checkbox state on failure', async () => {
  const src = await readHandlerSource();
  assert.ok(src.includes('e.target.checked = !enabled'), 'missing checkbox rollback on failure');
  assert.ok(src.includes('err?.message'), 'missing err?.message detail in network error toast');
});
