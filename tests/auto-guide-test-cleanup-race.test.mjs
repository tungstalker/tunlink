import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const GUIDE_TEST_PATH = path.resolve(__dirname, 'guide.test.mjs');

function readGuideTest() {
  return fs.readFileSync(GUIDE_TEST_PATH, 'utf8');
}

test('guide.test.mjs: teardown hook is async and waits for child exit', () => {
  const src = readGuideTest();
  assert.ok(src.includes("t.after(async () =>"), 'teardown must be an async hook');
  assert.ok(src.includes("child.once('exit'"), 'teardown must wait for the child exit event');
  assert.ok(src.includes("child.exitCode !== null"), 'teardown must short-circuit when the child already exited');
  assert.ok(src.includes("clearTimeout(timer)"), 'teardown must clear the fallback timer');
});

test('guide.test.mjs: rmSync uses retry options to avoid ENOTEMPTY', () => {
  const src = readGuideTest();
  assert.ok(src.includes("maxRetries: 10"), 'rmSync must pass maxRetries');
  assert.ok(src.includes("retryDelay: 100"), 'rmSync must pass retryDelay');
});

test('guide.test.mjs: teardown order is kill -> wait exit -> rmSync', () => {
  const src = readGuideTest();
  const killIdx = src.indexOf("child.kill('SIGTERM')");
  const exitIdx = src.indexOf("child.once('exit'");
  const rmIdx = src.indexOf('fs.rmSync(dir');
  assert.ok(killIdx !== -1, 'SIGTERM kill must still be present');
  assert.ok(exitIdx !== -1, 'exit wait must be present');
  assert.ok(rmIdx !== -1, 'rmSync cleanup must still be present');
  assert.ok(killIdx < exitIdx, 'exit wait must come after SIGTERM');
  assert.ok(exitIdx < rmIdx, 'rmSync must run only after the child exits');
  assert.equal(src.includes('t.after(() => {'), false, 'racy synchronous teardown must be removed');
});
