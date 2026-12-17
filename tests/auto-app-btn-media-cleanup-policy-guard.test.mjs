import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);

const START = "document.getElementById('btn-media-cleanup-policy')?.addEventListener('click',";
const END = "document.getElementById('btn-media-cleanup-all')?.addEventListener('click',";

async function readHandlerSource() {
  const full = await readFile(APP_URL, 'utf8');
  const start = full.indexOf(START);
  assert.ok(start >= 0, 'khong tim thay handler btn-media-cleanup-policy');
  const end = full.indexOf(END, start + START.length);
  assert.ok(end > start, 'khong tim thay bien gioi handler btn-media-cleanup-all');
  return full.slice(start, end);
}

test('btn-media-cleanup-policy khong con goi res.json() truc tiep', async () => {
  const src = await readHandlerSource();
  assert.equal(src.includes('res.json('), false, 'handler van con dung res.json(');
});

test('btn-media-cleanup-policy dung safeReadJson(res)', async () => {
  const src = await readHandlerSource();
  assert.ok(src.includes('safeReadJson(res)'), 'thieu safeReadJson(res)');
});

test('btn-media-cleanup-policy van kiem tra data?.ok va data?.error', async () => {
  const src = await readHandlerSource();
  assert.ok(src.includes('data?.ok'), 'thieu kiem tra data?.ok');
  assert.ok(src.includes('data?.error'), 'thieu doc data?.error');
});

test('btn-media-cleanup-policy bao gom try/catch va bao cao HTTP status', async () => {
  const src = await readHandlerSource();
  assert.ok(src.includes('try {'), 'thieu khoi try {');
  assert.ok(src.includes('catch (err)'), 'thieu khoi catch (err)');
  assert.ok(src.includes('err?.message'), 'thieu doc err?.message');
  assert.ok(src.includes('HTTP ${res.status}'), 'thieu thong bao HTTP ${res.status}');
});
