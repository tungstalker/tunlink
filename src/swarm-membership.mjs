export function ownSwarmId(config) {
  const id = String(config?.nodeId || '').trim();
  return `swarm-${id}`;
}

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function cloneSlots(slots) {
  if (!isPlainObject(slots)) return {};
  const out = {};
  for (const [k, v] of Object.entries(slots)) {
    const num = Number(k);
    if (Number.isInteger(num) && num >= 1 && num <= 99 && typeof v === 'string' && v.trim()) {
      out[String(num)] = v.trim();
    }
  }
  return out;
}

function ensureOwnSwarmEntry(config, seedFromTopLevel = false) {
  let changed = false;
  if (!isPlainObject(config.swarms)) {
    config.swarms = {};
    changed = true;
  }
  const ownId = ownSwarmId(config);
  const selfName = String(config.nodeName || config.nodeId || 'Node').trim();
  const existing = config.swarms[ownId];

  if (!isPlainObject(existing)) {
    config.swarms[ownId] = {
      swarmId: ownId,
      hubNodeId: config.nodeId,
      hubNodeName: selfName,
      name: `Swarm của ${selfName}`,
      role: 'owner',
      joinedAt: new Date().toISOString(),
      nodeSlots: seedFromTopLevel ? cloneSlots(config.nodeSlots) : {},
      nodeSlotsUpdatedAt: seedFromTopLevel ? (Number(config.nodeSlotsUpdatedAt) || 0) : 0
    };
    return true;
  }

  if (existing.swarmId !== ownId) { existing.swarmId = ownId; changed = true; }
  if (existing.hubNodeId !== config.nodeId) { existing.hubNodeId = config.nodeId; changed = true; }
  if (existing.role !== 'owner') { existing.role = 'owner'; changed = true; }
  if (!existing.hubNodeName || existing.hubNodeName !== selfName) {
    existing.hubNodeName = selfName;
    changed = true;
  }
  if (typeof existing.name !== 'string' || !existing.name.trim()) {
    existing.name = `Swarm của ${selfName}`;
    changed = true;
  }
  if (typeof existing.joinedAt !== 'string' || !existing.joinedAt) {
    existing.joinedAt = new Date().toISOString();
    changed = true;
  }
  if (!isPlainObject(existing.nodeSlots)) {
    existing.nodeSlots = seedFromTopLevel ? cloneSlots(config.nodeSlots) : {};
    changed = true;
  } else if (seedFromTopLevel && Object.keys(existing.nodeSlots).length === 0 && Object.keys(config.nodeSlots || {}).length > 0) {
    existing.nodeSlots = cloneSlots(config.nodeSlots);
    changed = true;
  }
  const normalizedUpdatedAt = Number(existing.nodeSlotsUpdatedAt) || 0;
  if (existing.nodeSlotsUpdatedAt !== normalizedUpdatedAt) {
    existing.nodeSlotsUpdatedAt = normalizedUpdatedAt;
    changed = true;
  } else if (seedFromTopLevel && existing.nodeSlotsUpdatedAt === 0 && Number(config.nodeSlotsUpdatedAt) > 0) {
    existing.nodeSlotsUpdatedAt = Number(config.nodeSlotsUpdatedAt);
    changed = true;
  }

  return changed;
}

