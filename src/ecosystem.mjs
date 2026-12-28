import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import crypto from 'node:crypto';
import { exec, execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, ROOT_DIR, ensureDataDir } from './config.mjs';
import { getEnhancedEnv } from './ai-models.mjs';
import { getOrCreateVaultKeyFile, encryptVaultSecret, decryptVaultSecret } from './vault-crypto.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

const VAULT_PATH = path.join(DATA_DIR, 'ecosystem.vault.json');
const VAULT_KEY_PATH = path.join(DATA_DIR, 'ecosystem.key');

// =========================================================
// AES-256-GCM Local Vault Encryption
// =========================================================
function getOrCreateVaultKey() {
  return getOrCreateVaultKeyFile(VAULT_KEY_PATH, ensureDataDir);
}

function encryptSecret(plain) {
  return encryptVaultSecret(String(plain || ''), VAULT_KEY_PATH, ensureDataDir);
}

function decryptSecret(stored) {
  return decryptVaultSecret(stored, VAULT_KEY_PATH);
}

function maskSecret(plain) {
  const s = String(plain || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 5)}...${s.slice(-4)}`;
}

function probeTcpPort(port, host = '127.0.0.1', timeoutMs = 450) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    const done = (ok) => {
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

function findInEnhancedPath(cmdName) {
  const env = getEnhancedEnv();
  const sep = process.platform === 'win32' ? ';' : ':';
  const dirs = String(env.PATH || '').split(sep).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, `${cmdName}${ext}`);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      } catch {}
    }
  }
  return null;
}

async function listRunningProcessNames() {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync('tasklist', ['/FO', 'CSV', '/NH'], { timeout: 3000, windowsHide: true });
      const names = new Set();
      for (const line of String(stdout || '').split(/\r?\n/)) {
        const m = line.match(/^"([^"]+)"/);
        if (m) names.add(m[1].toLowerCase());
      }
      return names;
    }
    const { stdout } = await execFileAsync('ps', ['-A', '-o', 'comm='], { timeout: 3000 });
    const names = new Set();
    for (const line of String(stdout || '').split(/\r?\n/)) {
      const clean = line.trim().toLowerCase();
      if (clean) names.add(path.basename(clean));
    }
    return names;
  } catch {
    return new Set();
  }
}

// =========================================================
// Built-in Software & Agent Detection (NOD, Unsloth, OpenClaw, Hermes)
// =========================================================
function detectNodPaths() {
  const home = os.homedir();
  const localApp = process.env.LOCALAPPDATA || '';
  const parentWorkspace = path.resolve(ROOT_DIR, '..');
  const binCandidates =
    process.platform === 'win32'
      ? [
          path.join(localApp, 'Programs', 'nod', 'nod.exe'),
          path.join(localApp, 'nod', 'nod.exe'),
          'C:\\Program Files\\nod\\nod.exe'
        ]
      : process.platform === 'darwin'
      ? ['/Applications/NOD.app/Contents/MacOS/NOD', '/Applications/nod.app/Contents/MacOS/nod']
      : ['/usr/bin/nod', '/usr/local/bin/nod'];

  const startScript = path.join(parentWorkspace, 'Start-NOD-AI.ps1');
  const binPath = binCandidates.find((p) => fs.existsSync(p)) || findInEnhancedPath('nod') || null;
  const dataDir =
    process.platform === 'win32'
      ? [path.join(process.env.APPDATA || '', 'nod'), path.join(localApp, 'nod')].find((p) => p && fs.existsSync(p)) || ''
      : [path.join(home, '.config', 'nod'), path.join(home, '.nod')].find((p) => fs.existsSync(p)) || '';

  return {
    binPath,
    startScript: fs.existsSync(startScript) ? startScript : '',
    dataDir
  };
}

function detectUnslothPaths() {
  const home = os.homedir();
  const dotUnsloth = path.join(home, '.unsloth');
  let studioHome = '';
  try {
    const homeMarker = path.join(dotUnsloth, 'desktop_studio_home');
    if (fs.existsSync(homeMarker)) {
      const val = fs.readFileSync(homeMarker, 'utf8').trim();
      if (val && fs.existsSync(val)) studioHome = val;
    }
  } catch {}

  const binCandidates = [];
  if (studioHome) {
    binCandidates.push(
      path.join(path.dirname(studioHome), 'unsloth-studio.exe'),
      path.join(studioHome, 'unsloth-studio.exe'),
      path.join(studioHome, 'bin', 'unsloth-studio.exe')
    );
  }
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    binCandidates.push(
      'D:\\Unsloth\\unsloth-studio.exe',
      'C:\\Unsloth\\unsloth-studio.exe',
      path.join(localApp, 'Unsloth', 'unsloth-studio.exe'),
      path.join(localApp, 'Programs', 'Unsloth', 'unsloth-studio.exe')
    );
  } else {
    binCandidates.push('/usr/local/bin/unsloth', path.join(home, '.local', 'bin', 'unsloth'));
  }

  const binPath = binCandidates.find((p) => fs.existsSync(p)) || findInEnhancedPath('unsloth') || null;
  const exportsDir = studioHome && fs.existsSync(path.join(studioHome, 'exports')) ? path.join(studioHome, 'exports') : '';
  const runsDir = studioHome && fs.existsSync(path.join(studioHome, 'runs')) ? path.join(studioHome, 'runs') : '';

  let exportCount = 0;
  let runCount = 0;
  try { if (exportsDir) exportCount = fs.readdirSync(exportsDir).length; } catch {}
  try { if (runsDir) runCount = fs.readdirSync(runsDir).length; } catch {}

  return {
    binPath,
    studioHome: studioHome || (fs.existsSync(dotUnsloth) ? dotUnsloth : ''),
    exportsDir,
    runsDir,
    exportCount,
    runCount
  };
}

function detectOpenClawPaths() {
  const home = os.homedir();
  const binPath = findInEnhancedPath('openclaw') || findInEnhancedPath('clawdbot') || null;
  const homeDir = [path.join(home, '.openclaw'), path.join(home, '.clawdbot')].find((p) => fs.existsSync(p)) || '';
  return { binPath, homeDir };
}

function detectHermesPaths() {
  const home = os.homedir();
  const binPath = findInEnhancedPath('hermes') || null;
  const homeDir = [path.join(home, '.hermes'), path.join(home, '.config', 'hermes')].find((p) => fs.existsSync(p)) || '';
  return { binPath, homeDir };
}

// =========================================================
// EcosystemManager
// =========================================================
export class EcosystemManager {
  constructor({ getConfig, getOllamaUrl = null } = {}) {
    this.getConfig = getConfig;
    this.getOllamaUrl = getOllamaUrl;
    this.vault = this.load();
    this.cachedDetect = { at: 0, items: null };
  }

  defaultVault() {
    return {
      version: 1,
      builtinConfigs: {
        nod: {
          endpointUrl: '',
          model: '',
          apiKeyEnc: '',
          enabled: true,
          notes: 'Kết nối NOD Desktop + Ollama Local AI'
        },
        unsloth: {
          endpointUrl: 'http://127.0.0.1:8888/v1',
          model: '',
          apiKeyEnc: '',
          enabled: true,
          notes: 'Unsloth Studio / Fine-tuning & Local GGUF Server'
        },
        openclaw: {
          endpointUrl: 'http://127.0.0.1:18789',
          model: 'openclaw',
          apiKeyEnc: '',
          enabled: true,
          notes: 'OpenClaw Autonomous Agent Gateway / CLI'
        },
        hermes: {
          endpointUrl: 'http://127.0.0.1:8642/v1',
          model: 'hermes-agent',
          apiKeyEnc: '',
          enabled: true,
          notes: 'Nous Research Hermes Agent CLI / API'
        }
      },
      customAgents: [],
      dispatchLog: []
    };
  }

  load() {
    ensureDataDir();
    if (!fs.existsSync(VAULT_PATH)) {
      const init = this.defaultVault();
      atomicWriteFileSync(VAULT_PATH, JSON.stringify(init, null, 2), { encoding: 'utf8', mode: 0o600 });
      return init;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(VAULT_PATH, 'utf8'));
      const def = this.defaultVault();
      return {
        version: 1,
        builtinConfigs: {
          nod: { ...def.builtinConfigs.nod, ...(parsed.builtinConfigs?.nod || {}) },
          unsloth: { ...def.builtinConfigs.unsloth, ...(parsed.builtinConfigs?.unsloth || {}) },
          openclaw: { ...def.builtinConfigs.openclaw, ...(parsed.builtinConfigs?.openclaw || {}) },
          hermes: { ...def.builtinConfigs.hermes, ...(parsed.builtinConfigs?.hermes || {}) }
        },
        customAgents: Array.isArray(parsed.customAgents) ? parsed.customAgents : [],
        dispatchLog: Array.isArray(parsed.dispatchLog) ? parsed.dispatchLog : []
      };
    } catch {
      return this.defaultVault();
    }
  }

  save() {
    ensureDataDir();
    this.vault.dispatchLog = (this.vault.dispatchLog || []).slice(0, 60);
    atomicWriteFileSync(VAULT_PATH, JSON.stringify(this.vault, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  recordLog(entry) {
    this.vault.dispatchLog.unshift({
      id: `eco-${crypto.randomBytes(4).toString('hex')}`,
      at: new Date().toISOString(),
      ...entry
    });
    this.vault.dispatchLog = this.vault.dispatchLog.slice(0, 60);
    this.save();
  }

  async detectBuiltins(force = false) {
    const now = Date.now();
    if (!force && this.cachedDetect.items && now - this.cachedDetect.at < 15000) {
      return this.cachedDetect.items;
    }

    const [procs, openclawPortUp, hermesPortUp, unslothPort8888, unslothPort8000, ollamaPortUp] = await Promise.all([
      listRunningProcessNames(),
      probeTcpPort(18789),
      probeTcpPort(8642),
      probeTcpPort(8888),
      probeTcpPort(8000),
      probeTcpPort(11434)
    ]);

    const nodInfo = detectNodPaths();
    const unslothInfo = detectUnslothPaths();
    const openclawInfo = detectOpenClawPaths();
    const hermesInfo = detectHermesPaths();

    const nodRunning = procs.has('nod.exe') || procs.has('nod');
    const unslothRunning = procs.has('unsloth-studio.exe') || procs.has('unsloth') || procs.has('llama-server.exe') || unslothPort8888;
    const openclawRunning = procs.has('openclaw.exe') || procs.has('openclaw') || openclawPortUp;
    const hermesRunning = procs.has('hermes.exe') || procs.has('hermes') || hermesPortUp;

    const cfg = this.getConfig ? this.getConfig() : {};
    const ollamaUrl = (this.getOllamaUrl ? this.getOllamaUrl() : cfg.ollamaUrl) || 'http://127.0.0.1:11434';
    const bc = this.vault.builtinConfigs;

    const items = [
      {
        id: 'nod',
        name: 'NOD AI Desktop',
        icon: '🧠',
        category: 'software',
        description: 'Ứng dụng AI Desktop cục bộ dùng chung Ollama + TunLink AI Bus',
        installed: Boolean(nodInfo.binPath || nodInfo.dataDir || nodRunning),
        running: nodRunning,
        ollamaReady: ollamaPortUp,
        binPath: nodInfo.binPath || '',
        startScript: nodInfo.startScript || '',
        dataDir: nodInfo.dataDir || '',
        endpointUrl: bc.nod.endpointUrl || ollamaUrl,
        model: bc.nod.model || cfg.activeModel || cfg.defaultModel || '',
        hasApiKey: Boolean(bc.nod.apiKeyEnc),
        enabled: bc.nod.enabled !== false,
        canLaunch: Boolean(nodInfo.binPath || nodInfo.startScript),
        installCmd: 'Tải NOD Desktop tại thư mục NOD AI hoặc gắn đường dẫn nod.exe'
      },
      {
        id: 'unsloth',
        name: 'Unsloth Studio',
        icon: '🦥',
        category: 'software',
        description: 'Fine-tuning LLM siêu nhanh, quản lý GGUF/Exports & Local Inference Server',
        installed: Boolean(unslothInfo.binPath || unslothInfo.studioHome || unslothRunning),
        running: unslothRunning,
        binPath: unslothInfo.binPath || '',
        studioHome: unslothInfo.studioHome || '',
        exportsDir: unslothInfo.exportsDir || '',
        exportCount: unslothInfo.exportCount || 0,
        runCount: unslothInfo.runCount || 0,
        endpointUrl: bc.unsloth.endpointUrl || (unslothPort8888 ? 'http://127.0.0.1:8888/v1' : (unslothPort8000 ? 'http://127.0.0.1:8000/v1' : 'http://127.0.0.1:8888/v1')),
        model: bc.unsloth.model || '',
        hasApiKey: Boolean(bc.unsloth.apiKeyEnc),
        enabled: bc.unsloth.enabled !== false,
        canLaunch: Boolean(unslothInfo.binPath),
        installCmd: 'pip install unsloth  (hoặc tải Unsloth Studio Desktop)'
      },
      {
        id: 'openclaw',
        name: 'OpenClaw Agent',
        icon: '🦞',
        category: 'agent',
        description: 'Autonomous AI Agent chạy liên tục, hỗ trợ CLI `openclaw` & Gateway :18789',
        installed: Boolean(openclawInfo.binPath || openclawInfo.homeDir || openclawRunning),
        running: openclawRunning,
        gatewayOnline: openclawPortUp,
        binPath: openclawInfo.binPath || '',
        homeDir: openclawInfo.homeDir || '',
        endpointUrl: bc.openclaw.endpointUrl || 'http://127.0.0.1:18789',
        model: bc.openclaw.model || 'openclaw',
        hasApiKey: Boolean(bc.openclaw.apiKeyEnc),
        enabled: bc.openclaw.enabled !== false,
        canLaunch: Boolean(openclawInfo.binPath),
        installCmd: 'npm install -g openclaw@latest'
      },
      {
        id: 'hermes',
        name: 'Hermes Agent',
        icon: '🪽',
        category: 'agent',
        description: 'Nous Research Hermes Agent (CLI `hermes` & OpenAI-compatible Gateway)',
        installed: Boolean(hermesInfo.binPath || hermesInfo.homeDir || hermesRunning),
        running: hermesRunning,
        gatewayOnline: hermesPortUp,
        binPath: hermesInfo.binPath || '',
        homeDir: hermesInfo.homeDir || '',
        endpointUrl: bc.hermes.endpointUrl || 'http://127.0.0.1:8642/v1',
        model: bc.hermes.model || 'hermes-agent',
        hasApiKey: Boolean(bc.hermes.apiKeyEnc),
        enabled: bc.hermes.enabled !== false,
        canLaunch: Boolean(hermesInfo.binPath),
        installCmd:
          process.platform === 'win32'
            ? 'pip install hermes-agent  (hoặc chạy trong WSL: curl -fsSL https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh | bash)'
            : 'curl -fsSL https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh | bash'
      }
    ];

    this.cachedDetect = { at: now, items };
    return items;
  }

  async getPublicState({ force = false } = {}) {
    const builtins = await this.detectBuiltins(force);
    const cfg = this.getConfig ? this.getConfig() : {};
    const port = cfg.httpPort || 48788;
    const baseUrl = `http://127.0.0.1:${port}`;

    return {
      builtins,
      customAgents: this.vault.customAgents.map((a) => ({
        id: a.id,
        name: a.name,
        icon: a.icon || '🤖',
        mode: a.mode, // openai-http | webhook | cli
        endpointUrl: a.endpointUrl || '',
        model: a.model || '',
        cliCommand: a.cliCommand || '',
        cwd: a.cwd || '',
        enabled: a.enabled !== false,
        hasApiKey: Boolean(a.apiKeyEnc),
        keyPreview: a.apiKeyEnc ? maskSecret(decryptSecret(a.apiKeyEnc)) : '',
        stats: a.stats || { calls: 0, lastUsedAt: null, lastError: null }
      })),
      bridgeSnippets: {
        tunlinkBaseUrl: baseUrl,
        aiBusAskUrl: `${baseUrl}/api/ai-bus/ask`,
        aiBusRosterUrl: `${baseUrl}/api/ai-bus/roster`,
        cloudApiUrl: `${baseUrl}/api/cloud/state`,
        openClawSkill: `# TunLink Multi-Machine Swarm Bridge\n- Roster: GET ${baseUrl}/api/ai-bus/roster\n- Dispatch Swarm Task: POST ${baseUrl}/api/ai-bus/ask {"from":"openclaw","instruction":"<task>","mode":"swarm"}\n- Cloud Drives & Backup: GET ${baseUrl}/api/cloud/state`,
        hermesInstruction: `# TunLink OpenAI-Compatible Gateway for Hermes Agent (~/.hermes/config.yaml)\nmodel:\n  provider: custom\n  default: swarm/auto\n  base_url: ${baseUrl}/v1\n  api_key: "<CREATE_KEY_IN_TUNLINK_EXTERNAL_API_TAB>"\n  api_mode: "chat_completions"\n\n# Or local AI Bus inside Hub: POST ${baseUrl}/api/ai-bus/ask {"from":"hermes","instruction":"...","mode":"swarm"}`
      },
      dispatchLog: this.vault.dispatchLog.slice(0, 20)
    };
  }

  saveBuiltinConfig(id, payload = {}) {
    const key = String(id || '').toLowerCase();
    if (!this.vault.builtinConfigs[key]) throw new Error(`Không hỗ trợ ứng dụng tích hợp sẵn: ${id}`);
    const cur = this.vault.builtinConfigs[key];
    if (typeof payload.endpointUrl === 'string') cur.endpointUrl = payload.endpointUrl.trim();
    if (typeof payload.model === 'string') cur.model = payload.model.trim();
    if (typeof payload.enabled === 'boolean') cur.enabled = payload.enabled;
    if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
      cur.apiKeyEnc = encryptSecret(payload.apiKey.trim());
    }
    this.save();
    this.cachedDetect = { at: 0, items: null };
    return { ok: true, id: key };
  }

  upsertCustomAgent(payload = {}) {
    const mode = String(payload.mode || 'openai-http').toLowerCase();
    if (!['openai-http', 'webhook', 'cli'].includes(mode)) {
      throw new Error('Chế độ Agent phải là openai-http, webhook hoặc cli.');
    }
    const existing = payload.id ? this.vault.customAgents.find((a) => a.id === payload.id) : null;
    const id = existing?.id || `agt-${crypto.randomBytes(4).toString('hex')}`;
    const name = String(payload.name || existing?.name || '').trim();
    if (!name) throw new Error('Thiếu tên Phần mềm / Agent.');

    const rawKey = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    const apiKeyEnc = rawKey ? encryptSecret(rawKey) : (existing?.apiKeyEnc || '');

    const rec = {
      id,
      name,
      icon: String(payload.icon || existing?.icon || '🤖').trim().slice(0, 4),
      mode,
      endpointUrl: String(payload.endpointUrl ?? existing?.endpointUrl ?? '').trim(),
      model: String(payload.model ?? existing?.model ?? '').trim(),
      cliCommand: String(payload.cliCommand ?? existing?.cliCommand ?? '').trim(),
      cwd: String(payload.cwd ?? existing?.cwd ?? '').trim(),
      apiKeyEnc,
      enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : (existing ? existing.enabled !== false : true),
      stats: existing?.stats || { calls: 0, lastUsedAt: null, lastError: null }
    };

    if ((mode === 'openai-http' || mode === 'webhook') && !rec.endpointUrl) {
      throw new Error('Thiếu Endpoint URL cho Agent.');
    }
    if (mode === 'cli' && !rec.cliCommand) {
      throw new Error('Thiếu lệnh CLI (vd: openclaw agent --message "{{prompt}}").');
    }

    if (existing) Object.assign(existing, rec);
    else this.vault.customAgents.unshift(rec);
    this.save();
    this.recordLog({ target: name, kind: 'agent-save', status: 'ok', message: `Đã lưu Agent "${name}" (${mode})` });
    return rec;
  }

  deleteCustomAgent(id) {
    this.vault.customAgents = this.vault.customAgents.filter((a) => a.id !== id);
    this.save();
  }

  async launchApp(id) {
    const builtins = await this.detectBuiltins(true);
    const app = builtins.find((b) => b.id === id);
    if (!app) throw new Error(`Không tìm thấy phần mềm: ${id}`);

    if (id === 'nod') {
      if (app.startScript && process.platform === 'win32') {
        spawn('powershell.exe', ['-ExecutionPolicy', 'Bypass', '-File', app.startScript], {
          detached: true,
          stdio: 'ignore'
        }).unref();
        this.recordLog({ target: app.name, kind: 'launch', status: 'ok', message: `Đã chạy ${path.basename(app.startScript)}` });
        return { ok: true, message: 'Đã khởi chạy NOD AI + Ollama!' };
      }
      if (app.binPath) {
        spawn(app.binPath, [], { detached: true, stdio: 'ignore' }).unref();
        this.recordLog({ target: app.name, kind: 'launch', status: 'ok', message: `Đã mở ${app.binPath}` });
        return { ok: true, message: 'Đã mở ứng dụng NOD Desktop!' };
      }
      throw new Error('Chưa tìm thấy nod.exe trên máy này.');
    }

    if (id === 'unsloth') {
      if (app.binPath) {
        spawn(app.binPath, [], { detached: true, stdio: 'ignore' }).unref();
        this.recordLog({ target: app.name, kind: 'launch', status: 'ok', message: `Đã mở ${app.binPath}` });
        return { ok: true, message: 'Đã mở Unsloth Studio!' };
      }
      throw new Error('Chưa tìm thấy unsloth-studio.exe trên máy này.');
    }

    if (id === 'openclaw') {
      if (app.binPath) {
        const env = getEnhancedEnv();
        if (process.platform === 'win32') {
          spawn('cmd.exe', ['/c', 'start', 'OpenClaw Gateway', 'cmd.exe', '/k', 'openclaw gateway'], { detached: true, stdio: 'ignore', env }).unref();
        } else {
          spawn(app.binPath, ['gateway'], { detached: true, stdio: 'ignore', env }).unref();
        }
        return { ok: true, message: 'Đã khởi chạy OpenClaw Gateway (cổng 18789)!' };
      }
      throw new Error('Chưa cài đặt OpenClaw CLI. Bấm "⬇️ Cài nhanh" để cài `npm install -g openclaw@latest`.');
    }

    if (id === 'hermes') {
      if (app.binPath) {
        const env = getEnhancedEnv();
        if (process.platform === 'win32') {
          spawn('cmd.exe', ['/c', 'start', 'Hermes Agent', 'cmd.exe', '/k', 'hermes'], { detached: true, stdio: 'ignore', env }).unref();
        } else {
          spawn(app.binPath, [], { detached: true, stdio: 'ignore', env }).unref();
        }
        return { ok: true, message: 'Đã mở Hermes Agent!' };
      }
      throw new Error('Chưa cài đặt Hermes Agent CLI. Bấm "⬇️ Cài nhanh" hoặc cấu hình Endpoint URL tới máy đang chạy Hermes.');
    }

    throw new Error(`Không hỗ trợ khởi chạy trực tiếp: ${id}`);
  }

  installApp(id) {
    const key = String(id || '').toLowerCase();
    const env = getEnhancedEnv();
    if (key === 'openclaw') {
      if (process.platform === 'win32') {
        spawn('cmd.exe', ['/c', 'start', 'Install OpenClaw', 'cmd.exe', '/k', 'echo [TunLink] Dang cai dat OpenClaw... && npm install -g openclaw@latest && echo. && echo Cai xong! Chay "openclaw onboard" hoac "openclaw gateway" de bat dau.'], {
          detached: true,
          stdio: 'ignore',
          env
        }).unref();
        return { ok: true, message: 'Đã mở cửa sổ cài OpenClaw (npm install -g openclaw@latest)!' };
      }
      spawn('bash', ['-lc', 'npm install -g openclaw@latest'], { detached: true, stdio: 'ignore', env }).unref();
      return { ok: true, message: 'Swarm đang tự động cài OpenClaw nền (`npm install -g openclaw@latest`)!' };
    }
    if (key === 'hermes') {
      if (process.platform === 'win32') {
        spawn('cmd.exe', ['/c', 'start', 'Install Hermes Agent', 'cmd.exe', '/k', 'echo [TunLink] Dang cai dat Hermes Agent (Nous Research)... && python -m pip install -U hermes-agent || pip install -U hermes-agent'], {
          detached: true,
          stdio: 'ignore',
          env
        }).unref();
        return { ok: true, message: 'Đã mở cửa sổ cài Hermes Agent (pip install hermes-agent)!' };
      }
      spawn('bash', ['-lc', 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash || python3 -m pip install --user -U hermes-agent'], { detached: true, stdio: 'ignore', env }).unref();
      return { ok: true, message: 'Swarm đang tự động cài Hermes Agent nền!' };
    }
    if (key === 'gpt4all') {
      if (process.platform === 'win32') {
        spawn('cmd.exe', ['/c', 'start', 'Install GPT4All', 'cmd.exe', '/k', 'echo [TunLink] Dang cai dat GPT4All... && winget install -e --id Nomic.GPT4All --silent || python -m pip install --user -U gpt4all'], {
          detached: true,
          stdio: 'ignore',
          env
        }).unref();
        return { ok: true, message: 'Đã mở cửa sổ cài GPT4All!' };
      }
      spawn('bash', ['-lc', 'python3 -m pip install --user --upgrade --break-system-packages gpt4all || python3 -m pip install --user --upgrade gpt4all'], { detached: true, stdio: 'ignore', env }).unref();
      return { ok: true, message: 'Swarm đang tự động cài GPT4All nền!' };
    }
    if (key === 'unsloth') {
      if (process.platform === 'win32') {
        spawn('cmd.exe', ['/c', 'start', 'Install Unsloth', 'cmd.exe', '/k', 'echo [TunLink] Dang cai dat Unsloth Python... && python -m pip install -U unsloth'], {
          detached: true,
          stdio: 'ignore',
          env
        }).unref();
        return { ok: true, message: 'Đã mở cửa sổ cài Unsloth (pip install unsloth)!' };
      }
      spawn('bash', ['-lc', 'python3 -m pip install --user -U unsloth'], { detached: true, stdio: 'ignore', env }).unref();
      return { ok: true, message: 'Swarm đang tự động cài Unsloth nền!' };
    }
    return { ok: false, error: `Hãy tải bộ cài chính thức của ${id} hoặc gắn đường dẫn ứng dụng.` };
  }

  // =========================================================
  // Universal Dispatch to NOD / Unsloth / OpenClaw / Hermes / Custom Agent
  // =========================================================
  async callOpenAiCompatible({ baseUrl, apiKey = '', model = '', prompt = '', systemPrompt = '' }) {
    const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
    const url = cleanBase.endsWith('/chat/completions')
      ? cleanBase
      : cleanBase.endsWith('/v1')
      ? `${cleanBase}/chat/completions`
      : `${cleanBase}/v1/chat/completions`;

    // Auto-pick first model from /models if none provided
    let useModel = String(model || '').trim();
    if (!useModel) {
      try {
        const mUrl = url.replace(/\/chat\/completions$/, '/models');
        const mRes = await fetch(mUrl, {
          headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
        });
        if (mRes.ok) {
          const mData = await mRes.json();
          useModel = mData.data?.[0]?.id || mData.models?.[0]?.name || 'default';
        }
      } catch {}
    }

    const messages = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    messages.push({ role: 'user', content: String(prompt || '') });

    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: useModel || 'default', messages, stream: false, temperature: 0.2 })
    });
    const raw = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch {}
    if (!res.ok) {
      throw new Error(`Endpoint ${url} trả về HTTP ${res.status}: ${parsed?.error?.message || raw.slice(0, 240)}`);
    }
    const reply =
      parsed?.choices?.[0]?.message?.content ||
      parsed?.message?.content ||
      parsed?.response ||
      parsed?.output ||
      raw.slice(0, 2000);
    return { ok: true, model: useModel || parsed?.model || 'default', reply: String(reply).trim() };
  }

  async dispatchToAgent(agentId, { prompt = '', systemPrompt = '', model = '' } = {}) {
    const id = String(agentId || '').trim().toLowerCase();
    const text = String(prompt || '').trim();
    if (!text) throw new Error('Thiếu nội dung lệnh gửi cho Agent.');

    const startedAt = Date.now();
    const builtins = await this.detectBuiltins(false);
    const builtin = builtins.find((b) => b.id === id);

    try {
      if (builtin) {
        const bc = this.vault.builtinConfigs[id] || {};
        const apiKey = decryptSecret(bc.apiKeyEnc);
        const useModel = model || bc.model || builtin.model || '';

        // 1. NOD -> calls Ollama / configured OpenAI endpoint
        if (id === 'nod') {
          const base = bc.endpointUrl || builtin.endpointUrl || 'http://127.0.0.1:11434';
          const out = await this.callOpenAiCompatible({ baseUrl: base, apiKey, model: useModel, prompt: text, systemPrompt });
          this.recordLog({ target: builtin.name, kind: 'dispatch', status: 'ok', durationMs: Date.now() - startedAt, message: text.slice(0, 120) });
          return { ok: true, agentId: id, agentName: builtin.name, ...out };
        }

        // 2. Unsloth Studio -> OpenAI-compatible local server (vLLM / llama-server / Studio API)
        if (id === 'unsloth') {
          const base = bc.endpointUrl || builtin.endpointUrl || 'http://127.0.0.1:8888/v1';
          const out = await this.callOpenAiCompatible({ baseUrl: base, apiKey, model: useModel, prompt: text, systemPrompt });
          this.recordLog({ target: builtin.name, kind: 'dispatch', status: 'ok', durationMs: Date.now() - startedAt, message: text.slice(0, 120) });
          return { ok: true, agentId: id, agentName: builtin.name, ...out };
        }

        // 3. OpenClaw -> prefer Gateway HTTP if reachable, else CLI `openclaw agent --message`
        if (id === 'openclaw') {
          if (builtin.gatewayOnline || (bc.endpointUrl && !builtin.binPath)) {
            const base = bc.endpointUrl || 'http://127.0.0.1:18789';
            const out = await this.callOpenAiCompatible({ baseUrl: base, apiKey, model: useModel || 'openclaw', prompt: text, systemPrompt });
            this.recordLog({ target: builtin.name, kind: 'dispatch', status: 'ok', durationMs: Date.now() - startedAt, message: text.slice(0, 120) });
            return { ok: true, agentId: id, agentName: builtin.name, ...out };
          }
          if (builtin.binPath) {
            const env = getEnhancedEnv();
            const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(builtin.binPath);
            const { stdout, stderr } = isBatch
              ? await execFileAsync('cmd.exe', ['/d', '/s', '/c', `"${builtin.binPath}" agent --message "${text.replace(/"/g, '\\"')}"`], { timeout: 180000, windowsHide: true, env })
              : await execFileAsync(builtin.binPath, ['agent', '--message', text], { timeout: 180000, windowsHide: true, env });
            const reply = (stdout || stderr || '').trim() || 'OpenClaw đã hoàn tất.';
            this.recordLog({ target: builtin.name, kind: 'dispatch', status: 'ok', durationMs: Date.now() - startedAt, message: text.slice(0, 120) });
            return { ok: true, agentId: id, agentName: builtin.name, model: 'openclaw-cli', reply };
          }
          throw new Error('OpenClaw chưa chạy Gateway (:18789) và chưa cài CLI trên máy này.');
        }

        // 4. Hermes Agent -> prefer CLI if installed and no gateway, else OpenAI-compatible Gateway
        if (id === 'hermes') {
          if (builtin.gatewayOnline || (bc.endpointUrl && !builtin.binPath)) {
            const base = bc.endpointUrl || 'http://127.0.0.1:8642/v1';
            const out = await this.callOpenAiCompatible({ baseUrl: base, apiKey, model: useModel || 'hermes-agent', prompt: text, systemPrompt });
            this.recordLog({ target: builtin.name, kind: 'dispatch', status: 'ok', durationMs: Date.now() - startedAt, message: text.slice(0, 120) });
            return { ok: true, agentId: id, agentName: builtin.name, ...out };
          }
          if (builtin.binPath) {
            const env = getEnhancedEnv();
            const { stdout, stderr } = await execFileAsync(builtin.binPath, ['chat', '-q', text], { timeout: 180000, windowsHide: true, env });
            const reply = (stdout || stderr || '').trim() || 'Hermes Agent đã hoàn tất.';
            this.recordLog({ target: builtin.name, kind: 'dispatch', status: 'ok', durationMs: Date.now() - startedAt, message: text.slice(0, 120) });
            return { ok: true, agentId: id, agentName: builtin.name, model: 'hermes-cli', reply };
          }
          throw new Error('Hermes Agent chưa chạy Gateway (:8642) và chưa cài CLI trên máy này.');
        }
      }

      // 5. Custom Agent lookup (by id or case-insensitive name)
      const custom = this.vault.customAgents.find(
        (a) => a.id.toLowerCase() === id || a.name.toLowerCase() === id
      );
      if (!custom) {
        throw new Error(`Không tìm thấy phần mềm hoặc Agent "${agentId}". Các mã có sẵn: nod, unsloth, openclaw, hermes${this.vault.customAgents.length ? ', ' + this.vault.customAgents.map((a) => a.name).join(', ') : ''}.`);
      }
      if (custom.enabled === false) throw new Error(`Agent "${custom.name}" đang tạm tắt.`);

      custom.stats = custom.stats || { calls: 0 };
      custom.stats.calls = (custom.stats.calls || 0) + 1;
      custom.stats.lastUsedAt = new Date().toISOString();
      const apiKey = decryptSecret(custom.apiKeyEnc);

      if (custom.mode === 'openai-http') {
        const out = await this.callOpenAiCompatible({
          baseUrl: custom.endpointUrl,
          apiKey,
          model: model || custom.model,
          prompt: text,
          systemPrompt
        });
        custom.stats.lastError = null;
        this.save();
        this.recordLog({ target: custom.name, kind: 'dispatch', status: 'ok', durationMs: Date.now() - startedAt, message: text.slice(0, 120) });
        return { ok: true, agentId: custom.id, agentName: custom.name, ...out };
      }

      if (custom.mode === 'webhook') {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        const cfg = this.getConfig ? this.getConfig() : {};
        const res = await fetch(custom.endpointUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            source: 'TunLink',
            nodeName: cfg.nodeName || os.hostname(),
            prompt: text,
            systemPrompt,
            timestamp: new Date().toISOString()
          })
        });
        const raw = await res.text();
        if (!res.ok) throw new Error(`Webhook Agent lỗi HTTP ${res.status}: ${raw.slice(0, 200)}`);
        let reply = raw;
        try {
          const j = JSON.parse(raw);
          reply = j.reply || j.output || j.message || j.text || j.result || raw;
        } catch {}
        custom.stats.lastError = null;
        this.save();
        this.recordLog({ target: custom.name, kind: 'dispatch', status: 'ok', durationMs: Date.now() - startedAt, message: text.slice(0, 120) });
        return { ok: true, agentId: custom.id, agentName: custom.name, model: 'webhook', reply: String(reply).trim() };
      }

      if (custom.mode === 'cli') {
        const safePrompt = text.replace(/"/g, '\\"');
        const cmd = custom.cliCommand.includes('{{prompt}}')
          ? custom.cliCommand.replace(/\{\{prompt\}\}/g, safePrompt)
          : `${custom.cliCommand} "${safePrompt}"`;
        const { stdout, stderr } = await execAsync(cmd, {
          cwd: custom.cwd || ROOT_DIR,
          timeout: 180000,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          env: getEnhancedEnv()
        });
        const reply = (stdout || stderr || '').trim() || 'Đã chạy xong lệnh Agent CLI.';
        custom.stats.lastError = null;
        this.save();
        this.recordLog({ target: custom.name, kind: 'dispatch', status: 'ok', durationMs: Date.now() - startedAt, message: text.slice(0, 120) });
        return { ok: true, agentId: custom.id, agentName: custom.name, model: 'cli', reply };
      }

      throw new Error(`Chế độ Agent không hợp lệ: ${custom.mode}`);
    } catch (err) {
      this.recordLog({ target: agentId, kind: 'dispatch', status: 'error', durationMs: Date.now() - startedAt, message: err.message });
      throw err;
    }
  }
}
