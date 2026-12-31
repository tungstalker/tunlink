import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  TOPOLOGY_EDGE_ACTIVE_TTL_MS,
  TOPOLOGY_EDGE_GRACE_MS,
  NODE_ALIAS_MAX_LEN,
  sanitizeNodeAlias,
  NodeAliasStore,
  isSplashSlotTrulyActive,
  normalizeTopologyEdge,
  buildCanonicalTopologyPayload
} from '../src/routing/index.mjs';
import { handleNodeAliasRoutes } from '../src/routes/index.mjs';
import { buildNodeAiServices } from '../src/activity-matrix.mjs';

describe('normalizeTopologyEdge & edge direction', () => {
  it('emits full canonical edge schema with outbound and inbound direction', () => {
    const now = 1_800_000_000_000;
    const out = normalizeTopologyEdge({
      id: 'e1',
      fromNodeId: 'hub-1',
      toNodeId: 'worker-1',
      task_id: 't1',
      task_label: 'Plan',
      engine: 'ollama',
      model: 'qwen2.5-coder:7b',
      startedAt: new Date(now - 2000).toISOString(),
      updatedAt: new Date(now - 500).toISOString(),
      status: 'running'
    }, { orchestratorNodeId: 'hub-1', nowMs: now });

    assert.deepEqual(out, {
      id: 'e1',
      source_id: 'hub-1',
      target_id: 'worker-1',
      fromNodeName: 'hub-1',
      toNodeName: 'worker-1',
      direction: 'outbound',
      task_id: 't1',
      task_label: 'Plan',
      taskLabel: 'Plan',
      source_type: 'chat_ai',
      sourceType: 'chat_ai',
      engine: 'ollama',
      model_id: 'qwen2.5-coder:7b',
      model: 'qwen2.5-coder:7b',
      started_at: new Date(now - 2000).toISOString(),
      startedAt: new Date(now - 2000).toISOString(),
      elapsed_ms: 2000,
      tok_per_sec: null,
      status: 'running',
      active: true
    });

    const inbound = normalizeTopologyEdge({
      fromNodeId: 'worker-1',
      toNodeId: 'hub-1',
      status: 'running',
      updatedAt: new Date(now).toISOString()
    }, { orchestratorNodeId: 'hub-1', nowMs: now });
    assert.equal(inbound.direction, 'inbound');
  });

  it('turns off active flag after grace period and reclaims stale running edges after 15s', () => {
    const now = 1_800_000_000_000;
    assert.equal(TOPOLOGY_EDGE_GRACE_MS, 2500);
    assert.equal(TOPOLOGY_EDGE_ACTIVE_TTL_MS, 15000);

    const duringGrace = normalizeTopologyEdge({
      id: 'done-1',
      fromNodeId: 'hub-1',
      toNodeId: 'github',
      status: 'completed',
      finishedAt: new Date(now - 1000).toISOString()
    }, { orchestratorNodeId: 'hub-1', nowMs: now });
    assert.equal(duringGrace.active, true);
    assert.equal(duringGrace.status, 'completed');

    const afterGrace = normalizeTopologyEdge({
      id: 'done-1',
      fromNodeId: 'hub-1',
      toNodeId: 'github',
      status: 'completed',
      finishedAt: new Date(now - 4000).toISOString()
    }, { orchestratorNodeId: 'hub-1', nowMs: now });
    assert.equal(afterGrace.active, false);

    const stale = normalizeTopologyEdge({
      id: 'stale-1',
      fromNodeId: 'hub-1',
      toNodeId: 'worker-1',
      status: 'running',
      updatedAt: new Date(now - 16000).toISOString()
    }, { orchestratorNodeId: 'hub-1', nowMs: now });
    assert.equal(stale.status, 'stale');
    assert.equal(stale.active, false);
  });
});

describe('Splash idle suppression', () => {
  it('only marks Splash active when requests are truly in-flight and fresh', () => {
    const now = 1_800_000_000_000;
    assert.equal(isSplashSlotTrulyActive({ active_requests: 0, active_slots: 0, hasRunningFlow: false }), false);
    assert.equal(isSplashSlotTrulyActive({ active_requests: 1, updated_at: now - 1000, nowMs: now }), true);
    assert.equal(isSplashSlotTrulyActive({ active_requests: 1, updated_at: now - 20000, nowMs: now }), false);
  });

  it('keeps warm loaded Splash engine idle in buildNodeAiServices when active_slots=0', () => {
    const services = buildNodeAiServices({
      nodeId: 'mac-1',
      nodeName: 'Mac-Mini.local',
      online: true,
      detected_engines: [{
        type: 'splash',
        running: true,
        status: 'RUNNING',
        active_models: ['mlx-community/Qwen4-35B-A3B-4bit'],
        active_slots: 0,
        active_requests: 0,
        max_concurrency: 4
      }]
    });
    const splashSvc = services.find((s) => s.id === 'splash-ai');
    assert.ok(splashSvc);
    assert.equal(splashSvc.active, false);
    assert.equal(splashSvc.status, 'configured');
    assert.equal(splashSvc.active_requests, 0);

    const busyServices = buildNodeAiServices({
      nodeId: 'mac-1',
      nodeName: 'Mac-Mini.local',
      online: true,
      detected_engines: [{
        type: 'splash',
        running: true,
        active_models: ['mlx-community/Qwen4-35B-A3B-4bit'],
        active_requests: 1,
        max_concurrency: 4
      }]
    });
    const busySplash = busyServices.find((s) => s.id === 'splash-ai');
    assert.equal(busySplash.active, true);
    assert.equal(busySplash.status, 'active');
  });
});

