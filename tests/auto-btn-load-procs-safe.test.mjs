import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const MARKER = "document.getElementById('btn-load-procs').addEventListener('click'";

function getHandler() {
  const start = src.indexOf(MARKER);
  assert.notEqual(start, -1, 'khong tim thay handler btn-load-procs trong public/app.js');
  const end = src.indexOf('\n});', start);
  assert.notEqual(end, -1, 'khong tim thay diem ket thuc handler btn-load-procs');
  return src.slice(start, end + 4);
}

test('btn-load-procs dung safeReadJson thay cho res.json()', () => {
  const h = getHandler();
  assert.equal(h.indexOf('await res.json()'), -1, 'handler van con goi await res.json() de lo');
  assert.ok(h.includes('safeReadJson(res)'), 'handler phai tai su dung safeReadJson(res)');
});

test('btn-load-procs co try/catch va chi con 1 nhanh if (!res.ok)', () => {
  const h = getHandler();
  assert.ok(h.includes('try {'), 'thieu khoi try');
  assert.ok(h.includes('catch (err)'), 'thieu catch (err)');
  const count = h.split('if (!res.ok').length - 1;
  assert.equal(count, 1, 'so nhanh if (!res.ok) phai bang 1 (khong trung lap), hien tai = ' + count);
});

test('btn-load-procs xu ly an toan khi response khong phai JSON hop le', () => {
  const h = getHandler();
  assert.ok(h.includes('if (!res.ok || !data)'), 'phai kiem tra ca !res.ok lan !data');
  assert.ok(h.includes('handleControlPermissionError(res, data || {}'), 'phai truyen object an toan cho handleControlPermissionError');
  assert.ok(h.includes('data?.error'), 'phai dung optional chaining khi doc data.error');
  assert.ok(h.includes('Không tải được tiến trình'), 'thieu thong bao loi mac dinh tieng Viet');
  assert.ok(h.includes('escapeHtml(err?.message'), 'nhánh catch phai escape err.message');
});

test('cac tien ich duoc tai su dung van con ton tai', () => {
  assert.ok(src.includes('safeReadJson'), 'helper safeReadJson bi mat khoi app.js');
  assert.ok(src.includes('window.meshOrLocalFetch = meshOrLocalFetch;'), 'export meshOrLocalFetch bi thay doi ngoai pham vi');
});
