import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');

const START_MARK = "document.getElementById('btn-ap-wp-save')?.addEventListener('click'";
const END_MARK = "document.getElementById('btn-ap-wp-reconcile')";

async function loadHandlerSrc() {
  const src = await readFile(appJsPath, 'utf8');
  const start = src.indexOf(START_MARK);
  assert.ok(start >= 0, 'Không tìm thấy handler btn-ap-wp-save trong public/app.js');
  const end = src.indexOf(END_MARK, start + START_MARK.length);
  assert.ok(end > start, 'Không tìm thấy mốc kết thúc btn-ap-wp-reconcile sau handler btn-ap-wp-save');
  return src.slice(start, end);
}

test('btn-ap-wp-save: parse JSON bằng safeReadJson(res) thay cho res.json()', async () => {
  const handlerSrc = await loadHandlerSrc();
  assert.match(
    handlerSrc,
    /await\s+safeReadJson\(\s*res\s*\)/,
    'Handler phải dùng `await safeReadJson(res)` để không ném lỗi khi body không phải JSON hợp lệ'
  );
  assert.doesNotMatch(
    handlerSrc,
    /await\s+res\.json\(\s*\)/,
    'Handler không được gọi `await res.json()` trực tiếp nữa'
  );
});

test('btn-ap-wp-save: chặn cả khi !res.ok hoặc data rỗng', async () => {
  const handlerSrc = await loadHandlerSrc();
  assert.match(
    handlerSrc,
    /!\s*res\.ok\s*\|\|\s*!data/,
    'Điều kiện lỗi phải là `!res.ok || !data`'
  );
});

test('btn-ap-wp-save: dùng optional chaining cho data?.error và err?.message', async () => {
  const handlerSrc = await loadHandlerSrc();
  assert.match(
    handlerSrc,
    /data\?\.error/,
    'Phải đọc thông báo lỗi bằng `data?.error`'
  );
  assert.match(
    handlerSrc,
    /err\?\.message/,
    'Khối catch phải dùng `err?.message` để chịu được lỗi không có message'
  );
});
