import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const CWD_MARKER = '__TUNLINK_TERM_CWD__';
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;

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
  if (process.platform === 'win32') {
    shell = 'cmd.exe';
    const wrapped = `${cmd} & set "_TL_EC=!ERRORLEVEL!" & echo ${CWD_MARKER} & cd & exit /b !_TL_EC!`;
    args = ['/v:on', '/d', '/s', '/c', wrapped];
  } else {
    shell = fs.existsSync('/bin/bash') ? '/bin/bash' : 'sh';
    const wrapped = `{ ${cmd}; }; _tl_ec=$?; printf "\\n${CWD_MARKER}\\n%s\\n" "$PWD"; exit $_tl_ec`;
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
      windowsHide: true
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
  return {
    exitCode,
    stdout: rawOut.trimEnd(),
    stderr: rawErr.trimEnd(),
    cwd: currentCwd,
    durationMs: Date.now() - startedAt
  };
}
