import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';

import {
  MACOS_STANDARD_PATH,
  parseSimplePlistDict,
  normalizeMacFilesystem,
  scanMacVolumes,
  safeMovePath,
  buildMacBootstrapFullCommand,
  runMacNonInteractiveSudo,
  detectMacMetalCapability,
  auditMacOsReadiness
} from '../src/macos-node.mjs';
import { MacVncTunnelManager } from '../src/macos-vnc-tunnel.mjs';
import { rewriteNonInteractiveSudo } from '../src/terminal.mjs';
import { AccessRequestManager } from '../src/access-requests.mjs';
import {
  FULL_CONTROL_SCOPE_BUNDLE,
  FULL_CONTROL_SCOPES,
  grantPeerControl,
  isPeerScopeAllowed,
  isPeerControlAllowed,
  isPeerFullAdminAllowed
} from '../src/control-acl.mjs';

function makeTempDir(prefix = 'tunlink-macos-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

test('parseSimplePlistDict & normalizeMacFilesystem parse XML dicts and entities', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>VolumeName</key><string>AI &amp; Backup</string>
  <key>DeviceIdentifier</key><string>disk4s1</string>
  <key>FilesystemUserVisibleName</key><string>ExFAT</string>
  <key>Internal</key><false/>
  <key>TotalSize</key><integer>500000000000</integer>
  <key>FreeSpace</key><integer>250000000000</integer>
</dict></plist>`;
  const parsed = parseSimplePlistDict(xml);
  assert.equal(parsed.VolumeName, 'AI & Backup');
  assert.equal(parsed.DeviceIdentifier, 'disk4s1');
  assert.equal(parsed.Internal, false);
  assert.equal(parsed.TotalSize, 500000000000);
  assert.equal(parsed.FreeSpace, 250000000000);

  assert.equal(normalizeMacFilesystem('APFS', ''), 'APFS');
  assert.equal(normalizeMacFilesystem('ExFAT', 'exfat'), 'ExFAT');
  assert.equal(normalizeMacFilesystem('Windows NT File System (NTFS)', 'ntfs'), 'NTFS');
  assert.equal(normalizeMacFilesystem('Mac OS Extended (Journaled)', 'hfs'), 'HFS+');
});

test('scanMacVolumes filters hidden volumes, flags NTFS read-only, and survives hot-unplug', () => {
  const fakeVolumes = ['Macintosh HD', 'Preboot', 'VM', 'Recovery', 'Update', 'ExtNTFS', 'ExtAPFS', 'VanishedDrive'];
  const fakeDf = [
    'Filesystem 1024-blocks Used Available Capacity Mounted on',
    '/dev/disk3s1s1 500000000 100000000 400000000 20% /',
    '/dev/disk4s1 200000000 50000000 150000000 25% /Volumes/ExtNTFS',
    '/dev/disk5s1 300000000 100000000 200000000 33% /Volumes/ExtAPFS'
  ].join('\n');

  const plistFor = (volPath) => {
    if (volPath === '/') {
      return '<plist><dict><key>VolumeName</key><string>Macintosh HD</string><key>FilesystemName</key><string>APFS</string><key>Internal</key><true/><key>DeviceIdentifier</key><string>disk3s1</string></dict></plist>';
    }
    if (volPath === '/Volumes/ExtNTFS') {
      return '<plist><dict><key>VolumeName</key><string>ExtNTFS</string><key>FilesystemName</key><string>NTFS</string><key>Internal</key><false/><key>DeviceIdentifier</key><string>disk4s1</string></dict></plist>';
    }
    if (volPath === '/Volumes/ExtAPFS') {
      return '<plist><dict><key>VolumeName</key><string>ExtAPFS</string><key>FilesystemName</key><string>APFS</string><key>Internal</key><false/><key>DeviceIdentifier</key><string>disk5s1</string></dict></plist>';
    }
    throw new Error('Volume unmounted');
  };

  const fsMod = {
    existsSync: (p) => p === '/Volumes' || p === '/' || (p.startsWith('/Volumes/') && p !== '/Volumes/VanishedDrive'),
    readdirSync: (p) => {
      if (p === '/Volumes') return fakeVolumes.map((name) => ({ name }));
      throw new Error('ENOENT');
    },
    readlinkSync: () => '/',
    lstatSync: (p) => ({
      isSymbolicLink: () => p === '/Volumes/Macintosh HD',
      isDirectory: () => p !== '/Volumes/Macintosh HD'
    }),
    statSync: (p) => ({ isDirectory: () => p !== '/Volumes/VanishedDrive' }),
    writeFileSync: (p) => {
      if (p.startsWith('/Volumes/ExtNTFS/')) {
        const err = new Error('EROFS: read-only file system');
        err.code = 'EROFS';
        throw err;
      }
    },
    unlinkSync: () => {},
    mkdirSync: () => {}
  };

  const execFileSyncFn = (bin, args) => {
    if (bin === 'df') return fakeDf;
    if (bin === 'diskutil' && args[0] === 'info') return plistFor(args[2]);
    throw new Error(`unexpected ${bin}`);
  };

  const vols = scanMacVolumes({ platform: 'darwin', includeOsRoot: true, fsMod, execFileSyncFn, homeDir: '/Users/demo-user' });
  const names = vols.map((v) => v.volumeName);
  assert.ok(names.includes('Macintosh HD'));
  assert.ok(names.includes('ExtNTFS'));
  assert.ok(names.includes('ExtAPFS'));
  for (const hidden of ['Preboot', 'VM', 'Recovery', 'Update', 'VanishedDrive']) {
    assert.ok(!names.includes(hidden), `hidden/unmounted volume ${hidden} should be excluded`);
  }

  const ntfs = vols.find((v) => v.volumeName === 'ExtNTFS');
  assert.equal(ntfs.fileSystem, 'NTFS');
  assert.equal(ntfs.writable, false);
  assert.equal(ntfs.ntfsReadOnly, true);
  assert.equal(ntfs.isExternal, true);
  assert.match(ntfs.warning, /NTFS/i);

  const apfs = vols.find((v) => v.volumeName === 'ExtAPFS');
  assert.equal(apfs.fileSystem, 'APFS');
  assert.equal(apfs.writable, true);
  assert.equal(apfs.ntfsReadOnly, false);

  assert.deepEqual(scanMacVolumes({ platform: 'linux' }), []);
});

test('safeMovePath handles same-fs rename, EXDEV copy-verify-remove, and preserves source on failure', async () => {
  const dir = makeTempDir();
  try {
    // 1. Same-filesystem rename
    const src1 = path.join(dir, 'a.txt');
    const dst1 = path.join(dir, 'b.txt');
    fs.writeFileSync(src1, 'hello-same-fs', 'utf8');
    const r1 = await safeMovePath(src1, dst1);
    assert.equal(r1.ok, true);
    assert.equal(r1.method, 'rename');
    assert.equal(fs.existsSync(src1), false);
    assert.equal(fs.readFileSync(dst1, 'utf8'), 'hello-same-fs');

    // 2. EXDEV cross-volume copy -> SHA-256 verify -> remove source
    const src2 = path.join(dir, 'model.bin');
    const dst2 = path.join(dir, 'vol2', 'model.bin');
    const payload = 'weights-data-1234567890';
    fs.writeFileSync(src2, payload, 'utf8');
    const exdevFs = Object.create(fs);
    exdevFs.renameSync = (from, to) => {
      if (from === src2 && to === dst2) {
        const err = new Error('EXDEV: cross-device link not permitted');
        err.code = 'EXDEV';
        throw err;
      }
      return fs.renameSync(from, to);
    };
    const r2 = await safeMovePath(src2, dst2, { fsMod: exdevFs });
    assert.equal(r2.ok, true);
    assert.equal(r2.method, 'copy-verify-remove');
    assert.equal(r2.verified, true);
    assert.equal(fs.existsSync(src2), false);
    assert.equal(fs.readFileSync(dst2, 'utf8'), payload);

    // 3. Failure during EXDEV copy preserves source untouched
    const src3 = path.join(dir, 'keep.bin');
    const dst3 = path.join(dir, 'vol3', 'keep.bin');
    fs.writeFileSync(src3, 'keep-me-safe', 'utf8');
    const failCopyFs = Object.create(fs);
    failCopyFs.renameSync = () => {
      const err = new Error('EXDEV');
      err.code = 'EXDEV';
      throw err;
    };
    failCopyFs.copyFileSync = () => {
      throw new Error('ENOSPC: no space left');
    };
    await assert.rejects(() => safeMovePath(src3, dst3, { fsMod: failCopyFs }), /ENOSPC/);
    assert.equal(fs.existsSync(src3), true);
    assert.equal(fs.readFileSync(src3, 'utf8'), 'keep-me-safe');
    assert.equal(fs.existsSync(dst3), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildMacBootstrapFullCommand generates safe visudo-checked single-paste script', () => {
  const cmd = buildMacBootstrapFullCommand({ username: 'demo-user', appDir: '~/TunLink' });
  assert.match(cmd, /TARGET_USER="demo-user"/);
  assert.match(cmd, /visudo -cf/);
  assert.match(cmd, /0440/);
  assert.match(cmd, /\/etc\/sudoers\.d\/tunlink/);
  assert.match(cmd, /pmset -a sleep 0/);
  assert.match(cmd, /xattr -dr com\.apple\.quarantine/);
});

test('runMacNonInteractiveSudo injects PATH and returns OS_PERMISSION_MISSING; rewriteNonInteractiveSudo rewrites bare sudo', async () => {
  let capturedEnv = null;
  let capturedArgs = null;
  const execOk = async (_bin, args, opts) => {
    capturedArgs = args;
    capturedEnv = opts.env;
    return { stdout: 'ok\n', stderr: '' };
  };
  const okRes = await runMacNonInteractiveSudo('whoami', { execFileFn: execOk, homeDir: '/Users/demo-user' });
  assert.equal(okRes.ok, true);
  assert.equal(capturedArgs[0], '-n');
  assert.ok(capturedEnv.PATH.includes(MACOS_STANDARD_PATH.split(':')[0]));

  const execPassReq = async () => {
    const err = new Error('sudo: a password is required');
    err.stderr = 'sudo: a password is required';
    err.code = 1;
    throw err;
  };
  const failRes = await runMacNonInteractiveSudo('ls /root', { execFileFn: execPassReq });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.code, 'OS_PERMISSION_MISSING');
  assert.deepEqual(failRes.os_permission_missing, ['sudoers']);

  assert.equal(rewriteNonInteractiveSudo('sudo ls -la'), 'sudo -n ls -la');
  assert.equal(rewriteNonInteractiveSudo('sudo -n ls -la'), 'sudo -n ls -la');
  assert.equal(rewriteNonInteractiveSudo('echo hello && sudo whoami'), 'echo hello && sudo -n whoami');
  assert.equal(rewriteNonInteractiveSudo('echo sudo_var'), 'echo sudo_var');
});

test('detectMacMetalCapability distinguishes Apple Silicon Metal from macOS VM CPU fallback', async () => {
  const resMps = await detectMacMetalCapability({
    platform: 'darwin',
    arch: 'arm64',
    execFileFn: async (bin) => {
      if (bin === 'sysctl') return { stdout: '0\n' };
      return { stdout: 'Metal Support: Metal 3\n' };
    }
  });
  assert.equal(resMps.hasMetal, true);
  assert.equal(resMps.useCpuFallback, false);
  assert.equal(resMps.backend, 'mps');

  const resVm = await detectMacMetalCapability({
    platform: 'darwin',
    arch: 'arm64',
    execFileFn: async (bin) => {
      if (bin === 'sysctl') return { stdout: '1\n' };
      return { stdout: '' };
    }
  });
  assert.equal(resVm.isVm, true);
  assert.equal(resVm.useCpuFallback, true);
  assert.equal(resVm.backend, 'cpu');

  const resX64NoMetal = await detectMacMetalCapability({
    platform: 'darwin',
    arch: 'x64',
    execFileFn: async () => ({ stdout: '0\n' })
  });
  assert.equal(resX64NoMetal.hasMetal, false);
  assert.equal(resX64NoMetal.useCpuFallback, true);
});

test('auditMacOsReadiness reports missing, all-ready (6/6), and unsupported non-darwin', async () => {
  const linuxRes = await auditMacOsReadiness({ platform: 'linux', username: 'demo-user' });
  assert.equal(linuxRes.supported, false);

  const missingRes = await auditMacOsReadiness({
    platform: 'darwin',
    username: 'demo-user',
    homeDir: '/Users/demo-user',
    execFileFn: async () => { throw new Error('missing'); },
    probeTcpFn: async () => false,
    fsMod: {
      existsSync: () => false,
      readdirSync: () => { throw new Error('EPERM'); },
      readFileSync: () => ''
    },
    volumes: []
  });
  assert.equal(missingRes.supported, true);
  assert.equal(missingRes.summary.allReady, false);
  for (const k of ['sudoers', 'full_disk_access', 'remote_login_ssh', 'screen_sharing']) {
    assert.ok(missingRes.os_permission_missing.includes(k), `missing ${k}`);
  }

  const readyRes = await auditMacOsReadiness({
    platform: 'darwin',
    username: 'demo-user',
    homeDir: '/Users/demo-user',
    execFileFn: async (bin) => {
      if (bin === 'pgrep') throw new Error('not running'); // ARDAgent OFF
      if (bin === 'python3') return { stdout: 'Python 3.12.7\n' };
      if (bin === 'tailscale') return { stdout: '{"BackendState":"Running","Self":{"TailscaleIPs":["100.64.0.10"]}}' };
      if (bin === 'pmset') return { stdout: 'sleep 0 autorestart 1' };
      if (bin === 'fdesetup') return { stdout: 'FileVault is Off.\n' };
      return { stdout: 'ok\n' };
    },
    probeTcpFn: async () => true,
    fsMod: {
      existsSync: () => true,
      readdirSync: () => [],
      readFileSync: () => '<key>KeepAlive</key><true/>'
    },
    volumes: [{ volumeName: 'Macintosh HD', mountPoint: '/', writable: true, isExternal: false, ntfsReadOnly: false }]
  });
  assert.equal(readyRes.summary.total, 6);
  assert.equal(readyRes.summary.okCount, 6);
  assert.equal(readyRes.summary.allReady, true);
  assert.deepEqual(readyRes.os_permission_missing, []);
});

test('AccessRequestManager + control-acl handle full_control scopes, Tailscale IP, expiry, and PIN resolution', () => {
  let now = 1_000_000;
  const mgr = new AccessRequestManager({ nowFn: () => now, ttlMs: 60_000 });
  const c1 = mgr.createRequest({
    from_node_id: 'mac-req-1',
    from_node_name: 'MacBook Demo',
    from_tailscale_ip: '100.64.0.10',
    to_node_id: 'mac-target-1',
    to_node_name: 'Mac Mini Demo',
    scope: FULL_CONTROL_SCOPE_BUNDLE
  });
  assert.equal(c1.ok, true);
  assert.equal(c1.request.from_tailscale_ip, '100.64.0.10');
  assert.deepEqual(c1.request.scopes, [...FULL_CONTROL_SCOPES]);

  // PIN resolution transitions pending -> resolved_by_pin
  const resolved = mgr.resolvePendingByPin({ from_node_id: 'mac-req-1', to_node_id: 'mac-target-1' });
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].status, 'resolved_by_pin');

  // Expiry after 60s
  const c2 = mgr.createRequest({
    from_node_id: 'mac-req-2',
    from_node_name: 'Other Mac',
    to_node_id: 'mac-target-1',
    scope: FULL_CONTROL_SCOPE_BUNDLE
  });
  assert.equal(c2.ok, true);
  now += 61_000;
  mgr.pruneExpired();
  assert.equal(mgr.getById(c2.request.request_id).status, 'expired');

  // control-acl full_control implications
  const cfg = {
    nodeId: 'mac-target-1',
    trustedPeers: { 'mac-req-1': { nodeId: 'mac-req-1', nodeName: 'MacBook Demo' } },
    controlPermissions: {}
  };
  grantPeerControl(cfg, {
    nodeId: 'mac-req-1',
    nodeName: 'MacBook Demo',
    scopes: [FULL_CONTROL_SCOPE_BUNDLE],
    fullAdmin: true,
    remember: true
  });
  assert.equal(isPeerControlAllowed(cfg, 'mac-req-1'), true);
  assert.equal(isPeerFullAdminAllowed(cfg, 'mac-req-1'), true);
  assert.equal(isPeerScopeAllowed(cfg, 'mac-req-1', 'control.all'), true);
  for (const sc of FULL_CONTROL_SCOPES) {
    assert.equal(isPeerScopeAllowed(cfg, 'mac-req-1', sc), true, `scope ${sc} implied`);
  }
});

test('MacVncTunnelManager opens ssh-tailscale tunnel, reuses it, closes cleanly, and falls back to ws-relay', async () => {
  let killed = 0;
  const mockSpawnOk = () => {
    const proc = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.kill = () => { killed += 1; proc.emit('exit', 0); };
    return proc;
  };
  const mgrOk = new MacVncTunnelManager({
    spawnFn: mockSpawnOk,
    probeTcpFn: async () => true
  });
  const t1 = await mgrOk.openTunnel({
    targetNodeId: 'mac-node-1',
    targetHost: '100.64.0.10',
    sshUser: 'demo-user'
  });
  assert.equal(t1.ok, true);
  assert.equal(t1.mode, 'ssh-tailscale');
  assert.match(t1.vncUri, /^vnc:\/\/127\.0\.0\.1:\d+$/);

  const t2 = await mgrOk.openTunnel({
    targetNodeId: 'mac-node-1',
    targetHost: '100.64.0.10',
    sshUser: 'demo-user'
  });
  assert.equal(t2.reused, true);
  assert.equal(t2.tunnelId, t1.tunnelId);
  assert.deepEqual(mgrOk.closeTunnel(t1.tunnelId), { ok: true, closedCount: 1 });
  assert.equal(killed, 1);

  const mockSpawnFail = () => {
    const proc = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.kill = () => {};
    setImmediate(() => {
      proc.stderr.emit('data', Buffer.from('Permission denied (publickey).'));
      proc.emit('exit', 255);
    });
    return proc;
  };
  const mgrFallback = new MacVncTunnelManager({
    spawnFn: mockSpawnFail,
    probeTcpFn: async () => false
  });
  const tf = await mgrFallback.openTunnel({
    targetNodeId: 'mac-node-2',
    targetHost: '100.64.0.11',
    sshUser: 'demo-user',
    wsRelayTarget: { host: '100.64.0.11', port: 5900 }
  });
  assert.equal(tf.ok, true);
  assert.equal(tf.mode, 'ws-relay');
  assert.match(tf.wsPath, /^\/ws\/vnc-tunnel\?tunnelId=/);
  mgrFallback.closeAll();
});

test('isolated HTTP smoke test covers macOS readiness, volumes, fs/move, vnc-tunnel/list, and access-requests', async () => {
  const dataDir = makeTempDir('tunlink-macos-srv-');
  const port = await getFreePort();
  const discPort = await getFreePort();
  const child = spawn(process.execPath, [path.resolve('src/server.mjs')], {
    env: {
      ...process.env,
      TUNLINK_DATA_DIR: dataDir,
      TUNLINK_PORT: String(port),
      TUNLINK_DISCOVERY_PORT: String(discPort),
      TUNLINK_NODE_NAME: 'mac-smoke-node'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(800) });
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(ready, true, 'isolated server should become healthy');

    const rReadiness = await fetch(`${base}/api/macos/readiness`);
    assert.equal(rReadiness.status, 200);
    const jReadiness = await rReadiness.json();
    assert.equal(jReadiness.ok, true);
    assert.equal(jReadiness.supported, false);

    const rVols = await fetch(`${base}/api/macos/volumes`);
    assert.equal(rVols.status, 200);
    const jVols = await rVols.json();
    assert.equal(jVols.ok, true);
    assert.deepEqual(jVols.volumes, []);

    const srcFile = path.join(dataDir, 'move-src.txt');
    const dstFile = path.join(dataDir, 'move-dst.txt');
    fs.writeFileSync(srcFile, 'move-smoke', 'utf8');
    const rMove = await fetch(`${base}/api/mesh/fs/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ srcPath: srcFile, dstPath: dstFile })
    });
    assert.equal(rMove.status, 200);
    const jMove = await rMove.json();
    assert.equal(jMove.ok, true);
    assert.equal(fs.existsSync(srcFile), false);
    assert.equal(fs.readFileSync(dstFile, 'utf8'), 'move-smoke');

    const rTunnels = await fetch(`${base}/api/macos/vnc-tunnel/list`);
    assert.equal(rTunnels.status, 200);
    const jTunnels = await rTunnels.json();
    assert.equal(jTunnels.ok, true);
    assert.deepEqual(jTunnels.tunnels, []);

    const rReqs = await fetch(`${base}/api/access-requests`);
    assert.equal(rReqs.status, 200);
    const jReqs = await rReqs.json();
    assert.equal(jReqs.ok, true);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 3000);
      child.once('exit', () => { clearTimeout(t); resolve(); });
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
