import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AutoUpdater } from '../src/updater.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  verifyArtifactSha256,
  verifyMacAppBundle,
  findNewMacCrashReports,
  atomicUpdateMacAppBundle
} from '../src/macos-app-updater.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'tunlink-mac-stab-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeApp(baseDir, name, marker) {
  const appPath = path.join(baseDir, name);
  fs.mkdirSync(path.join(appPath, 'Contents', 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(appPath, 'Contents', 'MacOS', 'TunLink'), `bin:${marker}`, 'utf8');
  fs.writeFileSync(path.join(appPath, 'Contents', 'Info.plist'), `<plist>${marker}</plist>`, 'utf8');
  return appPath;
}

test('TunLinkApp.swift removes unsafe JSONSerialization(reqId), uses Codable/JSONEncoder, main-thread eval, desktop.log & LaunchAgent separation', () => {
  const swift = fs.readFileSync(path.join(ROOT_DIR, 'desktop/macos/TunLinkApp.swift'), 'utf8');
  assert.doesNotMatch(swift, /JSONSerialization\.data\(withJSONObject:\s*reqId\)/);
  assert.doesNotMatch(swift, /JSONSerialization\.data\(withJSONObject:\s*payload\)/);
  assert.match(swift, /struct LocalFetchPayload:\s*Codable/);
  assert.match(swift, /struct BootStatePayload:\s*Codable/);
  assert.match(swift, /JSONEncoder\(\)\.encode/);
  assert.match(swift, /JSONSerialization\.isValidJSONObject/);
  assert.match(swift, /DispatchQueue\.main\.async\s*\{\s*self\.webview\?\.evaluateJavaScript/);
  assert.match(swift, /Library\/Logs\/TunLink/);
  assert.match(swift, /desktop\.log/);
  assert.match(swift, /NSSetUncaughtExceptionHandler/);
  assert.match(swift, /func isLaunchAgentInstalled\(\)/);
  assert.match(swift, /com\.tunlink\.server\.plist/);
});

test('desktop/build-macos.sh signs inside-out without --deep; setup-macos.sh & install-macos.sh silence keepalive trap and use ThrottleInterval 5', () => {
  const buildSh = fs.readFileSync(path.join(ROOT_DIR, 'desktop/build-macos.sh'), 'utf8');
  const setupSh = fs.readFileSync(path.join(ROOT_DIR, 'setup-macos.sh'), 'utf8');
  const installSh = fs.readFileSync(path.join(ROOT_DIR, 'install-macos.sh'), 'utf8');
  const macNode = fs.readFileSync(path.join(ROOT_DIR, 'src/macos-node.mjs'), 'utf8');

  assert.doesNotMatch(buildSh, /codesign\s+--force\s+--deep/);
  assert.doesNotMatch(buildSh, /codesign[^\n]*--deep/);
  assert.match(buildSh, /codesign --force --sign - "\$BIN_OUT"/);
  assert.match(buildSh, /codesign --force --sign - "\$APP_BUNDLE"/);
  assert.match(buildSh, /codesign --verify --strict/);

  for (const [name, src] of [['setup-macos.sh', setupSh], ['install-macos.sh', installSh]]) {
    assert.match(src, /trap 'exit 0' TERM INT HUP/, `${name} must trap TERM cleanly`);
    assert.match(src, /disown "\$SUDO_KEEPALIVE_PID"/, `${name} must disown keepalive`);
    assert.match(src, /wait "\$SUDO_KEEPALIVE_PID"/, `${name} must wait keepalive on cleanup`);
  }

  assert.match(setupSh, /--rebuild-app/);
  assert.match(setupSh, /<key>ThrottleInterval<\/key>\s*<integer>5<\/integer>/);
  assert.match(macNode, /<key>ThrottleInterval<\/key><integer>5<\/integer>/);
  assert.match(setupSh, /TARGET_BAK=/);
  assert.match(setupSh, /TunLink\*\.ips/);

  // Verify disowned keepalive cleanup prints zero "Terminated" noise in bash
  const out = execFileSync('bash', ['-c', `
    set -euo pipefail
    SUDO_KEEPALIVE_PID=""
    cleanup() {
      if [ -n "$SUDO_KEEPALIVE_PID" ]; then
        kill "$SUDO_KEEPALIVE_PID" >/dev/null 2>&1 || true
        wait "$SUDO_KEEPALIVE_PID" >/dev/null 2>&1 || true
        SUDO_KEEPALIVE_PID=""
      fi
    }
    trap cleanup EXIT
    (trap 'exit 0' TERM INT HUP; while true; do sleep 15 & wait $! 2>/dev/null || exit 0; done) >/dev/null 2>&1 &
    SUDO_KEEPALIVE_PID=$!
    disown "$SUDO_KEEPALIVE_PID" 2>/dev/null || true
    sleep 0.05
    echo "CLEAN_EXIT"
  `], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(out.trim(), 'CLEAN_EXIT');
});

test('macos-app-updater verifies SHA-256, arch, codesign, performs atomic .bak swap, and auto-rolls back on crash/healthcheck failure', async () => {
  const tmp = makeTempDir();
  try {
    // 1. SHA-256 check
    const zipFile = path.join(tmp, 'app.zip');
    fs.writeFileSync(zipFile, 'zip-bytes-123');
    const goodSha = crypto.createHash('sha256').update('zip-bytes-123').digest('hex');
    assert.equal(verifyArtifactSha256(zipFile, goodSha).ok, true);
    assert.equal(verifyArtifactSha256(zipFile, 'deadbeef').ok, false);

    // 2. verifyMacAppBundle arch/codesign checks
    const srcApp = makeFakeApp(tmp, 'TunLink-new.app', 'v2');
    const dstApp = makeFakeApp(tmp, 'TunLink.app', 'v1');
    const diagDir = path.join(tmp, 'DiagnosticReports');
    fs.mkdirSync(diagDir, { recursive: true });

    const mockExecArm64 = async (bin, args) => {
      if (bin === 'lipo') return { stdout: 'arm64 x86_64\n', stderr: '' };
      if (bin === 'codesign') return { stdout: '', stderr: '' };
      if (bin === 'cp') {
        fs.cpSync(args[1], args[2], { recursive: true });
        return { stdout: '', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    };

    const badArchExec = async (bin) => {
      if (bin === 'lipo') return { stdout: 'x86_64\n', stderr: '' };
      return { stdout: '', stderr: '' };
    };
    assert.equal((await verifyMacAppBundle(srcApp, { expectedArch: 'arm64', execFileFn: badArchExec })).ok, false);
    assert.equal((await verifyMacAppBundle(srcApp, { expectedArch: 'arm64', execFileFn: mockExecArm64 })).ok, true);

    // 3. Success path: atomic swap, healthy check, .bak cleaned
    const okRes = await atomicUpdateMacAppBundle({
      srcApp,
      dstApp,
      zipPath: zipFile,
      expectedSha256: goodSha,
      expectedArch: 'arm64',
      healthcheckDurationMs: 100,
      pollIntervalMs: 40,
      diagDir,
      execFileFn: mockExecArm64,
      fetchFn: async () => ({ status: 200 }),
      sleepFn: async () => {}
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.rolledBack, false);
    assert.equal(fs.readFileSync(path.join(dstApp, 'Contents', 'Info.plist'), 'utf8'), '<plist>v2</plist>');
    assert.equal(fs.existsSync(`${dstApp}.bak`), false);

    // 4. Rollback path: new `.ips` crash report appears during healthcheck -> reverts to `.bak` and relaunches
    const v3App = makeFakeApp(tmp, 'TunLink-v3.app', 'v3-crash');
    const openedArgs = [];
    const crashExec = async (bin, args) => {
      if (bin === 'open') {
        openedArgs.push(args);
        if (args.includes('-n')) {
          fs.writeFileSync(path.join(diagDir, `TunLink-${Date.now()}.ips`), 'crash');
        }
        return { stdout: '', stderr: '' };
      }
      return mockExecArm64(bin, args);
    };
    const rbRes = await atomicUpdateMacAppBundle({
      srcApp: v3App,
      dstApp,
      expectedArch: 'arm64',
      healthcheckDurationMs: 200,
      pollIntervalMs: 40,
      diagDir,
      execFileFn: crashExec,
      fetchFn: async () => ({ status: 200 }),
      sleepFn: async () => {}
    });
    assert.equal(rbRes.ok, false);
    assert.equal(rbRes.rolledBack, true);
    assert.match(rbRes.reason, /crash report/i);
    assert.equal(findNewMacCrashReports(diagDir, 0).length, 1);
    assert.equal(fs.readFileSync(path.join(dstApp, 'Contents', 'Info.plist'), 'utf8'), '<plist>v2</plist>');
    assert.ok(openedArgs.some((a) => a[0] === '-a' && a[1] === dstApp), 'must relaunch previous app after rollback');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('AutoUpdater backs off unpushed Hub versions without git-fetch storms, uses --no-tags & this.dataDir, and ships macOS AI guide', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-mac-upd-backoff-'));
  try {
    let checkCalls = 0;
    const upd = new AutoUpdater({
      repoDir: tmp,
      dataDir: tmp,
      getConfig: () => ({ autoUpdate: true }),
      getAppVersion: () => '5.25.340'
    });
    upd.checkAndMaybeUpdate = async () => {
      checkCalls += 1;
      return { ok: true, updated: false, state: { available: false, status: 'up-to-date' } };
    };

    const r1 = upd.notifyPeerVersion('5.25.341', { peerName: 'demo-hub', cooldownMs: 0, fromHost: true });
    assert.equal(r1.triggered, true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(checkCalls, 1);
    assert.equal(upd.state.hostAheadUnpushed?.version, '5.25.341');

    // Immediate repeat for same unpushed Hub version must back off
    const r2 = upd.notifyPeerVersion('5.25.341', { peerName: 'demo-hub', cooldownMs: 0, fromHost: true });
    assert.equal(r2.triggered, false);
    assert.equal(r2.reason, 'unpushed_backoff');
    assert.equal(checkCalls, 1);

    // A newer Hub version resets backoff immediately
    const r3 = upd.notifyPeerVersion('5.25.342', { peerName: 'demo-hub', cooldownMs: 0, fromHost: true });
    assert.equal(r3.triggered, true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(checkCalls, 2);

    const updaterSrc = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'updater.mjs'), 'utf8');
    assert.equal(updaterSrc.includes('recordSystemIncident(DATA_DIR,'), false, 'must use this.dataDir instead of undefined DATA_DIR');
    assert.ok(updaterSrc.includes("'--no-tags'"), 'git fetch should use --no-tags for faster macOS checks');
    assert.ok(updaterSrc.includes("'.git', 'index.lock'"), 'must guard disk-version auto-restart against .git/index.lock');

    const guidePath = path.resolve(import.meta.dirname, '..', 'docs', 'MACOS_AI_GUIDE.md');
    const agentsPath = path.resolve(import.meta.dirname, '..', 'AGENTS.md');
    assert.equal(fs.existsSync(guidePath), true, 'docs/MACOS_AI_GUIDE.md must exist');
    assert.ok(fs.readFileSync(agentsPath, 'utf8').includes('docs/MACOS_AI_GUIDE.md'), 'AGENTS.md must point to docs/MACOS_AI_GUIDE.md');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
