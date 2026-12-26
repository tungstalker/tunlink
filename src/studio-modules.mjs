import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { getEnhancedEnv } from './ai-models.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';

const execFileAsync = promisify(execFile);

export const OPTIONAL_STUDIO_MODULES = [
  {
    id: 'openmotion',
    path: '/products/openmotion',
    name: 'OpenMotion by Nexu.io',
    shortName: 'OpenMotion',
    vendor: 'Nexu.io / OpenDesign',
    license: 'Apache-2.0',
    icon: '🎞️',
    accent: '#ec4899',
    badge: 'Optional Module • Cài khi cần',
    tagline: 'Studio làm Video AI mã nguồn mở (thay thế Claude Motion & CapCut) — cài riêng khi cần để TunLink luôn nhẹ',
    repoUrl: 'https://github.com/nexu-io/openmotion',
    gitCloneUrl: 'https://github.com/nexu-io/openmotion.git',
    websiteUrl: 'https://open-design.ai/motion/',
    cloudUrl: 'https://apps.open-design.ai/?utm_source=tunlink&utm_medium=module_hub',
    releasesUrl: 'https://github.com/nexu-io/openmotion/releases',
    skillInstallCmd: 'npx --yes skills add nexu-io/openmotion --skill openmotion',
    localSubdir: 'openmotion',
    skillSubdir: 'openmotion-skill',
    defaultPort: 48795,
    minNodeVersion: '22.18.0',
    features: [
      'Code video bằng HTML & Motion.md, dựng lại từng cảnh (shot/transition) và xuất MP4 trực tiếp',
      'Cài đặt độc lập vào thư mục module ngoài — 0 MB mặc định nếu chưa cài, gỡ sạch bất kỳ lúc nào',
      'Hỗ trợ 2 chế độ: Full Local Studio (clone & build trên máy) hoặc Agent Skill (~50 KB kết nối Cloud MCP)'
    ]
  }
];

/**
 * Parse a semver-like string (e.g. "v22.18.0") into [major, minor, patch].
 */
export function parseSemver(ver) {
  const m = String(ver || '').trim().match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/**
 * Compare two semver strings. Returns 1 if a > b, -1 if a < b, 0 if equal (or invalid).
 */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

export function isNodeVersionSupported(ver, minVer = '22.18.0') {
  const parsed = parseSemver(ver);
  if (!parsed) return false;
  return compareSemver(ver, minVer) >= 0;
}

function collectCandidateNodeBins(homeDir = os.homedir()) {
  const exe = process.platform === 'win32' ? 'node.exe' : 'node';
  const list = [];
  if (process.execPath) list.push(process.execPath);
  if (process.platform !== 'win32') {
    list.push('/usr/local/bin/node', '/opt/homebrew/bin/node', '/usr/bin/node');
  }
  const searchDirs = [
    path.join(homeDir, '.nvm', 'versions', 'node'),
    path.join(homeDir, '.fnm', 'node-versions'),
    path.join(homeDir, '.volta', 'tools', 'image', 'node'),
    path.join(homeDir, '.local', 'share', 'fnm', 'node-versions')
  ];
  for (const base of searchDirs) {
    try {
      if (!fs.existsSync(base)) continue;
      for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const candA = path.join(base, entry.name, 'bin', exe);
        const candB = path.join(base, entry.name, 'installation', 'bin', exe);
        const candC = path.join(base, entry.name, exe);
        if (fs.existsSync(candA)) list.push(candA);
        if (fs.existsSync(candB)) list.push(candB);
        if (fs.existsSync(candC)) list.push(candC);
      }
    } catch {}
  }
  list.push(exe);
  return Array.from(new Set(list));
}

async function probeBinary(bin, args, { execFn, env, timeout = 3000 }) {
  try {
    const { stdout, stderr } = await execFn(bin, args, { timeout, windowsHide: true, env });
    const line = `${stdout || ''}\n${stderr || ''}`
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean) || '';
    return { available: true, version: line.slice(0, 96) };
  } catch {
    return { available: false, version: '' };
  }
}

