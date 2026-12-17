import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appJsPath, 'utf8');

const START_MARK = "document.getElementById('btn-ap-wp-rotate-all')?.addEventListener('click'";
const END_MARK = "document.getElementById('ap-worker-matrix')?.addEventListener('change'";

function sliceRotateAllHandler(src) {
  const start = src.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy handler btn-ap-wp-rotate-all trong public/app.js');
  const end = src.indexOf(END_MARK, start + START_MARK.length);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc ap-worker-matrix change');
  return src.slice(start, end);
}

test('btn-ap-wp-rotate-all parse response bằng safeReadJson(res)', () => {
  const handlerSrc = sliceRotateAllHandler(appSrc);
  assert.match(handlerSrc, /await\s+safeReadJson\(\s*res\s*\)/, 'Handler phải dùng await safeReadJson(res)');
  assert.ok(
    !/await\s+res\.json\(\s*\)/.test(handlerSrc),
    'Handler không được dùng await res.json() (dễ throw khi response không phải JSON)'
  );
});

test('btn-ap-wp-rotate-all guard !res.ok || !data trước khi dùng data', () => {
  const handlerSrc = sliceRotateAllHandler(appSrc);
  assert.ok(
    handlerSrc.includes('!res.ok || !data'),
    'Handler phải guard cả !res.ok lẫn !data'
  );
});

test('btn-ap-wp-rotate-all dùng optional chaining cho data.error và err.message', () => {
  const handlerSrc = sliceRotateAllHandler(appSrc);
  assert.ok(handlerSrc.includes('data?.error'), 'Phải dùng data?.error');
  assert.ok(handlerSrc.includes('err?.message'), 'Phải dùng err?.message trong catch');
});

test('btn-ap-wp-rotate-all vẫn gọi đúng endpoint worker-rotate với forceAll', () => {
  const handlerSrc = sliceRotateAllHandler(appSrc);
  assert.ok(handlerSrc.includes("'/api/ai-pool/worker-rotate'"), 'Phải gọi /api/ai-pool/worker-rotate');
  assert.ok(handlerSrc.includes('forceAll: true'), 'Phải gửi forceAll: true');
});
