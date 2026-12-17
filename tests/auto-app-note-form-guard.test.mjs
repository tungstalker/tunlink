import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);

const START_MARKER = "document.getElementById('note-form').addEventListener('submit', async (e) => {";
const END_MARKER = "document.getElementById('note-input').addEventListener('keydown',";

test('note-form submit handler guards fetch with try/catch + safeReadJson + error toast', async () => {
  const src = await readFile(APP_URL, 'utf8');

  const start = src.indexOf(START_MARKER);
  assert.ok(start >= 0, 'note-form submit handler marker not found in public/app.js');

  const end = src.indexOf(END_MARKER, start + START_MARKER.length);
  assert.ok(end > start, 'note-input keydown marker not found after note-form submit handler');

  const block = src.slice(start, end);

  assert.ok(block.includes("try {"), 'missing try { guard around fetch');
  assert.ok(block.includes("catch (err)"), 'missing catch (err) branch');
  assert.ok(block.includes("safeReadJson(res)"), 'missing safeReadJson(res) error body parsing');
  assert.ok(block.includes("out?.error"), 'missing out?.error fallback in error toast');
  assert.ok(block.includes("HTTP ${res.status}"), 'missing HTTP ${res.status} fallback in error toast');
  assert.ok(block.includes("err?.message"), 'missing err?.message fallback in network error toast');
});

test('note-form submit handler still posts to the shared note bridge endpoint', async () => {
  const src = await readFile(APP_URL, 'utf8');
  const start = src.indexOf(START_MARKER);
  const end = src.indexOf(END_MARKER, start + START_MARKER.length);
  const block = src.slice(start, end);

  assert.ok(block.includes("'/api/mesh/bridge/note'"), 'note bridge endpoint call missing');
  assert.ok(block.includes("method: 'POST'"), 'POST method missing');
  assert.ok(block.includes("fetchMesh()"), 'fetchMesh() refresh missing after success');
});
