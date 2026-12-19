import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';
import { isDestructiveCommand } from './studio-products.mjs';
import {
  detectHostVmCapabilities,
  listLocalVms,
  execInLocalVm
} from './vm-manager.mjs';

export const EVOLVE_WORKFLOW_TEMPLATES = [
  {
    id: 'vm-sandbox-evolve',
    icon: '🧪',
    title: 'VM Sandbox Verification & Evolve',
    description: 'Kiểm tra cú pháp/test/health an toàn bên trong máy ảo sandbox (tự fallback dry-run kèm hướng dẫn nếu chưa cài VM engine).',
    defaultCommand: 'node --version && ls -la && cat package.json | head -n 15'
  },
  {
    id: 'nas-knowledge-sync',
    icon: '🗄️',
    title: 'NAS Swarm Knowledge Sync',
    description: 'Gom tri thức chưng cất từ Swarm Escalation, learning signals & báo cáo tiến hóa rồi đồng bộ lên NAS Swarm (hoặc Local fallback).',
    defaultCommand: ''
  },
  {
    id: 'local-first-escalate-evolve',
    icon: '🧬',
    title: 'Local-First Self-Evolve Loop',
    description: 'Vòng lặp khép kín: Local AI đề xuất cải tiến → leo thang Web AI / Antigravity nếu kẹt → kiểm chứng VM sandbox → lưu bài học lên NAS.',
    defaultCommand: 'node --version'
  }
];

