import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_PATH = join(__dirname, '..', 'public', 'app.js');
const src = readFileSync(APP_PATH, 'utf8');

// Tách thân hàm window.inspectGitHubRepos bằng cách đếm ngoặc nhọn,
// bỏ qua nội dung bên trong string / template literal / comment.
function extractFn(marker) {
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, 'Không tìm thấy ' + marker + ' trong public/app.js');
  const open = src.indexOf('{', start);
  assert.notEqual(open, -1, 'Không tìm thấy dấu { mở hàm');
  let depth = 0;
  let end = -1;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  for (let j = open; j < src.length; j++) {
    const c = src[j];
    const n = src[j + 1];
    if (lineComment) { if (c === '\n') lineComment = false; continue; }
    if (blockComment) { if (c === '*' && n === '/') { blockComment = false; j++; } continue; }
    if (quote) {
      if (c === '\\') { j++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '/' && n === '/') { lineComment = true; j++; continue; }
    if (c === '/' && n === '*') { blockComment = true; j++; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
  }
  assert.notEqual(end, -1, 'Không tìm thấy dấu } đóng hàm');
  return src.slice(start, end + 1);
}

const fn = extractFn('window.inspectGitHubRepos = async function');

test('inspectGitHubRepos có cú pháp hợp lệ (parse được)', () => {
  assert.doesNotThrow(() => new Function('window', 'document', 'escapeHtml', 'safeReadJson', fn));
});

test('inspectGitHubRepos dùng safeReadJson thay cho res.json() trần', () => {
  assert.match(fn, /safeReadJson\(res\)/);
  assert.doesNotMatch(fn, /await\s+res\.json\(\)/);
});

test('fetch + parse JSON nằm bên trong try/catch', () => {
  const tryIdx = fn.indexOf('try {');
  const fetchIdx = fn.indexOf('await fetch(');
  const catchIdx = fn.indexOf('catch (err)');
  assert.ok(tryIdx > -1, 'thiếu khối try');
  assert.ok(fetchIdx > tryIdx, 'fetch phải nằm trong try');
  assert.ok(catchIdx > fetchIdx, 'thiếu catch (err)');
});

test('không crash khi body không phải JSON hoặc response không ok', () => {
  assert.match(fn, /!res\.ok \|\| !data/);
  assert.match(fn, /data\?\.error/);
  assert.match(fn, /Không thể tải GitHub Repositories/);
});

test('thông báo lỗi vẫn được escapeHtml trước khi render', () => {
  assert.match(fn, /escapeHtml\(err\?\.message \|\| 'Không thể tải GitHub Repositories'\)/);
  assert.doesNotMatch(fn, /❌ \$\{data\.error\}/);
});

test('vẫn gọi đúng API và render danh sách repo như trước', () => {
  assert.match(fn, /\/api\/cloud\/github\/repos\?channelId=\$\{encodeURIComponent\(channelId\)\}/);
  assert.match(fn, /\(data\.repos \|\| \[\]\)\.length/);
  assert.match(fn, /\.slice\(0, 12\)/);
  assert.match(fn, /cloud-channel-inspector/);
});

test('không ảnh hưởng các handler khác trong cùng file', () => {
  assert.match(src, /window\.inspectGmailInbox = async function/);
  assert.match(src, /window\.deleteCloudChannel = async function/);
});
