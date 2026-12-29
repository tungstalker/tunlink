import http from 'node:http';
import https from 'node:https';
import { getActiveSwarmId, getSwarmMemberIds } from './swarm-membership.mjs';
export { ZeroLeakSlotManager, DynamicSlotQueue, createSlotManager } from './slot-manager.mjs';

const ALLOWED_GATEWAY_PREFIXES = [
  '/api/health',
  '/api/pair/request',
  '/api/pair/complete',
  '/api/pair/claim',
  '/api/pair/claim-error',
  '/api/pair/finalize',
  '/api/pair/reject-notify',
  '/api/pair/unpair',
  '/api/node/profile',
  '/api/files/receive',
  '/api/files/list',
  '/api/files/raw',
  '/api/task',
  '/api/wol/relay',
  '/api/control/',
  '/api/machine/',
  '/api/gpu/',
  '/api/freellmapi/',
  '/api/vms/',
  '/api/remote/',
  '/api/fs/',
  '/api/macos/',
  '/api/terminal/',
  '/api/bridge/',
  '/api/integrations/peer-',
  '/api/peer-ai/',
  '/api/control-acl/',
  '/api/swarm/membership',
  '/api/swarm/join-request',
  '/api/swarm/join-claim',
  '/api/swarm/join-finalize',
  '/api/swarm/join-reject-notify',
  '/api/swarm/',
  '/api/ai/',
  '/api/mobile/version',
  '/api/mobile/apk'
];

// Authenticated Hub Web Portal -> Peer settings & management endpoints (NEVER auth/password/localhost-reset!)
const ALLOWED_PORTAL_SLOT_EXACT = new Set([
  '/api/node/settings-snapshot',
  '/api/config',
  '/api/control-acl',
  '/api/control-acl/grant',
  '/api/control-acl/revoke',
  '/api/update/check',
  '/api/update/versions',
  '/api/update/rollback',
  '/api/pair/regenerate',
  '/api/autopush/now',
  '/api/projects',
  '/api/remote/config',
  '/api/remote/quick-tunnel',
  '/api/remote/test',
  '/api/storage/stats',
  '/api/storage/cleanup',
  '/api/storage/retention',
  '/api/storage/media-config',
  '/api/storage/media-cleanup',
  '/api/watchdog/status',
  '/api/watchdog/settings',
  '/api/watchdog/scan',
  '/api/watchdog/apps',
  '/api/integrations/rdp-creds',
  '/api/integrations/rustdesk',
  '/api/integrations/crossdesk',
  '/api/integrations/tailscale',
  '/api/mobile/version',
  '/api/mobile/apk',
  '/api/mcp',
  '/api/help/requests',
  '/api/help-requests',
  '/api/v1/system/power',
  '/api/macos/readiness',
  '/api/macos/volumes',
  '/api/macos/autofix',
  '/api/macos/storage-target'
]);

const ALLOWED_PORTAL_SLOT_PREFIXES = [
  '/api/projects/',
  '/api/ecosystem/',
  '/api/mesh/machine/',
  '/api/mesh/gpu/',
  '/api/gpu/',
  '/api/mesh/freellmapi/',
  '/api/freellmapi/',
  '/api/ext-api/',
  '/api/cloud/nas/',
  '/api/tools/',
  '/api/learning/',
  '/api/bandit/',
  '/api/memory/',
  '/api/skills/',
  '/api/dataset/',
  '/api/lora/',
  '/api/evolve/',
  '/api/browser-agent/',
  '/api/desktop-agent/',
  '/api/cli-autopilot/',
  '/api/mcp/',
  '/api/studio/',
  '/api/help/requests/',
  '/api/help-requests/',
  '/api/v1/ledger/',
  '/api/swarm/escalate/',
  '/api/economy/',
  '/api/marketplace/',
  '/api/settlement/'
];

export function isAllowedGatewayApiPath(apiPath) {
  const clean = String(apiPath || '');
  if (clean === '/api/swarm/memberships' || clean.startsWith('/api/swarm/memberships/')) {
    return false;
  }
  return ALLOWED_GATEWAY_PREFIXES.some((p) => clean === p || clean.startsWith(p));
}

export function isAllowedPortalSlotApiPath(apiPath) {
  const clean = String(apiPath || '');
  if (ALLOWED_PORTAL_SLOT_EXACT.has(clean)) return true;
  return ALLOWED_PORTAL_SLOT_PREFIXES.some((p) => clean.startsWith(p));
}

