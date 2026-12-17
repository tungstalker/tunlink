import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_JS = path.resolve(HERE, '..', 'public', 'app.js');
const src = readFileSync(APP_JS, 'utf8');

function sliceBlock(startMarker, endMarker, label) {
  const start = src.indexOf(startMarker);
  assert.notEqual(start, -1, `[${label}] không tìm thấy đoạn bắt đầu: ${startMarker}`);
  const end = src.indexOf(endMarker, start);
  assert.notEqual(end, -1, `[${label}] không tìm thấy đoạn kết thúc: ${endMarker}`);
  return src.slice(start, end + endMarker.length);
}

const CASES = [
  {
    label: 'window.revokeTrustedDevice',
    start: 'window.revokeTrustedDevice = async function',
    end: '\n};',
    fallback: 'Không xóa được thiết bị'
  },
  {
    label: 'window.renameTrustedDevice',
    start: 'window.renameTrustedDevice = async function',
    end: '\n};',
    fallback: 'Không đổi tên được thiết bị'
  },
  {
    label: 'btn-revoke-other-devices',
    start: "document.getElementById('btn-revoke-other-devices')?.addEventListener('click', async () => {",
    end: '\n});',
    fallback: 'Không thu hồi được thiết bị'
  },
  {
    label: 'btn-save-pw-hint-only',
    start: "document.getElementById('btn-save-pw-hint-only')?.addEventListener('click', async () => {",
    end: '\n});',
    fallback: 'Không lưu được gợi ý mật khẩu'
  }
];

test('app.js vẫn còn helper safeReadJson(res)', () => {
  assert.match(src, /async function safeReadJson\(res\)/);
});

for (const c of CASES) {
  test(`${c.label}: dùng safeReadJson + try/catch + guard !res.ok || !data`, () => {
    const code = sliceBlock(c.start, c.end, c.label);

    assert.ok(
      code.includes('await safeReadJson(res)'),
      `${c.label}: thiếu 'await safeReadJson(res)'`
    );
    assert.ok(
      !code.includes('await res.json()'),
      `${c.label}: vẫn còn gọi 'await res.json()' trần`
    );
    assert.ok(/try\s*\{/.test(code), `${c.label}: thiếu khối try`);
    assert.ok(/catch\s*\(/.test(code), `${c.label}: thiếu khối catch(err)`);
    assert.ok(
      code.includes('!res.ok || !data'),
      `${c.label}: thiếu guard '!res.ok || !data'`
    );
    assert.ok(code.includes('data?.error'), `${c.label}: thiếu truy cập an toàn 'data?.error'`);
    assert.ok(
      code.includes(c.fallback),
      `${c.label}: thiếu thông báo fallback "${c.fallback}"`
    );
  });
}

test('test tĩnh này không dùng eval/Function để chạy DOM handler', () => {
  const self = readFileSync(path.resolve(HERE, 'auto-app-security-devices-json-guard.test.mjs'), 'utf8');
  assert.ok(!/\beval\s*\(/.test(self), 'không được dùng eval');
  assert.ok(!/new\s+Function\s*\(/.test(self), 'không được dùng Function constructor');
});
