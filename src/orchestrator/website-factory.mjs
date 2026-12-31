/**
 * 4-Wave Autonomous Website Factory (Layer 2 `orchestrator` domain).
 * Wave 1: Architect Blueprint (`project-blueprint.json`)
 * Wave 2: Parallel Production (Golden Template Code + Media Assets)
 * Wave 3: Isolated Server + Optional Cloudflare Quick Tunnel
 * Wave 4: Hard QA Gate (HTTP 200 all routes + SQLite write/read + 100% assetManifest > 0 bytes)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  REQUIRED_WEBSITE_ROUTES,
  buildWebsiteBlueprint,
  validateWebsiteBlueprint,
  scaffoldGoldenWebsiteProject
} from './website-golden-template.mjs';

const FACTORY_PROMPT_RE = /(?:tạo|làm|xây\s*dựng|thiết\s*kế|build|create)\s+(?:1\s+|một\s+)?(?:website|trang\s*web|web\s*app|cửa\s*hàng\s*online)/i;
const EDIT_ONLY_RE = /^\s*(?:sửa|chỉnh|đổi|cập\s*nhật|fix)\b/i;

const runningFactorySites = new Map();

export function isAutonomousWebsiteFactoryPrompt(prompt = '') {
  const s = String(prompt || '').trim();
  if (!s) return false;
  if (EDIT_ONLY_RE.test(s)) return false;
  return FACTORY_PROMPT_RE.test(s);
}

export function validateAssetManifestFiles(projectDir, assetManifest = []) {
  const missing = [];
  const empty = [];
  const verified = [];
  const required = (Array.isArray(assetManifest) ? assetManifest : []).filter((a) => !a?.optional);

  for (const asset of required) {
    const abs = path.resolve(projectDir, String(asset.relPath || ''));
    if (!abs.startsWith(path.resolve(projectDir) + path.sep) || !fs.existsSync(abs)) {
      missing.push(asset.relPath);
      continue;
    }
    const sz = fs.statSync(abs).size;
    if (sz <= 0) {
      empty.push(asset.relPath);
      continue;
    }
    verified.push({ relPath: asset.relPath, bytes: sz });
  }
  return {
    ok: missing.length === 0 && empty.length === 0 && required.length > 0,
    checkedCount: required.length,
    missing,
    empty,
    verified
  };
}

export async function runWebsiteHardQaGate({ baseUrl = '', projectDir = '', blueprint = {}, fetchFn = fetch } = {}) {
  const failedChecks = [];
  const routeResults = [];
  const pages = Array.isArray(blueprint.pages) && blueprint.pages.length > 0
    ? blueprint.pages
    : REQUIRED_WEBSITE_ROUTES.map((route) => ({ route }));

  for (const pg of pages) {
    const route = pg.route || '/';
    try {
      const r = await fetchFn(`${baseUrl}${route}`, { signal: AbortSignal.timeout(8000) });
      const ok = r.status === 200;
      routeResults.push({ route, status: r.status, ok });
      if (!ok) failedChecks.push(`ROUTE_${route}_HTTP_${r.status}`);
    } catch (err) {
      routeResults.push({ route, status: 0, ok: false, error: err?.message || 'FETCH_ERROR' });
      failedChecks.push(`ROUTE_${route}_ERR`);
    }
  }
  const routesOk = routeResults.length > 0 && routeResults.every((r) => r.ok);

  let sqliteOk = false;
  let sqliteTest = { dbExists: false, dbBytes: 0, writeOk: false, readOk: false };
  try {
    const dbFile = path.join(projectDir, blueprint.database?.path || 'data/app.db');
    sqliteTest.dbExists = fs.existsSync(dbFile);
    sqliteTest.dbBytes = sqliteTest.dbExists ? fs.statSync(dbFile).size : 0;
    const marker = `qa-${Date.now()}`;
    const postRes = await fetchFn(`${baseUrl}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'QA Verifier', phone: marker, email: 'qa@example.com', note: 'hard-qa-gate' }),
      signal: AbortSignal.timeout(8000)
    });
    sqliteTest.writeOk = postRes.status === 201 || postRes.status === 200;
    const getRes = await fetchFn(`${baseUrl}/api/registrations`, { signal: AbortSignal.timeout(8000) });
    const getJson = await getRes.json().catch(() => ({}));
    sqliteTest.readOk = getRes.status === 200 && Array.isArray(getJson.registrations) && getJson.registrations.some((row) => String(row.phone) === marker);
    sqliteOk = sqliteTest.dbExists && sqliteTest.dbBytes > 0 && sqliteTest.writeOk && sqliteTest.readOk;
  } catch (err) {
    sqliteTest.error = err?.message || 'SQLITE_QA_ERROR';
  }
  if (!sqliteOk) failedChecks.push('SQLITE_READ_WRITE_FAILED');

  const assetReport = validateAssetManifestFiles(projectDir, blueprint.assetManifest || []);
  const assetsOk = assetReport.ok;
  if (!assetsOk) {
    if (assetReport.missing.length) failedChecks.push(`MISSING_ASSETS:${assetReport.missing.join(',')}`);
    if (assetReport.empty.length) failedChecks.push(`EMPTY_ASSETS:${assetReport.empty.join(',')}`);
  }

  return {
    ok: routesOk && sqliteOk && assetsOk,
    routesOk,
    sqliteOk,
    assetsOk,
    routeResults,
    sqliteTest,
    assetReport,
    failedChecks
  };
}

function startIsolatedNodeServer(projectDir, { spawnFn = spawn } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawnFn(process.execPath, [path.join(projectDir, 'src', 'server.mjs')], {
      cwd: projectDir,
      env: { ...process.env, PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let resolved = false;
    let stderrBuf = '';
    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        try { proc.kill('SIGTERM'); } catch {}
        reject(new Error('Factory website server start timeout (10s).'));
      }
    }, 10000);
    proc.stdout?.on('data', (chunk) => {
      const m = String(chunk || '').match(/READY_PORT:(\d+)/);
      if (m && !resolved) {
        resolved = true;
        clearTimeout(timer);
        resolve({ proc, port: Number(m[1]) });
      }
    });
    proc.stderr?.on('data', (chunk) => { stderrBuf += String(chunk || ''); });
    proc.on('exit', (code) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        reject(new Error(`Factory website server exited (${code}): ${stderrBuf.slice(0, 300)}`));
      }
    });
  });
}

function tryStartQuickTunnel(port, { spawnFn = spawn, timeoutMs = 12000 } = {}) {
  return new Promise((resolve) => {
    let proc = null;
    let done = false;
    const finish = (url = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ publicUrl: url, tunnelProc: url ? proc : null });
    };
    const timer = setTimeout(() => {
      try { proc?.kill?.('SIGTERM'); } catch {}
      finish('');
    }, timeoutMs);
    try {
      proc = spawnFn('cloudflared', ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'], {
        stdio: ['ignore', 'pipe', 'pipe']
      });
      const scan = (buf) => {
        const m = String(buf || '').match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (m) finish(m[0]);
      };
      proc.stdout?.on('data', scan);
      proc.stderr?.on('data', scan);
      proc.on('error', () => finish(''));
      proc.on('exit', () => finish(''));
    } catch {
      finish('');
    }
  });
}

export async function stopFactoryServer(slug) {
  const rec = runningFactorySites.get(slug);
  if (!rec) return false;
  try { rec.proc?.kill?.('SIGTERM'); } catch {}
  try { rec.tunnelProc?.kill?.('SIGTERM'); } catch {}
  runningFactorySites.delete(slug);
  return true;
}

export function listFactorySites() {
  return Array.from(runningFactorySites.values()).map(({ proc: _p, tunnelProc: _t, ...meta }) => meta);
}

export async function runFourWaveWebsiteFactory({
  prompt = '',
  profileId = 'default',
  workspaceRoot = '',
  slug = '',
  projectName = '',
  callMediaGenFn = null,
  callVisionQaFn = null,
  enableTunnel = true,
  getLanIpFn = null,
  spawnFn = spawn,
  fetchFn = fetch,
  onWaveUpdate = null
} = {}) {
  const emit = (wave, status, detail = '') => {
    try { onWaveUpdate?.({ wave, status, detail }); } catch {}
  };

  if (!workspaceRoot || typeof workspaceRoot !== 'string') {
    return { ok: false, waveFailed: 1, error: 'website-factory error: workspaceRoot is required and must be a valid string path.' };
  }

  // Wave 1: Architect Blueprint
  emit(1, 'running', 'Đang lập Blueprint & assetManifest...');
  let blueprint;
  try {
    blueprint = buildWebsiteBlueprint({ prompt, slug, projectName, profileId });
  } catch (err) {
    return { ok: false, waveFailed: 1, error: `Blueprint generation error: ${err?.message || 'unknown'}` };
  }
  const bpCheck = validateWebsiteBlueprint(blueprint);
  if (!bpCheck.ok) {
    return { ok: false, waveFailed: 1, error: `Blueprint không hợp lệ: ${bpCheck.errors.join('; ')}`, blueprint };
  }
  const projectDir = path.join(path.resolve(workspaceRoot), blueprint.slug);
  try {
    fs.mkdirSync(projectDir, { recursive: true });
  } catch (err) {
    return { ok: false, waveFailed: 1, error: `Failed to create project directory: ${err?.message || 'mkdir_error'}`, blueprint };
  }
  emit(1, 'done', `Blueprint ready: ${blueprint.pages.length} trang, ${blueprint.assetManifest.length} assets`);

  // Wave 2: Parallel Production (Code + Media)
  emit(2, 'running', 'Đang dựng Golden Template & tạo ảnh/video song song...');
  const codeTask = Promise.resolve().then(() => scaffoldGoldenWebsiteProject({ projectDir, blueprint }));
  const mediaResults = [];
  const mediaTask = (async () => {
    if (typeof callMediaGenFn !== 'function') return;
    await Promise.all(blueprint.assetManifest.map(async (asset) => {
      try {
        const out = await callMediaGenFn(asset, { projectDir, blueprint, profileId });
        if (out?.buffer && Buffer.isBuffer(out.buffer) && out.buffer.length > 0) {
          const abs = path.join(projectDir, asset.relPath);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, out.buffer);
          let qaNote = '';
          if (typeof callVisionQaFn === 'function' && asset.kind === 'image') {
            qaNote = await callVisionQaFn({ asset, filePath: abs, buffer: out.buffer }).catch(() => '');
          }
          mediaResults.push({ id: asset.id, relPath: asset.relPath, ok: true, bytes: out.buffer.length, qaNote });
        } else {
          mediaResults.push({ id: asset.id, relPath: asset.relPath, ok: false, optional: Boolean(asset.optional), error: out?.error || 'empty_media' });
        }
      } catch (err) {
        mediaResults.push({ id: asset.id, relPath: asset.relPath, ok: false, optional: Boolean(asset.optional), error: err?.message || 'media_error' });
      }
    }));
  })();
  await Promise.all([codeTask, mediaTask]);
  emit(2, 'done', `Code + ${mediaResults.filter((m) => m.ok).length}/${blueprint.assetManifest.length} media sẵn sàng`);

  // Wave 3: Isolated Server + Cloudflare Quick Tunnel
  emit(3, 'running', 'Đang khởi chạy server cô lập...');
  await stopFactoryServer(blueprint.slug);
  let serverInfo;
  try {
    serverInfo = await startIsolatedNodeServer(projectDir, { spawnFn });
  } catch (err) {
    return { ok: false, waveFailed: 3, error: err?.message || 'Không khởi chạy được server dự án.', blueprint, projectDir };
  }
  const localUrl = `http://127.0.0.1:${serverInfo.port}`;
  const lanIp = typeof getLanIpFn === 'function' ? getLanIpFn() : '';
  const lanUrl = lanIp ? `http://${lanIp}:${serverInfo.port}` : '';
  let publicUrl = '';
  let tunnelProc = null;
  if (enableTunnel) {
    const tun = await tryStartQuickTunnel(serverInfo.port, { spawnFn });
    publicUrl = tun.publicUrl;
    tunnelProc = tun.tunnelProc;
  }
  runningFactorySites.set(blueprint.slug, {
    slug: blueprint.slug,
    projectName: blueprint.projectName,
    profileId,
    projectDir,
    port: serverInfo.port,
    localUrl,
    lanUrl,
    publicUrl,
    proc: serverInfo.proc,
    tunnelProc
  });
  emit(3, 'done', publicUrl ? `Online: ${publicUrl}` : `Online: ${localUrl}`);

  // Wave 4: Hard QA Gate
  emit(4, 'running', 'Đang chạy Hard QA Gate (6 trang + SQLite + assets)...');
  const qa = await runWebsiteHardQaGate({ baseUrl: localUrl, projectDir, blueprint, fetchFn });
  emit(4, qa.ok ? 'done' : 'error', qa.ok ? 'QA Gate 100% PASS' : `QA Failed: ${qa.failedChecks.join(', ')}`);

  return {
    ok: qa.ok,
    qaPassed: qa.ok,
    slug: blueprint.slug,
    projectName: blueprint.projectName,
    profileId,
    projectDir,
    port: serverInfo.port,
    localUrl,
    lanUrl,
    publicUrl,
    studioUrl: `/products/web?projectId=${encodeURIComponent(blueprint.slug)}`,
    blueprint,
    mediaResults,
    qa
  };
}
