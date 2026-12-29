import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { sendWakeOnLan } from './wol.mjs';
import { areMultiBootSiblingNodes } from './machine-identity.mjs';
import { isAndroidMobilePeer, pickPeerWatchdogHealAction } from './update-busy-guard.mjs';

const execFileAsync = promisify(execFile);
const WATCHDOG_STATE_PATH = path.join(DATA_DIR, 'watchdog.state.json');

export const APP_WATCH_PRESETS = [
  {
    name: 'Ollama Local AI',
    processName: process.platform === 'win32' ? 'ollama' : 'ollama',
    startCommand: 'ollama serve',
    checkUrl: 'http://127.0.0.1:11434/api/tags'
  },
  {
    name: 'RustDesk Remote',
    processName: 'rustdesk',
    startCommand: process.platform === 'win32' ? '"C:\\Program Files\\RustDesk\\rustdesk.exe"' : 'rustdesk',
    checkUrl: ''
  },
  {
    name: 'CrossDesk Remote',
    processName: process.platform === 'win32' ? 'CrossDesk' : 'crossdesk',
    startCommand: process.platform === 'win32' ? '"C:\\Program Files\\CrossDesk\\CrossDesk.exe"' : 'crossdesk',
    checkUrl: ''
  },
  {
    name: 'Cloudflared Tunnel',
    processName: 'cloudflared',
    startCommand: '',
    checkUrl: ''
  }
];

function defaultWatchdogConfig() {
  return {
    enabled: true,
    intervalSec: 45,
    peerFailureThreshold: 3,
    autoHealSelf: true,
    autoHealPeers: true,
    autoWolOfflinePeers: false,
    autoUpdateMobile: true,
    maxTaskHungMin: 15,
    watchedApps: []
  };
}

/**
 * Inspect whether a local process is running AND responding (detects BOTH crashed apps & frozen Windows GUI apps!)
 */
async function inspectLocalProcess(processName, checkUrl = '') {
  const cleanName = String(processName || '').replace(/\.exe$/i, '').trim();
  let running = false;
  let responding = true;
  let pids = [];

  if (cleanName) {
    if (process.platform === 'win32') {
      try {
        const ps = `$p = Get-Process -Name '${cleanName.replace(/'/g, "''")}' -ErrorAction SilentlyContinue; if ($p) { $p | Select-Object Id,Responding | ConvertTo-Json -Compress }`;
        const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', ps], {
          timeout: 6000,
          windowsHide: true
        });
        const raw = (stdout || '').trim();
        if (raw) {
          const parsed = JSON.parse(raw);
          const arr = Array.isArray(parsed) ? parsed : [parsed];
          running = arr.length > 0;
          pids = arr.map((x) => Number(x.Id)).filter(Boolean);
          // Frozen GUI app has Responding === false (ignore background services where MainWindowHandle is 0 — PS reports Responding=$true for console/headless)
          responding = arr.some((x) => x.Responding !== false);
        }
      } catch {
        running = false;
      }
    } else {
      try {
        const { stdout } = await execFileAsync('pgrep', ['-f', cleanName], { timeout: 4000 });
        pids = (stdout || '').split(/\r?\n/).map((s) => Number(s.trim())).filter(Boolean);
        running = pids.length > 0;
      } catch {
        running = false;
      }
    }
  }

  let httpOk = true;
  if (checkUrl) {
    try {
      const res = await fetch(checkUrl, { signal: AbortSignal.timeout(4000) });
      httpOk = res.ok || res.status < 500;
      if (!cleanName) running = httpOk;
    } catch {
      httpOk = false;
    }
  }

  const frozen = running && (!responding || (Boolean(checkUrl) && !httpOk));
  const crashed = !running && (!checkUrl || !httpOk);

  return {
    running,
    responding,
    httpOk,
    frozen,
    crashed,
    pids
  };
}

async function killAndRelaunchApp(app, pids = []) {
  // 1. Force-kill hung/frozen PIDs if any
  for (const pid of pids) {
    try {
      if (process.platform === 'win32') {
        await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 5000, windowsHide: true }).catch(() => {});
      } else {
        process.kill(pid, 'SIGKILL');
      }
    } catch {}
  }

  // 2. Relaunch detached if startCommand is configured
  const cmd = String(app.startCommand || '').trim();
  if (!cmd) {
    return { ok: false, message: 'Không có lệnh khởi chạy (startCommand) để mở lại ứng dụng.' };
  }

  if (process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/c', 'start', '""', cmd], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      shell: false
    });
    child.unref();
  } else {
    const child = spawn('sh', ['-c', cmd], {
      detached: true,
      stdio: 'ignore'
    });
    child.unref();
  }
  return { ok: true, message: `Đã khởi động lại "${app.name}"` };
}

