// Canonical Swarm sibling snapshot, knownPeers normalization, hydration & Hub Live Matrix reconciliation.
// Keeps Hub and Member nodes displaying identical RAM/VRAM, CLIs, engines, and Live Topology.

function sanitizeModelList(models, limit = 24) {
  if (!Array.isArray(models)) return [];
  const out = [];
  const seen = new Set();
  for (const m of models) {
    const name = String(typeof m === 'string' ? m : (m?.name || m?.model || m?.id || '')).trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= limit) break;
  }
  return out;
}

function sanitizeLoadedModels(loaded, limit = 8) {
  if (!Array.isArray(loaded)) return [];
  const out = [];
  const seen = new Set();
  for (const m of loaded) {
    const name = String(typeof m === 'string' ? m : (m?.name || m?.model || '')).trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const vramGb = Number(m?.vramGb || 0);
    out.push({
      name,
      ...(Number.isFinite(vramGb) && vramGb > 0 ? { vramGb: Math.round(vramGb * 10) / 10 } : {})
    });
    if (out.length >= limit) break;
  }
  return out;
}

function sanitizeMonitors(monitors, limit = 8) {
  if (!Array.isArray(monitors)) return [];
  return monitors
    .filter((m) => m && Number(m.width) > 0 && Number(m.height) > 0)
    .slice(0, limit)
    .map((m, idx) => {
      const connector = String(m.connector || m.name || `Display-${idx + 1}`).trim().slice(0, 48);
      const displayName = String(m.displayName || m.name || connector).trim().slice(0, 64);
      return {
        id: String(m.id ?? idx).slice(0, 16),
        index: Number.isInteger(Number(m.index)) ? Number(m.index) : idx,
        connector,
        name: String(m.name || connector).trim().slice(0, 48),
        displayName,
        isBuiltin: Boolean(m.isBuiltin),
        x: Math.round(Number(m.x) || 0),
        y: Math.round(Number(m.y) || 0),
        width: Math.round(Number(m.width) || 0),
        height: Math.round(Number(m.height) || 0),
        primary: Boolean(m.primary)
      };
    });
}

function sanitizeGpus(gpus, limit = 8) {
  if (!Array.isArray(gpus)) return [];
  return gpus
    .filter((g) => g && (g.name || Number(g.vramGb) > 0))
    .slice(0, limit)
    .map((g, idx) => ({
      index: Number.isInteger(Number(g.index)) ? Number(g.index) : idx,
      name: String(g.name || 'GPU').trim().slice(0, 96),
      vramGb: Number.isFinite(Number(g.vramGb)) ? Math.round(Number(g.vramGb) * 10) / 10 : 0,
      ...(g.vendor ? { vendor: String(g.vendor).trim().slice(0, 32) } : {})
    }));
}

function sanitizeEngineSummary(eng) {
  if (!eng || typeof eng !== 'object') return undefined;
  const available = Boolean(eng.available);
  const installed = Boolean(eng.installed);
  const starting = Boolean(eng.starting);
  const models = sanitizeModelList(eng.models, 12);
  const activeModel = String(eng.activeModel || '').trim().slice(0, 120);
  if (!available && !installed && !starting && !activeModel && models.length === 0) {
    return undefined;
  }
  return {
    available,
    installed,
    starting,
    ...(activeModel ? { activeModel } : {}),
    ...(eng.statusDetail ? { statusDetail: String(eng.statusDetail).trim().slice(0, 120) } : {}),
    ...(models.length > 0 ? { models } : {})
  };
}

import { enforcePinnedHostForHeartbeat } from './engines/index.mjs';

function sanitizeDetectedEngines(list, pinnedHost = '') {
  if (!Array.isArray(list) || list.length === 0) return [];
  const out = [];
  for (const e of list.slice(0, 8)) {
    if (!e || typeof e !== 'object') continue;
    const type = String(e.type || '').trim().toLowerCase();
    if (!type) continue;
    let safeBaseUrl = e.base_url ? String(e.base_url).trim().slice(0, 160) : '';
    if (safeBaseUrl && pinnedHost) {
      const check = enforcePinnedHostForHeartbeat(pinnedHost, safeBaseUrl);
      if (!check.allowed) safeBaseUrl = '';
    }
    out.push({
      type,
      installed: Boolean(e.installed),
      running: Boolean(e.running),
      managed_by_tunlink: Boolean(e.managed_by_tunlink),
      ...(e.agentless ? { agentless: true } : {}),
      ...(e.status ? { status: String(e.status).trim().slice(0, 24) } : {}),
      ...(e.port_squatted_by ? { port_squatted_by: String(e.port_squatted_by).trim().slice(0, 24) } : {}),
      ...(Number(e.active_slots) > 0 ? { active_slots: Number(e.active_slots) } : {}),
      api_key_state: e.api_key_state === 'SET' ? 'SET' : 'UNSET',
      ...(Number(e.port) > 0 ? { port: Number(e.port) } : {}),
      ...(safeBaseUrl ? { base_url: safeBaseUrl } : {}),
      ...(e.api_format ? { api_format: String(e.api_format).trim().slice(0, 24) } : {}),
      installed_models: Array.isArray(e.installed_models) ? e.installed_models.map((m) => String(m || '').trim()).filter(Boolean).slice(0, 24) : [],
      active_models: Array.isArray(e.active_models) ? e.active_models.map((m) => String(m || '').trim()).filter(Boolean).slice(0, 8) : [],
      max_concurrency: Math.max(1, Math.min(64, Number(e.max_concurrency) || 1))
    });
  }
  return out;
}

