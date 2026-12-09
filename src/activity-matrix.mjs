import crypto from 'node:crypto';

export const ACTION_META = {
  plan: { icon: '🧠', label: 'Lập kế hoạch & chia việc', color: 'blue' },
  'fetch-data': { icon: '📥', label: 'Lấy data / Đọc file', color: 'cyan' },
  'ai-work': { icon: '⚙️', label: 'Xử lý AI / Viết code', color: 'indigo' },
  'api-call': { icon: '☁️', label: 'Gọi / Nhận External API', color: 'purple' },
  'ext-api': { icon: '🌍', label: 'Luồng External API ra thế giới', color: 'purple' },
  'web-ai': { icon: '🌐', label: 'Chạy AI bản Web', color: 'teal' },
  'local-llm': { icon: '🦙', label: 'Chạy Local LLM (Ollama)', color: 'cyan' },
  'remote-control': { icon: '🎮', label: 'Điều khiển / Remote máy', color: 'amber' },
  'swarm-alliance': { icon: '🤝', label: 'Chạy cho Liên minh / Swarm', color: 'emerald' },
  'cli-rotate': { icon: '🔄', label: 'Xoay vòng CLI / Tài khoản', color: 'teal' },
  'send-file': { icon: '📤', label: 'Gửi file / Đồng bộ patch', color: 'amber' },
  'mobile-act': { icon: '📱', label: 'Điều khiển Android Agent', color: 'emerald' },
  verify: { icon: '✅', label: 'Kiểm tra & Chạy test', color: 'green' },
  watchdog: { icon: '🐕', label: 'Watchdog cứu hộ', color: 'orange' }
};

const CLI_SERVICE_META = {
  agy: { label: 'Antigravity', icon: '🚀' },
  claude: { label: 'Claude Code', icon: '🟠' },
  opencode: { label: 'OpenCode', icon: '⚡' },
  gemini: { label: 'Gemini CLI', icon: '💎' },
  codex: { label: 'Codex', icon: '🟢' },
  openclaw: { label: 'OpenClaw', icon: '🦞' },
  hermes: { label: 'Hermes', icon: '🪽' }
};

const API_VENDOR_META = {
  gemini: { label: 'Gemini API', icon: '💎' },
  openai: { label: 'OpenAI API', icon: '🤖' },
  anthropic: { label: 'Claude API', icon: '🟠' },
  openrouter: { label: 'OpenRouter', icon: '🔀' },
  groq: { label: 'Groq API', icon: '⚡' },
  deepseek: { label: 'DeepSeek API', icon: '🐋' },
  grok: { label: 'Grok API', icon: '⚡' },
  kimi: { label: 'Kimi API', icon: '🌙' },
  qwen: { label: 'Qwen API', icon: '🟣' },
  zhipu: { label: 'Zhipu GLM', icon: '🧠' },
  mistral: { label: 'Mistral API', icon: '🌊' },
  perplexity: { label: 'Perplexity', icon: '🔍' },
  huggingface: { label: 'HuggingFace', icon: '🤗' },
  custom: { label: 'Custom API', icon: '☁️' }
};

