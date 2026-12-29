import dgram from 'node:dgram';
import crypto from 'node:crypto';
import { computeNonceProof, verifySecret } from './pairing.mjs';
import { normalizeEndpointUrl, isPrivateLanUrl } from './config.mjs';
import { adoptCanonicalNodeSlots, adoptSwarmNodeSlots } from './slots.mjs';
import { ensureSwarmState, reconcileJoinedHubSwarmState } from './swarm-membership.mjs';
import { reconcileDuplicatePeerByHardware, normalizeMacList } from './machine-identity.mjs';
import { syncSwarmKnownPeers } from './control-acl.mjs';

function safeNormalizeUrl(raw) {
  if (!raw) return '';
  try {
    return normalizeEndpointUrl(raw);
  } catch {
    return '';
  }
}

export class MeshDiscovery {
  constructor(getConfig, getLocalBeacon, onConfigChanged, agentTunnel = null, options = {}) {
    this.getConfig = getConfig;
    this.getLocalBeacon = getLocalBeacon;
    this.onConfigChanged = onConfigChanged;
    this.agentTunnel = agentTunnel;
    this.onPeerProfileUpdated = typeof options?.onPeerProfileUpdated === 'function' ? options.onPeerProfileUpdated : null;
    this.onPeerOffline = typeof options?.onPeerOffline === 'function' ? options.onPeerOffline : null;
    this.discovered = new Map(); // nodeId -> { nodeId, nodeName, platform, arch, lanIp, httpPort, endpointUrl, publicUrl, lastSeen, source }
    this.trustedProfiles = new Map(); // nodeId -> { ...fullProfile, activeUrl, routeType, online, lastSync }
    this.unpairedStrikes = new Map(); // nodeId -> consecutive 401 UNPAIRED count
    this.offlineStrikes = new Map(); // nodeId -> consecutive unreachable poll count
    this.pollInFlight = false;
    this.socket = null;
    this.broadcastTimer = null;
    this.pollTimer = null;
    this.pruneTimer = null;
  }

  buildOfflineProfile(peerId, peer = {}, prev = null, reason = 'UNREACHABLE', conflictNodeId = '') {
    const cleanEco = Array.isArray(prev?.ecosystemSummary)
      ? prev.ecosystemSummary.map((b) => (b ? { ...b, running: false, gatewayOnline: false } : b))
      : [];
    return {
      ...(prev || {}),
      nodeId: peer?.nodeId || prev?.nodeId || peerId,
      nodeName: peer?.nodeName || prev?.nodeName || peerId,
      version: peer?.version || prev?.version || '',
      defaultName: peer?.defaultName || prev?.defaultName || '',
      platform: peer?.platform || prev?.platform || 'unknown',
      lanIp: peer?.lanIp || '',
      httpPort: peer?.httpPort || 48788,
      macAddress: peer?.macAddress || prev?.macAddress || '',
      macAddresses: peer?.macAddresses || prev?.macAddresses || (peer?.macAddress ? [peer.macAddress] : []),
      broadcastIp: peer?.broadcastIp || prev?.broadcastIp || '',
      lanUrl: peer?.lanUrl || '',
      remoteUrl: peer?.remoteUrl || '',
      activeUrl: peer?.remoteUrl || peer?.lanUrl || '',
      routeType: 'offline',
      paired: true,
      pairedAt: peer?.pairedAt || prev?.pairedAt || null,
      online: false,
      reconnecting: false,
      busy: false,
      currentTask: null,
      telemetry: null,
      offlineReason: reason,
      conflictNodeId: conflictNodeId || '',
      projects: prev?.projects || [],
      ollama: {
        ...(prev?.ollama || {}),
        available: false,
        busy: false,
        models: Array.isArray(prev?.ollama?.models) ? prev.ollama.models : [],
        loadedModels: []
      },
      strata: {
        ...(prev?.strata || {}),
        available: false,
        starting: false,
        activeModel: '',
        models: Array.isArray(prev?.strata?.models) ? prev.strata.models : []
      },
      magnitude: {
        ...(prev?.magnitude || {}),
        available: false,
        starting: false,
        activeModel: '',
        models: Array.isArray(prev?.magnitude?.models) ? prev.magnitude.models : []
      },
      basalt: {
        ...(prev?.basalt || {}),
        available: false,
        starting: false,
        activeModel: '',
        models: Array.isArray(prev?.basalt?.models) ? prev.basalt.models : []
      },
      ecosystemSummary: cleanEco,
      agents: prev?.agents || {},
      clis: prev?.clis || [],
      gpu: prev?.gpu || { name: 'Offline', vramGb: 0 },
      ram: prev?.ram || { totalGb: 0, freeGb: 0 },
      source: 'offline'
    };
  }

