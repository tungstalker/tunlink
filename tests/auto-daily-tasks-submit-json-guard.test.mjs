import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static assertions: đọc source public/chat.js, tách riêng 2 submit block của cụm Daily Tasks.
// KHÔNG dùng `new Function` / không thực thi DOM handler.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const chatJsPath = resolve(repoRoot, 'public', 'chat.js');
const chatJs = readFileSync(chatJsPath, 'utf8');

const SAVE_MARKER = "'/api/chat/daily-tasks/save'";
const EVENT_MARKER = "'/api/chat/daily-tasks/event'";

function extractSubmitBlock(marker) {
  const markerIdx = chatJs.indexOf(marker);
  assert.notEqual(markerIdx, -1, `Không tìm thấy ${marker} trong public/chat.js`);

  const fetchIdx = chatJs.lastIndexOf('const res = await fetch(', markerIdx);
  assert.notEqual(fetchIdx, -1, `Không tìm thấy lời gọi fetch cho ${marker}`);
  assert.ok(fetchIdx < markerIdx, `fetch phải đứng trước marker ${marker}`);

  const chunk = chatJs.slice(fetchIdx, markerIdx + 500);
  const guardMatch = chunk.match(/if\s*\(!res\.ok[^\n]*\n/);
  assert.ok(guardMatch, `Không tìm thấy guard !res.ok cho ${marker}`);
  return chunk.slice(0, guardMatch.index + guardMatch[0].length);
}

test('safeReadJson helper vẫn còn trong public/chat.js', () => {
  assert.match(chatJs, /async function safeReadJson\(res\)/);
});

test('dt-task-form submit dùng safeReadJson + guard !data', () => {
  const block = extractSubmitBlock(SAVE_MARKER);
  assert.match(block, /await safeReadJson\(res\)/, 'phải dùng await safeReadJson(res)');
  assert.doesNotMatch(block, /await res\.json\(\)/, 'không được dùng await res.json()');
  assert.match(block, /!res\.ok \|\| !data/, 'phải có guard !res.ok || !data');
  assert.match(block, /data\?\.error/, 'phải dùng data?.error');
});

test('dt-event-form submit dùng safeReadJson + guard !data', () => {
  const block = extractSubmitBlock(EVENT_MARKER);
  assert.match(block, /await safeReadJson\(res\)/, 'phải dùng await safeReadJson(res)');
  assert.doesNotMatch(block, /await res\.json\(\)/, 'không được dùng await res.json()');
  assert.match(block, /!res\.ok \|\| !data/, 'phải có guard !res.ok || !data');
  assert.match(block, /data\?\.error/, 'phải dùng data?.error');
});

test('2 submit block Daily Tasks được tách riêng, không lẫn nhau', () => {
  const saveBlock = extractSubmitBlock(SAVE_MARKER);
  const eventBlock = extractSubmitBlock(EVENT_MARKER);
  assert.notEqual(saveBlock, eventBlock);
  assert.ok(saveBlock.includes(SAVE_MARKER));
  assert.ok(eventBlock.includes(EVENT_MARKER));
  assert.ok(!saveBlock.includes(EVENT_MARKER));
  assert.ok(!eventBlock.includes(SAVE_MARKER));
});
