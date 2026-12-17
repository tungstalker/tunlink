import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'),
  'utf8'
);

const start = src.indexOf("document.getElementById('btn-regen-pin')?.addEventListener('click'");
const end = src.indexOf("document.getElementById('swarm-lead-select')", start);

 test('tìm thấy handler btn-regen-pin và mốc kết thúc', () => {
  assert.ok(start >= 0, 'Không tìm thấy handler btn-regen-pin trong public/app.js');
  assert.ok(end > start, 'Không tìm thấy mốc "swarm-lead-select" sau handler btn-regen-pin');
});

const handlerSrc = src.slice(start, end);

test('handler btn-regen-pin bọc try/catch', () => {
  assert.match(handlerSrc, /try\s*\{/);
  assert.match(handlerSrc, /catch\s*\(err\)/);
});

test('handler btn-regen-pin dùng safeReadJson thay cho res.json()', () => {
  assert.match(handlerSrc, /await\s+safeReadJson\(res\)/);
  assert.doesNotMatch(handlerSrc, /await\s+res\.json\(\)/);
});

test('handler btn-regen-pin kiểm tra res.ok && data và toast lỗi an toàn', () => {
  assert.match(handlerSrc, /res\.ok\s*&&\s*data/);
  assert.match(handlerSrc, /data\?\.error/);
  assert.match(handlerSrc, /err\?\.message/);
});
