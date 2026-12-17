import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START = 'window.inspectGmailInbox = async function';
const END = "let lastEcoFp = '';";

function sliceHandler(src) {
  const start = src.indexOf(START);
  assert.notEqual(start, -1, 'Không tìm thấy window.inspectGmailInbox trong public/app.js');
  const end = src.indexOf(END, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc "let lastEcoFp" sau handler inspectGmailInbox');
  return src.slice(start, end);
}

const handlerSrc = sliceHandler(appSrc);

test('inspectGmailInbox: không còn gọi await res.json() trực tiếp', () => {
  assert.equal(handlerSrc.includes('await res.json()'), false);
});

test('inspectGmailInbox: dùng await safeReadJson(res)', () => {
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Handler phải dùng safeReadJson(res)');
});

test('inspectGmailInbox: được bọc trong try/catch', () => {
  assert.ok(handlerSrc.includes('try {'), 'Handler phải có khối try {');
  assert.ok(handlerSrc.includes('} catch ('), 'Handler phải có khối } catch (');
  assert.match(handlerSrc, /catch\s*\(\s*err\s*\)/);
});

test('inspectGmailInbox: gộp kiểm tra !res.ok || !data', () => {
  assert.ok(handlerSrc.includes('!res.ok || !data'), 'Handler phải kiểm tra !res.ok || !data');
});

test('inspectGmailInbox: dùng data?.error an toàn', () => {
  assert.ok(handlerSrc.includes('data?.error'), 'Handler phải dùng data?.error');
});

test('inspectGmailInbox: catch dùng err?.message an toàn', () => {
  assert.ok(handlerSrc.includes('err?.message'), 'Handler phải dùng err?.message trong catch');
});
