import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import {
  OPTIONAL_STUDIO_MODULES,
  StudioModuleManager,
  compareSemver,
  isNodeVersionSupported
} from '../src/studio-modules.mjs';
import { STUDIO_PRODUCTS } from '../src/studio-products.mjs';
import { isAllowedPortalSlotApiPath } from '../src/slots.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('OPTIONAL_STUDIO_MODULES registers OpenMotion without altering built-in STUDIO_PRODUCTS', () => {
  assert.deepEqual(STUDIO_PRODUCTS.map((p) => p.id), ['video', 'game', 'admin', 'bridge']);
  const om = OPTIONAL_STUDIO_MODULES.find((m) => m.id === 'openmotion');
  assert.ok(om);
  assert.equal(om.path, '/products/openmotion');
  assert.equal(om.repoUrl, 'https://github.com/nexu-io/openmotion');
  assert.equal(om.minNodeVersion, '22.18.0');
  assert.ok(om.features.length >= 3);
});

test('compareSemver and isNodeVersionSupported validate Node 22.18+ threshold accurately', () => {
  assert.equal(compareSemver('22.18.0', '22.18.0'), 0);
  assert.equal(compareSemver('22.19.1', '22.18.0'), 1);
  assert.equal(compareSemver('20.20.2', '22.18.0'), -1);

  assert.equal(isNodeVersionSupported('20.20.2'), false);
  assert.equal(isNodeVersionSupported('22.17.9'), false);
  assert.equal(isNodeVersionSupported('22.18.0'), true);
  assert.equal(isNodeVersionSupported('v26.11.1'), true);
  assert.equal(isNodeVersionSupported(''), false);
});

