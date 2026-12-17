import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Đọc file theo đường dẫn tương đối của file test (KHÔNG dùng process.cwd())
const APP_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(APP_PATH, 'utf8');

function sliceFn(name, nextName) {
  const marker = `window.${name} = async function`;
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, `Không tìm thấy ${marker} trong public/app.js`);
  const end = nextName
    ? src.indexOf(`window.${nextName} = async function`, start + marker.length)
    : src.length;
  assert.ok(end > start, `Không tìm thấy phần thân của ${marker}`);
  return src.slice(start, end);
}

const startFn = sliceFn('startNodeOllama', 'setNodeAiRole');
const roleFn = sliceFn('setNodeAiRole', 'saveNodeOllamaConfig');

test('public/app.js vẫn còn helper safeReadJson để tái sử dụng', () => {
  assert.match(src, /safeReadJson/);
});

test('startNodeOllama: bọc try/catch + safeReadJson(res), không còn await res.json()', () => {
  assert.match(startFn, /try\s*\{/);
  assert.match(startFn, /catch\s*\(\s*err\s*\)/);
  assert.match(startFn, /await\s+safeReadJson\(\s*res\s*\)/);
  assert.doesNotMatch(startFn, /await\s+res\.json\(\)/);
  assert.match(startFn, /data\?\.error/);
  assert.match(startFn, /err\?\.message/);
  assert.match(startFn, /!data\s*\|\|\s*data\.ok\s*===\s*false/);
});

test('setNodeAiRole: bọc try/catch + safeReadJson(res) và báo lỗi khi res không ok', () => {
  assert.match(roleFn, /try\s*\{/);
  assert.match(roleFn, /catch\s*\(\s*err\s*\)/);
  assert.match(roleFn, /await\s+safeReadJson\(\s*res\s*\)/);
  assert.doesNotMatch(roleFn, /await\s+res\.json\(\)/);
  assert.match(roleFn, /data\?\.error/);
  assert.match(roleFn, /err\?\.message/);
  assert.match(roleFn, /else\s*\{/);
});

test('không còn truy cập data.error trực tiếp (không optional chaining) trong 2 hàm', () => {
  assert.doesNotMatch(startFn, /\$\{data\.error\}/);
  assert.doesNotMatch(roleFn, /\$\{data\.error\}/);
});
