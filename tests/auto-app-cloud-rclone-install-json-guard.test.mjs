import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection only: no dynamic code execution, no process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = "document.getElementById('btn-cloud-rclone-install')?.addEventListener('click'";
const END = "document.getElementById('btn-cloud-rclone-auth')";

function getHandlerSrc() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'Không tìm thấy handler btn-cloud-rclone-install trong public/app.js');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'Không tìm thấy mốc kết thúc btn-cloud-rclone-auth sau handler install');
  return src.slice(start, end);
}

test('btn-cloud-rclone-install handler bọc try/catch an toàn', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(handlerSrc.includes('try {'), 'handler phải mở khối "try {"');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'handler phải có "} catch (err) {"');
  assert.ok(handlerSrc.includes('err?.message'), 'catch phải dùng err?.message để hiển thị lỗi');
});

test('btn-cloud-rclone-install handler dùng safeReadJson thay cho res.json()', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'handler phải dùng await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'handler không được gọi await res.json() trực tiếp');
});

test('btn-cloud-rclone-install handler kiểm tra res.ok/data.ok và có fallback error', () => {
  const handlerSrc = getHandlerSrc();
  assert.ok(
    handlerSrc.includes('!res.ok || !data || !data.ok'),
    'handler phải kiểm tra !res.ok || !data || !data.ok'
  );
  assert.ok(handlerSrc.includes('data?.error'), 'handler phải dùng data?.error an toàn');
});
