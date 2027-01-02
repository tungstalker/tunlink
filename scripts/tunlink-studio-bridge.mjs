#!/usr/bin/env node
/**
 * TunLink Studio Bridge — Standalone Companion Daemon
 * Connects external creative & engineering apps (Blender, FFmpeg, Edge-TTS, Godot, OBS, Docker)
 * to a TunLink Hub so standalone Studio products (/products/video, /products/game, /products/admin)
 * can drive real desktop render & build pipelines over TunLink MCP.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function parseCliArgs(argv = process.argv.slice(2)) {
  const out = {
    hub: process.env.TUNLINK_HUB_URL || 'http://127.0.0.1:48788',
    token: process.env.TUNLINK_API_KEY || '',
    name: process.env.TUNLINK_BRIDGE_NAME || `${os.hostname()}-studio-bridge`,
    port: Number(process.env.TUNLINK_BRIDGE_PORT || 48890) || 48890,
    id: process.env.TUNLINK_BRIDGE_ID || `bridge-${os.hostname().toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${crypto.createHash('sha1').update(os.hostname()).digest('hex').slice(0, 6)}`
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--hub' && argv[i + 1]) out.hub = argv[++i];
    else if (a === '--token' && argv[i + 1]) out.token = argv[++i];
    else if (a === '--name' && argv[i + 1]) out.name = argv[++i];
    else if (a === '--port' && argv[i + 1]) out.port = Number(argv[++i]) || out.port;
    else if (a === '--id' && argv[i + 1]) out.id = argv[++i];
  }
  out.hub = String(out.hub || 'http://127.0.0.1:48788').replace(/\/+$/, '');
  return out;
}

const APP_PROBES = [
  { id: 'ffmpeg', name: 'FFmpeg', category: 'video', bin: 'ffmpeg', args: ['-version'] },
  { id: 'blender', name: 'Blender 3D', category: 'game', bin: 'blender', args: ['--version'] },
  { id: 'edge-tts', name: 'Edge-TTS', category: 'video', bin: 'edge-tts', args: ['--version'] },
  { id: 'godot', name: 'Godot Engine', category: 'game', bin: 'godot', args: ['--version'] },
  { id: 'unity', name: 'Unity Editor', category: 'game', bin: 'unity-editor', args: ['-version'] },
  { id: 'obs', name: 'OBS Studio', category: 'video', bin: 'obs', args: ['--version'] },
  { id: 'docker', name: 'Docker', category: 'admin', bin: 'docker', args: ['--version'] },
  { id: 'python3', name: 'Python 3', category: 'game', bin: process.platform === 'win32' ? 'python' : 'python3', args: ['--version'] },
  { id: 'node', name: 'Node.js', category: 'admin', bin: 'node', args: ['--version'] }
];

export async function probeBridgeEnvironment() {
  const apps = [];
  for (const spec of APP_PROBES) {
    try {
      const { stdout, stderr } = await execFileAsync(spec.bin, spec.args, { timeout: 2200, windowsHide: true });
      const firstLine = `${stdout || ''}\n${stderr || ''}`.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
      apps.push({ id: spec.id, name: spec.name, category: spec.category, binary: spec.bin, installed: true, version: firstLine.slice(0, 80) });
    } catch {
      apps.push({ id: spec.id, name: spec.name, category: spec.category, binary: spec.bin, installed: false, version: '' });
    }
  }
  let gpu = '';
  try {
    const { stdout } = await execFileAsync('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader'], { timeout: 2500, windowsHide: true });
    gpu = String(stdout || '').trim().split(/\r?\n/).join(' + ');
  } catch {}
  return { apps, gpu };
}

export async function runBridgeAdapter(job) {
  if (!job || typeof job !== 'object') {
    return { ok: false, error: 'Invalid job object', code: 'ERR_INVALID_JOB' };
  }
  const app = String(job?.app || '').toLowerCase();
  const action = String(job?.action || '').toLowerCase();
  const args = job?.args && typeof job.args === 'object' ? job.args : {};

  if (app === 'blender') {
    if (action === 'version') {
      const { stdout, stderr } = await execFileAsync('blender', ['--version'], { timeout: 10000, windowsHide: true });
      return { ok: true, stdout: stdout || stderr, output: { binary: 'blender' } };
    }
    if (action === 'run_python') {
      const script = String(args.script || '').trim();
      if (!script) throw new Error('Thiếu nội dung Python script cho Blender.');
      const tmpScript = path.join(os.tmpdir(), `tunlink-bpy-${Date.now()}.py`);
      fs.writeFileSync(tmpScript, script, 'utf8');
      try {
        const cliArgs = ['-b'];
        if (args.blendFile) cliArgs.push(String(args.blendFile));
        cliArgs.push('--python', tmpScript);
        const { stdout, stderr } = await execFileAsync('blender', cliArgs, { timeout: 180000, windowsHide: true });
        return { ok: true, stdout, stderr, output: { scriptPath: tmpScript } };
      } finally {
        try { fs.unlinkSync(tmpScript); } catch {}
      }
    }
    if (action === 'render_frame') {
      const blendFile = String(args.blendFile || '').trim();
      if (!blendFile) throw new Error('Thiếu đường dẫn file .blend để render.');
      const frame = Math.max(1, Number(args.frame) || 1);
      const outTpl = String(args.outputPath || path.join(os.tmpdir(), 'tunlink-render-####'));
      const { stdout, stderr } = await execFileAsync('blender', ['-b', blendFile, '-o', outTpl, '-f', String(frame)], { timeout: 300000, windowsHide: true });
      return { ok: true, stdout, stderr, output: { frame, outputPath: outTpl } };
    }
  }

  if (app === 'ffmpeg') {
    if (action === 'version') {
      const { stdout, stderr } = await execFileAsync('ffmpeg', ['-version'], { timeout: 10000, windowsHide: true });
      return { ok: true, stdout: stdout || stderr };
    }
    if (action === 'run') {
      const argList = Array.isArray(args.argv) ? args.argv.map(String) : [];
      if (argList.length === 0) throw new Error('Thiếu tham số ffmpeg argv.');
      const { stdout, stderr } = await execFileAsync('ffmpeg', argList, { timeout: 300000, windowsHide: true });
      return { ok: true, stdout, stderr };
    }
  }

  if (app === 'edge-tts') {
    if (action === 'speak') {
      const text = String(args.text || '').trim();
      if (!text) throw new Error('Thiếu nội dung text cho Edge-TTS.');
      const voice = String(args.voice || 'vi-VN-HoaiMyNeural');
      const outMedia = String(args.outputPath || path.join(os.tmpdir(), `tunlink-tts-${Date.now()}.mp3`));
      const { stdout, stderr } = await execFileAsync('edge-tts', ['--voice', voice, '--text', text, '--write-media', outMedia], { timeout: 60000, windowsHide: true });
      return { ok: true, stdout, stderr, output: { voice, outputPath: outMedia } };
    }
  }

  if (app === 'godot' && action === 'version') {
    const { stdout, stderr } = await execFileAsync('godot', ['--version'], { timeout: 10000, windowsHide: true });
    return { ok: true, stdout: stdout || stderr };
  }

  if (app === 'ops' && action === 'check') {
    const envInfo = await probeBridgeEnvironment();
    return {
      ok: true,
      stdout: JSON.stringify(envInfo, null, 2),
      output: envInfo
    };
  }

  throw new Error(`Adapter chưa hỗ trợ: ${app}.${action}`);
}

async function main() {
  const cfg = parseCliArgs();
  const basePrefix = cfg.token ? '/v1/studio/companions' : '/api/studio/companions';
  const headers = {
    'Content-Type': 'application/json',
    ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {})
  };
  const HEAL_COOLDOWN = 60000;
  const lastHealEmitted = new Map();
  const signalBuffer = [];
  let status = {
    registered: false,
    lastSyncAt: null,
    jobsCompleted: 0,
    error: '',
    metrics: { p50: 0, p95: 0, errorRate: 0, count: 0 }
  };

  const normalizeSignal = (raw) => {
    const s = typeof raw === 'string' ? { message: raw } : (raw || {});
    const latencyMs = Number(s.latencyMs || s.duration || 0);
    return {
      source: String(s.source || s.app || 'bridge'),
      code: String(s.code || (s.ok === false ? 'ERR_GENERIC' : 'OK')),
      latencyMs: isFinite(latencyMs) ? latencyMs : 0,
      errorRate: s.ok === false ? 1 : 0,
      ts: Date.now(),
      count: 1
    };
  };

  const computeMetricsSummary = (signals) => {
    if (!signals.length) return { p50: 0, p95: 0, errorRate: 0, count: 0 };
    const latencies = signals.map(s => s.latencyMs).sort((a, b) => a - b);
    const errors = signals.filter(s => s.errorRate > 0).length;
    const getP = (p) => latencies[Math.min(latencies.length - 1, Math.floor(p * latencies.length))] || 0;
    return {
      p50: getP(0.5),
      p95: getP(0.95),
      errorRate: Number((errors / signals.length).toFixed(4)),
      count: signals.length
    };
  };

  const circuitBreaker = { open: false, lastFail: 0, threshold: 3, failures: 0 };
  const fetchWithRetry = async (url, options, retries = 3) => {
    if (circuitBreaker.open) {
      if (Date.now() - circuitBreaker.lastFail > 30000) circuitBreaker.open = false;
      else throw new Error('ERR_CIRCUIT_OPEN');
    }
    for (let i = 0; i < retries; i++) {
      try {
        const res = await fetch(url, { ...options, signal: AbortSignal.timeout(5000) });
        if (res.ok || res.status < 500) {
          circuitBreaker.failures = 0;
          return res;
        }
        throw new Error(`HTTP ${res.status}`);
      } catch (e) {
        if (i === retries - 1) {
          circuitBreaker.failures++;
          if (circuitBreaker.failures >= circuitBreaker.threshold) {
            circuitBreaker.open = true;
            circuitBreaker.lastFail = Date.now();
          }
          throw e;
        }
        await new Promise(r => setTimeout(r, 500 * Math.pow(2, i)));
      }
    }
  };

  const triggerHeal = async (signal) => {
    if (signal.errorRate === 0) return;
    const key = `${signal.source}:${signal.code}`;
    const now = Date.now();
    if (now - (lastHealEmitted.get(key) || 0) < HEAL_COOLDOWN) return;
    lastHealEmitted.set(key, now);
    try {
      await fetchWithRetry(`${cfg.hub}${basePrefix}/heal`, {
        method: 'POST', headers, body: JSON.stringify({ signal, bridgeId: cfg.id }),
        signal: AbortSignal.timeout(3000)
      });
    } catch {}
  };

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, id: cfg.id, name: cfg.name, hub: cfg.hub, status }));
  });
  server.listen(cfg.port, '127.0.0.1', () => {
    console.log(`[TunLink Studio Bridge] Health endpoint: http://127.0.0.1:${cfg.port}/health`);
  });

  const registerWithRetry = async (maxAttempts = 3, baseDelayMs = 1000) => {
    let lastErr;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const sock = http.request(`${cfg.hub}${basePrefix}/register`, { method: 'POST', timeout: 5000 });
      sock.destroy();
      try {
        const envInfo = await probeBridgeEnvironment();
        const res = await fetch(`${cfg.hub}${basePrefix}/register`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            id: cfg.id,
            name: cfg.name,
            hostname: os.hostname(),
            platform: process.platform,
            arch: process.arch,
            gpu: envInfo.gpu,
            apps: envInfo.apps,
            localPort: cfg.port,
            version: '1.0.0'
          }),
          signal: AbortSignal.timeout(8000)
        });
        if (!res.ok) throw new Error(`Register HTTP ${res.status}`);
        status.registered = true;
        status.lastSyncAt = new Date().toISOString();
        status.error = '';
        console.log(`[TunLink Studio Bridge] Connected "${cfg.name}" -> ${cfg.hub} (GPU: ${envInfo.gpu || 'CPU'})`);
        return;
      } catch (err) {
        lastErr = err;
        status.error = err.message;
        if (attempt < maxAttempts) {
          const delay = baseDelayMs * Math.pow(2, attempt - 1);
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }
    throw lastErr || new Error('Bridge registration timed out or failed repeatedly');
  };

  try {
    await registerWithRetry();
  } catch (err) {
    console.error('[TunLink Studio Bridge] Initial register failed after retries:', err.message);
    try { server.close(); } catch {}
    process.exit(1);
  }

  setInterval(async () => {
    try {
      const envInfo = await probeBridgeEnvironment();
      await fetch(`${cfg.hub}${basePrefix}/${encodeURIComponent(cfg.id)}/heartbeat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ gpu: envInfo.gpu, apps: envInfo.apps }),
        signal: AbortSignal.timeout(5000)
      });
      status.registered = true;
      status.lastSyncAt = new Date().toISOString();
    } catch (err) {
      status.error = err.message;
    }
  }, 15000);

  let polling = false;
  setInterval(async () => {
    if (polling) return;
    polling = true;
    try {
      const res = await fetch(`${cfg.hub}${basePrefix}/${encodeURIComponent(cfg.id)}/jobs`, {
        headers,
        signal: AbortSignal.timeout(5000)
      });
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      const jobs = Array.isArray(data?.jobs) ? data.jobs : [];
      for (const job of jobs) {
        const start = Date.now();
        let result;
        try {
          result = await runBridgeAdapter(job);
          status.jobsCompleted += 1;
        } catch (err) {
          result = { ok: false, error: err?.message || 'Bridge job error', code: 'ERR_ADAPTER' };
        }
        const signal = normalizeSignal({ ...result, latencyMs: Date.now() - start, source: job.app });
        signalBuffer.push(signal);
        if (signalBuffer.length > 100) signalBuffer.shift();
        status.metrics = computeMetricsSummary(signalBuffer);
        if (!result.ok) await triggerHeal(signal);

        await fetch(`${cfg.hub}${basePrefix}/${encodeURIComponent(cfg.id)}/jobs/${encodeURIComponent(job.id)}/result`, {
          method: 'POST',
          headers,
          body: JSON.stringify(result),
          signal: AbortSignal.timeout(8000)
        }).catch(() => {});
      }
    } catch {} finally {
      polling = false;
    }
  }, 2500);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
