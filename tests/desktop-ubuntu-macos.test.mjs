import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  ownSwarmId,
  ensureSwarmState,
  addMemberSwarm,
  setActiveSwarm,
  autoSelectJoinedSwarmIfOwnEmpty,
  listSwarmViews,
  getSwarmMemberIds
} from '../src/swarm-membership.mjs';
import {
  buildAdminBootstrapCommand,
  detectAdminPrivileged,
  SUDOERS_DROPIN_PATH
} from '../src/admin-privilege.mjs';
import http from 'node:http';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function hasGtkRuntime() {
  try {
    execFileSync('python3', [
      '-c',
      'import gi; gi.require_version("Gdk","3.0"); gi.require_version("Gtk","3.0"); gi.require_version("WebKit2","4.1"); from gi.repository import Gdk, Gtk, WebKit2; assert Gdk._version == "3.0"'
    ], { cwd: ROOT_DIR, stdio: 'pipe', timeout: 20000 });
    return true;
  } catch {
    return false;
  }
}

test('Ubuntu desktop runtime syntax and --self-test verification', (t) => {
  const pyPath = path.join(ROOT_DIR, 'desktop', 'linux', 'tunlink-desktop-gtk.py');
  const wrapperPath = path.join(ROOT_DIR, 'desktop', 'linux', 'tunlink-desktop');

  execFileSync('python3', ['-m', 'py_compile', pyPath], { cwd: ROOT_DIR, stdio: 'pipe' });

  const pySrc = fs.readFileSync(pyPath, 'utf8');
  const reqGdkIdx = pySrc.indexOf('gi.require_version("Gdk", "3.0")');
  const importGiIdx = pySrc.indexOf('from gi.repository import Gdk');
  assert.ok(reqGdkIdx !== -1, 'tunlink-desktop-gtk.py must call gi.require_version("Gdk", "3.0")');
  assert.ok(importGiIdx > reqGdkIdx, 'gi.require_version("Gdk", "3.0") must precede Gdk import');
  assert.match(pySrc, /GLib\.set_prgname\(["']tunlink["']\)/);
  assert.match(pySrc, /GLib\.set_application_name\(["']TunLink["']\)/);
  assert.match(pySrc, /Gdk\.set_program_class\(["']tunlink-desktop["']\)/);
  assert.match(pySrc, /Gtk\.Window\.set_default_icon_name\(["']tunlink["']\)/);

  const wrapperSrc = fs.readFileSync(wrapperPath, 'utf8');
  assert.match(wrapperSrc, /exec -a tunlink/);

  if (!hasGtkRuntime()) {
    // Headless CI boxes and containers often lack python3-gi. The source checks above still
    // run; only the live GTK/WebKit self-test needs the runtime.
    t.diagnostic('Bỏ qua self-test GTK/WebKit2: python3-gi chưa được cài trên máy này.');
    return;
  }

  const pyOut = execFileSync('python3', [pyPath, '--self-test'], {
    cwd: ROOT_DIR,
    encoding: 'utf8'
  });
  assert.match(pyOut, /TunLink Desktop v\d+\.\d+\.\d+/);
  assert.match(pyOut, /AppDir:\s+\S+/);
  assert.match(pyOut, /LocalHealth\(48788\):\s+(true|false)/);

  const wrapOut = execFileSync(wrapperPath, ['--self-test'], {
    cwd: ROOT_DIR,
    encoding: 'utf8'
  });
  assert.match(wrapOut, /TunLink Desktop v\d+\.\d+\.\d+/);
  assert.match(wrapOut, /AppDir:\s+\S+/);
});

test('All Ubuntu & macOS shell scripts pass bash -n syntax check', () => {
  const scripts = [
    'setup-ubuntu.sh',
    'install-macos.sh',
    'setup-macos.sh',
    'uninstall-macos.sh',
    'uninstall-tunlink.sh',
    path.join('desktop', 'linux', 'install-ubuntu-app.sh'),
    path.join('desktop', 'linux', 'tunlink-desktop'),
    path.join('desktop', 'build-linux.sh'),
    path.join('desktop', 'build-macos.sh')
  ];
  for (const rel of scripts) {
    const abs = path.join(ROOT_DIR, rel);
    assert.ok(fs.existsSync(abs), `${rel} should exist`);
    execFileSync('bash', ['-n', abs], { cwd: ROOT_DIR, stdio: 'pipe' });
  }
});

test('All-in-one install-macos.sh, setup-macos.sh, updater, admin-privilege, and Safari downloads', async () => {
  const installMac = fs.readFileSync(path.join(ROOT_DIR, 'install-macos.sh'), 'utf8');
  assert.match(installMac, /sudo -v <\/dev\/tty/);
  assert.match(installMac, /SUDO_KEEPALIVE_PID/);
  assert.match(installMac, /nodejs\.org\/dist\/latest-v20\.x/);
  assert.match(installMac, /ditto -x -k/);
  assert.match(installMac, /fetch --depth 1 origin main/);
  assert.match(installMac, /reset --hard FETCH_HEAD/);
  assert.match(installMac, /bash setup-macos\.sh/);

  const setupMac = fs.readFileSync(path.join(ROOT_DIR, 'setup-macos.sh'), 'utf8');
  assert.match(setupMac, /nodejs\.org\/dist\/latest-v20\.x/);
  assert.doesNotMatch(setupMac, /Máy chưa có Node\.js 18\+/);
  assert.match(setupMac, /com\.tunlink\.server\.plist/);
  assert.match(setupMac, /\/etc\/sudoers\.d\/tunlink-swarm/);
  assert.match(setupMac, /visudo -cf/);
  assert.match(setupMac, /com\.tunlink\.agent\.plist/);
  assert.match(setupMac, /launchctl bootstrap/);
  assert.match(setupMac, /api\/health/);
  assert.match(setupMac, /open -a "\$TARGET_APP"/);

  const updaterSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'updater.mjs'), 'utf8');
  assert.match(updaterSrc, /\/opt\/homebrew\/bin\/git/);
  assert.match(updaterSrc, /\/usr\/local\/bin\/git/);
  assert.match(updaterSrc, /\/Library\/Developer\/CommandLineTools\/usr\/bin\/git/);
  assert.match(updaterSrc, /'install-macos\.sh'/);

  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /isSafariBrowser/);
  assert.match(appJs, /window\.location\.href = parsedUrl\.href;/);
  assert.match(appJs, /\/download\/source-zip/);
  assert.doesNotMatch(appJs, /\/download\/macos-dmg\?source=github"[^>]*target="_blank"/);

  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.doesNotMatch(indexHtml, /\/download\/macos-dmg\?source=github"[^>]*target="_blank"/);

  assert.doesNotMatch(
    buildAdminBootstrapCommand({ platform: 'darwin', appDir: '/Users/demo/TunLink' }),
    /^sudo\s+/
  );
  const macAdmin = await detectAdminPrivileged({
    platform: 'darwin',
    username: 'demo-mac',
    uid: 501,
    force: true,
    fsMod: { existsSync: (p) => p === SUDOERS_DROPIN_PATH },
    execFileFn: async () => ({ stdout: '', stderr: '' })
  });
  assert.equal(macAdmin.admin_privileged, true);
  assert.equal(macAdmin.sudoersInstalled, true);
  assert.equal(macAdmin.method, 'sudoers-nopasswd');
});

test('macOS bundle template, Swift fallback, Rust cross-platform & CI workflow integrity', () => {
  const plist = fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'macos', 'Info.plist.template'), 'utf8');
  assert.match(plist, /<key>NSAppTransportSecurity<\/key>/);
  assert.match(plist, /<key>NSAllowsArbitraryLoads<\/key>/);
  assert.match(plist, /<key>NSAllowsLocalNetworking<\/key>/);
  assert.match(plist, /com\.tunlink\.desktop/);
  assert.match(plist, /__APP_VERSION__/);

  const swift = fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'macos', 'TunLinkApp.swift'), 'utf8');
  assert.match(swift, /window\.__TUNLINK_DESKTOP__/);
  assert.match(swift, /platform:\s*"macos"/);
  assert.match(swift, /WKURLSchemeHandler/);
  assert.match(swift, /NSStatusBar/);

  const rustMain = fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'src-tauri', 'src', 'main.rs'), 'utf8');
  assert.match(rustMain, /build_gtk/);
  assert.match(rustMain, /default_vbox/);
  assert.match(rustMain, /init_for_nsapp/);
  assert.match(rustMain, /Event::Reopen/);
  assert.match(rustMain, /ensure_single_instance_unix/);
  assert.match(rustMain, /UserEvent::ShowWindow/);

  const workflow = fs.readFileSync(path.join(ROOT_DIR, '.github', 'workflows', 'build-desktop-apps.yml'), 'utf8');
  assert.match(workflow, /build-linux:/);
  assert.match(workflow, /build-macos:/);
  assert.match(workflow, /desktop-latest/);
  assert.match(workflow, /TunLink-Desktop-amd64\.deb/);
  assert.match(workflow, /TunLink-Desktop-macos-universal\.dmg/);
});

test('Server /download routes expose Ubuntu & macOS desktop app installers', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-desktop-dl-'));
  const port = 49720 + Math.floor(Math.random() * 200);
  const discPort = port + 1;

  fs.writeFileSync(
    path.join(tmpDir, 'tunlink.config.json'),
    JSON.stringify({
      nodeId: 'node-desktop-dl',
      nodeName: 'Desktop-DL',
      defaultNodeName: 'Desktop-DL',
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
      TUNLINK_DISCOVERY_PORT: String(discPort)
    },
    stdio: 'ignore'
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${baseUrl}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'Isolated server should start');

    const dlPage = await fetch(`${baseUrl}/download`);
    assert.equal(dlPage.status, 200);
    const html = await dlPage.text();
    assert.match(html, /\/download\/linux-deb/);
    assert.match(html, /\/download\/macos-dmg/);
    assert.match(html, /\/download\/macos/);
    assert.match(html, /setup-macos\.sh/);
    assert.match(html, /isSafari/);
    assert.doesNotMatch(html, /\/download\/macos-dmg\?source=github"[^>]*target="_blank"/);

    const macScriptRes = await fetch(`${baseUrl}/download/macos`);
    assert.equal(macScriptRes.status, 200);
    const macScript = await macScriptRes.text();
    assert.ok(macScript.startsWith('#!/usr/bin/env bash'));
    assert.match(macScript, /bash setup-macos\.sh/);
    assert.ok(macScript.includes(`TUNLINK_BOOTSTRAP_HOST="\${TUNLINK_BOOTSTRAP_HOST:-${baseUrl}}"`));

    const setupMacRes = await fetch(`${baseUrl}/download/setup-macos.sh`);
    assert.equal(setupMacRes.status, 200);
    assert.match(await setupMacRes.text(), /com\.tunlink\.server\.plist/);

    const uninstallMacRes = await fetch(`${baseUrl}/download/uninstall-macos.sh`);
    assert.equal(uninstallMacRes.status, 200);
    assert.match(await uninstallMacRes.text(), /TunLink\.app/);

    const debRes = await fetch(`${baseUrl}/download/linux-deb`, { redirect: 'manual' });
    assert.ok(debRes.status === 200 || debRes.status === 302, `/download/linux-deb returned ${debRes.status}`);
    if (debRes.status === 302) {
      assert.match(debRes.headers.get('location') || '', /TunLink-Desktop-amd64\.deb$/);
    }

    const dmgRes = await fetch(`${baseUrl}/download/macos-dmg`, { redirect: 'manual' });
    assert.ok(dmgRes.status === 200 || dmgRes.status === 302, `/download/macos-dmg returned ${dmgRes.status}`);
    if (dmgRes.status === 200) {
      assert.equal(dmgRes.headers.get('content-type'), 'application/x-apple-diskimage');
      assert.equal(dmgRes.headers.get('cache-control'), 'private, no-cache, must-revalidate');
      assert.equal(dmgRes.headers.get('cdn-cache-control'), 'no-store');
      assert.match(dmgRes.headers.get('content-disposition') || '', /attachment;\s*filename="TunLink-Desktop-macos-universal\.dmg"/);
      assert.equal((dmgRes.headers.get('x-content-type-options') || '').toLowerCase(), 'nosniff');
    } else if (dmgRes.status === 302) {
      assert.match(dmgRes.headers.get('location') || '', /TunLink-Desktop-macos-universal\.dmg$/);
    }
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

test('autoSelectJoinedSwarmIfOwnEmpty switches empty own swarm to member swarm and respects user pin', () => {
  const cfg = {
    nodeId: 'node-worker',
    nodeName: 'Worker-PC',
    trustedPeers: {
      'node-hub': {
        nodeId: 'node-hub',
        nodeName: 'Main-Hub',
        lanUrl: 'http://192.168.1.10:48788',
        pairedAt: '2026-01-01T00:00:00.000Z',
        swarmIds: []
      }
    }
  };
  addMemberSwarm(cfg, { hubNodeId: 'node-hub', hubNodeName: 'Main-Hub' });
  ensureSwarmState(cfg);
  cfg.swarms['swarm-node-hub'].knownPeers = { 'node-p1': { nodeId: 'node-p1' }, 'node-p2': { nodeId: 'node-p2' } };

  assert.equal(cfg.activeSwarmId, ownSwarmId(cfg));
  const res = autoSelectJoinedSwarmIfOwnEmpty(cfg);
  assert.equal(res.switched, true);
  assert.equal(res.swarmId, 'swarm-node-hub');
  assert.equal(cfg.activeSwarmId, 'swarm-node-hub');

  // User explicitly pins back to own swarm -> auto-select must respect user choice
  setActiveSwarm(cfg, ownSwarmId(cfg), { userInitiated: true });
  assert.equal(cfg.activeSwarmUserPinned, true);
  const res2 = autoSelectJoinedSwarmIfOwnEmpty(cfg);
  assert.equal(res2.switched, false);
  assert.equal(cfg.activeSwarmId, ownSwarmId(cfg));
});

test('Desktop runtimes & AutoUpdater include Auto-Hub discovery and self-update auto-relaunch', () => {
  const pySrc = fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'linux', 'tunlink-desktop-gtk.py'), 'utf8');
  assert.match(pySrc, /discover_auto_hubs/);
  assert.match(pySrc, /self_update_watcher_loop/);
  assert.match(pySrc, /--wait-relaunch/);
  assert.match(pySrc, /recommendedHubUrl/);

  const rustSrc = fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'src-tauri', 'src', 'main.rs'), 'utf8');
  assert.match(rustSrc, /discover_auto_hubs/);
  assert.match(rustSrc, /recommended_hub_url/);
  assert.match(rustSrc, /start_self_update_watcher/);
  assert.match(rustSrc, /is_local_host_active/);
  assert.match(rustSrc, /expected_node_id/);

  const swiftSrc = fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'macos', 'TunLinkApp.swift'), 'utf8');
  assert.match(swiftSrc, /discoverAutoHubs/);
  assert.match(swiftSrc, /startSelfUpdateWatcher/);
  assert.match(swiftSrc, /--wait-relaunch/);
  assert.match(swiftSrc, /recommendedHubUrl/);
  assert.match(swiftSrc, /isLocalHostActive/);
  assert.match(swiftSrc, /expectedNodeId/);

  const uiHtml = fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'ui', 'index.html'), 'utf8');
  assert.match(uiHtml, /tunlink_desktop_hub_mode_v1/);
  assert.match(uiHtml, /auto-hub-wrap/);
  assert.match(uiHtml, /recommendedHubUrl/);

  const updaterSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'updater.mjs'), 'utf8');
  assert.match(updaterSrc, /_syncDesktopAppAfterUpdate/);
  assert.match(updaterSrc, /compareSemver\(diskVer,\s*runningVer\)\s*>\s*0/);
});

