import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, ROOT_DIR, ensureDataDir } from './config.mjs';

const execFileAsync = promisify(execFile);

export const SELF_CONTROL_AUDIT_PATH = path.join(DATA_DIR, 'self-control-audit.jsonl');

export const ALLOWED_SELF_CONTROL_ACTIONS = Object.freeze([
  'get_health',
  'monitoring_rollout',
  'get_roster',
  'scan_bugs',
  'run_harness',
  'propose_evolution',
  'run_evolution_cycle',
  'dispatch_swarm'
]);

export class SelfControlEngine {
  constructor({
    auditPath = SELF_CONTROL_AUDIT_PATH,
    repoRoot = ROOT_DIR,
    getHealth = null,
    getRoster = null,
    bugTracker = null,
    selfEvolve = null,
    swarm = null,
    getBaseUrl = null
  } = {}) {
    this.auditPath = auditPath;
    this.repoRoot = path.resolve(repoRoot || ROOT_DIR);
    this.getHealth = getHealth;
    this.getRoster = getRoster;
    this.bugTracker = bugTracker;
    this.selfEvolve = selfEvolve;
    this.swarm = swarm;
    this.getBaseUrl = getBaseUrl;
  }

  _audit(entry) {
    try {
      ensureDataDir();
      fs.mkdirSync(path.dirname(this.auditPath), { recursive: true });
      fs.appendFileSync(this.auditPath, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', 'utf8');
    } catch {}
  }

  listActions() {
    return [...ALLOWED_SELF_CONTROL_ACTIONS];
  }

  async execute(action, params = {}, { actor = 'local-ai' } = {}) {
    const cleanAction = String(action || '').trim();
    const startedAt = Date.now();
    if (!ALLOWED_SELF_CONTROL_ACTIONS.includes(cleanAction)) {
      const res = {
        ok: false,
        action: cleanAction,
        blocked: true,
        error: `Hành động tự điều khiển không được phép hoặc không tồn tại: ${cleanAction}`,
        allowedActions: [...ALLOWED_SELF_CONTROL_ACTIONS]
      };
      this._audit({ actor, action: cleanAction, ok: false, blocked: true, durationMs: Date.now() - startedAt, error: res.error });
      return res;
    }

    try {
      let data = null;
      if (cleanAction === 'get_health' || cleanAction === 'monitoring_rollout') {
        data = typeof this.getHealth === 'function' ? await this.getHealth() : { ok: true, note: 'health callback unset' };
      } else if (cleanAction === 'get_roster') {
        data = typeof this.getRoster === 'function' ? await this.getRoster() : { roster: [] };
      } else if (cleanAction === 'scan_bugs') {
        if (!this.bugTracker) throw new Error('AutoBugTracker chưa sẵn sàng.');
        const baseUrl = typeof this.getBaseUrl === 'function' ? this.getBaseUrl() : '';
        data = await this.bugTracker.scanCodebaseBugs({
          repoRoot: this.repoRoot,
          baseUrl,
          checkEndpoints: Array.isArray(params.checkEndpoints) ? params.checkEndpoints : ['/api/health', '/api/ai-bus/roster']
        });
      } else if (cleanAction === 'run_harness') {
        const harnessScript = path.join(this.repoRoot, 'scripts', 'verify-harness.mjs');
        if (!fs.existsSync(harnessScript)) throw new Error('Không tìm thấy scripts/verify-harness.mjs');
        const args = [harnessScript, '--json'];
        if (params.tests) args.push('--tests', String(params.tests));
        const { stdout } = await execFileAsync(process.execPath, args, {
          cwd: this.repoRoot,
          timeout: 120000,
          maxBuffer: 4 * 1024 * 1024
        });
        data = JSON.parse(stdout || '{}');
      } else if (cleanAction === 'propose_evolution') {
        if (!this.selfEvolve || typeof this.selfEvolve.planEvolutionRoadmap !== 'function') {
          throw new Error('SelfEvolve planEvolutionRoadmap chưa sẵn sàng.');
        }
        data = await this.selfEvolve.planEvolutionRoadmap({
          bugTracker: this.bugTracker,
          notes: String(params.notes || '')
        });
      } else if (cleanAction === 'run_evolution_cycle') {
        if (!this.selfEvolve || typeof this.selfEvolve.runAutonomousEvolutionCycle !== 'function') {
          throw new Error('SelfEvolve runAutonomousEvolutionCycle chưa sẵn sàng.');
        }
        data = await this.selfEvolve.runAutonomousEvolutionCycle({
          proposalId: String(params.proposalId || ''),
          bugTracker: this.bugTracker,
          mode: params.mode || 'review'
        });
      } else if (cleanAction === 'dispatch_swarm') {
        if (!this.swarm || typeof this.swarm.callNodeAi !== 'function') {
          throw new Error('Swarm chưa sẵn sàng.');
        }
        const prompt = String(params.prompt || '').trim();
        if (!prompt) throw new Error('Thiếu prompt cho dispatch_swarm.');
        data = await this.swarm.callNodeAi({
          targetNodeId: String(params.targetNodeId || ''),
          engine: String(params.engine || 'local-ai'),
          model: String(params.model || ''),
          prompt
        });
      }

      this._audit({ actor, action: cleanAction, ok: true, durationMs: Date.now() - startedAt });
      return { ok: true, action: cleanAction, durationMs: Date.now() - startedAt, data };
    } catch (err) {
      const error = err?.message || String(err);
      this._audit({ actor, action: cleanAction, ok: false, durationMs: Date.now() - startedAt, error });
      return { ok: false, action: cleanAction, durationMs: Date.now() - startedAt, error };
    }
  }
}
