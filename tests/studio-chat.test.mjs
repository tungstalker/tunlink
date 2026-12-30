import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StudioChatManager, buildStudioSystemPrompt } from '../src/studio-chat.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('StudioChatManager persists project/product conversations, attachments, clear & delete', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-studio-chat-'));
  try {
    const mgr = new StudioChatManager({ dataDir: tmpDir });
    const c1 = mgr.createConversation({ projectId: 'proj-a', productId: 'video', title: 'Kịch bản Intro' });
    const c2 = mgr.createConversation({ projectId: 'proj-b', productId: 'game', title: 'Blender Tower' });
    assert.equal(mgr.listConversations({ projectId: 'proj-a', productId: 'video' }).length, 1);
    assert.equal(mgr.listConversations({ projectId: 'proj-b', productId: 'game' }).length, 1);

    mgr.appendMessage(c1.id, {
      role: 'user',
      content: 'Phân tích ảnh concept đính kèm',
      attachments: [{
        id: 'stf-1',
        filename: '0001.png',
        savedLocation: 'NAS:Media/inputs/images/0001.png',
        mimeType: 'image/png',
        isImage: true,
        previewUrl: '/api/studio/files/preview?id=stf-1'
      }]
    });
    mgr.appendMessage(c1.id, {
      role: 'assistant',
      content: 'Đây là phân cảnh mở đầu dựa trên ảnh 0001.png.',
      meta: { engine: 'local-ai', model: 'qwen2.5:3b', nodeName: 'tun-node' }
    });

    const mgrReloaded = new StudioChatManager({ dataDir: tmpDir });
    const loaded = mgrReloaded.getConversation(c1.id);
    assert.equal(loaded.messages.length, 2);
    assert.equal(loaded.messages[0].attachments[0].filename, '0001.png');

    const promptText = mgrReloaded.formatPromptWithHistory(loaded, 'Xuất thành script FFmpeg', []);
    assert.match(promptText, /Lịch sử hội thoại gần đây/);
    assert.match(promptText, /0001\.png/);

    mgrReloaded.clearConversation(c1.id);
    assert.equal(mgrReloaded.getConversation(c1.id).messages.length, 0);
    assert.equal(mgrReloaded.deleteConversation(c2.id), true);
    assert.equal(mgrReloaded.getConversation(c2.id), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildStudioSystemPrompt injects project and routing context', () => {
  const sys = buildStudioSystemPrompt({
    productId: 'game',
    project: { id: 'p1', name: 'RPG Demo', path: '/tmp/rpg' },
    routing: {
      inboxTarget: { kind: 'nas-share', relPath: 'inputs' },
      exportTarget: { kind: 'local', relPath: 'exports' },
      naming: { mode: 'sequence' }
    }
  });
  assert.match(sys, /Game & 3D Studio/);
  assert.match(sys, /RPG Demo/);
  assert.match(sys, /nas-share/);
  assert.match(sys, /sequence/);
});

test('Server keeps Studio chat APIs backward-compatible while Products UI enforces single-chat workspace', () => {
  const studioChatRoutesJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'routes', 'studio-tasks-chat-routes.mjs'), 'utf8');
  const prodHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.html'), 'utf8');
  const prodJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.js'), 'utf8');

  assert.match(studioChatRoutesJs, /\/api\/studio\/chat\/state/);
  assert.match(studioChatRoutesJs, /\/api\/studio\/chat\/send/);
  assert.match(studioChatRoutesJs, /\/api\/studio\/chat\/conversations/);
  assert.match(studioChatRoutesJs, /\/api\/studio\/chat\/clear/);

  assert.match(prodHtml, /id="studio-sidebar"/);
  assert.match(prodHtml, /id="studio-project-list"/);
  assert.match(prodHtml, /id="studio-workspace-dock"/);
  assert.match(prodHtml, /id="studio-dropzone"/);
  assert.match(prodHtml, /id="studio-deliverables-panel"/);
  assert.match(prodHtml, /id="btn-studio-continue-chat"/);
  assert.doesNotMatch(prodHtml, /id="studio-chat-panel"/);
  assert.doesNotMatch(prodHtml, /id="studio-chat-input"/);
  assert.doesNotMatch(prodHtml, /id="studio-conv-list"/);

  assert.match(prodJs, /\/api\/projects\/unified/);
  assert.match(prodJs, /\/api\/studio\/tasks\/start/);
  assert.match(prodJs, /\/api\/studio\/upload/);
  assert.match(prodJs, /\/api\/studio\/export/);
  assert.match(prodJs, /\/api\/studio\/routing/);
  assert.match(prodJs, /function openInChatAi/);
});

test('/api/studio/files/preview sets nosniff, sandbox CSP, and attachment for active markup', () => {
  const catalogRoutesJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'routes', 'studio-catalog-routes.mjs'), 'utf8');
  const idx = catalogRoutesJs.indexOf("pathname === '/api/studio/files/preview'");
  assert.ok(idx > 0);
  const block = catalogRoutesJs.slice(idx, idx + 1200);
  assert.match(block, /'X-Content-Type-Options':\s*'nosniff'/);
  assert.match(block, /'Content-Security-Policy':\s*"sandbox; default-src 'none'"/);
  assert.match(block, /const disposition = isActiveMarkup \? 'attachment' : 'inline'/);
});
