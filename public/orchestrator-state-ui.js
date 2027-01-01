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
 * Build a fully populated, always-defined orchestrator status view model.
 * Guarantees no undefined or empty-string fields in the returned object.
 * @param {object} state - raw orchestrator state
 * @param {string} [state.handoffState] - current handoff state string
 * @param {string} [state.failoverReason] - current failover reason string
 * @param {string} [state.activeBrainId] - currently active brain identifier
 * @param {boolean} [state.ready] - whether the orchestrator is ready
 * @param {string} [state.detail] - human-readable detail string
 * @returns {{ label: string, detail: string, canAct: boolean, inProgress: boolean, activeBrainId: string, failoverReason: string }}
 */
export function buildOrchestratorStatusView(state = {}) {
  const safeState = state && typeof state === 'object' ? state : {};
  const handoff = normalizeHandoffState(safeState.handoffState);
  const failover = normalizeFailoverReason(safeState.failoverReason);
  const activeBrainId = String(safeState.activeBrainId ?? '').trim() || 'default';
  const ready = Boolean(safeState.ready);
  const hasMetrics = safeState.metrics && typeof safeState.metrics === 'object';
  const hasPeerHealer = safeState.peerHealer && typeof safeState.peerHealer === 'object';
  const hasHelpRequests = Array.isArray(safeState.helpRequests);
  const isUnavailable = !safeState.handoffState && !safeState.failoverReason && !safeState.activeBrainId && !safeState.ready && !hasMetrics;
  const label = isUnavailable ? 'unavailable' : handoff.label;
  const canAct = !handoff.inProgress && ready && !failover.active && !isUnavailable;
  const detail = String(safeState.detail ?? '').trim() || (isUnavailable ? 'Orchestrator status unavailable' : buildDefaultDetail(handoff, failover, activeBrainId));
  return {
    label,
    detail,
    canAct,
    inProgress: handoff.inProgress,
    activeBrainId,
    failoverReason: failover.label,
    isUnavailable,
    hasMetrics,
    hasPeerHealer,
    hasHelpRequests
  };
}

function buildDefaultDetail(handoff, failover, brainId) {
  if (handoff.inProgress) return `Handoff in progress (state: ${handoff.label})`;
  if (failover.active) return `Failover active (reason: ${failover.label})`;
  return `Orchestrator idle, brain: ${brainId}`;
}

/**
 * Determine whether orchestrator controls should be enabled.
 * @param {object} state
 * @returns {boolean}
 */
export function canOrchestratorAct(state = {}) {
  const handoff = normalizeHandoffState(state.handoffState);
  const failover = normalizeFailoverReason(state.failoverReason);
  return !handoff.inProgress && !failover.active && Boolean(state.ready);
}
