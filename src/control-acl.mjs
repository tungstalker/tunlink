import crypto from 'node:crypto';
import { normalizeKnownPeerRecord } from './topology-sync.mjs';

export const TEMPORARY_CONTROL_GRANT_TTL_MS = 30 * 60 * 1000;

function isControlGrantExpired(entry, nowMs = Date.now()) {
  if (!entry?.expiresAt) return false;
  const expMs = Date.parse(entry.expiresAt);
  return Number.isFinite(expMs) && nowMs > expMs;
}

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

function isBlockedNode(config, nodeId) {
  return Boolean(nodeId && (config?.blockedPeers || []).some((b) => b?.nodeId === nodeId));
}

const FORBIDDEN_KEYS = new Set(Object.getOwnPropertyNames(Object.prototype).concat(['__proto__', 'constructor', 'prototype']));

function getOwnEntry(obj, key) {
  if (!obj || typeof obj !== 'object' || typeof key !== 'string' || !key || FORBIDDEN_KEYS.has(key)) {
    return null;
  }
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : null;
}

function isValidPeerNodeId(nodeId) {
  const id = String(nodeId || '').trim();
  return Boolean(id && id.length <= 128 && !FORBIDDEN_KEYS.has(id) && !/[\s\x00-\x1f]/.test(id));
}

function isTrustedHubForSwarm(config, hubNodeId, swarmId = '') {
  if (!hubNodeId || !getOwnEntry(config?.trustedPeers, hubNodeId) || isBlockedNode(config, hubNodeId)) {
    return false;
  }
  const hasSwarms = Boolean(config?.swarms && typeof config.swarms === 'object' && Object.keys(config.swarms).length > 0);
  if (swarmId && hasSwarms) {
    const sw = getOwnEntry(config.swarms, swarmId);
    return Boolean(sw && sw.role === 'member' && sw.hubNodeId === hubNodeId);
  }
  return true;
}

function findKnownSwarmSibling(config, nodeId) {
  if (!isValidPeerNodeId(nodeId)) return null;
  for (const sw of Object.values(config?.swarms || {})) {
    if (!sw || sw.role !== 'member') continue;
    if (!isTrustedHubForSwarm(config, sw.hubNodeId, sw.swarmId)) continue;
    const kp = getOwnEntry(sw.knownPeers, nodeId);
    if (kp) {
      return {
        swarmId: sw.swarmId,
        hubNodeId: sw.hubNodeId,
        knownPeer: kp
      };
    }
  }
  for (const [hubId, peer] of Object.entries(config?.trustedPeers || {})) {
    if (!hubId || isBlockedNode(config, hubId) || !peer) continue;
    const kp = getOwnEntry(peer.knownPeers, nodeId);
    if (kp) {
      return {
        swarmId: '',
        hubNodeId: hubId,
        knownPeer: kp
      };
    }
  }
  return null;
}