function sanitizeDiskSummary(disk) {
  if (!disk || typeof disk !== 'object') return null;
  const pickDrive = (d) => {
    if (!d || typeof d !== 'object') return null;
    const totalGb = Number(d.totalGb || 0);
    if (!Number.isFinite(totalGb) || totalGb <= 0) return null;
    return {
      mount: String(d.mount || '/').slice(0, 32),
      freeGb: Number(d.freeGb || 0),
      totalGb,
      usedGb: Number(d.usedGb || 0),
      usedPercent: Math.max(0, Math.min(100, Number(d.usedPercent || 0)))
    };
  };
  const primary = pickDrive(disk.primary);
  const drives = Array.isArray(disk.drives) ? disk.drives.slice(0, 6).map(pickDrive).filter(Boolean) : (primary ? [primary] : []);
  if (!primary && drives.length === 0) return null;
  return {
    primary: primary || drives[0] || null,
    drives,
    totalFreeGb: Number(disk.totalFreeGb || 0),
    totalGb: Number(disk.totalGb || 0)
  };
}

function sanitizeTelemetrySummary(source) {
  const t = source?.telemetry && typeof source.telemetry === 'object' ? source.telemetry : null;
  const disk = sanitizeDiskSummary(t?.disk || source?.disk);
  const ramTotalGb = Number(t?.ramTotalGb ?? source?.ram?.totalGb ?? source?.ramGb ?? 0);
  const ramUsedGb = Number(t?.ramUsedGb ?? source?.ram?.usedGb ?? 0);
  const ramPercent = t?.ramPercent != null
    ? Number(t.ramPercent)
    : (ramTotalGb > 0 && ramUsedGb > 0 ? Math.round((ramUsedGb / ramTotalGb) * 100) : null);
  const cpuPercent = t?.cpuPercent != null && Number.isFinite(Number(t.cpuPercent)) ? Number(t.cpuPercent) : null;
  const cpuTempC = t?.cpuTempC != null && Number.isFinite(Number(t.cpuTempC)) ? Number(t.cpuTempC) : null;
  const cpuCores = Number(t?.cpuCores ?? source?.cpu?.cores ?? 0) || 0;
  const uptimeSec = Number(t?.uptimeSec ?? source?.uptimeSec ?? 0) || 0;
  if (!t && !disk && ramUsedGb <= 0 && cpuPercent == null && uptimeSec <= 0) return undefined;
  return {
    ...(cpuPercent != null ? { cpuPercent } : {}),
    ...(cpuTempC != null ? { cpuTempC } : {}),
    ...(cpuCores > 0 ? { cpuCores } : {}),
    ...(ramTotalGb > 0 ? { ramTotalGb } : {}),
    ...(ramUsedGb > 0 ? { ramUsedGb } : {}),
    ...(ramPercent != null ? { ramPercent } : {}),
    ...(uptimeSec > 0 ? { uptimeSec } : {}),
    ...(disk ? { disk } : {}),
    ...(t?.battery && typeof t.battery === 'object' ? { battery: { percent: Number(t.battery.percent || 0), charging: Boolean(t.battery.charging) } } : {}),
    ...(t?.gpu && typeof t.gpu === 'object' ? { gpu: { name: String(t.gpu.name || '').slice(0, 80), utilPercent: t.gpu.utilPercent ?? null, tempC: t.gpu.tempC ?? null, vramUsedGb: t.gpu.vramUsedGb ?? null, vramTotalGb: t.gpu.vramTotalGb ?? null } } : {})
  };
}

function sanitizeAgentsAndClis(source) {
  const agents = {};
  const cliSet = new Set();
  if (source?.agents && typeof source.agents === 'object') {
    for (const [k, ag] of Object.entries(source.agents)) {
      if (!ag || !ag.available) continue;
      const cid = String(ag.id || k || '').trim().toLowerCase();
      if (!cid) continue;
      cliSet.add(cid);
      agents[cid] = {
        id: cid,
        available: true,
        ...(ag.version ? { version: String(ag.version).trim().slice(0, 48) } : {}),
        ...(ag.model ? { model: String(ag.model).trim().slice(0, 80) } : {})
      };
    }
  }
  if (Array.isArray(source?.clis)) {
    for (const raw of source.clis) {
      const cid = String(raw || '').trim().toLowerCase();
      if (!cid) continue;
      cliSet.add(cid);
      if (!agents[cid]) {
        agents[cid] = { id: cid, available: true, version: 'installed' };
      }
    }
  }
  return {
    clis: Array.from(cliSet).slice(0, 16),
    agents
  };
}

