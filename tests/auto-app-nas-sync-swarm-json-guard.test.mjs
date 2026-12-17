import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START_MARK = "document.getElementById('btn-nas-sync-swarm')?.addEventListener('click'";
const END_MARK = "document.getElementById('nas-add-space-form')";

function sliceSyncSwarmHandler(src) {
  const start = src.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy handler btn-nas-sync-swarm trong public/app.js');
  const end = src.indexOf(END_MARK, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc nas-add-space-form sau handler btn-nas-sync-swarm');
  return src.slice(start, end);
}

test('btn-nas-sync-swarm: không còn await res.json() trần', () => {
  const handlerSrc = sliceSyncSwarmHandler(appSrc);
  assert.ok(
    !handlerSrc.includes('await res.json()'),
    'Handler vẫn dùng `await res.json()` — có thể ném lỗi khi response không phải JSON hợp lệ'
  );
});

test('btn-nas-sync-swarm: dùng safeReadJson(res) để parse an toàn', () => {
  const handlerSrc = sliceSyncSwarmHandler(appSrc);
  assert.ok(
    handlerSrc.includes('await safeReadJson(res)'),
    'Handler phải parse response bằng safeReadJson(res)'
  );
});

test('btn-nas-sync-swarm: kiểm tra res.ok && data trước khi dùng data', () => {
  const handlerSrc = sliceSyncSwarmHandler(appSrc);
  assert.ok(
    handlerSrc.includes('res.ok && data'),
    'Handler phải kiểm tra `res.ok && data` để tránh truy cập data null'
  );
});

test('btn-nas-sync-swarm: dùng data?.error với thông báo fallback', () => {
  const handlerSrc = sliceSyncSwarmHandler(appSrc);
  assert.ok(handlerSrc.includes('data?.error'), 'Phải dùng optional chaining cho data?.error');
  assert.ok(
    handlerSrc.includes('Không thể đồng bộ cấu hình NAS sang Swarm'),
    'Thiếu thông báo fallback khi server không trả về error'
  );
});

test('btn-nas-sync-swarm: bọc try/catch và báo lỗi qua err?.message', () => {
  const handlerSrc = sliceSyncSwarmHandler(appSrc);
  assert.ok(handlerSrc.includes('try {'), 'Handler phải được bọc trong try {');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'Handler phải có } catch (err) {');
  assert.ok(handlerSrc.includes('err?.message'), 'catch phải dùng err?.message để an toàn');
  assert.ok(
    handlerSrc.includes('Lỗi đồng bộ NAS'),
    'catch phải hiển thị toast lỗi đồng bộ NAS'
  );
});

test('btn-nas-sync-swarm: vẫn gọi đúng endpoint sync-swarm', () => {
  const handlerSrc = sliceSyncSwarmHandler(appSrc);
  assert.ok(handlerSrc.includes("'/api/cloud/nas/sync-swarm'"), 'Endpoint /api/cloud/nas/sync-swarm bị mất');
  assert.ok(handlerSrc.includes('syncedNodes'), 'Logic đếm syncedNodes bị mất');
  assert.ok(handlerSrc.includes('failedNodes'), 'Logic đếm failedNodes bị mất');
});
