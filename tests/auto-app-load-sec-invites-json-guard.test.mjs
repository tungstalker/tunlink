import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no process.cwd(), no node:vm, no eval, no new Function.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START_MARK = 'async function loadSecSwarmInvites()';
const END_MARK = "document.getElementById('btn-sec-refresh-invites')";

function extractHandler(source) {
  const start = source.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Khong tim thay loadSecSwarmInvites() trong public/app.js');
  const end = source.indexOf(END_MARK, start);
  assert.notEqual(end, -1, `Khong tim thay moc ket thuc ${END_MARK} sau loadSecSwarmInvites()`);
  assert.ok(end > start, 'Moc ket thuc phai nam sau moc bat dau');
  return source.slice(start, end);
}

const handlerSrc = extractHandler(appSrc);

test('loadSecSwarmInvites doc response bang await safeReadJson(res)', () => {
  assert.match(handlerSrc, /await\s+safeReadJson\s*\(\s*res\s*\)/, 'Handler phai dung await safeReadJson(res)');
});

test('loadSecSwarmInvites khong con goi await res.json() truc tiep', () => {
  assert.equal(
    /await\s+res\s*\.\s*json\s*\(\s*\)/.test(handlerSrc),
    false,
    'Handler khong duoc phep con goi await res.json()'
  );
});

test('loadSecSwarmInvites co guard if (!data) return;', () => {
  assert.match(handlerSrc, /if\s*\(\s*!data\s*\)\s*return\s*;/, 'Thieu guard if (!data) return;');
});

test('loadSecSwarmInvites van giu Array.isArray(data.invites)', () => {
  assert.match(handlerSrc, /Array\.isArray\s*\(\s*data\.invites\s*\)/, 'Mat logic Array.isArray(data.invites)');
});

test('guard !data duoc dat truoc khi doc data.invites', () => {
  const guardIdx = handlerSrc.search(/if\s*\(\s*!data\s*\)\s*return\s*;/);
  const invitesIdx = handlerSrc.search(/Array\.isArray\s*\(\s*data\.invites\s*\)/);
  assert.ok(guardIdx > -1 && invitesIdx > -1, 'Khong tim thay guard hoac doc data.invites');
  assert.ok(guardIdx < invitesIdx, 'Guard !data phai nam truoc viec doc data.invites');
});

test('safeReadJson van ton tai trong public/app.js', () => {
  assert.match(appSrc, /async\s+function\s+safeReadJson\s*\(\s*res\s*\)/, 'Thieu helper safeReadJson(res)');
});
