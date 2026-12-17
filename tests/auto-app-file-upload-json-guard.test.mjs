import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Đọc file tĩnh theo đường dẫn tương đối của file test (KHÔNG dùng process.cwd(), KHÔNG dùng vm/eval/new Function)
const APP_JS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(APP_JS, 'utf8');

const start = src.indexOf("document.getElementById('file-form').addEventListener('submit'");
const end = src.indexOf('// Projects & Manual Probe', start);

test('xác định được phạm vi handler file-form', () => {
  assert.ok(start >= 0, 'Thiếu handler file-form trong public/app.js');
  assert.ok(end > start, 'Thiếu mốc "// Projects & Manual Probe" sau handler file-form');
});

const handlerSrc = src.slice(start, end);

test('file-form dùng safeReadJson(res) thay cho res.json() trần', () => {
  assert.match(handlerSrc, /const data = await safeReadJson\(res\);/);
  assert.doesNotMatch(handlerSrc, /await res\.json\(\)/);
});

test('file-form guard !data khi phản hồi không phải JSON hợp lệ', () => {
  assert.match(handlerSrc, /if \(!res\.ok \|\| !data\) \{/);
  assert.match(handlerSrc, /data\?\.error \|\| 'Phản hồi không hợp lệ'/);
  assert.doesNotMatch(handlerSrc, /\$\{data\.error\}/);
});

test('file-form catch dùng err?.message an toàn', () => {
  assert.match(handlerSrc, /err\?\.message \|\| 'Lỗi mạng'/);
  assert.doesNotMatch(handlerSrc, /\$\{err\.message\}/);
});

test('file-form vẫn dọn progress + btn trong finally', () => {
  assert.match(handlerSrc, /finally \{\s*prog\.textContent = '';\s*btn\.disabled = false;\s*\}/);
});

test('file-form vẫn giữ luồng thành công (successCount + reset form)', () => {
  assert.match(handlerSrc, /successCount \+= 1;/);
  assert.match(handlerSrc, /if \(successCount > 0\) \{/);
  assert.match(handlerSrc, /selectedFiles = \[\];/);
  assert.match(handlerSrc, /updateSelectedFilesUi\(\);/);
  assert.match(handlerSrc, /fetchMesh\(\);/);
});

test('safeReadJson vẫn tồn tại và được tái sử dụng trong app.js', () => {
  const hits = src.match(/safeReadJson/g) || [];
  assert.ok(hits.length >= 2, 'safeReadJson phải được định nghĩa sẵn và tái sử dụng trong handler upload');
});