function resolveSwarmSiblingContext(config, { nodeId, viaHubNodeId = '', swarmId = '', allowSwarmSibling = false } = {}) {
  const cleanId = String(nodeId || '').trim();
  const cleanHubId = String(viaHubNodeId || '').trim();
  const cleanSwarmId = String(swarmId || '').trim();
  if (!isValidPeerNodeId(cleanId) || cleanId === config?.nodeId || isBlockedNode(config, cleanId)) {
    return null;
  }

  const known = findKnownSwarmSibling(config, cleanId);
  if (known) return known;

  if (cleanSwarmId) {
    const sw = getOwnEntry(config?.swarms, cleanSwarmId);
    if (sw?.role === 'member' && isTrustedHubForSwarm(config, sw.hubNodeId, cleanSwarmId)) {
      return {
        swarmId: cleanSwarmId,
        hubNodeId: sw.hubNodeId,
        knownPeer: getOwnEntry(sw.knownPeers, cleanId) || null
      };
    }
  }

  const hubPeer = getOwnEntry(config?.trustedPeers, cleanHubId);
  if (cleanHubId && hubPeer && !isBlockedNode(config, cleanHubId)) {
    const sw = Object.values(config?.swarms || {}).find(
      (s) => s && s.role === 'member' && s.hubNodeId === cleanHubId
    );
    return {
      swarmId: sw?.swarmId || '',
      hubNodeId: cleanHubId,
      knownPeer: getOwnEntry(sw?.knownPeers, cleanId) || getOwnEntry(hubPeer?.knownPeers, cleanId) || null
    };
  }

  if (allowSwarmSibling === true) {
    const swarms = Object.values(config?.swarms || {});
    const activeSwarm = config?.activeSwarmId ? getOwnEntry(config?.swarms, config.activeSwarmId) : null;
    const candidateSwarm =
      activeSwarm?.role === 'member' && isTrustedHubForSwarm(config, activeSwarm.hubNodeId, activeSwarm.swarmId)
        ? activeSwarm
        : swarms.find((s) => s && s.role === 'member' && isTrustedHubForSwarm(config, s.hubNodeId, s.swarmId));
    if (candidateSwarm) {
      return {
        swarmId: candidateSwarm.swarmId,
        hubNodeId: candidateSwarm.hubNodeId,
        knownPeer: getOwnEntry(candidateSwarm.knownPeers, cleanId) || null
      };
    }
    const legacyHubId = Object.keys(config?.trustedPeers || {}).find((id) => !isBlockedNode(config, id));
    if (legacyHubId) {
      return {
        swarmId: '',
        hubNodeId: legacyHubId,
        knownPeer: getOwnEntry(getOwnEntry(config?.trustedPeers, legacyHubId)?.knownPeers, cleanId) || null
      };
    }
  }

  return null;
}

function isValidSwarmSiblingEntry(config, nodeId, entry) {
  if (!isValidPeerNodeId(nodeId) || nodeId === config?.nodeId || isBlockedNode(config, nodeId)) {
    return false;
  }
  if (findKnownSwarmSibling(config, nodeId)) {
    return true;
  }
  if (entry?.viaSwarm === true) {
    if (entry.viaHubNodeId) {
      return isTrustedHubForSwarm(config, entry.viaHubNodeId, entry.swarmId || '');
    }
    return Object.keys(config?.trustedPeers || {}).some((id) => !isBlockedNode(config, id));
  }
  return false;
}

export function canGrantPeerControl(config, { nodeId, viaHubNodeId = '', swarmId = '', allowSwarmSibling = false } = {}) {
  const cleanId = String(nodeId || '').trim();
  if (!isValidPeerNodeId(cleanId) || cleanId === config?.nodeId || isBlockedNode(config, cleanId)) {
    return false;
  }
  if (getOwnEntry(config?.trustedPeers, cleanId)) {
    return true;
  }
  return Boolean(resolveSwarmSiblingContext(config, { nodeId: cleanId, viaHubNodeId, swarmId, allowSwarmSibling }));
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
      if (!nodeId || FORBIDDEN_KEYS.has(nodeId)) continue;
      if (!getOwnEntry(config.controlAllowedPeers, nodeId)) {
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
    const entry = config.controlAllowedPeers[nodeId];
    if (
      blockedSet.has(nodeId) ||
      nodeId === config.nodeId ||
      isControlGrantExpired(entry) ||
      (!getOwnEntry(config.trustedPeers, nodeId) && !isValidSwarmSiblingEntry(config, nodeId, entry))
    ) {
      delete config.controlAllowedPeers[nodeId];
      changed = true;
    }
  }

  return changed;
}

