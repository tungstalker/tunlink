import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';

const VALID_CATEGORIES = new Set(['bug', 'optimize', 'feature', 'ai-incident']);
const VALID_SEVERITIES = new Set(['critical', 'high', 'medium', 'low']);
const VALID_STATUSES = new Set(['open', 'triaged', 'testing', 'fixed', 'closed']);
const MAX_POSTS = 250;

function cleanLine(raw, maxLen = 180) {
  return String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function cleanBlock(raw, maxLen = 4000) {
  return String(raw || '').trim().slice(0, maxLen);
}

export class FeedbackForumManager {
  constructor({ dataDir = DATA_DIR } = {}) {
    this.dataDir = dataDir || DATA_DIR;
    this.filePath = path.join(this.dataDir, 'feedback-forum.json');
    this.state = this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { posts: [] };
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw || '{}');
      return {
        posts: Array.isArray(parsed.posts) ? parsed.posts : []
      };
    } catch {
      return { posts: [] };
    }
  }

  _save() {
    if (this.dataDir === DATA_DIR) ensureDataDir();
    else fs.mkdirSync(this.dataDir, { recursive: true });
    if (this.state.posts.length > MAX_POSTS) {
      this.state.posts = this.state.posts.slice(0, MAX_POSTS);
    }
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  getStats() {
    const posts = this.state.posts || [];
    return {
      total: posts.length,
      open: posts.filter((p) => p.status === 'open').length,
      triaged: posts.filter((p) => p.status === 'triaged').length,
      testing: posts.filter((p) => p.status === 'testing').length,
      fixed: posts.filter((p) => p.status === 'fixed' || p.status === 'closed').length,
      fromAi: posts.filter((p) => p.authorType === 'ai').length,
      bugs: posts.filter((p) => p.category === 'bug' || p.category === 'ai-incident').length
    };
  }

  list({ category = '', status = '', q = '', limit = 100 } = {}) {
    const cleanCat = String(category || '').trim().toLowerCase();
    const cleanStatus = String(status || '').trim().toLowerCase();
    const cleanQ = String(q || '').trim().toLowerCase();
    const max = Math.max(1, Math.min(250, Number(limit) || 100));

    return (this.state.posts || [])
      .filter((p) => {
        if (!p) return false;
        if (cleanCat && cleanCat !== 'all' && p.category !== cleanCat) return false;
        if (cleanStatus && cleanStatus !== 'all' && p.status !== cleanStatus) return false;
        if (cleanQ) {
          const hay = [p.title, p.body, p.component, p.authorName, p.expectedFix, p.diagnosticRef]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!hay.includes(cleanQ)) return false;
        }
        return true;
      })
      .slice(0, max);
  }

  getPost(id) {
    const cleanId = cleanLine(id, 80);
    return (this.state.posts || []).find((p) => p.id === cleanId) || null;
  }

  createPost(payload = {}, { dedupeWindowMs = 0 } = {}) {
    const title = cleanLine(payload.title, 180);
    const body = cleanBlock(payload.body, 5000);
    if (!title) throw new Error('Vui lòng nhập tiêu đề góp ý / lỗi.');
    if (!body) throw new Error('Vui lòng nhập nội dung chi tiết hoặc mô tả sự cố.');

    const rawCat = String(payload.category || 'bug').trim().toLowerCase();
    const category = VALID_CATEGORIES.has(rawCat) ? rawCat : 'bug';
    const rawSev = String(payload.severity || 'medium').trim().toLowerCase();
    const severity = VALID_SEVERITIES.has(rawSev) ? rawSev : 'medium';

    if (dedupeWindowMs > 0) {
      const cutoff = Date.now() - dedupeWindowMs;
      const existing = (this.state.posts || []).find(
        (p) =>
          p &&
          p.status !== 'fixed' &&
          p.status !== 'closed' &&
          p.title === title &&
          Date.parse(p.updatedAt || p.createdAt || 0) >= cutoff
      );
      if (existing) {
        existing.occurrences = Number(existing.occurrences || 1) + 1;
        existing.updatedAt = new Date().toISOString();
        this._save();
        return existing;
      }
    }

    const now = new Date().toISOString();
    const post = {
      id: `fb-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      title,
      body,
      category,
      severity,
      status: 'open',
      authorType: payload.authorType === 'ai' ? 'ai' : 'user',
      authorName: cleanLine(payload.authorName || (payload.authorType === 'ai' ? 'AI Swarm' : 'Người dùng'), 80),
      sourceNodeId: cleanLine(payload.sourceNodeId || '', 80),
      sourceNodeName: cleanLine(payload.sourceNodeName || '', 80),
      appVersion: cleanLine(payload.appVersion || '', 32),
      component: cleanLine(payload.component || 'Chung', 80),
      reproSteps: cleanBlock(payload.reproSteps || '', 2000),
      expectedFix: cleanBlock(payload.expectedFix || '', 2000),
      diagnosticRef: cleanLine(payload.diagnosticRef || '', 200),
      votes: Number(payload.votes || 0) || 1,
      occurrences: 1,
      comments: [],
      createdAt: now,
      updatedAt: now
    };

    this.state.posts.unshift(post);
    this._save();
    return post;
  }

  addComment(postId, { authorType = 'user', authorName = '', body = '' } = {}) {
    const post = this.getPost(postId);
    if (!post) throw new Error('Không tìm thấy bài viết góp ý.');
    const cleanBody = cleanBlock(body, 4000);
    if (!cleanBody) throw new Error('Vui lòng nhập nội dung bình luận.');
    const comment = {
      id: `cmt-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      authorType: authorType === 'ai' ? 'ai' : 'user',
      authorName: cleanLine(authorName || (authorType === 'ai' ? 'AI Reviewer' : 'Người dùng'), 80),
      body: cleanBody,
      createdAt: new Date().toISOString()
    };
    if (!Array.isArray(post.comments)) post.comments = [];
    post.comments.push(comment);
    post.updatedAt = new Date().toISOString();
    this._save();
    return { post, comment };
  }

  updateStatus(postId, status) {
    const post = this.getPost(postId);
    if (!post) throw new Error('Không tìm thấy bài viết góp ý.');
    const cleanStatus = String(status || '').trim().toLowerCase();
    if (!VALID_STATUSES.has(cleanStatus)) {
      throw new Error('Trạng thái không hợp lệ (open, triaged, testing, fixed, closed).');
    }
    post.status = cleanStatus;
    post.updatedAt = new Date().toISOString();
    this._save();
    return post;
  }

  upvote(postId) {
    const post = this.getPost(postId);
    if (!post) throw new Error('Không tìm thấy bài viết góp ý.');
    post.votes = Number(post.votes || 0) + 1;
    post.updatedAt = new Date().toISOString();
    this._save();
    return post;
  }

  deletePost(postId) {
    const cleanId = cleanLine(postId, 80);
    const before = this.state.posts.length;
    this.state.posts = this.state.posts.filter((p) => p.id !== cleanId);
    if (this.state.posts.length === before) throw new Error('Không tìm thấy bài viết để xóa.');
    this._save();
    return { ok: true, id: cleanId };
  }

  exportMarkdownReport() {
    const stats = this.getStats();
    const lines = [
      '# Báo cáo Diễn đàn Góp ý & Lỗi TunLink (Developer Export)',
      `- Tổng: **${stats.total}** bài | Đang mở: **${stats.open}** | Đang test: **${stats.testing}** | Đã sửa: **${stats.fixed}** | Từ AI: **${stats.fromAi}**`,
      `- Xuất lúc: ${new Date().toISOString()}`,
      ''
    ];
    const prioritized = [...(this.state.posts || [])].sort((a, b) => {
      const doneA = a.status === 'fixed' || a.status === 'closed' ? 1 : 0;
      const doneB = b.status === 'fixed' || b.status === 'closed' ? 1 : 0;
      if (doneA !== doneB) return doneA - doneB;
      return (b.votes || 0) - (a.votes || 0);
    });
    for (const p of prioritized) {
      lines.push(`## [${p.status.toUpperCase()}][${p.category.toUpperCase()}][${p.severity}] ${p.title}`);
      lines.push(`- ID: \`${p.id}\` | Thành phần: \`${p.component}\` | Nguồn: ${p.authorType === 'ai' ? '🤖' : '👤'} ${p.authorName}${p.sourceNodeName ? ` (${p.sourceNodeName})` : ''}${p.appVersion ? ` | v${p.appVersion}` : ''} | Votes: 👍 ${p.votes || 0}`);
      if (p.diagnosticRef) lines.push(`- Mã tham chiếu log/sự cố: \`${p.diagnosticRef}\``);
      lines.push('', p.body);
      if (p.reproSteps) lines.push('', `**Các bước tái hiện:**\n${p.reproSteps}`);
      if (p.expectedFix) lines.push('', `**Đề xuất hướng sửa / tối ưu:**\n${p.expectedFix}`);
      if (Array.isArray(p.comments) && p.comments.length > 0) {
        lines.push('', `**Trao đổi (${p.comments.length}):**`);
        for (const c of p.comments) {
          lines.push(`- [${c.authorType === 'ai' ? '🤖' : '👤'} ${c.authorName}]: ${c.body.replace(/\n+/g, ' ')}`);
        }
      }
      lines.push('');
    }
    return lines.join('\n');
  }
}
