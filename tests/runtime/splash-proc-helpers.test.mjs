import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readJsonSafe,
  writeJsonSafe,
  sleepMs,
  sanitizeCachedEngine,
  buildEngineSpawnArgs,
  probeEngineReady,
  stopManagedChildEntry,
  captureStderrTail,
  classifySpawnError,
  getSavedPortOverrides,
  ALLOWED_MANAGED_ENGINES,
  SAFE_MEMORY_RE
} from '../../src/runtime/splash-proc-helpers.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

test('splash-proc-helpers: ALLOWED_MANAGED_ENGINES and SAFE_MEMORY_RE', () => {
  assert.ok(ALLOWED_MANAGED_ENGINES.has('splash'));
  assert.ok(ALLOWED_MANAGED_ENGINES.has('omlx'));
  assert.ok(ALLOWED_MANAGED_ENGINES.has('ollama'));
  assert.ok(SAFE_MEMORY_RE.test('4GB'));
  assert.ok(SAFE_MEMORY_RE.test('512MB'));
  assert.ok(SAFE_MEMORY_RE.test('2G'));
  assert.strictEqual(SAFE_MEMORY_RE.test('invalid-memory'), false);
});

test('splash-proc-helpers: buildEngineSpawnArgs for splash', () => {
  const args = buildEngineSpawnArgs({
    engine: 'splash',
    model: 'test-model',
    port: 8080,
    apiKey: 'dummy-key',
    persistentCache: true,
    maxMemory: '2GB'
  });
  assert.ok(Array.isArray(args));
  assert.ok(args.includes('serve'));
  assert.ok(args.includes('test-model'));
  assert.ok(args.includes('8080'));
  assert.ok(args.includes('--api-key'));
  assert.ok(args.includes('--persistent-cache'));
  assert.ok(args.includes('--max-memory'));
  assert.ok(args.includes('--no-webui'));
});

test('splash-proc-helpers: buildEngineSpawnArgs for omlx and ollama', () => {
  const omlxArgs = buildEngineSpawnArgs({
    engine: 'omlx',
    model: 'omlx-model',
    port: 9090,
    apiKey: 'key2'
  });
  assert.ok(omlxArgs.includes('serve'));
  assert.ok(omlxArgs.includes('omlx-model'));

  const ollamaArgs = buildEngineSpawnArgs({ engine: 'ollama' });
  assert.deepEqual(ollamaArgs, ['serve']);

  assert.throws(() => {
    buildEngineSpawnArgs({ engine: 'unknown-engine' });
  }, /Engine không hỗ trợ spawn/);
});

test('splash-proc-helpers: classifySpawnError', () => {
  const errNoent = { code: 'ENOENT', path: '/bin/missing' };
  const res1 = classifySpawnError(errNoent);
  assert.strictEqual(res1.code, 'ENOENT');

  const errEacc = { code: 'EACCES', message: 'denied' };
  const res2 = classifySpawnError(errEacc);
  assert.strictEqual(res2.code, 'EACCES');

  const res3 = classifySpawnError(null);
  assert.strictEqual(res3.code, 'UNKNOWN');
});

test('splash-proc-helpers: getSavedPortOverrides', () => {
  const persisted = {
    engines: {
      splash: { port: 8000 },
      omlx: { port: 'invalid' },
      ollama: { port: 11434 },
      custom: { port: 9999 }
    }
  };
  const ports = getSavedPortOverrides(persisted);
  assert.strictEqual(ports.splash, 8000);
  assert.strictEqual(ports.ollama, 11434);
  assert.strictEqual(ports.omlx, undefined);
  assert.strictEqual(ports.custom, undefined);
});

test('splash-proc-helpers: readJsonSafe & writeJsonSafe roundtrip', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-test-'));
  const testFile = path.join(tmpDir, 'state.json');

  assert.deepEqual(readJsonSafe(testFile), {});

  const payload = { active: true, count: 42 };
  writeJsonSafe(testFile, payload);

  const loaded = readJsonSafe(testFile);
  assert.deepEqual(loaded, payload);

  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}
});

test('splash-proc-helpers: stopManagedChildEntry with unmanaged entry', async () => {
  const res = await stopManagedChildEntry({ managed: false });
  assert.strictEqual(res.stopped, false);
  assert.strictEqual(res.reason, 'not_managed');
});
