import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection only: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = "document.getElementById('btn-side-matrix-clear')?.addEventListener('click'";
const END = '// NUMERIC PAIRING PASSWORD';

function readHandlerSrc() {
  const start = src.indexOf(START);
  assert.notEqual(start, -1, 'Không tìm thấy handler btn-side-matrix-clear trong public/app.js');
  const end = src.indexOf(END, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc // NUMERIC PAIRING PASSWORD');
  const handlerSrc = src.slice(start, end);
  assert.ok(handlerSrc.length > 0, 'Đoạn handler btn-side-matrix-clear không được rỗng');
  return handlerSrc;
}

test('btn-side-matrix-clear: dùng safeReadJson thay cho res.json() trần', () => {
  const handlerSrc = readHandlerSrc();
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Handler phải parse JSON bằng await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Handler không được dùng await res.json() vì response có thể không phải JSON');
});

test('btn-side-matrix-clear: kiểm tra !res.ok || !data và hiển thị data?.error', () => {
  const handlerSrc = readHandlerSrc();
  assert.ok(handlerSrc.includes('!res.ok || !data'), 'Handler phải chặn cả lỗi HTTP lẫn body rỗng/không hợp lệ');
  assert.ok(handlerSrc.includes('data?.error'), 'Handler phải ưu tiên hiển thị data?.error từ server');
  assert.ok(handlerSrc.includes('renderAiMatrix(data.liveMatrix)'), 'Handler vẫn phải render ma trận khi parse thành công');
});

test('btn-side-matrix-clear: bọc try/catch và báo lỗi bằng err?.message', () => {
  const handlerSrc = readHandlerSrc();
  assert.ok(handlerSrc.includes('try {'), 'Handler phải mở bằng try {');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'Handler phải có } catch (err) {');
  assert.ok(handlerSrc.includes('err?.message'), 'Handler phải dùng err?.message khi có exception');
  assert.ok(handlerSrc.includes("fetch('/api/matrix/clear', { method: 'POST' })"), 'Handler vẫn gọi POST /api/matrix/clear');
  assert.ok(handlerSrc.includes('showToast'), 'Handler phải phản hồi cho người dùng bằng showToast');
});