export async function detectModulePrereqs({ execFn = execFileAsync, minNodeVersion = '22.18.0' } = {}) {
  const env = getEnhancedEnv(process.env);
  const [gitInfo, npmInfo, ffmpegInfo] = await Promise.all([
    probeBinary('git', ['--version'], { execFn, env }),
    probeBinary(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['--version'], { execFn, env }),
    probeBinary('ffmpeg', ['-version'], { execFn, env })
  ]);

  let currentNodeVer = process.versions.node || '';
  let preferredNodeBin = process.execPath || 'node';
  let preferredNodeVer = currentNodeVer;
  let nodeOk = isNodeVersionSupported(preferredNodeVer, minNodeVersion);

  const candidates = collectCandidateNodeBins();
  for (const cand of candidates) {
    const res = await probeBinary(cand, ['-v'], { execFn, env, timeout: 2000 });
    if (!res.available) continue;
    const clean = res.version.replace(/^v/i, '');
    if (!parseSemver(clean)) continue;
    if (!currentNodeVer && cand === 'node') currentNodeVer = clean;
    if (isNodeVersionSupported(clean, minNodeVersion)) {
      if (!nodeOk || compareSemver(clean, preferredNodeVer) > 0) {
        preferredNodeBin = cand;
        preferredNodeVer = clean;
        nodeOk = true;
      }
    }
  }

  const preferredNodeBinDir = path.isAbsolute(preferredNodeBin) ? path.dirname(preferredNodeBin) : '';
  return {
    git: gitInfo.available,
    gitVersion: gitInfo.version,
    npm: npmInfo.available,
    npmVersion: npmInfo.version,
    ffmpeg: ffmpegInfo.available,
    ffmpegVersion: ffmpegInfo.version,
    currentNodeVersion: currentNodeVer,
    preferredNodeBin,
    preferredNodeBinDir,
    preferredNodeVersion: preferredNodeVer,
    minNodeVersion,
    nodeOk
  };
}

export function measureDirSizeSafe(rootDir, { maxEntries = 25000 } = {}) {
  if (!rootDir || !fs.existsSync(rootDir)) return 0;
  let total = 0;
  let seen = 0;
  const stack = [rootDir];
  while (stack.length > 0 && seen < maxEntries) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      seen += 1;
      if (seen > maxEntries) break;
      const full = path.join(dir, ent.name);
      try {
        if (ent.isDirectory()) {
          stack.push(full);
        } else if (ent.isFile()) {
          total += fs.statSync(full).size;
        }
      } catch {}
    }
  }
  return total;
}

function readGitShortCommit(repoDir) {
  try {
    const headFile = path.join(repoDir, '.git', 'HEAD');
    if (!fs.existsSync(headFile)) return '';
    const head = fs.readFileSync(headFile, 'utf8').trim();
    if (head.startsWith('ref:')) {
      const refPath = path.join(repoDir, '.git', head.slice(4).trim());
      if (fs.existsSync(refPath)) {
        return fs.readFileSync(refPath, 'utf8').trim().slice(0, 8);
      }
      return '';
    }
    return head.slice(0, 8);
  } catch {
    return '';
  }
}

/**
 * Manages optional on-demand Studio modules stored outside TunLink core (in data/modules/).
 */
export class StudioModuleManager {
  constructor({
    modulesRoot = path.join(os.homedir(), '.tunlink', 'modules'),
    execFileFn = execFileAsync,
    spawnFn = spawn,
    fetchFn = globalThis.fetch?.bind(globalThis),
    detectPrereqsFn = null,
    maxLogLines = 150
  } = {}) {
    this.modulesRoot = path.resolve(modulesRoot);
    this.execFileFn = execFileFn;
    this.spawnFn = spawnFn;
    this.fetchFn = fetchFn;
    this.detectPrereqsFn = detectPrereqsFn;
    this.maxLogLines = Math.max(20, Number(maxLogLines) || 150);
    this.runtime = new Map();
    for (const mod of OPTIONAL_STUDIO_MODULES) {
      this.runtime.set(mod.id, {
        busy: false,
        operation: '',
        step: '',
        lastError: '',
        pid: null,
        port: mod.defaultPort || 48795,
        child: null,
        logs: [],
        updatedAt: null
      });
    }
  }

  getModuleDef(id) {
    const cleanId = String(id || '').trim().toLowerCase();
    return OPTIONAL_STUDIO_MODULES.find((m) => m.id === cleanId) || null;
  }

