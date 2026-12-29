import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  readMacPlatformUuid,
  deriveMacNodeIdFromPlatformUuid,
  generateMachineNodeId,
  evaluateSelfSwarmJoinTarget
} from '../src/machine-identity.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('macOS IOPlatformUUID produces deterministic distinct node-mac-* IDs', () => {
  const uuidA = '11111111-2222-3333-4444-555555555555';
  const uuidB = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
  const mockExec = (uuid) => () => `  |   "IOPlatformUUID" = "${uuid}"\n`;

  assert.equal(readMacPlatformUuid({ platform: 'linux', execFileSyncFn: mockExec(uuidA) }), '');
  assert.equal(readMacPlatformUuid({ platform: 'darwin', execFileSyncFn: mockExec(uuidA) }), uuidA);
  assert.equal(readMacPlatformUuid({ platform: 'darwin', execFileSyncFn: mockExec('00000000-0000-0000-0000-000000000000') }), '');

  const idA1 = generateMachineNodeId({ platform: 'darwin', execFileSyncFn: mockExec(uuidA) });
  const idA2 = generateMachineNodeId({ platform: 'darwin', execFileSyncFn: mockExec(uuidA.toLowerCase()) });
  const idB = generateMachineNodeId({ platform: 'darwin', execFileSyncFn: mockExec(uuidB) });

  assert.match(idA1, /^node-mac-[0-9a-f]{10}$/);
  assert.equal(idA1, idA2, 'same IOPlatformUUID must always yield the same nodeId');
  assert.notEqual(idA1, idB, 'different Macs must never collide on nodeId');
  assert.equal(deriveMacNodeIdFromPlatformUuid(''), '');
  assert.equal(deriveMacNodeIdFromPlatformUuid('00000000-0000-0000-0000-000000000000'), '');
});

test('evaluateSelfSwarmJoinTarget distinguishes own Hub IP vs already host vs different node', () => {
  const ownIpRes = evaluateSelfSwarmJoinTarget({
    selfNodeId: 'node-hub-1',
    selfNodeName: 'Main-Hub',
    selfSwarmId: 'swarm-node-hub-1',
    selfIps: ['192.168.1.10', '100.64.0.10', '127.0.0.1'],
    targetUrl: 'http://100.64.0.10:48788',
    targetNodeId: 'node-hub-1',
    targetSwarmId: 'swarm-node-hub-1',
    targetNodeName: 'Main-Hub'
  });
  assert.equal(ownIpRes.isSelf, true);
  assert.equal(ownIpRes.code, 'SELF_HUB_IP_ENTERED');
  assert.equal(ownIpRes.matchedIp, '100.64.0.10');
  assert.match(ownIpRes.error, /Bạn vừa nhập IP của chính máy chủ Swarm hiện tại \(Main-Hub\)/);

  const hostRes = evaluateSelfSwarmJoinTarget({
    selfNodeId: 'node-hub-1',
    selfNodeName: 'Main-Hub',
    selfSwarmId: 'swarm-node-hub-1',
    selfIps: ['192.168.1.10', '100.64.0.10', '127.0.0.1'],
    targetUrl: 'https://hub.example.com',
    targetNodeId: 'node-hub-1',
    targetSwarmId: 'swarm-node-hub-1',
    targetNodeName: 'Main-Hub'
  });
  assert.equal(hostRes.isSelf, true);
  assert.equal(hostRes.code, 'ALREADY_SWARM_HOST');
  assert.match(hostRes.error, /Máy này đã là Host của Swarm này rồi/);

  // Same hostname / same OS / even same IP must NOT flag self when node_id differs
  const diffNode = evaluateSelfSwarmJoinTarget({
    selfNodeId: 'node-mac-vm',
    selfNodeName: 'macOS',
    selfSwarmId: 'swarm-node-mac-vm',
    selfIps: ['192.168.1.10'],
    targetUrl: 'http://192.168.1.10:48788',
    targetNodeId: 'node-mac-m6',
    targetSwarmId: 'swarm-node-mac-m6',
    targetNodeName: 'macOS'
  });
  assert.equal(diffNode.isSelf, false);
});

