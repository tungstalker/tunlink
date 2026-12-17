import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const full = readFileSync(appPath, 'utf8');

const START = "document.getElementById('btn-media-cleanup-all')?.addEventListener('click',";
const END = "let lastCloudHubFp = '';";

function handlerSource() {
  const start = full.indexOf(START);
  assert.ok(start >= 0, 'btn-media-cleanup-all click handler not found in public/app.js');
  const end = full.indexOf(END, start);
  assert.ok(end > start, 'slice end marker not found after btn-media-cleanup-all handler');
  return full.slice(start, end);
}

test('btn-media-cleanup-all wraps slotApiFetch in try/catch', () => {
  const src = handlerSource();
  assert.ok(src.includes('try {'), 'expected try { guard around slotApiFetch');
  assert.ok(src.includes('catch (err)'), 'expected catch (err) guard');
  assert.ok(src.includes('err?.message'), 'expected err?.message fallback in toast');
});

test('btn-media-cleanup-all uses safeReadJson instead of res.json()', () => {
  const src = handlerSource();
  assert.ok(!src.includes('res.json('), 'handler must not call res.json() directly');
  assert.ok(src.includes('safeReadJson(res)'), 'handler must use safeReadJson(res)');
});

test('btn-media-cleanup-all keeps ok/error branching with HTTP status fallback', () => {
  const src = handlerSource();
  assert.ok(src.includes('data?.ok'), 'expected data?.ok check');
  assert.ok(src.includes('data?.error'), 'expected data?.error fallback');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP status in error toast');
});
