import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const appJsPath = join(repoRoot, 'public', 'app.js');
const source = readFileSync(appJsPath, 'utf8');

const START_MARK = 'window.searchMemoryRag = async function';
const END_MARK = 'window.generateSkillSuggestions';

function getSearchMemoryRagSlice() {
  const start = source.indexOf(START_MARK);
  assert.ok(start >= 0, 'Thiếu window.searchMemoryRag trong public/app.js');
  const end = source.indexOf(END_MARK, start + START_MARK.length);
  assert.ok(end > start, 'Thiếu mốc window.generateSkillSuggestions sau searchMemoryRag');
  return source.slice(start, end);
}

test('searchMemoryRag parse JSON an toàn bằng safeReadJson(res)', () => {
  const slice = getSearchMemoryRagSlice();
  assert.ok(slice.includes('safeReadJson(res)'), 'searchMemoryRag phải dùng safeReadJson(res) thay cho res.json()');
  assert.ok(!slice.includes('await res.json()'), 'searchMemoryRag không được gọi res.json() trực tiếp');
});

test('searchMemoryRag bọc try/catch và chặn response lỗi', () => {
  const slice = getSearchMemoryRagSlice();
  assert.match(slice, /try\s*\{/);
  assert.match(slice, /catch\s*\(err\)/);
  assert.match(slice, /!res\.ok \|\| !data/);
  assert.match(slice, /Array\.isArray\(data\.items\)/);
  assert.match(slice, /err\?\.message/);
});

test('searchMemoryRag vẫn render kết quả qua escapeHtml', () => {
  const slice = getSearchMemoryRagSlice();
  assert.match(slice, /escapeHtml\(m\.title\)/);
  assert.match(slice, /escapeHtml\(m\.source\)/);
  assert.match(slice, /Không tìm thấy ký ức phù hợp\./);
});
