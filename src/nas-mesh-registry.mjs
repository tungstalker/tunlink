/**
 * Control-plane Virtual NAS Volume Registry for TunLink Mesh.
 *
 * Aggregates advertised volumes across local + remote nodes, persists the last-known
 * remote snapshot to disk (surviving sleep / dual-boot / restarts), enforces heartbeat
 * timeouts, and marks offline volumes cleanly without blocking online volumes.
 */

import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from './atomic-fs.mjs';

export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 90_000;

function toNonNegNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function toIsoString(value, fallbackMs) {
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return new Date(value).toISOString();
  }
  return new Date(fallbackMs).toISOString();
}

export function normalizeVolumeRecord(raw = {}, defaults = {}) {
  const nowMs = Number(defaults.nowMs || Date.now());
  const nodeId = String(raw.node_id || raw.nodeId || defaults.node_id || '').trim();
  const volumeId = String(raw.volume_id || raw.volumeId || raw.slug || raw.id || '').trim();
  if (!nodeId || !volumeId) return null;

  const accessRaw = String(raw.access_mode || raw.accessMode || (raw.readOnly ? 'ro' : defaults.access_mode || 'rw')).toLowerCase();
  const accessMode = accessRaw === 'ro' || accessRaw === 'readonly' || accessRaw === 'read-only' ? 'ro' : 'rw';

  const protocolsRaw = Array.isArray(raw.protocols) ? raw.protocols : ['webdav', 'http'];
  const protocols = [...new Set(protocolsRaw.map((p) => String(p || '').toLowerCase()).filter(Boolean))];
  if (protocols.length === 0) protocols.push('webdav', 'http');

  const statusRaw = String(raw.status || defaults.status || 'online').toLowerCase();
  const status = statusRaw === 'offline' ? 'offline' : 'online';

  const port = Number(raw.port || defaults.port || 48790);
  const safePort = Number.isInteger(port) && port > 0 && port <= 65535 ? port : 48790;
  const httpPort = Number(raw.http_port || raw.httpPort || defaults.http_port || 48788);
  const safeHttpPort = Number.isInteger(httpPort) && httpPort > 0 && httpPort <= 65535 ? httpPort : 48788;

  return {
    node_id: nodeId,
    volume_id: volumeId,
    label: String(raw.label || raw.name || volumeId).trim().slice(0, 120),
    share_path: String(raw.share_path || raw.rootPath || '').trim(),
    fs_type: String(raw.fs_type || raw.fsType || raw.fileSystem || 'unknown').trim() || 'unknown',
    total_bytes: toNonNegNumber(raw.total_bytes ?? raw.totalBytes, 0),
    free_bytes: toNonNegNumber(raw.free_bytes ?? raw.freeBytes, 0),
    access_mode: accessMode,
    protocols,
    mesh_ip: String(raw.mesh_ip || raw.meshIp || defaults.mesh_ip || '').trim(),
    lan_ip: String(raw.lan_ip || raw.lanIp || defaults.lan_ip || '').trim(),
    http_port: safeHttpPort,
    port: safePort,
    status,
    last_seen: toIsoString(raw.last_seen || raw.lastSeen || defaults.last_seen, nowMs),
    node_name: String(raw.node_name || raw.nodeName || defaults.node_name || nodeId).trim(),
    os_disk_warning: Boolean(raw.os_disk_warning ?? raw.isOsDisk ?? false),
    os_name: String(raw.os_name || raw.osName || '').trim()
  };
}

export class NasMeshRegistry {
  constructor({
    dataDir = '',
    heartbeatTimeoutMs = DEFAULT_HEARTBEAT_TIMEOUT_MS,
    getSelfNodeId = () => '',
    getSelfVolumes = () => [],
    nowFn = () => Date.now()
  } = {}) {
    this.dataDir = String(dataDir || '').trim();
    this.cacheFile = this.dataDir ? path.join(this.dataDir, 'nas-mesh-volumes-cache.json') : '';
    this.heartbeatTimeoutMs = Number.isFinite(Number(heartbeatTimeoutMs)) && Number(heartbeatTimeoutMs) > 0
      ? Number(heartbeatTimeoutMs)
      : DEFAULT_HEARTBEAT_TIMEOUT_MS;
    this.getSelfNodeId = getSelfNodeId;
    this.getSelfVolumes = getSelfVolumes;
    this.nowFn = nowFn;
    // Map<nodeId, { volumes: Array<volume>, lastSeenMs: number, online: boolean, nodeName: string, meshIp: string, offlineReason: string }>
    this.peerCache = new Map();
    this._loadCache();
  }

