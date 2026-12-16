import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_SRC = fs.readFileSync(path.join(ROOT, 'src', 'server.mjs'), 'utf8');

function extractFn(src, decl) {
  const start = src.indexOf(decl);
  assert.ok(start >= 0, 'Thieu khai bao: ' + decl);
  const open = src.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error('Khong tim thay than ham: ' + decl);
}

const READ_SRC = [
  extractFn(SERVER_SRC, 'async function readJsonRaw('),
  extractFn(SERVER_SRC, 'async function readJsonBody('),
  extractFn(SERVER_SRC, 'function normalizeAiControlTargetBody(')
].join('\n\n');

const makeReader = () => new Function('config', READ_SRC + '\nreturn { readJsonRaw, readJsonBody };')({ nodeId: 'node-self-123' });

function reqOf(body, url) {
  const stream = Readable.from(body ? [Buffer.from(String(body), 'utf8')] : []);
  stream.url = url || '/api/ai-control/emergency-stop';
  stream.method = 'POST';
  stream.headers = { host: 'localhost' };
  return stream;
}

test('readJsonBody: JSON hop le thi duoc chuan hoa va tra ve object', async () => {
  const { readJsonBody } = makeReader();
  const out = await readJsonBody(reqOf(JSON.stringify({ targetNodeId: ' node-abc ' })));
  assert.equal(out.targetNodeId, 'node-abc');
  assert.equal(out.nodeId, 'node-abc');
});

test('readJsonBody: body rong khong nem loi, van co targetNodeId hop le', async () => {
  const { readJsonBody } = makeReader();
  const out = await readJsonBody(reqOf(''));
  assert.equal(typeof out, 'object');
  assert.equal(out.targetNodeId, 'node-self-123');
  assert.doesNotThrow(() => out.target.nodeId);
  assert.doesNotThrow(() => out.node.nodeId);
});

test('readJsonBody: JSON hong -> 400 INVALID_JSON (khong con SyntaxError tho len 500)', async () => {
  const { readJsonBody } = makeReader();
  await assert.rejects(
    () => readJsonBody(reqOf('{khong-phai-json')),
    (err) => {
      assert.equal(err.statusCode, 400);
      assert.equal(err.code, 'INVALID_JSON');
      return true;
    }
  );
});

test('readJsonBody: vuot maxBytes -> 413 PAYLOAD_TOO_LARGE', async () => {
  const { readJsonBody } = makeReader();
  await assert.rejects(
    () => readJsonBody(reqOf('{"a":"0123456789"}'), 8),
    (err) => {
      assert.equal(err.statusCode, 413);
      assert.equal(err.code, 'PAYLOAD_TOO_LARGE');
      return true;
    }
  );
});

test('readJsonRaw: tra ve chuoi tho da trim', async () => {
  const { readJsonRaw } = makeReader();
  assert.equal(await readJsonRaw(reqOf('  {"x":1}  ')), '{"x":1}');
});

const SEND_SRC = [
  extractFn(SERVER_SRC, 'function describeFetchFailure('),
  extractFn(SERVER_SRC, 'function sendNormalizedError(')
].join('\n\n');
const makeSendNormalizedError = () => new Function('console', SEND_SRC + '\nreturn sendNormalizedError;')({ error() { } });

function makeRes() {
  return {
    headersSent: false,
    writableEnded: false,
    statusCode: 0,
    headers: null,
    body: '',
    writeHead(status, headers) { this.statusCode = status; this.headers = headers || {}; this.headersSent = true; },
    end(chunk) { if (chunk !== undefined && chunk !== null) this.body += String(chunk); this.writableEnded = true; },
    destroy() { this.writableEnded = true; }
  };
}

test('sendNormalizedError: loi 4xx duoc giu nguyen status + code, khong ep thanh 502', () => {
  const send = makeSendNormalizedError();
  const res = makeRes();
  const err = new Error('Invalid JSON body');
  err.statusCode = 400;
  err.code = 'INVALID_JSON';
  const out = send({ url: '/api/ai-control/emergency-stop', method: 'POST', headers: { host: 'localhost' } }, res, err);
  assert.equal(out.handled, true);
  assert.equal(out.status, 400);
  assert.equal(res.statusCode, 400);
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, false);
  assert.equal(payload.code, 'INVALID_JSON');
  assert.equal(payload.error, 'Invalid JSON body');
});

