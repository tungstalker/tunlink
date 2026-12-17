import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'),
  'utf8'
);

const start = src.indexOf('window.assignMachineSlot = async function');
const end = src.indexOf('// Mobile Bottom Nav Switching', start);
const fnSrc = src.slice(start, end);

test('assignMachineSlot: xác định được đoạn hàm trong public/app.js', () => {
  assert.ok(start >= 0, 'không tìm thấy window.assignMachineSlot trong public/app.js');
  assert.ok(end > start, 'không tìm thấy mốc // Mobile Bottom Nav Switching sau hàm assignMachineSlot');
});

test('assignMachineSlot: fetch được bọc trong try/catch', () => {
  assert.match(fnSrc, /try\s*\{/);
  assert.match(fnSrc, /catch\s*\(err\)/);
  const tryIdx = fnSrc.indexOf('try {');
  const fetchIdx = fnSrc.indexOf("fetch('/api/slots/assign'");
  const catchIdx = fnSrc.indexOf('catch (err)');
  assert.ok(fetchIdx > tryIdx, 'fetch phải nằm bên trong khối try');
  assert.ok(catchIdx > fetchIdx, 'catch phải nằm sau fetch');
});

test('assignMachineSlot: dùng safeReadJson(res) thay cho await res.json()', () => {
  assert.ok(fnSrc.includes('await safeReadJson(res)'), 'thiếu await safeReadJson(res)');
  assert.ok(!fnSrc.includes('await res.json()'), 'vẫn còn await res.json() trong assignMachineSlot');
});

test('assignMachineSlot: guard !data và fallback message an toàn', () => {
  assert.ok(fnSrc.includes('!res.ok || !data'), 'thiếu guard !res.ok || !data');
  assert.ok(fnSrc.includes('data?.error'), 'thiếu data?.error');
  assert.ok(fnSrc.includes('err?.message'), 'thiếu err?.message trong catch');
});

test('assignMachineSlot: giữ nguyên hành vi cũ (prompt, validate 1-99, fetchMesh)', () => {
  assert.ok(fnSrc.includes('prompt('));
  assert.ok(fnSrc.includes('Number.isInteger(slot)'));
  assert.ok(fnSrc.includes('slot < 1 || slot > 99'));
  assert.ok(fnSrc.includes("'/api/slots/assign'"));
  assert.ok(fnSrc.includes('lastSecurityFp ='));
  assert.ok(fnSrc.includes('fetchMesh();'));
});