  _loadCache() {
    if (!this.cacheFile) return;
    try {
      if (!fs.existsSync(this.cacheFile)) return;
      const raw = fs.readFileSync(this.cacheFile, 'utf8');
      const parsed = JSON.parse(raw || '{}');
      const entries = parsed?.peers && typeof parsed.peers === 'object' ? parsed.peers : {};
      for (const [nodeId, entry] of Object.entries(entries)) {
        if (!nodeId || !entry || !Array.isArray(entry.volumes)) continue;
        const volumes = entry.volumes
          .map((v) => normalizeVolumeRecord(v, { node_id: nodeId, status: 'offline', nowMs: this.nowFn() }))
          .filter(Boolean)
          .map((v) => ({ ...v, status: 'offline' }));
        this.peerCache.set(nodeId, {
          volumes,
          lastSeenMs: Number(entry.lastSeenMs || 0),
          online: false,
          nodeName: String(entry.nodeName || nodeId),
          meshIp: String(entry.meshIp || ''),
          offlineReason: String(entry.offlineReason || 'LOADED_FROM_CACHE')
        });
      }
    } catch {
      // Corrupt cache must never block startup
    }
  }

  _persistCache() {
    if (!this.cacheFile) return;
    try {
      const peers = {};
      for (const [nodeId, entry] of this.peerCache.entries()) {
        peers[nodeId] = {
          nodeName: entry.nodeName || nodeId,
          meshIp: entry.meshIp || '',
          lastSeenMs: Number(entry.lastSeenMs || 0),
          offlineReason: entry.offlineReason || '',
          volumes: entry.volumes || []
        };
      }
      atomicWriteFileSync(this.cacheFile, JSON.stringify({ version: 1, updatedAt: new Date(this.nowFn()).toISOString(), peers }, null, 2), 'utf8');
    } catch {
      // Best-effort cache persistence
    }
  }

  ingestPeerVolumes(nodeId, volumes = [], meta = {}) {
    const cleanNodeId = String(nodeId || '').trim();
    if (!cleanNodeId) return 0;
    const selfId = String(this.getSelfNodeId ? this.getSelfNodeId() : '').trim();
    if (selfId && cleanNodeId === selfId) return 0;

    const nowMs = this.nowFn();
    const isOnline = meta.online !== false;
    const meshIp = String(meta.meshIp || '').trim();
    const lanIp = String(meta.lanIp || '').trim();
    const httpPort = Number(meta.httpPort || 48788);
    const nodeName = String(meta.nodeName || cleanNodeId).trim();
    const incomingList = Array.isArray(volumes) ? volumes : [];

    const prev = this.peerCache.get(cleanNodeId);
    const normalized = incomingList
      .map((v) => normalizeVolumeRecord(v, {
        node_id: cleanNodeId,
        node_name: nodeName,
        mesh_ip: meshIp || v?.mesh_ip || '',
        lan_ip: lanIp || v?.lan_ip || '',
        http_port: v?.http_port || httpPort || 48788,
        status: isOnline ? 'online' : 'offline',
        last_seen: isOnline ? new Date(nowMs).toISOString() : (prev?.lastSeenMs ? new Date(prev.lastSeenMs).toISOString() : new Date(nowMs).toISOString()),
        nowMs
      }))
      .filter(Boolean);

    const lastSeenMs = isOnline
      ? Number(meta.lastSeenMs || nowMs)
      : Number(prev?.lastSeenMs || meta.lastSeenMs || nowMs);

    const changed = JSON.stringify(prev?.volumes?.map((v) => `${v.volume_id}:${v.access_mode}:${v.mesh_ip}:${v.lan_ip}:${v.http_port}:${v.port}:${v.share_path}`))
      !== JSON.stringify(normalized.map((v) => `${v.volume_id}:${v.access_mode}:${v.mesh_ip}:${v.lan_ip}:${v.http_port}:${v.port}:${v.share_path}`));

    this.peerCache.set(cleanNodeId, {
      volumes: normalized,
      lastSeenMs,
      online: isOnline,
      nodeName,
      meshIp: meshIp || prev?.meshIp || '',
      lanIp: lanIp || prev?.lanIp || '',
      httpPort: httpPort || prev?.httpPort || 48788,
      offlineReason: isOnline ? '' : String(meta.offlineReason || 'OFFLINE')
    });

    if (changed || !prev) {
      this._persistCache();
    }
    return normalized.length;
  }

  markNodeOffline(nodeId, reason = 'DISCONNECTED') {
    const cleanNodeId = String(nodeId || '').trim();
    if (!cleanNodeId) return false;
    const entry = this.peerCache.get(cleanNodeId);
    if (!entry) return false;
    entry.online = false;
    entry.offlineReason = String(reason || 'DISCONNECTED');
    entry.volumes = (entry.volumes || []).map((v) => ({ ...v, status: 'offline' }));
    this._persistCache();
    return true;
  }

