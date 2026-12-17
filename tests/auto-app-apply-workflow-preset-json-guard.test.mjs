import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const APP_JS = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const appSrc = readFileSync(APP_JS, 'utf8');

const START_MARK = 'window.applyWorkflowPreset = async function';
const END_MARK = 'window.cancelWorkflowJob';

function sliceHandler() {
  const start = appSrc.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy window.applyWorkflowPreset trong public/app.js');
  const end = appSrc.indexOf(END_MARK, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc window.cancelWorkflowJob sau applyWorkflowPreset');
  const handlerSrc = appSrc.slice(start, end);
  assert.ok(handlerSrc.length > 0, 'Đoạn handler applyWorkflowPreset rỗng');
  return handlerSrc;
}

test('applyWorkflowPreset dùng safeReadJson(res) thay cho await res.json()', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /await\s+safeReadJson\(\s*res\s*\)/, 'Handler phải dùng await safeReadJson(res)');
  assert.doesNotMatch(handlerSrc, /await\s+res\.json\(\s*\)/, 'Handler không được dùng await res.json()');
});

test('applyWorkflowPreset chặn response lỗi hoặc body rỗng/không hợp lệ', () => {
  const handlerSrc = sliceHandler();
  assert.match(
    handlerSrc,
    /if\s*\(\s*!\s*res\.ok\s*\|\|\s*!\s*data\s*\)/,
    'Handler phải kiểm tra !res.ok || !data trước khi đọc dữ liệu'
  );
  assert.match(handlerSrc, /data\?\.error/, 'Phải dùng optional chaining data?.error');
  assert.doesNotMatch(handlerSrc, /\bdata\.error\b/, 'Không được truy cập data.error không an toàn');
});

test('applyWorkflowPreset an toàn khi lỗi không có message', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /err\?\.message/, 'Phải dùng optional chaining err?.message');
  assert.match(
    handlerSrc,
    /err\?\.message\s*\|\|\s*'Không áp dụng được preset\.'/, 
    'catch phải có fallback message'
  );
  assert.doesNotMatch(handlerSrc, /\berr\.message\b/, 'Không được truy cập err.message không an toàn');
});
