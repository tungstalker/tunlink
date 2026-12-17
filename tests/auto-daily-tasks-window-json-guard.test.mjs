import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHAT_JS = resolve(HERE, '..', 'public', 'chat.js');
const src = readFileSync(CHAT_JS, 'utf8');

const HANDLERS = [
  { name: 'window.toggleTaskMachineTick', endpoint: '/api/chat/daily-tasks/machines' },
  { name: 'window.toggleDailyTaskItem', endpoint: '/api/chat/daily-tasks/toggle' },
  { name: 'window.runDailyTaskNow', endpoint: '/api/chat/daily-tasks/run' },
  { name: 'window.deleteDailyTaskItem', endpoint: '/api/chat/daily-tasks/delete' }
];

// Chỉ nhận khai báo ở đầu dòng (cột 0) nên không dính các lời gọi nhúng trong thân hàm.
const BOUNDARY_RE = /^(?:window\.[A-Za-z0-9_$]+\s*=|async\s+function\s|function\s)[^\n]*/gm;

function locateHandler(name) {
  const declRe = new RegExp('^' + name.replace('.', '\\.') + '\\s*=\\s*(?:async\\s+)?function', 'm');
  const m = declRe.exec(src);
  assert.ok(m, `Thiếu khai báo ${name} trong public/chat.js`);
  const start = m.index;
  let end = src.length;
  BOUNDARY_RE.lastIndex = 0;
  let bm;
  while ((bm = BOUNDARY_RE.exec(src)) !== null) {
    if (bm.index > start) { end = bm.index; break; }
  }
  return { start, end };
}

function extractHandler(name) {
  const { start, end } = locateHandler(name);
  const body = src.slice(start, end);
  assert.ok(body.length > 80 && body.length < 4000, `Vùng tách của ${name} bất thường (${body.length} ký tự)`);
  return body;
}

test('safeReadJson helper vẫn tồn tại và được export', () => {
  assert.match(src, /async function safeReadJson\(res\)\s*\{/);
  assert.match(src, /window\.__TunLinkChatUi\s*=\s*\{[\s\S]*?safeReadJson/);
});

for (const h of HANDLERS) {
  test(`${h.name} dùng safeReadJson + guard !data`, () => {
    const body = extractHandler(h.name);
    assert.ok(body.includes(`fetch('${h.endpoint}'`), `${h.name} không còn gọi ${h.endpoint}`);
    assert.ok(body.includes('await safeReadJson(res)'), `${h.name} chưa gọi await safeReadJson(res)`);
    assert.ok(!/await\s+res\.json\(\)/.test(body), `${h.name} vẫn còn await res.json() trần`);
    assert.ok(body.includes('!res.ok || !data'), `${h.name} thiếu guard !res.ok || !data`);
    assert.ok(body.includes('data?.error'), `${h.name} thiếu data?.error`);
  });
}

test('runDailyTaskNow giữ thêm guard data.ok === false', () => {
  const body = extractHandler('window.runDailyTaskNow');
  assert.ok(body.includes('data.ok === false'), 'runDailyTaskNow mất guard data.ok === false');
});

test('deleteDailyTaskItem có thông báo lỗi mặc định', () => {
  const body = extractHandler('window.deleteDailyTaskItem');
  assert.ok(body.includes('Không xóa được Daily Task'), 'deleteDailyTaskItem thiếu fallback message');
});

test('vùng 4 handler liền kề không còn res.json() trần và có đúng 4 guard', () => {
  const spans = HANDLERS.map((h) => locateHandler(h.name));
  const start = Math.min(...spans.map((s) => s.start));
  const end = Math.max(...spans.map((s) => s.end));
  const region = src.slice(start, end);
  assert.ok(region.includes('window.toggleTaskMachineTick'), 'Vùng tách thiếu toggleTaskMachineTick');
  assert.ok(region.includes('window.deleteDailyTaskItem'), 'Vùng tách thiếu deleteDailyTaskItem');
  assert.ok(!/await\s+res\.json\(\)/.test(region), 'Vùng Daily Tasks vẫn còn await res.json() trần');
  const guarded = (region.match(/await\s+safeReadJson\(res\)/g) || []).length;
  assert.equal(guarded, 4, 'Cần đúng 4 lời gọi safeReadJson trong vùng 4 handler');
});
