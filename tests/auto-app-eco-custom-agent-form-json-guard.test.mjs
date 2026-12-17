import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no new Function, no eval, no vm, no cwd.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP_PATH = join(ROOT, 'public', 'app.js');

const START_MARK = "document.getElementById('eco-custom-agent-form')?.addEventListener('submit'";
const END_MARK = 'window.deleteEcoCustomAgent';

function extractHandler(src) {
  const start = src.indexOf(START_MARK);
  assert.ok(start >= 0, 'Khong tim thay handler cua form eco-custom-agent-form trong public/app.js');
  const end = src.indexOf(END_MARK, start);
  assert.ok(end > start, 'Khong tim thay moc ket thuc window.deleteEcoCustomAgent sau handler');
  return src.slice(start, end);
}

test('eco-custom-agent-form submit handler wraps fetch in try/catch', () => {
  const src = readFileSync(APP_PATH, 'utf8');
  const handlerSrc = extractHandler(src);

  assert.ok(handlerSrc.includes('try {'), 'Handler phai mo bloc "try {"');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'Handler phai co "} catch (err) {"');
  assert.ok(handlerSrc.includes('err?.message'), 'Nhanh catch phai dung err?.message');
});

test('eco-custom-agent-form submit handler uses safeReadJson instead of res.json()', () => {
  const src = readFileSync(APP_PATH, 'utf8');
  const handlerSrc = extractHandler(src);

  assert.ok(handlerSrc.includes("'/api/ecosystem/agents'"), 'Handler phai goi endpoint /api/ecosystem/agents');
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Handler phai dung "await safeReadJson(res)"');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Handler khong duoc dung "await res.json()"');
});

test('eco-custom-agent-form submit handler guards data before use', () => {
  const src = readFileSync(APP_PATH, 'utf8');
  const handlerSrc = extractHandler(src);

  assert.ok(handlerSrc.includes('res.ok && data'), 'Handler phai kiem tra "res.ok && data"');
  assert.ok(handlerSrc.includes('data?.error'), 'Nhanh loi phai dung "data?.error"');
  assert.ok(!/showToast\(`❌ \$\{data\.error\}`\)/.test(handlerSrc), 'Khong duoc truy cap data.error khong an toan');
});
