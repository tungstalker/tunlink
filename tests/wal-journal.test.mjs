import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WriteAheadJournal, crc32Hex } from '../src/wal-journal.mjs';

test('crc32Hex produces deterministic 8-char hex checksums', () => {
  assert.equal(crc32Hex('hello'), crc32Hex('hello'));
  assert.notEqual(crc32Hex('hello'), crc32Hex('world'));
  assert.match(crc32Hex('tunlink'), /^[0-9a-f]{8}$/);
});

test('WriteAheadJournal replays idempotently, truncates corrupted crash tail, and compacts cleanly', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-wal-'));
  try {
    const journalPath = path.join(tmp, 'ops.wal.jsonl');
    const wal = new WriteAheadJournal({ journalPath });
    wal.append({ op: 'set', k: 'a', v: 1 }, { idempotencyKey: 'k1' });
    wal.append({ op: 'set', k: 'b', v: 2 }, { idempotencyKey: 'k2' });
    // Duplicate idempotency key should be skipped during replay
    wal.append({ op: 'set', k: 'b', v: 999 }, { idempotencyKey: 'k2' });

    // Simulate sudden crash partial/corrupted tail line
    fs.appendFileSync(journalPath, '{"seq":4,"crc":"deadbeef","body":"{half', 'utf8');

    const applied = [];
    const res = wal.replay({ onEntry: (p) => applied.push(p), repairTruncated: true });
    assert.equal(res.appliedCount, 2);
    assert.equal(res.skippedDuplicates, 1);
    assert.equal(res.truncatedCorruptLines, 1);
    assert.deepEqual(applied, [
      { op: 'set', k: 'a', v: 1 },
      { op: 'set', k: 'b', v: 2 }
    ]);

    // After repair, re-replaying finds 0 corrupt lines
    const res2 = wal.replay();
    assert.equal(res2.truncatedCorruptLines, 0);
    assert.equal(res2.appliedCount, 2);

    // Compact checkpoint clears journal and preserves snapshot + lastSeq
    const cp = wal.compact({ a: 1, b: 2 });
    assert.equal(cp.lastSeq, 3);
    const res3 = wal.replay();
    assert.equal(res3.appliedCount, 0);
    assert.deepEqual(res3.checkpoint, { a: 1, b: 2 });
    assert.equal(res3.lastSeq, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('WriteAheadJournal compactVerified checks CRC and maybeAutoCompact bounds journal growth', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-wal-cmp-'));
  try {
    const journalPath = path.join(tmp, 'ops.wal.jsonl');
    const wal = new WriteAheadJournal({ journalPath });
    wal.append({ op: 'x', val: 'a'.repeat(400) });
    assert.ok(wal.getJournalSizeBytes() > 300);

    const skipped = wal.maybeAutoCompact({ x: 1 }, { maxBytes: 10000 });
    assert.equal(skipped.compacted, false);

    const compacted = wal.maybeAutoCompact({ x: 1 }, { maxBytes: 100 });
    assert.equal(compacted.compacted, true);
    assert.equal(wal.getJournalSizeBytes(), 0);
    assert.match(compacted.crc, /^[0-9a-f]{8}$/);
    assert.deepEqual(wal.readCheckpoint().snapshot, { x: 1 });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
