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
  { re: /(^|\/)backups(\/|$)/i, reason: 'Thư mục backup thiết bị cục bộ' },
  { re: /\.tlbak$/i, reason: 'File backup thiết bị TunLink (.tlbak)' },
  { re: /(^|\/)cli-profiles(\/|$)/i, reason: 'Thư mục phiên đăng nhập tài khoản CLI AI' },
  { re: /(^|\/)watchdog\.state\.json$/i, reason: 'Trạng thái Watchdog cục bộ' },
  { re: /(^|\/)self-evolve\.state\.json$/i, reason: 'Nhật ký sự cố & tự sửa cục bộ' },
  { re: /(^|\/)model-lab\.state\.json$/i, reason: 'Trạng thái benchmark & khóa model cục bộ' },
  { re: /(^|\/)swarm-alliance\.(wallet|chain|state)\.json$/i, reason: 'Ví mật mã Ed25519 & sổ cái Blockchain Liên minh Swarm cục bộ' },
  { re: /(^|\/)(tasks|files|notes)\.history\.json$/i, reason: 'Lịch sử tác vụ/file/ghi chú cá nhân' },
  { re: /(^|\/)(chat\.messages|swarm\.jobs|aibus\.messages)\.json$/i, reason: 'Lịch sử chat & AI Swarm cá nhân' },
  { re: /(^|\/)\.env(\..+)?$/i, reason: 'File biến môi trường .env' },
  { re: /(^|\/)\.cloudflared(\/|$)/i, reason: 'Thông tin xác thực Cloudflare Tunnel' },
  { re: /(^|\/)local\.properties$/i, reason: 'Đường dẫn SDK cục bộ' },
  { re: /\.(pem|key|secret|p12|pfx|jks|keystore)$/i, reason: 'Khóa bảo mật / chứng chỉ' },
  { re: /(^|\/)google-services\.json$/i, reason: 'Cấu hình bí mật Firebase/Google' },
  { re: /(^|\/)[^/]*credentials[^/]*\.json$/i, reason: 'File chứng thực credentials' },
  { re: /(^|\/)mobile\/(rust\/target|android\/\.gradle|android\/build|android\/app\/build|android\/app\/src\/main\/jniLibs|dist)(\/|$)/i, reason: 'Thư mục build/cache nặng của Mobile' },
  { re: /(^|\/)desktop\/src-tauri\/target(\/|$)/i, reason: 'Thư mục build/cache nặng của Desktop Rust' },
  { re: /\.(apk|aab|so|exe|dll|bak|log)$/i, reason: 'File nhị phân / log / backup cục bộ' },
  { re: /\.corrupt/i, reason: 'File backup cấu hình hỏng' },
  { re: /(^|\/)(Thumbs\.db|\.DS_Store)$/i, reason: 'File rác hệ điều hành' }
];

// Secret content patterns scanned against every ADDED line in staged diff
const SECRET_CONTENT_PATTERNS = [
  { name: 'Private Key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { name: 'GitHub Token', re: /\b(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|gho_[A-Za-z0-9]{30,}|ghu_[A-Za-z0-9]{30,}|ghs_[A-Za-z0-9]{30,})\b/ },
  { name: 'OpenAI / Anthropic Key', re: /\b(sk-(proj-|ant-)?[A-Za-z0-9_-]{28,})\b/ },
  { name: 'Google API Key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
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
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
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