export class MeshWatchdog {
  constructor({
    getConfig,
    getLinkedNodes,
    peerAuthHeaders,
    peerFetch = null,
    resolveTarget = null,
    getMobileApkMeta = null,
    notifyChannel = null,
    getBusyState,
    clearHungBusyState,
    getTunnelStatus,
    restartTunnel,
    restartTunLink,
    checkMacEngine = null,
    restartMacEngine = null,
    getBootMismatch = null,
    reconnectOutboundTunnel = null,
    onIncident,
    maxHealAttempts = 3,
    healWindowMs = 60 * 60_000
  }) {
    this.getConfig = getConfig;
    this.getLinkedNodes = getLinkedNodes;
    this.peerAuthHeaders = peerAuthHeaders;
    this.peerFetch = peerFetch;
    this.resolveTarget = resolveTarget;
    this.getMobileApkMeta = getMobileApkMeta;
    this.notifyChannel = notifyChannel;
    this.getBusyState = getBusyState;
    this.clearHungBusyState = clearHungBusyState;
    this.getTunnelStatus = getTunnelStatus;
    this.restartTunnel = restartTunnel;
    this.restartTunLink = restartTunLink;
    this.checkMacEngine = typeof checkMacEngine === 'function' ? checkMacEngine : null;
    this.restartMacEngine = typeof restartMacEngine === 'function' ? restartMacEngine : null;
    this.getBootMismatch = typeof getBootMismatch === 'function' ? getBootMismatch : null;
    this.reconnectOutboundTunnel = typeof reconnectOutboundTunnel === 'function' ? reconnectOutboundTunnel : null;
    this.onIncident = onIncident;
    this.maxHealAttempts = Math.max(1, Number(maxHealAttempts) || 3);
    this.healWindowMs = Math.max(1000, Number(healWindowMs) || 60 * 60_000);
    this._healHistory = new Map();

    const loaded = this.loadDisk();
    this.settings = loaded.settings;
    this.incidents = loaded.incidents;

    this.timer = null;
    this.lagTimer = null;
    this.running = false;
    this.eventLoopLagMs = 0;
    this.ollamaWasHealthy = false;
    this.peerStatus = {}; // nodeId -> { status, failures, lastSeenAt, latencyMs, issues, lastHealedAt, lastHealAction, nodeName }
    this.localHealth = {
      status: 'healthy',
      checkedAt: null,
      memPct: 0,
      eventLoopLagMs: 0,
      ollamaOk: null,
      tunnelOk: true,
      hungTask: false,
      appStates: []
    };
  }

  loadDisk() {
    ensureDataDir();
    if (!fs.existsSync(WATCHDOG_STATE_PATH)) {
      return { settings: defaultWatchdogConfig(), incidents: [] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(WATCHDOG_STATE_PATH, 'utf8'));
      return {
        settings: {
          ...defaultWatchdogConfig(),
          ...(parsed.settings || {}),
          watchedApps: Array.isArray(parsed.settings?.watchedApps) ? parsed.settings.watchedApps : []
        },
        incidents: Array.isArray(parsed.incidents) ? parsed.incidents : []
      };
    } catch {
      return { settings: defaultWatchdogConfig(), incidents: [] };
    }
  }

  saveDisk() {
    ensureDataDir();
    try {
      fs.writeFileSync(
        WATCHDOG_STATE_PATH,
        JSON.stringify({ settings: this.settings, incidents: this.incidents.slice(0, 100) }, null, 2),
        'utf8'
      );
    } catch {}
  }

  logIncident({ severity = 'warn', sourceNode, targetNode, issue, action, healed = false, detail = '' }) {
    const entry = {
      id: `wd-${crypto.randomBytes(4).toString('hex')}`,
      at: new Date().toISOString(),
      severity, // info | warn | critical | healed
      sourceNode: sourceNode || this.getConfig().nodeName,
      targetNode: targetNode || this.getConfig().nodeName,
      issue,
      action,
      healed: Boolean(healed),
      detail: String(detail || '').slice(0, 260)
    };
    this.incidents.unshift(entry);
    if (this.incidents.length > 100) this.incidents = this.incidents.slice(0, 100);
    this.saveDisk();
    if (this.onIncident) {
      try { this.onIncident(entry); } catch {}
    }
    return entry;
  }

  start() {
    this.stop();
    // Measure event-loop lag every 5s (detects frozen/blocked Node runtime!)
    let expected = Date.now() + 5000;
    this.lagTimer = setInterval(() => {
      const now = Date.now();
      this.eventLoopLagMs = Math.max(0, now - expected);
      expected = now + 5000;
    }, 5000);

    const intervalMs = Math.max(15, Number(this.settings.intervalSec) || 45) * 1000;
    this.timer = setInterval(() => {
      if (this.settings.enabled && !this.running) {
        this.runCycle({ trigger: 'auto' }).catch(() => {});
      }
    }, intervalMs);

    // First silent scan 12s after startup
    setTimeout(() => {
      if (this.settings.enabled && !this.running) {
        this.runCycle({ trigger: 'startup' }).catch(() => {});
      }
    }, 12000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.lagTimer) clearInterval(this.lagTimer);
    this.timer = null;
    this.lagTimer = null;
  }

  updateSettings(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return this.settings;
    if (typeof patch.enabled === 'boolean') this.settings.enabled = patch.enabled;
    const intervalSec = Number(patch.intervalSec);
    if (patch.intervalSec !== undefined && Number.isFinite(intervalSec) && intervalSec >= 15) {
      this.settings.intervalSec = Math.min(600, Math.round(intervalSec));
    }
    const peerThr = Number(patch.peerFailureThreshold);
    if (patch.peerFailureThreshold !== undefined && Number.isFinite(peerThr) && peerThr >= 1) {
      this.settings.peerFailureThreshold = Math.min(10, Math.round(peerThr));
    }
    if (typeof patch.autoHealSelf === 'boolean') this.settings.autoHealSelf = patch.autoHealSelf;
    if (typeof patch.autoHealPeers === 'boolean') this.settings.autoHealPeers = patch.autoHealPeers;
    if (typeof patch.autoWolOfflinePeers === 'boolean') this.settings.autoWolOfflinePeers = patch.autoWolOfflinePeers;
    if (typeof patch.autoUpdateMobile === 'boolean') this.settings.autoUpdateMobile = patch.autoUpdateMobile;
    const hungMin = Number(patch.maxTaskHungMin);
    if (patch.maxTaskHungMin !== undefined && Number.isFinite(hungMin) && hungMin >= 3) {
      this.settings.maxTaskHungMin = Math.min(120, Math.round(hungMin));
    }
    this.saveDisk();
    this.start();
    return this.settings;
  }