function sanitizeAiPoolSummary(summary) {
  if (!summary || typeof summary !== 'object') return undefined;
  const sharedApiCount = Number(summary.sharedApiCount || 0);
  const configuredApis = Array.isArray(summary.configuredApis)
    ? summary.configuredApis
        .filter((p) => p && (p.provider || p.name || p.id))
        .slice(0, 16)
        .map((p) => ({
          id: String(p.id || `${p.provider || 'api'}:${p.name || 'default'}`).slice(0, 64),
          provider: String(p.provider || 'custom').slice(0, 32),
          name: String(p.name || p.provider || 'API').slice(0, 64),
          model: String(p.model || '').slice(0, 80),
          enabled: p.enabled !== false,
          shareWithMesh: p.shareWithMesh !== false,
          ...(p.assignedNodeId ? { assignedNodeId: String(p.assignedNodeId).slice(0, 64) } : {}),
          verified: Boolean(p.verified),
          inCooldown: Boolean(p.inCooldown),
          ...(p.hasKey !== undefined ? { hasKey: Boolean(p.hasKey) } : {}),
          ...(p.lastError ? { lastError: String(p.lastError).slice(0, 120) } : {})
        }))
    : [];
  const webAiChannels = Array.isArray(summary.webAiChannels)
    ? summary.webAiChannels
        .filter((w) => w && (w.id || w.name))
        .slice(0, 12)
        .map((w) => ({
          id: String(w.id || w.name).slice(0, 64),
          name: String(w.name || 'Web AI').slice(0, 64),
          icon: String(w.icon || '🌐').slice(0, 8),
          url: String(w.url || '').slice(0, 200),
          enabled: w.enabled !== false,
          shareWithMesh: w.shareWithMesh !== false,
          ...(w.assignedNodeId ? { assignedNodeId: String(w.assignedNodeId).slice(0, 64) } : {}),
          verified: Boolean(w.verified),
          hasBridge: Boolean(w.hasBridge)
        }))
    : [];
  if (sharedApiCount <= 0 && configuredApis.length === 0 && webAiChannels.length === 0) {
    return undefined;
  }
  return {
    sharedApiCount,
    configuredApis,
    webAiChannels
  };
}

/**
 * Builds a compact, secret-free Swarm member snapshot sent by the Hub to members.
 */
