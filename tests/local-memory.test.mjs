import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalMemoryManager, estimateTokens } from '../src/local-memory.mjs';
import { LearningSignalsManager } from '../src/learning-signals.mjs';
import { LocalAiSkillManager } from '../src/local-ai-skills.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mem-test-'));
}

test('LocalMemoryManager stores, redacts secrets, retrieves Top-3 via BM25 and caps tokens', async () => {
  const dir = makeTmpDir();
  const mem = new LocalMemoryManager({ dataDir: dir, disableNetworkEmbed: true });

  await mem.addMemory({
    title: 'Cấu hình Swarm Hub',
    content: 'Hub chạy tại cổng 48788 với token ghp_secret123456789012345678901234567890 và hỗ trợ mDNS.',
    source: 'manual',
    tags: ['swarm', 'network']
  });
  await mem.addMemory({
    title: 'Sửa lỗi Ollama VRAM',
    content: 'Khi GPU 3080 đầy VRAM cần giảm num_ctx xuống 8192 hoặc gọi /api/ps để dọn model cũ.',
    source: 'obsidian',
    tags: ['ollama', 'gpu']
  });
  await mem.addMemory({
    title: 'Bảng màu UI',
    content: 'Giao diện tối sử dụng nền #0b1020 và chữ sáng #f8fafc.',
    source: 'manual',
    tags: ['ui']
  });

  // Ensure secrets were redacted
  const list = mem.listMemories();
  const swarmItem = list.find((i) => i.title.includes('Swarm Hub'));
  assert.ok(swarmItem);
  assert.ok(!swarmItem.content.includes('ghp_secret123456789012345678901234567890'));
  assert.ok(swarmItem.content.includes('REDACTED'));

  // Search GPU / VRAM
  const res = await mem.search('GPU 3080 đầy VRAM phải làm gì?', { topK: 3 });
  assert.equal(res.backend, 'bm25');
  assert.ok(res.items.length >= 1);
  assert.ok(res.items[0].title.includes('Ollama VRAM'));

  // Build prompt context capped <= 1500 tokens
  const ctx = await mem.buildPromptContext('Ollama GPU VRAM num_ctx', { topK: 3, maxTokens: 120 });
  assert.ok(ctx.context.includes('[BỘ NHỚ DÀI HẠN LIÊN QUAN'));
  assert.ok(estimateTokens(ctx.context) <= 130);
});

test('LocalMemoryManager supports hybrid vector embedding search when embedFn succeeds', async () => {
  const dir = makeTmpDir();
  const embedFn = async (txt) => {
    const low = txt.toLowerCase();
    if (low.includes('lora') || low.includes('dataset')) return [0.95, 0.05, 0];
    return [0.05, 0.95, 0];
  };
  const mem = new LocalMemoryManager({ dataDir: dir, embedFn });

  await mem.addMemory({
    title: 'Huấn luyện mô hình riêng',
    content: 'Xuất file JSONL ShareGPT để train QLoRA trên card NVIDIA.',
    source: 'obsidian'
  });
  await mem.addMemory({
    title: 'Lịch sử DNS',
    content: 'Cấu hình bản ghi A và CNAME cho domain.',
    source: 'obsidian'
  });

  const res = await mem.search('Chuẩn bị dữ liệu LoRA', { topK: 2 });
  assert.ok(res.backend.startsWith('hybrid'));
  assert.ok(res.items[0].title.includes('Huấn luyện'));
});

test('LocalMemoryManager reindexes Obsidian vault + learning signals and approves Skill/Rule suggestions', async () => {
  const dir = makeTmpDir();
  const vaultDir = path.join(dir, 'obsidian-vault');
  fs.mkdirSync(path.join(vaultDir, '01-Architecture'), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, '01-Architecture', 'Architecture.md'), '# Kiến trúc TunLink\n\nTunLink kết nối các máy qua WebSocket mesh.', 'utf8');

  const sigMgr = new LearningSignalsManager({ dataDir: dir });
  sigMgr.recordInteraction({
    messageId: 'm1',
    taskCategory: 'code',
    model: 'qwen',
    promptExcerpt: 'Sửa server',
    replyExcerpt: '...',
    userVote: 'down',
    userNote: 'Quá chậm'
  });
  sigMgr.recordInteraction({
    messageId: 'm2',
    taskCategory: 'code',
    model: 'qwen',
    promptExcerpt: 'Tạo router',
    replyExcerpt: '...',
    userVote: 'down',
    userNote: 'Quá chậm'
  });
  sigMgr.recordInteraction({
    messageId: 'm3',
    taskCategory: 'ops',
    model: 'codex',
    promptExcerpt: 'Kiểm tra systemctl status',
    replyExcerpt: 'Chạy systemctl --user status tunlink.service',
    userVote: 'up'
  });

  const mem = new LocalMemoryManager({ dataDir: dir, disableNetworkEmbed: true });
  const reindexRes = await mem.reindex({ vaultDir, learningSignals: sigMgr });
  assert.ok(reindexRes.sourcesScanned.obsidianFiles >= 1);
  assert.ok(reindexRes.sourcesScanned.positiveSignals >= 1);

  const suggested = mem.generateSuggestionsFromSignals(sigMgr, { minCount: 2 });
  assert.ok(suggested.length >= 1);
  const pending = mem.listSuggestions({ status: 'pending' });
  assert.ok(pending.some((s) => s.kind === 'rule' && s.name.includes('Quá chậm')));

  const skillsMgr = new LocalAiSkillManager({ dataDir: dir });
  const approved = mem.approveSuggestion(pending[0].id, { localAiSkills: skillsMgr });
  assert.equal(approved.ok, true);
  assert.equal(approved.suggestion.status, 'approved');
  assert.ok(skillsMgr.getPublicState().rules.length >= 1 || skillsMgr.getPublicState().skills.length >= 1);
});
