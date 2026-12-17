import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Static assertions only: đọc source public/chat.js và tách riêng thân từng hàm.
// Không thực thi bất kỳ DOM handler nào ở đây (Function constructor bị cấm).

const here = path.dirname(fileURLToPath(import.meta.url));
const chatJsPath = path.resolve(here, '..', 'public', 'chat.js');
const selfPath = fileURLToPath(import.meta.url);
const src = fs.readFileSync(chatJsPath, 'utf8');

const BLOCK_STARTS = {
  selectWorkspaceProject: /window\.selectWorkspaceProject\s*=\s*async\s+function/,
  deleteWorkspaceProject: /window\.deleteWorkspaceProject\s*=\s*async\s+function/,
  loadProjectBrowserDir: /(?:window\.loadProjectBrowserDir\s*=\s*)?async\s+function\s+loadProjectBrowserDir/
};

// Tìm vị trí `{` mở thân hàm: bỏ qua danh sách tham số (có thể chứa `{}` trong default value).
function findBodyOpen(from) {
  let paren = 0;
  for (let i = from; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '(') { paren += 1; continue; }
    if (ch === ')') {
      paren -= 1;
      if (paren === 0) return src.indexOf('{', i + 1);
    }
  }
  return -1;
}

// Tách thân hàm bằng cách đếm cặp ngoặc nhọn, bỏ qua chuỗi & comment,
// để không cắt sớm cũng không lan sang hàm kế tiếp.
function extractBlock(pattern) {
  const m = pattern.exec(src);
  assert.ok(m, `Không tìm thấy định nghĩa hàm trong public/chat.js: ${pattern}`);
  const start = m.index;
  const open = findBodyOpen(start + m[0].length);
  assert.ok(open !== -1, `Không tìm thấy dấu { mở thân hàm: ${pattern}`);

  let depth = 0;
  let quote = '';
  let lineComment = false;
  let blockComment = false;
  let end = -1;

  for (let i = open; i < src.length; i += 1) {
    const ch = src[i];
    const nxt = src[i + 1];
    if (lineComment) { if (ch === '\n') lineComment = false; continue; }
    if (blockComment) { if (ch === '*' && nxt === '/') { blockComment = false; i += 1; } continue; }
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && nxt === '/') { lineComment = true; i += 1; continue; }
    if (ch === '/' && nxt === '*') { blockComment = true; i += 1; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') { depth += 1; continue; }
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) { end = i + 1; break; }
    }
  }

  assert.ok(end !== -1, `Không tìm thấy dấu } đóng thân hàm: ${pattern}`);
  return src.slice(start, end);
}

test('safeReadJson vẫn được định nghĩa trong public/chat.js', () => {
  const m = /async\s+function\s+safeReadJson\s*\(\s*res\s*\)\s*\{[\s\S]*?\n\}/.exec(src);
  assert.ok(m, 'Không tìm thấy định nghĩa async function safeReadJson(res) trong public/chat.js');
  assert.ok(m[0].includes('await res.json()'), 'safeReadJson phải là nơi gọi res.json() có bọc try/catch');
  assert.ok(/catch/.test(m[0]), 'safeReadJson phải bắt lỗi khi parse JSON');
  assert.ok(/return\s+null/.test(m[0]), 'safeReadJson phải trả về null khi parse lỗi');
});

test('selectWorkspaceProject: dùng safeReadJson + guard data?.conversation?.id', () => {
  const block = extractBlock(BLOCK_STARTS.selectWorkspaceProject);
  assert.ok(block.includes('window.selectWorkspaceProject'), 'Sai phạm vi tách hàm selectWorkspaceProject');
  assert.ok(block.includes('await safeReadJson(res)'), 'selectWorkspaceProject phải dùng await safeReadJson(res)');
  assert.ok(!block.includes('await res.json()'), 'selectWorkspaceProject không còn await res.json()');
  assert.ok(block.includes('data?.conversation?.id'), 'selectWorkspaceProject phải guard bằng data?.conversation?.id');
});

test('deleteWorkspaceProject: dùng safeReadJson + guard !res.ok || !data', () => {
  const block = extractBlock(BLOCK_STARTS.deleteWorkspaceProject);
  assert.ok(block.includes('window.deleteWorkspaceProject'), 'Sai phạm vi tách hàm deleteWorkspaceProject');
  assert.ok(block.includes('await safeReadJson(res)'), 'deleteWorkspaceProject phải dùng await safeReadJson(res)');
  assert.ok(!block.includes('await res.json()'), 'deleteWorkspaceProject không còn await res.json()');
  assert.ok(block.includes('!res.ok || !data'), 'deleteWorkspaceProject phải có guard !res.ok || !data');
  assert.ok(block.includes('data?.error'), 'deleteWorkspaceProject phải đọc data?.error an toàn');
});

test('loadProjectBrowserDir: dùng safeReadJson + guard !res.ok || !data', () => {
  const block = extractBlock(BLOCK_STARTS.loadProjectBrowserDir);
  assert.ok(block.includes('loadProjectBrowserDir'), 'Sai phạm vi tách hàm loadProjectBrowserDir');
  assert.ok(block.includes('await safeReadJson(res)'), 'loadProjectBrowserDir phải dùng await safeReadJson(res)');
  assert.ok(!block.includes('await res.json()'), 'loadProjectBrowserDir không còn await res.json()');
  assert.ok(block.includes('!res.ok || !data'), 'loadProjectBrowserDir phải có guard !res.ok || !data');
  assert.ok(block.includes('data?.error'), 'loadProjectBrowserDir phải đọc data?.error an toàn');
});

test('3 hàm được tách đúng phạm vi, không lan sang khai báo hàm khác', () => {
  for (const name of Object.keys(BLOCK_STARTS)) {
    const block = extractBlock(BLOCK_STARTS[name]);
    assert.ok(BLOCK_STARTS[name].test(block), `${name}: block phải bắt đầu bằng định nghĩa của chính nó`);
    assert.ok(block.trimEnd().endsWith('}'), `${name}: block phải kết thúc bằng dấu }`);
    assert.ok(!/\nwindow\.[A-Za-z_$][\w$]*\s*=/.test(block), `${name}: block không được lan sang khai báo window.* kế tiếp`);
  }
});

test('test không dựng hàm từ source DOM (Function constructor / eval bị cấm)', () => {
  const self = fs.readFileSync(selfPath, 'utf8');
  // Dựng needle động để file test không chứa chính literal đang bị cấm (tránh self-reference).
  const banned = ['new', 'Function'].join(' ') + '(';
  assert.ok(!self.includes(banned), 'test không được dựng hàm từ source DOM');
  assert.ok(!/\beval\s*\(/.test(self), 'test không được dùng eval');
});
