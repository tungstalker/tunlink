import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP_JS = join(ROOT, 'public', 'app.js');

const START_MARK = "document.getElementById('btn-cloud-refresh')?.addEventListener('click'";
const END_MARK = "document.getElementById('btn-cloud-rclone-install')";

function readHandlerSrc() {
  const src = readFileSync(APP_JS, 'utf8');
  const startIdx = src.indexOf(START_MARK);
  assert.ok(startIdx >= 0, 'Không tìm thấy handler btn-cloud-refresh trong public/app.js');
  const endIdx = src.indexOf(END_MARK, startIdx);
  assert.ok(endIdx > startIdx, 'Không tìm thấy mốc kết thúc btn-cloud-rclone-install sau handler btn-cloud-refresh');
  return src.slice(startIdx, endIdx);
}

test('btn-cloud-refresh: handler được bọc trong try/catch', () => {
  const handlerSrc = readHandlerSrc();
  assert.match(handlerSrc, /try\s*\{/);
  assert.match(handlerSrc, /\}\s*catch\s*\(err\)\s*\{/);
});

test('btn-cloud-refresh: dùng safeReadJson(res) thay cho await res.json()', () => {
  const handlerSrc = readHandlerSrc();
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Handler phải dùng await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Handler không được dùng await res.json() trần');
});

test('btn-cloud-refresh: kiểm tra !res.ok || !data và hiển thị data?.error', () => {
  const handlerSrc = readHandlerSrc();
  assert.ok(handlerSrc.includes('!res.ok || !data'), 'Handler phải guard !res.ok || !data');
  assert.ok(handlerSrc.includes('data?.error'), 'Handler phải dùng data?.error cho thông báo lỗi');
});

test('btn-cloud-refresh: catch dùng err?.message an toàn', () => {
  const handlerSrc = readHandlerSrc();
  assert.ok(handlerSrc.includes('err?.message'), 'Handler phải dùng err?.message trong catch');
  assert.ok(handlerSrc.includes("fetch('/api/cloud/state?refresh=1')"), 'Handler vẫn gọi đúng endpoint /api/cloud/state?refresh=1');
});