function hasMultiSwarmConfig(config) {
  return Boolean(
    config?.swarms &&
    typeof config.swarms === 'object' &&
    !Array.isArray(config.swarms) &&
    Object.keys(config.swarms).length > 0
  );
}

function getValidSlotNodeIds(config, swarmId = '') {
  if (hasMultiSwarmConfig(config)) {
    const targetSwarmId = String(swarmId || '').trim() || getActiveSwarmId(config);
    return getSwarmMemberIds(config, targetSwarmId);
  }
  return new Set([config.nodeId, ...Object.keys(config.trustedPeers || {})].filter(Boolean));
}

function mirrorSlotsToActiveSwarm(config) {
  if (!hasMultiSwarmConfig(config)) return;
  const activeId = getActiveSwarmId(config);
  const sw = config.swarms?.[activeId];
  if (!sw) return;
  sw.nodeSlots = { ...(config.nodeSlots || {}) };
  sw.nodeSlotsUpdatedAt = Number(config.nodeSlotsUpdatedAt) || 0;
}

export function syncNodeSlots(config, saveConfig) {
  if (!config.nodeSlots || typeof config.nodeSlots !== 'object' || Array.isArray(config.nodeSlots)) {
    config.nodeSlots = {};
  }
  const validNodeIds = getValidSlotNodeIds(config);
  let changed = false;

  // Remove stale or invalid slots
  const seenNodes = new Set();
  for (const [k, nodeId] of Object.entries(config.nodeSlots)) {
    const num = Number(k);
    if (!Number.isInteger(num) || num < 1 || num > 99 || !validNodeIds.has(nodeId) || seenNodes.has(nodeId)) {
      delete config.nodeSlots[k];
      changed = true;
    } else {
      seenNodes.add(nodeId);
    }
  }

  // Slots are addressed as /<n>/... and the public API accepts 1..99 only.
  // Stop at 99 so a large swarm never produces a slot that peers silently reject.
  const nextFreeSlot = () => {
    let n = 1;
    while (n <= 99 && config.nodeSlots[String(n)]) n++;
    return n <= 99 ? String(n) : null;
  };

  // Ensure self Hub node has a slot (prefers /1!)
  if (validNodeIds.has(config.nodeId) && !seenNodes.has(config.nodeId)) {
    const slot = !config.nodeSlots['1'] ? '1' : nextFreeSlot();
    if (slot) {
      config.nodeSlots[slot] = config.nodeId;
      seenNodes.add(config.nodeId);
      changed = true;
    }
  }

  // Ensure every trusted peer in the active swarm has a deterministic slot (/2, /3, ...)
  const peersSorted = Object.values(config.trustedPeers || {})
    .filter((p) => p && validNodeIds.has(p.nodeId))
    .sort((a, b) => {
      const ta = a.pairedAt ? Date.parse(a.pairedAt) : 0;
      const tb = b.pairedAt ? Date.parse(b.pairedAt) : 0;
      return ta - tb || String(a.nodeId).localeCompare(String(b.nodeId));
    });

  for (const peer of peersSorted) {
    if (!seenNodes.has(peer.nodeId)) {
      const slot = nextFreeSlot();
      if (!slot) break; // Swarm is full (99 slots); leave remaining peers unnumbered rather than emit invalid slots.
      config.nodeSlots[slot] = peer.nodeId;
      seenNodes.add(peer.nodeId);
      changed = true;
    }
  }

  mirrorSlotsToActiveSwarm(config);

  if (changed && typeof saveConfig === 'function') {
    saveConfig(config);
  }

  const nodeToSlot = {};
  for (const [slotStr, nodeId] of Object.entries(config.nodeSlots)) {
    nodeToSlot[nodeId] = Number(slotStr);
  }
  return { slotToNode: { ...config.nodeSlots }, nodeToSlot };
}

