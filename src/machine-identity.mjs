import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

let cachedMachineId = '';

const SKIP_COPY_DIRS = new Set(['nas-uploads', 'nas-work']);
const SKIP_COPY_FILES_RE = /\.(bak|tmp)$/i;
const CORRUPT_FILE_RE = /\.corrupt/i;

export function normalizeMacList(list) {
  const arr = Array.isArray(list) ? list : (list ? [list] : []);
  const out = [];
  const seen = new Set();
  for (const raw of arr) {
    const clean = String(raw || '').trim().toLowerCase().replace(/-/g, ':');
    if (!/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(clean)) continue;
    if (clean === '00:00:00:00:00:00' || clean === 'ff:ff:ff:ff:ff:ff') continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function readMacPlatformUuid({ platform = process.platform, execFileSyncFn = execFileSync } = {}) {
  if (platform !== 'darwin') return '';
  const macPath = `/usr/sbin:/usr/bin:/bin:/sbin:${process.env.PATH || ''}`;
  const attempts = [
    { bin: '/usr/sbin/ioreg', env: { ...process.env, PATH: macPath } },
    { bin: 'ioreg', env: { ...process.env, PATH: macPath } }
  ];
  for (const attempt of attempts) {
    try {
      const out = execFileSyncFn(
        attempt.bin,
        ['-rd1', '-c', 'IOPlatformExpertDevice'],
        { encoding: 'utf8', timeout: 2000, env: attempt.env }
      );
      const m = /"IOPlatformUUID"\s*=\s*"([^"]+)"/i.exec(out || '');
      const uuid = m ? m[1].trim() : '';
      if (uuid && !/^0+(-0+)*$/.test(uuid)) {
        return uuid;
      }
    } catch {}
  }
  return '';
}

export function deriveMacNodeIdFromPlatformUuid(uuid) {
  const clean = String(uuid || '').trim().toLowerCase();
  if (!clean || /^0+(-0+)*$/.test(clean)) return '';
  const hex = crypto
    .createHash('sha256')
    .update(`tunlink-mac-node-id-v1:${clean}`)
    .digest('hex')
    .slice(0, 10);
  return `node-mac-${hex}`;
}

export function getPersistentNodeIdPath({ homeDir = os.homedir() } = {}) {
  return path.join(String(homeDir || os.homedir()), '.tunlink', 'node-id');
}

export function readPersistentNodeId({ homeDir = os.homedir(), fsMod = fs } = {}) {
  try {
    const file = getPersistentNodeIdPath({ homeDir });
    if (!fsMod.existsSync(file)) return '';
    const val = String(fsMod.readFileSync(file, 'utf8') || '').trim();
    return /^[a-zA-Z0-9._-]{4,80}$/.test(val) ? val : '';
  } catch {
    return '';
  }
}

