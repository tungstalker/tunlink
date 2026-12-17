import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_JS = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const START = 'window.deleteCloudChannel = async function';
const END = 'window.inspectGitHubRepos';

async function readHandler() {
  const src = await readFile(APP_JS, 'utf8');
  const start = src.indexOf(START);
  assert.notEqual(start, -1, 'missing window.deleteCloudChannel in public/app.js');
  const end = src.indexOf(END, start);
  assert.notEqual(end, -1, 'missing window.inspectGitHubRepos marker after deleteCloudChannel');
  return src.slice(start, end);
}

test('deleteCloudChannel wraps fetch in try/catch', async () => {
  const handlerSrc = await readHandler();
  assert.match(handlerSrc, /try\s*\{/);
  assert.match(handlerSrc, /\}\s*catch\s*\(err\)\s*\{/);
  assert.ok(handlerSrc.includes('err?.message'), 'catch must surface err?.message');
});

test('deleteCloudChannel uses safeReadJson instead of raw res.json()', async () => {
  const handlerSrc = await readHandler();
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'must parse via safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'must not call await res.json()');
});

test('deleteCloudChannel checks res.ok && data and shows data?.error', async () => {
  const handlerSrc = await readHandler();
  assert.ok(handlerSrc.includes('res.ok && data'), 'must guard on res.ok && data');
  assert.ok(handlerSrc.includes('data?.error'), 'must fall back to data?.error');
});
