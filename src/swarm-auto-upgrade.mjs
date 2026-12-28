// Helper guards for automatic Full Agent Swarm join & Browser-Node cleanup.
// Security invariant: joining a Swarm or upgrading to Full Agent NEVER grants
// remote-control permissions to any other machine; Control ACL stays separate
// and always requires explicit user confirmation (PIN or /grant-control).

function isLoopbackHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

/**
 * Validate that a browser cross-origin request to localhost /api/swarm/join-auto
 * can only join the exact Hub origin the user is currently visiting (or loopback).
 */
export function validateAutoFullAgentJoinOrigin({ originHeader = '', hubUrl = '' } = {}) {
  let hubParsed;
  try {
    hubParsed = new URL(String(hubUrl || '').trim());
  } catch {
    return { ok: false, error: 'Địa chỉ Swarm (hubUrl) không hợp lệ.' };
  }
  if (hubParsed.protocol !== 'http:' && hubParsed.protocol !== 'https:') {
    return { ok: false, error: 'Địa chỉ Swarm (hubUrl) phải dùng http:// hoặc https://.' };
  }

  const rawOrigin = String(originHeader || '').trim();
  if (!rawOrigin) {
    return { ok: true, isLoopbackOrigin: true, hubOrigin: hubParsed.origin.toLowerCase() };
  }

  let originParsed;
  try {
    originParsed = new URL(rawOrigin);
  } catch {
    return { ok: false, error: 'Origin không hợp lệ.' };
  }
  if (originParsed.protocol !== 'http:' && originParsed.protocol !== 'https:') {
    return { ok: false, error: 'Origin không được hỗ trợ.' };
  }

  if (isLoopbackHost(originParsed.hostname)) {
    return { ok: true, isLoopbackOrigin: true, hubOrigin: hubParsed.origin.toLowerCase() };
  }

  if (originParsed.origin.toLowerCase() !== hubParsed.origin.toLowerCase()) {
    return {
      ok: false,
      error: 'Origin không khớp với địa chỉ Swarm đích.'
    };
  }

  return { ok: true, isLoopbackOrigin: false, hubOrigin: hubParsed.origin.toLowerCase() };
}

/**
 * Collect stale browser-only peer IDs that should be removed when a Full Agent joins.
 * Never returns desktop/mobile peers.
 */
export function collectBrowserNodesToClean(trustedPeers = {}, { browserNodeId = '', platform = '', deviceType = 'desktop' } = {}) {
  if (String(deviceType || '') === 'browser') return [];
  const cleanBrowserId = String(browserNodeId || '').trim();
  const cleanPlatform = String(platform || '').trim().toLowerCase();
  const toRemove = new Set();

  for (const [peerId, peer] of Object.entries(trustedPeers || {})) {
    if (!peer || peer.deviceType !== 'browser') continue;
    if (cleanBrowserId && peerId === cleanBrowserId) {
      toRemove.add(peerId);
      continue;
    }
    const peerPlatform = String(peer.platform || '').trim().toLowerCase();
    if (!cleanPlatform || peerPlatform === cleanPlatform) {
      toRemove.add(peerId);
    }
  }
  return Array.from(toRemove);
}

/**
 * Enforce Zero-Trust Control ACL invariant during automatic Full Agent join:
 * - Newly joined Hubs ALWAYS start with remote control revoked.
 * - Already-paired Hubs keep their existing user-confirmed ACL (never auto-granted).
 */
export function shouldRevokeControlOnAutoJoin({ wasAlreadyPaired = false, currentlyAllowed = false } = {}) {
  if (!wasAlreadyPaired) return true;
  return !Boolean(currentlyAllowed);
}
