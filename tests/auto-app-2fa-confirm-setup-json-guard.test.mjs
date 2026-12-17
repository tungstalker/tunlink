import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no process.cwd(), no node:vm, no eval, no new Function.
const APP_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(APP_PATH, 'utf8');

const START = "document.getElementById('btn-2fa-confirm-setup')?.addEventListener('click'";
const END = "document.getElementById('btn-2fa-copy-recovery')";

const startIdx = src.indexOf(START);
const endIdx = startIdx >= 0 ? src.indexOf(END, startIdx + START.length) : -1;

test('handler btn-2fa-confirm-setup locatable in public/app.js', () => {
  assert.ok(startIdx >= 0, 'khong tim thay handler btn-2fa-confirm-setup trong public/app.js');
  assert.ok(endIdx > startIdx, 'khong tim thay bien ban btn-2fa-copy-recovery sau handler');
});

const handlerSrc = startIdx >= 0 && endIdx > startIdx ? src.slice(startIdx, endIdx) : '';

test('handler dung await safeReadJson(res) thay cho res.json() tho', () => {
  assert.match(handlerSrc, /await\s+safeReadJson\(\s*res\s*\)/, 'thieu await safeReadJson(res)');
  assert.ok(!/await\s+res\.json\(\)/.test(handlerSrc), 'van con await res.json() trong handler');
});

test('handler guard !res.ok || !data || !data.ok', () => {
  assert.match(
    handlerSrc,
    /if\s*\(\s*!res\.ok\s*\|\|\s*!data\s*\|\|\s*!data\.ok\s*\)/,
    'thieu guard !data khi JSON parse that bai'
  );
});

test('handler dung optional chaining data?.error va err?.message', () => {
  assert.match(handlerSrc, /data\?\.error/, 'thieu data?.error');
  assert.match(handlerSrc, /err\?\.message/, 'thieu err?.message');
});

test('handler giu nguyen finally va btn.disabled = false', () => {
  assert.match(handlerSrc, /\}\s*finally\s*\{/, 'mất khoi finally');
  assert.match(handlerSrc, /btn\.disabled\s*=\s*false;/, 'mất btn.disabled = false trong finally');
});

test('safeReadJson co dinh nghia trong public/app.js', () => {
  assert.match(src, /async\s+function\s+safeReadJson\s*\(\s*res\s*\)/, 'thieu helper safeReadJson');
});
