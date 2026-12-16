import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyOllamaLoadFailure,
  noteModelLoadFailure,
  getModelLoadFailure,
  clearModelLoadFailure
} from '../src/ai-models.mjs';

const INCIDENT = 'Không nạp được model "hf.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF:Q8_0": {"error":"llama-server process has terminated: exit status 1: error loading model: illegal split file idx: 1 (file: /mnt/Games_NVMe/LocalAIModel/blobs/sha256-537fac733dd303202d4d13e517fd27eb0726b4e645)"}';

test('classifyOllamaLoadFailure: blob GGUF hỏng -> MODEL_BLOB_CORRUPT, không retry, 422', () => {
  const info = classifyOllamaLoadFailure(INCIDENT, {
    model: 'hf.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF:Q8_0'
  });
  assert.ok(info, 'phải phân loại được lỗi sự cố');
  assert.equal(info.code, 'MODEL_BLOB_CORRUPT');
  assert.equal(info.retryable, false);
  assert.equal(info.statusCode, 422);
  assert.match(info.hint, /pull lại/i);
});

test('classifyOllamaLoadFailure: hết VRAM -> INSUFFICIENT_MEMORY', () => {
  const info = classifyOllamaLoadFailure('cudaMalloc failed: out of memory', { model: 'qwen3:8b' });
  assert.equal(info && info.code, 'INSUFFICIENT_MEMORY');
  assert.equal(info.statusCode, 422);
});

test('classifyOllamaLoadFailure: llama-server sập không rõ nguyên nhân -> LLAMA_SERVER_CRASH', () => {
  const info = classifyOllamaLoadFailure('llama-server process has terminated: exit status 1');
  assert.equal(info && info.code, 'LLAMA_SERVER_CRASH');
});

test('classifyOllamaLoadFailure: lỗi lạ/rỗng trả về null (giữ hành vi cũ)', () => {
  assert.equal(classifyOllamaLoadFailure('socket hang up'), null);
  assert.equal(classifyOllamaLoadFailure(''), null);
  assert.equal(classifyOllamaLoadFailure(null), null);
});

test('failure cache: note -> get -> clear (chặn nạp lại model hỏng)', () => {
  const name = 'regression-broken-model:latest';
  clearModelLoadFailure(name);
  assert.equal(getModelLoadFailure(name), null);

  const info = classifyOllamaLoadFailure(INCIDENT, { model: name });
  noteModelLoadFailure(name, info);

  const rec = getModelLoadFailure(name);
  assert.ok(rec, 'phải ghi nhận được trạng thái thất bại');
  assert.equal(rec.code, 'MODEL_BLOB_CORRUPT');
  assert.equal(rec.retryable, false);

  assert.equal(clearModelLoadFailure(name), true);
  assert.equal(getModelLoadFailure(name), null);
});
