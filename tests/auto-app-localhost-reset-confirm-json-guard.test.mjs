import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Đọc file theo đường dẫn tương đối của chính file test (KHÔNG dùng process.cwd(), KHÔNG dùng vm)
const appPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const MARKER = "'/api/auth/localhost-reset/confirm'";
const start = src.indexOf(MARKER);

test('handler localhost-reset-confirm tồn tại trong public/app.js', () => {
  assert.notEqual(start, -1, 'Không tìm thấy fetch tới /api/auth/localhost-reset/confirm trong public/app.js');
});

// Cắt đúng phạm vi handler: từ fetch tới hết khối `} finally { ... }` kết thúc bằng `});`
const finallyIdx = start === -1 ? -1 : src.indexOf('} finally {', start);
const endIdx = finallyIdx === -1 ? -1 : src.indexOf('});', finallyIdx);
const block = start === -1 || endIdx === -1 ? '' : src.slice(start, endIdx + 3);

test('dùng safeReadJson(res) thay cho res.json() trần', () => {
  assert.notEqual(block, '', 'Không trích được khối handler để kiểm tra');
  assert.match(block, /const data = await safeReadJson\(res\);/, 'Phải dùng safeReadJson(res)');
  assert.doesNotMatch(block, /await res\.json\(\)/, 'Không được dùng await res.json() trong handler này');
});

test('guard !data khi response không phải JSON hợp lệ', () => {
  assert.match(block, /if \(!res\.ok \|\| !data\) return showToast\(/, 'Thiếu guard `!data`');
  assert.match(block, /data\?\.error/, 'Phải dùng optional chaining data?.error');
  assert.match(block, /'Không đặt lại được mật khẩu'/, 'Thiếu thông báo lỗi mặc định');
});

test('có catch (err) đứng trước finally và finally vẫn mở lại nút', () => {
  const catchIdx = block.indexOf('} catch (err) {');
  const finallyPos = block.indexOf('} finally {');
  assert.notEqual(catchIdx, -1, 'Thiếu khối catch (err)');
  assert.notEqual(finallyPos, -1, 'Thiếu khối finally');
  assert.ok(catchIdx < finallyPos, 'catch phải đứng trước finally');
  assert.match(block, /err\?\.message \|\| 'Không đặt lại được mật khẩu'/, 'catch phải toast err?.message có fallback');
  assert.match(block, /\} finally \{\s*btn\.disabled = false;\s*\}/, 'finally phải reset btn.disabled = false');
});

test('safeReadJson vẫn được định nghĩa sẵn trong app.js', () => {
  assert.ok(
    /(async\s+)?function\s+safeReadJson\s*\(|const\s+safeReadJson\s*=/.test(src),
    'Không tìm thấy định nghĩa safeReadJson trong public/app.js'
  );
});
