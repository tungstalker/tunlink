import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { checkTextForSecrets } from './secret-guard.mjs';

export const OBSIDIAN_FOLDERS = [
  '00-Dashboard',
  '01-Projects',
  '02-Swarm-Memory',
  '03-Roadmap-Evolve',
  '04-Knowledge-Skills',
  '05-Daily-Logs'
];

function sanitizeSlug(raw, fallback = 'note') {
  const s = String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return s || fallback;
}

function redactTextForVault(rawText = '') {
  let out = String(rawText || '');
  try {
    const res = checkTextForSecrets(out);
    if (res && typeof res.redacted === 'string') {
      out = res.redacted;
    } else if (res && res.hasSecrets && Array.isArray(res.matches)) {
      for (const m of res.matches) {
        if (m?.value) out = out.split(m.value).join('[REDACTED_SECRET]');
      }
    }
  } catch { /* ignore */ }
  // Extra defense-in-depth token redaction
  out = out
    .replace(/\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,})\b/g, '[REDACTED_TOKEN]');
  return out;
}

function parseWikilinks(markdown = '') {
  const links = [];
  const seen = new Set();
  const re = /\[\[([^[\]|#]+)(?:#[^[\]|]+)?(?:\|[^[\]]+)?\]\]/g;
  let m;
  while ((m = re.exec(markdown)) !== null) {
    const target = String(m[1] || '').trim();
    if (target && !seen.has(target.toLowerCase())) {
      seen.add(target.toLowerCase());
      links.push(target);
    }
  }
  return links;
}

function parseTags(markdown = '') {
  const tags = [];
  const seen = new Set();
  const re = /(?:^|\s)#([a-zA-Z0-9/_-]{2,40})\b/g;
  let m;
  while ((m = re.exec(markdown)) !== null) {
    const t = m[1];
    if (!seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      tags.push(t);
    }
  }
  return tags;
}

function tokenizeQuery(q = '') {
  return Array.from(
    new Set(
      String(q || '')
        .toLowerCase()
        .normalize('NFKC')
        .split(/[^a-z0-9\p{L}_-]+/u)
        .filter((w) => w.length >= 2)
    )
  ).slice(0, 24);
}

export class ObsidianVaultManager {
  constructor({ dataDir = DATA_DIR, vaultPath = '' } = {}) {
    this.dataDir = dataDir || DATA_DIR;
    this.configPath = path.join(this.dataDir, 'obsidian-vault.config.json');
    this.defaultVaultPath = vaultPath ? path.resolve(vaultPath) : path.join(this.dataDir, 'obsidian-vault');
    this.config = this._loadConfig();
  }

  _defaultConfig() {
    return {
      enabled: true,
      vaultPath: this.defaultVaultPath,
      autoSyncWorklog: true,
      autoInjectToAi: true,
      lastSyncedAt: null
    };
  }

  _loadConfig() {
    const def = this._defaultConfig();
    try {
      if (!fs.existsSync(this.configPath)) return def;
      const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8') || '{}');
      return {
        ...def,
        ...parsed,
        vaultPath: parsed.vaultPath ? path.resolve(String(parsed.vaultPath)) : def.vaultPath
      };
    } catch {
      return def;
    }
  }

  _saveConfig() {
    if (this.dataDir === DATA_DIR) ensureDataDir();
    else fs.mkdirSync(this.dataDir, { recursive: true });
    atomicWriteFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf8');
  }

  getVaultPath() {
    return path.resolve(this.config.vaultPath || this.defaultVaultPath);
  }

  _resolveSafeNotePath(relPath = '') {
    const vaultRoot = this.getVaultPath();
    let clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!clean || clean.includes('..') || clean.includes('\0')) {
      throw new Error(`Đường dẫn note Obsidian không hợp lệ: ${relPath}`);
    }
    if (!clean.toLowerCase().endsWith('.md')) clean = `${clean}.md`;
    const full = path.resolve(vaultRoot, clean);
    if (!full.startsWith(vaultRoot + path.sep)) {
      throw new Error(`Đường dẫn vượt ngoài thư mục Vault: ${relPath}`);
    }
    return { rel: path.relative(vaultRoot, full).replace(/\\/g, '/'), full };
  }

  ensureVaultStructure() {
    const vaultRoot = this.getVaultPath();
    fs.mkdirSync(vaultRoot, { recursive: true });
    const dotObs = path.join(vaultRoot, '.obsidian');
    fs.mkdirSync(dotObs, { recursive: true });

    const defaults = {
      'app.json': { alwaysUpdateLinks: true, newFileLocation: 'folder', newFileFolderPath: '02-Swarm-Memory', useMarkdownLinks: false },
      'core-plugins.json': ['file-explorer', 'global-search', 'switcher', 'graph', 'backlink', 'outgoing-link', 'tag-pane', 'daily-notes', 'outline'],
      'graph.json': { collapseFilter: false, search: '', showTags: true, showAttachments: false, hideUnresolved: false }
    };
    for (const [fname, obj] of Object.entries(defaults)) {
      const fpath = path.join(dotObs, fname);
      if (!fs.existsSync(fpath)) {
        fs.writeFileSync(fpath, JSON.stringify(obj, null, 2), 'utf8');
      }
    }

    for (const folder of OBSIDIAN_FOLDERS) {
      fs.mkdirSync(path.join(vaultRoot, folder), { recursive: true });
    }

    const roadmapRel = '03-Roadmap-Evolve/TunLink-Self-Evolution-Roadmap.md';
    const roadmapFull = path.join(vaultRoot, roadmapRel);
    if (!fs.existsSync(roadmapFull)) {
      const roadmapMd = [
        '# 🧬 TunLink Self-Evolution Roadmap (Giai đoạn 1 → 5)',
        '',
        '#tunlink #roadmap #self-evolution',
        '',
        '- Liên kết tổng quan: [[Home]] • [[TunLink]]',
        '- Giai đoạn 1: Learning Signals (`src/learning-signals.mjs`, vote 👍/👎, implicit signals, secret guard)',
        '- Giai đoạn 2: Contextual Bandit Router (`src/bandit-router.mjs`, Thompson Sampling chọn Model/Runtime/Context)',
        '- Giai đoạn 3: Bộ nhớ Dài hạn Local RAG & Auto-Skills (`src/local-memory.mjs`, Obsidian Vault memory)',
        '- Giai đoạn 4: Self-Evolve v2 (`src/self-evolve.mjs` + Worktree cô lập + Test Gate + Review Diff)',
        '- Giai đoạn 5: Dataset Distillation & Idle-GPU LoRA Fine-Tune (`src/dataset-builder.mjs` + `src/lora-trainer.mjs`)'
      ].join('\n');
      fs.writeFileSync(roadmapFull, `${roadmapMd}\n`, 'utf8');
    }

    const homeFull = path.join(vaultRoot, '00-Dashboard/Home.md');
    if (!fs.existsSync(homeFull)) {
      fs.writeFileSync(
        homeFull,
        [
          '# 🟣 TunLink Obsidian Knowledge Vault',
          '',
          '#tunlink #dashboard',
          '',
          '- [[TunLink-Self-Evolution-Roadmap|🧬 Lộ trình TunLink Tự Phát Triển (GĐ 1→5)]]',
          '- Thư mục `01-Projects/`: Cấu hình dự án, kiến trúc & Harness phân bổ theo từng repo.',
          '- Thư mục `02-Swarm-Memory/`: Kết quả công việc AI Swarm, file đã sửa & lỗi đã giải quyết.',
          '- Thư mục `04-Knowledge-Skills/`: Kỹ năng (Skills) & Quy tắc (Rules) chuẩn cho AI.',
          '- Thư mục `05-Daily-Logs/`: Nhật ký vận hành tự động từng ngày.'
        ].join('\n') + '\n',
        'utf8'
      );
    }

    return vaultRoot;
  }

  detectObsidianApp() {
    const plat = process.platform;
    if (plat === 'linux') {
      try {
        const bin = execFileSync('which', ['obsidian'], { encoding: 'utf8', timeout: 2000 }).trim();
        if (bin) return { installed: true, method: 'binary', command: bin };
      } catch {}
      try {
        const flat = execFileSync('flatpak', ['info', 'md.obsidian.Obsidian'], { encoding: 'utf8', timeout: 2500 });
        if (flat) return { installed: true, method: 'flatpak', command: 'flatpak run md.obsidian.Obsidian' };
      } catch {}
      if (fs.existsSync('/snap/bin/obsidian')) return { installed: true, method: 'snap', command: '/snap/bin/obsidian' };
      if (fs.existsSync('/opt/Obsidian/obsidian')) return { installed: true, method: 'opt', command: '/opt/Obsidian/obsidian' };
      return { installed: false, method: 'none', command: '' };
    }
    if (plat === 'win32') {
      const candidates = [
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'obsidian', 'Obsidian.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Obsidian', 'Obsidian.exe'),
        'C:\\Program Files\\Obsidian\\Obsidian.exe'
      ].filter(Boolean);
      const found = candidates.find((p) => fs.existsSync(p));
      return found ? { installed: true, method: 'exe', command: found } : { installed: false, method: 'none', command: '' };
    }
    if (plat === 'darwin') {
      const appPath = '/Applications/Obsidian.app';
      return fs.existsSync(appPath)
        ? { installed: true, method: 'app', command: appPath }
        : { installed: false, method: 'none', command: '' };
    }
    return { installed: false, method: 'none', command: '' };
  }

  updateConfig(patch = {}) {
    const safePatch = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
    if (typeof safePatch.enabled === 'boolean') this.config.enabled = safePatch.enabled;
    if (typeof safePatch.autoSyncWorklog === 'boolean') this.config.autoSyncWorklog = safePatch.autoSyncWorklog;
    if (typeof safePatch.autoInjectToAi === 'boolean') this.config.autoInjectToAi = safePatch.autoInjectToAi;
    if (typeof safePatch.vaultPath === 'string' && safePatch.vaultPath.trim()) {
      const clean = path.resolve(safePatch.vaultPath.trim());
      if (!path.isAbsolute(clean) || clean === '/' || clean.includes('\0')) {
        throw new Error('Đường dẫn Obsidian Vault phải là đường dẫn thư mục hợp lệ.');
      }
      this.config.vaultPath = clean;
    }
    this._saveConfig();
    this.ensureVaultStructure();
    return this.getStatus();
  }

  _walkMarkdownFiles() {
    const vaultRoot = this.getVaultPath();
    if (!fs.existsSync(vaultRoot)) return [];
    const results = [];
    const walk = (dir) => {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        if (ent.name === '.obsidian' || ent.name === '.trash' || ent.name === '.git') continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full);
        } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.md')) {
          try {
            const st = fs.statSync(full);
            if (st.size > 1024 * 1024) continue;
            const rel = path.relative(vaultRoot, full).replace(/\\/g, '/');
            const raw = fs.readFileSync(full, 'utf8');
            const firstHeading = raw.match(/^#\s+(.+)$/m)?.[1]?.trim() || path.basename(rel, '.md');
            const folder = rel.includes('/') ? rel.split('/')[0] : '';
            const links = parseWikilinks(raw);
            const tags = parseTags(raw);
            results.push({
              relPath: rel,
              baseName: path.basename(rel, '.md'),
              title: firstHeading,
              folder,
              links,
              tags,
              sizeBytes: st.size,
              updatedAt: st.mtime.toISOString(),
              mtimeMs: st.mtimeMs,
              content: raw,
              excerpt: raw.replace(/^#.*$/gm, '').replace(/\s+/g, ' ').trim().slice(0, 180)
            });
          } catch {}
        }
      }
    };
    walk(vaultRoot);
    return results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  }

  getStatus() {
    this.ensureVaultStructure();
    const notes = this._walkMarkdownFiles();
    const folderCounts = {};
    let wikilinkCount = 0;
    for (const f of OBSIDIAN_FOLDERS) folderCounts[f] = 0;
    for (const n of notes) {
      wikilinkCount += n.links.length;
      if (n.folder) folderCounts[n.folder] = (folderCounts[n.folder] || 0) + 1;
    }
    return {
      ok: true,
      enabled: Boolean(this.config.enabled),
      autoSyncWorklog: Boolean(this.config.autoSyncWorklog),
      autoInjectToAi: Boolean(this.config.autoInjectToAi),
      vaultPath: this.getVaultPath(),
      vaultName: path.basename(this.getVaultPath()),
      lastSyncedAt: this.config.lastSyncedAt || null,
      noteCount: notes.length,
      wikilinkCount,
      folderCounts,
      app: this.detectObsidianApp()
    };
  }

  listNotes({ folder = '', q = '', limit = 80 } = {}) {
    this.ensureVaultStructure();
    const max = Math.max(1, Math.min(200, Number(limit) || 80));
    const cleanFolder = String(folder || '').trim();
    const cleanQ = String(q || '').trim();
    if (cleanQ) {
      return this.searchNotes(cleanQ, { limit: max, folder: cleanFolder });
    }
    return this._walkMarkdownFiles()
      .filter((n) => !cleanFolder || cleanFolder === 'all' || n.folder === cleanFolder)
      .slice(0, max)
      .map(({ content, mtimeMs, ...meta }) => meta);
  }

  getNote(relPath = '') {
    this.ensureVaultStructure();
    const { rel, full } = this._resolveSafeNotePath(relPath);
    if (!fs.existsSync(full)) {
      throw new Error(`Không tìm thấy note: ${rel}`);
    }
    const content = fs.readFileSync(full, 'utf8');
    const st = fs.statSync(full);
    const title = content.match(/^#\s+(.+)$/m)?.[1]?.trim() || path.basename(rel, '.md');
    const links = parseWikilinks(content);
    const baseLower = path.basename(rel, '.md').toLowerCase();
    const relNoExtLower = rel.replace(/\.md$/i, '').toLowerCase();
    const backlinks = [];
    for (const n of this._walkMarkdownFiles()) {
      if (n.relPath === rel) continue;
      if (n.links.some((l) => l.toLowerCase() === baseLower || l.toLowerCase() === relNoExtLower)) {
        backlinks.push({ relPath: n.relPath, title: n.title });
      }
    }
    return {
      ok: true,
      relPath: rel,
      title,
      content,
      links,
      tags: parseTags(content),
      backlinks,
      updatedAt: st.mtime.toISOString()
    };
  }

  saveNote(relPath = '', rawContent = '') {
    this.ensureVaultStructure();
    const { rel, full } = this._resolveSafeNotePath(relPath);
    const cleanContent = redactTextForVault(rawContent);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    atomicWriteFileSync(full, cleanContent.endsWith('\n') ? cleanContent : `${cleanContent}\n`, 'utf8');
    return this.getNote(rel);
  }

  recordSwarmJob(job) {
    if (!this.config.enabled || !this.config.autoSyncWorklog || !job || !job.id) return null;
    this.ensureVaultStructure();
    const ts = job.finishedAt || job.startedAt || new Date().toISOString();
    const dateKey = String(ts).slice(0, 10) || new Date().toISOString().slice(0, 10);
    const slug = sanitizeSlug(job.id, 'swarm-job');
    const noteRel = `02-Swarm-Memory/${dateKey}-${slug}.md`;
    const projSlug = job.projectName ? sanitizeSlug(job.projectName.replace(/.*\/\s*/, ''), 'TunLink') : '';

    const subtaskLines = (Array.isArray(job.subtasks) ? job.subtasks : []).map((s) => {
      const icon = s.status === 'done' ? '✅' : (s.status === 'warning' ? '⚠️' : (s.status === 'error' ? '❌' : '⏳'));
      const modInfo = Array.isArray(s.modifiedFiles) && s.modifiedFiles.length > 0 ? ` — files: ${s.modifiedFiles.join(', ')}` : '';
      return `- ${icon} **${s.id}**: ${s.title} (${s.engine}/${s.model || s.engine})${modInfo}`;
    });

    const applied = Array.isArray(job.appliedFiles) ? job.appliedFiles : [];
    const md = [
      `# ${job.status === 'done' ? '✅' : (job.status === 'warning' ? '⚠️' : '❌')} Swarm ${job.id} — ${String(job.planSummary || job.instruction || '').replace(/\s+/g, ' ').slice(0, 90)}`,
      '',
      `#swarm-memory #status-${job.status || 'unknown'}${projSlug ? ` #proj-${projSlug.toLowerCase()}` : ''}`,
      '',
      `- Thời gian: ${ts}`,
      `- Trạng thái: **${job.status || 'unknown'}**`,
      projSlug ? `- Dự án: [[${projSlug}]]` : '',
      `- Tổng quan: [[Home]] • [[TunLink-Self-Evolution-Roadmap]]`,
      '',
      '## Yêu cầu gốc',
      String(job.instruction || '').trim().slice(0, 1400),
      '',
      subtaskLines.length > 0 ? '## Chi tiết từng bước' : '',
      ...subtaskLines,
      applied.length > 0 ? '\n## File đã áp dụng' : '',
      ...applied.map((f) => `- \`${f}\``),
      job.finalSummary ? '\n## Tổng kết AI' : '',
      job.finalSummary ? String(job.finalSummary).slice(0, 1800) : ''
    ].filter((x) => x !== undefined).join('\n');

    const saved = this.saveNote(noteRel, md);

    // Append bullet into daily log (idempotent per jobId)
    const dailyRel = `05-Daily-Logs/${dateKey}.md`;
    const dailyFull = path.join(this.getVaultPath(), dailyRel);
    let dailyText = fs.existsSync(dailyFull)
      ? fs.readFileSync(dailyFull, 'utf8')
      : `# 📅 Nhật ký TunLink ngày ${dateKey}\n\n#daily-log\n\n- [[Home|← Dashboard]]\n\n## Hoạt động Swarm\n`;
    const linkToken = `[[${dateKey}-${slug}]]`;
    if (!dailyText.includes(linkToken)) {
      const icon = job.status === 'done' ? '✅' : (job.status === 'warning' ? '⚠️' : '❌');
      dailyText = `${dailyText.trimEnd()}\n- ${icon} ${linkToken} — ${String(job.planSummary || job.instruction || '').replace(/\s+/g, ' ').slice(0, 100)}\n`;
      this.saveNote(dailyRel, dailyText);
    }

    this.config.lastSyncedAt = new Date().toISOString();
    this._saveConfig();
    return saved;
  }

  syncFromTunLink({
    projects = [],
    harnesses = {},
    jobs = [],
    skills = [],
    rules = [],
    dailyTasks = [],
    issues = []
  } = {}) {
    this.ensureVaultStructure();
    let written = 0;

    // 1. Sync Projects + Harness Allocation
    const projLinks = [];
    for (const p of Array.isArray(projects) ? projects : []) {
      const name = String(p?.projectName || p?.name || p?.projectId || p?.id || '').trim();
      if (!name) continue;
      const slug = sanitizeSlug(name, 'project');
      const wsKey = p.workspaceKey || (p.hostNodeId && (p.projectId || p.id) ? `${p.hostNodeId}:${p.projectId || p.id}` : '');
      const h = harnesses?.[wsKey] || harnesses?.[p.projectId || p.id] || {};
      const lines = [
        `# 📦 Dự án: ${name}`,
        '',
        `#project #${slug.toLowerCase()}`,
        '',
        `- Liên kết: [[Home]] • [[TunLink-Self-Evolution-Roadmap]]`,
        p.nodeName ? `- Máy lưu trữ (Host): **${p.nodeName}** (\`${p.hostNodeId || ''}\`)` : '',
        p.projectPath || p.path ? `- Thư mục: \`${p.projectPath || p.path}\`` : '',
        '',
        '## 🧪 Harness & Phân bổ Cài đặt',
        `- Stack: **${h.stackLabel || 'Chưa phân bổ tự động'}**`,
        `- Auto-Verify: ${h.autoVerify !== false ? '✅ Bật' : '⏸️ Tắt'} • Worktree cô lập: ${h.worktreeIsolation !== false ? '✅ Bật' : '❌ Tắt'} • Seed patch giữa wave: ${h.seedUpstreamPatches !== false ? '✅ Bật' : '❌ Tắt'}`,
        `- Engine ưu tiên: \`${h.preferredEngine || 'auto'}\`${h.preferredModel ? ` (${h.preferredModel})` : ''}${h.preferredNumCtx ? ` • Context: \`${h.preferredNumCtx}\`` : ''} • Sửa tự động tối đa: ${h.maxRepairRounds ?? 2} vòng`,
        h.testCommand ? `- Lệnh Test: \`${h.testCommand}\`` : '- Lệnh Test: *(Auto-detect theo file thay đổi)*',
        h.lintCommand ? `- Lệnh Lint: \`${h.lintCommand}\`` : '',
        h.buildCommand ? `- Lệnh Build: \`${h.buildCommand}\`` : '',
        Array.isArray(h.protectedPaths) && h.protectedPaths.length > 0
          ? `- Vùng cấm sửa bừa: ${h.protectedPaths.map((x) => `\`${x}\``).join(', ')}`
          : '',
        h.verifyChecklist ? `\n### Checklist kiểm chứng\n${h.verifyChecklist}` : ''
      ].filter(Boolean);
      this.saveNote(`01-Projects/${slug}.md`, lines.join('\n'));
      projLinks.push(`- [[${slug}|📦 ${name}]] (${h.stackLabel || 'Generic'})`);
      written += 1;
    }

    // 2. Sync Recent Swarm Jobs
    const jobLinks = [];
    for (const j of (Array.isArray(jobs) ? jobs : []).slice(0, 15)) {
      if (!j || !j.id) continue;
      const saved = this.recordSwarmJob(j);
      if (saved) {
        const base = path.basename(saved.relPath, '.md');
        jobLinks.push(`- ${j.status === 'done' ? '✅' : (j.status === 'warning' ? '⚠️' : '❌')} [[${base}]]`);
        written += 1;
      }
    }

    // 3. Sync Knowledge (Skills, Rules, Daily Tasks, Self-Evolve Issues)
    if ((Array.isArray(skills) && skills.length > 0) || (Array.isArray(rules) && rules.length > 0)) {
      const kLines = [
        '# ⚡ Bộ Kỹ năng (Skills) & Quy tắc (Rules) TunLink',
        '',
        '#skills #rules',
        '',
        '- [[Home|← Dashboard]]',
        '',
        '## 🛡️ Rules',
        ...(rules || []).slice(0, 30).map((r) => `- **[${r.priority || 'normal'}]** ${r.name}: ${r.content}`),
        '',
        '## ⚡ Skills',
        ...(skills || []).slice(0, 30).map((s) => `### ${s.icon || '⚡'} ${s.name}\n${s.description || ''}\n${String(s.content || '').slice(0, 500)}`)
      ];
      this.saveNote('04-Knowledge-Skills/Skills-And-Rules.md', kLines.join('\n'));
      written += 1;
    }

    if ((Array.isArray(dailyTasks) && dailyTasks.length > 0) || (Array.isArray(issues) && issues.length > 0)) {
      const eLines = [
        '# 🔁 Lịch Tự Động (Daily Tasks) & Sự cố Tự Sửa (Self-Evolve)',
        '',
        '#evolve #daily-tasks',
        '',
        '- [[Home|← Dashboard]] • [[TunLink-Self-Evolution-Roadmap]]',
        '',
        '## ⏱️ Daily Tasks nổi bật',
        ...(dailyTasks || []).slice(0, 20).map((t) => `- ${t.enabled ? '🟢' : '⏸️'} **${t.title}** (\`${t.id}\` • ${t.lastStatus || 'idle'})`),
        '',
        '## 🛠️ Self-Evolve Issues gần đây',
        ...(issues || []).slice(0, 20).map((i) => `- [${i.status || 'open'}] **${i.title}** (${i.kind}/${i.severity})`)
      ];
      this.saveNote('03-Roadmap-Evolve/Evolve-And-DailyTasks.md', eLines.join('\n'));
      written += 1;
    }

    // 4. Refresh Dashboard MOC (00-Dashboard/Home.md)
    const nowIso = new Date().toISOString();
    const homeMd = [
      '# 🟣 TunLink Obsidian Knowledge Vault (MOC)',
      '',
      '#tunlink #dashboard',
      '',
      `- Cập nhật gần nhất: \`${nowIso}\``,
      '- Lộ trình: [[TunLink-Self-Evolution-Roadmap|🧬 Lộ trình Tự Phát Triển GĐ 1→5]] • [[Evolve-And-DailyTasks|🔁 Lịch & Tự sửa]] • [[Skills-And-Rules|⚡ Skills & Rules]]',
      '',
      '## 📦 Dự án & Harness',
      ...(projLinks.length > 0 ? projLinks : ['- *(Chưa có dự án nào được đăng ký)*']),
      '',
      '## 🧠 Bộ nhớ Swarm gần đây',
      ...(jobLinks.length > 0 ? jobLinks : ['- *(Chưa có nhật ký Swarm)*'])
    ].join('\n');
    this.saveNote('00-Dashboard/Home.md', homeMd);
    written += 1;

    this.config.lastSyncedAt = nowIso;
    this._saveConfig();
    return { ok: true, syncedCount: written, status: this.getStatus() };
  }

  searchNotes(query = '', { limit = 10, folder = '' } = {}) {
    const tokens = tokenizeQuery(query);
    const notes = this._walkMarkdownFiles().filter((n) => !folder || folder === 'all' || n.folder === folder);
    if (tokens.length === 0) {
      return notes.slice(0, limit).map(({ content, mtimeMs, ...meta }) => ({ ...meta, score: 1 }));
    }
    const scored = [];
    for (const n of notes) {
      const titleLow = `${n.title} ${n.baseName} ${n.tags.join(' ')}`.toLowerCase();
      const bodyLow = n.content.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (titleLow.includes(tok)) score += 6;
        if (bodyLow.includes(tok)) score += 2;
      }
      if (score > 0) {
        const { content, mtimeMs, ...meta } = n;
        scored.push({ ...meta, score });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, Math.max(1, Number(limit) || 10));
  }

  buildAiMemoryContext(instruction = '', { projectName = '', maxChars = 2200 } = {}) {
    if (!this.config.enabled || !this.config.autoInjectToAi) return '';
    const q = `${projectName ? `${projectName} ` : ''}${instruction || ''}`.trim();
    let hits = this.searchNotes(q, { limit: 4 });
    if (hits.length === 0) {
      hits = this._walkMarkdownFiles()
        .filter((n) => n.folder === '01-Projects' || n.folder === '03-Roadmap-Evolve')
        .slice(0, 3)
        .map(({ content, mtimeMs, ...meta }) => meta);
    }
    if (hits.length === 0) return '';

    const chunks = [];
    let used = 0;
    for (const h of hits) {
      try {
        const note = this.getNote(h.relPath);
        const snippet = String(note.content || '').trim().slice(0, 650);
        const block = `### 🟣 [[${path.basename(h.relPath, '.md')}]] (${h.relPath})\n${snippet}`;
        if (used + block.length > maxChars && chunks.length > 0) break;
        chunks.push(block);
        used += block.length;
      } catch {}
    }
    if (chunks.length === 0) return '';
    return `## 🟣 NGỮ CẢNH OBSIDIAN VAULT (LIÊN KẾT KÝ ỨC DỰ ÁN)\n${chunks.join('\n\n')}`;
  }

  openNoteInObsidian(relPath = '00-Dashboard/Home.md') {
    this.ensureVaultStructure();
    const { rel } = this._resolveSafeNotePath(relPath || '00-Dashboard/Home.md');
    const vaultName = path.basename(this.getVaultPath());
    const fileParam = rel.replace(/\.md$/i, '');
    const uri = `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(fileParam)}`;
    const app = this.detectObsidianApp();
    let launched = false;
    if (app.installed) {
      try {
        if (process.platform === 'linux') {
          const child = spawn('xdg-open', [uri], { detached: true, stdio: 'ignore' });
          child.unref();
          launched = true;
        } else if (process.platform === 'darwin') {
          const child = spawn('open', [uri], { detached: true, stdio: 'ignore' });
          child.unref();
          launched = true;
        } else if (process.platform === 'win32') {
          const child = spawn('cmd', ['/c', 'start', '', uri], { detached: true, windowsHide: true, stdio: 'ignore' });
          child.unref();
          launched = true;
        }
      } catch {}
    }
    return {
      ok: true,
      uri,
      vaultPath: this.getVaultPath(),
      relPath: rel,
      launched,
      app
    };
  }
}
