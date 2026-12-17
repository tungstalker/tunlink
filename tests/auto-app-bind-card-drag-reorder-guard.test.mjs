import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const APP_URL = new URL('../public/app.js', import.meta.url);

const START_MARKER = 'function bindCardDragReorder(container, kind) {';
const END_MARKER = "document.getElementById('aipool-rotation-form')?.addEventListener('submit',";

async function readBindCardDragReorderSource() {
  const full = await readFile(APP_URL, 'utf8');
  const start = full.indexOf(START_MARKER);
  assert.ok(start >= 0, 'START marker not found: ' + START_MARKER);
  const end = full.indexOf(END_MARKER, start);
  assert.ok(end > start, 'END marker not found after START marker');
  return full.slice(start, end);
}

test('bindCardDragReorder drop handler wraps reorder fetch in try/catch', async () => {
  const src = await readBindCardDragReorderSource();
  assert.ok(src.includes('try {'), 'expected try { guard around reorder fetch');
  assert.ok(src.includes('catch (err)'), 'expected catch (err) handler for network failures');
});

test('bindCardDragReorder drop handler parses response with safeReadJson(res)', async () => {
  const src = await readBindCardDragReorderSource();
  assert.ok(src.includes('safeReadJson(res)'), 'expected safeReadJson(res) to parse the reorder response');
  assert.ok(src.includes("'/api/ai-pool/reorder'"), 'expected reorder endpoint fetch to remain');
});

test('bindCardDragReorder drop handler surfaces error details via toast', async () => {
  const src = await readBindCardDragReorderSource();
  assert.ok(src.includes('out?.error'), 'expected out?.error fallback in error toast');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP status fallback in error toast');
  assert.ok(src.includes('err?.message'), 'expected err?.message fallback in catch toast');
});
