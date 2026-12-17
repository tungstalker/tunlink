import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appJsPath, 'utf8');

const START_MARK = 'window.deleteNasSpace = async function';
const END_MARK = 'const NAS_UPLOAD_CHUNK_SIZE';

function sliceDeleteNasSpaceHandler(src) {
  const start = src.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy window.deleteNasSpace trong public/app.js');
  const end = src.indexOf(END_MARK, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc "const NAS_UPLOAD_CHUNK_SIZE" sau deleteNasSpace');
  return src.slice(start, end);
}

const handlerSrc = sliceDeleteNasSpaceHandler(appSrc);

test('deleteNasSpace: fetch + parse được bọc trong try/catch', () => {
  assert.ok(handlerSrc.includes('try {'), 'handlerSrc phải chứa "try {"');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'handlerSrc phải chứa "} catch (err) {"');
  assert.ok(handlerSrc.includes('err?.message'), 'handlerSrc phải dùng err?.message khi báo lỗi');
});

test('deleteNasSpace: dùng safeReadJson thay cho res.json()', () => {
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'handlerSrc phải gọi await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'handlerSrc không được dùng await res.json()');
});

test('deleteNasSpace: guard res.ok && data và fallback data?.error', () => {
  assert.ok(handlerSrc.includes('res.ok && data'), 'handlerSrc phải kiểm tra "res.ok && data"');
  assert.ok(handlerSrc.includes('data?.error'), 'handlerSrc phải dùng data?.error');
  assert.ok(!handlerSrc.includes('${data.error}'), 'handlerSrc không được truy cập data.error trực tiếp');
});

test('deleteNasSpace: giữ nguyên hành vi xóa phân vùng hợp lệ', () => {
  assert.ok(handlerSrc.includes('exitNasSpaceBrowse()'), 'phải thoát sandbox khi xóa phân vùng đang mở');
  assert.ok(handlerSrc.includes('meshData.cloudHub = data.cloudHub'), 'phải cập nhật cloudHub');
  assert.ok(handlerSrc.includes("lastCloudHubFp = ''"), 'phải reset lastCloudHubFp');
  assert.ok(handlerSrc.includes('renderCloudHub()'), 'phải render lại Cloud Hub');
});
