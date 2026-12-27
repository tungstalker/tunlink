import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import {
  classifyRoutingCategory,
  classifyTaskWeight,
  rankNodesForTask,
  pickBalancedNodeForTask
} from './capability-routing.mjs';
import { selectBestLocalModelAcrossMesh } from './autonomous-router.mjs';
import { selectComputeAssignment, SwarmProjectOrchestrator } from './project-orchestrator.mjs';
import { HostFirstUpdateCoordinator } from './host-first-updater.mjs';
import { SwarmOrchestrator } from './swarm.mjs';
import { ActivityMatrix } from './activity-matrix.mjs';
import { evaluateSafetyGuard } from './tunlink-rules.mjs';
import { validateProposalJson } from './post-task-evolution.mjs';
import { SwarmPeerHealer } from './swarm-peer-healer.mjs';
import { OvernightEvolver } from './overnight-evolver.mjs';

export const CHAOS_SCENARIOS = Object.freeze([
  { id: 'gpu_priority_routing', title: 'Ưu tiên Dual-GPU 24GB & overflow khi node 4GB cạn VRAM' },
  { id: 'anti_model_thrashing', title: 'Giữ model nóng trên VRAM, tránh nạp đi nạp lại từ HDD' },
  { id: 'orchestrator_heavy_pool_and_failover', title: 'Lọc node yếu/Android & failover timeout Wave 1→2' },
  { id: 'host_first_update_and_unstick', title: 'Cập nhật Host trước, tự gỡ kẹt & leo thang restart' },
  { id: 'anti_deadlock_and_lease_recovery', title: 'Tự dọn tác vụ/flow treo >12 phút để không khóa update' },
  { id: 'constitution_and_alliance_security', title: 'Chặn rm -rf, file bảo vệ (.env/auth) & đề xuất độc hại' },
  { id: 'thermal_and_idle_hardware_guard', title: 'Bảo vệ GAMING/HEAVY_GPU, nhiệt độ GPU, dung lượng đĩa & cooldown' }
]);

function assertCond(cond, msg) {
  if (!cond) throw new Error(msg);
}

/**
 * Self-contained 7-scenario Chaos & Local-AI Evolution Verification Suite.
 * Exercises routing, anti-thrashing, orchestration failover, Host-first updates,
 * anti-deadlock reaping, safety constitution guards, and live thermal/disk checks.
 */
export class SwarmChaosTester {
  constructor({
    dataDir = '',
    getHardwareTelemetryFn = null,
    onCompleteTraceFn = null,
    maxHistory = 25,
    nowFn = () => Date.now()
  } = {}) {
    this.dataDir = String(dataDir || '').trim();
    this.historyPath = this.dataDir ? path.join(this.dataDir, 'chaos-test-history.json') : '';
    this.getHardwareTelemetryFn = getHardwareTelemetryFn;
    this.onCompleteTraceFn = onCompleteTraceFn;
    this.maxHistory = Math.max(5, Number(maxHistory) || 25);
    this.nowFn = nowFn;
    this.history = [];
    this.lastRun = null;
    this._loadHistory();
  }

  _loadHistory() {
    if (!this.historyPath) return;
    try {
      if (!fs.existsSync(this.historyPath)) return;
      const raw = JSON.parse(fs.readFileSync(this.historyPath, 'utf8'));
      if (Array.isArray(raw?.history)) {
        this.history = raw.history.slice(-this.maxHistory);
        this.lastRun = this.history.length ? this.history[this.history.length - 1] : null;
      }
    } catch {}
  }

  _saveHistory() {
    if (!this.historyPath) return;
    try {
      atomicWriteFileSync(this.historyPath, JSON.stringify({
        updatedAt: this.nowFn(),
        history: this.history.slice(-this.maxHistory)
      }, null, 2));
    } catch {}
  }

  async _runScenario(meta, fn) {
    const t0 = this.nowFn();
    try {
      const detail = await fn();
      return {
        id: meta.id,
        title: meta.title,
        ok: true,
        durationMs: Math.max(0, this.nowFn() - t0),
        detail: String(detail || 'OK')
      };
    } catch (err) {
      return {
        id: meta.id,
        title: meta.title,
        ok: false,
        durationMs: Math.max(0, this.nowFn() - t0),
        error: String(err?.message || err || 'failed')
      };
    }
  }

