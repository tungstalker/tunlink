/**
 * Unified Local AI Auto-Router & Runtime Switcher (Ollama <-> llama-server GGUF).
 *
 * Automatically diagnoses task intent, estimated context, vision needs, and live
 * host GPU state to select the optimal model + engine + dual-GPU flags (tensor-split,
 * n-cpu-moe, threads, num_ctx) with exclusive GPU ownership, anti-thrashing hysteresis,
 * and OOM self-recovery.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { atomicWriteFileSync } from './atomic-fs.mjs';

export const DEFAULT_GGUF_DIR = '/media/tun/HDD 2TB/ModelAI-HDD-27122026/gguf';
export const DEFAULT_LLAMA_SERVER_BIN = '/home/tun/.local/bin/llama-server';

export const DEFAULT_SWITCHER_CONFIG = Object.freeze({
  enabled: true,
  ggufDir: DEFAULT_GGUF_DIR,
  llamaServerBin: DEFAULT_LLAMA_SERVER_BIN,
  llamaPort: 11438,
  switchCooldownMs: 45_000,
  idleStopMs: 15 * 60 * 1000,
  loadTimeoutMs: 300_000,
  maxOomRetries: 1
});

const AUX_GGUF_RE = /(?:^|[-_.])(mmproj|draft|ngram|engram|mtp|adapter|lora)(?:[-_.]|\.gguf$)/i;
const VISION_MODEL_RE = /(vl|vision|llava|minicpm-v|pixtral|bakllava|moondream|qwen2\.5-vl|qwen2-vl|llama3\.2-vision|gemma3|gemma-3|gemma4|gemma-4|llama4|qwen4|mimo)/i;
const LIGHT_MODEL_RE = /(^|[:\-_])(?:0\.5|1|1\.5|2|3|4|7|8|9)b\b|mini|flash|small|lite/i;
const OOM_ERROR_RE = /(out of memory|failed to allocate|unable to allocate|cudaMalloc|KV cache)/i;

const CTX_BUCKETS = [16384, 24576, 32768, 65536, 131072, 262144];

function snapCtx(tokens, minCtx = 16384, maxCtx = 262144) {
  const clamped = Math.max(minCtx, Math.min(maxCtx, Number(tokens) || minCtx));
  for (const b of CTX_BUCKETS) {
    if (b >= clamped && b <= maxCtx) return b;
  }
  return maxCtx;
}

function ncmoeForMoECtx(ctx) {
  if (ctx <= 32768) return 30;
  if (ctx <= 131072) return 32;
  return 34;
}

function denseSplitForCtx(ctx) {
  return ctx > 16384 ? '0.52,0.48' : '0.55,0.45';
}

/**
 * Scan local GGUF directory and attach hardware-tuned profiles for dual-GPU
 * (RTX 3080 12GB + RTX 3060 12GB, 64GB DDR4, i5-14600K).
 */
