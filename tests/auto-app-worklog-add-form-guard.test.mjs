import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const src = readFileSync(APP_URL, 'utf8');

const START = "document.getElementById('worklog-add-form')?.addEventListener('submit', async (e) => {";
const END = "let lastStorageFp = '';";

function handlerSource() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'worklog-add-form submit handler start marker not found');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'worklog-add-form submit handler end marker not found');
  return src.slice(start, end);
}

test('worklog-add-form submit guards fetch with try/catch', () => {
  const seg = handlerSource();
  assert.ok(seg.includes('try {'), 'missing try { in worklog-add-form submit handler');
  assert.ok(seg.includes('catch (err)'), 'missing catch (err) in worklog-add-form submit handler');
});

test('worklog-add-form submit parses response with safeReadJson', () => {
  const seg = handlerSource();
  assert.ok(seg.includes('safeReadJson(res)'), 'missing safeReadJson(res) in worklog-add-form submit handler');
});

test('worklog-add-form submit surfaces error details via toast', () => {
  const seg = handlerSource();
  assert.ok(seg.includes('out?.error'), 'missing out?.error in worklog-add-form submit handler');
  assert.ok(seg.includes('HTTP ${res.status}'), 'missing HTTP ${res.status} fallback in worklog-add-form submit handler');
  assert.ok(seg.includes('err?.message'), 'missing err?.message in worklog-add-form submit handler');
});
