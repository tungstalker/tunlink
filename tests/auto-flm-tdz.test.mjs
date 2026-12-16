import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_JS = path.join(ROOT, 'public', 'app.js');
const src = readFileSync(APP_JS, 'utf8');
const lines = src.split('\n');

const FLM_STATES = [
  'flmPlaybooks',
  'flmLastStatusData',
  'flmDragActive',
  'flmSuppressClickUntil',
  'flmPollTimer',
  'flmSelectedNodeId',
  'flmUserPickedNode',
  'flmLastSyncedAccountNodeId',
  'flmLocalProbeStarted'
];

function identBoundaryOk(text, prefixLen) {
  const next = text.charAt(prefixLen);
  return next === '' || !/[A-Za-z0-9_$]/.test(next);
}

function declLinesFor(keyword, name) {
  const prefix = keyword + ' ' + name;
  return lines.filter((l) => {
    const t = l.trim();
    return t.startsWith(prefix) && identBoundaryOk(t, prefix.length);
  });
}

function extractFunction(name) {
  const marker = 'function ' + name;
  const start = src.indexOf(marker);
  if (start < 0) return null;
  const end = src.indexOf('\n}', start);
  if (end < 0) return null;
  return src.slice(start, end + 2);
}

test('public/app.js vẫn hợp lệ về cú pháp sau khi sửa', () => {
  assert.doesNotThrow(() => {
    new vm.Script(src, { filename: 'public/app.js' });
  });
});

test('flmSelectedNodeId được khai báo bằng var (không còn TDZ)', () => {
  assert.ok(declLinesFor('var', 'flmSelectedNodeId').length > 0, 'thiếu khai báo var flmSelectedNodeId');
  assert.equal(declLinesFor('let', 'flmSelectedNodeId').length, 0, 'flmSelectedNodeId vẫn khai báo bằng let');
  assert.equal(declLinesFor('const', 'flmSelectedNodeId').length, 0, 'flmSelectedNodeId vẫn khai báo bằng const');
});

test('không còn let/const cho các state FLM dễ gây TDZ', () => {
  for (const name of FLM_STATES) {
    assert.equal(declLinesFor('let', name).length, 0, name + ' vẫn khai báo bằng let');
    assert.equal(declLinesFor('const', name).length, 0, name + ' vẫn khai báo bằng const');
  }
});

test('mọi state FLM được hoisted an toàn (đọc trước khi chạy tới dòng khai báo)', () => {
  const decls = [];
  for (const name of FLM_STATES) {
    const d = declLinesFor('var', name);
    assert.ok(d.length > 0, 'thiếu khai báo var cho ' + name);
    decls.push(...d);
  }
  const harness = [
    'function getFlmDefaultPlaybooks() { return []; }',
    'function readEarly() { return { ' + FLM_STATES.map((n) => n + ': typeof ' + n).join(', ') + ' }; }',
    'globalThis.beforeDecl = readEarly();',
    ...decls,
    'globalThis.afterDecl = readEarly();'
  ].join('\n');
  const ctx = vm.createContext({});
  assert.doesNotThrow(() => {
    vm.runInContext(harness, ctx, { filename: 'flm-tdz-harness.js' });
  }, 'truy cập state FLM trước khi chạy tới khai báo đã gây ReferenceError (TDZ)');
  for (const name of FLM_STATES) {
    assert.equal(ctx.beforeDecl[name], 'undefined', name + ' không hoisted an toàn (vẫn gây TDZ)');
  }
  assert.equal(ctx.afterDecl.flmSelectedNodeId, 'string');
});

test('helper flmGetSelectedNodeId() an toàn khi state chưa được gán', () => {
  const body = extractFunction('flmGetSelectedNodeId');
  assert.ok(body, 'không tìm thấy hàm flmGetSelectedNodeId()');
  const ctx = vm.createContext({});
  vm.runInContext('var flmSelectedNodeId;\n' + body + '\nglobalThis.out = flmGetSelectedNodeId();', ctx, { filename: 'flm-helper.js' });
  assert.equal(ctx.out, '');
});

test('getFreeLlmApiTargetNodeId() đọc state FLM qua helper an toàn', () => {
  const body = extractFunction('getFreeLlmApiTargetNodeId');
  assert.ok(body, 'không tìm thấy hàm getFreeLlmApiTargetNodeId()');
  assert.equal(body.includes('String(flmSelectedNodeId'), false, 'vẫn đọc trực tiếp state dễ gây TDZ');
  assert.ok(body.includes('flmGetSelectedNodeId()'), 'chưa dùng helper flmGetSelectedNodeId()');
});

test('ensureLocalMachineIdentityProbe() không tạo unhandled promise rejection', () => {
  const body = extractFunction('ensureLocalMachineIdentityProbe');
  assert.ok(body, 'không tìm thấy hàm ensureLocalMachineIdentityProbe()');
  assert.ok(body.includes('try {'), 'thiếu try/catch bên trong callback promise');
  assert.ok(body.includes('.catch('), 'thiếu .catch() chặn unhandled rejection');
  assert.equal(body.includes('flmSelectedNodeId ='), false, 'gán trực tiếp state, nên dùng flmSetSelectedNodeId()');
  assert.ok(body.includes('flmSetSelectedNodeId('), 'chưa dùng flmSetSelectedNodeId()');
});
