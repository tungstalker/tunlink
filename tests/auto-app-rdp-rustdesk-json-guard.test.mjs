import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// STATIC ASSERTIONS ONLY — không chạy DOM handler, không eval/Function constructor.
const here = path.dirname(fileURLToPath(import.meta.url));
const appJsPath = path.resolve(here, '..', 'public', 'app.js');
const src = fs.readFileSync(appJsPath, 'utf8');

const HANDLERS = [
  { id: 'local-rdp-form', api: '/api/integrations/rdp-creds', fallback: 'Không lưu được cấu hình RDP' },
  { id: 'rustdesk-form', api: '/api/integrations/rustdesk', fallback: 'Không lưu được cấu hình RustDesk' },
  { id: 'btn-rd-rescan', api: '/api/integrations/rustdesk', fallback: 'Không quét được RustDesk' },
  { id: 'btn-rd-autopass', api: '/api/integrations/rustdesk', fallback: 'Không cấp được mật khẩu RustDesk' }
];

function findHandlerSource(id) {
  const needle = `getElementById('${id}')`;
  let idx = -1;
  let from = 0;
  while (idx === -1) {
    const at = src.indexOf(needle, from);
    if (at === -1) break;
    if (src.slice(at, at + 200).includes('addEventListener')) {
      idx = at;
      break;
    }
    from = at + needle.length;
  }
  assert.notEqual(idx, -1, `Không tìm thấy handler gắn listener cho #${id} trong public/app.js`);
  const end = src.indexOf('\n});', idx);
  assert.notEqual(end, -1, `Không tìm thấy dấu kết thúc handler cho #${id}`);
  return src.slice(idx, end + 4);
}

test('app.js vẫn định nghĩa helper safeReadJson(res)', () => {
  assert.match(src, /async function safeReadJson\s*\(\s*res\s*\)/);
});

for (const h of HANDLERS) {
  test(`handler ${h.id}: safeReadJson + try/catch, không còn res.json() trần`, () => {
    const block = findHandlerSource(h.id);
    assert.ok(block.includes(`slotApiFetch('${h.api}'`), `${h.id}: thiếu lời gọi ${h.api}`);
    assert.ok(block.includes('await safeReadJson(res)'), `${h.id}: chưa dùng await safeReadJson(res)`);
    assert.ok(!/await\s+res\.json\s*\(\s*\)/.test(block), `${h.id}: vẫn còn await res.json() trần`);
    assert.ok(/try\s*\{/.test(block), `${h.id}: thiếu khối try`);
    assert.ok(/catch\s*\(\s*err\s*\)/.test(block), `${h.id}: thiếu catch (err)`);
    assert.ok(block.includes('data?.error'), `${h.id}: thiếu data?.error`);
    assert.ok(block.includes('err?.message'), `${h.id}: thiếu err?.message`);
    assert.ok(block.includes(h.fallback), `${h.id}: thiếu thông báo fallback "${h.fallback}"`);
    assert.ok(block.includes('showToast('), `${h.id}: thiếu showToast`);
  });
}

test('cả 4 handler RDP/RustDesk đều dùng safeReadJson và không còn res.json() trần', () => {
  const joined = HANDLERS.map((h) => findHandlerSource(h.id)).join('\n');
  assert.ok(!/await\s+res\.json\s*\(\s*\)/.test(joined), 'Vùng RDP/RustDesk vẫn còn await res.json() trần');
  const guarded = joined.match(/await safeReadJson\(res\)/g) || [];
  assert.equal(guarded.length, HANDLERS.length, 'Mỗi handler phải dùng đúng một lần await safeReadJson(res)');
  const catches = joined.match(/catch\s*\(\s*err\s*\)/g) || [];
  assert.equal(catches.length, HANDLERS.length, 'Mỗi handler phải có đúng một catch (err)');
});
