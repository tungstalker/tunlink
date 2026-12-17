import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'),
  'utf8'
);

const start = src.indexOf("document.getElementById('rdp-connect-form').addEventListener('submit'");
const end = src.indexOf('window.launchRustDeskPeer = async function', start);

test('handler rdp-connect-form ton tai trong public/app.js', () => {
  assert.ok(start >= 0, 'Khong tim thay handler rdp-connect-form trong public/app.js');
  assert.ok(end > start, 'Khong xac dinh duoc vung handler (thieu window.launchRustDeskPeer)');
});

const handlerSrc = src.slice(start, end);

test('rdp-connect-form tai su dung safeReadJson thay cho res.json()', () => {
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Thieu await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Van con await res.json() trong handler');
});

test('rdp-connect-form guard !res.ok || !data va fallback an toan', () => {
  assert.ok(handlerSrc.includes('!res.ok || !data'), 'Thieu guard !res.ok || !data');
  assert.ok(
    handlerSrc.includes('handleControlPermissionError(res, data || {}'),
    'Thieu handleControlPermissionError(res, data || {}'
  );
  assert.ok(handlerSrc.includes('data?.error'), 'Thieu optional chaining data?.error');
});

test('rdp-connect-form co try/catch(err)/finally day du', () => {
  assert.ok(handlerSrc.includes('try {'), 'Thieu khoi try {');
  assert.ok(handlerSrc.includes('catch (err)'), 'Thieu khoi catch (err)');
  assert.ok(handlerSrc.includes('finally {'), 'Thieu khoi finally {');
  assert.ok(handlerSrc.includes('err?.message'), 'Thieu err?.message trong catch');
});

test('catch dat truoc finally va finally van reset btn.disabled', () => {
  const catchIdx = handlerSrc.indexOf('catch (err)');
  const finallyIdx = handlerSrc.indexOf('finally {');
  assert.ok(catchIdx >= 0 && finallyIdx > catchIdx, 'catch (err) phai dat truoc finally {');
  assert.ok(
    /finally\s*\{[\s\S]*btn\.disabled\s*=\s*false;[\s\S]*\}/.test(handlerSrc),
    'finally phai reset btn.disabled = false'
  );
});
