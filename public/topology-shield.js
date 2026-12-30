(function () {
  'use strict';

  var EXTERNAL_NODE_IDS = ['world-api', 'alliance-api', 'group-api', 'cloud-pool'];

  var GUARD_LABELS = {
    bind: 'Bind Port',
    path: 'Path Fence',
    secret: 'Secret Redact',
    loop: 'Loop Breaker'
  };

  var NS = 'http://www.w3.org/2000/svg';

  function escapeHtml(str) {
    var s = String(str);
    return s.replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
  }

  function isExternal(id) {
    return EXTERNAL_NODE_IDS.indexOf(id) !== -1;
  }

  function isBoundaryCrossingEdge(edge) {
    var fromExt = isExternal(edge.from);
    var toExt = isExternal(edge.to);
    return fromExt !== toExt;
  }

  function resolveShieldBadgeMeta(shieldData) {
    shieldData = shieldData || {};
    var status = shieldData.status;
    if (status === 'alert') {
      return {
        status: 'alert', label: 'SHIELD ALERT', tone: 'alert',
        stroke: '#ef4444', fill: 'rgba(239,68,68,0.06)',
        badgeBg: '#7f1d1d', badgeBorder: '#ef4444', badgeText: '#fecaca',
        dot: '#ef4444'
      };
    }
    if (status === 'warn') {
      return {
        status: 'warn', label: 'SHIELD WARN', tone: 'warn',
        stroke: '#f59e0b', fill: 'rgba(245,158,11,0.05)',
        badgeBg: '#78350f', badgeBorder: '#f59e0b', badgeText: '#fde68a',
        dot: '#f59e0b'
      };
    }
    return {
      status: 'ok', label: 'SHIELD ON', tone: 'ok',
      stroke: '#10b981', fill: 'rgba(16,185,129,0.04)',
      badgeBg: '#064e3b', badgeBorder: '#10b981', badgeText: '#a7f3d0',
      dot: '#10b981'
    };
  }

  function computeLocalSwarmPerimeter(nodeRects, opts) {
    nodeRects = nodeRects || [];
    opts = opts || {};
    var included = [];
    var i, item;
    for (i = 0; i < nodeRects.length; i++) {
      item = nodeRects[i];
      if (isExternal(item.id)) continue;
      if (item.id === 'hub-core' ||
          (item.kind === 'machine' && item.online !== false) ||
          (item.compactChild === true && item.online !== false)) {
        included.push(item);
      }
    }
    if (included.length === 0) return { visible: false };

    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (i = 0; i < included.length; i++) {
      item = included[i];
      if (item.x < minX) minX = item.x;
      if (item.y < minY) minY = item.y;
      if (item.x + item.w > maxX) maxX = item.x + item.w;
      if (item.y + item.h > maxY) maxY = item.y + item.h;
    }

    var padX = opts.padX != null ? opts.padX : 24;
    var padY = opts.padY != null ? opts.padY : 22;
    var rawW = maxX - minX + 2 * padX;
    var rawH = maxY - minY + 2 * padY;
    var w = Math.max(rawW, 260);
    var h = Math.max(rawH, 140);

    var hub = null;
    for (i = 0; i < included.length; i++) {
      if (included[i].id === 'hub-core') { hub = included[i]; break; }
    }

    var routerGate;
    if (hub) {
      routerGate = { x: hub.x + 8, y: hub.y - 26 };
    } else {
      routerGate = { x: minX + 14, y: minY - 12 };
    }

    return {
      visible: true,
      x: minX - padX,
      y: minY - padY,
      width: w,
      height: h,
      rx: 16,
      routerGate: routerGate,
      memberCount: included.length
    };
  }

  function buildShieldTooltipHtml(shieldData, opts) {
    shieldData = shieldData || {};
    opts = opts || {};
    var meta = resolveShieldBadgeMeta(shieldData);
    var html = '<div style="position:relative;padding:14px;background:rgba(8,8,12,0.97);border:1px solid ' +
      meta.badgeBorder + ';border-radius:12px;color:#e2e8f0;font-size:12px;line-height:1.5;min-width:220px;box-shadow:0 8px 32px rgba(0,0,0,0.6);">';

    html += '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">';
    html += '<span style="font-size:16px;">\uD83D\uDEE1\uFE0F</span>';
    html += '<span style="font-weight:700;">Swarm Shield</span>';
    html += '<span style="margin-left:auto;padding:2px 8px;border-radius:6px;font-size:10px;font-weight:700;' +
      'background:' + meta.badgeBg + ';color:' + meta.badgeText + ';border:1px solid ' + meta.badgeBorder + ';">' +
      escapeHtml(meta.label) + '</span>';
    html += '</div>';

    if (opts.routeTitle) {
      html += '<div style="margin-bottom:8px;padding:4px 8px;border-radius:6px;background:rgba(255,255,255,0.04);' +
        'font-size:11px;color:#94a3b8;">' + escapeHtml(opts.routeTitle) + '</div>';
    }

    var guards = ['bind', 'path', 'secret', 'loop'];
    var activeGuards = shieldData.active_guards || [];
    html += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 12px;margin-bottom:10px;">';
    for (var g = 0; g < guards.length; g++) {
      var gName = guards[g];
      var gLabel = GUARD_LABELS[gName] || gName;
      var gOn = activeGuards.indexOf(gName) !== -1;
      var gColor = gOn ? '#10b981' : '#475569';
      var gStatusOn = 'ON';
      var gStatusOff = 'OFF';
      html += '<div style="display:flex;align-items:center;gap:6px;">' +
        '<span style="width:6px;height:6px;border-radius:50%;background:' + gColor + ';display:inline-block;"></span>' +
        '<span style="color:#94a3b8;">' + escapeHtml(gLabel) + '</span>' +
        '<span style="margin-left:auto;font-weight:600;color:' + gColor + ';">' +
        (gOn ? gStatusOn : gStatusOff) + '</span></div>';
    }
    html += '</div>';

    var redacted = shieldData.redacted_count || 0;
    var blocked = shieldData.blocked_count || 0;
    html += '<div style="display:flex;gap:16px;margin-bottom:8px;font-size:11px;">';
    html += '<span>Secrets đã che: <strong style="color:#e2e8f0;">' + escapeHtml(redacted) + '</strong></span>';
    html += '<span>Đã chặn: <strong style="color:#e2e8f0;">' + escapeHtml(blocked) + '</strong></span>';
    html += '</div>';

    var unsafeBinds = shieldData.unsafe_binds || [];
    html += '<div style="margin-bottom:8px;">';
    html += '<div style="font-size:10px;color:#64748b;margin-bottom:4px;">Port hở</div>';
    if (unsafeBinds.length === 0) {
      html += '<div style="color:#10b981;font-size:11px;">Không có</div>';
    } else {
      html += '<div style="font-size:11px;">';
      for (var b = 0; b < unsafeBinds.length; b++) {
        var ub = unsafeBinds[b];
        var ubText = typeof ub === 'string'
          ? ub
          : ((ub.service ? ub.service + ' @ ' : '') + (ub.host || '') + (ub.port != null ? ':' + ub.port : '') || ub.code || 'unsafe-bind');
        html += '<div style="color:#f59e0b;">' + escapeHtml(ubText) + '</div>';
      }
      html += '</div>';
    }
    html += '</div>';

    var events = shieldData.recent_events || [];
    events = events.slice(0, 3);
    if (events.length > 0) {
      html += '<div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.06);">';
      html += '<div style="font-size:10px;color:#64748b;margin-bottom:4px;">Sự kiện gần nhất (' + events.length + ')</div>';
      for (var e = 0; e < events.length; e++) {
        var ev = events[e] || {};
        var isCrit = ev.action === 'blocked' || ev.action === 'quarantined' || ev.severity === 'critical';
        var evText = [ev.code || ev.type || 'EVENT', ev.target || ev.path || ev.reason || ''].filter(Boolean).join(': ');
        html += '<div class="topo-shield-ev" style="font-size:10px;color:#94a3b8;padding:2px 0;">' +
          '<span style="color:' + (isCrit ? '#ef4444' : '#f59e0b') + '">\u25CF</span> ' +
          escapeHtml(evText) + '</div>';
      }
      html += '</div>';
    }

    html += '</div>';
    return html;
  }

  function renderShieldPerimeterSvg(svgEl, perimeter, shieldData) {
    if (!svgEl || !perimeter || !perimeter.visible) return null;

    var existing = svgEl.querySelectorAll('.topo-shield-layer');
    for (var i = 0; i < existing.length; i++) {
      existing[i].parentNode.removeChild(existing[i]);
    }

    var meta = resolveShieldBadgeMeta(shieldData);
    var docFrag = document.createDocumentFragment();
    var g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'topo-shield-layer');
    g.setAttribute('data-topo-shield', '1');

    var rect = document.createElementNS(NS, 'rect');
    rect.setAttribute('class', 'topo-shield-rect');
    rect.setAttribute('x', perimeter.x);
    rect.setAttribute('y', perimeter.y);
    rect.setAttribute('width', perimeter.width);
    rect.setAttribute('height', perimeter.height);
    rect.setAttribute('rx', perimeter.rx || 16);
    rect.setAttribute('fill', meta.fill);
    rect.setAttribute('stroke', meta.stroke);
    rect.setAttribute('stroke-dasharray', '6 5');
    rect.setAttribute('stroke-width', '1.5');
    g.appendChild(rect);

    var hitRect = document.createElementNS(NS, 'rect');
    hitRect.setAttribute('class', 'topo-shield-hit');
    hitRect.setAttribute('data-topo-shield', '1');
    hitRect.setAttribute('x', perimeter.x);
    hitRect.setAttribute('y', perimeter.y);
    hitRect.setAttribute('width', perimeter.width);
    hitRect.setAttribute('height', perimeter.height);
    hitRect.setAttribute('fill', 'none');
    hitRect.setAttribute('stroke', 'transparent');
    hitRect.setAttribute('stroke-width', '12');
    g.appendChild(hitRect);

    var badgeG = document.createElementNS(NS, 'g');
    badgeG.setAttribute('class', 'topo-shield-badge');
    badgeG.setAttribute('data-topo-shield', '1');
    badgeG.setAttribute('data-topo-shield-badge', '1');
    var gx = perimeter.routerGate ? perimeter.routerGate.x : perimeter.x + 14;
    var gy = perimeter.routerGate ? perimeter.routerGate.y : perimeter.y - 12;
    badgeG.setAttribute('transform', 'translate(' + gx + ',' + gy + ')');

    var badgeRect = document.createElementNS(NS, 'rect');
    badgeRect.setAttribute('rx', '6');
    badgeRect.setAttribute('fill', meta.badgeBg);
    badgeRect.setAttribute('stroke', meta.badgeBorder);
    badgeRect.setAttribute('stroke-width', '1');
    badgeRect.setAttribute('x', '0');
    badgeRect.setAttribute('y', '0');
    badgeRect.setAttribute('width', '98');
    badgeRect.setAttribute('height', '20');
    badgeG.appendChild(badgeRect);

    var dot = document.createElementNS(NS, 'circle');
    dot.setAttribute('cx', '10');
    dot.setAttribute('cy', '10');
    dot.setAttribute('r', '3');
    dot.setAttribute('fill', meta.dot);
    badgeG.appendChild(dot);

    var text = document.createElementNS(NS, 'text');
    text.setAttribute('x', '18');
    text.setAttribute('y', '14');
    text.setAttribute('fill', meta.badgeText);
    text.setAttribute('font-size', '9');
    text.setAttribute('font-weight', '700');
    text.textContent = meta.label;
    badgeG.appendChild(text);

    g.appendChild(badgeG);
    docFrag.appendChild(g);

    var defs = svgEl.querySelector('defs');
    if (defs && defs.nextSibling) {
      svgEl.insertBefore(g, defs.nextSibling);
    } else if (defs) {
      svgEl.insertBefore(g, defs.nextSibling);
    } else {
      svgEl.insertBefore(g, svgEl.firstChild);
    }

    return g;
  }

  var api = {
    EXTERNAL_NODE_IDS: EXTERNAL_NODE_IDS,
    GUARD_LABELS: GUARD_LABELS,
    isBoundaryCrossingEdge: isBoundaryCrossingEdge,
    resolveShieldBadgeMeta: resolveShieldBadgeMeta,
    computeLocalSwarmPerimeter: computeLocalSwarmPerimeter,
    buildShieldTooltipHtml: buildShieldTooltipHtml,
    renderShieldPerimeterSvg: renderShieldPerimeterSvg
  };

  if (typeof window !== 'undefined') {
    window.TunLinkTopoShield = api;
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.TunLinkTopoShield = api;
  }
})();
