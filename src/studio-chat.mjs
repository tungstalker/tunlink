import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';

export const STUDIO_SYSTEM_PROMPTS = {
  video: 'Bạn là Đạo diễn & Kỹ sư Video AI của TunLink Video Studio. Hỗ trợ viết kịch bản, storyboard, Edge-TTS, FFmpeg, Remotion và quy trình xuất file MP4/audio vào thư mục dự án hoặc NAS.',
  game: 'Bạn là Lead Game Designer & Kỹ sư Blender/Godot của TunLink Game & 3D Studio. Hỗ trợ GDD, script Python Blender (bpy), Godot 4 GDScript và Three.js.',
  admin: 'Bạn là Senior SRE / Sysadmin Copilot của TunLink Ops Studio. Phân tích log, chẩn đoán sự cố đa máy Swarm và đề xuất lệnh kiểm tra an toàn.',
  bridge: 'Bạn là Kỹ sư tích hợp TunLink Studio Bridge & MCP JSON-RPC 2.0. Hỗ trợ cấu hình worker điều khiển Blender, FFmpeg, Godot, OBS qua MCP.',
  design: 'Bạn là AI Graphic Designer của TunLink Design Studio. Thiết kế Banner, Namecard, Poster và Logo vector SVG sắc nét, hiện đại, trả về code SVG sẵn sàng xuất PNG.',
  web: 'Bạn là Fullstack Engineer của TunLink Website Studio. Code trọn bộ website responsive HTML/CSS/JS sẵn sàng chạy ngay trên server cục bộ hoặc Cloudflare Quick Tunnel.',
  openmotion: 'Bạn là Chuyên gia dựng Motion Video HTML/Motion.md của OpenMotion Studio. Hỗ trợ thiết kế phân cảnh, chuyển động và render video.'
};

export function buildStudioSystemPrompt({ productId = 'video', project = null, routing = null } = {}) {
  const cleanProd = String(productId || 'video').trim().toLowerCase();
  const base = STUDIO_SYSTEM_PROMPTS[cleanProd] || STUDIO_SYSTEM_PROMPTS.video;
  const lines = [base];
  if (project && project.name) {
    lines.push(`Dự án hiện tại: "${project.name}" (id: ${project.id}, path: ${project.path || 'studio-default'}).`);
  }
  if (routing) {
    const inKind = routing.inboxTarget?.kind || 'local';
    const outKind = routing.exportTarget?.kind || 'local';
    const namingMode = routing.naming?.mode || 'sequence';
    lines.push(`Định tuyến lưu trữ: Inbox=${inKind} (${routing.inboxTarget?.relPath || 'inputs'}), Export=${outKind} (${routing.exportTarget?.relPath || 'exports'}), Đặt tên=${namingMode}.`);
  }
  lines.push('Trả lời rõ ràng, ngắn gọn, có thể kèm code block sẵn sàng chạy hoặc xuất ra file dự án.');
  return lines.join('\n');
}

