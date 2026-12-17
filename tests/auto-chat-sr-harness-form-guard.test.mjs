import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const CHAT_JS = new URL('../public/chat.js', import.meta.url);
const src = readFileSync(CHAT_JS, 'utf8');

const START = "document.getElementById('sr-harness-form')?.addEventListener('submit', async (e) => {";
const END = "document.getElementById('btn-sr";
const FETCH_CALL = "await fetch('/api/chat/skills-rules/profile'";

// Cắt đúng toàn thân handler bằng cách đếm cặp ngoặc nhọn,
// bỏ qua chuỗi nháy đơn/kép, template literal (kể cả ${}) và comment.
function extractBalanced(source, startIdx) {
  const openIdx = source.indexOf('{', startIdx);
  if (openIdx < 0) return '';
  const stack = [{ type: 'block' }];
  let mode = 'code';
  for (let i = openIdx; i < source.length; i++) {
    const c = source[i];
    const n = source[i + 1];
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; i++; continue; }
      if (c === '/' && n === '*') { mode = 'block'; i++; continue; }
      if (c === "'" || c === '"' || c === '`') { mode = c; continue; }
      if (c === '{') { stack.push({ type: 'block' }); continue; }
      if (c === '}') {
        const top = stack.pop();
        if (top && top.type === 'tpl') { mode = 'tpl'; continue; }
        if (!stack.length) return source.slice(startIdx, i + 1);
        continue;
      }
      if (c === '$' && n === '{') { stack.push({ type: 'tpl' }); i++; continue; }
      continue;
    }
    if (mode === 'line') { if (c === '\n') mode = 'code'; continue; }
    if (mode === 'block') { if (c === '*' && n === '/') { mode = 'code'; i++; } continue; }
    if (mode === "'" || mode === '"') {
      if (c === '\\') { i++; continue; }
      if (c === mode) mode = 'code';
      continue;
    }
    if (mode === '`') {
      if (c === '\\') { i++; continue; }
      if (c === '`') { mode = 'code'; continue; }
      if (c === '$' && n === '{') { stack.push({ type: 'tpl' }); mode = 'code'; i++; }
    }
  }
  return '';
}

function handlerSlice() {
  const startIdx = src.indexOf(START);
  assert.ok(startIdx >= 0, 'Không tìm thấy sr-harness-form submit handler trong public/chat.js');
  const balanced = extractBalanced(src, startIdx);
  if (balanced.includes(FETCH_CALL)) return balanced;
  const endIdx = src.indexOf(END, startIdx + START.length);
  if (endIdx > startIdx) {
    const byEnd = src.slice(startIdx, endIdx);
    if (byEnd.includes(FETCH_CALL)) return byEnd;
  }
  return src.slice(startIdx, startIdx + 3000);
}

test('handler sr-harness-form submit còn tồn tại và gọi đúng endpoint', () => {
  const slice = handlerSlice();
  assert.ok(slice.includes(FETCH_CALL), 'Thiếu fetch tới /api/chat/skills-rules/profile');
});

test('fetch được bọc trong try/catch', () => {
  const slice = handlerSlice();
  const tryIdx = slice.indexOf('try {');
  const fetchIdx = slice.indexOf(FETCH_CALL);
  const catchIdx = slice.indexOf('} catch (err) {');
  assert.ok(tryIdx >= 0, 'Thiếu khối try {');
  assert.ok(fetchIdx > tryIdx, 'fetch phải nằm bên trong try');
  assert.ok(catchIdx > fetchIdx, 'Thiếu khối } catch (err) { sau fetch');
});

test('dùng safeReadJson(res) thay cho res.json().catch()', () => {
  const slice = handlerSlice();
  assert.ok(slice.includes('const out = await safeReadJson(res);'), 'Thiếu const out = await safeReadJson(res);');
  assert.ok(!slice.includes('res.json().catch'), 'Vẫn còn res.json().catch()');
});

test('guard kết quả dùng optional chaining + fallback HTTP status', () => {
  const slice = handlerSlice();
  assert.ok(slice.includes('if (!res.ok || !out?.ok)'), 'Thiếu điều kiện !res.ok || !out?.ok');
  assert.ok(slice.includes('out?.error'), 'Thiếu out?.error');
  assert.ok(slice.includes('thất bại (HTTP ${res.status})'), 'Thiếu fallback HTTP ${res.status}');
});

test('showToast lỗi API và lỗi mạng đều truyền type error', () => {
  const slice = handlerSlice();
  const apiIdx = slice.indexOf('thất bại (HTTP ${res.status})');
  assert.ok(apiIdx >= 0, 'Thiếu toast lỗi API có fallback HTTP status');
  const apiTail = slice.slice(apiIdx, apiIdx + 160);
  assert.ok(/,\s*'error'\s*\)/.test(apiTail), "Thiếu showToast(..., 'error') cho lỗi API");
  const catchIdx = slice.indexOf('} catch (err) {');
  assert.ok(catchIdx >= 0, 'Thiếu khối catch');
  const catchTail = slice.slice(catchIdx, catchIdx + 400);
  assert.ok(catchTail.includes('Lỗi kết nối khi lưu Harness'), 'Thiếu toast lỗi kết nối trong catch');
  assert.ok(catchTail.includes('err?.message'), 'Thiếu err?.message trong catch');
  assert.ok(/,\s*'error'\s*\)/.test(catchTail), "Thiếu showToast(..., 'error') cho lỗi mạng");
});

test('payload harness không bị thay đổi', () => {
  const slice = handlerSlice();
  const keys = ['workspaceKey: targetKey', 'userNotes:', 'includeMatrixInPrompt:', 'testCommand:', 'buildCommand:', 'lintCommand:', 'verifyChecklist:', 'autoVerify:'];
  for (const key of keys) assert.ok(slice.includes(key), 'Thiếu trường payload: ' + key);
});

test('vẫn gọi fetchSkillsRulesState() sau khi lưu thành công', () => {
  const slice = handlerSlice();
  assert.ok(slice.includes('await fetchSkillsRulesState();'), 'Thiếu fetchSkillsRulesState()');
});

test('safeReadJson được định nghĩa trong public/chat.js', () => {
  assert.ok(/function\s+safeReadJson|safeReadJson\s*=/.test(src), 'Không tìm thấy định nghĩa safeReadJson');
});
