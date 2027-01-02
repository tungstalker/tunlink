/**
 * Real-time obstacle-avoiding orthogonal wire routing (for initial layout and
 * live node dragging) and non-overlapping top-layer edge label placement.
 * Zero dependencies, <= 290 LOC.
 */
(function () {
  'use strict';

  function inflateRect(r, pad) {
    var p = Number(pad) || 0;
    return { x: r.x - p, y: r.y - p, w: r.w + p * 2, h: r.h + p * 2 };
  }

  function insetRect(r, inset) {
    var raw = Number(inset);
    var d = Math.min(Number.isFinite(raw) ? raw : 0, Math.max(0, r.w / 2 - 1), Math.max(0, r.h / 2 - 1));
    return { x: r.x + d, y: r.y + d, w: Math.max(1, r.w - d * 2), h: Math.max(1, r.h - d * 2) };
  }

  function rectIntersectsRect(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  function segmentIntersectsRect(seg, rect) {
    var minX = Math.min(seg.x1, seg.x2), maxX = Math.max(seg.x1, seg.x2);
    var minY = Math.min(seg.y1, seg.y2), maxY = Math.max(seg.y1, seg.y2);
    if (Math.abs(seg.y1 - seg.y2) < 0.5) {
      return seg.y1 > rect.y && seg.y1 < rect.y + rect.h && maxX > rect.x && minX < rect.x + rect.w;
    }
    if (Math.abs(seg.x1 - seg.x2) < 0.5) {
      return seg.x1 > rect.x && seg.x1 < rect.x + rect.w && maxY > rect.y && minY < rect.y + rect.h;
    }
    var dx = seg.x2 - seg.x1, dy = seg.y2 - seg.y1;
    var p = [-dx, dx, -dy, dy];
    var q = [seg.x1 - rect.x, rect.x + rect.w - seg.x1, seg.y1 - rect.y, rect.y + rect.h - seg.y1];
    var t0 = 0, t1 = 1;
    for (var i = 0; i < 4; i++) {
      if (p[i] === 0) { if (q[i] <= 0) return false; }
      else {
        var t = q[i] / p[i];
        if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
        else { if (t < t0) return false; if (t < t1) t1 = t; }
      }
    }
    return t0 < t1;
  }

  function pathIntersectsAnyRect(segments, rects) {
    if (!segments || !rects || rects.length === 0) return false;
    for (var i = 0; i < segments.length; i++) {
      for (var j = 0; j < rects.length; j++) {
        if (segmentIntersectsRect(segments[i], rects[j])) return true;
      }
    }
    return false;
  }

  function pathCutsEndpointInteriors(segments, fromRect, toRect, inset) {
    var d = inset != null ? inset : 2;
    var inners = [];
    if (fromRect) inners.push(insetRect(fromRect, d));
    if (toRect) inners.push(insetRect(toRect, d));
    return pathIntersectsAnyRect(segments, inners);
  }

  function simplifyPoints(pts) {
    if (!pts || pts.length < 2) return pts || [];
    var dedup = [pts[0]];
    for (var i = 1; i < pts.length; i++) {
      var prev = dedup[dedup.length - 1];
      if (Math.hypot(pts[i].x - prev.x, pts[i].y - prev.y) > 0.5) dedup.push(pts[i]);
    }
    if (dedup.length < 3) return dedup;
    var out = [dedup[0]];
    for (var j = 1; j < dedup.length - 1; j++) {
      var a = out[out.length - 1], b = dedup[j], c = dedup[j + 1];
      var colH = Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5;
      var colV = Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5;
      if (!colH && !colV) out.push(b);
    }
    out.push(dedup[dedup.length - 1]);
    return out;
  }

  function buildRoundedPolyPath(pts, radius) {
    var clean = simplifyPoints(pts);
    if (clean.length < 2) return { d: '', segments: [], points: clean };
    var segs = [];
    for (var s = 0; s < clean.length - 1; s++) {
      segs.push({ x1: clean[s].x, y1: clean[s].y, x2: clean[s + 1].x, y2: clean[s + 1].y });
    }
    var rMax = Math.max(0, Number(radius) || 8);
    var d = 'M ' + clean[0].x.toFixed(1) + ' ' + clean[0].y.toFixed(1);
    for (var i = 1; i < clean.length - 1; i++) {
      var prev = clean[i - 1], cur = clean[i], next = clean[i + 1];
      var dx1 = cur.x - prev.x, dy1 = cur.y - prev.y, dx2 = next.x - cur.x, dy2 = next.y - cur.y;
      var len1 = Math.hypot(dx1, dy1), len2 = Math.hypot(dx2, dy2);
      var r = Math.min(rMax, len1 * 0.45, len2 * 0.45);
      if (r < 1) {
        d += ' L ' + cur.x.toFixed(1) + ' ' + cur.y.toFixed(1);
      } else {
        d += ' L ' + (cur.x - (dx1 / len1) * r).toFixed(1) + ' ' + (cur.y - (dy1 / len1) * r).toFixed(1) +
             ' Q ' + cur.x.toFixed(1) + ' ' + cur.y.toFixed(1) + ' ' +
             (cur.x + (dx2 / len2) * r).toFixed(1) + ' ' + (cur.y + (dy2 / len2) * r).toFixed(1);
      }
    }
    var last = clean[clean.length - 1];
    d += ' L ' + last.x.toFixed(1) + ' ' + last.y.toFixed(1);
    return { d: d, segments: segs, points: clean };
  }

  function scoreSegments(segs, padded) {
    var len = 0;
    for (var i = 0; i < segs.length; i++) {
      len += Math.abs(segs[i].x2 - segs[i].x1) + Math.abs(segs[i].y2 - segs[i].y1);
    }
    var bends = Math.max(0, segs.length - 1);
    var hitsPadded = pathIntersectsAnyRect(segs, padded) ? 350 : 0;
    return len + bends * 28 + hitsPadded;
  }

  function pickMidpoint(segs) {
    var best = segs[0] || { x1: 0, y1: 0, x2: 0, y2: 0 }, bestLen = -1;
    for (var i = 0; i < segs.length; i++) {
      var l = Math.hypot(segs[i].x2 - segs[i].x1, segs[i].y2 - segs[i].y1);
      if (Math.abs(segs[i].y1 - segs[i].y2) < 0.5) l *= 1.2;
      if (l > bestLen) { bestLen = l; best = segs[i]; }
    }
    return { midX: (best.x1 + best.x2) / 2, midY: (best.y1 + best.y2) / 2 };
  }

  function uniqSorted(arr) {
    var sorted = arr.slice().sort(function (a, b) { return a - b; });
    var out = [];
    for (var i = 0; i < sorted.length; i++) {
      if (out.length === 0 || Math.abs(sorted[i] - out[out.length - 1]) > 1) out.push(sorted[i]);
    }
    return out;
  }

  function uniqDesc(arr) {
    var out = [];
    arr.forEach(function (v) {
      var n = Math.max(2, Number(v) || 0);
      if (out.indexOf(n) === -1) out.push(n);
    });
    return out.sort(function (a, b) { return b - a; });
  }

  function runHananAStar(fromRect, toRect, obstacles, pad, blockedRects) {
    var fCx = fromRect.x + fromRect.w / 2, fCy = fromRect.y + fromRect.h / 2;
    var tCx = toRect.x + toRect.w / 2, tCy = toRect.y + toRect.h / 2;
    var gPad = Math.max(2, Number(pad) || 10);
    var portPads = uniqDesc([gPad, 4, 2]);
    var fromInner = insetRect(fromRect, 2), toInner = insetRect(toRect, 2);
    var fullBlocked = (Array.isArray(blockedRects) ? blockedRects : obstacles).concat([fromInner, toInner]);
    var allRects = obstacles.concat([fromRect, toRect]);
    var gMinX = Infinity, gMinY = Infinity, gMaxX = -Infinity, gMaxY = -Infinity;
    var xs = [fCx, tCx];
    var ys = [fCy, tCy];
    portPads.forEach(function (pp) {
      xs.push(fromRect.x - pp, fromRect.x + fromRect.w + pp, toRect.x - pp, toRect.x + toRect.w + pp);
      ys.push(fromRect.y - pp, fromRect.y + fromRect.h + pp, toRect.y - pp, toRect.y + toRect.h + pp);
    });
    for (var i = 0; i < allRects.length; i++) {
      var r = allRects[i];
      gMinX = Math.min(gMinX, r.x); gMinY = Math.min(gMinY, r.y);
      gMaxX = Math.max(gMaxX, r.x + r.w); gMaxY = Math.max(gMaxY, r.y + r.h);
    }
    xs.push(gMinX - gPad - 24, gMaxX + gPad + 24);
    ys.push(gMinY - gPad - 24, gMaxY + gPad + 24);
    for (var j = 0; j < obstacles.length; j++) {
      var o = obstacles[j];
      xs.push(o.x - gPad - 1, o.x + o.w + gPad + 1);
      ys.push(o.y - gPad - 1, o.y + o.h + gPad + 1);
    }
    xs = uniqSorted(xs); ys = uniqSorted(ys);
    var nx = xs.length, ny = ys.length;
    var xIdx = function (val) {
      for (var k = 0; k < nx; k++) if (Math.abs(xs[k] - val) < 1.5) return k;
      return -1;
    };
    var yIdx = function (val) {
      for (var k = 0; k < ny; k++) if (Math.abs(ys[k] - val) < 1.5) return k;
      return -1;
    };

    var makePort = function (rect, side, pp) {
      var cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
      if (side === 'top') return { exact: { x: cx, y: rect.y }, gx: xIdx(cx), gy: yIdx(rect.y - pp) };
      if (side === 'bot') return { exact: { x: cx, y: rect.y + rect.h }, gx: xIdx(cx), gy: yIdx(rect.y + rect.h + pp) };
      if (side === 'left') return { exact: { x: rect.x, y: cy }, gx: xIdx(rect.x - pp), gy: yIdx(cy) };
      return { exact: { x: rect.x + rect.w, y: cy }, gx: xIdx(rect.x + rect.w + pp), gy: yIdx(cy) };
    };
    var collectPorts = function (rect, otherRect) {
      for (var pi = 0; pi < portPads.length; pi++) {
        var pp = portPads[pi];
        var list = ['top', 'bot', 'left', 'right'].map(function (s) { return makePort(rect, s, pp); }).filter(function (p) {
          if (p.gx < 0 || p.gy < 0) return false;
          var stub = { x1: p.exact.x, y1: p.exact.y, x2: xs[p.gx], y2: ys[p.gy] };
          return !segmentIntersectsRect(stub, otherRect) && !pathIntersectsAnyRect([stub], fullBlocked);
        });
        if (list.length > 0) return list;
      }
      return [];
    };
    var starts = collectPorts(fromRect, toRect);
    var goals = collectPorts(toRect, fromRect);
    var goalMap = {};
    goals.forEach(function (g) { goalMap[g.gx + ',' + g.gy] = g; });
    if (starts.length === 0 || goals.length === 0) return null;

    var dist = {}, prev = {}, open = [], closed = {};
    var hFn = function (gx, gy) {
      var best = Infinity;
      for (var k = 0; k < goals.length; k++) {
        var d = Math.abs(xs[gx] - xs[goals[k].gx]) + Math.abs(ys[gy] - ys[goals[k].gy]);
        if (d < best) best = d;
      }
      return best;
    };
    starts.forEach(function (st, idx) {
      var key = st.gx + ',' + st.gy + ',0';
      dist[key] = 0; prev[key] = { startIdx: idx };
      open.push({ gx: st.gx, gy: st.gy, dir: 0, g: 0, f: hFn(st.gx, st.gy), key: key });
    });

    var dirs = [[1, 0, 1], [-1, 0, 1], [0, 1, 2], [0, -1, 2]];
    var guard = 0;
    while (open.length > 0 && guard++ < 6000) {
      var bIdx = 0;
      for (var oi = 1; oi < open.length; oi++) if (open[oi].f < open[bIdx].f) bIdx = oi;
      var cur = open.splice(bIdx, 1)[0];
      if (closed[cur.key]) continue;
      closed[cur.key] = true;
      var hitGoal = goalMap[cur.gx + ',' + cur.gy];
      if (hitGoal) {
        var chain = [], nodeKey = cur.key, stRef = null;
        while (nodeKey) {
          var pInfo = prev[nodeKey];
          var parts = nodeKey.split(',');
          chain.push({ x: xs[Number(parts[0])], y: ys[Number(parts[1])] });
          if (pInfo && pInfo.startIdx != null) { stRef = starts[pInfo.startIdx]; break; }
          nodeKey = pInfo ? pInfo.fromKey : null;
        }
        chain.reverse();
        var fullPts = [stRef.exact].concat(chain).concat([hitGoal.exact]);
        var fullSegs = [];
        for (var fi = 0; fi < fullPts.length - 1; fi++) {
          fullSegs.push({ x1: fullPts[fi].x, y1: fullPts[fi].y, x2: fullPts[fi + 1].x, y2: fullPts[fi + 1].y });
        }
        if (pathIntersectsAnyRect(fullSegs, fullBlocked)) return null;
        return fullPts;
      }
      for (var di = 0; di < 4; di++) {
        var ngx = cur.gx + dirs[di][0], ngy = cur.gy + dirs[di][1], ndir = dirs[di][2];
        if (ngx < 0 || ngx >= nx || ngy < 0 || ngy >= ny) continue;
        var nkey = ngx + ',' + ngy + ',' + ndir;
        if (closed[nkey]) continue;
        var seg = { x1: xs[cur.gx], y1: ys[cur.gy], x2: xs[ngx], y2: ys[ngy] };
        if (pathIntersectsAnyRect([seg], fullBlocked)) continue;
        var stepCost = Math.abs(seg.x2 - seg.x1) + Math.abs(seg.y2 - seg.y1) + (cur.dir !== 0 && cur.dir !== ndir ? 32 : 0);
        var ng = cur.g + stepCost;
        if (dist[nkey] === undefined || ng < dist[nkey]) {
          dist[nkey] = ng; prev[nkey] = { fromKey: cur.key };
          open.push({ gx: ngx, gy: ngy, dir: ndir, g: ng, f: ng + hFn(ngx, ngy), key: nkey });
        }
      }
    }
    return null;
  }

  function countHits(segs, rects) {
    var c = 0;
    for (var i = 0; i < segs.length; i++) {
      for (var j = 0; j < rects.length; j++) if (segmentIntersectsRect(segs[i], rects[j])) c++;
    }
    return c;
  }

  function buildOuterPerimeterFallback(fromRect, toRect, obstacles, padded, pad, laneOff, radius) {
    var allRects = obstacles.concat([fromRect, toRect]);
    var gMinX = Infinity, gMinY = Infinity, gMaxX = -Infinity, gMaxY = -Infinity;
    allRects.forEach(function (r) {
      gMinX = Math.min(gMinX, r.x); gMinY = Math.min(gMinY, r.y);
      gMaxX = Math.max(gMaxX, r.x + r.w); gMaxY = Math.max(gMaxY, r.y + r.h);
    });
    var margin = pad + 14 + laneOff;
    var topY = gMinY - margin, botY = gMaxY + margin, leftX = gMinX - margin, rightX = gMaxX + margin;
    var fCx = fromRect.x + fromRect.w / 2, fCy = fromRect.y + fromRect.h / 2;
    var tCx = toRect.x + toRect.w / 2, tCy = toRect.y + toRect.h / 2;
    var fTop = { x: fCx, y: fromRect.y }, fBot = { x: fCx, y: fromRect.y + fromRect.h };
    var fLeft = { x: fromRect.x, y: fCy }, fRight = { x: fromRect.x + fromRect.w, y: fCy };
    var tTop = { x: tCx, y: toRect.y }, tBot = { x: tCx, y: toRect.y + toRect.h };
    var tLeft = { x: toRect.x, y: tCy }, tRight = { x: toRect.x + toRect.w, y: tCy };
    var candidates = [
      [fTop, { x: fCx, y: topY }, { x: tCx, y: topY }, tTop],
      [fBot, { x: fCx, y: botY }, { x: tCx, y: botY }, tBot],
      [fLeft, { x: leftX, y: fCy }, { x: leftX, y: topY }, { x: tCx, y: topY }, tTop],
      [fRight, { x: rightX, y: fCy }, { x: rightX, y: topY }, { x: tCx, y: topY }, tTop],
      [fTop, { x: fCx, y: topY }, { x: rightX, y: topY }, { x: rightX, y: tCy }, tRight],
      [fTop, { x: fCx, y: topY }, { x: leftX, y: topY }, { x: leftX, y: tCy }, tLeft],
      [fLeft, { x: leftX, y: fCy }, { x: leftX, y: botY }, { x: tCx, y: botY }, tBot],
      [fRight, { x: rightX, y: fCy }, { x: rightX, y: botY }, { x: tCx, y: botY }, tBot],
      [fLeft, { x: leftX, y: fCy }, { x: leftX, y: tCy }, tLeft],
      [fRight, { x: rightX, y: fCy }, { x: rightX, y: tCy }, tRight]
    ];
    var best = null, bestRank = Infinity, bestLen = Infinity;
    candidates.forEach(function (pts) {
      if (!Array.isArray(pts) || pts.length < 2) return;
      var built = buildRoundedPolyPath(pts, radius);
      if (!built || !Array.isArray(built.segments)) return;
      var selfHits = pathCutsEndpointInteriors(built.segments, fromRect, toRect, 2) ? 1 : 0;
      var padHits = countHits(built.segments, padded);
      var rawHits = countHits(built.segments, obstacles);
      var rank = selfHits * 10000 + rawHits * 1000 + padHits * 10;
      var len = scoreSegments(built.segments, []);
      if (rank < bestRank || (rank === bestRank && len < bestLen)) {
        bestRank = rank; bestLen = len; best = built;
      }
    });
    return best;
  }

  function routeOrthogonalAvoidingObstacles(opts) {
    var o = opts || {}, fromRect = o.fromRect, toRect = o.toRect;
    if (!fromRect || !toRect || typeof fromRect.x !== 'number' || typeof toRect.x !== 'number') {
      return {
        d: '',
        segments: [],
        points: [],
        midX: 0,
        midY: 0,
        rerouted: false,
        error: 'No routes available'
      };
    }
    var obstacles = Array.isArray(o.obstacles) ? o.obstacles : [];
    var pad = o.pad != null ? Math.max(8, Number(o.pad)) : 10;
    var laneIndex = Number(o.laneIndex) || 0, laneStep = Math.max(8, Number(o.laneStep) || 9);
    var radius = o.radius != null ? Number(o.radius) : 8;
    var pref = o.preferredPath || null;
    var padded = obstacles.map(function (r) { return inflateRect(r, pad); });

    if (
      pref && Array.isArray(pref.segments) && pref.segments.length > 0 &&
      !pathIntersectsAnyRect(pref.segments, padded) &&
      !pathCutsEndpointInteriors(pref.segments, fromRect, toRect, 2)
    ) {
      return pref;
    }

    var laneOff = laneIndex * laneStep;
    var fCx = fromRect.x + fromRect.w / 2, fCy = fromRect.y + fromRect.h / 2;
    var tCx = toRect.x + toRect.w / 2, tCy = toRect.y + toRect.h / 2;
    var spanBox = {
      x: Math.min(fromRect.x, toRect.x) - 24, y: Math.min(fromRect.y, toRect.y) - 24,
      w: Math.max(fromRect.x + fromRect.w, toRect.x + toRect.w) - Math.min(fromRect.x, toRect.x) + 48,
      h: Math.max(fromRect.y + fromRect.h, toRect.y + toRect.h) - Math.min(fromRect.y, toRect.y) + 48
    };
    var blocking = obstacles.filter(function (r) { return rectIntersectsRect(r, spanBox); });
    var gMinX = Math.min(fromRect.x, toRect.x), gMinY = Math.min(fromRect.y, toRect.y);
    var gMaxX = Math.max(fromRect.x + fromRect.w, toRect.x + toRect.w), gMaxY = Math.max(fromRect.y + fromRect.h, toRect.y + toRect.h);
    var bMinX = gMinX, bMinY = gMinY, bMaxX = gMaxX, bMaxY = gMaxY;
    blocking.forEach(function (r) { bMinX = Math.min(bMinX, r.x); bMinY = Math.min(bMinY, r.y); bMaxX = Math.max(bMaxX, r.x + r.w); bMaxY = Math.max(bMaxY, r.y + r.h); });
    obstacles.forEach(function (r) { gMinX = Math.min(gMinX, r.x); gMinY = Math.min(gMinY, r.y); gMaxX = Math.max(gMaxX, r.x + r.w); gMaxY = Math.max(gMaxY, r.y + r.h); });

    var candYs = [
      Math.min(fromRect.y, toRect.y) - pad - 10 - laneOff,
      bMinY - pad - 8 - laneOff, gMinY - pad - 12 - laneOff,
      Math.max(fromRect.y + fromRect.h, toRect.y + toRect.h) + pad + 10 + laneOff,
      bMaxY + pad + 8 + laneOff, gMaxY + pad + 12 + laneOff
    ];
    var candXs = [
      Math.min(fromRect.x, toRect.x) - pad - 10 - laneOff,
      bMinX - pad - 8 - laneOff, gMinX - pad - 12 - laneOff,
      Math.max(fromRect.x + fromRect.w, toRect.x + toRect.w) + pad + 10 + laneOff,
      bMaxX + pad + 8 + laneOff, gMaxX + pad + 12 + laneOff
    ];
    var byY = obstacles.slice().sort(function (a, b) { return a.y - b.y; });
    for (var yi = 0; yi < byY.length - 1; yi++) {
      var gapY = byY[yi + 1].y - (byY[yi].y + byY[yi].h);
      if (gapY >= pad * 2 + 2) candYs.push(byY[yi].y + byY[yi].h + gapY / 2);
    }
    var byX = obstacles.slice().sort(function (a, b) { return a.x - b.x; });
    for (var xi = 0; xi < byX.length - 1; xi++) {
      var gapX = byX[xi + 1].x - (byX[xi].x + byX[xi].w);
      if (gapX >= pad * 2 + 2) candXs.push(byX[xi].x + byX[xi].w + gapX / 2);
    }

    var best = null, bestScore = Infinity;
    var tryPts = function (pts) {
      var built = buildRoundedPolyPath(pts, radius);
      if (pathIntersectsAnyRect(built.segments, padded)) return;
      if (pathCutsEndpointInteriors(built.segments, fromRect, toRect, 2)) return;
      var sc = scoreSegments(built.segments, padded);
      if (sc < bestScore) { bestScore = sc; best = built; }
    };

    candYs.forEach(function (y) {
      if (y < fromRect.y && y < toRect.y) tryPts([{ x: fCx, y: fromRect.y }, { x: fCx, y: y }, { x: tCx, y: y }, { x: tCx, y: toRect.y }]);
      if (y > fromRect.y + fromRect.h && y > toRect.y + toRect.h) tryPts([{ x: fCx, y: fromRect.y + fromRect.h }, { x: fCx, y: y }, { x: tCx, y: y }, { x: tCx, y: toRect.y + toRect.h }]);
      if (Math.abs(fCy - tCy) >= 32) {
        var down = tCy > fCy;
        tryPts([{ x: fCx, y: down ? fromRect.y + fromRect.h : fromRect.y }, { x: fCx, y: y }, { x: tCx, y: y }, { x: tCx, y: down ? toRect.y : toRect.y + toRect.h }]);
      }
    });
    candXs.forEach(function (x) {
      if (x < fromRect.x && x < toRect.x) tryPts([{ x: fromRect.x, y: fCy }, { x: x, y: fCy }, { x: x, y: tCy }, { x: toRect.x, y: tCy }]);
      if (x > fromRect.x + fromRect.w && x > toRect.x + toRect.w) tryPts([{ x: fromRect.x + fromRect.w, y: fCy }, { x: x, y: fCy }, { x: x, y: tCy }, { x: toRect.x + toRect.w, y: tCy }]);
      if (Math.abs(fCx - tCx) >= 32) {
        var right = tCx > fCx;
        tryPts([{ x: right ? fromRect.x + fromRect.w : fromRect.x, y: fCy }, { x: x, y: fCy }, { x: x, y: tCy }, { x: right ? toRect.x : toRect.x + toRect.w, y: tCy }]);
      }
    });

    if (!best) {
      var aStarPts = runHananAStar(fromRect, toRect, obstacles, pad, padded);
      if (aStarPts) best = buildRoundedPolyPath(aStarPts, radius);
    }
    if (!best) {
      var tightAStar = runHananAStar(fromRect, toRect, obstacles, 4, obstacles.map(function (r) { return inflateRect(r, 2); }));
      if (tightAStar) best = buildRoundedPolyPath(tightAStar, radius);
    }
    if (!best) {
      best = buildOuterPerimeterFallback(fromRect, toRect, obstacles, padded, pad, laneOff, radius);
    }
    var mp = pickMidpoint(best.segments);
    return Object.assign(best, { midX: mp.midX, midY: mp.midY, rerouted: true });
  }

  function placeEdgeLabelAvoidingObstacles(opts) {
    var o = opts || {}, segments = Array.isArray(o.segments) ? o.segments : [];
    var labelW = Math.max(40, Number(o.labelW) || 148), labelH = Math.max(18, Number(o.labelH) || 24);
    var obstacles = Array.isArray(o.obstacles) ? o.obstacles : [];
    var wireSegments = Array.isArray(o.wireSegments) ? o.wireSegments : [];
    var placedLabels = Array.isArray(o.placedLabels) ? o.placedLabels : [];
    if (segments.length === 0) return { x: 0, y: 0, rect: { x: -labelW / 2, y: -labelH / 2, w: labelW, h: labelH }, overlapped: false };

    var ranked = segments.map(function (s) {
      var len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
      var isH = Math.abs(s.y1 - s.y2) < 0.5;
      return { seg: s, isH: isH, score: isH ? len * 1.25 : len };
    }).sort(function (a, b) { return b.score - a.score; }).slice(0, 2);

    var idealMidX = (ranked[0].seg.x1 + ranked[0].seg.x2) / 2;
    var idealMidY = (ranked[0].seg.y1 + ranked[0].seg.y2) / 2;
    var ts = [0.5, 0.35, 0.65, 0.22, 0.78];
    var offY = labelH / 2 + 12, offX = labelW / 2 + 12;
    var best = null, bestScore = Infinity;

    ranked.forEach(function (entry) {
      var s = entry.seg;
      var offsets = entry.isH
        ? [-offY, offY, -(offY + 18), offY + 18, -(offY + 44), offY + 44, -(offY + 72), offY + 72]
        : [offX, -offX, offX + 18, -(offX + 18), offX + 46, -(offX + 46)];
      // Also allow floating cleanly just above/below nearby blocking cards when a horizontal gap is narrower than labelW
      if (entry.isH) {
        var sMinX = Math.min(s.x1, s.x2) - labelW / 2, sMaxX = Math.max(s.x1, s.x2) + labelW / 2;
        for (var oi = 0; oi < obstacles.length; oi++) {
          var ob = obstacles[oi];
          if (ob.x < sMaxX && ob.x + ob.w > sMinX && ob.y < s.y1 + offY && ob.y + ob.h > s.y1 - offY) {
            offsets.push((ob.y - labelH / 2 - 10) - s.y1);
            offsets.push((ob.y + ob.h + labelH / 2 + 10) - s.y1);
          }
        }
      }
      ts.forEach(function (t) {
        var bx = s.x1 + (s.x2 - s.x1) * t, by = s.y1 + (s.y2 - s.y1) * t;
        offsets.forEach(function (off) {
          var cx = entry.isH ? bx : bx + off;
          var cy = entry.isH ? by + off : by;
          var cand = { x: cx - labelW / 2, y: cy - labelH / 2, w: labelW, h: labelH };
          var score = 0.35 * Math.hypot(cx - idealMidX, cy - idealMidY);
          for (var i = 0; i < obstacles.length; i++) if (rectIntersectsRect(cand, inflateRect(obstacles[i], 6))) score += 10000;
          for (var j = 0; j < placedLabels.length; j++) if (rectIntersectsRect(cand, inflateRect(placedLabels[j], 6))) score += 6000;
          var paddedCand = inflateRect(cand, 3);
          for (var k = 0; k < wireSegments.length; k++) if (segmentIntersectsRect(wireSegments[k], paddedCand)) score += 900;
          if (score < bestScore) { bestScore = score; best = { x: cx, y: cy, rect: cand, overlapped: score >= 900 }; }
        });
      });
    });
    return best;
  }

  var api = {
    routeOrthogonalAvoidingObstacles: routeOrthogonalAvoidingObstacles,
    placeEdgeLabelAvoidingObstacles: placeEdgeLabelAvoidingObstacles,
    pathIntersectsAnyRect: pathIntersectsAnyRect,
    pathCutsEndpointInteriors: pathCutsEndpointInteriors,
    inflateRect: inflateRect,
    rectIntersectsRect: rectIntersectsRect
  };
  if (typeof window !== 'undefined') window.TunLinkTopoRouter = api;
  if (typeof globalThis !== 'undefined') globalThis.TunLinkTopoRouter = api;
})();
