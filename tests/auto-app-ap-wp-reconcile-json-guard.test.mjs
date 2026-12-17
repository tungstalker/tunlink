import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const appJsPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(appJsPath, 'utf8');

const START = "document.getElementById('btn-ap-wp-reconcile')?.addEventListener('click'";
const END = "document.getElementById('btn-ap-wp-rotate-all')";

function handlerSource() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'Không tìm thấy handler btn-ap-wp-reconcile trong public/app.js');
  const end = src.indexOf(END, start + START.length);
  assert.ok(end > start, 'Không tìm thấy mốc kết thúc btn-ap-wp-rotate-all sau handler reconcile');
  return src.slice(start, end);
}

test('btn-ap-wp-reconcile parse response bằng safeReadJson', () => {
  const handlerSrc = handlerSource();
  assert.match(handlerSrc, /await\s+safeReadJson\(res\)/, 'Handler phải dùng await safeReadJson(res)');
  assert.doesNotMatch(handlerSrc, /await\s+res\.json\(\)/, 'Handler không được dùng await res.json()');
});

test('btn-ap-wp-reconcile guard khi response rỗng/không phải JSON', () => {
  const handlerSrc = handlerSource();
  assert.match(handlerSrc, /if\s*\(\s*!res\.ok\s*\|\|\s*!data\s*\)/, 'Phải kiểm tra !res.ok || !data');
  assert.match(handlerSrc, /data\?\.error/, 'Phải dùng data?.error');
  assert.match(handlerSrc, /err\?\.message/, 'Phải dùng err?.message');
});

test('btn-ap-wp-reconcile vẫn gọi đúng endpoint reconcileOnly', () => {
  const handlerSrc = handlerSource();
  assert.match(handlerSrc, /\/api\/ai-pool\/worker-rotate/, 'Phải gọi /api/ai-pool/worker-rotate');
  assert.match(handlerSrc, /reconcileOnly:\s*true/, 'Phải gửi reconcileOnly: true');
});
