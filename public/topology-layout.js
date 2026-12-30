/**
 * Collision-free Horizontal Tier + Child Grid auto-layout, center-spine comb
 * child routing, PCB trunk bundling, ingress bundling, and flat 16x16 SVG icons.
 * Zero dependencies, <= 340 LOC.
 */
(function () {
  'use strict';

  var ICON_PATHS = {
    hub: '<path d="M13 2 4 14h7l-1 8 10-12h-7l0-8Z"/>',
    mac: '<path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09ZM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25Z"/>',
    linux: '<path d="M12 2a4 4 0 0 0-4 4v2.6C6.2 10.1 5 12.6 5 15.4 5 17.5 6.4 19 8.2 19c1.1 0 1.8.8 3.8.8s2.7-.8 3.8-.8c1.8 0 3.2-1.5 3.2-3.6 0-2.8-1.2-5.3-3-6.8V6a4 4 0 0 0-4-4Zm-1.4 4.2a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6Zm2.8 0a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6Zm-1.4 2.6c1.2 0 2 .6 2 1.1s-.9 1.1-2 1.1-2-.6-2-1.1.8-1.1 2-1.1ZM7.5 20.5 10 19h4l2.5 1.5c.4.3.2 1-.3 1H7.8c-.5 0-.7-.7-.3-1Z"/>',
    windows: '<path d="M3 5.5 10.8 4.4v6.9H3V5.5Zm8.9-1.3L21 3v8.3h-9.1V4.2ZM3 12.6h7.8v6.9L3 18.4v-5.8Zm8.9 0H21V21l-9.1-1.3v-7.1Z"/>',
    android: '<path d="M6.5 9.5h11v7.5a1.5 1.5 0 0 1-1.5 1.5H15V21a1.25 1.25 0 0 1-2.5 0v-2.5h-1V21A1.25 1.25 0 0 1 9 21v-2.5H8a1.5 1.5 0 0 1-1.5-1.5V9.5Zm-3 1a1.25 1.25 0 0 1 2.5 0v4.5a1.25 1.25 0 0 1-2.5 0v-4.5Zm14.5 0a1.25 1.25 0 0 1 2.5 0v4.5a1.25 1.25 0 0 1-2.5 0v-4.5ZM15.8 4.2l1.2-1.9a.5.5 0 1 1 .85.53l-1.26 2A5.8 5.8 0 0 1 17.5 8.5h-11a5.8 5.8 0 0 1 .9-3.67l-1.25-2a.5.5 0 1 1 .85-.53l1.2 1.9A5.9 5.9 0 0 1 12 3.5c1.38 0 2.66.25 3.8.7Z"/>',
    llm: '<path d="M9 3v2H7a2 2 0 0 0-2 2v2H3v2h2v2H3v2h2v2a2 2 0 0 0 2 2h2v2h2v-2h2v2h2v-2h2a2 2 0 0 0 2-2v-2h2v-2h-2v-2h2V9h-2V7a2 2 0 0 0-2-2h-2V3h-2v2h-2V3H9Zm0 6h6v6H9V9Z"/>',
    cloud: '<path d="M18.5 19H7a5 5 0 0 1-.8-9.93A6.5 6.5 0 0 1 18.9 10.6 4.2 4.2 0 0 1 18.5 19Z"/>',
    github: '<path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.18-3.37-1.18-.45-1.16-1.11-1.47-1.11-1.47-.9-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.89 1.52 2.34 1.08 2.91.83.09-.65.35-1.08.63-1.33-2.22-.25-4.56-1.11-4.56-4.95 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02a9.5 9.5 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.85-2.34 4.7-4.57 4.95.36.31.68.92.68 1.85v2.75c0 .26.18.57.69.48A10 10 0 0 0 12 2Z"/>',
    cli: '<path d="M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5Zm3.8 4.2 3.3 2.8-3.3 2.8 1.3 1.5 5-4.3-5-4.3-1.3 1.5ZM12 16h5v-2h-5v2Z"/>',
    api: '<path d="M12 2 4 6.5v11L12 22l8-4.5v-11L12 2Zm0 2.3 5.7 3.2L12 10.7 6.3 7.5 12 4.3ZM6 9.6l5 2.8v6.3l-5-2.8V9.6Zm7 9.1v-6.3l5-2.8v6.3l-5 2.8Z"/>',
    web: '<path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm6.9 9h-3a15 15 0 0 0-1.2-5 8 8 0 0 1 4.2 5ZM12 4c.9 1.3 1.8 3.6 2 7h-4c.2-3.4 1.1-5.7 2-7ZM9.3 6a15 15 0 0 0-1.2 5h-3a8 8 0 0 1 4.2-5ZM5.1 13h3a15 15 0 0 0 1.2 5 8 8 0 0 1-4.2-5ZM12 20c-.9-1.3-1.8-3.6-2-7h4c-.2 3.4-1.1 5.7-2 7Zm2.7-2a15 15 0 0 0 1.2-5h3a8 8 0 0 1-4.2 5Z"/>',
    software: '<path d="m12 2 9 5-9 5-9-5 9-5Zm0 12.2 7.5-4.1L21 11l-9 5-9-5 1.5-.9L12 14.2Zm0 4 7.5-4.1L21 15l-9 5-9-5 1.5-.9L12 18.2Z"/>',
    world: '<path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm6.9 9h-3a15 15 0 0 0-1.2-5 8 8 0 0 1 4.2 5ZM12 4c.9 1.3 1.8 3.6 2 7h-4c.2-3.4 1.1-5.7 2-7ZM9.3 6a15 15 0 0 0-1.2 5h-3a8 8 0 0 1 4.2-5ZM5.1 13h3a15 15 0 0 0 1.2 5 8 8 0 0 1-4.2-5ZM12 20c-.9-1.3-1.8-3.6-2-7h4c-.2 3.4-1.1 5.7-2 7Zm2.7-2a15 15 0 0 0 1.2-5h3a8 8 0 0 1-4.2 5Z"/>',
    alliance: '<path d="M12 2 4 5.5v5.8c0 5.1 3.4 9.7 8 10.7 4.6-1 8-5.6 8-10.7V5.5L12 2Zm0 4.5 3.5 3.5-3.5 3.5L8.5 10 12 6.5Z"/>',
    group: '<path d="M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm7 1a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM2.5 19.5c0-3 2.9-5.5 6.5-5.5s6.5 2.5 6.5 5.5V21h-13v-1.5Zm13.8-4.2c2.8.3 5.2 2 5.2 4.2V21H17v-1.5c0-1.6-.3-3-.7-4.2Z"/>',
    swarm: '<path d="M12 3a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5ZM6 16a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Zm12 0a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Zm-7.3-8.6 1.7 1-3.8 6.8-1.7-1 3.8-6.8Zm2.6 0 3.8 6.8-1.7 1-3.8-6.8 1.7-1Z"/>'
  };

  function detectPlatformIconKind(platform, deviceType) {
    var p = String(platform || '').toLowerCase(), dt = String(deviceType || '').toLowerCase();
    if (p === 'android' || dt === 'mobile' || dt.indexOf('android') !== -1) return 'android';
    if (p === 'darwin' || p === 'mac' || p === 'macos' || dt.indexOf('mac') !== -1) return 'mac';
    if (p === 'win32' || p === 'windows' || dt.indexOf('win') !== -1) return 'windows';
    return 'linux';
  }

  function getFlatIconSvg(kind) {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">' + (ICON_PATHS[kind] || ICON_PATHS.hub) + '</svg>';
  }

  function getId(item) {
    return typeof item === 'string' ? item : String((item && (item.id || item.nodeId)) || '');
  }

  function segmentIntersectsRect(seg, rect) {
    var minX = Math.min(seg.x1, seg.x2), maxX = Math.max(seg.x1, seg.x2);
    var minY = Math.min(seg.y1, seg.y2), maxY = Math.max(seg.y1, seg.y2);
    if (Math.abs(seg.y1 - seg.y2) < 0.5) return seg.y1 > rect.y && seg.y1 < rect.y + rect.h && maxX > rect.x && minX < rect.x + rect.w;
    if (Math.abs(seg.x1 - seg.x2) < 0.5) return seg.x1 > rect.x && seg.x1 < rect.x + rect.w && maxY > rect.y && minY < rect.y + rect.h;
    return false;
  }

  function pathIntersectsRect(segments, rect) {
    for (var i = 0; i < (segments || []).length; i++) if (segmentIntersectsRect(segments[i], rect)) return true;
    return false;
  }

  function buildRoundedPolyPath(pts, radius) {
    if (!pts || pts.length < 2) return { d: '', segments: [] };
    var clean = [pts[0]];
    for (var k = 1; k < pts.length; k++) {
      var prevP = clean[clean.length - 1];
      if (Math.hypot(pts[k].x - prevP.x, pts[k].y - prevP.y) > 0.5) clean.push(pts[k]);
    }
    if (clean.length < 2) return { d: '', segments: [] };
    var segs = [];
    for (var s = 0; s < clean.length - 1; s++) segs.push({ x1: clean[s].x, y1: clean[s].y, x2: clean[s + 1].x, y2: clean[s + 1].y });
    var rMax = Math.max(0, Number(radius) || 8);
    var d = 'M ' + clean[0].x.toFixed(1) + ' ' + clean[0].y.toFixed(1);
    for (var i = 1; i < clean.length - 1; i++) {
      var prev = clean[i - 1], cur = clean[i], next = clean[i + 1];
      var dx1 = cur.x - prev.x, dy1 = cur.y - prev.y, dx2 = next.x - cur.x, dy2 = next.y - cur.y;
      var len1 = Math.hypot(dx1, dy1), len2 = Math.hypot(dx2, dy2);
      var r = Math.min(rMax, len1 * 0.45, len2 * 0.45);
      if (r < 1) d += ' L ' + cur.x.toFixed(1) + ' ' + cur.y.toFixed(1);
      else d += ' L ' + (cur.x - (dx1 / len1) * r).toFixed(1) + ' ' + (cur.y - (dy1 / len1) * r).toFixed(1) +
        ' Q ' + cur.x.toFixed(1) + ' ' + cur.y.toFixed(1) + ' ' + (cur.x + (dx2 / len2) * r).toFixed(1) + ' ' + (cur.y + (dy2 / len2) * r).toFixed(1);
    }
    var last = clean[clean.length - 1];
    return { d: d + ' L ' + last.x.toFixed(1) + ' ' + last.y.toFixed(1), segments: segs };
  }

  function makeWireEntry(pts, radius, meta) {
    var built = buildRoundedPolyPath(pts, radius);
    return Object.assign({ d: built.d, segments: built.segments, points: pts }, meta);
  }

  /**
   * Planar center-spine comb routing from a parent machine bottom edge into
   * left/right child service cards (zero crossings, zero card collisions).
   */
  function computeChildSpineBundle(opts) {
    var o = opts || {}, parentRect = o.parentRect;
    var children = Array.isArray(o.children) ? o.children : [];
    var spineStep = Math.max(2, Number(o.spineStep) || 6);
    var radius = o.radius != null ? Number(o.radius) : 8;
    var result = new Map();
    if (!parentRect || children.length === 0) return result;

    var parentCx = parentRect.x + parentRect.w / 2;
    var parentBot = parentRect.y + parentRect.h;
    var left = [], right = [], center = [];

    children.forEach(function (c) {
      if (!c || !c.rect) return;
      var item = { id: c.id, rect: c.rect, cx: c.rect.x + c.rect.w / 2, cy: c.rect.y + c.rect.h / 2 };
      if (c.rect.x + c.rect.w <= parentCx - 4) left.push(item);
      else if (c.rect.x >= parentCx + 4) right.push(item);
      else center.push(item);
    });
    left.sort(function (a, b) { return a.cy - b.cy; });
    right.sort(function (a, b) { return a.cy - b.cy; });

    if (left.length > 0) {
      var leftMaxRight = Math.max.apply(null, left.map(function (c) { return c.rect.x + c.rect.w; }));
      var minLX = leftMaxRight + 6, maxLX = parentCx - 2;
      var lStep = left.length > 1 ? Math.min(spineStep, Math.max(2, (maxLX - minLX) / (left.length - 1))) : 0;
      left.forEach(function (c, idx) {
        var rawX = parentCx - 3 - (left.length - 1 - idx) * lStep;
        var spineX = maxLX >= minLX ? Math.max(minLX, Math.min(maxLX, rawX)) : (leftMaxRight + parentCx) / 2;
        var endX = c.rect.x + c.rect.w, endY = c.cy;
        result.set(c.id, makeWireEntry(
          [{ x: spineX, y: parentBot }, { x: spineX, y: endY }, { x: endX, y: endY }],
          radius,
          { spineX: spineX, side: 'left', startX: spineX, startY: parentBot, endX: endX, endY: endY, midX: (spineX + endX) / 2, midY: endY }
        ));
      });
    }

    if (right.length > 0) {
      var rightMinLeft = Math.min.apply(null, right.map(function (c) { return c.rect.x; }));
      var minRX = parentCx + 2, maxRX = rightMinLeft - 6;
      var rStep = right.length > 1 ? Math.min(spineStep, Math.max(2, (maxRX - minRX) / (right.length - 1))) : 0;
      right.forEach(function (c, idx) {
        var rawX = parentCx + 3 + (right.length - 1 - idx) * rStep;
        var spineX = maxRX >= minRX ? Math.max(minRX, Math.min(maxRX, rawX)) : (rightMinLeft + parentCx) / 2;
        var endX = c.rect.x, endY = c.cy;
        result.set(c.id, makeWireEntry(
          [{ x: spineX, y: parentBot }, { x: spineX, y: endY }, { x: endX, y: endY }],
          radius,
          { spineX: spineX, side: 'right', startX: spineX, startY: parentBot, endX: endX, endY: endY, midX: (spineX + endX) / 2, midY: endY }
        ));
      });
    }

    center.forEach(function (c) {
      result.set(c.id, makeWireEntry(
        [{ x: c.cx, y: parentBot }, { x: c.cx, y: c.rect.y }],
        radius,
        { spineX: c.cx, side: 'center', startX: c.cx, startY: parentBot, endX: c.cx, endY: c.rect.y, midX: c.cx, midY: (parentBot + c.rect.y) / 2 }
      ));
    });
    return result;
  }

  /** Planar PCB trunk bundling (unique busY per wire, outerX clearance when childBounds expanded). */
  function computePcbTrunkBundle(opts) {
    var o = opts || {}, sourceRect = o.sourceRect, childBounds = o.sourceChildBounds || null;
    var targets = Array.isArray(o.targets) ? o.targets : [];
    var laneStep = Math.max(8, Number(o.laneStep) || 12), radius = o.radius != null ? Number(o.radius) : 8;
    var result = new Map();
    if (!sourceRect || targets.length === 0) return result;

    var sorted = targets.map(function (t) { return { id: t.id, rect: t.rect, cx: t.rect.x + t.rect.w / 2 }; })
      .sort(function (a, b) { return a.cx - b.cx; });
    var N = sorted.length;
    var busTopY = Number.isFinite(o.busTopY) ? o.busTopY : (sourceRect.y + sourceRect.h + 18);

    if (!childBounds) {
      var srcCx = sourceRect.x + sourceRect.w / 2, srcBotY = sourceRect.y + sourceRect.h;
      var leftGroup = sorted.filter(function (t) { return t.cx < srcCx; });
      var rightGroup = sorted.filter(function (t) { return t.cx >= srcCx; });
      var botSpan = Math.max(0, Math.min(sourceRect.w - 36, (N - 1) * laneStep));
      var botStartX = srcCx - botSpan / 2, laneCounter = 0;
      var emitBot = function (t, portPos) {
        var laneIndex = laneCounter++, busY = busTopY + laneIndex * laneStep;
        var sx = N > 1 ? botStartX + (portPos / (N - 1)) * botSpan : srcCx;
        result.set(t.id, makeWireEntry([{ x: sx, y: srcBotY }, { x: sx, y: busY }, { x: t.cx, y: busY }, { x: t.cx, y: t.rect.y }], radius,
          { busY: busY, outerX: sx, laneIndex: laneIndex, startX: sx, startY: srcBotY, endX: t.cx, endY: t.rect.y, midX: (sx + t.cx) / 2, midY: busY }));
      };
      leftGroup.forEach(function (t, i) { emitBot(t, i); });
      for (var ri = rightGroup.length - 1; ri >= 0; ri--) emitBot(rightGroup[ri], leftGroup.length + ri);
      return result;
    }

    var baseX = Math.max(sourceRect.x + sourceRect.w, childBounds.x + childBounds.w);
    // Keep right-edge trunk exit ports in the lower half so BRAIN -> Cloud stays strictly above
    var portTopY = sourceRect.y + Math.max(44, sourceRect.h * 0.50);
    var portBotY = sourceRect.y + sourceRect.h - 10;
    var portSpan = Math.max(0, portBotY - portTopY);
    sorted.forEach(function (t, laneIndex) {
      var busY = busTopY + laneIndex * laneStep;
      var outerX = baseX + 18 + (N - 1 - laneIndex) * laneStep;
      var sx = sourceRect.x + sourceRect.w;
      var sy = N > 1 ? portTopY + (laneIndex / (N - 1)) * portSpan : (portTopY + portBotY) / 2;
      result.set(t.id, makeWireEntry(
        [{ x: sx, y: sy }, { x: outerX, y: sy }, { x: outerX, y: busY }, { x: t.cx, y: busY }, { x: t.cx, y: t.rect.y }],
        radius,
        { busY: busY, outerX: outerX, laneIndex: laneIndex, startX: sx, startY: sy, endX: t.cx, endY: t.rect.y, midX: (outerX + t.cx) / 2, midY: busY }
      ));
    });
    return result;
  }

  /** Parallel vertical ingress bundle entering Hub's left edge (distinct laneX >= laneStep). */
  function computeIngressBundle(opts) {
    var o = opts || {}, sources = Array.isArray(o.sources) ? o.sources : [], hubRect = o.hubRect;
    var laneStep = Math.max(8, Number(o.laneStep) || 12), radius = o.radius != null ? Number(o.radius) : 8;
    var result = new Map();
    if (!hubRect || sources.length === 0) return result;
    var sorted = sources.map(function (s) { return { id: s.id, rect: s.rect, cy: s.rect.y + s.rect.h / 2 }; })
      .sort(function (a, b) { return a.cy - b.cy; });
    var N = sorted.length, portTop = hubRect.y + 14;
    var portStep = N > 1 ? Math.max(14, (hubRect.h - 28) / (N - 1)) : 0;
    var totalSpan = portStep * Math.max(0, N - 1);
    portTop = hubRect.y + (hubRect.h - totalSpan) / 2;
    sorted.forEach(function (s, laneIndex) {
      var laneX = hubRect.x - 24 - laneIndex * Math.max(8, laneStep);
      var sx = s.rect.x + s.rect.w, sy = s.cy, ex = hubRect.x;
      var ey = N > 1 ? portTop + laneIndex * portStep : hubRect.y + hubRect.h / 2;
      var pts = Math.abs(sy - ey) < 1.5 ? [{ x: sx, y: sy }, { x: ex, y: ey }] : [{ x: sx, y: sy }, { x: laneX, y: sy }, { x: laneX, y: ey }, { x: ex, y: ey }];
      result.set(s.id, makeWireEntry(pts, radius, { laneX: laneX, laneIndex: laneIndex, startX: sx, startY: sy, endX: ex, endY: ey, midX: laneX, midY: (sy + ey) / 2 }));
    });
    return result;
  }

  function computeOrthogonalBusPath(fromRect, toRect, opts) {
    var o = opts || {}, radius = o.radius != null ? o.radius : 8, offset = Number(o.laneOffset) || 0;
    var fCx = fromRect.x + fromRect.w / 2, fCy = fromRect.y + fromRect.h / 2;
    var tCx = toRect.x + toRect.w / 2, tCy = toRect.y + toRect.h / 2;
    if (Math.abs(fCy - tCy) < 42) {
      if (!Number.isFinite(o.portY)) {
        var leftRight = Math.min(fromRect.x + fromRect.w, toRect.x + toRect.w);
        var rightLeft = Math.max(fromRect.x, toRect.x);
        var gapX = rightLeft - leftRight;
        var rowTop = Math.min(fromRect.y, toRect.y) - 8;
        var rowBot = Math.max(fromRect.y + fromRect.h, toRect.y + toRect.h) + 8;
        var obs = Array.isArray(o.obstacles) ? o.obstacles : [];
        var hasBetweenObstacle = obs.some(function (ob) {
          return ob && ob.x + ob.w > leftRight - 4 && ob.x < rightLeft + 4 && ob.y + ob.h > rowTop && ob.y < rowBot;
        });
        if (o.forceOverhead === true || hasBetweenObstacle || gapX >= 260) {
          var topEdge = Math.min(fromRect.y, toRect.y);
          var absOff = Math.abs(offset);
          var overheadY = topEdge - 22 - absOff;
          if (Number.isFinite(o.trunkTopY) && Number.isFinite(o.trunkBottomY)) {
            if (overheadY >= o.trunkTopY - 6 && overheadY <= o.trunkBottomY + 6) {
              if (absOff === 0 && o.trunkBottomY + 10 <= topEdge - 10) {
                overheadY = Math.min(topEdge - 12, o.trunkBottomY + 10);
              } else {
                overheadY = o.trunkTopY - 12 - absOff;
              }
            }
          }
          var ptsO = [{ x: fCx, y: fromRect.y }, { x: fCx, y: overheadY }, { x: tCx, y: overheadY }, { x: tCx, y: toRect.y }];
          return makeWireEntry(ptsO, radius, {
            busY: overheadY, overhead: true,
            startX: fCx, startY: fromRect.y, endX: tCx, endY: toRect.y,
            midX: (fCx + tCx) / 2, midY: overheadY
          });
        }
      }
      var r2l = tCx < fCx, sx = r2l ? fromRect.x : fromRect.x + fromRect.w, ex = r2l ? toRect.x + toRect.w : toRect.x, mx = (sx + ex) / 2;
      var sy = Number.isFinite(o.portY) ? o.portY : fCy;
      var ey = Number.isFinite(o.portY) ? o.portY : tCy;
      var ptsH = Math.abs(sy - ey) < 2 ? [{ x: sx, y: sy }, { x: ex, y: ey }] : [{ x: sx, y: sy }, { x: mx, y: sy }, { x: mx, y: ey }, { x: ex, y: ey }];
      return makeWireEntry(ptsH, radius, { midX: mx, midY: (sy + ey) / 2 });
    }
    var down = tCy >= fCy, y1 = down ? fromRect.y + fromRect.h : fromRect.y, y2 = down ? toRect.y : toRect.y + toRect.h;
    var rawBusY = Number.isFinite(o.busY) ? o.busY : (y1 + y2) / 2;
    var minG = Math.min(y1, y2) + 12, maxG = Math.max(y1, y2) - 12;
    var busY = maxG > minG ? Math.max(minG, Math.min(maxG, rawBusY + offset)) : (y1 + y2) / 2;
    var ptsV = Math.abs(fCx - tCx) < 2 ? [{ x: fCx, y: y1 }, { x: tCx, y: y2 }] : [{ x: fCx, y: y1 }, { x: fCx, y: busY }, { x: tCx, y: busY }, { x: tCx, y: y2 }];
    return makeWireEntry(ptsV, radius, { midX: (fCx + tCx) / 2, midY: busY });
  }

  function buildCenteredChildGrid(parentPos, count, nodeW, satW, satH, gapX, gapY, offsetY) {
    var parentCx = parentPos.x + nodeW / 2, grid = [];
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (var i = 0; i < count; i++) {
      var x = count === 1
        ? Math.round(parentCx - satW / 2)
        : Math.round(i % 2 === 0 ? parentCx - gapX / 2 - satW : parentCx + gapX / 2);
      var y = parentPos.y + offsetY + Math.floor(i / 2) * (satH + gapY);
      grid.push({ x: x, y: y });
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + satW); maxY = Math.max(maxY, y + satH);
    }
    return { grid: grid, bounds: count > 0 ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY } : null };
  }

  function computeTieredLayout(opts) {
    var o = opts || {}, hubId = o.hubId || 'hub-router', brainNodeId = o.brainNodeId || '';
    var onlineMachines = Array.isArray(o.onlineMachines) ? o.onlineMachines : [];
    var offlineMachines = Array.isArray(o.offlineMachines) ? o.offlineMachines : [];
    var childCounts = o.childCountsByNode || {};
    var NODE_W = 216, NODE_H = 96, SAT_W = 138, SAT_H = 56, SAT_GAP_X = 56, SAT_GAP_Y = 20, CHILD_OFFSET_Y = 128, TOP_Y = 48, LANE_STEP = 11;
    var positions = {}, childGrid = {}, rowCorridors = [], rowLanes = [];
    var brainId = onlineMachines.map(getId).indexOf(brainNodeId) >= 0 ? brainNodeId : '';
    var hasDistinctBrain = Boolean(brainId && brainId !== hubId);
    var workerIds = onlineMachines.map(getId).filter(function (id) { return Boolean(id && id !== brainId); });
    var wireCount = Math.max(1, workerIds.length);

    var ingressY = TOP_Y, ingressBottomY = TOP_Y + NODE_H;
    [['world-api', o.hasWorld !== false], ['alliance-api', Boolean(o.hasAlliance)], ['group-api', Boolean(o.hasGroup)]].forEach(function (pair) {
      if (!pair[1]) return;
      positions[pair[0]] = { x: 40, y: ingressY };
      ingressBottomY = ingressY + NODE_H;
      ingressY += 116;
    });

    positions[hubId] = { x: 380, y: TOP_Y };
    var row0BottomY = Math.max(ingressBottomY, TOP_Y + NODE_H), brainChildBounds = null;
    if (hasDistinctBrain) {
      positions[brainId] = { x: 760, y: TOP_Y };
      var bCount = Math.max(0, Number(childCounts[brainId]) || 0);
      if (bCount > 0) {
        var bBuilt = buildCenteredChildGrid(positions[brainId], bCount, NODE_W, SAT_W, SAT_H, SAT_GAP_X, SAT_GAP_Y, CHILD_OFFSET_Y);
        childGrid[brainId] = bBuilt.grid;
        brainChildBounds = bBuilt.bounds;
        row0BottomY = Math.max(row0BottomY, bBuilt.bounds.y + bBuilt.bounds.h);
      }
      if (o.hasCloud !== false) {
        var rightEdge = Math.max(positions[brainId].x + NODE_W, brainChildBounds ? brainChildBounds.x + brainChildBounds.w : 0);
        positions['cloud-pool'] = { x: Math.round(rightEdge + 24 + wireCount * LANE_STEP + 72), y: TOP_Y };
      }
    } else if (o.hasCloud !== false) {
      positions['cloud-pool'] = { x: 760, y: TOP_Y };
    }

    var busH = Math.max(72, wireCount * 12 + 44), busTopY = row0BottomY + 22, middleY = row0BottomY + busH;
    var maxCols = Math.min(6, Math.max(1, workerIds.length)), colWidths = [], COL_GAP = 56;
    for (var ci = 0; ci < maxCols; ci++) {
      var expandedInCol = false;
      for (var ri = ci; ri < workerIds.length; ri += maxCols) if ((Number(childCounts[workerIds[ri]]) || 0) > 0) { expandedInCol = true; break; }
      colWidths.push(expandedInCol ? 352 : 252);
    }
    var totalRowW = colWidths.reduce(function (a, b) { return a + b; }, 0) + Math.max(0, maxCols - 1) * COL_GAP;
    var maxRight = Math.max(40 + totalRowW, o.hasCloud !== false ? positions['cloud-pool'].x + NODE_W : 0);
    var curY = middleY, onlineBottomY = middleY;
    for (var start = 0; start < workerIds.length; start += maxCols) {
      var rowIds = workerIds.slice(start, start + maxCols), rowMaxBottom = curY + NODE_H, cursorX = 40;
      for (var r = 0; r < rowIds.length; r++) {
        var wid = rowIds[r], cw = colWidths[r], cnt = Math.max(0, Number(childCounts[wid]) || 0);
        positions[wid] = { x: Math.round(cursorX + (cw - NODE_W) / 2), y: curY };
        if (cnt > 0) {
          var wBuilt = buildCenteredChildGrid(positions[wid], cnt, NODE_W, SAT_W, SAT_H, SAT_GAP_X, SAT_GAP_Y, CHILD_OFFSET_Y);
          childGrid[wid] = wBuilt.grid;
          rowMaxBottom = Math.max(rowMaxBottom, wBuilt.bounds.y + wBuilt.bounds.h);
        }
        cursorX += cw + COL_GAP;
      }
      onlineBottomY = rowMaxBottom;
      var nextCount = Math.min(maxCols, Math.max(0, workerIds.length - (start + maxCols)));
      if (nextCount > 0) {
        var nextBusH = Math.max(72, nextCount * 12 + 44);
        rowCorridors.push({ topY: onlineBottomY + 22, height: nextBusH, wireCount: nextCount });
        rowLanes.push(onlineBottomY + Math.round(nextBusH / 2));
        curY = onlineBottomY + nextBusH;
      } else curY = onlineBottomY;
    }

    var offlineIds = offlineMachines.map(getId).filter(Boolean), offlineY = onlineBottomY + 96, offlineTotalW = offlineIds.length * 256;
    offlineIds.forEach(function (oid, j) { positions[oid] = { x: 40 + j * 256, y: offlineY }; });
    return {
      positions: positions, childGrid: childGrid, brainChildBounds: brainChildBounds,
      tiers: { topY: TOP_Y, row0BottomY: row0BottomY, middleY: middleY, offlineY: offlineY },
      busLanes: { topToMidY: busTopY, busTopY: busTopY, busH: busH, rowLanes: rowLanes },
      busCorridors: { topToMid: { topY: busTopY, height: busH, wireCount: wireCount }, rowCorridors: rowCorridors },
      offlineDivider: { x: 40, y: offlineY - 30, width: Math.max(220, offlineTotalW - 14), count: offlineIds.length },
      bounds: { width: Math.max(1280, Math.max(maxRight, 40 + offlineTotalW) + 60), height: offlineIds.length > 0 ? offlineY + NODE_H + 40 : onlineBottomY + 48 }
    };
  }

  var api = {
    getFlatIconSvg: getFlatIconSvg, detectPlatformIconKind: detectPlatformIconKind,
    computeTieredLayout: computeTieredLayout, computeChildSpineBundle: computeChildSpineBundle,
    computePcbTrunkBundle: computePcbTrunkBundle, computeIngressBundle: computeIngressBundle,
    computeOrthogonalBusPath: computeOrthogonalBusPath,
    segmentIntersectsRect: segmentIntersectsRect, pathIntersectsRect: pathIntersectsRect
  };
  if (typeof window !== 'undefined') window.TunLinkTopoLayout = api;
  if (typeof globalThis !== 'undefined') globalThis.TunLinkTopoLayout = api;
})();
