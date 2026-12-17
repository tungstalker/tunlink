import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(root, 'public', 'app.js'), 'utf8');

const start = src.indexOf('window.launchRustDeskPeer = async function');
assert.ok(start >= 0, 'window.launchRustDeskPeer phải tồn tại trong public/app.js');
const end = src.indexOf('\n};', start);
assert.ok(end > start, 'Không tìm thấy dấu kết thúc của launchRustDeskPeer');
const body = src.slice(start, end + 3);

test('safeReadJson helper vẫn được định nghĩa sẵn', () => {
  assert.match(src, /function\s+safeReadJson\s*\(/);
});

test('launchRustDeskPeer không còn gọi res.json() trực tiếp', () => {
  assert.equal(/await\s+res\.json\(\)/.test(body), false);
});

test('launchRustDeskPeer dùng safeReadJson(res)', () => {
  assert.match(body, /safeReadJson\(res\)/);
});

test('launchRustDeskPeer bọc try/catch quanh fetch', () => {
  const tryIdx = body.indexOf('try {');
  const catchIdx = body.indexOf('catch');
  const fetchIdx = body.indexOf("fetch('/api/mesh/remote/rustdesk'");
  assert.ok(tryIdx >= 0, 'thiếu try {');
  assert.ok(catchIdx > tryIdx, 'thiếu catch');
  assert.ok(fetchIdx > tryIdx && fetchIdx < catchIdx, 'fetch phải nằm trong khối try');
});

test('có guard !data và fallback an toàn', () => {
  assert.match(body, /!res\.ok \|\| !data/);
  assert.match(body, /handleControlPermissionError\(res, data \|\| \{\}/);
  assert.match(body, /data\?\.error \|\| 'Không mở được RustDesk'/);
});

test('thân hàm parse được dưới dạng JS hợp lệ', () => {
  assert.doesNotThrow(() => new Function(body));
});
