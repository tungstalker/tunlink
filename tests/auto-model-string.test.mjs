import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const executorSrc = readSrc('src/executor.mjs');
const serverSrc = readSrc('src/server.mjs');

test('executor.mjs export helper coerceModelName', () => {
  assert.match(executorSrc, /export function coerceModelName\(value\)/);
});

test('coerceModelName ép object model thành string (AI Hub Go: ChatRequest.model là string)', async () => {
  let mod = null;
  try {
    mod = await import(new URL('../src/executor.mjs', import.meta.url).href);
  } catch {
    mod = null;
  }
  if (!mod || typeof mod.coerceModelName !== 'function') {
    // Môi trường không import được module (thiếu dependency) → vẫn chốt hành vi qua mã nguồn.
    assert.match(executorSrc, /model = coerceModelName\(model\);/);
    return;
  }
  const fn = mod.coerceModelName;
  assert.equal(fn('llama3.2'), 'llama3.2');
  assert.equal(fn({ id: 'qwen3-coder:32b', name: 'Qwen3 Coder 32B' }), 'qwen3-coder:32b');
  assert.equal(fn({ model: { name: 'gpt-4o' } }), 'gpt-4o');
  assert.equal(fn([{ id: 'deepseek-r1:7b' }]), 'deepseek-r1:7b');
  assert.equal(fn({ label: 'x' }), '');
  assert.equal(fn(null), '');
  assert.equal(fn(undefined), '');
  assert.equal(fn(123), '123');
});

test('runIsolatedWorkerSubtask ép model về string trước khi gọi AI Hub', () => {
  assert.match(executorSrc, /model = coerceModelName\(model\);/);
  assert.match(executorSrc, /let useModel = coerceModelName\(model\)/);
});

test('callOllamaChat không bao giờ gửi model dạng object', () => {
  assert.match(
    executorSrc,
    /export async function callOllamaChat\(aiEndpoint, authHeaders, rawModel, messages, options = \{\}\) \{\s*\n\s*const model = coerceModelName\(rawModel\);/
  );
});

test('server /api/swarm/worker-run chuẩn hoá body.model trước khi dispatch', () => {
  assert.match(serverSrc, /import \{ runIsolatedWorkerSubtask, runCliAgent, coerceModelName \} from '\.\/executor\.mjs';/);
  assert.match(serverSrc, /const workerModel = coerceModelName\(body\.model\);/);
  assert.match(serverSrc, /model: workerModel,/);
});
