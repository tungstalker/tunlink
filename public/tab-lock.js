(function () {
  'use strict';

  const STORAGE_KEY = 'tunlink_tab_leader_v1';
  const CHANNEL_NAME = 'tunlink_tab_sync_v1';
  const LEASE_TTL_MS = 5000;
  const HEARTBEAT_MS = 2000;
  const MAX_SKEW_MS = 60000;

  const tabId = 'tab-' + Math.random().toString(36).slice(2, 10) + '-' + Date.now().toString(36);
  let isLeaderFlag = false;
  let storageOk = true;
  let channel = null;
  let timer = null;
  let lamportClock = 0;
  let hlcPhysMs = 0;
  let hlcLogical = 0;
  let skewRejects = 0;
  const sharedState = new Map();
  const stateListeners = new Set();
  const presenceListeners = new Set();
  const peerLastSeen = new Map();
  const listeners = new Set();

  function now() { return Date.now(); }

  function readLease() {
    if (!storageOk) return null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      storageOk = false;
      return null;
    }
  }

  function writeLease(ownerId) {
    if (!storageOk) return false;
    try {
      const rec = { ownerId, expiresAt: now() + LEASE_TTL_MS, updatedAt: now() };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(rec));
      return true;
    } catch {
      storageOk = false;
      return false;
    }
  }

  function clearLeaseIfOwned() {
    if (!storageOk) return;
    try {
      const cur = readLease();
      if (cur && cur.ownerId === tabId) localStorage.removeItem(STORAGE_KEY);
    } catch {}
  }

  function broadcast(msg) {
    if (!channel) return;
    try { channel.postMessage({ from: tabId, at: now(), ...msg }); } catch {}
  }

  function tryAcquire() {
    // Graceful fallback when storage is disabled/blocked: never stall polling
    if (!storageOk) {
      isLeaderFlag = true;
      return true;
    }
    const cur = readLease();
    const expired = !cur || !cur.expiresAt || cur.expiresAt <= now();
    if (document.hidden && !expired && cur.ownerId !== tabId) {
      isLeaderFlag = false;
      return false;
    }
    if (expired || cur.ownerId === tabId) {
      const wrote = writeLease(tabId);
      if (!wrote) {
        isLeaderFlag = true;
        return true;
      }
      // Re-read to avoid split-brain on simultaneous tab startup
      const check = readLease();
      isLeaderFlag = !check || check.ownerId === tabId;
      if (isLeaderFlag) broadcast({ type: 'leader-heartbeat' });
      return isLeaderFlag;
    }
    isLeaderFlag = false;
    return false;
  }

  function release() {
    if (!isLeaderFlag) return;
    isLeaderFlag = false;
    clearLeaseIfOwned();
    broadcast({ type: 'leader-release' });
  }

  function publishMeshSnapshot(data) {
    if (!isLeaderFlag || !data) return;
    broadcast({ type: 'mesh-snapshot', data });
  }

  function getOpenTabCount() {
    const cutoff = now() - (LEASE_TTL_MS + 1500);
    for (const [id, ts] of peerLastSeen.entries()) {
      if (ts < cutoff) peerLastSeen.delete(id);
    }
    return 1 + peerLastSeen.size;
  }

  function notifyPresence() {
    const info = { isLeader: isLeaderFlag, tabCount: getOpenTabCount(), tabId };
    for (const fn of presenceListeners) {
      try { fn(info); } catch {}
    }
  }

  function nextHlc() {
    const pt = now();
    if (pt > hlcPhysMs) {
      hlcPhysMs = pt;
      hlcLogical = 0;
    } else {
      hlcLogical += 1;
    }
    lamportClock += 1;
    return { physMs: hlcPhysMs, logical: hlcLogical, clock: lamportClock, tabId };
  }

  function isSkewRejected(entry) {
    if (!entry || !Number.isFinite(Number(entry.physMs))) return false;
    return Number(entry.physMs) > now() + MAX_SKEW_MS;
  }

  function shouldAcceptLww(existing, incoming) {
    if (!incoming || !Number.isFinite(Number(incoming.clock))) return false;
    if (isSkewRejected(incoming)) {
      skewRejects += 1;
      return false;
    }
    if (!existing) return true;
    const hasHlcBoth = Number.isFinite(Number(incoming.physMs)) && Number.isFinite(Number(existing.physMs));
    if (hasHlcBoth) {
      const inPhys = Number(incoming.physMs);
      const exPhys = Number(existing.physMs);
      if (inPhys !== exPhys) return inPhys > exPhys;
      const inLog = Number(incoming.logical) || 0;
      const exLog = Number(existing.logical) || 0;
      if (inLog !== exLog) return inLog > exLog;
    } else {
      const inClk = Number(incoming.clock);
      const exClk = Number(existing.clock) || 0;
      if (inClk !== exClk) return inClk > exClk;
    }
    return String(incoming.tabId || '') > String(existing.tabId || '');
  }

  function applySharedState(key, entry, { emit = true } = {}) {
    if (!key || !shouldAcceptLww(sharedState.get(key), entry)) return false;
    lamportClock = Math.max(lamportClock, Number(entry.clock) || 0);
    if (Number.isFinite(Number(entry.physMs))) {
      const p = Number(entry.physMs);
      const l = Number(entry.logical) || 0;
      if (p > hlcPhysMs) {
        hlcPhysMs = p;
        hlcLogical = l;
      } else if (p === hlcPhysMs) {
        hlcLogical = Math.max(hlcLogical, l);
      }
    }
    const stored = {
      value: entry.value,
      clock: Number(entry.clock),
      tabId: String(entry.tabId || ''),
      ...(Number.isFinite(Number(entry.physMs)) ? { physMs: Number(entry.physMs), logical: Number(entry.logical) || 0 } : {})
    };
    sharedState.set(key, stored);
    if (emit) {
      for (const fn of stateListeners) {
        try { fn(key, entry.value, stored); } catch {}
      }
    }
    return true;
  }

  function setSharedState(key, value) {
    const hlc = nextHlc();
    const entry = { value, ...hlc };
    applySharedState(key, entry, { emit: true });
    broadcast({ type: 'state-lww', key, entry });
    return entry;
  }

  function getSharedState(key) {
    return sharedState.has(key) ? sharedState.get(key).value : undefined;
  }

  function onSharedState(fn) {
    if (typeof fn === 'function') stateListeners.add(fn);
    return () => stateListeners.delete(fn);
  }

  function onPresenceChange(fn) {
    if (typeof fn === 'function') presenceListeners.add(fn);
    return () => presenceListeners.delete(fn);
  }

  function onMeshSnapshot(fn) {
    if (typeof fn === 'function') listeners.add(fn);
    return () => listeners.delete(fn);
  }

  try {
    if (typeof BroadcastChannel === 'function') {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.onmessage = (ev) => {
        const msg = ev?.data;
        if (!msg || msg.from === tabId) return;
        peerLastSeen.set(msg.from, now());
        if (msg.type === 'leader-release' && !document.hidden) {
          tryAcquire();
        } else if (msg.type === 'mesh-snapshot' && msg.data && !isLeaderFlag) {
          for (const fn of listeners) {
            try { fn(msg.data); } catch {}
          }
        } else if (msg.type === 'state-lww' && msg.key && msg.entry) {
          applySharedState(msg.key, msg.entry, { emit: true });
        } else if (msg.type === 'tab-bye') {
          peerLastSeen.delete(msg.from);
        }
        notifyPresence();
      };
    }
  } catch {
    channel = null;
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (ev) => {
      if (ev.key !== STORAGE_KEY) return;
      tryAcquire();
      notifyPresence();
    });
    window.addEventListener('pagehide', () => {
      broadcast({ type: 'tab-bye' });
      release();
    });
    window.addEventListener('beforeunload', () => {
      broadcast({ type: 'tab-bye' });
      release();
    });
    document.addEventListener?.('visibilitychange', () => {
      if (document.hidden) release();
      else tryAcquire();
      notifyPresence();
    });
    tryAcquire();
    broadcast({ type: 'presence-ping' });
    timer = setInterval(() => {
      if (!document.hidden) {
        tryAcquire();
        broadcast({ type: 'presence-ping' });
        notifyPresence();
      }
    }, HEARTBEAT_MS);
  }

  window.TunLinkTabLock = {
    tabId,
    isLeader: () => isLeaderFlag,
    getOpenTabCount,
    tryAcquire,
    release,
    setSharedState,
    getSharedState,
    applySharedState,
    shouldAcceptLww,
    getSkewRejects: () => skewRejects,
    onSharedState,
    onPresenceChange,
    publishMeshSnapshot,
    onMeshSnapshot,
    destroy: () => {
      if (timer) clearInterval(timer);
      timer = null;
      broadcast({ type: 'tab-bye' });
      release();
      try { channel?.close?.(); } catch {}
    }
  };
})();
