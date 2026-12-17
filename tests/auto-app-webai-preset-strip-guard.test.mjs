import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const src = readFileSync(APP_URL, 'utf8');

const START = "document.getElementById('webai-preset-strip')?.addEventListener('click', async (e) => {";
const END = "document.getElementById('aipool-webai-form')?.addEventListener('submit',";

function handlerBlock() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'webai-preset-strip click handler anchor not found');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'aipool-webai-form submit anchor not found after handler');
  return src.slice(start, end);
}

test('webai-preset-strip click handler wraps fetch in try/catch', () => {
  const block = handlerBlock();
  assert.ok(block.includes('try {'), 'expected try { in webai-preset-strip handler');
  assert.ok(block.includes('catch (err)'), 'expected catch (err) in webai-preset-strip handler');
});

test('webai-preset-strip click handler uses safeReadJson(res) instead of res.json()', () => {
  const block = handlerBlock();
  assert.ok(!block.includes('res.json('), 'handler must not call res.json(');
  assert.ok(block.includes('safeReadJson(res)'), 'expected safeReadJson(res) in handler');
});

test('webai-preset-strip click handler reports data?.error with HTTP status fallback', () => {
  const block = handlerBlock();
  assert.ok(block.includes('data?.error'), 'expected data?.error in handler');
  assert.ok(block.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback in handler');
});

test('webai-preset-strip click handler surfaces err?.message on network failure', () => {
  const block = handlerBlock();
  assert.ok(block.includes('err?.message'), 'expected err?.message in catch branch');
});
