import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('POST /api/update/broadcast defaults to staggered rolling updates instead of simultaneous full-cluster restart', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');
  const start = serverJs.indexOf("pathname === '/api/update/broadcast'");
  assert.ok(start > 0);
  const block = serverJs.slice(start, start + 3600);
  assert.match(block, /const rolling = body\?\.rolling !== false/);
  assert.match(block, /maxConcurrent/);
  assert.match(block, /staggerMs/);
  assert.match(block, /for \(let i = 0; i < nodes\.length; i \+= maxConcurrent\)/);
  assert.doesNotMatch(block, /await Promise\.all\(tasks\)/);
});

test('model-lab.css guards against long model/node text overflow', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public/model-lab.css'), 'utf8');
  assert.match(css, /overflow-wrap:\s*anywhere/i);
});
