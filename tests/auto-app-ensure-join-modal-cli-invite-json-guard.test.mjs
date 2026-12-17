import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no eval / new Function / vm / process.cwd().
const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = join(HERE, '..', 'public', 'app.js');
const SRC = readFileSync(APP_JS, 'utf8');

const START_MARK = 'async function ensureJoinModalCliInvite(';
const END_MARK = 'function openJoinSwarmModal(';

const startIdx = SRC.indexOf(START_MARK);
const endIdx = startIdx >= 0 ? SRC.indexOf(END_MARK, startIdx + START_MARK.length) : -1;

const SLICE = startIdx >= 0 && endIdx > startIdx ? SRC.slice(startIdx, endIdx) : '';

test('locate ensureJoinModalCliInvite slice inside public/app.js', () => {
  assert.ok(startIdx >= 0, `missing start marker: ${START_MARK}`);
  assert.ok(endIdx > startIdx, `missing end marker after start: ${END_MARK}`);
  assert.ok(SLICE.length > 0, 'slice rong, khong doc duoc than ham');
});

test('slice is bounded to ensureJoinModalCliInvite only', () => {
  assert.ok(SLICE.startsWith(START_MARK));
  assert.equal(SLICE.includes(END_MARK), false, 'slice tran qua openJoinSwarmModal');
});

test('uses safeReadJson(res) and no bare await res.json()', () => {
  assert.ok(SLICE.includes('safeReadJson(res)'), 'thieu goi safeReadJson(res)');
  assert.equal(
    /await\s+res\.json\s*\(\s*\)/.test(SLICE),
    false,
    'van con await res.json() thuong trong ensureJoinModalCliInvite'
  );
});

test('response guard uses optional chaining on data', () => {
  assert.ok(
    SLICE.includes('!res.ok || !data?.ok || !data?.invite?.token'),
    'thieu guard !res.ok || !data?.ok || !data?.invite?.token'
  );
  assert.ok(SLICE.includes('data?.error'), 'thieu doc data?.error');
  assert.equal(SLICE.includes('data.error'), false, 'con truy van data.error khong optional chaining');
  assert.equal(SLICE.includes('data.invite?.token'), false, 'con truy van data.invite?.token khong optional chaining');
});

test('failure message surfaces HTTP status', () => {
  assert.ok(SLICE.includes('HTTP ${res.status}'), 'thieu ma HTTP ${res.status} trong thong bao loi');
});

test('catch guard tolerates errors without a message', () => {
  assert.ok(SLICE.includes('err?.message'), 'thieu err?.message trong catch');
  assert.equal(SLICE.includes('err.message'), false, 'con dung err.message truc tiep');
  assert.ok(SLICE.includes('Lỗi kết nối'), 'thieu fallback "Lỗi kết nối"');
});

test('both status elements stay in sync on failure paths', () => {
  const syncLine = 'ps1El.textContent = shEl.textContent;';
  const occurrences = SLICE.split(syncLine).length - 1;
  assert.ok(occurrences >= 2, `chi co ${occurrences} lan dong bo ps1El theo shEl (can >= 2)`);
});