  markPeerOffline(peerId, reason = 'DISCONNECTED') {
    if (!peerId) return false;
    const cfg = this.getConfig ? this.getConfig() : {};
    const peer = cfg?.trustedPeers?.[peerId];
    const prev = this.trustedProfiles.get(peerId) || null;
    this.offlineStrikes.delete(peerId);
    if (!peer && !prev) return false;
    this.trustedProfiles.set(peerId, this.buildOfflineProfile(peerId, peer || {}, prev, reason));
    if (this.onPeerOffline) {
      try { this.onPeerOffline(peerId, reason); } catch {}
    }
    return true;
  }

  isBlocked(nodeId) {
    const cfg = this.getConfig();
    return (cfg.blockedPeers || []).some((b) => b.nodeId === nodeId);
  }

  start() {
    const cfg = this.getConfig();
    const discoveryPort = cfg.discoveryPort || 48787;

    if (cfg.enableLanBroadcast === true) {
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
          const port = Number(packet.httpPort) || 48788;
          const lanUrl = `http://${peerIp}:${port}`;
          this.discovered.set(packet.nodeId, {
            nodeId: packet.nodeId,
            nodeName: packet.nodeName || packet.nodeId,
            platform: packet.platform || 'unknown',
            arch: packet.arch || '',
            lanIp: peerIp,
            httpPort: port,
            endpointUrl: lanUrl,
            publicUrl: packet.publicUrl || '',
            macAddress: packet.macAddress || '',
            macAddresses: Array.isArray(packet.macAddresses) ? packet.macAddresses : (packet.macAddress ? [packet.macAddress] : []),
            broadcastIp: packet.broadcastIp || '',
            lastSeen: Date.now(),
            source: 'lan-auto'
          });

          // Also backfill saved MAC for already-trusted peers whenever their LAN beacon arrives!
          const trustedPeer = currentCfg.trustedPeers?.[packet.nodeId];
          if (trustedPeer && packet.macAddress) {
            let dirty = false;
            if (!trustedPeer.macAddress) {
              trustedPeer.macAddress = packet.macAddress;
              dirty = true;
            }
            if (packet.broadcastIp && !trustedPeer.broadcastIp) {
              trustedPeer.broadcastIp = packet.broadcastIp;
              dirty = true;
            }
            const mergedMacs = Array.from(new Set([
              ...(Array.isArray(trustedPeer.macAddresses) ? trustedPeer.macAddresses : []),
              ...(trustedPeer.macAddress ? [trustedPeer.macAddress] : []),
              ...(Array.isArray(packet.macAddresses) ? packet.macAddresses : []),
              packet.macAddress
            ].filter(Boolean)));
            if (mergedMacs.length > (trustedPeer.macAddresses?.length || 0)) {
              trustedPeer.macAddresses = mergedMacs;
              dirty = true;
            }
            if (dirty && typeof this.onConfigChanged === 'function') {
              this.onConfigChanged();
            }
          }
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
    }

    this.pollTimer = setInterval(() => this.syncAll(), 4500);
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
    if (this._syncInFlight) return this._syncInFlight;
    this._syncInFlight = (async () => {
      try {
        await Promise.allSettled([this.pollTrustedPeers(), this.pollManualPeers()]);
      } finally {
        this._syncInFlight = null;
      }
    })();
    return this._syncInFlight;
  }