describe('NodeAliasStore, validation & HTTP routes', () => {
  it('sanitizes HTML/unsafe chars, enforces <=24 chars, and persists across reloads', () => {
    assert.equal(NODE_ALIAS_MAX_LEN, 24);
    assert.deepEqual(sanitizeNodeAlias('<b>Mac</b>  M4!'), { ok: true, alias: 'Mac M4!', error: '' });
    assert.equal(sanitizeNodeAlias('a'.repeat(25)).ok, false);
    assert.equal(sanitizeNodeAlias('<script></script>').ok, false);
    assert.deepEqual(sanitizeNodeAlias(''), { ok: true, alias: '', error: '' });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-alias-'));
    try {
      const filePath = path.join(tmpDir, 'aliases.json');
      const store1 = new NodeAliasStore({ filePath });
      const saved = store1.set('node-mac-1', '<span>Qwen4 Mac</span>');
      assert.equal(saved.ok, true);
      assert.equal(saved.display_name, 'Qwen4 Mac');

      const store2 = new NodeAliasStore({ filePath });
      assert.equal(store2.get('node-mac-1'), 'Qwen4 Mac');
      assert.equal(store2.resolveDisplayName('node-mac-1', 'Tungs-Mac-Mini.local'), 'Qwen4 Mac');
      assert.equal(store2.resolveDisplayName('node-other', 'ubuntu-host'), 'ubuntu-host');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports PATCH /api/nodes/:id/alias, GET /api/nodes/aliases, and display_name in topology payload', async () => {
    const store = new NodeAliasStore();
    const callRoute = async (method, pathname, body = {}) => {
      let out = null;
      const matched = await handleNodeAliasRoutes(
        { method },
        {},
        {
          phase: 'auth',
          pathname,
          nodeAliasStore: store,
          sendJson: (_r, status, data) => { out = { status, data }; },
          readJsonBody: async () => body,
          buildLiveTopologySnapshot: async () => buildCanonicalTopologyPayload({
            orchestratorNodeId: 'hub-1',
            aliasStore: store,
            nodes: [{ nodeId: 'node-mac-1', nodeName: 'Mac.local' }],
            activeJobs: [{
              id: 'j1',
              status: 'running',
              createdAt: new Date().toISOString(),
              subtasks: [{ nodeId: 'node-mac-1', engine: 'splash', model: 'Qwen4', downstreamTarget: 'external_api' }]
            }]
          })
        }
      );
      assert.equal(matched, true);
      return out;
    };

    const patchBad = await callRoute('PATCH', '/api/nodes/node-mac-1/alias', { display_name: 'x'.repeat(30) });
    assert.equal(patchBad.status, 400);

    const patchOk = await callRoute('PATCH', '/api/nodes/node-mac-1/alias', { display_name: '<b>Mac Qwen4</b>' });
    assert.equal(patchOk.status, 200);
    assert.equal(patchOk.data.display_name, 'Mac Qwen4');

    const getAliases = await callRoute('GET', '/api/nodes/aliases');
    assert.equal(getAliases.data.aliases['node-mac-1'], 'Mac Qwen4');

    const liveTopo = await callRoute('GET', '/api/topology/live');
    assert.equal(liveTopo.status, 200);
    assert.equal(liveTopo.data.nodes[0].node_id, 'node-mac-1');
    assert.equal(liveTopo.data.nodes[0].display_name, 'Mac Qwen4');
    assert.equal(liveTopo.data.edges.length, 2);
    assert.equal(liveTopo.data.edges[0].source_id, 'hub-1');
    assert.equal(liveTopo.data.edges[0].target_id, 'node-mac-1');
    assert.equal(liveTopo.data.edges[1].source_id, 'node-mac-1');
    assert.equal(liveTopo.data.edges[1].target_id, 'external_api');
  });
});

describe('public/topology-layout.js tiered grid & flat SVG icons', () => {
  it('computes collision-free horizontal tiers, downward child grids, offline bottom row, and valid flat icons', () => {
    const code = fs.readFileSync(path.resolve('public/topology-layout.js'), 'utf8');
    const ctx = { window: {}, globalThis: {} };
    vm.runInNewContext(code, ctx);
    const { computeTieredLayout, getFlatIconSvg, detectPlatformIconKind } = ctx.globalThis.TunLinkTopoLayout;

    const layout = computeTieredLayout({
      hubId: 'hub-router',
      brainNodeId: 'node-mac',
      onlineMachines: ['node-mac', 'node-w1', 'node-w2', 'node-w3'],
      offlineMachines: ['node-off1', 'node-off2'],
      childCountsByNode: { 'node-mac': 2, 'node-w1': 4, 'node-w2': 2, 'node-w3': 1 }
    });

    assert.ok(layout.tiers.topY < layout.tiers.middleY);
    assert.ok(layout.tiers.middleY < layout.tiers.offlineY);
    assert.equal(layout.positions['node-w1'].y, layout.positions['node-w2'].y);
    assert.ok(layout.positions['node-w1'].x < layout.positions['node-w2'].x);
    assert.ok(layout.childGrid['node-w1'][0].y > layout.positions['node-w1'].y);
    assert.ok(layout.positions['node-off1'].y === layout.tiers.offlineY);
    assert.ok(layout.tiers.offlineY > layout.childGrid['node-w1'][3].y);

    assert.equal(detectPlatformIconKind('darwin', ''), 'mac');
    assert.equal(detectPlatformIconKind('win32', ''), 'windows');
    assert.equal(detectPlatformIconKind('linux', ''), 'linux');
    assert.equal(detectPlatformIconKind('android', 'mobile'), 'android');
    for (const kind of ['hub', 'mac', 'linux', 'windows', 'android', 'llm', 'cloud', 'github']) {
      assert.match(getFlatIconSvg(kind), /^<svg viewBox="0 0 24 24" width="16" height="16"/);
    }

    // Verify cross-tier orthogonal bus-lane paths never intersect unrelated node bounding boxes
    const { computeOrthogonalBusPath, pathIntersectsRect } = ctx.globalThis.TunLinkTopoLayout;
    const allNodes = [
      { id: 'hub-router', rect: { ...layout.positions['hub-router'], w: 216, h: 68 } },
      { id: 'node-mac', rect: { ...layout.positions['node-mac'], w: 216, h: 68 } },
      { id: 'node-w1', rect: { ...layout.positions['node-w1'], w: 216, h: 68 } },
      { id: 'node-w2', rect: { ...layout.positions['node-w2'], w: 216, h: 68 } },
      { id: 'node-w3', rect: { ...layout.positions['node-w3'], w: 216, h: 68 } }
    ];
    for (const target of ['node-w1', 'node-w2', 'node-w3']) {
      const fromRect = allNodes.find((n) => n.id === 'node-mac').rect;
      const toRect = allNodes.find((n) => n.id === target).rect;
      const busPath = computeOrthogonalBusPath(fromRect, toRect, { busY: layout.busLanes.topToMidY });
      for (const n of allNodes) {
        if (n.id === 'node-mac' || n.id === target) continue;
        assert.equal(pathIntersectsRect(busPath.segments, n.rect), false, `edge node-mac -> ${target} must not intersect ${n.id}`);
      }
    }

    // Verify dedupeRunningMatrixFlows and formatServiceSummaryChip
    const helperCode = fs.readFileSync(path.resolve('public/topology-helpers.js'), 'utf8');
    const hCtx = { window: {}, globalThis: {} };
    vm.runInNewContext(helperCode, hCtx);
    const { dedupeRunningMatrixFlows, formatServiceSummaryChip } = hCtx.globalThis.TunLinkTopoHelpers;
    const merged = dedupeRunningMatrixFlows([
      { fromNodeName: 'Hub', toNodeName: 'Mac1', actionLabel: 'Swarm Ask', liveDurationMs: 1200 },
      { fromNodeName: 'Hub', toNodeName: 'Mac1', actionLabel: 'Swarm Ask', liveDurationMs: 4800 },
      { fromNodeName: 'Hub', toNodeName: 'Win', actionLabel: 'Verify', liveDurationMs: 900 }
    ]);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].count, 2);
    assert.equal(merged[0].maxDurationMs, 4800);
    assert.equal(formatServiceSummaryChip([
      { kind: 'local' }, { kind: 'local' }, { kind: 'api' }, { kind: 'web' }, { kind: 'cli' }
    ]), 'Local: 2 · API: 2 · Tool: 1');
  });

  it('enforces PCB trunk bundling, dynamic row Y, strict left-to-right order, zero collisions and zero overlaps', () => {
    const code = fs.readFileSync(path.resolve('public/topology-layout.js'), 'utf8');
    const ctx = { window: {}, globalThis: {} };
    vm.runInNewContext(code, ctx);
    const {
      computeTieredLayout,
      computePcbTrunkBundle,
      computeIngressBundle,
      pathIntersectsRect
    } = ctx.globalThis.TunLinkTopoLayout;

    const workerIds = ['node-w1', 'node-w2', 'node-w3', 'node-w4', 'node-w5'];
    const layout = computeTieredLayout({
      hubId: 'hub-router',
      brainNodeId: 'node-mac',
      onlineMachines: ['node-mac', ...workerIds],
      offlineMachines: ['node-off1'],
      childCountsByNode: { 'node-mac': 4, 'node-w1': 0, 'node-w2': 0, 'node-w3': 0, 'node-w4': 0, 'node-w5': 0 },
      hasWorld: true,
      hasAlliance: true,
      hasGroup: true,
      hasCloud: true
    });

    // Strict Row 0 Left -> Right order
    assert.ok(layout.positions['world-api'].x < layout.positions['hub-router'].x);
    assert.ok(layout.positions['hub-router'].x < layout.positions['node-mac'].x);
    assert.ok(layout.positions['node-mac'].x < layout.positions['cloud-pool'].x);

    // Dynamic Row Y accounts for expanded Brain child grid + empty bus corridor
    const expectedBusH = Math.max(48, workerIds.length * 10 + 28);
    assert.ok(layout.busCorridors.topToMid.height >= expectedBusH);
    assert.ok(layout.tiers.middleY >= layout.tiers.row0BottomY + expectedBusH);

    // 5 online workers fit on 1 horizontal row left-to-right
    for (let i = 0; i < workerIds.length; i++) {
      assert.equal(layout.positions[workerIds[i]].y, layout.tiers.middleY);
      if (i > 0) {
        assert.ok(layout.positions[workerIds[i - 1]].x < layout.positions[workerIds[i]].x);
      }
    }

    // PCB Trunk bundling: 5 workers + 4 expanded Brain child cards
    const brainRect = { ...layout.positions['node-mac'], w: 216, h: 96 };
    const hubRect = { ...layout.positions['hub-router'], w: 216, h: 96 };
    const cloudRect = { ...layout.positions['cloud-pool'], w: 216, h: 96 };
    const workerRects = workerIds.map((id) => ({ id, rect: { ...layout.positions[id], w: 216, h: 96 } }));
    const brainChildRects = layout.childGrid['node-mac'].map((p, idx) => ({ id: `brain-child-${idx}`, rect: { x: p.x, y: p.y, w: 138, h: 56 } }));

    const trunk = computePcbTrunkBundle({
      sourceRect: brainRect,
      sourceChildBounds: layout.brainChildBounds,
      targets: workerRects,
      busTopY: layout.busLanes.busTopY,
      laneStep: 9,
      radius: 8
    });

    assert.equal(trunk.size, 5);
    const busYs = [...trunk.values()].map((v) => v.busY).sort((a, b) => a - b);
    assert.equal(new Set(busYs).size, 5, 'every PCB wire must have a unique busY coordinate');
    for (let i = 1; i < busYs.length; i++) {
      assert.ok(busYs[i] - busYs[i - 1] >= 8, `busY gap ${busYs[i] - busYs[i - 1]} must be >= 8px`);
    }

    // Verify startY stays strictly inside brainRect lower half and below BRAIN -> Cloud portY
    const { computeOrthogonalBusPath } = ctx.globalThis.TunLinkTopoLayout;
    const cloudWire = computeOrthogonalBusPath(brainRect, cloudRect, { portY: brainRect.y + 24, radius: 8 });
    const cloudY = cloudWire.segments[0].y1;
    const minTrunkStartY = Math.min(...[...trunk.values()].map((v) => v.startY));
    assert.ok(cloudY < minTrunkStartY, `BRAIN -> Cloud y=${cloudY} must be above trunk min startY=${minTrunkStartY}`);
    for (const v of trunk.values()) {
      assert.ok(v.startY >= brainRect.y + 44 && v.startY < brainRect.y + brainRect.h);
      assert.ok(v.d.startsWith('M ') && v.d.includes('Q '));
    }

    // (a) Zero collisions against Hub, Cloud, every Brain child card, and every unrelated Worker card
    const fixedObstacles = [
      { id: 'hub-router', rect: hubRect },
      { id: 'cloud-pool', rect: cloudRect },
      ...brainChildRects
    ];
    for (const obs of fixedObstacles) {
      if (obs.id === 'cloud-pool') continue;
      assert.equal(pathIntersectsRect(cloudWire.segments, obs.rect), false, `cloud wire must not hit ${obs.id}`);
    }
    for (const target of workerRects) {
      const wire = trunk.get(target.id);
      for (const obs of fixedObstacles) {
        assert.equal(pathIntersectsRect(wire.segments, obs.rect), false, `wire ${target.id} must not hit ${obs.id}`);
      }
      for (const other of workerRects) {
        if (other.id === target.id) continue;
        assert.equal(pathIntersectsRect(wire.segments, other.rect), false, `wire ${target.id} must not hit ${other.id}`);
      }
    }

    // Ingress bundling: 3 sources into Hub with unique vertical laneX >= 8px apart and 0 collisions
    const ingressSources = ['world-api', 'alliance-api', 'group-api'].map((id) => ({
      id,
      rect: { ...layout.positions[id], w: 216, h: 96 }
    }));
    const ingress = computeIngressBundle({ sources: ingressSources, hubRect, laneStep: 9, radius: 8 });
    assert.equal(ingress.size, 3);
    const laneXs = [...ingress.values()].map((v) => v.laneX).sort((a, b) => a - b);
    assert.equal(new Set(laneXs).size, 3);
    for (let i = 1; i < laneXs.length; i++) {
      assert.ok(laneXs[i] - laneXs[i - 1] >= 8);
    }
    for (const src of ingressSources) {
      const wire = ingress.get(src.id);
      assert.ok(wire.laneX < hubRect.x && wire.laneX > src.rect.x + src.rect.w);
      for (const other of ingressSources) {
        if (other.id === src.id) continue;
        assert.equal(pathIntersectsRect(wire.segments, other.rect), false, `ingress ${src.id} must not hit ${other.id}`);
      }
      assert.equal(pathIntersectsRect(wire.segments, hubRect), false, `ingress ${src.id} must not enter hub body`);
    }
  });

  it('routes 1, 5, and 6 expanded child services via planar center-spine comb with zero collisions', () => {
    const code = fs.readFileSync(path.resolve('public/topology-layout.js'), 'utf8');
    const ctx = { window: {}, globalThis: {} };
    vm.runInNewContext(code, ctx);
    const {
      computeTieredLayout,
      computeChildSpineBundle,
      pathIntersectsRect
    } = ctx.globalThis.TunLinkTopoLayout;

    for (const count of [1, 5, 6]) {
      const layout = computeTieredLayout({
        hubId: 'hub-router',
        brainNodeId: 'node-mac',
        onlineMachines: ['node-mac', 'node-w1'],
        offlineMachines: [],
        childCountsByNode: { 'node-mac': count, 'node-w1': 0 },
        hasWorld: true,
        hasCloud: true
      });
      const parentRect = { ...layout.positions['node-mac'], w: 216, h: 96 };
      const children = layout.childGrid['node-mac'].map((p, idx) => ({
        id: `child-${idx}`,
        rect: { x: p.x, y: p.y, w: 138, h: 56 }
      }));

      const spine = computeChildSpineBundle({ parentRect, children, spineStep: 5, radius: 8 });
      assert.equal(spine.size, count);

      if (count === 1) {
        const only = spine.get('child-0');
        assert.equal(only.side, 'center');
        assert.equal(only.startY, parentRect.y + parentRect.h);
        assert.equal(only.endY, children[0].rect.y);
        assert.equal(pathIntersectsRect(only.segments, parentRect), false);
        assert.equal(pathIntersectsRect(only.segments, children[0].rect), false);
        continue;
      }

      const leftEntries = [];
      const rightEntries = [];
      const seenSpineX = new Set();
      for (const ch of children) {
        const wire = spine.get(ch.id);
        assert.equal(wire.startY, parentRect.y + parentRect.h);
        assert.ok(!seenSpineX.has(wire.spineX), `spineX ${wire.spineX} must be unique (count=${count})`);
        seenSpineX.add(wire.spineX);
        if (wire.side === 'left') {
          assert.equal(wire.endX, ch.rect.x + ch.rect.w);
          leftEntries.push({ y: ch.rect.y, spineX: wire.spineX });
        } else {
          assert.equal(wire.side, 'right');
          assert.equal(wire.endX, ch.rect.x);
          rightEntries.push({ y: ch.rect.y, spineX: wire.spineX });
        }
        assert.equal(pathIntersectsRect(wire.segments, parentRect), false, `child wire ${ch.id} must not hit parent (count=${count})`);
        for (const card of children) {
          assert.equal(pathIntersectsRect(wire.segments, card.rect), false, `child wire ${ch.id} must not hit ${card.id} (count=${count})`);
        }
      }
      leftEntries.sort((a, b) => a.y - b.y);
      rightEntries.sort((a, b) => a.y - b.y);
      for (let i = 1; i < leftEntries.length; i++) {
        assert.ok(leftEntries[i - 1].spineX < leftEntries[i].spineX, `left spineX must strictly increase top-to-bottom (count=${count})`);
      }
      for (let i = 1; i < rightEntries.length; i++) {
        assert.ok(rightEntries[i - 1].spineX > rightEntries[i].spineX, `right spineX must strictly decrease top-to-bottom (count=${count})`);
      }
    }
  });
});

