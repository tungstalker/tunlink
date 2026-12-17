import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = 'window.refreshMemoryRagUi = async function';
const END = 'window.reindexMemoryRag = async function';

const startIdx = src.indexOf(START);
const endIdx = startIdx >= 0 ? src.indexOf(END, startIdx + START.length) : -1;

function getSlice() {
  assert.ok(startIdx >= 0, 'window.refreshMemoryRagUi definition not found in public/app.js');
  assert.ok(endIdx > startIdx, 'window.reindexMemoryRag boundary not found after refreshMemoryRagUi');
  return src.slice(startIdx, endIdx);
}

test('refreshMemoryRagUi slice is locatable in public/app.js', () => {
  const slice = getSlice();
  assert.ok(slice.length > 0);
  assert.ok(slice.includes(START));
});

test('refreshMemoryRagUi parses response via safeReadJson(res)', () => {
  const slice = getSlice();
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res) call inside refreshMemoryRagUi');
});

test('refreshMemoryRagUi bails out when parsed JSON is null', () => {
  const slice = getSlice();
  assert.ok(slice.includes('if (!data) return;'), 'expected null-guard `if (!data) return;` inside refreshMemoryRagUi');
});

test('refreshMemoryRagUi still reads data.totalChunks for the pill label', () => {
  const slice = getSlice();
  assert.ok(slice.includes('data.totalChunks'), 'expected data.totalChunks usage inside refreshMemoryRagUi');
});

test('refreshMemoryRagUi has no bare `await res.json()`', () => {
  const slice = getSlice();
  const bare = /await\s+res\.json\s*\(\s*\)/.exec(slice);
  assert.equal(bare, null, 'bare `await res.json()` must not remain inside refreshMemoryRagUi');
});

test('refreshMemoryRagUi keeps the /api/memory/state fetch and res.ok guard', () => {
  const slice = getSlice();
  assert.ok(slice.includes("fetch('/api/memory/state')"), 'expected fetch of /api/memory/state');
  assert.ok(slice.includes('if (!res.ok) return;'), 'expected res.ok guard');
});
