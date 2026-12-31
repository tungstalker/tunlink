/**
 * Pure Topology UI helpers (zero deps, XSS-free data builders).
 */
(function () {
  'use strict';

  var CLOUD_RE = /cloud|external_api|\/api|gemini|openrouter|openai|nvidia|anthropic/i;

  function formatElapsedSec(ms) {
    var numMs = Number(ms);
    var s = Math.max(0, Math.floor((Number.isFinite(numMs) ? numMs : 0) / 1000));
    if (!Number.isFinite(s)) s = 0;
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    s = s % 60;
    if (m < 60) return m + 'm ' + (s < 10 ? '0' : '') + s + 's';
    var h = Math.floor(m / 60);
    m = m % 60;
    return h + 'h ' + (m < 10 ? '0' : '') + m + 'm';
  }

  function resolveEdgeDestination(edge) {
    if (!edge || typeof edge !== 'object') return 'Local';
    var raw = [edge.target_id, edge.to, edge.id, edge.label, edge.task_label, edge.engine]
      .filter(function (x) { return x !== null && x !== undefined; })
      .map(String)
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
    var rawTps = Number(e.tok_per_sec !== undefined ? e.tok_per_sec : e.tokPerSec);
    var tokPerSec = Number.isFinite(rawTps) && rawTps > 0 ? Number(rawTps.toFixed(1)) : null;
    var tokPerSecText = tokPerSec !== null ? ('~' + Math.round(tokPerSec) + ' tok/s') : '';
    return {
      route: src + ' → ' + dst,
      task: String(e.taskLabel || e.task_label || e.label || (active ? 'Xử lý tác vụ AI' : 'Kết nối rảnh')).trim(),
      engineModel: [engine, model].filter(Boolean).join(' / ') || '-',
      statusLabel: statusLabel,
      elapsedText: startedAtMs > 0 || elapsedMs > 0 ? formatElapsedSec(elapsedMs) : '0s',
      destination: resolveEdgeDestination(e),
      tokPerSec: tokPerSec,
      tokPerSecText: tokPerSecText,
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
    var rawNodeTps = Number(m.tok_per_sec !== undefined ? m.tok_per_sec : r.tok_per_sec);
    var rawAvgTps = Number(m.avg_tok_per_sec !== undefined ? m.avg_tok_per_sec : r.avg_tok_per_sec);
    var tokPerSec = Number.isFinite(rawNodeTps) && rawNodeTps > 0 ? Number(rawNodeTps.toFixed(1)) : null;
    var avgTokPerSec = Number.isFinite(rawAvgTps) && rawAvgTps > 0 ? Number(rawAvgTps.toFixed(1)) : null;
    var tokPerSecText = count > 0 && tokPerSec !== null
      ? ('~' + Math.round(tokPerSec) + ' tok/s')
      : (avgTokPerSec !== null ? ('avg ' + Math.round(avgTokPerSec) + ' tok/s') : '');
    return {
      displayName: displayName,
      originalName: originalName,
      roleLabel: roleLabel,
      taskSummary: count > 0 ? (count + ' task đang chạy') : (online ? 'Rảnh (0 task)' : 'Offline'),
      hardwareSummary: hwParts.join(' • ') || '-',
      hostState: online ? hostState : 'OFFLINE',
      statusColor: hostStateDotColor(hostState, online),
      tokPerSec: tokPerSec,
      avgTokPerSec: avgTokPerSec,
      tokPerSecText: tokPerSecText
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

  function collectDragGroupNodes(targetNode, allNodes, edges, opts) {
    if (!targetNode) return [];
    if ((opts && opts.altKey === true) || targetNode.compactChild === true) {
      return [targetNode];
    }
    var eligible =
      targetNode.kind === 'machine' ||
      targetNode.kind === 'hub' ||
      targetNode.kind === 'brain' ||
      Boolean(targetNode.isBrain);
    if (!eligible) return [targetNode];

    var nodes = Array.isArray(allNodes) ? allNodes : [];
    var edgeList = Array.isArray(edges) ? edges : [];
    var edgeChildIds = {};
    for (var i = 0; i < edgeList.length; i++) {
      var e = edgeList[i];
      if (e && e.from === targetNode.id) edgeChildIds[e.to] = true;
    }

    var hasSeparateMachineOwner = false;
    if (targetNode.kind === 'hub' && targetNode.nodeId) {
      for (var j = 0; j < nodes.length; j++) {
        var m = nodes[j];
        if (
          m &&
          m.id !== targetNode.id &&
          !m.compactChild &&
          (m.kind === 'machine' || m.kind === 'brain' || Boolean(m.isBrain)) &&
          m.nodeId === targetNode.nodeId
        ) {
          hasSeparateMachineOwner = true;
          break;
        }
      }
    }

    var result = [targetNode];
    var seen = {};
    seen[targetNode.id] = true;
    for (var k = 0; k < nodes.length; k++) {
      var c = nodes[k];
      if (!c || c.compactChild !== true || c.id === targetNode.id) continue;
      var matches =
        c.parentId === targetNode.id ||
        Boolean(edgeChildIds[c.id]) ||
        (!c.parentId &&
          targetNode.nodeId &&
          c.nodeId === targetNode.nodeId &&
          !(targetNode.kind === 'hub' && hasSeparateMachineOwner));
      if (matches && !seen[c.id]) {
        seen[c.id] = true;
        result.push(c);
      }
    }
    return result;
  }

  function computeClampedGroupMove(members, dx, dy, bounds) {
    if (!Array.isArray(members) || members.length === 0) {
      return { dx: 0, dy: 0, positions: [] };
    }
    var b = bounds || {};
    var minX = Number.isFinite(b.minX) ? b.minX : 0;
    var minY = Number.isFinite(b.minY) ? b.minY : 0;
    var maxX = Number.isFinite(b.maxX) ? b.maxX : 2240;
    var maxY = Number.isFinite(b.maxY) ? b.maxY : 1040;
    var reqDx = Number(dx) || 0;
    var reqDy = Number(dy) || 0;

    var gMinX = Infinity, gMinY = Infinity, gMaxX = -Infinity, gMaxY = -Infinity;
    for (var i = 0; i < members.length; i++) {
      var m = members[i];
      var ox = m.origX !== undefined ? m.origX : m.x;
      var oy = m.origY !== undefined ? m.origY : m.y;
      var w = m.w !== undefined ? m.w : 216;
      var h = m.h !== undefined ? m.h : 96;
      if (ox < gMinX) gMinX = ox;
      if (oy < gMinY) gMinY = oy;
      if (ox + w > gMaxX) gMaxX = ox + w;
      if (oy + h > gMaxY) gMaxY = oy + h;
    }

    var minDx = minX - gMinX, maxDx = maxX - gMaxX;
    var minDy = minY - gMinY, maxDy = maxY - gMaxY;
    var clampedDx = minDx <= maxDx ? Math.max(minDx, Math.min(maxDx, reqDx)) : minDx;
    var clampedDy = minDy <= maxDy ? Math.max(minDy, Math.min(maxDy, reqDy)) : minDy;

    var positions = [];
    for (var p = 0; p < members.length; p++) {
      var item = members[p];
      var ox2 = item.origX !== undefined ? item.origX : item.x;
      var oy2 = item.origY !== undefined ? item.origY : item.y;
      positions.push({ id: item.id, x: ox2 + clampedDx, y: oy2 + clampedDy });
    }
    return { dx: clampedDx, dy: clampedDy, positions: positions };
  }

  function formatSourceTypeBadge(sourceType) {
    var st = String(sourceType || '').trim().toLowerCase();
    if (st === 'daily_task') return { type: 'daily_task', icon: '📅', label: 'Daily Task', cls: 'is-daily' };
    if (st === 'evolution') return { type: 'evolution', icon: '🧬', label: 'Evolution', cls: 'is-evolve' };
    if (st === 'probe') return { type: 'probe', icon: '📡', label: 'Probe', cls: 'is-probe' };
    return { type: 'chat_ai', icon: '💬', label: 'Chat AI', cls: 'is-chat' };
  }

  function inferSourceTypeClient(item) {
    var explicit = String(item && (item.sourceType || item.source_type) || '').trim().toLowerCase();
    if (explicit === 'daily_task' || explicit === 'chat_ai' || explicit === 'evolution' || explicit === 'probe') return explicit;
    var hay = [item && item.source, item && item.taskLabel, item && item.task_label, item && item.actionLabel, item && item.detail]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (/daily[\s_-]*task|project_self_heal/.test(hay)) return 'daily_task';
    if (/overnight|self[-_\s]?evolv|self[-_\s]?heal|tiến\s*hóa|evolver/.test(hay)) return 'evolution';
    if (/probe|kiểm\s*tra\s*kênh|model-catalog|refresh_model_catalog/.test(hay)) return 'probe';
    return 'chat_ai';
  }

  function extractCanonicalLiveFlows(mat, opts) {
    var m = mat && typeof mat === 'object' ? mat : {};
    var o = opts && typeof opts === 'object' ? opts : {};
    var nowMs = Number(o.nowMs) || Date.now();
    var nodeList = [].concat(Array.isArray(o.nodes) ? o.nodes : [], Array.isArray(m.nodes) ? m.nodes : []);
    var nameMap = {};
    for (var i = 0; i < nodeList.length; i++) {
      var nd = nodeList[i];
      if (!nd) continue;
      var nid = String(nd.nodeId || nd.node_id || nd.id || '').trim();
      var nm = String(nd.display_name || nd.displayName || nd.nodeName || nd.hostname || nid).replace(/\s*★$/, '').trim();
      if (nid && nm && !nameMap[nid]) nameMap[nid] = nm;
    }

    var out = [];
    var seenIds = {};
    var seenRouteTask = {};
    var pushFlow = function (raw, isEdge) {
      if (!raw || typeof raw !== 'object') return;
      var st = String(raw.status || (raw.active ? 'running' : '')).toLowerCase();
      if (st !== 'running') return;
      if (isEdge && raw.active === false) return;
      var startedStr = raw.startedAt || raw.started_at || '';
      var updatedStr = raw.updatedAt || raw.updated_at || startedStr;
      var updMs = updatedStr ? Date.parse(updatedStr) : 0;
      if (updMs > 0 && nowMs - updMs > 180000) return;

      var id = String(raw.id || '').trim();
      var fromId = String(raw.fromNodeId || raw.source_id || '').trim();
      var toId = String(raw.toNodeId || raw.target_id || fromId || '').trim();
      var taskId = String(raw.task_id || raw.jobId || '').trim();
      var routeKey = fromId + '->' + toId + ':' + (taskId || '');
      if (id && seenIds[id]) return;
      if (taskId && seenRouteTask[routeKey]) return;
      if (id) seenIds[id] = true;
      if (taskId) seenRouteTask[routeKey] = true;

      var startedMs = startedStr ? Date.parse(startedStr) : 0;
      var durationMs = startedMs > 0 ? Math.max(0, nowMs - startedMs) : (Number(raw.liveDurationMs || raw.elapsed_ms || raw.durationMs) || 0);
      var label = String(raw.taskLabel || raw.task_label || raw.actionLabel || raw.detail || '').trim().slice(0, 80);
      var model = String(raw.model || raw.model_id || raw.engine || '').trim();

      out.push({
        id: id || ('edge-' + fromId + '-' + toId + '-' + out.length),
        sourceType: inferSourceTypeClient(raw),
        taskLabel: label,
        fromNodeId: fromId,
        fromNodeName: String(raw.fromNodeName || raw.source_name || nameMap[fromId] || fromId || 'Hub').replace(/\s*★$/, ''),
        toNodeId: toId,
        toNodeName: String(raw.toNodeName || raw.target_name || nameMap[toId] || toId || 'Worker').replace(/\s*★$/, ''),
        engine: String(raw.engine || '').trim(),
        model: model,
        startedAt: startedStr || (startedMs > 0 ? new Date(startedMs).toISOString() : ''),
        startedAtMs: startedMs || 0,
        durationMs: durationMs,
        status: 'running'
      });
    };

    var flows = Array.isArray(m.flows) ? m.flows : [];
    for (var f = 0; f < flows.length; f++) pushFlow(flows[f], false);
    var edges = Array.isArray(m.activeEdges)
      ? m.activeEdges
      : (Array.isArray(m.edges) ? m.edges : []);
    for (var e = 0; e < edges.length; e++) pushFlow(edges[e], true);

    out.sort(function (a, b) { return (b.startedAtMs || 0) - (a.startedAtMs || 0); });
    return out;
  }

  var api = {
    formatElapsedSec: formatElapsedSec,
    resolveEdgeDestination: resolveEdgeDestination,
    buildEdgeTooltipData: buildEdgeTooltipData,
    buildNodeTooltipData: buildNodeTooltipData,
    hostStateDotColor: hostStateDotColor,
    dedupeRunningMatrixFlows: dedupeRunningMatrixFlows,
    formatServiceSummaryChip: formatServiceSummaryChip,
    collectDragGroupNodes: collectDragGroupNodes,
    computeClampedGroupMove: computeClampedGroupMove,
    formatSourceTypeBadge: formatSourceTypeBadge,
    extractCanonicalLiveFlows: extractCanonicalLiveFlows
  };
  if (typeof window !== 'undefined') window.TunLinkTopoHelpers = api;
  if (typeof globalThis !== 'undefined') globalThis.TunLinkTopoHelpers = api;
})();
