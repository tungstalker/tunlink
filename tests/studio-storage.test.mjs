import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  sanitizeFilenameSegment,
  sanitizeRelSubpath,
  generateNextFilename,
  pickDeterministicSubfolder,
  pickAiFolderSubpath,
  StudioStorageManager
} from '../src/studio-storage.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function makeTmpDir(prefix = 'tunlink-studio-storage-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('generateNextFilename handles 0001/0002 sequencing, collision skipping, custom & template modes', () => {
  assert.equal(generateNextFilename([], 'photo.png', { mode: 'sequence', padWidth: 4 }), '0001.png');
  assert.equal(
    generateNextFilename(['0001.png', '0002.png'], 'photo.png', { mode: 'sequence', padWidth: 4 }),
    '0003.png'
  );
  assert.equal(
    generateNextFilename(['0001.png', '0004.png'], 'clip.mp4', { mode: 'sequence', padWidth: 4 }),
    '0005.mp4'
  );
  assert.equal(
    generateNextFilename(['shot_0001.png'], 'frame.png', { mode: 'sequence', padWidth: 4, prefix: 'shot_' }),
    'shot_0002.png'
  );

  // Custom naming & collision avoidance
  assert.equal(
    generateNextFilename([], 'raw.png', { mode: 'custom', customName: 'hero banner' }),
    'hero_banner.png'
  );
  assert.equal(
    generateNextFilename(['hero_banner.png'], 'raw.png', { mode: 'custom', customName: 'hero banner' }),
    'hero_banner_0001.png'
  );

  // Template naming
  const tplOut = generateNextFilename(['0001_scene.bpy'], 'scene.bpy', {
    mode: 'template',
    padWidth: 4,
    template: '{index}_{slug}'
  });
  assert.equal(tplOut, '0002_scene.bpy');
});

test('pickDeterministicSubfolder & pickAiFolderSubpath classify inbox/export files safely', async () => {
  assert.equal(
    pickDeterministicSubfolder({ productId: 'video', role: 'inbox', filename: 'ref.png', mimeType: 'image/png' }),
    'inputs/images'
  );
  assert.equal(
    pickDeterministicSubfolder({ productId: 'video', role: 'inbox', filename: 'voice.mp3', mimeType: 'audio/mpeg' }),
    'inputs/audio'
  );
  assert.equal(
    pickDeterministicSubfolder({ productId: 'video', role: 'export', filename: 'final.mp4', mimeType: 'video/mp4' }),
    'exports/video'
  );
  assert.equal(
    pickDeterministicSubfolder({ productId: 'game', role: 'export', filename: 'tower.py', prompt: 'import bpy blender' }),
    'exports/3d'
  );
  assert.equal(
    pickDeterministicSubfolder({ productId: 'admin', role: 'export', filename: 'audit.md', prompt: 'sysadmin report' }),
    'exports/reports'
  );

  // Mocked Local AI valid choice vs traversal rejection fallback
  const aiOk = await pickAiFolderSubpath({
    productId: 'video',
    role: 'export',
    filename: 'cut.mp4',
    existingFolders: ['exports/reels'],
    askLocalAiFn: async () => ({ reply: 'exports/reels' })
  });
  assert.deepEqual(aiOk, { subpath: 'exports/reels', source: 'local-ai' });

  const aiTraversal = await pickAiFolderSubpath({
    productId: 'video',
    role: 'inbox',
    filename: 'pic.jpg',
    existingFolders: ['inputs/images'],
    askLocalAiFn: async () => ({ reply: '../../etc/passwd' })
  });
  assert.deepEqual(aiTraversal, { subpath: 'inputs/images', source: 'deterministic' });
});

test('sanitizeRelSubpath & sanitizeFilenameSegment block path traversal', () => {
  assert.equal(sanitizeFilenameSegment('../bad/name?.png'), 'bad_name_.png');
  assert.equal(sanitizeRelSubpath('inputs/scene_1'), 'inputs/scene_1');
  assert.throws(() => sanitizeRelSubpath('../secret'), /PATH_TRAVERSAL|vượt cấp/i);
  assert.throws(() => sanitizeRelSubpath('/etc/passwd'), /PATH_TRAVERSAL|tuyệt đối/i);
  assert.throws(() => sanitizeRelSubpath('C:\\Windows'), /PATH_TRAVERSAL|tuyệt đối/i);
});

