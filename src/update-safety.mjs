/**
 * Pure update-safety guards: recursive pre-restart preflight (syntax + ESM import/export/TDZ),
 * supervisor detection, strict Host-First rollout gate, and dual /api/health + homepage polling.
 * Zero local imports (Node builtins only).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsyncDefault = promisify(execFile);
const SKIP_SCAN_DIRS = new Set(['node_modules', '.git', 'data', 'backups', 'cli-profiles', 'custom-modules']);
const NON_IMPORTABLE_ENTRYPOINTS = new Set(['src/server.mjs', 'src/launcher.mjs']);
const normalizePosix = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');
const cleanSemver = (v) => {
  const m = String(v || '').trim().replace(/^v/i, '').match(/^(\d+\.\d+\.\d+(?:-[a-z0-9.]+)?)/i);
  return m ? m[1] : '';
};

export function compareSemverSafe(a, b) {
  const parse = (v) => String(v || '').trim().replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  return 0;
}

function stripComments(source) {
  return String(source || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

export function parseRelativeStaticImports(sourceText = '') {
  const cleaned = stripComments(sourceText);
  const results = [];
  const fromRe = /(?:^|[\n;])\s*import\s+([\s\S]*?)\s+from\s+['"](\.[^'"]+)['"]/g;
  let m;
  while ((m = fromRe.exec(cleaned)) !== null) {
    const rawClause = String(m[1] || '').trim();
    const spec = String(m[2] || '').trim();
    if (!spec || rawClause.includes(';') || /\bimport\b/.test(rawClause)) continue;
    const named = [];
    const brace = rawClause.match(/\{([\s\S]*?)\}/);
    if (brace) {
      for (const part of brace[1].split(',')) {
        const orig = part.trim().split(/\s+as\s+/i)[0].trim();
        if (orig && /^[A-Za-z_$][\w$]*$/.test(orig)) named.push(orig);
      }
    }
    const withoutBraces = rawClause.replace(/\{[\s\S]*?\}/g, '').replace(/,/g, ' ').trim();
    const isNamespace = /^\*\s+as\s+[A-Za-z_$][\w$]*$/.test(withoutBraces);
    results.push({ spec, named, hasDefault: Boolean(withoutBraces && !isNamespace) });
  }
  const sideEffectRe = /(?:^|[\n;])\s*import\s+['"](\.[^'"]+)['"]/g;
  while ((m = sideEffectRe.exec(cleaned)) !== null) {
    if (m[1]) results.push({ spec: String(m[1]).trim(), named: [], hasDefault: false });
  }
  return results;
}

function collectJsFilesRecursive(absDir, relBase, out) {
  let entries;
  try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
  for (const ent of entries) {
    const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
    const full = path.join(absDir, ent.name);
    if (ent.isDirectory()) {
      if (!SKIP_SCAN_DIRS.has(ent.name)) collectJsFilesRecursive(full, rel, out);
    } else if (ent.isFile() && (ent.name.endsWith('.mjs') || ent.name.endsWith('.js'))) {
      out.push({ rel: normalizePosix(rel), full });
    }
  }
}

async function runWithConcurrency(items, limit, fn) {
  let idx = 0;
  let failure = null;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (!failure && idx < items.length) {
      const res = await fn(items[idx++]);
      if (res && res.ok === false && !failure) failure = res;
    }
  });
  await Promise.all(workers);
  return failure;
}

export async function runPreRestartPreflight(repoDir, { changedFiles = [], nodeBin = process.execPath, timeoutMs = 20_000 } = {}) {
  const startedAt = Date.now();
  const absRepo = path.resolve(repoDir);
  const syntaxMap = new Map();
  const addSyntaxTarget = (rel) => {
    const norm = normalizePosix(rel);
    if (!norm || !(norm.endsWith('.mjs') || norm.endsWith('.js'))) return;
    const full = path.join(absRepo, norm);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) syntaxMap.set(norm, { rel: norm, full });
  };
  for (const core of ['src/server.mjs', 'src/launcher.mjs', 'src/updater.mjs', 'src/update-safety.mjs', 'src/update-recovery-plan.mjs', 'src/safe-mode-http.mjs', 'public/app.js']) {
    addSyntaxTarget(core);
  }
  const normalizedChanged = Array.isArray(changedFiles) ? changedFiles.map(normalizePosix).filter(Boolean) : [];
  if (normalizedChanged.length > 0) {
    for (const rel of normalizedChanged) addSyntaxTarget(rel);
  } else if (fs.existsSync(path.join(absRepo, 'src'))) {
    const found = [];
    collectJsFilesRecursive(path.join(absRepo, 'src'), 'src', found);
    for (const item of found) syntaxMap.set(item.rel, item);
  }
  const syntaxItems = [...syntaxMap.values()];
  const syntaxFailure = await runWithConcurrency(syntaxItems, 6, async (item) => {
    try {
      await execFileAsyncDefault(nodeBin, ['--check', item.full], { windowsHide: true, timeout: Math.min(15_000, timeoutMs) });
      return { ok: true };
    } catch (err) {
      return { ok: false, stage: 'syntax', file: item.rel, error: String(err?.stderr || err?.message || 'SyntaxError').trim().slice(0, 300) };
    }
  });
  if (syntaxFailure) return { ...syntaxFailure, elapsedMs: Date.now() - startedAt };

  const serverPath = path.join(absRepo, 'src', 'server.mjs');
  const serverImports = fs.existsSync(serverPath) ? parseRelativeStaticImports(fs.readFileSync(serverPath, 'utf8')) : [];
  const changedModules = normalizedChanged.filter((rel) => (
    rel.endsWith('.mjs') && (rel.startsWith('src/') || rel.startsWith('hub/') || rel.startsWith('ledger/')) &&
    !NON_IMPORTABLE_ENTRYPOINTS.has(rel) && fs.existsSync(path.join(absRepo, rel))
  ));
  if (serverImports.length === 0 && changedModules.length === 0) {
    return { ok: true, syntaxCheckedCount: syntaxItems.length, importsCheckedCount: 0, elapsedMs: Date.now() - startedAt };
  }

  const probeCode = [
    "import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';",
    "const cfg = JSON.parse(process.env.TUNLINK_PREFLIGHT_PAYLOAD || '{}'); const repoDir = cfg.repoDir; let checked = 0;",
    "const fail = (stage, file, error) => { process.stdout.write(JSON.stringify({ ok: false, stage, file, error: String(error || '').slice(0, 300) })); process.exit(1); };",
    "try {",
    "  for (const item of cfg.serverImports || []) {",
    "    const full = path.resolve(repoDir, 'src', item.spec);",
    "    const rel = path.relative(repoDir, full).replace(/\\\\/g, '/');",
    "    if (!fs.existsSync(full)) fail('import', rel, 'Missing imported module: ' + item.spec);",
    "    let mod; try { mod = await import(pathToFileURL(full).href); } catch (e) { fail('import', rel, e && (e.stack || e.message) || e); }",
    "    if (item.hasDefault && !('default' in mod)) fail('missing-export', rel, 'Missing default export');",
    "    for (const name of item.named || []) { if (!(name in mod)) fail('missing-export', rel, 'Missing named export: ' + name); }",
    "    checked += 1;",
    "  }",
    "  for (const rel of cfg.changedModules || []) {",
    "    const full = path.resolve(repoDir, rel); if (!fs.existsSync(full)) continue;",
    "    try { await import(pathToFileURL(full).href); } catch (e) { fail('import', rel, e && (e.stack || e.message) || e); }",
    "    checked += 1;",
    "  }",
    "  process.stdout.write(JSON.stringify({ ok: true, checked })); process.exit(0);",
    "} catch (e) { fail('import', 'src/server.mjs', e && (e.stack || e.message) || e); }"
  ].join('\n');

  try {
    const { stdout } = await execFileAsyncDefault(nodeBin, ['--input-type=module', '-e', probeCode], {
      cwd: absRepo,
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, TUNLINK_PREFLIGHT: '1', TUNLINK_PREFLIGHT_PAYLOAD: JSON.stringify({ repoDir: absRepo, serverImports, changedModules }) }
    });
    const parsed = JSON.parse(String(stdout || '').trim().split(/\r?\n/).pop() || '{}');
    if (!parsed.ok) return { ok: false, stage: parsed.stage || 'import', file: parsed.file || 'src/server.mjs', error: parsed.error || 'Preflight failed', elapsedMs: Date.now() - startedAt };
    return { ok: true, syntaxCheckedCount: syntaxItems.length, importsCheckedCount: Number(parsed.checked) || 0, elapsedMs: Date.now() - startedAt };
  } catch (err) {
    const lastLine = String(err?.stdout || '').trim().split(/\r?\n/).pop() || '';
    try {
      const parsed = JSON.parse(lastLine);
      if (parsed && parsed.ok === false) return { ok: false, stage: parsed.stage || 'import', file: parsed.file || 'src/server.mjs', error: String(parsed.error || err?.message || '').slice(0, 300), elapsedMs: Date.now() - startedAt };
    } catch {}
    return { ok: false, stage: 'import', file: 'src/server.mjs', error: String(err?.stderr || err?.message || 'Preflight probe failed').trim().slice(0, 300), elapsedMs: Date.now() - startedAt };
  }
}

export async function detectRestartSupervisor({ env = process.env, platform = process.platform, execFileAsyncFn = null, readFileSyncFn = fs.readFileSync } = {}) {
  if (env?.TUNLINK_SUPERVISED === '1') return { supervised: true, kind: 'launcher' };
  if (platform === 'darwin' && /com\.tunlink\.server/i.test(String(env?.XPC_SERVICE_NAME || ''))) return { supervised: true, kind: 'launchd' };
  if (platform === 'linux' && env?.INVOCATION_ID) {
    let unit = 'tunlink.service';
    try {
      const m = String(readFileSyncFn('/proc/self/cgroup', 'utf8') || '').match(/([A-Za-z0-9_.@-]+\.service)/);
      if (m) unit = m[1];
    } catch {}
    const execFn = execFileAsyncFn || execFileAsyncDefault;
    for (const args of [['--user', 'show', '-p', 'Restart,ActiveState', unit], ['show', '-p', 'Restart,ActiveState', unit]]) {
      try {
        const out = String((await execFn('systemctl', args, { timeout: 3000, windowsHide: true }))?.stdout || '');
        const restartVal = (out.match(/^Restart=(.+)$/m)?.[1] || '').trim();
        const activeVal = (out.match(/^ActiveState=(.+)$/m)?.[1] || '').trim();
        if ((restartVal === 'always' || restartVal === 'on-failure') && (activeVal === 'active' || activeVal === 'reloading')) {
          return { supervised: true, kind: 'systemd', unit };
        }
      } catch {}
    }
  }
  return { supervised: false, kind: 'none' };
}

export function evaluateHostFirstRolloutGate({ isSwarmHost = false, isLocalDevRepo = false, hasConfiguredHost = false, hostHealth = null, targetVersion = '', currentVersion = '' } = {}) {
  if (isSwarmHost) return { allow: true, reason: 'self_is_host' };
  if (isLocalDevRepo) return { allow: true, reason: 'local_dev_repo' };
  if (!hasConfiguredHost) return { allow: true, reason: 'standalone_no_host' };
  const cleanTarget = cleanSemver(targetVersion);
  const cleanCurrent = cleanSemver(currentVersion);
  if (!hostHealth || hostHealth.ok !== true || (hostHealth.statusCode != null && Number(hostHealth.statusCode) !== 200)) {
    return { allow: false, blockedByHostFirst: true, reason: 'host_unhealthy_or_unreachable', hostVersion: '', targetVersion: cleanTarget };
  }
  if (hostHealth.safeMode === true || hostHealth.homepageOk === false) {
    return { allow: false, blockedByHostFirst: true, reason: 'host_homepage_unhealthy', hostVersion: cleanSemver(hostHealth.version), targetVersion: cleanTarget };
  }
  const hostVer = cleanSemver(hostHealth.version);
  if (!hostVer) return { allow: false, blockedByHostFirst: true, reason: 'host_version_unknown', hostVersion: '', targetVersion: cleanTarget };
  if (cleanTarget && compareSemverSafe(cleanTarget, hostVer) > 0) {
    return { allow: false, blockedByHostFirst: true, reason: 'target_newer_than_host', hostVersion: hostVer, targetVersion: cleanTarget };
  }
  if (!cleanTarget && (!cleanCurrent || compareSemverSafe(hostVer, cleanCurrent) <= 0)) {
    return { allow: false, blockedByHostFirst: true, reason: 'target_version_unverified_against_host', hostVersion: hostVer, targetVersion: '' };
  }
  return { allow: true, reason: 'host_healthy_at_target', hostVersion: hostVer, targetVersion: cleanTarget };
}

export function readConfiguredHttpPort(dataDir, env = process.env) {
  try {
    if (dataDir) {
      const cfgPath = path.join(dataDir, 'tunlink.config.json');
      if (fs.existsSync(cfgPath)) {
        const port = Number(JSON.parse(fs.readFileSync(cfgPath, 'utf8'))?.httpPort);
        if (Number.isInteger(port) && port > 0 && port < 65536) return port;
      }
    }
  } catch {}
  const envPort = Number(env?.PORT);
  return Number.isInteger(envPort) && envPort > 0 && envPort < 65536 ? envPort : 48788;
}

export function isValidHomepageHtml(htmlText) {
  const s = String(htmlText || '').trim();
  if (s.length < 80) return false;
  return /<!doctype\s+html|<html[\s>]/i.test(s) && /<body[\s>]|<div[\s>]/i.test(s);
}

export async function probeLocalHomepage({ port = 48788, host = '127.0.0.1', timeoutMs = 5000, fetchImpl = fetch } = {}) {
  const startedAt = Date.now();
  try {
    const res = await fetchImpl(`http://${host}:${port}/`, { signal: AbortSignal.timeout(Math.max(300, timeoutMs)) });
    if (!res || res.status !== 200) return { ok: false, status: res?.status || 0, reason: `HTTP_${res?.status || 0}`, elapsedMs: Date.now() - startedAt };
    const html = await res.text();
    if (!isValidHomepageHtml(html)) return { ok: false, status: 200, reason: 'invalid_or_blank_html', elapsedMs: Date.now() - startedAt };
    return { ok: true, status: 200, bytes: html.length, elapsedMs: Date.now() - startedAt };
  } catch (err) {
    return { ok: false, status: 0, reason: String(err?.message || 'fetch_error').slice(0, 120), elapsedMs: Date.now() - startedAt };
  }
}

export async function probeLocalHealth({ port = 48788, host = '127.0.0.1', timeoutMs = 20_000, intervalMs = 1000, fetchImpl = fetch, shouldAbort = null } = {}) {
  const startedAt = Date.now();
  const deadline = startedAt + Math.max(200, Number(timeoutMs) || 20_000);
  const url = `http://${host}:${port}/api/health`;
  let lastReason = 'unreachable';
  while (Date.now() <= deadline) {
    if (typeof shouldAbort === 'function' && shouldAbort()) return { ok: false, aborted: true, reason: 'aborted', elapsedMs: Date.now() - startedAt };
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(Math.min(3000, Math.max(300, deadline - Date.now() + 200))) });
      if (res && res.status === 200) {
        let data = null;
        try { data = await res.json(); } catch {}
        if (!data || (data.ok !== false && data.safeMode !== true)) return { ok: true, status: 200, data, elapsedMs: Date.now() - startedAt };
        lastReason = data.safeMode ? 'safe_mode' : 'health_ok_false';
      } else {
        lastReason = `HTTP_${res?.status || 0}`;
      }
    } catch (err) {
      lastReason = String(err?.message || 'fetch_error').slice(0, 120);
    }
    if (Date.now() + intervalMs > deadline) break;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return { ok: false, reason: lastReason, elapsedMs: Date.now() - startedAt };
}

export async function verifyPostRestartDualHealth({
  port = 48788, host = '127.0.0.1', expectedVersion = '', timeoutMs = 20_000, intervalMs = 1000, fetchImpl = fetch, shouldAbort = null
} = {}) {
  const startedAt = Date.now();
  const deadline = startedAt + Math.max(200, Number(timeoutMs) || 20_000);
  const cleanExpected = cleanSemver(expectedVersion);
  let lastStage = 'health';
  let lastReason = 'unreachable';
  let lastVersion = '';
  let sawVersionStuck = false;

  while (Date.now() <= deadline) {
    if (typeof shouldAbort === 'function' && shouldAbort()) return { ok: false, aborted: true, stage: 'aborted', reason: 'aborted', elapsedMs: Date.now() - startedAt };
    const rem = Math.max(300, deadline - Date.now() + 200);
    try {
      const hRes = await fetchImpl(`http://${host}:${port}/api/health`, { signal: AbortSignal.timeout(Math.min(3000, rem)) });
      if (hRes && hRes.status === 200) {
        const hData = await hRes.json().catch(() => null);
        if (hData && hData.ok !== false && hData.safeMode !== true) {
          const runningVer = cleanSemver(hData.version);
          lastVersion = runningVer;
          if (cleanExpected && runningVer && compareSemverSafe(runningVer, cleanExpected) < 0) {
            sawVersionStuck = true;
            lastStage = 'version_stuck';
            lastReason = `version_stuck_on_old: expected v${cleanExpected}, got v${runningVer}`;
          } else {
            sawVersionStuck = false;
            const hp = await probeLocalHomepage({ port, host, timeoutMs: Math.min(4000, rem), fetchImpl });
            if (hp.ok) {
              return { ok: true, health: hData, homepage: hp, elapsedMs: Date.now() - startedAt };
            }
            lastStage = 'homepage';
            lastReason = `HOMEPAGE_UNREACHABLE: ${hp.reason}`;
          }
        } else {
          lastStage = 'health';
          lastReason = hData?.safeMode ? 'safe_mode' : 'health_ok_false';
        }
      } else {
        lastStage = 'health';
        lastReason = `HTTP_${hRes?.status || 0}`;
      }
    } catch (err) {
      lastStage = sawVersionStuck ? 'version_stuck' : 'health';
      lastReason = String(err?.message || 'fetch_error').slice(0, 120);
    }
    if (Date.now() + intervalMs > deadline) break;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return { ok: false, stage: lastStage, reason: lastReason, runningVersion: lastVersion, elapsedMs: Date.now() - startedAt };
}
