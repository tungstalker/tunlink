import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const appPath = fileURLToPath(new URL('../public/app.js', import.meta.url));
const src = readFileSync(appPath, 'utf8');

// Tách thân một hàm gán vào window.* ở cấp top-level (dừng tại khai báo top-level kế tiếp)
function extractFn(name) {
  const marker = `window.${name} = async function`;
  const start = src.indexOf(marker);
  if (start === -1) return null;
  const rest = src.slice(start + marker.length);
  const m = rest.match(/\n(?=(?:window\.|function |async function ))/);
  const end = m ? start + marker.length + m.index : src.length;
  return src.slice(start, end);
}

const TARGETS = ['sendControlAction', 'pushClipboardToTarget', 'pullClipboardFromTarget'];

test('public/app.js còn hợp lệ về cú pháp sau khi bọc try/catch', () => {
  if (/^\s*(?:import|export)\s/m.test(src)) return; // bỏ qua nếu là ESM
  assert.doesNotThrow(() => new vm.Script(src, { filename: appPath }));
});

for (const name of TARGETS) {
  test(`${name}: dùng safeReadJson + try/catch, không còn res.json() trần`, () => {
    const body = extractFn(name);
    assert.ok(body, `không tìm thấy window.${name} trong public/app.js`);

    // Lỗi gốc: gọi await res.json() trần -> ném SyntaxError khi body rỗng/không phải JSON
    assert.ok(
      !/await\s+res\.json\(\)/.test(body),
      `${name} vẫn còn gọi await res.json() trần`
    );

    assert.match(body, /safeReadJson\(res\)/, `${name} thiếu safeReadJson(res)`);
    assert.match(body, /try\s*\{/, `${name} thiếu khối try`);
    assert.match(body, /catch\s*\(\s*err\s*\)/, `${name} thiếu catch (err)`);
    assert.match(
      body,
      /handleControlPermissionError\(res,\s*data\s*\|\|\s*\{\}/,
      `${name} chưa truyền data || {} vào handleControlPermissionError`
    );
    assert.match(
      body,
      /data\?\.error\s*\|\|\s*'Thao tác thất bại'/,
      `${name} thiếu fallback thông báo lỗi`
    );
    assert.match(
      body,
      /Phản hồi không hợp lệ từ máy đích/,
      `${name} thiếu cảnh báo khi phản hồi rỗng`
    );
  });
}
