import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appJsPath, 'utf8');

const START = "document.getElementById('btn-2fa-regen-recovery')?.addEventListener('click'";
const END = "document.getElementById('btn-2fa-disable')";

function sliceHandler(src) {
  const start = src.indexOf(START);
  assert.notEqual(start, -1, 'Khong tim thay handler btn-2fa-regen-recovery trong public/app.js');
  const end = src.indexOf(END, start + START.length);
  assert.notEqual(end, -1, 'Khong tim thay danh dau ket thuc btn-2fa-disable sau handler');
  return src.slice(start, end);
}

const handlerSrc = sliceHandler(appSrc);

test('btn-2fa-regen-recovery dung safeReadJson(res) thay cho await res.json()', () => {
  assert.match(handlerSrc, /await\s+safeReadJson\(\s*res\s*\)/, 'handler phai doc JSON bang safeReadJson(res)');
  assert.doesNotMatch(handlerSrc, /await\s+res\.json\(\)/, 'handler khong duoc goi truc tiep await res.json()');
});

test('btn-2fa-regen-recovery guard data null truoc khi doc data.ok', () => {
  assert.ok(
    handlerSrc.includes('!res.ok || !data || !data.ok'),
    'handler phai guard !res.ok || !data || !data.ok'
  );
  assert.ok(handlerSrc.includes('data?.error'), 'handler phai dung optional chaining data?.error');
  assert.ok(
    handlerSrc.includes('renderTotpRecoveryCodes(data.recoveryCodes || [])'),
    'handler van render recovery codes voi fallback mang rong'
  );
});

test('btn-2fa-regen-recovery catch an toan va finally re-enable nut', () => {
  assert.ok(handlerSrc.includes('err?.message'), 'handler phai dung err?.message trong catch');
  assert.ok(handlerSrc.includes('} finally {'), 'handler phai giu khoi finally');
  assert.ok(handlerSrc.includes('btn.disabled = false;'), 'finally phai re-enable btn');
});
