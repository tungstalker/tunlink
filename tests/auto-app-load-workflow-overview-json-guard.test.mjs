import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = join(HERE, '..', 'public', 'app.js');

const START_MARK = 'async function loadWorkflowOverview(';
const END_MARK = 'function getSelectedWorkflowProfile()';

function readLoadWorkflowOverviewSlice() {
  const src = readFileSync(APP_JS, 'utf8');
  const start = src.indexOf(START_MARK);
  assert.ok(start >= 0, 'missing "async function loadWorkflowOverview(" in public/app.js');
  const end = src.indexOf(END_MARK, start + START_MARK.length);
  assert.ok(end > start, 'missing "function getSelectedWorkflowProfile()" anchor after loadWorkflowOverview');
  return src.slice(start, end);
}

test('loadWorkflowOverview parses overview JSON through safeReadJson guard', () => {
  const slice = readLoadWorkflowOverviewSlice();
  assert.ok(slice.includes('const data = await safeReadJson(res);'), 'expected "const data = await safeReadJson(res);"');
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res)');
  assert.ok(slice.includes('if (!data) return;'), 'expected null guard "if (!data) return;"');
  assert.ok(slice.includes('wfOverviewData = data'), 'expected assignment from guarded data');
  assert.ok(slice.includes('renderWorkflowTab()'), 'expected renderWorkflowTab() call');
  assert.ok(slice.includes('refreshWorkflowReadinessPill()'), 'expected refreshWorkflowReadinessPill() call');
});

test('loadWorkflowOverview keeps guarded parse before assignment and render', () => {
  const slice = readLoadWorkflowOverviewSlice();
  const iParse = slice.indexOf('safeReadJson(res)');
  const iGuard = slice.indexOf('if (!data) return;');
  const iAssign = slice.indexOf('wfOverviewData = data');
  const iRender = slice.indexOf('renderWorkflowTab()');
  assert.ok(iParse >= 0, 'safeReadJson(res) not found');
  assert.ok(iGuard > iParse, 'null guard must follow safeReadJson(res)');
  assert.ok(iAssign > iGuard, 'wfOverviewData = data must follow the null guard');
  assert.ok(iRender > iAssign, 'renderWorkflowTab() must follow the assignment');
});

test('loadWorkflowOverview has no bare await res.json()', () => {
  const slice = readLoadWorkflowOverviewSlice();
  assert.equal(slice.includes('await res.json()'), false, 'bare "await res.json()" must be removed from loadWorkflowOverview');
  assert.equal(/await\s+res\.json\s*\(\s*\)/.test(slice), false, 'no res.json() call is allowed inside loadWorkflowOverview');
});
