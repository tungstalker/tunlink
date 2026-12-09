import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractOtpFromEmailText, readLatestOtpForAccount } from '../src/email-otp-reader.mjs';
import { AuthAssistManager } from '../src/auth-assist.mjs';
import { AiPoolManager } from '../src/ai-pool.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('extractOtpFromEmailText extracts English, Vietnamese, and Google G-codes while ignoring years', () => {
  const g = extractOtpFromEmailText({
    subject: 'Google Verification Code',
    body: 'Copyright 2026 Google LLC. Your verification code is G-482910.'
  });
  assert.equal(g.code, '482910');
  assert.equal(g.confidence, 'high');

  const vn = extractOtpFromEmailText({
    subject: 'Mã xác minh tài khoản AI',
    body: 'Năm 2026. Mã xác minh của bạn là: 908214. Hết hạn sau 10 phút. https://auth.example.com/verify?token=abc'
  });
  assert.equal(vn.code, '908214');
  assert.equal(vn.verifyUrl, 'https://auth.example.com/verify?token=abc');
  assert.equal(vn.confidence, 'high');

  const noYear = extractOtpFromEmailText({
    subject: 'Security alert 2026',
    body: 'No numeric code here, signed 2026.'
  });
  assert.equal(noYear.code, '');
});

test('readLatestOtpForAccount reads OTP from Gmail OAuth2 and IMAP App Password, enforcing allowAiOtpRead', async () => {
  const oauthMock = {
    vault: {
      channels: [{ id: 'ch-g1', kind: 'gmail', enabled: true, config: { email: 'user@gmail.com' } }]
    },
    listRecentGmailMessages: async () => ({
      ok: true,
      messages: [
        {
          id: 'm-1',
          from: 'noreply@openai.com',
          subject: 'OpenAI verification',
          date: new Date().toISOString(),
          body: 'Your security code is 771823'
        }
      ]
    })
  };

  const outOauth = await readLatestOtpForAccount({
    account: { accountEmail: 'user@gmail.com', allowAiOtpRead: true },
    cloudHub: oauthMock,
    requestedBy: 'ai'
  });
  assert.equal(outOauth.ok, true);
  assert.equal(outOauth.source, 'gmail-oauth2');
  assert.equal(outOauth.code, '771823');

  const outImap = await readLatestOtpForAccount({
    account: {
      accountEmail: 'worker@gmail.com',
      gmailAppPassword: 'abcd efgh ijkl mnop',
      imapHost: 'imap.gmail.com',
      imapPort: 993,
      allowAiOtpRead: true
    },
    requestedBy: 'user',
    imapFetcher: async () => [
      {
        from: 'accounts@anthropic.com',
        subject: 'Claude login code',
        date: new Date().toISOString(),
        body: 'Login passcode: 554129'
      }
    ]
  });
  assert.equal(outImap.ok, true);
  assert.equal(outImap.source, 'gmail-imap');
  assert.equal(outImap.code, '554129');

  await assert.rejects(
    () =>
      readLatestOtpForAccount({
        account: { accountEmail: 'worker@gmail.com', gmailAppPassword: 'xxx', allowAiOtpRead: false },
        requestedBy: 'ai'
      }),
    /đang tắt quyền cho AI tự đọc mã OTP/
  );
});

test('AuthAssistManager tracks phone verification sessions, OTP attachment, confirm & cancel', () => {
  const mgr = new AuthAssistManager();
  const s = mgr.createSession({
    accountId: 'acc-1',
    accountEmail: 'tun@gmail.com',
    targetNodeId: 'node-laptop',
    targetNodeName: 'Laptop',
    service: 'Gemini CLI',
    phoneNodeId: 'node-phone',
    phoneNodeName: 'Pixel Phone'
  });
  assert.equal(s.status, 'waiting-phone-confirm');

  const withOtp = mgr.attachOtp(s.id, { code: '334455', from: 'Google', source: 'gmail-imap' });
  assert.equal(withOtp.status, 'otp-received');
  assert.equal(withOtp.otpCode, '334455');

  const confirmed = mgr.confirmSession(s.id, { approved: true, confirmedByNodeId: 'node-phone', confirmedByNodeName: 'Pixel Phone' });
  assert.equal(confirmed.status, 'verified');
  assert.equal(confirmed.confirmedByNodeName, 'Pixel Phone');

  const cancelled = mgr.cancelSession(s.id);
  assert.equal(cancelled.status, 'cancelled');
});

test('AiPoolManager encrypts/syncs accounts with peer token AES-256-GCM and rejects wrong peer token', () => {
  const hubVault = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-hub-pool-'));
  const peerVault = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-peer-pool-'));
  try {
    const hubPool = new AiPoolManager({ vaultPath: path.join(hubVault, 'pool.vault.json'), isTest: true });
    const created = hubPool.upsertCliAccount({
      id: 'acc-sync-test',
      engine: 'all',
      accountEmail: 'syncuser@gmail.com',
      accountPassword: 'SuperSecretPassword!',
      gmailAppPassword: 'abcd efgh ijkl mnop',
      allowAiOtpRead: true,
      autoSyncToDevices: true
    });
    assert.equal(created.hasPassword, true);
    assert.equal(created.hasGmailAppPassword, true);

    const payload = hubPool.exportSwarmAccountsSyncPayload('peer-pair-secret-123', { accountId: created.id });
    assert.equal(payload.count, 1);

    const peerPool = new AiPoolManager({ vaultPath: path.join(peerVault, 'pool.vault.json'), isTest: true });
    assert.throws(() => peerPool.importSwarmAccountsSyncPayload('wrong-token', payload));

    const imported = peerPool.importSwarmAccountsSyncPayload('peer-pair-secret-123', payload);
    assert.equal(imported.ok, true);
    assert.equal(imported.count, 1);
    const decryptedOnPeer = peerPool.getAccountCredentialsForTrustedUse('syncuser@gmail.com');
    assert.equal(decryptedOnPeer.password, 'SuperSecretPassword!');
    assert.equal(decryptedOnPeer.gmailAppPassword, 'abcdefghijklmnop');
  } finally {
    fs.rmSync(hubVault, { recursive: true, force: true });
    fs.rmSync(peerVault, { recursive: true, force: true });
  }
});

test('Server, Swarm, and UI wire cross-device sync, phone verification banner & email OTP controls', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');
  const swarmJs = fs.readFileSync(path.join(ROOT_DIR, 'src/swarm.mjs'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');

  assert.match(serverJs, /\/api\/ai-pool\/accounts\/sync-devices/);
  assert.match(serverJs, /\/api\/ai-pool\/accounts\/read-otp/);
  assert.match(serverJs, /\/api\/auth-assist\/start/);
  assert.match(serverJs, /\/api\/auth-assist\/confirm/);
  assert.match(serverJs, /\/api\/peer-ai\/accounts\/sync/);

  assert.match(swarmJs, /extractOtpRequestsFromReply/);
  assert.match(swarmJs, /extractPhoneVerifyRequestsFromReply/);

  assert.match(indexHtml, /id="auth-assist-banner"/);
  assert.match(indexHtml, /id="ap-acc-app-pass"/);
  assert.match(indexHtml, /id="btn-ap-sync-accounts-devices"/);

  assert.match(appJs, /syncAccountsToAllDevices/);
  assert.match(appJs, /readOtpForAccount/);
  assert.match(appJs, /startAuthAssistForAccount/);
  assert.match(appJs, /confirmAuthAssistSession/);
});
