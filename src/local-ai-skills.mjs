import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { detectProjectHarnessRecommendation } from './dev-worktree.mjs';

export const SKILL_RULE_LIMITS = {
  maxSkills: 100,
  maxRules: 100,
  maxContentChars: 16 * 1024,
  maxNameChars: 100,
  maxDescChars: 300
};

export const BUILTIN_SKILL_TEMPLATES = [
  {
    id: 'skill-code-reviewer',
    icon: '🔍',
    name: 'Code Reviewer Chuyên sâu',
    description: 'Kiểm tra bug tiềm ẩn, bảo mật, xử lý lỗi và hiệu năng trước khi đề xuất sửa code.',
    triggerKeywords: ['review', 'code', 'bug', 'lỗi', 'audit'],
    content: [
      'Khi kiểm tra hoặc sửa mã nguồn:',
      '1. Kiểm tra kỹ lỗ hổng bảo mật (SQL/Command injection, XSS, path traversal, rò rỉ token).',
      '2. Rà soát các trường hợp biên (null/undefined, mảng rỗng, timeout mạng, lỗi ghi file).',
      '3. Đánh dấu rõ mức độ nghiêm trọng (Critical / Warning / Suggestion) và chỉ ra đúng tên tệp, hàm liên quan.',
      '4. Đề xuất bản sửa tối giản, sạch sẽ, không trùng lặp logic.'
    ].join('\n')
  },
  {
    id: 'skill-devops-linux',
    icon: '🐧',
    name: 'DevOps & Linux Sysadmin',
    description: 'Chuyên gia cấu hình systemd, Docker, Nginx, Cloudflare Tunnel, SSH và chẩn đoán server Linux.',
    triggerKeywords: ['linux', 'docker', 'systemd', 'nginx', 'cloudflare', 'server', 'ssh'],
    content: [
      'Khi xử lý hệ thống Linux & hạ tầng:',
      '1. Kiểm tra trạng thái dịch vụ (systemd user/system), cổng đang mở và log gần nhất trước khi đổi cấu hình.',
      '2. Luôn giữ nguyên cấu hình đang chạy ổn định hoặc tạo bản sao lưu trước khi chỉnh file hệ thống.',
      '3. Với Cloudflare Tunnel / Nginx / Docker, giải thích rõ luồng mạng và kiểm tra healthcheck sau khi khởi động lại.'
    ].join('\n')
  },
  {
    id: 'skill-clean-writer',
    icon: '✍️',
    name: 'Trả lời Gọn gàng & Dễ nghe',
    description: 'Tóm tắt súc tích, câu văn tự nhiên để vừa dễ đọc bằng mắt vừa dễ nghe bằng giọng AI.',
    triggerKeywords: [],
    content: [
      'Khi trình bày câu trả lời cho người dùng:',
      '1. Mở đầu bằng kết luận trực diện (đã làm được gì hoặc nguyên nhân chính là gì) trong 1–2 câu.',
      '2. Tách biệt phần giải thích dễ hiểu với các đoạn mã lệnh dài hoặc cấu trúc thư mục.',
      '3. Không liệt kê dài dòng chuỗi hash, log thô hoặc đường dẫn lặp lại không cần thiết.'
    ].join('\n')
  },
  {
    id: 'skill-android-builder',
    icon: '📱',
    name: 'Android & APK Assistant',
    description: 'Hỗ trợ build APK Gradle/Rust, cấp quyền ADB, Accessibility và tối ưu chạy nền trên Android.',
    triggerKeywords: ['android', 'apk', 'gradle', 'adb', 'kotlin', 'điện thoại'],
    content: [
      'Khi làm việc với ứng dụng Android:',
      '1. Kiểm tra `AndroidManifest.xml`, quyền chạy nền, Foreground Service, Battery Optimization và chữ ký APK.',
      '2. Xử lý an toàn các thay đổi giữa các phiên bản Android SDK (đặc biệt Android 12–15).',
      '3. Với ADB / cài đặt APK từ xa, luôn kiểm tra trạng thái kết nối thiết bị và tên package chính xác.'
    ].join('\n')
  },
  {
    id: 'skill-sql-data',
    icon: '📊',
    name: 'Phân tích Dữ liệu & SQL',
    description: 'Thiết kế truy vấn SQL tối ưu index, tránh khóa bảng và đọc hiểu dữ liệu rõ ràng.',
    triggerKeywords: ['sql', 'database', 'postgres', 'mysql', 'sqlite', 'dữ liệu'],
    content: [
      'Khi viết hoặc tối ưu truy vấn cơ sở dữ liệu:',
      '1. Luôn dùng parameterized query, không nối chuỗi trực tiếp để tránh SQL Injection.',
      '2. Kiểm tra điều kiện WHERE / JOIN / INDEX, tránh `SELECT *` trên bảng lớn khi không cần thiết.',
      '3. Cảnh báo rõ nếu có thao tác thay đổi schema hoặc xóa/cập nhật hàng loạt.'
    ].join('\n')
  }
];