export function ensureSwarmState(config) {
  if (!isPlainObject(config)) return false;
  let changed = false;

  if (!isPlainObject(config.trustedPeers)) {
    config.trustedPeers = {};
    changed = true;
  }
  if (!isPlainObject(config.nodeSlots)) {
    config.nodeSlots = {};
    changed = true;
  }

  const ownId = ownSwarmId(config);
  const prevActiveId = typeof config.activeSwarmId === 'string' ? config.activeSwarmId.trim() : '';
  const shouldSeedOwn = !prevActiveId || prevActiveId === ownId || !isPlainObject(config.swarms) || !config.swarms[ownId];

  if (ensureOwnSwarmEntry(config, shouldSeedOwn)) {
    changed = true;
  }

  // Prune invalid or orphaned member swarms whose hub is no longer in trustedPeers
  for (const [sid, sw] of Object.entries(config.swarms)) {
    if (sid === ownId) continue;
    if (!isPlainObject(sw)) {
      delete config.swarms[sid];
      changed = true;
      continue;
    }
    const hubId = String(sw.hubNodeId || '').trim();
    const hubPeer = hubId ? config.trustedPeers[hubId] : null;
    if (!hubId || hubId === config.nodeId || !hubPeer) {
      delete config.swarms[sid];
      changed = true;
      continue;
    }
    if (sw.swarmId !== sid) { sw.swarmId = sid; changed = true; }
    if (sw.role !== 'member') { sw.role = 'member'; changed = true; }
    const latestHubName = String(hubPeer.nodeName || sw.hubNodeName || hubId).trim();
    if (sw.hubNodeName !== latestHubName) { sw.hubNodeName = latestHubName; changed = true; }
    if (typeof sw.name !== 'string' || !sw.name.trim()) { sw.name = latestHubName; changed = true; }
    if (sw.hubUrl !== undefined && typeof sw.hubUrl !== 'string') {
      sw.hubUrl = String(sw.hubUrl || '').trim();
      changed = true;
    }
    if (typeof sw.joinedAt !== 'string' || !sw.joinedAt) { sw.joinedAt = new Date().toISOString(); changed = true; }
    if (!isPlainObject(sw.nodeSlots)) { sw.nodeSlots = {}; changed = true; }
    const upd = Number(sw.nodeSlotsUpdatedAt) || 0;
    if (sw.nodeSlotsUpdatedAt !== upd) { sw.nodeSlotsUpdatedAt = upd; changed = true; }
  }

  const validSwarmIds = new Set(Object.keys(config.swarms));

  // Build map hubNodeId -> member swarmIds so a member swarm's hub is always tagged with its swarm
  const hubToMemberSwarmIds = new Map();
  for (const sw of Object.values(config.swarms)) {
    if (sw.role === 'member' && sw.hubNodeId) {
      const list = hubToMemberSwarmIds.get(sw.hubNodeId) || [];
      list.push(sw.swarmId);
      hubToMemberSwarmIds.set(sw.hubNodeId, list);
    }
  }

  // Migrate / sanitize peer.swarmIds
  for (const [peerId, peer] of Object.entries(config.trustedPeers)) {
    if (!isPlainObject(peer)) continue;
    const raw = Array.isArray(peer.swarmIds) ? peer.swarmIds : null;
    const cleaned = [];
    const seen = new Set();
    if (raw) {
      for (const sid of raw) {
        if (typeof sid === 'string' && validSwarmIds.has(sid) && !seen.has(sid)) {
          seen.add(sid);
          cleaned.push(sid);
        }
      }
    }
    const memberSidsForHub = hubToMemberSwarmIds.get(peerId) || [];
    for (const msid of memberSidsForHub) {
      if (!seen.has(msid)) {
        seen.add(msid);
        cleaned.push(msid);
      }
    }
    if (cleaned.length === 0) {
      cleaned.push(ownId);
    }
    const same =
      Array.isArray(peer.swarmIds) &&
      peer.swarmIds.length === cleaned.length &&
      peer.swarmIds.every((v, i) => v === cleaned[i]);
    if (!same) {
      peer.swarmIds = cleaned;
      changed = true;
    }
  }

  // Ensure activeSwarmId points to an existing swarm
  let activeSwitched = false;
  if (!prevActiveId || !config.swarms[prevActiveId]) {
    if (config.activeSwarmId !== ownId) {
      config.activeSwarmId = ownId;
      changed = true;
    }
    if (prevActiveId && prevActiveId !== ownId) {
      activeSwitched = true;
    }
  }

  // Ensure config.nodeSlots reflects the active swarm's slots
  const activeSwarm = config.swarms[config.activeSwarmId];
  if (activeSwarm) {
    const activeSlots = cloneSlots(activeSwarm.nodeSlots);
    const topSlots = cloneSlots(config.nodeSlots);
    const activeSlotsJson = JSON.stringify(activeSlots);
    const topSlotsJson = JSON.stringify(topSlots);

    if (activeSwitched) {
      config.nodeSlots = activeSlots;
      config.nodeSlotsUpdatedAt = Number(activeSwarm.nodeSlotsUpdatedAt) || 0;
      changed = true;
    } else if (Object.keys(activeSlots).length === 0 && Object.keys(topSlots).length > 0 && config.activeSwarmId === ownId) {
      activeSwarm.nodeSlots = topSlots;
      activeSwarm.nodeSlotsUpdatedAt = Number(config.nodeSlotsUpdatedAt) || 0;
      changed = true;
    } else if (activeSlotsJson !== topSlotsJson) {
      config.nodeSlots = activeSlots;
      changed = true;
    }

    const activeUpdated = Number(activeSwarm.nodeSlotsUpdatedAt) || 0;
    const topUpdated = Number(config.nodeSlotsUpdatedAt) || 0;
    if (activeSwitched || topUpdated !== activeUpdated) {
      if (topUpdated > activeUpdated && !activeSwitched && activeSlotsJson === topSlotsJson) {
        activeSwarm.nodeSlotsUpdatedAt = topUpdated;
        changed = true;
      } else if (topUpdated !== activeUpdated) {
        config.nodeSlotsUpdatedAt = activeUpdated;
        changed = true;
      }
    }
  }

  return changed;
}

