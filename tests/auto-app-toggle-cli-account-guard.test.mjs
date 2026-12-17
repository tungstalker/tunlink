import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const src = readFileSync(APP_URL, 'utf8');

const START = 'window.toggleCliAccount = async (id, enabled) => {';
const END = 'window.deleteCliAccount = async (id) => {';

function toggleBlock() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'window.toggleCliAccount definition not found in public/app.js');
  const end = src.indexOf(END, start + START.length);
  assert.ok(end > start, 'window.deleteCliAccount boundary not found after toggleCliAccount');
  return src.slice(start, end);
}

test('toggleCliAccount wraps fetch in try/catch', () => {
  const block = toggleBlock();
  assert.ok(block.includes('try {'), 'expected try { inside toggleCliAccount');
  assert.ok(block.includes('catch (err)'), 'expected catch (err) inside toggleCliAccount');
});

test('toggleCliAccount parses response via safeReadJson', () => {
  const block = toggleBlock();
  assert.ok(block.includes('safeReadJson(res)'), 'expected safeReadJson(res) inside toggleCliAccount');
});

test('toggleCliAccount reports server-side failure details', () => {
  const block = toggleBlock();
  assert.ok(block.includes('out?.error'), 'expected out?.error inside toggleCliAccount');
  assert.ok(block.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback inside toggleCliAccount');
});

test('toggleCliAccount reports network failure details', () => {
  const block = toggleBlock();
  assert.ok(block.includes('err?.message'), 'expected err?.message inside toggleCliAccount');
});

test('toggleCliAccount refreshes mesh only on success', () => {
  const block = toggleBlock();
  assert.ok(block.includes('res.ok'), 'expected res.ok guard inside toggleCliAccount');
  assert.ok(block.includes('fetchMesh();'), 'expected fetchMesh() refresh inside toggleCliAccount');
});
