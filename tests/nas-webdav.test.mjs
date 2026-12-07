import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-nas-test-'));
process.env.TUNLINK_DATA_DIR = tmpDataDir;

const {
  sanitizeNasRelPath,
  buildIsolatedSpaceRoot,
  deriveAgentKey,
  testWebdavConnection,
  webdavEnsureDir,
  webdavList,
  webdavReadFile,
  webdavWriteFile,
  webdavWriteStream,
  webdavDownloadToFile,
  webdavDelete,
  extractNasActionsFromReply,
  extractNasFolderCandidatesFromText
} = await import('../src/nas-webdav.mjs');
const { Readable } = await import('node:stream');
const { CloudHubManager } = await import('../src/cloud-hub.mjs');
const { isAllowedPortalSlotApiPath } = await import('../src/slots.mjs');

function xmlEscape(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function startMockWebdavServer({ authMode = 'basic', username = 'nasuser', password = 'nas-secret-password' } = {}) {
  const storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-webdav-srv-'));
  const nonce = crypto.randomBytes(8).toString('hex');
  const realm = 'TunLinkNAS';

  const checkAuth = (req, pathname) => {
    const hdr = String(req.headers.authorization || '');
    if (authMode === 'basic') {
      if (!hdr.startsWith('Basic ')) return false;
      const decoded = Buffer.from(hdr.slice(6), 'base64').toString('utf8');
      return decoded === `${username}:${password}`;
    }
    if (authMode === 'digest') {
      if (!hdr.startsWith('Digest ')) return false;
      const params = {};
      const re = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|([^,\s]+))/g;
      let m;
      while ((m = re.exec(hdr.slice(7))) !== null) {
        params[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : m[3];
      }
      if (params.username !== username || params.nonce !== nonce) return false;
      const ha1 = crypto.createHash('md5').update(`${username}:${realm}:${password}`).digest('hex');
      const ha2 = crypto.createHash('md5').update(`${req.method.toUpperCase()}:${params.uri || pathname}`).digest('hex');
      const expected = params.qop
        ? crypto.createHash('md5').update(`${ha1}:${nonce}:${params.nc}:${params.cnonce}:${params.qop}:${ha2}`).digest('hex')
        : crypto.createHash('md5').update(`${ha1}:${nonce}:${ha2}`).digest('hex');
      return params.response === expected;
    }
    return true;
  };

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    const rawPathname = reqUrl.pathname;
    if (!checkAuth(req, `${reqUrl.pathname}${reqUrl.search}`)) {
      if (authMode === 'digest') {
        res.writeHead(401, {
          'WWW-Authenticate': `Digest realm="${realm}", qop="auth", nonce="${nonce}", algorithm=MD5`
        });
      } else {
        res.writeHead(401, { 'WWW-Authenticate': `Basic realm="${realm}"` });
      }
      return res.end('Unauthorized');
    }

    const decodedPath = decodeURIComponent(rawPathname).replace(/^\/+/, '');
    const segments = decodedPath.split('/').filter(Boolean);
    if (segments.includes('..')) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    const targetFs = path.join(storeRoot, ...segments);
    const method = req.method.toUpperCase();

    if (method === 'OPTIONS') {
      res.writeHead(200, { DAV: '1, 2', Server: 'MockWebDAV/1.0', Allow: 'OPTIONS, PROPFIND, MKCOL, GET, PUT, DELETE' });
      return res.end();
    }

    if (method === 'MKCOL') {
      const parent = path.dirname(targetFs);
      if (!fs.existsSync(parent)) {
        res.writeHead(409);
        return res.end('Conflict');
      }
      if (fs.existsSync(targetFs)) {
        res.writeHead(405);
        return res.end('Already exists');
      }
      fs.mkdirSync(targetFs);
      res.writeHead(201);
      return res.end();
    }

    if (method === 'PROPFIND') {
      if (!fs.existsSync(targetFs)) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      const depth = String(req.headers.depth || '1');
      const st = fs.statSync(targetFs);
      const responses = [];
      const addResp = (hrefPath, statObj, name) => {
        const encodedHref = '/' + hrefPath.split('/').filter(Boolean).map(encodeURIComponent).join('/') + (statObj.isDirectory() ? '/' : '');
        responses.push(`
          <D:response>
            <D:href>${xmlEscape(encodedHref === '//' ? '/' : encodedHref)}</D:href>
            <D:propstat>
              <D:prop>
                <D:displayname>${xmlEscape(name)}</D:displayname>
                <D:resourcetype>${statObj.isDirectory() ? '<D:collection/>' : ''}</D:resourcetype>
                ${statObj.isDirectory() ? '' : `<D:getcontentlength>${statObj.size}</D:getcontentlength>`}
                <D:getlastmodified>${statObj.mtime.toUTCString()}</D:getlastmodified>
              </D:prop>
              <D:status>HTTP/1.1 200 OK</D:status>
            </D:propstat>
          </D:response>`);
      };
      addResp(decodedPath, st, segments[segments.length - 1] || '');
      if (st.isDirectory() && depth !== '0') {
        for (const ent of fs.readdirSync(targetFs, { withFileTypes: true })) {
          const childFs = path.join(targetFs, ent.name);
          const childRel = decodedPath ? `${decodedPath}/${ent.name}` : ent.name;
          addResp(childRel, fs.statSync(childFs), ent.name);
        }
      }
      const xml = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${responses.join('')}</D:multistatus>`;
      res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
      return res.end(xml);
    }

    if (method === 'PUT') {
      const parent = path.dirname(targetFs);
      if (!fs.existsSync(parent)) {
        res.writeHead(409);
        return res.end('Missing parent');
      }
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        fs.writeFileSync(targetFs, Buffer.concat(chunks));
        res.writeHead(201);
        res.end();
      });
      return;
    }

    if (method === 'GET') {
      if (!fs.existsSync(targetFs) || !fs.statSync(targetFs).isFile()) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      const data = fs.readFileSync(targetFs);
      res.writeHead(200, { 'Content-Length': String(data.length) });
      return res.end(data);
    }

    if (method === 'DELETE') {
      if (!fs.existsSync(targetFs)) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      fs.rmSync(targetFs, { recursive: true, force: true });
      res.writeHead(204);
      return res.end();
    }

    res.writeHead(405);
    res.end('Method Not Allowed');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        storeRoot,
        close: () =>
          new Promise((done) => {
            server.close(() => {
              try { fs.rmSync(storeRoot, { recursive: true, force: true }); } catch {}
              done();
            });
          })
      });
    });
  });
}

test('WebDAV client supports Basic & Digest auth, XML entity decoding, MKCOL/PUT/GET/LIST/DELETE', async () => {
  const srvBasic = await startMockWebdavServer({ authMode: 'basic', username: 'u1', password: 'p1' });
  const srvDigest = await startMockWebdavServer({ authMode: 'digest', username: 'u2', password: 'p2' });
  try {
    await webdavEnsureDir({ url: srvBasic.url, basePath: '', username: 'u1', password: 'p1' }, 'dav/root');
    const cfgBasic = { url: srvBasic.url, basePath: 'dav/root', username: 'u1', password: 'p1' };
    const tBasic = await testWebdavConnection(cfgBasic);
    assert.equal(tBasic.ok, true);
    assert.equal(tBasic.status, 207);

    await webdavWriteFile(cfgBasic, 'docs/R&D note.txt', 'hello basic webdav');
    const list = await webdavList(cfgBasic, 'docs');
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'R&D note.txt');
    const read = await webdavReadFile(cfgBasic, 'docs/R&D note.txt');
    assert.equal(read.content, 'hello basic webdav');

    const cfgDigest = { url: srvDigest.url, basePath: '', username: 'u2', password: 'p2' };
    const tDigest = await testWebdavConnection(cfgDigest);
    assert.equal(tDigest.ok, true);
    await webdavWriteFile(cfgDigest, 'alpha/memo.md', 'digest works');
    const readD = await webdavReadFile(cfgDigest, 'alpha/memo.md');
    assert.equal(readD.content, 'digest works');
    await webdavDelete(cfgDigest, 'alpha/memo.md');
    await assert.rejects(() => webdavReadFile(cfgDigest, 'alpha/memo.md'), (err) => err.code === 'NAS_NOT_FOUND');
  } finally {
    await srvBasic.close();
    await srvDigest.close();
  }
});

test('Path sanitization & isolated per-Local-AI space routing blocks traversal', () => {
  assert.throws(() => sanitizeNasRelPath('../other/secret.txt'), (e) => e.code === 'NAS_SANDBOX_VIOLATION');
  assert.throws(() => sanitizeNasRelPath('%2e%2e/secret.txt'), (e) => e.code === 'NAS_SANDBOX_VIOLATION');
  assert.throws(() => sanitizeNasRelPath('%252e%252e/secret.txt'), (e) => e.code === 'NAS_SANDBOX_VIOLATION');
  assert.throws(() => sanitizeNasRelPath('/etc/passwd'), (e) => e.code === 'NAS_SANDBOX_VIOLATION');
  assert.throws(() => sanitizeNasRelPath('C:\\Windows\\win.ini'), (e) => e.code === 'NAS_SANDBOX_VIOLATION');
  assert.throws(() => sanitizeNasRelPath('a\\..\\..\\b'), (e) => e.code === 'NAS_SANDBOX_VIOLATION');

  const keyA = deriveAgentKey({ engine: 'local-ai', model: 'qwen3.6:latest' });
  const keyB = deriveAgentKey({ engine: 'local-ai', model: 'llama3.2:8b' });
  assert.notEqual(keyA, keyB);

  const rootA = buildIsolatedSpaceRoot({ aiFolder: 'TunLink-AI-Space', nodeId: 'node-alpha001', nodeName: 'Node Alpha', agentKey: keyA });
  const rootB = buildIsolatedSpaceRoot({ aiFolder: 'TunLink-AI-Space', nodeId: 'node-alpha001', nodeName: 'Node Alpha', agentKey: keyB });
  const rootC = buildIsolatedSpaceRoot({ aiFolder: 'TunLink-AI-Space', nodeId: 'node-beta0002', nodeName: 'Node Beta', agentKey: keyA });
  assert.notEqual(rootA, rootB);
  assert.notEqual(rootA, rootC);
});

test('CloudHubManager: encrypts NAS password/tokens, enforces strict per-AI sandbox & shared scopes, rotates tokens, and syncs encrypted to Swarm', async () => {
  const srv = await startMockWebdavServer({ authMode: 'basic', username: 'nasadmin', password: 'super-secret-nas-pw' });
  try {
    let config = { nodeId: 'node-alpha001', nodeName: 'Node-Alpha', httpPort: 48788, activeModel: 'qwen3.6:latest' };
    const hub = new CloudHubManager({
      getConfig: () => config,
      saveConfig: () => {}
    });

    const nasDrive = hub.upsertNasDrive({
      provider: 'synology',
      name: 'Lab Synology',
      webdavUrl: srv.url,
      webdavBasePath: '',
      username: 'nasadmin',
      password: 'super-secret-nas-pw',
      defaultSpaceScope: 'private'
    });

    const pubState = await hub.getPublicState();
    const pubDrive = pubState.drives.find((d) => d.id === nasDrive.id);
    assert.ok(pubDrive);
    assert.equal(pubDrive.hasPassword, true);
    assert.equal('password' in pubDrive, false);
    assert.equal('passwordEnc' in pubDrive, false);

    // Raw vault file on disk must never contain plaintext password or space token
    const spAres = await hub.ensureLocalAiSpace({
      driveId: nasDrive.id,
      nodeId: 'node-alpha001',
      nodeName: 'Node-Alpha',
      engine: 'local-ai',
      model: 'qwen3.6:latest',
      scope: 'private',
      createFoldersOnNas: true
    });
    const spBres = await hub.ensureLocalAiSpace({
      driveId: nasDrive.id,
      nodeId: 'node-alpha001',
      nodeName: 'Node-Alpha',
      engine: 'local-ai',
      model: 'llama3.2:8b',
      scope: 'private+shared-ro',
      createFoldersOnNas: true
    });

    assert.ok(spAres.rawToken.startsWith('tlnas_'));
    assert.ok(spBres.rawToken.startsWith('tlnas_'));
    assert.notEqual(spAres.rawToken, spBres.rawToken);

    const vaultDisk = fs.readFileSync(path.join(tmpDataDir, 'cloud-hub.vault.json'), 'utf8');
    assert.equal(vaultDisk.includes('super-secret-nas-pw'), false);
    assert.equal(vaultDisk.includes(spAres.rawToken), false);
    assert.equal(vaultDisk.includes(spBres.rawToken), false);

    // Agent A writes & appends in its own private space
    await hub.executeScopedAiNasOp(spAres.rawToken, 'write', {
      area: 'private',
      path: 'memory/secret-a.txt',
      content: 'line-1-from-A'
    });
    await hub.executeScopedAiNasOp(spAres.rawToken, 'append', {
      area: 'private',
      path: 'memory/secret-a.txt',
      content: 'line-2-from-A'
    });
    const readA = await hub.executeScopedAiNasOp(spAres.rawToken, 'read', {
      area: 'private',
      path: 'memory/secret-a.txt'
    });
    assert.equal(readA.content, 'line-1-from-A\nline-2-from-A');

    // Agent B cannot see or traverse to Agent A's private files
    await assert.rejects(
      () => hub.executeScopedAiNasOp(spBres.rawToken, 'read', { area: 'private', path: 'memory/secret-a.txt' }),
      (e) => e.code === 'NAS_NOT_FOUND'
    );
    await assert.rejects(
      () => hub.executeScopedAiNasOp(spBres.rawToken, 'read', { area: 'private', path: '../ollama__qwen3.6_latest/memory/secret-a.txt' }),
      (e) => e.code === 'NAS_SANDBOX_VIOLATION'
    );
    await assert.rejects(
      () => hub.executeScopedAiNasOp(spBres.rawToken, 'delete', { area: 'private', path: '' }),
      (e) => e.code === 'NAS_SANDBOX_VIOLATION'
    );

    // Shared folder scope enforcement:
    // Agent A is 'private' -> shared read & write both blocked
    await assert.rejects(
      () => hub.executeScopedAiNasOp(spAres.rawToken, 'browse', { area: 'shared', path: '' }),
      (e) => e.code === 'NAS_SANDBOX_VIOLATION'
    );
    // Agent B is 'private+shared-ro' -> shared read allowed, shared write blocked
    await webdavWriteFile(hub.getNasDriveConfig(nasDrive), 'TunLink-AI-Space/shared/team-brief.txt', 'shared-info');
    const sharedReadB = await hub.executeScopedAiNasOp(spBres.rawToken, 'read', { area: 'shared', path: 'team-brief.txt' });
    assert.equal(sharedReadB.content, 'shared-info');
    await assert.rejects(
      () => hub.executeScopedAiNasOp(spBres.rawToken, 'write', { area: 'shared', path: 'hack.txt', content: 'nope' }),
      (e) => e.code === 'NAS_SANDBOX_VIOLATION'
    );

    // Upgrade Agent A to 'private+shared-rw' -> write succeeds
    hub.updateLocalAiSpace(spAres.space.id, { scope: 'private+shared-rw' });
    await hub.executeScopedAiNasOp(spAres.rawToken, 'write', { area: 'shared', path: 'from-a.txt', content: 'ok' });
    const sharedReadFromB = await hub.executeScopedAiNasOp(spBres.rawToken, 'read', { area: 'shared', path: 'from-a.txt' });
    assert.equal(sharedReadFromB.content, 'ok');

    // Token rotation invalidates old token immediately
    const oldTok = spAres.rawToken;
    const rot = hub.updateLocalAiSpace(spAres.space.id, { rotateToken: true });
    assert.ok(rot.rotatedToken && rot.rotatedToken !== oldTok);
    assert.equal(hub.resolveSpaceByToken(oldTok), null);
    assert.ok(hub.resolveSpaceByToken(rot.rotatedToken));

    // Inline directive extraction for Local AI chat
    const actions = extractNasActionsFromReply(
      'Done!\n```nas-action\n{"op":"write","area":"private","path":"outputs/summary.md","content":"Summary OK"}\n```'
    );
    assert.equal(actions.length, 1);
    assert.equal(actions[0].op, 'write');
    await hub.executeScopedAiNasOp(rot.rotatedToken, actions[0].op, actions[0]);
    const outRead = await hub.executeScopedAiNasOp(rot.rotatedToken, 'read', { area: 'private', path: 'outputs/summary.md' });
    assert.equal(outRead.content, 'Summary OK');

    // Swarm sync payload encrypts password with peer token and omits private space tokens
    const peerPairToken = 'pair-secret-token-xyz-123456';
    const syncPayload = hub.exportSwarmNasSyncPayload(peerPairToken);
    const wireText = JSON.stringify(syncPayload);
    assert.equal(wireText.includes('super-secret-nas-pw'), false);
    assert.equal(wireText.includes(rot.rotatedToken), false);
    assert.equal(syncPayload.drives.length, 1);
    assert.ok(syncPayload.drives[0].passwordPeerEnc.startsWith('peer-enc:v1:'));

    // Peer node receives & decrypts config cleanly
    const peerDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-nas-peer-'));
    const origApplyTest = hub.applySwarmNasSyncPayload(syncPayload, {
      peerToken: peerPairToken,
      fromNodeId: 'node-alpha001',
      fromNodeName: 'Node-Alpha'
    });
    assert.equal(origApplyTest.appliedCount, 1);
    assert.equal(hub.getNasDriveConfig(origApplyTest.drives[0]).password, 'super-secret-nas-pw');
    fs.rmSync(peerDataDir, { recursive: true, force: true });

    // Slot API allowlist permits /api/cloud/nas/*
    assert.equal(isAllowedPortalSlotApiPath('/api/cloud/nas/spaces'), true);
    assert.equal(isAllowedPortalSlotApiPath('/api/cloud/nas/sync-swarm'), true);
  } finally {
    await srv.close();
  }
});

test('WebDAV streaming upload/download (2MB Basic + Digest) & resumable chunked upload + folder auto-fetch for AI', async () => {
  const srvBasic = await startMockWebdavServer({ authMode: 'basic', username: 'u1', password: 'p1' });
  const srvDigest = await startMockWebdavServer({ authMode: 'digest', username: 'u2', password: 'p2' });
  const workTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-nas-stream-'));
  try {
    // 1. Streaming 2 MB binary file upload + download with SHA-256 verification (Basic + Digest)
    const bigBuf = crypto.randomBytes(2 * 1024 * 1024 + 123);
    const bigHash = crypto.createHash('sha256').update(bigBuf).digest('hex');
    const srcFile = path.join(workTmp, 'big-dataset.bin');
    fs.writeFileSync(srcFile, bigBuf);

    for (const cfg of [
      { url: srvBasic.url, basePath: '', username: 'u1', password: 'p1' },
      { url: srvDigest.url, basePath: '', username: 'u2', password: 'p2' }
    ]) {
      await webdavWriteStream(cfg, 'stream-test/big-dataset.bin', srcFile);
      const dlPath = path.join(workTmp, `dl-${crypto.randomBytes(3).toString('hex')}.bin`);
      await webdavDownloadToFile(cfg, 'stream-test/big-dataset.bin', dlPath);
      const dlHash = crypto.createHash('sha256').update(fs.readFileSync(dlPath)).digest('hex');
      assert.equal(dlHash, bigHash);
    }

    // 2. Resumable chunked upload (3 chunks + idempotent retry) -> Drop Folder -> AI auto-fetch & _ai-output sync
    let config = { nodeId: 'node-alpha001', nodeName: 'Node-Alpha', httpPort: 48788, activeModel: 'qwen3.6:latest' };
    const hub = new CloudHubManager({
      getConfig: () => config,
      saveConfig: () => {}
    });
    const drive = hub.upsertNasDrive({
      provider: 'webdav',
      name: 'Drop NAS',
      webdavUrl: srvBasic.url,
      webdavBasePath: '',
      username: 'u1',
      password: 'p1'
    });

    const chunkSize = 256 * 1024;
    const payloadBuf = crypto.randomBytes(600 * 1024 + 77); // 3 chunks
    const payloadHash = crypto.createHash('sha256').update(payloadBuf).digest('hex');

    const init = hub.initNasChunkUpload({
      driveId: drive.id,
      folderName: 'bao-cao-q4',
      relFilePath: 'raw/data.bin',
      fileName: 'data.bin',
      totalSize: payloadBuf.length,
      totalChunks: 3,
      chunkSize
    });
    assert.equal(init.targetNasPath, 'TunLink-AI-Space/drops/bao-cao-q4/raw/data.bin');

    const sendChunk = async (idx) => {
      const slice = payloadBuf.subarray(idx * chunkSize, Math.min(payloadBuf.length, (idx + 1) * chunkSize));
      return hub.writeNasUploadChunk(init.uploadId, idx, Readable.from([slice]));
    };
    await sendChunk(0);
    await sendChunk(1);
    await sendChunk(1); // Idempotent retry of chunk 1
    await sendChunk(2);

    const comp = await hub.completeNasChunkUpload(init.uploadId);
    assert.equal(comp.ok, true);
    assert.equal(comp.size, payloadBuf.length);
    assert.equal(fs.existsSync(path.join(tmpDataDir, 'nas-uploads', init.uploadId)), false);

    // Also add a text spec file inside the same drop folder
    await webdavWriteFile(hub.getNasDriveConfig(drive), 'TunLink-AI-Space/drops/bao-cao-q4/notes/summary.md', '# Doanh thu Q4\nTang 25%');

    // 3. Natural language folder name extraction & resolution
    const cands = extractNasFolderCandidatesFromText('Phân tích giúp anh folder bao-cao-q4 trên NAS nhé');
    assert.ok(cands.includes('bao-cao-q4'));

    for (const promptText of [
      'Phân tích giúp anh folder bao-cao-q4 trên NAS',
      'Kiểm tra nas:bao-cao-q4 rồi tóm tắt',
      'xử lý giúp anh bao-cao-q4'
    ]) {
      const matched = await hub.resolveNasFolderFromPrompt(promptText);
      assert.ok(matched, `Expected folder match for: ${promptText}`);
      assert.equal(matched.folderName, 'bao-cao-q4');
      assert.equal(matched.nasFolderPath, 'TunLink-AI-Space/drops/bao-cao-q4');
    }

    // 4. Hydrate NAS folder (loads text into filesContext & stages binary onto localDir)
    const matched = await hub.resolveNasFolderFromPrompt('Làm việc với folder bao-cao-q4');
    const hydrated = await hub.hydrateNasFolderForAiTask({
      drive: matched.drive,
      folderName: matched.folderName,
      nasFolderPath: matched.nasFolderPath,
      jobId: 'job-nas-test-1'
    });
    assert.equal(hydrated.totalFiles, 2);
    assert.equal(hydrated.filesContext.length, 1);
    assert.equal(hydrated.filesContext[0].path, 'notes/summary.md');
    assert.ok(hydrated.filesContext[0].content.includes('Tang 25%'));

    const stagedBinPath = path.join(hydrated.localDir, 'raw', 'data.bin');
    assert.equal(fs.existsSync(stagedBinPath), true);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(stagedBinPath)).digest('hex'), payloadHash);

    // 5. Upload AI outputs back to <nasFolderPath>/_ai-output/
    const upOut = await hub.uploadNasTaskOutputs({
      driveId: drive.id,
      nasFolderPath: hydrated.nasFolderPath,
      patches: [{ path: 'report.md', content: 'Ket qua phan tich Q4: Dat chi tieu.' }]
    });
    assert.deepEqual(upOut.uploadedFiles, ['report.md']);
    const savedOut = await webdavReadFile(hub.getNasDriveConfig(drive), 'TunLink-AI-Space/drops/bao-cao-q4/_ai-output/report.md');
    assert.equal(savedOut.content, 'Ket qua phan tich Q4: Dat chi tieu.');
  } finally {
    try { fs.rmSync(workTmp, { recursive: true, force: true }); } catch {}
    await srvBasic.close();
    await srvDigest.close();
  }
});

test.after(() => {
  try { fs.rmSync(tmpDataDir, { recursive: true, force: true }); } catch {}
});