export function tagPeerSwarm(config, nodeId, swarmId) {
  if (!isPlainObject(config) || !nodeId || !swarmId) return false;
  const peer = config.trustedPeers?.[nodeId];
  if (!isPlainObject(peer)) return false;
  if (!Array.isArray(peer.swarmIds)) {
    peer.swarmIds = [];
  }
  if (!peer.swarmIds.includes(swarmId)) {
    peer.swarmIds.push(swarmId);
    return true;
  }
  return false;
}

export function addMemberSwarm(config, {
  hubNodeId,
  hubNodeName = '',
  swarmName = '',
  hubUrl = '',
  removeFromOwnSwarm = true
} = {}) {
  if (!isPlainObject(config)) throw new Error('Thiếu cấu hình config.');
  const cleanHubId = String(hubNodeId || '').trim();
  if (!cleanHubId) throw new Error('Thiếu hubNodeId của Swarm cần tham gia.');
  if (cleanHubId === config.nodeId) {
    throw new Error('Không thể thêm chính máy này làm Swarm thành viên.');
  }

  const ownId = ownSwarmId(config);
  ensureOwnSwarmEntry(config, !config.activeSwarmId || config.activeSwarmId === ownId);

  const swarmId = `swarm-${cleanHubId}`;
  const peer = config.trustedPeers?.[cleanHubId];
  const resolvedHubName = String(hubNodeName || peer?.nodeName || cleanHubId).trim().slice(0, 60) || cleanHubId;
  const cleanSwarmName = String(swarmName || '').trim().slice(0, 60);
  const cleanHubUrl = String(hubUrl || '').trim();
  const existing = config.swarms[swarmId];

  if (isPlainObject(existing)) {
    existing.swarmId = swarmId;
    existing.hubNodeId = cleanHubId;
    existing.hubNodeName = resolvedHubName;
    if (cleanSwarmName && (!existing.name || !String(existing.name).trim() || existing.name === cleanHubId || existing.name === resolvedHubName)) {
      existing.name = cleanSwarmName;
    } else if (!existing.name || !String(existing.name).trim()) {
      existing.name = cleanSwarmName || resolvedHubName;
    }
    if (cleanHubUrl) {
      existing.hubUrl = cleanHubUrl;
    }
    existing.role = 'member';
    if (!existing.joinedAt) existing.joinedAt = new Date().toISOString();
    if (!isPlainObject(existing.nodeSlots)) existing.nodeSlots = {};
    existing.nodeSlotsUpdatedAt = Number(existing.nodeSlotsUpdatedAt) || 0;
  } else {
    config.swarms[swarmId] = {
      swarmId,
      hubNodeId: cleanHubId,
      hubNodeName: resolvedHubName,
      name: cleanSwarmName || resolvedHubName,
      ...(cleanHubUrl ? { hubUrl: cleanHubUrl } : {}),
      role: 'member',
      joinedAt: new Date().toISOString(),
      nodeSlots: {},
      nodeSlotsUpdatedAt: 0
    };
  }

  if (peer) {
    tagPeerSwarm(config, cleanHubId, swarmId);
    if (removeFromOwnSwarm !== false && Array.isArray(peer.swarmIds)) {
      peer.swarmIds = peer.swarmIds.filter((sid) => sid !== ownId);
      if (peer.swarmIds.length === 0) {
        peer.swarmIds = [swarmId];
      }
    }
  }

  return config.swarms[swarmId];
}