test('Live server self-check messages & /join.sh macOS bundle/download support', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mac-join-test-'));
  const port = 54000 + Math.floor(Math.random() * 500);
  const discPort = port + 1;
  const cfg = {
    nodeId: 'node-hub-mac-test',
    nodeName: 'Swarm-Hub-Demo',
    pairPassword: '321-654',
    httpPort: port,
    discoveryPort: discPort,
    enableLanBroadcast: false,
    autoUpdate: false,
    autoPush: false,
    trustedPeers: {}
  };
  fs.writeFileSync(path.join(tmpDir, 'tunlink.config.json'), JSON.stringify(cfg, null, 2), 'utf8');

  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'src/server.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      TUNLINK_DATA_DIR: tmpDir,
      TUNLINK_PORT: String(port),
      TUNLINK_DISCOVERY_PORT: String(discPort),
      TUNLINK_DISABLE_AUTO_UPDATE: '1',
      TUNLINK_HOST_SENSOR: '0'
    },
    stdio: 'ignore'
  });

  const baseIp = `http://127.0.0.1:${port}`;
  const baseHost = `http://localhost:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 40; i += 1) {
      try {
        const r = await fetch(`${baseIp}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'isolated server should start');

    // 1. quick-join with own IP -> SELF_HUB_IP_ENTERED
    const rIp = await fetch(`${baseIp}/api/swarm/quick-join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: baseIp, code: '321-654' })
    });
    assert.equal(rIp.status, 400);
    const jIp = await rIp.json();
    assert.equal(jIp.code, 'SELF_HUB_IP_ENTERED');
    assert.match(jIp.error, /Bạn vừa nhập IP của chính máy chủ Swarm hiện tại \(Swarm-Hub-Demo\)/);

    // 2. quick-join with localhost hostname -> ALREADY_SWARM_HOST
    const rHost = await fetch(`${baseIp}/api/swarm/quick-join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: baseHost, code: '321-654' })
    });
    assert.equal(rHost.status, 400);
    const jHost = await rHost.json();
    assert.equal(jHost.code, 'ALREADY_SWARM_HOST');
    assert.match(jHost.error, /Máy này đã là Host của Swarm này rồi/);

    // 3. pair/initiate with own IP -> HTTP 400 SELF_HUB_IP_ENTERED (not 502)
    const rPair = await fetch(`${baseIp}/api/pair/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetUrl: baseIp, targetPassword: '321-654', asMemberSwarm: false })
    });
    assert.equal(rPair.status, 400);
    const jPair = await rPair.json();
    assert.equal(jPair.code, 'SELF_HUB_IP_ENTERED');

    // 4. /join.sh includes macOS PATH, .app/Contents/Resources/tunlink, and auto-download fallback
    const rSh = await fetch(`${baseIp}/join.sh?invite=inv_test123456`);
    assert.equal(rSh.status, 200);
    const sh = await rSh.text();
    assert.ok(sh.includes('/opt/homebrew/bin:/opt/homebrew/opt/node@20/bin:/usr/local/bin'));
    assert.ok(sh.includes('/Applications/TunLink.app/Contents/Resources/tunlink'));
    assert.ok(sh.includes('download/source-zip'));
    assert.ok(sh.includes('"$HOME/TunLink"'));
    assert.ok(sh.includes('find_node_bin'));
    assert.ok(sh.includes('"$NODE_BIN" src/launcher.mjs'));
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

test('UI role guard, strict MÁY ĐANG DÙNG matching, and macOS TunLink.app Agent bootstrap contracts', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  const buildMacSh = fs.readFileSync(path.join(ROOT_DIR, 'desktop/build-macos.sh'), 'utf8');
  const mainRs = fs.readFileSync(path.join(ROOT_DIR, 'desktop/src-tauri/src/main.rs'), 'utf8');
  const swiftApp = fs.readFileSync(path.join(ROOT_DIR, 'desktop/macos/TunLinkApp.swift'), 'utf8');
  const launcherHtml = fs.readFileSync(path.join(ROOT_DIR, 'desktop/ui/index.html'), 'utf8');

  // UI modal role switcher & remote browser guidance
  assert.ok(indexHtml.includes('id="join-role-switcher"'));
  assert.ok(indexHtml.includes('data-join-role="worker"'));
  assert.ok(indexHtml.includes('data-join-role="host"'));
  assert.ok(indexHtml.includes('Bạn đang điều khiển Hub từ xa chứ chưa chạy Agent trên máy này — hãy khởi động Agent cục bộ hoặc chạy lệnh join trên Terminal.'));
  assert.ok(indexHtml.includes('id="tab-join-mode-direct"'));

  // app.js routes worker join strictly to local Agent and removes OS guessing from getViewerNode
  assert.ok(appJs.includes('function getJoinModalContext()'));
  assert.ok(appJs.includes('function setJoinModalRole('));
  assert.ok(appJs.includes("fetchLocalDaemon(ctx.localAgentOrigin, '/api/swarm/quick-join'"));
  assert.ok(appJs.includes("activeJoinModalRole === 'host'"));
  assert.ok(appJs.includes("joinRole: 'host-add-worker'"));
  const vStart = appJs.indexOf('function getViewerNode(');
  const vEnd = appJs.indexOf('function isViewingOnSameNode(', vStart);
  const viewerSlice = appJs.slice(vStart, vEnd);
  assert.ok(!viewerSlice.includes('detectBrowserOsPlatform'), 'getViewerNode must never guess current machine by OS');
  assert.ok(!viewerSlice.includes('viewerHintNodeId'), 'getViewerNode must not trust IP/OS hint for MÁY ĐANG DÙNG badge');

  // macOS desktop bundle & bootstrap contracts
  assert.ok(buildMacSh.includes('Contents/Resources/tunlink'));
  assert.ok(buildMacSh.includes('src/launcher.mjs'));
  assert.ok(mainRs.includes('bootstrap_bundled_agent_if_needed'));
  assert.ok(mainRs.includes('build_unix_path'));
  assert.ok(mainRs.includes('resolve_node_exe'));
  assert.ok(mainRs.includes('localAgent: __LOCAL_AGENT_JSON__,'));
  assert.ok(mainRs.includes('"restart_agent"'));
  assert.ok(swiftApp.includes('bootstrapBundledAgentIfNeeded'));
  assert.ok(swiftApp.includes('buildMacosPath'));
  assert.ok(swiftApp.includes('resolveNodeExe'));
  assert.ok(swiftApp.includes('localAgent: __LOCAL_AGENT_JSON__,'));
  assert.ok(swiftApp.includes('case "restart_agent":'));
  assert.ok(launcherHtml.includes("cmd: 'restart_agent'"));
  assert.ok(launcherHtml.includes('Không thể khởi động TunLink Agent cục bộ'));
});
