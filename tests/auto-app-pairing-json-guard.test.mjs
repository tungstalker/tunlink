import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_PATH = path.resolve(__dirname, '..', 'public', 'app.js');
const src = readFileSync(APP_PATH, 'utf8');

const FN_RE = /\nwindow\.([A-Za-z0-9_$]+)\s*=\s*(?:async\s+)?function/;

function extractFn(name) {
  const startRe = new RegExp(`window\\.${name}\\s*=\\s*(?:async\\s+)?function`);
  const m = startRe.exec(src);
  assert.ok(m, `Không tìm thấy hàm window.${name} trong public/app.js`);
  const rest = src.slice(m.index);
  const next = rest.slice(1).search(FN_RE);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

function assertGuarded(name) {
  const body = extractFn(name);
  assert.ok(
    body.includes('await safeReadJson(res)'),
    `${name}: phải dùng await safeReadJson(res) thay cho res.json()`
  );
  assert.ok(
    !/await\s+res\.json\(\)/.test(body),
    `${name}: vẫn còn gọi await res.json() trần`
  );
  assert.ok(/\btry\s*\{/.test(body), `${name}: thiếu khối try`);
  assert.ok(/\}\s*catch\s*\(/.test(body), `${name}: thiếu khối catch`);
  assert.ok(
    body.includes('!res.ok || !data'),
    `${name}: thiếu guard !res.ok || !data`
  );
  assert.ok(
    body.includes('data?.error'),
    `${name}: thiếu fallback an toàn data?.error`
  );
  assert.ok(
    /catch\s*\([^)]*\)\s*\{[\s\S]*?showToast\(/.test(body),
    `${name}: khối catch phải hiển thị toast lỗi`
  );
}

test('safeReadJson được định nghĩa trong public/app.js', () => {
  assert.ok(
    /(?:async\s+)?function\s+safeReadJson\s*\(|safeReadJson\s*=\s*(?:async\s*)?(?:function|\()/.test(src),
    'Thiếu định nghĩa safeReadJson trong public/app.js'
  );
});

test('window.initiatePairing dùng try/catch + safeReadJson', () => {
  assertGuarded('initiatePairing');
});

test('window.editPeerRemote dùng try/catch + safeReadJson', () => {
  assertGuarded('editPeerRemote');
});

test('window.approvePairing dùng try/catch + safeReadJson', () => {
  assertGuarded('approvePairing');
});

test('khối Pairing Actions không còn await res.json() trần', () => {
  const start = src.indexOf('// Pairing Actions');
  assert.ok(start !== -1, 'Không tìm thấy khối "// Pairing Actions"');
  const end = src.indexOf('window.rejectPairing', start);
  const block = src.slice(start, end === -1 ? start + 6000 : end);
  assert.ok(
    !/await\s+res\.json\(\)/.test(block),
    'Vẫn còn await res.json() trần trong khối Pairing Actions'
  );
  const calls = block.match(/await\s+safeReadJson\(res\)/g) || [];
  assert.ok(calls.length >= 3, `Cần ít nhất 3 lời gọi safeReadJson(res), thực tế: ${calls.length}`);
});

test('test không dùng eval/Function constructor', () => {
  const self = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  assert.ok(!/\beval\s*\(/.test(self), 'Test không được dùng eval');
  assert.ok(!/new\s+Function\s*\(/.test(self), 'Test không được dùng Function constructor');
});
