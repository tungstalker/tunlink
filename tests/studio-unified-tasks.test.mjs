import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DESIGN_PRESETS,
  inferDesignPreset,
  buildFallbackDesignSvg,
  StudioAsyncTaskManager
} from '../src/studio-autopilot.mjs';
import { StudioChatManager } from '../src/studio-chat.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-studio-unified-'));
}

test('inferDesignPreset detects A4 menu and builds portrait A4 SVG menu layout', () => {
  assert.ok(DESIGN_PRESETS.a4_menu);
  assert.equal(DESIGN_PRESETS.a4_menu.w, 1240);
  assert.equal(DESIGN_PRESETS.a4_menu.h, 1754);
  assert.equal(inferDesignPreset('vẽ menu phở A4 cho quán anh'), 'a4_menu');
  assert.equal(inferDesignPreset('thiết kế tờ A4 ngang bảng giá'), 'a4_landscape');

  const svg = buildFallbackDesignSvg({ prompt: 'Vẽ menu phở bò truyền thống A4', presetKey: 'a4_menu' });
  assert.ok(svg.includes('viewBox="0 0 1240 1754"'));
  assert.ok(svg.includes('PHỞ TRUYỀN THỐNG'));
  assert.ok(svg.includes('Phở Đặc Biệt'));
});

test('StudioAsyncTaskManager persists lifecycle, marks resumable interrupted tasks on reload, and caps retries', () => {
  const tmp = makeTmpDir();
  try {
    const m1 = new StudioAsyncTaskManager({ dataDir: tmp });
    const tDone = m1.createTask({ projectId: 'proj-a', productId: 'design', conversationId: 'c1', prompt: 'Menu phở A4' });
    m1.updateProgress(tDone.id, { stage: 'ai_generate', pct: 45, label: 'Đang vẽ...' });
    m1.completeTask(tDone.id, {
      ok: true,
      reply: 'Đã xong!',
      artifacts: [{ name: 'menu.svg', previewUrl: '/api/studio/deliverables/design/menu.svg' }],
      assistantMessageId: 'msg-1'
    });

    const tCrash = m1.createTask({ projectId: 'proj-a', productId: 'web', conversationId: 'c2', prompt: 'Site demo' });
    assert.equal(tCrash.status, 'running');

    const tExhausted = m1.createTask({ projectId: 'proj-a', productId: 'design', conversationId: 'c3', prompt: 'Exhausted' });
    tExhausted.resumeAttempts = 2;
    m1._save();

    const m2 = new StudioAsyncTaskManager({ dataDir: tmp });
    const reloadedDone = m2.getTask(tDone.id);
    assert.equal(reloadedDone.status, 'done');
    assert.equal(reloadedDone.pct, 100);
    assert.equal(reloadedDone.artifacts.length, 1);
    assert.equal(reloadedDone.assistantMessageId, 'msg-1');

    const reloadedCrash = m2.getTask(tCrash.id);
    assert.equal(reloadedCrash.status, 'interrupted_resumable');
    assert.equal(reloadedCrash.resumable, true);
    assert.equal(m2.getResumableTasks().length, 1);
    const resumed = m2.markResuming(tCrash.id);
    assert.equal(resumed.status, 'running');
    assert.equal(resumed.resumeAttempts, 1);

    const reloadedExhausted = m2.getTask(tExhausted.id);
    assert.equal(reloadedExhausted.status, 'interrupted');
    assert.ok(reloadedExhausted.finishedAt > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('StudioChatManager lists cross-product conversations with scope=project and auto-titles default sessions', () => {
  const tmp = makeTmpDir();
  try {
    const chat = new StudioChatManager({ dataDir: tmp });
    const cDesign = chat.createConversation({ projectId: 'p1', productId: 'design' });
    const cWeb = chat.createConversation({ projectId: 'p1', productId: 'web' });
    chat.createConversation({ projectId: 'other', productId: 'video' });

    chat.appendMessage(cDesign.id, { role: 'user', content: 'Vẽ menu phở A4 đậm chất Hà Nội' });
    chat.appendMessage(cDesign.id, { role: 'assistant', content: 'Đã xuất xong SVG A4!' });
    chat.appendMessage(cWeb.id, { role: 'user', content: 'Làm landing page quán phở' });

    const allInP1 = chat.listConversations({ projectId: 'p1', productId: 'design', scope: 'project' });
    assert.equal(allInP1.length, 2);
    const designSummary = allInP1.find((c) => c.id === cDesign.id);
    assert.ok(designSummary.title.includes('Vẽ menu phở A4'));
    assert.equal(designSummary.messageCount, 2);
    assert.ok(designSummary.lastMessagePreview.includes('Đã xuất xong'));

    const renamed = chat.renameConversation(cWeb.id, 'Website Quán Phở');
    assert.equal(renamed.title, 'Website Quán Phở');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('public/products.js keeps studio helpers hoisted outside init() and includes live task bar wiring', () => {
  const js = fs.readFileSync(path.resolve('public/products.js'), 'utf8');
  const initIdx = js.indexOf('async function init()');
  assert.ok(initIdx > 0);
  for (const fnName of ['function getStudioMode()', 'function applyStudioMode(', 'function renderDesignDeliverables(', 'async function refreshHostedWebSites(', 'async function runDesignQuickGenerate(', 'async function runWebQuickGenerate(']) {
    const idx = js.indexOf(fnName);
    assert.ok(idx > 0 && idx < initIdx, `${fnName} must be declared outside init()`);
  }
  assert.ok(js.includes('/api/studio/tasks/start'));
  assert.ok(js.includes('btn-studio-chat-new-inline'));
  assert.ok(js.includes('scope=project'));
});
