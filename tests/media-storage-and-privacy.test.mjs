import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ChatMediaVault,
  DEFAULT_MEDIA_STORAGE_POLICY,
  VALID_MEDIA_RETENTION_HOURS,
  validateCustomMediaDir,
  normalizeMediaStoragePolicy
} from '../src/chat-media-vault.mjs';
import { sanitizeExternalMultimodalMessages } from '../src/external-api.mjs';
import { stripMediaPayloadsForAlliance } from '../src/alliance.mjs';
import {
  checkPathAllowed,
  redactMediaDataUrls,
  sanitizeTextForStorage
} from '../src/secret-guard.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';
import { safeResolveInRoot } from '../src/files.mjs';
import { safeResolve } from '../src/executor.mjs';
import { isAllowedPortalSlotApiPath } from '../src/slots.mjs';
import {
  CHAT_MEDIA_MIME_EXT,
  inferChatMediaMime,
  normalizeLocalMediaPath
} from '../src/chat-media-utils.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('ChatMediaVault encrypts temp media with AES-256-GCM at rest, supports custom dir validation, TTL & size cap cleanup', () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-vault-test-'));
  const customDir = path.join(tmpData, 'custom-media-temp');
  let cfg = { mediaStorage: { encryptAtRest: true, retentionHours: 24, maxStorageMb: 512 } };

  try {
    assert.throws(() => validateCustomMediaDir('/etc/tunlink-bad'));
    assert.throws(() => validateCustomMediaDir('/'));
    assert.throws(() => validateCustomMediaDir('relative/path'));
    assert.equal(validateCustomMediaDir(customDir), path.resolve(customDir));

    const norm = normalizeMediaStoragePolicy({ blockMediaToAlliance: false, retentionHours: 6 });
    assert.equal(norm.blockMediaToAlliance, true, 'blockMediaToAlliance must remain hard-locked true');
    assert.equal(norm.retentionHours, 6);

    const vault = new ChatMediaVault({
      dataDir: tmpData,
      getConfig: () => cfg,
      saveConfig: (c) => { cfg = c; }
    });
    vault.updatePolicy({ customDir, encryptAtRest: true, autoCleanup: true, retentionHours: 1 });

    const secretMarker = 'SECRET_INTERNAL_SCREENSHOT_BYTES_DO_NOT_LEAK';
    const plainBuf = Buffer.from(`\x89PNG\r\n\x1a\n${secretMarker}`, 'binary');
    const attId = 'att-1234567890abcdef';
    const wr = vault.writeMediaFile(`${attId}.png`, plainBuf);
    assert.equal(wr.encrypted, true);

    // On-disk file must start with TLENC1 and must NOT contain plaintext marker
    const diskBuf = fs.readFileSync(wr.path);
    assert.equal(diskBuf.subarray(0, 6).toString('ascii'), 'TLENC1');
    assert.equal(diskBuf.includes(secretMarker), false, 'plaintext media bytes must never touch disk when encryptAtRest=true');

    // Transparent in-memory decryption restores original bytes
    const readBack = vault.readMediaFile(`${attId}.png`);
    assert.ok(readBack);
    assert.equal(readBack.equals(plainBuf), true);

    // Legacy plaintext files remain readable during transition
    const legacyPath = path.join(customDir, 'att-abcdef1234567890.png');
    fs.writeFileSync(legacyPath, plainBuf);
    const legacyRead = vault.readMediaFile('att-abcdef1234567890.png');
    assert.equal(legacyRead.equals(plainBuf), true);

    // Meta write & TTL cleanup
    const oldTs = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const freshTs = new Date().toISOString();
    vault.writeMeta(attId, {
      id: attId,
      kind: 'image',
      name: 'old.png',
      mimeType: 'image/png',
      fileName: `${attId}.png`,
      createdAt: oldTs
    });
    vault.writeMediaFile('att-0000111122223333.png', plainBuf);
    vault.writeMeta('att-0000111122223333', {
      id: 'att-0000111122223333',
      kind: 'image',
      name: 'fresh.png',
      mimeType: 'image/png',
      fileName: 'att-0000111122223333.png',
      createdAt: freshTs
    });

    // Legacy file mtime older than 1h too so retention removes both old ones
    fs.utimesSync(legacyPath, new Date(Date.now() - 3 * 3600 * 1000), new Date(Date.now() - 3 * 3600 * 1000));

    const statsBefore = vault.getStats();
    assert.equal(statsBefore.isCustomDir, true);
    assert.equal(statsBefore.attachmentCount, 3);

    const policyClean = vault.cleanup({ mode: 'policy', retentionHours: 1 });
    assert.equal(policyClean.removedAttachments, 2);
    assert.equal(vault.readMediaFile(`${attId}.png`), null);
    assert.ok(vault.readMediaFile('att-0000111122223333.png'), 'fresh attachment must survive 1h retention');

    // Ephemeral delete-after-AI-read (`mode: 'ids'`)
    const ephemeralClean = vault.cleanup({ mode: 'ids', attachmentIds: ['att-0000111122223333'] });
    assert.equal(ephemeralClean.removedAttachments, 1);
    assert.equal(vault.readMediaFile('att-0000111122223333.png'), null);
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('External API & Alliance privacy guards block internal image URLs and strip base64 payloads', () => {
  // Inline base64 image in RAM is permitted
  const okCheck = sanitizeExternalMultimodalMessages([
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Describe' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } }
      ]
    }
  ]);
  assert.equal(okCheck.ok, true);
  assert.equal(okCheck.hasMedia, true);

  // Internal/SSRF media references are strictly blocked (403)
  const blockedUrls = [
    'http://127.0.0.1:48788/api/chat/attachments/att-1234567890abcdef',
    '/api/chat/attachments/att-1234567890abcdef',
    'file:///home/tun/TunLink/data/secret.png',
    'http://192.168.1.25:48788/api/chat/attachments/att-1234567890abcdef',
    'http://localhost:11434/secret.jpg'
  ];
  for (const u of blockedUrls) {
    const res = sanitizeExternalMultimodalMessages([
      { role: 'user', content: [{ type: 'image_url', image_url: { url: u } }] }
    ]);
    assert.equal(res.ok, false, `Must block internal/private media URL: ${u}`);
    assert.equal(res.code, 'INTERNAL_MEDIA_URL_BLOCKED');
  }

  // Alliance sanitizer strips base64 & internal attachment URLs
  const stripped = stripMediaPayloadsForAlliance(
    'Xem data:image/png;base64,ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyz and /api/chat/attachments/att-abcdef1234567890/thumb please'
  );
  assert.equal(stripped.includes('ABCDEFGHIJKLMNOPQRSTUVWXYZ'), false);
  assert.equal(stripped.includes('/api/chat/attachments/'), false);
  assert.ok(stripped.includes('[INTERNAL_MEDIA_STRIPPED]'));

  // Secret guard blocks staging temp media directory, encryption key, and redacts base64
  assert.equal(checkPathAllowed('data/chat-attachments/att-123456.png').allowed, false);
  assert.equal(checkPathAllowed('data/chat-media.key').allowed, false);
  assert.equal(checkPathAllowed('foo/secret.tlenc').allowed, false);
  assert.equal(checkPathAllowed('.npmrc').allowed, false);
  assert.equal(checkPathAllowed('sub/.npmrc').allowed, false);
  assert.equal(checkPathAllowed('id_rsa').allowed, false);
  assert.equal(checkPathAllowed('.ssh/id_ed25519').allowed, false);
  assert.equal(checkPathAllowed('keys/id_ecdsa.priv').allowed, false);
  assert.equal(checkPathAllowed('ai-pool.vault.json~').allowed, false);
  assert.equal(checkPathAllowed('tunlink.config.json.bak.gz').allowed, false);
  assert.equal(checkPathAllowed('notes.tmp').allowed, false);
  assert.equal(checkPathAllowed('././data/secret.json').allowed, false);
  assert.equal(checkPathAllowed('  ././src/server.mjs  ').allowed, true);
  assert.equal(checkPathAllowed('package.json').allowed, true);
  assert.equal(checkPathAllowed('installer/windows/dist/TunLink-Setup.exe').allowed, true);
  assert.equal(checkPathAllowed('.ssh/id_ed25519.pub').allowed, true);
  const redacted = sanitizeTextForStorage('data:image/jpeg;base64,' + 'A'.repeat(120) + ' /api/chat/attachments/att-abcdef1234567890');
  assert.equal(redacted.includes('AAAA'), false);
  assert.equal(redacted.includes('/api/chat/attachments/'), false);
  assert.ok(redactMediaDataUrls('ok').includes('ok'));
});

