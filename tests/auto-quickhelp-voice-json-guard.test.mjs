// Regression: moi res.json() phai duoc boc .catch(() => null) de proxy 502 (tra HTML)
// hoac JSON hong khong lam crash Quick Help (sync-library + library) va Voice Assistant (capabilities).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quickHelpSrc = readFileSync(path.join(root, 'public', 'quick-help.js'), 'utf8');
const voiceSrc = readFileSync(path.join(root, 'public', 'voice-assistant.js'), 'utf8');

// 10 = LF
const lineOf = (src, idx) => {
  let n = 1;
  for (let i = 0; i < idx; i += 1) if (src.charCodeAt(i) === 10) n += 1;
  return n;
};

function findUnguardedResJson(src) {
  const bad = [];
  const re = /res\.json\(\)/g;
  let m = null;
  while ((m = re.exec(src)) !== null) {
    const tail = src.slice(m.index + m[0].length, m.index + m[0].length + 24);
    if (!/^\s*\.catch\s*\(/.test(tail)) bad.push(lineOf(src, m.index));
  }
  return bad;
}

// Trich dung 1 khai bao ham: tu sau dau ) cua danh sach tham so, dem ngoac { } can bang.
function extractFunction(src, signature) {
  const start = src.indexOf(signature);
  assert.ok(start >= 0, 'khong tim thay: ' + signature);
  let i = src.indexOf('(', start + signature.length);
  assert.ok(i > 0, 'thieu dau ( sau: ' + signature);
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === '(') depth += 1;
    else if (src[i] === ')') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  let j = src.indexOf('{', i);
  assert.ok(j > i, 'thieu dau { cua: ' + signature);
  // 39 = single-quote, 34 = double-quote, 96 = backtick, 92 = backslash, 10 = LF
  const isQuote = (c) => c === 39 || c === 34 || c === 96;
  let b = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  let k = j;
  for (; k < src.length; k += 1) {
    const ch = src[k];
    const nx = src[k + 1];
    if (lineComment) { if (ch.charCodeAt(0) === 10) lineComment = false; continue; }
    if (blockComment) { if (ch === '*' && nx === '/') { blockComment = false; k += 1; } continue; }
    if (quote) {
      if (ch.charCodeAt(0) === 92) { k += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && nx === '/') { lineComment = true; k += 1; continue; }
    if (ch === '/' && nx === '*') { blockComment = true; k += 1; continue; }
    if (isQuote(ch)) { quote = ch; continue; }
    if (ch === '{') b += 1;
    else if (ch === '}') { b -= 1; if (b === 0) break; }
  }
  return src.slice(start, k + 1);
}

const loadLibrarySrc = extractFunction(quickHelpSrc, 'async function loadLibrary');
const fetchCapsSrc = extractFunction(voiceSrc, 'async function fetchCapabilities');

function makeLoadLibrary(fetchImpl) {
  const body = `
    const state = { loading: false, loaded: false, version: '', hash: '', entries: [], byKey: new Map() };
    const calls = { mountDots: 0 };
    function mountDots() { calls.mountDots += 1; }
    ${loadLibrarySrc}
    return { loadLibrary, state, calls };
  `;
  return new Function('fetch', body)(fetchImpl);
}

function makeFetchCapabilities(fetchImpl) {
  const body = `
    let cachedCapabilities = null;
    let cachedCapsAt = 0;
    ${fetchCapsSrc}
    return { fetchCapabilities, peek: () => ({ cachedCapabilities, cachedCapsAt }) };
  `;
  return new Function('fetch', body)(fetchImpl);
}

const html502 = () => ({
  ok: false,
  status: 502,
  headers: { get: () => null },
  text: () => Promise.resolve('<!doctype html><html><head><title>502 Bad Gateway</title></head></html>'),
  json: () => Promise.reject(new SyntaxError('Unexpected token < in JSON at position 0'))
});

const okBrokenJson = () => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  text: () => Promise.resolve('<html>upstream sent invalid json</html>'),
  json: () => Promise.reject(new SyntaxError('Unexpected end of JSON input'))
});

const okJson = (payload) => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  text: () => Promise.resolve(JSON.stringify(payload)),
  json: () => Promise.resolve(payload)
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('static: 0 loi res.json() thieu .catch() trong quick-help.js & voice-assistant.js', () => {
  assert.deepEqual(findUnguardedResJson(quickHelpSrc), []);
  assert.deepEqual(findUnguardedResJson(voiceSrc), []);
});

