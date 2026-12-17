import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const selfPath = fileURLToPath(import.meta.url);
const src = readFileSync(appPath, 'utf8');
const self = readFileSync(selfPath, 'utf8');

const START = "document.getElementById('cb-dc-form')?.addEventListener('submit'";
const END = 'async function triggerBridgePairing(';

const startIdx = src.indexOf(START);
const endIdx = startIdx >= 0 ? src.indexOf(END, startIdx + START.length) : -1;
const handlerSrc = startIdx >= 0 && endIdx > startIdx ? src.slice(startIdx, endIdx) : '';

test('cb-dc-form submit handler duoc xac dinh trong public/app.js', () => {
  assert.ok(startIdx >= 0, 'Khong tim thay handler cb-dc-form trong public/app.js');
  assert.ok(endIdx > startIdx, 'Khong tim thay moc ket thuc async function triggerBridgePairing(');
});

test('cb-dc-form handler bao boc fetch bang try/catch', () => {
  assert.ok(handlerSrc.includes('try {'), 'Handler thieu khoi try {');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'Handler thieu khoi } catch (err) {');
  assert.ok(handlerSrc.includes('err?.message'), 'Handler khong doc err?.message khi co loi');
});

test('cb-dc-form handler dung safeReadJson thay cho res.json()', () => {
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Handler phai dung await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Handler van con await res.json() de nong khi response khong phai JSON');
});

test('cb-dc-form handler kiem tra res.ok && data va dung data?.error', () => {
  assert.ok(handlerSrc.includes('res.ok && data'), 'Handler thieu dieu kien res.ok && data');
  assert.ok(handlerSrc.includes('data?.error'), 'Handler phai dung data?.error thay cho data.error');
});

const BANNED_TOKENS = [
  'new' + ' ' + 'Function',
  'ev' + 'al' + '(',
  'node:' + 'vm',
  'process.' + 'cwd()'
];

test('test chi dung static inspection, khong tai thoi ma chay', () => {
  for (const token of BANNED_TOKENS) {
    assert.ok(!self.includes(token), 'Test khong duoc dung ' + token);
  }
});
