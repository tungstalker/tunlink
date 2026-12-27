// TunLink Swarm Loop Breaker.
// Stops AI agents (external OpenAI-compatible bots or internal Swarm subtasks)
// from spinning in repeating or stagnant read-only/error loops that burn GPU/CPU
// without making real progress (e.g., repeatedly running ls/git log/reading plans
// after hitting a missing CLI or short context window).

import crypto from 'node:crypto';

const PROGRESS_RE = /\b(successfully wrote|created file|applied \d+ edit|made \d+ replacement|tests?\s+pass(?:ed)?|pass\s+[1-9]\d*|fail\s+0\b|committed|push(?:ed)? to|diff --git|version bump|build succeeded)\b/i;
const STAGNANT_RE = /\b(?:night-plan|git status|git log|git remote|command not found|could not find|no such file|exited with code [1-9]|api endpoint not found|failed to|permission denied|timeout|timed out)\b|\berror\s*:|(?:^|\s)total\s+\d+\s+drwx/i;

export function normalizeTurnSignature(text = '') {
  return String(text || '')
    .toLowerCase()
    .replace(/\b\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(?:\.\d+)?z?\b/g, '<ts>')
    .replace(/\b\d{2}:\d{2}:\d{2}\b/g, '<time>')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|min|mins)\b/g, '<dur>')
    .replace(/\bpid[=:\s]*\d+\b/g, 'pid=<n>')
    .replace(/\b[a-f0-9]{10,64}\b/g, '<hex>')
    .replace(/\s+/g, ' ')
    .trim();
}

function contentToText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof part.text === 'string') return part.text;
        return '';
      })
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

export function extractLastTurnText(messages = null, fallbackPrompt = '') {
  if (Array.isArray(messages) && messages.length > 0) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m || typeof m !== 'object') continue;
      const role = String(m.role || '').toLowerCase();
      if (role === 'tool' || role === 'user') {
        const txt = contentToText(m.content).trim();
        if (txt) return txt;
      }
    }
    const last = messages[messages.length - 1];
    const fallback = contentToText(last?.content).trim();
    if (fallback) return fallback;
  }
  return String(fallbackPrompt || '').trim();
}

export function classifyTurnSignal(text = '') {
  const s = String(text || '');
  const isProgress = PROGRESS_RE.test(s);
  const isReadOnlyOrError = STAGNANT_RE.test(s);
  return { isProgress, isReadOnlyOrError };
}

function hashSignature(norm) {
  return crypto.createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 16);
}

export function buildOpenAiLoopBreakResponse({
  model = 'loop-breaker',
  reason = 'LOOP_BREAKER_TRIPPED',
  detail = '',
  stream = false
} = {}) {
  const content = `[TunLink Loop-Breaker] Stopped repeated/stagnant loop (${reason}). ${detail || 'Change strategy, fix missing tool/environment error, or stop retrying the same step.'}`.trim();
  const id = `chatcmpl-lb-${crypto.randomBytes(6).toString('hex')}`;
  const created = Math.floor(Date.now() / 1000);

  if (stream) {
    const chunk1 = {
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }]
    };
    const chunk2 = {
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
    };
    return `data: ${JSON.stringify(chunk1)}\n\ndata: ${JSON.stringify(chunk2)}\n\ndata: [DONE]\n\n`;
  }

  return {
    id,
    object: 'chat.completion',
    created,
    model,
    choices: [{
      index: 0,
      message: { role: 'assistant', content },
      finish_reason: 'stop'
    }],
    usage: { prompt_tokens: 0, completion_tokens: Math.ceil(content.length / 4), total_tokens: Math.ceil(content.length / 4) }
  };
}

