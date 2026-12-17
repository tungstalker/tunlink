import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);

const START_MARKER = "document.getElementById('btn-risk-pause')?.addEventListener('click', async () => {";
const END_MARKER = "document.getElementById('btn-risk-delete')?.addEventListener('click',";

async function loadRiskPauseSlice() {
  const full = await readFile(APP_URL, 'utf8');
  const start = full.indexOf(START_MARKER);
  assert.ok(start >= 0, 'btn-risk-pause click handler not found in public/app.js');
  const end = full.indexOf(END_MARKER, start);
  assert.ok(end > start, 'btn-risk-delete handler anchor not found after btn-risk-pause handler');
  return full.slice(start, end);
}

test('btn-risk-pause handler wraps fetch in try/catch', async () => {
  const src = await loadRiskPauseSlice();
  assert.ok(src.includes('try {'), 'expected try { guard around fetch');
  assert.ok(src.includes('catch (err)'), 'expected catch (err) for network failures');
});

test('btn-risk-pause handler validates response via safeReadJson and res.ok', async () => {
  const src = await loadRiskPauseSlice();
  assert.ok(src.includes('safeReadJson(res)'), 'expected safeReadJson(res) parsing');
  assert.ok(src.includes('res.ok'), 'expected res.ok status check');
});

test('btn-risk-pause handler surfaces error details in toast', async () => {
  const src = await loadRiskPauseSlice();
  assert.ok(src.includes('out?.error'), 'expected server error message passthrough');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP status fallback in error toast');
  assert.ok(src.includes('err?.message'), 'expected network error message in error toast');
});

test('btn-risk-pause handler no longer awaits raw unguarded provider fetch', async () => {
  const src = await loadRiskPauseSlice();
  assert.ok(!src.includes("await fetch('/api/ai-pool/providers', {"), 'raw unguarded provider fetch should be removed');
  assert.ok(!src.includes("await fetch('/api/ai-pool/accounts', {"), 'raw unguarded account fetch should be removed');
});
