import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const TARGETS = [
  { rel: 'public/vms.js', anchor: 'async function refresh(' },
  { rel: 'public/hub.js', anchor: 'async function api(path, options = {})' },
  { rel: 'public/customizations.js', anchor: 'async function load(forceRenderStudio = false)' }
];

const HTML_BODY = '<!doctype html><html><body>502 Bad Gateway</body></html>';

// Proxy/gateway trả 502/504 kèm body HTML -> res.json() ném SyntaxError.
const html502 = () => ({
  ok: false,
  status: 502,
  statusText: 'Bad Gateway',
  text: async () => HTML_BODY,
  json: async () => {
    throw new SyntaxError('Unexpected token < in JSON at position 0');
  }
});

// Body 200 nhưng không phải JSON (trang lỗi được cache/sửa bởi proxy).
const badJsonBody = () => ({
  ok: true,
  status: 200,
  text: async () => HTML_BODY,
  json: async () => {
    throw new SyntaxError('Unexpected token < in JSON at position 0');
  }
});

const jsonOk = (payload) => ({ ok: true, status: 200, json: async () => payload });

const docStub = () => ({ getElementById: () => null });

function regionAfter(src, anchor) {
  const i = src.indexOf(anchor);
  assert.notEqual(i, -1, `thiếu anchor: ${anchor}`);
  return src.slice(i, i + 2500);
}

function extractParseExpr(src, anchor) {
  const region = regionAfter(src, anchor);
  const m = region.match(/await\s+res\.json\(\)[^\n;]*/);
  assert.ok(m, `không tìm thấy lời gọi res.json() sau anchor "${anchor}"`);
  return m[0].trim();
}

// FIX vòng 2: signature có thể chứa "{}" (default param, ví dụ `options = {}`),
// nên src.indexOf('{', i) cũ trả về đúng cặp "{}" của tham số và cắt ngắn hàm,
// khiến `return (<signature>);` thành SyntaxError. Phải dò '{' mở thân hàm
// bắt đầu từ SAU dấu ')' kết thúc danh sách tham số.
function extractFunction(src, signature) {
  const i = src.indexOf(signature);
  if (i === -1) return null;
  let depth = 0;
  let j = src.indexOf('{', i + signature.length);
  if (j === -1) return null;
  for (; j < src.length; j += 1) {
    const ch = src[j];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(i, j + 1);
    }
  }
  return null;
}

test('không còn await res.json() trần (thiếu .catch) trong 3 file Menu UI', () => {
  const bare = /await\s+(?:res|r)\.json\(\)(?!\s*\.catch)/g;
  for (const { rel } of TARGETS) {
    const hits = read(rel).match(bare) || [];
    assert.equal(hits.length, 0, `${rel} vẫn còn ${hits.length} lần res.json() không có .catch()`);
  }
});

for (const { rel, anchor } of TARGETS) {
  test(`${rel}: parse JSON an toàn khi proxy trả HTML 502/504`, async () => {
    const expr = extractParseExpr(read(rel), anchor);
    assert.match(expr, /\.catch\(/, `${rel}: biểu thức parse phải có .catch(() => null)`);
    const run = new Function('res', `return (async () => ${expr})();`);
    assert.equal(await run(html502()), null, `${rel}: fallback phải là null khi body không phải JSON`);
    assert.deepEqual(await run(jsonOk({ ok: true, n: 1 })), { ok: true, n: 1 });
  });
}

test('vms.js refresh(): body HTML 502/200-lỗi -> không render, không ném SyntaxError', async () => {
  const src = read('public/vms.js');
  const fnSrc = extractFunction(src, 'async function refresh(force = false)');
  assert.ok(fnSrc, 'không trích xuất được hàm refresh() trong public/vms.js');
  assert.match(fnSrc, /const\s+res\s*=\s*await\s+fetch\(/, 'hàm refresh() phải được trích xuất đầy đủ thân hàm');
  const make = new Function('fetch', 'renderAll', 'isLoading', 'vmOverview', `return (${fnSrc});`);

  for (const bad of [html502(), badJsonBody()]) {
    let renders = 0;
    const refresh = make(async () => bad, () => { renders += 1; }, false, null);
    await refresh(true);
    assert.equal(renders, 0, 'refresh() không được render khi body không phải JSON hợp lệ');
  }

  let rendersOk = 0;
  const okRefresh = make(async () => jsonOk({ ok: true, hosts: [] }), () => { rendersOk += 1; }, false, null);
  await okRefresh(true);
  assert.equal(rendersOk, 1, 'refresh() vẫn render khi API trả JSON hợp lệ');
});

test('hub.js api(): 502 HTML -> Error HTTP 502 chứ không phải SyntaxError', async () => {
  const src = read('public/hub.js');
  const fnSrc = extractFunction(src, 'async function api(path, options = {})');
  assert.ok(fnSrc, 'không trích xuất được hàm api() trong public/hub.js');
  assert.match(fnSrc, /const\s+opt\s*=/, 'hàm api() phải được trích xuất đầy đủ thân hàm');
  const $ = () => ({ classList: { add() {}, remove() {} } });
  const build = (res) => new Function('fetch', '$', 'API', `return (${fnSrc});`)(async () => res, $, '/api');

  await assert.rejects(
    () => build(html502())('/state'),
    (err) => err instanceof Error && !(err instanceof SyntaxError) && err.status === 502
  );
  assert.deepEqual(await build(badJsonBody())('/state'), {});
  assert.deepEqual(await build(jsonOk({ ok: true, v: 7 }))('/state'), { ok: true, v: 7 });
  assert.match(src, /if \(parsed && typeof parsed === 'object'\) data = parsed;/);
  assert.match(src, /if \(!data \|\| typeof data !== 'object'\) return \{\};/);
});

test('customizations.js load(): payload null/502 -> dừng sớm, không ghi state.data', async () => {
  const src = read('public/customizations.js');
  const fnSrc = extractFunction(src, 'async function load(forceRenderStudio = false)');
  assert.ok(fnSrc, 'không trích xuất được hàm load() trong public/customizations.js');
  assert.match(fnSrc, /const\s+res\s*=\s*await\s+fetch\(/, 'hàm load() phải được trích xuất đầy đủ thân hàm');
  const make = new Function('fetch', 'state', 'renderStudio', 'applyLiveBrandingAndCss', 'document', `return (${fnSrc});`);

  for (const bad of [html502(), badJsonBody()]) {
    const st = { loading: false, data: { keep: true }, backendMissing: true, loadedOnce: false };
    let renders = 0;
    let branded = 0;
    const load = make(async () => bad, st, () => { renders += 1; }, () => { branded += 1; }, docStub());
    await load(false);
    assert.equal(renders, 0, 'load() không được render khi body không phải JSON hợp lệ');
    assert.equal(branded, 0, 'load() không được áp branding khi body không phải JSON hợp lệ');
    assert.deepEqual(st.data, { keep: true }, 'load() không được ghi đè state.data khi parse thất bại');
    assert.equal(st.loading, false, 'load() phải nhả cờ loading kể cả khi body lỗi');
  }

  const st2 = { loading: false, data: null, backendMissing: true, loadedOnce: false };
  let renders2 = 0;
  const load2 = make(async () => jsonOk({ items: [1] }), st2, () => { renders2 += 1; }, () => {}, docStub());
  await load2(true);
  assert.deepEqual(st2.data, { items: [1] });
  assert.equal(st2.backendMissing, false);
  assert.equal(renders2, 1);
});
