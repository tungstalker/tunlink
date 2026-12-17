/**
 * Regression test (P1): 5 hàm quản lý hội thoại trong public/chat.js phải dùng
 * safeReadJson(res) + guard `!res.ok || !data` thay cho `await res.json()`.
 * Static assertions trên nguồn — KHÔNG dùng new Function trên DOM handler.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHAT_JS_PATH = resolve(HERE, '..', 'public', 'chat.js');
const src = readFileSync(CHAT_JS_PATH, 'utf8');

const TARGETS = [
  'togglePinConversation',
  'toggleStarConversation',
  'toggleArchiveConversation',
  'commitInlineRenameConversation',
  'autoTitleConversationAction'
];

const EXPECTED_FALLBACK = {
  togglePinConversation: 'Không cập nhật được',
  toggleStarConversation: 'Không cập nhật được',
  toggleArchiveConversation: 'Không cập nhật được',
  commitInlineRenameConversation: 'Không đổi tên được hội thoại',
  autoTitleConversationAction: 'Không tự đặt tiêu đề được'
};

const TOP_LEVEL_START_RE = /^(?:window\.[A-Za-z0-9_$]+\s*=|async\s+function\s+[A-Za-z0-9_$]+\s*\(|function\s+[A-Za-z0-9_$]+\s*\()/gm;

function topLevelStarts() {
  const out = [];
  for (const m of src.matchAll(TOP_LEVEL_START_RE)) out.push(m.index);
  return out;
}

function extractFnSource(name) {
  const starts = topLevelStarts();
  let idx = -1;
  for (let i = 0; i < starts.length; i += 1) {
    const nl = src.indexOf('\n', starts[i]);
    const line = nl === -1 ? src.slice(starts[i]) : src.slice(starts[i], nl);
    if (line.includes(`window.${name}`) || line.includes(`function ${name}(`)) {
      idx = i;
      break;
    }
  }
  assert.ok(idx >= 0, `Không tìm thấy định nghĩa "${name}" trong public/chat.js`);
  const start = starts[idx];
  const end = idx + 1 < starts.length ? starts[idx + 1] : src.length;
  return src.slice(start, end);
}

test('safeReadJson helper vẫn được định nghĩa trong public/chat.js', () => {
  assert.match(src, /async\s+function\s+safeReadJson\s*\(\s*res\s*\)/);
});

for (const name of TARGETS) {
  test(`${name}: dùng safeReadJson(res) + guard !data`, () => {
    const body = extractFnSource(name);
    assert.match(body, /await\s+safeReadJson\s*\(\s*res\s*\)/, `${name}: phải dùng await safeReadJson(res)`);
    assert.doesNotMatch(body, /await\s+res\.json\s*\(\s*\)/, `${name}: không được còn await res.json()`);
    assert.match(body, /!\s*res\.ok\s*\|\|\s*!\s*data\b/, `${name}: thiếu guard "!res.ok || !data"`);
    assert.match(body, /data\?\.error/, `${name}: phải đọc thông báo lỗi bằng data?.error`);
    assert.ok(body.includes(EXPECTED_FALLBACK[name]), `${name}: thiếu thông báo lỗi dự phòng`);
    assert.match(body, /try\s*\{/, `${name}: phải giữ try/catch`);
    assert.match(body, /catch\s*(\(|\{)/, `${name}: phải giữ try/catch`);
  });
}

test('toàn bộ 5 hàm hội thoại mục tiêu không còn await res.json()', () => {
  const joined = TARGETS.map(extractFnSource).join('\n');
  const hits = joined.match(/await\s+res\.json\s*\(\s*\)/g) || [];
  assert.equal(hits.length, 0, `Còn ${hits.length} lần await res.json() trong 5 hàm quản lý hội thoại`);
});
