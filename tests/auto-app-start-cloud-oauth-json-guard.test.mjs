import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: resolve repo root from this test file, never cwd, never eval.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');

const HANDLER_START = 'async function startCloudOAuth(';
const HANDLER_END = 'window.connectGoogleDriveForGmail';

async function readHandlerSource() {
  const src = await readFile(appJsPath, 'utf8');
  const start = src.indexOf(HANDLER_START);
  assert.ok(start >= 0, `Không tìm thấy ${HANDLER_START} trong public/app.js`);
  const end = src.indexOf(HANDLER_END, start);
  assert.ok(end > start, `Không tìm thấy mốc ${HANDLER_END} sau startCloudOAuth`);
  return src.slice(start, end);
}

test('startCloudOAuth bọc try/catch quanh fetch + parse JSON', async () => {
  const handlerSrc = await readHandlerSource();
  assert.match(handlerSrc, /try\s*\{/);
  assert.match(handlerSrc, /\}\s*catch\s*\(\s*err\s*\)\s*\{/);
});

test('startCloudOAuth dùng safeReadJson thay cho res.json()', async () => {
  const handlerSrc = await readHandlerSource();
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Thiếu await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Vẫn còn await res.json() không được bảo vệ');
});

test('startCloudOAuth siết điều kiện lỗi và không crash khi data null', async () => {
  const handlerSrc = await readHandlerSource();
  assert.ok(handlerSrc.includes('!res.ok || !data || !data.authUrl'), 'Thiếu kiểm tra !res.ok || !data || !data.authUrl');
  assert.ok(handlerSrc.includes('data?.error'), 'Thiếu truy cập an toàn data?.error');
});

test('startCloudOAuth báo lỗi thân thiện từ err?.message', async () => {
  const handlerSrc = await readHandlerSource();
  assert.ok(handlerSrc.includes('err?.message'), 'Thiếu dùng err?.message trong catch');
  assert.ok(handlerSrc.includes('showToast('), 'Thiếu showToast khi có lỗi');
});
