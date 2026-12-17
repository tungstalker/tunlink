import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// STATIC-ONLY: chỉ đọc source public/app.js, tuyệt đối không import/eval/chạy code browser.
const APP_PATH = fileURLToPath(new URL('../public/app.js', import.meta.url));
const src = readFileSync(APP_PATH, 'utf8');

const BLOCKS = [
  {
    name: 'window.openRemoteEditor',
    start: 'window.openRemoteEditor = async function (filePath) {',
    end: "document.getElementById('btn-editor-close')"
  },
  {
    name: 'btn-editor-save handler',
    start: "document.getElementById('btn-editor-save').addEventListener('click', async () => {",
    end: 'window.renameRemoteEntry = async function'
  },
  {
    name: 'window.renameRemoteEntry',
    start: 'window.renameRemoteEntry = async function (oldPath, currentName) {',
    end: 'window.deleteRemoteEntry = async function'
  },
  {
    name: 'window.deleteRemoteEntry',
    start: 'window.deleteRemoteEntry = async function (targetPath, name) {',
    end: null
  }
];

function sliceBlock(block) {
  const start = src.indexOf(block.start);
  assert.ok(start >= 0, `Thiếu block trong public/app.js: ${block.name}`);
  let end;
  if (block.end) {
    end = src.indexOf(block.end, start + block.start.length);
    assert.ok(end > start, `Không xác định được giới hạn cuối của ${block.name}`);
  } else {
    const idx = src.indexOf('\n};', start + block.start.length);
    assert.ok(idx > start, `Không tìm thấy dấu kết thúc của ${block.name}`);
    end = idx + 3;
  }
  return src.slice(start, end);
}

test('public/app.js định nghĩa helper safeReadJson', () => {
  assert.match(src, /function\s+safeReadJson\s*\(/);
});

for (const block of BLOCKS) {
  test(`${block.name}: dùng safeReadJson + guard JSON thay cho res.json()`, () => {
    const code = sliceBlock(block);
    assert.ok(
      code.includes('await safeReadJson(res)'),
      `${block.name}: thiếu 'await safeReadJson(res)'`
    );
    assert.ok(
      !code.includes('await res.json()'),
      `${block.name}: vẫn còn 'await res.json()' gây crash khi response không phải JSON`
    );
    assert.ok(code.includes('try {'), `${block.name}: thiếu try/catch quanh meshOrLocalFetch`);
    assert.ok(/catch\s*(\(|\{)/.test(code), `${block.name}: thiếu catch`);
    assert.ok(code.includes('!res.ok || !data'), `${block.name}: thiếu guard '!res.ok || !data'`);
    assert.ok(code.includes('data?.error'), `${block.name}: thiếu optional chaining 'data?.error'`);
  });
}

test('test này thuần static, không eval/Function constructor', () => {
  const self = readFileSync(fileURLToPath(new URL('./auto-app-explorer-actions-json-guard.test.mjs', import.meta.url)), 'utf8');
  const evalNeedle = ['ev', 'al', '('].join('');
  const fnNeedle = ['new', 'Fun', 'ction'].join(' ');
  assert.ok(!self.includes(evalNeedle), 'test không được dùng eval');
  assert.ok(!self.includes(fnNeedle), 'test không được dùng Function constructor');
});
