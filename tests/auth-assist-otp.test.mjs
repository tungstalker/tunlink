import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractOtpFromEmailText, parseImapFetchBlocks, readLatestOtpForAccount, runAccountConnectionTest } from '../src/email-otp-reader.mjs';
import { AuthAssistManager } from '../src/auth-assist.mjs';
import { AiPoolManager } from '../src/ai-pool.mjs';
import { buildAuthOtpPromptBlock } from '../src/swarm.mjs';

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

test('parseImapFetchBlocks decodes multipart/alternative base64 and >4KB quoted-printable HTML with split digit tags', () => {
  const b64Body = Buffer.from('Xin chào,\nMã xác minh của bạn là: 619482.\nHết hạn sau 10 phút.', 'utf8').toString('base64');
  const padding = '<div>' + 'x'.repeat(4600) + '</div>';
  const qpHtml = `<html><body>${padding}<p>Your verification code is: <span>8</span><span>4</span>&#8203;<span>2</span><span>9</span><span>1</span><span>7</span></p></body></html>`;
  const rawFetch = [
    '* 101 FETCH (BODY[HEADER.FIELDS (FROM SUBJECT DATE CONTENT-TRANSFER-ENCODING)] {95}',
    'From: Google <no-reply@accounts.google.com>',
    'Subject: Google Verification',
    'Date: Fri, 11 Dec 2026 07:30:00 +0000',
    '',
    ' BODY[TEXT] {600}',
    '--boundary-abc-1',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64Body,
    '--boundary-abc-1--',
    ')',
    '* 102 FETCH (BODY[HEADER.FIELDS (FROM SUBJECT DATE CONTENT-TRANSFER-ENCODING)] {95}',
    'From: OpenAI <noreply@openai.com>',
    'Subject: OpenAI login code',
    'Date: Fri, 11 Dec 2026 07:31:00 +0000',
    '',
    ` BODY[TEXT] {${qpHtml.length + 200}}`,
    '--boundary-xyz-2',
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    qpHtml,
    '--boundary-xyz-2--',
    ')',
    'T4 OK FETCH completed'
  ].join('\r\n');

  const parsed = parseImapFetchBlocks(rawFetch);
  assert.equal(parsed.length, 2);

  // Reversed order: latest (102) first, 101 second
  const otpHtml = extractOtpFromEmailText(parsed[0]);
  assert.equal(otpHtml.code, '842917');
  assert.equal(otpHtml.confidence, 'high');

  const otpB64 = extractOtpFromEmailText(parsed[1]);
  assert.equal(otpB64.code, '619482');
  assert.equal(otpB64.confidence, 'high');
});

test('readLatestOtpForAccount supports Android notification fallback and surfaces Gmail OAuth2 errors', async () => {
  const oauthFailMock = {
    vault: {
      channels: [{ id: 'ch-g2', kind: 'gmail', enabled: true, config: { email: 'user@gmail.com' } }]
    },
    listRecentGmailMessages: async () => {
      throw new Error('Request had insufficient authentication scopes');
    }
  };

  const outErr = await readLatestOtpForAccount({
    account: { accountEmail: 'user@gmail.com', allowAiOtpRead: true },
    cloudHub: oauthFailMock,
    requestedBy: 'user'
  });
  assert.equal(outErr.ok, false);
  assert.equal(outErr.needsAppPassword, true);
  assert.match(outErr.error, /insufficient authentication scopes/i);

  const outAndroid = await readLatestOtpForAccount({
    account: { accountEmail: 'user@gmail.com', allowAiOtpRead: true },
    cloudHub: oauthFailMock,
    requestedBy: 'user',
    androidNotificationsFetcher: async () => [
      {
        packageName: 'com.google.android.gm',
        title: 'Google Verification Code',
        text: 'Your Google verification code is G-731905',
        postTime: Date.now()
      }
    ]
  });
  assert.equal(outAndroid.ok, true);
  assert.equal(outAndroid.source, 'android-notification');
  assert.equal(outAndroid.code, '731905');
});

