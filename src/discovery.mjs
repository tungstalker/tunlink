import dgram from 'node:dgram';
import crypto from 'node:crypto';
import { computeNonceProof, verifySecret } from './pairing.mjs';

export class MeshDiscovery {
  constructor(getConfig, getLocalBeacon, onConfigChanged) {
    this.getConfig = getConfig;
    this.getLocalBeacon = getLocalBeacon;
    this.onConfigChanged = onConfigChanged;
    this.discovered = new Map(); // nodeId -> { nodeId, nodeName, platform, arch, lanIp, httpPort, lastSeen, source }
    this.trustedProfiles = new Map(); // nodeId -> { ...fullProfile, online, lastSync }
    this.socket = null;
    this.broadcastTimer = null;
    this.pollTimer = null;
    this.pruneTimer = null;
  }

  isBlocked(nodeId) {
    const cfg = this.getConfig();
    return (cfg.blockedPeers || []).some((b) => b.nodeId === nodeId);
  }

  start() {
    const cfg = this.getConfig();
    const discoveryPort = cfg.discoveryPort || 48787;

    this.socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    this.socket.on('error', (err) => {
      console.warn('[TunLink Discovery] UDP warning:', err.message);
    });

    this.socket.on('message', (msg, rinfo) => {
      try {
        const packet = JSON.parse(msg.toString('utf8'));
        if (!packet || packet.type !== 'TUNLINK_HELLO_V2' || !packet.nodeId) return;
        const currentCfg = this.getConfig();
        if (packet.nodeId === currentCfg.nodeId) return;
        if (this.isBlocked(packet.nodeId)) return;

        const peerIp = rinfo.address && rinfo.address !== '0.0.0.0' ? rinfo.address : packet.lanIp;
        this.discovered.set(packet.nodeId, {
          nodeId: packet.nodeId,
          nodeName: packet.nodeName || packet.nodeId,
          platform: packet.platform || 'unknown',
          arch: packet.arch || '',
          lanIp: peerIp,
          httpPort: Number(packet.httpPort) || 48788,
          lastSeen: Date.now(),
          source: 'lan-auto'
        });
      } catch {
        // Ignore malformed packets
      }
    });

    this.socket.bind(discoveryPort, () => {
      try {
        this.socket.setBroadcast(true);
      } catch {
        // ignore
      }
      this.broadcastOnce();
    });

    this.broadcastTimer = setInterval(() => this.broadcastOnce(), 3000);
    this.pollTimer = setInterval(() => this.syncAll(), 4000);
    this.pruneTimer = setInterval(() => this.pruneStale(), 5000);
    this.syncAll();
  }

  broadcastOnce() {
    if (!this.socket) return;
    try {
      const cfg = this.getConfig();
      const beacon = this.getLocalBeacon();
      const packet = JSON.stringify({
        type: 'TUNLINK_HELLO_V2',
        ...beacon
      });
      const buf = Buffer.from(packet, 'utf8');
      const port = cfg.discoveryPort || 48787;
      this.socket.send(buf, 0, buf.length, port, '255.255.255.255', () => {});
    } catch {
      // ignore transient network errors
    }
  }

  async syncAll() {
    await Promise.all([this.pollTrustedPeers(), this.pollManualPeers()]);
  }

