/**
 * Pure helpers for autonomous Swarm R&D (zero local imports, safe anonymization).
 * Used by SelfEvolveManager and OvernightEvolver to research fixes online
 * and decide when to run guarded self-development cycles.
 */

const REDACT_PATTERNS = [
  /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g,
  /\b(?:sk|ghp|AIza|xoxb|glpat)[-_][A-Za-z0-9_-]{8,}\b/g,
  /(?:\/(?:home|Users|media)\/[^\s"']+)/g,
  /[A-Za-z]:\\[^\s"']+/g,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
];

function sanitizeForSearch(text = '') {
  let out = String(text || '');
  for (const re of REDACT_PATTERNS) {
    out = out.replace(re, ' ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

function truncateQuery(str = '', max = 160) {
  const clean = String(str || '').replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 3).trim()}...`;
}

export function buildAutonomousResearchQuery(options = {}) {
  const safeOptions = options && typeof options === 'object' ? options : {};
  const openBugs = Array.isArray(safeOptions.openBugs) ? safeOptions.openBugs : [];
  const snapshot = safeOptions.snapshot && typeof safeOptions.snapshot === 'object' ? safeOptions.snapshot : {};
  const notes = safeOptions.notes;
  const bugs = openBugs;
  if (bugs.length > 0) {
    const top = bugs[0] || {};
    const title = sanitizeForSearch(top.title || top.message || '');
    const rawFile = String(top.file || top.path || '').trim();
    const basename = rawFile ? rawFile.split('/').pop().split('\\').pop() : '';
    const parts = [basename, title, 'Node.js ESM fix'].filter(Boolean);
    return truncateQuery(sanitizeForSearch(parts.join(' ')));
  }

  const cleanNotes = sanitizeForSearch(notes);
  if (cleanNotes) {
    return truncateQuery(`${cleanNotes} Node.js`);
  }

  const snap = snapshot && typeof snapshot === 'object' ? snapshot : {};
  if (Number(snap.driftedNodes) > 0) {
    return 'Node.js auto update git reconnect distributed cluster';
  }
  if (Number(snap.activeIncidents) > 0) {
    return 'Node.js distributed AI swarm health recovery';
  }
  return 'Node.js distributed AI swarm performance optimization best practices';
}

export function shouldTriggerAutonomousDevelop(options = {}) {
  const safeOpts = options && typeof options === 'object' ? options : {};
  const enabled = Boolean(safeOpts.enabled);
  const hostState = safeOpts.hostState;
  const peerHealingActive = Boolean(safeOpts.peerHealingActive);
  const diskOk = safeOpts.diskOk !== false;
  const testsOk = safeOpts.testsOk !== false;
  const recentAutoReleases = Number(safeOpts.recentAutoReleases || 0);
  const maxReleasesPerWindow = Number(safeOpts.maxReleasesPerWindow || 4);
  if (!enabled) {
    return { allow: false, reason: 'DISABLED' };
  }
  const st = String(hostState || 'IDLE').trim().toUpperCase() || 'IDLE';
  if (st !== 'IDLE') {
    return { allow: false, reason: `HOST_STATE_${st}` };
  }
  if (peerHealingActive) {
    return { allow: false, reason: 'PEER_HEALING_ACTIVE' };
  }
  if (!diskOk) {
    return { allow: false, reason: 'DISK_CAP_EXCEEDED' };
  }
  if (!testsOk) {
    return { allow: false, reason: 'TESTS_FAILED' };
  }
  if (Number(recentAutoReleases) >= Number(maxReleasesPerWindow)) {
    return { allow: false, reason: 'RELEASE_CAP_REACHED' };
  }
  return { allow: true, reason: 'OK' };
}

export function migrateLegacySelfEvolveSettings(rawSettings = {}, defaultSettings = {}) {
  const merged = {
    ...defaultSettings,
    ...(rawSettings && typeof rawSettings === 'object' ? rawSettings : {})
  };
  if (
    rawSettings?.userConfigured !== true &&
    rawSettings?.autoFixEnabled === false &&
    (!rawSettings?.mode || rawSettings?.mode === 'review')
  ) {
    return {
      ...merged,
      autoFixEnabled: true,
      autoPublishOnPass: true,
      autoBumpVersion: true,
      mode: 'canary'
    };
  }
  return merged;
}

export function selectHealthyFailoverPeersForRequeue(nodes = [], previousNodeId = '') {
  if (!Array.isArray(nodes)) return [];
  const previousId = String(previousNodeId || '').trim();
  const hasEngine = (n) =>
    Boolean(
      n.isSelf ||
        n.ollama?.available ||
        n.splashAvailable ||
        n.omlxAvailable ||
        n.lmstudioAvailable ||
        n.magnitude?.available ||
        n.strata?.available ||
        n.basalt?.available ||
        n.unsloth?.available ||
        (Array.isArray(n.detected_engines) && n.detected_engines.some((e) => e && e.running))
    );
  const filtered = nodes.filter(
    (n) =>
      n &&
      typeof n.nodeId === 'string' &&
      n.nodeId.trim() &&
      n.online !== false &&
      n.nodeId.trim() !== previousId &&
      hasEngine(n)
  );
  if (filtered.length > 0) return filtered;
  const selfNodes = nodes.filter((n) => n && n.isSelf === true && n.online !== false);
  if (selfNodes.length === 0) return [];
  const preferred = selfNodes.find((n) => String(n.nodeId || '').trim() !== previousId);
  return preferred ? [preferred] : [selfNodes[0]];
}

export const SWARM_CONTINUOUS_MISSION_BRIEF =
  'Ensure UX simplicity with 100% working buttons, modals, and forms. Research deep Linux/macOS/Windows configurations for sensible auto-configs. Maintain clean modular code (Layer-2/3 only, strict boundaries, zero broken updates).';

let _evolutionNodeCursor = 0;

function extractEvolutionNodeInFlight(node, activeWorkByNode) {
  let count = 0;
  const nodeId = String(node?.nodeId || '').trim();
  if (activeWorkByNode && nodeId) {
    const entry = activeWorkByNode instanceof Map
      ? activeWorkByNode.get(nodeId)
      : activeWorkByNode[nodeId];
    if (typeof entry === 'number' && Number.isFinite(entry)) count = Math.max(0, entry);
    else if (entry && typeof entry.size === 'number') count = Math.max(0, entry.size);
    else if (entry && typeof entry.count === 'number') count = Math.max(0, entry.count);
  }
  const reported = Number(node?.inFlight ?? node?.activeCount ?? 0);
  if (Number.isFinite(reported) && reported > count) count = reported;
  if (count === 0 && node?.busy === true) count = 1;
  return count;
}

function buildEvolutionTargetDescriptor(n, activeWorkByNode = null) {
  const engines = Array.isArray(n.detected_engines) ? n.detected_engines : [];
  const splashDet = engines.find((e) => e?.running && String(e.type).toLowerCase() === 'splash') || null;
  const omlxDet = engines.find((e) => e?.running && String(e.type).toLowerCase() === 'omlx') || null;
  const hasSplash = Boolean(n.splashAvailable || splashDet);
  const hasOmlx = Boolean(n.omlxAvailable || omlxDet);
  const vram = Number(n.gpu?.vramGb || n.vramGb || (n.platform === 'darwin' && n.ram?.totalGb ? Math.round(n.ram.totalGb * 0.75) : 0));
  const detConc = Number(splashDet?.max_concurrency || omlxDet?.max_concurrency || 0);
  const conc = Math.max(1, Number(n.maxConcurrency || n.splashConcurrency || detConc || (hasSplash ? 4 : 1)));
  const staticScore = vram * 3 + conc * 20 + (hasSplash ? 120 : hasOmlx ? 100 : 0) + (n.ollama?.available ? 20 : 0);
  const inFlight = extractEvolutionNodeInFlight(n, activeWorkByNode);
  const engine = hasSplash ? 'splash' : (hasOmlx ? 'omlx' : 'local-ai');
  const model = hasSplash
    ? (splashDet?.active_models?.[0] || n.splashModels?.[0] || n.activeModel || '')
    : (hasOmlx
      ? (omlxDet?.active_models?.[0] || n.omlxModels?.[0] || n.activeModel || '')
      : (n.activeModel || ''));
  return {
    targetNodeId: n.nodeId.trim(),
    engine,
    model: String(model || ''),
    maxConcurrency: conc,
    nodeName: String(n.nodeName || n.nodeId),
    staticScore,
    inFlight
  };
}

export function pickStrongestAiNodesForEvolution(nodes = [], selfNodeId = '', { activeWorkByNode = null, preferredNodeIds = [] } = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const qualifying = list.filter((n) => {
    if (!n || typeof n !== 'object' || n.online === false) return false;
    if (typeof n.nodeId !== 'string' || !n.nodeId.trim()) return false;
    const engines = Array.isArray(n.detected_engines) ? n.detected_engines : [];
    const hasSplash = Boolean(n.splashAvailable || engines.some((e) => e?.running && String(e.type).toLowerCase() === 'splash'));
    const hasOmlx = Boolean(n.omlxAvailable || engines.some((e) => e?.running && String(e.type).toLowerCase() === 'omlx'));
    const hasOther = Boolean(n.ollama?.available || n.lmstudioAvailable || n.unsloth?.available || engines.some((e) => e?.running));
    return hasSplash || hasOmlx || hasOther;
  });

  if (qualifying.length === 0) return [];

  const scored = qualifying.map((n) => buildEvolutionTargetDescriptor(n, activeWorkByNode));
  const maxStaticScore = Math.max(...scored.map((s) => s.staticScore));
  const tierCutoff = maxStaticScore * 0.85;
  const topTier = scored.filter((s) => s.staticScore >= tierCutoff);
  topTier.sort((a, b) =>
    (a.inFlight - b.inFlight)
    || (b.staticScore - a.staticScore)
    || a.targetNodeId.localeCompare(b.targetNodeId)
  );

  const prefList = Array.isArray(preferredNodeIds)
    ? [...new Set(preferredNodeIds.map((x) => String(x || '').trim()).filter(Boolean))]
    : [];
  let ordered = topTier;
  if (prefList.length > 0) {
    const byId = new Map(scored.map((s) => [s.targetNodeId, s]));
    const picked = [];
    const seen = new Set();
    for (const id of prefList) {
      const match = byId.get(id);
      if (match && !seen.has(match.targetNodeId)) {
        picked.push(match);
        seen.add(match.targetNodeId);
      }
    }
    const rest = topTier.filter((s) => !seen.has(s.targetNodeId));
    ordered = [...picked, ...rest];
  }

  return ordered.map(({ targetNodeId, engine, model, maxConcurrency, nodeName }) => ({
    targetNodeId,
    engine,
    model,
    maxConcurrency,
    nodeName
  }));
}

export function pickStrongestAiNodeForEvolution(nodes = [], selfNodeId = '', { activeWorkByNode = null, roundRobinState = null } = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const qualifying = list.filter((n) => {
    if (!n || typeof n !== 'object' || n.online === false) return false;
    if (typeof n.nodeId !== 'string' || !n.nodeId.trim()) return false;
    const engines = Array.isArray(n.detected_engines) ? n.detected_engines : [];
    const hasSplash = Boolean(n.splashAvailable || engines.some((e) => e?.running && String(e.type).toLowerCase() === 'splash'));
    const hasOmlx = Boolean(n.omlxAvailable || engines.some((e) => e?.running && String(e.type).toLowerCase() === 'omlx'));
    const hasOther = Boolean(n.ollama?.available || n.lmstudioAvailable || n.unsloth?.available || engines.some((e) => e?.running));
    return hasSplash || hasOmlx || hasOther;
  });

  if (qualifying.length === 0) {
    return { targetNodeId: String(selfNodeId || ''), engine: 'local-ai', model: '', maxConcurrency: 1, nodeName: '' };
  }

  const scored = qualifying.map((n) => buildEvolutionTargetDescriptor(n, activeWorkByNode));
  const maxStaticScore = Math.max(...scored.map((s) => s.staticScore));
  const topTier = scored.filter((s) => s.staticScore >= maxStaticScore * 0.85);
  topTier.sort((a, b) =>
    (a.inFlight - b.inFlight)
    || (b.staticScore - a.staticScore)
    || a.targetNodeId.localeCompare(b.targetNodeId)
  );
  const lead = topTier[0];
  const tied = topTier.filter((c) => c.inFlight === lead.inFlight && c.staticScore === lead.staticScore);
  let chosen = lead;
  if (tied.length > 1) {
    const cursorHost = roundRobinState && typeof roundRobinState === 'object' ? roundRobinState : null;
    const cur = cursorHost ? (Number(cursorHost.evolutionCursor) || 0) : _evolutionNodeCursor;
    const idx = Math.abs(cur) % tied.length;
    chosen = tied[idx];
    if (cursorHost) cursorHost.evolutionCursor = (idx + 1) % tied.length;
    else _evolutionNodeCursor = (idx + 1) % tied.length;
  }

  return {
    targetNodeId: chosen.targetNodeId,
    engine: chosen.engine,
    model: chosen.model,
    maxConcurrency: chosen.maxConcurrency,
    nodeName: chosen.nodeName
  };
}

export function buildSwarmResearchFanOutSubtasks({ snapshot = {}, openBugs = [], strongestNodeId = '', strongestNodeIds = [] } = {}) {
  const hint = snapshot && typeof snapshot === 'object'
    ? ` (online=${Number(snapshot.onlineNodes || 0)}, drifted=${Number(snapshot.driftedNodes || 0)}, openBugs=${Array.isArray(openBugs) ? openBugs.length : 0})`
    : '';
  const pins = Array.isArray(strongestNodeIds)
    ? [...new Set(strongestNodeIds.map((id) => String(id || '').trim()).filter(Boolean))]
    : [];
  const fallbackPin = String(strongestNodeId || '').trim();
  if (pins.length === 0 && fallbackPin) pins.push(fallbackPin);
  let pinIdx = 0;
  const withPin = (sub) => {
    if (pins.length === 0) return sub;
    const assigned = pins[pinIdx % pins.length];
    pinIdx += 1;
    return { ...sub, targetNodeId: assigned };
  };
  return [
    {
      id: 'ui-buttons',
      title: 'UI Usability & Interaction Integrity',
      weight: 'light',
      prompt:
        `Audit interactive UI elements (buttons, modals, forms) for simplicity and reliability${hint}. Ensure safe JSON error handling, graceful fallback states, and zero broken user flows.`
    },
    withPin({
      id: 'cross-os-config',
      title: 'Cross-Platform OS Configuration & Auto-Detection',
      weight: 'heavy',
      prompt:
        'Research Linux/macOS/Windows system configurations for AI engines. Verify sensible auto-detected defaults for paths, VRAM, power management, updater strategies, and tunnel reconnect with zero platform regressions.'
    }),
    {
      id: 'swarm-code-quality',
      title: 'Swarm Routing, Lease Failover & Layer-2/3 Code Quality',
      weight: 'heavy',
      prompt:
        'Review swarm routing, lease failover, and anti-ban external API rotation. Maintain modular Layer-2/3 architecture with strict boundaries, zero leaked secrets, and smooth multi-node task distribution.'
    },
    withPin({
      id: 'm6-deep-ui-ux',
      title: 'Deep UI/UX Polish & Responsive Flows',
      weight: 'heavy',
      prompt:
        'Analyze desktop and mobile UX across Home, Swarm Chat, Products, Hub, and Mobile AI pages. Identify dead buttons, stuck loading states, confusing labels, and propose concrete zero-regression improvements.'
    }),
    withPin({
      id: 'm6-3os-installers',
      title: '3-OS Installer, Launchd/Systemd & Zero-Brick Updates',
      weight: 'heavy',
      prompt:
        'Review Linux systemd, macOS launchd/sudoers/Splash/oMLX, and Windows PowerShell/AV-lock edge cases. Propose safe auto-configs so TunLink installs cleanly and never bricks after auto-update.'
    }),
    withPin({
      id: 'm6-model-vram-perf',
      title: 'Model Selection, VRAM Budget & Throughput Tuning',
      weight: 'heavy',
      prompt:
        'Optimize local model routing, 90% VRAM-fit guard, dynamic context sizing, and parallel concurrency scheduling across Apple Silicon unified memory and discrete NVIDIA GPUs for maximum throughput.'
    })
  ];
}

export function shouldEscalateNodeOffline(options = {}) {
  const safeOpts = options && typeof options === 'object' ? options : {};
  const nodeId = typeof safeOpts.nodeId === 'string' ? safeOpts.nodeId : (safeOpts.nodeId != null ? String(safeOpts.nodeId) : '');
  const reason = safeOpts.reason;
  const updaterStatus = safeOpts.updaterStatus;
  if (!nodeId || !String(nodeId).trim()) return false;
  if (/^(updating|restarting|applying)$/i.test(String(updaterStatus || '').trim())) return false;
  if (/(update[-_ ]?restart|shutdown|manual[-_ ]?stop|graceful|planned)/i.test(String(reason || ''))) return false;
  return true;
}
