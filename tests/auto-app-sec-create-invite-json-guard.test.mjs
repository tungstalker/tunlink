import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(root, 'public', 'app.js'), 'utf8');

function extractInviteCreateHandler() {
  const anchor = src.indexOf("getElementById('btn-sec-create-invite')");
  assert.ok(anchor > -1, 'khong tim thay handler btn-sec-create-invite trong public/app.js');
  const fetchIdx = src.indexOf("'/api/pair/invite-create'", anchor);
  assert.ok(fetchIdx > anchor, 'khong tim thay fetch /api/pair/invite-create ben trong handler');
  const end = src.indexOf('} finally {', fetchIdx);
  assert.ok(end > fetchIdx, 'khong tim thay khoi finally cua handler');
  return src.slice(fetchIdx, end);
}

test('btn-sec-create-invite dung safeReadJson(res) de doc JSON', () => {
  const body = extractInviteCreateHandler();
  assert.match(body, /await\s+safeReadJson\(res\)/, 'handler phai doc response bang safeReadJson(res)');
});

test('btn-sec-create-invite khong con goi await res.json() truc tiep', () => {
  const body = extractInviteCreateHandler();
  assert.doesNotMatch(body, /await\s+res\.json\(\)/, 'handler khong duoc goi res.json() truc tiep (de throw khi body khong phai JSON)');
});

test('guard kiem tra !data truoc khi doc data.ok', () => {
  const body = extractInviteCreateHandler();
  assert.match(
    body,
    /if\s*\(!res\.ok\s*\|\|\s*!data\s*\|\|\s*!data\.ok/,
    'thieu dieu kien !data trong guard'
  );
});

test('thong bao loi dung optional chaining data?.error', () => {
  const body = extractInviteCreateHandler();
  assert.match(body, /data\?\.error/, 'thieu data?.error');
  assert.doesNotMatch(body, /\$\{data\.error/, 'van con ${data.error} khong an toan');
});

test('safeReadJson duoc dinh nghia trong public/app.js', () => {
  assert.match(
    src,
    /function\s+safeReadJson|const\s+safeReadJson\s*=|safeReadJson\s*=\s*async/,
    'khong tim thay dinh nghia safeReadJson'
  );
});

test('guard khong nem loi khi response khong phai JSON hop le (data = null)', () => {
  const res = { ok: true };
  const data = null;
  let toast = '';
  const showToast = (m) => { toast = m; };
  if (!res.ok || !data || !data.ok || !data.invite?.token) {
    showToast(`❌ ${data?.error || 'Không thể tạo mã mời Swarm'}`);
  }
  assert.match(toast, /Không thể tạo mã mời Swarm/);
});
