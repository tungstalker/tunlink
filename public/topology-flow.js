(function () {
  'use strict';

  const STORAGE_POS_KEY = 'tunlink_topo_pos_v1';
  const WORLD_W = 1400;
  const WORLD_H = 760;

  const TONE_HEX = {
    amber: '#fbbf24',
    cyan: '#22d3ee',
    emerald: '#34d399',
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
    transform: { x: 24, y: 18, scale: 0.76 },
    selectedNodeId: '',
    expanded: false,
    demoSparkUntil: 0,
    dragNode: null, // { id, startClientX, startClientY, origX, origY, moved }
    panState: null, // { startClientX, startClientY, origX, origY }
    pinchState: null, // { dist, centerX, centerY, origScale, origX, origY }
    pointers: new Map(),
    lastStructureKey: '',
    lastInspectorHtml: '',
    lastBoltTick: 0,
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

  function getSvgIcon(kind) {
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
      if (f.status === 'running') return true;
      const t = f.finishedAt ? Date.parse(f.finishedAt) : Date.parse(f.startedAt || '');
      return Number.isFinite(t) && (now - t) < 35000;
    });

    const nodes = [];
    const edges = [];

    const hubRaw = rawNodes.find((n) => n.isSelf) || rawNodes[0] || {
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
      countBadge: activeCount > 0 || demoActive ? Math.max(1, activeCount) : 0,
      online: true,
      electric: activeCount > 0 || demoActive,
      tone: 'amber',
      defaultX: 540,
      defaultY: 310,
      meta: {
        type: 'hub',
        detail: `Trung tâm điều phối: ${hubRaw.nodeName} • ${activeSwarmName}`,
        targetNodeId: hubRaw.nodeId
      }
    });

    // 2. Left Column: World External API (/v1 & Hermes) + Cloud API Pool
    const wg = topoMeta.worldGateway || null;
    const worldFlows = freshFlows.filter((f) => f.actionType === 'ext-api' || f.fromNodeId === '__external_client__');
    const worldElectric = worldFlows.some((f) => f.status === 'running') || demoActive;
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
      defaultX: 120,
      defaultY: 165,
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
      label: worldFlows[0]?.model
        ? `🌍 /v1 → ${worldFlows[0].model}`
        : (demoActive ? '🌍 Hermes /v1' : '')
    });

    const apiPoolCount = mesh.aiPool?.activeApiCount || 0;
    const cloudMatNode = matNodeById.get('__external_api__');
    const cloudFlows = freshFlows.filter((f) => f.toNodeId === '__external_api__' || f.actionType === 'api-call');
    const cloudElectric = cloudFlows.some((f) => f.status === 'running') || (demoActive && apiPoolCount > 0);
    if (apiPoolCount > 0 || cloudMatNode || cloudFlows.length > 0) {
      const topApi = (mesh.aiPool?.apiProviders || []).find((p) => p.enabled);
      nodes.push({
        id: 'cloud-pool',
        kind: 'cloud',
        title: 'Cloud API Pool',
        iconKind: 'cloud',
        iconCls: 'topo-icon-cloud',
        subText: cloudFlows[0]?.model || (topApi ? `${topApi.provider}: ${topApi.model}` : `${apiPoolCount} API ngoài`),
        subKind: cloudElectric ? 'running' : 'idle',
        online: apiPoolCount > 0,
        electric: cloudElectric,
        tone: 'purple',
        defaultX: 120,
        defaultY: 455,
        meta: {
          type: 'cloud',
          detail: `${apiPoolCount} External API Provider đang bật trong cụm`
        }
      });
      edges.push({
        id: 'edge-hub-cloud',
        from: hubId,
        to: 'cloud-pool',
        electric: cloudElectric || cloudFlows.length > 0,
        tone: 'purple',
        label: cloudFlows[0]?.model ? `☁️ ${cloudFlows[0].model}` : ''
      });
    }

    // 3. Bottom: Active Swarm & Optional Alliance Target
    const swarmFlows = freshFlows.filter((f) => f.actionType === 'plan' || f.actionType === 'ai-work' || f.actionType === 'swarm-alliance');
    const swarmElectric = swarmFlows.some((f) => f.status === 'running') || demoActive;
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
      defaultX: 540,
      defaultY: 575,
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
      label: swarmFlows[0]?.actionLabel ? `🐝 ${swarmFlows[0].actionLabel}` : (demoActive ? `🐝 ${activeSwarmName}` : '')
    });

    // 4. Right Side: Every Machine + Attached Live Local LLM Satellite Chip
    const machineNodes = rawNodes.slice(0, 8);
    const machinePosCount = Math.max(1, machineNodes.length);
    const startY = machinePosCount === 1 ? 305 : (machinePosCount === 2 ? 175 : 85);
    const stepY = machinePosCount <= 1 ? 0 : Math.min(185, Math.floor(460 / (machinePosCount - 1)));

    machineNodes.forEach((n, idx) => {
      const matN = matNodeById.get(n.nodeId);
      const loadedModels = Array.isArray(n.ollama?.loadedModels) && n.ollama.loadedModels.length > 0
        ? n.ollama.loadedModels
        : (Array.isArray(matN?.loadedModels) ? matN.loadedModels : []);
      const installedModels = Array.isArray(n.ollama?.models)
        ? n.ollama.models.map((m) => m.name)
        : (Array.isArray(matN?.installedModels) ? matN.installedModels : []);
      const activeLlmName = loadedModels[0]?.name || (matN?.state === 'running' && matN?.activeEngine === 'local-ai' ? matN.activeModel : '');
      const hasRunningLlm = Boolean(loadedModels.length > 0 || (matN?.state === 'running' && matN?.activeEngine === 'local-ai'));

      const mFlows = freshFlows.filter((f) => f.fromNodeId === n.nodeId || f.toNodeId === n.nodeId);
      const isCtrlActive = mFlows.some((f) => f.status === 'running' && (f.actionType === 'remote-control' || f.actionType === 'send-file'));
      const isAnyActive = mFlows.some((f) => f.status === 'running') || hasRunningLlm || (demoActive && n.online);

      const plat = String(n.platform || '').toLowerCase();
      const iconKind = plat === 'android' || n.deviceType === 'mobile' ? 'android' : (plat === 'linux' ? 'linux' : 'desktop');
      const iconCls = plat === 'android' || n.deviceType === 'mobile'
        ? 'topo-icon-android'
        : (plat === 'linux' ? 'topo-icon-linux' : (plat === 'darwin' ? 'topo-icon-mac' : 'topo-icon-win'));

      const mTopoId = `node-${n.nodeId}`;
      const my = startY + idx * stepY;
      const mx = 860;

      const subText = !n.online
        ? 'Offline'
        : activeLlmName
        ? `🦙 ${activeLlmName}`
        : (matN?.state === 'running' ? matN.actionLabel : `${n.gpu?.name || 'CPU'}${n.gpu?.vramGb ? ` • ${n.gpu.vramGb}GB` : ''}`);

      nodes.push({
        id: mTopoId,
        kind: 'machine',
        nodeId: n.nodeId,
        title: `${n.nodeName}${n.isSelf ? ' ★' : ''}`,
        iconKind,
        iconCls,
        subText,
        subKind: isCtrlActive ? 'ctrl' : (hasRunningLlm || matN?.state === 'running' ? 'running' : 'idle'),
        online: Boolean(n.online),
        electric: isAnyActive,
        tone: isCtrlActive ? 'amber' : (hasRunningLlm ? 'cyan' : (n.online ? 'emerald' : 'idle')),
        defaultX: mx,
        defaultY: my,
        meta: {
          type: 'machine',
          nodeId: n.nodeId,
          detail: [
            n.online ? '🟢 Online' : '⚪ Offline',
            `${n.gpu?.name || 'CPU'}${n.gpu?.vramGb ? ` (${n.gpu.vramGb}GB VRAM)` : ''}`,
            activeLlmName ? `Local LLM đang chạy: ${activeLlmName}` : (installedModels[0] ? `Local LLM cài sẵn: ${installedModels.slice(0, 2).join(', ')}` : '')
          ].filter(Boolean).join(' • ')
        }
      });

      // Connect Hub <-> Machine (except self hub-core link only glows when active; peer machines always show mesh link)
      const directHubFlow = mFlows.find((f) => (f.fromNodeId === hubRaw.nodeId && f.toNodeId === n.nodeId) || (f.fromNodeId === n.nodeId && f.toNodeId === hubRaw.nodeId));
      edges.push({
        id: `edge-hub-${n.nodeId}`,
        from: hubId,
        to: mTopoId,
        electric: Boolean(directHubFlow?.status === 'running') || (demoActive && n.online),
        tone: directHubFlow ? mapActionTone(directHubFlow.actionType) : (n.online ? 'emerald' : 'idle'),
        label: directHubFlow?.actionLabel || (demoActive && !n.isSelf && n.online ? '⚡ Mesh Link' : '')
      });

      // Satellite Local LLM chip for every machine that has Ollama or loaded models
      if (n.ollama?.available || installedModels.length > 0 || loadedModels.length > 0) {
        const llmTopoId = `llm-${n.nodeId}`;
        const vramTag = loadedModels[0]?.vramGb ? ` • ${loadedModels[0].vramGb}GB` : '';
        const llmDisplay = activeLlmName
          ? `${activeLlmName}${vramTag}`
          : (installedModels[0] ? `${installedModels[0]} (Chờ)` : 'Ollama sẵn sàng');
        const llmElectric = hasRunningLlm || (demoActive && n.online);
        nodes.push({
          id: llmTopoId,
          kind: 'llm',
          nodeId: n.nodeId,
          title: activeLlmName ? 'Local LLM (Đang chạy)' : 'Local LLM',
          iconKind: 'llm',
          iconCls: 'topo-icon-llm',
          subText: llmDisplay,
          subKind: hasRunningLlm ? 'running' : 'idle',
          online: Boolean(n.online),
          electric: llmElectric,
          tone: 'cyan',
          defaultX: 1135,
          defaultY: my,
          meta: {
            type: 'llm',
            nodeId: n.nodeId,
            detail: activeLlmName
              ? `⚡ Đang nạp VRAM/RAM: ${activeLlmName}${vramTag}`
              : `Sẵn sàng ${installedModels.length} model: ${installedModels.slice(0, 4).join(', ')}`
          }
        });
        edges.push({
          id: `edge-llm-${n.nodeId}`,
          from: mTopoId,
          to: llmTopoId,
          electric: llmElectric,
          tone: 'cyan',
          label: activeLlmName ? `🦙 ${activeLlmName}` : ''
        });
      }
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
    const w1 = fromNode.kind === 'llm' ? 175 : 200;
    const h1 = 56;
    const w2 = toNode.kind === 'llm' ? 175 : 200;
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
      if (rec.idlePath) rec.idlePath.setAttribute('d', pts.d);
      if (rec.glowPath) rec.glowPath.setAttribute('d', pts.d);
      if (rec.corePath) rec.corePath.setAttribute('d', pts.d);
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

    const electricEdgesCount = state.edges.filter((e) => e.electric).length;
    if (summaryPill) {
      const demo = Date.now() < state.demoSparkUntil;
      summaryPill.textContent = demo
        ? '⚡ Đang bắn xung điện thử...'
        : electricEdgesCount > 0
        ? `⚡ ${electricEdgesCount} luồng đang giật điện`
        : '🟢 Sẵn sàng • Kéo thả & Zoom';
      summaryPill.className = `pill ${electricEdgesCount > 0 || demo ? 'pill-busy' : 'pill-ok'}`;
    }

    // Rebuild SVG edges cleanly
    svgEl.innerHTML = '';
    nodesLayer.innerHTML = '';
    state.nodeEls.clear();
    state.edgeEls.clear();

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const nodeMap = new Map(state.nodes.map((n) => [n.id, n]));

    for (const edge of state.edges) {
      const fromN = nodeMap.get(edge.from);
      const toN = nodeMap.get(edge.to);
      if (!fromN || !toN) continue;
      const pts = computeBezierPoints(fromN, toN, edge.curveOffset || 0);
      const color = TONE_HEX[edge.tone] || TONE_HEX.blue;

      const rec = { edge, pts, idlePath: null, glowPath: null, corePath: null, boltEl: null, orb1: null, orb2: null, labelEl: null };

      if (!edge.electric) {
        const idlePath = document.createElementNS(SVG_NS, 'path');
        idlePath.setAttribute('class', 'topo-edge-idle');
        idlePath.setAttribute('d', pts.d);
        svgEl.appendChild(idlePath);
        rec.idlePath = idlePath;
      } else {
        const glowPath = document.createElementNS(SVG_NS, 'path');
        glowPath.setAttribute('class', 'topo-edge-glow');
        glowPath.setAttribute('stroke', color);
        glowPath.setAttribute('d', pts.d);
        svgEl.appendChild(glowPath);
        rec.glowPath = glowPath;

        const corePath = document.createElementNS(SVG_NS, 'path');
        corePath.setAttribute('class', 'topo-edge-core');
        corePath.setAttribute('stroke', color);
        corePath.setAttribute('d', pts.d);
        svgEl.appendChild(corePath);
        rec.corePath = corePath;

        const boltEl = document.createElementNS(SVG_NS, 'polyline');
        boltEl.setAttribute('class', 'topo-edge-bolt');
        boltEl.setAttribute('stroke', '#ffffff');
        boltEl.style.color = color;
        boltEl.setAttribute('points', buildLightningPolylinePoints(pts));
        svgEl.appendChild(boltEl);
        rec.boltEl = boltEl;

        const orb1 = document.createElementNS(SVG_NS, 'circle');
        orb1.setAttribute('class', 'topo-edge-orb');
        orb1.setAttribute('r', '4');
        orb1.setAttribute('fill', '#ffffff');
        orb1.style.color = color;
        svgEl.appendChild(orb1);
        rec.orb1 = orb1;

        const orb2 = document.createElementNS(SVG_NS, 'circle');
        orb2.setAttribute('class', 'topo-edge-orb');
        orb2.setAttribute('r', '3');
        orb2.setAttribute('fill', color);
        orb2.style.color = color;
        svgEl.appendChild(orb2);
        rec.orb2 = orb2;
      }

      if (edge.label) {
        const lbl = document.createElement('div');
        lbl.className = 'topo-edge-label';
        lbl.textContent = edge.label;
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
      el.className = [
        'topo-node',
        `topo-node-${n.kind}`,
        n.electric ? `is-electric tone-${n.tone || 'blue'}` : '',
        !n.online ? 'is-offline' : '',
        state.selectedNodeId === n.id ? 'is-selected' : ''
      ].filter(Boolean).join(' ');
      el.dataset.topoNodeId = n.id;
      el.style.left = `${pos.x}px`;
      el.style.top = `${pos.y}px`;

      const dotCls = n.electric ? 'hot' : (n.online ? 'on' : '');
      const subCls = n.subKind === 'running' ? 'is-running' : (n.subKind === 'ctrl' ? 'is-ctrl' : '');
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

    renderInspector();
    ensureAnimationLoop();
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

    let actionsHtml = '';
    if (node.kind === 'machine' || node.kind === 'llm' || node.kind === 'hub') {
      const nid = esc(node.nodeId || '');
      actionsHtml = `
        <button type="button" class="btn btn-xs btn-primary" data-topo-act="control" data-topo-target="${nid}">🎮 Điều khiển &amp; Remote</button>
        <button type="button" class="btn btn-xs btn-accent" data-topo-act="extapi" data-topo-target="${nid}">🔌 Cấp API</button>
        <a href="/chat" class="btn btn-xs btn-secondary">💬 Chat AI</a>`;
    } else if (node.kind === 'world') {
      actionsHtml = `<button type="button" class="btn btn-xs btn-accent" data-topo-act="swarmapi">🔑 Quản lý API Gateway /v1</button>`;
    } else if (node.kind === 'cloud') {
      actionsHtml = `<button type="button" class="btn btn-xs btn-secondary" data-topo-act="aipool">☁️ Mở Kho API Pool</button>`;
    } else if (node.kind === 'swarm') {
      actionsHtml = `<button type="button" class="btn btn-xs btn-primary" data-topo-act="swarmchat">🐝 Mở AI Swarm</button>`;
    }

    const nextHtml = `
      <div class="topo-insp-head">
        <strong>${esc(node.title)}</strong>
        <button type="button" class="btn btn-xs btn-ghost" id="btn-topo-close-insp">✖</button>
      </div>
      <div class="topo-insp-meta">${esc(node.meta?.detail || node.subText || '')}</div>
      <div class="topo-insp-actions">${actionsHtml}</div>`;
    if (nextHtml !== state.lastInspectorHtml) {
      box.innerHTML = nextHtml;
      state.lastInspectorHtml = nextHtml;
    }
    box.classList.remove('hidden');
  }

  function ensureAnimationLoop() {
    const hasElectric = state.edges.some((e) => e.electric);
    const tabActive = document.getElementById('tab-control')?.classList.contains('active');
    if (!hasElectric || !tabActive || document.hidden) {
      if (state.rafId) {
        cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
      return;
    }
    if (state.rafId) return;

    const tick = (now) => {
      const tabStillActive = document.getElementById('tab-control')?.classList.contains('active');
      const stillElectric = state.edges.some((e) => e.electric);
      if (!tabStillActive || !stillElectric || document.hidden) {
        state.rafId = null;
        return;
      }

      if (Date.now() >= state.demoSparkUntil && state.demoSparkUntil > 0) {
        state.demoSparkUntil = 0;
        refreshGraphFromState();
        state.rafId = null;
        return;
      }

      const refreshBolt = (now - state.lastBoltTick) > 85;
      if (refreshBolt) state.lastBoltTick = now;
      const tBase = (now % 1350) / 1350;

      for (const rec of state.edgeEls.values()) {
        if (!rec.edge.electric || !rec.pts) continue;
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
      maxX = Math.max(maxX, p.x + 215);
      maxY = Math.max(maxY, p.y + 72);
    }

    const pad = 24;
    const contentW = Math.max(200, maxX - minX + pad * 2);
    const contentH = Math.max(180, maxY - minY + pad * 2);
    const scale = Math.max(0.20, Math.min(1.15, Math.min(rect.width / contentW, rect.height / contentH)));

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

  function triggerDemoSpark() {
    state.demoSparkUntil = Date.now() + 6500;
    refreshGraphFromState(true);
  }

  function refreshGraphFromState(forceRender = false) {
    if (state.dragNode || state.panState || state.pinchState) return;
    const model = buildGraphModel();
    const renderKey = JSON.stringify({
      n: model.nodes.map((x) => [x.id, x.title, x.subText, x.subKind, x.electric, x.tone, x.online, x.countBadge]),
      e: model.edges.map((x) => [x.id, x.from, x.to, x.electric, x.tone, x.label]),
      sel: state.selectedNodeId
    });
    if (!forceRender && renderKey === state.lastStructureKey) {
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
        const nx = Math.max(-240, Math.min(WORLD_W + 140, state.dragNode.origX + dx));
        const ny = Math.max(-160, Math.min(WORLD_H + 140, state.dragNode.origY + dy));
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
      }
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
      const actBtn = e.target.closest('[data-topo-act]');
      if (!actBtn) return;
      const act = actBtn.getAttribute('data-topo-act');
      const target = actBtn.getAttribute('data-topo-target');
      if (act === 'control' && target && typeof window.openHomeMachineControl === 'function') {
        window.openHomeMachineControl(target);
      } else if (act === 'extapi' && target && window.TunLinkExtApi?.openForMachine) {
        window.TunLinkExtApi.openForMachine(target);
      } else if (act === 'swarmapi' && window.TunLinkExtApi?.openForSwarm) {
        window.TunLinkExtApi.openForSwarm();
      } else if (act === 'aipool' && typeof window.switchWorkspaceTab === 'function') {
        window.switchWorkspaceTab('tab-aipool');
      } else if (act === 'swarmchat' && typeof window.switchWorkspaceTab === 'function') {
        window.switchWorkspaceTab('tab-ai');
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
    ensureAnimationLoop
  };

  function boot() {
    bindStageInteractions();
    bindToolbarAndInspector();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
