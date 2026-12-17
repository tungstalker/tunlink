import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(resolve(root, 'public', 'app.js'), 'utf8');

function region(startStr, endStr) {
  const i = src.indexOf(startStr);
  assert.ok(i >= 0, `Không tìm thấy đoạn bắt đầu: ${startStr}`);
  const j = src.indexOf(endStr, i + startStr.length);
  assert.ok(j > i, `Không tìm thấy đoạn kết thúc cho: ${startStr}`);
  return src.slice(i, j);
}

test('safeReadJson vẫn còn được định nghĩa trong public/app.js', () => {
  assert.match(src, /async function safeReadJson\(res\)\s*\{/);
});

test('wd-app-form: bọc try/catch + safeReadJson(res)', () => {
  const block = region("document.getElementById('wd-app-form')?.addEventListener('submit'", 'window.deleteWatchedApp');
  assert.match(block, /try\s*\{/);
  assert.match(block, /catch\s*\(err\)/);
  assert.match(block, /await safeReadJson\(res\)/);
  assert.doesNotMatch(block, /await res\.json\(\)/);
  assert.match(block, /data\?\.error/);
});

test('deleteWatchedApp: kiểm tra res.ok + safeReadJson(res)', () => {
  const block = region('window.deleteWatchedApp = async (id) => {', 'window.healNodeAction');
  assert.match(block, /try\s*\{/);
  assert.match(block, /catch\s*\(err\)/);
  assert.match(block, /const res = await fetch\(/);
  assert.match(block, /await safeReadJson\(res\)/);
  assert.match(block, /if \(!res\.ok\)/);
});

test('healNodeAction: bọc try/catch + safeReadJson(res), vẫn gọi safeReloadAfterUpdate', () => {
  const block = region('window.healNodeAction = async (targetNodeId, action) => {', '\n};');
  assert.match(block, /try\s*\{/);
  assert.match(block, /catch\s*\(err\)/);
  assert.match(block, /await safeReadJson\(res\)/);
  assert.doesNotMatch(block, /await res\.json\(\)/);
  assert.match(block, /data\?\.ok !== false/);
  assert.match(block, /safeReloadAfterUpdate\(\{/);
});
