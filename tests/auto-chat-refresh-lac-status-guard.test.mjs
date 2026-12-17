import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const chatJsUrl = new URL('../public/chat.js', import.meta.url);
const fullSrc = readFileSync(chatJsUrl, 'utf8');

const START = 'async function refreshLocalAutoConfigStatus() {';
const END = 'async function openLocalAutoConfigModal() {';

function extractFnSource() {
  const start = fullSrc.indexOf(START);
  assert.notEqual(start, -1, 'refreshLocalAutoConfigStatus() declaration not found in public/chat.js');
  const end = fullSrc.indexOf(END, start + START.length);
  assert.notEqual(end, -1, 'openLocalAutoConfigModal() declaration not found after refreshLocalAutoConfigStatus()');
  return fullSrc.slice(start, end);
}

test('refreshLocalAutoConfigStatus does not call res.json() directly', () => {
  const src = extractFnSource();
  assert.equal(!src.includes('res.json('), true, 'must not use res.json() directly');
});

test('refreshLocalAutoConfigStatus uses safeReadJson(res)', () => {
  const src = extractFnSource();
  assert.equal(src.includes('safeReadJson(res)'), true, 'must parse the response via safeReadJson(res)');
});

test('refreshLocalAutoConfigStatus guards against a null payload', () => {
  const src = extractFnSource();
  assert.equal(src.includes('!res.ok || !data'), true, 'must guard on !res.ok || !data');
  assert.equal(src.includes('data?.error'), true, 'must read the error message with optional chaining');
  assert.equal(src.includes('HTTP ${res.status}'), true, 'must keep the HTTP status fallback message');
});