  async probePeerProfile(ip, port, peer, selfNodeId) {
    const nonce = crypto.randomBytes(16).toString('hex');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch(`http://${ip}:${port}/api/node/profile?nonce=${nonce}`, {
        headers: {
          'X-TunLink-Node': selfNodeId,
          Authorization: `Bearer ${peer.sharedSecret}`
        },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (res.status === 401) {
        let data = {};
        try { data = await res.json(); } catch {}
        return { status: 'unpaired', code: data.code || 'UNAUTHORIZED' };
      }
      if (!res.ok) return { status: 'error' };
      const proof = res.headers.get('x-tunlink-proof') || '';
      const expectedProof = computeNonceProof(peer.sharedSecret, nonce);
      if (!verifySecret(proof, expectedProof)) {
        return { status: 'invalid-proof' };
      }
      const profile = await res.json();
      return { status: 'ok', profile };
    } catch {
      clearTimeout(timer);
      return { status: 'offline' };
    }
  }

  async pollTrustedPeers() {
    const cfg = this.getConfig();
    const trusted = cfg.trustedPeers || {};
    let configDirty = false;

    for (const [peerId, peer] of Object.entries(trusted)) {
      if (this.isBlocked(peerId)) continue;

      // Try known IP first; if LAN discovery advertises a different IP, try that as fallback
      const discovered = this.discovered.get(peerId);
      const candidates = [{ ip: peer.lanIp, port: peer.httpPort }];
      if (discovered && (discovered.lanIp !== peer.lanIp || discovered.httpPort !== peer.httpPort)) {
        candidates.push({ ip: discovered.lanIp, port: discovered.httpPort });
      }

      let synced = false;
      for (const cand of candidates) {
        if (!cand.ip) continue;
        const result = await this.probePeerProfile(cand.ip, cand.port, peer, cfg.nodeId);

        if (result.status === 'unpaired' && result.code === 'UNPAIRED') {
          // Remote peer explicitly unpaired us while we were offline
          delete cfg.trustedPeers[peerId];
          this.trustedProfiles.delete(peerId);
          configDirty = true;
          synced = true;
          break;
        }

        if (result.status === 'ok' && result.profile) {
          const prof = result.profile;
          if (peer.lanIp !== cand.ip || peer.httpPort !== cand.port || peer.nodeName !== prof.nodeName) {
            peer.lanIp = cand.ip;
            peer.httpPort = cand.port;
            peer.nodeName = prof.nodeName || peer.nodeName;
            peer.platform = prof.platform || peer.platform;
            configDirty = true;
          }
          this.trustedProfiles.set(peerId, {
            ...prof,
            lanIp: cand.ip,
            httpPort: cand.port,
            paired: true,
            pairedAt: peer.pairedAt,
            online: true,
            lastSync: Date.now(),
            source: discovered ? 'lan-paired' : 'paired'
          });
          synced = true;
          break;
        }
      }

      if (!synced) {
        const prev = this.trustedProfiles.get(peerId);
        this.trustedProfiles.set(peerId, {
          ...(prev || {}),
          nodeId: peer.nodeId,
          nodeName: peer.nodeName,
          platform: peer.platform || prev?.platform || 'unknown',
          lanIp: peer.lanIp,
          httpPort: peer.httpPort,
          paired: true,
          pairedAt: peer.pairedAt,
          online: false,
          projects: prev?.projects || [],
          ollama: prev?.ollama || { available: false, models: [] },
          gpu: prev?.gpu || { name: 'Offline', vramGb: 0 },
          ram: prev?.ram || { totalGb: 0, freeGb: 0 },
          source: 'offline'
        });
      }
    }

    // Remove profiles of peers no longer trusted
    for (const id of this.trustedProfiles.keys()) {
      if (!cfg.trustedPeers[id]) this.trustedProfiles.delete(id);
    }

    if (configDirty && typeof this.onConfigChanged === 'function') {
      this.onConfigChanged();
    }
  }

  async probeManualUrl(rawUrl) {
    const cfg = this.getConfig();
    const base = rawUrl.trim().replace(/\/+$/, '');
    const parsed = new URL(base);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch(`${base}/api/pair/info`, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return null;
      const info = await res.json();
      if (!info.nodeId || info.nodeId === cfg.nodeId) return null;
      if (this.isBlocked(info.nodeId)) return null;

      const entry = {
        nodeId: info.nodeId,
        nodeName: info.nodeName || info.nodeId,
        platform: info.platform || 'unknown',
        arch: info.arch || '',
        lanIp: parsed.hostname,
        httpPort: Number(parsed.port) || info.httpPort || 48788,
        lastSeen: Date.now(),
        source: 'manual-ip'
      };
      this.discovered.set(info.nodeId, entry);
      return entry;
    } catch {
      clearTimeout(timer);
      return null;
    }
  }

  async pollManualPeers() {
    const cfg = this.getConfig();
    for (const rawUrl of cfg.manualPeers || []) {
      await this.probeManualUrl(rawUrl);
    }
  }

  pruneStale() {
    const now = Date.now();
    for (const [id, peer] of this.discovered.entries()) {
      if (now - peer.lastSeen > 18000 || this.isBlocked(id)) {
        this.discovered.delete(id);
      }
    }
  }

  removeNode(nodeId) {
    this.trustedProfiles.delete(nodeId);
    if (this.isBlocked(nodeId)) {
      this.discovered.delete(nodeId);
    }
  }

  getTrustedNodes() {
    const cfg = this.getConfig();
    return Object.keys(cfg.trustedPeers || {})
      .filter((id) => !this.isBlocked(id))
      .map((id) => {
        const cached = this.trustedProfiles.get(id);
        const peer = cfg.trustedPeers[id];
        if (cached) return cached;
        return {
          nodeId: peer.nodeId,
          nodeName: peer.nodeName,
          platform: peer.platform || 'unknown',
          lanIp: peer.lanIp,
          httpPort: peer.httpPort,
          paired: true,
          pairedAt: peer.pairedAt,
          online: false,
          projects: [],
          ollama: { available: false, models: [] },
          gpu: { name: 'Đang kết nối...', vramGb: 0 },
          ram: { totalGb: 0, freeGb: 0 },
          source: 'connecting'
        };
      });
  }

  getDiscoveredUnpaired() {
    const cfg = this.getConfig();
    const trusted = cfg.trustedPeers || {};
    return Array.from(this.discovered.values()).filter(
      (p) => !trusted[p.nodeId] && !this.isBlocked(p.nodeId)
    );
  }

  stop() {
    clearInterval(this.broadcastTimer);
    clearInterval(this.pollTimer);
    clearInterval(this.pruneTimer);
    if (this.socket) {
      try { this.socket.close(); } catch {}
    }
  }
}