export function sanitizeSwarmMemberSnapshot(live, peerCfg = {}, slot = null) {
  const nodeId = String(live?.nodeId || peerCfg?.nodeId || '').trim();
  const lanUrl = live?.lanUrl || peerCfg?.lanUrl || (live?.lanIp ? `http://${live.lanIp}:${live.httpPort || peerCfg?.httpPort || 48788}` : '');
  const remoteUrl = live?.remoteUrl || peerCfg?.remoteUrl || '';
  const platform = String(live?.platform || peerCfg?.platform || 'unknown').trim() || 'unknown';
  const deviceType = String(live?.deviceType || peerCfg?.deviceType || (platform === 'android' ? 'mobile' : 'desktop')).trim();
  const ramGbRaw = Number(live?.ram?.totalGb || live?.ramGb || live?.memory?.totalGb || 0);
  const ramGb = Number.isFinite(ramGbRaw) && ramGbRaw > 0 ? Math.round(ramGbRaw * 10) / 10 : 0;
  const vramGbRaw = Number(live?.gpu?.vramGb || live?.vramGb || 0);
  const vramGb = Number.isFinite(vramGbRaw) && vramGbRaw > 0 ? Math.round(vramGbRaw * 10) / 10 : 0;
  const gpuName = String(live?.gpu?.name || live?.gpuName || '').trim().slice(0, 128);
  const gpus = sanitizeGpus(live?.gpu?.gpus || live?.gpus);
  const monitors = sanitizeMonitors(live?.monitors);
  const monitorCount = monitors.length > 0 ? monitors.length : (Number(live?.monitorCount) || 0);
  const models = sanitizeModelList(live?.ollama?.models || live?.models, 24);
  const loadedModels = sanitizeLoadedModels(live?.ollama?.loadedModels || live?.loadedModels, 8);
  const { clis, agents } = sanitizeAgentsAndClis(live || {});
  const strata = sanitizeEngineSummary(live?.strata);
  const basalt = sanitizeEngineSummary(live?.basalt);
  const magnitude = sanitizeEngineSummary(live?.magnitude);
  const unsloth = sanitizeEngineSummary(live?.unsloth);
  const detectedEngines = sanitizeDetectedEngines(live?.detected_engines, live?.pinned_host || live?.tailscale?.selfIp || '');
  const telemetry = sanitizeTelemetrySummary(live);
  const uptimeSec = Number(telemetry?.uptimeSec ?? live?.uptimeSec ?? 0) || 0;
  const cpuModel = String(live?.cpu?.model || live?.cpuModel || '').trim().slice(0, 96);
  const cpuCores = Number(live?.cpu?.cores ?? telemetry?.cpuCores ?? 0) || 0;
  const ramUsedGb = Number(telemetry?.ramUsedGb ?? live?.ram?.usedGb ?? 0) || 0;
  const ramFreeGb = Number(live?.ram?.freeGb ?? (ramGb > 0 && ramUsedGb > 0 ? Math.max(0, Math.round((ramGb - ramUsedGb) * 10) / 10) : 0)) || 0;
  const aiPoolSummary = sanitizeAiPoolSummary(live?.aiPoolSummary);
  const capabilities = Array.isArray(live?.capabilities)
    ? live.capabilities.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 24)
    : [];
  const maxContext = Number(live?.maxContext || 0);
  const macAddress = String(live?.macAddress || peerCfg?.macAddress || '').trim();
  const macAddresses = Array.isArray(live?.macAddresses)
    ? live.macAddresses.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8)
    : (Array.isArray(peerCfg?.macAddresses) ? peerCfg.macAddresses.slice(0, 8) : (macAddress ? [macAddress] : []));
  const physicalHostId = String(live?.physicalHostId || peerCfg?.physicalHostId || '').trim();

  return {
    nodeId,
    nodeName: String(live?.nodeName || peerCfg?.nodeName || nodeId).trim(),
    platform,
    deviceType,
    ...(live?.version || peerCfg?.version ? { version: String(live?.version || peerCfg?.version).trim() } : {}),
    online: Boolean(live?.online),
    ...(live?.busy ? { busy: true } : {}),
    ...(live?.remoteReady ? { remoteReady: true } : {}),
    ...(live?.aiRole ? { aiRole: String(live.aiRole).trim() } : {}),
    ...(live?.preferredLocalEngine ? { preferredLocalEngine: String(live.preferredLocalEngine).trim() } : {}),
    activeModel: String(live?.activeModel || '').trim(),
    ollamaAvailable: Boolean(live?.ollama?.available),
    models,
    ...(loadedModels.length > 0 ? { loadedModels } : {}),
    vramGb,
    ...(gpuName ? { gpuName } : {}),
    ...(gpus.length > 0 ? { gpus } : {}),
    ...(monitors.length > 0 ? { monitors, monitorCount } : (monitorCount > 0 ? { monitorCount } : {})),
    ...(cpuModel || cpuCores > 0 ? { cpu: { ...(cpuModel ? { model: cpuModel } : {}), ...(cpuCores > 0 ? { cores: cpuCores } : {}) } } : {}),
    ramGb,
    ...(ramGb > 0 ? { ram: { totalGb: ramGb, ...(ramUsedGb > 0 ? { usedGb: ramUsedGb, freeGb: ramFreeGb } : {}) } } : {}),
    ...(uptimeSec > 0 ? { uptimeSec } : {}),
    ...(telemetry ? { telemetry, ...(telemetry.disk ? { disk: telemetry.disk } : {}) } : {}),
    ...(detectedEngines.length > 0 ? { detected_engines: detectedEngines } : {}),
    ...(clis.length > 0 ? { clis } : {}),
    ...(Object.keys(agents).length > 0 ? { agents } : {}),
    ...(strata ? { strata } : {}),
    ...(basalt ? { basalt } : {}),
    ...(magnitude ? { magnitude } : {}),
    ...(unsloth ? { unsloth } : {}),
    ...(capabilities.length > 0 ? { capabilities } : {}),
    ...(Number.isFinite(maxContext) && maxContext > 0 ? { maxContext } : {}),
    ...(aiPoolSummary ? { aiPoolSummary } : {}),
    ...(macAddress ? { macAddress } : {}),
    ...(macAddresses.length > 0 ? { macAddresses } : {}),
    ...(physicalHostId ? { physicalHostId } : {}),
    projects: Array.isArray(live?.projects)
      ? live.projects
          .filter((pr) => pr && (pr.id || pr.name))
          .slice(0, 32)
          .map((pr) => ({
            id: String(pr.id || pr.name || ''),
            name: String(pr.name || pr.id || ''),
            path: String(pr.path || '')
          }))
      : [],
    ...(lanUrl ? { lanUrl } : {}),
    ...(remoteUrl ? { remoteUrl } : {}),
    ...(Number.isInteger(Number(slot)) && Number(slot) >= 1 ? { slot: Number(slot) } : {})
  };
}

/**
 * Normalizes a Hub-reported swarmMember record for persistence inside config.swarms[id].knownPeers[nodeId].
 */
