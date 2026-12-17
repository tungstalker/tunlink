import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no process.cwd(), no node:vm, no eval, no new Function.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START_MARK = "document.getElementById('btn-2fa-start-setup')?.addEventListener('click'";
const END_MARK = "document.getElementById('btn-2fa-copy-secret')";

function sliceHandler() {
  const start = appSrc.indexOf(START_MARK);
  assert.ok(start >= 0, 'Khong tim thay handler btn-2fa-start-setup trong public/app.js');
  const end = appSrc.indexOf(END_MARK, start);
  assert.ok(end > start, 'Khong tim thay danh dau ket thuc (btn-2fa-copy-secret) sau handler');
  return appSrc.slice(start, end);
}

test('btn-2fa-start-setup dung await safeReadJson(res) thay cho await res.json()', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /await\s+safeReadJson\(\s*res\s*\)/, 'Handler phai doc JSON bang safeReadJson(res)');
  assert.equal(
    handlerSrc.includes('await res.json()'),
    false,
    'Handler khong duoc goi truc tiep await res.json()'
  );
});

test('btn-2fa-start-setup kiem tra null-safety cho data khi JSON hong', () => {
  const handlerSrc = sliceHandler();
  assert.ok(
    handlerSrc.includes('!res.ok || !data || !data.ok'),
    'Phong ve `!res.ok || !data || !data.ok`'
  );
  assert.ok(handlerSrc.includes('data?.error'), 'Dung optional chaining `data?.error`');
});

test('btn-2fa-start-setup dung err?.message va giu finally btn.disabled = false', () => {
  const handlerSrc = sliceHandler();
  assert.ok(handlerSrc.includes('err?.message'), 'Dung optional chaining `err?.message`');
  assert.ok(handlerSrc.includes('} finally {'), 'Giu khoi finally');
  assert.ok(handlerSrc.includes('btn.disabled = false;'), 'Giu viec mo lai nut sau khi xong');
});
