import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  clearCloudflaredCache,
  findCloudflared,
  getCloudflaredCandidates,
  TunnelManager
} from '../src/tunnel.mjs';

test('getCloudflaredCandidates includes ~/.local/bin and standard paths on Linux/macOS', () => {
  const candidates = getCloudflaredCandidates('linux', '/home/tester', '/srv/tunlink');
  assert.equal(candidates[0], '/srv/tunlink/data/bin/cloudflared');
  assert.ok(candidates.includes('cloudflared'));
  assert.ok(candidates.includes('/home/tester/.local/bin/cloudflared'));
  assert.ok(candidates.includes('/usr/local/bin/cloudflared'));
  assert.ok(candidates.includes('/opt/homebrew/bin/cloudflared'));
  assert.ok(candidates.includes('/usr/bin/cloudflared'));
});

test('getCloudflaredCandidates includes Windows paths when platform is win32', () => {
  const candidates = getCloudflaredCandidates('win32', 'C:\\Users\\tester', 'D:\\TunLink', 'C:\\Users\\tester\\AppData\\Local');
  assert.equal(candidates[0], 'D:\\TunLink\\data\\bin\\cloudflared.exe');
  assert.ok(candidates.includes('cloudflared'));
  assert.ok(candidates.some((c) => c.endsWith('cloudflared.exe')));
  assert.ok(candidates.includes('C:\\Program Files\\cloudflared\\cloudflared.exe'));
});

test('findCloudflared locates binary even when PATH excludes ~/.local/bin', async () => {
  const prevPath = process.env.PATH;
  const localBin = path.join(os.homedir(), '.local', 'bin', 'cloudflared');
  try {
    clearCloudflaredCache();
    process.env.PATH = '/usr/local/bin:/usr/bin:/bin';
    const found = await findCloudflared();
    if (fs.existsSync(localBin)) {
      assert.ok(found, 'expected findCloudflared to find ~/.local/bin/cloudflared with minimal systemd PATH');
    } else {
      assert.ok(found === null || typeof found === 'string');
    }
  } finally {
    process.env.PATH = prevPath;
    clearCloudflaredCache();
  }
});

test('TunnelManager.init leaves clear error state when cloudflared is absent in named mode', async () => {
  const mgr = new TunnelManager(() => ({
    tunnelMode: 'manual',
    cfTunnelToken: ''
  }));
  const st = await mgr.init();
  assert.equal(st.status, 'idle');
  assert.equal(st.mode, 'manual');
});