export function buildNodeAiServices(node, { aiPoolPublic = null, ecosystemState = null, runningFlow = null, recentActivity = null, activeFlows = [] } = {}) {
  if (!node) return [];
  const services = [];
  const isSelf = Boolean(node.isSelf);
  const nodeId = node.nodeId || '';
  const activeEngine = String(runningFlow?.engine || (recentActivity?.status === 'running' ? recentActivity.engine : '') || '').toLowerCase();
  const activeModel = String(runningFlow?.model || (recentActivity?.status === 'running' ? recentActivity.model : '') || '').toLowerCase();

  const nodeActiveFlows = (Array.isArray(activeFlows) ? activeFlows : []).filter(
    (f) => f && f.status === 'running' && (f.fromNodeId === nodeId || f.toNodeId === nodeId)
  );
  const hasFlowEngine = (eng) =>
    activeEngine === eng || nodeActiveFlows.some((f) => String(f.engine || '').toLowerCase() === eng);

  // 1. Local AI (Ollama)
  const loadedModels = Array.isArray(node.ollama?.loadedModels) ? node.ollama.loadedModels : [];
  const installedModels = Array.isArray(node.ollama?.models) ? node.ollama.models : [];
  const ollamaOn = Boolean(node.ollama?.available || loadedModels.length > 0 || installedModels.length > 0);
  if (ollamaOn) {
    const runningModel = loadedModels[0]?.name || (hasFlowEngine('local-ai') ? activeModel : '');
    const defaultModel = runningModel || node.activeModel || installedModels[0]?.name || 'Ollama';
    const isRunningLocal = Boolean(loadedModels.length > 0 || hasFlowEngine('local-ai'));
    services.push({
      id: 'local-ai',
      kind: 'local',
      label: 'Local AI',
      icon: '🦙',
      detail: defaultModel,
      status: isRunningLocal ? 'active' : 'configured',
      active: isRunningLocal,
      configured: true,
      verified: true
    });
  }

  // 2. Installed AI CLIs & Software Agents (Antigravity, Claude Code, OpenCode, Gemini, Codex, OpenClaw, Hermes)
  const cliAccounts = Array.isArray(aiPoolPublic?.cliAccounts) ? aiPoolPublic.cliAccounts : [];
  const nodeAssign = aiPoolPublic?.nodeAssignmentsMap?.[nodeId] || null;
  const leasedCli = String(nodeAssign?.effectiveCli || (nodeAssign?.dedicatedCli && nodeAssign.dedicatedCli !== 'auto' ? nodeAssign.dedicatedCli : '') || '').toLowerCase();
  const seenIds = new Set(['local-ai']);

  const agentsObj = node.agents && typeof node.agents === 'object' ? node.agents : {};
  for (const ag of Object.values(agentsObj)) {
    if (!ag || !ag.available) continue;
    const cliId = String(ag.id || '').toLowerCase();
    if (!cliId || seenIds.has(cliId)) continue;
    seenIds.add(cliId);

    const meta = CLI_SERVICE_META[cliId] || { label: cliId.toUpperCase(), icon: '⚡' };
    const matchedAccs = cliAccounts.filter((a) => {
      if (!a || a.enabled === false) return false;
      if (String(a.engine || '').toLowerCase() === cliId) return true;
      return Boolean(a.platforms?.[cliId]);
    });
    const allCooldown = matchedAccs.length > 0 && matchedAccs.every((a) => Boolean(a.inCooldown));
    const hasVerifiedAcc = matchedAccs.some((a) => Boolean(a.hasSessionFiles || a.hasApiKey || a.autoSetupDone));
    const isActiveCli = Boolean(
      hasFlowEngine(cliId) ||
      (leasedCli && leasedCli === cliId && (hasFlowEngine('auto-rotate') || node.busy))
    );
    const status = isActiveCli ? 'active' : (allCooldown ? 'cooldown' : 'configured');

    services.push({
      id: cliId,
      kind: 'cli',
      label: meta.label,
      icon: meta.icon,
      detail: nodeAssign?.accountEmail && leasedCli === cliId
        ? `${nodeAssign.accountEmail}`
        : (ag.version && ag.version !== 'installed' ? ag.version : 'Đã cài sẵn'),
      status,
      active: isActiveCli,
      configured: true,
      verified: Boolean(ag.version || hasVerifiedAcc)
    });
  }

  // 3. External APIs configured on this node (or shared from Hub on self)
  const rawApis = [];
  const seenApiIds = new Set();
  for (const p of (aiPoolPublic?.apiProviders || [])) {
    if (!p || p.enabled === false) continue;
    const assigned = String(p.assignedNodeId || '').trim();
    const appliesHere = assigned === nodeId || (isSelf && (!assigned || p.shareWithMesh !== false));
    if (appliesHere && !seenApiIds.has(p.id)) {
      seenApiIds.add(p.id);
      rawApis.push(p);
    }
  }
  for (const p of (node.aiPoolSummary?.configuredApis || [])) {
    if (!p || p.enabled === false) continue;
    const assigned = String(p.assignedNodeId || '').trim();
    const appliesHere = !assigned || assigned === nodeId || p.shareWithMesh !== false;
    if (appliesHere && !seenApiIds.has(p.id)) {
      seenApiIds.add(p.id);
      rawApis.push(p);
    }
  }

  const groupedApis = new Map();
  for (const p of rawApis) {
    const provKey = String(p.provider || 'custom').toLowerCase();
    if (!groupedApis.has(provKey)) {
      groupedApis.set(provKey, {
        provider: provKey,
        items: []
      });
    }
    groupedApis.get(provKey).items.push(p);
  }
  const apiFlowActive = Boolean(
    hasFlowEngine('external-api') ||
    nodeActiveFlows.some((f) => f.actionType === 'api-call' && f.fromNodeId === nodeId)
  );
  for (const [provKey, grp] of groupedApis.entries()) {
    const meta = API_VENDOR_META[provKey] || { label: `${provKey.toUpperCase()} API`, icon: '☁️' };
    const readyItems = grp.items.filter((x) => !x.inCooldown);
    const allCd = grp.items.length > 0 && readyItems.length === 0;
    const anyVerified = grp.items.some((x) => Boolean(x.verified || (x.stats?.success || 0) > 0));
    const matchesActiveModel = apiFlowActive && grp.items.some((x) => {
      const m = String(x.model || '').toLowerCase();
      const n = String(x.name || '').toLowerCase();
      return (m && activeModel.includes(m)) || (n && activeModel.includes(n)) || activeModel.includes(provKey);
    });
    const isApiActive = matchesActiveModel || (apiFlowActive && groupedApis.size === 1);
    const modelPreview = readyItems[0]?.model || grp.items[0]?.model || '';
    const countTag = grp.items.length > 1 ? ` (${grp.items.length})` : '';

    services.push({
      id: `api:${provKey}`,
      kind: 'api',
      label: `${meta.label}${countTag}`,
      icon: meta.icon,
      detail: modelPreview || `${readyItems.length}/${grp.items.length} key`,
      status: isApiActive ? 'active' : (allCd ? 'cooldown' : 'configured'),
      active: isApiActive,
      configured: true,
      verified: anyVerified
    });
  }

  // 4. Web AI Channels ("Bản Web": Gemini Web, AI Studio, ChatGPT Web, Claude Web...)
  const rawWeb = [];
  const seenWebIds = new Set();
  for (const w of (aiPoolPublic?.webAiChannels || [])) {
    if (!w || w.enabled === false) continue;
    const assigned = String(w.assignedNodeId || '').trim();
    const appliesHere = assigned === nodeId || (isSelf && (!assigned || w.shareWithMesh !== false));
    if (appliesHere && !seenWebIds.has(w.id)) {
      seenWebIds.add(w.id);
      rawWeb.push(w);
    }
  }
  for (const w of (node.aiPoolSummary?.webAiChannels || [])) {
    if (!w || w.enabled === false) continue;
    const assigned = String(w.assignedNodeId || '').trim();
    const appliesHere = !assigned || assigned === nodeId;
    if (appliesHere && !seenWebIds.has(w.id)) {
      seenWebIds.add(w.id);
      rawWeb.push(w);
    }
  }
  const webFlowActive = Boolean(
    hasFlowEngine('web-ai') ||
    nodeActiveFlows.some((f) => f.actionType === 'web-ai')
  );
  for (const w of rawWeb) {
    const isThisWebActive = webFlowActive && (
      activeModel.includes(String(w.name || '').toLowerCase()) || rawWeb.length === 1
    );
    services.push({
      id: `web:${w.id}`,
      kind: 'web',
      label: w.name || 'Web AI',
      icon: w.icon || '🌐',
      detail: w.hasBridge ? 'Bridge API + Web' : (w.verified ? 'Đã kiểm tra Web' : 'Bản Web'),
      url: w.url || '',
      status: isThisWebActive ? 'active' : 'configured',
      active: isThisWebActive,
      configured: true,
      verified: Boolean(w.verified || w.hasBridge)
    });
  }

  // 5. Ecosystem Software (NOD AI, Unsloth Studio, OpenClaw, Hermes, Custom Agents)
  const ecoItems = isSelf && Array.isArray(ecosystemState?.builtins)
    ? ecosystemState.builtins
    : (Array.isArray(node.ecosystemSummary) ? node.ecosystemSummary : []);
  for (const b of ecoItems) {
    if (!b || (!b.installed && !b.running && !b.gatewayOnline)) continue;
    const bid = String(b.id || '').toLowerCase();
    if (!bid || seenIds.has(bid)) continue;
    seenIds.add(bid);
    const isRunningSw = Boolean(b.running || b.gatewayOnline || hasFlowEngine(`ecosystem:${bid}`));
    services.push({
      id: `sw:${bid}`,
      kind: 'software',
      label: b.name || bid,
      icon: b.icon || '🔌',
      detail: isRunningSw ? 'Đang chạy' : (b.model || 'Đã cài sẵn'),
      status: isRunningSw ? 'active' : 'configured',
      active: isRunningSw,
      configured: true,
      verified: true
    });
  }

  const kindRank = { local: 0, api: 1, cli: 2, web: 3, software: 4 };
  services.sort((a, b) => {
    if (a.active !== b.active) return Number(b.active) - Number(a.active);
    const ka = kindRank[a.kind] ?? 9;
    const kb = kindRank[b.kind] ?? 9;
    if (ka !== kb) return ka - kb;
    return String(a.label).localeCompare(String(b.label));
  });

  return services;
}

