/**
 * Regression test — res.json() phải được bảo vệ tại 2 chỗ poll chat:
 *   - init(): fetch('/api/chat/session')
 *   - fetchChatState(): fetch(`/api/chat/state${qs}`)
 *
 * Khi reverse-proxy trả 502 HTML hoặc SPA fallback trả 200 HTML,
 * res.json() reject SyntaxError -> sập luồng khởi tạo & vòng poll chat.
 *
 * Test này CHỈ:
 *   (1) kiểm tra TĨNH nguồn public/chat.js (guard xuất hiện & đứng đúng thứ tự),
 *   (2) MÔ PHỎNG phản hồi HTML bằng object fetch giả thuần JS.
 * KHÔNG trích khối init()/try{} của chat.js để chạy trong Node (thiếu DOM).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHAT_JS = resolve(HERE, '..', 'public', 'chat.js');
const src = readFileSync(CHAT_JS, 'utf8');

function sliceAround(marker, span) {
  const i = src.indexOf(marker);
  assert.ok(i >= 0, `Không tìm thấy "${marker}" trong public/chat.js`);
  return src.slice(i, i + span);
}

test('0) public/chat.js vẫn hợp lệ về cú pháp (biên dịch, không thực thi DOM)', (t) => {
  let err = null;
  try {
    new Script(src, { filename: CHAT_JS });
  } catch (e) {
    err = e;
  }
  if (err && /await is only valid|Cannot use import|Cannot use export|Cannot use await/i.test(err.message)) {
    t.skip(`Cú pháp module/top-level await không kiểm bằng Script(): ${err.message}`);
    return;
  }
  assert.equal(err, null, `chat.js phải là cú pháp hợp lệ: ${err && err.message}`);
});

test('1) /api/chat/session: res.json().catch(() => null) + guard đứng TRƯỚC sess.isLocal / sess.authenticated', () => {
  const block = sliceAround("fetch('/api/chat/session')", 800);

  assert.match(
    block,
    /res\.json\(\)\s*\.catch\(\s*\(\)\s*=>\s*null\s*\)/,
    'Phải dùng res.json().catch(() => null) cho /api/chat/session'
  );
  assert.doesNotMatch(block, /const sess = await res\.json\(\);/, 'Không được gọi res.json() trần ở /api/chat/session');

  const guard = "!res.ok || !sess || typeof sess !== 'object'";
  const guardIdx = block.indexOf(guard);
  assert.ok(guardIdx >= 0, `Thiếu guard: ${guard}`);

  const isLocalIdx = block.indexOf('sess.isLocal');
  const authIdx = block.indexOf('sess.authenticated');
  assert.ok(isLocalIdx >= 0, 'Thiếu tham chiếu sess.isLocal');
  assert.ok(authIdx >= 0, 'Thiếu tham chiếu sess.authenticated');
  assert.ok(guardIdx < isLocalIdx, 'guard phải đứng TRƯỚC sess.isLocal');
  assert.ok(guardIdx < authIdx, 'guard phải đứng TRƯỚC sess.authenticated');
});

test('2) /api/chat/state: res.json().catch(() => null) + guard đứng TRƯỚC chatState = incoming', () => {
  const block = sliceAround('fetch(`/api/chat/state${qs}`', 1600);

  assert.match(
    block,
    /res\.json\(\)\s*\.catch\(\s*\(\)\s*=>\s*null\s*\)/,
    'Phải dùng res.json().catch(() => null) cho /api/chat/state'
  );
  assert.doesNotMatch(block, /const incoming = await res\.json\(\);/, 'Không được gọi res.json() trần ở /api/chat/state');

  const guard = "!incoming || typeof incoming !== 'object'";
  const guardIdx = block.indexOf(guard);
  assert.ok(guardIdx >= 0, `Thiếu guard: ${guard}`);

  const assignIdx = block.indexOf('chatState = incoming');
  assert.ok(assignIdx >= 0, 'Thiếu phép gán chatState = incoming');
  assert.ok(guardIdx < assignIdx, 'guard phải đứng TRƯỚC chatState = incoming');
});

test('3) mô phỏng 502 HTML & 200 HTML: không ném SyntaxError, chatState giữ nguyên', async () => {
  const HTML_502 = '<!doctype html><html><head><title>502 Bad Gateway</title></head><body><h1>502</h1></body></html>';
  const HTML_200 = '<!doctype html><html><body><div id="root">SPA fallback</div></body></html>';

  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);

  // fetch giả: body HTML => json() reject SyntaxError một cách ASYNC (giống fetch thật)
  function htmlRes(status, body) {
    return {
      ok: status >= 200 && status < 300,
      status,
      json() {
        return new Promise((_, reject) => {
          setTimeout(() => {
            reject(new SyntaxError(`Unexpected token '<' in JSON at position 0 (status ${status}, ${body.length} bytes)`));
          }, 0);
        });
      }
    };
  }

  function jsonRes(status, payload) {
    return { ok: status >= 200 && status < 300, status, json: async () => payload };
  }

  // Bản sao trung thực 2 đoạn guard đã vá trong public/chat.js (không cần DOM)
  async function sessionGuard(res, toasts) {
    const sess = await res.json().catch(() => null);
    if (!res.ok || !sess || typeof sess !== 'object') {
      toasts.push(`Lỗi kết nối máy chủ (HTTP ${res.status}).`);
      return { guarded: true, sess: null };
    }
    return { guarded: false, sess };
  }

  async function stateGuard(res, chatState) {
    if (!res.ok) return { guarded: true, chatState };
    const incoming = await res.json().catch(() => null);
    if (!incoming || typeof incoming !== 'object') return { guarded: true, chatState };
    return { guarded: false, chatState: incoming };
  }

  const toasts = [];
  const chatState = { messages: [{ role: 'user', text: 'tin nhắn cũ' }], activeConversationId: 'conv-1' };
  const snapshot = JSON.parse(JSON.stringify(chatState));

  // a) 502 HTML từ /api/chat/session -> guard chặn, hiện toast, không throw
  const r1 = await sessionGuard(htmlRes(502, HTML_502), toasts);
  assert.equal(r1.guarded, true, 'Phản hồi 502 HTML phải bị guard chặn lại');
  assert.equal(r1.sess, null);
  assert.equal(toasts.length, 1, 'Phải có đúng 1 toast báo lỗi');
  assert.match(toasts[0], /HTTP 502/);

  // b) 200 HTML (SPA fallback) từ /api/chat/state -> guard chặn, chatState nguyên vẹn
  const r2 = await stateGuard(htmlRes(200, HTML_200), chatState);
  assert.equal(r2.guarded, true, 'Phản hồi 200 HTML phải bị guard chặn lại');
  assert.equal(r2.chatState, chatState, 'chatState phải giữ nguyên tham chiếu');
  assert.deepEqual(chatState, snapshot, 'chatState không được thay đổi nội dung');

  // c) Happy path vẫn hoạt động (guard không phá luồng bình thường)
  const r3 = await sessionGuard(jsonRes(200, { isLocal: true, authenticated: true, nodeName: 'PC' }), toasts);
  assert.equal(r3.guarded, false);
  assert.equal(r3.sess.authenticated, true);

  const r4 = await stateGuard(jsonRes(200, { messages: [], activeConversationId: 'conv-2' }), chatState);
  assert.equal(r4.guarded, false);
  assert.equal(r4.chatState.messages.length, 0);

  // d) Không SyntaxError / unhandledRejection nào lọt ra ngoài promise chain
  await new Promise((r) => setTimeout(r, 25));
  process.off('unhandledRejection', onUnhandled);
  assert.deepEqual(unhandled.map(String), [], 'Không được có unhandledRejection/SyntaxError lọt ra ngoài');
});
