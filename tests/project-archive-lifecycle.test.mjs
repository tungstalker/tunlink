import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';
import {
  ProjectArchiveManager,
  assertSafeProjectDeletePath,
  computeFileSha256
} from '../src/project-archive.mjs';
import {
  ProjectContextManager,
  copyDirectoryAtomicVerified
} from '../src/project-context.mjs';

const execFile = promisify(execFileCb);
const DAY_MS = 24 * 60 * 60 * 1000;

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('assertSafeProjectDeletePath blocks OS roots, home, Desktop/Downloads, media/mnt, Windows roots, and TunLink parent', () => {
  const appRoot = '/home/alice/apps/TunLink';
  const home = '/home/alice';
  const blockedPosix = [
    '/', '/home', '/home/alice', '/home/alice/Desktop', '/home/alice/Downloads',
    '/media', '/media/alice', '/mnt', '/etc', '/usr', '/var', '/boot',
    appRoot, '/home/alice/apps'
  ];
  for (const p of blockedPosix) {
    assert.throws(
      () => assertSafeProjectDeletePath(p, { appRootDir: appRoot, homeDir: home, platform: 'linux' }),
      (err) => err.code === 'UNSAFE_DELETE_PATH' && err.statusCode === 403,
      `Expected blocked POSIX path: ${p}`
    );
  }
  const safePosix = assertSafeProjectDeletePath('/home/alice/projects/my-app', {
    appRootDir: appRoot,
    homeDir: home,
    platform: 'linux'
  });
  assert.equal(safePosix, path.resolve('/home/alice/projects/my-app'));

  const blockedWin = ['C:\\', 'D:\\', 'C:\\Users', 'C:\\Users\\alice', 'C:\\Windows', 'C:\\Program Files'];
  for (const wp of blockedWin) {
    assert.throws(
      () => assertSafeProjectDeletePath(wp, { appRootDir: 'C:\\TunLink', homeDir: 'C:\\Users\\alice', platform: 'win32' }),
      (err) => err.code === 'UNSAFE_DELETE_PATH',
      `Expected blocked Windows path: ${wp}`
    );
  }
});

