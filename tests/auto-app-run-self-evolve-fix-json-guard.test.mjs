import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const APP_JS = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(APP_JS, 'utf8');

const START = 'window.runSelfEvolveFix = async function';

function sliceHandler(text) {
  const i = text.indexOf(START);
  assert.notEqual(i, -1, 'window.runSelfEvolveFix handler must exist in public/app.js');
  let depth = 0;
  let seenOpen = false;
  for (let j = i; j < text.length; j += 1) {
    const ch = text[j];
    if (ch === '{') {
      depth += 1;
      seenOpen = true;
    } else if (ch === '}') {
      depth -= 1;
      if (seenOpen && depth === 0) return text.slice(i, j + 1);
    }
  }
  throw new Error('window.runSelfEvolveFix handler body is not closed');
}

const handler = sliceHandler(src);

test('runSelfEvolveFix parses the response with safeReadJson instead of raw res.json()', () => {
  assert.match(handler, /await\s+safeReadJson\(\s*res\s*\)/, 'handler must use safeReadJson(res)');
  assert.doesNotMatch(handler, /await\s+res\.json\(\)/, 'handler must not call res.json() directly');
});

test('runSelfEvolveFix wraps fetch + JSON parsing in try/catch', () => {
  const tryIdx = handler.indexOf('try {');
  const catchIdx = handler.search(/catch\s*\(\s*err\s*\)\s*\{/);
  const fetchIdx = handler.indexOf(`fetch('/api/evolve/fix'`);
  assert.ok(tryIdx !== -1, 'handler must contain a try block');
  assert.ok(catchIdx !== -1, 'handler must contain a catch (err) block');
  assert.ok(fetchIdx > tryIdx, 'fetch must be inside the try block');
  assert.ok(catchIdx > fetchIdx, 'catch must come after the fetch call');
});

test('runSelfEvolveFix tolerates null / invalid JSON payloads', () => {
  assert.match(handler, /data\?\.selfEvolve/, 'mesh update must use data?.selfEvolve');
  assert.match(handler, /res\.ok\s*&&\s*data\?\.ok/, 'success branch must use data?.ok');
  assert.match(handler, /data\?\.error/, 'error toast must use data?.error');
  assert.match(handler, /data\?\.message/, 'error toast must use data?.message');
});

test('runSelfEvolveFix shows a friendly toast when the request throws', () => {
  assert.match(
    handler,
    /showToast\(`❌ Lỗi Self-Evolve: \$\{err\?\.message \|\| 'Chưa tự sửa được sự cố này'\}`\)/,
    'catch block must surface a user-friendly toast'
  );
});

test('runSelfEvolveFix keeps its original request contract and success toasts', () => {
  assert.match(handler, /method:\s*'POST'/);
  assert.match(handler, /'Content-Type':\s*'application\/json'/);
  assert.match(handler, /JSON\.stringify\(\{\s*issueId,\s*autoPublish,\s*mode\s*\}\)/);
  assert.match(handler, /mode === 'review'/);
  assert.match(handler, /data\.awaitingReview/);
  assert.match(handler, /data\.issue\?\.publishedCommit/);
  assert.match(handler, /renderSelfEvolve\(\)/);
});

test('safeReadJson helper is available in public/app.js', () => {
  assert.match(
    src,
    /(?:async\s+)?function\s+safeReadJson|safeReadJson\s*=\s*(?:async\s*)?(?:\(|function|res)/,
    'safeReadJson must be defined in public/app.js'
  );
});

test('window.runSelfEvolveFix is declared exactly once', () => {
  const count = src.split(START).length - 1;
  assert.equal(count, 1, 'window.runSelfEvolveFix must be declared exactly once');
});