function detectRepeatingCycle(hashes, maxCycleLen, minCycleRepeats) {
  const len = hashes.length;
  for (let k = 2; k <= maxCycleLen; k++) {
    const needed = k * minCycleRepeats;
    if (len < needed) continue;
    const baseStart = len - k;
    let matched = true;
    for (let r = 1; r < minCycleRepeats; r++) {
      const prevStart = len - k * (r + 1);
      for (let i = 0; i < k; i++) {
        if (hashes[prevStart + i] !== hashes[baseStart + i]) {
          matched = false;
          break;
        }
      }
      if (!matched) break;
    }
    if (matched) return k;
  }
  return 0;
}

export class SwarmLoopBreaker {
  constructor({
    windowMs = 10 * 60_000,
    maxSameTurn = 3,
    maxCycleLen = 4,
    minCycleRepeats = 2,
    maxStagnantTurns = 8,
    cooldownMs = 5 * 60_000,
    maxSyntheticStops = 2,
    maxHistoryPerCaller = 40,
    clock = () => Date.now()
  } = {}) {
    this.windowMs = Math.max(10_000, Number(windowMs) || 600_000);
    this.maxSameTurn = Math.max(2, Math.floor(Number(maxSameTurn) || 3));
    this.maxCycleLen = Math.max(2, Math.floor(Number(maxCycleLen) || 4));
    this.minCycleRepeats = Math.max(2, Math.floor(Number(minCycleRepeats) || 2));
    this.maxStagnantTurns = Math.max(3, Math.floor(Number(maxStagnantTurns) || 8));
    this.cooldownMs = Math.max(10_000, Number(cooldownMs) || 300_000);
    this.maxSyntheticStops = Math.max(1, Math.floor(Number(maxSyntheticStops) || 2));
    this.maxHistoryPerCaller = Math.max(10, Math.floor(Number(maxHistoryPerCaller) || 40));
    this.clock = typeof clock === 'function' ? clock : () => Date.now();

    this.callers = new Map();
    this.totalChecked = 0;
    this.totalTripped = 0;
    this.savedCalls = 0;
    this.recentTrips = [];
  }

  _getCaller(key) {
    let c = this.callers.get(key);
    if (!c) {
      c = { history: [], cooldownUntil: 0, strikesWhileTripped: 0, lastReason: '' };
      this.callers.set(key, c);
    }
    return c;
  }

  _recordTrip(callerKey, reason, error, model, nowMs) {
    this.totalTripped += 1;
    this.savedCalls += 1;
    this.recentTrips.unshift({
      at: new Date(nowMs).toISOString(),
      callerKey,
      reason,
      model: String(model || ''),
      error: String(error || '').slice(0, 180)
    });
    if (this.recentTrips.length > 50) this.recentTrips.length = 50;
  }

