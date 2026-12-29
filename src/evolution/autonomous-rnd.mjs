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

export function buildAutonomousResearchQuery({ openBugs = [], snapshot = {}, notes = '' } = {}) {
  const bugs = Array.isArray(openBugs) ? openBugs : [];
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

export function shouldTriggerAutonomousDevelop({
  enabled = false,
  hostState = 'IDLE',
  peerHealingActive = false,
  diskOk = true,
  testsOk = true,
  recentAutoReleases = 0,
  maxReleasesPerWindow = 4
} = {}) {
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

export function pickStrongestAiNodeForEvolution(nodes = [], selfNodeId = '') {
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

  let best = null;
  let bestScore = -1;
  for (const n of qualifying) {
    const engines = Array.isArray(n.detected_engines) ? n.detected_engines : [];
    const hasSplash = Boolean(n.splashAvailable || engines.some((e) => e?.running && String(e.type).toLowerCase() === 'splash'));
    const hasOmlx = Boolean(n.omlxAvailable || engines.some((e) => e?.running && String(e.type).toLowerCase() === 'omlx'));
    const vram = Number(n.gpu?.vramGb || n.vramGb || (n.platform === 'darwin' && n.ram?.totalGb ? Math.round(n.ram.totalGb * 0.75) : 0));
    const conc = Math.max(1, Number(n.maxConcurrency || n.splashConcurrency || (hasSplash ? 4 : 1)));
    const score = vram * 3 + conc * 20 + (hasSplash ? 120 : hasOmlx ? 100 : 0) + (n.ollama?.available ? 20 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = n;
    }
  }

  const engines = Array.isArray(best.detected_engines) ? best.detected_engines : [];
  const hasSplash = Boolean(best.splashAvailable || engines.some((e) => e?.running && String(e.type).toLowerCase() === 'splash'));
  const hasOmlx = Boolean(best.omlxAvailable || engines.some((e) => e?.running && String(e.type).toLowerCase() === 'omlx'));
  const conc = Math.max(1, Number(best.maxConcurrency || best.splashConcurrency || (hasSplash ? 4 : 1)));
  const engine = hasSplash ? 'splash' : (hasOmlx ? 'omlx' : 'local-ai');
  const model = hasSplash ? (best.splashModels?.[0] || best.activeModel || '') : (best.activeModel || '');

  return {
    targetNodeId: best.nodeId.trim(),
    engine,
    model: String(model || ''),
    maxConcurrency: conc,
    nodeName: String(best.nodeName || best.nodeId)
  };
}

export function buildSwarmResearchFanOutSubtasks({ snapshot = {}, openBugs = [], strongestNodeId = '' } = {}) {
  const hint = snapshot && typeof snapshot === 'object'
    ? ` (online=${Number(snapshot.onlineNodes || 0)}, drifted=${Number(snapshot.driftedNodes || 0)}, openBugs=${Array.isArray(openBugs) ? openBugs.length : 0})`
    : '';
  const pin = String(strongestNodeId || '').trim();
  const withPin = (sub) => (pin ? { ...sub, targetNodeId: pin } : sub);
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

export function shouldEscalateNodeOffline({ nodeId = '', reason = '', updaterStatus = '' } = {}) {
  if (typeof nodeId !== 'string' || !nodeId.trim()) return false;
  if (/^(updating|restarting|applying)$/i.test(String(updaterStatus || '').trim())) return false;
  if (/(update[-_ ]?restart|shutdown|manual[-_ ]?stop|graceful|planned)/i.test(String(reason || ''))) return false;
  return true;
}