export function isPeerControlAllowed(config, peerNodeId) {
  const entry = getOwnEntry(config?.controlAllowedPeers, peerNodeId);
  return Boolean(
    peerNodeId &&
    !FORBIDDEN_KEYS.has(peerNodeId) &&
    !isBlockedNode(config, peerNodeId) &&
    entry &&
    !isControlGrantExpired(entry) &&
    (getOwnEntry(config?.trustedPeers, peerNodeId) || isValidSwarmSiblingEntry(config, peerNodeId, entry))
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

export const VM_AUTH_SCOPES = ['vm:view', 'vm:control', 'vm:admin'];

export const FULL_CONTROL_SCOPE_BUNDLE = 'full_control';
export const FULL_CONTROL_SCOPES = Object.freeze([
  'remote_terminal_sudo',
  'storage_full_access',
  'remote_desktop_power'
]);

const SCOPE_IMPLICATIONS = {
  'control.all': ['control.all', FULL_CONTROL_SCOPE_BUNDLE, ...FULL_CONTROL_SCOPES, ...VM_AUTH_SCOPES],
  [FULL_CONTROL_SCOPE_BUNDLE]: ['control.all', FULL_CONTROL_SCOPE_BUNDLE, ...FULL_CONTROL_SCOPES, ...VM_AUTH_SCOPES],
  remote_terminal_sudo: ['remote_terminal_sudo'],
  storage_full_access: ['storage_full_access'],
  remote_desktop_power: ['remote_desktop_power'],
  'vm:admin': ['vm:admin', 'vm:control', 'vm:view'],
  'vm:control': ['vm:control', 'vm:view'],
  'vm:view': ['vm:view']
};

export function buildOsPermissionError(missing = [], extra = {}) {
  const list = [...new Set((Array.isArray(missing) ? missing : [missing]).map((s) => String(s || '').trim()).filter(Boolean))];
  return {
    ok: false,
    code: 'OS_PERMISSION_MISSING',
    os_permission_missing: list,
    error: extra.error || `Máy macOS đích chưa bật quyền cấp hệ điều hành: ${list.join(', ')}.`,
    ...extra
  };
}

function normalizeScopesList(scopes) {
  if (!Array.isArray(scopes)) return [];
  return [...new Set(scopes.map((s) => String(s || '').trim()).filter(Boolean))];
}

function mergeScopes(existing, incoming) {
  const cur = normalizeScopesList(existing);
  const add = normalizeScopesList(incoming);
  if (add.length === 0) return cur;
  if (
    cur.includes('control.all') ||
    add.includes('control.all') ||
    cur.includes(FULL_CONTROL_SCOPE_BUNDLE) ||
    add.includes(FULL_CONTROL_SCOPE_BUNDLE)
  ) {
    return [FULL_CONTROL_SCOPE_BUNDLE, ...FULL_CONTROL_SCOPES, 'control.all'];
  }
  return [...new Set([...cur, ...add])];
}

export function isPeerScopeAllowed(config, peerNodeId, requiredScope = 'vm:view') {
  if (!isPeerControlAllowed(config, peerNodeId)) return false;
  const entry = getOwnEntry(config?.controlAllowedPeers, peerNodeId);
  const scopes = normalizeScopesList(entry?.scopes);
  // Legacy / full grants without explicit scopes retain full access.
  if (scopes.length === 0 || scopes.includes('control.all')) return true;
  const need = String(requiredScope || '').trim();
  if (!need) return true;
  for (const granted of scopes) {
    if (granted === need) return true;
    const implied = SCOPE_IMPLICATIONS[granted];
    if (Array.isArray(implied) && implied.includes(need)) return true;
  }
  return false;
}

export function getPeerGrantedScopes(config, peerNodeId) {
  const allowed = isPeerControlAllowed(config, peerNodeId);
  if (!allowed) {
    return { allowed: false, scopes: [], fullAdmin: false, temporary: false, expiresAt: '' };
  }
  const entry = getOwnEntry(config?.controlAllowedPeers, peerNodeId);
  const rawScopes = normalizeScopesList(entry?.scopes);
  const scopes = rawScopes.length === 0 ? ['control.all', ...VM_AUTH_SCOPES] : rawScopes;
  return {
    allowed: true,
    scopes,
    fullAdmin: entry?.fullAdmin !== false,
    temporary: Boolean(entry?.temporary),
    expiresAt: String(entry?.expiresAt || '')
  };
}

export function grantPeerControl(config, { nodeId, nodeName = '', platform = '', grantedBy = 'owner', viaHubNodeId = '', swarmId = '', allowSwarmSibling = false, remember = true, fullAdmin = true, scopes = null, ttlMs = TEMPORARY_CONTROL_GRANT_TTL_MS } = {}) {
  const cleanId = String(nodeId || '').trim();
  if (!isValidPeerNodeId(cleanId)) {
    return { ok: false, error: 'Máy không tồn tại trong danh sách đã liên kết.' };
  }
  if (cleanId === config?.nodeId) {
    return { ok: false, error: 'Không thể tự cấp quyền điều khiển cho chính máy này.' };
  }
  if (isBlockedNode(config, cleanId)) {
    return { ok: false, error: 'Máy này đang nằm trong danh sách bị chặn.' };
  }
  if (!config.controlAllowedPeers || typeof config.controlAllowedPeers !== 'object' || Array.isArray(config.controlAllowedPeers)) {
    config.controlAllowedPeers = {};
  }

  const prevEntry = getOwnEntry(config.controlAllowedPeers, cleanId);
  const incomingScopes = Array.isArray(scopes)
    ? normalizeScopesList(scopes)
    : (typeof scopes === 'string' && scopes.trim() ? [scopes.trim()] : []);
  const resolvedScopes = incomingScopes.length > 0
    ? mergeScopes(prevEntry?.scopes, incomingScopes)
    : (Array.isArray(prevEntry?.scopes) && prevEntry.scopes.length > 0 ? prevEntry.scopes : undefined);
  const scopeField = resolvedScopes && resolvedScopes.length > 0 ? { scopes: resolvedScopes } : {};

  if (config?.trustedPeers?.[cleanId]) {
    const entry = {
      nodeId: cleanId,
      nodeName: String(nodeName || config.trustedPeers[cleanId]?.nodeName || cleanId).trim(),
      grantedAt: new Date().toISOString(),
      grantedBy: String(grantedBy || 'owner'),
      fullAdmin: Boolean(fullAdmin),
      ...scopeField,
      ...(remember === false ? { temporary: true, expiresAt: new Date(Date.now() + ttlMs).toISOString() } : {})
    };
    config.controlAllowedPeers[cleanId] = entry;
    return { ok: true, entry };
  }

  const siblingCtx = resolveSwarmSiblingContext(config, {
    nodeId: cleanId,
    viaHubNodeId,
    swarmId,
    allowSwarmSibling
  });
  if (!siblingCtx) {
    return { ok: false, error: 'Máy không tồn tại trong danh sách đã liên kết.' };
  }

  const resolvedName = String(nodeName || siblingCtx.knownPeer?.nodeName || cleanId).trim();
  const resolvedPlatform = String(platform || siblingCtx.knownPeer?.platform || 'unknown').trim() || 'unknown';
  const entry = {
    nodeId: cleanId,
    nodeName: resolvedName,
    platform: resolvedPlatform,
    grantedAt: new Date().toISOString(),
    grantedBy: String(grantedBy || 'owner'),
    fullAdmin: Boolean(fullAdmin),
    ...scopeField,
    viaSwarm: true,
    viaHubNodeId: siblingCtx.hubNodeId || '',
    swarmId: siblingCtx.swarmId || '',
    ...(remember === false ? { temporary: true, expiresAt: new Date(Date.now() + ttlMs).toISOString() } : {})
  };
  config.controlAllowedPeers[cleanId] = entry;

  if (siblingCtx.swarmId && config?.swarms?.[siblingCtx.swarmId]) {
    const sw = config.swarms[siblingCtx.swarmId];
    if (!sw.knownPeers || typeof sw.knownPeers !== 'object' || Array.isArray(sw.knownPeers)) {
      sw.knownPeers = {};
    }
    sw.knownPeers[cleanId] = {
      ...(sw.knownPeers[cleanId] || {}),
      nodeId: cleanId,
      nodeName: resolvedName,
      platform: resolvedPlatform,
      updatedAt: Date.now()
    };
  } else if (siblingCtx.hubNodeId && config?.trustedPeers?.[siblingCtx.hubNodeId]) {
    const hubPeer = config.trustedPeers[siblingCtx.hubNodeId];
    if (!hubPeer.knownPeers || typeof hubPeer.knownPeers !== 'object' || Array.isArray(hubPeer.knownPeers)) {
      hubPeer.knownPeers = {};
    }
    hubPeer.knownPeers[cleanId] = {
      ...(hubPeer.knownPeers[cleanId] || {}),
      nodeId: cleanId,
      nodeName: resolvedName,
      platform: resolvedPlatform,
      updatedAt: Date.now()
    };
  }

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

export function setPeerFullAdmin(config, nodeId, enabled) {
  const cleanId = String(nodeId || '').trim();
  const entry = getOwnEntry(config?.controlAllowedPeers, cleanId);
  if (!entry || !isPeerControlAllowed(config, cleanId)) {
    return { ok: false, error: 'Máy này chưa được cấp quyền điều khiển.' };
  }
  entry.fullAdmin = Boolean(enabled);
  entry.fullAdminUpdatedAt = new Date().toISOString();
  return { ok: true, entry };
}

export function isPeerFullAdminAllowed(config, peerNodeId) {
  if (!isPeerControlAllowed(config, peerNodeId)) return false;
  const entry = getOwnEntry(config?.controlAllowedPeers, peerNodeId);
  return Boolean(entry && entry.fullAdmin !== false);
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

export function verifyControlPinAndGrant(config, { peerNodeId, peerNodeName = '', pin, viaHubNodeId = '', swarmId = '', allowSwarmSibling = false, scopes = null, remember = true, ttlMs = TEMPORARY_CONTROL_GRANT_TTL_MS } = {}) {
  const expected = config?.controlPin || config?.pairPassword || '';
  if (!verifyControlPin(pin, expected)) {
    return { ok: false, error: 'Mã PIN điều khiển không đúng!' };
  }
  const granted = grantPeerControl(config, {
    nodeId: peerNodeId,
    nodeName: peerNodeName,
    grantedBy: 'pin',
    viaHubNodeId,
    swarmId,
    allowSwarmSibling,
    scopes,
    remember,
    ttlMs
  });
  if (!granted.ok) return granted;
  return { ok: true, granted: true, entry: granted.entry };
}

export function syncSwarmKnownPeers(config, hubPeerId, { swarmMembers = null, nodeSlots = null, nodeSlotsAuthority = false } = {}) {
  const cleanHubId = String(hubPeerId || '').trim();
  const hubPeer = cleanHubId ? config?.trustedPeers?.[cleanHubId] : null;
  if (!config || !cleanHubId || !hubPeer || isBlockedNode(config, cleanHubId)) {
    return false;
  }

  const blockedSet = new Set((config.blockedPeers || []).map((b) => b?.nodeId).filter(Boolean));
  const memberSwarms = Object.values(config.swarms || {}).filter(
    (sw) => sw && sw.role === 'member' && sw.hubNodeId === cleanHubId
  );
  let changed = false;

  if (Array.isArray(swarmMembers)) {
    const nextKnown = {};
    for (const m of swarmMembers) {
      const nid = String(m?.nodeId || '').trim();
      if (!isValidPeerNodeId(nid) || nid === config.nodeId || nid === cleanHubId || blockedSet.has(nid)) continue;
      if (String(m?.deviceType || '').toLowerCase() === 'browser') continue;
      nextKnown[nid] = normalizeKnownPeerRecord(m, nid);
    }

    if (memberSwarms.length > 0) {
      for (const sw of memberSwarms) {
        if (JSON.stringify(sw.knownPeers || {}) !== JSON.stringify(nextKnown)) {
          sw.knownPeers = nextKnown;
          changed = true;
        }
      }
    } else if (Object.keys(nextKnown).length > 0 || (hubPeer.knownPeers && typeof hubPeer.knownPeers === 'object')) {
      if (JSON.stringify(hubPeer.knownPeers || {}) !== JSON.stringify(nextKnown)) {
        hubPeer.knownPeers = nextKnown;
        changed = true;
      }
    }
    return changed;
  }

  if (nodeSlots && typeof nodeSlots === 'object') {
    const fillMissingFromSlots = (targetObj) => {
      const prev = (targetObj && typeof targetObj === 'object' && !Array.isArray(targetObj))
        ? { ...targetObj }
        : {};
      let mapChanged = false;
      for (const rawId of Object.values(nodeSlots)) {
        const nid = String(rawId || '').trim();
        if (
          !isValidPeerNodeId(nid) ||
          nid === config.nodeId ||
          nid === cleanHubId ||
          config.trustedPeers?.[nid] ||
          blockedSet.has(nid)
        ) {
          continue;
        }
        if (!prev[nid]) {
          prev[nid] = {
            nodeId: nid,
            nodeName: nid,
            platform: 'unknown',
            online: false
          };
          mapChanged = true;
        }
      }
      return { next: prev, mapChanged };
    };

    if (memberSwarms.length > 0) {
      for (const sw of memberSwarms) {
        const { next, mapChanged } = fillMissingFromSlots(sw.knownPeers);
        if (mapChanged) {
          sw.knownPeers = next;
          changed = true;
        }
      }
    } else if (nodeSlotsAuthority) {
      const { next, mapChanged } = fillMissingFromSlots(hubPeer.knownPeers);
      if (mapChanged) {
        hubPeer.knownPeers = next;
        changed = true;
      }
    }
  }

  return changed;
}

export function listControlPermissions(config, linkedNodes = []) {
  const liveById = new Map();
  for (const n of linkedNodes || []) {
    if (!n || !n.nodeId || n.isSelf) continue;
    liveById.set(n.nodeId, n);
  }

  const seen = new Set();
  const rows = [];

  for (const [nodeId, peer] of Object.entries(config?.trustedPeers || {})) {
    seen.add(nodeId);
    const live = liveById.get(nodeId);
    const allowed = isPeerControlAllowed(config, nodeId);
    const acl = allowed ? config?.controlAllowedPeers?.[nodeId] : null;
    rows.push({
      nodeId,
      nodeName: live?.nodeName || peer?.nodeName || nodeId,
      platform: live?.platform || peer?.platform || 'unknown',
      online: Boolean(live?.online),
      allowed,
      grantedAt: acl?.grantedAt || null,
      grantedBy: acl?.grantedBy || null
    });
  }

  const siblingCandidates = new Map();
  for (const sw of Object.values(config?.swarms || {})) {
    if (!sw || sw.role !== 'member' || !isTrustedHubForSwarm(config, sw.hubNodeId, sw.swarmId)) continue;
    for (const [sid, kp] of Object.entries(sw.knownPeers || {})) {
      if (!sid || sid === config?.nodeId || seen.has(sid) || isBlockedNode(config, sid)) continue;
      if (!siblingCandidates.has(sid)) {
        siblingCandidates.set(sid, {
          nodeId: sid,
          nodeName: kp?.nodeName || sid,
          platform: kp?.platform || 'unknown',
          online: Boolean(kp?.online),
          viaHubNodeId: sw.hubNodeId || '',
          swarmId: sw.swarmId || ''
        });
      }
    }
  }

  for (const [hubId, peer] of Object.entries(config?.trustedPeers || {})) {
    if (!hubId || isBlockedNode(config, hubId) || !peer?.knownPeers || typeof peer.knownPeers !== 'object') continue;
    for (const [sid, kp] of Object.entries(peer.knownPeers)) {
      if (!sid || sid === config?.nodeId || seen.has(sid) || isBlockedNode(config, sid)) continue;
      if (!siblingCandidates.has(sid)) {
        siblingCandidates.set(sid, {
          nodeId: sid,
          nodeName: kp?.nodeName || sid,
          platform: kp?.platform || 'unknown',
          online: Boolean(kp?.online),
          viaHubNodeId: hubId,
          swarmId: ''
        });
      }
    }
  }

  for (const [sid, acl] of Object.entries(config?.controlAllowedPeers || {})) {
    if (!sid || sid === config?.nodeId || seen.has(sid) || isBlockedNode(config, sid)) continue;
    if (!isValidSwarmSiblingEntry(config, sid, acl)) continue;
    const prev = siblingCandidates.get(sid);
    siblingCandidates.set(sid, {
      nodeId: sid,
      nodeName: prev?.nodeName || acl?.nodeName || sid,
      platform: prev?.platform || acl?.platform || 'unknown',
      online: Boolean(prev?.online),
      viaHubNodeId: acl?.viaHubNodeId || prev?.viaHubNodeId || '',
      swarmId: acl?.swarmId || prev?.swarmId || ''
    });
  }

  for (const [sid, sib] of siblingCandidates.entries()) {
    seen.add(sid);
    const live = liveById.get(sid);
    const allowed = isPeerControlAllowed(config, sid);
    const acl = allowed ? config?.controlAllowedPeers?.[sid] : null;
    rows.push({
      nodeId: sid,
      nodeName: live?.nodeName || acl?.nodeName || sib.nodeName || sid,
      platform: live?.platform || acl?.platform || sib.platform || 'unknown',
      online: live ? Boolean(live.online) : Boolean(sib.online),
      allowed,
      fullAdmin: allowed ? acl?.fullAdmin !== false : false,
      viaSwarm: true,
      viaHubNodeId: acl?.viaHubNodeId || sib.viaHubNodeId || '',
      swarmId: acl?.swarmId || sib.swarmId || '',
      grantedAt: acl?.grantedAt || null,
      grantedBy: acl?.grantedBy || null
    });
  }

  return rows;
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
  '/api/update/host-bundle',
  '/api/remote-vault/sync',
  '/api/image-engine/generate'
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

  if (p === '/api/control/exec' || p === '/api/control/processes' || p === '/api/node/exec-admin') return true;
  if (p.startsWith('/api/nodes/')) return true;
  if (p.startsWith('/api/vm/auth/')) return false;
  if (
    p.startsWith('/api/machine/') ||
    p.startsWith('/api/vms/') ||
    p.startsWith('/api/vm/') ||
    p.startsWith('/api/remote/') ||
    p.startsWith('/api/fs/') ||
    p.startsWith('/api/terminal/') ||
    p.startsWith('/api/integrations/peer-') ||
    p === '/api/macos/autofix' ||
    p === '/api/macos/storage-target' ||
    p.startsWith('/api/macos/vnc-tunnel/')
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
    p.startsWith('/api/terminal/') ||
    p.startsWith('/api/macos/')
  ) {
    return true;
  }
  if (p === '/api/node/settings-snapshot' || p === '/api/node/reprovision-remote' || p === '/api/config') {
    return true;
  }
  if (p.startsWith('/api/nodes/') || p.startsWith('/api/remote-vault/')) {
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
  if (p === '/api/chat/attachments/from-clipboard' || p === '/api/chat/attachments/from-local-path') {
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
