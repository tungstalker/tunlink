import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Đọc file tĩnh theo đường dẫn tương đối của file test (KHÔNG dùng process.cwd(), KHÔNG dùng vm/eval/new Function)
const APP_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(APP_PATH, 'utf8');

const MARKER = "document.getElementById('remote-config-form').addEventListener('submit'";
const HANDLER_END = '\n});';

function extractRemoteConfigHandler(source) {
  const start = source.indexOf(MARKER);
  assert.notEqual(start, -1, 'Không tìm thấy handler remote-config-form trong public/app.js');
  const end = source.indexOf(HANDLER_END, start);
  assert.notEqual(end, -1, 'Không tìm thấy dấu kết thúc handler remote-config-form');
  return source.slice(start, end + HANDLER_END.length);
}

test('helper safeReadJson(res) vẫn còn trong public/app.js', () => {
  assert.match(src, /async function safeReadJson\(res\)/);
});

test('handler remote-config-form được bọc try/catch', () => {
  const handler = extractRemoteConfigHandler(src);
  assert.match(handler, /\btry\s*\{/);
  assert.match(handler, /\bcatch\s*\(\s*err\s*\)/);
});

test('handler remote-config-form dùng safeReadJson(res) thay cho res.json() trần', () => {
  const handler = extractRemoteConfigHandler(src);
  assert.match(handler, /safeReadJson\(res\)/);
  assert.doesNotMatch(handler, /await\s+res\.json\(\)/);
});

test('handler remote-config-form có thông báo lỗi dự phòng khi body không phải JSON', () => {
  const handler = extractRemoteConfigHandler(src);
  assert.match(handler, /!res\.ok\s*\|\|\s*!data/);
  assert.match(handler, /data\?\.error\s*\|\|\s*'Không lưu được cấu hình Domain từ xa'/);
  assert.match(handler, /err\?\.message\s*\|\|\s*'Không lưu được cấu hình Domain từ xa'/);
});

test('handler remote-config-form giữ nguyên luồng thành công cũ', () => {
  const handler = extractRemoteConfigHandler(src);
  assert.match(handler, /slotApiFetch\('\/api\/remote\/config'/);
  assert.match(handler, /method: 'POST'/);
  assert.match(handler, /document\.getElementById\('input-cf-token'\)\.value = ''/);
  assert.match(handler, /data\.remote\?\.status === 'error'/);
  assert.match(handler, /focusedSlotSettings = null;/);
  assert.match(handler, /fetchMesh\(\);/);
});
