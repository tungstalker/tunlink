import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, ROOT_DIR, ensureDataDir } from './config.mjs';
import { checkPathAllowed } from './secret-guard.mjs';
import { extractJsonObject, listProjectFiles, runShell } from './executor.mjs';

const execFileAsync = promisify(execFile);
const ISSUES_PATH = path.join(DATA_DIR, 'self-evolve.state.json');

// Extra hard-protected paths that autonomous self-heal must NEVER overwrite blindly
const PROTECTED_SELF_HEAL_RE = /(^|\/)(data\/|\.git\/|src\/auth\.mjs|src\/secret-guard\.mjs|package-lock\.json)/i;

function safeRepoPath(relPath) {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!clean || clean.includes('..')) throw new Error(`Đường dẫn không hợp lệ: ${relPath}`);
  if (!checkPathAllowed(clean).allowed || PROTECTED_SELF_HEAL_RE.test(clean)) {
    throw new Error(`File được bảo vệ, AI tự sửa không được phép ghi đè: ${clean}`);
  }
  const full = path.resolve(ROOT_DIR, clean);
  if (!full.startsWith(path.resolve(ROOT_DIR) + path.sep)) {
    throw new Error(`Đường dẫn vượt ngoài thư mục dự án: ${relPath}`);
  }
  return { clean, full };
}

