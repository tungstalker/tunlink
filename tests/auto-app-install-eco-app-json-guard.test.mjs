import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY — no eval / new Function / vm / cwd.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP_JS = join(ROOT, 'public', 'app.js');

function readAppJs() {
  return readFileSync(APP_JS, 'utf8');
}

function sliceInstallEcoApp(src) {
  const marker = 'window.installEcoApp = async function';
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, 'Không tìm thấy window.installEcoApp trong public/app.js');
  let end = src.indexOf('window.configureEcoBuiltin', start);
  if (end === -1) end = src.length;
  return src.slice(start, end);
}

test('installEcoApp có khối try { bao quanh fetch', () => {
  const handlerSrc = sliceInstallEcoApp(readAppJs());
  assert.ok(handlerSrc.includes('try {'), 'handlerSrc phải chứa "try {"');
  assert.match(handlerSrc, /try\s*\{/);
});

test('installEcoApp dùng await safeReadJson(res) thay cho await res.json()', () => {
  const handlerSrc = sliceInstallEcoApp(readAppJs());
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'handlerSrc phải gọi await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'handlerSrc không được dùng await res.json()');
});

test('installEcoApp kiểm tra res.ok && data?.ok và dùng data?.error', () => {
  const handlerSrc = sliceInstallEcoApp(readAppJs());
  assert.ok(handlerSrc.includes('res.ok && data?.ok'), 'handlerSrc phải kiểm tra "res.ok && data?.ok"');
  assert.ok(handlerSrc.includes('data?.error'), 'handlerSrc phải dùng "data?.error"');
});

test('installEcoApp có } catch (err) { và dùng err?.message', () => {
  const handlerSrc = sliceInstallEcoApp(readAppJs());
  assert.ok(handlerSrc.includes('} catch (err) {'), 'handlerSrc phải có "} catch (err) {"');
  assert.ok(handlerSrc.includes('err?.message'), 'handlerSrc phải dùng "err?.message"');
});

test('helper safeReadJson vẫn còn được định nghĩa trong public/app.js', () => {
  const src = readAppJs();
  assert.match(src, /async function safeReadJson\s*\(res\)/);
});
