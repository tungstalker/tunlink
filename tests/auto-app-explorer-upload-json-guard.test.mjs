import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appPath = path.join(__dirname, '..', 'public', 'app.js');
const src = fs.readFileSync(appPath, 'utf8');

const MKDIR_START = "document.getElementById('btn-exp-mkdir')";
const UPLOAD_START = "expUploadInput.addEventListener('change'";

function blockFrom(marker, len) {
  const i = src.indexOf(marker);
  assert.notEqual(i, -1, 'Thiếu marker trong public/app.js: ' + marker);
  return src.slice(i, i + len);
}

const mkdirStartIdx = src.indexOf(MKDIR_START);
const mkdirEndIdx = src.indexOf('const expUploadInput =', mkdirStartIdx);
assert.notEqual(mkdirStartIdx, -1, 'Thiếu marker MKDIR_START trong public/app.js');
assert.ok(mkdirEndIdx > mkdirStartIdx, 'Thiếu mốc kết thúc expUploadInput sau btn-exp-mkdir');
const mkdirBlock = src.slice(mkdirStartIdx, mkdirEndIdx);
const uploadBlock = blockFrom(UPLOAD_START, 2800);

test('safeReadJson helper vẫn được dùng trong app.js', () => {
  assert.ok(src.includes('safeReadJson'), 'app.js không còn tham chiếu safeReadJson');
});

test('btn-exp-mkdir: try/catch + safeReadJson + guard !res.ok || !data', () => {
  assert.ok(mkdirBlock.includes('try {'), 'mkdir thiếu try/catch');
  assert.ok(mkdirBlock.includes('catch (err)'), 'mkdir thiếu catch (err)');
  assert.ok(mkdirBlock.includes('await safeReadJson(res)'), 'mkdir chưa dùng safeReadJson(res)');
  assert.ok(!mkdirBlock.includes('await res.json()'), 'mkdir vẫn còn res.json() thô (dễ throw khi body không phải JSON)');
  assert.ok(mkdirBlock.includes('if (!res.ok || !data)'), 'mkdir thiếu guard !res.ok || !data');
  assert.ok(mkdirBlock.includes('Không tạo được thư mục'), 'mkdir thiếu thông báo lỗi mặc định');
  assert.ok(mkdirBlock.includes('loadExplorerDir(explorerState.currentPath)'), 'mkdir mất bước reload thư mục');
});

test('expUploadInput change: okCount + safeReadJson + finally reset input', () => {
  assert.ok(uploadBlock.includes('let okCount = 0'), 'upload thiếu biến okCount');
  assert.ok(uploadBlock.includes('await safeReadJson(res)'), 'upload chưa dùng safeReadJson(res)');
  assert.ok(!uploadBlock.includes('await res.json()'), 'upload vẫn còn res.json() thô');
  assert.ok(uploadBlock.includes('okCount += 1'), 'upload thiếu tăng okCount khi thành công');
  assert.ok(uploadBlock.includes('if (okCount > 0)'), 'upload thiếu guard okCount > 0 trước khi báo tổng kết');
  assert.ok(uploadBlock.includes("'HTTP ' + res.status"), 'upload thiếu fallback HTTP status khi body rỗng');
  assert.ok(uploadBlock.includes('Lỗi kết nối'), 'upload thiếu thông báo lỗi kết nối trong catch');
  assert.ok(uploadBlock.includes('} finally {'), 'upload thiếu finally');
  assert.ok(uploadBlock.includes("expUploadInput.value = '';"), 'upload thiếu reset input trong finally');
});
