import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { safeAtomicWriteJsonFile } from '../src/config.mjs';

test('safeAtomicWriteJsonFile preserves existing file intact on ENOSPC temp write failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-enospc-'));
  try {
    const target = path.join(dir, 'tunlink.config.json');
    const original = JSON.stringify({ nodeId: 'node-679f1574', trustedPeers: { 'node-9888bc6c': { nodeName: 'hub' } } }, null, 2);
    fs.writeFileSync(target, original, 'utf8');

    const enospcFs = {
      mkdirSync: fs.mkdirSync,
      existsSync: fs.existsSync,
      unlinkSync: fs.unlinkSync,
      statSync: fs.statSync,
      renameSync: fs.renameSync,
      copyFileSync: fs.copyFileSync,
      chmodSync: fs.chmodSync,
      writeFileSync: () => {
        const err = new Error('ENOSPC: no space left on device');
        err.code = 'ENOSPC';
        throw err;
      }
    };

    assert.throws(() => {
      safeAtomicWriteJsonFile(target, JSON.stringify({ nodeId: 'node-empty' }), { fsImpl: enospcFs });
    }, /ENOSPC/);

    // Original file MUST remain completely untouched (never truncated to 0 bytes!)
    assert.equal(fs.readFileSync(target, 'utf8'), original);
    // No leftover .tmp files
    assert.deepEqual(fs.readdirSync(dir), ['tunlink.config.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('safeAtomicWriteJsonFile maintains lastGoodPath and refuses to overwrite populated backup when callback returns false', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-lastgood-'));
  try {
    const target = path.join(dir, 'tunlink.config.json');
    const lastGood = path.join(dir, 'tunlink.config.last-good.json');
    const goodPayload = JSON.stringify({ nodeId: 'node-679f1574', trustedPeers: { 'node-9888bc6c': {} } });
    const blankPayload = JSON.stringify({ nodeId: 'node-50c20e77', trustedPeers: {} });

    safeAtomicWriteJsonFile(target, goodPayload, {
      lastGoodPath: lastGood,
      shouldUpdateLastGood: () => true
    });
    assert.equal(fs.readFileSync(target, 'utf8'), goodPayload);
    assert.equal(fs.readFileSync(lastGood, 'utf8'), goodPayload);

    // Next save is blank (e.g. crash fallback): primary updates, but last-good backup is PRESERVED
    safeAtomicWriteJsonFile(target, blankPayload, {
      lastGoodPath: lastGood,
      shouldUpdateLastGood: () => false
    });
    assert.equal(fs.readFileSync(target, 'utf8'), blankPayload);
    assert.equal(fs.readFileSync(lastGood, 'utf8'), goodPayload);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadConfig recovers a 0-byte corrupted tunlink.config.json from tunlink.config.last-good.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-recover-'));
  try {
    fs.writeFileSync(path.join(dir, 'tunlink.config.json'), '', 'utf8'); // 0-byte ENOSPC casualty
    const backup = {
      nodeId: 'node-679f1574',
      nodeName: 'tun-ubun-3080',
      trustedPeers: {
        'node-9888bc6c': {
          nodeId: 'node-9888bc6c',
          nodeName: 'tungstalker-ubuntu24',
          lanIp: '192.168.34.191',
          httpPort: 48788
        }
      }
    };
    fs.writeFileSync(path.join(dir, 'tunlink.config.last-good.json'), JSON.stringify(backup, null, 2), 'utf8');

    const stdout = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', "import { loadConfig } from './src/config.mjs'; const c = loadConfig(); console.log(JSON.stringify({ nodeId: c.nodeId, peers: Object.keys(c.trustedPeers || {}) }));"],
      {
        cwd: process.cwd(),
        env: { ...process.env, TUNLINK_DATA_DIR: dir },
        encoding: 'utf8'
      }
    );
    const lastLine = stdout.trim().split(/\r?\n/).pop();
    const parsed = JSON.parse(lastLine);
    assert.equal(parsed.nodeId, 'node-679f1574');
    assert.deepEqual(parsed.peers, ['node-9888bc6c']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
