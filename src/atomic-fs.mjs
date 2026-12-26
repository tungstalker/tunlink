import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Atomically write `content` to `filePath` via a unique sibling temp file.
 * Cleans up the temp file on any error and optionally enforces POSIX mode on the target.
 */
export function atomicWriteFileSync(filePath, content, options = 'utf8') {
  const target = path.resolve(String(filePath));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const mode = typeof options === 'object' && options !== null && options.mode !== undefined
    ? options.mode
    : undefined;
  try {
    fs.writeFileSync(tmp, content, options);
    fs.renameSync(tmp, target);
    if (mode !== undefined) {
      try { fs.chmodSync(target, mode); } catch {}
    }
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
  return target;
}