export const BUILTIN_RULE_TEMPLATES = [
  {
    id: 'rule-vietnamese-concise',
    icon: '🇻🇳',
    name: 'Luôn trả lời tiếng Việt ngắn gọn, rõ ràng',
    priority: 'always',
    content: 'Luôn phản hồi bằng tiếng Việt tự nhiên, rõ ràng, đi thẳng vào trọng tâm; chỉ giữ nguyên tiếng Anh đối với tên riêng, tên hàm, hoặc thuật ngữ kỹ thuật chuẩn.'
  },
  {
    id: 'rule-safe-commands',
    icon: '🛡️',
    name: 'Không chạy lệnh phá hủy nếu chưa xác nhận',
    priority: 'always',
    content: 'Không tự ý thực thi hoặc đề xuất chạy các lệnh xóa dữ liệu (`rm -rf`, `DROP TABLE`, `git reset --hard`, `git push --force`) nếu chưa nêu rõ rủi ro và được người dùng xác nhận.'
  },
  {
    id: 'rule-no-secrets',
    icon: '🔐',
    name: 'Tuyệt đối không làm lộ API Key / mật khẩu',
    priority: 'always',
    content: 'Không bao giờ in nguyên văn API Key, token, mật khẩu, private key hoặc nội dung file `.env` / `.vault.json` ra khung chat.'
  },
  {
    id: 'rule-separate-code',
    icon: '📄',
    name: 'Giải thích dễ hiểu trước, đặt mã lệnh trong khối riêng',
    priority: 'high',
    content: 'Luôn viết phần giải thích bằng ngôn ngữ đời thường trước; mọi đoạn mã hoặc lệnh terminal đặt riêng trong fenced code block để người dùng có thể ẩn/hiện tùy ý.'
  },
  {
    id: 'rule-verify-before-done',
    icon: '✅',
    name: 'Luôn tự kiểm tra cú pháp & test trước khi báo xong',
    priority: 'high',
    content: 'Sau khi chỉnh sửa mã nguồn hoặc cấu hình, phải kiểm tra cú pháp (`node --check`), chạy test liên quan và chỉ báo kết quả đúng với những gì đã thực sự kiểm chứng.'
  }
];

function slugifySkillName(raw) {
  const ascii = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (ascii || 'skill').slice(0, 48);
}

