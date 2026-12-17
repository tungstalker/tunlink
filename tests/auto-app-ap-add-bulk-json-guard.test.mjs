import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no process.cwd(), no node:vm, no eval, no new Function.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');
const appJsSrc = readFileSync(appJsPath, 'utf8');

const HANDLER_START = "document.getElementById('btn-ap-add-bulk')?.addEventListener('click'";
const HANDLER_END = 'async function applyEmailMode(';

function sliceBulkHandler(src) {
  const startIdx = src.indexOf(HANDLER_START);
  assert.notEqual(startIdx, -1, 'Không tìm thấy handler btn-ap-add-bulk trong public/app.js');
  const endIdx = src.indexOf(HANDLER_END, startIdx);
  return endIdx === -1 ? src.slice(startIdx) : src.slice(startIdx, endIdx);
}

const handlerSrc = sliceBulkHandler(appJsSrc);

test('btn-ap-add-bulk: parse phản hồi qua safeReadJson(res)', () => {
  assert.match(
    handlerSrc,
    /await\s+safeReadJson\(\s*res\s*\)/,
    'Handler phải dùng `await safeReadJson(res)` để không ném lỗi khi body không phải JSON hợp lệ'
  );
});

test('btn-ap-add-bulk: không còn gọi trực tiếp await res.json()', () => {
  assert.equal(
    /await\s+res\.json\(\s*\)/.test(handlerSrc),
    false,
    'Handler không được dùng `await res.json()` (dễ throw khi server trả HTML/204/rỗng)'
  );
});

test('btn-ap-add-bulk: chặn cả khi res.ok nhưng data null/undefined', () => {
  assert.match(
    handlerSrc,
    /if\s*\(\s*!res\.ok\s*\|\|\s*!data\s*\)/,
    'Điều kiện phải là `if (!res.ok || !data)` để tránh truy cập data.aiPool/data.count khi data null'
  );
  assert.match(
    handlerSrc,
    /data\?\.error/,
    'Phải đọc lỗi bằng optional chaining `data?.error`'
  );
  assert.equal(
    /\$\{\s*data\.error\s*\|\|/.test(handlerSrc),
    false,
    'Không được dùng `data.error ||` không an toàn trong toast lỗi'
  );
});

test('btn-ap-add-bulk: catch an toàn khi err null/undefined', () => {
  assert.match(
    handlerSrc,
    /err\?\.message\s*\|\|\s*'[^']+'/,
    'Catch phải dùng `err?.message || ...` để không crash khi throw giá trị không phải Error'
  );
});

test('btn-ap-add-bulk: giữ nguyên luồng lưu hàng loạt hợp lệ', () => {
  assert.match(handlerSrc, /\/api\/ai-pool\/providers\/bulk/);
  assert.match(handlerSrc, /bulkEl\.value\s*=\s*''/);
  assert.match(handlerSrc, /renderAiPool\(true\)/);
  assert.match(handlerSrc, /fetchMesh\(\)/);
});