export function assignNodeSlot(config, saveConfig, { slot, nodeId }) {
  const num = Number(slot);
  if (!Number.isInteger(num) || num < 1 || num > 99) {
    throw new Error('Số thứ tự máy phải là số nguyên từ 1 đến 99.');
  }
  const validNodeIds = getValidSlotNodeIds(config);
  if (!validNodeIds.has(nodeId)) {
    throw new Error('Máy không tồn tại trong Swarm đang hoạt động.');
  }

  syncNodeSlots(config, null);
  const slotKey = String(num);
  const oldSlotKey = Object.keys(config.nodeSlots).find((k) => config.nodeSlots[k] === nodeId);
  const displacedNodeId = config.nodeSlots[slotKey];

  config.nodeSlots[slotKey] = nodeId;
  if (oldSlotKey && oldSlotKey !== slotKey) {
    if (displacedNodeId && displacedNodeId !== nodeId) {
      config.nodeSlots[oldSlotKey] = displacedNodeId;
    } else {
      delete config.nodeSlots[oldSlotKey];
    }
  }
  mirrorSlotsToActiveSwarm(config);
  if (typeof saveConfig === 'function') saveConfig(config);
  return syncNodeSlots(config, saveConfig);
}

export function parseSlotRoute(pathname) {
  const m = /^\/(\d+)(\/.*)?$/.exec(pathname || '');
  if (!m) return null;
  const slot = Number(m[1]);
  if (!Number.isInteger(slot) || slot < 1 || slot > 99) return null;
  const restPath = m[2] || '/';
  return { slot, slotStr: String(slot), restPath };
}

export function adoptCanonicalNodeSlots(config, incomingSlots, incomingUpdatedAt = 0, saveConfig = null) {
  if (!incomingSlots || typeof incomingSlots !== 'object' || Array.isArray(incomingSlots)) {
    return { changed: false, ...syncNodeSlots(config, null) };
  }
  const validNodeIds = getValidSlotNodeIds(config);
  const nextSlots = {};
  const seenNodes = new Set();

  for (const [slotStr, nodeId] of Object.entries(incomingSlots)) {
    const num = Number(slotStr);
    if (!Number.isInteger(num) || num < 1 || num > 99) continue;
    if (typeof nodeId !== 'string' || !validNodeIds.has(nodeId) || seenNodes.has(nodeId)) continue;
    nextSlots[String(num)] = nodeId;
    seenNodes.add(nodeId);
  }

  // Only adopt if incoming canonical map actually recognizes this node
  if (!seenNodes.has(config.nodeId)) {
    return { changed: false, ...syncNodeSlots(config, null) };
  }

  const prevJson = JSON.stringify(config.nodeSlots || {});
  const nextUpdatedAt = Number(incomingUpdatedAt) || 0;
  const prevUpdatedAt = Number(config.nodeSlotsUpdatedAt) || 0;

  config.nodeSlots = nextSlots;
  const synced = syncNodeSlots(config, null);
  const afterJson = JSON.stringify(config.nodeSlots || {});
  const changed = prevJson !== afterJson || nextUpdatedAt > prevUpdatedAt;

  if (nextUpdatedAt > prevUpdatedAt) {
    config.nodeSlotsUpdatedAt = nextUpdatedAt;
  }
  mirrorSlotsToActiveSwarm(config);
  if (changed && typeof saveConfig === 'function') {
    saveConfig(config);
  }
  return { changed, ...synced };
}

export function adoptSwarmNodeSlots(config, swarmId, incomingSlots, incomingUpdatedAt = 0, saveConfig = null) {
  if (!hasMultiSwarmConfig(config)) {
    return adoptCanonicalNodeSlots(config, incomingSlots, incomingUpdatedAt, saveConfig);
  }
  const targetId = String(swarmId || '').trim();
  const sw = config.swarms?.[targetId];
  if (!sw || sw.role !== 'member' || !incomingSlots || typeof incomingSlots !== 'object' || Array.isArray(incomingSlots)) {
    return { changed: false };
  }

  const validNodeIds = getSwarmMemberIds(config, targetId);
  const nextSlots = {};
  const seenNodes = new Set();

  for (const [slotStr, nodeId] of Object.entries(incomingSlots)) {
    const num = Number(slotStr);
    if (!Number.isInteger(num) || num < 1 || num > 99) continue;
    if (typeof nodeId !== 'string' || !validNodeIds.has(nodeId) || seenNodes.has(nodeId)) continue;
    nextSlots[String(num)] = nodeId;
    seenNodes.add(nodeId);
  }

  // Only adopt if incoming canonical map actually recognizes this node
  if (!seenNodes.has(config.nodeId)) {
    return { changed: false };
  }

  const prevJson = JSON.stringify(sw.nodeSlots || {});
  const nextUpdatedAt = Number(incomingUpdatedAt) || 0;
  const prevUpdatedAt = Number(sw.nodeSlotsUpdatedAt) || 0;
  const afterJson = JSON.stringify(nextSlots);
  const changed = prevJson !== afterJson || nextUpdatedAt > prevUpdatedAt;

  sw.nodeSlots = nextSlots;
  if (nextUpdatedAt > prevUpdatedAt) {
    sw.nodeSlotsUpdatedAt = nextUpdatedAt;
  }

  if (getActiveSwarmId(config) === targetId) {
    config.nodeSlots = { ...nextSlots };
    config.nodeSlotsUpdatedAt = Number(sw.nodeSlotsUpdatedAt) || 0;
    syncNodeSlots(config, null);
  }

  if (changed && typeof saveConfig === 'function') {
    saveConfig(config);
  }
  return { changed, slotToNode: { ...sw.nodeSlots } };
}