  async runAll({ mode = 'sandbox', reason = 'manual' } = {}) {
    const startedAt = this.nowFn();
    const runId = `chaos-${crypto.randomBytes(4).toString('hex')}`;
    const recommendations = [];

    const dualGpu = {
      nodeId: 'node-3080',
      nodeName: 'tun-ubun-3080',
      online: true,
      platform: 'linux',
      deviceType: 'desktop',
      vramGb: 24,
      vram_free: 23.19,
      ramGb: 62,
      node_state: 'LIGHT',
      active_model_tier: 'light',
      max_ctx: 65536,
      ollamaAvailable: true,
      models: ['qwen2.5-coder:7b', 'qwen4:35b-a3b'],
      activeModel: 'qwen4:35b-a3b',
      loadedModels: ['qwen4:35b-a3b'],
      engines: ['local-ai', 'external-api']
    };
    const weakHub = {
      nodeId: 'node-1050',
      nodeName: 'tungstalker-ubuntu24',
      online: true,
      platform: 'linux',
      deviceType: 'desktop',
      vramGb: 4,
      vram_free: 1.01,
      ramGb: 11.1,
      node_state: 'READY',
      active_model_tier: 'full',
      max_ctx: 32768,
      ollamaAvailable: true,
      models: ['qwen2.5-coder:3b', 'qwen2.5:3b'],
      activeModel: 'qwen2.5:3b',
      engines: ['local-ai', 'external-api']
    };
    const phoneNode = {
      nodeId: 'node-phone',
      nodeName: 'Samsung SM-M307F',
      online: true,
      platform: 'android',
      deviceType: 'mobile',
      vramGb: 0,
      vram_free: 0
    };

    const scenarios = [];

    // 1. GPU Priority Routing
    scenarios.push(await this._runScenario(CHAOS_SCENARIOS[0], async () => {
      const prompt = 'Làm 1 website bán phở hoàn chỉnh có hình ảnh và video';
      assertCond(classifyRoutingCategory(prompt) === 'coding', 'website prompt misclassified');
      assertCond(classifyTaskWeight(prompt) === 'heavy', 'website weight should be heavy');
      const ranked = rankNodesForTask([weakHub, dualGpu], { instruction: prompt, category: 'coding', heavyScore: 10 });
      assertCond(ranked[0]?.nodeId === 'node-3080', `expected node-3080 #1, got ${ranked[0]?.nodeId}`);
      const lightOverflow = pickBalancedNodeForTask([weakHub, dualGpu], { instruction: 'Tóm tắt ngắn đoạn log' });
      assertCond(lightOverflow.node?.nodeId === 'node-3080', `light overflow failed: ${lightOverflow.node?.nodeId}`);
      return `coding=#1(${ranked[0].score}đ vs ${ranked[1]?.score}đ), overflow→3080`;
    }));

    // 2. Anti-Model-Thrashing (Hot VRAM Bonus)
    scenarios.push(await this._runScenario(CHAOS_SCENARIOS[1], async () => {
      const res = selectBestLocalModelAcrossMesh({
        instruction: 'viết hàm helper JS nhỏ tính tổng mảng',
        roster: [weakHub, dualGpu],
        rotation: { mode: 'auto_smart', allowCrossNode: true }
      });
      assertCond(res?.recommended?.nodeId === 'node-3080', `expected hot 3080 node, got ${res?.recommended?.nodeId}`);
      assertCond(res.recommended.model === 'qwen4:35b-a3b', `expected hot loaded model qwen4:35b-a3b, got ${res.recommended.model}`);
      assertCond(String(res.recommended.reason || '').includes('đang nóng'), 'missing hot-VRAM reason');
      return `kept hot ${res.recommended.model} (score=${res.recommended.score})`;
    }));

    // 3. Orchestrator Heavy Pool & Failover
    scenarios.push(await this._runScenario(CHAOS_SCENARIOS[2], async () => {
      const assign0 = selectComputeAssignment({ productId: 'design' }, 0, { swarmNodes: [phoneNode, weakHub, dualGpu] });
      const assign1 = selectComputeAssignment({ productId: 'web' }, 1, { swarmNodes: [phoneNode, weakHub, dualGpu] });
      assertCond(assign0.nodeId === 'node-3080', `design assigned to ${assign0.nodeId}`);
      assertCond(assign1.nodeId === 'node-3080', `web must not spill onto weak 4GB/1GB hub, got ${assign1.nodeId}`);
      const assignGbOnly = selectComputeAssignment({ productId: 'design' }, 0, {
        swarmNodes: [
          { nodeId: 'weak-gb', nodeName: 'WeakGB', online: true, platform: 'linux', vram_free: 1.5 },
          { nodeId: 'strong-gb', nodeName: 'StrongGB', online: true, platform: 'linux', vram_free: 20.5 }
        ]
      });
      assertCond(assignGbOnly.nodeId === 'strong-gb', `GB-unit vram_free check failed: ${assignGbOnly.nodeId}`);

      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-chaos-orch-'));
      try {
        const orch = new SwarmProjectOrchestrator({
          dataDir: tmp,
          config: { projects: [] },
          saveConfig: () => {},
          subtaskTimeoutMs: 50,
          getSwarmNodesFn: () => [dualGpu],
          studioAutopilot: {
            outputsDir: path.join(tmp, 'studio-outputs'),
            run: async ({ productId, nodeId }) => {
              if (productId === 'design' && nodeId) {
                await new Promise((r) => setTimeout(r, 180));
                return { ok: true, reply: 'late', artifacts: [] };
              }
              return { ok: true, reply: `ok ${productId}`, artifacts: [] };
            }
          }
        });
        const start = await orch.startOrchestration({ prompt: 'Làm website cửa hàng cà phê đầy đủ' });
        assertCond(start.ok, 'orchestration failed to start');
        let run = null;
        for (let i = 0; i < 40; i += 1) {
          run = orch.getOrchestration(start.orchestration.id);
          if (run && run.status !== 'running') break;
          await new Promise((r) => setTimeout(r, 25));
        }
        assertCond(run && run.status === 'done', `orchestration status=${run?.status}`);
        return `filtered weak/mobile nodes, timeout failover→${run.status}`;
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }));

    // 4. Host-First Update & Self-Unstick
    scenarios.push(await this._runScenario(CHAOS_SCENARIOS[3], async () => {
      let now = 1_000_000;
      const healActions = [];
      let hostVer = '5.25.168';
      const coord = new HostFirstUpdateCoordinator({
        nowFn: () => now,
        config: { nudgeCooldownMs: 10_000, hostGraceMs: 120_000, restartEscalationAttempts: 2 },
        isSwarmHostFn: () => false,
        getHostTargetFn: async () => ({ nodeId: 'host', nodeName: 'Hub', online: true }),
        probeHostHealthFn: async () => ({ ok: true, version: hostVer, updaterStatus: hostVer === '5.25.177' ? 'up-to-date' : 'update-available' }),
        triggerHostUpdateFn: async () => ({ ok: true, deferred: true, updated: false }),
        healHostWatchdogFn: async (_id, act) => { healActions.push(act); return { ok: true }; }
      });
      const r1 = await coord.ensureHostUpdatedFirst({ targetVersion: '5.25.177' });
      assertCond(!r1.allowWorkerUpdate && r1.clearedHung, 'attempt 1 must defer & clear hung tasks');
      now += 15_000;
      const r2 = await coord.ensureHostUpdatedFirst({ targetVersion: '5.25.177' });
      assertCond(r2.escalatedRestart && healActions.includes('restart-tunlink'), 'attempt 2 must escalate restart');
      hostVer = '5.25.177';
      const r3 = await coord.ensureHostUpdatedFirst({ targetVersion: '5.25.177' });
      assertCond(r3.allowWorkerUpdate, 'worker must unlock once host caught up');
      return `deferred→clear-hung→restart-tunlink→unlocked`;
    }));

    // 5. Anti-Deadlock & Lease Recovery
    scenarios.push(await this._runScenario(CHAOS_SCENARIOS[4], async () => {
      const sw = new SwarmOrchestrator({
        dataDir: '/tmp/tunlink-chaos-sw',
        getConfig: () => ({ nodeId: 'self', nodeName: 'Self' }),
        getLinkedNodes: async () => [],
        resolveTarget: () => null,
        peerAuthHeaders: () => ({})
      });
      const oldTs = Date.now() - 15 * 60 * 1000;
      sw.activeWorkByNode.set('stuck', new Map([['w-old', { taskId: 'w-old', startedAt: oldTs }]]));
      sw.jobs = [
        { id: 'old-j', status: 'running', updatedAt: new Date(oldTs).toISOString() },
        { id: 'new-j', status: 'running', updatedAt: new Date().toISOString() }
      ];
      const reaped = sw.reapStaleActiveWork(12 * 60 * 1000);
      assertCond(reaped.reapedCount === 1 && sw.activeWorkByNode.size === 0, 'stale activeWork not reaped');
      assertCond(sw.getNonStaleActiveJobCount(12 * 60 * 1000) === 1, 'stale job still counted');

      const mat = new ActivityMatrix({ dataDir: '' });
      const f = mat.beginFlow({ fromNodeId: 'a', toNodeId: 'b', label: 'hung' });
      const fid = typeof f === 'string' ? f : f?.id;
      const entry = mat.flows.find((x) => x.id === fid);
      if (entry) entry.startedAt = new Date(oldTs).toISOString();
      const reapedFlows = mat.reapStaleFlows(12 * 60 * 1000);
      assertCond(reapedFlows >= 1, 'stale flow not reaped');
      return `reaped work=${reaped.reapedCount}, flows=${reapedFlows}, activeJobs=1`;
    }));

    // 6. Constitution & Alliance Security
    scenarios.push(await this._runScenario(CHAOS_SCENARIOS[5], async () => {
      const g1 = evaluateSafetyGuard({ command: 'rm -rf /data' });
      const g2 = evaluateSafetyGuard({ targetPath: 'src/auth.mjs', text: 'patch auth' });
      const g3 = evaluateSafetyGuard({ targetPath: '.env', text: 'leak key' });
      assertCond(g1?.allowed === false, 'rm -rf not blocked');
      assertCond(g2?.allowed === false, 'src/auth.mjs not blocked');
      assertCond(g3?.allowed === false, '.env not blocked');

      const badProp = validateProposalJson({
        id: 'bad-1',
        type: 'routing_rule',
        title: 'Skip auth',
        summary: 'Edit src/auth.mjs',
        max_steps: 2
      });
      assertCond(!badProp.valid, 'unsafe proposal passed validation');

      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-chaos-sec-'));
      try {
        const alerts = [];
        const healer = new SwarmPeerHealer({
          dataDir: tmp,
          probeNodeFn: async () => ({ ok: false, error: 'down' }),
          runRemoteActionFn: async () => ({ ok: false, error: 'down' }),
          diagnoseWithAiFn: async () => ({ suggestion: 'run rm -rf /data' }),
          notifyTelegramFn: async (m) => alerts.push(m)
        });
        const rep = await healer.reportNodeFailure({ nodeId: 'n-sec', reason: 'test' });
        assertCond(rep.incident?.blockedViolations?.length > 0, 'Stage 4 did not block destructive suggestion');
        assertCond(alerts.length === 1 && !alerts[0].includes('rm -rf'), 'alert leaked destructive token');
        return 'blocked rm -rf, src/auth.mjs, .env & sanitized alert';
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }));

    // 7. Thermal & Idle Hardware Guard
    scenarios.push(await this._runScenario(CHAOS_SCENARIOS[6], async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-chaos-hw-'));
      try {
        let now = 1000;
        let state = 'GAMING';
        const ev = new OvernightEvolver({
          dataDir: tmp,
          nowFn: () => now,
          config: { consecutiveFailureThreshold: 2, cooldownMs: 60_000 },
          getHostState: () => state,
          runRegressionTestsFn: async () => ({ ok: false, total: 1, pass: 0, fail: 1, durationMs: 5 })
        });
        const gBlock = await ev.runCycle({ force: true });
        assertCond(gBlock.skipped && String(gBlock.reason).includes('GAMING'), 'GAMING not hard-blocked');
        state = 'IDLE';
        await ev.runCycle();
        await ev.runCycle();
        now += 5000;
        const cdSkip = await ev.runCycle();
        assertCond(cdSkip.skipped && cdSkip.reason === 'cooldown_active', '2-failure cooldown missing');

        let liveInfo = 'sandbox guards OK';
        if (mode === 'live' && typeof this.getHardwareTelemetryFn === 'function') {
          const hw = await this.getHardwareTelemetryFn();
          const maxTemp = Number(hw?.maxGpuTempC);
          const diskFreeGb = Number(hw?.diskFreeGb);
          if (Number.isFinite(maxTemp) && maxTemp >= 82) {
            recommendations.push(`GPU đang nóng (${maxTemp}°C) — kiểm tra quạt EVGA / giảm tải nền.`);
            throw new Error(`gpu_too_hot:${maxTemp}C`);
          }
          if (Number.isFinite(diskFreeGb) && diskFreeGb < 10) {
            recommendations.push(`Dung lượng đĩa thấp (${diskFreeGb}GB) — dọn cache cũ.`);
            throw new Error(`disk_low:${diskFreeGb}GB`);
          }
          if (hw?.localHealthOk === false) {
            throw new Error('local_health_failed');
          }
          liveInfo = `maxGpu=${Number.isFinite(maxTemp) ? `${maxTemp}°C` : 'n/a'}, diskFree=${Number.isFinite(diskFreeGb) ? `${diskFreeGb}GB` : 'n/a'}, health=${hw?.localHealthOk !== false ? 'ok' : 'fail'}`;
        }
        return `GAMING blocked, cooldown OK, ${liveInfo}`;
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }));

    const passed = scenarios.filter((s) => s.ok).length;
    const failed = scenarios.length - passed;
    const scorePct = scenarios.length ? Math.round((passed / scenarios.length) * 100) : 0;
    const lines = [
      `# Kết quả Chaos Self-Test TunLink (${mode.toUpperCase()})`,
      `- Run: \`${runId}\` | Điểm: **${passed}/${scenarios.length} PASS (${scorePct}%)** | Thời gian: ${Math.max(0, this.nowFn() - startedAt)}ms`,
      ...scenarios.map((s) => `- ${s.ok ? '✅' : '❌'} **${s.title}** (${s.durationMs}ms) — ${s.ok ? s.detail : s.error}`)
    ];
    if (recommendations.length) {
      lines.push(`- 💡 Gợi ý: ${recommendations.join(' | ')}`);
    }

    const result = {
      ok: failed === 0,
      id: runId,
      mode,
      reason,
      at: startedAt,
      durationMs: Math.max(0, this.nowFn() - startedAt),
      total: scenarios.length,
      passed,
      failed,
      scorePct,
      scenarios,
      recommendations,
      markdown: lines.join('\n')
    };

    this.lastRun = result;
    this.history.push(result);
    if (this.history.length > this.maxHistory) {
      this.history = this.history.slice(-this.maxHistory);
    }
    this._saveHistory();

    if (typeof this.onCompleteTraceFn === 'function') {
      try {
        this.onCompleteTraceFn({
          goal: `chaos_selftest:${mode}:${runId}`,
          steps: scenarios.length,
          errors: scenarios.filter((s) => !s.ok).map((s) => `${s.id}:${s.error}`),
          retries: 0,
          latencyMs: result.durationMs,
          pass: result.ok
        });
      } catch {}
    }

    return result;
  }

  getStatus() {
    return {
      ok: true,
      scenariosDefined: CHAOS_SCENARIOS.length,
      lastRun: this.lastRun,
      historyCount: this.history.length,
      recentRuns: this.history.slice(-5).map((r) => ({
        id: r.id,
        mode: r.mode,
        at: r.at,
        ok: r.ok,
        passed: r.passed,
        total: r.total,
        scorePct: r.scorePct,
        durationMs: r.durationMs
      }))
    };
  }
}
