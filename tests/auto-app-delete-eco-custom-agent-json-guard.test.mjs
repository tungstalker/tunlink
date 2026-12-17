import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no eval, no new Function, no vm, no process.cwd().
const appPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = 'window.deleteEcoCustomAgent = async function';
const END = "document.getElementById('eco-dispatch-form')";

test('deleteEcoCustomAgent guards JSON parsing with safeReadJson + try/catch', () => {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'handler window.deleteEcoCustomAgent must exist in public/app.js');

  const end = src.indexOf(END, start);
  assert.ok(end > start, "anchor document.getElementById('eco-dispatch-form') must appear after the handler");

  const handlerSrc = src.slice(start, end);

  assert.match(handlerSrc, /try\s*\{/, 'handler must wrap the network call in try {');
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'must parse the response with await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'must not call raw await res.json()');
  assert.ok(handlerSrc.includes('res.ok && data'), 'must check res.ok && data before mutating mesh state');
  assert.ok(handlerSrc.includes('data?.error'), 'must surface data?.error when the delete fails');
  assert.match(handlerSrc, /\}\s*catch\s*\(err\)\s*\{/, 'must have a } catch (err) { block');
  assert.ok(handlerSrc.includes('err?.message'), 'must surface err?.message inside the catch block');

  // Behaviour that must be preserved.
  assert.ok(handlerSrc.includes("confirm('Xóa Agent tùy chỉnh này?')"), 'confirm guard must be preserved');
  assert.ok(handlerSrc.includes('encodeURIComponent(id)'), 'must keep encodeURIComponent(id) in the URL');
  assert.ok(handlerSrc.includes("method: 'DELETE'"), 'must still issue a DELETE request');
  assert.ok(handlerSrc.includes("lastEcoFp = '';"), 'must still reset lastEcoFp on success');
  assert.ok(handlerSrc.includes('renderEcosystemPanel();'), 'must still re-render the ecosystem panel');
  assert.ok(handlerSrc.includes('showToast('), 'must still report status via showToast');
});
