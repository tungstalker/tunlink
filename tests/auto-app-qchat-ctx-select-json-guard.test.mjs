import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = "document.getElementById('qchat-ctx-select')?.addEventListener('change'";
const END = "document.getElementById('btn-qchat-tts')";

function sliceHandler() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'Không tìm thấy qchat-ctx-select change handler trong public/app.js');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'Không tìm thấy mốc kết thúc btn-qchat-tts sau handler qchat-ctx-select');
  return src.slice(start, end);
}

test('qchat-ctx-select handler dùng safeReadJson thay cho res.json()', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /await\s+safeReadJson\(\s*res\s*\)/, 'handler phải dùng await safeReadJson(res)');
  assert.ok(!/await\s+res\.json\(\s*\)/.test(handlerSrc), 'handler không được dùng await res.json()');
});

test('qchat-ctx-select handler guard cả !res.ok lẫn !data', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /!res\.ok\s*\|\|\s*!data/, 'handler phải kiểm tra !res.ok || !data');
});

test('qchat-ctx-select handler dùng optional chaining an toàn', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /data\?\.error/, 'handler phải dùng data?.error');
  assert.match(handlerSrc, /err\?\.message/, 'handler phải dùng err?.message');
  assert.ok(!/\$\{data\.error\b/.test(handlerSrc), 'handler không được truy cập data.error trực tiếp');
  assert.ok(!/\$\{err\.message\b/.test(handlerSrc), 'handler không được truy cập err.message trực tiếp');
});

test('qchat-ctx-select handler vẫn gọi đúng API đổi context', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /fetch\('\/api\/chat\/context'/, 'handler vẫn POST tới /api/chat/context');
  assert.match(handlerSrc, /ollamaNumCtx/, 'handler vẫn gửi ollamaNumCtx');
});