export function getPlatformIcon(platform, deviceType) {
  if (deviceType === 'cloud' || platform === 'cloud') return '☁️';
  if (deviceType === 'mobile' || platform === 'android') return '📱';
  if (platform === 'darwin') return '🍎';
  if (platform === 'linux') return '🐧';
  return '💻';
}

export class ActivityMatrix {
  constructor() {
    this.flows = []; // newest first, max 40
    this.nodeLastActivity = new Map(); // nodeId -> { actionType, icon, actionLabel, engine, model, detail, status, updatedAt, targetNodeName }
  }

  beginFlow({
    fromNodeId = '',
    fromNodeName = '',
    toNodeId = '',
    toNodeName = '',
    actionType = 'ai-work',
    actionLabel = '',
    icon = '',
    engine = '',
    model = '',
    detail = ''
  } = {}) {
    const meta = ACTION_META[actionType] || ACTION_META['ai-work'];
    const id = `flow-${crypto.randomBytes(4).toString('hex')}`;
    const now = new Date().toISOString();
    const entry = {
      id,
      fromNodeId: fromNodeId || '',
      fromNodeName: fromNodeName || fromNodeId || 'Hub',
      toNodeId: toNodeId || fromNodeId || '',
      toNodeName: toNodeName || fromNodeName || toNodeId || 'Hub',
      actionType,
      actionLabel: actionLabel || meta.label,
      icon: icon || meta.icon,
      color: meta.color,
      engine: engine || '',
      model: model || '',
      detail: String(detail || '').slice(0, 180),
      status: 'running', // running | done | error
      startedAt: now,
      finishedAt: null,
      durationMs: 0
    };

    this.flows.unshift(entry);
    if (this.flows.length > 40) this.flows = this.flows.slice(0, 40);

    this._touchNode(entry.fromNodeId, entry, 'source');
    if (entry.toNodeId && entry.toNodeId !== entry.fromNodeId) {
      this._touchNode(entry.toNodeId, entry, 'target');
    }
    return id;
  }

