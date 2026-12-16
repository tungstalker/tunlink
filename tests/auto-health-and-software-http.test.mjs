/**
 * Regression test — iss-4d4df39c (vòng sửa 3/3)
 *
 * Bảo vệ 2 hành vi đã chốt từ NIGHT-PLAN + review iss-6ea81311:
 *  1) GET /api/health phải trả Cache-Control/CDN-Cache-Control: no-store để Cloudflare và
 *     trình duyệt không cache lại phiên bản cũ (update-reload-guard đọc bootId/appVersion từ đây).
 *  2) POST /api/machine/software/install phải đi qua toSoftwareInstallHttpResponse(out) và trả
 *     HTTP 409 + code "aptLockBusy" khi apt/dpkg đang giữ lock — kể cả khi cờ này đi qua peer
 *     proxy dưới dạng chuỗi "true" (JSON) hoặc số 1.
 *
 * QUAN TRỌNG: KHÔNG import trực tiếp src/server.mjs. Module này có side-effect khởi động HTTP
 * server ở tầng module gốc nên `node --test` sẽ treo/hang ngay khi import (chính là nguyên nhân
 * làm subtest 3 của vòng trước chết giữa chừng và TAP output bị cắt). Thay vào đó ta trích xuất
 * hàm từ nguồn văn bản và chạy nó trong phạm vi cô lập bằng new Function.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SERVER_FILE = path.join(ROOT, 'src', 'server.mjs');

if (!fs.existsSync(SERVER_FILE)) {
  throw new Error(`Thiếu file nguồn: ${SERVER_FILE}`);
}
const serverSrc = fs.readFileSync(SERVER_FILE, 'utf8');

/* ------------------------- trích xuất hàm từ nguồn ------------------------- */

