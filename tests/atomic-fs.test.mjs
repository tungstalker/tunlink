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
