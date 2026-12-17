import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Đọc tĩnh từ đường dẫn tương đối file test — KHÔNG dùng process.cwd(), KHÔNG dùng vm/eval/new Function.
const src = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'),
  'utf8'
);

const start = src.indexOf('async function loadGitHubVersions(');
const end = src.indexOf('window.rollbackToGitHubVersion = async function', start);

 test('xác định được biên hàm loadGitHubVersions', () => {
  assert.ok(start >= 0, 'Không tìm thấy khai báo `async function loadGitHubVersions(` trong public/app.js');
  assert.ok(end > start, 'Không tìm thấy mốc `window.rollbackToGitHubVersion = async function` sau loadGitHubVersions');
});

const fnSrc = src.slice(start, end);

test('loadGitHubVersions dùng safeReadJson(res) thay cho res.json()', () => {
  assert.ok(
    fnSrc.includes('await safeReadJson(res)'),
    'loadGitHubVersions phải gọi `await safeReadJson(res)`'
  );
  assert.ok(
    !fnSrc.includes('await res.json()'),
    'loadGitHubVersions vẫn còn `await res.json()` — sẽ ném SyntaxError khi response không phải JSON'
  );
});

test('loadGitHubVersions có guard !data trước khi đọc data.ok', () => {
  assert.ok(
    fnSrc.includes('!res.ok || !data || !data.ok'),
    'Thiếu guard `!data` — safeReadJson trả về null khi body không parse được'
  );
});

test('loadGitHubVersions dùng optional chaining cho data?.error và err?.message', () => {
  assert.ok(
    fnSrc.includes('escapeHtml(data?.error'),
    'Phải dùng `escapeHtml(data?.error ...)` để không ném TypeError khi data === null'
  );
  assert.ok(
    fnSrc.includes('escapeHtml(err?.message'),
    'Phải dùng `escapeHtml(err?.message ...)` để chịu được err không có message'
  );
});

test('loadGitHubVersions vẫn giữ finally để mở khóa nút', () => {
  assert.ok(fnSrc.includes('finally'), 'Mất khối `finally`');
  assert.ok(fnSrc.includes('btn.disabled = false'), 'Mất lệnh mở khóa nút trong `finally`');
});

test('loadGitHubVersions vẫn gọi renderGitHubVersionsList sau khi gán cachedGhVersions', () => {
  assert.ok(fnSrc.includes('cachedGhVersions = data.versions || []'));
  assert.ok(fnSrc.includes('renderGitHubVersionsList()'));
});
