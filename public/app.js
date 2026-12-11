let meshData = null;
let selectedFiles = [];
let lastPendingFingerprint = '';
let lastDiscoveredFingerprint = '';
let activeSlotNum = null;
let meshPollTimer = null;
let lastSecurityFp = '';
let pending2faChallengeToken = '';
let lastTotpRecoveryCodes = [];

function resetLogin2faState() {
  pending2faChallengeToken = '';
  document.getElementById('login-2fa-wrap')?.classList.add('hidden');
  const codeInp = document.getElementById('login-2fa-code');
  if (codeInp) codeInp.value = '';
  const pwInp = document.getElementById('login-password');
  if (pwInp) {
    pwInp.required = true;
    pwInp.closest('label')?.classList.remove('hidden');
  }
  const btn = document.getElementById('btn-web-login');
  if (btn) btn.textContent = loginNeedsSetup ? '✨ Tạo mật khẩu & Lưu thiết bị' : '🔓 Đăng nhập';
}
let slotAppliedOnce = false;
let focusedSlotSettings = null; // { slot, nodeId, nodeName, data, error, unsupported, fetchedAt }
let lastRenderedSettingsNodeId = '';
let pendingAutoRedirectToast = '';
let lastLoginSession = null;
let loginLocalAgent = null;
let activeDownloadOs = '';
let swarmMembershipsFallback = null;
let swarmFallbackAttempted = false;
let showAllSwarmNodes = false;
let editingSwarmId = '';
let lastActiveSwarmIdForSelects = '';
let lastSwarmsUiFp = '';

const TAB_TO_SLUG = {
  'tab-control': '',
  'tab-ai': 'ai',
  'tab-vms': 'vms',
  'tab-workflow': 'workflow',
  'tab-daily-tasks': 'daily',
  'tab-worklog': 'worklog',
  'tab-audit': 'audit',
  'tab-alliance': 'alliance',
  'tab-model-lab': 'models',
  'tab-aipool': 'aipool',
  'tab-cloud': 'cloud',
  'tab-ecosystem': 'ecosystem',
  'tab-watchdog': 'watchdog',
  'tab-explorer': 'explorer',
  'tab-terminal': 'terminal',
  'tab-bridge': 'bridge',
  'tab-customize': 'customize',
  'tab-guide': 'guide',
  'tab-feedback': 'feedback',
  'tab-security': 'security'
};

const SLUG_TO_TAB = {
  '': 'tab-control',
  home: 'tab-control',
  control: 'tab-control',
  ai: 'tab-ai',
  swarm: 'tab-ai',
  vms: 'tab-vms',
  vm: 'tab-vms',
  workflow: 'tab-workflow',
  workflows: 'tab-workflow',
  daily: 'tab-daily-tasks',
  'daily-tasks': 'tab-daily-tasks',
  dailytasks: 'tab-daily-tasks',
  worklog: 'tab-worklog',
  worklogs: 'tab-worklog',
  audit: 'tab-audit',
  'worklog-audit': 'tab-audit',
  alliance: 'tab-alliance',
  models: 'tab-model-lab',
  bench: 'tab-model-lab',
  'model-lab': 'tab-model-lab',
  aipool: 'tab-aipool',
  cloud: 'tab-cloud',
  ecosystem: 'tab-ecosystem',
  watchdog: 'tab-watchdog',
  explorer: 'tab-explorer',
  files: 'tab-explorer',
  terminal: 'tab-terminal',
  term: 'tab-terminal',
  bridge: 'tab-bridge',
  customize: 'tab-customize',
  guide: 'tab-guide',
  feedback: 'tab-feedback',
  security: 'tab-security',
  tools: 'tab-security'
};

function getPermalinkPathForTab(tabId, slotNum = activeSlotNum, subview = '') {
  const slug = Object.prototype.hasOwnProperty.call(TAB_TO_SLUG, tabId) ? TAB_TO_SLUG[tabId] : '';
  const basePath = (slotNum && Number(slotNum) >= 1)
    ? (slug ? `/${Number(slotNum)}/${slug}` : `/${Number(slotNum)}`)
    : (slug ? `/${slug}` : '/');
  return (subview && subview !== 'all')
    ? `${basePath}?subview=${encodeURIComponent(subview)}`
    : basePath;
}

function syncSidebarPermalinkHrefs() {
  document.querySelectorAll('#workspace-tabs .tab-btn[data-tab]').forEach((el) => {
    if (el.tagName !== 'A') return;
    const tabId = el.dataset.tab;
    const subview = el.dataset.subview || '';
    el.setAttribute('href', getPermalinkPathForTab(tabId, activeSlotNum, subview));
  });
}

function parseInitialSlotFromUrl() {
  const p = window.location.pathname || '/';
  const mSlot = /^\/(\d+)(?:\/([a-z-]+))?\/?$/i.exec(p);
  if (mSlot) return { slot: Number(mSlot[1]), sub: String(mSlot[2] || '').toLowerCase() };
  const mRoot = /^\/([a-z-]+)\/?$/i.exec(p);
  if (mRoot) {
    const slug = mRoot[1].toLowerCase();
    if (SLUG_TO_TAB[slug]) return { slot: null, sub: slug };
  }
  return { slot: null, sub: '' };
}

function getFocusedSlotNode() {
  if (!activeSlotNum || !meshData?.nodes) return null;
  return meshData.nodes.find((n) => n.slot === activeSlotNum) || null;
}

window.getTunLinkMeshData = function () {
  return meshData;
};

function getSelfNodeName() {
  const selfNode = (meshData?.nodes || []).find((n) => n.isSelf);
  return selfNode?.nodeName || meshData?.self?.nodeName || 'Hub';
}

function isRemoteSlotFocused() {
  const focused = getFocusedSlotNode();
  return Boolean(focused && !focused.isSelf);
}

function getEffectiveSettingsSource() {
  const focused = getFocusedSlotNode();
  if (!focused || focused.isSelf) return meshData;
  if (focusedSlotSettings && focusedSlotSettings.nodeId === focused.nodeId && focusedSlotSettings.data) {
    return focusedSlotSettings.data;
  }
  return null;
}

async function syncFocusedSlotSettings(force = false) {
  const focused = getFocusedSlotNode();
  if (!focused || focused.isSelf) {
    focusedSlotSettings = null;
    return null;
  }
  if (!focused.online) {
    focusedSlotSettings = {
      slot: focused.slot,
      nodeId: focused.nodeId,
      nodeName: focused.nodeName,
      data: null,
      error: `Máy /${focused.slot} (${focused.nodeName}) hiện đang Offline.`,
      unsupported: false,
      fetchedAt: Date.now()
    };
    return null;
  }
  const sameNode = focusedSlotSettings && focusedSlotSettings.nodeId === focused.nodeId;
  if (!force && sameNode && Date.now() - (focusedSlotSettings.fetchedAt || 0) < 4500) {
    return focusedSlotSettings.data;
  }
  try {
    const localBase = await ensureLocalAgentBaseUrlForNode(focused.nodeId);
    if (localBase) {
      try {
        const localRes = await fetch(`${localBase}/api/node/settings-snapshot`, {
          mode: 'cors',
          cache: 'no-store'
        });
        if (localRes.ok) {
          const data = await localRes.json();
          focusedSlotSettings = {
            slot: focused.slot,
            nodeId: focused.nodeId,
            nodeName: focused.nodeName,
            data,
            error: '',
            unsupported: false,
            fetchedAt: Date.now()
          };
          return data;
        }
      } catch {}
    }
    const res = await fetch(`/${focused.slot}/api/node/settings-snapshot`);
    if (res.ok) {
      const data = await res.json();
      focusedSlotSettings = {
        slot: focused.slot,
        nodeId: focused.nodeId,
        nodeName: focused.nodeName,
        data,
        error: '',
        unsupported: false,
        fetchedAt: Date.now()
      };
      return data;
    }
    const errBody = await res.json().catch(() => ({}));
    focusedSlotSettings = {
      slot: focused.slot,
      nodeId: focused.nodeId,
      nodeName: focused.nodeName,
      data: null,
      error: errBody.error || (res.status === 401
        ? `Máy /${focused.slot} (${focused.nodeName}) đang ở phiên bản TunLink cũ — hãy cập nhật để chỉnh cài đặt trực tiếp qua /${focused.slot}.`
        : `Không tải được cài đặt Máy /${focused.slot} (HTTP ${res.status}).`),
      unsupported: res.status === 401 || res.status === 404,
      fetchedAt: Date.now()
    };
    return null;
  } catch (err) {
    focusedSlotSettings = {
      slot: focused.slot,
      nodeId: focused.nodeId,
      nodeName: focused.nodeName,
      data: null,
      error: `Không kết nối được tới Máy /${focused.slot}: ${err.message}`,
      unsupported: false,
      fetchedAt: Date.now()
    };
    return null;
  }
}

let lastOfflineSlotToastAt = 0;
let lastOfflineSlotToastKey = '';
let autoHealMultiBootInFlight = false;

function normalizeClientMacs(node) {
  const rawList = [
    ...(Array.isArray(node?.macAddresses) ? node.macAddresses : []),
    node?.macAddress
  ];
  const out = new Set();
  for (const raw of rawList) {
    const clean = String(raw || '').trim().toLowerCase().replace(/-/g, ':');
    if (/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(clean) && clean !== '00:00:00:00:00:00' && clean !== 'ff:ff:ff:ff:ff:ff') {
      out.add(clean);
    }
  }
  return out;
}

function extractPrivateIpClient(node) {
  const candidates = [node?.lanIp];
  for (const rawUrl of [node?.lanUrl, node?.activeUrl]) {
    if (typeof rawUrl === 'string' && rawUrl) {
      try { candidates.push(new URL(rawUrl).hostname); } catch {}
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

function areMultiBootSiblingsClient(nodeA, nodeB) {
  if (!nodeA || !nodeB || !nodeA.nodeId || !nodeB.nodeId || nodeA.nodeId === nodeB.nodeId) return false;
  if (nodeA.physicalHostId && nodeB.physicalHostId && nodeA.physicalHostId === nodeB.physicalHostId) return true;
  if (nodeA.activeMultiBootSibling?.nodeId === nodeB.nodeId || nodeB.activeMultiBootSibling?.nodeId === nodeA.nodeId) return true;
  const macsA = normalizeClientMacs(nodeA);
  const macsB = normalizeClientMacs(nodeB);
  for (const m of macsA) {
    if (macsB.has(m)) return true;
  }
  const ipA = extractPrivateIpClient(nodeA);
  const ipB = extractPrivateIpClient(nodeB);
  return Boolean(ipA && ipB && ipA === ipB && Boolean(nodeA.online) !== Boolean(nodeB.online));
}

async function tryAutoHealMultiBootSlot(focusedNode) {
  if (!focusedNode || focusedNode.online || focusedNode.isSelf || autoHealMultiBootInFlight) {
    return { switched: false, localNode: null };
  }
  autoHealMultiBootInFlight = true;
  try {
    if (!localBrowserAgent?.nodeId && typeof probeLocalTunLinkAgent === 'function') {
      const probed = await probeLocalTunLinkAgent().catch(() => null);
      if (probed?.nodeId) {
        localBrowserAgent = { ...probed, probedAt: Date.now() };
      }
    }
    const localNodeId = String(localBrowserAgent?.nodeId || '').trim();
    const nodes = meshData?.nodes || [];
    const localNode = localNodeId ? nodes.find((n) => n.nodeId === localNodeId) : null;
    if (!localNode || !localNode.online) {
      return { switched: false, localNode: null };
    }
    const sameHardware =
      areMultiBootSiblingsClient(focusedNode, localNode) ||
      Boolean(
        localBrowserAgent?.physicalHostId &&
        focusedNode.physicalHostId &&
        localBrowserAgent.physicalHostId === focusedNode.physicalHostId
      );
    if (!sameHardware) {
      return { switched: false, localNode: null };
    }

    const oldSlot = activeSlotNum;
    if (localNode.isSelf || !localNode.slot || localNode.slot === 1) {
      activeSlotNum = null;
      focusedSlotSettings = null;
      const nextPath = oldSlot
        ? (window.location.pathname.replace(new RegExp(`^/${oldSlot}(?=/|$)`), '') || '/')
        : '/';
      try {
        history.replaceState({ slot: null, multiBootSwitched: true }, '', `${nextPath}${window.location.hash || ''}`);
      } catch {}
    } else {
      activeSlotNum = Number(localNode.slot);
      focusedSlotSettings = null;
      const nextPath = oldSlot
        ? window.location.pathname.replace(new RegExp(`^/${oldSlot}(?=/|$)`), `/${localNode.slot}`)
        : `/${localNode.slot}`;
      try {
        history.replaceState({ slot: Number(localNode.slot), multiBootSwitched: true }, '', `${nextPath || `/${localNode.slot}`}${window.location.hash || ''}`);
      } catch {}
      syncSidebarPermalinkHrefs();
      if (typeof applySlotFocusToControls === 'function') {
        applySlotFocusToControls(localNode);
      }
    }

    showToast(
      `🔀 Máy này đang chạy ${localNode.nodeName}${localNode.slot ? ` (/${localNode.slot})` : ''} thay cho ${focusedNode.nodeName} (/${focusedNode.slot} — Multi-Boot). Đã tự chuyển đúng ID máy!`
    );
    return { switched: true, localNode };
  } finally {
    autoHealMultiBootInFlight = false;
  }
}

function showThrottledOfflineSlotToast(focused) {
  const key = `${focused.slot}:${focused.nodeId}`;
  const now = Date.now();
  if (key === lastOfflineSlotToastKey && now - lastOfflineSlotToastAt < 15000) {
    return;
  }
  lastOfflineSlotToastKey = key;
  lastOfflineSlotToastAt = now;
  const sib = focused.activeMultiBootSibling;
  const msg = sib
    ? `Máy /${focused.slot} (${focused.nodeName}) đang tắt vì cùng máy này đang chạy ${sib.nodeName} (/${sib.slot || '?'}) — đã chặn ghi nhầm.`
    : `Máy /${focused.slot} (${focused.nodeName}) đang Offline — đã chặn để tránh ghi nhầm cài đặt sang Máy /1.`;
  showToast(`⚠️ ${msg}`);
}

async function slotApiFetch(apiPath, opts = {}) {
  const focused = getFocusedSlotNode();
  if (!focused || focused.isSelf) {
    return fetch(apiPath, opts);
  }
  const localBase = await ensureLocalAgentBaseUrlForNode(focused.nodeId);
  if (localBase) {
    try {
      const localRes = await fetch(`${localBase}${apiPath}`, {
        ...opts,
        mode: 'cors',
        cache: 'no-store'
      });
      if (localRes.status !== 401 && localRes.status !== 403 && localRes.status !== 404) {
        const methodUpper = String(opts?.method || 'GET').toUpperCase();
        if (localRes.ok && methodUpper !== 'GET') {
          fetch('/api/mesh/sync', { method: 'POST' }).catch(() => {});
        }
        return localRes;
      }
    } catch {}
  }
  if (!focused.online) {
    const healed = await tryAutoHealMultiBootSlot(focused);
    if (healed.switched) {
      return slotApiFetch(apiPath, opts);
    }
    showThrottledOfflineSlotToast(focused);
    const msg = `Máy /${focused.slot} (${focused.nodeName}) đang Offline — đã chặn để tránh ghi nhầm cài đặt sang Máy /1.`;
    return {
      ok: false,
      status: 503,
      json: async () => ({ ok: false, error: msg })
    };
  }
  const res = await fetch(`/${focused.slot}${apiPath}`, opts);
  if (res.status === 401) {
    showToast(`⚠️ Máy /${focused.slot} (${focused.nodeName}) cần cập nhật bản TunLink mới nhất để chỉnh cài đặt qua /${focused.slot} (đã chặn ghi nhầm sang Máy /1).`);
  }
  return res;
}

async function probeLocalTunLinkAgent(ports = [48788]) {
  const uniquePorts = Array.from(new Set((Array.isArray(ports) && ports.length ? ports : [48788]).map((p) => Number(p) || 48788)));
  const candidates = [];
  for (const p of uniquePorts) {
    candidates.push(`http://127.0.0.1:${p}/api/health`);
    candidates.push(`http://localhost:${p}/api/health`);
  }

  const probeOne = async (endpoint) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    try {
      const res = await fetch(endpoint, { mode: 'cors', cache: 'no-store', signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error('not ok');
      const data = await res.json();
      if (data && data.app === 'TunLink' && data.nodeId) {
        let localPort = 48788;
        try { localPort = Number(new URL(endpoint).port) || 48788; } catch {}
        return {
          ...data,
          localBaseUrl: endpoint.replace(/\/api\/health$/, ''),
          localPort
        };
      }
      throw new Error('invalid payload');
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  };

  try {
    return await Promise.any(candidates.map((ep) => probeOne(ep)));
  } catch {
    return null;
  }
}

let localBrowserAgent = null;
let localBrowserOwnPin = null;
let localBrowserPinProbePromise = null;

function getCandidateLocalAgentPorts() {
  const ports = [48788];
  const winPort = Number(window.location.port);
  if (Number.isInteger(winPort) && winPort > 0 && winPort !== 80 && winPort !== 443) {
    ports.push(winPort);
  }
  for (const n of (meshData?.nodes || [])) {
    if (!n?.lanUrl) continue;
    try {
      const p = Number(new URL(n.lanUrl).port);
      if (Number.isInteger(p) && p > 0) ports.push(p);
    } catch {}
    if (ports.length >= 6) break;
  }
  return Array.from(new Set(ports)).slice(0, 4);
}

async function refreshLocalBrowserIdentityAndPin(force = false) {
  if (!force && localBrowserOwnPin && (Date.now() - localBrowserOwnPin.fetchedAt) < 15000) {
    return localBrowserOwnPin;
  }
  if (!force && !localBrowserOwnPin && localBrowserAgent?.nodeId && (Date.now() - (localBrowserAgent.aclCheckedAt || 0)) < 15000) {
    return null;
  }
  if (!force && localBrowserPinProbePromise) {
    return localBrowserPinProbePromise;
  }
  localBrowserPinProbePromise = (async () => {
    try {
      const agent = await probeLocalTunLinkAgent(getCandidateLocalAgentPorts());
      if (!agent || !agent.localBaseUrl) {
        localBrowserAgent = null;
        localBrowserOwnPin = null;
        if (typeof updateVersionBadgeDisplay === 'function') updateVersionBadgeDisplay();
        return null;
      }
      localBrowserAgent = { ...agent, probedAt: Date.now(), aclCheckedAt: Date.now() };
      if (typeof updateVersionBadgeDisplay === 'function') updateVersionBadgeDisplay();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 1500);
      try {
        const res = await fetch(`${agent.localBaseUrl}/api/control-acl`, {
          mode: 'cors',
          cache: 'no-store',
          signal: ctrl.signal
        });
        clearTimeout(timer);
        if (res.ok) {
          const data = await res.json();
          const pinVal = String(data?.controlPin || data?.pairPassword || '').trim();
          if (data?.pinVisible && pinVal) {
            localBrowserOwnPin = {
              nodeId: data.nodeId || agent.nodeId,
              controlPin: pinVal,
              pairPassword: String(data?.pairPassword || pinVal),
              permissions: Array.isArray(data?.permissions) ? data.permissions : [],
              localBaseUrl: agent.localBaseUrl,
              fetchedAt: Date.now()
            };
          } else {
            localBrowserOwnPin = null;
          }
        }
      } catch {
        clearTimeout(timer);
      }
      renderPairPasswordDisplay();
      updateRemoteJoinSwarmBanner();
      if (meshData?.nodes) {
        lastHomeGridFp = '';
        renderHomeMachineTiles(meshData.nodes);
      }
      if (typeof activeHomeDetailNodeId === 'string' && activeHomeDetailNodeId) {
        updateHomeDetailHeader(activeHomeDetailNodeId);
        if (activeHomeDetailNodeId === localBrowserAgent?.nodeId) {
          const mswTxt = document.getElementById('msw-os-pill')?.textContent || '';
          const malTxt = document.getElementById('mal-status-pill')?.textContent || '';
          const msetTxt = document.getElementById('mset-summary-pill')?.textContent || '';
          if (mswTxt.includes('🔒') || malTxt.includes('🔒') || msetTxt.includes('🔒')) {
            loadMachineSetupPanel(activeHomeDetailNodeId);
          }
        }
      }
      return localBrowserOwnPin;
    } finally {
      localBrowserPinProbePromise = null;
    }
  })();
  return localBrowserPinProbePromise;
}

function getVerifiedOwnPinInfo(targetNodeId) {
  const wantedId = String(targetNodeId || '').trim();
  if (!wantedId) return null;
  if (meshData?.pinVisible === true && wantedId === meshData?.selfNodeId) {
    const sessionPin = String(meshData?.controlPin || meshData?.pairPassword || '').trim();
    if (sessionPin) {
      return { pin: sessionPin, source: 'session', localBaseUrl: '' };
    }
  }
  if (localBrowserOwnPin && localBrowserOwnPin.nodeId === wantedId) {
    const localPin = String(localBrowserOwnPin.controlPin || localBrowserOwnPin.pairPassword || '').trim();
    if (localPin) {
      return { pin: localPin, source: 'local-agent', localBaseUrl: localBrowserOwnPin.localBaseUrl || '' };
    }
  }
  return null;
}

let pendingLocalAclRetryFn = null;

function getLocalAgentBaseUrlForNode(nodeId) {
  const cleanId = String(nodeId || '').trim();
  if (!cleanId || cleanId === meshData?.selfNodeId) return '';
  if (localBrowserOwnPin?.nodeId === cleanId && localBrowserOwnPin?.localBaseUrl) {
    return localBrowserOwnPin.localBaseUrl;
  }
  if (localBrowserAgent?.nodeId === cleanId && localBrowserAgent?.localBaseUrl) {
    return localBrowserAgent.localBaseUrl;
  }
  if (loginLocalAgent?.nodeId === cleanId && loginLocalAgent?.localBaseUrl) {
    return loginLocalAgent.localBaseUrl;
  }
  return '';
}

function isConfirmedPhysicalLocalNode(nodeId) {
  const cleanId = String(nodeId || '').trim();
  if (!cleanId) return false;
  if (cleanId === meshData?.selfNodeId && meshData?.isLocal) return true;
  const knownLocalId = localBrowserOwnPin?.nodeId || localBrowserAgent?.nodeId || loginLocalAgent?.nodeId || '';
  if (knownLocalId) return knownLocalId === cleanId;
  if (
    meshData?.viewerHintNodeId === cleanId &&
    (meshData?.viewerHintReason === 'peer-ip' || meshData?.viewerHintReason === 'self-secondary-slot')
  ) {
    return true;
  }
  return false;
}

function isPhysicalLocalTarget(nodeId) {
  const cleanId = String(nodeId || '').trim();
  if (!cleanId) return false;
  if (isConfirmedPhysicalLocalNode(cleanId)) return true;
  const knownLocalId = localBrowserOwnPin?.nodeId || localBrowserAgent?.nodeId || loginLocalAgent?.nodeId || '';
  if (knownLocalId) return knownLocalId === cleanId;
  const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === cleanId);
  if (activeSlotNum && targetNode && Number(targetNode.slot) === Number(activeSlotNum)) {
    return true;
  }
  return false;
}

async function ensureLocalAgentBaseUrlForNode(nodeId) {
  const cleanId = String(nodeId || '').trim();
  if (!cleanId || cleanId === meshData?.selfNodeId) return '';
  const cached = getLocalAgentBaseUrlForNode(cleanId);
  if (cached) return cached;
  if (localBrowserPinProbePromise) {
    await localBrowserPinProbePromise.catch(() => null);
    const afterWait = getLocalAgentBaseUrlForNode(cleanId);
    if (afterWait) return afterWait;
  }
  if (!localBrowserAgent?.aclCheckedAt || isPhysicalLocalTarget(cleanId)) {
    await refreshLocalBrowserIdentityAndPin(false).catch(() => null);
  }
  return getLocalAgentBaseUrlForNode(cleanId);
}

async function meshOrLocalFetch(targetNodeId, {
  localPath,
  meshPath,
  method = 'GET',
  headers,
  localHeaders,
  meshHeaders,
  localBody,
  meshBody
} = {}) {
  const cleanId = String(targetNodeId || '').trim();
  if (cleanId && cleanId !== meshData?.selfNodeId && localPath) {
    const localBase = await ensureLocalAgentBaseUrlForNode(cleanId);
    if (localBase) {
      try {
        const localRes = await fetch(`${localBase}${localPath}`, {
          method,
          headers: localHeaders || headers,
          body: localBody,
          mode: 'cors',
          cache: 'no-store'
        });
        if (localRes.status !== 401 && localRes.status !== 403 && localRes.status !== 404) {
          return localRes;
        }
      } catch {}
    }
  }
  return fetch(meshPath, {
    method,
    headers: meshHeaders || headers,
    body: meshBody
  });
}
window.meshOrLocalFetch = meshOrLocalFetch;
window.handleControlPermissionError = handleControlPermissionError;

function applyAutoRedirectSlot(slotNum, nodeName = '') {
  const num = Number(slotNum);
  if (!Number.isInteger(num) || num < 2) return false;
  activeSlotNum = num;
  syncSidebarPermalinkHrefs();
  const targetPath = `/${num}${window.location.hash || ''}`;
  if (window.location.pathname !== `/${num}`) {
    history.replaceState({ slot: num, autoRedirected: true }, '', targetPath);
  }
  if (window.innerWidth <= 820) {
    document.body.classList.toggle('mob-view-workspace', true);
    document.body.classList.toggle('mob-view-fleet', false);
  }
  pendingAutoRedirectToast = `🔀 Tự động chuyển sang Máy /${num}${nodeName ? ` (${nodeName})` : ''} đúng theo ID máy này!`;
  return true;
}

async function maybeAutoRedirectSecondaryMachine(sess) {
  const pathNow = window.location.pathname || '/';
  if (pathNow !== '/' && pathNow !== '/index.html') return false;

  const sp = new URLSearchParams(window.location.search || '');
  if (sp.get('all') === '1' || sp.get('stay') === '1' || sp.get('slot') === 'all') return false;
  try {
    if (sessionStorage.getItem('tunlink_manual_root') === '1') return false;
  } catch {}

  // 1. High-confidence local self-slot detection (secondary localhost opening "/")
  if (
    sess?.isLocal &&
    sess?.detectedSlot &&
    sess.detectedSlot > 1 &&
    sess.detectedReason === 'self-secondary-slot'
  ) {
    return applyAutoRedirectSlot(sess.detectedSlot, sess.detectedNodeName || '');
  }

  // 2. Exact local TunLink agent probe FIRST (critical for Multi-Boot PCs sharing the same LAN IP & MAC!)
  if (!sess?.isLocal) {
    const localAgent = await probeLocalTunLinkAgent(sess?.probePorts || [48788]);
    if (localAgent && localAgent.nodeId) {
      localBrowserAgent = { ...localAgent, probedAt: Date.now() };
      if (typeof updateVersionBadgeDisplay === 'function') updateVersionBadgeDisplay();
      if (localAgent.nodeId === sess?.nodeId && (!sess?.selfSlot || sess.selfSlot === 1)) {
        return false; // Explicitly confirmed this browser is on Hub Machine #1
      }
      try {
        const r = await fetch(`/api/slots/resolve?nodeId=${encodeURIComponent(localAgent.nodeId)}`);
        if (r.ok) {
          const info = await r.json();
          if (info.matched && info.slot && (info.slot > 1 || !info.isSelf)) {
            return applyAutoRedirectSlot(info.slot, info.nodeName || localAgent.nodeName || '');
          }
        }
      } catch {}
      return false;
    }
  }

  // 3. Fallback server hint (LAN IP match or unique desktop OS when local agent probe didn't respond)
  if (sess?.detectedSlot && sess.detectedSlot > 1) {
    return applyAutoRedirectSlot(sess.detectedSlot, sess.detectedNodeName || '');
  }
  return false;
}

function safeReloadAfterUpdate(opts = {}) {
  if (window.TunLinkSafeReload?.beginUpdateReload) {
    return window.TunLinkSafeReload.beginUpdateReload({
      minDelayMs: 6000,
      ...opts
    });
  }
  const delay = Math.max(5500, Math.min(10000, Number(opts?.minDelayMs) || 6500));
  return setTimeout(() => window.location.reload(), delay);
}

function updateVersionBadgeDisplay() {
  const badgeEl = document.getElementById('badge-version');
  if (!badgeEl) return;
  if (typeof window.__tunlinkInitialUiVersion !== 'string') {
    const rawTxt = String(badgeEl.textContent || '');
    const verMatch = rawTxt.match(/\d+\.\d+\.\d+/);
    window.__tunlinkInitialUiVersion = verMatch ? verMatch[0] : '';
  }

  const hubVer = String(meshData?.version || '').trim();
  const hasSeparateLocal = Boolean(
    localBrowserAgent?.nodeId &&
    (!meshData?.selfNodeId || localBrowserAgent.nodeId !== meshData.selfNodeId)
  );
  const localVer = hasSeparateLocal && localBrowserAgent?.version
    ? String(localBrowserAgent.version).trim()
    : '';
  const localName = localBrowserAgent?.nodeName || localBrowserAgent?.nodeId || 'Máy này';

  if (localVer && hubVer && typeof compareSemverVersions === 'function' && compareSemverVersions(localVer, hubVer) < 0) {
    badgeEl.textContent = `v${hubVer} • Máy này: v${localVer}`;
    badgeEl.classList.add('is-local-outdated');
    badgeEl.title = `Hub đang ở v${hubVer}, nhưng TunLink chạy trên máy này (${localName}) vẫn đang ở v${localVer}. Bấm để cập nhật máy này.`;
  } else if (localVer && hubVer && typeof compareSemverVersions === 'function' && compareSemverVersions(localVer, hubVer) > 0) {
    badgeEl.textContent = `v${hubVer} • Máy này: v${localVer}`;
    badgeEl.classList.remove('is-local-outdated');
    badgeEl.title = `Hub: v${hubVer} • Máy này (${localName}): v${localVer}`;
  } else if (hubVer) {
    badgeEl.textContent = `v${hubVer}`;
    badgeEl.classList.remove('is-local-outdated');
    badgeEl.title = `Phiên bản TunLink: v${hubVer}`;
  }
}

document.getElementById('badge-version')?.addEventListener('click', (e) => {
  const badgeEl = document.getElementById('badge-version');
  if (badgeEl?.classList.contains('is-local-outdated')) {
    e.preventDefault();
    e.stopPropagation();
    if (typeof window.updateLocalViewerMachineNow === 'function') {
      window.updateLocalViewerMachineNow();
    }
  }
});

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add('hidden'), 3800);
}
window.showToast = showToast;

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeJsAttr(str) {
  return escapeHtml(
    String(str ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/\r?\n/g, ' ')
  );
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function platformBadge(platform) {
  if (platform === 'win32') return '🪟 Windows';
  if (platform === 'linux') return '🐧 Linux/Ubuntu';
  if (platform === 'darwin') return '🍎 macOS';
  return `💻 ${platform || 'OS'}`;
}

async function readJsonResponseSafe(res, fallback = {}) {
  try {
    const raw = await res.text();
    if (!raw || !raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

let meshFetchInFlight = null;
let meshNextPollAt = 0;

function scheduleMeshPoll(delayMs = null) {
  clearTimeout(meshPollTimer);
  meshPollTimer = null;
  if (!meshData && document.getElementById('web-shell')?.classList.contains('hidden')) return;
  if (document.hidden) return;
  const activeCount = Number(meshData?.liveMatrix?.activeCount) || 0;
  const waitMs = delayMs !== null ? delayMs : (activeCount > 0 ? 2200 : 4000);
  meshNextPollAt = Date.now() + waitMs;
  meshPollTimer = setTimeout(() => {
    fetchMesh();
  }, waitMs);
}

async function fetchMesh() {
  if (meshFetchInFlight) return meshFetchInFlight;
  meshFetchInFlight = (async () => {
    try {
      const res = await fetch('/api/mesh/nodes');
      if (res.status === 401) {
        clearTimeout(meshPollTimer);
        meshPollTimer = null;
        showWebLoginGate('🔒 Phiên thiết bị đã hết hạn hoặc bị thu hồi. Vui lòng nhập mật khẩu để đăng nhập lại.');
        return;
      }
      if (!res.ok) return;
      const parsed = await readJsonResponseSafe(res, null);
      if (!parsed || typeof parsed !== 'object') return;
      meshData = parsed;
      if (Array.isArray(meshData.swarms)) {
        swarmMembershipsFallback = null;
      } else if (!swarmFallbackAttempted) {
        fetchSwarmMembershipsFallback();
      }
      if (isRemoteSlotFocused()) {
        await syncFocusedSlotSettings(false);
      } else {
        focusedSlotSettings = null;
      }
      renderAll();
      if (pendingAutoRedirectToast) {
        const msg = pendingAutoRedirectToast;
        pendingAutoRedirectToast = '';
        showToast(msg);
      }
      if (typeof window.onModelLabMeshUpdated === 'function') {
        try { window.onModelLabMeshUpdated(meshData.nodes || [], meshData); } catch {}
      }
      if (typeof window.onAllianceMeshUpdated === 'function') {
        try { window.onAllianceMeshUpdated(meshData.nodes || [], meshData); } catch {}
      }
      if (window.TunLinkCustomizations && typeof window.TunLinkCustomizations.onMeshUpdated === 'function') {
        try { window.TunLinkCustomizations.onMeshUpdated(meshData); } catch {}
      }
    } catch {
      // ignore transient poll error
    } finally {
      meshFetchInFlight = null;
      scheduleMeshPoll();
    }
  })();
  return meshFetchInFlight;
}

function renderPending(pending) {
  const incoming = pending?.incoming || [];
  const outgoing = pending?.outgoing || [];
  const joinIncoming = pending?.joinIncoming || [];
  const joinOutgoing = pending?.joinOutgoing || [];
  const fingerprint = JSON.stringify({
    inIds: incoming.map((r) => ({ id: r.reqId, wc: r.waitingClaim, err: r.lastError })),
    outIds: outgoing.map((r) => r.reqId),
    joinInIds: joinIncoming.map((r) => ({ id: r.reqId, wc: r.waitingClaim, err: r.lastError, vc: r.verificationCode })),
    joinOutIds: joinOutgoing.map((r) => ({ id: r.reqId, st: r.status, vc: r.verificationCode }))
  });

  const section = document.getElementById('pending-section');
  if (incoming.length === 0 && outgoing.length === 0 && joinIncoming.length === 0 && joinOutgoing.length === 0) {
    lastPendingFingerprint = fingerprint;
    section.classList.add('hidden');
    section.innerHTML = '';
    return;
  }

  if (fingerprint === lastPendingFingerprint) return;
  lastPendingFingerprint = fingerprint;
  section.classList.remove('hidden');

  const inHtml = incoming
    .map(
      (r) => `
      <div class="pending-card">
        <div class="pending-info">
          <strong>🔔 Yêu cầu liên kết từ ${escapeHtml(r.fromNodeName)} (${escapeHtml(r.fromUrl || 'Remote')} • ${platformBadge(r.fromPlatform)})</strong>
          <span class="muted">${
            r.waitingClaim
              ? '⏳ Đã lưu xác nhận — đang chờ máy kia (sau NAT) tự hoàn tất đồng bộ khóa...'
              : r.lastError
              ? `❌ ${escapeHtml(r.lastError)}`
              : `Máy này đã nhập đúng mật khẩu của bạn. Nhập mật khẩu của <strong>${escapeHtml(r.fromNodeName)}</strong> để xác nhận liên kết 2 chiều:`
          }</span>
        </div>
        <form class="pending-actions" onsubmit="approvePairing(event, '${escapeJsAttr(r.reqId)}')">
          <input id="approve-pw-${escapeHtml(r.reqId)}" type="text" inputmode="numeric" placeholder="Mã số của ${escapeHtml(r.fromNodeName)}" required />
          <button type="button" class="btn btn-secondary btn-xs" onclick="openPairKeypadModal('approve', { reqId: '${escapeJsAttr(r.reqId)}', fromNodeName: '${escapeJsAttr(r.fromNodeName)}' })">🔢 Phím số ảo</button>
          <button type="submit" class="btn btn-primary btn-xs">✅ Xác nhận</button>
          <button type="button" class="btn btn-danger-xs" onclick="rejectPairing('${escapeJsAttr(r.reqId)}')">❌ Từ chối</button>
        </form>
      </div>`
    )
    .join('');

  const outHtml = outgoing
    .map(
      (r) => `
      <div class="pending-card outgoing">
        <div class="pending-info">
          <strong>⏳ Đang chờ ${escapeHtml(r.targetNodeName)} (${escapeHtml(r.targetUrl || '')}) xác nhận...</strong>
          <span class="muted">Hãy sang máy <strong>${escapeHtml(r.targetNodeName)}</strong> và nhập mật khẩu của máy này: <code>${escapeHtml(meshData.pairPassword)}</code></span>
        </div>
        <div class="pending-actions">
          <button type="button" class="btn btn-ghost btn-xs" onclick="cancelOutgoing('${escapeHtml(r.reqId)}')">Hủy yêu cầu</button>
        </div>
      </div>`
    )
    .join('');

  const joinInHtml = joinIncoming
    .map((r) => {
      const safeReq = escapeHtml(r.reqId).replace(/'/g, "\\'");
      return `
      <div class="pending-card">
        <div class="pending-info">
          <strong>🤝 Yêu cầu gia nhập Swarm từ ${escapeHtml(r.fromNodeName)} (${escapeHtml(r.fromUrl || 'Remote')} • ${platformBadge(r.fromPlatform)})</strong>
          <span class="muted">${
            r.waitingClaim
              ? '⏳ Đã duyệt — đang chờ máy kia hoàn tất đồng bộ khóa...'
              : r.lastError
              ? `❌ ${escapeHtml(r.lastError)}`
              : `Mã đối chiếu: <code>${escapeHtml(r.verificationCode || '—')}</code> • Duyệt để máy này gia nhập Swarm (mặc định chỉ chat AI/Inbox, hoặc bấm Duyệt + Cấp quyền ĐK).`
          }</span>
        </div>
        <div class="pending-actions">
          <button type="button" class="btn btn-primary btn-xs" onclick="approveSwarmJoin('${safeReq}', false)">✅ Duyệt Gia nhập</button>
          <button type="button" class="btn btn-accent btn-xs" onclick="approveSwarmJoin('${safeReq}', true)">👑 Duyệt + Cấp quyền ĐK</button>
          <button type="button" class="btn btn-danger-xs" onclick="rejectSwarmJoin('${safeReq}')">❌ Từ chối</button>
        </div>
      </div>`;
    })
    .join('');

  const joinOutHtml = joinOutgoing
    .map((r) => {
      const safeReq = escapeHtml(r.reqId).replace(/'/g, "\\'");
      const hubLabel = r.hubNodeName || r.targetNodeName || 'Chủ Swarm';
      return `
      <div class="pending-card outgoing">
        <div class="pending-info">
          <strong>⏳ Đang chờ ${escapeHtml(hubLabel)} duyệt gia nhập... (Mã đối chiếu: <code>${escapeHtml(r.verificationCode || '—')}</code>)</strong>
          <span class="muted">${r.error ? `❌ ${escapeHtml(r.error)}` : 'Yêu cầu gia nhập Swarm đã gửi đi — hãy bấm Duyệt trên máy chủ Swarm.'}</span>
        </div>
        <div class="pending-actions">
          <button type="button" class="btn btn-ghost btn-xs" onclick="cancelSwarmJoin('${safeReq}')">Hủy</button>
        </div>
      </div>`;
    })
    .join('');

  section.innerHTML = joinInHtml + joinOutHtml + inHtml + outHtml;
}

function renderDiscovered(discovered) {
  const el = document.getElementById('discovered-list');
  if (!el) return;
  const fingerprint = JSON.stringify(
    discovered.map((d) => ({ id: d.nodeId, name: d.nodeName, url: d.endpointUrl, pub: d.publicUrl, p: d.platform }))
  );
  if (fingerprint === lastDiscoveredFingerprint) return;
  lastDiscoveredFingerprint = fingerprint;
  if (discovered.length === 0) {
    el.innerHTML = '<p class="muted">Chưa thấy máy chưa liên kết nào trong LAN. Bật TunLink trên máy khác cùng LAN hoặc nhập Domain từ xa ở ô dưới.</p>';
    return;
  }

  el.innerHTML = discovered
    .map(
      (d) => {
        const ep = d.endpointUrl || `http://${d.lanIp}:${d.httpPort}`;
        const srcBadge = d.source === 'remote-domain' ? '🌐 Domain' : '🏠 LAN';
        const safeId = escapeHtml(d.nodeId).replace(/'/g, "\\'");
        const safeName = escapeHtml(d.nodeName).replace(/'/g, "\\'");
        const safeEp = escapeHtml(ep).replace(/'/g, "\\'");
        return `
      <div class="node-item">
        <div class="node-top">
          <span class="node-title">${escapeHtml(d.nodeName)}</span>
          <span class="pill pill-blue">${srcBadge} • ${platformBadge(d.platform)}</span>
        </div>
        <div class="node-meta">
          Địa chỉ: <code>${escapeHtml(ep)}</code>${d.publicUrl && d.publicUrl !== ep ? `<br/>Domain: <code>${escapeHtml(d.publicUrl)}</code>` : ''}
        </div>
        <div class="btn-group mt-8">
          <button type="button" class="btn btn-primary btn-xs" onclick="openPairKeypadModal('initiate', { targetNodeId: '${safeId}', targetNodeName: '${safeName}', targetUrl: '${safeEp}' })">🔢 Kết nối (Nhập mã)</button>
          <button type="button" class="btn btn-danger-xs" onclick="blockPeer('${safeId}', '${safeName}')">🚫 Ẩn</button>
        </div>
      </div>`;
      }
    )
    .join('');
}

function renderAll() {
  if (!meshData) return;
  const nodes = meshData.nodes || [];
  const visibleNodes = getVisibleMeshNodes(nodes);
  const discovered = meshData.discovered || [];
  const onlineNodes = visibleNodes.filter((n) => n.online);

  // Multi-Swarm switcher, "Swarm của tôi" panel, filter toggles & job selectors
  renderMultiSwarmUI();
  updateRemoteJoinSwarmBanner();
  if (typeof window.onMobileSyncMeshUpdated === 'function') {
    try { window.onMobileSyncMeshUpdated(visibleNodes, meshData); } catch {}
  }

  if (window.TunLinkTopology && typeof window.TunLinkTopology.update === 'function') {
    window.TunLinkTopology.update(meshData, meshData.liveMatrix || null);
  }

  // Stats
  document.getElementById('stat-nodes').textContent = `${onlineNodes.length}/${visibleNodes.length}`;
  const activeWfCount = Number(meshData.workflowsSummary?.activeCount ?? (meshData.swarm?.jobs || []).filter((j) => j && ['planning', 'running', 'reviewing', 'syncing', 'verifying'].includes(j.status)).length);
  const statWfEl = document.getElementById('stat-workflows');
  if (statWfEl) {
    statWfEl.textContent = activeWfCount > 0
      ? `${activeWfCount} đang chạy`
      : (meshData.workflowsSummary?.globalPresetName || '0 đang chạy');
  }
  const navWfBadge = document.getElementById('nav-workflow-badge');
  if (navWfBadge) {
    navWfBadge.textContent = String(activeWfCount);
    navWfBadge.classList.toggle('hidden', activeWfCount <= 0);
  }
  if (document.getElementById('tab-workflow')?.classList.contains('active') && typeof loadWorkflowOverview === 'function') {
    loadWorkflowOverview(false);
  }
  const totalRam = onlineNodes.reduce((s, n) => s + (n.ram?.totalGb || 0), 0);
  const totalVram = onlineNodes.reduce((s, n) => s + (n.gpu?.vramGb || 0), 0);
  document.getElementById('stat-resources').textContent = `${Math.round(totalRam)} GB RAM / ${Math.round(totalVram * 10) / 10} GB VRAM`;
  document.getElementById('stat-aihub').textContent = meshData.aiHub
    ? `${meshData.aiHub.nodeName} (${meshData.aiHub.model})`
    : 'Chưa có Ollama chạy';
  if (typeof renderSettingsLocalAiNodes === 'function') {
    renderSettingsLocalAiNodes(nodes);
  }

  // Version & Auto-Update status (slot-scoped when viewing /2, /3...)
  const focusedSlotNode = getFocusedSlotNode();
  if (focusedSlotNode && !focusedSlotNode.isSelf && !focusedSlotNode.online) {
    tryAutoHealMultiBootSlot(focusedSlotNode).then((healed) => {
      if (healed?.switched) renderMesh();
    }).catch(() => {});
  }
  const isRemoteSettings = Boolean(focusedSlotNode && !focusedSlotNode.isSelf);
  const settingsSrc = getEffectiveSettingsSource();
  const settingsNodeId = focusedSlotNode ? focusedSlotNode.nodeId : (meshData.selfNodeId || '');
  const settingsTargetChanged = settingsNodeId !== lastRenderedSettingsNodeId;
  lastRenderedSettingsNodeId = settingsNodeId;

  const settingsScopeEl = document.getElementById('slot-settings-scope-banner');
  if (settingsScopeEl) {
    if (isRemoteSettings) {
      settingsScopeEl.classList.remove('hidden');
      const sib = focusedSlotNode.activeMultiBootSibling;
      if (focusedSlotSettings?.error) {
        const sibBtn = sib && sib.slot
          ? `<button type="button" class="btn btn-accent btn-xs" onclick="selectMachineSlot(${Number(sib.slot)})">🔀 Chuyển sang /${Number(sib.slot)} (${escapeHtml(sib.nodeName)})</button>`
          : '';
        settingsScopeEl.className = 'slot-focus-banner mt-8';
        settingsScopeEl.innerHTML = `<div class="slot-focus-title"><span class="slot-num">/${focusedSlotNode.slot}</span><strong>⚠️ ${escapeHtml(focusedSlotSettings.error)}</strong>${sib ? `<span class="muted small-text">(Cùng PC đang chạy ${escapeHtml(sib.nodeName)})</span>` : ''}${sibBtn}</div>`;
      } else {
        settingsScopeEl.className = 'slot-focus-banner mt-8';
        settingsScopeEl.innerHTML = `<div class="slot-focus-title"><span class="slot-num">/${focusedSlotNode.slot}</span><strong>⚙️ Đang xem &amp; chỉnh cài đặt của Máy /${focusedSlotNode.slot}: ${escapeHtml(focusedSlotNode.nodeName)}</strong><span class="muted small-text">(Thay đổi sẽ lưu trực tiếp lên máy này, không đụng Máy /1)</span></div>`;
      }
    } else {
      settingsScopeEl.classList.add('hidden');
      settingsScopeEl.innerHTML = '';
    }
  }

  const sidebarSummary = document.getElementById('sidebar-settings-summary');
  if (sidebarSummary) {
    sidebarSummary.textContent = isRemoteSettings
      ? `Cài đặt Máy /${focusedSlotNode.slot} (${focusedSlotNode.nodeName}): Mã PIN điều khiển, tên máy & cập nhật`
      : 'Cài đặt Mã PIN điều khiển, tên máy & tự động cập nhật';
  }
  const nodeNameInput = document.getElementById('input-node-name');
  if (nodeNameInput && document.activeElement !== nodeNameInput) {
    nodeNameInput.placeholder = isRemoteSettings
      ? `Đổi tên hiển thị của Máy /${focusedSlotNode.slot} (${focusedSlotNode.nodeName})...`
      : 'Đổi tên hiển thị của máy này...';
  }

  updateVersionBadgeDisplay();
  if (meshData.version || meshData.updater?.status) {
    window.TunLinkSafeReload?.notifyServerState({
      version: meshData.version || '',
      updaterStatus: meshData.updater?.status || ''
    });
  }
  if (meshData.version && !window.TunLinkSafeReload) {
    if (
      window.__tunlinkInitialUiVersion &&
      meshData.version !== window.__tunlinkInitialUiVersion &&
      !window.__tunlinkVersionReloadScheduled
    ) {
      let alreadyReloadedVer = '';
      try { alreadyReloadedVer = sessionStorage.getItem('tunlink_reloaded_ver') || ''; } catch {}
      if (alreadyReloadedVer !== meshData.version) {
        window.__tunlinkVersionReloadScheduled = true;
        try { sessionStorage.setItem('tunlink_reloaded_ver', meshData.version); } catch {}
        if (typeof showToast === 'function') {
          showToast(`🔄 Máy chủ đã cập nhật lên v${meshData.version} — đang chờ ổn định (6s) để làm mới giao diện...`);
        }
        safeReloadAfterUpdate({ reason: 'version-changed', targetVersion: meshData.version, minDelayMs: 6000 });
      }
    }
  }
  const upd = settingsSrc?.updater;
  if (upd) {
    const chk = document.getElementById('chk-autoupdate');
    if (chk && document.activeElement !== chk) {
      chk.checked = Boolean(upd.autoUpdate);
    }
    const chkMain = document.getElementById('chk-autoupdate-main');
    if (chkMain && document.activeElement !== chkMain) {
      chkMain.checked = Boolean(upd.autoUpdate);
    }
    const selSrc = document.getElementById('sel-update-source');
    if (selSrc && document.activeElement !== selSrc && upd.updateSourcePreference) {
      if (Array.from(selSrc.options).some((o) => o.value === upd.updateSourcePreference)) {
        selSrc.value = upd.updateSourcePreference;
      }
    }
    const selInt = document.getElementById('sel-autoupdate-interval');
    if (selInt && document.activeElement !== selInt && upd.intervalMin) {
      const val = String(upd.intervalMin);
      if (Array.from(selInt.options).some((o) => o.value === val)) selInt.value = val;
    }
    const sPill = document.getElementById('upd-settings-pill');
    if (sPill) {
      if (upd.pinnedVersion?.commit || upd.detached) {
        sPill.className = 'pill pill-busy';
        sPill.textContent = `↩️ Đang ghim ${upd.pinnedVersion?.version || upd.currentCommit || 'bản cũ'}`;
      } else {
        sPill.className = `pill ${upd.autoUpdate ? 'pill-ok' : 'pill-off'}`;
        sPill.textContent = upd.autoUpdate ? `Auto-Update: Bật (${upd.intervalMin || 10}p)` : 'Auto-Update: Đang tắt';
      }
    }
    const pinBanner = document.getElementById('upd-pinned-banner');
    if (pinBanner) {
      if (upd.pinnedVersion?.commit || upd.detached) {
        pinBanner.classList.remove('hidden');
        pinBanner.innerHTML = `
          <span>↩️ Bạn đang chạy bản Rollback <strong>${escapeHtml(upd.pinnedVersion?.version || upd.currentCommit || '')}</strong> (${escapeHtml(upd.currentCommit || '')}). Auto-Update đã tự tạm tắt để giữ nguyên phiên bản này.</span>
          <button type="button" class="btn btn-primary btn-xs" onclick="document.getElementById('btn-settings-update-latest')?.click()">⬆️ Quay lại bản mới nhất</button>`;
      } else {
        pinBanner.classList.add('hidden');
      }
    }
  }
  const ap = settingsSrc?.autoPush;
  if (ap) {
    const chkAp = document.getElementById('chk-autopush');
    if (chkAp && document.activeElement !== chkAp) {
      chkAp.checked = Boolean(ap.enabled);
    }
    const apStatus = document.getElementById('autopush-status');
    if (apStatus) {
      const targetTag = ap.publishName ? ` (${ap.publishName})` : '';
      if (ap.status === 'pushing') apStatus.textContent = `⏳ Đang copy sạch sang${targetTag} & đẩy GitHub...`;
      else if (ap.status === 'pending') apStatus.textContent = `🕒 Phát hiện sửa code — chuẩn bị đồng bộ${targetTag}...`;
      else if (ap.status === 'blocked-secret') apStatus.textContent = `🛡️ ${ap.lastError || 'Đã chặn dữ liệu nhạy cảm!'}`;
      else if (ap.status === 'needs-auth') apStatus.textContent = `🔐 ${ap.lastError || 'Cần chạy Setup-GitHub-Login.bat 1 lần'}`;
      else if (ap.status === 'error' || ap.status === 'disabled') apStatus.textContent = `⚠️ ${ap.lastError || 'Lỗi push'}`;
      else if (ap.lastCommit) apStatus.textContent = `✅ Đã đồng bộ${targetTag} (${ap.lastCommit})`;
      else apStatus.textContent = ap.enabled ? `🛡️ Auto-Push${targetTag}: Bật` : `Auto-Push${targetTag}: Tắt`;
    }
  }
  if (upd) {
    const pill = document.getElementById('update-pill');
    if (pill) {
      const commitTag = upd.currentCommit ? ` (${upd.currentCommit})` : '';
      if (upd.status === 'updating' || upd.status === 'restarting') {
        pill.className = 'pill pill-busy desktop-only clickable-pill';
        pill.textContent = '⬆️ Đang cập nhật & khởi động lại...';
      } else if (upd.status === 'checking') {
        pill.className = 'pill pill-blue desktop-only clickable-pill';
        pill.textContent = '🔄 Đang kiểm tra GitHub...';
      } else if (upd.status === 'update-available') {
        pill.className = 'pill pill-busy desktop-only clickable-pill';
        pill.textContent = `⬆️ Có bản mới (+${upd.behindCount} commit)`;
      } else if (upd.status === 'dirty') {
        pill.className = 'pill pill-busy desktop-only clickable-pill';
        pill.textContent = `⚠️ Có sửa đổi cục bộ${commitTag}`;
      } else if (upd.status === 'error') {
        pill.className = 'pill pill-err desktop-only clickable-pill';
        pill.textContent = `⚠️ Lỗi kiểm tra cập nhật`;
      } else if (upd.status === 'unsupported') {
        pill.className = 'pill pill-off desktop-only clickable-pill';
        pill.textContent = `Bản rời (chưa git clone)`;
      } else if (upd.pinnedVersion?.commit || upd.detached) {
        pill.className = 'pill pill-busy desktop-only clickable-pill';
        pill.textContent = `↩️ Ghim ${upd.pinnedVersion?.version || upd.currentCommit} • Cài đặt`;
      } else {
        pill.className = 'pill pill-idle desktop-only clickable-pill';
        pill.textContent = upd.autoUpdate ? `Auto-Update: Bật${commitTag}` : `Auto-Update: Tắt${commitTag}`;
      }
      pill.title = `${upd.lastError || upd.latestMessage || 'Tự động cập nhật từ GitHub'} — Bấm để mở Cài đặt & Rollback phiên bản`;
    }
  }

  // Remote Domain & Tunnel state (slot-scoped when viewing /2, /3...)
  const rem = settingsSrc?.remote;
  if (rem) {
    const rPill = document.getElementById('remote-status-pill');
    const rBox = document.getElementById('active-remote-box');
    const rUrlEl = document.getElementById('active-remote-url');
    const pubInput = document.getElementById('input-public-url');
    const stopBtn = document.getElementById('btn-stop-tunnel');
    const quickBtn = document.getElementById('btn-quick-tunnel');

    if (pubInput && document.activeElement !== pubInput && (settingsTargetChanged || (!pubInput.value && rem.publicUrl))) {
      pubInput.value = rem.publicUrl || '';
    }

    if (rem.activePublicUrl) {
      rBox.classList.remove('hidden');
      rUrlEl.textContent = rem.activePublicUrl;
      rPill.className = 'pill pill-idle';
      rPill.textContent = rem.mode === 'quick' ? '🌐 Quick Tunnel' : rem.mode === 'named' ? '🌐 Cloudflare Domain' : '🌐 Domain riêng';
    } else {
      rBox.classList.add('hidden');
      rPill.className = rem.status === 'error' ? 'pill pill-err' : 'pill pill-off';
      rPill.textContent = rem.status === 'error' ? '⚠️ Lỗi Tunnel' : '🏠 Chỉ LAN';
    }

    if (rem.mode === 'quick' || rem.mode === 'named') {
      stopBtn.classList.remove('hidden');
    } else {
      stopBtn.classList.add('hidden');
    }
    if (!rem.cloudflaredAvailable) {
      quickBtn.title = 'Cần cài cloudflared để dùng Quick Tunnel';
    }
  }

  // Control PIN (strictly local-only: NEVER shown on remote slots /2 /3 or external domains!)
  renderPairPasswordDisplay();
  renderControlAclList();
  if (settingsSrc?.inboxDir) {
    document.getElementById('inbox-dir-display').textContent = settingsSrc.inboxDir;
  } else if (isRemoteSettings && focusedSlotSettings?.error) {
    document.getElementById('inbox-dir-display').textContent = `(${focusedSlotNode.nodeName} — chưa tải được đường dẫn Inbox)`;
  }

  // Pending pairing banners
  renderPending(meshData.pending);

  // Linked / Trusted Nodes list
  const nodesList = document.getElementById('nodes-list');
  const multiSwarmActive = hasMultiSwarmData();
  nodesList.innerHTML = visibleNodes
    .map((n) => {
      const models = (n.ollama?.models || [])
        .map((m) => `<span class="tag tag-green">AI: ${escapeHtml(m.name)}</span>`)
        .join('');
      const agyTag = n.agy?.available ? `<span class="tag tag-blue">agy CLI</span>` : '';
      const selfTag = n.isSelf
        ? `<span class="tag">Máy này</span>`
        : n.viaHub
        ? `<span class="tag tag-blue">🐝 Cùng Swarm (qua ${escapeHtml(n.hubNodeName || 'Hub')})</span>`
        : n.routeType === 'tailscale'
        ? `<span class="tag tag-green">🛡️ Tailscale VPN</span>`
        : n.routeType === 'remote'
        ? `<span class="tag tag-blue">🌐 Remote (Internet)</span>`
        : n.online
        ? `<span class="tag tag-green">🏠 LAN tốc độ cao</span>`
        : `<span class="tag">Đã liên kết</span>`;
      const osTag = `<span class="tag">${platformBadge(n.platform)}</span>`;
      const tsTag = n.tailscaleIp || n.tailscale?.selfIp ? `<span class="tag tag-blue">TS: ${escapeHtml(n.tailscaleIp || n.tailscale?.selfIp)}</span>` : '';
      const rdTag = n.rustdeskId || n.rustdesk?.id ? `<span class="tag">🦀 ${escapeHtml(n.rustdeskId || n.rustdesk?.id)}</span>` : '';
      const cdTag = n.crossdeskId || n.crossdesk?.id ? `<span class="tag">💠 ${escapeHtml(n.crossdeskId || n.crossdesk?.id)}</span>` : '';
      const isPhysicalSelfPeer = !n.isSelf && isConfirmedPhysicalLocalNode(n.nodeId);
      const lockTag = !n.isSelf && !n.viaHub && n.online && n.canControl === false
        ? (isPhysicalSelfPeer
          ? `<span class="tag tag-ok">🏠 Máy đang dùng</span>`
          : `<span class="tag tag-lock">🔒 Chưa có quyền ĐK</span>`)
        : '';
      const isOtherSwarm = multiSwarmActive && !n.isSelf && n.inActiveSwarm === false;
      const otherSwarmTag = isOtherSwarm ? `<span class="tag tag-other-swarm">Swarm khác</span>` : '';
      const swarmBadges = renderNodeSwarmBadges(n);
      const statusPill = !n.online
        ? `<span class="pill pill-off">Offline</span>`
        : n.busy
        ? `<span class="pill pill-busy">Đang chạy...</span>`
        : `<span class="pill pill-idle">Online</span>`;

      const safeNodeId = escapeJsAttr(n.nodeId);
      const safeNodeName = escapeJsAttr(n.nodeName);
      const directPairTarget = n.lanUrl || n.remoteUrl || '';
      const unlockPeerBtn = !n.isSelf && !n.viaHub && n.online && n.canControl === false && !isPhysicalSelfPeer
        ? `<button type="button" class="btn btn-accent btn-xs" onclick="openPairKeypadModal('control-unlock', { targetNodeId: '${safeNodeId}', targetNodeName: '${safeNodeName}' })">🔑 Xin cấp quyền truy cập</button>`
        : '';

      const peerButtons = n.isSelf
        ? `
          <div class="node-actions">
            <button type="button" class="btn btn-secondary btn-xs" onclick="openRemoteDesktop('${safeNodeId}', '${safeNodeName}')">🖥️ Màn hình</button>
            <button type="button" class="btn btn-ghost btn-xs" onclick="openExplorerFor('${safeNodeId}')">🗂️ File</button>
            <button type="button" class="btn btn-ghost btn-xs" onclick="openTerminalFor('${safeNodeId}')">💻 Terminal</button>
          </div>`
        : n.viaHub
        ? `
          <div class="node-actions">
            ${n.slotUrl ? `<a class="btn btn-primary btn-xs" href="${escapeHtml(n.slotUrl)}" target="_blank" rel="noopener">🌐 Mở qua Hub${n.slot ? ` (/${n.slot})` : ''}</a>` : ''}
            ${directPairTarget ? `<button type="button" class="btn btn-accent btn-xs" onclick="openPairKeypadModal('initiate', { targetNodeId: '${safeNodeId}', targetNodeName: '${safeNodeName}', targetUrl: '${escapeJsAttr(directPairTarget)}' })">🔗 Liên kết trực tiếp</button>` : ''}
          </div>`
        : n.online
        ? `
          <div class="node-actions">
            ${unlockPeerBtn}
            <button type="button" class="btn btn-primary btn-xs" onclick="openRemoteDesktop('${safeNodeId}', '${safeNodeName}')">🖥️ Remote</button>
            ${n.platform !== 'android' ? `<button type="button" class="btn btn-accent btn-xs" onclick="openRdpModal('${safeNodeId}')">⚡ RDP</button>` : ''}
            ${n.platform !== 'android' ? `<button type="button" class="btn btn-secondary btn-xs" onclick="launchRustDeskPeer('${safeNodeId}', '${safeNodeName}')">🦀 RustDesk</button>` : ''}
            ${n.platform !== 'android' ? `<button type="button" class="btn btn-secondary btn-xs" onclick="openCrossDeskModal('${safeNodeId}', '${safeNodeName}')">💠 CrossDesk</button>` : ''}
            <button type="button" class="btn btn-secondary btn-xs" onclick="openExplorerFor('${safeNodeId}')">🗂️ File</button>
            ${n.platform !== 'android' ? `<button type="button" class="btn btn-secondary btn-xs" onclick="openTerminalFor('${safeNodeId}')">💻 Term</button>` : ''}
            <button type="button" class="btn btn-ghost btn-xs" onclick="focusControlNode('${safeNodeId}')" title="Điều khiển">🎮</button>
            ${n.platform !== 'android' ? `<button type="button" class="btn btn-ghost btn-xs" onclick="editPeerRemote('${safeNodeId}', '${safeNodeName}', '${escapeJsAttr(n.remoteUrl || '')}')" title="Domain">🌐</button>` : ''}
            <button type="button" class="btn btn-warn-xs" onclick="removePeer('${safeNodeId}', '${safeNodeName}', false)" title="Gỡ liên kết">🔓</button>
            <button type="button" class="btn btn-danger-xs" onclick="removePeer('${safeNodeId}', '${safeNodeName}', true)" title="Xóa & Ẩn">🚫</button>
          </div>`
        : `
          <div class="node-actions">
            <button type="button" class="btn btn-accent btn-xs" onclick="wakePeer('${safeNodeId}', '${safeNodeName}', '${escapeJsAttr(n.macAddress || '')}')">⚡ Bật máy (Wake-on-LAN)</button>
            <button type="button" class="btn btn-ghost btn-xs" onclick="editPeerMac('${safeNodeId}', '${safeNodeName}', '${escapeJsAttr(n.macAddress || '')}')">🖧 MAC</button>
            <button type="button" class="btn btn-ghost btn-xs" onclick="editPeerRemote('${safeNodeId}', '${safeNodeName}', '${escapeJsAttr(n.remoteUrl || '')}')">🌐 Domain</button>
            <button type="button" class="btn btn-warn-xs" onclick="removePeer('${safeNodeId}', '${safeNodeName}', false)">🔓 Gỡ</button>
          </div>`;

      const remoteLine = n.remoteUrl ? `<br/>Domain: <code>${escapeHtml(n.remoteUrl)}</code>` : '';
      const slotBadge = n.slot
        ? `<span class="node-slot-tag" title="Đường dẫn trực tiếp /${n.slot}">/${n.slot}</span>`
        : '';
      const slotLinkLine = n.slotUrl
        ? `<br/>Link nhanh: <code>${escapeHtml(n.slotUrl)}</code> <button type="button" class="btn btn-ghost btn-xs" style="padding:1px 6px;font-size:0.7rem" onclick="copyText('${escapeJsAttr(n.slotUrl)}', 'Đã copy link máy /${n.slot}!')">📋</button>`
        : '';
      const macLine = n.macAddress ? ` • MAC: <code>${escapeHtml(n.macAddress)}</code>` : '';
      const lanText = n.lanIp ? `${escapeHtml(n.lanIp)}:${n.httpPort}` : (n.activeUrl || 'Remote');

      return `
        <div class="node-item ${n.online ? '' : 'offline'} ${isOtherSwarm ? 'node-other-swarm' : ''}">
          <div class="node-top">
            <span class="node-title">${slotBadge} ${escapeHtml(n.nodeName)}</span>
            ${statusPill}
          </div>
          <div class="node-meta">
            LAN: <code>${lanText}</code>${macLine}${n.online ? ` • RAM: ${n.ram?.totalGb || 0} GB` : ''}${slotLinkLine}${remoteLine}<br/>
            ${n.online ? `GPU${Number(n.gpu?.count) > 1 ? ` (${n.gpu.count} VGA)` : ''}: ${escapeHtml(n.gpu?.name || 'CPU')} (${n.gpu?.vramGb || 0} GB VRAM)` : (n.activeMultiBootSibling ? `🔀 Multi-Boot cùng máy với <strong>${escapeHtml(n.activeMultiBootSibling.nodeName)}</strong>${n.activeMultiBootSibling.slot ? ` (/${n.activeMultiBootSibling.slot})` : ''} — đang chạy hệ điều hành kia` : 'Máy đang tắt — bấm ⚡ Bật máy (Wake-on-LAN) để đánh thức')}
          </div>
          <div>${selfTag}${osTag}${otherSwarmTag}${swarmBadges}${lockTag}${tsTag}${rdTag}${cdTag}${agyTag}${models}</div>
          ${peerButtons}
        </div>`;
    })
    .join('');

  // Discovered unpaired nodes
  renderDiscovered(discovered);

  // Blocked peers
  const blocked = meshData.blockedPeers || [];
  const blockedDetails = document.getElementById('blocked-details');
  const blockedCountEl = document.getElementById('blocked-count');
  if (blockedCountEl) blockedCountEl.textContent = String(blocked.length);
  if (blockedDetails) {
    if (blocked.length > 0) {
      blockedDetails.classList.remove('hidden');
      const blockedListEl = document.getElementById('blocked-list');
      if (blockedListEl) {
        blockedListEl.innerHTML = blocked
          .map(
            (b) => `
            <div class="proj-item">
              <div>
                <strong>${escapeHtml(b.nodeName || b.nodeId)}</strong>
                <div class="proj-path">${escapeHtml(b.nodeId)}</div>
              </div>
              <button type="button" class="btn btn-ghost btn-xs" onclick="unblockPeer('${escapeHtml(b.nodeId)}')">👁️ Bỏ ẩn</button>
            </div>`
          )
          .join('');
      }
    } else {
      blockedDetails.classList.add('hidden');
    }
  }

  // Dropdowns for System Control, Explorer, Terminal & WoL Relay
  const remoteFirst = [...nodes.filter((n) => !n.isSelf), ...nodes.filter((n) => n.isSelf)];
  const populateNodeSelect = (elId) => {
    const el = document.getElementById(elId);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = remoteFirst
      .map(
        (n) =>
          `<option value="${escapeHtml(n.nodeId)}" ${n.online ? '' : 'disabled'}>${escapeHtml(n.nodeName)}${n.isSelf ? ' (Máy này)' : ''}${n.online ? '' : ' [Offline]'}</option>`
      )
      .join('');
    if (prev && remoteFirst.some((n) => n.nodeId === prev)) {
      el.value = prev;
    }
  };
  populateNodeSelect('ctrl-target-node');
  populateNodeSelect('exp-target-node');
  populateNodeSelect('term-target-node');

  // Shared Notes & Auto Clipboard Sync UI
  const br = meshData.bridge;
  if (br) {
    const chkClip = document.getElementById('chk-clipboard-sync');
    if (chkClip && document.activeElement !== chkClip) {
      chkClip.checked = Boolean(br.clipboardSync);
    }
    const clipSt = document.getElementById('clip-sync-status');
    if (clipSt) {
      clipSt.textContent = br.lastSyncedAt
        ? `Đồng bộ gần nhất từ ${br.lastSyncedFrom} lúc ${new Date(br.lastSyncedAt).toLocaleTimeString('vi-VN')}`
        : br.clipboardSync
        ? 'Đang lắng nghe Clipboard...'
        : '';
    }
    renderSharedNotes(br.notes || []);
  }

  // Integrations (Tailscale, RustDesk, Local RDP Credentials — slot-scoped)
  const integ = settingsSrc?.integrations;
  if (integ) {
    const ts = integ.tailscale;
    const tsPill = document.getElementById('ts-status-pill');
    const tsIp = document.getElementById('ts-ip-display');
    if (ts && tsPill && tsIp) {
      if (ts.running) {
        tsPill.className = 'pill pill-idle';
        tsPill.textContent = `Tailscale: ${ts.selfIp}`;
        tsIp.textContent = ts.dnsName ? `${ts.selfIp} (${ts.dnsName})` : ts.selfIp;
      } else if (ts.installed) {
        tsPill.className = 'pill pill-busy';
        tsPill.textContent = `Tailscale: ${ts.backendState || 'Đang tắt'}`;
        tsIp.textContent = 'Chưa bật';
      } else {
        tsPill.className = 'pill pill-off';
        tsPill.textContent = 'Tailscale: Chưa cài';
        tsIp.textContent = 'Chưa cài đặt';
      }
      const tsList = document.getElementById('ts-peers-list');
      if (tsList && ts.peers?.length > 0) {
        tsList.innerHTML = ts.peers
          .slice(0, 6)
          .map(
            (p) =>
              `<div class="proj-path">${p.online ? '🟢' : '⚪'} <strong>${escapeHtml(p.name)}</strong> (${escapeHtml(p.ip)} • ${escapeHtml(p.os)})</div>`
          )
          .join('');
      }
    }

    const rd = integ.rustdesk;
    const rdPill = document.getElementById('rd-status-pill');
    const rdIdInp = document.getElementById('input-rd-id');
    const rdHint = document.getElementById('rd-pass-hint');
    const rdInstallBtn = document.getElementById('btn-rd-install');
    if (rd && rdPill) {
      if (rd.installed) {
        rdPill.className = rd.hasPassword ? 'pill pill-ok' : 'pill pill-idle';
        const idTxt = rd.id ? `ID: ${rd.id}` : 'Đã cài (chưa có ID)';
        rdPill.textContent = rd.hasPassword ? `✅ ${idTxt} • 🔐 Đã lưu Pass` : `${idTxt} • Chưa có Pass`;
        if (rdInstallBtn) rdInstallBtn.classList.add('hidden');
      } else {
        rdPill.className = 'pill pill-off';
        rdPill.textContent = 'Chưa cài';
        if (rdInstallBtn) rdInstallBtn.classList.remove('hidden');
      }
      if (rdIdInp && document.activeElement !== rdIdInp && !rdIdInp.value && rd.id) {
        rdIdInp.value = rd.id;
      }
      if (rdHint && rd.passwordHint) {
        rdHint.textContent = rd.hasPassword
          ? `✅ ${rd.passwordHint} Các máy đã liên kết có thể bấm "🦀 RustDesk" để vào thẳng 1 chạm!`
          : `💡 ${rd.passwordHint}`;
      }
    }

    const cd = integ.crossdesk;
    const cdPill = document.getElementById('cd-status-pill');
    const cdIdInp = document.getElementById('input-cd-id');
    const cdPortInp = document.getElementById('input-cd-port');
    const cdHint = document.getElementById('cd-pass-hint');
    const cdInstallBtn = document.getElementById('btn-cd-install');
    const cdWebLink = document.getElementById('link-cd-web');
    if (cd && cdPill) {
      if (cd.installed) {
        cdPill.className = cd.id && cd.hasPassword ? 'pill pill-ok' : 'pill pill-idle';
        const idTxt = cd.id ? `ID: ${cd.id}` : 'Đã cài (chưa nhập ID)';
        cdPill.textContent = cd.hasPassword ? `✅ ${idTxt} • 🔐 Đã lưu Pass` : `${idTxt} • Cổng :${cd.directPort || 52888}`;
        if (cdInstallBtn) cdInstallBtn.classList.add('hidden');
      } else {
        cdPill.className = 'pill pill-off';
        cdPill.textContent = 'Chưa cài';
        if (cdInstallBtn) cdInstallBtn.classList.remove('hidden');
      }
      if (cdIdInp && document.activeElement !== cdIdInp && !cdIdInp.value && cd.id) {
        cdIdInp.value = cd.id;
      }
      if (cdPortInp && document.activeElement !== cdPortInp && cd.directPort) {
        cdPortInp.value = String(cd.directPort);
      }
      if (cdWebLink && cd.webUrl) {
        cdWebLink.href = cd.webUrl;
      }
      if (cdHint && cd.passwordHint) {
        cdHint.textContent = cd.hasPassword
          ? `✅ ${cd.passwordHint} Các máy đã liên kết có thể bấm "💠 CrossDesk" để mở App hoặc Web Client!`
          : `💡 ${cd.passwordHint}`;
      }
    }

    const rdpCfg = integ.rdpCredentials;
    const rdpUserInp = document.getElementById('local-rdp-user');
    const rdpPill = document.getElementById('local-rdp-pill');
    if (rdpCfg && rdpPill) {
      rdpPill.textContent = rdpCfg.hasPassword ? `✅ Đã lưu (${rdpCfg.username} • cổng ${rdpCfg.port})` : `Cổng ${rdpCfg.port}`;
      if (rdpUserInp && document.activeElement !== rdpUserInp && !rdpUserInp.value && rdpCfg.username) {
        rdpUserInp.value = rdpCfg.username;
      }
    }
  }

  // Mobile Chat PIN & Links + AI Swarm Fleet & Jobs
  renderMobileChatAndSwarm();

  const wolRelay = document.getElementById('wol-relay-node');
  const prevRelay = wolRelay.value;
  const onlinePeers = nodes.filter((n) => n.online);
  wolRelay.innerHTML = onlinePeers
    .map(
      (n) =>
        `<option value="${escapeHtml(n.nodeId)}">${n.isSelf ? `Gửi trực tiếp từ ${escapeHtml(n.nodeName)} (Hub)` : `Gửi qua máy trung gian: ${escapeHtml(n.nodeName)}${n.platform === 'android' ? ' 📱' : ''}`}</option>`
    )
    .join('');
  if (prevRelay && onlinePeers.some((n) => n.nodeId === prevRelay)) {
    wolRelay.value = prevRelay;
  }

  // Render 1-Click Wake-on-LAN list for all machines with auto-saved MACs (zero typing!)
  const wolSavedList = document.getElementById('wol-saved-list');
  if (wolSavedList) {
    const wolTargets = nodes.filter((n) => n.platform !== 'android');
    if (wolTargets.length === 0) {
      wolSavedList.innerHTML = '<div class="muted small-text">Chưa có máy tính nào được liên kết.</div>';
    } else {
      wolSavedList.innerHTML = wolTargets
        .map((n) => {
          const mac = n.macAddress || (Array.isArray(n.macAddresses) ? n.macAddresses[0] : '') || '';
          const statusBadge = n.online ? '<span class="pill pill-ok">Online</span>' : '<span class="pill pill-off">Đang tắt</span>';
          const macBadge = mac
            ? `MAC đã lưu: <code>${escapeHtml(mac)}</code>`
            : '<span class="muted">Chưa nhận MAC (bật máy online 1 lần để tự lưu)</span>';
          return `
            <div class="file-item">
              <div>
                <strong>${escapeHtml(n.nodeName)}${n.isSelf ? ' (Hub)' : ''}</strong> ${statusBadge}
                <div class="proj-path">${macBadge}</div>
              </div>
              <div class="btn-group">
                <button type="button" class="btn btn-accent btn-xs" onclick="wakePeer('${escapeJsAttr(n.nodeId)}', '${escapeJsAttr(n.nodeName)}', '${escapeJsAttr(mac)}')">⚡ Bật máy</button>
                ${!n.isSelf ? `<button type="button" class="btn btn-ghost btn-xs" onclick="editPeerMac('${escapeJsAttr(n.nodeId)}', '${escapeJsAttr(n.nodeName)}', '${escapeJsAttr(mac)}')" title="Sửa MAC thủ công">🖧</button>` : ''}
              </div>
            </div>`;
        })
        .join('');
    }
  }

  // Dropdowns for Task Dispatch (may be absent when #tab-ai delegates dispatch to /chat)
  const selNode = document.getElementById('select-node');
  if (selNode) {
    const prevNode = selNode.value;
    selNode.innerHTML = nodes
      .map(
        (n) =>
          `<option value="${escapeHtml(n.nodeId)}" ${n.online ? '' : 'disabled'}>${escapeHtml(n.nodeName)}${n.isSelf ? ' (Hub)' : ''}${n.online ? '' : ' [Offline]'}</option>`
      )
      .join('');
    if (prevNode && nodes.some((n) => n.nodeId === prevNode)) {
      selNode.value = prevNode;
    }
    updateProjectDropdown();
  }

  // Dropdowns for File Bridge
  const fileNode = document.getElementById('file-target-node');
  const prevFileNode = fileNode.value;
  const remoteLinked = nodes.filter((n) => !n.isSelf);
  const fileTargets = remoteLinked.length > 0 ? [...remoteLinked, ...nodes.filter((n) => n.isSelf)] : nodes;
  fileNode.innerHTML = fileTargets
    .map(
      (n) =>
        `<option value="${escapeHtml(n.nodeId)}" ${n.online ? '' : 'disabled'}>${escapeHtml(n.nodeName)}${n.isSelf ? ' (Hub)' : ''}${n.online ? '' : ' [Offline]'}</option>`
    )
    .join('');
  if (prevFileNode && fileTargets.some((n) => n.nodeId === prevFileNode)) {
    fileNode.value = prevFileNode;
  }
  updateFileDestDropdown();

  // Inbox Files
  const inboxFiles = meshData.inboxFiles || [];
  const inboxEl = document.getElementById('inbox-list');
  if (inboxFiles.length === 0) {
    inboxEl.innerHTML = '<p class="muted">Chưa có file nào trong hộp thư.</p>';
  } else {
    inboxEl.innerHTML = inboxFiles
      .map(
        (f) => `
        <div class="file-item">
          <div>
            <strong>${escapeHtml(f.name)}</strong>
            <div class="proj-path">${formatBytes(f.size)} • ${new Date(f.modifiedAt).toLocaleString('vi-VN')}</div>
          </div>
          <div class="btn-group">
            <a class="btn btn-xs btn-secondary" href="/api/files/download/${encodeURIComponent(f.name)}">⬇ Tải</a>
            <button type="button" class="btn btn-xs btn-ghost" onclick="copyText('${escapeJsAttr(f.path)}', 'Đã copy đường dẫn file!')">📋 Path</button>
            <button type="button" class="btn btn-danger-xs" onclick="deleteInboxFile('${escapeJsAttr(f.name)}')">Xoá</button>
          </div>
        </div>`
      )
      .join('');
  }

  // Files History
  const filesHist = meshData.filesHistory || [];
  const fhEl = document.getElementById('files-history');
  if (filesHist.length === 0) {
    fhEl.innerHTML = '<p class="muted">Chưa có lịch sử truyền file.</p>';
  } else {
    fhEl.innerHTML = filesHist
      .slice(0, 15)
      .map(
        (t) => `
        <div class="file-item">
          <div>
            <strong>${t.direction === 'sent' ? '📤 Đã gửi' : '📥 Đã nhận'}: ${escapeHtml(t.fileName)}</strong>
            <div class="proj-path">${escapeHtml(t.fromNodeName)} → ${escapeHtml(t.toNodeName)} (${escapeHtml(t.destinationName || 'Inbox')}) • ${formatBytes(t.size)}</div>
          </div>
          <span class="muted">${new Date(t.createdAt).toLocaleTimeString('vi-VN')}</span>
        </div>`
      )
      .join('');
  }

  // Local projects list (slot-scoped when viewing /2, /3...)
  const selfNode = nodes.find((n) => n.isSelf);
  const projectTargetNode = focusedSlotNode || selfNode;
  const localProjects = document.getElementById('local-projects');
  const projs = (isRemoteSettings && Array.isArray(settingsSrc?.projects) ? settingsSrc.projects : projectTargetNode?.projects) || [];
  if (projs.length === 0) {
    localProjects.innerHTML = '<p class="muted">Chưa khai báo dự án nào. Vẫn có thể điều khiển bằng Shell (Home) bình thường.</p>';
  } else {
    localProjects.innerHTML = projs
      .map(
        (p) => `
        <div class="proj-item">
          <div>
            <strong>${escapeHtml(p.name)}</strong>
            <div class="proj-path">${escapeHtml(p.path)}</div>
          </div>
          <button type="button" class="btn btn-danger-xs" onclick="deleteProject('${escapeHtml(p.id)}')">Xoá</button>
        </div>`
      )
      .join('');
  }

  // Task History
  const histEl = document.getElementById('history-list');
  const hist = meshData.history || [];
  if (hist.length === 0) {
    histEl.innerHTML = '<p class="muted">Chưa có tác vụ nào được chạy.</p>';
  } else {
    histEl.innerHTML = hist
      .map(
        (h) => `
        <div class="hist-item">
          <div class="hist-top">
            <span><strong>${escapeHtml(h.nodeName)}</strong> → ${escapeHtml(h.projectName)} (${escapeHtml(h.engine)})</span>
            <span class="pill ${h.status === 'success' ? 'pill-idle' : 'pill-err'}">${h.status} • ${(h.durationMs / 1000).toFixed(1)}s</span>
          </div>
          <div class="hist-instr">${escapeHtml(h.instruction)}</div>
          <div class="hist-out">${escapeHtml((h.output || '').slice(0, 500))}</div>
        </div>`
      )
      .join('');
  }

  renderWebPortalV5();
  renderHomeMachineTiles(meshData.nodes || []);
  renderAiPool();
  renderCloudHub();
  renderEcosystemAndChatBridge();
  renderSelfEvolve();
  renderWatchdog();
  renderAiMatrix(meshData.liveMatrix);
  renderQuickChat();
  renderWorklog();
  if (window.TunLinkWorklogDaily && typeof window.TunLinkWorklogDaily.onMeshUpdated === 'function') {
    window.TunLinkWorklogDaily.onMeshUpdated(meshData);
  }
  renderStorageSettings();
  if (typeof renderIncidentAndHostCache === 'function') renderIncidentAndHostCache();
  syncSidebarModulesFromServer(meshData.sidebarModules);
}

function updateProjectDropdown() {
  if (!meshData) return;
  const selNode = document.getElementById('select-node');
  const selProj = document.getElementById('select-project');
  if (!selNode || !selProj) return;
  const selNodeId = selNode.value;
  const node = (meshData.nodes || []).find((n) => n.nodeId === selNodeId);
  const prevProj = selProj.value;
  const projs = node?.projects || [];
  const options = [
    `<option value="__system__">🖥️ Toàn máy / Thư mục Home (Shell)</option>`,
    ...projs.map((p) => `<option value="${escapeHtml(p.id)}">📁 ${escapeHtml(p.name)}</option>`)
  ];
  selProj.innerHTML = options.join('');
  if (prevProj && (prevProj === '__system__' || projs.some((p) => p.id === prevProj))) {
    selProj.value = prevProj;
  }
}

function updateFileDestDropdown() {
  if (!meshData) return;
  const selNodeId = document.getElementById('file-target-node').value;
  const node = (meshData.nodes || []).find((n) => n.nodeId === selNodeId);
  const selDest = document.getElementById('file-target-dest');
  const prevDest = selDest.value;
  const projs = node?.projects || [];
  const options = [
    `<option value="__inbox__">📥 Hộp thư nhận file (Inbox)</option>`,
    ...projs.map((p) => `<option value="${escapeHtml(p.id)}">📁 Dự án: ${escapeHtml(p.name)}</option>`)
  ];
  selDest.innerHTML = options.join('');
  if (prevDest && (prevDest === '__inbox__' || projs.some((p) => p.id === prevDest))) {
    selDest.value = prevDest;
  }
}

// ==========================================
// Pairing Actions
// ==========================================
window.initiatePairing = async function (event, targetNodeId, targetNodeName, targetUrl) {
  event.preventDefault();
  const input = document.getElementById(`pair-pw-${targetNodeId}`);
  const targetPassword = input ? input.value.trim() : '';
  if (!targetPassword) return showToast('Vui lòng nhập mật khẩu của máy đích.');

  const res = await fetch('/api/pair/initiate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId, targetNodeName, targetUrl, targetPassword })
  });
  const data = await res.json();
  if (!res.ok) {
    showToast(`❌ ${data.error || 'Kết nối thất bại'}`);
    return;
  }
  if (input) input.value = '';
  lastPendingFingerprint = '';
  lastDiscoveredFingerprint = '';
  showToast(data.paired ? `🎉 ${data.message || 'Đã liên kết thành công!'}` : `✅ ${data.message}`);
  fetchMesh();
  if (data.paired) setTimeout(fetchMesh, 1400);
};

window.editPeerRemote = async function (nodeId, nodeName, currentUrl) {
  const next = prompt(`Nhập Domain từ xa cho máy "${nodeName}" (vd: pc2.yourdomain.com hoặc tunlink.yourdomain.com/2, để trống để xóa):`, currentUrl || '');
  if (next === null) return;
  const res = await fetch('/api/peers/update-remote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId, remoteUrl: next.trim() })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(data.remoteUrl ? `🌐 Đã gán Domain cho ${nodeName}: ${data.remoteUrl}` : `Đã xóa Domain từ xa của ${nodeName}.`);
  fetchMesh();
};

window.approvePairing = async function (event, reqId) {
  event.preventDefault();
  const input = document.getElementById(`approve-pw-${reqId}`);
  const requesterPassword = input ? input.value.trim() : '';
  if (!requesterPassword) return showToast('Vui lòng nhập mật khẩu của máy gửi yêu cầu.');

  const res = await fetch('/api/pair/approve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reqId, requesterPassword })
  });
  const data = await res.json();
  if (!res.ok) {
    showToast(`❌ ${data.error || 'Mật khẩu không đúng!'}`);
    return;
  }
  if (data.waitingClaim) {
    showToast(`⏳ ${data.message}`);
  } else {
    showToast(`🎉 Đã liên kết thành công với ${data.peer?.nodeName || 'máy kia'}! Từ giờ không cần nhập mật khẩu nữa.`);
  }
  lastPendingFingerprint = '';
  lastDiscoveredFingerprint = '';
  fetchMesh();
};

window.rejectPairing = async function (reqId) {
  await fetch('/api/pair/reject', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reqId })
  });
  showToast('Đã từ chối yêu cầu liên kết.');
  lastPendingFingerprint = '';
  fetchMesh();
};

window.cancelOutgoing = async function (reqId) {
  await fetch('/api/pair/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reqId })
  });
  showToast('Đã hủy yêu cầu liên kết.');
  lastPendingFingerprint = '';
  fetchMesh();
};

window.approveSwarmJoin = async function (reqId, grantControl = false) {
  try {
    const res = await fetch('/api/swarm/join-approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reqId, grantControl: Boolean(grantControl) })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return showToast(`❌ ${data.error || 'Không thể duyệt yêu cầu gia nhập Swarm.'}`);
    showToast(data.message || (grantControl ? '👑 Đã duyệt gia nhập + cấp quyền điều khiển!' : '✅ Đã duyệt yêu cầu gia nhập Swarm!'));
    lastPendingFingerprint = '';
    fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.rejectSwarmJoin = async function (reqId) {
  try {
    const res = await fetch('/api/swarm/join-reject', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reqId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return showToast(`❌ ${data.error || 'Không từ chối được yêu cầu gia nhập.'}`);
    showToast('Đã từ chối yêu cầu gia nhập Swarm.');
    lastPendingFingerprint = '';
    fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.cancelSwarmJoin = async function (reqId) {
  try {
    const res = await fetch('/api/swarm/join-cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reqId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return showToast(`❌ ${data.error || 'Không hủy được yêu cầu gia nhập.'}`);
    showToast('Đã hủy yêu cầu gia nhập Swarm.');
    lastPendingFingerprint = '';
    fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

function handleControlPermissionError(res, data, targetNodeId, targetNodeName = '', retryFn = null) {
  if (res?.status === 403 && data?.code === 'CONTROL_PERMISSION_REQUIRED') {
    const resolvedId = data.targetNodeId || targetNodeId || '';
    const node = (meshData?.nodes || []).find((n) => n.nodeId === resolvedId);
    const resolvedName = data.targetNodeName || targetNodeName || node?.nodeName || resolvedId || 'Máy đích';
    if (isPhysicalLocalTarget(resolvedId)) {
      const hubId =
        (data?.requiredPeerNodeId && data.requiredPeerNodeId !== resolvedId ? data.requiredPeerNodeId : '') ||
        meshData?.selfNodeId ||
        '';
      const hubNode = (meshData?.nodes || []).find((n) => n.nodeId === hubId);
      const hubName = hubNode?.nodeName || getSelfNodeName() || hubId || 'Hub';
      pendingLocalAclRetryFn = typeof retryFn === 'function' ? retryFn : null;
      showToast(`🛡️ Bạn đang ngồi trên ${resolvedName} — cấp quyền trực tiếp không cần PIN...`);
      if (hubId && typeof window.grantHubControlOnLocalAgent === 'function') {
        window.grantHubControlOnLocalAgent(resolvedId, hubId, hubName, retryFn);
      }
      return true;
    }
    openPairKeypadModal('control-unlock', {
      targetNodeId: resolvedId,
      targetNodeName: resolvedName,
      onUnlocked: typeof retryFn === 'function' ? retryFn : null
    });
    return true;
  }
  return false;
}

let lastControlAclFp = '';
function renderControlAclList() {
  const listEl = document.getElementById('control-acl-list');
  const countEl = document.getElementById('control-acl-count');
  if (!listEl) return;

  const focused = getFocusedSlotNode();
  const isRemote = Boolean(focused && !focused.isSelf);
  const src = getEffectiveSettingsSource();

  if (isRemote && !src) {
    lastControlAclFp = '';
    if (countEl) countEl.textContent = '—';
    listEl.innerHTML = `<p class="muted small-text">${escapeHtml(focusedSlotSettings?.error || `Đang tải danh sách quyền của Máy /${focused.slot}...`)}</p>`;
    return;
  }

  const perms = Array.isArray(src?.controlPermissions) ? src.controlPermissions : [];
  const allowedCount = perms.filter((p) => p.allowed).length;
  if (countEl) {
    countEl.textContent = `${allowedCount}/${perms.length}`;
    countEl.className = `pill ${allowedCount > 0 ? 'pill-idle' : 'pill-off'}`;
  }

  const targetHostId = focused?.nodeId || meshData?.selfNodeId;
  const canGrantWithoutPin = isPhysicallyOnHostNode(targetHostId);
  const fp = JSON.stringify({ slot: focused?.slot || 1, canGrantWithoutPin, perms });
  if (fp === lastControlAclFp) return;
  lastControlAclFp = fp;

  if (perms.length === 0) {
    listEl.innerHTML = '<p class="muted small-text">Chưa có máy khác trong Swarm.</p>';
    return;
  }

  listEl.innerHTML = perms.map((p) => {
    const isMobile = p.platform === 'android';
    const osIcon = isMobile ? '📱' : (p.platform === 'linux' ? '🐧' : p.platform === 'darwin' ? '🍎' : '🪟');
    const safeId = escapeHtml(p.nodeId).replace(/'/g, "\\'");
    const safeName = escapeHtml(p.nodeName || p.nodeId).replace(/'/g, "\\'");
    const grantedText = p.grantedBy === 'pin'
      ? 'qua PIN'
      : p.grantedBy === 'join-approve'
      ? 'khi duyệt'
      : p.grantedBy === 'migration'
      ? 'mặc định cũ'
      : 'chủ máy';
    const statusHtml = p.allowed
      ? `<span style="color:var(--accent-ink);">✅ Được phép điều khiển</span> <span class="muted">(${grantedText})</span>`
      : `<span style="color:var(--warn-ink);">🔒 Đang khóa (chỉ AI/Inbox)</span>`;
    const grantBtnText = canGrantWithoutPin ? '✅ Cấp quyền' : '🔑 Nhập PIN cấp quyền';
    const btnHtml = p.allowed
      ? `<button type="button" class="btn btn-warn-xs" onclick="revokeControlAccess('${safeId}', '${safeName}')">🔒 Thu hồi</button>`
      : `<button type="button" class="btn btn-accent btn-xs" onclick="grantControlAccess('${safeId}', '${safeName}')">${grantBtnText}</button>`;

    return `
      <div class="control-acl-row ${p.allowed ? 'is-allowed' : 'is-locked'}">
        <div class="control-acl-info">
          <div class="control-acl-name">${osIcon} ${escapeHtml(p.nodeName || p.nodeId)}${p.online ? ' 🟢' : ' ⚪'}</div>
          <div class="control-acl-meta">${statusHtml}</div>
        </div>
        ${btnHtml}
      </div>`;
  }).join('');
}

function isPhysicallyOnHostNode(targetNodeId = meshData?.selfNodeId) {
  const id = String(targetNodeId || '').trim();
  if (!id) return false;
  if (id === meshData?.selfNodeId && meshData?.pinVisible === true) return true;
  return Boolean(getVerifiedOwnPinInfo(id));
}

const MIN_SWARM_SIBLING_ACL_VERSION = '5.18.30';

function compareSemverVersions(a, b) {
  const parse = (v) => String(v || '').trim().replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  return 0;
}

function buildLegacyNonGitRepairNodeScript(localNodeId = '') {
  const safeTargetIdJson = JSON.stringify(String(localNodeId || '').trim());
  return [
    '(async () => {',
    '  const fs = require("node:fs");',
    '  const path = require("node:path");',
    '  const os = require("node:os");',
    '  const { execFileSync, spawn } = require("node:child_process");',
    `  const targetNodeId = ${safeTargetIdJson};`,
    '  const REPO_URL = "https://github.com/tungstalker/tunlink.git";',
    '  const ZIP_URL = "https://github.com/tungstalker/tunlink/archive/refs/heads/main.zip";',
    '  const HOME = os.homedir();',
    '  function emit(obj) {',
    '    console.log("__TL_REPAIR_JSON__" + JSON.stringify(obj));',
    '  }',
    '  function checkCandidate(dir) {',
    '    if (!dir) return null;',
    '    const resolved = path.resolve(String(dir));',
    '    const srv = path.join(resolved, "src", "server.mjs");',
    '    const pkgFile = path.join(resolved, "package.json");',
    '    if (!fs.existsSync(srv) || !fs.existsSync(pkgFile)) return null;',
    '    try {',
    '      const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));',
    '      if (!pkg || pkg.name !== "tunlink") return null;',
    '    } catch { return null; }',
    '    let exactMatch = false;',
    '    if (targetNodeId) {',
    '      const cfgFile = path.join(resolved, "data", "tunlink.config.json");',
    '      if (fs.existsSync(cfgFile)) {',
    '        try {',
    '          const cfg = JSON.parse(fs.readFileSync(cfgFile, "utf8"));',
    '          if (cfg && cfg.nodeId && cfg.nodeId !== targetNodeId) return null;',
    '          if (cfg && cfg.nodeId === targetNodeId) exactMatch = true;',
    '        } catch {}',
    '      }',
    '    }',
    '    return { dir: resolved, exactMatch };',
    '  }',
    '  const candidates = [];',
    '  const seen = new Set();',
    '  function addCand(d) {',
    '    if (!d) return;',
    '    try {',
    '      const r = path.resolve(String(d).replace(/^["\']|["\']$/g, ""));',
    '      if (!seen.has(r)) { seen.add(r); candidates.push(r); }',
    '    } catch {}',
    '  }',
    '  if (process.platform === "linux" && fs.existsSync("/proc")) {',
    '    try {',
    '      for (const pid of fs.readdirSync("/proc")) {',
    '        if (!/^\\d+$/.test(pid)) continue;',
    '        try {',
    '          const raw = fs.readFileSync("/proc/" + pid + "/cmdline", "utf8");',
    '          if (!raw || (!raw.includes("server.mjs") && !raw.includes("launcher.mjs"))) continue;',
    '          let procCwd = "";',
    '          try { procCwd = fs.readlinkSync("/proc/" + pid + "/cwd"); } catch {}',
    '          if (procCwd) addCand(procCwd);',
    '          for (const part of raw.split("\\0")) {',
    '            if (part && (part.endsWith("server.mjs") || part.endsWith("launcher.mjs"))) {',
    '              const resolvedScript = (!path.isAbsolute(part) && procCwd) ? path.resolve(procCwd, part) : part;',
    '              addCand(path.dirname(path.dirname(resolvedScript)));',
    '            }',
    '          }',
    '        } catch {}',
    '      }',
    '    } catch {}',
    '  } else if (process.platform === "darwin") {',
    '    try {',
    '      const psOut = execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8", timeout: 4000 });',
    '      for (const line of psOut.split(/\\r?\\n/)) {',
    '        const m = line.match(/([^\\s]+)[\\\\/]src[\\\\/](?:server|launcher)\\.mjs/);',
    '        if (m && m[1]) addCand(m[1]);',
    '      }',
    '    } catch {}',
    '  } else if (process.platform === "win32") {',
    '    try {',
    '      const psOut = execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match \'server\\\\.mjs|launcher\\\\.mjs\' } | Select-Object -ExpandProperty CommandLine"], { encoding: "utf8", timeout: 8000, windowsHide: true });',
    '      for (const line of psOut.split(/\\r?\\n/)) {',
    '        const m = line.match(/([A-Za-z]:[^"\\s]+?)[\\\\/]src[\\\\/](?:server|launcher)\\.mjs/i);',
    '        if (m && m[1]) addCand(m[1]);',
    '      }',
    '    } catch {}',
    '  }',
    '  addCand(process.cwd());',
    '  for (const rel of ["TunLink", "tunlink", "Desktop/TunLink", "Desktop/tunlink", "Documents/TunLink", "Downloads/TunLink", "Downloads/tunlink-main"]) {',
    '    addCand(path.join(HOME, rel));',
    '  }',
    '  if (process.platform === "win32") {',
    '    if (process.env.LOCALAPPDATA) addCand(path.join(process.env.LOCALAPPDATA, "TunLink"));',
    '    addCand("C:\\\\TunLink");',
    '  } else {',
    '    addCand("/opt/tunlink");',
    '    addCand("/opt/TunLink");',
    '  }',
    '  let repoDir = "";',
    '  for (const c of candidates) {',
    '    const v = checkCandidate(c);',
    '    if (v && v.exactMatch) { repoDir = v.dir; break; }',
    '    if (v && !repoDir) repoDir = v.dir;',
    '  }',
    '  if (!repoDir) {',
    '    emit({ ok: false, error: "Cannot locate TunLink installation directory on local machine." });',
    '    return;',
    '  }',
    '  function findGit() {',
    '    const bins = ["git"];',
    '    if (process.platform === "win32") {',
    '      const la = process.env.LOCALAPPDATA || "";',
    '      bins.push("C:\\\\Program Files\\\\Git\\\\cmd\\\\git.exe", "C:\\\\Program Files (x86)\\\\Git\\\\cmd\\\\git.exe", path.join(la, "Programs", "Git", "cmd", "git.exe"));',
    '    }',
    '    for (const b of bins) {',
    '      if (b !== "git" && !fs.existsSync(b)) continue;',
    '      try { execFileSync(b, ["--version"], { stdio: "ignore", timeout: 4000, windowsHide: true }); return b; } catch {}',
    '    }',
    '    return "";',
    '  }',
    '  const gitBin = findGit();',
    '  if (gitBin) {',
    '    const runG = (args, t) => execFileSync(gitBin, args, { cwd: repoDir, encoding: "utf8", timeout: t || 30000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } });',
    '    if (!fs.existsSync(path.join(repoDir, ".git"))) {',
    '      runG(["init"], 15000);',
    '      try { runG(["symbolic-ref", "HEAD", "refs/heads/main"], 10000); } catch {}',
    '    }',
    '    try { runG(["config", "core.fileMode", "false"], 10000); } catch {}',
    '    try { runG(["remote", "set-url", "origin", REPO_URL], 10000); } catch {',
    '      try { runG(["remote", "add", "origin", REPO_URL], 10000); } catch {}',
    '    }',
    '    runG(["-c", "credential.helper=", "fetch", "origin", "+refs/heads/main:refs/remotes/origin/main", "--tags", "--quiet"], 45000);',
    '    try { runG(["reset", "--mixed", "origin/main~1"], 20000); } catch {',
    '      runG(["reset", "--mixed", "origin/main"], 20000);',
    '    }',
    '    emit({ ok: true, mode: "git-bootstrapped", repoDir, readyForNativeUpdate: true });',
    '    return;',
    '  }',
    '  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tunlink-zip-"));',
    '  try {',
    '    const zRes = await fetch(ZIP_URL, { signal: AbortSignal.timeout(45000), headers: { "User-Agent": "TunLink-Repair" } });',
    '    if (!zRes.ok) throw new Error("ZIP HTTP " + zRes.status);',
    '    const zipPath = path.join(tmpRoot, "main.zip");',
    '    const extDir = path.join(tmpRoot, "ext");',
    '    fs.mkdirSync(extDir, { recursive: true });',
    '    fs.writeFileSync(zipPath, Buffer.from(await zRes.arrayBuffer()));',
    '    if (process.platform === "win32") {',
    '      execFileSync("powershell", ["-NoProfile", "-Command", "Expand-Archive -LiteralPath \'" + zipPath.replace(/\'/g, "\'\'") + "\' -DestinationPath \'" + extDir.replace(/\'/g, "\'\'") + "\' -Force"], { timeout: 60000, windowsHide: true });',
    '    } else {',
    '      let unpacked = false;',
    '      for (const [cmd, args] of [["unzip", ["-q", "-o", zipPath, "-d", extDir]], ["python3", ["-m", "zipfile", "-e", zipPath, extDir]]]) {',
    '        try { execFileSync(cmd, args, { timeout: 60000 }); unpacked = true; break; } catch {}',
    '      }',
    '      if (!unpacked) throw new Error("No unzip/python3 available to extract ZIP");',
    '    }',
    '    let srcRoot = extDir;',
    '    if (!fs.existsSync(path.join(extDir, "src"))) {',
    '      for (const e of fs.readdirSync(extDir, { withFileTypes: true })) {',
    '        if (e.isDirectory() && fs.existsSync(path.join(extDir, e.name, "src"))) {',
    '          srcRoot = path.join(extDir, e.name); break;',
    '        }',
    '      }',
    '    }',
    '    const srcDir = path.join(srcRoot, "src");',
    '    if (fs.existsSync(srcDir)) {',
    '      for (const n of fs.readdirSync(srcDir)) {',
    '        if (n.endsWith(".mjs") || n.endsWith(".js")) {',
    '          execFileSync(process.execPath, ["--check", path.join(srcDir, n)], { timeout: 15000, windowsHide: true });',
    '        }',
    '      }',
    '    }',
    '    const pubJs = path.join(srcRoot, "public", "app.js");',
    '    if (fs.existsSync(pubJs)) execFileSync(process.execPath, ["--check", pubJs], { timeout: 15000, windowsHide: true });',
    '    const skipDirs = new Set(["data", ".git", "node_modules", ".cloudflared", "backups", "cli-profiles"]);',
    '    function copySafe(s, d) {',
    '      if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });',
    '      for (const ent of fs.readdirSync(s, { withFileTypes: true })) {',
    '        if (skipDirs.has(ent.name)) continue;',
    '        if (ent.name === ".env" || ent.name.startsWith(".env.") || ent.name.endsWith(".log") || ent.name.endsWith(".bak") || ent.name.endsWith(".key") || ent.name.endsWith(".pem") || ent.name.endsWith(".jks") || ent.name.endsWith(".vault.json") || ent.name === "tunlink.config.json") continue;',
    '        const sp = path.join(s, ent.name); const dp = path.join(d, ent.name);',
    '        if (ent.isDirectory()) copySafe(sp, dp);',
    '        else if (ent.isFile()) fs.copyFileSync(sp, dp);',
    '      }',
    '    }',
    '    copySafe(srcRoot, repoDir);',
    '    if (process.platform !== "win32") {',
    '      for (const sh of ["start-tunlink.sh", "setup-ubuntu.sh", "update-tunlink.sh"]) {',
    '        const p = path.join(repoDir, sh);',
    '        if (fs.existsSync(p)) { try { fs.chmodSync(p, 0o755); } catch {} }',
    '      }',
    '    }',
    '    let restarting = false;',
    '    if (process.platform === "linux") {',
    '      try {',
    '        execFileSync("systemctl", ["--user", "is-active", "--quiet", "tunlink.service"], { timeout: 3000 });',
    '        const ch = spawn("sh", ["-c", "sleep 1 && systemctl --user restart tunlink.service"], { detached: true, stdio: "ignore" });',
    '        ch.unref();',
    '        restarting = true;',
    '      } catch {}',
    '    }',
    '    emit({ ok: true, mode: "zip-updated", repoDir, restarting, needsManualRestart: !restarting });',
    '  } finally {',
    '    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}',
    '  }',
    '})().catch((err) => {',
    '  console.log("__TL_REPAIR_JSON__" + JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err) }));',
    '});'
  ].join('\n');
}

async function repairAndUpdateLegacyNonGitLocalAgent(localBase, localNodeId, localName) {
  const script = buildLegacyNonGitRepairNodeScript(localNodeId);
  const b64 = btoa(script);
  const cmd = `node -e "eval(Buffer.from('${b64}','base64').toString())"`;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 95000);
    const res = await fetch(`${localBase}/api/terminal/exec`, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'tunlink-self-repair',
        command: cmd
      }),
      signal: ctrl.signal
    });
    clearTimeout(timer);
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ok: false, error: txt || `HTTP ${res.status}` };
    }
    const data = await res.json().catch(() => ({}));
    const stdout = String(data?.stdout || '');
    const stderr = String(data?.stderr || '');
    const markerIdx = stdout.lastIndexOf('__TL_REPAIR_JSON__');
    if (markerIdx >= 0) {
      const jsonLine = stdout.slice(markerIdx + '__TL_REPAIR_JSON__'.length).split(/\r?\n/)[0].trim();
      try {
        return JSON.parse(jsonLine);
      } catch {}
    }
    return {
      ok: false,
      error: (stderr || stdout || `Không thực thi được bước chuyển đổi Git trên "${localName || localNodeId}".`).slice(0, 220)
    };
  } catch (err) {
    return { ok: false, error: String(err?.message || 'Lỗi kết nối cục bộ') };
  }
}

async function updateLocalAgentWithAutoRepair(localBase, localNodeId, localName, { minVersion = '', targetVersion = '' } = {}) {
  let initialHealth = null;
  try {
    const hCtrl = new AbortController();
    const hTimer = setTimeout(() => hCtrl.abort(), 3000);
    const hRes = await fetch(`${localBase}/api/health`, {
      mode: 'cors',
      cache: 'no-store',
      signal: hCtrl.signal
    });
    clearTimeout(hTimer);
    if (hRes.ok) initialHealth = await hRes.json().catch(() => null);
  } catch {}

  if (initialHealth?.nodeId && localNodeId && initialHealth.nodeId !== localNodeId) {
    return {
      ok: false,
      error: `Cổng TunLink cục bộ đang thuộc về "${initialHealth.nodeName || initialHealth.nodeId}", không phải "${localName || localNodeId}".`
    };
  }

  const initialVersion = String(initialHealth?.version || '').trim();
  const displayName = localName || localNodeId || 'Máy này';

  const callNativeUpdateCheck = async (timeoutMs = 30000) => {
    let updRes = null;
    let updData = {};
    try {
      const uCtrl = new AbortController();
      const uTimer = setTimeout(() => uCtrl.abort(), timeoutMs);
      updRes = await fetch(`${localBase}/api/update/check`, {
        method: 'POST',
        mode: 'cors',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apply: true }),
        signal: uCtrl.signal
      });
      clearTimeout(uTimer);
      updData = await updRes.json().catch(() => ({}));
    } catch (uErr) {
      updData = { error: uErr.message };
    }
    return { updRes, updData };
  };

  let { updRes, updData } = await callNativeUpdateCheck(30000);
  const rawErr = String(updData?.error || updData?.state?.lastError || updData?.message || '');
  const isNonGitUnsupported =
    updData?.state?.status === 'unsupported' ||
    /Thư mục không phải Git|không phải Git repository|Không tìm thấy Git/i.test(rawErr);

  let repairRes = null;
  if (isNonGitUnsupported) {
    showToast(`🛠️ "${displayName}" đang là bản cài rời chưa có Git — đang tự liên kết GitHub & nâng cấp (giữ nguyên toàn bộ data/)...`);
    repairRes = await repairAndUpdateLegacyNonGitLocalAgent(localBase, localNodeId, displayName);
    if (!repairRes?.ok) {
      return {
        ok: false,
        error: repairRes?.error || `Không tự chuyển đổi được bản cài rời trên "${displayName}".`,
        initialVersion
      };
    }
    if (repairRes.readyForNativeUpdate) {
      const secondTry = await callNativeUpdateCheck(40000);
      updRes = secondTry.updRes;
      updData = secondTry.updData;
    } else if (repairRes.needsManualRestart) {
      return {
        ok: false,
        needsManualRestart: true,
        repoDir: repairRes.repoDir || '',
        initialVersion,
        error: `Đã tải bản mới về "${displayName}" (${repairRes.repoDir || ''}) nhưng máy chưa cài Git & không chạy service tự khởi động lại. Hãy tắt và mở lại TunLink trên "${displayName}" rồi thử lại.`
      };
    }
  }

  const isRestarting = Boolean(updData?.restarting || repairRes?.restarting);
  if (!isRestarting) {
    const blocked =
      !updRes ||
      !updRes.ok ||
      Boolean(
        updData.error ||
        updData.deferred ||
        updData.skippedPublisher ||
        ['dirty', 'unsupported', 'error'].includes(updData.state?.status)
      );
    if (blocked) {
      const reason = updData.error || updData.message || updData.state?.lastError || (updRes ? `HTTP ${updRes.status}` : 'Không kết nối được');
      return { ok: false, error: reason, updData, initialVersion };
    }
    // Already up-to-date natively (no restart needed)
    return {
      ok: true,
      alreadyUpToDate: true,
      version: initialVersion,
      updData,
      initialVersion
    };
  }

  let sawDown = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    await new Promise((r) => setTimeout(r, 1200));
    try {
      const pCtrl = new AbortController();
      const pTimer = setTimeout(() => pCtrl.abort(), 2000);
      const pRes = await fetch(`${localBase}/api/health`, {
        mode: 'cors',
        cache: 'no-store',
        signal: pCtrl.signal
      });
      clearTimeout(pTimer);
      if (!pRes.ok) {
        sawDown = true;
        continue;
      }
      const pHealth = await pRes.json().catch(() => null);
      if (!pHealth?.version) continue;
      const minOk = !minVersion || compareSemverVersions(pHealth.version, minVersion) >= 0;
      const targetOk = !targetVersion || compareSemverVersions(pHealth.version, targetVersion) >= 0;
      const changedOrRestarted = (initialVersion && pHealth.version !== initialVersion) || (sawDown && attempt >= 1) || !initialVersion;
      if (minOk && (targetOk || changedOrRestarted)) {
        if (localBrowserAgent && (!pHealth.nodeId || localBrowserAgent.nodeId === pHealth.nodeId)) {
          localBrowserAgent.version = pHealth.version;
        }
        if (typeof updateVersionBadgeDisplay === 'function') updateVersionBadgeDisplay();
        return { ok: true, updated: true, version: pHealth.version, initialVersion };
      }
    } catch {
      sawDown = true;
    }
  }

  return {
    ok: false,
    restartingTimedOut: true,
    initialVersion,
    error: `Đang khởi động lại "${displayName}" lên bản mới — hãy đợi vài giây rồi thử lại.`
  };
}

async function grantControlOnLocalBaseWithAutoUpdate(localBase, localNodeId, localName, grantBody) {
  const postGrant = async () => {
    const res = await fetch(`${localBase}/api/control-acl/grant`, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(grantBody)
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  };

  const first = await postGrant();
  if (first.res.ok) {
    return { ok: true, res: first.res, data: first.data };
  }

  const errMsg = String(first.data?.error || '');
  const isKnownMeshPeer = (meshData?.nodes || []).some(
    (n) => n && n.nodeId === grantBody?.nodeId && n.nodeId !== localNodeId
  );
  if (first.res.status !== 400 || !/không tồn tại trong danh sách/i.test(errMsg) || !isKnownMeshPeer) {
    return { ok: false, res: first.res, data: first.data };
  }

  let health = null;
  try {
    const hCtrl = new AbortController();
    const hTimer = setTimeout(() => hCtrl.abort(), 3000);
    const hRes = await fetch(`${localBase}/api/health`, {
      mode: 'cors',
      cache: 'no-store',
      signal: hCtrl.signal
    });
    clearTimeout(hTimer);
    if (hRes.ok) health = await hRes.json().catch(() => null);
  } catch {}

  if (health?.nodeId && localNodeId && health.nodeId !== localNodeId) {
    return {
      ok: false,
      res: first.res,
      data: {
        ok: false,
        error: `Cổng TunLink cục bộ đang thuộc về "${health.nodeName || health.nodeId}", không phải "${localName || localNodeId}".`
      }
    };
  }

  if (health?.version && compareSemverVersions(health.version, MIN_SWARM_SIBLING_ACL_VERSION) < 0) {
    showToast(`🔄 "${localName || localNodeId}" đang chạy v${health.version} (chưa hỗ trợ cấp quyền máy cùng Swarm) — đang tự động cập nhật...`);
    const updOutcome = await updateLocalAgentWithAutoRepair(
      localBase,
      localNodeId,
      localName,
      { minVersion: MIN_SWARM_SIBLING_ACL_VERSION, targetVersion: meshData?.version || '' }
    );
    if (updOutcome.ok && updOutcome.updated) {
      const retry = await postGrant();
      return {
        ok: retry.res.ok,
        res: retry.res,
        data: retry.data,
        autoUpdated: true,
        updatedVersion: updOutcome.version
      };
    }
    return {
      ok: false,
      res: first.res,
      data: {
        ok: false,
        error: updOutcome.needsManualRestart || updOutcome.restartingTimedOut
          ? updOutcome.error
          : `Máy "${localName || localNodeId}" đang ở v${health.version} (cần v${MIN_SWARM_SIBLING_ACL_VERSION}+) và chưa tự cập nhật được (${updOutcome.error || 'Lỗi không xác định'}). Hãy cập nhật TunLink trên "${localName || localNodeId}" rồi thử lại.`
      }
    };
  }

  if (health?.version && compareSemverVersions(health.version, MIN_SWARM_SIBLING_ACL_VERSION) >= 0) {
    return {
      ok: false,
      res: first.res,
      data: {
        ok: false,
        error: `Máy "${localName || localNodeId}" (v${health.version}) hiện chưa có liên kết với Hub của Swarm trong cấu hình cục bộ — hãy kiểm tra liên kết trên "${localName || localNodeId}" hoặc thử lại sau khi đồng bộ.`
      }
    };
  }

  return { ok: false, res: first.res, data: first.data };
}

window.updateLocalViewerMachineNow = async (btnEl = null) => {
  if (!localBrowserAgent?.localBaseUrl || !localBrowserAgent?.nodeId) {
    showToast('⚠️ Không tìm thấy TunLink đang chạy cục bộ trên máy này.');
    return;
  }
  const prevText = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '⏳ Đang cập nhật...';
  }
  const name = localBrowserAgent.nodeName || localBrowserAgent.nodeId;
  try {
    showToast(`🔄 Đang cập nhật "${name}" (giữ nguyên toàn bộ data/)...`);
    const outcome = await updateLocalAgentWithAutoRepair(
      localBrowserAgent.localBaseUrl,
      localBrowserAgent.nodeId,
      name,
      { targetVersion: meshData?.version || '' }
    );
    if (outcome.ok && outcome.updated) {
      showToast(`✅ Đã cập nhật "${name}" lên v${outcome.version}!`);
    } else if (outcome.ok && outcome.alreadyUpToDate) {
      showToast(`✅ "${name}" đã ở bản mới nhất (v${outcome.version || '?'}).`);
    } else {
      showToast(`⚠️ ${outcome.error}`);
    }
    await refreshLocalBrowserIdentityAndPin(true);
    fetchMesh();
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = prevText;
    }
  }
};

async function postGrantControlAcl(targetHostId, targetHostName, peerNodeId, peerNodeName, useSlotProxy = false) {
  const ownPinInfo = getVerifiedOwnPinInfo(targetHostId);
  const peerObj = (meshData?.nodes || []).find((n) => n.nodeId === peerNodeId);
  const viaHubNodeId = meshData?.selfNodeId && meshData.selfNodeId !== targetHostId ? meshData.selfNodeId : '';
  const swarmId = typeof getActiveSwarmIdUi === 'function' ? getActiveSwarmIdUi() : '';
  const grantBodyBase = {
    nodeId: peerNodeId,
    nodeName: peerNodeName,
    platform: peerObj?.platform || '',
    viaHubNodeId,
    swarmId
  };
  const isDirectLocal = Boolean(targetHostId === meshData?.selfNodeId && meshData?.pinVisible === true);
  if (isDirectLocal) {
    return await (useSlotProxy ? slotApiFetch : fetch)('/api/control-acl/grant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(grantBodyBase)
    });
  }
  const localBase = ownPinInfo?.localBaseUrl || await ensureLocalAgentBaseUrlForNode(targetHostId);
  if (localBase) {
    const out = await grantControlOnLocalBaseWithAutoUpdate(localBase, targetHostId, targetHostName, grantBodyBase);
    return {
      ok: out.ok,
      status: out.res?.status || (out.ok ? 200 : 400),
      autoUpdated: Boolean(out.autoUpdated),
      updatedVersion: out.updatedVersion || '',
      json: async () => out.data
    };
  }
  const pin = prompt(`Nhập Mã PIN của máy "${targetHostName || targetHostId}" để cấp quyền cho "${peerNodeName || peerNodeId}" điều khiển:`);
  if (!pin || !pin.trim()) return null;
  return await (useSlotProxy ? slotApiFetch : fetch)('/api/control-acl/grant', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...grantBodyBase, pin: pin.trim() })
  });
}

window.grantControlAccess = async function (nodeId, nodeName = '') {
  try {
    const focused = getFocusedSlotNode();
    const targetHostId = focused?.nodeId || meshData?.selfNodeId;
    const targetHostName = focused?.nodeName || meshData?.self?.nodeName || targetHostId;
    const res = await postGrantControlAcl(targetHostId, targetHostName, nodeId, nodeName, true);
    if (!res) return;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errTxt = String(data.error || '');
      if (
        res.status === 400 &&
        /không tồn tại trong danh sách/i.test(errTxt) &&
        focused &&
        !focused.isSelf &&
        focused.version &&
        compareSemverVersions(focused.version, MIN_SWARM_SIBLING_ACL_VERSION) < 0
      ) {
        return showToast(`⚠️ Máy "${targetHostName}" đang chạy v${focused.version} — hãy bấm "🔄 Cập nhật" trên máy đó lên v${MIN_SWARM_SIBLING_ACL_VERSION}+ để cấp quyền máy cùng Swarm.`);
      }
      return showToast(`❌ ${data.error || 'Không cấp được quyền điều khiển.'}`);
    }
    showToast(
      res.autoUpdated && res.updatedVersion
        ? `✅ Đã cập nhật ${targetHostName} lên v${res.updatedVersion} và cấp quyền điều khiển cho ${nodeName || nodeId}!`
        : `✅ Đã cấp quyền điều khiển cho ${nodeName || nodeId}!`
    );
    focusedSlotSettings = null;
    lastControlAclFp = '';
    lastHomeGridFp = '';
    fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.revokeControlAccess = async function (nodeId, nodeName = '') {
  try {
    const res = await slotApiFetch('/api/control-acl/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return showToast(`❌ ${data.error || 'Không thu hồi được quyền điều khiển.'}`);
    showToast(`🔒 Đã thu hồi quyền điều khiển của ${nodeName || nodeId}.`);
    focusedSlotSettings = null;
    lastControlAclFp = '';
    lastHomeGridFp = '';
    fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.removePeer = async function (nodeId, nodeName, hideMutual) {
  const msg = hideMutual
    ? `Xóa liên kết và ẨN HAI CHIỀU với "${nodeName}"? Hai máy sẽ không còn thấy nhau nữa.`
    : `Gỡ liên kết với "${nodeName}"? Sau khi gỡ, muốn kết nối lại sẽ phải nhập mật khẩu 2 chiều.`;
  if (!confirm(msg)) return;

  const res = await fetch('/api/pair/remove', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId, nodeName, hide: hideMutual, hideMutual })
  });
  if (res.ok) {
    showToast(hideMutual ? `🚫 Đã xóa và ẩn hai chiều với ${nodeName}.` : `🔓 Đã gỡ liên kết với ${nodeName}.`);
    lastDiscoveredFingerprint = '';
    fetchMesh();
  }
};

window.blockPeer = async function (nodeId, nodeName) {
  await fetch('/api/pair/block', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId, nodeName })
  });
  showToast(`🚫 Đã ẩn máy ${nodeName} khỏi danh sách.`);
  lastDiscoveredFingerprint = '';
  fetchMesh();
};

window.unblockPeer = async function (nodeId) {
  await fetch('/api/pair/unblock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId })
  });
  showToast('👁️ Đã bỏ ẩn máy. Máy sẽ hiện lại khi có tín hiệu LAN.');
  lastDiscoveredFingerprint = '';
  fetchMesh();
};

function fallbackExecCopy(clean) {
  try {
    const ta = document.createElement('textarea');
    ta.value = clean;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '0';
    ta.style.top = '0';
    ta.style.width = '1px';
    ta.style.height = '1px';
    ta.style.padding = '0';
    ta.style.border = '0';
    ta.style.opacity = '0.01';
    document.body.appendChild(ta);
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, clean.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

window.tunlinkCopyText = async function (text) {
  const clean = String(text ?? '');
  if (!clean) return false;
  // On non-HTTPS LAN origins (e.g. http://192.168.x.x:48788), navigator.clipboard is unavailable;
  // execute execCommand synchronously right inside the user gesture before yielding microtasks.
  if (!window.isSecureContext || !navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
    return fallbackExecCopy(clean);
  }
  try {
    await navigator.clipboard.writeText(clean);
    return true;
  } catch {
    return fallbackExecCopy(clean);
  }
};

window.copyText = function (text, toastMsg) {
  window.tunlinkCopyText(text).then((ok) => {
    showToast(ok ? (toastMsg || 'Đã copy!') : '⚠️ Trình duyệt chặn copy tự động.');
  });
};

window.deleteProject = async function (id) {
  const res = await slotApiFetch(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) return;
  showToast('Đã xoá dự án khỏi danh sách.');
  focusedSlotSettings = null;
  fetchMesh();
};

window.deleteInboxFile = async function (name) {
  if (!confirm(`Xóa file "${name}" khỏi hộp thư?`)) return;
  const res = await fetch(`/api/files/${encodeURIComponent(name)}`, { method: 'DELETE' });
  if (res.ok) {
    showToast(`Đã xóa file ${name}.`);
    fetchMesh();
  }
};

// ==========================================
// Event Listeners
// ==========================================
document.getElementById('select-node')?.addEventListener('change', updateProjectDropdown);
document.getElementById('file-target-node').addEventListener('change', updateFileDestDropdown);

// Remote Domain & Tunnel Handlers (slot-scoped)
document.getElementById('remote-config-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const publicUrl = document.getElementById('input-public-url').value.trim();
  const cfTunnelToken = document.getElementById('input-cf-token').value.trim();
  const curRem = getEffectiveSettingsSource()?.remote;
  const tunnelMode = cfTunnelToken ? 'named' : (curRem?.hasCfToken && curRem?.configuredMode === 'named' ? 'named' : 'manual');

  const res = await slotApiFetch('/api/remote/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ publicUrl, cfTunnelToken, tunnelMode })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  document.getElementById('input-cf-token').value = '';
  if (data.remote?.status === 'error') {
    showToast(`⚠️ Đã lưu Domain nhưng Tunnel báo lỗi: ${data.remote.lastError}`);
  } else {
    showToast(data.remote?.activePublicUrl ? `🌐 Đã lưu Domain từ xa: ${data.remote.activePublicUrl}` : 'Đã xóa cấu hình Domain từ xa.');
  }
  focusedSlotSettings = null;
  fetchMesh();
});

document.getElementById('btn-quick-tunnel').addEventListener('click', async () => {
  const btn = document.getElementById('btn-quick-tunnel');
  btn.disabled = true;
  btn.textContent = '⏳ Đang mở & xác thực DNS (5-15s)...';
  try {
    const res = await slotApiFetch('/api/remote/quick-tunnel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start' })
    });
    const data = await res.json();
    if (!data.ok) {
      showToast(`❌ ${data.error || data.remote?.lastError || 'Không mở được Quick Tunnel'}`);
    } else if (data.remote?.lastError) {
      showToast(`⚠️ ${data.remote.activePublicUrl} — ${data.remote.lastError}`);
    } else {
      showToast(`🚀 Quick Tunnel đã sẵn sàng & xác thực HTTPS: ${data.remote.activePublicUrl}`);
    }
    focusedSlotSettings = null;
    fetchMesh();
  } finally {
    btn.disabled = false;
    btn.textContent = '🚀 Quick Tunnel miễn phí';
  }
});

document.getElementById('btn-stop-tunnel').addEventListener('click', async () => {
  const res = await slotApiFetch('/api/remote/quick-tunnel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'stop' })
  });
  if (!res.ok) return;
  showToast('⏹️ Đã dừng Cloudflare Tunnel.');
  focusedSlotSettings = null;
  fetchMesh();
});

document.getElementById('btn-copy-remote').addEventListener('click', async () => {
  const u = getEffectiveSettingsSource()?.remote?.activePublicUrl;
  if (!u) return;
  const ok = await window.tunlinkCopyText(u);
  showToast(ok ? `Đã copy địa chỉ từ xa: ${u}` : '⚠️ Không thể copy địa chỉ từ xa.');
});

document.getElementById('btn-test-remote').addEventListener('click', async () => {
  const btn = document.getElementById('btn-test-remote');
  btn.disabled = true;
  btn.textContent = '⏳ Đang test...';
  try {
    const res = await slotApiFetch('/api/remote/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(`❌ ${data.error}`);
    } else {
      const shield = data.dashboardProtected ? 'Bảo vệ Dashboard: OK (403)' : 'Cảnh báo: kiểm tra lại header proxy';
      showToast(`✅ Kết nối Domain thành công tới ${data.nodeName}! ${shield}`);
    }
  } finally {
    btn.disabled = false;
    btn.textContent = '🧪 Kiểm tra';
  }
});

document.getElementById('btn-header-guide')?.addEventListener('click', () => {
  switchWorkspaceTab('tab-guide');
});

function applySideDockCollapsed(collapsed) {
  const isCollapsed = Boolean(collapsed);
  const grid = document.getElementById('main-grid');
  if (grid) {
    grid.classList.toggle('side-collapsed', isCollapsed);
  }
  const hdrBtn = document.getElementById('btn-header-toggle-side');
  if (hdrBtn) {
    hdrBtn.setAttribute('aria-pressed', isCollapsed ? 'true' : 'false');
    hdrBtn.classList.toggle('is-active', isCollapsed);
    hdrBtn.innerHTML = isCollapsed
      ? '🧩 <span class="desktop-only">Hiện Module</span>'
      : '🧩 <span class="desktop-only">Ẩn Module</span>';
  }
  try {
    localStorage.setItem('tunlink_side_dock_collapsed', isCollapsed ? '1' : '0');
  } catch {}
}
window.setSideDockCollapsed = applySideDockCollapsed;

try {
  applySideDockCollapsed(localStorage.getItem('tunlink_side_dock_collapsed') === '1');
} catch {}

document.getElementById('btn-header-toggle-side')?.addEventListener('click', () => {
  const grid = document.getElementById('main-grid');
  applySideDockCollapsed(!grid?.classList.contains('side-collapsed'));
});

document.getElementById('btn-side-dock-collapse')?.addEventListener('click', () => {
  applySideDockCollapsed(true);
});

// Reliable submit-button activation across desktop browsers, mobile webviews & PWA shells
document.addEventListener('click', (e) => {
  const submitBtn = e.target?.closest?.('button[type="submit"], input[type="submit"]');
  if (!submitBtn || submitBtn.disabled) return;
  const form = submitBtn.form || submitBtn.closest('form');
  if (!form) return;
  e.preventDefault();
  if (typeof form.requestSubmit === 'function') {
    form.requestSubmit(submitBtn);
  } else {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  }
});

document.getElementById('btn-check-update').addEventListener('click', async () => {
  const btn = document.getElementById('btn-check-update');
  btn.disabled = true;
  btn.textContent = '🔄 Đang kiểm tra...';
  try {
    const focused = typeof getFocusedSlotNode === 'function' ? getFocusedSlotNode() : null;
    const isFocusedLocalViewer = Boolean(
      focused &&
      !focused.isSelf &&
      localBrowserAgent?.nodeId === focused.nodeId &&
      localBrowserAgent?.localBaseUrl
    );
    if (isFocusedLocalViewer) {
      const targetName = localBrowserAgent.nodeName || focused.nodeName || localBrowserAgent.nodeId;
      const outcome = await updateLocalAgentWithAutoRepair(
        localBrowserAgent.localBaseUrl,
        localBrowserAgent.nodeId,
        targetName,
        { targetVersion: meshData?.version || '' }
      );
      if (outcome.ok && outcome.updated) {
        showToast(`✅ Đã cập nhật "${targetName}" lên v${outcome.version}!`);
      } else if (outcome.ok && outcome.alreadyUpToDate) {
        showToast(`✅ "${targetName}" đã là bản mới nhất (v${outcome.version || '?'}).`);
      } else {
        showToast(`⚠️ ${outcome.error}`);
      }
      await refreshLocalBrowserIdentityAndPin(true);
      focusedSlotSettings = null;
      fetchMesh();
      return;
    }

    const res = await slotApiFetch('/api/update/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apply: true })
    });
    const data = await res.json();
    if (data.restarting) {
      showToast(`🚀 ${data.message}`);
      if (!isRemoteSlotFocused()) {
        safeReloadAfterUpdate({
          reason: 'manual-update',
          minDelayMs: 6500,
          expectedBootChange: true,
          message: `🚀 ${data.message || 'TunLink đang cập nhật & khởi động lại...'}`
        });
      }
    } else if (data.deferred) {
      showToast(`⏳ ${data.message}`);
    } else if (data.error || data.state?.status === 'error') {
      showToast(`⚠️ ${data.error || data.state?.lastError}`);
    } else if (data.state?.status === 'dirty') {
      showToast(`⚠️ ${data.state.lastError}`);
    } else if (data.state?.status === 'unsupported') {
      showToast(`ℹ️ ${data.state.lastError}`);
    } else {
      const localOutdatedOnHubView = Boolean(
        !isRemoteSlotFocused() &&
        localBrowserAgent?.nodeId &&
        localBrowserAgent.nodeId !== meshData?.selfNodeId &&
        localBrowserAgent?.localBaseUrl &&
        localBrowserAgent?.version &&
        meshData?.version &&
        compareSemverVersions(localBrowserAgent.version, meshData.version) < 0
      );
      if (localOutdatedOnHubView) {
        const localName = localBrowserAgent.nodeName || localBrowserAgent.nodeId;
        showToast(`🔄 Hub đã ở v${meshData.version}, nhưng máy này (${localName}) đang ở v${localBrowserAgent.version} — đang tự động cập nhật máy này...`);
        const localOutcome = await updateLocalAgentWithAutoRepair(
          localBrowserAgent.localBaseUrl,
          localBrowserAgent.nodeId,
          localName,
          { targetVersion: meshData.version }
        );
        if (localOutcome.ok && localOutcome.updated) {
          showToast(`✅ Đã cập nhật máy này (${localName}) lên v${localOutcome.version}!`);
        } else if (localOutcome.ok && localOutcome.alreadyUpToDate) {
          showToast(`✅ Máy này (${localName}) đã ở bản mới nhất.`);
        } else {
          showToast(`⚠️ ${localOutcome.error}`);
        }
        await refreshLocalBrowserIdentityAndPin(true);
      } else {
        showToast(`✅ TunLink đã là bản mới nhất (${data.state?.currentCommit || 'main'})!`);
      }
    }
    focusedSlotSettings = null;
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi kiểm tra cập nhật: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '🔄 Kiểm tra cập nhật';
  }
});

async function setAutoUpdateEnabled(autoUpdate, triggerEl = null) {
  const res = await slotApiFetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ autoUpdate })
  });
  if (res.ok) {
    const c1 = document.getElementById('chk-autoupdate');
    const c2 = document.getElementById('chk-autoupdate-main');
    if (c1) c1.checked = autoUpdate;
    if (c2) c2.checked = autoUpdate;
    showToast(autoUpdate ? '✅ Đã bật tự động cập nhật từ GitHub.' : '⏸️ Đã tắt tự động cập nhật.');
    focusedSlotSettings = null;
    fetchMesh();
  } else if (triggerEl) {
    triggerEl.checked = !autoUpdate;
  }
}

document.getElementById('chk-autoupdate')?.addEventListener('change', (e) => setAutoUpdateEnabled(e.target.checked, e.target));
document.getElementById('chk-autoupdate-main')?.addEventListener('change', (e) => setAutoUpdateEnabled(e.target.checked, e.target));

document.getElementById('sel-update-source')?.addEventListener('change', async (e) => {
  const updateSourcePreference = String(e.target.value || 'auto').trim();
  const res = await slotApiFetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ updateSourcePreference })
  });
  if (res.ok) {
    const labelMap = {
      auto: 'Tự động (ưu tiên Host trước, rồi GitHub)',
      host: 'Ưu tiên máy Host',
      github: 'Trực tiếp từ GitHub'
    };
    showToast(`🌐 Nguồn cập nhật đã chuyển sang: ${labelMap[updateSourcePreference] || updateSourcePreference}.`);
    focusedSlotSettings = null;
    fetchMesh();
  }
});

document.getElementById('sel-autoupdate-interval')?.addEventListener('change', async (e) => {
  const autoUpdateIntervalMin = Number(e.target.value) || 10;
  const res = await slotApiFetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ autoUpdateIntervalMin })
  });
  if (res.ok) {
    showToast(`⏱️ Đã đặt chu kỳ kiểm tra GitHub mỗi ${autoUpdateIntervalMin} phút.`);
    focusedSlotSettings = null;
    fetchMesh();
  }
});

// Clicking the header "Auto-Update" button jumps straight to Settings -> Auto-Update & Rollback card!
document.getElementById('update-pill')?.addEventListener('click', () => {
  if (typeof switchWorkspaceTab === 'function') {
    switchWorkspaceTab('tab-security');
  }
  const card = document.getElementById('card-auto-update-settings');
  if (card) {
    setTimeout(() => {
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      card.classList.add('card-highlight-pulse');
      setTimeout(() => card.classList.remove('card-highlight-pulse'), 1400);
    }, 60);
  }
  loadGitHubVersions(true);
});

document.getElementById('btn-settings-update-latest')?.addEventListener('click', () => {
  document.getElementById('btn-check-update')?.click();
});

function renderIncidentAndHostCache() {
  const banner = document.getElementById('system-incident-banner');
  const titleEl = document.getElementById('system-incident-title');
  const descEl = document.getElementById('system-incident-desc');
  const inc = meshData?.lastIncident || meshData?.updater?.lastIncident || null;
  if (banner) {
    if (inc && !inc.dismissed) {
      banner.classList.remove('hidden');
      if (titleEl) titleEl.textContent = `🛡️ ${inc.title || 'Hệ thống đã tự động Rollback để bảo vệ ổn định'}`;
      if (descEl) {
        const dt = inc.createdAt ? ` (${new Date(inc.createdAt).toLocaleString('vi-VN')})` : '';
        descEl.textContent = `${inc.reason || ''}${dt}`;
      }
    } else {
      banner.classList.add('hidden');
    }
  }

  const cacheEl = document.getElementById('update-host-cache-info');
  if (cacheEl) {
    const hc = meshData?.hostUpdateCache || meshData?.updater?.hostMirror;
    const hi = meshData?.hostInstallers || meshData?.updater?.hostInstallers;
    const instSummary = hi?.totalCount
      ? ` • Bộ cài OS sẵn trên Host: ${hi.hostReadyCount}/${hi.totalCount}${hi.desktopVersion ? ` (Desktop v${hi.desktopVersion})` : ''}`
      : '';
    if (hc?.available) {
      const mb = ((Number(hc.sizeBytes) || 0) / (1024 * 1024)).toFixed(2);
      const shaShort = String(hc.bundleSha256 || '').slice(0, 10);
      cacheEl.textContent = `✅ Đã cache sẵn v${hc.version || hc.shortSha} (${hc.shortSha}) • ${mb} MB • SHA-256: ${shaShort}...${instSummary} — Các máy Client có thể tự tải về từ Host hoặc GitHub.`;
    } else {
      cacheEl.textContent = `Chưa tạo gói cache — Host sẽ tự đồng bộ ngay sau khi khởi động/cập nhật ổn định hoặc bấm nút bên phải.${instSummary}`;
    }
  }
}

document.getElementById('btn-dismiss-incident')?.addEventListener('click', async () => {
  try {
    await fetch('/api/system/incidents/dismiss', { method: 'POST' });
    document.getElementById('system-incident-banner')?.classList.add('hidden');
    if (meshData?.lastIncident) meshData.lastIncident.dismissed = true;
    showToast('Đã đóng thông báo sự cố (bản lỗi vẫn tiếp tục được chặn tự cập nhật lại).');
  } catch {}
});

document.getElementById('btn-stage-update-cache')?.addEventListener('click', async () => {
  const btn = document.getElementById('btn-stage-update-cache');
  const prev = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ Đang đóng gói cache...';
  }
  try {
    const res = await fetch('/api/update/stage-cache', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      showToast(`❌ ${data.error || 'Không tạo được gói cache.'}`);
    } else {
      showToast(`📦 Đã cache sẵn bản ${data.version || data.shortSha} trên máy Host cho Client tải về!`);
      fetchMesh();
    }
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prev || '📦 Đồng bộ Bộ cài & Cache Host';
    }
  }
});

let cachedGhVersions = [];

function renderGitHubVersionsList() {
  const listEl = document.getElementById('gh-versions-list');
  if (!listEl) return;
  const q = (document.getElementById('gh-versions-search')?.value || '').trim().toLowerCase();
  const filtered = q
    ? cachedGhVersions.filter((v) =>
        `${v.version || ''} ${v.shortSha || ''} ${v.message || ''} ${v.refs || ''}`.toLowerCase().includes(q)
      )
    : cachedGhVersions;

  if (filtered.length === 0) {
    listEl.innerHTML = `<p class="muted small-text">${cachedGhVersions.length === 0 ? 'Chưa tải danh sách phiên bản — bấm <strong>🔄 Tải từ GitHub</strong>.' : 'Không tìm thấy phiên bản khớp từ khóa.'}</p>`;
    return;
  }

  listEl.innerHTML = filtered.map((v) => {
    const dt = v.date ? new Date(v.date).toLocaleString('vi-VN') : '';
    const verBadge = v.version
      ? `<span class="pill pill-blue">${escapeHtml(v.version)}</span>`
      : `<span class="pill pill-idle">${escapeHtml(v.shortSha)}</span>`;
    const curBadge = v.isCurrent ? `<span class="pill pill-ok">✅ Đang chạy</span>` : '';
    const latestBadge = v.isLatest ? `<span class="pill pill-blue">🆕 Mới nhất</span>` : '';
    const actionBtn = v.isCurrent
      ? `<span class="muted small-text">Phiên bản hiện tại</span>`
      : (v.isLatest
          ? `<button type="button" class="btn btn-primary btn-xs" onclick="rollbackToGitHubVersion('${escapeHtml(v.sha)}', '${escapeHtml(v.version || v.shortSha)}', true)">⬆️ Lên bản mới nhất</button>`
          : `<button type="button" class="btn btn-warn-xs" onclick="rollbackToGitHubVersion('${escapeHtml(v.sha)}', '${escapeHtml(v.version || v.shortSha)}', false)">↩️ Rollback bản này</button>`);
    return `
      <div class="gh-ver-row ${v.isCurrent ? 'is-current' : ''}">
        <div class="gh-ver-info">
          <div class="gh-ver-top">
            ${verBadge}
            <code class="gh-ver-sha">${escapeHtml(v.shortSha)}</code>
            ${curBadge}
            ${latestBadge}
            <span class="muted small-text">${escapeHtml(dt)}</span>
          </div>
          <div class="gh-ver-msg">${escapeHtml(v.message || '(Không có mô tả commit)')}</div>
        </div>
        <div class="gh-ver-act">${actionBtn}</div>
      </div>`;
  }).join('');
}

async function loadGitHubVersions(refresh = true) {
  const listEl = document.getElementById('gh-versions-list');
  const btn = document.getElementById('btn-load-gh-versions');
  if (listEl) listEl.innerHTML = `<p class="muted small-text">⏳ Đang tải danh sách phiên bản từ GitHub...</p>`;
  if (btn) btn.disabled = true;
  try {
    const res = await slotApiFetch(`/api/update/versions?limit=60&refresh=${refresh ? '1' : '0'}`);
    const data = await res.json();
    if (!res.ok || !data.ok) {
      if (listEl) listEl.innerHTML = `<p class="muted small-text">⚠️ ${escapeHtml(data.error || 'Không tải được lịch sử GitHub.')}</p>`;
      return;
    }
    cachedGhVersions = data.versions || [];
    renderGitHubVersionsList();
  } catch (err) {
    if (listEl) listEl.innerHTML = `<p class="muted small-text">❌ Lỗi kết nối: ${escapeHtml(err.message)}</p>`;
  } finally {
    if (btn) btn.disabled = false;
  }
}

window.rollbackToGitHubVersion = async function (sha, label, isLatest = false) {
  const confirmMsg = isLatest
    ? `Cập nhật lên phiên bản mới nhất (${label})? TunLink sẽ tự khởi động lại.`
    : `Rollback (quay về) phiên bản cũ "${label}" (${sha.slice(0, 7)})?\n\n• Toàn bộ dữ liệu cá nhân trong data/ được giữ nguyên 100%.\n• Auto-Update sẽ tự tạm tắt để giữ đúng phiên bản này cho tới khi bạn bật lại.`;
  if (!confirm(confirmMsg)) return;

  showToast(isLatest ? `⬆️ Đang cập nhật lên ${label}...` : `↩️ Đang rollback về phiên bản ${label}...`);
  try {
    const res = isLatest
      ? await slotApiFetch('/api/update/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ apply: true })
        })
      : await slotApiFetch('/api/update/rollback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ref: sha, version: label })
        });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      return showToast(`❌ ${data.error || 'Không chuyển được phiên bản'}`);
    }
    showToast(`✅ ${data.message}`);
    if (data.restarting && !isRemoteSlotFocused()) {
      safeReloadAfterUpdate({
        reason: 'rollback-or-update',
        minDelayMs: 6500,
        expectedBootChange: true,
        message: `✅ ${data.message}`
      });
    } else {
      focusedSlotSettings = null;
      fetchMesh();
      setTimeout(() => loadGitHubVersions(false), 3200);
    }
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

document.getElementById('btn-load-gh-versions')?.addEventListener('click', () => loadGitHubVersions(true));
document.getElementById('gh-versions-search')?.addEventListener('input', renderGitHubVersionsList);
document.querySelector('.tab-btn[data-tab="tab-security"]')?.addEventListener('click', () => {
  if (cachedGhVersions.length === 0) loadGitHubVersions(false);
});

document.getElementById('chk-autopush')?.addEventListener('change', async (e) => {
  const autoPush = e.target.checked;
  const res = await slotApiFetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ autoPush })
  });
  if (res.ok) {
    showToast(autoPush ? '🚀 Đã bật tự động Push lên GitHub (chặn dữ liệu tài khoản & bảo mật).' : '⏸️ Đã tắt tự động Push GitHub.');
    focusedSlotSettings = null;
    fetchMesh();
  } else {
    e.target.checked = !autoPush;
  }
});

document.getElementById('btn-autopush-now')?.addEventListener('click', async () => {
  const btn = document.getElementById('btn-autopush-now');
  btn.disabled = true;
  try {
    showToast('🛡️ Đang quét bảo mật & đẩy code lên GitHub...');
    const res = await slotApiFetch('/api/autopush/now', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(`❌ ${data.error || 'Push thất bại'}`);
    } else {
      showToast(data.message || '✅ Đã đồng bộ GitHub!');
    }
    focusedSlotSettings = null;
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi kết nối: ${err.message}`);
  } finally {
    btn.disabled = false;
  }
});

async function rotateVerifiedOwnPin(customPassword = '') {
  const targetNodeId = getFocusedSlotNode()?.nodeId || meshData?.selfNodeId || '';
  const verified = getVerifiedOwnPinInfo(targetNodeId);
  const payload = customPassword ? { customPassword } : {};
  if (verified?.source === 'local-agent' && verified.localBaseUrl) {
    return fetch(`${verified.localBaseUrl}/api/pair/regenerate`, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  }
  return slotApiFetch('/api/pair/regenerate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

document.getElementById('btn-copy-pass').addEventListener('click', async () => {
  const targetNodeId = getFocusedSlotNode()?.nodeId || meshData?.selfNodeId || '';
  const pw = getVerifiedOwnPinInfo(targetNodeId)?.pin;
  if (!pw) return;
  const ok = await window.tunlinkCopyText(pw);
  const focused = getFocusedSlotNode();
  showToast(
    !ok
      ? '⚠️ Trình duyệt chặn copy tự động.'
      : (focused && !focused.isSelf
        ? `Đã copy Mã PIN điều khiển của Máy /${focused.slot} (${focused.nodeName})!`
        : 'Đã copy Mã PIN điều khiển của máy này!')
  );
});

document.getElementById('btn-regen-pass').addEventListener('click', async () => {
  const res = await rotateVerifiedOwnPin('');
  if (res.ok) {
    pairPasswordRevealed = false;
    showToast('🔄 Đã tạo Mã PIN điều khiển mới (các máy đã được cấp quyền trước đó vẫn giữ nguyên quyền!)');
    focusedSlotSettings = null;
    await refreshLocalBrowserIdentityAndPin(true);
    fetchMesh();
  } else {
    const data = await res.json().catch(() => ({}));
    showToast(`❌ ${data.error || 'Không thể đổi Mã PIN lúc này.'}`);
  }
});

document.getElementById('custom-pass-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const rawVal = document.getElementById('input-custom-pass').value.trim();
  const digits = rawVal.replace(/[\s-]+/g, '');
  if (!/^\d{4,12}$/.test(digits)) {
    return showToast('❌ Mã PIN điều khiển chỉ được gồm 4 đến 12 chữ số (0-9).');
  }
  const res = await rotateVerifiedOwnPin(digits);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return showToast(`❌ ${data.error || 'Không thể lưu Mã PIN.'}`);
  document.getElementById('input-custom-pass').value = '';
  pairPasswordRevealed = false;
  showToast('✅ Đã lưu Mã PIN điều khiển riêng (quyền điều khiển của các máy đã cấp vẫn giữ nguyên).');
  focusedSlotSettings = null;
  await refreshLocalBrowserIdentityAndPin(true);
  fetchMesh();
});

document.getElementById('nodename-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const nodeName = document.getElementById('input-node-name').value.trim();
  if (!nodeName) return;
  const res = await slotApiFetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeName })
  });
  if (res.ok) {
    document.getElementById('input-node-name').value = '';
    showToast(`✅ Đã đổi tên máy thành "${nodeName}"`);
    focusedSlotSettings = null;
    fetchMesh();
  }
});

// Task dispatch submit (optional if removed from #tab-ai)
document.getElementById('task-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const targetNodeId = document.getElementById('select-node').value;
  const projectId = document.getElementById('select-project').value;
  const engine = document.getElementById('select-engine').value;
  const instruction = document.getElementById('input-instruction').value.trim();
  const continueLast = document.getElementById('chk-continue').checked;

  if (!instruction) return showToast('Vui lòng nhập lệnh hoặc yêu cầu.');

  const btn = document.getElementById('btn-run-task');
  const pill = document.getElementById('dispatch-status');
  btn.disabled = true;
  pill.className = 'pill pill-busy';
  pill.textContent = 'Đang thực thi...';

  try {
    const res = await fetch('/api/mesh/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId, projectId, engine, instruction, continueLast })
    });
    const data = await res.json();
    const box = document.getElementById('live-result');
    box.classList.remove('hidden');

    if (!res.ok) {
      document.getElementById('res-title').textContent = '❌ Có lỗi xảy ra';
      document.getElementById('res-meta').textContent = '';
      document.getElementById('res-output').textContent = data.error || 'Unknown error';
      document.getElementById('res-git').classList.add('hidden');
      pill.className = 'pill pill-err';
      pill.textContent = 'Lỗi';
    } else {
      document.getElementById('res-title').textContent = `✅ Hoàn thành trên ${data.nodeName} (${data.projectName})`;
      document.getElementById('res-meta').textContent = `${(data.durationMs / 1000).toFixed(1)}s${data.aiModel ? ` • ${data.aiModel}` : ''}`;
      document.getElementById('res-output').textContent = data.output || '(Không có nội dung)';
      const gitEl = document.getElementById('res-git');
      if (data.git?.isGit && (data.git.status || data.git.diffStat)) {
        gitEl.classList.remove('hidden');
        gitEl.textContent = `Git (${data.git.branch}):\n${data.git.status}\n${data.git.diffStat}`.trim();
      } else {
        gitEl.classList.add('hidden');
      }
      pill.className = 'pill pill-idle';
      pill.textContent = 'Hoàn thành';
      fetchMesh();
    }
  } catch (err) {
    showToast(`Lỗi kết nối: ${err.message}`);
    pill.className = 'pill pill-err';
    pill.textContent = 'Lỗi mạng';
  } finally {
    btn.disabled = false;
  }
});

// File picker & drag-drop
const fileInput = document.getElementById('file-input');
const dropzone = document.getElementById('dropzone');

function updateSelectedFilesUi() {
  const info = document.getElementById('selected-files-info');
  if (selectedFiles.length === 0) {
    info.textContent = 'Chưa chọn file nào';
    return;
  }
  const total = selectedFiles.reduce((s, f) => s + f.size, 0);
  info.textContent = `Đã chọn ${selectedFiles.length} file (${formatBytes(total)}): ${selectedFiles.map((f) => f.name).join(', ')}`;
}

document.getElementById('btn-pick-files').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  selectedFiles = Array.from(fileInput.files || []);
  updateSelectedFilesUi();
});
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  selectedFiles = Array.from(e.dataTransfer.files || []);
  updateSelectedFilesUi();
});

document.getElementById('file-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (selectedFiles.length === 0) return showToast('Vui lòng chọn ít nhất 1 file để gửi.');
  const targetNodeId = document.getElementById('file-target-node').value;
  const projectId = document.getElementById('file-target-dest').value;
  const subDir = document.getElementById('file-subdir').value.trim();
  const btn = document.getElementById('btn-send-files');
  const prog = document.getElementById('upload-progress-text');

  btn.disabled = true;
  let successCount = 0;
  try {
    for (let i = 0; i < selectedFiles.length; i++) {
      const file = selectedFiles[i];
      prog.textContent = `Đang gửi (${i + 1}/${selectedFiles.length}): ${file.name} (${formatBytes(file.size)})...`;
      const res = await fetch('/api/mesh/files/upload', {
        method: 'POST',
        headers: {
          'X-Target-Node': encodeURIComponent(targetNodeId),
          'X-File-Name': encodeURIComponent(file.name),
          'X-Project-Id': encodeURIComponent(projectId),
          'X-Sub-Dir': encodeURIComponent(subDir)
        },
        body: file
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(`❌ Lỗi gửi ${file.name}: ${data.error}`);
      } else {
        successCount += 1;
      }
    }
    if (successCount > 0) {
      showToast(`✅ Đã gửi thành công ${successCount}/${selectedFiles.length} file!`);
      selectedFiles = [];
      fileInput.value = '';
      updateSelectedFilesUi();
      fetchMesh();
    }
  } catch (err) {
    showToast(`❌ Lỗi truyền file: ${err.message}`);
  } finally {
    prog.textContent = '';
    btn.disabled = false;
  }
});

// Projects & Manual Probe
document.getElementById('project-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('proj-name').value.trim();
  const p = document.getElementById('proj-path').value.trim();
  const res = await slotApiFetch('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, path: p })
  });
  if (res.ok) {
    document.getElementById('proj-name').value = '';
    document.getElementById('proj-path').value = '';
    showToast(`Đã thêm dự án "${name}"!`);
    focusedSlotSettings = null;
    fetchMesh();
  }
});

document.getElementById('peer-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = document.getElementById('input-peer-url').value.trim();
  if (!url) return;
  const res = await fetch('/api/peers/probe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  document.getElementById('input-peer-url').value = '';
  showToast(`📡 Đã tìm thấy máy "${data.peer.nodeName}"! Nhập mật khẩu của máy đó để liên kết.`);
  lastDiscoveredFingerprint = '';
  fetchMesh();
});

// ==========================================
// Wake-on-LAN, System Control & Remote Desktop
// ==========================================
window.wakePeer = async function (nodeId, nodeName, macAddress) {
  const matched = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  let mac = macAddress || matched?.macAddress || (Array.isArray(matched?.macAddresses) ? matched.macAddresses[0] : '') || '';
  const relayNodeId = document.getElementById('wol-relay-node')?.value || '';

  // Try sending immediately using server's auto-saved MAC first — zero prompt!
  const res = await fetch('/api/mesh/wol', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId: nodeId, macAddress: mac, relayNodeId })
  });
  const data = await res.json();
  if (res.ok) {
    const relayText = Array.isArray(data.relayedBy)
      ? data.relayedBy.filter(Boolean).join(', ')
      : String(data.relayedBy || '');
    const via = relayText ? ` (qua ${relayText})` : '';
    showToast(data.message || `⚡ Đã gửi gói Wake-on-LAN tới ${nodeName} [${data.mac}]${via}! Đợi máy khởi động...`);
    return;
  }

  // Fallback prompt ONLY if the machine truly never reported any MAC yet
  if (!mac && res.status === 400 && matched?.platform !== 'android') {
    const entered = prompt(`Máy "${nodeName}" chưa từng báo MAC khi online. Nhập MAC 1 lần để lưu vĩnh viễn (vd: AA:BB:CC:DD:EE:FF):`);
    if (!entered || !entered.trim()) return;
    await fetch('/api/peers/update-mac', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId, macAddress: entered.trim() })
    });
    const retryRes = await fetch('/api/mesh/wol', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: nodeId, macAddress: entered.trim(), relayNodeId })
    });
    const retryData = await retryRes.json();
    if (!retryRes.ok) return showToast(`❌ ${retryData.error}`);
    const relayText = Array.isArray(retryData.relayedBy)
      ? retryData.relayedBy.filter(Boolean).join(', ')
      : String(retryData.relayedBy || '');
    const via = relayText ? ` (qua ${relayText})` : '';
    showToast(`⚡ Đã lưu MAC & gửi gói Wake-on-LAN tới ${nodeName} [${retryData.mac}]${via}!`);
    fetchMesh();
    return;
  }

  showToast(`❌ ${data.error || 'Không gửi được gói Wake-on-LAN.'}`);
};

window.editPeerMac = async function (nodeId, nodeName, currentMac) {
  const next = prompt(`Nhập địa chỉ MAC cho "${nodeName}" (vd: AA:BB:CC:DD:EE:FF):`, currentMac || '');
  if (next === null) return;
  const res = await fetch('/api/peers/update-mac', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId, macAddress: next.trim() })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(data.macAddress ? `✅ Đã lưu MAC cho ${nodeName}: ${data.macAddress}` : `Đã xóa MAC của ${nodeName}.`);
  fetchMesh();
};

window.focusControlNode = function (nodeId) {
  switchWorkspaceTab('tab-control');
  if (typeof window.openHomeMachineControl === 'function') {
    window.openHomeMachineControl(nodeId);
  } else {
    const sel = document.getElementById('ctrl-target-node');
    if (sel) sel.value = nodeId;
    loadTelemetry();
  }
};

window.openExplorerFor = function (nodeId) {
  switchWorkspaceTab('tab-explorer');
  const sel = document.getElementById('exp-target-node');
  if (sel) sel.value = nodeId;
  loadExplorerDir('');
};

window.openTerminalFor = function (nodeId) {
  switchWorkspaceTab('tab-terminal');
  const sel = document.getElementById('term-target-node');
  if (sel) sel.value = nodeId;
  document.getElementById('term-input')?.focus();
};

function switchWorkspaceTab(tabId, { pushHistory = true, subview = '' } = {}) {
  if (!tabId) return;
  const targetPane = document.getElementById(tabId);
  if (!targetPane) return;
  const urlSubview = new URLSearchParams(window.location.search).get('subview') || '';
  const effectiveSubview = String(subview || (tabId === 'tab-aipool' ? urlSubview : '') || '').trim();
  if (pushHistory && Object.prototype.hasOwnProperty.call(TAB_TO_SLUG, tabId)) {
    const nextPath = getPermalinkPathForTab(tabId, activeSlotNum, effectiveSubview);
    const curFull = `${window.location.pathname}${window.location.search}`;
    if (curFull !== nextPath) {
      try {
        window.history.pushState({ tabId, slot: activeSlotNum, subview: effectiveSubview }, '', `${nextPath}${window.location.hash || ''}`);
      } catch {}
    }
  }
  document.querySelectorAll('.tab-btn[data-tab]').forEach((b) => {
    const sameTab = b.dataset.tab === tabId;
    const btnSub = b.dataset.subview || '';
    const subMatch = effectiveSubview && effectiveSubview !== 'all'
      ? btnSub === effectiveSubview
      : (!btnSub || btnSub === 'all');
    b.classList.toggle('active', sameTab && subMatch);
  });
  if (tabId !== 'tab-custom-plugin-view') {
    document.querySelectorAll('#custom-sidebar-tabs-wrap .custom-tab-btn').forEach((b) => {
      b.classList.remove('active');
    });
  }
  document.querySelectorAll('#col-main > .tab-pane, #col-main > .tab-panel').forEach((p) => {
    const active = p.id === tabId;
    p.classList.toggle('active', active);
    p.classList.toggle('hidden', !active);
  });
  document.body.classList.remove('mob-view-fleet');
  document.body.classList.add('mob-view-workspace');
  document.querySelectorAll('.mob-nav-btn').forEach((b) => {
    const view = b.dataset.mobView;
    const matched =
      view === tabId ||
      (view === 'tab-explorer' && (tabId === 'tab-terminal' || tabId === 'tab-bridge')) ||
      (view === 'tab-ai' && (tabId === 'tab-model-lab' || tabId === 'tab-alliance'));
    b.classList.toggle('active', matched);
  });
  document.querySelectorAll('#mob-drawer-nav-grid .mob-drawer-nav-item[data-tab]').forEach((item) => {
    const sameTab = item.dataset.tab === tabId;
    const itemSub = item.dataset.subview || '';
    const subMatch = effectiveSubview && effectiveSubview !== 'all'
      ? itemSub === effectiveSubview
      : (!itemSub || itemSub === 'all');
    item.classList.toggle('active', sameTab && subMatch);
  });
  const mobStripLabel = document.getElementById('mob-active-tab-label');
  if (mobStripLabel) {
    const srcBtn = document.querySelector(`.workspace-tabs .tab-btn.active[data-tab="${tabId}"]`) || document.querySelector(`.workspace-tabs .tab-btn[data-tab="${tabId}"]`);
    const txt = srcBtn ? srcBtn.textContent.replace(/\s+/g, ' ').trim() : '';
    if (txt) mobStripLabel.textContent = txt;
  }
  if (tabId === 'tab-explorer' && !explorerState.loaded) {
    loadExplorerDir('');
  }
  if (tabId === 'tab-ai') {
    if (typeof loadProjectHarnessPanel === 'function') loadProjectHarnessPanel();
    if (typeof loadObsidianVault === 'function') loadObsidianVault();
  }
  if (tabId === 'tab-model-lab' && typeof window.onModelLabTabShown === 'function') {
    window.onModelLabTabShown();
  } else if (tabId !== 'tab-model-lab' && typeof window.onModelLabTabHidden === 'function') {
    window.onModelLabTabHidden();
  }
  if (tabId === 'tab-aipool') {
    if (typeof window.refreshGeneratedImagesGallery === 'function') window.refreshGeneratedImagesGallery();
    if (typeof window.scanAndroidGeminiWorker === 'function') window.scanAndroidGeminiWorker({ silent: true });
  }
  if (tabId === 'tab-alliance' && typeof window.onAllianceTabShown === 'function') {
    window.onAllianceTabShown();
  } else if (tabId !== 'tab-alliance' && typeof window.onAllianceTabHidden === 'function') {
    window.onAllianceTabHidden();
  }
  if (tabId === 'tab-workflow' && typeof loadWorkflowOverview === 'function') {
    loadWorkflowOverview(true);
  }
  if (window.TunLinkWorklogDaily && typeof window.TunLinkWorklogDaily.onTabShown === 'function') {
    window.TunLinkWorklogDaily.onTabShown(tabId);
  }
  if (tabId === 'tab-control' && window.TunLinkTopology) {
    requestAnimationFrame(() => {
      window.TunLinkTopology.ensureAnimationLoop?.();
      window.TunLinkTopology.fitView?.();
    });
  }
  if (tabId === 'tab-aipool' && window.TunLinkExtApi) {
    if (typeof window.TunLinkExtApi.setSubview === 'function') {
      window.TunLinkExtApi.setSubview(effectiveSubview || 'all');
    }
    if (typeof window.TunLinkExtApi.loadCluster === 'function') {
      window.TunLinkExtApi.loadCluster();
    }
  }
  if (tabId === 'tab-security') {
    if (window.TunLinkToolInstaller && typeof window.TunLinkToolInstaller.onTabShown === 'function') {
      window.TunLinkToolInstaller.onTabShown();
    }
    if (typeof window.loadAllianceDefaultSettings === 'function') {
      window.loadAllianceDefaultSettings();
    }
    if (typeof loadSecSwarmInvites === 'function') {
      loadSecSwarmInvites();
    }
    if (/\/tools\/?$/i.test(window.location.pathname || '')) {
      requestAnimationFrame(() => {
        document.getElementById('card-tool-installer')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }
  if (tabId === 'tab-customize' && window.TunLinkCustomizations && typeof window.TunLinkCustomizations.onTabShown === 'function') {
    window.TunLinkCustomizations.onTabShown();
  }
  if (tabId === 'tab-guide' && window.TunLinkGuide && typeof window.TunLinkGuide.onTabShown === 'function') {
    window.TunLinkGuide.onTabShown();
  }
  if (tabId === 'tab-feedback' && typeof fetchFeedbackForum === 'function') {
    fetchFeedbackForum();
  }
  if (tabId === 'tab-vms' && window.TunLinkVms && typeof window.TunLinkVms.onTabShown === 'function') {
    window.TunLinkVms.onTabShown();
  } else if (tabId !== 'tab-vms' && window.TunLinkVms && typeof window.TunLinkVms.onTabHidden === 'function') {
    window.TunLinkVms.onTabHidden();
  }
  if (window.TunLinkQuickHelp && typeof window.TunLinkQuickHelp.onTabShown === 'function') {
    window.TunLinkQuickHelp.onTabShown(tabId, effectiveSubview);
  }
}
window.switchWorkspaceTab = switchWorkspaceTab;

document.querySelectorAll('.tab-btn[data-tab]').forEach((btn) => {
  btn.addEventListener('click', (e) => {
    if (btn.tagName === 'A' && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)) {
      return;
    }
    e.preventDefault();
    switchWorkspaceTab(btn.dataset.tab, { pushHistory: true, subview: btn.dataset.subview || '' });
  });
});

window.addEventListener('popstate', () => {
  const parsed = parseInitialSlotFromUrl();
  activeSlotNum = parsed.slot || null;
  syncSidebarPermalinkHrefs();
  const urlTabParam = new URLSearchParams(window.location.search).get('tab');
  const nextTabId = (urlTabParam && document.getElementById(urlTabParam))
    ? urlTabParam
    : (SLUG_TO_TAB[parsed.sub] || 'tab-control');
  switchWorkspaceTab(nextTabId, { pushHistory: false });
  if (typeof selectMachineSlot === 'function') {
    selectMachineSlot(parsed.slot, false);
  }
});

// Reliable cross-page navigation for "💬 Chat AI" (desktop sidebar, mobile bottom nav, quick chat ↗, topology inspector)
document.addEventListener('click', (e) => {
  const chatAnchor = e.target?.closest?.('a[href="/chat"], a.tab-btn-chat, a.mob-nav-chat');
  if (!chatAnchor) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  if (chatAnchor.getAttribute('target') === '_blank') return;
  e.preventDefault();
  const slotNum = Number(activeSlotNum);
  const targetUrl = Number.isInteger(slotNum) && slotNum >= 1 ? `/${slotNum}/chat` : '/chat';
  window.location.assign(targetUrl);
});

// ==========================================
// Full Remote File Explorer
// ==========================================
const explorerState = {
  loaded: false,
  currentPath: '',
  parentPath: null
};

async function loadExplorerDir(dirPath) {
  const nodeId = document.getElementById('exp-target-node').value;
  if (!nodeId) return;
  const listEl = document.getElementById('exp-list');
  listEl.innerHTML = '<p class="muted">Đang tải thư mục...</p>';
  try {
    const res = await meshOrLocalFetch(nodeId, {
      localPath: `/api/fs/list?path=${encodeURIComponent(dirPath || '')}`,
      meshPath: `/api/mesh/fs/list?nodeId=${encodeURIComponent(nodeId)}&path=${encodeURIComponent(dirPath || '')}`
    });
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 403 && data?.code === 'CONTROL_PERMISSION_REQUIRED') {
        const node = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
        const safeId = escapeHtml(nodeId).replace(/'/g, "\\'");
        const safeName = escapeHtml(data.targetNodeName || node?.nodeName || nodeId).replace(/'/g, "\\'");
        if (isPhysicalLocalTarget(nodeId)) {
          const hubId =
            (data?.requiredPeerNodeId && data.requiredPeerNodeId !== nodeId ? data.requiredPeerNodeId : '') ||
            meshData?.selfNodeId ||
            '';
          const safeHubId = escapeJsAttr(hubId);
          const safeHubName = escapeJsAttr(getSelfNodeName() || hubId || 'Hub');
          listEl.innerHTML = `
            <div class="control-access-banner">
              <div class="control-access-msg">🛡️ Bạn đang ngồi trên chính máy "${escapeHtml(node?.nodeName || nodeId)}" — bấm 1 chạm để mở quyền duyệt tệp cục bộ (không cần PIN).</div>
              <button type="button" class="btn btn-accent btn-xs" onclick="grantHubControlOnLocalAgent('${safeId}', '${safeHubId}', '${safeHubName}', () => loadExplorerDir(''))">✅ Cấp quyền 1-Click</button>
            </div>`;
        } else {
          listEl.innerHTML = `
            <div class="control-access-banner">
              <div class="control-access-msg">🔒 ${escapeHtml(data.error || 'Chưa được cấp quyền duyệt tệp trên máy này.')}</div>
              <button type="button" class="btn btn-accent btn-xs" onclick="openPairKeypadModal('control-unlock', { targetNodeId: '${safeId}', targetNodeName: '${safeName}', onUnlocked: () => loadExplorerDir('') })">🔑 Xin cấp quyền truy cập (Nhập PIN)</button>
            </div>`;
        }
        handleControlPermissionError(res, data, nodeId, node?.nodeName || '', () => loadExplorerDir(dirPath));
        return;
      }
      listEl.innerHTML = `<p class="muted">⚠️ ${escapeHtml(data.error || 'Không mở được thư mục')}</p>`;
      return;
    }
    explorerState.loaded = true;
    explorerState.currentPath = data.currentPath;
    explorerState.parentPath = data.parentPath;
    document.getElementById('exp-path-input').value = data.currentPath;

    document.getElementById('exp-roots').innerHTML = (data.roots || [])
      .map(
        (r) =>
          `<button type="button" class="chip-btn" onclick="browseExplorerPath('${escapeJsAttr(r.path)}')">${escapeHtml(r.label)}</button>`
      )
      .join('');

    const entries = data.entries || [];
    if (entries.length === 0) {
      listEl.innerHTML = '<p class="muted">Thư mục trống.</p>';
      return;
    }
    const localDlBase = getLocalAgentBaseUrlForNode(nodeId);
    listEl.innerHTML = entries
      .map((item) => {
        const safePath = escapeJsAttr(item.path);
        const safeItemName = escapeJsAttr(item.name);
        const icon = item.isDirectory ? '📁' : '📄';
        const meta = item.isDirectory ? 'Thư mục' : formatBytes(item.size);
        const dlHref = localDlBase
          ? `${localDlBase}/api/fs/download?path=${encodeURIComponent(item.path)}`
          : `/api/mesh/fs/download?nodeId=${encodeURIComponent(nodeId)}&path=${encodeURIComponent(item.path)}`;
        const actions = item.isDirectory
          ? `<button type="button" class="btn btn-xs btn-secondary" onclick="browseExplorerPath('${safePath}')">Mở</button>`
          : `<button type="button" class="btn btn-xs btn-secondary" onclick="openRemoteEditor('${safePath}')">✏️ Xem/Sửa</button>
             <a class="btn btn-xs btn-ghost" href="${escapeHtml(dlHref)}">⬇ Tải</a>`;
        return `
          <div class="exp-row">
            <div class="exp-name" onclick="${item.isDirectory ? `browseExplorerPath('${safePath}')` : `openRemoteEditor('${safePath}')`}">
              <span>${icon}</span>
              <div>
                <strong>${escapeHtml(item.name)}</strong>
                <div class="proj-path">${meta} • ${new Date(item.modifiedAt).toLocaleString('vi-VN')}</div>
              </div>
            </div>
            <div class="btn-group">
              ${actions}
              <button type="button" class="btn btn-xs btn-ghost" onclick="renameRemoteEntry('${safePath}', '${safeItemName}')">Đổi tên</button>
              <button type="button" class="btn btn-danger-xs" onclick="deleteRemoteEntry('${safePath}', '${safeItemName}')">Xoá</button>
            </div>
          </div>`;
      })
      .join('');
  } catch (err) {
    listEl.innerHTML = `<p class="muted">⚠️ Lỗi: ${escapeHtml(err.message)}</p>`;
  }
}

window.browseExplorerPath = function (p) {
  loadExplorerDir(p);
};

let editorContext = { nodeId: '', path: '' };
window.openRemoteEditor = async function (filePath) {
  const nodeId = document.getElementById('exp-target-node').value;
  const res = await meshOrLocalFetch(nodeId, {
    localPath: `/api/fs/read?path=${encodeURIComponent(filePath)}`,
    meshPath: `/api/mesh/fs/read?nodeId=${encodeURIComponent(nodeId)}&path=${encodeURIComponent(filePath)}`
  });
  const data = await res.json();
  if (!res.ok) return showToast(`⚠️ ${data.error}`);
  editorContext = { nodeId, path: data.path };
  document.getElementById('editor-title').textContent = `✏️ ${data.name}`;
  document.getElementById('editor-path').textContent = data.path;
  document.getElementById('editor-content').value = data.content || '';
  document.getElementById('editor-modal').classList.remove('hidden');
};

document.getElementById('btn-editor-close').addEventListener('click', () => {
  document.getElementById('editor-modal').classList.add('hidden');
});
document.getElementById('btn-editor-save').addEventListener('click', async () => {
  const content = document.getElementById('editor-content').value;
  const res = await meshOrLocalFetch(editorContext.nodeId, {
    localPath: '/api/fs/write',
    meshPath: '/api/mesh/fs/write',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    localBody: JSON.stringify({ path: editorContext.path, content }),
    meshBody: JSON.stringify({ targetNodeId: editorContext.nodeId, path: editorContext.path, content })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`💾 Đã lưu file ${data.name} (${formatBytes(data.size)})!`);
  loadExplorerDir(explorerState.currentPath);
});

window.renameRemoteEntry = async function (oldPath, currentName) {
  const newName = prompt(`Đổi tên "${currentName}" thành:`, currentName);
  if (!newName || newName.trim() === currentName) return;
  const targetNodeId = document.getElementById('exp-target-node').value;
  const res = await meshOrLocalFetch(targetNodeId, {
    localPath: '/api/fs/rename',
    meshPath: '/api/mesh/fs/rename',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    localBody: JSON.stringify({ oldPath, newName: newName.trim() }),
    meshBody: JSON.stringify({ targetNodeId, oldPath, newName: newName.trim() })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`✅ Đã đổi tên thành ${data.name}`);
  loadExplorerDir(explorerState.currentPath);
};

window.deleteRemoteEntry = async function (targetPath, name) {
  if (!confirm(`Xóa vĩnh viễn "${name}" trên máy đích?`)) return;
  const targetNodeId = document.getElementById('exp-target-node').value;
  const res = await meshOrLocalFetch(targetNodeId, {
    localPath: '/api/fs/delete',
    meshPath: '/api/mesh/fs/delete',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    localBody: JSON.stringify({ path: targetPath }),
    meshBody: JSON.stringify({ targetNodeId, path: targetPath })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`🗑️ Đã xóa ${name}`);
  loadExplorerDir(explorerState.currentPath);
};

document.getElementById('exp-target-node').addEventListener('change', () => loadExplorerDir(''));
document.getElementById('exp-path-form').addEventListener('submit', (e) => {
  e.preventDefault();
  loadExplorerDir(document.getElementById('exp-path-input').value.trim());
});
document.getElementById('btn-exp-up').addEventListener('click', () => {
  if (explorerState.parentPath) loadExplorerDir(explorerState.parentPath);
});
document.getElementById('btn-exp-mkdir').addEventListener('click', async () => {
  const name = prompt('Tên thư mục mới:');
  if (!name || !name.trim()) return;
  const targetNodeId = document.getElementById('exp-target-node').value;
  const res = await meshOrLocalFetch(targetNodeId, {
    localPath: '/api/fs/mkdir',
    meshPath: '/api/mesh/fs/mkdir',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    localBody: JSON.stringify({ parentPath: explorerState.currentPath, name: name.trim() }),
    meshBody: JSON.stringify({ targetNodeId, parentPath: explorerState.currentPath, name: name.trim() })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`📁 Đã tạo thư mục ${data.name}`);
  loadExplorerDir(explorerState.currentPath);
});

const expUploadInput = document.getElementById('exp-upload-input');
document.getElementById('btn-exp-upload').addEventListener('click', () => expUploadInput.click());
expUploadInput.addEventListener('change', async () => {
  const files = Array.from(expUploadInput.files || []);
  if (files.length === 0) return;
  const targetNodeId = document.getElementById('exp-target-node').value;
  for (const f of files) {
    showToast(`⬆️ Đang upload ${f.name}...`);
    const res = await meshOrLocalFetch(targetNodeId, {
      localPath: '/api/fs/upload',
      meshPath: '/api/mesh/fs/upload',
      method: 'POST',
      localHeaders: {
        'X-Target-Dir': encodeURIComponent(explorerState.currentPath),
        'X-File-Name': encodeURIComponent(f.name)
      },
      meshHeaders: {
        'X-Target-Node': encodeURIComponent(targetNodeId),
        'X-Target-Dir': encodeURIComponent(explorerState.currentPath),
        'X-File-Name': encodeURIComponent(f.name)
      },
      localBody: f,
      meshBody: f
    });
    const data = await res.json();
    if (!res.ok) showToast(`❌ Lỗi upload ${f.name}: ${data.error}`);
  }
  expUploadInput.value = '';
  showToast(`✅ Đã upload xong ${files.length} file vào ${explorerState.currentPath}!`);
  loadExplorerDir(explorerState.currentPath);
});

// ==========================================
// Stateful Live Terminal
// ==========================================
const termHistory = [];
let termHistIdx = -1;
const termCwds = {};

async function executeTerminalCommand(cmd) {
  const targetNodeId = document.getElementById('term-target-node').value;
  if (!targetNodeId) return;
  const outEl = document.getElementById('term-output');
  const btn = document.getElementById('btn-term-run');
  const node = (meshData?.nodes || []).find((n) => n.nodeId === targetNodeId);
  const label = node?.nodeName || targetNodeId;

  const cmdDiv = document.createElement('div');
  cmdDiv.className = 'term-cmd';
  cmdDiv.textContent = `[${label}] ${termCwds[targetNodeId] || '~'}> ${cmd}`;
  outEl.appendChild(cmdDiv);
  outEl.scrollTop = outEl.scrollHeight;

  btn.disabled = true;
  try {
    const res = await meshOrLocalFetch(targetNodeId, {
      localPath: '/api/terminal/exec',
      meshPath: '/api/mesh/terminal/exec',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      localBody: JSON.stringify({
        sessionId: `web-${targetNodeId}`,
        command: cmd,
        cwd: termCwds[targetNodeId] || ''
      }),
      meshBody: JSON.stringify({
        targetNodeId,
        sessionId: `web-${targetNodeId}`,
        command: cmd,
        cwd: termCwds[targetNodeId] || ''
      })
    });
    const data = await res.json();
    if (!res.ok) {
      handleControlPermissionError(res, data, targetNodeId, label, () => executeTerminalCommand(cmd));
      const errDiv = document.createElement('div');
      errDiv.className = 'term-stderr';
      errDiv.textContent = `Lỗi: ${data.error}`;
      outEl.appendChild(errDiv);
    } else {
      if (data.cwd) {
        termCwds[targetNodeId] = data.cwd;
        document.getElementById('term-cwd-label').textContent = data.cwd;
      }
      if (data.stdout) {
        const sDiv = document.createElement('div');
        sDiv.className = 'term-stdout';
        sDiv.textContent = data.stdout;
        outEl.appendChild(sDiv);
      }
      if (data.stderr) {
        const eDiv = document.createElement('div');
        eDiv.className = 'term-stderr';
        eDiv.textContent = data.stderr;
        outEl.appendChild(eDiv);
      }
    }
    outEl.scrollTop = outEl.scrollHeight;
  } catch (err) {
    const errDiv = document.createElement('div');
    errDiv.className = 'term-stderr';
    errDiv.textContent = `Lỗi mạng: ${err.message}`;
    outEl.appendChild(errDiv);
  } finally {
    btn.disabled = false;
  }
}

window.runQuickTerm = function (cmd) {
  executeTerminalCommand(cmd);
};

document.getElementById('term-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const inp = document.getElementById('term-input');
  const cmd = inp.value.trim();
  if (!cmd) return;
  termHistory.unshift(cmd);
  termHistIdx = -1;
  inp.value = '';
  executeTerminalCommand(cmd);
});

document.getElementById('term-input').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowUp' && termHistory.length > 0) {
    e.preventDefault();
    termHistIdx = Math.min(termHistory.length - 1, termHistIdx + 1);
    e.target.value = termHistory[termHistIdx];
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    termHistIdx = Math.max(-1, termHistIdx - 1);
    e.target.value = termHistIdx >= 0 ? termHistory[termHistIdx] : '';
  }
});

document.getElementById('term-target-node').addEventListener('change', (e) => {
  document.getElementById('term-cwd-label').textContent = termCwds[e.target.value] || '~';
});

document.getElementById('btn-term-clear').addEventListener('click', () => {
  document.getElementById('term-output').innerHTML = '';
});

// ==========================================
// Shared Notes & Auto Clipboard Sync
// ==========================================
let lastNotesFp = '';
function renderSharedNotes(notes) {
  const fp = JSON.stringify(notes.map((n) => n.id));
  if (fp === lastNotesFp) return;
  lastNotesFp = fp;

  const el = document.getElementById('notes-list');
  if (!el) return;
  if (notes.length === 0) {
    el.innerHTML = '<p class="muted">Chưa có ghi chú chia sẻ nào.</p>';
    return;
  }
  el.innerHTML = notes
    .map((n) => {
      const safeText = escapeHtml(n.text);
      const openBtn = n.isUrl
        ? `<a class="btn btn-xs btn-secondary" href="${escapeHtml(n.text)}" target="_blank" rel="noopener">🌐 Mở link</a>`
        : '';
      return `
        <div class="note-item">
          <div class="hist-top">
            <strong>${escapeHtml(n.fromNodeName)}</strong>
            <span class="muted">${new Date(n.createdAt).toLocaleString('vi-VN')}</span>
          </div>
          <div class="note-body">${safeText}</div>
          <div class="btn-group">
            <button type="button" class="btn btn-xs btn-ghost" onclick="copyNoteById('${escapeHtml(n.id)}')">📋 Copy</button>
            ${openBtn}
            <button type="button" class="btn btn-danger-xs" onclick="deleteSharedNote('${escapeHtml(n.id)}')">Xoá</button>
          </div>
        </div>`;
    })
    .join('');
}

window.copyNoteById = async function (id) {
  const found = (meshData?.bridge?.notes || []).find((n) => n.id === id);
  if (!found) return;
  const ok = await window.tunlinkCopyText(found.text);
  showToast(ok ? '📋 Đã copy ghi chú vào Clipboard!' : '⚠️ Không thể copy ghi chú.');
};

window.deleteSharedNote = async function (id) {
  await fetch(`/api/mesh/bridge/note/${encodeURIComponent(id)}`, { method: 'DELETE' });
  lastNotesFp = '';
  fetchMesh();
};

document.getElementById('note-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const inp = document.getElementById('note-input');
  const text = inp.value.trim();
  if (!text) return;
  const res = await fetch('/api/mesh/bridge/note', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text })
  });
  if (res.ok) {
    inp.value = '';
    lastNotesFp = '';
    showToast('📨 Đã gửi ghi chú tới tất cả các máy đã liên kết!');
    fetchMesh();
  }
});

document.getElementById('note-input').addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key === 'Enter') {
    e.preventDefault();
    document.getElementById('note-form').requestSubmit();
  }
});

document.getElementById('chk-clipboard-sync').addEventListener('change', async (e) => {
  const enabled = e.target.checked;
  const res = await fetch('/api/mesh/bridge/clipboard-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled })
  });
  if (res.ok) {
    showToast(enabled ? '🔄 Đã bật tự động đồng bộ Clipboard 2 chiều!' : '⏸️ Đã tắt tự động đồng bộ Clipboard.');
    fetchMesh();
  }
});

document.getElementById('btn-sync-now')?.addEventListener('click', async () => {
  const btn = document.getElementById('btn-sync-now');
  if (btn) btn.disabled = true;
  try {
    await fetch('/api/mesh/sync', { method: 'POST' });
    lastDiscoveredFingerprint = '';
    await fetchMesh();
    showToast('🔄 Đã đồng bộ trạng thái các máy!');
  } finally {
    if (btn) btn.disabled = false;
  }
});

function formatUptime(sec) {
  const s = Number(sec) || 0;
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${d > 0 ? `${d}d ` : ''}${h}h ${m}m`;
}

async function loadTelemetry() {
  const nodeId = document.getElementById('ctrl-target-node').value;
  if (!nodeId) return;
  const strip = document.getElementById('telemetry-strip');
  strip.innerHTML = '<span class="muted">Đang đo thông số trực tiếp...</span>';
  try {
    const res = await meshOrLocalFetch(nodeId, {
      localPath: '/api/control/telemetry',
      meshPath: `/api/mesh/telemetry?nodeId=${encodeURIComponent(nodeId)}`
    });
    const data = await readJsonResponseSafe(res, { error: `Phản hồi không hợp lệ (HTTP ${res.status})` });
    if (!res.ok) {
      strip.innerHTML = `<span class="muted">⚠️ ${escapeHtml(data.error || 'Không lấy được thông số')}</span>`;
      return;
    }
    if (data.unsupported) {
      strip.innerHTML = `<span class="tele-chip">🌐 ${escapeHtml(data.message || 'Thiết bị trình duyệt web')}</span>`;
      return;
    }
    const chips = [
      `<span class="tele-chip">CPU: ${data.cpuPercent}% (${data.cpuCores} luồng)${data.cpuTempC != null ? ` • 🌡️ ${data.cpuTempC}°C` : ''}</span>`,
      `<span class="tele-chip">RAM: ${data.ramUsedGb}/${data.ramTotalGb} GB (${data.ramPercent}%)</span>`
    ];
    if (data.gpu) {
      const gpuList = Array.isArray(data.gpu.gpus) ? data.gpu.gpus : [];
      if (gpuList.length > 1) {
        for (const g of gpuList) {
          const gShort = shortGpuName(g.name || 'GPU');
          const gTemp = g.tempC != null ? ` • 🌡️ ${g.tempC}°C` : '';
          chips.push(
            `<span class="tele-chip green">VGA #${g.index ?? 0}: ${escapeHtml(gShort)} • ${g.utilPercent ?? 0}%${gTemp} • ${g.vramUsedGb ?? 0}/${g.vramTotalGb ?? 0} GB</span>`
          );
        }
        chips.push(
          `<span class="tele-chip green">Tổng ${gpuList.length} VGA: VRAM ${data.gpu.vramUsedGb}/${data.gpu.vramTotalGb} GB</span>`
        );
      } else {
        chips.push(
          `<span class="tele-chip green">VGA: ${escapeHtml(data.gpu.name || 'GPU')} • ${data.gpu.utilPercent}% • 🌡️ ${data.gpu.tempC}°C • VRAM ${data.gpu.vramUsedGb}/${data.gpu.vramTotalGb} GB</span>`
        );
      }
    }
    if (data.disk?.primary) {
      const d = data.disk.primary;
      chips.push(
        `<span class="tele-chip">💾 Ổ trống (${escapeHtml(d.mount)}): ${d.freeGb} GB / ${d.totalGb} GB</span>`
      );
    }
    chips.push(`<span class="tele-chip">⏱️ Uptime: ${formatUptime(data.uptimeSec)}</span>`);
    if (data.battery) {
      chips.push(`<span class="tele-chip green">🔋 Pin: ${data.battery.percent}% (${escapeHtml(data.battery.status)})</span>`);
    }
    strip.innerHTML = chips.join('');
    // Also cache for homepage tiles
    if (nodeId && typeof peerLiveTelemetryCache === 'object') {
      peerLiveTelemetryCache[nodeId] = { at: Date.now(), data };
      if (meshData?.nodes) renderHomeMachineTiles(meshData.nodes);
    }
  } catch (err) {
    strip.innerHTML = `<span class="muted">⚠️ Lỗi: ${escapeHtml(err.message)}</span>`;
  }
}

window.sendControlAction = async function (action, needConfirm = false) {
  const targetNodeId = document.getElementById('ctrl-target-node').value;
  const node = (meshData?.nodes || []).find((n) => n.nodeId === targetNodeId);
  const label = node?.nodeName || targetNodeId;
  if (needConfirm && !confirm(`Xác nhận gửi lệnh "${action}" tới máy "${label}"?`)) return;

  const res = await meshOrLocalFetch(targetNodeId, {
    localPath: '/api/control/exec',
    meshPath: '/api/mesh/control',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    localBody: JSON.stringify({ action }),
    meshBody: JSON.stringify({ targetNodeId, action })
  });
  const data = await res.json();
  if (!res.ok) {
    if (handleControlPermissionError(res, data, targetNodeId, label, () => window.sendControlAction(action, false))) return;
    if (data?.needsPin && (action === 'unlock' || action === 'login')) {
      toggleAutoLoginForm(true);
      showToast('🔑 Hãy nhập & lưu Mã PIN hoặc Hình vẽ Pattern của điện thoại trước, sau đó bấm 🔓 Mở khóa!');
      return;
    }
    return showToast(`❌ ${data.error}`);
  }
  showToast(`✅ ${data.message || `Đã gửi lệnh ${action} tới ${label}`}`);
};

window.pushClipboardToTarget = async function (overrideNodeId = null) {
  const targetNodeId = overrideNodeId || document.getElementById('ctrl-target-node').value;
  let text = '';
  try {
    text = await navigator.clipboard.readText();
  } catch {
    text = prompt('Trình duyệt chặn đọc Clipboard tự động — dán nội dung muốn gửi sang máy kia:') || '';
  }
  if (!text) return showToast('Clipboard đang trống.');
  const res = await meshOrLocalFetch(targetNodeId, {
    localPath: '/api/control/exec',
    meshPath: '/api/mesh/control',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    localBody: JSON.stringify({ action: 'clipboard_set', value: text }),
    meshBody: JSON.stringify({ targetNodeId, action: 'clipboard_set', value: text })
  });
  const data = await res.json();
  if (!res.ok) {
    if (handleControlPermissionError(res, data, targetNodeId, '', () => window.pushClipboardToTarget(overrideNodeId))) return;
    return showToast(`❌ ${data.error}`);
  }
  showToast(`📋 Đã gửi Clipboard (${text.length} ký tự) sang máy đích!`);
};

window.pullClipboardFromTarget = async function (overrideNodeId = null) {
  const targetNodeId = overrideNodeId || document.getElementById('ctrl-target-node').value;
  const res = await meshOrLocalFetch(targetNodeId, {
    localPath: '/api/control/exec',
    meshPath: '/api/mesh/control',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    localBody: JSON.stringify({ action: 'clipboard_get' }),
    meshBody: JSON.stringify({ targetNodeId, action: 'clipboard_get' })
  });
  const data = await res.json();
  if (!res.ok) {
    if (handleControlPermissionError(res, data, targetNodeId, '', () => window.pullClipboardFromTarget(overrideNodeId))) return;
    return showToast(`❌ ${data.error}`);
  }
  const ok = await window.tunlinkCopyText(data.text || '');
  if (ok) {
    showToast(`📥 Đã chép Clipboard máy kia về máy này (${(data.text || '').length} ký tự)!`);
  } else {
    prompt('Nội dung Clipboard từ máy kia (Ctrl+C để copy):', data.text || '');
  }
};

window.killRemoteProcess = async function (pid, name) {
  const targetNodeId = document.getElementById('ctrl-target-node').value;
  if (!confirm(`Dừng tiến trình "${name}" (PID ${pid})?`)) return;
  const res = await meshOrLocalFetch(targetNodeId, {
    localPath: '/api/control/exec',
    meshPath: '/api/mesh/control',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    localBody: JSON.stringify({ action: 'kill_process', pid }),
    meshBody: JSON.stringify({ targetNodeId, action: 'kill_process', pid })
  });
  const data = await res.json();
  if (!res.ok) {
    if (handleControlPermissionError(res, data, targetNodeId, '', () => window.killRemoteProcess(pid, name))) return;
    return showToast(`❌ ${data.error}`);
  }
  showToast(`✅ Đã dừng ${name} (PID ${pid}).`);
  document.getElementById('btn-load-procs').click();
};

// Remote Desktop Viewer State
const remoteState = {
  open: false,
  nodeId: null,
  nodeName: '',
  timer: null,
  fetching: false,
  lastBlobUrl: null,
  width: 1920,
  height: 1080
};

window.openRemoteDesktop = function (nodeId, nodeName) {
  remoteState.open = true;
  remoteState.nodeId = nodeId;
  remoteState.nodeName = nodeName;
  document.getElementById('remote-title').textContent = `🖥️ Remote Desktop — ${nodeName}`;
  document.getElementById('remote-meta').textContent = 'Đang kết nối...';
  document.getElementById('remote-img')?.classList.add('hidden');
  document.getElementById('remote-overlay-msg').classList.add('hidden');
  document.getElementById('remote-modal').classList.remove('hidden');
  document.getElementById('remote-stage').focus();
  scheduleRemoteFrame(true);
};

function closeRemoteDesktop() {
  remoteState.open = false;
  clearTimeout(remoteState.timer);
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
  document.getElementById('remote-modal').classList.add('hidden');
}

async function scheduleRemoteFrame(immediate = false) {
  if (!remoteState.open) return;
  clearTimeout(remoteState.timer);
  const delay = immediate ? 0 : Number(document.getElementById('remote-fps').value) || 200;
  remoteState.timer = setTimeout(async () => {
    if (!remoteState.open || remoteState.fetching) return;
    remoteState.fetching = true;
    const t0 = performance.now();
    try {
      const [q, mw] = (document.getElementById('remote-quality').value || '65|1280').split('|');
      const res = await meshOrLocalFetch(remoteState.nodeId, {
        localPath: `/api/remote/screen?quality=${q}&maxWidth=${mw}`,
        meshPath: `/api/mesh/remote/screen?nodeId=${encodeURIComponent(remoteState.nodeId)}&quality=${q}&maxWidth=${mw}`
      });
      if (!res.ok) {
        let err = {};
        try { err = await res.json(); } catch {}
        if (res.status === 403 && err?.code === 'CONTROL_PERMISSION_REQUIRED') {
          const lockedNodeId = remoteState.nodeId;
          const lockedNodeName = remoteState.nodeName;
          closeRemoteDesktop();
          handleControlPermissionError(res, err, lockedNodeId, lockedNodeName, () => window.openRemoteDesktop(lockedNodeId, lockedNodeName));
          return;
        }
        const ov = document.getElementById('remote-overlay-msg');
        const ovTxt = document.getElementById('remote-overlay-text');
        const ovActs = document.getElementById('remote-overlay-actions');
        const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === remoteState.nodeId);
        if (ovTxt) {
          ovTxt.textContent = `⚠️ ${err.error || 'Không thể lấy hình ảnh màn hình'}`;
        } else if (ov) {
          ov.textContent = `⚠️ ${err.error || 'Không thể lấy hình ảnh màn hình'}`;
        }
        if (ovActs) {
          ovActs.classList.toggle('hidden', targetNode?.platform === 'android');
        }
        document.getElementById('remote-img')?.classList.add('hidden');
        ov?.classList.remove('hidden');
        document.getElementById('remote-meta').textContent = 'Lỗi kết nối';
      } else {
        const resCt = String(res.headers.get('content-type') || '').toLowerCase();
        const blob = await res.blob();
        if (!resCt.startsWith('image/') || blob.size < 32) {
          const ov = document.getElementById('remote-overlay-msg');
          const ovTxt = document.getElementById('remote-overlay-text');
          const ovActs = document.getElementById('remote-overlay-actions');
          const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === remoteState.nodeId);
          if (ovTxt) ovTxt.textContent = '⚠️ Máy đích chưa trả về khung hình ảnh hợp lệ. Thử dùng RDP / RustDesk / CrossDesk bên dưới.';
          if (ovActs) ovActs.classList.toggle('hidden', targetNode?.platform === 'android');
          document.getElementById('remote-img')?.classList.add('hidden');
          ov?.classList.remove('hidden');
          document.getElementById('remote-meta').textContent = 'Không có tín hiệu hình ảnh';
          return;
        }
        document.getElementById('remote-overlay-msg')?.classList.add('hidden');
        document.getElementById('remote-overlay-actions')?.classList.add('hidden');
        remoteState.width = Number(res.headers.get('x-screen-width')) || 1920;
        remoteState.height = Number(res.headers.get('x-screen-height')) || 1080;
        const url = URL.createObjectURL(blob);
        const img = document.getElementById('remote-img');
        img.classList.remove('hidden');
        img.src = url;
        if (remoteState.lastBlobUrl) URL.revokeObjectURL(remoteState.lastBlobUrl);
        remoteState.lastBlobUrl = url;
        const ms = Math.round(performance.now() - t0);
        document.getElementById('remote-meta').textContent = `${remoteState.width}×${remoteState.height} • ${ms}ms • ${(blob.size / 1024).toFixed(0)} KB`;
      }
    } catch (err) {
      document.getElementById('remote-meta').textContent = `Mất kết nối: ${err.message}`;
    } finally {
      remoteState.fetching = false;
      if (remoteState.open) scheduleRemoteFrame(false);
    }
  }, delay);
}

async function postRemoteInput(payload) {
  if (!remoteState.open || !remoteState.nodeId) return;
  try {
    const res = await meshOrLocalFetch(remoteState.nodeId, {
      localPath: '/api/remote/input',
      meshPath: '/api/mesh/remote/input',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      localBody: JSON.stringify({ ...payload }),
      meshBody: JSON.stringify({ targetNodeId: remoteState.nodeId, ...payload })
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data.error) showToast(`⚠️ ${data.error}`);
    }
  } catch {}
}

window.sendRemoteHotkey = function (key) {
  postRemoteInput({ cmd: 'key', key });
};

function getNormalizedCoords(evt) {
  const img = document.getElementById('remote-img');
  const rect = img.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const nx = Math.max(0, Math.min(1, (evt.clientX - rect.left) / rect.width));
  const ny = Math.max(0, Math.min(1, (evt.clientY - rect.top) / rect.height));
  return { nx, ny };
}

const remoteImg = document.getElementById('remote-img');
let dragState = { down: false, button: 'left', startX: 0, startY: 0, moved: false, lastMoveAt: 0 };

remoteImg.addEventListener('mousedown', (e) => {
  if (e.button === 2) return; // handled by contextmenu
  const c = getNormalizedCoords(e);
  if (!c) return;
  dragState = {
    down: true,
    button: e.button === 1 ? 'middle' : 'left',
    startX: e.clientX,
    startY: e.clientY,
    moved: false,
    lastMoveAt: 0
  };
  document.getElementById('remote-stage').focus();
});

remoteImg.addEventListener('mousemove', (e) => {
  if (!dragState.down) return;
  const dist = Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY);
  const now = performance.now();
  const c = getNormalizedCoords(e);
  if (!c) return;
  if (!dragState.moved && dist > 6) {
    dragState.moved = true;
    const sc = getNormalizedCoords({ clientX: dragState.startX, clientY: dragState.startY });
    if (sc) postRemoteInput({ cmd: 'mousedown', button: dragState.button, ...sc });
  }
  if (dragState.moved && now - dragState.lastMoveAt > 45) {
    dragState.lastMoveAt = now;
    postRemoteInput({ cmd: 'move', ...c });
  }
});

window.addEventListener('mouseup', (e) => {
  if (!dragState.down) return;
  const wasMoved = dragState.moved;
  const btn = dragState.button;
  dragState.down = false;
  dragState.moved = false;
  const c = getNormalizedCoords(e);
  if (!c) return;
  if (wasMoved) {
    postRemoteInput({ cmd: 'mouseup', button: btn, ...c });
  } else {
    postRemoteInput({ cmd: 'click', button: btn, ...c });
  }
});

remoteImg.addEventListener('dblclick', (e) => {
  const c = getNormalizedCoords(e);
  if (c) postRemoteInput({ cmd: 'dblclick', button: 'left', ...c });
});
remoteImg.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const c = getNormalizedCoords(e);
  if (c) postRemoteInput({ cmd: 'click', button: 'right', ...c });
});
remoteImg.addEventListener('wheel', (e) => {
  e.preventDefault();
  postRemoteInput({ cmd: 'wheel', delta: e.deltaY > 0 ? -120 : 120 });
}, { passive: false });

// Full Mobile Touch Support for Web Remote Desktop (Tap, Long-Press Right-Click, Drag/Swipe, 2-Finger Scroll)
let remoteTouchMode = 'click'; // 'click' | 'scroll'
const touchModeBtn = document.getElementById('btn-remote-touch-mode');
if (touchModeBtn) {
  touchModeBtn.addEventListener('click', () => {
    remoteTouchMode = remoteTouchMode === 'click' ? 'scroll' : 'click';
    touchModeBtn.textContent = remoteTouchMode === 'scroll' ? '📜 Chạm: Cuộn' : '👆 Chạm: Click';
    touchModeBtn.classList.toggle('btn-accent', remoteTouchMode === 'scroll');
    touchModeBtn.classList.toggle('btn-primary', remoteTouchMode !== 'scroll');
    showToast(remoteTouchMode === 'scroll'
      ? '📜 Chế độ Cuộn: vuốt 1 ngón để cuộn trang PC'
      : '👆 Chế độ Click: chạm=click, giữ 0.5s=chuột phải, kéo=kéo thả');
  });
}

function showRemoteTapRipple(clientX, clientY, isRight = false) {
  try {
    const dot = document.createElement('div');
    dot.className = `remote-tap-ripple${isRight ? ' is-right' : ''}`;
    dot.style.left = `${clientX}px`;
    dot.style.top = `${clientY}px`;
    document.body.appendChild(dot);
    setTimeout(() => dot.remove(), 450);
  } catch {}
}

let remoteTouchState = {
  active: false,
  twoFinger: false,
  startX: 0,
  startY: 0,
  lastX: 0,
  lastY: 0,
  moved: false,
  longPressFired: false,
  lastSendAt: 0,
  longTimer: null
};

remoteImg.addEventListener('touchstart', (e) => {
  if (!remoteState.open) return;
  e.preventDefault();
  clearTimeout(remoteTouchState.longTimer);
  if (e.touches.length >= 2) {
    remoteTouchState.active = true;
    remoteTouchState.twoFinger = true;
    remoteTouchState.lastY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
    remoteTouchState.lastSendAt = 0;
    return;
  }
  const t = e.touches[0];
  if (!t) return;
  remoteTouchState = {
    active: true,
    twoFinger: false,
    startX: t.clientX,
    startY: t.clientY,
    lastX: t.clientX,
    lastY: t.clientY,
    moved: false,
    longPressFired: false,
    lastSendAt: 0,
    longTimer: null
  };
  if (remoteTouchMode === 'click') {
    remoteTouchState.longTimer = setTimeout(() => {
      if (!remoteTouchState.active || remoteTouchState.moved || remoteTouchState.twoFinger) return;
      remoteTouchState.longPressFired = true;
      const c = getNormalizedCoords({ clientX: remoteTouchState.startX, clientY: remoteTouchState.startY });
      if (c) {
        postRemoteInput({ cmd: 'click', button: 'right', ...c });
        showRemoteTapRipple(remoteTouchState.startX, remoteTouchState.startY, true);
        try { navigator.vibrate?.(25); } catch {}
      }
    }, 520);
  }
}, { passive: false });

remoteImg.addEventListener('touchmove', (e) => {
  if (!remoteTouchState.active || !remoteState.open) return;
  e.preventDefault();
  const now = performance.now();
  if (remoteTouchState.twoFinger || e.touches.length >= 2) {
    remoteTouchState.twoFinger = true;
    clearTimeout(remoteTouchState.longTimer);
    const avgY = e.touches.length >= 2
      ? (e.touches[0].clientY + e.touches[1].clientY) / 2
      : e.touches[0].clientY;
    const dy = avgY - remoteTouchState.lastY;
    if (Math.abs(dy) >= 6 && now - remoteTouchState.lastSendAt > 55) {
      remoteTouchState.lastSendAt = now;
      remoteTouchState.lastY = avgY;
      postRemoteInput({ cmd: 'wheel', delta: Math.round(dy * 3) });
    }
    return;
  }
  const t = e.touches[0];
  if (!t) return;
  if (remoteTouchMode === 'scroll') {
    const dy = t.clientY - remoteTouchState.lastY;
    if (Math.abs(dy) >= 6 && now - remoteTouchState.lastSendAt > 55) {
      remoteTouchState.lastSendAt = now;
      remoteTouchState.lastY = t.clientY;
      remoteTouchState.moved = true;
      postRemoteInput({ cmd: 'wheel', delta: Math.round(dy * 3) });
    }
    return;
  }
  const dist = Math.hypot(t.clientX - remoteTouchState.startX, t.clientY - remoteTouchState.startY);
  const c = getNormalizedCoords(t);
  if (!c) return;
  if (!remoteTouchState.moved && dist >= 10) {
    remoteTouchState.moved = true;
    clearTimeout(remoteTouchState.longTimer);
    const sc = getNormalizedCoords({ clientX: remoteTouchState.startX, clientY: remoteTouchState.startY });
    if (sc) postRemoteInput({ cmd: 'mousedown', button: 'left', ...sc });
  }
  if (remoteTouchState.moved && now - remoteTouchState.lastSendAt > 45) {
    remoteTouchState.lastSendAt = now;
    remoteTouchState.lastX = t.clientX;
    remoteTouchState.lastY = t.clientY;
    postRemoteInput({ cmd: 'move', ...c });
  }
}, { passive: false });

function finishRemoteTouch(e) {
  if (!remoteTouchState.active) return;
  clearTimeout(remoteTouchState.longTimer);
  const wasTwoFinger = remoteTouchState.twoFinger;
  const wasMoved = remoteTouchState.moved;
  const wasLong = remoteTouchState.longPressFired;
  const sx = remoteTouchState.startX;
  const sy = remoteTouchState.startY;
  remoteTouchState.active = false;
  remoteTouchState.twoFinger = false;
  remoteTouchState.moved = false;
  remoteTouchState.longPressFired = false;
  if (wasTwoFinger || wasLong) return;
  const t = e.changedTouches?.[0];
  const cx = t ? t.clientX : sx;
  const cy = t ? t.clientY : sy;
  const c = getNormalizedCoords({ clientX: cx, clientY: cy });
  if (!c) return;
  if (remoteTouchMode === 'scroll') {
    if (!wasMoved) {
      postRemoteInput({ cmd: 'click', button: 'left', ...c });
      showRemoteTapRipple(cx, cy, false);
    }
    return;
  }
  if (wasMoved) {
    postRemoteInput({ cmd: 'mouseup', button: 'left', ...c });
  } else {
    postRemoteInput({ cmd: 'click', button: 'left', ...c });
    showRemoteTapRipple(cx, cy, false);
  }
}

remoteImg.addEventListener('touchend', finishRemoteTouch, { passive: false });
remoteImg.addEventListener('touchcancel', () => {
  clearTimeout(remoteTouchState.longTimer);
  remoteTouchState.active = false;
  remoteTouchState.twoFinger = false;
  remoteTouchState.moved = false;
}, { passive: false });

document.getElementById('remote-stage').addEventListener('keydown', (e) => {
  if (!remoteState.open || !document.getElementById('chk-direct-keys').checked) return;
  if (document.activeElement === document.getElementById('remote-type-input')) return;
  e.preventDefault();
  const mods = [];
  if (e.ctrlKey) mods.push('ctrl');
  if (e.altKey) mods.push('alt');
  if (e.shiftKey && e.key.length > 1) mods.push('shift');
  const special = {
    Enter: 'enter', Backspace: 'backspace', Tab: 'tab', Escape: 'escape',
    Delete: 'delete', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
    Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown'
  };
  if (special[e.key]) {
    postRemoteInput({ cmd: 'key', key: [...mods, special[e.key]].join('+') });
  } else if (mods.length > 0 && e.key.length === 1) {
    postRemoteInput({ cmd: 'key', key: [...mods, e.key.toLowerCase()].join('+') });
  } else if (e.key.length === 1) {
    postRemoteInput({ cmd: 'type', text: e.key });
  }
});

document.getElementById('remote-type-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const inp = document.getElementById('remote-type-input');
  const text = inp.value;
  if (!text) return;
  await postRemoteInput({ cmd: 'type', text });
  inp.value = '';
});

document.getElementById('btn-remote-close').addEventListener('click', closeRemoteDesktop);
document.getElementById('btn-remote-full').addEventListener('click', () => {
  const modal = document.getElementById('remote-modal');
  if (!document.fullscreenElement) modal.requestFullscreen?.().catch(() => {});
  else document.exitFullscreen?.().catch(() => {});
});
// ==========================================
// RDP Auto-Login Modal + RustDesk + Tailscale
// ==========================================
let rdpModalNodeId = null;

function triggerRustDeskUri(uri) {
  if (!uri) return false;
  try {
    const a = document.createElement('a');
    a.href = uri;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  } catch {
    return false;
  }
}

window.openRdpModal = function (nodeId) {
  const node = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  if (!node) return showToast('Không tìm thấy máy này trong mạng.');
  if (isViewingOnSameNode(node.nodeId)) {
    return showToast('Bạn đang ngồi trực tiếp trên máy này rồi — chọn máy khác để mở RDP.');
  }
  if (!node.isSelf && node.online && node.canControl === false) {
    openPairKeypadModal('control-unlock', {
      targetNodeId: node.nodeId,
      targetNodeName: node.nodeName,
      onUnlocked: () => window.openRdpModal(node.nodeId)
    });
    return;
  }
  rdpModalNodeId = nodeId;
  const host = node.routeType === 'tailscale' && node.tailscaleIp ? node.tailscaleIp : (node.lanIp || node.tailscaleIp || '');
  const port = node.rdp?.port || (node.platform === 'darwin' ? 5900 : 3389);
  const user = node.rdp?.username || node.osUser || '';

  document.getElementById('rdp-modal-title').textContent = `⚡ Remote Desktop 60 FPS → ${node.nodeName} (${platformBadge(node.platform)})`;
  document.getElementById('rdp-host').value = host;
  document.getElementById('rdp-port').value = String(port);
  document.getElementById('rdp-user').value = user;
  document.getElementById('rdp-pass').value = '';
  document.getElementById('rdp-apply-target').checked = node.platform === 'linux';
  document.getElementById('rdp-cred-hint').textContent = node.rdp?.hasPassword
    ? '✅ Máy đích đã có sẵn tài khoản RDP — bấm Kết nối (hoặc Tải .rdp nếu đang xem từ máy/điện thoại khác).'
    : node.platform === 'linux'
    ? '💡 Nhập tài khoản & mật khẩu bất kỳ + giữ dấu tích "Cấp lên máy đích" để tự cấp tài khoản Ubuntu RDP!'
    : '💡 Nhập tài khoản & mật khẩu máy đích để tự động đăng nhập (hoặc bấm Tải .rdp để tự mở trên máy này).';
  document.getElementById('rdp-modal').classList.remove('hidden');
};

document.getElementById('btn-rdp-close').addEventListener('click', () => {
  document.getElementById('rdp-modal').classList.add('hidden');
});

document.getElementById('btn-rdp-download-file')?.addEventListener('click', () => {
  if (!rdpModalNodeId) return;
  const host = document.getElementById('rdp-host')?.value.trim() || '';
  const port = document.getElementById('rdp-port')?.value.trim() || '3389';
  const username = document.getElementById('rdp-user')?.value.trim() || '';
  const dlUrl = `/api/mesh/remote/rdp-file?nodeId=${encodeURIComponent(rdpModalNodeId)}&host=${encodeURIComponent(host)}&port=${encodeURIComponent(port)}&username=${encodeURIComponent(username)}`;
  const a = document.createElement('a');
  a.href = dlUrl;
  a.download = `tunlink-remote-${rdpModalNodeId}.rdp`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('⬇️ Đã tải file .rdp — mở file để kết nối Remote Desktop 60 FPS!');
});

document.getElementById('rdp-connect-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!rdpModalNodeId) return;
  const btn = document.getElementById('btn-rdp-launch');
  btn.disabled = true;
  try {
    const res = await fetch('/api/mesh/remote/rdp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetNodeId: rdpModalNodeId,
        host: document.getElementById('rdp-host').value.trim(),
        port: Number(document.getElementById('rdp-port').value) || 3389,
        username: document.getElementById('rdp-user').value.trim(),
        password: document.getElementById('rdp-pass').value,
        applyOnTarget: document.getElementById('rdp-apply-target').checked,
        saveForPeer: document.getElementById('rdp-save-peer').checked
      })
    });
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 403 && data?.code === 'CONTROL_PERMISSION_REQUIRED') {
        const savedNodeId = rdpModalNodeId;
        document.getElementById('rdp-modal').classList.add('hidden');
        handleControlPermissionError(res, data, savedNodeId, '', () => window.openRdpModal(savedNodeId));
        return;
      }
      return showToast(`❌ ${data.error}`);
    }
    if (data.clientSideOnly && data.rdpFileUrl) {
      const targetHost = document.getElementById('rdp-host')?.value.trim() || '';
      const targetPort = Number(document.getElementById('rdp-port')?.value) || 3389;
      if (window.__TUNLINK_DESKTOP__?.launchRdp && targetHost) {
        window.__TUNLINK_DESKTOP__.launchRdp(targetHost, targetPort);
        document.getElementById('rdp-modal').classList.add('hidden');
        const extra = data.provisionedMsg ? ` • ${data.provisionedMsg}` : '';
        showToast(`⚡ Đã mở Remote Desktop (mstsc) tới ${data.nodeName} (${data.target})${extra}`);
        fetchMesh();
        return;
      }
      const a = document.createElement('a');
      a.href = data.rdpFileUrl;
      a.download = `tunlink-${data.nodeName || 'remote'}.rdp`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      document.getElementById('rdp-modal').classList.add('hidden');
      const extra = data.provisionedMsg ? ` • ${data.provisionedMsg}` : '';
      showToast(`⬇️ Đã tải file .rdp tới ${data.nodeName} (${data.target})${extra} — bấm mở file để kết nối!`);
      fetchMesh();
      return;
    }
    document.getElementById('rdp-modal').classList.add('hidden');
    const extra = data.provisionedMsg ? ` • ${data.provisionedMsg}` : '';
    showToast(`⚡ Đã mở ${data.client} tới ${data.nodeName} (${data.target})${data.autoLogin ? ' [Tự đăng nhập]' : ''}${extra}`);
    fetchMesh();
  } finally {
    btn.disabled = false;
  }
});

window.launchRustDeskPeer = async function (nodeId, nodeName) {
  const node = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  if (isViewingOnSameNode(nodeId)) {
    return showToast('Bạn đang ngồi trực tiếp trên máy này rồi — hãy chọn máy khác để remote bằng RustDesk.');
  }
  let targetId = node?.rustdesk?.id || node?.rustdeskId || '';
  const viewerOnHost = isViewingOnSameNode(meshData?.selfNodeId);
  const res = await fetch('/api/mesh/remote/rustdesk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId: nodeId, targetId, allowUriFallback: true, clientSideOnly: !viewerOnHost })
  });
  const data = await res.json();
  if (!res.ok) {
    if (handleControlPermissionError(res, data, nodeId, nodeName || node?.nodeName || '', () => window.launchRustDeskPeer(nodeId, nodeName))) return;
    return showToast(`❌ ${data.error}`);
  }
  if (data.password) {
    window.tunlinkCopyText(data.password);
  } else if (data.targetId) {
    window.tunlinkCopyText(data.targetId);
  }
  if (data.clientSideOnly) {
    if (data.uri) triggerRustDeskUri(data.uri);
    const clipInfo = data.password ? ' (đã copy sẵn mật khẩu)' : (data.targetId ? ' (đã copy ID)' : '');
    showToast(`🦀 Đang mở RustDesk tới ${nodeName || data.nodeName} (${data.target})${clipInfo}!`);
    return;
  }
  showToast(`🦀 Đã mở RustDesk kết nối tới ${nodeName || data.nodeName} (${data.target})!`);
};

document.getElementById('btn-remote-rdp').addEventListener('click', () => {
  if (!remoteState.nodeId) return;
  closeRemoteDesktop();
  openRdpModal(remoteState.nodeId);
});

document.getElementById('btn-remote-rustdesk')?.addEventListener('click', () => {
  if (!remoteState.nodeId) return;
  const nid = remoteState.nodeId;
  const nname = remoteState.nodeName;
  closeRemoteDesktop();
  launchRustDeskPeer(nid, nname);
});

document.getElementById('btn-remote-crossdesk')?.addEventListener('click', () => {
  if (!remoteState.nodeId) return;
  const nid = remoteState.nodeId;
  const nname = remoteState.nodeName;
  closeRemoteDesktop();
  openCrossDeskModal(nid, nname);
});

document.getElementById('btn-overlay-rdp')?.addEventListener('click', () => {
  if (!remoteState.nodeId) return;
  const nid = remoteState.nodeId;
  closeRemoteDesktop();
  openRdpModal(nid);
});

document.getElementById('btn-overlay-rdp-file')?.addEventListener('click', () => {
  if (!remoteState.nodeId) return;
  window.open(`/api/mesh/remote/rdp-file?nodeId=${encodeURIComponent(remoteState.nodeId)}`, '_blank', 'noopener');
});

document.getElementById('btn-overlay-rustdesk')?.addEventListener('click', () => {
  if (!remoteState.nodeId) return;
  const nid = remoteState.nodeId;
  const nname = remoteState.nodeName;
  closeRemoteDesktop();
  launchRustDeskPeer(nid, nname);
});

document.getElementById('btn-overlay-crossdesk')?.addEventListener('click', () => {
  if (!remoteState.nodeId) return;
  const nid = remoteState.nodeId;
  const nname = remoteState.nodeName;
  closeRemoteDesktop();
  openCrossDeskModal(nid, nname);
});

document.getElementById('btn-open-rdp').addEventListener('click', () => {
  const nodeId = document.getElementById('ctrl-target-node').value;
  openRdpModal(nodeId);
});

document.getElementById('btn-open-rustdesk').addEventListener('click', () => {
  const nodeId = document.getElementById('ctrl-target-node').value;
  const node = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  if (!node) return showToast('Hãy chọn một máy hợp lệ.');
  launchRustDeskPeer(node.nodeId, node.nodeName);
});

let crossdeskModalState = {
  nodeId: null,
  nodeName: '',
  directPort: 52888,
  webUrl: 'https://web.crossdesk.cn/'
};

window.openCrossDeskModal = async function (nodeId, nodeName) {
  const node = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  if (!node) return showToast('Không tìm thấy máy này để kết nối CrossDesk.');
  if (isViewingOnSameNode(node.nodeId)) return showToast('Bạn đang ngồi trực tiếp trên máy này rồi — chọn máy khác để remote bằng CrossDesk.');
  if (!node.isSelf && node.online && node.canControl === false) {
    openPairKeypadModal('control-unlock', {
      targetNodeId: node.nodeId,
      targetNodeName: node.nodeName,
      onUnlocked: () => window.openCrossDeskModal(node.nodeId, node.nodeName)
    });
    return;
  }

  crossdeskModalState.nodeId = node.nodeId;
  crossdeskModalState.nodeName = nodeName || node.nodeName || node.nodeId;

  const titleEl = document.getElementById('cd-modal-title');
  const idInp = document.getElementById('cd-target-id');
  const passInp = document.getElementById('cd-target-pass');
  const addrInp = document.getElementById('cd-direct-addr');
  const hintEl = document.getElementById('cd-modal-hint');
  const modalInstallBtn = document.getElementById('btn-cd-modal-install');
  const modal = document.getElementById('crossdesk-modal');

  if (titleEl) titleEl.textContent = `💠 CrossDesk Remote → ${crossdeskModalState.nodeName} (${platformBadge(node.platform)})`;
  if (passInp) passInp.type = 'password';
  if (idInp) idInp.value = node?.crossdesk?.id || node?.crossdeskId || '';
  if (passInp) passInp.value = '';
  const fallbackPort = node?.crossdesk?.directPort || node?.crossdeskDirectPort || 52888;
  const fallbackIp = node.routeType === 'tailscale' && node.tailscaleIp ? node.tailscaleIp : (node.lanIp || node.tailscaleIp || '');
  if (addrInp) addrInp.value = fallbackIp ? `${fallbackIp}:${fallbackPort}` : '';
  if (hintEl) hintEl.textContent = '⏳ Đang đồng bộ thông tin CrossDesk từ máy đích...';
  if (modal) modal.classList.remove('hidden');

  try {
    const res = await fetch('/api/mesh/remote/crossdesk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: node.nodeId, mode: 'info' })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleControlPermissionError(res, data, node.nodeId, crossdeskModalState.nodeName, () => window.openCrossDeskModal(node.nodeId, nodeName))) {
        modal?.classList.add('hidden');
        return;
      }
      if (hintEl) hintEl.textContent = `⚠️ ${data.error || 'Không lấy được thông tin CrossDesk từ máy đích.'}`;
      return;
    }
    crossdeskModalState.directPort = Number(data.directPort) || 52888;
    crossdeskModalState.webUrl = data.webUrl || 'https://web.crossdesk.cn/';
    if (idInp && data.targetId) idInp.value = data.targetId;
    if (passInp && data.password) passInp.value = data.password;
    if (addrInp && data.directAddress) addrInp.value = data.directAddress;
    if (modalInstallBtn) {
      if (data.localInstalled) modalInstallBtn.classList.add('hidden');
      else modalInstallBtn.classList.remove('hidden');
    }
    if (hintEl) {
      hintEl.textContent = data.targetId
        ? `✅ Đã sẵn sàng! Bấm "💠 Mở App CrossDesk" hoặc "🌐 Mở CrossDesk Web" (TunLink tự copy sẵn ID vào Clipboard).`
        : '💡 Máy đích chưa khai báo CrossDesk ID 9 số — bạn có thể nhập ID thủ công hoặc dùng Direct IP bên trên.';
    }
  } catch (err) {
    if (hintEl) hintEl.textContent = `⚠️ ${err.message}`;
  }
};

document.getElementById('btn-open-crossdesk')?.addEventListener('click', () => {
  const nodeId = document.getElementById('ctrl-target-node').value;
  const node = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  if (!node) return showToast('Hãy chọn một máy hợp lệ.');
  openCrossDeskModal(node.nodeId, node.nodeName);
});

document.getElementById('btn-cd-modal-close')?.addEventListener('click', () => {
  document.getElementById('crossdesk-modal')?.classList.add('hidden');
});

document.getElementById('btn-cd-toggle-pass')?.addEventListener('click', () => {
  const inp = document.getElementById('cd-target-pass');
  if (!inp) return;
  inp.type = inp.type === 'password' ? 'text' : 'password';
});

document.getElementById('btn-cd-copy-id')?.addEventListener('click', () => {
  const val = document.getElementById('cd-target-id')?.value.trim();
  if (!val) return showToast('Chưa có CrossDesk ID để copy.');
  copyText(val, `Đã copy CrossDesk ID: ${val}`);
});

document.getElementById('btn-cd-copy-pass')?.addEventListener('click', () => {
  const val = document.getElementById('cd-target-pass')?.value;
  if (!val) return showToast('Chưa có mật khẩu CrossDesk để copy.');
  copyText(val, 'Đã copy mật khẩu CrossDesk!');
});

document.getElementById('btn-cd-copy-ip')?.addEventListener('click', () => {
  const val = document.getElementById('cd-direct-addr')?.value.trim();
  if (!val) return showToast('Chưa có địa chỉ Direct IP.');
  copyText(val, `Đã copy Direct IP: ${val}`);
});

async function submitCrossDeskConnect(mode) {
  if (!crossdeskModalState.nodeId) return;
  const targetId = document.getElementById('cd-target-id')?.value.trim() || '';
  const password = document.getElementById('cd-target-pass')?.value || '';
  const addrRaw = document.getElementById('cd-direct-addr')?.value.trim() || '';
  const portMatch = addrRaw.match(/:(\d{1,5})$/);
  const directPort = portMatch ? Number(portMatch[1]) : (crossdeskModalState.directPort || 52888);
  const saveForPeer = document.getElementById('cd-save-peer')?.checked !== false;

  const res = await fetch('/api/mesh/remote/crossdesk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      targetNodeId: crossdeskModalState.nodeId,
      targetId,
      password,
      directPort,
      saveForPeer,
      mode
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (handleControlPermissionError(res, data, crossdeskModalState.nodeId, crossdeskModalState.nodeName, () => submitCrossDeskConnect(mode))) return;
    return showToast(`❌ ${data.error || 'Không thể kết nối CrossDesk.'}`);
  }

  const clipTarget = data.targetId || data.directAddress || '';
  if (clipTarget) {
    window.tunlinkCopyText(clipTarget);
  }

  if (mode === 'web') {
    window.open(data.webUrl || crossdeskModalState.webUrl || 'https://web.crossdesk.cn/', '_blank', 'noopener');
    showToast(`🌐 Đã mở CrossDesk Web${clipTarget ? ` (đã copy ${clipTarget})` : ''}!`);
  } else {
    showToast(`💠 Đã mở App CrossDesk tới ${data.nodeName}${clipTarget ? ` (đã copy ${clipTarget})` : ''}!`);
  }
  fetchMesh();
}

document.getElementById('cd-connect-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  await submitCrossDeskConnect('desktop');
});

document.getElementById('btn-cd-launch-web')?.addEventListener('click', async () => {
  await submitCrossDeskConnect('web');
});

document.getElementById('btn-cd-modal-install')?.addEventListener('click', async () => {
  document.getElementById('btn-cd-install')?.click();
});

document.getElementById('local-rdp-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = document.getElementById('local-rdp-user').value.trim();
  const password = document.getElementById('local-rdp-pass').value;
  const res = await slotApiFetch('/api/integrations/rdp-creds', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  document.getElementById('local-rdp-pass').value = '';
  showToast(`✅ ${data.message}`);
  focusedSlotSettings = null;
  fetchMesh();
});

document.getElementById('rustdesk-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('input-rd-id').value.trim();
  const password = document.getElementById('input-rd-pass').value;
  const res = await slotApiFetch('/api/integrations/rustdesk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, password, applyToRustDesk: true })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  document.getElementById('input-rd-pass').value = '';
  showToast(`🦀 ${data.message || `Đã lưu cấu hình RustDesk (ID: ${data.rustdesk?.id || 'tự động'})!`}`);
  focusedSlotSettings = null;
  fetchMesh();
});

document.getElementById('btn-rd-rescan')?.addEventListener('click', async () => {
  const res = await slotApiFetch('/api/integrations/rustdesk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'detect' })
  });
  const data = await res.json();
  if (res.ok && data.rustdesk?.id) {
    const inp = document.getElementById('input-rd-id');
    if (inp) inp.value = data.rustdesk.id;
  }
  showToast(data.ok ? `🦀 ${data.message}` : `❌ ${data.error}`);
  focusedSlotSettings = null;
  fetchMesh();
});

document.getElementById('btn-rd-autopass')?.addEventListener('click', async () => {
  if (!confirm('Tự tạo 1 mật khẩu cố định an toàn, cấp thẳng vào RustDesk trên máy này (có thể hiện hộp thoại UAC bấm Yes) và lưu vào TunLink để các máy khác tự đăng nhập 1 chạm?')) return;
  showToast('⏳ Đang tạo và cấp mật khẩu cố định cho RustDesk...');
  const res = await slotApiFetch('/api/integrations/rustdesk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'auto-password' })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`🔐 ${data.message}`);
  focusedSlotSettings = null;
  fetchMesh();
});

document.getElementById('btn-rd-install').addEventListener('click', async () => {
  const btn = document.getElementById('btn-rd-install');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang tải & cài...'; }
  showToast('⬇️ Đang tự tải bộ cài RustDesk chính chủ từ GitHub Releases...');
  try {
    const postInstall = async (sudoPassword = '') => {
      const res = await slotApiFetch('/api/integrations/rustdesk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'install', sudoPassword })
      });
      const data = await res.json().catch(() => ({}));
      return { res, data };
    };
    let { res, data } = await postInstall('');
    if (data?.needsSudoPassword) {
      const pw = prompt('Máy Ubuntu/Linux cần mật khẩu sudo để cài RustDesk:');
      if (!pw) {
        showToast('Đã hủy cài đặt RustDesk.');
        return;
      }
      ({ res, data } = await postInstall(pw));
    }
    if (!res.ok || data.ok === false) {
      showToast(`❌ ${data.error || 'Cài đặt RustDesk thất bại.'}`);
    } else {
      showToast(`🦀 ${data.message}`);
    }
    focusedSlotSettings = null;
    fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '⬇️ Tự tải & Cài'; }
  }
});

document.getElementById('crossdesk-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('input-cd-id').value.trim();
  const password = document.getElementById('input-cd-pass').value;
  const directPort = Number(document.getElementById('input-cd-port')?.value) || 52888;
  const res = await slotApiFetch('/api/integrations/crossdesk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, password, directPort })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  document.getElementById('input-cd-pass').value = '';
  showToast(`💠 ${data.message || `Đã lưu cấu hình CrossDesk (ID: ${data.crossdesk?.id || 'đã lưu'})!`}`);
  focusedSlotSettings = null;
  fetchMesh();
});

document.getElementById('btn-cd-rescan')?.addEventListener('click', async () => {
  const res = await slotApiFetch('/api/integrations/crossdesk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'detect' })
  });
  const data = await res.json();
  if (res.ok && data.crossdesk?.id) {
    const inp = document.getElementById('input-cd-id');
    if (inp) inp.value = data.crossdesk.id;
  }
  showToast(data.ok ? `💠 ${data.message}` : `❌ ${data.error}`);
  focusedSlotSettings = null;
  fetchMesh();
});

document.getElementById('btn-cd-launch')?.addEventListener('click', async () => {
  const res = await slotApiFetch('/api/integrations/crossdesk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'launch-local' })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return showToast(`❌ ${data.error || 'Chưa cài CrossDesk trên máy này.'}`);
  showToast(`💠 ${data.message || 'Đã mở CrossDesk!'}`);
});

document.getElementById('btn-cd-install')?.addEventListener('click', async () => {
  const btn = document.getElementById('btn-cd-install');
  const modalBtn = document.getElementById('btn-cd-modal-install');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang tải & cài...'; }
  if (modalBtn) { modalBtn.disabled = true; modalBtn.textContent = '⏳ Đang tải & cài...'; }
  showToast('⬇️ Đang tự tải bộ cài CrossDesk chính chủ từ github.com/kunkundi/crossdesk...');
  try {
    const postInstall = async (sudoPassword = '') => {
      const res = await slotApiFetch('/api/integrations/crossdesk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'install', sudoPassword })
      });
      const data = await res.json().catch(() => ({}));
      return { res, data };
    };
    let { res, data } = await postInstall('');
    if (data?.needsSudoPassword) {
      const pw = prompt('Máy Ubuntu/Linux cần mật khẩu sudo để cài CrossDesk:');
      if (!pw) {
        showToast('Đã hủy cài đặt CrossDesk.');
        return;
      }
      ({ res, data } = await postInstall(pw));
    }
    if (!res.ok || data.ok === false) {
      showToast(`❌ ${data.error || 'Cài đặt CrossDesk thất bại.'}`);
    } else {
      showToast(`💠 ${data.message}`);
      if (modalBtn && data.crossdesk?.installed) modalBtn.classList.add('hidden');
    }
    focusedSlotSettings = null;
    fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '⬇️ Tự tải & Cài'; }
    if (modalBtn) { modalBtn.disabled = false; modalBtn.textContent = '⬇️ Tự tải & Cài CrossDesk'; }
  }
});

async function runTailscaleAction(action) {
  const res = await slotApiFetch('/api/integrations/tailscale', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action })
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) return showToast(`⚠️ ${data.error || 'Lỗi Tailscale'}`);
  if (action === 'scan') {
    showToast(`🛡️ Đã quét ${data.scanned} máy Tailscale — tìm thấy ${data.found?.length || 0} máy TunLink!`);
    lastDiscoveredFingerprint = '';
  } else if (data.authUrl) {
    window.open(data.authUrl, '_blank');
    showToast(`🛡️ Mở link đăng nhập Tailscale: ${data.authUrl}`);
  } else {
    showToast(`🛡️ ${data.message || 'Hoàn tất!'}`);
  }
  focusedSlotSettings = null;
  fetchMesh();
}

document.getElementById('btn-ts-up').addEventListener('click', () => runTailscaleAction('up'));
document.getElementById('btn-ts-down').addEventListener('click', () => runTailscaleAction('down'));
document.getElementById('btn-ts-scan').addEventListener('click', () => runTailscaleAction('scan'));
document.getElementById('btn-ts-install').addEventListener('click', () => runTailscaleAction('install'));

document.getElementById('btn-remote-clip-send').addEventListener('click', () => pushClipboardToTarget(remoteState.nodeId));
document.getElementById('btn-remote-clip-get').addEventListener('click', () => pullClipboardFromTarget(remoteState.nodeId));
document.getElementById('btn-remote-snap').addEventListener('click', () => {
  if (!remoteState.lastBlobUrl) return;
  const a = document.createElement('a');
  a.href = remoteState.lastBlobUrl;
  a.download = `tunlink-${remoteState.nodeName || 'screen'}-${Date.now()}.jpg`;
  a.click();
});

document.getElementById('btn-open-remote').addEventListener('click', () => {
  const nodeId = document.getElementById('ctrl-target-node').value;
  const node = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  if (!node || !node.online) return showToast('Vui lòng chọn một máy đang Online.');
  openRemoteDesktop(node.nodeId, node.nodeName);
});

document.getElementById('btn-refresh-telemetry').addEventListener('click', loadTelemetry);
document.getElementById('ctrl-target-node').addEventListener('change', loadTelemetry);

document.getElementById('btn-ctrl-open-url').addEventListener('click', async () => {
  const targetNodeId = document.getElementById('ctrl-target-node').value;
  const val = document.getElementById('ctrl-open-url').value.trim();
  if (!val) return showToast('Vui lòng nhập URL cần mở (https://...)');
  const res = await meshOrLocalFetch(targetNodeId, {
    localPath: '/api/control/exec',
    meshPath: '/api/mesh/control',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    localBody: JSON.stringify({ action: 'open_url', value: val }),
    meshBody: JSON.stringify({ targetNodeId, action: 'open_url', value: val })
  });
  const data = await res.json();
  if (!res.ok) {
    if (handleControlPermissionError(res, data, targetNodeId, '', () => document.getElementById('btn-ctrl-open-url')?.click())) return;
    return showToast(`❌ ${data.error}`);
  }
  document.getElementById('ctrl-open-url').value = '';
  showToast(`🌐 Đã mở ${val} trên máy đích!`);
});

document.getElementById('btn-load-procs').addEventListener('click', async () => {
  const nodeId = document.getElementById('ctrl-target-node').value;
  const list = document.getElementById('procs-list');
  list.innerHTML = '<p class="muted">Đang tải danh sách tiến trình...</p>';
  const res = await meshOrLocalFetch(nodeId, {
    localPath: '/api/control/processes',
    meshPath: `/api/mesh/processes?nodeId=${encodeURIComponent(nodeId)}`
  });
  const data = await res.json();
  if (!res.ok) {
    handleControlPermissionError(res, data, nodeId, '', () => document.getElementById('btn-load-procs')?.click());
    list.innerHTML = `<p class="muted">⚠️ ${escapeHtml(data.error)}</p>`;
    return;
  }
  const procs = data.processes || [];
  list.innerHTML = procs
    .map(
      (p) => `
      <div class="file-item">
        <div>
          <strong>${escapeHtml(p.name)}</strong> <span class="muted">(PID ${p.pid})</span>
          <div class="proj-path">RAM: ${p.memMb} MB${p.title ? ` • ${escapeHtml(p.title.slice(0, 60))}` : ''}</div>
        </div>
        <button type="button" class="btn btn-danger-xs" onclick="killRemoteProcess(${p.pid}, '${escapeJsAttr(p.name)}')">Dừng</button>
      </div>`
    )
    .join('');
});

document.getElementById('wol-manual-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const macAddress = document.getElementById('wol-mac-input').value.trim();
  const relayNodeId = document.getElementById('wol-relay-node').value;
  const res = await fetch('/api/mesh/wol', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ macAddress, relayNodeId })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`⚡ Đã gửi gói Magic Packet tới ${data.mac}${data.relayedBy ? ` qua ${data.relayedBy}` : ''}!`);
});

// ==========================================
// AI Swarm Hub, Per-Machine Model Switcher & Mobile Chat PIN
// ==========================================
let lastAiFleetFp = '';
const switchingModelNodes = new Map();
const openAiTuningPanels = new Set();

function renderMobileChatAndSwarm() {
  const mc = meshData?.mobileChat;
  if (mc) {
    const pinEl = document.getElementById('mobile-pin-display');
    if (pinEl) pinEl.textContent = mc.pin || '------';
    const urlsBox = document.getElementById('mobile-urls-box');
    if (urlsBox) {
      const links = [
        { label: '🏠 Cùng Wi-Fi LAN', url: mc.lanUrl },
        mc.tailscaleUrl ? { label: '🛡️ Qua Tailscale', url: mc.tailscaleUrl } : null,
        mc.remoteUrl ? { label: '🌐 Ngoài Internet (Domain/Tunnel)', url: mc.remoteUrl } : null
      ].filter(Boolean);
      urlsBox.innerHTML = links
        .map(
          (l) => `
          <div class="file-item">
            <div>
              <strong>${escapeHtml(l.label)}</strong>
              <div class="proj-path"><code>${escapeHtml(l.url)}</code></div>
            </div>
            <div class="btn-group">
              <button type="button" class="btn btn-xs btn-secondary" onclick="copyText('${escapeJsAttr(l.url)}', 'Đã copy link Mobile Chat!')">Copy</button>
              <a class="btn btn-xs btn-ghost" href="${escapeHtml(l.url)}" target="_blank">Mở</a>
            </div>
          </div>`
        )
        .join('');
    }
  }

  const autoSwitchChk = document.getElementById('chk-ai-auto-model-switch');
  if (autoSwitchChk && document.activeElement !== autoSwitchChk && meshData?.contextConfig) {
    autoSwitchChk.checked = meshData.contextConfig.autoModelSwitch !== false;
  }

  const sw = meshData?.swarm;
  if (!sw) return;
  const roster = sw.roster || [];
  const meshNodesById = new Map((meshData?.nodes || []).map((n) => [n.nodeId, n]));
  const fleetFp = JSON.stringify({
    roster,
    leadAi: sw.leadAi,
    switching: Array.from(switchingModelNodes.entries()),
    nodesMeta: (meshData?.nodes || []).map((n) => [
      n.nodeId,
      n.online,
      n.preferredLocalEngine,
      n.localAiConfig,
      n.strata?.available,
      n.strata?.starting,
      n.strata?.installed,
      n.strata?.activeModel,
      n.strataIdleAutoStopMin,
      n.activeMultiBootSibling?.nodeId || ''
    ])
  });

  if (fleetFp !== lastAiFleetFp) {
    // 1. Render per-machine AI Station cards (Assignment + Deep Ollama/Strata Config)
    const fleetEl = document.getElementById('ai-fleet-list');
    const isEditingFleet = Boolean(
      fleetEl &&
      document.activeElement &&
      fleetEl.contains(document.activeElement) &&
      ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)
    );

    if (fleetEl && !isEditingFleet) {
      lastAiFleetFp = fleetFp;
      fleetEl.querySelectorAll('details[data-ai-panel]').forEach((d) => {
        const key = d.getAttribute('data-ai-panel');
        if (!key) return;
        if (d.open) openAiTuningPanels.add(key);
        else openAiTuningPanels.delete(key);
      });

      const desktopRoster = roster.filter((r) => r.deviceType !== 'mobile' && r.platform !== 'android');
      fleetEl.innerHTML = desktopRoster.length === 0
        ? '<p class="muted small-text">Chưa có máy tính nào khả dụng trong Swarm.</p>'
        : desktopRoster
            .map((r) => {
              const rawNode = meshNodesById.get(r.nodeId) || {};
              const isOnline = r.online !== false && rawNode.online !== false;
              const pref = String(rawNode.preferredLocalEngine || r.preferredLocalEngine || 'auto').toLowerCase();
              const gpusList = Array.isArray(rawNode.gpu?.gpus) && rawNode.gpu.gpus.length > 0
                ? rawNode.gpu.gpus
                : (Array.isArray(r.gpus) ? r.gpus : []);
              const gpuCount = Number(rawNode.gpu?.count ?? r.gpuCount) || gpusList.length || (r.vramGb > 0 ? 1 : 0);
              const gpuSummary = `${gpuCount > 1 ? `${gpuCount}× VGA: ` : ''}${shortGpuName(rawNode.gpu?.name || r.gpu || 'CPU')} (${rawNode.gpu?.vramGb ?? r.vramGb ?? 0} GB VRAM)`;
              const cliTags = (r.clis || []).map((c) => `<span class="tag tag-blue">CLI: ${escapeHtml(c)}</span>`).join('');
              const roleOpts = [
                ['auto', 'Tự động'],
                ['lead-architect', 'Trưởng nhóm / Kiến trúc'],
                ['backend', 'Backend & API'],
                ['frontend', 'Frontend & UI'],
                ['reviewer', 'Reviewer & QA'],
                ['devops', 'DevOps & Hệ thống']
              ]
                .map(([v, lbl]) => `<option value="${v}" ${r.aiRole === v ? 'selected' : ''}>${lbl}</option>`)
                .join('');

              const safeNodeId = escapeHtml(r.nodeId);
              const safeNodeIdAttr = escapeJsAttr(r.nodeId);
              const safeNodeNameAttr = escapeJsAttr(r.nodeName);
              const switchingEntry = switchingModelNodes.get(r.nodeId);
              const isSwitching = Boolean(switchingEntry);
              const displayActiveModel = switchingEntry?.model || r.activeModel || '';
              const installedModels = r.models || [];
              const loadedModels = rawNode.ollama?.loadedModels || r.loadedModels || [];
              const hasExactMatch = installedModels.includes(displayActiveModel);
              const modelChipsHtml = installedModels.length > 0
                ? `<div class="fleet-model-chips">${installedModels.map((m) => `<button type="button" class="btn btn-xs ${m === displayActiveModel ? 'btn-primary is-active' : 'btn-ghost'}" ${isSwitching ? 'disabled' : ''} onclick="switchNodeModel('${safeNodeIdAttr}', '${escapeJsAttr(m)}')">${m === displayActiveModel ? '★ ' : ''}${escapeHtml(m)}</button>`).join('')}</div>`
                : '';

              const selectOptsHtml = installedModels.length > 0
                ? `${!hasExactMatch ? '<option value="" disabled selected>— Chọn model —</option>' : ''}${installedModels.map((m) => `<option value="${escapeHtml(m)}" ${m === displayActiveModel ? 'selected' : ''}>${escapeHtml(m)}</option>`).join('')}`
                : '<option value="">Chưa có model</option>';

              const ollamaOn = Boolean(rawNode.ollama?.available ?? r.ollamaAvailable);
              const strataOn = Boolean(rawNode.strata?.available ?? r.strataAvailable);
              const strataStarting = Boolean(rawNode.strata?.starting ?? r.strataStarting);
              const strataInstalled = Boolean(rawNode.strata?.installed || r.strataInstalled || strataOn || strataStarting);
              const basaltOn = Boolean(rawNode.basalt?.available ?? r.basaltAvailable);
              const basaltStarting = Boolean(rawNode.basalt?.starting ?? r.basaltStarting);
              const basaltInstalled = Boolean(rawNode.basalt?.installed || r.basaltInstalled || basaltOn || basaltStarting);
              const activeCount = [ollamaOn, strataOn || strataStarting, basaltOn || basaltStarting].filter(Boolean).length;
              const dualOn = activeCount > 1;
              const syncLead = Boolean(rawNode.isSelf || r.isSelf || r.nodeId === sw.leadAi?.nodeId);
              const rec = (typeof computeClientLocalAiRecommendation === 'function')
                ? computeClientLocalAiRecommendation(rawNode, r)
                : (rawNode.localAiRecommendation || r.localAiRecommendation || null);

              const enginePill = !isOnline
                ? (rawNode.activeMultiBootSibling
                  ? `<span class="pill pill-idle">🔀 Multi-Boot (${escapeHtml(rawNode.activeMultiBootSibling.nodeName)})</span>`
                  : '<span class="pill pill-off">⚫ Offline</span>')
                : dualOn
                ? `<span class="pill pill-warn">⚠️ Đang chạy trùng ${activeCount} động cơ!</span>`
                : basaltOn
                ? `<span class="pill pill-ok">🪨 Basalt: ${escapeHtml(rawNode.basalt?.activeModel || r.basaltModels?.[0] || ':11436')}</span>`
                : basaltStarting
                ? '<span class="pill pill-busy">⏳ Basalt đang khởi động...</span>'
                : strataOn
                ? `<span class="pill pill-ok">⚡ Strata: ${escapeHtml(rawNode.strata?.activeModel || r.strataModels?.[0] || ':11435')}</span>`
                : strataStarting
                ? '<span class="pill pill-busy">⏳ Strata đang nạp...</span>'
                : ollamaOn
                ? `<span class="pill pill-ok">🦙 Ollama: ${escapeHtml(displayActiveModel || 'Sẵn sàng')}${isSwitching ? ' (đang nạp...)' : ''}</span>`
                : '<span class="pill pill-idle">💤 Local AI đang nghỉ</span>';

              const modeBtnCls = (val) => (pref === val ? 'btn btn-primary btn-xs' : 'btn btn-secondary btn-xs');
              const localCfg = rawNode.localAiConfig || r.localAiConfig || {};
              const olCfg = localCfg.ollama || {};
              const stCfg = localCfg.strata || {};
              const baCfg = localCfg.basalt || {};
              const curNumCtx = Number(olCfg.ollamaNumCtx ?? (rawNode.isSelf ? meshData?.contextConfig?.ollamaNumCtx : 0)) || 0;
              const curChatTurns = Number(olCfg.chatContextMessages ?? (rawNode.isSelf ? meshData?.contextConfig?.chatContextMessages : 16)) || 16;
              const curIdleMin = Number(rawNode.strataIdleAutoStopMin ?? stCfg.idleAutoStopMin ?? r.strataIdleAutoStopMin ?? 0) || 0;

              const olPanelKey = `ollama-${r.nodeId}`;
              const stPanelKey = `strata-${r.nodeId}`;
              const baPanelKey = `basalt-${r.nodeId}`;
              const olOpenAttr = openAiTuningPanels.has(olPanelKey) ? 'open' : '';
              const stOpenAttr = openAiTuningPanels.has(stPanelKey) ? 'open' : '';
              const baOpenAttr = openAiTuningPanels.has(baPanelKey) ? 'open' : '';

              const ctxPresets = [0, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576];
              if (curNumCtx > 0 && !ctxPresets.includes(curNumCtx)) {
                ctxPresets.push(curNumCtx);
                ctxPresets.sort((a, b) => a - b);
              }
              const ctxOptionsHtml = ctxPresets
                .map((v) => {
                  const lbl = v === 0
                    ? 'Tự động (Theo máy)'
                    : (v >= 1048576 && v % 1048576 === 0
                      ? `${Math.round(v / 1048576)}M (${v.toLocaleString('en-US')})`
                      : `${Math.round(v / 1024)}K (${v.toLocaleString('en-US')})`);
                  return `<option value="${v}" ${curNumCtx === v ? 'selected' : ''}>${lbl}</option>`;
                })
                .join('');

              const cudaGpuOptions = [
                { v: '', lbl: 'Mặc định (Tất cả GPU)' },
                ...gpusList.map((g) => ({ v: String(g.index ?? 0), lbl: `Chỉ GPU #${g.index ?? 0}: ${shortGpuName(g.name || 'GPU')}` })),
                ...(gpusList.length > 1 ? [{ v: gpusList.map((g) => g.index ?? 0).join(','), lbl: `Cả ${gpusList.length} GPU (${gpusList.map((g) => g.index ?? 0).join(',')})` }] : []),
                { v: '-1', lbl: 'CPU Only (-1)' }
              ];
              const curCuda = String(olCfg.cudaVisibleDevices || '');
              const cudaSelectHtml = cudaGpuOptions
                .map((o) => `<option value="${escapeHtml(o.v)}" ${curCuda === o.v ? 'selected' : ''}>${escapeHtml(o.lbl)}</option>`)
                .join('');

              const strataGpuOptions = [
                { v: '', lbl: 'Mặc định Strata' },
                ...(gpusList.length > 1 ? [{ v: 'all', lbl: `⚡ Dùng tất cả ${gpusList.length} VGA (${gpusList.map((g) => g.index ?? 0).join(',')})` }] : []),
                ...gpusList.map((g) => ({ v: String(g.index ?? 0), lbl: `Chỉ GPU #${g.index ?? 0}: ${shortGpuName(g.name || 'GPU')}` }))
              ];
              const curStGpu = String(stCfg.gpuIds || '');
              const stGpuSelectHtml = strataGpuOptions
                .map((o) => `<option value="${escapeHtml(o.v)}" ${curStGpu === o.v ? 'selected' : ''}>${escapeHtml(o.lbl)}</option>`)
                .join('');

              const loadedInfoText = loadedModels.length > 0
                ? loadedModels.map((lm) => `${lm.name} (${lm.vramGb || '?'}GB${lm.contextLength ? ` • ctx ${lm.contextLength}` : ''})`).join(', ')
                : 'Chưa nạp model vào VRAM';

              const ollamaSubpanel = `
                <div class="ai-station-subpanel">
                  <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
                    <strong>🦙 Ollama (:11434)</strong>
                    <span class="muted small-text">${escapeHtml(loadedInfoText)}</span>
                  </div>
                  ${ollamaOn ? `
                    <div class="pair-inline-form">
                      <select id="fleet-model-${safeNodeId}" style="flex:1" ${isSwitching ? 'disabled' : ''} onchange="switchNodeModel('${safeNodeIdAttr}', this.value, { selectEl: this })">
                        ${selectOptsHtml}
                      </select>
                      <button type="button" class="btn btn-primary btn-xs" ${isSwitching ? 'disabled' : ''} onclick="switchNodeModel('${safeNodeIdAttr}')">${isSwitching ? '⏳ Đang nạp...' : '🔄 Nạp'}</button>
                      <button type="button" class="btn btn-ghost btn-xs" ${isSwitching ? 'disabled' : ''} onclick="unloadNodeModel('${safeNodeIdAttr}')">🧹 Xả VRAM</button>
                      <button type="button" class="btn btn-secondary btn-xs" onclick="pullNodeModel('${safeNodeIdAttr}', '${safeNodeNameAttr}')">⬇️ Tải model</button>
                    </div>
                    ${modelChipsHtml}
                    <form id="pull-box-${safeNodeId}" class="pair-inline-form hidden mt-6" onsubmit="event.preventDefault(); submitPullNodeModel('${safeNodeIdAttr}', '${safeNodeNameAttr}')">
                      <input id="pull-input-${safeNodeId}" type="text" list="pull-model-suggestions" placeholder="Tên model Ollama (vd: qwen3:8b, qwen2.5-coder:14b)..." style="flex:1" />
                      <button type="submit" class="btn btn-primary btn-xs">⬇️ Bắt đầu tải</button>
                      <button type="button" class="btn btn-ghost btn-xs" onclick="hidePullNodeModel('${safeNodeIdAttr}')">✖</button>
                    </form>
                  ` : `
                    <div class="btn-group">
                      <button type="button" class="btn btn-accent btn-xs" ${!isOnline ? 'disabled' : ''} onclick="startNodeOllama('${safeNodeIdAttr}')">▶ Bật Ollama (:11434)</button>
                    </div>
                  `}
                  <details data-ai-panel="${escapeHtml(olPanelKey)}" ${olOpenAttr} ontoggle="if(this.open){openAiTuningPanels.add('${escapeJsAttr(olPanelKey)}')}else{openAiTuningPanels.delete('${escapeJsAttr(olPanelKey)}')}">
                    <summary class="clickable small-text">⚙️ <strong>Cấu hình chuyên sâu Ollama</strong> (Context, KV Cache, Flash Attention, VGA, Keep-Alive)</summary>
                    <div class="ai-tuning-grid">
                      <label>
                        <span>Ngữ cảnh (num_ctx)</span>
                        <select id="ol-ctx-${safeNodeId}">${ctxOptionsHtml}</select>
                      </label>
                      <label>
                        <span>Nhớ hội thoại (số tin)</span>
                        <input id="ol-turns-${safeNodeId}" type="number" min="2" max="60" value="${curChatTurns}" />
                      </label>
                      <label>
                        <span>Flash Attention</span>
                        <select id="ol-flash-${safeNodeId}">
                          <option value="" ${!olCfg.flashAttention ? 'selected' : ''}>Mặc định hệ thống</option>
                          <option value="1" ${olCfg.flashAttention === '1' ? 'selected' : ''}>BẬT (1 — Khuyên dùng)</option>
                          <option value="0" ${olCfg.flashAttention === '0' ? 'selected' : ''}>TẮT (0)</option>
                        </select>
                      </label>
                      <label>
                        <span>KV Cache Quantization</span>
                        <select id="ol-kv-${safeNodeId}">
                          <option value="" ${!olCfg.kvCacheType ? 'selected' : ''}>Mặc định (f16)</option>
                          <option value="q8_0" ${olCfg.kvCacheType === 'q8_0' ? 'selected' : ''}>q8_0 (Tiết kiệm VRAM, giữ nét)</option>
                          <option value="q4_0" ${olCfg.kvCacheType === 'q4_0' ? 'selected' : ''}>q4_0 (Siêu tiết kiệm VRAM)</option>
                          <option value="f16" ${olCfg.kvCacheType === 'f16' ? 'selected' : ''}>f16 (Độ chính xác gốc)</option>
                        </select>
                      </label>
                      <label>
                        <span>Giữ model trong VRAM (Keep-Alive)</span>
                        <select id="ol-keep-${safeNodeId}">
                          <option value="" ${!olCfg.keepAlive ? 'selected' : ''}>Mặc định (5m)</option>
                          <option value="5m" ${olCfg.keepAlive === '5m' ? 'selected' : ''}>5 phút (5m)</option>
                          <option value="15m" ${olCfg.keepAlive === '15m' ? 'selected' : ''}>15 phút (15m)</option>
                          <option value="30m" ${olCfg.keepAlive === '30m' ? 'selected' : ''}>30 phút (30m)</option>
                          <option value="1h" ${olCfg.keepAlive === '1h' ? 'selected' : ''}>1 giờ (1h)</option>
                          <option value="-1" ${olCfg.keepAlive === '-1' ? 'selected' : ''}>Giữ vĩnh viễn (-1)</option>
                          <option value="0" ${olCfg.keepAlive === '0' ? 'selected' : ''}>Xả ngay sau mỗi câu (0)</option>
                        </select>
                      </label>
                      <label>
                        <span>Xử lý song song (NUM_PARALLEL)</span>
                        <select id="ol-par-${safeNodeId}">
                          <option value="0" ${!Number(olCfg.numParallel) ? 'selected' : ''}>Tự động (0)</option>
                          <option value="1" ${Number(olCfg.numParallel) === 1 ? 'selected' : ''}>1 luồng (Tối ưu VRAM)</option>
                          <option value="2" ${Number(olCfg.numParallel) === 2 ? 'selected' : ''}>2 luồng</option>
                          <option value="4" ${Number(olCfg.numParallel) === 4 ? 'selected' : ''}>4 luồng</option>
                        </select>
                      </label>
                      <label>
                        <span>Số model nạp cùng lúc (MAX_LOADED)</span>
                        <select id="ol-maxload-${safeNodeId}">
                          <option value="0" ${!Number(olCfg.maxLoadedModels) ? 'selected' : ''}>Tự động (0)</option>
                          <option value="1" ${Number(olCfg.maxLoadedModels) === 1 ? 'selected' : ''}>1 model (Tránh tràn VRAM)</option>
                          <option value="2" ${Number(olCfg.maxLoadedModels) === 2 ? 'selected' : ''}>2 model</option>
                        </select>
                      </label>
                      <label>
                        <span>Chọn VGA (CUDA_VISIBLE_DEVICES)</span>
                        <select id="ol-cuda-${safeNodeId}">${cudaSelectHtml}</select>
                      </label>
                    </div>
                    ${olCfg.modelsDir ? `<div class="muted small-text mt-6">📁 Thư mục model: <code>${escapeHtml(olCfg.modelsDir)}</code></div>` : ''}
                    <div class="btn-group mt-8" style="justify-content:space-between;">
                      <label class="checkbox-inline small-text">
                        <input type="checkbox" id="ol-reload-${safeNodeId}" checked />
                        <span>Nạp lại model ngay để áp dụng Context/Keep-Alive</span>
                      </label>
                      <button type="button" class="btn btn-primary btn-xs" ${!isOnline ? 'disabled' : ''} onclick="saveNodeOllamaConfig('${safeNodeIdAttr}', this)">💾 Lưu cấu hình Ollama</button>
                    </div>
                  </details>
                </div>`;

              const strataStatusTxt = strataOn
                ? `Đang chạy :${stCfg.port || 11435}${rawNode.strata?.activeModel ? ` • ${rawNode.strata.activeModel}` : ''}${rawNode.strata?.latencyMs ? ` (${rawNode.strata.latencyMs}ms)` : ''}`
                : strataStarting
                ? (rawNode.strata?.statusDetail || 'Đang nạp model...')
                : strataInstalled
                ? `Đã cài (Đang tắt • Tự ngủ: ${curIdleMin > 0 ? `${curIdleMin}p` : '24/24'})`
                : 'Chưa cài đặt';

              const strataSubpanel = `
                <div class="ai-station-subpanel">
                  <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
                    <strong>⚡ Strata AI (:${stCfg.port || 11435})</strong>
                    <span class="muted small-text">${escapeHtml(strataStatusTxt)}</span>
                  </div>
                  <div class="btn-group">
                    ${(strataOn || strataStarting)
                      ? `<button type="button" class="btn btn-warn-xs btn-xs" ${!isOnline ? 'disabled' : ''} onclick="stopStrataOnNode('${safeNodeIdAttr}', this)">🛑 Tắt Strata</button>`
                      : (strataInstalled
                        ? `<button type="button" class="btn btn-accent btn-xs" ${!isOnline ? 'disabled' : ''} onclick="startStrataOnNode('${safeNodeIdAttr}', this)">▶️ Bật Strata</button>`
                        : `<button type="button" class="btn btn-accent btn-xs" ${!isOnline ? 'disabled' : ''} onclick="installStrataOnNode('${safeNodeIdAttr}', this)">⚡ Cài Strata AI</button>`)}
                  </div>
                  <details data-ai-panel="${escapeHtml(stPanelKey)}" ${stOpenAttr} ontoggle="if(this.open){openAiTuningPanels.add('${escapeJsAttr(stPanelKey)}')}else{openAiTuningPanels.delete('${escapeJsAttr(stPanelKey)}')}">
                    <summary class="clickable small-text">⚙️ <strong>Cấu hình chuyên sâu Strata</strong> (Chọn VGA, Tự ngủ dọn RAM, Port, LAN/Local, Extra Args)</summary>
                    <div class="ai-tuning-grid">
                      <label>
                        <span>VGA chạy Strata (--gpu)</span>
                        <select id="st-gpu-${safeNodeId}">${stGpuSelectHtml}</select>
                      </label>
                      <label>
                        <span>Tự ngủ &amp; dọn RAM khi rảnh</span>
                        <select id="st-idle-${safeNodeId}">
                          <option value="0" ${curIdleMin === 0 ? 'selected' : ''}>Tắt (Chạy 24/24)</option>
                          <option value="5" ${curIdleMin === 5 ? 'selected' : ''}>5 phút</option>
                          <option value="10" ${curIdleMin === 10 ? 'selected' : ''}>10 phút</option>
                          <option value="15" ${curIdleMin === 15 ? 'selected' : ''}>15 phút</option>
                          <option value="30" ${curIdleMin === 30 ? 'selected' : ''}>30 phút</option>
                          <option value="60" ${curIdleMin === 60 ? 'selected' : ''}>60 phút</option>
                        </select>
                      </label>
                      <label>
                        <span>Phạm vi mạng (--access)</span>
                        <select id="st-access-${safeNodeId}">
                          <option value="lan" ${stCfg.access !== 'local' ? 'selected' : ''}>LAN (lan — chia sẻ Swarm)</option>
                          <option value="local" ${stCfg.access === 'local' ? 'selected' : ''}>Chỉ máy này (local)</option>
                        </select>
                      </label>
                      <label>
                        <span>Cổng dịch vụ (--port)</span>
                        <input id="st-port-${safeNodeId}" type="number" min="1025" max="65535" value="${Number(stCfg.port) || 11435}" />
                      </label>
                      <label style="grid-column:1 / -1;">
                        <span>Tham số dòng lệnh thêm (VD: --ctx-size 32768)</span>
                        <input id="st-extra-${safeNodeId}" type="text" maxlength="160" value="${escapeHtml(stCfg.extraArgs || '')}" placeholder="VD: --ctx-size 32768" />
                      </label>
                    </div>
                    <div class="btn-group mt-8" style="justify-content:flex-end;">
                      <button type="button" class="btn btn-secondary btn-xs" ${!isOnline ? 'disabled' : ''} onclick="saveNodeStrataConfig('${safeNodeIdAttr}', false, this)">💾 Lưu cấu hình Strata</button>
                      <button type="button" class="btn btn-primary btn-xs" ${!isOnline || !strataInstalled ? 'disabled' : ''} onclick="saveNodeStrataConfig('${safeNodeIdAttr}', true, this)">🔄 Lưu &amp; Khởi động lại Strata</button>
                    </div>
                  </details>
                </div>`;

              const baGpuSelectHtml = strataGpuOptions
                .map((o) => `<option value="${escapeHtml(o.v)}" ${String(baCfg.gpuIds || '') === o.v ? 'selected' : ''}>${escapeHtml(o.lbl)}</option>`)
                .join('');
              const baStatusTxt = basaltOn
                ? `Đang chạy :${baCfg.port || 11436}${rawNode.basalt?.activeModel ? ` • ${rawNode.basalt.activeModel}` : ''}${rawNode.basalt?.version ? ` (v${rawNode.basalt.version})` : ''}`
                : basaltStarting
                ? (rawNode.basalt?.statusDetail || 'Đang khởi động...')
                : basaltInstalled
                ? `Đã cài ${rawNode.basalt?.version ? `v${rawNode.basalt.version} ` : ''}(Đang tắt)`
                : (rec?.basaltCompatible ? 'Chưa cài đặt (Khuyên dùng cho RTX 50!)' : 'Chưa cài (Cần RTX 50 Blackwell)');

              const basaltSubpanel = `
                <div class="ai-station-subpanel">
                  <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
                    <strong>🪨 Basalt AI (:${baCfg.port || 11436} • Blackwell NVFP4)</strong>
                    <span class="muted small-text">${escapeHtml(baStatusTxt)}</span>
                  </div>
                  <div class="btn-group">
                    ${(basaltOn || basaltStarting)
                      ? `<button type="button" class="btn btn-warn-xs btn-xs" ${!isOnline ? 'disabled' : ''} onclick="stopBasaltOnNode('${safeNodeIdAttr}', this)">🛑 Tắt Basalt</button>`
                      : (basaltInstalled
                        ? `<button type="button" class="btn btn-accent btn-xs" ${!isOnline ? 'disabled' : ''} onclick="startBasaltOnNode('${safeNodeIdAttr}', this)">▶️ Bật Basalt</button>`
                        : `<button type="button" class="btn btn-accent btn-xs" ${!isOnline ? 'disabled' : ''} onclick="installBasaltOnNode('${safeNodeIdAttr}', this)">🪨 Cài Basalt AI</button>`)}
                  </div>
                  <details data-ai-panel="${escapeHtml(baPanelKey)}" ${baOpenAttr} ontoggle="if(this.open){openAiTuningPanels.add('${escapeJsAttr(baPanelKey)}')}else{openAiTuningPanels.delete('${escapeJsAttr(baPanelKey)}')}">
                    <summary class="clickable small-text">⚙️ <strong>Cấu hình chuyên sâu Basalt</strong> (VGA Blackwell, KV Cache, Port, LAN/Local)</summary>
                    <div class="ai-tuning-grid">
                      <label>
                        <span>VGA chạy Basalt</span>
                        <select id="ba-gpu-${safeNodeId}">${baGpuSelectHtml}</select>
                      </label>
                      <label>
                        <span>KV Cache</span>
                        <select id="ba-kv-${safeNodeId}">
                          <option value="bf16" ${(baCfg.kvCache || 'bf16') === 'bf16' ? 'selected' : ''}>BF16 (Chuẩn)</option>
                          <option value="fp8" ${baCfg.kvCache === 'fp8' ? 'selected' : ''}>FP8 (Tiết kiệm VRAM)</option>
                          <option value="q8" ${baCfg.kvCache === 'q8' ? 'selected' : ''}>Q8</option>
                        </select>
                      </label>
                      <label>
                        <span>Phạm vi mạng</span>
                        <select id="ba-access-${safeNodeId}">
                          <option value="lan" ${baCfg.access !== 'local' ? 'selected' : ''}>LAN (lan — chia sẻ Swarm)</option>
                          <option value="local" ${baCfg.access === 'local' ? 'selected' : ''}>Chỉ máy này (local)</option>
                        </select>
                      </label>
                      <label>
                        <span>Cổng dịch vụ</span>
                        <input id="ba-port-${safeNodeId}" type="number" min="1025" max="65535" value="${Number(baCfg.port) || 11436}" />
                      </label>
                      <label style="grid-column:1 / -1;">
                        <span>Tham số dòng lệnh thêm</span>
                        <input id="ba-extra-${safeNodeId}" type="text" maxlength="160" value="${escapeHtml(baCfg.extraArgs || '')}" placeholder="VD: --ctx-size 32768" />
                      </label>
                    </div>
                    <div class="btn-group mt-8" style="justify-content:flex-end;">
                      <button type="button" class="btn btn-secondary btn-xs" ${!isOnline ? 'disabled' : ''} onclick="saveNodeBasaltConfig('${safeNodeIdAttr}', false, this)">💾 Lưu cấu hình Basalt</button>
                      <button type="button" class="btn btn-primary btn-xs" ${!isOnline || !basaltInstalled ? 'disabled' : ''} onclick="saveNodeBasaltConfig('${safeNodeIdAttr}', true, this)">🔄 Lưu &amp; Khởi động lại Basalt</button>
                    </div>
                  </details>
                </div>`;

              return `
                <div class="ai-station-card ${isOnline ? '' : 'offline'}">
                  <div class="ai-station-head">
                    <span class="node-title">${rawNode.slot ? `<span class="node-slot-tag">/${rawNode.slot}</span> ` : ''}🤖 ${escapeHtml(r.nodeName)}</span>
                    ${enginePill}
                  </div>
                  <div class="node-meta">
                    🎮 ${escapeHtml(gpuSummary)} • 🧠 RAM: ${r.ramGb} GB
                  </div>
                  ${rec?.summary ? `<div class="home-engine-rec-banner ${rec.basaltCompatible ? 'is-blackwell' : ''}" style="margin:2px 0 4px;"><span>💡 <strong>Khuyến nghị:</strong> ${escapeHtml(rec.summary)}</span></div>` : ''}
                  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:space-between;">
                    <div class="btn-group" style="flex-wrap:wrap;">
                      <button type="button" class="${modeBtnCls('ollama')}" ${!isOnline ? 'disabled' : ''} onclick="setNodeLocalEngine('${safeNodeIdAttr}', 'ollama', { manageRuntime: true, syncLeadAi: ${syncLead} })">🦙 Chỉ Ollama${rec?.recommended === 'ollama' ? ' ★' : ''}</button>
                      <button type="button" class="${modeBtnCls('strata')}" ${!isOnline || !strataInstalled ? 'disabled' : ''} onclick="setNodeLocalEngine('${safeNodeIdAttr}', 'strata', { manageRuntime: true, syncLeadAi: ${syncLead} })">⚡ Chỉ Strata${rec?.secondary === 'strata' ? ' ★' : ''}</button>
                      <button type="button" class="${modeBtnCls('basalt')}" ${!isOnline || !basaltInstalled ? 'disabled' : ''} onclick="setNodeLocalEngine('${safeNodeIdAttr}', 'basalt', { manageRuntime: true, syncLeadAi: ${syncLead} })">🪨 Chỉ Basalt${rec?.recommended === 'basalt' ? ' ★' : (!rec?.basaltCompatible ? ' ⚠️' : '')}</button>
                      <button type="button" class="${modeBtnCls('none')}" ${!isOnline ? 'disabled' : ''} onclick="setNodeLocalEngine('${safeNodeIdAttr}', 'none', { manageRuntime: true, syncLeadAi: ${syncLead} })">⛔ Tắt Local AI</button>
                      <button type="button" class="${modeBtnCls('auto')}" ${!isOnline ? 'disabled' : ''} onclick="setNodeLocalEngine('${safeNodeIdAttr}', 'auto', { manageRuntime: true, syncLeadAi: ${syncLead} })">🤖 Tự động</button>
                    </div>
                    <div class="btn-group" style="flex-wrap:wrap;">
                      <span class="muted small-text">Vai trò:</span>
                      <select ${!isOnline ? 'disabled' : ''} onchange="setNodeAiRole('${safeNodeIdAttr}', this.value)" style="padding:4px 8px;font-size:0.78rem;">${roleOpts}</select>
                      ${cliTags}
                      <button type="button" class="btn btn-danger btn-xs" ${!isOnline ? 'disabled' : ''} onclick="emergencyStopAndCleanNode('${safeNodeIdAttr}', '${safeNodeNameAttr}')" title="Ngắt ngay mọi tác vụ AI & dọn RAM/VRAM nếu máy quá tải">🛑 Dừng khẩn cấp (Quá tải)</button>
                    </div>
                  </div>
                  ${ollamaSubpanel}
                  ${strataSubpanel}
                  ${basaltSubpanel}
                </div>`;
            })
            .join('');
    }

    // 2. Populate Lead AI selector (Ollama + Strata + CLIs)
    const leadSel = document.getElementById('swarm-lead-select');
    if (leadSel && document.activeElement !== leadSel) {
      const prev = leadSel.value;
      const opts = [];
      for (const r of roster) {
        if (r.ollamaAvailable) {
          for (const m of r.models || []) {
            opts.push({
              val: JSON.stringify({ nodeId: r.nodeId, engine: 'local-ai', model: m }),
              label: `🦙 ${r.nodeName} • Ollama: ${m}`
            });
          }
        }
        if (r.strataAvailable) {
          const stModels = (r.strataModels || []).length > 0 ? r.strataModels : ['auto'];
          for (const sm of stModels) {
            opts.push({
              val: JSON.stringify({ nodeId: r.nodeId, engine: 'strata', model: sm }),
              label: `⚡ ${r.nodeName} • Strata: ${sm}`
            });
          }
        }
        if (r.basaltAvailable) {
          const baModels = (r.basaltModels || []).length > 0 ? r.basaltModels : ['auto'];
          for (const bm of baModels) {
            opts.push({
              val: JSON.stringify({ nodeId: r.nodeId, engine: 'basalt', model: bm }),
              label: `🪨 ${r.nodeName} • Basalt: ${bm}`
            });
          }
        }
        for (const c of r.clis || []) {
          opts.push({
            val: JSON.stringify({ nodeId: r.nodeId, engine: c, model: c }),
            label: `🤖 ${r.nodeName} • CLI: ${c.toUpperCase()}`
          });
        }
      }
      leadSel.innerHTML = opts.length
        ? opts.map((o) => `<option value="${escapeHtml(o.val)}">${escapeHtml(o.label)}</option>`).join('')
        : '<option value="">(Chưa có AI nào đang bật)</option>';
      if (prev && opts.some((o) => o.val === prev)) leadSel.value = prev;
      else if (sw.leadAi?.nodeId) {
        const found = opts.find((o) => {
          const p = JSON.parse(o.val);
          return p.nodeId === sw.leadAi.nodeId && p.engine === sw.leadAi.engine && (!sw.leadAi.model || p.model === sw.leadAi.model);
        });
        if (found) leadSel.value = found.val;
      }
    }
  }

  // 3. Render Swarm Jobs & Inter-AI Bus feed
  const jobsEl = document.getElementById('swarm-jobs-list');
  if (jobsEl) {
    const jobs = sw.jobs || [];
    if (jobs.length === 0) {
      jobsEl.innerHTML = '<p class="muted">Chưa có phiên chia việc AI Swarm nào. Hãy nhập yêu cầu ở trên hoặc nhắn từ điện thoại tại /chat!</p>';
    } else {
      jobsEl.innerHTML = jobs
        .slice(0, 8)
        .map((j) => {
          const pillCls = j.status === 'done' ? 'pill-idle' : j.status === 'error' ? 'pill-err' : 'pill-busy';
          const subs = (j.subtasks || [])
            .map((s) => {
              const ic = s.status === 'done' ? '✅' : s.status === 'error' ? '❌' : s.status === 'running' ? '⏳' : '🕒';
              return `<div class="proj-path">${ic} <strong>${escapeHtml(s.title)}</strong> → ${escapeHtml(s.targetNodeName)} (${escapeHtml(s.model || s.engine)})${s.modifiedFiles?.length ? ` • 📝 ${escapeHtml(s.modifiedFiles.join(', '))}` : ''}</div>`;
            })
            .join('');
          return `
            <div class="hist-item">
              <div class="hist-top">
                <span><strong>🧠 ${escapeHtml(j.leadAi?.nodeName || '')} (${escapeHtml(j.leadAi?.model || j.leadAi?.engine || '')})</strong>${j.projectName ? ` → ${escapeHtml(j.projectName)}` : ''}</span>
                <span class="pill ${pillCls}">${escapeHtml(j.status)}</span>
              </div>
              <div class="hist-instr">${escapeHtml(j.instruction)}</div>
              ${j.planSummary ? `<div class="proj-path">📋 ${escapeHtml(j.planSummary)}</div>` : ''}
              ${subs}
              ${j.appliedFiles?.length ? `<div class="proj-path" style="color:var(--accent-ink);">📦 Đã đồng bộ về Host: ${escapeHtml(j.appliedFiles.join(', '))}</div>` : ''}
              ${j.finalSummary ? `<div class="hist-out mt-8">${escapeHtml(j.finalSummary.slice(0, 500))}</div>` : ''}
            </div>`;
        })
        .join('');
    }
  }

  const busEl = document.getElementById('aibus-list');
  if (busEl) {
    const msgs = sw.busMessages || [];
    busEl.innerHTML = msgs.length
      ? msgs
          .slice(0, 15)
          .map(
            (b) => `
            <div class="file-item">
              <div>
                <strong>${escapeHtml(b.from)} → ${escapeHtml(b.to)}</strong> <span class="muted">[${escapeHtml(b.channel)}]</span>
                <div class="proj-path">${escapeHtml(b.content.slice(0, 260))}</div>
              </div>
              <span class="muted">${new Date(b.createdAt).toLocaleTimeString('vi-VN')}</span>
            </div>`
          )
          .join('')
      : '<p class="muted">Chưa có tin nhắn liên-AI nào.</p>';
  }
}

async function nodeControlFetch(targetNodeId, apiPath, opts = {}) {
  const focused = typeof getFocusedSlotNode === 'function' ? getFocusedSlotNode() : null;
  if (focused && !focused.isSelf && focused.nodeId === targetNodeId) {
    return slotApiFetch(apiPath, opts);
  }
  return fetch(apiPath, opts);
}

function computeClientLocalAiRecommendation(rawNode = null, rosterNode = null) {
  if (rawNode?.localAiRecommendation) return rawNode.localAiRecommendation;
  if (rosterNode?.localAiRecommendation) return rosterNode.localAiRecommendation;
  const node = rawNode || rosterNode || {};
  const gpuName = String(node?.gpu?.name || rosterNode?.gpu || '').trim();
  const gpus = Array.isArray(node?.gpu?.gpus) ? node.gpu.gpus : (Array.isArray(node?.gpus) ? node.gpus : []);
  const allGpuText = [gpuName, ...gpus.map((g) => g?.name || '')].filter(Boolean).join(' | ');
  const vramGb = Number(node?.gpu?.vramGb ?? rosterNode?.vramGb ?? 0) || 0;
  const ramGb = Number(node?.ram?.totalGb ?? rosterNode?.ramGb ?? 0) || 0;
  const platform = String(node?.platform || '').toLowerCase();

  const isBlackwell = /\b(rtx\s*50\d{2}|rtx\s*pro\s*\d+\s*blackwell|blackwell|gb10|gb200|dgx\s*spark|rtx\s*spark|b100|b200|b300)\b/i.test(allGpuText);
  const isNvidiaCuda = isBlackwell || /\b(nvidia|geforce|rtx|gtx|quadro|tesla|a100|h100|h200|l40|a6000|a5000|a4000)\b/i.test(allGpuText);
  const isMac = platform === 'darwin';

  if (isBlackwell) {
    return {
      recommended: 'basalt',
      secondary: 'ollama',
      basaltCompatible: true,
      strataCompatible: true,
      summary: `GPU Blackwell (${gpuName || `${vramGb} GB VRAM`}) — Khuyên dùng 🪨 Basalt (NVFP4 tăng tốc 2–3x) hoặc 🦙 Ollama.`,
      engines: {
        ollama: { tier: 'good', badge: 'Đa năng (GGUF)' },
        strata: { tier: 'good', badge: 'MoE siêu lớn' },
        basalt: { tier: 'recommended', badge: '★ Khuyến nghị (Blackwell)' }
      }
    };
  }
  if (isNvidiaCuda) {
    const strataGood = vramGb >= 12 || ramGb >= 48;
    return {
      recommended: 'ollama',
      secondary: strataGood ? 'strata' : '',
      basaltCompatible: false,
      strataCompatible: true,
      summary: `GPU ${gpuName || 'NVIDIA'} (${vramGb} GB VRAM • ${ramGb} GB RAM) — Khuyên dùng 🦙 Ollama (${vramGb >= 16 ? 'ổn định, ghép đa VGA' : 'gọn nhẹ'}). ${strataGood ? 'Có thể chọn ⚡ Strata cho MoE lớn.' : ''} (⚠️ Basalt chỉ hỗ trợ RTX 50 Blackwell).`,
      engines: {
        ollama: { tier: 'recommended', badge: '★ Khuyến nghị' },
        strata: { tier: strataGood ? 'good' : 'caution', badge: strataGood ? 'MoE lớn' : 'Tốn RAM' },
        basalt: { tier: 'unsupported', badge: '⚠️ Cần RTX 50' }
      }
    };
  }
  return {
    recommended: 'ollama',
    secondary: '',
    basaltCompatible: false,
    strataCompatible: !isMac && ramGb >= 16,
    summary: isMac
      ? `Máy macOS (${ramGb} GB RAM) — Khuyên dùng 🦙 Ollama (Metal). Basalt chỉ hỗ trợ RTX 50 Linux/Windows.`
      : `Không có GPU NVIDIA Blackwell (${gpuName || 'CPU'} • ${ramGb} GB RAM) — Khuyên dùng 🦙 Ollama.`,
    engines: {
      ollama: { tier: 'recommended', badge: '★ Khuyến nghị' },
      strata: { tier: 'caution', badge: 'Cần GPU NVIDIA' },
      basalt: { tier: 'unsupported', badge: '⚠️ Cần RTX 50' }
    }
  };
}

window.setNodeLocalEngine = async function (nodeId, engine, { syncLeadAi = true, manageRuntime = true } = {}) {
  const cleanEngine = String(engine || 'auto').toLowerCase();
  const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  const rec = targetNode ? computeClientLocalAiRecommendation(targetNode) : null;
  if (cleanEngine === 'basalt' && rec && rec.basaltCompatible === false) {
    const gpuLabel = targetNode?.gpu?.name || 'GPU hiện tại';
    if (!confirm(`⚠️ Máy "${targetNode?.nodeName || nodeId}" đang dùng ${gpuLabel} (không phải NVIDIA Blackwell RTX 50-series).\n\nBasalt AI (:11436) yêu cầu GPU NVIDIA Blackwell (sm_120/sm_121) và có thể không chạy được trên máy này (Khuyến nghị: Ollama hoặc Strata).\n\nBạn vẫn muốn chuyển sang Basalt?`)) {
      return;
    }
  }
  const labelMap = {
    auto: '🤖 Tự động',
    ollama: '🦙 Chỉ Ollama (:11434)',
    strata: '⚡ Chỉ Strata (:11435)',
    basalt: '🪨 Chỉ Basalt (:11436)',
    none: '⛔ Tắt Local AI'
  };
  if (manageRuntime && (cleanEngine === 'strata' || cleanEngine === 'basalt' || cleanEngine === 'ollama' || cleanEngine === 'none')) {
    showToast(`⏳ Đang áp dụng chế độ ${labelMap[cleanEngine]} (dọn VRAM & đồng bộ tự khởi động)...`);
  }
  try {
    const res = await nodeControlFetch(nodeId, '/api/ai-control/set-local-engine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: nodeId, engine: cleanEngine, syncLeadAi, manageRuntime })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Không đổi được động cơ Local AI');
    if (targetNode) {
      targetNode.preferredLocalEngine = cleanEngine;
      if (data.ollama) targetNode.ollama = data.ollama;
      if (data.strata) targetNode.strata = data.strata;
      if (data.basalt) targetNode.basalt = data.basalt;
    }
    if (data.leadAi && meshData?.swarm) meshData.swarm.leadAi = data.leadAi;
    updateHomeDetailHeader(nodeId);
    if (typeof renderSettingsLocalAiNodes === 'function' && meshData?.nodes) {
      renderSettingsLocalAiNodes(meshData.nodes);
    }
    const rtNote = Array.isArray(data.runtimeActions) && data.runtimeActions.length > 0
      ? ` (${data.runtimeActions.join(' • ')})`
      : '';
    if (cleanEngine === 'strata' && data.strata?.starting && !data.strata?.available) {
      showToast(`⏳ Đã chuyển ưu tiên sang Strata — ${data.strata.statusDetail || 'Strata đang tải/nạp model trên nền (:11435)...'}`);
    } else if (cleanEngine === 'basalt' && data.basalt?.starting && !data.basalt?.available) {
      showToast(`⏳ Đã chuyển ưu tiên sang Basalt — ${data.basalt.statusDetail || 'Basalt đang khởi động (:11436)...'}`);
    } else {
      showToast(`✅ Đã chuyển sang ${labelMap[cleanEngine] || cleanEngine}${rtNote}!`);
    }
    fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.installOllamaOnNode = async function (nodeId, btnEl = null) {
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ Đang cài Ollama...'; }
  showToast('🦙 Đang cài đặt Ollama Local AI (:11434)...');
  try {
    const res = await nodeControlFetch(nodeId, '/api/mesh/machine/software/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: nodeId, id: 'ollama' })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || data.message || 'Cài Ollama thất bại');
    showToast(`✅ ${data.message || 'Đã cài xong Ollama!'}`);
    await fetchMesh();
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
    if (document.getElementById('ctrl-target-node')?.value === nodeId) loadMachineSoftware(nodeId);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; if (btnEl.textContent === '⏳ Đang cài Ollama...') btnEl.textContent = origText; }
  }
};

window.installBasaltOnNode = async function (nodeId, btnEl = null) {
  const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  const rec = targetNode ? computeClientLocalAiRecommendation(targetNode) : null;
  if (rec && rec.basaltCompatible === false) {
    const gpuLabel = targetNode?.gpu?.name || 'GPU hiện tại';
    if (!confirm(`⚠️ Máy "${targetNode?.nodeName || nodeId}" đang dùng ${gpuLabel} (không phải NVIDIA Blackwell RTX 50-series).\n\nBasalt AI (:11436) cần GPU NVIDIA Blackwell để chạy suy luận. Bạn vẫn muốn tải & cài Basalt lên máy này?`)) {
      return;
    }
  }
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ Đang tải Basalt...'; }
  showToast('🪨 Đang tải & cài đặt Basalt AI (:11436) từ GitHub Releases...');
  try {
    const res = await nodeControlFetch(nodeId, '/api/mesh/machine/software/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: nodeId, id: 'basalt' })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || data.message || 'Cài Basalt AI thất bại');
    if (targetNode && data.basalt) targetNode.basalt = data.basalt;
    showToast(`✅ ${data.message || 'Đã cài xong Basalt AI!'}`);
    await fetchMesh();
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
    if (document.getElementById('ctrl-target-node')?.value === nodeId) loadMachineSoftware(nodeId);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; if (btnEl.textContent === '⏳ Đang tải Basalt...') btnEl.textContent = origText; }
  }
};

window.startBasaltOnNode = async function (nodeId, btnEl = null) {
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ Đang bật Basalt...'; }
  try {
    const res = await nodeControlFetch(nodeId, '/api/ai-control/start-basalt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: nodeId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || data.message || 'Không khởi động được Basalt AI');
    const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
    if (targetNode) {
      targetNode.preferredLocalEngine = 'basalt';
      if (data.basalt) targetNode.basalt = data.basalt;
      if (data.strata) targetNode.strata = data.strata;
      if (data.ollama) targetNode.ollama = data.ollama;
    }
    showToast(`✅ ${data.message || 'Đã bật Basalt AI (:11436)!'}`);
    await fetchMesh();
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; if (btnEl.textContent === '⏳ Đang bật Basalt...') btnEl.textContent = origText; }
  }
};

window.stopBasaltOnNode = async function (nodeId, btnEl = null) {
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ Đang tắt Basalt...'; }
  try {
    const res = await nodeControlFetch(nodeId, '/api/ai-control/stop-basalt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: nodeId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || data.message || 'Không dừng được Basalt AI');
    const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
    if (targetNode) {
      if (data.preferredLocalEngine) targetNode.preferredLocalEngine = data.preferredLocalEngine;
      if (data.basalt) targetNode.basalt = data.basalt;
    }
    showToast(`🛑 ${data.message || 'Đã tắt Basalt AI & tắt tự khởi động cùng máy!'}`);
    await fetchMesh();
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; if (btnEl.textContent === '⏳ Đang tắt Basalt...') btnEl.textContent = origText; }
  }
};

window.installStrataOnNode = async function (nodeId, btnEl = null) {
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '⏳ Đang cài Strata...';
  }
  showToast('⚡ Đang cài đặt & khởi chạy Strata AI (:11435 --access lan)...');
  try {
    const res = await nodeControlFetch(nodeId, '/api/mesh/machine/software/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: nodeId, id: 'strata' })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || data.message || 'Cài Strata AI thất bại');
    const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
    if (targetNode && data.strata) targetNode.strata = data.strata;
    showToast(`✅ ${data.message || 'Đã cài xong Strata AI!'}`);
    await fetchMesh();
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      if (btnEl.textContent === '⏳ Đang cài Strata...') btnEl.textContent = origText;
    }
  }
};

window.startStrataOnNode = async function (nodeId, btnEl = null) {
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '⏳ Đang bật Strata...';
  }
  try {
    const res = await nodeControlFetch(nodeId, '/api/ai-control/start-strata', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: nodeId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || data.message || 'Không khởi động được Strata AI');
    const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
    if (targetNode) {
      targetNode.preferredLocalEngine = 'strata';
      if (data.strata) targetNode.strata = data.strata;
      if (data.ollama) targetNode.ollama = data.ollama;
    }
    showToast(`✅ ${data.message || 'Đã bật Strata AI (:11435)!'}`);
    await fetchMesh();
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      if (btnEl.textContent === '⏳ Đang bật Strata...') btnEl.textContent = origText;
    }
  }
};

window.stopStrataOnNode = async function (nodeId, btnEl = null) {
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '⏳ Đang tắt Strata...';
  }
  try {
    const res = await nodeControlFetch(nodeId, '/api/ai-control/stop-strata', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: nodeId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || data.message || 'Không dừng được Strata AI');
    const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
    if (targetNode) {
      if (data.preferredLocalEngine) targetNode.preferredLocalEngine = data.preferredLocalEngine;
      if (data.strata) targetNode.strata = data.strata;
    }
    showToast(`🛑 ${data.message || 'Đã tắt Strata AI & tắt tự khởi động cùng máy!'}`);
    await fetchMesh();
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      if (btnEl.textContent === '⏳ Đang tắt Strata...') btnEl.textContent = origText;
    }
  }
};

window.toggleStrataIdleAutoStop = async function (nodeId, nextMinutes, btnEl = null) {
  const origText = btnEl ? btnEl.textContent : '';
  const mins = Math.max(0, Math.round(Number(nextMinutes) || 0));
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '⏳ Đang lưu...';
  }
  try {
    const res = await nodeControlFetch(nodeId, '/api/ai-control/set-strata-idle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: nodeId, idleMinutes: mins })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Không cập nhật được chế độ tự ngủ Strata');
    const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
    if (targetNode) targetNode.strataIdleAutoStopMin = Number(data.strataIdleAutoStopMin || 0);
    if (mins > 0) {
      showToast(`🌙 Đã bật tự động dừng Strata & dọn RAM sau ${mins} phút rảnh!`);
    } else {
      showToast('♾️ Đã tắt tự ngủ — Strata sẽ chạy 24/24 cho tới khi bạn dừng thủ công.');
    }
    lastAiFleetFp = '';
    lastHomeGridFp = '';
    await fetchMesh();
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      if (btnEl.textContent === '⏳ Đang lưu...') btnEl.textContent = origText;
    }
  }
};

window.switchNodeModel = async function (nodeId, explicitModel = '', opts = {}) {
  const sel = opts.selectEl || document.getElementById(`fleet-model-${nodeId}`);
  const model = String(explicitModel || (sel ? sel.value : '') || '').trim();
  if (!model) return showToast('Máy này chưa có model nào. Bấm "⬇️ Tải model" trước.');
  const targetSel = document.getElementById(`fleet-model-${nodeId}`);
  const rosterEntry = (meshData?.swarm?.roster || []).find((r) => r.nodeId === nodeId);
  const nodeEntry = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  const prevModel = rosterEntry?.activeModel || nodeEntry?.activeModel || targetSel?.value || '';

  if (targetSel && targetSel.value !== model) targetSel.value = model;
  if (sel) sel.disabled = true;
  switchingModelNodes.set(nodeId, { model, prevModel, startedAt: Date.now() });
  lastAiFleetFp = '';
  renderMobileChatAndSwarm();
  showToast(`⏳ Đang chuyển & nạp model ${model} vào VRAM...`);
  try {
    const res = await fetch('/api/ai-control/switch-model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetNodeId: nodeId,
        model,
        preload: true,
        unloadOthers: true,
        syncLeadAi: opts.syncLeadAi === true
      })
    });
    const data = await readJsonResponseSafe(res, {});
    if (!res.ok || data?.ok === false) {
      switchingModelNodes.delete(nodeId);
      if (sel && prevModel) sel.value = prevModel;
      if (targetSel && prevModel) targetSel.value = prevModel;
      lastAiFleetFp = '';
      renderMobileChatAndSwarm();
      return showToast(`❌ ${data?.error || 'Không đổi được model'}`);
    }
    switchingModelNodes.delete(nodeId);
    if (rosterEntry) rosterEntry.activeModel = model;
    if (nodeEntry) nodeEntry.activeModel = model;
    if (opts.syncLeadAi === true && meshData?.swarm) {
      meshData.swarm.leadAi = { nodeId, engine: 'local-ai', model };
    }
    showToast(`✅ Đã chuyển sang model ${model}!`);
    lastAiFleetFp = '';
    lastHomeGridFp = '';
    lastQchatSelectFp = '';
    renderMobileChatAndSwarm();
    await fetchMesh();
    if (activeHomeDetailNodeId === nodeId) updateHomeDetailHeader(nodeId);
  } catch (err) {
    switchingModelNodes.delete(nodeId);
    if (sel && prevModel) sel.value = prevModel;
    if (targetSel && prevModel) targetSel.value = prevModel;
    lastAiFleetFp = '';
    renderMobileChatAndSwarm();
    showToast(`❌ ${err.message}`);
  } finally {
    if (sel) sel.disabled = false;
  }
};

window.unloadNodeModel = async function (nodeId) {
  const res = await fetch('/api/ai-control/unload-model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId: nodeId })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`🧹 Đã xả VRAM (${(data.unloaded || []).join(', ') || 'trống'})!`);
  lastAiFleetFp = '';
  lastHomeGridFp = '';
  fetchMesh();
};

window.emergencyStopAndCleanNode = async function (nodeId, nodeName = '') {
  try {
    const res = await nodeControlFetch(nodeId, '/api/ai-control/emergency-stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: nodeId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(`❌ ${data.error || 'Không thể dừng khẩn cấp máy này'}`);
      return;
    }
    const stoppedCount = (data.stoppedJobs?.length || 0) + (data.endedFlows?.length || 0);
    const label = nodeName || data.nodeName || nodeId;
    showToast(data.message || `🛑 Đã dừng ${stoppedCount} tác vụ & dọn RAM/VRAM trên ${label}!`);
    lastAiFleetFp = '';
    lastHomeGridFp = '';
    await fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi dừng khẩn cấp: ${err.message}`);
  }
};

window.hidePullNodeModel = function (nodeId) {
  document.getElementById(`pull-box-${nodeId}`)?.classList.add('hidden');
};

window.submitPullNodeModel = async function (nodeId, nodeName, presetModel = '') {
  const inp = document.getElementById(`pull-input-${nodeId}`);
  const model = String(presetModel || inp?.value || '').trim();
  if (!model) return showToast('Vui lòng nhập tên model cần tải (vd: qwen3:8b).');
  const res = await fetch('/api/ai-control/pull-model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId: nodeId, model })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  if (inp) inp.value = '';
  document.getElementById(`pull-box-${nodeId}`)?.classList.add('hidden');
  showToast(`⬇️ Đang tải model "${model}" về ${nodeName} ở chế độ nền...`);
};

window.pullNodeModel = async function (nodeId, nodeName) {
  const box = document.getElementById(`pull-box-${nodeId}`);
  if (box) {
    const willShow = box.classList.contains('hidden');
    box.classList.toggle('hidden', !willShow);
    if (willShow) {
      document.getElementById(`pull-input-${nodeId}`)?.focus();
    }
    return;
  }
  const model = prompt(`Nhập tên model Ollama cần tải về máy "${nodeName}" (vd: qwen2.5-coder:7b, llama3.2, deepseek-r1:8b):`);
  if (!model || !model.trim()) return;
  await window.submitPullNodeModel(nodeId, nodeName, model.trim());
};

window.startNodeOllama = async function (nodeId) {
  showToast('⏳ Đang khởi động Ollama...');
  const res = await fetch('/api/ai-control/start-ollama', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId: nodeId })
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) return showToast(`❌ ${data.error}`);
  showToast(`✅ ${data.message}`);
  lastAiFleetFp = '';
  fetchMesh();
};

window.setNodeAiRole = async function (nodeId, aiRole) {
  const res = await fetch('/api/ai-control/set-role', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId: nodeId, aiRole })
  });
  if (res.ok) {
    showToast(`✅ Đã đặt vai trò AI: ${aiRole}`);
    lastAiFleetFp = '';
    fetchMesh();
  }
};

window.saveNodeOllamaConfig = async function (nodeId, btnEl = null) {
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '⏳ Đang lưu...';
  }
  try {
    const payload = {
      targetNodeId: nodeId,
      section: 'ollama',
      ollamaNumCtx: Number(document.getElementById(`ol-ctx-${nodeId}`)?.value || 0),
      chatContextMessages: Number(document.getElementById(`ol-turns-${nodeId}`)?.value || 16),
      reloadModel: Boolean(document.getElementById(`ol-reload-${nodeId}`)?.checked),
      applySystemEnv: true,
      restartOllama: false,
      ollama: {
        flashAttention: String(document.getElementById(`ol-flash-${nodeId}`)?.value || ''),
        kvCacheType: String(document.getElementById(`ol-kv-${nodeId}`)?.value || ''),
        keepAlive: String(document.getElementById(`ol-keep-${nodeId}`)?.value || ''),
        numParallel: Number(document.getElementById(`ol-par-${nodeId}`)?.value || 0),
        maxLoadedModels: Number(document.getElementById(`ol-maxload-${nodeId}`)?.value || 0),
        cudaVisibleDevices: String(document.getElementById(`ol-cuda-${nodeId}`)?.value || '')
      }
    };
    const res = await nodeControlFetch(nodeId, '/api/ai-control/local-ai-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Không lưu được cấu hình Ollama');
    const note = data.systemEnvResult?.requiresManualSudo
      ? ' (Đã lưu vào TunLink; các biến systemd hệ thống cần khởi động lại Ollama có quyền sudo nếu đổi GPU/KV Cache)'
      : '';
    showToast(`✅ Đã lưu cấu hình chuyên sâu Ollama!${note}`);
    lastAiFleetFp = '';
    await fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = origText;
    }
  }
};

window.saveNodeBasaltConfig = async function (nodeId, restartBasalt = false, btnEl = null) {
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = restartBasalt ? '⏳ Đang khởi động lại...' : '⏳ Đang lưu...';
  }
  try {
    const payload = {
      targetNodeId: nodeId,
      section: 'basalt',
      restartBasalt: Boolean(restartBasalt),
      basalt: {
        gpuIds: String(document.getElementById(`ba-gpu-${nodeId}`)?.value || ''),
        kvCache: String(document.getElementById(`ba-kv-${nodeId}`)?.value || 'bf16'),
        access: String(document.getElementById(`ba-access-${nodeId}`)?.value || 'lan'),
        port: Number(document.getElementById(`ba-port-${nodeId}`)?.value || 11436),
        extraArgs: String(document.getElementById(`ba-extra-${nodeId}`)?.value || '')
      }
    };
    const res = await nodeControlFetch(nodeId, '/api/ai-control/local-ai-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Không lưu được cấu hình Basalt');
    showToast(restartBasalt
      ? '🔄 Đã lưu cấu hình Basalt & gửi lệnh khởi động lại dịch vụ!'
      : '✅ Đã lưu cấu hình chuyên sâu Basalt AI!');
    lastAiFleetFp = '';
    await fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = origText;
    }
  }
};

window.saveNodeStrataConfig = async function (nodeId, restartStrata = false, btnEl = null) {
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = restartStrata ? '⏳ Đang khởi động lại...' : '⏳ Đang lưu...';
  }
  try {
    const payload = {
      targetNodeId: nodeId,
      section: 'strata',
      strataIdleAutoStopMin: Number(document.getElementById(`st-idle-${nodeId}`)?.value || 0),
      restartStrata: Boolean(restartStrata),
      strata: {
        gpuIds: String(document.getElementById(`st-gpu-${nodeId}`)?.value || ''),
        access: String(document.getElementById(`st-access-${nodeId}`)?.value || 'lan'),
        port: Number(document.getElementById(`st-port-${nodeId}`)?.value || 11435),
        extraArgs: String(document.getElementById(`st-extra-${nodeId}`)?.value || '')
      }
    };
    const res = await nodeControlFetch(nodeId, '/api/ai-control/local-ai-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Không lưu được cấu hình Strata');
    showToast(restartStrata
      ? '🔄 Đã lưu cấu hình Strata & gửi lệnh khởi động lại dịch vụ!'
      : '✅ Đã lưu cấu hình chuyên sâu Strata AI!');
    lastAiFleetFp = '';
    await fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = origText;
    }
  }
};

window.saveNodeBasaltConfig = async function (nodeId, restartBasalt = false, btnEl = null) {
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = restartBasalt ? '⏳ Đang khởi động lại...' : '⏳ Đang lưu...';
  }
  try {
    const payload = {
      targetNodeId: nodeId,
      section: 'basalt',
      restartBasalt: Boolean(restartBasalt),
      basalt: {
        gpuIds: String(document.getElementById(`ba-gpu-${nodeId}`)?.value || ''),
        kvCache: String(document.getElementById(`ba-kv-${nodeId}`)?.value || 'bf16'),
        access: String(document.getElementById(`ba-access-${nodeId}`)?.value || 'lan'),
        port: Number(document.getElementById(`ba-port-${nodeId}`)?.value || 11436),
        extraArgs: String(document.getElementById(`ba-extra-${nodeId}`)?.value || '')
      }
    };
    const res = await nodeControlFetch(nodeId, '/api/ai-control/local-ai-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Không lưu được cấu hình Basalt');
    showToast(restartBasalt
      ? '🔄 Đã lưu cấu hình Basalt & gửi lệnh khởi động lại dịch vụ!'
      : '✅ Đã lưu cấu hình chuyên sâu Basalt AI!');
    lastAiFleetFp = '';
    await fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = origText;
    }
  }
};

document.getElementById('chk-ai-auto-model-switch')?.addEventListener('change', async (e) => {
  const enabled = Boolean(e.target.checked);
  const targetNodeId = meshData?.selfNodeId || '';
  if (!targetNodeId) return;
  try {
    const res = await fetch('/api/ai-control/local-ai-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId, autoModelSwitch: enabled })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Không cập nhật được');
    showToast(enabled ? '🔄 Đã bật tự động đổi model theo loại tác vụ' : '🔒 Đã tắt tự động đổi model');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
});

document.getElementById('btn-copy-pin')?.addEventListener('click', async () => {
  const pin = meshData?.mobileChat?.pin;
  if (!pin) return;
  const ok = await window.tunlinkCopyText(pin);
  showToast(ok ? `📋 Đã copy mã PIN điện thoại: ${pin}` : '⚠️ Không thể copy mã PIN.');
});

document.getElementById('btn-regen-pin')?.addEventListener('click', async () => {
  const res = await fetch('/api/chat/pin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revokeSessions: false })
  });
  const data = await res.json();
  if (res.ok) {
    showToast(`🔄 Mã PIN điện thoại mới: ${data.mobilePin}`);
    fetchMesh();
  }
});

document.getElementById('swarm-lead-select')?.addEventListener('change', async (e) => {
  if (!e.target.value) return;
  try {
    const lead = JSON.parse(e.target.value);
    await fetch('/api/chat/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lead)
    });
    if (lead.engine === 'local-ai' && lead.nodeId && lead.model) {
      const rNode = (meshData?.swarm?.roster || []).find((r) => r.nodeId === lead.nodeId);
      if (rNode && rNode.ollamaAvailable && rNode.activeModel !== lead.model) {
        await window.switchNodeModel(lead.nodeId, lead.model, { selectEl: e.target, syncLeadAi: true });
        return;
      }
    }
    showToast(`🧠 Đã đặt AI Điều phối trưởng mặc định: ${lead.model || lead.engine}`);
  } catch {}
});

document.getElementById('swarm-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = document.getElementById('swarm-instruction').value.trim();
  if (!text) return showToast('Vui lòng nhập yêu cầu giao việc.');
  const mode = document.getElementById('swarm-mode-select').value;
  let leadAi = null;
  try { leadAi = JSON.parse(document.getElementById('swarm-lead-select').value); } catch {}
  let proj = { hostNodeId: '', projectId: '' };
  try { proj = JSON.parse(document.getElementById('swarm-project-select').value || '{}'); } catch {}
  const swarmSelEl = document.getElementById('swarm-target-swarm-select');
  const swarmId = (swarmSelEl && !document.getElementById('swarm-target-swarm-wrap')?.classList.contains('hidden'))
    ? (swarmSelEl.value || '')
    : (getActiveSwarmIdUi() || '');

  const btn = document.getElementById('btn-run-swarm');
  btn.disabled = true;
  try {
    const res = await fetch('/api/chat/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, mode, leadAi, hostNodeId: proj.hostNodeId || '', projectId: proj.projectId || '', swarmId, sender: 'Bạn (PC)' })
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error}`);
    document.getElementById('swarm-instruction').value = '';
    showToast('🚀 Đã giao cho AI Điều phối trưởng! Theo dõi tiến độ trực tiếp bên dưới hoặc trên điện thoại.');
    fetchMesh();
  } finally {
    btn.disabled = false;
  }
});

// Copy NOD integration prompt
document.getElementById('btn-copy-nod')?.addEventListener('click', async () => {
  const promptText = [
    'Hãy ghi nhớ TunLink v4.0 Inter-AI Collaboration Bus cục bộ tại http://127.0.0.1:48788 để tự do phối hợp với TẤT CẢ các máy AI (Local Ollama, Antigravity, Claude, OpenCode, Codex, Gemini):',
    '1) Xem danh sách toàn bộ máy AI, GPU, Model Ollama đang có & CLI đã cài: GET http://127.0.0.1:48788/api/ai-bus/roster',
    '2) Hỏi / ủy quyền trực tiếp cho 1 AI cụ thể trên máy bất kỳ: POST http://127.0.0.1:48788/api/ai-bus/ask',
    '   Body JSON: {"targetNodeId":"<nodeId|tên máy>","engine":"local-ai|agy|claude|opencode|codex|gemini","model":"<tên model>","prompt":"<nội dung>"}',
    '3) Tự động chia việc đa máy & đồng bộ code về dự án Host: POST http://127.0.0.1:48788/api/ai-bus/swarm',
    '   Body JSON: {"instruction":"<mục tiêu>","hostNodeId":"<máy host>","projectId":"<id dự án>"}',
    '4) Theo dõi kết quả các việc con Swarm: GET http://127.0.0.1:48788/api/ai-bus/jobs?jobId=<id>',
    '5) Chuyển đổi model Ollama trên máy bất kỳ: POST http://127.0.0.1:48788/api/ai-control/switch-model  Body: {"targetNodeId":"...","model":"..."}',
    '6) Chạy lệnh Terminal / Shell, đọc-sửa File Explorer, gửi file, Wake-on-LAN: /api/mesh/terminal/exec, /api/mesh/fs/*, /api/mesh/files/*, /api/mesh/wol',
    '7) Gửi báo cáo cá nhân vào Log công việc chung sau khi hoàn tất nhiệm vụ: POST http://127.0.0.1:48788/api/worklog/report',
    '   Body JSON: {"agent":"<tên AI/model>","title":"<tiêu đề>","report":"<tóm tắt kết quả>","status":"done|error|info","projectName":"<dự án>","modifiedFiles":[]}'
  ].join('\n');
  const ok = await window.tunlinkCopyText(promptText);
  showToast(ok ? '📋 Đã copy giao thức TunLink v4.0 AI Bus! Dán cho Antigravity, Claude, OpenCode hoặc Nod để các AI tự làm việc với nhau.' : '⚠️ Không thể copy prompt.');
});

// ==========================================
// TunLink v5.0 — Web Password Auth, Trusted Devices, /1 /2 /3 Slots & Mobile Web App
// ==========================================
let loginNeedsSetup = false;
let loginHasHint = false;
let localUiNonce = null;
let activeHumanResetChallengeId = null;
let humanResetTimer = null;

function applyLoginGateMode(needsSetup, hasHint = false) {
  loginNeedsSetup = Boolean(needsSetup);
  loginHasHint = Boolean(hasHint);
  const setupBanner = document.getElementById('login-setup-banner');
  const pwLabel = document.getElementById('login-pw-label');
  const pwInput = document.getElementById('login-password');
  const confirmWrap = document.getElementById('login-confirm-wrap');
  const confirmInput = document.getElementById('login-password-confirm');
  const hintInputWrap = document.getElementById('login-hint-input-wrap');
  const deviceWrap = document.getElementById('login-device-wrap');
  const hintBar = document.getElementById('login-hint-bar');
  const hintDisplay = document.getElementById('login-hint-display');
  const submitBtn = document.getElementById('btn-web-login');

  if (hintDisplay) {
    hintDisplay.classList.add('hidden');
    hintDisplay.textContent = '';
  }

  if (loginNeedsSetup) {
    setupBanner?.classList.remove('hidden');
    if (pwLabel) pwLabel.textContent = 'Tạo mật khẩu truy cập (tối thiểu 6 ký tự)';
    if (pwInput) {
      pwInput.placeholder = 'Nhập mật khẩu bạn muốn tạo...';
      pwInput.autocomplete = 'new-password';
    }
    confirmWrap?.classList.remove('hidden');
    if (confirmInput) confirmInput.required = true;
    hintInputWrap?.classList.remove('hidden');
    deviceWrap?.classList.remove('hidden');
    hintBar?.classList.add('hidden');
    if (submitBtn) submitBtn.textContent = '✨ Tạo mật khẩu & Lưu tên máy';
  } else {
    setupBanner?.classList.add('hidden');
    if (pwLabel) pwLabel.textContent = 'Mật khẩu truy cập';
    if (pwInput) {
      pwInput.placeholder = 'Nhập mật khẩu để vào TunLink...';
      pwInput.autocomplete = 'current-password';
    }
    confirmWrap?.classList.add('hidden');
    if (confirmInput) {
      confirmInput.required = false;
      confirmInput.value = '';
    }
    hintInputWrap?.classList.add('hidden');
    deviceWrap?.classList.add('hidden');
    hintBar?.classList.toggle('hidden', !loginHasHint);
    if (submitBtn) submitBtn.textContent = '🔓 Đăng nhập';
  }
}

function showWebLoginGate(errMsg = '', needsSetup = null, hasHint = null) {
  clearInterval(meshPollTimer);
  meshPollTimer = null;
  resetLogin2faState();
  document.getElementById('web-shell')?.classList.add('hidden');
  document.getElementById('web-login-gate')?.classList.remove('hidden');
  if (needsSetup !== null) {
    applyLoginGateMode(needsSetup, hasHint !== null ? hasHint : loginHasHint);
  }
  const errEl = document.getElementById('login-error');
  if (errEl) {
    if (errMsg) {
      errEl.textContent = errMsg;
      errEl.classList.remove('hidden');
    } else {
      errEl.classList.add('hidden');
    }
  }
  const parsed = parseInitialSlotFromUrl();
  const slotBadge = document.getElementById('login-slot-badge');
  if (slotBadge) {
    if (parsed.slot) {
      slotBadge.textContent = `🎯 Đang truy cập trực tiếp đường dẫn /${parsed.slot} (${window.location.host}/${parsed.slot})`;
      slotBadge.classList.remove('hidden');
    } else {
      slotBadge.classList.add('hidden');
    }
  }
  setTimeout(() => document.getElementById('login-password')?.focus(), 80);
}

function showWebShell(sess) {
  document.getElementById('web-login-gate')?.classList.add('hidden');
  document.getElementById('web-shell')?.classList.remove('hidden');
  const logoutBtn = document.getElementById('btn-web-logout');
  const isLocalNoLogout = Boolean(sess?.isLocal && sess?.authMethod === 'localhost');
  if (logoutBtn) {
    logoutBtn.classList.toggle('hidden', isLocalNoLogout);
  }
  const drawerLogoutBtn = document.getElementById('btn-drawer-logout');
  if (drawerLogoutBtn) {
    drawerLogoutBtn.classList.toggle('hidden', isLocalNoLogout);
  }
  const domPill = document.getElementById('header-domain-pill');
  if (domPill) {
    const hostLabel = sess?.publicUrl ? sess.publicUrl.replace(/^https?:\/\//, '') : window.location.host;
    domPill.textContent = hostLabel;
  }
  fetchMesh();
  refreshLocalBrowserIdentityAndPin(true);
  if (window.TunLinkCustomizations && typeof window.TunLinkCustomizations.load === 'function') {
    window.TunLinkCustomizations.load(false);
  }
  refreshLocalBrowserIdentityAndPin().catch(() => {});
  scheduleMeshPoll();
}

function detectClientPlatform() {
  const ua = String(navigator.userAgent || '').toLowerCase();
  const plat = String(navigator.platform || '').toLowerCase();
  if (ua.includes('android')) return 'android';
  if (ua.includes('windows') || plat.startsWith('win')) return 'win32';
  if (ua.includes('mac os') || plat.includes('mac')) return 'darwin';
  if (ua.includes('linux') || plat.includes('linux')) return 'linux';
  return 'win32';
}

function getPlatformDisplayLabel(osKey) {
  if (osKey === 'win32') return 'Windows';
  if (osKey === 'linux') return 'Linux';
  if (osKey === 'darwin') return 'macOS';
  if (osKey === 'android') return 'Android';
  return 'Desktop';
}

async function detectLoginGateSwarmState(sess, notifyResult = false) {
  lastLoginSession = sess || lastLoginSession;
  loginLocalAgent = null;

  const boxEl = document.getElementById('login-swarm-action-box');
  const dlPanel = document.getElementById('login-download-panel');
  const joinPanel = document.getElementById('login-join-panel');
  const memberPanel = document.getElementById('login-member-panel');
  const memberBadge = document.getElementById('login-member-badge');
  const joinWithLoginWrap = document.getElementById('login-join-with-login-wrap');
  const localNameEl = document.getElementById('login-local-agent-name');
  const pendingNoteEl = document.getElementById('login-join-pending-note');
  const dlBtn = document.getElementById('btn-login-download');

  if (!boxEl) return;
  dlPanel?.classList.add('hidden');
  joinPanel?.classList.add('hidden');
  memberPanel?.classList.add('hidden');
  joinWithLoginWrap?.classList.add('hidden');
  pendingNoteEl?.classList.add('hidden');

  if (lastLoginSession?.isLocal) {
    if (memberBadge) memberBadge.textContent = '✅ Đang mở trực tiếp trên máy chủ Swarm';
    memberPanel?.classList.remove('hidden');
    return;
  }

  const localAgent = await probeLocalTunLinkAgent(lastLoginSession?.probePorts || [48788]);
  if (!localAgent) {
    const osKey = detectClientPlatform();
    if (dlBtn) dlBtn.textContent = `⬇️ Download TunLink (${getPlatformDisplayLabel(osKey)})`;
    dlPanel?.classList.remove('hidden');
    if (notifyResult) {
      showToast('⚠️ Chưa phát hiện TunLink đang chạy trên localhost (cổng 48788). Hãy tải, cài đặt & mở TunLink rồi bấm Kiểm tra lại.');
    }
    return;
  }

  try {
    const memRes = await fetch(`/api/swarm/membership?nodeId=${encodeURIComponent(localAgent.nodeId)}`);
    const mem = await memRes.json().catch(() => ({}));
    if (memRes.ok && mem.inSwarm) {
      if (memberBadge) memberBadge.textContent = `✅ Máy "${localAgent.nodeName}" đã thuộc Swarm`;
      memberPanel?.classList.remove('hidden');
      if (notifyResult) showToast(`✅ Máy "${localAgent.nodeName}" đã thuộc Swarm!`);
      return;
    }

    loginLocalAgent = localAgent;
    if (localNameEl) {
      localNameEl.textContent = `${localAgent.nodeName} (${localAgent.platform || 'OS'})`;
    }
    joinPanel?.classList.remove('hidden');
    joinWithLoginWrap?.classList.remove('hidden');
    if (mem.pendingJoin && pendingNoteEl) {
      pendingNoteEl.textContent = '⏳ Máy này đang có yêu cầu gia nhập chờ Chủ Swarm duyệt.';
      pendingNoteEl.classList.remove('hidden');
    }
    if (notifyResult) showToast(`💻 Đã phát hiện TunLink trên máy: ${localAgent.nodeName}!`);
  } catch {
    loginLocalAgent = localAgent;
    if (localNameEl) {
      localNameEl.textContent = `${localAgent.nodeName} (${localAgent.platform || 'OS'})`;
    }
    joinPanel?.classList.remove('hidden');
    joinWithLoginWrap?.classList.remove('hidden');
  }
}

function renderDownloadModalBody(osKey) {
  const body = document.getElementById('download-modal-body');
  const modal = document.getElementById('download-tunlink-modal');
  if (!body || !modal) return;
  activeDownloadOs = osKey || detectClientPlatform();
  modal.querySelectorAll('.download-os-tab[data-dl-os]').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.dlOs === activeDownloadOs);
  });

  const zipUrl = 'https://github.com/tungstalker/tunlink/archive/refs/heads/main.zip';
  const origin = window.location.origin;

  if (activeDownloadOs === 'win32') {
    const cmd = 'git clone https://github.com/tungstalker/tunlink.git "$HOME\\TunLink"; cd "$HOME\\TunLink"; .\\Install-TunLink.bat';
    body.innerHTML = `
      <p class="muted small-text" style="margin:0;">🪟 <strong>Windows (10 / 11 / Server):</strong> Tải bộ cài đặt <code>TunLink-Setup.exe</code> để cài đặt phần mềm <strong>TunLink Desktop độc lập</strong> (không cần trình duyệt web), tự cài Node.js, Git (Auto-Update), WebView2, Cloudflared (Tunnel) &amp; chạy ngay.</p>
      <div class="download-cmd-box">
        <code id="dl-modal-perma">${escapeHtml(origin)}/download</code>
        <button type="button" class="btn btn-ghost btn-xs" onclick="copyText('${escapeHtml(origin)}/download', '📋 Đã copy Permalink trang tải!')">📋 Copy Permalink</button>
      </div>
      <div class="btn-group" style="flex-wrap:wrap;">
        <a href="/download/windows" download="TunLink-Setup.exe" class="btn btn-primary btn-xs">🏠 Tải từ Host: TunLink-Setup.exe</a>
        <a href="/download/windows?source=github" target="_blank" rel="noopener" class="btn btn-secondary btn-xs">🐙 Từ GitHub</a>
        <a href="/download/desktop" download="TunLink-Desktop.exe" class="btn btn-secondary btn-xs">🖥️ TunLink-Desktop.exe</a>
        <a href="/download/windows-uninstall" download="TunLink-Uninstall.exe" class="btn btn-ghost btn-xs">🗑️ Gỡ cài đặt (.exe)</a>
        <a href="/download/Install-TunLink.bat" download="Install-TunLink.bat" class="btn btn-ghost btn-xs">📄 Install-TunLink.bat</a>
        <a href="${zipUrl}" target="_blank" rel="noopener" class="btn btn-secondary btn-xs">📦 Tải ZIP từ GitHub</a>
      </div>
      <div class="download-cmd-box">
        <code id="dl-modal-cmd">${escapeHtml(cmd)}</code>
        <button type="button" class="btn btn-ghost btn-xs" onclick="copyText(document.getElementById('dl-modal-cmd').textContent, '📋 Đã copy lệnh PowerShell cho Windows!')">📋 Copy</button>
      </div>
      <div class="muted small-text">Hướng dẫn: Mở <strong>TunLink-Setup.exe</strong> → chọn Yes ở UAC → bấm <strong>Cài đặt &amp; Mở App Desktop</strong> → TunLink chạy độc lập và tự động cập nhật!</div>`;
  } else if (activeDownloadOs === 'linux') {
    const cmd = `curl -fsSL ${origin}/download/install-ubuntu.sh | bash`;
    const gitCmd = 'git clone https://github.com/tungstalker/tunlink.git ~/TunLink && cd ~/TunLink && bash setup-ubuntu.sh';
    body.innerHTML = `
      <p class="muted small-text" style="margin:0;">🐧 <strong>Ubuntu / Linux:</strong> Tải gói App Desktop <code>.deb</code> hoặc mở Terminal chạy lệnh 1 dòng để cài App Desktop Ubuntu + Service:</p>
      <div class="download-cmd-box">
        <code id="dl-modal-cmd">${escapeHtml(cmd)}</code>
        <button type="button" class="btn btn-ghost btn-xs" onclick="copyText(document.getElementById('dl-modal-cmd').textContent, '📋 Đã copy lệnh cài đặt Ubuntu/Linux!')">📋 Copy</button>
      </div>
      <div class="download-cmd-box">
        <code id="dl-modal-cmd-git">${escapeHtml(gitCmd)}</code>
        <button type="button" class="btn btn-ghost btn-xs" onclick="copyText(document.getElementById('dl-modal-cmd-git').textContent, '📋 Đã copy lệnh Git + setup-ubuntu.sh!')">📋 Copy</button>
      </div>
      <div class="btn-group" style="flex-wrap:wrap;">
        <a href="/download/linux-deb" download="TunLink-Desktop-amd64.deb" class="btn btn-primary btn-xs">🏠 Tải từ Host (.deb)</a>
        <a href="/download/linux-deb?source=github" target="_blank" rel="noopener" class="btn btn-secondary btn-xs">🐙 .deb từ GitHub</a>
        <a href="/download/setup-ubuntu.sh" download="setup-ubuntu.sh" class="btn btn-secondary btn-xs">⬇️ setup-ubuntu.sh</a>
        <a href="/download/uninstall-tunlink.sh" download="uninstall-tunlink.sh" class="btn btn-ghost btn-xs">🗑️ uninstall-tunlink.sh</a>
        <a href="${zipUrl}" target="_blank" rel="noopener" class="btn btn-ghost btn-xs">📦 Tải ZIP từ GitHub</a>
      </div>`;
  } else if (activeDownloadOs === 'darwin') {
    const cmd = `curl -fsSL ${origin}/download/macos | bash`;
    const gitCmd = 'git clone https://github.com/tungstalker/tunlink.git ~/TunLink && cd ~/TunLink && bash setup-macos.sh';
    body.innerHTML = `
      <p class="muted small-text" style="margin:0;">🍎 <strong>macOS (Apple Silicon / Intel):</strong> Tải <code>TunLink.dmg</code> hoặc chạy 1 dòng lệnh để cài App Desktop <code>TunLink.app</code> + tự khởi động nền:</p>
      <div class="download-cmd-box">
        <code id="dl-modal-cmd">${escapeHtml(cmd)}</code>
        <button type="button" class="btn btn-ghost btn-xs" onclick="copyText(document.getElementById('dl-modal-cmd').textContent, '📋 Đã copy lệnh cài đặt macOS!')">📋 Copy</button>
      </div>
      <div class="download-cmd-box">
        <code id="dl-modal-cmd-mac-git">${escapeHtml(gitCmd)}</code>
        <button type="button" class="btn btn-ghost btn-xs" onclick="copyText(document.getElementById('dl-modal-cmd-mac-git').textContent, '📋 Đã copy lệnh Git + setup-macos.sh!')">📋 Copy</button>
      </div>
      <div class="btn-group" style="flex-wrap:wrap;">
        <a href="/download/macos-dmg" download="TunLink-Desktop-macos-universal.dmg" class="btn btn-primary btn-xs">🏠 Tải từ Host (.dmg)</a>
        <a href="/download/macos-dmg?source=github" target="_blank" rel="noopener" class="btn btn-secondary btn-xs">🐙 .dmg từ GitHub</a>
        <a href="/download/setup-macos.sh" download="setup-macos.sh" class="btn btn-secondary btn-xs">⬇️ setup-macos.sh</a>
        <a href="/download/uninstall-macos.sh" download="uninstall-macos.sh" class="btn btn-ghost btn-xs">🗑️ uninstall-macos.sh</a>
        <a href="${zipUrl}" target="_blank" rel="noopener" class="btn btn-ghost btn-xs">📦 Tải ZIP từ GitHub</a>
      </div>`;
  } else {
    const apkUrl = `${origin}/tunlink-agent.apk`;
    const ghApkUrl = 'https://github.com/tungstalker/tunlink/releases/download/mobile-latest/tunlink-agent.apk';
    const ghRelUrl = 'https://github.com/tungstalker/tunlink/releases';
    body.innerHTML = `
      <p class="muted small-text" style="margin:0;">📱 <strong>Android (7.0+):</strong> Chọn tải APK trực tiếp từ Host này, qua Wi-Fi LAN nội bộ hoặc từ GitHub Releases:</p>
      <div id="dl-modal-apk-meta" class="muted small-text" style="margin:4px 0;">Đang kiểm tra nguồn tải APK...</div>
      <div class="btn-group" style="flex-wrap:wrap;gap:6px;">
        <a href="/tunlink-agent.apk" download="tunlink-agent.apk" class="btn btn-primary btn-xs">⬇️ Tải APK từ Host này</a>
        <span id="dl-modal-lan-apk-slot" style="display:inline-flex;flex-wrap:wrap;gap:6px;"></span>
        <a href="${ghApkUrl}" target="_blank" rel="noopener" class="btn btn-secondary btn-xs">🐙 Tải APK từ GitHub</a>
        <a href="${ghRelUrl}" target="_blank" rel="noopener" class="btn btn-ghost btn-xs">📦 GitHub Releases ↗</a>
        <a href="/download" target="_blank" rel="noopener" class="btn btn-ghost btn-xs">🔗 Trang Tải Đầy Đủ</a>
        <a href="${zipUrl}" target="_blank" rel="noopener" class="btn btn-ghost btn-xs">📦 Mã nguồn ZIP</a>
      </div>
      <div class="download-cmd-box">
        <code id="dl-modal-cmd">${escapeHtml(apkUrl)}</code>
        <button type="button" class="btn btn-ghost btn-xs" onclick="copyText(document.getElementById('dl-modal-cmd').textContent, '📋 Đã copy link tải APK!')">📋 Copy</button>
      </div>`;
    fetch('/api/mobile/version')
      .then((r) => r.json())
      .then((ver) => {
        const metaEl = document.getElementById('dl-modal-apk-meta');
        const slotEl = document.getElementById('dl-modal-lan-apk-slot');
        if (!metaEl || !slotEl) return;
        const btns = [];
        if (ver?.apkAvailable) {
          const mb = ver.sizeBytes ? `${(Number(ver.sizeBytes) / (1024 * 1024)).toFixed(1)} MB` : '~8.5 MB';
          const srcLabel = ver.relayedFrom ? `qua Swarm từ ${ver.relayedFrom}` : 'có sẵn trên Host này';
          metaEl.innerHTML = `✅ Đã sẵn sàng: <strong>v${escapeHtml(ver.versionName || '0.4.0-rust')}</strong> (${mb} • ${escapeHtml(srcLabel)})`;
          const crossOriginAttr = (u) => {
            try {
              return new URL(u, window.location.origin).origin !== window.location.origin
                ? 'target="_blank" rel="noopener"'
                : 'download="tunlink-agent.apk"';
            } catch {
              return 'target="_blank" rel="noopener"';
            }
          };
          if (ver.lanApkUrl) {
            btns.push(`<a href="${escapeHtml(ver.lanApkUrl)}" ${crossOriginAttr(ver.lanApkUrl)} class="btn btn-success btn-xs">🏠 Tải từ Host Local (LAN)</a>`);
          }
          if (ver.peerLanApkUrl && ver.peerLanApkUrl !== ver.lanApkUrl) {
            btns.push(`<a href="${escapeHtml(ver.peerLanApkUrl)}" ${crossOriginAttr(ver.peerLanApkUrl)} class="btn btn-secondary btn-xs">⚡ Tải LAN từ ${escapeHtml(ver.relayedFrom || 'Peer')}</a>`);
          }
        } else {
          metaEl.innerHTML = '⚠️ Host này chưa lưu sẵn file APK — hãy bấm <strong>🐙 Tải APK từ GitHub</strong> hoặc <strong>📦 GitHub Releases ↗</strong>.';
        }
        slotEl.innerHTML = btns.join('');
      })
      .catch(() => {
        const metaEl = document.getElementById('dl-modal-apk-meta');
        if (metaEl) metaEl.textContent = '';
      });
  }
}

function openDownloadTunLinkModal(osKey = '') {
  const modal = document.getElementById('download-tunlink-modal');
  if (!modal) return;
  renderDownloadModalBody(osKey || detectClientPlatform());
  modal.classList.remove('hidden');
}

function closeDownloadTunLinkModal() {
  document.getElementById('download-tunlink-modal')?.classList.add('hidden');
}

document.getElementById('btn-login-download')?.addEventListener('click', () => openDownloadTunLinkModal());
document.getElementById('btn-download-modal-close')?.addEventListener('click', closeDownloadTunLinkModal);
document.getElementById('btn-download-modal-done')?.addEventListener('click', closeDownloadTunLinkModal);
document.getElementById('download-tunlink-modal')?.addEventListener('click', (e) => {
  if (e.target?.id === 'download-tunlink-modal') closeDownloadTunLinkModal();
});
document.getElementById('download-tunlink-modal')?.addEventListener('click', (e) => {
  const tab = e.target.closest('.download-os-tab[data-dl-os]');
  if (tab) renderDownloadModalBody(tab.dataset.dlOs);
});
document.getElementById('btn-login-reprobe')?.addEventListener('click', () => detectLoginGateSwarmState(lastLoginSession, true));
document.getElementById('btn-login-reprobe-join')?.addEventListener('click', () => detectLoginGateSwarmState(lastLoginSession, true));
document.getElementById('btn-download-reprobe')?.addEventListener('click', async () => {
  await detectLoginGateSwarmState(lastLoginSession, true);
  if (loginLocalAgent) closeDownloadTunLinkModal();
});

document.getElementById('btn-login-join-swarm')?.addEventListener('click', () => {
  if (!loginLocalAgent?.localBaseUrl) {
    return showToast('⚠️ Không tìm thấy TunLink cục bộ. Hãy bấm Kiểm tra lại.');
  }
  const hubUrl = window.location.origin;
  const hubName = lastLoginSession?.nodeName || window.location.host;
  const hubNodeId = lastLoginSession?.nodeId || '';
  const joinUrl = `${loginLocalAgent.localBaseUrl}/join-swarm?hubUrl=${encodeURIComponent(hubUrl)}&hubName=${encodeURIComponent(hubName)}&hubNodeId=${encodeURIComponent(hubNodeId)}`;
  const pop = window.open(joinUrl, 'tunlinkJoinSwarm', 'width=520,height=640');
  if (!pop) window.open(joinUrl, '_blank');
});

window.addEventListener('message', async (ev) => {
  if (ev.data?.type === 'tunlink-swarm-joined') {
    try { localStorage.removeItem('tunlink_browser_node_id'); } catch {}
    if (typeof browserHeartbeatTimer !== 'undefined' && browserHeartbeatTimer) {
      clearInterval(browserHeartbeatTimer);
      browserHeartbeatTimer = null;
      activeBrowserNodeId = '';
    }
    showToast('🎉 Máy đã gia nhập Swarm thành công!');
    detectLoginGateSwarmState(lastLoginSession);
  }
  if (ev.data?.type === 'tunlink-acl-updated') {
    focusedSlotSettings = null;
    lastControlAclFp = '';
    lastHomeGridFp = '';
    showToast('✅ Đã cập nhật quyền điều khiển thành công!');
    await fetch('/api/mesh/sync', { method: 'POST' }).catch(() => {});
    await Promise.all([fetchMesh(), refreshLocalBrowserIdentityAndPin(true)]);
    if (activeHomeDetailNodeId) {
      updateHomeDetailHeader(activeHomeDetailNodeId);
      loadMachineSetupPanel(activeHomeDetailNodeId);
    }
    if (typeof pendingLocalAclRetryFn === 'function') {
      const fn = pendingLocalAclRetryFn;
      pendingLocalAclRetryFn = null;
      try { await fn(); } catch {}
    }
  }
});

async function bootWebPortal() {
  const initial = parseInitialSlotFromUrl();
  activeSlotNum = initial.slot;
  if (window.innerWidth <= 820) {
    document.body.classList.add('mob-view-workspace');
    document.body.classList.remove('mob-view-fleet');
  }

  try {
    const res = await fetch('/api/auth/session');
    const sess = await res.json();

    // Auto-redirect secondary machines (e.g. Ubuntu /2, Machine #3 /3...) away from "/" to their own slot URL
    if (!activeSlotNum) {
      await maybeAutoRedirectSecondaryMachine(sess);
    }

    const verEl = document.getElementById('login-version');
    if (verEl && sess.version) verEl.textContent = `v${sess.version}`;
    const subEl = document.getElementById('login-host-subtitle');
    if (subEl) subEl.textContent = `${window.location.host} • Máy chủ: ${sess.nodeName || 'TunLink'}`;

    localUiNonce = sess.localUiNonce || null;
    loginHasHint = Boolean(sess.hasPasswordHint);
    if (!sess.authenticated) {
      showWebLoginGate('', Boolean(sess.needsPasswordSetup), Boolean(sess.hasPasswordHint));
      detectLoginGateSwarmState(sess);
      return;
    }
    showWebShell(sess);
  } catch {
    showWebLoginGate('Không thể kết nối tới máy chủ TunLink.');
    detectLoginGateSwarmState(null);
  }
}

function applySlotFocusToControls(node) {
  if (!node) return;
  const ids = ['ctrl-target-node', 'exp-target-node', 'term-target-node', 'file-target-node', 'select-node', 'mlab-search-node'];
  for (const id of ids) {
    const sel = document.getElementById(id);
    if (sel && Array.from(sel.options).some((o) => o.value === node.nodeId)) {
      sel.value = node.nodeId;
    }
  }
  updateProjectDropdown();
  updateFileDestDropdown();
  if (typeof window.onModelLabSlotChanged === 'function') {
    try { window.onModelLabSlotChanged(node); } catch {}
  }
  if (node.online) {
    if (typeof loadTelemetryForTarget === 'function') loadTelemetryForTarget().catch(() => {});
    if (document.getElementById('tab-explorer')?.classList.contains('active')) {
      explorerState.loaded = false;
      loadExplorerDir('');
    }
  }
}

window.selectMachineSlot = function (slotNum, pushHistory = true) {
  // Quick machine switching is disabled: each machine operates its own dashboard;
  // controlling another machine is done by clicking its card on the Home overview.
  activeSlotNum = null;
  focusedSlotSettings = null;
  if (pushHistory && window.location.pathname !== '/') {
    try {
      history.pushState({ slot: null }, '', '/');
    } catch {}
  }
  if (slotNum && meshData?.nodes) {
    const node = meshData.nodes.find((n) => n.slot === Number(slotNum));
    if (node) {
      switchWorkspaceTab('tab-control');
      if (typeof window.openHomeMachineControl === 'function') {
        window.openHomeMachineControl(node.nodeId);
      }
      return;
    }
  }
  if (typeof window.closeHomeMachineControl === 'function') {
    window.closeHomeMachineControl();
  }
  if (meshData) renderAll();
};

function renderSlotBarAndBanner() {
  // Slot quick-switcher strip removed per clean header design
}

function renderWebPortalV5() {
  if (!meshData) return;

  // Apply initial URL slot (/1, /2, /3) & permalink sub-tab once after first mesh load
  if (!slotAppliedOnce && activeSlotNum) {
    slotAppliedOnce = true;
    syncSidebarPermalinkHrefs();
    const focused = (meshData.nodes || []).find((n) => n.slot === activeSlotNum);
    if (focused) {
      applySlotFocusToControls(focused);
      const { sub } = parseInitialSlotFromUrl();
      if (sub && SLUG_TO_TAB[sub]) {
        switchWorkspaceTab(SLUG_TO_TAB[sub], { pushHistory: false });
      }
    }
  }

  // Update header domain pill
  const domPill = document.getElementById('header-domain-pill');
  if (domPill) {
    const pub = meshData.remote?.activePublicUrl;
    domPill.textContent = pub ? pub.replace(/^https?:\/\//, '') : window.location.host;
  }

  try {
    const savedBrId = localStorage.getItem('tunlink_browser_node_id');
    if (savedBrId && (meshData.nodes || []).some((n) => n?.nodeId === savedBrId)) {
      startBrowserNodeHeartbeat(savedBrId);
    }
  } catch {}

  // Update slot bar & focused machine banner
  renderSlotBarAndBanner();

  // Security panel (Trusted Devices + Default Password Warning + /1 /2 /3 Slots Manager)
  const wa = meshData.webAuth;
  if (!wa) return;

  const defBanner = document.getElementById('default-pw-banner');
  const oldPwWrap = document.getElementById('old-web-pw-wrap');
  const oldPwInp = document.getElementById('input-old-web-pw');
  const changePwBtn = document.getElementById('btn-change-web-pw');
  const hintInp = document.getElementById('input-web-pw-hint');
  const pwPill = document.getElementById('web-pw-status-pill');
  const humanResetPanel = document.getElementById('localhost-human-reset-panel');
  const needsSetup = Boolean(wa.needsPasswordSetup);

  if (defBanner) defBanner.classList.toggle('hidden', !needsSetup);
  if (oldPwWrap) oldPwWrap.classList.toggle('hidden', needsSetup);
  if (oldPwInp) oldPwInp.required = !needsSetup;
  if (changePwBtn) changePwBtn.textContent = needsSetup ? '✨ Tạo mật khẩu Website' : '🔐 Đổi mật khẩu';
  if (hintInp && document.activeElement !== hintInp && !hintInp.dataset.touched) {
    hintInp.value = wa.passwordHint || '';
  }
  if (pwPill) {
    pwPill.textContent = wa.isLocal
      ? '🏠 Localhost (Có khóa chống AI)'
      : '🌐 Website (Bắt buộc mật khẩu cũ)';
  }
  if (humanResetPanel) {
    // ONLY show Localhost Anti-AI Human-Presence Reset when on localhost AND password already exists!
    humanResetPanel.classList.toggle('hidden', !(wa.isLocal && !needsSetup));
  }

  // 2FA (TOTP) Security Card state
  const totp = wa.totp || { enabled: false, enabledAt: null, recoveryRemaining: 0 };
  const totpPill = document.getElementById('sec-2fa-pill');
  const totpDisabledPanel = document.getElementById('sec-2fa-disabled-panel');
  const totpEnabledPanel = document.getElementById('sec-2fa-enabled-panel');
  const totpEnabledMeta = document.getElementById('sec-2fa-enabled-meta');
  const totpManageCodeLbl = document.getElementById('lbl-2fa-manage-code');
  if (totpPill) {
    totpPill.textContent = totp.enabled ? '🛡️ Đã bật 2FA' : 'Chưa bật';
    totpPill.className = `pill ${totp.enabled ? 'pill-ok' : 'pill-off'}`;
  }
  if (totpDisabledPanel) totpDisabledPanel.classList.toggle('hidden', Boolean(totp.enabled));
  if (totpEnabledPanel) totpEnabledPanel.classList.toggle('hidden', !totp.enabled);
  if (totpEnabledMeta && totp.enabled) {
    const enabledAtStr = totp.enabledAt ? new Date(totp.enabledAt).toLocaleString('vi-VN') : '';
    totpEnabledMeta.textContent = `Đã kích hoạt${enabledAtStr ? ` từ ${enabledAtStr}` : ''} • Còn ${Number(totp.recoveryRemaining || 0)}/8 mã khôi phục dự phòng chưa sử dụng.`;
  }
  if (totpManageCodeLbl) {
    totpManageCodeLbl.textContent = wa.isLocal
      ? 'Mã 2FA 6 số (bắt buộc để tạo lại mã khôi phục; tuỳ chọn khi tắt tại localhost)'
      : 'Mã 2FA 6 số (hoặc mã khôi phục) *';
  }

  const pairPwEl = document.getElementById('sec-pair-password-code');
  if (pairPwEl && meshData?.pairPassword) {
    pairPwEl.textContent = meshData.pairPassword;
  }

  const fp = JSON.stringify({
    devices: wa.devices,
    slots: (meshData.nodes || []).map((n) => ({ id: n.nodeId, name: n.nodeName, slot: n.slot, url: n.slotUrl, online: n.online }))
  });
  if (fp === lastSecurityFp) return;
  lastSecurityFp = fp;

  const devEl = document.getElementById('trusted-devices-list');
  if (devEl) {
    const list = wa.devices || [];
    if (list.length === 0) {
      devEl.innerHTML = '<p class="muted">Chưa có thiết bị trình duyệt/điện thoại nào được lưu. Khi bạn đăng nhập qua domain hoặc LAN từ điện thoại/trình duyệt ngoài, thiết bị sẽ xuất hiện tại đây để quản lý hoặc xóa.</p>';
    } else {
      devEl.innerHTML = list
        .map((d) => {
          const curTag = d.isCurrent ? '<span class="pill pill-idle">Thiết bị này</span>' : '';
          const remTag = d.remember ? '<span class="tag tag-green">Ghi nhớ vĩnh viễn</span>' : '<span class="tag">Phiên tạm</span>';
          const lastSeen = d.lastSeenAt ? new Date(d.lastSeenAt).toLocaleString('vi-VN') : '';
          const created = d.createdAt ? new Date(d.createdAt).toLocaleDateString('vi-VN') : '';
          return `
            <div class="device-row ${d.isCurrent ? 'current' : ''}">
              <div class="device-info">
                <span class="device-icon">${escapeHtml(d.icon || '💻')}</span>
                <div>
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <strong>${escapeHtml(d.name)}</strong> ${curTag} ${remTag}
                  </div>
                  <div class="device-meta">
                    ${escapeHtml(d.os)} • ${escapeHtml(d.browser)} • IP: <code>${escapeHtml(d.ip || 'N/A')}</code><br/>
                    Đăng nhập: ${created} • Hoạt động gần nhất: ${lastSeen}
                  </div>
                </div>
              </div>
              <div class="btn-group">
                <button type="button" class="btn btn-xs btn-ghost" onclick="renameTrustedDevice('${escapeJsAttr(d.id)}', '${escapeJsAttr(d.name)}')">✏️ Tên</button>
                <button type="button" class="btn btn-danger-xs" onclick="revokeTrustedDevice('${escapeJsAttr(d.id)}', '${escapeJsAttr(d.name)}')">🗑️ Xóa quyền</button>
              </div>
            </div>`;
        })
        .join('');
    }
  }

  const slotsEl = document.getElementById('slots-manager-list');
  if (slotsEl) {
    const nodes = meshData.nodes || [];
    slotsEl.innerHTML = nodes
      .map((n) => {
        const directUrl = n.slotUrl || `${window.location.origin}/${n.slot}`;
        return `
          <div class="file-item">
            <div>
              <strong><span class="slot-num">/${n.slot || '?'}</span> ${escapeHtml(n.nodeName)} ${n.isSelf ? '(Hub)' : ''}</strong>
              <div class="proj-path"><code>${escapeHtml(directUrl)}</code></div>
            </div>
            <div class="btn-group">
              <button type="button" class="btn btn-xs btn-primary" onclick="selectMachineSlot(${n.slot})">Mở /${n.slot}</button>
              <button type="button" class="btn btn-xs btn-secondary" onclick="copyText('${escapeJsAttr(directUrl)}', 'Đã copy link ${escapeJsAttr(directUrl)}!')">📋 Copy</button>
              <button type="button" class="btn btn-xs btn-ghost" onclick="assignMachineSlot('${escapeHtml(n.nodeId)}', ${n.slot || 1})">🔢 Đổi số</button>
            </div>
          </div>`;
      })
      .join('');
  }
}

// Login Gate Events
document.getElementById('btn-toggle-login-pw')?.addEventListener('click', () => {
  const inp = document.getElementById('login-password');
  if (!inp) return;
  inp.type = inp.type === 'password' ? 'text' : 'password';
});

// On-demand Password Hint toggle on Login Screen
document.getElementById('btn-show-pw-hint')?.addEventListener('click', async () => {
  const box = document.getElementById('login-hint-display');
  if (!box) return;
  if (!box.classList.contains('hidden')) {
    box.classList.add('hidden');
    return;
  }
  try {
    const res = await fetch('/api/auth/hint');
    const data = await res.json();
    if (!res.ok) {
      box.textContent = `⚠️ ${data.error || 'Không tải được gợi ý.'}`;
    } else if (data.hasHint && data.hint) {
      box.textContent = `💡 Gợi ý mật khẩu: ${data.hint}`;
    } else {
      box.textContent = 'Chưa có gợi ý mật khẩu nào được lưu.';
    }
    box.classList.remove('hidden');
  } catch {
    box.textContent = '⚠️ Lỗi kết nối khi tải gợi ý.';
    box.classList.remove('hidden');
  }
});

document.getElementById('btn-login-2fa-back')?.addEventListener('click', () => {
  resetLogin2faState();
  document.getElementById('login-error')?.classList.add('hidden');
  if (loginHasHint) document.getElementById('login-hint-bar')?.classList.remove('hidden');
  setTimeout(() => document.getElementById('login-password')?.focus(), 40);
});

document.getElementById('web-login-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('login-error');
  const btn = document.getElementById('btn-web-login');
  errEl.classList.add('hidden');

  if (pending2faChallengeToken) {
    const code = document.getElementById('login-2fa-code')?.value.trim() || '';
    if (!code) {
      errEl.textContent = 'Vui lòng nhập mã 6 số từ ứng dụng Authenticator hoặc mã khôi phục.';
      errEl.classList.remove('hidden');
      return;
    }
    btn.disabled = true;
    try {
      const res = await fetch('/api/auth/login-2fa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: pending2faChallengeToken, code })
      });
      const data = await res.json();
      if (!res.ok) {
        errEl.textContent = data.error || 'Mã 2FA không đúng!';
        errEl.classList.remove('hidden');
        if (/hết hạn|quá 5 lần|không tồn tại/i.test(String(data.error || ''))) {
          resetLogin2faState();
        }
        return;
      }
      const localAgentToJoin = loginLocalAgent;
      const shouldJoinAfterLogin = Boolean(localAgentToJoin?.localBaseUrl && document.getElementById('login-join-with-login')?.checked);
      resetLogin2faState();
      document.getElementById('login-password').value = '';
      showWebShell({ authenticated: true, isLocal: false, authMethod: 'device' });
      showToast(
        data.usedRecoveryCode
          ? `✅ Đã đăng nhập bằng mã khôi phục (còn ${data.recoveryRemaining ?? 0} mã).`
          : `✅ Đã đăng nhập 2FA (${data.device?.name || 'Thiết bị mới'})!`
      );
      if (shouldJoinAfterLogin) {
        try {
          const invRes = await fetch('/api/pair/invite-create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ttlMinutes: 5,
              multiUse: false,
              label: `Login-Join: ${localAgentToJoin.nodeName}`
            })
          });
          if (invRes.ok) {
            const invData = await invRes.json();
            const tok = invData.invite?.token || invData.token || invData.inviteToken || '';
            if (tok) {
              const joinUrl = `${localAgentToJoin.localBaseUrl}/join-swarm?hubUrl=${encodeURIComponent(window.location.origin)}&hubName=${encodeURIComponent(data.nodeName || lastLoginSession?.nodeName || '')}&hubNodeId=${encodeURIComponent(lastLoginSession?.nodeId || '')}&invite=${encodeURIComponent(tok)}`;
              const pop = window.open(joinUrl, 'tunlinkJoinSwarm', 'width=520,height=640');
              if (!pop) window.open(joinUrl, '_blank');
            }
          }
        } catch {}
      }
    } catch (err) {
      errEl.textContent = `Lỗi kết nối: ${err.message}`;
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
    return;
  }

  const password = document.getElementById('login-password').value;
  const confirmPassword = document.getElementById('login-password-confirm')?.value || '';
  const hint = document.getElementById('login-hint-input')?.value.trim() || '';
  const deviceName = document.getElementById('login-device-name')?.value.trim() || '';
  const remember = document.getElementById('login-remember').checked;

  if (loginNeedsSetup) {
    if (password.length < 6) {
      errEl.textContent = 'Mật khẩu mới phải có tối thiểu 6 ký tự.';
      errEl.classList.remove('hidden');
      return;
    }
    if (password !== confirmPassword) {
      errEl.textContent = 'Mật khẩu nhập lại không khớp!';
      errEl.classList.remove('hidden');
      return;
    }
  }

  btn.disabled = true;
  try {
    const endpoint = loginNeedsSetup ? '/api/auth/setup' : '/api/auth/login';
    const payload = loginNeedsSetup
      ? { password, confirmPassword, hint, deviceName, remember }
      : { password, remember };

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) {
      if (data.code === 'SETUP_REQUIRED') {
        applyLoginGateMode(true, false);
      }
      errEl.textContent = data.error || 'Mật khẩu không đúng!';
      errEl.classList.remove('hidden');
      return;
    }
    if (data.requires2fa && data.challengeToken) {
      pending2faChallengeToken = data.challengeToken;
      const pwInp = document.getElementById('login-password');
      if (pwInp) {
        pwInp.required = false;
        pwInp.closest('label')?.classList.add('hidden');
      }
      document.getElementById('login-hint-bar')?.classList.add('hidden');
      document.getElementById('login-2fa-wrap')?.classList.remove('hidden');
      const codeInp = document.getElementById('login-2fa-code');
      if (codeInp) {
        codeInp.value = '';
        setTimeout(() => codeInp.focus(), 40);
      }
      btn.textContent = '🔐 Xác nhận mã 2FA';
      return;
    }
    document.getElementById('login-password').value = '';
    if (document.getElementById('login-password-confirm')) {
      document.getElementById('login-password-confirm').value = '';
    }
    const wasSetup = loginNeedsSetup;
    const localAgentToJoin = loginLocalAgent;
    const shouldJoinAfterLogin = Boolean(!wasSetup && localAgentToJoin?.localBaseUrl && document.getElementById('login-join-with-login')?.checked);
    loginNeedsSetup = false;
    loginHasHint = Boolean(data.hint || loginHasHint);
    showWebShell({ authenticated: true, isLocal: false, authMethod: 'device' });
    showToast(
      data.setupCompleted
        ? `✨ Đã tạo mật khẩu & lưu thiết bị "${data.device?.name || 'Thiết bị này'}"!`
        : `✅ Đã đăng nhập (${data.device?.name || 'Thiết bị mới'})!`
    );

    if (shouldJoinAfterLogin) {
      try {
        const invRes = await fetch('/api/pair/invite-create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ttlMinutes: 5,
            multiUse: false,
            label: `Login-Join: ${localAgentToJoin.nodeName}`
          })
        });
        if (invRes.ok) {
          const invData = await invRes.json();
          const tok = invData.invite?.token || invData.token || invData.inviteToken || '';
          if (tok) {
            const joinUrl = `${localAgentToJoin.localBaseUrl}/join-swarm?hubUrl=${encodeURIComponent(window.location.origin)}&hubName=${encodeURIComponent(data.nodeName || lastLoginSession?.nodeName || '')}&hubNodeId=${encodeURIComponent(lastLoginSession?.nodeId || '')}&invite=${encodeURIComponent(tok)}`;
            const pop = window.open(joinUrl, 'tunlinkJoinSwarm', 'width=520,height=640');
            if (!pop) window.open(joinUrl, '_blank');
          }
        }
      } catch {}
    }
  } catch (err) {
    errEl.textContent = `Lỗi kết nối: ${err.message}`;
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('btn-web-logout')?.addEventListener('click', async () => {
  if (!confirm('Đăng xuất và xóa ghi nhớ thiết bị hiện tại khỏi TunLink?')) return;
  await fetch('/api/auth/logout', { method: 'POST' });
  const hasHint = Boolean(meshData?.webAuth?.hasPasswordHint || loginHasHint);
  showWebLoginGate('Đã đăng xuất thiết bị này.', false, hasHint);
  detectLoginGateSwarmState(lastLoginSession ? { ...lastLoginSession, isLocal: false } : null);
});

// Trusted Devices Actions
window.revokeTrustedDevice = async function (deviceId, name) {
  if (!confirm(`Xóa quyền truy cập của thiết bị "${name}"?\nTrình duyệt này sẽ phải nhập lại mật khẩu mới vào được.`)) return;
  const res = await fetch(`/api/auth/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`🗑️ Đã xóa quyền truy cập của "${name}"!`);
  lastSecurityFp = '';
  fetchMesh();
};

window.renameTrustedDevice = async function (deviceId, currentName) {
  const name = prompt('Đặt tên mới cho thiết bị này:', currentName);
  if (!name || !name.trim() || name.trim() === currentName) return;
  const res = await fetch('/api/auth/devices/rename', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId, name: name.trim() })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`✅ Đã đổi tên thiết bị thành "${name.trim()}"`);
  lastSecurityFp = '';
  fetchMesh();
};

document.getElementById('btn-revoke-other-devices')?.addEventListener('click', async () => {
  if (!confirm('Thu hồi quyền truy cập của TẤT CẢ thiết bị khác (chỉ giữ lại thiết bị hiện tại)?')) return;
  const res = await fetch('/api/auth/devices/revoke-others', { method: 'POST' });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`🧹 Đã xóa ${data.removedCount || 0} thiết bị khác!`);
  lastSecurityFp = '';
  fetchMesh();
});

document.getElementById('input-web-pw-hint')?.addEventListener('input', (e) => {
  e.target.dataset.touched = '1';
});

document.getElementById('btn-save-pw-hint-only')?.addEventListener('click', async () => {
  const hint = document.getElementById('input-web-pw-hint')?.value.trim() || '';
  const res = await fetch('/api/auth/update-hint', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hint })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  delete document.getElementById('input-web-pw-hint').dataset.touched;
  loginHasHint = Boolean(data.hint);
  showToast(data.hint ? '💡 Đã lưu thanh gợi ý mật khẩu!' : '🧹 Đã xóa gợi ý mật khẩu.');
  fetchMesh();
});

// Change Web Password Form (requires old password once password exists!)
document.getElementById('change-web-password-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const oldPassword = document.getElementById('input-old-web-pw').value;
  const newPassword = document.getElementById('input-new-web-pw').value;
  const confirmPassword = document.getElementById('input-confirm-web-pw').value;
  const hint = document.getElementById('input-web-pw-hint')?.value.trim() ?? '';
  const revokeOthers = document.getElementById('chk-revoke-on-pw-change').checked;

  if (newPassword.length < 6) {
    return showToast('❌ Mật khẩu mới phải có tối thiểu 6 ký tự.');
  }
  if (newPassword !== confirmPassword) {
    return showToast('❌ Xác nhận mật khẩu mới không khớp!');
  }

  const btn = document.getElementById('btn-change-web-pw');
  btn.disabled = true;
  try {
    const res = await fetch('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPassword, newPassword, hint, revokeOthers })
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error}`);
    document.getElementById('input-old-web-pw').value = '';
    document.getElementById('input-new-web-pw').value = '';
    document.getElementById('input-confirm-web-pw').value = '';
    delete document.getElementById('input-web-pw-hint').dataset.touched;
    loginHasHint = Boolean(data.hint);
    showToast(`🔐 Đổi mật khẩu thành công!${data.revokedCount ? ` (Đã đăng xuất ${data.revokedCount} thiết bị khác)` : ''}`);
    lastSecurityFp = '';
    fetchMesh();
  } finally {
    btn.disabled = false;
  }
});

// ANTI-AI LOCALHOST-ONLY PASSWORD RESET (Step 1: Pop OS Desktop Confirmation Dialog)
document.getElementById('btn-request-human-reset')?.addEventListener('click', async () => {
  const btn = document.getElementById('btn-request-human-reset');
  btn.disabled = true;
  try {
    // Ensure we have a fresh localhost browser UI nonce
    if (!localUiNonce) {
      const sRes = await fetch('/api/auth/session');
      const sData = await sRes.json();
      localUiNonce = sData.localUiNonce || null;
    }
    const res = await fetch('/api/auth/localhost-reset/request', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-TunLink-Ui-Nonce': localUiNonce || ''
      },
      body: '{}'
    });
    const data = await res.json();
    if (!res.ok) {
      return showToast(`❌ ${data.error || 'Không mở được cửa sổ xác nhận.'}`);
    }
    activeHumanResetChallengeId = data.challengeId;
    document.getElementById('localhost-reset-confirm-form')?.classList.remove('hidden');
    document.getElementById('input-human-reset-code').value = '';
    document.getElementById('input-human-reset-hint').value = meshData?.webAuth?.passwordHint || '';
    document.getElementById('input-human-reset-code')?.focus();

    let remain = Number(data.expiresInSec) || 90;
    const cdEl = document.getElementById('human-reset-countdown');
    clearInterval(humanResetTimer);
    if (cdEl) cdEl.textContent = `⏳ Đã bật cửa sổ trên màn hình máy tính! Hết hạn sau ${remain}s`;
    humanResetTimer = setInterval(() => {
      remain -= 1;
      if (remain <= 0) {
        clearInterval(humanResetTimer);
        activeHumanResetChallengeId = null;
        if (cdEl) cdEl.textContent = '⌛ Mã xác nhận đã hết hạn — bấm nút bên trái để lấy mã mới.';
      } else if (cdEl) {
        cdEl.textContent = `⏳ Nhập mã từ cửa sổ màn hình (còn ${remain}s)`;
      }
    }, 1000);
    showToast('🪟 Đã bật cửa sổ xác nhận trên màn hình máy tính! Nhập mã 1 lần để đặt mật khẩu mới.');
  } finally {
    btn.disabled = false;
  }
});

// ANTI-AI LOCALHOST-ONLY PASSWORD RESET (Step 2: Confirm 1-time code & save new password without old password)
document.getElementById('localhost-reset-confirm-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!activeHumanResetChallengeId) {
    return showToast('❌ Chưa có mã xác nhận hợp lệ. Hãy bấm "🪟 Hiện mã xác nhận trên màn hình máy tính" trước.');
  }
  const humanCode = document.getElementById('input-human-reset-code').value.trim();
  const newPassword = document.getElementById('input-human-reset-pw').value;
  const pw2 = document.getElementById('input-human-reset-pw2').value;
  const hint = document.getElementById('input-human-reset-hint').value.trim();
  const revokeOthers = document.getElementById('chk-human-reset-revoke').checked;

  if (newPassword.length < 6) return showToast('❌ Mật khẩu mới phải có tối thiểu 6 ký tự.');
  if (newPassword !== pw2) return showToast('❌ Xác nhận mật khẩu mới không khớp!');

  const btn = document.getElementById('btn-confirm-human-reset');
  btn.disabled = true;
  try {
    const res = await fetch('/api/auth/localhost-reset/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challengeId: activeHumanResetChallengeId,
        humanCode,
        newPassword,
        hint,
        revokeOthers
      })
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error}`);

    clearInterval(humanResetTimer);
    activeHumanResetChallengeId = null;
    document.getElementById('localhost-reset-confirm-form')?.classList.add('hidden');
    document.getElementById('human-reset-countdown').textContent = '';
    document.getElementById('input-human-reset-code').value = '';
    document.getElementById('input-human-reset-pw').value = '';
    document.getElementById('input-human-reset-pw2').value = '';
    delete document.getElementById('input-web-pw-hint').dataset.touched;
    loginHasHint = Boolean(data.hint);
    showToast(`🛡️ Đã đặt lại mật khẩu mới thành công trên Localhost!${data.revokedCount ? ` (Đã đăng xuất ${data.revokedCount} thiết bị khác)` : ''}`);
    lastSecurityFp = '';
    fetchMesh();
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('btn-copy-init-pw')?.addEventListener('click', async () => {
  const pw = meshData?.webAuth?.initialPasswordHint;
  if (!pw) return;
  const ok = await window.tunlinkCopyText(pw);
  showToast(ok ? '📋 Đã copy mật khẩu khởi tạo!' : '⚠️ Không thể copy mật khẩu.');
});

function renderTotpRecoveryCodes(codes = []) {
  lastTotpRecoveryCodes = Array.isArray(codes) ? codes : [];
  const box = document.getElementById('sec-2fa-recovery-box');
  const grid = document.getElementById('sec-2fa-recovery-grid');
  if (!box || !grid) return;
  if (!lastTotpRecoveryCodes.length) {
    box.classList.add('hidden');
    grid.innerHTML = '';
    return;
  }
  grid.innerHTML = lastTotpRecoveryCodes
    .map((c) => `<code style="padding:6px 8px;border-radius:6px;background:var(--panel);text-align:center;font-size:0.86rem;">${escapeHtml(c)}</code>`)
    .join('');
  box.classList.remove('hidden');
}

document.getElementById('btn-2fa-start-setup')?.addEventListener('click', async () => {
  const btn = document.getElementById('btn-2fa-start-setup');
  btn.disabled = true;
  try {
    const res = await fetch('/api/auth/2fa/setup', { method: 'POST' });
    const data = await res.json();
    if (!res.ok || !data.ok) return showToast(`❌ ${data.error || 'Không thể khởi tạo 2FA'}`);
    const qrBox = document.getElementById('sec-2fa-qr-box');
    const secText = document.getElementById('sec-2fa-secret-text');
    const setupBox = document.getElementById('sec-2fa-setup-box');
    if (qrBox) {
      qrBox.innerHTML = window.TunLinkQR?.toSvg ? window.TunLinkQR.toSvg(data.otpauthUri, 190) : '';
    }
    if (secText) secText.textContent = data.secret || '';
    setupBox?.classList.remove('hidden');
    document.getElementById('input-2fa-setup-code')?.focus();
  } catch (err) {
    showToast(`❌ Lỗi khởi tạo 2FA: ${err.message}`);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('btn-2fa-copy-secret')?.addEventListener('click', async () => {
  const sec = document.getElementById('sec-2fa-secret-text')?.textContent?.trim();
  if (!sec) return;
  const ok = await window.tunlinkCopyText(sec);
  showToast(ok ? '📋 Đã copy khóa Secret 2FA!' : '⚠️ Không thể copy khóa Secret 2FA.');
});

document.getElementById('btn-2fa-cancel-setup')?.addEventListener('click', () => {
  document.getElementById('sec-2fa-setup-box')?.classList.add('hidden');
  const inp = document.getElementById('input-2fa-setup-code');
  if (inp) inp.value = '';
});

document.getElementById('btn-2fa-confirm-setup')?.addEventListener('click', async () => {
  const code = document.getElementById('input-2fa-setup-code')?.value.trim() || '';
  if (!code) return showToast('⚠️ Nhập mã 6 số từ ứng dụng Authenticator.');
  const btn = document.getElementById('btn-2fa-confirm-setup');
  btn.disabled = true;
  try {
    const res = await fetch('/api/auth/2fa/verify-setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) return showToast(`❌ ${data.error || 'Mã 2FA không đúng!'}`);
    document.getElementById('sec-2fa-setup-box')?.classList.add('hidden');
    const inp = document.getElementById('input-2fa-setup-code');
    if (inp) inp.value = '';
    renderTotpRecoveryCodes(data.recoveryCodes || []);
    showToast('🛡️ Đã bật xác thực 2 bước (2FA)! Hãy lưu lại 8 mã khôi phục.');
    lastSecurityFp = '';
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi xác nhận 2FA: ${err.message}`);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('btn-2fa-copy-recovery')?.addEventListener('click', async () => {
  if (!lastTotpRecoveryCodes.length) return;
  const ok = await window.tunlinkCopyText(lastTotpRecoveryCodes.join('\n'));
  showToast(ok ? '📋 Đã copy tất cả 8 mã khôi phục!' : '⚠️ Không thể copy mã khôi phục.');
});

document.getElementById('btn-2fa-download-recovery')?.addEventListener('click', () => {
  if (!lastTotpRecoveryCodes.length) return;
  const nodeName = String(meshData?.self?.nodeName || window.location.hostname || 'TunLink')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'TunLink';
  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const content = [
    '====================================================',
    '  TUNLINK 2FA - MÃ KHÔI PHỤC DỰ PHÒNG (RECOVERY CODES)',
    '====================================================',
    `Máy chủ   : ${meshData?.self?.nodeName || window.location.host}`,
    `Địa chỉ   : ${window.location.origin}`,
    `Ngày tạo  : ${now.toLocaleString('vi-VN')}`,
    '',
    'Lưu ý quan trọng:',
    '- Mỗi mã dưới đây CHỈ DÙNG ĐƯỢC 1 LẦN nếu bạn mất điện thoại / app Authenticator.',
    '- Hãy lưu file này ở nơi an toàn (Cloud Drive có mật khẩu, trình quản lý mật khẩu...).',
    '',
    ...lastTotpRecoveryCodes.map((c, idx) => `${idx + 1}. ${c}`),
    ''
  ].join('\r\n');
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tunlink-2fa-recovery-codes-${nodeName}-${dateStr}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('⬇️ Đã tải file 8 mã khôi phục (.txt)!');
});

document.getElementById('btn-2fa-regen-recovery')?.addEventListener('click', async () => {
  const password = document.getElementById('input-2fa-manage-pw')?.value || '';
  const code = document.getElementById('input-2fa-manage-code')?.value.trim() || '';
  if (!password || !code) {
    return showToast('⚠️ Nhập mật khẩu hiện tại và mã 2FA 6 số để tạo lại mã khôi phục.');
  }
  const btn = document.getElementById('btn-2fa-regen-recovery');
  btn.disabled = true;
  try {
    const res = await fetch('/api/auth/2fa/recovery-codes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, code })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) return showToast(`❌ ${data.error || 'Không thể tạo lại mã khôi phục'}`);
    renderTotpRecoveryCodes(data.recoveryCodes || []);
    showToast('🔄 Đã tạo 8 mã khôi phục mới (các mã cũ đã bị hủy).');
    lastSecurityFp = '';
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('btn-2fa-disable')?.addEventListener('click', async () => {
  const password = document.getElementById('input-2fa-manage-pw')?.value || '';
  const code = document.getElementById('input-2fa-manage-code')?.value.trim() || '';
  if (!password) return showToast('⚠️ Vui lòng nhập mật khẩu hiện tại để tắt 2FA.');
  if (!confirm('Tắt xác thực 2 bước (2FA)? Sau khi tắt, chỉ cần mật khẩu để đăng nhập.')) return;
  const btn = document.getElementById('btn-2fa-disable');
  btn.disabled = true;
  try {
    const res = await fetch('/api/auth/2fa/disable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, code })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) return showToast(`❌ ${data.error || 'Không thể tắt 2FA'}`);
    document.getElementById('input-2fa-manage-pw').value = '';
    document.getElementById('input-2fa-manage-code').value = '';
    renderTotpRecoveryCodes([]);
    showToast('🔓 Đã tắt xác thực 2 bước (2FA).');
    lastSecurityFp = '';
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`);
  } finally {
    btn.disabled = false;
  }
});

// Swarm Invite Codes & Pairing Password Management (Security Tab)
let lastCreatedSecSwarmInvite = null;

async function loadSecSwarmInvites() {
  const listEl = document.getElementById('sec-invites-list');
  const pillEl = document.getElementById('sec-invite-count-pill');
  if (!listEl) return;
  try {
    const res = await fetch('/api/pair/invites');
    if (!res.ok) return;
    const data = await res.json();
    const invites = Array.isArray(data.invites) ? data.invites : [];
    const active = invites.filter((i) => !i.expired && (i.usedCount || 0) < (i.maxUses || 1));
    if (pillEl) {
      pillEl.textContent = `${active.length} mã đang mở`;
      pillEl.className = `pill ${active.length > 0 ? 'pill-ok' : 'pill-blue'}`;
    }
    if (invites.length === 0) {
      listEl.innerHTML = '<p class="muted small-text">Chưa có mã mời nào đang hoạt động. Bấm <strong>✨ Tạo mã mời mới</strong> ở trên để tạo mã cho máy mới.</p>';
      return;
    }
    const hubOrigin = meshData?.remote?.activePublicUrl || window.location.origin;
    listEl.innerHTML = invites
      .map((inv) => {
        const expStr = inv.expiresAt ? new Date(inv.expiresAt).toLocaleString('vi-VN') : '';
        const usesStr = `${inv.usedCount || 0}/${inv.maxUses || 1} lượt`;
        const statusPill = inv.expired
          ? '<span class="pill pill-off">Hết hạn</span>'
          : ((inv.usedCount || 0) >= (inv.maxUses || 1)
            ? '<span class="pill pill-idle">Đã dùng hết</span>'
            : '<span class="pill pill-ok">Còn hiệu lực</span>');
        return `
          <div class="device-row">
            <div class="device-info">
              <span class="device-icon">🎫</span>
              <div>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                  <strong>${escapeHtml(inv.label || 'Swarm Invite')}</strong>
                  ${statusPill}
                  <span class="tag">${escapeHtml(usesStr)}</span>
                </div>
                <div class="device-meta">
                  Mã: <code>${escapeHtml(inv.token)}</code> • Hết hạn: ${escapeHtml(expStr)}
                </div>
              </div>
            </div>
            <div class="btn-group">
              <button type="button" class="btn btn-xs btn-secondary" onclick="copySwarmInviteToken('${escapeJsAttr(inv.token)}')">📋 Mã</button>
              <button type="button" class="btn btn-xs btn-ghost" onclick="copySwarmInviteLink('${escapeJsAttr(inv.token)}', '${escapeJsAttr(hubOrigin)}')">🔗 Link</button>
              <button type="button" class="btn btn-xs btn-danger-xs" onclick="revokeSwarmInvite('${escapeJsAttr(inv.token)}')">🗑️ Thu hồi</button>
            </div>
          </div>
        `;
      })
      .join('');
  } catch {}
}

window.copySwarmInviteToken = async function (token) {
  if (!token) return;
  const ok = await window.tunlinkCopyText(token);
  showToast(ok ? '📋 Đã copy mã mời Swarm!' : '⚠️ Không thể copy mã mời.');
};

window.copySwarmInviteLink = async function (token, hubOrigin = '') {
  if (!token) return;
  const hub = hubOrigin || meshData?.remote?.activePublicUrl || window.location.origin;
  const link = `http://127.0.0.1:48788/join-swarm?hubUrl=${encodeURIComponent(hub)}&invite=${encodeURIComponent(token)}`;
  const ok = await window.tunlinkCopyText(link);
  showToast(ok ? '🔗 Đã copy link gia nhập Swarm (mở trên trình duyệt máy muốn nối)!' : '⚠️ Không thể copy link.');
};

window.revokeSwarmInvite = async function (token) {
  if (!token || !confirm('Thu hồi mã mời này?')) return;
  try {
    const res = await fetch('/api/pair/invite-revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token })
    });
    if (!res.ok) return showToast('❌ Không thu hồi được mã mời.');
    showToast('🗑️ Đã thu hồi mã mời Swarm.');
    loadSecSwarmInvites();
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`);
  }
};

document.getElementById('btn-sec-copy-pair-pw')?.addEventListener('click', async () => {
  const pw = meshData?.pairPassword || document.getElementById('sec-pair-password-code')?.textContent?.trim();
  if (!pw || pw === '---') return;
  const ok = await window.tunlinkCopyText(pw);
  showToast(ok ? '📋 Đã copy mã ghép đôi LAN!' : '⚠️ Không thể copy mã ghép đôi.');
});

document.getElementById('btn-sec-refresh-invites')?.addEventListener('click', loadSecSwarmInvites);

document.getElementById('btn-sec-create-invite')?.addEventListener('click', async () => {
  const label = document.getElementById('input-sec-invite-label')?.value.trim() || 'Swarm Member';
  const ttlMinutes = Number(document.getElementById('sel-sec-invite-ttl')?.value) || 20;
  const multiUse = Boolean(document.getElementById('chk-sec-invite-multi')?.checked);
  const btn = document.getElementById('btn-sec-create-invite');
  btn.disabled = true;
  try {
    const res = await fetch('/api/pair/invite-create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label, ttlMinutes, multiUse, maxUses: multiUse ? 25 : 1 })
    });
    const data = await res.json();
    if (!res.ok || !data.ok || !data.invite?.token) {
      return showToast(`❌ ${data.error || 'Không thể tạo mã mời Swarm'}`);
    }
    const token = data.invite.token;
    const hub = data.pubBase || meshData?.remote?.activePublicUrl || window.location.origin;
    const localJoinLink = `http://127.0.0.1:48788/join-swarm?hubUrl=${encodeURIComponent(hub)}&invite=${encodeURIComponent(token)}`;
    const cliShCmd = `curl -sSL "${hub}/join.sh?invite=${token}" | bash`;
    lastCreatedSecSwarmInvite = { token, localJoinLink, cliShCmd, joinUri: data.joinUri || '' };

    const box = document.getElementById('sec-invite-created-box');
    const tokEl = document.getElementById('sec-invite-token-text');
    const linkEl = document.getElementById('sec-invite-link-text');
    const cliEl = document.getElementById('sec-invite-cli-text');
    const qrEl = document.getElementById('sec-invite-qr-box');
    if (tokEl) tokEl.textContent = token;
    if (linkEl) linkEl.textContent = localJoinLink;
    if (cliEl) cliEl.textContent = cliShCmd;
    if (qrEl) qrEl.innerHTML = window.TunLinkQR?.toSvg ? window.TunLinkQR.toSvg(data.joinUri || localJoinLink, 150) : '';
    box?.classList.remove('hidden');
    showToast('✨ Đã tạo mã mời Swarm mới!');
    loadSecSwarmInvites();
  } catch (err) {
    showToast(`❌ Lỗi tạo mã mời: ${err.message}`);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('btn-sec-copy-invite-token')?.addEventListener('click', async () => {
  const tok = lastCreatedSecSwarmInvite?.token || document.getElementById('sec-invite-token-text')?.textContent?.trim();
  if (!tok) return;
  const ok = await window.tunlinkCopyText(tok);
  showToast(ok ? '📋 Đã copy mã mời Swarm!' : '⚠️ Không thể copy mã mời.');
});

document.getElementById('btn-sec-copy-invite-link')?.addEventListener('click', async () => {
  const link = lastCreatedSecSwarmInvite?.localJoinLink || document.getElementById('sec-invite-link-text')?.textContent?.trim();
  if (!link) return;
  const ok = await window.tunlinkCopyText(link);
  showToast(ok ? '🔗 Đã copy link gia nhập Swarm!' : '⚠️ Không thể copy link.');
});

document.getElementById('btn-sec-copy-invite-cli')?.addEventListener('click', async () => {
  const cmd = lastCreatedSecSwarmInvite?.cliShCmd || document.getElementById('sec-invite-cli-text')?.textContent?.trim();
  if (!cmd) return;
  const ok = await window.tunlinkCopyText(cmd);
  showToast(ok ? '📋 Đã copy lệnh Ubuntu/Mac!' : '⚠️ Không thể copy lệnh.');
});

window.assignMachineSlot = async function (nodeId, currentSlot) {
  const raw = prompt('Nhập số đường dẫn muốn gán cho máy này (1 - 99, vd: 1, 2, 3):', String(currentSlot || 1));
  if (!raw) return;
  const slot = Number(raw.trim());
  if (!Number.isInteger(slot) || slot < 1 || slot > 99) {
    return showToast('❌ Vui lòng nhập số nguyên từ 1 đến 99.');
  }
  const res = await fetch('/api/slots/assign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId, slot })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`✅ Đã gán máy vào đường dẫn /${slot}!`);
  lastSecurityFp = '';
  fetchMesh();
};

// Mobile Bottom Nav Switching
document.querySelectorAll('.mob-nav-btn[data-mob-view]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const view = btn.dataset.mobView;
    if (!view) return;
    document.querySelectorAll('.mob-nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
    if (view === 'fleet') {
      document.body.classList.remove('mob-view-workspace');
      document.body.classList.add('mob-view-fleet');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      switchWorkspaceTab(view);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });
});

document.getElementById('brand-home-link')?.addEventListener('click', (e) => {
  e.preventDefault();
  selectMachineSlot(null);
  if (typeof window.closeHomeMachineControl === 'function') {
    window.closeHomeMachineControl();
  }
  switchWorkspaceTab('tab-control');
  document.querySelectorAll('.mob-nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.mobView === 'tab-control'));
});

// Mobile Agent Download, QR Connect & Guide Modal
let currentMobileJoinUri = '';
let currentMobileApkUrl = '';

function setMobileApkQrSource(url, activeBtn = null) {
  if (!url) return;
  currentMobileApkUrl = url;
  const apkQrBox = document.getElementById('mobile-apk-qr-svg');
  const apkDlBtn = document.getElementById('mobile-apk-dl-btn');
  if (apkQrBox && window.TunLinkQR) {
    apkQrBox.innerHTML = window.TunLinkQR.toSvg(url, 168);
  }
  if (apkDlBtn) {
    apkDlBtn.href = url;
  }
  document.querySelectorAll('#mobile-apk-source-btns [data-apk-qr-url]').forEach((b) => {
    b.classList.toggle('active', b === activeBtn);
  });
}

async function generateMobileQrInvite() {
  const svgBox = document.getElementById('mobile-qr-svg');
  const apkQrBox = document.getElementById('mobile-apk-qr-svg');
  const apkBtnsEl = document.getElementById('mobile-apk-source-btns');
  const apkLinksEl = document.getElementById('mobile-apk-links');
  const apkDlBtn = document.getElementById('mobile-apk-dl-btn');
  const uriEl = document.getElementById('mobile-qr-uri');
  const metaEl = document.getElementById('mobile-qr-meta');
  const multiUse = Boolean(document.getElementById('chk-mobile-qr-multi')?.checked);
  if (svgBox) svgBox.innerHTML = 'Đang tạo mã QR...';
  try {
    const res = await fetch('/api/pair/invite-create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttlMinutes: 30, multiUse, maxUses: multiUse ? 25 : 1 })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Không tạo được mã mời.');
    currentMobileJoinUri = data.joinUri || '';
    const ghApkUrl = data.apkGithubUrl || 'https://github.com/tungstalker/tunlink/releases/download/mobile-latest/tunlink-agent.apk';
    const ghRelUrl = data.apkGithubReleasesUrl || 'https://github.com/tungstalker/tunlink/releases';
    const domainOrOriginApk = data.apkPublicUrl || `${window.location.origin}/tunlink-agent.apk`;
    const bestApkUrl = data.apkAvailable
      ? (data.apkPublicUrl || data.apkLanUrl || domainOrOriginApk)
      : ghApkUrl;
    currentMobileApkUrl = bestApkUrl;

    if (uriEl) uriEl.value = currentMobileJoinUri;
    if (svgBox && window.TunLinkQR) {
      svgBox.innerHTML = window.TunLinkQR.toSvg(currentMobileJoinUri, 210);
    }
    if (apkQrBox && window.TunLinkQR) {
      apkQrBox.innerHTML = window.TunLinkQR.toSvg(bestApkUrl, 168);
    }
    if (apkDlBtn) {
      apkDlBtn.href = bestApkUrl;
    }

    if (apkBtnsEl) {
      const btnParts = [];
      const qrChoices = [];
      if (data.apkAvailable) {
        const crossOriginAttr = (u) => {
          try {
            return new URL(u, window.location.origin).origin !== window.location.origin
              ? 'target="_blank" rel="noopener"'
              : 'download="tunlink-agent.apk"';
          } catch {
            return 'target="_blank" rel="noopener"';
          }
        };
        btnParts.push(`<a href="/tunlink-agent.apk" download="tunlink-agent.apk" class="btn btn-primary btn-xs">⬇️ Tải từ Host này</a>`);
        if (data.apkLanUrl) {
          btnParts.push(`<a href="${escapeHtml(data.apkLanUrl)}" ${crossOriginAttr(data.apkLanUrl)} class="btn btn-success btn-xs">🏠 Tải từ Host Local (LAN)</a>`);
          qrChoices.push({ label: '📷 QR: Host Local', url: data.apkLanUrl });
        }
        if (data.apkPeerLanUrl && data.apkPeerLanUrl !== data.apkLanUrl) {
          btnParts.push(`<a href="${escapeHtml(data.apkPeerLanUrl)}" ${crossOriginAttr(data.apkPeerLanUrl)} class="btn btn-secondary btn-xs">⚡ Tải LAN (${escapeHtml(data.apkRelayedFrom || 'Peer')})</a>`);
          qrChoices.push({ label: `📷 QR: ${data.apkRelayedFrom || 'Peer'}`, url: data.apkPeerLanUrl });
        }
        if (data.apkPublicUrl) {
          btnParts.push(`<a href="${escapeHtml(data.apkPublicUrl)}" ${crossOriginAttr(data.apkPublicUrl)} class="btn btn-secondary btn-xs">🌐 Tải qua Domain / 4G</a>`);
          qrChoices.push({ label: '📷 QR: Domain', url: data.apkPublicUrl });
        }
      }
      btnParts.push(`<a href="${escapeHtml(ghApkUrl)}" target="_blank" rel="noopener" class="btn ${data.apkAvailable ? 'btn-secondary' : 'btn-primary'} btn-xs">🐙 Tải APK từ GitHub</a>`);
      btnParts.push(`<a href="${escapeHtml(ghRelUrl)}" target="_blank" rel="noopener" class="btn btn-ghost btn-xs">📦 GitHub Releases ↗</a>`);
      qrChoices.push({ label: '📷 QR: GitHub', url: ghApkUrl });

      for (const ch of qrChoices) {
        btnParts.push(`<button type="button" class="btn btn-ghost btn-xs" data-apk-qr-url="${escapeHtml(ch.url)}">${escapeHtml(ch.label)}</button>`);
      }
      apkBtnsEl.innerHTML = btnParts.join('');
      apkBtnsEl.querySelectorAll('[data-apk-qr-url]').forEach((btn) => {
        if (btn.dataset.apkQrUrl === bestApkUrl) btn.classList.add('active');
        btn.addEventListener('click', () => setMobileApkQrSource(btn.dataset.apkQrUrl, btn));
      });
    }

    if (apkLinksEl) {
      const parts = [];
      if (data.apkAvailable) {
        const sizeTxt = data.apkSizeBytes ? `${(Number(data.apkSizeBytes) / (1024 * 1024)).toFixed(1)} MB` : '~8.5 MB';
        const verTxt = data.apkVersionName ? `v${escapeHtml(data.apkVersionName)} • ` : '';
        const srcTxt = data.apkRelayedFrom ? ` (Swarm: ${escapeHtml(data.apkRelayedFrom)})` : '';
        parts.push(`✅ <strong>${verTxt}${sizeTxt}</strong>${srcTxt}`);
        if (data.apkPublicUrl) {
          parts.push(`🌐 Internet/4G: <a href="${escapeHtml(data.apkPublicUrl)}" target="_blank">${escapeHtml(data.apkPublicUrl)}</a>`);
        }
        if (data.apkLanUrl) {
          parts.push(`🏠 Wi-Fi LAN: <a href="${escapeHtml(data.apkLanUrl)}" target="_blank">${escapeHtml(data.apkLanUrl)}</a>`);
        }
        if (data.apkPeerLanUrl && data.apkPeerLanUrl !== data.apkLanUrl) {
          parts.push(`⚡ Peer LAN: <a href="${escapeHtml(data.apkPeerLanUrl)}" target="_blank">${escapeHtml(data.apkPeerLanUrl)}</a>`);
        }
      } else {
        parts.push('<span style="color:var(--warn-ink);">Host này chưa lưu file APK — mã QR mặc định trỏ tới GitHub Release:</span>');
      }
      parts.push(`🐙 GitHub Release: <a href="${escapeHtml(ghApkUrl)}" target="_blank" rel="noopener">${escapeHtml(ghApkUrl)}</a>`);
      apkLinksEl.innerHTML = parts.join('<br/>');
    }
    if (metaEl) {
      const exp = new Date(data.invite.expiresAt).toLocaleTimeString('vi-VN');
      metaEl.textContent = `Hết hạn lúc ${exp} • ${multiUse ? 'Tối đa 25 máy' : 'Dùng 1 lần'} • LAN: ${data.lanBase}${data.pubBase ? ` • Domain: ${data.pubBase}` : ''}`;
    }
  } catch (err) {
    if (svgBox) svgBox.innerHTML = `<span style="color:var(--danger-ink);">${escapeHtml(err.message)}</span>`;
  }
}

function openMobileAppModal() {
  window.closeMobileMenuDrawer?.();
  document.getElementById('mobile-qr-modal')?.classList.remove('hidden');
  generateMobileQrInvite();
}

document.getElementById('btn-menu-mobile-app')?.addEventListener('click', openMobileAppModal);
document.getElementById('btn-sidebar-mobile-app')?.addEventListener('click', openMobileAppModal);
document.getElementById('btn-open-mobile-qr')?.addEventListener('click', openMobileAppModal);
document.getElementById('btn-mobile-qr-close')?.addEventListener('click', () => {
  document.getElementById('mobile-qr-modal')?.classList.add('hidden');
});
document.getElementById('mobile-qr-modal')?.addEventListener('click', (e) => {
  if (e.target?.id === 'mobile-qr-modal') {
    document.getElementById('mobile-qr-modal')?.classList.add('hidden');
  }
});
document.getElementById('btn-mobile-qr-regen')?.addEventListener('click', generateMobileQrInvite);
document.getElementById('chk-mobile-qr-multi')?.addEventListener('change', generateMobileQrInvite);
document.getElementById('btn-mobile-qr-copy')?.addEventListener('click', async () => {
  if (!currentMobileJoinUri) return;
  const ok = await window.tunlinkCopyText(currentMobileJoinUri);
  showToast(ok ? '📋 Đã copy Link kết nối TunLink Mobile!' : '⚠️ Không thể copy link.');
});
document.getElementById('btn-mobile-apk-copy')?.addEventListener('click', async () => {
  if (!currentMobileApkUrl) return;
  const ok = await window.tunlinkCopyText(currentMobileApkUrl);
  showToast(ok ? `📋 Đã copy link tải APK: ${currentMobileApkUrl}` : '⚠️ Không thể copy link tải APK.');
});

function detectClientOs() {
  const ua = String(navigator.userAgent || '').toLowerCase();
  const plat = String(navigator.platform || '').toLowerCase();
  if (ua.includes('android')) return 'android';
  if (ua.includes('windows') || plat.startsWith('win')) return 'windows';
  if (ua.includes('mac os') || plat.includes('mac')) return 'macos';
  if (ua.includes('linux') || plat.includes('linux')) return 'linux';
  return 'windows';
}

function openSoftwareDownloadModal() {
  window.closeMobileMenuDrawer?.();
  const modal = document.getElementById('software-download-modal');
  if (!modal) return;
  const osKey = detectClientOs();
  const labels = {
    windows: '🪟 Windows — Bấm "Tải TunLink-Setup.exe (Bộ cài App Desktop Windows)" bên dưới',
    linux: '🐧 Ubuntu / Linux — Tải App Ubuntu (.deb) hoặc copy lệnh 1 dòng bên dưới để cài App Desktop',
    macos: '🍎 macOS — Tải TunLink.dmg (Universal) hoặc copy lệnh 1 dòng bên dưới để cài TunLink.app',
    android: '📱 Android — Bấm "Mở QR & Tải APK Android" bên dưới'
  };
  const banner = document.getElementById('sw-dl-os-detected');
  if (banner) {
    banner.textContent = `✨ Hệ điều hành máy hiện tại: ${labels[osKey] || labels.windows}`;
  }
  const permaEl = document.getElementById('sw-dl-permalink-url');
  if (permaEl) {
    permaEl.textContent = `${window.location.origin}/download`;
  }
  const linuxCmdEl = document.getElementById('sw-dl-linux-cmd');
  if (linuxCmdEl) {
    linuxCmdEl.textContent = `curl -fsSL ${window.location.origin}/download/linux | bash`;
  }
  const macCmdEl = document.getElementById('sw-dl-mac-cmd');
  if (macCmdEl) {
    macCmdEl.textContent = `curl -fsSL ${window.location.origin}/download/macos | bash`;
  }
  modal.querySelectorAll('.sw-dl-card[data-sw-os]').forEach((card) => {
    const match = card.dataset.swOs === osKey;
    card.classList.toggle('is-recommended', match);
    const badge = card.querySelector('.sw-dl-rec-badge');
    if (badge) badge.classList.toggle('hidden', !match);
  });
  modal.classList.remove('hidden');
  fetch('/api/download/installers', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((cat) => {
      const statusEl = document.getElementById('sw-dl-host-sync-status');
      if (!statusEl || !cat?.ok) return;
      const verTag = cat.desktopVersion ? `v${cat.desktopVersion}` : `v${cat.appVersion || ''}`;
      statusEl.textContent = `📦 Host "${cat.hostNodeName || 'Host'}" đang lưu sẵn ${cat.hostReadyCount}/${cat.totalCount} bộ cài (${verTag}) — bạn có thể chọn tải từ 🏠 Host hoặc 🐙 GitHub.`;
    })
    .catch(() => {});
}

function closeSoftwareDownloadModal() {
  document.getElementById('software-download-modal')?.classList.add('hidden');
}

window.openSoftwareDownloadModal = openSoftwareDownloadModal;

async function triggerRealInstallerDownload(fullUrl, fileName, triggerEl = null) {
  if (window.__TUNLINK_DESKTOP__?.downloadFile) {
    window.__TUNLINK_DESKTOP__.downloadFile(fullUrl, fileName);
    showToast(`⬇️ Đang tải ${fileName} vào thư mục Downloads...`);
    return;
  }
  const parsedUrl = new URL(fullUrl, window.location.origin);
  const isCrossOrigin = parsedUrl.origin !== window.location.origin;
  const isMobileBrowser = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
  const isApkDownload = /\.apk($|\?)/i.test(parsedUrl.pathname) || parsedUrl.pathname.endsWith('/api/mobile/apk');
  const isGithubSource = parsedUrl.searchParams.get('source') === 'github';
  if (isCrossOrigin || isMobileBrowser || isApkDownload || isGithubSource) {
    showToast(`⬇️ Trình duyệt đang tải ${fileName} — kiểm tra thanh thông báo / thư mục Downloads.`);
    window.location.assign(parsedUrl.href);
    return;
  }
  if (triggerEl?.dataset?.downloading === '1') return;
  const origHtml = triggerEl ? triggerEl.innerHTML : '';
  if (triggerEl) {
    triggerEl.dataset.downloading = '1';
    triggerEl.textContent = '⏳ Đang tải...';
  }
  showToast(`⬇️ Đang tải ${fileName}...`);
  try {
    const res = await fetch(fullUrl, { cache: 'no-store', credentials: 'same-origin' });
    if (!res.ok) {
      let errMsg = `HTTP ${res.status}`;
      try {
        const errJson = await res.json();
        if (errJson?.error) errMsg = errJson.error;
      } catch {}
      showToast(`❌ ${errMsg}`);
      return;
    }
    const blob = await res.blob();
    if (!blob || blob.size === 0) throw new Error('File rỗng');
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = fileName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
    const kb = Math.max(1, Math.round(blob.size / 1024));
    showToast(`✅ Đã tải xong ${fileName} (${kb} KB)!`);
  } catch {
    showToast(`⚠️ Đang chuyển hướng tải trực tiếp ${fileName}...`);
    window.location.assign(fullUrl);
  } finally {
    if (triggerEl) {
      delete triggerEl.dataset.downloading;
      if (origHtml) triggerEl.innerHTML = origHtml;
    }
  }
}
window.triggerRealInstallerDownload = triggerRealInstallerDownload;

function handleNativeOrBrowserDownloadClick(e) {
  const dlLink = e.target?.closest?.('a[href*="/download/"], a[href*="/api/mobile/apk"], a[href*="/tunlink-agent.apk"]');
  if (!dlLink) return;
  const rawHref = dlLink.getAttribute('href') || '';
  if (!rawHref || rawHref === '/download' || rawHref === '/download/') return;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const parsedUrl = new URL(rawHref, window.location.origin);
  const fallbackName = rawHref.endsWith('/windows')
    ? 'TunLink-Setup.exe'
    : (rawHref.endsWith('/desktop')
      ? 'TunLink-Desktop.exe'
      : (rawHref.endsWith('/linux-deb')
        ? 'TunLink-Desktop-amd64.deb'
        : (rawHref.endsWith('/macos-dmg')
          ? 'TunLink-Desktop-macos-universal.dmg'
          : (parsedUrl.pathname.split('/').pop() || 'TunLink'))));
  const fileName = dlLink.getAttribute('download') || fallbackName;
  if (window.__TUNLINK_DESKTOP__?.downloadFile) {
    e.preventDefault();
    triggerRealInstallerDownload(parsedUrl.href, fileName, dlLink);
    return;
  }
  const isCrossOrigin = parsedUrl.origin !== window.location.origin;
  const isMobileBrowser = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
  const isApkDownload = /\.apk($|\?)/i.test(parsedUrl.pathname) || parsedUrl.pathname.endsWith('/api/mobile/apk');
  const isGithubSource = parsedUrl.searchParams.get('source') === 'github';
  if (isCrossOrigin || isMobileBrowser || isApkDownload || isGithubSource) {
    showToast(`⬇️ Trình duyệt đang tải ${fileName} — kiểm tra thanh thông báo / thư mục Downloads.`);
    return;
  }
  e.preventDefault();
  triggerRealInstallerDownload(parsedUrl.href, fileName, dlLink);
}

function initGlobalModalClickHardening() {
  if (window.__tunlinkModalHardeningBound) return;
  window.__tunlinkModalHardeningBound = true;

  let backdropDownTarget = null;
  let pendingTick = null;

  document.addEventListener('pointerdown', (e) => {
    const t = e.target;
    if (t?.classList?.contains('editor-modal') || t?.classList?.contains('modal-backdrop')) {
      backdropDownTarget = t;
    } else {
      backdropDownTarget = null;
    }

    if (e.button !== 0) return;
    if (t?.closest?.('button, a, select, textarea')) return;
    if (t?.tagName === 'INPUT' && t.type !== 'checkbox' && t.type !== 'radio') return;

    const label = t?.closest?.('label');
    const inp = (t?.tagName === 'INPUT' && (t.type === 'checkbox' || t.type === 'radio'))
      ? t
      : label?.querySelector?.('input[type="checkbox"], input[type="radio"]');
    if (!inp || inp.disabled) return;

    const tick = {
      inp,
      label,
      beforeChecked: Boolean(inp.checked),
      sawNativeChange: false,
      x: e.clientX,
      y: e.clientY
    };
    inp.addEventListener('change', () => { tick.sawNativeChange = true; }, { once: true });
    pendingTick = tick;
  }, true);

  document.addEventListener('pointerup', (e) => {
    const snap = pendingTick;
    pendingTick = null;
    if (!snap) return;
    if (e.button !== 0) return;
    if (Math.hypot(e.clientX - snap.x, e.clientY - snap.y) > 24) return;
    const t = e.target;
    if (t?.closest?.('button, a, select, textarea')) return;
    const sameTarget = t === snap.inp || (snap.label && t?.closest?.('label') === snap.label);
    if (!sameTarget || snap.inp.disabled) return;

    setTimeout(() => {
      if (snap.sawNativeChange) return;
      if (snap.inp.type === 'radio') {
        if (!snap.beforeChecked && !snap.inp.checked) {
          snap.inp.checked = true;
          snap.inp.dispatchEvent(new Event('input', { bubbles: true }));
          snap.inp.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else if (snap.inp.checked === snap.beforeChecked) {
        snap.inp.checked = !snap.beforeChecked;
        snap.inp.dispatchEvent(new Event('input', { bubbles: true }));
        snap.inp.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, 30);
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key !== ' ' && e.code !== 'Space') return;
    const el = document.activeElement;
    if (!el || el.tagName !== 'INPUT' || (el.type !== 'checkbox' && el.type !== 'radio') || el.disabled) return;
    const before = Boolean(el.checked);
    let sawChange = false;
    el.addEventListener('change', () => { sawChange = true; }, { once: true });
    setTimeout(() => {
      if (sawChange) return;
      if (el.type === 'radio') {
        if (!before && !el.checked) {
          el.checked = true;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else if (el.checked === before) {
        el.checked = !before;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, 30);
  }, true);

  document.addEventListener('click', (e) => {
    const t = e.target;
    if ((t?.classList?.contains('editor-modal') || t?.classList?.contains('modal-backdrop')) && backdropDownTarget !== t) {
      e.stopImmediatePropagation();
      e.preventDefault();
      backdropDownTarget = null;
      return;
    }
    backdropDownTarget = null;
    const dlMenuLink = t?.closest?.('#btn-sidebar-download-sw, a[href="/download"]');
    if (
      dlMenuLink &&
      dlMenuLink.getAttribute('target') !== '_blank' &&
      !e.defaultPrevented &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.shiftKey &&
      !e.altKey &&
      e.button === 0
    ) {
      e.preventDefault();
      e.stopPropagation();
      window.location.assign('/download');
      return;
    }
    handleNativeOrBrowserDownloadClick(e);
  }, true);
}

document.addEventListener('click', (e) => {
  if (e.target?.closest?.('#btn-home-download-sw')) {
    openSoftwareDownloadModal();
  }
});
document.getElementById('btn-sw-copy-permalink')?.addEventListener('click', async () => {
  const txt = document.getElementById('sw-dl-permalink-url')?.textContent?.trim();
  if (!txt) return;
  const ok = await window.tunlinkCopyText(txt);
  showToast(ok ? `📋 Đã copy Permalink: ${txt}` : '⚠️ Không thể copy Permalink.');
});
document.getElementById('btn-sw-dl-close')?.addEventListener('click', closeSoftwareDownloadModal);
document.getElementById('software-download-modal')?.addEventListener('click', (e) => {
  if (e.target?.id === 'software-download-modal') closeSoftwareDownloadModal();
});
document.getElementById('risk-warning-modal')?.addEventListener('click', (e) => {
  if (e.target?.id === 'risk-warning-modal') {
    pendingRiskItem = null;
    e.currentTarget.classList.add('hidden');
  }
});
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const swModal = document.getElementById('software-download-modal');
  const dlModal = document.getElementById('download-tunlink-modal');
  const qrModal = document.getElementById('mobile-qr-modal');
  const modPickerModal = document.getElementById('module-picker-modal');
  const joinSwarmModal = document.getElementById('join-swarm-modal');
  const rdpModal = document.getElementById('rdp-modal');
  const cdModal = document.getElementById('crossdesk-modal');
  const keypadModal = document.getElementById('pair-keypad-modal');
  const editorModal = document.getElementById('editor-modal');
  const remoteModal = document.getElementById('remote-modal');
  const riskModal = document.getElementById('risk-warning-modal');
  const swarmMenu = document.getElementById('header-swarm-menu');
  if (swModal && !swModal.classList.contains('hidden')) closeSoftwareDownloadModal();
  if (dlModal && !dlModal.classList.contains('hidden')) closeDownloadTunLinkModal();
  if (qrModal && !qrModal.classList.contains('hidden')) qrModal.classList.add('hidden');
  if (modPickerModal && !modPickerModal.classList.contains('hidden')) closeModulePickerModal();
  if (joinSwarmModal && !joinSwarmModal.classList.contains('hidden')) closeJoinSwarmModal();
  if (rdpModal && !rdpModal.classList.contains('hidden')) rdpModal.classList.add('hidden');
  if (cdModal && !cdModal.classList.contains('hidden')) cdModal.classList.add('hidden');
  if (keypadModal && !keypadModal.classList.contains('hidden')) closePairKeypadModal();
  if (editorModal && !editorModal.classList.contains('hidden')) editorModal.classList.add('hidden');
  if (remoteModal && !remoteModal.classList.contains('hidden')) closeRemoteDesktop();
  if (riskModal && !riskModal.classList.contains('hidden')) {
    pendingRiskItem = null;
    riskModal.classList.add('hidden');
  }
  if (swarmMenu && !swarmMenu.classList.contains('hidden')) swarmMenu.classList.add('hidden');
}, true);
document.getElementById('btn-sw-copy-linux')?.addEventListener('click', async () => {
  const txt = document.getElementById('sw-dl-linux-cmd')?.textContent?.trim();
  if (!txt) return;
  const ok = await window.tunlinkCopyText(txt);
  showToast(ok ? '📋 Đã copy lệnh cài đặt TunLink cho Ubuntu/Linux!' : '⚠️ Không thể copy lệnh.');
});
document.getElementById('btn-sw-copy-mac')?.addEventListener('click', async () => {
  const txt = document.getElementById('sw-dl-mac-cmd')?.textContent?.trim();
  if (!txt) return;
  const ok = await window.tunlinkCopyText(txt);
  showToast(ok ? '📋 Đã copy lệnh cài đặt TunLink cho macOS!' : '⚠️ Không thể copy lệnh.');
});
document.getElementById('btn-sw-open-mobile-apk')?.addEventListener('click', () => {
  closeSoftwareDownloadModal();
  openMobileAppModal();
});

document.getElementById('btn-detail-software')?.addEventListener('click', () => {
  const box = document.getElementById('machine-software-box');
  if (box) {
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    box.classList.add('card-highlight-pulse');
    setTimeout(() => box.classList.remove('card-highlight-pulse'), 1500);
  }
  loadMachineSoftware();
});

// =========================================================
// EXTERNAL API POOL, CLI ROTATION & MULTI-ACCOUNT MANAGER
// =========================================================
const AP_PROVIDER_DEFAULTS = {
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  anthropic: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-20250514' },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash' },
  grok: { baseUrl: 'https://api.x.ai/v1', model: 'grok-3-mini' },
  kimi: { baseUrl: 'https://api.moonshot.ai/v1', model: 'kimi-k2-0711-preview' },
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'google/gemini-2.5-flash:free' },
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  qwen: { baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  zhipu: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-plus' },
  cerebras: { baseUrl: 'https://api.cerebras.ai/v1', model: 'llama-3.3-70b' },
  fireworks: { baseUrl: 'https://api.fireworks.ai/inference/v1', model: 'accounts/fireworks/models/deepseek-v3' },
  together: { baseUrl: 'https://api.together.xyz/v1', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
  mistral: { baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-large-latest' },
  perplexity: { baseUrl: 'https://api.perplexity.ai', model: 'sonar-pro' },
  huggingface: { baseUrl: 'https://router.huggingface.co/v1', model: 'Qwen/Qwen2.5-72B-Instruct' },
  custom: { baseUrl: '', model: '' }
};

function syncProviderPresetFields() {
  const sel = document.getElementById('ap-provider-type');
  const urlEl = document.getElementById('ap-provider-baseurl');
  const modEl = document.getElementById('ap-provider-model');
  if (!sel || !urlEl || !modEl) return;
  const def = AP_PROVIDER_DEFAULTS[sel.value] || AP_PROVIDER_DEFAULTS.custom;
  if (def.baseUrl) urlEl.value = def.baseUrl;
  if (def.model) modEl.value = def.model;
}
document.getElementById('ap-provider-type')?.addEventListener('change', syncProviderPresetFields);
syncProviderPresetFields();

const AP_PROVIDER_LABELS = {
  openai: '🤖 OpenAI',
  anthropic: '🟠 Claude API',
  gemini: '✨ Gemini API',
  grok: '⚡ Grok',
  kimi: '🌙 Kimi / Kiwi',
  deepseek: '🐋 DeepSeek',
  openrouter: '🧭 OpenRouter',
  groq: '⚡ Groq',
  qwen: '🟣 Qwen',
  zhipu: '🧠 Zhipu GLM',
  cerebras: '⚡ Cerebras',
  fireworks: '🔥 Fireworks',
  together: '🤝 Together',
  mistral: '🌊 Mistral',
  perplexity: '🔍 Perplexity',
  huggingface: '🤗 Hugging Face',
  custom: '⚙️ Custom API'
};

const AP_CLI_ENGINE_OPTIONS = [
  { value: 'auto', label: '🤖 Tự động không trùng' },
  { value: 'agy', label: '⚡ Antigravity (agy)' },
  { value: 'gemini', label: '✨ Gemini CLI' },
  { value: 'claude', label: '🟠 Claude Code' },
  { value: 'codex', label: '🟢 Codex CLI' },
  { value: 'opencode', label: '💻 OpenCode' }
];

const AP_CLI_ENGINE_LABELS = {
  auto: '🤖 Tự động không trùng',
  agy: '⚡ Antigravity (agy)',
  gemini: '✨ Gemini CLI',
  claude: '🟠 Claude Code',
  codex: '🟢 Codex CLI',
  opencode: '💻 OpenCode'
};

function workerPlatformIcon(platform) {
  if (platform === 'win32') return '💻';
  if (platform === 'linux') return '🐧';
  if (platform === 'darwin') return '🍎';
  if (platform === 'android' || platform === 'ios') return '📱';
  return '🖥️';
}

function isDesktopWorkerNode(node) {
  if (!node) return false;
  const plat = String(node.platform || '').toLowerCase();
  if (plat === 'android' || plat === 'ios' || node.deviceType === 'mobile') return false;
  return true;
}

function formatRotateCountdown(nextRotateInMs, rotateAt) {
  let ms = typeof nextRotateInMs === 'number' && !Number.isNaN(nextRotateInMs) ? nextRotateInMs : null;
  if (ms === null && rotateAt) {
    const t = new Date(rotateAt).getTime();
    if (!Number.isNaN(t)) ms = t - Date.now();
  }
  if (ms === null) return '';
  if (ms <= 0) return '⏳ Đến hạn đổi';
  const totalMin = Math.max(1, Math.ceil(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0 && m > 0) return `⏳ Tự đổi sau ${h}g ${m}p`;
  if (h > 0) return `⏳ Tự đổi sau ${h}g`;
  return `⏳ Tự đổi sau ${m}p`;
}

function getKnownWorkerNodes(pool) {
  const byId = new Map();
  for (const n of meshData?.nodes || []) {
    if (!n?.nodeId) continue;
    byId.set(n.nodeId, {
      nodeId: n.nodeId,
      nodeName: n.nodeName || n.nodeId,
      platform: n.platform || '',
      online: Boolean(n.online),
      isSelf: Boolean(n.isSelf),
      deviceType: n.deviceType || ''
    });
  }
  for (const a of pool?.nodeAssignments || []) {
    if (!a?.nodeId) continue;
    if (!byId.has(a.nodeId)) {
      byId.set(a.nodeId, {
        nodeId: a.nodeId,
        nodeName: a.nodeName || a.nodeId,
        platform: a.platform || '',
        online: false,
        isSelf: false,
        deviceType: ''
      });
    }
  }
  return [...byId.values()];
}

function syncProviderNodeSelect(pool) {
  const workers = getKnownWorkerNodes(pool).filter((n) => isDesktopWorkerNode(n));
  const fp = workers.map((w) => `${w.nodeId}:${w.nodeName}:${w.platform}:${w.online}`).join('|');
  const syncTarget = (elId, defaultOptHtml) => {
    const sel = document.getElementById(elId);
    if (!sel || document.activeElement === sel) return;
    if (sel.dataset.nodesFp === fp) return;
    const prevVal = sel.value;
    sel.dataset.nodesFp = fp;
    sel.innerHTML = defaultOptHtml + workers.map((w) => {
      const icon = workerPlatformIcon(w.platform);
      const selfSuffix = w.isSelf ? ' (Máy này)' : (w.online ? '' : ' • Offline');
      return `<option value="${escapeHtml(w.nodeId)}">${icon} ${escapeHtml(w.nodeName)}${selfSuffix}</option>`;
    }).join('');
    if (prevVal && [...sel.options].some((o) => o.value === prevVal)) {
      sel.value = prevVal;
    }
  };
  syncTarget('ap-provider-node', `<option value="">🌐 Dùng chung &amp; Xoay vòng cả cụm</option>`);
  syncTarget('ap-web-node', `<option value="">🌐 Dùng chung cả cụm</option>`);
}

function renderProviderGroupsBar(pool) {
  const barEl = document.getElementById('ap-provider-groups-bar');
  if (!barEl) return;
  let groups = Array.isArray(pool.providerGroups) ? pool.providerGroups : [];
  if (groups.length === 0 && Array.isArray(pool.apiProviders) && pool.apiProviders.length > 0) {
    const map = new Map();
    for (const p of pool.apiProviders) {
      const key = p.provider || 'custom';
      const cur = map.get(key) || {
        provider: key,
        label: AP_PROVIDER_LABELS[key] || key,
        total: 0,
        active: 0,
        cooldown: 0,
        assignedNodes: []
      };
      cur.total += 1;
      if (p.enabled && !p.inCooldown) cur.active += 1;
      if (p.enabled && p.inCooldown) cur.cooldown += 1;
      if (p.assignedNodeId && !cur.assignedNodes.includes(p.assignedNodeId)) cur.assignedNodes.push(p.assignedNodeId);
      map.set(key, cur);
    }
    groups = [...map.values()];
  }
  if (groups.length === 0) {
    barEl.classList.add('hidden');
    barEl.innerHTML = '';
    return;
  }
  barEl.classList.remove('hidden');
  barEl.innerHTML = groups.map((g) => {
    const label = g.label || AP_PROVIDER_LABELS[g.provider] || g.provider;
    const statusCls = (g.active || 0) > 0 ? 'is-ready' : 'is-warn';
    const cdText = (g.cooldown || 0) > 0 ? `, ${g.cooldown} cooldown` : '';
    return `
      <span class="ap-group-chip ${statusCls}" title="${escapeHtml(label)}: ${g.total || 0} token (${g.active || 0} sẵn sàng${cdText})">
        <strong>${escapeHtml(label)}:</strong>
        <span>${g.total || 0} token (${g.active || 0} sẵn sàng${cdText})</span>
      </span>`;
  }).join('');
}

function renderWorkerAllocation(pool, force = false) {
  const wp = pool.workerPolicy || {};
  const setCheck = (id, val) => {
    const el = document.getElementById(id);
    if (el && (force || document.activeElement !== el)) el.checked = Boolean(val);
  };
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el && (force || document.activeElement !== el)) el.value = String(val);
  };

  setCheck('ap-wp-auto-gmail', wp.autoAssignGmail !== false);
  setCheck('ap-wp-exclusive-cli', wp.enforceExclusiveCliPerNode !== false);
  setCheck('ap-wp-auto-model', wp.autoRotateCliModels !== false);
  const rotateHrs = Number(wp.rotateIntervalHours) || 6;
  const rotSel = document.getElementById('ap-wp-rotate-hours');
  if (rotSel && (force || document.activeElement !== rotSel)) {
    if (![...rotSel.options].some((o) => Number(o.value) === rotateHrs)) {
      const opt = document.createElement('option');
      opt.value = String(rotateHrs);
      opt.textContent = `${rotateHrs} giờ`;
      rotSel.appendChild(opt);
    }
    rotSel.value = String(rotateHrs);
  }
  setVal('ap-wp-model-mode', wp.cliModelMode || 'auto_smart');

  // Merge nodeAssignments with desktop nodes from meshData.nodes
  const nodeInfoById = new Map();
  for (const n of meshData?.nodes || []) {
    if (n?.nodeId) nodeInfoById.set(n.nodeId, n);
  }
  const mergedWorkers = [];
  const seenIds = new Set();
  for (const a of pool.nodeAssignments || []) {
    if (!a?.nodeId) continue;
    const live = nodeInfoById.get(a.nodeId);
    seenIds.add(a.nodeId);
    mergedWorkers.push({
      ...a,
      nodeName: live?.nodeName || a.nodeName || a.nodeId,
      platform: live?.platform || a.platform || '',
      online: live ? Boolean(live.online) : Boolean(a.online),
      isSelf: Boolean(live?.isSelf)
    });
  }
  for (const n of meshData?.nodes || []) {
    if (!n?.nodeId || seenIds.has(n.nodeId) || !isDesktopWorkerNode(n)) continue;
    seenIds.add(n.nodeId);
    mergedWorkers.push({
      nodeId: n.nodeId,
      nodeName: n.nodeName || n.nodeId,
      platform: n.platform || '',
      online: Boolean(n.online),
      isSelf: Boolean(n.isSelf),
      dedicatedCli: 'auto',
      effectiveCli: '',
      accountId: '',
      accountEmail: '',
      rotationCount: 0,
      preferredApiProvider: '',
      nextRotateInMs: null,
      rotateAt: null
    });
  }

  const summaryPill = document.getElementById('ap-worker-summary-pill');
  if (summaryPill) {
    const onlineCount = mergedWorkers.filter((w) => w.online).length;
    summaryPill.textContent = `${mergedWorkers.length} máy (${onlineCount} online) • Xoay Gmail ${rotateHrs}g`;
    summaryPill.className = `pill ${onlineCount > 0 ? 'pill-ok' : 'pill-idle'}`;
  }

  // Render Per-Worker Assignment Matrix (skip while user interacts with a select inside)
  const matrixEl = document.getElementById('ap-worker-matrix');
  if (matrixEl && (force || !matrixEl.contains(document.activeElement))) {
    if (mergedWorkers.length === 0) {
      matrixEl.innerHTML = '<p class="muted small-text">Chưa phát hiện máy Worker nào trong cụm TunLink.</p>';
    } else {
      const cliAccounts = pool.cliAccounts || [];
      const providerGroups = Array.isArray(pool.providerGroups) ? pool.providerGroups : [];
      matrixEl.innerHTML = mergedWorkers.map((w) => {
        const icon = workerPlatformIcon(w.platform);
        const effCliKey = w.effectiveCli || (w.dedicatedCli && w.dedicatedCli !== 'auto' ? w.dedicatedCli : '');
        const effCliLabel = effCliKey ? (AP_CLI_ENGINE_LABELS[effCliKey] || effCliKey) : 'Chờ phân bổ CLI';
        const matchedAcc = w.accountId ? cliAccounts.find((a) => a.id === w.accountId) : null;
        const emailDisplay = w.accountEmail || matchedAcc?.accountEmail || matchedAcc?.label || '';
        const countdown = emailDisplay ? formatRotateCountdown(w.nextRotateInMs, w.rotateAt) : '';
        const rotCount = Number(w.rotationCount) || 0;

        const cliOptionsHtml = AP_CLI_ENGINE_OPTIONS.map((opt) =>
          `<option value="${opt.value}" ${(w.dedicatedCli || 'auto') === opt.value ? 'selected' : ''}>${opt.label}</option>`
        ).join('');

        const accOptionsHtml = `<option value="">🤖 Tự động</option>` + cliAccounts.map((acc) => {
          const emailText = acc.accountEmail || acc.label || acc.id;
          const leaseTag = acc.leasedToNodeName && acc.leasedToNodeId !== w.nodeId ? ` (đang ở ${acc.leasedToNodeName})` : '';
          const offTag = acc.enabled === false ? ' [Tạm ngưng]' : '';
          return `<option value="${escapeHtml(acc.id)}" ${w.accountId === acc.id ? 'selected' : ''}>${escapeHtml(emailText + leaseTag + offTag)}</option>`;
        }).join('');

        const groupMap = new Map();
        for (const g of providerGroups) {
          groupMap.set(g.provider, `${g.label || AP_PROVIDER_LABELS[g.provider] || g.provider} (${g.total || 0} token)`);
        }
        if (w.preferredApiProvider && !groupMap.has(w.preferredApiProvider)) {
          groupMap.set(w.preferredApiProvider, AP_PROVIDER_LABELS[w.preferredApiProvider] || w.preferredApiProvider);
        }
        const apiOptionsHtml = `<option value="">🌐 Tự động toàn kho API</option>` + [...groupMap.entries()].map(([prov, text]) =>
          `<option value="${escapeHtml(prov)}" ${w.preferredApiProvider === prov ? 'selected' : ''}>${escapeHtml(text)}</option>`
        ).join('');

        return `
          <div class="ap-worker-card ${w.online ? '' : 'is-offline'}" data-node-id="${escapeHtml(w.nodeId)}" data-node-name="${escapeHtml(w.nodeName)}">
            <div class="ap-worker-head">
              <div class="ap-worker-title">
                <span class="ap-worker-icon">${icon}</span>
                <div style="min-width:0;">
                  <div class="ap-worker-name">${escapeHtml(w.nodeName)}${w.isSelf ? ' <span class="tag">Máy này</span>' : ''}</div>
                </div>
              </div>
              <div class="ap-worker-badges">
                <span class="pill ${w.online ? 'pill-ok' : 'pill-off'}">${w.online ? '🟢 Online' : '⚪ Offline'}</span>
                <span class="pill pill-blue" title="CLI đang áp dụng cho máy này">${escapeHtml(effCliLabel)}</span>
              </div>
            </div>

            <div class="ap-worker-rows">
              <div class="ap-worker-row">
                <label class="ap-worker-label">CLI riêng của máy</label>
                <select class="ap-w-cli" data-node-id="${escapeHtml(w.nodeId)}" data-node-name="${escapeHtml(w.nodeName)}">
                  ${cliOptionsHtml}
                </select>
              </div>

              <div class="ap-worker-row">
                <div class="ap-worker-label-row">
                  <span class="ap-worker-label">Gmail đang gán (chống trùng máy)</span>
                  <span class="ap-worker-rot-meta">
                    ${countdown ? `<span class="pill pill-busy">${escapeHtml(countdown)}</span>` : ''}
                    <span class="muted small-text">Đã xoay: <strong>${rotCount}</strong> lần</span>
                  </span>
                </div>
                <div class="ap-worker-email-line">
                  ${emailDisplay
                    ? `<strong>📧 ${escapeHtml(emailDisplay)}</strong>`
                    : '<span class="muted small-text">Chưa gán — bấm <strong>⚡ Tự phân bổ ngay</strong></span>'}
                </div>
                <div class="ap-worker-inline-ctrl">
                  <select class="ap-w-account" data-node-id="${escapeHtml(w.nodeId)}" data-node-name="${escapeHtml(w.nodeName)}">
                    ${accOptionsHtml}
                  </select>
                  <button type="button" class="btn btn-secondary btn-xs" data-action="rotate-worker-gmail" data-node-id="${escapeHtml(w.nodeId)}" data-node-name="${escapeHtml(w.nodeName)}">🔄 Đổi Gmail</button>
                </div>
              </div>

              <div class="ap-worker-row">
                <label class="ap-worker-label">API ưu tiên của máy (tự xoay vòng nhiều token)</label>
                <select class="ap-w-api-provider" data-node-id="${escapeHtml(w.nodeId)}" data-node-name="${escapeHtml(w.nodeName)}">
                  ${apiOptionsHtml}
                </select>
              </div>
            </div>
          </div>`;
      }).join('');
    }
  }

  // Render Collapsible CLI Model Rotation Grid
  const modelsEl = document.getElementById('ap-cli-models-grid');
  if (modelsEl && (force || !modelsEl.contains(document.activeElement))) {
    const poolsMap = pool.cliModelPools || {};
    const canonicalOrder = ['agy', 'gemini', 'claude', 'codex', 'opencode'];
    const keys = [
      ...canonicalOrder.filter((k) => poolsMap[k]),
      ...Object.keys(poolsMap).filter((k) => !canonicalOrder.includes(k))
    ];
    if (keys.length === 0) {
      modelsEl.innerHTML = '<p class="muted small-text">Chưa có dữ liệu cấu hình xoay vòng Model CLI từ máy chủ.</p>';
    } else {
      modelsEl.innerHTML = keys.map((eng) => {
        const cfg = poolsMap[eng] || {};
        const modelsStr = Array.isArray(cfg.models) ? cfg.models.join(', ') : '';
        return `
          <div class="ap-cli-model-card" data-engine="${escapeHtml(eng)}">
            <div class="ap-cm-head">
              <strong>${escapeHtml(AP_CLI_ENGINE_LABELS[eng] || eng)}</strong>
              <div class="ap-cm-head-right">
                ${cfg.lastModel ? `<span class="pill pill-idle" title="Model gần nhất đã dùng">🎯 ${escapeHtml(cfg.lastModel)}</span>` : ''}
                <label class="checkbox-inline small-text">
                  <input type="checkbox" class="ap-cm-enabled" ${cfg.enabled !== false ? 'checked' : ''} />
                  <span>Bật</span>
                </label>
              </div>
            </div>
            <div class="ap-cm-tiers">
              <label>
                <span>Tiết kiệm (Saver)</span>
                <input type="text" class="ap-cm-saver" value="${escapeHtml(cfg.saver || '')}" placeholder="vd: gemini-2.5-flash" />
              </label>
              <label>
                <span>Nhanh (Fast)</span>
                <input type="text" class="ap-cm-fast" value="${escapeHtml(cfg.fast || '')}" placeholder="vd: gemini-2.5-flash" />
              </label>
              <label>
                <span>Lập trình (Coding)</span>
                <input type="text" class="ap-cm-coding" value="${escapeHtml(cfg.coding || '')}" placeholder="vd: claude-sonnet-4" />
              </label>
              <label>
                <span>Suy luận (Reasoning)</span>
                <input type="text" class="ap-cm-reasoning" value="${escapeHtml(cfg.reasoning || '')}" placeholder="vd: gemini-2.5-pro" />
              </label>
            </div>
            <label class="ap-cm-models-field">
              <span>Danh sách xoay vòng (models, cách nhau bởi dấu phẩy)</span>
              <input type="text" class="ap-cm-models" value="${escapeHtml(modelsStr)}" placeholder="model-1, model-2, model-3" />
            </label>
            <div class="ap-cm-footer">
              <button type="button" class="btn btn-primary btn-xs" data-action="save-cli-models" data-engine="${escapeHtml(eng)}">💾 Lưu</button>
            </div>
          </div>`;
      }).join('');
    }
  }
}

function renderAiPool(force = false) {
  const pool = meshData?.aiPool;
  if (!pool) return;

  const apiPill = document.getElementById('aipool-api-pill');
  if (apiPill) {
    apiPill.textContent = `${pool.activeApiCount || 0} API sẵn sàng (${pool.sharedApiCount || 0} chia sẻ mạng)`;
    apiPill.className = `pill ${pool.activeApiCount > 0 ? 'pill-ok' : 'pill-idle'}`;
  }
  const accPill = document.getElementById('aipool-acc-pill');
  if (accPill) {
    accPill.textContent = `${pool.activeAccountCount || 0}/${(pool.cliAccounts || []).length} tài khoản CLI`;
    accPill.className = `pill ${pool.activeAccountCount > 0 ? 'pill-ok' : 'pill-idle'}`;
  }

  syncProviderNodeSelect(pool);
  renderProviderGroupsBar(pool);
  renderWorkerAllocation(pool, force);
  if (pool.quotaGraph) {
    renderCliQuotaGraph(document.getElementById('ap-quota-graph'), document.getElementById('ap-quota-summary'), pool.quotaGraph);
  }

  // Sync rotation settings form without clobbering active typing
  const rot = pool.rotation || {};
  const stratEl = document.getElementById('ap-rot-strategy');
  if (stratEl && document.activeElement !== stratEl) stratEl.value = rot.strategy || 'round-robin';
  const cdEl = document.getElementById('ap-rot-cooldown');
  if (cdEl && document.activeElement !== cdEl) cdEl.value = rot.cooldownMinutes || 30;
  const fbEl = document.getElementById('ap-rot-fallback-api');
  if (fbEl && document.activeElement !== fbEl) fbEl.checked = rot.fallbackToExternalApi !== false;
  const abEl = document.getElementById('ap-rot-safe-antiban');
  if (abEl && document.activeElement !== abEl) abEl.checked = rot.safeAntiBan !== false;
  const escEl = document.getElementById('ap-rot-auto-escalate');
  if (escEl && document.activeElement !== escEl) escEl.checked = rot.autoEscalateLocalToApi !== false;
  const prefApiEl = document.getElementById('ap-rot-prefer-api');
  if (prefApiEl && document.activeElement !== prefApiEl) prefApiEl.checked = Boolean(rot.preferExternalApiOverLocal);
  const webRotEl = document.getElementById('ap-rot-web-ai');
  if (webRotEl && document.activeElement !== webRotEl) webRotEl.checked = rot.rotateWithWebAi !== false;

  const webPill = document.getElementById('aipool-webai-pill');
  if (webPill) {
    webPill.textContent = `${pool.activeWebAiCount || 0} kênh Bản Web (${pool.verifiedWebAiCount || 0} đã xác minh)`;
    webPill.className = `pill ${(pool.activeWebAiCount || 0) > 0 ? 'pill-ok' : 'pill-idle'}`;
  }

  // Render Drag-and-Drop CLI Rotation Tags (Right -> Left visual priority!)
  renderCliOrderTagsRtl(rot.cliOrder || ['gemini', 'claude', 'codex', 'agy', 'opencode']);

  const renderRiskBadge = (risk) => {
    if (!risk) return '';
    const cls = risk.level === 'high' ? 'pill-err' : (risk.level === 'medium' ? 'pill-busy' : 'pill-ok');
    return `<span class="pill ${cls}" title="${escapeHtml((risk.reasons || []).join(' '))}">${escapeHtml(risk.badge || risk.level)}</span>`;
  };

  // Build quick node lookup for provider pin badges
  const nodeNameById = new Map();
  for (const n of getKnownWorkerNodes(pool)) {
    nodeNameById.set(n.nodeId, n.nodeName);
  }

  // Render External API Providers list (Draggable to reorder priority!)
  const provEl = document.getElementById('aipool-providers-list');
  if (provEl && !apDragActive) {
    const list = pool.apiProviders || [];
    if (list.length === 0) {
      provEl.innerHTML = '<p class="muted small-text">Chưa có External API nào. Thêm API Key ở form trên để cả mạng TunLink dùng chung mà không tốn RAM/GPU.</p>';
    } else {
      const countsByProvider = {};
      for (const item of list) {
        const key = item.provider || 'custom';
        countsByProvider[key] = (countsByProvider[key] || 0) + 1;
      }
      const seenByProvider = {};
      provEl.innerHTML = list.map((p, idx) => {
        const provKey = p.provider || 'custom';
        seenByProvider[provKey] = (seenByProvider[provKey] || 0) + 1;
        const multiTokenBadge = countsByProvider[provKey] > 1
          ? `<span class="pill pill-token-idx" title="Token #${p.tokenIndex || seenByProvider[provKey]} của nhóm ${escapeHtml(provKey)}">#${p.tokenIndex || seenByProvider[provKey]}</span>`
          : '';
        const assignedLabel = p.assignedNodeId
          ? (nodeNameById.get(p.assignedNodeId) || p.assignedNodeName || p.assignedNodeId)
          : '';
        const workerScopeBadge = p.assignedNodeId
          ? `<span class="pill pill-worker-pin" title="API Token này gán riêng cho máy Worker">🖥️ Riêng: ${escapeHtml(assignedLabel)}</span>`
          : '<span class="pill pill-idle" title="API Token dùng chung & tự xoay vòng cho cả cụm">🌐 Xoay vòng cả cụm</span>';
        const stBadge = !p.enabled
          ? '<span class="pill pill-off">⏸ Đang tạm ngưng</span>'
          : (p.inCooldown
            ? `<span class="pill pill-busy">⏳ Cooldown ${Math.ceil((p.cooldownSecLeft || 0) / 60)}p</span>`
            : '<span class="pill pill-ok">🟢 Đang hoạt động</span>');
        const riskWarn = p.enabled && p.risk && p.risk.level !== 'low'
          ? `<div class="risk-inline-warn ${p.risk.level === 'medium' ? 'medium' : ''}">⚠️ ${escapeHtml(p.risk.reasons?.[0] || p.risk.title)}</div>`
          : '';
        return `
          <div class="file-item ap-item draggable-card" draggable="true" data-drag-kind="apiProviders" data-drag-id="${escapeHtml(p.id)}">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span class="drag-grip" title="Kéo thả để đổi thứ tự ưu tiên">⋮⋮</span>
                <span class="cli-drag-rank">#${idx + 1}</span>
                <strong>${escapeHtml(p.name)}</strong>
                <span class="pill pill-blue">${escapeHtml(p.provider)}</span>
                ${multiTokenBadge}
                ${workerScopeBadge}
                ${stBadge}
                ${renderRiskBadge(p.risk)}
                ${p.shareWithMesh ? '<span class="pill pill-idle">🌐 Chia sẻ mạng</span>' : ''}
              </div>
              <div class="proj-path">Model: <code>${escapeHtml(p.model)}</code> • Key: <code>${escapeHtml(p.keyPreview || 'Chưa có')}</code> • ${p.stats?.requests || 0} lượt (~${p.stats?.estTokens || 0} tok)</div>
              ${riskWarn}
              ${p.stats?.lastError ? `<div class="small-text" style="color:var(--danger-ink);">⚠️ ${escapeHtml(p.stats.lastError)}</div>` : ''}
            </div>
            <div class="btn-group">
              <button type="button" class="btn btn-xs btn-secondary" onclick="testAiProvider('${escapeHtml(p.id)}')">🧪 Test</button>
              <button type="button" class="btn btn-xs btn-ghost" onclick="toggleAiProvider('${escapeHtml(p.id)}', ${!p.enabled})">${p.enabled ? '⏸ Tạm ngưng' : '▶ Bật lại'}</button>
              <button type="button" class="btn btn-danger-xs" onclick="deleteAiProvider('${escapeHtml(p.id)}')">Xoá</button>
            </div>
          </div>`;
      }).join('');
      bindCardDragReorder(provEl, 'apiProviders');
    }
  }

  // Render Web AI Channels list
  const webEl = document.getElementById('aipool-webai-list');
  if (webEl) {
    const webList = pool.webAiChannels || [];
    if (webList.length === 0) {
      webEl.innerHTML = '<p class="muted small-text">Chưa có kênh AI Bản Web nào. Bấm nút thêm nhanh phía trên (Gemini Web, AI Studio, ChatGPT, Claude Web...) để bật xoay vòng &amp; hiển thị trên Trang chủ.</p>';
    } else {
      webEl.innerHTML = webList.map((w) => {
        const assignedLabel = w.assignedNodeId ? (nodeNameById.get(w.assignedNodeId) || w.assignedNodeId) : '';
        const scopeBadge = w.assignedNodeId
          ? `<span class="pill pill-worker-pin">🖥️ Riêng: ${escapeHtml(assignedLabel)}</span>`
          : '<span class="pill pill-idle">🌐 Dùng chung cụm</span>';
        const stBadge = !w.enabled
          ? '<span class="pill pill-off">⏸ Đang tạm ngưng</span>'
          : (w.verified
            ? '<span class="pill pill-ok">✅ Đã xác minh</span>'
            : '<span class="pill pill-blue">🟢 Đã cấu hình</span>');
        return `
          <div class="file-item ap-item">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>${escapeHtml(w.icon || '🌐')} ${escapeHtml(w.name)}</strong>
                ${scopeBadge}
                ${stBadge}
                ${w.hasBridge ? '<span class="pill pill-blue">⚡ Bridge /v1</span>' : '<span class="pill pill-idle">🌐 Mở Web + Clipboard</span>'}
              </div>
              <div class="proj-path">URL: <code>${escapeHtml(w.url)}</code>${w.bridgeEndpoint ? ` • Bridge: <code>${escapeHtml(w.bridgeEndpoint)}</code>` : ''}${w.lastStatus ? ` • ${escapeHtml(w.lastStatus)}` : ''}</div>
            </div>
            <div class="btn-group">
              <button type="button" class="btn btn-xs btn-secondary" onclick="testWebAiChannel('${escapeHtml(w.id)}')">🧪 Test</button>
              <button type="button" class="btn btn-xs btn-primary" onclick="openWebAiChannel('${escapeHtml(w.id)}')">🌐 Mở Web</button>
              <button type="button" class="btn btn-xs btn-ghost" onclick="toggleWebAiChannel('${escapeHtml(w.id)}', ${!w.enabled})">${w.enabled ? '⏸ Tạm ngưng' : '▶ Bật lại'}</button>
              <button type="button" class="btn btn-danger-xs" onclick="deleteWebAiChannel('${escapeHtml(w.id)}')">Xoá</button>
            </div>
          </div>`;
      }).join('');
    }
  }

  // Render CLI Accounts list (Draggable to reorder priority!)
  const accEl = document.getElementById('aipool-accounts-list');
  if (accEl && !apDragActive) {
    const list = pool.cliAccounts || [];
    if (list.length === 0) {
      accEl.innerHTML = '<p class="muted small-text">Chưa có tài khoản AI / Gmail nào. Thêm ID &amp; Mật khẩu Gmail ở trên để AI tự cấu hình &amp; hỗ trợ đăng nhập!</p>';
    } else {
      accEl.innerHTML = list.map((a, idx) => {
        const stBadge = !a.enabled
          ? '<span class="pill pill-off">⏸ Đang tạm ngưng</span>'
          : (a.inCooldown
            ? `<span class="pill pill-busy">⏳ Cooldown ${Math.ceil((a.cooldownSecLeft || 0) / 60)}p</span>`
            : (a.hasApiKey || a.hasSessionFiles || a.autoSetupDone
              ? '<span class="pill pill-ok">🟢 Sẵn sàng</span>'
              : '<span class="pill pill-busy">⚙️ Chưa setup</span>'));
        const riskWarn = a.enabled && a.risk && a.risk.level !== 'low'
          ? `<div class="risk-inline-warn ${a.risk.level === 'medium' ? 'medium' : ''}">⚠️ ${escapeHtml(a.risk.reasons?.[0] || a.risk.title)}</div>`
          : '';
        const engLabel = a.engine === 'all' ? '🌐 Đa CLI' : a.engine;
        const displayEmail = a.accountEmail || a.label || 'Chưa có Email';
        const extraNote = a.note && a.note !== displayEmail ? a.note : '';
        const linkedDrive = (meshData?.cloudHub?.drives || []).find(
          (d) => (d.linkedAccountId && d.linkedAccountId === a.id) || (d.email && a.accountEmail && d.email.toLowerCase() === a.accountEmail.toLowerCase())
        );
        const integItems = Array.isArray(a.lastIntegrationCheck?.items) ? a.lastIntegrationCheck.items : [];
        const integStrip = integItems.length > 0
          ? `<div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:5px;">${integItems.map((it) => {
              const cls = it.status === 'ok' ? 'pill-ok' : (it.status === 'info' ? 'pill-blue' : 'pill-busy');
              const ic = it.status === 'ok' ? '✅' : (it.status === 'info' ? 'ℹ️' : '⚠️');
              return `<span class="pill ${cls}" title="${escapeHtml(it.detail || '')}">${ic} ${escapeHtml(it.name)}</span>`;
            }).join('')}</div>`
          : '';
        const leaseBadge = a.leasedToNodeName
          ? `<span class="pill pill-worker-pin" title="Gmail này đang được gán độc quyền cho máy Worker">🖥️ Đang gán cho: ${escapeHtml(a.leasedToNodeName)}</span>`
          : '';
        return `
          <div class="file-item ap-item draggable-card" draggable="true" data-drag-kind="cliAccounts" data-drag-id="${escapeHtml(a.id)}">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span class="drag-grip" title="Kéo thả để đổi thứ tự ưu tiên">⋮⋮</span>
                <span class="cli-drag-rank">#${idx + 1}</span>
                <strong>📧 ${escapeHtml(displayEmail)}</strong>
                ${extraNote ? `<span class="tag">${escapeHtml(extraNote)}</span>` : ''}
                <span class="pill pill-blue">${escapeHtml(engLabel)}</span>
                ${leaseBadge}
                ${stBadge}
                ${renderRiskBadge(a.risk)}
                ${a.hasPassword ? '<span class="pill pill-idle" title="Mật khẩu đã mã hóa AES-256 cục bộ">🔐 Đã lưu Pass</span>' : ''}
                ${a.hasGmailAppPassword ? '<span class="pill pill-ok" title="Sẵn sàng đọc mã OTP qua Gmail IMAP">📩 Sẵn sàng OTP</span>' : ''}
                ${a.autoSyncToDevices !== false ? '<span class="pill pill-blue" title="Tự đồng bộ mã hóa sang PC / Laptop / Điện thoại">📲 Đồng bộ đa máy</span>' : ''}
                ${a.hasTwoFa ? '<span class="pill pill-idle">🛡️ 2FA</span>' : ''}
                ${linkedDrive ? '<span class="pill pill-ok" title="Tài khoản này đã kết nối Google Drive trong Cloud Hub">🟢 Đã gắn Drive</span>' : ''}
              </div>
              <div class="proj-path">${a.hasApiKey ? `Token/Key: <code>${escapeHtml(a.keyPreview)}</code>` : `Profile riêng: <code>${escapeHtml(a.profileDir)}</code>`} • ${a.stats?.runs || 0} lượt (${a.stats?.rateLimits || 0} lần hết quota)</div>
              ${integStrip}
              ${riskWarn}
              ${a.stats?.lastError ? `<div class="small-text" style="color:var(--danger-ink);">⚠️ ${escapeHtml(a.stats.lastError)}</div>` : ''}
            </div>
            <div class="btn-group">
              ${a.accountEmail ? `<button type="button" class="btn btn-xs btn-accent" onclick="openCloudLinkForGmail('${escapeJsAttr(a.id)}', '${escapeJsAttr(a.accountEmail)}')">☁️ Drive &amp; Kênh</button>` : ''}
              <button type="button" class="btn btn-xs btn-primary" onclick="loginCliAccount('${escapeJsAttr(a.id)}')" title="Mở Setup/Login và tự Test với CLI, Google Drive, GitHub">⚙️ Tự Setup &amp; Login</button>
              <button type="button" class="btn btn-xs btn-accent" onclick="startCliAutoPilotForAccount('${escapeJsAttr(a.id)}', '${escapeJsAttr(displayEmail)}')" title="AI tự chạy CLI, tự Enter xác nhận, tự mở link và tự điền OTP không cần bấm tay">🤖 Auto-Pilot Login</button>
              <button type="button" class="btn btn-xs btn-secondary" onclick="startAuthAssistForAccount('${escapeJsAttr(a.id)}', '${escapeJsAttr(displayEmail)}')" title="Đăng nhập trên PC/Laptop và gửi yêu cầu xác minh tới Điện thoại">📱 Xác minh qua ĐT</button>
              <button type="button" class="btn btn-xs btn-accent" onclick="readOtpForAccount('${escapeJsAttr(a.id)}', '${escapeJsAttr(displayEmail)}')" title="Đọc mã OTP xác minh mới nhất trong hộp thư Email của tài khoản này">📩 Đọc OTP</button>
              <button type="button" class="btn btn-xs btn-secondary" onclick="changeCliAccountPassword('${escapeJsAttr(a.id)}', '${escapeJsAttr(displayEmail)}')">🔑 Đổi mật khẩu</button>
              <button type="button" class="btn btn-xs btn-ghost" onclick="toggleCliAccount('${escapeHtml(a.id)}', ${!a.enabled})">${a.enabled ? '⏸ Tạm ngưng' : '▶ Bật lại'}</button>
              <button type="button" class="btn btn-danger-xs" onclick="deleteCliAccount('${escapeHtml(a.id)}')">Xoá</button>
            </div>
          </div>`;
      }).join('');
      bindCardDragReorder(accEl, 'cliAccounts');
    }
  }

  // Render Rotation Log
  const logEl = document.getElementById('aipool-log-list');
  if (logEl) {
    const logs = pool.rotationLog || [];
    if (logs.length === 0) {
      logEl.innerHTML = '<p class="muted small-text">Chưa có lượt gọi API / xoay vòng CLI nào.</p>';
    } else {
      logEl.innerHTML = logs.slice(0, 15).map((l) => `
        <div class="file-item">
          <div>
            <strong>${l.status === 'ok' ? '✅' : (l.status === 'rate-limit' || l.status === 'failover' ? '🔄' : 'ℹ️')} ${escapeHtml(l.target || l.engine || '')}</strong>
            <div class="proj-path">${escapeHtml(l.message || '')}${l.estTokens ? ` • ~${l.estTokens} tok` : ''}${l.durationMs ? ` • ${(l.durationMs / 1000).toFixed(1)}s` : ''}</div>
          </div>
          <span class="muted small-text">${new Date(l.at).toLocaleTimeString('vi-VN')}</span>
        </div>`).join('');
    }
  }
}

let pendingRiskItem = null; // { kind: 'provider' | 'account', id, name }

function openRiskWarningModal({ kind, id, name, risk }) {
  if (!risk || risk.level === 'low') return;
  pendingRiskItem = { kind, id, name };
  const modal = document.getElementById('risk-warning-modal');
  const titleEl = document.getElementById('risk-modal-title');
  const badgeEl = document.getElementById('risk-modal-badge');
  const targetEl = document.getElementById('risk-modal-target');
  const reasonsEl = document.getElementById('risk-modal-reasons');
  const recEl = document.getElementById('risk-modal-rec');
  if (!modal) return;

  titleEl.textContent = risk.title || '⚠️ Cảnh báo mức độ rủi ro BAN / Khóa tài khoản';
  badgeEl.textContent = risk.badge || (risk.level === 'high' ? '🔴 Nguy cơ BAN' : '🟡 Rủi ro TB');
  badgeEl.className = `pill ${risk.level === 'high' ? 'pill-err' : 'pill-busy'}`;
  targetEl.textContent = `Mục vừa thêm: ${name} (${kind === 'provider' ? 'External API' : 'Tài khoản CLI'})`;
  reasonsEl.innerHTML = (risk.reasons || []).map((r) => `<li>${escapeHtml(r)}</li>`).join('');
  recEl.innerHTML = `<strong>💡 Khuyến nghị:</strong> ${escapeHtml(risk.recommendation || '')}`;
  modal.classList.remove('hidden');
}

document.getElementById('btn-risk-pause')?.addEventListener('click', async () => {
  const modal = document.getElementById('risk-warning-modal');
  if (pendingRiskItem) {
    if (pendingRiskItem.kind === 'provider') {
      await fetch('/api/ai-pool/providers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: pendingRiskItem.id, enabled: false })
      });
    } else {
      await fetch('/api/ai-pool/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: pendingRiskItem.id, enabled: false })
      });
    }
    showToast(`⏸️ Đã TẠM NGƯNG "${pendingRiskItem.name}" để bảo vệ tài khoản khỏi bị BAN.`);
    pendingRiskItem = null;
    fetchMesh();
  }
  modal?.classList.add('hidden');
});

document.getElementById('btn-risk-delete')?.addEventListener('click', async () => {
  const modal = document.getElementById('risk-warning-modal');
  if (pendingRiskItem) {
    const url = pendingRiskItem.kind === 'provider'
      ? `/api/ai-pool/providers/${encodeURIComponent(pendingRiskItem.id)}`
      : `/api/ai-pool/accounts/${encodeURIComponent(pendingRiskItem.id)}`;
    await fetch(url, { method: 'DELETE' });
    showToast(`🗑️ Đã XOÁ "${pendingRiskItem.name}" khỏi hệ thống.`);
    pendingRiskItem = null;
    fetchMesh();
  }
  modal?.classList.add('hidden');
});

document.getElementById('btn-risk-keep')?.addEventListener('click', () => {
  pendingRiskItem = null;
  document.getElementById('risk-warning-modal')?.classList.add('hidden');
});

document.getElementById('aipool-provider-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    provider: document.getElementById('ap-provider-type').value,
    name: document.getElementById('ap-provider-name').value.trim(),
    model: document.getElementById('ap-provider-model').value.trim(),
    baseUrl: document.getElementById('ap-provider-baseurl').value.trim(),
    apiKey: document.getElementById('ap-provider-key').value.trim(),
    priority: Number(document.getElementById('ap-provider-priority').value) || 10,
    shareWithMesh: document.getElementById('ap-provider-share').checked,
    assignedNodeId: document.getElementById('ap-provider-node')?.value || ''
  };
  const res = await fetch('/api/ai-pool/providers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error || 'Lỗi lưu API'}`);
  document.getElementById('ap-provider-key').value = '';
  document.getElementById('ap-provider-name').value = '';
  if (data.aiPool && meshData) {
    meshData.aiPool = data.aiPool;
    renderAiPool(true);
  }
  showToast(`✅ Đã lưu API "${data.provider?.name}" (${data.provider?.risk?.badge || 'OK'})!`);
  fetchMesh();
  if (data.provider?.risk && data.provider.risk.level !== 'low') {
    openRiskWarningModal({
      kind: 'provider',
      id: data.provider.id,
      name: data.provider.name,
      risk: data.provider.risk
    });
  }
});

document.getElementById('btn-ap-multi-toggle')?.addEventListener('click', () => {
  const box = document.getElementById('ap-bulk-box');
  if (!box) return;
  const opening = box.classList.toggle('hidden') === false;
  if (opening) {
    document.getElementById('ap-provider-keys-bulk')?.focus();
  }
});

document.getElementById('btn-ap-add-bulk')?.addEventListener('click', async () => {
  const bulkEl = document.getElementById('ap-provider-keys-bulk');
  const rawKeys = (bulkEl?.value || '').trim();
  const lines = rawKeys.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (lines.length === 0) {
    return showToast('⚠️ Vui lòng dán ít nhất 1 API Token (mỗi dòng 1 Token).');
  }
  const body = {
    provider: document.getElementById('ap-provider-type')?.value || 'custom',
    namePrefix: document.getElementById('ap-provider-name')?.value.trim() || '',
    baseUrl: document.getElementById('ap-provider-baseurl')?.value.trim() || '',
    model: document.getElementById('ap-provider-model')?.value.trim() || '',
    apiKeys: lines,
    shareWithMesh: document.getElementById('ap-provider-share')?.checked !== false,
    assignedNodeId: document.getElementById('ap-provider-node')?.value || '',
    priority: Number(document.getElementById('ap-provider-priority')?.value) || 10,
    notes: ''
  };
  try {
    const res = await fetch('/api/ai-pool/providers/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error || 'Lỗi lưu hàng loạt API Token'}`);
    if (bulkEl) bulkEl.value = '';
    document.getElementById('ap-bulk-box')?.classList.add('hidden');
    if (data.aiPool && meshData) {
      meshData.aiPool = data.aiPool;
      renderAiPool(true);
    }
    const addedCount = data.count ?? (Array.isArray(data.added) ? data.added.length : lines.length);
    showToast(`✅ Đã lưu hàng loạt ${addedCount} API Token vào kho mã hóa!`);
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi kết nối khi lưu hàng loạt Token: ${err.message}`);
  }
});

document.getElementById('btn-ap-wp-save')?.addEventListener('click', async () => {
  const autoGmail = document.getElementById('ap-wp-auto-gmail')?.checked !== false;
  const body = {
    autoAssignGmail: autoGmail,
    rotateIntervalHours: Number(document.getElementById('ap-wp-rotate-hours')?.value) || 6,
    enforceExclusiveCliPerNode: document.getElementById('ap-wp-exclusive-cli')?.checked !== false,
    enforceExclusiveGmailPerNode: autoGmail,
    autoRotateCliModels: document.getElementById('ap-wp-auto-model')?.checked !== false,
    cliModelMode: document.getElementById('ap-wp-model-mode')?.value || 'auto_smart'
  };
  try {
    const res = await fetch('/api/ai-pool/worker-policy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error || 'Lỗi lưu chính sách Worker'}`);
    if (data.aiPool && meshData) {
      meshData.aiPool = data.aiPool;
      renderAiPool(true);
    }
    showToast(`✅ Đã lưu chính sách phân bổ tự động (xoay Gmail mỗi ${body.rotateIntervalHours} giờ)!`);
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi lưu chính sách Worker: ${err.message}`);
  }
});

document.getElementById('btn-ap-wp-reconcile')?.addEventListener('click', async () => {
  try {
    const res = await fetch('/api/ai-pool/worker-rotate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reconcileOnly: true })
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error || 'Lỗi tự phân bổ Worker'}`);
    if (data.aiPool && meshData) {
      meshData.aiPool = data.aiPool;
      renderAiPool(true);
    }
    const ch = Array.isArray(data.changes) ? data.changes.length : 0;
    showToast(ch > 0 ? `⚡ Đã tự động phân bổ xong (${ch} thay đổi)!` : '⚡ Phân bổ CLI & Gmail các máy đang ở trạng thái tối ưu.');
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi phân bổ: ${err.message}`);
  }
});

document.getElementById('btn-ap-wp-rotate-all')?.addEventListener('click', async () => {
  try {
    const res = await fetch('/api/ai-pool/worker-rotate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceAll: true })
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error || 'Lỗi đổi Gmail hàng loạt'}`);
    if (data.aiPool && meshData) {
      meshData.aiPool = data.aiPool;
      renderAiPool(true);
    }
    const ch = Array.isArray(data.changes) ? data.changes.length : 0;
    showToast(`🔄 Đã xoay vòng đổi Gmail mới cho ${ch || 'tất cả'} máy Worker!`);
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi đổi Gmail: ${err.message}`);
  }
});

document.getElementById('ap-worker-matrix')?.addEventListener('change', async (e) => {
  const target = e.target;
  if (!target.matches('.ap-w-cli, .ap-w-account, .ap-w-api-provider')) return;
  const card = target.closest('.ap-worker-card');
  if (!card) return;
  const nodeId = card.dataset.nodeId || target.dataset.nodeId;
  const nodeName = card.dataset.nodeName || target.dataset.nodeName || nodeId;
  const payload = {
    nodeId,
    nodeName,
    dedicatedCli: card.querySelector('.ap-w-cli')?.value || 'auto',
    accountId: card.querySelector('.ap-w-account')?.value || '',
    preferredApiProvider: card.querySelector('.ap-w-api-provider')?.value || ''
  };
  try {
    const res = await fetch('/api/ai-pool/worker-assignments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error || 'Lỗi lưu phân bổ Worker'}`);
    if (data.aiPool && meshData) {
      meshData.aiPool = data.aiPool;
      renderAiPool(true);
    }
    showToast(`✅ Đã cập nhật CLI / Gmail / API cho máy ${nodeName}!`);
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi cập nhật Worker: ${err.message}`);
  }
});

document.getElementById('ap-worker-matrix')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action="rotate-worker-gmail"]');
  if (!btn) return;
  const nodeId = btn.dataset.nodeId;
  const nodeName = btn.dataset.nodeName || nodeId;
  if (!nodeId) return;
  try {
    const res = await fetch('/api/ai-pool/worker-rotate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId })
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error || 'Lỗi đổi Gmail cho máy Worker'}`);
    if (data.aiPool && meshData) {
      meshData.aiPool = data.aiPool;
      renderAiPool(true);
    }
    const ch = Array.isArray(data.changes) ? data.changes.find((c) => c.nodeId === nodeId) || data.changes[0] : null;
    const newEmail = ch?.accountEmail || ch?.toEmail || ch?.newEmail || '';
    showToast(newEmail ? `🔄 ${nodeName} đã chuyển sang Gmail: ${newEmail}` : `🔄 Đã xoay vòng Gmail cho máy ${nodeName}!`);
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi đổi Gmail: ${err.message}`);
  }
});

document.getElementById('ap-cli-models-grid')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action="save-cli-models"]');
  if (!btn) return;
  const card = btn.closest('.ap-cli-model-card');
  const engine = btn.dataset.engine || card?.dataset.engine;
  if (!card || !engine) return;
  const rawModels = card.querySelector('.ap-cm-models')?.value || '';
  const models = [...new Set(rawModels.split(',').map((s) => s.trim()).filter(Boolean))];
  const payload = {
    engine,
    enabled: card.querySelector('.ap-cm-enabled')?.checked !== false,
    saver: card.querySelector('.ap-cm-saver')?.value.trim() || '',
    fast: card.querySelector('.ap-cm-fast')?.value.trim() || '',
    coding: card.querySelector('.ap-cm-coding')?.value.trim() || '',
    reasoning: card.querySelector('.ap-cm-reasoning')?.value.trim() || '',
    models
  };
  try {
    const res = await fetch('/api/ai-pool/cli-models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error || 'Lỗi lưu danh sách Model CLI'}`);
    if (data.aiPool && meshData) {
      meshData.aiPool = data.aiPool;
      renderAiPool(true);
    }
    showToast(`✅ Đã lưu danh sách xoay vòng Model cho ${AP_CLI_ENGINE_LABELS[engine] || engine}!`);
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi lưu Model CLI: ${err.message}`);
  }
});

window.testAiProvider = async (id) => {
  showToast('🧪 Đang gọi thử External API...');
  const res = await fetch(`/api/ai-pool/providers/${encodeURIComponent(id)}/test`, { method: 'POST' });
  const data = await res.json();
  if (data.ok) {
    showToast(`✅ API OK (${data.durationMs}ms): ${(data.reply || '').slice(0, 80)}`);
  } else {
    showToast(`❌ Lỗi API: ${data.error || 'Không kết nối được'}`);
  }
  fetchMesh();
};

window.toggleAiProvider = async (id, enabled) => {
  await fetch('/api/ai-pool/providers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, enabled })
  });
  fetchMesh();
};

window.deleteAiProvider = async (id) => {
  if (!confirm('Xoá External API này khỏi kho?')) return;
  await fetch(`/api/ai-pool/providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
  showToast('🗑️ Đã xoá External API.');
  fetchMesh();
};

const WEB_AI_CLIENT_PRESETS = {
  'gemini-web': { name: 'Google Gemini Web', url: 'https://gemini.google.com/app' },
  'aistudio-web': { name: 'Google AI Studio (Web)', url: 'https://aistudio.google.com/prompts/new_chat' },
  'chatgpt-web': { name: 'ChatGPT Web', url: 'https://chatgpt.com' },
  'claude-web': { name: 'Claude Web', url: 'https://claude.ai/new' },
  'deepseek-web': { name: 'DeepSeek Web', url: 'https://chat.deepseek.com' },
  'perplexity-web': { name: 'Perplexity Web', url: 'https://www.perplexity.ai' },
  'custom-web': { name: 'Custom Web AI', url: '' }
};

document.getElementById('ap-web-preset')?.addEventListener('change', (e) => {
  const key = e.target.value;
  const presets = meshData?.aiPool?.webAiPresets || WEB_AI_CLIENT_PRESETS;
  const meta = presets[key] || WEB_AI_CLIENT_PRESETS[key];
  if (!meta) return;
  const nameEl = document.getElementById('ap-web-name');
  const urlEl = document.getElementById('ap-web-url');
  if (nameEl) nameEl.value = meta.label || meta.name || '';
  if (urlEl) urlEl.value = meta.url || '';
});

document.getElementById('webai-preset-strip')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-webai-quick]');
  if (!btn) return;
  const preset = btn.getAttribute('data-webai-quick');
  const presets = meshData?.aiPool?.webAiPresets || WEB_AI_CLIENT_PRESETS;
  const meta = presets[preset] || WEB_AI_CLIENT_PRESETS[preset];
  if (!meta || !meta.url) return;
  const res = await fetch('/api/ai-pool/web-channels', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      preset,
      name: meta.label || meta.name,
      url: meta.url,
      assignedNodeId: document.getElementById('ap-web-node')?.value || '',
      shareWithMesh: document.getElementById('ap-web-share')?.checked !== false
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return showToast(`❌ ${data.error || 'Không thêm được kênh Web AI'}`);
  showToast(`✅ Đã thêm ${meta.label || meta.name} vào hệ thống!`);
  if (data.aiPool && meshData) {
    meshData.aiPool = data.aiPool;
    renderAiPool(true);
  }
  fetchMesh();
});

document.getElementById('aipool-webai-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const preset = document.getElementById('ap-web-preset')?.value || 'gemini-web';
  const name = document.getElementById('ap-web-name')?.value.trim() || '';
  const url = document.getElementById('ap-web-url')?.value.trim() || '';
  const bridgeEndpoint = document.getElementById('ap-web-bridge')?.value.trim() || '';
  const assignedNodeId = document.getElementById('ap-web-node')?.value || '';
  const shareWithMesh = document.getElementById('ap-web-share')?.checked !== false;
  const res = await fetch('/api/ai-pool/web-channels', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ preset, name, url, bridgeEndpoint, assignedNodeId, shareWithMesh })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return showToast(`❌ ${data.error || 'Lỗi lưu kênh Web AI'}`);
  e.target.reset();
  showToast(`✅ Đã lưu kênh Bản Web: ${data.channel?.name || name}`);
  if (data.aiPool && meshData) {
    meshData.aiPool = data.aiPool;
    renderAiPool(true);
  }
  fetchMesh();
});

window.testWebAiChannel = async (id) => {
  showToast('🧪 Đang kiểm tra kết nối Bản Web...');
  const res = await fetch(`/api/ai-pool/web-channels/${encodeURIComponent(id)}/test`, { method: 'POST' });
  const data = await res.json().catch(() => ({}));
  if (data.ok) {
    showToast(`✅ ${data.detail || 'Kênh Bản Web hoạt động tốt!'}`);
  } else {
    showToast(`⚠️ ${data.detail || data.error || 'Không kiểm tra được kênh Bản Web'}`);
  }
  fetchMesh();
};

window.openWebAiChannel = async (id) => {
  const res = await fetch(`/api/ai-pool/web-channels/${encodeURIComponent(id)}/open`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  const data = await res.json().catch(() => ({}));
  if (data.ok) {
    showToast(`🌐 Đã mở ${data.channelName || 'Web AI'}!`);
    if (data.url) window.open(data.url, '_blank', 'noopener,noreferrer');
  } else {
    showToast(`❌ ${data.error || 'Không mở được kênh Web AI'}`);
  }
  fetchMesh();
};

// =========================================================
// AI IMAGE GENERATION & ANDROID GEMINI WORKER UI
// =========================================================
window.refreshGeneratedImagesGallery = async () => {
  const gallery = document.getElementById('ap-img-gallery');
  if (!gallery) return;
  try {
    const res = await fetch('/api/ai-pool/images');
    const data = await res.json().catch(() => ({}));
    const list = Array.isArray(data.images) ? data.images : [];
    if (list.length === 0) {
      gallery.innerHTML = '<p class="muted small-text">Chưa có ảnh nào được tạo trên máy này.</p>';
      return;
    }
    gallery.innerHTML = list.slice(0, 12).map((img) => `
      <a class="ap-img-thumb" href="${escapeHtml(img.imageUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(img.fileName)}">
        <img src="${escapeHtml(img.imageUrl)}" alt="${escapeHtml(img.fileName)}" loading="lazy" />
      </a>
    `).join('');
  } catch {}
};

document.getElementById('aipool-imagegen-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const prompt = document.getElementById('ap-img-prompt')?.value.trim() || '';
  const channel = document.getElementById('ap-img-channel')?.value || 'auto';
  const aspectRatio = document.getElementById('ap-img-aspect')?.value || '1:1';
  const btn = document.getElementById('btn-ap-img-submit');
  const pill = document.getElementById('ap-img-status-pill');
  const resultEl = document.getElementById('ap-img-result');
  if (!prompt) return;

  if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang tạo ảnh...'; }
  if (pill) { pill.textContent = '⏳ Đang tạo...'; pill.className = 'pill pill-busy'; }
  try {
    const res = await fetch('/api/ai-pool/generate-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, channel, aspectRatio })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Tạo ảnh thất bại');

    if (resultEl) {
      resultEl.classList.remove('hidden');
      if (data.imageUrl) {
        resultEl.innerHTML = `
          <div class="ap-img-preview-box">
            <img src="${escapeHtml(data.imageUrl)}" alt="${escapeHtml(prompt)}" />
            <div class="ap-img-meta">
              <span class="pill pill-ok">✅ ${escapeHtml(data.providerName || data.channelName || data.mode || 'API')} • ${escapeHtml(data.model || '')}${data.servedByNodeName ? ` (qua ${escapeHtml(data.servedByNodeName)})` : ''}</span>
              <a class="btn btn-secondary btn-xs" href="${escapeHtml(data.imageUrl)}" download="${escapeHtml(data.fileName || 'generated.png')}">⬇️ Tải ảnh</a>
            </div>
          </div>`;
      } else {
        resultEl.innerHTML = `
          <div class="guide-box">
            🎨 Đã chuyển sang kênh Web <strong>${escapeHtml(data.channelName || 'Gemini Web')}</strong> và sao chép prompt.
            ${data.url ? `<a href="${escapeHtml(data.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-xs" style="margin-left:8px;">🌐 Mở Web AI</a>` : ''}
          </div>`;
        if (data.url) window.open(data.url, '_blank', 'noopener,noreferrer');
      }
    }
    if (pill) { pill.textContent = '✅ Hoàn tất'; pill.className = 'pill pill-ok'; }
    showToast('🎨 Đã tạo ảnh thành công!');
    window.refreshGeneratedImagesGallery();
  } catch (err) {
    if (pill) { pill.textContent = '⚠️ Lỗi'; pill.className = 'pill pill-err'; }
    if (resultEl) {
      resultEl.classList.remove('hidden');
      resultEl.innerHTML = `<div class="guide-box">❌ ${escapeHtml(err.message)}</div>`;
    }
    showToast(`❌ ${err.message}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🎨 Tạo ảnh ngay'; }
  }
});

window.scanAndroidGeminiWorker = async ({ silent = false } = {}) => {
  const pill = document.getElementById('ap-andgem-status-pill');
  const listEl = document.getElementById('ap-andgem-devices');
  const selEl = document.getElementById('ap-andgem-node');
  if (!listEl) return;
  if (!silent && pill) {
    pill.textContent = '⏳ Đang quét...';
    pill.className = 'pill pill-busy';
  }
  try {
    const res = await fetch('/api/android/gemini-worker/status');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Lỗi quét điện thoại Android');
    const devices = Array.isArray(data.devices) ? data.devices : [];
    if (pill) {
      pill.textContent = `${data.onlineCount || 0}/${data.count || 0} ĐT Online (${data.geminiReadyCount || 0} có Gemini)`;
      pill.className = `pill ${(data.onlineCount || 0) > 0 ? 'pill-ok' : 'pill-idle'}`;
    }
    if (selEl) {
      const prevVal = selEl.value;
      selEl.innerHTML = '<option value="">📱 Tự chọn điện thoại Android online</option>' +
        devices.filter((d) => d.online).map((d) =>
          `<option value="${escapeHtml(d.nodeId)}">${escapeHtml(d.nodeName)} ${d.geminiInstalled ? '💎 Gemini' : '🌐 Web Fallback'}</option>`
        ).join('');
      if (prevVal) selEl.value = prevVal;
    }
    if (devices.length === 0) {
      listEl.innerHTML = '<p class="muted small-text">Chưa có thiết bị Android nào ghép đôi hoặc relay trong Swarm.</p>';
    } else {
      listEl.innerHTML = devices.map((d) => `
        <div class="file-item ap-item">
          <div>
            <strong>📱 ${escapeHtml(d.nodeName)}</strong>
            <span class="pill ${d.online ? 'pill-ok' : 'pill-off'}">${d.online ? '🟢 Online' : '⚫ Offline'}</span>
            <span class="pill ${d.geminiInstalled ? 'pill-blue' : 'pill-idle'}">${d.geminiInstalled ? `💎 ${escapeHtml(d.geminiLabel || 'Gemini')} (${escapeHtml(d.geminiPackage)})` : '🌐 Gemini Web Fallback'}</span>
            ${d.relayHubNodeName ? `<span class="pill pill-idle">🔁 Relay qua ${escapeHtml(d.relayHubNodeName)}</span>` : ''}
          </div>
        </div>
      `).join('');
    }
  } catch (err) {
    if (pill) { pill.textContent = '⚠️ Lỗi'; pill.className = 'pill pill-err'; }
    if (!silent) showToast(`❌ ${err.message}`);
  }
};

document.getElementById('btn-ap-andgem-scan')?.addEventListener('click', () => {
  window.scanAndroidGeminiWorker({ silent: false });
});

document.getElementById('aipool-andgem-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const nodeId = document.getElementById('ap-andgem-node')?.value || '';
  const mode = document.getElementById('ap-andgem-mode')?.value || 'text';
  const newChat = Boolean(document.getElementById('ap-andgem-newchat')?.checked);
  const prompt = document.getElementById('ap-andgem-prompt')?.value.trim() || '';
  const btn = document.getElementById('btn-ap-andgem-submit');
  const resultEl = document.getElementById('ap-andgem-result');
  if (!prompt) return;

  if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang gửi tới ĐT...'; }
  try {
    const res = await fetch('/api/android/gemini-worker/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId, mode, newChat, prompt })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Chạy Android Gemini Worker thất bại');
    if (resultEl) {
      resultEl.classList.remove('hidden');
      resultEl.innerHTML = `
        <div class="guide-box">
          <div><strong>💎 ${escapeHtml(data.nodeName || 'Android')}</strong> (${escapeHtml(data.packageName || 'Gemini')}) • ${Math.round((data.durationMs || 0) / 100) / 10}s</div>
          <pre style="white-space:pre-wrap;margin:8px 0 0;">${escapeHtml(data.reply || '')}</pre>
          ${data.imageUrl ? `<div class="mt-8"><img src="${escapeHtml(data.imageUrl)}" alt="Android Gemini Screen" style="max-width:100%;max-height:360px;border-radius:10px;" /></div>` : ''}
        </div>`;
    }
    showToast(`💎 Đã nhận phản hồi từ Gemini trên ${data.nodeName || 'Android'}!`);
  } catch (err) {
    if (resultEl) {
      resultEl.classList.remove('hidden');
      resultEl.innerHTML = `<div class="guide-box">❌ ${escapeHtml(err.message)}</div>`;
    }
    showToast(`❌ ${err.message}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🚀 Gửi tới Gemini Android'; }
  }
});

window.toggleWebAiChannel = async (id, enabled) => {
  await fetch('/api/ai-pool/web-channels', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, enabled })
  });
  fetchMesh();
};

window.deleteWebAiChannel = async (id) => {
  if (!confirm('Xoá kênh AI Bản Web này?')) return;
  await fetch(`/api/ai-pool/web-channels/${encodeURIComponent(id)}`, { method: 'DELETE' });
  showToast('🗑️ Đã xoá kênh AI Bản Web.');
  fetchMesh();
};

let apDragActive = false;
let currentCliOrderList = ['gemini', 'claude', 'codex', 'agy', 'opencode'];

const CLI_TAG_LABELS = {
  gemini: '✨ Gemini',
  claude: '🟠 Claude',
  codex: '⚡ Codex',
  agy: '🚀 Antigravity',
  opencode: '💻 OpenCode'
};

function renderCliOrderTagsRtl(order) {
  const container = document.getElementById('ap-cli-tags-rtl');
  if (!container || apDragActive) return;
  const clean = Array.isArray(order) && order.length > 0 ? [...order] : ['gemini', 'claude', 'codex', 'agy', 'opencode'];
  currentCliOrderList = clean;

  // CSS `flex-direction: row-reverse` places index 0 (#1) on the RIGHT and flows Right -> Left!
  container.innerHTML = clean.map((eng, idx) => `
    <div class="cli-drag-tag" draggable="true" data-cli="${escapeHtml(eng)}" title="Kéo thả sang phải (ưu tiên cao hơn) hoặc sang trái (ưu tiên thấp hơn)">
      <span class="drag-grip">⋮⋮</span>
      <span class="cli-drag-rank">#${idx + 1}</span>
      <span>${escapeHtml(CLI_TAG_LABELS[eng] || eng)}</span>
    </div>
    ${idx < clean.length - 1 ? '<span class="cli-drag-arrow" aria-hidden="true">◀</span>' : ''}
  `).join('');

  let draggedCli = null;
  container.querySelectorAll('.cli-drag-tag').forEach((tag) => {
    tag.addEventListener('dragstart', (e) => {
      apDragActive = true;
      draggedCli = tag.dataset.cli;
      tag.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', draggedCli);
    });
    tag.addEventListener('dragend', () => {
      apDragActive = false;
      tag.classList.remove('dragging');
      container.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'));
    });
    tag.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (tag.dataset.cli !== draggedCli) tag.classList.add('drag-over');
    });
    tag.addEventListener('dragleave', () => tag.classList.remove('drag-over'));
    tag.addEventListener('drop', async (e) => {
      e.preventDefault();
      tag.classList.remove('drag-over');
      const targetCli = tag.dataset.cli;
      if (!draggedCli || draggedCli === targetCli) return;
      const next = [...currentCliOrderList];
      const fromIdx = next.indexOf(draggedCli);
      const toIdx = next.indexOf(targetCli);
      if (fromIdx < 0 || toIdx < 0) return;
      next.splice(fromIdx, 1);
      next.splice(toIdx, 0, draggedCli);
      apDragActive = false;
      renderCliOrderTagsRtl(next);
      const res = await fetch('/api/ai-pool/reorder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'cliOrder', order: next })
      });
      if (res.ok) {
        showToast(`✅ Đã lưu thứ tự xoay vòng CLI: ${next.join(' ← ')}`);
        fetchMesh();
      }
    });
  });
}

function bindCardDragReorder(container, kind) {
  let draggedId = null;
  container.querySelectorAll('.draggable-card').forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      apDragActive = true;
      draggedId = card.dataset.dragId;
      card.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', draggedId);
    });
    card.addEventListener('dragend', () => {
      apDragActive = false;
      card.classList.remove('dragging');
      container.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'));
    });
    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (card.dataset.dragId !== draggedId) card.classList.add('drag-over');
    });
    card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
    card.addEventListener('drop', async (e) => {
      e.preventDefault();
      card.classList.remove('drag-over');
      const targetId = card.dataset.dragId;
      if (!draggedId || draggedId === targetId) return;
      const ids = [...container.querySelectorAll('.draggable-card')].map((el) => el.dataset.dragId);
      const fromIdx = ids.indexOf(draggedId);
      const toIdx = ids.indexOf(targetId);
      if (fromIdx < 0 || toIdx < 0) return;
      ids.splice(fromIdx, 1);
      ids.splice(toIdx, 0, draggedId);
      apDragActive = false;
      const res = await fetch('/api/ai-pool/reorder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, order: ids })
      });
      if (res.ok) {
        showToast('✅ Đã lưu thứ tự ưu tiên mới!');
        fetchMesh();
      }
    });
  });
}

document.getElementById('aipool-rotation-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await fetch('/api/ai-pool/rotation', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      strategy: document.getElementById('ap-rot-strategy').value,
      cliOrder: currentCliOrderList,
      cooldownMinutes: Number(document.getElementById('ap-rot-cooldown').value) || 30,
      safeAntiBan: document.getElementById('ap-rot-safe-antiban').checked,
      fallbackToExternalApi: document.getElementById('ap-rot-fallback-api').checked,
      autoEscalateLocalToApi: document.getElementById('ap-rot-auto-escalate')?.checked !== false,
      preferExternalApiOverLocal: Boolean(document.getElementById('ap-rot-prefer-api')?.checked),
      rotateWithWebAi: document.getElementById('ap-rot-web-ai')?.checked !== false
    })
  });
  if (res.ok) {
    showToast('✅ Đã lưu cấu hình xoay vòng CLI & Tài khoản!');
    fetchMesh();
  }
});

document.getElementById('btn-ap-reset-cooldown')?.addEventListener('click', async () => {
  await fetch('/api/ai-pool/reset-cooldown', { method: 'POST' });
  showToast('♻️ Đã mở khóa cooldown tất cả API & tài khoản CLI!');
  fetchMesh();
});

document.getElementById('aipool-account-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const emailVal = document.getElementById('ap-acc-email').value.trim();
  const noteVal = document.getElementById('ap-acc-label').value.trim();
  if (!emailVal) return showToast('⚠️ Vui lòng nhập Email tài khoản.');
  const body = {
    engine: document.getElementById('ap-acc-engine').value,
    accountEmail: emailVal,
    label: emailVal,
    note: noteVal,
    accountPassword: document.getElementById('ap-acc-password').value,
    twoFaNote: document.getElementById('ap-acc-twofa').value.trim(),
    apiKey: document.getElementById('ap-acc-apikey').value.trim(),
    gmailAppPassword: document.getElementById('ap-acc-app-pass')?.value.trim() || '',
    imapHost: document.getElementById('ap-acc-imap-host')?.value.trim() || 'imap.gmail.com',
    allowAiOtpRead: document.getElementById('ap-acc-allow-otp')?.checked !== false,
    autoSyncToDevices: document.getElementById('ap-acc-auto-sync')?.checked !== false
  };
  const res = await fetch('/api/ai-pool/accounts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error || 'Lỗi thêm tài khoản'}`);
  document.getElementById('ap-acc-label').value = '';
  document.getElementById('ap-acc-email').value = '';
  document.getElementById('ap-acc-password').value = '';
  document.getElementById('ap-acc-twofa').value = '';
  document.getElementById('ap-acc-apikey').value = '';
  if (document.getElementById('ap-acc-app-pass')) document.getElementById('ap-acc-app-pass').value = '';
  showToast(`✅ Đã thêm & đồng bộ mã hóa tài khoản "${data.account?.accountEmail || data.account?.label}" (${data.account?.risk?.badge || 'OK'})!`);
  fetchMesh();
  if (data.account?.risk && data.account.risk.level !== 'low') {
    openRiskWarningModal({
      kind: 'account',
      id: data.account.id,
      name: data.account.accountEmail || data.account.label,
      risk: data.account.risk
    });
  }
});

window.loginCliAccount = async (id) => {
  showToast('⚙️ Đang chạy Tự Setup, Login & Test ứng dụng đi kèm (CLI, Google Drive, GitHub)...');
  const res = await fetch(`/api/ai-pool/accounts/${encodeURIComponent(id)}/login`, { method: 'POST' });
  const data = await res.json();
  if (res.ok) {
    const checkMsg = data.integrationCheck?.summary ? ` • ${data.integrationCheck.summary}` : '';
    showToast(`✅ Đã mở Setup/Login cho ${data.accountEmail || data.label}${checkMsg}`);
    fetchMesh();
  } else {
    showToast(`❌ ${data.error || 'Không mở được cửa sổ đăng nhập'}`);
  }
};

window.changeCliAccountPassword = async (id, emailLabel) => {
  const nextPw = prompt(`🔑 Nhập mật khẩu mới cho tài khoản "${emailLabel}" (sẽ được mã hóa AES-256-GCM tại máy):`);
  if (nextPw === null) return;
  if (nextPw.trim().length < 3) {
    return showToast('⚠️ Mật khẩu mới phải có ít nhất 3 ký tự.');
  }
  const res = await fetch(`/api/ai-pool/accounts/${encodeURIComponent(id)}/password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ newPassword: nextPw.trim() })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error || 'Lỗi đổi mật khẩu'}`);
  showToast(`✅ Đã đổi mật khẩu (mã hóa AES-256) cho ${emailLabel}!`);
  fetchMesh();
};

window.toggleCliAccount = async (id, enabled) => {
  await fetch('/api/ai-pool/accounts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, enabled })
  });
  fetchMesh();
};

window.deleteCliAccount = async (id) => {
  if (!confirm('Xoá tài khoản CLI và thư mục phiên đăng nhập riêng của nó?')) return;
  await fetch(`/api/ai-pool/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
  showToast('🗑️ Đã xoá tài khoản CLI.');
  fetchMesh();
};

// =========================================================
// MESH WATCHDOG & AUTO-HEALING UI
// =========================================================
function renderWatchdog() {
  const wd = getEffectiveSettingsSource()?.watchdog;
  if (!wd) return;
  const s = wd.settings || {};
  const lh = wd.localHealth || {};

  const pill = document.getElementById('wd-status-pill');
  if (pill) {
    if (!s.enabled) {
      pill.textContent = '⏸ Watchdog: Tắt';
      pill.className = 'pill pill-off';
    } else if (lh.status === 'degraded' || (wd.peers || []).some((p) => p.status === 'degraded' || p.status === 'offline')) {
      pill.textContent = '⚠️ Có cảnh báo trong cụm';
      pill.className = 'pill pill-busy';
    } else {
      pill.textContent = '🟢 Đang giám sát 24/7';
      pill.className = 'pill pill-ok';
    }
  }

  const setCheck = (id, val) => {
    const el = document.getElementById(id);
    if (el && document.activeElement !== el) el.checked = Boolean(val);
  };
  setCheck('wd-enabled', s.enabled);
  setCheck('wd-heal-self', s.autoHealSelf);
  setCheck('wd-heal-peers', s.autoHealPeers);
  setCheck('wd-auto-wol', s.autoWolOfflinePeers);
  setCheck('wd-auto-mobile', s.autoUpdateMobile !== false);
  setCheck('chk-auto-model-switch', meshData?.autoModelSwitch !== false);

  const intEl = document.getElementById('wd-interval');
  if (intEl && document.activeElement !== intEl) intEl.value = s.intervalSec || 45;
  const hungEl = document.getElementById('wd-hung-min');
  if (hungEl && document.activeElement !== hungEl) hungEl.value = s.maxTaskHungMin || 15;
  const lastEl = document.getElementById('wd-last-check');
  if (lastEl) {
    lastEl.textContent = lh.checkedAt
      ? `Lần kiểm tra gần nhất: ${new Date(lh.checkedAt).toLocaleTimeString('vi-VN')} • RAM máy này: ${lh.memPct || 0}% • Lag: ${lh.eventLoopLagMs || 0}ms`
      : 'Đang chờ chu kỳ kiểm tra đầu tiên...';
  }

  // Render Self + Peer Nodes health & 1-click rescue actions
  const nodesEl = document.getElementById('wd-nodes-list');
  if (nodesEl) {
    const selfNode = (meshData?.nodes || []).find((n) => n.isSelf);
    const rows = [];
    if (selfNode) {
      rows.push({
        nodeId: selfNode.nodeId,
        nodeName: `${selfNode.nodeName} (Máy này)`,
        status: lh.status || 'healthy',
        meta: `RAM ${lh.memPct || 0}% • Lag ${lh.eventLoopLagMs || 0}ms • Ollama: ${lh.ollamaOk ? 'OK' : 'Tắt'} • Tunnel: ${lh.tunnelOk ? 'OK' : 'Lỗi'}`,
        issues: lh.hungTask ? ['Tác vụ đang treo'] : [],
        isMobile: false
      });
    }
    for (const p of wd.peers || []) {
      rows.push({
        nodeId: p.nodeId,
        nodeName: p.nodeName,
        status: p.status || 'unknown',
        meta: `${p.latencyMs != null ? `Ping ${p.latencyMs}ms` : 'Offline'}${p.memPct != null ? ` • RAM ${p.memPct}%` : ''}${p.lastHealAction ? ` • Cứu hộ cuối: ${p.lastHealAction}` : ''}`,
        issues: p.issues || [],
        isMobile: p.deviceType === 'mobile' || p.platform === 'android'
      });
    }

    nodesEl.innerHTML = rows.map((r) => {
      const badge = r.status === 'healthy' || r.status === 'healed'
        ? '<span class="pill pill-ok">🟢 Khỏe</span>'
        : (r.status === 'degraded' || r.status === 'warning'
          ? '<span class="pill pill-busy">🟡 Có lỗi</span>'
          : '<span class="pill pill-err">🔴 Mất kết nối</span>');
      return `
        <div class="file-item wd-row">
          <div style="min-width:0;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong>${escapeHtml(r.nodeName)}</strong>
              ${badge}
            </div>
            <div class="proj-path">${escapeHtml(r.meta)}</div>
            ${r.issues.length > 0 ? `<div class="small-text" style="color:var(--warn-ink);">⚠️ ${escapeHtml(r.issues.join(' • '))}</div>` : ''}
          </div>
          ${r.isMobile ? '' : `
          <div class="btn-group">
            <button type="button" class="btn btn-xs btn-primary" onclick="healNodeAction('${escapeHtml(r.nodeId)}', 'auto-heal')">🛠️ Tự sửa</button>
            <button type="button" class="btn btn-xs btn-secondary" onclick="healNodeAction('${escapeHtml(r.nodeId)}', 'restart-tunlink')">🔄 Restart TunLink</button>
            <button type="button" class="btn btn-xs btn-ghost" onclick="healNodeAction('${escapeHtml(r.nodeId)}', 'restart-ollama')">🤖 Ollama</button>
            <button type="button" class="btn btn-xs btn-ghost" onclick="healNodeAction('${escapeHtml(r.nodeId)}', 'restart-apps')">🚀 Mở lại App</button>
          </div>`}
        </div>`;
    }).join('');
  }

  // Render Watched Desktop Apps
  const appsEl = document.getElementById('wd-apps-list');
  if (appsEl) {
    const apps = s.watchedApps || [];
    const stateMap = new Map((lh.appStates || []).map((a) => [a.id, a]));
    if (apps.length === 0) {
      appsEl.innerHTML = '<p class="muted small-text">Chưa đăng ký ứng dụng riêng nào. Bấm "+ Ollama", "+ RustDesk" hoặc thêm phần mềm cần chống treo/văng ở trên.</p>';
    } else {
      appsEl.innerHTML = apps.map((a) => {
        const st = stateMap.get(a.id)?.status || a.lastState || 'unknown';
        const badge = st === 'ok' || st === 'restarted'
          ? '<span class="pill pill-ok">🟢 Đang chạy</span>'
          : (st === 'frozen'
            ? '<span class="pill pill-busy">🟠 Bị treo</span>'
            : (st === 'crashed' ? '<span class="pill pill-err">🔴 Đã văng</span>' : '<span class="pill pill-idle">Chờ quét</span>'));
        return `
          <div class="file-item">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>${escapeHtml(a.name)}</strong>
                ${badge}
                <span class="muted small-text">Đã tự khôi phục: ${a.restartCount || 0} lần</span>
              </div>
              <div class="proj-path">Tiến trình: <code>${escapeHtml(a.processName || '-')}</code> • Lệnh mở: <code>${escapeHtml(a.startCommand || '-')}</code>${a.checkUrl ? ` • Probe: ${escapeHtml(a.checkUrl)}` : ''}</div>
            </div>
            <button type="button" class="btn btn-danger-xs" onclick="deleteWatchedApp('${escapeHtml(a.id)}')">Xoá</button>
          </div>`;
      }).join('');
    }
  }

  // Render Watchdog Incident History
  const incEl = document.getElementById('wd-incidents-list');
  if (incEl) {
    const list = wd.incidents || [];
    if (list.length === 0) {
      incEl.innerHTML = '<p class="muted small-text">Hệ thống ổn định — chưa ghi nhận sự cố treo/văng nào.</p>';
    } else {
      incEl.innerHTML = list.slice(0, 20).map((i) => `
        <div class="file-item">
          <div>
            <strong>${i.healed ? '✅' : (i.severity === 'critical' ? '🚨' : '⚠️')} [${escapeHtml(i.sourceNode)} → ${escapeHtml(i.targetNode)}] ${escapeHtml(i.issue)}</strong>
            <div class="proj-path">Hành động: ${escapeHtml(i.action)}${i.detail ? ` — ${escapeHtml(i.detail)}` : ''}</div>
          </div>
          <span class="muted small-text">${new Date(i.at).toLocaleString('vi-VN')}</span>
        </div>`).join('');
    }
  }
}

document.getElementById('wd-settings-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await slotApiFetch('/api/watchdog/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      enabled: document.getElementById('wd-enabled').checked,
      autoHealSelf: document.getElementById('wd-heal-self').checked,
      autoHealPeers: document.getElementById('wd-heal-peers').checked,
      autoWolOfflinePeers: document.getElementById('wd-auto-wol').checked,
      autoUpdateMobile: Boolean(document.getElementById('wd-auto-mobile')?.checked),
      intervalSec: Number(document.getElementById('wd-interval').value) || 45,
      maxTaskHungMin: Number(document.getElementById('wd-hung-min').value) || 15
    })
  });
  if (res.ok) {
    showToast('✅ Đã lưu cấu hình chế độ Watchdog!');
    focusedSlotSettings = null;
    fetchMesh();
  }
});

document.getElementById('btn-wd-scan')?.addEventListener('click', async () => {
  showToast('🩺 Watchdog đang quét sức khỏe toàn mạng & tự sửa lỗi...');
  const res = await slotApiFetch('/api/watchdog/scan', { method: 'POST' });
  if (res.ok) {
    showToast('✅ Watchdog đã hoàn tất kiểm tra toàn cụm!');
    focusedSlotSettings = null;
    fetchMesh();
  }
});

document.querySelectorAll('.wd-preset-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.getElementById('wd-app-name').value = btn.dataset.name || '';
    document.getElementById('wd-app-proc').value = btn.dataset.proc || '';
    document.getElementById('wd-app-cmd').value = btn.dataset.cmd || '';
    document.getElementById('wd-app-url').value = btn.dataset.url || '';
  });
});

document.getElementById('wd-app-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await slotApiFetch('/api/watchdog/apps', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: document.getElementById('wd-app-name').value.trim(),
      processName: document.getElementById('wd-app-proc').value.trim(),
      startCommand: document.getElementById('wd-app-cmd').value.trim(),
      checkUrl: document.getElementById('wd-app-url').value.trim()
    })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error || 'Lỗi thêm ứng dụng'}`);
  document.getElementById('wd-app-name').value = '';
  document.getElementById('wd-app-proc').value = '';
  document.getElementById('wd-app-cmd').value = '';
  document.getElementById('wd-app-url').value = '';
  showToast(`🛡️ Watchdog đã bắt đầu bảo vệ "${data.app?.name}" khỏi treo & văng!`);
  focusedSlotSettings = null;
  fetchMesh();
});

window.deleteWatchedApp = async (id) => {
  await fetch(`/api/watchdog/apps/${encodeURIComponent(id)}`, { method: 'DELETE' });
  showToast('🗑️ Đã gỡ ứng dụng khỏi danh sách Watchdog.');
  fetchMesh();
};

window.healNodeAction = async (targetNodeId, action) => {
  showToast(`🛠️ Đang gửi lệnh cứu hộ [${action}]...`);
  const res = await fetch('/api/watchdog/heal-node', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId, action })
  });
  const data = await res.json();
  if (res.ok && data.ok !== false) {
    showToast(`✅ ${data.message || 'Đã gửi lệnh tự sửa lỗi thành công!'}`);
    if (data.restarting) {
      safeReloadAfterUpdate({
        reason: 'watchdog-heal',
        minDelayMs: 6500,
        expectedBootChange: true,
        message: `🛠️ ${data.message || 'Đang khởi động lại TunLink...'}`
      });
    }
  } else {
    showToast(`❌ ${data.error || data.message || 'Không gửi được lệnh sửa lỗi'}`);
  }
  fetchMesh();
};

// =========================================================
// LIVE AI ACTIVITY MATRIX & DATA-FLOW MAP
// =========================================================
let matrixFastTimer = null;

function renderAiMatrix(mat) {
  if (!mat) return;
  const pill = document.getElementById('matrix-live-pill');
  const nodesEl = document.getElementById('ai-matrix-nodes');
  const flowsEl = document.getElementById('ai-matrix-flows');
  const countEl = document.getElementById('matrix-flow-count');

  if (pill) {
    pill.textContent = mat.summary || '🟢 Cụm sẵn sàng';
    pill.className = `pill ${mat.activeCount > 0 ? 'pill-busy' : 'pill-ok'}`;
  }

  if (nodesEl) {
    const list = mat.nodes || [];
    if (list.length === 0) {
      nodesEl.innerHTML = '<p class="muted small-text">Chưa có máy nào trong mạng.</p>';
    } else {
      nodesEl.innerHTML = list.map((n) => {
        const stLabel =
          n.state === 'running'
            ? '<span class="pill pill-busy">⚡ Đang chạy</span>'
            : (n.state === 'error'
              ? '<span class="pill pill-err">⚠️ Lỗi</span>'
              : (n.state === 'offline'
                ? '<span class="pill pill-off">Offline</span>'
                : '<span class="pill pill-ok">🟢 Sẵn sàng</span>'));
        const hwStr = n.deviceType === 'cloud'
          ? '0% RAM/GPU máy'
          : (n.deviceType === 'mobile'
            ? 'Android Agent'
            : `${n.vramGb ? `${n.vramGb}GB VRAM` : `${n.ramGb || 0}GB RAM`}`);
        const cliStr = (n.clis || []).length > 0 ? `CLIs: ${n.clis.slice(0, 4).join(', ')}` : '';
        return `
          <div class="matrix-node state-${escapeHtml(n.state)} color-${escapeHtml(n.actionColor || 'blue')}">
            <div class="matrix-node-top">
              <div class="matrix-node-id">
                <span class="matrix-node-icon">${escapeHtml(n.icon || '💻')}</span>
                <div style="min-width:0;">
                  <div class="matrix-node-name">${escapeHtml(n.nodeName)}${n.isSelf ? ' ★' : ''}</div>
                  <div class="muted" style="font-size:0.71rem;">${escapeHtml(n.activeEngine || 'idle')}</div>
                </div>
              </div>
              ${stLabel}
            </div>
            <div class="matrix-model-tag" title="${escapeHtml(n.activeModel || '')}">🧠 ${escapeHtml(n.activeModel || 'Sẵn sàng')}</div>
            <div class="matrix-action-box">
              <div class="matrix-action-label">${escapeHtml(n.actionIcon || '💤')} <span>${escapeHtml(n.actionLabel || 'Đang rảnh')}</span></div>
              ${n.detail ? `<div class="matrix-action-detail" title="${escapeHtml(n.detail)}">${escapeHtml(n.detail)}</div>` : ''}
            </div>
            <div class="matrix-node-foot">
              <span>${escapeHtml(hwStr)}</span>
              <span>${escapeHtml(cliStr)}</span>
            </div>
          </div>`;
      }).join('');
    }
  }

  const flows = mat.flows || [];
  if (countEl) {
    countEl.textContent = `${mat.activeCount || 0} đang chạy • ${flows.length} gần nhất`;
  }
  if (flowsEl) {
    if (flows.length === 0) {
      flowsEl.innerHTML = '<p class="muted small-text">Chưa có luồng hoạt động nào. Khi anh giao lệnh cho AI, toàn bộ đường đi dữ liệu (lấy file, gọi API, chạy model, gửi patch...) sẽ hiện trực tiếp tại đây!</p>';
    } else {
      flowsEl.innerHTML = flows.slice(0, 14).map((f) => {
        const cls = f.status === 'running' ? 'is-running' : (f.status === 'error' ? 'is-error' : 'is-done');
        const durSec = ((f.liveDurationMs || f.durationMs || 0) / 1000).toFixed(1);
        const stBadge = f.status === 'running'
          ? `<span class="pill pill-busy">⏳ ${durSec}s</span>`
          : (f.status === 'error'
            ? `<span class="pill pill-err">❌ ${durSec}s</span>`
            : `<span class="pill pill-ok">✅ ${durSec}s</span>`);
        const sameNode = f.fromNodeId && f.fromNodeId === f.toNodeId;
        return `
          <div class="matrix-flow-row ${cls}">
            <div class="matrix-flow-endpoint" title="${escapeHtml(f.fromNodeName)}">🔹 ${escapeHtml(f.fromNodeName)}</div>
            <div class="matrix-flow-beam">
              <div class="matrix-flow-badge">${escapeHtml(f.icon || '⚡')} ${escapeHtml(f.actionLabel)}${f.model ? ` • <code>${escapeHtml(f.model)}</code>` : ''}</div>
              <div class="matrix-flow-line"></div>
              ${f.detail ? `<div class="matrix-flow-sub" title="${escapeHtml(f.detail)}">${escapeHtml(f.detail)}</div>` : ''}
            </div>
            <div class="matrix-flow-endpoint" style="text-align:right;" title="${escapeHtml(f.toNodeName)}">${sameNode ? '📍 Tại chỗ' : `▶ ${escapeHtml(f.toNodeName)}`}</div>
            <div>${stBadge}</div>
          </div>`;
      }).join('');
    }
  }

  // Also render compact Live System Activity Matrix in Right Sidebar Module + 9Router Topology Graph
  renderSideAiMatrix(mat);
  if (window.TunLinkTopology && typeof window.TunLinkTopology.update === 'function') {
    window.TunLinkTopology.update(meshData, mat);
  }

  // Adaptive fast polling (1.5s) while any AI flow is actively running in foreground!
  if (mat.activeCount > 0 && !matrixFastTimer) {
    matrixFastTimer = setInterval(async () => {
      if (document.hidden) return;
      try {
        const res = await fetch('/api/matrix');
        if (!res.ok) return;
        const fresh = await res.json();
        renderAiMatrix(fresh);
        if ((fresh.activeCount || 0) === 0 && matrixFastTimer) {
          clearInterval(matrixFastTimer);
          matrixFastTimer = null;
        }
      } catch {}
    }, 1500);
  }
}

function renderSideAiMatrix(mat) {
  if (!mat) return;
  const pill = document.getElementById('side-matrix-live-pill');
  const nodesEl = document.getElementById('side-matrix-nodes');
  const flowsEl = document.getElementById('side-matrix-flows');
  const countEl = document.getElementById('side-matrix-flow-count');

  if (pill) {
    pill.textContent = mat.activeCount > 0 ? `⚡ ${mat.activeCount} đang chạy` : '🟢 Sẵn sàng';
    pill.className = `pill ${mat.activeCount > 0 ? 'pill-busy' : 'pill-ok'}`;
  }
  if (nodesEl) {
    const list = mat.nodes || [];
    if (list.length === 0) {
      nodesEl.innerHTML = '<p class="muted small-text">Chưa có máy nào trong cụm.</p>';
    } else {
      nodesEl.innerHTML = list.map((n) => {
        const dot = n.state === 'running' ? '⚡' : (n.state === 'error' ? '⚠️' : (n.online ? '🟢' : '⚪'));
        return `
          <div class="side-mnode state-${escapeHtml(n.state)}">
            <div class="side-mnode-top">
              <span class="side-mnode-name" title="${escapeHtml(n.nodeName)}">${escapeHtml(n.icon || '💻')} ${escapeHtml(n.nodeName)}${n.isSelf ? ' ★' : ''}</span>
              <span>${dot}</span>
            </div>
            <div class="side-mnode-meta">
              <span title="${escapeHtml(n.activeModel || '')}">🧠 ${escapeHtml(n.activeModel || 'Sẵn sàng')}</span>
              <span class="muted">${escapeHtml(n.activeEngine || 'idle')}</span>
            </div>
            <div class="side-mnode-act" title="${escapeHtml(n.detail || n.actionLabel || '')}">${escapeHtml(n.actionIcon || '💤')} ${escapeHtml(n.actionLabel || 'Đang rảnh')}${n.detail ? ` — ${escapeHtml(n.detail)}` : ''}</div>
          </div>`;
      }).join('');
    }
  }
  const flows = mat.flows || [];
  if (countEl) {
    countEl.textContent = `${mat.activeCount || 0} chạy • ${flows.length} gần đây`;
  }
  if (flowsEl) {
    if (flows.length === 0) {
      flowsEl.innerHTML = '<div class="muted small-text">Chưa có luồng xử lý nào gần đây.</div>';
    } else {
      flowsEl.innerHTML = flows.slice(0, 6).map((f) => {
        const cls = f.status === 'running' ? 'is-running' : (f.status === 'error' ? 'is-error' : 'is-done');
        const durSec = ((f.liveDurationMs || f.durationMs || 0) / 1000).toFixed(1);
        const stIcon = f.status === 'running' ? '⏳' : (f.status === 'error' ? '❌' : '✅');
        return `
          <div class="side-mflow ${cls}" title="${escapeHtml(f.detail || f.actionLabel || '')}">
            <span class="side-mflow-text">${escapeHtml(f.icon || '⚡')} <strong>${escapeHtml(f.fromNodeName)}</strong> → <strong>${escapeHtml(f.toNodeName)}</strong>: ${escapeHtml(f.actionLabel)}</span>
            <span class="muted" style="flex-shrink:0;">${stIcon} ${durSec}s</span>
          </div>`;
      }).join('');
    }
  }
}

document.getElementById('btn-matrix-clear')?.addEventListener('click', async () => {
  const res = await fetch('/api/matrix/clear', { method: 'POST' });
  if (res.ok) {
    const data = await res.json();
    renderAiMatrix(data.liveMatrix);
    showToast('🧹 Đã xoá lịch sử luồng cũ trên bản đồ ma trận.');
  }
});

document.getElementById('btn-side-matrix-clear')?.addEventListener('click', async () => {
  const res = await fetch('/api/matrix/clear', { method: 'POST' });
  if (res.ok) {
    const data = await res.json();
    renderAiMatrix(data.liveMatrix);
    showToast('🧹 Đã xoá luồng cũ trên ma trận hệ thống.');
  }
});

// =========================================================
// NUMERIC PAIRING PASSWORD (MASKED — CLICK TO REVEAL)
// =========================================================
let pairPasswordRevealed = false;
let pairRevealAutoHideTimer = null;

function renderPairPasswordDisplay() {
  const codeEl = document.getElementById('pair-password-display');
  const hintEl = document.getElementById('pair-reveal-hint');
  const eyeBtn = document.getElementById('btn-toggle-pass-eye');
  const copyBtn = document.getElementById('btn-copy-pass');
  const regenBtn = document.getElementById('btn-regen-pass');
  const revealBox = document.getElementById('btn-reveal-pass-box');
  const customForm = document.getElementById('custom-pass-form');
  if (!codeEl) return;

  const targetNodeId = getFocusedSlotNode()?.nodeId || meshData?.selfNodeId || '';
  const verified = getVerifiedOwnPinInfo(targetNodeId);
  const raw = verified?.pin || '';

  if (!raw) {
    pairPasswordRevealed = false;
    codeEl.textContent = '🔒 Chỉ xem trực tiếp trên máy đó';
    codeEl.className = 'pair-code-masked';
    if (hintEl) hintEl.textContent = 'Mở trên chính máy đó để xem';
    if (revealBox) revealBox.disabled = true;
    if (eyeBtn) eyeBtn.classList.add('hidden');
    if (copyBtn) copyBtn.classList.add('hidden');
    if (regenBtn) regenBtn.classList.add('hidden');
    if (customForm) customForm.classList.add('hidden');
    return;
  }

  if (revealBox) revealBox.disabled = false;
  if (eyeBtn) eyeBtn.classList.remove('hidden');
  if (copyBtn) copyBtn.classList.remove('hidden');
  if (regenBtn) regenBtn.classList.remove('hidden');
  if (customForm) customForm.classList.remove('hidden');

  if (pairPasswordRevealed && raw) {
    codeEl.textContent = raw;
    codeEl.className = 'pair-code-visible';
    if (hintEl) hintEl.textContent = '🙈 Bấm để ẩn';
    if (eyeBtn) eyeBtn.textContent = '🙈';
  } else {
    const masked = raw ? raw.replace(/[0-9A-Za-z]/g, '•') : '•••-•••';
    codeEl.textContent = masked;
    codeEl.className = 'pair-code-masked';
    if (hintEl) hintEl.textContent = '👁️ Bấm để xem';
    if (eyeBtn) eyeBtn.textContent = '👁️';
  }
}

function togglePairPasswordReveal() {
  const targetNodeId = getFocusedSlotNode()?.nodeId || meshData?.selfNodeId || '';
  if (!getVerifiedOwnPinInfo(targetNodeId)) {
    return showToast('🔒 Mã PIN chỉ xem được khi trình duyệt mở trên chính máy đó.');
  }
  pairPasswordRevealed = !pairPasswordRevealed;
  clearTimeout(pairRevealAutoHideTimer);
  if (pairPasswordRevealed) {
    pairRevealAutoHideTimer = setTimeout(() => {
      pairPasswordRevealed = false;
      renderPairPasswordDisplay();
    }, 45000);
  }
  renderPairPasswordDisplay();
}

document.getElementById('btn-reveal-pass-box')?.addEventListener('click', togglePairPasswordReveal);
document.getElementById('btn-toggle-pass-eye')?.addEventListener('click', togglePairPasswordReveal);

// =========================================================
// VIRTUAL NUMERIC KEYPAD MODAL FOR LAN / PEER PAIRING
// =========================================================
const keypadState = {
  mode: 'initiate', // 'initiate' | 'approve' | 'control-unlock'
  targetNodeId: '',
  targetNodeName: '',
  targetUrl: '',
  reqId: '',
  digits: '',
  masked: false,
  onUnlocked: null
};

function formatKeypadDigits(digits) {
  const clean = String(digits || '').replace(/\D+/g, '').slice(0, 12);
  if (clean.length === 6) return `${clean.slice(0, 3)}-${clean.slice(3)}`;
  if (clean.length === 8) return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  return clean;
}

function syncKeypadInput() {
  const input = document.getElementById('keypad-code-input');
  if (!input) return;
  input.type = keypadState.masked ? 'password' : 'text';
  input.value = keypadState.masked ? keypadState.digits : formatKeypadDigits(keypadState.digits);
}

window.openPairKeypadModal = function (mode, payload = {}) {
  keypadState.mode = mode === 'approve'
    ? 'approve'
    : mode === 'control-unlock'
    ? 'control-unlock'
    : 'initiate';
  keypadState.targetNodeId = payload.targetNodeId || '';
  keypadState.targetNodeName = payload.targetNodeName || payload.fromNodeName || 'Máy đích';
  keypadState.targetUrl = payload.targetUrl || '';
  keypadState.reqId = payload.reqId || '';
  keypadState.digits = '';
  keypadState.masked = false;
  keypadState.onUnlocked = typeof payload.onUnlocked === 'function' ? payload.onUnlocked : null;

  const titleEl = document.getElementById('keypad-modal-title');
  const subEl = document.getElementById('keypad-modal-sub');
  const errEl = document.getElementById('keypad-error');
  const submitBtn = document.getElementById('btn-keypad-submit');

  if (titleEl) {
    titleEl.textContent = keypadState.mode === 'approve'
      ? `✅ Xác nhận liên kết: ${keypadState.targetNodeName}`
      : keypadState.mode === 'control-unlock'
      ? `🔑 Xin cấp quyền điều khiển: ${keypadState.targetNodeName}`
      : `🔗 Kết nối tới ${keypadState.targetNodeName}`;
  }
  if (subEl) {
    subEl.textContent = keypadState.mode === 'approve'
      ? `Nhập mã số ghép đôi của ${keypadState.targetNodeName} bằng bàn phím ảo bên dưới`
      : keypadState.mode === 'control-unlock'
      ? `Nhập Mã PIN điều khiển do chủ máy ${keypadState.targetNodeName} cung cấp`
      : `Nhập mã số ghép đôi hiển thị trên ${keypadState.targetNodeName} (${keypadState.targetUrl || 'LAN'})`;
  }
  if (submitBtn) {
    submitBtn.textContent = keypadState.mode === 'approve'
      ? '✅ Xác nhận liên kết'
      : keypadState.mode === 'control-unlock'
      ? '🔓 Xác nhận cấp quyền'
      : '🔗 Kết nối ngay';
    submitBtn.disabled = false;
  }
  if (errEl) {
    errEl.classList.add('hidden');
    errEl.textContent = '';
  }

  syncKeypadInput();
  document.getElementById('pair-keypad-modal')?.classList.remove('hidden');
  document.getElementById('keypad-code-input')?.focus();
};

function closePairKeypadModal() {
  document.getElementById('pair-keypad-modal')?.classList.add('hidden');
  keypadState.digits = '';
  keypadState.onUnlocked = null;
}

async function submitPairKeypad() {
  const errEl = document.getElementById('keypad-error');
  const submitBtn = document.getElementById('btn-keypad-submit');
  const code = keypadState.digits.trim();
  if (code.length < 4) {
    if (errEl) {
      errEl.textContent = keypadState.mode === 'control-unlock'
        ? 'Vui lòng nhập ít nhất 4 chữ số Mã PIN điều khiển.'
        : 'Vui lòng nhập ít nhất 4 chữ số của máy đích.';
      errEl.classList.remove('hidden');
    }
    return;
  }
  if (errEl) errEl.classList.add('hidden');
  if (submitBtn) submitBtn.disabled = true;

  try {
    let res;
    if (keypadState.mode === 'approve') {
      res = await fetch('/api/pair/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reqId: keypadState.reqId, requesterPassword: code })
      });
    } else if (keypadState.mode === 'control-unlock') {
      res = await fetch('/api/mesh/control-acl/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetNodeId: keypadState.targetNodeId, pin: code })
      });
    } else {
      res = await fetch('/api/pair/initiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetNodeId: keypadState.targetNodeId,
          targetNodeName: keypadState.targetNodeName,
          targetUrl: keypadState.targetUrl,
          targetPassword: code
        })
      });
    }
    const data = await res.json();
    if (!res.ok) {
      if (errEl) {
        errEl.textContent = `❌ ${data.error || (keypadState.mode === 'control-unlock' ? 'Mã PIN điều khiển không đúng' : 'Mã số không đúng hoặc kết nối thất bại')}`;
        errEl.classList.remove('hidden');
      }
      return;
    }

    if (keypadState.mode === 'control-unlock') {
      const unlockCallback = keypadState.onUnlocked;
      closePairKeypadModal();
      showToast(data.message || '🔓 Đã mở khóa quyền điều khiển!');
      await fetchMesh();
      if (typeof unlockCallback === 'function') {
        try { await unlockCallback(); } catch {}
      }
      return;
    }

    closePairKeypadModal();
    lastPendingFingerprint = '';
    lastDiscoveredFingerprint = '';
    if (keypadState.mode === 'approve') {
      showToast(data.waitingClaim ? `⏳ ${data.message}` : `🎉 Đã liên kết thành công với ${data.peer?.nodeName || keypadState.targetNodeName}!`);
    } else {
      showToast(data.paired ? `🎉 ${data.message || 'Đã liên kết thành công!'}` : `✅ ${data.message || 'Đã gửi yêu cầu kết nối!'}`);
    }
    fetchMesh();
    if (data.paired) setTimeout(fetchMesh, 1400);
  } catch (err) {
    if (errEl) {
      errEl.textContent = `❌ Lỗi mạng: ${err.message}`;
      errEl.classList.remove('hidden');
    }
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

document.getElementById('pair-numpad-grid')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.numpad-key');
  if (!btn) return;
  const digit = btn.dataset.digit;
  const action = btn.dataset.action;
  if (digit !== undefined) {
    if (keypadState.digits.length < 12) {
      keypadState.digits += digit;
      syncKeypadInput();
    }
  } else if (action === 'backspace') {
    keypadState.digits = keypadState.digits.slice(0, -1);
    syncKeypadInput();
  } else if (action === 'clear') {
    keypadState.digits = '';
    syncKeypadInput();
  }
  document.getElementById('keypad-error')?.classList.add('hidden');
});

document.getElementById('keypad-code-input')?.addEventListener('input', (e) => {
  keypadState.digits = String(e.target.value || '').replace(/\D+/g, '').slice(0, 12);
  syncKeypadInput();
});

document.getElementById('keypad-code-input')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    submitPairKeypad();
  } else if (e.key === 'Escape') {
    closePairKeypadModal();
  }
});

document.getElementById('btn-keypad-toggle-mask')?.addEventListener('click', () => {
  keypadState.masked = !keypadState.masked;
  syncKeypadInput();
});
document.getElementById('btn-keypad-close')?.addEventListener('click', closePairKeypadModal);
document.getElementById('btn-keypad-cancel')?.addEventListener('click', closePairKeypadModal);
document.getElementById('btn-keypad-submit')?.addEventListener('click', submitPairKeypad);
document.getElementById('pair-keypad-modal')?.addEventListener('click', (e) => {
  if (e.target.id === 'pair-keypad-modal') closePairKeypadModal();
});

// =========================================================
// MODULAR RIGHT SIDEBAR (Drag-and-Drop Reorder, Add/Remove)
// =========================================================
const SIDE_MODULES_STORAGE_KEY = 'tunlink_side_modules_v1';
const SIDE_MODULES_CATALOG = [
  { id: 'mod-matrix', icon: '🗺️', title: 'Ma trận Hệ thống Xử lý (Live)', desc: 'Theo dõi trực tiếp các máy AI đang xử lý việc gì & luồng dữ liệu.' },
  { id: 'mod-quick-chat', icon: '💬', title: 'Chat nhanh giao việc AI', desc: 'Nhắn lệnh nhanh để giao việc ngay cho AI Swarm hoặc 1 máy cụ thể.' },
  { id: 'mod-worklog', icon: '📋', title: 'Log công việc & Báo cáo AI', desc: 'Nơi tập trung báo cáo cá nhân của mọi AI sau khi làm xong.' },
  { id: 'mod-pair-pass', icon: '🔐', title: 'Mã PIN & Quyền Điều khiển', desc: 'Mã PIN điều khiển, danh sách máy được phép điều khiển, QR điện thoại & cài đặt máy.' },
  { id: 'mod-swarms', icon: '🐝', title: 'Swarm của tôi', desc: 'Danh sách Swarm đã tham gia, chuyển Swarm hoạt động, đổi tên hoặc rời Swarm.' },
  { id: 'mod-nodes', icon: '🖥️', title: 'Máy đã liên kết', desc: 'Danh sách các máy trong cụm và nút thao tác nhanh.' },
  { id: 'mod-remote', icon: '🌐', title: 'Domain cố định & Cloudflare', desc: 'Thiết lập tên miền truy cập từ xa và Quick Tunnel.' },
  { id: 'mod-projects', icon: '📁', title: 'Dự án trên máy này', desc: 'Quản lý danh sách thư mục dự án cục bộ cho AI truy cập.' }
];
const DEFAULT_SIDE_MODULES = SIDE_MODULES_CATALOG.map((m) => m.id).filter((id) => id !== 'mod-worklog');
let activeSideModules = [];
let sidebarSyncedFromServer = false;

function loadLocalSideModules() {
  try {
    const raw = localStorage.getItem(SIDE_MODULES_STORAGE_KEY);
    if (!raw) return [...DEFAULT_SIDE_MODULES];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_SIDE_MODULES];
    const validSet = new Set(DEFAULT_SIDE_MODULES);
    return parsed.filter((id) => validSet.has(id));
  } catch {
    return [...DEFAULT_SIDE_MODULES];
  }
}

function saveSideModules(list, syncServer = true) {
  const validSet = new Set(DEFAULT_SIDE_MODULES);
  const deduped = [];
  for (const id of list) {
    if (validSet.has(id) && !deduped.includes(id)) deduped.push(id);
  }
  activeSideModules = deduped;
  try {
    localStorage.setItem(SIDE_MODULES_STORAGE_KEY, JSON.stringify(deduped));
  } catch {}
  if (syncServer) {
    fetch('/api/ui/sidebar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modules: deduped })
    }).catch(() => {});
  }
}

function applySidebarLayout(visibleIds) {
  const container = document.getElementById('side-modules-container');
  if (!container) return;
  const allEls = new Map();
  container.querySelectorAll('.side-module[data-module-id]').forEach((el) => {
    allEls.set(el.dataset.moduleId, el);
  });

  // Remove old empty notice if present
  container.querySelector('.side-empty-dock')?.remove();

  // Append active modules in exact user-preferred order
  const shownSet = new Set(visibleIds);
  for (const id of visibleIds) {
    const el = allEls.get(id);
    if (el) {
      if (id === 'mod-swarms' && !hasMultiSwarmData()) {
        el.classList.add('hidden');
      } else {
        el.classList.remove('hidden');
      }
      container.appendChild(el);
    }
  }
  // Hide removed modules
  for (const [id, el] of allEls.entries()) {
    if (!shownSet.has(id)) {
      el.classList.add('hidden');
    }
  }

  if (visibleIds.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'side-empty-dock';
    empty.innerHTML = 'Chưa có module nào trên thanh phải.<br/><button type="button" class="btn btn-primary btn-xs mt-8" onclick="openModulePickerModal()">➕ Thêm Module ngay</button>';
    container.appendChild(empty);
  }
}

function syncSidebarModulesFromServer(serverModules) {
  if (sidebarSyncedFromServer) return;
  sidebarSyncedFromServer = true;
  const hasLocal = Boolean(localStorage.getItem(SIDE_MODULES_STORAGE_KEY));
  if (!hasLocal && Array.isArray(serverModules)) {
    saveSideModules(serverModules, false);
    applySidebarLayout(activeSideModules);
  }
}

function renderModulePickerList() {
  const listEl = document.getElementById('module-picker-list');
  if (!listEl) return;
  const activeSet = new Set(activeSideModules);
  listEl.innerHTML = SIDE_MODULES_CATALOG.map((m) => {
    const isOn = activeSet.has(m.id);
    return `
      <div class="module-picker-item ${isOn ? 'is-active' : ''}">
        <div class="module-picker-info">
          <strong>${m.icon} ${escapeHtml(m.title)}</strong>
          <span class="muted small-text">${escapeHtml(m.desc)}</span>
        </div>
        <button type="button" class="btn btn-xs ${isOn ? 'btn-danger-xs' : 'btn-primary'}" onclick="toggleSideModule('${m.id}')">
          ${isOn ? '✕ Gỡ' : '➕ Thêm'}
        </button>
      </div>`;
  }).join('');
}

window.openModulePickerModal = function () {
  renderModulePickerList();
  document.getElementById('module-picker-modal')?.classList.remove('hidden');
};

function closeModulePickerModal() {
  document.getElementById('module-picker-modal')?.classList.add('hidden');
}

window.toggleSideModule = function (moduleId) {
  if (activeSideModules.includes(moduleId)) {
    const next = activeSideModules.filter((id) => id !== moduleId);
    saveSideModules(next);
    applySidebarLayout(activeSideModules);
    showToast('Đã gỡ module khỏi thanh phải (có thể thêm lại bất cứ lúc nào).');
  } else {
    const next = [moduleId, ...activeSideModules];
    saveSideModules(next);
    applySidebarLayout(activeSideModules);
    showToast('✅ Đã thêm module vào thanh phải!');
  }
  renderModulePickerList();
};

function moveSideModule(moduleId, delta) {
  const idx = activeSideModules.indexOf(moduleId);
  if (idx < 0) return;
  const targetIdx = idx + delta;
  if (targetIdx < 0 || targetIdx >= activeSideModules.length) return;
  const next = [...activeSideModules];
  const [moved] = next.splice(idx, 1);
  next.splice(targetIdx, 0, moved);
  saveSideModules(next);
  applySidebarLayout(activeSideModules);
}

function initModularRightSidebar() {
  activeSideModules = loadLocalSideModules();
  applySidebarLayout(activeSideModules);

  const container = document.getElementById('side-modules-container');
  if (!container) return;

  let draggedId = null;
  let dragAllowed = false;

  // Only permit drag when grabbing header/handle so inputs & text selection work normally
  container.addEventListener('pointerdown', (e) => {
    dragAllowed = Boolean(e.target.closest('.mod-drag-handle, .side-mod-title-group'));
  });
  container.addEventListener('pointerup', () => { dragAllowed = false; });

  container.addEventListener('click', (e) => {
    const modEl = e.target.closest('.side-module[data-module-id]');
    if (!modEl) return;
    const modId = modEl.dataset.moduleId;
    if (e.target.closest('.mod-remove-btn')) {
      const next = activeSideModules.filter((id) => id !== modId);
      saveSideModules(next);
      applySidebarLayout(activeSideModules);
      showToast('Đã gỡ module khỏi thanh phải. Bấm "➕ Thêm Module" để bật lại.');
    } else if (e.target.closest('.mod-move-up')) {
      moveSideModule(modId, -1);
    } else if (e.target.closest('.mod-move-down')) {
      moveSideModule(modId, 1);
    }
  });

  container.addEventListener('dragstart', (e) => {
    const modEl = e.target.closest('.side-module[data-module-id]');
    if (!modEl || !dragAllowed) {
      e.preventDefault();
      return;
    }
    draggedId = modEl.dataset.moduleId;
    modEl.classList.add('dragging');
    try {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', draggedId);
    } catch {}
  });

  container.addEventListener('dragend', () => {
    draggedId = null;
    dragAllowed = false;
    container.querySelectorAll('.side-module').forEach((el) => {
      el.classList.remove('dragging', 'drag-over');
    });
  });

  container.addEventListener('dragover', (e) => {
    if (!draggedId) return;
    const targetEl = e.target.closest('.side-module[data-module-id]');
    if (!targetEl || targetEl.dataset.moduleId === draggedId) return;
    e.preventDefault();
    container.querySelectorAll('.side-module.drag-over').forEach((el) => {
      if (el !== targetEl) el.classList.remove('drag-over');
    });
    targetEl.classList.add('drag-over');
  });

  container.addEventListener('dragleave', (e) => {
    const targetEl = e.target.closest('.side-module[data-module-id]');
    if (targetEl) targetEl.classList.remove('drag-over');
  });

  container.addEventListener('drop', (e) => {
    if (!draggedId) return;
    e.preventDefault();
    const targetEl = e.target.closest('.side-module[data-module-id]');
    container.querySelectorAll('.side-module.drag-over').forEach((el) => el.classList.remove('drag-over'));
    if (!targetEl) return;
    const targetId = targetEl.dataset.moduleId;
    if (!targetId || targetId === draggedId) return;

    const next = [...activeSideModules];
    const fromIdx = next.indexOf(draggedId);
    const toIdx = next.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    saveSideModules(next);
    applySidebarLayout(activeSideModules);
    showToast('✅ Đã lưu thứ tự module thanh bên phải!');
  });

  document.getElementById('btn-open-module-picker')?.addEventListener('click', openModulePickerModal);
  document.getElementById('btn-module-picker-close')?.addEventListener('click', closeModulePickerModal);
  document.getElementById('btn-module-picker-done')?.addEventListener('click', closeModulePickerModal);
  document.getElementById('module-picker-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'module-picker-modal') closeModulePickerModal();
  });
  document.getElementById('btn-module-reset-default')?.addEventListener('click', () => {
    saveSideModules([...DEFAULT_SIDE_MODULES]);
    applySidebarLayout(activeSideModules);
    renderModulePickerList();
    showToast('↺ Đã khôi phục mặc định toàn bộ module thanh phải!');
  });
}

// =========================================================
// QUICK AI CHAT MODULE (Right Sidebar — Latest Updates, Voice AI & Context)
// =========================================================
let lastQchatMsgFp = '';
let lastQchatSelectFp = '';
let qchatAutoTts = localStorage.getItem('tunlink_qchat_tts') === '1';
let qchatLastSpokenFp = '';
let qchatVoiceSession = null;
let qchatVoiceSeq = 0;
let qchatListening = false;
let qchatTranscribing = false;
let qchatSpeaking = false;
let qchatVoiceCallActive = false;
let qchatWaitingVoiceJobId = null;
let qchatCapsFetched = false;

function qchatSpeak(raw, onDone = null) {
  const voice = window.TunLinkVoice;
  if (!voice?.speak) {
    if (onDone) onDone();
    return;
  }
  const lang = localStorage.getItem('tunlink_voice_lang') || 'vi-VN';
  const rate = Number(localStorage.getItem('tunlink_voice_rate')) || 1.0;
  const voiceURI = localStorage.getItem('tunlink_voice_tts_voice') || '__auto__';
  voice.speak(raw, {
    lang,
    rate,
    voiceURI,
    preferServerTts: voiceURI === '__server__' || String(voiceURI || '').startsWith('__server__:'),
    onStart: () => {
      qchatSpeaking = true;
      updateQchatVoiceBtns();
    },
    onEnd: () => {
      qchatSpeaking = false;
      updateQchatVoiceBtns();
      if (onDone) onDone();
    }
  });
}

const QCHAT_ICON_MIC = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"></rect><path d="M5 10a7 7 0 0 0 14 0"></path><line x1="12" y1="17" x2="12" y2="21"></line><line x1="8" y1="21" x2="16" y2="21"></line></svg>';
const QCHAT_ICON_STOP = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.5"></rect></svg>';
const QCHAT_ICON_WAVE = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="10" x2="4" y2="14"></line><line x1="9" y1="6" x2="9" y2="18"></line><line x1="14" y1="4" x2="14" y2="20"></line><line x1="19" y1="8" x2="19" y2="16"></line></svg>';
const QCHAT_ICON_TRASH = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>';
const QCHAT_ICON_CHECK = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';

let qchatClearArmed = false;
let qchatClearTimer = null;

function resetQchatClearConfirm() {
  if (qchatClearTimer) {
    clearTimeout(qchatClearTimer);
    qchatClearTimer = null;
  }
  qchatClearArmed = false;
  const clearBtn = document.getElementById('btn-qchat-clear');
  if (clearBtn) {
    clearBtn.classList.remove('is-confirming');
    setQchatIconMeta(clearBtn, QCHAT_ICON_TRASH, 'Xóa đoạn chữ đang nhập');
  }
}

function setQchatIconMeta(el, iconHtml, tip, aria = tip) {
  if (!el) return;
  el.innerHTML = iconHtml;
  el.setAttribute('data-tooltip', tip);
  el.title = tip;
  el.setAttribute('aria-label', aria);
}

function syncQchatInputHeight() {
  const inp = document.getElementById('qchat-input');
  const form = document.getElementById('qchat-form');
  const clearBtn = document.getElementById('btn-qchat-clear');
  if (!inp) return;
  inp.style.height = 'auto';
  inp.style.height = `${Math.min(240, Math.max(48, inp.scrollHeight))}px`;
  const val = inp.value || '';
  const hasDraft = val.trim().length > 0;
  const expanded = val.includes('\n') || val.length >= 65 || inp.scrollHeight > 74;
  if (form) form.classList.toggle('is-expanded', expanded);
  if (clearBtn) clearBtn.classList.toggle('hidden', !hasDraft);
  if (!hasDraft && qchatClearArmed) resetQchatClearConfirm();
}

function stopQchatVoiceSession({ commit = false } = {}) {
  qchatListening = false;
  const sess = qchatVoiceSession;
  if (!commit) {
    qchatVoiceSeq += 1;
    qchatVoiceSession = null;
    qchatTranscribing = false;
  }
  if (sess) {
    try { sess.stop({ commit }); } catch {}
  }
  updateQchatVoiceBtns();
}

function startQchatListening({ autoSubmit = true } = {}) {
  const voice = window.TunLinkVoice;
  if (!voice?.createSession) {
    showToast('⚠️ Bộ nhận diện giọng nói chưa sẵn sàng.');
    return;
  }
  voice.unlockAudio?.();
  voice.stopSpeaking?.();
  stopQchatVoiceSession({ commit: false });

  const mySeq = ++qchatVoiceSeq;
  const inp = document.getElementById('qchat-input');
  const statusEl = document.getElementById('qchat-status');
  const lang = localStorage.getItem('tunlink_voice_lang') || 'vi-VN';
  const engine = localStorage.getItem('tunlink_voice_stt_engine') || 'auto';
  const deviceId = localStorage.getItem('tunlink_voice_mic_device') || '';

  const basePrefix = inp ? inp.value : '';
  const joinQchatPrefix = (p, s) => {
    const cleanP = String(p || '');
    const cleanS = String(s || '').trim();
    if (!cleanP.trim()) return cleanS;
    if (!cleanS) return cleanP;
    if (/\r?\n[ \t]*$/.test(cleanP)) return `${cleanP.replace(/[ \t]+$/, '')}${cleanS}`;
    return `${cleanP.trim()} ${cleanS}`;
  };

  const getQchatVoiceContext = () => {
    const leadVal = document.getElementById('qchat-lead-select')?.value || '';
    const projSel = document.getElementById('qchat-project-select');
    const projVal = projSel?.value || '';
    const [nodeId, lEngine, lModel] = leadVal ? leadVal.split('|') : ['', '', ''];
    const [hostNodeId, projectId] = projVal ? projVal.split('|') : ['', ''];
    const contextHint = projectId && projSel?.selectedOptions?.[0]?.textContent
      ? projSel.selectedOptions[0].textContent.trim()
      : '';
    return {
      leadAi: nodeId ? { nodeId, engine: lEngine || 'local-ai', model: lModel || '' } : null,
      hostNodeId: String(hostNodeId || '').trim(),
      projectId: String(projectId || '').trim(),
      contextHint
    };
  };

  const session = voice.createSession({
    lang,
    engine,
    autoSubmit,
    continuous: !autoSubmit,
    baseText: basePrefix,
    deviceId,
    projectContext: getQchatVoiceContext(),
    onStart: (used) => {
      if (mySeq !== qchatVoiceSeq) return;
      qchatListening = true;
      qchatTranscribing = false;
      if (statusEl) statusEl.textContent = `🎙️ Đang nghe (${used === 'server' ? 'Server AI' : 'Trình duyệt'})...`;
      updateQchatVoiceBtns();
    },
    onState: (phase, detail) => {
      if (mySeq !== qchatVoiceSeq) return;
      qchatTranscribing = phase === 'transcribing';
      qchatListening = phase === 'listening';
      if (statusEl && detail) statusEl.textContent = detail;
      updateQchatVoiceBtns();
    },
    onInterim: (combined) => {
      if (mySeq !== qchatVoiceSeq) return;
      if (inp && combined) {
        inp.value = combined;
        syncQchatInputHeight();
        inp.scrollTop = inp.scrollHeight;
      }
    },
    onFinal: async (combined, rawSegment = '', meta = null) => {
      if (mySeq !== qchatVoiceSeq) return;
      qchatListening = false;
      qchatTranscribing = false;
      if (qchatVoiceSession === session) qchatVoiceSession = null;
      if (inp && combined) {
        inp.value = combined;
        syncQchatInputHeight();
        inp.scrollTop = inp.scrollHeight;
        if (!autoSubmit) {
          try {
            inp.focus();
            inp.setSelectionRange(inp.value.length, inp.value.length);
          } catch {}
          if (statusEl) statusEl.textContent = '✅ Đã điền chữ — kiểm tra rồi bấm Giao việc';
        }
      }
      updateQchatVoiceBtns();

      const spokenPart = String(rawSegment || combined || '').trim();
      const shouldRefine = localStorage.getItem('tunlink_voice_ai_refine') !== '0';
      if (shouldRefine && !autoSubmit && spokenPart && voice.refineTranscript) {
        const expectedVal = inp ? inp.value : '';
        const qCtx = getQchatVoiceContext();
        if (statusEl) statusEl.textContent = '✨ AI Swarm đang sửa chính tả tiếng Việt...';
        const refRes = await voice.refineTranscript(spokenPart, {
          lang,
          ...qCtx,
          altTranscript: meta?.altTranscript || '',
          timeoutMs: 24000
        });
        if (mySeq !== qchatVoiceSeq) return;
        const nextVal = joinQchatPrefix(basePrefix, refRes?.text || spokenPart);
        if (inp && inp.value === expectedVal && nextVal) {
          inp.value = nextVal;
          syncQchatInputHeight();
          inp.scrollTop = inp.scrollHeight;
          try {
            inp.focus();
            inp.setSelectionRange(inp.value.length, inp.value.length);
          } catch {}
        }
        if (statusEl) {
          const projBadge = refRes?.usedAi && refRes?.projectName ? ` theo dự án ${refRes.projectName}` : '';
          statusEl.textContent = refRes?.usedAi
            ? `✨ AI Swarm (${refRes.provider || 'AI'}) đã chuẩn hóa tiếng Việt${projBadge} — kiểm tra rồi bấm Giao việc`
            : '✅ Đã điền chữ — kiểm tra rồi bấm Giao việc';
        }
      }
    },
    onSubmit: async (combined, meta = null) => {
      if (mySeq !== qchatVoiceSeq) return;
      qchatListening = false;
      qchatTranscribing = false;
      if (qchatVoiceSession === session) qchatVoiceSession = null;
      let finalCmd = String(combined || '').trim();
      const shouldRefine = localStorage.getItem('tunlink_voice_ai_refine') !== '0';
      if (finalCmd && shouldRefine && voice.refineTranscript) {
        if (statusEl) statusEl.textContent = '✨ AI Swarm đang chuẩn hóa câu lệnh...';
        const refRes = await voice.refineTranscript(finalCmd, {
          lang,
          ...getQchatVoiceContext(),
          altTranscript: meta?.altTranscript || '',
          timeoutMs: 6500
        });
        if (mySeq !== qchatVoiceSeq) return;
        if (refRes?.text) finalCmd = String(refRes.text).trim();
      }
      if (inp && finalCmd) {
        inp.value = finalCmd;
        syncQchatInputHeight();
      }
      updateQchatVoiceBtns();
      if (finalCmd) {
        if (statusEl) statusEl.textContent = '🎙️ Đã nhận giọng nói → đang gửi AI...';
        submitQuickChat(null, { fromVoice: true });
      }
    },
    onEngineFallback: () => {
      if (mySeq !== qchatVoiceSeq) return;
      if (statusEl) statusEl.textContent = '☁️ Tự chuyển sang ghi âm Server AI...';
    },
    onError: (msg, code) => {
      if (mySeq !== qchatVoiceSeq) return;
      qchatListening = false;
      qchatTranscribing = false;
      if (qchatVoiceSession === session) qchatVoiceSession = null;
      if (code === 'no-speech') {
        if (qchatVoiceCallActive && !qchatSpeaking && !qchatWaitingVoiceJobId) {
          setTimeout(() => {
            if (mySeq === qchatVoiceSeq && qchatVoiceCallActive && !qchatListening && !qchatSpeaking && !qchatWaitingVoiceJobId) {
              startQchatListening({ autoSubmit: true });
            }
          }, 550);
        } else {
          if (statusEl) statusEl.textContent = 'Sẵn sàng';
          showToast('🎙️ Chưa nghe rõ giọng nói. Hãy nói sát Micro hơn.');
        }
      } else {
        if (code === 'not-allowed' || code === 'needs-stt-engine' || code === 'unsupported' || code === 'no-media' || code === 'silent-mic') {
          qchatVoiceCallActive = false;
        }
        if (msg) showToast(`⚠️ ${msg}`);
        if (statusEl) statusEl.textContent = 'Sẵn sàng';
      }
      updateQchatVoiceBtns();
    }
  });
  qchatVoiceSession = session;
  session.start();
}

function updateQchatVoiceBtns() {
  if (!qchatCapsFetched && window.TunLinkVoice?.fetchCapabilities) {
    qchatCapsFetched = true;
    window.TunLinkVoice.fetchCapabilities().catch(() => {});
  }
  const micBtn = document.getElementById('btn-qchat-mic');
  const voiceCallBtn = document.getElementById('btn-qchat-voice-call');
  const ttsBtn = document.getElementById('btn-qchat-tts');
  if (micBtn) {
    micBtn.classList.toggle('btn-mic-listening', qchatListening);
    if (qchatTranscribing && !qchatListening) {
      setQchatIconMeta(micBtn, '⏳', 'Đang chuyển giọng nói thành chữ...', 'Đang xử lý');
    } else if (qchatListening) {
      setQchatIconMeta(micBtn, QCHAT_ICON_STOP, 'Dừng nói và đưa chữ vào ô chat', 'Dừng nói');
    } else {
      setQchatIconMeta(micBtn, QCHAT_ICON_MIC, 'Nói để nhập chữ (Voice-to-Text)', 'Nói để nhập chữ');
    }
  }
  if (voiceCallBtn) {
    voiceCallBtn.classList.toggle('btn-mic-listening', qchatVoiceCallActive);
    setQchatIconMeta(
      voiceCallBtn,
      qchatVoiceCallActive ? QCHAT_ICON_STOP : QCHAT_ICON_WAVE,
      qchatVoiceCallActive ? 'Đang bật Voice Chat hai chiều (bấm để tắt)' : 'Hội thoại giọng nói hai chiều với AI (Voice Chat)',
      qchatVoiceCallActive ? 'Tắt Voice Chat' : 'Bật Voice Chat'
    );
  }
  if (ttsBtn) {
    const on = qchatAutoTts || qchatVoiceCallActive;
    setQchatIconMeta(
      ttsBtn,
      on ? '🔊' : '🔇',
      on ? 'Đang bật AI tự động đọc câu trả lời' : 'Bấm để bật AI tự động đọc câu trả lời',
      on ? 'Tắt tự đọc' : 'Bật tự đọc'
    );
  }
}

function renderQuickChat() {
  if (!meshData) return;
  const leadSel = document.getElementById('qchat-lead-select');
  const projSel = document.getElementById('qchat-project-select');
  const ctxSel = document.getElementById('qchat-ctx-select');
  const msgBox = document.getElementById('qchat-messages');
  const latestTxtEl = document.getElementById('qchat-latest-text');
  if (!leadSel || !projSel || !msgBox) return;

  updateQchatVoiceBtns();

  if (ctxSel && meshData.contextConfig && document.activeElement !== ctxSel) {
    const val = String(Number(meshData.contextConfig.ollamaNumCtx) || 0);
    if (Array.from(ctxSel.options).some((o) => o.value === val)) {
      ctxSel.value = val;
    }
    const loaded = Number(meshData.contextConfig.loadedContextLength) || 0;
    const autoOpt = ctxSel.querySelector('option[value="0"]');
    if (autoOpt) {
      autoOpt.textContent = loaded ? `📏 Ngữ cảnh: Tự động (${loaded.toLocaleString('en-US')} token)` : '📏 Ngữ cảnh: Tự động (Ollama)';
    }
  }

  if (latestTxtEl) {
    const topUpd = (meshData.latestUpdates || [])[0];
    if (topUpd) {
      const t = topUpd.at ? new Date(topUpd.at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
      latestTxtEl.textContent = `${t ? `[${t}] ` : ''}${topUpd.actor}: ${topUpd.summary}`;
    } else {
      latestTxtEl.textContent = 'Sẵn sàng — chưa có cập nhật mới.';
    }
  }

  const roster = meshData.swarm?.roster || [];
  const selectFp = JSON.stringify(roster.map((r) => ({ id: r.nodeId, a: r.activeModel, m: r.models, c: r.clis, p: r.projects })));
  if (selectFp !== lastQchatSelectFp && document.activeElement !== leadSel && document.activeElement !== projSel) {
    lastQchatSelectFp = selectFp;
    const prevLead = leadSel.value;
    const leadOpts = ['<option value="__auto__|auto-smart|">✨ Tự chọn AI tối ưu nhất</option>'];
    for (const r of roster) {
      for (const m of (r.models || [])) {
        const isLoaded = m === r.activeModel ? ' ★' : '';
        leadOpts.push(`<option value="${escapeHtml(r.nodeId)}|local-ai|${escapeHtml(m)}">🧠 ${escapeHtml(r.nodeName)} • ${escapeHtml(m)}${isLoaded}</option>`);
      }
      if (r.engines && r.engines.includes('external-api')) {
        leadOpts.push(`<option value="${escapeHtml(r.nodeId)}|external-api|auto">☁️ ${escapeHtml(r.nodeName)} • External API</option>`);
      }
      if (r.engines && r.engines.includes('web-ai')) {
        leadOpts.push(`<option value="${escapeHtml(r.nodeId)}|web-ai|auto">🌐 ${escapeHtml(r.nodeName)} • AI Bản Web (Gemini / ChatGPT / Claude)</option>`);
      }
      if ((r.engines || []).includes('auto-rotate')) {
        leadOpts.push(`<option value="${escapeHtml(r.nodeId)}|auto-rotate|auto">🔄 ${escapeHtml(r.nodeName)} • Auto-Rotate CLI</option>`);
      }
      const cliPretty = { agy: 'Antigravity', claude: 'Claude Code', opencode: 'OpenCode', gemini: 'Gemini CLI', codex: 'Codex', openclaw: 'OpenClaw', hermes: 'Hermes' };
      for (const c of (r.clis || [])) {
        leadOpts.push(`<option value="${escapeHtml(r.nodeId)}|${escapeHtml(c)}|${escapeHtml(c)}">⚡ ${escapeHtml(r.nodeName)} • ${escapeHtml(cliPretty[c] || c)}</option>`);
      }
    }
    leadSel.innerHTML = leadOpts.join('');
    if (prevLead && Array.from(leadSel.options).some((o) => o.value === prevLead)) {
      leadSel.value = prevLead;
    } else if (meshData.swarm?.leadAi) {
      const la = meshData.swarm.leadAi;
      const key = `${la.nodeId}|${la.engine}|${la.model || ''}`;
      if (Array.from(leadSel.options).some((o) => o.value === key)) leadSel.value = key;
    }

    const prevProj = projSel.value;
    const projOpts = ['<option value="">📁 Không gắn dự án (Chung)</option>'];
    for (const r of roster) {
      for (const p of (r.projects || [])) {
        projOpts.push(`<option value="${escapeHtml(r.nodeId)}|${escapeHtml(p.id)}">📁 ${escapeHtml(r.nodeName)} / ${escapeHtml(p.name)}</option>`);
      }
    }
    projSel.innerHTML = projOpts.join('');
    if (prevProj && Array.from(projSel.options).some((o) => o.value === prevProj)) {
      projSel.value = prevProj;
    }
  }

  const msgs = (meshData.chatMessages || []).slice(-16);
  const msgFp = JSON.stringify(msgs.map((m) => ({ id: m.id, t: m.text, u: m.updatedAt || m.createdAt, st: m.meta?.status })));
  if (msgFp === lastQchatMsgFp) return;
  const hadPrev = Boolean(lastQchatMsgFp);
  lastQchatMsgFp = msgFp;

  if (msgs.length === 0) {
    msgBox.innerHTML = '<p class="muted small-text">Nhập yêu cầu hoặc bấm 🎙️ để nói chuyện với AI.</p>';
    return;
  }
  const latestId = msgs[msgs.length - 1]?.id;
  msgBox.innerHTML = msgs.map((m) => {
    const isUser = m.role === 'user';
    const ts = m.updatedAt || m.createdAt;
    const timeStr = ts ? new Date(ts).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
    const latestMark = m.id === latestId ? ' 🆕' : '';
    const isDoneAssistant = !isUser && m.meta?.status !== 'running' && m.meta?.status !== 'planning' && String(m.text || '').trim();
    const curVote = qchatVotesByMsgId[m.id]?.vote || '';
    const voteHtml = isDoneAssistant
      ? `<div class="qchat-vote-row">
          <button type="button" class="qchat-vote-btn ${curVote === 'up' ? 'active-up' : ''}" onclick="submitQuickChatFeedback('${escapeJsAttr(m.id)}', 'up')" title="Hài lòng">👍</button>
          <button type="button" class="qchat-vote-btn ${curVote === 'down' ? 'active-down' : ''}" onclick="toggleQuickChatDislike('${escapeJsAttr(m.id)}')" title="Chưa ổn">👎</button>
          <span class="qchat-dislike-wrap ${qchatOpenDislikeMsgId === m.id ? '' : 'hidden'}">
            ${['Sai nội dung', 'Quá chậm', 'Hết ngữ cảnh', 'Lỗi điều phối'].map((r) => `<button type="button" class="qchat-dislike-chip" onclick="submitQuickChatFeedback('${escapeJsAttr(m.id)}', 'down', '${escapeJsAttr(r)}')">${escapeHtml(r)}</button>`).join('')}
          </span>
        </div>`
      : '';
    return `
      <div class="qchat-msg ${isUser ? 'role-user' : 'role-assistant'}">
        <div class="qchat-msg-head">
          <strong>${escapeHtml(m.sender || (isUser ? 'Bạn' : 'AI'))}</strong>
          <span>${escapeHtml(timeStr)}${latestMark}</span>
        </div>
        <div>${escapeHtml((m.text || '').slice(0, 750))}${(m.text || '').length > 750 ? '…' : ''}</div>
        ${voteHtml}
      </div>`;
  }).join('');
  requestAnimationFrame(() => { msgBox.scrollTop = msgBox.scrollHeight; });

  // Auto-speak newest completed assistant reply when enabled
  const lastA = [...msgs].reverse().find((m) => m.role === 'assistant');
  if (lastA && (lastA.meta?.status === 'done' || lastA.meta?.status === 'error')) {
    const spFp = `${lastA.id}:${lastA.updatedAt || lastA.createdAt}`;
    if (qchatWaitingVoiceJobId && lastA.jobId === qchatWaitingVoiceJobId) {
      qchatWaitingVoiceJobId = null;
      qchatLastSpokenFp = spFp;
      if (qchatAutoTts || qchatVoiceCallActive) {
        qchatSpeak(lastA.text, () => {
          if (qchatVoiceCallActive && !qchatListening && !qchatWaitingVoiceJobId) {
            setTimeout(() => {
              if (qchatVoiceCallActive && !qchatListening && !qchatSpeaking && !qchatWaitingVoiceJobId) {
                startQchatListening({ autoSubmit: true });
              }
            }, 420);
          }
        });
      }
      return;
    }
    if (hadPrev && qchatAutoTts && qchatLastSpokenFp && qchatLastSpokenFp !== spFp) {
      qchatSpeak(lastA.text);
    }
    qchatLastSpokenFp = spFp;
  }
}

const qchatVotesByMsgId = {};
let qchatOpenDislikeMsgId = '';

window.toggleQuickChatDislike = function (msgId) {
  qchatOpenDislikeMsgId = qchatOpenDislikeMsgId === msgId ? '' : msgId;
  lastQchatMsgFp = '';
  renderQuickChat();
};

window.submitQuickChatFeedback = async function (msgId, vote, note = '') {
  try {
    const res = await fetch('/api/learning/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId: msgId, vote, note })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(`❌ ${err.error || 'Lỗi gửi phản hồi'}`);
      return;
    }
    qchatVotesByMsgId[msgId] = { vote, note };
    qchatOpenDislikeMsgId = '';
    lastQchatMsgFp = '';
    renderQuickChat();
    showToast(vote === 'up' ? '👍 Đã ghi nhận đánh giá tốt!' : `👎 Đã ghi nhận (${note || 'Cần cải thiện'})!`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

document.getElementById('qchat-lead-select')?.addEventListener('change', async (e) => {
  const val = String(e.target.value || '');
  if (!val) return;
  const [nodeId, engine, model] = val.split('|');
  try {
    await fetch('/api/chat/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId, engine, model })
    });
    if (engine === 'local-ai' && nodeId && nodeId !== '__auto__' && model) {
      const rNode = (meshData?.swarm?.roster || []).find((r) => r.nodeId === nodeId);
      if (rNode && rNode.ollamaAvailable && rNode.activeModel !== model) {
        await window.switchNodeModel(nodeId, model, { selectEl: e.target, syncLeadAi: true });
        return;
      }
    }
    showToast(`🧠 Đã chọn AI chính: ${model || engine}`);
  } catch {}
});

document.getElementById('qchat-ctx-select')?.addEventListener('change', async (e) => {
  const numCtx = Number(e.target.value) || 0;
  try {
    const res = await fetch('/api/chat/context', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ollamaNumCtx: numCtx })
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error || 'Không đổi được context'}`);
    showToast(`📏 Đã đổi Context Model: ${numCtx === 0 ? 'Auto (khớp Ollama)' : `${numCtx.toLocaleString('en-US')} tokens`}`);
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi đổi context: ${err.message}`);
  }
});

document.getElementById('btn-qchat-tts')?.addEventListener('click', () => {
  window.TunLinkVoice?.unlockAudio?.();
  qchatAutoTts = !qchatAutoTts;
  localStorage.setItem('tunlink_qchat_tts', qchatAutoTts ? '1' : '0');
  if (!qchatAutoTts) {
    window.TunLinkVoice?.stopSpeaking?.();
    qchatSpeaking = false;
  }
  updateQchatVoiceBtns();
  showToast(qchatAutoTts ? '🔊 Đã bật AI tự đọc câu trả lời' : '🔇 Đã tắt tự đọc');
});

document.getElementById('btn-qchat-voice-call')?.addEventListener('click', () => {
  window.TunLinkVoice?.unlockAudio?.();
  qchatVoiceCallActive = !qchatVoiceCallActive;
  if (qchatVoiceCallActive) {
    qchatAutoTts = true;
    localStorage.setItem('tunlink_qchat_tts', '1');
    showToast('🗣️ Đã bật Voice Chat nhanh với AI!');
    startQchatListening({ autoSubmit: true });
  } else {
    qchatWaitingVoiceJobId = null;
    stopQchatVoiceSession({ commit: false });
    window.TunLinkVoice?.stopSpeaking?.();
    qchatSpeaking = false;
    showToast('Đã tắt Voice Chat.');
  }
  updateQchatVoiceBtns();
});

document.getElementById('btn-qchat-mic')?.addEventListener('click', () => {
  if (qchatTranscribing) return;
  if (qchatListening) {
    stopQchatVoiceSession({ commit: true });
    return;
  }
  const autoSend = localStorage.getItem('tunlink_voice_autosend') === '1';
  startQchatListening({ autoSubmit: autoSend });
});

async function submitQuickChat(e, { fromVoice = false } = {}) {
  if (e) e.preventDefault();
  const input = document.getElementById('qchat-input');
  const btn = document.getElementById('btn-qchat-send');
  const statusEl = document.getElementById('qchat-status');
  const text = (input?.value || '').trim();
  if (!text) return;

  const leadVal = document.getElementById('qchat-lead-select')?.value || '';
  const mode = document.getElementById('qchat-mode-select')?.value || 'swarm';
  const projVal = document.getElementById('qchat-project-select')?.value || '';
  const qSwarmSel = document.getElementById('qchat-swarm-select');
  const swarmId = (qSwarmSel && !document.getElementById('qchat-swarm-bar')?.classList.contains('hidden'))
    ? (qSwarmSel.value || '')
    : (getActiveSwarmIdUi() || '');
  const [nodeId, engine, model] = leadVal ? leadVal.split('|') : ['', '', ''];
  const [hostNodeId, projectId] = projVal ? projVal.split('|') : ['', ''];

  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = '⏳ Đang gửi lệnh...';
  try {
    const res = await fetch('/api/chat/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        mode,
        leadAi: nodeId ? { nodeId, engine: engine || 'local-ai', model: model || '' } : undefined,
        hostNodeId,
        projectId,
        swarmId,
        sender: fromVoice ? '🎙️ Bạn (Voice Chat nhanh)' : 'Bạn (Chat nhanh)'
      })
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(`❌ ${data.error || 'Không gửi được lệnh AI'}`);
      if (statusEl) statusEl.textContent = '⚠️ Lỗi gửi lệnh';
      return;
    }
    if (fromVoice || qchatVoiceCallActive) {
      qchatWaitingVoiceJobId = data.job?.id || null;
    }
    if (input) {
      input.value = '';
      syncQchatInputHeight();
    }
    if (statusEl) statusEl.textContent = '✅ Đã giao việc cho AI!';
    lastQchatMsgFp = '';
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi mạng: ${err.message}`);
    if (statusEl) statusEl.textContent = '⚠️ Lỗi kết nối';
  } finally {
    if (btn) btn.disabled = false;
  }
}

document.getElementById('btn-qchat-autoconfig')?.addEventListener('click', () => {
  const draft = (document.getElementById('qchat-input')?.value || '').trim();
  try {
    if (draft) sessionStorage.setItem('tunlink_lac_draft_idea', draft);
  } catch {}
  window.location.href = '/chat?autoconfig=1';
});

document.getElementById('btn-qchat-clear')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const clearBtn = document.getElementById('btn-qchat-clear');
  const inp = document.getElementById('qchat-input');
  const statusEl = document.getElementById('qchat-status');
  if (!inp || !inp.value.trim()) {
    resetQchatClearConfirm();
    return;
  }
  if (!qchatClearArmed) {
    qchatClearArmed = true;
    if (clearBtn) {
      clearBtn.classList.add('is-confirming');
      setQchatIconMeta(clearBtn, QCHAT_ICON_CHECK, 'Bấm ✓ lần nữa để xác nhận xóa (tự hủy sau 4 giây)', 'Xác nhận xóa');
    }
    if (qchatClearTimer) clearTimeout(qchatClearTimer);
    qchatClearTimer = setTimeout(() => resetQchatClearConfirm(), 4000);
    return;
  }
  resetQchatClearConfirm();
  if (qchatListening || qchatTranscribing) {
    stopQchatVoiceSession({ commit: false });
  } else {
    qchatVoiceSeq += 1;
  }
  inp.value = '';
  syncQchatInputHeight();
  updateQchatVoiceBtns();
  if (statusEl) statusEl.textContent = '🗑️ Đã xóa nội dung vừa nhập';
  try { inp.focus(); } catch {}
});
document.addEventListener('click', (e) => {
  if (!qchatClearArmed) return;
  const clearBtn = document.getElementById('btn-qchat-clear');
  if (clearBtn && e.target !== clearBtn && !clearBtn.contains(e.target)) {
    resetQchatClearConfirm();
  }
});

document.getElementById('qchat-form')?.addEventListener('submit', submitQuickChat);
const qchatInputEl = document.getElementById('qchat-input');
qchatInputEl?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    submitQuickChat();
  }
});
qchatInputEl?.addEventListener('input', () => {
  if (qchatClearArmed) resetQchatClearConfirm();
  syncQchatInputHeight();
});
qchatInputEl?.addEventListener('paste', () => setTimeout(syncQchatInputHeight, 0));

// =========================================================
// CENTRALIZED AI WORK LOG MODULE (Right Sidebar)
// =========================================================
let lastWorklogFp = '';
let sidebarWorklogQueryCache = { key: '', at: 0, entries: null, inflight: false };

function renderWorklog() {
  if (!meshData) return;
  const listEl = document.getElementById('worklog-list');
  const countPill = document.getElementById('worklog-count-pill');
  const nodeFilter = document.getElementById('worklog-filter-node');
  const statusFilter = document.getElementById('worklog-filter-status');
  if (!listEl) return;

  const baseEntries = meshData.worklog || [];
  const totalAll = meshData.worklogSummary?.totalAll ?? baseEntries.length;
  if (countPill) countPill.textContent = String(totalAll);

  // Populate machine filter dropdown dynamically without breaking selection
  if (nodeFilter && document.activeElement !== nodeFilter) {
    const prev = nodeFilter.value;
    const summaryNodes = Array.isArray(meshData.worklogSummary?.nodes) ? meshData.worklogSummary.nodes : [];
    const nodeNames = Array.from(new Set([...summaryNodes, ...baseEntries.map((e) => e.nodeName)].filter(Boolean)));
    nodeFilter.innerHTML = [
      '<option value="">Tất cả máy &amp; AI</option>',
      ...nodeNames.map((name) => `<option value="${escapeHtml(name)}">🖥️ ${escapeHtml(name)}</option>`)
    ].join('');
    if (prev && nodeNames.includes(prev)) nodeFilter.value = prev;
  }

  const selNode = nodeFilter?.value || '';
  const selStatus = statusFilter?.value || '';
  const queryKey = `${selNode}|${selStatus}`;

  let sourceEntries = baseEntries;
  if (selStatus || selNode) {
    const cacheValid = sidebarWorklogQueryCache.key === queryKey
      && Array.isArray(sidebarWorklogQueryCache.entries)
      && (Date.now() - sidebarWorklogQueryCache.at < 15000);
    if (cacheValid) {
      sourceEntries = sidebarWorklogQueryCache.entries;
    } else if (!sidebarWorklogQueryCache.inflight) {
      sidebarWorklogQueryCache.inflight = true;
      const qs = new URLSearchParams({ limit: '60', nodeId: selNode, status: selStatus });
      fetch(`/api/worklog?${qs.toString()}`, { cache: 'no-store' })
        .then((r) => (r.ok ? readJsonResponseSafe(r, null) : null))
        .then((d) => {
          sidebarWorklogQueryCache = {
            key: queryKey,
            at: Date.now(),
            entries: Array.isArray(d?.entries) ? d.entries : baseEntries,
            inflight: false
          };
          lastWorklogFp = '';
          renderWorklog();
        })
        .catch(() => {
          sidebarWorklogQueryCache.inflight = false;
        });
    }
  }

  const filtered = sourceEntries.filter((e) => {
    if (selNode && e.nodeName !== selNode) return false;
    if (selStatus === 'issues') {
      return e.status === 'error' || e.status === 'warning' || Boolean(e.health?.hasAnomaly);
    }
    if (selStatus === 'anomaly') {
      return Boolean(e.health?.hasAnomaly);
    }
    if (selStatus && e.status !== selStatus) return false;
    return true;
  });

  const fp = JSON.stringify({ selNode, selStatus, count: filtered.length, ids: filtered.slice(0, 50).map((e) => e.id) });
  if (fp === lastWorklogFp) return;
  lastWorklogFp = fp;

  if (filtered.length === 0) {
    listEl.innerHTML = '<p class="muted small-text">Chưa có báo cáo công việc nào phù hợp. Khi AI hoàn tất việc (hoặc gửi báo cáo qua <code>/api/worklog/report</code>), mọi máy đều đồng bộ về đây.</p>';
    return;
  }

  listEl.innerHTML = filtered.slice(0, 50).map((e) => {
    const icon = e.status === 'error' ? '❌' : (e.status === 'warning' ? '⚠️' : (e.status === 'info' ? 'ℹ️' : '✅'));
    const when = e.createdAt ? new Date(e.createdAt).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
    const durTag = e.durationMs ? ` • ${(e.durationMs / 1000).toFixed(1)}s` : '';
    const filesHtml = (e.modifiedFiles || []).length > 0
      ? `<div class="worklog-files">${e.modifiedFiles.slice(0, 6).map((f) => `<code>${escapeHtml(f)}</code>`).join('')}</div>`
      : '';
    return `
      <div class="worklog-item status-${escapeHtml(e.status || 'done')}">
        <div class="worklog-item-head">
          <div class="worklog-item-title">${icon} ${escapeHtml(e.title)}</div>
          <button type="button" class="mod-icon-btn mod-remove-btn" title="Xóa log này" onclick="deleteWorklogEntry('${escapeHtml(e.id)}')">🗑️</button>
        </div>
        <div class="worklog-item-meta">
          <span>🖥️ ${escapeHtml(e.nodeName)}</span>
          <span>🤖 ${escapeHtml(e.agent || e.model || e.engine || 'AI')}</span>
          ${e.projectName ? `<span>📁 ${escapeHtml(e.projectName)}</span>` : ''}
          <span>🕒 ${escapeHtml(when)}${escapeHtml(durTag)}</span>
        </div>
        ${e.report ? `<div class="worklog-item-body">${escapeHtml(e.report)}</div>` : ''}
        ${filesHtml}
      </div>`;
  }).join('');
}

window.deleteWorklogEntry = async function (id) {
  const res = await fetch(`/api/worklog/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (res.ok) {
    lastWorklogFp = '';
    showToast('🗑️ Đã xóa báo cáo khỏi Log công việc.');
    fetchMesh();
  }
};

document.getElementById('worklog-filter-node')?.addEventListener('change', () => {
  sidebarWorklogQueryCache = { key: '', at: 0, entries: null, inflight: false };
  lastWorklogFp = '';
  renderWorklog();
});
document.getElementById('worklog-filter-status')?.addEventListener('change', () => {
  sidebarWorklogQueryCache = { key: '', at: 0, entries: null, inflight: false };
  lastWorklogFp = '';
  renderWorklog();
});

document.getElementById('btn-worklog-clear')?.addEventListener('click', async () => {
  if (!confirm('Xóa toàn bộ Log công việc AI để giải phóng bộ nhớ?')) return;
  const res = await fetch('/api/worklog/clear', { method: 'POST' });
  if (res.ok) {
    lastWorklogFp = '';
    showToast('🧹 Đã xóa sạch Log công việc AI!');
    fetchMesh();
  }
});

document.getElementById('btn-worklog-settings')?.addEventListener('click', () => {
  switchWorkspaceTab('tab-security');
  setTimeout(() => {
    document.getElementById('storage-settings-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 80);
});

document.getElementById('worklog-add-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const titleEl = document.getElementById('worklog-add-title');
  const reportEl = document.getElementById('worklog-add-report');
  const title = (titleEl?.value || '').trim();
  const report = (reportEl?.value || '').trim();
  if (!title || !report) return;

  const res = await fetch('/api/worklog/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agent: 'Ghi chú / Báo cáo', title, report, status: 'info', source: 'manual' })
  });
  if (res.ok) {
    if (titleEl) titleEl.value = '';
    if (reportEl) reportEl.value = '';
    lastWorklogFp = '';
    showToast('✅ Đã lưu báo cáo vào Log công việc chung!');
    fetchMesh();
  }
});

// =========================================================
// MEMORY CLEANUP & AUTO-RETENTION SETTINGS (7 / 14 / 30 DAYS)
// =========================================================
let lastStorageFp = '';

function renderStorageSettings() {
  const st = getEffectiveSettingsSource()?.storage;
  if (!st) return;
  const fp = JSON.stringify(st);
  if (fp === lastStorageFp) return;
  lastStorageFp = fp;

  const pill = document.getElementById('storage-size-pill');
  const breakEl = document.getElementById('storage-breakdown');
  const chkEnabled = document.getElementById('chk-retention-enabled');
  const lastCleanEl = document.getElementById('retention-last-cleanup');

  if (pill) pill.textContent = `💾 ${formatBytes(st.totalBytes || 0)}`;
  if (breakEl) {
    const c = st.counts || {};
    const s = st.sizes || {};
    const chips = [
      { label: '📋 Log công việc', count: c.worklog || 0, sz: s.worklog || 0 },
      { label: '💬 Chat AI', count: c.chat || 0, sz: s.chat || 0 },
      { label: '⚡ Lịch sử tác vụ', count: c.tasks || 0, sz: s.tasks || 0 },
      { label: '🧠 Swarm Jobs', count: c.jobs || 0, sz: s.jobs || 0 },
      { label: '📡 AI Bus', count: c.bus || 0, sz: s.bus || 0 },
      { label: '📝 Ghi chú', count: c.notes || 0, sz: s.notes || 0 },
      { label: '📦 Log File', count: c.filesLog || 0, sz: s.filesLog || 0 }
    ];
    breakEl.innerHTML = chips.map((ch) => `<span class="storage-chip">${ch.label}: <strong>${ch.count}</strong> (${formatBytes(ch.sz)})</span>`).join('');
  }

  const ret = st.retention || { enabled: false, days: 14, lastCleanupAt: null };
  if (chkEnabled && document.activeElement !== chkEnabled) {
    chkEnabled.checked = Boolean(ret.enabled);
  }
  const activeRadio = document.querySelector(`input[name="retention-days"][value="${ret.days}"]`);
  if (activeRadio && document.activeElement?.name !== 'retention-days') {
    activeRadio.checked = true;
  }
  if (lastCleanEl) {
    lastCleanEl.textContent = ret.lastCleanupAt
      ? `Lần dọn gần nhất: ${new Date(ret.lastCleanupAt).toLocaleString('vi-VN')}`
      : (ret.enabled ? `Đang bật tự dọn (giữ ${ret.days} ngày gần nhất)` : 'Chế độ tự làm sạch đang tắt');
  }
}

function getSelectedRetentionDays() {
  const checked = document.querySelector('input[name="retention-days"]:checked');
  return Number(checked?.value) || 14;
}

document.getElementById('btn-quick-clear-worklog')?.addEventListener('click', async () => {
  if (!confirm('Xóa toàn bộ Log công việc AI để giải phóng bộ nhớ?')) return;
  const res = await slotApiFetch('/api/storage/cleanup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'clear-worklog' })
  });
  const data = await res.json();
  if (res.ok) {
    lastWorklogFp = '';
    lastStorageFp = '';
    focusedSlotSettings = null;
    showToast(`🧹 Đã xóa ${data.totalRemoved || 0} log công việc (giải phóng ${formatBytes(data.freedBytes || 0)})!`);
    fetchMesh();
  }
});

document.getElementById('btn-quick-clear-all-memory')?.addEventListener('click', async () => {
  if (!confirm('Xóa TOÀN BỘ Log công việc, Lịch sử chat, Swarm Jobs, AI Bus, Ghi chú và Lịch sử File để giải phóng tối đa bộ nhớ?\n(Không ảnh hưởng đến các máy đã liên kết, mật khẩu hay dự án.)')) return;
  const res = await slotApiFetch('/api/storage/cleanup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'clear-all' })
  });
  const data = await res.json();
  if (res.ok) {
    lastWorklogFp = '';
    lastQchatMsgFp = '';
    lastStorageFp = '';
    focusedSlotSettings = null;
    showToast(`🧹 Đã dọn sạch ${data.totalRemoved || 0} bản ghi cũ (giải phóng ${formatBytes(data.freedBytes || 0)})!`);
    fetchMesh();
  }
});

document.getElementById('btn-retention-run-now')?.addEventListener('click', async () => {
  const days = getSelectedRetentionDays();
  const res = await slotApiFetch('/api/storage/cleanup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'retention', days })
  });
  const data = await res.json();
  if (res.ok) {
    lastWorklogFp = '';
    lastQchatMsgFp = '';
    lastStorageFp = '';
    focusedSlotSettings = null;
    showToast(`♻️ Đã dọn dữ liệu cũ hơn ${days} ngày: xóa ${data.totalRemoved || 0} mục (giải phóng ${formatBytes(data.freedBytes || 0)})!`);
    fetchMesh();
  }
});

document.getElementById('retention-settings-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const enabled = Boolean(document.getElementById('chk-retention-enabled')?.checked);
  const days = getSelectedRetentionDays();
  const res = await slotApiFetch('/api/storage/retention', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled, days, runNow: enabled })
  });
  const data = await res.json();
  if (res.ok) {
    lastStorageFp = '';
    lastWorklogFp = '';
    focusedSlotSettings = null;
    showToast(enabled
      ? `✅ Đã bật tự làm sạch bộ nhớ: chỉ giữ lại lịch sử ${days} ngày gần nhất!`
      : '✅ Đã tắt chế độ tự làm sạch bộ nhớ.');
    fetchMesh();
  } else {
    showToast(`❌ ${data.error || 'Không lưu được cài đặt'}`);
  }
});

// =========================================================
// CLOUD HUB: Google Drive, OneDrive, rclone, Device Backups & Channels
// =========================================================
let lastCloudHubFp = '';
let cloudSelectedDriveId = '';
let cloudCurrentPath = '';
let pendingGmailLinkAccountId = '';
let nasActiveSpaceId = '';
let nasActiveSpaceArea = 'private';

const NAS_PRESETS = {
  synology: {
    url: 'https://nas.local:5006',
    basePath: '',
    hint: 'https://nas.local:5006 hoặc http://192.168.1.50:5005'
  },
  qnap: {
    url: 'https://nas.local:5001',
    basePath: 'WebDAV',
    hint: 'https://nas.local:5001 (Base Path: tên Shared Folder)'
  },
  nextcloud: {
    url: 'https://cloud.example.com',
    basePath: 'remote.php/dav/files/username',
    hint: 'https://cloud.example.com (Base Path: remote.php/dav/files/<user>)'
  },
  truenas: {
    url: 'http://192.168.1.60:8080',
    basePath: '',
    hint: 'http://truenas.local:8080 hoặc https://truenas.local:8081'
  },
  'tunlink-nas': {
    url: 'http://192.168.1.50:48788/dav/f-nas-2tb',
    basePath: '',
    hint: 'http://<IP-máy-TunLink>:48788/dav/<slug-ổ-đĩa>'
  },
  webdav: {
    url: '',
    basePath: '',
    hint: 'https://nas-host:port/webdav'
  }
};

function updateCloudChannelFormLabels() {
  const kind = document.getElementById('cloud-ch-kind')?.value || 'github';
  const secLbl = document.getElementById('cloud-ch-secret-label');
  const secInp = document.getElementById('cloud-ch-secret');
  const extLbl = document.getElementById('cloud-ch-extra-label');
  const extInp = document.getElementById('cloud-ch-extra');
  const extWrap = document.getElementById('cloud-ch-extra-wrap');
  if (!secLbl || !secInp) return;

  if (kind === 'github') {
    secLbl.textContent = 'GitHub Personal Access Token (Mã hóa AES-256)';
    secInp.placeholder = 'ghp_... / github_pat_...';
    extLbl.textContent = 'Repo mặc định (owner/repo)';
    extInp.placeholder = 'vd: tungstalker/TunLink';
    extWrap?.classList.remove('hidden');
  } else if (kind === 'telegram') {
    secLbl.textContent = 'Telegram Bot Token (từ @BotFather)';
    secInp.placeholder = '123456789:AAH...';
    extLbl.textContent = 'Telegram Chat ID';
    extInp.placeholder = 'vd: 123456789 hoặc -100...';
    extWrap?.classList.remove('hidden');
  } else if (kind === 'discord') {
    secLbl.textContent = 'Discord Webhook URL (Mã hóa AES-256)';
    secInp.placeholder = 'https://discord.com/api/webhooks/...';
    extWrap?.classList.add('hidden');
  } else {
    secLbl.textContent = 'Webhook URL (n8n / Make / Zapier / Slack)';
    secInp.placeholder = 'https://hooks.slack.com/... hoặc https://your-n8n/webhook/...';
    extWrap?.classList.add('hidden');
  }
}

document.getElementById('cloud-ch-kind')?.addEventListener('change', updateCloudChannelFormLabels);
updateCloudChannelFormLabels();

window.openCloudLinkForGmail = function (accountId, email) {
  pendingGmailLinkAccountId = accountId || '';
  switchWorkspaceTab('tab-cloud');
  const emailInp = document.getElementById('cloud-google-email-hint');
  if (emailInp && email) emailInp.value = email;
  const details = document.getElementById('cloud-oauth-details');
  if (details && !meshData?.cloudHub?.oauthApps?.google?.configured) {
    details.open = true;
  }
  showToast(`☁️ Đã chọn Gmail ${email} — bấm "🟢 Đăng nhập Google Drive + Gmail" hoặc gắn ổ Google Drive Desktop!`);
};

function renderCloudHub() {
  const hub = meshData?.cloudHub;
  if (!hub) return;

  // Update dynamic OAuth callback URIs for current origin
  const origin = window.location.origin;
  const gdCb = document.getElementById('cloud-google-callback-uri');
  const odCb = document.getElementById('cloud-onedrive-callback-uri');
  if (gdCb) gdCb.textContent = `${origin}/api/cloud/oauth/google/callback`;
  if (odCb) odCb.textContent = `${origin}/api/cloud/oauth/onedrive/callback`;

  const fp = JSON.stringify({
    oauth: hub.oauthApps,
    drives: hub.drives,
    nasSpaces: hub.nasSpaces || [],
    nodesFp: (meshData?.nodes || []).map((n) => `${n.nodeId}:${n.nodeName}:${(n.ollama?.models || []).length}`),
    spaceFilter: document.getElementById('nas-space-filter-node')?.value || '',
    channels: hub.channels,
    backupPolicy: hub.backupPolicy,
    backups: hub.backups,
    gmailAccounts: hub.gmailAccounts,
    rclone: hub.rclone,
    logLen: (hub.activityLog || []).length,
    logHead: hub.activityLog?.[0]?.id || ''
  });
  if (fp === lastCloudHubFp) return;
  lastCloudHubFp = fp;

  // OAuth App badges
  const gdBadge = document.getElementById('cloud-google-app-badge');
  if (gdBadge) {
    gdBadge.textContent = hub.oauthApps?.google?.configured ? `✅ Đã cấu hình (${hub.oauthApps.google.clientIdPreview})` : 'Chưa cấu hình';
    gdBadge.className = `pill ${hub.oauthApps?.google?.configured ? 'pill-ok' : 'pill-idle'}`;
  }
  const odBadge = document.getElementById('cloud-onedrive-app-badge');
  if (odBadge) {
    odBadge.textContent = hub.oauthApps?.onedrive?.configured ? `✅ Đã cấu hình (${hub.oauthApps.onedrive.clientIdPreview})` : 'Chưa cấu hình';
    odBadge.className = `pill ${hub.oauthApps?.onedrive?.configured ? 'pill-ok' : 'pill-idle'}`;
  }

  // Pills
  const drives = hub.drives || [];
  const activeDrives = drives.filter((d) => d.enabled && d.connected);
  const drivesPill = document.getElementById('cloud-drives-pill');
  if (drivesPill) {
    drivesPill.textContent = `${activeDrives.length}/${drives.length} ổ Cloud sẵn sàng`;
    drivesPill.className = `pill ${activeDrives.length > 0 ? 'pill-ok' : 'pill-idle'}`;
  }

  const chs = hub.channels || [];
  const chPill = document.getElementById('cloud-channels-pill');
  if (chPill) {
    chPill.textContent = `${chs.filter((c) => c.enabled).length} kênh hoạt động`;
    chPill.className = `pill ${chs.length > 0 ? 'pill-ok' : 'pill-idle'}`;
  }

  const bakPill = document.getElementById('cloud-backup-pill');
  if (bakPill) {
    const pol = hub.backupPolicy || {};
    bakPill.textContent = pol.lastBackupAt
      ? `✅ Gần nhất: ${new Date(pol.lastBackupAt).toLocaleString('vi-VN')}`
      : 'Chưa sao lưu';
    bakPill.className = `pill ${pol.lastBackupAt ? 'pill-ok' : 'pill-idle'}`;
  }

  // Backup policy inputs
  const pol = hub.backupPolicy || {};
  const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
  const setVal = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.value = v; };
  setChk('cloud-pol-enabled', pol.enabled);
  setVal('cloud-pol-hours', pol.intervalHours || 24);
  setVal('cloud-pol-keep', pol.maxKeep || 10);
  setChk('cloud-pol-cfg', pol.includeConfig !== false);
  setChk('cloud-pol-ai', pol.includeAiVault !== false);
  setChk('cloud-pol-cloud', pol.includeCloudVault !== false);
  setChk('cloud-pol-wd', pol.includeWatchdog !== false);
  setChk('cloud-pol-notes', pol.includeNotes !== false);

  // Linked Gmail Accounts Bridge
  const gmailBridge = document.getElementById('cloud-gmail-bridge');
  const gmails = hub.gmailAccounts || [];
  if (gmailBridge) {
    if (gmails.length === 0) {
      gmailBridge.classList.add('hidden');
    } else {
      gmailBridge.classList.remove('hidden');
      gmailBridge.innerHTML = `
        <div style="width:100%;">
          <div class="small-text"><strong>📧 Tài khoản Gmail đã nhập ở mục AI Pool — bấm 1 chạm để mở khóa Google Drive + Gmail:</strong></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
            ${gmails.map((g) => `
              <button type="button" class="btn btn-xs ${g.driveConnected ? 'btn-secondary' : 'btn-primary'}"
                onclick="connectGoogleDriveForGmail('${escapeJsAttr(g.id)}', '${escapeJsAttr(g.email)}')">
                ${g.driveConnected ? '🟢 Đã gắn Drive:' : '➕ Gắn Drive + Gmail:'} ${escapeHtml(g.email)}
              </button>`).join('')}
          </div>
        </div>`;
    }
  }

  // Drives list (Cloud & Local Synced & rclone — NAS WebDAV is rendered in its dedicated section above)
  const cloudOnlyDrives = drives.filter((d) => d.kind !== 'nas-webdav');
  const drivesList = document.getElementById('cloud-drives-list');
  if (drivesList) {
    if (cloudOnlyDrives.length === 0) {
      drivesList.innerHTML = '<p class="muted small-text">Chưa có ổ Cloud nào. Bấm "🟢 Đăng nhập Google Drive + Gmail", "☁️ Đăng nhập OneDrive API" hoặc gắn thư mục Google Drive / OneDrive trên máy!</p>';
    } else {
      drivesList.innerHTML = cloudOnlyDrives.map((d) => {
        const loc = d.kind === 'local-cloud' ? d.rootPath : (d.kind === 'rclone' ? d.rcloneRemote : (d.email || d.kind));
        return `
          <div class="file-item">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>${d.icon || '☁️'} ${escapeHtml(d.name)}</strong>
                <span class="pill pill-blue">${escapeHtml(d.kind)}</span>
                <span class="pill ${d.enabled && d.connected ? 'pill-ok' : 'pill-off'}">${d.enabled && d.connected ? '🟢 Sẵn sàng' : '⏸ Ngắt / Tắt'}</span>
                ${d.allowAiReadWrite ? '<span class="pill pill-idle">🤖 AI Đọc/Ghi</span>' : '<span class="pill pill-off">🔒 Chặn AI</span>'}
                ${d.useForBackup ? '<span class="pill pill-idle">🛡️ Ổ Backup</span>' : ''}
                ${d.hasGmailScope ? '<span class="pill pill-ok">📧 +Gmail</span>' : ''}
                ${d.autoDetected ? '<span class="pill pill-idle">✨ Tự nhận</span>' : ''}
              </div>
              <div class="proj-path"><code>${escapeHtml(loc)}</code> • Kho AI: <code>${escapeHtml(d.aiFolder || 'TunLink-AI-Space')}</code> • Đọc ${d.stats?.reads || 0} / Ghi ${d.stats?.writes || 0} / Backup ${d.stats?.backups || 0}</div>
            </div>
            <div class="btn-group">
              <button type="button" class="btn btn-xs btn-accent" onclick="selectAndBrowseCloudDrive('${escapeJsAttr(d.id)}', '${escapeJsAttr(d.aiFolder || 'TunLink-AI-Space')}')">📂 Duyệt AI Space</button>
              <button type="button" class="btn btn-xs btn-ghost" onclick="toggleCloudDriveFlag('${escapeHtml(d.id)}', 'allowAiReadWrite', ${!d.allowAiReadWrite})">${d.allowAiReadWrite ? '🤖 Tắt AI' : '🤖 Bật AI'}</button>
              <button type="button" class="btn btn-xs btn-ghost" onclick="toggleCloudDriveFlag('${escapeHtml(d.id)}', 'useForBackup', ${!d.useForBackup})">${d.useForBackup ? '🛡️ Tắt Bak' : '🛡️ Bật Bak'}</button>
              <button type="button" class="btn btn-danger-xs" onclick="deleteCloudDrive('${escapeHtml(d.id)}')">Xoá</button>
            </div>
          </div>`;
      }).join('');
    }
  }

  renderNasHub(hub);

  // Cloud Browser Drive dropdown
  const browserSel = document.getElementById('cloud-browser-drive');
  if (browserSel) {
    const prev = browserSel.value || cloudSelectedDriveId;
    browserSel.innerHTML = drives.length === 0
      ? '<option value="">(Chưa có ổ Cloud)</option>'
      : drives.map((d) => `<option value="${escapeHtml(d.id)}">${d.icon || '☁️'} ${escapeHtml(d.name)}</option>`).join('');
    if (prev && drives.some((d) => d.id === prev)) {
      browserSel.value = prev;
      cloudSelectedDriveId = prev;
    } else if (drives.length > 0) {
      cloudSelectedDriveId = drives[0].id;
      browserSel.value = cloudSelectedDriveId;
    }
  }

  // Backups list
  const bakEl = document.getElementById('cloud-backups-list');
  if (bakEl) {
    const baks = hub.backups || [];
    if (baks.length === 0) {
      bakEl.innerHTML = '<p class="muted small-text">Chưa có bản sao lưu thiết bị nào. Bấm "🛡️ Sao lưu lên Cloud ngay" để tạo bản dự phòng mã hóa AES-256 đầu tiên!</p>';
    } else {
      bakEl.innerHTML = baks.map((b) => {
        const cloudBadges = (b.cloudCopies || []).map((c) =>
          `<span class="pill ${c.ok ? 'pill-ok' : 'pill-err'}" title="${escapeHtml(c.error || c.remotePath || '')}">${c.ok ? '☁️' : '⚠️'} ${escapeHtml(c.driveName)}</span>`
        ).join(' ');
        const encTag = b.encryption === 'passphrase-scrypt-aes256gcm' ? '🔐 Passphrase AES-256' : '🔒 Vault Key AES-256';
        return `
          <div class="file-item">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>🛡️ ${escapeHtml(b.fileName)}</strong>
                <span class="pill pill-blue">${formatBytes(b.sizeBytes || 0)}</span>
                <span class="pill pill-idle">${encTag}</span>
                ${cloudBadges}
              </div>
              <div class="proj-path">Máy: <strong>${escapeHtml(b.nodeName || '')}</strong> • ${new Date(b.createdAt).toLocaleString('vi-VN')} • Thành phần: <code>${escapeHtml((b.components || []).join(', '))}</code>${b.note ? ` • 📝 ${escapeHtml(b.note)}` : ''}</div>
            </div>
            <div class="btn-group">
              <a class="btn btn-xs btn-secondary" href="/api/cloud/backup/download/${encodeURIComponent(b.id)}">⬇️ Tải .tlbak</a>
              <button type="button" class="btn btn-xs btn-primary" onclick="restoreCloudBackup('${escapeHtml(b.id)}', '${escapeHtml(b.encryption)}')">♻️ Khôi phục / Sửa máy</button>
            </div>
          </div>`;
      }).join('');
    }
  }

  // Channels list
  const chEl = document.getElementById('cloud-channels-list');
  if (chEl) {
    if (chs.length === 0) {
      chEl.innerHTML = '<p class="muted small-text">Chưa có kênh liên kết nào. Thêm GitHub Token, Telegram, Discord, Webhook ở trên hoặc đăng nhập Google Drive + Gmail để tự kích hoạt kênh Gmail!</p>';
    } else {
      const iconMap = { github: '🐙', gmail: '📧', telegram: '✈️', discord: '💬', webhook: '🌐' };
      chEl.innerHTML = chs.map((c) => `
        <div class="file-item">
          <div style="min-width:0;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong>${iconMap[c.kind] || '🔗'} ${escapeHtml(c.name)}</strong>
              <span class="pill pill-blue">${escapeHtml(c.kind.toUpperCase())}</span>
              <span class="pill ${c.enabled ? 'pill-ok' : 'pill-off'}">${c.enabled ? '🟢 Hoạt động' : '⏸ Tắt'}</span>
              ${c.allowAiUse ? '<span class="pill pill-idle">🤖 AI dùng</span>' : ''}
              ${c.notifyBackup ? '<span class="pill pill-idle">🛡️ Báo Backup</span>' : ''}
              ${c.notifyWatchdog ? '<span class="pill pill-idle">🐕 Báo Watchdog</span>' : ''}
            </div>
            <div class="proj-path">${c.config?.username ? `User: <code>${escapeHtml(c.config.username)}</code> • ` : ''}${c.config?.defaultRepo ? `Repo: <code>${escapeHtml(c.config.defaultRepo)}</code> • ` : ''}${c.config?.email ? `Email: <code>${escapeHtml(c.config.email)}</code> • ` : ''}${c.config?.chatId ? `ChatID: <code>${escapeHtml(c.config.chatId)}</code> • ` : ''}${c.config?.hostPreview ? `Host: <code>${escapeHtml(c.config.hostPreview)}</code> • ` : ''}Đã gọi ${c.stats?.calls || 0} lần${c.stats?.lastError ? ` • <span style="color:var(--danger-ink);">⚠️ ${escapeHtml(c.stats.lastError)}</span>` : ''}</div>
          </div>
          <div class="btn-group">
            <button type="button" class="btn btn-xs btn-secondary" onclick="testCloudChannel('${escapeHtml(c.id)}')">🧪 Test</button>
            ${c.kind === 'github' ? `<button type="button" class="btn btn-xs btn-accent" onclick="inspectGitHubRepos('${escapeHtml(c.id)}')">📦 Repos</button>` : ''}
            ${c.kind === 'gmail' ? `<button type="button" class="btn btn-xs btn-accent" onclick="inspectGmailInbox('${escapeHtml(c.id)}')">📧 Hộp thư</button>` : ''}
            <button type="button" class="btn btn-danger-xs" onclick="deleteCloudChannel('${escapeHtml(c.id)}')">Xoá</button>
          </div>
        </div>`).join('');
    }
  }

  // Activity Log
  const logEl = document.getElementById('cloud-activity-list');
  if (logEl) {
    const logs = hub.activityLog || [];
    if (logs.length === 0) {
      logEl.innerHTML = '<p class="muted small-text">Chưa có hoạt động Cloud / Backup nào.</p>';
    } else {
      logEl.innerHTML = logs.slice(0, 20).map((l) => `
        <div class="file-item">
          <div>
            <strong>${l.status === 'ok' ? '✅' : 'ℹ️'} ${escapeHtml(l.target || l.kind || '')}</strong>
            <div class="proj-path">${escapeHtml(l.message || '')}</div>
          </div>
          <span class="muted small-text">${new Date(l.at).toLocaleTimeString('vi-VN')}</span>
        </div>`).join('');
    }
  }
}

async function startCloudOAuth(provider, { emailHint = '', linkedAccountId = '' } = {}) {
  const scopesMode = document.getElementById('cloud-google-scope-mode')?.value || 'drive-and-gmail';
  const res = await fetch(`/api/cloud/oauth/${provider}/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      emailHint: emailHint || document.getElementById('cloud-google-email-hint')?.value.trim() || '',
      scopesMode,
      linkedAccountId: linkedAccountId || pendingGmailLinkAccountId || ''
    })
  });
  const data = await res.json();
  if (!res.ok) {
    const details = document.getElementById('cloud-oauth-details');
    if (details) details.open = true;
    showToast(`⚠️ ${data.error || 'Chưa cấu hình OAuth App'}`);
    return;
  }
  window.open(data.authUrl, 'tunlink_cloud_oauth', 'width=560,height=720');
  showToast('🌐 Đã mở cửa sổ đăng nhập OAuth2 — hoàn tất cấp quyền xong TunLink sẽ tự cập nhật!');
}

window.connectGoogleDriveForGmail = function (accountId, email) {
  pendingGmailLinkAccountId = accountId || '';
  startCloudOAuth('google', { emailHint: email, linkedAccountId: accountId });
};

window.addEventListener('message', (ev) => {
  if (ev?.data?.type === 'tunlink-cloud-connected') {
    lastCloudHubFp = '';
    showToast('✅ Đã kết nối ổ Cloud OAuth2 thành công!');
    fetchMesh();
  }
});

document.getElementById('btn-cloud-connect-google')?.addEventListener('click', () => startCloudOAuth('google'));
document.getElementById('btn-cloud-connect-onedrive')?.addEventListener('click', () => startCloudOAuth('onedrive'));
document.getElementById('btn-cloud-refresh')?.addEventListener('click', async () => {
  const res = await fetch('/api/cloud/state?refresh=1');
  if (res.ok && meshData) {
    meshData.cloudHub = await res.json();
    lastCloudHubFp = '';
    renderCloudHub();
    showToast('🔄 Đã quét lại ổ Cloud & rclone!');
  }
});

document.getElementById('btn-cloud-rclone-install')?.addEventListener('click', async () => {
  const res = await fetch('/api/cloud/rclone/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'install' })
  });
  const data = await res.json();
  showToast(data.ok ? `⬇️ ${data.message}` : `⚠️ ${data.error}`);
});

document.getElementById('btn-cloud-rclone-auth')?.addEventListener('click', async () => {
  const name = prompt('Đặt tên remote rclone (vd: gdrive hoặc onedrive):', 'gdrive');
  if (!name) return;
  const type = prompt('Loại Cloud rclone (drive = Google Drive, onedrive = OneDrive, dropbox, mega, s3):', 'drive');
  if (!type) return;
  const res = await fetch('/api/cloud/rclone/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'quick-create', remoteName: name, remoteType: type })
  });
  const data = await res.json();
  showToast(data.ok ? `🔗 ${data.message}` : `⚠️ ${data.error}`);
});

document.getElementById('cloud-google-oauth-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await fetch('/api/cloud/oauth-app', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: 'google',
      clientId: document.getElementById('cloud-google-client-id')?.value.trim(),
      clientSecret: document.getElementById('cloud-google-client-secret')?.value.trim()
    })
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    document.getElementById('cloud-google-client-secret').value = '';
    showToast('✅ Đã lưu Google OAuth App mã hóa AES-256! Giờ bấm "🟢 Đăng nhập Google Drive + Gmail".');
  } else {
    showToast(`❌ ${data.error}`);
  }
});

document.getElementById('cloud-onedrive-oauth-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await fetch('/api/cloud/oauth-app', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: 'onedrive',
      clientId: document.getElementById('cloud-onedrive-client-id')?.value.trim(),
      clientSecret: document.getElementById('cloud-onedrive-client-secret')?.value.trim(),
      tenant: document.getElementById('cloud-onedrive-tenant')?.value.trim() || 'common'
    })
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    document.getElementById('cloud-onedrive-client-secret').value = '';
    showToast('✅ Đã lưu OneDrive OAuth App! Giờ bấm "☁️ Đăng nhập OneDrive API".');
  } else {
    showToast(`❌ ${data.error}`);
  }
});

document.getElementById('cloud-add-drive-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const kind = document.getElementById('cloud-drive-kind').value;
  const name = document.getElementById('cloud-drive-name').value.trim();
  const target = document.getElementById('cloud-drive-target').value.trim();
  const body = {
    kind,
    name,
    allowAiReadWrite: Boolean(document.getElementById('cloud-drive-ai').checked),
    useForBackup: Boolean(document.getElementById('cloud-drive-bak').checked)
  };
  if (kind === 'local-cloud') body.rootPath = target;
  else body.rcloneRemote = target;

  const res = await fetch('/api/cloud/drives', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    e.target.reset();
    showToast(`✅ Đã gắn ổ Cloud "${name}"!`);
  } else {
    showToast(`❌ ${data.error}`);
  }
});

window.toggleCloudDriveFlag = async function (driveId, field, value) {
  const res = await fetch('/api/cloud/drives', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: driveId, [field]: value })
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    showToast('✅ Đã cập nhật quyền ổ Cloud!');
  }
};

window.deleteCloudDrive = async function (driveId) {
  if (!confirm('Gỡ ổ Cloud này khỏi TunLink? (Không xóa file thật trên Google Drive/OneDrive)')) return;
  const res = await fetch(`/api/cloud/drives/${encodeURIComponent(driveId)}`, { method: 'DELETE' });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    showToast('🗑️ Đã gỡ ổ Cloud.');
  }
};

async function browseCloudCurrent(driveIdOverride = '', pathOverride = null) {
  if (nasActiveSpaceId) {
    return browseNasSpace(nasActiveSpaceId, nasActiveSpaceArea, pathOverride !== null ? pathOverride : (document.getElementById('cloud-browser-path')?.value.trim() || ''));
  }
  updateCloudScopeBanner();
  const driveId = driveIdOverride || document.getElementById('cloud-browser-drive')?.value || cloudSelectedDriveId;
  if (!driveId) {
    showToast('⚠️ Hãy chọn hoặc gắn ít nhất 1 ổ Cloud / NAS trước.');
    return;
  }
  cloudSelectedDriveId = driveId;
  const pathInp = document.getElementById('cloud-browser-path');
  const folder = pathOverride !== null ? pathOverride : (pathInp?.value.trim() || '');
  cloudCurrentPath = folder;
  if (pathInp) pathInp.value = folder;

  const listEl = document.getElementById('cloud-browser-list');
  if (listEl) listEl.innerHTML = '<p class="muted small-text">⏳ Đang tải danh sách file...</p>';

  const res = await fetch(`/api/cloud/browse?driveId=${encodeURIComponent(driveId)}&path=${encodeURIComponent(folder)}`);
  const data = await res.json();
  if (!res.ok) {
    if (listEl) listEl.innerHTML = `<p class="small-text" style="color:var(--danger-ink);">❌ ${escapeHtml(data.error || 'Không mở được thư mục Cloud/NAS')}</p>`;
    return;
  }

  const entries = data.entries || [];
  if (entries.length === 0) {
    listEl.innerHTML = `<p class="muted small-text">Thư mục <code>/${escapeHtml(data.currentPath || '')}</code> đang trống. Bạn hoặc AI có thể ghi file vào đây ngay!</p>`;
    return;
  }

  listEl.innerHTML = entries.map((ent) => `
    <div class="file-item">
      <div style="min-width:0;">
        <strong>${ent.isDirectory ? '📁' : '📄'} ${escapeHtml(ent.name)}</strong>
        <div class="proj-path"><code>${escapeHtml(ent.path)}</code>${ent.isDirectory ? ' • Thư mục' : ` • ${formatBytes(ent.size || 0)}`}${ent.modifiedAt ? ` • ${new Date(ent.modifiedAt).toLocaleString('vi-VN')}` : ''}</div>
      </div>
      <div class="btn-group">
        ${ent.isDirectory
          ? `<button type="button" class="btn btn-xs btn-secondary" onclick="selectAndBrowseCloudDrive('${escapeJsAttr(driveId)}', '${escapeJsAttr(ent.path)}')">📂 Mở</button>`
          : `<button type="button" class="btn btn-xs btn-secondary" onclick="readCloudFileToEditor('${escapeJsAttr(driveId)}', '${escapeJsAttr(ent.path)}', '${escapeJsAttr(ent.id || '')}')">👁️ Đọc / Sửa</button>`}
        ${ent.webViewLink ? `<a class="btn btn-xs btn-ghost" href="${escapeHtml(ent.webViewLink)}" target="_blank" rel="noopener">🌐 Web</a>` : ''}
        <button type="button" class="btn btn-danger-xs" onclick="deleteCloudFileEntry('${escapeJsAttr(driveId)}', '${escapeJsAttr(ent.path)}', '${escapeJsAttr(ent.id || '')}')">Xoá</button>
      </div>
    </div>`).join('');
}

window.selectAndBrowseCloudDrive = function (driveId, folderPath = '') {
  nasActiveSpaceId = '';
  nasActiveSpaceArea = 'private';
  updateCloudScopeBanner();
  const sel = document.getElementById('cloud-browser-drive');
  if (sel) sel.value = driveId;
  browseCloudCurrent(driveId, folderPath);
};

window.readCloudFileToEditor = async function (driveId, relPath, fileId) {
  const endpoint = nasActiveSpaceId
    ? `/api/cloud/nas/spaces/${encodeURIComponent(nasActiveSpaceId)}/read`
    : '/api/cloud/read';
  const payload = nasActiveSpaceId
    ? { area: nasActiveSpaceArea, path: relPath }
    : { driveId, path: relPath, fileId };
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  const pInp = document.getElementById('cloud-write-path');
  const cInp = document.getElementById('cloud-write-content');
  if (pInp) pInp.value = relPath;
  if (cInp) cInp.value = data.content || '';
  pInp?.closest('details')?.setAttribute('open', 'open');
  showToast(`📄 Đã tải "${data.name}" vào trình xem/sửa bên dưới!`);
};

window.deleteCloudFileEntry = async function (driveId, relPath, fileId) {
  if (!confirm(`Xóa "${relPath}"?`)) return;
  const endpoint = nasActiveSpaceId
    ? `/api/cloud/nas/spaces/${encodeURIComponent(nasActiveSpaceId)}/delete`
    : '/api/cloud/delete';
  const payload = nasActiveSpaceId
    ? { area: nasActiveSpaceArea, path: relPath }
    : { driveId, path: relPath, fileId };
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (res.ok) {
    showToast(`🗑️ Đã xóa ${relPath}`);
    browseCloudCurrent(driveId, cloudCurrentPath);
  } else {
    showToast(`❌ ${data.error}`);
  }
};

document.getElementById('btn-cloud-browse')?.addEventListener('click', () => browseCloudCurrent());
document.getElementById('btn-cloud-jump-ai')?.addEventListener('click', () => {
  if (nasActiveSpaceId) {
    return browseNasSpace(nasActiveSpaceId, 'private', 'workspace');
  }
  const d = (meshData?.cloudHub?.drives || []).find((x) => x.id === document.getElementById('cloud-browser-drive')?.value);
  browseCloudCurrent('', d?.aiFolder || 'TunLink-AI-Space');
});
document.getElementById('btn-cloud-jump-bak')?.addEventListener('click', () => {
  nasActiveSpaceId = '';
  updateCloudScopeBanner();
  const d = (meshData?.cloudHub?.drives || []).find((x) => x.id === document.getElementById('cloud-browser-drive')?.value);
  browseCloudCurrent('', d?.backupFolder || 'TunLink-Backups');
});
document.getElementById('btn-cloud-up')?.addEventListener('click', () => {
  const cur = (document.getElementById('cloud-browser-path')?.value || '').trim().replace(/\/+$/, '');
  const parent = cur.includes('/') ? cur.slice(0, cur.lastIndexOf('/')) : '';
  browseCloudCurrent('', parent);
});
document.getElementById('btn-cloud-mkdir')?.addEventListener('click', async () => {
  const name = prompt('Tên thư mục mới:');
  if (!name) return;
  const cur = (document.getElementById('cloud-browser-path')?.value || '').trim();
  const full = cur ? `${cur}/${name}` : name;

  if (nasActiveSpaceId) {
    const res = await fetch(`/api/cloud/nas/spaces/${encodeURIComponent(nasActiveSpaceId)}/mkdir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ area: nasActiveSpaceArea, path: full })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(`📁 Đã tạo thư mục ${full}`);
      browseNasSpace(nasActiveSpaceId, nasActiveSpaceArea, cur);
    } else {
      showToast(`❌ ${data.error}`);
    }
    return;
  }

  const driveId = document.getElementById('cloud-browser-drive')?.value;
  if (!driveId) return showToast('⚠️ Chọn ổ Cloud / NAS trước.');
  const res = await fetch('/api/cloud/mkdir', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ driveId, path: full })
  });
  const data = await res.json();
  if (res.ok) {
    showToast(`📁 Đã tạo thư mục ${full}`);
    browseCloudCurrent(driveId, cur);
  } else {
    showToast(`❌ ${data.error}`);
  }
});

document.getElementById('cloud-write-file-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const relPath = document.getElementById('cloud-write-path').value.trim();
  const content = document.getElementById('cloud-write-content').value;

  if (nasActiveSpaceId) {
    const res = await fetch(`/api/cloud/nas/spaces/${encodeURIComponent(nasActiveSpaceId)}/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ area: nasActiveSpaceArea, path: relPath, content })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(`✅ Đã ghi "${relPath}" vào kho NAS (${formatBytes(data.size || 0)})!`);
      browseNasSpace(nasActiveSpaceId, nasActiveSpaceArea, cloudCurrentPath);
    } else {
      showToast(`❌ ${data.error}`);
    }
    return;
  }

  const driveId = document.getElementById('cloud-browser-drive')?.value;
  if (!driveId) return showToast('⚠️ Hãy chọn ổ Cloud / NAS trước.');
  const res = await fetch('/api/cloud/write', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ driveId, path: relPath, content })
  });
  const data = await res.json();
  if (res.ok) {
    showToast(`✅ Đã ghi "${relPath}" lên Cloud/NAS (${formatBytes(data.size || 0)})!`);
    browseCloudCurrent(driveId, cloudCurrentPath);
  } else {
    showToast(`❌ ${data.error}`);
  }
});

// =========================================================
// WebDAV NAS & Isolated Per-Local-AI Spaces UI Logic
// =========================================================
function updateCloudScopeBanner() {
  const banner = document.getElementById('cloud-browser-scope-banner');
  if (!banner) return;
  if (!nasActiveSpaceId) {
    banner.classList.add('hidden');
    banner.innerHTML = '';
    return;
  }
  const sp = (meshData?.cloudHub?.nasSpaces || []).find((x) => x.id === nasActiveSpaceId);
  if (!sp) {
    nasActiveSpaceId = '';
    banner.classList.add('hidden');
    banner.innerHTML = '';
    return;
  }
  const allowShared = sp.scope && sp.scope !== 'private';
  banner.classList.remove('hidden');
  banner.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;width:100%;">
      <div class="small-text">
        <strong>🔒 Sandbox AI:</strong> <code>${escapeHtml(sp.nodeName)} / ${escapeHtml(sp.agentLabel)}</code>
        • Vùng: <span class="pill pill-blue">${nasActiveSpaceArea === 'shared' ? '🤝 shared/' : '🔐 private/'}</span>
        <span class="muted">(${escapeHtml(sp.rootRelPath)})</span>
      </div>
      <div class="btn-group">
        <button type="button" class="btn btn-xs ${nasActiveSpaceArea === 'private' ? 'btn-primary' : 'btn-ghost'}" onclick="browseNasSpace('${escapeJsAttr(sp.id)}', 'private', 'workspace')">💼 workspace/</button>
        <button type="button" class="btn btn-xs btn-ghost" onclick="browseNasSpace('${escapeJsAttr(sp.id)}', 'private', 'memory')">🧠 memory/</button>
        <button type="button" class="btn btn-xs btn-ghost" onclick="browseNasSpace('${escapeJsAttr(sp.id)}', 'private', 'outputs')">📤 outputs/</button>
        ${allowShared ? `<button type="button" class="btn btn-xs ${nasActiveSpaceArea === 'shared' ? 'btn-primary' : 'btn-secondary'}" onclick="browseNasSpace('${escapeJsAttr(sp.id)}', 'shared', '')">🤝 shared/</button>` : ''}
        <button type="button" class="btn btn-xs btn-ghost" onclick="exitNasSpaceBrowse()">↩️ Thoát Sandbox</button>
      </div>
    </div>`;
}

window.exitNasSpaceBrowse = function () {
  nasActiveSpaceId = '';
  nasActiveSpaceArea = 'private';
  updateCloudScopeBanner();
  browseCloudCurrent('', '');
};

window.browseNasSpace = async function (spaceId, area = 'private', relPath = '') {
  nasActiveSpaceId = spaceId;
  nasActiveSpaceArea = area === 'shared' ? 'shared' : 'private';
  cloudCurrentPath = relPath;
  const pathInp = document.getElementById('cloud-browser-path');
  if (pathInp) pathInp.value = relPath;
  updateCloudScopeBanner();

  const listEl = document.getElementById('cloud-browser-list');
  if (listEl) listEl.innerHTML = '<p class="muted small-text">⏳ Đang duyệt kho NAS riêng của Local AI...</p>';

  const res = await fetch(
    `/api/cloud/nas/spaces/${encodeURIComponent(spaceId)}/browse?area=${encodeURIComponent(nasActiveSpaceArea)}&path=${encodeURIComponent(relPath)}`
  );
  const data = await res.json();
  if (!res.ok) {
    if (listEl) listEl.innerHTML = `<p class="small-text" style="color:var(--danger-ink);">❌ ${escapeHtml(data.error || 'Không mở được phân vùng NAS')}</p>`;
    return;
  }

  const entries = data.entries || [];
  if (entries.length === 0) {
    listEl.innerHTML = `<p class="muted small-text">Thư mục <code>/${escapeHtml(data.currentPath || '')}</code> trong kho AI đang trống. AI hoặc bạn có thể ghi dữ liệu vào đây ngay!</p>`;
    return;
  }

  listEl.innerHTML = entries.map((ent) => `
    <div class="file-item">
      <div style="min-width:0;">
        <strong>${ent.isDirectory ? '📁' : '📄'} ${escapeHtml(ent.name)}</strong>
        <div class="proj-path"><code>${escapeHtml(ent.path)}</code>${ent.isDirectory ? ' • Thư mục' : ` • ${formatBytes(ent.size || 0)}`}${ent.modifiedAt ? ` • ${new Date(ent.modifiedAt).toLocaleString('vi-VN')}` : ''}</div>
      </div>
      <div class="btn-group">
        ${ent.isDirectory
          ? `<button type="button" class="btn btn-xs btn-secondary" onclick="browseNasSpace('${escapeJsAttr(spaceId)}', '${escapeJsAttr(nasActiveSpaceArea)}', '${escapeJsAttr(ent.path)}')">📂 Mở</button>`
          : `<button type="button" class="btn btn-xs btn-secondary" onclick="readCloudFileToEditor('', '${escapeJsAttr(ent.path)}', '')">👁️ Đọc / Sửa</button>`}
        <button type="button" class="btn btn-danger-xs" onclick="deleteCloudFileEntry('', '${escapeJsAttr(ent.path)}', '')">Xoá</button>
      </div>
    </div>`).join('');
};

function renderNasHub(hub) {
  const allDrives = hub.drives || [];
  const nasDrives = allDrives.filter((d) => d.kind === 'nas-webdav');
  const spaces = hub.nasSpaces || [];

  const drvPill = document.getElementById('nas-drives-pill');
  if (drvPill) {
    const readyCount = nasDrives.filter((d) => d.enabled && d.connected).length;
    drvPill.textContent = `${readyCount}/${nasDrives.length} NAS`;
    drvPill.className = `pill ${readyCount > 0 ? 'pill-ok' : 'pill-idle'}`;
  }
  const spPill = document.getElementById('nas-spaces-pill');
  if (spPill) {
    spPill.textContent = `${spaces.filter((s) => s.enabled).length} kho AI`;
    spPill.className = `pill ${spaces.length > 0 ? 'pill-ok' : 'pill-idle'}`;
  }

  const drvListEl = document.getElementById('nas-drives-list');
  if (drvListEl) {
    if (nasDrives.length === 0) {
      drvListEl.innerHTML = '<p class="muted small-text">Chưa kết nối NAS WebDAV nào. Mở mục "➕ Kết nối / Chỉnh sửa NAS WebDAV" ở trên để gắn Synology / QNAP / Nextcloud / TrueNAS.</p>';
    } else {
      drvListEl.innerHTML = nasDrives.map((d) => {
        const testBadge =
          d.lastTestOk === true
            ? `<span class="pill pill-ok">🟢 OK (${d.lastTestLatencyMs || 0}ms)</span>`
            : d.lastTestOk === false
            ? `<span class="pill pill-err" title="${escapeHtml(d.lastTestError || '')}">⚠️ Lỗi kết nối</span>`
            : '<span class="pill pill-idle">⏳ Chưa test</span>';
        const syncBadge = d.syncedFromNodeName
          ? `<span class="pill pill-blue">🔁 Từ ${escapeHtml(d.syncedFromNodeName)}</span>`
          : '';
        return `
          <div class="file-item">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>🗄️ ${escapeHtml(d.name)}</strong>
                <span class="pill pill-blue">${escapeHtml(d.provider || 'webdav')}</span>
                ${testBadge}
                ${d.allowAiReadWrite ? '<span class="pill pill-idle">🤖 Cách ly từng AI</span>' : '<span class="pill pill-off">🔒 Chặn AI</span>'}
                ${d.syncToSwarm ? '<span class="pill pill-idle">🔁 Sync Swarm</span>' : ''}
                ${syncBadge}
              </div>
              <div class="proj-path"><code>${escapeHtml(d.webdavUrl)}${d.webdavBasePath ? `/${escapeHtml(d.webdavBasePath)}` : ''}</code> • User: <code>${escapeHtml(d.username || '(anonymous)')}</code> • Đọc ${d.stats?.reads || 0} / Ghi ${d.stats?.writes || 0}</div>
            </div>
            <div class="btn-group">
              <button type="button" class="btn btn-xs btn-secondary" onclick="testSavedNasDrive('${escapeJsAttr(d.id)}')">🧪 Test</button>
              <button type="button" class="btn btn-xs btn-accent" onclick="selectAndBrowseCloudDrive('${escapeJsAttr(d.id)}', '${escapeJsAttr(d.aiFolder || 'TunLink-AI-Space')}')">📂 Duyệt gốc</button>
              <button type="button" class="btn btn-xs btn-ghost" onclick="editNasDrive('${escapeJsAttr(d.id)}')">✏️ Sửa</button>
              <button type="button" class="btn btn-danger-xs" onclick="deleteCloudDrive('${escapeJsAttr(d.id)}')">Xoá</button>
            </div>
          </div>`;
      }).join('');
    }
  }

  // Populate Space Provisioning & Drop Upload drive dropdowns
  const spDriveSel = document.getElementById('nas-space-drive');
  if (spDriveSel) {
    const prev = spDriveSel.value;
    spDriveSel.innerHTML =
      nasDrives.length === 0
        ? '<option value="">(Chưa có ổ NAS)</option>'
        : nasDrives.map((d) => `<option value="${escapeHtml(d.id)}">🗄️ ${escapeHtml(d.name)}</option>`).join('');
    if (prev && nasDrives.some((d) => d.id === prev)) spDriveSel.value = prev;
  }
  const upDriveSel = document.getElementById('nas-upload-drive');
  if (upDriveSel) {
    const prev = upDriveSel.value;
    upDriveSel.innerHTML =
      nasDrives.length === 0
        ? '<option value="">(Chưa có ổ NAS)</option>'
        : nasDrives.map((d) => `<option value="${escapeHtml(d.id)}">🗄️ ${escapeHtml(d.name)}</option>`).join('');
    if (prev && nasDrives.some((d) => d.id === prev)) upDriveSel.value = prev;
  }

  const desktopNodes = (meshData?.nodes || []).filter(
    (n) => n.deviceType !== 'mobile' && n.platform !== 'android' && n.deviceType !== 'browser'
  );
  const spNodeSel = document.getElementById('nas-space-node');
  if (spNodeSel) {
    const prev = spNodeSel.value;
    spNodeSel.innerHTML = desktopNodes
      .map((n) => `<option value="${escapeHtml(n.nodeId)}">${n.isSelf ? '🏠 ' : '💻 '}${escapeHtml(n.nodeName)}</option>`)
      .join('');
    if (prev && desktopNodes.some((n) => n.nodeId === prev)) spNodeSel.value = prev;
  }

  const filterSel = document.getElementById('nas-space-filter-node');
  if (filterSel) {
    const prev = filterSel.value;
    const nodeMap = new Map();
    for (const n of desktopNodes) nodeMap.set(n.nodeId, n.nodeName);
    for (const sp of spaces) {
      if (sp.nodeId && !nodeMap.has(sp.nodeId)) nodeMap.set(sp.nodeId, sp.nodeName || sp.nodeId);
    }
    filterSel.innerHTML =
      '<option value="">Tất cả máy trong Swarm</option>' +
      Array.from(nodeMap.entries())
        .map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`)
        .join('');
    if (prev && (prev === '' || nodeMap.has(prev))) filterSel.value = prev;
  }

  const datalistEl = document.getElementById('nas-space-agent-datalist');
  if (datalistEl) {
    const opts = new Set();
    for (const n of desktopNodes) {
      for (const m of n.ollama?.models || []) {
        if (m?.name) opts.add(m.name);
      }
    }
    for (const b of meshData?.ecosystem?.builtins || []) {
      if (b?.id) opts.add(`ecosystem:${b.id}`);
    }
    datalistEl.innerHTML = Array.from(opts)
      .map((v) => `<option value="${escapeHtml(v)}"></option>`)
      .join('');
  }

  // Render isolated Local AI spaces list
  const spListEl = document.getElementById('nas-spaces-list');
  if (spListEl) {
    const filterNode = document.getElementById('nas-space-filter-node')?.value || '';
    const filtered = filterNode ? spaces.filter((s) => s.nodeId === filterNode) : spaces;
    if (filtered.length === 0) {
      spListEl.innerHTML =
        '<p class="muted small-text">Chưa có phân vùng riêng nào. Bấm "✨ Tự cấp kho cho Local AI" hoặc tạo phân vùng thủ công ở form trên.</p>';
    } else {
      const scopeLabel = {
        private: '🔒 Riêng tư tuyệt đối',
        'private+shared-ro': '👁️ Riêng + Đọc shared/',
        'private+shared-rw': '🤝 Riêng + Đọc/Ghi shared/'
      };
      spListEl.innerHTML = filtered.map((sp) => `
        <div class="file-item nas-space-card">
          <div style="min-width:0;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong>🤖 ${escapeHtml(sp.agentLabel || sp.model || sp.agentKey)}</strong>
              <span class="pill pill-blue">💻 ${escapeHtml(sp.nodeName || sp.nodeId)}</span>
              <span class="pill ${sp.scope === 'private' ? 'pill-ok' : 'pill-idle'}">${scopeLabel[sp.scope] || escapeHtml(sp.scope)}</span>
              ${sp.enabled ? '' : '<span class="pill pill-off">⏸ Đã khóa</span>'}
              ${sp.quotaMb > 0 ? `<span class="pill pill-idle">${sp.quotaMb} MB max</span>` : ''}
            </div>
            <div class="proj-path">
              NAS: <strong>${escapeHtml(sp.driveName)}</strong> • Thư mục: <code>${escapeHtml(sp.rootRelPath)}</code> • Token: <code>${escapeHtml(sp.tokenPreview || 'tlnas_****')}</code> • Đọc ${sp.stats?.reads || 0} / Ghi ${sp.stats?.writes || 0}
            </div>
          </div>
          <div class="btn-group">
            <button type="button" class="btn btn-xs btn-accent" onclick="browseNasSpace('${escapeJsAttr(sp.id)}', 'private', '')">📂 Duyệt kho</button>
            <button type="button" class="btn btn-xs btn-secondary" onclick="revealNasSpaceToken('${escapeJsAttr(sp.id)}')">📋 Copy Token</button>
            <button type="button" class="btn btn-xs btn-ghost" onclick="cycleNasSpaceScope('${escapeJsAttr(sp.id)}', '${escapeJsAttr(sp.scope)}')">🔀 Đổi Shared</button>
            <button type="button" class="btn btn-xs btn-ghost" onclick="rotateNasSpaceToken('${escapeJsAttr(sp.id)}')">🔑 Đổi Token</button>
            <button type="button" class="btn btn-danger-xs" onclick="deleteNasSpace('${escapeJsAttr(sp.id)}')">Xoá</button>
          </div>
        </div>`).join('');
    }
  }
  updateCloudScopeBanner();
  syncNasHostNodeDropdown();
  loadNasHostState(false);
  refreshNasDropsList(false);
}

// =========================================================
// Built-in Local Disk / Partition -> NAS Host UI (Multi-Machine)
// =========================================================
let nasHostState = {
  nodeId: '',
  nodeName: '',
  platform: '',
  slot: 1,
  disks: [],
  shares: [],
  lanBaseUrl: '',
  internetBaseUrl: '',
  slotBaseUrl: '',
  loading: false,
  error: '',
  fetchedAt: 0,
  fetchedNodeId: ''
};

function getNasHostDesktopNodes() {
  return (meshData?.nodes || []).filter(
    (n) => n.deviceType !== 'mobile' && n.platform !== 'android' && n.deviceType !== 'browser'
  );
}

function getNasHostSelectedNode() {
  const nodes = getNasHostDesktopNodes();
  const sel = document.getElementById('nas-host-target-node');
  const chosenId = sel?.value || '';
  return nodes.find((n) => n.nodeId === chosenId) || nodes.find((n) => n.isSelf) || nodes[0] || null;
}

function getNasHostApiPrefix(nodeId = '') {
  const nodes = getNasHostDesktopNodes();
  const target = nodeId ? nodes.find((n) => n.nodeId === nodeId) : getNasHostSelectedNode();
  if (!target || target.isSelf) return '';
  if (!target.slot) return '';
  return `/${target.slot}`;
}

function syncNasHostNodeDropdown() {
  const sel = document.getElementById('nas-host-target-node');
  if (!sel) return;
  const nodes = getNasHostDesktopNodes();
  if (nodes.length === 0) return;
  const prev = sel.value;
  sel.innerHTML = nodes
    .map((n) => {
      const slotTag = n.slot ? `/${n.slot} ` : '';
      const offlineTag = n.online === false ? ' [Offline]' : '';
      return `<option value="${escapeHtml(n.nodeId)}">${n.isSelf ? '🏠 ' : '💻 '}${slotTag}${escapeHtml(n.nodeName)}${offlineTag}</option>`;
    })
    .join('');
  if (prev && nodes.some((n) => n.nodeId === prev)) {
    sel.value = prev;
  } else {
    const selfNode = nodes.find((n) => n.isSelf);
    if (selfNode) sel.value = selfNode.nodeId;
  }
}

async function loadNasHostState(force = false) {
  syncNasHostNodeDropdown();
  const targetNode = getNasHostSelectedNode();
  const targetNodeId = targetNode?.nodeId || '';
  if (
    !force &&
    nasHostState.fetchedNodeId === targetNodeId &&
    Date.now() - nasHostState.fetchedAt < 10000
  ) {
    renderNasHostSection();
    return;
  }
  if (targetNode && !targetNode.isSelf && targetNode.online === false) {
    nasHostState = {
      ...nasHostState,
      nodeId: targetNode.nodeId,
      nodeName: targetNode.nodeName,
      disks: [],
      shares: [],
      loading: false,
      error: `Máy "${targetNode.nodeName}" hiện đang Offline — không thể quét ổ đĩa từ xa.`,
      fetchedAt: Date.now(),
      fetchedNodeId: targetNodeId
    };
    renderNasHostSection();
    return;
  }

  nasHostState.loading = true;
  nasHostState.error = '';
  renderNasHostSection();

  const prefix = getNasHostApiPrefix(targetNodeId);
  try {
    const res = await fetch(`${prefix}/api/cloud/nas/host/disks${force ? '?refresh=1' : ''}`);
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    nasHostState = {
      nodeId: data.nodeId || targetNodeId,
      nodeName: data.nodeName || targetNode?.nodeName || '',
      platform: data.platform || targetNode?.platform || '',
      slot: data.slot || targetNode?.slot || 1,
      disks: Array.isArray(data.disks) ? data.disks : [],
      shares: Array.isArray(data.shares) ? data.shares : [],
      lanBaseUrl: data.lanBaseUrl || '',
      internetBaseUrl: data.internetBaseUrl || '',
      slotBaseUrl: data.slotBaseUrl || '',
      loading: false,
      error: '',
      fetchedAt: Date.now(),
      fetchedNodeId: targetNodeId
    };
  } catch (err) {
    nasHostState = {
      ...nasHostState,
      loading: false,
      error: `Không tải được danh sách ổ đĩa: ${err.message}`,
      fetchedAt: Date.now(),
      fetchedNodeId: targetNodeId
    };
  }
  renderNasHostSection();
}

function renderNasHostSection() {
  const pillEl = document.getElementById('nas-host-count-pill');
  const disksEl = document.getElementById('nas-host-disks-grid');
  const sharesEl = document.getElementById('nas-host-shares-list');
  const shares = nasHostState.shares || [];
  const disks = nasHostState.disks || [];

  if (pillEl) {
    const activeCount = shares.filter((s) => s.enabled !== false && s.online !== false).length;
    pillEl.textContent = `${activeCount}/${shares.length} ổ đang phát NAS`;
    pillEl.className = `pill ${activeCount > 0 ? 'pill-ok' : 'pill-idle'}`;
  }

  if (disksEl) {
    if (nasHostState.loading && disks.length === 0) {
      disksEl.innerHTML = '<p class="muted small-text">⏳ Đang quét các ổ cứng &amp; phân vùng...</p>';
    } else if (nasHostState.error) {
      disksEl.innerHTML = `<p class="small-text" style="color:var(--danger-ink);">⚠️ ${escapeHtml(nasHostState.error)}</p>`;
    } else if (disks.length === 0) {
      disksEl.innerHTML = '<p class="muted small-text">Chưa phát hiện ổ đĩa nào. Bấm "🔄 Quét ổ đĩa" hoặc nhập đường dẫn phân vùng/thư mục tùy chỉnh bên dưới.</p>';
    } else {
      disksEl.innerHTML = disks.map((d) => {
        const pct = Math.min(100, Math.max(0, Number(d.usedPercent) || 0));
        const sizeLabel = d.sizeGb > 0 ? `Còn trống ${d.freeGb} GB / ${d.sizeGb} GB` : 'Đang gắn';
        const kindTag = d.isExternal ? '🔌 Gắn rời / USB' : (d.fileSystem || 'Ổ cứng');
        const btnLabel = d.alreadyShared ? '✅ Đang phát NAS' : '⚡ Bật NAS ngay';
        return `
          <div class="nas-disk-card ${d.alreadyShared ? 'is-shared' : ''}">
            <div>
              <div class="nas-disk-head">
                <div class="nas-disk-title">${escapeHtml(d.shortLabel || d.label || d.path)}</div>
                <span class="pill ${d.alreadyShared ? 'pill-ok' : 'pill-idle'}">${d.alreadyShared ? 'NAS ON' : escapeHtml(kindTag)}</span>
              </div>
              <div class="nas-disk-meta"><code>${escapeHtml(d.path)}</code> • ${escapeHtml(sizeLabel)}</div>
              ${d.sizeGb > 0 ? `
                <div class="nas-disk-bar" title="Đã dùng ${pct}%">
                  <div class="nas-disk-bar-fill ${pct >= 90 ? 'is-warn' : ''}" style="width:${pct}%"></div>
                </div>` : ''}
            </div>
            <div class="btn-group">
              ${d.alreadyShared
                ? `<button type="button" class="btn btn-xs btn-secondary" onclick="showNasHostMountGuide('${escapeJsAttr(d.shareId)}')">🔗 Địa chỉ Mount</button>
                   <button type="button" class="btn btn-xs btn-ghost" onclick="editNasHostShare('${escapeJsAttr(d.shareId)}')">✏️ Sửa</button>`
                : `<button type="button" class="btn btn-xs btn-primary" onclick="quickShareDiskAsNas('${escapeJsAttr(d.path)}', '${escapeJsAttr(d.suggestedName || d.shortLabel || d.path)}', '${escapeJsAttr(d.suggestedSlug || '')}')">${btnLabel}</button>
                   <button type="button" class="btn btn-xs btn-ghost" onclick="prefillNasHostForm('${escapeJsAttr(d.path)}', '${escapeJsAttr(d.suggestedName || '')}', '${escapeJsAttr(d.suggestedSlug || '')}')">⚙️ Tùy chỉnh</button>`}
            </div>
          </div>`;
      }).join('');
    }
  }

  if (sharesEl) {
    if (shares.length === 0) {
      sharesEl.innerHTML = '<p class="muted small-text">Chưa có ổ cứng / phân vùng nào đang chia sẻ NAS trên máy này. Bấm "⚡ Bật NAS ngay" trên bất kỳ ổ đĩa nào ở trên!</p>';
    } else {
      sharesEl.innerHTML = shares.map((s) => {
        const statusPill = !s.enabled
          ? '<span class="pill pill-off">⏸ Đã tạm tắt</span>'
          : s.online === false
          ? '<span class="pill pill-err">⚠️ Chưa gắn ổ</span>'
          : '<span class="pill pill-ok">🟢 Đang phát NAS</span>';
        const modePill = s.readOnly
          ? '<span class="pill pill-warn">👁️ Chỉ đọc</span>'
          : '<span class="pill pill-blue">✍️ Đọc/Ghi</span>';
        const capInfo = s.sizeGb > 0 ? ` • Trống ${s.freeGb}/${s.sizeGb} GB` : '';
        return `
          <div class="file-item nas-space-card">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>💽 ${escapeHtml(s.name)}</strong>
                ${statusPill}
                ${modePill}
                <span class="pill pill-idle">/dav/${escapeHtml(s.slug)}</span>
              </div>
              <div class="proj-path">
                Gốc: <code>${escapeHtml(s.rootPath)}</code>${escapeHtml(capInfo)} • LAN: <code>${escapeHtml(s.lanUrl)}</code> • User: <code>${escapeHtml(s.username)}</code> • Yêu cầu: ${s.stats?.requests || 0}
              </div>
            </div>
            <div class="btn-group">
              <button type="button" class="btn btn-xs btn-accent" onclick="showNasHostMountGuide('${escapeJsAttr(s.id)}')">🔗 Kết nối / Mount</button>
              <button type="button" class="btn btn-xs btn-secondary" onclick="toggleNasHostShare('${escapeJsAttr(s.id)}', { enabled: ${!s.enabled} })">${s.enabled ? '⏸ Tắt' : '▶️ Bật'}</button>
              <button type="button" class="btn btn-xs btn-ghost" onclick="toggleNasHostShare('${escapeJsAttr(s.id)}', { readOnly: ${!s.readOnly} })">${s.readOnly ? '✍️ Mở Ghi' : '👁️ Chỉ đọc'}</button>
              <button type="button" class="btn btn-xs btn-ghost" onclick="editNasHostShare('${escapeJsAttr(s.id)}')">✏️ Sửa</button>
              <button type="button" class="btn btn-danger-xs" onclick="deleteNasHostShare('${escapeJsAttr(s.id)}')">Tắt chia sẻ</button>
            </div>
          </div>`;
      }).join('');
    }
  }
}

function resetNasHostForm() {
  const form = document.getElementById('nas-host-form');
  if (form) form.reset();
  const editId = document.getElementById('nas-host-edit-id');
  if (editId) editId.value = '';
  const userInp = document.getElementById('nas-host-username');
  if (userInp) userInp.value = 'tunlink';
  document.getElementById('btn-nas-host-cancel')?.classList.add('hidden');
}

document.getElementById('btn-nas-host-cancel')?.addEventListener('click', resetNasHostForm);
document.getElementById('btn-nas-host-refresh')?.addEventListener('click', () => loadNasHostState(true));
document.getElementById('nas-host-target-node')?.addEventListener('change', () => {
  document.getElementById('nas-host-mount-box')?.classList.add('hidden');
  resetNasHostForm();
  loadNasHostState(false);
});

window.prefillNasHostForm = function (rootPath, suggestedName, suggestedSlug) {
  const det = document.getElementById('nas-host-custom-details');
  if (det) det.open = true;
  resetNasHostForm();
  document.getElementById('nas-host-root-path').value = rootPath || '';
  document.getElementById('nas-host-name').value = suggestedName || '';
  document.getElementById('nas-host-slug').value = suggestedSlug || '';
  document.getElementById('nas-host-root-path')?.focus();
};

window.editNasHostShare = function (shareId) {
  const share = (nasHostState.shares || []).find((s) => s.id === shareId);
  if (!share) return;
  const det = document.getElementById('nas-host-custom-details');
  if (det) det.open = true;
  document.getElementById('nas-host-edit-id').value = share.id;
  document.getElementById('nas-host-root-path').value = share.rootPath || '';
  document.getElementById('nas-host-name').value = share.name || '';
  document.getElementById('nas-host-slug').value = share.slug || '';
  document.getElementById('nas-host-username').value = share.username || 'tunlink';
  document.getElementById('nas-host-password').value = '';
  document.getElementById('nas-host-readonly').checked = Boolean(share.readOnly);
  document.getElementById('nas-host-register-hub').checked = share.autoRegisterHub !== false;
  document.getElementById('nas-host-sync-swarm').checked = share.syncToSwarm !== false;
  document.getElementById('nas-host-use-backup').checked = share.useForBackup !== false;
  document.getElementById('btn-nas-host-cancel')?.classList.remove('hidden');
  showToast(`✏️ Đang sửa ổ NAS "${share.name}" (để trống mật khẩu nếu giữ nguyên).`);
};

async function submitNasHostSharePayload(payload) {
  const targetNode = getNasHostSelectedNode();
  const targetNodeId = targetNode?.nodeId || '';
  const prefix = getNasHostApiPrefix(targetNodeId);
  const res = await fetch(`${prefix}/api/cloud/nas/host/shares`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }

  // If sharing a disk on a remote Swarm peer, also register it into this Hub's CloudHub
  if (targetNode && !targetNode.isSelf && payload.autoRegisterHub !== false && data.share) {
    const credRes = await fetch(`${prefix}/api/cloud/nas/host/shares/${encodeURIComponent(data.share.id)}/reveal-credentials`, {
      method: 'POST'
    }).catch(() => null);
    const cred = credRes && credRes.ok ? await credRes.json() : null;
    if (cred?.lanUrl) {
      const hubRegRes = await fetch('/api/cloud/nas/drives', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          syncId: `sync-${data.share.id}`,
          provider: 'tunlink-nas',
          name: `${data.share.name} (${targetNode.nodeName})`,
          webdavUrl: cred.lanUrl,
          webdavBasePath: '',
          username: cred.username,
          password: cred.password,
          syncToSwarm: payload.syncToSwarm !== false,
          useForBackup: payload.useForBackup !== false,
          allowAiReadWrite: !payload.readOnly,
          localHostShareId: '',
          hostNodeName: targetNode.nodeName,
          syncNow: payload.syncToSwarm !== false
        })
      }).catch(() => null);
      if (hubRegRes && hubRegRes.ok) {
        const hubRegData = await hubRegRes.json();
        if (meshData && hubRegData.cloudHub) meshData.cloudHub = hubRegData.cloudHub;
      }
    }
  } else if (meshData && data.cloudHub) {
    meshData.cloudHub = data.cloudHub;
  }

  nasHostState.shares = data.shares || nasHostState.shares;
  nasHostState.disks = data.disks || nasHostState.disks;
  lastCloudHubFp = '';
  renderCloudHub();
  renderNasHostSection();
  return data;
}

window.quickShareDiskAsNas = async function (rootPath, suggestedName, suggestedSlug) {
  showToast(`⏳ Đang biến "${rootPath}" thành ổ NAS WebDAV độc lập...`);
  try {
    const data = await submitNasHostSharePayload({
      rootPath,
      name: suggestedName,
      slug: suggestedSlug,
      autoRegisterHub: true,
      syncToSwarm: true,
      useForBackup: true
    });
    showToast(`✅ Đã bật ổ NAS "${data.share?.name}"! Có thể gắn vào Windows / macOS / Swarm ngay.`);
    if (data.share?.id) showNasHostMountGuide(data.share.id);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

document.getElementById('nas-host-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const editId = document.getElementById('nas-host-edit-id')?.value.trim() || '';
  const payload = {
    id: editId || undefined,
    rootPath: document.getElementById('nas-host-root-path')?.value.trim() || '',
    name: document.getElementById('nas-host-name')?.value.trim() || '',
    slug: document.getElementById('nas-host-slug')?.value.trim() || '',
    username: document.getElementById('nas-host-username')?.value.trim() || 'tunlink',
    password: document.getElementById('nas-host-password')?.value || '',
    readOnly: Boolean(document.getElementById('nas-host-readonly')?.checked),
    autoRegisterHub: Boolean(document.getElementById('nas-host-register-hub')?.checked),
    syncToSwarm: Boolean(document.getElementById('nas-host-sync-swarm')?.checked),
    useForBackup: Boolean(document.getElementById('nas-host-use-backup')?.checked)
  };
  try {
    const data = await submitNasHostSharePayload(payload);
    resetNasHostForm();
    const det = document.getElementById('nas-host-custom-details');
    if (det) det.open = false;
    showToast(`✅ Đã lưu & bật ổ NAS "${data.share?.name}"!`);
    if (data.share?.id) showNasHostMountGuide(data.share.id);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
});

window.toggleNasHostShare = async function (shareId, patch) {
  const prefix = getNasHostApiPrefix();
  const res = await fetch(`${prefix}/api/cloud/nas/host/shares/${encodeURIComponent(shareId)}/toggle`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch || {})
  });
  const data = await res.json();
  if (res.ok && data.ok) {
    nasHostState.shares = data.shares || nasHostState.shares;
    nasHostState.disks = data.disks || nasHostState.disks;
    if (meshData && data.cloudHub && !prefix) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    renderNasHostSection();
    showToast(`✅ Đã cập nhật trạng thái ổ NAS "${data.share?.name}".`);
  } else {
    showToast(`❌ ${data.error || 'Lỗi cập nhật'}`);
  }
};

window.showNasHostMountGuide = async function (shareId) {
  const box = document.getElementById('nas-host-mount-box');
  if (!box) return;
  box.classList.remove('hidden');
  box.innerHTML = '<p class="muted small-text">⏳ Đang lấy thông tin kết nối WebDAV...</p>';

  const prefix = getNasHostApiPrefix();
  const res = await fetch(`${prefix}/api/cloud/nas/host/shares/${encodeURIComponent(shareId)}/reveal-credentials`, {
    method: 'POST'
  });
  const c = await res.json();
  if (!res.ok || !c.ok) {
    box.innerHTML = `<p class="small-text" style="color:var(--danger-ink);">❌ ${escapeHtml(c.error || 'Không lấy được thông tin kết nối')}</p>`;
    return;
  }

  box.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
      <strong>🔗 Hướng dẫn gắn (Mount) ổ NAS: ${escapeHtml(c.name)}</strong>
      <div class="btn-group">
        <button type="button" class="btn btn-xs btn-ghost" onclick="rotateNasHostPassword('${escapeJsAttr(c.shareId)}')">🔑 Đổi mật khẩu</button>
        <button type="button" class="btn btn-xs btn-ghost" onclick="document.getElementById('nas-host-mount-box').classList.add('hidden')">✖ Đóng</button>
      </div>
    </div>
    <div class="nas-mount-cmd">
      <div class="small-text"><strong>URL LAN:</strong> <code>${escapeHtml(c.lanUrl)}</code> • User: <code>${escapeHtml(c.username)}</code> • Pass: <code>${escapeHtml(c.password)}</code></div>
      <div class="btn-group">
        <button type="button" class="btn btn-xs btn-secondary" onclick="copyTextValue('${escapeJsAttr(c.lanUrl)}', 'Đã copy WebDAV URL LAN!')">📋 Copy URL</button>
        <button type="button" class="btn btn-xs btn-secondary" onclick="copyTextValue('${escapeJsAttr(c.password)}', 'Đã copy mật khẩu WebDAV!')">📋 Copy Pass</button>
      </div>
    </div>
    ${c.internetUrl ? `
    <div class="nas-mount-cmd">
      <div class="small-text"><strong>URL Internet (Cloudflare Tunnel):</strong> <code>${escapeHtml(c.internetUrl)}</code></div>
      <button type="button" class="btn btn-xs btn-secondary" onclick="copyTextValue('${escapeJsAttr(c.internetUrl)}', 'Đã copy WebDAV URL Internet!')">📋 Copy Internet URL</button>
    </div>` : ''}
    <div class="nas-mount-cmd">
      <div class="small-text"><strong>🪟 Windows (Map Network Drive / CMD):</strong> <code>${escapeHtml(c.windowsCmd)}</code></div>
      <button type="button" class="btn btn-xs btn-ghost" onclick="copyTextValue('${escapeJsAttr(c.windowsCmd)}', 'Đã copy lệnh net use Windows!')">📋 Copy lệnh</button>
    </div>
    <div class="nas-mount-cmd">
      <div class="small-text"><strong>🍎 macOS Finder (Cmd+K) / Linux (rclone):</strong> <code>${escapeHtml(c.linuxCmd)}</code></div>
      <button type="button" class="btn btn-xs btn-ghost" onclick="copyTextValue('${escapeJsAttr(c.linuxCmd)}', 'Đã copy lệnh rclone Linux/macOS!')">📋 Copy lệnh</button>
    </div>
  `;
};

window.rotateNasHostPassword = async function (shareId) {
  if (!confirm('Đổi mật khẩu truy cập WebDAV mới cho ổ NAS này? Các máy Swarm đang online sẽ tự đồng bộ mật khẩu mới.')) return;
  const prefix = getNasHostApiPrefix();
  const res = await fetch(`${prefix}/api/cloud/nas/host/shares/${encodeURIComponent(shareId)}/rotate-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  const data = await res.json();
  if (res.ok && data.ok) {
    nasHostState.shares = data.shares || nasHostState.shares;
    renderNasHostSection();
    showToast('🔑 Đã đổi mật khẩu WebDAV mới!');
    showNasHostMountGuide(shareId);
  } else {
    showToast(`❌ ${data.error || 'Lỗi đổi mật khẩu'}`);
  }
};

window.deleteNasHostShare = async function (shareId) {
  if (!confirm('Tắt chia sẻ NAS cho ổ đĩa này?\n(Dữ liệu thật trên ổ cứng vẫn được giữ nguyên 100%, không xóa file nào).')) return;
  const prefix = getNasHostApiPrefix();
  const res = await fetch(`${prefix}/api/cloud/nas/host/shares/${encodeURIComponent(shareId)}`, { method: 'DELETE' });
  const data = await res.json();
  if (res.ok && data.ok) {
    nasHostState.shares = data.shares || [];
    nasHostState.disks = data.disks || [];
    if (meshData && data.cloudHub && !prefix) meshData.cloudHub = data.cloudHub;
    document.getElementById('nas-host-mount-box')?.classList.add('hidden');
    lastCloudHubFp = '';
    renderCloudHub();
    renderNasHostSection();
    showToast('🗑️ Đã tắt chia sẻ NAS (dữ liệu ổ cứng giữ nguyên).');
  } else {
    showToast(`❌ ${data.error || 'Lỗi tắt chia sẻ'}`);
  }
};

document.getElementById('nas-preset')?.addEventListener('change', (e) => {
  const preset = NAS_PRESETS[e.target.value];
  if (!preset) return;
  const urlInp = document.getElementById('nas-url');
  const baseInp = document.getElementById('nas-base-path');
  if (urlInp) urlInp.placeholder = preset.hint;
  if (baseInp && !document.getElementById('nas-edit-id')?.value && preset.basePath !== undefined) {
    baseInp.value = preset.basePath;
  }
});

document.getElementById('nas-space-filter-node')?.addEventListener('change', () => {
  lastCloudHubFp = '';
  renderCloudHub();
});

function readNasFormPayload() {
  const editId = document.getElementById('nas-edit-id')?.value.trim() || '';
  return {
    id: editId || undefined,
    provider: document.getElementById('nas-preset')?.value || 'webdav',
    name: document.getElementById('nas-name')?.value.trim() || '',
    webdavUrl: document.getElementById('nas-url')?.value.trim() || '',
    webdavBasePath: document.getElementById('nas-base-path')?.value.trim() || '',
    username: document.getElementById('nas-username')?.value.trim() || '',
    password: document.getElementById('nas-password')?.value || '',
    defaultSpaceScope: document.getElementById('nas-default-scope')?.value || 'private',
    aiFolder: document.getElementById('nas-ai-folder')?.value.trim() || 'TunLink-AI-Space',
    backupFolder: document.getElementById('nas-backup-folder')?.value.trim() || 'TunLink-Backups',
    allowInsecureTls: Boolean(document.getElementById('nas-insecure-tls')?.checked),
    autoProvisionSpaces: Boolean(document.getElementById('nas-auto-provision')?.checked),
    syncToSwarm: Boolean(document.getElementById('nas-sync-swarm')?.checked),
    useForBackup: Boolean(document.getElementById('nas-use-backup')?.checked)
  };
}

function resetNasForm() {
  const form = document.getElementById('nas-drive-form');
  if (form) form.reset();
  const editId = document.getElementById('nas-edit-id');
  if (editId) editId.value = '';
  document.getElementById('btn-nas-cancel-edit')?.classList.add('hidden');
  document.getElementById('nas-test-result')?.classList.add('hidden');
}

document.getElementById('btn-nas-cancel-edit')?.addEventListener('click', resetNasForm);

window.editNasDrive = function (driveId) {
  const d = (meshData?.cloudHub?.drives || []).find((x) => x.id === driveId && x.kind === 'nas-webdav');
  if (!d) return;
  const det = document.getElementById('nas-add-details');
  if (det) det.open = true;
  document.getElementById('nas-edit-id').value = d.id;
  document.getElementById('nas-preset').value = NAS_PRESETS[d.provider] ? d.provider : 'webdav';
  document.getElementById('nas-name').value = d.name || '';
  document.getElementById('nas-url').value = d.webdavUrl || '';
  document.getElementById('nas-base-path').value = d.webdavBasePath || '';
  document.getElementById('nas-username').value = d.username || '';
  document.getElementById('nas-password').value = '';
  document.getElementById('nas-default-scope').value = d.defaultSpaceScope || 'private';
  document.getElementById('nas-ai-folder').value = d.aiFolder || 'TunLink-AI-Space';
  document.getElementById('nas-backup-folder').value = d.backupFolder || 'TunLink-Backups';
  document.getElementById('nas-insecure-tls').checked = Boolean(d.allowInsecureTls);
  document.getElementById('nas-auto-provision').checked = d.autoProvisionSpaces !== false;
  document.getElementById('nas-sync-swarm').checked = d.syncToSwarm !== false;
  document.getElementById('nas-use-backup').checked = d.useForBackup !== false;
  document.getElementById('btn-nas-cancel-edit')?.classList.remove('hidden');
  showToast(`✏️ Đang chỉnh sửa NAS "${d.name}" (để trống mật khẩu nếu giữ nguyên).`);
};

document.getElementById('btn-nas-test-form')?.addEventListener('click', async () => {
  const box = document.getElementById('nas-test-result');
  if (box) {
    box.className = 'nas-test-banner mt-8';
    box.textContent = '⏳ Đang kiểm tra kết nối WebDAV NAS...';
  }
  const res = await fetch('/api/cloud/nas/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(readNasFormPayload())
  });
  const data = await res.json();
  if (res.ok && data.ok) {
    if (box) {
      box.className = 'nas-test-banner is-ok mt-8';
      box.textContent = `✅ Kết nối WebDAV thành công! HTTP ${data.status} • ${data.latencyMs}ms${data.serverHeader ? ` • Server: ${data.serverHeader}` : ''}`;
    }
  } else if (box) {
    box.className = 'nas-test-banner is-err mt-8';
    box.textContent = `❌ ${data.error || 'Kết nối NAS thất bại'}`;
  }
});

window.testSavedNasDrive = async function (driveId) {
  showToast('⏳ Đang kiểm tra kết nối WebDAV NAS...');
  const res = await fetch('/api/cloud/nas/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ driveId })
  });
  const data = await res.json();
  if (data.cloudHub && meshData) {
    meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
  }
  showToast(res.ok ? `✅ NAS sẵn sàng (${data.latencyMs}ms)!` : `❌ ${data.error}`);
};

document.getElementById('nas-drive-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = readNasFormPayload();
  const res = await fetch('/api/cloud/nas/drives', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    resetNasForm();
    const det = document.getElementById('nas-add-details');
    if (det) det.open = false;
    showToast(`✅ Đã lưu kho NAS "${data.drive?.name || payload.name}"!`);
  } else {
    showToast(`❌ ${data.error}`);
  }
});

document.getElementById('btn-nas-autoprovision')?.addEventListener('click', async () => {
  const driveId = document.getElementById('nas-space-drive')?.value || '';
  const scope = document.getElementById('nas-space-scope')?.value || '';
  showToast('⏳ Đang tạo thư mục & phân vùng NAS riêng cho các Local AI...');
  const res = await fetch('/api/cloud/nas/spaces/auto-provision', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ driveId, scope, createFoldersOnNas: true })
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    showToast(`✨ Đã cấp/đồng bộ ${data.count || 0} kho NAS riêng biệt cho các Local AI!`);
  } else {
    showToast(`❌ ${data.error}`);
  }
});

document.getElementById('btn-nas-sync-swarm')?.addEventListener('click', async () => {
  showToast('🔁 Đang đồng bộ cấu hình NAS (mã hóa theo peer) sang các máy Swarm...');
  const res = await fetch('/api/cloud/nas/sync-swarm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  const data = await res.json();
  if (res.ok) {
    const okCount = (data.syncedNodes || []).length;
    const failCount = (data.failedNodes || []).length;
    showToast(
      okCount > 0
        ? `✅ Đã đồng bộ NAS sang ${okCount} máy Swarm (${data.syncedNodes.join(', ')})${failCount ? ` • ${failCount} máy lỗi` : ''}!`
        : 'ℹ️ Chưa có máy Swarm khác đang online để đồng bộ.'
    );
  } else {
    showToast(`❌ ${data.error}`);
  }
});

document.getElementById('nas-add-space-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const driveId = document.getElementById('nas-space-drive')?.value || '';
  const nodeSel = document.getElementById('nas-space-node');
  const nodeId = nodeSel?.value || '';
  const nodeName = nodeSel?.options[nodeSel.selectedIndex]?.textContent?.replace(/^[🏠💻]\s*/, '') || nodeId;
  const rawAgent = document.getElementById('nas-space-agent')?.value.trim() || '';
  if (!driveId) return showToast('⚠️ Hãy kết nối ít nhất 1 ổ NAS WebDAV trước.');
  if (!rawAgent) return showToast('⚠️ Nhập tên Model hoặc Agent.');

  const isEco = rawAgent.startsWith('ecosystem:');
  const payload = {
    driveId,
    nodeId,
    nodeName,
    engine: isEco ? rawAgent : 'local-ai',
    model: isEco ? '' : rawAgent,
    agentLabel: rawAgent,
    scope: document.getElementById('nas-space-scope')?.value || 'private',
    quotaMb: Number(document.getElementById('nas-space-quota')?.value || 0),
    createFoldersOnNas: true
  };
  const res = await fetch('/api/cloud/nas/spaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    document.getElementById('nas-space-agent').value = '';
    showToast(`🔒 Đã cấp kho NAS riêng biệt cho "${rawAgent}"!`);
  } else {
    showToast(`❌ ${data.error}`);
  }
});

window.cycleNasSpaceScope = async function (spaceId, currentScope) {
  const order = ['private', 'private+shared-ro', 'private+shared-rw'];
  const nextScope = order[(order.indexOf(currentScope) + 1) % order.length];
  const res = await fetch('/api/cloud/nas/spaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: spaceId, scope: nextScope })
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    showToast(`🔀 Đã chuyển quyền kho sang: ${nextScope}`);
  } else {
    showToast(`❌ ${data.error}`);
  }
};

window.revealNasSpaceToken = async function (spaceId) {
  const res = await fetch(`/api/cloud/nas/spaces/${encodeURIComponent(spaceId)}/reveal-token`, { method: 'POST' });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  const ok = await window.tunlinkCopyText(data.token);
  if (ok) {
    showToast(`📋 Đã copy NAS Token vào clipboard! (API: ${data.apiBaseUrl})`);
  } else {
    prompt(`Token NAS riêng cho phân vùng (${data.rootRelPath}):`, data.token);
  }
};

window.rotateNasSpaceToken = async function (spaceId) {
  if (!confirm('Đổi Token mới cho kho AI này? Token cũ sẽ bị vô hiệu hóa ngay lập tức.')) return;
  const res = await fetch(`/api/cloud/nas/spaces/${encodeURIComponent(spaceId)}/rotate-token`, { method: 'POST' });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    await window.tunlinkCopyText(data.token);
    showToast('🔑 Đã xoay vòng Token mới & copy vào clipboard!');
  } else {
    showToast(`❌ ${data.error}`);
  }
};

window.deleteNasSpace = async function (spaceId) {
  const delFiles = confirm('Xóa phân vùng NAS này khỏi TunLink?\nBấm OK để xóa đăng ký (file trên NAS giữ nguyên).');
  if (!delFiles) return;
  const res = await fetch(`/api/cloud/nas/spaces/${encodeURIComponent(spaceId)}`, { method: 'DELETE' });
  const data = await res.json();
  if (res.ok) {
    if (nasActiveSpaceId === spaceId) exitNasSpaceBrowse();
    if (meshData) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    showToast('🗑️ Đã xóa phân vùng NAS.');
  } else {
    showToast(`❌ ${data.error}`);
  }
};

// =========================================================
// Internet Large-File Chunked Uploader to NAS Drop Folder
// =========================================================
const NAS_UPLOAD_CHUNK_SIZE = 8 * 1024 * 1024; // 8 MB chunks (safe under Cloudflare 100 MB limit)
let nasQueuedFiles = [];
let nasUploadAbortCtrl = null;
let lastNasDropsFetchAt = 0;

function updateNasSelectedFilesLabel() {
  const lbl = document.getElementById('nas-selected-files-label');
  if (!lbl) return;
  if (nasQueuedFiles.length === 0) {
    lbl.textContent = 'Chưa chọn file nào. Hỗ trợ gửi nhiều file hoặc toàn bộ thư mục cùng lúc.';
    return;
  }
  const totalBytes = nasQueuedFiles.reduce((acc, item) => acc + (item.file?.size || 0), 0);
  lbl.textContent = `Đã chọn ${nasQueuedFiles.length} file (${formatBytes(totalBytes)}) — sẵn sàng đẩy lên NAS.`;
}

function setNasQueuedFiles(fileList, defaultFolder = '') {
  const items = [];
  let inferredFolder = defaultFolder;
  for (const f of Array.from(fileList || [])) {
    if (!f) continue;
    let relPath = f.webkitRelativePath || f.relativePath || f.name;
    if (f.webkitRelativePath && f.webkitRelativePath.includes('/')) {
      const parts = f.webkitRelativePath.split('/');
      if (!inferredFolder) inferredFolder = parts[0];
      relPath = parts.slice(1).join('/') || f.name;
    }
    items.push({ file: f, relPath });
  }
  nasQueuedFiles = items;
  const folderInp = document.getElementById('nas-upload-folder');
  if (folderInp && !folderInp.value.trim() && inferredFolder) {
    folderInp.value = inferredFolder.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  }
  updateNasSelectedFilesLabel();
}

async function readDroppedEntries(dataTransfer) {
  const dtItems = dataTransfer?.items ? Array.from(dataTransfer.items) : [];
  const entries = dtItems.map((it) => (typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null)).filter(Boolean);
  if (entries.length === 0) {
    setNasQueuedFiles(dataTransfer?.files || []);
    return;
  }
  const out = [];
  let rootFolder = '';
  const walkEntry = async (entry, relPrefix = '') => {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      out.push({ file, relPath: relPrefix ? `${relPrefix}/${file.name}` : file.name });
    } else if (entry.isDirectory) {
      if (!rootFolder) rootFolder = entry.name;
      const reader = entry.createReader();
      const readAll = async () => {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch || batch.length === 0) return;
        for (const child of batch) {
          const nextPrefix = relPrefix ? `${relPrefix}/${entry.name}` : (entry.name === rootFolder ? '' : entry.name);
          await walkEntry(child, nextPrefix);
        }
        await readAll();
      };
      await readAll();
    }
  };
  for (const ent of entries) {
    await walkEntry(ent, '');
  }
  nasQueuedFiles = out;
  const folderInp = document.getElementById('nas-upload-folder');
  if (folderInp && !folderInp.value.trim() && rootFolder) {
    folderInp.value = rootFolder.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  }
  updateNasSelectedFilesLabel();
}

async function refreshNasDropsList(force = false) {
  if (!force && Date.now() - lastNasDropsFetchAt < 8000) return;
  lastNasDropsFetchAt = Date.now();
  const driveId = document.getElementById('nas-upload-drive')?.value || '';
  const res = await fetch(`/api/cloud/nas/drops?driveId=${encodeURIComponent(driveId)}${force ? '&refresh=1' : ''}`).catch(() => null);
  if (!res || !res.ok) return;
  const data = await res.json();

  const inetEl = document.getElementById('nas-internet-info');
  if (inetEl) {
    if (data.internetUrl) {
      inetEl.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;width:100%;">
          <div class="small-text">
            <strong>🌐 Cổng gửi file qua Internet đang bật:</strong>
            <a href="${escapeHtml(data.internetUrl)}" target="_blank" rel="noopener"><code>${escapeHtml(data.internetUrl)}</code></a>
            <span class="muted">(LAN: <code>${escapeHtml(data.lanUrl || '')}</code>)</span>
          </div>
          <button type="button" class="btn btn-xs btn-secondary" onclick="copyTextValue('${escapeJsAttr(data.internetUrl)}', 'Đã copy link Internet upload về NAS!')">📋 Copy link Internet</button>
        </div>`;
    } else {
      inetEl.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;width:100%;">
          <div class="small-text">
            <strong>🏠 Hiện đang dùng mạng LAN</strong> (<code>${escapeHtml(data.lanUrl || '')}</code>) — muốn gửi file lớn từ ngoài Internet về NAS, bật <strong>Cloudflare Tunnel</strong> trong Cài đặt.
          </div>
          <button type="button" class="btn btn-xs btn-accent" onclick="switchWorkspaceTab('tab-security')">⚙️ Bật Cloudflare Tunnel</button>
        </div>`;
    }
  }

  const listEl = document.getElementById('nas-drops-list');
  if (!listEl) return;
  const folders = data.folders || [];
  if (!data.hasNas) {
    listEl.innerHTML = '<p class="muted small-text">Hãy kết nối ít nhất 1 ổ NAS WebDAV ở trên trước.</p>';
    return;
  }
  if (folders.length === 0) {
    listEl.innerHTML = '<p class="muted small-text">Chưa có Drop Folder nào trên NAS. Chọn file/thư mục ở trên để đẩy lên ngay!</p>';
    return;
  }

  listEl.innerHTML = folders.map((f) => `
    <div class="file-item">
      <div style="min-width:0;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <strong>📦 ${escapeHtml(f.name)}</strong>
          <span class="pill pill-blue">${escapeHtml(f.driveName || 'NAS')}</span>
          ${f.fileCount ? `<span class="pill pill-ok">${f.fileCount} file • ${formatBytes(f.totalBytes || 0)}</span>` : ''}
        </div>
        <div class="proj-path">Đường dẫn NAS: <code>${escapeHtml(f.nasPath)}</code>${f.lastUploadAt ? ` • ${new Date(f.lastUploadAt).toLocaleString('vi-VN')}` : ''} • Chat: <code>Làm việc với folder ${escapeHtml(f.name)}</code></div>
      </div>
      <div class="btn-group">
        <a class="btn btn-xs btn-primary" href="/chat?nasFolder=${encodeURIComponent(f.name)}">💬 Mở Chat giao AI</a>
        <button type="button" class="btn btn-xs btn-secondary" onclick="copyTextValue('${escapeJsAttr(f.name)}', 'Đã copy tên folder NAS!')">📋 Copy tên</button>
        <button type="button" class="btn btn-xs btn-accent" onclick="selectAndBrowseCloudDrive('${escapeJsAttr(f.driveId || '')}', '${escapeJsAttr(f.nasPath || '')}')">📂 Duyệt</button>
        <button type="button" class="btn btn-danger-xs" onclick="deleteNasDropFolderUi('${escapeJsAttr(f.name)}', '${escapeJsAttr(f.driveId || '')}')">Xoá</button>
      </div>
    </div>`).join('');
}

window.copyTextValue = async function (txt, msg = 'Đã copy!') {
  const ok = await window.tunlinkCopyText(String(txt || ''));
  if (ok) {
    showToast(`📋 ${msg}`);
  } else {
    prompt('Copy nội dung:', String(txt || ''));
  }
};

window.deleteNasDropFolderUi = async function (folderName, driveId = '') {
  if (!confirm(`Xóa Drop Folder "${folderName}" và toàn bộ file bên trong trên NAS?`)) return;
  const res = await fetch(`/api/cloud/nas/drops/${encodeURIComponent(folderName)}?driveId=${encodeURIComponent(driveId)}`, { method: 'DELETE' });
  const data = await res.json();
  if (res.ok) {
    showToast(`🗑️ Đã xóa folder NAS "${folderName}".`);
    refreshNasDropsList(true);
  } else {
    showToast(`❌ ${data.error}`);
  }
};

async function uploadFilesToNasChunked() {
  if (nasQueuedFiles.length === 0) {
    return showToast('⚠️ Hãy chọn file hoặc thư mục cần gửi lên NAS trước.');
  }
  const driveId = document.getElementById('nas-upload-drive')?.value || '';
  if (!driveId) return showToast('⚠️ Hãy kết nối ít nhất 1 ổ NAS WebDAV trước.');

  const folderInp = document.getElementById('nas-upload-folder');
  const folderName = (folderInp?.value.trim() || `drop-${Date.now()}`).replace(/\s+/g, '-');
  if (folderInp) folderInp.value = folderName;

  const progWrap = document.getElementById('nas-upload-progress-wrap');
  const statusEl = document.getElementById('nas-upload-status-text');
  const speedEl = document.getElementById('nas-upload-speed-text');
  const barEl = document.getElementById('nas-upload-progress-bar');
  const startBtn = document.getElementById('btn-nas-start-upload');
  const cancelBtn = document.getElementById('btn-nas-cancel-upload');

  nasUploadAbortCtrl = new AbortController();
  const signal = nasUploadAbortCtrl.signal;
  if (progWrap) progWrap.classList.remove('hidden');
  if (startBtn) startBtn.disabled = true;
  if (cancelBtn) cancelBtn.classList.remove('hidden');

  const grandTotal = nasQueuedFiles.reduce((acc, x) => acc + (x.file?.size || 0), 0);
  let grandUploaded = 0;
  const startedAt = Date.now();
  let activeUploadId = '';

  try {
    for (let fi = 0; fi < nasQueuedFiles.length; fi++) {
      const { file, relPath } = nasQueuedFiles[fi];
      const totalChunks = file.size === 0 ? 1 : Math.ceil(file.size / NAS_UPLOAD_CHUNK_SIZE);

      if (statusEl) statusEl.textContent = `[${fi + 1}/${nasQueuedFiles.length}] Khởi tạo: ${relPath}...`;
      const initRes = await fetch('/api/cloud/nas/upload/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          driveId,
          folderName,
          relFilePath: relPath,
          fileName: file.name,
          totalSize: file.size,
          totalChunks,
          chunkSize: NAS_UPLOAD_CHUNK_SIZE,
          mimeType: file.type || 'application/octet-stream'
        }),
        signal
      });
      const initData = await initRes.json();
      if (!initRes.ok) throw new Error(initData.error || 'Khởi tạo upload NAS thất bại.');
      activeUploadId = initData.uploadId;

      for (let ci = 0; ci < totalChunks; ci++) {
        const start = ci * NAS_UPLOAD_CHUNK_SIZE;
        const end = Math.min(file.size, start + NAS_UPLOAD_CHUNK_SIZE);
        const blob = file.slice(start, end);

        let chunkOk = false;
        let lastErr = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          if (signal.aborted) throw new Error('Đã hủy tải lên NAS.');
          try {
            const pct = grandTotal > 0 ? Math.min(99, Math.round((grandUploaded / grandTotal) * 100)) : 50;
            if (barEl) barEl.style.width = `${pct}%`;
            if (statusEl) {
              statusEl.textContent = `[${fi + 1}/${nasQueuedFiles.length}] ${relPath} • mảnh ${ci + 1}/${totalChunks}${attempt > 1 ? ` (thử lại ${attempt}/3)` : ''}...`;
            }
            const chunkRes = await fetch(
              `/api/cloud/nas/upload/chunk?uploadId=${encodeURIComponent(activeUploadId)}&index=${ci}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: blob,
                signal
              }
            );
            const chunkData = await chunkRes.json().catch(() => ({}));
            if (!chunkRes.ok) throw new Error(chunkData.error || `HTTP ${chunkRes.status}`);
            chunkOk = true;
            break;
          } catch (err) {
            lastErr = err;
            if (signal.aborted) throw err;
            await new Promise((r) => setTimeout(r, attempt * 1000));
          }
        }
        if (!chunkOk) throw lastErr || new Error('Lỗi gửi mảnh dữ liệu.');

        grandUploaded += (end - start);
        const elapsedSec = Math.max(0.2, (Date.now() - startedAt) / 1000);
        const speedMb = (grandUploaded / (1024 * 1024)) / elapsedSec;
        const pct = grandTotal > 0 ? Math.min(99, Math.round((grandUploaded / grandTotal) * 100)) : 99;
        if (barEl) barEl.style.width = `${pct}%`;
        if (speedEl) speedEl.textContent = `${formatBytes(grandUploaded)} / ${formatBytes(grandTotal)} • ${speedMb.toFixed(1)} MB/s`;
      }

      if (statusEl) statusEl.textContent = `[${fi + 1}/${nasQueuedFiles.length}] Đang đẩy "${relPath}" sang NAS WebDAV...`;
      const compRes = await fetch('/api/cloud/nas/upload/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uploadId: activeUploadId }),
        signal
      });
      const compData = await compRes.json();
      if (!compRes.ok) throw new Error(compData.error || 'Đẩy file lên NAS thất bại.');
      activeUploadId = '';
      if (compData.cloudHub && meshData) meshData.cloudHub = compData.cloudHub;
    }

    if (barEl) barEl.style.width = '100%';
    if (statusEl) statusEl.textContent = `✅ Hoàn tất! Đã đẩy ${nasQueuedFiles.length} file vào folder "${folderName}" trên NAS.`;
    nasQueuedFiles = [];
    updateNasSelectedFilesLabel();
    lastCloudHubFp = '';
    renderCloudHub();
    refreshNasDropsList(true);
    showToast(`✅ Đã tải xong lên NAS folder "${folderName}"! Giờ chỉ cần nhắn tên folder này cho AI.`);
  } catch (err) {
    if (activeUploadId) {
      fetch('/api/cloud/nas/upload/abort', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uploadId: activeUploadId })
      }).catch(() => {});
    }
    if (statusEl) statusEl.textContent = `❌ ${err.message}`;
    showToast(`❌ ${err.message}`);
  } finally {
    nasUploadAbortCtrl = null;
    if (startBtn) startBtn.disabled = false;
    if (cancelBtn) cancelBtn.classList.add('hidden');
  }
}

document.getElementById('btn-nas-refresh-drops')?.addEventListener('click', () => refreshNasDropsList(true));
document.getElementById('btn-nas-pick-files')?.addEventListener('click', () => document.getElementById('nas-file-input')?.click());
document.getElementById('btn-nas-pick-folder')?.addEventListener('click', () => document.getElementById('nas-folder-input')?.click());
document.getElementById('nas-file-input')?.addEventListener('change', (e) => setNasQueuedFiles(e.target.files));
document.getElementById('nas-folder-input')?.addEventListener('change', (e) => setNasQueuedFiles(e.target.files));
document.getElementById('btn-nas-start-upload')?.addEventListener('click', uploadFilesToNasChunked);
document.getElementById('btn-nas-cancel-upload')?.addEventListener('click', () => nasUploadAbortCtrl?.abort());

const nasDropzoneEl = document.getElementById('nas-dropzone');
if (nasDropzoneEl) {
  nasDropzoneEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    nasDropzoneEl.classList.add('is-dragover');
  });
  nasDropzoneEl.addEventListener('dragleave', () => nasDropzoneEl.classList.remove('is-dragover'));
  nasDropzoneEl.addEventListener('drop', (e) => {
    e.preventDefault();
    nasDropzoneEl.classList.remove('is-dragover');
    readDroppedEntries(e.dataTransfer);
  });
}

// Device Backup & Restore
document.getElementById('cloud-backup-now-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = document.getElementById('btn-cloud-backup-now');
  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/cloud/backup/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        note: document.getElementById('cloud-bak-note')?.value.trim() || '',
        passphrase: document.getElementById('cloud-bak-pass')?.value || ''
      })
    });
    const data = await res.json();
    if (res.ok) {
      if (meshData) meshData.cloudHub = data.cloudHub;
      lastCloudHubFp = '';
      renderCloudHub();
      document.getElementById('cloud-bak-note').value = '';
      const okClouds = (data.backup?.cloudCopies || []).filter((c) => c.ok).length;
      showToast(`🛡️ Đã sao lưu thiết bị & đẩy lên ${okClouds} ổ Cloud thành công!`);
    } else {
      showToast(`❌ ${data.error}`);
    }
  } finally {
    if (btn) btn.disabled = false;
  }
});

document.getElementById('cloud-backup-policy-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    enabled: Boolean(document.getElementById('cloud-pol-enabled')?.checked),
    intervalHours: Number(document.getElementById('cloud-pol-hours')?.value || 24),
    maxKeep: Number(document.getElementById('cloud-pol-keep')?.value || 10),
    includeConfig: Boolean(document.getElementById('cloud-pol-cfg')?.checked),
    includeAiVault: Boolean(document.getElementById('cloud-pol-ai')?.checked),
    includeCloudVault: Boolean(document.getElementById('cloud-pol-cloud')?.checked),
    includeWatchdog: Boolean(document.getElementById('cloud-pol-wd')?.checked),
    includeNotes: Boolean(document.getElementById('cloud-pol-notes')?.checked)
  };
  const pass = document.getElementById('cloud-pol-pass')?.value || '';
  if (pass.trim()) payload.passphrase = pass.trim();

  const res = await fetch('/api/cloud/backup/policy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    document.getElementById('cloud-pol-pass').value = '';
    showToast('✅ Đã lưu chính sách tự động sao lưu thiết bị!');
  } else {
    showToast(`❌ ${data.error}`);
  }
});

window.restoreCloudBackup = async function (backupId, encryption) {
  let passphrase = '';
  if (encryption === 'passphrase-scrypt-aes256gcm') {
    passphrase = prompt('Nhập Mật khẩu khôi phục (Passphrase) của bản backup này (để trống nếu trùng passphrase đã lưu):', '') || '';
  }
  const previewRes = await fetch('/api/cloud/backup/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ backupId, passphrase, dryRun: true })
  });
  const preview = await previewRes.json();
  if (!previewRes.ok) return showToast(`❌ ${preview.error}`);

  const ok = confirm(
    `♻️ XÁC NHẬN KHÔI PHỤC / SỬA THIẾT BỊ\n\n` +
    `• Máy gốc: ${preview.device?.nodeName || 'Unknown'} (${preview.device?.platform || ''})\n` +
    `• Thời điểm backup: ${new Date(preview.createdAt).toLocaleString('vi-VN')}\n` +
    `• Gồm ${preview.availableFiles.length} file: ${preview.availableFiles.join(', ')}\n\n` +
    `TunLink sẽ tự tạo 1 bản sao dự phòng an toàn trước khi khôi phục. Tiếp tục?`
  );
  if (!ok) return;

  const res = await fetch('/api/cloud/backup/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ backupId, passphrase, dryRun: false })
  });
  const data = await res.json();
  if (res.ok) {
    showToast(`✅ ${data.message}`);
    fetchMesh();
  } else {
    showToast(`❌ ${data.error}`);
  }
};

// Channels CRUD & Inspectors
document.getElementById('cloud-channel-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const kind = document.getElementById('cloud-ch-kind').value;
  const secretVal = document.getElementById('cloud-ch-secret').value.trim();
  const extraVal = document.getElementById('cloud-ch-extra')?.value.trim() || '';
  const body = {
    kind,
    name: document.getElementById('cloud-ch-name').value.trim(),
    allowAiUse: Boolean(document.getElementById('cloud-ch-ai').checked),
    notifyBackup: Boolean(document.getElementById('cloud-ch-notify-bak').checked),
    notifyWatchdog: Boolean(document.getElementById('cloud-ch-notify-wd').checked)
  };
  if (kind === 'discord' || kind === 'webhook') body.webhookUrl = secretVal;
  else body.secret = secretVal;
  if (kind === 'github') body.defaultRepo = extraVal;
  if (kind === 'telegram') body.chatId = extraVal;

  const res = await fetch('/api/cloud/channels', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    e.target.reset();
    updateCloudChannelFormLabels();
    showToast(`✅ Đã lưu kênh ${kind.toUpperCase()} mã hóa AES-256!`);
  } else {
    showToast(`❌ ${data.error}`);
  }
});

window.testCloudChannel = async function (id) {
  showToast('🧪 Đang kiểm tra kết nối kênh...');
  const res = await fetch(`/api/cloud/channels/${encodeURIComponent(id)}/test`, { method: 'POST' });
  const data = await res.json();
  if (meshData && data.cloudHub) {
    meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
  }
  if (res.ok) {
    showToast(`✅ Kênh hoạt động tốt! ${data.result?.login ? `(GitHub: ${data.result.login})` : ''}`);
  } else {
    showToast(`❌ ${data.error}`);
  }
};

window.deleteCloudChannel = async function (id) {
  if (!confirm('Xóa kênh liên kết này?')) return;
  const res = await fetch(`/api/cloud/channels/${encodeURIComponent(id)}`, { method: 'DELETE' });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.cloudHub = data.cloudHub;
    lastCloudHubFp = '';
    renderCloudHub();
    showToast('🗑️ Đã xóa kênh.');
  }
};

window.inspectGitHubRepos = async function (channelId) {
  const box = document.getElementById('cloud-channel-inspector');
  if (!box) return;
  box.classList.remove('hidden');
  box.innerHTML = '<p class="muted small-text">⏳ Đang tải danh sách GitHub Repositories...</p>';
  const res = await fetch(`/api/cloud/github/repos?channelId=${encodeURIComponent(channelId)}`);
  const data = await res.json();
  if (!res.ok) {
    box.innerHTML = `<p class="small-text" style="color:var(--danger-ink);">❌ ${escapeHtml(data.error)}</p>`;
    return;
  }
  box.innerHTML = `<div class="small-text" style="margin-bottom:6px;"><strong>🐙 GitHub Repositories (${(data.repos || []).length}):</strong></div>` +
    (data.repos || []).slice(0, 12).map((r) => `
      <div class="file-item">
        <div>
          <strong>${r.private ? '🔒' : '🌐'} ${escapeHtml(r.fullName)}</strong>
          <div class="proj-path">${escapeHtml(r.description || 'Không có mô tả')} • Branch: <code>${escapeHtml(r.defaultBranch)}</code></div>
        </div>
        <a class="btn btn-xs btn-ghost" href="${escapeHtml(r.url)}" target="_blank" rel="noopener">Mở GitHub</a>
      </div>`).join('');
};

window.inspectGmailInbox = async function (channelId) {
  const box = document.getElementById('cloud-channel-inspector');
  if (!box) return;
  box.classList.remove('hidden');
  box.innerHTML = '<p class="muted small-text">⏳ Đang tải 10 email Gmail gần nhất...</p>';
  const res = await fetch(`/api/cloud/gmail/messages?channelId=${encodeURIComponent(channelId)}&max=10`);
  const data = await res.json();
  if (!res.ok) {
    box.innerHTML = `<p class="small-text" style="color:var(--danger-ink);">❌ ${escapeHtml(data.error)}</p>`;
    return;
  }
  box.innerHTML = `<div class="small-text" style="margin-bottom:6px;"><strong>📧 Gmail (${escapeHtml(data.email || '')}) — 10 thư gần nhất:</strong></div>` +
    (data.messages || []).map((m) => `
      <div class="file-item">
        <div>
          <strong>${escapeHtml(m.subject)}</strong>
          <div class="proj-path">${escapeHtml(m.from)} • ${escapeHtml(m.snippet || '').slice(0, 140)}</div>
        </div>
      </div>`).join('');
};

// =========================================================
// ECOSYSTEM HUB (NOD, Unsloth, OpenClaw, Hermes) & 2-WAY TELEGRAM/DISCORD CHAT BRIDGE
// =========================================================
let lastEcoFp = '';
let lastChatBridgeFp = '';

function updateCustomAgentFormLabel() {
  const mode = document.getElementById('eco-ca-mode')?.value || 'openai-http';
  const lbl = document.getElementById('eco-ca-target-label');
  const inp = document.getElementById('eco-ca-target');
  if (!lbl || !inp) return;
  if (mode === 'cli') {
    lbl.textContent = 'Lệnh CLI (dùng {{prompt}} thay cho nội dung lệnh)';
    inp.placeholder = 'VD: openclaw agent --message "{{prompt}}" hoặc aider --message "{{prompt}}"';
  } else if (mode === 'webhook') {
    lbl.textContent = 'Webhook URL (nhận HTTP POST JSON { prompt })';
    inp.placeholder = 'VD: http://127.0.0.1:5678/webhook/ai-agent';
  } else {
    lbl.textContent = 'OpenAI-Compatible Base URL';
    inp.placeholder = 'VD: http://127.0.0.1:1234/v1 (LM Studio / vLLM / Dify)';
  }
}

document.getElementById('eco-ca-mode')?.addEventListener('change', updateCustomAgentFormLabel);
updateCustomAgentFormLabel();

function renderEcosystemAndChatBridge() {
  renderEcosystemPanel();
  renderChatBridgePanel();
}

function renderEcosystemPanel() {
  const eco = meshData?.ecosystem;
  if (!eco) return;
  const fp = JSON.stringify({ b: eco.builtins, c: eco.customAgents });
  if (fp === lastEcoFp) return;
  lastEcoFp = fp;

  const builtins = eco.builtins || [];
  const custom = eco.customAgents || [];
  const activeCount = builtins.filter((b) => b.running || b.installed).length + custom.filter((a) => a.enabled).length;

  const pill = document.getElementById('eco-status-pill');
  if (pill) {
    pill.textContent = `${activeCount} phần mềm / Agent sẵn sàng`;
    pill.className = `pill ${activeCount > 0 ? 'pill-ok' : 'pill-idle'}`;
  }

  // Built-in apps list (NOD, Unsloth, OpenClaw, Hermes)
  const bEl = document.getElementById('eco-builtins-list');
  if (bEl) {
    bEl.innerHTML = builtins.map((b) => {
      const stPill = b.running
        ? '<span class="pill pill-ok">🟢 Đang chạy</span>'
        : (b.installed ? '<span class="pill pill-blue">✅ Đã cài</span>' : '<span class="pill pill-off">⚪ Chưa cài</span>');
      const extraMeta = [
        b.binPath ? `App: <code>${escapeHtml(b.binPath)}</code>` : '',
        b.studioHome ? `Studio: <code>${escapeHtml(b.studioHome)}</code> (${b.exportCount || 0} exports • ${b.runCount || 0} runs)` : '',
        b.endpointUrl ? `API: <code>${escapeHtml(b.endpointUrl)}</code>` : '',
        b.model ? `Model: <code>${escapeHtml(b.model)}</code>` : ''
      ].filter(Boolean).join(' • ');
      return `
        <div class="file-item">
          <div style="min-width:0;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong>${b.icon || '🔌'} ${escapeHtml(b.name)}</strong>
              ${stPill}
              ${b.gatewayOnline ? '<span class="pill pill-ok">🌐 Gateway Online</span>' : ''}
              ${b.hasApiKey ? '<span class="pill pill-idle">🔐 Có Token</span>' : ''}
            </div>
            <div class="proj-path">${escapeHtml(b.description || '')}</div>
            ${extraMeta ? `<div class="proj-path">${extraMeta}</div>` : ''}
          </div>
          <div class="btn-group" style="flex-wrap:wrap;">
            ${b.canLaunch ? `<button type="button" class="btn btn-xs btn-primary" onclick="launchEcoApp('${escapeHtml(b.id)}')">▶ Mở</button>` : ''}
            ${!b.installed && b.id !== 'nod' ? `<button type="button" class="btn btn-xs btn-secondary" onclick="installEcoApp('${escapeHtml(b.id)}')">⬇️ Cài</button>` : ''}
            <button type="button" class="btn btn-xs btn-ghost" onclick="configureEcoBuiltin('${escapeJsAttr(b.id)}', '${escapeJsAttr(b.endpointUrl || '')}', '${escapeJsAttr(b.model || '')}')">⚙️ Cấu hình</button>
            ${b.id === 'hermes' ? `<button type="button" class="btn btn-xs btn-primary" onclick="window.TunLinkExtApi?.openForSwarm?.()">🔌 Cấp API cho Hermes</button>` : ''}
            <button type="button" class="btn btn-xs btn-accent" onclick="copyEcoBridgeSnippet('${escapeHtml(b.id)}')">📋 Bridge</button>
          </div>
        </div>`;
    }).join('');
  }

  // Custom agents list
  const cEl = document.getElementById('eco-custom-list');
  if (cEl) {
    if (custom.length === 0) {
      cEl.innerHTML = '';
    } else {
      cEl.innerHTML = custom.map((a) => `
        <div class="file-item">
          <div style="min-width:0;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong>${a.icon || '🤖'} ${escapeHtml(a.name)}</strong>
              <span class="pill pill-blue">${escapeHtml(a.mode)}</span>
              ${a.hasApiKey ? '<span class="pill pill-idle">🔐 API Key</span>' : ''}
            </div>
            <div class="proj-path"><code>${escapeHtml(a.mode === 'cli' ? a.cliCommand : a.endpointUrl)}</code>${a.model ? ` • Model: <code>${escapeHtml(a.model)}</code>` : ''} • ${a.stats?.calls || 0} lượt</div>
          </div>
          <div class="btn-group">
            <button type="button" class="btn btn-danger-xs" onclick="deleteEcoCustomAgent('${escapeHtml(a.id)}')">Xoá</button>
          </div>
        </div>`).join('');
    }
  }

  // Dispatch dropdown
  const sel = document.getElementById('eco-dispatch-target');
  if (sel) {
    const prev = sel.value;
    const opts = [
      ...builtins.map((b) => `<option value="${escapeHtml(b.id)}">${b.icon || '🔌'} ${escapeHtml(b.name)} (${b.running ? 'Online' : (b.installed ? 'Đã cài' : 'API')})</option>`),
      ...custom.map((a) => `<option value="${escapeHtml(a.id)}">${a.icon || '🤖'} ${escapeHtml(a.name)} [${escapeHtml(a.mode)}]</option>`)
    ];
    sel.innerHTML = opts.join('');
    if (prev && Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev;
  }
}

function renderChatBridgePanel() {
  const cb = meshData?.chatBridge;
  if (!cb) return;
  const fp = JSON.stringify(cb);
  if (fp === lastChatBridgeFp) return;
  lastChatBridgeFp = fp;

  const tg = cb.telegram || {};
  const dc = cb.discord || {};

  const overallPill = document.getElementById('cb-overall-pill');
  if (overallPill) {
    const active = [];
    if (tg.connected) active.push(`✈️ @${tg.botUsername || 'Telegram'}`);
    if (dc.connected) active.push(`💬 @${dc.botTag || 'Discord'}`);
    overallPill.textContent = active.length > 0 ? `🟢 ${active.join(' • ')}` : '⚪ Chưa bật Bot';
    overallPill.className = `pill ${active.length > 0 ? 'pill-ok' : 'pill-idle'}`;
  }

  const tgPill = document.getElementById('cb-tg-pill');
  if (tgPill) {
    if (tg.pairingActive) {
      tgPill.textContent = `🔓 Đang chờ /pair (${tg.pairingSecLeft}s)`;
      tgPill.className = 'pill pill-busy';
    } else if (tg.connected) {
      tgPill.textContent = `🟢 Đang nghe @${tg.botUsername || 'Bot'} (${tg.stats?.received || 0} tin)`;
      tgPill.className = 'pill pill-ok';
    } else {
      tgPill.textContent = tg.hasToken ? '⏸ Đã tắt / Đang nối' : '⚪ Chưa có Token';
      tgPill.className = 'pill pill-off';
    }
  }
  const dcPill = document.getElementById('cb-dc-pill');
  if (dcPill) {
    if (dc.pairingActive) {
      dcPill.textContent = `🔓 Đang chờ !pair (${dc.pairingSecLeft}s)`;
      dcPill.className = 'pill pill-busy';
    } else if (dc.connected) {
      dcPill.textContent = `🟢 Đang nghe @${dc.botTag || 'Bot'} (${dc.stats?.received || 0} tin)`;
      dcPill.className = 'pill pill-ok';
    } else {
      dcPill.textContent = dc.hasToken ? '⏸ Đã tắt / Đang nối' : '⚪ Chưa có Token';
      dcPill.className = 'pill pill-off';
    }
  }

  const setVal = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.value = v; };
  const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };

  setVal('cb-tg-chats', (tg.allowedChatIds || []).join(', '));
  setVal('cb-tg-mode', tg.defaultMode || 'swarm');
  setChk('cb-tg-enabled', tg.enabled);
  setChk('cb-tg-mirror', tg.mirrorWebChat);

  setVal('cb-dc-channels', (dc.allowedChannelIds || []).join(', '));
  setVal('cb-dc-users', (dc.allowedUserIds || []).join(', '));
  setVal('cb-dc-mode', dc.defaultMode || 'swarm');
  setChk('cb-dc-enabled', dc.enabled);
  setChk('cb-dc-mirror', dc.mirrorWebChat);

  const tgErr = document.getElementById('cb-tg-error');
  if (tgErr) {
    tgErr.textContent = tg.lastError ? `⚠️ ${tg.lastError}` : '';
    tgErr.classList.toggle('hidden', !tg.lastError);
  }
  const dcErr = document.getElementById('cb-dc-error');
  if (dcErr) {
    dcErr.textContent = dc.lastError ? `⚠️ ${dc.lastError}` : '';
    dcErr.classList.toggle('hidden', !dc.lastError);
  }

  const logEl = document.getElementById('cb-log-list');
  if (logEl) {
    const logs = cb.messageLog || [];
    if (logs.length === 0) {
      logEl.innerHTML = '<p class="muted small-text">Chưa có tin nhắn nào đi qua cầu nối Telegram / Discord.</p>';
    } else {
      logEl.innerHTML = logs.slice(0, 15).map((m) => `
        <div class="file-item">
          <div>
            <strong>${m.platform === 'telegram' ? '✈️' : '💬'} ${m.direction === 'in' ? '📥' : '📤'} ${escapeHtml(m.sender || '')}</strong>
            <div class="proj-path">${escapeHtml(m.text || '')}</div>
          </div>
          <span class="muted small-text">${new Date(m.at).toLocaleTimeString('vi-VN')}</span>
        </div>`).join('');
    }
  }
}

document.getElementById('btn-eco-refresh')?.addEventListener('click', async () => {
  const res = await fetch('/api/ecosystem/state?refresh=1');
  if (res.ok && meshData) {
    meshData.ecosystem = await res.json();
    lastEcoFp = '';
    renderEcosystemPanel();
    showToast('🔄 Đã quét lại NOD, Unsloth, OpenClaw & Hermes!');
  }
});

window.launchEcoApp = async function (id) {
  const res = await fetch('/api/ecosystem/launch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id })
  });
  const data = await res.json();
  if (meshData && data.ecosystem) { meshData.ecosystem = data.ecosystem; lastEcoFp = ''; renderEcosystemPanel(); }
  showToast(res.ok ? `▶ ${data.message}` : `❌ ${data.error}`);
};

window.installEcoApp = async function (id) {
  const res = await fetch('/api/ecosystem/install', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id })
  });
  const data = await res.json();
  showToast(data.ok ? `⬇️ ${data.message}` : `💡 ${data.error}`);
};

window.configureEcoBuiltin = async function (id, curUrl, curModel) {
  const endpointUrl = prompt(`Endpoint API URL cho ${id.toUpperCase()} (vd: http://127.0.0.1:18789 hoặc http://127.0.0.1:8888/v1):`, curUrl || '');
  if (endpointUrl === null) return;
  const model = prompt(`Model mặc định cho ${id.toUpperCase()} (để trống = tự nhận):`, curModel || '');
  if (model === null) return;
  const apiKey = prompt(`API Key / Gateway Token cho ${id.toUpperCase()} (để trống nếu không cần hoặc giữ cũ):`, '') || '';
  const res = await fetch('/api/ecosystem/builtin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, endpointUrl, model, apiKey })
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.ecosystem = data.ecosystem;
    lastEcoFp = '';
    renderEcosystemPanel();
    showToast(`✅ Đã lưu cấu hình kết nối ${id.toUpperCase()}!`);
  } else {
    showToast(`❌ ${data.error}`);
  }
};

window.copyEcoBridgeSnippet = async function (id) {
  const snips = meshData?.ecosystem?.bridgeSnippets || {};
  const text = id === 'openclaw'
    ? snips.openClawSkill
    : id === 'hermes'
    ? snips.hermesInstruction
    : `TunLink AI Bus API:\n- Roster: ${snips.aiBusRosterUrl}\n- Ask Swarm: POST ${snips.aiBusAskUrl} {"from":"${id}","instruction":"...","mode":"swarm"}\n- Cloud Hub: ${snips.cloudApiUrl}`;
  const ok = await window.tunlinkCopyText(text);
  if (ok) {
    showToast(`📋 Đã copy cấu hình cầu nối TunLink cho ${id.toUpperCase()}! Dán vào skill/prompt của ${id.toUpperCase()} để nó điều khiển cụm máy TunLink.`);
  } else {
    prompt('Copy đoạn cấu hình cầu nối TunLink:', text);
  }
};

document.getElementById('eco-custom-agent-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const mode = document.getElementById('eco-ca-mode').value;
  const target = document.getElementById('eco-ca-target').value.trim();
  const body = {
    name: document.getElementById('eco-ca-name').value.trim(),
    mode,
    model: document.getElementById('eco-ca-model').value.trim(),
    apiKey: document.getElementById('eco-ca-key').value.trim()
  };
  if (mode === 'cli') body.cliCommand = target;
  else body.endpointUrl = target;

  const res = await fetch('/api/ecosystem/agents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.ecosystem = data.ecosystem;
    lastEcoFp = '';
    renderEcosystemPanel();
    e.target.reset();
    updateCustomAgentFormLabel();
    showToast(`✅ Đã thêm Agent "${body.name}"!`);
  } else {
    showToast(`❌ ${data.error}`);
  }
});

window.deleteEcoCustomAgent = async function (id) {
  if (!confirm('Xóa Agent tùy chỉnh này?')) return;
  const res = await fetch(`/api/ecosystem/agents/${encodeURIComponent(id)}`, { method: 'DELETE' });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.ecosystem = data.ecosystem;
    lastEcoFp = '';
    renderEcosystemPanel();
    showToast('🗑️ Đã xóa Agent.');
  }
};

document.getElementById('eco-dispatch-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const agentId = document.getElementById('eco-dispatch-target')?.value;
  const promptText = document.getElementById('eco-dispatch-prompt')?.value.trim();
  if (!agentId || !promptText) return;
  const btn = document.getElementById('btn-eco-dispatch');
  const outBox = document.getElementById('eco-dispatch-result');
  if (btn) btn.disabled = true;
  if (outBox) {
    outBox.classList.remove('hidden');
    outBox.innerHTML = '<p class="muted small-text">⏳ Đang gửi lệnh tới Agent...</p>';
  }
  try {
    const res = await fetch('/api/ecosystem/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId, prompt: promptText })
    });
    const data = await res.json();
    if (res.ok) {
      outBox.innerHTML = `<div class="file-item"><div style="white-space:pre-wrap;width:100%;"><strong>✅ ${escapeHtml(data.agentName || agentId)} (${escapeHtml(data.model || '')}):</strong>\n${escapeHtml(data.reply || '')}</div></div>`;
      document.getElementById('eco-dispatch-prompt').value = '';
      showToast(`✅ ${data.agentName} đã phản hồi!`);
    } else {
      outBox.innerHTML = `<p class="small-text" style="color:var(--danger-ink);">❌ ${escapeHtml(data.error || 'Agent lỗi')}</p>`;
    }
  } finally {
    if (btn) btn.disabled = false;
  }
});

// Telegram & Discord 2-Way Bot Forms
document.getElementById('cb-tg-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await fetch('/api/chat-bridge/telegram', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      botToken: document.getElementById('cb-tg-token')?.value.trim(),
      allowedChatIds: document.getElementById('cb-tg-chats')?.value.trim(),
      defaultMode: document.getElementById('cb-tg-mode')?.value || 'swarm',
      enabled: Boolean(document.getElementById('cb-tg-enabled')?.checked),
      mirrorWebChat: Boolean(document.getElementById('cb-tg-mirror')?.checked)
    })
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.chatBridge = data.chatBridge;
    lastChatBridgeFp = '';
    renderChatBridgePanel();
    document.getElementById('cb-tg-token').value = '';
    showToast('✅ Đã lưu & áp dụng cầu nối Telegram 2 chiều!');
  } else {
    showToast(`❌ ${data.error}`);
  }
});

document.getElementById('cb-dc-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    botToken: document.getElementById('cb-dc-token')?.value.trim(),
    allowedChannelIds: document.getElementById('cb-dc-channels')?.value.trim(),
    allowedUserIds: document.getElementById('cb-dc-users')?.value.trim(),
    defaultMode: document.getElementById('cb-dc-mode')?.value || 'swarm',
    enabled: Boolean(document.getElementById('cb-dc-enabled')?.checked),
    mirrorWebChat: Boolean(document.getElementById('cb-dc-mirror')?.checked)
  };
  const wh = document.getElementById('cb-dc-webhook')?.value.trim();
  if (wh) payload.webhookUrl = wh;
  const res = await fetch('/api/chat-bridge/discord', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.chatBridge = data.chatBridge;
    lastChatBridgeFp = '';
    renderChatBridgePanel();
    document.getElementById('cb-dc-token').value = '';
    document.getElementById('cb-dc-webhook').value = '';
    showToast('✅ Đã lưu & áp dụng cầu nối Discord 2 chiều!');
  } else {
    showToast(`❌ ${data.error}`);
  }
});

async function triggerBridgePairing(platform) {
  const res = await fetch('/api/chat-bridge/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform, durationSec: 90 })
  });
  const data = await res.json();
  if (meshData && data.chatBridge) { meshData.chatBridge = data.chatBridge; lastChatBridgeFp = ''; renderChatBridgePanel(); }
  showToast(res.ok ? `🔓 ${data.message}` : `❌ ${data.error}`);
}

async function triggerBridgeTest(platform) {
  showToast(`🧪 Đang kiểm tra kết nối Bot ${platform}...`);
  const res = await fetch('/api/chat-bridge/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform })
  });
  const data = await res.json();
  if (meshData && data.chatBridge) { meshData.chatBridge = data.chatBridge; lastChatBridgeFp = ''; renderChatBridgePanel(); }
  showToast(res.ok ? `✅ ${data.message}` : `❌ ${data.error}`);
}

document.getElementById('btn-cb-tg-pair')?.addEventListener('click', () => triggerBridgePairing('telegram'));
document.getElementById('btn-cb-tg-test')?.addEventListener('click', () => triggerBridgeTest('telegram'));
document.getElementById('btn-cb-dc-pair')?.addEventListener('click', () => triggerBridgePairing('discord'));
document.getElementById('btn-cb-dc-test')?.addEventListener('click', () => triggerBridgeTest('discord'));

// =========================================================
// SELF-EVOLVE (Error/Friction Log -> AI Fix -> Test -> GitHub Publish) & MOBILE OTA / AUTO-MODEL SWITCH
// =========================================================
let lastSelfEvolveFp = '';
const reportedClientErrors = new Set();

function captureFrontendError(title, stack = '') {
  const key = String(title || '').slice(0, 100);
  if (!key || reportedClientErrors.has(key)) return;
  reportedClientErrors.add(key);
  fetch('/api/evolve/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'error', severity: 'medium', source: 'frontend', title: key, detail: String(title || ''), stack: String(stack || '').slice(0, 1500) })
  }).catch(() => {});
}

window.addEventListener('error', (ev) => {
  if (ev?.message) captureFrontendError(`Frontend JS: ${ev.message}`, `${ev.filename || ''}:${ev.lineno || ''}\n${ev.error?.stack || ''}`);
});
window.addEventListener('unhandledrejection', (ev) => {
  const msg = ev?.reason?.message || String(ev?.reason || '');
  if (msg && !/AbortError|Failed to fetch/i.test(msg)) {
    captureFrontendError(`Frontend Promise: ${msg}`, ev?.reason?.stack || '');
  }
});

document.getElementById('chk-auto-model-switch')?.addEventListener('change', async (e) => {
  const enabled = Boolean(e.target.checked);
  const res = await fetch('/api/ai-control/auto-model-switch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled })
  });
  if (res.ok) {
    showToast(enabled ? '🎛️ Đã bật AI tự đổi model theo công việc!' : '⏸️ Đã tắt tự đổi model tự động.');
  }
});

document.getElementById('btn-wd-mobile-update')?.addEventListener('click', async () => {
  showToast('📲 Đang gửi lệnh kiểm tra & cập nhật APK tới tất cả điện thoại Android...');
  const res = await fetch('/api/watchdog/mobile-update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const data = await res.json();
  if (res.ok) {
    const okCount = (data.results || []).filter((r) => r.ok).length;
    showToast(`📲 Đã gửi lệnh kiểm tra cập nhật cho ${okCount}/${(data.results || []).length} điện thoại Android!`);
    fetchMesh();
  } else {
    showToast(`⚠️ ${data.error || 'Chưa có điện thoại Android online'}`);
  }
});

function renderSelfEvolve() {
  const evo = meshData?.selfEvolve;
  if (!evo) return;
  const fp = JSON.stringify(evo);
  if (fp === lastSelfEvolveFp) return;
  lastSelfEvolveFp = fp;

  const pill = document.getElementById('evolve-pill');
  if (pill) {
    if (evo.fixingIssueId) {
      pill.textContent = '🛠️ AI đang tự sửa & test...';
      pill.className = 'pill pill-busy';
    } else {
      pill.textContent = `${evo.counts?.open || 0} mở • ${evo.counts?.fixed || 0} đã sửa/publish`;
      pill.className = `pill ${(evo.counts?.open || 0) > 0 ? 'pill-busy' : 'pill-ok'}`;
    }
  }

  const s = evo.settings || {};
  const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
  setChk('evo-set-capture', s.autoCaptureErrors !== false);
  setChk('evo-set-autofix', s.autoFixEnabled);
  setChk('evo-set-autopub', s.autoPublishOnPass !== false);
  setChk('evo-set-bump', s.autoBumpVersion !== false);
  const cmdEl = document.getElementById('evo-set-cmd');
  if (cmdEl && document.activeElement !== cmdEl) cmdEl.value = s.verifyCommand || '';
  const modeEl = document.getElementById('evo-set-mode');
  if (modeEl && document.activeElement !== modeEl) modeEl.value = s.mode || 'review';

  const listEl = document.getElementById('evolve-issues-list');
  if (!listEl) return;
  if (typeof window.refreshMemoryRagUi === 'function') {
    window.refreshMemoryRagUi(false);
  }
  const issues = evo.issues || [];
  if (issues.length === 0) {
    listEl.innerHTML = '<p class="muted small-text">Chưa có log lỗi hay điểm khó chịu nào. Khi phát sinh lỗi (hoặc khi bạn báo ở trên / qua <code>/bug</code> trên Telegram/Discord), AI sẽ ghi nhận ở đây để tự sửa, test và Publish GitHub!</p>';
    return;
  }

  const statusMap = {
    open: { cls: 'pill-busy', label: '🟡 Chờ sửa' },
    fixing: { cls: 'pill-blue', label: '🛠️ AI đang sửa...' },
    testing: { cls: 'pill-blue', label: '🧪 Đang Test...' },
    awaiting_review: { cls: 'pill-blue', label: '👀 Chờ duyệt Diff (Worktree)' },
    verified: { cls: 'pill-ok', label: '✅ Đã sửa & Test OK' },
    published: { cls: 'pill-ok', label: '🚀 Đã Publish GitHub' },
    failed: { cls: 'pill-err', label: '↩️ Test lỗi (Đã Rollback)' }
  };

  listEl.innerHTML = issues.slice(0, 20).map((iss) => {
    const st = statusMap[iss.status] || statusMap.open;
    const busy = evo.fixingIssueId === iss.id;
    const isReview = iss.status === 'awaiting_review';
    return `
      <div class="file-item">
        <div style="min-width:0;flex:1;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <strong>${iss.kind === 'error' ? '🐞' : '😣'} ${escapeHtml(iss.title)}</strong>
            <span class="pill ${st.cls}">${st.label}</span>
            <span class="pill pill-idle">${escapeHtml(iss.source || 'user')} • ×${iss.count || 1}</span>
            ${iss.publishedCommit ? `<span class="pill pill-ok">GitHub ${escapeHtml(iss.publishedCommit)}${iss.publishedVersion ? ` (v${escapeHtml(iss.publishedVersion)})` : ''}</span>` : ''}
          </div>
          ${iss.fixSummary ? `<div class="proj-path">💡 <strong>AI đã xử lý:</strong> ${escapeHtml(iss.fixSummary)}${iss.modifiedFiles?.length ? ` • Files: <code>${escapeHtml(iss.modifiedFiles.join(', '))}</code>` : ''}</div>` : ''}
          ${isReview && iss.reviewDiff ? `<details class="mt-4"><summary class="small-text clickable">🔍 Xem Git Diff (${escapeHtml(iss.worktreeBranch || 'worktree')})</summary><pre class="small-text" style="max-height:240px;overflow:auto;background:rgba(0,0,0,0.25);padding:8px;border-radius:6px;">${escapeHtml(iss.reviewDiff.slice(0, 8000))}</pre></details>` : ''}
          ${iss.lastError ? `<div class="small-text" style="color:var(--danger-ink);">⚠️ ${escapeHtml(iss.lastError)}</div>` : ''}
        </div>
        <div class="btn-group" style="flex-wrap:wrap;">
          ${isReview ? `
            <button type="button" class="btn btn-xs btn-primary" onclick="approveEvolveReview('${escapeHtml(iss.id)}')">✅ Duyệt, Merge &amp; Phát hành</button>
            <button type="button" class="btn btn-danger-xs" onclick="discardEvolveReview('${escapeHtml(iss.id)}')">🗑️ Hủy bỏ</button>
          ` : `
            <button type="button" class="btn btn-xs btn-primary" ${busy ? 'disabled' : ''} onclick="runSelfEvolveFix('${escapeHtml(iss.id)}', true, 'review')">🌿 Worktree Review</button>
            <button type="button" class="btn btn-xs btn-secondary" ${busy ? 'disabled' : ''} onclick="runSelfEvolveFix('${escapeHtml(iss.id)}', false)">🧪 Sửa &amp; Test</button>
            <button type="button" class="btn btn-danger-xs" onclick="deleteSelfEvolveIssue('${escapeHtml(iss.id)}')">Xoá</button>
          `}
        </div>
      </div>`;
  }).join('');
}

document.getElementById('evolve-report-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = document.getElementById('evo-title').value.trim();
  if (!title) return;
  const runNow = Boolean(document.getElementById('evo-run-immediately')?.checked);
  const res = await fetch('/api/evolve/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: document.getElementById('evo-kind').value,
      severity: 'high',
      source: 'user',
      title,
      detail: title,
      fileHint: document.getElementById('evo-file')?.value.trim() || '',
      autoTrigger: runNow
    })
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.selfEvolve = data.selfEvolve;
    lastSelfEvolveFp = '';
    renderSelfEvolve();
    e.target.reset();
    showToast(runNow ? '🛠️ Đã ghi Log và kích hoạt AI tự sửa → Test → Publish GitHub!' : '📝 Đã ghi Log sự cố vào kho Self-Evolve!');
  } else {
    showToast(`❌ ${data.error}`);
  }
});

document.getElementById('evolve-settings-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await fetch('/api/evolve/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      autoCaptureErrors: Boolean(document.getElementById('evo-set-capture')?.checked),
      autoFixEnabled: Boolean(document.getElementById('evo-set-autofix')?.checked),
      autoPublishOnPass: Boolean(document.getElementById('evo-set-autopub')?.checked),
      autoBumpVersion: Boolean(document.getElementById('evo-set-bump')?.checked),
      verifyCommand: document.getElementById('evo-set-cmd')?.value.trim() || '',
      mode: document.getElementById('evo-set-mode')?.value || 'review'
    })
  });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.selfEvolve = data.selfEvolve;
    lastSelfEvolveFp = '';
    renderSelfEvolve();
    showToast('✅ Đã lưu cấu hình AI Tự sửa & Tự Publish GitHub!');
  }
});

window.runSelfEvolveFix = async function (issueId, autoPublish, mode = null) {
  showToast(mode === 'review' ? '🌿 AI đang chạy Self-Evolve v2 trong Worktree cô lập...' : (autoPublish ? '🛠️ AI đang tự phân tích, sửa lỗi, Test & Publish GitHub...' : '🧪 AI đang tự sửa & chạy kiểm thử...'));
  const res = await fetch('/api/evolve/fix', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ issueId, autoPublish, mode })
  });
  const data = await res.json();
  if (meshData && data.selfEvolve) {
    meshData.selfEvolve = data.selfEvolve;
    lastSelfEvolveFp = '';
    renderSelfEvolve();
  }
  if (res.ok && data.ok) {
    if (data.awaitingReview) {
      showToast('👀 Bản vá đã vượt qua Test Gate! Hãy xem Git Diff và bấm Duyệt hoặc Hủy.');
    } else {
      showToast(data.issue?.publishedCommit
        ? `🚀 Sửa & Test ĐẠT! Đã Publish GitHub (${data.issue.publishedCommit}) để các máy khác cập nhật!`
        : `✅ AI đã sửa & Test ĐẠT (${(data.issue?.modifiedFiles || []).join(', ')})!`);
    }
  } else {
    showToast(`⚠️ ${data.error || data.message || 'Chưa tự sửa được sự cố này'}`);
  }
};

window.approveEvolveReview = async function (issueId) {
  showToast('🚀 Đang Merge Worktree vào main...');
  const res = await fetch(`/api/evolve/review/${encodeURIComponent(issueId)}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const data = await res.json();
  if (meshData && data.selfEvolve) {
    meshData.selfEvolve = data.selfEvolve;
    lastSelfEvolveFp = '';
    renderSelfEvolve();
  }
  showToast(res.ok ? '✅ Đã Merge bản vá thành công!' : `❌ ${data.error || 'Lỗi Merge'}`);
};

window.discardEvolveReview = async function (issueId) {
  const res = await fetch(`/api/evolve/review/${encodeURIComponent(issueId)}/discard`, { method: 'POST' });
  const data = await res.json();
  if (meshData && data.selfEvolve) {
    meshData.selfEvolve = data.selfEvolve;
    lastSelfEvolveFp = '';
    renderSelfEvolve();
  }
  showToast('🗑️ Đã hủy Worktree chờ duyệt.');
};

window.collectEvolveBacklog = async function () {
  const res = await fetch('/api/evolve/backlog/collect', { method: 'POST' });
  const data = await res.json();
  if (meshData && data.selfEvolve) {
    meshData.selfEvolve = data.selfEvolve;
    lastSelfEvolveFp = '';
    renderSelfEvolve();
  }
  showToast(`📥 Đã thu thập ${data.imported || 0} sự cố ưu tiên vào Self-Evolve!`);
};

window.deleteSelfEvolveIssue = async function (issueId) {
  const res = await fetch(`/api/evolve/issues/${encodeURIComponent(issueId)}`, { method: 'DELETE' });
  const data = await res.json();
  if (res.ok) {
    if (meshData) meshData.selfEvolve = data.selfEvolve;
    lastSelfEvolveFp = '';
    renderSelfEvolve();
    showToast('🗑️ Đã xóa log sự cố.');
  }
};

// =========================================================
// LOCAL RAG MEMORY & AUTO-SKILL SUGGESTIONS (GĐ 3/5)
// =========================================================
let lastMemoryRefreshAt = 0;

window.refreshMemoryRagUi = async function (force = false) {
  const pillEl = document.getElementById('memory-rag-pill');
  if (!pillEl) return;
  const now = Date.now();
  if (!force && now - lastMemoryRefreshAt < 12000) return;
  lastMemoryRefreshAt = now;
  try {
    const res = await fetch('/api/memory/state');
    if (!res.ok) return;
    const data = await res.json();
    pillEl.textContent = `${data.totalChunks || 0} ký ức • ${data.backend || 'bm25'}`;
    pillEl.className = `pill ${data.pendingSuggestionsCount > 0 ? 'pill-busy' : 'pill-ok'}`;

    const sugEl = document.getElementById('skills-suggestions-list');
    if (sugEl) {
      const pending = (data.suggestions || []).filter((s) => s.status === 'pending');
      if (pending.length === 0) {
        sugEl.innerHTML = '<p class="muted small-text">Chưa có đề xuất Skill/Rule nào đang chờ duyệt.</p>';
      } else {
        sugEl.innerHTML = pending.map((s) => `
          <div class="file-item">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>${s.kind === 'rule' ? '🛡️ Rule' : '⚡ Skill'}: ${escapeHtml(s.name)}</strong>
                <span class="pill pill-blue">Độ tin cậy ${Math.round((s.confidence || 0.7) * 100)}%</span>
              </div>
              <div class="muted small-text">${escapeHtml(s.reason || s.description || '')}</div>
              <div class="proj-path">${escapeHtml((s.content || '').slice(0, 220))}</div>
            </div>
            <div class="btn-group">
              <button type="button" class="btn btn-xs btn-primary" onclick="approveSkillSuggestion('${escapeHtml(s.id)}')">✅ Duyệt &amp; Kích hoạt</button>
              <button type="button" class="btn btn-danger-xs" onclick="rejectSkillSuggestion('${escapeHtml(s.id)}')">Bỏ qua</button>
            </div>
          </div>
        `).join('');
      }
    }

    const recentEl = document.getElementById('memory-recent-list');
    if (recentEl) {
      const mems = data.recentMemories || [];
      recentEl.innerHTML = mems.length === 0
        ? '<p class="muted small-text">Bộ nhớ trống. Hãy nhấn "Đồng bộ & Lập chỉ mục".</p>'
        : mems.slice(0, 10).map((m) => `
          <div class="file-item">
            <div style="min-width:0;">
              <strong>[${escapeHtml(m.source)}] ${escapeHtml(m.title)}</strong>
              <div class="proj-path">${escapeHtml((m.content || '').slice(0, 180))}</div>
            </div>
            <button type="button" class="btn btn-danger-xs" onclick="deleteMemoryItem('${escapeHtml(m.id)}')">Xoá</button>
          </div>
        `).join('');
    }
  } catch {}
};

window.reindexMemoryRag = async function () {
  showToast('🔄 Đang đồng bộ Obsidian + Self-Evolve + Learning Signals...');
  const res = await fetch('/api/memory/reindex', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const data = await res.json();
  if (res.ok && data.ok) {
    showToast(`✅ Đã lập chỉ mục ${data.totalChunks} ký ức (${data.backend || 'bm25'})!`);
    refreshMemoryRagUi(true);
  } else {
    showToast(`❌ ${data.error || 'Lỗi reindex bộ nhớ'}`);
  }
};

window.searchMemoryRag = async function () {
  const input = document.getElementById('memory-search-input');
  const outEl = document.getElementById('memory-search-results');
  const q = input?.value.trim() || '';
  if (!q || !outEl) return;
  const res = await fetch(`/api/memory/search?q=${encodeURIComponent(q)}&topK=3`);
  const data = await res.json();
  const items = data.items || [];
  outEl.innerHTML = items.length === 0
    ? '<p class="muted small-text">Không tìm thấy ký ức phù hợp.</p>'
    : items.map((m) => `
      <div class="file-item">
        <div style="min-width:0;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <strong>${escapeHtml(m.title)}</strong>
            <span class="pill pill-idle">${escapeHtml(m.source)} • score ${m.score ?? '-'}</span>
          </div>
          <div class="proj-path">${escapeHtml((m.content || '').slice(0, 320))}</div>
        </div>
      </div>
    `).join('');
};

window.generateSkillSuggestions = async function () {
  const res = await fetch('/api/skills/suggestions/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const data = await res.json();
  if (res.ok && data.ok) {
    showToast(`✨ Đã tạo ${(data.created || []).length} đề xuất Skill/Rule mới!`);
    refreshMemoryRagUi(true);
  } else {
    showToast(`❌ ${data.error || 'Không trích xuất được đề xuất'}`);
  }
};

window.approveSkillSuggestion = async function (id) {
  const res = await fetch(`/api/skills/suggestions/${encodeURIComponent(id)}/approve`, { method: 'POST' });
  const data = await res.json();
  if (res.ok && data.ok) {
    showToast('✅ Đã duyệt và thêm vào danh sách Skill/Rule kích hoạt!');
    refreshMemoryRagUi(true);
  } else {
    showToast(`❌ ${data.error || 'Lỗi duyệt đề xuất'}`);
  }
};

window.rejectSkillSuggestion = async function (id) {
  const res = await fetch(`/api/skills/suggestions/${encodeURIComponent(id)}/reject`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  if (res.ok) {
    showToast('🗑️ Đã bỏ qua đề xuất.');
    refreshMemoryRagUi(true);
  }
};

window.deleteMemoryItem = async function (id) {
  const res = await fetch(`/api/memory/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (res.ok) {
    showToast('🗑️ Đã xóa ký ức.');
    refreshMemoryRagUi(true);
  }
};

document.getElementById('memory-add-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = document.getElementById('memory-add-title')?.value.trim();
  const content = document.getElementById('memory-add-content')?.value.trim();
  const tagsRaw = document.getElementById('memory-add-tags')?.value.trim() || '';
  if (!title || !content) return;
  const tags = tagsRaw.split(',').map((t) => t.trim()).filter(Boolean);
  const res = await fetch('/api/memory/add', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, content, tags, source: 'manual' })
  });
  const data = await res.json();
  if (res.ok && data.ok) {
    e.target.reset();
    showToast('💾 Đã lưu ký ức (Secrets tự động bảo vệ).');
    refreshMemoryRagUi(true);
  } else {
    showToast(`❌ ${data.error || 'Lỗi lưu ký ức'}`);
  }
});

// =========================================================
// HOMEPAGE MACHINE OVERVIEW TILES + CLICK-TO-CONTROL VIEW
// =========================================================
const peerLiveTelemetryCache = {};
let lastHomeGridFp = '';
let activeHomeDetailNodeId = '';

function homeTempClass(c) {
  const t = Number(c);
  if (!Number.isFinite(t)) return '';
  if (t >= 80) return 'hot';
  if (t >= 68) return 'warm';
  return '';
}

function homeBarClass(pct) {
  const p = Number(pct);
  if (!Number.isFinite(p)) return '';
  if (p >= 90) return 'hot';
  if (p >= 75) return 'warn';
  return '';
}

function shortGpuName(raw) {
  const parts = String(raw || 'Tích hợp')
    .split(/\s*\+\s*/)
    .map((part) =>
      part
        .replace(/^(\d+×\s*)?NVIDIA\s+GeForce\s+/i, '$1')
        .replace(/^(\d+×\s*)?AMD\s+Radeon\s+/i, '$1Radeon ')
        .replace(/^(\d+×\s*)?Intel\(R\)\s+/i, '$1Intel ')
        .trim()
    )
    .filter(Boolean);
  return parts.length > 0 ? parts.join(' + ') : 'Tích hợp';
}

function renderSettingsLocalAiNodes(nodes) {
  const listEl = document.getElementById('settings-local-ai-nodes-list');
  const pillEl = document.getElementById('settings-local-ai-summary-pill');
  if (!listEl) return;

  const desktopNodes = (Array.isArray(nodes) ? nodes : []).filter(
    (n) => n && n.platform !== 'android' && n.deviceType !== 'mobile' && n.deviceType !== 'browser'
  );
  if (desktopNodes.length === 0) {
    listEl.innerHTML = '<p class="muted small-text">Chưa có máy tính nào trong Swarm.</p>';
    if (pillEl) {
      pillEl.textContent = '0 máy';
      pillEl.className = 'pill pill-idle';
    }
    return;
  }

  let dualCount = 0;
  listEl.innerHTML = desktopNodes
    .map((n) => {
      const pref = String(n.preferredLocalEngine || 'auto').toLowerCase();
      const ollamaOn = Boolean(n.ollama?.available);
      const strataOn = Boolean(n.strata?.available);
      const strataStarting = Boolean(n.strata?.starting);
      const strataInstalled = Boolean(n.strata?.installed || strataOn || strataStarting);
      const basaltOn = Boolean(n.basalt?.available);
      const basaltStarting = Boolean(n.basalt?.starting);
      const basaltInstalled = Boolean(n.basalt?.installed || basaltOn || basaltStarting);
      const activeCount = [ollamaOn, strataOn || strataStarting, basaltOn || basaltStarting].filter(Boolean).length;
      const dualOn = activeCount > 1;
      if (dualOn) dualCount += 1;

      const gpuCount = Number(n.gpu?.count) || (Array.isArray(n.gpu?.gpus) ? n.gpu.gpus.length : (n.gpu?.vramGb > 0 ? 1 : 0));
      const gpuLabel = n.gpu?.name
        ? `${gpuCount > 1 ? `${gpuCount}× VGA: ` : ''}${shortGpuName(n.gpu.name)} (${n.gpu.vramGb || 0} GB VRAM)`
        : 'CPU';
      const slotTag = n.slot ? `<span class="node-slot-tag">/${n.slot}</span> ` : '';
      const selfTag = n.isSelf ? ' <span class="tag tag-blue">Máy này</span>' : '';
      const statusTag = !n.online
        ? '<span class="pill pill-off">Offline</span>'
        : dualOn
        ? `<span class="pill pill-warn">⚠️ Đang chạy trùng ${activeCount} động cơ!</span>`
        : basaltOn
        ? '<span class="pill pill-ok">🪨 Basalt đang chạy</span>'
        : strataOn
        ? '<span class="pill pill-ok">⚡ Strata đang chạy</span>'
        : ollamaOn
        ? '<span class="pill pill-ok">🦙 Ollama đang chạy</span>'
        : '<span class="pill pill-idle">💤 Local AI đang nghỉ</span>';

      const safeId = escapeJsAttr(n.nodeId);
      const syncLead = Boolean(n.isSelf || n.nodeId === meshData?.swarm?.leadAi?.nodeId);
      const btnCls = (val) => (pref === val ? 'btn btn-primary btn-xs' : 'btn btn-secondary btn-xs');

      return `
        <div class="node-item ${n.online ? '' : 'offline'}" style="display:flex;flex-direction:column;gap:8px;">
          <div class="node-top" style="flex-wrap:wrap;gap:8px;">
            <span class="node-title">${slotTag}${escapeHtml(n.nodeName || n.nodeId)}${selfTag}</span>
            ${statusTag}
          </div>
          <div class="node-meta">
            🎮 ${escapeHtml(gpuLabel)} • 🧠 RAM ${n.ram?.totalGb || 0} GB •
            🦙 Ollama: <strong>${ollamaOn ? 'Bật' : 'Tắt'}</strong> •
            ⚡ Strata: <strong>${strataOn ? 'Bật (:11435)' : (strataStarting ? 'Đang nạp...' : (strataInstalled ? 'Tắt' : 'Chưa cài'))}</strong> •
            🪨 Basalt: <strong>${basaltOn ? 'Bật (:11436)' : (basaltStarting ? 'Đang bật...' : (basaltInstalled ? 'Tắt' : 'Chưa cài'))}</strong>
          </div>
          ${n.online ? `
            <div class="btn-group" style="flex-wrap:wrap;">
              <button type="button" class="${btnCls('ollama')}" onclick="setNodeLocalEngine('${safeId}', 'ollama', { manageRuntime: true, syncLeadAi: ${syncLead} })">🦙 Chỉ Ollama</button>
              <button type="button" class="${btnCls('strata')}" ${!strataInstalled ? 'disabled title="Máy chưa cài Strata AI"' : ''} onclick="setNodeLocalEngine('${safeId}', 'strata', { manageRuntime: true, syncLeadAi: ${syncLead} })">⚡ Chỉ Strata</button>
              <button type="button" class="${btnCls('basalt')}" ${!basaltInstalled ? 'disabled title="Máy chưa cài Basalt AI"' : ''} onclick="setNodeLocalEngine('${safeId}', 'basalt', { manageRuntime: true, syncLeadAi: ${syncLead} })">🪨 Chỉ Basalt</button>
              <button type="button" class="${btnCls('none')}" onclick="setNodeLocalEngine('${safeId}', 'none', { manageRuntime: true, syncLeadAi: ${syncLead} })">⛔ Tắt Local AI</button>
              <button type="button" class="${btnCls('auto')}" onclick="setNodeLocalEngine('${safeId}', 'auto', { manageRuntime: true, syncLeadAi: ${syncLead} })">🤖 Tự động</button>
              ${(strataOn || strataStarting) ? `<button type="button" class="btn btn-warn-xs btn-xs" onclick="stopStrataOnNode('${safeId}', this)">🛑 Dừng Strata</button>` : ''}
              ${(basaltOn || basaltStarting) ? `<button type="button" class="btn btn-warn-xs btn-xs" onclick="stopBasaltOnNode('${safeId}', this)">🛑 Dừng Basalt</button>` : ''}
              <button type="button" class="btn btn-danger btn-xs" onclick="emergencyStopAndCleanNode('${safeId}', '${escapeJsAttr(n.nodeName || n.nodeId)}')" title="Ngắt ngay mọi tác vụ AI & dọn RAM/VRAM nếu máy quá tải">🛑 Dừng khẩn cấp (Quá tải)</button>
            </div>
          ` : '<span class="muted small-text">Máy đang offline — sẽ tự đồng bộ theo cài đặt khi kết nối lại.</span>'}
        </div>`;
    })
    .join('');

  if (pillEl) {
    if (dualCount > 0) {
      pillEl.textContent = `⚠️ ${dualCount} máy chạy trùng 2 động cơ`;
      pillEl.className = 'pill pill-warn';
    } else {
      pillEl.textContent = `✅ ${desktopNodes.length} máy tách bạch`;
      pillEl.className = 'pill pill-ok';
    }
  }
}

function schedulePeerTelemetryFallback(node) {
  if (!node || !node.online || node.telemetry || node.platform === 'android' || node.deviceType === 'mobile') return;
  const cached = peerLiveTelemetryCache[node.nodeId];
  const now = Date.now();
  if (cached && (cached.pending || now - cached.at < 12000)) return;
  peerLiveTelemetryCache[node.nodeId] = { at: now, data: cached?.data || null, pending: true };
  fetch(`/api/mesh/telemetry?nodeId=${encodeURIComponent(node.nodeId)}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      peerLiveTelemetryCache[node.nodeId] = { at: Date.now(), data: data || cached?.data || null, pending: false };
      if (data && meshData?.nodes) renderHomeMachineTiles(meshData.nodes);
    })
    .catch(() => {
      peerLiveTelemetryCache[node.nodeId] = { at: Date.now(), data: cached?.data || null, pending: false };
    });
}

const revealedHomeCardPins = new Set();

window.toggleHomeCardPin = function (nodeId) {
  const id = String(nodeId || '').trim();
  if (!id) return;
  if (revealedHomeCardPins.has(id)) revealedHomeCardPins.delete(id);
  else revealedHomeCardPins.add(id);
  lastHomeGridFp = '';
  if (meshData?.nodes) renderHomeMachineTiles(meshData.nodes);
};

window.copyHomeCardPin = async function (nodeId) {
  const pin = getVerifiedOwnPinInfo(nodeId)?.pin || '';
  if (!pin) return showToast('🔒 Chỉ copy được Mã PIN khi đang ngồi trực tiếp trên máy này.');
  const ok = await window.tunlinkCopyText(pin);
  showToast(ok ? '📋 Đã copy Mã PIN máy này!' : '⚠️ Không thể copy Mã PIN.');
};

window.rotateHomeCardPin = async function (nodeId, nodeName = '') {
  const info = getVerifiedOwnPinInfo(nodeId);
  if (!info) return showToast('🔒 Chỉ đổi được Mã PIN khi đang ngồi trực tiếp trên máy này.');
  const raw = prompt(
    `Đổi Mã PIN cho "${nodeName || nodeId}"?\n• Nhập 4-12 chữ số để đặt PIN riêng\n• Hoặc để trống rồi bấm OK để tạo ngẫu nhiên 6 số:`,
    ''
  );
  if (raw === null) return;
  const endpoint = info.localBaseUrl ? `${info.localBaseUrl}/api/control-acl/pin` : '/api/control-acl/pin';
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      mode: info.localBaseUrl ? 'cors' : 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customPin: raw.trim() })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return showToast(`❌ ${data.error || 'Không đổi được Mã PIN.'}`);
    revealedHomeCardPins.add(String(nodeId || '').trim());
    await refreshLocalBrowserIdentityAndPin(true);
    lastHomeGridFp = '';
    fetchMesh();
    showToast(`🔄 Đã cập nhật Mã PIN mới: ${data.pin || ''}`);
  } catch (err) {
    showToast(`❌ Lỗi đổi PIN: ${err.message}`);
  }
};

window.openLocalPinPopup = function (expectedNodeId = '') {
  const qs = new URLSearchParams({ mode: 'pin' });
  if (expectedNodeId) qs.set('expectedNodeId', expectedNodeId);
  const url = `http://127.0.0.1:48788/grant-control?${qs.toString()}`;
  const pop = window.open(url, 'tunlinkLocalPin', 'width=440,height=320');
  if (!pop) window.open(url, '_blank');
};

window.grantHubControlOnLocalAgent = async function (localNodeId, hubNodeId, hubNodeName = '', onGranted = null) {
  const localBase = getVerifiedOwnPinInfo(localNodeId)?.localBaseUrl || await ensureLocalAgentBaseUrlForNode(localNodeId);
  const localName = (meshData?.nodes || []).find((n) => n.nodeId === localNodeId)?.nodeName || localNodeId || 'máy';
  const peerObj = (meshData?.nodes || []).find((n) => n.nodeId === hubNodeId);
  const viaHubNodeId = meshData?.selfNodeId && meshData.selfNodeId !== localNodeId ? meshData.selfNodeId : '';
  const swarmId = typeof getActiveSwarmIdUi === 'function' ? getActiveSwarmIdUi() : '';
  if (!localBase) {
    if (typeof onGranted === 'function') pendingLocalAclRetryFn = onGranted;
    const qs = new URLSearchParams({
      action: 'grant',
      expectedNodeId: localNodeId || '',
      peerNodeId: hubNodeId || '',
      peerNodeName: hubNodeName || 'Hub',
      viaHubNodeId,
      swarmId
    });
    const port = localBrowserAgent?.localPort || 48788;
    const url = `http://127.0.0.1:${port}/grant-control?${qs.toString()}`;
    const pop = window.open(url, 'tunlinkGrantAcl', 'width=460,height=340');
    if (!pop) window.open(url, '_blank');
    return;
  }
  try {
    const out = await grantControlOnLocalBaseWithAutoUpdate(localBase, localNodeId, localName, {
      nodeId: hubNodeId,
      nodeName: hubNodeName,
      platform: peerObj?.platform || '',
      viaHubNodeId,
      swarmId
    });
    const data = out.data || {};
    if (!out.ok) return showToast(`❌ ${data.error || 'Không cấp được quyền điều khiển.'}`);
    if (localBrowserOwnPin && localBrowserOwnPin.nodeId === localNodeId && Array.isArray(data.permissions)) {
      localBrowserOwnPin.permissions = data.permissions;
    }
    showToast(
      out.autoUpdated && out.updatedVersion
        ? `✅ Đã cập nhật ${localName} lên v${out.updatedVersion} và cấp quyền cho ${hubNodeName || hubNodeId}!`
        : `✅ Đã cấp quyền cho ${hubNodeName || hubNodeId} điều khiển ${localName}!`
    );
    focusedSlotSettings = null;
    lastControlAclFp = '';
    lastHomeGridFp = '';
    pendingLocalAclRetryFn = null;
    await fetch('/api/mesh/sync', { method: 'POST' }).catch(() => {});
    await Promise.all([fetchMesh(), refreshLocalBrowserIdentityAndPin(true)]);
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
    if (typeof onGranted === 'function') {
      try { await onGranted(); } catch {}
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối máy cục bộ: ${err.message}`);
  }
};

window.revokeHubControlOnLocalAgent = async function (localNodeId, hubNodeId, hubNodeName = '') {
  const localBase = getVerifiedOwnPinInfo(localNodeId)?.localBaseUrl || await ensureLocalAgentBaseUrlForNode(localNodeId);
  const localName = (meshData?.nodes || []).find((n) => n.nodeId === localNodeId)?.nodeName || localNodeId || 'máy';
  const viaHubNodeId = meshData?.selfNodeId && meshData.selfNodeId !== localNodeId ? meshData.selfNodeId : '';
  const swarmId = typeof getActiveSwarmIdUi === 'function' ? getActiveSwarmIdUi() : '';
  if (!localBase) {
    const qs = new URLSearchParams({
      action: 'revoke',
      expectedNodeId: localNodeId || '',
      peerNodeId: hubNodeId || '',
      peerNodeName: hubNodeName || 'Hub',
      viaHubNodeId,
      swarmId
    });
    const port = localBrowserAgent?.localPort || 48788;
    const url = `http://127.0.0.1:${port}/grant-control?${qs.toString()}`;
    const pop = window.open(url, 'tunlinkGrantAcl', 'width=460,height=340');
    if (!pop) window.open(url, '_blank');
    return;
  }
  try {
    const res = await fetch(`${localBase}/api/control-acl/revoke`, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId: hubNodeId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return showToast(`❌ ${data.error || 'Không thu hồi được quyền điều khiển.'}`);
    if (localBrowserOwnPin && localBrowserOwnPin.nodeId === localNodeId && Array.isArray(data.permissions)) {
      localBrowserOwnPin.permissions = data.permissions;
    }
    showToast(`🔒 Đã thu hồi quyền của ${hubNodeName || hubNodeId} trên ${localName}.`);
    focusedSlotSettings = null;
    lastControlAclFp = '';
    lastHomeGridFp = '';
    await fetch('/api/mesh/sync', { method: 'POST' }).catch(() => {});
    await Promise.all([fetchMesh(), refreshLocalBrowserIdentityAndPin(true)]);
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
  } catch (err) {
    showToast(`❌ Lỗi kết nối máy cục bộ: ${err.message}`);
  }
};

function detectBrowserOsPlatform() {
  const ua = String(navigator.userAgent || '').toLowerCase();
  if (/android/.test(ua)) return 'android';
  if (/windows/.test(ua)) return 'win32';
  if ((/macintosh|mac os x/.test(ua)) && !/iphone|ipad|ipod/.test(ua)) return 'darwin';
  if (/linux|x11/.test(ua) && !/android/.test(ua)) return 'linux';
  return '';
}

function getViewerNode(nodesList = []) {
  const list = Array.isArray(nodesList) ? nodesList : [];
  if (localBrowserOwnPin?.nodeId) {
    const detected = list.find((n) => n.nodeId === localBrowserOwnPin.nodeId);
    if (detected) return detected;
  }
  if (localBrowserAgent?.nodeId) {
    const detected = list.find((n) => n.nodeId === localBrowserAgent.nodeId);
    if (detected) return detected;
  }
  if (loginLocalAgent?.nodeId) {
    const detected = list.find((n) => n.nodeId === loginLocalAgent.nodeId);
    if (detected) return detected;
  }
  if (activeSlotNum) {
    const slotted = list.find((n) => Number(n.slot) === Number(activeSlotNum));
    if (slotted) return slotted;
  }
  if (meshData?.viewerHintNodeId) {
    const hinted = list.find((n) => n.nodeId === meshData.viewerHintNodeId);
    if (hinted) return hinted;
  }
  const host = window.location.hostname;
  const isLocalOrigin = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (!isLocalOrigin) {
    const browserPlatform = detectBrowserOsPlatform();
    if (browserPlatform) {
      const osMatches = list.filter((n) => n.deviceType !== 'browser' && n.platform === browserPlatform);
      if (osMatches.length === 1) return osMatches[0];
    }
  }
  return list.find((n) => n.isSelf) || list[0] || null;
}

function isViewingOnSameNode(nodeId) {
  if (!nodeId) return false;
  const viewer = getViewerNode(meshData?.nodes || []);
  return Boolean(viewer && viewer.nodeId === nodeId);
}

function getSwarmHostNodeId() {
  if (meshData?.swarmHostNodeId) return String(meshData.swarmHostNodeId);
  const activeId = typeof getActiveSwarmIdUi === 'function' ? getActiveSwarmIdUi() : '';
  const activeSw = (typeof getSwarmsList === 'function' ? getSwarmsList() : []).find((s) => s.swarmId === activeId);
  if (activeSw?.hubNodeId) return String(activeSw.hubNodeId);
  return String(meshData?.selfNodeId || '');
}

function buildHubSharedApiServiceForNode(node) {
  if (!node || node.deviceType === 'browser' || node.online === false) return null;
  const pool = meshData?.aiPool;
  const allNodes = Array.isArray(meshData?.nodes) ? meshData.nodes : [];
  const selfNode = allNodes.find((x) => x && x.isSelf) || null;
  const nodeId = node.nodeId || '';

  const sharedFromPool = (pool?.apiProviders || []).filter((p) => {
    if (!p || p.enabled === false || p.shareWithMesh === false) return false;
    if (p.hasKey === false && p.provider !== 'custom') return false;
    const assigned = String(p.assignedNodeId || '').trim();
    return !assigned || assigned !== nodeId;
  });
  const ownApis = (pool?.apiProviders || []).filter((p) => p && p.enabled !== false && (p.assignedNodeId === nodeId || (node.isSelf && (!p.assignedNodeId || p.shareWithMesh !== false))));
  const peerSharers = allNodes.filter((pNode) => {
    if (!pNode || pNode.nodeId === nodeId || pNode.online === false) return false;
    const sCnt = Number(pNode.aiPoolSummary?.sharedApiCount || 0);
    const cfgApis = Array.isArray(pNode.aiPoolSummary?.configuredApis) ? pNode.aiPoolSummary.configuredApis : [];
    return sCnt > 0 || cfgApis.some((a) => a && a.enabled !== false && a.shareWithMesh !== false);
  });

  let hubLabel = '';
  let sharedItems = [];
  if (!node.isSelf && sharedFromPool.length > 0 && ownApis.length === 0) {
    hubLabel = selfNode?.nodeName || 'Hub';
    sharedItems = sharedFromPool;
  } else if (peerSharers.length > 0) {
    const hubSharer = peerSharers.find((p) => !p.isSelf) || peerSharers[0];
    const peerApis = Array.isArray(hubSharer.aiPoolSummary?.configuredApis)
      ? hubSharer.aiPoolSummary.configuredApis.filter((a) => a && a.enabled !== false && a.shareWithMesh !== false)
      : [];
    if (ownApis.length === 0 || !node.isSelf) {
      hubLabel = hubSharer.nodeName || hubSharer.nodeId || 'Hub';
      sharedItems = peerApis.length > 0
        ? peerApis
        : [{ provider: 'api', name: 'API Pool', model: `${hubSharer.aiPoolSummary?.sharedApiCount || 1} API`, inCooldown: false, verified: true }];
    }
  }
  if (sharedItems.length === 0) return null;

  const ready = sharedItems.filter((x) => !x.inCooldown);
  const preview = ready[0] || sharedItems[0];
  const provTitle = preview?.name || String(preview?.provider || 'External API').toUpperCase();
  const detailText = preview?.model ? `${provTitle} (${preview.model})` : provTitle;
  const sharedCount = Math.max(sharedItems.length, Number(peerSharers[0]?.aiPoolSummary?.sharedApiCount || 0));
  return {
    id: 'api:hub-shared',
    kind: 'api-shared',
    label: 'API dùng chung từ Hub',
    icon: '☁️',
    detail: `${hubLabel}: ${detailText}${sharedCount > 1 ? ` +${sharedCount - 1}` : ''}`,
    status: ready.length === 0 ? 'cooldown' : 'configured',
    active: false,
    configured: true,
    verified: sharedItems.some((x) => Boolean(x.verified)),
    sharedFromHub: true,
    hubNodeName: hubLabel,
    sharedCount
  };
}

function getMachineAiServices(node) {
  if (!node) return [];
  const matNode = (meshData?.liveMatrix?.nodes || []).find((mn) => mn.nodeId === node.nodeId);
  if (Array.isArray(matNode?.aiServices) && matNode.aiServices.length > 0) {
    const cloned = matNode.aiServices.slice();
    if (!cloned.some((s) => s.id === 'api:hub-shared')) {
      const sharedBadge = buildHubSharedApiServiceForNode(node);
      if (sharedBadge) cloned.push(sharedBadge);
    }
    return cloned;
  }
  const list = [];
  const loadedName = node.ollama?.loadedModels?.[0]?.name || '';
  const firstInst = node.ollama?.models?.[0]?.name || '';
  if (node.ollama?.available || loadedName || firstInst) {
    list.push({
      id: 'local-ai',
      kind: 'local',
      label: 'Local AI',
      icon: '🦙',
      detail: loadedName || node.activeModel || firstInst || 'Ollama',
      status: loadedName ? 'active' : 'configured',
      active: Boolean(loadedName),
      configured: true,
      verified: true
    });
  }
  if (node.strata?.available) {
    const strataMod = node.strata?.activeModel || node.strata?.models?.[0]?.name || ':11435';
    list.push({
      id: 'strata-ai',
      kind: 'local',
      label: 'Strata AI',
      icon: '⚡',
      detail: node.strata?.latencyMs ? `${strataMod} (${node.strata.latencyMs}ms)` : strataMod,
      status: 'configured',
      active: false,
      configured: true,
      verified: true
    });
  }
  const cliLabels = { agy: 'Antigravity', claude: 'Claude Code', opencode: 'OpenCode', gemini: 'Gemini CLI', codex: 'Codex', openclaw: 'OpenClaw', hermes: 'Hermes' };
  const cliIcons = { agy: '🚀', claude: '🟠', opencode: '⚡', gemini: '💎', codex: '🟢', openclaw: '🦞', hermes: '🪽' };
  const cliSeen = new Set();
  const cliCandidates = [
    ...Object.values(node.agents || {}).filter((ag) => ag && ag.available).map((ag) => ({ id: ag.id, version: ag.version })),
    ...(Array.isArray(node.clis) ? node.clis.map((cid) => ({ id: cid, version: 'Đã cài' })) : [])
  ];
  for (const ag of cliCandidates) {
    const cid = String(ag.id || '').toLowerCase();
    if (!cid || cliSeen.has(cid)) continue;
    cliSeen.add(cid);
    list.push({
      id: cid,
      kind: 'cli',
      label: cliLabels[cid] || cid.toUpperCase(),
      icon: cliIcons[cid] || '⚡',
      detail: ag.version || 'Đã cài',
      status: 'configured',
      active: false,
      configured: true,
      verified: true
    });
  }
  const pool = meshData?.aiPool;
  const apis = (pool?.apiProviders || []).filter((p) => p && p.enabled !== false && (p.assignedNodeId === node.nodeId || (node.isSelf && (!p.assignedNodeId || p.shareWithMesh !== false))));
  const seenProv = new Set();
  for (const p of apis) {
    const pk = String(p.provider || 'custom').toLowerCase();
    if (seenProv.has(pk)) continue;
    seenProv.add(pk);
    list.push({
      id: `api:${pk}`,
      kind: 'api',
      label: `${pk.toUpperCase()} API`,
      icon: '☁️',
      detail: p.model || p.name,
      status: p.inCooldown ? 'cooldown' : 'configured',
      active: false,
      configured: true,
      verified: Boolean(p.verified)
    });
  }
  const sharedBadge = buildHubSharedApiServiceForNode(node);
  if (sharedBadge) {
    list.push(sharedBadge);
  }
  if ((node.platform === 'android' || node.deviceType === 'mobile') && node.online !== false) {
    list.push({
      id: 'android-gemini',
      kind: 'cli',
      label: 'Gemini Android',
      icon: '💎',
      detail: node.android?.geminiPackage || 'Android Gemini Worker',
      status: 'configured',
      active: false,
      configured: true,
      verified: Boolean(node.android?.geminiInstalled || node.online)
    });
  }
  const webs = (pool?.webAiChannels || []).filter((w) => w && w.enabled !== false && (w.assignedNodeId === node.nodeId || (node.isSelf && (!w.assignedNodeId || w.shareWithMesh !== false))));
  for (const w of webs) {
    list.push({
      id: `web:${w.id}`,
      kind: 'web',
      label: w.name || 'Web AI',
      icon: w.icon || '🌐',
      detail: w.verified ? 'Đã kiểm tra Web' : 'Bản Web',
      url: w.url || '',
      status: 'configured',
      active: false,
      configured: true,
      verified: Boolean(w.verified)
    });
  }
  if (node.isSelf && Array.isArray(meshData?.ecosystem?.builtins)) {
    for (const b of meshData.ecosystem.builtins) {
      if (!b || (!b.installed && !b.running && !b.gatewayOnline)) continue;
      if (list.some((x) => x.id === b.id)) continue;
      list.push({
        id: `sw:${b.id}`,
        kind: 'software',
        label: b.name || b.id,
        icon: b.icon || '🔌',
        detail: b.running ? 'Đang chạy' : 'Đã cài sẵn',
        status: b.running ? 'active' : 'configured',
        active: Boolean(b.running),
        configured: true,
        verified: true
      });
    }
  }
  return list;
}

function renderMachineAiStackHtml(node, { compact = false } = {}) {
  const services = getMachineAiServices(node);
  const pills = services.map((svc) => {
    const stCls = svc.status === 'active' ? 'is-active' : (svc.status === 'cooldown' ? 'is-cooldown' : 'is-configured');
    const kindCls = `kind-${escapeHtml(svc.kind || 'software')}${svc.sharedFromHub ? ' is-shared-hub' : ''}`;
    const stateTag = svc.status === 'active'
      ? '⚡ Đang dùng'
      : (svc.status === 'cooldown' ? '⏳ Nghỉ' : (svc.kind === 'api-shared' ? '✓ Sẵn sàng qua Hub' : '✓ Đã cấu hình'));
    const titleTip = `${svc.label}: ${stateTag}${svc.detail ? ` (${svc.detail})` : ''}`;
    const onClick = svc.kind === 'web' && svc.url
      ? `event.stopPropagation(); window.open('${escapeJsAttr(svc.url)}', '_blank', 'noopener,noreferrer')`
      : svc.kind === 'software'
      ? `event.stopPropagation(); switchWorkspaceTab('tab-ecosystem')`
      : (svc.kind === 'api' || svc.kind === 'api-shared' || svc.kind === 'cli' || svc.kind === 'web')
      ? `event.stopPropagation(); switchWorkspaceTab('tab-aipool')`
      : `event.stopPropagation(); switchWorkspaceTab('tab-ai')`;
    const metaChip = svc.status === 'active'
      ? 'Đang dùng'
      : (svc.status === 'cooldown' ? '⏳' : (svc.kind === 'api-shared' ? 'Hub' : '✓'));
    return `<button type="button" class="hmc-ai-pill ${kindCls} ${stCls}" title="${escapeHtml(titleTip)}" onclick="${onClick}">
      <span class="hmc-ai-dot" aria-hidden="true"></span>
      <span class="hmc-ai-lbl">${escapeHtml(svc.icon || '')} ${escapeHtml(svc.label)}</span>
      <span class="hmc-ai-meta">${metaChip}</span>
    </button>`;
  });
  if (!compact) {
    pills.push(`<button type="button" class="hmc-ai-pill hmc-ai-add" title="Thêm hoặc kiểm tra API, Gemini, Bản Web, Antigravity, OpenCode..." onclick="event.stopPropagation(); switchWorkspaceTab('tab-aipool')">+ API / Web AI</button>`);
  }
  if (pills.length === 0) return '';
  return `<div class="hmc-ai-stack" onclick="event.stopPropagation()">${pills.join('')}</div>`;
}

function renderHomeMachineTiles(nodes) {
  const grid = document.getElementById('home-machines-grid');
  const summaryEl = document.getElementById('home-machines-summary');
  if (!grid) return;

  const list = getVisibleMeshNodes(Array.isArray(nodes) ? nodes : []);
  const multiSwarmActive = hasMultiSwarmData();
  const onlineCnt = list.filter((n) => n.online).length;
  if (summaryEl) {
    summaryEl.textContent = `${onlineCnt}/${list.length} máy Online`;
    summaryEl.className = `pill ${onlineCnt > 0 ? 'pill-ok' : 'pill-off'}`;
  }
  if (typeof renderEasyHomeDevices === 'function') {
    renderEasyHomeDevices(nodes);
  }

  for (const n of list) {
    if (!n.telemetry && n.online) schedulePeerTelemetryFallback(n);
  }

  const normalized = list.map((n) => {
    const t = n.telemetry || peerLiveTelemetryCache[n.nodeId]?.data || null;
    const isMobile = n.platform === 'android' || n.deviceType === 'mobile';
    const cpuPct = t && Number.isFinite(Number(t.cpuPercent)) ? Number(t.cpuPercent) : null;
    const cpuCores = t?.cpuCores || n.cpu?.cores || 0;
    const cpuTemp = t && t.cpuTempC != null && Number.isFinite(Number(t.cpuTempC)) ? Number(t.cpuTempC) : null;

    const ramTotal = Number(t?.ramTotalGb ?? n.ram?.totalGb) || 0;
    const ramUsed = Number(t?.ramUsedGb ?? n.ram?.usedGb) || 0;
    const ramPct = t && Number.isFinite(Number(t.ramPercent))
      ? Number(t.ramPercent)
      : (ramTotal > 0 ? Math.round((ramUsed / ramTotal) * 100) : 0);

    const gpuName = t?.gpu?.name || n.gpu?.name || (isMobile ? 'Mobile GPU' : 'Tích hợp');
    const gpusList = (Array.isArray(t?.gpu?.gpus) && t.gpu.gpus.length > 0)
      ? t.gpu.gpus
      : (Array.isArray(n.gpu?.gpus) ? n.gpu.gpus : []);
    const gpuCount = Number(t?.gpu?.count ?? n.gpu?.count) || (gpusList.length > 0 ? gpusList.length : (n.gpu?.vramGb > 0 ? 1 : 0));
    const gpuUtil = t?.gpu && Number.isFinite(Number(t.gpu.utilPercent)) ? Number(t.gpu.utilPercent) : null;
    const gpuTemp = t?.gpu && t.gpu.tempC != null && Number.isFinite(Number(t.gpu.tempC)) ? Number(t.gpu.tempC) : null;
    const vramTotal = Number(t?.gpu?.vramTotalGb ?? n.gpu?.vramGb) || 0;
    const vramUsed = Number(t?.gpu?.vramUsedGb ?? n.ollama?.loadedModels?.[0]?.vramGb) || 0;
    const vramPct = vramTotal > 0 ? Math.min(100, Math.round((vramUsed / vramTotal) * 100)) : (gpuUtil ?? 0);

    const disk = t?.disk || n.disk || null;
    const primaryDisk = disk?.primary || null;
    const uptimeSec = t?.uptimeSec ?? n.uptimeSec ?? 0;
    const battery = t?.battery || n.battery || null;

    const ownPinInfo = getVerifiedOwnPinInfo(n.nodeId);
    const ownPin = ownPinInfo?.pin || '';
    const nodeVersion = n.isSelf
      ? String(meshData?.version || n.version || '').trim()
      : String((localBrowserAgent?.nodeId === n.nodeId && localBrowserAgent?.version) ? localBrowserAgent.version : (n.version || '')).trim();
    const hubVersion = String(meshData?.version || '').trim();
    const versionOutdated = Boolean(
      nodeVersion &&
      hubVersion &&
      compareSemverVersions(nodeVersion, hubVersion) < 0
    );
    const hasLocalUpdateBridge = Boolean(
      !n.isSelf &&
      localBrowserAgent?.nodeId === n.nodeId &&
      localBrowserAgent?.localBaseUrl
    );

    return {
      nodeId: n.nodeId,
      nodeName: n.nodeName || n.nodeId,
      defaultName: n.defaultName || '',
      version: nodeVersion,
      versionOutdated,
      hasLocalUpdateBridge,
      slot: n.slot || null,
      deviceType: n.deviceType || '',
      isSelf: Boolean(n.isSelf),
      online: Boolean(n.online),
      busy: Boolean(n.busy),
      canControl: n.isSelf ? true : (n.canControl !== false),
      allowsInboundControl: n.isSelf ? true : Boolean(n.allowsInboundControl),
      canGrantSelfWithoutPin: isPhysicallyOnHostNode(meshData?.selfNodeId),
      ownPin,
      pinRevealed: Boolean(ownPin && revealedHomeCardPins.has(n.nodeId)),
      swarmIds: Array.isArray(n.swarmIds) ? n.swarmIds : [],
      inActiveSwarm: n.isSelf ? true : (n.inActiveSwarm !== false),
      platform: n.platform || '',
      isMobile,
      routeType: n.routeType || (n.isSelf ? 'self' : ''),
      activeModel: n.activeModel || n.ollama?.loadedModels?.[0]?.name || '',
      models: (n.ollama?.models || []).map((om) => om.name).filter(Boolean),
      ollamaAvailable: Boolean(n.ollama?.available),
      rdpAvailable: Boolean(n.rdp?.available),
      rustdeskInstalled: Boolean(n.rustdesk?.installed),
      rustdeskId: n.rustdesk?.id || n.rustdeskId || '',
      crossdeskInstalled: Boolean(n.crossdesk?.installed),
      crossdeskId: n.crossdesk?.id || n.crossdeskId || '',
      cpuPct,
      cpuCores,
      cpuTemp,
      ramUsed,
      ramTotal,
      ramPct,
      gpuName,
      gpuCount,
      gpusList,
      gpuUtil,
      gpuTemp,
      vramUsed,
      vramTotal,
      vramPct,
      primaryDisk,
      extraDrives: (disk?.drives || []).filter((d) => !primaryDisk || d.mount !== primaryDisk.mount),
      uptimeSec,
      battery,
      activeMultiBootSibling: n.activeMultiBootSibling || null,
      aiServices: getMachineAiServices(n),
      _rawNode: n
    };
  });

  const viewerNode = getViewerNode(normalized);
  const viewerId = viewerNode?.nodeId || meshData?.selfNodeId || '';
  const viewerName = viewerNode?.nodeName || getSelfNodeName();
  const viewerNameEsc = escapeHtml(viewerName);
  const safeViewerIdJs = escapeJsAttr(viewerId);
  const safeViewerNameJs = escapeJsAttr(viewerName);
  const viewerIsHub = Boolean(viewerNode?.isSelf);
  const localPerms = (localBrowserOwnPin?.nodeId === viewerId && Array.isArray(localBrowserOwnPin?.permissions))
    ? localBrowserOwnPin.permissions
    : [];

  const swarmHostId = getSwarmHostNodeId();
  const fp = JSON.stringify({
    activeSlotNum,
    viewerId,
    swarmHostId,
    localPerms,
    activeSwarm: getActiveSwarmIdUi(),
    showAll: showAllSwarmNodes,
    swarmNames: getSwarmsList().map((s) => `${s.swarmId}:${s.name}`),
    normalized
  });
  if (fp === lastHomeGridFp) return;
  lastHomeGridFp = fp;

  if (normalized.length === 0) {
    grid.innerHTML = '<p class="muted">Chưa có máy nào được liên kết.</p>';
    return;
  }

  grid.innerHTML = normalized.map((m) => {
    const osIcon = m.isMobile ? '📱' : (m.platform === 'linux' ? '🐧' : m.platform === 'darwin' ? '🍎' : '🪟');
    const statusPill = !m.online
      ? (m.activeMultiBootSibling
        ? `<span class="pill pill-idle" title="Cùng máy vật lý đang chạy ${escapeHtml(m.activeMultiBootSibling.nodeName)}">🔀 Multi-Boot (${escapeHtml(m.activeMultiBootSibling.nodeName)})</span>`
        : '<span class="pill pill-off">⚫ Offline</span>')
      : m.busy
      ? '<span class="pill pill-busy">🟡 Đang chạy tác vụ</span>'
      : '<span class="pill pill-ok">🟢 Online</span>';

    const cpuValText = m.online
      ? `${m.cpuPct != null ? `${m.cpuPct}%` : '—'}${m.cpuCores ? ` • ${m.cpuCores} luồng` : ''}`
      : 'Offline';
    const cpuTempBadge = m.cpuTemp != null
      ? `<span class="hmc-temp ${homeTempClass(m.cpuTemp)}">🌡️ ${m.cpuTemp}°C</span>`
      : '';

    const ramValText = m.ramTotal > 0
      ? `${m.ramUsed}/${m.ramTotal} GB (${m.ramPct}%)`
      : '—';

    const gpuShort = shortGpuName(m.gpuName);
    const gpuValText = m.vramTotal > 0
      ? `${m.gpuCount > 1 ? `(${m.gpuCount} VGA) ` : ''}${escapeHtml(gpuShort)}${m.gpuUtil != null ? ` • ${m.gpuUtil}%` : ''} • ${m.vramUsed}/${m.vramTotal} GB`
      : escapeHtml(gpuShort);
    const gpuTempBadge = m.gpuTemp != null
      ? `<span class="hmc-temp ${homeTempClass(m.gpuTemp)}">🌡️ ${m.gpuTemp}°C</span>`
      : '';
    const multiGpuDetailHtml = m.gpusList && m.gpusList.length > 1
      ? `<div class="muted" style="font-size:0.72rem;margin-top:3px;line-height:1.35;">${m.gpusList.map((g) => {
          const gName = shortGpuName(g.name || 'GPU');
          const cap = g.vramTotalGb ?? g.vramGb ?? 0;
          const used = g.vramUsedGb != null ? `${g.vramUsedGb}/${cap} GB` : `${cap} GB`;
          const util = g.utilPercent != null ? ` • ${g.utilPercent}%` : '';
          const temp = g.tempC != null ? ` • ${g.tempC}°C` : '';
          return `#${g.index ?? 0}: ${escapeHtml(gName)} (${used}${util}${temp})`;
        }).join('<br/>')}</div>`
      : '';

    const diskValText = m.primaryDisk
      ? `${escapeHtml(m.primaryDisk.mount)} <strong>${m.primaryDisk.freeGb} GB trống</strong> / ${m.primaryDisk.totalGb} GB`
      : (m.isMobile ? 'Thiết bị di động' : 'Đang cập nhật...');
    const diskUsedPct = m.primaryDisk ? m.primaryDisk.usedPercent : 0;

    const isViewerCard = Boolean(viewerId && m.nodeId === viewerId);
    const hasLocalPerms = Boolean(localBrowserOwnPin?.nodeId === viewerId && Array.isArray(localBrowserOwnPin?.permissions));
    const localPermEntry = localPerms.find((p) => p.nodeId === m.nodeId);
    const xCanControlV = viewerIsHub
      ? m.allowsInboundControl
      : (localPermEntry
        ? Boolean(localPermEntry.allowed)
        : (m.isSelf ? Boolean(viewerNode?.canControl) : (hasLocalPerms ? false : null)));
    const vCanControlX = viewerIsHub
      ? m.canControl
      : (m.isSelf ? Boolean(viewerNode?.allowsInboundControl) : null);

    const tags = [];
    if (m.nodeId === swarmHostId) {
      tags.push(`<span class="tag tag-blue">👑 ${escapeHtml(m.nodeName)} (Host)</span>`);
    }
    if (!isViewerCard && !m.isSelf && activeSlotNum && m.slot === activeSlotNum) {
      tags.push(`<span class="tag tag-blue">🎯 Cổng /${m.slot} (${escapeHtml(m.nodeName)})</span>`);
    }
    if (m.version) {
      if (m.versionOutdated) {
        tags.push(`<span class="tag tag-warn" title="Máy này đang chạy TunLink v${escapeHtml(m.version)}, cũ hơn Hub v${escapeHtml(meshData?.version || '')}">⚠️ v${escapeHtml(m.version)} (cũ)</span>`);
      } else {
        tags.push(`<span class="tag">🏷️ v${escapeHtml(m.version)}</span>`);
      }
    }
    if (!isViewerCard && m.deviceType !== 'browser') {
      if (m.online) {
        tags.push(m.routeType === 'lan' ? '<span class="tag">🏠 LAN</span>' : '<span class="tag">🌐 Internet</span>');
      }
      if (vCanControlX === true) {
        tags.push(`<span class="tag tag-ok">🎮 ${viewerNameEsc} ĐK được</span>`);
      } else if (vCanControlX === false) {
        tags.push(`<span class="tag tag-lock">🔒 Cần PIN ${escapeHtml(m.nodeName)}</span>`);
      }
      if (xCanControlV === true) {
        tags.push(`<span class="tag tag-ok">🤝 ${escapeHtml(m.nodeName)} được ĐK ${viewerNameEsc}</span>`);
      } else if (xCanControlV === false) {
        tags.push(`<span class="tag">🛡️ Chưa ĐK ${viewerNameEsc}</span>`);
      }
    }
    if (m.ollamaAvailable && m.activeModel) {
      tags.push(`<span class="tag">🧠 ${escapeHtml(m.activeModel)}</span>`);
    }
    if (m.rustdeskInstalled || m.rustdeskId) {
      tags.push(`<span class="tag">🦀 RustDesk${m.rustdeskId ? `: ${escapeHtml(m.rustdeskId)}` : ''}</span>`);
    }
    if (m.crossdeskInstalled || m.crossdeskId) {
      tags.push(`<span class="tag">💠 CrossDesk${m.crossdeskId ? `: ${escapeHtml(m.crossdeskId)}` : ''}</span>`);
    }
    if (m.rdpAvailable) {
      tags.push('<span class="tag">⚡ RDP Sẵn sàng</span>');
    }
    if (m.uptimeSec > 0 && m.online) {
      tags.push(`<span class="tag">⏱️ ${escapeHtml(formatUptime(m.uptimeSec))}</span>`);
    }
    if (m.battery) {
      tags.push(`<span class="tag">🔋 ${m.battery.percent}%</span>`);
    }
    if (m.extraDrives.length > 0) {
      const otherText = m.extraDrives.slice(0, 2).map((d) => `${d.mount} ${d.freeGb}GB trống`).join(' • ');
      tags.push(`<span class="tag">💾 ${escapeHtml(otherText)}</span>`);
    }
    const isOtherSwarmTile = multiSwarmActive && !m.isSelf && m.inActiveSwarm === false;
    if (isOtherSwarmTile) {
      tags.push('<span class="tag tag-other-swarm">Swarm khác</span>');
    }
    const tileSwarmBadges = renderNodeSwarmBadges(m);
    if (tileSwarmBadges) {
      tags.push(tileSwarmBadges);
    }

    const safeNodeIdJs = escapeJsAttr(m.nodeId);
    const safeNodeNameJs = escapeJsAttr(m.nodeName);
    const peerNameEsc = escapeHtml(m.nodeName);

    const modelQuickBarHtml = (m.online && m.ollamaAvailable && (m.models || []).length > 0)
      ? `<div class="hmc-model-row" onclick="event.stopPropagation()">
          <span class="hmc-model-lbl">🧠 Model AI:</span>
          <select class="hmc-model-select" aria-label="Đổi nhanh model AI trên ${peerNameEsc}" title="Đổi ngay mô hình Ollama (1 chạm)" onchange="switchNodeModel('${safeNodeIdJs}', this.value, { selectEl: this, syncLeadAi: ${Boolean(m.isSelf || m.nodeId === meshData?.swarm?.leadAi?.nodeId)} })">
            ${(m.models || []).map((mod) => `<option value="${escapeHtml(mod)}" ${mod === m.activeModel ? 'selected' : ''}>${escapeHtml(mod)}</option>`).join('')}
          </select>
        </div>`
      : '';

    const remoteQuickBarHtml = (m.online && !isViewerCard && m.deviceType !== 'browser')
      ? `<div class="hmc-remote-row" onclick="event.stopPropagation()">
          <button type="button" class="btn btn-primary btn-xs" onclick="openRemoteDesktop('${safeNodeIdJs}', '${safeNodeNameJs}')">🖥️ Remote Web</button>
          ${!m.isMobile ? `<button type="button" class="btn btn-accent btn-xs" onclick="openRdpModal('${safeNodeIdJs}')" title="${m.rdpAvailable ? 'RDP sẵn sàng (60 FPS)' : 'Kết nối RDP / tải file .rdp'}">⚡ RDP</button>` : ''}
          ${!m.isMobile ? `<button type="button" class="btn btn-secondary btn-xs" onclick="launchRustDeskPeer('${safeNodeIdJs}', '${safeNodeNameJs}')" title="${m.rustdeskId ? `RustDesk ID: ${escapeHtml(m.rustdeskId)}` : 'Mở RustDesk'}">🦀 RustDesk</button>` : ''}
          ${!m.isMobile ? `<button type="button" class="btn btn-secondary btn-xs" onclick="openCrossDeskModal('${safeNodeIdJs}', '${safeNodeNameJs}')" title="${m.crossdeskId ? `CrossDesk ID: ${escapeHtml(m.crossdeskId)}` : 'Mở CrossDesk'}">💠 CrossDesk</button>` : ''}
        </div>`
      : '';

    const localUpdateBarHtml = (isViewerCard && m.versionOutdated && m.hasLocalUpdateBridge)
      ? `<div class="hmc-update-bar" onclick="event.stopPropagation()">
          <span class="hmc-update-note">⚠️ Máy này đang chạy <strong>v${escapeHtml(m.version)}</strong> (Hub: v${escapeHtml(meshData?.version || '')})</span>
          <button type="button" class="btn btn-accent btn-xs" onclick="updateLocalViewerMachineNow(this)">⬆️ Cập nhật máy này</button>
        </div>`
      : '';

    const pinBarHtml = isViewerCard
      ? (m.ownPin
        ? `<div class="hmc-pin-bar" onclick="event.stopPropagation()">
            <div class="hmc-pin-left">
              <span>🔐 PIN ${peerNameEsc}:</span>
              <code class="hmc-pin-code">${m.pinRevealed ? escapeHtml(m.ownPin) : '•••-•••'}</code>
            </div>
            <div class="hmc-pin-actions">
              <button type="button" class="btn btn-ghost btn-xs" onclick="toggleHomeCardPin('${safeNodeIdJs}')">${m.pinRevealed ? '🙈 Ẩn' : '👁️ Hiện'}</button>
              <button type="button" class="btn btn-secondary btn-xs" onclick="copyHomeCardPin('${safeNodeIdJs}')">📋</button>
              <button type="button" class="btn btn-ghost btn-xs" onclick="rotateHomeCardPin('${safeNodeIdJs}', '${safeNodeNameJs}')">🔄</button>
            </div>
          </div>`
        : (!viewerIsHub
          ? `<div class="hmc-pin-bar" onclick="event.stopPropagation()">
              <div class="hmc-pin-left">
                <span>🔐 PIN ${peerNameEsc}:</span>
                <code class="hmc-pin-code">•••-•••</code>
              </div>
              <div class="hmc-pin-actions">
                <button type="button" class="btn btn-secondary btn-xs" onclick="openLocalPinPopup('${safeNodeIdJs}')">👁️ Xem PIN ${peerNameEsc}</button>
              </div>
            </div>`
          : ''))
      : '';

    let aclBarHtml = '';
    if (!isViewerCard && m.deviceType !== 'browser') {
      let row1Html = '';
      let row2Html = '';

      if (viewerIsHub) {
        if (m.allowsInboundControl) {
          row1Html = `<div class="hmc-acl-row">
              <span class="hmc-acl-label">🤝 <strong>${peerNameEsc}</strong> được ĐK ${viewerNameEsc}</span>
              <button type="button" class="btn btn-warn-xs btn-xs" onclick="revokeInboundControlQuick('${safeNodeIdJs}', '${safeNodeNameJs}')">🔒 Thu hồi</button>
            </div>`;
        } else {
          const btnLbl = viewerNode?.ownPin ? `✅ Cấp quyền cho ${peerNameEsc}` : `🔑 Nhập PIN ${viewerNameEsc}`;
          row1Html = `<div class="hmc-acl-row">
              <span class="hmc-acl-label">🛡️ <strong>${peerNameEsc}</strong> chưa ĐK ${viewerNameEsc}</span>
              <button type="button" class="btn btn-accent btn-xs" onclick="grantInboundControlQuick('${safeNodeIdJs}', '${safeNodeNameJs}')">${btnLbl}</button>
            </div>`;
        }

        if (!m.online) {
          row2Html = `<div class="hmc-acl-row"><span class="hmc-acl-label">⚫ <strong>${peerNameEsc}</strong> đang Offline</span></div>`;
        } else if (m.canControl) {
          row2Html = `<div class="hmc-acl-row">
              <span class="hmc-acl-label">🎮 <strong>${viewerNameEsc}</strong> đang ĐK ${peerNameEsc}</span>
              <button type="button" class="btn btn-ghost btn-xs" onclick="relinquishOutboundControl('${safeNodeIdJs}', '${safeNodeNameJs}')">🔒 Bỏ quyền</button>
            </div>`;
        } else {
          row2Html = `<div class="hmc-acl-row">
              <span class="hmc-acl-label">🔒 <strong>${viewerNameEsc}</strong> chưa mở ĐK ${peerNameEsc}</span>
              <button type="button" class="btn btn-primary btn-xs" onclick="unlockRemoteControlWithPin('${safeNodeIdJs}', '${safeNodeNameJs}')">🔑 Nhập PIN ${peerNameEsc}</button>
            </div>`;
        }
      } else {
        if (xCanControlV === true) {
          row1Html = `<div class="hmc-acl-row">
              <span class="hmc-acl-label">🤝 <strong>${peerNameEsc}</strong> được ĐK ${viewerNameEsc}</span>
              <button type="button" class="btn btn-warn-xs btn-xs" onclick="revokeHubControlOnLocalAgent('${safeViewerIdJs}', '${safeNodeIdJs}', '${safeNodeNameJs}')">🔒 Thu hồi</button>
            </div>`;
        } else if (xCanControlV === false) {
          row1Html = `<div class="hmc-acl-row">
              <span class="hmc-acl-label">🛡️ <strong>${peerNameEsc}</strong> chưa ĐK ${viewerNameEsc}</span>
              <button type="button" class="btn btn-accent btn-xs" onclick="grantHubControlOnLocalAgent('${safeViewerIdJs}', '${safeNodeIdJs}', '${safeNodeNameJs}')">✅ Cấp quyền cho ${peerNameEsc}</button>
            </div>`;
        } else {
          row1Html = `<div class="hmc-acl-row">
              <span class="hmc-acl-label">🛡️ Quyền <strong>${peerNameEsc}</strong> ĐK ${viewerNameEsc}</span>
              <div class="btn-group">
                <button type="button" class="btn btn-accent btn-xs" onclick="grantHubControlOnLocalAgent('${safeViewerIdJs}', '${safeNodeIdJs}', '${safeNodeNameJs}')">✅ Cấp quyền cho ${peerNameEsc}</button>
                <button type="button" class="btn btn-ghost btn-xs" onclick="revokeHubControlOnLocalAgent('${safeViewerIdJs}', '${safeNodeIdJs}', '${safeNodeNameJs}')">🔒 Thu hồi</button>
              </div>
            </div>`;
        }

        if (m.isSelf) {
          if (vCanControlX === true) {
            row2Html = `<div class="hmc-acl-row">
                <span class="hmc-acl-label">🎮 <strong>${viewerNameEsc}</strong> được ĐK ${peerNameEsc}</span>
                <button type="button" class="btn btn-ghost btn-xs" onclick="revokeInboundControlQuick('${safeViewerIdJs}', '${safeViewerNameJs}')">🔒 Bỏ quyền</button>
              </div>`;
          } else {
            row2Html = `<div class="hmc-acl-row">
                <span class="hmc-acl-label">🔒 <strong>${viewerNameEsc}</strong> chưa mở ĐK ${peerNameEsc}</span>
                <button type="button" class="btn btn-primary btn-xs" onclick="grantInboundControlQuick('${safeViewerIdJs}', '${safeViewerNameJs}')">🔑 Nhập PIN ${peerNameEsc}</button>
              </div>`;
          }
        } else if (!m.online) {
          row2Html = `<div class="hmc-acl-row"><span class="hmc-acl-label">⚫ <strong>${peerNameEsc}</strong> đang Offline</span></div>`;
        } else {
          row2Html = `<div class="hmc-acl-row"><span class="hmc-acl-label">🌐 <strong>${viewerNameEsc}</strong> → ${peerNameEsc}: cấp quyền tại ${peerNameEsc}</span></div>`;
        }
      }

      aclBarHtml = `<div class="hmc-acl-bar" onclick="event.stopPropagation()">${row1Html}${row2Html}</div>`;
    }

    const cardCls = ['home-machine-card', isViewerCard ? 'is-current-machine' : '', !m.online ? 'is-offline' : '', m.busy ? 'is-busy' : '', isOtherSwarmTile ? 'is-other-swarm' : ''].filter(Boolean).join(' ');
    const aiStackHtml = renderMachineAiStackHtml(m._rawNode || m);
    return `
      <div class="${cardCls}" data-home-node-id="${escapeHtml(m.nodeId)}" role="button" tabindex="0" title="Bấm để Điều khiển & Remote ${escapeHtml(m.nodeName)}">
        ${isViewerCard ? '<div class="hmc-viewer-banner"><span class="hmc-viewer-dot"></span><span>Máy đang dùng</span></div>' : ''}
        <div class="hmc-top">
          <div class="hmc-title-wrap">
            <span class="hmc-icon">${osIcon}</span>
            <div style="min-width:0;">
              <div class="hmc-name">${escapeHtml(m.nodeName)}</div>
              ${m.defaultName && m.defaultName.toLowerCase() !== m.nodeName.toLowerCase() ? `<div class="hmc-default-name">${escapeHtml(m.defaultName)}</div>` : ''}
              <div class="hmc-sub">${m.isMobile ? 'Android Mobile' : escapeHtml(m.platform || 'Desktop')}</div>
            </div>
          </div>
          ${statusPill}
        </div>
        ${aiStackHtml}

        <div class="hmc-metrics">
          <div class="hmc-metric">
            <div class="hmc-metric-head">
              <span class="hmc-metric-label">⚡ CPU</span>
              <span class="hmc-metric-val">${cpuValText}${cpuTempBadge}</span>
            </div>
            <div class="hmc-bar"><div class="hmc-bar-fill ${homeBarClass(m.cpuPct)}" style="width:${m.online && m.cpuPct != null ? m.cpuPct : 0}%"></div></div>
          </div>

          <div class="hmc-metric">
            <div class="hmc-metric-head">
              <span class="hmc-metric-label">🧠 RAM</span>
              <span class="hmc-metric-val">${ramValText}</span>
            </div>
            <div class="hmc-bar"><div class="hmc-bar-fill ${homeBarClass(m.ramPct)}" style="width:${m.online ? m.ramPct : 0}%"></div></div>
          </div>

          <div class="hmc-metric">
            <div class="hmc-metric-head">
              <span class="hmc-metric-label">🎮 VGA</span>
              <span class="hmc-metric-val">${gpuValText}${gpuTempBadge}</span>
            </div>
            <div class="hmc-bar"><div class="hmc-bar-fill ${homeBarClass(m.vramPct)}" style="width:${m.online ? m.vramPct : 0}%"></div></div>
            ${multiGpuDetailHtml}
          </div>

          <div class="hmc-metric">
            <div class="hmc-metric-head">
              <span class="hmc-metric-label">💾 Ổ cứng trống</span>
              <span class="hmc-metric-val">${diskValText}</span>
            </div>
            <div class="hmc-bar"><div class="hmc-bar-fill ${homeBarClass(diskUsedPct)}" style="width:${m.primaryDisk ? diskUsedPct : 0}%"></div></div>
          </div>
        </div>

        ${modelQuickBarHtml}
        ${remoteQuickBarHtml}
        ${localUpdateBarHtml}
        ${pinBarHtml}
        ${aclBarHtml}

        <div class="hmc-foot">
          <div class="hmc-tags">${tags.join('')}</div>
          <span class="hmc-cta">${(isViewerCard || isConfirmedPhysicalLocalNode(m.nodeId)) ? (isViewerCard ? '🎮 Điều khiển máy này →' : '🎮 Điều khiển &amp; Remote →') : (!m.isSelf && m.online && !m.canControl ? '🔑 Xin cấp quyền →' : '🎮 Điều khiển &amp; Remote →')}</span>
        </div>
      </div>`;
  }).join('');

  // Keep detail header synced if user is viewing a machine
  if (activeHomeDetailNodeId) {
    updateHomeDetailHeader(activeHomeDetailNodeId);
  }
}

let isRenamingMachine = false;
let renamingNodeId = '';

function openInlineMachineRename(node) {
  if (!node) return;
  const form = document.getElementById('home-rename-form');
  const input = document.getElementById('home-rename-input');
  const renameBtn = document.getElementById('btn-rename-self-machine');
  if (!form || !input) return;
  isRenamingMachine = true;
  renamingNodeId = node.nodeId;
  input.value = String(node.nodeName || '').trim();
  if (renameBtn) renameBtn.classList.add('hidden');
  form.classList.remove('hidden');
  input.focus();
  input.select();
}

function closeInlineMachineRename() {
  isRenamingMachine = false;
  renamingNodeId = '';
  const form = document.getElementById('home-rename-form');
  if (form) form.classList.add('hidden');
  if (activeHomeDetailNodeId) {
    updateHomeDetailHeader(activeHomeDetailNodeId);
  }
}

document.getElementById('btn-home-rename-cancel')?.addEventListener('click', () => {
  closeInlineMachineRename();
});

document.getElementById('home-rename-input')?.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    closeInlineMachineRename();
  }
});

document.getElementById('home-rename-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('home-rename-input');
  const saveBtn = document.getElementById('btn-home-rename-save');
  const cleanName = String(input?.value || '').trim();
  if (!cleanName) return showToast('⚠️ Tên máy không được để trống.');
  if (cleanName.length > 60) return showToast('⚠️ Tên máy tối đa 60 ký tự.');

  const origText = saveBtn ? saveBtn.textContent : '';
  if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '⏳...'; }

  try {
    const targetId = renamingNodeId || activeHomeDetailNodeId || getFocusedSlotNode()?.nodeId || meshData?.selfNodeId;
    let res;
    if (targetId && targetId !== meshData?.selfNodeId) {
      const localBase = await ensureLocalAgentBaseUrlForNode(targetId);
      if (localBase) {
        try {
          res = await fetch(`${localBase}/api/config`, {
            method: 'POST',
            mode: 'cors',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ nodeName: cleanName })
          });
          if (res.status === 401 || res.status === 403 || res.status === 404) res = null;
        } catch {
          res = null;
        }
      }
    }
    if (!res) {
      res = await slotApiFetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodeName: cleanName })
      });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return showToast(`❌ ${data.error || 'Không đổi được tên máy.'}`);
    }
    const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === targetId);
    if (targetNode) targetNode.nodeName = cleanName;
    const settingsInput = document.getElementById('input-node-name');
    if (settingsInput) settingsInput.value = '';
    lastHomeGridFp = '';
    focusedSlotSettings = null;
    isRenamingMachine = false;
    renamingNodeId = '';
    document.getElementById('home-rename-form')?.classList.add('hidden');
    if (targetId && targetId !== meshData?.selfNodeId) {
      await fetch('/api/mesh/sync', { method: 'POST' }).catch(() => {});
    }
    await fetchMesh();
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
    showToast(`✅ Đã đổi tên máy thành "${cleanName}"!`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = origText; }
  }
});

window.grantInboundControlQuick = async function (nodeId, nodeName = '') {
  try {
    const targetHostId = meshData?.selfNodeId;
    const targetHostName = getSelfNodeName() || targetHostId;
    const res = await postGrantControlAcl(targetHostId, targetHostName, nodeId, nodeName, false);
    if (!res) return;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return showToast(`❌ ${data.error || 'Không cấp được quyền điều khiển.'}`);
    showToast(`✅ Đã cấp quyền cho ${nodeName || nodeId} điều khiển ${targetHostName}!`);
    focusedSlotSettings = null;
    lastControlAclFp = '';
    lastHomeGridFp = '';
    await fetchMesh();
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.revokeInboundControlQuick = async function (nodeId, nodeName = '') {
  try {
    const targetHostName = getSelfNodeName() || 'Hub';
    const res = await fetch('/api/control-acl/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return showToast(`❌ ${data.error || 'Không thu hồi được quyền điều khiển.'}`);
    showToast(`🔒 Đã thu hồi quyền điều khiển của ${nodeName || nodeId} trên ${targetHostName}.`);
    focusedSlotSettings = null;
    lastControlAclFp = '';
    lastHomeGridFp = '';
    await fetchMesh();
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.relinquishOutboundControl = async function (nodeId, nodeName = '') {
  const selfName = getSelfNodeName();
  if (!confirm(`Thu hồi (bỏ) quyền của ${selfName} đang điều khiển "${nodeName || nodeId}"? Sau này muốn điều khiển lại sẽ cần nhập Mã PIN của "${nodeName || nodeId}".`)) {
    return;
  }
  try {
    const res = await fetch('/api/mesh/control-acl/relinquish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: nodeId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      return showToast(`❌ ${data.error || 'Không thu hồi được quyền điều khiển.'}`);
    }
    showToast(`🔒 Đã bỏ quyền ${selfName} điều khiển đối với ${nodeName || nodeId}.`);
    lastHomeGridFp = '';
    await fetchMesh();
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.unlockRemoteControlWithPin = function (nodeId, nodeName = '') {
  openPairKeypadModal('control-unlock', {
    targetNodeId: nodeId,
    targetNodeName: nodeName,
    onUnlocked: () => {
      lastHomeGridFp = '';
      loadTelemetry();
      loadMachineSetupPanel(nodeId);
      if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
    }
  });
};

function updateHomeDetailHeader(nodeId) {
  const nodes = meshData?.nodes || [];
  const node = nodes.find((n) => n.nodeId === nodeId);
  const titleEl = document.getElementById('home-detail-title');
  const defNameEl = document.getElementById('home-detail-default-name');
  const statusEl = document.getElementById('home-detail-status');
  const renameBtn = document.getElementById('btn-rename-self-machine');
  const renameForm = document.getElementById('home-rename-form');
  const relBox = document.getElementById('control-acl-relation-box');
  const accessBanner = document.getElementById('control-access-banner');
  if (!node) return;

  const isMobile = node.platform === 'android' || node.deviceType === 'mobile';
  const osIcon = isMobile ? '📱' : (node.platform === 'linux' ? '🐧' : node.platform === 'darwin' ? '🍎' : '🪟');
  if (titleEl) titleEl.textContent = `${osIcon} ${node.nodeName}`;
  if (defNameEl) {
    const showDef = Boolean(node.defaultName && node.defaultName.toLowerCase() !== String(node.nodeName || '').toLowerCase());
    defNameEl.textContent = showDef ? `Tên mặc định: ${node.defaultName}` : '';
    defNameEl.classList.toggle('hidden', !showDef);
  }
  const detailAiStackEl = document.getElementById('home-detail-ai-stack');
  if (detailAiStackEl) {
    const stackHtml = renderMachineAiStackHtml(node, { compact: false });
    detailAiStackEl.innerHTML = stackHtml;
    detailAiStackEl.classList.toggle('hidden', !stackHtml);
  }
  const engineBarEl = document.getElementById('home-detail-engine-bar');
  if (engineBarEl) {
    const showEngineBar = Boolean(!isMobile && node.deviceType !== 'browser' && node.online);
    engineBarEl.classList.toggle('hidden', !showEngineBar);
    if (showEngineBar) {
      const prefEngine = String(node.preferredLocalEngine || 'auto').toLowerCase();
      const ollamaRunning = Boolean(node.ollama?.available);
      const ollamaInstalled = Boolean(node.ollama?.installed || ollamaRunning || (node.ollama?.models || []).length > 0);
      const strataRunning = Boolean(node.strata?.available);
      const strataInstalled = Boolean(node.strata?.installed || strataRunning || node.strata?.starting);
      const basaltRunning = Boolean(node.basalt?.available);
      const basaltInstalled = Boolean(node.basalt?.installed || basaltRunning || node.basalt?.starting);
      const rec = computeClientLocalAiRecommendation(node);

      const recBannerEl = document.getElementById('home-detail-engine-rec');
      if (recBannerEl) {
        recBannerEl.classList.toggle('hidden', !rec?.summary);
        recBannerEl.classList.toggle('is-blackwell', Boolean(rec?.basaltCompatible));
        recBannerEl.innerHTML = rec?.summary
          ? `<span>💡 <strong>Khuyến nghị phần cứng:</strong> ${escapeHtml(rec.summary)}</span>`
          : '';
      }

      const switchBtns = engineBarEl.querySelectorAll('.engine-switch-btn[data-local-engine]');
      const syncLead = Boolean(node.isSelf || node.nodeId === meshData?.swarm?.leadAi?.nodeId);
      const baseBtnLabels = {
        ollama: '🦙 Ollama (:11434)',
        strata: '⚡ Strata (:11435)',
        basalt: '🪨 Basalt (:11436)',
        none: '⛔ Tắt Local AI',
        auto: '🤖 Tự động'
      };
      switchBtns.forEach((btn) => {
        const engVal = btn.dataset.localEngine;
        btn.classList.toggle('active', engVal === prefEngine);
        const recInfo = rec?.engines?.[engVal];
        let tagHtml = '';
        if (rec?.recommended === engVal) {
          tagHtml = ' <span class="engine-rec-tag">★ Khuyên dùng</span>';
        } else if (engVal === 'basalt' && rec && !rec.basaltCompatible) {
          tagHtml = ' <span class="engine-rec-tag is-warn">RTX 50</span>';
        }
        if (baseBtnLabels[engVal]) {
          btn.innerHTML = `${escapeHtml(baseBtnLabels[engVal])}${tagHtml}`;
        }
        if (recInfo?.reason) btn.title = recInfo.reason;
        btn.onclick = () => {
          if (engVal === 'strata' && !strataRunning && !strataInstalled) {
            if (confirm('⚡ Máy này chưa cài Strata AI (:11435). Bạn muốn cài đặt Strata ngay bây giờ?')) {
              window.installStrataOnNode(node.nodeId, document.getElementById('btn-detail-install-strata'));
            }
            return;
          }
          if (engVal === 'basalt' && !basaltRunning && !basaltInstalled) {
            const msg = rec?.basaltCompatible
              ? '🪨 Máy này có GPU Blackwell nhưng chưa cài Basalt AI (:11436). Bấm OK để tải & cài Basalt ngay!'
              : '🪨 Máy này chưa cài Basalt AI (:11436) và KHÔNG dùng GPU NVIDIA Blackwell (RTX 50-series).\nBạn vẫn muốn cài Basalt?';
            if (confirm(msg)) {
              window.installBasaltOnNode(node.nodeId, document.getElementById('btn-detail-install-basalt'));
            }
            return;
          }
          window.setNodeLocalEngine(node.nodeId, engVal, {
            manageRuntime: true,
            syncLeadAi: syncLead
          });
        };
      });

      const swapBtn = document.getElementById('btn-detail-swap-engine');
      if (swapBtn) {
        const installedChoices = ['ollama'];
        if (strataInstalled) installedChoices.push('strata');
        if (basaltInstalled) installedChoices.push('basalt');
        const curActive = basaltRunning ? 'basalt' : (strataRunning ? 'strata' : (ollamaRunning ? 'ollama' : prefEngine));
        const curIdx = installedChoices.indexOf(curActive);
        const nextEngine = installedChoices.length > 1
          ? installedChoices[(curIdx + 1) % installedChoices.length]
          : (strataInstalled ? 'strata' : (basaltInstalled ? 'basalt' : 'strata'));
        const nextLabel = nextEngine === 'basalt' ? 'Basalt' : nextEngine === 'strata' ? 'Strata' : 'Ollama';
        swapBtn.textContent = `⇄ Đổi sang ${nextLabel}`;
        swapBtn.onclick = () => {
          if (nextEngine === 'strata' && !strataInstalled) {
            showToast('⚡ Máy này chưa cài Strata — bấm "⚡ Cài Strata AI (:11435)" ngay bên cạnh để cài trước!');
            return;
          }
          window.setNodeLocalEngine(node.nodeId, nextEngine, {
            manageRuntime: true,
            syncLeadAi: syncLead
          });
        };
      }

      const ollamaBtn = document.getElementById('btn-detail-install-ollama');
      if (ollamaBtn) {
        if (!ollamaInstalled) {
          ollamaBtn.classList.remove('hidden');
          ollamaBtn.textContent = '🦙 Cài Ollama (:11434)';
          ollamaBtn.className = 'btn btn-accent btn-xs';
          ollamaBtn.disabled = false;
          ollamaBtn.onclick = () => window.installOllamaOnNode(node.nodeId, ollamaBtn);
        } else {
          ollamaBtn.classList.add('hidden');
          ollamaBtn.onclick = null;
        }
      }

      const strataBtn = document.getElementById('btn-detail-install-strata');
      if (strataBtn) {
        if (strataRunning) {
          strataBtn.classList.remove('hidden');
          strataBtn.textContent = '🛑 Tắt riêng Strata';
          strataBtn.className = 'btn btn-warn-xs btn-xs';
          strataBtn.disabled = false;
          strataBtn.title = `Strata AI đang chạy tại ${node.strata?.baseUrl || ':11435'} — bấm để dừng và tắt tự khởi động cùng máy`;
          strataBtn.onclick = () => window.stopStrataOnNode(node.nodeId, strataBtn);
        } else if (node.strata?.starting) {
          strataBtn.classList.remove('hidden');
          strataBtn.textContent = '🛑 Dừng Strata đang nạp';
          strataBtn.className = 'btn btn-warn-xs btn-xs';
          strataBtn.disabled = false;
          strataBtn.title = `${node.strata.statusDetail || 'Strata đang tải hoặc nạp model trên nền (:11435)'} — bấm để hủy & tắt tự khởi động`;
          strataBtn.onclick = () => window.stopStrataOnNode(node.nodeId, strataBtn);
        } else if (!strataInstalled) {
          strataBtn.classList.remove('hidden');
          strataBtn.textContent = '⚡ Cài Strata AI (:11435)';
          strataBtn.className = 'btn btn-accent btn-xs';
          strataBtn.disabled = false;
          strataBtn.title = 'Cài đặt Strata AI (:11435 --access lan) trên máy này';
          strataBtn.onclick = () => window.installStrataOnNode(node.nodeId, strataBtn);
        } else {
          strataBtn.classList.add('hidden');
          strataBtn.onclick = null;
        }
      }

      const basaltBtn = document.getElementById('btn-detail-install-basalt');
      if (basaltBtn) {
        if (basaltRunning) {
          basaltBtn.classList.remove('hidden');
          basaltBtn.textContent = '🛑 Tắt riêng Basalt';
          basaltBtn.className = 'btn btn-warn-xs btn-xs';
          basaltBtn.disabled = false;
          basaltBtn.title = `Basalt AI đang chạy tại ${node.basalt?.baseUrl || ':11436'} — bấm để dừng và tắt tự khởi động`;
          basaltBtn.onclick = () => window.stopBasaltOnNode(node.nodeId, basaltBtn);
        } else if (node.basalt?.starting) {
          basaltBtn.classList.remove('hidden');
          basaltBtn.textContent = '🛑 Dừng Basalt đang bật';
          basaltBtn.className = 'btn btn-warn-xs btn-xs';
          basaltBtn.disabled = false;
          basaltBtn.onclick = () => window.stopBasaltOnNode(node.nodeId, basaltBtn);
        } else if (!basaltInstalled) {
          basaltBtn.classList.remove('hidden');
          basaltBtn.textContent = rec?.basaltCompatible ? '🪨 Cài Basalt AI (:11436)' : '🪨 Cài Basalt (RTX 50)';
          basaltBtn.className = rec?.basaltCompatible ? 'btn btn-accent btn-xs' : 'btn btn-ghost btn-xs';
          basaltBtn.disabled = false;
          basaltBtn.title = 'Tải & cài đặt Basalt AI (:11436 • NVIDIA Blackwell NVFP4) lên máy này';
          basaltBtn.onclick = () => window.installBasaltOnNode(node.nodeId, basaltBtn);
        } else {
          basaltBtn.classList.add('hidden');
          basaltBtn.onclick = null;
        }
      }

      const activeList = [
        ollamaRunning ? 'Ollama' : '',
        (strataRunning || node.strata?.starting) ? 'Strata' : '',
        (basaltRunning || node.basalt?.starting) ? 'Basalt' : ''
      ].filter(Boolean);
      const bothRunning = activeList.length > 1;
      const livePillEl = document.getElementById('home-detail-engine-live-pill');
      if (livePillEl) {
        if (bothRunning) {
          livePillEl.textContent = `⚠️ Chạy trùng ${activeList.join(' + ')}!`;
          livePillEl.className = 'pill pill-warn';
        } else if (basaltRunning) {
          livePillEl.textContent = `🪨 Basalt đang chạy${node.basalt?.version ? ` (v${node.basalt.version})` : ''}`;
          livePillEl.className = 'pill pill-ok';
        } else if (node.basalt?.starting) {
          livePillEl.textContent = '⏳ Basalt đang khởi động...';
          livePillEl.className = 'pill pill-busy';
        } else if (strataRunning) {
          livePillEl.textContent = '⚡ Strata đang chạy';
          livePillEl.className = 'pill pill-ok';
        } else if (node.strata?.starting) {
          livePillEl.textContent = '⏳ Strata đang nạp...';
          livePillEl.className = 'pill pill-busy';
        } else if (ollamaRunning) {
          livePillEl.textContent = '🦙 Ollama đang chạy';
          livePillEl.className = 'pill pill-ok';
        } else {
          livePillEl.textContent = '💤 Local AI đang tắt';
          livePillEl.className = 'pill pill-idle';
        }
      }

      const dualWarnEl = document.getElementById('home-detail-dual-engine-warn');
      if (dualWarnEl) {
        dualWarnEl.classList.toggle('hidden', !bothRunning);
        dualWarnEl.textContent = bothRunning ? `⚠️ Đang chạy trùng ${activeList.join(' + ')} — nên chọn 1 động cơ!` : '';
      }

      const emergencyBtn = document.getElementById('btn-detail-emergency-stop');
      if (emergencyBtn) {
        emergencyBtn.onclick = async () => {
          emergencyBtn.disabled = true;
          showToast('🛑 Đang dừng khẩn cấp mọi tác vụ AI & dọn RAM/VRAM...');
          try {
            await window.emergencyStopAndCleanNode(node.nodeId, node.nodeName || '');
          } finally {
            emergencyBtn.disabled = false;
            if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
          }
        };
      }

      const autoSleepBtn = document.getElementById('btn-detail-strata-auto-sleep');
      if (autoSleepBtn) {
        const showAutoSleep = Boolean(strataRunning || node.strata?.starting);
        autoSleepBtn.classList.toggle('hidden', !showAutoSleep);
        if (showAutoSleep) {
          const curMin = Number(node.strataIdleAutoStopMin || 0);
          if (curMin > 0) {
            autoSleepBtn.textContent = `🌙 Tự dọn RAM: BẬT (${curMin}p)`;
            autoSleepBtn.className = 'btn btn-accent btn-xs';
            autoSleepBtn.title = `Đang bật tự dừng Strata & dọn RAM sau ${curMin} phút không có tác vụ. Bấm để chuyển lại chạy 24/24.`;
            autoSleepBtn.onclick = () => window.toggleStrataIdleAutoStop(node.nodeId, 0, autoSleepBtn);
          } else {
            autoSleepBtn.textContent = '😴 Tự dọn RAM khi rảnh (24/24)';
            autoSleepBtn.className = 'btn btn-secondary btn-xs';
            autoSleepBtn.title = 'Đang chạy chế độ 24/24. Bấm để bật tự động dừng Strata & giải phóng RAM/VRAM sau 10 phút rảnh.';
            autoSleepBtn.onclick = () => window.toggleStrataIdleAutoStop(node.nodeId, 10, autoSleepBtn);
          }
        }
      }
      window.TunLinkQuickHelp?.refresh?.();
    }
  }
  if (statusEl) {
    statusEl.classList.remove('hidden', 'pill-ok', 'pill-busy', 'pill-off');
    if (!node.online) {
      statusEl.classList.add('pill-off');
      statusEl.textContent = '⚫ Offline';
    } else if (node.busy) {
      statusEl.classList.add('pill-busy');
      statusEl.textContent = '🟡 Đang bận';
    } else {
      statusEl.classList.add('pill-ok');
      statusEl.textContent = '🟢 Online';
    }
  }

  // Show "✏️ Đổi tên máy" ONLY for the active current machine itself — NEVER for other machines!
  const activeOwnNodeId = getFocusedSlotNode()?.nodeId || meshData?.selfNodeId || '';
  const canRenameThisMachine = Boolean(node.nodeId === activeOwnNodeId || isConfirmedPhysicalLocalNode(node.nodeId));
  if (!canRenameThisMachine && isRenamingMachine) {
    isRenamingMachine = false;
    renamingNodeId = '';
  }
  if (renameForm) {
    renameForm.classList.toggle('hidden', !(canRenameThisMachine && isRenamingMachine));
  }
  if (renameBtn) {
    renameBtn.classList.toggle('hidden', !canRenameThisMachine || isRenamingMachine);
    renameBtn.onclick = canRenameThisMachine ? () => openInlineMachineRename(node) : null;
  }

  const detailModelSel = document.getElementById('home-detail-model-select');
  if (detailModelSel) {
    const models = (node.ollama?.models || []).map((om) => om.name).filter(Boolean);
    if (node.online && node.ollama?.available && models.length > 0) {
      const curActive = node.activeModel || node.ollama?.loadedModels?.[0]?.name || models[0];
      if (document.activeElement !== detailModelSel) {
        detailModelSel.innerHTML = models.map((mod) => `<option value="${escapeHtml(mod)}" ${mod === curActive ? 'selected' : ''}>🧠 ${escapeHtml(mod)}</option>`).join('');
      }
      detailModelSel.dataset.nodeId = node.nodeId;
      detailModelSel.classList.remove('hidden');
      detailModelSel.onchange = () => {
        window.switchNodeModel(node.nodeId, detailModelSel.value, {
          selectEl: detailModelSel,
          syncLeadAi: Boolean(node.isSelf || node.nodeId === meshData?.swarm?.leadAi?.nodeId)
        });
      };
    } else {
      detailModelSel.classList.add('hidden');
      detailModelSel.onchange = null;
    }
  }

  // Keep legacy single-direction banner hidden because 2-way panel handles both directions cleanly
  if (accessBanner) accessBanner.classList.add('hidden');
  renderHomeHostTransferBox(node);
  if (!relBox) return;

  const selfNode = nodes.find((n) => n.isSelf) || {
    nodeId: meshData?.selfNodeId || '',
    nodeName: 'Máy này'
  };
  const selfNameEsc = escapeHtml(selfNode.nodeName || getSelfNodeName());
  const verifiedPin = getVerifiedOwnPinInfo(node.nodeId);
  const pinCode = verifiedPin?.pin || '';
  const pinSafe = escapeHtml(pinCode).replace(/'/g, "\\'");
  const targetEsc = escapeHtml(node.nodeName || node.nodeId);
  const isFocusedPeerSlot = Boolean(!node.isSelf && activeSlotNum && node.slot === activeSlotNum);
  const isLocalAgentNode = Boolean(
    !node.isSelf && (localBrowserAgent?.nodeId === node.nodeId || loginLocalAgent?.nodeId === node.nodeId)
  );
  const isPhysicalPeerHere = Boolean(!node.isSelf && (verifiedPin?.localBaseUrl || isFocusedPeerSlot || isLocalAgentNode || isConfirmedPhysicalLocalNode(node.nodeId)));
  const ownPinBadgeHtml = pinCode
    ? `<div class="btn-group"><span class="pill pill-blue">🔑 Mã PIN ${targetEsc}: <code>${escapeHtml(pinCode)}</code></span><button type="button" class="btn btn-ghost btn-xs" onclick="copyText('${pinSafe}', '📋 Đã copy Mã PIN của ${escapeJsAttr(node.nodeName)}!')">📋 Copy PIN</button></div>`
    : (isPhysicalPeerHere
      ? `<div class="btn-group"><button type="button" class="btn btn-secondary btn-xs" onclick="openLocalPinPopup('${escapeJsAttr(node.nodeId)}')">👁️ Xem PIN ${targetEsc}</button></div>`
      : '');

  if (!node.isSelf) {
    const peerNameEsc = escapeHtml(node.nodeName || node.nodeId);
    const safeId = escapeHtml(node.nodeId).replace(/'/g, "\\'");
    const safeName = escapeHtml(node.nodeName || node.nodeId).replace(/'/g, "\\'");
    const inboundAllowed = Boolean(node.allowsInboundControl);
    const outboundAllowed = Boolean(node.canControl);

    const inboundRow = inboundAllowed
      ? `<div class="acl-rel-row is-allowed">
          <div class="acl-rel-info">
            <span class="acl-rel-dir">${peerNameEsc} → ${selfNameEsc}</span>
            <span class="acl-rel-state">✅ <strong>${peerNameEsc}</strong> đang có quyền điều khiển <strong>${selfNameEsc}</strong></span>
          </div>
          <div class="acl-rel-actions">
            <button type="button" class="btn btn-warn-xs btn-xs" onclick="revokeInboundControlQuick('${safeId}', '${safeName}')">🔒 Thu hồi quyền</button>
          </div>
        </div>`
      : `<div class="acl-rel-row is-locked">
          <div class="acl-rel-info">
            <span class="acl-rel-dir">${peerNameEsc} → ${selfNameEsc}</span>
            <span class="acl-rel-state">🛡️ <strong>${peerNameEsc}</strong> chưa có quyền điều khiển <strong>${selfNameEsc}</strong> (chỉ AI / Inbox)</span>
          </div>
          <div class="acl-rel-actions">
            <button type="button" class="btn btn-accent btn-xs" onclick="grantInboundControlQuick('${safeId}', '${safeName}')">${isPhysicallyOnHostNode(meshData?.selfNodeId) ? `✅ Cấp quyền cho ${peerNameEsc}` : `🔑 Nhập PIN ${selfNameEsc} để cấp quyền`}</button>
          </div>
        </div>`;

    const safeSelfIdAttr = escapeJsAttr(selfNode.nodeId || '');
    const safeSelfNameAttr = escapeJsAttr(selfNode.nodeName || getSelfNodeName());
    const isPhysicalPeerSelf = isPhysicalPeerHere;
    const outboundRow = !node.online
      ? `<div class="acl-rel-row is-offline">
          <div class="acl-rel-info">
            <span class="acl-rel-dir">${selfNameEsc} → ${peerNameEsc}</span>
            <span class="acl-rel-state">⚫ <strong>${peerNameEsc}</strong> hiện đang Offline</span>
          </div>
        </div>`
      : isPhysicalPeerSelf
      ? (outboundAllowed
        ? `<div class="acl-rel-row is-allowed">
            <div class="acl-rel-info">
              <span class="acl-rel-dir">${selfNameEsc} → ${peerNameEsc}</span>
              <span class="acl-rel-state">✅ <strong>${selfNameEsc}</strong> đang có quyền điều khiển máy này (<strong>${peerNameEsc}</strong>)</span>
            </div>
            <div class="acl-rel-actions">
              <button type="button" class="btn btn-warn-xs btn-xs" onclick="revokeHubControlOnLocalAgent('${safeId}', '${safeSelfIdAttr}', '${safeSelfNameAttr}')">🔒 Thu hồi quyền của ${selfNameEsc}</button>
            </div>
          </div>`
        : `<div class="acl-rel-row is-locked">
            <div class="acl-rel-info">
              <span class="acl-rel-dir">${selfNameEsc} → ${peerNameEsc}</span>
              <span class="acl-rel-state">🛡️ Bạn đang ngồi trên <strong>${peerNameEsc}</strong> — thao tác điều khiển trên máy này chạy trực tiếp không cần PIN. Có thể bấm để cấp thêm quyền từ xa cho <strong>${selfNameEsc}</strong></span>
            </div>
            <div class="acl-rel-actions">
              <button type="button" class="btn btn-accent btn-xs" onclick="grantHubControlOnLocalAgent('${safeId}', '${safeSelfIdAttr}', '${safeSelfNameAttr}')">✅ Cấp quyền cho ${selfNameEsc} (không cần PIN)</button>
            </div>
          </div>`)
      : outboundAllowed
      ? `<div class="acl-rel-row is-allowed">
          <div class="acl-rel-info">
            <span class="acl-rel-dir">${selfNameEsc} → ${peerNameEsc}</span>
            <span class="acl-rel-state">✅ <strong>${selfNameEsc}</strong> đang có quyền điều khiển <strong>${peerNameEsc}</strong></span>
          </div>
          <div class="acl-rel-actions">
            <button type="button" class="btn btn-ghost btn-xs" onclick="relinquishOutboundControl('${safeId}', '${safeName}')">🔒 Bỏ quyền điều khiển</button>
          </div>
        </div>`
      : `<div class="acl-rel-row is-locked">
          <div class="acl-rel-info">
            <span class="acl-rel-dir">${selfNameEsc} → ${peerNameEsc}</span>
            <span class="acl-rel-state">🔒 <strong>${selfNameEsc}</strong> chưa có quyền điều khiển <strong>${peerNameEsc}</strong> — nhập Mã PIN của ${peerNameEsc} nếu bạn nhớ</span>
          </div>
          <div class="acl-rel-actions">
            <button type="button" class="btn btn-primary btn-xs" onclick="unlockRemoteControlWithPin('${safeId}', '${safeName}')">🔑 Nhập mã PIN để điều khiển</button>
          </div>
        </div>`;

    const viewerNode = getViewerNode(nodes);
    const viewerIsHub = Boolean(viewerNode?.isSelf);
    let siblingInboundOnViewerRow = '';
    if (!viewerIsHub && viewerNode && node.nodeId !== viewerNode.nodeId && node.deviceType !== 'browser') {
      const viewerId = viewerNode.nodeId || '';
      const viewerName = viewerNode.nodeName || getSelfNodeName();
      const viewerNameEsc = escapeHtml(viewerName);
      const safeViewerIdJs = escapeJsAttr(viewerId);
      const hasLocalPerms = Boolean(localBrowserOwnPin?.nodeId === viewerId && Array.isArray(localBrowserOwnPin?.permissions));
      const localPerms = hasLocalPerms ? localBrowserOwnPin.permissions : [];
      const localPermEntry = localPerms.find((p) => p.nodeId === node.nodeId);
      const xCanControlV = localPermEntry
        ? Boolean(localPermEntry.allowed)
        : (hasLocalPerms ? false : null);

      if (xCanControlV === true) {
        siblingInboundOnViewerRow = `<div class="acl-rel-row is-allowed">
            <div class="acl-rel-info">
              <span class="acl-rel-dir">${peerNameEsc} → ${viewerNameEsc} (Máy này)</span>
              <span class="acl-rel-state">🤝 <strong>${peerNameEsc}</strong> đang có quyền điều khiển <strong>${viewerNameEsc}</strong></span>
            </div>
            <div class="acl-rel-actions">
              <button type="button" class="btn btn-warn-xs btn-xs" onclick="revokeHubControlOnLocalAgent('${safeViewerIdJs}', '${safeId}', '${safeName}')">🔒 Thu hồi</button>
            </div>
          </div>`;
      } else if (xCanControlV === false) {
        siblingInboundOnViewerRow = `<div class="acl-rel-row is-locked">
            <div class="acl-rel-info">
              <span class="acl-rel-dir">${peerNameEsc} → ${viewerNameEsc} (Máy này)</span>
              <span class="acl-rel-state">🛡️ <strong>${peerNameEsc}</strong> chưa có quyền điều khiển <strong>${viewerNameEsc}</strong></span>
            </div>
            <div class="acl-rel-actions">
              <button type="button" class="btn btn-accent btn-xs" onclick="grantHubControlOnLocalAgent('${safeViewerIdJs}', '${safeId}', '${safeName}')">✅ Cấp quyền cho ${peerNameEsc}</button>
            </div>
          </div>`;
      } else {
        siblingInboundOnViewerRow = `<div class="acl-rel-row is-locked">
            <div class="acl-rel-info">
              <span class="acl-rel-dir">${peerNameEsc} → ${viewerNameEsc} (Máy này)</span>
              <span class="acl-rel-state">🛡️ Quyền <strong>${peerNameEsc}</strong> điều khiển <strong>${viewerNameEsc}</strong></span>
            </div>
            <div class="acl-rel-actions">
              <div class="btn-group">
                <button type="button" class="btn btn-accent btn-xs" onclick="grantHubControlOnLocalAgent('${safeViewerIdJs}', '${safeId}', '${safeName}')">✅ Cấp quyền cho ${peerNameEsc}</button>
                <button type="button" class="btn btn-ghost btn-xs" onclick="revokeHubControlOnLocalAgent('${safeViewerIdJs}', '${safeId}', '${safeName}')">🔒 Thu hồi</button>
              </div>
            </div>
          </div>`;
      }
    }

    relBox.innerHTML = `
      <div class="acl-rel-head">
        <strong>🔐 Trạng thái quyền điều khiển 2 chiều giữa 2 máy</strong>
        <span class="muted small-text">Cấp quyền không cần PIN chỉ khả dụng khi ngồi trực tiếp trên chính máy đó • Từ xa cần nhập Mã PIN</span>
        ${ownPinBadgeHtml}
      </div>
      <div class="acl-rel-list">${siblingInboundOnViewerRow}${inboundRow}${outboundRow}</div>`;
    relBox.classList.remove('hidden');
    return;
  }

  // Viewing THIS machine itself: show its own Control PIN when on localhost OR physically running on this machine via loopback verification!
  const peers = nodes.filter((n) => !n.isSelf);
  const pinHeaderHtml = ownPinBadgeHtml || '<span class="pill pill-off">🔒 Mã PIN chỉ xem được trên chính máy này</span>';
  const peerRows = peers.length === 0
    ? '<p class="muted small-text" style="margin:4px 0 0;">Chưa có máy nào khác trong cụm.</p>'
    : peers.map((p) => {
        const pName = escapeHtml(p.nodeName || p.nodeId);
        const safeId = escapeHtml(p.nodeId).replace(/'/g, "\\'");
        const safeName = escapeHtml(p.nodeName || p.nodeId).replace(/'/g, "\\'");
        const inbound = Boolean(p.allowsInboundControl);
        const outbound = Boolean(p.canControl);
        const outBadge = !p.online
          ? '<span class="tag">⚫ Offline</span>'
          : outbound
          ? '<span class="tag tag-ok">🎮 Máy này điều khiển được máy kia</span>'
          : `<button type="button" class="btn btn-primary btn-xs" onclick="unlockRemoteControlWithPin('${safeId}', '${safeName}')">🔑 Nhập PIN của ${pName}</button>`;
        const inBtn = inbound
          ? `<button type="button" class="btn btn-warn-xs btn-xs" onclick="revokeInboundControlQuick('${safeId}', '${safeName}')">🔒 Thu hồi quyền</button>`
          : `<button type="button" class="btn btn-accent btn-xs" onclick="grantInboundControlQuick('${safeId}', '${safeName}')">${isPhysicallyOnHostNode(meshData?.selfNodeId) ? '✅ Cấp quyền (không cần PIN)' : `🔑 Nhập PIN ${selfNameEsc} để cấp quyền`}</button>`;
        return `
          <div class="acl-rel-row ${inbound ? 'is-allowed' : 'is-locked'}">
            <div class="acl-rel-info">
              <span class="acl-rel-dir">${pName} ${p.online ? '🟢' : '⚪'}</span>
              <span class="acl-rel-state">${inbound ? `✅ Được phép điều khiển ${selfNameEsc}` : `🛡️ Chưa được phép điều khiển ${selfNameEsc}`}</span>
            </div>
            <div class="acl-rel-actions">
              ${outBadge}
              ${inBtn}
            </div>
          </div>`;
      }).join('');

  relBox.innerHTML = `
    <div class="acl-rel-head">
      <strong>🔐 Quyền điều khiển 2 chiều trên ${selfNameEsc}</strong>
      ${pinHeaderHtml}
    </div>
    <div class="acl-rel-list">${peerRows}</div>`;
  relBox.classList.remove('hidden');
}

function renderHomeHostTransferBox(node) {
  const box = document.getElementById('home-host-transfer-box');
  if (!box || !node) return;

  const platform = String(node.platform || '').toLowerCase();
  const deviceType = String(node.deviceType || '').toLowerCase();
  if (deviceType === 'browser' || platform === 'android' || platform === 'ios') {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }

  const tunnelInfo = meshData?.hostTunnelInfo || {};
  const hostPublicUrl = String(tunnelInfo.publicUrl || '').trim();
  const hasStoredTunnel = Boolean(tunnelInfo.hasCfToken || tunnelInfo.hasCfConfig);
  const nodeNameEsc = escapeHtml(node.nodeName || node.nodeId);
  const swarmHostId = getSwarmHostNodeId();

  if (node.nodeId === swarmHostId) {
    const modeLabel = tunnelInfo.tunnelMode === 'named'
      ? 'Cloudflare Named Tunnel (Token)'
      : tunnelInfo.tunnelMode === 'config'
      ? 'Cloudflare Tunnel (Config)'
      : tunnelInfo.tunnelMode === 'remote-host'
      ? 'Đang chạy trên máy Host'
      : 'Thủ công / LAN';
    const domainHtml = hostPublicUrl
      ? `<code>${escapeHtml(hostPublicUrl)}</code>`
      : '<span class="muted">Chưa gắn domain cố định</span>';
    box.dataset.nodeId = node.nodeId;
    box.dataset.renderKey = `${node.nodeId}|isHost|${hostPublicUrl}|${modeLabel}`;
    box.innerHTML = `
      <div class="host-transfer-head">
        <div>
          <div class="host-transfer-title">
            <strong>👑 ${nodeNameEsc} đang là Host làm chủ Swarm</strong>
            <span class="pill pill-ok">Host hiện tại</span>
          </div>
          <p class="muted small-text" style="margin:6px 0 0;">
            Domain công khai: ${domainHtml} • Chế độ Tunnel: <strong>${escapeHtml(modeLabel)}</strong>.
            Để dời Host (và chuyển domain 24/24) sang máy khác, quay lại Trang chủ và bấm vào máy đích rồi chọn nút dời Host ở cuối trang.
          </p>
        </div>
      </div>`;
    box.classList.remove('hidden');
    return;
  }

  // Avoid wiping user input while typing in domain/token fields for the same machine
  if (
    box.dataset.nodeId === node.nodeId &&
    box.contains(document.activeElement) &&
    (document.activeElement.id === 'host-transfer-domain' || document.activeElement.id === 'host-transfer-token')
  ) {
    return;
  }

  const originFallback = !['localhost', '127.0.0.1', '::1', '[::1]'].includes(window.location.hostname) &&
    !window.location.hostname.endsWith('.trycloudflare.com') &&
    !/^\d{1,3}(\.\d{1,3}){3}$/.test(window.location.hostname)
    ? window.location.origin
    : '';
  const defaultDomain = hostPublicUrl || originFallback;
  const safeIdJs = escapeJsAttr(node.nodeId);
  const safeNameJs = escapeJsAttr(node.nodeName || node.nodeId);

  const renderKey = `${node.nodeId}|host:${swarmHostId}|${node.online ? 1 : 0}|${hasStoredTunnel ? 1 : 0}|${defaultDomain}|${tunnelInfo.tunnelMode || ''}`;
  if (box.dataset.renderKey === renderKey && !box.classList.contains('hidden')) {
    return;
  }
  box.dataset.nodeId = node.nodeId;
  box.dataset.renderKey = renderKey;

  const tunnelStatusBadge = hasStoredTunnel
    ? `<span class="pill pill-ok">✅ Đã có cấu hình Cloudflare Tunnel — Tự động chuyển sang ${nodeNameEsc} (1-Click)</span>`
    : `<span class="pill pill-blue">🌐 Chưa lưu Tunnel Token trên Host cũ — có thể nhập Token để ${nodeNameEsc} chạy 24/24</span>`;

  const optionalInputsHtml = hasStoredTunnel
    ? ''
    : `
      <div class="host-transfer-form">
        <div class="host-transfer-field">
          <label for="host-transfer-domain" class="muted">Domain công khai giữ nguyên (tùy chọn)</label>
          <input id="host-transfer-domain" type="text" placeholder="VD: https://tunlink.example.com" value="${escapeHtml(defaultDomain)}" />
        </div>
        <div class="host-transfer-field">
          <label for="host-transfer-token" class="muted">Cloudflare Tunnel Token cho máy mới (tùy chọn)</label>
          <div style="display:flex;gap:6px;align-items:center;">
            <input id="host-transfer-token" type="password" autocomplete="off" placeholder="Dán eyJh... nếu muốn máy đích tự chạy Tunnel 24/24" style="flex:1;min-width:0;" />
            <a href="https://dash.cloudflare.com/?to=/:account/tunnels" target="_blank" rel="noopener noreferrer" class="btn btn-ghost btn-xs" style="white-space:nowrap;text-decoration:none;" onclick="event.stopPropagation();" title="Mở Cloudflare Tunnels → chọn Tunnel → Configure → copy chuỗi eyJh...">🔑 Lấy Token ↗</a>
          </div>
        </div>
      </div>`;

  box.innerHTML = `
    <div class="host-transfer-head">
      <div>
        <div class="host-transfer-title">
          <strong>👑 Dời Host làm chủ Swarm về ${nodeNameEsc}</strong>
          ${tunnelStatusBadge}
        </div>
        <p class="muted small-text" style="margin:6px 0 0;">
          Chuyển quyền Host, quyền quản lý Slot (/1, /2...) và Cloudflare Tunnel sang <strong>${nodeNameEsc}</strong> để chạy 24/24 mà không mất truy cập khi tắt máy hiện tại.
        </p>
      </div>
    </div>
    ${optionalInputsHtml}
    <div class="host-transfer-actions">
      <span class="muted small-text">${node.online ? `🟢 ${nodeNameEsc} đang Online và sẵn sàng tiếp quản Host.` : `⚫ ${nodeNameEsc} đang Offline — cần bật máy trước khi dời Host.`}</span>
      <button type="button" id="btn-transfer-host-now" class="btn btn-accent btn-sm" ${!node.online ? 'disabled' : ''} onclick="transferSwarmHostToNode('${safeIdJs}', '${safeNameJs}')">
        👑 Dời Host về ${nodeNameEsc}
      </button>
    </div>`;
  box.classList.remove('hidden');
}

window.transferSwarmHostToNode = async function (nodeId, nodeName = '') {
  const cleanId = String(nodeId || '').trim();
  const label = nodeName || cleanId;
  if (!cleanId) return;

  const domainInput = document.getElementById('host-transfer-domain');
  const tokenInput = document.getElementById('host-transfer-token');
  const publicUrl = domainInput ? String(domainInput.value || '').trim() : undefined;
  const cfTunnelToken = tokenInput ? String(tokenInput.value || '').trim() : undefined;

  const confirmed = window.confirm(
    `Dời quyền Host làm chủ Swarm sang máy "${label}"?\n\n` +
    `• "${label}" sẽ tiếp quản vai trò Host (cổng /1) và Cloudflare Tunnel (nếu có).\n` +
    `• Máy hiện tại sẽ chuyển thành máy thành viên để bạn có thể tắt máy mà không mất truy cập.`
  );
  if (!confirmed) return;

  const btn = document.getElementById('btn-transfer-host-now');
  const prevText = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = `⏳ [1/3] Đang nén data/, giải nén lên ${label} & kiểm tra Cloudflare...`;
  }

  try {
    const payload = { targetNodeId: cleanId };
    if (typeof publicUrl === 'string') payload.publicUrl = publicUrl;
    if (typeof cfTunnelToken === 'string' && cfTunnelToken) payload.cfTunnelToken = cfTunnelToken;

    const res = await fetch('/api/swarm/transfer-host', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 403 && data?.code === 'CONTROL_PERMISSION_REQUIRED') {
      const targetSlotNode = (meshData?.nodes || []).find((n) => n.nodeId === cleanId);
      const isPhysicalTarget = Boolean(
        cleanId === meshData?.selfNodeId ||
        localBrowserOwnPin?.nodeId === cleanId ||
        localBrowserAgent?.nodeId === cleanId ||
        loginLocalAgent?.nodeId === cleanId ||
        (activeSlotNum && targetSlotNode && Number(targetSlotNode.slot) === Number(activeSlotNum))
      );
      const currentHostId = getSwarmHostNodeId();
      const peerToGrantId =
        (data?.requiredPeerNodeId && data.requiredPeerNodeId !== cleanId ? data.requiredPeerNodeId : '') ||
        (currentHostId && currentHostId !== cleanId ? currentHostId : '') ||
        (meshData?.selfNodeId && meshData.selfNodeId !== cleanId ? meshData.selfNodeId : '');
      const peerToGrantNode = (meshData?.nodes || []).find((n) => n.nodeId === peerToGrantId);
      const peerToGrantName = peerToGrantNode?.nodeName || peerToGrantId || 'Host';

      if (isPhysicalTarget && peerToGrantId) {
        showToast(`🛡️ Bạn đang ngồi trên chính máy này — cấp quyền 1-Click cho ${peerToGrantName} (không cần PIN), sau đó bấm Dời Host lại.`);
        if (cleanId === meshData?.selfNodeId) {
          await grantInboundControlQuick(peerToGrantId, peerToGrantName);
        } else {
          await grantHubControlOnLocalAgent(cleanId, peerToGrantId, peerToGrantName);
        }
      } else {
        showToast(`🔑 Cần cấp quyền điều khiển trên "${label}" trước khi dời Host.`);
        unlockRemoteControlWithPin(cleanId, label);
      }
      return;
    }
    if (!res.ok || !data.ok) {
      if (data.rolledBack || data.rolledBackTarget) {
        showToast(`🛡️ ${data.error || `Chuyển Host thất bại — đã tự động Rollback về máy Host cũ!`}`);
        fetchMesh();
      } else {
        showToast(`❌ ${data.error || `Không dời được Host sang ${label}.`}`);
      }
      return;
    }

    const migInfo = data.dataMigrated?.fileCount
      ? ` (đã nén & giải nén ${data.dataMigrated.fileCount} tệp data/)`
      : '';
    const nextUrl = data.publicUrl || data.targetLanUrl || '';
    const box = document.getElementById('home-host-transfer-box');
    if (box) box.dataset.renderKey = '';
    lastHomeGridFp = '';

    if (data.tunnelTransferred && data.publicUrl && window.location.origin === data.publicUrl) {
      if (btn) btn.textContent = `⏳ [2/3] Đang xác thực Cloudflare & ${data.newHostName || label}...`;
      showToast(`⏳ Đã giải nén data & bật Tunnel trên "${data.newHostName || label}"${migInfo}. Đang xác thực ổn định...`);

      let cutoverConfirmed = false;
      for (let attempt = 0; attempt < 15; attempt++) {
        await new Promise((r) => setTimeout(r, 1500));
        try {
          const hRes = await fetch('/api/health', { cache: 'no-store' });
          if (hRes.ok) {
            const hData = await hRes.json().catch(() => null);
            if (hData && hData.nodeId === cleanId) {
              cutoverConfirmed = true;
              break;
            }
          }
        } catch {}
      }

      if (cutoverConfirmed) {
        if (btn) btn.textContent = `✅ [3/3] ${data.newHostName || label} đã tiếp nhận Host!`;
        showToast(`✅ ${data.newHostName || label} đã tiếp nhận Host & Cloudflare thành công${migInfo}! Đang tải lại...`);
        setTimeout(() => window.location.reload(), 600);
        return;
      }

      showToast(`⚠️ Chưa xác nhận được domain trên "${data.newHostName || label}". Nếu chuyển mạch lỗi, hệ thống sẽ tự Rollback về Host cũ!`);
    } else {
      showToast(`✅ Đã dời Host sang "${data.newHostName || label}" thành công${migInfo}!${nextUrl ? ` (${nextUrl})` : ''}`);
    }

    await fetchMesh();
    if (activeHomeDetailNodeId) updateHomeDetailHeader(activeHomeDetailNodeId);
  } catch (err) {
    showToast(`❌ Lỗi khi dời Host: ${err.message}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevText || `👑 Dời Host về ${label}`;
    }
  }
};

window.openHomeMachineControl = function (nodeId) {
  if (!nodeId) return;
  activeHomeDetailNodeId = nodeId;
  const easyPanel = document.getElementById('easy-home-panel');
  const topoEl = document.getElementById('home-topology-card');
  const overviewEl = document.getElementById('home-machines-overview');
  const detailEl = document.getElementById('home-machine-detail');
  const sel = document.getElementById('ctrl-target-node');
  if (sel) sel.value = nodeId;
  if (easyPanel) easyPanel.classList.add('hidden');
  if (topoEl) topoEl.classList.add('hidden');
  if (overviewEl) overviewEl.classList.add('hidden');
  if (detailEl) detailEl.classList.remove('hidden');
  const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  const swBox = document.getElementById('machine-software-box');
  if (swBox) swBox.setAttribute('data-android-mode', targetNode?.platform === 'android' ? '1' : '0');
  updateHomeDetailHeader(nodeId);
  refreshLocalBrowserIdentityAndPin().catch(() => {});
  loadTelemetry();
  loadMachineSetupPanel(nodeId);
  if (typeof loadMachineReadiness === 'function') loadMachineReadiness(nodeId);
};

window.closeHomeMachineControl = function () {
  activeHomeDetailNodeId = '';
  isRenamingMachine = false;
  renamingNodeId = '';
  document.getElementById('home-rename-form')?.classList.add('hidden');
  const easyPanel = document.getElementById('easy-home-panel');
  const topoEl = document.getElementById('home-topology-card');
  const overviewEl = document.getElementById('home-machines-overview');
  const detailEl = document.getElementById('home-machine-detail');
  if (detailEl) detailEl.classList.add('hidden');
  if (easyPanel) easyPanel.classList.remove('hidden');
  if (topoEl) topoEl.classList.remove('hidden');
  if (overviewEl) overviewEl.classList.remove('hidden');
  if (window.TunLinkTopology) {
    requestAnimationFrame(() => {
      window.TunLinkTopology.ensureAnimationLoop?.();
    });
  }
};

document.getElementById('home-machines-grid')?.addEventListener('click', (e) => {
  if (e.target.closest('button, a, input, select, label, .hmc-pin-bar, .hmc-acl-bar, .hmc-model-row, .hmc-remote-row')) return;
  const card = e.target.closest('.home-machine-card[data-home-node-id]');
  if (!card) return;
  const nodeId = card.dataset.homeNodeId;
  if (nodeId) window.openHomeMachineControl(nodeId);
});
document.getElementById('home-machines-grid')?.addEventListener('keydown', (e) => {
  if (e.target.closest('button, a, input, select, label, .hmc-pin-bar, .hmc-acl-bar, .hmc-model-row, .hmc-remote-row')) return;
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const card = e.target.closest('.home-machine-card[data-home-node-id]');
  if (!card) return;
  e.preventDefault();
  const nodeId = card.dataset.homeNodeId;
  if (nodeId) window.openHomeMachineControl(nodeId);
});
document.getElementById('btn-home-back')?.addEventListener('click', () => window.closeHomeMachineControl());
document.getElementById('btn-home-refresh')?.addEventListener('click', () => {
  lastHomeGridFp = '';
  for (const k of Object.keys(peerLiveTelemetryCache)) delete peerLiveTelemetryCache[k];
  fetchMesh();
  showToast('🔄 Đã làm mới thông số tất cả máy!');
});
document.getElementById('btn-detail-terminal')?.addEventListener('click', () => {
  const nodeId = document.getElementById('ctrl-target-node')?.value;
  if (nodeId) window.openTerminalFor(nodeId);
});
document.getElementById('btn-detail-explorer')?.addEventListener('click', () => {
  const nodeId = document.getElementById('ctrl-target-node')?.value;
  if (nodeId) window.openExplorerFor(nodeId);
});
document.getElementById('btn-detail-ext-api')?.addEventListener('click', () => {
  const nodeId = document.getElementById('ctrl-target-node')?.value || activeHomeDetailNodeId;
  if (window.TunLinkExtApi && typeof window.TunLinkExtApi.openForMachine === 'function') {
    window.TunLinkExtApi.openForMachine(nodeId);
  }
});
document.getElementById('ctrl-target-node')?.addEventListener('change', (e) => {
  const nextId = e.target.value;
  if (!nextId) return;
  if (activeHomeDetailNodeId) {
    activeHomeDetailNodeId = nextId;
    updateHomeDetailHeader(activeHomeDetailNodeId);
  }
  loadTelemetry();
  loadMachineSetupPanel(nextId);
  if (typeof loadMachineReadiness === 'function') loadMachineReadiness(nextId);
});

// ==========================================
// OS-Aware Essential Software Installer & Auto-Login on Boot (v5.10.0)
// ==========================================
let currentMachineSetupPlatform = '';

function getOsBadgeIcon(platform) {
  const p = String(platform || '').toLowerCase();
  if (p === 'win32' || p === 'windows') return '🪟';
  if (p === 'darwin' || p === 'macos') return '🍎';
  if (p === 'android') return '📱';
  return '🐧';
}

async function loadMachineSetupPanel(nodeId) {
  const targetId = nodeId || document.getElementById('ctrl-target-node')?.value;
  if (!targetId) return;
  await Promise.all([
    loadMachineSoftware(targetId),
    loadMachineAutoLogin(targetId),
    loadMachineSettings(targetId)
  ]);
}

let lastMachineSoftwareData = null;
let currentMachineSoftwareFilter = 'all';
let androidAppSearchQuery = '';
let androidIncludeSystemApps = false;

function renderMachineSoftwareItems() {
  const grid = document.getElementById('msw-grid');
  const data = lastMachineSoftwareData;
  if (!grid || !data) return;

  if (data.platform === 'android') {
    const rawApps = Array.isArray(data.apps) ? data.apps : (Array.isArray(data.items) ? data.items : []);
    const q = androidAppSearchQuery.trim().toLowerCase();
    const filteredApps = rawApps.filter((a) => {
      if (!q) return true;
      const lbl = String(a.label || a.name || '').toLowerCase();
      const pkg = String(a.packageName || '').toLowerCase();
      return lbl.includes(q) || pkg.includes(q);
    });
    const toolbarHtml = `
      <div style="grid-column:1 / -1;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:rgba(15,23,42,0.35);">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1 1 260px;">
          <input id="android-app-search" type="search" value="${escapeHtml(androidAppSearchQuery)}" placeholder="🔍 Tìm tên app hoặc package trên Android..." style="max-width:280px;flex:1 1 180px;" />
          <label class="checkbox-inline small-text">
            <input id="chk-android-sys-apps" type="checkbox" ${androidIncludeSystemApps ? 'checked' : ''} />
            <span>Hiện app hệ thống (${rawApps.length})</span>
          </label>
        </div>
        <div class="btn-group">
          <input id="inp-android-upload-apk" type="file" accept=".apk" class="hidden" />
          <button type="button" id="btn-android-upload-apk" class="btn btn-primary btn-xs" ${data.offline ? 'disabled' : ''}>📦 Cài APK từ PC (tự xác nhận)</button>
        </div>
      </div>`;

    if (filteredApps.length === 0) {
      grid.innerHTML = toolbarHtml + `<div class="muted small-text" style="grid-column:1 / -1;padding:8px 0;">${data.peerNeedsUpdate ? '⚠️ Hãy cập nhật TunLink Mobile Agent lên v0.7.0-rust để quản lý & gỡ ứng dụng Android.' : 'Không tìm thấy ứng dụng Android nào khớp bộ lọc.'}</div>`;
      return;
    }

    const cardsHtml = filteredApps.slice(0, 120).map((app) => {
      const pkg = String(app.packageName || '');
      const label = String(app.label || app.name || pkg);
      const ver = app.versionName ? `v${escapeHtml(app.versionName)}` : '';
      const sysTag = app.isSystem ? '<span class="pill pill-off">Hệ thống</span>' : '<span class="pill pill-ok">Đã cài</span>';
      const selfTag = app.isSelf ? '<span class="pill pill-blue">TunLink</span>' : '';
      return `
        <div class="msw-card is-installed">
          <div class="msw-card-top">
            <div class="msw-title">
              <span class="msw-icon">📱</span>
              <div style="min-width:0;">
                <div class="msw-name">${escapeHtml(label)}</div>
                <div class="msw-badge-row">
                  ${sysTag} ${selfTag}
                  ${ver ? `<span class="muted small-text">${ver}</span>` : ''}
                </div>
              </div>
            </div>
            <div class="btn-group">
              <button type="button" class="btn btn-secondary btn-xs" data-android-open="${escapeHtml(pkg)}" ${data.offline ? 'disabled' : ''}>▶️ Mở</button>
              ${app.isSelf ? '' : `<button type="button" class="btn btn-danger-xs btn-xs" data-android-uninstall="${escapeHtml(pkg)}" data-android-label="${escapeHtml(label)}" ${data.offline ? 'disabled' : ''}>🗑️ Gỡ</button>`}
            </div>
          </div>
          <div class="msw-detail" style="word-break:break-all;"><code>${escapeHtml(pkg)}</code></div>
        </div>`;
    }).join('');
    grid.innerHTML = toolbarHtml + cardsHtml;
    return;
  }

  const allItems = Array.isArray(data.items) ? data.items : [];
  const filtered = allItems.filter((item) => {
    if (currentMachineSoftwareFilter === 'local-ai') {
      return item.category === 'local-ai' || item.category === 'ai' || item.id === 'ollama' || item.id === 'strata' || item.id === 'basalt';
    }
    if (currentMachineSoftwareFilter === 'ai-cli') return item.category === 'ai-cli';
    if (currentMachineSoftwareFilter === 'core') {
      return item.category !== 'ai-cli' && item.category !== 'local-ai' && item.category !== 'ai';
    }
    return true;
  });

  if (filtered.length === 0) {
    grid.innerHTML = '<span class="muted small-text">Không có gói phần mềm nào trong mục lọc này.</span>';
    return;
  }

  const targetNodeId = document.getElementById('ctrl-target-node')?.value || activeHomeDetailNodeId || '';
  const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === targetNodeId) || null;
  const rec = targetNode ? computeClientLocalAiRecommendation(targetNode) : null;

  grid.innerHTML = filtered.map((item) => {
    const installed = Boolean(item.installed);
    const btnText = data.platform === 'android'
      ? '🔗 Mở link tải'
      : installed
        ? '🔁 Cài lại'
        : '⬇️ Cài đặt';
    const btnClass = installed ? 'btn btn-ghost btn-xs' : 'btn btn-primary btn-xs';
    const isLocalAi = item.category === 'local-ai' || item.category === 'ai';
    const catTag = item.category === 'ai-cli'
      ? '<span class="msw-cli-tag">🤖 AI CLI</span>'
      : isLocalAi
        ? '<span class="msw-cli-tag">🧠 Local AI</span>'
        : '';

    let verPill = '';
    if (installed && item.updateAvailable && item.latestVersion) {
      verPill = `<span class="msw-ver-pill is-update" title="Có bản mới hơn trên server chính thức">⬆️ v${escapeHtml(item.version || '?')} → v${escapeHtml(item.latestVersion)}</span>`;
    } else if (installed && item.version) {
      const latestCls = item.updateStatus === 'up-to-date' ? ' is-latest' : '';
      const latestPrefix = item.updateStatus === 'up-to-date' ? '✓ ' : '';
      verPill = `<span class="msw-ver-pill${latestCls}">${latestPrefix}v${escapeHtml(item.version)}</span>`;
    } else if (!installed && item.latestVersion) {
      verPill = `<span class="msw-ver-pill">Mới nhất: v${escapeHtml(item.latestVersion)}</span>`;
    }

    let recPill = '';
    if (isLocalAi && rec) {
      if (rec.recommended === item.id) {
        recPill = '<span class="pill pill-ok">★ Khuyến nghị cho máy này</span>';
      } else if (item.id === 'basalt' && !rec.basaltCompatible) {
        recPill = '<span class="pill pill-warn">⚠️ Cần RTX 50 Blackwell</span>';
      } else if (rec.secondary === item.id) {
        recPill = '<span class="pill pill-blue">Phù hợp MoE lớn</span>';
      }
    }

    const updateBtnHtml = (installed && item.updateAvailable && data.platform !== 'android')
      ? (item.canAutoUpdate === false && item.releaseUrl
        ? `<a href="${escapeHtml(item.releaseUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-accent btn-xs">🌐 Bản mới</a>`
        : `<button type="button" class="btn btn-accent btn-xs" data-msw-update="${escapeHtml(item.id)}" ${data.offline ? 'disabled' : ''}>⬆️ Cập nhật</button>`)
      : '';

    const activeLocalEng = String(targetNode?.preferredLocalEngine || 'auto').toLowerCase();
    const useEngineBtnHtml = (installed && isLocalAi && (item.id === 'ollama' || item.id === 'strata' || item.id === 'basalt') && data.platform !== 'android')
      ? `<button type="button" class="btn ${activeLocalEng === item.id ? 'btn-primary' : 'btn-secondary'} btn-xs" data-msw-use-engine="${escapeHtml(item.id)}" ${data.offline ? 'disabled' : ''}>${activeLocalEng === item.id ? '✓ Đang chọn' : '⚡ Chọn chạy'}</button>`
      : '';

    return `
      <div class="msw-card ${installed ? 'is-installed' : ''}">
        <div class="msw-card-top">
          <div class="msw-title">
            <span class="msw-icon">${escapeHtml(item.icon || '📦')}</span>
            <div>
              <div class="msw-name">${escapeHtml(item.name)}</div>
              <div class="msw-badge-row">
                <span class="pill ${installed ? 'pill-ok' : 'pill-off'}">${installed ? '✅ Đã cài' : '⚪ Chưa cài'}</span>
                ${verPill}
                ${recPill}
                ${item.essential ? '<span class="msw-ess-tag">Thiết yếu</span>' : ''}
                ${catTag}
              </div>
            </div>
          </div>
          <div class="btn-group" style="flex-wrap:wrap;">
            ${useEngineBtnHtml}
            ${updateBtnHtml}
            <button type="button" class="${btnClass}" data-msw-install="${escapeHtml(item.id)}" ${data.offline ? 'disabled' : ''} title="${escapeHtml(item.commandHint || '')}">
              ${btnText}
            </button>
          </div>
        </div>
        <div class="msw-desc">${escapeHtml(item.description || '')}</div>
        ${item.detail ? `<div class="msw-detail">${escapeHtml(item.detail)}</div>` : ''}
      </div>
    `;
  }).join('');
}

function updateMachineSoftwareUpdateAllButton(data = lastMachineSoftwareData) {
  const updAllBtn = document.getElementById('btn-msw-update-all');
  if (!updAllBtn) return;
  const items = Array.isArray(data?.items) ? data.items : [];
  const updatable = items.filter((i) => i.installed && i.updateAvailable && i.canAutoUpdate !== false).length;
  const disabled = Boolean(data?.offline || data?.platform === 'android');
  updAllBtn.disabled = disabled;
  if (updatable > 0) {
    updAllBtn.textContent = `⬆️ Cập nhật tất cả (${updatable})`;
    updAllBtn.className = 'btn btn-accent btn-xs';
  } else {
    updAllBtn.textContent = '⬆️ Cập nhật tất cả';
    updAllBtn.className = 'btn btn-secondary btn-xs';
  }
}

async function loadMachineSoftware(nodeId) {
  const targetId = nodeId || document.getElementById('ctrl-target-node')?.value;
  const grid = document.getElementById('msw-grid');
  const osPill = document.getElementById('msw-os-pill');
  const statusEl = document.getElementById('msw-status-msg');
  const allBtn = document.getElementById('btn-msw-install-all');
  if (!grid || !targetId) return;

  grid.innerHTML = '<span class="muted small-text">Đang quét phần mềm &amp; AI CLI theo hệ điều hành của máy...</span>';
  if (statusEl) { statusEl.classList.add('hidden'); statusEl.textContent = ''; }

  try {
    const swPathSuffix = androidIncludeSystemApps ? '&includeSystem=1' : '';
    const res = await meshOrLocalFetch(targetId, {
      localPath: `/api/machine/software${androidIncludeSystemApps ? '?includeSystem=1' : ''}`,
      meshPath: `/api/mesh/machine/software?nodeId=${encodeURIComponent(targetId)}${swPathSuffix}`
    });
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 403 && data?.code === 'CONTROL_PERMISSION_REQUIRED') {
        const node = (meshData?.nodes || []).find((n) => n.nodeId === targetId);
        const safeId = escapeHtml(targetId).replace(/'/g, "\\'");
        const safeName = escapeHtml(data.targetNodeName || node?.nodeName || targetId).replace(/'/g, "\\'");
        if (isPhysicalLocalTarget(targetId)) {
          const hubId =
            (data?.requiredPeerNodeId && data.requiredPeerNodeId !== targetId ? data.requiredPeerNodeId : '') ||
            meshData?.selfNodeId ||
            '';
          const safeHubId = escapeJsAttr(hubId);
          const safeHubName = escapeJsAttr(getSelfNodeName() || hubId || 'Hub');
          if (osPill) {
            osPill.className = 'pill pill-busy';
            osPill.textContent = '🛡️ Cần mở cục bộ';
          }
          grid.innerHTML = `
            <div class="control-access-banner" style="grid-column:1 / -1;margin-bottom:0;">
              <div class="control-access-msg">🛡️ Bạn đang ngồi trên chính máy "${escapeHtml(node?.nodeName || targetId)}" — bấm 1 chạm để cấp quyền trực tiếp (không cần PIN).</div>
              <button type="button" class="btn btn-accent btn-xs" onclick="grantHubControlOnLocalAgent('${safeId}', '${safeHubId}', '${safeHubName}', () => loadMachineSetupPanel('${safeId}'))">✅ Cấp quyền 1-Click</button>
            </div>`;
        } else {
          if (osPill) {
            osPill.className = 'pill pill-busy';
            osPill.textContent = '🔒 Cần Mã PIN';
          }
          grid.innerHTML = `
            <div class="control-access-banner" style="grid-column:1 / -1;margin-bottom:0;">
              <div class="control-access-msg">🔒 ${escapeHtml(data.error || 'Chưa được cấp quyền xem/cài phần mềm trên máy này.')}</div>
              <button type="button" class="btn btn-accent btn-xs" onclick="openPairKeypadModal('control-unlock', { targetNodeId: '${safeId}', targetNodeName: '${safeName}', onUnlocked: () => loadMachineSetupPanel('${safeId}') })">🔑 Xin cấp quyền truy cập</button>
            </div>`;
        }
        return;
      }
      grid.innerHTML = `<span class="muted small-text">⚠️ ${escapeHtml(data.error || 'Không quét được danh sách phần mềm.')}</span>`;
      return;
    }

    lastMachineSoftwareData = data;
    currentMachineSoftwarePlatform = data.platform || '';
    if (osPill) {
      osPill.className = `pill ${data.offline ? 'pill-off' : 'pill-blue'}`;
      osPill.textContent = `${getOsBadgeIcon(data.platform)} ${data.osLabel || data.platform || 'OS'}${data.offline ? ' (Offline)' : ''}`;
    }

    const items = Array.isArray(data.apps) ? data.apps : (Array.isArray(data.items) ? data.items : []);
    const missingEssentials = items.filter((i) => i.essential && !i.installed).length;
    if (allBtn) {
      allBtn.disabled = Boolean(data.offline || data.platform === 'android' || missingEssentials === 0);
      allBtn.textContent = data.platform === 'android'
        ? `📱 ${items.length} ứng dụng Android`
        : missingEssentials === 0
          ? '✅ Đủ phần mềm thiết yếu'
          : `⚡ Cài tất cả thiết yếu (${missingEssentials})`;
    }

    if (items.length === 0 && data.platform !== 'android') {
      grid.innerHTML = '<span class="muted small-text">Không có gói phần mềm đề xuất cho thiết bị này.</span>';
      return;
    }

    renderMachineSoftwareItems();
    updateMachineSoftwareUpdateAllButton(data);

    if (data.peerNeedsUpdate && statusEl) {
      statusEl.textContent = '⚠️ Máy đích đang chạy bản TunLink cũ hơn v5.10.0 — hãy cập nhật máy đích trước để quét & cài 1 chạm từ xa.';
      statusEl.classList.remove('hidden');
    }
  } catch (err) {
    grid.innerHTML = `<span class="muted small-text">⚠️ Lỗi quét phần mềm: ${escapeHtml(err.message)}</span>`;
  }
}

document.getElementById('msw-filter-bar')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-msw-filter]');
  if (!btn) return;
  currentMachineSoftwareFilter = btn.dataset.mswFilter || 'all';
  document.querySelectorAll('#msw-filter-bar .msw-filter-btn').forEach((b) => {
    const active = b === btn;
    b.classList.toggle('is-active', active);
    b.classList.toggle('btn-primary', active);
    b.classList.toggle('btn-ghost', !active);
  });
  renderMachineSoftwareItems();
});

async function triggerMachineSoftwareInstall(pkgId, btnEl = null) {
  const targetNodeId = document.getElementById('ctrl-target-node')?.value;
  const statusEl = document.getElementById('msw-status-msg');
  if (!targetNodeId || !pkgId) return;

  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ Đang cài...'; }
  if (statusEl) {
    statusEl.textContent = `⏳ Đang gửi lệnh cài "${pkgId}" tới máy đang chọn (có thể mất 15-90 giây nếu tải gói mới)...`;
    statusEl.classList.remove('hidden');
  }

  const doPost = async (sudoPassword = '') => {
    const res = await meshOrLocalFetch(targetNodeId, {
      localPath: '/api/machine/software/install',
      meshPath: '/api/mesh/machine/software/install',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      localBody: JSON.stringify({ id: pkgId, sudoPassword }),
      meshBody: JSON.stringify({ targetNodeId, id: pkgId, sudoPassword })
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  };

  try {
    let { res, data } = await doPost('');
    if (data?.needsSudoPassword) {
      const pw = prompt('Máy Ubuntu/Linux cần mật khẩu sudo (mật khẩu đăng nhập máy đích) để cài phần mềm này:');
      if (!pw) {
        showToast('Đã hủy cài đặt vì chưa nhập mật khẩu sudo.');
        return;
      }
      ({ res, data } = await doPost(pw));
    }
    if (!res.ok || data.ok === false) {
      if (handleControlPermissionError(res, data, targetNodeId, '', () => triggerMachineSoftwareInstall(pkgId, null))) {
        return;
      }
      const msg = data.error || 'Cài đặt thất bại.';
      if (statusEl) { statusEl.textContent = `❌ ${msg}`; statusEl.classList.remove('hidden'); }
      showToast(`❌ ${msg}`);
      return;
    }
    const okMsg = data.message || 'Đã hoàn tất cài đặt!';
    if (statusEl) { statusEl.textContent = `✅ ${okMsg}`; statusEl.classList.remove('hidden'); }
    showToast(`✅ ${okMsg}`);
    await loadMachineSoftware(targetNodeId);
  } catch (err) {
    if (statusEl) { statusEl.textContent = `❌ ${err.message}`; statusEl.classList.remove('hidden'); }
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origText; }
  }
}

async function checkMachineSoftwareUpdatesOnTarget(force = true, btnEl = null) {
  const targetNodeId = document.getElementById('ctrl-target-node')?.value;
  const statusEl = document.getElementById('msw-status-msg');
  if (!targetNodeId) return;
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ Đang kiểm tra...'; }
  if (statusEl) {
    statusEl.textContent = '🔍 Đang remote tới máy đang chọn để kiểm tra phiên bản mới nhất...';
    statusEl.classList.remove('hidden');
  }
  try {
    const res = await meshOrLocalFetch(targetNodeId, {
      localPath: `/api/machine/software/check-updates${force ? '?force=1' : ''}`,
      meshPath: `/api/mesh/machine/software/check-updates?nodeId=${encodeURIComponent(targetNodeId)}${force ? '&force=1' : ''}`
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      if (handleControlPermissionError(res, data, targetNodeId, '', () => checkMachineSoftwareUpdatesOnTarget(force, null))) {
        return;
      }
      throw new Error(data.error || 'Không kiểm tra được bản cập nhật phần mềm.');
    }
    lastMachineSoftwareData = data;
    renderMachineSoftwareItems();
    updateMachineSoftwareUpdateAllButton(data);
    const updatableCount = Number(data.updatableCount || 0);
    const checkedCount = Number(data.checkedCount || 0);
    const msg = updatableCount > 0
      ? `⬆️ Phát hiện ${updatableCount} phần mềm có bản cập nhật mới (trong ${checkedCount} gói đã kiểm tra)!`
      : `✅ Đã kiểm tra ${checkedCount} phần mềm — tất cả đang ở phiên bản mới nhất!`;
    if (statusEl) { statusEl.textContent = msg; statusEl.classList.remove('hidden'); }
    showToast(msg);
  } catch (err) {
    if (statusEl) { statusEl.textContent = `❌ ${err.message}`; statusEl.classList.remove('hidden'); }
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origText; }
  }
}

async function triggerMachineSoftwareUpdate(pkgId, btnEl = null, { updateAllInstalled = false } = {}) {
  const targetNodeId = document.getElementById('ctrl-target-node')?.value;
  const statusEl = document.getElementById('msw-status-msg');
  if (!targetNodeId || !pkgId) return;

  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = pkgId === 'all-updates' ? '⏳ Đang cập nhật tất cả...' : '⏳ Đang cập nhật...';
  }
  if (statusEl) {
    statusEl.textContent = pkgId === 'all-updates'
      ? '⏳ Đang kiểm tra & cập nhật các phần mềm trên máy đang chọn (có thể mất 1-3 phút)...'
      : `⏳ Đang cập nhật "${pkgId}" lên phiên bản mới nhất trên máy đang chọn...`;
    statusEl.classList.remove('hidden');
  }

  const doPost = async (sudoPassword = '') => {
    const res = await meshOrLocalFetch(targetNodeId, {
      localPath: '/api/machine/software/update',
      meshPath: '/api/mesh/machine/software/update',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      localBody: JSON.stringify({ id: pkgId, sudoPassword, updateAllInstalled }),
      meshBody: JSON.stringify({ targetNodeId, id: pkgId, sudoPassword, updateAllInstalled })
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  };

  try {
    let { res, data } = await doPost('');
    if (data?.needsSudoPassword) {
      const pw = prompt('Máy Ubuntu/Linux cần mật khẩu sudo để cập nhật phần mềm này:');
      if (!pw) {
        showToast('Đã hủy cập nhật vì chưa nhập mật khẩu sudo.');
        return;
      }
      ({ res, data } = await doPost(pw));
    }
    if (!res.ok || data.ok === false) {
      if (handleControlPermissionError(res, data, targetNodeId, '', () => triggerMachineSoftwareUpdate(pkgId, null, { updateAllInstalled }))) {
        return;
      }
      const msg = data.error || data.message || 'Cập nhật thất bại.';
      if (statusEl) { statusEl.textContent = `❌ ${msg}`; statusEl.classList.remove('hidden'); }
      showToast(`❌ ${msg}`);
      return;
    }
    if (data.status && Array.isArray(data.status.items)) {
      lastMachineSoftwareData = data.status;
      renderMachineSoftwareItems();
      updateMachineSoftwareUpdateAllButton(data.status);
    } else {
      await checkMachineSoftwareUpdatesOnTarget(true, null);
    }
    const okMsg = data.message || 'Đã cập nhật phần mềm thành công!';
    if (statusEl) { statusEl.textContent = `✅ ${okMsg}`; statusEl.classList.remove('hidden'); }
    showToast(`✅ ${okMsg}`);
    fetchMesh();
  } catch (err) {
    if (statusEl) { statusEl.textContent = `❌ ${err.message}`; statusEl.classList.remove('hidden'); }
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origText; updateMachineSoftwareUpdateAllButton(); }
  }
}

let lastAutoLoginHasSavedPassword = false;
let lastAutoLoginPlatform = '';
let currentAndroidPatternDots = [];

function setAndroidLockMode(mode) {
  const norm = mode === 'pattern' ? 'pattern' : 'pin';
  const typeEl = document.getElementById('mal-lock-type');
  const pinBtn = document.getElementById('btn-mal-mode-pin');
  const patBtn = document.getElementById('btn-mal-mode-pattern');
  const patPad = document.getElementById('mal-pattern-pad');
  const passInput = document.getElementById('mal-password');
  if (typeEl) typeEl.value = norm;
  if (pinBtn) {
    pinBtn.classList.toggle('btn-primary', norm === 'pin');
    pinBtn.classList.toggle('btn-ghost', norm !== 'pin');
  }
  if (patBtn) {
    patBtn.classList.toggle('btn-primary', norm === 'pattern');
    patBtn.classList.toggle('btn-ghost', norm !== 'pattern');
  }
  if (patPad) patPad.classList.toggle('hidden', norm !== 'pattern');
  if (passInput && lastAutoLoginPlatform === 'android') {
    passInput.placeholder = norm === 'pattern'
      ? 'Chuỗi Pattern 3×3 (tự điền khi bạn bấm các chấm bên trên)...'
      : 'Nhập mã PIN hoặc mật khẩu màn hình khóa Android...';
  }
}

function renderAndroidPatternDots() {
  const disp = document.getElementById('mal-pattern-display');
  const passInput = document.getElementById('mal-password');
  const seq = currentAndroidPatternDots.join('-');
  if (disp) disp.textContent = currentAndroidPatternDots.length ? currentAndroidPatternDots.join(' → ') : 'Chưa vẽ';
  if (passInput && document.getElementById('mal-lock-type')?.value === 'pattern') {
    passInput.value = seq;
  }
  document.querySelectorAll('#mal-pattern-pad [data-pat-dot]').forEach((btn) => {
    const active = currentAndroidPatternDots.includes(btn.dataset.patDot);
    btn.classList.toggle('btn-primary', active);
    btn.classList.toggle('btn-secondary', !active);
  });
}

document.getElementById('btn-mal-mode-pin')?.addEventListener('click', () => setAndroidLockMode('pin'));
document.getElementById('btn-mal-mode-pattern')?.addEventListener('click', () => setAndroidLockMode('pattern'));
document.getElementById('btn-mal-pattern-clear')?.addEventListener('click', () => {
  currentAndroidPatternDots = [];
  renderAndroidPatternDots();
});
document.getElementById('mal-pattern-pad')?.addEventListener('click', (e) => {
  const dotBtn = e.target.closest('[data-pat-dot]');
  if (!dotBtn) return;
  const d = dotBtn.dataset.patDot;
  if (d && currentAndroidPatternDots[currentAndroidPatternDots.length - 1] !== d) {
    currentAndroidPatternDots.push(d);
    renderAndroidPatternDots();
  }
});
document.getElementById('btn-mal-android-unlock-now')?.addEventListener('click', () => {
  window.sendControlAction('unlock', false);
});

async function loadMachineAutoLogin(nodeId) {
  const targetId = nodeId || document.getElementById('ctrl-target-node')?.value;
  const pill = document.getElementById('mal-status-pill');
  const vaultPill = document.getElementById('mal-vault-pill');
  const clearCredBtn = document.getElementById('btn-mal-clear-cred');
  const userInput = document.getElementById('mal-username');
  const passInput = document.getElementById('mal-password');
  const domainInput = document.getElementById('mal-domain');
  const domainWrap = document.getElementById('mal-domain-wrap');
  const statusEl = document.getElementById('mal-status-msg');
  if (!pill || !targetId) return;

  pill.className = 'pill pill-off';
  pill.textContent = 'Đang kiểm tra...';
  if (vaultPill) vaultPill.classList.add('hidden');
  if (statusEl) { statusEl.classList.add('hidden'); statusEl.textContent = ''; }

  try {
    const res = await meshOrLocalFetch(targetId, {
      localPath: '/api/machine/autologin',
      meshPath: `/api/mesh/machine/autologin?nodeId=${encodeURIComponent(targetId)}`
    });
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 403 && data?.code === 'CONTROL_PERMISSION_REQUIRED') {
        pill.className = 'pill pill-busy';
        pill.textContent = '🔒 Cần cấp quyền ĐK';
        return;
      }
      pill.textContent = 'Không kiểm tra được';
      return;
    }

    lastAutoLoginHasSavedPassword = Boolean(data.hasSavedPassword);
    lastAutoLoginPlatform = String(data.platform || '');
    const isAndroid = lastAutoLoginPlatform === 'android';
    const androidWrap = document.getElementById('mal-android-lock-wrap');
    const userWrap = document.getElementById('mal-username-wrap');
    if (androidWrap) androidWrap.classList.toggle('hidden', !isAndroid);
    if (userWrap) userWrap.classList.toggle('hidden', isAndroid);
    if (userInput) {
      userInput.required = !isAndroid;
      if (isAndroid) userInput.value = 'Android Keyguard';
    }
    if (isAndroid) {
      currentAndroidPatternDots = [];
      renderAndroidPatternDots();
      setAndroidLockMode(data.lockType === 'pattern' ? 'pattern' : 'pin');
    }

    if (vaultPill) {
      if (data.hasSavedPassword) {
        vaultPill.className = 'pill pill-ok';
        vaultPill.textContent = isAndroid
          ? (data.lockType === 'pattern' ? '🕸️ Đã lưu Pattern mở khóa Android' : '🔐 Đã lưu PIN mở khóa Android')
          : '🔐 Đã lưu mật khẩu Admin/Sudo';
        vaultPill.classList.remove('hidden');
      } else {
        vaultPill.classList.add('hidden');
      }
    }
    if (clearCredBtn) {
      clearCredBtn.classList.toggle('hidden', !data.hasSavedPassword);
    }
    if (passInput) {
      passInput.placeholder = isAndroid
        ? (data.hasSavedPassword ? 'Đã lưu sẵn PIN/Pattern (nhập mới nếu muốn đổi)' : 'Nhập mã PIN hoặc mật khẩu màn hình khóa Android...')
        : (data.hasSavedPassword
          ? 'Đã lưu sẵn mật khẩu (để trống để dùng lại, hoặc nhập mật khẩu mới)'
          : 'Nhập mật khẩu đăng nhập Windows / Ubuntu...');
    }

    if (userInput && !isAndroid && (data.username || data.currentUser || data.savedUsername)) {
      userInput.value = data.username || data.savedUsername || data.currentUser || '';
    }
    if (domainWrap) {
      domainWrap.classList.toggle('hidden', data.platform !== 'win32');
    }
    if (domainInput && data.domain) {
      domainInput.value = data.domain;
    }

    if (isAndroid && !data.hasSavedPassword && !data.offline) {
      document.getElementById('mal-form-wrap')?.classList.remove('hidden');
      if (statusEl) {
        statusEl.textContent = '⚠️ Điện thoại Android cần lưu Mã PIN hoặc Hình vẽ Pattern trước để hệ thống tự mở khóa & đăng nhập 1-chạm!';
        statusEl.classList.remove('hidden');
      }
    }

    if (!data.supported) {
      pill.className = 'pill pill-off';
      pill.textContent = data.platform === 'android' ? 'Không áp dụng (Android)' : 'Cấu hình thủ công';
      if (data.note && statusEl) {
        statusEl.textContent = `ℹ️ ${data.note}`;
        statusEl.classList.remove('hidden');
      }
      return;
    }

    if (data.enabled) {
      pill.className = 'pill pill-ok';
      const extras = [
        data.tunlinkAutoStart ? 'TunLink' : '',
        data.lingerEnabled ? 'Linger' : '',
        data.screenLockDisabled ? 'Không khóa MH' : ''
      ].filter(Boolean);
      pill.textContent = `✅ Đang bật (${data.username || data.currentUser || 'Auto'})${extras.length ? ` + ${extras.join(' + ')}` : ''}`;
    } else {
      pill.className = 'pill pill-off';
      pill.textContent = data.offline ? 'Máy Offline' : '⚪ Đang tắt';
    }
  } catch {
    pill.textContent = 'Lỗi kết nối';
  }
}

document.getElementById('msw-grid')?.addEventListener('click', async (e) => {
  const openBtn = e.target.closest('button[data-android-open]');
  if (openBtn && !openBtn.disabled) {
    const pkg = openBtn.dataset.androidOpen;
    const targetNodeId = document.getElementById('ctrl-target-node')?.value;
    try {
      const res = await fetch('/api/mesh/mobile/open-app', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetNodeId, packageName: pkg })
      });
      const data = await res.json().catch(() => ({}));
      showToast(res.ok && data.ok !== false ? `▶️ Đã mở ${pkg} trên Android!` : `❌ ${data.error || 'Không mở được app.'}`);
    } catch (err) {
      showToast(`❌ ${err.message}`);
    }
    return;
  }

  const uninstBtn = e.target.closest('button[data-android-uninstall]');
  if (uninstBtn && !uninstBtn.disabled) {
    const pkg = uninstBtn.dataset.androidUninstall;
    const lbl = uninstBtn.dataset.androidLabel || pkg;
    const targetNodeId = document.getElementById('ctrl-target-node')?.value;
    if (!confirm(`Gỡ cài đặt "${lbl}" (${pkg}) khỏi điện thoại Android?`)) return;
    uninstBtn.disabled = true;
    try {
      const res = await fetch('/api/mesh/mobile/uninstall-app', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetNodeId, packageName: pkg, autoConfirm: true })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok !== false) {
        showToast(`🗑️ ${data.message || `Đã gửi lệnh gỡ ${lbl}!`}`);
        setTimeout(() => loadMachineSoftware(targetNodeId), 2200);
      } else {
        showToast(`❌ ${data.error || 'Không gỡ được ứng dụng.'}`);
      }
    } catch (err) {
      showToast(`❌ ${err.message}`);
    } finally {
      uninstBtn.disabled = false;
    }
    return;
  }

  if (e.target.closest('#btn-android-upload-apk')) {
    document.getElementById('inp-android-upload-apk')?.click();
    return;
  }

  const useEngBtn = e.target.closest('button[data-msw-use-engine]');
  if (useEngBtn && !useEngBtn.disabled) {
    const targetNodeId = document.getElementById('ctrl-target-node')?.value || activeHomeDetailNodeId;
    const eng = useEngBtn.dataset.mswUseEngine;
    if (targetNodeId && eng) {
      const targetNode = (meshData?.nodes || []).find((n) => n.nodeId === targetNodeId);
      const syncLead = Boolean(targetNode?.isSelf || targetNodeId === meshData?.swarm?.leadAi?.nodeId);
      window.setNodeLocalEngine(targetNodeId, eng, { manageRuntime: true, syncLeadAi: syncLead });
    }
    return;
  }

  const updBtn = e.target.closest('button[data-msw-update]');
  if (updBtn && !updBtn.disabled) {
    triggerMachineSoftwareUpdate(updBtn.dataset.mswUpdate, updBtn);
    return;
  }

  const btn = e.target.closest('button[data-msw-install]');
  if (!btn || btn.disabled) return;
  triggerMachineSoftwareInstall(btn.dataset.mswInstall, btn);
});

document.getElementById('msw-grid')?.addEventListener('input', (e) => {
  if (e.target?.id === 'android-app-search') {
    androidAppSearchQuery = e.target.value || '';
    const caret = e.target.selectionStart;
    renderMachineSoftwareItems();
    const nextInp = document.getElementById('android-app-search');
    if (nextInp) {
      nextInp.focus();
      if (typeof caret === 'number') nextInp.setSelectionRange(caret, caret);
    }
  }
});

document.getElementById('msw-grid')?.addEventListener('change', async (e) => {
  if (e.target?.id === 'chk-android-sys-apps') {
    androidIncludeSystemApps = Boolean(e.target.checked);
    await loadMachineSoftware();
    return;
  }
  if (e.target?.id === 'inp-android-upload-apk') {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const targetNodeId = document.getElementById('ctrl-target-node')?.value;
    const statusEl = document.getElementById('msw-status-msg');
    const showMsg = (txt) => {
      if (statusEl) { statusEl.textContent = txt; statusEl.classList.remove('hidden'); }
    };
    try {
      showMsg(`⏳ Đang đẩy ${file.name} (${Math.round(file.size / 1024)} KB) lên Android...`);
      const ab = await file.arrayBuffer();
      const bytes = new Uint8Array(ab);
      const chunkSize = 512 * 1024;
      const totalParts = Math.max(1, Math.ceil(bytes.length / chunkSize));
      const toB64 = (u8) => {
        let bin = '';
        for (let i = 0; i < u8.length; i += 0x8000) {
          bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
        }
        return btoa(bin);
      };
      if (totalParts === 1) {
        const upRes = await fetch('/api/mesh/mobile/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetNodeId,
            path: '/sdcard/Download/.tunlink-pc-install.apk',
            contentBase64: toB64(bytes)
          })
        });
        if (!upRes.ok) throw new Error('Upload APK thất bại');
      } else {
        for (let p = 0; p < totalParts; p++) {
          showMsg(`⏳ Đang gửi phần ${p + 1}/${totalParts} của ${file.name}...`);
          const slice = bytes.subarray(p * chunkSize, (p + 1) * chunkSize);
          const upRes = await fetch('/api/mesh/mobile/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              targetNodeId,
              path: `/sdcard/Download/.tl_apk_${String(p).padStart(2, '0')}`,
              contentBase64: toB64(slice)
            })
          });
          if (!upRes.ok) throw new Error(`Upload phần ${p + 1} thất bại`);
        }
        const joinRes = await fetch('/api/mesh/mobile/shell', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetNodeId,
            command: 'cat /sdcard/Download/.tl_apk_* > /sdcard/Download/.tunlink-pc-install.apk && rm -f /sdcard/Download/.tl_apk_*'
          })
        });
        if (!joinRes.ok) throw new Error('Ghép file APK trên Android thất bại');
      }
      showMsg(`📦 Đang cài ${file.name} lên Android (tự xác nhận)...`);
      const instRes = await fetch('/api/mesh/mobile/install-apk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetNodeId,
          path: '/sdcard/Download/.tunlink-pc-install.apk',
          autoConfirm: true
        })
      });
      const instData = await instRes.json().catch(() => ({}));
      if (!instRes.ok || instData.ok === false) {
        throw new Error(instData.error || 'Không cài được APK.');
      }
      showMsg(`✅ ${instData.message || `Đã cài ${file.name}!`}`);
      showToast(`✅ ${instData.message || `Đã kích hoạt cài ${file.name} trên Android!`}`);
      setTimeout(() => loadMachineSoftware(targetNodeId), 4000);
    } catch (err) {
      showMsg(`❌ ${err.message}`);
      showToast(`❌ ${err.message}`);
    }
  }
});

document.getElementById('btn-msw-refresh')?.addEventListener('click', () => {
  loadMachineSoftware();
  showToast('🔄 Đã quét lại phần mềm của máy!');
});

document.getElementById('btn-msw-check-updates')?.addEventListener('click', (e) => {
  checkMachineSoftwareUpdatesOnTarget(true, e.currentTarget);
});

document.getElementById('btn-msw-update-all')?.addEventListener('click', (e) => {
  const nodeId = document.getElementById('ctrl-target-node')?.value;
  const node = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  const label = node?.nodeName || nodeId;
  const updatableCount = (lastMachineSoftwareData?.items || []).filter((i) => i.installed && i.updateAvailable && i.canAutoUpdate !== false).length;
  const promptMsg = updatableCount > 0
    ? `Cập nhật ${updatableCount} phần mềm đã có bản mới trên máy "${label}"?`
    : `Kiểm tra bản mới và cập nhật đồng loạt tất cả phần mềm có bản cập nhật trên máy "${label}"?`;
  if (!confirm(promptMsg)) return;
  triggerMachineSoftwareUpdate('all-updates', e.currentTarget, { updateAllInstalled: false });
});

document.getElementById('btn-msw-install-all')?.addEventListener('click', (e) => {
  const nodeId = document.getElementById('ctrl-target-node')?.value;
  const node = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  const label = node?.nodeName || nodeId;
  if (!confirm(`Cài tất cả các phần mềm thiết yếu còn thiếu trên máy "${label}"?`)) return;
  triggerMachineSoftwareInstall('all-essentials', e.currentTarget);
});

window.installSingleMachineSoftware = async function (nodeId, pkgId) {
  const sel = document.getElementById('ctrl-target-node');
  if (sel && nodeId && sel.value !== nodeId) sel.value = nodeId;
  await triggerMachineSoftwareInstall(pkgId, null);
  if (typeof loadMachineReadiness === 'function') {
    loadMachineReadiness(nodeId || sel?.value);
  }
};

function setMsetPairActive(activeId, inactiveId) {
  const activeEl = activeId ? document.getElementById(activeId) : null;
  const inactiveEl = inactiveId ? document.getElementById(inactiveId) : null;
  if (activeEl) {
    activeEl.classList.add('is-active');
    activeEl.setAttribute('aria-pressed', 'true');
  }
  if (inactiveEl) {
    inactiveEl.classList.remove('is-active');
    inactiveEl.setAttribute('aria-pressed', 'false');
  }
}

function clearAllMsetActiveHighlights() {
  setMsetPairActive(null, 'btn-mset-sleep-off');
  setMsetPairActive(null, 'btn-mset-sleep-on');
  setMsetPairActive(null, 'btn-mset-shutdown-off');
  setMsetPairActive(null, 'btn-mset-shutdown-on');
  setMsetPairActive(null, 'btn-mset-screen-off');
  setMsetPairActive(null, 'btn-mset-screen-on');
  setMsetPairActive(null, 'btn-mset-lid-ignore');
  setMsetPairActive(null, 'btn-mset-lid-sleep');
  setMsetPairActive(null, 'btn-mset-plan-perf');
  setMsetPairActive(null, 'btn-mset-plan-bal');
  setMsetPairActive(null, 'btn-mset-display-off');
  setMsetPairActive(null, 'btn-mset-display-on');
  document.getElementById('btn-mset-always-on')?.classList.remove('is-active');
}

function applyOptimisticMachineSettingUi(action) {
  const sleepLbl = document.getElementById('mset-sleep-state');
  const shutLbl = document.getElementById('mset-shutdown-state');
  const scrLbl = document.getElementById('mset-screen-state');
  const lidLbl = document.getElementById('mset-lid-state');
  const planLbl = document.getElementById('mset-plan-state');
  const alwaysBtn = document.getElementById('btn-mset-always-on');

  if (action === 'screen_off') {
    setMsetPairActive('btn-mset-display-off', 'btn-mset-display-on');
  } else if (action === 'screen_on') {
    setMsetPairActive('btn-mset-display-on', 'btn-mset-display-off');
  } else if (action === 'disable_auto_sleep') {
    setMsetPairActive('btn-mset-sleep-off', 'btn-mset-sleep-on');
    if (sleepLbl) { sleepLbl.textContent = 'Auto Sleep: ✅ Đã tắt (Never)'; sleepLbl.className = 'mset-state-lbl is-safe'; }
  } else if (action === 'enable_auto_sleep') {
    setMsetPairActive('btn-mset-sleep-on', 'btn-mset-sleep-off');
    alwaysBtn?.classList.remove('is-active');
    if (sleepLbl) { sleepLbl.textContent = 'Auto Sleep: ⚠️ Đang bật (30p/15p)'; sleepLbl.className = 'mset-state-lbl is-warn'; }
  } else if (action === 'disable_auto_shutdown') {
    setMsetPairActive('btn-mset-shutdown-off', 'btn-mset-shutdown-on');
    if (shutLbl) { shutLbl.textContent = 'Auto Shutdown: ✅ Đã tắt Auto Hibernate'; shutLbl.className = 'mset-state-lbl is-safe'; }
  } else if (action === 'enable_auto_shutdown') {
    setMsetPairActive('btn-mset-shutdown-on', 'btn-mset-shutdown-off');
    alwaysBtn?.classList.remove('is-active');
    if (shutLbl) { shutLbl.textContent = 'Auto Shutdown: ⚠️ Hibernate sau 60p'; shutLbl.className = 'mset-state-lbl is-warn'; }
  } else if (action === 'disable_auto_screen_off') {
    setMsetPairActive('btn-mset-screen-off', 'btn-mset-screen-on');
    if (scrLbl) { scrLbl.textContent = 'Tự tắt MH: ✅ Không tự tắt màn hình'; scrLbl.className = 'mset-state-lbl is-safe'; }
  } else if (action === 'enable_auto_screen_off') {
    setMsetPairActive('btn-mset-screen-on', 'btn-mset-screen-off');
    if (scrLbl) { scrLbl.textContent = 'Tự tắt MH: ⏱️ Tắt sau 15p'; scrLbl.className = 'mset-state-lbl is-warn'; }
  } else if (action === 'lid_ignore') {
    setMsetPairActive('btn-mset-lid-ignore', 'btn-mset-lid-sleep');
    if (lidLbl) { lidLbl.textContent = 'Gập máy: ✅ Không Sleep khi gập'; lidLbl.className = 'mset-state-lbl is-safe'; }
  } else if (action === 'lid_sleep') {
    setMsetPairActive('btn-mset-lid-sleep', 'btn-mset-lid-ignore');
    alwaysBtn?.classList.remove('is-active');
    if (lidLbl) { lidLbl.textContent = 'Gập máy: ⚠️ Sleep khi gập'; lidLbl.className = 'mset-state-lbl is-warn'; }
  } else if (action === 'power_plan_performance') {
    setMsetPairActive('btn-mset-plan-perf', 'btn-mset-plan-bal');
    if (planLbl) planLbl.textContent = 'Nguồn: 🚀 Hiệu năng cao';
  } else if (action === 'power_plan_balanced') {
    setMsetPairActive('btn-mset-plan-bal', 'btn-mset-plan-perf');
    if (planLbl) planLbl.textContent = 'Nguồn: ⚖️ Cân bằng';
  } else if (action === 'always_on_mode') {
    setMsetPairActive('btn-mset-sleep-off', 'btn-mset-sleep-on');
    setMsetPairActive('btn-mset-shutdown-off', 'btn-mset-shutdown-on');
    setMsetPairActive('btn-mset-screen-off', 'btn-mset-screen-on');
    setMsetPairActive('btn-mset-lid-ignore', 'btn-mset-lid-sleep');
    alwaysBtn?.classList.add('is-active');
    document.getElementById('btn-mset-always-off')?.classList.remove('hidden');
    if (sleepLbl) { sleepLbl.textContent = 'Auto Sleep: ✅ Đã tắt (OS Guard)'; sleepLbl.className = 'mset-state-lbl is-safe'; }
    if (shutLbl) { shutLbl.textContent = 'Auto Shutdown: ✅ Đã tắt (OS Guard)'; shutLbl.className = 'mset-state-lbl is-safe'; }
    if (scrLbl) { scrLbl.textContent = 'Tự tắt MH: ✅ Không tự tắt (OS Guard)'; scrLbl.className = 'mset-state-lbl is-safe'; }
    if (lidLbl) { lidLbl.textContent = 'Gập máy: ✅ Không Sleep khi gập (OS Guard)'; lidLbl.className = 'mset-state-lbl is-safe'; }
  } else if (action === 'disable_always_on_mode') {
    setMsetPairActive('btn-mset-sleep-on', 'btn-mset-sleep-off');
    setMsetPairActive('btn-mset-screen-on', 'btn-mset-screen-off');
    setMsetPairActive('btn-mset-lid-sleep', 'btn-mset-lid-ignore');
    alwaysBtn?.classList.remove('is-active');
    document.getElementById('btn-mset-always-off')?.classList.add('hidden');
    if (sleepLbl) { sleepLbl.textContent = 'Auto Sleep: ⚠️ Đang bật (30p/15p)'; sleepLbl.className = 'mset-state-lbl is-warn'; }
    if (scrLbl) { scrLbl.textContent = 'Tự tắt MH: ⏱️ Tắt sau 15p'; scrLbl.className = 'mset-state-lbl is-warn'; }
    if (lidLbl) { lidLbl.textContent = 'Gập máy: ⚠️ Sleep khi gập'; lidLbl.className = 'mset-state-lbl is-warn'; }
  }
}

function renderMachineSettings(data) {
  const box = document.getElementById('machine-settings-box');
  const pill = document.getElementById('mset-summary-pill');
  const brightBadge = document.getElementById('mset-brightness-badge');
  const brightRange = document.getElementById('mset-brightness-range');
  const brightValEl = document.getElementById('mset-brightness-val');
  const sleepLbl = document.getElementById('mset-sleep-state');
  const shutLbl = document.getElementById('mset-shutdown-state');
  const scrLbl = document.getElementById('mset-screen-state');
  const lidLbl = document.getElementById('mset-lid-state');
  const planLbl = document.getElementById('mset-plan-state');
  const alwaysBtn = document.getElementById('btn-mset-always-on');
  if (!box || !pill) return;
  const androidKaBox = document.getElementById('mset-android-keepalive-box');

  if (!data || data.offline) {
    pill.className = 'pill pill-off';
    pill.textContent = data?.offline ? 'Máy Offline' : 'Chưa có dữ liệu';
    clearAllMsetActiveHighlights();
    androidKaBox?.classList.add('hidden');
    return;
  }
  if (data.unsupported) {
    pill.className = 'pill pill-off';
    pill.textContent = 'Không áp dụng (Mobile)';
    clearAllMsetActiveHighlights();
    androidKaBox?.classList.add('hidden');
    return;
  }
  if (data.peerNeedsUpdate) {
    pill.className = 'pill pill-blue';
    pill.textContent = `${getOsBadgeIcon(data.platform)} Sẵn sàng (Chế độ tương thích)`;
    clearAllMsetActiveHighlights();
    androidKaBox?.classList.add('hidden');
    return;
  }

  const sleepOff = Boolean(data.autoSleep?.disabled);
  const shutOff = Boolean(data.autoShutdown?.disabled);
  const scrOff = Boolean(data.autoScreenOff?.disabled);
  const lidOff = Boolean(data.lidAction?.ignoreOnLidClose);
  const guardActive = Boolean(data.powerGuard?.active);
  const isAlwaysOn = sleepOff && shutOff && (!data.lidAction?.supported || lidOff);
  const alwaysOffBtn = document.getElementById('btn-mset-always-off');
  if (androidKaBox) {
    if (data.platform === 'android' && data.keepAlive) {
      const ka = data.keepAlive;
      androidKaBox.classList.remove('hidden');
      const kaMeta = document.getElementById('mset-android-ka-meta');
      if (kaMeta) {
        const battOk = ka.batteryUnrestricted ? 'Pin mở' : 'Nên mở tối ưu pin';
        kaMeta.textContent = `${ka.serviceRunning ? '🟢 Đang chạy' : '🟡 Đang dừng'} • Hồi sinh: ${ka.restartCount || 0} • ${battOk}`;
        kaMeta.className = `pill ${ka.serviceRunning ? 'pill-ok' : 'pill-busy'}`;
      }
      const bindKaBtn = (btnId, active, actionName) => {
        const el = document.getElementById(btnId);
        if (!el) return;
        el.classList.toggle('is-active', Boolean(active));
        el.onclick = () => window.sendMachineSetting(actionName, !active);
      };
      bindKaBtn('btn-mset-ka-boot', ka.autoStartOnBoot, 'set_auto_start');
      bindKaBtn('btn-mset-ka-always', ka.alwaysOnBackground, 'set_always_on');
      bindKaBtn('btn-mset-ka-crash', ka.autoRestartOnCrash, 'set_crash_restart');
      bindKaBtn('btn-mset-ka-watchdog', ka.watchdogEnabled, 'set_watchdog');
      bindKaBtn('btn-mset-ka-autoupdate', ka.autoInstallUpdates !== false, 'set_auto_install');
    } else {
      androidKaBox.classList.add('hidden');
    }
  }

  if (isAlwaysOn) {
    pill.className = 'pill pill-ok';
    pill.textContent = guardActive && data.powerGuard?.backend
      ? `⚡ Treo máy 24/7 (OS Guard đang khóa: ${data.powerGuard.backend})`
      : '⚡ Treo máy 24/7 (Đã tắt Sleep/Shutdown)';
  } else {
    pill.className = 'pill pill-blue';
    pill.textContent = guardActive && data.powerGuard?.backend
      ? `${getOsBadgeIcon(data.platform)} OS Guard đang khóa (${data.powerGuard.backend})`
      : `${getOsBadgeIcon(data.platform)} Đã kết nối cài đặt`;
  }
  if (alwaysBtn) alwaysBtn.classList.toggle('is-active', isAlwaysOn);
  if (alwaysOffBtn) alwaysOffBtn.classList.toggle('hidden', !(isAlwaysOn || guardActive));

  if (brightBadge) {
    if (data.brightness?.supported && typeof data.brightness?.percent === 'number') {
      brightBadge.textContent = `☀️ ${data.brightness.percent}%`;
      brightBadge.classList.remove('hidden');
      if (brightRange) brightRange.value = String(data.brightness.percent);
      if (brightValEl) brightValEl.textContent = `${data.brightness.percent}%`;
    } else {
      brightBadge.classList.add('hidden');
    }
  }

  if (sleepLbl) {
    const guardTag = data.autoSleep?.guardActive ? ' • OS Guard' : '';
    const txt = data.autoSleep?.supported
      ? (sleepOff ? `✅ Đã tắt Auto Sleep (Never${guardTag})` : `⚠️ Đang bật (${data.autoSleep.acMinutes ?? '?'}p AC)`)
      : 'Chưa rõ';
    sleepLbl.textContent = `Auto Sleep: ${txt}`;
    sleepLbl.className = `mset-state-lbl ${sleepOff ? 'is-safe' : 'is-warn'}`;
    if (data.autoSleep?.supported) {
      setMsetPairActive(sleepOff ? 'btn-mset-sleep-off' : 'btn-mset-sleep-on', sleepOff ? 'btn-mset-sleep-on' : 'btn-mset-sleep-off');
    }
  }
  if (shutLbl) {
    const guardTag = data.autoShutdown?.guardActive ? ' • OS Guard' : '';
    const txt = data.autoShutdown?.scheduled
      ? '⏱️ Đã hẹn giờ Shutdown'
      : data.autoShutdown?.supported
      ? (shutOff ? `✅ Đã tắt Auto Hibernate/Shutdown${guardTag ? ` (${guardTag.slice(3)})` : ''}` : `⚠️ Hibernate sau ${data.autoShutdown.hibernateAcMinutes ?? '?'}p`)
      : 'Sẵn sàng hủy';
    shutLbl.textContent = `Auto Shutdown: ${txt}`;
    shutLbl.className = `mset-state-lbl ${shutOff && !data.autoShutdown?.scheduled ? 'is-safe' : 'is-warn'}`;
    if (data.autoShutdown?.supported) {
      setMsetPairActive(shutOff && !data.autoShutdown?.scheduled ? 'btn-mset-shutdown-off' : 'btn-mset-shutdown-on', shutOff && !data.autoShutdown?.scheduled ? 'btn-mset-shutdown-on' : 'btn-mset-shutdown-off');
    }
  }
  if (scrLbl) {
    const guardTag = data.autoScreenOff?.guardActive ? ' • OS Guard' : '';
    const txt = data.autoScreenOff?.supported
      ? (scrOff ? `✅ Không tự tắt màn hình${guardTag ? ` (${guardTag.slice(3)})` : ''}` : `⏱️ Tắt sau ${data.autoScreenOff.acMinutes ?? '?'}p`)
      : '--';
    scrLbl.textContent = `Tự tắt MH: ${txt}`;
    scrLbl.className = `mset-state-lbl ${scrOff ? 'is-safe' : (data.autoScreenOff?.supported ? 'is-warn' : '')}`;
    if (data.autoScreenOff?.supported) {
      setMsetPairActive(scrOff ? 'btn-mset-screen-off' : 'btn-mset-screen-on', scrOff ? 'btn-mset-screen-on' : 'btn-mset-screen-off');
    }
  }
  if (lidLbl) {
    const guardTag = data.lidAction?.guardActive ? ' • OS Guard' : '';
    const txt = data.lidAction?.supported
      ? (lidOff ? `✅ Không Sleep khi gập máy${guardTag ? ` (${guardTag.slice(3)})` : ''}` : '⚠️ Đang Sleep khi gập máy')
      : 'Không có nắp gập (Desktop)';
    lidLbl.textContent = `Gập máy: ${txt}`;
    lidLbl.className = `mset-state-lbl ${lidOff ? 'is-safe' : (data.lidAction?.supported ? 'is-warn' : '')}`;
    if (data.lidAction?.supported) {
      setMsetPairActive(lidOff ? 'btn-mset-lid-ignore' : 'btn-mset-lid-sleep', lidOff ? 'btn-mset-lid-sleep' : 'btn-mset-lid-ignore');
    } else {
      setMsetPairActive(null, 'btn-mset-lid-ignore');
      setMsetPairActive(null, 'btn-mset-lid-sleep');
    }
  }
  if (planLbl) {
    const pMap = { high_performance: '🚀 Hiệu năng cao', balanced: '⚖️ Cân bằng', power_saver: '🌱 Tiết kiệm pin' };
    planLbl.textContent = `Nguồn: ${data.powerPlan?.supported ? (pMap[data.powerPlan.current] || data.powerPlan.current) : 'Mặc định OS'}`;
    if (data.powerPlan?.supported) {
      if (data.powerPlan.current === 'high_performance') {
        setMsetPairActive('btn-mset-plan-perf', 'btn-mset-plan-bal');
      } else if (data.powerPlan.current === 'balanced') {
        setMsetPairActive('btn-mset-plan-bal', 'btn-mset-plan-perf');
      } else {
        setMsetPairActive(null, 'btn-mset-plan-perf');
        setMsetPairActive(null, 'btn-mset-plan-bal');
      }
    }
  }
}

async function loadMachineSettings(nodeId) {
  const targetId = nodeId || document.getElementById('ctrl-target-node')?.value;
  const pill = document.getElementById('mset-summary-pill');
  const statusEl = document.getElementById('mset-status-msg');
  if (!targetId || !pill) return;
  pill.className = 'pill pill-off';
  pill.textContent = 'Đang kiểm tra...';
  if (statusEl) { statusEl.classList.add('hidden'); statusEl.textContent = ''; }
  try {
    const res = await meshOrLocalFetch(targetId, {
      localPath: '/api/machine/settings',
      meshPath: `/api/mesh/machine/settings?nodeId=${encodeURIComponent(targetId)}`
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 403 && data?.code === 'CONTROL_PERMISSION_REQUIRED') {
        pill.className = 'pill pill-busy';
        pill.textContent = '🔒 Cần cấp quyền ĐK';
        return;
      }
      pill.textContent = 'Không đọc được';
      return;
    }
    renderMachineSettings(data);
  } catch {
    pill.textContent = 'Lỗi kết nối';
  }
}

window.sendMachineSetting = async function (action, value = null, overrideNodeId = null) {
  const targetNodeId = overrideNodeId || document.getElementById('ctrl-target-node')?.value;
  const statusEl = document.getElementById('mset-status-msg');
  if (!targetNodeId || !action) return;
  const node = (meshData?.nodes || []).find((n) => n.nodeId === targetNodeId);
  const label = node?.nodeName || targetNodeId;

  if (statusEl) {
    statusEl.textContent = '⏳ Đang áp dụng cài đặt lên máy...';
    statusEl.classList.remove('hidden');
  }
  try {
    const res = await meshOrLocalFetch(targetNodeId, {
      localPath: '/api/machine/settings',
      meshPath: '/api/mesh/machine/settings',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      localBody: JSON.stringify({ action, value }),
      meshBody: JSON.stringify({ targetNodeId, action, value })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      if (handleControlPermissionError(res, data, targetNodeId, label, () => window.sendMachineSetting(action, value, overrideNodeId))) {
        return;
      }
      const errMsg = data.error || 'Không thực hiện được cài đặt.';
      if (statusEl) { statusEl.textContent = `❌ ${errMsg}`; statusEl.classList.remove('hidden'); }
      showToast(`❌ ${errMsg}`);
      return;
    }
    if (data.settings) {
      renderMachineSettings(data.settings);
      if (action === 'screen_off' || action === 'screen_on') applyOptimisticMachineSettingUi(action);
    } else {
      applyOptimisticMachineSettingUi(action);
    }
    if (typeof data.brightnessPercent === 'number') {
      const brightBadge = document.getElementById('mset-brightness-badge');
      const brightRange = document.getElementById('mset-brightness-range');
      const brightValEl = document.getElementById('mset-brightness-val');
      if (brightBadge) {
        brightBadge.textContent = `☀️ ${data.brightnessPercent}%`;
        brightBadge.classList.remove('hidden');
      }
      if (brightRange) brightRange.value = String(data.brightnessPercent);
      if (brightValEl) brightValEl.textContent = `${data.brightnessPercent}%`;
    }
    const okMsg = data.message || `Đã cập nhật cài đặt trên ${label}!`;
    if (statusEl) { statusEl.textContent = `✅ ${okMsg}`; statusEl.classList.remove('hidden'); }
    showToast(`⚙️ ${okMsg}`);
  } catch (err) {
    if (statusEl) { statusEl.textContent = `❌ ${err.message}`; statusEl.classList.remove('hidden'); }
    showToast(`❌ ${err.message}`);
  }
};

document.getElementById('btn-remote-always-on')?.addEventListener('click', () => {
  if (remoteState?.nodeId) window.sendMachineSetting('always_on_mode', null, remoteState.nodeId);
});
document.getElementById('btn-remote-lid-ignore')?.addEventListener('click', () => {
  if (remoteState?.nodeId) window.sendMachineSetting('lid_ignore', null, remoteState.nodeId);
});
document.getElementById('btn-remote-screen-on')?.addEventListener('click', () => {
  if (remoteState?.nodeId) window.sendMachineSetting('screen_on', null, remoteState.nodeId);
});

document.getElementById('mset-brightness-range')?.addEventListener('input', (e) => {
  const valEl = document.getElementById('mset-brightness-val');
  if (valEl) valEl.textContent = `${e.target.value}%`;
});

document.getElementById('btn-mset-refresh')?.addEventListener('click', () => {
  loadMachineSettings();
  showToast('🔄 Đã làm mới cài đặt màn hình & nguồn máy!');
});

document.getElementById('btn-mset-brightness-apply')?.addEventListener('click', () => {
  const val = Number(document.getElementById('mset-brightness-range')?.value || 80);
  window.sendMachineSetting('brightness_set', val);
});

function toggleAutoLoginForm(forceOpen = null) {
  const wrap = document.getElementById('mal-form-wrap');
  if (!wrap) return;
  const shouldOpen = forceOpen === null ? wrap.classList.contains('hidden') : Boolean(forceOpen);
  wrap.classList.toggle('hidden', !shouldOpen);
  if (shouldOpen) {
    wrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    document.getElementById('mal-password')?.focus();
  }
}

document.getElementById('btn-mal-toggle-form')?.addEventListener('click', () => toggleAutoLoginForm());
document.getElementById('btn-quick-autologin')?.addEventListener('click', () => toggleAutoLoginForm(true));

document.getElementById('mal-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const targetNodeId = document.getElementById('ctrl-target-node')?.value;
  const isAndroid = lastAutoLoginPlatform === 'android';
  const username = document.getElementById('mal-username')?.value.trim() || (isAndroid ? 'Android Keyguard' : '');
  const password = document.getElementById('mal-password')?.value || '';
  const lockType = isAndroid ? (document.getElementById('mal-lock-type')?.value || 'pin') : '';
  const domain = document.getElementById('mal-domain')?.value.trim() || '';
  const savePassword = document.getElementById('mal-save-password')?.checked !== false;
  const btn = document.getElementById('btn-mal-enable');
  const statusEl = document.getElementById('mal-status-msg');
  if (!targetNodeId || (!isAndroid && !username) || (!password && !lastAutoLoginHasSavedPassword)) {
    return showToast(isAndroid ? '⚠️ Hãy nhập Mã PIN hoặc vẽ Hình vẽ Pattern trước khi lưu.' : '⚠️ Vui lòng nhập đầy đủ Username và Password của máy đích.');
  }

  const origText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang cấu hình...'; }
  if (statusEl) {
    statusEl.textContent = isAndroid
      ? '⏳ Đang lưu Mã PIN / Pattern mở khóa màn hình lên điện thoại Android...'
      : '⏳ Đang thiết lập Tự động đăng nhập & Tự khởi chạy TunLink trên máy đích (Windows có thể hiện hộp thoại Admin UAC)...';
    statusEl.classList.remove('hidden');
  }

  try {
    const res = await meshOrLocalFetch(targetNodeId, {
      localPath: '/api/machine/autologin',
      meshPath: '/api/mesh/machine/autologin',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      localBody: JSON.stringify({
        enabled: true,
        username,
        password,
        lockType,
        domain,
        sudoPassword: password,
        savePassword
      }),
      meshBody: JSON.stringify({
        targetNodeId,
        enabled: true,
        username,
        password,
        lockType,
        domain,
        sudoPassword: password,
        savePassword
      })
    });
    const data = await res.json().catch(() => ({}));
    const pwInput = document.getElementById('mal-password');
    if (pwInput) pwInput.value = '';

    if (!res.ok || data.ok === false) {
      if (handleControlPermissionError(res, data, targetNodeId, '', () => loadMachineSetupPanel(targetNodeId))) {
        return;
      }
      const errMsg = data.error || 'Không thiết lập được tự động đăng nhập.';
      if (statusEl) { statusEl.textContent = `❌ ${errMsg}`; statusEl.classList.remove('hidden'); }
      showToast(`❌ ${errMsg}`);
      return;
    }
    const okMsg = data.message || 'Đã bật Tự động đăng nhập + Auto-Start TunLink!';
    if (statusEl) { statusEl.textContent = `✅ ${okMsg}`; statusEl.classList.remove('hidden'); }
    showToast(`✅ ${okMsg}`);
    await loadMachineAutoLogin(targetNodeId);
    await loadMachineSoftware(targetNodeId);
  } catch (err) {
    if (statusEl) { statusEl.textContent = `❌ ${err.message}`; statusEl.classList.remove('hidden'); }
    showToast(`❌ ${err.message}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = origText; }
  }
});

document.getElementById('btn-mal-save-cred')?.addEventListener('click', async (e) => {
  const targetNodeId = document.getElementById('ctrl-target-node')?.value;
  const isAndroid = lastAutoLoginPlatform === 'android';
  const username = document.getElementById('mal-username')?.value.trim() || (isAndroid ? 'Android Keyguard' : '');
  const password = document.getElementById('mal-password')?.value || '';
  const lockType = isAndroid ? (document.getElementById('mal-lock-type')?.value || 'pin') : '';
  const domain = document.getElementById('mal-domain')?.value.trim() || '';
  const statusEl = document.getElementById('mal-status-msg');
  if (!targetNodeId || !password) {
    return showToast(isAndroid ? '⚠️ Hãy nhập Mã PIN hoặc vẽ Hình vẽ Pattern trước khi bấm Lưu.' : '⚠️ Nhập mật khẩu hệ điều hành vào ô Password trước khi bấm Lưu.');
  }

  const btn = e.currentTarget;
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Đang xác thực & lưu...';
  try {
    const res = await meshOrLocalFetch(targetNodeId, {
      localPath: '/api/machine/credentials',
      meshPath: '/api/mesh/machine/credentials',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      localBody: JSON.stringify({
        action: 'save',
        username,
        password,
        lockType,
        domain,
        enableAutoLogin: false,
        disableScreenLock: true
      }),
      meshBody: JSON.stringify({
        targetNodeId,
        action: 'save',
        username,
        password,
        lockType,
        domain,
        enableAutoLogin: false,
        disableScreenLock: true
      })
    });
    const data = await res.json().catch(() => ({}));
    const pwInput = document.getElementById('mal-password');
    if (pwInput) pwInput.value = '';
    if (!res.ok || data.ok === false) {
      if (handleControlPermissionError(res, data, targetNodeId, '', () => loadMachineSetupPanel(targetNodeId))) {
        return;
      }
      const errMsg = data.error || 'Không lưu được mật khẩu điều khiển.';
      if (statusEl) { statusEl.textContent = `❌ ${errMsg}`; statusEl.classList.remove('hidden'); }
      showToast(`❌ ${errMsg}`);
      return;
    }
    const okMsg = data.message || 'Đã lưu mật khẩu điều khiển mã hóa!';
    if (statusEl) { statusEl.textContent = `✅ ${okMsg}`; statusEl.classList.remove('hidden'); }
    showToast(`✅ ${okMsg}`);
    await loadMachineAutoLogin(targetNodeId);
    await loadMachineSettings(targetNodeId);
  } catch (err) {
    if (statusEl) { statusEl.textContent = `❌ ${err.message}`; statusEl.classList.remove('hidden'); }
    showToast(`❌ ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
});

document.getElementById('btn-mal-clear-cred')?.addEventListener('click', async (e) => {
  const targetNodeId = document.getElementById('ctrl-target-node')?.value;
  const statusEl = document.getElementById('mal-status-msg');
  if (!targetNodeId) return;
  if (!confirm('Xóa mật khẩu điều khiển (Admin/Sudo) đã lưu trên máy này?')) return;

  const btn = e.currentTarget;
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Đang xóa...';
  try {
    const res = await meshOrLocalFetch(targetNodeId, {
      localPath: '/api/machine/credentials',
      meshPath: '/api/mesh/machine/credentials',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      localBody: JSON.stringify({ action: 'clear' }),
      meshBody: JSON.stringify({ targetNodeId, action: 'clear' })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      if (handleControlPermissionError(res, data, targetNodeId, '', () => loadMachineSetupPanel(targetNodeId))) {
        return;
      }
      const errMsg = data.error || 'Không xóa được mật khẩu đã lưu.';
      if (statusEl) { statusEl.textContent = `❌ ${errMsg}`; statusEl.classList.remove('hidden'); }
      showToast(`❌ ${errMsg}`);
      return;
    }
    const okMsg = data.message || 'Đã xóa mật khẩu đã lưu!';
    if (statusEl) { statusEl.textContent = `✅ ${okMsg}`; statusEl.classList.remove('hidden'); }
    showToast(`✅ ${okMsg}`);
    await loadMachineAutoLogin(targetNodeId);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
});

document.getElementById('btn-mal-disable')?.addEventListener('click', async (e) => {
  const targetNodeId = document.getElementById('ctrl-target-node')?.value;
  const statusEl = document.getElementById('mal-status-msg');
  if (!targetNodeId) return;
  if (!confirm('Tắt chế độ Tự động đăng nhập (Auto-Login) và xóa mật khẩu tự đăng nhập trên máy đích?')) return;

  const btn = e.currentTarget;
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Đang tắt...';
  try {
    const doDisable = async (sudoPassword = '') => {
      const res = await meshOrLocalFetch(targetNodeId, {
        localPath: '/api/machine/autologin',
        meshPath: '/api/mesh/machine/autologin',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        localBody: JSON.stringify({ enabled: false, sudoPassword }),
        meshBody: JSON.stringify({ targetNodeId, enabled: false, sudoPassword })
      });
      const data = await res.json().catch(() => ({}));
      return { res, data };
    };
    let { res, data } = await doDisable('');
    if (data?.needsSudoPassword) {
      const pw = prompt('Nhập mật khẩu sudo của máy Ubuntu/Linux để tắt Tự động đăng nhập:');
      if (!pw) return;
      ({ res, data } = await doDisable(pw));
    }
    if (!res.ok || data.ok === false) {
      if (handleControlPermissionError(res, data, targetNodeId, '', () => loadMachineSetupPanel(targetNodeId))) {
        return;
      }
      const errMsg = data.error || 'Không tắt được tự động đăng nhập.';
      if (statusEl) { statusEl.textContent = `❌ ${errMsg}`; statusEl.classList.remove('hidden'); }
      showToast(`❌ ${errMsg}`);
      return;
    }
    const okMsg = data.message || 'Đã tắt Tự động đăng nhập!';
    if (statusEl) { statusEl.textContent = `✅ ${okMsg}`; statusEl.classList.remove('hidden'); }
    showToast(`✅ ${okMsg}`);
    await loadMachineAutoLogin(targetNodeId);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
});
document.querySelector('.tab-btn[data-tab="tab-control"]')?.addEventListener('click', () => {
  if (activeHomeDetailNodeId) window.closeHomeMachineControl();
});

// ==========================================
// Default Swarm Alliance Settings (in Tab ⚙️ Cài đặt & Bảo mật)
// ==========================================
async function loadAllianceDefaultSettings() {
  const chk = document.getElementById('set-ally-default-enabled');
  const sel = document.getElementById('set-ally-default-scope');
  const bud = document.getElementById('set-ally-default-budget');
  const pill = document.getElementById('set-ally-default-pill');
  if (!chk || !sel) return;
  try {
    const res = await fetch('/api/alliance/defaults');
    if (!res.ok) return;
    const data = await res.json();
    const def = data.defaultChatAlliance || {};
    const groups = (data.privateGroups || []).filter((g) => g && g.active);

    const opts = [
      `<option value="private-only">🔒 Chỉ Nhóm Bạn Riêng (0 Token • Bảo mật nhất)</option>`
    ];
    for (const g of groups) {
      opts.push(`<option value="${escapeHtml(`group:${g.groupId}`)}">👥 Nhóm chỉ định: ${escapeHtml(g.name)} (0 Token • ${g.onlineMembers || 0} online)</option>`);
    }
    opts.push(`<option value="auto-private-first">🌐 Nhóm Bạn ưu tiên + Liên minh Toàn cầu</option>`);
    opts.push(`<option value="public">⛓️ Liên minh Toàn cầu (Blockchain Token)</option>`);
    sel.innerHTML = opts.join('');

    const targetVal = def.defaultScope === 'group' && def.defaultGroupId ? `group:${def.defaultGroupId}` : (def.defaultScope || 'private-only');
    sel.value = Array.from(sel.options).some((o) => o.value === targetVal) ? targetVal : 'private-only';
    chk.checked = Boolean(def.defaultEnabled);
    if (bud) bud.value = String(def.defaultMaxTokenBudget || 4000);
    if (pill) {
      pill.className = `pill ${chk.checked ? 'pill-ok' : 'pill-off'}`;
      pill.textContent = chk.checked ? 'Mặc định: BẬT' : 'Mặc định: TẮT';
    }
  } catch {}
}
window.loadAllianceDefaultSettings = loadAllianceDefaultSettings;

document.getElementById('btn-request-control-access')?.addEventListener('click', () => {
  const nodeId = document.getElementById('ctrl-target-node')?.value || activeHomeDetailNodeId;
  const node = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  if (!node) {
    return showToast('⚠️ Hãy chọn máy cần cấp quyền trước.');
  }
  if (isPhysicalLocalTarget(node.nodeId)) {
    const hubId = meshData?.selfNodeId || '';
    const hubName = getSelfNodeName() || hubId || 'Hub';
    return window.grantHubControlOnLocalAgent(node.nodeId, hubId, hubName, () => {
      if (typeof loadTelemetry === 'function') loadTelemetry().catch(() => {});
      loadMachineSetupPanel(node.nodeId);
    });
  }
  if (typeof openPairKeypadModal === 'function') {
    openPairKeypadModal('control-unlock', {
      targetNodeId: node.nodeId,
      targetNodeName: node.nodeName || node.nodeId,
      onUnlocked: () => {
        if (typeof loadTelemetry === 'function') loadTelemetry().catch(() => {});
        fetchMesh();
      }
    });
  }
});

document.getElementById('btn-save-ally-defaults')?.addEventListener('click', async () => {
  const chk = document.getElementById('set-ally-default-enabled');
  const sel = document.getElementById('set-ally-default-scope');
  const bud = document.getElementById('set-ally-default-budget');
  const applyAll = document.getElementById('set-ally-default-apply-all');
  const rawVal = String(sel?.value || 'private-only');
  const defaultScope = rawVal.startsWith('group:') ? 'group' : rawVal;
  const defaultGroupId = rawVal.startsWith('group:') ? rawVal.slice('group:'.length) : '';
  try {
    const res = await fetch('/api/alliance/defaults', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        defaultEnabled: Boolean(chk?.checked),
        defaultScope,
        defaultGroupId,
        defaultMaxTokenBudget: Number(bud?.value) || 4000,
        applyToAllExistingProjects: Boolean(applyAll?.checked)
      })
    });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      return showToast(`❌ ${data.error || 'Không lưu được cài đặt mặc định Liên minh.'}`);
    }
    if (applyAll) applyAll.checked = false;
    await loadAllianceDefaultSettings();
    showToast(
      chk?.checked
        ? `✅ Đã đặt mặc định BẬT nhờ Liên minh cho Chat mới & Dự án mới${data.clearedOverridesCount ? ` (áp dụng cho cả ${data.clearedOverridesCount} dự án cũ)` : ''}!`
        : `🔒 Đã đặt mặc định TẮT nhờ Liên minh cho Chat mới & Dự án mới!`
    );
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
});

// =========================================================
// MULTI-SWARM MEMBERSHIPS UI (Switcher, Panel, Badges, Leave, Rename, Join Another)
// =========================================================
function getSwarmsList() {
  if (Array.isArray(meshData?.swarms)) return meshData.swarms;
  if (Array.isArray(swarmMembershipsFallback?.swarms)) return swarmMembershipsFallback.swarms;
  return [];
}

function getActiveSwarmIdUi() {
  if (meshData?.activeSwarmId) return meshData.activeSwarmId;
  if (swarmMembershipsFallback?.activeSwarmId) return swarmMembershipsFallback.activeSwarmId;
  const active = getSwarmsList().find((s) => s.isActive);
  return active ? active.swarmId : '';
}

function hasMultiSwarmData() {
  return getSwarmsList().length > 0;
}

function getVisibleMeshNodes(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  if (!hasMultiSwarmData() || showAllSwarmNodes) return list;
  return list.filter((n) => n && (n.isSelf || n.inActiveSwarm !== false));
}

function renderNodeSwarmBadges(node) {
  const swarms = getSwarmsList();
  if (!swarms.length || !Array.isArray(node?.swarmIds) || node.swarmIds.length === 0) return '';
  if (swarms.length <= 1 && node.isSelf) return '';
  const byId = new Map(swarms.map((s) => [s.swarmId, s]));
  const activeId = getActiveSwarmIdUi();
  const badges = [];
  for (const sid of node.swarmIds) {
    const sw = byId.get(sid);
    if (!sw) continue;
    const isAct = sid === activeId;
    badges.push(`<span class="tag tag-swarm ${isAct ? 'tag-swarm-active' : ''}" title="${escapeHtml(sw.name)}">🐝 ${escapeHtml(sw.name)}</span>`);
    if (badges.length >= 3) break;
  }
  const extra = node.swarmIds.filter((sid) => byId.has(sid)).length - badges.length;
  if (extra > 0) {
    badges.push(`<span class="tag tag-swarm">+${extra}</span>`);
  }
  return badges.join('');
}

async function fetchSwarmMembershipsFallback() {
  swarmFallbackAttempted = true;
  try {
    const res = await fetch('/api/swarm/memberships');
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data?.swarms)) {
      swarmMembershipsFallback = data;
      renderMultiSwarmUI();
    }
  } catch {
    // older backend without multi-swarm endpoints
  }
}

function populateSwarmSelectElement(selEl, swarms, activeId) {
  if (!selEl) return;
  const prevVal = selEl.value;
  const activeChanged = lastActiveSwarmIdForSelects !== activeId;
  const html = swarms
    .map((sw) => {
      const roleTag = sw.role === 'owner' ? 'Chủ' : 'Thành viên';
      const label = `🐝 ${sw.name} (${roleTag} • ${sw.onlineCount}/${sw.memberCount} máy)`;
      return `<option value="${escapeHtml(sw.swarmId)}">${escapeHtml(label)}</option>`;
    })
    .join('');
  if (selEl.innerHTML !== html) {
    selEl.innerHTML = html;
  }
  if (!activeChanged && prevVal && swarms.some((s) => s.swarmId === prevVal)) {
    selEl.value = prevVal;
  } else if (activeId && swarms.some((s) => s.swarmId === activeId)) {
    selEl.value = activeId;
  }
}

function renderMultiSwarmUI() {
  const swarms = getSwarmsList();
  const activeId = getActiveSwarmIdUi();
  const headerSwitcher = document.getElementById('header-swarm-switcher');
  const mySwarmsPanel = document.getElementById('my-swarms-panel');
  const homeFilterWrap = document.getElementById('home-show-all-swarms-wrap');
  const nodesFilterWrap = document.getElementById('nodes-show-all-swarms-wrap');
  const qchatSwarmBar = document.getElementById('qchat-swarm-bar');
  const jobSwarmWrap = document.getElementById('swarm-target-swarm-wrap');

  if (!swarms.length) {
    headerSwitcher?.classList.add('hidden');
    mySwarmsPanel?.classList.add('hidden');
    homeFilterWrap?.classList.add('hidden');
    nodesFilterWrap?.classList.add('hidden');
    qchatSwarmBar?.classList.add('hidden');
    jobSwarmWrap?.classList.add('hidden');
    return;
  }

  const activeSwarm = swarms.find((s) => s.swarmId === activeId) || swarms[0];
  const hasMultipleSwarms = swarms.length > 1;

  // 1. Header compact switcher pill
  if (headerSwitcher) {
    headerSwitcher.classList.remove('hidden');
    const nameEl = document.getElementById('header-swarm-name');
    const countEl = document.getElementById('header-swarm-count');
    const metaEl = document.getElementById('header-swarm-menu-meta');
    if (nameEl) nameEl.textContent = activeSwarm.name;
    if (countEl) countEl.textContent = `${activeSwarm.onlineCount}/${activeSwarm.memberCount}`;
    if (metaEl) metaEl.textContent = `${swarms.length} Swarm`;
  }

  // 2. Show/hide filter toggles (only meaningful when > 1 swarm or nodes exist outside active swarm)
  const hasOtherSwarmNodes = (meshData?.nodes || []).some((n) => !n.isSelf && n.inActiveSwarm === false);
  const showFilter = hasMultipleSwarms || hasOtherSwarmNodes;
  homeFilterWrap?.classList.toggle('hidden', !showFilter);
  nodesFilterWrap?.classList.toggle('hidden', !showFilter);
  const chkHome = document.getElementById('chk-home-show-all-swarms');
  const chkNodes = document.getElementById('chk-nodes-show-all-swarms');
  if (chkHome && chkHome.checked !== showAllSwarmNodes) chkHome.checked = showAllSwarmNodes;
  if (chkNodes && chkNodes.checked !== showAllSwarmNodes) chkNodes.checked = showAllSwarmNodes;

  // 3. Job & Quick Chat Swarm selectors (shown when > 1 swarm)
  if (qchatSwarmBar) {
    qchatSwarmBar.classList.toggle('hidden', !hasMultipleSwarms);
    populateSwarmSelectElement(document.getElementById('qchat-swarm-select'), swarms, activeId);
  }
  if (jobSwarmWrap) {
    jobSwarmWrap.classList.toggle('hidden', !hasMultipleSwarms);
    populateSwarmSelectElement(document.getElementById('swarm-target-swarm-select'), swarms, activeId);
  }
  lastActiveSwarmIdForSelects = activeId;

  // 4. Right sidebar "Swarm của tôi" panel visibility (respect user sidebar layout)
  if (mySwarmsPanel && (!activeSideModules.length || activeSideModules.includes('mod-swarms'))) {
    mySwarmsPanel.classList.remove('hidden');
  }
  const countPill = document.getElementById('my-swarms-count-pill');
  if (countPill) countPill.textContent = `${swarms.length} Swarm`;

  const fp = JSON.stringify({ activeId, editingSwarmId, swarms });
  if (fp === lastSwarmsUiFp) return;
  lastSwarmsUiFp = fp;

  // 5. Header dropdown menu list
  const menuList = document.getElementById('header-swarm-menu-list');
  if (menuList) {
    menuList.innerHTML = swarms
      .map((sw) => {
        const isAct = sw.swarmId === activeId;
        const roleLabel = sw.role === 'owner' ? 'Chủ Swarm' : 'Thành viên';
        const safeId = escapeHtml(sw.swarmId).replace(/'/g, "\\'");
        return `
          <button type="button" class="swarm-menu-item ${isAct ? 'is-active' : ''}" role="menuitem" onclick="switchActiveSwarm('${safeId}')">
            <div class="swarm-menu-item-main">
              <span class="swarm-menu-item-name">${isAct ? '✅ ' : '🐝 '}${escapeHtml(sw.name)}</span>
              <span class="swarm-menu-item-sub">${roleLabel} • Hub: ${escapeHtml(sw.hubNodeName || sw.hubNodeId)}</span>
            </div>
            <span class="swarm-menu-item-count">${sw.onlineCount}/${sw.memberCount}</span>
          </button>`;
      })
      .join('');
  }

  // 6. Sidebar "Swarm của tôi" full management list
  const listEl = document.getElementById('my-swarms-list');
  if (listEl) {
    listEl.innerHTML = swarms
      .map((sw) => {
        const isAct = sw.swarmId === activeId;
        const isOwner = sw.role === 'owner';
        const isEditing = editingSwarmId === sw.swarmId;
        const safeId = escapeHtml(sw.swarmId).replace(/'/g, "\\'");
        const safeNameAttr = escapeHtml(sw.name).replace(/'/g, "\\'");
        const roleBadge = isOwner
          ? '<span class="tag tag-blue">👑 Chủ Swarm</span>'
          : '<span class="tag tag-green">🤝 Thành viên</span>';
        const activeBadge = isAct ? '<span class="pill pill-ok">Đang hoạt động</span>' : '';
        const hubStatus = sw.hubOnline ? '🟢 Online' : '⚫ Offline';

        const titleBlock = isEditing
          ? `
            <div class="swarm-rename-row">
              <input type="text" id="swarm-rename-input-${escapeHtml(sw.swarmId)}" class="swarm-rename-input" value="${escapeHtml(sw.name)}" maxlength="60" onkeydown="if(event.key==='Enter'){event.preventDefault();submitRenameSwarm('${safeId}');}else if(event.key==='Escape'){cancelRenameSwarm();}" />
              <button type="button" class="btn btn-primary btn-xs" onclick="submitRenameSwarm('${safeId}')">💾</button>
              <button type="button" class="btn btn-ghost btn-xs" onclick="cancelRenameSwarm()">✕</button>
            </div>`
          : `<strong class="swarm-card-name">🐝 ${escapeHtml(sw.name)}</strong>`;

        const switchBtn = !isAct
          ? `<button type="button" class="btn btn-primary btn-xs" onclick="switchActiveSwarm('${safeId}')">🔀 Chuyển sang</button>`
          : '';
        const renameBtn = !isEditing
          ? `<button type="button" class="btn btn-ghost btn-xs" onclick="startRenameSwarm('${safeId}')" title="Đổi tên hiển thị cục bộ">✏️ Đổi tên</button>`
          : '';
        const leaveBtn = !isOwner
          ? `<button type="button" class="btn btn-danger-xs" onclick="confirmLeaveSwarm('${safeId}', '${safeNameAttr}')" title="Rời khỏi Swarm này">🚪 Rời Swarm</button>`
          : '';

        return `
          <div class="swarm-card ${isAct ? 'is-active' : ''}">
            <div class="swarm-card-head">
              <div class="swarm-card-title-wrap">${titleBlock}</div>
              ${activeBadge}
            </div>
            <div class="swarm-card-meta">
              ${roleBadge}
              <span class="tag">🖥️ ${sw.onlineCount}/${sw.memberCount} máy</span>
              <span class="tag">Hub: ${escapeHtml(sw.hubNodeName || sw.hubNodeId)} (${hubStatus})</span>
            </div>
            <div class="swarm-card-actions">
              ${switchBtn}${renameBtn}${leaveBtn}
            </div>
          </div>`;
      })
      .join('');
    if (editingSwarmId) {
      const inp = document.getElementById(`swarm-rename-input-${editingSwarmId}`);
      if (inp) {
        inp.focus();
        inp.select();
      }
    }
  }
}

function closeHeaderSwarmMenu() {
  const menu = document.getElementById('header-swarm-menu');
  const btn = document.getElementById('btn-header-swarm-toggle');
  menu?.classList.add('hidden');
  btn?.setAttribute('aria-expanded', 'false');
}

async function switchActiveSwarm(swarmId) {
  closeHeaderSwarmMenu();
  if (!swarmId) return;
  try {
    const res = await fetch('/api/swarm/memberships/active', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ swarmId })
    });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      return showToast(`❌ ${data.error || 'Không chuyển được Swarm.'}`);
    }
    const sw = (data.swarms || []).find((s) => s.swarmId === swarmId);
    lastSwarmsUiFp = '';
    lastHomeGridFp = '';
    showToast(`🐝 Đã chuyển sang Swarm: ${sw?.name || swarmId}`);
    await fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi chuyển Swarm: ${err.message}`);
  }
}

function startRenameSwarm(swarmId) {
  editingSwarmId = swarmId || '';
  lastSwarmsUiFp = '';
  renderMultiSwarmUI();
}

function cancelRenameSwarm() {
  editingSwarmId = '';
  lastSwarmsUiFp = '';
  renderMultiSwarmUI();
}

async function submitRenameSwarm(swarmId) {
  const inp = document.getElementById(`swarm-rename-input-${swarmId}`);
  const name = String(inp?.value || '').trim();
  if (!name) return showToast('⚠️ Tên Swarm không được để trống.');
  try {
    const res = await fetch('/api/swarm/memberships/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ swarmId, name })
    });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      return showToast(`❌ ${data.error || 'Không đổi được tên Swarm.'}`);
    }
    editingSwarmId = '';
    lastSwarmsUiFp = '';
    lastHomeGridFp = '';
    showToast(`✅ Đã đổi tên Swarm thành "${name}"`);
    await fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi đổi tên Swarm: ${err.message}`);
  }
}

async function confirmLeaveSwarm(swarmId, swarmName) {
  const display = swarmName || swarmId;
  const ok = window.confirm(
    `Bạn có chắc muốn rời khỏi Swarm "${display}"?\n\nCác máy chỉ thuộc Swarm này (không còn chung Swarm nào khác với máy bạn) sẽ tự động bị gỡ liên kết (unpair).`
  );
  if (!ok) return;
  try {
    const res = await fetch('/api/swarm/memberships/leave', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ swarmId })
    });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      return showToast(`❌ ${data.error || 'Không thể rời Swarm.'}`);
    }
    const unpairedCount = Array.isArray(data.unpaired) ? data.unpaired.length : 0;
    lastSwarmsUiFp = '';
    lastHomeGridFp = '';
    showToast(
      unpairedCount > 0
        ? `🚪 Đã rời Swarm "${display}" và gỡ liên kết ${unpairedCount} máy không còn chung Swarm.`
        : `🚪 Đã rời Swarm "${display}".`
    );
    await fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi khi rời Swarm: ${err.message}`);
  }
}

function updateRemoteJoinSwarmBanner() {
  const banner = document.getElementById('remote-join-swarm-banner');
  if (!banner) return;
  try {
    if (sessionStorage.getItem('tunlink_dismiss_remote_join_banner') === '1') {
      banner.classList.add('hidden');
      return;
    }
  } catch {}
  const host = window.location.hostname;
  const isLocalOrigin = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (isLocalOrigin) {
    banner.classList.add('hidden');
    return;
  }
  const detectedAgent = localBrowserAgent || loginLocalAgent;
  if (detectedAgent?.nodeId) {
    const isSelf = detectedAgent.nodeId === meshData?.selfNodeId;
    const isInMesh = (meshData?.nodes || []).some((n) => n?.nodeId === detectedAgent.nodeId);
    if (isSelf || isInMesh) {
      banner.classList.add('hidden');
      return;
    }
  }
  const titleEl = document.getElementById('remote-join-swarm-title');
  const descEl = document.getElementById('remote-join-swarm-desc');
  const actionBtn = document.getElementById('btn-banner-join-swarm-now');
  const hubLabel = meshData?.self?.nodeName || window.location.host;

  let browserOnlyNode = null;
  try {
    const savedBrId = localStorage.getItem('tunlink_browser_node_id');
    if (savedBrId) {
      browserOnlyNode = (meshData?.nodes || []).find((n) => n?.nodeId === savedBrId && n?.deviceType === 'browser') || null;
    }
  } catch {}

  if (browserOnlyNode) {
    if (titleEl) titleEl.textContent = '⚡ Đang kết nối dạng Trình duyệt — Nâng cấp lên Full Agent để share VGA / RAM / CPU / Ollama';
    if (descEl) descEl.textContent = 'Trình duyệt chỉ hỗ trợ Chat & File. Sau khi mở ứng dụng TunLink trên máy này, bấm nút bên phải để tự động nâng cấp lên Full Desktop Agent.';
    if (actionBtn) actionBtn.textContent = '⚡ Nâng cấp Full Agent (1-Click)';
    banner.classList.remove('hidden');
    return;
  }

  if (actionBtn) actionBtn.textContent = '🤝 Join Swarm ngay';
  if (detectedAgent?.nodeName) {
    if (titleEl) titleEl.textContent = `🤝 Phát hiện máy ${detectedAgent.nodeName} chưa vào Swarm`;
    if (descEl) descEl.textContent = `Bấm nút bên phải để gia nhập máy này vào Swarm "${hubLabel}" chỉ với 1 click.`;
  } else {
    if (titleEl) titleEl.textContent = '🤝 Gia nhập máy này vào Swarm';
    if (descEl) descEl.textContent = `Bạn đang truy cập từ xa. Bấm nút bên phải để kết nối máy hiện tại (Ubuntu/Windows/Mac) vào Swarm "${hubLabel}".`;
  }
  banner.classList.remove('hidden');
}

let browserHeartbeatTimer = null;
let activeBrowserNodeId = '';

function startBrowserNodeHeartbeat(nodeId) {
  const id = String(nodeId || '').trim();
  if (!id) return;
  if (activeBrowserNodeId === id && browserHeartbeatTimer) return;
  activeBrowserNodeId = id;
  if (browserHeartbeatTimer) clearInterval(browserHeartbeatTimer);
  const beat = () => {
    fetch('/api/swarm/browser-heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId: id })
    }).catch(() => {});
  };
  browserHeartbeatTimer = setInterval(beat, 30000);
}

async function triggerQuickJoinCurrentSwarm() {
  const host = window.location.hostname;
  const isLocalOrigin = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (!isLocalOrigin) {
    const detectedAgent = localBrowserAgent || loginLocalAgent;
    let existingId = '';
    try { existingId = localStorage.getItem('tunlink_browser_node_id') || ''; } catch {}
    const alreadyJoinedAsBrowser = Boolean(
      existingId && (meshData?.nodes || []).some((n) => n?.nodeId === existingId && n?.deviceType === 'browser')
    );

    if ((detectedAgent?.localBaseUrl && detectedAgent.nodeId !== meshData?.selfNodeId) || alreadyJoinedAsBrowser) {
      const localBase = detectedAgent?.localBaseUrl || 'http://127.0.0.1:48788';
      const hubUrl = window.location.origin;
      const hubName = meshData?.self?.nodeName || lastLoginSession?.nodeName || window.location.host;
      const hubNodeId = meshData?.selfNodeId || lastLoginSession?.nodeId || '';
      const pop = window.open('about:blank', 'tunlinkJoinSwarm', 'width=520,height=620');
      let tok = '';
      try {
        const invRes = await fetch('/api/pair/invite-create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ttlMinutes: 5, multiUse: false, label: '1-Click Full Agent' })
        });
        if (invRes.ok) {
          const invData = await invRes.json();
          tok = invData.invite?.token || invData.token || '';
        }
      } catch {}
      const qs = new URLSearchParams({ hubUrl, hubName, hubNodeId });
      if (tok) {
        qs.set('invite', tok);
        qs.set('auto', '1');
      }
      const joinUrl = `${localBase}/join-swarm?${qs.toString()}`;
      if (pop && !pop.closed) {
        pop.location.href = joinUrl;
      } else {
        window.open(joinUrl, '_blank');
      }
      showToast('⚡ Đang kết nối Full Desktop Agent vào Swarm...');
      return;
    }

    // Fallback when 127.0.0.1:48788 Desktop Agent is not running/reachable:
    // Register this machine directly via Browser Node 1-Click Join (zero popup, zero terminal!)
    const headerBtn = document.getElementById('btn-header-quick-join-swarm');
    const bannerBtn = document.getElementById('btn-banner-join-swarm-now');
    if (headerBtn) headerBtn.disabled = true;
    if (bannerBtn) bannerBtn.disabled = true;
    try {
      const res = await fetch('/api/swarm/browser-join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ browserNodeId: existingId })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        showToast(`❌ ${data.error || 'Không thể gia nhập Swarm.'}`);
        return;
      }
      try { localStorage.setItem('tunlink_browser_node_id', data.nodeId); } catch {}
      startBrowserNodeHeartbeat(data.nodeId);
      document.getElementById('remote-join-swarm-banner')?.classList.add('hidden');
      showToast(`🎉 Đã gia nhập "${data.nodeName}" vào Swarm thành công (1-Click)!`);
      lastHomeGridFp = '';
      await fetchMesh();
    } catch (err) {
      showToast(`❌ Lỗi kết nối: ${err.message}`);
    } finally {
      if (headerBtn) headerBtn.disabled = false;
      if (bannerBtn) bannerBtn.disabled = false;
    }
    return;
  }
  openJoinSwarmModal();
}

let joinModalProbedAgent = null;

function buildJoinModalTargetInfo() {
  const rawHubUrl = String(document.getElementById('join-swarm-hub-url')?.value || '').trim();
  const invite = String(document.getElementById('join-swarm-invite')?.value || '').trim();
  const portVal = Number(document.getElementById('join-swarm-local-port')?.value) || 48788;
  const host = window.location.hostname;
  const isLocalOrigin = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  const normalizedHub = !rawHubUrl
    ? ''
    : (/^https?:\/\//i.test(rawHubUrl)
      ? rawHubUrl.replace(/\/+$/, '')
      : (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?/i.test(rawHubUrl) ? `http://${rawHubUrl.replace(/\/+$/, '')}` : `https://${rawHubUrl.replace(/\/+$/, '')}`));
  const localBase = isLocalOrigin
    ? window.location.origin
    : (joinModalProbedAgent?.localBaseUrl || `http://127.0.0.1:${portVal}`);
  const qs = new URLSearchParams();
  if (normalizedHub) qs.set('hubUrl', normalizedHub);
  if (invite) qs.set('invite', invite);
  return {
    isLocalOrigin,
    portVal,
    localBase,
    normalizedHub,
    joinUrl: `${localBase}/join-swarm?${qs.toString()}`
  };
}

function refreshJoinModalDirectUrlPreview() {
  const info = buildJoinModalTargetInfo();
  const urlEl = document.getElementById('join-swarm-direct-url');
  const originLbl = document.getElementById('join-swarm-local-origin-label');
  if (urlEl) urlEl.textContent = info.joinUrl;
  if (originLbl) originLbl.textContent = info.localBase;
  return info;
}

async function probeJoinModalLocalAgent() {
  const statusEl = document.getElementById('join-swarm-agent-status');
  const fallbackEl = document.getElementById('join-swarm-fallback-box');
  const portWrap = document.getElementById('join-swarm-local-port-wrap');
  const host = window.location.hostname;
  const isLocalOrigin = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';

  if (isLocalOrigin) {
    joinModalProbedAgent = null;
    statusEl?.classList.add('hidden');
    fallbackEl?.classList.add('hidden');
    portWrap?.classList.add('hidden');
    return null;
  }

  portWrap?.classList.remove('hidden');
  const portVal = Number(document.getElementById('join-swarm-local-port')?.value) || 48788;
  if (statusEl) {
    statusEl.textContent = `🔍 Đang kiểm tra TunLink Agent trên máy hiện tại (cổng ${portVal})...`;
    statusEl.classList.remove('hidden');
  }
  const agent = await probeLocalTunLinkAgent([portVal]);
  joinModalProbedAgent = agent || null;
  refreshJoinModalDirectUrlPreview();

  if (agent) {
    if (statusEl) {
      statusEl.textContent = `✅ Đã phát hiện máy "${agent.nodeName || agent.nodeId}" đang chạy TunLink tại ${agent.localBaseUrl}`;
      statusEl.classList.remove('hidden');
    }
    fallbackEl?.classList.add('hidden');
  } else {
    if (statusEl) {
      statusEl.textContent = `⚠️ Không kết nối được tới http://127.0.0.1:${portVal} trên máy bạn đang ngồi.`;
      statusEl.classList.remove('hidden');
    }
    fallbackEl?.classList.remove('hidden');
  }
  return agent;
}

let joinCliInviteCache = null;

function switchJoinModalMode(mode = 'cli') {
  document.querySelectorAll('#join-mode-tabs .download-os-tab[data-join-mode]').forEach((t) => {
    t.classList.toggle('active', t.dataset.joinMode === mode);
  });
  document.getElementById('join-mode-cli')?.classList.toggle('hidden', mode !== 'cli');
  document.getElementById('join-mode-direct')?.classList.toggle('hidden', mode !== 'direct');
  document.getElementById('join-swarm-modal-form')?.classList.toggle('hidden', mode !== 'local');
  if (mode === 'cli') {
    ensureJoinModalCliInvite(false);
  } else if (mode === 'local') {
    refreshJoinModalDirectUrlPreview();
    probeJoinModalLocalAgent();
  }
}

async function ensureJoinModalCliInvite(forceNew = false, prefillInvite = '') {
  const shEl = document.getElementById('join-cli-sh-code');
  const ps1El = document.getElementById('join-cli-ps1-code');
  const metaEl = document.getElementById('join-cli-meta');
  if (!shEl || !ps1El) return;

  const hubDefault = meshData?.remote?.activePublicUrl || window.location.origin;
  const applyCommands = (token, hubUrl, expStr = '') => {
    const cleanHub = String(hubUrl || hubDefault).replace(/\/+$/, '');
    shEl.textContent = `curl -sSL "${cleanHub}/join.sh?invite=${token}" | bash`;
    ps1El.textContent = `irm "${cleanHub}/join.ps1?invite=${token}" | iex`;
    if (metaEl) {
      metaEl.textContent = expStr
        ? `Mã: ${token} • Hiệu lực tới ${expStr}`
        : `Mã: ${token}`;
    }
  };

  if (prefillInvite) {
    joinCliInviteCache = { token: prefillInvite, hubUrl: hubDefault, expiresAt: '' };
    applyCommands(prefillInvite, hubDefault);
    return;
  }

  if (!forceNew && joinCliInviteCache?.token) {
    applyCommands(joinCliInviteCache.token, joinCliInviteCache.hubUrl, joinCliInviteCache.expStr);
    return;
  }

  shEl.textContent = 'Đang tạo mã mời...';
  ps1El.textContent = 'Đang tạo mã mời...';
  if (metaEl) metaEl.textContent = '';

  try {
    const res = await fetch('/api/pair/invite-create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: '1-Line Join', ttlMinutes: 20, multiUse: true, maxUses: 10 })
    });
    const data = await res.json();
    if (!res.ok || !data.ok || !data.invite?.token) {
      shEl.textContent = `❌ ${data.error || 'Hãy đăng nhập TunLink để tạo mã mời.'}`;
      ps1El.textContent = shEl.textContent;
      return;
    }
    const token = data.invite.token;
    const hub = data.pubBase || hubDefault;
    const expStr = data.invite.expiresAt ? new Date(data.invite.expiresAt).toLocaleTimeString('vi-VN') : '';
    joinCliInviteCache = { token, hubUrl: hub, expStr };
    applyCommands(token, hub, expStr);
  } catch (err) {
    shEl.textContent = `❌ Lỗi tạo mã mời: ${err.message}`;
    ps1El.textContent = shEl.textContent;
  }
}

function openJoinSwarmModal(prefillHubUrl = '', prefillInvite = '') {
  closeHeaderSwarmMenu();
  const modal = document.getElementById('join-swarm-modal');
  const errEl = document.getElementById('join-swarm-modal-error');
  const directErrEl = document.getElementById('join-direct-error');
  const urlInp = document.getElementById('join-swarm-hub-url');
  const invInp = document.getElementById('join-swarm-invite');
  const fallbackEl = document.getElementById('join-swarm-fallback-box');
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }
  if (directErrEl) {
    directErrEl.textContent = '';
    directErrEl.classList.add('hidden');
  }
  fallbackEl?.classList.add('hidden');
  const host = window.location.hostname;
  const isLocalOrigin = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (urlInp) {
    if (prefillHubUrl) {
      urlInp.value = prefillHubUrl;
    } else if (!isLocalOrigin && !urlInp.value) {
      urlInp.value = window.location.origin;
    }
  }
  if (invInp) invInp.value = prefillInvite || '';
  modal?.classList.remove('hidden');

  if (prefillInvite) {
    ensureJoinModalCliInvite(false, prefillInvite);
  }
  const hasLocalAgent = isLocalOrigin || Boolean((localBrowserAgent || loginLocalAgent)?.localBaseUrl);
  switchJoinModalMode(hasLocalAgent ? 'local' : 'cli');
}

function closeJoinSwarmModal() {
  document.getElementById('join-swarm-modal')?.classList.add('hidden');
}
window.closeJoinSwarmModal = closeJoinSwarmModal;

function initMultiSwarmListeners() {
  document.getElementById('btn-header-swarm-toggle')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = document.getElementById('header-swarm-menu');
    const btn = document.getElementById('btn-header-swarm-toggle');
    if (!menu) return;
    const isHidden = menu.classList.toggle('hidden');
    btn?.setAttribute('aria-expanded', String(!isHidden));
  });

  document.addEventListener('click', (e) => {
    const wrap = document.getElementById('header-swarm-switcher');
    if (wrap && !wrap.contains(e.target)) {
      closeHeaderSwarmMenu();
    }
  });

  document.getElementById('btn-header-swarm-join')?.addEventListener('click', () => openJoinSwarmModal());
  document.getElementById('btn-join-another-swarm')?.addEventListener('click', () => openJoinSwarmModal());
  document.getElementById('btn-header-quick-join-swarm')?.addEventListener('click', triggerQuickJoinCurrentSwarm);
  document.getElementById('btn-banner-join-swarm-now')?.addEventListener('click', triggerQuickJoinCurrentSwarm);
  document.getElementById('btn-banner-join-swarm-dismiss')?.addEventListener('click', () => {
    try { sessionStorage.setItem('tunlink_dismiss_remote_join_banner', '1'); } catch {}
    document.getElementById('remote-join-swarm-banner')?.classList.add('hidden');
  });
  document.getElementById('btn-header-swarm-manage')?.addEventListener('click', () => {
    closeHeaderSwarmMenu();
    const panel = document.getElementById('my-swarms-panel');
    if (panel) {
      if (activeSideModules.length && !activeSideModules.includes('mod-swarms')) {
        saveSideModules(['mod-swarms', ...activeSideModules], true);
        applySidebarLayout(activeSideModules);
      }
      panel.classList.remove('hidden');
      panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });

  const onToggleAllSwarms = (e) => {
    showAllSwarmNodes = Boolean(e.target.checked);
    lastHomeGridFp = '';
    renderAll();
  };
  document.getElementById('chk-home-show-all-swarms')?.addEventListener('change', onToggleAllSwarms);
  document.getElementById('chk-nodes-show-all-swarms')?.addEventListener('change', onToggleAllSwarms);

  document.getElementById('btn-join-swarm-modal-close')?.addEventListener('click', closeJoinSwarmModal);
  document.getElementById('btn-join-swarm-modal-cancel')?.addEventListener('click', closeJoinSwarmModal);
  document.getElementById('join-swarm-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'join-swarm-modal') closeJoinSwarmModal();
  });

  document.getElementById('join-mode-tabs')?.addEventListener('click', (e) => {
    const tab = e.target.closest('.download-os-tab[data-join-mode]');
    if (tab) switchJoinModalMode(tab.dataset.joinMode);
  });

  document.getElementById('btn-join-cli-copy-sh')?.addEventListener('click', async () => {
    const cmd = document.getElementById('join-cli-sh-code')?.textContent?.trim();
    if (!cmd || cmd.startsWith('Đang') || cmd.startsWith('❌')) return;
    const ok = await window.tunlinkCopyText(cmd);
    showToast(ok ? '📋 Đã copy lệnh 1 dòng cho Ubuntu / Mac!' : '⚠️ Không thể copy lệnh.');
  });

  document.getElementById('btn-join-cli-copy-ps1')?.addEventListener('click', async () => {
    const cmd = document.getElementById('join-cli-ps1-code')?.textContent?.trim();
    if (!cmd || cmd.startsWith('Đang') || cmd.startsWith('❌')) return;
    const ok = await window.tunlinkCopyText(cmd);
    showToast(ok ? '📋 Đã copy lệnh 1 dòng cho Windows PowerShell!' : '⚠️ Không thể copy lệnh.');
  });

  document.getElementById('btn-join-cli-regen')?.addEventListener('click', () => {
    ensureJoinModalCliInvite(true);
  });

  document.getElementById('btn-join-cli-goto-sec')?.addEventListener('click', () => {
    closeJoinSwarmModal();
    switchWorkspaceTab('tab-security');
    setTimeout(() => {
      document.getElementById('sec-swarm-invite-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  });

  document.getElementById('join-mode-direct')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('join-direct-error');
    const btn = document.getElementById('btn-join-direct-submit');
    const targetUrl = String(document.getElementById('join-direct-target-url')?.value || '').trim();
    const targetPassword = String(document.getElementById('join-direct-target-pw')?.value || '').trim();
    errEl?.classList.add('hidden');
    if (!targetUrl || !targetPassword) {
      if (errEl) {
        errEl.textContent = 'Vui lòng nhập đủ địa chỉ IP/Domain và Mã ghép đôi của máy kia.';
        errEl.classList.remove('hidden');
      }
      return;
    }
    btn.disabled = true;
    try {
      const res = await fetch('/api/pair/initiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetUrl, targetPassword })
      });
      const data = await res.json();
      if (!res.ok) {
        if (errEl) {
          errEl.textContent = data.error || 'Không ghép đôi được tới địa chỉ đó.';
          errEl.classList.remove('hidden');
        }
        return;
      }
      closeJoinSwarmModal();
      showToast(data.paired ? '🎉 Đã ghép đôi & thêm máy vào Swarm thành công!' : '📨 Đã gửi yêu cầu ghép đôi tới máy đích!');
      fetchMesh();
    } catch (err) {
      if (errEl) {
        errEl.textContent = `Lỗi kết nối: ${err.message}`;
        errEl.classList.remove('hidden');
      }
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('join-swarm-hub-url')?.addEventListener('input', refreshJoinModalDirectUrlPreview);
  document.getElementById('join-swarm-invite')?.addEventListener('input', refreshJoinModalDirectUrlPreview);
  document.getElementById('join-swarm-local-port')?.addEventListener('input', refreshJoinModalDirectUrlPreview);

  document.getElementById('btn-join-modal-goto-invite')?.addEventListener('click', () => {
    closeJoinSwarmModal();
    switchWorkspaceTab('tab-security');
    setTimeout(() => {
      document.getElementById('sec-swarm-invite-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  });

  document.getElementById('btn-join-modal-copy-url')?.addEventListener('click', async () => {
    const info = refreshJoinModalDirectUrlPreview();
    const ok = await window.tunlinkCopyText(info.joinUrl);
    showToast(ok ? '📋 Đã copy link mở trực tiếp trên máy cần nối!' : '⚠️ Không thể copy link.');
  });

  document.getElementById('btn-join-modal-reprobe')?.addEventListener('click', () => {
    probeJoinModalLocalAgent();
  });

  document.getElementById('btn-join-modal-download')?.addEventListener('click', () => {
    closeJoinSwarmModal();
    if (typeof openDownloadTunLinkModal === 'function') openDownloadTunLinkModal();
  });

  document.getElementById('btn-join-modal-force-open')?.addEventListener('click', () => {
    const info = refreshJoinModalDirectUrlPreview();
    if (!info.normalizedHub) {
      return showToast('⚠️ Nhập địa chỉ máy chủ Swarm trước.');
    }
    const pop = window.open(info.joinUrl, 'tunlinkJoinSwarm', 'width=540,height=660');
    if (!pop) window.open(info.joinUrl, '_blank');
  });

  document.getElementById('join-swarm-modal-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('join-swarm-modal-error');
    const rawHubUrl = String(document.getElementById('join-swarm-hub-url')?.value || '').trim();
    if (!rawHubUrl) {
      if (errEl) {
        errEl.textContent = 'Vui lòng nhập địa chỉ máy chủ Swarm đích (Domain hoặc IP:48788).';
        errEl.classList.remove('hidden');
      }
      return;
    }
    errEl?.classList.add('hidden');
    const info = refreshJoinModalDirectUrlPreview();

    if (!info.isLocalOrigin && !joinModalProbedAgent) {
      const rechecked = await probeJoinModalLocalAgent();
      if (!rechecked) {
        document.getElementById('join-swarm-fallback-box')?.classList.remove('hidden');
        if (errEl) {
          errEl.textContent = `Máy bạn đang ngồi chưa chạy TunLink Agent ở cổng ${info.portVal} (hoặc trình duyệt chặn HTTP cục bộ). Hãy bật TunLink trên máy đó hoặc dùng link bên trên.`;
          errEl.classList.remove('hidden');
        }
        return;
      }
    }

    const finalInfo = refreshJoinModalDirectUrlPreview();
    const pop = window.open(finalInfo.joinUrl, 'tunlinkJoinSwarm', 'width=540,height=660');
    if (!pop) {
      if (errEl) {
        errEl.textContent = `Trình duyệt chặn popup. Hãy mở trực tiếp: ${finalInfo.joinUrl}`;
        errEl.classList.remove('hidden');
      }
      return;
    }
    closeJoinSwarmModal();
    showToast('🤝 Đã mở cửa sổ xác nhận gia nhập Swarm mới!');
  });

  window.addEventListener('message', (event) => {
    if (event?.data?.type === 'tunlink-swarm-joined') {
      lastSwarmsUiFp = '';
      lastHomeGridFp = '';
      showToast('🎉 Đã gia nhập Swarm mới thành công!');
      fetchMesh();
    }
  });
}

// =========================================================
// SWARM READINESS CHECK & HARDWARE-OPTIMIZED WORKFLOW TAB
// =========================================================
let wfOverviewData = null;
let wfSelectedProjectKey = '__global__';
let wfLastFetchedAt = 0;

async function loadMachineReadiness(nodeId) {
  const box = document.getElementById('machine-readiness-box');
  if (!box) return;
  box.classList.remove('hidden');
  box.innerHTML = '<span class="muted small-text">🔍 Đang kiểm tra phần mềm sẵn sàng vào Swarm...</span>';
  try {
    const res = await meshOrLocalFetch(nodeId, {
      localPath: '/api/machine/readiness',
      meshPath: `/api/machine/readiness?nodeId=${encodeURIComponent(nodeId || '')}`
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      box.innerHTML = `<span class="muted small-text">⚠️ Chưa kiểm tra được độ sẵn sàng Swarm: ${escapeHtml(data.error || 'Offline')}</span>`;
      return;
    }
    const missing = (data.items || []).filter((i) => !i.installed);
    const pillCls = data.ready ? 'pill-ok' : 'pill-busy';
    const summaryText = data.ready
      ? `✅ Đủ phần mềm bắt buộc vào Swarm (${data.recommendedInstalled}/${data.recommendedTotal} công cụ mở rộng)`
      : `⚠️ Thiếu phần mềm bắt buộc (${data.missingRequired.join(', ')})`;

    const itemsHtml = (data.items || [])
      .map((item) => {
        const icon = item.installed ? '✅' : (item.category === 'required' ? '❌' : '⬜');
        const installBtn = !item.installed && item.recommendedInstallId
          ? `<button type="button" class="btn btn-accent btn-xs" onclick="installSingleMachineSoftware('${escapeHtml(nodeId)}', '${escapeHtml(item.recommendedInstallId)}')">⬇️ Cài</button>`
          : '';
        return `<span class="readiness-chip ${item.installed ? 'is-ok' : 'is-miss'}" title="${escapeHtml(item.detail || '')}">${icon} ${escapeHtml(item.name)} ${installBtn}</span>`;
      })
      .join('');

    box.innerHTML = `
      <div class="readiness-head">
        <span class="pill ${pillCls}">${escapeHtml(summaryText)}</span>
      </div>
      <div class="readiness-chips">${itemsHtml}</div>`;
  } catch {
    box.classList.add('hidden');
  }
}

async function refreshWorkflowReadinessPill() {
  const pill = document.getElementById('wf-readiness-pill');
  if (!pill) return;
  try {
    const res = await fetch('/api/machine/readiness');
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) return;
    pill.className = `pill clickable-pill ${data.ready ? 'pill-ok' : 'pill-busy'}`;
    pill.textContent = data.ready
      ? `✅ Sẵn sàng Swarm (${data.recommendedInstalled}/${data.recommendedTotal})`
      : `⚠️ Thiếu ${data.missingRequired.length} mục`;
    pill.title = (data.items || []).map((i) => `${i.installed ? '✅' : '⬜'} ${i.name}: ${i.detail}`).join('\n');
  } catch {}
}

async function loadWorkflowOverview(force = false) {
  const now = Date.now();
  if (!force && wfOverviewData && now - wfLastFetchedAt < 2500) return;
  wfLastFetchedAt = now;
  try {
    const res = await fetch('/api/workflows/overview');
    if (!res.ok) return;
    wfOverviewData = await res.json();
    renderWorkflowTab();
    refreshWorkflowReadinessPill();
  } catch {}
}

function getSelectedWorkflowProfile() {
  if (!wfOverviewData) return null;
  const profiles = wfOverviewData.profiles || {};
  if (profiles[wfSelectedProjectKey]) return profiles[wfSelectedProjectKey];
  const base = wfOverviewData.globalProfile || {};
  return { ...base, projectKey: wfSelectedProjectKey, isCustomOverride: false };
}

function renderCliQuotaGraph(containerEl, summaryPillEl, graphData) {
  if (!containerEl) return;
  const items = Array.isArray(graphData?.items) ? graphData.items : [];
  const s = graphData?.summary || {};
  if (summaryPillEl) {
    summaryPillEl.className = `pill ${s.healthyCount > 0 ? 'pill-ok' : 'pill-idle'}`;
    summaryPillEl.textContent = `${s.healthyCount || 0} khỏe • ${s.lowCount || 0} thấp • ${s.exhaustedCount || 0} cạn${s.bestCliId ? ` • ⭐ ${s.bestCliId}` : ''}`;
  }
  if (items.length === 0) {
    containerEl.innerHTML = '<p class="muted small-text">Chưa có dữ liệu Quota CLI.</p>';
    return;
  }
  const fmtTok = (n) => {
    const v = Number(n) || 0;
    if (v >= 1000000) return `${(v / 1000000).toFixed(1)}M`;
    if (v >= 1000) return `${Math.round(v / 1000)}K`;
    return String(v);
  };
  containerEl.innerHTML = items.map((it) => {
    const pct = Math.max(0, Math.min(100, Number(it.remainingPct) || 0));
    const fillCls = it.status === 'healthy' ? 'is-healthy' : (it.status === 'low' ? 'is-low' : (it.status === 'exhausted' ? 'is-exhausted' : 'is-none'));
    const statusBadge = it.status === 'healthy'
      ? (it.recommendedForAi ? '<span class="pill pill-ok">⭐ Ưu tiên AI</span>' : '<span class="pill pill-ok">✅ Sẵn sàng</span>')
      : it.status === 'low'
      ? '<span class="pill pill-busy">⚠️ Sắp cạn</span>'
      : it.status === 'exhausted'
      ? '<span class="pill pill-err">⛔ Tạm tránh</span>'
      : '<span class="pill pill-off">⚪ Chưa cài</span>';
    const pctLabel = it.unlimited
      ? '∞ 100%'
      : it.status === 'not_installed'
      ? '0%'
      : `${pct}%${it.estimated ? ' (ước tính)' : ''}`;
    const tokLine = !it.unlimited && it.dailyLimitTokens > 0
      ? ` • Còn ~${fmtTok(it.remainingTokens)}/${fmtTok(it.dailyLimitTokens)} tok`
      : '';
    const nodesHtml = (it.installedNodes || []).slice(0, 3).map((n) => `<span class="tag">${escapeHtml(n.nodeName)}</span>`).join('');
    return `
      <div class="quota-row ${fillCls}">
        <div class="quota-row-head">
          <div class="quota-row-title">
            <span>${escapeHtml(it.icon || '🤖')}</span>
            <strong>${escapeHtml(it.label)}</strong>
            ${nodesHtml}
          </div>
          <div class="quota-row-meta">
            <span class="quota-pct-num">${escapeHtml(pctLabel)}${escapeHtml(tokLine)}</span>
            ${statusBadge}
          </div>
        </div>
        <div class="quota-bar-track">
          <div class="quota-bar-fill ${fillCls}" style="width:${pct}%"></div>
        </div>
        <div class="quota-row-detail muted small-text">${escapeHtml(it.detail || '')}</div>
      </div>`;
  }).join('');
}

function renderWorkflowLocalAndDaily() {
  if (!wfOverviewData) return;
  const localGrid = document.getElementById('wf-local-ai-grid');
  const dailyList = document.getElementById('wf-daily-diag');
  const clusterSummary = document.getElementById('wf-daily-cluster-summary');

  if (localGrid) {
    const locals = Array.isArray(wfOverviewData.localAiNodes) ? wfOverviewData.localAiNodes : [];
    if (locals.length === 0) {
      localGrid.innerHTML = '<span class="muted small-text">Chưa có máy tính nào đang online.</span>';
    } else {
      localGrid.innerHTML = locals.map((n) => {
        const stCls = !n.online ? 'pill-off' : (n.state === 'running' ? 'pill-busy' : (n.ollamaAvailable ? 'pill-ok' : 'pill-idle'));
        const stText = !n.online ? 'Offline' : (n.state === 'running' ? '⚡ Đang chạy' : (n.ollamaAvailable ? '🟢 Sẵn sàng' : '⚪ Chưa bật Ollama'));
        return `
          <div class="wf-local-card">
            <div class="wf-local-top">
              <strong>🖥️ ${escapeHtml(n.nodeName)}</strong>
              <span class="pill ${stCls}">${stText}</span>
            </div>
            <div class="muted small-text">
              GPU: ${escapeHtml(n.gpu)} (${n.vramGb || 0}GB VRAM) • ${n.modelsCount || 0} model${n.activeModel ? ` • <code>${escapeHtml(n.activeModel)}</code>` : ''}
            </div>
            <div class="muted small-text">${escapeHtml(n.actionLabel || '')}</div>
          </div>`;
      }).join('');
    }
  }

  const dt = wfOverviewData.dailyTasksState;
  if (clusterSummary && dt?.status) {
    const s = dt.status;
    clusterSummary.textContent = s.isClusterIdle
      ? `💤 Cụm đang rảnh ${s.idleForMin || 0} phút (${s.idleNodeCount}/${s.onlineNodeCount} máy) • Đang bật ${s.enabledCount}/${s.totalCount} Daily Task`
      : `⚡ Cụm đang bận (${s.runningDailyCount || 0} Daily Task chạy) • Đang bật ${s.enabledCount}/${s.totalCount} Daily Task`;
  }
  if (dailyList) {
    const tasks = (dt?.tasks || []).filter((t) => t.enabled);
    if (tasks.length === 0) {
      dailyList.innerHTML = '<span class="muted small-text">Chưa có Daily Task nào đang bật. Bật trong tab Chat AI → 📅 Daily Tasks.</span>';
    } else {
      dailyList.innerHTML = tasks.slice(0, 6).map((t) => {
        const cls = t.lastStatus === 'running' ? 'pill-busy' : (t.lastStatus === 'error' ? 'pill-err' : 'pill-idle');
        return `
          <div class="wf-daily-row">
            <div class="wf-daily-top">
              <strong>${escapeHtml(t.title)}</strong>
              <span class="pill ${cls}">${escapeHtml(t.diagnosticReason || t.readinessText || t.lastStatus)}</span>
            </div>
            <div class="muted small-text">Hôm nay: ${t.runsToday || 0}/${t.maxRunsPerDay || '∞'} lượt • Khung ${escapeHtml(t.startTime)}–${escapeHtml(t.endTime)} • Chờ rảnh ${t.idleMinutes || 5}p</div>
          </div>`;
      }).join('');
    }
  }
}

function renderWorkflowTab() {
  if (!wfOverviewData) return;

  // 1. Hardware Recommendation Banner
  const hwBanner = document.getElementById('wf-hw-banner');
  const rec = wfOverviewData.hardwareRecommendation;
  if (hwBanner && rec) {
    hwBanner.innerHTML = `
      <div class="wf-hw-stats">
        <span class="tag tag-blue">🖥️ ${rec.onlineDesktopCount} PC Online</span>
        <span class="tag tag-green">🎮 ${rec.gpuNodes} GPU (${rec.totalVramGb} GB VRAM)</span>
        <span class="tag">🧠 ${rec.totalRamGb} GB RAM</span>
        ${rec.hotNodes > 0 ? `<span class="tag tag-other-swarm">🌡️ ${rec.hotNodes} máy nóng ≥82°C</span>` : ''}
      </div>
      <div class="wf-hw-summary">${escapeHtml(rec.summary || '')}</div>`;
  }

  if (wfOverviewData.quotaGraph) {
    renderCliQuotaGraph(document.getElementById('wf-quota-graph'), document.getElementById('wf-quota-summary'), wfOverviewData.quotaGraph);
  }
  renderWorkflowLocalAndDaily();

  // 2. Project Selector
  const projSel = document.getElementById('wf-project-select');
  if (projSel) {
    const projects = wfOverviewData.projects || [];
    const options = [
      `<option value="__global__">🌐 Mặc định toàn hệ thống (__global__)</option>`,
      ...projects.map((p) => {
        const badge = p.isCustomOverride ? ' ★ Riêng' : '';
        return `<option value="${escapeHtml(p.projectKey)}">📁 ${escapeHtml(p.hostNodeName)} / ${escapeHtml(p.projectName)}${badge}</option>`;
      })
    ].join('');
    if (projSel.innerHTML !== options) projSel.innerHTML = options;
    if (wfSelectedProjectKey !== '__global__' && !projects.some((p) => p.projectKey === wfSelectedProjectKey)) {
      wfSelectedProjectKey = '__global__';
    }
    projSel.value = wfSelectedProjectKey;
  }

  // 3. Active & Recent Jobs Monitor
  renderWorkflowJobs();

  // 4. Presets & Profile Editor
  renderWorkflowEditor();
}

function renderWorkflowJobs() {
  const listEl = document.getElementById('wf-jobs-list');
  const activePill = document.getElementById('wf-active-pill');
  if (!listEl || !wfOverviewData) return;

  const jobs = wfOverviewData.recentJobs || [];
  const activeCount = (wfOverviewData.activeJobs || []).length;
  if (activePill) {
    activePill.className = `pill ${activeCount > 0 ? 'pill-busy' : 'pill-idle'}`;
    activePill.textContent = `${activeCount} đang chạy`;
  }

  if (jobs.length === 0) {
    listEl.innerHTML = '<p class="muted">Chưa có Workflow nào. Nhắn yêu cầu trong Chat AI hoặc ô giao việc bên trên để theo dõi từng Wave.</p>';
    return;
  }

  const activeSwarmNodes = (meshData?.nodes || []).filter((n) => n.online && n.platform !== 'android' && (n.isSelf || n.inActiveSwarm !== false));

  listEl.innerHTML = jobs.slice(0, 8).map((job) => {
    const wf = job.workflow || {};
    const stages = Array.isArray(wf.stages) ? wf.stages : [];
    const isRunning = ['planning', 'running', 'reviewing', 'syncing', 'verifying'].includes(job.status);
    const statusCls = job.status === 'done'
      ? 'pill-ok'
      : (job.status === 'error' || job.status === 'cancelled' ? 'pill-err' : 'pill-busy');

    const stageTrack = stages.map((st) => {
      const icon = st.status === 'done' ? '✅' : st.status === 'running' ? '⏳' : st.status === 'error' ? '❌' : st.status === 'cancelled' ? '⏹️' : st.status === 'skipped' ? '⏭️' : '○';
      return `<span class="wf-stage-pill st-${escapeHtml(st.status || 'pending')}">${icon} ${escapeHtml(st.label)}${st.detail ? ` (${escapeHtml(st.detail)})` : ''}</span>`;
    }).join('<span class="wf-stage-arrow">→</span>');

    const subs = Array.isArray(job.subtasks) ? job.subtasks : [];
    const waves = Array.isArray(wf.waves) && wf.waves.length > 0
      ? wf.waves
      : (subs.length > 0 ? [{ waveIndex: 1, subtaskIds: subs.map((s) => s.id), fileLocks: [] }] : []);

    const subMap = new Map(subs.map((s) => [s.id, s]));
    const wavesHtml = waves.map((w) => {
      const waveSubs = (w.subtaskIds || []).map((id) => subMap.get(id)).filter(Boolean);
      const subRows = waveSubs.map((s) => {
        const sIcon = s.status === 'done' ? '✅' : s.status === 'running' ? '⏳' : s.status === 'error' ? '❌' : s.status === 'cancelled' ? '⏹️' : '🕒';
        const hwInfo = s.hardwareReason ? `<span class="tag">${escapeHtml(s.hardwareReason)}</span>` : '';
        const safeJobId = escapeHtml(job.id).replace(/'/g, "\\'");
        const safeSubId = escapeHtml(s.id).replace(/'/g, "\\'");
        const retryCtrl = (s.status === 'error' || s.status === 'cancelled')
          ? `<div class="wf-sub-actions">
              <select id="wf-retry-node-${escapeHtml(job.id)}-${escapeHtml(s.id)}" class="wf-mini-select">
                <option value="">Giữ máy hiện tại (${escapeHtml(s.targetNodeName)})</option>
                ${activeSwarmNodes.map((n) => `<option value="${escapeHtml(n.nodeId)}">${escapeHtml(n.nodeName)}</option>`).join('')}
              </select>
              <button type="button" class="btn btn-accent btn-xs" onclick="retryWorkflowSubtask('${safeJobId}', '${safeSubId}')">🔄 Thử lại</button>
            </div>`
          : '';
        return `
          <div class="wf-subtask-row st-${escapeHtml(s.status || 'pending')}">
            <div class="wf-sub-top">
              <strong>${sIcon} ${escapeHtml(s.title)}</strong>
              <div class="wf-sub-tags">
                <span class="tag tag-blue">🖥️ ${escapeHtml(s.targetNodeName || s.targetNodeId)}</span>
                <span class="tag">${escapeHtml(s.model || s.engine)}</span>
                ${hwInfo}
              </div>
            </div>
            ${s.output ? `<div class="wf-sub-output">${escapeHtml(String(s.output).slice(0, 220))}</div>` : ''}
            ${retryCtrl}
          </div>`;
      }).join('');

      const locksLabel = (w.fileLocks || []).length > 0
        ? `<span class="muted small-text">🔒 Khóa file: ${escapeHtml(w.fileLocks.slice(0, 3).join(', '))}</span>`
        : '';
      return `
        <div class="wf-wave-box">
          <div class="wf-wave-head">
            <strong>Wave ${w.waveIndex} (${waveSubs.length} việc song song)</strong>
            ${locksLabel}
          </div>
          ${subRows}
        </div>`;
    }).join('');

    const safeJobId = escapeHtml(job.id).replace(/'/g, "\\'");
    const cancelBtn = isRunning
      ? `<button type="button" class="btn btn-danger-xs" onclick="cancelWorkflowJob('${safeJobId}')">⏹️ Dừng</button>`
      : '';

    return `
      <div class="wf-job-card">
        <div class="wf-job-head">
          <div class="wf-job-title-wrap">
            <strong>${escapeHtml(String(job.instruction || '').slice(0, 120))}</strong>
            <div class="wf-job-meta">
              <span class="tag tag-blue">${escapeHtml(wf.presetName || '⚡ Tối ưu phần cứng')}</span>
              ${job.projectName ? `<span class="tag">📁 ${escapeHtml(job.projectName)}</span>` : ''}
              <span class="tag">Lead: ${escapeHtml(job.leadAi?.nodeName || '')}</span>
            </div>
          </div>
          <div class="btn-group">
            <span class="pill ${statusCls}">${escapeHtml(job.status)}</span>
            ${cancelBtn}
          </div>
        </div>
        ${stageTrack ? `<div class="wf-stage-track">${stageTrack}</div>` : ''}
        ${wavesHtml ? `<div class="wf-waves-stack">${wavesHtml}</div>` : ''}
      </div>`;
  }).join('');
}

function renderWorkflowEditor() {
  if (!wfOverviewData) return;
  const prof = getSelectedWorkflowProfile();
  if (!prof) return;

  const presetGrid = document.getElementById('wf-preset-grid');
  if (presetGrid) {
    presetGrid.innerHTML = (wfOverviewData.presets || []).map((p) => {
      const isAct = prof.presetId === p.id;
      const safePreset = escapeHtml(p.id).replace(/'/g, "\\'");
      return `
        <button type="button" class="wf-preset-card ${isAct ? 'is-active' : ''}" onclick="applyWorkflowPreset('${safePreset}')">
          <strong>${escapeHtml(p.name)}</strong>
          <span>${escapeHtml(p.description)}</span>
        </button>`;
    }).join('');
  }

  const hw = prof.hardwarePolicy || {};
  const setVal = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.value = String(v ?? ''); };
  const setChk = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.checked = Boolean(v); };

  setVal('wf-hw-mode', hw.mode || 'auto');
  setVal('wf-max-parallel', hw.maxParallelTotal ?? 4);
  setVal('wf-max-per-gpu', hw.maxParallelPerGpuNode ?? 1);
  setVal('wf-min-vram', hw.minFreeVramGb ?? 1);
  setVal('wf-thermal-c', hw.thermalThrottleTempC ?? 85);
  setVal('wf-max-retries', prof.maxRetries ?? 1);
  setVal('wf-verify-cmd', prof.verifyCommand || '');
  setVal('wf-custom-instructions', prof.customInstructions || '');

  setChk('wf-prefer-loaded', hw.preferLoadedModel !== false);
  setChk('wf-cloud-fallback', hw.allowCloudFallback !== false);
  setChk('wf-file-locking', prof.fileLocking !== false);
  setChk('wf-auto-review', Boolean(prof.autoReviewStage));
  setChk('wf-auto-verify', prof.autoVerify !== false);

  const stagesEl = document.getElementById('wf-stages-list');
  if (stagesEl) {
    const activeNodes = (meshData?.nodes || []).filter((n) => n.platform !== 'android' && (n.isSelf || n.inActiveSwarm !== false));
    stagesEl.innerHTML = (prof.stages || []).map((st) => {
      const nodeOpts = [
        `<option value="auto" ${st.preferredNodeId === 'auto' ? 'selected' : ''}>✨ Tự chọn theo phần cứng</option>`,
        ...activeNodes.map((n) => `<option value="${escapeHtml(n.nodeId)}" ${st.preferredNodeId === n.nodeId ? 'selected' : ''}>${escapeHtml(n.nodeName)}</option>`)
      ].join('');
      const engines = [
        ['auto', '✨ Tự động'],
        ['local-ai', '🧠 Local AI (Ollama)'],
        ['external-api', '☁️ External API'],
        ['auto-rotate', '🔄 Xoay vòng CLI/API'],
        ['agy', 'Antigravity CLI'],
        ['claude', 'Claude CLI'],
        ['codex', 'Codex CLI']
      ];
      const engOpts = engines.map(([val, lbl]) => `<option value="${val}" ${st.preferredEngine === val ? 'selected' : ''}>${lbl}</option>`).join('');
      return `
        <div class="wf-stage-row" data-wf-stage-id="${escapeHtml(st.id)}">
          <label class="checkbox-inline">
            <input type="checkbox" class="wf-stage-enabled" ${st.enabled ? 'checked' : ''} />
            <strong>${escapeHtml(st.label)}</strong>
          </label>
          <select class="wf-stage-node">${nodeOpts}</select>
          <select class="wf-stage-engine">${engOpts}</select>
        </div>`;
    }).join('');
  }
}

window.applyWorkflowPreset = async function (presetId) {
  const proj = (wfOverviewData?.projects || []).find((p) => p.projectKey === wfSelectedProjectKey);
  try {
    const res = await fetch('/api/workflows/profile/apply-preset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectKey: wfSelectedProjectKey,
        presetId,
        projectName: proj ? `${proj.hostNodeName} / ${proj.projectName}` : ''
      })
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error || 'Không áp dụng được preset.'}`);
    showToast(
      data.recommendation?.summary
        ? `✨ ${data.recommendation.summary}`
        : `✅ Đã áp dụng Workflow: ${data.profile?.name || presetId}`
    );
    await loadWorkflowOverview(true);
    fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.cancelWorkflowJob = async function (jobId) {
  try {
    const res = await fetch('/api/workflows/job/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'cancel', jobId })
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error || 'Không dừng được Workflow.'}`);
    showToast('⏹️ Đã dừng Workflow.');
    await loadWorkflowOverview(true);
    fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.retryWorkflowSubtask = async function (jobId, subtaskId) {
  const sel = document.getElementById(`wf-retry-node-${jobId}-${subtaskId}`);
  const targetNodeId = sel ? sel.value : '';
  try {
    showToast('🔄 Đang chạy lại bước này...');
    const res = await fetch('/api/workflows/job/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'retry-subtask', jobId, subtaskId, targetNodeId })
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error || 'Không chạy lại được.'}`);
    showToast('✅ Đã chạy lại bước thành công!');
    await loadWorkflowOverview(true);
    fetchMesh();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

function initWorkflowTabListeners() {
  document.getElementById('wf-btn-refresh')?.addEventListener('click', () => loadWorkflowOverview(true));
  document.getElementById('wf-btn-auto-optimize')?.addEventListener('click', () => window.applyWorkflowPreset('auto-optimize'));

  const runQuotaProbe = async (btn) => {
    const orig = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang quét...'; }
    try {
      const res = await fetch('/api/ai-pool/quota-graph/probe', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return showToast(`❌ ${data.error || 'Không quét được Quota CLI.'}`);
      if (data.quotaGraph) {
        renderCliQuotaGraph(document.getElementById('wf-quota-graph'), document.getElementById('wf-quota-summary'), data.quotaGraph);
        renderCliQuotaGraph(document.getElementById('ap-quota-graph'), document.getElementById('ap-quota-summary'), data.quotaGraph);
      }
      showToast('📊 Đã quét & cập nhật Quota CLI toàn cụm!');
      await loadWorkflowOverview(true);
      fetchMesh();
    } catch (err) {
      showToast(`❌ ${err.message}`);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = orig; }
    }
  };
  document.getElementById('btn-wf-probe-quota')?.addEventListener('click', (e) => runQuotaProbe(e.currentTarget));
  document.getElementById('btn-ap-probe-quota')?.addEventListener('click', (e) => runQuotaProbe(e.currentTarget));

  document.getElementById('btn-wf-trigger-daily')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = '⏳ Đang quét...';
    try {
      const res = await fetch('/api/chat/daily-tasks/tick', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return showToast(`❌ ${data.error || 'Lỗi kích hoạt Daily Task.'}`);
      const count = data.tickResult?.triggered?.length || 0;
      showToast(count > 0 ? `⚡ Đã kích hoạt ${count} Daily Task cho các máy rảnh!` : 'ℹ️ Đã kiểm tra xong — hiện chưa có Daily Task nào tới điều kiện chạy.');
      await loadWorkflowOverview(true);
      fetchMesh();
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });
  document.getElementById('wf-readiness-pill')?.addEventListener('click', () => {
    refreshWorkflowReadinessPill();
    if (meshData?.selfNodeId) {
      switchWorkspaceTab('tab-control');
      window.openHomeMachineControl?.(meshData.selfNodeId);
    }
  });

  document.getElementById('wf-project-select')?.addEventListener('change', (e) => {
    wfSelectedProjectKey = e.target.value || '__global__';
    renderWorkflowEditor();
  });

  document.getElementById('wf-btn-save')?.addEventListener('click', async () => {
    const stages = [];
    document.querySelectorAll('#wf-stages-list .wf-stage-row[data-wf-stage-id]').forEach((row) => {
      const id = row.dataset.wfStageId;
      const base = (getSelectedWorkflowProfile()?.stages || []).find((s) => s.id === id) || {};
      stages.push({
        ...base,
        id,
        enabled: Boolean(row.querySelector('.wf-stage-enabled')?.checked),
        preferredNodeId: row.querySelector('.wf-stage-node')?.value || 'auto',
        preferredEngine: row.querySelector('.wf-stage-engine')?.value || 'auto'
      });
    });

    const prof = {
      hardwarePolicy: {
        mode: document.getElementById('wf-hw-mode')?.value || 'auto',
        maxParallelTotal: Number(document.getElementById('wf-max-parallel')?.value) || 4,
        maxParallelPerGpuNode: Number(document.getElementById('wf-max-per-gpu')?.value) || 1,
        minFreeVramGb: Number(document.getElementById('wf-min-vram')?.value) || 1,
        thermalThrottleTempC: Number(document.getElementById('wf-thermal-c')?.value) || 85,
        preferLoadedModel: Boolean(document.getElementById('wf-prefer-loaded')?.checked),
        allowCloudFallback: Boolean(document.getElementById('wf-cloud-fallback')?.checked)
      },
      fileLocking: Boolean(document.getElementById('wf-file-locking')?.checked),
      autoReviewStage: Boolean(document.getElementById('wf-auto-review')?.checked),
      autoVerify: Boolean(document.getElementById('wf-auto-verify')?.checked),
      verifyCommand: document.getElementById('wf-verify-cmd')?.value || '',
      maxRetries: Number(document.getElementById('wf-max-retries')?.value) || 1,
      customInstructions: document.getElementById('wf-custom-instructions')?.value || '',
      stages
    };

    try {
      const res = await fetch('/api/workflows/profile/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectKey: wfSelectedProjectKey, profile: prof })
      });
      const data = await res.json();
      if (!res.ok) return showToast(`❌ ${data.error || 'Không lưu được Workflow.'}`);
      showToast('💾 Đã lưu cấu hình Workflow!');
      await loadWorkflowOverview(true);
      fetchMesh();
    } catch (err) {
      showToast(`❌ ${err.message}`);
    }
  });

  document.getElementById('wf-btn-reset')?.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/workflows/profile/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectKey: wfSelectedProjectKey })
      });
      if (res.ok) {
        showToast('↩️ Đã khôi phục Workflow mặc định.');
        await loadWorkflowOverview(true);
      }
    } catch {}
  });

  document.getElementById('wf-quick-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const inp = document.getElementById('wf-quick-instruction');
    const btn = document.getElementById('wf-quick-run-btn');
    const text = String(inp?.value || '').trim();
    if (!text) return showToast('⚠️ Vui lòng nhập yêu cầu công việc.');
    const proj = (wfOverviewData?.projects || []).find((p) => p.projectKey === wfSelectedProjectKey);
    if (btn) btn.disabled = true;
    try {
      const res = await fetch('/api/chat/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          mode: 'swarm',
          hostNodeId: proj?.hostNodeId || '',
          projectId: proj?.projectId || '',
          swarmId: getActiveSwarmIdUi() || '',
          sender: 'Bạn (Workflow)'
        })
      });
      const data = await res.json();
      if (!res.ok) return showToast(`❌ ${data.error || 'Không chạy được Workflow.'}`);
      if (inp) inp.value = '';
      showToast('🚀 Đã khởi chạy Workflow!');
      await loadWorkflowOverview(true);
      fetchMesh();
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

// Smart tab-visibility wakeup so background tabs pause polling and resume immediately when visible
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearTimeout(meshPollTimer);
    meshPollTimer = null;
  } else if (!document.getElementById('web-shell')?.classList.contains('hidden')) {
    fetchMesh();
  }
});

function initDesktopNativeBridge() {
  const bridge = window.__TUNLINK_DESKTOP__;
  if (!bridge || !bridge.isDesktop) return;
  const wrap = document.getElementById('desktop-native-controls');
  if (wrap) wrap.classList.remove('hidden');

  const btnPin = document.getElementById('btn-desktop-pin');
  const btnHub = document.getElementById('btn-desktop-hub');

  btnPin?.addEventListener('click', () => bridge.toggleAlwaysOnTop());
  btnHub?.addEventListener('click', () => bridge.openHubPicker());

  window.__onDesktopAlwaysOnTop = (pinned) => {
    if (btnPin) {
      btnPin.classList.toggle('desktop-pin-active', Boolean(pinned));
      btnPin.title = pinned ? 'Bỏ ghim cửa sổ TunLink' : 'Ghim cửa sổ TunLink luôn nổi trên cùng';
    }
    showToast(pinned ? '📌 Đã ghim cửa sổ TunLink luôn nổi trên cùng' : '📌 Đã bỏ ghim cửa sổ');
  };

  window.__onDesktopUpdateResult = (msg) => {
    if (!msg) return;
    const text = String(msg);
    showToast(`🔄 ${text}`);
    if (/khởi động lại|cập nhật lên|restarting/i.test(text)) {
      safeReloadAfterUpdate({
        reason: 'desktop-update',
        minDelayMs: 6000,
        message: `🔄 ${text}`
      });
    }
  };
}

// =========================================================
// MOBILE FULL MENU DRAWER & REAL-TIME MULTI-DEVICE SYNC
// =========================================================
let tunlinkSyncChannel = null;
try {
  if (typeof BroadcastChannel === 'function') {
    tunlinkSyncChannel = new BroadcastChannel('tunlink-sync-v1');
  }
} catch {}

function broadcastTunLinkSync(type, detail = {}) {
  const msg = { type, detail, at: Date.now() };
  try { tunlinkSyncChannel?.postMessage(msg); } catch {}
  try { localStorage.setItem('tunlink_sync_ping', JSON.stringify(msg)); } catch {}
}

function normalizeSearchVi(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function syncMobileDrawerNav() {
  const grid = document.getElementById('mob-drawer-nav-grid');
  if (!grid) return;
  const isEasy = typeof getUiMode === 'function' && getUiMode() === 'easy';
  const items = [];
  document.querySelectorAll('#workspace-tabs > .tab-btn').forEach((btn) => {
    if (btn.id === 'btn-sidebar-download-sw' || btn.id === 'btn-sidebar-mobile-app') return;
    if (isEasy && btn.getAttribute('data-easy') !== '1') return;
    const tabId = btn.dataset.tab || '';
    const subview = btn.dataset.subview || '';
    const href = btn.getAttribute('href') || '';
    const icon = btn.querySelector('.nav-ic')?.textContent?.trim() || '🔹';
    const labelSpan = Array.from(btn.querySelectorAll('span')).find((s) => !s.classList.contains('nav-ic') && !s.classList.contains('nav-badge'));
    const label = (labelSpan?.textContent || btn.textContent || '').trim();
    const badgeEl = btn.querySelector('.nav-badge');
    const badgeText = badgeEl && !badgeEl.classList.contains('hidden') ? badgeEl.textContent.trim() : '';
    const active = btn.classList.contains('active');
    items.push({ tabId, subview, href, icon, label, badgeText, active, customId: '' });
  });
  if (!isEasy) {
    document.querySelectorAll('#custom-sidebar-tabs-wrap .custom-tab-btn').forEach((btn) => {
      const label = btn.textContent.replace(/\s+/g, ' ').trim();
      const active = btn.classList.contains('active');
      const customId = btn.dataset.customTabId || btn.id || '';
      items.push({ tabId: 'tab-custom-plugin-view', subview: '', href: '', icon: '🔌', label, badgeText: '', active, customId });
    });
  }

  const advBtnHtml = isEasy
    ? `<button type="button" class="mob-drawer-nav-item" style="grid-column:1 / -1;border-style:dashed;" onclick="window.closeMobileMenuDrawer?.(); window.setUiMode?.('advanced', { notify: true });"><span class="mob-drawer-nav-item-main"><span>🛠️</span><span>Chuyển Advanced Mode (Xem tất cả tính năng)</span></span></button>`
    : '';

  grid.innerHTML = items.map((it) => `
    <button type="button" class="mob-drawer-nav-item${it.active ? ' active' : ''}" data-tab="${escapeHtml(it.tabId)}" data-subview="${escapeHtml(it.subview)}" data-href="${escapeHtml(it.href)}" data-custom-id="${escapeHtml(it.customId)}" data-search="${escapeHtml(normalizeSearchVi(it.label))}">
      <span class="mob-drawer-nav-item-main">
        <span>${escapeHtml(it.icon)}</span>
        <span>${escapeHtml(it.label)}</span>
      </span>
      ${it.badgeText ? `<span class="nav-badge">${escapeHtml(it.badgeText)}</span>` : ''}
    </button>
  `).join('') + advBtnHtml;
}

function syncMobileDrawerMachines(nodes = [], data = null) {
  const listEl = document.getElementById('mob-drawer-machines-list');
  const onlineCount = (nodes || []).filter((n) => n && n.online).length;
  const totalCount = (nodes || []).length;
  const timeStr = new Date().toLocaleTimeString('vi-VN', { hour12: false });

  const syncSub = document.getElementById('mob-drawer-sync-status');
  if (syncSub) syncSub.textContent = `🟢 Đã đồng bộ • ${onlineCount}/${totalCount} máy online`;
  const stripBadge = document.getElementById('mob-sync-badge');
  if (stripBadge) {
    stripBadge.textContent = `🟢 ${onlineCount}/${totalCount} máy`;
    stripBadge.className = `pill ${onlineCount > 0 ? 'pill-ok' : 'pill-warn'} mob-strip-sync`;
  }
  const lastSyncEl = document.getElementById('mob-drawer-last-sync');
  if (lastSyncEl) lastSyncEl.textContent = `Đồng bộ lúc ${timeStr}`;

  let savedBrId = '';
  try { savedBrId = localStorage.getItem('tunlink_browser_node_id') || ''; } catch {}
  const webNodeSub = document.getElementById('mob-drawer-webnode-sub');
  if (webNodeSub) {
    const activeBr = savedBrId && (nodes || []).some((n) => n?.nodeId === savedBrId && n?.online);
    webNodeSub.textContent = activeBr ? '🟢 Đang đồng bộ trên Web' : 'Đồng bộ không cần APK';
  }

  if (!listEl) return;
  if (!nodes || nodes.length === 0) {
    listEl.innerHTML = '<div class="muted small-text">Chưa có máy nào trong Swarm.</div>';
    return;
  }
  listEl.innerHTML = nodes.map((n) => {
    const isMob = n.platform === 'android' || n.deviceType === 'mobile';
    const isBrowser = n.deviceType === 'browser';
    const ic = isMob ? '📱' : isBrowser ? '🌐' : '🖥️';
    const dot = n.online ? '🟢' : '⚪';
    const slotTag = n.slot ? `/${n.slot}` : '';
    const canRemote = Boolean(n.online && !isBrowser);
    return `
      <div class="mob-drawer-machine-row" data-search="${escapeHtml(normalizeSearchVi(`${n.nodeName} ${n.platform} ${slotTag}`))}">
        <div class="mob-drawer-machine-info">
          <span>${dot}</span>
          <span>${ic}</span>
          <div style="min-width:0;">
            <div class="mob-drawer-machine-name">${escapeHtml(n.nodeName || n.nodeId)} ${slotTag ? `<span class="muted">${escapeHtml(slotTag)}</span>` : ''}</div>
            <div class="mob-drawer-machine-meta">${escapeHtml(n.platform || '')}${n.activeModel ? ` • ${escapeHtml(n.activeModel)}` : ''}</div>
          </div>
        </div>
        <div class="mob-drawer-machine-btns">
          ${canRemote ? `<button type="button" class="btn btn-primary btn-xs" data-mob-remote="${escapeHtml(n.nodeId)}" data-mob-name="${escapeHtml(n.nodeName || n.nodeId)}">🖥️ Remote</button>` : ''}
          <button type="button" class="btn btn-ghost btn-xs" data-mob-focus-slot="${escapeHtml(n.slot || '')}" data-mob-node="${escapeHtml(n.nodeId)}">Điều khiển</button>
        </div>
      </div>
    `;
  }).join('');
}

window.onMobileSyncMeshUpdated = function (visibleNodes, data) {
  syncMobileDrawerNav();
  syncMobileDrawerMachines(visibleNodes, data);
};

async function syncAllNow(quiet = false) {
  let savedBrId = '';
  try { savedBrId = localStorage.getItem('tunlink_browser_node_id') || ''; } catch {}
  if (savedBrId) {
    fetch('/api/swarm/browser-heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId: savedBrId })
    }).catch(() => {});
  }
  await fetchMesh();
  broadcastTunLinkSync('mesh-sync');
  if (!quiet) {
    const onlineCount = (meshData?.nodes || []).filter((n) => n && n.online).length;
    showToast(`✅ Đã đồng bộ Swarm (${onlineCount} máy online)`);
  }
}

window.openMobileMenuDrawer = function () {
  const backdrop = document.getElementById('mobile-all-menu-backdrop');
  const drawer = document.getElementById('mobile-all-menu-drawer');
  const toggleBtn = document.getElementById('btn-mobile-menu-toggle');
  if (!drawer || !backdrop) return;
  syncMobileDrawerNav();
  if (meshData?.nodes) syncMobileDrawerMachines(getVisibleMeshNodes(meshData.nodes), meshData);
  backdrop.classList.remove('hidden');
  drawer.classList.remove('hidden');
  requestAnimationFrame(() => {
    backdrop.classList.add('open');
    drawer.classList.add('open');
  });
  drawer.setAttribute('aria-hidden', 'false');
  backdrop.setAttribute('aria-hidden', 'false');
  toggleBtn?.setAttribute('aria-expanded', 'true');
  document.body.classList.add('mobile-menu-open');
};

window.closeMobileMenuDrawer = function () {
  const backdrop = document.getElementById('mobile-all-menu-backdrop');
  const drawer = document.getElementById('mobile-all-menu-drawer');
  const toggleBtn = document.getElementById('btn-mobile-menu-toggle');
  if (!drawer || !backdrop) return;
  backdrop.classList.remove('open');
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  backdrop.setAttribute('aria-hidden', 'true');
  toggleBtn?.setAttribute('aria-expanded', 'false');
  document.body.classList.remove('mobile-menu-open');
  setTimeout(() => {
    if (!drawer.classList.contains('open')) {
      backdrop.classList.add('hidden');
      drawer.classList.add('hidden');
    }
  }, 240);
};

function initMobileMenuDrawer() {
  document.getElementById('btn-mobile-menu-toggle')?.addEventListener('click', window.openMobileMenuDrawer);
  document.getElementById('btn-mob-strip-menu')?.addEventListener('click', window.openMobileMenuDrawer);
  document.getElementById('btn-mob-nav-menu')?.addEventListener('click', window.openMobileMenuDrawer);
  document.getElementById('btn-mobile-menu-close')?.addEventListener('click', window.closeMobileMenuDrawer);
  document.getElementById('mobile-all-menu-backdrop')?.addEventListener('click', window.closeMobileMenuDrawer);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const drawer = document.getElementById('mobile-all-menu-drawer');
      if (drawer && drawer.classList.contains('open')) window.closeMobileMenuDrawer();
    }
  });

  // Search filter across features, tiles, machines, and quick system buttons
  const searchEl = document.getElementById('mob-drawer-search');
  searchEl?.addEventListener('input', () => {
    const q = normalizeSearchVi(searchEl.value);
    document.querySelectorAll('#mob-drawer-nav-grid .mob-drawer-nav-item, .mob-drawer-tiles .mob-drawer-tile, .mob-drawer-machines .mob-drawer-machine-row, .mob-drawer-sys-grid .mob-sys-btn').forEach((el) => {
      const hay = normalizeSearchVi(el.dataset.search || el.textContent || '');
      el.classList.toggle('hidden', Boolean(q && !hay.includes(q)));
    });
  });

  // Delegate Feature Grid clicks
  document.getElementById('mob-drawer-nav-grid')?.addEventListener('click', (e) => {
    const item = e.target?.closest?.('.mob-drawer-nav-item');
    if (!item) return;
    const tabId = item.dataset.tab || '';
    const subview = item.dataset.subview || '';
    const href = item.dataset.href || '';
    const customId = item.dataset.customId || '';
    window.closeMobileMenuDrawer();
    if (href === '/chat') {
      window.location.href = '/chat';
      return;
    }
    if (customId && tabId === 'tab-custom-plugin-view') {
      const origCustom = Array.from(document.querySelectorAll('#custom-sidebar-tabs-wrap .custom-tab-btn'))
        .find((b) => (b.dataset.customTabId || b.id || '') === customId);
      origCustom?.click();
      return;
    }
    if (tabId) {
      switchWorkspaceTab(tabId, { pushHistory: true, subview });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  // Delegate Machine Quick Control / Remote clicks
  document.getElementById('mob-drawer-machines-list')?.addEventListener('click', (e) => {
    const remoteBtn = e.target?.closest?.('[data-mob-remote]');
    if (remoteBtn) {
      const nid = remoteBtn.dataset.mobRemote;
      const nname = remoteBtn.dataset.mobName || nid;
      window.closeMobileMenuDrawer();
      if (nid) openRemoteDesktop(nid, nname);
      return;
    }
    const focusBtn = e.target?.closest?.('[data-mob-node]');
    if (focusBtn) {
      const slot = Number(focusBtn.dataset.mobFocusSlot || 0);
      window.closeMobileMenuDrawer();
      if (slot > 0 && typeof selectMachineSlot === 'function') {
        selectMachineSlot(slot);
      }
      switchWorkspaceTab('tab-control');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  // Quick Tiles & System Buttons
  document.getElementById('btn-drawer-download-sw')?.addEventListener('click', (e) => {
    e.preventDefault();
    window.closeMobileMenuDrawer();
    openSoftwareDownloadModal();
  });
  document.getElementById('btn-mob-strip-download')?.addEventListener('click', (e) => {
    e.preventDefault();
    openSoftwareDownloadModal();
  });
  document.getElementById('btn-drawer-mobile-app')?.addEventListener('click', openMobileAppModal);
  document.getElementById('btn-drawer-join-swarm')?.addEventListener('click', async () => {
    window.closeMobileMenuDrawer();
    await triggerQuickJoinCurrentSwarm();
    broadcastTunLinkSync('browser-join');
  });
  document.getElementById('btn-drawer-sync-now')?.addEventListener('click', () => syncAllNow(false));

  document.getElementById('btn-drawer-open-fleet')?.addEventListener('click', () => {
    window.closeMobileMenuDrawer();
    document.body.classList.remove('mob-view-workspace');
    document.body.classList.add('mob-view-fleet');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  document.getElementById('btn-drawer-join-other-swarm')?.addEventListener('click', () => {
    window.closeMobileMenuDrawer();
    openJoinSwarmModal();
  });
  document.getElementById('btn-drawer-check-update')?.addEventListener('click', () => {
    window.closeMobileMenuDrawer();
    document.getElementById('btn-check-update')?.click();
  });
  document.getElementById('btn-drawer-copy-nod')?.addEventListener('click', () => {
    window.closeMobileMenuDrawer();
    document.getElementById('btn-copy-nod')?.click();
  });
  document.getElementById('btn-drawer-sync-clip')?.addEventListener('click', async () => {
    window.closeMobileMenuDrawer();
    const targetNodeId = document.getElementById('sel-bridge-target')?.value || getFocusedSlotNode()?.nodeId || meshData?.selfNodeId || '';
    try {
      const clipText = await navigator.clipboard?.readText?.().catch(() => '');
      if (clipText) {
        await fetch('/api/mesh/control', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetNodeId, action: 'clipboard_set', value: clipText })
        });
        showToast('📋 Đã đồng bộ Clipboard từ điện thoại sang máy đích!');
      } else {
        switchWorkspaceTab('tab-bridge');
        showToast('📎 Đã mở mục Ghi chú & Gửi File để đồng bộ Clipboard.');
      }
    } catch {
      switchWorkspaceTab('tab-bridge');
    }
  });
  document.getElementById('btn-drawer-guide')?.addEventListener('click', () => {
    window.closeMobileMenuDrawer();
    switchWorkspaceTab('tab-guide');
  });
  document.getElementById('btn-drawer-logout')?.addEventListener('click', () => {
    window.closeMobileMenuDrawer();
    document.getElementById('btn-web-logout')?.click();
  });
}

// =====================================================================
// EASY MODE vs ADVANCED MODE UI CONTROLLER (v5.18.23)
// =====================================================================
const UI_MODE_STORAGE_KEY = 'tunlink_ui_mode_v1';
const EASY_ALLOWED_TABS = new Set(['tab-control', 'tab-explorer', 'tab-bridge', 'tab-feedback', 'tab-security']);
let easyPinRevealed = false;

function getUiMode() {
  const ds = document.documentElement?.dataset?.uiMode;
  if (ds === 'easy' || ds === 'advanced') return ds;
  try {
    return localStorage.getItem(UI_MODE_STORAGE_KEY) === 'easy' ? 'easy' : 'advanced';
  } catch {
    return 'advanced';
  }
}

function updateEasyPinBarUi() {
  const pinValEl = document.getElementById('easy-pin-value');
  if (!pinValEl) return;
  const selfId = meshData?.selfNodeId || '';
  const info = typeof getVerifiedOwnPinInfo === 'function' ? getVerifiedOwnPinInfo(selfId) : null;
  const rawPin = info?.pin || meshData?.controlPin || meshData?.pairPassword || '';
  if (easyPinRevealed && rawPin) {
    pinValEl.textContent = rawPin;
  } else {
    pinValEl.textContent = rawPin ? '•••-•••' : 'Chưa có';
  }
}

function renderEasyHomeDevices(nodes = []) {
  const grid = document.getElementById('easy-devices-grid');
  const onlinePill = document.getElementById('easy-online-pill');
  const list = typeof getVisibleMeshNodes === 'function'
    ? getVisibleMeshNodes(Array.isArray(nodes) ? nodes : [])
    : (Array.isArray(nodes) ? nodes : []);
  const onlineCnt = list.filter((n) => n && n.online).length;

  if (onlinePill) {
    onlinePill.textContent = `🟢 ${onlineCnt}/${list.length} thiết bị đang bật`;
    onlinePill.className = `pill ${onlineCnt > 0 ? 'pill-ok' : 'pill-off'}`;
  }
  updateEasyPinBarUi();

  if (!grid) return;
  const cardsHtml = list.map((n) => {
    const isMob = n.platform === 'android' || n.deviceType === 'mobile';
    const isBrowser = n.deviceType === 'browser';
    const ic = isMob ? '📱' : isBrowser ? '🌐' : '💻';
    const safeId = escapeJsAttr(n.nodeId);
    const safeName = escapeJsAttr(n.nodeName || n.nodeId);
    const safeMac = escapeJsAttr(n.macAddress || (Array.isArray(n.macAddresses) ? n.macAddresses[0] : '') || '');
    const needPin = !n.isSelf && n.online && n.controlAclSupported && n.callerControlAllowed === false;

    const t = n.telemetry || peerLiveTelemetryCache?.[n.nodeId]?.data || null;
    const battery = t?.battery || n.battery || null;
    const cpuPct = t && Number.isFinite(Number(t.cpuPercent)) ? `${Math.round(Number(t.cpuPercent))}% CPU` : '';
    const ramTot = Number(t?.ramTotalGb ?? n.ram?.totalGb) || 0;
    const osName = isMob ? 'Android' : (n.platform === 'win32' ? 'Windows' : n.platform === 'darwin' ? 'macOS' : 'Linux');

    let statusText = 'Đang ngoại tuyến';
    if (n.online) {
      if (isMob && battery && typeof battery.percent === 'number') {
        statusText = `Pin ${battery.percent}%${battery.charging ? ' ⚡' : ''} • ${osName}`;
      } else if (cpuPct && ramTot > 0) {
        statusText = `${cpuPct} • ${ramTot}GB RAM • ${osName}`;
      } else {
        statusText = `Đang hoạt động • ${osName}`;
      }
    }

    let actionsHtml = '';
    if (needPin) {
      actionsHtml = `
        <button type="button" class="btn btn-accent btn-xs" onclick="openPairKeypadModal('control-unlock', { targetNodeId: '${safeId}', targetNodeName: '${safeName}' })">🔑 Nhập PIN xin quyền</button>
        <button type="button" class="btn btn-secondary btn-xs" onclick="openHomeMachineControl('${safeId}')">⚙️ Chi tiết</button>`;
    } else if (n.online) {
      if (isMob) {
        actionsHtml = `
          <button type="button" class="btn btn-primary btn-xs" onclick="openRemoteDesktop('${safeId}', '${safeName}')">📱 Xem màn hình</button>
          <button type="button" class="btn btn-accent btn-xs" onclick="easyWakeAndUnlockAndroid('${safeId}', '${safeName}')">🔓 Mở khóa 1-Click</button>
          <button type="button" class="btn btn-secondary btn-xs" onclick="openHomeMachineControl('${safeId}')">⚙️ Điều khiển</button>`;
      } else if (isBrowser) {
        actionsHtml = `
          <button type="button" class="btn btn-secondary btn-xs" onclick="switchWorkspaceTab('tab-bridge')">📦 Gửi File &amp; Clip</button>`;
      } else {
        actionsHtml = `
          <button type="button" class="btn btn-primary btn-xs" onclick="openRemoteDesktop('${safeId}', '${safeName}')">🖥️ Xem màn hình</button>
          <button type="button" class="btn btn-secondary btn-xs" onclick="openExplorerFor('${safeId}')">🗂️ Mở File</button>
          <button type="button" class="btn btn-ghost btn-xs" onclick="easyQuickControl('${safeId}', 'lock')">🔒 Khóa</button>
          <button type="button" class="btn btn-secondary btn-xs" onclick="openHomeMachineControl('${safeId}')">⚙️ Điều khiển</button>`;
      }
    } else if (!isMob && !isBrowser) {
      actionsHtml = `
        <button type="button" class="btn btn-accent btn-xs" onclick="wakePeer('${safeId}', '${safeName}', '${safeMac}')">⚡ Bật máy từ xa</button>`;
    } else {
      actionsHtml = `<span class="muted small-text">Mở TunLink trên điện thoại để kết nối lại</span>`;
    }

    return `
      <div class="easy-device-card ${n.online ? 'is-online' : 'is-offline'}">
        <div class="easy-dev-head">
          <div class="easy-dev-id">
            <div class="easy-dev-ic">${ic}</div>
            <div style="min-width:0;">
              <div class="easy-dev-name">${escapeHtml(n.nodeName || n.nodeId)}${n.isSelf ? ' (Máy này)' : ''}</div>
              <div class="easy-dev-meta">${escapeHtml(statusText)}</div>
            </div>
          </div>
          <span class="pill ${n.online ? 'pill-ok' : 'pill-off'}">${n.online ? '🟢 Online' : '⚪ Offline'}</span>
        </div>
        <div class="easy-dev-actions">${actionsHtml}</div>
      </div>`;
  }).join('');

  const addCardHtml = `
    <button type="button" class="easy-add-device-card" onclick="openMobileAppModal()">
      <span style="font-size:1.7rem;">➕</span>
      <strong style="color:var(--text-strong);">Thêm Điện thoại hoặc PC mới</strong>
      <span class="small-text">Quét mã QR ghép điện thoại hoặc lấy link tải cho máy mới</span>
    </button>`;

  grid.innerHTML = cardsHtml + addCardHtml;
}

window.easyQuickControl = async function (targetNodeId, action) {
  const node = (meshData?.nodes || []).find((n) => n.nodeId === targetNodeId);
  const label = node?.nodeName || targetNodeId;
  try {
    const res = await fetch('/api/mesh/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId, action })
    });
    const data = await res.json().catch(() => ({}));
    if (handleControlPermissionError(res, data, targetNodeId, label, () => window.easyQuickControl(targetNodeId, action))) {
      return;
    }
    if (!res.ok) return showToast(`❌ ${data.error || 'Không thực hiện được lệnh.'}`);
    showToast(data.message || `✅ Đã gửi lệnh "${action}" tới ${label}!`);
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`);
  }
};

window.easyWakeAndUnlockAndroid = async function (targetNodeId, targetName) {
  showToast(`⏳ Đang bật sáng & mở khóa ${targetName}...`);
  try {
    const res = await fetch('/api/mesh/wol', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId, unlock: true })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return showToast(`⚠️ ${data.error || 'Không mở khóa được — kiểm tra lại PIN đã lưu trong Điều khiển.'}`);
    showToast(data.message || `🔓 Đã bật & mở khóa ${targetName}!`);
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`);
  }
};

function applyUiMode(mode, opts = {}) {
  const next = mode === 'easy' ? 'easy' : 'advanced';
  document.documentElement.dataset.uiMode = next;
  if (opts.persist !== false) {
    try { localStorage.setItem(UI_MODE_STORAGE_KEY, next); } catch {}
    try { tunlinkSyncChannel?.postMessage({ type: 'ui_mode', mode: next }); } catch {}
  }

  document.querySelectorAll('#ui-mode-switcher [data-ui-mode]').forEach((btn) => {
    const active = btn.dataset.uiMode === next;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  document.querySelectorAll('#card-ui-mode-settings [data-ui-mode-card]').forEach((card) => {
    card.classList.toggle('is-active', card.dataset.uiModeCard === next);
  });

  const drawerModeBtn = document.getElementById('btn-drawer-ui-mode');
  if (drawerModeBtn) {
    const ic = drawerModeBtn.querySelector('span:first-child');
    const lbl = drawerModeBtn.querySelector('span:last-child');
    if (ic) ic.textContent = next === 'easy' ? '✨' : '🛠️';
    if (lbl) lbl.textContent = next === 'easy' ? 'Chế độ: Easy' : 'Chế độ: Advanced';
  }

  const subEl = document.querySelector('.brand .subtitle');
  if (subEl) {
    if (!subEl.dataset.advText) subEl.dataset.advText = subEl.textContent || '';
    subEl.textContent = next === 'easy'
      ? 'Easy Mode • Điều khiển thiết bị, Chat AI & Gửi file đơn giản'
      : subEl.dataset.advText;
  }

  if (next === 'easy' && opts.syncTab !== false) {
    const activePane = document.querySelector('.tab-pane:not(.hidden)');
    if (activePane && !EASY_ALLOWED_TABS.has(activePane.id)) {
      switchWorkspaceTab('tab-control');
    }
  }

  syncMobileDrawerNav();
  if (meshData?.nodes) renderEasyHomeDevices(meshData.nodes);

  if (opts.notify) {
    showToast(
      next === 'easy'
        ? '✨ Đã chuyển sang Easy Mode — giao diện tinh gọn, dễ dùng!'
        : '🛠️ Đã chuyển sang Advanced Mode — hiển thị toàn bộ tính năng!'
    );
  }
}
window.setUiMode = applyUiMode;

function initUiModeSwitcher() {
  document.querySelectorAll('#ui-mode-switcher [data-ui-mode]').forEach((btn) => {
    btn.addEventListener('click', () => applyUiMode(btn.dataset.uiMode, { notify: true }));
  });
  document.querySelectorAll('#card-ui-mode-settings [data-ui-mode-card]').forEach((card) => {
    card.addEventListener('click', () => applyUiMode(card.dataset.uiModeCard, { notify: true }));
  });
  document.getElementById('btn-easy-switch-adv')?.addEventListener('click', () => applyUiMode('advanced', { notify: true }));
  document.getElementById('btn-sidebar-switch-advanced')?.addEventListener('click', () => applyUiMode('advanced', { notify: true }));
  document.getElementById('btn-easy-detail-switch-adv')?.addEventListener('click', () => applyUiMode('advanced', { notify: true }));
  document.getElementById('btn-drawer-ui-mode')?.addEventListener('click', () => {
    window.closeMobileMenuDrawer?.();
    applyUiMode(getUiMode() === 'easy' ? 'advanced' : 'easy', { notify: true });
  });

  document.getElementById('btn-easy-add-device')?.addEventListener('click', () => openMobileAppModal());
  document.getElementById('btn-easy-qa-mobile')?.addEventListener('click', () => openMobileAppModal());
  document.getElementById('btn-easy-qa-files')?.addEventListener('click', () => switchWorkspaceTab('tab-bridge'));
  document.getElementById('btn-easy-qa-pin')?.addEventListener('click', () => {
    const bar = document.getElementById('easy-pin-bar');
    if (bar) {
      bar.classList.toggle('hidden');
      updateEasyPinBarUi();
    }
  });
  document.getElementById('btn-easy-reveal-pin')?.addEventListener('click', () => {
    easyPinRevealed = !easyPinRevealed;
    updateEasyPinBarUi();
  });
  document.getElementById('btn-easy-copy-pin')?.addEventListener('click', () => {
    const selfId = meshData?.selfNodeId || '';
    const info = typeof getVerifiedOwnPinInfo === 'function' ? getVerifiedOwnPinInfo(selfId) : null;
    const rawPin = info?.pin || meshData?.controlPin || meshData?.pairPassword || '';
    if (rawPin) {
      window.tunlinkCopyText(rawPin, '✅ Đã copy Mã PIN điều khiển!');
    } else {
      document.getElementById('btn-copy-pass')?.click();
    }
  });
  document.getElementById('btn-easy-open-acl')?.addEventListener('click', () => {
    applyUiMode('advanced', { syncTab: false });
    switchWorkspaceTab('tab-control');
    document.querySelector('.side-module[data-module-id="mod-pair-pass"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  document.getElementById('btn-easy-refresh')?.addEventListener('click', () => {
    syncAllNow(true);
  });

  applyUiMode(getUiMode(), { persist: false, syncTab: false, notify: false });
}

function initCrossDeviceLiveSync() {
  if (tunlinkSyncChannel) {
    tunlinkSyncChannel.onmessage = (ev) => {
      if (ev?.data?.type === 'ui_mode' && (ev.data.mode === 'easy' || ev.data.mode === 'advanced')) {
        applyUiMode(ev.data.mode, { persist: false, notify: false });
        return;
      }
      if (ev?.data?.type) fetchMesh();
    };
  }
  window.addEventListener('storage', (ev) => {
    if (ev.key === UI_MODE_STORAGE_KEY && (ev.newValue === 'easy' || ev.newValue === 'advanced')) {
      applyUiMode(ev.newValue, { persist: false, notify: false });
      return;
    }
    if (ev.key === 'tunlink_sync_ping' || ev.key === 'tunlink_theme_v1') {
      fetchMesh();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      syncAllNow(true);
    }
  });
  window.addEventListener('online', () => {
    syncAllNow(true);
  });
}

// =====================================================================
// CHANNEL PROBE + SOFTWARE FEEDBACK FORUM (USERS & AI)
// =====================================================================
let feedbackForumState = {
  posts: [],
  stats: { total: 0, open: 0, testing: 0, fixed: 0, fromAi: 0, bugs: 0 },
  category: 'all',
  status: 'all',
  q: ''
};

window.probeAllAiChannels = async function () {
  try {
    const res = await slotApiFetch('/api/ai-pool/probe-all-channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      showToast(`❌ ${data.error || 'Không thể kiểm tra kênh AI'}`);
      return;
    }
    const alerts = data.signalAlerts || [];
    if (window.TunLinkTopology && typeof window.TunLinkTopology.update === 'function' && data.liveMatrix) {
      window.TunLinkTopology.update(meshData, data.liveMatrix);
    }
    if (alerts.length > 0) {
      showToast(`📡 Phát hiện ${alerts.length} kênh cần chú ý (đã đánh dấu đỏ trên Live Topology)!`);
    } else {
      showToast(`📡 Tất cả kênh AI ổn định${data.reassigned ? ' & đã tự đồng bộ phân bổ tài khoản!' : '!'}`);
    }
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi kiểm tra kênh: ${err.message}`);
  }
};

window.openFeedbackPrefilled = function ({ title = '', component = 'Chung', body = '', diagnosticRef = '', category = 'ai-incident' } = {}) {
  switchWorkspaceTab('tab-feedback');
  const titleEl = document.getElementById('fb-title');
  const compEl = document.getElementById('fb-component');
  const bodyEl = document.getElementById('fb-body');
  const catEl = document.getElementById('fb-category');
  const diagEl = document.getElementById('fb-diag-ref');
  if (titleEl) titleEl.value = title;
  if (compEl) compEl.value = component;
  if (bodyEl) bodyEl.value = body;
  if (catEl && category) catEl.value = category;
  if (diagEl) diagEl.value = diagnosticRef || '';
  fetchFeedbackForum();
  requestAnimationFrame(() => titleEl?.focus());
};

async function fetchFeedbackForum() {
  try {
    const qs = new URLSearchParams({
      category: feedbackForumState.category || 'all',
      status: feedbackForumState.status || 'all',
      q: feedbackForumState.q || ''
    });
    const res = await slotApiFetch(`/api/feedback?${qs.toString()}`, { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) return;
    feedbackForumState.posts = Array.isArray(data.posts) ? data.posts : [];
    feedbackForumState.stats = data.stats || feedbackForumState.stats;
    renderFeedbackForum();
  } catch {}
}

function renderFeedbackForum() {
  const statsBar = document.getElementById('fb-stats-bar');
  const badge = document.getElementById('nav-feedback-badge');
  const st = feedbackForumState.stats || {};
  const openCount = Number(st.open || 0) + Number(st.triaged || 0) + Number(st.testing || 0);
  if (badge) {
    badge.textContent = String(openCount);
    badge.classList.toggle('hidden', openCount <= 0);
  }
  if (statsBar) {
    statsBar.innerHTML = `
      <span class="pill pill-blue">Tổng: ${st.total || 0}</span>
      <span class="pill pill-busy">Đang mở: ${st.open || 0}</span>
      <span class="pill pill-ok">Đã sửa: ${st.fixed || 0}</span>
      <span class="pill">🤖 Từ AI Swarm: ${st.fromAi || 0}</span>
      <span class="pill">🐛 Lỗi & Sự cố: ${st.bugs || 0}</span>`;
  }

  document.querySelectorAll('#fb-cat-pills [data-fb-cat]').forEach((btn) => {
    const active = btn.getAttribute('data-fb-cat') === feedbackForumState.category;
    btn.classList.toggle('btn-primary', active);
    btn.classList.toggle('btn-ghost', !active);
  });

  const listEl = document.getElementById('fb-list');
  if (!listEl) return;
  const posts = feedbackForumState.posts || [];
  if (posts.length === 0) {
    listEl.innerHTML = '<div class="muted small-text">Chưa có bài góp ý hoặc sự cố nào khớp bộ lọc.</div>';
    return;
  }

  const catIcons = { bug: '🐛 Bug', optimize: '⚡ Tối ưu', feature: '✨ Tính năng', 'ai-incident': '🤖 Sự cố AI' };
  const sevCls = { critical: 'pill-off', high: 'pill-busy', medium: 'pill-blue', low: 'pill-ok' };
  listEl.innerHTML = posts.map((p) => {
    const comments = Array.isArray(p.comments) ? p.comments : [];
    const commentsHtml = comments.length > 0
      ? `<div class="fb-comments">${comments.map((c) => `
          <div class="fb-comment ${c.authorType === 'ai' ? 'is-ai' : ''}">
            <div class="fb-comment-meta"><strong>${c.authorType === 'ai' ? '🤖' : '👤'} ${escapeHtml(c.authorName || '')}</strong><span>${escapeHtml((c.createdAt || '').slice(0, 16).replace('T', ' '))}</span></div>
            <div class="fb-comment-body">${escapeHtml(c.body || '')}</div>
          </div>`).join('')}</div>`
      : '';
    return `
      <article class="fb-post-card">
        <div class="fb-post-head">
          <div class="fb-post-badges">
            <span class="pill">${catIcons[p.category] || p.category}</span>
            <span class="pill ${sevCls[p.severity] || 'pill-blue'}">${escapeHtml(p.severity || 'medium')}</span>
            <span class="pill">${escapeHtml(p.component || 'Chung')}</span>
            ${p.occurrences > 1 ? `<span class="pill pill-busy">×${p.occurrences} lần</span>` : ''}
          </div>
          <div class="fb-post-actions">
            <button type="button" class="btn btn-xs btn-ghost" onclick="voteFeedbackPost('${escapeHtml(p.id)}')">👍 ${p.votes || 0}</button>
            <select class="hdr-model-select fb-status-sel" onchange="updateFeedbackPostStatus('${escapeHtml(p.id)}', this.value)" title="Cập nhật trạng thái xử lý">
              ${['open', 'triaged', 'testing', 'fixed', 'closed'].map((s) => `<option value="${s}" ${p.status === s ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-xs btn-accent" onclick="aiAnalyzeFeedbackPost('${escapeHtml(p.id)}', this)">🤖 AI phân tích sửa</button>
          </div>
        </div>
        <h3 class="fb-post-title">${escapeHtml(p.title)}</h3>
        <div class="fb-post-meta">${p.authorType === 'ai' ? '🤖' : '👤'} ${escapeHtml(p.authorName || '')}${p.sourceNodeName ? ` (${escapeHtml(p.sourceNodeName)})` : ''}${p.appVersion ? ` • v${escapeHtml(p.appVersion)}` : ''} • ${escapeHtml((p.createdAt || '').slice(0, 16).replace('T', ' '))}</div>
        <pre class="fb-post-body">${escapeHtml(p.body || '')}</pre>
        ${p.reproSteps ? `<div class="fb-extra"><strong>Các bước tái hiện:</strong> ${escapeHtml(p.reproSteps)}</div>` : ''}
        ${p.expectedFix ? `<div class="fb-extra"><strong>Đề xuất / Kỳ vọng:</strong> ${escapeHtml(p.expectedFix)}</div>` : ''}
        ${commentsHtml}
        <form class="fb-reply-form" onsubmit="return submitFeedbackComment(event, '${escapeHtml(p.id)}')">
          <input type="text" placeholder="💬 Thêm trao đổi / kết quả test cho Developer..." required />
          <button type="submit" class="btn btn-xs btn-secondary">Gửi</button>
        </form>
      </article>`;
  }).join('');
}

window.voteFeedbackPost = async function (postId) {
  const res = await slotApiFetch('/api/feedback/vote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ postId })
  });
  const out = await res.json().catch(() => ({}));
  if (res.ok && out.ok) fetchFeedbackForum();
};

window.updateFeedbackPostStatus = async function (postId, status) {
  const res = await slotApiFetch('/api/feedback/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ postId, status })
  });
  const out = await res.json().catch(() => ({}));
  if (res.ok && out.ok) {
    showToast(`✅ Đã chuyển trạng thái sang "${status}".`);
    fetchFeedbackForum();
  }
};

window.submitFeedbackComment = async function (ev, postId) {
  ev.preventDefault();
  const inp = ev.target.querySelector('input');
  const body = String(inp?.value || '').trim();
  if (!body) return false;
  const res = await slotApiFetch('/api/feedback/comment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ postId, authorType: 'user', authorName: meshData?.selfNodeName || 'Người dùng', body })
  });
  const out = await res.json().catch(() => ({}));
  if (res.ok && out.ok) {
    inp.value = '';
    fetchFeedbackForum();
  }
  return false;
};

window.aiAnalyzeFeedbackPost = async function (postId, btnEl) {
  const orig = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '⏳ AI đang phân tích...';
  }
  try {
    const res = await slotApiFetch('/api/feedback/ai-analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ postId })
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) {
      showToast(`❌ ${out.error || 'AI không thể phân tích bài này'}`);
      return;
    }
    showToast('🤖 AI đã bổ sung phân tích & phương án sửa vào bài viết!');
    fetchFeedbackForum();
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = orig;
    }
  }
};

function initFeedbackForumListeners() {
  document.getElementById('btn-fb-refresh')?.addEventListener('click', () => fetchFeedbackForum());
  document.getElementById('fb-cat-pills')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fb-cat]');
    if (!btn) return;
    feedbackForumState.category = btn.getAttribute('data-fb-cat') || 'all';
    fetchFeedbackForum();
  });
  document.getElementById('fb-status-filter')?.addEventListener('change', (e) => {
    feedbackForumState.status = e.target.value || 'all';
    fetchFeedbackForum();
  });
  document.getElementById('fb-search-input')?.addEventListener('input', (e) => {
    feedbackForumState.q = e.target.value || '';
    fetchFeedbackForum();
  });
  document.getElementById('fb-create-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await slotApiFetch('/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        category: document.getElementById('fb-category')?.value || 'bug',
        severity: document.getElementById('fb-severity')?.value || 'medium',
        component: document.getElementById('fb-component')?.value || 'Chung',
        title: document.getElementById('fb-title')?.value || '',
        body: document.getElementById('fb-body')?.value || '',
        reproSteps: document.getElementById('fb-repro')?.value || '',
        expectedFix: document.getElementById('fb-expected')?.value || '',
        diagnosticRef: document.getElementById('fb-diag-ref')?.value || '',
        authorType: 'user',
        authorName: meshData?.selfNodeName || 'Người dùng'
      })
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) return showToast(`❌ ${out.error || 'Đăng bài thất bại'}`);
    e.target.reset();
    showToast('📢 Đã đăng góp ý lên Diễn đàn TunLink!');
    fetchFeedbackForum();
  });
  fetchFeedbackForum();
}

// =====================================================================
// CROSS-DEVICE AUTH ASSIST, PHONE VERIFICATION & EMAIL OTP READER
// =====================================================================
let authAssistSessionsCache = [];
const authAssistAutoNotifiedOtps = new Set();

window.syncAccountsToAllDevices = async function () {
  try {
    const res = await slotApiFetch('/api/ai-pool/accounts/sync-devices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) return showToast(`❌ ${out.error || 'Lỗi đồng bộ tài khoản'}`);
    const synced = (out.syncedNodes || []).length;
    showToast(synced > 0
      ? `📲 Đã đồng bộ mã hóa tài khoản tới ${synced} thiết bị (${out.syncedNodes.join(', ')})!`
      : '📲 Đã cập nhật kho tài khoản & phân bổ (hiện chưa có máy phụ khác đang online).');
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi đồng bộ tài khoản: ${err.message}`);
  }
};

window.readOtpForAccount = async function (accountId, emailLabel = '') {
  showToast(`📩 Đang quét hộp thư ${emailLabel || accountId} để lấy mã OTP mới nhất...`);
  try {
    const res = await slotApiFetch('/api/ai-pool/accounts/read-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId })
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) {
      showToast(`⚠️ ${out.error || 'Chưa tìm thấy mã OTP mới'}`);
      return;
    }
    if (out.code) {
      window.tunlinkCopyText?.(out.code, `📩 Mã OTP (${out.email}): ${out.code} — Đã copy!`);
      if (!window.tunlinkCopyText) showToast(`📩 Mã OTP (${out.email}): ${out.code}`);
    } else if (out.verifyUrl) {
      showToast(`🔗 Link xác minh: ${out.verifyUrl}`);
    }
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi đọc OTP: ${err.message}`);
  }
};

window.startAuthAssistForAccount = async function (accountId, emailLabel = '') {
  try {
    const res = await slotApiFetch('/api/auth-assist/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId, email: emailLabel })
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) return showToast(`❌ ${out.error || 'Không khởi tạo được phiên xác minh'}`);
    showToast(`📱 Đã mở đăng nhập cho ${emailLabel || accountId} & gửi thẻ xác minh lên Điện thoại/Web!`);
    pollAuthAssistSessions();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.startCliAutoPilotForAccount = async function (accountId, emailLabel = '', targetEngine = '') {
  showToast(`🤖 Đang khởi chạy CLI Auto-Pilot cho ${emailLabel || accountId}...`);
  try {
    const res = await slotApiFetch('/api/cli-autopilot/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId, email: emailLabel, targetEngine })
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) return showToast(`❌ ${out.error || 'Không khởi chạy được CLI Auto-Pilot'}`);
    showToast(`🤖 CLI Auto-Pilot (${out.session?.engine || 'CLI'}) đang tự động xử lý Enter, Link & OTP!`);
    pollAuthAssistSessions();
  } catch (err) {
    showToast(`❌ Lỗi CLI Auto-Pilot: ${err.message}`);
  }
};

window.confirmAuthAssistSession = async function (sessionId, approved = true) {
  const res = await slotApiFetch('/api/auth-assist/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId,
      approved,
      nodeId: meshData?.selfNodeId || '',
      nodeName: meshData?.selfNodeName || ''
    })
  });
  const out = await res.json().catch(() => ({}));
  if (res.ok && out.ok) {
    showToast(approved ? '✅ Đã bấm xác nhận đăng nhập!' : '✖ Đã từ chối phiên đăng nhập.');
    pollAuthAssistSessions();
  }
};

window.fetchOtpForAuthSession = async function (sessionId) {
  showToast('📩 Đang đọc Gmail để lấy mã OTP cho phiên xác minh...');
  const res = await slotApiFetch('/api/auth-assist/fetch-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId })
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.ok) {
    showToast(`⚠️ ${out.error || 'Chưa có mã OTP mới'}`);
  } else if (out.code) {
    window.tunlinkCopyText?.(out.code, `📩 Đã lấy mã OTP: ${out.code} (đã copy!)`);
  }
  pollAuthAssistSessions();
};

window.cancelAuthAssistSession = async function (sessionId) {
  await slotApiFetch('/api/auth-assist/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId })
  });
  pollAuthAssistSessions();
};

function renderAuthAssistUi() {
  const banner = document.getElementById('auth-assist-banner');
  const panel = document.getElementById('ap-auth-assist-panel');
  const active = (authAssistSessionsCache || []).filter((s) => s.status === 'waiting-phone-confirm' || s.status === 'otp-received' || s.status === 'verified');

  for (const s of active) {
    if (s.otpCode) {
      const notifyKey = `${s.id}:${s.otpCode}`;
      if (!authAssistAutoNotifiedOtps.has(notifyKey)) {
        authAssistAutoNotifiedOtps.add(notifyKey);
        showToast?.(`📩 Tự động lấy được mã OTP (${s.accountEmail || s.service}): ${s.otpCode}`);
      }
    }
  }

  if (banner) {
    if (active.length === 0) {
      banner.classList.add('hidden');
      banner.innerHTML = '';
    } else {
      const s = active[0];
      const pollingBadge = !s.otpCode && s.autoPollStatus === 'polling'
        ? `<span class="pill pill-idle">⏳ Tự quét mail...</span>`
        : '';
      const otpPill = s.otpCode
        ? `<button type="button" class="btn btn-xs btn-accent" onclick="window.tunlinkCopyText?.('${escapeJsAttr(s.otpCode)}', '📋 Đã copy OTP ${escapeJsAttr(s.otpCode)}!')">📩 OTP: <strong>${escapeHtml(s.otpCode)}</strong> (Copy)</button>`
        : `<button type="button" class="btn btn-xs btn-secondary" onclick="fetchOtpForAuthSession('${escapeJsAttr(s.id)}')">📩 Lấy mã OTP Gmail</button>`;
      const openLink = s.verifyUrl
        ? `<a href="${escapeHtml(s.verifyUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-xs btn-secondary">🌐 Mở trang xác minh</a>`
        : '';
      banner.innerHTML = `
        <div class="auth-assist-banner-main">
          <strong>📱 ${s.status === 'verified' ? '✅ Đã xác minh' : 'Yêu cầu xác minh đăng nhập'}:</strong>
          <span><code>${escapeHtml(s.accountEmail || s.service)}</code> trên <strong>${escapeHtml(s.targetNodeName || 'PC')}</strong>${s.notes ? ` • ${escapeHtml(s.notes)}` : ''}</span>
        </div>
        <div class="btn-group">
          ${s.status !== 'verified' ? `<button type="button" class="btn btn-xs btn-primary" onclick="confirmAuthAssistSession('${escapeJsAttr(s.id)}', true)">✅ Xác nhận trên ĐT / Web</button>` : ''}
          ${pollingBadge}
          ${otpPill}
          ${openLink}
          <button type="button" class="btn btn-xs btn-ghost" onclick="cancelAuthAssistSession('${escapeJsAttr(s.id)}')">✖</button>
        </div>`;
      banner.classList.remove('hidden');
    }
  }

  if (panel) {
    if (active.length === 0) {
      panel.classList.add('hidden');
      panel.innerHTML = '';
    } else {
      panel.innerHTML = active.map((s) => `
        <div class="file-item">
          <div>
            <strong>📱 ${escapeHtml(s.accountEmail || s.service)}</strong> • <span class="pill">${escapeHtml(s.status)}</span>${!s.otpCode && s.autoPollStatus === 'polling' ? ' • <span class="pill pill-idle">⏳ Tự quét mail...</span>' : ''}
            <div class="proj-path">Máy: ${escapeHtml(s.targetNodeName || 'PC')}${s.otpCode ? ` • OTP: <code>${escapeHtml(s.otpCode)}</code>` : ''}</div>
          </div>
          <div class="btn-group">
            ${s.status !== 'verified' ? `<button type="button" class="btn btn-xs btn-primary" onclick="confirmAuthAssistSession('${escapeJsAttr(s.id)}', true)">✅ Xác nhận</button>` : ''}
            <button type="button" class="btn btn-xs btn-secondary" onclick="fetchOtpForAuthSession('${escapeJsAttr(s.id)}')">📩 Đọc OTP</button>
            <button type="button" class="btn btn-xs btn-ghost" onclick="cancelAuthAssistSession('${escapeJsAttr(s.id)}')">✖</button>
          </div>
        </div>`).join('');
      panel.classList.remove('hidden');
    }
  }
}

async function pollAuthAssistSessions() {
  try {
    const res = await slotApiFetch('/api/auth-assist/sessions', { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) {
      authAssistSessionsCache = Array.isArray(data.sessions) ? data.sessions : [];
      renderAuthAssistUi();
    }
  } catch {}
}

// =========================================================================
// Project-Aware Harness Allocation & Obsidian Knowledge Vault UI
// =========================================================================
let harnessCatalogCache = [];

function renderHarnessFormForItem(item) {
  const badge = document.getElementById('harness-stack-badge');
  const note = document.getElementById('harness-rec-note');
  if (!item) {
    if (badge) badge.textContent = 'Chưa có dự án';
    return;
  }
  const h = item.harness || {};
  const rec = item.recommendation || null;
  if (badge) {
    badge.textContent = h.stackLabel || rec?.stackLabel || 'Generic';
  }
  if (note) {
    note.textContent = rec?.reason ? `💡 Gợi ý theo dự án (${item.projectPath || ''}): ${rec.reason}` : `📂 Thư mục: ${item.projectPath || ''}`;
  }
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ''; };
  const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
  setVal('harness-test-cmd', h.testCommand || '');
  setVal('harness-lint-cmd', h.lintCommand || '');
  setVal('harness-build-cmd', h.buildCommand || '');
  setVal('harness-pref-engine', h.preferredEngine || 'auto');
  setVal('harness-pref-model', h.preferredModel || '');
  setVal('harness-pref-ctx', String(Number(h.preferredNumCtx) || 0));
  setVal('harness-max-repairs', String(h.maxRepairRounds ?? 2));
  setVal('harness-protected-paths', Array.isArray(h.protectedPaths) ? h.protectedPaths.join(', ') : '');
  setVal('harness-checklist', h.verifyChecklist || '');
  setChk('harness-auto-verify', h.autoVerify !== false);
  setChk('harness-worktree-iso', h.worktreeIsolation !== false);
  setChk('harness-seed-patches', h.seedUpstreamPatches !== false);
  setChk('harness-obsidian-sync', h.obsidianSync !== false);
}

async function loadProjectHarnessPanel(preferWorkspaceKey = '') {
  const sel = document.getElementById('harness-project-select');
  if (!sel) return;
  try {
    const res = await slotApiFetch('/api/harness/projects', { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) return;
    harnessCatalogCache = Array.isArray(data.projects) ? data.projects : [];
    const prev = preferWorkspaceKey || sel.value;
    if (harnessCatalogCache.length === 0) {
      sel.innerHTML = '<option value="">(Chưa đăng ký dự án nào trong Chat AI)</option>';
      renderHarnessFormForItem(null);
      return;
    }
    sel.innerHTML = harnessCatalogCache
      .map((p) => `<option value="${escapeHtml(p.workspaceKey)}">${escapeHtml(p.nodeName)} / ${escapeHtml(p.projectName)} (${escapeHtml(p.harness?.stackLabel || p.recommendation?.stackLabel || 'Generic')})</option>`)
      .join('');
    const picked = harnessCatalogCache.find((p) => p.workspaceKey === prev) || harnessCatalogCache.find((p) => p.isSelf) || harnessCatalogCache[0];
    if (picked) {
      sel.value = picked.workspaceKey;
      renderHarnessFormForItem(picked);
    }
  } catch {}
}

async function autoAllocateSelectedHarness() {
  const sel = document.getElementById('harness-project-select');
  const wsKey = sel?.value || '';
  if (!wsKey) return showToast('⚠️ Hãy chọn hoặc đăng ký 1 dự án trước.');
  showToast('⚡ Đang quét repo & phân bổ Harness sát theo dự án...');
  try {
    const res = await slotApiFetch('/api/harness/auto-allocate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceKey: wsKey, force: true })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Không phân bổ được Harness');
    showToast(`✅ Đã phân bổ Harness "${data.recommendation?.stackLabel || 'Chuẩn'}" cho dự án!`);
    await loadProjectHarnessPanel(wsKey);
    if (typeof loadObsidianVault === 'function') loadObsidianVault();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
}

async function saveSelectedProjectHarness() {
  const sel = document.getElementById('harness-project-select');
  const wsKey = sel?.value || '';
  if (!wsKey) return showToast('⚠️ Hãy chọn dự án cần lưu Harness.');
  const payload = {
    workspaceKey: wsKey,
    testCommand: document.getElementById('harness-test-cmd')?.value || '',
    lintCommand: document.getElementById('harness-lint-cmd')?.value || '',
    buildCommand: document.getElementById('harness-build-cmd')?.value || '',
    preferredEngine: document.getElementById('harness-pref-engine')?.value || 'auto',
    preferredModel: document.getElementById('harness-pref-model')?.value || '',
    preferredNumCtx: Number(document.getElementById('harness-pref-ctx')?.value || 0),
    maxRepairRounds: Number(document.getElementById('harness-max-repairs')?.value || 2),
    protectedPaths: document.getElementById('harness-protected-paths')?.value || '',
    verifyChecklist: document.getElementById('harness-checklist')?.value || '',
    autoVerify: Boolean(document.getElementById('harness-auto-verify')?.checked),
    worktreeIsolation: Boolean(document.getElementById('harness-worktree-iso')?.checked),
    seedUpstreamPatches: Boolean(document.getElementById('harness-seed-patches')?.checked),
    obsidianSync: Boolean(document.getElementById('harness-obsidian-sync')?.checked)
  };
  try {
    const res = await slotApiFetch('/api/harness/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Lỗi lưu Harness');
    showToast('✅ Đã lưu Harness & phân bổ dự án!');
    await loadProjectHarnessPanel(wsKey);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
}

async function loadObsidianVault(qOverride) {
  const pill = document.getElementById('obs-status-pill');
  const pathInp = document.getElementById('obs-vault-path');
  const listEl = document.getElementById('obs-notes-list');
  if (!pill && !listEl) return;
  try {
    const [stRes, notesRes] = await Promise.all([
      slotApiFetch('/api/obsidian/status', { cache: 'no-store' }),
      slotApiFetch(`/api/obsidian/notes?q=${encodeURIComponent(qOverride ?? (document.getElementById('obs-search-input')?.value || ''))}&limit=24`, { cache: 'no-store' })
    ]);
    const st = await stRes.json().catch(() => ({}));
    const nd = await notesRes.json().catch(() => ({}));
    if (stRes.ok && st.ok) {
      if (pill) {
        const appTxt = st.app?.installed ? ' • 🟣 Đã cài app' : '';
        pill.textContent = `${st.noteCount || 0} note • ${st.wikilinkCount || 0} wikilink${appTxt}`;
      }
      if (pathInp && document.activeElement !== pathInp) pathInp.value = st.vaultPath || '';
      const chkSync = document.getElementById('obs-auto-sync');
      const chkInj = document.getElementById('obs-auto-inject');
      if (chkSync) chkSync.checked = st.autoSyncWorklog !== false;
      if (chkInj) chkInj.checked = st.autoInjectToAi !== false;
    }
    if (notesRes.ok && Array.isArray(nd.notes) && listEl) {
      listEl.innerHTML = nd.notes.length === 0
        ? '<span class="muted small-text">Chưa tìm thấy note phù hợp.</span>'
        : nd.notes.map((n) => `<button type="button" class="btn btn-ghost btn-xs obs-note-chip" data-obs-path="${escapeHtml(n.relPath)}" title="${escapeHtml(n.relPath)}">📄 ${escapeHtml(n.title || n.relPath)}</button>`).join('');
    }
  } catch {}
}

async function loadObsidianNote(relPath) {
  if (!relPath) return;
  try {
    const res = await slotApiFetch(`/api/obsidian/note?path=${encodeURIComponent(relPath)}`, { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Không đọc được note');
    const pEl = document.getElementById('obs-note-path');
    const cEl = document.getElementById('obs-note-content');
    if (pEl) pEl.value = data.relPath || relPath;
    if (cEl) cEl.value = data.content || '';
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
}

async function saveObsidianConfig() {
  const vaultPath = document.getElementById('obs-vault-path')?.value || '';
  const autoSyncWorklog = Boolean(document.getElementById('obs-auto-sync')?.checked);
  const autoInjectToAi = Boolean(document.getElementById('obs-auto-inject')?.checked);
  try {
    const res = await slotApiFetch('/api/obsidian/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vaultPath, autoSyncWorklog, autoInjectToAi })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Không lưu được cấu hình Obsidian');
    showToast('✅ Đã lưu cấu hình Obsidian Vault!');
    await loadObsidianVault();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
}

async function syncObsidianVault() {
  showToast('🔄 Đang đồng bộ Dự án, Harness, Swarm Memory & Skills vào Obsidian Vault...');
  try {
    const res = await slotApiFetch('/api/obsidian/sync', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Đồng bộ Obsidian thất bại');
    showToast(`✅ Đã đồng bộ ${data.syncedCount || 0} ghi chú vào Obsidian Vault!`);
    await loadObsidianVault();
    await loadObsidianNote(document.getElementById('obs-note-path')?.value || '00-Dashboard/Home.md');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
}

async function saveObsidianQuickNote() {
  const relPath = (document.getElementById('obs-note-path')?.value || '').trim();
  const content = document.getElementById('obs-note-content')?.value || '';
  if (!relPath) return showToast('⚠️ Nhập đường dẫn note (.md) cần lưu.');
  try {
    const res = await slotApiFetch('/api/obsidian/note', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relPath, content })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Không lưu được note');
    showToast(`✅ Đã lưu note ${data.relPath}`);
    await loadObsidianVault();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
}

async function openObsidianNote() {
  const relPath = (document.getElementById('obs-note-path')?.value || '00-Dashboard/Home.md').trim();
  try {
    const res = await slotApiFetch('/api/obsidian/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relPath })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Không mở được Obsidian');
    if (data.launched) {
      showToast(`🟣 Đang mở Obsidian: ${data.relPath}`);
    } else if (data.uri) {
      window.location.href = data.uri;
      showToast(`🟣 URI Obsidian: ${data.vaultPath} (nếu chưa cài Obsidian Desktop, hãy vào Tab Bảo mật → Cài đặt Obsidian)`);
    }
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
}

function initObsidianAndHarnessListeners() {
  document.getElementById('harness-project-select')?.addEventListener('change', (e) => {
    const item = harnessCatalogCache.find((p) => p.workspaceKey === e.target.value);
    renderHarnessFormForItem(item || null);
  });
  document.getElementById('harness-btn-auto-alloc')?.addEventListener('click', autoAllocateSelectedHarness);
  document.getElementById('harness-btn-save')?.addEventListener('click', saveSelectedProjectHarness);
  document.getElementById('obs-btn-save-cfg')?.addEventListener('click', saveObsidianConfig);
  document.getElementById('obs-btn-sync')?.addEventListener('click', syncObsidianVault);
  document.getElementById('obs-btn-open-app')?.addEventListener('click', openObsidianNote);
  document.getElementById('obs-btn-search')?.addEventListener('click', () => loadObsidianVault());
  document.getElementById('obs-search-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); loadObsidianVault(); }
  });
  document.getElementById('obs-btn-save-note')?.addEventListener('click', saveObsidianQuickNote);
  document.getElementById('obs-notes-list')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.obs-note-chip[data-obs-path]');
    if (btn) loadObsidianNote(btn.dataset.obsPath);
  });
}

document.getElementById('btn-ap-sync-accounts-devices')?.addEventListener('click', () => window.syncAccountsToAllDevices());
setInterval(() => pollAuthAssistSessions(), 6000);
pollAuthAssistSessions();

// Initialize modular sidebar & enforce clean initial tab isolation (supports permalink slugs & ?tab=... deep-links!)
initGlobalModalClickHardening();
initDesktopNativeBridge();
initWorkflowTabListeners();
initObsidianAndHarnessListeners();
initMultiSwarmListeners();
initFeedbackForumListeners();
initModularRightSidebar();
initMobileMenuDrawer();
initUiModeSwitcher();
initCrossDeviceLiveSync();
const urlParamsInit = new URLSearchParams(window.location.search);
const urlTabParam = urlParamsInit.get('tab');
const initialUrlParsed = parseInitialSlotFromUrl();
activeSlotNum = initialUrlParsed.slot || null;
syncSidebarPermalinkHrefs();
const initialTabId = (urlTabParam && document.getElementById(urlTabParam))
  ? urlTabParam
  : (SLUG_TO_TAB[initialUrlParsed.sub] || 'tab-control');
switchWorkspaceTab(initialTabId, { pushHistory: false });
bootWebPortal().then(() => {
  const joinInv = urlParamsInit.get('joinInvite');
  if (joinInv) {
    openJoinSwarmModal(window.location.origin, joinInv);
  }
});
