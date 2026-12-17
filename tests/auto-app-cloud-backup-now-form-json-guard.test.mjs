import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = "document.getElementById('cloud-backup-now-form')?.addEventListener('submit'";
const END = "document.getElementById('cloud-backup-policy-form')";

function sliceHandler() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'Không tìm thấy handler cloud-backup-now-form trong public/app.js');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'Không tìm thấy mốc kết thúc cloud-backup-policy-form');
  return src.slice(start, end);
}

test('cloud-backup-now-form dùng safeReadJson(res) thay cho res.json()', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /await\s+safeReadJson\(\s*res\s*\)/, 'handler phải dùng await safeReadJson(res)');
  assert.doesNotMatch(handlerSrc, /await\s+res\.json\(\)/, 'handler không được gọi await res.json() trực tiếp');
});

test('cloud-backup-now-form kiểm tra data trước khi dùng và fallback cho data.error', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /if\s*\(\s*res\.ok\s*&&\s*data\s*\)/, 'phải kiểm tra res.ok && data');
  assert.match(handlerSrc, /data\?\.error/, 'phải dùng optional chaining cho data.error');
  assert.match(handlerSrc, /Không thể tạo bản sao lưu thiết bị/, 'phải có thông báo lỗi mặc định');
});

test('cloud-backup-now-form có catch(err) và vẫn có finally khôi phục nút', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /\}\s*catch\s*\(\s*err\s*\)\s*\{/, 'phải có khối catch(err)');
  assert.match(handlerSrc, /err\?\.message/, 'catch phải dùng err?.message an toàn');
  assert.match(handlerSrc, /\}\s*finally\s*\{/, 'phải giữ khối finally');
  assert.match(handlerSrc, /if\s*\(\s*btn\s*\)\s*btn\.disabled\s*=\s*false/, 'finally phải bật lại nút');
});
