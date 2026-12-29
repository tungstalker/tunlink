import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  VM_CATALOG_SCHEMA_VERSION,
  getEnginesForHostOs,
  getCompatibleTemplatesForEngine,
  resolveOsTemplate
} from '../src/vm-engine-os-catalog.mjs';
import {
  ensureHubStructure,
  acquireHubLock,
  releaseHubLock,
  safeCrossDeviceCopy,
  resolveVmLocations,
  saveVmLocations,
  saveGoldenImageFromDir,
  listGoldenImages,
  getCatalogWithNasStatus
} from '../src/vm-image-hub.mjs';
import {
  buildDockurrCreatePlan,
  allocateVmPorts,
  execInLocalVm,
  saveVmsMeta
} from '../src/vm-manager.mjs';
import {
  VM_AUTH_SCOPES,
  grantPeerControl,
  isPeerScopeAllowed,
  getPeerGrantedScopes,
  isControlProtectedPeerPath
} from '../src/control-acl.mjs';
import {
  TUNLINK_MCP_TOOLS,
  handleTunLinkMcpRpc
} from '../src/studio-products.mjs';

test('catalog: host OS engine filtering and recommended badges', () => {
  assert.equal(VM_CATALOG_SCHEMA_VERSION, 1);
  const linuxEngines = getEnginesForHostOs('linux');
  assert.ok(linuxEngines.some((e) => e.id === 'docker' && e.recommended));
  assert.ok(linuxEngines.some((e) => e.id === 'kvm' && e.recommended));
  assert.ok(linuxEngines.some((e) => e.id === 'quickemu'));
  assert.ok(!linuxEngines.some((e) => e.id === 'hyperv'));

  const winEngines = getEnginesForHostOs('windows');
  assert.ok(winEngines.some((e) => e.id === 'wsl' && e.recommended));
  assert.ok(winEngines.some((e) => e.id === 'hyperv'));
  assert.ok(!winEngines.some((e) => e.id === 'utm'));

  const macEngines = getEnginesForHostOs('macos');
  assert.ok(macEngines.some((e) => e.id === 'utm' && e.recommended));
  assert.ok(macEngines.some((e) => e.id === 'orbstack' && e.recommended));
  assert.ok(!macEngines.some((e) => e.id === 'wsl'));
});

test('catalog: OS matrix filtering and macOS 15/26 metadata', () => {
  const dockerTemplates = getCompatibleTemplatesForEngine('docker', 'x86_64');
  assert.ok(dockerTemplates.some((t) => t.id === 'ubuntu-24.04-ai'));
  assert.ok(dockerTemplates.some((t) => t.id === 'macos-15-sequoia'));
  assert.ok(dockerTemplates.some((t) => t.id === 'macos-26-tahoe'));
  assert.ok(dockerTemplates.some((t) => t.id === 'windows-11'));

  const seq = resolveOsTemplate('macos-15-sequoia');
  assert.equal(seq.artifact.versionEnv, '15');
  assert.match(seq.badge, /Khuyên dùng/i);

  const tahoe = resolveOsTemplate('macos-26-tahoe');
  assert.equal(tahoe.artifact.versionEnv, '26');
  assert.match(tahoe.warning, /Metal/i);

  // Legacy alias support
  assert.equal(resolveOsTemplate('ubuntu-ai').id, 'ubuntu-24.04-ai');
});

