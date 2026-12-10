import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { redactSecrets, checkTextForSecrets } from './secret-guard.mjs';

const DEFAULT_OLLAMA_URL = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
const DEFAULT_EMBED_MODELS = ['nomic-embed-text', 'bge-m3'];
const MAX_CHUNKS = 2000;
const MAX_SUGGESTIONS = 200;

export function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  return Math.ceil(s.length / 3.5);
}

export function tokenizeText(raw) {
  const normalized = String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
  const tokens = normalized.match(/[a-z0-9_]{2,}/g) || [];
  return tokens;
}

function buildTermFreq(tokens) {
  const tf = Object.create(null);
  for (const t of tokens) {
    tf[t] = (tf[t] || 0) + 1;
  }
  return tf;
}

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = Number(a[i]) || 0;
    const y = Number(b[i]) || 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

function splitMarkdownIntoChunks(text, maxChars = 1100, overlap = 150) {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const sections = clean.split(/\n(?=#{1,3}\s+)/);
  const chunks = [];
  for (const sec of sections) {
    const trimmed = sec.trim();
    if (!trimmed) continue;
    if (trimmed.length <= maxChars) {
      chunks.push(trimmed);
      continue;
    }
    let start = 0;
    while (start < trimmed.length) {
      let end = Math.min(trimmed.length, start + maxChars);
      if (end < trimmed.length) {
        const nl = trimmed.lastIndexOf('\n', end);
        if (nl > start + Math.floor(maxChars * 0.5)) end = nl;
      }
      const part = trimmed.slice(start, end).trim();
      if (part) chunks.push(part);
      if (end >= trimmed.length) break;
      start = Math.max(end - overlap, start + 1);
    }
  }
  return chunks;
}

function walkMarkdownFiles(dir, out = []) {
  if (!dir || !fs.existsSync(dir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkMarkdownFiles(full, out);
    } else if (ent.isFile() && /\.(?:md|txt)$/i.test(ent.name)) {
      out.push(full);
    }
  }
  return out;
}

export class LocalMemoryManager {
  constructor({
    dataDir = DATA_DIR,
    ollamaUrl = DEFAULT_OLLAMA_URL,
    embedModels = DEFAULT_EMBED_MODELS,
    embedFn = null,
    disableNetworkEmbed = false
  } = {}) {
    this.dataDir = dataDir || DATA_DIR;
    this.indexPath = path.join(this.dataDir, 'memory-index.json');
    this.suggestionsPath = path.join(this.dataDir, 'suggested-skills.json');
    this.ollamaUrl = String(ollamaUrl || DEFAULT_OLLAMA_URL).replace(/\/+$/, '');
    this.embedModels = Array.isArray(embedModels) && embedModels.length ? embedModels : DEFAULT_EMBED_MODELS;
    this.embedFn = typeof embedFn === 'function' ? embedFn : null;
    this.disableNetworkEmbed = Boolean(disableNetworkEmbed);
    this._embedUnavailableUntil = 0;
    this._activeEmbedModel = '';
    this.index = this._loadIndex();
    this.suggestions = this._loadSuggestions();
  }

  _ensureDir() {
    if (this.dataDir === DATA_DIR) ensureDataDir();
    else fs.mkdirSync(this.dataDir, { recursive: true });
  }

  _loadIndex() {
    try {
      if (!fs.existsSync(this.indexPath)) {
        return { version: 1, backend: 'bm25', embedModel: '', updatedAt: null, chunks: [] };
      }
      const parsed = JSON.parse(fs.readFileSync(this.indexPath, 'utf8') || '{}');
      return {
        version: 1,
        backend: parsed.backend || 'bm25',
        embedModel: parsed.embedModel || '',
        updatedAt: parsed.updatedAt || null,
        chunks: Array.isArray(parsed.chunks) ? parsed.chunks : []
      };
    } catch {
      return { version: 1, backend: 'bm25', embedModel: '', updatedAt: null, chunks: [] };
    }
  }

  _saveIndex() {
    this._ensureDir();
    this.index.updatedAt = new Date().toISOString();
    const tmp = `${this.indexPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.index, null, 2), 'utf8');
    fs.renameSync(tmp, this.indexPath);
  }

  _loadSuggestions() {
    try {
      if (!fs.existsSync(this.suggestionsPath)) return [];
      const parsed = JSON.parse(fs.readFileSync(this.suggestionsPath, 'utf8') || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  _saveSuggestions() {
    this._ensureDir();
    const tmp = `${this.suggestionsPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.suggestions.slice(0, MAX_SUGGESTIONS), null, 2), 'utf8');
    fs.renameSync(tmp, this.suggestionsPath);
  }

  async _tryEmbed(text) {
    const clean = String(text || '').trim().slice(0, 4000);
    if (!clean) return null;
    if (this.embedFn) {
      try {
        const res = await this.embedFn(clean);
        if (Array.isArray(res) && res.length > 0) {
          this._activeEmbedModel = this._activeEmbedModel || 'custom-embed';
          return res;
        }
      } catch {
        return null;
      }
      return null;
    }
    if (this.disableNetworkEmbed) return null;
    if (Date.now() < this._embedUnavailableUntil) return null;

    const modelsToTry = this._activeEmbedModel
      ? [this._activeEmbedModel, ...this.embedModels.filter((m) => m !== this._activeEmbedModel)]
      : this.embedModels;

    for (const model of modelsToTry) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      try {
        const resp = await fetch(`${this.ollamaUrl}/api/embed`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, input: clean }),
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!resp.ok) continue;
        const data = await resp.json();
        const vec = Array.isArray(data?.embeddings?.[0])
          ? data.embeddings[0]
          : (Array.isArray(data?.embedding) ? data.embedding : null);
        if (vec && vec.length > 0) {
          this._activeEmbedModel = model;
          return vec;
        }
      } catch {
        clearTimeout(timer);
      }
    }
    // Back off network embed attempts for 60s when Ollama / embed model is unavailable.
    this._embedUnavailableUntil = Date.now() + 60_000;
    return null;
  }

  async addMemory({
    id = '',
    title = '',
    content = '',
    source = 'manual',
    sourceRef = '',
    tags = [],
    projectKey = ''
  } = {}) {
    const sanitizedContent = redactSecrets(String(content || '').trim());
    if (!sanitizedContent) throw new Error('Nội dung ký ức trống.');
    const sanitizedTitle = redactSecrets(String(title || sourceRef || 'Ký ức').trim()).slice(0, 180);
    const cleanSource = String(source || 'manual').trim().slice(0, 60) || 'manual';
    const cleanRef = String(sourceRef || '').trim().slice(0, 240);
    const cleanProject = String(projectKey || '').trim().slice(0, 160);
    const cleanTags = Array.isArray(tags)
      ? tags.map((t) => String(t || '').trim().slice(0, 48)).filter(Boolean).slice(0, 12)
      : [];

    const secretCheck = checkTextForSecrets(sanitizedContent);
    if (!secretCheck.ok && secretCheck.findings?.length) {
      // redactSecrets already masks standard tokens, guard extra private keys.
      if (sanitizedContent.includes('BEGIN') && sanitizedContent.includes('PRIVATE KEY')) {
        throw new Error('Từ chối lưu nội dung chứa Private Key vào bộ nhớ.');
      }
    }

    const hash = crypto.createHash('sha1').update(`${cleanSource}|${sanitizedTitle}|${sanitizedContent}`).digest('hex').slice(0, 16);
    const existingIdx = id
      ? this.index.chunks.findIndex((c) => c.id === id)
      : this.index.chunks.findIndex((c) => c.hash === hash);

    const tokens = tokenizeText(`${sanitizedTitle} ${cleanTags.join(' ')} ${sanitizedContent}`);
    const embedding = await this._tryEmbed(`${sanitizedTitle}\n${sanitizedContent}`);
    if (embedding) {
      this.index.backend = 'hybrid-embed';
      this.index.embedModel = this._activeEmbedModel || this.embedModels[0];
    }

    const now = new Date().toISOString();
    const prev = existingIdx >= 0 ? this.index.chunks[existingIdx] : null;
    const entry = {
      id: prev?.id || id || `mem-${hash}`,
      hash,
      title: sanitizedTitle,
      content: sanitizedContent.slice(0, 2400),
      source: cleanSource,
      sourceRef: cleanRef,
      tags: cleanTags,
      projectKey: cleanProject,
      tokensLen: tokens.length,
      tf: buildTermFreq(tokens),
      embedding: embedding || prev?.embedding || null,
      createdAt: prev?.createdAt || now,
      updatedAt: now
    };

    if (existingIdx >= 0) {
      this.index.chunks[existingIdx] = entry;
    } else {
      this.index.chunks.unshift(entry);
      if (this.index.chunks.length > MAX_CHUNKS) {
        this.index.chunks = this.index.chunks.slice(0, MAX_CHUNKS);
      }
    }
    this._saveIndex();
    return this._toPublicChunk(entry);
  }

  _toPublicChunk(chunk, score = undefined) {
    const out = {
      id: chunk.id,
      title: chunk.title,
      content: chunk.content,
      source: chunk.source,
      sourceRef: chunk.sourceRef,
      tags: chunk.tags || [],
      projectKey: chunk.projectKey || '',
      hasEmbedding: Boolean(Array.isArray(chunk.embedding) && chunk.embedding.length > 0),
      updatedAt: chunk.updatedAt
    };
    if (score !== undefined) out.score = Number(score.toFixed(4));
    return out;
  }

  listMemories({ source = '', projectKey = '', limit = 50 } = {}) {
    const src = String(source || '').trim();
    const pk = String(projectKey || '').trim();
    const max = Math.max(1, Math.min(200, Number(limit) || 50));
    return this.index.chunks
      .filter((c) => (!src || c.source === src) && (!pk || !c.projectKey || c.projectKey === pk))
      .slice(0, max)
      .map((c) => this._toPublicChunk(c));
  }

  deleteMemory(id) {
    const cleanId = String(id || '').trim();
    const before = this.index.chunks.length;
    this.index.chunks = this.index.chunks.filter((c) => c.id !== cleanId);
    if (this.index.chunks.length === before) {
      throw new Error('Không tìm thấy mục ký ức để xóa.');
    }
    this._saveIndex();
    return { ok: true, id: cleanId };
  }

  async reindex({
    vaultDir = path.join(this.dataDir, 'obsidian-vault'),
    learningSignals = null,
    selfEvolve = null,
    includeObsidian = true,
    includeSignals = true,
    includeEvolve = true,
    clearAutoSources = false
  } = {}) {
    if (clearAutoSources) {
      this.index.chunks = this.index.chunks.filter((c) => c.source === 'manual');
    }

    let addedOrUpdated = 0;
    const sourcesScanned = { obsidianFiles: 0, positiveSignals: 0, solvedIssues: 0 };

    // 1. Obsidian Vault markdown notes
    if (includeObsidian && vaultDir && fs.existsSync(vaultDir)) {
      const files = walkMarkdownFiles(vaultDir).slice(0, 200);
      for (const filePath of files) {
        let raw = '';
        try {
          raw = fs.readFileSync(filePath, 'utf8');
        } catch {
          continue;
        }
        const rel = path.relative(vaultDir, filePath);
        const chunks = splitMarkdownIntoChunks(raw, 1100, 140).slice(0, 12);
        sourcesScanned.obsidianFiles += 1;
        for (let i = 0; i < chunks.length; i += 1) {
          await this.addMemory({
            title: `${path.basename(filePath, path.extname(filePath))}${chunks.length > 1 ? ` (#${i + 1})` : ''}`,
            content: chunks[i],
            source: 'obsidian',
            sourceRef: rel,
            tags: ['obsidian', path.dirname(rel).split(path.sep)[0] || 'vault'].filter((t) => t && t !== '.')
          });
          addedOrUpdated += 1;
        }
      }
    }

    // 2. Positive Learning Signals
    if (includeSignals && learningSignals && typeof learningSignals.listSignals === 'function') {
      const positives = learningSignals.listSignals({ vote: 'up', limit: 80 });
      for (const sig of positives) {
        const prompt = String(sig.promptExcerpt || sig.prompt || '').trim();
        const answer = String(sig.replyExcerpt || sig.answer || '').trim();
        if (!prompt || !answer) continue;
        sourcesScanned.positiveSignals += 1;
        await this.addMemory({
          title: `Hội thoại 👍: ${prompt.slice(0, 72)}`,
          content: `Yêu cầu: ${prompt}\n\nGiải pháp đạt chuẩn (${sig.model || 'AI'}): ${answer.slice(0, 1500)}`,
          source: 'learning_signal',
          sourceRef: sig.id || '',
          tags: [sig.taskCategory || 'fast_chat', sig.model || 'ai'].filter(Boolean)
        });
        addedOrUpdated += 1;
      }
    }

    // 3. Verified / Published Self-Evolve issues
    if (includeEvolve && selfEvolve && typeof selfEvolve.getPublicState === 'function') {
      const ev = selfEvolve.getPublicState();
      const issues = Array.isArray(ev?.issues) ? ev.issues : [];
      for (const issue of issues) {
        if (!['verified', 'published', 'awaiting_review'].includes(issue.status)) continue;
        sourcesScanned.solvedIssues += 1;
        const summary = [
          `Vấn đề: ${issue.title || ''}`,
          issue.description ? `Chi tiết: ${issue.description}` : '',
          issue.fileHint ? `File: ${issue.fileHint}` : '',
          issue.lastVerifyOutput ? `Kiểm tra: ${String(issue.lastVerifyOutput).slice(0, 600)}` : ''
        ].filter(Boolean).join('\n');
        await this.addMemory({
          title: `Self-Evolve Fix: ${String(issue.title || issue.id).slice(0, 80)}`,
          content: summary,
          source: 'self_evolve',
          sourceRef: issue.id || '',
          tags: ['fix', issue.category || 'evolve']
        });
        addedOrUpdated += 1;
      }
    }

    return {
      ok: true,
      totalChunks: this.index.chunks.length,
      addedOrUpdated,
      backend: this.index.backend,
      embedModel: this.index.embedModel,
      sourcesScanned
    };
  }

  async search(query, { topK = 3, projectKey = '', minScore = 0.05 } = {}) {
    const cleanQuery = String(query || '').trim();
    if (!cleanQuery || this.index.chunks.length === 0) {
      return { ok: true, backend: this.index.backend || 'bm25', items: [] };
    }

    const qTokens = tokenizeText(cleanQuery);
    const qEmbed = await this._tryEmbed(cleanQuery);
    const pk = String(projectKey || '').trim();

    const pool = this.index.chunks.filter((c) => !pk || !c.projectKey || c.projectKey === pk);
    const N = Math.max(1, pool.length);
    const avgLen = pool.reduce((acc, c) => acc + (c.tokensLen || 1), 0) / N;

    // Document frequencies for query terms
    const df = Object.create(null);
    const uniqQ = [...new Set(qTokens)];
    for (const term of uniqQ) {
      let count = 0;
      for (const chunk of pool) {
        if (chunk.tf && chunk.tf[term] > 0) count += 1;
      }
      df[term] = count;
    }

    const k1 = 1.4;
    const b = 0.75;
    let rawBm25Scores = [];
    let usedEmbed = false;

    const scored = pool.map((chunk) => {
      let bm25 = 0;
      const dl = Math.max(1, chunk.tokensLen || 1);
      for (const term of uniqQ) {
        const tf = chunk.tf?.[term] || 0;
        if (tf === 0) continue;
        const idf = Math.log(1 + (N - (df[term] || 0) + 0.5) / ((df[term] || 0) + 0.5));
        const num = tf * (k1 + 1);
        const den = tf + k1 * (1 - b + b * (dl / Math.max(1, avgLen)));
        bm25 += idf * (num / den);
      }
      rawBm25Scores.push(bm25);
      const embedSim = qEmbed && Array.isArray(chunk.embedding) ? Math.max(0, cosineSimilarity(qEmbed, chunk.embedding)) : 0;
      if (embedSim > 0) usedEmbed = true;
      return { chunk, bm25, embedSim };
    });

    const maxBm25 = Math.max(1e-9, ...rawBm25Scores);
    const results = scored
      .map(({ chunk, bm25, embedSim }) => {
        const normBm25 = maxBm25 > 0 ? bm25 / maxBm25 : 0;
        let combined = usedEmbed && Array.isArray(chunk.embedding)
          ? embedSim * 0.65 + normBm25 * 0.35
          : bm25;
        if (chunk.source === 'self_evolve') combined *= 1.08;
        if (pk && chunk.projectKey === pk) combined *= 1.12;
        return { chunk, score: combined };
      })
      .filter((r) => r.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(1, Math.min(10, Number(topK) || 3)));

    return {
      ok: true,
      backend: usedEmbed ? `hybrid (${this._activeEmbedModel || this.index.embedModel || 'embed'})` : 'bm25',
      items: results.map((r) => this._toPublicChunk(r.chunk, r.score))
    };
  }

  async buildPromptContext(query, { topK = 3, maxTokens = 1500, projectKey = '' } = {}) {
    const res = await this.search(query, { topK, projectKey });
    if (!res.items.length) return { context: '', items: [], tokens: 0, backend: res.backend };

    const header = '[BỘ NHỚ DÀI HẠN LIÊN QUAN (Local RAG - Top ký ức phù hợp)]:';
    const maxChars = Math.max(200, Math.floor((Number(maxTokens) || 1500) * 3.5));
    const lines = [header];
    const used = [];

    for (const item of res.items) {
      const block = `- [${item.source}] ${item.title}: ${item.content}`;
      const candidate = [...lines, block].join('\n');
      if (candidate.length > maxChars) {
        const remaining = maxChars - lines.join('\n').length - 20;
        if (remaining > 80) {
          lines.push(`- [${item.source}] ${item.title}: ${item.content.slice(0, remaining)}...`);
          used.push(item);
        }
        break;
      }
      lines.push(block);
      used.push(item);
    }

    if (used.length === 0) return { context: '', items: [], tokens: 0, backend: res.backend };
    const context = lines.join('\n');
    return {
      context,
      items: used,
      tokens: estimateTokens(context),
      backend: res.backend
    };
  }

  proposeSuggestion({
    kind = 'skill',
    name = '',
    description = '',
    content = '',
    triggerKeywords = [],
    priority = 'high',
    scope = 'global',
    projectKey = '',
    source = 'auto',
    reason = '',
    confidence = 0.75
  } = {}) {
    const cleanKind = String(kind).toLowerCase() === 'rule' ? 'rule' : 'skill';
    const cleanName = redactSecrets(String(name || '').trim()).slice(0, 80);
    const cleanContent = redactSecrets(String(content || '').trim()).slice(0, 2000);
    if (!cleanName || !cleanContent) throw new Error('Thiếu tên hoặc nội dung đề xuất Skill/Rule.');

    const dup = this.suggestions.find(
      (s) => s.status === 'pending' && s.kind === cleanKind && s.name.toLowerCase() === cleanName.toLowerCase()
    );
    if (dup) return dup;

    const entry = {
      id: `sug-${crypto.randomBytes(4).toString('hex')}`,
      kind: cleanKind,
      name: cleanName,
      description: redactSecrets(String(description || '').trim()).slice(0, 220),
      content: cleanContent,
      triggerKeywords: Array.isArray(triggerKeywords) ? triggerKeywords.slice(0, 12) : [],
      priority: ['always', 'high', 'normal'].includes(priority) ? priority : 'high',
      scope: scope === 'project' && projectKey ? 'project' : 'global',
      projectKey: scope === 'project' ? String(projectKey || '').slice(0, 160) : '',
      source: String(source || 'auto').slice(0, 60),
      reason: redactSecrets(String(reason || '').trim()).slice(0, 300),
      confidence: Math.max(0, Math.min(1, Number(confidence) || 0.75)),
      status: 'pending',
      createdAt: new Date().toISOString(),
      reviewedAt: null,
      appliedId: null
    };
    this.suggestions.unshift(entry);
    this._saveSuggestions();
    return entry;
  }

  generateSuggestionsFromSignals(learningSignals, { minCount = 2 } = {}) {
    if (!learningSignals || typeof learningSignals.listSignals !== 'function') return [];
    const created = [];

    // 1. Recurring dislike reasons -> propose defensive Rules
    const negatives = learningSignals.listSignals({ vote: 'down', limit: 150 });
    const byReason = new Map();
    for (const n of negatives) {
      const reason = String(n.userNote || n.dislikeReason || '').trim();
      if (!reason) continue;
      if (!byReason.has(reason)) byReason.set(reason, []);
      byReason.get(reason).push(n);
    }

    for (const [reason, items] of byReason.entries()) {
      if (items.length < minCount) continue;
      const sampleTask = items[0]?.taskCategory || 'chung';
      const sug = this.proposeSuggestion({
        kind: 'rule',
        name: `Phòng tránh: ${reason}`,
        description: `Tự đề xuất sau ${items.length} phản hồi 👎 về "${reason}"`,
        content: `Khi xử lý tác vụ (${sampleTask}), kiểm tra kỹ để tránh lỗi "${reason}". Luôn đọc lại dữ liệu ngữ cảnh thực tế, trích dẫn đường dẫn file chính xác và xác minh kết quả trước khi trả lời.`,
        priority: 'high',
        source: 'learning_signals',
        reason: `Phát hiện ${items.length} lần người dùng đánh giá 👎 (${reason})`,
        confidence: Math.min(0.95, 0.55 + items.length * 0.1)
      });
      created.push(sug);
    }

    // 2. Recurring high-rated task patterns -> propose reusable Skills
    const positives = learningSignals.listSignals({ vote: 'up', limit: 150 });
    const byTask = new Map();
    for (const p of positives) {
      const tt = String(p.taskCategory || '').trim();
      if (!tt || tt === 'general') continue;
      if (!byTask.has(tt)) byTask.set(tt, []);
      byTask.get(tt).push(p);
    }

    for (const [taskType, items] of byTask.entries()) {
      if (items.length < Math.max(2, minCount)) continue;
      const topModel = items[0]?.model || 'AI';
      const sample = String(items[0]?.promptExcerpt || items[0]?.prompt || '').slice(0, 140);
      const sug = this.proposeSuggestion({
        kind: 'skill',
        name: `Quy trình chuẩn cho ${taskType}`,
        description: `Rút trích từ ${items.length} lượt 👍 thuộc nhóm ${taskType}`,
        content: `Khi nhận yêu cầu thuộc nhóm "${taskType}" (ví dụ: "${sample}"), ưu tiên giải thích ngắn gọn từng bước, đưa ra lệnh hoặc code có thể chạy ngay và kiểm chứng đầu ra rõ ràng (mẫu đạt chuẩn bởi ${topModel}).`,
        triggerKeywords: [taskType],
        source: 'learning_signals',
        reason: `${items.length} lượt 👍 liên tiếp ở nhóm tác vụ "${taskType}"`,
        confidence: Math.min(0.95, 0.5 + items.length * 0.1)
      });
      created.push(sug);
    }

    return created;
  }

  listSuggestions({ status = '' } = {}) {
    const cleanStatus = String(status || '').trim().toLowerCase();
    return this.suggestions.filter((s) => !cleanStatus || s.status === cleanStatus);
  }

  approveSuggestion(id, { localAiSkills = null } = {}) {
    const cleanId = String(id || '').trim();
    const item = this.suggestions.find((s) => s.id === cleanId);
    if (!item) throw new Error('Không tìm thấy đề xuất Skill/Rule.');
    if (item.status === 'approved') return { ok: true, suggestion: item, applied: null };

    let applied = null;
    if (localAiSkills) {
      if (item.kind === 'rule' && typeof localAiSkills.upsertRule === 'function') {
        applied = localAiSkills.upsertRule({
          name: item.name,
          priority: item.priority,
          content: item.content,
          scope: item.scope,
          projectKey: item.projectKey,
          enabled: true
        });
      } else if (typeof localAiSkills.upsertSkill === 'function') {
        applied = localAiSkills.upsertSkill({
          name: item.name,
          description: item.description,
          triggerKeywords: item.triggerKeywords,
          content: item.content,
          scope: item.scope,
          projectKey: item.projectKey,
          enabled: true
        });
      }
    }

    item.status = 'approved';
    item.reviewedAt = new Date().toISOString();
    item.appliedId = applied?.id || null;
    this._saveSuggestions();
    return { ok: true, suggestion: item, applied };
  }

  rejectSuggestion(id, reason = '') {
    const cleanId = String(id || '').trim();
    const item = this.suggestions.find((s) => s.id === cleanId);
    if (!item) throw new Error('Không tìm thấy đề xuất Skill/Rule.');
    item.status = 'rejected';
    item.rejectReason = String(reason || '').trim().slice(0, 200);
    item.reviewedAt = new Date().toISOString();
    this._saveSuggestions();
    return { ok: true, suggestion: item };
  }

  getPublicState() {
    const pendingSuggestions = this.suggestions.filter((s) => s.status === 'pending');
    return {
      ok: true,
      totalChunks: this.index.chunks.length,
      backend: this.index.backend || 'bm25',
      embedModel: this.index.embedModel || '',
      updatedAt: this.index.updatedAt,
      pendingSuggestionsCount: pendingSuggestions.length,
      suggestions: this.suggestions.slice(0, 60),
      recentMemories: this.listMemories({ limit: 25 })
    };
  }
}

export default LocalMemoryManager;