  listVolumes({ nodes = [], includeOffline = true } = {}) {
    const nowMs = this.nowFn();
    const selfId = String(this.getSelfNodeId ? this.getSelfNodeId() : '').trim();
    const volumes = [];
    const onlineNodes = new Set();
    const offlineNodes = new Set();
    const seenNodeIds = new Set();

    // 1. Local self volumes
    const rawSelf = typeof this.getSelfVolumes === 'function' ? (this.getSelfVolumes() || []) : [];
    for (const rv of rawSelf) {
      const norm = normalizeVolumeRecord(rv, {
        node_id: selfId || rv?.node_id || 'self',
        status: rv?.status === 'offline' ? 'offline' : 'online',
        last_seen: new Date(nowMs).toISOString(),
        nowMs
      });
      if (!norm) continue;
      if (norm.status === 'online') onlineNodes.add(norm.node_id);
      else offlineNodes.add(norm.node_id);
      if (includeOffline || norm.status === 'online') volumes.push(norm);
    }

    // 2. Refresh cache from live `nodes` list (non-blocking snapshot)
    if (Array.isArray(nodes)) {
      for (const n of nodes) {
        if (!n || n.isSelf) continue;
        const nid = String(n.nodeId || n.node_id || '').trim();
        if (!nid || (selfId && nid === selfId)) continue;
        seenNodeIds.add(nid);

        const peerOnline = Boolean(n.online);
        const peerMeshIp = String(n.tailscaleIp || n.tailscale?.selfIp || n.meshIp || '').trim();
        const peerLanIp = String(n.lanIp || '').trim();
        const peerHttpPort = Number(n.httpPort || 48788);
        const peerLastSyncMs = Number(n.lastSync || 0);

        if (peerOnline && Array.isArray(n.nasVolumes)) {
          this.ingestPeerVolumes(nid, n.nasVolumes, {
            online: true,
            meshIp: peerMeshIp,
            lanIp: peerLanIp,
            httpPort: peerHttpPort,
            nodeName: n.nodeName || nid,
            lastSeenMs: peerLastSyncMs > 0 ? peerLastSyncMs : nowMs
          });
        } else if (!peerOnline) {
          this.markNodeOffline(nid, n.offlineReason || 'NODE_OFFLINE');
        }
      }
    }

    // 3. Emit cached remote volumes with heartbeat timeout enforcement
    for (const [nid, entry] of this.peerCache.entries()) {
      if (selfId && nid === selfId) continue;
      const ageMs = entry.lastSeenMs > 0 ? nowMs - entry.lastSeenMs : Number.POSITIVE_INFINITY;
      const timedOut = ageMs > this.heartbeatTimeoutMs;
      const effectiveOnline = Boolean(entry.online && !timedOut);

      for (const v of entry.volumes || []) {
        const status = effectiveOnline && v.status !== 'offline' ? 'online' : 'offline';
        const record = {
          ...v,
          mesh_ip: v.mesh_ip || entry.meshIp || '',
          lan_ip: v.lan_ip || entry.lanIp || '',
          http_port: v.http_port || entry.httpPort || 48788,
          node_name: v.node_name || entry.nodeName || nid,
          status,
          last_seen: entry.lastSeenMs > 0 ? new Date(entry.lastSeenMs).toISOString() : v.last_seen
        };
        if (status === 'online') onlineNodes.add(nid);
        else offlineNodes.add(nid);
        if (includeOffline || status === 'online') {
          volumes.push(record);
        }
      }
    }

    // Ensure nodes reported online aren't double-counted in offlineNodes
    for (const nid of onlineNodes) offlineNodes.delete(nid);

    volumes.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'online' ? -1 : 1;
      if (a.node_id !== b.node_id) return a.node_id.localeCompare(b.node_id);
      return a.volume_id.localeCompare(b.volume_id);
    });

    const onlineCount = volumes.filter((v) => v.status === 'online').length;
    const offlineCount = volumes.length - onlineCount;
    return {
      volumes,
      summary: {
        total: volumes.length,
        online: onlineCount,
        offline: offlineCount,
        nodesOnline: onlineNodes.size,
        nodesOffline: offlineNodes.size
      }
    };
  }

  findVolume(nodeId, volumeId, { nodes = [] } = {}) {
    const cleanNode = String(nodeId || '').trim();
    const cleanVol = String(volumeId || '').trim();
    if (!cleanNode || !cleanVol) return null;
    const { volumes } = this.listVolumes({ nodes, includeOffline: true });
    return volumes.find((v) => v.node_id === cleanNode && v.volume_id === cleanVol) || null;
  }

  isVolumeOnline(nodeId, volumeId, { nodes = [] } = {}) {
    const vol = this.findVolume(nodeId, volumeId, { nodes });
    return Boolean(vol && vol.status === 'online');
  }

  isNodeOnline(nodeId, { nodes = [] } = {}) {
    const cleanNode = String(nodeId || '').trim();
    if (!cleanNode) return false;
    const selfId = String(this.getSelfNodeId ? this.getSelfNodeId() : '').trim();
    if (selfId && cleanNode === selfId) return true;
    if (Array.isArray(nodes)) {
      const match = nodes.find((n) => n && (n.nodeId === cleanNode || n.node_id === cleanNode));
      if (match) return Boolean(match.online);
    }
    const { volumes } = this.listVolumes({ nodes, includeOffline: false });
    return volumes.some((v) => v.node_id === cleanNode && v.status === 'online');
  }

  assertWriteAllowed(volume) {
    if (!volume) {
      const err = new Error('NAS volume not found.');
      err.code = 'NAS_NOT_FOUND';
      err.statusCode = 404;
      throw err;
    }
    if (volume.access_mode === 'ro') {
      const err = new Error(`NAS volume "${volume.volume_id}" is read-only.`);
      err.code = 'NAS_READ_ONLY';
      err.statusCode = 403;
      throw err;
    }
    return true;
  }
}
