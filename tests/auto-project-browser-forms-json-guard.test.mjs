/**
 * Regression test — Project Browser JSON guard (public/chat.js)
 *
 * Bối cảnh: 2 handler nằm sát nhau (btn-proj-mkdir ~6837 và proj-create-form ~6867)
 * từng gọi `await res.json()` thô. Khi API trả body không phải JSON (502 HTML từ proxy,
 * 204 rỗng, trang lỗi...) thì res.json() ném SyntaxError và handler chết im lặng,
 * người dùng không thấy toast lỗi nào.
 *
 * Kỳ vọng: cả 2 handler dùng `await safeReadJson(res)` + guard `!res.ok || !data`
 * (và `!data.project` cho form tạo Project), đọc lỗi bằng optional chaining `data?.error`.
 *
 * Đây là STATIC ASSERTION thuần tuý: chỉ đọc text nguồn, KHÔNG dùng eval,
 * KHÔNG dùng new Function, KHÔNG import/execute public/chat.js.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHAT_JS = path.resolve(HERE, '..', 'public', 'chat.js');
const src = readFileSync(CHAT_JS, 'utf8');

const MKDIR_START = "document.getElementById('btn-proj-mkdir')?.addEventListener('click'";
const CREATE_START = "document.getElementById('proj-create-form')?.addEventListener('submit'";

function indexOfMarker(marker, label) {
  const i = src.indexOf(marker);
  assert.notEqual(i, -1, `Không tìm thấy ${label} trong public/chat.js`);
  return i;
}

function extractBlock(startMarker, endMarker, label) {
  const start = indexOfMarker(startMarker, label);
  if (!endMarker) return src.slice(start, start + 3000);
  const end = src.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `Không xác định được kết thúc block của ${label}`);
  return src.slice(start, end);
}

// btn-proj-mkdir nằm ngay trước proj-create-form nên dùng chính marker sau làm biên phải.
const mkdirBlock = extractBlock(MKDIR_START, CREATE_START, 'btn-proj-mkdir');
const createBlock = extractBlock(CREATE_START, null, 'proj-create-form');

test('btn-proj-mkdir dùng safeReadJson(res) thay cho await res.json()', () => {
  assert.ok(mkdirBlock.includes('/api/chat/fs/mkdir'), 'Sai block: không thấy endpoint /api/chat/fs/mkdir');
  assert.ok(
    mkdirBlock.includes('await safeReadJson(res)'),
    'btn-proj-mkdir phải parse response bằng await safeReadJson(res)'
  );
  assert.ok(
    !mkdirBlock.includes('await res.json()'),
    'btn-proj-mkdir không được còn await res.json() thô'
  );
});

test('btn-proj-mkdir có guard !res.ok || !data và đọc lỗi bằng data?.error', () => {
  assert.ok(
    mkdirBlock.includes('!res.ok || !data'),
    'btn-proj-mkdir phải guard cả !res.ok lẫn !data'
  );
  assert.ok(
    mkdirBlock.includes('data?.error'),
    "btn-proj-mkdir phải dùng optional chaining data?.error khi báo lỗi"
  );
  assert.ok(
    !mkdirBlock.includes('${data.error'),
    'btn-proj-mkdir không được truy cập data.error không an toàn'
  );
  const guardAt = mkdirBlock.indexOf('!res.ok || !data');
  const useAt = mkdirBlock.indexOf('data.path');
  assert.ok(guardAt !== -1 && useAt !== -1 && guardAt < useAt, 'Guard phải đứng trước khi dùng data.path');
});

test('proj-create-form dùng safeReadJson(res) thay cho await res.json()', () => {
  assert.ok(createBlock.includes('/api/chat/projects/save'), 'Sai block: không thấy endpoint /api/chat/projects/save');
  assert.ok(
    createBlock.includes('await safeReadJson(res)'),
    'proj-create-form phải parse response bằng await safeReadJson(res)'
  );
  assert.ok(
    !createBlock.includes('await res.json()'),
    'proj-create-form không được còn await res.json() thô'
  );
});

test('proj-create-form guard !res.ok || !data và kiểm tra !data.project', () => {
  assert.ok(
    createBlock.includes('!res.ok || !data'),
    'proj-create-form phải guard cả !res.ok lẫn !data'
  );
  assert.ok(
    createBlock.includes('!data.project'),
    'proj-create-form phải guard thêm !data.project trước khi gán createdProj'
  );
  assert.ok(
    createBlock.includes('data?.error'),
    "proj-create-form phải dùng optional chaining data?.error khi báo lỗi"
  );
  assert.ok(
    !createBlock.includes('${data.error'),
    'proj-create-form không được truy cập data.error không an toàn'
  );
  const guardAt = createBlock.indexOf('!data.project');
  const useAt = createBlock.indexOf('const createdProj = data.project;');
  assert.ok(guardAt !== -1 && useAt !== -1 && guardAt < useAt, 'Guard !data.project phải đứng trước khi dùng data.project');
});

test('2 handler không dùng eval / Function constructor', () => {
  for (const [label, block] of [['btn-proj-mkdir', mkdirBlock], ['proj-create-form', createBlock]]) {
    assert.ok(!/\beval\s*\(/.test(block), `${label} không được dùng eval()`);
    assert.ok(!/new\s+Function\s*\(/.test(block), `${label} không được dùng new Function()`);
  }
});

test('safeReadJson vẫn được tham chiếu trong public/chat.js', () => {
  const hits = src.match(/safeReadJson/g) || [];
  assert.ok(hits.length >= 3, 'safeReadJson phải được định nghĩa/import và dùng ở nhiều nơi');
});
