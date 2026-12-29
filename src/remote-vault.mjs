import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { atomicWriteFileSync } from './atomic-fs.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_WORKER_PATH = path.join(__dirname, 'remote-vault-sqlite-worker.py');
const ENC_V1_RE = /^enc:v1:([a-fA-F0-9]{24}):([a-fA-F0-9]{32}):([a-fA-F0-9]*)$/;

export function deriveSwarmAesKey(swarmSecret) {
  const secret = String(swarmSecret || '').trim();
  if (!secret) {
    throw new Error('Swarm secret is required for remote credentials encryption');
  }
  return crypto
    .createHash('sha256')
    .update(`tunlink:remote-credentials:v1:${secret}`, 'utf8')
    .digest();
}

export function encryptRemoteCredentials(credentialsObj, swarmSecret) {
  const key = deriveSwarmAesKey(swarmSecret);
  const iv = crypto.randomBytes(12);
  const payloadJson = JSON.stringify(normalizeRemoteCredentialBundle(credentialsObj));
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(payloadJson, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptRemoteCredentials(encryptedStr, swarmSecret) {
  const s = String(encryptedStr || '').trim();
  const match = ENC_V1_RE.exec(s);
  if (!match) return null;
  const [, ivHex, tagHex, dataHex] = match;
  if (dataHex.length % 2 !== 0) return null;
  try {
    const key = deriveSwarmAesKey(swarmSecret);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const dec = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
    const parsed = JSON.parse(dec.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (!('rdp' in parsed) && !('rustdesk' in parsed) && !('crossdesk' in parsed)) return null;
    return normalizeRemoteCredentialBundle(parsed);
  } catch {
    return null;
  }
}

export function normalizeRemoteCredentialBundle(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rdp = src.rdp && typeof src.rdp === 'object' ? src.rdp : {};
  const rd = src.rustdesk && typeof src.rustdesk === 'object' ? src.rustdesk : {};
  const cd = src.crossdesk && typeof src.crossdesk === 'object' ? src.crossdesk : {};
  const lanIp = String(rdp.lanIp || rdp.lan_ip || '').trim();
  const tailscaleIp = String(rdp.tailscaleIp || rdp.tailscale_ip || '').trim();
  const rawPort = Number(rdp.port || rdp.rdp_port);
  const port = rawPort > 0 && rawPort <= 65535 ? rawPort : 3389;
  const username = String(rdp.username || rdp.rdp_user || '').trim();
  const password = String(rdp.password || rdp.swarm_rdp_pass || '');
  return {
    rdp: {
      host: String(rdp.host || '').trim(),
      lanIp,
      lan_ip: lanIp,
      tailscaleIp,
      tailscale_ip: tailscaleIp,
      port,
      rdp_port: port,
      username,
      rdp_user: username,
      password,
      swarm_rdp_pass: password
    },
    rustdesk: {
      installed: Boolean(rd.installed),
      id: String(rd.id || '').replace(/\s+/g, '').trim(),
      password: String(rd.password || rd.pass || '').trim(),
      pass: String(rd.password || rd.pass || '').trim(),
      directHost: String(rd.directHost || rd.direct_ip || '').trim(),
      direct_ip: String(rd.directHost || rd.direct_ip || '').trim()
    },
    crossdesk: {
      installed: Boolean(cd.installed),
      id: String(cd.id || '').trim(),
      password: String(cd.password || '').trim(),
      direct_endpoint: String(cd.direct_endpoint || cd.directEndpoint || '').trim(),
      directPort: Number(cd.directPort) > 0 && Number(cd.directPort) <= 65535 ? Number(cd.directPort) : 52888,
      webUrl: String(cd.webUrl || 'https://web.crossdesk.cn/').trim()
    }
  };
}

/**
 * Host/Gateway Encrypted SQLite Vault for Swarm Remote Credentials.
 * Uses a persistent Python stdlib sqlite3 WAL worker (zero npm dependencies).
 * Falls back gracefully to an AES-256-GCM encrypted JSON file if Python is unavailable.
 */
export class RemoteCredentialVault {
  constructor({
    dataDir,
    swarmSecret,
    dbPath = '',
    pythonBin = '',
    workerPath = DEFAULT_WORKER_PATH,
    defaultTimeoutMs = 5000
  } = {}) {
    if (!dataDir) throw new Error('RemoteCredentialVault requires dataDir');
    this.dataDir = path.resolve(String(dataDir));
    this.swarmSecret = String(swarmSecret || '').trim();
    this.dbPath = dbPath ? path.resolve(String(dbPath)) : path.join(this.dataDir, 'remote-credentials-vault.sqlite');
    this.fallbackPath = path.join(this.dataDir, 'remote-credentials-vault.fallback.json');
    this.pythonCandidates = pythonBin
      ? [pythonBin]
      : [process.env.TUNLINK_PYTHON_BIN || '', 'python3', 'python'].filter(Boolean);
    this.workerPath = workerPath;
    this.defaultTimeoutMs = Number(defaultTimeoutMs) || 5000;
    this._proc = null;
    this._rl = null;
    this._pending = new Map();
    this._seq = 0;
    this._closed = false;
    this._starting = null;
    this._useFallback = false;
    this._activePython = '';
  }

  setSwarmSecret(secret) {
    this.swarmSecret = String(secret || '').trim();
  }

  _getSecret() {
    if (!this.swarmSecret) {
      throw new Error('RemoteCredentialVault missing swarmSecret');
    }
    return this.swarmSecret;
  }

  _loadFallback() {
    try {
      if (fs.existsSync(this.fallbackPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.fallbackPath, 'utf8') || '{}');
        return parsed && typeof parsed.rows === 'object' && parsed.rows ? parsed.rows : {};
      }
    } catch {}
    return {};
  }

  _saveFallback(rows) {
    fs.mkdirSync(this.dataDir, { recursive: true });
    atomicWriteFileSync(this.fallbackPath, JSON.stringify({ version: 1, rows }, null, 2), {
      encoding: 'utf8',
      mode: 0o600
    });
  }

  async _ensureWorker() {
    if (this._closed) throw new Error('RemoteCredentialVault is closed');
    if (this._useFallback) return false;
    if (this._proc && !this._proc.killed && this._proc.exitCode === null) return true;
    if (this._starting) return this._starting;

    this._starting = (async () => {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
      for (const bin of this.pythonCandidates) {
        const started = await this._trySpawnWorker(bin);
        if (started) {
          this._activePython = bin;
          this._starting = null;
          return true;
        }
      }
      this._useFallback = true;
      this._starting = null;
      return false;
    })();
    return this._starting;
  }

  _trySpawnWorker(bin) {
    return new Promise((resolve) => {
      let proc;
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };

      try {
        proc = spawn(bin, ['-u', this.workerPath, this.dbPath], {
          stdio: ['pipe', 'pipe', 'pipe']
        });
      } catch {
        return done(false);
      }

      let stderrBuf = '';
      const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
      this._proc = proc;
      this._rl = rl;

      rl.on('line', (line) => {
        if (!line) return;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        const entry = this._pending.get(msg?.id);
        if (!entry) return;
        this._pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error || 'SQLite vault worker error'));
      });

      proc.stderr.on('data', (chunk) => {
        if (stderrBuf.length < 2000) stderrBuf += String(chunk || '');
      });

      proc.once('error', (err) => {
        try { rl.close(); } catch {}
        this._failAll(err);
        if (this._proc === proc) {
          this._proc = null;
          this._rl = null;
        }
        done(false);
      });

      proc.once('exit', (code) => {
        try { rl.close(); } catch {}
        const reason = stderrBuf.trim() || `SQLite vault worker exited with code ${code}`;
        this._failAll(new Error(reason));
        if (this._proc === proc) {
          this._proc = null;
          this._rl = null;
        }
        done(false);
      });

      // Verify worker responds to ping before declaring SQLite active
      const pingId = ++this._seq;
      const timer = setTimeout(() => {
        this._pending.delete(pingId);
        try { proc.kill(); } catch {}
        done(false);
      }, 3000);
      if (typeof timer.unref === 'function') timer.unref();
      this._pending.set(pingId, {
        resolve: () => done(true),
        reject: () => done(false),
        timer
      });
      try {
        proc.stdin.write(`${JSON.stringify({ id: pingId, op: 'ping', params: {} })}\n`);
      } catch {
        clearTimeout(timer);
        this._pending.delete(pingId);
        done(false);
      }
    });
  }

  _failAll(err) {
    for (const [id, entry] of this._pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this._pending.delete(id);
    }
  }

  async _call(op, params = {}, timeoutMs = this.defaultTimeoutMs) {
    const sqliteOk = await this._ensureWorker();
    if (!sqliteOk) return { __fallback: true };
    const id = ++this._seq;
    const ms = Math.max(50, Number(timeoutMs) || this.defaultTimeoutMs);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error(`SQLite vault op "${op}" timed out after ${ms}ms`));
      }, ms);
      if (typeof timer.unref === 'function') timer.unref();
      this._pending.set(id, { resolve, reject, timer });
      try {
        this._proc.stdin.write(`${JSON.stringify({ id, op, params })}\n`);
      } catch (err) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(err);
      }
    });
  }

  async upsertCredentials({
    nodeId,
    nodeName = '',
    platform = '',
    sessionType = '',
    credentials,
    rotatedAt = ''
  } = {}) {
    const cleanNodeId = String(nodeId || '').trim();
    if (!cleanNodeId) throw new Error('upsertCredentials requires nodeId');
    const encryptedPayload = encryptRemoteCredentials(credentials, this._getSecret());
    const now = new Date().toISOString();
    const res = await this._call('upsert', {
      node_id: cleanNodeId,
      node_name: String(nodeName || '').trim(),
      platform: String(platform || '').trim(),
      session_type: String(sessionType || '').trim(),
      encrypted_payload: encryptedPayload,
      key_version: 1,
      rotated_at: String(rotatedAt || '').trim()
    });
    if (res && res.__fallback) {
      const rows = this._loadFallback();
      const prev = rows[cleanNodeId] || {};
      rows[cleanNodeId] = {
        node_id: cleanNodeId,
        node_name: String(nodeName || prev.node_name || '').trim(),
        platform: String(platform || prev.platform || '').trim(),
        session_type: String(sessionType || prev.session_type || '').trim(),
        encrypted_payload: encryptedPayload,
        key_version: 1,
        updated_at: now,
        rotated_at: String(rotatedAt || prev.rotated_at || '').trim()
      };
      this._saveFallback(rows);
      return { ok: true, nodeId: cleanNodeId, updatedAt: now, rotatedAt: rows[cleanNodeId].rotated_at, backend: 'fallback-json' };
    }
    return {
      ok: true,
      nodeId: cleanNodeId,
      updatedAt: res?.updated_at || now,
      rotatedAt: res?.rotated_at || String(rotatedAt || ''),
      backend: 'sqlite'
    };
  }

  async getCredentials(nodeId) {
    const cleanNodeId = String(nodeId || '').trim();
    if (!cleanNodeId) return null;
    const res = await this._call('get', { node_id: cleanNodeId });
    const row = res && res.__fallback ? (this._loadFallback()[cleanNodeId] || null) : res;
    if (!row || !row.encrypted_payload) return null;
    const credentials = decryptRemoteCredentials(row.encrypted_payload, this._getSecret());
    if (!credentials) return null;
    return {
      nodeId: row.node_id,
      nodeName: row.node_name || '',
      platform: row.platform || '',
      sessionType: row.session_type || '',
      credentials,
      updatedAt: row.updated_at || '',
      rotatedAt: row.rotated_at || ''
    };
  }

  async getMeta(nodeId) {
    const cleanNodeId = String(nodeId || '').trim();
    if (!cleanNodeId) return null;
    const list = await this.listMeta();
    return list.find((item) => item.nodeId === cleanNodeId) || null;
  }

  async listMeta() {
    const res = await this._call('list_meta', {});
    const rows = res && res.__fallback ? Object.values(this._loadFallback()) : (Array.isArray(res) ? res : []);
    return rows.map((row) => ({
      nodeId: row.node_id,
      nodeName: row.node_name || '',
      platform: row.platform || '',
      sessionType: row.session_type || '',
      keyVersion: Number(row.key_version) || 1,
      updatedAt: row.updated_at || '',
      rotatedAt: row.rotated_at || '',
      hasCredentials: true
    }));
  }

  async deleteCredentials(nodeId) {
    const cleanNodeId = String(nodeId || '').trim();
    if (!cleanNodeId) return { ok: true, deleted: false };
    const res = await this._call('delete', { node_id: cleanNodeId });
    if (res && res.__fallback) {
      const rows = this._loadFallback();
      const existed = Boolean(rows[cleanNodeId]);
      if (existed) {
        delete rows[cleanNodeId];
        this._saveFallback(rows);
      }
      return { ok: true, deleted: existed };
    }
    return { ok: true, deleted: Boolean(res?.deleted) };
  }

  close() {
    this._closed = true;
    const proc = this._proc;
    this._proc = null;
    if (this._rl) {
      try { this._rl.close(); } catch {}
      this._rl = null;
    }
    this._failAll(new Error('RemoteCredentialVault closed'));
    if (proc && !proc.killed) {
      try { proc.stdin.end(); } catch {}
      try { proc.kill(); } catch {}
    }
  }
}
