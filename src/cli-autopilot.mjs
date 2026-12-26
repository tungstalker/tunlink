import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';

const ANSI_ESCAPE_RE = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]/g;

export function stripAnsiCodes(str = '') {
  return String(str || '').replace(ANSI_ESCAPE_RE, '');
}

const PY_PTY_BRIDGE = [
  'import os, pty, select, signal, subprocess, sys',
  'cmd = sys.argv[1:]',
  'master, slave = pty.openpty()',
  'proc = subprocess.Popen(cmd, stdin=slave, stdout=slave, stderr=slave, close_fds=True, start_new_session=True)',
  'os.close(slave)',
  'stdin_fd = sys.stdin.buffer.fileno()',
  'stdout_fd = sys.stdout.buffer.fileno()',
  'os.set_blocking(master, False)',
  'open_fds = [master, stdin_fd]',
  'while True:',
  '    r, _, _ = select.select(open_fds, [], [], 0.05)',
  '    if master in r:',
  '        try:',
  '            data = os.read(master, 4096)',
  '        except OSError:',
  '            data = b""',
  '        if not data:',
  '            break',
  '        os.write(stdout_fd, data)',
  '    if stdin_fd in r:',
  '        try:',
  '            inp = os.read(stdin_fd, 4096)',
  '        except OSError:',
  '            inp = b""',
  '        if not inp:',
  '            if stdin_fd in open_fds: open_fds.remove(stdin_fd)',
  '        else:',
  '            os.write(master, inp)',
  '    if proc.poll() is not None:',
  '        try:',
  '            while True:',
  '                rem = os.read(master, 4096)',
  '                if not rem: break',
  '                os.write(stdout_fd, rem)',
  '        except OSError: pass',
  '        break',
  'os.close(master)',
  'sys.exit(proc.wait())'
].join('\n');

function hasPython3() {
  if (process.platform === 'win32') return false;
  return fs.existsSync('/usr/bin/python3') || fs.existsSync('/usr/local/bin/python3');
}

export class CliAutoPilotManager {
  constructor({ browserAgent = null, authAssist = null, readAccountOtpFn = null } = {}) {
    this.browserAgent = browserAgent;
    this.authAssist = authAssist;
    this.readAccountOtpFn = readAccountOtpFn;
    this.sessions = new Map();
  }

  _serialize(s) {
    if (!s) return null;
    return {
      id: s.id,
      engine: s.engine,
      command: s.command,
      args: s.args,
      accountId: s.accountId,
      accountEmail: s.accountEmail,
      status: s.status,
      exitCode: s.exitCode,
      detectedUrls: [...s.detectedUrls],
      deviceCode: s.deviceCode,
      submittedOtp: s.submittedOtp,
      autoConfirmCount: s.autoConfirmCount,
      needsUserReason: s.needsUserReason,
      authSessionId: s.authSessionId,
      transcript: s.transcript,
      actionsLog: [...s.actionsLog],
      startedAt: s.startedAt,
      finishedAt: s.finishedAt
    };
  }

  listSessions() {
    return Array.from(this.sessions.values())
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
      .slice(0, 25)
      .map((s) => this._serialize(s));
  }

  getSession(id) {
    const s = this.sessions.get(String(id || '').trim());
    return s ? this._serialize(s) : null;
  }

  sendInput(id, text = '') {
    const s = this.sessions.get(String(id || '').trim());
    if (!s || !s.child || s.status === 'done' || s.status === 'failed' || s.status === 'stopped') {
      throw new Error('Phiên CLI Auto-Pilot không còn chạy.');
    }
    try {
      s.child.stdin.write(String(text));
      return { ok: true };
    } catch (err) {
      throw new Error(`Không gửi được input tới CLI: ${err.message}`);
    }
  }

  stopSession(id) {
    const s = this.sessions.get(String(id || '').trim());
    if (!s) throw new Error('Không tìm thấy phiên CLI Auto-Pilot.');
    if (s._timeoutTimer) {
      clearTimeout(s._timeoutTimer);
      s._timeoutTimer = null;
    }
    if (s.child && !s.child.killed) {
      try { s.child.kill('SIGTERM'); } catch {}
    }
    if (s.status === 'running' || s.status === 'waiting-otp' || s.status === 'needs-user-action') {
      s.status = 'stopped';
      s.finishedAt = new Date().toISOString();
    }
    return this._serialize(s);
  }

  cleanup() {
    for (const [id] of this.sessions) {
      try { this.stopSession(id); } catch {}
    }
  }