test('AuthAssistManager.startAutoOtpPolling finds delayed OTP, stops on needsAppPassword, and cleans up on cancel', async () => {
  const mgr = new AuthAssistManager();
  const s1 = mgr.createSession({ accountEmail: 'delayed@gmail.com', service: 'Gemini CLI' });
  let calls = 0;
  const started = mgr.startAutoOtpPolling(
    s1.id,
    async () => {
      calls += 1;
      if (calls < 2) return { ok: false, error: 'Chưa có thư mới' };
      return { ok: true, code: '992211', from: 'Google', source: 'gmail-imap' };
    },
    { intervalMs: 50, maxDurationMs: 2000, maxAttempts: 5 }
  );
  assert.equal(started, true);
  assert.equal(mgr.getSession(s1.id).autoPollStatus, 'polling');

  await new Promise((r) => setTimeout(r, 220));
  const done1 = mgr.getSession(s1.id);
  assert.equal(calls, 2);
  assert.equal(done1.status, 'otp-received');
  assert.equal(done1.otpCode, '992211');
  assert.equal(done1.autoPollStatus, 'found');

  // Stops immediately when mailbox is not configured
  const s2 = mgr.createSession({ accountEmail: 'noapp@gmail.com', service: 'Claude CLI' });
  let s2Calls = 0;
  mgr.startAutoOtpPolling(
    s2.id,
    async () => {
      s2Calls += 1;
      return { ok: false, needsAppPassword: true, error: 'Thiếu App Password' };
    },
    { intervalMs: 50, maxDurationMs: 2000, maxAttempts: 5 }
  );
  await new Promise((r) => setTimeout(r, 140));
  assert.equal(s2Calls, 1);
  assert.equal(mgr.getSession(s2.id).autoPollStatus, 'stopped');

  // Cancels cleanly
  const s3 = mgr.createSession({ accountEmail: 'cancel@gmail.com', service: 'Codex CLI' });
  mgr.startAutoOtpPolling(
    s3.id,
    async () => ({ ok: false, error: 'waiting' }),
    { intervalMs: 80, maxDurationMs: 2000, maxAttempts: 5 }
  );
  const cancelled = mgr.cancelSession(s3.id);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.autoPollStatus, 'stopped');
});

test('buildAuthOtpPromptBlock includes CloudHub Gmail OAuth2 channels and emits both [read-otp] and [phone-verify]', () => {
  const aiPoolMock = {
    getPublicState: () => ({
      cliAccounts: [
        { accountEmail: 'cli@gmail.com', enabled: true, allowAiOtpRead: true, hasGmailAppPassword: false }
      ]
    })
  };
  const cloudHubMock = {
    vault: {
      channels: [
        { id: 'ch-1', kind: 'gmail', enabled: true, config: { email: 'oauth@gmail.com' } }
      ]
    }
  };
  const promptBlock = buildAuthOtpPromptBlock(aiPoolMock, cloudHubMock);
  assert.match(promptBlock, /KHÔNG cần đăng nhập Google/i);
  assert.match(promptBlock, /oauth@gmail\.com \[OTP-ready\]/);
  assert.match(promptBlock, /cli@gmail\.com/);
  assert.match(promptBlock, /\[read-otp\]/);
  assert.match(promptBlock, /\[phone-verify\]/);
});