export function reconcileJoinedHubSwarmState(config, liveNodes = []) {
  if (!isPlainObject(config) || !config.nodeId) {
    return { changed: false, migratedSwarms: [], switchedTo: '' };
  }
  const selfIsAuthority = Boolean(
    config.slotAuthority === true ||
    config.tunnelMode === 'named' ||
    config.tunnelMode === 'config' ||
    (config.publicUrl && !String(config.publicUrl).includes('.trycloudflare.com'))
  );
  if (selfIsAuthority) {
    return { changed: false, migratedSwarms: [], switchedTo: '' };
  }

  let changed = ensureSwarmState(config);
  const ownId = ownSwarmId(config);
  const liveById = new Map();
  for (const n of liveNodes || []) {
    if (n && n.nodeId) liveById.set(n.nodeId, n);
  }

  const ownPeers = Object.keys(config.trustedPeers || {}).filter((pid) =>
    getPeerSwarmIds(config, pid).includes(ownId)
  );
  const migratedSwarms = [];

  for (const [peerId, peer] of Object.entries(config.trustedPeers || {})) {
    if (!isPlainObject(peer) || peerId === config.nodeId) continue;
    const live = liveById.get(peerId) || null;
    const inOwn = getPeerSwarmIds(config, peerId).includes(ownId);
    const peerKnown = isPlainObject(peer.knownPeers) ? peer.knownPeers : null;
    const hasPeerKnown = Boolean(peerKnown && Object.keys(peerKnown).length > 0);
    const memberSwarmId = `swarm-${peerId}`;
    const hasExistingMember = isPlainObject(config.swarms?.[memberSwarmId]) && config.swarms[memberSwarmId].role === 'member';
    const isRemoteAuthority = Boolean(
      hasPeerKnown ||
      live?.nodeSlotsAuthority === true ||
      (Array.isArray(live?.swarmMembers) && live.swarmMembers.length > 0) ||
      hasExistingMember ||
      (ownPeers.length === 1 && (
        (peer.remoteUrl && !String(peer.remoteUrl).includes('.trycloudflare.com')) ||
        (live?.publicUrl && !String(live.publicUrl).includes('.trycloudflare.com'))
      ))
    );

    if (inOwn && isRemoteAuthority) {
      addMemberSwarm(config, {
        hubNodeId: peerId,
        hubNodeName: live?.nodeName || peer.nodeName || peerId,
        swarmName: live?.swarmName || peer.swarmName || '',
        hubUrl: peer.remoteUrl || live?.publicUrl || peer.lanUrl || '',
        removeFromOwnSwarm: true
      });
      if (!migratedSwarms.includes(memberSwarmId)) {
        migratedSwarms.push(memberSwarmId);
      }
      changed = true;
    }

    // Migrate any leftover knownPeers from trustedPeers[peerId] into swarms[memberSwarmId].knownPeers
    const targetMemberSw = config.swarms?.[memberSwarmId];
    if (isPlainObject(targetMemberSw) && targetMemberSw.role === 'member' && hasPeerKnown) {
      if (!isPlainObject(targetMemberSw.knownPeers)) {
        targetMemberSw.knownPeers = {};
      }
      for (const [kpId, kp] of Object.entries(peerKnown)) {
        if (!kpId || kpId === config.nodeId || kpId === peerId || !isPlainObject(kp)) continue;
        const cur = targetMemberSw.knownPeers[kpId];
        if (!cur || (!cur.ramGb && kp.ramGb) || (!cur.vramGb && kp.vramGb) || (cur.nodeName === kpId && kp.nodeName && kp.nodeName !== kpId)) {
          targetMemberSw.knownPeers[kpId] = { ...(cur || {}), ...kp };
        }
      }
      delete peer.knownPeers;
      changed = true;
    }
  }

  let switchedTo = '';
  if (migratedSwarms.length > 0) {
    ensureSwarmState(config);
    if (config.activeSwarmId === ownId && config.activeSwarmUserPinned !== true) {
      const sorted = [...migratedSwarms].sort((a, b) => {
        const ca = Object.keys(config.swarms?.[a]?.knownPeers || {}).length;
        const cb = Object.keys(config.swarms?.[b]?.knownPeers || {}).length;
        return cb - ca;
      });
      const bestId = sorted[0];
      if (bestId && config.swarms?.[bestId]) {
        setActiveSwarm(config, bestId);
        switchedTo = bestId;
        changed = true;
      }
    }
  }

  return { changed, migratedSwarms, switchedTo };
}

