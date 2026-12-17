import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);

const START_MARKER = "document.getElementById('chk-autopush')?.addEventListener('change', async (e) => {";
const END_MARKER = "document.getElementById('btn-autopush-now')?.addEventListener('click',";

async function readAutopushHandlerSource() {
  const full = await readFile(APP_URL, 'utf8');
  const start = full.indexOf(START_MARKER);
  assert.ok(start >= 0, 'chk-autopush change handler not found in public/app.js');
  const end = full.indexOf(END_MARKER, start);
  assert.ok(end > start, 'btn-autopush-now handler not found after chk-autopush handler');
  return full.slice(start, end);
}

test('chk-autopush change handler wraps slotApiFetch in try/catch', async () => {
  const src = await readAutopushHandlerSource();
  assert.ok(src.includes('try {'), 'expected try { guard around slotApiFetch');
  assert.ok(src.includes('catch (err)'), 'expected catch (err) block');
});

test('chk-autopush change handler parses error body via safeReadJson', async () => {
  const src = await readAutopushHandlerSource();
  assert.ok(src.includes('safeReadJson(res)'), 'expected safeReadJson(res) call');
  assert.ok(src.includes('out?.error'), 'expected out?.error in error toast');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback');
});

test('chk-autopush change handler rolls back checkbox state on failure', async () => {
  const src = await readAutopushHandlerSource();
  const rollbackCount = src.split('e.target.checked = !autoPush').length - 1;
  assert.ok(rollbackCount >= 2, 'expected checkbox rollback in both failure branches');
});

test('chk-autopush change handler surfaces network errors', async () => {
  const src = await readAutopushHandlerSource();
  assert.ok(src.includes('err?.message'), 'expected err?.message in network error toast');
});