test('createProjectArchive excludes build caches, verifies tar -t + SHA-256 before delete, and supports 1-click Restore', async () => {
  const tmp = mkTmp('tl-arch-test-');
  const dataDir = path.join(tmp, 'data');
  const projDir = path.join(tmp, 'my-proj');
  const restoreTarget = path.join(tmp, 'restored-proj');
  try {
    fs.mkdirSync(path.join(projDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(projDir, '.venv', 'lib'), { recursive: true });
    fs.mkdirSync(path.join(projDir, '__pycache__'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(projDir, '.next'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'target'), { recursive: true });

    fs.writeFileSync(path.join(projDir, 'src', 'index.js'), 'export const hello = "world";\n', 'utf8');
    fs.writeFileSync(path.join(projDir, 'package.json'), '{"name":"my-proj"}\n', 'utf8');
    fs.writeFileSync(path.join(projDir, 'app.sqlite'), 'SQLITE_PLACEHOLDER', 'utf8');
    fs.writeFileSync(path.join(projDir, 'node_modules', 'pkg', 'big.js'), 'x'.repeat(2048));
    fs.writeFileSync(path.join(projDir, '.venv', 'lib', 'a.py'), 'pass');
    fs.writeFileSync(path.join(projDir, '__pycache__', 'a.pyc'), 'bin');
    fs.writeFileSync(path.join(projDir, 'dist', 'out.js'), 'bundle');
    fs.writeFileSync(path.join(projDir, '.next', 'cache.json'), '{}');
    fs.writeFileSync(path.join(projDir, 'target', 'bin'), 'elf');

    const cfg = { nodeId: 'n1', projects: [{ id: 'my-proj', name: 'My Proj', path: projDir }] };
    const mgr = new ProjectArchiveManager({
      dataDir,
      appRootDir: path.join(tmp, 'tunlink-app'),
      getConfig: () => cfg,
      saveConfig: () => {},
      isPathOnOsDiskFn: () => false
    });
    mgr.updatePolicy({ archiveDir: path.join(tmp, 'vault'), hostRetentionDays: 30, remoteTarget: 'none', remoteRetentionDays: 30 });

    // Wrong confirm name must fail and keep source intact
    await assert.rejects(
      () => mgr.createProjectArchive({ projectId: 'my-proj', projectName: 'My Proj', projectPath: projDir, confirmProjectName: 'wrong' }),
      (err) => err.code === 'CONFIRM_NAME_MISMATCH'
    );
    assert.equal(fs.existsSync(projDir), true);

    // Valid archive & delete
    const res = await mgr.createProjectArchive({
      projectId: 'my-proj',
      projectName: 'My Proj',
      projectPath: projDir,
      confirmProjectName: 'My Proj',
      deleteOriginal: true
    });
    assert.equal(res.ok, true);
    assert.equal(fs.existsSync(projDir), false, 'Original project dir deleted only after archive verified');
    assert.equal(fs.existsSync(res.archive.archivePath), true);
    assert.match(res.archive.sha256, /^[a-f0-9]{64}$/);
    assert.equal(res.archive.status, 'host_vault');
    assert.equal(res.archive.hostRetentionDays, 30);

    // Inspect archive entries: source + manifest kept, heavy caches excluded
    const listArgs = res.archive.format === 'tar.zst'
      ? ['--zstd', '-tf', res.archive.archivePath]
      : ['-tzf', res.archive.archivePath];
    const { stdout } = await execFile('tar', listArgs);
    assert.match(stdout, /src\/index\.js/);
    assert.match(stdout, /project-manifest\.json/);
    assert.doesNotMatch(stdout, /node_modules\/pkg/);
    assert.doesNotMatch(stdout, /\.venv\/lib/);
    assert.doesNotMatch(stdout, /__pycache__\//);
    assert.doesNotMatch(stdout, /dist\/out\.js/);
    assert.doesNotMatch(stdout, /\.next\/cache\.json/);
    assert.doesNotMatch(stdout, /target\/bin/);

    // 1-click Restore
    const restored = await mgr.restoreProjectArchive(res.archive.id, { targetPath: restoreTarget, reRegister: true });
    assert.equal(restored.ok, true);
    assert.equal(fs.readFileSync(path.join(restoreTarget, 'src', 'index.js'), 'utf8'), 'export const hello = "world";\n');
    assert.ok(fs.existsSync(path.join(restoreTarget, 'project-manifest.json')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('createProjectArchive aborts and preserves source folder when tar fails', async () => {
  const tmp = mkTmp('tl-arch-fail-');
  const dataDir = path.join(tmp, 'data');
  const projDir = path.join(tmp, 'keep-me');
  try {
    fs.mkdirSync(projDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, 'main.txt'), 'precious', 'utf8');
    const mgr = new ProjectArchiveManager({
      dataDir,
      appRootDir: path.join(tmp, 'tunlink-app'),
      isPathOnOsDiskFn: () => false,
      execFileFn: async (cmd) => {
        if (cmd === 'tar') throw new Error('tar disk full');
        return { stdout: '', stderr: '' };
      }
    });
    mgr.updatePolicy({ archiveDir: path.join(tmp, 'vault') });
    await assert.rejects(
      () => mgr.createProjectArchive({ projectId: 'keep-me', projectName: 'Keep Me', projectPath: projDir, confirmProjectName: 'Keep Me', deleteOriginal: true }),
      /tar disk full/
    );
    assert.equal(fs.existsSync(path.join(projDir, 'main.txt')), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runLifecycleTick offloads to NAS after 7d, verifies before deleting Host copy, and honors 30d vs forever retention', async () => {
  const tmp = mkTmp('tl-arch-nas-');
  const dataDir = path.join(tmp, 'data');
  const nasDir = path.join(tmp, 'nas-vault');
  const p30 = path.join(tmp, 'proj-30d');
  const pInf = path.join(tmp, 'proj-forever');
  let nowMs = Date.parse('2026-01-01T00:00:00.000Z');
  try {
    fs.mkdirSync(p30, { recursive: true });
    fs.mkdirSync(pInf, { recursive: true });
    fs.writeFileSync(path.join(p30, 'a.js'), 'const a = 1;');
    fs.writeFileSync(path.join(pInf, 'b.js'), 'const b = 2;');

    const mgr = new ProjectArchiveManager({
      dataDir,
      appRootDir: path.join(tmp, 'tunlink-app'),
      isPathOnOsDiskFn: () => false,
      nowFn: () => nowMs
    });
    mgr.updatePolicy({
      archiveDir: path.join(tmp, 'vault'),
      hostRetentionDays: 30,
      remoteTarget: 'nas',
      nasArchiveDir: nasDir,
      remoteRetentionDays: 30
    });

    const a30 = (await mgr.createProjectArchive({ projectId: 'p30', projectName: 'P30', projectPath: p30, confirmProjectName: 'P30', remoteRetentionDays: 30 })).archive;
    const aInf = (await mgr.createProjectArchive({ projectId: 'pinf', projectName: 'PInf', projectPath: pInf, confirmProjectName: 'PInf', remoteRetentionDays: 0 })).archive;

    // Before 7 days: stays on Host
    // Day 29: still in Host vault
    nowMs += 29 * DAY_MS;
    const earlyTick = await mgr.runLifecycleTick({ nowMs });
    assert.equal(earlyTick.offloaded.length, 0);
    assert.equal(fs.existsSync(a30.archivePath), true);

    // Day 31: offloads to NAS, verifies checksum, deletes Host copy
    nowMs += 2 * DAY_MS;
    const offloadTick = await mgr.runLifecycleTick({ nowMs });
    assert.equal(offloadTick.offloaded.length, 2);
    assert.equal(fs.existsSync(a30.archivePath), false);
    assert.equal(fs.existsSync(aInf.archivePath), false);
    const rec30 = mgr.listArchives().find((x) => x.id === a30.id);
    assert.equal(rec30.status, 'offloaded');
    assert.equal(await computeFileSha256(rec30.remotePath), a30.sha256);

    // Day 39 (31 days after offload): 30d archive is purged, forever (0) is NEVER deleted
    nowMs += 31 * DAY_MS;
    const purgeTick = await mgr.runLifecycleTick({ nowMs });
    assert.deepEqual(purgeTick.purged, [a30.id]);
    assert.equal(mgr.listArchives().find((x) => x.id === a30.id).status, 'purged');
    assert.equal(fs.existsSync(rec30.remotePath), false);
    assert.equal(mgr.listArchives().find((x) => x.id === aInf.id).status, 'offloaded');
    assert.ok(mgr.getAuditLog().some((l) => l.kind === 'project-archive-purge' && l.archiveId === a30.id));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runLifecycleTick aborts Host delete if Google Drive (rclone) remote verification fails', async () => {
  const tmp = mkTmp('tl-arch-gdrive-');
  const dataDir = path.join(tmp, 'data');
  const projDir = path.join(tmp, 'proj-gd');
  let nowMs = Date.parse('2026-01-01T00:00:00.000Z');
  try {
    fs.mkdirSync(projDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, 'index.js'), 'console.log(1);');

    const mockExec = async (cmd, args) => {
      if (cmd === 'rclone' && args[0] === 'copyto') return { stdout: '', stderr: '' };
      if (cmd === 'rclone' && args[0] === 'lsjson') {
        // Deliberately wrong size to simulate corrupted/incomplete remote upload
        return { stdout: JSON.stringify([{ Size: 1, Hashes: { sha256: 'deadbeef' } }]), stderr: '' };
      }
      return execFile(cmd, args);
    };

    const mgr = new ProjectArchiveManager({
      dataDir,
      appRootDir: path.join(tmp, 'tunlink-app'),
      isPathOnOsDiskFn: () => false,
      execFileFn: mockExec,
      nowFn: () => nowMs
    });
    mgr.updatePolicy({ archiveDir: path.join(tmp, 'vault'), hostRetentionDays: 30, remoteTarget: 'gdrive', rcloneRemote: 'gdrive:' });

    const arch = (await mgr.createProjectArchive({ projectId: 'pgd', projectName: 'PGD', projectPath: projDir, confirmProjectName: 'PGD' })).archive;
    nowMs += 31 * DAY_MS;
    const tick = await mgr.runLifecycleTick({ nowMs });
    assert.equal(tick.offloaded.length, 0);
    assert.equal(tick.offloadErrors.length, 1);
    assert.equal(fs.existsSync(arch.archivePath), true, 'Host copy MUST stay intact when remote verification fails');
    assert.equal(mgr.listArchives().find((x) => x.id === arch.id).status, 'host_vault');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('copyDirectoryAtomicVerified & bindOrRelocateFolderAsync verify count, bytes, and SHA-256 on move', async () => {
  const tmp = mkTmp('tl-atomic-move-');
  const dataDir = path.join(tmp, 'data');
  const srcDir = path.join(tmp, 'src');
  const dstDir = path.join(tmp, 'dst');
  const copyDir = path.join(tmp, 'copy');
  try {
    fs.mkdirSync(path.join(srcDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'a.txt'), 'alpha');
    fs.writeFileSync(path.join(srcDir, 'sub', 'b.txt'), 'bravo');

    const copied = await copyDirectoryAtomicVerified(srcDir, copyDir);
    assert.equal(copied.verified, true);
    assert.equal(copied.fileCount, 2);
    assert.equal(copied.totalBytes, 10);

    const cfg = { nodeId: 'n1', projects: [{ id: 'mv', name: 'MV', path: srcDir }] };
    const ctxMgr = new ProjectContextManager({ dataDir, getConfig: () => cfg, saveConfig: () => {} });
    const progress = [];
    const moved = await ctxMgr.bindOrRelocateFolderAsync('mv', {
      targetPath: dstDir,
      mode: 'move',
      onProgress: (p) => progress.push(p.phase)
    });
    assert.equal(moved.ok, true);
    assert.equal(fs.existsSync(srcDir), false);
    assert.equal(fs.readFileSync(path.join(dstDir, 'sub', 'b.txt'), 'utf8'), 'bravo');
    assert.equal(cfg.projects[0].path, dstDir);
    assert.ok(progress.includes('done'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Safe delete supports Vietnamese NFC/NFD confirm names, permits data/projects/<slug>, and ships wrapped radio card UI', async () => {
  const appRoot = '/home/alice/TunLink';
  const dataDir = '/home/alice/TunLink/data';
  const projInsideData = assertSafeProjectDeletePath('/home/alice/TunLink/data/projects/demo-ban-pho', {
    appRootDir: appRoot,
    dataDir,
    homeDir: '/home/alice',
    platform: 'linux'
  });
  assert.equal(projInsideData, '/home/alice/TunLink/data/projects/demo-ban-pho');
  assert.throws(
    () => assertSafeProjectDeletePath(dataDir, { appRootDir: appRoot, dataDir, homeDir: '/home/alice', platform: 'linux' }),
    (err) => err.code === 'UNSAFE_DELETE_PATH'
  );

  const tmp = mkTmp('tl-arch-nfc-');
  const projDir = path.join(tmp, 'pho');
  try {
    fs.mkdirSync(projDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, 'index.html'), '<h1>Pho</h1>', 'utf8');
    const vnNameNfc = 'Dự án bán phở'.normalize('NFC');
    const vnNameNfd = 'Dự án bán phở'.normalize('NFD');
    const mgr = new ProjectArchiveManager({
      dataDir: path.join(tmp, 'data'),
      appRootDir: path.join(tmp, 'app'),
      isPathOnOsDiskFn: () => false
    });
    mgr.updatePolicy({ archiveDir: path.join(tmp, 'vault') });
    const out = await mgr.createProjectArchive({
      projectId: 'pho',
      projectName: vnNameNfc,
      projectPath: projDir,
      confirmProjectName: vnNameNfd,
      deleteOriginal: true
    });
    assert.equal(out.ok, true);
    assert.equal(fs.existsSync(projDir), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const chatHtml = fs.readFileSync(new URL('../public/chat.html', import.meta.url), 'utf8');
  const chatCss = fs.readFileSync(new URL('../public/chat.css', import.meta.url), 'utf8');
  const chatJs = fs.readFileSync(new URL('../public/chat.js', import.meta.url), 'utf8');
  assert.ok(chatHtml.includes('data-sdel-mode="archive_and_delete"'));
  assert.ok(chatHtml.includes('class="sdel-radio-desc"'));
  assert.ok(chatHtml.includes('id="sdel-lock-hint"'));
  assert.match(chatCss, /\.chat-modal\s*\{[^}]*z-index:\s*2000;/s);
  assert.ok(chatCss.includes('.sdel-radio-card.is-selected'));
  assert.ok(chatJs.includes('function syncSafeDeleteModeUi'));
});
