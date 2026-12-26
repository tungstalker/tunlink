import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ROOT_DIR } from './config.mjs';
import { findGitBinary } from './updater.mjs';

const execFileAsync = promisify(execFile);
const MAX_TRACKED_FILE_BYTES = 2 * 1024 * 1024; // 2 MB safety cap per file

// Forbidden path patterns — NEVER allowed to be staged or pushed to GitHub!
const FORBIDDEN_PATH_PATTERNS = [
  { re: /(^|\/)data(\/|$)/i, reason: 'Thư mục data/ chứa cấu hình & dữ liệu cá nhân' },
  { re: /(^|\/)tunlink\.(config|mobile)\.json$/i, reason: 'File cấu hình chứa khóa tin cậy & mật khẩu' },
  { re: /(^|\/)trusted\.devices\.json$/i, reason: 'Danh sách phiên thiết bị đăng nhập' },
  { re: /(^|\/)pairing\.pending\.json$/i, reason: 'Token ghép đôi đang chờ' },
  { re: /(^|\/)initial-web-password\.txt$/i, reason: 'Mật khẩu web khởi tạo' },
  { re: /(^|\/)ai-pool\.(vault\.json|key)$/i, reason: 'Kho lưu trữ API Key & Tài khoản AI mã hóa' },
  { re: /(^|\/)external-api\.(vault\.json|key)$/i, reason: 'Kho lưu trữ External API Gateway keys cục bộ' },
  { re: /(^|\/)cloud-hub\.(vault\.json|key)$/i, reason: 'Kho lưu trữ Cloud Drive (Google Drive / OneDrive / GitHub) mã hóa' },
  { re: /(^|\/)ecosystem\.(vault\.json|key)$/i, reason: 'Kho cấu hình & API Key các Agent/Phần mềm (NOD/Unsloth/OpenClaw/Hermes)' },
  { re: /(^|\/)chat-bridge\.(vault\.json|key)$/i, reason: 'Kho Bot Token Telegram & Discord Chat Bridge mã hóa' },
  { re: /(^|\/)owner-sovereignty\.(vault\.json|key|lock\.json)$/i, reason: 'Kho danh tính chủ sở hữu TunLink mã hóa (không được đẩy lên GitHub)' },
  { re: /(^|\/)backups(\/|$)/i, reason: 'Thư mục backup thiết bị cục bộ' },
  { re: /\.tlbak$/i, reason: 'File backup thiết bị TunLink (.tlbak)' },
  { re: /(^|\/)cli-profiles(\/|$)/i, reason: 'Thư mục phiên đăng nhập tài khoản CLI AI' },
  { re: /(^|\/)watchdog\.state\.json$/i, reason: 'Trạng thái Watchdog cục bộ' },
  { re: /(^|\/)self-evolve\.state\.json$/i, reason: 'Nhật ký sự cố & tự sửa cục bộ' },
  { re: /(^|\/)model-lab\.state\.json$/i, reason: 'Trạng thái benchmark & khóa model cục bộ' },
  { re: /(^|\/)swarm-alliance\.(wallet|chain|state)\.json$/i, reason: 'Ví mật mã Ed25519 & sổ cái Blockchain Liên minh Swarm cục bộ' },
  { re: /(^|\/)(tasks|files|notes)\.history\.json$/i, reason: 'Lịch sử tác vụ/file/ghi chú cá nhân' },
  { re: /(^|\/)(chat\.messages|swarm\.jobs|aibus\.messages)\.json$/i, reason: 'Lịch sử chat & AI Swarm cá nhân' },
  { re: /(^|\/)chat-attachments(\/|$)/i, reason: 'Thư mục ảnh/video chat tạm nội bộ' },
  { re: /(^|\/)chat-media\.key$/i, reason: 'Khóa mã hóa AES-256-GCM ảnh/video chat cục bộ' },
  { re: /\.tlenc$/i, reason: 'File media mã hóa cục bộ TunLink' },
  { re: /(^|\/)\.env(\..+)?$/i, reason: 'File biến môi trường .env' },
  { re: /(^|\/)\.npmrc$/i, reason: 'File cấu hình .npmrc có thể chứa auth token' },
  { re: /(^|\/)(id_rsa|id_ed25519|id_ecdsa|id_dsa)(\.priv)?$/i, reason: 'Khóa SSH riêng tư' },
  { re: /(^|\/)\.cloudflared(\/|$)/i, reason: 'Thông tin xác thực Cloudflare Tunnel' },
  { re: /(^|\/)local\.properties$/i, reason: 'Đường dẫn SDK cục bộ' },
  { re: /\.(pem|key|secret|p12|pfx|jks|keystore)$/i, reason: 'Khóa bảo mật / chứng chỉ' },
  { re: /(^|\/)google-services\.json$/i, reason: 'Cấu hình bí mật Firebase/Google' },
  { re: /(^|\/)[^/]*credentials[^/]*\.json$/i, reason: 'File chứng thực credentials' },
  { re: /(^|\/)mobile\/(rust\/target|android\/\.gradle|android\/build|android\/app\/build|android\/app\/src\/main\/jniLibs|dist)(\/|$)/i, reason: 'Thư mục build/cache nặng của Mobile' },
  { re: /(^|\/)desktop\/src-tauri\/target(\/|$)/i, reason: 'Thư mục build/cache nặng của Desktop Rust' },
  { re: /\.(apk|aab|so|exe|dll|bak|log)$/i, reason: 'File nhị phân / log / backup cục bộ' },
  { re: /(?:~|\.tmp|\.swp|\.bak(?:\.[^/]+)?)$/i, reason: 'File tạm / bản sao lưu cục bộ' },
  { re: /\.corrupt/i, reason: 'File backup cấu hình hỏng' },
  { re: /(^|\/)(Thumbs\.db|\.DS_Store)$/i, reason: 'File rác hệ điều hành' }
];

