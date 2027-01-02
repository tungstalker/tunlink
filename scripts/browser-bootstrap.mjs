#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { detectObscuraBinary } from '../src/browser-engines/obscura-adapter.mjs';
import { detectPlaywrightBackend, DEFAULT_PLAYWRIGHT_PROFILE_DIR } from '../src/browser-engines/playwright-adapter.mjs';
import { getToolsRuntimeDir } from '../src/tool-installer.mjs';

const OBSCURA_RELEASES_API = 'https://api.github.com/repos/h4ckf0r0day/obscura/releases/latest';

function getCheckReport() {
  const obscura = detectObscuraBinary({ probeVersion: true });
  const playwright = detectPlaywrightBackend();
  const profileDir = DEFAULT_PLAYWRIGHT_PROFILE_DIR;
  const profileExists = fs.existsSync(profileDir);
  const capabilities = [];
  if (obscura.available) capabilities.push('browser:obscura');
  if (playwright.available) capabilities.push('browser:playwright');
  return {
    ok: capabilities.length > 0,
    capabilities,
    obscura,
    playwright,
    profileDir,
    profileExists
  };
}

function matchAsset(assets = [], platform = process.platform, arch = process.arch) {
  const platRe = platform === 'win32'
    ? /(windows|win32|pc-windows)/i
    : platform === 'darwin'
      ? /(darwin|macos|apple)/i
      : /linux/i;
  const archRe = arch === 'arm64'
    ? /(aarch64|arm64)/i
    : /(x86_64|amd64|x64)/i;
  const matching = assets.filter((a) => platRe.test(a.name) && archRe.test(a.name) && /\.(tar\.gz|tgz|zip)$/i.test(a.name));
  // Prefer full stealth build (excluding no-render and webgl-preview variants)
  return (
    matching.find((a) => /-stealth\./i.test(a.name) && !/no-render/i.test(a.name) && !/webgl-preview/i.test(a.name)) ||
    matching.find((a) => !/no-render/i.test(a.name) && !/webgl-preview/i.test(a.name)) ||
    matching[0] ||
    null
  );
}

function findFileRecursive(rootDir, targetName) {
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      const hit = findFileRecursive(full, targetName);
      if (hit) return hit;
    } else if (entry.isFile() && entry.name === targetName) {
      return full;
    }
  }
  return '';
}

