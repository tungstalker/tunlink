import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Static assertions only: đọc source, KHÔNG dùng new Function trên DOM handler.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const chatJsPath = path.resolve(__dirname, '..', 'public', 'chat.js');
const src = readFileSync(chatJsPath, 'utf8');

function extractFnBody(name) {
  const marker = `window.${name}`;
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, `Không tìm thấy ${marker} trong public/chat.js`);
  const from = start + marker.length;
  const candidates = [];
  const nextWin = src.indexOf('\nwindow.', from);
  if (nextWin !== -1) candidates.push(nextWin);
  const nextEnd = src.indexOf('\n};', from);
  if (nextEnd !== -1) candidates.push(nextEnd);
  const end = candidates.length ? Math.min(...candidates) : src.length;
  return src.slice(start, end);
}

const TARGETS = ['createNewConversation', 'renameConversationPrompt', 'deleteConversationItem'];

test('safeReadJson helper tồn tại trong public/chat.js', () => {
  assert.match(src, /safeReadJson\s*[=(]/, 'Thiếu định nghĩa safeReadJson');
});

for (const name of TARGETS) {
  test(`${name} dùng await safeReadJson(res) thay cho await res.json()`, () => {
    const body = extractFnBody(name);
    assert.match(body, /await\s+safeReadJson\(res\)/, `${name} chưa dùng await safeReadJson(res)`);
    assert.equal(
      /await\s+res\.json\(\)/.test(body),
      false,
      `${name} vẫn còn await res.json() (nguy cơ throw khi API trả non-JSON)`
    );
  });

  test(`${name} có guard !res.ok || !data và fallback data?.error`, () => {
    const body = extractFnBody(name);
    assert.match(body, /!res\.ok\s*\|\|\s*!data/, `${name} thiếu guard !res.ok || !data`);
    assert.match(body, /data\?\.error/, `${name} thiếu fallback data?.error`);
  });
}

test('createNewConversation kiểm tra thêm data.conversation trước khi dùng', () => {
  const body = extractFnBody('createNewConversation');
  assert.match(body, /!data\.conversation/, 'createNewConversation thiếu guard !data.conversation');
});

test('renameConversationPrompt giữ fallback thông báo đổi tên', () => {
  const body = extractFnBody('renameConversationPrompt');
  assert.match(body, /Không đổi tên được hội thoại/, 'Thiếu fallback message cho rename');
});

test('deleteConversationItem giữ fallback thông báo xóa', () => {
  const body = extractFnBody('deleteConversationItem');
  assert.match(body, /Không xóa được hội thoại/, 'Thiếu fallback message cho delete');
});