export function writePersistentNodeId(nodeId, { homeDir = os.homedir(), fsMod = fs } = {}) {
  const clean = String(nodeId || '').trim();
  if (!/^[a-zA-Z0-9._-]{4,80}$/.test(clean)) return { ok: false, error: 'Invalid nodeId' };
  try {
    const file = getPersistentNodeIdPath({ homeDir });
    fsMod.mkdirSync(path.dirname(file), { recursive: true });
    fsMod.writeFileSync(file, `${clean}\n`, { encoding: 'utf8', mode: 0o600 });
    try { fsMod.chmodSync?.(file, 0o600); } catch {}
    return { ok: true, path: file, nodeId: clean };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export function readOsHardwareUuid({ platform = process.platform, execFileSyncFn = execFileSync, fsMod = fs } = {}) {
  try {
    if (platform === 'darwin') {
      return readMacPlatformUuid({ platform, execFileSyncFn });
    }
    if (platform === 'win32') {
      const out = execFileSyncFn(
        'reg.exe',
        ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
        { encoding: 'utf8', timeout: 2000, windowsHide: true }
      );
      const m = /^\s*MachineGuid\s+REG_[A-Z0-9_]+\s+([^\r\n]+)/im.exec(out || '');
      const val = m ? m[1].trim() : '';
      return val && !/^0+(-0+)*$/.test(val) ? val : '';
    }
    if (platform === 'linux') {
      for (const p of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        try {
          const val = String(fsMod.readFileSync(p, 'utf8') || '').trim();
          if (val && !/^0+$/.test(val)) return val;
        } catch {}
      }
    }
  } catch {}
  return '';
}

export function deriveNodeIdFromHardwareUuid(uuid, platform = process.platform) {
  const clean = String(uuid || '').trim().toLowerCase();
  if (!clean || /^0+(-0+)*$/.test(clean)) return '';
  if (platform === 'darwin') return deriveMacNodeIdFromPlatformUuid(clean);
  if (platform === 'win32') {
    const hex = crypto.createHash('sha256').update(`tunlink-win-node-id-v1:${clean}`).digest('hex').slice(0, 10);
    return `node-win-${hex}`;
  }
  if (platform === 'linux') {
    const hex = crypto.createHash('sha256').update(`tunlink-lin-node-id-v1:${clean}`).digest('hex').slice(0, 10);
    return `node-lin-${hex}`;
  }
  const hex = crypto.createHash('sha256').update(`tunlink-node-id-v1:${platform}:${clean}`).digest('hex').slice(0, 10);
  return `node-${hex}`;
}

export function generateMachineNodeId({
  platform = process.platform,
  execFileSyncFn = execFileSync,
  fsMod = fs,
  homeDir = os.homedir(),
  persist = true
} = {}) {
  const explicitHome = homeDir !== os.homedir();
  const shouldPersist = Boolean(
    persist && (explicitHome || (!process.env.TUNLINK_DATA_DIR && execFileSyncFn === execFileSync && fsMod === fs))
  );
  if (platform === 'darwin') {
    const uuid = readMacPlatformUuid({ platform, execFileSyncFn });
    const macNodeId = deriveMacNodeIdFromPlatformUuid(uuid);
    if (macNodeId) {
      if (shouldPersist) writePersistentNodeId(macNodeId, { homeDir, fsMod });
      return macNodeId;
    }
  }
  if (shouldPersist) {
    const existing = readPersistentNodeId({ homeDir, fsMod });
    if (existing) return existing;
  }
  const hwUuid = readOsHardwareUuid({ platform, execFileSyncFn, fsMod });
  const hwNodeId = deriveNodeIdFromHardwareUuid(hwUuid, platform);
  if (hwNodeId) {
    if (shouldPersist) writePersistentNodeId(hwNodeId, { homeDir, fsMod });
    return hwNodeId;
  }
  const randomId = `node-${crypto.randomBytes(4).toString('hex')}`;
  if (shouldPersist) writePersistentNodeId(randomId, { homeDir, fsMod });
  return randomId;
}

function readRawOsMachineGuid() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'reg.exe',
        ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
        { encoding: 'utf8', timeout: 2000, windowsHide: true }
      );
      const m = /^\s*MachineGuid\s+REG_[A-Z0-9_]+\s+([^\r\n]+)/im.exec(out || '');
      if (m && m[1].trim() && !/^0+$/.test(m[1].trim())) {
        return { value: m[1].trim(), isFallback: false };
      }
    } else if (process.platform === 'linux') {
      for (const p of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        try {
          const val = fs.readFileSync(p, 'utf8').trim();
          if (val && !/^0+$/.test(val)) {
            return { value: val, isFallback: false };
          }
        } catch {}
      }
    } else if (process.platform === 'darwin') {
      const uuid = readMacPlatformUuid();
      if (uuid) {
        return { value: uuid, isFallback: false };
      }
    }
  } catch {}
  return { value: `${process.platform}|${os.arch()}|${os.hostname()}`, isFallback: true };
}

export function getMachineHardwareId({ forceRefresh = false } = {}) {
  if (cachedMachineId && !forceRefresh) return cachedMachineId;
  const raw = readRawOsMachineGuid();
  if (raw.isFallback && cachedMachineId) {
    return cachedMachineId;
  }
  const hex = crypto
    .createHash('sha256')
    .update(`tunlink-machine-hw-v1:${raw.value}`)
    .digest('hex')
    .slice(0, 16);
  const id = `hw-${hex}`;
  if (!raw.isFallback) {
    cachedMachineId = id;
  }
  return id;
}

export function getDefaultInstanceRegistryPath() {
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localApp, 'TunLink', 'instance.json');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'TunLink', 'instance.json');
  }
  const xdgCfg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdgCfg, 'tunlink', 'instance.json');
}

function normalizeIdentityIp(raw) {
  let ip = String(raw || '').trim().toLowerCase();
  if (!ip) return '';
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  if (ip.includes('%')) ip = ip.split('%')[0];
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip;
}

