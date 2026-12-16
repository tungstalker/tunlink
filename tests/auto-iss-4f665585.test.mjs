import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONTROL_PATH = path.join(__dirname, '..', 'src', 'control.mjs');

let mod = null;
try {
  mod = await import('../src/control.mjs');
} catch {
  mod = null;
}

test('control.mjs xuất hàm applyLinuxPowerProfile (fallback nhiều backend)', () => {
  assert.ok(mod, 'import src/control.mjs phải thành công');
  assert.equal(typeof mod.applyLinuxPowerProfile, 'function');
});

test('applyLinuxPowerProfile không bao giờ ném lỗi khi thiếu daemon', async () => {
  assert.ok(mod);
  const perf = await mod.applyLinuxPowerProfile('performance');
  assert.equal(typeof perf, 'object');
  assert.equal(typeof perf.ok, 'boolean');
  assert.equal(perf.profile, 'performance');
  assert.ok(perf.message && perf.message.length > 0);

  const bal = await mod.applyLinuxPowerProfile('balanced');
  assert.equal(bal.profile, 'balanced');
  assert.ok(bal.message && bal.message.length > 0);
});

test('nhánh throw mặc định phải có fallback power plan cho Linux ngay trước đó', () => {
  const src = fs.readFileSync(CONTROL_PATH, 'utf8');
  const throwIdx = src.indexOf('chưa hỗ trợ thao tác "${act}"');
  assert.ok(throwIdx > 0, 'vẫn còn dòng throw mặc định cho nền tảng khác');
  const before = src.slice(Math.max(0, throwIdx - 1500), throwIdx);
  assert.match(before, /applyLinuxPowerProfile/);
  assert.match(before, /power_plan_performance/);
});

test('trên Linux, power_plan_performance không còn gây lỗi 500', async (t) => {
  if (process.platform !== 'linux') {
    t.skip('chỉ chạy trên Linux');
    return;
  }
  assert.ok(mod);
  let out = null;
  let err = null;
  try {
    out = await mod.executeMachineSettingAction('power_plan_performance');
  } catch (e) {
    err = e;
  }
  assert.equal(err, null, `không được ném lỗi: ${err && err.message}`);
  assert.ok(out && typeof out === 'object');
  assert.doesNotMatch(String(out.message || ''), /chưa hỗ trợ thao tác/);
});
