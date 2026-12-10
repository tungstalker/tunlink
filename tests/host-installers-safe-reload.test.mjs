import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { syncHostInstallersFromGitHub, getHostInstallersCatalog } from '../src/update-mirror.mjs';
import { AutoUpdater } from '../src/updater.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

test('syncHostInstallersFromGitHub mirrors desktop & APK installers with SHA-256 verification and idempotency', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mirror-sync-'));
  const repoDir = path.join(tmpRoot, 'repo');
  const mobileDir = path.join(tmpRoot, 'mobile-dist');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ version: '5.18.52' }), 'utf8');

  const debBuf = Buffer.concat([Buffer.from('!<arch>\n'), crypto.randomBytes(1500)]);
  const tarBuf = Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08]), crypto.randomBytes(1500)]);
  const dmgBuf = Buffer.concat([Buffer.from('koly'), crypto.randomBytes(1500)]);
  const zipBuf = Buffer.concat([Buffer.from('PK\x03\x04'), crypto.randomBytes(1500)]);
  const apkBuf = Buffer.concat([Buffer.from('PK\x03\x04'), crypto.randomBytes(1800)]);

  const files = {
    '/desktop/desktop-version.json': Buffer.from(JSON.stringify({
      version: '5.18.52',
      commit: 'abc1234',
      artifacts: {
        linuxDeb: { file: 'TunLink-Desktop-amd64.deb', sha256: sha256Hex(debBuf), sizeBytes: debBuf.length },
        linuxTar: { file: 'TunLink-Desktop-linux-x86_64.tar.gz', sha256: sha256Hex(tarBuf), sizeBytes: tarBuf.length },
        macosDmg: { file: 'TunLink-Desktop-macos-universal.dmg', sha256: sha256Hex(dmgBuf), sizeBytes: dmgBuf.length },
        macosZip: { file: 'TunLink-Desktop-macos-universal.zip', sha256: sha256Hex(zipBuf), sizeBytes: zipBuf.length }
      }
    })),
    '/desktop/TunLink-Desktop-amd64.deb': debBuf,
    '/desktop/TunLink-Desktop-linux-x86_64.tar.gz': tarBuf,
    '/desktop/TunLink-Desktop-macos-universal.dmg': dmgBuf,
    '/desktop/TunLink-Desktop-macos-universal.zip': zipBuf,
    '/mobile/mobile-version.json': Buffer.from(JSON.stringify({
      versionCode: 44,
      versionName: '0.4.144-rust',
      file: 'tunlink-agent.apk',
      sha256: sha256Hex(apkBuf)
    })),
    '/mobile/tunlink-agent.apk': apkBuf
  };

  let downloadHits = 0;
  const server = http.createServer((req, res) => {
    const body = files[req.url];
    if (!body) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    if (!req.url.endsWith('.json')) downloadHits += 1;
    res.writeHead(200, { 'Content-Type': req.url.endsWith('.json') ? 'application/json' : 'application/octet-stream' });
    res.end(body);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const res1 = await syncHostInstallersFromGitHub({
      repoDir,
      mobileDistDir: mobileDir,
      desktopReleaseBase: `http://127.0.0.1:${port}/desktop`,
      mobileReleaseBase: `http://127.0.0.1:${port}/mobile`,
      force: true
    });
    assert.equal(res1.ok, true, `Expected sync ok, errors: ${JSON.stringify(res1.errors)}`);
    assert.equal(res1.downloaded.length, 5);
    assert.equal(downloadHits, 5);
    assert.equal(fs.existsSync(path.join(repoDir, 'desktop', 'dist', 'TunLink-Desktop-amd64.deb')), true);
    assert.equal(fs.existsSync(path.join(mobileDir, 'tunlink-agent.apk')), true);
    assert.equal(res1.catalog.items.linuxDeb.hostAvailable, true);
    assert.equal(res1.catalog.items.macosDmg.hostAvailable, true);
    assert.equal(res1.catalog.items.androidApk.hostAvailable, true);

    // Second run with identical SHA-256 should skip all binary downloads
    const res2 = await syncHostInstallersFromGitHub({
      repoDir,
      mobileDistDir: mobileDir,
      desktopReleaseBase: `http://127.0.0.1:${port}/desktop`,
      mobileReleaseBase: `http://127.0.0.1:${port}/mobile`,
      force: true
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.downloaded.length, 0);
    assert.equal(res2.skipped.length, 5);
    assert.equal(downloadHits, 5);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Server exposes /api/health bootId, /api/download/installers, Host vs ?source=github downloads', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-host-dl-srv-'));
  const port = 49610 + Math.floor(Math.random() * 200);
  const discPort = port + 1;

  fs.writeFileSync(
    path.join(tmpDir, 'tunlink.config.json'),
    JSON.stringify({
      nodeId: 'node-host-dl-test',
      nodeName: 'Host-DL-Test',
      defaultNodeName: 'Host-DL-Test',
      pairPassword: '123-456',
      controlPin: '123-456',
      controlAclInitialized: true,
      controlAllowedPeers: {},
      httpPort: port,
      discoveryPort: discPort,
      autoUpdate: false,
      autoPush: false,
      enableLanBroadcast: false,
      trustedPeers: {},
      blockedPeers: [],
      manualPeers: [],
      projects: []
    }, null, 2),
    'utf8'
  );

  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'src', 'server.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      TUNLINK_DATA_DIR: tmpDir,
      TUNLINK_PORT: String(port),
      TUNLINK_DISCOVERY_PORT: String(discPort),
      TUNLINK_DISABLE_AUTOUPDATE: '1',
      TUNLINK_DISABLE_INSTALLER_SYNC: '1',
      TUNLINK_DISABLE_APK_SYNC: '1'
    },
    stdio: 'ignore'
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    let health = null;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${baseUrl}/api/health`);
        if (r.ok) {
          health = await r.json();
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(health && health.status === 'ok', 'Server /api/health must return ok');
    assert.ok(typeof health.bootId === 'string' && health.bootId.length >= 8, 'health.bootId must be present');
    assert.ok(typeof health.startedAt === 'string' && health.startedAt.length > 0, 'health.startedAt must be present');
    assert.equal(typeof health.updaterStatus, 'string');

    const instRes = await fetch(`${baseUrl}/api/download/installers`);
    assert.equal(instRes.status, 200);
    const inst = await instRes.json();
    assert.equal(inst.ok, true);
    assert.ok(inst.items?.windowsSetup && inst.items?.linuxDeb && inst.items?.macosDmg && inst.items?.androidApk);
    assert.equal(inst.items.windowsSetup.hostAvailable, true);
    assert.match(inst.items.linuxDeb.githubUrl, /desktop-latest\/TunLink-Desktop-amd64\.deb$/);

    const guardRes = await fetch(`${baseUrl}/update-reload-guard.js`);
    assert.equal(guardRes.status, 200);
    assert.match(await guardRes.text(), /TunLinkSafeReload/);

    const winHost = await fetch(`${baseUrl}/download/windows`, { method: 'HEAD', redirect: 'manual' });
    assert.equal(winHost.status, 200);
    assert.equal(winHost.headers.get('x-tunlink-source'), 'host');

    const winGh = await fetch(`${baseUrl}/download/windows?source=github`, { method: 'HEAD', redirect: 'manual' });
    assert.equal(winGh.status, 302);
    assert.equal(winGh.headers.get('x-tunlink-source'), 'github');
    assert.match(winGh.headers.get('location') || '', /raw\.githubusercontent\.com\/tungstalker\/tunlink\/main/);

    const debGh = await fetch(`${baseUrl}/download/linux-deb?source=github`, { method: 'HEAD', redirect: 'manual' });
    assert.equal(debGh.status, 302);
    assert.equal(debGh.headers.get('x-tunlink-source'), 'github');
    assert.match(debGh.headers.get('location') || '', /desktop-latest\/TunLink-Desktop-amd64\.deb$/);

    const dlPage = await fetch(`${baseUrl}/download`);
    assert.equal(dlPage.status, 200);
    const html = await dlPage.text();
    assert.match(html, /\/download\/linux-deb\?source=github/);
    assert.match(html, /\/download\/macos-dmg\?source=github/);
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 250));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AutoUpdater respects updateSourcePreference ("github" skips host mirror)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-upd-pref-'));
  const repoDir = path.join(tmpDir, 'repo');
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ version: '5.18.52' }), 'utf8');

  let hostConsulted = false;
  const cfg = { autoUpdate: true, updateSourcePreference: 'github' };
  const updater = new AutoUpdater({
    getConfig: () => cfg,
    isBusy: () => false,
    repoDir,
    dataDir,
    getHostUpdateSource: async () => {
      hostConsulted = true;
      return {
        nodeId: 'node-hub',
        nodeName: 'Hub',
        fetch: async () => new Response(JSON.stringify({ available: true, commitSha: 'deadbeef' }), { status: 200 })
      };
    },
    findGit: async () => null
  });

  // Override remote meta fetch to avoid external network
  updater._fetchRemoteNonGitMeta = async () => ({ remoteVersion: '5.18.52', remoteSha: '' });
  await updater.checkForUpdates();
  assert.equal(hostConsulted, false, 'Host mirror must be skipped when updateSourcePreference is "github"');
  assert.equal(updater.getState().updateSourcePreference, 'github');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('public/update-reload-guard.js waits >= 5s and survives 502 Cloudflare errors before reloading', async () => {
  const guardCode = fs.readFileSync(path.join(ROOT_DIR, 'public', 'update-reload-guard.js'), 'utf8');
  const fakeWindow = {
    location: { reload: () => {} },
    fetch: async () => ({ ok: false, status: 502 })
  };
  const fakeDocument = {
    hidden: false,
    readyState: 'complete',
    head: { appendChild: () => {} },
    body: { appendChild: () => {} },
    getElementById: () => null,
    createElement: () => ({
      id: '',
      textContent: '',
      setAttribute: () => {},
      querySelector: () => ({ addEventListener: () => {}, textContent: '', classList: { toggle: () => {} } }),
      remove: () => {}
    }),
    addEventListener: () => {}
  };
  const ctx = vm.createContext({
    window: fakeWindow,
    document: fakeDocument,
    sessionStorage: { getItem: () => '', setItem: () => {} },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    AbortController,
    Date,
    Math,
    Number,
    String,
    Boolean
  });
  ctx.window.window = ctx.window;
  vm.runInContext(guardCode, ctx);

  let probeCount = 0;
  let reloadedInfo = null;
  const mockFetch = async () => {
    probeCount += 1;
    // First 2 probes simulate Cloudflare 502/522 error HTML; next probes return healthy TunLink JSON
    if (probeCount <= 2) {
      return {
        ok: false,
        status: 502,
        headers: { get: () => 'text/html' },
        json: async () => { throw new Error('HTML'); }
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json; charset=utf-8' },
      json: async () => ({
        app: 'TunLink',
        status: 'ok',
        version: '5.18.52',
        bootId: 'newboot123',
        updaterStatus: 'idle'
      })
    };
  };

  const t0 = Date.now();
  const res = await fakeWindow.TunLinkSafeReload.beginUpdateReload({
    minDelayMs: 5000,
    pollMs: 800,
    expectedBootChange: false,
    fetchImpl: mockFetch,
    onReload: (info) => { reloadedInfo = info; }
  });
  const elapsed = Date.now() - t0;
  assert.equal(res.reloaded, true);
  assert.ok(reloadedInfo && reloadedInfo.version === '5.18.52');
  assert.ok(elapsed >= 4900, `Expected >= ~5s graceful delay before reload, got ${elapsed}ms`);
  assert.ok(probeCount >= 4, `Expected >= 4 probes (2 failed + 2 healthy), got ${probeCount}`);
});