test('AiPoolManager.updateAccountAppPassword saves encrypted 16-char App Password and rejects short passwords', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-apppass-'));
  try {
    const pool = new AiPoolManager({ vaultPath: path.join(tmpDir, 'pool.vault.json'), isTest: true });
    const created = pool.upsertCliAccount({
      id: 'acc-app-pass-test',
      engine: 'gemini',
      accountEmail: 'tester@gmail.com'
    });
    assert.equal(created.hasGmailAppPassword, false);

    assert.throws(() => pool.updateAccountAppPassword(created.id, { gmailAppPassword: '123' }), /16 ký tự/);

    const updated = pool.updateAccountAppPassword(created.id, {
      gmailAppPassword: 'abcd efgh ijkl mnop',
      imapHost: 'imap.gmail.com',
      allowAiOtpRead: true
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.account.hasGmailAppPassword, true);
    assert.equal(updated.account.allowAiOtpRead, true);

    const creds = pool.getAccountCredentialsForTrustedUse(created.id);
    assert.equal(creds.gmailAppPassword, 'abcdefghijklmnop');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runAccountConnectionTest checks IMAP, Gmail OAuth2, CLI session, and Browser CDP with actionable hints', async () => {
  const okRes = await runAccountConnectionTest({
    creds: { accountEmail: 'good@gmail.com', gmailAppPassword: 'abcd efgh ijkl mnop', imapHost: 'imap.gmail.com', imapPort: 993 },
    accountPublic: { accountEmail: 'good@gmail.com', hasSessionFiles: true },
    browserAgent: { getStatus: () => ({ preferredBackend: 'cdp-chromium', backends: { cdpChromium: { available: true, executablePath: '/usr/bin/chromium' } } }) },
    imapFetcher: async () => [{ from: 'Google', subject: 'Test', date: new Date().toISOString() }]
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.mailReady, true);
  assert.equal(okRes.cliReady, true);
  assert.equal(okRes.overallStatus, 'ok');

  const authFailRes = await runAccountConnectionTest({
    creds: { accountEmail: 'bad@gmail.com', gmailAppPassword: 'wrongpassword123', imapHost: 'imap.gmail.com', imapPort: 993 },
    accountPublic: { accountEmail: 'bad@gmail.com', hasSessionFiles: false },
    imapFetcher: async () => { throw new Error('IMAP T1 failed: T1 NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)'); }
  });
  assert.equal(authFailRes.mailReady, false);
  assert.equal(authFailRes.overallStatus, 'error');
  const imapCheck = authFailRes.checks.find((c) => c.id === 'imap');
  assert.equal(imapCheck.status, 'error');
  assert.equal(imapCheck.actionHint, 'app-password');
  assert.match(imapCheck.detail, /Xác minh 2 bước.*App Password 16 ký tự/i);

  const oauthRes = await runAccountConnectionTest({
    creds: { accountEmail: 'oauth@gmail.com' },
    accountPublic: { accountEmail: 'oauth@gmail.com', hasSessionFiles: true },
    cloudHub: {
      vault: { channels: [{ id: 'ch-1', kind: 'gmail', enabled: true, config: { email: 'oauth@gmail.com' } }], drives: [] },
      listRecentGmailMessages: async () => ({ ok: true, messages: [{ id: 'm1' }] })
    }
  });
  assert.equal(oauthRes.mailReady, true);
  assert.equal(oauthRes.overallStatus, 'ok');
});

test('Server, HTML modal, and UI wire guided App Password popup and 1-click connection test', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');

  assert.match(serverJs, /\/app-password/);
  assert.match(serverJs, /\/test-connection/);
  assert.match(indexHtml, /id="account-setup-modal"/);
  assert.match(indexHtml, /myaccount\.google\.com\/apppasswords/);
  assert.match(indexHtml, /id="btn-acc-setup-run-test"/);
  assert.match(appJs, /openAccountSetupModal/);
  assert.match(appJs, /saveAccountSetupAppPassword/);
  assert.match(appJs, /testAccountConnection/);
});

test('AuthAssistManager._pruneExpired drops sessions with invalid, missing, or far-future timestamps', () => {
  const mgr = new AuthAssistManager({ ttlMs: 60_000 });
  const valid = mgr.createSession({ accountEmail: 'ok@gmail.com', service: 'Gemini CLI' });
  mgr.sessions.push(
    { id: 'bad-ts', status: 'waiting-phone-confirm', updatedAt: 'not-a-date', createdAt: 'nope' },
    { id: 'missing-ts', status: 'waiting-phone-confirm' },
    { id: 'future-ts', status: 'waiting-phone-confirm', updatedAt: new Date(Date.now() + 10 * 60_000).toISOString() }
  );
  mgr._pruneExpired();
  assert.deepEqual(mgr.sessions.map((s) => s.id), [valid.id]);
});
