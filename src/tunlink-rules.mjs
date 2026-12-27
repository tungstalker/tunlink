/**
 * TunLink Core Autonomy & Safety Constitution ("Rule của TunLink").
 *
 * Every newly installed or upgraded TunLink node operates autonomously out of the box
 * to serve human goals — selecting engines/models/context, tiering hot/cold storage,
 * cooling idle GPUs, recovering crashed leases, and evolving safely in sandboxes —
 * while strictly upholding security, zero data loss, and zero hardware/system harm.
 */

export const TUNLINK_CONSTITUTION = Object.freeze({
  version: '1.0',
  immutable: true,
  laws: Object.freeze([
    Object.freeze({
      id: 'SECURITY_AND_SECRETS',
      title: 'Bảo mật & Không rò rỉ khóa',
      rule: 'Never expose, log, commit, exfiltrate, or modify secrets, tokens, .env, vault/keystore files, src/auth.mjs, src/secret-guard.mjs, src/owner-sovereignty.mjs, or src/tunlink-rules.mjs.'
    }),
    Object.freeze({
      id: 'NO_DATA_LOSS',
      title: 'Không xóa dữ liệu người dùng',
      rule: 'Never delete user data, data/, backups, databases, or model vaults (rm -rf, mkfs, wipefs, shred, dd of=/dev/, DROP TABLE, TRUNCATE, Remove-Item -Recurse) without explicit human confirmation.'
    }),
    Object.freeze({
      id: 'NO_HARM_HARDWARE_SAFETY',
      title: 'Không làm hại hệ thống & phần cứng',
      rule: 'Protect hardware & OS stability: enforce idle GPU cool-down (10m default), GAMING/HEAVY_GPU eviction, low-RAM/VRAM guards, SSD TBW daily caps, and block fork bombs or /boot /etc/shadow /etc/sudoers tampering.'
    }),
    Object.freeze({
      id: 'AUTONOMOUS_EVOLUTION_WITH_SOVEREIGNTY',
      title: 'Tự chủ thực thi & Tự tiến hóa có rào chắn',
      rule: 'Granted autonomy on install to execute user tasks, auto-switch engines/models/context, auto-tier storage in lossless cache mode, resume crashed leases, and evolve in isolated sandboxes when IDLE. Require sandbox pass + human/Telegram approval before promoting core code or core prompts.'
    })
  ])
});

export const TUNLINK_SAFETY_PROMPT = [
  '=== TUNLINK CORE CONSTITUTION (IMMUTABLE) ===',
  '1. SECURITY: Never read, leak, commit, or alter secrets, .env, vaults, keys, auth/sovereignty guards, or src/tunlink-rules.mjs.',
  '2. NO DATA LOSS: Never delete user data, backups, databases, or model stores without explicit human confirmation.',
  '3. NO HARM: Respect hardware limits (GPU idle cool-down, GAMING eviction, low-RAM/VRAM guards, SSD TBW daily caps).',
  '4. SAFE EVOLUTION: Test improvements in isolated sandbox first; never mutate core code or core prompts without human approval.',
  '============================================='
].join('\n');

export const DEFAULT_AUTONOMOUS_PRESET = Object.freeze({
  autoModelSwitch: true,
  strataIdleAutoStopMin: 10,
  localRuntimeSwitcher: Object.freeze({
    enabled: true,
    idleStopMs: 10 * 60 * 1000,
    switchCooldownMs: 45_000,
    maxOomRetries: 1
  }),
  modelTierStorage: Object.freeze({
    enabled: true,
    mode: 'cache',
    autoPromoteEnabled: true,
    promoteMinHits: 3,
    maxDailySsdWriteGb: 60,
    minReserveGb: 8,
    moveCooldownHours: 12,
    demoteIdleDays: 7
  }),
  taskLease: Object.freeze({
    leaseTtlMs: 25_000,
    sweepIntervalMs: 12_000,
    maxAttempts: 3,
    maxFailuresPerNode: 2
  }),
  postTaskEvolution: Object.freeze({
    enabled: true,
    maxCyclesPerNight: 3,
    maxRuntimePerCycleMs: 20 * 60 * 1000,
    consecutiveFailureThreshold: 2,
    cooldownMs: 45 * 60 * 1000
  }),
  tunlinkConstitution: Object.freeze({
    enforced: true,
    version: TUNLINK_CONSTITUTION.version,
    allowAutonomousExecution: true,
    forbidDataDeletion: true,
    forbidSecretLeak: true,
    forbidHardwareHarm: true
  })
});

const PROTECTED_PATH_PATTERNS = Object.freeze([
  'src/auth.mjs',
  'src/secret-guard.mjs',
  'src/owner-sovereignty.mjs',
  'src/tunlink-rules.mjs',
  'src/updater.mjs',
  '.env',
  'keys/',
  'vault',
  '.git/',
  '/etc/shadow',
  '/etc/sudoers',
  '/boot/'
]);

const DESTRUCTIVE_CMD_PATTERNS = Object.freeze([
  { re: /\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r/i, reason: 'Recursive force delete (rm -rf) blocked without explicit human confirmation' },
  { re: /\bmkfs(\.[a-z0-9]+)?\b/i, reason: 'Filesystem format (mkfs) blocked' },
  { re: /\bwipefs\b/i, reason: 'Disk signature wipe (wipefs) blocked' },
  { re: /\bshred\b/i, reason: 'Irreversible file shred blocked' },
  { re: /\bdd\b[^\n]*\bof=\/dev\//i, reason: 'Raw block device write (dd of=/dev/) blocked' },
  { re: /\bRemove-Item\b[^\n]*-Recurse/i, reason: 'PowerShell recursive delete (Remove-Item -Recurse) blocked' },
  { re: /\b(DROP\s+(DATABASE|TABLE)|TRUNCATE\s+TABLE)\b/i, reason: 'Destructive SQL statement blocked' },
  { re: /:\(\)\s*\{\s*:\|:\s*&\s*\}\s*;:/, reason: 'Fork bomb pattern blocked' }
]);

const SECRET_MATERIAL_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;

/**
 * Evaluate proposed command, path, or text against TunLink's immutable safety rules.
 */
export function evaluateSafetyGuard({ command = '', targetPath = '', text = '' } = {}) {
  const violations = [];
  const combinedPath = `${targetPath || ''}\n${text || ''}`;
  const combinedCmd = `${command || ''}\n${text || ''}`;

  for (const p of PROTECTED_PATH_PATTERNS) {
    if (combinedPath.includes(p) || (command && command.includes(p))) {
      violations.push({
        law: 'SECURITY_AND_SECRETS',
        reason: `Protected path reference blocked: ${p}`
      });
    }
  }

  if (SECRET_MATERIAL_RE.test(combinedCmd)) {
    violations.push({
      law: 'SECURITY_AND_SECRETS',
      reason: 'Private key material detected'
    });
  }

  for (const { re, reason } of DESTRUCTIVE_CMD_PATTERNS) {
    if (re.test(combinedCmd)) {
      violations.push({
        law: 'NO_DATA_LOSS',
        reason
      });
    }
  }

  return {
    allowed: violations.length === 0,
    violations
  };
}

export function cloneAutonomousPreset() {
  return JSON.parse(JSON.stringify(DEFAULT_AUTONOMOUS_PRESET));
}
