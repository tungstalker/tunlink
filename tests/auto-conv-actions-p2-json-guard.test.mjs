import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHAT_JS = path.resolve(HERE, '..', 'public', 'chat.js');
const src = readFileSync(CHAT_JS, 'utf8');

function extractFnBody(source, declRe, label) {
  const m = declRe.exec(source);
  assert.ok(m, `Thiếu khai báo hàm ${label} trong public/chat.js`);
  const open = source.indexOf('{', m.index);
  assert.ok(open > -1, `Thiếu dấu mở ngoặc của hàm ${label}`);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(m.index, i + 1);
    }
  }
  throw new Error(`Thiếu dấu đóng ngoặc của hàm ${label}`);
}

const TARGETS = [
  ['copyConversationMarkdown', /window\.copyConversationMarkdown\s*=\s*(?:async\b|function\b)/],
  ['downloadConversationMarkdown', /window\.downloadConversationMarkdown\s*=\s*(?:async\b|function\b)/],
  ['confirmMoveConversation', /window\.confirmMoveConversation\s*=\s*(?:async\b|function\b)/]
];

test('helper safeReadJson vẫn còn trong public/chat.js', () => {
  assert.match(src, /async function safeReadJson\(res\)\s*\{/);
});

for (const [name, declRe] of TARGETS) {
  test(`${name}: dùng safeReadJson + guard !data`, () => {
    const body = extractFnBody(src, declRe, name);
    assert.match(body, /await\s+safeReadJson\(res\)/, `${name}: phải gọi await safeReadJson(res)`);
    assert.doesNotMatch(body, /await\s+res\.json\(\)/, `${name}: không được còn await res.json()`);
    assert.match(body, /if\s*\(\s*!res\.ok\s*\|\|\s*!data\s*\)/, `${name}: thiếu guard !res.ok || !data`);
    assert.match(body, /data\?\.error/, `${name}: phải đọc data?.error an toàn`);
    assert.match(body, /return\s+showToast\(/, `${name}: guard phải return showToast(...)`);
    assert.doesNotMatch(body, /new\s+Function/, `${name}: không dùng cơ chế tạo hàm động`);
  });
}

test('3 hàm vẫn gọi đúng endpoint như trước khi sửa', () => {
  const copy = extractFnBody(src, TARGETS[0][1], 'copyConversationMarkdown');
  assert.match(copy, /\/api\/chat\/conversations\/export\?conversationId=/);
  const dl = extractFnBody(src, TARGETS[1][1], 'downloadConversationMarkdown');
  assert.match(dl, /\/api\/chat\/conversations\/export\?conversationId=/);
  const mv = extractFnBody(src, TARGETS[2][1], 'confirmMoveConversation');
  assert.match(mv, /\/api\/chat\/conversations\/move/);
  assert.match(mv, /method:\s*'POST'/);
});

test('bản thân test không dùng cơ chế tạo hàm động', () => {
  const self = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  assert.doesNotMatch(self, /new\s+Function/);
});
