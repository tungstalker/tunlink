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

export function buildSwarmResearchFanOutSubtasks({ snapshot = {}, openBugs = [] } = {}) {
  const hint = snapshot && typeof snapshot === 'object'
    ? ` (online=${Number(snapshot.onlineNodes || 0)}, drifted=${Number(snapshot.driftedNodes || 0)}, openBugs=${Array.isArray(openBugs) ? openBugs.length : 0})`
    : '';
  return [
    {
      id: 'ui-buttons',
      title: 'UI Usability & Interaction Integrity',
      weight: 'light',
      prompt:
        `Audit interactive UI elements (buttons, modals, forms) for simplicity and reliability${hint}. Ensure safe JSON error handling, graceful fallback states, and zero broken user flows.`
    },
    {
      id: 'cross-os-config',
      title: 'Cross-Platform OS Configuration & Auto-Detection',
      weight: 'heavy',
      prompt:
        'Research Linux/macOS/Windows system configurations for AI engines. Verify sensible auto-detected defaults for paths, VRAM, power management, updater strategies, and tunnel reconnect with zero platform regressions.'
    },
    {
      id: 'swarm-code-quality',
      title: 'Swarm Routing, Lease Failover & Layer-2/3 Code Quality',
      weight: 'heavy',
      prompt:
        'Review swarm routing, lease failover, and anti-ban external API rotation. Maintain modular Layer-2/3 architecture with strict boundaries, zero leaked secrets, and smooth multi-node task distribution.'
    }
  ];
}

export function shouldEscalateNodeOffline({ nodeId = '', reason = '', updaterStatus = '' } = {}) {
  if (typeof nodeId !== 'string' || !nodeId.trim()) return false;
  if (/^(updating|restarting|applying)$/i.test(String(updaterStatus || '').trim())) return false;
  if (/(update[-_ ]?restart|shutdown|manual[-_ ]?stop|graceful|planned)/i.test(String(reason || ''))) return false;
  return true;
}
