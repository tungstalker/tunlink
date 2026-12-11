import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { normalizeRemoteInputPayload } from '../src/control.mjs';
import {
  BrowserAgentManager,
  detectBrowserBackends,
  detectSecurityChallenge,
  parseHtmlPageSummary
} from '../src/browser-agent.mjs';
import { CliAutoPilotManager, stripAnsiCodes } from '../src/cli-autopilot.mjs';
import { AuthAssistManager } from '../src/auth-assist.mjs';
import {
  analyzePromptIntent,
  runComputerControlSequence,
  runAutonomousDesktopBrowserTask
} from '../src/autonomous-router.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('normalizeRemoteInputPayload converts type/x/y aliases, pixels, drag, and right/double clicks', () => {
  const clickNorm = normalizeRemoteInputPayload({ type: 'click', x: 960, y: 540 }, { width: 1920, height: 1080 });
  assert.equal(clickNorm.cmd, 'click');
  assert.equal(clickNorm.nx, 0.5);
  assert.equal(clickNorm.ny, 0.5);
  assert.equal(clickNorm.button, 'left');

  const textNorm = normalizeRemoteInputPayload({ type: 'text', text: 'Xin chào' });
  assert.equal(textNorm.cmd, 'type');
  assert.equal(textNorm.text, 'Xin chào');

  const scrollNorm = normalizeRemoteInputPayload({ type: 'scroll', delta: -240 });
  assert.equal(scrollNorm.cmd, 'wheel');
  assert.equal(scrollNorm.delta, -240);

  const rightNorm = normalizeRemoteInputPayload({ action: 'right_click', x: 0.25, y: 0.75 });
  assert.equal(rightNorm.cmd, 'click');
  assert.equal(rightNorm.button, 'right');

  const dragNorm = normalizeRemoteInputPayload({ action: 'drag', fromX: 192, fromY: 108, toX: 1536, toY: 540 }, { width: 1920, height: 1080 });
  assert.equal(dragNorm.cmd, 'drag');
  assert.equal(dragNorm.fromNx, 0.1);
  assert.equal(dragNorm.fromNy, 0.1);
  assert.equal(dragNorm.toNx, 0.8);
  assert.equal(dragNorm.toNy, 0.5);
});

test('detectSecurityChallenge detects CAPTCHAs and ignores normal pages', () => {
  assert.equal(detectSecurityChallenge('<div class="g-recaptcha"></div>').blocked, true);
  assert.equal(detectSecurityChallenge('Please verify you are human to continue').blocked, true);
  assert.equal(detectSecurityChallenge('<title>Just a moment...</title>', 'https://example.com').blocked, true);
  assert.equal(detectSecurityChallenge('<h1>Dashboard</h1><p>Login successful</p>', 'https://example.com').blocked, false);
});

