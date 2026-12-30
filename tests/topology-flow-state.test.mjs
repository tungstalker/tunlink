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
      direction: 'outbound',
      task_id: 't1',
      task_label: 'Plan',
      engine: 'ollama',
      model_id: 'qwen2.5-coder:7b',
      started_at: new Date(now - 2000).toISOString(),
      elapsed_ms: 2000,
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
});
