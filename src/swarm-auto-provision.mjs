/**
 * TunLink Swarm Zero-Touch Auto-Provisioner (GPT4All + Hermes Agent + OpenClaw).
 *
 * Once the owner supplies OS credentials or a Gmail account on the master machine,
 * Swarm automatically installs missing runtimes and writes ready-to-run configs
 * wired into TunLink's Swarm OpenAI Gateway (never writing plaintext Gmail passwords
 * to agent config files). Users can edit every parameter at any time and existing
 * user edits are preserved when `respectUserEdits` is enabled.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const AUTO_PROVISION_TARGETS = Object.freeze(['gpt4all', 'hermes', 'openclaw']);

export const DEFAULT_AUTO_PROVISION_CONFIG = Object.freeze({
  enabled: true,
  autoInstallMissing: true,
  autoWriteConfigs: true,
  respectUserEdits: true,
  pushToPeersOnMaster: true,
  targets: {
    gpt4all: {
      enabled: true,
      port: 4891,
      access: 'local',
      model: 'Llama 3 8B Instruct',
      enableApiServer: true,
      autoSwitch: true,
      vramExclusive: true,
      idleAutoStopMin: 10,
      extraArgs: ''
    },
    hermes: {
      enabled: true,
      model: 'swarm/auto',
      endpointUrl: 'http://127.0.0.1:8642/v1',
      gatewayPort: 8642,
      useTunLinkGateway: true
    },
    openclaw: {
      enabled: true,
      model: 'swarm/auto',
      endpointUrl: 'http://127.0.0.1:18789',
      gatewayPort: 18789,
      useTunLinkGateway: true
    }
  }
});

function writeFileAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

function clampPort(raw, fallback, forbidden = []) {
  const n = Math.round(Number(raw) || fallback);
  if (!Number.isFinite(n) || n < 1025 || n > 65535 || forbidden.includes(n)) return fallback;
  return n;
}

export function sanitizeAutoProvisionConfig(input = {}, base = DEFAULT_AUTO_PROVISION_CONFIG) {
  const src = input && typeof input === 'object' ? input : {};
  const b = base && typeof base === 'object' ? base : DEFAULT_AUTO_PROVISION_CONFIG;
  const srcT = src.targets && typeof src.targets === 'object' ? src.targets : {};
  const baseT = b.targets && typeof b.targets === 'object' ? b.targets : DEFAULT_AUTO_PROVISION_CONFIG.targets;

  const sG4 = srcT.gpt4all && typeof srcT.gpt4all === 'object' ? srcT.gpt4all : {};
  const bG4 = baseT.gpt4all && typeof baseT.gpt4all === 'object' ? baseT.gpt4all : DEFAULT_AUTO_PROVISION_CONFIG.targets.gpt4all;

  const sHe = srcT.hermes && typeof srcT.hermes === 'object' ? srcT.hermes : {};
  const bHe = baseT.hermes && typeof baseT.hermes === 'object' ? baseT.hermes : DEFAULT_AUTO_PROVISION_CONFIG.targets.hermes;

  const sOc = srcT.openclaw && typeof srcT.openclaw === 'object' ? srcT.openclaw : {};
  const bOc = baseT.openclaw && typeof baseT.openclaw === 'object' ? baseT.openclaw : DEFAULT_AUTO_PROVISION_CONFIG.targets.openclaw;

  const g4Port = clampPort(sG4.port ?? bG4.port, 4891, [11434, 11435, 11436, 10100, 8888, 48788]);
  const g4IdleRaw = sG4.idleAutoStopMin !== undefined ? sG4.idleAutoStopMin : (bG4.idleAutoStopMin ?? 10);
  const g4Idle = Number.isFinite(Number(g4IdleRaw)) ? Math.max(0, Math.min(240, Math.round(Number(g4IdleRaw)))) : 10;

  const hePort = clampPort(sHe.gatewayPort ?? bHe.gatewayPort, 8642, [48788]);
  const ocPort = clampPort(sOc.gatewayPort ?? bOc.gatewayPort, 18789, [48788]);

  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : (b.enabled !== false),
    autoInstallMissing: src.autoInstallMissing !== undefined ? Boolean(src.autoInstallMissing) : (b.autoInstallMissing !== false),
    autoWriteConfigs: src.autoWriteConfigs !== undefined ? Boolean(src.autoWriteConfigs) : (b.autoWriteConfigs !== false),
    respectUserEdits: src.respectUserEdits !== undefined ? Boolean(src.respectUserEdits) : (b.respectUserEdits !== false),
    pushToPeersOnMaster: src.pushToPeersOnMaster !== undefined ? Boolean(src.pushToPeersOnMaster) : (b.pushToPeersOnMaster !== false),
    targets: {
      gpt4all: {
        enabled: sG4.enabled !== undefined ? Boolean(sG4.enabled) : (bG4.enabled !== false),
        port: g4Port,
        access: String(sG4.access ?? bG4.access ?? 'local').trim().toLowerCase() === 'lan' ? 'lan' : 'local',
        model: String(sG4.model ?? bG4.model ?? 'Llama 3 8B Instruct').trim().slice(0, 120),
        enableApiServer: sG4.enableApiServer !== undefined ? Boolean(sG4.enableApiServer) : (bG4.enableApiServer !== false),
        autoSwitch: sG4.autoSwitch !== undefined ? Boolean(sG4.autoSwitch) : (bG4.autoSwitch !== false),
        vramExclusive: sG4.vramExclusive !== undefined ? Boolean(sG4.vramExclusive) : (bG4.vramExclusive !== false),
        idleAutoStopMin: g4Idle,
        extraArgs: String(sG4.extraArgs ?? bG4.extraArgs ?? '').trim().slice(0, 160)
      },
      hermes: {
        enabled: sHe.enabled !== undefined ? Boolean(sHe.enabled) : (bHe.enabled !== false),
        model: String(sHe.model ?? bHe.model ?? 'swarm/auto').trim().slice(0, 120) || 'swarm/auto',
        endpointUrl: String(sHe.endpointUrl ?? bHe.endpointUrl ?? `http://127.0.0.1:${hePort}/v1`).trim().slice(0, 240),
        gatewayPort: hePort,
        useTunLinkGateway: sHe.useTunLinkGateway !== undefined ? Boolean(sHe.useTunLinkGateway) : (bHe.useTunLinkGateway !== false)
      },
      openclaw: {
        enabled: sOc.enabled !== undefined ? Boolean(sOc.enabled) : (bOc.enabled !== false),
        model: String(sOc.model ?? bOc.model ?? 'swarm/auto').trim().slice(0, 120) || 'swarm/auto',
        endpointUrl: String(sOc.endpointUrl ?? bOc.endpointUrl ?? `http://127.0.0.1:${ocPort}`).trim().slice(0, 240),
        gatewayPort: ocPort,
        useTunLinkGateway: sOc.useTunLinkGateway !== undefined ? Boolean(sOc.useTunLinkGateway) : (bOc.useTunLinkGateway !== false)
      }
    }
  };
}

export function ensureSwarmAutoProvisionKey(externalApi, { nodeName = 'TunLink' } = {}) {
  if (!externalApi) return { apiKey: '', keyId: '', created: false };
  try {
    const keys = Array.isArray(externalApi.vault?.keys) ? externalApi.vault.keys : [];
    const existing = keys.find((k) => k && k.enabled !== false && (k.note?.includes('tunlink-auto-provision') || k.name === 'TunLink Auto-Provision Swarm'));
    if (existing && existing.secretEnc && typeof externalApi.decryptSecret === 'function') {
      const secret = externalApi.decryptSecret(existing.secretEnc);
      if (secret) {
        return { apiKey: secret, keyId: existing.id, created: false };
      }
    }
    if (typeof externalApi.createKey === 'function') {
      const res = externalApi.createKey({
        name: 'TunLink Auto-Provision Swarm',
        scopeType: 'swarm',
        clientType: 'hermes',
        routingMode: 'auto',
        targetNodeName: nodeName,
        note: 'tunlink-auto-provision (GPT4All / Hermes / OpenClaw)'
      });
      return { apiKey: String(res?.secret || ''), keyId: String(res?.key?.id || ''), created: true };
    }
  } catch {}
  return { apiKey: '', keyId: '', created: false };
}

/**
 * Write ready-to-run GPT4All Local API Server config + TunLink localAiConfig defaults.
 */
