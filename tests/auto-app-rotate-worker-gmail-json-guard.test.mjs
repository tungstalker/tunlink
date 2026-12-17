import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: resolve app.js relative to this test file (no cwd, no dynamic execution).
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START_MARK = "if (action !== 'rotate-worker-gmail' || !nodeId) return;";
const END_MARK = "document.getElementById('ap-cli-models-grid')";

function sliceHandler(source) {
  const start = source.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy đầu handler `rotate-worker-gmail` trong public/app.js');
  const end = source.indexOf(END_MARK, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc `ap-cli-models-grid` sau handler rotate-worker-gmail');
  return source.slice(start, end);
}

const handlerSrc = sliceHandler(src);

test('rotate-worker-gmail: dùng safeReadJson(res) thay cho res.json()', () => {
  assert.match(handlerSrc, /await\s+safeReadJson\(\s*res\s*\)/, 'Handler phải parse response qua safeReadJson(res)');
  assert.doesNotMatch(handlerSrc, /await\s+res\.json\(\s*\)/, 'Handler không được gọi await res.json() trực tiếp');
});

test('rotate-worker-gmail: chặn response lỗi hoặc payload rỗng', () => {
  assert.match(handlerSrc, /if\s*\(\s*!res\.ok\s*\|\|\s*!data\s*\)/, 'Phải kiểm tra đồng thời !res.ok và !data');
  assert.match(handlerSrc, /data\?\.error/, 'Phải đọc data?.error bằng optional chaining');
});

test('rotate-worker-gmail: catch block an toàn với err?.message', () => {
  assert.match(handlerSrc, /err\?\.message/, 'catch phải dùng err?.message để không ném lỗi khi err rỗng');
});

test('rotate-worker-gmail: giữ nguyên endpoint và payload gốc', () => {
  assert.match(handlerSrc, /\/api\/ai-pool\/worker-rotate/);
  assert.match(handlerSrc, /JSON\.stringify\(\s*\{\s*nodeId\s*\}\s*\)/);
});
