(function () {
  'use strict';

  const STORAGE_POS_KEY = 'tunlink_topo_pos_v2';
  const STORAGE_THEME_KEY = 'tunlink_topo_theme_v1';
  const STORAGE_HEIGHT_KEY = 'tunlink_topo_height_v1';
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

  const TOPO_THEMES = ['electric', 'starcraft', 'warhammer'];
  const THEME_META = {
    electric: {
      btn: '⚡ Theme: Điện giật',
      sparkBtn: '⚡ Giật điện thử',
      demoPill: '⚡ Đang bắn xung điện thử...',
      activePill: (n) => `⚡ ${n} luồng đang giật điện`
    },
    starcraft: {
      btn: '🛸 Theme: StarCraft',
      sparkBtn: '🛸 Bắn thử Terran vs Zerg',
      demoPill: '🛸 Terran vs Zerg đang giao tranh...',
      activePill: (n) => `🛸 Terran vs Zerg • ${n} giao tranh`
    },
    warhammer: {
      btn: '⚔️ Theme: Warhammer 40K',
      sparkBtn: '⚔️ Bắn thử 40K (WAAAGH!)',
      demoPill: '⚔️ Space Marine vs Ork (WAAAGH!)...',
      activePill: (n) => `⚔️ 40K Marine vs Ork • ${n} giao tranh`
    }
  };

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
    nodes: [],
    edges: [],
    nodeEls: new Map(),
    edgeEls: new Map(),
    customPos: loadSavedPositions(),
    theme: loadSavedTheme(),
    transform: { x: 24, y: 18, scale: 0.76 },
    selectedNodeId: '',
    hoverNodeId: '',
    hoverTip: null, // { nodeId, clientX, clientY }
    expanded: false,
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

  function getSvgIcon(kind) {
    if (kind === 'cli') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>';
    }
    if (kind === 'hub') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>';
    }
    if (kind === 'llm') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 6V2"/><path d="M15 6V2"/><path d="M9 22v-4"/><path d="M15 22v-4"/><path d="M6 9H2"/><path d="M6 15H2"/><path d="M22 9h-4"/><path d="M22 15h-4"/></svg>';
    }
    if (kind === 'world') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>';
    }
    if (kind === 'cloud') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>';
    }
    if (kind === 'api') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>';
    }
    if (kind === 'web') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>';
    }
    if (kind === 'software') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>';
    }
    if (kind === 'alliance') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 17 8.5 14.5a2.1 2.1 0 0 1 3-3l1 1 1-1a2.1 2.1 0 0 1 3 3L14 17"/><path d="M3 13l4-7 3 2"/><path d="M21 13l-4-7-3 2"/></svg>';
    }
    if (kind === 'group') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>';
    }
    if (kind === 'swarm') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><circle cx="6" cy="17" r="2.5"/><circle cx="18" cy="17" r="2.5"/><path d="M10.8 7.2 7.2 14.8"/><path d="M13.2 7.2 16.8 14.8"/><path d="M8.5 17h7"/></svg>';
    }
    if (kind === 'android') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="2"/><path d="M12 18h.01"/></svg>';
    }
    if (kind === 'linux') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/></svg>';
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
    const rawNodes = Array.isArray(mesh.nodes) && mesh.nodes.length > 0
      ? mesh.nodes
      : (mat.nodes || []).filter((n) => n.deviceType !== 'cloud' && n.deviceType !== 'world');

    const matNodeById = new Map((mat.nodes || []).map((n) => [n.nodeId, n]));
    const flows = Array.isArray(mat.flows) ? mat.flows : [];
    const now = Date.now();
    const demoActive = now < state.demoSparkUntil;

    const freshFlows = flows.filter((f) => {
      if (f.status === 'running') {
        const upd = f.updated_at || f.updatedAt || f.startedAt || f.started_at || '';
        const tUpd = upd ? Date.parse(upd) : 0;
        return !tUpd || (now - tUpd) <= 15000;
      }
      const t = f.finishedAt ? Date.parse(f.finishedAt) : (f.finished_at ? Date.parse(f.finished_at) : 0);
      return Number.isFinite(t) && t > 0 && (now - t) <= 3000;
    });

    // === Luồng swarm thật: máy nào / model nào đang thực sự phục vụ request ===
    const TRAFFIC_TTL_MS = 35000;
    const normKey = (v) => String(v || '').toLowerCase().trim();
    const trafficTargets = [];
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
      const svcText = [svc && svc.detail, svc && svc.activeModel, svc && svc.model, svc && svc.label]
        .filter(Boolean).join(' ').toLowerCase();
      let best = null;
      for (const t of trafficTargets) {
        if (t.nodeId !== nodeId) continue;
        const engineHit = Boolean(t.engine && svcId && (svcId === t.engine || svcId.includes(t.engine) || t.engine.includes(svcId)));
        const modelHit = Boolean(t.model && svcText && svcText.includes(t.model));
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
    const buildFallbackServices = (n, matN, loadedModels, installedModels, activeLlmName, hasRunningLlm) => {
      if (Array.isArray(matN?.aiServices) && matN.aiServices.length > 0) {
        const merged = matN.aiServices.slice();
        const engMetaMerge = {
          splash: { id: 'splash-ai', label: 'Splash', icon: '🌊' },
          omlx: { id: 'omlx-ai', label: 'oMLX', icon: '🍏' },
          lmstudio: { id: 'lmstudio-ai', label: 'LM Studio', icon: '🧪' }
        };
        for (const de of (Array.isArray(n.detected_engines) ? n.detected_engines : [])) {
          const meta = de && engMetaMerge[String(de.type || '').toLowerCase()];
          if (!meta || !(de.installed || de.running) || merged.some((s) => s && s.id === meta.id)) continue;
          const isRun = Boolean(de.running && Array.isArray(de.active_models) && de.active_models.length > 0);
          const squatted = de.port_squatted_by ? `SQUATTED:${de.port_squatted_by}` : '';
          const stText = squatted || String(de.status || '').toUpperCase() || (de.running ? (isRun ? 'RUNNING' : 'IDLE') : 'STOPPED');
          const modelTxt = isRun ? de.active_models[0] : (de.installed_models?.[0] || `:${de.port || ''}`);
          const agentTag = (n.agentless || de.agentless) ? ' • Agentless' : '';
          const activeSlots = Number(de.active_slots) || 0;
          merged.unshift({
            id: meta.id,
            kind: 'local',
            label: `${meta.label} (${stText})`,
            icon: meta.icon,
            detail: `${modelTxt} • ${activeSlots}/${Number(de.max_concurrency) || 1} slots${agentTag}`,
            status: squatted || stText === 'STALE' ? 'stopped' : (de.running ? (isRun ? 'active' : 'configured') : 'stopped'),
            active: !squatted && isRun,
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
        splash: { id: 'splash-ai', label: 'Splash', icon: '🌊' },
        omlx: { id: 'omlx-ai', label: 'oMLX', icon: '🍏' },
        lmstudio: { id: 'lmstudio-ai', label: 'LM Studio', icon: '🧪' }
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
        const flowRun = freshFlows.some((f) => f.status === 'running' && (f.toNodeId === n.nodeId || f.fromNodeId === n.nodeId) && (String(f.engine || '').toLowerCase() === meta.key || String(f.engine || '').toLowerCase() === meta.id));
        const trulyActive = Boolean(!squatted && de.running && (activeSlots > 0 || flowRun));
        out.push({
          id: meta.id,
          kind: 'local',
          label: `${meta.label} (${trulyActive ? 'BUSY' : (stLabel === 'STALE' ? 'STALE' : (de.running ? 'IDLE' : 'STOPPED'))})`,
          icon: meta.icon,
          detail: `${modelTxt} • ${activeSlots}/${Number(de.max_concurrency) || 1} slots${agentTag}`,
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

    const MACHINE_BLOCK_GAP = 56;
    const totalStackH = machinePrepared.reduce((acc, item) => acc + item.blockHeight, 0) + Math.max(0, machinePrepared.length - 1) * MACHINE_BLOCK_GAP;
    const dynamicWorldH = Math.max(WORLD_H, totalStackH + 160);
    let cursorY = machinePrepared.length === 1 ? Math.max(110, 380 - machinePrepared[0].blockHeight / 2) : Math.max(48, Math.round((dynamicWorldH - totalStackH) / 2));

    machinePrepared.forEach(({ n, matN, loadedModels, installedModels, activeLlmName, hasRunningLlm, services, blockHeight }) => {
      const mFlows = n.online ? freshFlows.filter((f) => f.fromNodeId === n.nodeId || f.toNodeId === n.nodeId) : [];
      const isCtrlActive = Boolean(n.online) && mFlows.some((f) => f.status === 'running' && (f.actionType === 'remote-control' || f.actionType === 'send-file'));
      const isServingTraffic = Boolean(n.online) && servingNodeIds.has(n.nodeId);
      const isAnyActive = Boolean(n.online) && (isServingTraffic || mFlows.some((f) => f.status === 'running') || hasRunningLlm || services.some((s) => s.status === 'active') || demoActive);

      const plat = String(n.platform || '').toLowerCase();
      const iconKind = plat === 'android' || n.deviceType === 'mobile' ? 'android' : (plat === 'linux' ? 'linux' : 'desktop');
      const iconCls = plat === 'android' || n.deviceType === 'mobile'
        ? 'topo-icon-android'
        : (plat === 'linux' ? 'topo-icon-linux' : (plat === 'darwin' ? 'topo-icon-mac' : 'topo-icon-win'));

      const mTopoId = `node-${n.nodeId}`;
      const my = Math.round(cursorY + (blockHeight - 56) / 2);
      const mx = 960;
      const blockTopY = cursorY;
      cursorY += blockHeight + MACHINE_BLOCK_GAP;

      const gpusList = Array.isArray(n.gpu?.gpus) ? n.gpu.gpus : [];
      const gpuCount = Number(n.gpu?.count) || (gpusList.length > 0 ? gpusList.length : (n.gpu?.vramGb > 0 ? 1 : 0));
      const perGpuNote = gpusList.length > 1
        ? ` [${gpusList.map((g) => `#${g.index ?? 0} ${g.name} ${g.vramGb || 0}GB`).join(' + ')}]`
        : '';
      const gpuLabel = `${gpuCount > 1 ? `${gpuCount}× VGA • ` : ''}${n.gpu?.name || 'CPU'}${n.gpu?.vramGb ? ` (${n.gpu.vramGb}GB VRAM)` : ''}${perGpuNote}`;
      const configuredSummary = services.length > 0
        ? `${services.filter((s) => s.status === 'active').length > 0 ? '⚡ ' : '✅ '}${services.slice(0, 3).map((s) => s.label).join(' • ')}${services.length > 3 ? ` +${services.length - 3}` : ''}`
        : `${gpuCount > 1 ? `${gpuCount}× VGA • ` : ''}${n.gpu?.name || 'CPU'}${n.gpu?.vramGb ? ` • ${n.gpu.vramGb}GB` : ''}`;

      const strataActiveName = (n.strata?.available && (n.preferredLocalEngine === 'strata' || matN?.activeEngine === 'strata'))
        ? (n.strata?.activeModel || matN?.strataModels?.[0] || 'Strata AI')
        : '';
      const magnitudeActiveName = (n.magnitude?.available && (n.preferredLocalEngine === 'magnitude' || matN?.activeEngine === 'magnitude'))
        ? (n.magnitude?.activeModel || 'Magnitude AI')
        : '';
      // Model thật đang phục vụ request (ưu tiên hơn model "đang nạp sẵn" của engine khác)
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

      const displayTitle = n.display_name || matN?.display_name || n.nodeName;
      nodes.push({
        id: mTopoId,
        kind: 'machine',
        nodeId: n.nodeId,
        title: `${displayTitle}${n.isSelf ? ' ★' : ''}`,
        iconKind,
        iconCls,
        subText,
        subKind: !n.online ? 'idle' : (isCtrlActive ? 'ctrl' : (isServingTraffic || hasRunningLlm || matN?.state === 'running' || services.some((s) => s.status === 'active') ? 'running' : 'idle')),
        online: Boolean(n.online),
        electric: isAnyActive,
        tone: !n.online ? 'idle' : (isCtrlActive ? 'amber' : (hasRunningLlm ? 'cyan' : 'emerald')),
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
            services.length > 0 ? `AI & Phần mềm (${services.length}): ${services.map((s) => `${s.label}${s.status === 'active' ? ' ⚡' : ' ✓'}`).join(', ')}` : ''
          ].filter(Boolean).join(' • ')
        }
      });

      // Connect Hub <-> Machine
      const directHubFlow = mFlows.find((f) => (f.fromNodeId === hubRaw.nodeId && f.toNodeId === n.nodeId) || (f.fromNodeId === n.nodeId && f.toNodeId === hubRaw.nodeId));
      edges.push({
        id: `edge-hub-${n.nodeId}`,
        from: hubId,
        to: mTopoId,
        electric: Boolean(directHubFlow?.status === 'running') || isServingTraffic || (demoActive && n.online),
        tone: directHubFlow ? mapActionTone(directHubFlow.actionType) : (isServingTraffic ? servingToneFor(n.nodeId) : (n.online ? 'emerald' : 'idle')),
        label: isServingTraffic ? `⚡ ${String(servingModelLabel || 'Swarm').slice(0, 26)}` : ''
      });

      // Fan out ALL configured & active AI / API / Web / Software satellites around the machine!
      const satItems = services.length > 8
        ? [
            ...services.slice(0, 7),
            {
              id: 'more',
              kind: 'software',
              label: `+${services.length - 7} công cụ khác`,
              icon: '➕',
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
        software: 'topo-icon-software'
      };
      const useTwoCols = satItems.length >= 4;
      const rowsPerCol = useTwoCols ? Math.ceil(satItems.length / 2) : satItems.length;
      let usedLegacyCliEdge = false;

      satItems.forEach((svc, sIdx) => {
        const satKind = svc.kind === 'local' ? 'llm' : ((svc.kind === 'api' || svc.kind === 'api-shared') ? 'api' : (svc.kind === 'web' ? 'web' : (svc.kind === 'cli' ? 'cli' : 'software')));
        const satId = `sat-${n.nodeId}-${svc.id}`;
        const satTone = satKind === 'llm' ? 'cyan' : (satKind === 'api' ? 'purple' : (satKind === 'web' ? 'cyan' : (satKind === 'cli' ? 'amber' : 'emerald')));
        const colIdx = useTwoCols ? Math.floor(sIdx / rowsPerCol) : 0;
        const rowIdx = useTwoCols ? (sIdx % rowsPerCol) : sIdx;
        const satY = blockTopY + rowIdx * 92;

        const isSvcActive = Boolean(n.online) && svc.status === 'active';
        const isSvcStarting = Boolean(n.online) && svc.status === 'starting';
        const isSvcStopped = !n.online || svc.status === 'stopped' || svc.status === 'offline';
        const isSvcCooldown = Boolean(n.online) && svc.status === 'cooldown';
        const isSvcNoSignal = Boolean(n.online) && svc.signalHealth?.status === 'no-signal';
        const isSvcDegraded = Boolean(n.online) && svc.signalHealth?.status === 'degraded';
        const servingTarget = n.online ? findServingTarget(n.nodeId, svc) : null;
        const isServing = Boolean(servingTarget);
        const satElectric = Boolean(n.online) && (isSvcActive || isServing || demoActive);
        const statusPrefix = !n.online
          ? '⚪ Máy tắt'
          : isSvcNoSignal
          ? '🔴 Mất tín hiệu'
          : (isServing
              ? '⚡ Đang phục vụ'
              : (isSvcActive
                  ? '⚡ Đang dùng'
                  : (isSvcStarting ? '⏳ Đang nạp model' : (isSvcStopped ? '⏸️ Đã dừng' : (isSvcCooldown ? '⏳ Cooldown' : '✅ Đã cấu hình')))));
        const satSub = svc.detail ? `${statusPrefix} • ${svc.detail}` : statusPrefix;

        nodes.push({
          id: satId,
          kind: satKind,
          nodeId: n.nodeId,
          title: `${svc.icon ? `${svc.icon} ` : ''}${svc.label}`,
          iconKind: satKind,
          iconCls: SAT_ICON_CLS[satKind] || 'topo-icon-software',
          subText: satSub,
          subKind: isSvcNoSignal ? 'err' : ((isServing || isSvcActive) ? 'running' : ((isSvcCooldown || isSvcStarting) ? 'ctrl' : 'configured')),
          online: Boolean(n.online),
          configured: true,
          electric: satElectric,
          tone: satTone,
          defaultX: 1480 + colIdx * 300,
          defaultY: satY,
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
            detail: `${svc.label} trên ${n.nodeName}: ${statusPrefix}${svc.detail ? ` (${svc.detail})` : ''}`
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

    const dx = (x2 - x1) * 0.48;
    const cp1x = x1 + dx;
    const cp1y = y1 - curveOffset;
    const cp2x = x2 - dx;
    const cp2y = y2 - curveOffset;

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
    const defs = document.createElementNS(SVG_NS, 'defs');
    defs.innerHTML =
      '<linearGradient id="grad-terran-armor" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0%" stop-color="#60a5fa"/><stop offset="55%" stop-color="#2563eb"/><stop offset="100%" stop-color="#1e3a8a"/>' +
      '</linearGradient>' +
      '<linearGradient id="grad-zerg-chitin" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0%" stop-color="#c084fc"/><stop offset="50%" stop-color="#7e22ce"/><stop offset="100%" stop-color="#4c1d95"/>' +
      '</linearGradient>' +
      '<linearGradient id="grad-marine-armor" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0%" stop-color="#3b82f6"/><stop offset="55%" stop-color="#1d4ed8"/><stop offset="100%" stop-color="#172554"/>' +
      '</linearGradient>' +
      '<linearGradient id="grad-ork-skin" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0%" stop-color="#84cc16"/><stop offset="60%" stop-color="#4d7c0f"/><stop offset="100%" stop-color="#365314"/>' +
      '</linearGradient>' +
      '<radialGradient id="grad-fire-blast">' +
        '<stop offset="0%" stop-color="#ffffff"/><stop offset="35%" stop-color="#fde047"/><stop offset="70%" stop-color="#f97316"/><stop offset="100%" stop-color="rgba(220,38,38,0)"/>' +
      '</radialGradient>' +
      '<radialGradient id="grad-acid-blast">' +
        '<stop offset="0%" stop-color="#ffffff"/><stop offset="40%" stop-color="#d9f99d"/><stop offset="75%" stop-color="#65a30d"/><stop offset="100%" stop-color="rgba(132,204,22,0)"/>' +
      '</radialGradient>';
    return defs;
  }

  function buildBattleUnitSvg(SVG_NS, unitType) {
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'topo-battle-unit');
    let markup = '';
    if (unitType === 'terran') {
      // Terran CMC-300 Marine: powered boots, backpack, curved blue shoulder pauldrons, cyan visor, C-14 Gauss Rifle + starburst muzzle flash
      markup =
        '<ellipse cx="0" cy="18" rx="14" ry="4" fill="rgba(2,6,23,0.45)"/>' +
        '<rect x="-13" y="-6" width="6" height="14" rx="2" fill="#334155" stroke="#94a3b8" stroke-width="0.9"/>' +
        '<rect x="-9" y="8" width="6" height="9" rx="2" fill="#1e3a8a" stroke="#60a5fa" stroke-width="0.9"/>' +
        '<rect x="-1" y="8" width="6" height="9" rx="2" fill="#1d4ed8" stroke="#93c5fd" stroke-width="0.9"/>' +
        '<rect x="-10" y="-7" width="16" height="16" rx="4" fill="url(#grad-terran-armor)" stroke="#93c5fd" stroke-width="1.1"/>' +
        '<ellipse cx="-7" cy="-5" rx="7.5" ry="6" fill="url(#grad-terran-armor)" stroke="#bae6fd" stroke-width="1.2"/>' +
        '<path d="M-11,-7 Q-7,-10 -3,-7" fill="none" stroke="#e0f2fe" stroke-width="1" opacity="0.8"/>' +
        '<rect x="-5" y="-17" width="11" height="11" rx="4.5" fill="url(#grad-terran-armor)" stroke="#dbeafe" stroke-width="1.1"/>' +
        '<rect x="0" y="-14" width="6.5" height="4" rx="1.5" fill="#22d3ee" stroke="#ecfeff" stroke-width="0.7"/>' +
        '<rect x="1" y="-1" width="21" height="5" rx="1.5" fill="#475569" stroke="#cbd5e1" stroke-width="0.9"/>' +
        '<rect x="6" y="4" width="5" height="3.5" rx="1" fill="#1e293b"/>' +
        '<line x1="5" y1="1.5" x2="18" y2="1.5" stroke="#38bdf8" stroke-width="1"/>' +
        '<polygon class="topo-muzzle-flash" points="22,-1 27,-6 25,0 32,1 25,3 27,8 22,3 23,1" fill="#fde047" style="color:#facc15;"/>';
    } else if (unitType === 'zerg') {
      // Zerg Hydralisk: segmented serpentine coil, spiked crest hood, twin scythe talons, glowing amber eyes & acid maw
      markup =
        '<ellipse cx="0" cy="18" rx="15" ry="4" fill="rgba(2,6,23,0.45)"/>' +
        '<path d="M-16,12 C-12,17 -2,18 4,11 C-2,8 -10,9 -14,3 Z" fill="url(#grad-zerg-chitin)" stroke="#d8b4fe" stroke-width="0.9"/>' +
        '<path d="M-11,9 C-14,-4 -3,-17 10,-12 C16,-9 15,-2 8,3 C10,8 4,13 -6,11 Z" fill="url(#grad-zerg-chitin)" stroke="#e879f9" stroke-width="1.1"/>' +
        '<path d="M-10,-8 L-16,-14 L-6,-11 L-9,-18 L-1,-12 L4,-19 L7,-11" fill="#a855f7" stroke="#f0abfc" stroke-width="0.8"/>' +
        '<path d="M4,2 L17,-4 L11,3 L19,7 L7,8 Z" fill="#d9f99d" stroke="#65a30d" stroke-width="0.9"/>' +
        '<circle cx="7" cy="-6" r="2" fill="#facc15"/><circle cx="10" cy="-3" r="1.4" fill="#a3e635"/>' +
        '<circle class="topo-muzzle-flash" cx="17" cy="-1" r="4" fill="#bef264" style="color:#84cc16;"/>';
    } else if (unitType === 'zergling') {
      // Fast Charging Zergling: hunched predator, twin wing-spikes, rapid claws
      markup =
        '<ellipse cx="0" cy="11" rx="11" ry="3" fill="rgba(2,6,23,0.4)"/>' +
        '<path d="M-11,4 Q-4,-9 7,-5 Q12,-1 7,5 Q-2,7 -11,4 Z" fill="url(#grad-zerg-chitin)" stroke="#e879f9" stroke-width="1"/>' +
        '<path d="M-4,-5 L-11,-13 L0,-8 M1,-5 L-3,-14 L5,-6" fill="#c084fc" stroke="#f5d0fe" stroke-width="0.8"/>' +
        '<path d="M7,1 L14,-2 L9,5" fill="none" stroke="#bef264" stroke-width="1.6" stroke-linecap="round"/>' +
        '<circle cx="7" cy="-3" r="1.5" fill="#fde047"/>';
    } else if (unitType === 'marine') {
      // Warhammer 40K Space Marine (Ultramarine): heavy greaves, power pack, giant gold-trimmed shoulder pauldrons, Aquila crest, crimson eyes, Bolter + huge fiery flash
      markup =
        '<ellipse cx="0" cy="19" rx="15" ry="4" fill="rgba(2,6,23,0.48)"/>' +
        '<rect x="-15" y="-11" width="7" height="16" rx="2" fill="#1e3a8a" stroke="#fbbf24" stroke-width="1"/>' +
        '<circle cx="-13" cy="-12" r="2.2" fill="#64748b"/>' +
        '<rect x="-9" y="8" width="6.5" height="10" rx="2" fill="#1e40af" stroke="#fbbf24" stroke-width="1"/>' +
        '<rect x="0" y="8" width="6.5" height="10" rx="2" fill="#1d4ed8" stroke="#fbbf24" stroke-width="1"/>' +
        '<rect x="-10" y="-7" width="16" height="16" rx="3" fill="url(#grad-marine-armor)" stroke="#f59e0b" stroke-width="1.2"/>' +
        '<path d="M-5,-2 L-1,1 L3,-2 L-1,2 Z" fill="#fbbf24" stroke="#fde68a" stroke-width="0.8"/>' +
        '<path d="M-14,-8 Q-8,-14 -1,-8 L-2,1 L-13,1 Z" fill="url(#grad-marine-armor)" stroke="#fbbf24" stroke-width="1.5"/>' +
        '<rect x="-5" y="-18" width="11" height="11" rx="3" fill="url(#grad-marine-armor)" stroke="#93c5fd" stroke-width="1.1"/>' +
        '<polygon points="0,-14 5,-13 0,-11.5" fill="#ef4444" stroke="#fecaca" stroke-width="0.4"/>' +
        '<rect x="1" y="-2" width="21" height="6.5" rx="1.2" fill="#111827" stroke="#fbbf24" stroke-width="1"/>' +
        '<rect x="7" y="4.5" width="5" height="4" rx="1" fill="#374151" stroke="#9ca3af" stroke-width="0.6"/>' +
        '<polygon class="topo-muzzle-flash" points="22,-1 29,-8 26,0 35,1 26,3 29,9 22,4 24,1" fill="#fb923c" stroke="#fef08a" stroke-width="0.7" style="color:#f97316;"/>';
    } else if (unitType === 'ork') {
      // Warhammer 40K Ork Shoota Boy: hulking green brute, bolted iron shoulder, horned helm, tusks, red eyes, oversized Shoota gun + Dakka flash
      markup =
        '<ellipse cx="0" cy="19" rx="16" ry="4" fill="rgba(2,6,23,0.48)"/>' +
        '<rect x="-9" y="8" width="7" height="10" rx="2" fill="#3f6212" stroke="#1c1917" stroke-width="1"/>' +
        '<rect x="0" y="8" width="7" height="10" rx="2" fill="#365314" stroke="#1c1917" stroke-width="1"/>' +
        '<rect x="-11" y="-6" width="18" height="15" rx="4" fill="url(#grad-ork-skin)" stroke="#a3e635" stroke-width="1"/>' +
        '<path d="M-12,-7 L-2,-9 L-3,1 L-13,0 Z" fill="#44403c" stroke="#ef4444" stroke-width="1.2"/>' +
        '<rect x="-6" y="-17" width="12" height="11" rx="3" fill="url(#grad-ork-skin)" stroke="#bef264" stroke-width="1"/>' +
        '<path d="M-6,-14 L4,-14 L3,-18 L-5,-18 Z" fill="#57534e" stroke="#a8a29e" stroke-width="0.8"/>' +
        '<path d="M-5,-17 L-10,-23 L-2,-17 M2,-17 L8,-23 L5,-17" fill="#e7e5e4"/>' +
        '<circle cx="2" cy="-12" r="1.8" fill="#ef4444"/>' +
        '<polygon points="3,-7 6,-10 5,-6" fill="#fef3c7"/><polygon points="-1,-7 2,-10 1,-6" fill="#fef3c7"/>' +
        '<rect x="2" y="-2" width="21" height="6" rx="1" fill="#292524" stroke="#f97316" stroke-width="1"/>' +
        '<rect x="10" y="4" width="4" height="5" rx="0.8" fill="#78350f"/>' +
        '<polygon class="topo-muzzle-flash" points="23,-1 30,-7 26,0 34,1 26,3 29,8 23,3" fill="#facc15" stroke="#ef4444" stroke-width="0.7" style="color:#f59e0b;"/>';
    } else {
      // Charging Ork Choppa Boy (berserker raising jagged steel Choppa axe)
      markup =
        '<ellipse cx="0" cy="13" rx="11" ry="3" fill="rgba(2,6,23,0.4)"/>' +
        '<rect x="-8" y="-4" width="13" height="13" rx="3" fill="url(#grad-ork-skin)" stroke="#a3e635" stroke-width="1"/>' +
        '<rect x="-4" y="-12" width="9" height="8" rx="2.5" fill="url(#grad-ork-skin)" stroke="#bef264" stroke-width="0.9"/>' +
        '<circle cx="2" cy="-8" r="1.5" fill="#ef4444"/>' +
        '<polygon points="3,-4 6,-7 5,-3" fill="#fef3c7"/>' +
        '<path d="M3,-3 L12,-14 L16,-9 L10,-3 Z" fill="#94a3b8" stroke="#f8fafc" stroke-width="0.8"/>' +
        '<rect x="0" y="-4" width="4" height="6" rx="1" fill="#78350f" transform="rotate(30 2 -1)"/>';
    }
    g.innerHTML = markup;
    return g;
  }

  function syncThemeUi() {
    const meta = THEME_META[state.theme] || THEME_META.electric;
    const stage = document.getElementById('topo-stage');
    if (stage) stage.dataset.topoTheme = state.theme;
    document.querySelectorAll('[data-topo-theme-pick]').forEach((pill) => {
      const active = pill.getAttribute('data-topo-theme-pick') === state.theme;
      pill.classList.toggle('active', active);
      pill.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const themeBtn = document.getElementById('btn-topo-theme');
    if (themeBtn) {
      themeBtn.textContent = meta.btn;
      themeBtn.setAttribute('data-theme-mode', state.theme);
    }
    const sparkBtn = document.getElementById('btn-topo-spark');
    if (sparkBtn) sparkBtn.textContent = meta.sparkBtn;
  }

  function setStageHeight(px, persist = false) {
    const stage = document.getElementById('topo-stage');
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
      const saved = Number(localStorage.getItem(STORAGE_HEIGHT_KEY) || 0);
      if (Number.isFinite(saved) && saved >= MIN_STAGE_H && saved <= MAX_STAGE_H) {
        setStageHeight(saved, false);
      }
    } catch {}
  }

  function bindResizeHandle() {
    const handle = document.getElementById('topo-resize-handle');
    const stage = document.getElementById('topo-stage');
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

  function positionBattleUnit(unitEl, pts, t, faceForward, offsetY = 0, scaleMul = 1, tiltDeg = 0) {
    if (!unitEl || !pts) return;
    const p = sampleCubicBezier(pts, t);
    const dir = (pts.x2 >= pts.x1 ? 1 : -1) * (faceForward ? 1 : -1);
    const sx = dir * scaleMul;
    const sy = scaleMul;
    unitEl.setAttribute(
      'transform',
      `translate(${p.x.toFixed(1)}, ${(p.y + offsetY).toFixed(1)}) scale(${sx.toFixed(2)}, ${sy.toFixed(2)}) rotate(${tiltDeg.toFixed(1)})`
    );
  }

  function buildLightningPolylinePoints(pts) {
    const steps = 11;
    const out = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const p = sampleCubicBezier(pts, t);
      if (i === 0 || i === steps) {
        out.push(`${p.x.toFixed(1)},${p.y.toFixed(1)}`);
      } else {
        const amp = 7.5;
        const jx = (Math.random() - 0.5) * amp * 2;
        const jy = (Math.random() - 0.5) * amp * 2;
        out.push(`${(p.x + jx).toFixed(1)},${(p.y + jy).toFixed(1)}`);
      }
    }
    return out.join(' ');
  }

  function syncEdgePositions() {
    const nodeMap = new Map(state.nodes.map((n) => [n.id, n]));
    for (const edge of state.edges) {
      const fromN = nodeMap.get(edge.from);
      const toN = nodeMap.get(edge.to);
      const rec = state.edgeEls.get(edge.id);
      if (!fromN || !toN || !rec) continue;
      const pts = computeBezierPoints(fromN, toN, edge.curveOffset || 0);
      rec.pts = pts;
      rec.unitScale = Math.max(0.76, Math.min(1.16, Math.hypot(pts.x2 - pts.x1, pts.y2 - pts.y1) / 240));
      if (rec.idlePath) rec.idlePath.setAttribute('d', pts.d);
      if (rec.glowPath) rec.glowPath.setAttribute('d', pts.d);
      if (rec.corePath) rec.corePath.setAttribute('d', pts.d);
      // Tia sét + quả cầu phải bám theo nút khi kéo thả, nếu không sẽ bị tách rời khỏi nút
      if (rec.boltEl) rec.boltEl.setAttribute('points', buildLightningPolylinePoints(pts));
      if (rec.orb1) {
        const o1 = sampleCubicBezier(pts, 0.18);
        rec.orb1.setAttribute('cx', o1.x.toFixed(1));
        rec.orb1.setAttribute('cy', o1.y.toFixed(1));
      }
      if (rec.orb2) {
        const o2 = sampleCubicBezier(pts, 0.62);
        rec.orb2.setAttribute('cx', o2.x.toFixed(1));
        rec.orb2.setAttribute('cy', o2.y.toFixed(1));
      }
      if (rec.unitA) positionBattleUnit(rec.unitA, pts, 0.13, true, 0, rec.unitScale, 0);
      if (rec.unitB) positionBattleUnit(rec.unitB, pts, 0.87, false, 0, rec.unitScale, 0);
      if (rec.impactA) {
        const pA = sampleCubicBezier(pts, 0.16);
        rec.impactA.setAttribute('cx', pA.x.toFixed(1));
        rec.impactA.setAttribute('cy', pA.y.toFixed(1));
      }
      if (rec.impactB) {
        const pB = sampleCubicBezier(pts, 0.84);
        rec.impactB.setAttribute('cx', pB.x.toFixed(1));
        rec.impactB.setAttribute('cy', pB.y.toFixed(1));
      }
      if (rec.labelEl) {
        rec.labelEl.style.left = `${pts.midX.toFixed(1)}px`;
        rec.labelEl.style.top = `${pts.midY.toFixed(1)}px`;
      }
    }
  }

  function renderDOM() {
    const svgEl = document.getElementById('topo-svg');
    const nodesLayer = document.getElementById('topo-nodes-layer');
    const summaryPill = document.getElementById('topo-live-pill');
    if (!svgEl || !nodesLayer) return;

    syncThemeUi();
    const themeMeta = THEME_META[state.theme] || THEME_META.electric;
    const electricEdgesCount = state.edges.filter((e) => e.electric).length;
    if (summaryPill) {
      const demo = Date.now() < state.demoSparkUntil;
      summaryPill.textContent = demo
        ? themeMeta.demoPill
        : electricEdgesCount > 0
        ? themeMeta.activePill(electricEdgesCount)
        : '🟢 Sẵn sàng • Kéo thả & Zoom';
      summaryPill.className = `pill ${electricEdgesCount > 0 || demo ? 'pill-busy' : 'pill-ok'}`;
    }

    // Rebuild SVG edges cleanly (each edge wrapped in .topo-edge-group for focus/dim highlighting)
    svgEl.style.overflow = 'visible';
    svgEl.innerHTML = '';
    nodesLayer.innerHTML = '';
    state.nodeEls.clear();
    state.edgeEls.clear();

    const SVG_NS = 'http://www.w3.org/2000/svg';
    svgEl.appendChild(buildSvgDefs(SVG_NS));
    const nodeMap = new Map(state.nodes.map((n) => [n.id, n]));
    const isBattleTheme = state.theme === 'starcraft' || state.theme === 'warhammer';

    for (const edge of state.edges) {
      const fromN = nodeMap.get(edge.from);
      const toN = nodeMap.get(edge.to);
      if (!fromN || !toN) continue;
      const edgeGroup = document.createElementNS(SVG_NS, 'g');
      edgeGroup.setAttribute('class', 'topo-edge-group');
      edgeGroup.setAttribute('data-edge-id', edge.id);
      edgeGroup.setAttribute('data-from', edge.from);
      edgeGroup.setAttribute('data-to', edge.to);
      svgEl.appendChild(edgeGroup);
      const pts = computeBezierPoints(fromN, toN, edge.curveOffset || 0);
      const color = TONE_HEX[edge.tone] || TONE_HEX.blue;
      const edgeLen = Math.hypot(pts.x2 - pts.x1, pts.y2 - pts.y1);
      const unitScale = Math.max(0.76, Math.min(1.16, edgeLen / 240));
      let phaseSeed = 0;
      for (let c = 0; c < edge.id.length; c += 1) {
        phaseSeed = ((phaseSeed * 31) + edge.id.charCodeAt(c)) % 10000;
      }

      const rec = {
        edge,
        groupEl: edgeGroup,
        pts,
        unitScale,
        phaseSeed,
        idlePath: null,
        glowPath: null,
        corePath: null,
        boltEl: null,
        orb1: null,
        orb2: null,
        unitA: null,
        unitB: null,
        rusher: null,
        midBlast: null,
        shotsA: [],
        shotsB: [],
        impactA: null,
        impactB: null,
        shockA: null,
        shockB: null,
        labelEl: null
      };

      if (!edge.electric) {
        const idlePath = document.createElementNS(SVG_NS, 'path');
        idlePath.setAttribute('class', 'topo-edge-idle');
        idlePath.setAttribute('d', pts.d);
        edgeGroup.appendChild(idlePath);
        rec.idlePath = idlePath;
      } else if (isBattleTheme) {
        const lane = document.createElementNS(SVG_NS, 'path');
        lane.setAttribute('class', 'topo-battle-lane');
        lane.setAttribute('d', pts.d);
        edgeGroup.appendChild(lane);
        rec.idlePath = lane;

        const is40k = state.theme === 'warhammer';
        const unitA = buildBattleUnitSvg(SVG_NS, is40k ? 'marine' : 'terran');
        const unitB = buildBattleUnitSvg(SVG_NS, is40k ? 'ork' : 'zerg');
        positionBattleUnit(unitA, pts, 0.13, true, 0, unitScale, 0);
        positionBattleUnit(unitB, pts, 0.87, false, 0, unitScale, 0);
        edgeGroup.appendChild(unitA);
        edgeGroup.appendChild(unitB);
        rec.unitA = unitA;
        rec.unitB = unitB;

        if (edgeLen >= 165) {
          const rusher = buildBattleUnitSvg(SVG_NS, is40k ? 'ork-rusher' : 'zergling');
          positionBattleUnit(rusher, pts, 0.72, false, 0, unitScale * 0.9, 0);
          svgEl.appendChild(rusher);
          rec.rusher = rusher;

          const blastG = document.createElementNS(SVG_NS, 'g');
          blastG.style.opacity = '0';
          const blastFill = is40k ? 'url(#grad-fire-blast)' : 'url(#grad-acid-blast)';
          const blastRingCol = is40k ? '#fb923c' : '#a3e635';
          const core = document.createElementNS(SVG_NS, 'circle');
          core.setAttribute('r', '18');
          core.setAttribute('fill', blastFill);
          blastG.appendChild(core);
          const ring = document.createElementNS(SVG_NS, 'circle');
          ring.setAttribute('class', 'topo-shockwave');
          ring.setAttribute('r', '10');
          ring.setAttribute('stroke', blastRingCol);
          ring.style.color = blastRingCol;
          blastG.appendChild(ring);
          const shards = [];
          for (let k = 0; k < 5; k += 1) {
            const ang = (Math.PI * 2 * k) / 5 + 0.3;
            const sh = document.createElementNS(SVG_NS, 'line');
            sh.setAttribute('class', 'topo-spark-shard');
            sh.setAttribute('stroke', is40k ? '#fde047' : '#d9f99d');
            sh.style.color = blastRingCol;
            sh.setAttribute('x1', (Math.cos(ang) * 4).toFixed(1));
            sh.setAttribute('y1', (Math.sin(ang) * 4).toFixed(1));
            sh.setAttribute('x2', (Math.cos(ang) * 18).toFixed(1));
            sh.setAttribute('y2', (Math.sin(ang) * 18).toFixed(1));
            blastG.appendChild(sh);
            shards.push(sh);
          }
          svgEl.appendChild(blastG);
          rec.midBlast = { g: blastG, core, ring, shards };
        }

        const shotCountA = is40k ? 3 : 4;
        for (let s = 0; s < shotCountA; s += 1) {
          if (is40k) {
            const trail = document.createElementNS(SVG_NS, 'line');
            trail.setAttribute('class', 'topo-proj-bolter-trail');
            const head = document.createElementNS(SVG_NS, 'circle');
            head.setAttribute('class', 'topo-proj-bolter-core');
            head.setAttribute('r', '3.2');
            svgEl.appendChild(trail);
            svgEl.appendChild(head);
            rec.shotsA.push({ el: head, trail, offset: s / shotCountA, spread: ((s % 2) - 0.5) * 4 });
          } else {
            const line = document.createElementNS(SVG_NS, 'line');
            line.setAttribute('class', 'topo-proj-terran');
            svgEl.appendChild(line);
            rec.shotsA.push({ el: line, trail: null, offset: s / shotCountA, spread: ((s % 3) - 1) * 3.5 });
          }
        }

        const shotCountB = is40k ? 4 : 3;
        for (let s = 0; s < shotCountB; s += 1) {
          if (is40k) {
            const line = document.createElementNS(SVG_NS, 'line');
            line.setAttribute('class', 'topo-proj-ork');
            svgEl.appendChild(line);
            rec.shotsB.push({ el: line, trail: null, offset: s / shotCountB, spread: ((s % 3) - 1) * 6 });
          } else {
            const tail = document.createElementNS(SVG_NS, 'line');
            tail.setAttribute('class', 'topo-proj-acid-tail');
            const el = document.createElementNS(SVG_NS, 'circle');
            el.setAttribute('class', 'topo-proj-zerg');
            el.setAttribute('r', '4.2');
            svgEl.appendChild(tail);
            svgEl.appendChild(el);
            rec.shotsB.push({ el, trail: tail, offset: s / shotCountB, spread: ((s % 2) - 0.5) * 4 });
          }
        }

        const pA = sampleCubicBezier(pts, 0.14);
        const colA = is40k ? '#facc15' : '#a3e635';
        const impactA = document.createElementNS(SVG_NS, 'circle');
        impactA.setAttribute('class', 'topo-impact-burst');
        impactA.setAttribute('cx', pA.x.toFixed(1));
        impactA.setAttribute('cy', pA.y.toFixed(1));
        impactA.setAttribute('r', '10');
        impactA.setAttribute('fill', is40k ? 'url(#grad-fire-blast)' : 'url(#grad-acid-blast)');
        impactA.style.color = colA;
        svgEl.appendChild(impactA);
        rec.impactA = impactA;

        const shockA = document.createElementNS(SVG_NS, 'circle');
        shockA.setAttribute('class', 'topo-shockwave');
        shockA.setAttribute('cx', pA.x.toFixed(1));
        shockA.setAttribute('cy', pA.y.toFixed(1));
        shockA.setAttribute('r', '8');
        shockA.setAttribute('stroke', colA);
        shockA.style.color = colA;
        shockA.style.opacity = '0';
        svgEl.appendChild(shockA);
        rec.shockA = shockA;

        const pB = sampleCubicBezier(pts, 0.86);
        const colB = is40k ? '#fb923c' : '#fde047';
        const impactB = document.createElementNS(SVG_NS, 'circle');
        impactB.setAttribute('class', 'topo-impact-burst');
        impactB.setAttribute('cx', pB.x.toFixed(1));
        impactB.setAttribute('cy', pB.y.toFixed(1));
        impactB.setAttribute('r', '11');
        impactB.setAttribute('fill', 'url(#grad-fire-blast)');
        impactB.style.color = colB;
        svgEl.appendChild(impactB);
        rec.impactB = impactB;

        const shockB = document.createElementNS(SVG_NS, 'circle');
        shockB.setAttribute('class', 'topo-shockwave');
        shockB.setAttribute('cx', pB.x.toFixed(1));
        shockB.setAttribute('cy', pB.y.toFixed(1));
        shockB.setAttribute('r', '8');
        shockB.setAttribute('stroke', colB);
        shockB.style.color = colB;
        shockB.style.opacity = '0';
        svgEl.appendChild(shockB);
        rec.shockB = shockB;
      } else {
        const glowPath = document.createElementNS(SVG_NS, 'path');
        glowPath.setAttribute('class', 'topo-edge-glow');
        glowPath.setAttribute('stroke', color);
        glowPath.setAttribute('d', pts.d);
        edgeGroup.appendChild(glowPath);
        rec.glowPath = glowPath;

        const corePath = document.createElementNS(SVG_NS, 'path');
        corePath.setAttribute('class', 'topo-edge-core');
        corePath.setAttribute('stroke', color);
        corePath.setAttribute('d', pts.d);
        edgeGroup.appendChild(corePath);
        rec.corePath = corePath;

        const boltEl = document.createElementNS(SVG_NS, 'polyline');
        boltEl.setAttribute('class', 'topo-edge-bolt');
        boltEl.setAttribute('stroke', '#ffffff');
        boltEl.style.color = color;
        boltEl.setAttribute('points', buildLightningPolylinePoints(pts));
        edgeGroup.appendChild(boltEl);
        rec.boltEl = boltEl;

        const orb1 = document.createElementNS(SVG_NS, 'circle');
        orb1.setAttribute('class', 'topo-edge-orb');
        orb1.setAttribute('r', '4');
        orb1.setAttribute('fill', '#ffffff');
        orb1.style.color = color;
        edgeGroup.appendChild(orb1);
        rec.orb1 = orb1;

        const orb2 = document.createElementNS(SVG_NS, 'circle');
        orb2.setAttribute('class', 'topo-edge-orb');
        orb2.setAttribute('r', '3');
        orb2.setAttribute('fill', color);
        orb2.style.color = color;
        edgeGroup.appendChild(orb2);
        rec.orb2 = orb2;
      }

      if (edge.label) {
        const lbl = document.createElement('div');
        lbl.className = 'topo-edge-label';
        lbl.textContent = edge.label;
        if (edge.to) {
          lbl.dataset.topoEdgeTarget = edge.to;
          lbl.style.pointerEvents = 'auto';
          lbl.style.cursor = 'pointer';
          lbl.title = 'Bấm để xem tác vụ đang chạy trên luồng này';
        }
        lbl.style.left = `${pts.midX.toFixed(1)}px`;
        lbl.style.top = `${pts.midY.toFixed(1)}px`;
        nodesLayer.appendChild(lbl);
        rec.labelEl = lbl;
      }

      state.edgeEls.set(edge.id, rec);
    }

    // Render Node Cards
    for (const n of state.nodes) {
      const pos = getNodePos(n);
      const el = document.createElement('div');
      const sigStatus = n.meta?.signalHealth?.status || 'ok';
      el.className = [
        'topo-node',
        `topo-node-${n.kind}`,
        n.electric ? `is-electric tone-${n.tone || 'blue'}` : '',
        n.configured && !n.electric ? 'is-configured' : '',
        sigStatus === 'no-signal' ? 'is-no-signal' : (sigStatus === 'degraded' ? 'is-degraded' : ''),
        !n.online ? 'is-offline' : '',
        state.selectedNodeId === n.id ? 'is-selected' : ''
      ].filter(Boolean).join(' ');
      el.dataset.topoNodeId = n.id;
      el.style.left = `${pos.x}px`;
      el.style.top = `${pos.y}px`;

      const dotCls = sigStatus === 'no-signal' ? 'err' : (n.electric ? 'hot' : (n.online ? 'on' : ''));
      const subCls = n.subKind === 'err' ? 'is-err' : (n.subKind === 'running' ? 'is-running' : (n.subKind === 'ctrl' ? 'is-ctrl' : (n.subKind === 'configured' ? 'is-configured' : '')));
      el.innerHTML = `
        <div class="topo-node-row">
          <span class="topo-icon-badge ${esc(n.iconCls)}">${getSvgIcon(n.iconKind)}</span>
          <span class="topo-node-title" title="${esc(n.title)}">${esc(n.title)}</span>
          ${n.countBadge > 0 ? `<span class="topo-count-pill">${n.countBadge}</span>` : `<span class="topo-status-dot ${dotCls}"></span>`}
        </div>
        ${n.subText ? `<div class="topo-sub-pill ${subCls}" title="${esc(n.subText)}">${esc(n.subText)}</div>` : ''}`;

      nodesLayer.appendChild(el);
      state.nodeEls.set(n.id, el);
    }

    renderSignalBanner();
    renderInspector();
    applyTopologyFocusHighlight();
    ensureAnimationLoop();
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

  function showHoverTip(nodeId, clientX, clientY) {
    const tip = document.getElementById('topo-hover-tip');
    const stage = document.getElementById('topo-stage');
    if (!tip || !stage) return;
    const node = state.nodes.find((n) => n.id === nodeId);
    if (!node) {
      state.hoverTip = null;
      tip.classList.add('hidden');
      return;
    }
    state.hoverTip = { nodeId, clientX, clientY };
    tip.innerHTML = buildTelemetryHoverHtml(node);
    tip.classList.remove('hidden');
    positionHoverTip(tip, stage, clientX, clientY);
  }

  function hideHoverTip() {
    state.hoverTip = null;
    const tip = document.getElementById('topo-hover-tip');
    if (tip) tip.classList.add('hidden');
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
    return r.width > 80 && r.height > 60;
  }

  function ensureAnimationLoop() {
    const hasElectric = state.edges.some((e) => e.electric);
    if (!hasElectric || !topologyOnScreen()) {
      if (state.rafId) {
        cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
      return;
    }
    if (state.rafId) return;

    const tick = (now) => {
      const stillElectric = state.edges.some((e) => e.electric);
      if ((now - state.lastVisibleCheck) > 500) {
        state.lastVisibleCheck = now;
        state.onScreen = topologyOnScreen();
      }
      if (!state.onScreen || !stillElectric) {
        state.rafId = null;
        return;
      }

      if (Date.now() >= state.demoSparkUntil && state.demoSparkUntil > 0) {
        state.demoSparkUntil = 0;
        state.rafId = null;
        refreshGraphFromState();
        setTimeout(() => { try { ensureAnimationLoop(); } catch {} }, 40);
        return;
      }

      const refreshBolt = (now - state.lastBoltTick) > 85;
      if (refreshBolt) state.lastBoltTick = now;
      const tBase = (now % 1350) / 1350;
      const isBattleTheme = state.theme === 'starcraft' || state.theme === 'warhammer';

      for (const rec of state.edgeEls.values()) {
        if (!rec.edge.electric || !rec.pts) continue;
        if (isBattleTheme) {
          const seed = rec.phaseSeed || 0;
          const localTime = now + seed * 3.7;
          const phase = localTime / 420;
          const unitScale = rec.unitScale || 1;

          // Dynamic strafe / kite + recoil for Unit A (Terran Marine / Space Marine)
          const tA = 0.13 + Math.sin(phase) * 0.042;
          const firePulseA = Math.max(0, Math.sin(localTime / 65));
          const bobA = Math.sin(phase * 2.1) * 3.5;
          const tiltA = -firePulseA * 4.5;
          if (rec.unitA) {
            positionBattleUnit(rec.unitA, rec.pts, tA, true, bobA, unitScale, tiltA);
            const flashA = rec.unitA.querySelector('.topo-muzzle-flash');
            if (flashA) {
              flashA.style.opacity = firePulseA > 0.35 ? '0.98' : '0.15';
              flashA.setAttribute('transform', `scale(${(0.75 + firePulseA * 0.65).toFixed(2)})`);
            }
          }

          // Dynamic weave / recoil for Unit B (Zerg Hydralisk / Ork Shoota Boy)
          const tB = 0.87 - Math.cos(phase * 1.15) * 0.04;
          const firePulseB = Math.max(0, Math.sin(localTime / 78 + 1.2));
          const bobB = Math.cos(phase * 1.9) * 4;
          const tiltB = -firePulseB * 5;
          if (rec.unitB) {
            positionBattleUnit(rec.unitB, rec.pts, tB, false, bobB, unitScale, tiltB);
            const flashB = rec.unitB.querySelector('.topo-muzzle-flash');
            if (flashB) {
              flashB.style.opacity = firePulseB > 0.3 ? '0.96' : '0.2';
              flashB.setAttribute('transform', `scale(${(0.7 + firePulseB * 0.6).toFixed(2)})`);
            }
          }

          // Charging Zergling / Ork Choppa Boy mid-lane dash & explosive kill
          const rushCycle = ((localTime % 2500) / 2500);
          if (rec.rusher && rec.midBlast) {
            const killT = 0.34;
            if (rushCycle < 0.68) {
              const pRush = rushCycle / 0.68;
              const tr = 0.82 - pRush * (0.82 - killT);
              const leapY = -Math.abs(Math.sin(pRush * Math.PI * 5)) * 8;
              rec.rusher.style.opacity = '1';
              positionBattleUnit(rec.rusher, rec.pts, tr, false, leapY, unitScale * 0.9, -6);
              rec.midBlast.g.style.opacity = '0';
            } else if (rushCycle < 0.92) {
              const bProg = (rushCycle - 0.68) / 0.24;
              rec.rusher.style.opacity = '0';
              const blastPos = sampleCubicBezier(rec.pts, killT);
              rec.midBlast.g.setAttribute('transform', `translate(${blastPos.x.toFixed(1)}, ${blastPos.y.toFixed(1)})`);
              rec.midBlast.g.style.opacity = String((1 - bProg * 0.85).toFixed(2));
              rec.midBlast.core.setAttribute('r', (10 + bProg * 18).toFixed(1));
              rec.midBlast.ring.setAttribute('r', (8 + bProg * 28).toFixed(1));
              rec.midBlast.ring.style.opacity = String((1 - bProg).toFixed(2));
              const shardScale = (0.6 + bProg * 1.1).toFixed(2);
              for (const sh of rec.midBlast.shards) {
                sh.setAttribute('transform', `scale(${shardScale})`);
              }
            } else {
              rec.rusher.style.opacity = '0';
              rec.midBlast.g.style.opacity = '0';
            }
          }

          const tBattleA = (localTime % 980) / 980;
          const tBattleB = (localTime % 1260) / 1260;

          let hitB = 0;
          let hitProgB = 0;
          for (const s of rec.shotsA) {
            const pNorm = (tBattleA + s.offset) % 1;
            const t = (tA + 0.04) + pNorm * Math.max(0.15, (tB - tA - 0.06));
            const pos = sampleCubicBezier(rec.pts, t);
            const tan = sampleCubicBezierTangent(rec.pts, t);
            const len = Math.max(1, Math.hypot(tan.dx, tan.dy));
            const nx = (-tan.dy / len) * (s.spread || 0);
            const ny = (tan.dx / len) * (s.spread || 0);
            const px = pos.x + nx;
            const py = pos.y + ny;
            if (s.el.tagName === 'circle') {
              const ux = (tan.dx / len) * 14;
              const uy = (tan.dy / len) * 14;
              s.el.setAttribute('cx', px.toFixed(1));
              s.el.setAttribute('cy', py.toFixed(1));
              if (s.trail) {
                s.trail.setAttribute('x1', (px - ux).toFixed(1));
                s.trail.setAttribute('y1', (py - uy).toFixed(1));
                s.trail.setAttribute('x2', px.toFixed(1));
                s.trail.setAttribute('y2', py.toFixed(1));
              }
            } else {
              const ux = (tan.dx / len) * 16;
              const uy = (tan.dy / len) * 16;
              s.el.setAttribute('x1', (px - ux * 0.5).toFixed(1));
              s.el.setAttribute('y1', (py - uy * 0.5).toFixed(1));
              s.el.setAttribute('x2', (px + ux * 0.5).toFixed(1));
              s.el.setAttribute('y2', (py + uy * 0.5).toFixed(1));
            }
            if (pNorm > 0.85) {
              hitB = 0.95;
              hitProgB = (pNorm - 0.85) / 0.15;
            }
          }

          let hitA = 0;
          let hitProgA = 0;
          for (const s of rec.shotsB) {
            const pNorm = (tBattleB + s.offset) % 1;
            const t = (tB - 0.04) - pNorm * Math.max(0.15, (tB - tA - 0.06));
            const pos = sampleCubicBezier(rec.pts, t);
            const tan = sampleCubicBezierTangent(rec.pts, t);
            const len = Math.max(1, Math.hypot(tan.dx, tan.dy));
            const nx = (-tan.dy / len) * (s.spread || 0);
            const ny = (tan.dx / len) * (s.spread || 0);
            const px = pos.x + nx;
            const py = pos.y + ny;
            if (s.el.tagName === 'circle') {
              const ux = (tan.dx / len) * 12;
              const uy = (tan.dy / len) * 12;
              s.el.setAttribute('cx', px.toFixed(1));
              s.el.setAttribute('cy', py.toFixed(1));
              if (s.trail) {
                s.trail.setAttribute('x1', (px + ux).toFixed(1));
                s.trail.setAttribute('y1', (py + uy).toFixed(1));
                s.trail.setAttribute('x2', px.toFixed(1));
                s.trail.setAttribute('y2', py.toFixed(1));
              }
            } else {
              const ux = (tan.dx / len) * 13;
              const uy = (tan.dy / len) * 13;
              s.el.setAttribute('x1', (px + ux * 0.5).toFixed(1));
              s.el.setAttribute('y1', (py + uy * 0.5).toFixed(1));
              s.el.setAttribute('x2', (px - ux * 0.5).toFixed(1));
              s.el.setAttribute('y2', (py - uy * 0.5).toFixed(1));
            }
            if (pNorm > 0.85) {
              hitA = 0.92;
              hitProgA = (pNorm - 0.85) / 0.15;
            }
          }

          const endPosB = sampleCubicBezier(rec.pts, tB);
          const endPosA = sampleCubicBezier(rec.pts, tA);
          if (rec.impactB) {
            rec.impactB.setAttribute('cx', endPosB.x.toFixed(1));
            rec.impactB.setAttribute('cy', endPosB.y.toFixed(1));
            rec.impactB.style.opacity = String(hitB);
            rec.impactB.setAttribute('r', (9 + hitProgB * 10).toFixed(1));
          }
          if (rec.shockB) {
            rec.shockB.setAttribute('cx', endPosB.x.toFixed(1));
            rec.shockB.setAttribute('cy', endPosB.y.toFixed(1));
            rec.shockB.style.opacity = hitB > 0 ? String((1 - hitProgB * 0.85).toFixed(2)) : '0';
            rec.shockB.setAttribute('r', (8 + hitProgB * 18).toFixed(1));
          }
          if (rec.impactA) {
            rec.impactA.setAttribute('cx', endPosA.x.toFixed(1));
            rec.impactA.setAttribute('cy', endPosA.y.toFixed(1));
            rec.impactA.style.opacity = String(hitA);
            rec.impactA.setAttribute('r', (8 + hitProgA * 9).toFixed(1));
          }
          if (rec.shockA) {
            rec.shockA.setAttribute('cx', endPosA.x.toFixed(1));
            rec.shockA.setAttribute('cy', endPosA.y.toFixed(1));
            rec.shockA.style.opacity = hitA > 0 ? String((1 - hitProgA * 0.85).toFixed(2)) : '0';
            rec.shockA.setAttribute('r', (8 + hitProgA * 16).toFixed(1));
          }
          continue;
        }
        if (refreshBolt && rec.boltEl) {
          rec.boltEl.setAttribute('points', buildLightningPolylinePoints(rec.pts));
        }
        if (rec.orb1) {
          const p1 = sampleCubicBezier(rec.pts, tBase);
          rec.orb1.setAttribute('cx', p1.x.toFixed(1));
          rec.orb1.setAttribute('cy', p1.y.toFixed(1));
        }
        if (rec.orb2) {
          const p2 = sampleCubicBezier(rec.pts, (tBase + 0.5) % 1);
          rec.orb2.setAttribute('cx', p2.x.toFixed(1));
          rec.orb2.setAttribute('cy', p2.y.toFixed(1));
        }
      }

      state.rafId = requestAnimationFrame(tick);
    };

    state.rafId = requestAnimationFrame(tick);
  }

  // Watchdog: tự khởi động lại vòng animation khi còn edge điện và tab Control đang mở
  // (trước đây vòng RAF dừng hẳn sau demo spark hoặc khi rời tab, khiến tia sét đứng yên)
  setInterval(() => { try { ensureAnimationLoop(); } catch {} }, 2500);

  function fitView() {
    const stage = document.getElementById('topo-stage');
    if (!stage || state.nodes.length === 0) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of state.nodes) {
      const p = getNodePos(n);
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + 225);
      maxY = Math.max(maxY, p.y + 84);
    }

    const pad = 64;
    const contentW = Math.max(200, maxX - minX + pad * 2);
    const contentH = Math.max(180, maxY - minY + pad * 2);
    const scale = Math.max(0.18, Math.min(1.15, Math.min(rect.width / contentW, rect.height / contentH)));

    state.transform.scale = scale;
    state.transform.x = (rect.width - (maxX - minX) * scale) / 2 - minX * scale;
    state.transform.y = (rect.height - (maxY - minY) * scale) / 2 - minY * scale;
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
    const model = buildGraphModel();
    const renderKey = JSON.stringify({
      theme: state.theme,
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
      alerts: (state.liveMatrix?.signalAlerts || []).length,
      sel: state.selectedNodeId
    });
    if (!forceRender && renderKey === state.lastStructureKey) {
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
  }

  function update(meshData, liveMatrix) {
    if (meshData) state.meshData = meshData;
    if (liveMatrix) state.liveMatrix = liveMatrix;
    refreshGraphFromState();
    if (state.hoverTip?.nodeId) {
      showHoverTip(state.hoverTip.nodeId, state.hoverTip.clientX, state.hoverTip.clientY);
    }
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
        nodeEl.classList.add('is-dragging');
        try { stage.setPointerCapture(e.pointerId); } catch {}
        state.dragNode = {
          id: nid,
          startClientX: e.clientX,
          startClientY: e.clientY,
          origX: pos.x,
          origY: pos.y,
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
        // Generous virtual canvas bounds so nodes can be dragged freely with no tight box clamp
        const nx = Math.max(-4000, Math.min(8000, state.dragNode.origX + dx));
        const ny = Math.max(-4000, Math.min(6000, state.dragNode.origY + dy));
        state.customPos[state.dragNode.id] = { x: nx, y: ny };
        const el = state.nodeEls.get(state.dragNode.id);
        if (el) {
          el.style.left = `${nx}px`;
          el.style.top = `${ny}px`;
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

      const hoverNodeEl = e.target.closest('.topo-node[data-topo-node-id]');
      if (hoverNodeEl && !e.target.closest('#topo-inspector')) {
        const nextHoverId = hoverNodeEl.dataset.topoNodeId;
        if (state.hoverNodeId !== nextHoverId) {
          state.hoverNodeId = nextHoverId;
          applyTopologyFocusHighlight();
        }
        showHoverTip(nextHoverId, e.clientX, e.clientY);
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
        const el = state.nodeEls.get(state.dragNode.id);
        if (el) el.classList.remove('is-dragging');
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
      const pickBtn = e.target.closest('[data-topo-theme-pick]');
      if (pickBtn) {
        setTheme(pickBtn.getAttribute('data-topo-theme-pick'));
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
    sigBannerEl?.addEventListener('mouseleave', () => {
      signalBannerHovering = false;
      if (signalBannerLastFp && signalBannerLastFp !== signalBannerDismissedFp) {
        scheduleSignalBannerAutoHide(3000);
      }
    });

    document.addEventListener('visibilitychange', () => ensureAnimationLoop());
    window.addEventListener('resize', () => {
      if (state.autoFittedOnce) fitView();
    });
  }

  window.TunLinkTopology = {
    update,
    fitView,
    resetLayout,
    triggerDemoSpark,
    setTheme,
    ensureAnimationLoop
  };

  function boot() {
    applySavedStageHeight();
    syncThemeUi();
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
