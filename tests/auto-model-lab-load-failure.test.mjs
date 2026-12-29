import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const REAL_ERR =
  'Benchmark model "hf.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF:Q8_0" lỗi (HTTP 500: {"error":"llama-server process has terminated: exit status 1: error loading model: illegal split file idx: 1 (file: /mnt/Games_NVMe/LocalAIModel/blobs/sha256-537fac733dd303202d4d13e517fd27eb0726b4e6452a45ae6540fa5db067ba)"})';

let mod = null;
try {
  mod = await import('../src/model-lab.mjs');
} catch {
  mod = null;
}
const runIfImportable = mod ? test : test.skip;

test('model-lab.mjs export classifyModelLoadFailure', async () => {
  const src = await fs.readFile(path.join(root, 'src/model-lab.mjs'), 'utf8');
  assert.match(src, /export function classifyModelLoadFailure/);
  if (mod) assert.equal(typeof mod.classifyModelLoadFailure, 'function');
});

runIfImportable('nhận diện GGUF split hỏng là lỗi nghiêm trọng + model corrupt', () => {
  const diag = mod.classifyModelLoadFailure(REAL_ERR, 'hf.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF:Q8_0');
  assert.equal(diag.fatal, true);
  assert.equal(diag.code, 'ILLEGAL_SPLIT_FILE');
  assert.equal(diag.corruptModel, true);
  assert.ok(diag.hint.length > 0);
  assert.equal(diag.details.model, 'hf.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF:Q8_0');
});

runIfImportable('phân biệt lỗi hết VRAM (không phải model hỏng)', () => {
  const diag = mod.classifyModelLoadFailure('cudaMalloc failed: out of memory', 'x');
  assert.equal(diag.fatal, true);
  assert.equal(diag.code, 'INSUFFICIENT_MEMORY');
  assert.equal(diag.corruptModel, false);
});

runIfImportable('lỗi thường không bị gắn cờ fatal', () => {
  const diag = mod.classifyModelLoadFailure('connect ECONNREFUSED 127.0.0.1:11434', 'x');
  assert.equal(diag.fatal, false);
  assert.equal(diag.code, 'BENCHMARK_FAILED');
  assert.equal(diag.corruptModel, false);
});

test('runLocalBenchmark ném lỗi có cấu trúc khi model hỏng', async () => {
  const src = await fs.readFile(path.join(root, 'src/model-lab.mjs'), 'utf8');
  assert.match(src, /err\.corruptModel = Boolean\(diag\.corruptModel\)/);
  assert.match(src, /classifyModelLoadFailure\(err\.message, targetModel\)\.fatal\) break;/);
});

test('peer endpoint trả 422 + corruptModel thay vì 500 thô', async () => {
  const serverSrc = await fs.readFile(path.join(root, 'src/server.mjs'), 'utf8');
  const modelLabRouteSrc = await fs.readFile(path.join(root, 'src/routes/peer-ai-modellab-routes.mjs'), 'utf8');
  const idx = modelLabRouteSrc.indexOf("'/api/peer-ai/model-lab/benchmark-local'");
  assert.ok(idx > 0, 'không tìm thấy endpoint benchmark-local');
  const block = modelLabRouteSrc.slice(idx, idx + 3000);
  assert.match(block, /classifyModelLoadFailure/);
  assert.match(block, /corruptModel/);
  assert.match(block, /fatal \? 422 : 500/);
  assert.match(serverSrc, /import \{[^}]*classifyModelLoadFailure[^}]*\} from '\.\/model-lab\.mjs'/);
});
