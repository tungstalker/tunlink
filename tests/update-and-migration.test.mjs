import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import {
  packDataDirectory,
  verifyAndUnpackDataArchive,
  createDataBackupFile,
  restoreDataBackupFile,
  mergeMigratedHostConfig
} from '../src/host-migration.mjs';
import {
  stageHostUpdateBundle,
  getHostUpdateManifest,
  getHostUpdateBundlePath,
  writeUpdateTransaction,
  readUpdateTransaction,
  clearUpdateTransaction,
  recordSystemIncident,
  readSystemIncident,
  dismissSystemIncident
} from '../src/update-mirror.mjs';
import { isControlProtectedPeerPath } from '../src/control-acl.mjs';
import { AutoUpdater } from '../src/updater.mjs';

test('packDataDirectory and verifyAndUnpackDataArchive preserve JSON, subdirs, binary files, and reject tampering', () => {
  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mig-src-'));
  const dstDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mig-dst-'));
  try {
    fs.writeFileSync(path.join(srcDir, 'tunlink.config.json'), JSON.stringify({
      nodeId: 'node-host-1',
      nodeName: 'Host-1',
      webPasswordHash: 'hash123',
      webPasswordSalt: 'salt123',
      trustedPeers: {
        'node-target-2': { nodeId: 'node-target-2', nodeName: 'Target-2', sharedSecret: 'sec-2' },
        'node-peer-3': { nodeId: 'node-peer-3', nodeName: 'Peer-3', sharedSecret: 'sec-3' }
      }
    }), 'utf8');
    fs.writeFileSync(path.join(srcDir, 'worklog.json'), JSON.stringify([{ title: 'hello' }]), 'utf8');
    fs.mkdirSync(path.join(srcDir, 'inbox'), { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'inbox', 'photo.bin'), Buffer.from([1, 2, 3, 4, 5]));
    fs.writeFileSync(path.join(srcDir, 'bad-ignored.tmp'), 'ignore');

    const packed = packDataDirectory(srcDir);
    assert.ok(packed.fileCount >= 2);
    assert.ok(packed.compressedBytes > 20);
    assert.match(packed.sha256, /^[a-f0-9]{64}$/);
    assert.equal(packed.files.includes('bad-ignored.tmp'), false);

    // SHA mismatch rejected cleanly without writing to dstDir
    assert.throws(() => {
      verifyAndUnpackDataArchive(packed.buffer, dstDir, { expectedSha256: '0'.repeat(64) });
    }, /SHA-256/);
    assert.equal(fs.existsSync(path.join(dstDir, 'worklog.json')), false);

    // Valid unpack restores files & excludes tunlink.config.json overwrite unless requested
    fs.writeFileSync(path.join(dstDir, 'tunlink.config.json'), JSON.stringify({ nodeId: 'node-target-2' }));
    const unpacked = verifyAndUnpackDataArchive(packed.buffer, dstDir, { expectedSha256: packed.sha256 });
    assert.equal(unpacked.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dstDir, 'worklog.json'), 'utf8'))[0].title, 'hello');
    assert.deepEqual(fs.readFileSync(path.join(dstDir, 'inbox', 'photo.bin')), Buffer.from([1, 2, 3, 4, 5]));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dstDir, 'tunlink.config.json'), 'utf8')).nodeId, 'node-target-2');
    assert.equal(unpacked.hostConfig.nodeId, 'node-host-1');

    // Path traversal inside crafted archive is blocked
    const evilManifest = Buffer.from(JSON.stringify({
      format: 'TLBK01',
      files: [{ path: '../evil.txt', size: 4, sha256: '' }]
    }));
    const lenBuf = Buffer.allocUnsafe(4);
    lenBuf.writeUInt32BE(evilManifest.length, 0);
    const evilGz = zlib.gzipSync(Buffer.concat([Buffer.from('TLBK01'), lenBuf, evilManifest, Buffer.from('test')]));
    assert.throws(() => {
      verifyAndUnpackDataArchive(evilGz, dstDir);
    }, /path traversal|ngoài thư mục|không hợp lệ/i);
  } finally {
    fs.rmSync(srcDir, { recursive: true, force: true });
    fs.rmSync(dstDir, { recursive: true, force: true });
  }
});

