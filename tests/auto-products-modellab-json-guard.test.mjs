'use strict';

/**
 * ISS-95e46afa - Regression test cho lop bao ve parse JSON + network try/catch
 * o public/products.js (refreshOverview) va public/model-lab.js (refreshDatasetAndLora).
 *
 * LUU Y: KHONG dung new Function, KHONG nap DOM handler vao Node.
 *   (A) Static assertions doc source code.
 *   (B) Unit simulation voi Response gia co .json() reject (proxy 502/504 tra HTML).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRODUCTS_SRC = readFileSync(path.join(ROOT, 'public', 'products.js'), 'utf8');
const MODEL_LAB_SRC = readFileSync(path.join(ROOT, 'public', 'model-lab.js'), 'utf8');

function sliceFunction(src, signature) {
  const start = src.indexOf(signature);
  assert.notEqual(start, -1, 'Thieu ham: ' + signature);
  const end = src.indexOf('\n  }\n', start);
  assert.notEqual(end, -1, 'Khong tim thay dau dong ham: ' + signature);
  return src.slice(start, end + 5);
}

const productsFn = sliceFunction(PRODUCTS_SRC, 'async function refreshOverview()');
const modelLabFn = sliceFunction(MODEL_LAB_SRC, 'async function refreshDatasetAndLora()');

// =========================================================================
// (A) Static assertions
// =========================================================================

test('products.js: refreshOverview bao Promise.all trong try/catch va return som', () => {
  const tryIdx = productsFn.indexOf('try {');
  const allIdx = productsFn.indexOf('Promise.all([');
  assert.notEqual(tryIdx, -1, 'Thieu "try {"');
  assert.notEqual(allIdx, -1, 'Thieu "Promise.all(["');
  assert.ok(tryIdx < allIdx, 'Promise.all phai nam ben trong try');
  assert.match(productsFn, /catch\s*(\([^)]*\))?\s*\{\s*return;\s*\}/);
});

test('products.js: khong con .json() tran - phai co .catch(() => null)', () => {
  assert.doesNotMatch(productsFn, /(?:ovRes|mfRes)\.json\(\)(?!\.catch)/);
  assert.match(productsFn, /ovRes\.json\(\)\.catch\(\(\)\s*=>\s*null\)/);
  assert.match(productsFn, /mfRes\.json\(\)\.catch\(\(\)\s*=>\s*null\)/);
});

test('products.js: chi gan state khi payload la object hop le', () => {
  assert.match(productsFn, /if\s*\(ov\s*&&\s*typeof ov === 'object'\)\s*overviewState = ov;/);
  assert.match(productsFn, /if\s*\(mf\s*&&\s*typeof mf === 'object'\)\s*mcpManifest = mf;/);
});

test('products.js: van goi render sau khi parse xong', () => {
  assert.match(productsFn, /populateNodeSelects\(\);/);
  assert.match(productsFn, /renderLauncher\(\);/);
});

test('model-lab.js: ca 2 endpoint dung .json().catch(() => null)', () => {
  assert.match(modelLabFn, /dsRes\.json\(\)\.catch\(\(\)\s*=>\s*null\)/);
  assert.match(modelLabFn, /loraRes\.json\(\)\.catch\(\(\)\s*=>\s*null\)/);
  assert.doesNotMatch(modelLabFn, /(?:dsRes|loraRes)\.json\(\)(?!\.catch)/);
});

test('model-lab.js: kiem tra typeof object truoc khi render ds va lora', () => {
  assert.match(modelLabFn, /typeof ds === 'object'/);
  assert.match(modelLabFn, /typeof lora === 'object'/);
});

test('model-lab.js: van giu try/catch cho loi mang', () => {
  assert.match(modelLabFn, /try\s*\{/);
  assert.match(modelLabFn, /catch/);
});

// =========================================================================
// (B) Unit simulation (khong DOM, khong new Function)
// =========================================================================

function makeResponse({ ok = true, body = null, rejectJson = false } = {}) {
  return {
    ok,
    json() {
      if (rejectJson) {
        return Promise.reject(new SyntaxError('Unexpected token < in JSON at position 0'));
      }
      return Promise.resolve(body);
    }
  };
}

function makeNetworkFailure() {
  return Promise.reject(new TypeError('Failed to fetch'));
}

// Mo phong dung logic lop bao ve trong products.js refreshOverview
async function simulateProductsGuard(ovFetch, mfFetch) {
  let overviewState = { marker: 'overview-default' };
  let mcpManifest = { marker: 'manifest-default' };
  try {
    const [ovRes, mfRes] = await Promise.all([ovFetch(), mfFetch()]);
    const ov = ovRes.ok ? await ovRes.json().catch(() => null) : null;
    const mf = mfRes.ok ? await mfRes.json().catch(() => null) : null;
    if (ov && typeof ov === 'object') overviewState = ov;
    if (mf && typeof mf === 'object') mcpManifest = mf;
  } catch {
    return { aborted: true, overviewState, mcpManifest };
  }
  return { aborted: false, overviewState, mcpManifest };
}

// Mo phong dung logic lop bao ve trong model-lab.js refreshDatasetAndLora
async function simulateModelLabGuard(dsRes, loraRes) {
  const ds = dsRes.ok ? await dsRes.json().catch(() => null) : null;
  const lora = loraRes.ok ? await loraRes.json().catch(() => null) : null;
  const safeDs = ds && typeof ds === 'object' ? ds : null;
  const safeLora = lora && typeof lora === 'object' ? lora : null;
  return {
    renderDataset: Boolean(safeDs),
    renderLora: Boolean(safeLora),
    ds: safeDs,
    lora: safeLora
  };
}

test('products: proxy 502 tra HTML lam .json() reject -> khong throw, state nguyen van', async () => {
  const res = await simulateProductsGuard(
    () => makeResponse({ ok: true, rejectJson: true }),
    () => makeResponse({ ok: true, rejectJson: true })
  );
  assert.equal(res.aborted, false);
  assert.deepEqual(res.overviewState, { marker: 'overview-default' });
  assert.deepEqual(res.mcpManifest, { marker: 'manifest-default' });
});

test('products: fetch reject (mat mang) -> try/catch bat va return som', async () => {
  const res = await simulateProductsGuard(makeNetworkFailure, makeNetworkFailure);
  assert.equal(res.aborted, true);
});

test('products: payload hop le van duoc ap dung', async () => {
  const res = await simulateProductsGuard(
    () => makeResponse({ body: { appVersion: '1.2.3', nodes: [] } }),
    () => makeResponse({ body: { tools: [{ name: 'a' }] } })
  );
  assert.equal(res.aborted, false);
  assert.equal(res.overviewState.appVersion, '1.2.3');
  assert.equal(res.mcpManifest.tools.length, 1);
});

test('products: 200 nhung body khong phai object (string/null) -> bo qua, khong gan', async () => {
  const res = await simulateProductsGuard(
    () => makeResponse({ body: '<html>502 Bad Gateway</html>' }),
    () => makeResponse({ body: null })
  );
  assert.deepEqual(res.overviewState, { marker: 'overview-default' });
  assert.deepEqual(res.mcpManifest, { marker: 'manifest-default' });
});

test('model-lab: /api/dataset/state hong parse KHONG lam rung /api/lora/state', async () => {
  const res = await simulateModelLabGuard(
    makeResponse({ ok: true, rejectJson: true }),
    makeResponse({ body: { gpu: { available: true, ready: true, utilPct: 42 }, jobs: [] } })
  );
  assert.equal(res.renderDataset, false);
  assert.equal(res.renderLora, true);
  assert.equal(res.lora.gpu.utilPct, 42);
});

test('model-lab: ca 2 endpoint tra HTML 502 -> khong throw, khong render gi', async () => {
  const res = await simulateModelLabGuard(
    makeResponse({ ok: true, rejectJson: true }),
    makeResponse({ ok: true, rejectJson: true })
  );
  assert.equal(res.renderDataset, false);
  assert.equal(res.renderLora, false);
});

test('model-lab: response khong ok (504) -> null, khong goi .json()', async () => {
  let called = false;
  const res = await simulateModelLabGuard(
    { ok: false, json() { called = true; return Promise.resolve({}); } },
    makeResponse({ body: { jobs: [] } })
  );
  assert.equal(called, false);
  assert.equal(res.renderDataset, false);
  assert.equal(res.renderLora, true);
});
