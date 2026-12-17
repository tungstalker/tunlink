import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no new Function, no eval, no vm, no cwd.
const APP_JS = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');

function readPairingHandler() {
  const src = readFileSync(APP_JS, 'utf8');
  const start = src.indexOf('async function triggerBridgePairing(');
  assert.notEqual(start, -1, 'Khong tim thay triggerBridgePairing trong public/app.js');
  const end = src.indexOf('async function triggerBridgeTest(', start + 1);
  assert.notEqual(end, -1, 'Khong tim thay moc async function triggerBridgeTest( de cat handler');
  const handlerSrc = src.slice(start, end);
  assert.ok(handlerSrc.length > 0, 'Handler triggerBridgePairing rong');
  return handlerSrc;
}

test('triggerBridgePairing bao try/catch va khong con await res.json()', () => {
  const handlerSrc = readPairingHandler();
  assert.ok(handlerSrc.includes('try {'), 'Handler phai co "try {"');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'Handler phai co "} catch (err) {"');
  assert.ok(handlerSrc.includes('err?.message'), 'Handler phai dung err?.message khi bao loi');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Handler khong duoc dung "await res.json()"');
});

test('triggerBridgePairing doc JSON bang safeReadJson va guard data an toan', () => {
  const handlerSrc = readPairingHandler();
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Handler phai dung "await safeReadJson(res)"');
  assert.ok(handlerSrc.includes('data?.chatBridge'), 'Handler phai guard "data?.chatBridge"');
  assert.ok(handlerSrc.includes('res.ok && data'), 'Handler phai kiem tra "res.ok && data" truoc khi bao thanh cong');
  assert.ok(handlerSrc.includes('data?.error'), 'Handler phai dung "data?.error" khi bao loi');
});

test('triggerBridgePairing giu nguyen endpoint va payload cu', () => {
  const handlerSrc = readPairingHandler();
  assert.ok(handlerSrc.includes('/api/chat-bridge/pair'), 'Phan phai goi endpoint /api/chat-bridge/pair');
  assert.ok(handlerSrc.includes("method: 'POST'"), 'Phan phai dung method POST');
  assert.ok(handlerSrc.includes('durationSec: 90'), 'Phan phai giu durationSec: 90');
  assert.ok(handlerSrc.includes('renderChatBridgePanel()'), 'Phan phai cap nhat panel sau khi pair thanh cong');
});
