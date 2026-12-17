import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection only: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START_MARK = 'window.cancelWorkflowJob = async function';
const END_MARK = 'window.retryWorkflowSubtask';

function sliceCancelWorkflowJobHandler() {
  const start = appSrc.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy window.cancelWorkflowJob trong public/app.js');
  const end = appSrc.indexOf(END_MARK, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc window.retryWorkflowSubtask');
  assert.ok(end > start, 'Mốc kết thúc phải nằm sau mốc bắt đầu');
  return appSrc.slice(start, end);
}

test('cancelWorkflowJob parse response bằng safeReadJson(res)', () => {
  const handlerSrc = sliceCancelWorkflowJobHandler();
  assert.match(handlerSrc, /await\s+safeReadJson\(\s*res\s*\)/, 'Handler phải dùng await safeReadJson(res)');
  assert.doesNotMatch(handlerSrc, /await\s+res\.json\(\s*\)/, 'Handler không được dùng await res.json()');
});

test('cancelWorkflowJob chặn response rỗng / không hợp lệ', () => {
  const handlerSrc = sliceCancelWorkflowJobHandler();
  assert.match(handlerSrc, /!\s*res\.ok\s*\|\|\s*!data/, 'Phải kiểm tra !res.ok || !data');
  assert.match(handlerSrc, /data\?\.error/, 'Phải dùng data?.error');
});

test('cancelWorkflowJob an toàn khi lỗi không có message', () => {
  const handlerSrc = sliceCancelWorkflowJobHandler();
  assert.match(handlerSrc, /err\?\.message/, 'Phải dùng err?.message');
  // FIX: đúng thứ tự tham số assert.doesNotMatch(string, regexp[, message])
  assert.doesNotMatch(
    handlerSrc,
    /catch\s*\(\s*err\s*\)\s*\{\s*showToast\(\s*`❌\s*\$\{err\.message\}/,
    'Không được dùng err.message trần trong catch'
  );
});