function cleanShortText(raw, maxLen) {
  return String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function normalizeTriggerKeywords(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : String(raw || '').split(/[,;\n]+/);
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const clean = cleanShortText(item, 48).toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

function normalizePriority(raw) {
  const p = String(raw || 'high').trim().toLowerCase();
  if (p === 'always' || p === 'high' || p === 'normal') return p;
  return 'high';
}

function normalizeScope(rawScope, rawProjectKey = '') {
  const s = String(rawScope || 'global').trim().toLowerCase();
  const pk = cleanShortText(rawProjectKey, 160);
  if (s === 'project' && pk && pk !== '__global__') {
    return { scope: 'project', projectKey: pk };
  }
  return { scope: 'global', projectKey: '' };
}

export function parseMarkdownSkillOrRule(rawMarkdown, { kind = 'skill', filename = '' } = {}) {
  const text = String(rawMarkdown || '').replace(/\r\n/g, '\n');
  let frontmatter = {};
  let body = text;

  const fmMatch = text.match(/^---\s*\n([\s\S]*?)\n---\s*(?:\n([\s\S]*))?$/);
  if (fmMatch) {
    body = fmMatch[2] || '';
    for (const line of fmMatch[1].split('\n')) {
      const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (!kv) continue;
      const k = kv[1].trim().toLowerCase();
      let v = kv[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      frontmatter[k] = v;
    }
  }

  let headingTitle = '';
  const bodyLines = body.split('\n');
  if (bodyLines[0] && /^#\s+(.+)$/.test(bodyLines[0].trim())) {
    headingTitle = bodyLines[0].trim().replace(/^#\s+/, '').trim();
    body = bodyLines.slice(1).join('\n');
  }

  const baseFilename = String(filename || '')
    .split(/[\\/]/)
    .pop()
    .replace(/\.(?:md|txt)$/i, '')
    .replace(/^skill$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();

  const name = cleanShortText(
    frontmatter.name || headingTitle || baseFilename || (kind === 'rule' ? 'Rule tùy chỉnh' : 'Skill tùy chỉnh'),
    SKILL_RULE_LIMITS.maxNameChars
  );
  const description = cleanShortText(frontmatter.description || frontmatter.desc || '', SKILL_RULE_LIMITS.maxDescChars);
  const icon = cleanShortText(frontmatter.icon || (kind === 'rule' ? '🛡️' : '⚡'), 8) || (kind === 'rule' ? '🛡️' : '⚡');
  const priority = normalizePriority(frontmatter.priority || 'high');

  let rawTriggers = frontmatter.triggers || frontmatter.keywords || '';
  if (rawTriggers.startsWith('[') && rawTriggers.endsWith(']')) {
    rawTriggers = rawTriggers.slice(1, -1).replace(/["']/g, '');
  }
  const triggerKeywords = normalizeTriggerKeywords(rawTriggers);
  const content = body.trim().slice(0, SKILL_RULE_LIMITS.maxContentChars);

  return {
    name,
    description,
    icon,
    triggerKeywords,
    priority,
    content
  };
}

export class LocalAiSkillManager {
  constructor({ dataDir = DATA_DIR } = {}) {
    this.dataDir = dataDir || DATA_DIR;
    this.statePath = path.join(this.dataDir, 'local-ai-skills.json');
    this.state = this._loadState();
  }

  _loadState() {
    try {
      if (!fs.existsSync(this.statePath)) {
        return { skills: [], rules: [], projectProfiles: {} };
      }
      const raw = fs.readFileSync(this.statePath, 'utf8');
      const parsed = JSON.parse(raw || '{}');
      return {
        skills: Array.isArray(parsed.skills) ? parsed.skills : [],
        rules: Array.isArray(parsed.rules) ? parsed.rules : [],
        projectProfiles: parsed.projectProfiles && typeof parsed.projectProfiles === 'object' && !Array.isArray(parsed.projectProfiles)
          ? parsed.projectProfiles
          : {}
      };
    } catch {
      return { skills: [], rules: [], projectProfiles: {} };
    }
  }

  _normalizeProfileKey(workspaceKey = '') {
    const k = cleanShortText(workspaceKey, 160);
    return !k || k === '__global__' ? '__global__' : k;
  }

  _sanitizeProfile(raw = {}, key = '__global__') {
    const h = raw?.harness && typeof raw.harness === 'object' ? raw.harness : {};
    const rawProtected = h.protectedPaths !== undefined ? h.protectedPaths : raw.protectedPaths;
    const protectedPaths = Array.isArray(rawProtected)
      ? rawProtected.map((p) => cleanShortText(p, 120)).filter(Boolean).slice(0, 30)
      : (typeof rawProtected === 'string'
        ? rawProtected.split(/[,\n]+/).map((p) => cleanShortText(p, 120)).filter(Boolean).slice(0, 30)
        : []);
    const rawRepairs = h.maxRepairRounds ?? raw.maxRepairRounds;
    const maxRepairRounds = rawRepairs !== undefined && rawRepairs !== ''
      ? Math.max(0, Math.min(5, Math.round(Number(rawRepairs) || 0)))
      : 2;
    const rawCtx = h.preferredNumCtx ?? raw.preferredNumCtx;
    const nCtx = Number(rawCtx) || 0;
    const preferredNumCtx = nCtx === 0 ? 0 : (nCtx >= 1024 && nCtx <= 1048576 ? Math.round(nCtx) : 0);
    const rawEngine = cleanShortText(h.preferredEngine ?? raw.preferredEngine ?? 'auto', 40).toLowerCase();
    const preferredEngine = ['auto', 'local-ai', 'auto-rotate', 'external-api'].includes(rawEngine) ? rawEngine : 'auto';
    return {
      workspaceKey: key,
      harness: {
        stackLabel: cleanShortText(h.stackLabel ?? raw.stackLabel ?? '', 80),
        testCommand: cleanShortText(h.testCommand ?? raw.testCommand ?? '', 260),
        buildCommand: cleanShortText(h.buildCommand ?? raw.buildCommand ?? '', 260),
        lintCommand: cleanShortText(h.lintCommand ?? raw.lintCommand ?? '', 260),
        verifyChecklist: String(h.verifyChecklist ?? raw.verifyChecklist ?? '').trim().slice(0, 6000),
        autoVerify: h.autoVerify !== undefined ? Boolean(h.autoVerify) : (raw.autoVerify !== undefined ? Boolean(raw.autoVerify) : true),
        worktreeIsolation: h.worktreeIsolation !== undefined ? Boolean(h.worktreeIsolation) : (raw.worktreeIsolation !== undefined ? Boolean(raw.worktreeIsolation) : true),
        seedUpstreamPatches: h.seedUpstreamPatches !== undefined ? Boolean(h.seedUpstreamPatches) : (raw.seedUpstreamPatches !== undefined ? Boolean(raw.seedUpstreamPatches) : true),
        maxRepairRounds,
        protectedPaths,
        preferredEngine,
        preferredModel: cleanShortText(h.preferredModel ?? raw.preferredModel ?? '', 120),
        preferredNumCtx,
        obsidianSync: h.obsidianSync !== undefined ? Boolean(h.obsidianSync) : (raw.obsidianSync !== undefined ? Boolean(raw.obsidianSync) : true)
      },
      userNotes: String(raw?.userNotes ?? '').trim().slice(0, SKILL_RULE_LIMITS.maxContentChars),
      includeMatrixInPrompt: raw?.includeMatrixInPrompt !== undefined ? Boolean(raw.includeMatrixInPrompt) : true,
      cachedMatrixSummary: String(raw?.cachedMatrixSummary ?? '').trim().slice(0, 4096),
      updatedAt: raw?.updatedAt || null
    };
  }

  getProjectProfile(workspaceKey = '') {
    if (!this.state.projectProfiles || typeof this.state.projectProfiles !== 'object') {
      this.state.projectProfiles = {};
    }
    const key = this._normalizeProfileKey(workspaceKey);
    return this._sanitizeProfile(this.state.projectProfiles[key] || {}, key);
  }

  upsertProjectProfile(workspaceKey = '', payload = {}) {
    if (!this.state.projectProfiles || typeof this.state.projectProfiles !== 'object') {
      this.state.projectProfiles = {};
    }
    const key = this._normalizeProfileKey(workspaceKey);
    const prev = this.getProjectProfile(key);
    const next = this._sanitizeProfile({
      harness: {
        ...prev.harness,
        ...(payload.harness && typeof payload.harness === 'object' ? payload.harness : {}),
        ...(payload.stackLabel !== undefined ? { stackLabel: payload.stackLabel } : {}),
        ...(payload.testCommand !== undefined ? { testCommand: payload.testCommand } : {}),
        ...(payload.buildCommand !== undefined ? { buildCommand: payload.buildCommand } : {}),
        ...(payload.lintCommand !== undefined ? { lintCommand: payload.lintCommand } : {}),
        ...(payload.verifyChecklist !== undefined ? { verifyChecklist: payload.verifyChecklist } : {}),
        ...(payload.autoVerify !== undefined ? { autoVerify: payload.autoVerify } : {}),
        ...(payload.worktreeIsolation !== undefined ? { worktreeIsolation: payload.worktreeIsolation } : {}),
        ...(payload.seedUpstreamPatches !== undefined ? { seedUpstreamPatches: payload.seedUpstreamPatches } : {}),
        ...(payload.maxRepairRounds !== undefined ? { maxRepairRounds: payload.maxRepairRounds } : {}),
        ...(payload.protectedPaths !== undefined ? { protectedPaths: payload.protectedPaths } : {}),
        ...(payload.preferredEngine !== undefined ? { preferredEngine: payload.preferredEngine } : {}),
        ...(payload.preferredModel !== undefined ? { preferredModel: payload.preferredModel } : {}),
        ...(payload.preferredNumCtx !== undefined ? { preferredNumCtx: payload.preferredNumCtx } : {}),
        ...(payload.obsidianSync !== undefined ? { obsidianSync: payload.obsidianSync } : {})
      },
      userNotes: payload.userNotes !== undefined ? payload.userNotes : prev.userNotes,
      includeMatrixInPrompt: payload.includeMatrixInPrompt !== undefined ? payload.includeMatrixInPrompt : prev.includeMatrixInPrompt,
      cachedMatrixSummary: prev.cachedMatrixSummary,
      updatedAt: new Date().toISOString()
    }, key);
    this.state.projectProfiles[key] = next;
    this._saveState();
    return next;
  }

  autoAllocateProjectHarness(workspaceKey = '', projectPath = '', { force = false } = {}) {
    const key = this._normalizeProfileKey(workspaceKey);
    const rec = detectProjectHarnessRecommendation(projectPath);
    const existing = this.getProjectProfile(key);
    const h = existing.harness || {};
    const hasCustom = Boolean(existing.updatedAt);
    const merged = force || !hasCustom
      ? rec
      : {
          stackLabel: h.stackLabel || rec.stackLabel,
          testCommand: h.testCommand || rec.testCommand,
          buildCommand: h.buildCommand || rec.buildCommand,
          lintCommand: h.lintCommand || rec.lintCommand,
          verifyChecklist: h.verifyChecklist || rec.verifyChecklist,
          autoVerify: h.autoVerify !== undefined ? h.autoVerify : rec.autoVerify,
          worktreeIsolation: h.worktreeIsolation !== undefined ? h.worktreeIsolation : rec.worktreeIsolation,
          seedUpstreamPatches: h.seedUpstreamPatches !== undefined ? h.seedUpstreamPatches : rec.seedUpstreamPatches,
          maxRepairRounds: h.maxRepairRounds ?? rec.maxRepairRounds,
          protectedPaths: Array.isArray(h.protectedPaths) && h.protectedPaths.length > 0 ? h.protectedPaths : rec.protectedPaths,
          preferredEngine: h.preferredEngine && h.preferredEngine !== 'auto' ? h.preferredEngine : rec.preferredEngine,
          preferredModel: h.preferredModel || rec.preferredModel,
          preferredNumCtx: h.preferredNumCtx || rec.preferredNumCtx,
          obsidianSync: h.obsidianSync !== undefined ? h.obsidianSync : rec.obsidianSync
        };
    const saved = this.upsertProjectProfile(key, { harness: merged });
    return { ok: true, workspaceKey: key, recommendation: rec, profile: saved };
  }

  updateCachedMatrixSummary(workspaceKey = '', promptSummary = '') {
    if (!this.state.projectProfiles || typeof this.state.projectProfiles !== 'object') {
      this.state.projectProfiles = {};
    }
    const key = this._normalizeProfileKey(workspaceKey);
    if (key === '__global__') return null;
    const prev = this.getProjectProfile(key);
    const cleanSummary = String(promptSummary || '').trim().slice(0, 4096);
    if (prev.cachedMatrixSummary === cleanSummary) return prev;
    const next = {
      ...prev,
      cachedMatrixSummary: cleanSummary,
      updatedAt: prev.updatedAt || new Date().toISOString()
    };
    this.state.projectProfiles[key] = next;
    this._saveState();
    return next;
  }

  autoAllocateProjectHarness(workspaceKey = '', projectPath = '', { force = false } = {}) {
    const key = this._normalizeProfileKey(workspaceKey);
    const rec = detectProjectHarnessRecommendation(projectPath);
    const existing = this.getProjectProfile(key);
    const h = existing.harness || {};
    const hasCustom = Boolean(existing.updatedAt);
    const merged = force || !hasCustom
      ? rec
      : {
          stackLabel: h.stackLabel || rec.stackLabel,
          testCommand: h.testCommand || rec.testCommand,
          buildCommand: h.buildCommand || rec.buildCommand,
          lintCommand: h.lintCommand || rec.lintCommand,
          verifyChecklist: h.verifyChecklist || rec.verifyChecklist,
          autoVerify: h.autoVerify !== undefined ? h.autoVerify : rec.autoVerify,
          worktreeIsolation: h.worktreeIsolation !== undefined ? h.worktreeIsolation : rec.worktreeIsolation,
          seedUpstreamPatches: h.seedUpstreamPatches !== undefined ? h.seedUpstreamPatches : rec.seedUpstreamPatches,
          maxRepairRounds: h.maxRepairRounds ?? rec.maxRepairRounds,
          protectedPaths: Array.isArray(h.protectedPaths) && h.protectedPaths.length > 0 ? h.protectedPaths : rec.protectedPaths,
          preferredEngine: h.preferredEngine && h.preferredEngine !== 'auto' ? h.preferredEngine : rec.preferredEngine,
          preferredModel: h.preferredModel || rec.preferredModel,
          preferredNumCtx: h.preferredNumCtx || rec.preferredNumCtx,
          obsidianSync: h.obsidianSync !== undefined ? h.obsidianSync : rec.obsidianSync
        };
    const saved = this.upsertProjectProfile(key, { harness: merged });
    return { ok: true, workspaceKey: key, recommendation: rec, profile: saved };
  }

  _saveState() {
    if (this.dataDir === DATA_DIR) ensureDataDir();
    else fs.mkdirSync(this.dataDir, { recursive: true });
    const tmpPath = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.statePath);
  }

  _matchesScope(item, workspaceKey = '') {
    if (!item || !item.enabled) return false;
    if (item.scope !== 'project') return true;
    const ws = cleanShortText(workspaceKey, 160);
    return Boolean(ws && ws !== '__global__' && item.projectKey === ws);
  }

  getPublicState({ workspaceKey = '' } = {}) {
    const activeSkills = this.state.skills.filter((s) => this._matchesScope(s, workspaceKey)).length;
    const activeRules = this.state.rules.filter((r) => this._matchesScope(r, workspaceKey)).length;
    const profile = this.getProjectProfile(workspaceKey);
    const globalProfile = this.getProjectProfile('__global__');
    const hasHarness = Boolean(
      profile.harness.testCommand ||
      profile.harness.buildCommand ||
      profile.harness.lintCommand ||
      profile.harness.verifyChecklist ||
      globalProfile.harness.testCommand ||
      globalProfile.harness.buildCommand ||
      globalProfile.harness.lintCommand ||
      globalProfile.harness.verifyChecklist
    );
    const hasUserNotes = Boolean(profile.userNotes || globalProfile.userNotes);
    return {
      ok: true,
      skills: this.state.skills,
      rules: this.state.rules,
      profile,
      globalProfile,
      templates: {
        skills: BUILTIN_SKILL_TEMPLATES,
        rules: BUILTIN_RULE_TEMPLATES
      },
      activeCounts: {
        skills: activeSkills,
        rules: activeRules,
        hasHarness,
        hasUserNotes,
        total: activeSkills + activeRules + (hasHarness ? 1 : 0) + (hasUserNotes ? 1 : 0)
      }
    };
  }

  upsertSkill(payload = {}) {
    const cleanId = cleanShortText(payload.id, 80);
    const name = cleanShortText(payload.name, SKILL_RULE_LIMITS.maxNameChars);
    const content = String(payload.content || '').trim().slice(0, SKILL_RULE_LIMITS.maxContentChars);
    if (!name) throw new Error('Vui lòng nhập tên Skill.');
    if (!content) throw new Error('Vui lòng nhập nội dung hướng dẫn cho Skill.');

    const existingIdx = cleanId ? this.state.skills.findIndex((s) => s.id === cleanId) : -1;
    if (existingIdx === -1 && this.state.skills.length >= SKILL_RULE_LIMITS.maxSkills) {
      throw new Error(`Đã đạt giới hạn tối đa ${SKILL_RULE_LIMITS.maxSkills} Skill.`);
    }

    const { scope, projectKey } = normalizeScope(payload.scope, payload.projectKey);
    const now = new Date().toISOString();
    const prev = existingIdx >= 0 ? this.state.skills[existingIdx] : null;
    const id = prev?.id || (cleanId || `skill-${crypto.randomBytes(5).toString('hex')}`);

    const entry = {
      id,
      name,
      slug: slugifySkillName(payload.slug || name),
      icon: cleanShortText(payload.icon || prev?.icon || '⚡', 8) || '⚡',
      description: cleanShortText(payload.description ?? prev?.description ?? '', SKILL_RULE_LIMITS.maxDescChars),
      triggerKeywords: normalizeTriggerKeywords(payload.triggerKeywords ?? payload.triggers ?? prev?.triggerKeywords ?? []),
      content,
      scope,
      projectKey,
      enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : (prev ? Boolean(prev.enabled) : true),
      builtinTemplateId: cleanShortText(payload.builtinTemplateId ?? prev?.builtinTemplateId ?? '', 80),
      createdAt: prev?.createdAt || now,
      updatedAt: now
    };

    if (existingIdx >= 0) this.state.skills[existingIdx] = entry;
    else this.state.skills.unshift(entry);
    this._saveState();
    return entry;
  }

  toggleSkill(id, enabled) {
    const cleanId = cleanShortText(id, 80);
    const item = this.state.skills.find((s) => s.id === cleanId);
    if (!item) throw new Error('Không tìm thấy Skill.');
    item.enabled = enabled !== undefined ? Boolean(enabled) : !item.enabled;
    item.updatedAt = new Date().toISOString();
    this._saveState();
    return item;
  }

  deleteSkill(id) {
    const cleanId = cleanShortText(id, 80);
    const before = this.state.skills.length;
    this.state.skills = this.state.skills.filter((s) => s.id !== cleanId);
    if (this.state.skills.length === before) throw new Error('Không tìm thấy Skill để xóa.');
    this._saveState();
    return { ok: true, id: cleanId };
  }

  upsertRule(payload = {}) {
    const cleanId = cleanShortText(payload.id, 80);
    const name = cleanShortText(payload.name, SKILL_RULE_LIMITS.maxNameChars);
    const content = String(payload.content || '').trim().slice(0, SKILL_RULE_LIMITS.maxContentChars);
    if (!name) throw new Error('Vui lòng nhập tên Rule.');
    if (!content) throw new Error('Vui lòng nhập nội dung quy tắc (Rule).');

    const existingIdx = cleanId ? this.state.rules.findIndex((r) => r.id === cleanId) : -1;
    if (existingIdx === -1 && this.state.rules.length >= SKILL_RULE_LIMITS.maxRules) {
      throw new Error(`Đã đạt giới hạn tối đa ${SKILL_RULE_LIMITS.maxRules} Rule.`);
    }

    const { scope, projectKey } = normalizeScope(payload.scope, payload.projectKey);
    const now = new Date().toISOString();
    const prev = existingIdx >= 0 ? this.state.rules[existingIdx] : null;
    const id = prev?.id || (cleanId || `rule-${crypto.randomBytes(5).toString('hex')}`);

    const entry = {
      id,
      name,
      icon: cleanShortText(payload.icon || prev?.icon || '🛡️', 8) || '🛡️',
      priority: normalizePriority(payload.priority ?? prev?.priority ?? 'high'),
      content,
      scope,
      projectKey,
      enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : (prev ? Boolean(prev.enabled) : true),
      builtinTemplateId: cleanShortText(payload.builtinTemplateId ?? prev?.builtinTemplateId ?? '', 80),
      createdAt: prev?.createdAt || now,
      updatedAt: now
    };

    if (existingIdx >= 0) this.state.rules[existingIdx] = entry;
    else this.state.rules.unshift(entry);
    this._saveState();
    return entry;
  }

  toggleRule(id, enabled) {
    const cleanId = cleanShortText(id, 80);
    const item = this.state.rules.find((r) => r.id === cleanId);
    if (!item) throw new Error('Không tìm thấy Rule.');
    item.enabled = enabled !== undefined ? Boolean(enabled) : !item.enabled;
    item.updatedAt = new Date().toISOString();
    this._saveState();
    return item;
  }

  deleteRule(id) {
    const cleanId = cleanShortText(id, 80);
    const before = this.state.rules.length;
    this.state.rules = this.state.rules.filter((r) => r.id !== cleanId);
    if (this.state.rules.length === before) throw new Error('Không tìm thấy Rule để xóa.');
    this._saveState();
    return { ok: true, id: cleanId };
  }

  installTemplate(kind, templateId, { scope = 'global', projectKey = '' } = {}) {
    const cleanKind = String(kind || '').toLowerCase() === 'rule' ? 'rule' : 'skill';
    const normScope = normalizeScope(scope, projectKey);
    if (cleanKind === 'rule') {
      const tpl = BUILTIN_RULE_TEMPLATES.find((t) => t.id === templateId);
      if (!tpl) throw new Error(`Không tìm thấy mẫu Rule "${templateId}".`);
      const existing = this.state.rules.find(
        (r) => r.builtinTemplateId === tpl.id && r.scope === normScope.scope && r.projectKey === normScope.projectKey
      );
      return this.upsertRule({
        id: existing?.id || '',
        name: tpl.name,
        icon: tpl.icon,
        priority: tpl.priority,
        content: tpl.content,
        scope: normScope.scope,
        projectKey: normScope.projectKey,
        builtinTemplateId: tpl.id,
        enabled: true
      });
    }

    const tpl = BUILTIN_SKILL_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) throw new Error(`Không tìm thấy mẫu Skill "${templateId}".`);
    const existing = this.state.skills.find(
      (s) => s.builtinTemplateId === tpl.id && s.scope === normScope.scope && s.projectKey === normScope.projectKey
    );
    return this.upsertSkill({
      id: existing?.id || '',
      name: tpl.name,
      icon: tpl.icon,
      description: tpl.description,
      triggerKeywords: tpl.triggerKeywords,
      content: tpl.content,
      scope: normScope.scope,
      projectKey: normScope.projectKey,
      builtinTemplateId: tpl.id,
      enabled: true
    });
  }

  importMarkdown({ kind = 'skill', filename = '', content = '', scope = 'global', projectKey = '' } = {}) {
    const parsed = parseMarkdownSkillOrRule(content, { kind, filename });
    if (!parsed.content) {
      throw new Error('Nội dung file Markdown trống.');
    }
    if (String(kind || '').toLowerCase() === 'rule') {
      return this.upsertRule({
        name: parsed.name,
        icon: parsed.icon,
        priority: parsed.priority,
        content: parsed.content,
        scope,
        projectKey,
        enabled: true
      });
    }
    return this.upsertSkill({
      name: parsed.name,
      icon: parsed.icon,
      description: parsed.description,
      triggerKeywords: parsed.triggerKeywords,
      content: parsed.content,
      scope,
      projectKey,
      enabled: true
    });
  }

  getEffectiveHarness(workspaceKey = '') {
    const normKey = this._normalizeProfileKey(workspaceKey);
    const globalProfile = this.getProjectProfile('__global__');
    const projProfile = normKey !== '__global__' ? this.getProjectProfile(normKey) : null;
    const ph = projProfile?.harness || {};
    const gh = globalProfile.harness || {};
    const mergedProtected = Array.from(new Set([
      ...(Array.isArray(gh.protectedPaths) ? gh.protectedPaths : []),
      ...(Array.isArray(ph.protectedPaths) ? ph.protectedPaths : [])
    ]));
    return {
      stackLabel: ph.stackLabel || gh.stackLabel || '',
      testCommand: ph.testCommand || gh.testCommand || '',
      buildCommand: ph.buildCommand || gh.buildCommand || '',
      lintCommand: ph.lintCommand || gh.lintCommand || '',
      verifyChecklist: [gh.verifyChecklist, ph.verifyChecklist].filter(Boolean).join('\n'),
      autoVerify: projProfile ? ph.autoVerify !== false : gh.autoVerify !== false,
      worktreeIsolation: projProfile ? ph.worktreeIsolation !== false : gh.worktreeIsolation !== false,
      seedUpstreamPatches: projProfile ? ph.seedUpstreamPatches !== false : gh.seedUpstreamPatches !== false,
      maxRepairRounds: ph.maxRepairRounds ?? gh.maxRepairRounds ?? 2,
      protectedPaths: mergedProtected,
      preferredEngine: ph.preferredEngine && ph.preferredEngine !== 'auto' ? ph.preferredEngine : (gh.preferredEngine || 'auto'),
      preferredModel: ph.preferredModel || gh.preferredModel || '',
      preferredNumCtx: ph.preferredNumCtx || gh.preferredNumCtx || 0,
      obsidianSync: projProfile ? ph.obsidianSync !== false : gh.obsidianSync !== false
    };
  }

  buildPromptContext({ instruction = '', workspaceKey = '', maxChars = 7600, matrixSummary = '' } = {}) {
    const cap = Math.max(400, Number(maxChars) || 7600);
    const lowInst = String(instruction || '').toLowerCase();

    const priorityRank = { always: 0, high: 1, normal: 2 };
    const matchedRules = this.state.rules
      .filter((r) => this._matchesScope(r, workspaceKey))
      .sort((a, b) => (priorityRank[a.priority] ?? 2) - (priorityRank[b.priority] ?? 2));

    const matchedSkills = this.state.skills.filter((s) => {
      if (!this._matchesScope(s, workspaceKey)) return false;
      const kws = Array.isArray(s.triggerKeywords) ? s.triggerKeywords : [];
      if (kws.length === 0) return true;
      if (s.slug && new RegExp(`(?:^|\\s)\\/${s.slug}(?:$|\\s|[.,!?])`, 'i').test(lowInst)) return true;
      return kws.some((kw) => kw && lowInst.includes(String(kw).toLowerCase()));
    });

    const normKey = this._normalizeProfileKey(workspaceKey);
    const globalProfile = this.getProjectProfile('__global__');
    const projProfile = normKey !== '__global__' ? this.getProjectProfile(normKey) : null;

    const notesParts = [
      globalProfile.userNotes ? `[Toàn cục]\n${globalProfile.userNotes}` : '',
      projProfile?.userNotes ? `[Dự án hiện tại]\n${projProfile.userNotes}` : ''
    ].filter(Boolean);

    const activeHarness = this.getEffectiveHarness(workspaceKey);
    const harnessLines = [
      activeHarness.stackLabel ? `- Stack dự án: ${activeHarness.stackLabel}` : '',
      activeHarness.testCommand ? `- Lệnh Test: \`${activeHarness.testCommand}\`` : '',
      activeHarness.buildCommand ? `- Lệnh Build / Check: \`${activeHarness.buildCommand}\`` : '',
      activeHarness.lintCommand ? `- Lệnh Lint: \`${activeHarness.lintCommand}\`` : '',
      activeHarness.preferredEngine && activeHarness.preferredEngine !== 'auto'
        ? `- Engine ưu tiên: \`${activeHarness.preferredEngine}\`${activeHarness.preferredModel ? ` (${activeHarness.preferredModel})` : ''} • maxRepairRounds=${activeHarness.maxRepairRounds}`
        : '',
      Array.isArray(activeHarness.protectedPaths) && activeHarness.protectedPaths.length > 0
        ? `- Vùng cấm sửa bừa: ${activeHarness.protectedPaths.map((p) => `\`${p}\``).join(', ')}`
        : '',
      activeHarness.verifyChecklist ? `- Checklist kiểm chứng:\n${activeHarness.verifyChecklist}` : '',
      (activeHarness.testCommand || activeHarness.buildCommand || activeHarness.lintCommand || activeHarness.verifyChecklist) && activeHarness.autoVerify
        ? '- Yêu cầu: Luôn đối chiếu/kiểm chứng đầy đủ theo Harness trên (áp dụng đồng nhất cho Local AI, API và CLI) trước khi kết luận xong.'
        : ''
    ].filter(Boolean);

    const effectiveMatrix = (projProfile ? projProfile.includeMatrixInPrompt : globalProfile.includeMatrixInPrompt)
      ? String(matrixSummary || projProfile?.cachedMatrixSummary || '').trim()
      : '';

    if (matchedRules.length === 0 && matchedSkills.length === 0 && notesParts.length === 0 && harnessLines.length === 0 && !effectiveMatrix) {
      return '';
    }

    const sections = [];
    if (notesParts.length > 0) {
      sections.push(`## 📝 LƯU Ý QUAN TRỌNG TỪ NGƯỜI DÙNG (USER NOTES)\n${notesParts.join('\n\n')}`);
    }
    if (harnessLines.length > 0) {
      sections.push(`## 🧪 HARNESS & QUY TRÌNH KIỂM CHỨNG\n${harnessLines.join('\n')}`);
    }
    if (matchedRules.length > 0) {
      const ruleLines = matchedRules.map((r) => `- [${r.priority.toUpperCase()}] ${r.name}: ${r.content}`);
      sections.push(`## 🛡️ QUY TẮC BẮT BUỘC (RULES)\n${ruleLines.join('\n')}`);
    }
    if (matchedSkills.length > 0) {
      const skillLines = matchedSkills.map((s) => `### ${s.icon || '⚡'} ${s.name}\n${s.content}`);
      sections.push(`## ⚡ KỸ NĂNG ĐANG KÍCH HOẠT (SKILLS)\n${skillLines.join('\n\n')}`);
    }
    if (effectiveMatrix) {
      sections.push(`## 🕸️ MA TRẬN LIÊN KẾT FILE DỰ ÁN\n${effectiveMatrix}`);
    }

    const joined = sections.join('\n\n');
    if (joined.length <= cap) return joined;
    return `${joined.slice(0, cap - 24).trimEnd()}\n... (đã rút gọn theo giới hạn ngữ cảnh)`;
  }
}