test('SwarmOrchestrator blocks sending owner images to external-api when blockMediaToCloudApi=true', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-privacy-swarm-'));
  let cloudCalled = false;
  try {
    const nodeSelf = {
      nodeId: 'node-3080',
      nodeName: 'tun-ubun-3080',
      isSelf: true,
      online: true
    };
    const orch = new SwarmOrchestrator({
      dataDir: tmpDir,
      getConfig: () => ({
        nodeId: 'node-3080',
        nodeName: 'tun-ubun-3080',
        mediaStorage: { blockMediaToCloudApi: true, blockMediaToAlliance: true }
      }),
      getLinkedNodes: () => [nodeSelf],
      resolveTarget: () => ({ node: nodeSelf, url: 'http://127.0.0.1:48788', isSelf: true }),
      peerAuthHeaders: () => ({}),
      callMeshExternalApi: async () => {
        cloudCalled = true;
        return { reply: 'ok', model: 'gpt-4o' };
      }
    });

    await assert.rejects(
      () => orch._callNodeAiCore({
        targetNodeId: 'node-3080',
        engine: 'external-api',
        prompt: 'Analyze internal screenshot',
        images: ['QUJDRA=='],
        pinEngine: true
      }),
      /Bảo mật nội bộ/
    );
    assert.equal(cloudCalled, false, 'Must never invoke cloud external-api when blockMediaToCloudApi=true');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Contract checks: storage media routes, CORS privacy hardening & Dashboard UI controls exist', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

  assert.equal(isAllowedPortalSlotApiPath('/api/storage/media-config'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/storage/media-cleanup'), true);
  assert.ok(serverSrc.includes('ChatMediaVault'));
  assert.ok(serverSrc.includes('serveChatAttachmentBuffer'));
  assert.ok(serverSrc.includes("'Cross-Origin-Resource-Policy': 'same-origin'"));
  assert.ok(serverSrc.includes("pathname === '/api/storage/media-config'"));
  assert.ok(serverSrc.includes("pathname === '/api/storage/media-cleanup'"));

  assert.ok(indexHtml.includes('id="media-storage-form"'));
  assert.ok(indexHtml.includes('id="media-storage-dir"'));
  assert.ok(indexHtml.includes('id="chk-media-auto-cleanup"'));
  assert.ok(indexHtml.includes('id="chk-media-encrypt-at-rest"'));
  assert.ok(indexHtml.includes('id="chk-media-block-cloud"'));
  assert.ok(indexHtml.includes('id="btn-media-cleanup-all"'));
  assert.ok(appJs.includes('/api/storage/media-config'));
  assert.ok(appJs.includes('/api/storage/media-cleanup'));
  assert.ok(appJs.includes('renderMediaStorageSettings'));
});

test('validateCustomMediaDir blocks all forbidden system roots including /root, /run, /srv, /Library and defaults are frozen', () => {
  for (const bad of ['/', '/root', '/root/.ssh', '/run', '/run/user/1000', '/srv', '/Library', '/etc']) {
    assert.throws(() => validateCustomMediaDir(bad), `Expected rejection for ${bad}`);
  }
  assert.ok(validateCustomMediaDir('/tmp/tunlink-media-ok'));
  assert.equal(Object.isFrozen(DEFAULT_MEDIA_STORAGE_POLICY), true);
  assert.equal(Object.isFrozen(VALID_MEDIA_RETENTION_HOURS), true);
});

test('chat-media-utils blocks prototype-key MIME bypass and CR/NUL paths', () => {
  assert.equal(Object.isFrozen(CHAT_MEDIA_MIME_EXT), true);
  assert.equal(inferChatMediaMime('toString'), '');
  assert.equal(inferChatMediaMime('constructor'), '');
  assert.equal(inferChatMediaMime('__proto__'), '');
  assert.equal(inferChatMediaMime('toString', 'shot.png'), 'image/png');
  assert.equal(normalizeLocalMediaPath('/tmp/pic.png\r\n'), '');
  assert.equal(normalizeLocalMediaPath('/tmp/pic.png\0'), '');
});

test('ChatMediaVault refuses to overwrite corrupt key file and backup download strips CRLF', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mediavault-key-'));
  try {
    const vault = new ChatMediaVault({ dataDir: tmpDir, getConfig: () => ({}) });
    fs.writeFileSync(vault.keyPath, 'not-a-valid-hex-key', 'utf8');
    assert.throws(() => vault.encryptBuffer(Buffer.from('secret')), /corrupt or invalid/);
    assert.equal(fs.readFileSync(vault.keyPath, 'utf8'), 'not-a-valid-hex-key');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const idx = serverSrc.indexOf("pathname.startsWith('/api/cloud/backup/download/')");
  assert.ok(idx > 0);
  const block = serverSrc.slice(idx, idx + 700);
  assert.match(block, /\.replace\(\/\["\\r\\n\]\/g,\s*'_'\)/);
  assert.match(block, /'X-Content-Type-Options':\s*'nosniff'/);
});

test('safeResolveInRoot blocks ancestor symlink escape and dangling symlinks', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-files-symlink-'));
  try {
    const rootDir = path.join(tmpRoot, 'inbox');
    const outsideDir = path.join(tmpRoot, 'outside');
    fs.mkdirSync(rootDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.symlinkSync(outsideDir, path.join(rootDir, 'escape'), 'dir');
    fs.symlinkSync(path.join(outsideDir, 'missing.txt'), path.join(rootDir, 'dangling.txt'));

    assert.throws(() => safeResolveInRoot(rootDir, 'escape/nested/file.txt'), /symlink/i);
    assert.throws(() => safeResolveInRoot(rootDir, 'dangling.txt'), /symlink/i);
    assert.throws(() => safeResolve(rootDir, 'escape/nested/file.txt'), /symlink/i);
    assert.throws(() => safeResolve(rootDir, 'dangling.txt'), /symlink/i);
    assert.equal(safeResolveInRoot(rootDir, 'safe/sub/file.txt'), path.join(rootDir, 'safe', 'sub', 'file.txt'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