export function getPeerSwarmIds(config, nodeId) {
  if (!isPlainObject(config) || !nodeId) return [];
  const ownId = ownSwarmId(config);
  const hasSwarms = isPlainObject(config.swarms) && Object.keys(config.swarms).length > 0;

  if (nodeId === config.nodeId) {
    return hasSwarms ? Object.keys(config.swarms) : [ownId];
  }

  const peer = config.trustedPeers?.[nodeId];
  if (!isPlainObject(peer)) return [];

  if (Array.isArray(peer.swarmIds) && peer.swarmIds.length > 0) {
    const out = [];
    const seen = new Set();
    for (const sid of peer.swarmIds) {
      if (typeof sid !== 'string' || !sid || seen.has(sid)) continue;
      if (hasSwarms && !config.swarms[sid]) continue;
      seen.add(sid);
      out.push(sid);
    }
    if (out.length > 0) return out;
  }
  return [ownId];
}

export function getActiveSwarmId(config) {
  const ownId = ownSwarmId(config);
  const candidate = typeof config?.activeSwarmId === 'string' ? config.activeSwarmId.trim() : '';
  if (candidate && isPlainObject(config?.swarms) && config.swarms[candidate]) {
    return candidate;
  }
  return ownId;
}

export function setActiveSwarm(config, swarmId, options = {}) {
  ensureSwarmState(config);
  const targetId = String(swarmId || '').trim();
  if (!targetId || !config.swarms?.[targetId]) {
    throw new Error(`Không tìm thấy Swarm "${targetId}".`);
  }

  const prevId = getActiveSwarmId(config);
  if (prevId && config.swarms[prevId]) {
    config.swarms[prevId].nodeSlots = cloneSlots(config.nodeSlots);
    config.swarms[prevId].nodeSlotsUpdatedAt = Number(config.nodeSlotsUpdatedAt) || 0;
  }

  config.activeSwarmId = targetId;
  if (options && options.userInitiated === true) {
    config.activeSwarmUserPinned = targetId === ownSwarmId(config);
  }
  const nextSwarm = config.swarms[targetId];
  config.nodeSlots = cloneSlots(nextSwarm.nodeSlots);
  config.nodeSlotsUpdatedAt = Number(nextSwarm.nodeSlotsUpdatedAt) || 0;
  return nextSwarm;
}