test('static: handler btn-ql-lib-sync dung res.json().catch + res.ok && data?.ok', () => {
  const anchor = quickHelpSrc.indexOf("querySelector('#btn-ql-lib-sync')");
  assert.ok(anchor > 0, 'khong tim thay nut #btn-ql-lib-sync');
  const block = quickHelpSrc.slice(anchor, anchor + 900);
  assert.match(block, /res\.json\(\)\.catch\(\(\)\s*=>\s*null\)/);
  assert.match(block, /if\s*\(res\.ok\s*&&\s*data\?\.ok\)/);
});

test('static: fetchCapabilities chi gan cache khi parsed hop le', () => {
  assert.match(fetchCapsSrc, /res\.json\(\)\.catch\(\(\)\s*=>\s*null\)/);
  assert.match(fetchCapsSrc, /typeof parsed === 'object'/);
  const guard = fetchCapsSrc.indexOf('parsed.ok !== false');
  const assign = fetchCapsSrc.indexOf('cachedCapabilities = parsed');
  assert.ok(guard > 0, 'thieu dieu kien parsed.ok !== false');
  assert.ok(assign > guard, 'cachedCapabilities = parsed phai nam trong guard');
});

test('runtime: loadLibrary song sot voi 502 HTML', async () => {
  const ctx = makeLoadLibrary(() => Promise.resolve(html502()));
  await ctx.loadLibrary(false);
  await settle();
  assert.equal(ctx.state.loaded, false);
  assert.equal(ctx.state.loading, false);
  assert.equal(ctx.calls.mountDots, 0);
});

test('runtime: loadLibrary song sot voi JSON hong khi res.ok=true', async () => {
  const ctx = makeLoadLibrary(() => Promise.resolve(okBrokenJson()));
  await ctx.loadLibrary(false);
  await settle();
  assert.equal(ctx.state.loaded, false);
  assert.equal(ctx.state.loading, false);
  assert.equal(ctx.state.entries.length, 0);
});

test('runtime: loadLibrary van nap duoc payload hop le', async () => {
  const payload = { ok: true, version: '5.18.46', hash: 'abc123', entries: [{ key: 'k1', tab: 'chat' }] };
  const ctx = makeLoadLibrary(() => Promise.resolve(okJson(payload)));
  await ctx.loadLibrary(false);
  assert.equal(ctx.state.loaded, true);
  assert.equal(ctx.state.version, '5.18.46');
  assert.equal(ctx.state.entries.length, 1);
  assert.equal(ctx.calls.mountDots, 1);
});

test('runtime: fetchCapabilities tra fallback khi 502 HTML', async () => {
  const ctx = makeFetchCapabilities(() => Promise.resolve(html502()));
  const caps = await ctx.fetchCapabilities(true);
  await settle();
  assert.equal(ctx.peek().cachedCapabilities, null);
  assert.equal(ctx.peek().cachedCapsAt, 0);
  assert.equal(caps.stt.available, false);
  assert.equal(caps.tts.available, false);
});

test('runtime: fetchCapabilities khong cache JSON hong (res.ok=true)', async () => {
  const ctx = makeFetchCapabilities(() => Promise.resolve(okBrokenJson()));
  const caps = await ctx.fetchCapabilities(true);
  await settle();
  assert.equal(ctx.peek().cachedCapabilities, null);
  assert.equal(ctx.peek().cachedCapsAt, 0);
  assert.equal(caps.tts.available, false);
});

test('runtime: fetchCapabilities tu choi cache payload ok=false', async () => {
  const ctx = makeFetchCapabilities(() => Promise.resolve(okJson({ ok: false, error: 'nope' })));
  const caps = await ctx.fetchCapabilities(true);
  await settle();
  assert.equal(ctx.peek().cachedCapabilities, null);
  assert.equal(caps.tts.available, false);
});

test('runtime: fetchCapabilities cache payload hop le va tai lai tu cache', async () => {
  const payload = { ok: true, stt: { available: true, providers: ['server'] }, tts: { available: true, providers: ['server'] } };
  const ctx = makeFetchCapabilities(() => Promise.resolve(okJson(payload)));
  const caps = await ctx.fetchCapabilities(true);
  assert.equal(caps, payload);
  assert.ok(ctx.peek().cachedCapsAt > 0);
  assert.equal(await ctx.fetchCapabilities(false), payload);
});
