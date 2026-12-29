#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { analyzeArchitecture } from './check-boundaries.mjs';

const EXCLUDED_DIRS = new Set([
  '.git',
  '.runtime',
  'node_modules',
  'data',
  '__pycache__',
  'target',
  '.gradle',
  'build',
  '.cloudflared',
  'backups',
  'cli-profiles'
]);

const PROTECTED_FILES = new Set([
  'src/auth.mjs',
  'src/brain-vault.mjs',
  'src/control-acl.mjs',
  'src/secret-guard.mjs',
  'src/owner-sovereignty.mjs',
  'src/tunlink-rules.mjs'
]);

const EXCLUDED_FILE_RE = /^(?:\.env(?:\..*)?|.*\.(?:key|pem|secret|vault|p12|pfx|jks|keystore|tlbak|bak|corrupt.*|apk|aab|so|deb|dmg|exe|zip|tar\.gz))$/i;

const INTERNAL_PORT_RE = /:(?:48788|48787|48790|11434|11435|11436|10100|8888|4891)\b/g;

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function redactArchText(rawText = '', { rootDir = process.cwd(), username = '', extraSecrets = [] } = {}) {
  let out = String(rawText || '');

  // 1. Explicit secrets passed by caller/tests
  for (const sec of Array.isArray(extraSecrets) ? extraSecrets : []) {
    const clean = String(sec || '').trim();
    if (clean.length >= 6) {
      out = out.split(clean).join('<REDACTED_SECRET>');
    }
  }

  // 2. Repo root absolute path (POSIX & Windows)
  if (rootDir) {
    const normRoot = path.resolve(rootDir);
    const posixRoot = normRoot.replace(/\\/g, '/');
    const winRoot = normRoot.replace(/\//g, '\\');
    out = out.replace(new RegExp(escapeRegex(normRoot), 'g'), '<REPO_ROOT>');
    if (posixRoot !== normRoot) out = out.replace(new RegExp(escapeRegex(posixRoot), 'g'), '<REPO_ROOT>');
    if (winRoot !== normRoot) out = out.replace(new RegExp(escapeRegex(winRoot), 'g'), '<REPO_ROOT>');
  }

  // 3. Home directories & OS username
  out = out.replace(/\/home\/[A-Za-z0-9._-]+/g, '<HOME>');
  out = out.replace(/\/Users\/[A-Za-z0-9._-]+/g, '<HOME>');
  out = out.replace(/[A-Za-z]:\\Users\\[A-Za-z0-9._-]+/g, '<HOME>');
  let detectedUser = String(username || '').trim();
  if (!detectedUser) {
    try { detectedUser = os.userInfo().username || ''; } catch {}
  }
  if (detectedUser.length >= 3) {
    out = out.replace(new RegExp(`(^|[/\\\\@:])${escapeRegex(detectedUser)}(?=[/\\\\:@\\s]|$)`, 'g'), '$1<USER>');
  }

  // 4. API keys, tokens, credentials
  out = out.replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '<REDACTED_TOKEN>');
  out = out.replace(/\b\d{8,12}:[A-Za-z0-9_-]{25,}\b/g, '<REDACTED_TG_TOKEN>');
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, '$1<REDACTED_TOKEN>');
  out = out.replace(/((?:password|passwd|secret|api_?key|access_?token|bot_?token|sharedSecret)\s*[:=]\s*)(['"])[^'"]{4,}\2/gi, '$1$2<REDACTED>$2');

  // 5. All IPv4 addresses (including 100.x.x.x, 192.168.x.x, 10.x.x.x, 127.0.0.1)
  out = out.replace(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, '<REDACTED_IP>');

  // 6. IPv6 addresses (full & compressed forms)
  out = out.replace(/(?<![A-Za-z0-9:])(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}(?![A-Za-z0-9:])/g, '<REDACTED_IPV6>');
  out = out.replace(/(?<![A-Za-z0-9:])(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{0,4}(?::[0-9a-fA-F]{1,4})*(?![A-Za-z0-9:])/g, '<REDACTED_IPV6>');
  out = out.replace(/(?<![A-Za-z0-9:])::(?:[0-9a-fA-F]{1,4}:){0,5}[0-9a-fA-F]{1,4}(?![A-Za-z0-9:])/g, '<REDACTED_IPV6>');

  // 7. Sensitive internal ports
  out = out.replace(INTERNAL_PORT_RE, ':<PORT>');

  return out;
}

function getGitInfo(rootDir) {
  let branch = 'unknown';
  let commit = 'unknown';
  try {
    branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: rootDir, timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').trim() || 'unknown';
  } catch {}
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: rootDir, timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').trim() || 'unknown';
  } catch {}
  return { branch, commit };
}

function collectTree(rootDir, maxDepth = 3, maxEntries = 140) {
  const lines = [];
  function walk(absDir, relPrefix, depth) {
    if (lines.length >= maxEntries || depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const ent of entries) {
      if (lines.length >= maxEntries) break;
      if (ent.name === '.DS_Store') continue;
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (EXCLUDED_DIRS.has(ent.name)) continue;
        lines.push(`${'  '.repeat(depth)}${ent.name}/`);
        walk(path.join(absDir, ent.name), rel, depth + 1);
      } else {
        if (EXCLUDED_FILE_RE.test(ent.name)) continue;
        lines.push(`${'  '.repeat(depth)}${ent.name}`);
      }
    }
  }
  walk(rootDir, '', 0);
  if (lines.length >= maxEntries) lines.push('... (tree capped)');
  return lines;
}

function formatCompactModuleInventory(files, dirName) {
  const prefix = `${dirName}/`;
  const items = files
    .filter((f) => f.dir === dirName)
    .map((f) => {
      const shortRel = f.path.startsWith(prefix) ? f.path.slice(prefix.length) : f.path;
      return f.protected ? `\`${shortRel} (protected)\`` : `\`${shortRel} (${f.loc})\``;
    });
  if (items.length === 0) return [];
  const lines = [`### ${dirName}/ (${items.length} files)`];
  const chunkSize = 8;
  for (let i = 0; i < items.length; i += chunkSize) {
    lines.push(items.slice(i, i + chunkSize).join(', '));
  }
  return lines;
}

function collectContextConstants(rootDir) {
  const targets = [
    { rel: 'src/host-sensor.mjs', re: /(?:fullTierMaxCtx|lightTierMaxCtx|computeVramContextCap|recoveryCooldownSec|externalVramHeavyMb)/ },
    { rel: 'src/capability-routing.mjs', re: /(?:vramFallbackCap|parseModelContextLimit|inferredMaxContext|cap\.maxContext\s*<)/ },
    { rel: 'src/token-optimizer.mjs', re: /(?:resolvedMaxHistoryChars|maxHistoryChars|keepRecentTurns|turnTrigger)/ },
    { rel: 'src/bandit-router.mjs', re: /(?:CTX_PRESETS|DYNAMIC_CTX_TIERS|selectDynamicNumCtx)/ },
    { rel: 'src/local-runtime-switcher.mjs', re: /(?:codingDynCap|chatDynCap|codingOllamaCtx|chatOllamaCtx)/ },
    { rel: 'src/executor.mjs', re: /(?:modelOpts\.num_ctx|getWorkerFileCharBudget|compactToolOutput)/ },
    { rel: 'src/swarm.mjs', re: /(?:inferContextWindowForLead|dynamicNumCtx|buildDirectSystemPrompt|disable_memory_inject)/ },
    { rel: 'src/external-api.mjs', re: /(?:effectiveSwarmContext|activeNumCtx)/ }
  ];
  const rows = [];
  for (const t of targets) {
    const abs = path.join(rootDir, t.rel);
    if (!fs.existsSync(abs)) continue;
    try {
      const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
      let count = 0;
      for (let i = 0; i < lines.length && count < 4; i++) {
        const line = lines[i].trim();
        if (t.re.test(line) && line.length <= 120) {
          rows.push(`| \`${t.rel}:${i + 1}\` | \`${line.replace(/\|/g, '\\|')}\` |`);
          count += 1;
        }
      }
    } catch {}
  }
  return rows;
}

export function cleanupLegacyArchMapFile(rootDir = process.cwd()) {
  const legacyPath = path.join(path.resolve(rootDir), '.runtime', 'arch-map.md');
  try {
    if (fs.existsSync(legacyPath)) {
      fs.rmSync(legacyPath, { force: true });
      return true;
    }
  } catch {}
  return false;
}

export function generateArchMapMarkdown({ rootDir = process.cwd(), extraSecrets = [] } = {}) {
  const absRoot = path.resolve(rootDir);
  let version = 'unknown';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(absRoot, 'package.json'), 'utf8'));
    version = String(pkg.version || 'unknown');
  } catch {}

  const { branch, commit } = getGitInfo(absRoot);
  const generatedAt = new Date().toISOString();
  const treeLines = collectTree(absRoot, 3, 120);
  const arch = analyzeArchitecture({
    rootDir: absRoot,
    protectedFiles: PROTECTED_FILES,
    skipProtectedContent: true
  });
  const srcInventory = formatCompactModuleInventory(arch.files, 'src');
  const hubInventory = formatCompactModuleInventory(arch.files, 'hub');
  const ledgerInventory = formatCompactModuleInventory(arch.files, 'ledger');
  const top15Largest = arch.largestFiles.slice(0, 15).map((f, idx) => `| ${idx + 1} | \`${f.path}\` | ${f.loc} |`);
  const top10FanIn = arch.fanIn.filter((x) => x.count > 0).slice(0, 10).map((x) => `\`${x.file}\` (${x.count})`);
  const top10FanOut = arch.fanOut.filter((x) => x.count > 0).slice(0, 10).map((x) => `\`${x.file}\` (${x.count})`);
  const circularLines = arch.circularImports.length > 0
    ? arch.circularImports.map((cyc) => `- \`${cyc.join(' -> ')}\``)
    : ['- None detected.'];
  const constRows = collectContextConstants(absRoot);

  const mdParts = [
    `# TunLink Architecture Snapshot (v${version})`,
    '',
    `- **Branch / Commit**: \`${branch}\` @ \`${commit}\``,
    `- **Generated**: \`${generatedAt}\``,
    `- **Runtime**: Node.js ESM (zero npm runtime deps), SQLite FTS5 via Python stdlib worker, Vanilla PWA`,
    `- **Totals**: ${arch.totalFiles} \`.mjs\` files, ${arch.totalLoc} LOC (protected files unread)`,
    '',
    '## 1. Request Flow',
    '```mermaid',
    'flowchart LR',
    '  Client[Web/Mobile/Telegram/API] --> GW[src/server.mjs]',
    '  GW --> Router[capability-routing + autonomous-router + bandit-router]',
    '  Router --> Orch[SwarmOrchestrator / ProjectOrchestrator]',
    '  Orch --> Switcher[LocalRuntimeSwitcher / AI Pool]',
    '  Switcher --> Exec[executor.mjs: Ollama / llama-server / CLI]',
    '  Orch --> Mem[MCP Memory FTS5 + LocalMemory + ProjectContext]',
    '```',
    '',
    '## 2. Repository Tree (depth <= 3, secrets/data excluded)',
    '```text',
    ...treeLines,
    '```',
    '',
    '## 3. Full `.mjs` Module Inventory (Compact LOC)',
    ...srcInventory,
    ...(hubInventory.length > 0 ? ['', ...hubInventory] : []),
    ...(ledgerInventory.length > 0 ? ['', ...ledgerInventory] : []),
    '',
    '## 4. Top 15 Largest Files (God Files)',
    '| # | File | LOC |',
    '| :--- | :--- | ---: |',
    ...top15Largest,
    '',
    '## 5. Import & Coupling Summary',
    `- **Top 10 Fan-in (Most Imported)**: ${top10FanIn.length > 0 ? top10FanIn.join(', ') : 'None'}`,
    `- **Top 10 Fan-out (Most Outgoing Imports)**: ${top10FanOut.length > 0 ? top10FanOut.join(', ') : 'None'}`,
    '- **Circular Imports**:',
    ...circularLines,
    '',
    '## 6. Node Heartbeat / Registry Schema (fields only)',
    '```json',
    '{',
    '  "nodeId": "string", "nodeName": "string", "version": "string",',
    '  "platform": "linux|win32|darwin|android", "arch": "x64|arm64",',
    '  "aiRole": "auto|lead|worker", "preferredLocalEngine": "string",',
    '  "activeModel": "string", "clis": ["string"], "ram": {"totalGb": 0, "freeGb": 0},',
    '  "gpu": {"name": "string", "vramGb": 0, "gpus": []},',
    '  "ollama": {"available": true, "models": [], "loadedModels": []},',
    '  "localAiConfig": {"ollama": {"ollamaNumCtx": 0, "keepAlive": "10m"}},',
    '  "hostSensor": {"host_state": "IDLE|ACTIVE_LIGHT|GAMING|HEAVY_GPU", "node_state": "READY|LIGHT|DRAINED|CPU_ONLY", "vram_free": 0, "vram_free_mb": 0, "vram_total_mb": 0, "external_vram_mb": 0, "max_ctx": 0, "active_model_tier": "string", "idle_sec": 0, "game_detected": false},',
    '  "node_state": "READY|LIGHT|DRAINED|CPU_ONLY", "vram_free": 0, "max_ctx": 0, "active_model_tier": "string"',
    '}',
    '```',
    '',
    '## 7. Context & Routing Constants Snapshot',
    '| Location | Snippet |',
    '| :--- | :--- |',
    ...constRows,
    '',
    '## 8. Security & Redaction Notice',
    '- Protected files (auth/brain-vault/control-acl/secrets/sovereignty/rules) are never inspected for internals.',
    '- All IPv4/IPv6 addresses, absolute paths, OS usernames, internal ports, and token-like patterns are redacted.',
    ''
  ];

  const markdown = redactArchText(mdParts.join('\n'), { rootDir: absRoot, extraSecrets });
  const lineCount = markdown.split('\n').length;
  return { markdown, lineCount };
}

export function generateArchMap({ rootDir = process.cwd(), extraSecrets = [] } = {}) {
  cleanupLegacyArchMapFile(rootDir);
  const { markdown, lineCount } = generateArchMapMarkdown({ rootDir, extraSecrets });
  return { markdown, lineCount, outPath: '' };
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  const result = generateArchMap();
  console.log(`Generated in-memory arch snapshot (${result.lineCount} lines, ${Buffer.byteLength(result.markdown, 'utf8')} bytes, zero-plaintext disk)`);
}
