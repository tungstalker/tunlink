import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { SwarmOrchestrator } from '../src/swarm.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SWARM_SRC = path.join(ROOT_DIR, 'src', 'swarm.mjs');

function makeOrch(extra = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-fast-opt-'));
  const orch = new SwarmOrchestrator({
    dataDir: tmpDir,
    getConfig: () => ({ nodeId: 'n1', nodeName: 'Ubuntu-Main', activeModel: 'qwen3:8b' }),
    getLinkedNodes: async () => [],
    resolveTarget: () => ({ isSelf: true }),
    peerAuthHeaders: () => ({}),
    ...extra
  });
  return { orch, tmpDir };
}

test('budgeted optional sources (getToolsStatus) never block a chat turn on a cold cache', async () => {
  const { orch, tmpDir } = makeOrch({
    getToolsStatus: async () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, tools: [] }), 400))
  });
  try {
    const startedAt = Date.now();
    const res = await orch.getToolsStatus();
    const elapsed = Date.now() - startedAt;
    assert.equal(res, null, 'cold/slow optional source must be skipped for this turn');
    assert.ok(elapsed < 200, `expected <200ms, got ${elapsed}ms`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('_resolveFastOptional returns fast values and null on timeout', async () => {
  const { orch, tmpDir } = makeOrch();
  try {
    assert.deepEqual(await orch._resolveFastOptional(async () => ({ ok: true }), 50), { ok: true });
    assert.equal(await orch._resolveFastOptional(() => new Promise((r) => setTimeout(() => r('late'), 300)), 15), null);
    assert.equal(await orch._resolveFastOptional(async () => { throw new Error('boom'); }, 50), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('autoTitleConversation timeout timer is unref\'d and cleared', () => {
  const src = fs.readFileSync(SWARM_SRC, 'utf8');
  const start = src.indexOf('async autoTitleConversation(');
  assert.ok(start > 0, 'autoTitleConversation not found');
  const end = src.indexOf('scheduleAutoTitleConversation(', start);
  const block = src.slice(start, end > start ? end : start + 8000);
  assert.match(block, /titleTimer\.unref\?\.\(\)/);
  assert.match(block, /clearTimeout\(titleTimer\)/);
  assert.doesNotMatch(block, /setTimeout\(\(\) => resolve\(null\), 20000\)\)/);
});

test('process exits immediately after a hanging auto-title AI call (no 20s hang)', async () => {
  const script = [
    `import { SwarmOrchestrator } from ${JSON.stringify(SWARM_SRC)};`,
    `import fs from 'node:fs';`,
    `import os from 'node:os';`,
    `import path from 'node:path';`,
    `const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-title-hang-'));`,
    `const orch = new SwarmOrchestrator({ dataDir: tmp, getConfig: () => ({ nodeId: 'n1' }), getLinkedNodes: async () => [] });`,
    `orch.callNodeAi = () => new Promise(() => {});`,
    `const conv = orch.createConversation({ title: 'Treo 20 giay' });`,
    `orch.autoTitleConversation(conv.id, { force: true, leadAi: { nodeId: 'n1', engine: 'local-ai', model: 'qwen3:8b' } }).catch(() => {});`,
    `setTimeout(() => { fs.rmSync(tmp, { recursive: true, force: true }); }, 20);`
  ].join('\n');

  const startedAt = Date.now();
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  const elapsed = Date.now() - startedAt;
  assert.equal(code, 0);
  assert.ok(elapsed < 5000, `child took ${elapsed}ms to exit (expected < 5000ms)`);
});

test('_wrapCloudHubFast preserves explicitFolder and folder prompt keywords', async () => {
  const calls = [];
  const hub = {
    resolveNasFolderFromPrompt: async (prompt, opts = {}) => {
      calls.push({ prompt, opts });
      if (opts?.explicitFolder) {
        await new Promise((r) => setTimeout(r, 30));
        return { folderName: opts.explicitFolder };
      }
      return /bao-cao-q4/.test(prompt) ? { folderName: 'bao-cao-q4' } : null;
    }
  };
  const { orch, tmpDir } = makeOrch({ cloudHub: hub });
  try {
    assert.equal(await orch.cloudHub.resolveNasFolderFromPrompt('Chào buổi sáng', { explicitFolder: '' }), null);
    assert.equal(calls.length, 0);

    const byKeyword = await orch.cloudHub.resolveNasFolderFromPrompt('Làm việc với folder bao-cao-q4');
    assert.deepEqual(byKeyword, { folderName: 'bao-cao-q4' });
    assert.equal(calls.length, 1);

    const byExplicit = await orch.cloudHub.resolveNasFolderFromPrompt('Xem file giúp tôi', { explicitFolder: 'Docs-Q4' });
    assert.deepEqual(byExplicit, { folderName: 'Docs-Q4' });
    assert.equal(calls.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