export function provisionGpt4AllConfig({
  homeDir = os.homedir(),
  platform = process.platform,
  settings = DEFAULT_AUTO_PROVISION_CONFIG.targets.gpt4all,
  config = null,
  saveConfig = null,
  respectUserEdits = true,
  forceOverwrite = false
} = {}) {
  const port = clampPort(settings?.port, 4891);
  const modelsDir = platform === 'win32'
    ? path.join(homeDir, 'AppData', 'Local', 'nomic.ai', 'GPT4All')
    : platform === 'darwin'
      ? path.join(homeDir, 'Library', 'Application Support', 'nomic.ai', 'GPT4All')
      : path.join(homeDir, '.local', 'share', 'nomic.ai', 'GPT4All');
  fs.mkdirSync(modelsDir, { recursive: true });

  const confPath = platform === 'win32'
    ? path.join(modelsDir, 'tunlink-gpt4all.json')
    : path.join(homeDir, '.config', 'nomic.ai', 'GPT4All.conf');

  let written = false;
  let preservedUserEdit = false;

  if (platform === 'win32') {
    let existing = {};
    if (fs.existsSync(confPath)) {
      try { existing = JSON.parse(fs.readFileSync(confPath, 'utf8')) || {}; } catch {}
    }
    if (existing.userEdited && respectUserEdits && !forceOverwrite) {
      preservedUserEdit = true;
    } else {
      const next = {
        ...existing,
        managedBy: 'tunlink-auto-provision',
        serverChat: settings?.enableApiServer !== false,
        networkPort: port,
        modelPath: modelsDir,
        defaultModel: String(settings?.model || 'Llama 3 8B Instruct'),
        updatedAt: new Date().toISOString()
      };
      writeFileAtomic(confPath, JSON.stringify(next, null, 2));
      written = true;
    }
  } else {
    const existingText = fs.existsSync(confPath) ? fs.readFileSync(confPath, 'utf8') : '';
    if (/tunlink-user-edited/i.test(existingText) && respectUserEdits && !forceOverwrite) {
      preservedUserEdit = true;
    } else {
      const lines = existingText ? existingText.split(/\r?\n/) : ['[General]'];
      if (!lines.some((l) => /^\[General\]\s*$/i.test(l.trim()))) {
        lines.unshift('[General]');
      }
      const upsertIni = (key, val) => {
        const idx = lines.findIndex((l) => new RegExp(`^\\s*${key}\\s*=`, 'i').test(l));
        const entry = `${key}=${val}`;
        if (idx >= 0) {
          if (!respectUserEdits || forceOverwrite || !existingText) lines[idx] = entry;
        } else {
          lines.push(entry);
        }
      };
      upsertIni('serverChat', settings?.enableApiServer !== false ? 'true' : 'false');
      upsertIni('networkPort', String(port));
      upsertIni('modelPath', modelsDir);
      if (settings?.model) upsertIni('userDefaultModel', String(settings.model));
      writeFileAtomic(confPath, `${lines.filter((l, i, arr) => i < arr.length - 1 || l !== '').join('\n')}\n`);
      written = true;
    }
  }

  // Sync TunLink runtime config while preserving user overrides if set
  if (config && typeof config === 'object') {
    if (!config.localAiConfig || typeof config.localAiConfig !== 'object') config.localAiConfig = {};
    const cur = config.localAiConfig.gpt4all && typeof config.localAiConfig.gpt4all === 'object'
      ? config.localAiConfig.gpt4all
      : {};
    const keepCustomUrl = respectUserEdits && !forceOverwrite && Boolean(cur.endpointUrl);
    const keepCustomModel = respectUserEdits && !forceOverwrite && Boolean(cur.model);
    config.localAiConfig.gpt4all = {
      endpointUrl: keepCustomUrl ? cur.endpointUrl : '',
      access: settings?.access === 'lan' ? 'lan' : 'local',
      port,
      model: keepCustomModel ? cur.model : String(settings?.model || ''),
      autoSwitch: settings?.autoSwitch !== false,
      vramExclusive: settings?.vramExclusive !== false,
      idleAutoStopMin: Number(settings?.idleAutoStopMin ?? 10),
      extraArgs: String(cur.extraArgs || settings?.extraArgs || '')
    };
    config.gpt4allUrl = config.localAiConfig.gpt4all.endpointUrl || `http://127.0.0.1:${port}`;
    try { if (typeof saveConfig === 'function') saveConfig(config); } catch {}
  }

  return {
    ok: true,
    target: 'gpt4all',
    configPath: confPath,
    modelsDir,
    port,
    written,
    preservedUserEdit
  };
}

