import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SwarmOrchestrator,
  DEFAULT_CONVERSATION_ID,
  makeWorkspaceKey,
  isGenericConversationTitle,
  isLowInfoTitle,
  buildCleanHeuristicTitle,
  sanitizeGeneratedTitle
} from '../src/swarm.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-conv-test-'));
}

test('Title heuristic & sanitization strip boilerplate and clamp cleanly', () => {
  assert.equal(isGenericConversationTitle('Hội thoại mới'), true);
  assert.equal(isGenericConversationTitle('Sửa lỗi API'), false);
  assert.equal(isLowInfoTitle('Xin chào'), true);
  assert.equal(isLowInfoTitle('- Hoàn cảnh kích hoạt: Chạy thủ công'), true);
  assert.equal(isLowInfoTitle('Tối ưu hóa tìm kiếm dự án'), false);

  assert.equal(
    buildCleanHeuristicTitle('Xin chào bạn, kiểm tra giúp mình lỗi đăng nhập trên mobile'),
    'kiểm tra giúp mình lỗi đăng nhập trên mobile'
  );
  assert.equal(
    buildCleanHeuristicTitle('[Daily Task Tự Động • "Rà soát code cuối ngày" • 10:00]\n- Hoàn cảnh kích hoạt: Chạy thủ công'),
    '📅 Rà soát code cuối ngày'
  );
  assert.equal(
    sanitizeGeneratedTitle('Tiêu đề: "Tối ưu truy vấn SQL danh sách đơn hàng."'),
    'Tối ưu truy vấn SQL danh sách đơn hàng'
  );
  assert.equal(sanitizeGeneratedTitle('{"mode":"delegate"}'), '');
});

