/**
 * macOS Native Screen Sharing (VNC port 5900) SSH + Tailscale Tunnel Manager.
 *
 * Inspired by TimBlazic/PluggedIn (MIT): prioritizes a single SSH tunnel over Tailscale
 * forwarding 127.0.0.1:<localPort> -> 127.0.0.1:5900 on the macOS node with zero open
 * firewall ports. Falls back cleanly to TunLink's authenticated WebSocket TCP relay when
 * SSH key/daemon auth is unavailable.
 */

import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { probeTcpPort, handleTcpTunnelUpgrade } from './tcp-tunnel.mjs';

const DEFAULT_IDLE_MS = 5 * 60_000;

function pickFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

export class MacVncTunnelManager {
  constructor({ spawnFn = spawn, probeTcpFn = probeTcpPort, idleTimeoutMs = DEFAULT_IDLE_MS } = {}) {
    this.spawnFn = spawnFn;
    this.probeTcpFn = probeTcpFn;
    this.idleTimeoutMs = Math.max(10_000, Number(idleTimeoutMs) || DEFAULT_IDLE_MS);
    this.tunnels = new Map(); // tunnelId -> entry
  }

  _touch(entry) {
    entry.lastUsedAt = Date.now();
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => {
      this.closeTunnel(entry.tunnelId);
    }, this.idleTimeoutMs);
    if (typeof entry.idleTimer.unref === 'function') entry.idleTimer.unref();
  }

  getTunnel(tunnelId) {
    const entry = this.tunnels.get(String(tunnelId || '').trim());
    return entry ? this._serialize(entry) : null;
  }

  getRawTunnel(tunnelId) {
    return this.tunnels.get(String(tunnelId || '').trim()) || null;
  }

  _serialize(entry) {
    return {
      tunnelId: entry.tunnelId,
      targetNodeId: entry.targetNodeId,
      targetHost: entry.targetHost,
      mode: entry.mode,
      sshUser: entry.sshUser,
      sshPort: entry.sshPort,
      vncPort: entry.vncPort,
      localPort: entry.localPort,
      wsPath: `/ws/vnc-tunnel?tunnelId=${encodeURIComponent(entry.tunnelId)}`,
      vncUri: entry.localPort ? `vnc://127.0.0.1:${entry.localPort}` : '',
      createdAt: entry.createdAt,
      lastUsedAt: entry.lastUsedAt,
      alive: Boolean(entry.alive)
    };
  }

  listTunnels() {
    return Array.from(this.tunnels.values()).map((e) => this._serialize(e));
  }

  async openTunnel({
    targetNodeId = '',
    targetHost = '',
    sshUser = '',
    sshPort = 22,
    vncPort = 5900,
    preferSsh = true,
    wsRelayTarget = null
  } = {}) {
    const cleanNodeId = String(targetNodeId || '').trim();
    const cleanHost = String(targetHost || '').trim();
    const cleanUser = String(sshUser || '').trim().replace(/[^a-zA-Z0-9._-]/g, '');
    const cleanSshPort = Math.max(1, Math.min(65535, Number(sshPort) || 22));
    const cleanVncPort = Math.max(1, Math.min(65535, Number(vncPort) || 5900));

    // Reuse existing alive tunnel for the same node
    for (const existing of this.tunnels.values()) {
      if (existing.targetNodeId === cleanNodeId && existing.alive) {
        if (existing.mode === 'ssh-tailscale' && existing.localPort) {
          const ok = await this.probeTcpFn('127.0.0.1', existing.localPort, 600).catch(() => false);
          if (ok) {
            this._touch(existing);
            return { ok: true, reused: true, ...this._serialize(existing) };
          }
          this.closeTunnel(existing.tunnelId);
        } else if (existing.mode === 'ws-relay') {
          this._touch(existing);
          return { ok: true, reused: true, ...this._serialize(existing) };
        }
      }
    }

    const tunnelId = `macvnc-${crypto.randomBytes(6).toString('hex')}`;
    let sshError = '';

    if (preferSsh && cleanHost && cleanUser) {
      let localPort = 0;
      try {
        localPort = await pickFreeLoopbackPort();
        const sshArgs = [
          '-N',
          '-T',
          '-o', 'BatchMode=yes',
          '-o', 'ConnectTimeout=6',
          '-o', 'ExitOnForwardFailure=yes',
          '-o', 'StrictHostKeyChecking=accept-new',
          '-o', 'ServerAliveInterval=15',
          '-o', 'ServerAliveCountMax=3',
          '-p', String(cleanSshPort),
          '-L', `127.0.0.1:${localPort}:127.0.0.1:${cleanVncPort}`,
          `${cleanUser}@${cleanHost}`
        ];
        const proc = this.spawnFn('ssh', sshArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
        let exited = false;
        let stderrBuf = '';
        proc.stderr?.on?.('data', (chunk) => {
          stderrBuf = (stderrBuf + String(chunk)).slice(-500);
        });
        proc.once('exit', (code) => {
          exited = true;
          const cur = this.tunnels.get(tunnelId);
          if (cur) {
            cur.alive = false;
            this.closeTunnel(tunnelId);
          }
          if (!sshError && code !== 0) sshError = stderrBuf.trim() || `ssh exit ${code}`;
        });
        proc.once('error', (err) => {
          exited = true;
          sshError = err?.message || 'ssh spawn error';
        });

        let ready = false;
        const deadline = Date.now() + 5000;
        while (!exited && Date.now() < deadline) {
          ready = await this.probeTcpFn('127.0.0.1', localPort, 350).catch(() => false);
          if (ready) break;
          await new Promise((r) => setTimeout(r, 150));
        }

        if (ready && !exited) {
          const entry = {
            tunnelId,
            targetNodeId: cleanNodeId,
            targetHost: cleanHost,
            mode: 'ssh-tailscale',
            sshUser: cleanUser,
            sshPort: cleanSshPort,
            vncPort: cleanVncPort,
            localPort,
            proc,
            relayHost: '127.0.0.1',
            relayPort: localPort,
            alive: true,
            createdAt: new Date().toISOString(),
            lastUsedAt: Date.now(),
            idleTimer: null
          };
          this.tunnels.set(tunnelId, entry);
          this._touch(entry);
          return { ok: true, reused: false, ...this._serialize(entry) };
        }
        try { proc.kill('SIGTERM'); } catch {}
        if (!sshError) sshError = stderrBuf.trim() || 'Không mở được SSH tunnel tới cổng 5900 (kiểm tra SSH key & Remote Login).';
      } catch (err) {
        sshError = err?.message || String(err);
      }
    }

    // Fallback: Authenticated TunLink WebSocket <-> TCP relay to target's port 5900
    const relayHost = String(wsRelayTarget?.host || cleanHost || '').trim();
    const relayPort = Number(wsRelayTarget?.port || cleanVncPort) || 5900;
    if (!relayHost) {
      return {
        ok: false,
        error: sshError || 'Không xác định được địa chỉ Tailscale/LAN của máy macOS đích.'
      };
    }

    const entry = {
      tunnelId,
      targetNodeId: cleanNodeId,
      targetHost: relayHost,
      mode: 'ws-relay',
      sshUser: cleanUser,
      sshPort: cleanSshPort,
      vncPort: relayPort,
      localPort: 0,
      proc: null,
      relayHost,
      relayPort,
      alive: true,
      sshFallbackReason: sshError,
      createdAt: new Date().toISOString(),
      lastUsedAt: Date.now(),
      idleTimer: null
    };
    this.tunnels.set(tunnelId, entry);
    this._touch(entry);
    return {
      ok: true,
      reused: false,
      ...(sshError ? { sshFallbackReason: sshError } : {}),
      ...this._serialize(entry)
    };
  }

  closeTunnel(tunnelIdOrNodeId) {
    const key = String(tunnelIdOrNodeId || '').trim();
    let closedCount = 0;
    for (const [id, entry] of [...this.tunnels.entries()]) {
      if (id === key || entry.targetNodeId === key) {
        if (entry.idleTimer) clearTimeout(entry.idleTimer);
        entry.alive = false;
        this.tunnels.delete(id);
        const proc = entry.proc;
        entry.proc = null;
        if (proc) {
          try { proc.kill('SIGTERM'); } catch {}
        }
        closedCount += 1;
      }
    }
    return { ok: true, closedCount };
  }

  closeAll() {
    for (const id of [...this.tunnels.keys()]) {
      this.closeTunnel(id);
    }
  }

  handleWsUpgrade(req, socket, head, tunnelId) {
    const entry = this.getRawTunnel(tunnelId);
    if (!entry || !entry.alive || !entry.relayHost || !entry.relayPort) {
      try {
        socket.write('HTTP/1.1 404 Not Found\r\nContent-Length: 16\r\nConnection: close\r\n\r\nTunnel Not Found');
        socket.destroy();
      } catch {}
      return false;
    }
    this._touch(entry);
    handleTcpTunnelUpgrade(req, socket, head, {
      host: entry.relayHost,
      port: entry.relayPort,
      connectTimeoutMs: 6000
    });
    return true;
  }
}
