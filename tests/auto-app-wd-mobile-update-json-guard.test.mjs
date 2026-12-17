import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no new Function, no eval, no vm, no cwd.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = readFileSync(join(repoRoot, 'public', 'app.js'), 'utf8');

const START = "document.getElementById('btn-wd-mobile-update')?.addEventListener('click'";
const END = 'function renderSelfEvolve()';

function getHandlerSrc() {
  const start = appSrc.indexOf(START);
  assert.notEqual(start, -1, 'Không tìm thấy handler btn-wd-mobile-update trong public/app.js');
  const end = appSrc.indexOf(END, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc function renderSelfEvolve()');
  return appSrc.slice(start, end);
}

test('btn-wd-mobile-update: parse JSON an toàn bằng safeReadJson', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'handler phải dùng await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'handler không được dùng await res.json() trần');
});

test('btn-wd-mobile-update: bọc try/catch và guard dữ liệu null', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(handlerSrc.includes('try {'), 'handler phải có khối try {');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'handler phải có khối } catch (err) {');
  assert.ok(handlerSrc.includes('err?.message'), 'handler phải dùng err?.message khi báo lỗi');
  assert.ok(handlerSrc.includes('res.ok && data'), 'handler phải kiểm tra res.ok && data trước khi dùng data');
  assert.ok(handlerSrc.includes('data?.error'), 'handler phải dùng data?.error (optional chaining)');
});

test('btn-wd-mobile-update: vẫn gọi đúng endpoint và refresh mesh', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(handlerSrc.includes("fetch('/api/watchdog/mobile-update'"), 'handler vẫn phải gọi /api/watchdog/mobile-update');
  assert.ok(handlerSrc.includes('fetchMesh()'), 'handler vẫn phải gọi fetchMesh() sau khi gửi lệnh thành công');
});