export function normalizeKnownPeerRecord(m, nid) {
  const ramGbRaw = Number(m?.ramGb || m?.ram?.totalGb || 0);
  const ramGb = Number.isFinite(ramGbRaw) && ramGbRaw > 0 ? Math.round(ramGbRaw * 10) / 10 : 0;
  const vramGbRaw = Number(m?.vramGb || m?.gpu?.vramGb || 0);
  const vramGb = Number.isFinite(vramGbRaw) && vramGbRaw > 0 ? Math.round(vramGbRaw * 10) / 10 : 0;
  const gpuName = String(m?.gpuName || m?.gpu?.name || '').trim().slice(0, 128);
  const gpus = sanitizeGpus(m?.gpus || m?.gpu?.gpus);
  const monitors = sanitizeMonitors(m?.monitors);
  const monitorCount = monitors.length > 0 ? monitors.length : (Number(m?.monitorCount) || 0);
  const models = sanitizeModelList(m?.models || m?.ollama?.models, 24);
  const loadedModels = sanitizeLoadedModels(m?.loadedModels || m?.ollama?.loadedModels, 8);
  const { clis, agents } = sanitizeAgentsAndClis(m || {});
  const strata = sanitizeEngineSummary(m?.strata);
  const basalt = sanitizeEngineSummary(m?.basalt);
  const magnitude = sanitizeEngineSummary(m?.magnitude);
  const unsloth = sanitizeEngineSummary(m?.unsloth);
  const detectedEngines = sanitizeDetectedEngines(m?.detected_engines, m?.pinned_host || m?.tailscale?.selfIp || '');
  const telemetry = sanitizeTelemetrySummary(m);
  const cpuModel = String(m?.cpu?.model || m?.cpuModel || '').trim().slice(0, 96);
  const cpuCores = Number(m?.cpu?.cores ?? telemetry?.cpuCores ?? 0) || 0;
  const uptimeSec = Number(telemetry?.uptimeSec ?? m?.uptimeSec ?? 0) || 0;
  const aiPoolSummary = sanitizeAiPoolSummary(m?.aiPoolSummary);
  const capabilities = Array.isArray(m?.capabilities)
    ? m.capabilities.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 24)
    : [];
  const maxContext = Number(m?.maxContext || 0);
  const platform = String(m?.platform || 'unknown').trim() || 'unknown';
  const deviceType = String(m?.deviceType || (platform === 'android' ? 'mobile' : 'desktop')).trim();

  return {
    nodeId: nid,
    nodeName: String(m?.nodeName || nid).trim(),
    platform,
    deviceType,
    ...(m?.version ? { version: String(m.version).trim() } : {}),
    online: Boolean(m?.online),
    ...(m?.busy ? { busy: true } : {}),
    ...(m?.remoteReady ? { remoteReady: true } : {}),
    ...(m?.aiRole ? { aiRole: String(m.aiRole).trim() } : {}),
    ...(m?.preferredLocalEngine ? { preferredLocalEngine: String(m.preferredLocalEngine).trim() } : {}),
    ...(m?.activeModel ? { activeModel: String(m.activeModel).trim() } : {}),
    ...(m?.ollamaAvailable !== undefined ? { ollamaAvailable: Boolean(m.ollamaAvailable) } : {}),
    ...(models.length > 0 ? { models } : {}),
    ...(loadedModels.length > 0 ? { loadedModels } : {}),
    ...(vramGb > 0 ? { vramGb } : {}),
    ...(gpuName ? { gpuName } : {}),
    ...(gpus.length > 0 ? { gpus } : {}),
    ...(monitors.length > 0 ? { monitors, monitorCount } : (monitorCount > 0 ? { monitorCount } : {})),
    ...(cpuModel || cpuCores > 0 ? { cpu: { ...(cpuModel ? { model: cpuModel } : {}), ...(cpuCores > 0 ? { cores: cpuCores } : {}) } } : {}),
    ...(ramGb > 0 ? { ramGb } : {}),
    ...(uptimeSec > 0 ? { uptimeSec } : {}),
    ...(telemetry ? { telemetry, ...(telemetry.disk ? { disk: telemetry.disk } : {}) } : {}),
    ...(detectedEngines.length > 0 ? { detected_engines: detectedEngines } : {}),
    ...(clis.length > 0 ? { clis } : {}),
    ...(Object.keys(agents).length > 0 ? { agents } : {}),
    ...(strata ? { strata } : {}),
    ...(basalt ? { basalt } : {}),
    ...(magnitude ? { magnitude } : {}),
    ...(unsloth ? { unsloth } : {}),
    ...(capabilities.length > 0 ? { capabilities } : {}),
    ...(Number.isFinite(maxContext) && maxContext > 0 ? { maxContext } : {}),
    ...(aiPoolSummary ? { aiPoolSummary } : {}),
    ...(m?.macAddress ? { macAddress: String(m.macAddress).trim() } : {}),
    ...(Array.isArray(m?.macAddresses) && m.macAddresses.length > 0 ? { macAddresses: m.macAddresses.slice(0, 8) } : {}),
    ...(m?.physicalHostId ? { physicalHostId: String(m.physicalHostId).trim() } : {}),
    ...(Array.isArray(m?.projects)
      ? {
          projects: m.projects
            .filter((p) => p && (p.id || p.name))
            .slice(0, 32)
            .map((p) => ({
              id: String(p.id || p.name),
              name: String(p.name || p.id),
              path: String(p.path || '')
            }))
        }
      : {}),
    ...(m?.lanUrl ? { lanUrl: String(m.lanUrl).trim() } : {}),
    ...(m?.remoteUrl ? { remoteUrl: String(m.remoteUrl).trim() } : {}),
    ...(Number.isInteger(Number(m?.slot)) && Number(m?.slot) >= 1 ? { slot: Number(m.slot) } : {})
  };
}

