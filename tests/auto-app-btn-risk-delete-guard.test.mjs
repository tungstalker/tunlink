import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const src = readFileSync(APP_URL, 'utf8');

const START = "document.getElementById('btn-risk-delete')?.addEventListener('click', async () => {";
const END = "document.getElementById('btn-risk-keep')?.addEventListener('click',";

function handlerSource() {
  const i = src.indexOf(START);
  assert.ok(i >= 0, 'btn-risk-delete click handler anchor not found in public/app.js');
  const j = src.indexOf(END, i + START.length);
  assert.ok(j > i, 'btn-risk-keep click handler anchor not found after btn-risk-delete handler');
  return src.slice(i, j);
}

test('btn-risk-delete handler wraps fetch in try/catch', () => {
  const h = handlerSource();
  assert.ok(h.includes('try {'), 'expected try { in btn-risk-delete handler');
  assert.ok(h.includes('catch (err)'), 'expected catch (err) in btn-risk-delete handler');
});

test('btn-risk-delete handler parses response safely and checks res.ok', () => {
  const h = handlerSource();
  assert.ok(h.includes('safeReadJson(res)'), 'expected safeReadJson(res) in btn-risk-delete handler');
  assert.ok(h.includes('res.ok'), 'expected res.ok check in btn-risk-delete handler');
});

test('btn-risk-delete handler reports failure details', () => {
  const h = handlerSource();
  assert.ok(h.includes('out?.error'), 'expected out?.error fallback in btn-risk-delete handler');
  assert.ok(h.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback in btn-risk-delete handler');
  assert.ok(h.includes('err?.message'), 'expected err?.message in catch branch of btn-risk-delete handler');
});

test('btn-risk-delete handler returns early after guarded delete', () => {
  const h = handlerSource();
  assert.ok(h.includes('return;'), 'expected early return in btn-risk-delete handler');
});
