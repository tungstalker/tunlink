import crypto from 'node:crypto';

function sha256Buf(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest();
}

export function normalizePinDigits(raw) {
  return String(raw || '').replace(/\D+/g, '');
}

export function normalizePinForCompare(raw) {
  return String(raw || '').trim().replace(/[\s-]+/g, '').toUpperCase();
}

export function formatPinCode(raw) {
  const digits = normalizePinDigits(raw);
  if (digits.length === 6) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  if (digits.length === 8) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  return digits;
}

export function generateControlPin() {
  const a = crypto.randomInt(100, 1000);
  const b = crypto.randomInt(100, 1000);
  return `${a}-${b}`;
}

export function verifyControlPin(input, expected) {
  const a = normalizePinForCompare(input);
  const b = normalizePinForCompare(expected);
  if (!a || !b) return false;
  return crypto.timingSafeEqual(sha256Buf(a), sha256Buf(b));
}

function isValidNumericPin(raw) {
  const trimmed = String(raw || '').trim();
  const digits = normalizePinDigits(trimmed);
  return /^\d[\d\s-]*\d$/.test(trimmed) && digits.length >= 4 && digits.length <= 12;
}

export function ensureControlAclConfig(config) {
  if (!config || typeof config !== 'object') return false;
  let changed = false;

  if (isValidNumericPin(config.controlPin)) {
    const formatted = formatPinCode(config.controlPin);
    if (config.controlPin !== formatted) {
      config.controlPin = formatted;
      changed = true;
    }
    if (config.pairPassword !== formatted) {
      config.pairPassword = formatted;
      changed = true;
    }
  } else if (isValidNumericPin(config.pairPassword)) {
    const formatted = formatPinCode(config.pairPassword);
    config.controlPin = formatted;
    if (config.pairPassword !== formatted) {
      config.pairPassword = formatted;
    }
    changed = true;
  } else {
    const fresh = generateControlPin();
    config.controlPin = fresh;
    config.pairPassword = fresh;
    changed = true;
  }

  if (!config.controlAllowedPeers || typeof config.controlAllowedPeers !== 'object' || Array.isArray(config.controlAllowedPeers)) {
    config.controlAllowedPeers = {};
    changed = true;
  }

  if (config.controlAclInitialized !== true) {
    for (const [nodeId, peer] of Object.entries(config.trustedPeers || {})) {
      if (!nodeId) continue;
      if (!config.controlAllowedPeers[nodeId]) {
        config.controlAllowedPeers[nodeId] = {
          nodeId,
          nodeName: peer?.nodeName || nodeId,
          grantedAt: peer?.pairedAt || new Date().toISOString(),
          grantedBy: 'migration'
        };
      }
    }
    config.controlAclInitialized = true;
    changed = true;
  }

  const blockedSet = new Set((config.blockedPeers || []).map((b) => b?.nodeId).filter(Boolean));
  for (const nodeId of Object.keys(config.controlAllowedPeers)) {
    if (!config.trustedPeers?.[nodeId] || blockedSet.has(nodeId)) {
      delete config.controlAllowedPeers[nodeId];
      changed = true;
    }
  }

  return changed;
}

export function isPeerControlAllowed(config, peerNodeId) {
  return Boolean(
    peerNodeId &&
    config?.trustedPeers?.[peerNodeId] &&
    config?.controlAllowedPeers?.[peerNodeId] &&
    !(config.blockedPeers || []).some((b) => b.nodeId === peerNodeId)
  );
}

export function checkRequestControlPermission(config, req, auth) {
  if (auth?.isLocal) return { allowed: true };
  if (!auth?.peerNodeId) return { allowed: false, reason: 'unauthenticated' };

  const originNodeId = String(req?.headers?.['x-tunlink-origin-node'] || '').trim();
  if (originNodeId && originNodeId !== config?.nodeId && originNodeId !== auth.peerNodeId) {
    if (!isPeerControlAllowed(config, originNodeId)) {
      return { allowed: false, originNodeId, reason: 'origin_not_allowed' };
    }
  }

  if (!isPeerControlAllowed(config, auth.peerNodeId)) {
    return { allowed: false, peerNodeId: auth.peerNodeId, reason: 'peer_not_allowed' };
  }

  return { allowed: true };
}