// Cắt từ vị trí `from` tới dấu `}` cân bằng, có nhận biết string/template/comment
// để không bị nhầm với `{`/`}` bên trong chuỗi, comment hay template literal.
function braceSlice(source, from) {
  const open = source.indexOf('{', from);
  if (open < 0) return null;
  let depth = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  for (let i = open; i < source.length; i += 1) {
    const c = source[i];
    const n = source[i + 1];
    if (lineComment) {
      if (c === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (c === '*' && n === '/') {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (c === '\\') {
        i += 1;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '/' && n === '/') {
      lineComment = true;
      i += 1;
      continue;
    }
    if (c === '/' && n === '*') {
      blockComment = true;
      i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      continue;
    }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(from, i + 1);
    }
  }
  return null;
}

function extractFunctionSource(source, name) {
  const anchored = new RegExp(`^(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`, 'm');
  const m = anchored.exec(source);
  if (m) return braceSlice(source, m.index);
  const loose = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`);
  const m2 = loose.exec(source);
  if (!m2) return null;
  return braceSlice(source, m2.index);
}

function loadSoftwareInstallHttpResponse() {
  const src = extractFunctionSource(serverSrc, 'toSoftwareInstallHttpResponse');
  assert.ok(src, 'không tìm thấy function toSoftwareInstallHttpResponse trong src/server.mjs');
  // eslint-disable-next-line no-new-func
  const factory = new Function(`${src}\nreturn toSoftwareInstallHttpResponse;`);
  const fn = factory();
  assert.equal(typeof fn, 'function', 'toSoftwareInstallHttpResponse phải là hàm gọi được');
  return fn;
}

/* ----------------------------- mock req/res ------------------------------ */

function createMockRes() {
  const headers = Object.create(null);
  const state = { statusCode: 200, ended: false, body: '' };
  const res = {
    headers,
    state,
    setHeader(name, value) {
      if (state.ended) throw new Error('Cannot set headers after they are sent to the client');
      headers[String(name).toLowerCase()] = String(value);
      return res;
    },
    getHeader(name) {
      return headers[String(name).toLowerCase()];
    },
    hasHeader(name) {
      return Object.prototype.hasOwnProperty.call(headers, String(name).toLowerCase());
    },
    removeHeader(name) {
      delete headers[String(name).toLowerCase()];
    },
    writeHead(code, hdrs) {
      state.statusCode = Number(code) || 200;
      if (hdrs && typeof hdrs === 'object') {
        for (const key of Object.keys(hdrs)) headers[String(key).toLowerCase()] = String(hdrs[key]);
      }
      state.ended = true;
      return res;
    },
    write(chunk) {
      if (chunk) state.body += String(chunk);
      return true;
    },
    end(chunk) {
      if (chunk) state.body += String(chunk);
      state.ended = true;
      return res;
    },
    on() {
      return res;
    },
    once() {
      return res;
    },
    emit() {
      return false;
    },
    removeListener() {
      return res;
    }
  };
  return res;
}

function loadHandleRequest() {
  const src = extractFunctionSource(serverSrc, 'handleRequest');
  assert.ok(src, 'không tìm thấy function handleRequest trong src/server.mjs');
  // eslint-disable-next-line no-new-func
  const factory = new Function(
    'handleRequestInner',
    'sendNormalizedError',
    `${src}\nreturn handleRequest;`
  );
  const inner = async (rq, rs) => {
    rs.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    rs.end(JSON.stringify({ app: 'TunLink', status: 'ok' }));
    return { ok: true };
  };
  const normalizedError = (rq, rs) => {
    rs.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    rs.end('{}');
    return { ok: false };
  };
  return { src, handleRequest: factory(inner, normalizedError) };
}

async function probeHeaders(url) {
  const { handleRequest } = loadHandleRequest();
  const req = { url, method: 'GET', headers: { host: 'localhost' } };
  const res = createMockRes();
  await handleRequest(req, res);
  return res.headers;
}

/* --------------------------------- tests --------------------------------- */

test('helper toSoftwareInstallHttpResponse tồn tại trong src/server.mjs', () => {
  const src = extractFunctionSource(serverSrc, 'toSoftwareInstallHttpResponse');
  assert.ok(src, 'không tìm thấy khai báo function toSoftwareInstallHttpResponse trong src/server.mjs');
  assert.match(src, /function\s+toSoftwareInstallHttpResponse\s*\(/);
  assert.match(src, /aptLockBusy/);
});

test('toSoftwareInstallHttpResponse: aptLockBusy -> HTTP 409 + code aptLockBusy', () => {
  const fn = loadSoftwareInstallHttpResponse();
  const input = {
    ok: false,
    aptLockBusy: true,
    error: 'Could not get lock /var/lib/dpkg/lock-frontend - open (11: Resource temporarily unavailable)'
  };
  const res = fn(input);
  assert.equal(res.status, 409, 'apt/dpkg giữ lock phải là 409 (xung đột tài nguyên tạm thời), không phải 400/200');
  assert.equal(res.payload.ok, false);
  assert.equal(res.payload.code, 'aptLockBusy');
  assert.equal(res.payload.aptLockBusy, true);
  assert.ok(String(res.payload.error || '').trim().length > 0, 'phải có error để UI hiển thị');
  // Không được đột biến object đầu vào (helper phải làm việc trên bản sao)
  assert.equal(input.code, undefined);
  assert.equal(input.ok, false);
});

test('toSoftwareInstallHttpResponse: aptLockBusy dạng chuỗi qua peer proxy vẫn là 409', () => {
  const fn = loadSoftwareInstallHttpResponse();
  const busyValues = ['true', 'True', 'TRUE', ' true ', '1', 1, true];
  for (const value of busyValues) {
    const res = fn({ ok: false, aptLockBusy: value });
    assert.equal(res.status, 409, `aptLockBusy=${JSON.stringify(value)} phải trả 409`);
    assert.equal(res.payload.code, 'aptLockBusy', `aptLockBusy=${JSON.stringify(value)} phải có code aptLockBusy`);
    assert.equal(res.payload.ok, false);
  }
  // Round-trip JSON giống hệt thực tế khi đi qua peer proxy
  const wire = JSON.stringify({ ok: false, aptLockBusy: 'true', error: 'dpkg lock' });
  const parsed = JSON.parse(wire);
  const res = fn(parsed);
  assert.equal(res.status, 409);
  assert.equal(res.payload.code, 'aptLockBusy');
  // Cờ phủ định không được nhầm thành 409
  const notBusy = fn({ ok: false, aptLockBusy: 'false', error: 'gói không tồn tại' });
  assert.equal(notBusy.status, 400);
  assert.notEqual(notBusy.payload.code, 'aptLockBusy');
});

test('toSoftwareInstallHttpResponse: thành công/cần mật khẩu sudo -> 200, lỗi thường -> 400', () => {
  const fn = loadSoftwareInstallHttpResponse();
  assert.equal(fn({ ok: true }).status, 200);
  assert.equal(fn({ ok: false, needsSudoPassword: true }).status, 200);
  const fail = fn({ ok: false, error: 'apt không tìm thấy gói' });
  assert.equal(fail.status, 400);
  assert.equal(fail.payload.error, 'apt không tìm thấy gói');
  const empty = fn({});
  assert.equal(empty.status, 400);
  assert.equal(empty.payload.ok, false, 'payload.ok không được để undefined (UI sẽ hiểu nhầm là thành công)');
  assert.ok(String(empty.payload.error || '').trim().length > 0, 'kết quả rỗng phải có error mặc định');
  const nullish = fn(null);
  assert.equal(nullish.status, 400);
  assert.equal(nullish.payload.ok, false);
});

test('route POST /api/machine/software/install dùng toSoftwareInstallHttpResponse(out)', () => {
  assert.match(
    serverSrc,
    /toSoftwareInstallHttpResponse\(\s*out\s*\)/,
    'nhánh cài đặt local phải ánh xạ kết quả qua toSoftwareInstallHttpResponse(out)'
  );
  assert.ok(
    serverSrc.includes("'/api/machine/software/install'"),
    'phải còn route /api/machine/software/install'
  );
});

test('peer proxy /api/machine/software/install chuẩn hoá 409 cho aptLockBusy', () => {
  const marker = "peerFetch(resolved, '/api/machine/software/install'";
  const idx = serverSrc.indexOf(marker);
  assert.ok(idx > 0, 'không tìm thấy nhánh peer proxy cho /api/machine/software/install');
  const region = serverSrc.slice(idx, idx + 3000);
  assert.match(
    region,
    /toSoftwareInstallHttpResponse\(/,
    'peer proxy phải chuẩn hoá kết quả (kể cả aptLockBusy dạng chuỗi) trước khi trả về client'
  );
});

test('GET /api/health đặt Cache-Control + CDN-Cache-Control no-store', async () => {
  const headers = await probeHeaders('/api/health');
  assert.equal(headers['cache-control'], 'no-store');
  assert.equal(headers['cdn-cache-control'], 'no-store');
});

test('GET /api/health?_=... và /api/health/ cũng no-store; route khác không bị ép', async () => {
  const withQuery = await probeHeaders('/api/health?_=1730000000000');
  assert.equal(withQuery['cache-control'], 'no-store');
  assert.equal(withQuery['cdn-cache-control'], 'no-store');

  const trailing = await probeHeaders('/api/health/');
  assert.equal(trailing['cache-control'], 'no-store');
  assert.equal(trailing['cdn-cache-control'], 'no-store');

  const other = await probeHeaders('/api/healthz');
  assert.equal(other['cache-control'], undefined, 'route khác không được ép no-store bởi guard health');
  assert.equal(other['cdn-cache-control'], undefined);
});
