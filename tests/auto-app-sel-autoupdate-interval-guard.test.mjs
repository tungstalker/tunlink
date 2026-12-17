import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);

const START_MARKER = "document.getElementById('sel-autoupdate-interval')?.addEventListener('change', async (e) => {";
const END_MARKER = "document.getElementById('update-pill')?.addEventListener('click',";

test('sel-autoupdate-interval change handler guards slotApiFetch with try/catch + safeReadJson + error toast', async () => {
  const src = await readFile(APP_URL, 'utf8');

  const start = src.indexOf(START_MARKER);
  assert.ok(start >= 0, 'start marker not found in public/app.js');

  const end = src.indexOf(END_MARKER, start + START_MARKER.length);
  assert.ok(end > start, 'end marker not found after start marker in public/app.js');

  const slice = src.slice(start, end);

  assert.ok(slice.includes('try {'), 'missing try { guard around slotApiFetch');
  assert.ok(slice.includes('catch (err)'), 'missing catch (err) block');
  assert.ok(slice.includes('safeReadJson(res)'), 'missing safeReadJson(res) error body parsing');
  assert.ok(slice.includes('out?.error'), 'missing out?.error in error toast');
  assert.ok(slice.includes('HTTP ${res.status}'), 'missing HTTP ${res.status} fallback in error toast');
  assert.ok(slice.includes('err?.message'), 'missing err?.message in network error toast');
});