test('createDataBackupFile & restoreDataBackupFile support rollback and mergeMigratedHostConfig keeps target identity', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-bak-'));
  try {
    fs.writeFileSync(path.join(dir, 'tunlink.config.json'), JSON.stringify({
      nodeId: 'node-target',
      nodeName: 'Target-PC',
      projects: [{ id: 'p1', name: 'LocalProj', path: '/tmp/p1' }],
      trustedPeers: { 'node-host': { nodeId: 'node-host', sharedSecret: 'target-sec' } }
    }), 'utf8');
    fs.writeFileSync(path.join(dir, 'worklog.json'), JSON.stringify([{ title: 'original' }]), 'utf8');

    const bak = createDataBackupFile(dir, 'pre-takeover');
    assert.equal(bak.ok, true);
    assert.ok(fs.existsSync(bak.backupPath));

    // Mutate live data directory
    fs.writeFileSync(path.join(dir, 'worklog.json'), JSON.stringify([{ title: 'corrupted' }]), 'utf8');

    const rest = restoreDataBackupFile(bak.backupPath, dir);
    assert.equal(rest.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'worklog.json'), 'utf8'))[0].title, 'original');

    const targetCfg = {
      nodeId: 'node-target',
      nodeName: 'Target-PC',
      projects: [{ id: 'p1', name: 'LocalProj', path: '/tmp/p1' }],
      trustedPeers: {
        'node-host': { nodeId: 'node-host', nodeName: 'OldHost', sharedSecret: 'keep-this-secret' }
      },
      blockedPeers: []
    };
    const sourceCfg = {
      nodeId: 'node-host',
      nodeName: 'OldHost',
      webPasswordHash: 'host-pw-hash',
      projects: [{ id: 'px', name: 'HostProj', path: '/tmp/px' }],
      trustedPeers: {
        'node-target': { nodeId: 'node-target', sharedSecret: 'should-not-add-self' },
        'node-peer-3': { nodeId: 'node-peer-3', nodeName: 'Peer-3', sharedSecret: 'peer3-sec' }
      },
      blockedPeers: [{ nodeId: 'node-blocked', nodeName: 'Spam' }]
    };

    const merged = mergeMigratedHostConfig(targetCfg, sourceCfg, { prevHostNodeId: 'node-host' });
    assert.equal(merged.nodeId, 'node-target');
    assert.equal(merged.projects[0].id, 'p1');
    assert.equal(merged.webPasswordHash, 'host-pw-hash');
    assert.equal(merged.trustedPeers['node-host'].sharedSecret, 'keep-this-secret');
    assert.equal(merged.trustedPeers['node-target'], undefined);
    assert.equal(merged.trustedPeers['node-peer-3'].sharedSecret, 'peer3-sec');
    assert.equal(merged.blockedPeers.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stageHostUpdateBundle creates a valid git bundle cache & update transactions/incidents preserve blockedFailedSha', async () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-git-repo-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-git-data-'));
  try {
    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@tunlink.local'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.18.24' }));
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'chore: release v5.18.24'], { cwd: repoDir });

    const staged = await stageHostUpdateBundle({ repoDir, dataDir, version: '5.18.24' });
    assert.equal(staged.ok, true);
    assert.equal(staged.available, true);
    assert.equal(staged.version, '5.18.24');
    assert.match(staged.bundleSha256, /^[a-f0-9]{64}$/);
    assert.ok(getHostUpdateBundlePath(dataDir));
    assert.equal(getHostUpdateManifest(dataDir).commitSha, staged.commitSha);

    const tx = writeUpdateTransaction(dataDir, { status: 'verifying', fromSha: 'aaa', toSha: 'bbb' });
    assert.equal(readUpdateTransaction(dataDir).toSha, 'bbb');
    assert.equal(tx.status, 'verifying');
    clearUpdateTransaction(dataDir);
    assert.equal(readUpdateTransaction(dataDir), null);

    const inc = recordSystemIncident(dataDir, {
      type: 'update_rollback',
      title: 'Rollback test',
      reason: 'Tunnel error',
      blockedFailedSha: 'deadbeef1234'
    });
    assert.equal(inc.dismissed, false);
    assert.equal(readSystemIncident(dataDir).blockedFailedSha, 'deadbeef1234');
    dismissSystemIncident(dataDir);
    assert.equal(readSystemIncident(dataDir).dismissed, true);
    assert.equal(readSystemIncident(dataDir).blockedFailedSha, 'deadbeef1234');

    assert.equal(isControlProtectedPeerPath('/api/update/host-manifest'), false);
    assert.equal(isControlProtectedPeerPath('/api/update/host-bundle'), false);
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('AutoUpdater.notifyPeerVersion triggers instant update when peer runs a newer semver, respects cooldown and autoUpdate=false', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-upd-peer-'));
  try {
    let cfg = { autoUpdate: true };
    const up = new AutoUpdater({
      getConfig: () => cfg,
      isBusy: () => false,
      repoDir: dir,
      dataDir: dir,
      getAppVersion: () => '5.24.37'
    });
    const calls = [];
    up.checkAndMaybeUpdate = async (opts) => {
      calls.push(opts);
      return { ok: true, updated: false };
    };

    // Equal or older version is ignored
    assert.equal(up.notifyPeerVersion('5.24.37').triggered, false);
    assert.equal(up.notifyPeerVersion('5.24.36').triggered, false);
    assert.equal(calls.length, 0);

    // Newer peer version triggers immediately
    const trig = up.notifyPeerVersion('5.24.42', { peerName: 'tun-ubun-3080', cooldownMs: 60_000 });
    assert.equal(trig.triggered, true);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].trigger, 'peer-version');

    // Cooldown suppresses duplicate trigger
    assert.equal(up.notifyPeerVersion('5.24.43', { cooldownMs: 60_000 }).reason, 'cooldown');

    // Disabled autoUpdate ignores trigger
    up._lastPeerVersionTriggerAt = 0;
    cfg.autoUpdate = false;
    assert.equal(up.notifyPeerVersion('5.24.44').reason, 'auto_update_disabled');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('src/server.mjs exposes POST /api/update/broadcast and hooks notifyPeerVersion', () => {
  const srvSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'server.mjs'), 'utf8');
  assert.match(srvSrc, /\/api\/update\/broadcast/);
  assert.match(srvSrc, /notifyPeerVersion\(/);
});
