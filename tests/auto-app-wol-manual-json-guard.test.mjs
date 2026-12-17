import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(APP_PATH, 'utf8');

const MARKER = "document.getElementById('wol-manual-form').addEventListener('submit'";

function extractHandler(source, marker) {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, 'khong tim thay handler wol-manual-form trong public/app.js');
  const arrow = source.indexOf('=>', start);
  assert.notEqual(arrow, -1, 'handler wol-manual-form khong phai arrow function');
  const open = source.indexOf('{', arrow);
  assert.notEqual(open, -1, 'khong tim thay than ham cua handler wol-manual-form');
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return source.slice(start);
}

const handler = extractHandler(src, MARKER);

test('wol-manual-form: fetch duoc bao bang try/catch', () => {
  assert.match(handler, /try\s*\{/);
  assert.match(handler, /catch\s*\(err\)/);
});

test('wol-manual-form: dung safeReadJson(res) thay cho await res.json()', () => {
  assert.match(handler, /await\s+safeReadJson\(res\)/);
  assert.doesNotMatch(handler, /await\s+res\.json\(\)/);
});

test('wol-manual-form: guard !res.ok || !data va fallback data?.error', () => {
  assert.match(handler, /!res\.ok\s*\|\|\s*!data/);
  assert.match(handler, /data\?\.error/);
});

test('wol-manual-form: van goi dung endpoint /api/mesh/wol', () => {
  assert.match(handler, /fetch\('\/api\/mesh\/wol'/);
});

test('safeReadJson van con duoc dinh nghia trong public/app.js', () => {
  assert.match(src, /async function safeReadJson\(res\)/);
});
