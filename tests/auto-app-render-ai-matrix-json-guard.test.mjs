import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(here);
const appPath = join(repoRoot, 'public', 'app.js');

const START = 'function renderAiMatrix(mat) {';
const END = 'function renderSideAiMatrix(mat) {';

function readApp() {
  return readFileSync(appPath, 'utf8');
}

function sliceRenderAiMatrix() {
  const full = readApp();
  const s = full.indexOf(START);
  assert.ok(s >= 0, 'renderAiMatrix function not found in public/app.js');
  const e = full.indexOf(END, s + START.length);
  assert.ok(e > s, 'renderSideAiMatrix function not found after renderAiMatrix');
  return full.slice(s, e);
}

test('renderAiMatrix fast polling does not call res.json() directly', () => {
  const src = sliceRenderAiMatrix();
  assert.equal(
    src.includes('res.json('),
    false,
    'renderAiMatrix must not await res.json() directly'
  );
});

test('renderAiMatrix fast polling uses safeReadJson(res)', () => {
  const src = sliceRenderAiMatrix();
  assert.ok(
    src.includes('safeReadJson(res)'),
    'renderAiMatrix must parse the fast-poll response via safeReadJson(res)'
  );
});

test('renderAiMatrix fast polling bails out on null payload', () => {
  const src = sliceRenderAiMatrix();
  assert.ok(
    src.includes('if (!fresh) return;'),
    'renderAiMatrix must return early when fresh is null before re-rendering'
  );
});