describe('public/topology-router.js obstacle avoidance & smart edge labels', () => {
  function loadRouter() {
    const code = fs.readFileSync(path.resolve('public/topology-router.js'), 'utf8');
    const ctx = { window: {}, globalThis: {} };
    vm.runInNewContext(code, ctx);
    return ctx.globalThis.TunLinkTopoRouter;
  }

  it('reroutes same-row peer-to-peer wire around 3 intermediate machine cards', () => {
    const { routeOrthogonalAvoidingObstacles, pathIntersectsAnyRect } = loadRouter();
    const fromRect = { x: 300, y: 360, w: 216, h: 96 }; // tungstalker-ubuntu24
    const obstacles = [
      { x: 548, y: 360, w: 216, h: 96 }, // DESKTOP
      { x: 796, y: 360, w: 216, h: 96 }, // SM-M307F
      { x: 1044, y: 360, w: 216, h: 96 } // SM-A566B
    ];
    const toRect = { x: 1292, y: 360, w: 216, h: 96 }; // Quangs-Mac-Mini

    const routed = routeOrthogonalAvoidingObstacles({ fromRect, toRect, obstacles, pad: 10, laneIndex: 0, radius: 8 });
    assert.equal(routed.rerouted, true);
    assert.ok(routed.d.startsWith('M '));
    assert.equal(pathIntersectsAnyRect(routed.segments, obstacles), false);
  });

  it('automatically reroutes when a card is dragged across a wire or blocks simple channels', () => {
    const { routeOrthogonalAvoidingObstacles, pathIntersectsAnyRect } = loadRouter();
    const hubRect = { x: 344, y: 48, w: 216, h: 96 };
    const workerRect = { x: 344, y: 320, w: 216, h: 96 };
    // Drag 1 card right onto the straight path between Hub and Worker
    const draggedOne = [{ x: 360, y: 185, w: 216, h: 96 }];
    const r1 = routeOrthogonalAvoidingObstacles({ fromRect: hubRect, toRect: workerRect, obstacles: draggedOne, pad: 10 });
    assert.equal(pathIntersectsAnyRect(r1.segments, draggedOne), false);

    // Drag 2 staggered cards creating a tighter maze
    const draggedTwo = [
      { x: 330, y: 175, w: 216, h: 80 },
      { x: 575, y: 175, w: 216, h: 80 }
    ];
    const r2 = routeOrthogonalAvoidingObstacles({ fromRect: hubRect, toRect: workerRect, obstacles: draggedTwo, pad: 10 });
    assert.equal(pathIntersectsAnyRect(r2.segments, draggedTwo), false);
  });

  it('places active task labels above electric wires without overlapping cards, wires, or other labels', () => {
    const { placeEdgeLabelAvoidingObstacles, rectIntersectsRect, pathIntersectsAnyRect } = loadRouter();
    const obstacles = [
      { x: 300, y: 100, w: 216, h: 96 },
      { x: 650, y: 100, w: 216, h: 96 },
      { x: 470, y: 260, w: 216, h: 96 }
    ];
    const wire1 = [{ x1: 516, y1: 148, x2: 650, y2: 148 }];
    const wire2 = [{ x1: 516, y1: 162, x2: 880, y2: 162 }];
    const allWires = [...wire1, ...wire2];
    const placedLabels = [];

    for (const segs of [wire1, wire2]) {
      const placed = placeEdgeLabelAvoidingObstacles({
        segments: segs,
        labelW: 132,
        labelH: 24,
        obstacles,
        wireSegments: allWires,
        placedLabels
      });
      for (const obs of obstacles) {
        assert.equal(rectIntersectsRect(placed.rect, obs), false, 'label must not overlap any node card');
      }
      for (const prev of placedLabels) {
        assert.equal(rectIntersectsRect(placed.rect, prev), false, 'label must not overlap another label');
      }
      assert.equal(pathIntersectsAnyRect(allWires, [placed.rect]), false, 'label must not sit over electric wires');
      placedLabels.push(placed.rect);
    }
  });

  it('keeps .topo-svg-idle < .topo-svg-active < .topo-nodes-layer < .topo-labels-layer with zero drop-shadow filters', () => {
    const css = fs.readFileSync(path.resolve('public/topology-flow.css'), 'utf8');
    const idleZ = Number((css.match(/\.topo-svg-idle\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const activeZ = Number((css.match(/\.topo-svg-active\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const nodesZ = Number((css.match(/\.topo-nodes-layer\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const labelZ = Number((css.match(/\.topo-labels-layer\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    assert.ok(idleZ < activeZ && activeZ < nodesZ && nodesZ < labelZ, `expected idle(${idleZ}) < active(${activeZ}) < nodes(${nodesZ}) < labels(${labelZ})`);
    assert.equal(/drop-shadow/i.test(css), false);
  });

  it('routes 6-card same-row (card 2 <-> card 6) over overhead bus with 0 padded-obstacle or endpoint-interior cuts', () => {
    const layoutCode = fs.readFileSync(path.resolve('public/topology-layout.js'), 'utf8');
    const lCtx = { window: {}, globalThis: {} };
    vm.runInNewContext(layoutCode, lCtx);
    const { computeOrthogonalBusPath } = lCtx.globalThis.TunLinkTopoLayout;
    const { routeOrthogonalAvoidingObstacles, pathIntersectsAnyRect, pathCutsEndpointInteriors, inflateRect } = loadRouter();

    const row = Array.from({ length: 6 }, (_, i) => ({ x: 40 + i * 260, y: 360, w: 216, h: 96 }));
    const fromRect = row[1]; // card 2
    const toRect = row[5];   // card 6
    const obstacles = row.filter((_, i) => i !== 1 && i !== 5);
    const padded = obstacles.map((r) => inflateRect(r, 10));

    const pref = computeOrthogonalBusPath(fromRect, toRect, { obstacles, trunkTopY: 332, trunkBottomY: 346, laneOffset: 0, radius: 8 });
    assert.equal(pref.overhead, true);
    assert.equal(pref.startY, fromRect.y);
    assert.equal(pref.endY, toRect.y);
    assert.ok(pref.busY < 332 || pref.busY > 346, `overhead busY=${pref.busY} must not overlap trunk [332..346]`);

    const routed = routeOrthogonalAvoidingObstacles({ fromRect, toRect, obstacles, preferredPath: pref, pad: 10, laneIndex: 0, radius: 8 });
    assert.equal(pathIntersectsAnyRect(routed.segments, padded), false, 'wire must not hit padded obstacles');
    assert.equal(pathCutsEndpointInteriors(routed.segments, fromRect, toRect, 2), false, 'wire must not cut fromRect/toRect interiors');
  });

  it('reroutes cleanly without interior self-cuts when a card is dragged across a connected pair or traps ports', () => {
    const { routeOrthogonalAvoidingObstacles, pathIntersectsAnyRect, pathCutsEndpointInteriors, inflateRect } = loadRouter();
    // Drag 1 card directly across a horizontal pair
    const leftCard = { x: 200, y: 300, w: 216, h: 96 };
    const rightCard = { x: 760, y: 300, w: 216, h: 96 };
    const blocker = [{ x: 480, y: 295, w: 216, h: 106 }];
    const paddedBlocker = blocker.map((r) => inflateRect(r, 10));
    const badPref = {
      d: 'M 416.0 348.0 L 760.0 348.0',
      segments: [{ x1: 416, y1: 348, x2: 760, y2: 348 }]
    };
    const r = routeOrthogonalAvoidingObstacles({ fromRect: leftCard, toRect: rightCard, obstacles: blocker, preferredPath: badPref, pad: 10 });
    assert.equal(pathIntersectsAnyRect(r.segments, paddedBlocker), false);
    assert.equal(pathCutsEndpointInteriors(r.segments, leftCard, rightCard, 2), false);

    // Tight enclosure forcing tight A* port-pad fallback (pad 10 seals corners; pad 2 escapes cleanly)
    const pinched = [
      { x: 180, y: 220, w: 260, h: 64 },
      { x: 180, y: 412, w: 260, h: 64 },
      { x: 100, y: 220, w: 68, h: 256 },
      { x: 460, y: 290, w: 260, h: 116 }
    ];
    const rPinched = routeOrthogonalAvoidingObstacles({ fromRect: leftCard, toRect: rightCard, obstacles: pinched, preferredPath: badPref, pad: 10 });
    assert.equal(pathIntersectsAnyRect(rPinched.segments, pinched), false);
    assert.equal(pathIntersectsAnyRect(rPinched.segments, pinched.map((c) => inflateRect(c, 2))), false);
    assert.equal(pathCutsEndpointInteriors(rPinched.segments, leftCard, rightCard, 2), false);
    for (const s of rPinched.segments) {
      assert.ok(Math.abs(s.x1 - s.x2) < 0.5 || Math.abs(s.y1 - s.y2) < 0.5, 'tight fallback segment must be orthogonal');
    }

    // Open-gap maze requiring multi-bend routing around walls with full pad=10 clearance
    const maze = [
      { x: 180, y: 220, w: 260, h: 64 },
      { x: 180, y: 412, w: 260, h: 64 },
      { x: 460, y: 290, w: 260, h: 116 }
    ];
    const rMaze = routeOrthogonalAvoidingObstacles({ fromRect: leftCard, toRect: rightCard, obstacles: maze, preferredPath: badPref, pad: 10 });
    assert.equal(pathIntersectsAnyRect(rMaze.segments, maze.map((c) => inflateRect(c, 10))), false);
    assert.equal(pathCutsEndpointInteriors(rMaze.segments, leftCard, rightCard, 2), false);
    for (const s of rMaze.segments) {
      assert.ok(Math.abs(s.x1 - s.x2) < 0.5 || Math.abs(s.y1 - s.y2) < 0.5, 'maze segment must be orthogonal');
    }
  });

  it('expands all 6 online workers (up to 8 child services each) with airy gaps, 0 collisions, and opt-out collapse', () => {
    const layoutCode = fs.readFileSync(path.resolve('public/topology-layout.js'), 'utf8');
    const ctx = { window: {}, globalThis: {} };
    vm.runInNewContext(layoutCode, ctx);
    const {
      computeTieredLayout,
      computeChildSpineBundle,
      computePcbTrunkBundle,
      pathIntersectsRect
    } = ctx.globalThis.TunLinkTopoLayout;

    const workers = ['node-w1', 'node-w2', 'node-w3', 'node-w4', 'node-w5', 'node-w6'];
    const childCounts = {
      'node-mac': 6,
      'node-w1': 8,
      'node-w2': 6,
      'node-w3': 4,
      'node-w4': 5,
      'node-w5': 4,
      'node-w6': 7
    };
    const layout = computeTieredLayout({
      hubId: 'hub-router',
      brainNodeId: 'node-mac',
      onlineMachines: ['node-mac', ...workers],
      offlineMachines: ['node-off1'],
      childCountsByNode: childCounts,
      hasWorld: true,
      hasAlliance: true,
      hasGroup: true,
      hasCloud: true
    });

    // Adjacent worker expanded child grids must have >= 48px horizontal clearance
    const childMaxX = (id) => Math.max(...layout.childGrid[id].map((p) => p.x + 138));
    const childMinX = (id) => Math.min(...layout.childGrid[id].map((p) => p.x));
    for (let i = 0; i < workers.length - 1; i++) {
      const gap = childMinX(workers[i + 1]) - childMaxX(workers[i]);
      assert.ok(gap >= 48, `gap between ${workers[i]} and ${workers[i + 1]} child grids must be >= 48px, got ${gap}`);
    }

    // 8-child spine (4 rows x 2 cols) has 0 collisions and unique spineX
    const w1Rect = { ...layout.positions['node-w1'], w: 216, h: 96 };
    const w1Children = layout.childGrid['node-w1'].map((p, idx) => ({ id: `w1-c${idx}`, rect: { x: p.x, y: p.y, w: 138, h: 56 } }));
    const w1Spine = computeChildSpineBundle({ parentRect: w1Rect, children: w1Children, spineStep: 6, radius: 8 });
    assert.equal(w1Spine.size, 8);
    const seenX = new Set();
    for (const ch of w1Children) {
      const wire = w1Spine.get(ch.id);
      assert.ok(!seenX.has(wire.spineX));
      seenX.add(wire.spineX);
      assert.equal(pathIntersectsRect(wire.segments, w1Rect), false);
      for (const card of w1Children) {
        assert.equal(pathIntersectsRect(wire.segments, card.rect), false);
      }
    }

    // PCB trunk for 6 workers with 6 expanded Brain child cards: busY gap >= 10px & 0 collisions
    const brainRect = { ...layout.positions['node-mac'], w: 216, h: 96 };
    const hubRect = { ...layout.positions['hub-router'], w: 216, h: 96 };
    const cloudRect = { ...layout.positions['cloud-pool'], w: 216, h: 96 };
    const brainChildren = layout.childGrid['node-mac'].map((p, idx) => ({ x: p.x, y: p.y, w: 138, h: 56 }));
    const targets = workers.map((id) => ({ id, rect: { ...layout.positions[id], w: 216, h: 96 } }));
    const trunk = computePcbTrunkBundle({
      sourceRect: brainRect,
      sourceChildBounds: layout.brainChildBounds,
      targets,
      busTopY: layout.busLanes.busTopY,
      laneStep: 11,
      radius: 8
    });
    const busYs = [...trunk.values()].map((v) => v.busY).sort((a, b) => a - b);
    for (let i = 1; i < busYs.length; i++) {
      assert.ok(busYs[i] - busYs[i - 1] >= 10, `busY gap ${busYs[i] - busYs[i - 1]} must be >= 10px`);
    }
    for (const t of targets) {
      const wire = trunk.get(t.id);
      for (const obs of [hubRect, cloudRect, ...brainChildren]) {
        assert.equal(pathIntersectsRect(wire.segments, obs), false);
      }
      for (const other of targets) {
        if (other.id === t.id) continue;
        assert.equal(pathIntersectsRect(wire.segments, other.rect), false);
      }
    }

    // Confirm public/topology-flow.js uses opt-out collapsedNodes (expanded by default)
    const flowCode = fs.readFileSync(path.resolve('public/topology-flow.js'), 'utf8');
    assert.ok(flowCode.includes('collapsedNodes: new Set()'));
    assert.equal(flowCode.includes('expandedNodes'), false);
  });
});
