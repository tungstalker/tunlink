/* =====================================================================
   TunLink Model Lab UI — Test Local AI Model, Top-3 Quota + Lock/Unlock,
   Multi-Node Benchmark Comparison, P2P LAN/Mesh Transfer, Search/Pull &
   Smart Dynamic Model Rotation
   ===================================================================== */
(function () {
  'use strict';

  const TASK_TYPES = [
    { id: 'chat', icon: '⚡', label: 'Chat nhanh', desc: 'Hỏi đáp, tóm tắt, dịch thuật phản hồi nhanh' },
    { id: 'coding', icon: '💻', label: 'Lập trình / Code', desc: 'Viết code, debug, refactor, tối ưu thuật toán' },
    { id: 'reasoning', icon: '🧠', label: 'Phân tích & Suy luận', desc: 'Tư duy nhiều bước, kiến trúc, toán & logic' },
    { id: 'vision', icon: '👁️', label: 'Hình ảnh / Vision', desc: 'Đọc ảnh chụp màn hình, OCR, phân tích giao diện' }
  ];

  const ROTATION_MODES = {
    auto_smart: '🧠 Tự động cân bằng thông minh',
    speed_first: '⚡ Ưu tiên tốc độ nhanh nhất',
    quality_first: '🏆 Ưu tiên chất lượng cao nhất',
    resource_saver: '🪶 Tiết kiệm VRAM/RAM',
    manual: '✋ Thủ công'
  };

  const state = {
    visible: false,
    initialized: false,
    pollTimer: null,
    loadingOverview: false,
    loadingJobs: false,
    overview: null,
    nodes: [],
    comparison: [],
    jobs: { benchmarks: [], transfers: [], pulls: [] },
    rotation: {
      enabled: true,
      mode: 'auto_smart',
      allowCrossNode: true,
      pins: {},
      taskMap: {},
      history: []
    },
    settings: {
      maxModelsPerNode: 3,
      autoPrune: true
    },
    meshFallbackNodes: [],
    selectedBenchNodes: new Set(),
    benchNodesInitialized: false,
    expandedCompareKeys: new Set(),
    searchCategory: 'all',
    searchResults: [],
    searchLoadedOnce: false,
    hadActiveJobs: false,
    lastNodesFp: '',
    lastCompareFp: '',
    lastJobsFp: '',
    lastRotationFp: ''
  };

  function esc(str) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(str);
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg);
    } else {
      console.log('[ModelLab]', msg);
    }
  }

  function $(id) {
    return document.getElementById(id);
  }

  function num(val, fallback = 0) {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }

  function fmtNum(val, digits = 1) {
    const n = Number(val);
    if (!Number.isFinite(n)) return '—';
    return n.toFixed(digits);
  }

  function fmtGb(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return '—';
    return `${n.toFixed(n >= 10 ? 1 : 2)} GB`;
  }

  function fmtTime(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return '';
    }
  }

  function gradeFromScore(score, explicitGrade) {
    if (explicitGrade && /^[SABCD]$/i.test(String(explicitGrade).trim())) {
      return String(explicitGrade).trim().toUpperCase();
    }
    const s = Number(score);
    if (!Number.isFinite(s) || s <= 0) return '';
    if (s >= 90) return 'S';
    if (s >= 80) return 'A';
    if (s >= 68) return 'B';
    if (s >= 52) return 'C';
    return 'D';
  }

  function isJobActiveStatus(status) {
    const s = String(status || '').toLowerCase();
    return ['running', 'pending', 'queued', 'starting', 'transferring', 'pulling', 'benchmarking', 'in_progress', 'active'].includes(s);
  }

  function normalizeModelName(name) {
    const raw = String(name || '').trim().toLowerCase();
    if (!raw) return '';
    return raw.includes(':') ? raw : `${raw}:latest`;
  }

  function modelsMatch(a, b) {
    const na = normalizeModelName(a);
    const nb = normalizeModelName(b);
    return Boolean(na && nb && na === nb);
  }

  function nodeHasModel(node, modelName) {
    if (!node || !Array.isArray(node.models) || !modelName) return false;
    return node.models.some((m) => modelsMatch(m.name, modelName));
  }

  function computeNodeDeliveryPlan(targetNode, modelName) {
    const cleanModel = String(modelName || '').trim();
    if (!targetNode || !cleanModel) {
      return { method: 'online_pull', cls: 'wan', text: '' };
    }
    if (nodeHasModel(targetNode, cleanModel)) {
      return {
        method: 'local_cached',
        cls: 'cached',
        text: '⚡ Đã có sẵn → Test ngay'
      };
    }

    const otherOnlineWithModel = state.nodes.filter(
      (n) => n.nodeId !== targetNode.nodeId && n.online && nodeHasModel(n, cleanModel)
    );

    if (targetNode.isLan) {
      const lanDonors = otherOnlineWithModel.filter((n) => n.isLan);
      if (lanDonors.length > 0) {
        const donor = lanDonors.find((n) => n.isLocal) || lanDonors[0];
        return {
          method: 'lan_p2p',
          cls: 'lan',
          donorNodeId: donor.nodeId,
          donorNodeName: donor.nodeName,
          text: `📡 Tự động gửi qua LAN từ ${donor.nodeName} (0 MB Internet) → Test`
        };
      }
    }

    if (otherOnlineWithModel.length > 0) {
      const peer = otherOnlineWithModel[0];
      return {
        method: 'online_pull',
        cls: 'wan',
        internetPeerNodeId: peer.nodeId,
        internetPeerName: peer.nodeName,
        text: `🌐 Có trên ${peer.nodeName} nhưng qua Internet → Tự tải online trực tiếp → Test`
      };
    }

    return {
      method: 'online_pull',
      cls: 'wan',
      text: `⬇️ Chưa máy nào có → Tự tải online về ${targetNode.nodeName} → Test`
    };
  }

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts
    });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || data.message || `HTTP ${res.status}`);
    }
    return data;
  }

  // =========================================================================
  // Data Normalization (Handles clean API responses + graceful fallbacks)
  // =========================================================================
  function isNodeOllamaCapable(node) {
    if (typeof node.ollamaCapable === 'boolean') return node.ollamaCapable;
    const plat = String(node.platform || '').toLowerCase();
    if (plat === 'android' || plat === 'ios' || node.isMobile || node.deviceType === 'android') return false;
    return true;
  }

  function normalizeNode(raw, maxModels) {
    const gpuName = typeof raw.gpu === 'string'
      ? raw.gpu
      : (raw.gpu?.name || raw.gpuName || 'CPU / Integrated');
    const vramGb = num(raw.vramGb ?? raw.gpu?.vramGb ?? raw.gpu?.vram ?? 0, 0);
    const ramGb = num(raw.ramGb ?? raw.ram?.totalGb ?? raw.ram?.total ?? 0, 0);
    const ollamaAvailable = Boolean(raw.ollamaAvailable ?? raw.ollama?.available ?? raw.ai?.ollama?.available);
    const activeModel = raw.activeModel || raw.ollama?.activeModel || raw.ai?.ollama?.activeModel || '';
    const loadedNames = new Set(
      (raw.loadedModels || raw.ollama?.loadedModels || []).map((m) => (typeof m === 'string' ? m : m?.name)).filter(Boolean)
    );

    const rawModels = Array.isArray(raw.models)
      ? raw.models
      : (Array.isArray(raw.ollama?.models) ? raw.ollama.models : []);

    const models = rawModels.map((item) => {
      const m = typeof item === 'string' ? { name: item } : (item || {});
      const bench = m.benchmark || m.latestBenchmark || (m.score != null ? {
        score: m.score,
        grade: m.grade,
        tokensPerSec: m.tokensPerSec ?? m.tps,
        ttftMs: m.ttftMs ?? m.ttft,
        loadTimeMs: m.loadTimeMs ?? m.loadMs,
        qualityScore: m.qualityScore ?? m.quality,
        vramGb: m.benchVramGb ?? m.vramGb,
        tests: m.tests || m.breakdown || []
      } : null);

      const locked = Boolean(m.locked ?? m.isLocked);
      const loaded = Boolean(m.loaded || m.isLoaded || loadedNames.has(m.name));
      const active = Boolean(m.active || (activeModel && m.name === activeModel));
      const score = bench ? num(bench.score ?? bench.efficiencyScore ?? 0, 0) : null;
      const grade = bench ? gradeFromScore(score, bench.grade) : '';

      return {
        name: String(m.name || ''),
        sizeGb: num(m.sizeGb ?? (m.size ? m.size / 1024 / 1024 / 1024 : 0), 0),
        parameterSize: m.parameterSize || m.params || '',
        quantization: m.quantization || m.quant || '',
        loaded,
        active,
        vramGb: num(m.vramGb ?? bench?.vramGb ?? 0, 0),
        locked,
        lockReason: m.lockReason || '',
        rank: m.rank != null ? Number(m.rank) : null,
        inTopQuota: typeof m.inTopQuota === 'boolean' ? m.inTopQuota : null,
        aiDecision: m.aiDecision || m.decision || '',
        aiDecisionReason: m.aiDecisionReason || m.decisionReason || m.reason || '',
        benchmark: bench ? {
          score,
          grade,
          tokensPerSec: num(bench.tokensPerSec ?? bench.tps ?? bench.evalTokPerSec ?? 0, 0),
          ttftMs: num(bench.ttftMs ?? bench.ttft ?? 0, 0),
          loadTimeMs: num(bench.loadTimeMs ?? bench.loadMs ?? 0, 0),
          qualityScore: num(bench.qualityScore ?? bench.quality ?? 0, 0),
          vramGb: num(bench.vramGb ?? m.vramGb ?? 0, 0),
          testedAt: bench.testedAt || bench.completedAt || bench.updatedAt || '',
          profile: bench.profile || '',
          tests: Array.isArray(bench.tests || bench.breakdown) ? (bench.tests || bench.breakdown) : []
        } : null
      };
    }).filter((m) => m.name);

    // Fill rank & AI decision client-side only when backend did not populate them
    const needsRank = models.some((m) => m.rank == null);
    if (needsRank && models.length) {
      const sorted = [...models].sort((a, b) => {
        const sa = a.benchmark?.score ?? -1;
        const sb = b.benchmark?.score ?? -1;
        if (sb !== sa) return sb - sa;
        if (a.locked !== b.locked) return a.locked ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      sorted.forEach((m, idx) => {
        if (m.rank == null) m.rank = idx + 1;
        if (m.inTopQuota == null) m.inTopQuota = m.rank <= maxModels;
      });
    }

    const lockedCount = models.filter((m) => m.locked).length;
    const unlockedCount = models.length - lockedCount;
    const unlockedSlots = Math.max(0, maxModels - lockedCount);
    let unlockedKept = 0;

    for (const m of models) {
      if (!m.aiDecision) {
        if (m.locked) {
          m.aiDecision = 'protected';
          m.aiDecisionReason = m.aiDecisionReason || 'Model đã khóa bởi người dùng — AI tuyệt đối không xóa.';
        } else if (m.inTopQuota === false || (models.length > maxModels && unlockedKept >= unlockedSlots && m.rank > maxModels)) {
          m.aiDecision = 'evict';
          m.aiDecisionReason = m.aiDecisionReason || `Nằm ngoài Top ${maxModels} hiệu quả trên máy này (mở khóa — AI đề xuất dọn).`;
        } else {
          m.aiDecision = 'keep';
          m.aiDecisionReason = m.aiDecisionReason || `Nằm trong Top ${maxModels} hiệu quả nhất trên máy này.`;
          unlockedKept += 1;
        }
      }
    }

    const quota = raw.quota || {
      maxModels,
      total: models.length,
      lockedCount,
      unlockedCount,
      overBy: Math.max(0, models.length - maxModels)
    };

    const isLocal = Boolean(raw.isLocal || raw.isSelf);
    const online = Boolean(raw.online);
    const routeType = String(
      raw.routeType || (isLocal ? 'self' : (online ? 'lan' : 'offline'))
    );
    const isLan = typeof raw.isLan === 'boolean'
      ? raw.isLan
      : Boolean(raw.isSelf || raw.isLocal || routeType === 'lan');
    const connectionLabel = String(
      raw.connectionLabel || (
        isLan
          ? (isLocal ? 'Máy cục bộ (LAN)' : 'Cùng mạng LAN')
          : (online ? `Internet (${routeType})` : 'Offline')
      )
    );

    return {
      nodeId: String(raw.nodeId || raw.id || ''),
      nodeName: String(raw.nodeName || raw.name || raw.nodeId || 'Node'),
      platform: raw.platform || '',
      online,
      isLocal,
      routeType,
      isLan,
      connectionLabel,
      ollamaCapable: isNodeOllamaCapable(raw),
      ollamaAvailable,
      activeModel,
      gpuName,
      vramGb,
      ramGb,
      quota,
      models
    };
  }

  function normalizeJobsPayload(payload) {
    const src = payload?.jobs || payload || {};
    if (Array.isArray(src)) {
      return {
        benchmarks: src.filter((j) => j.type === 'benchmark'),
        transfers: src.filter((j) => j.type === 'transfer'),
        pulls: src.filter((j) => j.type === 'pull' || j.type === 'download')
      };
    }
    return {
      benchmarks: Array.isArray(src.benchmarks) ? src.benchmarks : [],
      transfers: Array.isArray(src.transfers) ? src.transfers : [],
      pulls: Array.isArray(src.pulls) ? src.pulls : []
    };
  }

  function deriveComparisonRows(overview, nodes) {
    const rawComp = overview?.comparison || overview?.matrix || overview?.benchmarks;
    const rows = [];

    if (Array.isArray(rawComp) && rawComp.length > 0) {
      for (const r of rawComp) {
        if (!r) continue;
        // Support grouped format { model, bestNodeId, entries: [...] } OR flat rows
        if (Array.isArray(r.entries || r.nodes || r.results)) {
          const list = r.entries || r.nodes || r.results;
          for (const e of list) {
            rows.push({
              model: r.model || e.model || '',
              nodeId: e.nodeId || '',
              nodeName: e.nodeName || findNodeName(nodes, e.nodeId),
              gpuName: e.gpuName || e.gpu || findNodeGpu(nodes, e.nodeId),
              vramTotalGb: num(e.vramTotalGb ?? findNodeVram(nodes, e.nodeId), 0),
              score: num(e.score ?? e.efficiencyScore ?? 0, 0),
              grade: gradeFromScore(e.score ?? e.efficiencyScore, e.grade),
              tokensPerSec: num(e.tokensPerSec ?? e.tps ?? 0, 0),
              ttftMs: num(e.ttftMs ?? e.ttft ?? 0, 0),
              loadTimeMs: num(e.loadTimeMs ?? e.loadMs ?? 0, 0),
              qualityScore: num(e.qualityScore ?? e.quality ?? 0, 0),
              vramGb: num(e.vramGb ?? 0, 0),
              testedAt: e.testedAt || e.completedAt || '',
              profile: e.profile || '',
              isBest: Boolean(e.isBest || (r.bestNodeId && r.bestNodeId === e.nodeId)),
              tests: Array.isArray(e.tests || e.breakdown) ? (e.tests || e.breakdown) : []
            });
          }
        } else if (r.model && (r.nodeId || r.nodeName)) {
          rows.push({
            model: r.model,
            nodeId: r.nodeId || '',
            nodeName: r.nodeName || findNodeName(nodes, r.nodeId),
            gpuName: r.gpuName || r.gpu || findNodeGpu(nodes, r.nodeId),
            vramTotalGb: num(r.vramTotalGb ?? findNodeVram(nodes, r.nodeId), 0),
            score: num(r.score ?? r.efficiencyScore ?? 0, 0),
            grade: gradeFromScore(r.score ?? r.efficiencyScore, r.grade),
            tokensPerSec: num(r.tokensPerSec ?? r.tps ?? 0, 0),
            ttftMs: num(r.ttftMs ?? r.ttft ?? 0, 0),
            loadTimeMs: num(r.loadTimeMs ?? r.loadMs ?? 0, 0),
            qualityScore: num(r.qualityScore ?? r.quality ?? 0, 0),
            vramGb: num(r.vramGb ?? 0, 0),
            testedAt: r.testedAt || r.completedAt || '',
            profile: r.profile || '',
            isBest: Boolean(r.isBest || r.isOptimal),
            tests: Array.isArray(r.tests || r.breakdown) ? (r.tests || r.breakdown) : []
          });
        }
      }
    }

    // Fallback: gather from nodes[].models[].benchmark
    if (rows.length === 0) {
      for (const n of nodes) {
        for (const m of n.models) {
          if (m.benchmark && (m.benchmark.score > 0 || m.benchmark.tokensPerSec > 0)) {
            rows.push({
              model: m.name,
              nodeId: n.nodeId,
              nodeName: n.nodeName,
              gpuName: n.gpuName,
              vramTotalGb: n.vramGb,
              score: m.benchmark.score,
              grade: m.benchmark.grade || gradeFromScore(m.benchmark.score),
              tokensPerSec: m.benchmark.tokensPerSec,
              ttftMs: m.benchmark.ttftMs,
              loadTimeMs: m.benchmark.loadTimeMs,
              qualityScore: m.benchmark.qualityScore,
              vramGb: m.benchmark.vramGb || m.vramGb,
              testedAt: m.benchmark.testedAt,
              profile: m.benchmark.profile,
              isBest: false,
              tests: m.benchmark.tests || []
            });
          }
        }
      }
    }

    // Determine best node per model if not already flagged
    const bestByModel = new Map();
    for (const r of rows) {
      const cur = bestByModel.get(r.model);
      if (!cur || r.score > cur.score) bestByModel.set(r.model, r);
    }
    for (const r of rows) {
      const winner = bestByModel.get(r.model);
      if (winner && winner.nodeId === r.nodeId && winner.score === r.score) {
        r.isBest = true;
      }
    }
    return rows;
  }

  function findNodeName(nodes, nodeId) {
    const found = nodes.find((n) => n.nodeId === nodeId);
    return found ? found.nodeName : (nodeId || 'Node');
  }

  function findNodeGpu(nodes, nodeId) {
    const found = nodes.find((n) => n.nodeId === nodeId);
    return found ? found.gpuName : '';
  }

  function findNodeVram(nodes, nodeId) {
    const found = nodes.find((n) => n.nodeId === nodeId);
    return found ? found.vramGb : 0;
  }

  function applyOverviewData(data) {
    state.overview = data || {};
    const cfg = data?.settings || data?.policy || data?.quotaPolicy || {};
    state.settings = {
      maxModelsPerNode: num(cfg.maxModelsPerNode ?? cfg.maxModels ?? 3, 3),
      autoPrune: typeof cfg.autoPrune === 'boolean' ? cfg.autoPrune : true
    };

    const rawNodes = Array.isArray(data?.nodes) && data.nodes.length > 0
      ? data.nodes
      : state.meshFallbackNodes;
    state.nodes = rawNodes.map((n) => normalizeNode(n, state.settings.maxModelsPerNode));
    state.comparison = deriveComparisonRows(data, state.nodes);

    if (data?.jobs) {
      state.jobs = normalizeJobsPayload(data.jobs);
    }

    const rot = data?.rotation || {};
    state.rotation = {
      enabled: typeof rot.enabled === 'boolean' ? rot.enabled : true,
      mode: rot.mode || 'auto_smart',
      allowCrossNode: typeof rot.allowCrossNode === 'boolean' ? rot.allowCrossNode : true,
      pins: rot.pins || rot.overrides || {},
      taskMap: rot.taskMap || rot.bestByTask || rot.routes || {},
      history: Array.isArray(rot.history) ? rot.history : []
    };

    // Initialize default benchmark node selection once (all online Ollama nodes)
    if (!state.benchNodesInitialized && state.nodes.length > 0) {
      const ollamaOnline = state.nodes.filter((n) => n.online && n.ollamaCapable && n.ollamaAvailable);
      if (ollamaOnline.length > 0) {
        ollamaOnline.forEach((n) => state.selectedBenchNodes.add(n.nodeId));
        state.benchNodesInitialized = true;
      }
    }
  }

  // =========================================================================
  // Polling & Lifecycle (Fast 2s when jobs active, 6s idle, 0 when hidden)
  // =========================================================================
  function hasActiveJobs() {
    const all = [
      ...(state.jobs.benchmarks || []),
      ...(state.jobs.transfers || []),
      ...(state.jobs.pulls || [])
    ];
    return all.some((j) => isJobActiveStatus(j.status));
  }

  function isTabVisible() {
    const pane = $('tab-model-lab');
    return Boolean(pane && !pane.classList.contains('hidden'));
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function scheduleNextPoll() {
    stopPolling();
    if (!isTabVisible()) {
      state.visible = false;
      return;
    }
    const active = hasActiveJobs();
    const delay = active ? 2000 : 6000;
    state.pollTimer = setTimeout(async () => {
      if (!isTabVisible()) return;
      if (active) {
        await refreshJobsOnly();
      } else {
        await refreshOverview(true);
      }
      scheduleNextPoll();
    }, delay);
  }

  async function refreshOverview(silent = false, forceRefresh = false) {
    if (state.loadingOverview) return;
    state.loadingOverview = true;
    try {
      const endpoint = forceRefresh ? '/api/model-lab/overview?refresh=1' : '/api/model-lab/overview';
      const data = await apiJson(endpoint);
      applyOverviewData(data);
      renderAllSections();
      if (!state.searchLoadedOnce) {
        state.searchLoadedOnce = true;
        runModelSearch(true);
      }
    } catch (err) {
      if (state.meshFallbackNodes.length > 0 && !state.overview) {
        applyOverviewData({ nodes: state.meshFallbackNodes });
        renderAllSections();
      }
      if (!silent) {
        toast(`⚠️ Chưa tải được Model Lab: ${err.message}`);
      }
    } finally {
      state.loadingOverview = false;
    }
  }

  async function refreshJobsOnly() {
    if (state.loadingJobs) return;
    state.loadingJobs = true;
    try {
      const data = await apiJson('/api/model-lab/jobs');
      const prevActive = hasActiveJobs();
      state.jobs = normalizeJobsPayload(data);
      const nowActive = hasActiveJobs();
      renderLiveJobsBanner();
      renderTransferJobs();
      // When any active job finishes, immediately pull fresh overview (ranks, benchmarks, installed models!)
      if (prevActive && !nowActive) {
        await refreshOverview(true);
      }
    } catch {
      // ignore transient jobs poll error
    } finally {
      state.loadingJobs = false;
    }
  }

  // =========================================================================
  // Rendering Helpers
  // =========================================================================
  function renderAllSections() {
    renderPolicyControls();
    renderSummaryStrip();
    renderLiveJobsBanner();
    renderNodesGrid();
    renderBenchLauncherSelectors();
    renderComparisonSection();
    renderLanTopology();
    renderTransferSelectors();
    renderTransferJobs();
    renderSearchNodeSelector();
    if (state.searchResults.length > 0) renderSearchResults();
    renderRotationSection();
  }

  function renderPolicyControls() {
    const maxSel = $('mlab-max-models');
    if (maxSel && document.activeElement !== maxSel) {
      const val = String(state.settings.maxModelsPerNode || 3);
      if (Array.from(maxSel.options).some((o) => o.value === val)) {
        maxSel.value = val;
      }
    }
    const autoChk = $('mlab-auto-prune');
    if (autoChk && document.activeElement !== autoChk) {
      autoChk.checked = Boolean(state.settings.autoPrune);
    }
  }

  function renderSummaryStrip() {
    const el = $('mlab-summary-strip');
    if (!el) return;
    const capable = state.nodes.filter((n) => n.ollamaCapable);
    const ollamaOnline = capable.filter((n) => n.online && n.ollamaAvailable);
    let totalModels = 0;
    let lockedCount = 0;
    let unlockedCount = 0;
    let benchmarkedCount = 0;
    for (const n of capable) {
      for (const m of n.models) {
        totalModels += 1;
        if (m.locked) lockedCount += 1;
        else unlockedCount += 1;
        if (m.benchmark && (m.benchmark.score > 0 || m.benchmark.tokensPerSec > 0)) benchmarkedCount += 1;
      }
    }

    el.innerHTML = `
      <div class="mlab-kpi">
        <span class="mlab-kpi-label">Máy Ollama Online</span>
        <span class="mlab-kpi-val primary">${ollamaOnline.length} / ${capable.length}</span>
      </div>
      <div class="mlab-kpi">
        <span class="mlab-kpi-label">Tổng Model đã cài</span>
        <span class="mlab-kpi-val">${totalModels}</span>
      </div>
      <div class="mlab-kpi">
        <span class="mlab-kpi-label">🔒 Model đã khóa</span>
        <span class="mlab-kpi-val primary">${lockedCount}</span>
      </div>
      <div class="mlab-kpi">
        <span class="mlab-kpi-label">🔓 AI quản lý (Top ${state.settings.maxModelsPerNode})</span>
        <span class="mlab-kpi-val accent">${unlockedCount}</span>
      </div>
      <div class="mlab-kpi">
        <span class="mlab-kpi-label">🧪 Đã Benchmark</span>
        <span class="mlab-kpi-val warn">${benchmarkedCount}</span>
      </div>
      <div class="mlab-kpi">
        <span class="mlab-kpi-label">🔄 Xoay Model</span>
        <span class="mlab-kpi-val ${state.rotation.enabled ? 'accent' : ''}">${state.rotation.enabled ? 'Đang bật' : 'Tắt'}</span>
      </div>`;
  }

  function renderJobProgressCard(job, kind) {
    const status = String(job.status || 'running').toLowerCase();
    const active = isJobActiveStatus(status);
    const isErr = status === 'error' || status === 'failed';
    const pct = Math.max(0, Math.min(100, Math.round(num(job.percent ?? job.progress ?? (status === 'done' || status === 'completed' ? 100 : 0), 0))));
    const pillCls = isErr ? 'pill-err' : (active ? 'pill-busy' : 'pill-ok');
    const pillText = isErr ? '❌ Lỗi' : (active ? `⏳ ${pct}%` : '✅ Hoàn tất');

    let icon = '🧪';
    let title = '';
    let extraBadgeHtml = '';
    const metaParts = [];

    if (kind === 'benchmark') {
      icon = '🧪';
      const targetStr = job.nodeName || findNodeName(state.nodes, job.nodeId) || (Array.isArray(job.nodeIds) ? `${job.nodeIds.length} máy` : 'Cụm');
      title = `Benchmark: ${job.model || job.currentModel || 'Đa model'} • ${targetStr}`;
      const dMethod = job.deliveryMethod || job.deliveryPlan?.method || '';
      if (dMethod === 'lan_p2p') {
        extraBadgeHtml = '<span class="mlab-route-pill is-lan">🏠 Tự gửi qua LAN</span>';
      } else if (dMethod === 'online_pull') {
        extraBadgeHtml = '<span class="mlab-route-pill is-wan">🌐 Tự tải online</span>';
      } else if (dMethod === 'local_cached') {
        extraBadgeHtml = '<span class="mlab-chip mlab-chip-keep">⚡ Đã có sẵn</span>';
      }
      if (job.stage || job.message || job.currentStep) metaParts.push(job.stage || job.message || job.currentStep);
      if (job.profile) metaParts.push(`Gói: ${job.profile}`);
      if (job.completedCount != null && job.totalCount != null) metaParts.push(`Tiến độ: ${job.completedCount}/${job.totalCount}`);
    } else if (kind === 'transfer') {
      icon = '📡';
      const srcName = job.sourceNodeName || findNodeName(state.nodes, job.sourceNodeId);
      const dstName = job.targetNodeName || findNodeName(state.nodes, job.targetNodeId);
      title = `LAN P2P Transfer: ${job.model || ''} (${srcName} → ${dstName})`;
      if (job.trigger === 'auto-lan' || job.auto === true) {
        extraBadgeHtml = '<span class="mlab-route-pill is-lan">🏠 Tự động qua LAN</span>';
      }
      const doneGb = job.transferredGb != null ? num(job.transferredGb, 0) : (num(job.transferredBytes, 0) / 1024 / 1024 / 1024);
      const totGb = job.totalGb != null ? num(job.totalGb, 0) : (num(job.totalBytes, 0) / 1024 / 1024 / 1024);
      if (totGb > 0) metaParts.push(`📦 ${doneGb.toFixed(2)} / ${totGb.toFixed(2)} GB`);
      if (num(job.speedMbps ?? job.speedMBs, 0) > 0) metaParts.push(`⚡ ${num(job.speedMbps ?? job.speedMBs, 0).toFixed(1)} MB/s`);
      if (num(job.skippedBlobs ?? job.dedupBlobs, 0) > 0) metaParts.push(`♻️ Bỏ qua ${num(job.skippedBlobs ?? job.dedupBlobs, 0)} blob trùng`);
      if (job.stage && job.stage !== job.message && !isErr) metaParts.push(job.stage);
      if (job.message && !isErr) metaParts.push(job.message);
    } else {
      icon = '⬇️';
      const dstName = job.nodeName || findNodeName(state.nodes, job.nodeId);
      title = `Tải Model: ${job.model || ''} → ${dstName}`;
      if (job.deliveryMethod === 'lan_p2p') {
        extraBadgeHtml = '<span class="mlab-route-pill is-lan">🏠 Tự động qua LAN</span>';
      }
      if (job.stage || job.message) metaParts.push(job.stage || job.message);
      if (job.locked || job.autoLock) metaParts.push('🔒 Tự khóa sau khi tải');
    }

    if (job.error) metaParts.push(`Lỗi: ${job.error}`);

    const barCls = isErr ? 'danger' : (active && pct === 0 ? 'indeterminate' : '');
    return `
      <div class="mlab-job-row">
        <div class="mlab-job-top">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <strong>${icon} ${esc(title)}</strong>
            ${extraBadgeHtml}
          </div>
          <span class="pill ${pillCls}">${esc(pillText)}</span>
        </div>
        <div class="mlab-progress">
          <div class="mlab-progress-fill ${barCls}" style="width:${pct}%"></div>
        </div>
        ${metaParts.length ? `<div class="mlab-job-meta">${metaParts.map((p) => `<span>${esc(p)}</span>`).join('')}</div>` : ''}
      </div>`;
  }

  function renderLiveJobsBanner() {
    const el = $('mlab-live-jobs');
    if (!el) return;
    const now = Date.now();
    const isFresh = (j) => {
      if (isJobActiveStatus(j.status)) return true;
      const t = Date.parse(j.updatedAt || j.completedAt || j.finishedAt || '');
      return Number.isFinite(t) && (now - t) < 45000;
    };

    const items = [
      ...(state.jobs.benchmarks || []).filter(isFresh).map((j) => ({ j, kind: 'benchmark' })),
      ...(state.jobs.transfers || []).filter(isFresh).map((j) => ({ j, kind: 'transfer' })),
      ...(state.jobs.pulls || []).filter(isFresh).map((j) => ({ j, kind: 'pull' }))
    ];

    const fp = JSON.stringify(items.map(({ j, kind }) => [kind, j.id || j.jobId, j.status, j.percent, j.progress, j.speedMbps, j.speedMBs, j.transferredBytes, j.stage, j.deliveryMethod, j.trigger, j.auto, j.message, j.error]));
    if (fp === state.lastJobsFp) return;
    state.lastJobsFp = fp;

    if (items.length === 0) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }

    const activeCount = items.filter(({ j }) => isJobActiveStatus(j.status)).length;
    el.classList.remove('hidden');
    el.innerHTML = `
      <div class="mlab-live-jobs-head">
        <strong>⚡ Tiến trình trực tiếp (${activeCount > 0 ? `${activeCount} đang chạy` : 'Vừa hoàn tất'})</strong>
        <span class="muted small-text" style="margin:0;">Tự cập nhật mỗi 2 giây</span>
      </div>
      ${items.map(({ j, kind }) => renderJobProgressCard(j, kind)).join('')}`;
  }

  function renderNodesGrid() {
    const grid = $('mlab-nodes-grid');
    const nonBox = $('mlab-non-ollama-box');
    if (!grid) return;

    const capable = state.nodes.filter((n) => n.ollamaCapable);
    const nonCapable = state.nodes.filter((n) => !n.ollamaCapable);
    const maxM = state.settings.maxModelsPerNode || 3;

    const fp = JSON.stringify({ maxM, capable, nonCapable: nonCapable.map((n) => [n.nodeId, n.nodeName, n.online]) });
    if (fp === state.lastNodesFp) return;
    state.lastNodesFp = fp;

    if (capable.length === 0) {
      grid.innerHTML = '<div class="mlab-empty">Chưa phát hiện máy tính hỗ trợ Ollama nào trong mạng TunLink.</div>';
    } else {
      grid.innerHTML = capable.map((node) => {
        const total = node.models.length;
        const lockedCnt = node.quota?.lockedCount ?? node.models.filter((m) => m.locked).length;
        const unlockedCnt = total - lockedCnt;
        const quotaPct = Math.min(100, Math.round((total / Math.max(1, maxM)) * 100));
        const overQuota = total > maxM;
        const quotaBarCls = overQuota ? 'danger' : (total === maxM ? 'warn' : '');

        const ollamaStatusPill = !node.online
          ? '<span class="pill pill-off">● Offline</span>'
          : node.ollamaAvailable
          ? `<span class="pill pill-ok">🟢 Ollama Online</span>`
          : `<span class="pill pill-err">⭕ Ollama đang tắt</span>`;

        const routePill = node.isLan
          ? '<span class="mlab-route-pill is-lan">🏠 LAN nội bộ</span>'
          : node.online
          ? `<span class="mlab-route-pill is-wan">🌐 ${esc(node.connectionLabel)}</span>`
          : '';

        const quickActions = !node.online
          ? ''
          : !node.ollamaAvailable
          ? `<button type="button" class="btn btn-accent btn-xs" data-action="start-ollama" data-node-id="${esc(node.nodeId)}">▶ Bật Ollama</button>
             <button type="button" class="btn btn-ghost btn-xs" data-action="recheck-ollama" data-node-id="${esc(node.nodeId)}">🔄 Kiểm tra lại</button>`
          : `
            <button type="button" class="btn btn-secondary btn-xs" data-action="bench-node-all" data-node-id="${esc(node.nodeId)}" ${total === 0 ? 'disabled' : ''}>🧪 Test tất cả model máy này</button>
            <button type="button" class="btn btn-warn-xs" data-action="prune-node" data-node-id="${esc(node.nodeId)}" ${unlockedCnt === 0 ? 'disabled title="Không có model mở khóa để AI lọc"' : ''}>🧹 AI lọc Top ${maxM} máy này</button>`;

        const modelsHtml = total === 0
          ? `<div class="mlab-empty">${node.ollamaAvailable ? 'Máy này chưa cài model Ollama nào. Chọn máy này để Test hoặc Tải — TunLink sẽ tự gửi qua LAN nếu máy nội bộ có sẵn!' : 'Bật Ollama để quản lý & benchmark model trên máy này.'}</div>`
          : `<div class="mlab-models-list">${node.models.map((m) => renderModelRow(node, m, maxM)).join('')}</div>`;

        return `
          <div class="mlab-node-card ${node.online ? '' : 'offline'}">
            <div class="mlab-node-head">
              <div class="mlab-node-ident">
                <div class="mlab-node-name-row">
                  <span class="mlab-node-name">${node.platform === 'linux' ? '🐧' : node.platform === 'darwin' ? '🍎' : '🪟'} ${esc(node.nodeName)}${node.isLocal ? ' <span class="tag tag-blue">Máy này</span>' : ''}</span>
                  ${ollamaStatusPill}
                  ${routePill}
                </div>
                <div class="mlab-node-hw">
                  🎮 GPU: <strong>${esc(node.gpuName)}</strong> (${node.vramGb > 0 ? `${node.vramGb.toFixed(1)} GB VRAM` : 'No dGPU'}) • 🧠 RAM: <strong>${Math.round(node.ramGb)} GB</strong>
                </div>
              </div>
              <div class="btn-group">${quickActions}</div>
            </div>

            <div class="mlab-quota-box">
              <div class="mlab-quota-top">
                <span>📊 Hạn mức lưu trữ: <strong style="color:${overQuota ? 'var(--danger-ink)' : 'var(--accent-ink)'}">${total} / ${maxM} model</strong>${overQuota ? ` <span class="pill pill-busy" style="margin-left:4px;">Vượt +${total - maxM}</span>` : ''}</span>
                <div class="mlab-quota-badges">
                  <span class="mlab-chip mlab-chip-locked">🔒 ${lockedCnt} khóa</span>
                  <span class="mlab-chip mlab-chip-unlocked">🔓 ${unlockedCnt} AI quản lý</span>
                </div>
              </div>
              <div class="mlab-progress">
                <div class="mlab-progress-fill ${quotaBarCls}" style="width:${quotaPct}%"></div>
              </div>
            </div>

            ${modelsHtml}
          </div>`;
      }).join('');
    }

    if (nonBox) {
      if (nonCapable.length > 0) {
        nonBox.classList.remove('hidden');
        nonBox.innerHTML = `📱 <strong>Thiết bị di động / không chạy Ollama (${nonCapable.length}):</strong> ${nonCapable.map((n) => `${esc(n.nodeName)} (${n.online ? 'Online' : 'Offline'})`).join(', ')} — các thiết bị này không lưu model Local AI mà tự dùng chung model tối ưu từ cụm máy tính phía trên.`;
      } else {
        nonBox.classList.add('hidden');
        nonBox.innerHTML = '';
      }
    }
  }

  function renderModelRow(node, m, maxM) {
    const b = m.benchmark;
    const hasBench = Boolean(b && (b.score > 0 || b.tokensPerSec > 0));
    const grade = hasBench ? gradeFromScore(b.score, b.grade) : '';
    const rankNum = m.rank;
    let rankBadge = '<span class="mlab-rank mlab-rank-untested">Chưa xếp hạng</span>';
    if (!m.locked && (m.inTopQuota === false || m.aiDecision === 'evict')) {
      rankBadge = `<span class="mlab-rank mlab-rank-out">Ngoài Top ${maxM}${rankNum >= 1 ? ` (#${rankNum})` : ''}</span>`;
    } else if (rankNum != null && rankNum >= 1) {
      if (rankNum === 1) rankBadge = '<span class="mlab-rank mlab-rank-1">🥇 #1</span>';
      else if (rankNum === 2) rankBadge = '<span class="mlab-rank mlab-rank-2">🥈 #2</span>';
      else if (rankNum === 3 && maxM >= 3) rankBadge = '<span class="mlab-rank mlab-rank-3">🥉 #3</span>';
      else if (rankNum <= maxM) rankBadge = `<span class="mlab-rank mlab-rank-2">#${rankNum}</span>`;
      else if (m.locked) rankBadge = `<span class="mlab-rank mlab-rank-2">🔒 Hạng #${rankNum}</span>`;
      else rankBadge = `<span class="mlab-rank mlab-rank-out">Ngoài Top ${maxM} (#${rankNum})</span>`;
    }

    const lockBadge = m.locked
      ? `<span class="mlab-chip mlab-chip-locked" title="${esc(m.lockReason || 'Model đã khóa — AI tuyệt đối không xóa')}">🔒 Đã khóa — Không xóa</span>`
      : `<span class="mlab-chip mlab-chip-unlocked" title="AI được phép giữ trong Top ${maxM} hoặc tự dọn nếu yếu hơn">🔓 Mở khóa — AI quản lý</span>`;

    const loadedBadge = (m.loaded || m.active)
      ? '<span class="mlab-chip mlab-chip-loaded">🟢 Đang nạp VRAM</span>'
      : '';

    let decisionBadge = '';
    if (m.aiDecision === 'protected' || m.locked) {
      decisionBadge = `<span class="mlab-chip mlab-chip-protect" title="${esc(m.aiDecisionReason || 'Được khóa bảo vệ')}">🔒 Bảo vệ</span>`;
    } else if (m.aiDecision === 'evict') {
      decisionBadge = `<span class="mlab-chip mlab-chip-evict" title="${esc(m.aiDecisionReason || `Ngoài Top ${maxM}`)}">⚠️ AI đề xuất xóa</span>`;
    } else {
      decisionBadge = `<span class="mlab-chip mlab-chip-keep" title="${esc(m.aiDecisionReason || `Nằm trong Top ${maxM}`)}">🤖 AI giữ</span>`;
    }

    const rowCls = [
      'mlab-model-row',
      m.locked ? 'is-locked' : '',
      (!m.locked && m.aiDecision === 'evict') ? 'is-evict' : '',
      (m.loaded || m.active) ? 'is-loaded' : ''
    ].filter(Boolean).join(' ');

    const metricsHtml = hasBench
      ? `
        <div class="mlab-metrics-strip">
          <span class="mlab-grade grade-${esc(grade || 'B')}">${esc(grade || '?')} • ${fmtNum(b.score, 1)}đ</span>
          <span class="mlab-metric-pill">⚡ <strong>${fmtNum(b.tokensPerSec, 1)}</strong> tok/s</span>
          <span class="mlab-metric-pill">⏱️ TTFT <strong>${Math.round(b.ttftMs)}</strong> ms</span>
          <span class="mlab-metric-pill">💾 VRAM <strong>${fmtGb(b.vramGb || m.vramGb || m.sizeGb)}</strong></span>
          <span class="mlab-metric-pill">🎯 Chất lượng <strong>${Math.round(b.qualityScore)}/100</strong></span>
          ${decisionBadge}
        </div>`
      : `
        <div class="mlab-metrics-strip">
          <span class="mlab-metric-pill muted">⏳ Chưa chạy Benchmark — bấm <strong>🧪 Test</strong> để chấm điểm</span>
          ${m.sizeGb > 0 ? `<span class="mlab-metric-pill">💿 Đĩa <strong>${fmtGb(m.sizeGb)}</strong></span>` : ''}
          ${decisionBadge}
        </div>`;

    const disabledOffline = (!node.online || !node.ollamaAvailable) ? 'disabled' : '';
    const deleteDisabled = m.locked || !node.online || !node.ollamaAvailable;
    const deleteTitle = m.locked
      ? '🔒 Model đang khóa bảo vệ — Hãy bấm "🔓 Mở khóa" trước nếu muốn xóa'
      : 'Xóa model khỏi máy này';

    return `
      <div class="${rowCls}">
        <div class="mlab-model-top">
          <div class="mlab-model-title-wrap">
            ${rankBadge}
            <span class="mlab-model-name">${esc(m.name)}</span>
            ${m.parameterSize ? `<span class="tag">${esc(m.parameterSize)}</span>` : ''}
            ${m.quantization ? `<span class="tag">${esc(m.quantization)}</span>` : ''}
            ${m.sizeGb > 0 ? `<span class="tag">${fmtGb(m.sizeGb)}</span>` : ''}
            ${lockBadge}
            ${loadedBadge}
          </div>
        </div>
        ${metricsHtml}
        <div class="mlab-model-actions">
          <button type="button" class="btn btn-primary btn-xs" data-action="bench-one" data-node-id="${esc(node.nodeId)}" data-model="${esc(m.name)}" ${disabledOffline}>🧪 Test</button>
          <button type="button" class="btn ${m.locked ? 'btn-secondary' : 'btn-ghost'} btn-xs" data-action="toggle-lock" data-node-id="${esc(node.nodeId)}" data-model="${esc(m.name)}" data-locked="${m.locked ? '1' : '0'}" title="${m.locked ? 'Mở khóa để AI có thể tự giữ/xóa theo Top quota' : 'Khóa bảo vệ — AI tuyệt đối không xóa model này'}">${m.locked ? '🔓 Mở khóa' : '🔒 Khóa'}</button>
          <button type="button" class="btn btn-accent btn-xs" data-action="test-on-other-machines" data-node-id="${esc(node.nodeId)}" data-model="${esc(m.name)}" ${!node.online ? 'disabled' : ''} title="Tự động gửi qua mạng LAN (nếu cùng LAN) hoặc tải online rồi chạy Benchmark trên máy khác">🧪 Test trên máy khác</button>
          <button type="button" class="btn btn-ghost btn-xs" data-action="activate-model" data-node-id="${esc(node.nodeId)}" data-model="${esc(m.name)}" ${disabledOffline}>⚡ Dùng ngay</button>
          <button type="button" class="btn btn-danger-xs" data-action="delete-model" data-node-id="${esc(node.nodeId)}" data-model="${esc(m.name)}" ${deleteDisabled ? 'disabled' : ''} title="${esc(deleteTitle)}">${m.locked ? '🔒 Đã khóa' : '🗑️ Xóa'}</button>
        </div>
      </div>`;
  }

  // =========================================================================
  // Section 3: Benchmark Launcher & Comparison Matrix
  // =========================================================================
  function getSelectedBenchmarkModel() {
    const customModel = ($('mlab-bench-model-custom')?.value || '').trim();
    const selModel = ($('mlab-bench-model-select')?.value || '').trim();
    return customModel || selModel;
  }

  function renderBenchDeliveryPreview() {
    const box = $('mlab-bench-delivery-preview');
    if (!box) return;
    const model = getSelectedBenchmarkModel();
    const ollamaNodes = state.nodes.filter((n) => n.online && n.ollamaCapable && n.ollamaAvailable);
    const selectedNodes = ollamaNodes.filter((n) => state.selectedBenchNodes.has(n.nodeId));

    if (!model || selectedNodes.length === 0) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }

    let cachedCount = 0;
    let lanCount = 0;
    let wanCount = 0;

    const rowsHtml = selectedNodes.map((node) => {
      const plan = computeNodeDeliveryPlan(node, model);
      if (plan.method === 'local_cached') cachedCount += 1;
      else if (plan.method === 'lan_p2p') lanCount += 1;
      else wanCount += 1;

      const routeTag = node.isLan
        ? '<span class="mlab-route-pill is-lan">🏠 LAN</span>'
        : `<span class="mlab-route-pill is-wan">🌐 ${esc(node.connectionLabel)}</span>`;

      return `
        <div class="mlab-delivery-row ${esc(plan.cls)}">
          <div class="mlab-delivery-node">
            <strong>${esc(node.nodeName)}</strong>
            ${routeTag}
          </div>
          <div class="mlab-delivery-plan">${esc(plan.text)}</div>
        </div>`;
    }).join('');

    const badges = [];
    if (cachedCount > 0) badges.push(`<span class="mlab-chip mlab-chip-keep">⚡ ${cachedCount} có sẵn</span>`);
    if (lanCount > 0) badges.push(`<span class="mlab-route-pill is-lan">📡 ${lanCount} tự gửi LAN</span>`);
    if (wanCount > 0) badges.push(`<span class="mlab-route-pill is-wan">🌐 ${wanCount} tự tải online</span>`);

    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="mlab-delivery-preview-head">
        <span>🚚 Kế hoạch phân phối tự động cho <code>${esc(model)}</code> (${selectedNodes.length} máy):</span>
        <div class="btn-group">${badges.join('')}</div>
      </div>
      <div class="mlab-delivery-list">${rowsHtml}</div>`;
  }

  function renderBenchLauncherSelectors() {
    const box = $('mlab-bench-nodes');
    const ollamaNodes = state.nodes.filter((n) => n.online && n.ollamaCapable && n.ollamaAvailable);

    if (box) {
      if (ollamaNodes.length === 0) {
        box.innerHTML = '<span class="muted small-text">Chưa có máy Ollama nào đang Online.</span>';
      } else {
        const html = ollamaNodes.map((n) => {
          const checked = state.selectedBenchNodes.has(n.nodeId) ? 'checked' : '';
          const routeTag = n.isLan
            ? '<span class="mlab-route-pill is-lan">🏠 LAN</span>'
            : '<span class="mlab-route-pill is-wan">🌐 Internet</span>';
          return `
            <label class="mlab-node-check-pill">
              <input type="checkbox" class="mlab-bench-node-chk" value="${esc(n.nodeId)}" ${checked} />
              <span><strong>${esc(n.nodeName)}</strong> ${routeTag} <span class="muted">(${n.vramGb > 0 ? `${n.vramGb.toFixed(0)}GB VRAM` : `${Math.round(n.ramGb)}GB RAM`} • ${n.models.length} model)</span></span>
            </label>`;
        }).join('');
        if (box.dataset.fp !== html) {
          box.dataset.fp = html;
          box.innerHTML = html;
        }
      }
    }

    const modelSel = $('mlab-bench-model-select');
    if (modelSel && document.activeElement !== modelSel) {
      const prev = modelSel.value;
      const modelSet = new Map();
      // Gather models across ALL capable cluster nodes so users can pick any model to auto-deliver to any target node
      const allCapable = state.nodes.filter((n) => n.ollamaCapable);
      for (const n of allCapable) {
        for (const m of n.models) {
          const info = modelSet.get(m.name) || { count: 0, hasLanOnline: false };
          info.count += 1;
          if (n.online && n.isLan) info.hasLanOnline = true;
          modelSet.set(m.name, info);
        }
      }
      const entries = Array.from(modelSet.entries()).sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]));
      const opts = ['<option value="">-- Chọn model đã cài --</option>'].concat(
        entries.map(([name, info]) => `<option value="${esc(name)}">${esc(name)} (${info.count} máy có sẵn${info.hasLanOnline ? ' • 🏠 LAN' : ''})</option>`)
      );
      const nextHtml = opts.join('');
      if (modelSel.dataset.fp !== nextHtml) {
        modelSel.dataset.fp = nextHtml;
        modelSel.innerHTML = nextHtml;
        if (prev && entries.some(([name]) => name === prev)) {
          modelSel.value = prev;
        } else if (entries.length > 0 && !prev) {
          modelSel.value = entries[0][0];
        }
      }
    }

    renderBenchDeliveryPreview();
  }

  function renderComparisonSection() {
    const filterSel = $('mlab-compare-filter-model');
    const sortSel = $('mlab-compare-sort');
    const body = $('mlab-comparison-body');
    if (!body) return;

    const allModels = Array.from(new Set(state.comparison.map((r) => r.model))).sort();
    if (filterSel && document.activeElement !== filterSel) {
      const prev = filterSel.value || 'all';
      const opts = ['<option value="all">Tất cả model đã test</option>'].concat(
        allModels.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`)
      ).join('');
      if (filterSel.dataset.fp !== opts) {
        filterSel.dataset.fp = opts;
        filterSel.innerHTML = opts;
        filterSel.value = (prev === 'all' || allModels.includes(prev)) ? prev : 'all';
      }
    }

    const filterVal = filterSel ? filterSel.value : 'all';
    const sortVal = sortSel ? sortSel.value : 'score';

    const filtered = state.comparison.filter((r) => filterVal === 'all' || r.model === filterVal);
    const sorted = [...filtered].sort((a, b) => {
      if (sortVal === 'tps') return b.tokensPerSec - a.tokensPerSec;
      if (sortVal === 'ttft') return (a.ttftMs || 999999) - (b.ttftMs || 999999);
      if (sortVal === 'quality') return b.qualityScore - a.qualityScore;
      return b.score - a.score;
    });

    const fp = JSON.stringify({
      filterVal,
      sortVal,
      expanded: Array.from(state.expandedCompareKeys),
      rows: sorted
    });
    if (fp === state.lastCompareFp) return;
    state.lastCompareFp = fp;

    if (sorted.length === 0) {
      body.innerHTML = '<div class="mlab-empty">Chưa có kết quả Benchmark nào. Hãy chọn máy + model phía trên và bấm <strong>🚀 Chạy Benchmark So sánh</strong>!</div>';
      return;
    }

    const maxTps = Math.max(1, ...sorted.map((r) => r.tokensPerSec || 0));

    const rowsHtml = sorted.map((r) => {
      const rowKey = `${r.nodeId}::${r.model}`;
      const expanded = state.expandedCompareKeys.has(rowKey);
      const scorePct = Math.max(0, Math.min(100, Math.round(r.score)));
      const tpsPct = Math.max(4, Math.min(100, Math.round((r.tokensPerSec / maxTps) * 100)));
      const loadSec = r.loadTimeMs > 0 ? `${(r.loadTimeMs / 1000).toFixed(2)}s` : '—';
      const hasBreakdown = Array.isArray(r.tests) && r.tests.length > 0;

      const mainRow = `
        <tr class="${r.isBest ? 'is-winner' : ''}">
          <td>
            <div style="font-family:var(--font-mono);font-weight:700;color:var(--text-strong);">${esc(r.model)}</div>
            ${r.testedAt ? `<div class="muted" style="font-size:0.71rem;">${esc(fmtTime(r.testedAt))}${r.profile ? ` • ${esc(r.profile)}` : ''}</div>` : ''}
          </td>
          <td>
            <strong>${esc(r.nodeName)}</strong>
            <div class="muted" style="font-size:0.73rem;">${esc(r.gpuName || 'CPU')}${r.vramTotalGb > 0 ? ` (${r.vramTotalGb.toFixed(0)}GB)` : ''}</div>
          </td>
          <td class="mlab-bar-cell">
            <div class="mlab-bar-num">
              <span>${fmtNum(r.score, 1)}</span>
              <span class="muted" style="font-size:0.71rem;">/100</span>
            </div>
            <div class="mlab-mini-bar"><span style="width:${scorePct}%"></span></div>
          </td>
          <td class="mlab-bar-cell">
            <div class="mlab-bar-num">
              <span>${fmtNum(r.tokensPerSec, 1)}</span>
              <span class="muted" style="font-size:0.71rem;">tok/s</span>
            </div>
            <div class="mlab-mini-bar speed"><span style="width:${tpsPct}%"></span></div>
          </td>
          <td><strong>${r.ttftMs > 0 ? `${Math.round(r.ttftMs)} ms` : '—'}</strong></td>
          <td>${esc(loadSec)}</td>
          <td><strong>${r.qualityScore > 0 ? `${Math.round(r.qualityScore)}/100` : '—'}</strong></td>
          <td>${fmtGb(r.vramGb)}</td>
          <td><span class="mlab-grade grade-${esc(r.grade || 'B')}">${esc(r.grade || '—')}</span></td>
          <td>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${r.isBest ? '<span class="mlab-winner-badge">👑 Tối ưu nhất</span>' : '<span class="muted">—</span>'}
              <button type="button" class="btn btn-ghost btn-xs" data-action="toggle-breakdown" data-row-key="${esc(rowKey)}">${expanded ? '▲ Ẩn' : '🔎 Chi tiết'}</button>
            </div>
          </td>
        </tr>`;

      if (!expanded) return mainRow;

      const breakdownCards = hasBreakdown
        ? r.tests.map((t) => {
            const lbl = t.label || (t.category === 'coding' ? '💻 Coding' : t.category === 'reasoning' ? '🧠 Suy luận' : '⚡ Chat nhanh');
            return `
              <div class="mlab-breakdown-card">
                <strong>${esc(lbl)}</strong>
                <div>⚡ Tốc độ: <b>${fmtNum(t.tokensPerSec ?? t.tps, 1)} tok/s</b></div>
                <div>⏱️ TTFT: <b>${Math.round(num(t.ttftMs ?? t.ttft, 0))} ms</b></div>
                <div>🎯 Chất lượng: <b>${Math.round(num(t.qualityScore ?? t.quality, 0))}/100</b> • Điểm: <b>${fmtNum(t.score ?? t.qualityScore, 1)}</b></div>
              </div>`;
          }).join('')
        : `
          <div class="mlab-breakdown-card"><strong>⚡ Chat nhanh</strong><div>Tốc độ trung bình: <b>${fmtNum(r.tokensPerSec, 1)} tok/s</b> • TTFT: <b>${Math.round(r.ttftMs)} ms</b></div></div>
          <div class="mlab-breakdown-card"><strong>💻 Coding &amp; Suy luận</strong><div>Điểm chất lượng tổng hợp: <b>${Math.round(r.qualityScore)}/100</b> • Hạng <b>${esc(r.grade)}</b></div></div>
          <div class="mlab-breakdown-card"><strong>💾 Tài nguyên</strong><div>VRAM sử dụng: <b>${fmtGb(r.vramGb)}</b> • Thời gian nạp: <b>${esc(loadSec)}</b></div></div>`;

      return `${mainRow}
        <tr class="mlab-breakdown-row">
          <td colspan="10">
            <div class="mlab-breakdown-grid">${breakdownCards}</div>
          </td>
        </tr>`;
    }).join('');

    body.innerHTML = `
      <div class="mlab-table-wrap">
        <table class="mlab-table">
          <thead>
            <tr>
              <th>Model</th>
              <th>Máy &amp; GPU</th>
              <th>Điểm hiệu quả</th>
              <th>Tốc độ</th>
              <th>TTFT</th>
              <th>Nạp Model</th>
              <th>Chất lượng</th>
              <th>VRAM</th>
              <th>Hạng</th>
              <th>Máy tối ưu nhất</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`;
  }

  // =========================================================================
  // Section 4: Automatic LAN Delivery Topology & Manual Transfer
  // =========================================================================
  function renderLanTopology() {
    const el = $('mlab-lan-topology');
    if (!el) return;
    const capable = state.nodes.filter((n) => n.ollamaCapable);
    if (capable.length === 0) {
      el.innerHTML = '<div class="mlab-empty">Chưa phát hiện máy Ollama nào trong cụm TunLink.</div>';
      return;
    }

    const lanOnline = capable.filter((n) => n.online && n.isLan);
    const wanOnline = capable.filter((n) => n.online && !n.isLan);

    let summaryText = '';
    if (lanOnline.length >= 2) {
      summaryText = `✅ Phát hiện <strong>${lanOnline.length} máy cùng mạng LAN</strong> (${lanOnline.map((n) => esc(n.nodeName)).join(', ')}) — sẵn sàng tự động gửi P2P nội bộ (<strong>0 MB Internet</strong>).`;
    } else if (lanOnline.length === 1 && wanOnline.length > 0) {
      summaryText = `ℹ️ Hiện có <strong>1 máy LAN nội bộ</strong> (${esc(lanOnline[0].nodeName)}) và <strong>${wanOnline.length} máy qua Internet</strong> — các máy qua Internet sẽ tự tải online trực tiếp để tiết kiệm băng thông.`;
    } else if (lanOnline.length === 1) {
      summaryText = `ℹ️ Hiện có <strong>1 máy Ollama Online</strong> trong mạng LAN (${esc(lanOnline[0].nodeName)}). Khi máy khác cùng mạng LAN Online, TunLink sẽ tự gửi model qua LAN.`;
    } else {
      summaryText = '⚠️ Hiện chưa có máy Ollama nào Online.';
    }

    const chipsHtml = capable.map((n) => {
      const cls = !n.online ? 'is-offline' : (n.isLan ? 'is-lan' : 'is-wan');
      const osIcon = n.platform === 'linux' ? '🐧' : n.platform === 'darwin' ? '🍎' : '🪟';
      const badgeHtml = !n.online
        ? '<span class="pill pill-off">● Offline</span>'
        : n.isLan
        ? '<span class="mlab-route-pill is-lan">🏠 Cùng mạng LAN — Tự gửi P2P</span>'
        : `<span class="mlab-route-pill is-wan">🌐 ${esc(n.connectionLabel)} — Tự tải online</span>`;
      return `
        <div class="mlab-topo-chip ${cls}">
          <div class="mlab-topo-chip-top">
            <strong>${osIcon} ${esc(n.nodeName)}${n.isLocal ? ' <span class="tag tag-blue">Máy này</span>' : ''}</strong>
            ${badgeHtml}
          </div>
          <div class="muted small-text" style="margin:0;">
            ${n.models.length} model • ${n.vramGb > 0 ? `${n.vramGb.toFixed(0)}GB VRAM` : `${Math.round(n.ramGb)}GB RAM`} • ${n.online ? (n.ollamaAvailable ? 'Ollama Online' : 'Ollama đang tắt') : 'Offline'}
          </div>
        </div>`;
    }).join('');

    el.innerHTML = `
      <div class="mlab-topo-summary">${summaryText}</div>
      <div class="mlab-topo-grid">${chipsHtml}</div>`;
  }

  function renderTransferSelectors() {
    const srcSel = $('mlab-tx-source');
    const dstSel = $('mlab-tx-target');
    if (!srcSel || !dstSel) return;

    const capable = state.nodes.filter((n) => n.online && n.ollamaCapable);
    const prevSrc = srcSel.value;
    const prevDst = dstSel.value;

    const srcHtml = capable.length
      ? capable.map((n) => `<option value="${esc(n.nodeId)}">${esc(n.nodeName)} [${n.isLan ? '🏠 LAN' : '🌐 Internet'}] (${n.models.length} model • ${n.vramGb > 0 ? `${n.vramGb.toFixed(0)}GB VRAM` : `${Math.round(n.ramGb)}GB RAM`})</option>`).join('')
      : '<option value="">(Cần ít nhất 1 máy Online)</option>';

    if (document.activeElement !== srcSel && srcSel.dataset.fp !== srcHtml) {
      srcSel.dataset.fp = srcHtml;
      srcSel.innerHTML = srcHtml;
      if (prevSrc && capable.some((n) => n.nodeId === prevSrc)) {
        srcSel.value = prevSrc;
      } else {
        const withModels = capable.find((n) => n.models.length > 0);
        if (withModels) srcSel.value = withModels.nodeId;
      }
    }

    syncTransferModelsDropdown();

    const curSrc = srcSel.value;
    const dstHtml = capable.length >= 2
      ? capable.map((n) => {
          const same = n.nodeId === curSrc;
          return `<option value="${esc(n.nodeId)}" ${same ? 'disabled' : ''}>${esc(n.nodeName)} [${n.isLan ? '🏠 LAN' : '🌐 Internet'}]${same ? ' (Đang là máy nguồn)' : ` (${n.vramGb > 0 ? `${n.vramGb.toFixed(0)}GB VRAM` : `${Math.round(n.ramGb)}GB RAM`})`}</option>`;
        }).join('')
      : '<option value="">(Cần ít nhất 2 máy Ollama Online để gửi P2P)</option>';

    if (document.activeElement !== dstSel && dstSel.dataset.fp !== dstHtml) {
      dstSel.dataset.fp = dstHtml;
      dstSel.innerHTML = dstHtml;
      if (prevDst && prevDst !== curSrc && capable.some((n) => n.nodeId === prevDst)) {
        dstSel.value = prevDst;
      } else {
        const other = capable.find((n) => n.nodeId !== curSrc);
        if (other) dstSel.value = other.nodeId;
      }
    }
  }

  function syncTransferModelsDropdown(forceModelName) {
    const srcSel = $('mlab-tx-source');
    const modSel = $('mlab-tx-model');
    if (!srcSel || !modSel) return;

    const srcNode = state.nodes.find((n) => n.nodeId === srcSel.value);
    const models = srcNode?.models || [];
    const prev = forceModelName || modSel.value;

    const html = models.length
      ? models.map((m) => `<option value="${esc(m.name)}">${esc(m.name)}${m.sizeGb > 0 ? ` (${fmtGb(m.sizeGb)})` : ''}</option>`).join('')
      : '<option value="">(Máy nguồn chưa có model)</option>';

    if (document.activeElement !== modSel || forceModelName) {
      if (modSel.dataset.fp !== html) {
        modSel.dataset.fp = html;
        modSel.innerHTML = html;
      }
      if (prev && models.some((m) => m.name === prev)) {
        modSel.value = prev;
      }
    }
  }

  function renderTransferJobs() {
    const el = $('mlab-transfer-jobs');
    if (!el) return;
    const list = (state.jobs.transfers || []).slice(0, 6);
    if (list.length === 0) {
      el.innerHTML = '<div class="mlab-empty">Chưa có tiến trình gửi model qua LAN nào gần đây. Khi bạn bấm <strong>🧪 Test trên máy khác</strong> hoặc tải model đã có trong LAN, tiến trình gửi tự động sẽ hiện trực tiếp tại đây.</div>';
      return;
    }
    el.innerHTML = list.map((j) => renderJobProgressCard(j, 'transfer')).join('');
  }

  // =========================================================================
  // Section 5: Search & Pull Model (with Hardware Fit & Peer Dedup Shortcut)
  // =========================================================================
  function renderSearchNodeSelector() {
    const sel = $('mlab-search-node');
    if (!sel || document.activeElement === sel) return;
    const capable = state.nodes.filter((n) => n.ollamaCapable);
    const prev = sel.value;
    const html = capable.length
      ? capable.map((n) => `<option value="${esc(n.nodeId)}">${esc(n.nodeName)} [${n.isLan ? '🏠 LAN' : '🌐 Internet'}] (${n.vramGb > 0 ? `${n.vramGb.toFixed(0)}GB VRAM` : 'CPU'} / ${Math.round(n.ramGb)}GB RAM)${n.online ? '' : ' [Offline]'}</option>`).join('')
      : '<option value="">(Chưa có máy Ollama)</option>';

    if (sel.dataset.fp !== html) {
      sel.dataset.fp = html;
      sel.innerHTML = html;
      if (prev && capable.some((n) => n.nodeId === prev)) {
        sel.value = prev;
      } else {
        const firstOnline = capable.find((n) => n.online) || capable[0];
        if (firstOnline) sel.value = firstOnline.nodeId;
      }
    }
  }

  function computeHardwareFit(item, targetNode) {
    const rawFit = String(item.fit || item.compatibility || item.hardwareFit || '').toLowerCase();
    if (rawFit === 'vram' || rawFit === 'fits_vram' || rawFit === 'optimal' || rawFit === 'good') {
      return { cls: 'fit-vram', label: '✅ Vừa VRAM' };
    }
    if (rawFit === 'partial' || rawFit === 'hybrid' || rawFit === 'ram' || rawFit === 'warn') {
      return { cls: 'fit-hybrid', label: '⚠️ Chạy 1 phần RAM' };
    }
    if (rawFit === 'heavy' || rawFit === 'too_large' || rawFit === 'incompatible' || rawFit === 'bad') {
      return { cls: 'fit-heavy', label: '❌ Quá nặng' };
    }

    const sizeGb = num(item.sizeGb ?? item.diskGb ?? 0, 0);
    if (!targetNode || sizeGb <= 0) return { cls: 'fit-unknown', label: 'ℹ️ Chưa rõ' };
    const neededGb = sizeGb * 1.18;
    if (targetNode.vramGb > 0 && neededGb <= targetNode.vramGb * 0.92) {
      return { cls: 'fit-vram', label: '✅ Vừa VRAM' };
    }
    if (neededGb <= Math.max(targetNode.ramGb * 0.72, targetNode.vramGb + targetNode.ramGb * 0.55)) {
      return { cls: 'fit-hybrid', label: '⚠️ Chạy 1 phần RAM' };
    }
    return { cls: 'fit-heavy', label: '❌ Quá nặng' };
  }

  async function runModelSearch(silent = false) {
    const grid = $('mlab-search-results');
    const q = ($('mlab-search-input')?.value || '').trim();
    const nodeId = $('mlab-search-node')?.value || '';
    const cat = state.searchCategory || 'all';
    if (grid && !silent) {
      grid.innerHTML = '<div class="mlab-empty">🔍 Đang tìm kiếm model...</div>';
    }
    try {
      const qs = new URLSearchParams({ q, category: cat, nodeId });
      const data = await apiJson(`/api/model-lab/search?${qs.toString()}`);
      const list = Array.isArray(data) ? data : (data.results || data.models || []);
      state.searchResults = list;
      renderSearchResults();
    } catch (err) {
      if (grid) {
        grid.innerHTML = `<div class="mlab-empty">⚠️ Không thể tìm kiếm danh mục (${esc(err.message)}). Bạn vẫn có thể nhập trực tiếp tên model ở ô tải phía trên!</div>`;
      }
    }
  }

  function renderSearchResults() {
    const grid = $('mlab-search-results');
    if (!grid) return;
    const targetNodeId = $('mlab-search-node')?.value || '';
    const targetNode = state.nodes.find((n) => n.nodeId === targetNodeId);

    if (!state.searchResults || state.searchResults.length === 0) {
      grid.innerHTML = '<div class="mlab-empty">Không tìm thấy model phù hợp bộ lọc. Hãy thử từ khóa khác hoặc nhập tên model trực tiếp vào ô Tải ở trên!</div>';
      return;
    }

    grid.innerHTML = state.searchResults.map((item) => {
      const modelName = String(item.name || item.model || item.id || '');
      const sizeGb = num(item.sizeGb ?? item.diskGb ?? 0, 0);
      const params = item.parameterSize || item.params || '';
      const cats = Array.isArray(item.categories) ? item.categories : (item.category ? [item.category] : []);
      const fit = computeHardwareFit(item, targetNode);

      // Cross-reference which mesh nodes already have this model (with :latest normalization)
      // and distinguish same-LAN donors vs Internet peers!
      const installedNodes = [];
      const seenIds = new Set();
      if (Array.isArray(item.installedOn)) {
        for (const x of item.installedOn) {
          const nid = typeof x === 'string' ? x : x?.nodeId;
          if (!nid || seenIds.has(nid)) continue;
          const live = state.nodes.find((n) => n.nodeId === nid);
          seenIds.add(nid);
          installedNodes.push({
            nodeId: nid,
            nodeName: live?.nodeName || (typeof x === 'string' ? findNodeName(state.nodes, x) : (x.nodeName || findNodeName(state.nodes, nid))),
            isLan: live ? live.isLan : (typeof x?.isLan === 'boolean' ? x.isLan : x?.routeType === 'lan' || x?.routeType === 'self'),
            routeType: live ? live.routeType : (x?.routeType || 'lan'),
            online: live ? live.online : true
          });
        }
      }
      for (const n of state.nodes) {
        if (!seenIds.has(n.nodeId) && nodeHasModel(n, modelName)) {
          seenIds.add(n.nodeId);
          installedNodes.push({
            nodeId: n.nodeId,
            nodeName: n.nodeName,
            isLan: n.isLan,
            routeType: n.routeType,
            online: n.online
          });
        }
      }

      const alreadyOnTarget = Boolean(
        (targetNode && nodeHasModel(targetNode, modelName)) ||
        installedNodes.some((x) => x.nodeId === targetNodeId)
      );

      const targetIsLan = Boolean(targetNode?.isLan);
      const onlinePeers = installedNodes.filter((x) => x.nodeId !== targetNodeId && x.online !== false);

      const lanDonors = [];
      const lanDonorIds = new Set();
      if (targetIsLan) {
        for (const p of onlinePeers) {
          if (p.isLan && !lanDonorIds.has(p.nodeId)) {
            lanDonorIds.add(p.nodeId);
            lanDonors.push(p);
          }
        }
        if (Array.isArray(item.lanDonors)) {
          for (const d of item.lanDonors) {
            const did = d?.nodeId;
            if (!did || did === targetNodeId || lanDonorIds.has(did)) continue;
            const live = state.nodes.find((n) => n.nodeId === did);
            if (live && (!live.online || !live.isLan)) continue;
            lanDonorIds.add(did);
            lanDonors.push({ nodeId: did, nodeName: live?.nodeName || d.nodeName || findNodeName(state.nodes, did) });
          }
        }
      }

      const internetPeers = [];
      const wanPeerIds = new Set();
      for (const p of onlinePeers) {
        if (!lanDonorIds.has(p.nodeId) && !wanPeerIds.has(p.nodeId)) {
          wanPeerIds.add(p.nodeId);
          internetPeers.push(p);
        }
      }
      if (Array.isArray(item.internetPeers)) {
        for (const p of item.internetPeers) {
          const pid = p?.nodeId;
          if (!pid || pid === targetNodeId || lanDonorIds.has(pid) || wanPeerIds.has(pid)) continue;
          const live = state.nodes.find((n) => n.nodeId === pid);
          if (live && !live.online) continue;
          wanPeerIds.add(pid);
          internetPeers.push({ nodeId: pid, nodeName: live?.nodeName || p.nodeName || findNodeName(state.nodes, pid) });
        }
      }

      let lanDonor = lanDonors[0] || null;
      if (!lanDonor && targetIsLan && item.deliveryPlan?.method === 'lan_p2p' && item.deliveryPlan.donorNodeId && item.deliveryPlan.donorNodeId !== targetNodeId) {
        const live = state.nodes.find((n) => n.nodeId === item.deliveryPlan.donorNodeId);
        if (!live || (live.online && live.isLan)) {
          lanDonor = {
            nodeId: item.deliveryPlan.donorNodeId,
            nodeName: live?.nodeName || item.deliveryPlan.donorNodeName || findNodeName(state.nodes, item.deliveryPlan.donorNodeId)
          };
        }
      }

      let peerHtml = '';
      let primaryBtnCls = 'btn btn-primary btn-xs';
      let primaryBtnLabel = '⬇️ Tải Online & Khóa';

      if (alreadyOnTarget) {
        peerHtml = `<div class="mlab-peer-installed is-lan">✅ <strong>Đã có sẵn trên ${esc(targetNode?.nodeName || 'máy này')}</strong></div>`;
        primaryBtnLabel = '✅ Đã cài';
      } else if (lanDonor) {
        peerHtml = `
          <div class="mlab-peer-installed is-lan">
            <span>🏠 Đã có trong mạng LAN (<strong>${esc(lanDonor.nodeName)}</strong>) — Sẽ tự động gửi nội bộ (0 MB Internet)</span>
          </div>`;
        primaryBtnCls = 'btn btn-accent btn-xs';
        primaryBtnLabel = '📡 Tự gửi từ LAN & Khóa';
      } else if (internetPeers.length > 0) {
        const peerNames = internetPeers.map((x) => esc(x.nodeName)).join(', ');
        peerHtml = `
          <div class="mlab-peer-installed is-wan">
            <span>🌐 Đã có trên <strong>${peerNames}</strong> (chỉ kết nối Internet) — Sẽ tự tải online trực tiếp để tiết kiệm băng thông</span>
          </div>`;
        primaryBtnLabel = '⬇️ Tải Online & Khóa';
      }

      return `
        <div class="mlab-search-item">
          <div>
            <div class="mlab-search-head">
              <div>
                <div class="mlab-model-name">${esc(modelName)}</div>
                <div style="margin-top:3px;">
                  ${params ? `<span class="tag tag-blue">${esc(params)}</span>` : ''}
                  ${sizeGb > 0 ? `<span class="tag">${fmtGb(sizeGb)}</span>` : ''}
                  ${cats.map((c) => `<span class="tag">${esc(c)}</span>`).join('')}
                </div>
              </div>
              <span class="mlab-fit-pill ${fit.cls}">${fit.label}</span>
            </div>
            ${item.description ? `<p class="mlab-search-desc mt-8" style="margin-bottom:0;">${esc(item.description)}</p>` : ''}
          </div>

          <div style="display:flex;flex-direction:column;gap:7px;">
            ${peerHtml}
            <div class="btn-group" style="justify-content:space-between;">
              <span class="muted" style="font-size:0.74rem;">${targetNode ? `Đích: ${esc(targetNode.nodeName)} (${targetNode.isLan ? '🏠 LAN' : '🌐 Internet'})` : ''}</span>
              <button type="button" class="${primaryBtnCls}" data-action="pull-catalog-model" data-model="${esc(modelName)}" ${alreadyOnTarget || !targetNodeId ? 'disabled' : ''}>${primaryBtnLabel}</button>
            </div>
          </div>
        </div>`;
    }).join('');
  }

  // =========================================================================
  // Section 6: Smart Dynamic Model Rotation
  // =========================================================================
  function getAllCandidateOptions() {
    const opts = [];
    for (const n of state.nodes) {
      if (!n.ollamaCapable) continue;
      for (const m of n.models) {
        opts.push({
          key: `${n.nodeId}::${m.name}`,
          nodeId: n.nodeId,
          nodeName: n.nodeName,
          model: m.name,
          score: m.benchmark?.score ?? 0,
          tokensPerSec: m.benchmark?.tokensPerSec ?? 0,
          grade: m.benchmark?.grade || ''
        });
      }
    }
    return opts;
  }

  function resolveTaskWinner(taskId, candidates) {
    const map = state.rotation.taskMap || {};
    const entry = map[taskId];
    if (entry && entry.model) {
      return {
        nodeId: entry.nodeId || '',
        nodeName: entry.nodeName || findNodeName(state.nodes, entry.nodeId),
        model: entry.model,
        score: num(entry.score, 0),
        grade: gradeFromScore(entry.score, entry.grade),
        tokensPerSec: num(entry.tokensPerSec ?? entry.tps, 0),
        pinned: Boolean(entry.pinned || state.rotation.pins?.[taskId]),
        reason: entry.reason || ''
      };
    }
    // Fallback heuristic from benchmarked candidates
    if (candidates.length === 0) return null;
    const scored = [...candidates].sort((a, b) => {
      const bonusA = taskBonus(taskId, a.model);
      const bonusB = taskBonus(taskId, b.model);
      return (b.score + bonusB) - (a.score + bonusA);
    });
    const best = scored[0];
    return {
      nodeId: best.nodeId,
      nodeName: best.nodeName,
      model: best.model,
      score: best.score,
      grade: best.grade || gradeFromScore(best.score),
      tokensPerSec: best.tokensPerSec,
      pinned: false,
      reason: best.score > 0 ? 'Tự chọn theo điểm Benchmark' : 'Gợi ý theo tên model đã cài'
    };
  }

  function taskBonus(taskId, modelName) {
    const s = String(modelName || '').toLowerCase();
    if (taskId === 'coding' && /(coder|code|deepseek|qwen)/.test(s)) return 12;
    if (taskId === 'reasoning' && /(r1|reason|think|qwq|o1|deepseek)/.test(s)) return 12;
    if (taskId === 'vision' && /(vl|vision|llava|minicpm-v|pixtral|gemma3)/.test(s)) return 25;
    if (taskId === 'chat' && /(mini|1b|2b|3b|4b|7b|8b|flash|instruct)/.test(s)) return 6;
    return 0;
  }

  function renderRotationSection() {
    const enChk = $('mlab-rot-enabled');
    const modeSel = $('mlab-rot-mode');
    const crossChk = $('mlab-rot-cross-node');

    if (enChk && document.activeElement !== enChk) enChk.checked = Boolean(state.rotation.enabled);
    if (modeSel && document.activeElement !== modeSel) {
      if (Array.from(modeSel.options).some((o) => o.value === state.rotation.mode)) {
        modeSel.value = state.rotation.mode;
      }
    }
    if (crossChk && document.activeElement !== crossChk) crossChk.checked = Boolean(state.rotation.allowCrossNode);

    const grid = $('mlab-rotation-task-grid');
    const histEl = $('mlab-rotation-history');
    const candidates = getAllCandidateOptions();

    const fp = JSON.stringify({
      rotation: state.rotation,
      candKeys: candidates.map((c) => [c.key, c.score])
    });
    if (fp === state.lastRotationFp) return;
    state.lastRotationFp = fp;

    if (grid) {
      grid.innerHTML = TASK_TYPES.map((t) => {
        const winner = resolveTaskWinner(t.id, candidates);
        const pinObj = state.rotation.pins?.[t.id];
        const pinVal = typeof pinObj === 'string'
          ? pinObj
          : (pinObj?.nodeId && pinObj?.model ? `${pinObj.nodeId}::${pinObj.model}` : '');

        const pinOptions = ['<option value="">🤖 Tự động (theo Benchmark)</option>'].concat(
          candidates.map((c) => `<option value="${esc(c.key)}" ${pinVal === c.key ? 'selected' : ''}>${esc(c.nodeName)} • ${esc(c.model)}${c.score > 0 ? ` (${fmtNum(c.score, 0)}đ)` : ''}</option>`)
        ).join('');

        const winnerHtml = winner
          ? `
            <div class="mlab-rot-winner">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                <span class="model-code">${esc(winner.model)}</span>
                ${winner.grade ? `<span class="mlab-grade grade-${esc(winner.grade)}">${esc(winner.grade)} • ${fmtNum(winner.score, 0)}</span>` : ''}
              </div>
              <div class="muted" style="font-size:0.75rem;margin-top:3px;">
                🖥️ <strong>${esc(winner.nodeName)}</strong>${winner.tokensPerSec > 0 ? ` • ⚡ ${fmtNum(winner.tokensPerSec, 1)} tok/s` : ''}${winner.pinned ? ' • 📌 Đã ghim' : ''}
              </div>
              ${winner.reason ? `<div class="muted" style="font-size:0.72rem;margin-top:2px;">${esc(winner.reason)}</div>` : ''}
            </div>`
          : '<div class="mlab-rot-winner muted">Chưa có model phù hợp trên cụm.</div>';

        return `
          <div class="mlab-rot-task-card">
            <div class="mlab-rot-task-head">
              <strong>${t.icon} ${esc(t.label)}</strong>
              <button type="button" class="btn btn-accent btn-xs" data-action="apply-task-rotation" data-task-type="${esc(t.id)}" ${!winner ? 'disabled' : ''}>🔄 Xoay sang ngay</button>
            </div>
            <div class="muted" style="font-size:0.75rem;">${esc(t.desc)}</div>
            ${winnerHtml}
            <label style="font-size:0.74rem;">
              <span>Ghim thủ công (tuỳ chọn):</span>
              <select class="mlab-pin-select" data-task-type="${esc(t.id)}" style="padding:5px 8px;font-size:0.78rem;">${pinOptions}</select>
            </label>
          </div>`;
      }).join('');
    }

    if (histEl) {
      const history = state.rotation.history || [];
      if (history.length === 0) {
        histEl.innerHTML = '<div class="mlab-empty">Chưa có lịch sử xoay model gần đây.</div>';
      } else {
        histEl.innerHTML = history.slice(0, 12).map((h) => {
          const taskDef = TASK_TYPES.find((t) => t.id === h.taskType);
          const taskLabel = taskDef ? `${taskDef.icon} ${taskDef.label}` : (h.taskType || 'Tự động');
          const fromText = h.fromModel ? `${h.fromNodeName || ''}${h.fromNodeName ? ' / ' : ''}${h.fromModel}` : 'Chưa nạp';
          const toText = `${h.toNodeName || findNodeName(state.nodes, h.toNodeId)} / ${h.toModel || h.model || ''}`;
          return `
            <div class="mlab-history-row">
              <div>
                <span class="tag tag-blue">${esc(taskLabel)}</span>
                <span class="muted">${esc(fromText)}</span> → <strong style="color:var(--accent-ink);">${esc(toText)}</strong>
                ${h.reason ? `<div class="muted" style="font-size:0.73rem;margin-top:2px;">${esc(h.reason)}</div>` : ''}
              </div>
              <div class="btn-group">
                <span class="tag">${esc(ROTATION_MODES[h.mode] || h.mode || 'auto')}</span>
                <span class="muted" style="font-size:0.74rem;">${esc(fmtTime(h.at || h.timestamp || h.createdAt))}</span>
              </div>
            </div>`;
        }).join('');
      }
    }
  }

  // =========================================================================
  // User Actions (REST calls)
  // =========================================================================
  async function saveQuotaSettings() {
    const maxModelsPerNode = Number($('mlab-max-models')?.value || 3);
    const autoPrune = Boolean($('mlab-auto-prune')?.checked);
    try {
      await apiJson('/api/model-lab/settings', {
        method: 'POST',
        body: JSON.stringify({ maxModelsPerNode, autoPrune })
      });
      state.settings = { maxModelsPerNode, autoPrune };
      toast(`✅ Đã lưu chính sách: Tối đa ${maxModelsPerNode} model/máy • Tự dọn: ${autoPrune ? 'Bật' : 'Tắt'}`);
      await refreshOverview(true);
    } catch (err) {
      toast(`❌ Lỗi lưu chính sách: ${err.message}`);
    }
  }

  async function enforceQuota(nodeId) {
    const maxM = state.settings.maxModelsPerNode || 3;
    const scopeName = nodeId ? `máy "${findNodeName(state.nodes, nodeId)}"` : 'TẤT CẢ các máy trong cụm';
    const ok = confirm(
      `🧹 Cho AI tự động lọc về Top ${maxM} model hiệu quả nhất trên ${scopeName}?\n\n` +
      `• Model đã 🔒 KHÓA được bảo vệ tuyệt đối (KHÔNG bao giờ bị xóa).\n` +
      `• Chỉ các model 🔓 MỞ KHÓA nằm ngoài Top ${maxM} mới bị dọn để giải phóng dung lượng.`
    );
    if (!ok) return;
    toast(`🧹 AI đang đánh giá và dọn model mở khóa ngoài Top ${maxM}...`);
    try {
      const data = await apiJson('/api/model-lab/enforce-quota', {
        method: 'POST',
        body: JSON.stringify({ nodeId: nodeId || null, allNodes: !nodeId })
      });
      const removed = Array.isArray(data.removed) ? data.removed.length : num(data.removedCount, 0);
      toast(removed > 0 ? `✅ AI đã dọn ${removed} model yếu (mở khóa) về chuẩn Top ${maxM}!` : `✅ Tất cả máy đã đạt chuẩn Top ${maxM} (không có model mở khóa nào cần xóa).`);
      await refreshOverview(true);
    } catch (err) {
      toast(`❌ Lỗi dọn Top ${maxM}: ${err.message}`);
    }
  }

  async function toggleModelLock(nodeId, model, currentlyLocked) {
    const nodeName = findNodeName(state.nodes, nodeId);
    const nextLocked = !currentlyLocked;
    if (!nextLocked) {
      const maxM = state.settings.maxModelsPerNode || 3;
      const ok = confirm(
        `🔓 Mở khóa model "${model}" trên ${nodeName}?\n\n` +
        `Khi mở khóa, model này được giao cho AI quản lý: AI sẽ chấm điểm hiệu quả và CÓ THỂ tự động xóa nó nếu nằm ngoài Top ${maxM} tốt nhất.`
      );
      if (!ok) return;
    }
    try {
      await apiJson('/api/model-lab/lock', {
        method: 'POST',
        body: JSON.stringify({
          nodeId,
          targetNodeId: nodeId,
          model,
          locked: nextLocked,
          reason: nextLocked ? 'user_lock' : 'user_unlock'
        })
      });
      toast(nextLocked
        ? `🔒 Đã khóa bảo vệ "${model}" trên ${nodeName} — AI sẽ không xóa!`
        : `🔓 Đã mở khóa "${model}" trên ${nodeName} — AI được phép quản lý theo Top quota.`);
      await refreshOverview(true);
    } catch (err) {
      toast(`❌ Lỗi đổi trạng thái khóa: ${err.message}`);
    }
  }

  async function deleteModel(nodeId, model) {
    const node = state.nodes.find((n) => n.nodeId === nodeId);
    const mod = node?.models.find((m) => m.name === model);
    if (mod?.locked) {
      toast('🔒 Model đang khóa bảo vệ! Hãy mở khóa trước khi xóa.');
      return;
    }
    const ok = confirm(`🗑️ Xác nhận xóa vĩnh viễn model "${model}" khỏi máy "${node?.nodeName || nodeId}"?`);
    if (!ok) return;
    toast(`⏳ Đang xóa model ${model}...`);
    try {
      await apiJson('/api/model-lab/delete', {
        method: 'POST',
        body: JSON.stringify({ nodeId, targetNodeId: nodeId, model })
      });
      toast(`✅ Đã xóa model "${model}" khỏi ${node?.nodeName || nodeId}!`);
      await refreshOverview(true);
    } catch (err) {
      toast(`❌ Không thể xóa model: ${err.message}`);
    }
  }

  async function activateModel(nodeId, model) {
    const nodeName = findNodeName(state.nodes, nodeId);
    toast(`⚡ Đang nạp model "${model}" vào VRAM trên ${nodeName}...`);
    try {
      await apiJson('/api/ai-control/switch-model', {
        method: 'POST',
        body: JSON.stringify({ targetNodeId: nodeId, model, preload: true, unloadOthers: true })
      });
      toast(`✅ Đã kích hoạt "${model}" trên ${nodeName}!`);
      await refreshOverview(true);
    } catch (err) {
      toast(`❌ Lỗi kích hoạt model: ${err.message}`);
    }
  }

  async function startOllama(nodeId) {
    const nodeName = findNodeName(state.nodes, nodeId);
    toast(`⏳ Đang khởi động Ollama trên ${nodeName}...`);
    try {
      const data = await apiJson('/api/ai-control/start-ollama', {
        method: 'POST',
        body: JSON.stringify({ targetNodeId: nodeId })
      });
      if (data && data.ok === false) {
        throw new Error(data.error || 'Không khởi động được Ollama');
      }
      toast(`✅ ${data.message || `Đã bật Ollama trên ${nodeName}!`}`);
      await refreshOverview(true, true);
      if (typeof window.fetchMesh === 'function') window.fetchMesh();
    } catch (err) {
      toast(`❌ Lỗi bật Ollama: ${err.message}`);
    }
  }

  async function recheckOllama(nodeId) {
    const nodeName = findNodeName(state.nodes, nodeId);
    toast(`🔄 Đang kiểm tra lại trạng thái Ollama trên ${nodeName}...`);
    await refreshOverview(false, true);
    if (typeof window.fetchMesh === 'function') window.fetchMesh();
    const updated = state.nodes.find((n) => n.nodeId === nodeId);
    if (updated?.ollamaAvailable) {
      toast(`✅ Đã phát hiện Ollama đang chạy trên ${nodeName} (${updated.models.length} model)!`);
    } else {
      toast(`⚠️ Chưa kết nối được Ollama trên ${nodeName}. Kiểm tra cổng 11434 hoặc bấm "▶ Bật Ollama".`);
    }
  }

  async function startBenchmark(targets, profile, autoPrune) {
    if (!targets || targets.length === 0) {
      toast('⚠️ Vui lòng chọn ít nhất 1 máy và 1 model để chạy Benchmark.');
      return;
    }
    const nodeIds = Array.from(new Set(targets.map((t) => t.nodeId)));
    const firstModel = targets[0].model;

    let lanCount = 0;
    let wanCount = 0;
    for (const t of targets) {
      const node = state.nodes.find((n) => n.nodeId === t.nodeId);
      const plan = computeNodeDeliveryPlan(node, t.model);
      if (plan.method === 'lan_p2p') lanCount += 1;
      else if (plan.method === 'online_pull') wanCount += 1;
    }

    if (lanCount > 0 && wanCount > 0) {
      toast(`📡 Tự gửi LAN (${lanCount} máy) + 🌐 Tự tải online (${wanCount} máy) → 🧪 Benchmark "${firstModel}"...`);
    } else if (lanCount > 0) {
      toast(`🏠 Tự động gửi qua mạng LAN (${lanCount} máy, 0 MB Internet) → 🧪 chạy Benchmark "${firstModel}"...`);
    } else if (wanCount > 0) {
      toast(`🌐 Tự động tải online (${wanCount} máy) → 🧪 chạy Benchmark "${firstModel}"...`);
    } else {
      toast(`🧪 Bắt đầu chạy Benchmark (${targets.length} lượt test • gói ${profile})...`);
    }

    try {
      await apiJson('/api/model-lab/benchmark', {
        method: 'POST',
        body: JSON.stringify({
          targets,
          nodeIds,
          model: firstModel,
          profile: profile || 'standard',
          autoPrune: Boolean(autoPrune)
        })
      });
      await refreshJobsOnly();
      scheduleNextPoll();
    } catch (err) {
      toast(`❌ Không thể chạy Benchmark: ${err.message}`);
    }
  }

  function testOnOtherMachines(sourceNodeId, model) {
    const otherOllamaNodes = state.nodes.filter(
      (n) => n.nodeId !== sourceNodeId && n.online && n.ollamaCapable && n.ollamaAvailable
    );
    if (otherOllamaNodes.length === 0) {
      toast(`⚠️ Chưa có máy Ollama Online nào khác để test "${model}". Hãy kiểm tra máy kia đã bật Ollama và đang Online chưa.`);
      return;
    }

    state.selectedBenchNodes = new Set(otherOllamaNodes.map((n) => n.nodeId));
    state.benchNodesInitialized = true;
    renderBenchLauncherSelectors();

    const modelSel = $('mlab-bench-model-select');
    const modelCustom = $('mlab-bench-model-custom');
    if (modelSel && Array.from(modelSel.options).some((o) => o.value === model)) {
      modelSel.value = model;
      if (modelCustom) modelCustom.value = '';
    } else {
      if (modelSel) modelSel.value = '';
      if (modelCustom) modelCustom.value = model;
    }

    renderBenchDeliveryPreview();

    const sec = $('mlab-comparison-section');
    if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });

    if (otherOllamaNodes.length === 1) {
      const target = otherOllamaNodes[0];
      const plan = computeNodeDeliveryPlan(target, model);
      let confirmMsg = '';
      if (plan.method === 'local_cached') {
        confirmMsg = `⚡ Máy "${target.nodeName}" đã có sẵn model "${model}".\n\nChạy Benchmark ngay trên ${target.nodeName}?`;
      } else if (plan.method === 'lan_p2p') {
        confirmMsg = `🏠 Tự động gửi qua LAN từ ${plan.donorNodeName} → ${target.nodeName} (0 MB Internet, tự bỏ qua blob trùng) rồi chạy Benchmark "${model}"?`;
      } else if (plan.internetPeerName) {
        confirmMsg = `🌐 "${model}" có trên ${plan.internetPeerName} nhưng 2 máy chỉ thấy nhau qua Internet.\n\nTunLink sẽ tự tải online trực tiếp về ${target.nodeName} để tiết kiệm băng thông rồi chạy Benchmark ngay?`;
      } else {
        confirmMsg = `⬇️ Tự động tải online "${model}" về ${target.nodeName} rồi chạy Benchmark ngay?`;
      }
      if (confirm(confirmMsg)) {
        const profile = $('mlab-bench-profile')?.value || 'standard';
        const autoPrune = Boolean($('mlab-bench-auto-prune')?.checked);
        startBenchmark([{ nodeId: target.nodeId, model }], profile, autoPrune);
      }
    } else {
      toast(`🧪 Đã chọn ${otherOllamaNodes.length} máy khác để test "${model}" — xem kế hoạch tự gửi LAN / tải online bên dưới và bấm 🚀 Chạy Benchmark!`);
    }
  }

  function prefillTransfer(sourceNodeId, model) {
    const srcSel = $('mlab-tx-source');
    const dstSel = $('mlab-tx-target');
    if (srcSel) srcSel.value = sourceNodeId;
    renderTransferSelectors();
    syncTransferModelsDropdown(model);
    if (dstSel && (!dstSel.value || dstSel.value === sourceNodeId)) {
      const other = state.nodes.find((n) => n.online && n.ollamaCapable && n.nodeId !== sourceNodeId);
      if (other) dstSel.value = other.nodeId;
    }
    const sec = $('mlab-transfer-section');
    if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast(`📤 Đã điền sẵn "${model}" từ ${findNodeName(state.nodes, sourceNodeId)} — chọn máy đích và bấm Gửi!`);
  }

  async function startTransfer(sourceNodeId, targetNodeId, model, autoBenchmark, lockOnTarget) {
    if (!sourceNodeId || !targetNodeId || !model) {
      toast('⚠️ Vui lòng chọn đủ Máy nguồn, Model và Máy đích.');
      return;
    }
    if (sourceNodeId === targetNodeId) {
      toast('⚠️ Máy nguồn và Máy đích phải khác nhau.');
      return;
    }
    const srcName = findNodeName(state.nodes, sourceNodeId);
    const dstName = findNodeName(state.nodes, targetNodeId);
    toast(`📡 Đang kiểm tra mạng LAN & gửi "${model}": ${srcName} → ${dstName}...`);
    try {
      const data = await apiJson('/api/model-lab/transfer', {
        method: 'POST',
        body: JSON.stringify({
          sourceNodeId,
          targetNodeId,
          model,
          autoBenchmark: Boolean(autoBenchmark),
          lockOnTarget: Boolean(lockOnTarget)
        })
      });
      if (data.fallbackToOnline || data.deliveryMethod === 'online_pull') {
        toast('🌐 2 máy chỉ thấy nhau qua Internet — đã tự chuyển sang tải online trực tiếp trên máy đích!');
      } else {
        toast(`🏠 Đang gửi qua mạng LAN "${model}": ${srcName} → ${dstName} (0 MB Internet)!`);
      }
      await refreshJobsOnly();
      scheduleNextPoll();
    } catch (err) {
      toast(`❌ Lỗi gửi model P2P: ${err.message}`);
    }
  }

  async function pullModel(nodeId, model, lock, autoBenchmark) {
    const cleanModel = String(model || '').trim();
    if (!nodeId || !cleanModel) {
      toast('⚠️ Vui lòng chọn máy đích và nhập tên model cần tải.');
      return;
    }
    const nodeName = findNodeName(state.nodes, nodeId);
    toast(`⏳ Đang kiểm tra mạng LAN & chuẩn bị "${cleanModel}" cho ${nodeName}...`);
    try {
      const data = await apiJson('/api/model-lab/pull', {
        method: 'POST',
        body: JSON.stringify({
          nodeId,
          targetNodeId: nodeId,
          model: cleanModel,
          lock: Boolean(lock),
          autoLock: Boolean(lock),
          autoBenchmark: Boolean(autoBenchmark),
          benchmarkAfter: Boolean(autoBenchmark)
        })
      });
      if (data.deliveryMethod === 'lan_p2p') {
        const srcName = data.sourceNodeName || findNodeName(state.nodes, data.transfer?.sourceNodeId) || 'máy trong LAN';
        toast(`📡 Đã tự động chuyển sang gửi qua mạng LAN từ ${srcName} → ${nodeName} (tiết kiệm băng thông Internet)!`);
      } else {
        toast(`⬇️ Đang tải online "${cleanModel}" về ${nodeName}${lock ? ' (🔒 Tự khóa bảo vệ)' : ''}...`);
      }
      await refreshJobsOnly();
      scheduleNextPoll();
    } catch (err) {
      toast(`❌ Không thể tải model: ${err.message}`);
    }
  }

  function collectRotationConfigFromDom() {
    const pins = {};
    document.querySelectorAll('#mlab-rotation-task-grid .mlab-pin-select').forEach((sel) => {
      const taskType = sel.dataset.taskType;
      const val = sel.value;
      if (val && val.includes('::')) {
        const idx = val.indexOf('::');
        pins[taskType] = { nodeId: val.slice(0, idx), model: val.slice(idx + 2) };
      } else {
        pins[taskType] = null;
      }
    });
    return {
      enabled: Boolean($('mlab-rot-enabled')?.checked),
      mode: $('mlab-rot-mode')?.value || 'auto_smart',
      allowCrossNode: Boolean($('mlab-rot-cross-node')?.checked),
      pins
    };
  }

  async function saveRotationConfig() {
    const cfg = collectRotationConfigFromDom();
    try {
      await apiJson('/api/model-lab/rotation/config', {
        method: 'POST',
        body: JSON.stringify(cfg)
      });
      state.rotation.enabled = cfg.enabled;
      state.rotation.mode = cfg.mode;
      state.rotation.allowCrossNode = cfg.allowCrossNode;
      state.rotation.pins = cfg.pins;
      toast(`✅ Đã lưu cấu hình xoay Model (${ROTATION_MODES[cfg.mode] || cfg.mode})!`);
      await refreshOverview(true);
    } catch (err) {
      toast(`❌ Lỗi lưu cấu hình xoay: ${err.message}`);
    }
  }

  async function recommendRotation(applyNow = false) {
    const prompt = ($('mlab-rot-prompt-input')?.value || '').trim();
    if (!prompt) {
      toast('⚠️ Hãy nhập thử 1 yêu cầu công việc để AI phân tích.');
      $('mlab-rot-prompt-input')?.focus();
      return;
    }
    const resBox = $('mlab-rot-recommend-result');
    const cfg = collectRotationConfigFromDom();
    try {
      const endpoint = applyNow ? '/api/model-lab/rotation/apply' : '/api/model-lab/rotation/recommend';
      const data = await apiJson(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          prompt,
          mode: cfg.mode,
          allowCrossNode: cfg.allowCrossNode
        })
      });
      const rec = data.recommendation || data.selected || data.applied || data;
      const taskType = rec.taskType || data.taskType || 'chat';
      const taskDef = TASK_TYPES.find((t) => t.id === taskType);
      const cands = Array.isArray(data.candidates || rec.candidates) ? (data.candidates || rec.candidates) : [];

      if (resBox) {
        resBox.classList.remove('hidden');
        const candsHtml = cands.length
          ? `<div class="mlab-cand-list">${cands.slice(0, 5).map((c, idx) => `
              <div class="mlab-cand-row ${idx === 0 ? 'top' : ''}">
                <span>${idx === 0 ? '👑' : `#${idx + 1}`} <strong>${esc(c.nodeName || findNodeName(state.nodes, c.nodeId))}</strong> • <code>${esc(c.model)}</code></span>
                <span>Điểm phù hợp: <strong>${fmtNum(c.finalScore ?? c.score, 1)}</strong>${c.tokensPerSec ? ` • ⚡ ${fmtNum(c.tokensPerSec, 1)} tok/s` : ''}</span>
              </div>`).join('')}</div>`
          : '';

        resBox.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>${applyNow ? '⚡ <strong>Đã xoay &amp; áp dụng:</strong>' : '🎯 <strong>AI đề xuất:</strong>'} <span class="tag tag-blue">${taskDef ? `${taskDef.icon} ${esc(taskDef.label)}` : esc(taskType)}</span></span>
            <strong style="color:var(--accent-ink);">${esc(rec.nodeName || findNodeName(state.nodes, rec.nodeId))} • ${esc(rec.model || '(Chưa có model)')}</strong>
          </div>
          ${rec.reason || data.reason ? `<div class="muted mt-6" style="font-size:0.78rem;">💡 ${esc(rec.reason || data.reason)}</div>` : ''}
          ${candsHtml}`;
      }

      if (applyNow) {
        toast(`⚡ Đã xoay sang ${rec.model || 'model tối ưu'} trên ${rec.nodeName || findNodeName(state.nodes, rec.nodeId)}!`);
        await refreshOverview(true);
      }
    } catch (err) {
      toast(`❌ Lỗi ${applyNow ? 'xoay model' : 'phân tích tình huống'}: ${err.message}`);
    }
  }

  async function applyTaskRotation(taskType) {
    const taskDef = TASK_TYPES.find((t) => t.id === taskType);
    const cfg = collectRotationConfigFromDom();
    toast(`🔄 Đang xoay sang model tối ưu cho ${taskDef ? taskDef.label : taskType}...`);
    try {
      const data = await apiJson('/api/model-lab/rotation/apply', {
        method: 'POST',
        body: JSON.stringify({
          taskType,
          mode: cfg.mode,
          allowCrossNode: cfg.allowCrossNode
        })
      });
      const rec = data.applied || data.selected || data.recommendation || data;
      toast(`✅ Đã xoay sang ${rec.model || 'model tối ưu'} (${rec.nodeName || findNodeName(state.nodes, rec.nodeId)})!`);
      await refreshOverview(true);
    } catch (err) {
      toast(`❌ Lỗi xoay model: ${err.message}`);
    }
  }

  // =========================================================================
  // Event Wiring (Delegated + Forms)
  // =========================================================================
  function bindEventsOnce() {
    if (state.initialized) return;
    const root = $('tab-model-lab');
    if (!root) return;
    state.initialized = true;

    // Header refresh & quota settings
    $('mlab-btn-refresh')?.addEventListener('click', () => {
      toast('🔄 Đang làm mới dữ liệu Model Lab...');
      refreshOverview(false, true);
    });
    $('mlab-max-models')?.addEventListener('change', saveQuotaSettings);
    $('mlab-auto-prune')?.addEventListener('change', saveQuotaSettings);
    $('mlab-btn-prune-all')?.addEventListener('click', () => enforceQuota(null));

    // Quick-jump subnav pills
    root.addEventListener('click', (e) => {
      const jumpBtn = e.target.closest('[data-mlab-jump]');
      if (jumpBtn) {
        const target = $(jumpBtn.dataset.mlabJump);
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }

      const catBtn = e.target.closest('.mlab-cat-chip[data-cat]');
      if (catBtn) {
        state.searchCategory = catBtn.dataset.cat || 'all';
        document.querySelectorAll('#mlab-search-categories .mlab-cat-chip').forEach((b) => {
          b.classList.toggle('active', b === catBtn);
        });
        runModelSearch(false);
        return;
      }

      const actBtn = e.target.closest('[data-action]');
      if (!actBtn) return;
      const action = actBtn.dataset.action;
      const nodeId = actBtn.dataset.nodeId || '';
      const model = actBtn.dataset.model || '';

      if (action === 'start-ollama') {
        startOllama(nodeId);
      } else if (action === 'recheck-ollama') {
        recheckOllama(nodeId);
      } else if (action === 'bench-one') {
        const profile = $('mlab-bench-profile')?.value || 'standard';
        const autoPrune = Boolean($('mlab-bench-auto-prune')?.checked);
        startBenchmark([{ nodeId, model }], profile, autoPrune);
      } else if (action === 'bench-node-all') {
        const node = state.nodes.find((n) => n.nodeId === nodeId);
        const profile = $('mlab-bench-profile')?.value || 'standard';
        const autoPrune = Boolean($('mlab-bench-auto-prune')?.checked);
        const targets = (node?.models || []).map((m) => ({ nodeId, model: m.name }));
        startBenchmark(targets, profile, autoPrune);
      } else if (action === 'prune-node') {
        enforceQuota(nodeId);
      } else if (action === 'toggle-lock') {
        toggleModelLock(nodeId, model, actBtn.dataset.locked === '1');
      } else if (action === 'test-on-other-machines') {
        testOnOtherMachines(nodeId, model);
      } else if (action === 'prefill-transfer') {
        prefillTransfer(nodeId, model);
      } else if (action === 'activate-model') {
        activateModel(nodeId, model);
      } else if (action === 'delete-model') {
        deleteModel(nodeId, model);
      } else if (action === 'toggle-breakdown') {
        const key = actBtn.dataset.rowKey || '';
        if (state.expandedCompareKeys.has(key)) state.expandedCompareKeys.delete(key);
        else state.expandedCompareKeys.add(key);
        state.lastCompareFp = '';
        renderComparisonSection();
      } else if (action === 'pull-catalog-model') {
        const targetNodeId = $('mlab-search-node')?.value || '';
        const lock = Boolean($('mlab-pull-lock')?.checked ?? true);
        const autoBench = Boolean($('mlab-pull-bench')?.checked ?? true);
        pullModel(targetNodeId, model, lock, autoBench);
      } else if (action === 'quick-p2p-from-search') {
        const srcId = actBtn.dataset.sourceId || '';
        const dstId = actBtn.dataset.targetId || '';
        const lock = Boolean($('mlab-pull-lock')?.checked ?? true);
        const autoBench = Boolean($('mlab-pull-bench')?.checked ?? true);
        startTransfer(srcId, dstId, model, autoBench, lock);
      } else if (action === 'apply-task-rotation') {
        applyTaskRotation(actBtn.dataset.taskType || 'chat');
      }
    });

    // Benchmark node checkboxes & select-all
    root.addEventListener('change', (e) => {
      if (e.target.classList.contains('mlab-bench-node-chk')) {
        if (e.target.checked) state.selectedBenchNodes.add(e.target.value);
        else state.selectedBenchNodes.delete(e.target.value);
        renderBenchLauncherSelectors();
      } else if (e.target.classList.contains('mlab-pin-select')) {
        saveRotationConfig();
      }
    });

    $('mlab-btn-bench-select-all')?.addEventListener('click', () => {
      const ollamaNodes = state.nodes.filter((n) => n.online && n.ollamaCapable && n.ollamaAvailable);
      const allSelected = ollamaNodes.length > 0 && ollamaNodes.every((n) => state.selectedBenchNodes.has(n.nodeId));
      state.selectedBenchNodes.clear();
      if (!allSelected) ollamaNodes.forEach((n) => state.selectedBenchNodes.add(n.nodeId));
      renderBenchLauncherSelectors();
    });

    $('mlab-bench-model-select')?.addEventListener('change', () => {
      renderBenchDeliveryPreview();
    });
    $('mlab-bench-model-custom')?.addEventListener('input', () => {
      renderBenchDeliveryPreview();
    });
    $('mlab-bench-model-custom')?.addEventListener('change', () => {
      renderBenchDeliveryPreview();
    });

    // Benchmark form submit
    $('mlab-bench-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const model = getSelectedBenchmarkModel();
      const profile = $('mlab-bench-profile')?.value || 'standard';
      const autoPrune = Boolean($('mlab-bench-auto-prune')?.checked);
      const onlineIds = new Set(state.nodes.filter((n) => n.online && n.ollamaCapable && n.ollamaAvailable).map((n) => n.nodeId));
      const chosenNodes = Array.from(state.selectedBenchNodes).filter((id) => onlineIds.has(id));
      if (chosenNodes.length === 0) {
        toast('⚠️ Vui lòng tick chọn ít nhất 1 máy Ollama Online.');
        return;
      }
      if (!model) {
        toast('⚠️ Vui lòng chọn hoặc nhập tên model cần benchmark.');
        return;
      }
      const targets = chosenNodes.map((nodeId) => ({ nodeId, model }));
      startBenchmark(targets, profile, autoPrune);
    });

    // Comparison filter/sort
    $('mlab-compare-filter-model')?.addEventListener('change', () => {
      state.lastCompareFp = '';
      renderComparisonSection();
    });
    $('mlab-compare-sort')?.addEventListener('change', () => {
      state.lastCompareFp = '';
      renderComparisonSection();
    });

    // P2P transfer form
    $('mlab-tx-source')?.addEventListener('change', () => {
      renderTransferSelectors();
    });
    $('mlab-transfer-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const src = $('mlab-tx-source')?.value || '';
      const mod = $('mlab-tx-model')?.value || '';
      const dst = $('mlab-tx-target')?.value || '';
      const autoBench = Boolean($('mlab-tx-auto-bench')?.checked);
      const lockTarget = Boolean($('mlab-tx-lock-target')?.checked);
      startTransfer(src, dst, mod, autoBench, lockTarget);
    });

    // Search & Custom Pull forms
    $('mlab-search-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      runModelSearch(false);
    });
    $('mlab-search-node')?.addEventListener('change', () => {
      renderSearchResults();
      runModelSearch(true);
    });
    $('mlab-custom-pull-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const nodeId = $('mlab-search-node')?.value || '';
      const model = ($('mlab-custom-model-input')?.value || '').trim();
      const lock = Boolean($('mlab-pull-lock')?.checked ?? true);
      const autoBench = Boolean($('mlab-pull-bench')?.checked ?? true);
      if (!model) {
        toast('⚠️ Nhập tên model Ollama cần tải (vd: qwen3:8b).');
        $('mlab-custom-model-input')?.focus();
        return;
      }
      pullModel(nodeId, model, lock, autoBench);
    });

    // Rotation controls & quick tester
    $('mlab-btn-save-rotation')?.addEventListener('click', saveRotationConfig);
    $('mlab-rot-enabled')?.addEventListener('change', saveRotationConfig);
    $('mlab-rot-mode')?.addEventListener('change', saveRotationConfig);
    $('mlab-rot-cross-node')?.addEventListener('change', saveRotationConfig);
    $('mlab-btn-rot-recommend')?.addEventListener('click', () => recommendRotation(false));
    $('mlab-btn-rot-apply')?.addEventListener('click', () => recommendRotation(true));
    $('mlab-rot-prompt-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        recommendRotation(false);
      }
    });
  }

  // =========================================================================
  // Public Hooks (called by app.js)
  // =========================================================================
  window.onModelLabTabShown = function () {
    bindEventsOnce();
    state.visible = true;
    refreshOverview(false, true).finally(() => {
      scheduleNextPoll();
    });
  };

  window.onModelLabTabHidden = function () {
    state.visible = false;
    stopPolling();
  };

  window.onModelLabMeshUpdated = function (nodes) {
    if (Array.isArray(nodes)) {
      state.meshFallbackNodes = nodes;
      if (state.visible && !state.overview) {
        applyOverviewData({ nodes });
        renderAllSections();
      }
    }
  };

  window.onModelLabSlotChanged = function (node) {
    if (!node || !node.nodeId) return;
    const searchSel = $('mlab-search-node');
    if (searchSel && Array.from(searchSel.options).some((o) => o.value === node.nodeId)) {
      searchSel.value = node.nodeId;
    }
    if (state.visible && typeof updateBenchDeliveryPreview === 'function') {
      try { updateBenchDeliveryPreview(); } catch {}
    }
  };

  window.ModelLabUI = {
    refresh: () => refreshOverview(false, true),
    refreshJobs: () => refreshJobsOnly(),
    search: () => runModelSearch(false),
    getState: () => state
  };

  // Auto-bind on DOMContentLoaded if already active
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      bindEventsOnce();
      if (isTabVisible()) window.onModelLabTabShown();
    });
  } else {
    bindEventsOnce();
    if (isTabVisible()) window.onModelLabTabShown();
  }
})();