  async probePeerProfile(baseUrl, peer, selfNodeId, timeoutMs = 3000) {
    const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
    if (!cleanBase || !peer?.sharedSecret) return { status: 'offline' };

    const nonce = crypto.randomBytes(16).toString('hex');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${cleanBase}/api/node/profile?nonce=${nonce}`, {
        headers: {
          'X-TunLink-Node': selfNodeId,
          Authorization: `Bearer ${peer.sharedSecret}`
        },
        signal: controller.signal
      });
      if (res.status === 401) {
        let data = {};
        try { data = await res.json(); } catch {}
        const responderNodeId = String(data.responderNodeId || '').trim();
        if (data.code === 'SELF_LOOPBACK' || (responderNodeId && responderNodeId === selfNodeId)) {
          return { status: 'self-loopback', responderNodeId };
        }
        if (responderNodeId && peer?.nodeId && responderNodeId !== peer.nodeId) {
          return { status: 'wrong-peer', responderNodeId };
        }
        return { status: 'unpaired', code: data.code || 'UNAUTHORIZED', responderNodeId };
      }
      if (!res.ok) {
        await res.body?.cancel?.().catch(() => {});
        return { status: 'error' };
      }
      const proof = res.headers.get('x-tunlink-proof') || '';
      const expectedProof = computeNonceProof(peer.sharedSecret, nonce);
      if (!verifySecret(proof, expectedProof)) {
        await res.body?.cancel?.().catch(() => {});
        return { status: 'invalid-proof' };
      }
      const profile = await res.json();
      return { status: 'ok', profile };
    } catch {
      return { status: 'offline' };
    } finally {
      clearTimeout(timer);
    }
  }

  async pollTrustedPeers() {
    if (this.pollInFlight) return;
    this.pollInFlight = true;
    try {
      const cfg = this.getConfig();
      const trusted = cfg.trustedPeers || {};
      const entries = Object.entries(trusted).filter(([peerId]) => !this.isBlocked(peerId));
      const results = await Promise.allSettled(
        entries.map(([peerId, peer]) => this.pollSinglePeer(peerId, peer, cfg))
      );
      let configDirty = false;
      for (const r of results) {
        if (r.status === 'fulfilled' && r.value === true) configDirty = true;
      }

      for (const id of this.trustedProfiles.keys()) {
        if (!cfg.trustedPeers?.[id]) this.trustedProfiles.delete(id);
      }

      if (configDirty && typeof this.onConfigChanged === 'function') {
        this.onConfigChanged();
      }
    } finally {
      this.pollInFlight = false;
    }
  }

  async pollSinglePeer(peerId, peer, cfg) {
    let configDirty = false;

    if (peer.deviceType === 'browser') {
      const lastHb = Number(peer.lastHeartbeatAt || 0);
      const isOnline = lastHb > 0 && (Date.now() - lastHb) < 90000;
      const prev = this.trustedProfiles.get(peerId);
      this.trustedProfiles.set(peerId, {
        ...(prev || {}),
        nodeId: peer.nodeId,
        nodeName: peer.nodeName || peer.nodeId,
        defaultName: peer.defaultName || peer.nodeName || '',
        platform: peer.platform || 'web',
        deviceType: 'browser',
        arch: peer.arch || 'browser',
        lanIp: peer.lanIp || '',
        httpPort: 0,
        lanUrl: '',
        remoteUrl: '',
        activeUrl: `browser://${peerId}`,
        routeType: isOnline ? 'browser' : 'offline',
        paired: true,
        pairedAt: peer.pairedAt,
        online: isOnline,
        busy: false,
        lastSync: lastHb || Date.now(),
        projects: [],
        ollama: { available: false, models: [], loadedModels: [] },
        gpu: { name: 'Web Browser Node', vramGb: 0 },
        ram: { totalGb: 0, freeGb: 0 },
        source: isOnline ? 'browser-node' : 'offline'
      });
      return false;
    }

      const discovered = this.discovered.get(peerId);
      const candidates = [];
      const seen = new Set();

      const addCand = (url, routeType, timeoutMs) => {
        const clean = String(url || '').replace(/\/+$/, '');
        if (!clean || seen.has(clean)) return;
        seen.add(clean);
        candidates.push({ url: clean, routeType, timeoutMs });
      };

      // Priority 1: Live LAN discovery URL (fastest, gigabit LAN)
      if (discovered?.endpointUrl) addCand(discovered.endpointUrl, 'lan', 3500);
      // Priority 2: Stored LAN URL
      const storedLan = peer.lanUrl || (peer.lanIp ? `http://${peer.lanIp}:${peer.httpPort || 48788}` : '');
      if (storedLan) addCand(storedLan, isPrivateLanUrl(storedLan) ? 'lan' : 'remote', 3500);
      // Priority 3: Tailscale WireGuard VPN Mesh IP (encrypted direct P2P across Internet!)
      if (peer.tailscaleIp) addCand(`http://${peer.tailscaleIp}:${peer.httpPort || 48788}`, 'tailscale', 3500);
      // Priority 4: Stored Remote Custom Domain / Tunnel URL (works over Internet!)
      if (peer.remoteUrl) addCand(peer.remoteUrl, 'remote', 5000);
      // Priority 5: Public URL advertised in LAN beacon (if any)
      if (discovered?.publicUrl) addCand(discovered.publicUrl, 'remote', 5000);

      let synced = false;
      let wrongPeerResponder = '';
      for (const cand of candidates) {
        const result = await this.probePeerProfile(cand.url, peer, cfg.nodeId, cand.timeoutMs);

        if (result.status === 'self-loopback' || result.status === 'wrong-peer') {
          if (result.status === 'wrong-peer' && result.responderNodeId) {
            wrongPeerResponder = result.responderNodeId;
          }
          if (cand.routeType === 'remote' && peer.remoteUrl === cand.url) {
            peer.remoteUrl = '';
            configDirty = true;
          }
          continue;
        }

        if (result.status === 'unpaired' && result.code === 'UNPAIRED') {
          if (!result.responderNodeId && cand.routeType === 'remote') {
            continue;
          }
          if (this.agentTunnel && this.agentTunnel.hasSession(peerId)) {
            continue;
          }
          if (result.responderNodeId && result.responderNodeId !== peerId) {
            continue;
          }
          // Grace period: never auto-delete a freshly paired peer while the other side is still saving its config!
          const pairedAtMs = peer.pairedAt ? Date.parse(peer.pairedAt) : 0;
          const ageMs = pairedAtMs ? Date.now() - pairedAtMs : Infinity;
          if (ageMs < 45000) {
            // Keep trying until remote finishes saving
            continue;
          }
          const strikes = (this.unpairedStrikes.get(peerId) || 0) + 1;
          this.unpairedStrikes.set(peerId, strikes);
          if (strikes >= 3) {
            delete cfg.trustedPeers[peerId];
            this.trustedProfiles.delete(peerId);
            this.unpairedStrikes.delete(peerId);
            ensureSwarmState(cfg);
            configDirty = true;
            synced = true;
          }
          break;
        }

        if (result.status === 'ok' && result.profile) {
          this.unpairedStrikes.delete(peerId);
          this.offlineStrikes.delete(peerId);
          const prof = result.profile;
          const profLanUrl = prof.lanIp ? `http://${prof.lanIp}:${prof.httpPort || 48788}` : '';
          const profRemoteUrl = safeNormalizeUrl(prof.publicUrl);
          const selfPublicNorm = safeNormalizeUrl(cfg.publicUrl);
          const currentRemoteNorm = safeNormalizeUrl(peer.remoteUrl);
          const currentIsCustomDomain = Boolean(currentRemoteNorm && !currentRemoteNorm.includes('.trycloudflare.com'));
          const profIsQuickTunnel = Boolean(profRemoteUrl && profRemoteUrl.includes('.trycloudflare.com'));

          if (cand.routeType === 'lan' && peer.lanUrl !== cand.url) {
            peer.lanUrl = cand.url;
            try {
              const u = new URL(cand.url);
              peer.lanIp = u.hostname;
              peer.httpPort = Number(u.port) || 48788;
            } catch {}
            configDirty = true;
          } else if (profLanUrl && (!peer.lanUrl || String(peer.lanIp || '').startsWith('192.168.137.'))) {
            peer.lanUrl = profLanUrl;
            peer.lanIp = prof.lanIp;
            peer.httpPort = prof.httpPort || 48788;
            configDirty = true;
          }

          if (
            profRemoteUrl &&
            profRemoteUrl !== selfPublicNorm &&
            !(currentIsCustomDomain && profIsQuickTunnel) &&
            peer.remoteUrl !== profRemoteUrl
          ) {
            peer.remoteUrl = profRemoteUrl;
            configDirty = true;
          } else if (
            cand.routeType === 'remote' &&
            cand.url !== selfPublicNorm &&
            !cand.url.includes('.trycloudflare.com') &&
            peer.remoteUrl !== cand.url
          ) {
            peer.remoteUrl = cand.url;
            configDirty = true;
          }

          if (prof.nodeName && peer.nodeName !== prof.nodeName) {
            peer.nodeName = prof.nodeName;
            configDirty = true;
          }
          if (prof.defaultName && peer.defaultName !== prof.defaultName) {
            peer.defaultName = prof.defaultName;
            configDirty = true;
          }
          if (prof.platform && peer.platform !== prof.platform) {
            peer.platform = prof.platform;
            configDirty = true;
          }
          if (prof.machineId && peer.machineId !== prof.machineId) {
            peer.machineId = prof.machineId;
            configDirty = true;
          }
          if (prof.macAddress && peer.macAddress !== prof.macAddress) {
            peer.macAddress = prof.macAddress;
            configDirty = true;
          }
          const incomingMacs = normalizeMacList([
            ...(Array.isArray(peer.macAddresses) ? peer.macAddresses : []),
            ...(peer.macAddress ? [peer.macAddress] : []),
            ...(Array.isArray(prof.macAddresses) ? prof.macAddresses : []),
            ...(prof.macAddress ? [prof.macAddress] : [])
          ]);
          if (incomingMacs.length > (peer.macAddresses?.length || 0)) {
            peer.macAddresses = incomingMacs;
            configDirty = true;
          }
          const dedup = reconcileDuplicatePeerByHardware(
            cfg,
            peerId,
            {
              machineId: peer.machineId || prof.machineId || '',
              macAddresses: peer.macAddresses,
              platform: peer.platform,
              deviceType: peer.deviceType || prof.deviceType || ''
            },
            {
              isPeerActive: (id) => Boolean(this.trustedProfiles.get(id)?.online || this.agentTunnel?.hasSession(id)),
              onRemovedPeer: (oldId) => {
                this.trustedProfiles.delete(oldId);
                this.unpairedStrikes.delete(oldId);
                this.offlineStrikes.delete(oldId);
              }
            }
          );
          if (dedup.merged) {
            configDirty = true;
            console.log(`[TunLink Discovery] Đã tự gộp máy trùng phần cứng (${dedup.reason}): ${dedup.oldNodeId} -> ${dedup.newNodeId}`);
          }
          if (prof.broadcastIp && peer.broadcastIp !== prof.broadcastIp) {
            peer.broadcastIp = prof.broadcastIp;
            configDirty = true;
          }
          if (prof.tailscale?.selfIp && peer.tailscaleIp !== prof.tailscale.selfIp) {
            peer.tailscaleIp = prof.tailscale.selfIp;
            configDirty = true;
          }
          if (prof.rustdesk?.id && peer.rustdeskId !== prof.rustdesk.id) {
            peer.rustdeskId = prof.rustdesk.id;
            configDirty = true;
          }
          if (prof.crossdesk?.id && peer.crossdeskId !== prof.crossdesk.id) {
            peer.crossdeskId = prof.crossdesk.id;
            configDirty = true;
          }
          if (prof.crossdesk?.directPort && peer.crossdeskDirectPort !== prof.crossdesk.directPort) {
            peer.crossdeskDirectPort = prof.crossdesk.directPort;
            configDirty = true;
          }

          // Adopt canonical cluster /1 /2 /3 slot ordering ONLY per member Swarm from its Hub
          if (prof.nodeSlots && typeof prof.nodeSlots === 'object') {
            const peerIsAuthority = Boolean(prof.nodeSlotsAuthority);
            const peerUpdatedAt = Number(prof.nodeSlotsUpdatedAt || 0);
            const hasMultiSwarm = Boolean(cfg.swarms && typeof cfg.swarms === 'object' && Object.keys(cfg.swarms).length > 0);
            if (hasMultiSwarm) {
              for (const sw of Object.values(cfg.swarms)) {
                if (!sw || sw.role !== 'member' || sw.hubNodeId !== peerId) continue;
                const swUpdatedAt = Number(sw.nodeSlotsUpdatedAt || 0);
                if (peerIsAuthority || (peerUpdatedAt > 0 && peerUpdatedAt > swUpdatedAt)) {
                  const adopted = adoptSwarmNodeSlots(cfg, sw.swarmId, prof.nodeSlots, peerUpdatedAt, null);
                  if (adopted.changed) {
                    configDirty = true;
                  }
                }
              }
            } else {
              const localIsAuthority = Boolean(
                cfg.slotAuthority === true ||
                cfg.tunnelMode === 'config' ||
                cfg.tunnelMode === 'manual' ||
                (cfg.publicUrl && !String(cfg.publicUrl).includes('.trycloudflare.com'))
              );
              const localUpdatedAt = Number(cfg.nodeSlotsUpdatedAt || 0);
              if ((peerIsAuthority && !localIsAuthority) || (peerUpdatedAt > 0 && peerUpdatedAt > localUpdatedAt)) {
                const adopted = adoptCanonicalNodeSlots(cfg, prof.nodeSlots, peerUpdatedAt, null);
                if (adopted.changed) {
                  configDirty = true;
                }
              }
            }
          }

          if (syncSwarmKnownPeers(cfg, peerId, {
            swarmMembers: Array.isArray(prof.swarmMembers) ? prof.swarmMembers : null,
            nodeSlots: prof.nodeSlots && typeof prof.nodeSlots === 'object' ? prof.nodeSlots : null,
            nodeSlotsAuthority: Boolean(prof.nodeSlotsAuthority)
          })) {
            configDirty = true;
          }
          if (prof.nodeSlotsAuthority || (Array.isArray(prof.swarmMembers) && prof.swarmMembers.length > 0)) {
            const recRes = reconcileJoinedHubSwarmState(cfg, [{
              nodeId: peerId,
              nodeName: prof.nodeName || peer.nodeName || peerId,
              swarmName: prof.swarmName || '',
              nodeSlotsAuthority: Boolean(prof.nodeSlotsAuthority),
              publicUrl: prof.publicUrl || peer.remoteUrl || '',
              swarmMembers: Array.isArray(prof.swarmMembers) ? prof.swarmMembers : []
            }]);
            if (recRes.changed) {
              configDirty = true;
            }
          }
          if (prof.version && peer.version !== prof.version) {
            peer.version = prof.version;
            configDirty = true;
          }

          const mergedProfile = {
            ...prof,
            version: prof.version || peer.version || '',
            defaultName: prof.defaultName || peer.defaultName || '',
            macAddress: peer.macAddress || prof.macAddress || '',
            macAddresses: peer.macAddresses || prof.macAddresses || (peer.macAddress ? [peer.macAddress] : []),
            broadcastIp: peer.broadcastIp || prof.broadcastIp || '',
            tailscaleIp: peer.tailscaleIp || prof.tailscale?.selfIp || '',
            nasVolumes: Array.isArray(prof.nasVolumes) ? prof.nasVolumes : [],
            rustdeskId: peer.rustdeskId || prof.rustdesk?.id || '',
            crossdeskId: peer.crossdeskId || prof.crossdesk?.id || '',
            crossdeskDirectPort: peer.crossdeskDirectPort || prof.crossdesk?.directPort || 52888,
            lanUrl: peer.lanUrl || profLanUrl,
            remoteUrl: peer.remoteUrl || profRemoteUrl,
            activeUrl: cand.url,
            routeType: cand.routeType,
            paired: true,
            pairedAt: peer.pairedAt,
            online: true,
            reconnecting: false,
            offlineReason: '',
            conflictNodeId: '',
            lastSync: Date.now(),
            source: cand.routeType === 'tailscale' ? 'tailscale-vpn' : cand.routeType === 'remote' ? 'internet-domain' : 'lan-paired'
          };
          this.trustedProfiles.set(peerId, mergedProfile);
          if (this.onPeerProfileUpdated) {
            try { this.onPeerProfileUpdated(peerId, mergedProfile); } catch {}
          }
          synced = true;
          break;
        }
      }

      if (!synced) {
        // Fallback: Check if peer is actively connected via Reverse WebSocket Agent Tunnel (e.g. Android on 4G/NAT!)
        if (this.agentTunnel && this.agentTunnel.hasSession(peerId)) {
          this.offlineStrikes.delete(peerId);
          const wsProf = this.agentTunnel.getProfile(peerId) || {};
          if (wsProf.nodeName && peer.nodeName !== wsProf.nodeName) {
            peer.nodeName = wsProf.nodeName;
            configDirty = true;
          }
          if (wsProf.defaultName && peer.defaultName !== wsProf.defaultName) {
            peer.defaultName = wsProf.defaultName;
            configDirty = true;
          }
          if (wsProf.platform && peer.platform !== wsProf.platform) {
            peer.platform = wsProf.platform;
            configDirty = true;
          }
          if (wsProf.version && peer.version !== wsProf.version) {
            peer.version = wsProf.version;
            configDirty = true;
          }
          if (wsProf.machineId && peer.machineId !== wsProf.machineId) {
            peer.machineId = wsProf.machineId;
            configDirty = true;
          }
          const wsMacs = normalizeMacList([
            ...(Array.isArray(peer.macAddresses) ? peer.macAddresses : []),
            peer.macAddress,
            ...(Array.isArray(wsProf.macAddresses) ? wsProf.macAddresses : []),
            wsProf.macAddress
          ]);
          if (wsMacs.length > (peer.macAddresses?.length || 0)) {
            peer.macAddresses = wsMacs;
            if (!peer.macAddress) peer.macAddress = wsMacs[0];
            configDirty = true;
          }
          const wsDedup = reconcileDuplicatePeerByHardware(
            cfg,
            peerId,
            {
              machineId: peer.machineId || wsProf.machineId || '',
              macAddresses: peer.macAddresses,
              platform: peer.platform,
              deviceType: peer.deviceType || wsProf.deviceType || ''
            },
            {
              isPeerActive: (id) => Boolean(this.trustedProfiles.get(id)?.online || this.agentTunnel?.hasSession(id)),
              onRemovedPeer: (oldId) => {
                this.trustedProfiles.delete(oldId);
                this.unpairedStrikes.delete(oldId);
                this.offlineStrikes.delete(oldId);
              }
            }
          );
          if (wsDedup.merged) {
            configDirty = true;
          }
          if (wsProf.lanIp && peer.lanIp !== wsProf.lanIp) {
            peer.lanIp = wsProf.lanIp;
            peer.lanUrl = `http://${wsProf.lanIp}:${wsProf.httpPort || peer.httpPort || 48788}`;
            configDirty = true;
          }
          const resolvedPlatform = wsProf.platform || peer.platform || 'android';
          const isMobileWs = resolvedPlatform === 'android';
          const wsMergedProfile = {
            ...wsProf,
            version: wsProf.version || peer.version || '',
            nodeId: peer.nodeId,
            nodeName: wsProf.nodeName || peer.nodeName,
            defaultName: wsProf.defaultName || peer.defaultName || '',
            platform: resolvedPlatform,
            deviceType: wsProf.deviceType || (isMobileWs ? 'mobile' : 'desktop'),
            lanIp: wsProf.lanIp || peer.lanIp || '',
            httpPort: wsProf.httpPort || peer.httpPort || 48788,
            tailscaleIp: wsProf.tailscaleIp || wsProf.tailscale?.selfIp || peer.tailscaleIp || '',
            nasVolumes: Array.isArray(wsProf.nasVolumes) ? wsProf.nasVolumes : [],
            lanUrl: peer.lanUrl || '',
            remoteUrl: peer.remoteUrl || '',
            activeUrl: 'agent-ws://' + peerId,
            routeType: 'agent-ws',
            paired: true,
            pairedAt: peer.pairedAt,
            online: true,
            reconnecting: false,
            offlineReason: '',
            conflictNodeId: '',
            lastSync: this.agentTunnel.getSessionLastAppRxAt?.(peerId) || Date.now(),
            source: isMobileWs ? 'mobile-tunnel' : 'desktop-tunnel'
          };
          this.trustedProfiles.set(peerId, wsMergedProfile);
          if (this.onPeerProfileUpdated) {
            try { this.onPeerProfileUpdated(peerId, wsMergedProfile); } catch {}
          }
          synced = true;
        }
      }

      if (!synced) {
        const prev = this.trustedProfiles.get(peerId);
        const strikes = (this.offlineStrikes.get(peerId) || 0) + 1;
        this.offlineStrikes.set(peerId, strikes);
        const inGrace =
          !wrongPeerResponder &&
          prev?.online === true &&
          prev.lastSync &&
          Date.now() - prev.lastSync < 18000 &&
          strikes < 3;

        if (inGrace) {
          this.trustedProfiles.set(peerId, {
            ...prev,
            online: true,
            reconnecting: true,
            offlineReason: '',
            conflictNodeId: ''
          });
        } else {
          const reason = wrongPeerResponder ? 'PORT_CONFLICT_WRONG_NODE' : 'UNREACHABLE';
          this.trustedProfiles.set(
            peerId,
            this.buildOfflineProfile(
              peerId,
              peer,
              prev,
              reason,
              wrongPeerResponder || ''
            )
          );
          if (this.onPeerOffline) {
            try { this.onPeerOffline(peerId, reason); } catch {}
          }
        }
      }
      return configDirty;
  }

  async probeManualUrl(rawUrl, options = {}) {
    const cfg = this.getConfig();
    let cleanUrl;
    try {
      cleanUrl = normalizeEndpointUrl(rawUrl);
    } catch {
      return null;
    }
    if (!cleanUrl) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${cleanUrl}/api/pair/info`, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return null;
      const info = await res.json();
      if (!info.nodeId) return null;
      if (info.nodeId === cfg.nodeId) {
        if (options?.includeSelfInfo === true) {
          return {
            isSelf: true,
            nodeId: info.nodeId,
            nodeName: info.nodeName || info.nodeId,
            swarmId: String(info.swarmId || '').trim(),
            swarmName: String(info.swarmName || '').trim(),
            slotAuthority: Boolean(info.slotAuthority),
            endpointUrl: cleanUrl
          };
        }
        return null;
      }
      if (this.isBlocked(info.nodeId)) return null;

      const parsed = new URL(cleanUrl);
      const isLan = isPrivateLanUrl(cleanUrl);
      const entry = {
        nodeId: info.nodeId,
        nodeName: info.nodeName || info.nodeId,
        swarmId: String(info.swarmId || '').trim(),
        swarmName: String(info.swarmName || '').trim(),
        slotAuthority: Boolean(info.slotAuthority),
        platform: info.platform || 'unknown',
        arch: info.arch || '',
        lanIp: isLan ? parsed.hostname : (info.lanIp || ''),
        httpPort: Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 48788),
        endpointUrl: cleanUrl,
        publicUrl: !isLan ? cleanUrl : (info.publicUrl || ''),
        lastSeen: Date.now(),
        source: isLan ? 'manual-ip' : 'remote-domain'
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
      const ttl = peer.source === 'remote-domain' || peer.source === 'manual-ip' ? 45000 : 18000;
      if (now - peer.lastSeen > ttl || this.isBlocked(id)) {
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
    const now = Date.now();
    return Object.keys(cfg.trustedPeers || {})
      .filter((id) => !this.isBlocked(id))
      .map((id) => {
        const cached = this.trustedProfiles.get(id);
        const peer = cfg.trustedPeers[id];
        const hasFreshWs = Boolean(this.agentTunnel && this.agentTunnel.hasSession(id));
        if (cached && cached.online) {
          if (!cached.lastSync || now - cached.lastSync <= 45000 || hasFreshWs) {
            return cached;
          }
          return this.buildOfflineProfile(id, peer, cached, 'STALE_TTL');
        }
        if (hasFreshWs) {
          const wsProf = this.agentTunnel.getProfile(id) || {};
          const resolvedPlatform = wsProf.platform || peer.platform || 'android';
          const isMobileWs = resolvedPlatform === 'android';
          return {
            ...(cached || {}),
            ...wsProf,
            version: wsProf.version || peer.version || cached?.version || '',
            nodeId: peer.nodeId,
            nodeName: wsProf.nodeName || peer.nodeName,
            defaultName: wsProf.defaultName || peer.defaultName || '',
            platform: resolvedPlatform,
            deviceType: wsProf.deviceType || (isMobileWs ? 'mobile' : 'desktop'),
            lanIp: wsProf.lanIp || peer.lanIp || '',
            httpPort: wsProf.httpPort || peer.httpPort || 48788,
            lanUrl: peer.lanUrl || '',
            remoteUrl: peer.remoteUrl || '',
            activeUrl: 'agent-ws://' + id,
            routeType: 'agent-ws',
            paired: true,
            pairedAt: peer.pairedAt,
            online: true,
            lastSync: this.agentTunnel.getSessionLastAppRxAt?.(id) || now,
            source: isMobileWs ? 'mobile-tunnel' : 'desktop-tunnel'
          };
        }
        if (cached) return cached;
        return {
          nodeId: peer.nodeId,
          nodeName: peer.nodeName,
          version: peer.version || '',
          defaultName: peer.defaultName || '',
          platform: peer.platform || 'unknown',
          lanIp: peer.lanIp || '',
          httpPort: peer.httpPort || 48788,
          macAddress: peer.macAddress || '',
          macAddresses: peer.macAddresses || (peer.macAddress ? [peer.macAddress] : []),
          broadcastIp: peer.broadcastIp || '',
          lanUrl: peer.lanUrl || '',
          remoteUrl: peer.remoteUrl || '',
          activeUrl: peer.remoteUrl || peer.lanUrl || '',
          routeType: 'connecting',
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
      (p) =>
        !trusted[p.nodeId] &&
        !this.isBlocked(p.nodeId) &&
        (cfg.enableLanBroadcast === true || p.source === 'manual-ip' || p.source === 'remote-domain')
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