// Secret content patterns scanned against every ADDED line in staged diff
const SECRET_CONTENT_PATTERNS = [
  { name: 'Private Key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { name: 'GitHub Token', re: /\b(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|gho_[A-Za-z0-9]{30,}|ghu_[A-Za-z0-9]{30,}|ghs_[A-Za-z0-9]{30,})\b/ },
  { name: 'OpenAI / Anthropic Key', re: /\b(sk-(proj-|ant-)?[A-Za-z0-9_-]{28,})\b/ },
  { name: 'Google API Key', re: /\b(?:AIza[0-9A-Za-z_-]{35}|AQ\.[0-9A-Za-z_-]{30,128})\b/ },
  { name: 'AWS Access Key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Cloudflare Tunnel Token', re: /\beyJhIjoi[A-Za-z0-9_-]{30,}\b/ },
  { name: 'TunLink sharedSecret', re: /"sharedSecret"\s*:\s*"[a-fA-F0-9]{32,}"/ },
  { name: 'TunLink mobileSecret', re: /"mobileSecret"\s*:\s*"[a-fA-F0-9]{32,}"/ },
  { name: 'TunLink cfTunnelToken', re: /"cfTunnelToken"\s*:\s*"[^"]{16,}"/ },
  { name: 'TunLink webAuth Hash', re: /"(tokenHash|hash)"\s*:\s*"[a-fA-F0-9]{64,}"/ },
  { name: 'TunLink pairPassword', re: /"pairPassword"\s*:\s*"[A-Z0-9]{4}-[A-Z0-9]{4}"/ },
  { name: 'RDP/RustDesk/CrossDesk Saved Password', re: /"(rdpCredentials|savedRdp|rustdesk|crossdesk)"[^}\n]*"password"\s*:\s*"[^"]{2,}"/ },
  { name: 'Peer Saved Remote Password', re: /"(savedRustDeskPassword|savedCrossDeskPassword)"\s*:\s*"[^"]{2,}"/ }
];

const ALLOWED_INSTALLER_BINARIES = new Set([
  'installer/windows/dist/TunLink-Setup.exe',
  'installer/windows/dist/TunLink-Uninstall.exe',
  'installer/windows/dist/TunLink.exe',
  'desktop/dist/TunLink-Desktop.exe',
  'desktop/dist/WebView2Loader.dll'
]);

export function checkPathAllowed(relPath) {
  const norm = String(relPath || '').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  if (ALLOWED_INSTALLER_BINARIES.has(norm)) {
    return { allowed: true };
  }
  for (const rule of FORBIDDEN_PATH_PATTERNS) {
    if (rule.re.test(norm)) {
      return { allowed: false, reason: `${norm}: ${rule.reason}` };
    }
  }
  return { allowed: true };
}

export function checkTextForSecrets(text = '') {
  const src = String(text || '');
  for (const rule of SECRET_CONTENT_PATTERNS) {
    if (rule.re.test(src)) {
      return { ok: false, secretName: rule.name };
    }
  }
  return { ok: true, secretName: null };
}

export function redactSecrets(text = '') {
  let out = String(text ?? '');
  if (!out) return '';
  out = out.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_SECRET]');
  for (const rule of SECRET_CONTENT_PATTERNS) {
    const flags = rule.re.flags.includes('g') ? rule.re.flags : `${rule.re.flags}g`;
    out = out.replace(new RegExp(rule.re.source, flags), '[REDACTED_SECRET]');
  }
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi, 'Bearer [REDACTED_SECRET]');
  out = out.replace(
    /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|password|passwd|pwd)\b(\s*[:=]\s*['"]?)([^\s'",;}{)\]]{6,})(['"]?)/gi,
    '$1$2[REDACTED_SECRET]$4'
  );
  return out;
}

