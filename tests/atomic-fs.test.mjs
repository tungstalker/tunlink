import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWriteFileSync } from '../src/atomic-fs.mjs';

test('atomicWriteFileSync creates parent dirs, writes content cleanly, enforces mode, and leaves zero .tmp files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-atomic-fs-'));
  try {
    const target = path.join(tmpDir, 'nested', 'state.json');
    atomicWriteFileSync(target, '{"ok":true}', { encoding: 'utf8', mode: 0o600 });
    assert.equal(fs.readFileSync(target, 'utf8'), '{"ok":true}');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(target).mode & 0o777, 0o600);
    }
    assert.deepEqual(fs.readdirSync(path.dirname(target)), ['state.json']);

    // Overwriting an existing directory fails rename and MUST clean up temp file
    const dirTarget = path.join(tmpDir, 'as-dir');
    fs.mkdirSync(dirTarget);
    assert.throws(() => atomicWriteFileSync(dirTarget, 'oops', 'utf8'));
    const leftovers = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('encrypted vault and auth stores do not perform bare fs.writeFileSync on vault/devices paths', () => {
  const checked = [
    'src/auth.mjs',
    'src/chat-bridge.mjs',
    'src/cloud-hub.mjs',
    'src/ecosystem.mjs',
    'src/external-api.mjs',
    'src/freellmapi.mjs',
    'src/machine-credentials.mjs',
    'src/help-requests.mjs',
    'src/bridge.mjs',
    'src/customizations.mjs',
    'src/daily-tasks.mjs',
    'src/gpu-fan.mjs',
    'src/workflow-engine.mjs',
    'src/worklog.mjs',
    'src/model-catalog.mjs',
    'src/updater.mjs',
    'src/update-mirror.mjs',
    'src/self-evolve.mjs'
  ];
  for (const rel of checked) {
    const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
    assert.equal(/fs\.writeFileSync\s*\(\s*(?:VAULT_PATH|DEVICES_PATH|NOTES_PATH|WORKLOG_PATH|canaryPath|this\.canaryPath|this\.vaultPath|this\._crypto\.vaultPath|vaultPath|this\.file|this\.filePath|this\.statePath|this\.storagePath|dataPath\(\)|getHostManifestPath\(|getIncidentPath\(|this\._getNonGitStatePath\()/.test(src), false, `${rel} must use atomicWriteFileSync`);
  }
});

test('escapeWinCmdQuoted neutralizes newlines, NULs, trailing backslashes, quotes, and % expansion', async () => {
  const { escapeWinCmdQuoted } = await import('../src/executor.mjs');
  assert.equal(escapeWinCmdQuoted('a\r\nb\0c'), 'a b c');
  assert.equal(escapeWinCmdQuoted('path\\to\\dir\\'), 'path\\to\\dir\\\\');
  assert.equal(escapeWinCmdQuoted('say "hi"'), 'say \\"hi\\"');
  assert.equal(escapeWinCmdQuoted('echo %SECRET%'), 'echo %%SECRET%%');
  assert.equal(escapeWinCmdQuoted('\\"quoted'), '\\\\\\"quoted');
});

test('SwarmCrdtLedger blocks prototype keys and clamps non-finite/negative vectorClock values on load', async () => {
  const { SwarmCrdtLedger } = await import('../src/ledger.mjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-ledger-vc-'));
  try {
    const filePath = path.join(tmpDir, 'ledger.json');
    fs.writeFileSync(
      filePath,
      '{"version":1,"nodeId":"n1","vectorClock":{"ok":3.9,"neg":-5,"bad":"abc","__proto__":99,"constructor":77,"toString":55},"entries":[]}',
      'utf8'
    );
    const ledger = new SwarmCrdtLedger({ dataDir: tmpDir, filename: 'ledger.json', nodeId: 'n1' });
    assert.equal(ledger.vectorClock.ok, 3);
    assert.equal(ledger.vectorClock.neg, 0);
    assert.equal(ledger.vectorClock.bad, 0);
    assert.equal(Object.prototype.hasOwnProperty.call(ledger.vectorClock, 'constructor'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(ledger.vectorClock, 'toString'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(ledger.vectorClock, '__proto__'), false);
    ledger._save();
    assert.deepEqual(fs.readdirSync(tmpDir), ['ledger.json']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PairingManager persists atomically with 0o600 and prunes NaN/missing timestamps', async () => {
  const { PairingManager } = await import('../src/pairing.mjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-pairing-nan-'));
  try {
    const storePath = path.join(tmpDir, 'pairing.pending.json');
    const pm = new PairingManager({ storePath });
    pm.outgoing.set('bad-req', { reqId: 'bad-req', createdAt: NaN });
    pm.invites.set('inv-nan', { token: 'inv-nan', expiresAt: undefined, multiUse: false, usedCount: 0, maxUses: 1 });
    pm.invites.set('inv-ok', { token: 'inv-ok', expiresAt: Date.now() + 60_000, multiUse: false, usedCount: 0, maxUses: 1 });
    pm.prune();
    assert.equal(pm.outgoing.has('bad-req'), false);
    assert.equal(pm.invites.has('inv-nan'), false);
    assert.equal(pm.invites.has('inv-ok'), true);
    if (process.platform !== 'win32' && fs.existsSync(storePath)) {
      assert.equal(fs.statSync(storePath).mode & 0o777, 0o600);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('all Content-Disposition routes in src/server.mjs include X-Content-Type-Options: nosniff', () => {
  const lines = fs.readFileSync(path.join(process.cwd(), 'src', 'server.mjs'), 'utf8').split('\n');
  const missing = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].includes('Content-Disposition')) {
      const win = lines.slice(Math.max(0, i - 8), Math.min(lines.length, i + 9)).join('\n');
      if (!win.includes("'X-Content-Type-Options': 'nosniff'")) {
        missing.push(`L${i + 1}: ${lines[i].trim()}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('freellmapi sudo docker-compose uses POSIX single-quoting and machine-credentials guards stdin errors', () => {
  const flmSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'freellmapi.mjs'), 'utf8');
  assert.equal(flmSrc.includes('cd "${cwd}" && (docker compose'), false);
  assert.match(flmSrc, /const shQuote = \(s\) =>/);
  const credSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'machine-credentials.mjs'), 'utf8');
  const errHandlers = credSrc.match(/child\.stdin\.on\('error', \(\) => \{\}\);/g) || [];
  assert.equal(errHandlers.length >= 2, true);
});

test('long-lived worker stdin pipes attach error handlers and linux-dpms-guard clamps xset seconds', () => {
  for (const [rel, pattern] of [
    ['src/cli-autopilot.mjs', /child\.stdin\?\.on\('error'/],
    ['src/voice.mjs', /proc\.stdin\?\.on\('error'/],
    ['src/control.mjs', /this\.proc\.stdin\?\.on\('error'/],
    ['src/linux-dpms-guard.mjs', /Math\.max\(1,\s*Math\.min\(86400,\s*Math\.round\(Number\(this\.timeoutSeconds\)/]
  ]) {
    const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
    assert.match(src, pattern, `${rel} missing safety guard`);
  }
});
