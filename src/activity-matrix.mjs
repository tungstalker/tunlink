import crypto from 'node:crypto';

export const ACTION_META = {
  plan: { icon: '🧠', label: 'Lập kế hoạch & chia việc', color: 'blue' },
  'fetch-data': { icon: '📥', label: 'Lấy data / Đọc file', color: 'cyan' },
  'ai-work': { icon: '⚙️', label: 'Xử lý AI / Viết code', color: 'indigo' },
  'api-call': { icon: '☁️', label: 'Gọi / Nhận External API', color: 'purple' },
  'cli-rotate': { icon: '🔄', label: 'Xoay vòng CLI / Tài khoản', color: 'teal' },
  'send-file': { icon: '📤', label: 'Gửi file / Đồng bộ patch', color: 'amber' },
  'mobile-act': { icon: '📱', label: 'Điều khiển Android Agent', color: 'emerald' },
  verify: { icon: '✅', label: 'Kiểm tra & Chạy test', color: 'green' },
  watchdog: { icon: '🐕', label: 'Watchdog cứu hộ', color: 'orange' }
};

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

  getSnapshot(linkedNodes = [], aiPoolPublic = null) {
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

      const defaultModel =
        n.activeModel ||
        n.ollama?.loadedModels?.[0]?.name ||
        n.ollama?.models?.[0]?.name ||
        (n.platform === 'android' ? 'Android Agent (Rust)' : '');
      const clis = Object.values(n.agents || {}).filter((a) => a && a.available).map((a) => a.id);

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
        clis,
        activeModel: current?.model || defaultModel || (clis[0] ? `CLI: ${clis[0]}` : 'Sẵn sàng'),
        activeEngine: current?.engine || (n.ollama?.available ? 'local-ai' : (clis[0] || (n.platform === 'android' ? 'android-agent' : 'idle'))),
        state: !n.online ? 'offline' : (running ? 'running' : (current?.status === 'error' ? 'error' : (current ? 'recent' : 'idle'))),
        actionIcon: current?.icon || (n.online ? '💤' : '🔌'),
        actionLabel: current?.actionLabel || (n.online ? 'Đang rảnh — Chờ lệnh' : 'Đang offline'),
        actionColor: current?.color || 'idle',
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
      flows: flowsOut
    };
  }
}
