export class MetricsRingBuffer {
  constructor({ capacity = 256, p95WarnMs = 15000, errorRateWarn = 0.2, minSamplesForAlert = 5 } = {}) {
    this.capacity = Math.max(16, Number(capacity) || 256);
    this.p95WarnMs = Number(p95WarnMs) || 15000;
    this.errorRateWarn = Number(errorRateWarn) || 0.2;
    this.minSamplesForAlert = Math.max(1, Number(minSamplesForAlert) || 5);
    this.items = [];
  }

  record({ ts = Date.now(), kind = 'swarm', latencyMs = 0, ok = true, nodeId = '' } = {}) {
    const entry = {
      ts: Number(ts) || Date.now(),
      kind: String(kind || 'swarm'),
      latencyMs: Math.max(0, Number(latencyMs) || 0),
      ok: Boolean(ok),
      nodeId: String(nodeId || '')
    };
    this.items.push(entry);
    if (this.items.length > this.capacity) {
      this.items.splice(0, this.items.length - this.capacity);
    }
    return entry;
  }

  _percentile(sorted, p) {
    if (!sorted.length) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return Math.round(sorted[idx]);
  }

  getSummary({ windowMs = 0, nowMs = Date.now() } = {}) {
    const subset = windowMs > 0
      ? this.items.filter((x) => nowMs - x.ts <= windowMs)
      : this.items;
    const count = subset.length;
    const errors = subset.filter((x) => !x.ok).length;
    const lats = subset.map((x) => x.latencyMs).sort((a, b) => a - b);
    const p50Ms = this._percentile(lats, 50);
    const p95Ms = this._percentile(lats, 95);
    const errorRate = count > 0 ? Number((errors / count).toFixed(3)) : 0;

    const byNodeMap = new Map();
    for (const x of subset) {
      const k = x.nodeId || 'unknown';
      const rec = byNodeMap.get(k) || { nodeId: k, count: 0, errors: 0, lats: [] };
      rec.count += 1;
      if (!x.ok) rec.errors += 1;
      rec.lats.push(x.latencyMs);
      byNodeMap.set(k, rec);
    }
    const byNode = Array.from(byNodeMap.values()).map((r) => {
      const s = r.lats.sort((a, b) => a - b);
      return {
        nodeId: r.nodeId,
        count: r.count,
        errors: r.errors,
        errorRate: Number((r.errors / r.count).toFixed(3)),
        p50Ms: this._percentile(s, 50),
        p95Ms: this._percentile(s, 95)
      };
    });

    const alerts = [];
    if (count >= this.minSamplesForAlert && p95Ms > this.p95WarnMs) {
      alerts.push({
        level: 'warning',
        code: 'HIGH_P95_LATENCY',
        message: `Độ trễ p95 (${p95Ms}ms) vượt ngưỡng cảnh báo (${this.p95WarnMs}ms).`
      });
    }
    if (count >= this.minSamplesForAlert && errorRate > this.errorRateWarn) {
      alerts.push({
        level: 'critical',
        code: 'HIGH_ERROR_RATE',
        message: `Tỷ lệ lỗi (${Math.round(errorRate * 100)}%) vượt ngưỡng (${Math.round(this.errorRateWarn * 100)}%).`
      });
    }

    return { count, errors, errorRate, p50Ms, p95Ms, capacity: this.capacity, byNode, alerts };
  }
}

export function computeMetricsFromEntries(entries = [], opts = {}) {
  const ring = new MetricsRingBuffer(opts);
  let localTokens = 0;
  let cloudFallbackTokens = 0;
  let failoverCount = 0;
  for (const e of Array.isArray(entries) ? entries : []) {
    const tokens = Math.max(0, Number(e?.tokens) || 0);
    const modelStr = String(e?.model || '');
    const subId = String(e?.subtask_id || '');
    const isFallbackApi = /fallback\s*api|gemini-|gpt-|claude-/i.test(modelStr);
    if (isFallbackApi) cloudFallbackTokens += tokens;
    else localTokens += tokens;
    if (/-fb$/i.test(subId) || /fallback/i.test(modelStr)) failoverCount += 1;
    ring.record({
      ts: e.ts ? Date.parse(e.ts) : Date.now(),
      kind: e.weight || 'swarm',
      latencyMs: Number(e.duration_ms) || 0,
      ok: e.ok !== false,
      nodeId: e.node_id || e.nodeId || ''
    });
  }
  const totalTokens = localTokens + cloudFallbackTokens;
  const tokenSavingRatio = totalTokens > 0 ? Number((localTokens / totalTokens).toFixed(3)) : 0;
  const topSlowest = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && Number(e.duration_ms) > 0)
    .map((e) => ({
      subtaskId: String(e.subtask_id || ''),
      nodeName: String(e.node_name || e.node_id || ''),
      model: String(e.model || '').slice(0, 48),
      durationMs: Math.round(Number(e.duration_ms) || 0),
      tokens: Math.round(Number(e.tokens) || 0),
      ok: e.ok !== false,
      ts: e.ts || ''
    }))
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, 5);
  return {
    ...ring.getSummary(),
    localTokens,
    cloudFallbackTokens,
    totalTokens,
    tokenSavingRatio,
    failoverCount,
    topSlowest
  };
}
