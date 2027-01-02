/**
 * public/orchestrator-state-ui.js
 * Pure UI-state normalization helpers for the orchestrator brain picker.
 * Guarantees: no undefined/empty labels, no stuck busy flags, deterministic output.
 */

const HANDOFF_STATES = new Set([
  'idle', 'preparing', 'in_progress', 'completed', 'aborted', 'failed', 'unknown'
]);

const FAILOVER_REASONS = new Set([
  'none', 'auth_error', 'quota_exhausted', 'rate_limited', 'node_offline',
  'engine_error', 'timeout', 'capacity_exhausted', 'unknown'
]);

const LATENCY_DEGRADED_MS = 5000;

function coerceNumber(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function coerceCount(value) {
  const num = coerceNumber(value, 0);
  return num > 0 ? Math.floor(num) : 0;
}

/**
 * Normalize a raw handoff state string into a deterministic, non-empty label
 * and an explicit boolean inProgress flag.
 * @param {string|undefined|null} raw
 * @returns {{ label: string, inProgress: boolean, raw: string }}
 */
export function normalizeHandoffState(raw) {
  const str = String(raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '_');
  const label = HANDOFF_STATES.has(str) ? str : 'unknown';
  const inProgress = label === 'preparing' || label === 'in_progress';
  return { label, inProgress, raw: String(raw ?? '') };
}

/**
 * Normalize a raw failover reason string into a deterministic, non-empty label
 * and a boolean indicating whether the reason represents an active problem.
 * @param {string|undefined|null} raw
 * @returns {{ label: string, active: boolean, raw: string }}
 */
export function normalizeFailoverReason(raw) {
  const str = String(raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '_');
  const label = FAILOVER_REASONS.has(str) ? str : 'unknown';
  const active = label !== 'none' && label !== 'unknown';
  return { label, active, raw: String(raw ?? '') };
}

/**
 * Normalize a raw metrics/telemetry payload into a fully-defined, numeric view model.
 * Malformed or partial responses never throw and never blank the panel.
 * @param {object|undefined|null} raw
 * @returns {{ latencyMs: number, errorCount: number, requestCount: number, successCount: number, timeoutCount: number, hasData: boolean, degraded: boolean }}
 */
export function normalizeMetrics(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const latencyMs = Math.max(0, coerceNumber(src.latencyMs, 0));
  const errorCount = coerceCount(src.errorCount);
  const requestCount = coerceCount(src.requestCount);
  const successCount = coerceCount(src.successCount);
  const timeoutCount = coerceCount(src.timeoutCount);
  const hasData = requestCount > 0 || errorCount > 0 || successCount > 0 || latencyMs > 0;
  const degraded = errorCount > 0 || timeoutCount > 0 || latencyMs > LATENCY_DEGRADED_MS;
  return { latencyMs, errorCount, requestCount, successCount, timeoutCount, hasData, degraded };
}

/**
 * Build a fully populated, always-defined orchestrator status view model.
 * Guarantees no undefined or empty-string fields in the returned object.
 * @param {object} state - raw orchestrator state
 * @returns {object} normalized status view model
 */
export function buildOrchestratorStatusView(state = {}) {
  const safeState = state && typeof state === 'object' ? state : {};
  const handoff = normalizeHandoffState(safeState.handoffState);
  const failover = normalizeFailoverReason(safeState.failoverReason);
  const metrics = normalizeMetrics(safeState.metrics);
  const activeBrainId = String(safeState.activeBrainId ?? '').trim() || 'default';
  const ready = Boolean(safeState.ready);
  const hasPeerHealer = safeState.peerHealer !== null && typeof safeState.peerHealer === 'object';
  const hasHelpRequests = Array.isArray(safeState.helpRequests);
  const isUnavailable = !safeState.handoffState && !safeState.failoverReason && !safeState.activeBrainId && !safeState.ready && !metrics.hasData;
  const degraded = metrics.degraded || failover.active;
  const label = isUnavailable ? 'unavailable' : handoff.label;
  const canAct = !handoff.inProgress && ready && !failover.active && !isUnavailable && !degraded;
  const detail = String(safeState.detail ?? '').trim() || (isUnavailable ? 'Orchestrator status unavailable' : buildDefaultDetail(handoff, failover, activeBrainId, metrics));
  return {
    label,
    detail,
    canAct,
    inProgress: handoff.inProgress,
    activeBrainId,
    failoverReason: failover.label,
    isUnavailable,
    degraded,
    hasMetrics: metrics.hasData,
    hasPeerHealer,
    hasHelpRequests,
    metrics
  };
}

function buildDefaultDetail(handoff, failover, brainId, metrics) {
  if (handoff.inProgress) return `Handoff in progress (state: ${handoff.label})`;
  if (failover.active) return `Failover active (reason: ${failover.label})`;
  if (metrics.degraded) return `Degraded telemetry (errors: ${metrics.errorCount}, latency: ${metrics.latencyMs}ms)`;
  return `Orchestrator idle, brain: ${brainId}`;
}

/**
 * Determine whether orchestrator controls should be enabled.
 * @param {object} state
 * @returns {boolean}
 */
export function canOrchestratorAct(state = {}) {
  const safeState = state && typeof state === 'object' ? state : {};
  const handoff = normalizeHandoffState(safeState.handoffState);
  const failover = normalizeFailoverReason(safeState.failoverReason);
  const metrics = normalizeMetrics(safeState.metrics);
  return !handoff.inProgress && !failover.active && !metrics.degraded && Boolean(safeState.ready);
}