test('BrowserAgentManager reads live HTTP DOM pages, extracts elements, follows links, and detects CAPTCHA', async () => {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (req.url === '/next') {
      res.end('<html><head><title>Next Page</title></head><body><h1>Trang Tiếp Theo</h1><p>Mã xác nhận đã sẵn sàng.</p></body></html>');
      return;
    }
    if (req.url === '/captcha') {
      res.end('<html><head><title>Security</title></head><body><div class="cf-turnstile"></div><p>Verify you are human</p></body></html>');
      return;
    }
    res.end(`
      <html>
        <head><title>TunLink Test Portal</title></head>
        <body>
          <h1>Cổng Đăng Nhập</h1>
          <input id="email-box" type="email" placeholder="Email của bạn" />
          <a id="go-next" href="/next">Đi tới trang tiếp theo</a>
        </body>
      </html>
    `);
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-browser-test-'));
  const agent = new BrowserAgentManager({ dataDir: tmpDir });
  try {
    const backends = detectBrowserBackends();
    assert.ok(backends && typeof backends.preferredBackend === 'string');

    const opened = await agent.open({ url: baseUrl, headless: true, desktopLaunch: false });
    assert.equal(opened.ok, true);
    assert.equal(opened.title, 'TunLink Test Portal');
    assert.ok(opened.elements.some((e) => e.id === 'email-box' && e.placeholder === 'Email của bạn'));
    assert.ok(opened.elements.some((e) => e.id === 'go-next' && e.href === `${baseUrl}/next`));

    const clicked = await agent.click({ text: 'Đi tới trang tiếp theo' });
    assert.equal(clicked.ok, true);
    assert.equal(clicked.title, 'Next Page');
    assert.match(clicked.text, /Trang Tiếp Theo/);

    const cap = await agent.open({ url: `${baseUrl}/captcha`, headless: true, desktopLaunch: false });
    assert.equal(cap.hasCaptcha, true);
    assert.match(cap.captchaReason, /Cloudflare|người thật/i);
  } finally {
    await agent.close();
    srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CliAutoPilotManager automatically presses Enter, detects OAuth URL, and submits email OTP without manual input', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-cli-autopilot-'));
  const scriptPath = path.join(tmpDir, 'mock-cli.mjs');
  fs.writeFileSync(
    scriptPath,
    `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((res) => rl.question(q, res));
process.stdout.write('Welcome to Mock CLI\\n');
await ask('Press Enter to continue...');
process.stdout.write('Open https://accounts.google.com/o/oauth2/auth?code=abc in your browser\\n');
const otp = await ask('Enter verification code: ');
if (otp.trim() === '558899') {
  process.stdout.write('LOGIN_SUCCESS\\n');
  rl.close();
  process.exit(0);
} else {
  process.stdout.write('INVALID_CODE:' + otp + '\\n');
  rl.close();
  process.exit(2);
}
    `.trim(),
    'utf8'
  );

  const authAssist = new AuthAssistManager();
  const openedUrls = [];
  const fakeBrowser = {
    open: async ({ url }) => {
      openedUrls.push(url);
      return { ok: true, url };
    }
  };
  let otpPolls = 0;
  const mgr = new CliAutoPilotManager({
    browserAgent: fakeBrowser,
    authAssist,
    readAccountOtpFn: async () => {
      otpPolls += 1;
      return { ok: true, code: '558899', source: 'gmail-imap', email: 'auto@gmail.com' };
    }
  });

  try {
    const started = await mgr.startSession({
      command: process.execPath,
      args: [scriptPath],
      accountEmail: 'auto@gmail.com',
      engine: 'gemini',
      otpWaitMs: 6000,
      timeoutMs: 12000
    });

    const deadline = Date.now() + 8000;
    let finalSession = started;
    while (Date.now() < deadline) {
      finalSession = mgr.getSession(started.id);
      if (finalSession.status === 'done' || finalSession.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 80));
    }

    assert.equal(finalSession.status, 'done', `Transcript:\n${finalSession.transcript}\nLogs:\n${finalSession.actionsLog.join('\n')}`);
    assert.equal(finalSession.exitCode, 0);
    assert.ok(finalSession.autoConfirmCount >= 1);
    assert.equal(finalSession.submittedOtp, true);
    assert.ok(otpPolls >= 1);
    assert.ok(openedUrls.some((u) => u.includes('accounts.google.com/o/oauth2/auth')));
    assert.match(finalSession.transcript, /LOGIN_SUCCESS/);
    assert.equal(stripAnsiCodes('\u001b[32mOK\u001b[0m'), 'OK');
  } finally {
    mgr.cleanup();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runAutonomousDesktopBrowserTask runs Observe->Think->Act loop, reads OTP, and halts cleanly on CAPTCHA', async () => {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (req.url === '/captcha') {
      res.end('<html><head><title>Robot Check</title></head><body><div class="g-recaptcha"></div></body></html>');
      return;
    }
    res.end('<html><head><title>Auth Portal</title></head><body><h1>Xác minh tài khoản</h1><button id="btn">Gửi mã</button></body></html>');
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-auto-loop-'));
  const browserAgent = new BrowserAgentManager({ dataDir: tmpDir });
  const authAssist = new AuthAssistManager();

  try {
    let turn = 0;
    const fakeBrain = async (prompt) => {
      turn += 1;
      if (turn === 1) {
        return { reply: JSON.stringify({ action: 'browser_open', url: baseUrl, headless: true, desktopLaunch: false }) };
      }
      if (turn === 2) {
        assert.match(prompt, /Auth Portal/);
        return { reply: JSON.stringify({ action: 'read_otp', email: 'user@gmail.com' }) };
      }
      return { reply: JSON.stringify({ action: 'done', summary: 'Đã mở trang và lấy mã OTP 445566 thành công.' }) };
    };

    const res = await runComputerControlSequence({
      instruction: 'Mở web xác minh và đọc mã OTP tự động',
      callAiBrain: fakeBrain,
      browserAgent,
      authAssist,
      readAccountOtpFn: async () => ({ ok: true, code: '445566', email: 'user@gmail.com', source: 'gmail-oauth2' }),
      maxSteps: 6
    });
    assert.equal(res.ok, true);
    assert.match(res.output, /445566/);
    assert.equal(res.steps.length, 2);

    // CAPTCHA gate stops loop immediately without attempting bypass
    const capRes = await runAutonomousDesktopBrowserTask({
      instruction: 'Kiểm tra trang captcha',
      callAiBrain: async () => ({ reply: JSON.stringify({ action: 'browser_open', url: `${baseUrl}/captcha`, headless: true, desktopLaunch: false }) }),
      browserAgent,
      authAssist,
      maxSteps: 4
    });
    assert.equal(capRes.ok, false);
    assert.equal(capRes.captchaBlocked, true);
    assert.ok(authAssist.listSessions().some((s) => s.service === 'Web Browser CAPTCHA'));
  } finally {
    await browserAgent.close();
    srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Intent detection and server/UI wiring expose browser-agent, desktop-agent, and cli-autopilot', () => {
  const intent = analyzePromptIntent('Hãy đọc trình duyệt web và tự bấm chuột, tự enter đăng nhập');
  assert.equal(intent.wantsBrowser, true);
  assert.equal(intent.wantsDesktopControl, true);

  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');
  const swarmJs = fs.readFileSync(path.join(ROOT_DIR, 'src/swarm.mjs'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');

  assert.match(serverJs, /\/api\/browser-agent\/status/);
  assert.match(serverJs, /\/api\/browser-agent\/action/);
  assert.match(serverJs, /\/api\/desktop-agent\/windows/);
  assert.match(serverJs, /\/api\/desktop-agent\/run/);
  assert.match(serverJs, /\/api\/cli-autopilot\/start/);
  assert.match(swarmJs, /browserAgent:\s*this\.browserAgent/);
  assert.match(swarmJs, /cliAutoPilot:\s*this\.cliAutoPilot/);
  assert.match(appJs, /startCliAutoPilotForAccount/);

  const summary = parseHtmlPageSummary('<html><head><title>Hi</title></head><body><a href="/a">Link A</a></body></html>', 'https://example.com');
  assert.equal(summary.elements[0].href, 'https://example.com/a');
});
