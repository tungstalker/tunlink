import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';

const UNCERTAINTY_PATTERNS = [
  /\b(?:i'?m not sure|i do not know|i don'?t know|cannot determine|unable to|please provide more context|need more information|insufficient context|let me think about it)\b/i,
  /(?:^|[\s,.;:!?()[\]{}"'/-])(?:không chắc|không biết|không đủ thông tin|chưa thể xác định|cần thêm ngữ cảnh|không thể thực hiện)(?=$|[\s,.;:!?()[\]{}"'/-])/i
];

const ABSTAIN_PATTERNS = [
  /^\s*(?:NOT_FOUND|ABSTAIN|INSUFFICIENT_EVIDENCE|LOW_CONFIDENCE)\s*$/i,
  /"(?:result|status|answer)"\s*:\s*"(?:NOT_FOUND|ABSTAIN|LOW_CONFIDENCE)"/i,
  /\[(?:ABSTAIN|LOW_CONFIDENCE|NOT_FOUND)\]/i
];

const MULTI_FILE_OR_DEEP_RE = /\b(?:refactor|architecture|migration|multi-file|across files|entire codebase|security audit|race condition|deadlock)\b|(?:^|[\s,.;:!?()[\]{}"'/-])(?:tái cấu trúc|kiến trúc|nhiều file|toàn bộ dự án)(?=$|[\s,.;:!?()[\]{}"'/-])/i;

export function buildGroundedAbstainInstruction() {
  return 'Chỉ trả lời dựa trên NGỮ CẢNH được cung cấp. Không suy đoán hoặc tự bịa API/file. Nếu thiếu thông tin hoặc không chắc chắn, hãy trả đúng JSON: {"result":"NOT_FOUND"}';
}

export function assessEscalationNeed({
  prompt = '',
  localReply = '',
  localError = '',
  attemptCount = 1,
  filesCount = 0
} = {}) {
  const cleanPrompt = String(prompt || '').trim();
  const cleanReply = String(localReply || '').trim();
  const reasons = [];
  let score = 0;
  let abstained = false;

  if (localError) {
    score += 60;
    reasons.push(`Local AI error: ${String(localError).slice(0, 120)}`);
  }
  if (!cleanReply) {
    score += 50;
    reasons.push('Empty reply from Local AI');
  } else if (ABSTAIN_PATTERNS.some((re) => re.test(cleanReply))) {
    score += 55;
    abstained = true;
    reasons.push('Structured abstain / NOT_FOUND signal from Local AI');
  } else if (cleanReply.length < 24 && cleanPrompt.length > 60) {
    score += 30;
    reasons.push('Reply too short for prompt complexity');
  }

  if (UNCERTAINTY_PATTERNS.some((re) => re.test(cleanReply))) {
    score += 40;
    reasons.push('Uncertainty or refusal phrase detected');
  }

  if (Number(filesCount) >= 3 || MULTI_FILE_OR_DEEP_RE.test(cleanPrompt)) {
    score += 25;
    reasons.push('Multi-file or deep architectural task');
  }

  if (Number(attemptCount) >= 2 && (localError || !cleanReply)) {
    score += 20;
    reasons.push('Repeated local failure');
  }

  const confidence = Math.max(0, Math.min(100, 100 - score));
  let targetTier = 'local';
  if (score >= 70 && (Number(filesCount) >= 3 || MULTI_FILE_OR_DEEP_RE.test(cleanPrompt))) {
    targetTier = 'antigravity';
  } else if (score >= 35) {
    targetTier = 'web-ai';
  }

  return {
    shouldEscalate: targetTier !== 'local',
    abstained,
    targetTier,
    confidence,
    score,
    reasons
  };
}

export class SwarmEscalationManager {
  constructor({ dataDir = DATA_DIR, maxHistory = 100 } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.storePath = path.join(this.dataDir, 'swarm-escalation-history.json');
    this.maxHistory = Math.max(20, Number(maxHistory) || 100);
    this.state = this._load();
  }

  _defaultState() {
    return {
      policy: {
        mode: 'auto',
        preferredWebProvider: 'gemini-web',
        fallbackWebProvider: 'chatgpt-web',
        allowAntigravityEscalation: true,
        autoDistillToMemory: true,
        autoExportToNas: false,
        minConfidenceThreshold: 65
      },
      history: []
    };
  }

  _load() {
    try {
      if (!fs.existsSync(this.storePath)) return this._defaultState();
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      const def = this._defaultState();
      return {
        policy: { ...def.policy, ...(parsed?.policy || {}) },
        history: Array.isArray(parsed?.history) ? parsed.history.slice(0, this.maxHistory) : []
      };
    } catch {
      return this._defaultState();
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    const tmp = `${this.storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.storePath);
  }

  getPolicy() {
    return { ...this.state.policy };
  }

  setPolicy(patch = {}) {
    const p = this.state.policy;
    if (['auto', 'local', 'gemini-web', 'chatgpt-web', 'antigravity'].includes(patch.mode)) {
      p.mode = patch.mode;
    }
    if (['gemini-web', 'chatgpt-web'].includes(patch.preferredWebProvider)) {
      p.preferredWebProvider = patch.preferredWebProvider;
    }
    if (['gemini-web', 'chatgpt-web'].includes(patch.fallbackWebProvider)) {
      p.fallbackWebProvider = patch.fallbackWebProvider;
    }
    if (typeof patch.allowAntigravityEscalation === 'boolean') {
      p.allowAntigravityEscalation = patch.allowAntigravityEscalation;
    }
    if (typeof patch.autoDistillToMemory === 'boolean') {
      p.autoDistillToMemory = patch.autoDistillToMemory;
    }
    if (typeof patch.autoExportToNas === 'boolean') {
      p.autoExportToNas = patch.autoExportToNas;
    }
    if (patch.minConfidenceThreshold !== undefined) {
      p.minConfidenceThreshold = Math.max(20, Math.min(95, Number(patch.minConfidenceThreshold) || 65));
    }
    this._save();
    return this.getPolicy();
  }

  getHistory(limit = 30) {
    const cap = Math.max(1, Math.min(this.maxHistory, Number(limit) || 30));
    return this.state.history.slice(0, cap);
  }

  getStatus() {
    const h = this.state.history;
    const byTier = { local: 0, 'local-heavy': 0, 'gemini-web': 0, 'chatgpt-web': 0, antigravity: 0 };
    let distilledCount = 0;
    for (const item of h) {
      if (byTier[item.resolvedTier] !== undefined) byTier[item.resolvedTier] += 1;
      if (item.distilled) distilledCount += 1;
    }
    return {
      ok: true,
      policy: this.getPolicy(),
      totalRuns: h.length,
      byTier,
      distilledCount,
      recent: h.slice(0, 10)
    };
  }

  async _distillSolution({ record, memoryManager, storageManager, projects, cloudHub, nasHost }) {
    let distilled = false;
    const summaryContent = `Task: ${record.prompt}\nResolved by: ${record.resolvedTier}\n\nSolution:\n${String(record.reply || '').slice(0, 2400)}`;
    if (this.state.policy.autoDistillToMemory && memoryManager && typeof memoryManager.addMemory === 'function') {
      try {
        await memoryManager.addMemory({
          title: `[Distilled/${record.resolvedTier}] ${record.prompt.slice(0, 64)}`,
          content: summaryContent,
          source: 'swarm-escalation',
          sourceRef: record.id,
          tags: ['distilled', record.resolvedTier, record.productId || 'general'],
          projectKey: record.projectId || 'default'
        });
        distilled = true;
      } catch {}
    }

    if (this.state.policy.autoExportToNas && storageManager && typeof storageManager.saveFile === 'function') {
      try {
        const saved = await storageManager.saveFile({
          projectId: record.projectId || 'default',
          productId: record.productId || 'admin',
          role: 'export',
          filename: `distilled_${record.resolvedTier}.md`,
          mimeType: 'text/markdown',
          prompt: `knowledge distilled report ${record.resolvedTier}`,
          contentText: `# Distilled Knowledge (${record.resolvedTier})\n\n${summaryContent}\n`,
          projects: projects || [],
          cloudHub,
          nasHost
        });
        record.exportedFile = saved.savedLocation || saved.filename || '';
        distilled = true;
      } catch {}
    }
    return distilled;
  }

  async runEscalatedTask({
    prompt = '',
    systemPrompt = '',
    projectId = 'default',
    productId = 'admin',
    mode = '',
    preferredWebProvider = '',
    filesCount = 0,
    callLocalAiFn = null,
    callHeavyLocalAiFn = null,
    askWebAiFn = null,
    callAntigravityFn = null,
    memoryManager = null,
    storageManager = null,
    projects = [],
    cloudHub = null,
    nasHost = null
  } = {}) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) throw new Error('Thiếu prompt cho Swarm Escalation.');

    const policy = this.getPolicy();
    const runMode = mode || policy.mode || 'auto';
    const webPrimary = preferredWebProvider || policy.preferredWebProvider || 'gemini-web';
    const webFallback = webPrimary === 'gemini-web' ? 'chatgpt-web' : 'gemini-web';
    const trail = [];

    let resolvedTier = '';
    let reply = '';
    let ok = false;
    let error = '';
    let escalationAssessment = null;

    const tryLocal = async () => {
      if (typeof callLocalAiFn !== 'function') {
        trail.push({ tier: 'local', ok: false, error: 'Local AI runner unavailable' });
        return null;
      }
      try {
        const res = await callLocalAiFn({ prompt: cleanPrompt, systemPrompt });
        const txt = String(res?.reply || '').trim();
        trail.push({ tier: 'local', ok: res?.ok !== false && Boolean(txt), model: res?.model || '', error: res?.error || '' });
        return { ok: res?.ok !== false, reply: txt, error: res?.error || '' };
      } catch (err) {
        trail.push({ tier: 'local', ok: false, error: err?.message || 'Local AI failed' });
        return { ok: false, reply: '', error: err?.message || 'Local AI failed' };
      }
    };

    const tryWeb = async (provider) => {
      if (typeof askWebAiFn !== 'function') {
        trail.push({ tier: provider, ok: false, error: 'Web AI bridge unavailable' });
        return null;
      }
      try {
        const res = await askWebAiFn({ provider, prompt: systemPrompt ? `${systemPrompt}\n\n${cleanPrompt}` : cleanPrompt });
        const txt = String(res?.reply || '').trim();
        const pass = Boolean(res?.ok && txt);
        trail.push({ tier: provider, ok: pass, status: res?.status || '', error: res?.error || '' });
        return { ok: pass, reply: txt, status: res?.status || '', error: res?.error || '' };
      } catch (err) {
        trail.push({ tier: provider, ok: false, error: err?.message || 'Web AI error' });
        return { ok: false, reply: '', error: err?.message || 'Web AI error' };
      }
    };

    const tryAntigravity = async () => {
      if (typeof callAntigravityFn !== 'function') {
        trail.push({ tier: 'antigravity', ok: false, error: 'Antigravity bridge unavailable' });
        return null;
      }
      try {
        const res = await callAntigravityFn({
          title: `Escalation: ${cleanPrompt.slice(0, 60)}`,
          message: `Local AI Swarm chuyển giao tác vụ khó về Antigravity:\n\n${cleanPrompt}\n\nQuá trình đã thử:\n${JSON.stringify(trail)}`,
          metadata: { projectId, productId, filesCount }
        });
        const pass = res?.ok !== false;
        trail.push({ tier: 'antigravity', ok: pass, error: res?.error || '' });
        return {
          ok: pass,
          reply: res?.reply || (pass ? 'Đã chuyển giao thành công tác vụ phức tạp về Antigravity để xử lý.' : ''),
          error: res?.error || ''
        };
      } catch (err) {
        trail.push({ tier: 'antigravity', ok: false, error: err?.message || 'Antigravity error' });
        return { ok: false, reply: '', error: err?.message || 'Antigravity error' };
      }
    };

    if (runMode === 'local') {
      const r = await tryLocal();
      ok = Boolean(r?.ok && r?.reply);
      reply = r?.reply || '';
      error = r?.error || '';
      resolvedTier = 'local';
    } else if (runMode === 'gemini-web' || runMode === 'chatgpt-web') {
      const r = await tryWeb(runMode);
      ok = Boolean(r?.ok && r?.reply);
      reply = r?.reply || '';
      error = r?.error || '';
      resolvedTier = runMode;
    } else if (runMode === 'antigravity') {
      const r = await tryAntigravity();
      ok = Boolean(r?.ok);
      reply = r?.reply || '';
      error = r?.error || '';
      resolvedTier = 'antigravity';
    } else {
      // Auto 3-tier escalation: Local -> Web AI (primary/fallback) -> Antigravity
      const loc = await tryLocal();
      escalationAssessment = assessEscalationNeed({
        prompt: cleanPrompt,
        localReply: loc?.reply || '',
        localError: loc?.error || '',
        filesCount
      });

      if (loc?.ok && !escalationAssessment.shouldEscalate && escalationAssessment.confidence >= policy.minConfidenceThreshold) {
        ok = true;
        reply = loc.reply;
        resolvedTier = 'local';
      } else {
        // Tier 1.5: try heavy Local AI node (e.g. 24GB/35B MoE) before consuming Web AI or Antigravity cloud quota
        if (typeof callHeavyLocalAiFn === 'function') {
          const hStart = Date.now();
          let heavyRes = null;
          try {
            const rawHeavy = await callHeavyLocalAiFn({
              prompt: cleanPrompt,
              systemPrompt,
              priorLocalReply: loc?.reply || ''
            });
            const hTxt = String(rawHeavy?.reply || '').trim();
            heavyRes = {
              ok: rawHeavy?.ok !== false && Boolean(hTxt),
              reply: hTxt,
              model: rawHeavy?.model || '',
              durationMs: Date.now() - hStart,
              error: rawHeavy?.error || ''
            };
          } catch (err) {
            heavyRes = {
              ok: false,
              reply: '',
              model: '',
              durationMs: Date.now() - hStart,
              error: err?.message || 'Heavy Local AI failed'
            };
          }
          trail.push({
            tier: 'local-heavy',
            ok: heavyRes.ok,
            model: heavyRes.model,
            durationMs: heavyRes.durationMs,
            error: heavyRes.error
          });
          const heavyAssess = assessEscalationNeed({
            prompt: cleanPrompt,
            localReply: heavyRes.reply,
            localError: heavyRes.error,
            attemptCount: 2,
            filesCount
          });
          if (heavyRes.ok && !heavyAssess.shouldEscalate && heavyAssess.confidence >= policy.minConfidenceThreshold) {
            escalationAssessment = heavyAssess;
            ok = true;
            reply = heavyRes.reply;
            resolvedTier = 'local-heavy';
          } else {
            escalationAssessment = heavyAssess;
          }
        }
        if (!ok) {
          if (escalationAssessment.targetTier === 'antigravity' && policy.allowAntigravityEscalation) {
            const agy = await tryAntigravity();
            if (agy?.ok) {
              ok = true;
              reply = agy.reply;
              resolvedTier = 'antigravity';
            } else {
              error = agy?.error || loc?.error || 'Escalation to Antigravity failed';
            }
          } else {
            const w1 = await tryWeb(webPrimary);
            if (w1?.ok && w1.reply) {
              ok = true;
              reply = w1.reply;
              resolvedTier = webPrimary;
            } else {
              const w2 = await tryWeb(webFallback);
              if (w2?.ok && w2.reply) {
                ok = true;
                reply = w2.reply;
                resolvedTier = webFallback;
              } else if (policy.allowAntigravityEscalation) {
                const agy = await tryAntigravity();
                if (agy?.ok) {
                  ok = true;
                  reply = agy.reply;
                  resolvedTier = 'antigravity';
                } else {
                  error = agy?.error || w2?.error || w1?.error || loc?.error || 'All tiers failed';
                }
              } else {
                error = w2?.error || w1?.error || loc?.error || 'Local & Web AI failed';
              }
            }
          }
        }
      }
    }

    const record = {
      id: `esc-${crypto.randomBytes(5).toString('hex')}`,
      prompt: cleanPrompt.slice(0, 600),
      projectId,
      productId,
      mode: runMode,
      ok,
      resolvedTier: resolvedTier || 'none',
      confidence: escalationAssessment?.confidence ?? (ok ? 100 : 0),
      reasons: escalationAssessment?.reasons || [],
      trail,
      reply: String(reply || '').slice(0, 8000),
      error,
      distilled: false,
      exportedFile: '',
      createdAt: new Date().toISOString()
    };

    if (ok && resolvedTier && resolvedTier !== 'local') {
      record.distilled = await this._distillSolution({
        record,
        memoryManager,
        storageManager,
        projects,
        cloudHub,
        nasHost
      });
    }

    this.state.history.unshift(record);
    if (this.state.history.length > this.maxHistory) {
      this.state.history.length = this.maxHistory;
    }
    this._save();
    return record;
  }
}