export function autoSelectJoinedSwarmIfOwnEmpty(config) {
  if (!isPlainObject(config)) return { switched: false };
  ensureSwarmState(config);
  const ownId = ownSwarmId(config);
  if (config.activeSwarmId !== ownId || config.activeSwarmUserPinned === true) {
    return { switched: false };
  }

  let ownPeerCount = 0;
  for (const peerId of Object.keys(config.trustedPeers || {})) {
    if (getPeerSwarmIds(config, peerId).includes(ownId)) {
      ownPeerCount += 1;
    }
  }
  if (ownPeerCount > 0) {
    return { switched: false };
  }

  const candidates = Object.values(config.swarms || {})
    .filter((sw) => isPlainObject(sw) && sw.role === 'member' && sw.hubNodeId && config.trustedPeers?.[sw.hubNodeId])
    .sort((a, b) => {
      const countA = Object.keys(a.knownPeers || {}).length;
      const countB = Object.keys(b.knownPeers || {}).length;
      return countB - countA;
    });

  if (candidates.length === 0) {
    return { switched: false };
  }

  const best = candidates[0];
  setActiveSwarm(config, best.swarmId);
  return {
    switched: true,
    swarmId: best.swarmId,
    hubNodeId: best.hubNodeId,
    hubNodeName: best.hubNodeName || best.name || best.hubNodeId
  };
}

const FORBIDDEN_SWARM_KEYS = new Set(Object.getOwnPropertyNames(Object.prototype).concat(['__proto__', 'constructor', 'prototype']));
const hasOwnKey = (obj, k) => Boolean(
  obj &&
  typeof obj === 'object' &&
  typeof k === 'string' &&
  k &&
  !FORBIDDEN_SWARM_KEYS.has(k) &&
  Object.prototype.hasOwnProperty.call(obj, k)
);

export function isNodeInSwarm(config, nodeId, swarmId, { includeKnownPeers = false } = {}) {
  if (!isPlainObject(config) || typeof nodeId !== 'string' || !nodeId || FORBIDDEN_SWARM_KEYS.has(nodeId)) return false;
  const targetId = String(swarmId || '').trim() || getActiveSwarmId(config);
  if (FORBIDDEN_SWARM_KEYS.has(targetId)) return false;
  const hasSwarms = isPlainObject(config.swarms) && Object.keys(config.swarms).length > 0;
  if (nodeId === config.nodeId) {
    return hasSwarms ? hasOwnKey(config.swarms, targetId) : targetId === ownSwarmId(config);
  }
  const peer = hasOwnKey(config.trustedPeers, nodeId) ? config.trustedPeers[nodeId] : null;
  if (isPlainObject(peer)) {
    return getPeerSwarmIds(config, nodeId).includes(targetId);
  }
  if (includeKnownPeers) {
    const sw = hasOwnKey(config.swarms, targetId) ? config.swarms[targetId] : null;
    if (isPlainObject(sw) && sw.role === 'member' && hasOwnKey(sw.knownPeers, nodeId) && isPlainObject(sw.knownPeers[nodeId])) {
      return true;
    }
  }
  return false;
}

export function getSwarmMemberIds(config, swarmId) {
  const targetId = String(swarmId || '').trim() || getActiveSwarmId(config);
  const ids = new Set();
  if (config?.nodeId && isNodeInSwarm(config, config.nodeId, targetId)) {
    ids.add(config.nodeId);
  }
  for (const peerId of Object.keys(config?.trustedPeers || {})) {
    if (isNodeInSwarm(config, peerId, targetId)) {
      ids.add(peerId);
    }
  }
  return ids;
}

export function sharedSwarmIds(config, peerNodeId) {
  if (!isPlainObject(config) || !peerNodeId) return [];
  if (peerNodeId === config.nodeId) {
    return getPeerSwarmIds(config, config.nodeId);
  }
  if (!isPlainObject(config.trustedPeers?.[peerNodeId])) return [];
  const selfSet = new Set(getPeerSwarmIds(config, config.nodeId));
  return getPeerSwarmIds(config, peerNodeId).filter((sid) => selfSet.has(sid));
}