  resolveContainedDir(subdir) {
    const safeSub = String(subdir || '').trim();
    if (!safeSub || safeSub.includes('..') || path.isAbsolute(safeSub)) {
      throw new Error(`Invalid module directory: ${subdir}`);
    }
    const resolved = path.resolve(this.modulesRoot, safeSub);
    if (!resolved.startsWith(this.modulesRoot + path.sep)) {
      throw new Error(`Path escapes modulesRoot: ${resolved}`);
    }
    return resolved;
  }

  _appendLog(id, line) {
    const rt = this.runtime.get(id);
    if (!rt) return;
    const text = String(line || '').trimEnd();
    if (!text) return;
    const stamp = new Date().toISOString().slice(11, 19);
    for (const part of text.split(/\r?\n/)) {
      if (!part.trim()) continue;
      rt.logs.push(`[${stamp}] ${part}`);
    }
    if (rt.logs.length > this.maxLogLines) {
      rt.logs.splice(0, rt.logs.length - this.maxLogLines);
    }
    rt.updatedAt = new Date().toISOString();
  }

  async _probePrereqs(minNodeVersion) {
    if (typeof this.detectPrereqsFn === 'function') {
      return await this.detectPrereqsFn({ minNodeVersion });
    }
    return await detectModulePrereqs({ execFn: this.execFileFn, minNodeVersion });
  }

  async getModuleStatus(id) {
    const def = this.getModuleDef(id);
    if (!def) return null;
    const rt = this.runtime.get(def.id);
    const localDir = this.resolveContainedDir(def.localSubdir);
    const skillDir = this.resolveContainedDir(def.skillSubdir);

    const localInstalled = fs.existsSync(path.join(localDir, 'package.json'));
    const studioBuilt = fs.existsSync(path.join(localDir, 'studio', 'dist')) || fs.existsSync(path.join(localDir, 'dist'));
    const skillInstalled = fs.existsSync(path.join(skillDir, 'manifest.json'));

    const localBytes = localInstalled ? measureDirSizeSafe(localDir) : 0;
    const skillBytes = skillInstalled ? measureDirSizeSafe(skillDir) : 0;
    const installedBytes = localBytes + skillBytes;
    const installedMb = Number((installedBytes / (1024 * 1024)).toFixed(2));
    const gitCommit = localInstalled ? readGitShortCommit(localDir) : '';
    const prereqs = await this._probePrereqs(def.minNodeVersion).catch(() => ({
      git: false,
      npm: false,
      ffmpeg: false,
      currentNodeVersion: process.versions.node || '',
      preferredNodeBin: process.execPath || 'node',
      preferredNodeBinDir: '',
      preferredNodeVersion: process.versions.node || '',
      minNodeVersion: def.minNodeVersion,
      nodeOk: false
    }));

    let state = 'not_installed';
    if (rt.busy) {
      state = rt.operation || 'installing';
    } else if (rt.child && rt.pid) {
      state = 'running';
    } else if (rt.lastError && !localInstalled && !skillInstalled) {
      state = 'error';
    } else if (localInstalled || skillInstalled) {
      state = 'installed';
    }

    return {
      ...def,
      installed: localInstalled || skillInstalled,
      localInstalled,
      studioBuilt,
      skillInstalled,
      installedPath: localDir,
      skillPath: skillDir,
      installedBytes,
      installedMb,
      gitCommit,
      state,
      busy: rt.busy,
      step: rt.step,
      lastError: rt.lastError,
      pid: rt.pid,
      port: rt.port,
      localUrl: (rt.child && rt.pid) ? `http://127.0.0.1:${rt.port}` : '',
      prereqs,
      logs: [...rt.logs],
      updatedAt: rt.updatedAt
    };
  }

  async listModules() {
    return await Promise.all(OPTIONAL_STUDIO_MODULES.map((m) => this.getModuleStatus(m.id)));
  }

  _buildToolEnv(prereqs) {
    const base = getEnhancedEnv(process.env);
    if (prereqs?.preferredNodeBinDir) {
      const sep = process.platform === 'win32' ? ';' : ':';
      base.PATH = `${prereqs.preferredNodeBinDir}${sep}${base.PATH || ''}`;
    }
    return base;
  }

