import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_WORKER_PATH = path.join(__dirname, 'mcp-memory-sqlite-worker.py');

/**
 * Persistent SQLite + FTS5 store backed by a single long-lived Python stdlib worker.
 * Zero npm dependencies, WAL mode enabled, busy_timeout=5000, sub-millisecond queries.
 */
export class McpMemoryStore {
  constructor({
    dbPath,
    pythonBin = process.env.TUNLINK_PYTHON_BIN || 'python3',
    workerPath = DEFAULT_WORKER_PATH,
    defaultTimeoutMs = 5000
  } = {}) {
    if (!dbPath) throw new Error('McpMemoryStore requires dbPath');
    this.dbPath = path.resolve(String(dbPath));
    this.pythonBin = pythonBin;
    this.workerPath = workerPath;
    this.defaultTimeoutMs = Number(defaultTimeoutMs) || 5000;
    this._proc = null;
    this._rl = null;
    this._pending = new Map();
    this._seq = 0;
    this._closed = false;
    this._starting = null;
  }

  _ensureWorker() {
    if (this._closed) {
      return Promise.reject(new Error('McpMemoryStore is closed'));
    }
    if (this._proc && !this._proc.killed && this._proc.exitCode === null) {
      return Promise.resolve();
    }
    if (this._starting) return this._starting;

    this._starting = new Promise((resolve, reject) => {
      let proc;
      try {
        proc = spawn(this.pythonBin, ['-u', this.workerPath, this.dbPath], {
          stdio: ['pipe', 'pipe', 'pipe']
        });
      } catch (err) {
        this._starting = null;
        reject(err);
        return;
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
        const reqId = msg?.id;
        const entry = this._pending.get(reqId);
        if (!entry) return;
        this._pending.delete(reqId);
        clearTimeout(entry.timer);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error || 'SQLite worker error'));
      });

      proc.stderr.on('data', (chunk) => {
        if (stderrBuf.length < 2000) stderrBuf += String(chunk || '');
      });

      proc.once('error', (err) => {
        this._failAll(err);
        this._proc = null;
        this._rl = null;
        this._starting = null;
        reject(err);
      });

      proc.once('exit', (code) => {
        rl.close();
        const reason = stderrBuf.trim() || `SQLite worker exited with code ${code}`;
        this._failAll(new Error(reason));
        this._proc = null;
        this._rl = null;
        this._starting = null;
      });

      this._starting = null;
      resolve();
    });

    return this._starting;
  }

  _failAll(err) {
    for (const [id, entry] of this._pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this._pending.delete(id);
    }
  }

  async _call(op, params = {}, { timeoutMs = this.defaultTimeoutMs } = {}) {
    await this._ensureWorker();
    const id = ++this._seq;
    const ms = Math.max(50, Number(timeoutMs) || this.defaultTimeoutMs);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error(`SQLite memory op "${op}" timed out after ${ms}ms`));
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

  async init(opts) {
    return this._call('ping', {}, opts);
  }

  async upsert(record, opts) {
    return this._call('upsert', record, opts);
  }

  async get(query, opts) {
    return this._call('get', query, opts);
  }

  async search(params, opts) {
    return this._call('search', params, opts);
  }

  async delete(query, opts) {
    return this._call('delete', query, opts);
  }

  async listNamespaces(params = {}, opts) {
    return this._call('list_namespaces', params, opts);
  }

  async approve(params, opts) {
    return this._call('approve', params, opts);
  }

  async exportJsonl(opts) {
    return this._call('export_jsonl', {}, opts);
  }

  async backupSqlite(destPath, opts) {
    return this._call('backup_sqlite', { dest_path: path.resolve(String(destPath || '')) }, opts);
  }

  async stats(opts) {
    return this._call('stats', {}, opts);
  }

  async brainCall(op, params = {}, opts) {
    return this._call(op, params, opts);
  }

  async close() {
    this._closed = true;
    const proc = this._proc;
    this._proc = null;
    if (this._rl) {
      try { this._rl.close(); } catch {}
      this._rl = null;
    }
    this._failAll(new Error('McpMemoryStore closed'));
    if (!proc || proc.exitCode !== null || proc.killed) return;
    await new Promise((resolve) => {
      const killTimer = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch {}
        resolve();
      }, 1000);
      if (typeof killTimer.unref === 'function') killTimer.unref();
      proc.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
      try {
        proc.stdin.end();
        proc.kill('SIGTERM');
      } catch {
        clearTimeout(killTimer);
        resolve();
      }
    });
  }
}
