import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-nashost-data-'));
process.env.TUNLINK_DATA_DIR = tmpDataDir;

const {
  LocalNasHost,
  normalizeHostShareSlug,
  resolveSafeShareFsPath,
  getDiskSpaceInfo
} = await import('../src/nas-host.mjs');
const { CloudHubManager } = await import('../src/cloud-hub.mjs');
const {
  testWebdavConnection,
  webdavEnsureDir,
  webdavList,
  webdavReadFile,
  webdavWriteFile,
  webdavWriteStream,
  webdavDownloadToFile,
  webdavDelete
} = await import('../src/nas-webdav.mjs');

function startNasHttpServer(nasHost) {
  const server = http.createServer(async (req, res) => {
    const rawPath = String(req.url || '/').split('?')[0];
    if (rawPath === '/dav' || rawPath.startsWith('/dav/')) {
      return nasHost.handleWebdavRequest(req, res, rawPath);
    }
    res.writeHead(404);
    res.end('Not Found');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => server.close(done))
      });
    });
  });
}

test('normalizeHostShareSlug and resolveSafeShareFsPath enforce strict sandbox confinement', () => {
  assert.equal(normalizeHostShareSlug('NAS 2TB (F:)'), 'nas-2tb-f');
  assert.equal(normalizeHostShareSlug('Ổ đĩa Dữ Liệu'), 'o-dia-du-lieu');
  assert.equal(normalizeHostShareSlug('..'), 'nas-disk');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-nashost-sandbox-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-nashost-outside-'));
  try {
    const ok = resolveSafeShareFsPath(tmpRoot, ['docs', 'hello.txt']);
    assert.equal(ok.targetFs, path.join(path.resolve(tmpRoot), 'docs', 'hello.txt'));

    assert.throws(() => resolveSafeShareFsPath(tmpRoot, ['..', 'secret.txt']), (e) => e.code === 'NAS_SANDBOX_VIOLATION');
    assert.throws(() => resolveSafeShareFsPath(tmpRoot, ['C:\\Windows']), (e) => e.code === 'NAS_SANDBOX_VIOLATION');

    const space = getDiskSpaceInfo(tmpRoot);
    assert.equal(space.online, true);
    assert.ok(space.totalBytes > 0);

    // Symlink escape check (skip if OS denies unprivileged symlink)
    const linkPath = path.join(tmpRoot, 'escape-link');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideDir, linkPath, 'junction');
      symlinkCreated = true;
    } catch {}
    if (symlinkCreated) {
      assert.throws(
        () => resolveSafeShareFsPath(tmpRoot, ['escape-link', 'leak.txt']),
        (e) => e.code === 'NAS_SANDBOX_VIOLATION'
      );
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('LocalNasHost full RFC 4918 WebDAV, security, read-only, Swarm sync, and non-destructive delete', async () => {
  const shareRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-nashost-disk-'));
  const workTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-nashost-work-'));
  fs.writeFileSync(path.join(shareRoot, 'preexisting.txt'), 'keep-me-forever', 'utf8');

  let cfg = { nodeId: 'node-alpha001', nodeName: 'May-Chinh', httpPort: 48788, activeModel: 'qwen3.6:latest' };
  const cloudHub = new CloudHubManager({ getConfig: () => cfg, saveConfig: () => {} });
  let srv = null;

  try {
    const nasHost = new LocalNasHost({
      cloudHub,
      getConfig: () => cfg,
      getPrimaryLanIp: () => '192.168.1.99',
      getPublicUrl: () => 'https://demo.example.com',
      getSelfSlot: () => 1,
      bypassOsDiskCheckForTest: true
    });
    srv = await startNasHttpServer(nasHost);
    cfg.httpPort = srv.port;

    const created = nasHost.upsertShare({
      rootPath: shareRoot,
      name: 'NAS 2TB (F:)',
      slug: 'f-nas-2tb',
      username: 'nasadmin',
      password: 'strong-local-nas-password',
      autoRegisterHub: true,
      syncToSwarm: true
    });
    assert.equal(created.ok, true);
    assert.equal(created.share.slug, 'f-nas-2tb');
    assert.equal('passwordEnc' in created.share, false);
    assert.equal('password' in created.share, false);
    assert.ok(created.drive && created.drive.localHostShareId === created.share.id);

    // Vault on disk must NEVER store plaintext password
    const vaultRaw = fs.readFileSync(path.join(tmpDataDir, 'cloud-hub.vault.json'), 'utf8');
    assert.equal(vaultRaw.includes('strong-local-nas-password'), false);

    // CloudHub public state exposes count without exposing secrets
    const hubState = await cloudHub.getPublicState();
    assert.equal(hubState.nasHostSharesCount, 1);
    assert.equal(JSON.stringify(hubState).includes('strong-local-nas-password'), false);

    // Wrong auth -> 401
    const unauthRes = await fetch(`${srv.baseUrl}/dav/f-nas-2tb/`, {
      headers: { Authorization: `Basic ${Buffer.from('nasadmin:wrong-pass').toString('base64')}` }
    });
    assert.equal(unauthRes.status, 401);

    const authHdr = `Basic ${Buffer.from('nasadmin:strong-local-nas-password').toString('base64')}`;

    // Compatible with TunLink's own WebDAV client
    const davCfg = {
      url: `${srv.baseUrl}/dav/f-nas-2tb`,
      basePath: '',
      username: 'nasadmin',
      password: 'strong-local-nas-password'
    };
    const conn = await testWebdavConnection(davCfg);
    assert.equal(conn.ok, true);
    assert.equal(conn.status, 207);

    await webdavEnsureDir(davCfg, 'projects/alpha');
    await webdavWriteFile(davCfg, 'projects/alpha/readme.md', 'Hello Local NAS!');
    const listing = await webdavList(davCfg, 'projects/alpha');
    assert.equal(listing.length, 1);
    assert.equal(listing[0].name, 'readme.md');
    const readRes = await webdavReadFile(davCfg, 'projects/alpha/readme.md');
    assert.equal(readRes.content, 'Hello Local NAS!');

    // Streaming 2MB binary upload + download with SHA-256 verification
    const bigBuf = crypto.randomBytes(2 * 1024 * 1024 + 55);
    const bigHash = crypto.createHash('sha256').update(bigBuf).digest('hex');
    const srcBin = path.join(workTmp, 'big.bin');
    fs.writeFileSync(srcBin, bigBuf);
    await webdavWriteStream(davCfg, 'projects/alpha/big.bin', srcBin);
    const dlBin = path.join(workTmp, 'dl.bin');
    await webdavDownloadToFile(davCfg, 'projects/alpha/big.bin', dlBin);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(dlBin)).digest('hex'), bigHash);

    // HTTP Range (206 Partial Content)
    const rangeRes = await fetch(`${srv.baseUrl}/dav/f-nas-2tb/projects/alpha/readme.md`, {
      headers: { Authorization: authHdr, Range: 'bytes=6-10' }
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(await rangeRes.text(), 'Local');

    // COPY, MOVE, PROPPATCH, LOCK, UNLOCK
    const copyRes = await fetch(`${srv.baseUrl}/dav/f-nas-2tb/projects/alpha/readme.md`, {
      method: 'COPY',
      headers: { Authorization: authHdr, Destination: `${srv.baseUrl}/dav/f-nas-2tb/projects/alpha/readme-copy.md` }
    });
    assert.equal(copyRes.status, 201);
    const moveRes = await fetch(`${srv.baseUrl}/dav/f-nas-2tb/projects/alpha/readme-copy.md`, {
      method: 'MOVE',
      headers: { Authorization: authHdr, Destination: '/dav/f-nas-2tb/projects/alpha/readme-moved.md' }
    });
    assert.equal(moveRes.status, 201);
    assert.equal((await webdavReadFile(davCfg, 'projects/alpha/readme-moved.md')).content, 'Hello Local NAS!');

    const lockRes = await fetch(`${srv.baseUrl}/dav/f-nas-2tb/projects/alpha/readme-moved.md`, {
      method: 'LOCK',
      headers: { Authorization: authHdr, 'Content-Type': 'application/xml' },
      body: '<?xml version="1.0"?><D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope></D:lockinfo>'
    });
    assert.equal(lockRes.status, 200);
    const lockTok = lockRes.headers.get('lock-token');
    assert.ok(lockTok);

    const unlockRes = await fetch(`${srv.baseUrl}/dav/f-nas-2tb/projects/alpha/readme-moved.md`, {
      method: 'UNLOCK',
      headers: { Authorization: authHdr, 'Lock-Token': lockTok }
    });
    assert.equal(unlockRes.status, 204);

    const propPatchRes = await fetch(`${srv.baseUrl}/dav/f-nas-2tb/projects/alpha/readme-moved.md`, {
      method: 'PROPPATCH',
      headers: { Authorization: authHdr, 'Content-Type': 'application/xml' },
      body: '<?xml version="1.0"?><D:propertyupdate xmlns:D="DAV:"/>'
    });
    assert.equal(propPatchRes.status, 207);

    // Slot prefix rewriting via x-tunlink-dav-prefix
    const prefRes = await fetch(`${srv.baseUrl}/dav/f-nas-2tb/`, {
      method: 'PROPFIND',
      headers: { Authorization: authHdr, Depth: '0', 'x-tunlink-dav-prefix': '/2' }
    });
    assert.equal(prefRes.status, 207);
    const prefXml = await prefRes.text();
    assert.ok(prefXml.includes('<D:href>/2/dav/f-nas-2tb/</D:href>'));

    // Cannot delete share root
    const delRootRes = await fetch(`${srv.baseUrl}/dav/f-nas-2tb/`, {
      method: 'DELETE',
      headers: { Authorization: authHdr }
    });
    assert.equal(delRootRes.status, 403);

    // Path traversal blocked over HTTP (raw socket path bypassing WHATWG URL client normalization)
    const travStatus = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: srv.port,
          path: '/dav/f-nas-2tb/%2e%2e/outside.txt',
          method: 'GET',
          headers: { Authorization: authHdr }
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        }
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(travStatus, 403);

    const doubleTravRes = await fetch(`${srv.baseUrl}/dav/f-nas-2tb/%252e%252e/outside.txt`, {
      headers: { Authorization: authHdr }
    });
    assert.equal(doubleTravRes.status, 403);

    // Read-only mode blocks writes while allowing reads
    nasHost.toggleShare(created.share.id, { readOnly: true });
    const roPutRes = await fetch(`${srv.baseUrl}/dav/f-nas-2tb/ro-blocked.txt`, {
      method: 'PUT',
      headers: { Authorization: authHdr },
      body: 'should fail'
    });
    assert.equal(roPutRes.status, 403);
    assert.equal((await webdavReadFile(davCfg, 'preexisting.txt')).content, 'keep-me-forever');
    nasHost.toggleShare(created.share.id, { readOnly: false });

    await webdavDelete(davCfg, 'projects/alpha/readme-moved.md');

    // Swarm sync payload rewrites local share URL to reachable LAN IP & encrypts password
    const syncPayload = cloudHub.exportSwarmNasSyncPayload('peer-secret-token-abc', { lanIp: '192.168.1.99' });
    assert.equal(syncPayload.drives.length, 1);
    assert.equal(syncPayload.drives[0].webdavUrl, `http://192.168.1.99:${srv.port}/dav/f-nas-2tb`);
    assert.ok(syncPayload.drives[0].passwordPeerEnc.startsWith('peer-enc:v1:'));
    assert.equal(JSON.stringify(syncPayload).includes('strong-local-nas-password'), false);

    // Deleting share NEVER deletes files on the physical disk!
    nasHost.deleteShare(created.share.id, { removeHubDrive: true });
    assert.equal(nasHost.listShares().length, 0);
    assert.equal(fs.readFileSync(path.join(shareRoot, 'preexisting.txt'), 'utf8'), 'keep-me-forever');
  } finally {
    if (srv) await srv.close();
    fs.rmSync(shareRoot, { recursive: true, force: true });
    fs.rmSync(workTmp, { recursive: true, force: true });
  }
});

test.after(() => {
  try { fs.rmSync(tmpDataDir, { recursive: true, force: true }); } catch {}
});