  async _runStep(id, bin, args, { cwd, env, timeout = 300000, label = '' }) {
    const rt = this.runtime.get(id);
    if (label) {
      rt.step = label;
      this._appendLog(id, `▶ ${label}`);
    }
    const { stdout, stderr } = await this.execFileFn(bin, args, {
      cwd,
      env,
      timeout,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true
    });
    if (stdout) this._appendLog(id, String(stdout).slice(-3000));
    if (stderr) this._appendLog(id, String(stderr).slice(-2000));
  }

  async installModule(id, { mode = 'local', port } = {}) {
    const def = this.getModuleDef(id);
    if (!def) {
      const err = new Error(`Module không tồn tại: ${id}`);
      err.statusCode = 404;
      throw err;
    }
    const rt = this.runtime.get(def.id);
    if (rt.busy) {
      const err = new Error(`Module ${def.shortName} đang bận (${rt.step || rt.operation}).`);
      err.statusCode = 409;
      throw err;
    }

    const cleanMode = String(mode || 'local').toLowerCase() === 'skill' ? 'skill' : 'local';
    if (Number.isInteger(Number(port)) && Number(port) >= 1024 && Number(port) <= 65535) {
      rt.port = Number(port);
    }

    rt.busy = true;
    rt.operation = 'installing';
    rt.step = cleanMode === 'skill' ? 'Chuẩn bị cài Agent Skill OpenMotion...' : 'Chuẩn bị cài OpenMotion Local Studio...';
    rt.lastError = '';
    this._appendLog(def.id, `=== Bắt đầu cài đặt ${def.name} (chế độ: ${cleanMode}) ===`);

    const jobPromise = (async () => {
      try {
        fs.mkdirSync(this.modulesRoot, { recursive: true });
        if (cleanMode === 'skill') {
          await this._installSkillMode(def);
        } else {
          await this._installLocalMode(def);
        }
        rt.step = 'Hoàn tất';
        this._appendLog(def.id, `✅ Cài đặt ${def.shortName} (${cleanMode}) thành công.`);
      } catch (err) {
        rt.lastError = err?.message || String(err);
        rt.step = 'Lỗi cài đặt';
        this._appendLog(def.id, `❌ Lỗi cài đặt: ${rt.lastError}`);
      } finally {
        rt.busy = false;
        rt.operation = '';
      }
    })();

    rt.activeJob = jobPromise;
    return {
      started: true,
      mode: cleanMode,
      jobPromise,
      module: await this.getModuleStatus(def.id)
    };
  }

  async _installSkillMode(def) {
    if (typeof this.fetchFn !== 'function') {
      throw new Error('fetch API không khả dụng để tải OpenMotion Agent Skill.');
    }
    const skillDir = this.resolveContainedDir(def.skillSubdir);
    fs.mkdirSync(skillDir, { recursive: true });

    const targets = [
      { url: 'https://raw.githubusercontent.com/nexu-io/openmotion/main/skills/openmotion/SKILL.md', file: 'SKILL.md', required: false },
      { url: 'https://raw.githubusercontent.com/nexu-io/openmotion/main/docs/install.md', file: 'install.md', required: true },
      { url: 'https://raw.githubusercontent.com/nexu-io/openmotion/main/README.md', file: 'README.md', required: false }
    ];

    this._appendLog(def.id, '▶ Tải gói Agent Skill & hướng dẫn Cloud MCP (~50 KB)...');
    const savedFiles = [];
    for (const item of targets) {
      try {
        const res = await this.fetchFn(item.url);
        if (!res || !res.ok) {
          if (item.required) throw new Error(`HTTP ${res?.status || 'ERR'} khi tải ${item.file}`);
          continue;
        }
        const text = await res.text();
        const skillRoot = path.resolve(skillDir);
        const targetFile = path.resolve(skillRoot, String(item.file || ''));
        if (!targetFile.startsWith(skillRoot + path.sep)) {
          throw new Error(`Đường dẫn skill không hợp lệ: ${item.file}`);
        }
        atomicWriteFileSync(targetFile, text, 'utf8');
        savedFiles.push(item.file);
      } catch (err) {
        if (item.required) throw err;
      }
    }

    atomicWriteFileSync(path.join(skillDir, 'manifest.json'), JSON.stringify({
      id: def.id,
      name: def.name,
      mode: 'skill',
      repoUrl: def.repoUrl,
      cloudUrl: def.cloudUrl,
      skillInstallCmd: def.skillInstallCmd,
      files: savedFiles,
      installedAt: new Date().toISOString()
    }, null, 2), 'utf8');
  }

