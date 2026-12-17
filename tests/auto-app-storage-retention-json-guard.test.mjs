import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// TEST TĨNH (static-only): KHÔNG import/eval public/app.js, KHÔNG chạy DOM handler,
// KHÔNG dùng eval/Function. Chỉ đọc nguồn và kiểm tra 4 handler
// Storage Cleanup & Retention đã được bọc try/catch + safeReadJson(res) + toast lỗi.

const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');
const lines = src.split('\n');

function countOccurrences(anchor) {
  let n = 0;
  for (const line of lines) if (line.includes(anchor)) n += 1;
  return n;
}

function findFirst(anchor, from = 0) {
  for (let i = from; i < lines.length; i += 1) {
    if (lines[i].includes(anchor)) return i;
  }
  return -1;
}

// Cắt đúng 1 handler: từ dòng anchor tới dòng '});' ở cột 0 (đóng addEventListener).
function extractHandler(anchor) {
  const start = findFirst(anchor);
  assert.ok(start >= 0, `Không tìm thấy handler: ${anchor}`);
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i] === '});') return lines.slice(start, i + 1).join('\n');
  }
  assert.fail(`Không tìm thấy dòng kết thúc '});' cho ${anchor}`);
}

const CASES = [
  {
    anchor: "getElementById('btn-quick-clear-worklog')?.addEventListener",
    label: 'btn-quick-clear-worklog',
    errMsg: 'Không xóa được log công việc'
  },
  {
    anchor: "getElementById('btn-quick-clear-all-memory')?.addEventListener",
    label: 'btn-quick-clear-all-memory',
    errMsg: 'Không dọn được bộ nhớ'
  },
  {
    anchor: "getElementById('btn-retention-run-now')?.addEventListener",
    label: 'btn-retention-run-now',
    errMsg: 'Không dọn được dữ liệu cũ'
  },
  {
    anchor: "getElementById('retention-settings-form')?.addEventListener",
    label: 'retention-settings-form',
    errMsg: 'Không lưu được cài đặt'
  }
];

test('helper safeReadJson(res) vẫn được định nghĩa trong public/app.js', () => {
  assert.match(src, /async function safeReadJson\(res\)/);
});

for (const c of CASES) {
  test(`${c.label}: static guard JSON (safeReadJson + try/catch + toast lỗi)`, () => {
    assert.equal(countOccurrences(c.anchor), 1, `${c.label}: anchor phải xuất hiện đúng 1 lần`);
    const block = extractHandler(c.anchor);

    assert.ok(block.includes('await safeReadJson(res)'), `${c.label}: thiếu await safeReadJson(res)`);
    assert.equal(/await\s+res\.json\(\)/.test(block), false, `${c.label}: vẫn còn gọi await res.json() trần`);
    assert.match(block, /try\s*\{/, `${c.label}: thiếu khối try`);
    assert.match(block, /\}\s*catch\s*\(/, `${c.label}: thiếu catch`);
    assert.ok(block.includes('res.ok && data'), `${c.label}: thiếu guard 'res.ok && data'`);
    assert.ok(block.includes('data?.error'), `${c.label}: thiếu 'data?.error'`);
    assert.ok(block.includes(c.errMsg), `${c.label}: thiếu thông báo lỗi "${c.errMsg}"`);
    assert.ok(block.includes('showToast('), `${c.label}: thiếu showToast`);
    assert.ok(block.includes('slotApiFetch('), `${c.label}: thiếu slotApiFetch`);
  });
}

test('toàn vùng Storage Cleanup & Retention không còn await res.json() trần', () => {
  const start = findFirst("getElementById('btn-quick-clear-worklog')?.addEventListener");
  const end = findFirst("getElementById('media-storage-form')?.addEventListener", start + 1);
  assert.ok(start >= 0 && end > start, 'Xác định vùng handler Storage Cleanup & Retention thất bại');
  const region = lines.slice(start, end).join('\n');
  assert.equal(/await\s+res\.json\(\)/.test(region), false, 'Vẫn còn await res.json() trần trong vùng này');
  const guarded = region.match(/await\s+safeReadJson\(res\)/g) || [];
  assert.equal(guarded.length, 4, `Cần đúng 4 lần dùng safeReadJson(res), thực tế ${guarded.length}`);
});
