import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

async function waitForHealth(baseUrl) {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

test('Swarm APK relay persists local mirror on peer B and survives peer A shutdown', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-apk-sync-'));
  const dataA = path.join(tmpRoot, 'dataA');
  const dataB = path.join(tmpRoot, 'dataB');
  const distA = path.join(tmpRoot, 'distA');
  const distB = path.join(tmpRoot, 'distB');
  fs.mkdirSync(dataA, { recursive: true });
  fs.mkdirSync(dataB, { recursive: true });
  fs.mkdirSync(distA, { recursive: true });
  fs.mkdirSync(distB, { recursive: true });

  const basePort = 49800 + Math.floor(Math.random() * 200);
  const portA = basePort;
  const discA = basePort + 1;
  const portB = basePort + 2;
  const discB = basePort + 3;

  const sharedSecret = crypto.randomBytes(24).toString('hex');
  const nodeAId = 'node-apk-src-a';
  const nodeBId = 'node-apk-dst-b';

  const syntheticApk = Buffer.concat([
    Buffer.from('PK\x03\x04'),
    Buffer.alloc(1024, 0x41)
  ]);
  const expectedSha = crypto.createHash('sha256').update(syntheticApk).digest('hex');

  fs.writeFileSync(path.join(distA, 'tunlink-agent.apk'), syntheticApk);
  fs.writeFileSync(
    path.join(distA, 'version.json'),
    JSON.stringify(
      {
        versionCode: 20,
        versionName: '0.4.0-rust',
        sha256: expectedSha,
        sizeBytes: syntheticApk.length,
        builtAt: '2026-12-08T19:52:11Z'
      },
      null,
      2
    ),
    'utf8'
  );

  fs.writeFileSync(
    path.join(dataA, 'tunlink.config.json'),
    JSON.stringify(
      {
        nodeId: nodeAId,
        nodeName: 'Peer-A-APK-Source',
        defaultNodeName: 'Peer-A-APK-Source',
        pairPassword: '111-222',
        controlPin: '111-222',
        controlAclInitialized: true,
        controlAllowedPeers: { [nodeBId]: { allowed: true } },
        httpPort: portA,
        discoveryPort: discA,
        autoUpdate: false,
        autoPush: false,
        enableLanBroadcast: false,
        trustedPeers: {
          [nodeBId]: {
            nodeId: nodeBId,
            nodeName: 'Peer-B-APK-Mirror',
            platform: 'linux',
            lanIp: '127.0.0.1',
            httpPort: portB,
            lanUrl: `http://127.0.0.1:${portB}`,
            sharedSecret,
            pairedAt: new Date().toISOString()
          }
        },
        blockedPeers: [],
        manualPeers: [],
        projects: []
      },
      null,
      2
    ),
    'utf8'
  );

  fs.writeFileSync(
    path.join(dataB, 'tunlink.config.json'),
    JSON.stringify(
      {
        nodeId: nodeBId,
        nodeName: 'Peer-B-APK-Mirror',
        defaultNodeName: 'Peer-B-APK-Mirror',
        pairPassword: '333-444',
        controlPin: '333-444',
        controlAclInitialized: true,
        controlAllowedPeers: { [nodeAId]: { allowed: true } },
        httpPort: portB,
        discoveryPort: discB,
        autoUpdate: false,
        autoPush: false,
        enableLanBroadcast: false,
        trustedPeers: {
          [nodeAId]: {
            nodeId: nodeAId,
            nodeName: 'Peer-A-APK-Source',
            platform: 'linux',
            lanIp: '127.0.0.1',
            httpPort: portA,
            lanUrl: `http://127.0.0.1:${portA}`,
            sharedSecret,
            pairedAt: new Date().toISOString()
          }
        },
        blockedPeers: [],
        manualPeers: [],
        projects: []
      },
      null,
      2
    ),
    'utf8'
  );

  const childA = spawn(process.execPath, [path.join(ROOT_DIR, 'src', 'server.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      TUNLINK_DATA_DIR: dataA,
      TUNLINK_PORT: String(portA),
      TUNLINK_DISCOVERY_PORT: String(discA),
      TUNLINK_MOBILE_DIST_DIR: distA,
      TUNLINK_DISABLE_AUTOUPDATE: '1',
      TUNLINK_DISABLE_APK_SYNC: '1'
    },
    stdio: 'ignore'
  });

  const childB = spawn(process.execPath, [path.join(ROOT_DIR, 'src', 'server.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      TUNLINK_DATA_DIR: dataB,
      TUNLINK_PORT: String(portB),
      TUNLINK_DISCOVERY_PORT: String(discB),
      TUNLINK_MOBILE_DIST_DIR: distB,
      TUNLINK_DISABLE_AUTOUPDATE: '1'
    },
    stdio: 'ignore'
  });

  const urlA = `http://127.0.0.1:${portA}`;
  const urlB = `http://127.0.0.1:${portB}`;

  try {
    const [readyA, readyB] = await Promise.all([waitForHealth(urlA), waitForHealth(urlB)]);
    assert.equal(readyA, true, 'Peer A should start');
    assert.equal(readyB, true, 'Peer B should start');

    let verData = null;
    for (let i = 0; i < 40; i++) {
      const r = await fetch(`${urlB}/api/mobile/version`);
      if (r.ok) {
        const j = await r.json();
        if (j?.apkAvailable && Number(j.versionCode) === 20) {
          verData = j;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    assert.ok(verData, 'Peer B should discover Peer A APK metadata via Swarm');
    assert.equal(verData.apkAvailable, true);
    assert.equal(verData.versionCode, 20);
    assert.equal(verData.versionName, '0.4.0-rust');

    const dlRes = await fetch(`${urlB}/tunlink-agent.apk`);
    assert.equal(dlRes.status, 200);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.deepEqual(dlBuf, syntheticApk, 'Peer B should serve exact APK bytes');

    const mirroredApkPath = path.join(distB, 'tunlink-agent.apk');
    const mirroredVerPath = path.join(distB, 'version.json');
    let mirrored = false;
    for (let i = 0; i < 30; i++) {
      if (fs.existsSync(mirroredApkPath) && fs.existsSync(mirroredVerPath)) {
        const diskBuf = fs.readFileSync(mirroredApkPath);
        if (diskBuf.equals(syntheticApk)) {
          mirrored = true;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(mirrored, true, 'Peer B should persist mirrored APK to its local mobile/dist');
    const mirroredMeta = JSON.parse(fs.readFileSync(mirroredVerPath, 'utf8'));
    assert.equal(mirroredMeta.versionCode, 20);
    assert.equal(mirroredMeta.sha256, expectedSha);

    childA.kill();
    await new Promise((r) => setTimeout(r, 300));

    const offlineVerRes = await fetch(`${urlB}/api/mobile/version`);
    assert.equal(offlineVerRes.status, 200);
    const offlineVer = await offlineVerRes.json();
    assert.equal(offlineVer.apkAvailable, true);
    assert.equal(offlineVer.versionCode, 20);
    assert.equal(offlineVer.sha256, expectedSha);

    const offlineDlRes = await fetch(`${urlB}/tunlink-agent.apk`);
    assert.equal(offlineDlRes.status, 200);
    const offlineDlBuf = Buffer.from(await offlineDlRes.arrayBuffer());
    assert.deepEqual(offlineDlBuf, syntheticApk, 'Peer B should still serve persisted APK after Peer A exits');
  } finally {
    try { childA.kill(); } catch {}
    try { childB.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
});
