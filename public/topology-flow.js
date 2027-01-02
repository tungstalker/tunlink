(function () {
  'use strict';

  const STORAGE_POS_KEY = 'tunlink_topo_pos_v6';
  const STORAGE_THEME_KEY = 'tunlink_topo_theme_v1';
  const STORAGE_HEIGHT_KEY = 'tunlink_topo_height_v1';
  const STORAGE_LITE_KEY = 'tunlink_topo_lite_v1';
  const UPDATE_THROTTLE_MS = 300;
  const TARGET_ANIM_FPS = 25;
  const FRAME_INTERVAL_MS = Math.round(1000 / TARGET_ANIM_FPS);
  const DEFAULT_STAGE_H = 460;
  const MIN_STAGE_H = 280;
  const MAX_STAGE_H = 980;
  const WORLD_W = 2240;
  const WORLD_H = 1040;
  const SIGNAL_BANNER_AUTO_HIDE_MS = 10000;

  let signalBannerTimer = null;
  let signalBannerDismissedFp = '';
  let signalBannerLastFp = '';
  let signalBannerHovering = false;

  const TOPO_THEMES = ['electric'];
  const THEME_META = {
    electric: {
      btn: '⚡ Điện giật',
      sparkBtn: '⚡ Giật điện thử',
      demoPill: '⚡ Đang bắn xung điện thử...',
      activePill: (n) => `⚡ ${n} luồng đang chạy`
    }
  };
  let hoverTickTimer = null;
  let activeAliasPopover = null;

  const TONE_HEX = {
    amber: '#fbbf24',
    cyan: '#22d3ee',
    emerald: '#34d399',
    teal: '#2dd4bf',
    purple: '#a78bfa',
    blue: '#60a5fa',
    idle: '#64748b'
  };

  const state = {
    meshData: null,
    liveMatrix: null,
    lastGoodRawNodes: [],
    nodes: [],
    edges: [],
    nodeEls: new Map(),
    edgeEls: new Map(),
    customPos: loadSavedPositions(),
    theme: loadSavedTheme(),
    liteMode: loadSavedLiteMode(),
    transform: { x: 24, y: 18, scale: 0.76 },
    selectedNodeId: '',
    hoverNodeId: '',
    hoverTip: null, // { nodeId, clientX, clientY }
    expanded: false,
    collapsedNodes: new Set(),
    demoSparkUntil: 0,
    dragNode: null, // { id, startClientX, startClientY, origX, origY, moved }
    panState: null, // { startClientX, startClientY, origX, origY }
    pinchState: null, // { dist, centerX, centerY, origScale, origX, origY }
    pointers: new Map(),
    lastStructureKey: '',
    lastInspectorHtml: '',
    lastBoltTick: 0,
    lastVisibleCheck: 0,
    onScreen: true,
    pendingRender: false,
    updateThrottleTimer: null,
    lastRenderAt: 0,
    dashOffset: 0,
    lastAnimFrameAt: 0,
    intersectionObserver: null,
    demoSparkTimer: null,
    liveFlows: [],
    lastLiveStripFp: '',
    stripTickTimer: null,
    rafId: null,
    autoFittedOnce: false
  };

  function esc(str) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(str);
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function loadSavedPositions() {
    try {
      const raw = localStorage.getItem(STORAGE_POS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function savePositions() {
    try {
      localStorage.setItem(STORAGE_POS_KEY, JSON.stringify(state.customPos));
    } catch {}
  }

  function loadSavedTheme() {
    try {
      const val = String(localStorage.getItem(STORAGE_THEME_KEY) || '').trim();
      return TOPO_THEMES.includes(val) ? val : 'electric';
    } catch {
      return 'electric';
    }
  }

  function saveTheme() {
    try {
      localStorage.setItem(STORAGE_THEME_KEY, state.theme);
    } catch {}
  }

  function loadSavedLiteMode() {
    try {
      return localStorage.getItem(STORAGE_LITE_KEY) === '1';
    } catch {
      return false;
    }
  }

  function saveLiteMode() {
    try {
      localStorage.setItem(STORAGE_LITE_KEY, state.liteMode ? '1' : '0');
    } catch {}
  }

  function safeGetElement(id) {
    try { return document.getElementById(id); } catch { return null; }
  }

  function safeSetClass(id, cls, on) {
    const el = safeGetElement(id);
    if (el) el.classList.toggle(cls, Boolean(on));
    return el;
  }

  function safeSetAttr(id, attr, val) {
    const el = safeGetElement(id);
    if (el) el.setAttribute(attr, val);
    return el;
  }

  function safeSetText(id, text) {
    const el = safeGetElement(id);
    if (el) el.textContent = text;
    return el;
  }

  function syncLiteModeUi() {
    const topoStageEl = safeGetElement('topo-stage') || safeGetElement('topology-stage') || document.querySelector('.topo-stage');
    if (topoStageEl) topoStageEl.classList.toggle('is-lite-mode', Boolean(state.liteMode));
    safeSetClass('home-topology-card', 'is-lite-mode', Boolean(state.liteMode));
    if (document.documentElement) {
      document.documentElement.dataset.topoLite = state.liteMode ? '1' : '0';
    }
    const btn = safeGetElement('btn-topo-lite');
    if (btn) {
      btn.classList.toggle('active', Boolean(state.liteMode));
      btn.setAttribute('aria-pressed', state.liteMode ? 'true' : 'false');
      btn.textContent = state.liteMode ? '⚡ Nhẹ: BẬT' : '⚡ Chế độ Nhẹ';
    }
  }

  function setLiteMode(enabled) {
    state.liteMode = Boolean(enabled);
    saveLiteMode();
    syncLiteModeUi();
    if (state.liteMode) {
      stopAnimationLoop();
      stopHoverTick();
    }
    refreshGraphFromState(true);
    ensureAnimationLoop();
    return state.liteMode;
  }

  function toggleLiteMode() {
    return setLiteMode(!state.liteMode);
  }

  function isLiteMode() {
    return Boolean(state.liteMode);
  }

  function getSvgIcon(kind) {
    if (window.TunLinkTopoLayout && typeof window.TunLinkTopoLayout.getFlatIconSvg === 'function') {
      return window.TunLinkTopoLayout.getFlatIconSvg(kind);
    }
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="12" cy="12" r="6"/></svg>';
  }

  function mapActionTone(actionType) {
    if (actionType === 'remote-control' || actionType === 'send-file') return 'amber';
    if (actionType === 'ext-api' || actionType === 'api-call') return 'purple';
    if (actionType === 'local-llm' || actionType === 'fetch-data') return 'cyan';
    if (actionType === 'swarm-alliance' || actionType === 'mobile-act' || actionType === 'verify') return 'emerald';
    return 'blue';
  }

  function buildGraphModel() {
    const mesh = state.meshData || {};
    const mat = state.liveMatrix || mesh.liveMatrix || {};
    const topoMeta = mat.topologyMeta || {};
    const candidateNodes = Array.isArray(mesh.nodes) && mesh.nodes.length > 0
      ? mesh.nodes
      : (mat.nodes || []).filter((n) => n.deviceType !== 'cloud' && n.deviceType !== 'world');
    if (candidateNodes.length > 0) {
      state.lastGoodRawNodes = candidateNodes;
    }
    const rawNodes = candidateNodes.length > 0 ? candidateNodes : (state.lastGoodRawNodes || []);

    const matNodeById = new Map((mat.nodes || []).map((n) => [n.nodeId, n]));
    const flows = Array.isArray(mat.flows) ? mat.flows : [];
    const now = Date.now();
    const demoActive = now < state.demoSparkUntil;

    const freshFlows = flows.filter((f) => {
      if (f.status === 'running') {
        const upd = f.updated_at || f.updatedAt || f.startedAt || f.started_at || '';
        const tUpd = upd ? Date.parse(upd) : 0;
        return !tUpd || (now - tUpd) <= 180000;
      }
      const t = f.finishedAt ? Date.parse(f.finishedAt) : (f.finished_at ? Date.parse(f.finished_at) : 0);
      return Number.isFinite(t) && t > 0 && (now - t) <= 3000;
    });

    // === Luồng swarm thật: máy nào / model nào đang thực sự phục vụ request ===
    const TRAFFIC_TTL_MS = 35000;
    const normKey = (v) => String(v || '').toLowerCase().trim();
    const trafficTargets = [];
    const activeEdgesArr = Array.isArray(mat.activeEdges)
      ? mat.activeEdges
      : (Array.isArray(mat.edges) ? mat.edges.filter((ed) => ed && ed.active) : []);
    for (const f of freshFlows) {
      const toId = String(f.toNodeId || '');
      if (!toId || toId.startsWith('__')) continue;
      trafficTargets.push({
        nodeId: toId,
        engine: normKey(f.engine),
        model: normKey(f.model),
        tone: mapActionTone(f.actionType),
        running: f.status === 'running',
        at: Date.parse(f.startedAt || f.finishedAt || '') || 0
      });
    }
    for (const ae of activeEdgesArr) {
      const toId = String(ae?.target_id || '');
      if (!toId || toId.startsWith('__')) continue;
      trafficTargets.push({
        nodeId: toId,
        engine: normKey(ae.engine),
        model: normKey(ae.model_id),
        tone: 'cyan',
        running: ae.status === 'running' || ae.active === true,
        at: Date.parse(ae.started_at || '') || now
      });
    }
    const agyActivities = Array.isArray(mat.agy_activities) ? mat.agy_activities.filter((a) => a && a.node_id) : [];
    for (const act of agyActivities) {
      const isReply = act.phase === 'reply' || act.phase === 'done';
      const activeTarget = isReply ? act.node_id : (act.peer_node_id || act.node_id);
      if (activeTarget && !String(activeTarget).startsWith('__')) {
        trafficTargets.push({
          nodeId: String(activeTarget),
          engine: 'antigravity',
          model: normKey(act.task_label),
          tone: isReply ? 'emerald' : 'amber',
          running: true,
          at: Number(act.ts) || now
        });
      }
    }
    for (const mn of (mat.nodes || [])) {
      if (!mn || mn.online === false || !mn.nodeId || mn.nodeId.startsWith('__')) continue;
      const busySvc = (Array.isArray(mn.aiServices) ? mn.aiServices : []).find((s) => s && (Number(s.active_requests) > 0 || s.status === 'active' || s.active === true));
      if (busySvc || mn.state === 'running' || mn.busy === true) {
        trafficTargets.push({
          nodeId: mn.nodeId,
          engine: normKey(busySvc?.id || mn.activeEngine || 'local-ai'),
          model: normKey(busySvc?.activeModel || mn.activeModel || ''),
          tone: 'cyan',
          running: true,
          at: now
        });
      }
    }
    const activeJobs = Array.isArray(mat.activeJobs) ? mat.activeJobs : [];
    for (const job of activeJobs) {
      const jobAt = Date.parse(job?.createdAt || '') || 0;
      if (jobAt && (now - jobAt) > 10 * 60 * 1000) continue;
      for (const sub of (Array.isArray(job?.subtasks) ? job.subtasks : [])) {
        if (!sub || !sub.nodeId) continue;
        trafficTargets.push({
          nodeId: sub.nodeId,
          engine: normKey(sub.engine),
          model: normKey(sub.model),
          tone: 'emerald',
          running: String(job.status || '') === 'running',
          at: jobAt
        });
      }
    }
    const servingNodeIds = new Set(trafficTargets.map((t) => t.nodeId));
    const servingToneFor = (nodeId) => (trafficTargets.find((t) => t.nodeId === nodeId) || {}).tone || 'cyan';
    // Ghép flow thật với đúng chip AI đã phục vụ (Local AI / Strata / Magnitude / model cụ thể)
    const findServingTarget = (nodeId, svc) => {
      const svcId = normKey(svc && svc.id);
      const svcKey = svcId.replace(/-ai$/, '');
      const svcText = [svc && svc.detail, svc && svc.activeModel, svc && svc.model, svc && svc.label]
        .filter(Boolean).join(' ').toLowerCase();
      let best = null;
      for (const t of trafficTargets) {
        if (t.nodeId !== nodeId) continue;
        const tModelBase = t.model ? t.model.split('/').pop() : '';
        const engineHit = Boolean(t.engine && svcId && (
          svcId === t.engine
          || svcKey === t.engine
          || svcId.includes(t.engine)
          || t.engine.includes(svcId)
          || (svcKey && t.engine.includes(svcKey))
          || (svcId === 'splash-ai' && ['splash', 'local-ai', 'react-coder', 'swarm-24x7'].includes(t.engine))
        ));
        const modelHit = Boolean(svcText && ((t.model && svcText.includes(t.model)) || (tModelBase && tModelBase.length >= 4 && svcText.includes(tModelBase))));
        if (!engineHit && !modelHit) continue;
        const score = (modelHit ? 2 : 0) + (t.running ? 1 : 0) + (engineHit ? 1 : 0);
        if (!best || score > best.score) best = Object.assign({}, t, { score });
      }
      return best;
    };

    const nodes = [];
    const edges = [];

    const swarmHostId = String(mesh.swarmHostNodeId || topoMeta.swarmHostNodeId || '').trim();
    const hubRaw = (swarmHostId ? rawNodes.find((n) => n.nodeId === swarmHostId) : null)
      || rawNodes.find((n) => n.isSelf)
      || rawNodes[0]
      || {
        nodeId: mesh.selfNodeId || 'hub',
        nodeName: mesh.nodeName || 'TunLink Hub',
        online: true,
        isSelf: true
      };
    const activeSwarmName =
      topoMeta.activeSwarmName ||
      mesh.swarms?.find?.((s) => s.swarmId === mesh.activeSwarmId)?.name ||
      `Swarm ${hubRaw.nodeName || 'TunLink'}`;

    const activeCount = freshFlows.filter((f) => f.status === 'running').length;

    // 1. Center Hub Node (9Router golden core)
    const hubId = 'hub-core';
    nodes.push({
      id: hubId,
      kind: 'hub',
      nodeId: hubRaw.nodeId,
      title: 'TunLink Router',
      iconKind: 'hub',
      iconCls: 'topo-icon-hub',
      subText: activeSwarmName,
      subKind: activeCount > 0 ? 'running' : 'idle',
      countBadge: freshFlows.length > 0 || demoActive ? Math.max(1, activeCount || freshFlows.length) : 0,
      online: true,
      electric: freshFlows.length > 0 || demoActive,
      tone: 'amber',
      defaultX: 500,
      defaultY: 360,
      meta: {
        type: 'hub',
        detail: `Trung tâm điều phối: ${hubRaw.nodeName} • ${activeSwarmName}`,
        targetNodeId: hubRaw.nodeId
      }
    });

    // 2. Left Column: World External API (/v1 & Hermes) + Cloud API Pool
    const wg = topoMeta.worldGateway || null;
    const worldFlows = freshFlows.filter((f) => f.actionType === 'ext-api' || f.fromNodeId === '__external_client__');
    const worldElectric = worldFlows.length > 0 || demoActive;
    const worldLabel = wg?.activeKeysCount
      ? `${wg.activeKeysCount} key • ${wg.todayRequests || 0} lượt`
      : (wg?.publicUrl ? 'Mở cổng /v1 Internet' : 'OpenAI /v1 & Hermes');

    nodes.push({
      id: 'world-api',
      kind: 'world',
      title: 'World API (/v1)',
      iconKind: 'world',
      iconCls: 'topo-icon-world',
      subText: worldFlows[0]?.model ? `Hermes/3rd: ${worldFlows[0].model}` : worldLabel,
      subKind: worldElectric ? 'running' : 'idle',
      online: wg?.enabled !== false,
      electric: worldElectric,
      tone: 'purple',
      defaultX: 60,
      defaultY: 120,
      meta: {
        type: 'world',
        detail: wg?.publicUrl
          ? `Cổng API công khai: ${wg.publicUrl}/v1 • ${wg.activeKeysCount || 0} key hoạt động`
          : 'Cổng OpenAI-compatible /v1 cho Hermes Agent & bên thứ 3'
      }
    });

    edges.push({
      id: 'edge-world-hub',
      from: 'world-api',
      to: hubId,
      electric: worldElectric || worldFlows.length > 0,
      tone: 'purple',
      label: ''
    });

    // 2.1. Nguồn request riêng: Liên minh (trả Token) và Nhóm bạn riêng (0 Token)
    const reqSources = topoMeta.requestSources || {};
    const allianceStats = reqSources.alliance || {};
    const groupStats = reqSources['friend-group'] || {};
    const allianceFlows = freshFlows.filter((f) => f.actionType === 'alliance-api' || f.source === 'alliance');
    const groupFlows = freshFlows.filter((f) => f.actionType === 'group-api' || f.source === 'friend-group');
    const fmtLastAt = (iso) => {
      const t = Date.parse(iso || '');
      if (!Number.isFinite(t)) return '';
      const sec = Math.max(0, Math.round((now - t) / 1000));
      if (sec < 60) return `${sec}s trước`;
      if (sec < 3600) return `${Math.round(sec / 60)}p trước`;
      return `${Math.round(sec / 3600)}h trước`;
    };

    const allianceRunning = allianceFlows.filter((f) => f.status === 'running');
    const allianceElectric = allianceRunning.length > 0 || Number(allianceStats.running || 0) > 0;
    const allianceCount = Number(allianceStats.count || 0);
    const allianceToday = Number(allianceStats.today || 0);
    nodes.push({
      id: 'alliance-api',
      kind: 'api',
      title: 'Alliance API',
      iconKind: 'alliance',
      iconCls: 'topo-icon-alliance',
      subText: allianceCount > 0
        ? `🤝 ${allianceCount} request • ${allianceToday} hôm nay${allianceStats.lastPeer ? ` • ${allianceStats.lastPeer}` : ''}`
        : (topoMeta.allianceJoined ? 'Đã vào Liên minh • chưa nhận request' : 'Chưa tham gia Liên minh'),
      subKind: allianceElectric ? 'running' : 'idle',
      online: Boolean(topoMeta.allianceJoined) || allianceCount > 0,
      electric: allianceElectric,
      tone: 'emerald',
      countBadge: allianceCount,
      defaultX: 60,
      defaultY: 320,
      meta: {
        type: 'alliance',
        detail: `Request API từ Liên minh Swarm (Blockchain Token): ${allianceCount} lượt nhận${allianceStats.lastPeer ? ` • gần nhất từ ${allianceStats.lastPeer}` : ''}${allianceStats.lastAt ? ` • ${fmtLastAt(allianceStats.lastAt)}` : ''}${allianceStats.lastModel ? ` • model ${allianceStats.lastModel}` : ''}`
      }
    });
    edges.push({
      id: 'edge-alliance-hub',
      from: 'alliance-api',
      to: hubId,
      electric: allianceElectric,
      tone: 'emerald',
      label: allianceElectric ? 'Liên minh' : ''
    });

    const groupRunning = groupFlows.filter((f) => f.status === 'running');
    const groupElectric = groupRunning.length > 0 || Number(groupStats.running || 0) > 0;
    const groupCount = Number(groupStats.count || 0);
    const groupToday = Number(groupStats.today || 0);
    const groupList = Array.isArray(topoMeta.privateGroups) && topoMeta.privateGroups.length
      ? topoMeta.privateGroups
      : (Array.isArray(mesh.privateGroups) ? mesh.privateGroups : []);
    const activeGroup = groupList.find((g) => g && g.active) || groupList[0] || null;
    const groupName = String(activeGroup?.name || '');
    nodes.push({
      id: 'group-api',
      kind: 'api',
      title: 'Nhóm bạn (0 TLT)',
      iconKind: 'group',
      iconCls: 'topo-icon-group',
      subText: groupCount > 0
        ? `👥 ${groupCount} request • ${groupToday} hôm nay${groupStats.lastPeer ? ` • ${groupStats.lastPeer}` : ''}`
        : (groupName ? `${groupName} • chưa nhận request` : 'Chưa có nhóm bạn riêng'),
      subKind: groupElectric ? 'running' : 'idle',
      online: Boolean(groupCount > 0 || groupName),
      electric: groupElectric,
      tone: 'teal',
      countBadge: groupCount,
      defaultX: 60,
      defaultY: 720,
      meta: {
        type: 'friend-group',
        detail: `Request API từ Nhóm bạn riêng (miễn phí 0 TLT): ${groupCount} lượt nhận${groupStats.lastPeer ? ` • gần nhất từ ${groupStats.lastPeer}` : ''}${groupStats.lastAt ? ` • ${fmtLastAt(groupStats.lastAt)}` : ''}${groupStats.lastModel ? ` • model ${groupStats.lastModel}` : ''}`
      }
    });
    edges.push({
      id: 'edge-group-hub',
      from: 'group-api',
      to: hubId,
      electric: groupElectric,
      tone: 'teal',
      label: groupElectric ? 'Nhóm bạn' : ''
    });

    const apiPoolCount = mesh.aiPool?.activeApiCount || 0;
    const cloudMatNode = matNodeById.get('__external_api__');
    const cloudFlows = freshFlows.filter((f) => f.toNodeId === '__external_api__' || f.actionType === 'api-call');
    const cloudElectric = cloudFlows.some((f) => f.status === 'running') || (demoActive && apiPoolCount > 0);
    const cloudOnline = apiPoolCount > 0 || Boolean(cloudMatNode?.online);
    if (cloudOnline || cloudMatNode || cloudFlows.length > 0) {
      const topApi = (mesh.aiPool?.apiProviders || []).find((p) => p.enabled);
      nodes.push({
        id: 'cloud-pool',
        kind: 'cloud',
        title: 'Cloud API Pool',
        iconKind: 'cloud',
        iconCls: 'topo-icon-cloud',
        subText: cloudFlows[0]?.model || (topApi ? `${topApi.provider}: ${topApi.model}` : (cloudMatNode?.activeModel || cloudMatNode?.actionLabel || `${apiPoolCount} API ngoài`)),
        subKind: cloudElectric ? 'running' : 'idle',
        online: cloudOnline,
        electric: cloudElectric,
        tone: 'purple',
        defaultX: 60,
        defaultY: 520,
        meta: {
          type: 'cloud',
          detail: apiPoolCount > 0
            ? `${apiPoolCount} External API Provider đang bật trong cụm`
            : (cloudMatNode?.actionLabel || 'External API Pool của cụm Swarm')
        }
      });
      edges.push({
        id: 'edge-hub-cloud',
        from: hubId,
        to: 'cloud-pool',
        electric: cloudElectric || cloudFlows.length > 0,
        tone: 'purple',
        label: ''
      });
    }

    // 3. Bottom: Active Swarm & Optional Alliance Target
    const swarmFlows = freshFlows.filter((f) => f.actionType === 'plan' || f.actionType === 'ai-work' || f.actionType === 'swarm-alliance');
    const swarmElectric = swarmFlows.some((f) => f.status === 'running') || activeJobs.some((j) => String(j && j.status || '') === 'running') || demoActive;
    nodes.push({
      id: 'swarm-active',
      kind: 'swarm',
      title: activeSwarmName,
      iconKind: 'swarm',
      iconCls: 'topo-icon-swarm',
      subText: topoMeta.allianceJoined ? 'Swarm + Liên minh Toàn cầu' : `${rawNodes.filter((n) => n.online).length}/${rawNodes.length} máy sẵn sàng`,
      subKind: swarmElectric ? 'running' : 'idle',
      online: true,
      electric: swarmElectric,
      tone: 'emerald',
      defaultX: 500,
      defaultY: 680,
      meta: {
        type: 'swarm',
        detail: `Cụm Swarm đang chạy: ${activeSwarmName}${topoMeta.allianceJoined ? ' (Đã kết nối Swarm Alliance)' : ''}`
      }
    });
    edges.push({
      id: 'edge-hub-swarm',
      from: hubId,
      to: 'swarm-active',
      electric: swarmElectric,
      tone: 'emerald',
      label: ''
    });

    // 4. Right Side: Every Machine + Attached Satellite Chips for ALL Configured & Active AI / API / Web / Software
    const sortedMachineNodes = rawNodes.slice().sort((a, b) => {
      const aOnline = a?.online ? 1 : 0;
      const bOnline = b?.online ? 1 : 0;
      if (aOnline !== bOnline) return bOnline - aOnline;
      const aSelf = a?.isSelf ? 1 : 0;
      const bSelf = b?.isSelf ? 1 : 0;
      if (aSelf !== bSelf) return bSelf - aSelf;
      const aSlot = Number.isInteger(Number(a?.slot)) ? Number(a.slot) : 9999;
      const bSlot = Number.isInteger(Number(b?.slot)) ? Number(b.slot) : 9999;
      if (aSlot !== bSlot) return aSlot - bSlot;
      return String(a?.nodeName || a?.nodeId || '').localeCompare(String(b?.nodeName || b?.nodeId || ''));
    });
    const machineNodes = sortedMachineNodes.slice(0, 32);
    const isDetectedEngineLive = (nodeObj, key, svcId, modelTxt) => {
      const nid = nodeObj?.nodeId;
      if (!nid) return false;
      const cleanMod = String(modelTxt || '').trim().toLowerCase();
      const baseMod = cleanMod && !cleanMod.startsWith(':') ? cleanMod.split('/').pop() : '';
      const hasOllama = Boolean(nodeObj?.ollama?.available || nodeObj?.ollamaAvailable);
      const matchEng = (rawEng) => {
        const e = String(rawEng || '').toLowerCase().trim();
        if (!e) return false;
        if (e === key || e === svcId) return true;
        if (key === 'splash' && !hasOllama && ['local-ai', 'react-coder', 'swarm-24x7', 'auto'].includes(e)) return true;
        return false;
      };
      const matchMod = (rawMod) => {
        const m = String(rawMod || '').toLowerCase();
        return Boolean(m && ((cleanMod && cleanMod.length >= 4 && !cleanMod.startsWith(':') && m.includes(cleanMod)) || (baseMod && baseMod.length >= 4 && m.includes(baseMod))));
      };
      const hitFlow = freshFlows.some((f) => f.status === 'running' && (f.toNodeId === nid || f.fromNodeId === nid) && (matchEng(f.engine) || matchMod(f.model)));
      if (hitFlow) return true;
      return activeEdgesArr.some((ae) => (ae.active || ae.status === 'running') && (ae.target_id === nid || ae.source_id === nid) && (matchEng(ae.engine) || matchMod(ae.model_id)));
    };
    const buildFallbackServices = (n, matN, loadedModels, installedModels, activeLlmName, hasRunningLlm) => {
      if (Array.isArray(matN?.aiServices) && matN.aiServices.length > 0) {
        const merged = matN.aiServices.map((s) => {
          if (!s) return s;
          const sid = String(s.id || '').toLowerCase();
          if ((sid === 'splash-ai' || sid === 'omlx-ai' || sid === 'lmstudio-ai') && s.status !== 'stopped') {
            const key = sid.replace(/-ai$/, '');
            if (isDetectedEngineLive(n, key, sid, s.activeModel || s.detail)) {
              return { ...s, status: 'active', active: true, label: String(s.label || '').replace(/\((?:IDLE|CONFIGURED|RUNNING)\)/i, '(BUSY)') };
            }
          }
          return s;
        });
        const engMetaMerge = {
          splash: { key: 'splash', id: 'splash-ai', label: 'Splash', icon: '🌊' },
          omlx: { key: 'omlx', id: 'omlx-ai', label: 'oMLX', icon: '🍏' },
          lmstudio: { key: 'lmstudio', id: 'lmstudio-ai', label: 'LM Studio', icon: '🧪' }
        };
        for (const de of (Array.isArray(n.detected_engines) ? n.detected_engines : [])) {
          const meta = de && engMetaMerge[String(de.type || '').toLowerCase()];
          if (!meta || !(de.installed || de.running) || merged.some((s) => s && s.id === meta.id)) continue;
          const isRun = Boolean(de.running && Array.isArray(de.active_models) && de.active_models.length > 0);
          const squatted = de.port_squatted_by ? `SQUATTED:${de.port_squatted_by}` : '';
          const modelTxt = isRun ? de.active_models[0] : (de.installed_models?.[0] || `:${de.port || ''}`);
          const agentTag = (n.agentless || de.agentless) ? ' • Agentless' : '';
          const activeSlots = Number(de.active_requests ?? de.active_slots) || 0;
          const flowRun = isDetectedEngineLive(n, meta.key, meta.id, modelTxt);
          const trulyActive = Boolean(!squatted && de.running && (activeSlots > 0 || flowRun));
          const stText = squatted || (trulyActive ? 'BUSY' : (String(de.status || '').toUpperCase() || (de.running ? 'IDLE' : 'STOPPED')));
          merged.unshift({
            id: meta.id,
            kind: 'local',
            label: `${meta.label} (${stText})`,
            icon: meta.icon,
            detail: `${modelTxt} • ${activeSlots}/${Number(de.max_concurrency) || 1} slots${agentTag}`,
            activeModel: modelTxt,
            status: squatted || stText === 'STALE' ? 'stopped' : (de.running ? (trulyActive ? 'active' : 'configured') : 'stopped'),
            active: trulyActive,
            configured: true,
            verified: Boolean(!squatted && de.running)
          });
        }
        return merged;
      }
      const out = [];
      if (n.ollama?.available || installedModels.length > 0 || loadedModels.length > 0) {
        out.push({
          id: 'local-ai',
          kind: 'local',
          label: 'Local AI',
          icon: '🦙',
          detail: activeLlmName || n.activeModel || installedModels[0] || 'Ollama',
          status: hasRunningLlm ? 'active' : 'configured',
          active: hasRunningLlm,
          configured: true,
          verified: true
        });
      }
      const detEngines = Array.isArray(n.detected_engines) ? n.detected_engines : [];
      const engMetaMap = {
        splash: { key: 'splash', id: 'splash-ai', label: 'Splash', icon: '🌊' },
        omlx: { key: 'omlx', id: 'omlx-ai', label: 'oMLX', icon: '🍏' },
        lmstudio: { key: 'lmstudio', id: 'lmstudio-ai', label: 'LM Studio', icon: '🧪' }
      };
      for (const de of detEngines) {
        const meta = de && engMetaMap[String(de.type || '').toLowerCase()];
        if (!meta || !(de.installed || de.running)) continue;
        const isRun = Boolean(de.running && Array.isArray(de.active_models) && de.active_models.length > 0);
        const squatted = de.port_squatted_by ? `SQUATTED:${de.port_squatted_by}` : '';
        const stLabel = squatted || String(de.status || '').toUpperCase() || (de.running ? (matN?.state === 'running' ? 'BUSY' : (isRun ? 'RUNNING' : 'IDLE')) : 'STOPPED');
        const modelTxt = isRun ? de.active_models[0] : (de.installed_models?.[0] || `:${de.port || ''}`);
        const agentTag = (n.agentless || de.agentless) ? ' • Agentless' : '';
        const activeSlots = Number(de.active_requests ?? de.active_slots) || 0;
        const flowRun = isDetectedEngineLive(n, meta.key, meta.id, modelTxt);
        const trulyActive = Boolean(!squatted && de.running && (activeSlots > 0 || flowRun));
        out.push({
          id: meta.id,
          kind: 'local',
          label: `${meta.label} (${trulyActive ? 'BUSY' : (stLabel === 'STALE' ? 'STALE' : (de.running ? 'IDLE' : 'STOPPED'))})`,
          icon: meta.icon,
          detail: `${modelTxt} • ${activeSlots}/${Number(de.max_concurrency) || 1} slots${agentTag}`,
          activeModel: modelTxt,
          active_requests: activeSlots,
          status: squatted || stLabel === 'STALE' ? 'stopped' : (de.running ? (trulyActive ? 'active' : 'configured') : 'stopped'),
          active: trulyActive,
          configured: true,
          verified: Boolean(!squatted && de.running)
        });
      }
      if (n.strata?.available || n.strata?.starting || n.strata?.installed || n.preferredLocalEngine === 'strata' || matN?.strataAvailable) {
        const strataModels = Array.isArray(n.strata?.models)
          ? n.strata.models.map((m) => m.name || m.id || m)
          : (Array.isArray(matN?.strataModels) ? matN.strataModels : []);
        const isStrataRun = Boolean(n.strata?.available && matN?.state === 'running' && String(matN.activeEngine || '').toLowerCase() === 'strata');
        const st = n.strata?.available ? (isStrataRun ? 'active' : 'configured') : (n.strata?.starting ? 'starting' : 'stopped');
        const det = n.strata?.available
          ? (n.strata?.activeModel || strataModels[0] || ':11435')
          : (n.strata?.starting ? (n.strata?.statusDetail || 'Đang nạp model...') : 'Đã dừng (bấm để bật lại)');
        out.push({
          id: 'strata-ai',
          kind: 'local',
          label: 'Strata AI',
          icon: '⚡',
          detail: det,
          status: st,
          active: isStrataRun,
          configured: true,
          verified: Boolean(n.strata?.available)
        });
      }
      for (const eng of [
        { key: 'magnitude', id: 'magnitude-ai', label: 'Magnitude AI', icon: '🧲', port: 10100 },
        { key: 'basalt', id: 'basalt-ai', label: 'Basalt AI', icon: '🪨', port: 0 },
        { key: 'unsloth', id: 'unsloth-ai', label: 'Unsloth MLX', icon: '🦥', port: 8888 }
      ]) {
        const es = n[eng.key] || {};
        if (!(es.available || es.starting || es.installed || n.preferredLocalEngine === eng.key)) continue;
        const activeEng = String(matN?.activeEngine || '').toLowerCase();
        const flowRun = freshFlows.some((f) => f.status === 'running' && (f.toNodeId === n.nodeId || f.fromNodeId === n.nodeId) && (String(f.engine || '').toLowerCase() === eng.key || String(f.engine || '').toLowerCase() === eng.id));
        const run = Boolean(es.available && (flowRun || (matN?.state === 'running' && (activeEng === eng.key || activeEng === eng.id))));
        out.push({
          id: eng.id,
          kind: 'local',
          label: eng.label,
          icon: eng.icon,
          detail: es.available ? (es.activeModel || (eng.port ? `:${eng.port}` : eng.label)) : (es.starting ? 'Đang khởi động...' : 'Đã dừng'),
          status: es.available ? (run ? 'active' : 'configured') : (es.starting ? 'starting' : 'stopped'),
          active: run,
          configured: true,
          verified: Boolean(es.available)
        });
      }
      const cliLabels = { agy: 'Antigravity', claude: 'Claude Code', opencode: 'OpenCode', gemini: 'Gemini CLI', codex: 'Codex', openclaw: 'OpenClaw', hermes: 'Hermes' };
      const cliIcons = { agy: '🚀', claude: '🟠', opencode: '⚡', gemini: '💎', codex: '🟢', openclaw: '🦞', hermes: '🪽' };
      const cliSeen = new Set();
      const cliCandidates = [
        ...Object.values(n.agents || {}).filter((ag) => ag && ag.available).map((ag) => ({ id: ag.id, version: ag.version })),
        ...(Array.isArray(n.clis) ? n.clis.map((cid) => ({ id: cid, version: 'installed' })) : []),
        ...(Array.isArray(matN?.clis) ? matN.clis.map((cid) => ({ id: cid, version: 'installed' })) : [])
      ];
      for (const ag of cliCandidates) {
        const cid = String(ag.id || '').toLowerCase();
        if (!cid || cliSeen.has(cid)) continue;
        cliSeen.add(cid);
        const isRun = Boolean(matN?.state === 'running' && String(matN.activeEngine || '').toLowerCase() === cid);
        out.push({
          id: cid,
          kind: 'cli',
          label: cliLabels[cid] || cid.toUpperCase(),
          icon: cliIcons[cid] || '⚡',
          detail: ag.version || 'Đã cài sẵn',
          status: isRun ? 'active' : 'configured',
          active: isRun,
          configured: true,
          verified: true
        });
      }
      const isHostNode = swarmHostId ? n.nodeId === swarmHostId : Boolean(n.isSelf);
      const apis = (mesh.aiPool?.apiProviders || []).filter((p) => p && p.enabled !== false && (p.assignedNodeId === n.nodeId || (isHostNode && (!p.assignedNodeId || p.shareWithMesh !== false))));
      const seenProv = new Set();
      for (const p of apis) {
        const pk = String(p.provider || 'custom').toLowerCase();
        if (seenProv.has(pk)) continue;
        seenProv.add(pk);
        out.push({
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
      const webs = (mesh.aiPool?.webAiChannels || []).filter((w) => w && w.enabled !== false && (w.assignedNodeId === n.nodeId || (isHostNode && (!w.assignedNodeId || w.shareWithMesh !== false))));
      for (const w of webs) {
        out.push({
          id: `web:${w.id}`,
          kind: 'web',
          label: w.name || 'Web AI',
          icon: w.icon || '🌐',
          detail: w.verified ? 'Đã xác minh' : 'Bản Web',
          url: w.url || '',
          status: 'configured',
          active: false,
          configured: true,
          verified: Boolean(w.verified)
        });
      }
      if (n.isSelf && Array.isArray(mesh.ecosystem?.builtins)) {
        for (const b of mesh.ecosystem.builtins) {
          if (!b || (!b.installed && !b.running && !b.gatewayOnline)) continue;
          if (out.some((x) => x.id === b.id)) continue;
          out.push({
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
      return out;
    };

    // Precompute services & dynamic Y positions so machines and satellite chips never collide
    const machinePrepared = machineNodes.map((n) => {
      const matN = matNodeById.get(n.nodeId);
      const loadedModels = Array.isArray(n.ollama?.loadedModels) && n.ollama.loadedModels.length > 0
        ? n.ollama.loadedModels
        : (Array.isArray(matN?.loadedModels) ? matN.loadedModels : []);
      const installedModels = Array.isArray(n.ollama?.models)
        ? n.ollama.models.map((m) => m.name)
        : (Array.isArray(matN?.installedModels) ? matN.installedModels : []);
      const activeLlmName = loadedModels[0]?.name
        || (matN?.state === 'running' && matN?.activeEngine === 'local-ai' ? matN.activeModel : '')
        || (n.ollama?.available && n.preferredLocalEngine !== 'strata' && n.preferredLocalEngine !== 'magnitude' && n.preferredLocalEngine !== 'basalt' ? (n.activeModel || '') : '');
      const hasRunningLlm = Boolean(matN?.state === 'running' && matN?.activeEngine === 'local-ai');
      const services = buildFallbackServices(n, matN, loadedModels, installedModels, activeLlmName, hasRunningLlm);
      const visibleSatCount = Math.min(8, services.length + (services.length > 8 ? 1 : 0));
      // When >= 4 satellites, arrange into 2 columns with generous spacing so wiring stays crisp!
      const rowSlots = visibleSatCount >= 4 ? Math.ceil(visibleSatCount / 2) : Math.max(1, visibleSatCount);
      const blockHeight = Math.max(152, rowSlots * 96);
      return { n, matN, loadedModels, installedModels, activeLlmName, hasRunningLlm, services, blockHeight };
    });

    const brainRawId = String(mesh.orchestratorBrain?.resolved?.node_id || mesh.leadAi?.nodeId || '').trim();
    const layoutHelper = window.TunLinkTopoLayout;
    const onlineMachines = machinePrepared.filter((x) => x.n.online);
    const offlineMachines = machinePrepared.filter((x) => !x.n.online);
    const shouldExpandNode = (entry) => {
      const nid = entry.n.nodeId;
      return entry.services.length > 0 && !(state.collapsedNodes && state.collapsedNodes.has(nid));
    };
    const expandedSet = new Set(onlineMachines.filter(shouldExpandNode).map((x) => x.n.nodeId));
    const childCountsByNode = {};
    onlineMachines.forEach(({ n, services }) => {
      childCountsByNode[`node-${n.nodeId}`] = expandedSet.has(n.nodeId) ? Math.min(8, services.length) : 0;
    });
    const brainTopoId = brainRawId && onlineMachines.some((x) => x.n.nodeId === brainRawId) ? `node-${brainRawId}` : '';
    const tiered = layoutHelper && typeof layoutHelper.computeTieredLayout === 'function'
      ? layoutHelper.computeTieredLayout({
          hubId,
          brainNodeId: brainTopoId,
          onlineMachines: onlineMachines.map((x) => `node-${x.n.nodeId}`),
          offlineMachines: offlineMachines.map((x) => `node-${x.n.nodeId}`),
          childCountsByNode,
          hasCloud: Boolean(nodes.find((x) => x.id === 'cloud-pool')),
          hasWorld: Boolean(nodes.find((x) => x.id === 'world-api')),
          hasAlliance: Boolean(nodes.find((x) => x.id === 'alliance-api')),
          hasGroup: Boolean(nodes.find((x) => x.id === 'group-api'))
        })
      : null;
    state.busLanes = tiered?.busLanes || null;
    state.layoutMeta = tiered || null;

    if (tiered) {
      for (const topNode of nodes) {
        if (tiered.positions[topNode.id]) {
          topNode.defaultX = tiered.positions[topNode.id].x;
          topNode.defaultY = tiered.positions[topNode.id].y;
        }
      }
      state.offlineDivider = tiered.offlineDivider;
    } else {
      state.offlineDivider = null;
    }

    // Rewire Cloud API Pool edge through Brain when Brain is distinct and online (logical flow: Hub -> Brain -> Cloud)
    const cloudEdge = edges.find((ed) => ed.id === 'edge-hub-cloud');
    if (cloudEdge && brainTopoId && brainTopoId !== hubId) {
      cloudEdge.from = brainTopoId;
    }
    // Remove legacy vertical swarm-active card from tiered layout
    const swarmIdx = nodes.findIndex((x) => x.id === 'swarm-active');
    if (swarmIdx >= 0) nodes.splice(swarmIdx, 1);
    const swarmEdgeIdx = edges.findIndex((x) => x.id === 'edge-hub-swarm');
    if (swarmEdgeIdx >= 0) edges.splice(swarmEdgeIdx, 1);

    const anyWorkerActive = onlineMachines.some((x) => x.n.nodeId !== brainRawId && servingNodeIds.has(x.n.nodeId));
    const brainHasFlow = Boolean(brainRawId && (servingNodeIds.has(brainRawId) || activeEdgesArr.some((e) => e.target_id === brainRawId || e.source_id === brainRawId) || freshFlows.some((f) => f.status === 'running' && (f.fromNodeId === brainRawId || f.toNodeId === brainRawId))));

    machinePrepared.forEach(({ n, matN, loadedModels, installedModels, activeLlmName, hasRunningLlm, services }, mIdx) => {
      const mFlows = n.online ? freshFlows.filter((f) => f.fromNodeId === n.nodeId || f.toNodeId === n.nodeId) : [];
      const isCtrlActive = Boolean(n.online) && mFlows.some((f) => f.status === 'running' && (f.actionType === 'remote-control' || f.actionType === 'send-file'));
      const isServingTraffic = Boolean(n.online) && servingNodeIds.has(n.nodeId);
      const isBrainNode = Boolean(n.online && brainRawId && n.nodeId === brainRawId);
      const isAnyActive = Boolean(n.online) && (isServingTraffic || mFlows.some((f) => f.status === 'running') || hasRunningLlm || services.some((s) => s.status === 'active') || demoActive);

      const plat = String(n.platform || '').toLowerCase();
      const iconKind = layoutHelper?.detectPlatformIconKind
        ? layoutHelper.detectPlatformIconKind(plat, n.deviceType)
        : (plat === 'android' || n.deviceType === 'mobile' ? 'android' : (plat === 'darwin' ? 'mac' : (plat === 'linux' ? 'linux' : 'windows')));
      const iconCls = iconKind === 'android'
        ? 'topo-icon-android'
        : (iconKind === 'linux' ? 'topo-icon-linux' : (iconKind === 'mac' ? 'topo-icon-mac' : 'topo-icon-win'));

      const mTopoId = `node-${n.nodeId}`;
      const pos = tiered?.positions?.[mTopoId] || { x: 200 + (mIdx % 4) * 300, y: n.online ? 240 : 520 };
      const mx = pos.x;
      const my = pos.y;

      const gpusList = Array.isArray(n.gpu?.gpus) ? n.gpu.gpus : [];
      const gpuCount = Number(n.gpu?.count) || (gpusList.length > 0 ? gpusList.length : (n.gpu?.vramGb > 0 ? 1 : 0));
      const perGpuNote = gpusList.length > 1
        ? ` [${gpusList.map((g) => `#${g.index ?? 0} ${g.name} ${g.vramGb || 0}GB`).join(' + ')}]`
        : '';
      const gpuLabel = `${gpuCount > 1 ? `${gpuCount}× VGA • ` : ''}${n.gpu?.name || 'CPU'}${n.gpu?.vramGb ? ` (${n.gpu.vramGb}GB VRAM)` : ''}${perGpuNote}`;
      const configuredSummary = services.length > 0
        ? `${services.filter((s) => s.status === 'active').length > 0 ? '⚡ ' : ''}${services.length} dịch vụ`
        : `${gpuCount > 1 ? `${gpuCount}× VGA • ` : ''}${n.gpu?.name || 'CPU'}${n.gpu?.vramGb ? ` • ${n.gpu.vramGb}GB` : ''}`;

      const strataActiveName = (n.strata?.available && (n.preferredLocalEngine === 'strata' || matN?.activeEngine === 'strata'))
        ? (n.strata?.activeModel || matN?.strataModels?.[0] || 'Strata AI')
        : '';
      const magnitudeActiveName = (n.magnitude?.available && (n.preferredLocalEngine === 'magnitude' || matN?.activeEngine === 'magnitude'))
        ? (n.magnitude?.activeModel || 'Magnitude AI')
        : '';
      let servingModelLabel = '';
      if (isServingTraffic) {
        const byFlow = trafficTargets.find((t) => t.nodeId === n.nodeId && t.model);
        if (byFlow) servingModelLabel = byFlow.model;
        if (!servingModelLabel) {
          const sat = services.find((svc) => findServingTarget(n.nodeId, svc) && (svc.activeModel || svc.detail));
          if (sat) servingModelLabel = sat.activeModel || sat.detail || '';
        }
      }
      const subText = !n.online
        ? 'Offline'
        : (isServingTraffic && servingModelLabel)
        ? `⚡ ${servingModelLabel}`
        : magnitudeActiveName
        ? `🧲 ${magnitudeActiveName}`
        : strataActiveName
        ? `⚡ ${strataActiveName}`
        : activeLlmName
        ? `🦙 ${activeLlmName}`
        : (matN?.state === 'running' ? matN.actionLabel : configuredSummary);

      const isExpanded = expandedSet.has(n.nodeId);
      const summaryChip = window.TunLinkTopoHelpers?.formatServiceSummaryChip
        ? window.TunLinkTopoHelpers.formatServiceSummaryChip(services)
        : (services.length > 0 ? `${services.length} dịch vụ` : 'Sẵn sàng');
      const displayTitle = n.display_name || matN?.display_name || n.nodeName;
      nodes.push({
        id: mTopoId,
        kind: 'machine',
        nodeId: n.nodeId,
        isBrain: isBrainNode,
        childCount: n.online ? services.length : 0,
        childrenExpanded: isExpanded,
        summaryChip: n.online ? summaryChip : '',
        title: `${displayTitle}${n.isSelf ? ' ★' : ''}`,
        iconKind,
        iconCls,
        subText,
        subKind: !n.online ? 'idle' : (isCtrlActive ? 'ctrl' : (isServingTraffic || hasRunningLlm || services.some((s) => s.status === 'active') ? 'running' : 'idle')),
        online: Boolean(n.online),
        electric: isAnyActive,
        tone: !n.online ? 'idle' : (isBrainNode ? 'amber' : (isCtrlActive ? 'amber' : (hasRunningLlm ? 'cyan' : 'emerald'))),
        defaultX: mx,
        defaultY: my,
        meta: {
          type: 'machine',
          nodeId: n.nodeId,
          activeModel: magnitudeActiveName || strataActiveName || activeLlmName || matN?.activeModel || '',
          quota: matN?.quotaSummary ? { label: matN.quotaSummary.label, remainingPct: matN.quotaSummary.avgRemainingPct } : null,
          signalHealth: matN?.signalHealth || (!n.online ? { status: 'offline', error: 'Máy đang tắt (Offline)', hint: 'Bật máy hoặc dùng Wake-on-LAN khi cần sử dụng.' } : { status: 'ok', error: '', hint: '' }),
          setupCompliance: matN?.setupCompliance || { ok: true, label: '✅ Đúng tiêu chí setup', detail: `Động cơ: ${n.preferredLocalEngine || 'auto'}` },
          detail: [
            n.online ? '🟢 Online' : '⚪ Offline',
            gpuLabel,
            services.length > 0 ? `AI & Phần mềm (${services.length}): ${services.map((s) => s.label).join(', ')}` : ''
          ].filter(Boolean).join(' • ')
        }
      });

      // Strict Logical Flow: Router (Hub) -> Brain -> Workers (no electric wire to idle workers or offline nodes!)
      if (n.online) {
        const directFlow = mFlows.find((f) => f.status === 'running' && (f.fromNodeId === hubRaw.nodeId && f.toNodeId === n.nodeId || f.fromNodeId === n.nodeId && f.toNodeId === hubRaw.nodeId));
        const edgeFrom = (brainTopoId && !isBrainNode) ? brainTopoId : hubId;
        const edgeElectric = isBrainNode
          ? (brainHasFlow || anyWorkerActive || demoActive)
          : Boolean(directFlow || isServingTraffic || (demoActive && n.online));
        edges.push({
          id: `edge-hub-${n.nodeId}`,
          from: edgeFrom,
          to: mTopoId,
          direction: directFlow && directFlow.fromNodeId === n.nodeId ? 'inbound' : 'outbound',
          electric: edgeElectric,
          tone: isBrainNode ? 'amber' : (directFlow ? mapActionTone(directFlow.actionType) : (isServingTraffic ? servingToneFor(n.nodeId) : 'emerald')),
          label: edgeElectric && servingModelLabel ? String(servingModelLabel).slice(0, 22) : ''
        });
      }

      // Collapse satellite child cards unless active or explicitly expanded by user
      if (!n.online || !isExpanded) return;

      const satItems = services.length > 8
        ? [
            ...services.slice(0, 7),
            {
              id: 'more',
              kind: 'software',
              label: `+${services.length - 7} khác`,
              icon: '',
              detail: services.slice(7).map((s) => s.label).join(', '),
              status: 'configured',
              active: false,
              configured: true,
              verified: true
            }
          ]
        : services;

      const SAT_ICON_CLS = {
        llm: 'topo-icon-llm',
        api: 'topo-icon-api',
        'api-shared': 'topo-icon-api',
        web: 'topo-icon-web',
        cli: 'topo-icon-cli',
        github: 'topo-icon-github',
        software: 'topo-icon-software'
      };
      const childSlots = tiered?.childGrid?.[mTopoId] || [];
      let usedLegacyCliEdge = false;

      satItems.forEach((svc, sIdx) => {
        const isGithub = /github/i.test(`${svc.id || ''} ${svc.label || ''}`);
        const satKind = isGithub ? 'github' : (svc.kind === 'local' ? 'llm' : ((svc.kind === 'api' || svc.kind === 'api-shared') ? 'api' : (svc.kind === 'web' ? 'web' : (svc.kind === 'cli' ? 'cli' : 'software'))));
        const satId = `sat-${n.nodeId}-${svc.id}`;
        const satTone = satKind === 'llm' ? 'cyan' : (satKind === 'api' ? 'purple' : (satKind === 'github' ? 'blue' : (satKind === 'cli' ? 'amber' : 'emerald')));
        const cPos = childSlots[sIdx] || { x: mx + (sIdx % 2) * 146, y: my + 78 + Math.floor(sIdx / 2) * 54 };

        const isSvcActive = svc.status === 'active';
        const isSvcStarting = svc.status === 'starting';
        const isSvcStopped = svc.status === 'stopped' || svc.status === 'offline';
        const isSvcCooldown = svc.status === 'cooldown';
        const isSvcNoSignal = svc.signalHealth?.status === 'no-signal';
        const servingTarget = findServingTarget(n.nodeId, svc);
        const isServing = Boolean(servingTarget);
        const satElectric = Boolean(isSvcActive || isServing || demoActive);
        const statusShort = isSvcNoSignal ? 'Mất tín hiệu' : (isServing || isSvcActive ? 'Đang chạy' : (isSvcStarting ? 'Đang nạp' : (isSvcStopped ? 'Dừng' : (isSvcCooldown ? 'Cooldown' : 'Sẵn sàng'))));

        nodes.push({
          id: satId,
          kind: satKind,
          compactChild: true,
          parentId: mTopoId,
          nodeId: n.nodeId,
          title: String(svc.label || satKind).replace(/\s*\((IDLE|RUNNING|BUSY|STOPPED|STALE)\)/i, ''),
          iconKind: satKind,
          iconCls: SAT_ICON_CLS[satKind] || 'topo-icon-software',
          subText: statusShort,
          subKind: isSvcNoSignal ? 'err' : ((isServing || isSvcActive) ? 'running' : ((isSvcCooldown || isSvcStarting) ? 'ctrl' : 'configured')),
          online: true,
          configured: true,
          electric: satElectric,
          tone: satTone,
          defaultX: cPos.x,
          defaultY: cPos.y,
          meta: {
            type: satKind,
            nodeId: n.nodeId,
            serviceId: svc.id,
            serviceStatus: svc.status,
            activeModel: svc.activeModel || '',
            quota: svc.quota || null,
            signalHealth: svc.signalHealth || { status: 'ok', error: '', hint: '' },
            setupCompliance: svc.setupCompliance || { ok: true, label: '✅ Đúng tiêu chí setup', detail: '' },
            url: svc.url || '',
            detail: `${svc.label} trên ${displayTitle}: ${statusShort}${svc.detail ? ` (${svc.detail})` : ''}`
          }
        });

        if (svc.kind === 'local') {
          edges.push({
            id: `edge-llm-${n.nodeId}-${svc.id}`,
            from: mTopoId,
            to: satId,
            electric: satElectric,
            tone: satTone,
            label: ''
          });
        } else if (svc.kind === 'cli' && !usedLegacyCliEdge) {
          usedLegacyCliEdge = true;
          edges.push({
            id: `edge-cli-${n.nodeId}`,
            from: mTopoId,
            to: satId,
            electric: satElectric,
            tone: satTone,
            label: ''
          });
        } else {
          edges.push({
            id: `edge-${satId}`,
            from: mTopoId,
            to: satId,
            electric: satElectric,
            tone: satTone,
            label: ''
          });
        }
      });
    });

    // 5. Direct Machine-to-Machine Active Control / Task Flows (avoid duplicating hub edge when identical)
    const nodeIdsSet = new Set(nodes.map((x) => x.id));
    for (const f of freshFlows.slice(0, 10)) {
      const fromTopo = f.fromNodeId === '__external_client__' ? 'world-api' : `node-${f.fromNodeId}`;
      const toTopo = f.toNodeId === '__external_api__' ? 'cloud-pool' : `node-${f.toNodeId}`;
      if (!nodeIdsSet.has(fromTopo) || !nodeIdsSet.has(toTopo) || fromTopo === toTopo) continue;
      // If it's a peer-to-peer control/task flow (or Hub->Peer remote control), emphasize with dedicated direct arc
      const isCtrlOrTask = f.actionType === 'remote-control' || f.actionType === 'send-file' || f.actionType === 'mobile-act' || f.actionType === 'ai-work';
      if (!isCtrlOrTask) continue;
      edges.push({
        id: `edge-flow-${f.id}`,
        from: fromTopo,
        to: toTopo,
        electric: f.status === 'running' || demoActive,
        tone: mapActionTone(f.actionType),
        curveOffset: 55,
        label: `${f.icon || '⚡'} ${f.actionLabel}`
      });
    }

      // 5b. Live 2-way AGY real-time electric edges (amber outbound request / emerald inbound reply)
    agyActivities.forEach((act, idx) => {
      const srcId = act.node_id ? `node-${act.node_id}` : '';
      const dstId = act.peer_node_id ? `node-${act.peer_node_id}` : hubId;
      if (!nodeIdsSet.has(srcId) || !nodeIdsSet.has(dstId) || srcId === dstId) return;
      const isReply = act.phase === 'reply' || act.phase === 'done';
      edges.push({
        id: `edge-agy-${idx}-${act.phase}`,
        from: srcId,
        to: dstId,
        direction: isReply ? 'inbound' : 'outbound',
        electric: true,
        isAgy: true,
        tone: isReply ? 'emerald' : 'amber',
        laneOffset: isReply ? 8 : -8,
        label: ''
      });
    });

    return { nodes, edges };
  }

  function getNodePos(n) {
    const saved = state.customPos[n.id];
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      return { x: saved.x, y: saved.y };
    }
    return { x: n.defaultX, y: n.defaultY };
  }

  function applyTransform() {
    const vp = document.getElementById('topo-viewport');
    const pctEl = document.getElementById('topo-zoom-pct');
    if (vp) {
      vp.style.transform = `translate(${state.transform.x.toFixed(1)}px, ${state.transform.y.toFixed(1)}px) scale(${state.transform.scale.toFixed(3)})`;
    }
    if (pctEl) {
      pctEl.textContent = `${Math.round(state.transform.scale * 100)}%`;
    }
  }

  function computeBezierPoints(fromNode, toNode, curveOffset = 0) {
    const p1 = getNodePos(fromNode);
    const p2 = getNodePos(toNode);
    const satKinds = new Set(['llm', 'cli', 'api', 'web', 'software']);
    const w1 = satKinds.has(fromNode.kind) ? 175 : 200;
    const h1 = 56;
    const w2 = satKinds.has(toNode.kind) ? 175 : 200;
    const h2 = 56;

    const c1x = p1.x + w1 / 2;
    const c1y = p1.y + h1 / 2;
    const c2x = p2.x + w2 / 2;
    const c2y = p2.y + h2 / 2;

    let x1 = c1x;
    let y1 = c1y;
    let x2 = c2x;
    let y2 = c2y;

    if (Math.abs(c2x - c1x) >= Math.abs(c2y - c1y)) {
      x1 = c2x >= c1x ? p1.x + w1 : p1.x;
      x2 = c2x >= c1x ? p2.x : p2.x + w2;
    } else {
      y1 = c2y >= c1y ? p1.y + h1 : p1.y;
      y2 = c2y >= c1y ? p2.y : p2.y + h2;
    }

    let cp1x, cp1y, cp2x, cp2y;
    if (Math.abs(c2x - c1x) >= Math.abs(c2y - c1y)) {
      const dx = (x2 - x1) * 0.48;
      cp1x = x1 + dx;
      cp1y = y1 - curveOffset;
      cp2x = x2 - dx;
      cp2y = y2 - curveOffset;
    } else {
      const dy = (y2 - y1) * 0.5;
      cp1x = x1 + curveOffset * 0.4;
      cp1y = y1 + dy;
      cp2x = x2 - curveOffset * 0.4;
      cp2y = y2 - dy;
    }

    const midX = 0.125 * x1 + 0.375 * cp1x + 0.375 * cp2x + 0.125 * x2;
    const midY = 0.125 * y1 + 0.375 * cp1y + 0.375 * cp2y + 0.125 * y2;

    return {
      x1, y1, cp1x, cp1y, cp2x, cp2y, x2, y2, midX, midY,
      d: `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`
    };
  }

  function sampleCubicBezier(pts, t) {
    const u = 1 - t;
    const tt = t * t;
    const uu = u * u;
    const uuu = uu * u;
    const ttt = tt * t;
    return {
      x: uuu * pts.x1 + 3 * uu * t * pts.cp1x + 3 * u * tt * pts.cp2x + ttt * pts.x2,
      y: uuu * pts.y1 + 3 * uu * t * pts.cp1y + 3 * u * tt * pts.cp2y + ttt * pts.y2
    };
  }

  function sampleCubicBezierTangent(pts, t) {
    const u = 1 - t;
    return {
      dx: 3 * u * u * (pts.cp1x - pts.x1) + 6 * u * t * (pts.cp2x - pts.cp1x) + 3 * t * t * (pts.x2 - pts.cp2x),
      dy: 3 * u * u * (pts.cp1y - pts.y1) + 6 * u * t * (pts.cp2y - pts.cp1y) + 3 * t * t * (pts.y2 - pts.cp2y)
    };
  }

  function buildSvgDefs(SVG_NS) {
    return document.createElementNS(SVG_NS, 'defs');
  }

  function syncThemeUi() {
    const meta = (typeof THEME_META !== 'undefined' && THEME_META && THEME_META.electric) ? THEME_META.electric : { btn: 'Theme', sparkBtn: 'Spark' };
    const stage = (typeof document !== 'undefined' && document && typeof document.getElementById === 'function') ? (document.getElementById('topo-stage') || document.getElementById('topology-stage') || document.getElementById('stage')) : null;
    if (stage) {
      stage.dataset.topoTheme = 'electric';
      stage.classList.toggle('is-tab-hidden', document.visibilityState !== 'visible');
    }
    const themeBtn = (typeof document !== 'undefined' && document && typeof document.getElementById === 'function') ? (document.getElementById('btn-topo-theme') || document.getElementById('topo-theme-btn') || document.getElementById('topology-theme-toggle') || document.getElementById('topo-theme')) : null;
    if (themeBtn) {
      themeBtn.textContent = meta.btn;
      themeBtn.setAttribute('data-theme-mode', 'electric');
    }
    const sparkBtn = (typeof document !== 'undefined' && document && typeof document.getElementById === 'function') ? (document.getElementById('btn-topo-spark') || document.getElementById('topo-spark-btn') || document.getElementById('topology-spark-toggle')) : null;
    if (sparkBtn) sparkBtn.textContent = meta.sparkBtn;
  }

  function setStageHeight(px, persist = false) {
    const stage = (typeof document !== 'undefined' && document && typeof document.getElementById === 'function') ? document.getElementById('topo-stage') : null;
    if (!stage) return;
    const clamped = Math.round(Math.max(MIN_STAGE_H, Math.min(MAX_STAGE_H, Number(px) || DEFAULT_STAGE_H)));
    stage.style.height = `${clamped}px`;
    if (persist) {
      try {
        localStorage.setItem(STORAGE_HEIGHT_KEY, String(clamped));
      } catch {}
    }
    requestAnimationFrame(fitView);
  }

  function applySavedStageHeight() {
    try {
      if (typeof localStorage === 'undefined' || !localStorage || typeof localStorage.getItem !== 'function') return;
      const saved = Number(localStorage.getItem(STORAGE_HEIGHT_KEY) || 0);
      if (Number.isFinite(saved) && saved >= MIN_STAGE_H && saved <= MAX_STAGE_H) {
        setStageHeight(saved, false);
      }
    } catch {}
  }

  function bindResizeHandle() {
    const handle = (typeof document !== 'undefined' && document && typeof document.getElementById === 'function') ? document.getElementById('topo-resize-handle') : null;
    const stage = (typeof document !== 'undefined' && document && typeof document.getElementById === 'function') ? document.getElementById('topo-stage') : null;
    if (!handle || !stage) return;
    let resizing = null;

    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const startH = stage.getBoundingClientRect().height || DEFAULT_STAGE_H;
      resizing = { startY: e.clientY, startH, curH: startH };
      handle.classList.add('is-resizing');
      try { handle.setPointerCapture(e.pointerId); } catch {}
    });

    handle.addEventListener('pointermove', (e) => {
      if (!resizing) return;
      const nextH = Math.round(Math.max(MIN_STAGE_H, Math.min(MAX_STAGE_H, resizing.startH + (e.clientY - resizing.startY))));
      resizing.curH = nextH;
      stage.style.height = `${nextH}px`;
    });

    const endResize = () => {
      if (!resizing) return;
      const finalH = resizing.curH;
      resizing = null;
      handle.classList.remove('is-resizing');
      setStageHeight(finalH, true);
    };

    handle.addEventListener('pointerup', endResize);
    handle.addEventListener('pointercancel', endResize);
    handle.addEventListener('dblclick', () => {
      try { localStorage.removeItem(STORAGE_HEIGHT_KEY); } catch {}
      setStageHeight(DEFAULT_STAGE_H, false);
    });
  }

  function getNodeRect(n) {
    const p = getNodePos(n);
    const el = state.nodeEls.get(n.id);
    const w = (el && el.offsetWidth) || (n.compactChild ? 138 : 216);
    const h = (el && el.offsetHeight) || (n.compactChild ? 56 : 96);
    return { x: p.x, y: p.y, w, h };
  }

  function ensureLabelsLayer() {
    let layer = document.getElementById('topo-labels-layer');
    if (layer) return layer;
    const vp = document.getElementById('topo-viewport');
    if (!vp) return null;
    layer = document.createElement('div');
    layer.id = 'topo-labels-layer';
    layer.className = 'topo-labels-layer';
    vp.appendChild(layer);
    return layer;
  }

  function computeRawEdgePath(fromNode, toNode, edge, extraOpts = {}) {
    const fromRect = getNodeRect(fromNode);
    const toRect = getNodeRect(toNode);
    if (window.TunLinkTopoLayout && typeof window.TunLinkTopoLayout.computeOrthogonalBusPath === 'function') {
      const busY = (fromNode.kind === 'hub' || fromNode.isBrain) && !toNode.compactChild && state.busLanes?.topToMidY
        ? state.busLanes.topToMidY
        : undefined;
      return window.TunLinkTopoLayout.computeOrthogonalBusPath(fromRect, toRect, {
        busY,
        laneOffset: (edge?.laneOffset || 0) + (extraOpts?.laneOffset || 0),
        obstacles: extraOpts?.obstacles,
        trunkTopY: extraOpts?.trunkTopY,
        trunkBottomY: extraOpts?.trunkBottomY,
        radius: 8
      });
    }
    return computeBezierPoints(fromNode, toNode, edge?.curveOffset || 0);
  }

  function positionEdgeLabels(nodeMap) {
    const router = window.TunLinkTopoRouter;
    if (!router || typeof router.placeEdgeLabelAvoidingObstacles !== 'function') return;
    const allNodeRects = [];
    nodeMap.forEach((n) => allNodeRects.push(getNodeRect(n)));
    const allWireSegments = [];
    state.edgeEls.forEach((rec) => {
      const segs = rec.pts?.segments;
      if (Array.isArray(segs)) {
        for (let i = 0; i < segs.length; i++) allWireSegments.push(segs[i]);
      }
    });
    const placedLabels = [];
    state.edgeEls.forEach((rec) => {
      if (!rec.labelEl) return;
      const segs = rec.pts?.segments || [];
      if (segs.length === 0) {
        rec.labelEl.style.left = `${(rec.pts?.midX || 0).toFixed(1)}px`;
        rec.labelEl.style.top = `${(rec.pts?.midY || 0).toFixed(1)}px`;
        return;
      }
      const labelW = Math.min(210, rec.labelEl.offsetWidth || 148);
      const labelH = rec.labelEl.offsetHeight || 24;
      const placed = router.placeEdgeLabelAvoidingObstacles({
        segments: segs,
        labelW,
        labelH,
        obstacles: allNodeRects,
        wireSegments: allWireSegments,
        placedLabels
      });
      rec.labelEl.style.left = `${placed.x.toFixed(1)}px`;
      rec.labelEl.style.top = `${placed.y.toFixed(1)}px`;
      placedLabels.push(placed.rect);
    });
  }

  function buildBundledEdgePaths(nodeMap) {
    const out = new Map();
    const layout = window.TunLinkTopoLayout;
    if (!layout) return out;
    const hubNode = nodeMap.get('hub-core');
    if (hubNode && typeof layout.computeIngressBundle === 'function') {
      const ingressEdges = state.edges.filter((ed) => ed.to === 'hub-core' && (ed.from === 'world-api' || ed.from === 'alliance-api' || ed.from === 'group-api'));
      const sources = ingressEdges.map((ed) => {
        const sn = nodeMap.get(ed.from);
        return sn ? { id: ed.id, rect: getNodeRect(sn) } : null;
      }).filter(Boolean);
      if (sources.length > 0) {
        const ing = layout.computeIngressBundle({ sources, hubRect: getNodeRect(hubNode), laneStep: 12, radius: 8 });
        ing.forEach((val, key) => out.set(key, val));
      }
    }
    if (typeof layout.computeChildSpineBundle === 'function') {
      const childEdgesByParent = new Map();
      for (const ed of state.edges) {
        const fn = nodeMap.get(ed.from);
        const tn = nodeMap.get(ed.to);
        if (!fn || !tn || fn.kind !== 'machine' || !tn.compactChild) continue;
        if (!childEdgesByParent.has(ed.from)) childEdgesByParent.set(ed.from, []);
        childEdgesByParent.get(ed.from).push({ id: ed.id, rect: getNodeRect(tn) });
      }
      childEdgesByParent.forEach((children, parentId) => {
        const pn = nodeMap.get(parentId);
        if (!pn) return;
        const spine = layout.computeChildSpineBundle({ parentRect: getNodeRect(pn), children, spineStep: 6, radius: 8 });
        spine.forEach((val, key) => out.set(key, val));
      });
    }
    if (typeof layout.computeOrthogonalBusPath === 'function') {
      const cloudEdge = state.edges.find((ed) => ed.id === 'edge-hub-cloud');
      if (cloudEdge) {
        const fn = nodeMap.get(cloudEdge.from);
        const tn = nodeMap.get(cloudEdge.to);
        const brainHasKids = Boolean(fn && fn.isBrain && fn.nodeId && state.nodes.some((kn) => kn.compactChild && kn.nodeId === fn.nodeId));
        if (fn && tn && brainHasKids) {
          const fRect = getNodeRect(fn);
          out.set(cloudEdge.id, layout.computeOrthogonalBusPath(fRect, getNodeRect(tn), { portY: fRect.y + 24, radius: 8 }));
        }
      }
    }
    if (typeof layout.computePcbTrunkBundle === 'function') {
      const trunkEdges = state.edges.filter((ed) => {
        const fn = nodeMap.get(ed.from);
        const tn = nodeMap.get(ed.to);
        if (!fn || !tn) return false;
        const isTrunkSource = fn.isBrain || fn.kind === 'hub';
        const isWorkerTarget = tn.kind === 'machine' && tn.online && !tn.isBrain && !tn.compactChild && tn.id !== 'hub-core';
        return isTrunkSource && isWorkerTarget && ed.id.startsWith('edge-hub-');
      });
      if (trunkEdges.length > 0) {
        const grouped = new Map();
        for (const ed of trunkEdges) {
          if (!grouped.has(ed.from)) grouped.set(ed.from, []);
          grouped.get(ed.from).push(ed);
        }
        grouped.forEach((eds, fromId) => {
          const fn = nodeMap.get(fromId);
          if (!fn) return;
          const srcRect = getNodeRect(fn);
          let childBounds = null;
          if (fn.nodeId) {
            const kids = state.nodes.filter((kn) => kn.compactChild && kn.nodeId === fn.nodeId);
            if (kids.length > 0) {
              let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
              for (const k of kids) {
                const r = getNodeRect(k);
                minX = Math.min(minX, r.x);
                minY = Math.min(minY, r.y);
                maxX = Math.max(maxX, r.x + r.w);
                maxY = Math.max(maxY, r.y + r.h);
              }
              childBounds = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
            }
          }
          if (!childBounds && state.layoutMeta?.brainChildBounds && fn.isBrain) {
            childBounds = state.layoutMeta.brainChildBounds;
          }
          const targets = eds.map((ed) => {
            const tn = nodeMap.get(ed.to);
            return tn ? { id: ed.id, rect: getNodeRect(tn) } : null;
          }).filter(Boolean);
          const busTopY = state.layoutMeta?.busLanes?.busTopY || (srcRect.y + srcRect.h + 14);
          const trunk = layout.computePcbTrunkBundle({ sourceRect: srcRect, sourceChildBounds: childBounds, targets, busTopY, laneStep: 12, radius: 8 });
          trunk.forEach((val, key) => out.set(key, val));
        });
      }
    }
    const portsHelper = window.TunLinkTopoPorts;
    if (portsHelper && typeof portsHelper.computeNonCrossingPortMap === 'function') {
      const rectMap = new Map();
      nodeMap.forEach((n, id) => rectMap.set(id, getNodeRect(n)));
      const pMap = portsHelper.computeNonCrossingPortMap(state.edges, rectMap, { minSpacing: 14, maxSpacing: 16 });
      for (const ed of state.edges) {
        if (out.has(ed.id)) continue;
        const fp = pMap.getPort(ed.id, 'from');
        const tp = pMap.getPort(ed.id, 'to');
        if (fp && tp && typeof portsHelper.buildNearestEdgeOrthogonalPath === 'function') {
          out.set(ed.id, portsHelper.buildNearestEdgeOrthogonalPath(fp, tp, { laneOffset: ed.laneOffset || 0, radius: 8 }));
        }
      }
    }
    const router = window.TunLinkTopoRouter;
    if (router && typeof router.routeOrthogonalAvoidingObstacles === 'function') {
      const allRects = [];
      nodeMap.forEach((n, id) => allRects.push({ id, rect: getNodeRect(n) }));
      let trunkTopY = Infinity;
      let trunkBottomY = -Infinity;
      out.forEach((val) => {
        if (val && Number.isFinite(val.busY)) {
          trunkTopY = Math.min(trunkTopY, val.busY);
          trunkBottomY = Math.max(trunkBottomY, val.busY);
        }
      });
      const hasTrunk = Number.isFinite(trunkTopY) && Number.isFinite(trunkBottomY);
      let rerouteLane = 0;
      let peerOverheadLane = 0;
      for (const ed of state.edges) {
        const fn = nodeMap.get(ed.from);
        const tn = nodeMap.get(ed.to);
        if (!fn || !tn) continue;
        const obstacles = [];
        for (let i = 0; i < allRects.length; i++) {
          if (allRects[i].id !== ed.from && allRects[i].id !== ed.to) obstacles.push(allRects[i].rect);
        }
        let preferred = out.get(ed.id);
        if (!preferred) {
          preferred = computeRawEdgePath(fn, tn, ed, {
            obstacles,
            trunkTopY: hasTrunk ? trunkTopY : undefined,
            trunkBottomY: hasTrunk ? trunkBottomY : undefined,
            laneOffset: peerOverheadLane * 11
          });
          if (preferred && preferred.overhead) peerOverheadLane += 1;
        }
        const routed = router.routeOrthogonalAvoidingObstacles({
          fromRect: getNodeRect(fn),
          toRect: getNodeRect(tn),
          obstacles,
          preferredPath: preferred,
          pad: 10,
          laneIndex: rerouteLane,
          laneStep: 11,
          radius: 8
        });
        if (routed && routed.rerouted) rerouteLane += 1;
        out.set(ed.id, routed);
      }
    }
    return out;
  }

  function resolveTopoElement(id) {
    return document.getElementById(id);
  }

  function computeEdgePathData(fromNode, toNode, edge, bundledPaths) {
    if (bundledPaths && edge && bundledPaths.has(edge.id)) {
      return bundledPaths.get(edge.id);
    }
    return computeRawEdgePath(fromNode, toNode, edge);
  }

  function syncSharedShieldGates(svgShield, shield) {
    const shieldData = state.liveMatrix?.swarm_shield || state.meshData?.liveMatrix?.swarm_shield || null;
    const nodeRects = state.nodes.map((n) => {
      const r = getNodeRect(n);
      return { id: n.id, kind: n.kind, isBrain: Boolean(n.isBrain), online: n.online !== false, compactChild: Boolean(n.compactChild), x: r.x, y: r.y, w: r.w, h: r.h };
    });
    const gatesInfo = typeof shield.computeSharedShieldGates === 'function'
      ? shield.computeSharedShieldGates(nodeRects)
      : { gates: [], inboundGate: null, outboundGate: null, hasFullMapFrame: false };
    state.shieldGates = gatesInfo;
    if (typeof shield.renderSharedShieldGatesSvg === 'function') {
      shield.renderSharedShieldGatesSvg(svgShield, gatesInfo, shieldData);
    }
    state.edgeEls.forEach((rec) => {
      if (!rec.edge || !rec.pts) return;
      const isCross = typeof shield.isBoundaryCrossingEdge === 'function' && shield.isBoundaryCrossingEdge(rec.edge);
      if (!isCross || typeof shield.splitWireAtShieldGate !== 'function') return;
      const isOutbound = rec.edge.from === 'cloud-pool' || rec.edge.to === 'cloud-pool';
      const gate = isOutbound ? gatesInfo.outboundGate : gatesInfo.inboundGate;
      if (!gate) return;
      const ptsArr = Array.isArray(rec.pts.points) ? rec.pts.points : [];
      const split = shield.splitWireAtShieldGate(ptsArr, gate, { radius: 6 });
      const colors = shield.resolveEdgeShieldColors(rec.edge, shieldData);
      if (rec.outerPath) {
        rec.outerPath.setAttribute('d', split.outerPathD || '');
        rec.outerPath.setAttribute('stroke', colors.outerColor);
      }
      if (rec.innerPath) {
        rec.innerPath.setAttribute('d', split.innerPathD || '');
        rec.innerPath.setAttribute('stroke', colors.gateAccent);
      }
    });
  }

  function ensureShieldSvgLayer() {
    let svg = document.getElementById('topo-svg-shield');
    if (svg) return svg;
    const vp = document.getElementById('topo-viewport');
    if (!vp) return document.getElementById('topo-svg');
    const SVG_NS = 'http://www.w3.org/2000/svg';
    svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('id', 'topo-svg-shield');
    svg.setAttribute('class', 'topo-svg topo-svg-shield');
    svg.setAttribute('width', '2240');
    svg.setAttribute('height', '1040');
    svg.style.overflow = 'visible';
    vp.appendChild(svg);
    return svg;
  }

  function syncShieldPerimeter() {
    const svgOverlay = ensureShieldSvgLayer();
    const shield = window.TunLinkTopoShield;
    if (!svgOverlay || !shield) return;
    if (typeof shield.computeSharedShieldGates === 'function') {
      syncSharedShieldGates(svgOverlay, shield);
    }
  }

  function syncEdgePositions() {
    const nodeMap = new Map(state.nodes.map((n) => [n.id, n]));
    const bundledPaths = buildBundledEdgePaths(nodeMap);
    for (const edge of state.edges) {
      const fromN = nodeMap.get(edge.from);
      const toN = nodeMap.get(edge.to);
      const rec = state.edgeEls.get(edge.id);
      if (!fromN || !toN || !rec) continue;
      const pts = computeEdgePathData(fromN, toN, edge, bundledPaths);
      rec.pts = pts;
      if (rec.hitPath) rec.hitPath.setAttribute('d', pts.d);
      if (rec.idlePath) rec.idlePath.setAttribute('d', pts.d);
      if (rec.haloPath) rec.haloPath.setAttribute('d', pts.d);
      if (rec.glowPath) rec.glowPath.setAttribute('d', pts.d);
      if (rec.corePath) rec.corePath.setAttribute('d', pts.d);
      if (rec.pulsePath) rec.pulsePath.setAttribute('d', pts.d);
      if (rec.labelEl) {
        rec.labelEl.style.left = `${pts.midX.toFixed(1)}px`;
        rec.labelEl.style.top = `${pts.midY.toFixed(1)}px`;
      }
    }
    positionEdgeLabels(nodeMap);
    syncShieldPerimeter();
  }

  function renderDOM() {
    const svgIdle = document.getElementById('topo-svg');
    const svgActive = document.getElementById('topo-svg-active') || svgIdle;
    const nodesLayer = document.getElementById('topo-nodes-layer');
    const summaryPill = document.getElementById('topo-live-pill');
    if (!svgIdle || !nodesLayer) return;

    syncThemeUi();
    syncLiteModeUi();
    const helpers = window.TunLinkTopoHelpers;
    const matNow = state.liveMatrix || state.meshData?.liveMatrix || {};
    const liveFlows = helpers && typeof helpers.extractCanonicalLiveFlows === 'function'
      ? helpers.extractCanonicalLiveFlows(matNow, { nodes: state.meshData?.nodes || matNow.nodes || [] })
      : [];
    state.liveFlows = liveFlows;
    const themeMeta = THEME_META[state.theme] || THEME_META.electric;
    if (summaryPill) {
      const demo = Date.now() < state.demoSparkUntil;
      summaryPill.textContent = demo
        ? (state.liteMode ? '⚡ Chế độ Nhẹ (tĩnh)' : themeMeta.demoPill)
        : liveFlows.length > 0
        ? (state.liteMode ? `⚡ ${liveFlows.length} luồng (Nhẹ)` : themeMeta.activePill(liveFlows.length))
        : (state.liteMode ? '🟢 Sẵn sàng • Chế độ Nhẹ' : '🟢 Sẵn sàng • Kéo thả & Zoom');
      summaryPill.className = `pill ${liveFlows.length > 0 || demo ? 'pill-busy' : 'pill-ok'}`;
    }

    svgIdle.style.overflow = 'visible';
    if (svgActive && svgActive !== svgIdle) {
      svgActive.style.overflow = 'visible';
    }
    const labelsLayer = ensureLabelsLayer();
    const SVG_NS = 'http://www.w3.org/2000/svg';
    if (!svgIdle.querySelector('defs[data-topo-defs="1"]')) {
      const defs = buildSvgDefs(SVG_NS);
      defs.setAttribute('data-topo-defs', '1');
      svgIdle.insertBefore(defs, svgIdle.firstChild);
    }

    const nodeMap = new Map(state.nodes.map((n) => [n.id, n]));
    const bundledPaths = buildBundledEdgePaths(nodeMap);
    const shieldApi = window.TunLinkTopoShield;
    const shieldDataNow = state.liveMatrix?.swarm_shield || state.meshData?.liveMatrix?.swarm_shield || null;

    // Reconcile Edges in-place (zero SVG wipe / zero pulse dashoffset reset!)
    const nextEdgeIds = new Set(state.edges.map((e) => e.id));
    for (const [eid, rec] of Array.from(state.edgeEls.entries())) {
      if (!nextEdgeIds.has(eid)) {
        rec.groupEl?.remove?.();
        rec.labelEl?.remove?.();
        state.edgeEls.delete(eid);
      }
    }

    for (const edge of state.edges) {
      const fromN = nodeMap.get(edge.from);
      const toN = nodeMap.get(edge.to);
      if (!fromN || !toN) continue;
      const pts = computeEdgePathData(fromN, toN, edge, bundledPaths);
      const color = TONE_HEX[edge.tone] || TONE_HEX.blue;
      const isBoundary = Boolean(shieldApi && typeof shieldApi.isBoundaryCrossingEdge === 'function' && shieldApi.isBoundaryCrossingEdge(edge));
      const modeKey = `${edge.electric ? 'E' : 'I'}:${isBoundary ? 'B' : 'N'}:${state.liteMode ? 'L' : 'F'}`;
      const existingRec = state.edgeEls.get(edge.id);

      let rec = null;
      if (existingRec && existingRec.modeKey === modeKey && existingRec.groupEl?.isConnected) {
        rec = existingRec;
        rec.edge = edge;
        rec.pts = pts;
        rec.groupEl.setAttribute('data-direction', edge.direction === 'inbound' ? 'inbound' : 'outbound');
        const targetSvg = edge.electric ? svgActive : svgIdle;
        if (rec.groupEl.parentNode !== targetSvg) targetSvg.appendChild(rec.groupEl);
        if (rec.corePath) rec.corePath.setAttribute('stroke', color);
        if (rec.innerPath) rec.innerPath.setAttribute('stroke', (shieldApi?.resolveEdgeShieldColors?.(edge, shieldDataNow)?.gateAccent) || color);
      } else {
        if (existingRec) {
          existingRec.groupEl?.remove?.();
          existingRec.labelEl?.remove?.();
        }
        const edgeGroup = document.createElementNS(SVG_NS, 'g');
        edgeGroup.setAttribute('class', 'topo-edge-group');
        edgeGroup.setAttribute('data-edge-id', edge.id);
        edgeGroup.setAttribute('data-from', edge.from);
        edgeGroup.setAttribute('data-to', edge.to);
        edgeGroup.setAttribute('data-direction', edge.direction === 'inbound' ? 'inbound' : 'outbound');
        (edge.electric ? svgActive : svgIdle).appendChild(edgeGroup);

        const hitPath = document.createElementNS(SVG_NS, 'path');
        hitPath.setAttribute('class', 'topo-edge-hit');
        hitPath.setAttribute('d', pts.d);
        hitPath.setAttribute('data-edge-id', edge.id);
        edgeGroup.appendChild(hitPath);

        rec = {
          edge,
          modeKey,
          groupEl: edgeGroup,
          pts,
          hitPath,
          idlePath: null,
          haloPath: null,
          glowPath: null,
          corePath: null,
          pulsePath: null,
          outerPath: null,
          innerPath: null,
          labelEl: null
        };

        if (isBoundary) {
          const outerPath = document.createElementNS(SVG_NS, 'path');
          outerPath.setAttribute('class', 'topo-edge-outer');
          outerPath.setAttribute('stroke', shieldApi.SHIELD_WIRE_COLORS?.untrusted || '#7c6f9f');
          edgeGroup.appendChild(outerPath);
          rec.outerPath = outerPath;

          const innerPath = document.createElementNS(SVG_NS, 'path');
          innerPath.setAttribute('class', 'topo-edge-inner');
          innerPath.setAttribute('stroke', (shieldApi.resolveEdgeShieldColors?.(edge, shieldDataNow)?.gateAccent) || color);
          edgeGroup.appendChild(innerPath);
          rec.innerPath = innerPath;
        }

        if (!edge.electric) {
          if (!isBoundary) {
            const idlePath = document.createElementNS(SVG_NS, 'path');
            idlePath.setAttribute('class', 'topo-edge-idle');
            idlePath.setAttribute('d', pts.d);
            edgeGroup.appendChild(idlePath);
            rec.idlePath = idlePath;
          }
        } else {
          if (!state.liteMode) {
            const haloPath = document.createElementNS(SVG_NS, 'path');
            haloPath.setAttribute('class', 'topo-edge-halo');
            haloPath.setAttribute('d', pts.d);
            edgeGroup.appendChild(haloPath);
            rec.haloPath = haloPath;
          }

          const corePath = document.createElementNS(SVG_NS, 'path');
          corePath.setAttribute('class', 'topo-edge-core');
          corePath.setAttribute('stroke', color);
          corePath.setAttribute('d', pts.d);
          edgeGroup.appendChild(corePath);
          rec.corePath = corePath;

          if (!state.liteMode) {
            const pulsePath = document.createElementNS(SVG_NS, 'path');
            pulsePath.setAttribute('class', 'topo-edge-pulse');
            pulsePath.setAttribute('d', pts.d);
            edgeGroup.appendChild(pulsePath);
            rec.pulsePath = pulsePath;
          }
        }
      }

      if (edge.label) {
        let lbl = rec.labelEl;
        if (!lbl || !lbl.isConnected) {
          lbl = document.createElement('div');
          lbl.className = 'topo-edge-label';
          if (edge.to) {
            lbl.dataset.topoEdgeTarget = edge.to;
            lbl.style.pointerEvents = 'auto';
            lbl.style.cursor = 'pointer';
            lbl.title = 'Bấm để xem tác vụ đang chạy trên luồng này';
          }
          (labelsLayer || nodesLayer).appendChild(lbl);
          rec.labelEl = lbl;
        }
        if (lbl.textContent !== edge.label) lbl.textContent = edge.label;
        lbl.style.left = `${pts.midX.toFixed(1)}px`;
        lbl.style.top = `${pts.midY.toFixed(1)}px`;
      } else if (rec.labelEl) {
        rec.labelEl.remove();
        rec.labelEl = null;
      }

      state.edgeEls.set(edge.id, rec);
    }

    // Reconcile Offline Tier Divider in-place
    let divEl = document.getElementById('topo-offline-divider');
    if (state.offlineDivider && state.offlineDivider.count > 0) {
      if (!divEl) {
        divEl = document.createElement('div');
        divEl.id = 'topo-offline-divider';
        divEl.className = 'topo-offline-divider';
        nodesLayer.appendChild(divEl);
      }
      divEl.style.left = `${state.offlineDivider.x}px`;
      divEl.style.top = `${state.offlineDivider.y}px`;
      divEl.style.width = `${state.offlineDivider.width}px`;
      const divTxt = `Offline (${state.offlineDivider.count})`;
      if (divEl.textContent !== divTxt) divEl.textContent = divTxt;
    } else if (divEl) {
      divEl.remove();
    }

    // Reconcile Node Cards in-place (zero cards disappearing/reappearing!)
    const nextNodeIds = new Set(state.nodes.map((n) => n.id));
    for (const [nid, oldEl] of Array.from(state.nodeEls.entries())) {
      if (!nextNodeIds.has(nid)) {
        oldEl?.remove?.();
        state.nodeEls.delete(nid);
      }
    }

    for (const n of state.nodes) {
      const pos = getNodePos(n);
      let el = state.nodeEls.get(n.id);
      const isNewEl = !el || !el.isConnected || el.parentNode !== nodesLayer;
      if (isNewEl) {
        el = document.createElement('div');
        el.dataset.topoNodeId = n.id;
      }
      const sigStatus = n.meta?.signalHealth?.status || 'ok';
      const nextCls = [
        'topo-node',
        `topo-node-${n.kind}`,
        n.compactChild ? 'is-compact-child' : '',
        n.electric ? `is-electric tone-${n.tone || 'blue'}` : '',
        n.configured && !n.electric ? 'is-configured' : '',
        sigStatus === 'no-signal' ? 'is-no-signal' : (sigStatus === 'degraded' ? 'is-degraded' : ''),
        !n.online ? 'is-offline' : '',
        state.selectedNodeId === n.id ? 'is-selected' : ''
      ].filter(Boolean).join(' ');
      if (el.className !== nextCls) el.className = nextCls;
      const nextLeft = `${pos.x}px`;
      const nextTop = `${pos.y}px`;
      if (el.style.left !== nextLeft) el.style.left = nextLeft;
      if (el.style.top !== nextTop) el.style.top = nextTop;

      const dotCls = sigStatus === 'no-signal' ? 'err' : (n.electric ? 'hot' : (n.online ? 'on' : ''));
      const subCls = n.subKind === 'err' ? 'is-err' : (n.subKind === 'running' ? 'is-running' : (n.subKind === 'ctrl' ? 'is-ctrl' : (n.subKind === 'configured' ? 'is-configured' : '')));
      const rawMatNode = n.nodeId ? (state.liveMatrix?.nodes || []).find((m) => m.nodeId === n.nodeId) : null;
      const rawMeshNode = n.nodeId ? (state.meshData?.nodes || []).find((m) => m.nodeId === n.nodeId) : null;
      const agySt = rawMatNode?.agy_status || rawMatNode?.fact_sheet?.agy_status || rawMeshNode?.fact_sheet?.agy_status || rawMeshNode?.agy_status || null;
      const agyAct = n.nodeId ? (state.liveMatrix?.agy_activities || []).find((a) => a.node_id === n.nodeId || a.peer_node_id === n.nodeId) : null;
      const showAgy = Boolean(n.kind === 'machine' && (agySt?.installed || agySt?.running || agySt?.active_recent || agyAct));
      const agyTipText = agySt ? `AGY: ${agySt.running ? 'Đang chạy' : (agySt.installed ? 'Đã cài' : 'Tắt')}${agySt.account ? ` • ${agySt.account}` : ''}${agySt.quota?.label ? ` • Quota: ${agySt.quota.label}` : ''}` : 'Antigravity';
      const nodeLiveTps = Number(rawMatNode?.tok_per_sec ?? rawMeshNode?.tok_per_sec);
      const nodeAvgTps = Number(rawMatNode?.avg_tok_per_sec ?? rawMeshNode?.avg_tok_per_sec);
      const tpsPillHtml = n.kind === 'machine'
        ? (n.electric && Number.isFinite(nodeLiveTps) && nodeLiveTps > 0
            ? `<span class="topo-tps-pill is-live" title="Tốc độ thực tế gần nhất">~${Math.round(nodeLiveTps)} tok/s</span>`
            : (n.online && Number.isFinite(nodeAvgTps) && nodeAvgTps > 0
                ? `<span class="topo-tps-pill is-avg" title="Tốc độ trung bình gần nhất">avg ${Math.round(nodeAvgTps)} tok/s</span>`
                : ''))
        : '';
      const liveFlowForNode = n.kind === 'machine' && n.nodeId
        ? (state.liveFlows || []).find((f) => f && (f.toNodeId === n.nodeId || f.fromNodeId === n.nodeId)) || null
        : null;
      const liveBadgeMeta = liveFlowForNode && helpers && typeof helpers.formatSourceTypeBadge === 'function'
        ? helpers.formatSourceTypeBadge(liveFlowForNode.sourceType)
        : (liveFlowForNode ? { icon: '💬', label: 'Chat AI', cls: 'is-chat' } : null);
      const liveBadgeHtml = liveBadgeMeta
        ? `<div class="topo-node-live-badge ${liveBadgeMeta.cls}" title="${esc(liveFlowForNode.taskLabel || liveBadgeMeta.label)}">⚡ ${esc(liveBadgeMeta.label)}</div>`
        : '';
      const cardHtml = `
        ${liveBadgeHtml}
        <div class="topo-node-row">
          <span class="topo-icon-badge ${esc(n.iconCls)}">${getSvgIcon(n.iconKind)}</span>
          <span class="topo-node-title" title="${esc(n.title)}">${esc(n.title)}</span>
          ${n.isBrain ? '<span class="topo-brain-badge">BRAIN</span>' : ''}
          ${tpsPillHtml}
          ${showAgy ? `<span class="topo-agy-badge${agySt?.running || agySt?.active_recent || agyAct ? ' is-active' : ''}" title="${esc(agyTipText)}">AGY</span>` : ''}
          ${n.kind === 'machine' && n.nodeId ? `<button type="button" class="topo-alias-btn" data-topo-rename-node="${esc(n.nodeId)}" title="Đổi tên hiển thị">✏️</button>` : ''}
          ${n.countBadge > 0 ? `<span class="topo-count-pill">${n.countBadge}</span>` : `<span class="topo-status-dot ${dotCls}"></span>`}
        </div>
        ${n.subText ? `<div class="topo-sub-pill ${subCls}" title="${esc(n.subText)}">${esc(n.subText)}</div>` : ''}
        ${n.kind === 'machine' && n.childCount > 0 ? `<button type="button" class="topo-expand-btn" data-topo-toggle-children="${esc(n.nodeId)}" title="Bung/thu gọn danh sách engine & tool">${esc(n.childrenExpanded ? '▾ Thu gọn' : (n.summaryChip || `${n.childCount} dịch vụ`))}</button>` : ''}`;
      if (el.dataset.topoCardHtml !== cardHtml) {
        el.innerHTML = cardHtml;
        el.dataset.topoCardHtml = cardHtml;
      }

      if (isNewEl) nodesLayer.appendChild(el);
      state.nodeEls.set(n.id, el);
    }

    // Recompute edge paths after DOM cards mount so real offsetWidth/offsetHeight are used
    syncEdgePositions();

    renderSignalBanner();
    renderLiveActivityStrip();
    renderInspector();
    applyTopologyFocusHighlight();
    ensureAnimationLoop();
  }

  function stopStripTick() {
    if (state.stripTickTimer) {
      clearInterval(state.stripTickTimer);
      state.stripTickTimer = null;
    }
  }

  function renderLiveActivityStrip() {
    const strip = document.getElementById('topo-live-strip');
    if (!strip) return;
    const helpers = window.TunLinkTopoHelpers;
    const flows = Array.isArray(state.liveFlows) ? state.liveFlows : [];
    if (flows.length === 0) {
      stopStripTick();
      const idleFp = 'idle';
      if (state.lastLiveStripFp === idleFp) return;
      state.lastLiveStripFp = idleFp;
      strip.classList.add('is-idle');
      strip.innerHTML = '<span class="topo-strip-idle">💤 Cụm đang rảnh — chưa có Chat AI hay Daily Task nào đang chạy</span>';
      return;
    }

    const nowMs = Date.now();
    const fp = flows.map((f) => {
      const sec = Math.floor((f.startedAtMs > 0 ? Math.max(0, nowMs - f.startedAtMs) : (f.durationMs || 0)) / 1000);
      return `${f.id}:${f.sourceType}:${f.taskLabel}:${f.toNodeId}:${f.model}:${sec}`;
    }).join('|');
    if (fp !== state.lastLiveStripFp) {
      state.lastLiveStripFp = fp;
      strip.classList.remove('is-idle');
      strip.innerHTML = flows.slice(0, 6).map((f) => {
        const badge = helpers && typeof helpers.formatSourceTypeBadge === 'function'
          ? helpers.formatSourceTypeBadge(f.sourceType)
          : { icon: '💬', label: 'Chat AI', cls: 'is-chat' };
        const taskShort = f.taskLabel ? String(f.taskLabel).replace(/\s+/g, ' ').trim().slice(0, 72) : '';
        const mdlRaw = String(f.model || f.engine || '').trim();
        const mdlShort = mdlRaw ? mdlRaw.split('/').pop().slice(0, 28) : '';
        const durMs = f.startedAtMs > 0 ? Math.max(0, nowMs - f.startedAtMs) : (f.durationMs || 0);
        const elapsed = helpers && typeof helpers.formatElapsedSec === 'function'
          ? helpers.formatElapsedSec(durMs)
          : `${Math.floor(durMs / 1000)}s`;
        const hasLoopPrefix = /^(?:🔁|🧬|🧠|🔍|🚀|🔄|⚠️)/.test(taskShort);
        const chipLabel = hasLoopPrefix
          ? `${taskShort} → ${f.toNodeName || 'Worker'}${mdlShort ? ` (${mdlShort})` : ''} • ${elapsed}`
          : `[${badge.icon} ${badge.label}${taskShort ? `: ${taskShort}` : ''}] ${f.fromNodeName || 'Hub'} → ${f.toNodeName || 'Worker'}${mdlShort ? ` (${mdlShort})` : ''} • ${elapsed}`;
        const targetTopo = f.toNodeId ? `node-${f.toNodeId}` : '';
        const srcTopo = f.fromNodeId ? `node-${f.fromNodeId}` : '';
        return `<button type="button" class="topo-strip-chip ${badge.cls}" data-topo-strip-target="${escAttr(targetTopo)}" data-topo-strip-source="${escAttr(srcTopo)}" title="${escAttr(chipLabel)}">${esc(chipLabel)}</button>`;
      }).join('');
    }
    if (!state.stripTickTimer && isTopologyVisible()) {
      state.stripTickTimer = setInterval(() => {
        if (!isTopologyVisible() || !state.liveFlows || state.liveFlows.length === 0) {
          stopStripTick();
          return;
        }
        renderLiveActivityStrip();
      }, 1000);
    }
  }

  function applyTopologyFocusHighlight() {
    const focusId = state.hoverNodeId || state.selectedNodeId || '';
    if (!focusId) {
      state.nodeEls.forEach((el) => {
        el.classList.remove('is-focused', 'is-dimmed');
      });
      state.edgeEls.forEach((rec) => {
        rec.groupEl?.classList.remove('is-focused', 'is-dimmed');
        rec.labelEl?.classList.remove('is-focused', 'is-dimmed');
      });
      return;
    }
    const connectedNodes = new Set([focusId]);
    const connectedEdges = new Set();
    for (const edge of state.edges) {
      if (edge.from === focusId || edge.to === focusId) {
        connectedEdges.add(edge.id);
        connectedNodes.add(edge.from);
        connectedNodes.add(edge.to);
      }
    }
    state.nodeEls.forEach((el, id) => {
      const hit = connectedNodes.has(id);
      el.classList.toggle('is-focused', hit);
      el.classList.toggle('is-dimmed', !hit);
    });
    state.edgeEls.forEach((rec, id) => {
      const hit = connectedEdges.has(id);
      rec.groupEl?.classList.toggle('is-focused', hit);
      rec.groupEl?.classList.toggle('is-dimmed', !hit);
      rec.labelEl?.classList.toggle('is-focused', hit);
      rec.labelEl?.classList.toggle('is-dimmed', !hit);
    });
  }

  function clearSignalBannerTimer() {
    if (signalBannerTimer) {
      clearTimeout(signalBannerTimer);
      signalBannerTimer = null;
    }
  }

  function scheduleSignalBannerAutoHide(delayMs = SIGNAL_BANNER_AUTO_HIDE_MS) {
    clearSignalBannerTimer();
    signalBannerTimer = setTimeout(() => {
      signalBannerTimer = null;
      if (signalBannerHovering) return;
      if (signalBannerLastFp) signalBannerDismissedFp = signalBannerLastFp;
      renderSignalBanner();
    }, delayMs);
  }

  function renderSignalBanner() {
    const banner = document.getElementById('topo-signal-banner');
    const reopenBtn = document.getElementById('btn-topo-signal-reopen');
    const reopenCount = document.getElementById('topo-signal-reopen-count');
    if (!banner) return;
    const alerts = Array.isArray(state.liveMatrix?.signalAlerts) ? state.liveMatrix.signalAlerts : [];
    if (alerts.length === 0) {
      clearSignalBannerTimer();
      signalBannerDismissedFp = '';
      signalBannerLastFp = '';
      banner.classList.add('hidden');
      banner.innerHTML = '';
      reopenBtn?.classList.add('hidden');
      return;
    }

    const fp = alerts.map((a) => `${a.nodeId}|${a.serviceId}|${a.status}|${a.error}`).sort().join(';;');
    if (reopenCount) reopenCount.textContent = String(alerts.length);

    if (fp === signalBannerDismissedFp) {
      clearSignalBannerTimer();
      banner.classList.add('hidden');
      reopenBtn?.classList.remove('hidden');
      return;
    }

    const chipsHtml = alerts.slice(0, 5).map((a) => {
      const targetId = a.serviceId === 'machine' ? `node-${a.nodeId}` : `sat-${a.nodeId}-${a.serviceId}`;
      return `<button type="button" class="topo-signal-chip ${a.status === 'no-signal' ? 'is-err' : 'is-warn'}" data-topo-focus-node="${esc(targetId)}" title="${esc(`${a.error}${a.hint ? ` → ${a.hint}` : ''}`)}">${a.status === 'no-signal' ? '🔴' : '🟡'} <strong>${esc(a.nodeName)} • ${esc(a.label)}</strong>: ${esc(a.error)}</button>`;
    }).join('');
    banner.innerHTML = `<span class="topo-sig-lbl">⚠️ Cảnh báo tín hiệu kênh (${alerts.length}):</span><div class="topo-sig-list">${chipsHtml}</div><button type="button" id="btn-topo-signal-dismiss" class="topo-sig-close" title="Ẩn cảnh báo (tự ẩn sau 10s)">✕</button>`;
    banner.classList.remove('hidden');
    reopenBtn?.classList.add('hidden');

    if (fp !== signalBannerLastFp) {
      signalBannerLastFp = fp;
      if (!signalBannerHovering) {
        scheduleSignalBannerAutoHide(SIGNAL_BANNER_AUTO_HIDE_MS);
      }
    }
  }

  function buildTelemetryHoverHtml(node) {
    if (!node) return '';
    const taskInfo = collectNodeTaskInfo(node);
    const targetId = node.nodeId || (node.kind === 'cloud' ? '__external_api__' : (node.kind === 'world' ? '__external_client__' : ''));
    const activeFlow = taskInfo.runningFlows[0] || null;
    const activeJob = taskInfo.activeJobs[0] || null;
    const q = node.meta?.quota || null;
    const sig = node.meta?.signalHealth || null;
    const comp = node.meta?.setupCompliance || null;
    const modelInUse = activeFlow?.model || activeJob?.leadModel || node.meta?.activeModel || '';

    const pct = Number.isFinite(Number(q?.remainingPct)) ? Math.max(0, Math.min(100, Math.round(Number(q.remainingPct)))) : null;
    const barColor = pct === null ? '#38bdf8' : (pct <= 15 ? '#f87171' : (pct <= 45 ? '#fbbf24' : '#34d399'));
    const quotaRow = q
      ? `<div class="topo-tip-row"><span>📊 Quota còn lại:</span><strong>${esc(q.label || `${pct}%`)}</strong></div>
         ${pct !== null ? `<div class="topo-tip-bar"><div class="topo-tip-bar-fill" style="width:${pct}%;background:${barColor};"></div></div>` : ''}
         ${q.accountEmail ? `<div class="topo-tip-sub">👤 Tài khoản: ${esc(q.accountEmail)}</div>` : ''}`
      : '';
    const modelRow = modelInUse
      ? `<div class="topo-tip-row"><span>🤖 Model:</span><strong>${esc(modelInUse)}</strong></div>`
      : '';

    const taskSections = [];
    if (taskInfo.runningFlows.length > 0) {
      const flowItems = taskInfo.runningFlows.slice(0, 3).map((f) => {
        const isIncoming = f.toNodeId === targetId && f.fromNodeId !== targetId;
        const isOutgoing = f.fromNodeId === targetId && f.toNodeId !== targetId;
        const roleBadge = isIncoming ? '📥 Nhận xử lý' : (isOutgoing ? '📤 Gửi đi' : '⚡ Tự chạy');
        const elapsed = formatElapsedSec(f.liveDurationMs || (Date.now() - Date.parse(f.startedAt || '')) || 0);
        const routeTxt = f.fromNodeName && f.toNodeName && f.fromNodeId !== f.toNodeId
          ? `${f.fromNodeName} → ${f.toNodeName}`
          : (f.fromNodeName || f.toNodeName || '');
        const detailTxt = f.detail || f.actionLabel || 'Task AI';
        return `<div class="topo-tip-task-box">
          <div class="topo-tip-task-meta"><span>${roleBadge} • ${esc(f.actionLabel || f.engine || 'AI')}</span><strong>⏱ ${esc(elapsed)}</strong></div>
          <div class="topo-tip-task-detail">${esc(detailTxt)}</div>
          <div class="topo-tip-sub">${esc(routeTxt)}${f.model ? ` • ${esc(f.model)}` : ''}</div>
        </div>`;
      }).join('');
      taskSections.push(`<div class="topo-tip-row is-hot"><span>⚡ Task đang chạy (${taskInfo.runningFlows.length}):</span></div>${flowItems}`);
    }
    if (taskInfo.activeJobs.length > 0) {
      const jobItems = taskInfo.activeJobs.slice(0, 2).map((j) => {
        const sub = Array.isArray(j.subtasks) ? j.subtasks.find((s) => s && s.nodeId === targetId && s.status !== 'done') : null;
        const txt = sub?.title || j.prompt || 'Swarm Job';
        return `<div class="topo-tip-task-box">
          <div class="topo-tip-task-meta"><span>🧩 Swarm Job</span><strong>${esc(sub?.status || j.status || 'running')}</strong></div>
          <div class="topo-tip-task-detail">${esc(txt)}</div>
        </div>`;
      }).join('');
      taskSections.push(jobItems);
    }
    if (taskInfo.runningFlows.length === 0 && taskInfo.activeJobs.length === 0 && taskInfo.activeWorkTasks.length > 0) {
      taskSections.push(`<div class="topo-tip-task-box"><div class="topo-tip-task-meta"><span>⚡ Active Work</span><strong>${taskInfo.activeWorkTasks.length}</strong></div><div class="topo-tip-task-detail">${esc(taskInfo.activeWorkTasks.slice(0, 2).map((t) => t.title || t.rootTaskId || t.model || 'task').join(' • '))}</div></div>`);
    }
    if (taskInfo.loopWarning) {
      const lw = taskInfo.loopWarning;
      taskSections.push(`<div class="topo-tip-loop">
        <div><strong>🔁 Nghi bị loop: lặp ${lw.count} lần / 5 phút (~${esc(formatElapsedSec(lw.avgMs))}/lần)</strong></div>
        <div class="topo-tip-sub">${esc(lw.fromNodeName)} → ${esc(lw.toNodeName)}${lw.model ? ` • ${esc(lw.model)}` : ''}</div>
        <div class="topo-tip-task-detail">${esc(lw.detail || lw.label || '')}</div>
      </div>`);
    }
    if (taskSections.length === 0) {
      if (taskInfo.recentFlows.length > 0) {
        const recentHtml = taskInfo.recentFlows.slice(0, 2).map((f) => {
          const agoMs = Math.max(0, Date.now() - Date.parse(f.finishedAt || f.startedAt || ''));
          const icon = f.status === 'error' ? '❌' : '✅';
          return `<div class="topo-tip-recent">${icon} <strong>${esc(formatElapsedSec(f.durationMs || f.liveDurationMs || 0))}</strong> (${esc(formatElapsedSec(agoMs))} trước) — ${esc(f.detail || f.actionLabel || 'Task')}</div>`;
        }).join('');
        taskSections.push(`<div class="topo-tip-sub"><strong>🕒 Đang rảnh • Vừa chạy gần đây:</strong></div>${recentHtml}`);
      } else {
        taskSections.push('<div class="topo-tip-sub">💤 Đang rảnh (chưa có task nào gần đây)</div>');
      }
    }
    const taskBlock = taskSections.join('');
    const compRow = comp
      ? `<div class="topo-tip-row ${comp.ok ? 'is-ok' : 'is-warn'}"><span>${esc(comp.label || '')}</span>${comp.detail ? `<span>${esc(comp.detail)}</span>` : ''}</div>`
      : '';
    const sigRow = (sig && sig.status === 'offline')
      ? '<div class="topo-tip-sub">⚪ Máy đang tắt (Offline)</div>'
      : (sig && sig.status !== 'ok')
        ? `<div class="topo-tip-alert"><strong>${sig.status === 'no-signal' ? '🔴 Mất tín hiệu' : '🟡 Chú ý'}:</strong> ${esc(sig.error || '')}${sig.hint ? `<br/>💡 <em>${esc(sig.hint)}</em>` : ''}</div>`
        : '<div class="topo-tip-sub">🟢 Tín hiệu kênh ổn định</div>';

    return `
      <div class="topo-tip-title">${esc(node.title)}</div>
      ${taskBlock}
      ${modelRow}
      ${quotaRow}
      ${compRow}
      ${sigRow}`;
  }

  function positionHoverTip(tip, stage, clientX, clientY) {
    const rect = stage.getBoundingClientRect();
    const w = tip.offsetWidth || 340;
    const h = tip.offsetHeight || 220;
    const relX = Math.max(12, Math.min(rect.width - w - 12, clientX - rect.left + 16));
    const relY = Math.max(12, Math.min(rect.height - h - 12, clientY - rect.top + 14));
    tip.style.left = `${relX}px`;
    tip.style.top = `${relY}px`;
  }

  function stopHoverTick() {
    if (hoverTickTimer) {
      clearInterval(hoverTickTimer);
      hoverTickTimer = null;
    }
  }

  function showEdgeHoverTip(edgeId, clientX, clientY) {
    const tip = document.getElementById('topo-hover-tip');
    const stage = document.getElementById('topo-stage');
    const helpers = window.TunLinkTopoHelpers;
    if (!tip || !stage || !helpers) return;
    const edge = state.edges.find((ed) => ed.id === edgeId);
    if (!edge) return hideHoverTip();
    const nodeMap = new Map(state.nodes.map((n) => [n.id, n]));
    const render = () => {
      const info = helpers.buildEdgeTooltipData(edge, nodeMap, Date.now());
      const shield = window.TunLinkTopoShield;
      const shieldData = state.liveMatrix?.swarm_shield || state.meshData?.liveMatrix?.swarm_shield || null;
      const boundaryExtra = shield && typeof shield.isBoundaryCrossingEdge === 'function' && shield.isBoundaryCrossingEdge(edge)
        ? `<div class="topo-shield-tip-divider"></div>${shield.buildShieldTooltipHtml(shieldData, { compact: true, routeTitle: info.route })}`
        : '';
      tip.innerHTML = `
        <div class="topo-tip-head"><strong>${esc(info.route)}</strong><span class="topo-tip-pill">${esc(info.statusLabel)}</span></div>
        <div class="topo-tip-row"><span>Tác vụ:</span><strong>${esc(info.task)}</strong></div>
        <div class="topo-tip-row"><span>Engine / Model:</span><strong>${esc(info.engineModel)}</strong></div>
        ${info.tokPerSecText ? `<div class="topo-tip-row"><span>Tốc độ:</span><strong>${esc(info.tokPerSecText)}</strong></div>` : ''}
        <div class="topo-tip-row"><span>Thời gian:</span><strong>${esc(info.elapsedText)}</strong></div>
        <div class="topo-tip-row"><span>Đích cuối:</span><strong>${esc(info.destination)}</strong></div>${boundaryExtra}`;
      tip.classList.remove('hidden');
      positionHoverTip(tip, stage, clientX, clientY);
    };
    state.hoverTip = { edgeId, clientX, clientY };
    render();
    stopHoverTick();
    if (edge.electric && document.visibilityState === 'visible') {
      hoverTickTimer = setInterval(() => {
        if (document.visibilityState !== 'visible' || !state.hoverTip || state.hoverTip.edgeId !== edgeId) {
          stopHoverTick();
          return;
        }
        render();
      }, 1000);
    }
  }

  function showHoverTip(nodeId, clientX, clientY) {
    stopHoverTick();
    const tip = document.getElementById('topo-hover-tip');
    const stage = document.getElementById('topo-stage');
    if (!tip || !stage) return;
    const node = state.nodes.find((n) => n.id === nodeId);
    if (!node) {
      state.hoverTip = null;
      tip.classList.add('hidden');
      return;
    }
    const helpers = window.TunLinkTopoHelpers;
    if (helpers && node.kind === 'machine') {
      const rawNode = (state.meshData?.nodes || []).find((x) => x.nodeId === node.nodeId) || null;
      const matNode = (state.liveMatrix?.nodes || []).find((x) => x.nodeId === node.nodeId) || null;
      const runningCount = collectNodeTaskInfo(node).runningFlows.length;
      const info = helpers.buildNodeTooltipData(node, matNode, rawNode, runningCount);
      tip.innerHTML = `
        <div class="topo-tip-head"><strong><span class="side-host-dot" style="background:${esc(info.statusColor)};"></span>${esc(info.displayName)}</strong><span class="topo-tip-pill">${esc(info.roleLabel)}</span></div>
        ${info.originalName && info.originalName !== info.displayName ? `<div class="topo-tip-sub">Tên gốc: ${esc(info.originalName)}</div>` : ''}
        <div class="topo-tip-row"><span>Trạng thái:</span><strong>${esc(info.taskSummary)}</strong></div>
        ${info.tokPerSecText ? `<div class="topo-tip-row"><span>Tốc độ:</span><strong>${esc(info.tokPerSecText)}</strong></div>` : ''}
        <div class="topo-tip-row"><span>Phần cứng:</span><strong>${esc(info.hardwareSummary)}</strong></div>`;
      state.hoverTip = { nodeId, clientX, clientY };
      tip.classList.remove('hidden');
      positionHoverTip(tip, stage, clientX, clientY);
      return;
    }
    state.hoverTip = { nodeId, clientX, clientY };
    tip.innerHTML = buildTelemetryHoverHtml(node);
    tip.classList.remove('hidden');
    positionHoverTip(tip, stage, clientX, clientY);
  }

  function showShieldHoverTip(clientX, clientY, gateLabel) {
    stopHoverTick();
    const tip = document.getElementById('topo-hover-tip');
    const stage = document.getElementById('topo-stage');
    const shield = window.TunLinkTopoShield;
    if (!tip || !stage || !shield) return;
    const shieldData = state.liveMatrix?.swarm_shield || state.meshData?.liveMatrix?.swarm_shield || null;
    tip.innerHTML = shield.buildShieldTooltipHtml(shieldData, { gateLabel: gateLabel || 'Swarm Shield' });
    tip.classList.remove('hidden');
    state.hoverTip = { shield: true, clientX, clientY };
    positionHoverTip(tip, stage, clientX, clientY);
  }

  function hideHoverTip() {
    stopHoverTick();
    state.hoverTip = null;
    const tip = document.getElementById('topo-hover-tip');
    if (tip) tip.classList.add('hidden');
  }

  function closeAliasPopover() {
    if (activeAliasPopover) {
      activeAliasPopover.remove();
      activeAliasPopover = null;
    }
  }

  function openAliasPopover(nodeId, anchorBtn) {
    closeAliasPopover();
    const stage = document.getElementById('topo-stage');
    if (!stage || !nodeId) return;
    const rawNode = (state.meshData?.nodes || []).find((x) => x.nodeId === nodeId) || {};
    const matNode = (state.liveMatrix?.nodes || []).find((x) => x.nodeId === nodeId) || {};
    const current = rawNode.display_name || matNode.display_name || rawNode.nodeName || '';

    const pop = document.createElement('div');
    pop.className = 'topo-alias-popover';
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.maxLength = 24;
    inp.value = current;
    inp.placeholder = 'Tên hiển thị (≤24)';
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'topo-alias-save';
    saveBtn.textContent = 'Lưu';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'topo-alias-cancel';
    cancelBtn.textContent = 'Hủy';
    pop.appendChild(inp);
    pop.appendChild(saveBtn);
    pop.appendChild(cancelBtn);

    const sRect = stage.getBoundingClientRect();
    const bRect = anchorBtn.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(sRect.width - 260, bRect.left - sRect.left - 80))}px`;
    pop.style.top = `${Math.max(8, Math.min(sRect.height - 46, bRect.bottom - sRect.top + 6))}px`;
    stage.appendChild(pop);
    activeAliasPopover = pop;
    inp.focus();
    inp.select();

    const submit = async () => {
      const alias = inp.value.trim();
      saveBtn.disabled = true;
      try {
        const resp = await fetch(`/api/nodes/${encodeURIComponent(nodeId)}/alias`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ display_name: alias })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) {
          saveBtn.disabled = false;
          inp.title = data.error || 'Lỗi lưu tên';
          return;
        }
        const nextName = data.display_name || '';
        for (const list of [state.meshData?.nodes, state.liveMatrix?.nodes]) {
          const hit = Array.isArray(list) ? list.find((x) => x.nodeId === nodeId) : null;
          if (hit) hit.display_name = nextName || hit.hostname || hit.nodeName;
        }
        closeAliasPopover();
        refreshGraphFromState(true);
        if (typeof window.renderSideAiMatrix === 'function' && state.liveMatrix) {
          window.renderSideAiMatrix(state.liveMatrix);
        }
        if (window.TunLinkBrainPicker && typeof window.TunLinkBrainPicker.refresh === 'function') {
          window.TunLinkBrainPicker.refresh();
        }
      } catch {
        saveBtn.disabled = false;
      }
    };
    saveBtn.addEventListener('click', submit);
    cancelBtn.addEventListener('click', closeAliasPopover);
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') submit();
      if (ev.key === 'Escape') closeAliasPopover();
    });
  }

  function formatElapsedSec(ms) {
    const num = Math.max(0, Number(ms) || 0);
    if (num < 1000) return '<1s';
    const sec = Math.floor(num / 1000);
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}p ${s}s`;
  }

  function collectNodeTaskInfo(node) {
    const targetId = node.nodeId || (node.kind === 'cloud' ? '__external_api__' : (node.kind === 'world' ? '__external_client__' : ''));
    const allFlows = Array.isArray(state.liveMatrix?.flows) ? state.liveMatrix.flows : [];
    const runningFlows = targetId
      ? allFlows.filter((f) => f && f.status === 'running' && (f.fromNodeId === targetId || f.toNodeId === targetId))
      : [];
    const allJobs = Array.isArray(state.liveMatrix?.activeJobs) ? state.liveMatrix.activeJobs : [];
    const activeJobs = targetId
      ? allJobs.filter((j) => j && (j.leadNodeId === targetId || (Array.isArray(j.subtasks) && j.subtasks.some((s) => s && s.nodeId === targetId))))
      : [];
    const now = Date.now();
    const windowFlows = targetId
      ? allFlows.filter((f) => {
          if (!f || (f.fromNodeId !== targetId && f.toNodeId !== targetId)) return false;
          const ts = new Date(f.finishedAt || f.startedAt || 0).getTime();
          return Number.isFinite(ts) && now - ts < 300000;
        })
      : [];
    const recentFlows = windowFlows.filter((f) => f.status !== 'running').slice(0, 4);
    const recentFlow = (runningFlows.length === 0 && recentFlows.length > 0) ? recentFlows[0] : null;

    // Detect potential loop: same flow signature repeating >= 3 times within 5 minutes
    let loopWarning = null;
    if (windowFlows.length >= 3) {
      const groups = new Map();
      for (const f of windowFlows) {
        const sigKey = `${f.fromNodeId}|${f.toNodeId}|${f.actionType}|${f.model}|${String(f.detail || '').slice(0, 48).toLowerCase()}`;
        const g = groups.get(sigKey) || { count: 0, totalMs: 0, sample: f };
        g.count += 1;
        g.totalMs += Number(f.durationMs || f.liveDurationMs || 0);
        groups.set(sigKey, g);
      }
      let top = null;
      for (const g of groups.values()) {
        if (g.count >= 3 && (!top || g.count > top.count)) top = g;
      }
      if (top) {
        loopWarning = {
          count: top.count,
          avgMs: Math.round(top.totalMs / top.count),
          label: top.sample.actionLabel || top.sample.engine || 'Task',
          detail: top.sample.detail || '',
          fromNodeName: top.sample.fromNodeName || top.sample.fromNodeId || '',
          toNodeName: top.sample.toNodeName || top.sample.toNodeId || '',
          model: top.sample.model || ''
        };
      }
    }

    const rosterEntry = targetId && Array.isArray(state.meshData?.swarm?.roster)
      ? state.meshData.swarm.roster.find((r) => r && r.nodeId === targetId)
      : null;
    const activeWorkTasks = Array.isArray(rosterEntry?.active_work?.tasks) ? rosterEntry.active_work.tasks : [];

    const matNode = targetId && Array.isArray(state.liveMatrix?.nodes)
      ? state.liveMatrix.nodes.find((m) => m.nodeId === targetId)
      : null;
    const rawNode = targetId && Array.isArray(state.meshData?.nodes)
      ? state.meshData.nodes.find((m) => m.nodeId === targetId)
      : null;

    let loadedSummary = '';
    if (rawNode?.strata?.available && rawNode?.preferredLocalEngine === 'strata') {
      const m = rawNode.strata.activeModel || matNode?.strataModels?.[0] || 'Strata AI';
      loadedSummary = `Strata AI (${m})`;
    } else if (Array.isArray(rawNode?.ollama?.loadedModels) && rawNode.ollama.loadedModels.length > 0 && rawNode?.preferredLocalEngine !== 'strata') {
      loadedSummary = `Ollama (${rawNode.ollama.loadedModels.map((x) => x.name).join(', ')})`;
    } else if (Array.isArray(matNode?.loadedModels) && matNode.loadedModels.length > 0 && rawNode?.preferredLocalEngine !== 'strata') {
      loadedSummary = `Ollama (${matNode.loadedModels.map((x) => x.name).join(', ')})`;
    }

    return {
      runningFlows,
      activeJobs,
      activeWorkTasks,
      recentFlow,
      recentFlows,
      loopWarning,
      loadedSummary,
      isActiveNow: runningFlows.length > 0 || activeJobs.length > 0
    };
  }

  function renderInspector() {
    const box = document.getElementById('topo-inspector');
    if (!box) return;
    const node = state.nodes.find((n) => n.id === state.selectedNodeId);
    if (!node) {
      box.classList.add('hidden');
      if (state.lastInspectorHtml !== '') {
        box.innerHTML = '';
        state.lastInspectorHtml = '';
      }
      return;
    }

    const taskInfo = collectNodeTaskInfo(node);
    const nid = esc(node.nodeId || '');
    const isStoppedStrataChip = node.meta?.serviceId === 'strata-ai' && node.meta?.serviceStatus === 'stopped';
    const rawTargetNode = nid && Array.isArray(state.meshData?.nodes)
      ? state.meshData.nodes.find((m) => m.nodeId === nid)
      : null;
    const strataInstalledStopped = Boolean(rawTargetNode?.strata?.installed && !rawTargetNode?.strata?.available && !rawTargetNode?.strata?.starting);
    const strataRunningOrStarting = Boolean(rawTargetNode?.strata?.available || rawTargetNode?.strata?.starting);
    const strataIdleMin = Number(rawTargetNode?.strataIdleAutoStopMin || 0);
    const strataAutoSleepBtnHtml = (node.online && nid && strataRunningOrStarting && (node.meta?.serviceId === 'strata-ai' || node.kind === 'machine' || node.kind === 'hub'))
      ? (strataIdleMin > 0
          ? `<button type="button" class="btn btn-xs btn-accent" data-topo-act="toggle-strata-idle" data-topo-target="${nid}" data-topo-idle-next="0" title="Đang bật tự động dừng Strata & dọn RAM sau ${strataIdleMin} phút rảnh — Bấm để chuyển sang chạy 24/24">🌙 Tự dọn RAM: BẬT (${strataIdleMin}p)</button>`
          : `<button type="button" class="btn btn-xs btn-secondary" data-topo-act="toggle-strata-idle" data-topo-target="${nid}" data-topo-idle-next="10" title="Đang chạy chế độ 24/24 — Bấm để bật tự động dừng Strata & dọn RAM sau 10 phút rảnh">😴 Tự dọn RAM (10p)</button>`)
      : '';
    const startStrataBtnHtml = (node.online && nid && (isStoppedStrataChip || ((node.kind === 'machine' || node.kind === 'hub') && strataInstalledStopped)))
      ? `<button type="button" class="btn btn-xs btn-accent" data-topo-act="start-strata" data-topo-target="${nid}" title="Bật lại Strata AI trên cổng 11435">▶️ Bật Strata</button>`
      : '';
    const stopBtnHtml = (node.online && nid && !isStoppedStrataChip && (node.kind === 'machine' || node.kind === 'llm' || node.kind === 'cli' || node.kind === 'hub'))
      ? `<button type="button" class="btn btn-xs btn-danger" data-topo-act="emergency-stop" data-topo-target="${nid}" data-topo-name="${esc(node.title)}" title="Dừng khẩn cấp mọi tác vụ đang chạy và giải phóng RAM/VRAM AI trên máy này">🛑 Dừng &amp; Dọn RAM</button>`
      : '';

    let taskBoxHtml = '';
    const activeCount = taskInfo.runningFlows.length + taskInfo.activeJobs.length;
    if (activeCount > 0) {
      const itemsHtml = [];
      for (const f of taskInfo.runningFlows.slice(0, 4)) {
        const elapsed = formatElapsedSec(f.liveDurationMs ?? (f.startedAt ? Date.now() - new Date(f.startedAt).getTime() : 0));
        const routeText = (f.fromNodeName && f.toNodeName && f.fromNodeId !== f.toNodeId)
          ? `${f.fromNodeName} → ${f.toNodeName}`
          : '';
        itemsHtml.push(`
          <div class="topo-insp-task-item">
            <div class="topo-insp-task-line"><strong>${esc(f.icon || '⚡')} ${esc(f.actionLabel || 'Đang xử lý')}</strong><span>${esc(elapsed)}</span></div>
            ${f.detail ? `<div class="topo-insp-task-sub">${esc(f.detail)}</div>` : ''}
            ${(f.model || routeText) ? `<div class="topo-insp-task-sub">${esc([f.model ? `Model: ${f.model}` : '', routeText].filter(Boolean).join(' • '))}</div>` : ''}
          </div>`);
      }
      for (const j of taskInfo.activeJobs.slice(0, 3)) {
        const matchedSub = (j.subtasks || []).find((s) => s.nodeId === node.nodeId) || null;
        const jobElapsed = j.createdAt ? formatElapsedSec(Date.now() - new Date(j.createdAt).getTime()) : '';
        itemsHtml.push(`
          <div class="topo-insp-task-item">
            <div class="topo-insp-task-line"><strong>🐝 ${esc(matchedSub ? matchedSub.title : (j.prompt || 'Swarm / Chat Job'))}</strong><span>${esc(jobElapsed)}</span></div>
            <div class="topo-insp-task-sub">${esc([`Trạng thái: ${j.status}`, (matchedSub?.model || j.leadModel) ? `Model: ${matchedSub?.model || j.leadModel}` : ''].filter(Boolean).join(' • '))}</div>
          </div>`);
      }
      taskBoxHtml = `
        <div class="topo-insp-task-box is-running">
          <div class="topo-insp-task-head">🔴 Đang chạy tác vụ (${activeCount})</div>
          ${itemsHtml.join('')}
        </div>`;
    } else if (taskInfo.loadedSummary) {
      const recentHtml = taskInfo.recentFlow
        ? `<div class="topo-insp-task-sub">Gần nhất: ${esc(taskInfo.recentFlow.icon || '')} ${esc(taskInfo.recentFlow.actionLabel || '')}${taskInfo.recentFlow.detail ? ` — ${esc(taskInfo.recentFlow.detail)}` : ''}</div>`
        : '';
      const idleHintHtml = rawTargetNode?.strata?.available
        ? (strataIdleMin > 0
            ? `<div class="topo-insp-task-sub">🌙 Tự dừng &amp; dọn RAM sau ${strataIdleMin}p rảnh${Number.isFinite(rawTargetNode?.strataIdleRemainingSec) ? ` (còn ~${Math.max(1, Math.ceil(rawTargetNode.strataIdleRemainingSec / 60))}p)` : ''}.</div>`
            : `<div class="topo-insp-task-sub">♾️ Đang chạy chế độ 24/24 (bấm "😴 Tự dọn RAM (10p)" nếu muốn tự ngủ khi rảnh).</div>`)
        : '';
      taskBoxHtml = `
        <div class="topo-insp-task-box is-standby">
          <div class="topo-insp-task-head">⚡ Chưa có tác vụ đang chạy — ${esc(taskInfo.loadedSummary)} đang mở sẵn ở chế độ chờ.</div>
          ${idleHintHtml}
          ${recentHtml}
        </div>`;
    } else {
      const recentHtml = taskInfo.recentFlow
        ? `<div class="topo-insp-task-sub">Gần nhất: ${esc(taskInfo.recentFlow.icon || '')} ${esc(taskInfo.recentFlow.actionLabel || '')}${taskInfo.recentFlow.detail ? ` — ${esc(taskInfo.recentFlow.detail)}` : ''}</div>`
        : '';
      taskBoxHtml = `
        <div class="topo-insp-task-box is-idle">
          <div class="topo-insp-task-head">🟢 Đang rảnh — Không có tác vụ nào đang chạy.</div>
          ${recentHtml}
        </div>`;
    }

    let actionsHtml = '';
    if (node.kind === 'machine' || node.kind === 'llm' || node.kind === 'cli' || node.kind === 'hub') {
      actionsHtml = `
        <button type="button" class="btn btn-xs btn-primary" data-topo-act="control" data-topo-target="${nid}">🎮 Điều khiển &amp; Remote</button>
        <button type="button" class="btn btn-xs btn-secondary" data-topo-act="engines" data-topo-target="${nid}">🧠 Engines &amp; Model</button>
        <button type="button" class="btn btn-xs btn-accent" data-topo-act="extapi" data-topo-target="${nid}">🔌 Cấp API</button>
        ${startStrataBtnHtml}
        ${strataAutoSleepBtnHtml}
        ${stopBtnHtml}
        <a href="/chat" class="btn btn-xs btn-secondary">💬 Chat AI</a>`;
    } else if (node.kind === 'api' && node.meta?.type === 'alliance') {
      actionsHtml = `
        <a href="/alliance" class="btn btn-xs btn-accent">🤝 Mở trang Liên minh</a>
        <a href="/chat" class="btn btn-xs btn-secondary">💬 Chat AI</a>`;
    } else if (node.kind === 'api' && node.meta?.type === 'friend-group') {
      actionsHtml = `
        <a href="/alliance" class="btn btn-xs btn-accent">👥 Mở Nhóm bạn</a>
        <a href="/chat" class="btn btn-xs btn-secondary">💬 Chat AI</a>`;
    } else if (node.kind === 'api') {
      actionsHtml = `
        <button type="button" class="btn btn-xs btn-accent" data-topo-act="aipool">🔑 Cấu hình API &amp; Xoay vòng</button>
        <a href="/chat" class="btn btn-xs btn-secondary">💬 Chat AI</a>`;
    } else if (node.kind === 'web') {
      const safeUrl = node.meta?.url ? esc(node.meta.url) : '';
      actionsHtml = `
        ${safeUrl ? `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-xs btn-primary">🌐 Mở bản Web</a>` : ''}
        <button type="button" class="btn btn-xs btn-accent" data-topo-act="aipool">🔑 Quản lý Bản Web</button>
        <a href="/chat" class="btn btn-xs btn-secondary">💬 Chat AI</a>`;
    } else if (node.kind === 'software') {
      actionsHtml = `
        <button type="button" class="btn btn-xs btn-primary" data-topo-act="ecosystem">🔌 Mở App &amp; Agent</button>
        <a href="/chat" class="btn btn-xs btn-secondary">💬 Chat AI</a>`;
    } else if (node.kind === 'world') {
      actionsHtml = `<button type="button" class="btn btn-xs btn-accent" data-topo-act="swarmapi">🔑 Quản lý API Gateway /v1</button>`;
    } else if (node.kind === 'cloud') {
      actionsHtml = `<button type="button" class="btn btn-xs btn-secondary" data-topo-act="aipool">☁️ Mở Kho API Pool</button>`;
    } else if (node.kind === 'swarm') {
      actionsHtml = `<button type="button" class="btn btn-xs btn-primary" data-topo-act="swarmchat">🐝 Mở AI Swarm</button>`;
    }

    const diagMeta = node.meta || {};
    const qInfo = diagMeta.quota;
    const sigHealth = diagMeta.signalHealth;
    const compInfo = diagMeta.setupCompliance;
    const diagHtml = `
      <div class="topo-insp-diag">
        ${qInfo ? `<div class="topo-insp-diag-line">📊 Quota: <strong>${esc(qInfo.label || `${qInfo.remainingPct ?? 100}%`)}</strong>${qInfo.accountEmail ? ` • 👤 ${esc(qInfo.accountEmail)}` : ''}</div>` : ''}
        ${compInfo ? `<div class="topo-insp-diag-line ${compInfo.ok ? 'is-ok' : 'is-warn'}">${esc(compInfo.label || '')}${compInfo.detail ? ` — ${esc(compInfo.detail)}` : ''}</div>` : ''}
        ${sigHealth && sigHealth.status !== 'ok' ? `<div class="topo-insp-sig-err">🔴 <strong>${esc(sigHealth.error || 'Mất tín hiệu')}</strong>${sigHealth.hint ? `<div class="topo-insp-task-sub">💡 ${esc(sigHealth.hint)}</div>` : ''}</div>` : ''}
      </div>`;

    const reportDiagTitle = encodeURIComponent(`[Topology] Sự cố/kiểm tra ${node.title}`);
    const reportDiagBody = encodeURIComponent([
      `Node: ${node.title} (${node.nodeId || 'mesh'})`,
      `Model: ${diagMeta.activeModel || 'n/a'}`,
      sigHealth?.error ? `Lỗi tín hiệu: ${sigHealth.error}` : '',
      sigHealth?.hint ? `Gợi ý: ${sigHealth.hint}` : '',
      compInfo?.detail ? `Tiêu chí setup: ${compInfo.label} - ${compInfo.detail}` : ''
    ].filter(Boolean).join('\n'));
    const reportBtnHtml = `<button type="button" class="btn btn-xs btn-ghost" data-topo-act="report-feedback" data-fb-comp="${esc(node.title)}" data-fb-title="${reportDiagTitle}" data-fb-body="${reportDiagBody}" title="Mở Diễn đàn Góp ý để báo lỗi hoặc đề xuất sửa kênh này">📢 Báo lỗi</button>`;

    const nextHtml = `
      <div class="topo-insp-head">
        <strong>${esc(node.title)}</strong>
        <button type="button" class="btn btn-xs btn-ghost" id="btn-topo-close-insp">✖</button>
      </div>
      <div class="topo-insp-meta">${esc(node.meta?.detail || node.subText || '')}</div>
      ${diagHtml}
      ${taskBoxHtml}
      <div class="topo-insp-actions">${actionsHtml}${reportBtnHtml}</div>`;
    if (nextHtml !== state.lastInspectorHtml) {
      box.innerHTML = nextHtml;
      state.lastInspectorHtml = nextHtml;
    }
    box.classList.remove('hidden');
  }

  function topologyOnScreen() {
    if (document.hidden) return false;
    const el = document.getElementById('topo-stage') || document.getElementById('topo-svg');
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement?.clientHeight || 1080;
    return r.width > 80 && r.height > 60 && r.bottom > 0 && r.top < vh;
  }

  function isStageVisible() {
    return topologyOnScreen();
  }

  function isTopologyVisible() {
    return document.visibilityState === 'visible' && isStageVisible();
  }

  function stopAnimationLoop() {
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    stopStripTick();
  }

  function tickElectricEdges() {
    // Wire pulse dash-offset is driven by GPU-composited CSS @keyframes
    // (topoDashOutbound / topoDashInbound) matched to data-direction.
    state.rafId = null;
  }

  function ensureAnimationLoop() {
    const stage = document.getElementById('topo-stage');
    const tabVisible = document.visibilityState === 'visible';
    const stageInView = isStageVisible();
    if (stageInView) state.onScreen = true;
    const paused = !tabVisible || (!state.onScreen && !stageInView);
    if (stage) {
      stage.classList.toggle('is-tab-hidden', !tabVisible);
      stage.classList.toggle('is-paused', paused);
    }
    if (document.documentElement) {
      document.documentElement.classList.toggle('is-tab-hidden', !tabVisible);
    }
    if (paused) {
      stopHoverTick();
      stopAnimationLoop();
      return;
    }
    if (state.demoSparkUntil > 0 && Date.now() >= state.demoSparkUntil) {
      state.demoSparkUntil = 0;
      if (state.demoSparkTimer) {
        clearTimeout(state.demoSparkTimer);
        state.demoSparkTimer = null;
      }
      refreshGraphFromState();
      return;
    } else if (state.demoSparkUntil > 0 && !state.demoSparkTimer) {
      const delay = Math.max(200, state.demoSparkUntil - Date.now());
      state.demoSparkTimer = setTimeout(() => {
        state.demoSparkTimer = null;
        if (state.demoSparkUntil > 0 && Date.now() >= state.demoSparkUntil) {
          state.demoSparkUntil = 0;
          refreshGraphFromState();
        }
      }, delay);
    }
    const activeEdges = state.edges.filter((e) => e.electric).length;
    if (state.liteMode || activeEdges === 0 || !stageInView) {
      stopAnimationLoop();
      return;
    }
    // CSS @keyframes runs continuously while stage is visible & unpaused.
  }

  function setupVisibilityObserver() {
    if (state.intersectionObserver || typeof IntersectionObserver !== 'function') return;
    const target = document.getElementById('home-topology-card') || document.getElementById('topo-stage');
    if (!target) return;
    state.intersectionObserver = new IntersectionObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const nextOnScreen = Boolean(entry.isIntersecting);
      if (nextOnScreen === state.onScreen) return;
      state.onScreen = nextOnScreen;
      if (nextOnScreen && state.pendingRender) {
        refreshGraphFromState();
      } else {
        ensureAnimationLoop();
      }
    }, { threshold: 0 });
    state.intersectionObserver.observe(target);
  }

  document.addEventListener('visibilitychange', () => {
    const visible = document.visibilityState === 'visible';
    if (visible && state.pendingRender && state.onScreen) {
      refreshGraphFromState();
      return;
    }
    ensureAnimationLoop();
  });

  function fitView() {
    const stage = document.getElementById('topo-stage');
    if (!stage || state.nodes.length === 0) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of state.nodes) {
      const p = getNodePos(n);
      const el = state.nodeEls.get(n.id);
      const w = (el && el.offsetWidth) || (n.compactChild ? 138 : 216);
      const h = (el && el.offsetHeight) || (n.compactChild ? 48 : 74);
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + w);
      maxY = Math.max(maxY, p.y + h);
    }

    const pad = 36;
    const contentW = Math.max(200, (maxX - minX) + pad * 2);
    const contentH = Math.max(160, (maxY - minY) + pad * 2);
    const rawScale = Math.min((rect.width * 0.92) / contentW, (rect.height * 0.92) / contentH);
    const scale = Math.max(0.42, Math.min(1.2, rawScale));

    state.transform.scale = scale;
    state.transform.x = (rect.width - (maxX - minX) * scale) / 2 - minX * scale;
    state.transform.y = Math.max(pad * 0.5, (rect.height - (maxY - minY) * scale) / 2) - minY * scale;
    applyTransform();
  }

  function zoomBy(factor, clientX = null, clientY = null) {
    const stage = document.getElementById('topo-stage');
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const cx = clientX !== null ? clientX - rect.left : rect.width / 2;
    const cy = clientY !== null ? clientY - rect.top : rect.height / 2;
    const oldScale = state.transform.scale;
    const newScale = Math.max(0.20, Math.min(2.2, oldScale * factor));
    const worldX = (cx - state.transform.x) / oldScale;
    const worldY = (cy - state.transform.y) / oldScale;
    state.transform.scale = newScale;
    state.transform.x = cx - worldX * newScale;
    state.transform.y = cy - worldY * newScale;
    applyTransform();
  }

  function resetLayout() {
    state.customPos = {};
    savePositions();
    refreshGraphFromState(true);
    fitView();
  }

  function setTheme(nextTheme) {
    state.theme = TOPO_THEMES.includes(nextTheme) ? nextTheme : 'electric';
    saveTheme();
    syncThemeUi();
    if (!state.edges.some((e) => e.electric)) {
      state.demoSparkUntil = Date.now() + 5500;
    }
    refreshGraphFromState(true);
  }

  function triggerDemoSpark() {
    state.demoSparkUntil = Date.now() + 6500;
    refreshGraphFromState(true);
    // Bấm "giật điện" phải chạy animation ngay, không chờ watchdog
    setTimeout(() => { try { ensureAnimationLoop(); } catch {} }, 30);
  }

  function refreshGraphFromState(forceRender = false) {
    if (state.dragNode || state.panState || state.pinchState) return;
    if (isStageVisible()) state.onScreen = true;
    if (!forceRender && (document.visibilityState !== 'visible' || !state.onScreen)) {
      state.pendingRender = true;
      stopAnimationLoop();
      return;
    }
    state.pendingRender = false;
    state.lastRenderAt = Date.now();
    const model = buildGraphModel();
    const renderKey = JSON.stringify({
      theme: state.theme,
      lite: state.liteMode,
      n: model.nodes.map((x) => [
        x.id,
        x.title,
        x.subText,
        x.subKind,
        x.electric,
        x.tone,
        x.online,
        x.countBadge,
        x.meta?.signalHealth?.status || 'ok',
        x.meta?.quota?.remainingPct ?? null,
        x.meta?.setupCompliance?.ok ?? true
      ]),
      e: model.edges.map((x) => [x.id, x.from, x.to, x.electric, x.tone, x.label]),
      agy: (state.liveMatrix?.agy_activities || []).map((a) => [a.node_id, a.peer_node_id, a.phase]),
      sh: [state.liveMatrix?.swarm_shield?.status || 'ok', state.liveMatrix?.swarm_shield?.redacted_count || 0, state.liveMatrix?.swarm_shield?.blocked_count || 0],
      alerts: (state.liveMatrix?.signalAlerts || []).length,
      sel: state.selectedNodeId
    });
    if (!forceRender && renderKey === state.lastStructureKey) {
      const helpers = window.TunLinkTopoHelpers;
      const matNow = state.liveMatrix || state.meshData?.liveMatrix || {};
      state.liveFlows = helpers && typeof helpers.extractCanonicalLiveFlows === 'function'
        ? helpers.extractCanonicalLiveFlows(matNow, { nodes: state.meshData?.nodes || matNow.nodes || [] })
        : [];
      renderLiveActivityStrip();
      renderSignalBanner();
      if (state.selectedNodeId) renderInspector();
      ensureAnimationLoop();
      return;
    }
    state.lastStructureKey = renderKey;
    state.nodes = model.nodes;
    state.edges = model.edges;
    renderDOM();
    if (!state.autoFittedOnce && state.nodes.length > 0) {
      state.autoFittedOnce = true;
      requestAnimationFrame(fitView);
    }
    ensureAnimationLoop();
  }

  function update(meshData, liveMatrix) {
    if (meshData) state.meshData = meshData;
    if (liveMatrix) state.liveMatrix = liveMatrix;
    if (isStageVisible()) state.onScreen = true;
    if (document.visibilityState !== 'visible' || !state.onScreen) {
      state.pendingRender = true;
      stopAnimationLoop();
      return;
    }
    const elapsed = Date.now() - state.lastRenderAt;
    if (elapsed >= UPDATE_THROTTLE_MS && !state.updateThrottleTimer) {
      refreshGraphFromState();
      if (state.hoverTip?.nodeId) {
        showHoverTip(state.hoverTip.nodeId, state.hoverTip.clientX, state.hoverTip.clientY);
      }
      return;
    }
    if (state.updateThrottleTimer) return;
    const waitMs = Math.max(40, UPDATE_THROTTLE_MS - Math.max(0, elapsed));
    state.updateThrottleTimer = setTimeout(() => {
      state.updateThrottleTimer = null;
      refreshGraphFromState();
      if (state.hoverTip?.nodeId && isTopologyVisible()) {
        showHoverTip(state.hoverTip.nodeId, state.hoverTip.clientX, state.hoverTip.clientY);
      }
    }, waitMs);
  }

  function bindStageInteractions() {
    const stage = document.getElementById('topo-stage');
    if (!stage) return;

    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      zoomBy(factor, e.clientX, e.clientY);
    }, { passive: false });

    stage.addEventListener('pointerdown', (e) => {
      if (e.target.closest('#topo-inspector')) return;
      state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (state.pointers.size === 2) {
        const pts = Array.from(state.pointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        state.dragNode = null;
        state.panState = null;
        state.pinchState = {
          dist: Math.max(10, dist),
          centerX: (pts[0].x + pts[1].x) / 2,
          centerY: (pts[0].y + pts[1].y) / 2,
          origScale: state.transform.scale,
          origX: state.transform.x,
          origY: state.transform.y
        };
        return;
      }

      const nodeEl = e.target.closest('.topo-node[data-topo-node-id]');
      if (nodeEl) {
        const nid = nodeEl.dataset.topoNodeId;
        const nodeObj = state.nodes.find((n) => n.id === nid);
        if (!nodeObj) return;
        const pos = getNodePos(nodeObj);
        const helpers = window.TunLinkTopoHelpers;
        const groupNodes = helpers && typeof helpers.collectDragGroupNodes === 'function'
          ? helpers.collectDragGroupNodes(nodeObj, state.nodes, state.edges, { altKey: Boolean(e.altKey) })
          : [nodeObj];
        const members = groupNodes.map((n) => {
          const r = getNodeRect(n);
          const mEl = state.nodeEls.get(n.id);
          if (mEl) mEl.classList.add('is-dragging');
          return { id: n.id, origX: r.x, origY: r.y, w: r.w, h: r.h };
        });
        const vp = document.getElementById('topo-viewport');
        const vpW = (vp && vp.offsetWidth) || WORLD_W;
        const vpH = (vp && vp.offsetHeight) || WORLD_H;
        const bounds = {
          minX: 0,
          minY: 0,
          maxX: Math.max(vpW, state.layoutMeta?.bounds?.width || 0),
          maxY: Math.max(vpH, state.layoutMeta?.bounds?.height || 0)
        };
        try { stage.setPointerCapture(e.pointerId); } catch {}
        state.dragNode = {
          id: nid,
          startClientX: e.clientX,
          startClientY: e.clientY,
          origX: pos.x,
          origY: pos.y,
          members,
          bounds,
          altKey: Boolean(e.altKey),
          moved: false
        };
        return;
      }

      stage.classList.add('is-panning');
      try { stage.setPointerCapture(e.pointerId); } catch {}
      state.panState = {
        startClientX: e.clientX,
        startClientY: e.clientY,
        origX: state.transform.x,
        origY: state.transform.y
      };
    });

    stage.addEventListener('pointermove', (e) => {
      if (state.pointers.has(e.pointerId)) {
        state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      if (state.pinchState && state.pointers.size >= 2) {
        const pts = Array.from(state.pointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const ratio = dist / state.pinchState.dist;
        const newScale = Math.max(0.20, Math.min(2.2, state.pinchState.origScale * ratio));
        const rect = stage.getBoundingClientRect();
        const cx = state.pinchState.centerX - rect.left;
        const cy = state.pinchState.centerY - rect.top;
        const worldX = (cx - state.pinchState.origX) / state.pinchState.origScale;
        const worldY = (cy - state.pinchState.origY) / state.pinchState.origScale;
        state.transform.scale = newScale;
        state.transform.x = cx - worldX * newScale;
        state.transform.y = cy - worldY * newScale;
        applyTransform();
        return;
      }

      if (state.dragNode) {
        const dx = (e.clientX - state.dragNode.startClientX) / state.transform.scale;
        const dy = (e.clientY - state.dragNode.startClientY) / state.transform.scale;
        if (Math.hypot(e.clientX - state.dragNode.startClientX, e.clientY - state.dragNode.startClientY) > 4) {
          state.dragNode.moved = true;
        }
        const helpers = window.TunLinkTopoHelpers;
        if (helpers && typeof helpers.computeClampedGroupMove === 'function' && Array.isArray(state.dragNode.members)) {
          const moved = helpers.computeClampedGroupMove(state.dragNode.members, dx, dy, state.dragNode.bounds);
          for (const p of moved.positions) {
            state.customPos[p.id] = { x: p.x, y: p.y };
            const mEl = state.nodeEls.get(p.id);
            if (mEl) {
              mEl.style.left = `${p.x}px`;
              mEl.style.top = `${p.y}px`;
            }
          }
        } else {
          const nx = Math.max(0, Math.min(WORLD_W, state.dragNode.origX + dx));
          const ny = Math.max(0, Math.min(WORLD_H, state.dragNode.origY + dy));
          state.customPos[state.dragNode.id] = { x: nx, y: ny };
          const el = state.nodeEls.get(state.dragNode.id);
          if (el) {
            el.style.left = `${nx}px`;
            el.style.top = `${ny}px`;
          }
        }
        syncEdgePositions();
        return;
      }

      if (state.panState) {
        state.transform.x = state.panState.origX + (e.clientX - state.panState.startClientX);
        state.transform.y = state.panState.origY + (e.clientY - state.panState.startClientY);
        applyTransform();
        return;
      }

      const hoverShieldGateEl = e.target.closest('[data-shield-gate-id], [data-topo-shield-badge="1"]');
      const hoverShieldEl = e.target.closest('[data-topo-shield="1"]');
      const hoverNodeEl = e.target.closest('.topo-node[data-topo-node-id]');
      const hoverEdgeEl = e.target.closest('.topo-edge-hit[data-edge-id], .topo-edge-group[data-edge-id]');
      if (hoverShieldGateEl && !e.target.closest('#topo-inspector')) {
        if (state.hoverNodeId) {
          state.hoverNodeId = '';
          applyTopologyFocusHighlight();
        }
        const gId = hoverShieldGateEl.getAttribute('data-shield-gate-id') || '';
        showShieldHoverTip(e.clientX, e.clientY, gId === 'outbound-shield' ? 'Outbound Shield' : (gId === 'inbound-shield' ? 'Inbound Shield' : 'Swarm Shield'));
      } else if (hoverNodeEl && !e.target.closest('#topo-inspector')) {
        const nextHoverId = hoverNodeEl.dataset.topoNodeId;
        if (state.hoverNodeId !== nextHoverId) {
          state.hoverNodeId = nextHoverId;
          applyTopologyFocusHighlight();
        }
        showHoverTip(nextHoverId, e.clientX, e.clientY);
      } else if (hoverEdgeEl && !e.target.closest('#topo-inspector')) {
        if (state.hoverNodeId) {
          state.hoverNodeId = '';
          applyTopologyFocusHighlight();
        }
        showEdgeHoverTip(hoverEdgeEl.getAttribute('data-edge-id'), e.clientX, e.clientY);
      } else if (hoverShieldEl && !e.target.closest('#topo-inspector')) {
        if (state.hoverNodeId) {
          state.hoverNodeId = '';
          applyTopologyFocusHighlight();
        }
        showShieldHoverTip(e.clientX, e.clientY);
      } else {
        if (state.hoverNodeId) {
          state.hoverNodeId = '';
          applyTopologyFocusHighlight();
        }
        hideHoverTip();
      }
    });
    stage.addEventListener('pointerleave', () => {
      if (state.hoverNodeId) {
        state.hoverNodeId = '';
        applyTopologyFocusHighlight();
      }
      hideHoverTip();
    });

    const endPointer = (e) => {
      state.pointers.delete(e.pointerId);
      if (state.pointers.size < 2) state.pinchState = null;

      if (state.dragNode) {
        const members = Array.isArray(state.dragNode.members) ? state.dragNode.members : [{ id: state.dragNode.id }];
        for (const m of members) {
          const mEl = state.nodeEls.get(m.id);
          if (mEl) mEl.classList.remove('is-dragging');
        }
        if (state.dragNode.moved) {
          savePositions();
        } else {
          state.selectedNodeId = state.selectedNodeId === state.dragNode.id ? '' : state.dragNode.id;
          state.nodeEls.forEach((nEl, id) => nEl.classList.toggle('is-selected', id === state.selectedNodeId));
          applyTopologyFocusHighlight();
          renderInspector();
        }
        state.dragNode = null;
      }

      if (state.panState) {
        stage.classList.remove('is-panning');
        state.panState = null;
      }
    };

    stage.addEventListener('pointerup', endPointer);
    stage.addEventListener('pointercancel', endPointer);
    stage.addEventListener('dblclick', (e) => {
      const nodeEl = e.target.closest('.topo-node[data-topo-node-id]');
      if (!nodeEl) return;
      const node = state.nodes.find((n) => n.id === nodeEl.dataset.topoNodeId);
      if (node?.nodeId && typeof window.openHomeMachineControl === 'function') {
        window.openHomeMachineControl(node.nodeId);
      }
    });
  }

  function bindToolbarAndInspector() {
    document.addEventListener('click', (e) => {
      if (e.target.closest('#btn-topo-zoom-in')) { zoomBy(1.18); return; }
      if (e.target.closest('#btn-topo-zoom-out')) { zoomBy(0.84); return; }
      if (e.target.closest('#btn-topo-fit')) { fitView(); return; }
      if (e.target.closest('#btn-topo-reset')) { resetLayout(); return; }
      const toggleChildBtn = e.target.closest('[data-topo-toggle-children]');
      if (toggleChildBtn) {
        e.stopPropagation();
        const tid = toggleChildBtn.getAttribute('data-topo-toggle-children');
        if (tid) {
          if (state.collapsedNodes.has(tid)) state.collapsedNodes.delete(tid);
          else state.collapsedNodes.add(tid);
          refreshGraphFromState(true);
        }
        return;
      }
      const renameBtn = e.target.closest('[data-topo-rename-node]');
      if (renameBtn) {
        e.stopPropagation();
        openAliasPopover(renameBtn.getAttribute('data-topo-rename-node'), renameBtn);
        return;
      }
      const pickBtn = e.target.closest('[data-topo-theme-pick]');
      if (pickBtn) {
        setTheme('electric');
        return;
      }
      if (e.target.closest('#btn-topo-theme')) {
        const idx = TOPO_THEMES.indexOf(state.theme);
        setTheme(TOPO_THEMES[(idx + 1) % TOPO_THEMES.length]);
        return;
      }
      if (e.target.closest('#btn-topo-spark')) {
        triggerDemoSpark();
        return;
      }
      if (e.target.closest('#btn-topo-lite')) {
        toggleLiteMode();
        return;
      }
      if (e.target.closest('#btn-topo-expand')) {
        const card = document.getElementById('home-topology-card');
        if (!card) return;
        state.expanded = !state.expanded;
        card.classList.toggle('is-expanded', state.expanded);
        const btn = document.getElementById('btn-topo-expand');
        if (btn) btn.textContent = state.expanded ? '⤡ Thu gọn' : '⤢ Mở rộng';
        requestAnimationFrame(fitView);
        return;
      }
      if (e.target.closest('#btn-topo-close-insp')) {
        state.selectedNodeId = '';
        state.nodeEls.forEach((el) => el.classList.remove('is-selected'));
        renderInspector();
        return;
      }
      const edgeLbl = e.target.closest('.topo-edge-label[data-topo-edge-target]');
      if (edgeLbl) {
        const targetTopoId = edgeLbl.dataset.topoEdgeTarget || '';
        if (targetTopoId) {
          state.selectedNodeId = targetTopoId;
          state.nodeEls.forEach((el, id) => el.classList.toggle('is-selected', id === state.selectedNodeId));
          renderInspector();
        }
        return;
      }
      const sigFocus = e.target.closest('[data-topo-focus-node]');
      if (sigFocus) {
        const focusId = sigFocus.getAttribute('data-topo-focus-node') || '';
        if (focusId) {
          state.selectedNodeId = focusId;
          state.nodeEls.forEach((el, id) => el.classList.toggle('is-selected', id === state.selectedNodeId));
          applyTopologyFocusHighlight();
          renderInspector();
        }
        return;
      }
      const stripChip = e.target.closest('.topo-strip-chip[data-topo-strip-target]');
      if (stripChip) {
        const tgt = stripChip.getAttribute('data-topo-strip-target') || '';
        const src = stripChip.getAttribute('data-topo-strip-source') || '';
        const resolved = state.nodeEls.has(tgt) ? tgt : (state.nodeEls.has(src) ? src : '');
        if (resolved) {
          state.selectedNodeId = resolved;
          state.nodeEls.forEach((el, id) => el.classList.toggle('is-selected', id === resolved));
          applyTopologyFocusHighlight();
          renderInspector();
        }
        return;
      }
      if (e.target.closest('#btn-topo-signal-dismiss')) {
        clearSignalBannerTimer();
        if (signalBannerLastFp) signalBannerDismissedFp = signalBannerLastFp;
        renderSignalBanner();
        return;
      }
      if (e.target.closest('#btn-topo-signal-reopen')) {
        signalBannerDismissedFp = '';
        signalBannerLastFp = '';
        renderSignalBanner();
        return;
      }
      if (e.target.closest('#btn-topo-probe-channels')) {
        signalBannerDismissedFp = '';
        signalBannerLastFp = '';
        const probeBtn = e.target.closest('#btn-topo-probe-channels');
        const origText = probeBtn.textContent;
        probeBtn.disabled = true;
        probeBtn.textContent = '⏳ Đang kiểm tra...';
        Promise.resolve(window.probeAllAiChannels?.())
          .finally(() => {
            probeBtn.disabled = false;
            probeBtn.textContent = origText;
          });
        return;
      }
      const actBtn = e.target.closest('[data-topo-act]');
      if (!actBtn) return;
      const act = actBtn.getAttribute('data-topo-act');
      const target = actBtn.getAttribute('data-topo-target');
      if (act === 'report-feedback') {
        const comp = actBtn.getAttribute('data-fb-comp') || 'Live Topology';
        const fbTitle = decodeURIComponent(actBtn.getAttribute('data-fb-title') || '');
        const fbBody = decodeURIComponent(actBtn.getAttribute('data-fb-body') || '');
        window.openFeedbackPrefilled?.({ component: comp, title: fbTitle, body: fbBody });
        return;
      }
      if (act === 'start-strata' && target) {
        Promise.resolve(window.startStrataOnNode?.(target, actBtn))
          .finally(() => {
            renderInspector();
          });
        return;
      }
      if (act === 'toggle-strata-idle' && target) {
        const nextMin = Number(actBtn.getAttribute('data-topo-idle-next') || 0);
        Promise.resolve(window.toggleStrataIdleAutoStop?.(target, nextMin, actBtn))
          .finally(() => {
            renderInspector();
          });
        return;
      }
      if (act === 'emergency-stop' && target) {
        const origText = actBtn.innerHTML;
        actBtn.disabled = true;
        actBtn.textContent = '⏳ Đang dừng & dọn RAM...';
        Promise.resolve(window.emergencyStopAndCleanNode?.(target, actBtn.getAttribute('data-topo-name') || ''))
          .finally(() => {
            actBtn.disabled = false;
            actBtn.innerHTML = origText;
            renderInspector();
          });
        return;
      }
      if (act === 'control' && target && typeof window.openHomeMachineControl === 'function') {
        window.openHomeMachineControl(target);
      } else if (act === 'engines' && target && window.TunLinkEngineModal?.open) {
        const rawNode = (state.meshData?.nodes || window.meshData?.nodes || []).find((x) => x && x.nodeId === target) || { nodeId: target, nodeName: target };
        window.TunLinkEngineModal.open(rawNode);
      } else if (act === 'extapi' && target && window.TunLinkExtApi?.openForMachine) {
        window.TunLinkExtApi.openForMachine(target);
      } else if (act === 'swarmapi' && window.TunLinkExtApi?.openForSwarm) {
        window.TunLinkExtApi.openForSwarm();
      } else if (act === 'aipool' && typeof window.switchWorkspaceTab === 'function') {
        window.switchWorkspaceTab('tab-aipool');
      } else if (act === 'ecosystem' && typeof window.switchWorkspaceTab === 'function') {
        window.switchWorkspaceTab('tab-ecosystem');
      } else if (act === 'swarmchat' && typeof window.switchWorkspaceTab === 'function') {
        window.switchWorkspaceTab('tab-ai');
      }
    });

    const sigBannerEl = document.getElementById('topo-signal-banner');
    sigBannerEl?.addEventListener('mouseenter', () => {
      signalBannerHovering = true;
      clearSignalBannerTimer();
    });
    const shieldPillEl = document.getElementById('topo-shield-pill');
    shieldPillEl?.addEventListener('mouseenter', (ev) => showShieldHoverTip(ev.clientX, ev.clientY, 'Swarm Shield'));
    shieldPillEl?.addEventListener('mouseleave', () => hideHoverTip());
    sigBannerEl?.addEventListener('mouseleave', () => {
      signalBannerHovering = false;
      if (signalBannerLastFp && signalBannerLastFp !== signalBannerDismissedFp) {
        scheduleSignalBannerAutoHide(3000);
      }
    });
    document.getElementById('topo-live-strip')?.addEventListener('click', (e) => {
      const stripChip = e.target.closest('.topo-strip-chip[data-topo-strip-target]');
      if (!stripChip) return;
      const tgt = stripChip.getAttribute('data-topo-strip-target') || '';
      const src = stripChip.getAttribute('data-topo-strip-source') || '';
      const resolved = state.nodeEls.has(tgt) ? tgt : (state.nodeEls.has(src) ? src : '');
      if (resolved) {
        state.selectedNodeId = resolved;
        state.nodeEls.forEach((el, id) => el.classList.toggle('is-selected', id === resolved));
        applyTopologyFocusHighlight();
        renderInspector();
      }
    });

    window.addEventListener('resize', () => {
      if (state.autoFittedOnce) fitView();
    });
  }

  function getPerfState() {
    return {
      liteMode: Boolean(state.liteMode),
      onScreen: Boolean(state.onScreen),
      rafActive: state.rafId !== null,
      targetFps: TARGET_ANIM_FPS,
      throttleMs: UPDATE_THROTTLE_MS,
      activeEdges: state.edges.filter((e) => e.electric).length,
      pendingRender: Boolean(state.pendingRender)
    };
  }

  window.TunLinkTopology = {
    update,
    fitView,
    resetLayout,
    triggerDemoSpark,
    setTheme,
    ensureAnimationLoop,
    isLiteMode,
    setLiteMode,
    toggleLiteMode,
    getPerfState
  };

  function boot() {
    applySavedStageHeight();
    syncThemeUi();
    syncLiteModeUi();
    setupVisibilityObserver();
    bindStageInteractions();
    bindResizeHandle();
    bindToolbarAndInspector();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
