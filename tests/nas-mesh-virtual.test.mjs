import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-nasmesh-data-'));
process.env.TUNLINK_DATA_DIR = tmpDataDir;

const {
  isTailscaleCgnatIp,
  isLoopbackIp,
  isMeshOrLoopbackRemoteAddress,
  resolveSafeBindHosts,
  TailscaleMeshProvider,
  FallbackMeshProvider,
  createMeshProvider
} = await import('../src/mesh-provider.mjs');
const { NasMeshRegistry, normalizeVolumeRecord } = await import('../src/nas-mesh-registry.mjs');
const { buildMountScripts } = await import('../src/nas-mount-helper.mjs');
const {
  REPLICATION_SCHEMA_VERSION,
  validateReplicationJob,
  buildRcloneReplicationCommand,
  NasReplicationStore
} = await import('../src/nas-replication-schema.mjs');
const {
  LocalNasHost,
  evaluateOsDiskGuard,
  detectOsOnPartition,
  scanLocalDisks,
  parseRangeHeader
} = await import('../src/nas-host.mjs');
const { CloudHubManager } = await import('../src/cloud-hub.mjs');

function rawHttpRequest({ port, method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, method, path: reqPath, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks)
        }));
      }
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

test('MeshProvider: CGNAT IP check, safe bind hosts (never 0.0.0.0 by default), and enroll hook', async () => {
  assert.equal(isTailscaleCgnatIp('100.64.0.1'), true);
  assert.equal(isTailscaleCgnatIp('100.127.255.254'), true);
  assert.equal(isTailscaleCgnatIp('::ffff:100.88.1.5'), true);
  assert.equal(isTailscaleCgnatIp('100.63.255.255'), false);
  assert.equal(isTailscaleCgnatIp('100.128.0.1'), false);
  assert.equal(isTailscaleCgnatIp('192.168.1.5'), false);
  assert.equal(isTailscaleCgnatIp('0.0.0.0'), false);

  assert.equal(isLoopbackIp('127.0.0.1'), true);
  assert.equal(isLoopbackIp('::1'), true);
  assert.equal(isLoopbackIp('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackIp('192.168.1.10'), false);

  assert.equal(isMeshOrLoopbackRemoteAddress('100.88.1.5'), true);
  assert.equal(isMeshOrLoopbackRemoteAddress('::ffff:100.88.1.5'), true);
  assert.equal(isMeshOrLoopbackRemoteAddress('127.0.0.1'), true);
  assert.equal(isMeshOrLoopbackRemoteAddress('192.168.1.50'), false);
  assert.equal(isMeshOrLoopbackRemoteAddress('8.8.8.8'), false);

  const planMesh = resolveSafeBindHosts({ meshIp: '100.88.1.5', bindAllOverride: false });
  assert.deepEqual(planMesh.hosts, ['100.88.1.5', '127.0.0.1']);
  assert.equal(planMesh.hosts.includes('0.0.0.0'), false);
  assert.equal(planMesh.bindAll, false);

  const planRejectLan = resolveSafeBindHosts({ meshIp: '192.168.1.5', bindAllOverride: false });
  assert.deepEqual(planRejectLan.hosts, ['127.0.0.1']);
  assert.equal(planRejectLan.warning, 'IGNORED_NON_MESH_IP');

  const planOverride = resolveSafeBindHosts({ meshIp: '100.88.1.5', bindAllOverride: true });
  assert.deepEqual(planOverride.hosts, ['0.0.0.0']);
  assert.equal(planOverride.bindAll, true);

  const tsProvider = new TailscaleMeshProvider({
    detectTailscaleFn: async () => ({
      installed: true,
      running: true,
      backendState: 'Running',
      selfIp: '100.90.2.3',
      dnsName: 'node-a.ts.net',
      peers: [{ name: 'node-b', ip: '100.90.2.4', online: true }]
    })
  });
  const status = await tsProvider.getStatus();
  assert.equal(status.online, true);
  assert.equal(status.meshIp, '100.90.2.3');
  const enroll = await tsProvider.enroll({ authKey: 'tskey-auth-demo', controlUrl: 'https://hs.example.com', hostname: 'mac studio' });
  assert.equal(enroll.ok, true);
  assert.equal(enroll.provider, 'headscale');
  assert.ok(enroll.commandHint.includes('--login-server=https://hs.example.com'));
  assert.equal(enroll.commandHint.includes('tskey-auth-demo'), false);

  const fb = createMeshProvider({ kind: 'relay' });
  assert.ok(fb instanceof FallbackMeshProvider);
  assert.equal((await fb.getMeshIp()), '');
});

test('NasMeshRegistry: offline non-blocking listing, heartbeat timeout, and cache persistence', () => {
  let fakeNow = 1_700_000_000_000;
  const regDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-reg-test-'));
  try {
    const reg = new NasMeshRegistry({
      dataDir: regDir,
      heartbeatTimeoutMs: 60_000,
      nowFn: () => fakeNow,
      getSelfNodeId: () => 'node-self',
      getSelfVolumes: () => [
        {
          node_id: 'node-self',
          volume_id: 'local-hdd',
          label: 'Local HDD',
          share_path: '/media/tun/HDD',
          fs_type: 'ext4',
          total_bytes: 2_000_000_000_000,
          free_bytes: 1_500_000_000_000,
          access_mode: 'rw',
          protocols: ['webdav', 'http'],
          mesh_ip: '100.64.1.1',
          port: 48790,
          status: 'online'
        }
      ]
    });

    const nodeOnline = {
      nodeId: 'node-peer-a',
      nodeName: 'Node-A',
      online: true,
      tailscaleIp: '100.64.1.2',
      lastSync: fakeNow,
      nasVolumes: [
        {
          volume_id: 'media',
          label: 'Media Share',
          share_path: '/mnt/media',
          fs_type: 'ext4',
          total_bytes: 1000,
          free_bytes: 500,
          access_mode: 'ro',
          port: 48790
        }
      ]
    };

    const res1 = reg.listVolumes({ nodes: [nodeOnline] });
    assert.equal(res1.summary.total, 2);
    assert.equal(res1.summary.online, 2);
    assert.equal(res1.summary.offline, 0);

    // Advance clock past heartbeat TTL -> peer volume flips offline without blocking self volume
    fakeNow += 65_000;
    const res2 = reg.listVolumes({ nodes: [] });
    assert.equal(res2.summary.total, 2);
    assert.equal(res2.summary.online, 1);
    assert.equal(res2.summary.offline, 1);
    const peerVol = res2.volumes.find((v) => v.node_id === 'node-peer-a');
    assert.equal(peerVol.status, 'offline');
    assert.ok(peerVol.last_seen);
    assert.throws(() => reg.assertWriteAllowed(peerVol), (e) => e.statusCode === 403 && e.code === 'NAS_READ_ONLY');

    // Explicit disconnect marks offline immediately
    reg.markNodeOffline('node-peer-a', 'SLEEP');
    const res3 = reg.listVolumes({ nodes: [] });
    assert.equal(res3.volumes.find((v) => v.node_id === 'node-peer-a').status, 'offline');

    // Fresh instance loads offline cache from disk (survives restart/dual-boot)
    const regReloaded = new NasMeshRegistry({
      dataDir: regDir,
      heartbeatTimeoutMs: 60_000,
      nowFn: () => fakeNow,
      getSelfNodeId: () => 'node-self',
      getSelfVolumes: () => []
    });
    const reloadedList = regReloaded.listVolumes({ nodes: [] });
    assert.equal(reloadedList.volumes.length, 1);
    assert.equal(reloadedList.volumes[0].status, 'offline');

    const norm = normalizeVolumeRecord({ node_id: 'n1', volume_id: 'v1', access_mode: 'ro' });
    assert.deepEqual(norm.protocols, ['webdav', 'http']);
    assert.equal(norm.access_mode, 'ro');
  } finally {
    fs.rmSync(regDir, { recursive: true, force: true });
  }
});

test('LocalNasHost unified FS: path traversal, symlink escape, RO ACL, Range headers, resumable upload, mesh listener & OS-disk guard', async () => {
  const shareRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-meshfs-root-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-meshfs-outside-'));
  const uploadTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-meshfs-up-'));
  fs.writeFileSync(path.join(shareRoot, 'sample.txt'), '0123456789ABCDEF', 'utf8');
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET', 'utf8');

  let symlinkCreated = false;
  try {
    fs.symlinkSync(outsideDir, path.join(shareRoot, 'sym-escape'));
    symlinkCreated = true;
  } catch {}

  const cfg = { nodeId: 'node-local', nodeName: 'Local-Test', httpPort: 48788, nasMeshPort: 0 };
  const cloudHub = new CloudHubManager({ getConfig: () => cfg, saveConfig: () => {} });
  const nasHost = new LocalNasHost({
    cloudHub,
    getConfig: () => cfg,
    getPrimaryLanIp: () => '127.0.0.1',
    uploadTempDir: uploadTmp,
    bypassOsDiskCheckForTest: true
  });

  // Strict OS-free partition guardrail check (ignores allowOsDisk override)
  const strictNasHost = new LocalNasHost({
    cloudHub,
    getConfig: () => cfg,
    getPrimaryLanIp: () => '127.0.0.1',
    uploadTempDir: uploadTmp
  });
  if (process.platform !== 'win32') {
    const rootGuard = evaluateOsDiskGuard('/');
    assert.equal(rootGuard.isOsDisk, true);
    assert.equal(rootGuard.isOsSystemRoot, true);
    assert.ok(rootGuard.osName.length > 0);
    assert.throws(
      () => strictNasHost.upsertShare({ rootPath: '/', name: 'Bad Root', slug: 'bad-root', allowOsDisk: true }),
      (e) => e.code === 'NAS_OS_DISK_GUARD' && e.statusCode === 400
    );
    const subGuard = evaluateOsDiskGuard(shareRoot);
    assert.equal(subGuard.isOsDisk, true);
    assert.equal(subGuard.isOsSystemRoot, false);
    assert.ok(subGuard.warning.length > 0);
    assert.throws(
      () => strictNasHost.upsertShare({ rootPath: shareRoot, name: 'Bad Sub', slug: 'bad-sub', allowOsDisk: true }),
      (e) => e.code === 'NAS_OS_DISK_GUARD' && e.statusCode === 400
    );
  }

  const created = nasHost.upsertShare({
    rootPath: shareRoot,
    name: 'Test Volume',
    slug: 'test-vol',
    username: 'u',
    password: 'p',
    autoRegisterHub: false
  });
  assert.equal(created.ok, true);
  if (process.platform !== 'win32') {
    assert.equal(created.isOsDisk, true);
    assert.ok(created.osDiskWarning.length > 0);
  }

  // Advertised volume schema check
  const vols = nasHost.getAdvertisedVolumes({ nodeId: 'node-local', nodeName: 'Local-Test', meshIp: '100.80.1.2', port: 48790 });
  assert.equal(vols.length, 1);
  assert.equal(vols[0].volume_id, 'test-vol');
  assert.equal(vols[0].mesh_ip, '100.80.1.2');
  assert.equal(vols[0].access_mode, 'rw');
  assert.deepEqual(vols[0].protocols, ['webdav', 'http']);

  // Dedicated mesh listener bound to loopback (since no real 100.x interface assumed in test env)
  const listenerInfo = await nasHost.startMeshListeners({
    meshIp: '192.168.1.99', // must be ignored!
    port: 0,
    bindAllOverride: false,
    authenticatePeerFn: (req) => (req.headers.authorization === 'Bearer valid-peer'
      ? { ok: true, peerNodeId: 'node-peer' }
      : { ok: false, code: 'UNAUTHORIZED', error: 'Unauthorized' })
  });
  assert.equal(listenerInfo.running, true);
  assert.deepEqual(listenerInfo.hosts, ['127.0.0.1']);
  assert.equal(listenerInfo.hosts.includes('0.0.0.0'), false);
  assert.equal(listenerInfo.hosts.includes('192.168.1.99'), false);

  try {
    const authHdr = { Authorization: 'Bearer valid-peer' };

    // Unauth rejected -> 401
    const unauth = await rawHttpRequest({ port: listenerInfo.port, reqPath: '/api/nas/fs/test-vol/' });
    assert.equal(unauth.status, 401);

    // Directory JSON listing
    const listRes = await rawHttpRequest({ port: listenerInfo.port, reqPath: '/api/nas/fs/test-vol/', headers: authHdr });
    assert.equal(listRes.status, 200);
    const listJson = JSON.parse(listRes.body.toString('utf8'));
    assert.equal(listJson.ok, true);
    assert.ok(listJson.entries.some((e) => e.name === 'sample.txt'));

    // Path traversal blocked -> 403
    const trav1 = await rawHttpRequest({ port: listenerInfo.port, reqPath: '/api/nas/fs/test-vol/../secret.txt', headers: authHdr });
    assert.equal(trav1.status, 403);
    const trav2 = await rawHttpRequest({ port: listenerInfo.port, reqPath: '/api/nas/fs/test-vol/%2e%2e/secret.txt', headers: authHdr });
    assert.equal(trav2.status, 403);
    const trav3 = await rawHttpRequest({ port: listenerInfo.port, reqPath: '/api/nas/fs/test-vol/%252e%252e/secret.txt', headers: authHdr });
    assert.equal(trav3.status, 403);

    // Symlink escape blocked -> 403
    if (symlinkCreated) {
      const symRes = await rawHttpRequest({ port: listenerInfo.port, reqPath: '/api/nas/fs/test-vol/sym-escape/secret.txt', headers: authHdr });
      assert.equal(symRes.status, 403);
      assert.equal(JSON.parse(symRes.body.toString('utf8')).code, 'NAS_SANDBOX_VIOLATION');
    }

    // HTTP Range Requests (206 partial, suffix, 416 out-of-bounds)
    const range1 = await rawHttpRequest({
      port: listenerInfo.port,
      reqPath: '/api/nas/fs/test-vol/sample.txt',
      headers: { ...authHdr, Range: 'bytes=0-9' }
    });
    assert.equal(range1.status, 206);
    assert.equal(range1.headers['content-range'], 'bytes 0-9/16');
    assert.equal(range1.headers['accept-ranges'], 'bytes');
    assert.equal(range1.body.toString('utf8'), '0123456789');

    const rangeSuffix = await rawHttpRequest({
      port: listenerInfo.port,
      reqPath: '/api/nas/fs/test-vol/sample.txt',
      headers: { ...authHdr, Range: 'bytes=-5' }
    });
    assert.equal(rangeSuffix.status, 206);
    assert.equal(rangeSuffix.headers['content-range'], 'bytes 11-15/16');
    assert.equal(rangeSuffix.body.toString('utf8'), 'BCDEF');

    const rangeBad = await rawHttpRequest({
      port: listenerInfo.port,
      reqPath: '/api/nas/fs/test-vol/sample.txt',
      headers: { ...authHdr, Range: 'bytes=99999-' }
    });
    assert.equal(rangeBad.status, 416);
    assert.equal(rangeBad.headers['content-range'], 'bytes */16');

    assert.deepEqual(parseRangeHeader('bytes=2-5', 16), { invalid: false, start: 2, end: 5 });

    // Resumable chunked upload: init -> chunk 0 -> status -> wrong offset (409) -> chunk 1 -> complete
    const payloadBuf = crypto.randomBytes(12000);
    const expectedHash = crypto.createHash('sha256').update(payloadBuf).digest('hex');
    const chunk0 = payloadBuf.subarray(0, 5000);
    const chunk1 = payloadBuf.subarray(5000);

    const initRes = await rawHttpRequest({
      port: listenerInfo.port,
      method: 'POST',
      reqPath: '/api/nas/fs/test-vol/.upload/init',
      headers: { ...authHdr, 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetPath: 'nested/video.bin', totalBytes: payloadBuf.length, chunkSize: 5000 })
    });
    assert.equal(initRes.status, 201);
    const { uploadId } = JSON.parse(initRes.body.toString('utf8'));

    const ch0Res = await rawHttpRequest({
      port: listenerInfo.port,
      method: 'PUT',
      reqPath: `/api/nas/fs/test-vol/.upload/chunk?uploadId=${uploadId}&offset=0`,
      headers: { ...authHdr, 'Content-Length': String(chunk0.length) },
      body: chunk0
    });
    assert.equal(ch0Res.status, 200);
    assert.equal(JSON.parse(ch0Res.body.toString('utf8')).receivedBytes, 5000);

    const stRes = await rawHttpRequest({
      port: listenerInfo.port,
      reqPath: `/api/nas/fs/test-vol/.upload/status?uploadId=${uploadId}`,
      headers: authHdr
    });
    assert.equal(stRes.status, 200);
    assert.equal(JSON.parse(stRes.body.toString('utf8')).receivedBytes, 5000);

    const mismatchRes = await rawHttpRequest({
      port: listenerInfo.port,
      method: 'PUT',
      reqPath: `/api/nas/fs/test-vol/.upload/chunk?uploadId=${uploadId}&offset=100`,
      headers: { ...authHdr, 'Content-Length': '3' },
      body: Buffer.from('bad')
    });
    assert.equal(mismatchRes.status, 409);
    assert.equal(JSON.parse(mismatchRes.body.toString('utf8')).expectedOffset, 5000);

    const ch1Res = await rawHttpRequest({
      port: listenerInfo.port,
      method: 'PUT',
      reqPath: `/api/nas/fs/test-vol/.upload/chunk?uploadId=${uploadId}&offset=5000`,
      headers: { ...authHdr, 'Content-Length': String(chunk1.length) },
      body: chunk1
    });
    assert.equal(ch1Res.status, 200);

    const compRes = await rawHttpRequest({
      port: listenerInfo.port,
      method: 'POST',
      reqPath: '/api/nas/fs/test-vol/.upload/complete',
      headers: { ...authHdr, 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId })
    });
    assert.equal(compRes.status, 200);
    const written = fs.readFileSync(path.join(shareRoot, 'nested', 'video.bin'));
    assert.equal(crypto.createHash('sha256').update(written).digest('hex'), expectedHash);

    // ACL enforcement: switch to read-only -> rejects PUT, mkdir, DELETE, .upload/init with 403 NAS_READ_ONLY
    nasHost.toggleShare(created.share.id, { readOnly: true });
    for (const reqSpec of [
      { method: 'PUT', reqPath: '/api/nas/fs/test-vol/blocked.txt', body: Buffer.from('nope') },
      { method: 'POST', reqPath: '/api/nas/fs/test-vol/newdir?action=mkdir' },
      { method: 'DELETE', reqPath: '/api/nas/fs/test-vol/sample.txt' },
      { method: 'POST', reqPath: '/api/nas/fs/test-vol/.upload/init', body: Buffer.from(JSON.stringify({ targetPath: 'x.bin' })) }
    ]) {
      const r = await rawHttpRequest({ port: listenerInfo.port, headers: authHdr, ...reqSpec });
      assert.equal(r.status, 403);
      assert.equal(JSON.parse(r.body.toString('utf8')).code, 'NAS_READ_ONLY');
    }

    // Reads still succeed when read-only
    const roRead = await rawHttpRequest({ port: listenerInfo.port, reqPath: '/api/nas/fs/test-vol/sample.txt', headers: authHdr });
    assert.equal(roRead.status, 200);
  } finally {
    await nasHost.stopMeshListeners();
    fs.rmSync(shareRoot, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
    fs.rmSync(uploadTmp, { recursive: true, force: true });
  }
});

test('Mount helper scripts: cross-platform commands, --read-only flag, and shell-safe quoting', () => {
  const roScripts = buildMountScripts({
    volume: {
      node_id: 'node-a',
      volume_id: 'media-hdd',
      access_mode: 'ro',
      mesh_ip: '100.88.1.9',
      port: 48790
    },
    username: "user'quote",
    passwordPlaceholder: '<PASS>'
  });
  assert.equal(roScripts.webdavUrl, 'http://100.88.1.9:48790/dav/media-hdd');
  assert.ok(roScripts.windows.rcloneCmd.includes('--read-only'));
  assert.ok(roScripts.linux.rcloneCmd.includes('--read-only'));
  assert.ok(roScripts.linux.davfs2Cmd.includes('-o ro'));
  assert.ok(roScripts.macos.rcloneCmd.includes('--read-only'));
  assert.ok(roScripts.macos.mountWebdavCmd.includes('-o rdonly'));
  assert.ok(roScripts.linux.rcloneCmd.includes("'user'\\''quote'"));
  assert.ok(roScripts.windows.powershellScript.includes("'user''quote'"));
});

test('Phase 2 replication schema validation, rclone preview command, and persistent store', () => {
  assert.equal(REPLICATION_SCHEMA_VERSION, 1);

  const valid = validateReplicationJob({
    name: 'Nightly HDD Mirror',
    mode: 'one-way',
    schedule: '0 3 * * *',
    source: { node_id: 'mac-studio', volume_id: 'primary', sub_path: 'photos' },
    target: { node_id: 'ubun-hdd', volume_id: 'backup-2tb', sub_path: 'mirror/photos' },
    exclude_globs: ['*.tmp', '.DS_Store'],
    bandwidth_limit_mbps: 25,
    dry_run: true
  });
  assert.equal(valid.ok, true);
  const cmd = buildRcloneReplicationCommand(valid.job);
  assert.ok(cmd.startsWith('rclone sync '));
  assert.ok(cmd.includes('--dry-run'));
  assert.ok(cmd.includes('--bwlimit 25M'));
  assert.ok(cmd.includes("--exclude '*.tmp'"));

  const twoWay = validateReplicationJob({
    name: 'Docs Two-Way',
    mode: 'two-way',
    conflict_policy: 'newer',
    source: { node_id: 'node-a', volume_id: 'docs' },
    target: { node_id: 'node-b', volume_id: 'docs' }
  });
  assert.equal(twoWay.ok, true);
  assert.ok(buildRcloneReplicationCommand(twoWay.job).includes('rclone bisync'));
  assert.ok(buildRcloneReplicationCommand(twoWay.job).includes('--conflict-resolve newer'));

  assert.equal(validateReplicationJob({ name: 'Bad', mode: 'three-way', source: { node_id: 'a', volume_id: 'v' }, target: { node_id: 'b', volume_id: 'v' } }).ok, false);
  assert.equal(validateReplicationJob({ name: 'Same', source: { node_id: 'a', volume_id: 'v' }, target: { node_id: 'a', volume_id: 'v' } }).ok, false);
  assert.equal(validateReplicationJob({ name: 'Trav', source: { node_id: 'a', volume_id: 'v', sub_path: '../etc' }, target: { node_id: 'b', volume_id: 'v' } }).ok, false);

  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-repl-test-'));
  try {
    const store = new NasReplicationStore({ dataDir: storeDir });
    const saved = store.upsertJob({
      name: 'Backup Job',
      source: { node_id: 'a', volume_id: 'v1' },
      target: { node_id: 'b', volume_id: 'v2' }
    });
    assert.ok(saved.id.startsWith('repl-'));
    assert.equal(store.listJobs().length, 1);
    assert.equal(store.deleteJob(saved.id), true);
    assert.equal(store.listJobs().length, 0);
  } finally {
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});

test('OS-free partition enforcement, foreign OS detection, orange UI button, and peer Shared Drives sync', () => {
  const mkTmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const winPart = mkTmp('tunlink-os-win-');
  const linPart = mkTmp('tunlink-os-lin-');
  const macPart = mkTmp('tunlink-os-mac-');
  const dataPart = mkTmp('tunlink-os-data-');
  try {
    // 1. Foreign Windows partition
    fs.mkdirSync(path.join(winPart, 'Windows', 'System32'), { recursive: true });
    fs.mkdirSync(path.join(winPart, 'Data'), { recursive: true });
    const winRes = detectOsOnPartition(winPart, { isActiveOs: false });
    assert.equal(winRes.hasOs, true);
    assert.equal(winRes.osName, 'Windows');
    assert.equal(winRes.osKind, 'windows');

    // 2. Foreign Linux partition
    fs.mkdirSync(path.join(linPart, 'etc'), { recursive: true });
    fs.mkdirSync(path.join(linPart, 'usr', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(linPart, 'etc', 'os-release'), 'PRETTY_NAME="Fedora Linux 41"\n', 'utf8');
    const linRes = detectOsOnPartition(linPart, { isActiveOs: false });
    assert.equal(linRes.hasOs, true);
    assert.equal(linRes.osName, 'Fedora Linux 41');
    assert.equal(linRes.osKind, 'linux');

    // 3. Foreign macOS partition
    fs.mkdirSync(path.join(macPart, 'System', 'Library', 'CoreServices'), { recursive: true });
    fs.writeFileSync(
      path.join(macPart, 'System', 'Library', 'CoreServices', 'SystemVersion.plist'),
      '<plist><dict><key>ProductName</key><string>macOS</string><key>ProductVersion</key><string>15.2</string></dict></plist>',
      'utf8'
    );
    const macRes = detectOsOnPartition(macPart, { isActiveOs: false });
    assert.equal(macRes.hasOs, true);
    assert.equal(macRes.osName, 'macOS 15.2');
    assert.equal(macRes.osKind, 'macos');

    // 4. Clean dedicated data partition
    fs.mkdirSync(path.join(dataPart, 'Projects'), { recursive: true });
    const cleanRes = detectOsOnPartition(dataPart, { isActiveOs: false });
    assert.equal(cleanRes.hasOs, false);
    assert.equal(cleanRes.osName, '');

    // 5. scanLocalDisks includes OS root partition instead of hiding it
    const scanned = scanLocalDisks({ refresh: true });
    const osEntry = scanned.find((d) => d.path === (process.platform === 'win32' ? 'C:\\' : '/'));
    assert.ok(osEntry, 'OS root partition must be visible in scanLocalDisks');
    assert.equal(osEntry.isOsDisk, true);
    assert.equal(osEntry.nasAllowed, false);
    assert.ok(osEntry.osName.length > 0);

    // 6. UI renders orange disabled button with OS name and no allow-OS bypass checkbox
    const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
    const styleCss = fs.readFileSync(path.resolve('public/style.css'), 'utf8');
    const indexHtml = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
    assert.ok(appJs.includes('btn-nas-os-blocked'));
    assert.ok(appJs.includes('Chứa OS:'));
    assert.ok(appJs.includes('disabled aria-disabled="true"'));
    assert.ok(styleCss.includes('.btn-nas-os-blocked'));
    assert.ok(styleCss.includes('#f97316'));
    assert.equal(indexHtml.includes('nas-host-allow-os-disk'), false);
    assert.ok(indexHtml.includes('id="exp-shared-drives"'));

    // 7. CloudHub sync adds peer drives and prunes removed drives only for that peer
    const hub = new CloudHubManager({ getConfig: () => ({ nodeId: 'node-b', nodeName: 'May-B' }), saveConfig: () => {} });
    hub.applySwarmNasSyncPayload(
      {
        fromNodeId: 'node-a',
        fromNodeName: 'May-A',
        drives: [
          { syncId: 'sync-a-1', name: 'A1', webdavUrl: 'http://192.168.1.10:48788/dav/a1', username: 'u' },
          { syncId: 'sync-a-2', name: 'A2', webdavUrl: 'http://192.168.1.10:48788/dav/a2', username: 'u' }
        ]
      },
      { fromNodeId: 'node-a', fromNodeName: 'May-A' }
    );
    hub.applySwarmNasSyncPayload(
      {
        fromNodeId: 'node-c',
        fromNodeName: 'May-C',
        drives: [
          { syncId: 'sync-c-1', name: 'C1', webdavUrl: 'http://192.168.1.30:48788/dav/c1', username: 'u' }
        ]
      },
      { fromNodeId: 'node-c', fromNodeName: 'May-C' }
    );
    assert.equal(hub.vault.drives.filter((d) => d.kind === 'nas-webdav').length, 3);
    const pruned = hub.applySwarmNasSyncPayload(
      {
        fromNodeId: 'node-a',
        fromNodeName: 'May-A',
        pruneMissing: true,
        drives: [
          { syncId: 'sync-a-1', name: 'A1', webdavUrl: 'http://192.168.1.10:48788/dav/a1', username: 'u' }
        ]
      },
      { fromNodeId: 'node-a', fromNodeName: 'May-A' }
    );
    assert.equal(pruned.prunedCount, 1);
    const remainingIds = hub.vault.drives.filter((d) => d.kind === 'nas-webdav').map((d) => d.syncId).sort();
    assert.deepEqual(remainingIds, ['sync-a-1', 'sync-c-1']);

    // 8. NasMeshRegistry preserves lan_ip/http_port and clears peer volumes when empty array arrives
    const regDir = mkTmp('tunlink-reg-lan-');
    try {
      const reg = new NasMeshRegistry({ dataDir: regDir, getSelfNodeId: () => 'node-b', getSelfVolumes: () => [] });
      reg.ingestPeerVolumes('node-a', [
        { volume_id: 'nas-2tb', label: 'NAS 2TB', access_mode: 'rw', lan_ip: '192.168.1.10', http_port: 48788 }
      ], { online: true, nodeName: 'May-A', lanIp: '192.168.1.10', httpPort: 48788 });
      const list1 = reg.listVolumes({ nodes: [] });
      assert.equal(list1.volumes.length, 1);
      assert.equal(list1.volumes[0].lan_ip, '192.168.1.10');
      assert.equal(list1.volumes[0].http_port, 48788);
      reg.ingestPeerVolumes('node-a', [], { online: true, nodeName: 'May-A' });
      assert.equal(reg.listVolumes({ nodes: [] }).volumes.length, 0);
    } finally {
      fs.rmSync(regDir, { recursive: true, force: true });
    }
  } finally {
    for (const d of [winPart, linPart, macPart, dataPart]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
});

test.after(() => {
  try { fs.rmSync(tmpDataDir, { recursive: true, force: true }); } catch {}
});
