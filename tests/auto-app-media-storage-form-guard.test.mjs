import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = "document.getElementById('media-storage-form')?.addEventListener('submit',";
const END = "document.getElementById('btn-media-cleanup-policy')?.addEventListener('click',";

function handlerBlock() {
  const i = src.indexOf(START);
  assert.ok(i >= 0, 'media-storage-form submit handler not found in public/app.js');
  const j = src.indexOf(END, i);
  assert.ok(j > i, 'btn-media-cleanup-policy handler not found after submit handler');
  return src.slice(i, j);
}

test('media-storage-form submit handler is present and sliced', () => {
  const block = handlerBlock();
  assert.ok(block.length > 0);
  assert.ok(block.includes("'/api/storage/media-config'"));
});

test('submit handler uses safeReadJson(res) and never raw res.json(', () => {
  const block = handlerBlock();
  assert.equal(block.includes('res.json('), false);
  assert.ok(block.includes('safeReadJson(res)'));
});

test('submit handler wraps slotApiFetch in try/catch', () => {
  const block = handlerBlock();
  assert.ok(block.includes('slotApiFetch('));
  assert.ok(block.includes('try {'));
  assert.ok(block.includes('catch (err)'));
  assert.ok(block.includes('err?.message'));
});

test('submit handler keeps ok/error guards and reports HTTP status', () => {
  const block = handlerBlock();
  assert.ok(block.includes('data?.ok'));
  assert.ok(block.includes('data?.error'));
  assert.ok(block.includes('HTTP ${res.status}'));
});
