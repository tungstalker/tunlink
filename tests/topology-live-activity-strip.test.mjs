import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { ActivityMatrix, inferFlowSourceType } from '../src/activity-matrix.mjs';
import { normalizeTopologyEdge, buildCanonicalTopologyPayload } from '../src/routing/index.mjs';
import { DailyTaskManager } from '../src/daily-tasks.mjs';

function loadHelpers() {
  const code = fs.readFileSync(path.resolve('public/topology-helpers.js'), 'utf8');
  const ctx = { window: {}, globalThis: {} };
  vm.runInNewContext(code, ctx);
  return ctx.globalThis.TunLinkTopoHelpers;
}

describe('Live Activity Strip & Topology/Matrix Flow Sync', () => {
  it('infers and preserves sourceType and taskLabel in ActivityMatrix and canonical edges', () => {
    assert.equal(inferFlowSourceType({ source: 'daily_task', actionLabel: 'Run audit' }), 'daily_task');
    assert.equal(inferFlowSourceType({ actionLabel: 'Overnight Evolver cycle' }), 'evolution');
    assert.equal(inferFlowSourceType({ actionLabel: 'Kiểm tra kênh API' }), 'probe');
    assert.equal(inferFlowSourceType({ actionLabel: 'Hỏi đáp nhanh' }), 'chat_ai');

    const matrix = new ActivityMatrix({ getConfig: () => ({ nodeId: 'n1', nodeName: 'Host' }) });
    const fid = matrix.beginFlow({
      fromNodeId: 'n1',
      fromNodeName: 'Host',
      toNodeId: 'n2',
      toNodeName: 'Tungs-Mac-Mini.local',
      actionLabel: 'Audit Repo',
      sourceType: 'daily_task',
      taskLabel: 'Audit TunLink',
      engine: 'splash',
      model: 'Qwen4-35B'
    });
    const flow = matrix.flows.find((f) => f.id === fid);
    assert.equal(flow.sourceType, 'daily_task');
    assert.equal(flow.taskLabel, 'Audit TunLink');

    const edge = normalizeTopologyEdge(flow, { orchestratorNodeId: 'n1' });
    assert.equal(edge.sourceType, 'daily_task');
    assert.equal(edge.source_type, 'daily_task');
    assert.equal(edge.taskLabel, 'Audit TunLink');
    assert.equal(edge.fromNodeName, 'Host');
    assert.equal(edge.toNodeName, 'Tungs-Mac-Mini.local');
    assert.equal(edge.model, 'Qwen4-35B');

    const payload = buildCanonicalTopologyPayload({
      nodes: [{ nodeId: 'n1', nodeName: 'Host' }, { nodeId: 'n2', nodeName: 'Tungs-Mac-Mini.local' }],
      flows: [flow],
      orchestratorNodeId: 'n1'
    });
    const active = payload.edges.filter((e) => e.active);
    assert.equal(active.length, 1);
    assert.equal(active[0].sourceType, 'daily_task');
    assert.equal(active[0].taskLabel, 'Audit TunLink');
  });

  it('extractCanonicalLiveFlows merges flows and activeEdges without duplicates and formats distinct badges', () => {
    const helpers = loadHelpers();
    const now = Date.now();
    const mat = {
      nodes: [
        { nodeId: 'n1', nodeName: 'TunU3080' },
        { nodeId: 'n2', nodeName: 'Tungs-Mac-Mini.local' },
        { nodeId: 'n3', nodeName: 'Quangs-Mac-Mini.local' }
      ],
      flows: [
        {
          id: 'flow-1',
          sourceType: 'daily_task',
          taskLabel: 'Daily Audit',
          fromNodeId: 'n1',
          toNodeId: 'n2',
          model: 'Qwen4-35B',
          status: 'running',
          startedAt: new Date(now - 5000).toISOString()
        }
      ],
      activeEdges: [
        // duplicate of flow-1
        {
          id: 'flow-1',
          source_id: 'n1',
          target_id: 'n2',
          sourceType: 'daily_task',
          task_label: 'Daily Audit',
          status: 'running',
          active: true
        },
        // extra live edge missing from flows[]
        {
          id: 'job:j2:n1->n3',
          source_id: 'n1',
          target_id: 'n3',
          sourceType: 'chat_ai',
          task_label: 'Explain architecture',
          model_id: 'Qwen4-35B-Abliterated',
          status: 'running',
          active: true,
          started_at: new Date(now - 2000).toISOString()
        }
      ]
    };

    const live = helpers.extractCanonicalLiveFlows(mat, { nowMs: now });
    assert.equal(live.length, 2);
    assert.equal(live[0].sourceType, 'chat_ai');
    assert.equal(live[0].toNodeName, 'Quangs-Mac-Mini.local');
    assert.equal(live[1].sourceType, 'daily_task');
    assert.equal(live[1].toNodeName, 'Tungs-Mac-Mini.local');

    assert.equal(helpers.formatSourceTypeBadge('daily_task').label, 'Daily Task');
    assert.equal(helpers.formatSourceTypeBadge('daily_task').cls, 'is-daily');
    assert.equal(helpers.formatSourceTypeBadge('chat_ai').label, 'Chat AI');
    assert.equal(helpers.formatSourceTypeBadge('chat_ai').cls, 'is-chat');
    assert.equal(helpers.formatSourceTypeBadge('evolution').cls, 'is-evolve');
  });

  it('DailyTaskManager records matrix flow with sourceType for project_self_heal and ends it on completion', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-dt-strip-'));
    try {
      const matrix = new ActivityMatrix({ getConfig: () => ({ nodeId: 'n1', nodeName: 'Host' }) });
      let sawRunning = null;
      const mgr = new DailyTaskManager({
        storagePath: path.join(dir, 'daily-tasks.json'),
        getConfig: () => ({ nodeId: 'n1', nodeName: 'Host' }),
        matrix,
        projectSelfHealer: {
          async runSelfHealForProject() {
            sawRunning = matrix.flows.find((f) => f.status === 'running');
            return { ok: true, skipped: true, reason: 'NO_ACTIONABLE_ISSUES' };
          }
        }
      });
      const task = mgr.saveTask({
        title: 'Heal Demo',
        prompt: 'Check demo',
        scope: 'project',
        projectId: 'demo',
        projectName: 'Demo',
        projectPath: dir,
        systemAction: 'project_self_heal'
      });
      await mgr.executeTask(task, { triggerType: 'manual' });
      assert.ok(sawRunning, 'Expected active matrix flow while project_self_heal runs');
      assert.equal(sawRunning.sourceType, 'daily_task');
      assert.equal(sawRunning.taskLabel, 'Heal Demo');
      assert.equal(sawRunning.status, 'done');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('places #topo-live-strip outside zoomed #topo-viewport and preserves v5.25.400 GPU optimizations', () => {
    const html = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
    const css = fs.readFileSync(path.resolve('public/topology-flow.css'), 'utf8');
    const js = fs.readFileSync(path.resolve('public/topology-flow.js'), 'utf8');
    const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');

    const stripIdx = html.indexOf('id="topo-live-strip"');
    const vpIdx = html.indexOf('id="topo-viewport"');
    assert.ok(stripIdx > 0 && vpIdx > 0 && stripIdx < vpIdx, '#topo-live-strip must sit above/outside #topo-viewport');
    assert.match(html, /Cụm đang rảnh — chưa có Chat AI hay Daily Task nào đang chạy/);

    assert.equal(/backdrop-filter/i.test(css), false);
    assert.equal(/drop-shadow/i.test(css), false);
    assert.equal(/feGaussianBlur/i.test(css), false);
    assert.match(css, /\.topo-node-live-badge/);
    assert.match(css, /\.topo-strip-chip\.is-daily/);
    assert.match(css, /\.topo-strip-chip\.is-chat/);

    assert.match(js, /renderLiveActivityStrip/);
    assert.match(js, /extractCanonicalLiveFlows/);
    assert.match(js, /topo-node-live-badge/);
    assert.match(js, /data-topo-strip-target/);
    assert.match(appJs, /extractCanonicalLiveFlows/);
    assert.match(appJs, /formatSourceTypeBadge/);
  });
});

import { buildNodeAiServices } from '../src/activity-matrix.mjs';

describe('Topology non-flicker DOM reuse, electric pulse visibility & Mac Mini Splash wire', () => {
  it('marks Quangs-Mac-Mini Splash service active (BUSY) when splash or matching 35B model flow runs', () => {
    const macNode = {
      nodeId: 'node-mac-19eccb934e',
      nodeName: 'Quangs-Mac-Mini.local',
      online: true,
      platform: 'darwin',
      detected_engines: [
        {
          type: 'splash',
          installed: true,
          running: true,
          port: 8000,
          active_models: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'],
          max_concurrency: 4,
          active_requests: 0
        }
      ]
    };
    const svcsSplash = buildNodeAiServices(macNode, {
      activeFlows: [{
        status: 'running',
        fromNodeId: 'node-9888bc6c',
        toNodeId: 'node-mac-19eccb934e',
        engine: 'splash',
        model: 'Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'
      }]
    });
    const sp1 = svcsSplash.find((s) => s.id === 'splash-ai');
    assert.ok(sp1, 'splash-ai service must be present');
    assert.equal(sp1.status, 'active');
    assert.equal(sp1.active, true);
    assert.match(sp1.label, /BUSY/);

    const svcsReact = buildNodeAiServices(macNode, {
      activeFlows: [{
        status: 'running',
        fromNodeId: 'node-9888bc6c',
        toNodeId: 'node-mac-19eccb934e',
        engine: 'react-coder',
        model: 'self-heal'
      }]
    });
    const sp2 = svcsReact.find((s) => s.id === 'splash-ai');
    assert.equal(sp2.status, 'active');
    assert.equal(sp2.active, true);
  });

  it('reconciles Topology cards and SVG edges in-place (zero innerHTML wipe) and defines meta.key for Splash', () => {
    const topoJs = fs.readFileSync(path.resolve('public/topology-flow.js'), 'utf8');
    assert.equal(topoJs.includes("nodesLayer.innerHTML = ''"), false, 'must NOT wipe nodesLayer.innerHTML on every render');
    assert.equal(topoJs.includes("svgActive.innerHTML = ''"), false, 'must NOT wipe svgActive.innerHTML and reset electric dashoffset');
    assert.match(topoJs, /lastGoodRawNodes/);
    assert.match(topoJs, /splash:\s*\{\s*key:\s*'splash',\s*id:\s*'splash-ai'/);
    assert.match(topoJs, /isDetectedEngineLive/);
    assert.equal(topoJs.includes('entry.intersectionRatio > 0'), false, 'must NOT require intersectionRatio > 0 for tall Topology card');
  });
});