function bumpPatchVersion(ver) {
  const m = String(ver || '5.1.0').trim().match(/^(\d+)\.(\d+)\.(\d+)(.*)$/);
  if (!m) return '5.1.1';
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}${m[4] || ''}`;
}

export class SelfEvolveManager {
  constructor({ getConfig, swarm = null, autoPush = null, cloudHub = null, worklog = null, onVersionBump = null } = {}) {
    this.getConfig = getConfig;
    this.swarm = swarm;
    this.autoPush = autoPush;
    this.cloudHub = cloudHub;
    this.worklog = worklog;
    this.onVersionBump = onVersionBump;
    this.fixingIssueId = null;
    this.state = this.load();
  }

  defaultState() {
    return {
      settings: {
        autoCaptureErrors: true,
        autoFixEnabled: false,
        autoPublishOnPass: true,
        autoBumpVersion: true,
        verifyCommand: ''
      },
      issues: [],
      runs: []
    };
  }

  load() {
    ensureDataDir();
    if (!fs.existsSync(ISSUES_PATH)) return this.defaultState();
    try {
      const parsed = JSON.parse(fs.readFileSync(ISSUES_PATH, 'utf8'));
      const def = this.defaultState();
      return {
        settings: { ...def.settings, ...(parsed.settings || {}) },
        issues: Array.isArray(parsed.issues) ? parsed.issues.slice(0, 120) : [],
        runs: Array.isArray(parsed.runs) ? parsed.runs.slice(0, 60) : []
      };
    } catch {
      return this.defaultState();
    }
  }

  save() {
    ensureDataDir();
    this.state.issues = (this.state.issues || []).slice(0, 120);
    this.state.runs = (this.state.runs || []).slice(0, 60);
    fs.writeFileSync(ISSUES_PATH, JSON.stringify(this.state, null, 2), 'utf8');
  }

  getPublicState() {
    const openCount = this.state.issues.filter((i) => i.status === 'open' || i.status === 'failed').length;
    const publishedCount = this.state.issues.filter((i) => i.status === 'published' || i.status === 'verified').length;
    return {
      settings: this.state.settings,
      fixingIssueId: this.fixingIssueId,
      counts: {
        total: this.state.issues.length,
        open: openCount,
        fixed: publishedCount
      },
      issues: this.state.issues.slice(0, 40),
      runs: this.state.runs.slice(0, 20)
    };
  }

  updateSettings(patch = {}) {
    const s = this.state.settings;
    if (typeof patch.autoCaptureErrors === 'boolean') s.autoCaptureErrors = patch.autoCaptureErrors;
    if (typeof patch.autoFixEnabled === 'boolean') s.autoFixEnabled = patch.autoFixEnabled;
    if (typeof patch.autoPublishOnPass === 'boolean') s.autoPublishOnPass = patch.autoPublishOnPass;
    if (typeof patch.autoBumpVersion === 'boolean') s.autoBumpVersion = patch.autoBumpVersion;
    if (typeof patch.verifyCommand === 'string') s.verifyCommand = patch.verifyCommand.trim().slice(0, 240);
    this.save();
    return this.getPublicState();
  }

  // =========================================================
  // 1. Log any Runtime Error or User Annoyance / Friction
  // =========================================================
  reportIssue({
    kind = 'error', // error | friction | ux | performance
    severity = 'medium', // low | medium | high
    source = 'user', // user | server | frontend | swarm | watchdog | telegram | discord
    title = '',
    detail = '',
    stack = '',
    fileHint = '',
    autoTrigger = false
  } = {}) {
    if (!this.state.settings.autoCaptureErrors && source !== 'user' && source !== 'telegram' && source !== 'discord') {
      return null;
    }
    const cleanTitle = String(title || detail || 'Lỗi chưa rõ nguyên nhân').replace(/\s+/g, ' ').trim().slice(0, 180);
    const cleanDetail = String(detail || '').trim().slice(0, 3000);
    const cleanStack = String(stack || '').trim().slice(0, 2500);
    const fingerprint = crypto
      .createHash('sha1')
      .update(`${kind}:${source}:${cleanTitle.toLowerCase().slice(0, 100)}`)
      .digest('hex')
      .slice(0, 12);

    const now = new Date().toISOString();
    const existing = this.state.issues.find((i) => i.fingerprint === fingerprint && (i.status === 'open' || i.status === 'failed'));
    if (existing) {
      existing.count = (existing.count || 1) + 1;
      existing.lastSeenAt = now;
      if (cleanDetail && cleanDetail.length > (existing.detail || '').length) existing.detail = cleanDetail;
      if (cleanStack && !existing.stack) existing.stack = cleanStack;
      this.save();
      return existing;
    }

    const issue = {
      id: `iss-${crypto.randomBytes(4).toString('hex')}`,
      fingerprint,
      kind,
      severity,
      source,
      title: cleanTitle,
      detail: cleanDetail,
      stack: cleanStack,
      fileHint: String(fileHint || '').trim().slice(0, 160),
      status: 'open', // open | fixing | testing | verified | published | failed
      count: 1,
      createdAt: now,
      lastSeenAt: now,
      fixSummary: '',
      modifiedFiles: [],
      testOutput: '',
      publishedCommit: '',
      publishedVersion: '',
      lastError: ''
    };

    this.state.issues.unshift(issue);
    this.save();

    // Auto-trigger autonomous repair when enabled & high severity / explicit autoTrigger
    if ((autoTrigger || (this.state.settings.autoFixEnabled && severity === 'high')) && !this.fixingIssueId) {
      setTimeout(() => {
        this.runSelfHealPipeline(issue.id, { autoPublish: this.state.settings.autoPublishOnPass }).catch(() => {});
      }, 1500);
    }

    return issue;
  }

  deleteIssue(issueId) {
    this.state.issues = this.state.issues.filter((i) => i.id !== issueId);
    this.save();
  }

  // =========================================================
  // 2. Automated Verification Gate (Syntax Check + Core Checks + Optional Test)
  // =========================================================
  async verifyCodebase(modifiedFiles = []) {
    const logs = [];
    const jsTargets = new Set(['src/server.mjs', 'public/app.js', 'public/chat.js']);
    for (const rel of modifiedFiles) {
      if (/\.(mjs|js|cjs)$/i.test(rel)) jsTargets.add(rel);
    }

    for (const rel of jsTargets) {
      const full = path.resolve(ROOT_DIR, rel);
      if (!fs.existsSync(full)) continue;
      try {
        await execFileAsync(process.execPath, ['--check', full], { timeout: 10000, windowsHide: true });
        logs.push(`✅ Syntax OK: ${rel}`);
      } catch (err) {
        const msg = (err.stderr || err.message || 'Syntax error').trim().slice(0, 400);
        logs.push(`❌ Syntax FAIL (${rel}): ${msg}`);
        return { ok: false, logs, error: `Lỗi cú pháp trong ${rel}: ${msg}` };
      }
    }

    // Verify package.json is valid JSON
    try {
      JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
      logs.push('✅ package.json hợp lệ');
    } catch (err) {
      return { ok: false, logs, error: `package.json lỗi JSON: ${err.message}` };
    }

    // Optional user-defined test command
    const customCmd = this.state.settings.verifyCommand;
    if (customCmd) {
      const res = await runShell(customCmd, ROOT_DIR, 60000);
      logs.push(`${res.exitCode === 0 ? '✅' : '❌'} Test (${customCmd}): exit=${res.exitCode}`);
      if (res.stdout) logs.push(res.stdout.slice(0, 500));
      if (res.exitCode !== 0) {
        return { ok: false, logs, error: `Lệnh test thất bại (exit ${res.exitCode}): ${(res.stderr || res.stdout).slice(0, 300)}` };
      }
    }

    return { ok: true, logs };
  }

  bumpProjectVersionFiles() {
    const pkgPath = path.join(ROOT_DIR, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const srvPath = path.join(ROOT_DIR, 'src', 'server.mjs');
    const srvRaw = fs.existsSync(srvPath) ? fs.readFileSync(srvPath, 'utf8') : '';
    const srvVerMatch = srvRaw.match(/(?:const|let)\s+APP_VERSION\s*=\s*'([^']+)';/);
    const srvVer = srvVerMatch ? srvVerMatch[1] : '5.1.0';
    const pkgVer = pkg.version || '5.1.0';
    const parseV = (v) => String(v || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
    const [a1, a2, a3] = parseV(pkgVer);
    const [b1, b2, b3] = parseV(srvVer);
    const baseVer = (b1 > a1 || (b1 === a1 && (b2 > a2 || (b2 === a2 && b3 > a3)))) ? srvVer : pkgVer;
    const nextVer = bumpPatchVersion(baseVer);
    pkg.version = nextVer;
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

    if (srvRaw) {
      const updated = srvRaw.replace(/(const|let)(\s+APP_VERSION\s*=\s*)'[^']+';/, `$1$2'${nextVer}';`);
      if (updated !== srvRaw) fs.writeFileSync(srvPath, updated, 'utf8');
    }
    try { this.onVersionBump?.(nextVer); } catch {}
    return { oldVer: baseVer, nextVer };
  }

  // =========================================================
  // 3. Full Self-Healing Loop: Diagnose -> Patch -> Test -> Rollback-on-Fail -> Publish GitHub!
  // =========================================================
  async runSelfHealPipeline(issueId, { autoPublish = null } = {}) {
    if (this.fixingIssueId) {
      throw new Error(`AI đang bận tự sửa sự cố ${this.fixingIssueId}. Vui lòng đợi hoàn tất.`);
    }
    const issue = this.state.issues.find((i) => i.id === issueId);
    if (!issue) throw new Error(`Không tìm thấy log sự cố: ${issueId}`);
    if (!this.swarm) throw new Error('AI Swarm chưa sẵn sàng để tự sửa mã nguồn.');

    const shouldPublish = autoPublish !== null ? Boolean(autoPublish) : Boolean(this.state.settings.autoPublishOnPass);
    const runId = `heal-${crypto.randomBytes(4).toString('hex')}`;
    const startedAt = Date.now();
    this.fixingIssueId = issue.id;
    issue.status = 'fixing';
    issue.lastError = '';
    this.save();

    const rollbackMap = new Map(); // absPath -> Buffer | null (null means newly created)
    const runRec = {
      id: runId,
      issueId: issue.id,
      issueTitle: issue.title,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      steps: [],
      modifiedFiles: [],
      publishedCommit: '',
      publishedVersion: ''
    };
    this.state.runs.unshift(runRec);
    this.save();

    const rollbackAll = () => {
      for (const [abs, prevBuf] of rollbackMap.entries()) {
        try {
          if (prevBuf === null) {
            if (fs.existsSync(abs)) fs.unlinkSync(abs);
          } else {
            fs.writeFileSync(abs, prevBuf);
          }
        } catch {}
      }
    };

    try {
      const files = listProjectFiles(ROOT_DIR, 140).filter((f) => /^(src|public)\//.test(f));
      const cfg = this.getConfig ? this.getConfig() : {};

      // Step 1: Ask AI to select relevant files to inspect (keep prompt compact & accurate!)
      runRec.steps.push('🔍 AI đang phân tích log lỗi & định vị file nguồn...');
      const locatePrompt = [
        'Bạn là kỹ sư tự sửa lỗi (Self-Healing Engineer) của dự án Node.js ESM TunLink.',
        `Sự cố cần xử lý [${issue.kind}/${issue.severity}] từ ${issue.source}:`,
        `Tiêu đề: ${issue.title}`,
        `Chi tiết: ${issue.detail || '(không có)'}`,
        issue.stack ? `Stack trace:\n${issue.stack}` : '',
        issue.fileHint ? `Gợi ý file: ${issue.fileHint}` : '',
        `\nDanh sách file mã nguồn:\n${files.join('\n')}`,
        '\nTrả về DUY NHẤT JSON: {"readFiles":["tối đa 3 đường dẫn file liên quan nhất"],"hypothesis":"nguyên nhân dự đoán"}'
      ].filter(Boolean).join('\n');

      const locResp = await this.swarm.callNodeAi({
        targetNodeId: cfg.leadAi?.nodeId || cfg.nodeId,
        engine: cfg.leadAi?.engine || 'local-ai',
        model: cfg.leadAi?.model || cfg.activeModel || '',
        prompt: locatePrompt
      });
      const locJson = extractJsonObject(locResp.reply || '');
      const candidateFiles = Array.isArray(locJson?.readFiles)
        ? locJson.readFiles.slice(0, 3)
        : (issue.fileHint ? [issue.fileHint] : []);

      // Load file contents (capped for safe context size)
      const contextBlocks = [];
      for (const rel of candidateFiles) {
        try {
          const { clean, full } = safeRepoPath(rel);
          if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            const raw = fs.readFileSync(full, 'utf8');
            if (raw.length <= 45000) {
              contextBlocks.push(`=== FILE: ${clean} ===\n${raw}`);
            } else {
              contextBlocks.push(`=== FILE: ${clean} (first 25KB) ===\n${raw.slice(0, 25000)}`);
            }
          }
        } catch {}
      }

      // Step 2: Ask AI to generate minimal targeted search-and-replace edits!
      runRec.steps.push(`🧠 AI đang đề xuất bản vá cho ${candidateFiles.length} file (${candidateFiles.join(', ') || 'tự chọn'})...`);
      const patchPrompt = [
        'Bạn là kỹ sư tự sửa lỗi (Self-Healing Engineer) của dự án TunLink.',
        'Hãy sửa triệt để sự cố sau bằng các bản vá TỐI THIỂU, CHÍNH XÁC (search/replace từng đoạn nhỏ để không làm hỏng phần khác).',
        `Tiêu đề: ${issue.title}`,
        `Chi tiết: ${issue.detail || ''}`,
        issue.stack ? `Stack:\n${issue.stack}` : '',
        locJson?.hypothesis ? `Giả thuyết: ${locJson.hypothesis}` : '',
        contextBlocks.length > 0 ? `\nNội dung file liên quan:\n${contextBlocks.join('\n\n')}` : '',
        '',
        'Trả về DUY NHẤT 1 JSON hợp lệ:',
        '{',
        '  "canFix": true,',
        '  "summary": "Giải thích ngắn gọn đã sửa gì bằng tiếng Việt",',
        '  "edits": [',
        '    { "path": "src/...", "find": "đoạn code gốc chính xác", "replace": "đoạn code mới đã sửa" }',
        '  ]',
        '}',
        'Nếu không đủ ngữ cảnh để sửa an toàn, đặt "canFix": false và giải thích trong "summary".'
      ].filter(Boolean).join('\n');

      const patchResp = await this.swarm.callNodeAi({
        targetNodeId: cfg.leadAi?.nodeId || cfg.nodeId,
        engine: cfg.leadAi?.engine || 'local-ai',
        model: cfg.leadAi?.model || cfg.activeModel || '',
        prompt: patchPrompt
      });
      const patchPlan = extractJsonObject(patchResp.reply || '');

      if (!patchPlan || !patchPlan.canFix || !Array.isArray(patchPlan.edits) || patchPlan.edits.length === 0) {
        const reason = patchPlan?.summary || 'AI chưa tạo được bản vá tự động an toàn cho lỗi này.';
        issue.status = 'open';
        issue.fixSummary = reason;
        runRec.status = 'skipped';
        runRec.steps.push(`ℹ️ ${reason}`);
        runRec.finishedAt = new Date().toISOString();
        this.save();
        return { ok: false, skipped: true, message: reason, issue, run: runRec };
      }

      // Step 3: Apply search-and-replace edits with full rollback backup
      const modifiedFiles = [];
      for (const ed of patchPlan.edits.slice(0, 6)) {
        if (!ed?.path || typeof ed.find !== 'string' || typeof ed.replace !== 'string' || !ed.find) continue;
        const { clean, full } = safeRepoPath(ed.path);
        if (!fs.existsSync(full)) continue;
        const orig = fs.readFileSync(full, 'utf8');
        if (!orig.includes(ed.find)) {
          runRec.steps.push(`⚠️ Không khớp đoạn find trong ${clean} — bỏ qua edit này`);
          continue;
        }
        if (!rollbackMap.has(full)) rollbackMap.set(full, Buffer.from(orig, 'utf8'));
        const next = orig.replace(ed.find, ed.replace);
        fs.writeFileSync(full, next, 'utf8');
        if (!modifiedFiles.includes(clean)) modifiedFiles.push(clean);
      }

      if (modifiedFiles.length === 0) {
        issue.status = 'open';
        issue.lastError = 'Không áp dụng được đoạn sửa nào (đoạn code gốc không khớp chính xác).';
        runRec.status = 'failed';
        runRec.steps.push(`❌ ${issue.lastError}`);
        runRec.finishedAt = new Date().toISOString();
        this.save();
        return { ok: false, error: issue.lastError, issue, run: runRec };
      }

      // Step 4: Automated Syntax & Test Verification!
      issue.status = 'testing';
      this.save();
      runRec.steps.push(`🧪 Đang chạy kiểm tra cú pháp & test cho: ${modifiedFiles.join(', ')}...`);
      const ver = await this.verifyCodebase(modifiedFiles);
      issue.testOutput = (ver.logs || []).join('\n');

      if (!ver.ok) {
        rollbackAll();
        issue.status = 'failed';
        issue.lastError = `Test thất bại — đã tự động hoàn tác (Rollback) toàn bộ file! ${ver.error}`;
        runRec.status = 'rolled-back';
        runRec.steps.push(`↩️ ${issue.lastError}`);
        runRec.finishedAt = new Date().toISOString();
        this.save();
        return { ok: false, rolledBack: true, error: issue.lastError, issue, run: runRec };
      }

      runRec.steps.push('✅ Tất cả bài kiểm tra cú pháp & chạy thử ĐẠT!');
      issue.fixSummary = patchPlan.summary || `Đã sửa ${modifiedFiles.length} file và vượt qua kiểm tra.`;
      issue.modifiedFiles = modifiedFiles;
      issue.status = 'verified';
      runRec.modifiedFiles = modifiedFiles;

      // Step 5: Optional Version Bump & Publish to GitHub for ALL machines to auto-update!
      if (shouldPublish && this.autoPush) {
        let nextVer = '';
        if (this.state.settings.autoBumpVersion) {
          const pkgFull = path.join(ROOT_DIR, 'package.json');
          const srvFull = path.join(ROOT_DIR, 'src', 'server.mjs');
          if (!rollbackMap.has(pkgFull) && fs.existsSync(pkgFull)) rollbackMap.set(pkgFull, fs.readFileSync(pkgFull));
          if (!rollbackMap.has(srvFull) && fs.existsSync(srvFull)) rollbackMap.set(srvFull, fs.readFileSync(srvFull));
          const bumped = this.bumpProjectVersionFiles();
          nextVer = bumped.nextVer;
          runRec.steps.push(`🏷️ Đã nâng phiên bản: v${bumped.oldVer} → v${nextVer}`);
        }
        const commitMsg = `fix(auto-heal): ${issue.title.slice(0, 72)}${nextVer ? ` (v${nextVer})` : ''}`;
        runRec.steps.push('🚀 Đang kiểm tra bảo mật Secret Guard & Publish bản mới lên GitHub...');
        const pubRes = await this.autoPush.pushNow({ trigger: 'self-evolve', customMessage: commitMsg });
        if (pubRes.ok && pubRes.pushed) {
          issue.status = 'published';
          issue.publishedCommit = pubRes.commit || '';
          issue.publishedVersion = nextVer;
          runRec.publishedCommit = pubRes.commit || '';
          runRec.publishedVersion = nextVer;
          runRec.steps.push(`🚀 Publish GitHub thành công (${pubRes.commit})! Các máy khác sẽ tự cập nhật phiên bản mới.`);
        } else {
          runRec.steps.push(`⚠️ Đã sửa & test OK tại máy, nhưng chưa push GitHub được: ${pubRes.error || pubRes.message}`);
        }
      }

      runRec.status = issue.status === 'published' ? 'published' : 'verified';
      runRec.finishedAt = new Date().toISOString();
      this.save();

      try {
        this.worklog?.addReport({
          nodeId: cfg.nodeId || '',
          nodeName: cfg.nodeName || 'Hub',
          agent: 'Self-Evolve AI',
          engine: 'self-evolve',
          title: `Tự sửa lỗi: ${issue.title.slice(0, 80)}`,
          report: `${issue.fixSummary}\nFiles: ${modifiedFiles.join(', ')}\n${issue.publishedCommit ? `GitHub Commit: ${issue.publishedCommit} (v${issue.publishedVersion})` : ''}`,
          status: 'done',
          durationMs: Date.now() - startedAt,
          modifiedFiles,
          source: 'self-evolve'
        });
      } catch {}

      await this.cloudHub?.notifyEvent('watchdog', {
        title: `🛠️ TunLink AI Tự Sửa & ${issue.status === 'published' ? `Publish v${issue.publishedVersion}` : 'Test OK'}`,
        message: `Sự cố: ${issue.title}\nSửa: ${issue.fixSummary}\nFiles: ${modifiedFiles.join(', ')}${issue.publishedCommit ? `\nGitHub Commit: ${issue.publishedCommit}` : ''}`
      }).catch(() => {});

      return { ok: true, issue, run: runRec };
    } catch (err) {
      rollbackAll();
      issue.status = 'failed';
      issue.lastError = err.message;
      runRec.status = 'error';
      runRec.steps.push(`❌ Lỗi (đã hoàn tác an toàn): ${err.message}`);
      runRec.finishedAt = new Date().toISOString();
      this.save();
      return { ok: false, error: err.message, issue, run: runRec };
    } finally {
      this.fixingIssueId = null;
    }
  }
}