function normalizeCleanIp(raw) {
  let ip = String(raw || '').trim().toLowerCase();
  if (!ip) return '';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  return ip;
}

export function getIpv6Prefix64(rawIp) {
  const ip = normalizeCleanIp(rawIp);
  if (!ip || !ip.includes(':')) return '';
  // Exclude loopback, link-local, unique-local, IPv4-mapped, and addresses with trailing dotted quad
  if (ip === '::' || ip === '::1' || ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd') || ip.includes('.')) {
    return '';
  }
  const zoneIdx = ip.indexOf('%');
  const clean = zoneIdx >= 0 ? ip.slice(0, zoneIdx) : ip;
  const parts = clean.split('::');
  if (parts.length > 2) return '';
  const left = parts[0] ? parts[0].split(':').filter(Boolean) : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (parts.length === 2) {
    if (missing < 0) return '';
  } else if (left.length !== 8) {
    return '';
  }
  const groups = parts.length === 2
    ? [...left, ...Array(missing).fill('0'), ...right]
    : left;
  if (groups.length !== 8) return '';
  const norm = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return '';
    norm.push(g.padStart(4, '0'));
  }
  // Ignore IPv4-mapped / unspecified prefixes just in case
  if (norm[0] === '0000' && norm[1] === '0000' && norm[2] === '0000' && norm[3] === '0000') {
    return '';
  }
  return norm.slice(0, 4).join(':');
}

export function isSameClientNetworkIp(rawA, rawB) {
  const a = normalizeCleanIp(rawA);
  const b = normalizeCleanIp(rawB);
  if (!a || !b) return false;
  if (a === '127.0.0.1' || a === '::1' || a === '0.0.0.0') return false;
  if (b === '127.0.0.1' || b === '::1' || b === '0.0.0.0') return false;
  if (a === b) return true;
  const p64A = getIpv6Prefix64(a);
  const p64B = getIpv6Prefix64(b);
  return Boolean(p64A && p64B && p64A === p64B);
}

export function isPrivateOrTailscaleIp(rawIp) {
  const ip = normalizeCleanIp(rawIp);
  if (!ip || ip === '127.0.0.1' || ip === '::1' || ip === '0.0.0.0') return false;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // Tailscale CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true;
    return false;
  }
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true;
  return false;
}

function extractPrivateIpFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const u = new URL(rawUrl);
    const host = normalizeCleanIp(u.hostname);
    return isPrivateOrTailscaleIp(host) ? host : '';
  } catch {
    return '';
  }
}

