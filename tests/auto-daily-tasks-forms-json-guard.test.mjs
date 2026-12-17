import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(root, 'public', 'chat.js'), 'utf8');

const START = '// Master auto-run switch';
const END = '// Time range quick presets';

function segment() {
  const s = src.indexOf(START);
  assert.ok(s >= 0, 'Thiếu marker "// Master auto-run switch" trong public/chat.js');
  const e = src.indexOf(END, s + START.length);
  assert.ok(e > s, 'Thiếu marker "// Time range quick presets" sau handler Daily Task');
  return src.slice(s, e);
}

function blocks() {
  const seg = segment();
  const iMaster = seg.indexOf("getElementById('chk-dt-master')");
  const iTick = seg.indexOf("getElementById('btn-dt-tick')");
  assert.ok(iMaster >= 0, 'Không tìm thấy handler chk-dt-master');
  assert.ok(iTick > iMaster, 'Không tìm thấy handler btn-dt-tick sau chk-dt-master');
  return {
    seg,
    master: seg.slice(iMaster, iTick),
    tick: seg.slice(iTick)
  };
}

test('chk-dt-master dùng safeReadJson + try/catch, không còn await res.json()', () => {
  const { master } = blocks();
  assert.match(master, /await safeReadJson\(res\)/, 'chk-dt-master phải dùng await safeReadJson(res)');
  assert.ok(!master.includes('await res.json()'), 'chk-dt-master không được dùng await res.json()');
  assert.match(master, /try\s*\{/, 'chk-dt-master phải có try');
  assert.match(master, /catch\s*\(\s*err\s*\)/, 'chk-dt-master phải có catch (err)');
  assert.match(master, /if\s*\(!res\.ok\s*\|\|\s*!data\)\s*return\s+showToast/, 'chk-dt-master phải guard !res.ok || !data');
  assert.match(master, /data\?\.error/, 'chk-dt-master phải dùng data?.error');
  assert.match(master, /if\s*\(data\.dailyTasks\)\s*\{/, 'chk-dt-master phải giữ nhánh if (data.dailyTasks)');
  assert.match(master, /Không cập nhật được bộ lập lịch/, 'chk-dt-master phải có thông báo lỗi fallback');
});

test('btn-dt-tick dùng safeReadJson + try/catch, không còn await res.json()', () => {
  const { tick } = blocks();
  assert.match(tick, /await safeReadJson\(res\)/, 'btn-dt-tick phải dùng await safeReadJson(res)');
  assert.ok(!tick.includes('await res.json()'), 'btn-dt-tick không được dùng await res.json()');
  assert.match(tick, /try\s*\{/, 'btn-dt-tick phải có try');
  assert.match(tick, /catch\s*\(\s*err\s*\)/, 'btn-dt-tick phải có catch (err)');
  assert.match(tick, /if\s*\(!res\.ok\s*\|\|\s*!data\)\s*return\s+showToast/, 'btn-dt-tick phải guard !res.ok || !data');
  assert.match(tick, /data\?\.error/, 'btn-dt-tick phải dùng data?.error');
  assert.match(tick, /Lỗi kiểm tra/, 'btn-dt-tick phải có thông báo lỗi fallback');
});

test('toàn bộ đoạn Daily Task forms không còn await res.json()', () => {
  const { seg } = blocks();
  assert.ok(!seg.includes('await res.json()'), 'Đoạn handler Daily Task vẫn còn await res.json()');
  assert.ok(src.includes('safeReadJson'), 'public/chat.js phải có hàm safeReadJson');
});
