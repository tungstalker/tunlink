import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(root, 'public', 'chat.js'), 'utf8');

function block(startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  assert.ok(s > -1, `không tìm thấy đoạn bắt đầu: ${startMarker}`);
  const e = src.indexOf(endMarker, s);
  assert.ok(e > -1, `không tìm thấy đoạn kết thúc của: ${startMarker}`);
  return src.slice(s, e + endMarker.length);
}

test('sr-rule-form submit: dùng safeReadJson + try/catch + guard !out', () => {
  const b = block(
    "document.getElementById('sr-rule-form')?.addEventListener('submit'",
    '\n  });'
  );
  assert.match(b, /await safeReadJson\(res\)/, 'phải dùng safeReadJson(res)');
  assert.doesNotMatch(b, /await res\.json\(\)/, 'không được còn res.json() trần');
  assert.match(b, /try\s*\{/);
  assert.match(b, /catch\s*\(err\)/);
  assert.match(b, /!out \|\| !out\.ok/);
  assert.match(b, /out\?\.error/);
});

test('wireMdImport change: dùng safeReadJson + try/catch + guard !out', () => {
  const b = block("inp.addEventListener('change', async () => {", '\n    });');
  assert.match(b, /await safeReadJson\(res\)/, 'phải dùng safeReadJson(res)');
  assert.doesNotMatch(b, /await res\.json\(\)/, 'không được còn res.json() trần');
  assert.match(b, /try\s*\{/);
  assert.match(b, /catch\s*\(err\)/);
  assert.match(b, /!out \|\| !out\.ok/);
  assert.match(b, /out\?\.error/);
});

test('help-badge refresh: thay res.json() bằng safeReadJson + guard !data', () => {
  assert.doesNotMatch(
    src,
    /Number\(\(await res\.json\(\)\)\?\.counts\?\.pending/,
    'không được còn res.json() trần trong help-badge'
  );
  assert.match(
    src,
    /const data = await safeReadJson\(res\);\s*\n\s*if \(!data\) return;\s*\n\s*const n = Number\(data\?\.counts\?\.pending \|\| 0\);/
  );
});

test('safeReadJson vẫn được định nghĩa và export', () => {
  assert.match(src, /function safeReadJson|const safeReadJson/);
  assert.match(src, /window\.__TunLinkChatUi[\s\S]*?safeReadJson/);
});