test('image hub: directory structure, lock contention, safeCrossDeviceCopy & golden images', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-vm-hub-test-'));
  try {
    const paths = ensureHubStructure(tmp);
    assert.ok(fs.existsSync(paths.manifestsFile));
    assert.ok(fs.existsSync(paths.locksDir));
    assert.ok(fs.existsSync(paths.osImagesDir));
    assert.ok(fs.existsSync(paths.goldenImagesDir));
    assert.ok(fs.existsSync(path.join(paths.installersDir, 'linux')));
    assert.ok(fs.existsSync(path.join(paths.installersDir, 'windows')));
    assert.ok(fs.existsSync(path.join(paths.installersDir, 'macos')));

    // Lock contention
    const l1 = acquireHubLock(tmp, 'macos-15-sequoia', { nodeId: 'node-a' });
    assert.equal(l1.ok, true);
    const l2 = acquireHubLock(tmp, 'macos-15-sequoia', { nodeId: 'node-b' });
    assert.equal(l2.ok, false);
    assert.equal(l2.locked, true);
    releaseHubLock(l1.lockPath);
    const l3 = acquireHubLock(tmp, 'macos-15-sequoia', { nodeId: 'node-b' });
    assert.equal(l3.ok, true);
    releaseHubLock(l3.lockPath);

    // safeCrossDeviceCopy with sha256 verification
    const srcFile = path.join(tmp, 'src.bin');
    const dstFile = path.join(tmp, 'dst.bin');
    fs.writeFileSync(srcFile, 'tunlink-vm-test-payload-123456');
    const cp = await safeCrossDeviceCopy(srcFile, dstFile, { removeSource: false });
    assert.equal(cp.ok, true);
    assert.equal(fs.readFileSync(dstFile, 'utf8'), 'tunlink-vm-test-payload-123456');
    assert.ok(typeof cp.sha256 === 'string' && cp.sha256.length === 64);

    // Golden image save & list
    const gSrc = path.join(tmp, 'golden-src');
    fs.mkdirSync(gSrc, { recursive: true });
    fs.writeFileSync(path.join(gSrc, 'disk.img'), 'golden-data');
    const saved = await saveGoldenImageFromDir({
      hubRoot: tmp,
      goldenId: 'seq-ready',
      sourceDir: gSrc,
      meta: { name: 'Sequoia Ready', templateId: 'macos-15-sequoia', engine: 'docker' }
    });
    assert.equal(saved.ok, true);
    const glist = listGoldenImages(tmp);
    assert.equal(glist.length, 1);
    assert.equal(glist[0].id, 'seq-ready');
    assert.equal(glist[0].exists, true);

    const cat = getCatalogWithNasStatus({ hubRoot: tmp, engineId: 'docker' });
    assert.ok(cat.osTemplates.length > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('image hub: resolveVmLocations ignores remote peer non-local share_path for local rootPath', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-vm-loc-test-'));
  try {
    const resolved = resolveVmLocations({
      config: { nodeId: 'node-local-a' },
      dataDir: tmp,
      nasVolumes: [
        {
          volume_id: 'remote-hdd',
          node_id: 'node-remote-b',
          label: 'Remote HDD',
          status: 'online',
          access_mode: 'rw',
          share_path: '/nonexistent/remote-peer/share',
          free_bytes: 500 * 1024 * 1024 * 1024
        }
      ]
    });
    assert.ok(!resolved.nasHubLocation.rootPath.startsWith('/nonexistent/remote-peer/share'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('image hub: 80% OS disk cap guard blocks saveVmLocations on full OS disk', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-vm-cap-test-'));
  try {
    const fakeFullStatfs = () => ({ bsize: 4096, blocks: 1000, bavail: 100, bfree: 100 }); // 90% used
    const fakeSameDevStat = () => ({ dev: 1 });
    assert.throws(
      () => saveVmLocations({
        runtimeStorageDir: path.join(tmp, 'vms'),
        dataDir: tmp,
        statfsFn: fakeFullStatfs,
        statFn: fakeSameDevStat
      }),
      /80%/
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('vm-manager: buildDockurrCreatePlan for macOS 15/26, Windows 11 & port allocation', async () => {
  const meta = {
    vms: {
      'docker:vm-a': {
        remote: { novncPort: 8006, sshPort: 2222, vncPort: 5900, rdpPort: null }
      }
    }
  };
  const ports = await allocateVmPorts(meta, { novnc: 8006, ssh: 2222, vnc: 5900, rdp: null }, { checkListening: false });
  assert.equal(ports.novncPort, 8007);
  assert.equal(ports.sshPort, 2223);
  assert.equal(ports.vncPort, 5901);

  const plan = buildDockurrCreatePlan({
    name: 'mac-seq-1',
    template: 'macos-15-sequoia',
    cpus: 6,
    ramGb: '12GB',
    diskGb: '80GB',
    resolution: '1600x900',
    storagePath: '/mnt/data/mac-seq-1/storage',
    ports,
    kvmAvailable: true
  });
  assert.equal(plan.image, 'dockurr/macos');
  assert.equal(plan.env.VERSION, '15');
  assert.equal(plan.env.CPU_CORES, '6');
  assert.equal(plan.env.RAM_SIZE, '12G');
  assert.equal(plan.env.DISK_SIZE, '80G');
  assert.equal(plan.env.WIDTH, '1600');
  assert.equal(plan.env.HEIGHT, '900');
  assert.equal(plan.resolution, '1600x900');
  assert.ok(plan.dockerArgs.includes('-e'));
  assert.ok(plan.dockerArgs.includes('WIDTH=1600'));
  assert.ok(plan.dockerArgs.includes('HEIGHT=900'));
  assert.ok(plan.dockerArgs.includes('--device=/dev/kvm'));
  assert.ok(plan.dockerArgs.includes(`${ports.novncPort}:8006`));
  assert.ok(plan.dockerArgs.includes(`${ports.sshPort}:22`));

  // Disk < 32G rejected for macOS & Windows
  assert.throws(
    () => buildDockurrCreatePlan({ name: 'mac-tiny', template: 'macos-15-sequoia', diskGb: 20, kvmAvailable: true }),
    /tối thiểu 32 GB/i
  );
  assert.throws(
    () => buildDockurrCreatePlan({ name: 'win-tiny', template: 'windows-11', diskGb: '16GB', kvmAvailable: true }),
    /tối thiểu 32 GB/i
  );

  // Default resolution 1920x1080 and normalized trailing G
  const tahoePlan = buildDockurrCreatePlan({ name: 'mac-tahoe-1', template: 'macos-26-tahoe', kvmAvailable: true });
  assert.equal(tahoePlan.env.VERSION, '26');
  assert.equal(tahoePlan.env.CPU_CORES, '4');
  assert.equal(tahoePlan.env.RAM_SIZE, '8G');
  assert.equal(tahoePlan.env.DISK_SIZE, '64G');
  assert.equal(tahoePlan.env.WIDTH, '1920');
  assert.equal(tahoePlan.env.HEIGHT, '1080');
  assert.ok(tahoePlan.warnings.some((w) => /Metal/i.test(w)));

  const winPlan = buildDockurrCreatePlan({ name: 'win-11-1', template: 'windows-11', kvmAvailable: true });
  assert.equal(winPlan.image, 'dockurr/windows');
  assert.equal(winPlan.env.VERSION, '11');
  assert.ok(winPlan.dockerArgs.includes('3389:3389'));
});

test('vms.js: remote tab workspace, noVNC scale, crash logs & form guards wired', () => {
  const vmsJs = fs.readFileSync(path.join(process.cwd(), 'public/vms.js'), 'utf8');
  assert.ok(vmsJs.includes('applyTemplateDefaults'), 'missing applyTemplateDefaults');
  assert.ok(vmsJs.includes('vms-workspace-tabs'), 'missing workspace tab bar');
  assert.ok(vmsJs.includes('resize=scale') || vmsJs.includes("u.searchParams.set('resize'"), 'missing noVNC scale query');
  assert.ok(vmsJs.includes('window.open('), 'missing popout window.open');
  assert.ok(vmsJs.includes('requestFullscreen'), 'missing fullscreen toggle');
  assert.ok(vmsJs.includes('containerState'), 'missing container health/logs handling');
  assert.ok(!vmsJs.includes('id="vm-remote-modal"'), 'legacy small popup modal should be removed');
});

test('remote layout & detachable tabs: flex below header, tear-off tabs, context menu & GTK IPC', () => {
  const vmsCss = fs.readFileSync(path.join(process.cwd(), 'public/vms.css'), 'utf8');
  assert.ok(vmsCss.includes('body.tl-vm-remote-active'), 'missing flex viewport lock scope');
  assert.ok(vmsCss.includes('flex-shrink: 0'), 'toolbar must have flex-shrink: 0');
  assert.ok(!vmsCss.includes('height: calc(100vh - 108px)'), 'legacy fixed calc height should be removed');
  assert.ok(vmsCss.includes('.tl-tab-ctx-menu'), 'missing context menu styling');

  const detachJs = fs.readFileSync(path.join(process.cwd(), 'public/detachable-tabs.js'), 'utf8');
  assert.ok(detachJs.includes("new BroadcastChannel(CHANNEL_NAME)") && detachJs.includes('tunlink-tabs-v1'), 'missing BroadcastChannel handshake');
  assert.ok(detachJs.includes('pointerdown') && detachJs.includes('pointermove') && detachJs.includes('pointerup'), 'missing pointer-event drag engine');
  assert.ok(detachJs.includes('tl-tab-drag-shield') && detachJs.includes('tl-tab-drag-ghost'), 'missing iframe drag shield or ghost preview');
  assert.ok(detachJs.includes('tab_dock_commit'), 'missing cross-window dock commit handshake');
  assert.ok(detachJs.includes('openDetachedWindow'), 'missing desktop IPC bridge call');
  assert.ok(detachJs.includes('window.open('), 'missing browser fallback window.open');
  assert.ok(!/setTimeout\([\s\S]{0,160}detachTab\(/.test(detachJs), 'detachTab must be synchronous inside pointerup');
  assert.ok(detachJs.includes('Tách ra cửa sổ riêng'), 'missing detach context menu item');
  assert.ok(detachJs.includes('Đóng tab'), 'missing close context menu item');
  assert.ok(detachJs.includes('ws-top-tab'), 'missing global top tab support');
  assert.ok(detachJs.includes('getLiveTabInfo'), 'detachable-tabs must resolve live tab URL via getLiveTabInfo');
  assert.ok(!detachJs.includes('body.tl-detached-window .left-sidebar { display: none'), 'detached windows must keep left menu sidebar on normal pages');
  assert.ok(detachJs.includes('tl-ws-tabbar') && detachJs.includes('workspace-tabs') && detachJs.includes('custom-sidebar-tabs-wrap') && detachJs.includes('vms-workspace-tabs'), 'missing universal tab containers');

  const topBarJs = fs.readFileSync(path.join(process.cwd(), 'public/workspace-tabs-bar.js'), 'utf8');
  assert.ok(topBarJs.includes('draggable="true"'), 'top bar tabs must be draggable');
  assert.ok(topBarJs.includes('reorderTab'), 'top bar must support reorderTab');
  assert.ok(topBarJs.includes('getLiveTabInfo'), 'top bar must expose getLiveTabInfo');
  assert.ok(topBarJs.includes('tabNode.dataset.wsUrl = cleanPath'), 'syncTabFromIframe must update dataset.wsUrl');
  assert.ok(topBarJs.includes('TunLinkDetachTabs'), 'top bar must bind TunLinkDetachTabs');

  for (const page of ['public/index.html', 'public/chat.html', 'public/hub.html', 'public/products.html', 'public/help.html']) {
    const html = fs.readFileSync(path.join(process.cwd(), page), 'utf8');
    assert.ok(html.includes('/detachable-tabs.js'), `${page} must load /detachable-tabs.js`);
  }

  const gtkPy = fs.readFileSync(path.join(process.cwd(), 'desktop/linux/tunlink-desktop-gtk.py'), 'utf8');
  assert.ok(gtkPy.includes('openDetachedWindow'), 'missing JS bridge openDetachedWindow');
  assert.ok(gtkPy.includes('open_detached_window'), 'missing Python IPC handler open_detached_window');
  assert.ok(gtkPy.includes('spawn_detached_window'), 'missing GTK child window spawner');
});

test('vm-manager: execInLocalVm strictly rejects forAi when allowAiUse is false', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-vm-ai-guard-'));
  try {
    saveVmsMeta({
      vms: {
        'docker:locked-vm': {
          key: 'docker:locked-vm',
          name: 'locked-vm',
          engine: 'docker',
          allowAiUse: false
        }
      }
    }, tmp);
    await assert.rejects(
      () => execInLocalVm({ name: 'locked-vm', engine: 'docker', command: 'echo hi', forAi: true, dataDir: tmp }),
      /tắt quyền cho AI/i
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('control-acl: VM scope hierarchy, legacy compatibility & path guard', () => {
  assert.deepEqual(VM_AUTH_SCOPES, ['vm:view', 'vm:control', 'vm:admin']);
  const cfg = {
    nodeId: 'node-host',
    trustedPeers: {
      'peer-view': { nodeId: 'peer-view', nodeName: 'ViewPeer' },
      'peer-ctrl': { nodeId: 'peer-ctrl', nodeName: 'CtrlPeer' },
      'peer-adm': { nodeId: 'peer-adm', nodeName: 'AdmPeer' },
      'peer-legacy': { nodeId: 'peer-legacy', nodeName: 'LegacyPeer' }
    },
    controlAllowedPeers: {}
  };

  grantPeerControl(cfg, { nodeId: 'peer-view', scopes: ['vm:view'] });
  assert.equal(isPeerScopeAllowed(cfg, 'peer-view', 'vm:view'), true);
  assert.equal(isPeerScopeAllowed(cfg, 'peer-view', 'vm:control'), false);
  assert.equal(isPeerScopeAllowed(cfg, 'peer-view', 'vm:admin'), false);

  grantPeerControl(cfg, { nodeId: 'peer-ctrl', scopes: ['vm:control'] });
  assert.equal(isPeerScopeAllowed(cfg, 'peer-ctrl', 'vm:view'), true);
  assert.equal(isPeerScopeAllowed(cfg, 'peer-ctrl', 'vm:control'), true);
  assert.equal(isPeerScopeAllowed(cfg, 'peer-ctrl', 'vm:admin'), false);

  grantPeerControl(cfg, { nodeId: 'peer-adm', scopes: ['vm:admin'] });
  assert.equal(isPeerScopeAllowed(cfg, 'peer-adm', 'vm:view'), true);
  assert.equal(isPeerScopeAllowed(cfg, 'peer-adm', 'vm:control'), true);
  assert.equal(isPeerScopeAllowed(cfg, 'peer-adm', 'vm:admin'), true);

  // Legacy grant without scopes retains full access
  grantPeerControl(cfg, { nodeId: 'peer-legacy' });
  assert.equal(isPeerScopeAllowed(cfg, 'peer-legacy', 'vm:admin'), true);
  assert.ok(getPeerGrantedScopes(cfg, 'peer-legacy').scopes.includes('control.all'));

  // Path protection: /api/vm/* protected, /api/vm/auth/* exempt so peers can unlock
  assert.equal(isControlProtectedPeerPath('/api/vm/create', 'POST'), true);
  assert.equal(isControlProtectedPeerPath('/api/vm/locations', 'PUT'), true);
  assert.equal(isControlProtectedPeerPath('/api/vm/auth/unlock-pin', 'POST'), false);
  assert.equal(isControlProtectedPeerPath('/api/vm/auth/request', 'POST'), false);
});

test('studio-products: all 7 vm_* MCP tools registered and dispatched', async () => {
  const required = ['vm_list', 'vm_create', 'vm_clone', 'vm_start', 'vm_stop', 'vm_delete', 'vm_exec'];
  const names = new Set(TUNLINK_MCP_TOOLS.map((t) => t.name));
  for (const name of required) {
    assert.ok(names.has(name), `Missing MCP tool ${name}`);
  }
  const calls = [];
  const res = await handleTunLinkMcpRpc({
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'vm_exec', arguments: { name: 'my-app', command: 'echo ok' } }
    },
    ctx: {
      runVmTool: async (payload) => {
        calls.push(payload);
        return { ok: true, stdout: 'ok\n' };
      }
    }
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, 'vm_exec');
  assert.equal(calls[0].args.name, 'my-app');
  assert.equal(res.result.isError, false);
});
