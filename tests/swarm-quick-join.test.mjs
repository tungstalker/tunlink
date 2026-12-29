import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PairingManager, parseSwarmJoinInput } from '../src/pairing.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('parseSwarmJoinInput handles IP, IP:port, domain, web join URL, deep link, CLI curl/irm, and 6-digit code', () => {
  assert.deepEqual(parseSwarmJoinInput('192.168.1.100'), {
    hubUrl: 'http://192.168.1.100:48788',
    fallbackUrls: [],
    code: '',
    codeKind: 'none'
  });

  assert.deepEqual(parseSwarmJoinInput('192.168.1.100:48788', '561-889'), {
    hubUrl: 'http://192.168.1.100:48788',
    fallbackUrls: [],
    code: '561-889',
    codeKind: 'pair_code'
  });

  assert.deepEqual(parseSwarmJoinInput('hub.example.com', ''), {
    hubUrl: 'https://hub.example.com',
    fallbackUrls: [],
    code: '',
    codeKind: 'none'
  });

  const webLink = parseSwarmJoinInput('https://hub.example.com/join?invite=inv_abcdef123456');
  assert.equal(webLink.hubUrl, 'https://hub.example.com');
  assert.equal(webLink.code, 'inv_abcdef123456');
  assert.equal(webLink.codeKind, 'invite');

  const cliSh = parseSwarmJoinInput('curl -sSL "https://hub.example.com/join.sh?invite=inv_999888777666" | bash');
  assert.equal(cliSh.hubUrl, 'https://hub.example.com');
  assert.equal(cliSh.code, 'inv_999888777666');
  assert.equal(cliSh.codeKind, 'invite');

  const cliPs = parseSwarmJoinInput('irm "https://hub.example.com/join.ps1?invite=inv_111222333444" | iex');
  assert.equal(cliPs.hubUrl, 'https://hub.example.com');
  assert.equal(cliPs.code, 'inv_111222333444');
  assert.equal(cliPs.codeKind, 'invite');

  const deep = parseSwarmJoinInput('tunlink://join?v=1&lan=http%3A%2F%2F192.168.1.100%3A48788&pub=https%3A%2F%2Fhub.example.com&tok=inv_deep12345678');
  assert.equal(deep.hubUrl, 'http://192.168.1.100:48788');
  assert.deepEqual(deep.fallbackUrls, ['https://hub.example.com']);
  assert.equal(deep.code, 'inv_deep12345678');
  assert.equal(deep.codeKind, 'invite');
});

test('PairingManager.createInvite defaults to 24h TTL and multi-use', () => {
  const pm = new PairingManager();
  const inv = pm.createInvite({ label: 'quick-join-test' });
  const ttlHours = (inv.expiresAt - inv.createdAt) / (3600 * 1000);
  assert.ok(ttlHours >= 23.9 && ttlHours <= 24.1, `Expected ~24h TTL, got ${ttlHours}h`);
  assert.equal(inv.multiUse, true);
  assert.ok(inv.maxUses >= 10);

  // Consuming twice succeeds instead of dying on 1st retry
  assert.equal(pm.consumeInvite(inv.token).ok, true);
  assert.equal(pm.consumeInvite(inv.token).ok, true);
  pm.revokeInvite(inv.token);
});