export function grantPeerControl(config, { nodeId, nodeName = '', grantedBy = 'owner' } = {}) {
  const cleanId = String(nodeId || '').trim();
  if (!cleanId || !config?.trustedPeers?.[cleanId]) {
    return { ok: false, error: 'Máy không tồn tại trong danh sách đã liên kết.' };
  }
  if (!config.controlAllowedPeers || typeof config.controlAllowedPeers !== 'object' || Array.isArray(config.controlAllowedPeers)) {
    config.controlAllowedPeers = {};
  }
  const entry = {
    nodeId: cleanId,
    nodeName: String(nodeName || config.trustedPeers[cleanId]?.nodeName || cleanId).trim(),
    grantedAt: new Date().toISOString(),
    grantedBy: String(grantedBy || 'owner')
  };
  config.controlAllowedPeers[cleanId] = entry;
  return { ok: true, entry };
}

export function revokePeerControl(config, nodeId) {
  const cleanId = String(nodeId || '').trim();
  const existed = Boolean(
    cleanId &&
    config?.controlAllowedPeers &&
    Object.prototype.hasOwnProperty.call(config.controlAllowedPeers, cleanId)
  );
  if (existed) {
    delete config.controlAllowedPeers[cleanId];
  }
  return { ok: true, removed: existed };
}

export function rotateControlPin(config, customPin = '') {
  const raw = String(customPin || '').trim();
  let nextPin = '';
  if (raw) {
    const digits = raw.replace(/[\s-]+/g, '').trim();
    if (!/^\d{4,12}$/.test(digits)) {
      return { ok: false, error: 'Mã PIN điều khiển chỉ được gồm 4 đến 12 chữ số (0-9).' };
    }
    nextPin = formatPinCode(digits);
  } else {
    nextPin = generateControlPin();
  }

  config.controlPin = nextPin;
  config.pairPassword = nextPin;

  return {
    ok: true,
    controlPin: config.controlPin,
    pairPassword: config.pairPassword,
    preservedCount: Object.keys(config.controlAllowedPeers || {}).length
  };
}

export function verifyControlPinAndGrant(config, { peerNodeId, peerNodeName = '', pin } = {}) {
  const expected = config?.controlPin || config?.pairPassword || '';
  if (!verifyControlPin(pin, expected)) {
    return { ok: false, error: 'Mã PIN điều khiển không đúng!' };
  }
  const granted = grantPeerControl(config, {
    nodeId: peerNodeId,
    nodeName: peerNodeName,
    grantedBy: 'pin'
  });
  if (!granted.ok) return granted;
  return { ok: true, granted: true, entry: granted.entry };
}

export function listControlPermissions(config, linkedNodes = []) {
  const liveById = new Map();
  for (const n of linkedNodes || []) {
    if (!n || !n.nodeId || n.isSelf) continue;
    liveById.set(n.nodeId, n);
  }

  return Object.entries(config?.trustedPeers || {}).map(([nodeId, peer]) => {
    const live = liveById.get(nodeId);
    const allowed = isPeerControlAllowed(config, nodeId);
    const acl = allowed ? config?.controlAllowedPeers?.[nodeId] : null;
    return {
      nodeId,
      nodeName: live?.nodeName || peer?.nodeName || nodeId,
      platform: live?.platform || peer?.platform || 'unknown',
      online: Boolean(live?.online),
      allowed,
      grantedAt: acl?.grantedAt || null,
      grantedBy: acl?.grantedBy || null
    };
  });
}

const MEMBERSHIP_EXACT_PATHS = new Set([
  '/api/node/profile',
  '/api/control/telemetry',
  '/api/control-acl/unlock',
  '/api/control-acl/status',
  '/api/machine/readiness',
  '/api/vms/status',
  '/api/pair/unpair',
  '/api/files/list',
  '/api/bridge/note',
  '/api/worklog/sync',
  '/api/watchdog/ping',
  '/api/ai-pool/chat',
  '/api/wol/relay',
  '/api/update/host-manifest',
  '/api/update/host-bundle'
]);

