import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const src = readFileSync(APP_URL, 'utf8');

const START = 'window.deleteSharedNote = async function (id) {';
const END = "document.getElementById('note-form').addEventListener('submit',";

function deleteSharedNoteSource() {
  const start = src.indexOf(START);
  assert.notEqual(start, -1, 'window.deleteSharedNote definition not found in public/app.js');
  const end = src.indexOf(END, start);
  assert.notEqual(end, -1, 'note-form submit anchor not found after window.deleteSharedNote');
  return src.slice(start, end);
}

test('deleteSharedNote wraps the DELETE fetch in try/catch', () => {
  const fn = deleteSharedNoteSource();
  assert.ok(fn.includes('try {'), 'expected try { block');
  assert.ok(fn.includes('catch (err)'), 'expected catch (err) block');
  assert.ok(fn.includes('await fetch('), 'expected awaited fetch call');
});

test('deleteSharedNote validates response with safeReadJson and res.ok', () => {
  const fn = deleteSharedNoteSource();
  assert.ok(fn.includes('safeReadJson(res)'), 'expected safeReadJson(res)');
  assert.ok(fn.includes('res.ok'), 'expected res.ok check');
  assert.ok(fn.includes('out?.ok !== false'), 'expected out?.ok !== false check');
});

test('deleteSharedNote reports server error details', () => {
  const fn = deleteSharedNoteSource();
  assert.ok(fn.includes('out?.error'), 'expected out?.error fallback');
  assert.ok(fn.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} in error toast');
  assert.ok(fn.includes("'error'"), 'expected error toast type');
});

test('deleteSharedNote reports network failures safely', () => {
  const fn = deleteSharedNoteSource();
  assert.ok(fn.includes('err?.message'), 'expected err?.message usage');
  assert.ok(fn.includes('Network error'), 'expected Network error fallback');
});

test('deleteSharedNote only invalidates cache and refetches on success', () => {
  const fn = deleteSharedNoteSource();
  const okIdx = fn.indexOf('res.ok');
  const fpIdx = fn.indexOf('lastNotesFp');
  const fetchIdx = fn.indexOf('fetchMesh();');
  assert.ok(okIdx !== -1 && fpIdx !== -1 && fetchIdx !== -1, 'expected res.ok, lastNotesFp and fetchMesh()');
  assert.ok(okIdx < fpIdx, 'lastNotesFp reset must be guarded by res.ok check');
  assert.ok(fpIdx < fetchIdx, 'fetchMesh() must run after cache invalidation');
});
