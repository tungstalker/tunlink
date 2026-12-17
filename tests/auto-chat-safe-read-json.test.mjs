import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const chatPath = path.resolve(__dirname, '..', 'public', 'chat.js');
const src = readFileSync(chatPath, 'utf8');

function extractFn(marker) {
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, 'Thiếu đoạn mã: ' + marker);
  const end = src.indexOf('\n};', start);
  assert.notEqual(end, -1, 'Không tìm thấy dấu kết thúc hàm cho: ' + marker);
  return src.slice(start, end + 3);
}

function helperSource() {
  const m = src.match(/async function safeReadJson\(res\)\s*\{[\s\S]*?\n\}/);
  assert.ok(m, 'Thiếu helper safeReadJson(res) trong public/chat.js');
  return m[0];
}

// Vùng mã bao quanh lời gọi /api/chat/review-file (bên trong openCodeReviewPanel).
// Vòng trước assertion quét TOÀN FILE nên bị nhiễu bởi các `await res.json()` trần
// thuộc những tính năng khác (ngoài phạm vi hardening vòng này), dù openCodeReviewPanel
// đã dùng safeReadJson. Thu hẹp về đúng vùng code review để kiểm chứng đúng ý định.
// Cửa sổ idx-600..idx+1300 phủ trọn khối try/catch (2558-2591) nhưng KHÔNG chạm tới
// helper safeReadJson (2635) vốn chứa `await res.json()` bên trong try của chính nó.
function reviewFileRegion() {
  const idx = src.indexOf("'/api/chat/review-file'");
  assert.notEqual(idx, -1, 'Không tìm thấy fetch /api/chat/review-file');
  return src.slice(Math.max(0, idx - 600), idx + 1300);
}

test('safeReadJson được khai báo dạng hoisted function trước window.fillPrompt', () => {
  helperSource();
  assert.ok(
    src.indexOf('async function safeReadJson') < src.indexOf('window.fillPrompt = function (txt) {'),
    'safeReadJson phải được khai báo trước window.fillPrompt'
  );
});

test('safeReadJson trả null khi body không phải JSON hoặc không phải object', async () => {
  const safeReadJson = new Function(helperSource() + '\nreturn safeReadJson;')();
  const htmlRes = { ok: false, json: async () => { throw new SyntaxError('Unexpected token <'); } };
  assert.equal(await safeReadJson(htmlRes), null);
  assert.equal(await safeReadJson({ ok: true, json: async () => 'ok' }), null);
  assert.equal(await safeReadJson({ ok: true, json: async () => null }), null);
  assert.deepEqual(
    await safeReadJson({ ok: true, json: async () => ({ ok: true, error: 'boom' }) }),
    { ok: true, error: 'boom' }
  );
});

test('openCodeReviewPanel dùng safeReadJson và guard !out', () => {
  const region = reviewFileRegion();
  assert.ok(region.includes('const out = await safeReadJson(res);'), 'review-file vẫn gọi res.json() trần');
  assert.ok(region.includes('if (!res.ok || !out || out.ok === false) {'), 'Thiếu guard !out');
  assert.ok(!/await res\.json\(\)/.test(region), 'Còn res.json() trần trong openCodeReviewPanel');
});

test('switchModelOn an toàn khi API trả HTML/502', () => {
  const fn = extractFn('window.switchModelOn = async function');
  assert.ok(fn.includes('await safeReadJson(res)'), 'switchModelOn chưa dùng safeReadJson');
  assert.ok(!/await res\.json\(\)/.test(fn), 'switchModelOn còn res.json() trần');
  assert.ok(fn.includes('data?.error'), 'switchModelOn thiếu optional chaining data?.error');
  assert.ok(/try\s*\{/.test(fn) && /catch\s*\(/.test(fn), 'switchModelOn thiếu try/catch');
});

test('startOllamaOn an toàn khi API trả HTML/502', () => {
  const fn = extractFn('window.startOllamaOn = async function');
  assert.ok(fn.includes('await safeReadJson(res)'), 'startOllamaOn chưa dùng safeReadJson');
  assert.ok(!/await res\.json\(\)/.test(fn), 'startOllamaOn còn res.json() trần');
  assert.ok(fn.includes('data?.error'), 'startOllamaOn thiếu optional chaining data?.error');
  assert.ok(/try\s*\{/.test(fn) && /catch\s*\(/.test(fn), 'startOllamaOn thiếu try/catch');
});

test('saveContextSettings bọc try/catch quanh fetch /api/chat/context', () => {
  const idx = src.indexOf("fetch('/api/chat/context'");
  assert.notEqual(idx, -1, 'Không tìm thấy fetch /api/chat/context');
  const before = src.slice(Math.max(0, idx - 400), idx);
  assert.ok(/try\s*\{/.test(before), 'fetch /api/chat/context chưa được bọc trong try/catch');
});