export function isControlProtectedPeerPath(pathname, method = 'GET', searchParams = null, headers = null) {
  const p = String(pathname || '');
  if (!p) return false;
  if (MEMBERSHIP_EXACT_PATHS.has(p)) return false;
  if (p.startsWith('/api/ai/')) return false;

  if (p === '/api/files/receive') {
    const rawHeader = headers && typeof headers === 'object' ? (headers['x-project-id'] || headers['X-Project-Id'] || '') : '';
    let projectId = String(rawHeader || '').trim();
    try {
      projectId = decodeURIComponent(projectId);
    } catch {}
    return Boolean(projectId && projectId !== '__inbox__');
  }

  if (p === '/api/files/raw') {
    const projectId = searchParams && typeof searchParams.get === 'function'
      ? (searchParams.get('projectId') || '')
      : '';
    return Boolean(projectId && projectId !== '__inbox__');
  }

  if (p === '/api/control/exec' || p === '/api/control/processes') return true;
  if (
    p.startsWith('/api/machine/') ||
    p.startsWith('/api/vms/') ||
    p.startsWith('/api/remote/') ||
    p.startsWith('/api/fs/') ||
    p.startsWith('/api/terminal/') ||
    p.startsWith('/api/integrations/peer-')
  ) {
    return true;
  }
  if (p === '/api/bridge/clipboard' || p === '/api/task' || p === '/api/watchdog/heal') return true;
  if (p.startsWith('/api/swarm/') && p !== '/api/swarm/membership' && !p.startsWith('/api/swarm/join-')) {
    return true;
  }
  if (p.startsWith('/api/peer-ai/projects/') || p === '/api/peer-ai/model-lab/delete-model') {
    return true;
  }

  return false;
}

export function normalizeOrigin(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin.toLowerCase();
  } catch {
    return '';
  }
}

export function isTrustedPortalOriginValue(originHeader, allowedUrls = []) {
  const rawOrigin = String(originHeader || '').trim();
  if (!rawOrigin) return true;

  let parsed;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') {
    return true;
  }

  const normalizedOrigin = parsed.origin.toLowerCase();
  const allowedSet = new Set();
  for (const item of allowedUrls || []) {
    const norm = normalizeOrigin(item);
    if (norm) allowedSet.add(norm);
  }
  return allowedSet.has(normalizedOrigin);
}

/**
 * Return true for local loopback control/settings/sensitive routes that must only accept
 * cross-origin browser requests from verified TunLink portal origins.
 */
export function isLocalOriginRestrictedPath(pathname) {
  const p = String(pathname || '').replace(/^\/\d+(?=\/api\/)/, '');
  if (!p) return false;
  if (p === '/api/control-acl' || p.startsWith('/api/control-acl/') || p === '/api/pair/regenerate') {
    return true;
  }
  if (p === '/api/control/telemetry' || p === '/api/control/exec' || p === '/api/control/processes') {
    return true;
  }
  if (
    p.startsWith('/api/machine/') ||
    p.startsWith('/api/vms/') ||
    p.startsWith('/api/remote/') ||
    p.startsWith('/api/fs/') ||
    p.startsWith('/api/terminal/')
  ) {
    return true;
  }
  if (p === '/api/node/settings-snapshot' || p === '/api/config') {
    return true;
  }
  if (p.startsWith('/api/update/') || p === '/api/autopush/now') {
    return true;
  }
  if (p === '/api/projects' || p.startsWith('/api/projects/')) {
    return true;
  }
  if (p.startsWith('/api/storage/') || p.startsWith('/api/watchdog/') || p.startsWith('/api/integrations/')) {
    return true;
  }
  if (p === '/api/task' || p === '/api/bridge/clipboard') {
    return true;
  }
  if (p.startsWith('/api/swarm/') && p !== '/api/swarm/membership' && !p.startsWith('/api/swarm/join-')) {
    return true;
  }
  if (p.startsWith('/api/peer-ai/')) {
    return true;
  }
  return false;
}
