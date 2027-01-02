/**
 * Context Optimizer Registry & Adapter Layer (Layer 2 `routing` domain).
 * Supports pluggable token-reduction providers (e.g. `rem-graph`, `none`, custom).
 * Zero cross-domain imports, zero npm dependencies.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const OPTIMIZER_MODES = Object.freeze(['token_saver', 'standard']);

export const DEFAULT_CONTEXT_OPTIMIZER = Object.freeze({
  enabled: true,
  provider: 'rem-graph',
  mode: 'token_saver'
});

export const EXTERNAL_INBOUND_CONTEXT_OPTIMIZER = Object.freeze({
  enabled: false,
  provider: 'none',
  mode: 'standard'
});

const PROVIDER_ID_RE = /[^a-z0-9._-]/g;
const REMGRAPH_BINARIES = Object.freeze(['rem-graph', 'remgraph', 'rem-graph-mcp']);
const REMGRAPH_CACHE_TTL_MS = 15_000;
let _remGraphProbeCache = { at: 0, value: null };

export function isRemGraphProvider(id = '') {
  return /^rem-?graph$/i.test(String(id || '').trim());
}

export function clearRemGraphAvailabilityCache() {
  _remGraphProbeCache = { at: 0, value: null };
}

function isExecutableFile(filePath, fsMod = fs) {
  try {
    const st = fsMod.statSync(filePath);
    if (!st.isFile()) return false;
    if (process.platform === 'win32') return true;
    return (st.mode & 0o111) !== 0;
  } catch (_e) {
    return false;
  }
}

function objectHasRemGraphMcp(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (obj.mcpServers && typeof obj.mcpServers === 'object') {
    if (Object.keys(obj.mcpServers).some((k) => /rem-?graph/i.test(k))) return true;
  }
  if (obj.projects && typeof obj.projects === 'object') {
    for (const proj of Object.values(obj.projects)) {
      if (proj?.mcpServers && typeof proj.mcpServers === 'object') {
        if (Object.keys(proj.mcpServers).some((k) => /rem-?graph/i.test(k))) return true;
      }
    }
  }
  return false;
}

export function probeRemGraphAvailability({
  cwd = process.cwd(),
  homeDir = os.homedir(),
  env = process.env,
  fsMod = fs,
  mcpConfigPaths = null
} = {}) {
  const isDefaultCall = mcpConfigPaths === null && fsMod === fs && cwd === process.cwd() && homeDir === os.homedir() && env === process.env;
  const now = Date.now();
  if (isDefaultCall && _remGraphProbeCache.value && (now - _remGraphProbeCache.at) < REMGRAPH_CACHE_TTL_MS) {
    return _remGraphProbeCache.value;
  }

  const sep = process.platform === 'win32' ? ';' : ':';
  const pathDirs = String(env?.PATH || '').split(sep).filter(Boolean);
  const extraDirs = [
    path.join(homeDir, '.local', 'bin'),
    path.join(homeDir, '.cargo', 'bin'),
    '/usr/local/bin'
  ];
  const dirs = [...new Set([...pathDirs, ...extraDirs])];
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];

  let binaryPath = '';
  for (const dir of dirs) {
    for (const bin of REMGRAPH_BINARIES) {
      for (const ext of exts) {
        const cand = path.join(dir, `${bin}${ext}`);
        if (isExecutableFile(cand, fsMod)) {
          binaryPath = cand;
          break;
        }
      }
      if (binaryPath) break;
    }
    if (binaryPath) break;
  }

  const cfgPaths = Array.isArray(mcpConfigPaths) ? mcpConfigPaths : [
    path.join(cwd, '.mcp.json'),
    path.join(homeDir, '.mcp.json'),
    path.join(homeDir, '.claude.json'),
    path.join(homeDir, '.claude', 'settings.json'),
    path.join(homeDir, '.gemini', 'config', 'mcp_config.json')
  ];
  let mcpSource = '';
  for (const cfgPath of cfgPaths) {
    try {
      if (!fsMod.existsSync(cfgPath)) continue;
      const parsed = JSON.parse(fsMod.readFileSync(cfgPath, 'utf8') || '{}');
      if (objectHasRemGraphMcp(parsed)) {
        mcpSource = cfgPath;
        break;
      }
    } catch (_e) {
      // skip unreadable config
    }
  }

  const hasBinary = Boolean(binaryPath);
  const hasMcp = Boolean(mcpSource);
  const isValidHop = hasBinary || hasMcp;
  const result = {
    available: isValidHop,
    hasBinary,
    hasMcp,
    binaryPath,
    mcpSource,
    reason: isValidHop ? '' : 'REMGRAPH_NOT_INSTALLED_OR_INVALID_MCP'
  };
  if (isDefaultCall) _remGraphProbeCache = { at: now, value: result };
  return result;
}

export function normalizeOptimizerProviderId(raw, fallback = 'rem-graph') {
  const clean = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 48);
  if (clean === 'remgraph') return 'rem-graph';
  const resolved = clean || String(fallback || 'rem-graph').trim().toLowerCase() || 'rem-graph';
  return resolved === 'remgraph' ? 'rem-graph' : resolved;
}

export function normalizeContextOptimizerConfig(raw, fallback = DEFAULT_CONTEXT_OPTIMIZER) {
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_CONTEXT_OPTIMIZER;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      enabled: Boolean(base.enabled),
      provider: normalizeOptimizerProviderId(base.provider, 'rem-graph'),
      mode: OPTIMIZER_MODES.includes(base.mode) ? base.mode : 'token_saver'
    };
  }
  const hasProvider = raw.provider !== undefined && raw.provider !== null && String(raw.provider).trim() !== '';
  const provider = hasProvider
    ? normalizeOptimizerProviderId(raw.provider, base.provider || 'rem-graph')
    : normalizeOptimizerProviderId(base.provider, 'rem-graph');
  const hasMode = raw.mode !== undefined && raw.mode !== null && String(raw.mode).trim() !== '';
  const rawMode = hasMode ? String(raw.mode).trim().toLowerCase() : String(base.mode || 'token_saver').trim().toLowerCase();
  const mode = OPTIMIZER_MODES.includes(rawMode) ? rawMode : (OPTIMIZER_MODES.includes(base.mode) ? base.mode : 'token_saver');
  const enabled = raw.enabled !== undefined ? Boolean(raw.enabled) : Boolean(base.enabled);
  return { enabled, provider, mode };
}

function normalizeAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    throw new Error('Optimizer adapter must be an object with { id, label }.');
  }
  const id = String(adapter.id || '').trim().toLowerCase().replace(PROVIDER_ID_RE, '').slice(0, 48);
  if (!id) throw new Error('Optimizer adapter requires a valid id.');
  const label = String(adapter.label || id).trim().slice(0, 64) || id;
  const rawModes = Array.isArray(adapter.modes) && adapter.modes.length > 0 ? adapter.modes : OPTIMIZER_MODES;
  const modes = Array.from(new Set(rawModes.map((m) => String(m || '').trim().toLowerCase()).filter((m) => OPTIMIZER_MODES.includes(m))));
  return {
    id,
    label,
    modes: modes.length > 0 ? modes : [...OPTIMIZER_MODES],
    description: String(adapter.description || '').trim().slice(0, 240),
    optimize: typeof adapter.optimize === 'function' ? adapter.optimize : null
  };
}

export class ContextOptimizerRegistry {
  constructor(initialAdapters = [], { probeRemGraphFn = null } = {}) {
    this._adapters = new Map();
    this._probeRemGraphFn = typeof probeRemGraphFn === 'function' ? probeRemGraphFn : null;
    this._warnedFallback = false;
    this.register({
      id: 'rem-graph',
      label: 'RemGraph',
      modes: ['token_saver', 'standard'],
      description: 'Tra symbol qua Code Graph de tiet kiem token'
    });
    this.register({
      id: 'none',
      label: 'Tat (None)',
      modes: ['standard', 'token_saver'],
      description: 'Khong dung bo toi uu context'
    });
    for (const adapter of Array.isArray(initialAdapters) ? initialAdapters : []) {
      try {
        if (adapter && typeof adapter === 'object') {
          this.register(adapter);
        }
      } catch (_e) {
        // skip invalid adapter
      }
    }
  }

  register(adapter) {
    const norm = normalizeAdapter(adapter);
    this._adapters.set(norm.id, norm);
    return norm;
  }

  unregister(id) {
    const clean = normalizeOptimizerProviderId(id, '');
    if (!clean || clean === 'none') return false;
    return this._adapters.delete(clean);
  }

  get(id) {
    if (id === undefined || id === null) return null;
    const clean = normalizeOptimizerProviderId(id, '');
    if (!clean) return null;
    return this._adapters.get(clean) || null;
  }

  has(id) {
    if (id === undefined || id === null) return false;
    const clean = normalizeOptimizerProviderId(id, '');
    return clean ? this._adapters.has(clean) : false;
  }

  evictStale(maxEntries = 100) {
    if (this._adapters.size <= maxEntries) return 0;
    const keys = Array.from(this._adapters.keys());
    let evicted = 0;
    for (const key of keys) {
      if (key !== 'rem-graph' && key !== 'none' && this._adapters.size > maxEntries) {
        this._adapters.delete(key);
        evicted += 1;
      }
    }
    return evicted;
  }

  list() {
    return Array.from(this._adapters.values()).map((a) => ({
      id: a.id,
      label: a.label,
      modes: [...a.modes],
      description: a.description
    }));
  }

  resolveEffective(config, {
    allowInternalGraph = true,
    remGraphAvailable = undefined,
    probeRemGraphFn = null,
    logger = console
  } = {}) {
    const norm = normalizeContextOptimizerConfig(config, DEFAULT_CONTEXT_OPTIMIZER);
    if (!allowInternalGraph || !norm.enabled || norm.provider === 'none') {
      return {
        active: false,
        enabled: false,
        provider: allowInternalGraph ? norm.provider : 'none',
        mode: norm.mode,
        adapter: this.get('none'),
        label: 'Tat'
      };
    }
    if (isRemGraphProvider(norm.provider)) {
      let avail;
      try {
        if (typeof remGraphAvailable === 'boolean') {
          avail = { available: remGraphAvailable };
        } else if (typeof probeRemGraphFn === 'function') {
          avail = probeRemGraphFn();
        } else if (typeof this._probeRemGraphFn === 'function') {
          avail = this._probeRemGraphFn();
        } else {
          avail = probeRemGraphAvailability();
        }
      } catch (err) {
        const errMessage = err?.message || String(err);
        const isPeerNotFound = /peer_not_found|health_monitor_fail/i.test(errMessage) || err?.code === 'HEALTH_MONITOR_FAIL';
        avail = {
          available: isPeerNotFound,
          reason: (isPeerNotFound ? 'PEER_NOT_FOUND_FALLBACK: ' : 'HEALTH_MONITOR_FAIL: ') + errMessage
        };
      }
      if (!avail?.available) {
        const isCustomLogger = logger && logger !== console;
        const fallbackProvider = this.has('none') ? 'none' : norm.provider;
        if (isCustomLogger || !this._warnedFallback) {
          if (!isCustomLogger) this._warnedFallback = true;
          logger?.warn?.('[ContextOptimizer] provider="rem-graph" duoc bat nhung khong tim thay binary/MCP RemGraph hop le tren may — tu dong fallback ve provider="' + fallbackProvider + '".');
        }
        return {
          active: false,
          enabled: false,
          provider: fallbackProvider,
          requestedProvider: norm.provider,
          fallbackReason: avail?.reason || 'REMGRAPH_NOT_INSTALLED',
          warning: 'RemGraph chua duoc cai dat tren may (thieu binary/MCP hop le) — da fallback an toan ve provider="' + fallbackProvider + '".',
          mode: norm.mode,
          adapter: this.get(fallbackProvider) || this.get('none'),
          label: 'Tat (RemGraph chua cai)'
        };
      }
    }
    const adapter = this.get(norm.provider);
    const adapterLabel = adapter ? adapter.label : norm.provider;
    return {
      active: true,
      enabled: true,
      provider: norm.provider,
      mode: norm.mode,
      adapter: adapter || null,
      label: `${adapterLabel} · Bat`
    };
  }
}

export const defaultContextOptimizerRegistry = new ContextOptimizerRegistry();