export function scanLocalGgufCatalog(ggufDir = DEFAULT_GGUF_DIR) {
  if (!ggufDir) return [];
  let entries;
  try {
    entries = fs.readdirSync(ggufDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const catalog = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (!/\.gguf$/i.test(ent.name)) continue;
    if (AUX_GGUF_RE.test(ent.name)) continue;

    const fullPath = path.join(ggufDir, ent.name);
    let sizeBytes = 0;
    try {
      sizeBytes = fs.statSync(fullPath).size;
    } catch {
      continue;
    }
    const sizeGb = Number((sizeBytes / 1e9).toFixed(2));
    const lower = ent.name.toLowerCase();

    let role = 'fast_chat';
    let maxSafeCtx = 16384;
    let defaultCtx = 16384;
    let tensorSplit = '0.5,0.5';
    let threads = 6;
    let ncmoe = 0;
    let isMoe = false;

    if (sizeGb >= 35 || /(coder-next|moe|a3b|a12b|a22b)/i.test(lower)) {
      role = 'coding_large';
      isMoe = true;
      maxSafeCtx = 262144;
      defaultCtx = 65536;
      tensorSplit = '0.78,0.22';
      threads = 12;
      ncmoe = ncmoeForMoECtx(defaultCtx);
    } else if (sizeGb >= 13) {
      role = 'reasoning';
      maxSafeCtx = 24576;
      defaultCtx = 16384;
      tensorSplit = denseSplitForCtx(defaultCtx);
      threads = 8;
      ncmoe = 0;
    }

    catalog.push({
      id: ent.name,
      model: ent.name,
      path: fullPath,
      sizeBytes,
      sizeGb,
      role,
      isMoe,
      maxSafeCtx,
      defaultCtx,
      tensorSplit,
      threads,
      ncmoe
    });
  }

  return catalog.sort((a, b) => b.sizeGb - a.sizeGb);
}

/**
 * Estimate required context window from explicit hints, multi-file cues, and payload size.
 */
export function estimateTaskContext(instruction = '', { promptChars = 0, attachmentsCount = 0 } = {}) {
  const text = String(instruction || '');
  const lower = text.toLowerCase();

  let explicit = 0;
  if (/(?:1\s*m|1048576)\s*(?:token|ctx|context)?\b/i.test(lower)) {
    explicit = 262144; // Cap local auto-config at safe native 256K ceiling
  } else {
    const kMatch = lower.match(/\b(256|128|64|32|24|16)\s*k\b/i);
    if (kMatch) explicit = Number(kMatch[1]) * 1024;
  }

  const repoWide = /(toàn bộ dự án|cả dự án|nhiều file|update dự án|cập nhật dự án|refactor hệ thống|codebase|multi[- ]?file|entire repo|whole repo|across files)/i.test(lower);
  const effectiveChars = Math.max(Number(promptChars) || 0, text.length);
  const baseEstimate = Math.ceil(effectiveChars / 3.2) + Math.max(0, Number(attachmentsCount) || 0) * 4096 + 8192;
  const raw = Math.max(explicit, repoWide ? 65536 : 0, baseEstimate);

  return snapCtx(raw, 16384, 262144);
}

/**
 * Build hardware-tuned llama-server CLI arguments for a diagnosed profile.
 */
export function buildLlamaServerArgs(profile = {}, { host = '127.0.0.1', port = DEFAULT_SWITCHER_CONFIG.llamaPort } = {}) {
  const ctx = Math.max(4096, Math.round(Number(profile.numCtx) || 16384));
  const threads = Math.max(1, Math.round(Number(profile.threads) || 8));
  const args = [
    '--model', String(profile.modelPath || ''),
    '--host', String(host),
    '--port', String(port),
    '--no-webui',
    '--offline',
    '-c', String(ctx),
    '-np', '1',
    '-ngl', '99',
    '-fa', 'on',
    '-ctk', 'q8_0',
    '-ctv', 'q8_0',
    '-b', '1024',
    '-ub', '512',
    '-t', String(threads),
    '-tb', String(threads)
  ];
  if (profile.tensorSplit) {
    args.push('-ts', String(profile.tensorSplit));
  }
  const ncmoe = Number(profile.ncmoe) || 0;
  if (ncmoe > 0) {
    args.push('--n-cpu-moe', String(ncmoe));
  }
  return args;
}

function classifyForAutoRouter(instruction = '', { hasImages = false, estimatedCtx = 16384 } = {}) {
  const lower = String(instruction || '').toLowerCase();
  const explicitVision = /(đọc ảnh|xem ảnh|nhận diện ảnh|phân tích ảnh|ocr|multimodal|\bimage\b|\bphoto\b|\bscreenshot\b|chụp màn hình|hình ảnh|diagram)/i.test(lower);
  if (hasImages || explicitVision) return 'vision';

  const isCoding = /(code|lập trình|fix bug|sửa lỗi|debug|script|python|javascript|typescript|node|rust|kotlin|java\b|golang|c\+\+|html|css|sql|refactor|function|class\b|component|endpoint|api\b|patch|json|regex|git\b|docker|bash|unit test|test case|viết hàm|tối ưu code|review code|dự án|codebase|repo)/i.test(lower);
  const repoWide = /(toàn bộ dự án|cả dự án|nhiều file|update dự án|cập nhật dự án|refactor hệ thống|codebase|multi[- ]?file|entire repo|whole repo|across files)/i.test(lower);
  if (isCoding && (estimatedCtx >= 32768 || repoWide)) return 'coding_large';

  const isReasoning = /(phân tích sâu|kiến trúc|kế hoạch|so sánh|toán|logic|chiến lược|giải thích chi tiết|nghiên cứu|chứng minh|suy luận|đánh giá|thiết kế hệ thống|roadmap|benchmark|trade-?off|architecture|algorithm|\bmath\b|\bprove\b|deep dive|reasoning|analyze)/i.test(lower);
  if (isReasoning) return 'reasoning';

  if (isCoding) return 'coding';
  return 'fast_chat';
}

function pickOllamaModel(models = [], predicate = () => true) {
  const names = (Array.isArray(models) ? models : []).map((m) => (typeof m === 'string' ? m : String(m?.name || m?.model || ''))).filter(Boolean);
  return names.find(predicate) || '';
}

function buildGgufPlan(entry, category, estimatedCtx, { port = DEFAULT_SWITCHER_CONFIG.llamaPort, reason = '' } = {}) {
  const numCtx = Math.min(Math.max(16384, estimatedCtx), entry.maxSafeCtx);
  const isMoe = Boolean(entry.isMoe);
  const ncmoe = isMoe ? ncmoeForMoECtx(numCtx) : 0;
  const tensorSplit = isMoe ? entry.tensorSplit : denseSplitForCtx(numCtx);
  const threads = entry.threads || (isMoe ? 12 : 8);
  const profile = {
    engine: 'llama-server',
    category,
    model: entry.model,
    modelPath: entry.path,
    isMoe,
    numCtx,
    maxSafeCtx: entry.maxSafeCtx,
    tensorSplit,
    ncmoe,
    threads
  };
  return {
    ...profile,
    llamaArgs: buildLlamaServerArgs(profile, { port }),
    reason: reason || `Chọn ${entry.model} (${category}, ctx=${Math.round(numCtx / 1024)}K, ts=${tensorSplit}${ncmoe ? `, ncmoe=${ncmoe}` : ''}, t=${threads})`,
    sticky: false,
    downgraded: numCtx < estimatedCtx
  };
}

/**
 * Pure diagnostic planner: decides engine, model, ctx, and exact llama-server flags.
 */
export function diagnoseTaskProfile({
  instruction = '',
  hasImages = false,
  attachmentsCount = 0,
  promptChars = 0,
  availableOllamaModels = [],
  ggufCatalog = [],
  llamaBinAvailable = false,
  hostState = 'IDLE',
  activeRuntime = null,
  switchCooldownMs = DEFAULT_SWITCHER_CONFIG.switchCooldownMs,
  llamaPort = DEFAULT_SWITCHER_CONFIG.llamaPort,
  nowMs = Date.now()
} = {}) {
  const upperHost = String(hostState || 'IDLE').toUpperCase();
  if (upperHost === 'GAMING' || upperHost === 'HEAVY_GPU') {
    return {
      engine: 'cloud-fallback',
      category: 'deferred',
      model: '',
      modelPath: '',
      numCtx: 0,
      llamaArgs: [],
      reason: `Host đang ${upperHost} — nhường toàn bộ GPU`,
      sticky: false,
      downgraded: false,
      fallbackPlan: null
    };
  }

  const estimatedCtx = estimateTaskContext(instruction, { promptChars, attachmentsCount });
  const category = classifyForAutoRouter(instruction, { hasImages, estimatedCtx });

  const catalog = Array.isArray(ggufCatalog) ? ggufCatalog : [];
  const moeGguf = catalog.find((m) => m.role === 'coding_large') || null;
  const denseGguf = catalog.find((m) => m.role === 'reasoning') || null;
  const lightGguf = catalog.find((m) => m.role === 'fast_chat') || null;

  const ollamaVision = pickOllamaModel(availableOllamaModels, (n) => VISION_MODEL_RE.test(n));
  const ollamaLight = pickOllamaModel(availableOllamaModels, (n) => LIGHT_MODEL_RE.test(n) && !/35b|32b|70b/i.test(n));
  const ollamaAny = pickOllamaModel(availableOllamaModels, () => true);

  // Anti-thrashing hysteresis: keep active runtime if recently switched AND still compatible
  if (activeRuntime && activeRuntime.model && activeRuntime.startedAt) {
    const elapsed = Math.max(0, nowMs - Number(activeRuntime.startedAt));
    const maxSafe = Number(activeRuntime.maxSafeCtx) || 16384;
    const activeIsVision = VISION_MODEL_RE.test(String(activeRuntime.model));
    const visionOk = category !== 'vision' || activeIsVision;
    const ctxOk = estimatedCtx <= maxSafe;
    if (elapsed < switchCooldownMs && visionOk && ctxOk) {
      return {
        engine: activeRuntime.engine,
        category,
        model: activeRuntime.model,
        modelPath: activeRuntime.modelPath || '',
        isMoe: Boolean(activeRuntime.isMoe),
        numCtx: Math.max(16384, Number(activeRuntime.numCtx) || 16384),
        maxSafeCtx: maxSafe,
        tensorSplit: activeRuntime.tensorSplit || '',
        ncmoe: Number(activeRuntime.ncmoe) || 0,
        threads: Number(activeRuntime.threads) || 8,
        llamaArgs: activeRuntime.engine === 'llama-server'
          ? buildLlamaServerArgs(activeRuntime, { port: llamaPort })
          : [],
        reason: `Giữ nguyên ${activeRuntime.model} (chống đổi model liên tục trong ${Math.round(switchCooldownMs / 1000)}s)`,
        sticky: true,
        downgraded: false,
        fallbackPlan: null
      };
    }
  }

  let plan = null;
  let fallbackPlan = null;

  if (category === 'vision') {
    const chosen = ollamaVision || ollamaAny;
    if (chosen) {
      const ctx = Math.min(65536, Math.max(16384, estimatedCtx));
      plan = {
        engine: 'ollama',
        category,
        model: chosen,
        modelPath: '',
        numCtx: ctx,
        maxSafeCtx: 65536,
        llamaArgs: [],
        reason: `Tác vụ Vision → Ollama ${chosen} (ctx=${Math.round(ctx / 1024)}K)`,
        sticky: false,
        downgraded: ctx < estimatedCtx
      };
    }
  } else if (category === 'coding_large' || estimatedCtx >= 32768) {
    if (llamaBinAvailable && moeGguf) {
      plan = buildGgufPlan(moeGguf, category, estimatedCtx, {
        port: llamaPort,
        reason: `Dự án lớn / context dài (${Math.round(estimatedCtx / 1024)}K) → llama-server ${moeGguf.model}`
      });
      if (ollamaVision || ollamaAny) {
        fallbackPlan = {
          engine: 'ollama',
          category,
          model: ollamaVision || ollamaAny,
          numCtx: Math.min(65536, estimatedCtx)
        };
      }
    } else if (ollamaVision || ollamaAny) {
      const chosen = ollamaVision || ollamaAny;
      const ctx = Math.min(65536, Math.max(32768, estimatedCtx));
      plan = {
        engine: 'ollama',
        category,
        model: chosen,
        modelPath: '',
        numCtx: ctx,
        maxSafeCtx: 65536,
        llamaArgs: [],
        reason: `Context dài → Ollama ${chosen} (ctx=${Math.round(ctx / 1024)}K)`,
        sticky: false,
        downgraded: ctx < estimatedCtx
      };
    }
  } else if (category === 'reasoning') {
    if (llamaBinAvailable && denseGguf && estimatedCtx <= denseGguf.maxSafeCtx) {
      plan = buildGgufPlan(denseGguf, category, estimatedCtx, {
        port: llamaPort,
        reason: `Suy luận sâu (≤24K) → llama-server ${denseGguf.model} (100% VRAM)`
      });
      if (ollamaVision || ollamaAny) {
        fallbackPlan = {
          engine: 'ollama',
          category,
          model: ollamaVision || ollamaAny,
          numCtx: Math.max(16384, estimatedCtx)
        };
      }
    } else if (ollamaVision || ollamaAny) {
      const chosen = ollamaVision || ollamaAny;
      plan = {
        engine: 'ollama',
        category,
        model: chosen,
        modelPath: '',
        numCtx: Math.min(65536, Math.max(16384, estimatedCtx)),
        maxSafeCtx: 65536,
        llamaArgs: [],
        reason: `Suy luận sâu → Ollama ${chosen}`,
        sticky: false,
        downgraded: false
      };
    }
  } else if (category === 'coding') {
    if (llamaBinAvailable && denseGguf && estimatedCtx <= denseGguf.maxSafeCtx) {
      plan = buildGgufPlan(denseGguf, category, estimatedCtx, {
        port: llamaPort,
        reason: `Coding (≤24K) → llama-server ${denseGguf.model} (100% VRAM)`
      });
      if (ollamaLight || ollamaAny) {
        fallbackPlan = { engine: 'ollama', category, model: ollamaLight || ollamaAny, numCtx: 16384 };
      }
    } else if (ollamaLight || ollamaAny) {
      const chosen = ollamaLight || ollamaAny;
      plan = {
        engine: 'ollama',
        category,
        model: chosen,
        modelPath: '',
        numCtx: 16384,
        maxSafeCtx: 32768,
        llamaArgs: [],
        reason: `Coding ngắn → Ollama ${chosen} (ctx=16K)`,
        sticky: false,
        downgraded: false
      };
    }
  } else {
    // fast_chat
    if (ollamaLight) {
      plan = {
        engine: 'ollama',
        category,
        model: ollamaLight,
        modelPath: '',
        numCtx: 16384,
        maxSafeCtx: 32768,
        llamaArgs: [],
        reason: `Chat nhanh → Ollama ${ollamaLight} (ctx=16K, nhẹ GPU 3060)`,
        sticky: false,
        downgraded: false
      };
    } else if (llamaBinAvailable && lightGguf) {
      plan = buildGgufPlan(lightGguf, category, 16384, { port: llamaPort });
    } else if (ollamaAny) {
      plan = {
        engine: 'ollama',
        category,
        model: ollamaAny,
        modelPath: '',
        numCtx: 16384,
        maxSafeCtx: 65536,
        llamaArgs: [],
        reason: `Chat nhanh → Ollama ${ollamaAny}`,
        sticky: false,
        downgraded: false
      };
    }
  }

  if (!plan) {
    return {
      engine: 'cloud-fallback',
      category,
      model: '',
      modelPath: '',
      numCtx: 0,
      llamaArgs: [],
      reason: 'Không tìm thấy model local phù hợp (Ollama/GGUF trống)',
      sticky: false,
      downgraded: false,
      fallbackPlan: null
    };
  }

  return { ...plan, fallbackPlan };
}

export class LocalRuntimeSwitcher {
  constructor({
    dataDir = '',
    config = {},
    getConfig = null,
    hostSensor = null,
    spawnFn = spawn,
    fetchFn = fetch,
    nowFn = () => Date.now(),
    catalogScannerFn = scanLocalGgufCatalog,
    binExistsFn = (p) => fs.existsSync(p),
    tierStorage = null
  } = {}) {
    this.dataDir = String(dataDir || '').trim();
    this._baseConfig = { ...DEFAULT_SWITCHER_CONFIG, ...(config || {}) };
    this._getConfig = typeof getConfig === 'function' ? getConfig : null;
    this._hostSensor = hostSensor;
    this._spawnFn = spawnFn;
    this._fetchFn = fetchFn;
    this._nowFn = nowFn;
    this._catalogScannerFn = catalogScannerFn;
    this._binExistsFn = binExistsFn;
    this._tierStorage = tierStorage;

    this._child = null;
    this._activeRuntime = null;
    this._lastDiagnosis = null;
    this._lastActivityAt = 0;
    this._switchLock = Promise.resolve();
    this._idleTimer = null;
    this._history = [];
    this.stats = {
      diagnoses: 0,
      switches: 0,
      ollamaEvictions: 0,
      llamaStarts: 0,
      llamaStops: 0,
      oomSelfHeals: 0,
      errors: 0
    };
  }

  getConfig() {
    const ext = this._getConfig?.()?.localRuntimeSwitcher || {};
    return {
      ...this._baseConfig,
      ...(ext && typeof ext === 'object' ? ext : {})
    };
  }

  isEnabled() {
    return this.getConfig().enabled !== false;
  }

  getOllamaUrl() {
    return String(this._getConfig?.()?.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  }

  getCatalog() {
    if (this._tierStorage && typeof this._tierStorage.getUnifiedGgufCatalog === 'function') {
      return this._tierStorage.getUnifiedGgufCatalog();
    }
    return this._catalogScannerFn(this.getConfig().ggufDir);
  }

  isLlamaBinAvailable() {
    return Boolean(this._binExistsFn(this.getConfig().llamaServerBin));
  }

  async _fetchOllamaList(endpoint, fallback = []) {
    try {
      const res = await this._fetchFn(`${this.getOllamaUrl()}${endpoint}`, {
        signal: AbortSignal.timeout(4000)
      });
      if (!res.ok) return fallback;
      const data = await res.json().catch(() => null);
      return Array.isArray(data?.models) ? data.models : fallback;
    } catch {
      return fallback;
    }
  }

  async diagnose(opts = {}) {
    const cfg = this.getConfig();
    const availableOllamaModels = Array.isArray(opts.availableOllamaModels)
      ? opts.availableOllamaModels
      : await this._fetchOllamaList('/api/tags', []);
    const hostState = opts.hostState || this._hostSensor?.getStatus?.()?.state || 'IDLE';
    const plan = diagnoseTaskProfile({
      instruction: opts.instruction || opts.prompt || '',
      hasImages: Boolean(opts.hasImages),
      attachmentsCount: Number(opts.attachmentsCount) || 0,
      promptChars: Number(opts.promptChars) || 0,
      availableOllamaModels,
      ggufCatalog: this.getCatalog(),
      llamaBinAvailable: this.isLlamaBinAvailable(),
      hostState,
      activeRuntime: this._activeRuntime,
      switchCooldownMs: cfg.switchCooldownMs,
      llamaPort: cfg.llamaPort,
      nowMs: this._nowFn()
    });
    this._lastDiagnosis = { ...plan, at: this._nowFn() };
    this.stats.diagnoses += 1;
    return plan;
  }

  async evictOllamaModels() {
    const url = this.getOllamaUrl();
    const loaded = await this._fetchOllamaList('/api/ps', []);
    let evicted = 0;
    for (const m of loaded) {
      const name = String(m?.name || m?.model || '').trim();
      if (!name) continue;
      try {
        await this._fetchFn(`${url}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(10_000),
          body: JSON.stringify({ model: name, keep_alive: 0 })
        });
        evicted += 1;
      } catch {}
    }
    if (evicted > 0) this.stats.ollamaEvictions += evicted;
    return evicted;
  }

  _recordHistory(entry) {
    this._history.push({ at: this._nowFn(), ...entry });
    if (this._history.length > 40) this._history.shift();
    if (this.dataDir) {
      try {
        atomicWriteFileSync(
          path.join(this.dataDir, 'runtime-switcher-state.json'),
          JSON.stringify({ activeRuntime: this._activeRuntime, stats: this.stats, history: this._history.slice(-20) }, null, 2),
          'utf8'
        );
      } catch {}
    }
  }

  _resetIdleTimer() {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
    const ms = Number(this.getConfig().idleStopMs) || 0;
    if (ms <= 0 || !this._child) return;
    this._idleTimer = setTimeout(() => {
      this.stopLlamaServer('idle_timeout').catch(() => {});
    }, ms);
    this._idleTimer.unref?.();
  }

  async stopLlamaServer(reason = 'manual') {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
    const child = this._child;
    this._child = null;
    const prevModel = this._activeRuntime?.engine === 'llama-server' ? this._activeRuntime.model : '';
    if (this._activeRuntime?.engine === 'llama-server') {
      this._activeRuntime = null;
    }
    if (!child) return { ok: true, stopped: false, reason };

    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const killer = setTimeout(() => {
        try { child.kill?.('SIGKILL'); } catch {}
        finish();
      }, 4000);
      killer.unref?.();
      child.once?.('exit', () => {
        clearTimeout(killer);
        finish();
      });
      try {
        child.kill?.('SIGTERM');
      } catch {
        clearTimeout(killer);
        finish();
      }
    });

    this.stats.llamaStops += 1;
    this._recordHistory({ event: 'llama_stop', model: prevModel, reason });
    return { ok: true, stopped: true, model: prevModel, reason };
  }

  async _waitForLlamaHealth(child, port, timeoutMs) {
    let stderrTail = '';
    const onData = (chunk) => {
      stderrTail = (stderrTail + String(chunk || '')).slice(-2000);
    };
    child.stderr?.on?.('data', onData);
    child.stdout?.on?.('data', onData);

    let exited = false;
    let exitCode = null;
    child.once?.('exit', (code) => {
      exited = true;
      exitCode = code;
    });

    const deadline = this._nowFn() + timeoutMs;
    while (this._nowFn() < deadline) {
      if (exited) {
        return { ok: false, exited: true, exitCode, error: stderrTail || `EXIT_${exitCode}` };
      }
      try {
        const res = await this._fetchFn(`http://127.0.0.1:${port}/health`, {
          signal: AbortSignal.timeout(2000)
        });
        if (res.ok) return { ok: true };
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    return { ok: false, timeout: true, error: stderrTail || 'HEALTH_TIMEOUT' };
  }

  _saferRetryProfile(profile) {
    if (profile.isMoe) {
      return {
        ...profile,
        ncmoe: Math.min(48, (Number(profile.ncmoe) || 30) + 4)
      };
    }
    const nextCtx = profile.numCtx > 16384 ? 16384 : Math.max(8192, Math.floor((Number(profile.numCtx) || 16384) / 2));
    return {
      ...profile,
      numCtx: nextCtx,
      tensorSplit: denseSplitForCtx(nextCtx)
    };
  }

  async _ensureRuntimeInner(plan = {}) {
    const cfg = this.getConfig();
    if (!plan || plan.engine === 'cloud-fallback') {
      return { ok: false, reason: plan?.reason || 'CLOUD_FALLBACK' };
    }

    if (plan.engine === 'ollama') {
      if (this._activeRuntime?.engine === 'llama-server' || this._child) {
        await this.stopLlamaServer('switch_to_ollama');
      }
      const now = this._nowFn();
      if (!this._activeRuntime || this._activeRuntime.model !== plan.model || this._activeRuntime.engine !== 'ollama') {
        this.stats.switches += 1;
        this._activeRuntime = {
          engine: 'ollama',
          model: plan.model,
          modelPath: '',
          numCtx: Number(plan.numCtx) || 16384,
          maxSafeCtx: Number(plan.maxSafeCtx) || 65536,
          startedAt: now
        };
        this._recordHistory({ event: 'switch_ollama', model: plan.model, numCtx: this._activeRuntime.numCtx, reason: plan.reason });
      }
      this._lastActivityAt = now;
      return { ok: true, runtime: { ...this._activeRuntime } };
    }

    // Target is llama-server
    if (
      this._child &&
      this._activeRuntime?.engine === 'llama-server' &&
      this._activeRuntime.modelPath === plan.modelPath &&
      Number(this._activeRuntime.numCtx) === Number(plan.numCtx) &&
      Number(this._activeRuntime.ncmoe || 0) === Number(plan.ncmoe || 0)
    ) {
      this._lastActivityAt = this._nowFn();
      this._resetIdleTimer();
      try { this._tierStorage?.recordModelUse?.(plan.model); } catch {}
      return { ok: true, reused: true, runtime: { ...this._activeRuntime } };
    }

    if (!this.isLlamaBinAvailable()) {
      this.stats.errors += 1;
      return { ok: false, reason: 'LLAMA_SERVER_BIN_MISSING' };
    }

    await this.stopLlamaServer('switch_model');
    await this.evictOllamaModels();

    let attemptProfile = { ...plan };
    const maxAttempts = 1 + Math.max(0, Number(cfg.maxOomRetries) || 0);

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const args = buildLlamaServerArgs(attemptProfile, { port: cfg.llamaPort });
      const child = this._spawnFn(cfg.llamaServerBin, args, {
        stdio: ['ignore', 'pipe', 'pipe']
      });
      this._child = child;
      const health = await this._waitForLlamaHealth(child, cfg.llamaPort, cfg.loadTimeoutMs);
      if (health.ok) {
        const now = this._nowFn();
        this.stats.llamaStarts += 1;
        this.stats.switches += 1;
        this._activeRuntime = {
          engine: 'llama-server',
          model: attemptProfile.model,
          modelPath: attemptProfile.modelPath,
          isMoe: Boolean(attemptProfile.isMoe),
          numCtx: attemptProfile.numCtx,
          maxSafeCtx: attemptProfile.maxSafeCtx,
          tensorSplit: attemptProfile.tensorSplit,
          ncmoe: attemptProfile.ncmoe || 0,
          threads: attemptProfile.threads || 8,
          port: cfg.llamaPort,
          tier: attemptProfile.tier || 'cold',
          startedAt: now,
          oomHealed: attempt > 0
        };
        this._lastActivityAt = now;
        this._resetIdleTimer();
        try { this._tierStorage?.recordModelUse?.(attemptProfile.model); } catch {}
        this._recordHistory({
          event: attempt > 0 ? 'llama_start_oom_healed' : 'llama_start',
          model: attemptProfile.model,
          numCtx: attemptProfile.numCtx,
          ncmoe: attemptProfile.ncmoe || 0,
          tensorSplit: attemptProfile.tensorSplit
        });
        return { ok: true, oomHealed: attempt > 0, runtime: { ...this._activeRuntime } };
      }

      // Failed: stop child cleanly
      await this.stopLlamaServer('startup_failed');
      if (attempt + 1 < maxAttempts && OOM_ERROR_RE.test(String(health.error || ''))) {
        this.stats.oomSelfHeals += 1;
        attemptProfile = this._saferRetryProfile(attemptProfile);
        continue;
      }
      this.stats.errors += 1;
      return { ok: false, reason: String(health.error || 'LLAMA_STARTUP_FAILED').slice(0, 400) };
    }

    return { ok: false, reason: 'LLAMA_STARTUP_FAILED' };
  }

  ensureRuntime(plan) {
    const run = this._switchLock.then(() => this._ensureRuntimeInner(plan), () => this._ensureRuntimeInner(plan));
    this._switchLock = run.catch(() => {});
    return run;
  }

  async switchForRequest(opts = {}) {
    const plan = await this.diagnose(opts);
    const res = await this.ensureRuntime(plan);
    return { plan, ...res };
  }

  async chatWithLlamaServer(messages = [], { signal, temperature = 0.2, maxTokens = 2048, onDelta = null } = {}) {
    const cfg = this.getConfig();
    if (!this._activeRuntime || this._activeRuntime.engine !== 'llama-server') {
      throw new Error('LLAMA_SERVER_NOT_RUNNING');
    }
    this._lastActivityAt = this._nowFn();
    this._resetIdleTimer();

    const url = `http://127.0.0.1:${cfg.llamaPort}/v1/chat/completions`;
    const body = {
      model: this._activeRuntime.model,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream: Boolean(onDelta)
    };

    const res = await this._fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`LLAMA_HTTP_${res.status}: ${txt.slice(0, 240)}`);
    }

    if (!onDelta) {
      const data = await res.json();
      return String(data?.choices?.[0]?.message?.content || '').trim();
    }

    let full = '';
    const reader = res.body?.getReader?.();
    if (!reader) {
      const data = await res.json();
      const content = String(data?.choices?.[0]?.message?.content || '').trim();
      if (content) onDelta(content);
      return content;
    }

    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const obj = JSON.parse(payload);
          const delta = obj?.choices?.[0]?.delta?.content || '';
          if (delta) {
            full += delta;
            onDelta(delta);
          }
        } catch {}
      }
    }
    return full.trim();
  }

  getStatus() {
    const cfg = this.getConfig();
    return {
      enabled: this.isEnabled(),
      config: cfg,
      llamaBinAvailable: this.isLlamaBinAvailable(),
      catalog: this.getCatalog(),
      activeRuntime: this._activeRuntime ? { ...this._activeRuntime } : null,
      lastDiagnosis: this._lastDiagnosis ? { ...this._lastDiagnosis } : null,
      lastActivityAt: this._lastActivityAt,
      stats: { ...this.stats },
      history: this._history.slice(-15)
    };
  }
}
