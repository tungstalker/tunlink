/**
 * Pure Topology UI helpers (zero deps, XSS-free data builders).
 */
(function () {
  'use strict';

  var CLOUD_RE = /cloud|external_api|\/api|gemini|openrouter|openai|nvidia|anthropic/i;

  function formatElapsedSec(ms) {
    var s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    s = s % 60;
    if (m < 60) return m + 'm ' + (s < 10 ? '0' : '') + s + 's';
    var h = Math.floor(m / 60);
    m = m % 60;
    return h + 'h ' + (m < 10 ? '0' : '') + m + 'm';
  }

  function resolveEdgeDestination(edge) {
    if (!edge) return 'Local';
    var raw = [edge.target_id, edge.to, edge.id, edge.label, edge.task_label, edge.engine]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (raw.indexOf('github') !== -1) return 'GitHub';
    if (CLOUD_RE.test(raw)) return 'Cloud API';
    return 'Local';
  }

  function hostStateDotColor(hostState, online) {
    if (!online) return '#64748b';
    var s = String(hostState || 'IDLE').trim().toUpperCase();
    if (s === 'GAMING' || s === 'HEAVY_GPU' || s === 'DRAINED' || s === 'CPU_ONLY') return '#f59e0b';
    if (s === 'ACTIVE_LIGHT' || s === 'LIGHT') return '#38bdf8';
    return '#22c55e';
  }

  function labelForNode(id, nodeMap) {
    if (!id) return '-';
    var n = nodeMap && typeof nodeMap.get === 'function' ? nodeMap.get(id) : null;
    if (!n) return String(id).replace(/^node-/, '');
    return String(n.displayName || n.display_name || n.title || id).replace(/\s*★$/, '');
  }

  function buildEdgeTooltipData(edge, nodeMap, nowMs) {
    var e = edge || {};
    var src = labelForNode(e.from || e.source_id, nodeMap);
    var dst = labelForNode(e.to || e.target_id, nodeMap);
    var active = Boolean(e.electric || e.active);
    var startedAtMs = Number(e.startedAtMs) || (e.started_at ? Date.parse(e.started_at) : 0) || 0;
    var elapsedMs = startedAtMs > 0
      ? Math.max(0, (Number(nowMs) || Date.now()) - startedAtMs)
      : (Number(e.elapsed_ms) || 0);
    var engine = String(e.engine || '').trim();
    var model = String(e.model || e.model_id || '').trim();
    var statusRaw = String(e.status || (active ? 'running' : 'idle')).toLowerCase();
    var statusLabel = statusRaw === 'running' ? 'Đang chạy'
      : (statusRaw === 'error' ? 'Lỗi'
        : (statusRaw === 'stale' ? 'Mất tín hiệu'
          : (statusRaw === 'completed' ? 'Hoàn tất' : 'Sẵn sàng')));
    return {
      route: src + ' → ' + dst,
      task: String(e.taskLabel || e.task_label || e.label || (active ? 'Xử lý tác vụ AI' : 'Kết nối rảnh')).trim(),
      engineModel: [engine, model].filter(Boolean).join(' / ') || '-',
      statusLabel: statusLabel,
      elapsedText: startedAtMs > 0 || elapsedMs > 0 ? formatElapsedSec(elapsedMs) : '0s',
      destination: resolveEdgeDestination(e),
      active: active,
      direction: e.direction === 'inbound' ? 'inbound' : 'outbound',
      startedAtMs: startedAtMs
    };
  }

  function buildNodeTooltipData(node, matNode, rawNode, runningCount) {
    var n = node || {};
    var m = matNode || {};
    var r = rawNode || {};
    var originalName = String(r.hostname || r.nodeName || m.hostname || m.nodeName || n.title || n.id || '').replace(/\s*★$/, '');
    var displayName = String(r.display_name || m.display_name || n.displayName || originalName);
    var roleLabel = n.kind === 'hub' || r.isSelf ? 'Host'
      : (n.kind === 'cloud' ? 'Cloud API'
        : (n.kind === 'world' ? 'Gateway'
          : (String(r.platform || '').toLowerCase() === 'android' || r.deviceType === 'mobile' ? 'Edge' : 'Worker')));
    var hostState = String(r.hostSensor?.host_state || r.fact_sheet?.host_state || m.hostSensor?.host_state || m.host_state || 'IDLE').toUpperCase();
    var online = n.online !== false;
    var count = Math.max(0, Number(runningCount) || 0);
    var hwParts = [];
    var cpuCores = Number(r.cpu?.cores || r.cpuCores || 0);
    if (cpuCores > 0) hwParts.push(cpuCores + ' CPU');
    var vramGb = Number(r.gpu?.vramGb || m.vramGb || 0);
    if (!vramGb && Array.isArray(r.fact_sheet?.compute_slots)) {
      vramGb = r.fact_sheet.compute_slots.reduce(function (s, sl) { return s + (Number(sl?.vram_total_gb) || 0); }, 0);
    }
    if (vramGb > 0) hwParts.push(Math.round(vramGb) + 'GB VRAM');
    var ramGb = Number(r.ram?.totalGb || 0);
    if (ramGb > 0) hwParts.push(Math.round(ramGb) + 'GB RAM');
    return {
      displayName: displayName,
      originalName: originalName,
      roleLabel: roleLabel,
      taskSummary: count > 0 ? (count + ' task đang chạy') : (online ? 'Rảnh (0 task)' : 'Offline'),
      hardwareSummary: hwParts.join(' • ') || '-',
      hostState: online ? hostState : 'OFFLINE',
      statusColor: hostStateDotColor(hostState, online)
    };
  }

  function dedupeRunningMatrixFlows(flows) {
    var map = new Map();
    var list = Array.isArray(flows) ? flows : [];
    for (var i = 0; i < list.length; i++) {
      var flow = list[i];
      if (!flow) continue;
      var from = flow.fromNodeName || flow.source_id || '-';
      var to = flow.toNodeName || flow.target_id || '-';
      var action = flow.actionLabel || flow.task_label || '';
      var key = from + '->' + to + '|' + action;
      var dur = Number(flow.liveDurationMs || flow.durationMs || 0);
      if (map.has(key)) {
        var entry = map.get(key);
        entry.count += 1;
        if (dur > entry.maxDurationMs) entry.maxDurationMs = dur;
      } else {
        map.set(key, Object.assign({}, flow, { count: 1, maxDurationMs: dur }));
      }
    }
    return Array.from(map.values());
  }

  function formatServiceSummaryChip(services) {
    var local = 0, api = 0, tool = 0;
    var list = Array.isArray(services) ? services : [];
    for (var i = 0; i < list.length; i++) {
      var k = list[i] && list[i].kind;
      if (k === 'local') local += 1;
      else if (k === 'api' || k === 'api-shared' || k === 'web') api += 1;
      else tool += 1;
    }
    var parts = [];
    if (local > 0) parts.push('Local: ' + local);
    if (api > 0) parts.push('API: ' + api);
    if (tool > 0) parts.push('Tool: ' + tool);
    return parts.length === 0 ? 'Sẵn sàng' : parts.join(' · ');
  }

  var api = {
    formatElapsedSec: formatElapsedSec,
    resolveEdgeDestination: resolveEdgeDestination,
    buildEdgeTooltipData: buildEdgeTooltipData,
    buildNodeTooltipData: buildNodeTooltipData,
    hostStateDotColor: hostStateDotColor,
    dedupeRunningMatrixFlows: dedupeRunningMatrixFlows,
    formatServiceSummaryChip: formatServiceSummaryChip
  };
  if (typeof window !== 'undefined') window.TunLinkTopoHelpers = api;
  if (typeof globalThis !== 'undefined') globalThis.TunLinkTopoHelpers = api;
})();
