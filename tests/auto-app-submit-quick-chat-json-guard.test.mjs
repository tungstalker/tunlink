import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const FULL_SRC = readFileSync(APP_URL, 'utf8');

const START_MARKER = 'async function submitQuickChat(';
const END_MARKER = "document.getElementById('btn-qchat-autoconfig')?.addEventListener('click',";

function sliceSubmitQuickChat(src) {
  const start = src.indexOf(START_MARKER);
  assert.notEqual(start, -1, 'submitQuickChat function not found in public/app.js');
  const end = src.indexOf(END_MARKER, start);
  assert.notEqual(end, -1, 'end marker not found after submitQuickChat');
  const slice = src.slice(start, end);
  assert.ok(slice.length > 0, 'submitQuickChat slice is empty');
  return slice;
}

test('submitQuickChat parses response via safeReadJson, not raw res.json()', () => {
  const src = sliceSubmitQuickChat(FULL_SRC);
  assert.equal(src.includes('res.json('), false, 'raw res.json( must not be used inside submitQuickChat');
  assert.equal(src.includes('safeReadJson(res)'), true, 'safeReadJson(res) must be used');
});

test('submitQuickChat guards non-ok and null payload', () => {
  const src = sliceSubmitQuickChat(FULL_SRC);
  assert.equal(src.includes('!res.ok || !data'), true, 'must check !res.ok || !data');
  assert.equal(src.includes('data?.error'), true, 'must use optional chaining on data.error');
  assert.equal(src.includes('HTTP ${res.status}'), true, 'must include HTTP status fallback text');
});

test('submitQuickChat uses optional chaining for job id', () => {
  const src = sliceSubmitQuickChat(FULL_SRC);
  assert.equal(src.includes('data?.job?.id'), true, 'must use data?.job?.id');
});

test('submitQuickChat catch block guards err.message', () => {
  const src = sliceSubmitQuickChat(FULL_SRC);
  assert.equal(src.includes('err?.message'), true, 'must use err?.message in catch block');
});
