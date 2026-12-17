import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');

const START_MARKER = 'window.deleteCloudFileEntry = async function';
const END_MARKER = "document.getElementById('btn-cloud-browse')";

async function readHandlerSource() {
  const src = await readFile(appJsPath, 'utf8');
  const start = src.indexOf(START_MARKER);
  assert.notEqual(start, -1, 'Không tìm thấy window.deleteCloudFileEntry trong public/app.js');
  const end = src.indexOf(END_MARKER, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc btn-cloud-browse sau handler');
  return src.slice(start, end);
}

test('deleteCloudFileEntry: không còn await res.json() trần', async () => {
  const handlerSrc = await readHandlerSource();
  assert.ok(
    !handlerSrc.includes('await res.json()'),
    'Handler vẫn gọi await res.json() — có thể ném lỗi khi response không phải JSON hợp lệ'
  );
});

test('deleteCloudFileEntry: dùng safeReadJson(res) để parse an toàn', async () => {
  const handlerSrc = await readHandlerSource();
  assert.ok(
    handlerSrc.includes('await safeReadJson(res)'),
    'Handler phải parse response bằng await safeReadJson(res)'
  );
});

test('deleteCloudFileEntry: bọc fetch trong try/catch và báo lỗi bằng err?.message', async () => {
  const handlerSrc = await readHandlerSource();
  assert.match(handlerSrc, /try\s*\{/, 'Thiếu khối try { bao quanh fetch/parse');
  assert.match(handlerSrc, /\}\s*catch\s*\(err\)\s*\{/, 'Thiếu khối } catch (err) {');
  assert.ok(
    handlerSrc.includes('err?.message'),
    'catch phải dùng err?.message để an toàn khi err không có message'
  );
});

test('deleteCloudFileEntry: kiểm tra res.ok && data và fallback data?.error', async () => {
  const handlerSrc = await readHandlerSource();
  assert.ok(
    handlerSrc.includes('res.ok && data'),
    'Phải kiểm tra res.ok && data trước khi thông báo xóa thành công'
  );
  assert.ok(
    handlerSrc.includes('data?.error'),
    'Phải dùng data?.error (optional chaining) khi hiển thị lỗi từ server'
  );
});