export function leaveSwarm(config, swarmId) {
  ensureSwarmState(config);
  const targetId = String(swarmId || '').trim();
  const ownId = ownSwarmId(config);
  if (!targetId || !config.swarms?.[targetId]) {
    throw new Error(`Không tìm thấy Swarm "${targetId}".`);
  }
  if (targetId === ownId || config.swarms[targetId].role === 'owner') {
    throw new Error('Không thể rời khỏi Swarm của chính máy này.');
  }

  delete config.swarms[targetId];

  const unpairNodeIds = [];
  for (const [peerId, peer] of Object.entries(config.trustedPeers || {})) {
    if (!isPlainObject(peer) || !Array.isArray(peer.swarmIds)) continue;
    if (peer.swarmIds.includes(targetId)) {
      peer.swarmIds = peer.swarmIds.filter((sid) => sid !== targetId);
      if (peer.swarmIds.length === 0) {
        unpairNodeIds.push(peerId);
      }
    }
  }

  if (config.activeSwarmId === targetId) {
    config.activeSwarmId = ownId;
    const ownSwarm = config.swarms[ownId];
    config.nodeSlots = cloneSlots(ownSwarm?.nodeSlots);
    config.nodeSlotsUpdatedAt = Number(ownSwarm?.nodeSlotsUpdatedAt) || 0;
  }

  return { left: targetId, unpairNodeIds };
}

export function renameSwarm(config, swarmId, name) {
  ensureSwarmState(config);
  const targetId = String(swarmId || '').trim();
  if (!targetId || !config.swarms?.[targetId]) {
    throw new Error(`Không tìm thấy Swarm "${targetId}".`);
  }
  const clean = String(name || '').trim().slice(0, 60);
  if (!clean) {
    throw new Error('Tên Swarm không được để trống.');
  }
  config.swarms[targetId].name = clean;
  return config.swarms[targetId];
}

export function listSwarmViews(config, nodes = []) {
  if (!isPlainObject(config)) return [];
  const ownId = ownSwarmId(config);
  const activeId = getActiveSwarmId(config);
  const swarmsObj = isPlainObject(config.swarms) ? config.swarms : {};
  const nodeById = new Map();
  for (const n of nodes || []) {
    if (n && n.nodeId) nodeById.set(n.nodeId, n);
  }

  const views = Object.values(swarmsObj)
    .filter((sw) => isPlainObject(sw) && sw.swarmId)
    .map((sw) => {
      const role = sw.swarmId === ownId ? 'owner' : 'member';
      const members = getSwarmMemberIds(config, sw.swarmId);
      let onlineCount = 0;
      for (const memberId of members) {
        if (memberId === config.nodeId || nodeById.get(memberId)?.online) {
          onlineCount++;
        }
      }
      const isOwnHub = sw.hubNodeId === config.nodeId;
      const hubNode = nodeById.get(sw.hubNodeId);
      const hubPeer = config.trustedPeers?.[sw.hubNodeId];
      const hubNodeName = isOwnHub
        ? (config.nodeName || config.nodeId)
        : (hubNode?.nodeName || hubPeer?.nodeName || sw.hubNodeName || sw.hubNodeId);
      const hubOnline = isOwnHub ? true : Boolean(hubNode?.online);
      let memberCount = members.size;
      if (role === 'member' && isPlainObject(sw.knownPeers)) {
        const blockedIds = new Set((config.blockedPeers || []).map((b) => b?.nodeId).filter(Boolean));
        for (const [kpId, kp] of Object.entries(sw.knownPeers)) {
          if (!kpId || kpId.startsWith('__') || members.has(kpId) || blockedIds.has(kpId)) continue;
          memberCount += 1;
          if (hubOnline && kp?.online) {
            onlineCount += 1;
          }
        }
      }
      const fallbackName = role === 'owner' ? `Swarm của ${config.nodeName || config.nodeId}` : hubNodeName;

      return {
        swarmId: sw.swarmId,
        name: String(sw.name || '').trim() || fallbackName,
        hubNodeId: sw.hubNodeId,
        hubNodeName,
        role,
        joinedAt: sw.joinedAt || '',
        isActive: sw.swarmId === activeId,
        memberCount,
        onlineCount,
        hubOnline
      };
    });

  views.sort((a, b) => {
    if (a.swarmId === ownId && b.swarmId !== ownId) return -1;
    if (b.swarmId === ownId && a.swarmId !== ownId) return 1;
    const ta = a.joinedAt ? Date.parse(a.joinedAt) : 0;
    const tb = b.joinedAt ? Date.parse(b.joinedAt) : 0;
    return (ta - tb) || String(a.swarmId).localeCompare(String(b.swarmId));
  });

  return views;
}