test('sendNormalizedError: 413 PAYLOAD_TOO_LARGE cung duoc giu nguyen', () => {
  const send = makeSendNormalizedError();
  const res = makeRes();
  const err = new Error('Payload too large');
  err.statusCode = 413;
  err.code = 'PAYLOAD_TOO_LARGE';
  const out = send({ url: '/api/mesh/upload', method: 'POST', headers: { host: 'localhost' } }, res, err);
  assert.equal(out.status, 413);
  assert.equal(res.statusCode, 413);
  assert.equal(JSON.parse(res.body).code, 'PAYLOAD_TOO_LARGE');
});

test('sendNormalizedError: van giu nhanh map loi mang (describeFetchFailure)', () => {
  assert.ok(SERVER_SRC.indexOf('function describeFetchFailure(') >= 0);
  assert.ok(SERVER_SRC.indexOf('const passthroughStatus = Number(err && err.statusCode);') >= 0);
});

function extractCatchGuard(src) {
  const fnIdx = src.indexOf('function handleRequestInner(');
  const from = fnIdx >= 0 ? fnIdx : 0;
  const start = src.indexOf('const clientStatus = Number(err && err.statusCode);', from);
  assert.ok(start >= 0, 'Thieu guard 4xx trong catch (err) cuoi handleRequestInner');
  const open = src.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error('Khong tim thay guard 4xx');
}

test('catch cuoi handleRequestInner: guard 4xx nam ngay truoc selfEvolve.reportIssue', () => {
  const fnIdx = SERVER_SRC.indexOf('function handleRequestInner(');
  assert.ok(fnIdx >= 0, 'Thieu handleRequestInner');
  const guardIdx = SERVER_SRC.indexOf('const clientStatus = Number(err && err.statusCode);', fnIdx);
  assert.ok(guardIdx >= 0, 'Thieu guard 4xx trong catch (err) cuoi handleRequestInner');
  const reportIdx = SERVER_SRC.indexOf('selfEvolve.reportIssue', guardIdx);
  assert.ok(reportIdx > guardIdx, 'guard phai nam truoc selfEvolve.reportIssue');
  const between = SERVER_SRC.slice(guardIdx, reportIdx);
  assert.ok(between.length > 0 && between.length < 2000, 'guard phai nam ngay dau catch, gan reportIssue');
});

test('catch cuoi handleRequestInner: 400 duoc tra som, reportIssue khong duoc goi', () => {
  const guardSrc = extractCatchGuard(SERVER_SRC);
  const calls = [];
  const sendJson = (res, status, data) => { calls.push({ status, data }); };
  const run = new Function('err', 'res', 'sendJson', 'reportIssue', guardSrc + '\nreturn "fallthrough";');
  const bad = new Error('Invalid JSON body');
  bad.statusCode = 400;
  bad.code = 'INVALID_JSON';
  const out = run(bad, { headersSent: false, writableEnded: false }, sendJson, () => {
    throw new Error('reportIssue khong duoc goi khi loi la 4xx');
  });
  assert.equal(out, undefined, '4xx phai return som, khong chay xuong reportIssue');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].status, 400);
  assert.equal(calls[0].data.ok, false);
  assert.equal(calls[0].data.code, 'INVALID_JSON');
});

test('catch cuoi handleRequestInner: 413 cung duoc tra som', () => {
  const guardSrc = extractCatchGuard(SERVER_SRC);
  const calls = [];
  const sendJson = (res, status, data) => { calls.push({ status, data }); };
  const run = new Function('err', 'res', 'sendJson', 'reportIssue', guardSrc + '\nreturn "fallthrough";');
  const big = new Error('Payload too large');
  big.statusCode = 413;
  big.code = 'PAYLOAD_TOO_LARGE';
  const out = run(big, { headersSent: false, writableEnded: false }, sendJson, () => {
    throw new Error('reportIssue khong duoc goi khi loi la 4xx');
  });
  assert.equal(out, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].status, 413);
  assert.equal(calls[0].data.code, 'PAYLOAD_TOO_LARGE');
});

test('catch cuoi handleRequestInner: loi 500/khong statusCode van fallthrough (giu hanh vi cu)', () => {
  const guardSrc = extractCatchGuard(SERVER_SRC);
  const calls = [];
  const run = new Function('err', 'res', 'sendJson', 'reportIssue', guardSrc + '\nreturn "fallthrough";');
  const plain = new Error('boom');
  const out1 = run(plain, {}, (r, s, d) => calls.push({ s, d }), () => { });
  assert.equal(out1, 'fallthrough');
  const e500 = new Error('boom');
  e500.statusCode = 500;
  const out2 = run(e500, {}, (r, s, d) => calls.push({ s, d }), () => { });
  assert.equal(out2, 'fallthrough');
  assert.equal(calls.length, 0, 'khong phai 4xx thi guard khong tu tra phan hoi');
});