test('discover_auto_hubs on active Swarm Host never hijacks Desktop App to a member worker', async () => {
  const pyPath = path.join(ROOT_DIR, 'desktop', 'linux', 'tunlink-desktop-gtk.py');
  const tmpHostDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-host-autohub-'));
  fs.mkdirSync(path.join(tmpHostDir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(tmpHostDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(tmpHostDir, 'src', 'launcher.mjs'), '// stub\n', 'utf8');

  // Spin up a healthy member peer server to verify Host ignores it when own Swarm is active
  const workerSrv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ app: 'TunLink', status: 'ok', nodeId: 'node-worker-hub' }));
  });
  await new Promise((resolve) => workerSrv.listen(0, '127.0.0.1', resolve));
  const workerPort = workerSrv.address().port;

  try {
    fs.writeFileSync(
      path.join(tmpHostDir, 'data', 'tunlink.config.json'),
      JSON.stringify({
        nodeId: 'node-real-host',
        nodeName: 'Real-Host',
        activeSwarmId: 'swarm-node-real-host',
        slotAuthority: true,
        publicUrl: 'https://example.trycloudflare.com',
        swarms: {
          'swarm-node-real-host': {
            swarmId: 'swarm-node-real-host',
            role: 'owner',
            hubNodeId: 'node-real-host'
          },
          'swarm-node-worker-hub': {
            swarmId: 'swarm-node-worker-hub',
            role: 'member',
            hubNodeId: 'node-worker-hub',
            hubNodeName: 'Worker-Hub'
          }
        },
        trustedPeers: {
          'node-worker-hub': {
            nodeId: 'node-worker-hub',
            nodeName: 'Worker-Hub',
            lanUrl: `http://127.0.0.1:${workerPort}`,
            swarmIds: ['swarm-node-real-host', 'swarm-node-worker-hub']
          }
        }
      }, null, 2),
      'utf8'
    );

    const out = execFileSync('python3', [pyPath, '--self-test', '--app-dir', tmpHostDir], {
      cwd: ROOT_DIR,
      encoding: 'utf8'
    });
    assert.match(out, /RecommendedHub:\s*none/);
  } finally {
    await new Promise((resolve) => workerSrv.close(resolve));
    fs.rmSync(tmpHostDir, { recursive: true, force: true });
  }
});

