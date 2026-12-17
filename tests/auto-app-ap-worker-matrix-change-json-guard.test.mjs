import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appPath = path.join(__dirname, '..', 'public', 'app.js');

const CHANGE_MARK = "document.getElementById('ap-worker-matrix')?.addEventListener('change'";
const CLICK_MARK = "document.getElementById('ap-worker-matrix')?.addEventListener('click'";

function readAppSource() {
  assert.ok(fs.existsSync(appPath), `Thiếu file public/app.js tại ${appPath}`);
  return fs.readFileSync(appPath, 'utf8');
}

function sliceHandler() {
  const src = readAppSource();
  const start = src.indexOf(CHANGE_MARK);
  assert.notEqual(start, -1, "Không tìm thấy change handler của #ap-worker-matrix trong public/app.js");
  const end = src.indexOf(CLICK_MARK, start + CHANGE_MARK.length);
  assert.notEqual(end, -1, "Không tìm thấy click handler của #ap-worker-matrix sau change handler");
  const handlerSrc = src.slice(start, end);
  assert.ok(handlerSrc.includes('/api/ai-pool/worker-assignments'), 'Handler không gọi endpoint /api/ai-pool/worker-assignments');
  return handlerSrc;
}

test('ap-worker-matrix change handler dùng await safeReadJson(res)', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /await\s+safeReadJson\(\s*res\s*\)/, 'Phải parse response bằng safeReadJson(res)');
});

test('ap-worker-matrix change handler không còn await res.json()', () => {
  const handlerSrc = sliceHandler();
  assert.equal(
    /await\s+res\.json\(\s*\)/.test(handlerSrc),
    false,
    'Không được dùng await res.json() vì sẽ throw khi body rỗng/không phải JSON'
  );
});

test('ap-worker-matrix change handler kiểm tra !res.ok || !data', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /if\s*\(\s*!res\.ok\s*\|\|\s*!data\s*\)/, 'Phải chặn cả khi data null/undefined');
});

test('ap-worker-matrix change handler dùng data?.error và err?.message an toàn', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /data\?\.error/, 'Phải dùng optional chaining cho data?.error');
  assert.match(handlerSrc, /err\?\.message/, 'Phải dùng optional chaining cho err?.message');
});
