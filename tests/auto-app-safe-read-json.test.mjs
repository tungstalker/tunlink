/**
 * Regression test — Coach Round 2 (iss-4bec3607)
 *
 * Bug: public/app.js gọi `await res.json()` trần ở syncFocusedSlotSettings và
 * probeLocalTunLinkAgent. Khi server/proxy trả HTTP 200 nhưng body là HTML (trang
 * login gate) hoặc rỗng, res.json() ném SyntaxError -> crash vòng render settings
 * và làm hỏng probe local agent.
 *
 * Fix kỳ vọng: helper hoisted `safeReadJson(res)` được khai báo TRƯỚC slotApiFetch
 * và các call-site dùng nó kèm guard `if (data)`.
 *
 * LƯU Ý: KHÔNG dùng new Function trên DOM handler — chỉ eval helper thuần safeReadJson.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = resolve(HERE, '..', 'public', 'app.js');
const src = readFileSync(APP_JS, 'utf8');

// Gom các dòng lại (bỏ thụt lề) để so sánh ổn định bất kể format.
const flat = (s) => String(s).split('\n').map((l) => l.trim()).filter(Boolean).join(' ');

// Trích nguyên văn một hàm bằng cách đếm cặp dấu ngoặc nhọn.
function extractFn(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, 'Thiếu hàm trong public/app.js: ' + signature);
  const braceStart = source.indexOf('{', start);
  assert.notEqual(braceStart, -1, 'Thiếu dấu { mở cho: ' + signature);
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error('Không tìm thấy dấu } đóng cho: ' + signature);
}

test('static: safeReadJson tồn tại, đúng chữ ký và đứng TRƯỚC slotApiFetch', () => {
  const helperIdx = src.indexOf('async function safeReadJson(res) {');
  const slotIdx = src.indexOf('async function slotApiFetch(apiPath, opts = {}) {');
  assert.notEqual(helperIdx, -1, 'Thiếu helper `async function safeReadJson(res) {`');
  assert.notEqual(slotIdx, -1, 'Thiếu `async function slotApiFetch(apiPath, opts = {}) {`');
  assert.ok(helperIdx < slotIdx, 'safeReadJson phải được khai báo ngay trước slotApiFetch');
  const count = src.split('async function safeReadJson(res) {').length - 1;
  assert.equal(count, 1, 'safeReadJson bị khai báo trùng lặp');
});

test('static: syncFocusedSlotSettings dùng safeReadJson(localRes) + guard if (data)', () => {
  const fn = extractFn(src, 'async function syncFocusedSlotSettings(');
  const body = flat(fn);
  assert.ok(body.includes('const data = await safeReadJson(localRes); if (data) {'),
    'Nhánh local-agent phải dùng `const data = await safeReadJson(localRes);` rồi `if (data) {`');
  assert.ok(!fn.includes('await localRes.json();'),
    'Vẫn còn `await localRes.json()` trần trong syncFocusedSlotSettings');
});

test('static: syncFocusedSlotSettings dùng safeReadJson(res) + guard if (data) cho nhánh proxy', () => {
  const fn = extractFn(src, 'async function syncFocusedSlotSettings(');
  const body = flat(fn);
  assert.ok(body.includes('const data = await safeReadJson(res); if (data) {'),
    'Nhánh proxy `/${slot}/api/node/settings-snapshot` phải dùng safeReadJson(res) + if (data)');
  assert.ok(!fn.includes('await res.json();'),
    'Vẫn còn `await res.json();` trần trong nhánh res.ok của syncFocusedSlotSettings');
});

test('static: probeLocalTunLinkAgent dùng safeReadJson(res)', () => {
  const fn = extractFn(src, 'async function probeLocalTunLinkAgent(');
  const body = flat(fn);
  assert.ok(
    body.includes("if (!res.ok) throw new Error('not ok'); const data = await safeReadJson(res);"),
    'probeLocalTunLinkAgent phải đọc body bằng safeReadJson(res)'
  );
  assert.ok(fn.includes('await safeReadJson(res)'), 'Thiếu lời gọi safeReadJson(res)');
});

// Unit test logic của helper: chỉ eval đúng hàm thuần safeReadJson (không phải DOM handler).
const helperSrc = extractFn(src, 'async function safeReadJson(res) {');
const safeReadJson = new Function('"use strict"; return (' + helperSrc + ');')();

test('unit: safeReadJson trả về object JSON hợp lệ', async () => {
  const payload = { app: 'TunLink', nodeId: 'node-42' };
  assert.deepEqual(await safeReadJson({ json: async () => payload }), payload);
});

test('unit: safeReadJson trả về null khi body là HTML (SyntaxError)', async () => {
  const res = { json: async () => { throw new SyntaxError('Unexpected token < in JSON at position 0'); } };
  assert.equal(await safeReadJson(res), null);
});

test('unit: safeReadJson trả về null khi res.json() reject', async () => {
  const res = { json: () => Promise.reject(new Error('body already read')) };
  assert.equal(await safeReadJson(res), null);
});

test('unit: safeReadJson trả về null khi JSON không phải object', async () => {
  for (const value of ['text', 42, true, null, undefined]) {
    assert.equal(await safeReadJson({ json: async () => value }), null,
      'phải trả null với giá trị: ' + String(value));
  }
});
