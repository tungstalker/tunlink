import path from 'node:path';

export const CHAT_MEDIA_MIME_EXT = Object.freeze(Object.assign(Object.create(null), {
  'image/png': 'png',
  'image/x-png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/pjpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'image/tiff': 'tiff',
  'video/mp4': 'mp4',
  'video/mp4v-es': 'mp4',
  'video/x-m4v': 'm4v',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'video/ogg': 'ogv'
}));

const EXT_TO_CHAT_MEDIA_MIME = Object.freeze(Object.assign(Object.create(null), {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jpe': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.ogv': 'video/ogg'
}));

/**
 * Infer a canonical supported chat media MIME type from declared header/field,
 * file extension, or magic bytes (critical when clipboard blobs arrive without MIME).
 */
export function inferChatMediaMime(rawMime = '', fileName = '', buf = null) {
  const cleaned = String(rawMime || '').toLowerCase().split(';')[0].trim();
  if (cleaned && Object.prototype.hasOwnProperty.call(CHAT_MEDIA_MIME_EXT, cleaned)) {
    if (cleaned === 'image/x-png') return 'image/png';
    if (cleaned === 'image/pjpeg' || cleaned === 'image/jpg') return 'image/jpeg';
    if (cleaned === 'image/x-ms-bmp') return 'image/bmp';
    return cleaned;
  }

  // Magic-byte sniffing for binary buffers
  const bytes = Buffer.isBuffer(buf) ? buf : (buf instanceof Uint8Array ? Buffer.from(buf) : null);
  if (bytes && bytes.length >= 12) {
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return 'image/png';
    }
    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'image/jpeg';
    }
    // GIF: GIF87a / GIF89a
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
      return 'image/gif';
    }
    // WEBP: RIFF....WEBP
    if (
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      return 'image/webp';
    }
    // BMP: BM
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
      return 'image/bmp';
    }
    // MP4 / MOV / M4V / AVIF: ....ftyp
    if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
      const brand = bytes.slice(8, 12).toString('ascii').toLowerCase();
      if (brand === 'avif' || brand === 'avis') return 'image/avif';
      if (brand === 'qt  ') return 'video/quicktime';
      return 'video/mp4';
    }
    // WebM / MKV: 1A 45 DF A3
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
      const ext = path.extname(String(fileName || '')).toLowerCase();
      return ext === '.mkv' ? 'video/x-matroska' : 'video/webm';
    }
  }

  const ext = path.extname(String(fileName || '').trim()).toLowerCase();
  if (ext && Object.prototype.hasOwnProperty.call(EXT_TO_CHAT_MEDIA_MIME, ext)) {
    return EXT_TO_CHAT_MEDIA_MIME[ext];
  }
  return '';
}

/**
 * Normalize pasted local file paths or file:// URIs (single-line) into a filesystem path,
 * or return '' if text does not look like a local media file reference.
 */
export function normalizeLocalMediaPath(rawInput = '') {
  const raw = String(rawInput || '');
  if (!raw || /[\r\n\0]/.test(raw)) return '';
  let line = raw.trim();
  if (!line) return '';
  if ((line.startsWith('"') && line.endsWith('"')) || (line.startsWith("'") && line.endsWith("'"))) {
    line = line.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(line)) {
    try {
      const u = new URL(line);
      let decoded = decodeURIComponent(u.pathname || '');
      // On Windows file:///C:/foo.png -> /C:/foo.png
      if (/^\/[A-Za-z]:\//.test(decoded)) decoded = decoded.slice(1);
      line = decoded;
    } catch {
      return '';
    }
  }
  const looksLikeAbsPath =
    line.startsWith('/') ||
    /^[A-Za-z]:[\\/]/.test(line) ||
    line.startsWith('\\\\');
  if (!looksLikeAbsPath) return '';
  const ext = path.extname(line).toLowerCase();
  if (!ext || !Object.prototype.hasOwnProperty.call(EXT_TO_CHAT_MEDIA_MIME, ext)) return '';
  return line;
}