function extractTargetHostFromUrl(targetUrl) {
  const raw = String(targetUrl || '').trim();
  if (!raw) return '';
  try {
    return normalizeIdentityIp(new URL(raw).hostname);
  } catch {
    try {
      const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
      return normalizeIdentityIp(new URL(withScheme).hostname);
    } catch {
      const bare = raw.split('/')[0];
      if (bare.startsWith('[')) {
        const end = bare.indexOf(']');
        return end > 0 ? normalizeIdentityIp(bare.slice(1, end)) : '';
      }
      return normalizeIdentityIp(bare.split(':')[0]);
    }
  }
}

export function evaluateSelfSwarmJoinTarget({
  selfNodeId = '',
  selfNodeName = '',
  selfSwarmId = '',
  selfIps = [],
  targetUrl = '',
  targetNodeId = '',
  targetSwarmId = '',
  targetNodeName = ''
} = {}) {
  const cleanSelfNodeId = String(selfNodeId || '').trim();
  const cleanSelfNodeName = String(selfNodeName || '').trim();
  const cleanSelfSwarmId = String(selfSwarmId || '').trim();
  const cleanTargetNodeId = String(targetNodeId || '').trim();
  const cleanTargetSwarmId = String(targetSwarmId || '').trim();
  const cleanTargetNodeName = String(targetNodeName || '').trim();

  const ownIpSet = new Set();
  for (const rawIp of Array.isArray(selfIps) ? selfIps : []) {
    const clean = normalizeIdentityIp(rawIp);
    if (clean) ownIpSet.add(clean);
  }

  const targetHost = extractTargetHostFromUrl(targetUrl);
  const targetHostIsIpLiteral = Boolean(
    targetHost && (/^\d{1,3}(\.\d{1,3}){3}$/.test(targetHost) || targetHost.includes(':'))
  );
  const targetHostIsOwnIp = Boolean(targetHost && targetHostIsIpLiteral && ownIpSet.has(targetHost));

  const nodeIdMatch = Boolean(cleanSelfNodeId && cleanTargetNodeId && cleanSelfNodeId === cleanTargetNodeId);
  const swarmIdMatch = Boolean(cleanSelfSwarmId && cleanTargetSwarmId && cleanSelfSwarmId === cleanTargetSwarmId);
  const isSelf = nodeIdMatch && (!cleanTargetSwarmId || !cleanSelfSwarmId || swarmIdMatch);

  if (!isSelf) {
    return { isSelf: false, code: '', error: '', matchedIp: '' };
  }

  const displayName = cleanSelfNodeName || cleanTargetNodeName || cleanSelfNodeId;
  if (targetHostIsOwnIp) {
    return {
      isSelf: true,
      code: 'SELF_HUB_IP_ENTERED',
      matchedIp: targetHost,
      error: `Bạn vừa nhập IP của chính máy chủ Swarm hiện tại (${displayName}). Nếu muốn thêm máy con mới, hãy nhập IP của máy con; nếu muốn máy khác gia nhập Swarm này, hãy chạy thao tác trên Agent cục bộ của máy đó.`
    };
  }

  return {
    isSelf: true,
    code: 'ALREADY_SWARM_HOST',
    matchedIp: '',
    error: `Máy này đã là Host của Swarm này rồi (${displayName}).`
  };
}

