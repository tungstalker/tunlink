/**
 * Collision-free Horizontal Tier + Child Grid auto-layout, orthogonal bus-lane
 * routing, bounding-box collision checks, and flat 16x16 SVG icons.
 * Zero dependencies, <= 290 LOC.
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
    var p = String(platform || '').toLowerCase();
    var dt = String(deviceType || '').toLowerCase();
    if (p === 'android' || dt === 'mobile' || dt.indexOf('android') !== -1) return 'android';
    if (p === 'darwin' || p === 'mac' || p === 'macos' || dt.indexOf('mac') !== -1) return 'mac';
    if (p === 'win32' || p === 'windows' || dt.indexOf('win') !== -1) return 'windows';
    return 'linux';
  }

  function getFlatIconSvg(kind) {
    var key = ICON_PATHS[kind] ? kind : 'hub';
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">' + ICON_PATHS[key] + '</svg>';
  }

  function getId(item) {
    return typeof item === 'string' ? item : String((item && (item.id || item.nodeId)) || '');
  }

  function segmentIntersectsRect(seg, rect) {
    var x1 = seg.x1, y1 = seg.y1, x2 = seg.x2, y2 = seg.y2;
    var minX = Math.min(x1, x2), maxX = Math.max(x1, x2);
    var minY = Math.min(y1, y2), maxY = Math.max(y1, y2);
    var rx1 = rect.x, ry1 = rect.y, rx2 = rect.x + rect.w, ry2 = rect.y + rect.h;
    if (Math.abs(y1 - y2) < 0.5) {
      return y1 > ry1 && y1 < ry2 && maxX > rx1 && minX < rx2;
    }
    if (Math.abs(x1 - x2) < 0.5) {
      return x1 > rx1 && x1 < rx2 && maxY > ry1 && minY < ry2;
    }
    return false;
  }

  function pathIntersectsRect(segments, rect) {
    for (var i = 0; i < (segments || []).length; i++) {
      if (segmentIntersectsRect(segments[i], rect)) return true;
    }
    return false;
  }

  function buildRoundedPolyPath(pts, radius) {
    if (!pts || pts.length < 2) return { d: '', segments: [] };
    var segs = [];
    for (var s = 0; s < pts.length - 1; s++) {
      segs.push({ x1: pts[s].x, y1: pts[s].y, x2: pts[s + 1].x, y2: pts[s + 1].y });
    }
    var rMax = Math.max(0, Number(radius) || 10);
    var d = 'M ' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
    for (var i = 1; i < pts.length - 1; i++) {
      var prev = pts[i - 1], cur = pts[i], next = pts[i + 1];
      var dx1 = cur.x - prev.x, dy1 = cur.y - prev.y;
      var dx2 = next.x - cur.x, dy2 = next.y - cur.y;
      var len1 = Math.hypot(dx1, dy1), len2 = Math.hypot(dx2, dy2);
      var r = Math.min(rMax, len1 * 0.45, len2 * 0.45);
      if (r < 1) {
        d += ' L ' + cur.x.toFixed(1) + ' ' + cur.y.toFixed(1);
      } else {
        var bx = cur.x - (dx1 / len1) * r, by = cur.y - (dy1 / len1) * r;
        var ax = cur.x + (dx2 / len2) * r, ay = cur.y + (dy2 / len2) * r;
        d += ' L ' + bx.toFixed(1) + ' ' + by.toFixed(1) +
             ' Q ' + cur.x.toFixed(1) + ' ' + cur.y.toFixed(1) + ' ' + ax.toFixed(1) + ' ' + ay.toFixed(1);
      }
    }
    var last = pts[pts.length - 1];
    d += ' L ' + last.x.toFixed(1) + ' ' + last.y.toFixed(1);
    return { d: d, segments: segs };
  }

  function computeOrthogonalBusPath(fromRect, toRect, opts) {
    var o = opts || {};
    var radius = o.radius != null ? o.radius : 10;
    var offset = Number(o.laneOffset) || 0;
    var fCx = fromRect.x + fromRect.w / 2, fCy = fromRect.y + fromRect.h / 2;
    var tCx = toRect.x + toRect.w / 2, tCy = toRect.y + toRect.h / 2;

    // Same-tier horizontal: right-center -> left-center (or reverse)
    if (Math.abs(fCy - tCy) < 42) {
      var rightToLeft = tCx < fCx;
      var sx = rightToLeft ? fromRect.x : fromRect.x + fromRect.w;
      var ex = rightToLeft ? toRect.x + toRect.w : toRect.x;
      var midX = (sx + ex) / 2;
      var ptsH = Math.abs(fCy - tCy) < 2
        ? [{ x: sx, y: fCy }, { x: ex, y: tCy }]
        : [{ x: sx, y: fCy }, { x: midX, y: fCy }, { x: midX, y: tCy }, { x: ex, y: tCy }];
      var builtH = buildRoundedPolyPath(ptsH, radius);
      return { d: builtH.d, segments: builtH.segments, midX: midX, midY: (fCy + tCy) / 2 };
    }

    // Cross-tier vertical: bottom-center -> top-center via horizontal bus lane in gap
    var goingDown = tCy >= fCy;
    var x1 = fCx;
    var y1 = goingDown ? fromRect.y + fromRect.h : fromRect.y;
    var x2 = tCx;
    var y2 = goingDown ? toRect.y : toRect.y + toRect.h;
    var rawBusY = Number.isFinite(o.busY) ? o.busY : (y1 + y2) / 2;
    var minGapY = Math.min(y1, y2) + 12;
    var maxGapY = Math.max(y1, y2) - 12;
    var busY = maxGapY > minGapY ? Math.max(minGapY, Math.min(maxGapY, rawBusY + offset)) : (y1 + y2) / 2;

    var ptsV = Math.abs(x1 - x2) < 2
      ? [{ x: x1, y: y1 }, { x: x2, y: y2 }]
      : [{ x: x1, y: y1 }, { x: x1, y: busY }, { x: x2, y: busY }, { x: x2, y: y2 }];
    var builtV = buildRoundedPolyPath(ptsV, radius);
    return { d: builtV.d, segments: builtV.segments, midX: (x1 + x2) / 2, midY: busY };
  }

  function computeTieredLayout(opts) {
    var o = opts || {};
    var hubId = o.hubId || 'hub-router';
    var brainNodeId = o.brainNodeId || '';
    var onlineMachines = Array.isArray(o.onlineMachines) ? o.onlineMachines : [];
    var offlineMachines = Array.isArray(o.offlineMachines) ? o.offlineMachines : [];
    var childCounts = o.childCountsByNode || {};
    var hasCloud = o.hasCloud !== false;
    var hasWorld = o.hasWorld !== false;
    var hasAlliance = Boolean(o.hasAlliance);
    var hasGroup = Boolean(o.hasGroup);

    var NODE_H = 68;
    var COL_W = 310;
    var COL_GAP = 44;
    var SAT_W = 138;
    var SAT_H = 48;
    var SAT_GAP_X = 12;
    var SAT_GAP_Y = 10;
    var CHILD_OFFSET_Y = 92;
    var ROW_GAP_Y = 76;
    var OFFLINE_GAP = 236;
    var topY = 48;
    var centerX = 680;

    var positions = {};
    var childGrid = {};
    var rowLanes = [];

    var brainId = '';
    for (var b = 0; b < onlineMachines.length; b++) {
      if (getId(onlineMachines[b]) === brainNodeId) { brainId = brainNodeId; break; }
    }

    var hasDistinctBrain = Boolean(brainId && brainId !== hubId);
    if (hasDistinctBrain) {
      positions[hubId] = { x: centerX - 260, y: topY };
      positions[brainId] = { x: centerX + 56, y: topY };
      if (hasWorld) positions['world-api'] = { x: centerX - 556, y: topY };
      if (hasCloud) positions['cloud-pool'] = { x: centerX + 372, y: topY };
    } else {
      positions[hubId] = { x: centerX - 108, y: topY };
      if (hasWorld) positions['world-api'] = { x: centerX - 404, y: topY };
      if (hasCloud) positions['cloud-pool'] = { x: centerX + 196, y: topY };
    }
    if (hasAlliance) positions['alliance-api'] = { x: centerX - 556, y: topY + 94 };
    if (hasGroup) positions['group-api'] = { x: centerX + 372, y: topY + 94 };

    var topBottomY = topY + NODE_H + (hasAlliance || hasGroup ? 94 : 0);
    if (hasDistinctBrain) {
      var bCount = Math.max(0, Number(childCounts[brainId]) || 0);
      if (bCount > 0) {
        var bRows = Math.ceil(bCount / 2);
        var bGrid = [];
        for (var bc = 0; bc < bCount; bc++) {
          bGrid.push({
            x: positions[brainId].x - 36 + (bc % 2) * (SAT_W + SAT_GAP_X),
            y: positions[brainId].y + CHILD_OFFSET_Y + Math.floor(bc / 2) * (SAT_H + SAT_GAP_Y)
          });
        }
        childGrid[brainId] = bGrid;
        topBottomY = Math.max(topBottomY, positions[brainId].y + CHILD_OFFSET_Y + bRows * (SAT_H + SAT_GAP_Y));
      }
    }

    var workerIds = onlineMachines.map(getId).filter(function (id) { return Boolean(id && id !== brainId); });
    var topToMidGap = 86;
    var middleY = topBottomY + topToMidGap;
    var topToMidBusY = topBottomY + Math.round(topToMidGap / 2);

    var maxCols = Math.min(4, Math.max(1, workerIds.length));
    var totalRowWidth = maxCols * COL_W + Math.max(0, maxCols - 1) * COL_GAP;
    var rowStartX = centerX - totalRowWidth / 2;

    var curY = middleY;
    var onlineBottomY = middleY;
    for (var start = 0; start < workerIds.length; start += maxCols) {
      var rowIds = workerIds.slice(start, start + maxCols);
      var rowMaxChildRows = 0;
      for (var r = 0; r < rowIds.length; r++) {
        var wid = rowIds[r];
        var cnt = Math.max(0, Number(childCounts[wid]) || 0);
        rowMaxChildRows = Math.max(rowMaxChildRows, Math.ceil(cnt / 2));
        positions[wid] = { x: Math.round(rowStartX + r * (COL_W + COL_GAP) + (COL_W - 216) / 2), y: curY };
        if (cnt > 0) {
          var wg = [];
          for (var wc = 0; wc < cnt; wc++) {
            wg.push({
              x: Math.round(rowStartX + r * (COL_W + COL_GAP) + 11 + (wc % 2) * (SAT_W + SAT_GAP_X)),
              y: curY + CHILD_OFFSET_Y + Math.floor(wc / 2) * (SAT_H + SAT_GAP_Y)
            });
          }
          childGrid[wid] = wg;
        }
      }
      var rowBlockH = rowMaxChildRows > 0 ? CHILD_OFFSET_Y + rowMaxChildRows * (SAT_H + SAT_GAP_Y) : NODE_H + 14;
      onlineBottomY = curY + rowBlockH;
      rowLanes.push(onlineBottomY + Math.round(ROW_GAP_Y / 2));
      curY = onlineBottomY + ROW_GAP_Y;
    }

    var offlineIds = offlineMachines.map(getId).filter(Boolean);
    var offlineY = onlineBottomY + 72;
    var offlineTotalW = offlineIds.length * OFFLINE_GAP;
    var offlineStartX = Math.round(centerX - offlineTotalW / 2);
    for (var j = 0; j < offlineIds.length; j++) {
      positions[offlineIds[j]] = { x: offlineStartX + j * OFFLINE_GAP, y: offlineY };
    }

    return {
      positions: positions,
      childGrid: childGrid,
      tiers: { topY: topY, middleY: middleY, offlineY: offlineY },
      busLanes: { topToMidY: topToMidBusY, rowLanes: rowLanes },
      offlineDivider: { x: offlineStartX, y: offlineY - 30, width: Math.max(220, offlineTotalW - 14), count: offlineIds.length },
      bounds: { width: Math.max(1280, totalRowWidth + 140, offlineTotalW + 140), height: offlineIds.length > 0 ? offlineY + NODE_H + 40 : onlineBottomY + 48 }
    };
  }

  var api = {
    getFlatIconSvg: getFlatIconSvg,
    detectPlatformIconKind: detectPlatformIconKind,
    computeTieredLayout: computeTieredLayout,
    computeOrthogonalBusPath: computeOrthogonalBusPath,
    segmentIntersectsRect: segmentIntersectsRect,
    pathIntersectsRect: pathIntersectsRect
  };
  if (typeof window !== 'undefined') window.TunLinkTopoLayout = api;
  if (typeof globalThis !== 'undefined') globalThis.TunLinkTopoLayout = api;
})();