  async startSession({
    command = '',
    args = [],
    cwd = os.homedir(),
    env = process.env,
    accountId = '',
    accountEmail = '',
    engine = '',
    autoConfirmPrompts = true,
    autoOpenUrls = true,
    autoSubmitOtp = true,
    otpWaitMs = 45000,
    timeoutMs = 180000
  } = {}) {
    const cmd = String(command || '').trim();
    if (!cmd) throw new Error('Thiếu lệnh CLI cần chạy.');
    const argList = Array.isArray(args) ? args.map(String) : [];

    const id = `cli-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const session = {
      id,
      engine: String(engine || cmd).trim(),
      command: cmd,
      args: argList,
      accountId: String(accountId || '').trim(),
      accountEmail: String(accountEmail || '').trim(),
      status: 'running', // running | waiting-otp | needs-user-action | done | failed | stopped
      exitCode: null,
      detectedUrls: [],
      deviceCode: '',
      submittedOtp: false,
      autoConfirmCount: 0,
      needsUserReason: '',
      authSessionId: '',
      transcript: '',
      actionsLog: [],
      startedAt: new Date().toISOString(),
      finishedAt: null,
      child: null,
      _lastConfirmAt: 0,
      _lastConfirmKey: '',
      _otpRequested: false,
      _timeoutTimer: null
    };
    this.sessions.set(id, session);
    if (this.sessions.size > 30) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey && oldestKey !== id) {
        try { this.stopSession(oldestKey); } catch {}
        this.sessions.delete(oldestKey);
      }
    }

    const spawnCmd = hasPython3()
      ? { file: 'python3', args: ['-u', '-c', PY_PTY_BRIDGE, cmd, ...argList] }
      : { file: cmd, args: argList };

    const child = spawn(spawnCmd.file, spawnCmd.args, {
      cwd: cwd || os.homedir(),
      env: { ...env, TERM: 'xterm-256color', FORCE_COLOR: '0' },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    child.stdin?.on('error', () => {});
    session.child = child;

    const writeStdin = (data, logLabel = '') => {
      try {
        if (child.stdin && child.stdin.writable) {
          child.stdin.write(data);
          if (logLabel) session.actionsLog.push(logLabel);
          return true;
        }
      } catch {}
      return false;
    };

    const ensureAuthAssist = (verifyUrl = '', notes = '') => {
      if (!this.authAssist) return '';
      if (session.authSessionId) {
        const existing = this.authAssist.getSession(session.authSessionId);
        if (existing) {
          if (verifyUrl && !existing.verifyUrl) existing.verifyUrl = verifyUrl;
          return existing.id;
        }
      }
      const created = this.authAssist.createSession({
        accountId: session.accountId,
        accountEmail: session.accountEmail,
        service: session.engine || 'AI CLI',
        verifyUrl,
        requestedBy: 'ai',
        notes: notes || `Auto-Pilot CLI (${session.engine})`
      });
      session.authSessionId = created.id;
      return created.id;
    };

    const handleOtpPrompt = async () => {
      if (session._otpRequested || session.submittedOtp) return;
      session._otpRequested = true;
      session.status = 'waiting-otp';
      session.actionsLog.push('📩 Phát hiện yêu cầu mã OTP — đang tự động quét Email...');

      if (typeof this.readAccountOtpFn !== 'function') {
        ensureAuthAssist('', 'CLI yêu cầu nhập mã OTP');
        session.status = 'needs-user-action';
        session.needsUserReason = 'CLI yêu cầu mã OTP nhưng chưa cấu hình hàm đọc Email OTP.';
        return;
      }

      const deadline = Date.now() + Math.max(2000, Number(otpWaitMs) || 45000);
      while (Date.now() < deadline && session.status === 'waiting-otp' && !session.submittedOtp && !child.killed) {
        try {
          const out = await this.readAccountOtpFn({
            accountId: session.accountId,
            email: session.accountEmail,
            requestedBy: 'ai'
          });
          if (out?.ok && out.code) {
            const wrote = writeStdin(`${out.code}\r`, `🔑 Đã tự động điền mã OTP (${out.source || 'email'}) vào CLI.`);
            if (wrote) {
              session.submittedOtp = true;
              session.status = 'running';
              if (this.authAssist && session.authSessionId) {
                try { this.authAssist.attachOtp(session.authSessionId, { ...out, code: '***' }); } catch {}
              }
            }
            return;
          }
          if (out?.needsAppPassword) {
            session.status = 'needs-user-action';
            session.needsUserReason = out.error || 'Chưa cấu hình App Password hoặc OAuth2 để tự đọc OTP.';
            ensureAuthAssist('', session.needsUserReason);
            return;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 1500));
      }

      if (!session.submittedOtp && session.status === 'waiting-otp') {
        session.status = 'needs-user-action';
        session.needsUserReason = 'Hết thời gian chờ mã OTP từ Email.';
        ensureAuthAssist('', session.needsUserReason);
      }
    };

    const processChunk = (rawChunk) => {
      const clean = stripAnsiCodes(rawChunk.toString('utf8'));
      if (!clean) return;
      session.transcript = (session.transcript + clean).slice(-32768);
      const tail = session.transcript.slice(-1200);

      // 1. Detect auth/login URLs and device codes
      const urlMatches = clean.match(/https?:\/\/[^\s"'<>()]+/gi) || [];
      for (const rawU of urlMatches) {
        const u = rawU.replace(/[.,;!?)]+$/, '');
        if (!session.detectedUrls.includes(u)) {
          session.detectedUrls.push(u);
          if (/(accounts\.google|login|oauth|auth|device|verify|anthropic|openai|github\.com\/login)/i.test(u)) {
            session.actionsLog.push(`🔗 Phát hiện link đăng nhập: ${u}`);
            ensureAuthAssist(u, `Mở link xác minh cho ${session.engine}`);
            if (autoOpenUrls && this.browserAgent && typeof this.browserAgent.open === 'function') {
              this.browserAgent.open({ url: u }).catch(() => {});
            }
          }
        }
      }
      const devMatch = clean.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/);
      if (devMatch && !session.deviceCode) {
        session.deviceCode = devMatch[1];
        session.actionsLog.push(`🔐 Mã thiết bị (Device Code): ${session.deviceCode}`);
      }

      // 2. Detect human-required CAPTCHA / phone tap
      if (/(captcha|verify you are human|tap\s+yes\s+on\s+your\s+phone|confirm\s+on\s+your\s+phone)/i.test(tail)) {
        if (session.status === 'running') {
          session.status = 'needs-user-action';
          session.needsUserReason = 'Cần người dùng xác nhận trên điện thoại hoặc vượt CAPTCHA thủ công.';
          ensureAuthAssist(session.detectedUrls[0] || '', session.needsUserReason);
          session.actionsLog.push(`📱 ${session.needsUserReason}`);
        }
        return;
      }

      // 3. Detect OTP / verification code prompt
      if (
        autoSubmitOtp &&
        !session._otpRequested &&
        /(enter\s+(?:the\s+)?(?:verification|otp|security|authorization)\s*code|enter\s+code\s*:|paste\s+(?:the\s+)?(?:authorization\s+)?code|nhập\s+mã\s*(?:otp|xác\s*minh))/i.test(tail)
      ) {
        handleOtpPrompt().catch(() => {});
        return;
      }

      // 4. Safe confirmation prompts (Press Enter, [Y/n], Trust this folder...)
      if (autoConfirmPrompts) {
        const now = Date.now();
        let confirmPayload = '';
        let confirmKey = '';
        if (/(press\s+(?:enter|return|any\s+key)(?:\s+to\s+continue)?|hit\s+enter)/i.test(tail)) {
          confirmPayload = '\r';
          confirmKey = 'enter';
        } else if (/(\(y\/n\)|\[y\/n\]|\[Y\/n\]|continue\?\s*\[|trust\s+(?:this\s+)?(?:folder|workspace|directory)|do\s+you\s+trust)/i.test(tail)) {
          confirmPayload = 'y\r';
          confirmKey = 'yes';
        }
        if (confirmPayload && (now - session._lastConfirmAt > 800 || session._lastConfirmKey !== confirmKey)) {
          session._lastConfirmAt = now;
          session._lastConfirmKey = confirmKey;
          if (writeStdin(confirmPayload, `⏎ Tự động xác nhận (${confirmKey}) cho CLI`)) {
            session.autoConfirmCount += 1;
          }
        }
      }
    };

    child.stdout?.on('data', processChunk);
    child.stderr?.on('data', processChunk);

    child.on('error', (err) => {
      if (session._timeoutTimer) {
        clearTimeout(session._timeoutTimer);
        session._timeoutTimer = null;
      }
      session.status = 'failed';
      session.exitCode = 1;
      session.finishedAt = new Date().toISOString();
      session.actionsLog.push(`❌ Lỗi chạy CLI: ${err.message}`);
    });

    child.on('exit', (code) => {
      if (session._timeoutTimer) {
        clearTimeout(session._timeoutTimer);
        session._timeoutTimer = null;
      }
      session.exitCode = typeof code === 'number' ? code : 1;
      if (session.status !== 'stopped') {
        session.status = session.exitCode === 0 ? 'done' : 'failed';
      }
      session.finishedAt = new Date().toISOString();
      if (session.exitCode === 0 && this.authAssist && session.authSessionId) {
        try {
          const authS = this.authAssist.getSession(session.authSessionId);
          if (authS && (authS.status === 'waiting-phone-confirm' || authS.status === 'otp-received')) {
            this.authAssist.confirmSession(session.authSessionId, {
              approved: true,
              note: `CLI ${session.engine} đã hoàn tất tự động (exit 0)`
            });
          }
        } catch {}
      }
    });

    session._timeoutTimer = setTimeout(() => {
      if (session.status === 'running' || session.status === 'waiting-otp') {
        session.actionsLog.push(`⏱️ Hết thời gian chờ CLI (${Math.round(timeoutMs / 1000)}s).`);
        try { this.stopSession(id); } catch {}
      }
    }, Math.max(5000, Number(timeoutMs) || 180000));
    session._timeoutTimer.unref?.();

    return this._serialize(session);
  }
}
