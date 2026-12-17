import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no dynamic evaluation, no cwd dependence.
const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = join(HERE, '..', 'public', 'app.js');
const SELF = fileURLToPath(import.meta.url);

const START_MARK = 'async function switchActiveSwarm(';
const END_MARK = 'function startRenameSwarm(';

function readSwitchActiveSwarmSlice() {
  const src = readFileSync(APP_JS, 'utf8');
  const start = src.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Khong tim thay `async function switchActiveSwarm(` trong public/app.js');
  const end = src.indexOf(END_MARK, start + START_MARK.length);
  assert.notEqual(end, -1, 'Khong tim thay moc ket thuc `function startRenameSwarm(` trong public/app.js');
  const slice = src.slice(start, end);
  assert.ok(slice.length > 0 && slice.length < 4000, 'Vung ma switchActiveSwarm bat thuong (do dai: ' + slice.length + ')');
  return slice;
}

const slice = readSwitchActiveSwarmSlice();

// public/app.js giu thong bao tieng Viet co dau, nen can chuan hoa bo dau
// (NFD) truoc khi doi chieu. Cac ky vong duoi day van ASCII-safe nhung van
// khop chu that trong nguon (vi du "Khong chuyen duoc Swarm" /
// "Loi ket noi" sau khi bo dau).
function deaccent(value) {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

const flatSlice = deaccent(slice);

function has(needle) {
  return flatSlice.includes(deaccent(needle));
}

test('switchActiveSwarm dung safeReadJson(res) thay cho res.json() tran', () => {
  assert.ok(has('safeReadJson(res)'), 'Thieu goi `safeReadJson(res)`');
  assert.equal(slice.includes('await res.json()'), false, 'Van con `await res.json()` tran trong switchActiveSwarm');
});

test('switchActiveSwarm chan data null truoc khi doc data.ok', () => {
  assert.ok(has('!res.ok || !data || data.ok === false'), 'Thieu guard `!res.ok || !data || data.ok === false`');
  assert.equal(slice.includes('data.error ||'), false, 'Van dung `data.error` khong an toan (thieu optional chaining)');
});

test('switchActiveSwarm hien thi loi an toan kem HTTP status', () => {
  assert.ok(has('data?.error'), 'Thieu `data?.error` trong toast loi');
  assert.ok(has('HTTP ${res.status}'), 'Thieu thong tin `HTTP ${res.status}` trong toast loi');
  assert.ok(has('Không chuyển được Swarm'), 'Thieu thong bao mac dinh khi khong chuyen duoc Swarm');
});

test('switchActiveSwarm bat loi an toan voi err?.message', () => {
  assert.ok(has('err?.message'), 'Thieu `err?.message` trong khoi catch');
  assert.ok(has('Lỗi kết nối'), 'Thieu fallback `Lỗi kết nối`');
  assert.equal(slice.includes('${err.message}'), false, 'Van dung `${err.message}` khong an toan');
});

test('switchActiveSwarm van goi await fetchMesh() sau khi chuyen Swarm', () => {
  assert.ok(has('await fetchMesh()'), 'Thieu `await fetchMesh()` sau khi kich hoat Swarm');
});

test('test khong dung co che danh gia ma dong', () => {
  const self = readFileSync(SELF, 'utf8');
  const banned = [
    'new' + ' ' + 'Function',
    'ev' + 'al(',
    'requi' + "re('vm')",
    'process.' + 'cwd()'
  ];
  for (const token of banned) {
    assert.equal(self.includes(token), false, 'Test khong duoc dung: ' + token);
  }
});
