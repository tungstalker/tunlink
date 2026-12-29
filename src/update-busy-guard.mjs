/**
 * Pure helper guards for fast macOS desktop bundle syncing,
 * busy-task checkpoint-and-apply update deferral, and cross-platform Watchdog routing.
 * Zero local imports.
 */

export const DEFAULT_BUSY_GRACE_MS = 180_000;

export function shouldSyncMacDesktopBundle({ changedFiles = [], appExists = true, forceSync = false } = {}) {
  if (forceSync === true) {
    return { shouldSync: true, reason: 'FORCE_SYNC' };
  }
  if (!appExists) {
    return { shouldSync: true, reason: 'APP_MISSING' };
  }
  if (Array.isArray(changedFiles) && changedFiles.length > 0) {
    const hasDesktopChanges = changedFiles.some((f) => {
      if (typeof f !== 'string') return false;
      const normalized = f.replace(/\\/g, '/').trim();
      return normalized === 'desktop' || normalized.startsWith('desktop/');
    });
    return hasDesktopChanges
      ? { shouldSync: true, reason: 'DESKTOP_FILES_CHANGED' }
      : { shouldSync: false, reason: 'NO_DESKTOP_CHANGES' };
  }
  return { shouldSync: false, reason: 'NO_DESKTOP_DIFF' };
}

export function evaluateBusyUpdateDeferral({
  isBusy = false,
  pendingSinceMs = 0,
  nowMs = Date.now(),
  graceMs = DEFAULT_BUSY_GRACE_MS,
  taskStuckOrLooping = false
} = {}) {
  if (!isBusy) {
    return { action: 'apply_now', waitedMs: 0, reason: 'IDLE' };
  }
  const waitedMs = pendingSinceMs > 0 ? Math.max(0, nowMs - pendingSinceMs) : 0;
  if (taskStuckOrLooping === true) {
    return { action: 'checkpoint_and_apply', waitedMs, reason: 'TASK_LOOP_OR_STUCK' };
  }
  const effectiveGrace = Math.max(50, Number(graceMs) || DEFAULT_BUSY_GRACE_MS);
  if (pendingSinceMs > 0 && waitedMs >= effectiveGrace) {
    return { action: 'checkpoint_and_apply', waitedMs, reason: 'BUSY_GRACE_EXCEEDED' };
  }
  return { action: 'defer', waitedMs, reason: 'WAITING_FOR_ACTIVE_TASK' };
}

export function isAndroidMobilePeer(node) {
  return Boolean(
    node &&
    (String(node.platform || '').toLowerCase() === 'android' ||
      String(node.deviceType || '').toLowerCase() === 'mobile')
  );
}

export function pickPeerWatchdogHealAction(pingData = {}) {
  if (pingData.hungTask) return 'clear-hung-tasks';
  if (pingData.bootMismatch) return 'restart-tunlink';
  if (pingData.macEngineExpected && pingData.macEngineOk === false) return 'restart-mac-engine';
  if (pingData.tunnelOk === false) return 'restart-tunnel';
  if (pingData.outboundTunnelOk === false) return 'reconnect-tunnel';
  if (pingData.ollamaExpected !== false && pingData.ollamaOk === false) return 'restart-ollama';
  if ((pingData.watchedApps || []).some((a) => a && (a.crashed || a.frozen))) return 'restart-apps';
  if ((pingData.issues || []).length > 0) return 'auto-heal';
  return null;
}

/**
 * Determines whether a git error is a transient network/proxy issue
 * that may succeed on retry, as opposed to a permanent/local error.
 */
export function isTransientGitNetworkError(err) {
  if (err == null) return false;

  let text = '';
  if (typeof err === 'string') {
    text = err;
  } else if (typeof err === 'object') {
    text = [err.message, err.stderr].filter(Boolean).join(' ');
  } else {
    return false;
  }
  if (!text) return false;

  const permanentPattern =
    /not a git repository|permission denied|authentication failed|merge conflict|corrupt|invalid object|bad revision|401|403|404/i;
  if (permanentPattern.test(text)) return false;

  const transientPattern =
    /timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|Could not resolve host|Connection reset|Failed to connect|RPC failed|HTTP 50[234]|unable to access|SSL connection timeout|early EOF|The remote end hung up/i;
  return transientPattern.test(text);
}
