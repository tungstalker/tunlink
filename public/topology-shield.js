/**
 * Shared Swarm Shield Gates (EXACTLY 2 compact gates: Inbound & Outbound),
 * 2-stage untrusted->verified wire coloring, and XSS-safe Shield tooltip.
 * ZERO full-map yellow frame; ZERO blur/drop-shadow/SVG filters (60fps).
 */
(function () {
  'use strict';

  var EXTERNAL_NODE_IDS = ['world-api', 'alliance-api', 'group-api', 'cloud-pool'];
  var INGRESS_NODE_IDS = ['world-api', 'alliance-api', 'group-api'];
  var GUARD_LABELS = {
    bind: 'Bind',
    path: 'Path',
    secret: 'Secret',
    loop: 'Loop'
  };
  var SHIELD_WIRE_COLORS = {
    untrusted: '#a78bfa',
    untrustedIdle: '#64748b',
    localAi: '#22d3ee',
    agyRequest: '#f59e0b',
    agyReply: '#10b981',
    redacted: '#f59e0b',
    blocked: '#ef4444'
  };
  var NS = 'http://www.w3.org/2000/svg';

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isExternal(id) {
    return EXTERNAL_NODE_IDS.indexOf(id) !== -1;
  }

  function isBoundaryCrossingEdge(edge) {
    if (!edge) return false;
    return isExternal(edge.from) !== isExternal(edge.to);
  }

  function resolveShieldBadgeMeta(shieldData) {
    var d = (shieldData && typeof shieldData === 'object') ? shieldData : {};
    var status = String(d.status || '').toLowerCase();
    if (status === 'alert' || Number(d.blocked_count) > 0) {
      return {
        status: 'alert', label: 'Shield: ALERT', shortLabel: 'ALERT', tone: 'alert',
        stroke: '#ef4444', fill: 'rgba(127,29,29,0.92)', badgeBg: '#7f1d1d',
        badgeBorder: '#ef4444', badgeText: '#fecaca', dot: '#ef4444', pillCls: 'pill pill-err'
      };
    }
    if (status === 'warn' || Number(d.redacted_count) > 0 || (Array.isArray(d.unsafe_binds) && d.unsafe_binds.length > 0)) {
      return {
        status: 'warn', label: 'Shield: WARN', shortLabel: 'WARN', tone: 'warn',
        stroke: '#f59e0b', fill: 'rgba(120,53,15,0.92)', badgeBg: '#78350f',
        badgeBorder: '#f59e0b', badgeText: '#fde68a', dot: '#f59e0b', pillCls: 'pill pill-warn'
      };
    }
    return {
      status: 'ok', label: 'Shield: OK', shortLabel: 'OK', tone: 'ok',
      stroke: '#10b981', fill: 'rgba(6,78,59,0.92)', badgeBg: '#064e3b',
      badgeBorder: '#10b981', badgeText: '#a7f3d0', dot: '#10b981', pillCls: 'pill pill-ok'
    };
  }

  function computeSharedShieldGates(nodeRects) {
    var list = Array.isArray(nodeRects) ? nodeRects : [];
    var hub = null;
    var cloud = null;
    var brain = null;
    var ingress = [];
    for (var i = 0; i < list.length; i++) {
      var n = list[i];
      if (!n) continue;
      if (n.id === 'hub-core') hub = n;
      else if (n.id === 'cloud-pool') cloud = n;
      else if (n.isBrain) brain = n;
      if (INGRESS_NODE_IDS.indexOf(n.id) !== -1) ingress.push(n);
    }

    var SIZE = 32;
    var HALF = SIZE / 2;
    var inboundGate = null;
    var outboundGate = null;
    var gates = [];

    if (hub) {
      var ingressRight = -Infinity;
      for (var j = 0; j < ingress.length; j++) {
        ingressRight = Math.max(ingressRight, ingress[j].x + ingress[j].w);
      }
      var inCx = Number.isFinite(ingressRight)
        ? Math.round((ingressRight + hub.x) / 2)
        : Math.round(hub.x - 40);
      var gateX = Math.max(8, inCx - HALF);
      var midY = Math.round(hub.y + hub.h / 2);
      var gateY = Math.round(midY - HALF);
      inboundGate = {
        id: 'inbound-shield',
        label: 'Shield IN',
        shortLabel: 'IN',
        x: gateX, y: gateY, width: SIZE, height: SIZE,
        cx: gateX + HALF, cy: midY,
        ports: [
          { source: 'world-api', x: gateX + HALF, y: Math.round(midY - 14) },
          { source: 'alliance-api', x: gateX + HALF, y: Math.round(midY) },
          { source: 'group-api', x: gateX + HALF, y: Math.round(midY + 14) }
        ]
      };
      gates.push(inboundGate);
    }

    if (brain || hub) {
      var anchorLeft = brain || hub;
      var localRight = anchorLeft.x + anchorLeft.w;
      var outCx = cloud
        ? Math.round((localRight + cloud.x) / 2)
        : Math.round(localRight + 48);
      var outX = Math.round(outCx - HALF);
      var outMidY = cloud
        ? Math.round((anchorLeft.y + anchorLeft.h / 2 + cloud.y + cloud.h / 2) / 2)
        : Math.round(anchorLeft.y + anchorLeft.h / 2);
      var outY = Math.round(outMidY - HALF);
      outboundGate = {
        id: 'outbound-shield',
        label: 'Shield OUT',
        shortLabel: 'OUT',
        x: outX, y: outY, width: SIZE, height: SIZE,
        cx: outX + HALF, cy: outMidY,
        ports: [
          { lane: 'request', x: outX + HALF, y: Math.round(outMidY - 8) },
          { lane: 'reply', x: outX + HALF, y: Math.round(outMidY + 8) }
        ]
      };
      gates.push(outboundGate);
    }

    return {
      gates: gates,
      inboundGate: inboundGate,
      outboundGate: outboundGate,
      hasFullMapFrame: false
    };
  }

  function resolveEdgeShieldColors(edge, shieldData) {
    var e = edge || {};
    var d = shieldData || {};
    var innerColor = SHIELD_WIRE_COLORS.localAi;
    if ((e.isAgy && e.direction === 'outbound') || e.tone === 'amber') {
      innerColor = SHIELD_WIRE_COLORS.agyRequest;
    } else if ((e.isAgy && e.direction === 'inbound') || e.tone === 'emerald') {
      innerColor = SHIELD_WIRE_COLORS.agyReply;
    }
    var gateAccent = innerColor;
    if (Number(d.blocked_count) > 0) gateAccent = SHIELD_WIRE_COLORS.blocked;
    else if (Number(d.redacted_count) > 0) gateAccent = SHIELD_WIRE_COLORS.redacted;
    return {
      outerColor: SHIELD_WIRE_COLORS.untrusted,
      innerColor: innerColor,
      gateAccent: gateAccent,
      isBoundary: isBoundaryCrossingEdge(e)
    };
  }

  function polyToD(pts, radius) {
    if (!pts || pts.length < 2) return '';
    var rMax = Math.max(0, Number(radius) || 6);
    var d = 'M ' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
    for (var i = 1; i < pts.length - 1; i++) {
      var prev = pts[i - 1], cur = pts[i], next = pts[i + 1];
      var dx1 = cur.x - prev.x, dy1 = cur.y - prev.y;
      var dx2 = next.x - cur.x, dy2 = next.y - cur.y;
      var l1 = Math.hypot(dx1, dy1), l2 = Math.hypot(dx2, dy2);
      var r = Math.min(rMax, l1 * 0.45, l2 * 0.45);
      if (r < 1) d += ' L ' + cur.x.toFixed(1) + ' ' + cur.y.toFixed(1);
      else d += ' L ' + (cur.x - (dx1 / l1) * r).toFixed(1) + ' ' + (cur.y - (dy1 / l1) * r).toFixed(1) +
        ' Q ' + cur.x.toFixed(1) + ' ' + cur.y.toFixed(1) + ' ' + (cur.x + (dx2 / l2) * r).toFixed(1) + ' ' + (cur.y + (dy2 / l2) * r).toFixed(1);
    }
    var last = pts[pts.length - 1];
    return d + ' L ' + last.x.toFixed(1) + ' ' + last.y.toFixed(1);
  }

  function splitWireAtShieldGate(points, gate, opts) {
    var pts = Array.isArray(points) ? points : [];
    if (pts.length < 2 || !gate) return { outerPathD: '', innerPathD: '', gateX: 0, crossY: 0 };
    var gateX = Number(gate.cx != null ? gate.cx : (gate.x + gate.width / 2));
    var radius = (opts && opts.radius) != null ? opts.radius : 6;
    var leftPts = [];
    var rightPts = [];
    var crossY = pts[0].y;
    var splitFound = false;

    for (var i = 0; i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1];
      if (!splitFound) leftPts.push(a);
      var crosses = (a.x <= gateX && b.x >= gateX) || (a.x >= gateX && b.x <= gateX);
      if (!splitFound && crosses && Math.abs(b.x - a.x) > 0.01) {
        var t = (gateX - a.x) / (b.x - a.x);
        crossY = a.y + (b.y - a.y) * t;
        var mid = { x: gateX, y: crossY };
        leftPts.push(mid);
        rightPts.push(mid);
        splitFound = true;
      } else if (splitFound) {
        rightPts.push(a);
      }
    }
    var last = pts[pts.length - 1];
    if (!splitFound) {
      var midIdx = Math.floor(pts.length / 2);
      crossY = pts[midIdx].y;
      var fallbackMid = { x: gateX, y: crossY };
      leftPts = pts.slice(0, midIdx).concat([fallbackMid]);
      rightPts = [fallbackMid].concat(pts.slice(midIdx));
    } else {
      rightPts.push(last);
    }

    var isOutbound = gate.id === 'outbound-shield';
    var leftD = polyToD(leftPts, radius);
    var rightD = polyToD(rightPts, radius);
    return {
      outerPathD: isOutbound ? rightD : leftD,
      innerPathD: isOutbound ? leftD : rightD,
      gateX: gateX,
      crossY: crossY
    };
  }

  function buildShieldTooltipHtml(shieldData, opts) {
    var d = (shieldData && typeof shieldData === 'object') ? shieldData : {};
    var o = (opts && typeof opts === 'object') ? opts : {};
    var meta = resolveShieldBadgeMeta(d);
    var active = Array.isArray(d.active_guards) ? d.active_guards : ['bind', 'path', 'secret', 'loop'];
    var html = '<div class="topo-shield-tip">';
    html += '<div class="topo-tip-head"><strong>🛡️ ' + esc(o.gateLabel || 'Swarm Shield') + '</strong><span class="topo-tip-pill" style="border-color:' + meta.badgeBorder + ';color:' + meta.badgeText + ';">' + esc(meta.label) + '</span></div>';
    if (o.routeTitle) html += '<div class="topo-tip-sub">' + esc(o.routeTitle) + '</div>';
    html += '<div class="topo-shield-tip-guards">';
    var order = ['bind', 'path', 'secret', 'loop'];
    for (var i = 0; i < order.length; i++) {
      var k = order[i];
      var on = active.indexOf(k) !== -1;
      html += '<div class="topo-shield-tip-guard"><span>' + esc(GUARD_LABELS[k] || k) + '</span><strong style="color:' + (on ? '#34d399' : '#94a3b8') + ';">' + (on ? 'ON' : 'OFF') + '</strong></div>';
    }
    html += '</div>';
    html += '<div class="topo-tip-row"><span>Secrets đã che:</span><strong>' + esc(Number(d.redacted_count) || 0) + '</strong></div>';
    html += '<div class="topo-tip-row"><span>Đã chặn:</span><strong>' + esc(Number(d.blocked_count) || 0) + '</strong></div>';
    var binds = Array.isArray(d.unsafe_binds) ? d.unsafe_binds : [];
    var bindLabel = binds.length === 0 ? 'Không có' : binds.map(function (b) {
      return typeof b === 'string' ? b : ((b.service ? b.service + '@' : '') + (b.host || '') + (b.port != null ? ':' + b.port : ''));
    }).join(', ');
    html += '<div class="topo-tip-row"><span>Port hở:</span><strong>' + esc(bindLabel) + '</strong></div>';
    var events = (Array.isArray(d.recent_events) ? d.recent_events : []).slice(0, 3);
    if (events.length > 0) {
      html += '<ul class="topo-shield-tip-events">';
      for (var e = 0; e < events.length; e++) {
        var ev = events[e] || {};
        html += '<li class="topo-shield-ev">' + esc([ev.code || ev.type || 'EVENT', ev.target || ev.reason || ''].filter(Boolean).join(': ')) + '</li>';
      }
      html += '</ul>';
    }
    html += '</div>';
    return html;
  }

  function updateShieldToolbarPill(shieldData) {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    var pill = document.getElementById('topo-shield-pill');
    if (!pill) return;
    var meta = resolveShieldBadgeMeta(shieldData);
    pill.textContent = '🛡️ ' + meta.label;
    pill.className = meta.pillCls + ' topo-shield-pill';
  }

  function renderSharedShieldGatesSvg(svgEl, gatesInfo, shieldData) {
    updateShieldToolbarPill(shieldData);
    if (!svgEl || typeof document === 'undefined') return null;
    var old = svgEl.querySelectorAll('.topo-shield-layer');
    for (var i = 0; i < old.length; i++) old[i].parentNode && old[i].parentNode.removeChild(old[i]);
    var gates = gatesInfo && Array.isArray(gatesInfo.gates) ? gatesInfo.gates : [];
    if (gates.length === 0) return null;

    var meta = resolveShieldBadgeMeta(shieldData);
    var layer = document.createElementNS(NS, 'g');
    layer.setAttribute('class', 'topo-shield-layer');
    layer.setAttribute('data-topo-shield', '1');
    layer.setAttribute('opacity', '1');

    for (var gIdx = 0; gIdx < gates.length; gIdx++) {
      var gate = gates[gIdx];
      var grp = document.createElementNS(NS, 'g');
      grp.setAttribute('class', 'topo-shield-gate');
      grp.setAttribute('data-topo-shield', '1');
      grp.setAttribute('data-shield-gate-id', gate.id);
      grp.setAttribute('opacity', '1');

      var bar = document.createElementNS(NS, 'rect');
      bar.setAttribute('class', 'topo-shield-gate-bar');
      bar.setAttribute('x', gate.x);
      bar.setAttribute('y', gate.y);
      bar.setAttribute('width', gate.width);
      bar.setAttribute('height', gate.height);
      bar.setAttribute('rx', '8');
      bar.setAttribute('fill', '#0f172a');
      bar.setAttribute('stroke', meta.stroke);
      bar.setAttribute('stroke-width', '2.2');
      grp.appendChild(bar);

      var icon = document.createElementNS(NS, 'path');
      icon.setAttribute('d', 'M ' + gate.cx + ' ' + (gate.y + 5) +
        ' l 7.5 3 v 5.5 c 0 4 -2.9 7 -7.5 8.5 c -4.6 -1.5 -7.5 -4.5 -7.5 -8.5 v -5.5 z');
      icon.setAttribute('fill', meta.badgeBg);
      icon.setAttribute('stroke', meta.stroke);
      icon.setAttribute('stroke-width', '1.3');
      grp.appendChild(icon);

      var pillW = gate.shortLabel.length > 2 ? 32 : 24;
      var pillBg = document.createElementNS(NS, 'rect');
      pillBg.setAttribute('x', Math.round(gate.cx - pillW / 2));
      pillBg.setAttribute('y', gate.y + gate.height + 3);
      pillBg.setAttribute('width', pillW);
      pillBg.setAttribute('height', '13');
      pillBg.setAttribute('rx', '4');
      pillBg.setAttribute('fill', '#0f172a');
      pillBg.setAttribute('stroke', meta.stroke);
      pillBg.setAttribute('stroke-width', '1.2');
      grp.appendChild(pillBg);

      var txt = document.createElementNS(NS, 'text');
      txt.setAttribute('x', gate.cx);
      txt.setAttribute('y', gate.y + gate.height + 12.5);
      txt.setAttribute('fill', meta.badgeText);
      txt.setAttribute('text-anchor', 'middle');
      txt.textContent = gate.shortLabel;
      grp.appendChild(txt);

      layer.appendChild(grp);
    }

    svgEl.appendChild(layer);
    return layer;
  }

  var api = {
    EXTERNAL_NODE_IDS: EXTERNAL_NODE_IDS,
    INGRESS_NODE_IDS: INGRESS_NODE_IDS,
    GUARD_LABELS: GUARD_LABELS,
    SHIELD_WIRE_COLORS: SHIELD_WIRE_COLORS,
    isBoundaryCrossingEdge: isBoundaryCrossingEdge,
    resolveShieldBadgeMeta: resolveShieldBadgeMeta,
    computeSharedShieldGates: computeSharedShieldGates,
    resolveEdgeShieldColors: resolveEdgeShieldColors,
    splitWireAtShieldGate: splitWireAtShieldGate,
    buildShieldTooltipHtml: buildShieldTooltipHtml,
    updateShieldToolbarPill: updateShieldToolbarPill,
    renderSharedShieldGatesSvg: renderSharedShieldGatesSvg
  };

  if (typeof window !== 'undefined') window.TunLinkTopoShield = api;
  if (typeof globalThis !== 'undefined') globalThis.TunLinkTopoShield = api;
})();
