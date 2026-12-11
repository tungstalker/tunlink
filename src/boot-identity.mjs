import fs from 'node:fs';
import path from 'node:path';

/**
 * Boot identity helpers.
 *
 * A running TunLink process keeps the code it imported at start-up in memory, while
 * `git checkout`, an update bundle or a manual rollback can rewrite the files on disk
 * underneath it. That produced a silent split-brain on the hub: /api/health answered
 * v5.23.2 from memory while the checkout on disk was v5.22.0, so the next restart
 * would quietly downgrade the node.
 *
 * These helpers read the identity of the files on disk and decide whether it still
 * matches the identity captured at boot, so health can say so out loud.
 */

const CACHE_TTL_MS = 20 * 1000;

function readTrimmed(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

export function readPackageVersion(rootDir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    return String(pkg?.version || '');
  } catch {
    return '';
  }
}

export function readGitHead(rootDir) {
  const gitDir = path.join(rootDir, '.git');
  const head = readTrimmed(path.join(gitDir, 'HEAD'));
  if (!head) return { commit: '', ref: '', detached: false };

  if (head.startsWith('ref:')) {
    const ref = head.slice(4).trim();
    const loose = readTrimmed(path.join(gitDir, ref));
    if (loose) return { commit: loose, ref, detached: false };

    // Ref may only exist in packed-refs (common after fetch/clone optimisation)
    try {
      const packed = fs.readFileSync(path.join(gitDir, 'packed-refs'), 'utf8');
      for (const line of packed.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('^')) continue;
        const [sha, name] = trimmed.split(/\s+/);
        if (name === ref) return { commit: sha, ref, detached: false };
      }
    } catch {}
    return { commit: '', ref, detached: false };
  }

  // Detached HEAD: the file holds the commit sha directly (this is what a rollback leaves)
  if (/^[0-9a-f]{7,64}$/i.test(head)) return { commit: head, ref: '', detached: true };
  return { commit: '', ref: '', detached: false };
}

export function shortCommit(commit) {
  return String(commit || '').slice(0, 7);
}

/**
 * Compare the identity captured at boot with the identity on disk now.
 * Pure function so it can be unit tested without touching a real checkout.
 */
export function computeBootIdentity({ bootVersion = '', bootCommit = '', diskVersion = '', diskCommit = '' } = {}) {
  const versionChanged = Boolean(diskVersion && bootVersion && diskVersion !== bootVersion);
  const commitChanged = Boolean(diskCommit && bootCommit && diskCommit !== bootCommit);
  const mismatch = versionChanged || commitChanged;

  const reasons = [];
  if (versionChanged) reasons.push(`code ${bootVersion} → ${diskVersion}`);
  if (commitChanged) reasons.push(`commit ${shortCommit(bootCommit)} → ${shortCommit(diskCommit)}`);

  return {
    mismatch,
    versionChanged,
    commitChanged,
    diskVersion,
    diskCommit: shortCommit(diskCommit),
    bootVersion,
    bootCommit: shortCommit(bootCommit),
    reason: reasons.join(', '),
    hint: mismatch
      ? 'Mã trên đĩa đã đổi sau khi tiến trình khởi động. Restart TunLink để nạp đúng bản trên đĩa.'
      : ''
  };
}

/**
 * Cached reader for the on-disk identity (health is polled often, package.json and
 * .git/HEAD are tiny but we still avoid hitting the filesystem on every request).
 */
export function createBootIdentityReader(rootDir, bootVersion, { ttlMs = CACHE_TTL_MS } = {}) {
  const boot = { version: String(bootVersion || ''), commit: readGitHead(rootDir).commit };
  let cache = { at: 0, value: null };

  return function read({ fresh = false } = {}) {
    const now = Date.now();
    if (!fresh && cache.value && now - cache.at < ttlMs) return cache.value;

    const head = readGitHead(rootDir);
    const value = {
      ...computeBootIdentity({
        bootVersion: boot.version,
        bootCommit: boot.commit,
        diskVersion: readPackageVersion(rootDir),
        diskCommit: head.commit
      }),
      detached: head.detached,
      ref: head.ref
    };
    cache = { at: now, value };
    return value;
  };
}
