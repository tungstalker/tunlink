import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no new Function, no eval, no vm, no cwd.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appJsPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appJsPath, 'utf8');

const START_MARK = 'window.configureEcoBuiltin = async function';
const END_MARK = 'window.copyEcoBridgeSnippet';

function extractHandlerSrc() {
  const start = appSrc.indexOf(START_MARK);
  assert.ok(start >= 0, 'Khong tim thay window.configureEcoBuiltin trong public/app.js');
  const end = appSrc.indexOf(END_MARK, start);
  assert.ok(end > start, 'Khong tim thay moc ket thuc window.copyEcoBridgeSnippet');
  return appSrc.slice(start, end);
}

test('configureEcoBuiltin van goi dung endpoint /api/ecosystem/builtin', () => {
  const handlerSrc = extractHandlerSrc();
  assert.ok(handlerSrc.includes("'/api/ecosystem/builtin'"), 'Phai toi endpoint /api/ecosystem/builtin');
  assert.ok(handlerSrc.includes("method: 'POST'"), 'Phai dung phuong thuc POST');
});

test('configureEcoBuiltin doc JSON bang safeReadJson thay cho res.json()', () => {
  const handlerSrc = extractHandlerSrc();
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Phai dung await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Khong duoc dung await res.json() trong handler nay');
});

test('configureEcoBuiltin kiem tra res.ok && data truoc khi dung data', () => {
  const handlerSrc = extractHandlerSrc();
  assert.ok(handlerSrc.includes('res.ok && data'), 'Phai kiem tra res.ok && data');
  assert.ok(handlerSrc.includes('data?.error'), 'Phai dung optional chaining data?.error');
});

test('configureEcoBuiltin boc try/catch va bao hiem err?.message', () => {
  const handlerSrc = extractHandlerSrc();
  assert.match(handlerSrc, /try\s*\{/);
  assert.match(handlerSrc, /\}\s*catch\s*\(err\)\s*\{/);
  assert.match(handlerSrc, /err\?\.message/);
});
