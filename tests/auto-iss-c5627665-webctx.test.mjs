import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SERVER = path.join(ROOT, 'src', 'server.mjs');

function readServer() {
  return fs.readFileSync(SERVER, 'utf8');
}

function handleRequestBody(src) {
  const start = src.indexOf('async function handleRequest(req, res) {');
  assert.notEqual(start, -1, 'không tìm thấy hàm handleRequest trong src/server.mjs');
  const end = src.indexOf('const server = http.createServer(handleRequest);', start);
  assert.notEqual(end, -1, 'không tìm thấy điểm kết thúc handleRequest');
  return src.slice(start, end);
}

test('src/server.mjs vẫn hợp lệ về cú pháp sau khi sửa webCtx', () => {
  // `node --check` sẽ bắt mọi lỗi khai báo trùng lặp / sai cú pháp do thay đổi phạm vi biến.
  execFileSync(process.execPath, ['--check', SERVER], { stdio: 'pipe' });
  assert.ok(fs.existsSync(SERVER));
});

test('webCtx được khai báo bằng let ở phạm vi handleRequest (fix iss-c5627665)', () => {
  const body = handleRequestBody(readServer());
  assert.match(
    body,
    /\n\s*let webCtx = \{[^}]*ok: true[^}]*controlDenied: false[^}]*\}/,
    'thiếu khai báo mặc định an toàn cho webCtx ở cấp hàm handleRequest'
  );
  assert.doesNotMatch(
    body,
    /\bconst webCtx\b/,
    'vẫn còn `const webCtx` bên trong khối auth -> gây ReferenceError ở các nhánh route khác'
  );
});

test('khối auth gán (không khai báo mới) cho webCtx', () => {
  const body = handleRequestBody(readServer());
  assert.match(
    body,
    /\n\s*webCtx = isLocalCompanionRoute\s*\?/, 
    'khối auth phải gán lại biến webCtx cấp hàm'
  );
});

test('mô phỏng: tham chiếu webCtx ngoài khối auth không còn ném ReferenceError', () => {
  // Tái hiện đúng cấu trúc trước/sau khi sửa bằng một module nhỏ tương đương.
  const isLocalRequest = () => false;
  const getWebAuthContext = () => ({ ok: true, isLocal: false, authMethod: 'pw', controlDenied: false });

  const fixed = `
    let webCtx = { ok: true, isLocal: false, authMethod: 'unresolved', controlDenied: false };
    try { webCtx.isLocal = isLocalRequest(req); } catch {}
    function handleRequest(req, pathname) {
      if (pathname === '/api/authed') {
        webCtx = getWebAuthContext(req, pathname);
      }
      // Nhánh route nằm NGOÀI khối auth vẫn đọc webCtx (chính là lỗi cũ)
      return { isLocal: webCtx.isLocal, controlDenied: webCtx.controlDenied, ok: webCtx.ok };
    }
  `;
  const run = new Function('isLocalRequest', 'getWebAuthContext', `${fixed}; return handleRequest;`);
  const handleRequest = run(isLocalRequest, getWebAuthContext);

  const out = handleRequest({ url: '/api/mesh/nodes' }, '/api/mesh/nodes');
  assert.deepEqual(out, { isLocal: false, controlDenied: false, ok: true });

  const authed = handleRequest({ url: '/api/authed' }, '/api/authed');
  assert.equal(authed.ok, true);
});
