// tests/auto-client-validation-400.test.mjs
// FIX(iss-fa8fc518): lỗi validate tham số đầu vào (VM op, control action, takeover,
// localAiConfig) phải trả HTTP 400 cho client thay vì 500 + báo lỗi giả.
//
// Test khoá 3 điều:
//   1. helper `makeBadRequestError` tạo Error có statusCode=400 + code (mặc định INVALID_PARAM)
//   2. cả 5 chỗ validate tham số trong src/server.mjs đều ném lỗi qua helper (không còn
//      `throw new Error(...)` trần) và có truyền code rõ ràng
//   3. guard 4xx vẫn ánh xạ statusCode -> HTTP status (400), lỗi hệ thống -> 500
//
// Chạy: node --test tests/auto-client-validation-400.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');

function extractHelper(source) {
  const m = source.match(/^function makeBadRequestError\([\s\S]*?^\}/m);
  assert.ok(m, 'src/server.mjs phải có helper top-level `function makeBadRequestError(...)`');
  return m[0];
}

const helperSource = extractHelper(src);
const makeBadRequestError = new Function(helperSource + '\nreturn makeBadRequestError;')();

// Chỉ khoá nội dung message (không kèm dấu nháy) để test không phụ thuộc vào việc
// implementation dùng backtick hay nháy đơn, và cũng không phụ thuộc vào tên code cụ thể.
const SITES = [
  { label: 'VM op không hợp lệ (runVmClusterOperation)', inner: 'Thao tác máy ảo "${cleanOp}" không hợp lệ.' },
  { label: 'control action không hợp lệ', inner: 'Hành động điều khiển không hợp lệ: ${act}' },
  { label: 'thiếu cấu hình Cloudflare Tunnel khi takeover Host', inner: 'Thiếu dữ liệu cấu hình Cloudflare Tunnel để tiếp quản Host.' },
  { label: 'num_ctx ngoài khoảng cho phép (localAiConfig)', inner: 'Giá trị num_ctx phải là 0 (Auto) hoặc từ 1024 đến 1048576 (1M).' },
  { label: 'số tin nhắn nhớ ngữ cảnh ngoài khoảng (localAiConfig)', inner: 'Số tin nhắn nhớ ngữ cảnh phải từ 2 đến 120.' }
];

const QUOTES = ['`', "'", '"'];

function scan(source, prefix, inner) {
  const hits = [];
  for (const q of QUOTES) {
    const needle = prefix + q + inner + q;
    let idx = -1;
    while ((idx = source.indexOf(needle, idx + 1)) !== -1) hits.push({ idx, needle });
  }
  return hits;
}

test('makeBadRequestError trả Error với statusCode=400 và code mặc định INVALID_PARAM', () => {
  const err = makeBadRequestError('Tham số không hợp lệ.');
  assert.ok(err instanceof Error);
  assert.equal(err.message, 'Tham số không hợp lệ.');
  assert.equal(err.statusCode, 400);
  assert.equal(err.code, 'INVALID_PARAM');
  assert.equal(Number(err.statusCode), 400);
  assert.notEqual(Number(err.statusCode), 500);
  assert.match(helperSource, /err\.statusCode\s*=\s*400/, 'helper phải gán statusCode=400');
});

test('makeBadRequestError cho phép override code và có message mặc định', () => {
  const err = makeBadRequestError('sai', 'INVALID_VM_OP');
  assert.equal(err.statusCode, 400);
  assert.equal(err.code, 'INVALID_VM_OP');
  const fallback = makeBadRequestError();
  assert.equal(fallback.statusCode, 400);
  assert.equal(fallback.code, 'INVALID_PARAM');
  assert.ok(typeof fallback.message === 'string' && fallback.message.length > 0);
  const blank = makeBadRequestError('');
  assert.ok(blank.message.length > 0, 'message rỗng phải fallback sang chuỗi mặc định');
});

test('helper là function declaration top-level nên được hoist, dùng được trước dòng định nghĩa', () => {
  assert.match(src, /^function makeBadRequestError\(/m);
  assert.doesNotMatch(src, /(?:const|let|var)\s+makeBadRequestError\s*=/);
  const defIdx = src.indexOf('function makeBadRequestError(');
  assert.ok(defIdx > 0, 'không tìm thấy định nghĩa helper trong src/server.mjs');
  const useIdx = src.slice(0, defIdx).lastIndexOf('makeBadRequestError(');
  assert.ok(useIdx !== -1, 'helper phải được dùng ít nhất một lần trước dòng định nghĩa (dựa vào hoisting)');
});

for (const site of SITES) {
  test(site.label + ': validate tham số ném lỗi 400 qua makeBadRequestError', () => {
    const calls = scan(src, 'makeBadRequestError(', site.inner);
    assert.ok(calls.length > 0, site.label + ': không tìm thấy lời gọi makeBadRequestError(...) cho message này trong src/server.mjs');
    for (const call of calls) {
      const after = src.slice(call.idx + call.needle.length, call.idx + call.needle.length + 120);
      assert.match(after, /^\s*,/, site.label + ': phải truyền code (tham số thứ 2) cho makeBadRequestError');
      const m = after.match(/^\s*,\s*(?:'([^']+)'|"([^"]+)"|`([^`]+)`)/);
      assert.ok(m, site.label + ': code phải là string literal');
      const code = m[1] ?? m[2] ?? m[3];
      assert.match(code, /^[A-Z][A-Z0-9_]*$/, site.label + ': code nên viết hoa CONSTANT_CASE, nhận được: ' + code);
    }
    const raw = scan(src, 'new Error(', site.inner);
    assert.equal(raw.length, 0, site.label + ': vẫn còn `throw new Error(...)` trần cho message này');
  });
}

test('guard 4xx: lỗi validate được trả HTTP 400, lỗi hệ thống vẫn là 500', () => {
  // Mô phỏng nhánh guard statusCode trong catch cuối handleRequestInner.
  const guardStatus = (err) => {
    const status = Number(err && err.statusCode);
    return Number.isInteger(status) && status >= 400 && status < 600 ? status : 500;
  };
  for (const site of SITES) {
    const err = makeBadRequestError(site.inner, 'INVALID_PARAM');
    assert.equal(err.statusCode, 400, site.label);
    assert.equal(guardStatus(err), 400, site.label);
  }
  assert.equal(guardStatus(new Error('boom')), 500);
  assert.equal(guardStatus({ statusCode: '404' }), 404);
  assert.equal(guardStatus({ statusCode: 0 }), 500);
  assert.match(src, /statusCode/, 'server.mjs vẫn phải có guard đọc statusCode');
  assert.match(src, /sendJson\(/, 'server.mjs vẫn phải có sendJson để ghi response');
});
