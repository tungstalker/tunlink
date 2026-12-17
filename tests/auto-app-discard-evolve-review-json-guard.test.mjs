import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = 'window.discardEvolveReview = async function';
const END = 'window.collectEvolveBacklog';

function sliceHandler() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'Không tìm thấy window.discardEvolveReview trong public/app.js');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'Không tìm thấy mốc kết thúc window.collectEvolveBacklog sau handler');
  return src.slice(start, end);
}

test('discardEvolveReview bọc try/catch và dùng safeReadJson thay cho res.json()', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /try\s*\{/);
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Phải parse JSON bằng await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Không được dùng await res.json() trong handler này');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'Phải có khối } catch (err) {');
  assert.ok(handlerSrc.includes('err?.message'), 'Phải dùng err?.message khi báo lỗi');
});

test('discardEvolveReview dùng optional chaining và kiểm tra res.ok trước khi toast thành công', () => {
  const handlerSrc = sliceHandler();
  assert.ok(handlerSrc.includes('data?.selfEvolve'), 'Phải kiểm tra data?.selfEvolve');
  assert.ok(handlerSrc.includes('res.ok && data'), 'Phải kiểm tra res.ok && data');
  assert.ok(handlerSrc.includes('data?.error'), 'Phải hiển thị data?.error khi hủy thất bại');
  assert.ok(handlerSrc.includes('Không thể hủy Worktree chờ duyệt'), 'Phải có thông báo fallback khi thất bại');
});

test('discardEvolveReview vẫn gọi đúng endpoint discard và refresh panel Self-Evolve', () => {
  const handlerSrc = sliceHandler();
  assert.ok(handlerSrc.includes('/api/evolve/review/'), 'Phải gọi endpoint discard');
  assert.ok(handlerSrc.includes("method: 'POST'"), 'Phải dùng method POST');
  assert.ok(handlerSrc.includes('encodeURIComponent(issueId)'), 'Phải escape issueId');
  assert.ok(handlerSrc.includes('renderSelfEvolve()'), 'Phải render lại panel Self-Evolve');
  assert.ok(handlerSrc.includes('Đã hủy Worktree chờ duyệt'), 'Phải toast thành công khi hủy xong');
});