  check({ callerKey, messages = null, prompt = '', model = '', nowMs = this.clock() } = {}) {
    const key = String(callerKey || 'default').trim() || 'default';
    this.totalChecked += 1;
    const caller = this._getCaller(key);
    const cutoff = nowMs - this.windowMs;
    caller.history = caller.history.filter((e) => e.at >= cutoff);

    const rawText = extractLastTurnText(messages, prompt);
    const norm = normalizeTurnSignature(rawText);
    const hash = norm ? hashSignature(norm) : 'empty';
    const signal = classifyTurnSignal(rawText);

    // Handle active cooldown window.
    if (caller.cooldownUntil > nowMs) {
      const seenRecently = caller.history.some((e) => e.hash === hash);
      if (signal.isProgress && !seenRecently) {
        caller.cooldownUntil = 0;
        caller.strikesWhileTripped = 0;
        caller.lastReason = '';
      } else {
        caller.strikesWhileTripped += 1;
        this.savedCalls += 1;
        const retryAfterSec = Math.max(1, Math.ceil((caller.cooldownUntil - nowMs) / 1000));
        if (caller.strikesWhileTripped <= this.maxSyntheticStops) {
          return {
            allow: false,
            action: 'synthetic_stop',
            code: 'LOOP_BREAKER_TRIPPED',
            reason: caller.lastReason || 'LOOP_BREAKER_TRIPPED',
            callerKey: key,
            cooldownUntil: caller.cooldownUntil,
            retryAfterSec,
            error: `Caller is in cooldown (${retryAfterSec}s remaining). Stop retrying the same step.`
          };
        }
        return {
          allow: false,
          action: 'hard_block',
          code: 'LOOP_BREAKER_COOLDOWN',
          reason: caller.lastReason || 'LOOP_BREAKER_COOLDOWN',
          callerKey: key,
          cooldownUntil: caller.cooldownUntil,
          retryAfterSec,
          error: `Loop breaker hard block active (${retryAfterSec}s remaining).`
        };
      }
    } else if (caller.cooldownUntil > 0) {
      caller.cooldownUntil = 0;
      caller.strikesWhileTripped = 0;
      caller.lastReason = '';
    }

    const entry = {
      at: nowMs,
      hash,
      len: norm.length,
      isProgress: signal.isProgress,
      isReadOnlyOrError: signal.isReadOnlyOrError
    };
    const nextHistory = [...caller.history, entry];
    if (nextHistory.length > this.maxHistoryPerCaller) {
      nextHistory.splice(0, nextHistory.length - this.maxHistoryPerCaller);
    }

    let reason = '';
    let error = '';

    // 1. Exact repeating turn hash (ignore very short generic replies like "ok").
    if (norm.length >= 12) {
      const sameCount = nextHistory.filter((e) => e.hash === hash && e.len >= 12).length;
      if (sameCount >= this.maxSameTurn) {
        reason = 'EXACT_TURN_LOOP';
        error = `Same turn repeated ${sameCount} times in ${Math.round(this.windowMs / 60_000)}m without progress.`;
      }
    }

    // 2. Alternating / cyclic loop (e.g. A, B, A, B or A, B, C, A, B, C).
    if (!reason) {
      const meaningfulHashes = nextHistory.filter((e) => e.len >= 12).map((e) => e.hash);
      const cycleLen = detectRepeatingCycle(meaningfulHashes, this.maxCycleLen, this.minCycleRepeats);
      if (cycleLen > 0) {
        reason = 'CYCLE_LOOP';
        error = `Repeating ${cycleLen}-step loop detected (${this.minCycleRepeats} consecutive cycles).`;
      }
    }

    // 3. Prolonged read-only / error stagnation without progress.
    if (!reason && nextHistory.length >= this.maxStagnantTurns) {
      const tail = nextHistory.slice(-this.maxStagnantTurns);
      if (tail.every((e) => e.isReadOnlyOrError && !e.isProgress)) {
        reason = 'STAGNATION_LOOP';
        error = `${this.maxStagnantTurns} consecutive read-only/error turns with no real code/test progress.`;
      }
    }

    caller.history = nextHistory;

    if (reason) {
      caller.cooldownUntil = nowMs + this.cooldownMs;
      caller.strikesWhileTripped = 1;
      caller.lastReason = reason;
      this._recordTrip(key, reason, error, model, nowMs);
      return {
        allow: false,
        action: 'synthetic_stop',
        code: reason,
        reason,
        callerKey: key,
        cooldownUntil: caller.cooldownUntil,
        retryAfterSec: Math.ceil(this.cooldownMs / 1000),
        error
      };
    }

    return { allow: true, hash, callerKey: key };
  }

  reset(callerKey = '') {
    const key = String(callerKey || '').trim();
    if (key) {
      const existed = this.callers.delete(key);
      return { cleared: existed ? 1 : 0, callerKey: key };
    }
    const count = this.callers.size;
    this.callers.clear();
    return { cleared: count };
  }

  getStatus(nowMs = this.clock()) {
    let trippedCallers = 0;
    for (const c of this.callers.values()) {
      if (c.cooldownUntil > nowMs) trippedCallers += 1;
    }
    return {
      totalChecked: this.totalChecked,
      totalTripped: this.totalTripped,
      savedCalls: this.savedCalls,
      activeCallers: this.callers.size,
      trippedCallers,
      recentTrips: this.recentTrips.slice(0, 20)
    };
  }
}
