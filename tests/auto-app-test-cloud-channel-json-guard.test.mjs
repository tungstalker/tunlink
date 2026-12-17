import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appJsPath, 'utf8');

const START_MARKER = 'window.testCloudChannel = async function';
const END_MARKER = 'window.deleteCloudChannel';

function extractHandlerSrc() {
  const start = appSrc.indexOf(START_MARKER);
  assert.notEqual(start, -1, 'Không tìm thấy window.testCloudChannel trong public/app.js');
  const end = appSrc.indexOf(END_MARKER, start);
  assert.notEqual(end, -1, 'Không tìm thấy window.deleteCloudChannel để chốt phạm vi handler');
  return appSrc.slice(start, end);
}

test('window.testCloudChannel bọc toàn bộ thân hàm trong try/catch', () => {
  const handlerSrc = extractHandlerSrc();
  assert.match(handlerSrc, /try \{/);
  assert.match(handlerSrc, /\} catch \(err\) \{/);
  assert.match(handlerSrc, /err\?\.message/);
});

test('window.testCloudChannel dùng safeReadJson thay cho await res.json()', () => {
  const handlerSrc = extractHandlerSrc();
  assert.match(handlerSrc, /await safeReadJson\(res\)/);
  assert.equal(
    /await res\.json\(\)/.test(handlerSrc),
    false,
    'window.testCloudChannel không được dùng await res.json() nữa'
  );
});

test('window.testCloudChannel guard dữ liệu trả về bằng optional chaining', () => {
  const handlerSrc = extractHandlerSrc();
  assert.match(handlerSrc, /data\?\.cloudHub/);
  assert.match(handlerSrc, /res\.ok && data/);
  assert.match(handlerSrc, /data\?\.error/);
});
