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
  assert.deepEqual(parseSwarmJoinInput('192.168.34.191'), {
    hubUrl: 'http://192.168.34.191:48788',
    fallbackUrls: [],
    code: '',
    codeKind: 'none'
  });

  assert.deepEqual(parseSwarmJoinInput('192.168.34.191:48788', '561-889'), {
    hubUrl: 'http://192.168.34.191:48788',
    fallbackUrls: [],
    code: '561-889',
    codeKind: 'pair_code'
  });

  assert.deepEqual(parseSwarmJoinInput('tunlink.ksna.site', ''), {
    hubUrl: 'https://tunlink.ksna.site',
    fallbackUrls: [],
    code: '',
    codeKind: 'none'
  });

  const webLink = parseSwarmJoinInput('https://tunlink.ksna.site/join?invite=inv_abcdef123456');
  assert.equal(webLink.hubUrl, 'https://tunlink.ksna.site');
  assert.equal(webLink.code, 'inv_abcdef123456');
  assert.equal(webLink.codeKind, 'invite');

  const cliSh = parseSwarmJoinInput('curl -sSL "https://tunlink.ksna.site/join.sh?invite=inv_999888777666" | bash');
  assert.equal(cliSh.hubUrl, 'https://tunlink.ksna.site');
  assert.equal(cliSh.code, 'inv_999888777666');
  assert.equal(cliSh.codeKind, 'invite');

  const cliPs = parseSwarmJoinInput('irm "https://tunlink.ksna.site/join.ps1?invite=inv_111222333444" | iex');
  assert.equal(cliPs.hubUrl, 'https://tunlink.ksna.site');
  assert.equal(cliPs.code, 'inv_111222333444');
  assert.equal(cliPs.codeKind, 'invite');

  const deep = parseSwarmJoinInput('tunlink://join?v=1&lan=http%3A%2F%2F192.168.34.191%3A48788&pub=https%3A%2F%2Ftunlink.ksna.site&tok=inv_deep12345678');
  assert.equal(deep.hubUrl, 'http://192.168.34.191:48788');
  assert.deepEqual(deep.fallbackUrls, ['https://tunlink.ksna.site']);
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
