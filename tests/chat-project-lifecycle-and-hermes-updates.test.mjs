import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  pruneProjectsWithMissingFolders,
  dedupeAndPruneEmptyConversations,
  detectRelatedProjectForConversation,
  formatRelativeShortTime
} from '../src/orchestrator/index.mjs';
import { ProjectArchiveManager, DEFAULT_ARCHIVE_POLICY } from '../src/project-archive.mjs';
import {
  extractExplicitBrainDirectives,
  stripBrainUpdateDirectives,
  runPostTurnReflection
} from '../src/brain-evolver.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('v5.25.324 Chat project lifecycle, zero-empty chats & Hermes live brain updates', () => {
  it('pruneProjectsWithMissingFolders drops deleted local folders and preserves unmounted external volumes', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-prune-proj-'));
    try {
      const aliveDir = path.join(tmp, 'alive');
      const deadDir = path.join(tmp, 'deleted-by-user');
      fs.mkdirSync(aliveDir, { recursive: true });
      const projects = [
        { id: 'alive', name: 'Alive', path: aliveDir },
        { id: 'dead', name: 'Dead', path: deadDir },
        { id: 'ext', name: 'External', path: '/media/user/NONEXISTENT_USB_XYZ/my-proj' }
      ];
      const out = pruneProjectsWithMissingFolders(projects);
      assert.deepEqual(out.projects.map((p) => p.id), ['alive', 'ext']);
      assert.deepEqual(out.removed.map((p) => p.id), ['dead']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('dedupeAndPruneEmptyConversations removes 0-message orphans while keeping active, pinned & starred', () => {
    const convs = [
      { id: 'c-empty-1', title: 'Hội thoại mới' },
      { id: 'c-empty-2', title: 'Hội thoại mới' },
      { id: 'c-pin', title: 'Ghim', pinned: true },
      { id: 'c-star', title: 'Sao', starred: true },
      { id: 'c-real', title: 'Thật' }
    ];
    const msgs = [{ id: 'm1', conversationId: 'c-real', text: 'Xin chào' }];
    const out = dedupeAndPruneEmptyConversations(convs, msgs);
    assert.deepEqual(out.conversations.map((c) => c.id), ['c-pin', 'c-star', 'c-real']);
    assert.deepEqual(out.prunedIds, ['c-empty-1', 'c-empty-2']);
  });

  it('detectRelatedProjectForConversation matches project for outside-project chat and respects dismissedProjectIds', () => {
    const projects = [
      { hostNodeId: 'n1', nodeName: 'ubun', projectId: 'hotel-app', projectName: 'TungProjectHotel', projectPath: '/home/user/TungProjectHotel' }
    ];
    const msgs = [{ role: 'user', text: 'Kiểm tra lỗi thanh toán trong TungProjectHotel giúp anh' }];
    const hit = detectRelatedProjectForConversation({ messages: msgs, projects, currentWorkspaceKey: '' });
    assert.ok(hit);
    assert.equal(hit.projectId, 'hotel-app');

    assert.equal(
      detectRelatedProjectForConversation({ messages: msgs, projects, currentWorkspaceKey: 'n1:hotel-app' }),
      null
    );
    assert.equal(
      detectRelatedProjectForConversation({ messages: msgs, projects, currentWorkspaceKey: '', dismissedProjectIds: ['hotel-app'] }),
      null
    );
    assert.equal(formatRelativeShortTime(Date.now() - 120_000), '2m');
    assert.equal(formatRelativeShortTime(Date.now() - 3 * 3600_000), '3h');
  });

  it('ProjectArchiveManager defaults hostRetentionDays to 30 and clamps 30..90, keeping folder when deleteOriginal=false', async () => {
    assert.equal(DEFAULT_ARCHIVE_POLICY.hostRetentionDays, 30);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-arch30-'));
    const projDir = path.join(tmp, 'my-proj');
    try {
      fs.mkdirSync(path.join(projDir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(projDir, 'src', 'app.js'), 'console.log(1);\n');
      const mgr = new ProjectArchiveManager({
        dataDir: path.join(tmp, 'data'),
        appRootDir: path.join(tmp, 'app'),
        getConfig: () => ({ nodeId: 'n1', projects: [{ id: 'my-proj', name: 'My Proj', path: projDir }] }),
        saveConfig: () => {},
        isPathOnOsDiskFn: () => false
      });
      assert.equal(mgr.updatePolicy({ archiveDir: path.join(tmp, 'vault'), hostRetentionDays: 5 }).hostRetentionDays, 30);
      assert.equal(mgr.updatePolicy({ hostRetentionDays: 180 }).hostRetentionDays, 90);
      assert.equal(mgr.updatePolicy({ hostRetentionDays: 60 }).hostRetentionDays, 60);

      const arch = await mgr.createProjectArchive({
        projectId: 'my-proj',
        projectName: 'My Proj',
        projectPath: projDir,
        deleteOriginal: false
      });
      assert.equal(arch.ok, true);
      assert.equal(fs.existsSync(projDir), true, 'Folder preserved for manual deletion when deleteOriginal=false');
      const pub = mgr.getPublicState();
      assert.equal(pub.archives[0].originalExists, true);
      fs.rmSync(projDir, { recursive: true, force: true });
      assert.equal(mgr.getPublicState().archives[0].originalExists, false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('runPostTurnReflection applies Hermes explicit skill/harness/plugin directives, strips tags & updates toast', async () => {
    const raw = `Xong rồi anh!\n<tunlink_skill_update name="Deploy API" description="Quy trình deploy nhanh">Chạy npm test rồi push.</tunlink_skill_update>\n<tunlink_harness_update stack="Node ESM" test="node --test">Check boundaries</tunlink_harness_update>\n<tunlink_plugin_update name="GitHub Sync" description="Đồng bộ PR">{"enabled":true}</tunlink_plugin_update>`;
    const dirs = extractExplicitBrainDirectives(raw);
    assert.equal(dirs.length, 3);
    assert.equal(stripBrainUpdateDirectives(raw), 'Xong rồi anh!');

    const calls = { skill: [], harness: [], plugin: [] };
    const fakeBrain = {
      upsertSkill: async (prof, p) => { calls.skill.push({ prof, ...p }); return { created: true, item: { slug: p.slug } }; },
      upsertHarness: async (prof, p) => { calls.harness.push({ prof, ...p }); return { created: false, item: p }; },
      upsertPlugin: async (prof, p) => { calls.plugin.push({ prof, ...p }); return { created: true, item: { slug: p.slug } }; },
      upsertDevice: async () => ({}),
      stageCandidate: async () => ({ id: 'cand-1' }),
      _store: () => ({ upsert: async () => ({ created: true, record: { id: 'mem-1' } }) })
    };

    const refl = await runPostTurnReflection({
      userText: 'Giúp anh lưu quy trình này',
      assistantText: raw,
      profileSlug: 'tung',
      turnId: 't1',
      brainHub: fakeBrain
    });

    assert.equal(calls.skill.length, 1);
    assert.equal(calls.harness.length, 1);
    assert.equal(calls.plugin.length, 1);
    assert.equal(refl.brainUpdates.length, 3);
    assert.match(refl.toastText, /Deploy API/);
    assert.match(refl.toastText, /Harness/);
    assert.match(refl.toastText, /GitHub Sync/);
  });

  it('SwarmOrchestrator reuses empty generic conversation, hides 0-msg orphans, forks & tracks unread/dismiss', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-swarm-conv-'));
    try {
      const swarm = new SwarmOrchestrator({
        dataDir: tmp,
        getConfig: () => ({ nodeId: 'n1', nodeName: 'local' }),
        getLinkedNodes: async () => [],
        resolveTarget: () => null,
        peerAuthHeaders: () => ({})
      });
      const c1 = swarm.createConversation({ title: 'Hội thoại mới', profileSlug: 'default' });
      const c2 = swarm.createConversation({ title: 'Hội thoại mới', profileSlug: 'default' });
      assert.equal(c1.id, c2.id, 'Must reuse existing 0-message generic conversation');
      assert.equal(swarm.getConversations({ profileSlug: 'default' }).length, 0, 'Hidden when 0 messages');

      swarm.chatMessages.push({ id: 'm1', conversationId: c1.id, role: 'user', sender: 'Bạn', text: 'Test msg', createdAt: new Date().toISOString() });
      assert.equal(swarm.getConversations({ profileSlug: 'default' }).length, 1);

      swarm.updateConversationMeta(c1.id, { unread: true, dismissSuggestedProjectId: 'proj-x' });
      const listed = swarm.getConversations({ profileSlug: 'default' })[0];
      assert.equal(listed.unread, true);
      assert.deepEqual(listed.dismissedProjectSuggestions, ['proj-x']);

      const forked = swarm.forkConversation(c1.id);
      assert.notEqual(forked.id, c1.id);
      assert.equal(forked.messageCount, 1);
      assert.match(forked.title, /\(Nhánh\)$/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Static wiring guards for mandatory folder, 30-90d archive, open-folder, fork, suggestion card & Hermes pills', () => {
    const chatJs = fs.readFileSync(path.join(ROOT, 'public', 'chat.js'), 'utf8');
    const chatHtml = fs.readFileSync(path.join(ROOT, 'public', 'chat.html'), 'utf8');
    const serverMjs = fs.readFileSync(path.join(ROOT, 'src', 'server.mjs'), 'utf8');

    assert.ok(serverMjs.includes("code: 'PROJECT_FOLDER_REQUIRED'"));
    assert.ok(serverMjs.includes("pathname === '/api/projects/open-folder'"));
    assert.ok(serverMjs.includes("pathname === '/api/chat/conversations/fork'"));
    assert.ok(chatHtml.includes('value="archive_keep_folder"'));
    assert.ok(chatHtml.includes('id="btn-sdel-open-folder"'));
    assert.ok(chatHtml.includes('id="arch-policy-host-days"'));
    assert.ok(chatJs.includes('data-arch-open-folder'));
    assert.ok(chatJs.includes('toggleUnreadConversation'));
    assert.ok(chatJs.includes('forkConversationAction'));
    assert.ok(chatJs.includes('acceptSuggestedProjectMove'));
    assert.ok(chatJs.includes('dismissSuggestedProjectMove'));
    assert.ok(chatJs.includes('hermes-updates-strip'));
  });

  it('resolveOrCreateConversation creates a brand-new thread when conversationId is "__new__"', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-swarm-new-'));
    try {
      const swarm = new SwarmOrchestrator({
        dataDir: tmp,
        getConfig: () => ({ nodeId: 'n1', nodeName: 'local' }),
        getLinkedNodes: async () => [],
        resolveTarget: () => null,
        peerAuthHeaders: () => ({})
      });
      const existing = swarm.createConversation({ title: 'Cũ', profileSlug: 'default' });
      swarm.chatMessages.push({ id: 'm1', conversationId: existing.id, role: 'user', sender: 'Bạn', text: 'Hello', createdAt: new Date().toISOString() });

      const fresh = swarm.resolveOrCreateConversation({ conversationId: '__new__', profileSlug: 'default' });
      assert.notEqual(fresh.id, existing.id, 'Must NOT snap back to existing conversation on __new__');
      assert.equal(fresh.messageCount, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('public/chat.js preserves new-chat draft across background polls and sends "__new__"', () => {
    const chatJs = fs.readFileSync(path.join(ROOT, 'public', 'chat.js'), 'utf8');
    assert.ok(chatJs.includes('if (!pendingProfileSwitchPick && forceEmptyNewConv && !activeConversationId)'));
    assert.ok(chatJs.includes("conversationId: activeConversationId || (forceEmptyNewConv ? '__new__' : '')"));
    assert.ok(chatJs.includes('if ((!hasConvs || !activeConversationId) && !optimisticPendingTurn)'));
    assert.match(chatJs, /if \(data\.conversation\?\.id\) \{\s*forceEmptyNewConv = false;/);
  });
});
