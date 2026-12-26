import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWriteFileSync } from './atomic-fs.mjs';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32Hex(input = '') {
  const buf = Buffer.from(String(input || ''), 'utf8');
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

export class WriteAheadJournal {
  constructor({ journalPath, checkpointPath = '' } = {}) {
    if (!journalPath) throw new Error('journalPath is required');
    this.journalPath = path.resolve(journalPath);
    this.checkpointPath = checkpointPath ? path.resolve(checkpointPath) : `${this.journalPath}.checkpoint.json`;
    this.seq = 0;
    this._syncSeqFromCheckpoint();
  }

  _ensureDir(filePath) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }

  _syncSeqFromCheckpoint() {
    const cp = this.readCheckpoint();
    if (cp && Number.isFinite(Number(cp.lastSeq))) {
      this.seq = Math.max(this.seq, Number(cp.lastSeq));
    }
  }

  readCheckpoint() {
    try {
      if (!fs.existsSync(this.checkpointPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(this.checkpointPath, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  append(payload, { idempotencyKey = '' } = {}) {
    this._ensureDir(this.journalPath);
    this.seq += 1;
    const body = JSON.stringify({
      seq: this.seq,
      at: new Date().toISOString(),
      ...(idempotencyKey ? { key: String(idempotencyKey) } : {}),
      payload
    });
    const record = { seq: this.seq, crc: crc32Hex(body), body };
    fs.appendFileSync(this.journalPath, JSON.stringify(record) + '\n', 'utf8');
    return { seq: this.seq, crc: record.crc };
  }

  replay({ onEntry = null, repairTruncated = true } = {}) {
    const cp = this.readCheckpoint();
    const minSeq = Number(cp?.lastSeq) || 0;
    const seenSeq = new Set();
    const seenKeys = new Set();
    let appliedCount = 0;
    let skippedDuplicates = 0;
    let truncatedCorruptLines = 0;
    let lastSeq = minSeq;
    const validLines = [];

    if (fs.existsSync(this.journalPath)) {
      const raw = fs.readFileSync(this.journalPath, 'utf8');
      const lines = raw.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i].trim();
        if (!line) continue;
        let rec;
        try {
          rec = JSON.parse(line);
        } catch {
          truncatedCorruptLines += 1;
          break; // Stop at partial/corrupted crash tail
        }
        if (!rec || typeof rec.body !== 'string' || typeof rec.crc !== 'string') {
          truncatedCorruptLines += 1;
          break;
        }
        if (crc32Hex(rec.body) !== rec.crc) {
          truncatedCorruptLines += 1;
          break;
        }
        let decoded;
        try {
          decoded = JSON.parse(rec.body);
        } catch {
          truncatedCorruptLines += 1;
          break;
        }
        validLines.push(line);
        const seq = Number(decoded.seq) || 0;
        if (seq <= minSeq || seenSeq.has(seq) || (decoded.key && seenKeys.has(decoded.key))) {
          skippedDuplicates += 1;
          continue;
        }
        seenSeq.add(seq);
        if (decoded.key) seenKeys.add(decoded.key);
        if (seq > lastSeq) lastSeq = seq;
        if (typeof onEntry === 'function') onEntry(decoded.payload, decoded);
        appliedCount += 1;
      }

      if (repairTruncated && truncatedCorruptLines > 0) {
        atomicWriteFileSync(this.journalPath, validLines.length ? validLines.join('\n') + '\n' : '', 'utf8');
      }
    }

    this.seq = Math.max(this.seq, lastSeq);
    return {
      appliedCount,
      skippedDuplicates,
      truncatedCorruptLines,
      lastSeq,
      checkpoint: cp?.snapshot ?? null
    };
  }

  compact(snapshot = {}) {
    this._ensureDir(this.checkpointPath);
    const cp = {
      lastSeq: this.seq,
      updatedAt: new Date().toISOString(),
      snapshot
    };
    atomicWriteFileSync(this.checkpointPath, JSON.stringify(cp, null, 2) + '\n', 'utf8');
    if (fs.existsSync(this.journalPath)) {
      atomicWriteFileSync(this.journalPath, '', 'utf8');
    }
    return cp;
  }

  getJournalSizeBytes() {
    try {
      return fs.existsSync(this.journalPath) ? fs.statSync(this.journalPath).size : 0;
    } catch {
      return 0;
    }
  }

  compactVerified(snapshot = {}) {
    this._ensureDir(this.checkpointPath);
    const preSeq = this.seq;
    const cp = {
      lastSeq: preSeq,
      updatedAt: new Date().toISOString(),
      crc: crc32Hex(JSON.stringify({ lastSeq: preSeq, snapshot })),
      snapshot
    };
    const tmp = `${this.checkpointPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(cp, null, 2) + '\n', 'utf8');
      // Verify checkpoint integrity before truncating the journal
      const check = JSON.parse(fs.readFileSync(tmp, 'utf8'));
      if (Number(check.lastSeq) !== preSeq || check.crc !== cp.crc) {
        throw new Error('WAL checkpoint verification failed — journal NOT truncated.');
      }
      fs.renameSync(tmp, this.checkpointPath);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch {}
      throw err;
    }
    if (fs.existsSync(this.journalPath)) {
      atomicWriteFileSync(this.journalPath, '', 'utf8');
    }
    return { ok: true, lastSeq: preSeq, crc: cp.crc, truncatedBytes: 0 };
  }

  maybeAutoCompact(snapshot = {}, { maxBytes = 256 * 1024 } = {}) {
    const size = this.getJournalSizeBytes();
    if (size < maxBytes) return { compacted: false, sizeBytes: size };
    const res = this.compactVerified(snapshot);
    return { compacted: true, prevSizeBytes: size, ...res };
  }
}
