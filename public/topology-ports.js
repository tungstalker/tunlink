/**
 * Monotonic non-crossing port distribution & nearest-edge orthogonal routing.
 * Zero npm deps; zero blur/drop-shadow/SVG filters (60fps).
 */
(function () {
  'use strict';

  var MIN_PORT_SPACING = 14;
  var MAX_PORT_SPACING = 16;
  var INGRESS_ORDER = { 'world-api': 0, 'alliance-api': 1, 'group-api': 2 };

  function chooseNearestEdgeSide(sourceRect, targetRect) {
  if (!sourceRect || !targetRect) return 'left';
    if (sourceRect.x + sourceRect.w <= targetRect.x + 12) return 'left';
    if (sourceRect.y >= targetRect.y + targetRect.h - 8) return 'bottom';
    if (sourceRect.x >= targetRect.x + targetRect.w - 12) return 'right';
    return 'top';
  }

  function distributeSidePorts(cardRect, side, items, opts) {
  if (!cardRect) return new Map();
  items = Array.isArray(items) ? items : [];
  opts = opts || {};
    items = Array.isArray(items) ? items : [];
    opts = opts || {};
    var minSpacing = Math.max(12, opts.minSpacing != null ? Number(opts.minSpacing) : MIN_PORT_SPACING);
    var maxSpacing = Math.max(minSpacing, opts.maxSpacing != null ? Number(opts.maxSpacing) : MAX_PORT_SPACING);
    var edgePad = opts.edgePad != null ? Number(opts.edgePad) : 14;
    var isVertical = side === 'left' || side === 'right';
    var cardLength = isVertical ? cardRect.h : cardRect.w;
    var n = items.length;
    var result = new Map();
    if (n === 0) return result;

    var sorted = items.slice().sort(function (a, b) {
      if (a.sortCoord !== b.sortCoord) return a.sortCoord - b.sortCoord;
      var sa = String(a.id), sb = String(b.id);
      return sa < sb ? -1 : (sa > sb ? 1 : 0);
    });

    var step = 0;
    if (n > 1) {
      var usable = Math.max(0, cardLength - 2 * edgePad);
      var fitStep = usable / (n - 1);
      step = Math.max(12, Math.min(maxSpacing, fitStep >= minSpacing ? fitStep : fitStep));
      if (step < 12) step = 12;
    }

    var totalSpan = step * (n - 1);
    var startOffset = (cardLength - totalSpan) / 2;

    for (var i = 0; i < n; i++) {
      var coord = startOffset + step * i;
      var item = sorted[i];
      var x = isVertical ? (side === 'left' ? cardRect.x : cardRect.x + cardRect.w) : (cardRect.x + coord);
      var y = isVertical ? (cardRect.y + coord) : (side === 'top' ? cardRect.y : cardRect.y + cardRect.h);
      result.set(item.id, { x: x, y: y, side: side, index: i, count: n, step: step });
    }
    return result;
  }

  function computeNonCrossingPortMap(edges, nodeRectsMap, opts) {
  if (!edges || !nodeRectsMap) return { portsByEdge: new Map(), getPort: () => null };
  edges = Array.isArray(edges) ? edges : [];
  opts = opts || {};
    edges = Array.isArray(edges) ? edges : [];
    opts = opts || {};
    var toMap = nodeRectsMap instanceof Map
      ? nodeRectsMap
      : new Map(Object.keys(nodeRectsMap || {}).map(function (k) { return [k, nodeRectsMap[k]]; }));

    var buckets = {};
    function push(nodeId, side, edgeId, end, sortCoord) {
      var key = nodeId + '::' + side;
      if (!buckets[key]) buckets[key] = { nodeId: nodeId, side: side, items: [] };
      buckets[key].items.push({ id: edgeId + '::' + end, edgeId: edgeId, end: end, sortCoord: sortCoord });
    }

    for (var i = 0; i < edges.length; i++) {
      var edge = edges[i];
      if (!edge) continue;
      var fromRect = toMap.get(edge.from);
      var toRect = toMap.get(edge.to);
      if (!fromRect || !toRect) continue;

      var isHubIngress = edge.to === 'hub-core' && INGRESS_ORDER[edge.from] !== undefined;
      var fromSide = isHubIngress ? 'right' : chooseNearestEdgeSide(toRect, fromRect);
      var toSide = isHubIngress ? 'left' : chooseNearestEdgeSide(fromRect, toRect);

      var fromSort = isHubIngress
        ? INGRESS_ORDER[edge.from]
        : ((fromSide === 'left' || fromSide === 'right') ? (toRect.y + toRect.h / 2) : (toRect.x + toRect.w / 2));
      var toSort = isHubIngress
        ? INGRESS_ORDER[edge.from]
        : ((toSide === 'left' || toSide === 'right') ? (fromRect.y + fromRect.h / 2) : (fromRect.x + fromRect.w / 2));

      push(edge.from, fromSide, edge.id, 'from', fromSort);
      push(edge.to, toSide, edge.id, 'to', toSort);
    }

    var portsByEdge = new Map();
    var keys = Object.keys(buckets);
    for (var k = 0; k < keys.length; k++) {
      var b = buckets[keys[k]];
      var rect = toMap.get(b.nodeId);
      if (!rect) continue;
      var dist = distributeSidePorts(rect, b.side, b.items, opts);
      b.items.forEach(function (it) {
        var port = dist.get(it.id);
        if (!port) return;
        if (!portsByEdge.has(it.edgeId)) portsByEdge.set(it.edgeId, {});
        portsByEdge.get(it.edgeId)[it.end] = port;
      });
    }

    return {
      portsByEdge: portsByEdge,
      getPort: function (edgeId, end) {
        var pair = portsByEdge.get(edgeId);
        return pair ? (pair[end] || null) : null;
      }
    };
  }

  function formatSafeNumber(val, decimals, fallback) {
    var n = Number(val);
    if (!Number.isFinite(n)) return fallback != null ? String(fallback) : '0';
    return n.toFixed(decimals != null ? decimals : 1);
  }

  function normalizeNodeState(state) {
    var s = String(state || '').toLowerCase().trim();
    if (s === 'ok' || s === 'healthy' || s === 'online') return 'ok';
    if (s === 'degraded' || s === 'warning' || s === 'slow') return 'degraded';
    if (s === 'blocked' || s === 'error' || s === 'offline' || s === 'down') return 'blocked';
    return 'unknown';
  }

  function buildNearestEdgeOrthogonalPath(fromPort, toPort, opts) {
  if (!fromPort || !toPort) return { d: '', segments: [], points: [], midX: 0, midY: 0 };
  opts = opts || {};
    opts = opts || {};
    var radius = opts.radius != null ? Number(opts.radius) : 8;
    var laneOffset = Number(opts.laneOffset) || 0;
    var fx = Number(fromPort && fromPort.x) || 0;
    var fy = Number(fromPort && fromPort.y) || 0;
    var tx = Number(toPort && toPort.x) || 0;
    var ty = Number(toPort && toPort.y) || 0;
    var fSide = fromPort && fromPort.side ? String(fromPort.side) : 'top';
    var tSide = toPort && toPort.side ? String(toPort.side) : 'bottom';
    var pts = [];

    if ((fSide === 'right' && tSide === 'left') || (fSide === 'left' && tSide === 'right')) {
      var midX = (fx + tx) / 2 + laneOffset;
      if (Math.abs(fy - ty) < 1) {
        pts.push({ x: fx, y: fy }, { x: tx, y: ty });
      } else {
        pts.push({ x: fx, y: fy }, { x: midX, y: fy }, { x: midX, y: ty }, { x: tx, y: ty });
      }
    } else if ((fSide === 'bottom' && tSide === 'top') || (fSide === 'top' && tSide === 'bottom')) {
      var midY = (fy + ty) / 2 + laneOffset;
      if (Math.abs(fx - tx) < 1) {
        pts.push({ x: fx, y: fy }, { x: tx, y: ty });
      } else {
        pts.push({ x: fx, y: fy }, { x: fx, y: midY }, { x: tx, y: midY }, { x: tx, y: ty });
      }
    } else if (fSide === 'left' || fSide === 'right') {
      var bendX = tx + (tSide === 'bottom' || tSide === 'top' ? 0 : laneOffset);
      pts.push({ x: fx, y: fy }, { x: bendX, y: fy }, { x: bendX, y: ty });
    } else {
      var bendY = ty + (tSide === 'left' || tSide === 'right' ? 0 : laneOffset);
      pts.push({ x: fx, y: fy }, { x: fx, y: bendY }, { x: tx, y: bendY });
    }

    var segments = [];
    for (var s = 1; s < pts.length; s++) {
      segments.push({ x1: pts[s - 1].x, y1: pts[s - 1].y, x2: pts[s].x, y2: pts[s].y });
    }

    var d = 'M ' + formatSafeNumber(pts[0].x, 1) + ' ' + formatSafeNumber(pts[0].y, 1);
    for (var i = 1; i < pts.length - 1; i++) {
      var prev = pts[i - 1], cur = pts[i], next = pts[i + 1];
      var dx1 = cur.x - prev.x, dy1 = cur.y - prev.y;
      var dx2 = next.x - cur.x, dy2 = next.y - cur.y;
      var l1 = Math.hypot(dx1, dy1), l2 = Math.hypot(dx2, dy2);
      var r = Math.min(radius, Number.isFinite(l1) ? l1 * 0.45 : 0, Number.isFinite(l2) ? l2 * 0.45 : 0);
      if (r < 1 || !Number.isFinite(l1) || l1 === 0 || !Number.isFinite(l2) || l2 === 0) {
        d += ' L ' + formatSafeNumber(cur.x, 1) + ' ' + formatSafeNumber(cur.y, 1);
      } else {
        d += ' L ' + formatSafeNumber(cur.x - (dx1 / l1) * r, 1) + ' ' + formatSafeNumber(cur.y - (dy1 / l1) * r, 1) +
          ' Q ' + formatSafeNumber(cur.x, 1) + ' ' + formatSafeNumber(cur.y, 1) + ' ' + formatSafeNumber(cur.x + (dx2 / l2) * r, 1) + ' ' + formatSafeNumber(cur.y + (dy2 / l2) * r, 1);
      }
    }
    var last = pts[pts.length - 1];
    d += ' L ' + formatSafeNumber(last.x, 1) + ' ' + formatSafeNumber(last.y, 1);

    return { d: d, segments: segments, points: pts, midX: (fx + tx) / 2, midY: (fy + ty) / 2 };
  }

  var api = {
    MIN_PORT_SPACING: MIN_PORT_SPACING,
    MAX_PORT_SPACING: MAX_PORT_SPACING,
    INGRESS_ORDER: INGRESS_ORDER,
    chooseNearestEdgeSide: chooseNearestEdgeSide,
    distributeSidePorts: distributeSidePorts,
    computeNonCrossingPortMap: computeNonCrossingPortMap,
    buildNearestEdgeOrthogonalPath: buildNearestEdgeOrthogonalPath,
    formatSafeNumber: formatSafeNumber,
    normalizeNodeState: normalizeNodeState
  };
  if (typeof window !== 'undefined') window.TunLinkTopoPorts = api;
  if (typeof globalThis !== 'undefined') globalThis.TunLinkTopoPorts = api;
})();
