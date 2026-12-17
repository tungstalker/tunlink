'use strict';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const FULL_SRC = readFileSync(APP_URL, 'utf8');

const START = 'window.openWebAiChannel = async (id) => {';
const END = 'window.refreshGeneratedImagesGallery = async () => {';

function channelSource() {
  const start = FULL_SRC.indexOf(START);
  assert.ok(start >= 0, 'public/app.js must define window.openWebAiChannel');
  let end = FULL_SRC.indexOf(END, start + START.length);
  if (end < 0) end = FULL_SRC.length;
  return FULL_SRC.slice(start, end);
}

test('openWebAiChannel wraps fetch in try/catch', () => {
  const src = channelSource();
  assert.ok(src.includes('try {'), 'expected try { guard around fetch');
  assert.ok(src.includes('catch (err)'), 'expected catch (err) handler');
});

test('openWebAiChannel uses safeReadJson(res) instead of res.json()', () => {
  const src = channelSource();
  assert.ok(!src.includes('res.json('), 'must not call res.json() directly');
  assert.ok(src.includes('safeReadJson(res)'), 'must parse response via safeReadJson(res)');
});

test('openWebAiChannel reports HTTP status and error message', () => {
  const src = channelSource();
  assert.ok(src.includes('data?.error'), 'must read data?.error safely');
  assert.ok(src.includes('HTTP ${res.status}'), 'must include HTTP status fallback');
  assert.ok(src.includes('err?.message'), 'must surface err?.message on network failure');
});

test('openWebAiChannel checks res.ok before success toast', () => {
  const src = channelSource();
  assert.ok(src.includes('res.ok'), 'must gate success branch on res.ok');
});
