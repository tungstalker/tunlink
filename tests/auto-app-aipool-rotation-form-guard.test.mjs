import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const src = readFileSync(APP_URL, 'utf8');

const START = `document.getElementById('aipool-rotation-form')?.addEventListener('submit', async (e) => {`;
const END = `document.getElementById('btn-ap-reset-cooldown')?.addEventListener('click',`;

function handlerSource() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'Khong tim thay handler submit cua #aipool-rotation-form trong public/app.js');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'Khong tim thay moc ket thuc (btn-ap-reset-cooldown) sau handler xoay vong');
  return src.slice(start, end);
}

test('aipool-rotation-form: fetch duoc boc trong try/catch', () => {
  const code = handlerSource();
  const tryIdx = code.indexOf('try {');
  const fetchIdx = code.indexOf(`fetch('/api/ai-pool/rotation'`);
  const catchIdx = code.indexOf('catch (err)');
  assert.ok(tryIdx >= 0, 'thieu try {');
  assert.ok(fetchIdx > tryIdx, 'fetch phai nam ben trong khoi try');
  assert.ok(catchIdx > fetchIdx, 'thieu catch (err) sau fetch');
});

test('aipool-rotation-form: dung safeReadJson(res) va kiem tra out?.ok !== false', () => {
  const code = handlerSource();
  assert.ok(code.includes('await safeReadJson(res)'), 'thieu safeReadJson(res)');
  assert.ok(code.includes('res.ok && out?.ok !== false'), 'thieu kiem tra res.ok && out?.ok !== false');
});

test('aipool-rotation-form: bao loi khi API tra ve phan hoi loi', () => {
  const code = handlerSource();
  assert.ok(code.includes('Lỗi lưu cấu hình xoay vòng'), 'thieu toast loi luu cau hinh xoay vong');
  assert.ok(code.includes('out?.error || `HTTP ${res.status}`'), 'thieu chi tiet loi tu body/HTTP status');
  assert.ok(code.includes(`'error'`), 'thieu tham so loai toast = error');
});

test('aipool-rotation-form: bao loi khi mat ket noi mang', () => {
  const code = handlerSource();
  assert.ok(code.includes('Lỗi kết nối khi lưu xoay vòng'), 'thieu toast loi ket noi');
  assert.ok(code.includes(`err?.message || 'Network error'`), 'thieu fallback err?.message');
});

test('aipool-rotation-form: giu nguyen hanh vi thanh cong cu', () => {
  const code = handlerSource();
  assert.ok(code.includes('e.preventDefault()'), 'thieu e.preventDefault()');
  assert.ok(code.includes('Đã lưu cấu hình xoay vòng CLI & Tài khoản!'), 'thieu toast thanh cong');
  assert.ok(code.includes('fetchMesh()'), 'thieu goi fetchMesh() sau khi luu');
  const fields = ['strategy', 'cliOrder', 'cooldownMinutes', 'safeAntiBan', 'fallbackToExternalApi', 'autoEscalateLocalToApi', 'preferExternalApiOverLocal', 'rotateWithWebAi'];
  for (const f of fields) assert.ok(code.includes(f), `thieu truong payload: ${f}`);
});
