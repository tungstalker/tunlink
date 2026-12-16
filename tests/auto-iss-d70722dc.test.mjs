import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_SRC = fs.readFileSync(path.join(ROOT, 'src', 'server.mjs'), 'utf8');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');

function extractFunction(src, name) {
  const marker = 'function ' + name + '(';
  const start = src.indexOf(marker);
  assert.ok(start >= 0, 'Thiếu hàm ' + name + ' trong src/server.mjs');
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
  throw new Error('Khong tim thay than ham ' + name);
}

const FN_SRC = extractFunction(SERVER_SRC, 'normalizeAiControlTargetBody');
const makeNormalizer = () => new Function('config', 'return (' + FN_SRC + ');')({ nodeId: 'node-self-123' });
const REQ = { url: '/api/ai-control/emergency-stop' };

test('body rong van duoc bu targetNodeId hop le (het loi undefined.nodeId)', () => {
  const out = makeNormalizer()(REQ, {});
  assert.equal(out.targetNodeId, 'node-self-123');
  assert.equal(out.nodeId, 'node-self-123');
  assert.doesNotThrow(() => out.target.nodeId);
  assert.doesNotThrow(() => out.node.nodeId);
  assert.equal(out.target.nodeId, 'node-self-123');
  assert.equal(out.node.nodeId, 'node-self-123');
});

test('payload sai kieu (null/mang/chuoi) khong lam crash handler', () => {
  const normalize = makeNormalizer();
  const bodies = [null, undefined, [], 'abc', 42, { target: null }, { node: null }, { targetNodeId: null }];
  for (const body of bodies) {
    const out = normalize(REQ, body);
    assert.equal(typeof out, 'object');
    assert.equal(typeof out.target.nodeId, 'string');
    assert.equal(typeof out.node.nodeId, 'string');
    assert.ok(out.targetNodeId.length > 0);
  }
});

test('giu nguyen targetNodeId do client gui len', () => {
  const normalize = makeNormalizer();
  assert.equal(normalize(REQ, { targetNodeId: ' node-abc ' }).targetNodeId, 'node-abc');
  assert.equal(normalize(REQ, { target: { nodeId: 'node-xyz' } }).targetNodeId, 'node-xyz');
  assert.equal(normalize(REQ, { nodeId: 'node-q' }).target.nodeId, 'node-q');
});

test('endpoint ngoai /api/ai-control/ khong bi thay doi body', () => {
  const out = makeNormalizer()({ url: '/api/mesh/nodes' }, { foo: 1 });
  assert.deepEqual(out, { foo: 1 });
  assert.equal(out.targetNodeId, undefined);
});

test('duong doc body cua server deu di qua normalize', () => {
  assert.ok(SERVER_SRC.indexOf('return normalizeAiControlTargetBody(req, parsed);') >= 0);
  // FIX(iss-fc3a7ca1): body duoc doc qua readJsonRaw/readJsonBody roi moi normalize,
  // khong con chuan hoa truc tiep tren 'raw ? JSON.parse(raw) : {}' nua.
  assert.ok(SERVER_SRC.indexOf('async function readJsonRaw(') >= 0, 'Thieu ham readJsonRaw');
  assert.ok(SERVER_SRC.indexOf('async function readJsonBody(') >= 0, 'Thieu ham readJsonBody');
  assert.ok(SERVER_SRC.indexOf('normalizeAiControlTargetBody(req, parsed)') >= 0);
  assert.equal(SERVER_SRC.indexOf('normalizeAiControlTargetBody(req, raw ? JSON.parse(raw) : {})'), -1);
  const bodyHelpers = SERVER_SRC.slice(
    SERVER_SRC.indexOf('async function readJsonRaw('),
    SERVER_SRC.indexOf('async function safeParseJsonResponse(')
  );
  assert.ok(bodyHelpers.length > 0, 'Khong xac dinh duoc vung helper doc body');
  assert.equal(bodyHelpers.indexOf('raw ? JSON.parse(raw) : {}'), -1);
});

test('frontend chan nodeId rong truoc khi goi emergency-stop', () => {
  const start = APP_SRC.indexOf('window.emergencyStopAndCleanNode = async function');
  assert.ok(start >= 0, 'Thieu emergencyStopAndCleanNode trong public/app.js');
  const chunk = APP_SRC.slice(start, start + 1600);
  assert.ok(chunk.indexOf('if (!targetNodeId)') >= 0);
  assert.ok(chunk.indexOf('JSON.stringify({ targetNodeId') >= 0);
});

test('emergency-stop resolves targetId safely when resolved.isSelf omits resolved.node', () => {
  const idx = SERVER_SRC.indexOf("pathname === '/api/ai-control/emergency-stop'");
  assert.ok(idx >= 0, 'Missing emergency-stop route');
  const slice = SERVER_SRC.slice(idx, idx + 400);
  assert.equal(/\bresolved\.node\.nodeId\b/.test(slice), false, 'Must not read resolved.node.nodeId without optional chaining when resolved.isSelf');
  assert.match(slice, /resolved\.node\?\.nodeId\s*\|\|\s*resolved\.nodeId/);
});
