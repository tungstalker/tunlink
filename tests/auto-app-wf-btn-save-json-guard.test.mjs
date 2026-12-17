import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no eval / new Function / vm / process.cwd().
const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS_PATH = join(HERE, '..', 'public', 'app.js');
const source = readFileSync(APP_JS_PATH, 'utf8');

const SAVE_BTN = "document.getElementById('wf-btn-save')";
const RESET_BTN = "document.getElementById('wf-btn-reset')";
const SAVE_API = "'/api/workflows/profile/save'";

function wfBtnSaveSlice() {
  const apiIdx = source.indexOf(SAVE_API);
  assert.ok(apiIdx >= 0, 'public/app.js phải còn lời gọi /api/workflows/profile/save');
  const start = source.lastIndexOf(SAVE_BTN, apiIdx);
  assert.ok(start >= 0, 'không tìm thấy handler của wf-btn-save');
  const end = source.indexOf(RESET_BTN, apiIdx);
  assert.ok(end > apiIdx, 'không tìm thấy mốc wf-btn-reset sau handler wf-btn-save');
  return source.slice(start, end);
}

const slice = wfBtnSaveSlice();

test('wf-btn-save parse JSON bằng safeReadJson(res), không dùng await res.json() trần', () => {
  assert.ok(slice.includes('safeReadJson(res)'), 'handler phải dùng safeReadJson(res)');
  assert.ok(!slice.includes('await res.json()'), 'handler không được gọi await res.json() trần');
});

test('wf-btn-save dùng data?.error và báo kèm HTTP status khi !res.ok', () => {
  assert.ok(slice.includes('if (!res.ok)'), 'phải giữ nhánh kiểm tra !res.ok');
  assert.ok(slice.includes('data?.error'), 'phải đọc data?.error bằng optional chaining');
  assert.ok(slice.includes('HTTP ${res.status}'), 'thông báo lỗi phải kèm HTTP ${res.status}');
  assert.ok(slice.includes('Không lưu được Workflow (HTTP ${res.status}).'), 'phải có fallback message khi server không trả JSON/error');
});

test('wf-btn-save có catch guard dùng err?.message + showToast', () => {
  assert.ok(slice.includes('catch (err)'), 'phải có catch (err)');
  assert.ok(slice.includes('err?.message'), 'phải dùng err?.message (optional chaining)');
  assert.ok(slice.includes('showToast('), 'phải báo lỗi qua showToast');
  assert.ok(slice.includes('Lỗi kết nối lưu cấu hình Workflow.'), 'phải có fallback message khi err không có message');
  assert.ok(!slice.includes('showToast(`❌ ${err.message}`)'), 'không được dùng err.message trần trong toast lỗi');
});

test('wf-btn-save vẫn reload overview và fetchMesh sau khi lưu thành công', () => {
  assert.ok(slice.includes('await loadWorkflowOverview(true)'), 'phải gọi loadWorkflowOverview(true)');
  assert.ok(slice.includes('fetchMesh()'), 'phải gọi fetchMesh() sau khi lưu');
  assert.ok(slice.includes('💾 Đã lưu cấu hình Workflow!'), 'phải giữ thông báo toast thành công');
});

test('safeReadJson vẫn được định nghĩa trong public/app.js', () => {
  assert.ok(source.includes('async function safeReadJson(res)'), 'safeReadJson phải tồn tại trong public/app.js');
});
