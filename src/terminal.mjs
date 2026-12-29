import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { buildMacExecEnv, isSudoPasswordRequiredError } from './macos-node.mjs';
import { WS_GUID, buildWsFrame, sendWsPong, sendWsClose, WsFrameParser } from './agent-tunnel.mjs';

const execFileAsync = promisify(execFile);
const CWD_MARKER = '__TUNLINK_TERM_CWD__';
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const PTY_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Ensures bare `sudo ` invocations become `sudo -n ` so non-interactive
 * remote commands never hang waiting for a password prompt.
 */
export function rewriteNonInteractiveSudo(command = '') {
  const s = String(command || '');
  return s.replace(/(^|[;&|]\s*|\(\s*)sudo\s+(?!-[a-zA-Z]*[nSvklh]|--non-interactive|--stdin|--validate|--kill|--list)/g, '$1sudo -n ');
}

const sessions = new Map(); // sessionId -> { cwd, updatedAt }

function pruneSessions() {
  const now = Date.now();
  for (const [id, s] of sessions.entries()) {
    if (now - s.updatedAt > SESSION_TTL_MS) sessions.delete(id);
  }
}

export function getTerminalCwd(sessionId = 'default') {
  pruneSessions();
  const s = sessions.get(sessionId);
  if (s && fs.existsSync(s.cwd)) return s.cwd;
  return os.homedir();
}

export async function runTerminalCommand({ sessionId = 'default', command = '', cwd = '' }) {
  pruneSessions();
  const cmd = String(command || '').trim();
  let currentCwd = cwd && fs.existsSync(cwd) ? path.resolve(cwd) : getTerminalCwd(sessionId);

  if (!cmd) {
    sessions.set(sessionId, { cwd: currentCwd, updatedAt: Date.now() });
    return { exitCode: 0, stdout: '', stderr: '', cwd: currentCwd, durationMs: 0 };
  }

  const startedAt = Date.now();

  // Handle pure `cd` directly for instant reliability across drives/tilde
  const cdMatch = cmd.match(/^cd(?:\s+\/d)?(?:\s+(.+))?$/i);
  if (cdMatch && !/[&|;<>]/.test(cmd)) {
    let targetRaw = (cdMatch[1] || '').trim().replace(/^["']|["']$/g, '');
    if (!targetRaw || targetRaw === '~') {
      targetRaw = os.homedir();
    } else if (targetRaw.startsWith('~/') || targetRaw.startsWith('~\\')) {
      targetRaw = path.join(os.homedir(), targetRaw.slice(2));
    }
    const nextDir = path.resolve(currentCwd, targetRaw);
    if (!fs.existsSync(nextDir) || !fs.statSync(nextDir).isDirectory()) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `Không tìm thấy thư mục: ${nextDir}`,
        cwd: currentCwd,
        durationMs: Date.now() - startedAt
      };
    }
    sessions.set(sessionId, { cwd: nextDir, updatedAt: Date.now() });
    return { exitCode: 0, stdout: '', stderr: '', cwd: nextDir, durationMs: Date.now() - startedAt };
  }

  let shell;
  let args;
  const execCmd = process.platform === 'darwin' ? rewriteNonInteractiveSudo(cmd) : cmd;
  if (process.platform === 'win32') {
    shell = 'cmd.exe';
    const wrapped = `${execCmd} & set "_TL_EC=!ERRORLEVEL!" & echo ${CWD_MARKER} & cd & exit /b !_TL_EC!`;
    args = ['/v:on', '/d', '/s', '/c', wrapped];
  } else {
    shell = fs.existsSync('/bin/bash') ? '/bin/bash' : 'sh';
    const wrapped = `{ ${execCmd}; }; _tl_ec=$?; printf "\\n${CWD_MARKER}\\n%s\\n" "$PWD"; exit $_tl_ec`;
    args = ['-c', wrapped];
  }

  let exitCode = 0;
  let rawOut = '';
  let rawErr = '';

  try {
    const { stdout, stderr } = await execFileAsync(shell, args, {
      cwd: currentCwd,
      timeout: 120000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env: process.platform === 'darwin' ? buildMacExecEnv() : process.env
    });
    rawOut = stdout || '';
    rawErr = stderr || '';
  } catch (err) {
    exitCode = typeof err.code === 'number' ? err.code : 1;
    rawOut = err.stdout || '';
    rawErr = err.stderr || err.message || '';
  }

  // Extract updated cwd from sentinel
  const idx = rawOut.lastIndexOf(CWD_MARKER);
  if (idx >= 0) {
    const after = rawOut.slice(idx + CWD_MARKER.length).trim().split(/\r?\n/)[0]?.trim();
    rawOut = rawOut.slice(0, idx).replace(/\r?\n$/, '');
    if (after && fs.existsSync(after)) {
      currentCwd = after;
    }
  }

  sessions.set(sessionId, { cwd: currentCwd, updatedAt: Date.now() });
  const trimmedErr = rawErr.trimEnd();
  const osMissing = process.platform === 'darwin' && isSudoPasswordRequiredError(trimmedErr)
    ? { code: 'OS_PERMISSION_MISSING', os_permission_missing: ['sudoers'] }
    : {};
  return {
    exitCode,
    stdout: rawOut.trimEnd(),
    stderr: trimmedErr,
    cwd: currentCwd,
    durationMs: Date.now() - startedAt,
    ...osMissing
  };
}

/**
 * Bridges an RFC 6455 WebSocket directly to an interactive login shell PTY.
 * Uses native `/usr/bin/script -q /dev/null /bin/zsh -l` on macOS.
 */
export function handleTerminalPtyWsUpgrade(req, socket, head = Buffer.alloc(0), { cwd = '', env = null } = {}) {
  const wsKey = String(req?.headers?.['sec-websocket-key'] || '').trim();
  if (!wsKey) {
    try {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
    } catch {}
    return false;
  }

  const accept = crypto.createHash('sha1').update(wsKey + WS_GUID).digest('base64');
  socket.write([
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '',
    ''
  ].join('\r\n'));

  const startDir = cwd && fs.existsSync(cwd) ? path.resolve(cwd) : os.homedir();
  const spawnEnv = env || (process.platform === 'darwin'
    ? buildMacExecEnv({ TERM: 'xterm-256color' })
    : { ...process.env, TERM: 'xterm-256color' });

  let bin;
  let spawnArgs;
  if (process.platform === 'darwin') {
    bin = fs.existsSync('/usr/bin/script') ? '/usr/bin/script' : '/bin/zsh';
    spawnArgs = bin === '/usr/bin/script' ? ['-q', '/dev/null', '/bin/zsh', '-l'] : ['-l'];
  } else if (process.platform === 'win32') {
    bin = 'cmd.exe';
    spawnArgs = ['/Q'];
  } else {
    bin = fs.existsSync('/usr/bin/script') ? '/usr/bin/script' : '/bin/bash';
    spawnArgs = bin === '/usr/bin/script' ? ['-qfc', '/bin/bash -l', '/dev/null'] : ['-l'];
  }

  let closed = false;
  let idleTimer = null;
  let proc = null;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (idleTimer) clearTimeout(idleTimer);
    if (proc) {
      try { proc.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { proc?.kill('SIGKILL'); } catch {} }, 1200).unref?.();
      proc = null;
    }
    if (!socket.destroyed) {
      try { sendWsClose(socket, 1000); } catch {}
      try { socket.destroy(); } catch {}
    }
  };

  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(cleanup, PTY_IDLE_TIMEOUT_MS);
    if (typeof idleTimer.unref === 'function') idleTimer.unref();
  };

  const sendJson = (obj) => {
    if (closed || socket.destroyed || !socket.writable) return;
    try { socket.write(buildWsFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8'))); } catch {}
  };

  try {
    proc = spawn(bin, spawnArgs, { cwd: startDir, env: spawnEnv, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (err) {
    sendJson({ type: 'output', data: `\r\n[PTY error] ${err?.message || err}\r\n` });
    cleanup();
    return false;
  }

  resetIdle();
  sendJson({ type: 'ready', cwd: startDir, platform: process.platform });

  const forward = (chunk) => {
    resetIdle();
    sendJson({ type: 'output', data: chunk.toString('utf8') });
  };
  proc.stdout?.on('data', forward);
  proc.stderr?.on('data', forward);
  proc.once('exit', (code) => {
    sendJson({ type: 'exit', code: code ?? 0 });
    cleanup();
  });
  proc.once('error', (err) => {
    sendJson({ type: 'output', data: `\r\n[PTY error] ${err?.message || err}\r\n` });
    cleanup();
  });

  const parser = new WsFrameParser(
    (opcode, payload) => {
      if (closed || !proc?.stdin?.writable) return;
      resetIdle();
      if (opcode === 0x1 || opcode === 0x2) {
        const text = payload.toString('utf8');
        let handled = false;
        if (text.startsWith('{')) {
          try {
            const msg = JSON.parse(text);
            if (msg?.type === 'input' && typeof msg.data === 'string') {
              proc.stdin.write(msg.data);
              handled = true;
            } else if (msg?.type === 'resize') {
              handled = true;
            }
          } catch {}
        }
        if (!handled) {
          proc.stdin.write(text);
        }
      }
    },
    (pingPayload) => { if (!closed) sendWsPong(socket, pingPayload); },
    () => {},
    cleanup,
    cleanup
  );

  socket.on('data', (chunk) => parser.push(chunk));
  socket.on('close', cleanup);
  socket.on('error', cleanup);
  if (head && head.length > 0) parser.push(head);
  return true;
}