  async _installLocalMode(def) {
    const rt = this.runtime.get(def.id);
    const prereqs = await this._probePrereqs(def.minNodeVersion);
    if (!prereqs.git) {
      throw new Error('Không tìm thấy git trên máy. Hãy cài git trước (sudo apt install git).');
    }
    if (!prereqs.npm) {
      throw new Error('Không tìm thấy npm trên máy. Hãy cài Node.js + npm trước.');
    }

    const env = this._buildToolEnv(prereqs);
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const localDir = this.resolveContainedDir(def.localSubdir);
    const hasRepo = fs.existsSync(path.join(localDir, 'package.json'));

    if (!hasRepo) {
      if (fs.existsSync(localDir)) {
        fs.rmSync(localDir, { recursive: true, force: true });
      }
      await this._runStep(
        def.id,
        'git',
        [
          '-c', 'filter.lfs.process=',
          '-c', 'filter.lfs.smudge=',
          '-c', 'filter.lfs.required=false',
          'clone', '--depth', '1', '--single-branch', '--branch', 'main',
          def.gitCloneUrl,
          localDir
        ],
        { cwd: this.modulesRoot, env, timeout: 300000, label: 'Clone OpenMotion từ GitHub (shallow, bỏ qua LFS để giữ nhẹ)...' }
      );
    } else {
      await this._runStep(
        def.id,
        'git',
        ['pull', '--ff-only'],
        { cwd: localDir, env, timeout: 180000, label: 'Cập nhật mã nguồn OpenMotion (git pull --ff-only)...' }
      );
    }

    await this._runStep(
      def.id,
      npmBin,
      ['ci', '--no-audit', '--no-fund'],
      { cwd: localDir, env, timeout: 600000, label: 'Cài dependencies OpenMotion (npm ci)...' }
    );

    if (prereqs.nodeOk) {
      await this._runStep(
        def.id,
        npmBin,
        ['run', 'build:studio'],
        { cwd: localDir, env, timeout: 600000, label: `Build OpenMotion Studio (Node v${prereqs.preferredNodeVersion})...` }
      );
    } else {
      rt.lastError = `Đã tải mã nguồn & dependencies, nhưng Node hiện tại (${prereqs.currentNodeVersion || 'unknown'}) < ${def.minNodeVersion}. Hãy cài Node >= ${def.minNodeVersion} (vd: nvm install 22) để build/chạy Local Studio, hoặc dùng Agent Skill / OpenDesign Cloud.`;
      this._appendLog(def.id, `⚠️ ${rt.lastError}`);
    }
  }

