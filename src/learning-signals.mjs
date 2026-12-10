import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';
import { redactSecrets } from './secret-guard.mjs';
import { classifyTaskCategory } from './autonomous-router.mjs';

const DEFAULT_MAX_LINES = 5000;
const IMPLICIT_WINDOW_MS = 90 * 1000;

function normalizePromptForSimilarity(text = '') {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function promptJaccardSimilarity(a = '', b = '') {
  const na = normalizePromptForSimilarity(a);
  const nb = normalizePromptForSimilarity(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const setA = new Set(na.split(' ').filter((w) => w.length >= 2));
  const setB = new Set(nb.split(' ').filter((w) => w.length >= 2));
  if (setA.size === 0 || setB.size === 0) return na === nb ? 1 : 0;
  let inter = 0;
  for (const w of setA) {
    if (setB.has(w)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

export function normalizeRuntimeName(engine = '', runtime = '') {
  const r = String(runtime || '').trim().toLowerCase();
  if (['ollama', 'strata', 'basalt', 'cloud'].includes(r)) return r;
  const e = String(engine || '').trim().toLowerCase();
  if (e === 'strata' || e === 'basalt') return e;
  if (e === 'local-ai' || e === 'ollama') return 'ollama';
  return 'cloud';
}

export class LearningSignalsManager {
  constructor({ dataDir = DATA_DIR, maxLines = DEFAULT_MAX_LINES, onSignal = null, onFeedback = null } = {}) {
    this.dataDir = dataDir || DATA_DIR;
    this.filePath = path.join(this.dataDir, 'learning-signals.jsonl');
    this.maxLines = Math.max(5, Number(maxLines) || DEFAULT_MAX_LINES);
    this.onSignal = typeof onSignal === 'function' ? onSignal : null;
    this.onFeedback = typeof onFeedback === 'function' ? onFeedback : null;
  }

  _ensureDir() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
  }

  _readRawLines() {
    if (!fs.existsSync(this.filePath)) return [];
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      return raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    } catch {
      return [];
    }
  }

  _loadAllMerged() {
    const lines = this._readRawLines();
    const byId = new Map();
    const order = [];
    const byMsgId = new Map();

    for (const line of lines) {
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object') continue;
      if (parsed.kind === 'patch') {
        let target = parsed.targetId ? byId.get(parsed.targetId) : null;
        if (!target && parsed.targetMessageId) {
          const idByMsg = byMsgId.get(parsed.targetMessageId);
          if (idByMsg) target = byId.get(idByMsg);
        }
        if (target && parsed.patch && typeof parsed.patch === 'object') {
          Object.assign(target, parsed.patch);
        }
        continue;
      }
      const rec = { ...parsed };
      delete rec.kind;
      if (!rec.id) rec.id = `sig-${crypto.randomBytes(6).toString('hex')}`;
      byId.set(rec.id, rec);
      order.push(rec.id);
      if (rec.messageId) byMsgId.set(rec.messageId, rec.id);
    }

    return { records: order.map((id) => byId.get(id)).filter(Boolean), lineCount: lines.length };
  }

  _appendJsonLine(obj) {
    this._ensureDir();
    fs.appendFileSync(this.filePath, `${JSON.stringify(obj)}\n`, 'utf8');
  }

  _rotateIfNeeded(force = false) {
    const lines = this._readRawLines();
    if (!force && lines.length <= this.maxLines) return false;
    const { records } = this._loadAllMerged();
    const keepCount = Math.max(10, Math.floor(this.maxLines * 0.8));
    const trimmed = records.slice(-keepCount);
    const tmpPath = `${this.filePath}.tmp.${process.pid}.${Date.now()}`;
    const body = trimmed.map((r) => JSON.stringify(r)).join('\n') + (trimmed.length ? '\n' : '');
    fs.writeFileSync(tmpPath, body, 'utf8');
    fs.renameSync(tmpPath, this.filePath);
    return true;
  }

  recordInteraction(raw = {}) {
    const promptClean = redactSecrets(String(raw.promptExcerpt ?? raw.prompt ?? '')).slice(0, 800);
    const replyClean = redactSecrets(String(raw.replyExcerpt ?? raw.reply ?? '')).slice(0, 1600);
    const errorClean = raw.error ? redactSecrets(String(raw.error)).slice(0, 400) : null;
    const noteClean = raw.userNote ? redactSecrets(String(raw.userNote)).slice(0, 400) : '';
    const nowIso = raw.ts || new Date().toISOString();
    const nowMs = Date.parse(nowIso) || Date.now();
    const convId = String(raw.conversationId || '').trim();
    const runtime = normalizeRuntimeName(raw.engine, raw.runtime);
    const model = String(raw.model || '').trim() || runtime;
    const taskCategory = String(raw.taskCategory || '').trim() || classifyTaskCategory(promptClean);

    const { records } = this._loadAllMerged();
    if (convId) {
      for (let i = records.length - 1; i >= 0; i--) {
        const prev = records[i];
        if (!prev || prev.conversationId !== convId) continue;
        const prevMs = Date.parse(prev.ts || '') || 0;
        if (prevMs > 0 && nowMs - prevMs <= IMPLICIT_WINDOW_MS) {
          let detected = null;
          if (prev.runtime !== runtime || prev.model !== model) {
            detected = 'switched_model';
          } else if (promptJaccardSimilarity(prev.promptExcerpt, promptClean) >= 0.6) {
            detected = 'retry_within_90s';
          }
          if (detected && prev.implicitSignal !== detected) {
            this._appendJsonLine({
              kind: 'patch',
              targetId: prev.id,
              ts: nowIso,
              patch: { implicitSignal: detected }
            });
            prev.implicitSignal = detected;
            try { this.onSignal?.({ ...prev, _isUpdate: true }); } catch {}
          }
        }
        break;
      }
    }

    const record = {
      id: raw.id || `sig-${crypto.randomBytes(6).toString('hex')}`,
      ts: nowIso,
      conversationId: convId,
      messageId: String(raw.messageId || '').trim(),
      taskCategory,
      nodeId: String(raw.nodeId || '').trim(),
      runtime,
      model,
      numCtx: Number(raw.numCtx) || 0,
      latencyMs: Math.max(0, Number(raw.latencyMs) || 0),
      ttftMs: raw.ttftMs != null ? Math.max(0, Number(raw.ttftMs) || 0) : null,
      tokensPerSec: raw.tokensPerSec != null ? Math.max(0, Number(raw.tokensPerSec) || 0) : null,
      escalated: Boolean(raw.escalated),
      error: errorClean,
      implicitSignal: errorClean ? null : (raw.implicitSignal || 'completed_clean'),
      userVote: raw.userVote === 'up' || raw.userVote === 'down' ? raw.userVote : null,
      userNote: noteClean,
      promptExcerpt: promptClean,
      replyExcerpt: replyClean
    };

    this._appendJsonLine(record);
    this._rotateIfNeeded(false);

    try { this.onSignal?.(record); } catch {}
    return record;
  }

  recordFeedback({ signalId = '', messageId = '', vote, note = '', taskCategory = '', nodeId = '', runtime = '', model = '' } = {}) {
    const cleanVote = vote === 'up' || vote === 'down' ? vote : null;
    if (!cleanVote) {
      throw new Error('vote phải là "up" hoặc "down".');
    }
    const cleanSignalId = String(signalId || '').trim();
    const cleanMessageId = String(messageId || '').trim();
    if (!cleanSignalId && !cleanMessageId) {
      throw new Error('Cần signalId hoặc messageId để ghi phản hồi.');
    }
    const cleanNote = redactSecrets(String(note || '')).slice(0, 400);
    const nowIso = new Date().toISOString();

    const { records } = this._loadAllMerged();
    const existing = records.find(
      (r) => (cleanSignalId && r.id === cleanSignalId) || (cleanMessageId && r.messageId === cleanMessageId)
    );

    if (existing) {
      this._appendJsonLine({
        kind: 'patch',
        targetId: existing.id,
        targetMessageId: existing.messageId,
        ts: nowIso,
        patch: { userVote: cleanVote, userNote: cleanNote }
      });
      const updated = { ...existing, userVote: cleanVote, userNote: cleanNote };
      this._rotateIfNeeded(false);
      try { this.onFeedback?.(updated); } catch {}
      return updated;
    }

    const fallbackRecord = {
      id: cleanSignalId || `sig-${crypto.randomBytes(6).toString('hex')}`,
      ts: nowIso,
      conversationId: '',
      messageId: cleanMessageId,
      taskCategory: String(taskCategory || 'fast_chat').trim(),
      nodeId: String(nodeId || '').trim(),
      runtime: normalizeRuntimeName('', runtime),
      model: String(model || '').trim() || 'unknown',
      numCtx: 0,
      latencyMs: 0,
      ttftMs: null,
      tokensPerSec: null,
      escalated: false,
      error: null,
      implicitSignal: null,
      userVote: cleanVote,
      userNote: cleanNote,
      promptExcerpt: '',
      replyExcerpt: ''
    };
    this._appendJsonLine(fallbackRecord);
    this._rotateIfNeeded(false);
    try { this.onFeedback?.(fallbackRecord); } catch {}
    return fallbackRecord;
  }

  listSignals({ limit = 200, taskCategory = '', vote = '', nodeId = '' } = {}) {
    const { records } = this._loadAllMerged();
    const cat = String(taskCategory || '').trim();
    const v = String(vote || '').trim();
    const nid = String(nodeId || '').trim();
    const filtered = records.filter((r) => {
      if (cat && r.taskCategory !== cat) return false;
      if (v && r.userVote !== v) return false;
      if (nid && r.nodeId !== nid) return false;
      return true;
    });
    const cap = Math.max(1, Math.min(2000, Number(limit) || 200));
    return filtered.slice(-cap).reverse();
  }

  getLearningStats({ taskCategory = '', nodeId = '', runtime = '', model = '' } = {}) {
    const { records } = this._loadAllMerged();
    const groups = new Map();
    let totalAll = 0;
    let upAll = 0;
    let downAll = 0;
    let errAll = 0;

    for (const r of records) {
      if (taskCategory && r.taskCategory !== taskCategory) continue;
      if (nodeId && r.nodeId !== nodeId) continue;
      if (runtime && r.runtime !== runtime) continue;
      if (model && r.model !== model) continue;

      totalAll += 1;
      if (r.userVote === 'up') upAll += 1;
      if (r.userVote === 'down') downAll += 1;
      if (r.error) errAll += 1;

      const key = `${r.taskCategory}||${r.nodeId}||${r.runtime}||${r.model}`;
      let g = groups.get(key);
      if (!g) {
        g = {
          taskCategory: r.taskCategory,
          nodeId: r.nodeId,
          runtime: r.runtime,
          model: r.model,
          total: 0,
          upVotes: 0,
          downVotes: 0,
          errorCount: 0,
          retryCount: 0,
          escalatedCount: 0,
          latencySum: 0,
          latencyCount: 0,
          tpsSum: 0,
          tpsCount: 0
        };
        groups.set(key, g);
      }
      g.total += 1;
      if (r.userVote === 'up') g.upVotes += 1;
      if (r.userVote === 'down') g.downVotes += 1;
      if (r.error) g.errorCount += 1;
      if (r.implicitSignal === 'retry_within_90s' || r.implicitSignal === 'switched_model') g.retryCount += 1;
      if (r.escalated) g.escalatedCount += 1;
      if (Number(r.latencyMs) > 0) {
        g.latencySum += Number(r.latencyMs);
        g.latencyCount += 1;
      }
      if (Number(r.tokensPerSec) > 0) {
        g.tpsSum += Number(r.tokensPerSec);
        g.tpsCount += 1;
      }
    }

    const buckets = Array.from(groups.values()).map((g) => {
      const voted = g.upVotes + g.downVotes;
      const positiveSignals = g.upVotes + Math.max(0, g.total - voted - g.errorCount - g.retryCount);
      const satisfactionRate = g.total > 0 ? Number(((voted > 0 ? g.upVotes / voted : positiveSignals / g.total) * 100).toFixed(1)) : 0;
      const errorRate = g.total > 0 ? Number(((g.errorCount / g.total) * 100).toFixed(1)) : 0;
      return {
        taskCategory: g.taskCategory,
        nodeId: g.nodeId,
        runtime: g.runtime,
        model: g.model,
        total: g.total,
        upVotes: g.upVotes,
        downVotes: g.downVotes,
        satisfactionRate,
        errorCount: g.errorCount,
        errorRate,
        retryCount: g.retryCount,
        escalatedCount: g.escalatedCount,
        avgLatencyMs: g.latencyCount > 0 ? Math.round(g.latencySum / g.latencyCount) : 0,
        avgTokensPerSec: g.tpsCount > 0 ? Number((g.tpsSum / g.tpsCount).toFixed(1)) : 0
      };
    }).sort((a, b) => (b.total - a.total) || (b.satisfactionRate - a.satisfactionRate));

    return {
      ok: true,
      summary: {
        total: totalAll,
        upVotes: upAll,
        downVotes: downAll,
        errorCount: errAll,
        satisfactionRate: (upAll + downAll) > 0 ? Number(((upAll / (upAll + downAll)) * 100).toFixed(1)) : null
      },
      buckets
    };
  }

  getNegativeBacklog(limit = 20) {
    const { records } = this._loadAllMerged();
    const out = [];
    for (let i = records.length - 1; i >= 0 && out.length < limit; i--) {
      const r = records[i];
      if (r.userVote === 'down' || r.error) {
        out.push(r);
      }
    }
    return out;
  }
}