test('listSwarmViews counts Hub-synced knownPeers siblings while preserving getSwarmMemberIds isolation', () => {
  const cfg = {
    nodeId: 'node-member',
    nodeName: 'Member-PC',
    activeSwarmId: 'swarm-node-hub',
    swarms: {
      'swarm-node-member': {
        swarmId: 'swarm-node-member',
        hubNodeId: 'node-member',
        role: 'owner',
        nodeSlots: { '1': 'node-member' }
      },
      'swarm-node-hub': {
        swarmId: 'swarm-node-hub',
        hubNodeId: 'node-hub',
        hubNodeName: 'Main-Hub',
        role: 'member',
        nodeSlots: { '1': 'node-hub', '2': 'node-member', '3': 'node-sib-1', '4': 'node-sib-2' },
        knownPeers: {
          'node-sib-1': { nodeId: 'node-sib-1', nodeName: 'Sibling-1', platform: 'linux', online: true },
          'node-sib-2': { nodeId: 'node-sib-2', nodeName: 'Sibling-2', platform: 'win32', online: false }
        }
      }
    },
    trustedPeers: {
      'node-hub': {
        nodeId: 'node-hub',
        nodeName: 'Main-Hub',
        pairedAt: '2026-01-01T00:00:00.000Z',
        swarmIds: ['swarm-node-hub']
      }
    },
    blockedPeers: []
  };

  // getSwarmMemberIds stays strictly direct-trusted peers
  assert.deepEqual(Array.from(getSwarmMemberIds(cfg, 'swarm-node-hub')).sort(), ['node-hub', 'node-member']);

  // listSwarmViews reflects all 4 cluster machines (3 online, 1 offline) when Hub is online
  const views = listSwarmViews(cfg, [
    { nodeId: 'node-member', nodeName: 'Member-PC', isSelf: true, online: true },
    { nodeId: 'node-hub', nodeName: 'Main-Hub', online: true }
  ]);
  const hubView = views.find((v) => v.swarmId === 'swarm-node-hub');
  assert.ok(hubView);
  assert.equal(hubView.memberCount, 4);
  assert.equal(hubView.onlineCount, 3);
});