function hydrateEngine(eng) {
  if (!eng || typeof eng !== 'object') return undefined;
  return {
    available: Boolean(eng.available),
    installed: Boolean(eng.installed),
    starting: Boolean(eng.starting),
    activeModel: String(eng.activeModel || ''),
    statusDetail: String(eng.statusDetail || ''),
    models: Array.isArray(eng.models)
      ? eng.models.map((m) => (typeof m === 'string' ? { name: m } : m)).filter((m) => m?.name)
      : []
  };
}

/**
 * Hydrates a stored knownPeer record into a full node object matching direct-peer shape.
 */
export function hydrateHubSiblingNode(sibId, kp, {
  activeSwarmId = '',
  hubNodeId = '',
  hubName = 'Hub',
  hubOnline = false,
  hubBase = '',
  hubLan = '',
  slot = null,
  canControl = false,
  allowsInboundControl = false,
  allowsFullAdmin = false
} = {}) {
  const platform = String(kp?.platform || 'unknown');
  const deviceType = String(kp?.deviceType || (platform === 'android' ? 'mobile' : 'desktop'));
  const ramGb = Number(kp?.ramGb || kp?.ram?.totalGb || 0);
  const vramGb = Number(kp?.vramGb || kp?.gpu?.vramGb || 0);
  const gpus = sanitizeGpus(kp?.gpus || kp?.gpu?.gpus);
  const monitors = sanitizeMonitors(kp?.monitors);
  const monitorCount = monitors.length > 0 ? monitors.length : (Number(kp?.monitorCount) || 0);
  const gpuName = String(kp?.gpuName || kp?.gpu?.name || (vramGb > 0 ? 'GPU' : '')).trim();
  const kpModels = Array.isArray(kp?.models) && kp.models.length > 0
    ? kp.models.map((m) => (typeof m === 'string' ? { name: m } : m)).filter((m) => m?.name)
    : (kp?.activeModel ? [{ name: kp.activeModel }] : []);
  const kpLoaded = sanitizeLoadedModels(kp?.loadedModels, 8);
  const { clis, agents } = sanitizeAgentsAndClis(kp || {});
  const resolvedSlot = Number.isInteger(Number(slot)) && Number(slot) >= 1
    ? Number(slot)
    : (Number.isInteger(Number(kp?.slot)) && Number(kp?.slot) >= 1 ? Number(kp.slot) : null);
  const strata = hydrateEngine(kp?.strata);
  const basalt = hydrateEngine(kp?.basalt);
  const magnitude = hydrateEngine(kp?.magnitude);
  const unsloth = hydrateEngine(kp?.unsloth);
  const detectedEngines = sanitizeDetectedEngines(kp?.detected_engines, kp?.pinned_host || kp?.tailscale?.selfIp || '');
  const telemetry = sanitizeTelemetrySummary(kp);
  const uptimeSec = Number(telemetry?.uptimeSec ?? kp?.uptimeSec ?? 0) || 0;
  const cpuModel = String(kp?.cpu?.model || kp?.cpuModel || '').trim().slice(0, 96);
  const cpuCores = Number(kp?.cpu?.cores ?? telemetry?.cpuCores ?? 0) || 0;
  const ramUsedGb = Number(telemetry?.ramUsedGb ?? kp?.ram?.usedGb ?? 0) || 0;
  const ramFreeGb = Number(kp?.ram?.freeGb ?? (ramGb > 0 && ramUsedGb > 0 ? Math.max(0, Math.round((ramGb - ramUsedGb) * 10) / 10) : 0)) || 0;

  return {
    nodeId: sibId,
    nodeName: String(kp?.nodeName || sibId),
    platform,
    deviceType,
    version: kp?.version ? String(kp.version) : undefined,
    sessionType: kp?.sessionType ? String(kp.sessionType) : undefined,
    isWayland: Boolean(kp?.isWayland || String(kp?.sessionType || '').toLowerCase() === 'wayland'),
    online: Boolean(hubOnline && kp?.online),
    busy: Boolean(kp?.busy),
    remoteReady: Boolean(kp?.remoteReady),
    aiRole: kp?.aiRole || 'auto',
    preferredLocalEngine: kp?.preferredLocalEngine || 'auto',
    isSelf: false,
    paired: false,
    viaHub: true,
    hubNodeId,
    hubNodeName: hubName,
    inActiveSwarm: true,
    swarmIds: activeSwarmId ? [activeSwarmId] : [],
    slot: resolvedSlot,
    slotPath: resolvedSlot ? `/${resolvedSlot}` : '',
    slotUrl: hubBase && resolvedSlot ? `${hubBase}/${resolvedSlot}` : '',
    slotLanUrl: hubLan && resolvedSlot ? `${hubLan}/${resolvedSlot}` : '',
    lanUrl: kp?.lanUrl || '',
    remoteUrl: kp?.remoteUrl || '',
    macAddress: kp?.macAddress || '',
    macAddresses: Array.isArray(kp?.macAddresses) ? kp.macAddresses : [],
    physicalHostId: kp?.physicalHostId || '',
    activeModel: kp?.activeModel || '',
    ollama: (kp?.ollamaAvailable !== undefined || kpModels.length > 0 || kpLoaded.length > 0)
      ? {
          available: Boolean(kp?.ollamaAvailable),
          models: kpModels,
          loadedModels: kpLoaded
        }
      : undefined,
    ...(strata ? { strata } : {}),
    ...(basalt ? { basalt } : {}),
    ...(magnitude ? { magnitude } : {}),
    ...(unsloth ? { unsloth } : {}),
    ...(clis.length > 0 ? { clis } : {}),
    ...(Object.keys(agents).length > 0 ? { agents } : {}),
    ...(Array.isArray(kp?.capabilities) && kp.capabilities.length > 0 ? { capabilities: kp.capabilities } : {}),
    ...(Number(kp?.maxContext || 0) > 0 ? { maxContext: Number(kp.maxContext) } : {}),
    ...(kp?.aiPoolSummary ? { aiPoolSummary: kp.aiPoolSummary } : {}),
    ...(cpuModel || cpuCores > 0 ? { cpu: { ...(cpuModel ? { model: cpuModel } : {}), ...(cpuCores > 0 ? { cores: cpuCores } : {}) } } : {}),
    ramGb,
    ...(ramGb > 0 ? { ram: { totalGb: ramGb, ...(ramUsedGb > 0 ? { usedGb: ramUsedGb, freeGb: ramFreeGb } : {}) } } : {}),
    ...(uptimeSec > 0 ? { uptimeSec } : {}),
    ...(telemetry ? { telemetry, ...(telemetry.disk ? { disk: telemetry.disk } : {}) } : {}),
    ...(detectedEngines.length > 0 ? { detected_engines: detectedEngines } : {}),
    gpu: (vramGb > 0 || gpuName || gpus.length > 0)
      ? {
          name: gpuName || 'GPU',
          vramGb,
          ...(gpus.length > 0 ? { gpus, count: gpus.length } : {})
        }
      : undefined,
    ...(monitors.length > 0 ? { monitors, monitorCount } : (monitorCount > 0 ? { monitorCount } : {})),
    projects: Array.isArray(kp?.projects) ? kp.projects : [],
    routeType: 'hub-relay',
    canControl: Boolean(canControl),
    control_granted: Boolean(canControl),
    allowsInboundControl: Boolean(allowsInboundControl),
    allowsFullAdmin: Boolean(allowsFullAdmin)
  };
}

