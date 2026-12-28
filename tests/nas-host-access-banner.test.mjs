import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_PATH = fileURLToPath(new URL('../public/app.js', import.meta.url));
const CSS_PATH = fileURLToPath(new URL('../public/style.css', import.meta.url));
const app = readFileSync(APP_PATH, 'utf8');
const css = readFileSync(CSS_PATH, 'utf8');

test('NAS Host state tracks full-width access prompt fields and reset helper', () => {
  assert.ok(app.includes('accessDenied: false'));
  assert.ok(app.includes('accessTargetNodeId:'));
  assert.ok(app.includes('accessTargetNodeName:'));
  assert.ok(app.includes('accessRequestStatus:'));
  assert.ok(app.includes('accessPin:'));
  assert.ok(app.includes('accessPinBusy: false'));
  assert.ok(app.includes('accessPinError:'));
  assert.ok(app.includes('function resetNasHostAccessPrompt()'));
});

test('loadNasHostState handles 403 CONTROL_PERMISSION_REQUIRED and populates banner state', () => {
  const start = app.indexOf('async function loadNasHostState(');
  const end = app.indexOf('function renderNasHostSection()', start);
  const fn = app.slice(start, end);
  assert.ok(fn.includes("data?.code === 'CONTROL_PERMISSION_REQUIRED'"));
  assert.ok(fn.includes('res.status === 403'));
  assert.ok(fn.includes('accessDenied: true'));
  assert.ok(fn.includes('accessTargetNodeName:'));
  assert.ok(fn.includes('safeReadJson(res)'));
  assert.equal(fn.includes('res.json('), false);
});

test('renderNasHostSection renders full-width warning banner with request button, PIN form, and inline error', () => {
  const start = app.indexOf('function renderNasHostSection()');
  const end = app.indexOf('function resetNasHostForm()', start);
  const fn = app.slice(start, end);
  assert.ok(fn.includes('nas-host-access-banner'));
  assert.ok(fn.includes('grid-column:1 / -1'));
  assert.ok(fn.includes('chưa cấp quyền điều khiển'));
  assert.ok(fn.includes('Xin cấp quyền truy cập'));
  assert.ok(fn.includes('Đang gửi yêu cầu'));
  assert.ok(fn.includes('Đã gửi yêu cầu'));
  assert.ok(fn.includes('id="nas-host-access-pin-form"'));
  assert.ok(fn.includes('onsubmit="submitNasHostAccessPin(event)"'));
  assert.ok(fn.includes('id="nas-host-access-pin"'));
  assert.ok(fn.includes('Xác nhận & Quét ổ'));
  assert.ok(fn.includes('id="nas-host-access-error"'));
  assert.ok(fn.includes("openPairKeypadModal('control-unlock'"));
});

test('submitNasHostAccessPin reuses /api/mesh/control-acl/unlock, handles timeout, preserves node, and auto-rescans', () => {
  const start = app.indexOf('window.submitNasHostAccessPin =');
  const end = app.indexOf('window.prefillNasHostForm =', start);
  const fn = app.slice(start, end);
  assert.ok(fn.includes("fetch('/api/mesh/control-acl/unlock'"));
  assert.ok(fn.includes('safeReadJson(res)'));
  assert.ok(fn.includes('new AbortController()'));
  assert.ok(fn.includes("err?.name === 'AbortError'"));
  assert.ok(fn.includes('const keepNodeId = targetNodeId;'));
  assert.ok(fn.includes('resetNasHostAccessPrompt();'));
  assert.ok(fn.includes('if (sel && keepNodeId) sel.value = keepNodeId;'));
  assert.ok(fn.includes('await loadNasHostState(true);'));
  assert.equal(fn.includes('res.json('), false);
});

test('dropdown change resets old PIN and inline error', () => {
  const start = app.indexOf("document.getElementById('nas-host-target-node')?.addEventListener('change'");
  const end = app.indexOf('});', start);
  const block = app.slice(start, end + 3);
  assert.ok(block.includes('resetNasHostAccessPrompt();'));
  assert.ok(block.includes('loadNasHostState(false);'));
});

test('style.css defines responsive full-width NAS host access banner classes', () => {
  assert.ok(css.includes('.nas-host-access-banner'));
  assert.ok(css.includes('.nas-host-access-actions'));
  assert.ok(css.includes('.nas-host-access-pin-form'));
  assert.ok(css.includes('.nas-host-access-pin-input'));
  assert.ok(css.includes('.nas-host-access-error'));
});
