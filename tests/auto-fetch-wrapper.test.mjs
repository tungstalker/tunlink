import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('public/app.js does not call undefined robustFetch or fetchWithRetry', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.equal(/\brobustFetch\s*\(/.test(src), false, 'Found undefined robustFetch() call in public/app.js');
  assert.equal(/\bfetchWithRetry\s*\(/.test(src), false, 'Found undefined fetchWithRetry() call in public/app.js');
  assert.ok(src.includes("fetch(`/${focused.slot}/api/node/settings-snapshot`)"));
  assert.ok(src.includes("fetch(endpoint, { mode: 'cors', cache: 'no-store', signal: ctrl.signal })"));
});

test('src/self-evolve.mjs guards against fake placeholder regression tests', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'self-evolve.mjs'), 'utf8');
  assert.ok(src.includes('placeholder test'));
});