test('StudioStorageManager persists routing, saves local/NAS-share/NAS-drive files & supports preview', async () => {
  const tmpRoot = makeTmpDir();
  try {
    const dataDir = path.join(tmpRoot, 'data');
    const projectDir = path.join(tmpRoot, 'my-video-proj');
    const nasShareDir = path.join(tmpRoot, 'nas-share-disk');
    const roShareDir = path.join(tmpRoot, 'nas-ro-disk');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.mkdirSync(nasShareDir, { recursive: true });
    fs.mkdirSync(roShareDir, { recursive: true });

    const projects = [{ id: 'proj-alpha', name: 'Alpha Video', path: projectDir }];
    const nasHost = {
      listShares: () => [
        { id: 'share-rw', slug: 'swarm-media', name: 'Swarm Media', rootPath: nasShareDir, readOnly: false, enabled: true, online: true },
        { id: 'share-ro', slug: 'swarm-ro', name: 'Swarm RO', rootPath: roShareDir, readOnly: true, enabled: true, online: true }
      ]
    };

    const driveWrites = [];
    const cloudHub = {
      getPublicState: async () => ({
        drives: [
          { id: 'drv-1', name: 'Remote NAS', provider: 'tunlink-nas', aiFolder: 'TunLink-AI-Space', enabled: true, allowAiReadWrite: true }
        ]
      }),
      browseDrive: async () => ({ entries: [{ name: '0001.txt' }] }),
      mkdirDrive: async () => ({ ok: true }),
      writeDriveFile: async (driveId, payload) => {
        driveWrites.push({ driveId, ...payload });
        return { ok: true };
      },
      readDriveFile: async (_driveId, { relPath }) => ({
        buffer: Buffer.from(`READ:${relPath}`, 'utf8')
      })
    };

    const mgr = new StudioStorageManager({ dataDir });
    const targets = await mgr.listAvailableTargets({ projects, cloudHub, nasHost });
    assert.ok(targets.localTargets.some((t) => t.projectId === 'proj-alpha'));
    assert.ok(targets.nasShares.some((t) => t.shareId === 'share-rw'));
    assert.ok(targets.nasDrives.some((t) => t.driveId === 'drv-1'));

    // Persist routing with NAS share inbox and local project export
    const savedRouting = mgr.setRouting({
      projectId: 'proj-alpha',
      productId: 'video',
      inboxTarget: { kind: 'nas-share', shareId: 'share-rw', relPath: 'studio-inbox', autoAi: true },
      exportTarget: { kind: 'local', projectId: 'proj-alpha', relPath: 'renders', autoAi: false },
      naming: { mode: 'sequence', padWidth: 4 }
    });
    assert.equal(savedRouting.inboxTarget.kind, 'nas-share');
    assert.equal(savedRouting.exportTarget.autoAi, false);

    // Reload from disk to verify persistence
    const mgr2 = new StudioStorageManager({ dataDir });
    assert.equal(mgr2.getRouting({ projectId: 'proj-alpha', productId: 'video' }).inboxTarget.shareId, 'share-rw');

    // Save two inbox images -> NAS share/studio-inbox/inputs/images/0001.png & 0002.png
    const up1 = await mgr2.saveFile({
      projectId: 'proj-alpha',
      productId: 'video',
      role: 'inbox',
      filename: 'concept.png',
      mimeType: 'image/png',
      contentBase64: Buffer.from('PNG1').toString('base64'),
      projects,
      cloudHub,
      nasHost
    });
    const up2 = await mgr2.saveFile({
      projectId: 'proj-alpha',
      productId: 'video',
      role: 'inbox',
      filename: 'concept2.png',
      mimeType: 'image/png',
      contentBase64: Buffer.from('PNG2').toString('base64'),
      projects,
      cloudHub,
      nasHost
    });
    assert.equal(up1.filename, '0001.png');
    assert.equal(up1.relPath, 'studio-inbox/inputs/images/0001.png');
    assert.equal(up1.isImage, true);
    assert.equal(up2.filename, '0002.png');
    assert.equal(fs.existsSync(path.join(nasShareDir, 'studio-inbox', 'inputs', 'images', '0002.png')), true);

    // Preview read
    const preview = await mgr2.readSavedFile(up1.id, { cloudHub });
    assert.equal(preview.buffer.toString('utf8'), 'PNG1');

    // Export to local project folder with custom name
    const exp = await mgr2.saveFile({
      projectId: 'proj-alpha',
      productId: 'video',
      role: 'export',
      filename: 'script.md',
      mimeType: 'text/markdown',
      contentText: '# Scene 1',
      namingOverride: { mode: 'custom', customName: 'episode_intro' },
      projects,
      cloudHub,
      nasHost
    });
    assert.equal(exp.filename, 'episode_intro.md');
    assert.equal(fs.existsSync(path.join(projectDir, 'renders', 'episode_intro.md')), true);

    // Reject read-only NAS share
    await assert.rejects(
      () => mgr2.saveFile({
        projectId: 'proj-alpha',
        productId: 'video',
        role: 'inbox',
        filename: 'x.txt',
        contentText: 'hi',
        targetOverride: { kind: 'nas-share', shareId: 'share-ro', relPath: '' },
        projects,
        cloudHub,
        nasHost
      }),
      /chỉ đọc|readOnly/i
    );

    // Write to remote Swarm NAS WebDAV drive
    const drvOut = await mgr2.saveFile({
      projectId: 'proj-alpha',
      productId: 'video',
      role: 'export',
      filename: 'notes.txt',
      contentText: 'hello nas drive',
      targetOverride: { kind: 'nas-drive', driveId: 'drv-1', relPath: 'proj', autoAi: false },
      projects,
      cloudHub,
      nasHost
    });
    assert.equal(drvOut.filename, '0002.txt'); // skipped 0001.txt from browseDrive mock
    assert.equal(driveWrites.length, 1);
    assert.equal(driveWrites[0].relPath, 'proj/0002.txt');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('server.mjs wires M2 studio storage routes and GET /api/projects', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  assert.match(serverJs, /\/api\/studio\/routing/);
  assert.match(serverJs, /\/api\/studio\/folders/);
  assert.match(serverJs, /\/api\/studio\/upload/);
  assert.match(serverJs, /\/api\/studio\/export/);
  assert.match(serverJs, /\/api\/studio\/files\/preview/);
  assert.match(serverJs, /req\.method === 'GET' && pathname === '\/api\/projects'/);
});

test('StudioStorageManager blocks ancestor symlink escape and dangling symlinks', async () => {
  const tmpRoot = makeTmpDir('tunlink-studio-symlink-');
  try {
    const dataDir = path.join(tmpRoot, 'data');
    const projectDir = path.join(tmpRoot, 'project');
    const outsideDir = path.join(tmpRoot, 'outside');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    fs.symlinkSync(outsideDir, path.join(projectDir, 'escape'), 'dir');
    fs.symlinkSync(path.join(outsideDir, 'missing.txt'), path.join(projectDir, 'dangling.txt'));

    const mgr = new StudioStorageManager({ dataDir });
    const projects = [{ id: 'proj-sym', name: 'Sym', path: projectDir }];

    await assert.rejects(
      () => mgr.saveFile({
        projectId: 'proj-sym',
        productId: 'video',
        role: 'export',
        filename: 'pwn.txt',
        contentText: 'nope',
        targetOverride: { kind: 'local', projectId: 'proj-sym', relPath: 'escape/nested', autoAi: false },
        projects
      }),
      /symlink|PATH_TRAVERSAL/i
    );
    assert.deepEqual(fs.readdirSync(outsideDir), []);

    assert.throws(
      () => mgr._resolveSafeLocalDest(projectDir, 'dangling.txt', false),
      (err) => err?.code === 'PATH_TRAVERSAL'
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
