import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';

const CTX_PRESETS = [4096, 8192, 16384, 32768, 65536, 131072];
const DYNAMIC_CTX_TIERS = [8192, 16384, 32768, 65536, 131072];

export function selectDynamicNumCtx({
  estimatedInputTokens = 0,
  outputHeadroom = 2048,
  nodeMaxContext = 0,
  configuredNumCtx = 0
} = {}) {
  const needed = Math.max(8192, Math.ceil((Number(estimatedInputTokens) || 0) + (Number(outputHeadroom) || 2048)));
  let target = DYNAMIC_CTX_TIERS[DYNAMIC_CTX_TIERS.length - 1];
  for (const tier of DYNAMIC_CTX_TIERS) {
    if (tier >= needed) {
      target = tier;
      break;
    }
  }
  const cfgCtx = Number(configuredNumCtx) || 0;
  if (cfgCtx >= 1024) {
    target = Math.max(target, Math.round(cfgCtx));
  }
  const maxCtx = Number(nodeMaxContext) || 0;
  if (maxCtx >= 1024) {
    target = Math.min(target, Math.round(maxCtx));
  }
  return target;
}

function sampleStandardNormal(rng = Math.random) {
  let u = 0;
  let v = 0;
  while (u <= 1e-12) u = rng();
  while (v <= 1e-12) v = rng();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

export function sampleGamma(shape, rng = Math.random) {
  const k = Number(shape);
  if (!(k > 0)) return 0;
  if (k < 1) {
    const u = Math.max(1e-12, rng());
    return sampleGamma(k + 1, rng) * Math.pow(u, 1 / k);
  }
  const d = k - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (let i = 0; i < 1000; i++) {
    let x = sampleStandardNormal(rng);
    let v = 1 + c * x;
    if (v <= 0) continue;
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * (x * x) * (x * x)) return d * v;
    if (Math.log(Math.max(1e-12, u)) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
  return d;
}

export function sampleBeta(alpha, beta, rng = Math.random) {
  const a = Math.max(0.05, Number(alpha) || 1);
  const b = Math.max(0.05, Number(beta) || 1);
  const ga = sampleGamma(a, rng);
  const gb = sampleGamma(b, rng);
  const total = ga + gb;
  return total > 0 ? ga / total : a / (a + b);
}

export class BanditRouter {
  constructor({ dataDir = DATA_DIR, decayHalfLifeDays = 30 } = {}) {
    this.dataDir = dataDir || DATA_DIR;
    this.statePath = path.join(this.dataDir, 'bandit-state.json');
    this.decayHalfLifeDays = Math.max(1, Number(decayHalfLifeDays) || 30);
    this.state = this._load();
  }

  _defaultState() {
    return {
      version: 1,
      updatedAt: new Date().toISOString(),
      totalObservations: 0,
      arms: {}
    };
  }

  _load() {
    let raw = '';
    try {
      raw = fs.readFileSync(this.statePath, 'utf8');
    } catch {
      return this._defaultState();
    }
    try {
      const parsed = JSON.parse(raw);
      const def = this._defaultState();
      return {
        ...def,
        ...(parsed || {}),
        arms: parsed?.arms && typeof parsed.arms === 'object' ? parsed.arms : {}
      };
    } catch {
      return this._defaultState();
    }
  }

  _save() {
    this.state.updatedAt = new Date().toISOString();
    atomicWriteFileSync(this.statePath, JSON.stringify(this.state, null, 2), 'utf8');
  }

  makeArmKey({ taskCategory = 'fast_chat', nodeId = '', runtime = 'ollama', model = '' }) {
    return `${String(taskCategory || 'fast_chat').trim()}::${String(nodeId || '').trim()}::${String(runtime || 'ollama').trim()}::${String(model || '').trim()}`;
  }

  _ensureArm({ taskCategory = 'fast_chat', nodeId = '', runtime = 'ollama', model = '', priorAlpha = 1.5, priorBeta = 1.5 }) {
    const key = this.makeArmKey({ taskCategory, nodeId, runtime, model });
    if (!this.state.arms[key]) {
      this.state.arms[key] = {
        armKey: key,
        taskCategory: String(taskCategory || 'fast_chat').trim(),
        nodeId: String(nodeId || '').trim(),
        runtime: String(runtime || 'ollama').trim(),
        model: String(model || '').trim(),
        priorAlpha,
        priorBeta,
        alpha: priorAlpha,
        beta: priorBeta,
        observations: 0,
        wins: 0,
        losses: 0,
        ctxFailures: 0,
        oomFailures: 0,
        maxGoodCtx: 0,
        lastObservedAt: new Date().toISOString()
      };
    }
    return this.state.arms[key];
  }

  seedPriorFromBenchmark({ taskCategory = 'fast_chat', nodeId = '', runtime = 'ollama', model = '', score = 50 }) {
    const cleanScore = Math.max(0, Math.min(100, Number(score) || 50));
    const priorAlpha = Number((1 + (cleanScore / 100) * 4).toFixed(3));
    const priorBeta = Number((1 + ((100 - cleanScore) / 100) * 4).toFixed(3));
    const arm = this._ensureArm({ taskCategory, nodeId, runtime, model, priorAlpha, priorBeta });
    if (arm.observations === 0) {
      arm.priorAlpha = priorAlpha;
      arm.priorBeta = priorBeta;
      arm.alpha = priorAlpha;
      arm.beta = priorBeta;
      this._save();
    }
    return arm;
  }

  _applyTimeDecay(arm, nowMs = Date.now()) {
    const lastMs = Date.parse(arm.lastObservedAt || '') || nowMs;
    const elapsedDays = Math.max(0, (nowMs - lastMs) / (24 * 60 * 60 * 1000));
    if (elapsedDays <= 0.05) return;
    const decay = Math.pow(0.5, elapsedDays / this.decayHalfLifeDays);
    const pA = Number(arm.priorAlpha) || 1.5;
    const pB = Number(arm.priorBeta) || 1.5;
    arm.alpha = Math.max(0.2, pA + (arm.alpha - pA) * decay);
    arm.beta = Math.max(0.2, pB + (arm.beta - pB) * decay);
  }

  observeSignal(signal = {}) {
    const model = String(signal.model || '').trim();
    if (!model) return null;
    const arm = this._ensureArm({
      taskCategory: signal.taskCategory || 'fast_chat',
      nodeId: signal.nodeId || '',
      runtime: signal.runtime || 'ollama',
      model
    });
    const nowMs = Date.parse(signal.ts || '') || Date.now();
    this._applyTimeDecay(arm, nowMs);

    const errLower = String(signal.error || '').toLowerCase();
    const noteLower = String(signal.userNote || '').toLowerCase();
    const isCtxFail = /context|num_ctx|hết ngữ cảnh|tràn ngữ cảnh|too long/i.test(`${errLower} ${noteLower}`);
    const isOomFail = /oom|out of memory|cuda|vram|terminated|timeout/i.test(`${errLower} ${noteLower}`);

    if (isCtxFail) arm.ctxFailures += 1;
    if (isOomFail) arm.oomFailures += 1;

    let reward = 0;
    let penalty = 0;

    if (signal._isUpdate) {
      // Implicit update from switched_model or retry_within_90s on a previously recorded turn
      if (signal.implicitSignal === 'retry_within_90s' || signal.implicitSignal === 'switched_model') {
        penalty += 1.2;
        arm.losses += 1;
      }
      if (signal.userVote === 'up') {
        reward += 2.0;
        arm.wins += 1;
      } else if (signal.userVote === 'down') {
        penalty += 2.0;
        arm.losses += 1;
      }
    } else {
      if (signal.userVote === 'up') {
        reward += 2.0;
        arm.wins += 1;
      } else if (signal.userVote === 'down') {
        penalty += 2.0;
        arm.losses += 1;
      } else if (signal.error) {
        penalty += 1.8;
        arm.losses += 1;
      } else if (signal.implicitSignal === 'retry_within_90s' || signal.implicitSignal === 'switched_model') {
        penalty += 1.2;
        arm.losses += 1;
      } else {
        reward += 1.0;
        arm.wins += 1;
        if (Number(signal.numCtx) > arm.maxGoodCtx) {
          arm.maxGoodCtx = Number(signal.numCtx);
        }
      }
      if (signal.escalated) {
        penalty += 0.8;
      }
      arm.observations += 1;
      this.state.totalObservations += 1;
    }

    arm.alpha = Number((arm.alpha + reward).toFixed(4));
    arm.beta = Number((arm.beta + penalty).toFixed(4));
    arm.lastObservedAt = new Date(nowMs).toISOString();
    this._save();
    return arm;
  }

  selectCandidate({ taskCategory = 'fast_chat', candidates = [], benchmarkMap = null, rng = Math.random } = {}) {
    const list = Array.isArray(candidates) ? candidates.filter((c) => c && c.model) : [];
    if (list.length === 0) {
      return { chosen: null, explorationUsed: false, reason: 'Không có ứng viên local phù hợp.', rankings: [] };
    }

    const scored = list.map((c) => {
      const runtime = c.runtime || 'ollama';
      const key = this.makeArmKey({ taskCategory, nodeId: c.nodeId || '', runtime, model: c.model });
      let arm = this.state.arms[key];
      if (!arm) {
        const bench = typeof benchmarkMap === 'function'
          ? benchmarkMap(c.nodeId || '', c.model)
          : (benchmarkMap instanceof Map ? benchmarkMap.get(c.model) : benchmarkMap?.[c.model]);
        const score = Number(bench?.efficiencyScore ?? c.efficiencyScore ?? c.score ?? 50);
        arm = this.seedPriorFromBenchmark({ taskCategory, nodeId: c.nodeId || '', runtime, model: c.model, score });
      }
      const mean = arm.alpha / (arm.alpha + arm.beta);
      const sampled = sampleBeta(arm.alpha, arm.beta, rng);
      return {
        candidate: c,
        armKey: key,
        alpha: arm.alpha,
        beta: arm.beta,
        observations: arm.observations,
        winRate: Number((mean * 100).toFixed(1)),
        sampledScore: Number((sampled * 100).toFixed(2)),
        mean
      };
    });

    const byMean = [...scored].sort((a, b) => b.mean - a.mean);
    const highestMeanKey = byMean[0]?.armKey;

    scored.sort((a, b) => b.sampledScore - a.sampledScore);
    const winner = scored[0];
    const explorationUsed = Boolean(highestMeanKey && winner.armKey !== highestMeanKey);
    const chosen = {
      ...winner.candidate,
      winRate: winner.winRate,
      explorationUsed,
      reason: explorationUsed
        ? `🧠 Thompson Sampling thử nghiệm ${winner.candidate.nodeName || winner.candidate.nodeId} • ${winner.candidate.model} (tỷ lệ thắng ${winner.winRate}%, mẫu bốc ${winner.sampledScore})`
        : `🧠 Tự học ưu tiên ${winner.candidate.nodeName || winner.candidate.nodeId} • ${winner.candidate.model} (tỷ lệ thắng thực tế ${winner.winRate}% qua ${winner.observations} lượt)`
    };

    return {
      chosen,
      explorationUsed,
      reason: chosen.reason,
      rankings: byMean.map((s) => ({
        armKey: s.armKey,
        nodeId: s.candidate.nodeId || '',
        nodeName: s.candidate.nodeName || '',
        runtime: s.candidate.runtime || 'ollama',
        model: s.candidate.model,
        winRate: s.winRate,
        observations: s.observations,
        alpha: Number(s.alpha.toFixed(2)),
        beta: Number(s.beta.toFixed(2))
      }))
    };
  }

  recommendDynamicContext({ model = '', nodeId = '', taskCategory = 'fast_chat', history = [], requestedCtx = 0, vramGb = 0 } = {}) {
    const key = this.makeArmKey({ taskCategory, nodeId, runtime: 'ollama', model });
    const arm = this.state.arms[key];
    const baseCtx = Number(requestedCtx) > 0 ? Number(requestedCtx) : (taskCategory === 'coding' || taskCategory === 'reasoning' ? 16384 : 8192);
    let target = baseCtx;

    const recentErrors = Array.isArray(history) ? history.filter((h) => h && (h.error || /hết ngữ cảnh|context/i.test(String(h.userNote || '')))).length : 0;
    const ctxFails = (arm?.ctxFailures || 0) + recentErrors;
    const oomFails = arm?.oomFailures || 0;

    if (oomFails > ctxFails && oomFails > 0) {
      target = Math.max(4096, Math.floor(baseCtx / 2));
    } else if (ctxFails > 0) {
      target = Math.min(Number(vramGb) >= 64 ? 131072 : 65536, baseCtx * 2);
    }

    if (Number(vramGb) > 0 && Number(vramGb) <= 8) {
      target = Math.min(target, 16384);
    } else if (Number(vramGb) > 0 && Number(vramGb) <= 12) {
      target = Math.min(target, 32768);
    } else if (Number(vramGb) > 0 && Number(vramGb) <= 24) {
      target = Math.min(target, 65536);
    }

    let snapped = CTX_PRESETS[0];
    for (const p of CTX_PRESETS) {
      if (target >= p) snapped = p;
    }
    return {
      numCtx: snapped,
      reason: oomFails > ctxFails && oomFails > 0
        ? `Giảm ngữ cảnh xuống ${snapped.toLocaleString()} token để tránh OOM/VRAM`
        : ctxFails > 0
        ? `Tăng ngữ cảnh lên ${snapped.toLocaleString()} token để tránh tràn ngữ cảnh`
        : `Ngữ cảnh đề xuất ${snapped.toLocaleString()} token`
    };
  }

  getRankingsByCategory() {
    const grouped = {};
    for (const arm of Object.values(this.state.arms || {})) {
      const cat = arm.taskCategory || 'fast_chat';
      if (!grouped[cat]) grouped[cat] = [];
      const winRate = Number(((arm.alpha / (arm.alpha + arm.beta)) * 100).toFixed(1));
      grouped[cat].push({
        armKey: arm.armKey,
        nodeId: arm.nodeId,
        runtime: arm.runtime,
        model: arm.model,
        winRate,
        observations: arm.observations,
        wins: arm.wins,
        losses: arm.losses,
        alpha: Number(arm.alpha.toFixed(2)),
        beta: Number(arm.beta.toFixed(2))
      });
    }
    for (const cat of Object.keys(grouped)) {
      grouped[cat].sort((a, b) => (b.winRate - a.winRate) || (b.observations - a.observations));
    }
    return {
      ok: true,
      totalObservations: this.state.totalObservations || 0,
      updatedAt: this.state.updatedAt,
      byCategory: grouped
    };
  }

  resetState() {
    this.state = this._defaultState();
    this._save();
    return this.getRankingsByCategory();
  }
}
