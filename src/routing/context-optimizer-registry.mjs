/**
 * Context Optimizer Registry & Adapter Layer (Layer 2 `routing` domain).
 * Supports pluggable token-reduction providers (e.g. `rem-graph`, `none`, custom).
 * Zero cross-domain imports, zero npm dependencies.
 */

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

export function normalizeOptimizerProviderId(raw, fallback = 'rem-graph') {
  const clean = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(PROVIDER_ID_RE, '')
    .slice(0, 48);
  return clean || String(fallback || 'rem-graph').trim().toLowerCase() || 'rem-graph';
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
  constructor(initialAdapters = []) {
    this._adapters = new Map();
    this.register({
      id: 'rem-graph',
      label: 'RemGraph',
      modes: ['token_saver', 'standard'],
      description: 'Tra symbol qua Code Graph để tiết kiệm token'
    });
    this.register({
      id: 'none',
      label: 'Tắt (None)',
      modes: ['standard', 'token_saver'],
      description: 'Không dùng bộ tối ưu context'
    });
    for (const adapter of Array.isArray(initialAdapters) ? initialAdapters : []) {
      this.register(adapter);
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
    const clean = normalizeOptimizerProviderId(id, '');
    return clean ? (this._adapters.get(clean) || null) : null;
  }

  has(id) {
    const clean = normalizeOptimizerProviderId(id, '');
    return clean ? this._adapters.has(clean) : false;
  }

  list() {
    return Array.from(this._adapters.values()).map((a) => ({
      id: a.id,
      label: a.label,
      modes: [...a.modes],
      description: a.description
    }));
  }

  resolveEffective(config, { allowInternalGraph = true } = {}) {
    const norm = normalizeContextOptimizerConfig(config, DEFAULT_CONTEXT_OPTIMIZER);
    if (!allowInternalGraph || !norm.enabled || norm.provider === 'none') {
      return {
        active: false,
        enabled: false,
        provider: allowInternalGraph ? norm.provider : 'none',
        mode: norm.mode,
        adapter: this.get('none'),
        label: 'Tắt'
      };
    }
    const adapter = this.get(norm.provider);
    const adapterLabel = adapter ? adapter.label : norm.provider;
    return {
      active: true,
      enabled: true,
      provider: norm.provider,
      mode: norm.mode,
      adapter: adapter || null,
      label: `${adapterLabel} · Bật`
    };
  }
}

export const defaultContextOptimizerRegistry = new ContextOptimizerRegistry();