/**
 * Reconciles Hub's canonical liveMatrix snapshot for display on a member machine:
 * - Preserves Hub's canonical node list, services, RAM/VRAM, signalAlerts, worldGateway, requestSources, activeJobs
 * - Flips `isSelf` to match the viewing member's `selfNodeId`
 * - Preserves any local-only services on self and any locally running flows not yet observed on Hub
 */
export function mergeHubLiveMatrix(hubMatrix, localMatrix, {
  selfNodeId = '',
  swarmHostNodeId = '',
  swarmHostNodeName = ''
} = {}) {
  if (!hubMatrix || typeof hubMatrix !== 'object' || !Array.isArray(hubMatrix.nodes) || hubMatrix.nodes.length === 0) {
    return localMatrix;
  }

  const localNodesById = new Map(
    (Array.isArray(localMatrix?.nodes) ? localMatrix.nodes : []).map((n) => [n?.nodeId, n])
  );

  const hubFlows = Array.isArray(hubMatrix.flows) ? hubMatrix.flows : [];
  const seenFlowIds = new Set(hubFlows.map((f) => f?.id).filter(Boolean));
  const localRunningFlows = (Array.isArray(localMatrix?.flows) ? localMatrix.flows : [])
    .filter((f) => f && f.status === 'running' && (!f.id || !seenFlowIds.has(f.id)));
  const mergedFlows = [...localRunningFlows, ...hubFlows].slice(0, 32);

  const runningFlowByNodeId = new Map();
  for (const f of mergedFlows) {
    if (!f || f.status !== 'running') continue;
    if (f.toNodeId && !runningFlowByNodeId.has(f.toNodeId)) runningFlowByNodeId.set(f.toNodeId, f);
    if (f.fromNodeId && !runningFlowByNodeId.has(f.fromNodeId)) runningFlowByNodeId.set(f.fromNodeId, f);
  }

  const elevateWithLocal = (node) => {
    if (!node || typeof node !== 'object') return node;
    const localNode = localNodesById.get(node.nodeId);
    const activeFlow = runningFlowByNodeId.get(node.nodeId) || null;
    const mergedSplashAvail = Boolean(node.splashAvailable || node.splashActive || localNode?.splashAvailable || localNode?.splashActive);
    const mergedSplashModels = (Array.isArray(node.splashModels) && node.splashModels.length > 0)
      ? node.splashModels
      : (Array.isArray(localNode?.splashModels) ? localNode.splashModels : []);
    const mergedOmlxAvail = Boolean(node.omlxAvailable || node.omlxActive || localNode?.omlxAvailable || localNode?.omlxActive);
    const mergedOmlxModels = (Array.isArray(node.omlxModels) && node.omlxModels.length > 0)
      ? node.omlxModels
      : (Array.isArray(localNode?.omlxModels) ? localNode.omlxModels : []);
    const isLocallyActive = Boolean(activeFlow || localNode?.state === 'running' || localNode?.busy === true);
    const patch = {
      ...(mergedSplashAvail ? { splashAvailable: true, splashActive: true, splashModels: mergedSplashModels } : {}),
      ...(mergedOmlxAvail ? { omlxAvailable: true, omlxActive: true, omlxModels: mergedOmlxModels } : {}),
      ...(localNode?.isOrchestratorBrain ? { isOrchestratorBrain: true } : {})
    };
    if (!isLocallyActive || node.online === false) {
      return Object.keys(patch).length > 0 ? { ...node, ...patch } : node;
    }
    return {
      ...node,
      ...patch,
      state: 'running',
      busy: true,
      activeModel: activeFlow?.model || localNode?.activeModel || node.activeModel,
      activeEngine: activeFlow?.engine || localNode?.activeEngine || node.activeEngine,
      actionIcon: activeFlow?.icon || localNode?.actionIcon || '⚡',
      actionLabel: activeFlow?.actionLabel || localNode?.actionLabel || '⚡ Đang xử lý AI',
      actionColor: activeFlow?.color || localNode?.actionColor || 'indigo',
      detail: activeFlow?.detail || localNode?.detail || node.detail || ''
    };
  };

  const mergedNodes = hubMatrix.nodes.map((hn) => {
    if (!hn || typeof hn !== 'object') return hn;
    const isSelf = Boolean(selfNodeId && hn.nodeId === selfNodeId);
    if (!isSelf) {
      return elevateWithLocal({ ...hn, isSelf: false });
    }
    const localSelf = localNodesById.get(selfNodeId);
    if (!localSelf) {
      return elevateWithLocal({ ...hn, isSelf: true, online: true });
    }
    const hubServices = Array.isArray(hn.aiServices) ? hn.aiServices : [];
    const seenSvcIds = new Set(hubServices.map((s) => s?.id).filter(Boolean));
    const mergedServices = [...hubServices];
    for (const ls of (Array.isArray(localSelf.aiServices) ? localSelf.aiServices : [])) {
      if (!ls?.id || seenSvcIds.has(ls.id)) continue;
      // Do not re-attach generic unassigned API/Web chips that belong to the Hub
      if (ls.kind === 'api' || ls.kind === 'web' || ls.kind === 'api-shared') continue;
      seenSvcIds.add(ls.id);
      mergedServices.push(ls);
    }
    return elevateWithLocal({
      ...hn,
      isSelf: true,
      online: true,
      ramGb: Number(hn.ramGb || localSelf.ramGb || 0),
      vramGb: Number(hn.vramGb || localSelf.vramGb || 0),
      aiServices: mergedServices
    });
  });

  // Ensure self node is present even if Hub hasn't added it yet
  if (selfNodeId && !mergedNodes.some((n) => n?.nodeId === selfNodeId)) {
    const localSelf = localNodesById.get(selfNodeId);
    if (localSelf) mergedNodes.push(elevateWithLocal({ ...localSelf, isSelf: true, online: true }));
  }

  const runningCount = mergedFlows.filter((f) => f && f.status === 'running').length;
  const activeCount = Math.max(Number(hubMatrix.activeCount || 0), runningCount);
  const summary = activeCount > 0
    ? `🔵 Đang chạy ${activeCount} luồng hoạt động AI trong cụm`
    : (hubMatrix.summary || '🟢 Cụm đang rảnh — Sẵn sàng nhận lệnh AI');

  const prevMeta = (hubMatrix.topologyMeta && typeof hubMatrix.topologyMeta === 'object') ? hubMatrix.topologyMeta : {};
  const localMeta = (localMatrix?.topologyMeta && typeof localMatrix.topologyMeta === 'object') ? localMatrix.topologyMeta : {};

  return {
    ...hubMatrix,
    activeCount,
    summary,
    nodes: mergedNodes,
    flows: mergedFlows,
    source: 'hub-canonical',
    topologyMeta: {
      ...localMeta,
      ...prevMeta,
      swarmHostNodeId: prevMeta.swarmHostNodeId || swarmHostNodeId || '',
      swarmHostNodeName: prevMeta.swarmHostNodeName || swarmHostNodeName || ''
    }
  };
}
