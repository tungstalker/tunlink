import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';

const STOPWORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'from', 'as', 'and',
  'or', 'but', 'if', 'then', 'than', 'that', 'this', 'these', 'those',
  'it', 'its', 'you', 'your', 'we', 'our', 'i', 'me', 'my', 'do', 'does',
  'did', 'can', 'could', 'will', 'would', 'should', 'please', 'what',
  'how', 'why', 'when', 'where', 'which', 'who'
]);

export function extractMessageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content == null ? '' : String(content);
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && typeof part.text === 'string') return part.text;
      if (part && typeof part === 'object' && (part.type === 'image_url' || part.type === 'input_image')) {
        const url = typeof part.image_url === 'string' ? part.image_url : String(part.image_url?.url || '');
        return `[image:${sha256Short(url)}]`;
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

export function estimateTokens(input) {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    return trimmed ? Math.max(1, Math.ceil(trimmed.length / 4)) : 0;
  }
  if (!Array.isArray(input)) return 0;
  let total = 0;
  for (const m of input) {
    if (!m || typeof m !== 'object') continue;
    const text = extractMessageText(m.content);
    total += 4 + (text ? Math.ceil(text.length / 4) : 0);
  }
  return total;
}

function sha256Short(text) {
  return crypto.createHash('sha256').update(String(text || '')).digest('hex').slice(0, 16);
}

/**
 * Collapses redundant horizontal spaces and excessive blank lines while
 * preserving fenced code block indentation verbatim.
 */
export function normalizeWhitespacePreservingCode(text) {
  const raw = String(text || '');
  if (!raw) return '';
  const segments = raw.split(/(```[\s\S]*?```)/g);
  const out = [];
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg) continue;
    if (seg.startsWith('```') && seg.endsWith('```') && seg.length >= 6) {
      out.push(seg);
      continue;
    }
    const cleaned = seg
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t]+/g, ' ').trimEnd())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (cleaned) out.push(cleaned);
  }
  return out.join('\n\n').trim();
}