  async triggerMobileUpdateCheck(targetNodeId = '') {
    const nodes = this.getLinkedNodes ? this.getLinkedNodes() : [];
    const mobiles = nodes.filter(
      (n) => !n.isSelf && (n.platform === 'android' || n.deviceType === 'mobile') && (!targetNodeId || n.nodeId === targetNodeId)
    );
    if (mobiles.length === 0) {
      return { ok: false, error: 'Chưa có thiết bị Android nào được liên kết.' };
    }
    const results = [];
    for (const m of mobiles) {
      if (!m.online || !this.peerFetch || !this.resolveTarget) {
        results.push({ nodeId: m.nodeId, nodeName: m.nodeName, ok: false, error: 'Điện thoại đang offline' });
        continue;
      }
      const resolved = this.resolveTarget(m.nodeId, null);
      try {
        const res = await this.peerFetch(resolved, '/api/control/exec', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'check_update' })
        });
        const data = await res.json().catch(() => ({}));
        results.push({ nodeId: m.nodeId, nodeName: m.nodeName, ok: res.ok, ...data });
        this.logIncident({
          severity: 'info',
          sourceNode: this.getConfig().nodeName,
          targetNode: m.nodeName,
          issue: 'Kiểm tra cập nhật ứng dụng Android TunLink',
          action: data.message || 'Đã gửi lệnh check_update OTA tới điện thoại',
          healed: res.ok
        });
      } catch (err) {
        results.push({ nodeId: m.nodeId, nodeName: m.nodeName, ok: false, error: err.message });
      }
    }
    return { ok: true, results };
  }

  addWatchedApp(payload) {
    const name = String(payload.name || '').trim();
    const processName = String(payload.processName || '').trim();
    const startCommand = String(payload.startCommand || '').trim();
    const checkUrl = String(payload.checkUrl || '').trim();
    if (!name) throw new Error('Thiếu tên ứng dụng cần giám sát.');
    if (!processName && !checkUrl) throw new Error('Cần nhập tên tiến trình (vd: ollama) hoặc URL kiểm tra.');

    const app = {
      id: payload.id || `app-${crypto.randomBytes(4).toString('hex')}`,
      name,
      processName,
      startCommand,
      checkUrl,
      enabled: payload.enabled !== false,
      autoRestart: payload.autoRestart !== false,
      restartCount: 0,
      lastState: 'unknown',
      lastHealedAt: null
    };
    const idx = this.settings.watchedApps.findIndex((a) => a.id === app.id);
    if (idx >= 0) {
      this.settings.watchedApps[idx] = { ...this.settings.watchedApps[idx], ...app };
    } else {
      this.settings.watchedApps.push(app);
    }
    this.saveDisk();
    return app;
  }

  deleteWatchedApp(id) {
    this.settings.watchedApps = this.settings.watchedApps.filter((a) => a.id !== id);
    this.saveDisk();
  }

  getPingPayload() {
    const cfg = this.getConfig();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const memPct = totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 100) : 0;
    const busy = this.getBusyState ? this.getBusyState() : { busy: false };
    const hungThresholdMs = (this.settings.maxTaskHungMin || 15) * 60 * 1000;
    const taskAgeMs = busy.busy && busy.startedAt ? Date.now() - new Date(busy.startedAt).getTime() : 0;
    const hungTask = Boolean(busy.busy && taskAgeMs > hungThresholdMs);
    const tunnelSt = this.getTunnelStatus ? this.getTunnelStatus() : { status: 'idle' };
    const expectTunnel = cfg.tunnelMode && cfg.tunnelMode !== 'manual';
    const tunnelOk = !expectTunnel || tunnelSt.status === 'running' || tunnelSt.status === 'starting';

    const prefEngine = String(cfg.preferredLocalEngine || 'auto').toLowerCase();
    const ollamaExpected = process.platform === 'darwin'
      ? prefEngine === 'ollama'
      : (prefEngine !== 'strata' && prefEngine !== 'none');
    const macEngineExpected = Boolean(this.localHealth.macEngineExpected);
    const macEngineOk = this.localHealth.macEngineOk;
    const bootMismatch = Boolean(this.getBootMismatch ? this.getBootMismatch() : this.localHealth.bootMismatch);

    const issues = [];
    if (this.eventLoopLagMs > 3000) issues.push(`Event-loop chậm ${this.eventLoopLagMs}ms`);
    if (hungTask) issues.push(`Tác vụ treo > ${this.settings.maxTaskHungMin} phút`);
    if (bootMismatch) issues.push('Tiến trình đang chạy lệch phiên bản trên đĩa (bootMismatch)');
    if (macEngineExpected && macEngineOk === false) issues.push(`macOS Local AI engine ngừng chạy${this.localHealth.macEngineDetail ? ` (${this.localHealth.macEngineDetail})` : ''}`);
    if (!tunnelOk) issues.push('Cloudflare Tunnel bị văng/dừng');
    if (ollamaExpected && this.ollamaWasHealthy && this.localHealth.ollamaOk === false) issues.push('Ollama bị văng/ngừng hoạt động');

    const badApps = (this.localHealth.appStates || []).filter((a) => a.crashed || a.frozen);
    for (const a of badApps) {
      issues.push(`${a.name}: ${a.frozen ? 'bị treo (Not Responding)' : 'đã bị văng/tắt'}`);
    }

    return {
      ok: issues.length === 0,
      nodeId: cfg.nodeId,
      nodeName: cfg.nodeName,
      platform: process.platform,
      uptimeSec: Math.round(process.uptime()),
      memPct,
      eventLoopLagMs: this.eventLoopLagMs,
      preferredLocalEngine: prefEngine,
      ollamaExpected,
      ollamaOk: this.localHealth.ollamaOk,
      macEngineExpected,
      macEngineOk,
      bootMismatch,
      tunnelOk,
      hungTask,
      issues,
      watchedApps: this.localHealth.appStates || []
    };
  }

  getState() {
    return {
      settings: this.settings,
      presets: APP_WATCH_PRESETS,
      localHealth: this.localHealth,
      peers: Object.values(this.peerStatus),
      incidents: this.incidents.slice(0, 40)
    };
  }

  // =========================================================
  // Local Self-Diagnostics & Auto-Healing
  // =========================================================
  async checkLocalHealth({ allowAutoHeal = true } = {}) {
    const cfg = this.getConfig();
    const prefEngine = String(cfg.preferredLocalEngine || 'auto').toLowerCase();
    const ollamaExpected = process.platform === 'darwin'
      ? prefEngine === 'ollama'
      : (prefEngine !== 'strata' && prefEngine !== 'none');
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const memPct = totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 100) : 0;

    // 1. Check Ollama liveness (only track/heal if machine expects Ollama)
    let ollamaOk = false;
    if (ollamaExpected) {
      try {
        const r = await fetch(`${cfg.ollamaUrl || 'http://127.0.0.1:11434'}/api/tags`, { signal: AbortSignal.timeout(3000) });
        ollamaOk = r.ok;
        if (ollamaOk) this.ollamaWasHealthy = true;
      } catch {
        ollamaOk = false;
      }
    } else {
      this.ollamaWasHealthy = false;
    }

    // 1b. Check macOS Local AI engine (Splash/oMLX) when hook provided
    let macEngineExpected = false;
    let macEngineOk = null;
    let macEngineDetail = '';
    if (this.checkMacEngine) {
      try {
        const mc = await this.checkMacEngine();
        macEngineExpected = Boolean(mc?.expected);
        macEngineOk = mc?.ok !== undefined ? Boolean(mc.ok) : null;
        macEngineDetail = String(mc?.detail || mc?.engine || '');
      } catch (err) {
        macEngineExpected = true;
        macEngineOk = false;
        macEngineDetail = err?.message || 'probe failed';
      }
    }
    const bootMismatch = Boolean(this.getBootMismatch ? this.getBootMismatch() : false);

    // 2. Check Cloudflare Tunnel liveness
    const tunnelSt = this.getTunnelStatus ? this.getTunnelStatus() : { status: 'idle' };
    const expectTunnel = cfg.tunnelMode && cfg.tunnelMode !== 'manual';
    const tunnelOk = !expectTunnel || tunnelSt.status === 'running' || tunnelSt.status === 'starting';

    // 3. Check hung tasks
    const busy = this.getBusyState ? this.getBusyState() : { busy: false };
    const hungThresholdMs = (this.settings.maxTaskHungMin || 15) * 60 * 1000;
    const hungTask = Boolean(busy.busy && busy.startedAt && Date.now() - new Date(busy.startedAt).getTime() > hungThresholdMs);

    // 4. Check registered watched apps (detects BOTH crashed apps AND frozen Windows GUI apps!)
    const appStates = [];
    for (const app of this.settings.watchedApps) {
      if (!app.enabled) {
        appStates.push({ id: app.id, name: app.name, status: 'disabled', crashed: false, frozen: false });
        continue;
      }
      const probe = await inspectLocalProcess(app.processName, app.checkUrl);
      let stateLabel = probe.frozen ? 'frozen' : (probe.crashed ? 'crashed' : 'ok');
      app.lastState = stateLabel;

      if ((probe.crashed || probe.frozen) && allowAutoHeal && this.settings.autoHealSelf && app.autoRestart && app.startCommand) {
        const res = await killAndRelaunchApp(app, probe.pids);
        app.restartCount = (app.restartCount || 0) + 1;
        app.lastHealedAt = new Date().toISOString();
        this.logIncident({
          severity: res.ok ? 'healed' : 'warn',
          sourceNode: cfg.nodeName,
          targetNode: cfg.nodeName,
          issue: `Ứng dụng "${app.name}" ${probe.frozen ? 'bị treo (Not Responding)' : 'bị văng/tắt'}`,
          action: probe.frozen ? 'Force-kill tiến trình treo & mở lại' : 'Tự mở lại ứng dụng',
          healed: res.ok,
          detail: res.message
        });
        if (res.ok) stateLabel = 'restarted';
      }

      appStates.push({
        id: app.id,
        name: app.name,
        processName: app.processName,
        status: stateLabel,
        crashed: probe.crashed,
        frozen: probe.frozen,
        pids: probe.pids,
        restartCount: app.restartCount || 0,
        lastHealedAt: app.lastHealedAt
      });
    }

    // 5. Auto-heal core local services if needed
    if (allowAutoHeal && this.settings.autoHealSelf) {
      if (macEngineExpected && macEngineOk === false && this.restartMacEngine) {
        await this.executeLocalHealAction('restart-mac-engine', cfg.nodeName);
      }
      if (ollamaExpected && this.ollamaWasHealthy && !ollamaOk) {
        await this.executeLocalHealAction('restart-ollama', cfg.nodeName);
      }
      if (!tunnelOk) {
        await this.executeLocalHealAction('restart-tunnel', cfg.nodeName);
      }
      if (hungTask) {
        await this.executeLocalHealAction('clear-hung-tasks', cfg.nodeName);
      }
    }

    const hasProblem =
      !tunnelOk ||
      hungTask ||
      bootMismatch ||
      (macEngineExpected && macEngineOk === false) ||
      (ollamaExpected && this.ollamaWasHealthy && !ollamaOk) ||
      appStates.some((a) => a.status === 'crashed' || a.status === 'frozen');

    this.localHealth = {
      status: hasProblem ? 'degraded' : 'healthy',
      checkedAt: new Date().toISOString(),
      memPct,
      eventLoopLagMs: this.eventLoopLagMs,
      ollamaOk,
      macEngineExpected,
      macEngineOk,
      macEngineDetail,
      bootMismatch,
      tunnelOk,
      hungTask,
      appStates
    };
    this.saveDisk();
    return this.localHealth;
  }

  // =========================================================
  // Execute a Healing Action on THIS machine (triggered locally OR by a Trusted Peer Watchdog!)
  // =========================================================
  _pruneHealTimestamps(rawList, nowMs = Date.now()) {
    return (rawList || []).filter((ts) => Number.isFinite(ts) && ts <= nowMs + 60_000 && (nowMs - ts) < this.healWindowMs);
  }

  canRunHealAction(action, { nowMs = Date.now(), force = false } = {}) {
    const act = String(action || '').toLowerCase();
    const list = this._pruneHealTimestamps(this._healHistory.get(act), nowMs);
    this._healHistory.set(act, list);
    if (force || list.length < this.maxHealAttempts) {
      return { allowed: true, recentCount: list.length, maxAttempts: this.maxHealAttempts, retryAfterMs: 0 };
    }
    const oldest = list[0];
    return {
      allowed: false,
      recentCount: list.length,
      maxAttempts: this.maxHealAttempts,
      retryAfterMs: Math.max(0, this.healWindowMs - (nowMs - oldest))
    };
  }

  recordHealAction(action, nowMs = Date.now()) {
    const act = String(action || '').toLowerCase();
    const list = this._pruneHealTimestamps(this._healHistory.get(act), nowMs);
    list.push(nowMs);
    this._healHistory.set(act, list);
  }

  getCircuitBreakerSnapshot(nowMs = Date.now()) {
    const actions = {};
    const openActions = [];
    for (const [act, rawList] of this._healHistory.entries()) {
      const recent = this._pruneHealTimestamps(rawList, nowMs);
      this._healHistory.set(act, recent);
      const open = recent.length >= this.maxHealAttempts;
      if (open) openActions.push(act);
      actions[act] = { recentCount: recent.length, open };
    }
    return {
      maxAttempts: this.maxHealAttempts,
      windowMs: this.healWindowMs,
      openCount: openActions.length,
      openActions,
      actions
    };
  }

  async executeLocalHealAction(action, requestedBy = 'local', { force = false } = {}) {
    const cfg = this.getConfig();
    const act = String(action || 'auto-heal').toLowerCase();
    const guardedActions = new Set(['restart-ollama', 'restart-tunnel', 'restart-apps', 'restart-tunlink']);

    if (guardedActions.has(act)) {
      const gate = this.canRunHealAction(act, { force });
      if (!gate.allowed) {
        const minsLeft = Math.max(1, Math.ceil(gate.retryAfterMs / 60_000));
        const msg = `Circuit breaker mở — tạm ngưng "${act}" (${gate.recentCount}/${gate.maxAttempts} lần trong ${Math.round(this.healWindowMs / 60_000)}p) để tránh restart loop. Thử lại sau ~${minsLeft}p.`;
        this.logIncident({
          severity: 'warn',
          sourceNode: requestedBy,
          targetNode: cfg.nodeName,
          issue: `Phát hiện lặp lỗi "${act}"`,
          action: 'Mở circuit breaker chống restart loop',
          healed: false,
          detail: msg
        });
        return {
          ok: false,
          skipped: true,
          circuitOpen: true,
          action: act,
          recentCount: gate.recentCount,
          maxAttempts: gate.maxAttempts,
          retryAfterMs: gate.retryAfterMs,
          message: msg
        };
      }
      this.recordHealAction(act);
    }

    if (act === 'restart-mac-engine') {
      if (!this.restartMacEngine) {
        return { ok: false, skipped: true, action: act, message: 'Chưa cấu hình hook restartMacEngine trên máy này.' };
      }
      try {
        const r = await this.restartMacEngine();
        const ok = r?.ok !== false;
        this.logIncident({
          severity: ok ? 'healed' : 'warn',
          sourceNode: requestedBy,
          targetNode: cfg.nodeName,
          issue: 'macOS Local AI engine (Splash/oMLX) bị ngừng hoặc lỗi',
          action: 'Tự khởi động lại engine macOS',
          healed: ok,
          detail: r?.message || r?.error || `Yêu cầu bởi ${requestedBy}`
        });
        return { ok, action: act, message: r?.message || 'Đã khởi động lại macOS Local AI engine.' };
      } catch (err) {
        return { ok: false, action: act, message: err.message };
      }
    }

    if (act === 'reconnect-tunnel') {
      if (!this.reconnectOutboundTunnel) {
        return { ok: false, skipped: true, action: act, message: 'Chưa cấu hình hook reconnectOutboundTunnel trên máy này.' };
      }
      try {
        const r = await this.reconnectOutboundTunnel();
        this.logIncident({
          severity: 'healed',
          sourceNode: requestedBy,
          targetNode: cfg.nodeName,
          issue: 'Outbound agent-ws tunnel tới Hub bị gián đoạn',
          action: 'Tự đồng bộ & kết nối lại tunnel',
          healed: r?.ok !== false,
          detail: r?.message || `Yêu cầu bởi ${requestedBy}`
        });
        return { ok: r?.ok !== false, action: act, message: r?.message || 'Đã kích hoạt kết nối lại outbound tunnel.' };
      } catch (err) {
        return { ok: false, action: act, message: err.message };
      }
    }

    if (act === 'restart-ollama') {
      const prefEngine = String(cfg.preferredLocalEngine || 'auto').toLowerCase();
      if (prefEngine === 'strata' || prefEngine === 'none') {
        return {
          ok: false,
          skipped: true,
          action: act,
          message: `Máy đang chọn chế độ "${prefEngine}" — Watchdog không tự bật Ollama để tránh chạy trùng gây quá tải.`
        };
      }
      try {
        if (process.platform === 'win32') {
          await execFileAsync('taskkill', ['/IM', 'ollama.exe', '/F'], { timeout: 4000, windowsHide: true }).catch(() => {});
          const child = spawn('cmd.exe', ['/c', 'start', '""', 'ollama', 'serve'], { detached: true, stdio: 'ignore', windowsHide: true });
          child.unref();
        } else {
          const child = spawn('sh', ['-c', 'pkill -9 ollama 2>/dev/null; ollama serve >/dev/null 2>&1 &'], { detached: true, stdio: 'ignore' });
          child.unref();
        }
        this.logIncident({
          severity: 'healed',
          sourceNode: requestedBy,
          targetNode: cfg.nodeName,
          issue: 'Ollama bị treo / ngừng chạy',
          action: 'Khởi động lại dịch vụ Ollama',
          healed: true,
          detail: `Yêu cầu bởi ${requestedBy}`
        });
        return { ok: true, action: act, message: 'Đã khởi động lại Ollama.' };
      } catch (err) {
        return { ok: false, action: act, message: err.message };
      }
    }

    if (act === 'restart-tunnel') {
      if (this.restartTunnel) {
        const r = await this.restartTunnel();
        this.logIncident({
          severity: r?.ok !== false ? 'healed' : 'warn',
          sourceNode: requestedBy,
          targetNode: cfg.nodeName,
          issue: 'Cloudflare Tunnel bị ngắt/văng',
          action: 'Khởi động lại Cloudflare Tunnel',
          healed: r?.ok !== false,
          detail: r?.message || `Yêu cầu bởi ${requestedBy}`
        });
        return { ok: r?.ok !== false, action: act, message: r?.message || 'Đã khởi động lại Tunnel.' };
      }
      return { ok: false, action: act, message: 'Tunnel chưa được cấu hình.' };
    }

    if (act === 'clear-hung-tasks') {
      if (this.clearHungBusyState) this.clearHungBusyState();
      this.logIncident({
        severity: 'healed',
        sourceNode: requestedBy,
        targetNode: cfg.nodeName,
        issue: 'Phát hiện tác vụ bị treo quá thời gian',
        action: 'Giải phóng khóa tác vụ treo',
        healed: true,
        detail: `Yêu cầu bởi ${requestedBy}`
      });
      return { ok: true, action: act, message: 'Đã giải phóng trạng thái tác vụ treo.' };
    }

    if (act === 'restart-apps') {
      const restarted = [];
      for (const app of this.settings.watchedApps) {
        if (!app.enabled || !app.startCommand) continue;
        const probe = await inspectLocalProcess(app.processName, app.checkUrl);
        if (probe.crashed || probe.frozen) {
          const r = await killAndRelaunchApp(app, probe.pids);
          if (r.ok) {
            app.restartCount = (app.restartCount || 0) + 1;
            app.lastHealedAt = new Date().toISOString();
            restarted.push(app.name);
          }
        }
      }
      this.saveDisk();
      this.logIncident({
        severity: restarted.length > 0 ? 'healed' : 'info',
        sourceNode: requestedBy,
        targetNode: cfg.nodeName,
        issue: restarted.length > 0 ? `Ứng dụng văng/treo: ${restarted.join(', ')}` : 'Kiểm tra ứng dụng giám sát',
        action: restarted.length > 0 ? 'Tự mở lại các ứng dụng bị văng/treo' : 'Tất cả ứng dụng đang chạy bình thường',
        healed: restarted.length > 0,
        detail: `Yêu cầu bởi ${requestedBy}`
      });
      return { ok: true, action: act, restarted, message: restarted.length > 0 ? `Đã khởi động lại: ${restarted.join(', ')}` : 'Không có ứng dụng nào bị văng/treo.' };
    }

    if (act === 'restart-tunlink') {
      this.logIncident({
        severity: 'healed',
        sourceNode: requestedBy,
        targetNode: cfg.nodeName,
        issue: 'Yêu cầu khởi động lại tiến trình TunLink',
        action: 'Restart sạch TunLink qua Supervisor (exit 75)',
        healed: true,
        detail: `Yêu cầu bởi ${requestedBy}`
      });
      if (this.restartTunLink) {
        setTimeout(() => this.restartTunLink(), 450);
      }
      return { ok: true, action: act, restarting: true, message: 'TunLink đang tự khởi động lại trong 1 giây...' };
    }

    // Default: comprehensive auto-heal pass
    await this.checkLocalHealth({ allowAutoHeal: true });
    return { ok: true, action: 'auto-heal', localHealth: this.localHealth, message: 'Đã quét & tự sửa các lỗi phát hiện trên máy này.' };
  }

  // =========================================================
  // Cross-Machine Peer Watchdog Cycle (Máy này kiểm tra & cứu các máy khác!)
  // =========================================================
  async runCycle({ trigger = 'auto' } = {}) {
    if (this.running) return this.getState();
    this.running = true;
    const cfg = this.getConfig();

    try {
      // 1. Check & self-heal local machine
      await this.checkLocalHealth({ allowAutoHeal: this.settings.autoHealSelf });

      // 2. Probe every trusted peer across the mesh
      const nodes = this.getLinkedNodes ? this.getLinkedNodes() : [];
      const remotePeers = nodes.filter((n) => !n.isSelf);

      for (const node of remotePeers) {
        const peerCfg = cfg.trustedPeers?.[node.nodeId];
        if (!peerCfg) continue;

        const prev = this.peerStatus[node.nodeId] || {
          nodeId: node.nodeId,
          nodeName: node.nodeName,
          platform: node.platform,
          deviceType: node.deviceType || 'desktop',
          status: 'unknown',
          failures: 0,
          latencyMs: null,
          issues: [],
          lastCheckedAt: null,
          lastSeenAt: null,
          lastHealedAt: null,
          lastHealAction: null
        };
        prev.nodeName = node.nodeName;
        prev.platform = node.platform;
        prev.deviceType = node.deviceType || (node.platform === 'android' ? 'mobile' : 'desktop');
        prev.lastCheckedAt = new Date().toISOString();

        // Reverse-WS Android mobile agents ONLY: check connectivity & auto OTA APK update
        // (macOS/Linux/Windows desktops behind agent-ws fall through to /api/watchdog/ping & /heal below!)
        if (isAndroidMobilePeer(node)) {
          let isOnline = Boolean(node.online);
          const issues = [];

          // If WS tunnel appears offline, try a direct LAN/Remote HTTP probe before declaring disconnected
          if (!isOnline) {
            const probeUrls = [...new Set([peerCfg.lanUrl, peerCfg.remoteUrl].filter(Boolean))];
            for (const u of probeUrls) {
              try {
                const r = await fetch(`${u}/api/profile`, { headers: this.peerAuthHeaders(peerCfg), signal: AbortSignal.timeout(3500) });
                if (r.ok) {
                  isOnline = true;
                  break;
                }
              } catch {}
            }
          }

          if (isOnline) {
            prev.status = 'healthy';
            prev.failures = 0;
            prev.lastSeenAt = new Date().toISOString();

            // Periodically inspect Android APK version & auto-trigger OTA update when outdated!
            const lastVerCheckMs = prev.lastMobileVerCheckAt ? Date.parse(prev.lastMobileVerCheckAt) : 0;
            const shouldCheckVer = trigger === 'manual' || (Date.now() - lastVerCheckMs > 10 * 60 * 1000);
            if (shouldCheckVer && this.peerFetch && this.resolveTarget) {
              const resolved = this.resolveTarget(node.nodeId, null);
              if (resolved) {
                try {
                  const stRes = await this.peerFetch(resolved, '/api/control/exec', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action: 'update_status' })
                  });
                  if (stRes.ok) {
                    const st = await stRes.json().catch(() => ({}));
                    prev.lastMobileVerCheckAt = new Date().toISOString();
                    prev.mobileVersionCode = Number(st.currentVersionCode || 0);
                    prev.mobileVersionName = String(st.currentVersionName || '');
                    prev.mobileUpdateState = String(st.state || 'idle');

                    const hubMeta = this.getMobileApkMeta ? this.getMobileApkMeta() : null;
                    const hubCode = Number(hubMeta?.versionCode || 0);
                    const isOutdated = hubCode > 0 && prev.mobileVersionCode > 0 && prev.mobileVersionCode < hubCode;
                    if (isOutdated) {
                      issues.push(`Phiên bản Android cũ (v${prev.mobileVersionName || prev.mobileVersionCode} < v${hubMeta.versionName || hubCode})`);
                      prev.status = 'degraded';
                      if (this.settings.autoUpdateMobile !== false && prev.mobileUpdateState !== 'downloading') {
                        await this.peerFetch(resolved, '/api/control/exec', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ action: 'check_update' })
                        }).catch(() => {});
                        prev.lastHealedAt = new Date().toISOString();
                        prev.lastHealAction = `Gửi lệnh cập nhật APK v${hubMeta.versionName || hubCode}`;
                        this.logIncident({
                          severity: 'healed',
                          sourceNode: cfg.nodeName,
                          targetNode: node.nodeName,
                          issue: `Điện thoại Android đang chạy bản cũ (${prev.mobileVersionName || prev.mobileVersionCode})`,
                          action: `Tự kích hoạt OTA cập nhật lên v${hubMeta.versionName || hubCode} trên điện thoại`,
                          healed: true
                        });
                      }
                    }
                  }
                } catch {}
              }
            }
            prev.issues = issues;
          } else {
            prev.status = 'offline';
            prev.failures = (prev.failures || 0) + 1;
            prev.issues = ['Mất kết nối WebSocket & LAN từ điện thoại Android'];
            if (prev.failures === (this.settings.peerFailureThreshold || 3)) {
              this.logIncident({
                severity: 'warn',
                sourceNode: cfg.nodeName,
                targetNode: node.nodeName,
                issue: `Điện thoại Android "${node.nodeName}" bị mất kết nối (${prev.failures} lần quét liên tiếp)`,
                action: 'Đã thử ping LAN/Remote & gửi cảnh báo để mở lại TunLink Mobile trên máy',
                healed: false
              });
              if (this.notifyChannel) {
                this.notifyChannel({
                  title: `📱 Điện thoại ${node.nodeName} mất kết nối TunLink`,
                  message: `Watchdog phát hiện "${node.nodeName}" offline ${prev.failures} lần liên tiếp. Hãy kiểm tra mạng hoặc mở lại app TunLink Agent trên điện thoại.`
                }).catch(() => {});
              }
            }
          }
          this.peerStatus[node.nodeId] = prev;
          continue;
        }

        // Desktop peers (Linux, Windows, macOS — direct HTTP OR agent-ws reverse tunnel)
        const resolvedPeer = this.resolveTarget ? this.resolveTarget(node.nodeId, null) : null;
        const preferTunnel = Boolean(this.peerFetch && resolvedPeer && (node.viaTunnel || node.routeType === 'agent-ws' || String(resolvedPeer.baseUrl || '').startsWith('agent-ws://')));
        const urlsToTry = [...new Set([node.baseUrl, peerCfg.lanUrl, peerCfg.remoteUrl].filter((u) => u && !String(u).startsWith('agent-ws://')))];
        let pingData = null;
        let workingUrl = null;
        let useTunnelHeal = false;
        let latencyMs = null;

        if (preferTunnel) {
          const t0 = Date.now();
          try {
            const res = await this.peerFetch(resolvedPeer, '/api/watchdog/ping', { timeoutMs: 5000 });
            if (res?.ok) {
              pingData = await res.json();
              workingUrl = resolvedPeer.baseUrl || 'agent-ws';
              useTunnelHeal = true;
              latencyMs = Date.now() - t0;
            }
          } catch {}
        }

        if (!pingData) {
          for (const baseUrl of urlsToTry) {
            const t0 = Date.now();
            try {
              const res = await fetch(`${baseUrl}/api/watchdog/ping`, {
                headers: this.peerAuthHeaders(peerCfg),
                signal: AbortSignal.timeout(5000)
              });
              if (res.ok) {
                pingData = await res.json();
                workingUrl = baseUrl;
                useTunnelHeal = false;
                latencyMs = Date.now() - t0;
                break;
              }
            } catch {}
          }
        }

        if (pingData) {
          prev.failures = 0;
          prev.latencyMs = latencyMs;
          prev.lastSeenAt = new Date().toISOString();
          prev.issues = Array.isArray(pingData.issues) ? pingData.issues : [];
          prev.memPct = pingData.memPct;
          prev.eventLoopLagMs = pingData.eventLoopLagMs;

          if (pingData.ok || prev.issues.length === 0) {
            prev.status = 'healthy';
          } else {
            prev.status = 'degraded';
            // Cross-machine Auto-Healing (Linux/Windows/macOS including agent-ws peers!)
            if (this.settings.autoHealPeers && (workingUrl || useTunnelHeal)) {
              const healCooldownOk = !prev.lastHealedAt || (Date.now() - new Date(prev.lastHealedAt).getTime() > 90000);
              if (healCooldownOk) {
                const action = pickPeerWatchdogHealAction(pingData) || 'auto-heal';
                const healRes = await this.triggerPeerHeal(
                  useTunnelHeal ? '' : workingUrl,
                  peerCfg,
                  action,
                  node.nodeName,
                  useTunnelHeal ? resolvedPeer : null
                );
                prev.lastHealedAt = new Date().toISOString();
                prev.lastHealAction = `${action}: ${healRes.ok ? 'OK' : healRes.error}`;
                if (healRes.ok) prev.status = 'healed';
              }
            }
          }
        } else {
          const activeSibling = (nodes || []).find(
            (other) =>
              other &&
              other.online &&
              other.nodeId !== node.nodeId &&
              areMultiBootSiblingNodes({ ...peerCfg, ...node, online: false }, other)
          );
          if (activeSibling) {
            prev.failures = 0;
            prev.latencyMs = null;
            prev.status = 'multiboot-standby';
            prev.issues = [];
            prev.multiBootActiveNode = activeSibling.nodeName || activeSibling.nodeId;
          } else {
            prev.failures += 1;
            prev.latencyMs = null;
            prev.status = prev.failures >= (this.settings.peerFailureThreshold || 3) ? 'offline' : 'warning';
            prev.issues = [`Không phản hồi (${prev.failures}/${this.settings.peerFailureThreshold || 3} lần kiểm tra)`];

            // Trigger offline incident / optional Wake-on-LAN recovery on threshold crossing
            if (prev.failures === (this.settings.peerFailureThreshold || 3)) {
              const macs = peerCfg.macAddresses?.length ? peerCfg.macAddresses : (peerCfg.macAddress ? [peerCfg.macAddress] : []);
              let detail = 'Máy không phản hồi HTTP ping (có thể tắt máy, mất mạng hoặc treo nặng).';
              let action = 'Ghi nhận cảnh báo mất kết nối';
              let healed = false;

              if (this.settings.autoWolOfflinePeers && macs.length > 0) {
                try {
                  await sendWakeOnLan(macs[0], peerCfg.broadcastIp || '255.255.255.255');
                  action = `Tự gửi Wake-on-LAN tới MAC ${macs[0]}`;
                  detail = 'Watchdog đã tự động gửi gói Magic Packet để đánh thức máy.';
                  healed = true;
                } catch (e) {
                  detail = `Thử Wake-on-LAN thất bại: ${e.message}`;
                }
              }

              this.logIncident({
                severity: healed ? 'healed' : 'critical',
                sourceNode: cfg.nodeName,
                targetNode: node.nodeName,
                issue: `Máy "${node.nodeName}" không phản hồi / treo / văng ứng dụng`,
                action,
                healed,
                detail
              });
            }
          }
        }

        this.peerStatus[node.nodeId] = prev;
      }

      return this.getState();
    } finally {
      this.running = false;
    }
  }

  async triggerPeerHeal(baseUrl, peerCfg, action = 'auto-heal', targetName = '', resolvedTarget = null) {
    const cfg = this.getConfig();
    try {
      let res;
      if (resolvedTarget && this.peerFetch) {
        res = await this.peerFetch(resolvedTarget, '/api/watchdog/heal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, requestedBy: cfg.nodeName }),
          timeoutMs: 15000
        });
      } else {
        res = await fetch(`${baseUrl}/api/watchdog/heal`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...this.peerAuthHeaders(peerCfg)
          },
          body: JSON.stringify({ action, requestedBy: cfg.nodeName }),
          signal: AbortSignal.timeout(15000)
        });
      }
      const data = await res.json().catch(() => ({}));
      this.logIncident({
        severity: res.ok && data.ok !== false ? 'healed' : 'warn',
        sourceNode: cfg.nodeName,
        targetNode: targetName || peerCfg.nodeName || peerCfg.nodeId,
        issue: `Watchdog từ xa phát hiện lỗi trên ${targetName || peerCfg.nodeName}`,
        action: `Gửi lệnh tự sửa [${action}]`,
        healed: Boolean(res.ok && data.ok !== false),
        detail: data.message || data.error || `HTTP ${res.status}`
      });
      return { ok: res.ok && data.ok !== false, ...data };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
}
