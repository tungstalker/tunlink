(function () {
  'use strict';

  const STORAGE_KEY = 'tunlink_tab_leader_v1';
  const CHANNEL_NAME = 'tunlink_tab_sync_v1';
  const LEASE_TTL_MS = 5000;
  const HEARTBEAT_MS = 2000;

  const tabId = 'tab-' + Math.random().toString(36).slice(2, 10) + '-' + Date.now().toString(36);
  let isLeaderFlag = false;
  let storageOk = true;
  let channel = null;
  let timer = null;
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
        if (msg.type === 'leader-release' && !document.hidden) {
          tryAcquire();
        } else if (msg.type === 'mesh-snapshot' && msg.data && !isLeaderFlag) {
          for (const fn of listeners) {
            try { fn(msg.data); } catch {}
          }
        }
      };
    }
  } catch {
    channel = null;
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (ev) => {
      if (ev.key !== STORAGE_KEY) return;
      tryAcquire();
    });
    window.addEventListener('pagehide', release);
    window.addEventListener('beforeunload', release);
    document.addEventListener?.('visibilitychange', () => {
      if (document.hidden) release();
      else tryAcquire();
    });
    tryAcquire();
    timer = setInterval(() => {
      if (!document.hidden) tryAcquire();
    }, HEARTBEAT_MS);
  }

  window.TunLinkTabLock = {
    tabId,
    isLeader: () => isLeaderFlag,
    tryAcquire,
    release,
    publishMeshSnapshot,
    onMeshSnapshot,
    destroy: () => {
      if (timer) clearInterval(timer);
      timer = null;
      release();
      try { channel?.close?.(); } catch {}
    }
  };
})();