  async startModule(id, { port } = {}) {
    const def = this.getModuleDef(id);
    if (!def) {
      const err = new Error(`Module không tồn tại: ${id}`);
      err.statusCode = 404;
      throw err;
    }
    const rt = this.runtime.get(def.id);
    if (rt.busy) {
      const err = new Error(`Module ${def.shortName} đang xử lý tác vụ khác.`);
      err.statusCode = 409;
      throw err;
    }
    if (rt.child && rt.pid) {
      return await this.getModuleStatus(def.id);
    }

    const localDir = this.resolveContainedDir(def.localSubdir);
    if (!fs.existsSync(path.join(localDir, 'package.json'))) {
      const err = new Error('Chưa cài đặt OpenMotion Local Studio. Hãy bấm "Cài Module Local" trước.');
      err.statusCode = 400;
      throw err;
    }

    const prereqs = await this._probePrereqs(def.minNodeVersion);
    if (!prereqs.nodeOk) {
      const err = new Error(`OpenMotion Local Studio yêu cầu Node.js >= ${def.minNodeVersion} (máy đang dùng ${prereqs.currentNodeVersion || 'unknown'}). Hãy dùng Agent Skill / OpenDesign Cloud hoặc cài Node 22+.`);
      err.statusCode = 400;
      throw err;
    }

    const chosenPort = Number.isInteger(Number(port)) && Number(port) >= 1024 && Number(port) <= 65535
      ? Number(port)
      : (rt.port || def.defaultPort || 48795);
    rt.port = chosenPort;
    rt.lastError = '';

    const env = {
      ...this._buildToolEnv(prereqs),
      PORT: String(chosenPort),
      HOST: '0.0.0.0'
    };

    const child = this.spawnFn(
      prereqs.preferredNodeBin || 'node',
      ['--experimental-strip-types', 'src/entrypoints/api.ts'],
      {
        cwd: localDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      }
    );

    rt.child = child;
    rt.pid = child.pid || null;
    rt.step = `Đang chạy tại port ${chosenPort}`;
    this._appendLog(def.id, `🚀 Khởi chạy ${def.shortName} (PID ${rt.pid}, port ${chosenPort}, Node v${prereqs.preferredNodeVersion})`);

    child.stdout?.on('data', (chunk) => this._appendLog(def.id, chunk.toString('utf8')));
    child.stderr?.on('data', (chunk) => this._appendLog(def.id, chunk.toString('utf8')));
    child.on('error', (err) => {
      rt.lastError = err?.message || String(err);
      rt.child = null;
      rt.pid = null;
      this._appendLog(def.id, `❌ Tiến trình OpenMotion lỗi: ${rt.lastError}`);
    });
    child.on('exit', (code, signal) => {
      rt.child = null;
      rt.pid = null;
      rt.step = '';
      this._appendLog(def.id, `⏹️ OpenMotion đã dừng (code=${code}, signal=${signal || 'none'}).`);
    });

    return await this.getModuleStatus(def.id);
  }

  async stopModule(id) {
    const def = this.getModuleDef(id);
    if (!def) {
      const err = new Error(`Module không tồn tại: ${id}`);
      err.statusCode = 404;
      throw err;
    }
    const rt = this.runtime.get(def.id);
    const child = rt.child;
    if (child) {
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => {
        try {
          if (rt.child === child && !child.killed) child.kill('SIGKILL');
        } catch {}
      }, 2500).unref?.();
    }
    rt.child = null;
    rt.pid = null;
    rt.step = '';
    this._appendLog(def.id, `⏹️ Đã gửi lệnh dừng ${def.shortName}.`);
    return await this.getModuleStatus(def.id);
  }

  async uninstallModule(id, { target = 'all' } = {}) {
    const def = this.getModuleDef(id);
    if (!def) {
      const err = new Error(`Module không tồn tại: ${id}`);
      err.statusCode = 404;
      throw err;
    }
    const rt = this.runtime.get(def.id);
    if (rt.busy) {
      const err = new Error(`Module ${def.shortName} đang xử lý tác vụ khác.`);
      err.statusCode = 409;
      throw err;
    }

    await this.stopModule(def.id);
    rt.busy = true;
    rt.operation = 'uninstalling';
    rt.step = 'Đang gỡ bỏ thư mục module...';

    try {
      const cleanTarget = String(target || 'all').toLowerCase();
      if (cleanTarget === 'all' || cleanTarget === 'local') {
        const localDir = this.resolveContainedDir(def.localSubdir);
        if (fs.existsSync(localDir)) {
          fs.rmSync(localDir, { recursive: true, force: true });
          this._appendLog(def.id, `🗑️ Đã xóa OpenMotion Local Studio (${localDir}).`);
        }
      }
      if (cleanTarget === 'all' || cleanTarget === 'skill') {
        const skillDir = this.resolveContainedDir(def.skillSubdir);
        if (fs.existsSync(skillDir)) {
          fs.rmSync(skillDir, { recursive: true, force: true });
          this._appendLog(def.id, `🗑️ Đã xóa OpenMotion Agent Skill (${skillDir}).`);
        }
      }
      rt.lastError = '';
      rt.step = '';
    } finally {
      rt.busy = false;
      rt.operation = '';
    }
    return await this.getModuleStatus(def.id);
  }

  stopAll() {
    for (const [, rt] of this.runtime.entries()) {
      if (rt.child) {
        try { rt.child.kill('SIGTERM'); } catch {}
        rt.child = null;
        rt.pid = null;
      }
    }
  }
}
