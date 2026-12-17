import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection only: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START_MARK = "document.getElementById('swarm-form')?.addEventListener('submit'";
const END_MARK = "document.getElementById('btn-copy-nod')";

function sliceSwarmFormHandler(src) {
  const start = src.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy swarm-form submit handler trong public/app.js');
  const end = src.indexOf(END_MARK, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc btn-copy-nod sau swarm-form handler');
  return src.slice(start, end);
}

test('swarm-form submit dùng safeReadJson(res) thay cho await res.json()', () => {
  const handlerSrc = sliceSwarmFormHandler(appSrc);
  assert.match(handlerSrc, /await\s+safeReadJson\(\s*res\s*\)/, 'Handler phải dùng await safeReadJson(res)');
  assert.doesNotMatch(handlerSrc, /await\s+res\.json\(\s*\)/, 'Handler không được dùng await res.json() nữa');
});

test('swarm-form submit kiểm tra !res.ok || !data và dùng data?.error có fallback', () => {
  const handlerSrc = sliceSwarmFormHandler(appSrc);
  assert.match(handlerSrc, /if\s*\(\s*!res\.ok\s*\|\|\s*!data\s*\)/, 'Phải kiểm tra cả !res.ok lẫn !data');
  assert.match(handlerSrc, /data\?\.error/, 'Phải đọc lỗi bằng data?.error (optional chaining)');
  assert.match(handlerSrc, /Không thể gửi lệnh tới AI Điều phối trưởng/, 'Thiếu thông báo lỗi mặc định khi response không parse được JSON');
});

test('swarm-form submit có catch (err) dùng err?.message và vẫn giữ finally reset nút', () => {
  const handlerSrc = sliceSwarmFormHandler(appSrc);
  assert.match(handlerSrc, /\}\s*catch\s*\(\s*err\s*\)\s*\{/, 'Thiếu khối catch (err) để bắt lỗi fetch/parse');
  assert.match(handlerSrc, /err\?\.message/, 'catch phải dùng err?.message an toàn');
  assert.match(handlerSrc, /\}\s*finally\s*\{/, 'Phải giữ khối finally');
  assert.match(handlerSrc, /btn\.disabled\s*=\s*false\s*;/, 'finally phải trả lại trạng thái nút btn-run-swarm');
});

test('swarm-form submit vẫn gọi đúng endpoint và không phá vỡ luồng thành công', () => {
  const handlerSrc = sliceSwarmFormHandler(appSrc);
  assert.match(handlerSrc, /fetch\(\s*'\/api\/chat\/send'/, 'Phải gọi đúng /api/chat/send');
  assert.match(handlerSrc, /document\.getElementById\('swarm-instruction'\)\.value\s*=\s*''/, 'Phải xóa ô nhập sau khi gửi thành công');
  assert.match(handlerSrc, /fetchMesh\(\)/, 'Phải refresh mesh sau khi gửi thành công');
});
