import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appPath = path.resolve(__dirname, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

// Tra ve vi tri ngay sau '}' tuong ung voi '{' nam tai openIdx
function matchBraceEnd(source, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

// Trich dung khoi try/catch/finally cua handler task-form.
// Ban truoc chi cat den het khoi try nen new Function() nhan duoc
// 'try { ... }' thieu catch/finally -> SyntaxError.
function extractDispatchBlock(source) {
  const start = source.indexOf("document.getElementById('task-form')");
  assert.ok(start > 0, 'khong tim thay handler task-form trong public/app.js');
  const tryIdx = source.indexOf('try {', start);
  assert.ok(tryIdx > start, 'khong tim thay khoi try cua task-form');
  const openIdx = source.indexOf('{', tryIdx);
  assert.ok(openIdx > tryIdx, 'khong tim thay ngoac mo cua khoi try');
  let end = matchBraceEnd(source, openIdx);
  assert.ok(end > 0, 'khong tim thay ngoac dong cua khoi try');
  // Keo dai sang cac khoi catch/finally di kem (neu co)
  for (;;) {
    const m = /^\s*(catch|finally)\b/.exec(source.slice(end));
    if (!m) break;
    const nextOpen = source.indexOf('{', end + m[0].length);
    if (nextOpen < 0) break;
    const nextEnd = matchBraceEnd(source, nextOpen);
    if (nextEnd < 0) break;
    end = nextEnd;
  }
  return source.slice(tryIdx, end);
}

const block = extractDispatchBlock(src);

// Ban sao cua safeReadJson (public/app.js dong 381)
async function safeReadJson(res) {
  try {
    const data = await res.json();
    return (data && typeof data === 'object') ? data : null;
  } catch {
    return null;
  }
}

function makeEl() {
  const set = new Set();
  return {
    textContent: '',
    className: '',
    disabled: false,
    classList: {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c)
    }
  };
}

// block chua 'await' nen BAT BUOC phai boc trong async function:
// new Function() mac dinh tao ham khong async -> 'await is only valid in async functions...'
function runBlock(fetchImpl) {
  const els = new Map();
  const doc = {
    getElementById(id) {
      if (!els.has(id)) els.set(id, makeEl());
      return els.get(id);
    }
  };
  const pill = makeEl();
  const btn = makeEl();
  const toasts = [];
  let meshCalls = 0;
  const body = 'return (async () => {\n' + block + '\n})();';
  const fn = new Function(
    'fetch', 'document', 'safeReadJson', 'showToast', 'pill', 'btn', 'fetchMesh',
    'targetNodeId', 'projectId', 'engine', 'instruction', 'continueLast',
    body
  );
  const p = fn(
    fetchImpl,
    doc,
    safeReadJson,
    (m) => toasts.push(m),
    pill,
    btn,
    () => { meshCalls += 1; },
    'node-1', 'proj-1', 'codex', 'hello', false
  );
  return { p, els, pill, btn, toasts, meshCalls: () => meshCalls };
}

test('task-form dung safeReadJson va co guard !data', () => {
  assert.ok(!/await\s+res\.json\(\)/.test(block), 'handler van goi truc tiep await res.json()');
  assert.match(block, /safeReadJson\(res\)/, 'chua tai su dung safeReadJson(res)');
  assert.match(block, /!res\.ok \|\| !data/, 'thieu guard !data o nhanh loi');
  assert.match(block, /data\?\.error/, 'can dung optional chaining khi doc data.error');
});

test('khoi trich bao gom ca catch va finally', () => {
  assert.match(block, /catch\s*\(err\)/, 'block trich thieu khoi catch');
  assert.match(block, /finally\s*\{/, 'block trich thieu khoi finally');
});

test('body khong phai JSON (proxy 502/HTML) thi hien loi, khong crash', async () => {
  const res = { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } };
  const ctx = runBlock(async () => res);
  await ctx.p;
  assert.equal(ctx.els.get('res-title').textContent, '❌ Có lỗi xảy ra');
  assert.equal(ctx.els.get('res-output').textContent, 'Unknown error');
  assert.equal(ctx.pill.textContent, 'Lỗi');
  assert.equal(ctx.pill.className, 'pill pill-err');
  assert.equal(ctx.btn.disabled, false, 'finally phai mo khoa nut run');
  assert.equal(ctx.meshCalls(), 0);
});

test('HTTP loi kem JSON -> hien data.error', async () => {
  const res = { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
  const ctx = runBlock(async () => res);
  await ctx.p;
  assert.equal(ctx.els.get('res-output').textContent, 'boom');
  assert.equal(ctx.pill.textContent, 'Lỗi');
});

test('JSON hop le + res.ok -> hien ket qua va goi fetchMesh', async () => {
  const res = {
    ok: true,
    status: 200,
    json: async () => ({
      nodeName: 'May A',
      projectName: 'P',
      durationMs: 1500,
      output: 'ok',
      git: { isGit: true, branch: 'main', status: 'clean', diffStat: '1 file changed' }
    })
  };
  const ctx = runBlock(async () => res);
  await ctx.p;
  assert.match(ctx.els.get('res-title').textContent, /May A/);
  assert.equal(ctx.els.get('res-meta').textContent, '1.5s');
  assert.equal(ctx.els.get('res-output').textContent, 'ok');
  assert.equal(ctx.pill.textContent, 'Hoàn thành');
  assert.equal(ctx.pill.className, 'pill pill-idle');
  assert.equal(ctx.els.get('res-git').classList.contains('hidden'), false);
  assert.equal(ctx.meshCalls(), 1);
  assert.equal(ctx.btn.disabled, false);
});

test('fetch reject (mat mang) -> bao loi mang, khong crash', async () => {
  const ctx = runBlock(async () => { throw new TypeError('Failed to fetch'); });
  await ctx.p;
  assert.equal(ctx.pill.textContent, 'Lỗi mạng');
  assert.equal(ctx.pill.className, 'pill pill-err');
  assert.equal(ctx.btn.disabled, false);
  assert.equal(ctx.meshCalls(), 0);
  assert.equal(ctx.toasts.length, 1);
});
