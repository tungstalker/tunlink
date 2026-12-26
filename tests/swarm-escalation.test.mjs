import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessEscalationNeed, buildGroundedAbstainInstruction, SwarmEscalationManager } from '../src/swarm-escalation.mjs';
import { isAllowedPortalSlotApiPath } from '../src/slots.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('assessEscalationNeed handles confident local reply, uncertain reply & complex multi-file tasks', () => {
  const okLocal = assessEscalationNeed({
    prompt: 'Write a 2-line function adding two numbers',
    localReply: 'function add(a, b) { return a + b; }'
  });
  assert.equal(okLocal.shouldEscalate, false);
  assert.equal(okLocal.targetTier, 'local');

  const uncertain = assessEscalationNeed({
    prompt: 'Explain kernel scheduler tuning',
    localReply: "I'm not sure about the exact parameters, please provide more context."
  });
  assert.equal(uncertain.shouldEscalate, true);
  assert.equal(uncertain.targetTier, 'web-ai');

  const complexFail = assessEscalationNeed({
    prompt: 'Refactor multi-file architecture across entire codebase for race condition',
    localReply: '',
    localError: 'context overflow',
    filesCount: 6
  });
  assert.equal(complexFail.shouldEscalate, true);
  assert.equal(complexFail.targetTier, 'antigravity');
});

test('SwarmEscalationManager executes Local -> Web AI -> Antigravity & distills solutions to memory', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-esc-'));
  try {
    const memories = [];
    const mgr = new SwarmEscalationManager({ dataDir: tmpDir });
    const memoryManager = { addMemory: async (m) => { memories.push(m); } };

    // 1. Tier 1 resolves cleanly
    const r1 = await mgr.runEscalatedTask({
      prompt: 'Simple ping',
      callLocalAiFn: async () => ({ ok: true, model: 'qwen2.5:3b', reply: 'pong — local AI handled cleanly!' }),
      askWebAiFn: async () => { throw new Error('Should not call Web AI'); },
      memoryManager
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.resolvedTier, 'local');
    assert.equal(memories.length, 0); // local doesn't need distillation

    // 2. Tier 1 uncertain -> Tier 2 Gemini Web solves & distills to memory
    const r2 = await mgr.runEscalatedTask({
      prompt: 'Hard FFmpeg filtergraph',
      callLocalAiFn: async () => ({ ok: true, reply: "I don't know, please provide more context." }),
      askWebAiFn: async ({ provider }) => ({ ok: provider === 'gemini-web', reply: 'Use -filter_complex concat=n=2:v=1:a=1' }),
      memoryManager
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.resolvedTier, 'gemini-web');
    assert.equal(r2.distilled, true);
    assert.equal(memories.length, 1);

    // 3. Tier 1 + Tier 2 fail -> Tier 3 Antigravity handoff
    const r3 = await mgr.runEscalatedTask({
      prompt: 'Multi-file refactor across entire codebase',
      filesCount: 5,
      callLocalAiFn: async () => ({ ok: false, error: 'VRAM full' }),
      askWebAiFn: async () => ({ ok: false, error: 'LOGIN_REQUIRED' }),
      callAntigravityFn: async () => ({ ok: true, reply: 'Dispatched to Antigravity!' }),
      memoryManager
    });
    assert.equal(r3.ok, true);
    assert.equal(r3.resolvedTier, 'antigravity');
    assert.equal(r3.distilled, true);

    // 4. Policy persistence
    mgr.setPolicy({ preferredWebProvider: 'chatgpt-web', autoExportToNas: true });
    const mgr2 = new SwarmEscalationManager({ dataDir: tmpDir });
    assert.equal(mgr2.getPolicy().preferredWebProvider, 'chatgpt-web');
    assert.equal(mgr2.getPolicy().autoExportToNas, true);
    assert.equal(mgr2.getStatus().totalRuns, 3);
    assert.equal(mgr2.getStatus().distilledCount, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('server.mjs and slots.mjs wire /api/swarm/escalate/* routes', () => {
  assert.equal(isAllowedPortalSlotApiPath('/api/swarm/escalate/run'), true);
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  assert.match(serverJs, /\/api\/swarm\/escalate\/status/);
  assert.match(serverJs, /\/api\/swarm\/escalate\/history/);
  assert.match(serverJs, /\/api\/swarm\/escalate\/policy/);
  assert.match(serverJs, /\/api\/swarm\/escalate\/run/);
  assert.match(serverJs, /callHeavyLocalAiFn:/);
  assert.match(serverJs, /\/api\/vms\/health/);
  assert.match(serverJs, /-tunlink-test\$/);
  assert.match(serverJs, /Array\.isArray\(rawEngines\)/);
});

test('structured abstain detection, Unicode Vietnamese escalation, and Tier 1.5 local-heavy resolution', async () => {
  assert.match(buildGroundedAbstainInstruction(), /NOT_FOUND/);

  const absJson = assessEscalationNeed({ prompt: 'Extract port from config', localReply: '{"result":"NOT_FOUND"}' });
  assert.equal(absJson.abstained, true);
  assert.equal(absJson.shouldEscalate, true);

  const absBare = assessEscalationNeed({ prompt: 'Summarize', localReply: 'ABSTAIN' });
  assert.equal(absBare.abstained, true);
  assert.equal(absBare.shouldEscalate, true);

  const vnDeep = assessEscalationNeed({
    prompt: 'Cần tái cấu trúc nhiều file trong toàn bộ dự án',
    localReply: '',
    localError: 'err',
    filesCount: 0
  });
  assert.equal(vnDeep.targetTier, 'antigravity');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-esc-heavy-'));
  try {
    let webCalled = false;
    const mgr = new SwarmEscalationManager({ dataDir: tmpDir });
    const res = await mgr.runEscalatedTask({
      prompt: 'Analyze edge case',
      callLocalAiFn: async () => ({ ok: true, model: 'qwen2.5:3b', reply: '{"result":"NOT_FOUND"}' }),
      callHeavyLocalAiFn: async () => ({
        ok: true,
        model: 'qwen4:35b-a3b',
        reply: 'Verified root cause cleanly from context without touching cloud.'
      }),
      askWebAiFn: async () => {
        webCalled = true;
        return { ok: true, reply: 'cloud' };
      }
    });
    assert.equal(res.ok, true);
    assert.equal(res.resolvedTier, 'local-heavy');
    assert.equal(webCalled, false);
    assert.equal(mgr.getStatus().byTier['local-heavy'], 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
