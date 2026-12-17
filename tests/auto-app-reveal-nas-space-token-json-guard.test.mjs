import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START_ANCHOR = 'window.revealNasSpaceToken = async function';
const END_ANCHOR = 'window.rotateNasSpaceToken';

function sliceHandler(src) {
  const start = src.indexOf(START_ANCHOR);
  assert.notEqual(start, -1, `Không tìm thấy "${START_ANCHOR}" trong public/app.js`);
  const end = src.indexOf(END_ANCHOR, start);
  assert.notEqual(end, -1, `Không tìm thấy mốc kết thúc "${END_ANCHOR}" sau handler revealNasSpaceToken`);
  return src.slice(start, end);
}

test('revealNasSpaceToken: handler tồn tại và được slice đúng phạm vi', () => {
  const handlerSrc = sliceHandler(appSrc);
  assert.ok(handlerSrc.startsWith(START_ANCHOR));
  assert.ok(handlerSrc.includes('/reveal-token'));
  assert.ok(!handlerSrc.includes(END_ANCHOR));
});

test('revealNasSpaceToken: dùng safeReadJson(res) thay cho await res.json()', () => {
  const handlerSrc = sliceHandler(appSrc);
  assert.match(handlerSrc, /await\s+safeReadJson\(\s*res\s*\)/, 'Phải parse JSON qua safeReadJson(res)');
  assert.doesNotMatch(handlerSrc, /await\s+res\.json\(\s*\)/, 'Không được dùng await res.json() trần trong handler này');
});

test('revealNasSpaceToken: guard !res.ok || !data và dùng data?.error', () => {
  const handlerSrc = sliceHandler(appSrc);
  assert.match(handlerSrc, /!\s*res\.ok\s*\|\|\s*!\s*data/, 'Phải kiểm tra cả !res.ok lẫn !data');
  assert.match(handlerSrc, /data\?\.error/, 'Phải dùng optional chaining data?.error');
  assert.doesNotMatch(handlerSrc, /\$\{\s*data\.error\s*\}/, 'Không được truy cập data.error trực tiếp');
});

test('revealNasSpaceToken: bọc try/catch và báo lỗi qua err?.message', () => {
  const handlerSrc = sliceHandler(appSrc);
  assert.match(handlerSrc, /try\s*\{/, 'Thân handler phải nằm trong khối try');
  assert.match(handlerSrc, /\}\s*catch\s*\(\s*err\s*\)\s*\{/, 'Phải có khối catch (err)');
  assert.match(handlerSrc, /err\?\.message/, 'Phải dùng err?.message khi báo lỗi');
  assert.match(handlerSrc, /showToast\(/, 'Phải thông báo lỗi cho người dùng');
});

test('revealNasSpaceToken: try mở trước fetch và catch là khối cuối của handler', () => {
  const handlerSrc = sliceHandler(appSrc);
  const tryIdx = handlerSrc.indexOf('try {');
  const fetchIdx = handlerSrc.indexOf('await fetch(');
  const catchIdx = handlerSrc.indexOf('} catch (err) {');
  assert.ok(tryIdx !== -1 && fetchIdx !== -1 && catchIdx !== -1);
  assert.ok(tryIdx < fetchIdx, 'try { phải xuất hiện trước lời gọi fetch');
  assert.ok(catchIdx > fetchIdx, 'catch phải nằm sau lời gọi fetch');
});