function buildExtractiveSummary(olderMessages = [], maxChars = 1200) {
  const lines = [];
  for (const m of olderMessages) {
    if (!m || typeof m !== 'object') continue;
    const role = String(m.role || 'user').toLowerCase();
    const text = normalizeWhitespacePreservingCode(extractMessageText(m.content));
    if (!text) continue;
    const firstSentence = text.split(/(?<=[.!?])\s+|\n+/)[0] || text;
    const snippet = firstSentence.length > 160 ? `${firstSentence.slice(0, 157)}...` : firstSentence;
    lines.push(`- ${role}: ${snippet}`);
  }
  const joined = lines.join('\n');
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, Math.max(0, maxChars - 3))}...`;
}

/**
 * Deterministically compresses chat messages:
 * - Deduplicates identical system prompts and merges multiple system messages
 * - Strips redundant whitespace outside code fences
 * - Compacts older conversation turns when history exceeds maxHistoryChars
 */
export function compressMessages(messages = [], { maxHistoryChars = 0, activeNumCtx = 0, keepRecentTurns = 4 } = {}) {
  const input = Array.isArray(messages) ? messages : [];
  const originalTokens = estimateTokens(input);
  const resolvedMaxHistoryChars = Number(maxHistoryChars) > 0
    ? Number(maxHistoryChars)
    : (Number(activeNumCtx) > 0 ? Math.max(8000, Math.floor(Number(activeNumCtx) * 3.5 * 0.55)) : 8000);

  const systemParts = [];
  const seenSystem = new Set();
  const nonSystem = [];

  for (const msg of input) {
    if (!msg || typeof msg !== 'object') continue;
    const role = String(msg.role || 'user').toLowerCase();
    if (role === 'system') {
      const cleaned = normalizeWhitespacePreservingCode(extractMessageText(msg.content));
      if (!cleaned) continue;
      const sig = sha256Short(cleaned.toLowerCase());
      if (!seenSystem.has(sig)) {
        seenSystem.add(sig);
        systemParts.push(cleaned);
      }
      continue;
    }

    if (typeof msg.content === 'string') {
      const cleaned = normalizeWhitespacePreservingCode(msg.content);
      if (!cleaned && !msg.tool_calls) continue;
      nonSystem.push({ ...msg, role, content: cleaned });
    } else if (Array.isArray(msg.content)) {
      const cleanedParts = msg.content.map((part) => {
        if (typeof part === 'string') return normalizeWhitespacePreservingCode(part);
        if (part && typeof part === 'object' && typeof part.text === 'string') {
          return { ...part, text: normalizeWhitespacePreservingCode(part.text) };
        }
        return part;
      });
      nonSystem.push({ ...msg, role, content: cleanedParts });
    } else {
      nonSystem.push({ ...msg, role });
    }
  }

  let summarized = false;
  let finalNonSystem = nonSystem;
  const totalNonSystemChars = nonSystem.reduce((acc, m) => acc + extractMessageText(m.content).length, 0);
  const keepCount = Math.max(1, Math.floor(Number(keepRecentTurns) || 4));
  const turnTrigger = resolvedMaxHistoryChars > 8000
    ? Math.max(keepCount + 4, Math.floor(resolvedMaxHistoryChars / 600))
    : (keepCount + 4);

  if ((totalNonSystemChars > resolvedMaxHistoryChars || nonSystem.length > turnTrigger) && nonSystem.length > keepCount) {
    const older = nonSystem.slice(0, nonSystem.length - keepCount);
    const recent = nonSystem.slice(nonSystem.length - keepCount);
    const summaryText = buildExtractiveSummary(older);
    if (summaryText) {
      summarized = true;
      finalNonSystem = [
        { role: 'system', content: `[Compressed earlier context (${older.length} turns)]\n${summaryText}` },
        ...recent
      ];
    }
  }

  const out = [];
  if (systemParts.length > 0) {
    out.push({ role: 'system', content: systemParts.join('\n\n') });
  }
  out.push(...finalNonSystem);

  const compressedTokens = estimateTokens(out);
  const tokensSaved = Math.max(0, originalTokens - compressedTokens);
  const compressionRatio = originalTokens > 0 ? Number((tokensSaved / originalTokens).toFixed(4)) : 0;

  return {
    messages: out,
    originalTokens,
    compressedTokens,
    tokensSaved,
    compressionRatio,
    summarized
  };
}

/**
 * Async variant that can use a fast local model (`summarizerFn`) for older turns
 * with automatic fallback to deterministic extractive compression.
 */
export async function compressMessagesWithSummarizer(
  messages = [],
  { maxHistoryChars = 0, activeNumCtx = 0, keepRecentTurns = 4, summarizerFn = null } = {}
) {
  const base = compressMessages(messages, { maxHistoryChars, activeNumCtx, keepRecentTurns });
  if (!base.summarized || typeof summarizerFn !== 'function') return base;

  const input = Array.isArray(messages) ? messages : [];
  const nonSystem = input.filter((m) => m && String(m.role || '').toLowerCase() !== 'system');
  const keepCount = Math.max(1, Math.floor(Number(keepRecentTurns) || 4));
  if (nonSystem.length <= keepCount) return base;

  const older = nonSystem.slice(0, nonSystem.length - keepCount);
  const olderTranscript = older
    .map((m) => `${m.role}: ${normalizeWhitespacePreservingCode(extractMessageText(m.content))}`)
    .join('\n')
    .slice(0, 6000);

  try {
    const aiSummary = await summarizerFn(olderTranscript);
    const cleanedSummary = normalizeWhitespacePreservingCode(String(aiSummary || ''));
    if (cleanedSummary) {
      const recent = nonSystem.slice(nonSystem.length - keepCount).map((m) => ({
        ...m,
        content: typeof m.content === 'string' ? normalizeWhitespacePreservingCode(m.content) : m.content
      }));
      const sysMsg = base.messages.find((m) => m.role === 'system' && !String(m.content).startsWith('[Compressed earlier context'));
      const out = [];
      if (sysMsg) out.push(sysMsg);
      out.push({ role: 'system', content: `[Compressed earlier context (${older.length} turns)]\n${cleanedSummary}` });
      out.push(...recent);
      const compressedTokens = estimateTokens(out);
      const tokensSaved = Math.max(0, base.originalTokens - compressedTokens);
      return {
        messages: out,
        originalTokens: base.originalTokens,
        compressedTokens,
        tokensSaved,
        compressionRatio: base.originalTokens > 0 ? Number((tokensSaved / base.originalTokens).toFixed(4)) : 0,
        summarized: true
      };
    }
  } catch {}
  return base;
}

function tokenizeForSimilarity(text) {
  const clean = String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .trim();
  if (!clean) return [];
  return clean.split(/\s+/).filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

function buildTermVector(text) {
  const tokens = tokenizeForSimilarity(text);
  const vec = new Map();
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    vec.set(tok, (vec.get(tok) || 0) + 1);
    if (i + 1 < tokens.length) {
      const bigram = `${tok}_${tokens[i + 1]}`;
      vec.set(bigram, (vec.get(bigram) || 0) + 0.7);
    }
  }
  let normSq = 0;
  for (const v of vec.values()) normSq += v * v;
  return { vec, norm: Math.sqrt(normSq) };
}

function cosineSimilarity(a, b) {
  if (!a || !b || a.norm === 0 || b.norm === 0) return 0;
  const [small, large] = a.vec.size <= b.vec.size ? [a.vec, b.vec] : [b.vec, a.vec];
  let dot = 0;
  for (const [k, v] of small.entries()) {
    const other = large.get(k);
    if (other) dot += v * other;
  }
  return dot / (a.norm * b.norm);
}

function normalizeMessagesForCache(messages = []) {
  const sysParts = [];
  const convParts = [];
  let hasMedia = false;

  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== 'object') continue;
    const role = String(m.role || 'user').toLowerCase();
    if (Array.isArray(m.content) && m.content.some((p) => p && (p.type === 'image_url' || p.type === 'input_image'))) {
      hasMedia = true;
    }
    const txt = normalizeWhitespacePreservingCode(extractMessageText(m.content));
    if (role === 'system') {
      sysParts.push(txt);
    } else {
      convParts.push({ role, text: txt });
    }
  }

  const systemHash = sha256Short(sysParts.join('\n\n'));
  const canonicalText = convParts.map((c) => `${c.role}:${c.text}`).join('\n');
  const queryText = convParts.length > 0 ? convParts[convParts.length - 1].text : '';

  return { systemHash, canonicalText, queryText, hasMedia, turnCount: convParts.length };
}

/**
 * Lightweight LRU + optional disk-persisted exact & semantic response cache.
 */
export class ResponseCache {
  constructor({
    maxEntries = 500,
    maxBytes = 10 * 1024 * 1024,
    ttlMs = 5 * 60 * 1000,
    semanticThreshold = 0.88,
    persistPath = null,
    now = () => Date.now()
  } = {}) {
    this.maxEntries = Math.max(10, Math.floor(Number(maxEntries) || 500));
    this.maxBytes = Math.max(64 * 1024, Math.floor(Number(maxBytes) || 10 * 1024 * 1024));
    this.ttlMs = Math.max(1000, Number(ttlMs) || 5 * 60 * 1000);
    this.semanticThreshold = Math.max(0.5, Math.min(0.99, Number(semanticThreshold) || 0.88));
    this.persistPath = persistPath ? path.resolve(String(persistPath)) : null;
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.entries = new Map();
    this.currentBytes = 0;
    this.stats = {
      hitsExact: 0,
      hitsSemantic: 0,
      misses: 0,
      tokensSaved: 0
    };
    this._flushTimer = null;
    this._loadFromDisk();
  }

  _loadFromDisk() {
    if (!this.persistPath) return;
    try {
      if (!fs.existsSync(this.persistPath)) return;
      const raw = JSON.parse(fs.readFileSync(this.persistPath, 'utf8'));
      const now = this.now();
      for (const item of Array.isArray(raw?.entries) ? raw.entries : []) {
        if (!item || !item.key || item.expiresAt <= now) continue;
        const vec = buildTermVector(item.queryText || item.canonicalText || '');
        const entry = {
          ...item,
          vec
        };
        this.entries.set(item.key, entry);
        this.currentBytes += Number(item.bytes) || 0;
      }
      this._evictIfNeeded();
    } catch {}
  }

  _scheduleFlush() {
    if (!this.persistPath || this._flushTimer) return;
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      this.flush();
    }, 500);
    if (typeof this._flushTimer.unref === 'function') this._flushTimer.unref();
  }

  flush() {
    if (this._flushTimer) {
      clearTimeout(this._flushTimer);
      this._flushTimer = null;
    }
    if (!this.persistPath) return false;
    try {
      fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
      const serializable = [];
      const now = this.now();
      for (const entry of this.entries.values()) {
        if (entry.expiresAt <= now) continue;
        serializable.push({
          key: entry.key,
          bucketKey: entry.bucketKey,
          model: entry.model,
          canonicalText: entry.canonicalText,
          queryText: entry.queryText,
          hasMedia: entry.hasMedia,
          turnCount: entry.turnCount,
          value: entry.value,
          tokensUsed: entry.tokensUsed,
          bytes: entry.bytes,
          createdAt: entry.createdAt,
          expiresAt: entry.expiresAt
        });
      }
      const tmp = `${this.persistPath}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries: serializable }), 'utf8');
      fs.renameSync(tmp, this.persistPath);
      return true;
    } catch {
      return false;
    }
  }

  _computeScope(model) {
    const m = String(model || 'auto').trim().toLowerCase() || 'auto';
    if (['auto', 'machine/auto', 'swarm/auto', 'swarm/fast', 'swarm/coding'].includes(m)) {
      return 'virtual:auto';
    }
    return `model:${m}`;
  }

  _deleteEntry(key) {
    const existing = this.entries.get(key);
    if (!existing) return;
    this.entries.delete(key);
    this.currentBytes = Math.max(0, this.currentBytes - (existing.bytes || 0));
  }

  _touchLru(key, entry) {
    this.entries.delete(key);
    this.entries.set(key, entry);
  }

  _evictIfNeeded() {
    while (this.entries.size > this.maxEntries || this.currentBytes > this.maxBytes) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      this._deleteEntry(oldestKey);
    }
  }

  get({ model = 'auto', messages = [], temperature = 0, noCache = false } = {}) {
    if (noCache || (temperature !== undefined && Number(temperature) > 0.4)) {
      return { hit: false, reason: 'bypassed' };
    }
    const norm = normalizeMessagesForCache(messages);
    const scope = this._computeScope(model);
    const bucketKey = `${scope}|${norm.systemHash}`;
    const exactKey = crypto
      .createHash('sha256')
      .update(`${bucketKey}|${norm.canonicalText}`)
      .digest('hex');

    const now = this.now();
    const exact = this.entries.get(exactKey);
    if (exact) {
      if (exact.expiresAt <= now) {
        this._deleteEntry(exactKey);
      } else {
        this._touchLru(exactKey, exact);
        const saved = Math.max(1, exact.tokensUsed || estimateTokens(messages));
        this.stats.hitsExact += 1;
        this.stats.tokensSaved += saved;
        return {
          hit: true,
          matchType: 'exact',
          similarity: 1,
          value: exact.value,
          cachedModel: exact.model,
          tokensSaved: saved
        };
      }
    }

    // Semantic match within identical modelScope + systemHash + turnCount bucket (single-turn or same-depth queries, non-media)
    if (!norm.hasMedia && norm.queryText.length >= 12) {
      const targetVec = buildTermVector(norm.queryText);
      const candidates = [];
      for (const entry of this.entries.values()) {
        if (entry.bucketKey === bucketKey && !entry.hasMedia && entry.turnCount === norm.turnCount) {
          candidates.push(entry);
        }
      }
      const recentCandidates = candidates.slice(-100);
      let bestEntry = null;
      let bestScore = 0;
      for (let i = recentCandidates.length - 1; i >= 0; i -= 1) {
        const entry = recentCandidates[i];
        if (entry.expiresAt <= now) {
          this._deleteEntry(entry.key);
          continue;
        }
        const sim = cosineSimilarity(targetVec, entry.vec);
        if (sim >= this.semanticThreshold && sim > bestScore) {
          bestScore = sim;
          bestEntry = entry;
          if (sim >= 0.98) break;
        }
      }
      if (bestEntry) {
        this._touchLru(bestEntry.key, bestEntry);
        const saved = Math.max(1, bestEntry.tokensUsed || estimateTokens(messages));
        this.stats.hitsSemantic += 1;
        this.stats.tokensSaved += saved;
        return {
          hit: true,
          matchType: 'semantic',
          similarity: Number(bestScore.toFixed(4)),
          value: bestEntry.value,
          cachedModel: bestEntry.model,
          tokensSaved: saved
        };
      }
    }

    this.stats.misses += 1;
    return { hit: false };
  }

  set({ model = 'auto', messages = [], value, tokensUsed = 0, ttlMs = this.ttlMs } = {}) {
    if (!value || (typeof value === 'object' && !String(value.content || '').trim())) return false;
    const norm = normalizeMessagesForCache(messages);
    const scope = this._computeScope(model);
    const bucketKey = `${scope}|${norm.systemHash}`;
    const key = crypto
      .createHash('sha256')
      .update(`${bucketKey}|${norm.canonicalText}`)
      .digest('hex');

    const now = this.now();
    const serializedVal = typeof value === 'string' ? { content: value } : value;
    const bytes = Buffer.byteLength(JSON.stringify(serializedVal), 'utf8') + Buffer.byteLength(norm.canonicalText, 'utf8');
    if (bytes > this.maxBytes * 0.25) return false;

    this._deleteEntry(key);
    const entry = {
      key,
      bucketKey,
      model: String(model || 'auto'),
      canonicalText: norm.canonicalText,
      queryText: norm.queryText,
      hasMedia: norm.hasMedia,
      turnCount: norm.turnCount,
      vec: buildTermVector(norm.queryText),
      value: serializedVal,
      tokensUsed: Math.max(1, Math.floor(Number(tokensUsed) || estimateTokens(messages))),
      bytes,
      createdAt: now,
      expiresAt: now + Math.max(1000, Number(ttlMs) || this.ttlMs)
    };

    this.entries.set(key, entry);
    this.currentBytes += bytes;
    this._evictIfNeeded();
    this._scheduleFlush();
    return true;
  }

  clear() {
    this.entries.clear();
    this.currentBytes = 0;
    if (this.persistPath) {
      try { fs.rmSync(this.persistPath, { force: true }); } catch {}
    }
  }

  getStats() {
    const totalHits = this.stats.hitsExact + this.stats.hitsSemantic;
    const totalLookups = totalHits + this.stats.misses;
    return {
      size: this.entries.size,
      bytes: this.currentBytes,
      hitsExact: this.stats.hitsExact,
      hitsSemantic: this.stats.hitsSemantic,
      totalHits,
      misses: this.stats.misses,
      hitRate: totalLookups > 0 ? Number((totalHits / totalLookups).toFixed(4)) : 0,
      tokensSaved: this.stats.tokensSaved
    };
  }
}

export const DEFAULT_RESPONSE_CACHE_PATH = path.join(DATA_DIR, 'response-cache.json');