function detectDesktopClientPlatform(userAgent = '', secChUaPlatform = '') {
  const ua = String(userAgent || '');
  const ch = String(secChUaPlatform || '').replace(/"/g, '').trim().toLowerCase();
  if (/android|iphone|ipad|ipod|mobile/i.test(ua) || ch === 'android' || ch === 'ios') {
    return '';
  }
  if (ch === 'linux' || ch === 'chrome os') return 'linux';
  if (ch === 'macos') return 'darwin';
  if (ch === 'windows') return 'win32';
  if (/linux|x11|ubuntu|debian|fedora|arch/i.test(ua)) return 'linux';
  if (/macintosh|mac os x/i.test(ua)) return 'darwin';
  if (/windows nt|win64|wow64/i.test(ua)) return 'win32';
  return '';
}

function isDesktopPeer(p) {
  const plat = String(p?.platform || '').toLowerCase();
  const dtype = String(p?.deviceType || '').toLowerCase();
  return plat !== 'android' && plat !== 'ios' && dtype !== 'mobile';
}

export function findSameIpTunnelDesktopNodes({
  config,
  trustedNodes = [],
  agentTunnelSessions = [],
  peerRemoteIps = null,
  clientIp = '',
  userAgent = '',
  secChUaPlatform = ''
} = {}) {
  if (!config) return [];
  const normClientIp = normalizeCleanIp(clientIp);
  if (!normClientIp || normClientIp === '127.0.0.1' || normClientIp === '::1' || normClientIp === '0.0.0.0') {
    return [];
  }
  const clientOs = detectDesktopClientPlatform(userAgent, secChUaPlatform);
  if (!clientOs) return [];

  const { nodeToSlot } = syncNodeSlots(config, null);
  const liveOnlineMap = new Map();
  const peerMap = new Map();
  for (const [id, p] of Object.entries(config.trustedPeers || {})) {
    peerMap.set(id, { ...p, nodeId: id });
  }
  for (const n of trustedNodes || []) {
    if (!n || !n.nodeId || n.isSelf || n.nodeId === config.nodeId) continue;
    liveOnlineMap.set(n.nodeId, Boolean(n.online));
    const prev = peerMap.get(n.nodeId) || {};
    peerMap.set(n.nodeId, { ...prev, ...n, nodeId: n.nodeId });
  }

  const sessionIpMap = new Map();
  for (const s of agentTunnelSessions || []) {
    if (!s || !s.nodeId) continue;
    const ip = normalizeCleanIp(s.remoteIp);
    if (ip) sessionIpMap.set(String(s.nodeId), ip);
  }

  const getObservedIpsForPeer = (nodeId) => {
    if (!peerRemoteIps) return [];
    const entry = peerRemoteIps instanceof Map
      ? peerRemoteIps.get(nodeId)
      : (typeof peerRemoteIps === 'object' ? peerRemoteIps[nodeId] : null);
    if (!entry) return [];
    const arr = Array.isArray(entry) ? entry : (entry instanceof Set ? Array.from(entry) : [entry]);
    return arr.map((ip) => normalizeCleanIp(ip)).filter(Boolean);
  };

  const matches = [];
  for (const peer of peerMap.values()) {
    if (!isDesktopPeer(peer)) continue;
    if (String(peer.deviceType || '').toLowerCase() === 'browser') continue;
    if (peer.nodeId === config.nodeId) continue;
    const slot = nodeToSlot[peer.nodeId];
    if (!slot || slot <= 1) continue;

    const liveSessIp = sessionIpMap.get(peer.nodeId) || '';
    const candidateIps = [];
    if (liveSessIp) candidateIps.push(liveSessIp);
    for (const obsIp of getObservedIpsForPeer(peer.nodeId)) {
      if (!candidateIps.includes(obsIp)) candidateIps.push(obsIp);
    }
    const singlePeerIp = normalizeCleanIp(peer.tunnelRemoteIp);
    if (singlePeerIp && !candidateIps.includes(singlePeerIp)) candidateIps.push(singlePeerIp);
    if (Array.isArray(peer.tunnelRemoteIps)) {
      for (const rawIp of peer.tunnelRemoteIps) {
        const cleanIp = normalizeCleanIp(rawIp);
        if (cleanIp && !candidateIps.includes(cleanIp)) candidateIps.push(cleanIp);
      }
    }
    if (candidateIps.length === 0) continue;
    if (!candidateIps.some((ip) => isSameClientNetworkIp(ip, normClientIp))) continue;

    const isOnline = liveSessIp
      ? true
      : (liveOnlineMap.has(peer.nodeId) ? liveOnlineMap.get(peer.nodeId) : Boolean(peer.online));
    if (isOnline !== true) continue;

    const plat = String(peer.platform || '').toLowerCase();
    if (plat && plat !== 'unknown' && plat !== clientOs) continue;

    matches.push({
      slot,
      nodeId: peer.nodeId,
      nodeName: peer.nodeName || peer.nodeId,
      platform: plat
    });
  }

  return matches;
}

export function resolveClientSlotHint({
  config,
  trustedNodes = [],
  agentTunnelSessions = [],
  peerRemoteIps = null,
  clientIp = '',
  directRemoteIp = '',
  isLocal = false,
  userAgent = '',
  secChUaPlatform = '',
  localPlatform = process.platform
} = {}) {
  if (!config) return null;
  const { nodeToSlot } = syncNodeSlots(config, null);
  const selfSlot = nodeToSlot[config.nodeId] || 1;

  // 1. Secondary node opening its own local homepage (http://localhost:<port>/) after syncing canonical Hub slots
  if (isLocal) {
    if (selfSlot > 1) {
      return {
        slot: selfSlot,
        nodeId: config.nodeId,
        nodeName: config.nodeName || config.nodeId,
        reason: 'self-secondary-slot',
        confident: true
      };
    }
    return null;
  }

  // Merge configured trustedPeers + live discovered/trusted profiles
  const liveOnlineMap = new Map();
  const peerMap = new Map();
  for (const [id, p] of Object.entries(config.trustedPeers || {})) {
    peerMap.set(id, { ...p, nodeId: id });
  }
  for (const n of trustedNodes || []) {
    if (!n || !n.nodeId || n.isSelf || n.nodeId === config.nodeId) continue;
    liveOnlineMap.set(n.nodeId, Boolean(n.online));
    const prev = peerMap.get(n.nodeId) || {};
    peerMap.set(n.nodeId, { ...prev, ...n, nodeId: n.nodeId });
  }

  const getLiveOnline = (peer) => {
    if (liveOnlineMap.has(peer.nodeId)) return liveOnlineMap.get(peer.nodeId);
    return typeof peer.online === 'boolean' ? peer.online : null;
  };
  const clientOs = detectDesktopClientPlatform(userAgent, secChUaPlatform);

  // 2. Direct LAN / Tailscale IP match against linked secondary desktop peers (multi-boot safe!)
  const reqIps = Array.from(
    new Set([normalizeCleanIp(clientIp), normalizeCleanIp(directRemoteIp)].filter((ip) => isPrivateOrTailscaleIp(ip)))
  );
  if (reqIps.length > 0) {
    const ipMatches = [];
    for (const peer of peerMap.values()) {
      if (!isDesktopPeer(peer)) continue;
      const slot = nodeToSlot[peer.nodeId];
      if (!slot || slot <= 1 || peer.nodeId === config.nodeId) continue;
      const peerIps = new Set(
        [
          normalizeCleanIp(peer.lanIp),
          normalizeCleanIp(peer.tailscaleIp),
          normalizeCleanIp(peer.tailscale?.selfIp),
          extractPrivateIpFromUrl(peer.lanUrl),
          extractPrivateIpFromUrl(peer.activeUrl),
          extractPrivateIpFromUrl(peer.lastEndpoint)
        ].filter((ip) => isPrivateOrTailscaleIp(ip))
      );
      if (reqIps.some((ip) => peerIps.has(ip))) {
        ipMatches.push({
          slot,
          nodeId: peer.nodeId,
          nodeName: peer.nodeName || peer.nodeId,
          platform: String(peer.platform || '').toLowerCase(),
          online: getLiveOnline(peer)
        });
      }
    }

    if (ipMatches.length > 0) {
      const pool = clientOs
        ? ipMatches.filter((m) => !m.platform || m.platform === 'unknown' || m.platform === clientOs)
        : ipMatches;
      if (pool.length > 0) {
        const onlinePool = pool.filter((m) => m.online === true);
        if (onlinePool.length === 1) {
          return {
            slot: onlinePool[0].slot,
            nodeId: onlinePool[0].nodeId,
            nodeName: onlinePool[0].nodeName,
            reason: 'peer-ip',
            confident: true
          };
        }
        if (onlinePool.length === 0 && pool.length === 1 && pool[0].online === null) {
          return {
            slot: pool[0].slot,
            nodeId: pool[0].nodeId,
            nodeName: pool[0].nodeName,
            reason: 'peer-ip',
            confident: true
          };
        }
        // Multiple online candidates or explicitly offline multi-boot peer -> defer to exact localhost probe
        return null;
      }
    }
  }

  // 2B. Live Agent Tunnel IP match (same public WAN/NAT IP as browser, desktop OS matches).
  //     Kept confident:false so WAN NAT never triggers surprise "/" -> "/slot" 302 redirects
  //     or bypasses exact localhost ACL/PIN verification.
  const tunnelMatches = findSameIpTunnelDesktopNodes({
    config,
    trustedNodes,
    agentTunnelSessions,
    peerRemoteIps,
    clientIp,
    userAgent,
    secChUaPlatform
  });
  if (tunnelMatches.length === 1) {
    const m = tunnelMatches[0];
    return {
      slot: m.slot,
      nodeId: m.nodeId,
      nodeName: m.nodeName,
      reason: 'tunnel-ip',
      confident: false
    };
  }

  // 3. Fallback hint for reverse-proxied public domains (e.g. Cloudflare Tunnel):
  //    If the browser's desktop OS differs from Hub's OS and matches UNIQUELY ONE online (or unknown-state) secondary desktop peer.
  if (clientOs && clientOs !== String(localPlatform || '').toLowerCase()) {
    const matches = [];
    for (const peer of peerMap.values()) {
      if (!isDesktopPeer(peer)) continue;
      if (String(peer.platform || '').toLowerCase() !== clientOs) continue;
      const slot = nodeToSlot[peer.nodeId];
      if (!slot || slot <= 1) continue;
      matches.push({
        slot,
        nodeId: peer.nodeId,
        nodeName: peer.nodeName || peer.nodeId,
        online: getLiveOnline(peer)
      });
    }
    const onlineMatches = matches.filter((m) => m.online === true);
    if (onlineMatches.length === 1) {
      return {
        slot: onlineMatches[0].slot,
        nodeId: onlineMatches[0].nodeId,
        nodeName: onlineMatches[0].nodeName,
        reason: 'unique-desktop-os',
        confident: false
      };
    }
    if (onlineMatches.length === 0 && matches.length === 1 && matches[0].online === null) {
      return {
        slot: matches[0].slot,
        nodeId: matches[0].nodeId,
        nodeName: matches[0].nodeName,
        reason: 'unique-desktop-os',
        confident: false
      };
    }
  }

  return null;
}

// Stream HTTP/HTTPS proxy from Hub /<slot>/api/... or /<slot>/v1/... -> Peer baseUrl
export function proxyPeerSlotRequest({ req, res, targetBaseUrl, targetApiPath, search = '', clientIp = '', extraHeaders = null, stripInternalHeaders = false }) {
  return new Promise((resolve) => {
    try {
      const cleanBase = String(targetBaseUrl || '').replace(/\/+$/, '');
      const fullTarget = new URL(`${cleanBase}${targetApiPath}${search}`);
      const isHttps = fullTarget.protocol === 'https:';
      const client = isHttps ? https : http;

      const headers = { ...req.headers };
      delete headers.host;
      delete headers.connection;
      delete headers.cookie; // Never leak Hub browser cookies to downstream peer
      if (stripInternalHeaders) {
        for (const hKey of Object.keys(headers)) {
          if (hKey.toLowerCase().startsWith('x-tunlink-')) {
            delete headers[hKey];
          }
        }
      }
      headers.host = fullTarget.host;
      const prevXff = req.headers['x-forwarded-for'];
      headers['x-forwarded-for'] = prevXff ? `${prevXff}, ${clientIp || 'gateway'}` : (clientIp || 'gateway');
      headers['x-tunlink-gateway'] = '1';
      if (req.headers['x-tunlink-origin-node'] || req.headers['x-tunlink-node']) {
        headers['x-tunlink-origin-node'] = String(req.headers['x-tunlink-origin-node'] || req.headers['x-tunlink-node']).trim();
      }
      if (extraHeaders && typeof extraHeaders === 'object') {
        for (const [k, v] of Object.entries(extraHeaders)) {
          if (v != null) headers[k.toLowerCase()] = String(v);
        }
      }

      const proxyReq = client.request(
        {
          protocol: fullTarget.protocol,
          hostname: fullTarget.hostname,
          port: fullTarget.port || (isHttps ? 443 : 80),
          path: fullTarget.pathname + fullTarget.search,
          method: req.method,
          headers
        },
        (proxyRes) => {
          const respHeaders = { ...proxyRes.headers };
          res.writeHead(proxyRes.statusCode || 502, respHeaders);
          proxyRes.pipe(res);
          proxyRes.on('end', resolve);
          proxyRes.on('error', resolve);
        }
      );

      const proxyTimeoutMs = String(targetApiPath || '').includes('/model-lab/') ? 1800000 : 180000;
      proxyReq.setTimeout(proxyTimeoutMs, () => {
        proxyReq.destroy(new Error('Gateway timeout'));
      });

      proxyReq.on('error', (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: `Không thể chuyển tiếp sang máy đích: ${err.message}` }));
        }
        resolve();
      });

      req.pipe(proxyReq);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: `Lỗi Gateway Proxy: ${err.message}` }));
      }
      resolve();
    }
  });
}
