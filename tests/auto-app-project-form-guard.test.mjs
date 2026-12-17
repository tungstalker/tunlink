import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);

const START_MARKER = "document.getElementById('project-form').addEventListener('submit', async (e) => {";
const END_MARKER = "document.getElementById('peer-form').addEventListener('submit',";

test('project-form submit handler guards slotApiFetch with try/catch + safeReadJson + error toast', async () => {
  const src = await readFile(APP_URL, 'utf8');

  const start = src.indexOf(START_MARKER);
  assert.ok(start >= 0, 'project-form submit handler not found in public/app.js');

  const end = src.indexOf(END_MARKER, start);
  assert.ok(end > start, 'peer-form submit handler marker not found after project-form handler');

  const slice = src.slice(start, end);

  assert.ok(slice.includes('try {'), 'missing try { around slotApiFetch');
  assert.ok(slice.includes('catch (err)'), 'missing catch (err) block');
  assert.ok(slice.includes('safeReadJson(res)'), 'missing safeReadJson(res) error parsing');
  assert.ok(slice.includes('out?.error'), 'missing out?.error fallback in error toast');
  assert.ok(slice.includes('HTTP ${res.status}'), 'missing HTTP ${res.status} fallback in error toast');
  assert.ok(slice.includes('err?.message'), 'missing err?.message fallback in catch toast');
  assert.ok(slice.includes("'error'"), 'missing error toast severity argument');
  assert.ok(slice.includes('slotApiFetch'), 'handler must still use slotApiFetch');
});
