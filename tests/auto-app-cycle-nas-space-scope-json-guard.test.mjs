import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START_MARK = 'window.cycleNasSpaceScope = async function';
const END_MARK = 'window.revealNasSpaceToken';

function sliceHandler(src) {
  const start = src.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Khong tim thay window.cycleNasSpaceScope trong public/app.js');
  const end = src.indexOf(END_MARK, start);
  assert.notEqual(end, -1, 'Khong tim thay moc ket thuc window.revealNasSpaceToken');
  return src.slice(start, end);
}

test('cycleNasSpaceScope duoc boc bang try/catch', () => {
  const handlerSrc = sliceHandler(appSrc);
  assert.ok(handlerSrc.includes('try {'), 'Handler phai co khoi try {');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'Handler phai co khoi } catch (err) {');
  assert.ok(handlerSrc.includes('err?.message'), 'Handler phai dung err?.message khi bao loi');
});

test('cycleNasSpaceScope dung safeReadJson thay cho res.json()', () => {
  const handlerSrc = sliceHandler(appSrc);
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Handler phai doc JSON bang await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Handler khong duoc goi await res.json() truc tiep');
});

test('cycleNasSpaceScope kiem tra res.ok && data va dung data?.error', () => {
  const handlerSrc = sliceHandler(appSrc);
  assert.ok(handlerSrc.includes('res.ok && data'), 'Handler phai kiem tra res.ok && data');
  assert.ok(handlerSrc.includes('data?.error'), 'Handler phai dung data?.error khi hien thi loi');
});