export class SwarmEvolveWorkflowManager {
  constructor({ dataDir = DATA_DIR, maxRuns = 50, vmOps = null } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.storePath = path.join(this.dataDir, 'swarm-evolve-runs.json');
    this.maxRuns = Math.max(10, Number(maxRuns) || 50);
    this.vmOps = {
      detectHostVmCapabilities: vmOps?.detectHostVmCapabilities || detectHostVmCapabilities,
      listLocalVms: vmOps?.listLocalVms || listLocalVms,
      execInLocalVm: vmOps?.execInLocalVm || execInLocalVm
    };
    this.runs = this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.storePath)) return [];
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      return Array.isArray(parsed?.runs) ? parsed.runs.slice(0, this.maxRuns) : [];
    } catch {
      return [];
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    const tmp = `${this.storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ runs: this.runs }, null, 2), 'utf8');
    fs.renameSync(tmp, this.storePath);
  }

  listTemplates() {
    return [...EVOLVE_WORKFLOW_TEMPLATES];
  }

  listRuns(limit = 20) {
    const cap = Math.max(1, Math.min(this.maxRuns, Number(limit) || 20));
    return this.runs.slice(0, cap);
  }

  async _pickNasTarget({ cloudHub, nasHost }) {
    const shares = nasHost && typeof nasHost.listShares === 'function'
      ? nasHost.listShares().filter((s) => s.enabled !== false && !s.readOnly && s.online !== false)
      : [];
    if (shares.length > 0) {
      return { kind: 'nas-share', shareId: shares[0].id, relPath: 'tunlink-evolution', autoAi: false };
    }
    if (cloudHub && typeof cloudHub.getPublicState === 'function') {
      const st = await cloudHub.getPublicState().catch(() => null);
      const drives = (st?.drives || []).filter((d) => d.enabled !== false && d.allowAiReadWrite !== false);
      if (drives.length > 0) {
        return { kind: 'nas-drive', driveId: drives[0].id, relPath: 'tunlink-evolution', autoAi: false };
      }
    }
    return { kind: 'local', projectId: 'default', relPath: 'exports/evolution', autoAi: false };
  }

  async _runVmSandboxStep({ vmName = '', command = '' }) {
    const safeCmd = String(command || 'node --version && ls -la').trim();
    if (isDestructiveCommand(safeCmd)) {
      return { ok: false, mode: 'blocked', error: `Lệnh VM bị chặn vì không an toàn: "${safeCmd}"` };
    }

    const caps = await this.vmOps.detectHostVmCapabilities().catch(() => ({ preferredEngine: 'none' }));
    const vms = await this.vmOps.listLocalVms({ dataDir: this.dataDir }).catch(() => []);
    const runningVms = (Array.isArray(vms) ? vms : []).filter((v) => String(v.status || v.state || '').toLowerCase() === 'running');
    const chosen = vmName
      ? runningVms.find((v) => v.name === vmName)
      : runningVms[0];

    if (chosen) {
      try {
        const execOut = await this.vmOps.execInLocalVm({
          name: chosen.name,
          engine: chosen.engine || caps.preferredEngine,
          command: safeCmd
        });
        return {
          ok: execOut?.ok !== false,
          mode: 'vm-exec',
          vmName: chosen.name,
          engine: chosen.engine || caps.preferredEngine,
          output: String(execOut?.stdout || execOut?.output || execOut?.stderr || '').slice(0, 2000)
        };
      } catch (err) {
        return {
          ok: false,
          mode: 'vm-exec-error',
          vmName: chosen.name,
          error: err?.message || 'VM exec failed'
        };
      }
    }

    return {
      ok: true,
      mode: 'local-fallback',
      vmCount: (Array.isArray(vms) ? vms : []).length,
      runningVmCount: 0,
      preferredEngine: caps?.preferredEngine || 'none',
      hint: 'Chưa có máy ảo sandbox đang chạy. Dùng /api/vms/install-engine & /api/vms/create để bật sandbox cô lập; hiện tại chuyển sang kiểm tra an toàn cục bộ.'
    };
  }

  async _runNasKnowledgeSync({ storageManager, swarmEscalation, projects, cloudHub, nasHost, extraNote = '' }) {
    const targetOverride = await this._pickNasTarget({ cloudHub, nasHost });
    const escStatus = swarmEscalation && typeof swarmEscalation.getStatus === 'function'
      ? swarmEscalation.getStatus()
      : { totalRuns: 0, distilledCount: 0, byTier: {} };
    const escHistory = swarmEscalation && typeof swarmEscalation.getHistory === 'function'
      ? swarmEscalation.getHistory(20)
      : [];

    const mdLines = [
      '# TunLink Swarm Evolution Knowledge Snapshot',
      `Generated: ${new Date().toISOString()}`,
      `Target: ${targetOverride.kind} (${targetOverride.relPath})`,
      `Total Escalation Runs: ${escStatus.totalRuns} | Distilled: ${escStatus.distilledCount}`,
      `By Tier: ${JSON.stringify(escStatus.byTier || {})}`,
      ''
    ];
    if (extraNote) {
      mdLines.push('## Latest Evolution Note', extraNote, '');
    }
    if (escHistory.length > 0) {
      mdLines.push('## Recent Distilled Lessons');
      for (const h of escHistory.slice(0, 12)) {
        mdLines.push(`- [${h.resolvedTier}] ${String(h.prompt || '').slice(0, 100)} → ${h.ok ? 'OK' : 'ERR'}`);
      }
    }

    if (!storageManager || typeof storageManager.saveFile !== 'function') {
      return { ok: true, mode: 'dry-sync', target: targetOverride, savedLocation: '(no storage manager)' };
    }

    const saved = await storageManager.saveFile({
      projectId: 'default',
      productId: 'admin',
      role: 'export',
      filename: 'swarm_evolution_snapshot.md',
      mimeType: 'text/markdown',
      prompt: 'swarm evolution knowledge snapshot report',
      contentText: mdLines.join('\n'),
      targetOverride,
      namingOverride: { mode: 'sequence', padWidth: 4, prefix: 'evolve_' },
      projects: projects || [],
      cloudHub,
      nasHost
    });

    return {
      ok: true,
      mode: targetOverride.kind,
      filename: saved.filename,
      savedLocation: saved.savedLocation,
      fileId: saved.id
    };
  }

  async runWorkflow({
    workflowId = 'local-first-escalate-evolve',
    goal = '',
    vmName = '',
    command = '',
    projects = [],
    storageManager = null,
    swarmEscalation = null,
    callLocalAiFn = null,
    askWebAiFn = null,
    callAntigravityFn = null,
    memoryManager = null,
    cloudHub = null,
    nasHost = null,
    notifyAntigravityFn = null
  } = {}) {
    const cleanId = String(workflowId || 'local-first-escalate-evolve').trim();
    const run = {
      id: `evwf-${crypto.randomBytes(5).toString('hex')}`,
      workflowId: cleanId,
      goal: String(goal || '').slice(0, 500),
      status: 'running',
      steps: [],
      startedAt: new Date().toISOString(),
      finishedAt: null,
      summary: '',
      error: ''
    };

    try {
      if (cleanId === 'vm-sandbox-evolve') {
        const vmRes = await this._runVmSandboxStep({ vmName, command });
        run.steps.push({ name: 'vm-sandbox-check', ...vmRes });
        run.status = vmRes.ok ? 'done' : 'error';
        run.summary = vmRes.mode === 'vm-exec'
          ? `Đã chạy kiểm thử trên VM "${vmRes.vmName}" (${vmRes.engine}).`
          : (vmRes.hint || vmRes.error || 'Hoàn tất kiểm tra VM sandbox.');
        if (!vmRes.ok) run.error = vmRes.error || 'VM sandbox step failed';
      } else if (cleanId === 'nas-knowledge-sync') {
        const nasRes = await this._runNasKnowledgeSync({
          storageManager,
          swarmEscalation,
          projects,
          cloudHub,
          nasHost,
          extraNote: goal
        });
        run.steps.push({ name: 'nas-knowledge-sync', ...nasRes });
        run.status = nasRes.ok ? 'done' : 'error';
        run.summary = `Đã đồng bộ tri thức Swarm (${nasRes.mode}) → ${nasRes.savedLocation}`;
      } else if (cleanId === 'local-first-escalate-evolve') {
        const evolveGoal = String(goal || '').trim()
          || 'Đề xuất 1 cải tiến nhỏ, an toàn và có thể kiểm thử ngay cho TunLink Swarm.';
        let proposalText = evolveGoal;
        let resolvedTier = 'local';

        if (swarmEscalation && typeof swarmEscalation.runEscalatedTask === 'function') {
          const esc = await swarmEscalation.runEscalatedTask({
            prompt: evolveGoal,
            systemPrompt: 'Bạn là Kiến trúc sư TunLink tự tiến hóa. Đề xuất giải pháp ngắn gọn, an toàn, kèm bước kiểm thử.',
            projectId: 'default',
            productId: 'admin',
            callLocalAiFn,
            askWebAiFn,
            callAntigravityFn,
            memoryManager,
            storageManager,
            projects,
            cloudHub,
            nasHost
          });
          proposalText = esc.reply || esc.error || evolveGoal;
          resolvedTier = esc.resolvedTier || 'local';
          run.steps.push({ name: 'escalated-proposal', ok: esc.ok, resolvedTier, distilled: esc.distilled, preview: proposalText.slice(0, 400) });
        } else {
          run.steps.push({ name: 'escalated-proposal', ok: true, resolvedTier: 'direct', preview: proposalText.slice(0, 400) });
        }

        const vmRes = await this._runVmSandboxStep({ vmName, command: command || 'node --version' });
        run.steps.push({ name: 'vm-sandbox-check', ...vmRes });

        const nasRes = await this._runNasKnowledgeSync({
          storageManager,
          swarmEscalation,
          projects,
          cloudHub,
          nasHost,
          extraNote: `Goal: ${evolveGoal}\nResolved by: ${resolvedTier}\n\n${proposalText.slice(0, 1200)}`
        });
        run.steps.push({ name: 'nas-knowledge-sync', ...nasRes });

        run.status = vmRes.ok && nasRes.ok ? 'done' : 'error';
        run.summary = `Evolve loop [${resolvedTier}] → VM(${vmRes.mode}) → NAS(${nasRes.savedLocation})`;

        if (typeof notifyAntigravityFn === 'function') {
          await notifyAntigravityFn({
            title: `🧬 Swarm Evolve (${resolvedTier})`,
            message: `${run.summary}\n\n${proposalText.slice(0, 800)}`,
            metadata: { runId: run.id, workflowId: cleanId, resolvedTier }
          }).catch(() => {});
        }
      } else {
        throw new Error(`Không tìm thấy evolve workflow "${cleanId}".`);
      }
    } catch (err) {
      run.status = 'error';
      run.error = err?.message || 'Evolve workflow failed';
    } finally {
      run.finishedAt = new Date().toISOString();
      this.runs.unshift(run);
      if (this.runs.length > this.maxRuns) this.runs.length = this.maxRuns;
      this._save();
    }

    return run;
  }
}
