import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY — no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appJsPath, 'utf8');

const START_MARK = 'window.retryWorkflowSubtask = async function';
const END_MARK = 'function initWorkflowTabListeners()';

function sliceHandler(src) {
  const start = src.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy window.retryWorkflowSubtask trong public/app.js');
  const end = src.indexOf(END_MARK, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc function initWorkflowTabListeners()');
  const handlerSrc = src.slice(start, end);
  assert.ok(handlerSrc.length > 0, 'Đoạn handler rỗng');
  return handlerSrc;
}

const handlerSrc = sliceHandler(appSrc);

test('retryWorkflowSubtask dùng await safeReadJson(res) thay cho res.json()', () => {
  assert.match(handlerSrc, /await\s+safeReadJson\(\s*res\s*\)/, 'Handler phải dùng safeReadJson(res)');
  assert.doesNotMatch(handlerSrc, /await\s+res\.json\(\s*\)/, 'Handler không được dùng await res.json()');
});

test('retryWorkflowSubtask gộp điều kiện !res.ok || !data', () => {
  assert.match(handlerSrc, /if\s*\(\s*!res\.ok\s*\|\|\s*!data\s*\)/, 'Thiếu guard !res.ok || !data');
  assert.doesNotMatch(handlerSrc, /if\s*\(\s*!res\.ok\s*\)\s*return/, 'Điều kiện cũ !res.ok riêng lẻ vẫn còn');
});

test('retryWorkflowSubtask dùng optional chaining an toàn cho data và err', () => {
  assert.match(handlerSrc, /data\?\.error/, 'Thiếu data?.error');
  assert.doesNotMatch(handlerSrc, /\$\{data\.error/, 'Vẫn còn truy cập data.error không an toàn');
  assert.match(handlerSrc, /err\?\.message/, 'Thiếu err?.message');
  assert.match(handlerSrc, /err\?\.message\s*\|\|\s*'Không chạy lại được\.'/, 'Thiếu fallback cho err?.message');
});

test('retryWorkflowSubtask vẫn gọi đúng API và refresh giao diện', () => {
  assert.match(handlerSrc, /\/api\/workflows\/job\/control/, 'Sai endpoint điều khiển workflow');
  assert.match(handlerSrc, /action:\s*'retry-subtask'/, 'Thiếu action retry-subtask');
  assert.match(handlerSrc, /await\s+loadWorkflowOverview\(true\)/, 'Thiếu loadWorkflowOverview(true)');
  assert.match(handlerSrc, /fetchMesh\(\)/, 'Thiếu fetchMesh()');
});

test('handler không rò rỉ sang các hàm khác trong đoạn slice', () => {
  assert.equal(handlerSrc.includes('window.cancelWorkflowJob'), false, 'Slice bị lẫn sang cancelWorkflowJob');
  assert.equal(handlerSrc.includes('window.applyWorkflowPreset'), false, 'Slice bị lẫn sang applyWorkflowPreset');
});