test('SwarmOrchestrator normalizes and groups legacy conv-default messages by project', () => {
  const dir = makeTempDir();
  try {
    const now = new Date().toISOString();
    fs.writeFileSync(
      path.join(dir, 'chat.conversations.json'),
      JSON.stringify([
        {
          id: DEFAULT_CONVERSATION_ID,
          title: '- Hoàn cảnh kích hoạt: 💤 Các máy đang rảnh',
          workspaceKey: '',
          hostNodeId: '',
          projectId: '',
          createdAt: now,
          updatedAt: now
        }
      ], null, 2)
    );
    fs.writeFileSync(
      path.join(dir, 'chat.messages.json'),
      JSON.stringify([
        {
          id: 'm-1',
          conversationId: DEFAULT_CONVERSATION_ID,
          role: 'user',
          sender: 'Bạn',
          text: 'Kiểm tra bộ nhớ máy chủ',
          meta: {},
          createdAt: now
        },
        {
          id: 'm-2',
          conversationId: DEFAULT_CONVERSATION_ID,
          role: 'user',
          sender: 'Bạn',
          text: 'Sửa lỗi giao diện trang đặt phòng',
          meta: { hostNodeId: 'pc-1', projectId: 'hotel-app' },
          createdAt: now
        },
        {
          id: 'm-3',
          conversationId: DEFAULT_CONVERSATION_ID,
          role: 'assistant',
          sender: 'AI',
          text: 'Đã sửa lỗi CSS trang đặt phòng.',
          meta: { hostNodeId: 'pc-1', projectId: 'hotel-app', status: 'done' },
          createdAt: now
        }
      ], null, 2)
    );

    const sw = new SwarmOrchestrator({
      dataDir: dir,
      getConfig: () => ({ nodeId: 'pc-1', nodeName: 'TestPC', chatContextMessages: 16 }),
      getLinkedNodes: async () => [],
      resolveTarget: () => null,
      peerAuthHeaders: () => ({})
    });

    const convs = sw.getConversations();
    const projectConv = convs.find((c) => c.workspaceKey === makeWorkspaceKey('pc-1', 'hotel-app'));
    assert.ok(projectConv, 'Expected project conversation to be created from legacy messages');
    assert.equal(projectConv.messageCount, 2);
    assert.equal(projectConv.title, 'Sửa lỗi giao diện trang đặt phòng');

    const defaultConv = convs.find((c) => c.id === DEFAULT_CONVERSATION_ID);
    assert.ok(defaultConv);
    assert.equal(defaultConv.messageCount, 1);
    assert.equal(defaultConv.title, 'Kiểm tra bộ nhớ máy chủ');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SwarmOrchestrator supports pin sorting, star, archive, move, export and AI auto-title with manual lock', async () => {
  const dir = makeTempDir();
  try {
    let aiCallCount = 0;
    const sw = new SwarmOrchestrator({
      dataDir: dir,
      getConfig: () => ({ nodeId: 'pc-1', nodeName: 'TestPC', chatContextMessages: 16 }),
      getLinkedNodes: async () => [],
      resolveTarget: () => ({ isSelf: true, node: { nodeId: 'pc-1', nodeName: 'TestPC' } }),
      peerAuthHeaders: () => ({})
    });
    sw.callNodeAi = async () => {
      aiCallCount += 1;
      return { reply: 'Tối ưu API thanh toán và sửa lỗi giỏ hàng' };
    };

    const c1 = sw.createConversation({ hostNodeId: 'pc-1', projectId: 'shop-app', title: 'Hội thoại mới' });
    const c2 = sw.createConversation({ hostNodeId: 'pc-1', projectId: 'shop-app', title: 'Cài đặt Redis cache' });

    sw.appendChat({ conversationId: c1.id, role: 'user', sender: 'Bạn', text: 'Xin chào' });
    sw.appendChat({ conversationId: c1.id, role: 'user', sender: 'Bạn', text: 'API thanh toán đang lỗi 500 khi giỏ hàng trống' });
    sw.appendChat({ conversationId: c1.id, role: 'assistant', sender: 'AI', text: 'Đã kiểm tra controller thanh toán.' });

    const updated = await sw.autoTitleConversation(c1.id, {
      roster: [{ nodeId: 'pc-1', nodeName: 'TestPC', isSelf: true, ollamaAvailable: true, models: ['qwen3'], activeModel: 'qwen3', engines: ['local-ai'], clis: [] }]
    });
    assert.equal(aiCallCount, 1);
    assert.equal(updated.title, 'Tối ưu API thanh toán và sửa lỗi giỏ hàng');
    assert.equal(updated.titleSource, 'auto-ai');

    // Manual rename locks title against passive auto-title overwrites
    sw.renameConversation(c1.id, 'Tiêu đề tự đặt');
    const afterManual = await sw.autoTitleConversation(c1.id, {
      roster: [{ nodeId: 'pc-1', nodeName: 'TestPC', isSelf: true, ollamaAvailable: true, models: ['qwen3'], activeModel: 'qwen3', engines: ['local-ai'], clis: [] }]
    });
    assert.equal(afterManual.title, 'Tiêu đề tự đặt');
    assert.equal(aiCallCount, 1);

    // Pin c2 so c2 sorts ahead of c1
    sw.updateConversationMeta(c2.id, { pinned: true, starred: true });
    const list = sw.getConversations({ workspaceKey: 'pc-1:shop-app' });
    assert.equal(list[0].id, c2.id);
    assert.equal(list[0].pinned, true);
    assert.equal(list[0].starred, true);

    // Archive filters out when includeArchived is false
    sw.updateConversationMeta(c2.id, { archived: true });
    assert.equal(sw.getConversations({ workspaceKey: 'pc-1:shop-app', includeArchived: false }).length, 1);

    // Move c1 to another project
    sw.moveConversation(c1.id, { hostNodeId: 'pc-1', projectId: 'other-app', projectName: 'Other App', nodeName: 'TestPC' });
    assert.equal(sw.getConversations({ workspaceKey: 'pc-1:other-app' }).length, 1);

    // Export markdown
    const exp = sw.exportConversationMarkdown(c1.id);
    assert.equal(exp.ok, true);
    assert.ok(exp.markdown.includes('Tiêu đề tự đặt'));
    assert.ok(exp.markdown.includes('API thanh toán đang lỗi 500'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
