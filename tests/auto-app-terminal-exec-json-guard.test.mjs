import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(APP_PATH, 'utf8');

function extractFunction(name) {
  const startIdx = src.indexOf(`async function ${name}(`);
  assert.notEqual(startIdx, -1, `Không tìm thấy hàm ${name} trong public/app.js`);
  const parenEnd = src.indexOf(')', startIdx);
  const braceStart = src.indexOf('{', parenEnd);
  assert.ok(braceStart > parenEnd, `Không tìm thấy thân hàm ${name}`);
  let depth = 0;
  for (let i = braceStart; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(startIdx, i + 1);
    }
  }
  throw new Error(`Không tìm thấy dấu đóng của hàm ${name}`);
}

const fn = extractFunction('executeTerminalCommand');

test('executeTerminalCommand dùng safeReadJson(res) thay cho res.json()', () => {
  assert.match(fn, /const\s+data\s*=\s*await\s+safeReadJson\(res\);/);
  assert.doesNotMatch(fn, /await\s+res\.json\(\)/);
});

test('safeReadJson được định nghĩa sẵn trong public/app.js', () => {
  assert.match(
    src,
    /(async\s+function\s+safeReadJson|function\s+safeReadJson|const\s+safeReadJson|let\s+safeReadJson|var\s+safeReadJson)/
  );
});

test('guard gộp !res.ok || !data và được đặt sau lời gọi safeReadJson', () => {
  const readIdx = fn.indexOf('safeReadJson(res)');
  const guardIdx = fn.indexOf('if (!res.ok || !data) {');
  assert.ok(readIdx !== -1, 'Thiếu lời gọi safeReadJson(res)');
  assert.ok(guardIdx !== -1, 'Thiếu guard `if (!res.ok || !data)`');
  assert.ok(readIdx < guardIdx, 'safeReadJson phải được gọi trước guard');
});

test('handleControlPermissionError nhận object an toàn (data || {})', () => {
  assert.match(fn, /handleControlPermissionError\(res,\s*data\s*\|\|\s*\{\},\s*targetNodeId,\s*label/);
  assert.doesNotMatch(fn, /handleControlPermissionError\(res,\s*data,/);
});

test('thông báo lỗi dùng optional chaining, không truy cập trực tiếp data.error', () => {
  assert.match(fn, /data\?\.error/);
  assert.doesNotMatch(fn, /\$\{data\.error\}/);
});

test('catch dùng err?.message thay cho err.message', () => {
  assert.match(fn, /err\?\.message/);
  assert.doesNotMatch(fn, /\$\{err\.message\}/);
});

test('vẫn giữ nguyên luồng thành công: cwd/stdout/stderr', () => {
  assert.match(fn, /termCwds\[targetNodeId\]\s*=\s*data\.cwd/);
  assert.match(fn, /if\s*\(data\.stdout\)/);
  assert.match(fn, /if\s*\(data\.stderr\)/);
  assert.match(fn, /outEl\.scrollTop\s*=\s*outEl\.scrollHeight/);
});

test('vẫn gọi meshOrLocalFetch và finally mở lại nút chạy lệnh', () => {
  assert.match(fn, /meshOrLocalFetch\(targetNodeId,\s*\{/);
  assert.match(fn, /finally\s*\{\s*btn\.disabled\s*=\s*false;\s*\}/);
});
