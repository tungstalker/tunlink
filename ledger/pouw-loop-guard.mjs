// TunLink PoUW - Loop, Spam & Semantic Dedup Guard.
// Protects against duplicate prompts, paraphrased reward farming (cosine > 0.92),
// runaway retries/token usage per root_task_id, and daily reward pool drain.

import { sha256Hex } from './crypto-wallet.mjs';

export const DEFAULT_SEMANTIC_THRESHOLD = 0.92;
export const DEFAULT_DEDUP_WINDOW_MS = 60 * 60 * 1000;
export const DEFAULT_DAILY_CAP = 500;

export function normalizePrompt(text = '') {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function exactPromptHash(text = '') {
  return sha256Hex(normalizePrompt(text));
}

export function textToVector(text = '') {
  const norm = normalizePrompt(text);
  const vec = new Map();
  if (!norm) return vec;

  const words = norm.split(' ').filter(Boolean);
  for (const w of words) {
    const key = `w:${w}`;
    vec.set(key, (vec.get(key) || 0) + 1);
  }
  const compact = norm.replace(/\s+/g, ' ');
  if (compact.length >= 3) {
    for (let i = 0; i <= compact.length - 3; i++) {
      const key = `c:${compact.slice(i, i + 3)}`;
      vec.set(key, (vec.get(key) || 0) + 0.5);
    }
  }
  return vec;
}

export function cosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB) return 0;

  // Dense numeric arrays (e.g., external embedding vectors).
  if (Array.isArray(vecA) && Array.isArray(vecB)) {
    const len = Math.min(vecA.length, vecB.length);
    if (len === 0) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < len; i++) {
      const a = Number(vecA[i]) || 0;
      const b = Number(vecB[i]) || 0;
      dot += a * b;
      normA += a * a;
      normB += b * b;
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    return denom > 0 ? dot / denom : 0;
  }

  const mapA = vecA instanceof Map ? vecA : new Map(Object.entries(vecA));
  const mapB = vecB instanceof Map ? vecB : new Map(Object.entries(vecB));
  if (mapA.size === 0 || mapB.size === 0) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const v of mapA.values()) {
    const n = Number(v) || 0;
    normA += n * n;
  }
  for (const [k, v] of mapB.entries()) {
    const b = Number(v) || 0;
    normB += b * b;
    if (mapA.has(k)) {
      dot += (Number(mapA.get(k)) || 0) * b;
    }
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

function utcDayKey(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export class PouwLoopGuard {
  constructor({
    semanticThreshold = DEFAULT_SEMANTIC_THRESHOLD,
    windowMs = DEFAULT_DEDUP_WINDOW_MS,
    onSemanticDuplicate = 'reject',
    dailyCap = DEFAULT_DAILY_CAP,
    mode = 'shadow',
    clock = () => Date.now(),
    maxEntriesPerOwner = 250
  } = {}) {
    this.semanticThreshold = Number.isFinite(Number(semanticThreshold))
      ? Math.max(0.5, Math.min(0.9999, Number(semanticThreshold)))
      : DEFAULT_SEMANTIC_THRESHOLD;
    this.windowMs = Math.max(1000, Number(windowMs) || DEFAULT_DEDUP_WINDOW_MS);
    this.onSemanticDuplicate = onSemanticDuplicate === 'no_reward' ? 'no_reward' : 'reject';
    this.dailyCap = Math.max(0, Math.floor(Number(dailyCap ?? DEFAULT_DAILY_CAP)));
    this.mode = String(mode || 'shadow');
    this.clock = typeof clock === 'function' ? clock : () => Date.now();
    this.maxEntriesPerOwner = Math.max(10, Math.floor(Number(maxEntriesPerOwner) || 250));

    this.ownerPrompts = new Map(); // owner_id -> Array<{ hash, vector, at }>
    this.rootBudgets = new Map(); // root_task_id -> { token_budget, tokens_used, max_retries, retries, wall_clock_timeout_ms, created_at }
    this.dailyUsage = new Map(); // YYYY-MM-DD -> consumed
  }

  _pruneOwner(ownerId, nowMs) {
    const list = this.ownerPrompts.get(ownerId) || [];
    const cutoff = nowMs - this.windowMs;
    const kept = list.filter((e) => e.at >= cutoff);
    if (kept.length > this.maxEntriesPerOwner) {
      kept.splice(0, kept.length - this.maxEntriesPerOwner);
    }
    this.ownerPrompts.set(ownerId, kept);
    return kept;
  }

  checkPrompt({ owner_id, prompt, embedding = null, nowMs = this.clock() } = {}) {
    const owner = String(owner_id || '').trim();
    if (!owner) {
      return { ok: false, code: 'MISSING_OWNER_ID', error: 'Thiếu owner_id khi kiểm tra dedup.' };
    }
    const text = String(prompt || '');
    const hash = exactPromptHash(text);
    const list = this._pruneOwner(owner, nowMs);

    // 1. Exact idempotency check.
    if (list.some((e) => e.hash === hash)) {
      return {
        ok: false,
        code: 'EXACT_DUPLICATE_PROMPT',
        duplicate: true,
        reward_eligible: false,
        prompt_hash: hash,
        error: 'Prompt trùng khớp chính xác trong cửa sổ idempotency.'
      };
    }

    // 2. Semantic similarity check within (owner_id, windowMs).
    const vector = Array.isArray(embedding) && embedding.length > 0 ? embedding : textToVector(text);
    let maxSim = 0;
    for (const prev of list) {
      const sameType = Array.isArray(prev.vector) === Array.isArray(vector);
      const sim = sameType ? cosineSimilarity(prev.vector, vector) : 0;
      if (sim > maxSim) maxSim = sim;
    }

    if (maxSim > this.semanticThreshold) {
      const similarity = Number(maxSim.toFixed(4));
      if (this.onSemanticDuplicate === 'no_reward') {
        list.push({ hash, vector, at: nowMs });
        return {
          ok: true,
          code: 'SEMANTIC_DUPLICATE',
          duplicate: true,
          reward_eligible: false,
          similarity,
          prompt_hash: hash,
          error: `Prompt tương tự ngữ nghĩa (${similarity} > ${this.semanticThreshold}); không tính thưởng.`
        };
      }
      return {
        ok: false,
        code: 'SEMANTIC_DUPLICATE',
        duplicate: true,
        reward_eligible: false,
        similarity,
        prompt_hash: hash,
        error: `Prompt tương tự ngữ nghĩa (${similarity} > ${this.semanticThreshold}) trong cùng cửa sổ thời gian.`
      };
    }

    list.push({ hash, vector, at: nowMs });
    return {
      ok: true,
      duplicate: false,
      reward_eligible: true,
      similarity: Number(maxSim.toFixed(4)),
      prompt_hash: hash
    };
  }

  registerRootBudget({
    root_task_id,
    token_budget = 8000,
    max_retries = 3,
    wall_clock_timeout_ms = 120000,
    created_at = this.clock()
  } = {}) {
    const id = String(root_task_id || '').trim();
    if (!id) {
      return { ok: false, code: 'INVALID_ROOT_TASK_ID', error: 'Thiếu root_task_id.' };
    }
    const entry = {
      root_task_id: id,
      token_budget: Math.max(1, Math.floor(Number(token_budget) || 8000)),
      tokens_used: 0,
      max_retries: Math.max(0, Math.floor(Number(max_retries) ?? 3)),
      retries: 0,
      wall_clock_timeout_ms: Math.max(100, Math.floor(Number(wall_clock_timeout_ms) || 120000)),
      created_at: Number(created_at)
    };
    this.rootBudgets.set(id, entry);
    return { ok: true, budget: { ...entry } };
  }

  checkRootLimits(rootId, { nowMs = this.clock() } = {}) {
    const entry = this.rootBudgets.get(String(rootId || ''));
    if (!entry) return { ok: true, tracked: false };
    if (nowMs - entry.created_at > entry.wall_clock_timeout_ms) {
      return {
        ok: false,
        code: 'WALL_CLOCK_TIMEOUT',
        error: `Vượt wall_clock_timeout_ms (${entry.wall_clock_timeout_ms}ms) cho root ${entry.root_task_id}.`
      };
    }
    if (entry.tokens_used > entry.token_budget) {
      return {
        ok: false,
        code: 'TOKEN_BUDGET_EXCEEDED',
        error: `Vượt token_budget (${entry.tokens_used}/${entry.token_budget}) cho root ${entry.root_task_id}.`
      };
    }
    if (entry.retries > entry.max_retries) {
      return {
        ok: false,
        code: 'MAX_RETRIES_EXCEEDED',
        error: `Vượt max_retries (${entry.retries}/${entry.max_retries}) cho root ${entry.root_task_id}.`
      };
    }
    return { ok: true, tracked: true, budget: { ...entry } };
  }

  recordTokens(rootId, tokens, { nowMs = this.clock() } = {}) {
    const entry = this.rootBudgets.get(String(rootId || ''));
    if (!entry) return { ok: false, code: 'ROOT_BUDGET_NOT_FOUND', error: `Không tìm thấy budget cho ${rootId}.` };
    const add = Math.max(0, Math.floor(Number(tokens) || 0));
    if (entry.tokens_used + add > entry.token_budget) {
      return {
        ok: false,
        code: 'TOKEN_BUDGET_EXCEEDED',
        tokens_used: entry.tokens_used,
        attempted: entry.tokens_used + add,
        token_budget: entry.token_budget,
        error: `Vượt token_budget (${entry.tokens_used + add}/${entry.token_budget}).`
      };
    }
    entry.tokens_used += add;
    return this.checkRootLimits(rootId, { nowMs });
  }

  recordRetry(rootId, { nowMs = this.clock() } = {}) {
    const entry = this.rootBudgets.get(String(rootId || ''));
    if (!entry) return { ok: false, code: 'ROOT_BUDGET_NOT_FOUND', error: `Không tìm thấy budget cho ${rootId}.` };
    if (entry.retries + 1 > entry.max_retries) {
      return {
        ok: false,
        code: 'MAX_RETRIES_EXCEEDED',
        retries: entry.retries + 1,
        max_retries: entry.max_retries,
        error: `Vượt max_retries (${entry.retries + 1}/${entry.max_retries}).`
      };
    }
    entry.retries += 1;
    return this.checkRootLimits(rootId, { nowMs });
  }

  getDailyCapStatus(nowMs = this.clock()) {
    const day = utcDayKey(nowMs);
    const used = this.dailyUsage.get(day) || 0;
    return {
      day,
      mode: this.mode,
      dailyCap: this.dailyCap,
      used,
      remaining: Math.max(0, this.dailyCap - used)
    };
  }

  checkAndConsumeDailyCap(amount, { nowMs = this.clock() } = {}) {
    const amt = Math.max(0, Math.floor(Number(amount) || 0));
    const day = utcDayKey(nowMs);
    const used = this.dailyUsage.get(day) || 0;
    if (used + amt > this.dailyCap) {
      return {
        ok: false,
        code: 'DAILY_REWARD_CAP_EXCEEDED',
        day,
        mode: this.mode,
        dailyCap: this.dailyCap,
        used,
        requested: amt,
        remaining: Math.max(0, this.dailyCap - used),
        error: `Chạm trần thưởng ngày (${used + amt} > ${this.dailyCap}) cho ${day}.`
      };
    }
    const nextUsed = used + amt;
    this.dailyUsage.set(day, nextUsed);
    return {
      ok: true,
      day,
      mode: this.mode,
      dailyCap: this.dailyCap,
      used: nextUsed,
      remaining: Math.max(0, this.dailyCap - nextUsed)
    };
  }

  status(nowMs = this.clock()) {
    return {
      mode: this.mode,
      semanticThreshold: this.semanticThreshold,
      windowMs: this.windowMs,
      onSemanticDuplicate: this.onSemanticDuplicate,
      trackedOwners: this.ownerPrompts.size,
      trackedRoots: this.rootBudgets.size,
      daily: this.getDailyCapStatus(nowMs)
    };
  }
}
