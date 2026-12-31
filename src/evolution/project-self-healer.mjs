/**
 * Generic Project Self-Healer (Layer 2 `evolution` domain).
 * Audits any project, runs bounded ReAct fixes on an isolated `ai-nightly/*`
 * branch using preferred Daily Task nodes, auto-rolls back on failure, and
 * persists 1-click approval cards on 100% pass.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { runLocalReactCodingLoop } from '../routing/index.mjs';
import { auditProject, auditProjectAsync, pickTopReliableIssue } from './project-audit-scanner.mjs';

export const BRANCH_PROPOSALS_FILENAME = 'branch-proposals.json';
const MAX_PROPOSALS = 50;

export function buildSlug(text = '') {
  return String(text || 'fix')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'fix';
}

function git(repoRoot, args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe', maxBuffer: 4 * 1024 * 1024 }).trim();
  } catch (err) {
    if (allowFail) return '';
    throw err;
  }
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function parseDiffStat(raw = '') {
  const files = (raw.match(/(\d+)\s+files?\s+changed/i) || [])[1] || 0;
  const ins = (raw.match(/(\d+)\s+insertions?\(\+\)/i) || [])[1] || 0;
  const del = (raw.match(/(\d+)\s+deletions?\(-\)/i) || [])[1] || 0;
  return { filesChanged: Number(files), insertions: Number(ins), deletions: Number(del), text: String(raw || '').trim() };
}

async function defaultProjectVerify(projectPath, auditFn, ctx = {}) {
  const verifyDir = String(ctx?.repoRoot || projectPath || '').trim();
  const changedFiles = Array.isArray(ctx?.changedFiles) ? ctx.changedFiles : [];
  const res = auditFn === auditProject
    ? await auditProjectAsync(verifyDir, { runTests: true, changedFiles })
    : await Promise.resolve(auditFn(verifyDir, { runTests: true }));
  return {
    ok: res.summary.p0 === 0,
    boundariesOk: !res.issues.some((i) => i.category === 'boundaries'),
    smokeOk: !res.issues.some((i) => i.category === 'test_failure'),
    testsOk: res.summary.p0 === 0,
    output: `P0=${res.summary.p0} P1=${res.summary.p1} P2=${res.summary.p2}`,
    summary: res.summary
  };
}

export class ProjectSelfHealer {
  constructor({
    dataDir = '',
    callSwarmNodeFn = null,
    auditFn = auditProject,
    reactLoopFn = runLocalReactCodingLoop,
    nowFn = () => new Date()
  } = {}) {
    this.dataDir = String(dataDir || '').trim();
    this.storePath = this.dataDir ? path.join(this.dataDir, BRANCH_PROPOSALS_FILENAME) : '';
    this.callSwarmNodeFn = typeof callSwarmNodeFn === 'function' ? callSwarmNodeFn : null;
    this.auditFn = typeof auditFn === 'function' ? auditFn : auditProject;
    this.reactLoopFn = typeof reactLoopFn === 'function' ? reactLoopFn : runLocalReactCodingLoop;
    this.nowFn = typeof nowFn === 'function' ? nowFn : () => new Date();
    this.proposals = this._load();
  }

  _load() {
    if (!this.storePath || !fs.existsSync(this.storePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      return Array.isArray(parsed?.proposals) ? parsed.proposals : (Array.isArray(parsed) ? parsed : []);
    } catch {
      return [];
    }
  }

  _save() {
    if (!this.storePath) return;
    atomicWriteJson(this.storePath, { version: 1, proposals: this.proposals.slice(0, MAX_PROPOSALS) });
  }

  _find(idOrBranch) {
    const key = String(idOrBranch || '').trim();
    if (!key) return null;
    return this.proposals.find((p) => p && (p.id === key || p.branch === key)) || null;
  }

  listProposals({ status = '' } = {}) {
    const filter = String(status || '').trim().toLowerCase();
    const list = filter ? this.proposals.filter((p) => String(p.status || '').toLowerCase() === filter) : this.proposals;
    return { ok: true, proposals: list.map((p) => ({ ...p })) };
  }

  _buildSwarmModelCaller(preferredNodeIds = [], issue = null) {
    let usedNodeId = '';
    const prefs = Array.isArray(preferredNodeIds) ? preferredNodeIds.filter(Boolean) : [];
    const callModelFn = async (ctx) => {
      if (!this.callSwarmNodeFn) throw new Error('SWARM_CALLER_UNAVAILABLE');
      const prompt = [
        'You are a careful ReAct coding agent fixing ONE verified issue on an isolated git branch.',
        'Respond with STRICT JSON ONLY: {"action":"list_files|read_file|replace_in_file|run_verify|done","args":{},"summary":"..."}',
        `Issue: ${JSON.stringify(issue)}`,
        `Iteration: ${ctx.iteration}/${ctx.maxIterations}`,
        `History: ${JSON.stringify(ctx.messages.slice(-6))}`
      ].join('\n');
      const targets = [...new Set([...prefs, ''])];
      let lastErr = null;
      for (const targetNodeId of targets) {
        try {
          const resp = await this.callSwarmNodeFn({ targetNodeId, prompt, iteration: ctx.iteration });
          usedNodeId = String(resp?.nodeId || targetNodeId || '');
          return resp?.reply ?? resp;
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr || new Error('ALL_PREFERRED_NODES_FAILED');
    };
    return { callModelFn, getUsedNodeId: () => usedNodeId };
  }

  async runSelfHealForProject({
    projectPath,
    preferredNodeIds = [],
    taskId = '',
    maxIterations = 15,
    runTests = true,
    targetIssue = null,
    callModelFn = null,
    runVerifyFn = null
  } = {}) {
    const rootAbs = path.resolve(String(projectPath || ''));
    if (!rootAbs || !fs.existsSync(rootAbs)) {
      return { ok: false, skipped: true, reason: 'PROJECT_PATH_MISSING' };
    }
    const audit = targetIssue ? null : this.auditFn(rootAbs, { runTests });
    const issue = targetIssue || pickTopReliableIssue(audit?.issues || []);
    if (!issue) {
      return { ok: true, skipped: true, reason: 'NO_ACTIONABLE_ISSUES', audit };
    }

    const prefs = Array.isArray(preferredNodeIds) ? [...new Set(preferredNodeIds.map((x) => String(x || '').trim()).filter(Boolean))] : [];
    const swarmWrap = callModelFn ? null : this._buildSwarmModelCaller(prefs, issue);
    const effectiveCallModel = callModelFn || swarmWrap.callModelFn;
    const effectiveVerify = runVerifyFn || ((ctx) => defaultProjectVerify(rootAbs, this.auditFn, ctx));
    const slug = buildSlug(`${issue.category || 'fix'}-${path.basename(issue.file || '')}`);

    let loopResult;
    try {
      loopResult = await this.reactLoopFn({
        repoRoot: rootAbs,
        task: `Fix ${issue.priority} ${issue.category} in ${issue.file}:${issue.line} — ${issue.message}`,
        callModelFn: effectiveCallModel,
        maxIterations,
        useGitBranch: true,
        useWorktree: true,
        runVerifyFn: effectiveVerify,
        branchSlug: slug,
        now: this.nowFn()
      });
    } catch (err) {
      return { ok: false, rolledBack: true, reason: err.message || 'REACT_LOOP_ERROR', issue };
    }

    if (!loopResult?.ok || loopResult?.rolledBack) {
      return {
        ok: false,
        rolledBack: true,
        reason: loopResult?.reason || 'VERIFY_FAILED',
        issue,
        loopResult,
        audit
      };
    }

    const baseBranch = String(loopResult.originalBranch || 'main').trim();
    const branch = String(loopResult.branch || '').trim();
    let diffStat = { filesChanged: loopResult.changedFiles?.length || 0, insertions: 0, deletions: 0, text: '' };
    let diffPreview = '';
    if (branch && baseBranch && git(rootAbs, ['rev-parse', '--is-inside-work-tree'], { allowFail: true }) === 'true') {
      if (!loopResult.usedWorktree && !loopResult.committed) {
        const statusOut = git(rootAbs, ['status', '--porcelain'], { allowFail: true });
        if (statusOut) {
          git(rootAbs, ['add', '-A']);
          git(rootAbs, ['commit', '-m', `fix(${slug}): resolve ${issue.priority} in ${issue.file}`]);
        }
      }
      diffStat = parseDiffStat(git(rootAbs, ['diff', '--shortstat', `${baseBranch}..${branch}`], { allowFail: true }));
      diffPreview = git(rootAbs, ['diff', `${baseBranch}..${branch}`], { allowFail: true }).slice(0, 4000);
      if (!loopResult.usedWorktree) {
        git(rootAbs, ['checkout', baseBranch], { allowFail: true });
      }
    }

    const nowIso = this.nowFn().toISOString();
    const proposal = {
      id: `bp-${crypto.randomBytes(4).toString('hex')}`,
      status: 'pending',
      projectPath: rootAbs,
      branch,
      baseBranch,
      taskId: String(taskId || ''),
      createdAt: nowIso,
      updatedAt: nowIso,
      issue,
      issueFingerprint: String(issue?.fingerprint || ''),
      preferredNodeIds: prefs,
      workerNodeId: swarmWrap ? swarmWrap.getUsedNodeId() : (prefs[0] || ''),
      changedFiles: Array.isArray(loopResult.changedFiles) ? loopResult.changedFiles : [],
      diffStat,
      diffPreview,
      verifySummary: {
        passed: Boolean(loopResult.verify?.ok),
        output: String(loopResult.verify?.output || '').slice(0, 1200)
      },
      summary: String(loopResult.summary || `Fix ${issue.priority} ${issue.category} in ${issue.file}`).slice(0, 300),
      iterations: Number(loopResult.iterations || 0)
    };
    this.proposals.unshift(proposal);
    if (this.proposals.length > MAX_PROPOSALS) this.proposals.length = MAX_PROPOSALS;
    this._save();
    return { ok: true, rolledBack: false, proposal, issue, loopResult, audit };
  }

  async approveBranch(idOrBranch, { runVerifyFn = null } = {}) {
    const proposal = this._find(idOrBranch);
    if (!proposal) throw Object.assign(new Error('Không tìm thấy đề xuất nhánh.'), { statusCode: 404, code: 'NOT_FOUND' });
    if (proposal.status !== 'pending') {
      throw Object.assign(new Error(`Nhánh đang ở trạng thái ${proposal.status}.`), { statusCode: 409, code: 'INVALID_STATUS' });
    }
    const rootAbs = proposal.projectPath;
    const baseBranch = proposal.baseBranch || 'main';
    const branch = proposal.branch;
    const prevHead = git(rootAbs, ['rev-parse', 'HEAD']);
    git(rootAbs, ['checkout', baseBranch]);
    try {
      git(rootAbs, ['merge', '--no-ff', branch, '-m', `merge(${branch}): approve ${proposal.id}`]);
    } catch (err) {
      git(rootAbs, ['merge', '--abort'], { allowFail: true });
      throw Object.assign(new Error(`Merge conflict: ${err.message}`), { statusCode: 409, code: 'MERGE_CONFLICT' });
    }
    const effectiveVerify = runVerifyFn || ((ctx) => defaultProjectVerify(rootAbs, this.auditFn, ctx));
    const verify = await effectiveVerify({ repoRoot: rootAbs, changedFiles: proposal.changedFiles });
    if (!verify?.ok) {
      git(rootAbs, ['reset', '--hard', prevHead], { allowFail: true });
      proposal.status = 'rolled_back';
      proposal.updatedAt = this.nowFn().toISOString();
      this._save();
      return { ok: false, merged: false, rolledBack: true, reason: 'POST_MERGE_VERIFY_FAILED', proposal, verify };
    }
    git(rootAbs, ['branch', '-D', branch], { allowFail: true });
    proposal.status = 'approved';
    proposal.mergedAt = this.nowFn().toISOString();
    proposal.updatedAt = proposal.mergedAt;
    this._save();
    return { ok: true, merged: true, proposal, verify };
  }

  async rejectBranch(idOrBranch, { reason = '' } = {}) {
    const proposal = this._find(idOrBranch);
    if (!proposal) throw Object.assign(new Error('Không tìm thấy đề xuất nhánh.'), { statusCode: 404, code: 'NOT_FOUND' });
    if (proposal.status !== 'pending') {
      throw Object.assign(new Error(`Nhánh đang ở trạng thái ${proposal.status}.`), { statusCode: 409, code: 'INVALID_STATUS' });
    }
    const curBranch = git(proposal.projectPath, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true });
    if (curBranch === proposal.branch) {
      git(proposal.projectPath, ['checkout', proposal.baseBranch || 'main'], { allowFail: true });
    }
    git(proposal.projectPath, ['branch', '-D', proposal.branch], { allowFail: true });
    proposal.status = 'rejected';
    proposal.rejectedReason = String(reason || '').slice(0, 240);
    proposal.updatedAt = this.nowFn().toISOString();
    this._save();
    return { ok: true, rejected: true, proposal };
  }
}