async function installObscura() {
  const toolsDir = getToolsRuntimeDir();
  const binDir = path.join(toolsDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const ext = process.platform === 'win32' ? '.exe' : '';

  let rel;
  try {
    const res = await fetch(OBSCURA_RELEASES_API, {
      headers: { 'User-Agent': 'TunLink-Browser-Bootstrap' },
      signal: AbortSignal.timeout(15_000)
    });
    if (!res.ok) {
      throw new Error(`GitHub API returned HTTP ${res.status}`);
    }
    rel = await res.json();
  } catch (err) {
    return {
      ok: false,
      error: `Failed to fetch Obscura release metadata: ${err?.message || String(err)}. Fallback: cargo install --git https://github.com/h4ckf0r0day/obscura`
    };
  }

  const asset = matchAsset(rel?.assets || []);
  if (!asset?.browser_download_url) {
    return {
      ok: false,
      error: `No prebuilt Obscura archive found for ${process.platform}/${process.arch} in release ${rel?.tag_name || 'latest'}. Fallback: cargo install --git https://github.com/h4ckf0r0day/obscura`
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-obscura-'));
  try {
    const archivePath = path.join(tmpDir, asset.name);
    const dl = await fetch(asset.browser_download_url, {
      headers: { 'User-Agent': 'TunLink-Browser-Bootstrap' },
      signal: AbortSignal.timeout(120_000)
    });
    if (!dl.ok) throw new Error(`Download failed with HTTP ${dl.status}`);
    const buf = Buffer.from(await dl.arrayBuffer());
    fs.writeFileSync(archivePath, buf);

    if (/\.zip$/i.test(asset.name)) {
      const cmd = process.platform === 'win32' ? 'powershell' : 'unzip';
      const args = process.platform === 'win32'
        ? ['-NoProfile', '-Command', `Expand-Archive -Path '${archivePath}' -DestinationPath '${tmpDir}' -Force`]
        : ['-qo', archivePath, '-d', tmpDir];
      const extRes = spawnSync(cmd, args, { encoding: 'utf8' });
      if (extRes.status !== 0) throw new Error(extRes.stderr || 'Failed to unzip Obscura archive');
    } else {
      const extRes = spawnSync('tar', ['-xzf', archivePath, '-C', tmpDir], { encoding: 'utf8' });
      if (extRes.status !== 0) throw new Error(extRes.stderr || 'Failed to extract Obscura tarball');
    }

    const binName = `obscura${ext}`;
    const workerName = `obscura-worker${ext}`;
    const foundBin = findFileRecursive(tmpDir, binName);
    const foundWorker = findFileRecursive(tmpDir, workerName);
    if (!foundBin) throw new Error(`Archive did not contain ${binName}`);

    const destBin = path.join(binDir, binName);
    fs.copyFileSync(foundBin, destBin);
    if (process.platform !== 'win32') fs.chmodSync(destBin, 0o755);

    let destWorker = '';
    if (foundWorker) {
      destWorker = path.join(binDir, workerName);
      fs.copyFileSync(foundWorker, destWorker);
      if (process.platform !== 'win32') fs.chmodSync(destWorker, 0o755);
    }

    return {
      ok: true,
      release: rel?.tag_name || '',
      binPath: destBin,
      workerPath: destWorker,
      workerFound: Boolean(destWorker)
    };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

async function installPlaywright() {
  const toolsDir = getToolsRuntimeDir();
  const venvDir = path.join(toolsDir, 'venv');
  const browsersDir = path.join(toolsDir, 'playwright-browsers');
  fs.mkdirSync(browsersDir, { recursive: true });
  fs.mkdirSync(DEFAULT_PLAYWRIGHT_PROFILE_DIR, { recursive: true, mode: 0o700 });

  const pyExe = process.platform === 'win32'
    ? path.join(venvDir, 'Scripts', 'python.exe')
    : path.join(venvDir, 'bin', 'python');
  const pwExe = process.platform === 'win32'
    ? path.join(venvDir, 'Scripts', 'playwright.exe')
    : path.join(venvDir, 'bin', 'playwright');

  const env = { ...process.env, TUNLINK_TOOLS_DIR: toolsDir, PLAYWRIGHT_BROWSERS_PATH: browsersDir };

  if (!fs.existsSync(pyExe)) {
    const sysPy = process.platform === 'win32' ? 'python' : 'python3';
    const venvRes = spawnSync(sysPy, ['-m', 'venv', venvDir], { stdio: 'inherit', env });
    if (venvRes.status !== 0) {
      return { ok: false, error: 'Failed to create Python venv for Playwright.' };
    }
  }

  const pipRes = spawnSync(pyExe, ['-m', 'pip', 'install', '--upgrade', 'playwright'], { stdio: 'inherit', env });
  if (pipRes.status !== 0) {
    return { ok: false, error: 'Failed to install playwright via pip.' };
  }

  const crRes = spawnSync(pwExe, ['install', 'chromium'], { stdio: 'inherit', env });
  if (crRes.status !== 0) {
    return { ok: false, error: 'Failed to install Playwright Chromium binary.' };
  }

  return { ok: true, pythonPath: pyExe, browsersDir, profileDir: DEFAULT_PLAYWRIGHT_PROFILE_DIR };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const installAll = args.has('--install-all');
  const doObscura = installAll || args.has('--install-obscura');
  const doPlaywright = installAll || args.has('--install-playwright');

  if (!doObscura && !doPlaywright) {
    console.log(JSON.stringify(getCheckReport(), null, 2));
    return;
  }

const out = {};
try {
  if (doObscura) out.obscura = await installObscura();
  if (doPlaywright) out.playwright = await installPlaywright();
} catch (err) {
  console.error(`Error during installation: ${err.message}`);
  process.exitCode = 1;
  return;
}
out.status = getCheckReport();
console.log(JSON.stringify(out, null, 2));
const allOk = (!doObscura || out.obscura?.ok) && (!doPlaywright || out.playwright?.ok);
if (!allOk) process.exitCode = 1;
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
  process.exit(1);
});