export function redactPii(text = '') {
  let out = String(text ?? '');
  if (!out) return '';
  out = out.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]');
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]');
  out = out.replace(/(?:\+?\d[\d\s\-().]{7,}\d)/g, (m) => {
    const digits = m.replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19) return '[REDACTED_CARD]';
    if (digits.length >= 9 && digits.length <= 12) return '[REDACTED_PHONE]';
    return m;
  });
  out = out.replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, (full, a, b, c, d) => {
    const nums = [Number(a), Number(b), Number(c), Number(d)];
    if (nums.some((n) => n > 255)) return full;
    if (nums[0] === 127 && nums[1] === 0 && nums[2] === 0 && nums[3] === 1) return full;
    if (nums[0] === 0) return full;
    return '[REDACTED_IP]';
  });
  return out;
}

export function redactMediaDataUrls(text = '') {
  let out = String(text ?? '');
  if (!out) return '';
  out = out.replace(/data:(image|video)\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{64,}/gi, '[REDACTED_MEDIA_BASE64]');
  out = out.replace(/\/api\/chat\/attachments\/att-[a-f0-9]{12,24}(?:\/[^\s"'<>)]*)?/gi, '[REDACTED_INTERNAL_ATTACHMENT]');
  return out;
}

export function sanitizeTextForStorage(text = '', { redactPii: usePii = false } = {}) {
  let out = redactMediaDataUrls(redactSecrets(text));
  if (usePii) {
    out = redactPii(out);
  }
  return out;
}

export async function auditStagedChanges(repoDir = ROOT_DIR, gitBinOverride = null) {
  const gitBin = gitBinOverride || (await findGitBinary());
  if (!gitBin) return { ok: false, violations: ['Không tìm thấy Git binary để kiểm tra bảo mật.'] };

  const violations = [];

  // 1. Check all staged file paths & file sizes
  const { stdout: stagedNamesRaw } = await execFileAsync(
    gitBin,
    ['diff', '--cached', '--name-only', '--diff-filter=ACMR'],
    { cwd: repoDir, timeout: 15000, windowsHide: true }
  );
  const stagedFiles = stagedNamesRaw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const rel of stagedFiles) {
    const check = checkPathAllowed(rel);
    if (!check.allowed) {
      violations.push(`[BLOCKED PATH] ${check.reason}`);
      continue;
    }
    const full = path.join(repoDir, rel);
    if (fs.existsSync(full)) {
      try {
        const stat = fs.statSync(full);
        if (stat.isFile() && stat.size > MAX_TRACKED_FILE_BYTES) {
          const mb = (stat.size / (1024 * 1024)).toFixed(2);
          violations.push(`[FILE TOO LARGE] ${rel} (${mb} MB > 2 MB limit)`);
        }
      } catch {}
    }
  }

  // 2. Scan every added line in staged diff for real secret / credential leaks
  if (stagedFiles.length > 0) {
    const { stdout: diffOut } = await execFileAsync(
      gitBin,
      ['diff', '--cached', '-U0', '--no-color'],
      { cwd: repoDir, timeout: 20000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }
    );
    let currentFile = '';
    for (const line of diffOut.split(/\r?\n/)) {
      if (line.startsWith('+++ b/')) {
        currentFile = line.slice(6).trim();
        continue;
      }
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      // Ignore self-definition inside secret-guard.mjs
      if (currentFile === 'src/secret-guard.mjs') continue;
      const added = line.slice(1);
      for (const pat of SECRET_CONTENT_PATTERNS) {
        if (pat.re.test(added)) {
          violations.push(`[SECRET DETECTED: ${pat.name}] trong file ${currentFile}`);
        }
      }
    }
  }

  return {
    ok: violations.length === 0,
    stagedFiles,
    violations
  };
}

// Allow direct CLI execution from Git pre-commit hook: `node src/secret-guard.mjs [repoDir]`
const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const targetDir = process.argv[2] ? path.resolve(process.argv[2]) : ROOT_DIR;
  auditStagedChanges(targetDir)
    .then((res) => {
      if (!res.ok) {
        console.error('\n❌ [TunLink Secret Guard] CHẶN COMMIT/PUSH VÌ PHÁT HIỆN DỮ LIỆU NHẠY CẢM HOẶC KHÔNG HỢP LỆ:');
        for (const v of res.violations) console.error('   -', v);
        console.error('Hãy gỡ các file/dòng trên trước khi push lên GitHub!\n');
        process.exit(1);
      }
      process.exit(0);
    })
    .catch((err) => {
      console.error('[TunLink Secret Guard] Lỗi kiểm tra:', err.message);
      process.exit(1);
    });
}