test('StudioModuleManager enforces path containment and rejects unknown modules', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mod-guard-'));
  try {
    const mgr = new StudioModuleManager({
      modulesRoot: tmpRoot,
      detectPrereqsFn: async () => ({
        git: true,
        npm: true,
        ffmpeg: false,
        currentNodeVersion: '22.18.0',
        preferredNodeBin: 'node',
        preferredNodeBinDir: '',
        preferredNodeVersion: '22.18.0',
        minNodeVersion: '22.18.0',
        nodeOk: true
      })
    });
    assert.equal(await mgr.getModuleStatus('../etc'), null);
    assert.throws(() => mgr.resolveContainedDir('../escape'));
    assert.throws(() => mgr.resolveContainedDir('/abs/path'));
    await assert.rejects(() => mgr.installModule('unknown'), /không tồn tại/);
    await assert.rejects(() => mgr.startModule('unknown'), /không tồn tại/);
    await assert.rejects(() => mgr.uninstallModule('unknown'), /không tồn tại/);

    const st = await mgr.getModuleStatus('openmotion');
    assert.equal(st.installed, false);
    assert.equal(st.installedBytes, 0);
    assert.equal(st.state, 'not_installed');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('StudioModuleManager local install, start/stop lifecycle, and uninstall keep sibling dirs untouched', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mod-local-'));
  const siblingFile = path.join(tmpRoot, 'keep-me.txt');
  fs.writeFileSync(siblingFile, 'safe-data', 'utf8');

  const commands = [];
  let fakeChild = null;
  const fakeExec = async (bin, args) => {
    commands.push({ bin, args });
    if (bin === 'git' && args.includes('clone')) {
      const targetDir = args[args.length - 1];
      fs.mkdirSync(path.join(targetDir, '.git', 'refs', 'heads'), { recursive: true });
      fs.writeFileSync(path.join(targetDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
      fs.writeFileSync(path.join(targetDir, '.git', 'refs', 'heads', 'main'), 'abcdef1234567890\n', 'utf8');
      fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({ name: 'openmotion' }), 'utf8');
    } else if (bin.startsWith('npm') && args.includes('build:studio')) {
      const omDir = path.join(tmpRoot, 'openmotion');
      fs.mkdirSync(path.join(omDir, 'studio', 'dist'), { recursive: true });
      fs.writeFileSync(path.join(omDir, 'studio', 'dist', 'index.html'), '<h1>OpenMotion</h1>', 'utf8');
    }
    return { stdout: 'ok', stderr: '' };
  };

  const fakeSpawn = () => {
    const ev = new EventEmitter();
    ev.pid = 43210;
    ev.killed = false;
    ev.stdout = new EventEmitter();
    ev.stderr = new EventEmitter();
    ev.kill = () => {
      ev.killed = true;
      ev.emit('exit', 0, 'SIGTERM');
    };
    fakeChild = ev;
    return ev;
  };

  try {
    const mgr = new StudioModuleManager({
      modulesRoot: tmpRoot,
      execFileFn: fakeExec,
      spawnFn: fakeSpawn,
      detectPrereqsFn: async () => ({
        git: true,
        npm: true,
        ffmpeg: true,
        currentNodeVersion: '22.18.0',
        preferredNodeBin: '/usr/local/bin/node',
        preferredNodeBinDir: '/usr/local/bin',
        preferredNodeVersion: '22.18.0',
        minNodeVersion: '22.18.0',
        nodeOk: true
      })
    });

    const res = await mgr.installModule('openmotion', { mode: 'local', port: 49123 });
    assert.equal(res.started, true);
    await res.jobPromise;

    assert.ok(commands.some((c) => c.bin === 'git' && c.args.includes('filter.lfs.smudge=')));
    assert.ok(commands.some((c) => c.bin.startsWith('npm') && c.args[0] === 'ci'));
    assert.ok(commands.some((c) => c.bin.startsWith('npm') && c.args[1] === 'build:studio'));

    const installed = await mgr.getModuleStatus('openmotion');
    assert.equal(installed.installed, true);
    assert.equal(installed.localInstalled, true);
    assert.equal(installed.studioBuilt, true);
    assert.equal(installed.gitCommit, 'abcdef12');
    assert.equal(installed.state, 'installed');
    assert.ok(installed.installedBytes > 0);

    const started = await mgr.startModule('openmotion', { port: 49123 });
    assert.equal(started.state, 'running');
    assert.equal(started.pid, 43210);
    assert.equal(started.port, 49123);
    assert.ok(fakeChild);

    const stopped = await mgr.stopModule('openmotion');
    assert.equal(stopped.state, 'installed');
    assert.equal(stopped.pid, null);

    const removed = await mgr.uninstallModule('openmotion', { target: 'all' });
    assert.equal(removed.installed, false);
    assert.equal(removed.installedBytes, 0);
    assert.equal(removed.state, 'not_installed');
    assert.equal(fs.readFileSync(siblingFile, 'utf8'), 'safe-data');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('StudioModuleManager supports ultra-lightweight skill install & Node <22.18 start guard', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mod-skill-'));
  try {
    const mgr = new StudioModuleManager({
      modulesRoot: tmpRoot,
      fetchFn: async (url) => ({
        ok: true,
        status: 200,
        text: async () => `# Mock from ${url}`
      }),
      detectPrereqsFn: async () => ({
        git: true,
        npm: true,
        ffmpeg: false,
        currentNodeVersion: '20.20.2',
        preferredNodeBin: 'node',
        preferredNodeBinDir: '',
        preferredNodeVersion: '20.20.2',
        minNodeVersion: '22.18.0',
        nodeOk: false
      })
    });

    const installRes = await mgr.installModule('openmotion', { mode: 'skill' });
    await installRes.jobPromise;
    const st = await mgr.getModuleStatus('openmotion');
    assert.equal(st.installed, true);
    assert.equal(st.skillInstalled, true);
    assert.equal(st.localInstalled, false);
    assert.equal(st.state, 'installed');

    // Also test Node version guard when local dir exists without Node >= 22.18.0
    const localDir = mgr.resolveContainedDir('openmotion');
    fs.mkdirSync(localDir, { recursive: true });
    fs.writeFileSync(path.join(localDir, 'package.json'), '{}', 'utf8');
    await assert.rejects(() => mgr.startModule('openmotion'), /Node\.js >= 22\.18\.0/);

    const afterUninstall = await mgr.uninstallModule('openmotion', { target: 'all' });
    assert.equal(afterUninstall.installed, false);
    assert.equal(afterUninstall.skillInstalled, false);
    assert.equal(afterUninstall.installedBytes, 0);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Server, Products UI, CSS & slot proxy are properly wired for OpenMotion optional module', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const prodHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.html'), 'utf8');
  const prodJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.js'), 'utf8');
  const prodCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.css'), 'utf8');

  assert.match(serverJs, /StudioModuleManager/);
  assert.match(serverJs, /\/api\/studio\/modules/);
  assert.match(serverJs, /'\/products\/openmotion'/);
  assert.match(serverJs, /studioModules\.stopAll\(\)/);

  assert.match(prodHtml, /data-product-nav="openmotion"/);
  assert.match(prodHtml, /id="launcher-optional-modules-grid"/);
  assert.match(prodHtml, /id="view-openmotion"/);
  assert.match(prodHtml, /id="btn-openmotion-install-local"/);
  assert.match(prodHtml, /id="btn-openmotion-install-skill"/);
  assert.match(prodHtml, /id="btn-openmotion-uninstall"/);

  assert.match(prodJs, /\/products\/openmotion/);
  assert.match(prodJs, /renderOptionalModulesGrid/);
  assert.match(prodJs, /renderOpenMotionView/);
  assert.match(prodJs, /\/api\/studio\/modules\//);

  assert.match(prodCss, /\.optional-modules-section/);
  assert.match(prodCss, /\.module-status-pill/);

  assert.equal(isAllowedPortalSlotApiPath('/api/studio/modules'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/studio/modules/openmotion/status'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/studio/modules/openmotion/install'), true);
});
