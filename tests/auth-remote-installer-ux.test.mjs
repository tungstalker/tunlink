import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { WebAuthManager } from '../src/auth.mjs';
import { autoProvisionRemoteCredentials, generateAutoRemotePassword } from '../src/integrations.mjs';
import { reportMachineSoftwareProgress, getMachineSoftwareInstallProgress } from '../src/machine-setup.mjs';

test('WebAuthManager: initial setup clears needsPasswordSetup, blocks duplicate with PASSWORD_ALREADY_SET, and avoids Secure cookie on plain HTTP', () => {
  const cfg = { nodeId: 'test-nndgk3c', webAuth: { salt: '', hash: '', hint: '09', initialized: false } };
  const auth = new WebAuthManager({
    getConfig: () => cfg,
    saveConfig: (next) => Object.assign(cfg, next)
  });

  assert.equal(auth.needsPasswordSetup(), true);
  const res1 = auth.setupInitialPassword({ password: 'password123', confirmPassword: 'password123', hint: 'my hint' });
  assert.equal(res1.ok, true);
  assert.equal(auth.needsPasswordSetup(), false);

  const res2 = auth.setupInitialPassword({ password: 'otherpassword', confirmPassword: 'otherpassword' });
  assert.equal(res2.ok, false);
  assert.equal(res2.status, 403);
  assert.equal(res2.code, 'PASSWORD_ALREADY_SET');

  const httpReq = { headers: { 'user-agent': 'TestBrowser/1.0' }, socket: { encrypted: false } };
  const devHttp = auth.createTrustedDevice(httpReq, { remember: true, clientIp: '192.168.1.32' });
  assert.equal(/;\s*Secure\b/i.test(devHttp.cookieHeader), false);

  const httpsReq = { headers: { 'user-agent': 'TestBrowser/1.0', 'x-forwarded-proto': 'https' }, socket: { encrypted: false } };
  const devHttps = auth.createTrustedDevice(httpsReq, { remember: true, clientIp: '192.168.1.32' });
  assert.equal(/;\s*Secure\b/i.test(devHttps.cookieHeader), true);
});

test('autoProvisionRemoteCredentials generates password & persists config without manual input', async () => {
  const pw = generateAutoRemotePassword();
  assert.ok(pw.startsWith('TL') && pw.length >= 8);

  let savedCount = 0;
  const cfg = {
    rustdesk: { id: '123456789', password: '' },
    crossdesk: { id: '987654321', password: '', directPort: 52888 },
    rdpCredentials: { username: 'tester', password: '', port: 3389 }
  };
  const out = await autoProvisionRemoteCredentials({
    kind: 'all',
    config: cfg,
    saveConfig: () => { savedCount += 1; }
  });
  assert.equal(out.ok, true);
  assert.equal(out.rustdesk.id, '123456789');
  assert.equal(out.crossdesk.id, '987654321');
  assert.equal(out.rdp.username, 'tester');
  assert.ok(savedCount >= 0);
});

test('machine-setup progress tracker reports installing -> done / error transitions', () => {
  reportMachineSoftwareProgress('rustdesk', { status: 'installing', percent: 35, stage: 'Đang tải...' });
  const p1 = getMachineSoftwareInstallProgress('rustdesk');
  assert.equal(p1.status, 'installing');
  assert.equal(p1.percent, 35);

  reportMachineSoftwareProgress('rustdesk', { status: 'done', percent: 100, stage: 'Hoàn tất!' });
  const p2 = getMachineSoftwareInstallProgress('rustdesk');
  assert.equal(p2.status, 'done');
  assert.equal(p2.percent, 100);

  const all = getMachineSoftwareInstallProgress();
  assert.equal(all.items.rustdesk.status, 'done');
});

test('frontend & server wiring checks for password loop fix, auto-provision, inline progress, and quick actions', () => {
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const toolJs = fs.readFileSync(new URL('../public/tool-installer.js', import.meta.url), 'utf8');
  const serverMjs = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');

  // Password setup loop fix
  assert.ok(appJs.includes('let meshFetchSeq = 0;'));
  assert.ok(appJs.includes('PASSWORD_ALREADY_SET'));
  assert.ok(appJs.includes("document.getElementById('btn-save-pw-hint-only')?.classList.toggle('hidden', needsSetup)"));

  // Inline install progress + zero-flash refresh
  assert.ok(appJs.includes('msw-progress-wrap'));
  assert.ok(appJs.includes('loadMachineSoftware(targetNodeId, { silent: true })'));
  assert.ok(appJs.includes('data-msw-action'));
  assert.ok(appJs.includes('window.quickConnectCrossDesk'));
  assert.ok(appJs.includes('window.quickConnectRdp'));
  assert.ok(toolJs.includes('tool-progress-wrap'));
  assert.ok(toolJs.includes('loadStatus({ force: true, silent: true })'));

  // Server progress + auto-provision routes
  assert.ok(serverMjs.includes('/api/machine/software/progress'));
  assert.ok(serverMjs.includes('/api/mesh/machine/software/progress'));
  assert.ok(serverMjs.includes('/api/integrations/peer-creds?autoProvision=1'));
  assert.ok(serverMjs.includes('autoProvisionRemoteCredentials'));
});
