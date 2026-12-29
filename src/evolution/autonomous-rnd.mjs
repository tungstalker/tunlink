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
