import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const {
  parseDirectOllamaPullIntent,
  isCliOrShellFailoverEligible
} = await import('../src/swarm.mjs');

const ROOT_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

describe('Swarm Seamless Failover & Pull Intent Guards', () => {
  it('parseDirectOllamaPullIntent does NOT misclassify feature specs or Skill/Rule as Hugging Face repos', () => {
    const gd1 = `Triển khai Giai đoạn 1 của lộ trình TunLink Tự Phát Triển: Xây dựng tầng thu thập tín hiệu học.
1. Tạo module src/learning-signals.mjs
2. Tích hợp backend trong src/server.mjs & src/swarm.mjs
3. Thêm nút 👍/👎 và ghi/đọc JSONL`;
    assert.equal(parseDirectOllamaPullIntent(gd1), null);

    const gd3 = `Triển khai Giai đoạn 3/5: Bộ nhớ Dài hạn Local RAG & Tự Đúc Skill/Rule.
1. Gọi Ollama /api/embed (nomic-embed-text hoặc bge-m3).
2. Tải dữ liệu vào data/memory-index.json và duyệt Skill/Rule.`;
    assert.equal(parseDirectOllamaPullIntent(gd3), null);

    const gd5 = 'Xuất dataset JSONL và nạp model tunlink-custom:v1 qua Modelfile cho Ollama, tránh tỷ lệ lỗi 1/5 hay 3/5.';
    assert.equal(parseDirectOllamaPullIntent(gd5), null);
  });

  it('parseDirectOllamaPullIntent still captures real Hugging Face & Ollama model pull commands', () => {
    const hf = parseDirectOllamaPullIntent('tải hf.co/bartowski/Qwen4-35B-A3B-GGUF:IQ2_XS vào ollama');
    assert.equal(hf?.matched, true);
    assert.equal(hf?.rawRef, 'hf.co/bartowski/Qwen4-35B-A3B-GGUF:IQ2_XS');
    assert.equal(hf?.isHuggingFace, true);

    const bare = parseDirectOllamaPullIntent('tải ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF cho ollama');
    assert.equal(bare?.matched, true);
    assert.equal(bare?.rawRef, 'ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF');
    assert.equal(bare?.isHuggingFace, true);

    const ollamaPull = parseDirectOllamaPullIntent('ollama pull qwen3:8b');
    assert.equal(ollamaPull?.matched, true);
    assert.equal(ollamaPull?.rawRef, 'qwen3:8b');
    assert.equal(ollamaPull?.isHuggingFace, false);
  });

  it('isCliOrShellFailoverEligible flags unauthenticated/broken CLI & shell outputs for seamless Local AI failover', () => {
    assert.equal(isCliOrShellFailoverEligible('local-ai', { ok: false, output: 'timeout' }), false);
    assert.equal(isCliOrShellFailoverEligible('claude', { ok: false, output: 'Not logged in · Please run /login' }), true);
    assert.equal(isCliOrShellFailoverEligible('agy', { ok: true, output: 'Error: authentication required' }), true);
    assert.equal(isCliOrShellFailoverEligible('gemini', { ok: true, output: 'Approval mode overridden because folder is not trusted' }), true);
    assert.equal(isCliOrShellFailoverEligible('shell', { ok: true, output: '/bin/sh: 1: Release: not found\nSyntax error' }), true);
    assert.equal(isCliOrShellFailoverEligible('claude', { ok: true, output: 'Đã tạo xong file src/test.mjs và chạy test pass' }), false);
  });

  it('src/swarm.mjs enforces preferLocalOnly planner guidance & CLI->Local AI failover', () => {
    const src = fs.readFileSync(path.join(ROOT_DIR, 'src/swarm.mjs'), 'utf8');
    assert.ok(src.includes('const preferLocalOnly ='));
    assert.ok(src.includes('isCliOrShellFailoverEligible(sub.engine, workerRes)'));
    assert.ok(src.includes('tự chuyển liền mạch sang Local AI'));
  });
});