/**
 * Write ready-to-run ~/.hermes/config.yaml wired to TunLink Swarm Gateway.
 */
export function provisionHermesConfig({
  homeDir = os.homedir(),
  tunlinkBaseUrl = 'http://127.0.0.1:48788',
  apiKey = '',
  settings = DEFAULT_AUTO_PROVISION_CONFIG.targets.hermes,
  accountEmail = '',
  respectUserEdits = true,
  forceOverwrite = false
} = {}) {
  const hermesDir = path.join(homeDir, '.hermes');
  const configPath = path.join(hermesDir, 'config.yaml');
  const baseV1 = `${String(tunlinkBaseUrl || 'http://127.0.0.1:48788').replace(/\/+$/, '')}/v1`;
  const model = String(settings?.model || 'swarm/auto').trim() || 'swarm/auto';

  if (fs.existsSync(configPath) && respectUserEdits && !forceOverwrite) {
    const existing = fs.readFileSync(configPath, 'utf8');
    const isManaged = /# managed-by: tunlink-auto-provision/i.test(existing);
    if (!isManaged || /# tunlink-user-edited/i.test(existing)) {
      return {
        ok: true,
        target: 'hermes',
        configPath,
        written: false,
        preservedUserEdit: true
      };
    }
  }

  const safeEmail = String(accountEmail || '').trim().replace(/[\r\n"]/g, '');
  const yaml = [
    '# managed-by: tunlink-auto-provision (add "# tunlink-user-edited" to lock custom edits)',
    '# TunLink Swarm Zero-Touch Config for Hermes Agent',
    'model:',
    '  provider: custom',
    `  default: "${model}"`,
    `  base_url: "${baseV1}"`,
    `  api_key: "${String(apiKey || 'tunlink-local').replace(/"/g, '')}"`,
    '  api_mode: "chat_completions"',
    'tunlink:',
    `  hub_url: "${String(tunlinkBaseUrl || 'http://127.0.0.1:48788').replace(/\/+$/, '')}"`,
    ...(safeEmail ? [`  account_email: "${safeEmail}"`] : []),
    `  updated_at: "${new Date().toISOString()}"`
  ].join('\n') + '\n';

  writeFileAtomic(configPath, yaml);
  return {
    ok: true,
    target: 'hermes',
    configPath,
    baseUrl: baseV1,
    model,
    written: true,
    preservedUserEdit: false
  };
}

/**
 * Write ready-to-run ~/.openclaw/openclaw.json + TunLink Swarm Bridge skill.
 */
export function provisionOpenClawConfig({
  homeDir = os.homedir(),
  tunlinkBaseUrl = 'http://127.0.0.1:48788',
  apiKey = '',
  settings = DEFAULT_AUTO_PROVISION_CONFIG.targets.openclaw,
  accountEmail = '',
  respectUserEdits = true,
  forceOverwrite = false
} = {}) {
  const ocDir = path.join(homeDir, '.openclaw');
  const configPath = path.join(ocDir, 'openclaw.json');
  const skillPath = path.join(ocDir, 'skills', 'tunlink-swarm', 'SKILL.md');
  const cleanHub = String(tunlinkBaseUrl || 'http://127.0.0.1:48788').replace(/\/+$/, '');
  const baseV1 = `${cleanHub}/v1`;
  const model = String(settings?.model || 'swarm/auto').trim() || 'swarm/auto';
  const gwPort = clampPort(settings?.gatewayPort, 18789);

  let existing = {};
  if (fs.existsSync(configPath)) {
    try { existing = JSON.parse(fs.readFileSync(configPath, 'utf8')) || {}; } catch {}
  }

  let preservedUserEdit = false;
  let written = false;

  if (existing.tunlinkUserEdited && respectUserEdits && !forceOverwrite) {
    preservedUserEdit = true;
  } else {
    const merged = {
      ...existing,
      managedBy: 'tunlink-auto-provision',
      gateway: {
        ...(existing.gateway || {}),
        port: existing.gateway?.port && respectUserEdits && !forceOverwrite ? existing.gateway.port : gwPort
      },
      models: {
        ...(existing.models || {}),
        providers: {
          ...(existing.models?.providers || {}),
          tunlink: {
            baseUrl: baseV1,
            apiKey: String(apiKey || 'tunlink-local'),
            api: 'openai-completions',
            models: [{ id: model, name: `TunLink Swarm (${model})` }]
          }
        }
      },
      agents: {
        ...(existing.agents || {}),
        defaults: {
          ...(existing.agents?.defaults || {}),
          model: {
            ...(existing.agents?.defaults?.model || {}),
            primary: (existing.agents?.defaults?.model?.primary && respectUserEdits && !forceOverwrite && !String(existing.agents.defaults.model.primary).startsWith('tunlink/'))
              ? existing.agents.defaults.model.primary
              : `tunlink/${model}`
          }
        }
      },
      tunlink: {
        hubUrl: cleanHub,
        ...(accountEmail ? { accountEmail: String(accountEmail).trim() } : {}),
        updatedAt: new Date().toISOString()
      }
    };
    writeFileAtomic(configPath, JSON.stringify(merged, null, 2));
    written = true;
  }

  const skillMd = [
    '# TunLink Swarm Bridge Skill (Auto-Provisioned)',
    '',
    `- Swarm Roster: \`GET ${cleanHub}/api/ai-bus/roster\``,
    `- Dispatch Task: \`POST ${cleanHub}/api/ai-bus/ask\` with \`{"from":"openclaw","instruction":"<task>","mode":"swarm"}\``,
    `- OpenAI Gateway: \`${baseV1}\` (model: \`${model}\`)`
  ].join('\n') + '\n';
  writeFileAtomic(skillPath, skillMd);

  return {
    ok: true,
    target: 'openclaw',
    configPath,
    skillPath,
    baseUrl: baseV1,
    gatewayPort: gwPort,
    model,
    written,
    preservedUserEdit
  };
}

export class SwarmAutoProvisioner {
  constructor({
    dataDir = '.',
    homeDir = os.homedir(),
    platform = process.platform,
    config = {},
    saveConfig = () => {},
    externalApi = null,
    ecosystem = null,
    installGpt4AllFn = null,
    installHermesFn = null,
    installOpenClawFn = null,
    getLinkedNodesFn = async () => [],
    pushToPeerFn = null
  } = {}) {
    this.dataDir = path.resolve(dataDir || '.');
    this.homeDir = homeDir;
    this.platform = platform;
    this.storePath = path.join(this.dataDir, 'swarm-auto-provision.json');
    this.config = config;
    this.saveConfig = saveConfig;
    this.externalApi = externalApi;
    this.ecosystem = ecosystem;
    this.installGpt4AllFn = installGpt4AllFn;
    this.installHermesFn = installHermesFn;
    this.installOpenClawFn = installOpenClawFn;
    this.getLinkedNodesFn = getLinkedNodesFn;
    this.pushToPeerFn = pushToPeerFn;
    this._running = false;
    this._state = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.storePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
        return {
          settings: sanitizeAutoProvisionConfig(parsed?.settings || DEFAULT_AUTO_PROVISION_CONFIG),
          lastRun: parsed?.lastRun || null,
          history: Array.isArray(parsed?.history) ? parsed.history.slice(0, 15) : []
        };
      }
    } catch {}
    return {
      settings: sanitizeAutoProvisionConfig(DEFAULT_AUTO_PROVISION_CONFIG),
      lastRun: null,
      history: []
    };
  }

  _save() {
    try {
      writeFileAtomic(this.storePath, JSON.stringify({
        updatedAt: Date.now(),
        ...this._state
      }, null, 2));
    } catch {}
  }

  getConfig() {
    return this._state.settings;
  }

  getStatus() {
    return {
      running: this._running,
      settings: this._state.settings,
      lastRun: this._state.lastRun,
      history: this._state.history
    };
  }

  updateConfig(patch = {}) {
    this._state.settings = sanitizeAutoProvisionConfig(patch, this._state.settings);
    this._save();
    return this.getStatus();
  }

  async runProvision({
    targets = null,
    trigger = 'manual',
    accountEmail = '',
    installMissing = null,
    forceOverwrite = false,
    pushToPeers = false,
    sudoPassword = ''
  } = {}) {
    if (this._running) {
      return { ok: true, skipped: true, reason: 'ALREADY_RUNNING', status: this.getStatus() };
    }
    this._running = true;
    const startedAt = Date.now();
    const settings = this._state.settings;
    const shouldInstall = installMissing !== null ? Boolean(installMissing) : settings.autoInstallMissing !== false;
    const shouldWrite = settings.autoWriteConfigs !== false;
    const respectUserEdits = forceOverwrite ? false : settings.respectUserEdits !== false;
    const requested = Array.isArray(targets) && targets.length > 0
      ? targets.map((t) => String(t).toLowerCase()).filter((t) => AUTO_PROVISION_TARGETS.includes(t))
      : AUTO_PROVISION_TARGETS.filter((t) => settings.targets?.[t]?.enabled !== false);

    const httpPort = Number(this.config?.httpPort) || 48788;
    const tunlinkBaseUrl = `http://127.0.0.1:${httpPort}`;
    const keyInfo = ensureSwarmAutoProvisionKey(this.externalApi, { nodeName: this.config?.nodeName || 'TunLink' });
    const results = {};

    try {
      for (const target of requested) {
        const entry = { target, install: null, config: null, ok: true };
        try {
          if (shouldInstall) {
            if (target === 'gpt4all' && typeof this.installGpt4AllFn === 'function') {
              entry.install = await this.installGpt4AllFn({ gpt4allConfig: settings.targets.gpt4all, sudoPassword }).catch((e) => ({ ok: false, error: e?.message || String(e) }));
            } else if (target === 'hermes' && typeof this.installHermesFn === 'function') {
              entry.install = await this.installHermesFn({ sudoPassword }).catch((e) => ({ ok: false, error: e?.message || String(e) }));
            } else if (target === 'openclaw' && typeof this.installOpenClawFn === 'function') {
              entry.install = await this.installOpenClawFn({ sudoPassword }).catch((e) => ({ ok: false, error: e?.message || String(e) }));
            }
          }

          if (shouldWrite) {
            if (target === 'gpt4all') {
              entry.config = provisionGpt4AllConfig({
                homeDir: this.homeDir,
                platform: this.platform,
                settings: settings.targets.gpt4all,
                config: this.config,
                saveConfig: this.saveConfig,
                respectUserEdits,
                forceOverwrite
              });
            } else if (target === 'hermes') {
              entry.config = provisionHermesConfig({
                homeDir: this.homeDir,
                tunlinkBaseUrl,
                apiKey: keyInfo.apiKey,
                settings: settings.targets.hermes,
                accountEmail,
                respectUserEdits,
                forceOverwrite
              });
              try {
                this.ecosystem?.saveBuiltinConfig?.('hermes', {
                  endpointUrl: settings.targets.hermes.endpointUrl || `http://127.0.0.1:${settings.targets.hermes.gatewayPort || 8642}/v1`,
                  model: settings.targets.hermes.model || 'swarm/auto',
                  ...(keyInfo.apiKey ? { apiKey: keyInfo.apiKey } : {}),
                  enabled: true
                });
              } catch {}
            } else if (target === 'openclaw') {
              entry.config = provisionOpenClawConfig({
                homeDir: this.homeDir,
                tunlinkBaseUrl,
                apiKey: keyInfo.apiKey,
                settings: settings.targets.openclaw,
                accountEmail,
                respectUserEdits,
                forceOverwrite
              });
              try {
                this.ecosystem?.saveBuiltinConfig?.('openclaw', {
                  endpointUrl: settings.targets.openclaw.endpointUrl || `http://127.0.0.1:${settings.targets.openclaw.gatewayPort || 18789}`,
                  model: settings.targets.openclaw.model || 'swarm/auto',
                  ...(keyInfo.apiKey ? { apiKey: keyInfo.apiKey } : {}),
                  enabled: true
                });
              } catch {}
            }
          }
          if (entry.install && entry.install.ok === false && !entry.config?.ok) {
            entry.ok = false;
          }
        } catch (err) {
          entry.ok = false;
          entry.error = err?.message || String(err);
        }
        results[target] = entry;
      }

      const peerResults = [];
      if (pushToPeers && settings.pushToPeersOnMaster !== false && typeof this.pushToPeerFn === 'function') {
        const nodes = await Promise.resolve().then(() => this.getLinkedNodesFn()).catch(() => []);
        const peers = (Array.isArray(nodes) ? nodes : []).filter((n) => n && !n.isSelf && n.online !== false);
        await Promise.allSettled(
          peers.map(async (p) => {
            try {
              const pr = await this.pushToPeerFn(p, {
                targets: requested,
                trigger: `master:${trigger}`,
                accountEmail,
                installMissing: shouldInstall,
                forceOverwrite,
                settings
              });
              peerResults.push({ nodeId: p.nodeId, nodeName: p.nodeName || p.nodeId, ok: pr?.ok !== false });
            } catch (err) {
              peerResults.push({ nodeId: p.nodeId, nodeName: p.nodeName || p.nodeId, ok: false, error: err?.message || 'peer_failed' });
            }
          })
        );
      }

      const runRecord = {
        trigger,
        accountEmail: accountEmail ? String(accountEmail).trim() : '',
        targets: requested,
        apiKeyId: keyInfo.keyId || '',
        startedAt,
        finishedAt: Date.now(),
        durationMs: Math.max(0, Date.now() - startedAt),
        results,
        peerResults,
        ok: Object.values(results).every((r) => r.ok !== false)
      };
      this._state.lastRun = runRecord;
      this._state.history.unshift(runRecord);
      if (this._state.history.length > 15) this._state.history.length = 15;
      this._save();
      return { ok: runRecord.ok, run: runRecord, status: this.getStatus() };
    } finally {
      this._running = false;
    }
  }
}
