import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SwarmOrchestrator } from '../src/swarm.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-chat-prof-iso-'));
}

test('Profile A and Profile B conversations & messages stay strictly isolated', (t) => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const sw = new SwarmOrchestrator({
    dataDir: dir,
    getLinkedNodes: async () => [],
    getConfig: () => ({ nodeId: 'node-1', nodeName: 'Node 1' })
  });

  const convA = sw.createConversation({
    hostNodeId: 'node-1',
    projectId: 'my-app',
    title: 'Profile A Thread',
    profileSlug: 'profile-a'
  });
  const convB = sw.createConversation({
    hostNodeId: 'node-1',
    projectId: 'my-app',
    title: 'Profile B Thread',
    profileSlug: 'profile-b'
  });

  assert.equal(convA.profileSlug, 'profile-a');
  assert.equal(convA.profile_id, 'profile-a');
  assert.equal(convB.profileSlug, 'profile-b');
  assert.equal(convB.profile_id, 'profile-b');

  sw.appendChat({ conversationId: convA.id, role: 'user', sender: 'User', text: 'Secret message in A' });
  sw.appendChat({ conversationId: convB.id, role: 'user', sender: 'User', text: 'Secret message in B' });

  const listA = sw.getConversations({ profileSlug: 'profile-a' });
  const listB = sw.getConversations({ profileSlug: 'profile-b' });

  assert.ok(listA.some((c) => c.id === convA.id));
  assert.ok(!listA.some((c) => c.id === convB.id));
  assert.ok(listB.some((c) => c.id === convB.id));
  assert.ok(!listB.some((c) => c.id === convA.id));

  // Cross-profile history fetch must return []
  assert.equal(sw.getChatHistory(50, convA.id, { profileSlug: 'profile-b' }).length, 0);
  assert.equal(sw.getChatHistory(50, convB.id, { profileSlug: 'profile-a' }).length, 0);
  assert.equal(sw.getChatHistory(50, convA.id, { profileSlug: 'profile-a' }).length, 1);

  // resolveOrCreateConversation must NOT reuse convA when called under profile-b
  const resolvedForB = sw.resolveOrCreateConversation({
    conversationId: convA.id,
    hostNodeId: 'node-1',
    projectId: 'my-app',
    profileSlug: 'profile-b'
  });
  assert.equal(resolvedForB.id, convB.id);
  assert.notEqual(resolvedForB.id, convA.id);
});

test('Legacy conversations without profileSlug/profile_id appear only under default', (t) => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'chat.conversations.json'), JSON.stringify([
    {
      id: 'conv-legacy-1',
      title: 'Old thread',
      workspaceKey: '',
      hostNodeId: '',
      projectId: '',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
  ]), 'utf8');
  fs.writeFileSync(path.join(dir, 'chat.messages.json'), JSON.stringify([
    {
      id: 'msg-legacy-1',
      conversationId: 'conv-legacy-1',
      role: 'user',
      sender: 'User',
      text: 'Legacy hello',
      createdAt: '2026-01-01T00:00:01.000Z'
    }
  ]), 'utf8');

  const sw = new SwarmOrchestrator({
    dataDir: dir,
    getLinkedNodes: async () => [],
    getConfig: () => ({ nodeId: 'node-1', nodeName: 'Node 1' })
  });

  const legacy = sw.conversations.find((c) => c.id === 'conv-legacy-1');
  assert.ok(legacy);
  assert.equal(legacy.profileSlug, 'default');
  assert.equal(legacy.profile_id, 'default');

  const defaultList = sw.getConversations({ profileSlug: 'default' }).map((c) => c.id);
  const otherList = sw.getConversations({ profileSlug: 'profile-a' }).map((c) => c.id);
  assert.ok(defaultList.includes('conv-legacy-1'));
  assert.ok(!otherList.includes('conv-legacy-1'));
  assert.equal(sw.getChatHistory(50, 'conv-legacy-1', { profileSlug: 'default' }).length, 1);
  assert.equal(sw.getChatHistory(50, 'conv-legacy-1', { profileSlug: 'profile-a' }).length, 0);
});

test('Empty Profile C returns empty conversations, empty messages, and clean contextUsage', (t) => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const sw = new SwarmOrchestrator({
    dataDir: dir,
    getLinkedNodes: async () => [],
    getConfig: () => ({ nodeId: 'node-1', nodeName: 'Node 1' })
  });

  const convA = sw.createConversation({ title: 'A only', profileSlug: 'profile-a' });
  sw.appendChat({ conversationId: convA.id, role: 'user', sender: 'User', text: 'Message in A' });

  const listC = sw.getConversations({ profileSlug: 'empty-profile' });
  assert.deepEqual(listC, []);

  // Empty conversationId with profile filter must NEVER leak other profiles' messages
  assert.deepEqual(sw.getChatHistory(50, '', { profileSlug: 'empty-profile' }), []);
  assert.deepEqual(sw.getChatHistory(50, convA.id, { profileSlug: 'empty-profile' }), []);

  const usageC = sw.getConversationContextUsage({
    conversationId: '',
    leadAi: { model: 'auto' },
    roster: [],
    profileSlug: 'empty-profile'
  });
  assert.equal(usageC.conversationId, '');
  assert.equal(usageC.activeMessageCount, 0);

  const usageCross = sw.getConversationContextUsage({
    conversationId: convA.id,
    leadAi: { model: 'auto' },
    roster: [],
    profileSlug: 'empty-profile'
  });
  assert.equal(usageCross.conversationId, '');
  assert.equal(usageCross.activeMessageCount, 0);
});

test('Server & frontend contracts enforce profileSlug on state, send, and profile switch race guard', () => {
  const serverSrc = fs.readFileSync(path.join(process.cwd(), 'src/server.mjs'), 'utf8');
  const chatJs = fs.readFileSync(path.join(process.cwd(), 'public/chat.js'), 'utf8');
  const hdrJs = fs.readFileSync(path.join(process.cwd(), 'public/chat-global-header.js'), 'utf8');

  assert.match(serverSrc, /activeProfileSlug:\s*requestedProfileSlug/);
  assert.match(serverSrc, /getChatHistory\(\d+,\s*effectiveConvId,\s*\{\s*profileSlug:\s*requestedProfileSlug\s*\}\)/);
  assert.match(chatJs, /let profileSwitchSeq = 0;/);
  assert.match(chatJs, /params\.set\('profile',\s*activeProf\)/);
  assert.match(chatJs, /profileSlug:\s*activeProf/);
  assert.match(chatJs, /function switchChatProfile\(/);
  assert.match(chatJs, /function syncConversationUrlForProfile\(/);
  assert.match(chatJs, /tunlink:profile-changed/);
  assert.match(hdrJs, /__tunlinkSwitchChatProfile/);
  assert.match(hdrJs, /tunlink:profile-changed/);
});