test('Live server: /api/pair/invite-redeem accepts 6-digit pairPassword and /api/swarm/join-request respects forceRepair', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-qjoin-'));
  const port = 52000 + Math.floor(Math.random() * 1000);
  const discPort = port + 1;
  const baseUrl = `http://127.0.0.1:${port}`;
  const cfg = {
    nodeId: 'node-hub-test',
    nodeName: 'Hub-Test',
    pairPassword: '777-888',
    httpPort: port,
    discoveryPort: discPort,
    trustedPeers: {
      'node-reset-client': {
        nodeId: 'node-reset-client',
        nodeName: 'Reset-Client',
        sharedSecret: 'old-dead-secret',
        pairedAt: '2026-01-01T00:00:00.000Z',
        swarmIds: ['swarm-node-hub-test']
      }
    }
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

  try {
    let ready = false;
    for (let i = 0; i < 40; i += 1) {
      try {
        const r = await fetch(`${baseUrl}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'Isolated server should start');

    // 1. Wrong code fails with helpful actionable message
    const badRes = await fetch(`${baseUrl}/api/pair/invite-redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: '000-000', nodeId: 'node-new-1', nodeName: 'New-1', halfSecretA: 'a'.repeat(64) })
    });
    assert.equal(badRes.status, 401);
    const badData = await badRes.json();
    assert.match(badData.error, /Mã 6 số/);

    // 2. Permanent 6-digit pairPassword succeeds directly via invite-redeem!
    const okRes = await fetch(`${baseUrl}/api/pair/invite-redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: '777888', nodeId: 'node-new-1', nodeName: 'New-1', halfSecretA: 'b'.repeat(64) })
    });
    assert.equal(okRes.status, 200);
    const okData = await okRes.json();
    assert.equal(okData.ok, true);
    assert.equal(okData.paired, true);
    assert.ok(okData.halfSecretB);

    // 3. join-request with forceRepair=true does NOT return stuck alreadyPaired=true
    const jrDefault = await fetch(`${baseUrl}/api/swarm/join-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reqId: 'r-def', fromNodeId: 'node-reset-client', fromNodeName: 'Reset-Client', halfSecretA: 'c'.repeat(64) })
    });
    assert.equal((await jrDefault.json()).alreadyPaired, true);

    const jrRepair = await fetch(`${baseUrl}/api/swarm/join-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reqId: 'r-fix', fromNodeId: 'node-reset-client', fromNodeName: 'Reset-Client', halfSecretA: 'd'.repeat(64), forceRepair: true })
    });
    const repairData = await jrRepair.json();
    assert.equal(jrRepair.status, 200);
    assert.equal(repairData.status, 'pending_approval');
    assert.equal(Boolean(repairData.alreadyPaired), false);
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 200));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

test('E2E 2-server quick-join: Host returns full metadata (incl. peers without MAC), Client switches to member role and sees 6/6 nodes', async () => {
  const hostDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-e2e-host-'));
  const clientDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-e2e-client-'));
  const hostPort = 53100 + Math.floor(Math.random() * 300);
  const clientPort = hostPort + 10;

  const hostCfg = {
    nodeId: 'node-host-e2e',
    nodeName: 'Hub-Host',
    pairPassword: '456-789',
    httpPort: hostPort,
    discoveryPort: hostPort + 1,
    slotAuthority: true,
    enableLanBroadcast: false,
    autoUpdate: false,
    autoPush: false,
    swarms: {
      'swarm-node-host-e2e': {
        swarmId: 'swarm-node-host-e2e',
        hubNodeId: 'node-host-e2e',
        hubNodeName: 'Hub-Host',
        name: 'Swarm Nhà',
        role: 'owner',
        nodeSlots: { '1': 'node-host-e2e', '2': 'node-sib-a', '3': 'node-sib-b', '4': 'node-sib-c', '5': 'node-sib-d' }
      }
    },
    activeSwarmId: 'swarm-node-host-e2e',
    trustedPeers: {
      'node-sib-a': { nodeId: 'node-sib-a', nodeName: 'ThinkPad', platform: 'linux', sharedSecret: 's1', swarmIds: ['swarm-node-host-e2e'] },
      'node-sib-b': { nodeId: 'node-sib-b', nodeName: 'Win-PC', platform: 'win32', sharedSecret: 's2', swarmIds: ['swarm-node-host-e2e'] },
      'node-sib-c': { nodeId: 'node-sib-c', nodeName: 'Android-NoMac', platform: 'android', deviceType: 'mobile', sharedSecret: 's3', swarmIds: ['swarm-node-host-e2e'] },
      'node-sib-d': { nodeId: 'node-sib-d', nodeName: 'GPU-3080', platform: 'linux', sharedSecret: 's4', swarmIds: ['swarm-node-host-e2e'] }
    }
  };
  const clientCfg = {
    nodeId: 'node-macos-e2e',
    nodeName: 'macOS',
    pairPassword: '111-222',
    httpPort: clientPort,
    discoveryPort: clientPort + 1,
    enableLanBroadcast: false,
    autoUpdate: false,
    autoPush: false,
    trustedPeers: {}
  };
  fs.writeFileSync(path.join(hostDir, 'tunlink.config.json'), JSON.stringify(hostCfg, null, 2), 'utf8');
  fs.writeFileSync(path.join(clientDir, 'tunlink.config.json'), JSON.stringify(clientCfg, null, 2), 'utf8');

  const hostProc = spawn(process.execPath, [path.join(ROOT_DIR, 'src/server.mjs')], {
    cwd: ROOT_DIR,
    env: { ...process.env, TUNLINK_DATA_DIR: hostDir, TUNLINK_PORT: String(hostPort), TUNLINK_DISCOVERY_PORT: String(hostPort + 1), TUNLINK_DISABLE_AUTO_UPDATE: '1', TUNLINK_HOST_SENSOR: '0' },
    stdio: 'ignore'
  });
  const clientProc = spawn(process.execPath, [path.join(ROOT_DIR, 'src/server.mjs')], {
    cwd: ROOT_DIR,
    env: { ...process.env, TUNLINK_DATA_DIR: clientDir, TUNLINK_PORT: String(clientPort), TUNLINK_DISCOVERY_PORT: String(clientPort + 1), TUNLINK_DISABLE_AUTO_UPDATE: '1', TUNLINK_HOST_SENSOR: '0' },
    stdio: 'ignore'
  });

  const hostUrl = `http://127.0.0.1:${hostPort}`;
  const clientUrl = `http://127.0.0.1:${clientPort}`;
  const waitReady = async (url) => {
    for (let i = 0; i < 40; i += 1) {
      try {
        const r = await fetch(`${url}/api/health`);
        if (r.ok) return true;
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    return false;
  };

  try {
    assert.equal(await waitReady(hostUrl), true, 'Host server should start');
    assert.equal(await waitReady(clientUrl), true, 'Client server should start');

    // Direct check of Host invite-redeem metadata contract (snake_case + camelCase + mac-less peer)
    const redeemRes = await fetch(`${hostUrl}/api/pair/invite-redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: '456-789', nodeId: 'node-probe-meta', nodeName: 'Probe', halfSecretA: 'e'.repeat(64) })
    });
    assert.equal(redeemRes.status, 200);
    const redeemData = await redeemRes.json();
    assert.equal(redeemData.swarm_id, 'swarm-node-host-e2e');
    assert.equal(redeemData.swarm_name, 'Swarm Nhà');
    assert.equal(redeemData.hub_node_id, 'node-host-e2e');
    assert.equal(redeemData.hub_name, 'Hub-Host');
    assert.ok(redeemData.hub_url);
    assert.ok(redeemData.swarmMembers.some((m) => m.nodeId === 'node-sib-c'), 'Android node without MAC must be included in swarmMembers');

    // Remove probe node before checking exact 6/6 count for macOS client
    const rmRes = await fetch(`${hostUrl}/api/pair/remove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId: 'node-probe-meta' })
    });
    assert.equal(rmRes.status, 200);
    await new Promise((r) => setTimeout(r, 150));

    // Client performs quick-join with Host URL + PIN
    const qjRes = await fetch(`${clientUrl}/api/swarm/quick-join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: hostUrl, code: '456-789' })
    });
    assert.equal(qjRes.status, 200);
    const qjData = await qjRes.json();
    assert.equal(qjData.ok, true);
    assert.equal(qjData.joined, true);
    assert.equal(qjData.swarmId, 'swarm-node-host-e2e');
    assert.equal(qjData.swarmName, 'Swarm Nhà');

    const meshRes = await fetch(`${clientUrl}/api/mesh/nodes`);
    assert.equal(meshRes.status, 200);
    const mesh = await meshRes.json();
    assert.equal(mesh.activeSwarmId, 'swarm-node-host-e2e');
    assert.equal(mesh.swarmHostNodeId, 'node-host-e2e');

    const ownSw = mesh.swarms.find((s) => s.swarmId === 'swarm-node-macos-e2e');
    const hostSw = mesh.swarms.find((s) => s.swarmId === 'swarm-node-host-e2e');
    assert.ok(ownSw && hostSw);
    assert.equal(ownSw.role, 'owner');
    assert.equal(ownSw.memberCount, 1, 'Host must NOT pollute local Swarm của macOS');
    assert.equal(hostSw.role, 'member');
    assert.equal(hostSw.name, 'Swarm Nhà');
    assert.equal(hostSw.hubNodeName, 'Hub-Host');
    assert.equal(hostSw.memberCount, 6, `Host Swarm should report all 6 machines, got ${hostSw.memberCount}: ${JSON.stringify(mesh.nodes.map(n => ({ id: n.nodeId, name: n.nodeName, inActive: n.inActiveSwarm, viaHub: n.viaHub })))}`);

    const activeNodes = mesh.nodes.filter((n) => n.inActiveSwarm);
    assert.equal(activeNodes.length, 6, 'Client activeSwarm nodes must contain all 6 machines (self + Host + 4 siblings)');
    assert.ok(activeNodes.some((n) => n.nodeId === 'node-sib-c'));
  } finally {
    hostProc.kill();
    clientProc.kill();
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(hostDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(clientDir, { recursive: true, force: true }); } catch {}
  }
});
