import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START_MARK = 'window.approveEvolveReview = async function';
const END_MARK = 'window.discardEvolveReview';

function sliceApproveHandler(source) {
  const start = source.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy window.approveEvolveReview trong public/app.js');
  const end = source.indexOf(END_MARK, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc window.discardEvolveReview');
  assert.ok(end > start, 'Mốc kết thúc phải nằm sau mốc bắt đầu');
  return source.slice(start, end);
}

test('approveEvolveReview: có khối try { ... } bao quanh fetch/parse', () => {
  const handlerSrc = sliceApproveHandler(appSrc);
  assert.match(handlerSrc, /try \{/);
  assert.match(handlerSrc, /\} catch \(err\) \{/);
});

test('approveEvolveReview: dùng safeReadJson(res) thay cho await res.json()', () => {
  const handlerSrc = sliceApproveHandler(appSrc);
  assert.match(handlerSrc, /await safeReadJson\(res\)/);
  assert.ok(!handlerSrc.includes('await res.json()'), 'Handler không được dùng await res.json() trực tiếp');
});

test('approveEvolveReview: guard optional chaining cho data', () => {
  const handlerSrc = sliceApproveHandler(appSrc);
  assert.match(handlerSrc, /data\?\.selfEvolve/);
  assert.match(handlerSrc, /data\?\.error/);
});

test('approveEvolveReview: chỉ báo thành công khi res.ok && data', () => {
  const handlerSrc = sliceApproveHandler(appSrc);
  assert.match(handlerSrc, /res\.ok && data/);
  assert.ok(!/showToast\(res\.ok \?/.test(handlerSrc), 'Không được dùng điều kiện cũ showToast(res.ok ? ...)');
});

test('approveEvolveReview: catch báo lỗi bằng err?.message', () => {
  const handlerSrc = sliceApproveHandler(appSrc);
  const catchIdx = handlerSrc.indexOf('} catch (err) {');
  assert.notEqual(catchIdx, -1, 'Thiếu khối catch (err)');
  const tail = handlerSrc.slice(catchIdx);
  assert.match(tail, /err\?\.message/);
  assert.match(tail, /showToast\(/);
});

test('approveEvolveReview: slice không lan sang handler khác', () => {
  const handlerSrc = sliceApproveHandler(appSrc);
  assert.ok(handlerSrc.includes(START_MARK));
  assert.ok(!handlerSrc.includes(END_MARK), 'Slice phải dừng trước window.discardEvolveReview');
  assert.ok(!handlerSrc.includes('window.approveEvolveReview = async function', START_MARK.length), 'Chỉ được có 1 định nghĩa handler');
});