export class StudioChatManager {
  constructor({ dataDir = DATA_DIR, maxConversations = 200, maxMessagesPerConv = 80 } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.storePath = path.join(this.dataDir, 'studio-chat.json');
    this.maxConversations = Math.max(20, Number(maxConversations) || 200);
    this.maxMessagesPerConv = Math.max(10, Number(maxMessagesPerConv) || 80);
    this.state = this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.storePath)) return { conversations: [] };
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      return {
        conversations: Array.isArray(parsed?.conversations) ? parsed.conversations : []
      };
    } catch {
      return { conversations: [] };
    }
  }

  _save() {
    atomicWriteFileSync(this.storePath, JSON.stringify(this.state, null, 2), 'utf8');
  }

  listConversations({ projectId = '', productId = '', scope = 'product' } = {}) {
    const cleanProj = String(projectId || '').trim();
    const cleanProd = String(productId || '').trim().toLowerCase();
    const crossProduct = scope === 'project' || cleanProd === 'all' || !cleanProd;
    return this.state.conversations
      .filter((c) => (!cleanProj || c.projectId === cleanProj) && (crossProduct || c.productId === cleanProd))
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .map((c) => {
        const msgs = Array.isArray(c.messages) ? c.messages : [];
        const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
        return {
          ...c,
          messageCount: msgs.length,
          lastMessagePreview: lastMsg ? String(lastMsg.content || '').replace(/\s+/g, ' ').trim().slice(0, 80) : ''
        };
      });
  }

  renameConversation(conversationId, title) {
    const conv = this.getConversation(conversationId);
    if (!conv) return null;
    const cleanTitle = String(title || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!cleanTitle) return conv;
    conv.title = cleanTitle;
    conv.updatedAt = new Date().toISOString();
    this._save();
    return conv;
  }

  getConversation(conversationId) {
    const id = String(conversationId || '').trim();
    if (!id) return null;
    return this.state.conversations.find((c) => c.id === id) || null;
  }

  createConversation({ projectId = 'default', productId = 'video', title = '' } = {}) {
    const now = new Date().toISOString();
    const cleanProj = String(projectId || 'default').trim() || 'default';
    const cleanProd = String(productId || 'video').trim().toLowerCase() || 'video';
    const conv = {
      id: `schat-${crypto.randomBytes(6).toString('hex')}`,
      projectId: cleanProj,
      productId: cleanProd,
      title: String(title || `Phiên ${cleanProd.toUpperCase()} • ${new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`).trim().slice(0, 80),
      createdAt: now,
      updatedAt: now,
      messages: []
    };
    this.state.conversations.unshift(conv);
    if (this.state.conversations.length > this.maxConversations) {
      this.state.conversations.length = this.maxConversations;
    }
    this._save();
    return conv;
  }

  ensureConversation({ conversationId = '', projectId = 'default', productId = 'video', title = '' } = {}) {
    if (conversationId) {
      const found = this.getConversation(conversationId);
      if (found) return found;
    }
    const existing = this.listConversations({ projectId, productId });
    if (existing.length > 0) {
      return this.getConversation(existing[0].id);
    }
    return this.createConversation({ projectId, productId, title });
  }

  appendMessage(conversationId, { role = 'user', content = '', attachments = [], meta = null } = {}) {
    const conv = this.getConversation(conversationId);
    if (!conv) throw new Error('Không tìm thấy phiên chat Studio.');
    const now = new Date().toISOString();
    const msg = {
      id: `msg-${crypto.randomBytes(5).toString('hex')}`,
      role: role === 'assistant' ? 'assistant' : 'user',
      content: String(content || ''),
      attachments: Array.isArray(attachments)
        ? attachments.slice(0, 12).map((a) => ({
            id: String(a.id || ''),
            filename: String(a.filename || ''),
            relPath: String(a.relPath || ''),
            savedLocation: String(a.savedLocation || ''),
            mimeType: String(a.mimeType || ''),
            isImage: Boolean(a.isImage),
            previewUrl: String(a.previewUrl || '')
          }))
        : [],
      meta: meta && typeof meta === 'object' ? meta : null,
      createdAt: now
    };
    if (!Array.isArray(conv.messages)) conv.messages = [];
    conv.messages.push(msg);
    if (conv.messages.length > this.maxMessagesPerConv) {
      conv.messages.splice(0, conv.messages.length - this.maxMessagesPerConv);
    }
    if (msg.role === 'user' && (conv.messages.length === 1 || /^Phiên\s+/i.test(String(conv.title || ''))) && msg.content.trim()) {
      conv.title = msg.content.trim().replace(/\s+/g, ' ').slice(0, 52);
    }
    conv.updatedAt = now;
    this._save();
    return msg;
  }

  clearConversation(conversationId) {
    const conv = this.getConversation(conversationId);
    if (!conv) return null;
    conv.messages = [];
    conv.updatedAt = new Date().toISOString();
    this._save();
    return conv;
  }

  deleteConversation(conversationId) {
    const id = String(conversationId || '').trim();
    const before = this.state.conversations.length;
    this.state.conversations = this.state.conversations.filter((c) => c.id !== id);
    if (this.state.conversations.length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  formatPromptWithHistory(conv, userPrompt, attachments = [], maxHistory = 10) {
    const lines = [];
    const recent = (Array.isArray(conv?.messages) ? conv.messages : []).slice(-maxHistory);
    if (recent.length > 0) {
      lines.push('--- Lịch sử hội thoại gần đây ---');
      for (const m of recent) {
        const who = m.role === 'assistant' ? 'Trợ lý' : 'Người dùng';
        const attNote = (m.attachments || []).length > 0
          ? ` [Đính kèm: ${(m.attachments || []).map((a) => a.savedLocation || a.filename).join(', ')}]`
          : '';
        lines.push(`${who}${attNote}: ${String(m.content || '').slice(0, 1200)}`);
      }
      lines.push('--- Yêu cầu mới ---');
    }
    if (Array.isArray(attachments) && attachments.length > 0) {
      lines.push('Tệp/ảnh người dùng đính kèm cho yêu cầu này:');
      for (const a of attachments) {
        lines.push(`- ${a.filename || 'file'} (${a.mimeType || 'binary'}) -> đã lưu tại: ${a.savedLocation || a.relPath || 'studio'}`);
      }
    }
    lines.push(String(userPrompt || '').trim());
    return lines.join('\n');
  }
}
