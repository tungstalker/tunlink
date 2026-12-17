import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const CHAT_JS_URL = new URL('../public/chat.js', import.meta.url);
const src = readFileSync(CHAT_JS_URL, 'utf8');

const START = "document.getElementById('btn-clear-chat')?.addEventListener('click', async () => {";
const END = 'async function handleLeadOrModelSelectChange(';

function handlerBlock() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'btn-clear-chat click handler not found in public/chat.js');
  const endIdx = src.indexOf(END, start);
  const end = endIdx > start ? endIdx : start + 2400;
  return src.slice(start, end);
}

test('btn-clear-chat handler wraps fetch in try/catch', () => {
  const block = handlerBlock();
  assert.ok(block.includes('try {'), 'expected try { guard');
  assert.ok(block.includes('catch (err)'), 'expected catch (err) guard');
});

test('btn-clear-chat handler validates response with safeReadJson', () => {
  const block = handlerBlock();
  assert.ok(block.includes('safeReadJson(res)'), 'expected safeReadJson(res)');
  assert.ok(block.includes('res.ok'), 'expected res.ok check');
  assert.ok(block.includes('out?.ok !== false'), 'expected out?.ok !== false check');
});

test('btn-clear-chat handler surfaces error details', () => {
  const block = handlerBlock();
  assert.ok(block.includes('out?.error'), 'expected out?.error in error toast');
  assert.ok(block.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback');
  assert.ok(block.includes('err?.message'), 'expected err?.message in catch branch');
});

test('btn-clear-chat handler still resets fingerprints and refetches', () => {
  const block = handlerBlock();
  assert.ok(block.includes("lastMsgFingerprint = '';"), 'expected lastMsgFingerprint reset');
  assert.ok(block.includes("lastUpdatesFingerprint = '';"), 'expected lastUpdatesFingerprint reset');
  assert.ok(block.includes("lastWorkspaceTreeFingerprint = '';"), 'expected lastWorkspaceTreeFingerprint reset');
  assert.ok(block.includes('fetchChatState();'), 'expected fetchChatState() call');
});