export function readInstanceRegistry(registryPath = '') {
  const target = registryPath ? path.resolve(registryPath) : getDefaultInstanceRegistryPath();
  if (!fs.existsSync(target)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function copyDataTreeFiltered(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, ent.name);
    const dstPath = path.join(dstDir, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_COPY_DIRS.has(ent.name)) continue;
      copyDataTreeFiltered(srcPath, dstPath);
    } else if (ent.isFile()) {
      if (SKIP_COPY_FILES_RE.test(ent.name) || CORRUPT_FILE_RE.test(ent.name)) continue;
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function isSamePathNormalized(a, b) {
  const pa = path.resolve(String(a || ''));
  const pb = path.resolve(String(b || ''));
  return process.platform === 'win32' ? pa.toLowerCase() === pb.toLowerCase() : pa === pb;
}

export function maybeInheritCanonicalData({ dataDir, rootDir = '', registryPath = '' } = {}) {
  if (!dataDir) return { inherited: false, reason: 'missing-data-dir' };
  if (!registryPath && process.env.TUNLINK_DATA_DIR) {
    return { inherited: false, reason: 'env-override' };
  }

  const absDataDir = path.resolve(dataDir);
  const targetCfgPath = path.join(absDataDir, 'tunlink.config.json');
  if (fs.existsSync(targetCfgPath)) {
    return { inherited: false, reason: 'already-initialized' };
  }

  const reg = readInstanceRegistry(registryPath);
  const srcDataDir = reg?.canonicalDataDir ? path.resolve(reg.canonicalDataDir) : '';
  if (!srcDataDir || isSamePathNormalized(srcDataDir, absDataDir)) {
    return { inherited: false, reason: 'no-other-canonical' };
  }

  const srcCfgPath = path.join(srcDataDir, 'tunlink.config.json');
  if (!fs.existsSync(srcCfgPath)) {
    return { inherited: false, reason: 'canonical-config-missing' };
  }

  let parsedSrc;
  try {
    parsedSrc = JSON.parse(fs.readFileSync(srcCfgPath, 'utf8').replace(/^\uFEFF/, ''));
    if (!parsedSrc || !parsedSrc.nodeId) {
      return { inherited: false, reason: 'canonical-config-invalid' };
    }
  } catch {
    return { inherited: false, reason: 'canonical-config-unreadable' };
  }

  copyDataTreeFiltered(srcDataDir, absDataDir);

  // Rewrite inboxDir if it pointed inside the previous canonical dataDir
  try {
    const copiedCfg = JSON.parse(fs.readFileSync(targetCfgPath, 'utf8').replace(/^\uFEFF/, ''));
    const oldInbox = copiedCfg.inboxDir ? path.resolve(copiedCfg.inboxDir) : '';
    const srcPrefix = srcDataDir.endsWith(path.sep) ? srcDataDir : srcDataDir + path.sep;
    const oldInboxCmp = process.platform === 'win32' ? oldInbox.toLowerCase() : oldInbox;
    const srcPrefixCmp = process.platform === 'win32' ? srcPrefix.toLowerCase() : srcPrefix;
    if (!oldInbox || oldInboxCmp.startsWith(srcPrefixCmp)) {
      copiedCfg.inboxDir = path.join(absDataDir, 'inbox');
      fs.writeFileSync(targetCfgPath, JSON.stringify(copiedCfg, null, 2), 'utf8');
    }
  } catch {}

  return {
    inherited: true,
    fromDataDir: srcDataDir,
    fromRootDir: reg.canonicalRootDir || '',
    toRootDir: rootDir || '',
    nodeId: parsedSrc.nodeId
  };
}

export function recordCanonicalInstance({
  dataDir,
  rootDir = '',
  nodeId = '',
  nodeName = '',
  machineId = '',
  macAddresses = [],
  trustedPeersCount = 0,
  registryPath = ''
} = {}) {
  if (!dataDir) return { ok: false, skipped: true };
  if (!registryPath && process.env.TUNLINK_DATA_DIR) {
    return { ok: false, skipped: true };
  }

  const regFile = registryPath ? path.resolve(registryPath) : getDefaultInstanceRegistryPath();
  const absDataDir = path.resolve(dataDir);
  const absRootDir = rootDir ? path.resolve(rootDir) : '';
  const nowIso = new Date().toISOString();

  const existing = readInstanceRegistry(regFile) || {};
  const existingCanonDir = existing.canonicalDataDir ? path.resolve(existing.canonicalDataDir) : '';
  const existingCanonAlive = Boolean(existingCanonDir && fs.existsSync(path.join(existingCanonDir, 'tunlink.config.json')));
  const existingPeersCount = Number(existing.canonicalTrustedPeersCount || 0);

  let nextCanonDir = absDataDir;
  let nextCanonRoot = absRootDir;
  let nextCanonNodeId = nodeId;
  let nextCanonNodeName = nodeName;
  let nextCanonPeersCount = Number(trustedPeersCount) || 0;

  if (
    existingCanonAlive &&
    !isSamePathNormalized(existingCanonDir, absDataDir) &&
    existingPeersCount > 0 &&
    nextCanonPeersCount === 0
  ) {
    // Preserve the real paired canonical instance instead of letting an empty install overwrite it
    nextCanonDir = existingCanonDir;
    nextCanonRoot = existing.canonicalRootDir || '';
    nextCanonNodeId = existing.canonicalNodeId || nodeId;
    nextCanonNodeName = existing.canonicalNodeName || nodeName;
    nextCanonPeersCount = existingPeersCount;
  }

  const entry = {
    dataDir: absDataDir,
    rootDir: absRootDir,
    nodeId,
    nodeName,
    trustedPeersCount: Number(trustedPeersCount) || 0,
    lastSeenAt: nowIso
  };
  const prevKnown = Array.isArray(existing.knownInstances) ? existing.knownInstances : [];
  const filteredKnown = prevKnown.filter((it) => it?.dataDir && !isSamePathNormalized(it.dataDir, absDataDir));
  const knownInstances = [entry, ...filteredKnown].slice(0, 10);

  const payload = {
    version: 1,
    machineId: machineId || existing.machineId || getMachineHardwareId(),
    macAddresses: normalizeMacList([...(macAddresses || []), ...(existing.macAddresses || [])]),
    canonicalDataDir: nextCanonDir,
    canonicalRootDir: nextCanonRoot,
    canonicalNodeId: nextCanonNodeId,
    canonicalNodeName: nextCanonNodeName,
    canonicalTrustedPeersCount: nextCanonPeersCount,
    updatedAt: nowIso,
    knownInstances
  };

  try {
    fs.mkdirSync(path.dirname(regFile), { recursive: true });
    fs.writeFileSync(regFile, JSON.stringify(payload, null, 2), 'utf8');
    return { ok: true, registryPath: regFile, canonicalDataDir: nextCanonDir };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function isDesktopPeerRecord(peer) {
  if (!peer) return false;
  const dtype = String(peer.deviceType || '').toLowerCase();
  const plat = String(peer.platform || '').toLowerCase();
  if (dtype === 'browser' || dtype === 'mobile') return false;
  if (plat === 'android' || plat === 'ios') return false;
  return true;
}

export function computePhysicalHostId(macAddresses = []) {
  const clean = normalizeMacList(macAddresses).slice().sort();
  if (clean.length === 0) return '';
  const hex = crypto
    .createHash('sha256')
    .update(`tunlink-phys-host-v1:${clean.join(',')}`)
    .digest('hex')
    .slice(0, 16);
  return `phys-${hex}`;
}

function extractPrivateLanIp(node) {
  const candidates = [node?.lanIp];
  for (const rawUrl of [node?.lanUrl, node?.activeUrl, node?.lastEndpoint]) {
    if (typeof rawUrl === 'string' && rawUrl) {
      try {
        candidates.push(new URL(rawUrl).hostname);
      } catch {}
    }
  }
  for (const raw of candidates) {
    let ip = String(raw || '').trim().toLowerCase();
    if (ip.startsWith('::ffff:')) ip = ip.slice(7);
    if (!ip || ip === '127.0.0.1' || ip === '::1') continue;
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(ip)) return ip;
  }
  return '';
}

export function areMultiBootSiblingNodes(nodeA, nodeB) {
  if (!nodeA || !nodeB || !nodeA.nodeId || !nodeB.nodeId || nodeA.nodeId === nodeB.nodeId) return false;
  if (!isDesktopPeerRecord(nodeA) || !isDesktopPeerRecord(nodeB)) return false;

  const macsA = normalizeMacList([...(Array.isArray(nodeA.macAddresses) ? nodeA.macAddresses : []), nodeA.macAddress]);
  const macsB = normalizeMacList([...(Array.isArray(nodeB.macAddresses) ? nodeB.macAddresses : []), nodeB.macAddress]);
  const physA = String(nodeA.physicalHostId || computePhysicalHostId(macsA)).trim();
  const physB = String(nodeB.physicalHostId || computePhysicalHostId(macsB)).trim();

  if (physA && physB && physA === physB) return true;
  if (macsA.length > 0 && macsB.length > 0) {
    const setB = new Set(macsB);
    if (macsA.some((m) => setB.has(m))) return true;
  }

  const ipA = extractPrivateLanIp(nodeA);
  const ipB = extractPrivateLanIp(nodeB);
  if (ipA && ipB && ipA === ipB && Boolean(nodeA.online) !== Boolean(nodeB.online)) {
    return true;
  }

  return false;
}

export function annotateMultiBootSiblings(nodes = []) {
  const list = Array.isArray(nodes) ? nodes : [];
  for (const node of list) {
    if (!node || !isDesktopPeerRecord(node)) continue;
    if (!node.physicalHostId) {
      const macs = normalizeMacList([...(Array.isArray(node.macAddresses) ? node.macAddresses : []), node.macAddress]);
      const phys = computePhysicalHostId(macs);
      if (phys) node.physicalHostId = phys;
    }
  }
  for (const node of list) {
    if (!node || !isDesktopPeerRecord(node)) {
      if (node) {
        node.multiBootSiblings = [];
        node.activeMultiBootSibling = null;
      }
      continue;
    }
    const siblings = list
      .filter((other) => areMultiBootSiblingNodes(node, other))
      .map((other) => ({
        nodeId: other.nodeId,
        nodeName: other.nodeName || other.nodeId,
        slot: other.slot || null,
        platform: other.platform || '',
        online: Boolean(other.online)
      }));
    node.multiBootSiblings = siblings;
    node.activeMultiBootSibling = !node.online ? (siblings.find((s) => s.online) || null) : null;
  }
  return list;
}

export function findDuplicateHardwarePeerId(config, incoming, { isPeerActive = null } = {}) {
  if (!config || !incoming?.nodeId) return null;
  if (!isDesktopPeerRecord(incoming)) return null;

  const incomingMachineId = String(incoming.machineId || '').trim();
  const incomingMacs = new Set(
    normalizeMacList(incoming.macAddresses || (incoming.macAddress ? [incoming.macAddress] : []))
  );
  const incomingPlat = String(incoming.platform || '').toLowerCase();
  const incomingName = String(incoming.nodeName || '').trim().toLowerCase();

  for (const [peerId, peer] of Object.entries(config.trustedPeers || {})) {
    if (!peer || peerId === incoming.nodeId) continue;
    if (!isDesktopPeerRecord(peer)) continue;
    if (typeof isPeerActive === 'function' && isPeerActive(peerId)) continue;

    const peerMachineId = String(peer.machineId || '').trim();
    if (incomingMachineId && peerMachineId && peerMachineId === incomingMachineId) {
      return { oldNodeId: peerId, reason: 'machineId' };
    }

    // Legacy fallback when one side does not yet have machineId: match on physical MAC overlap + compatible OS
    // (Skip merge if both have distinct nodeNames so dual/triple-boot same-OS installs with different names stay separate)
    if (incomingMacs.size > 0 && (!peerMachineId || !incomingMachineId)) {
      const peerPlat = String(peer.platform || '').toLowerCase();
      const platCompatible =
        !peerPlat || peerPlat === 'unknown' || !incomingPlat || incomingPlat === 'unknown' || peerPlat === incomingPlat;
      if (!platCompatible) continue;

      const peerName = String(peer.nodeName || '').trim().toLowerCase();
      if (incomingName && peerName && incomingName !== peerName) continue;

      const peerMacs = normalizeMacList(peer.macAddresses || (peer.macAddress ? [peer.macAddress] : []));
      if (peerMacs.some((m) => incomingMacs.has(m))) {
        return { oldNodeId: peerId, reason: 'macAddress' };
      }
    }
  }

  return null;
}

function replaceNodeIdInSlotMap(slotMap, oldNodeId, newNodeId) {
  if (!slotMap || typeof slotMap !== 'object') return;
  let oldSlotKey = null;
  let newSlotKey = null;
  for (const [k, v] of Object.entries(slotMap)) {
    if (v === oldNodeId) oldSlotKey = k;
    if (v === newNodeId) newSlotKey = k;
  }
  if (!oldSlotKey) return;
  if (newSlotKey && newSlotKey !== oldSlotKey) {
    delete slotMap[newSlotKey];
  }
  slotMap[oldSlotKey] = newNodeId;
}

export function reconcileDuplicatePeerByHardware(
  config,
  newNodeId,
  incomingMeta = {},
  { isPeerActive = null, onRemovedPeer = null } = {}
) {
  const newPeer = config?.trustedPeers?.[newNodeId];
  if (!newPeer) return { merged: false };

  const match = findDuplicateHardwarePeerId(
    config,
    { ...newPeer, ...incomingMeta, nodeId: newNodeId },
    { isPeerActive }
  );
  if (!match) return { merged: false };

  const { oldNodeId, reason } = match;
  const oldPeer = config.trustedPeers[oldNodeId];
  if (!oldPeer) return { merged: false };

  // Merge preserved hardware, remote-desktop & Swarm metadata onto newPeer
  const mergedMacs = normalizeMacList([
    ...(Array.isArray(oldPeer.macAddresses) ? oldPeer.macAddresses : []),
    oldPeer.macAddress,
    ...(Array.isArray(newPeer.macAddresses) ? newPeer.macAddresses : []),
    newPeer.macAddress,
    ...(Array.isArray(incomingMeta.macAddresses) ? incomingMeta.macAddresses : []),
    incomingMeta.macAddress
  ]);
  if (mergedMacs.length > 0) {
    newPeer.macAddresses = mergedMacs;
    if (!newPeer.macAddress) newPeer.macAddress = oldPeer.macAddress || mergedMacs[0];
  }
  if (!newPeer.broadcastIp && oldPeer.broadcastIp) newPeer.broadcastIp = oldPeer.broadcastIp;
  if (!newPeer.rustdeskId && oldPeer.rustdeskId) newPeer.rustdeskId = oldPeer.rustdeskId;
  if (!newPeer.crossdeskId && oldPeer.crossdeskId) newPeer.crossdeskId = oldPeer.crossdeskId;
  if (!newPeer.tailscaleIp && oldPeer.tailscaleIp) newPeer.tailscaleIp = oldPeer.tailscaleIp;
  if (!newPeer.machineId && (incomingMeta.machineId || oldPeer.machineId)) {
    newPeer.machineId = incomingMeta.machineId || oldPeer.machineId;
  }

  const mergedSwarmIds = Array.from(new Set([
    ...(Array.isArray(oldPeer.swarmIds) ? oldPeer.swarmIds : []),
    ...(Array.isArray(newPeer.swarmIds) ? newPeer.swarmIds : [])
  ].filter(Boolean)));
  if (mergedSwarmIds.length > 0) newPeer.swarmIds = mergedSwarmIds;

  // Preserve exact slot number (e.g. /2 stays /2) in global nodeSlots and all Swarms
  replaceNodeIdInSlotMap(config.nodeSlots, oldNodeId, newNodeId);
  for (const sw of Object.values(config.swarms || {})) {
    if (!sw || typeof sw !== 'object') continue;
    replaceNodeIdInSlotMap(sw.nodeSlots, oldNodeId, newNodeId);
    if (Array.isArray(sw.memberNodeIds)) {
      const nextMembers = [];
      for (const id of sw.memberNodeIds) {
        const mapped = id === oldNodeId ? newNodeId : id;
        if (!nextMembers.includes(mapped)) nextMembers.push(mapped);
      }
      sw.memberNodeIds = nextMembers;
    }
    if (sw.knownPeers && typeof sw.knownPeers === 'object' && oldNodeId in sw.knownPeers) {
      if (!(newNodeId in sw.knownPeers)) {
        sw.knownPeers[newNodeId] = { ...sw.knownPeers[oldNodeId], nodeId: newNodeId };
      }
      delete sw.knownPeers[oldNodeId];
    }
  }

  // Transfer Control ACL permission
  if (config.controlAllowedPeers && typeof config.controlAllowedPeers === 'object') {
    if (oldNodeId in config.controlAllowedPeers) {
      if (!(newNodeId in config.controlAllowedPeers)) {
        const oldAcl = config.controlAllowedPeers[oldNodeId];
        config.controlAllowedPeers[newNodeId] =
          oldAcl && typeof oldAcl === 'object' ? { ...oldAcl, nodeId: newNodeId } : oldAcl;
      }
      delete config.controlAllowedPeers[oldNodeId];
    }
    for (const aclEntry of Object.values(config.controlAllowedPeers)) {
      if (aclEntry && typeof aclEntry === 'object' && aclEntry.viaHubNodeId === oldNodeId) {
        aclEntry.viaHubNodeId = newNodeId;
      }
    }
  }

  for (const peerRec of Object.values(config.trustedPeers || {})) {
    if (peerRec && typeof peerRec === 'object' && peerRec.knownPeers && typeof peerRec.knownPeers === 'object' && oldNodeId in peerRec.knownPeers) {
      if (!(newNodeId in peerRec.knownPeers)) {
        peerRec.knownPeers[newNodeId] = { ...peerRec.knownPeers[oldNodeId], nodeId: newNodeId };
      }
      delete peerRec.knownPeers[oldNodeId];
    }
  }

  delete config.trustedPeers[oldNodeId];
  if (typeof onRemovedPeer === 'function') {
    try { onRemovedPeer(oldNodeId); } catch {}
  }

  return { merged: true, oldNodeId, newNodeId, reason };
}
