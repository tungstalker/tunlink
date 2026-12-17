import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const appPath = path.join(here, '..', 'public', 'app.js');

const START = 'window.deleteMemoryItem = async function';
const END = "document.getElementById('memory-add-form')?.addEventListener('submit',";

function sliceDeleteMemoryItem() {
  const full = readFileSync(appPath, 'utf8');
  const start = full.indexOf(START);
  assert.ok(start >= 0, 'window.deleteMemoryItem definition not found in public/app.js');
  let end = full.indexOf(END, start);
  if (end < 0) {
    end = Math.min(full.length, start + 2000);
  }
  return full.slice(start, end);
}

test('deleteMemoryItem wraps fetch in try/catch', () => {
  const src = sliceDeleteMemoryItem();
  assert.ok(src.includes('try {'), 'expected try { block in window.deleteMemoryItem');
  assert.ok(src.includes('catch (err)'), 'expected catch (err) block in window.deleteMemoryItem');
  assert.ok(src.includes('err?.message'), 'expected err?.message fallback in window.deleteMemoryItem');
});

test('deleteMemoryItem parses response with safeReadJson', () => {
  const src = sliceDeleteMemoryItem();
  assert.ok(src.includes('safeReadJson(res)'), 'expected safeReadJson(res) call in window.deleteMemoryItem');
});

test('deleteMemoryItem reports failure details instead of staying silent', () => {
  const src = sliceDeleteMemoryItem();
  assert.ok(src.includes('out?.error'), 'expected out?.error usage in window.deleteMemoryItem');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback message in window.deleteMemoryItem');
  assert.ok(src.includes('out?.ok !== false'), 'expected out?.ok !== false guard in window.deleteMemoryItem');
});

test('deleteMemoryItem still refreshes memory RAG UI on success', () => {
  const src = sliceDeleteMemoryItem();
  assert.ok(src.includes('refreshMemoryRagUi(true)'), 'expected refreshMemoryRagUi(true) on success path');
  assert.ok(src.includes('/api/memory/'), 'expected DELETE endpoint /api/memory/ in window.deleteMemoryItem');
});