  updateFlow(flowId, patch = {}) {
    const f = this.flows.find((x) => x.id === flowId);
    if (!f) return;
    if (patch.engine) f.engine = patch.engine;
    if (patch.model) f.model = patch.model;
    if (patch.detail) f.detail = String(patch.detail).slice(0, 180);
    if (patch.actionLabel) f.actionLabel = patch.actionLabel;
    if (patch.toNodeId) f.toNodeId = patch.toNodeId;
    if (patch.toNodeName) f.toNodeName = patch.toNodeName;
    this._touchNode(f.fromNodeId, f, 'source');
    if (f.toNodeId && f.toNodeId !== f.fromNodeId) {
      this._touchNode(f.toNodeId, f, 'target');
    }
  }

  endFlow(flowId, { status = 'done', detail = '', engine = '', model = '' } = {}) {
    const f = this.flows.find((x) => x.id === flowId);
    if (!f) return;
    f.status = status;
    f.finishedAt = new Date().toISOString();
    f.durationMs = Math.max(0, Date.now() - new Date(f.startedAt).getTime());
    if (detail) f.detail = String(detail).slice(0, 180);
    if (engine) f.engine = engine;
    if (model) f.model = model;
    this._touchNode(f.fromNodeId, f, 'source');
    if (f.toNodeId && f.toNodeId !== f.fromNodeId) {
      this._touchNode(f.toNodeId, f, 'target');
    }
  }

  recordInstant(params) {
    const id = this.beginFlow(params);
    this.endFlow(id, { status: params.status || 'done', detail: params.detail || '' });
    return id;
  }

