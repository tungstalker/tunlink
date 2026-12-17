import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'),
  'utf8'
);

const start = src.indexOf('async function runTailscaleAction(action)');
const end = src.indexOf("document.getElementById('btn-ts-up')", start);

test('runTailscaleAction tồn tại và cắt được thân hàm', () => {
  assert.ok(start >= 0, 'không tìm thấy khai báo async function runTailscaleAction(action)');
  assert.ok(end > start, 'không tìm thấy mốc document.getElementById(\'btn-ts-up\') sau hàm');
});

const fnSrc = src.slice(start, end);

test('runTailscaleAction bọc try/catch', () => {
  assert.match(fnSrc, /try\s*\{/);
  assert.match(fnSrc, /catch\s*\(err\)/);
});

test('runTailscaleAction dùng safeReadJson thay cho res.json()', () => {
  assert.ok(fnSrc.includes('await safeReadJson(res)'), 'thiếu await safeReadJson(res)');
  assert.ok(!fnSrc.includes('await res.json()'), 'vẫn còn await res.json() trong runTailscaleAction');
});

test('runTailscaleAction guard !data và dùng optional chaining an toàn', () => {
  assert.ok(fnSrc.includes('!res.ok || !data || data.ok === false'), 'thiếu guard !data');
  assert.ok(fnSrc.includes('data?.error'), 'thiếu data?.error');
  assert.ok(fnSrc.includes('err?.message'), 'thiếu err?.message trong catch');
});

test('safeReadJson vẫn được định nghĩa sẵn trong app.js', () => {
  assert.ok(src.includes('async function safeReadJson(res)'), 'thiếu safeReadJson');
});
