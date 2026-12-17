import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(APP_PATH, 'utf8');

const START = "document.getElementById('cb-tg-form')?.addEventListener('submit'";
const END = "document.getElementById('cb-dc-form')";

function handlerSrc() {
  const i = src.indexOf(START);
  assert.ok(i >= 0, 'khong tim thay cb-tg-form submit handler trong public/app.js');
  const j = src.indexOf(END, i);
  assert.ok(j > i, 'khong tim thay cb-dc-form sau cb-tg-form handler');
  return src.slice(i, j);
}

test('cb-tg-form submit handler bao toan than fetch bang try/catch', () => {
  const h = handlerSrc();
  assert.ok(h.includes('try {'), 'handler phai co "try {"');
  assert.ok(h.includes('} catch (err) {'), 'handler phai co "} catch (err) {"');
  assert.ok(h.includes('err?.message'), 'catch phai dung err?.message an toan');
});

test('cb-tg-form dung safeReadJson thay cho res.json() tho', () => {
  const h = handlerSrc();
  assert.ok(h.includes('await safeReadJson(res)'), 'handler phai goi await safeReadJson(res)');
  assert.ok(!h.includes('await res.json()'), 'handler khong duoc con "await res.json()"');
});

test('cb-tg-form kiem tra res.ok && data va dung data?.error khi that bai', () => {
  const h = handlerSrc();
  assert.ok(h.includes('res.ok && data'), 'handler phai kiem tra "res.ok && data"');
  assert.ok(h.includes('data?.error'), 'handler phai dung "data?.error"');
});