  clearHistory() {
    this.flows = this.flows.filter((f) => f.status === 'running');
    for (const [k, v] of this.nodeLastActivity.entries()) {
      if (v.status !== 'running') this.nodeLastActivity.delete(k);
    }
  }

  _touchNode(nodeId, flow, role) {
    if (!nodeId) return;
    this.nodeLastActivity.set(nodeId, {
      flowId: flow.id,
      role,
      actionType: flow.actionType,
      icon: flow.icon,
      actionLabel: flow.actionLabel,
      color: flow.color,
      engine: flow.engine,
      model: flow.model,
      detail: flow.detail,
      peerName: role === 'source' ? flow.toNodeName : flow.fromNodeName,
      status: flow.status,
      updatedAt: new Date().toISOString()
    });
  }

  getSnapshot(linkedNodes = [], aiPoolPublic = null, extras = null) {
    const now = Date.now();
    const runningFlows = this.flows.filter((f) => f.status === 'running');
    const activeByNode = new Map();
    for (const f of runningFlows) {
      if (f.fromNodeId && !activeByNode.has(f.fromNodeId)) activeByNode.set(f.fromNodeId, f);
      if (f.toNodeId && !activeByNode.has(f.toNodeId)) activeByNode.set(f.toNodeId, f);
    }

    const matrixNodes = (linkedNodes || []).map((n) => {
      const running = activeByNode.get(n.nodeId) || null;
      const recent = this.nodeLastActivity.get(n.nodeId) || null;
      const isRecentFresh = recent && now - new Date(recent.updatedAt).getTime() < 90000;
      const current = running || (isRecentFresh ? recent : null);

      const loadedModels = Array.isArray(n.ollama?.loadedModels)
        ? n.ollama.loadedModels.map((m) => ({ name: m.name, vramGb: Number(m.vramGb || 0) }))
        : [];
      const installedModels = Array.isArray(n.ollama?.models)
        ? n.ollama.models.map((m) => m.name)
        : [];
      const defaultModel =
        loadedModels[0]?.name ||
        n.activeModel ||
        installedModels[0] ||
        (n.platform === 'android' ? 'Android Agent (Rust)' : '');
      const clis = Object.values(n.agents || {}).filter((a) => a && a.available).map((a) => a.id);
      const aiServices = buildNodeAiServices(n, {
        aiPoolPublic,
        ecosystemState: extras?.ecosystemState || null,
        runningFlow: running,
        recentActivity: current,
        activeFlows: runningFlows
      });

      return {
        nodeId: n.nodeId,
        nodeName: n.nodeName,
        isSelf: Boolean(n.isSelf),
        online: Boolean(n.online),
        platform: n.platform,
        deviceType: n.deviceType || (n.platform === 'android' ? 'mobile' : 'desktop'),
        icon: getPlatformIcon(n.platform, n.deviceType),
        gpu: n.gpu?.name || 'CPU',
        vramGb: n.gpu?.vramGb || 0,
        ramGb: n.ram?.totalGb || 0,
        slot: extras?.nodeToSlot?.[n.nodeId] || (n.isSelf ? 1 : null),
        swarmIds: Array.isArray(n.swarmIds) ? n.swarmIds : [],
        ollamaAvailable: Boolean(n.ollama?.available),
        loadedModels,
        installedModels,
        clis,
        aiServices,
        activeModel: current?.model || defaultModel || (clis[0] ? `CLI: ${clis[0]}` : 'Sẵn sàng'),
        activeEngine: current?.engine || (n.ollama?.available ? 'local-ai' : (clis[0] || (n.platform === 'android' ? 'android-agent' : 'idle'))),
        state: !n.online ? 'offline' : (running ? 'running' : (current?.status === 'error' ? 'error' : (current ? 'recent' : 'idle'))),
        actionIcon: current?.icon || (loadedModels.length > 0 ? '🦙' : (n.online ? '💤' : '🔌')),
        actionLabel: current?.actionLabel || (loadedModels.length > 0 ? `Local LLM chạy: ${loadedModels[0].name}` : (n.online ? 'Đang rảnh — Chờ lệnh' : 'Đang offline')),
        actionColor: current?.color || (loadedModels.length > 0 ? 'cyan' : 'idle'),
        detail: current?.detail || '',
        peerName: current?.peerName || '',
        busy: Boolean(n.busy || running),
        updatedAt: current?.updatedAt || null
      };
    });

    // Include virtual Cloud External API Pool node whenever External APIs are configured or recently called!
    const cloudRunning = activeByNode.get('__external_api__') || null;
    const cloudRecent = this.nodeLastActivity.get('__external_api__') || null;
    const hasCloudApis = (aiPoolPublic?.activeApiCount || 0) > 0 || (aiPoolPublic?.apiProviders?.length || 0) > 0;
    if (hasCloudApis || cloudRunning || cloudRecent) {
      const cur = cloudRunning || (cloudRecent && now - new Date(cloudRecent.updatedAt).getTime() < 120000 ? cloudRecent : null);
      const topProv = (aiPoolPublic?.apiProviders || []).find((p) => p.enabled);
      matrixNodes.push({
        nodeId: '__external_api__',
        nodeName: 'External API Cloud',
        isSelf: false,
        online: hasCloudApis,
        platform: 'cloud',
        deviceType: 'cloud',
        icon: '☁️',
        gpu: 'Cloud API',
        vramGb: 0,
        ramGb: 0,
        clis: (aiPoolPublic?.apiProviders || []).filter((p) => p.enabled).map((p) => p.provider).slice(0, 4),
        activeModel: cur?.model || (topProv ? `${topProv.name} (${topProv.model})` : 'API Pool'),
        activeEngine: cur?.engine || 'external-api',
        state: cloudRunning ? 'running' : (cur?.status === 'error' ? 'error' : (cur ? 'recent' : 'idle')),
        actionIcon: cur?.icon || '☁️',
        actionLabel: cur?.actionLabel || `${aiPoolPublic?.activeApiCount || 0} API sẵn sàng phục vụ cụm`,
        actionColor: cur?.color || 'purple',
        detail: cur?.detail || '',
        peerName: cur?.peerName || '',
        busy: Boolean(cloudRunning),
        updatedAt: cur?.updatedAt || null
      });
    }

    // Include virtual World / External /v1 Gateway client node when configured or active
    const worldRunning = activeByNode.get('__external_client__') || null;
    const worldRecent = this.nodeLastActivity.get('__external_client__') || null;
    const worldFresh = worldRecent && now - new Date(worldRecent.updatedAt).getTime() < 120000 ? worldRecent : null;
    const wg = extras?.worldGateway || null;
    if (wg || worldRunning || worldFresh) {
      const cur = worldRunning || worldFresh;
      matrixNodes.push({
        nodeId: '__external_client__',
        nodeName: 'World API (/v1 & Hermes)',
        isSelf: false,
        online: Boolean(wg?.enabled !== false),
        platform: 'world',
        deviceType: 'world',
        icon: '🌍',
        gpu: 'OpenAI /v1',
        vramGb: 0,
        ramGb: 0,
        clis: [],
        activeModel: cur?.model || `${wg?.activeKeysCount || 0} key hoạt động`,
        activeEngine: 'ext-api',
        state: worldRunning ? 'running' : (cur?.status === 'error' ? 'error' : (cur ? 'recent' : 'idle')),
        actionIcon: cur?.icon || '🌍',
        actionLabel: cur?.actionLabel || (wg?.publicUrl ? 'Mở cổng Internet /v1' : 'Cổng /v1 nội bộ & Hermes'),
        actionColor: 'purple',
        detail: cur?.detail || '',
        peerName: cur?.peerName || '',
        busy: Boolean(worldRunning),
        updatedAt: cur?.updatedAt || null
      });
    }

    const flowsOut = this.flows.slice(0, 24).map((f) => ({
      ...f,
      liveDurationMs: f.status === 'running' ? Math.max(0, now - new Date(f.startedAt).getTime()) : f.durationMs
    }));

    return {
      activeCount: runningFlows.length,
      summary:
        runningFlows.length > 0
          ? `🔵 Đang chạy ${runningFlows.length} luồng hoạt động AI trong cụm`
          : '🟢 Cụm đang rảnh — Sẵn sàng nhận lệnh AI',
      nodes: matrixNodes,
      flows: flowsOut,
      ...(extras ? {
        topologyMeta: {
          activeSwarmId: extras.activeSwarmId || '',
          activeSwarmName: extras.activeSwarmName || '',
          swarms: Array.isArray(extras.swarms) ? extras.swarms : [],
          allianceJoined: Boolean(extras.allianceJoined),
          worldGateway: wg
        }
      } : {})
    };
  }
}
