/**
 * Self-healing auto-update recovery plan & max-3-retry state machine.
 * Zero local imports (Node builtins only) to prevent circular dependencies.
 */
import fs from 'node:fs';
import path from 'node:path';

export const MAX_UPDATE_ATTEMPTS = 3;
export const UPDATE_RECOVERY_ERROR_CODES = Object.freeze([
  'GIT_DIRTY_TREE',
  'GIT_LOCK',
  'SYNTAX_OR_IMPORT_ERROR',
  'PORT_CONFLICT',
  'PERMISSION_OR_SYSTEMD',
  'DISK_FULL',
  'HOMEPAGE_UNREACHABLE',
  'UNKNOWN'
]);

const MAX_HISTORY_ENTRIES = 10;

function defaultPlanState() {
  return {
    version: 1,
    maxAttempts: MAX_UPDATE_ATTEMPTS,
    lastKnownGoodSha: '',
    lastKnownGoodVersion: '',
    lastKnownGoodAt: '',
    activeFailure: null,
    blockedFailedSha: '',
    skippedShas: [],
    updatedAt: ''
  };
}

function cleanSha(sha) {
  return String(sha || '').trim();
}

function cleanVer(v) {
  return String(v || '').trim().replace(/^v/i, '');
}

function shellQuote(val) {
  const s = String(val || '').trim();
  if (!s) return '"$HOME/TunLink"';
  if (/^~/.test(s)) return `"$HOME${s.slice(1)}"`;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

export function getRecoveryPlanPath(dataDir) {
  return path.join(String(dataDir || ''), 'update-recovery-plan.json');
}

export function readRecoveryPlan(dataDir) {
  const base = defaultPlanState();
  if (!dataDir) return base;
  const p = getRecoveryPlanPath(dataDir);
  try {
    if (!fs.existsSync(p)) return base;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!raw || typeof raw !== 'object') return base;
    return {
      ...base,
      ...raw,
      maxAttempts: Math.max(1, Number(raw.maxAttempts) || MAX_UPDATE_ATTEMPTS),
      lastKnownGoodSha: cleanSha(raw.lastKnownGoodSha),
      lastKnownGoodVersion: cleanVer(raw.lastKnownGoodVersion),
      blockedFailedSha: cleanSha(raw.blockedFailedSha),
      skippedShas: Array.isArray(raw.skippedShas) ? raw.skippedShas.map(cleanSha).filter(Boolean) : [],
      activeFailure: raw.activeFailure && typeof raw.activeFailure === 'object' ? raw.activeFailure : null
    };
  } catch {
    return base;
  }
}

export function writeRecoveryPlan(dataDir, state) {
  if (!dataDir) return state;
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  const target = getRecoveryPlanPath(dataDir);
  const next = {
    ...defaultPlanState(),
    ...(state || {}),
    updatedAt: new Date().toISOString()
  };
  const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, target);
  return next;
}

export function classifyUpdateFailure({ stage = '', reason = '', error = '', stderr = '', file = '' } = {}) {
  const st = String(stage || '').trim().toLowerCase();
  const hay = [st, reason, error, stderr, file].filter(Boolean).join(' ');

  if (/(index\.lock|head\.lock|merge_head|rebase_head|rebase-merge|rebase-apply|cherry_pick_head|revert_head|blockedgitstate|\.git\/[^ ]*\.lock)/i.test(hay)) {
    return 'GIT_LOCK';
  }
  if (/(status=dirty|chỉnh sửa cục bộ|local changes|would be overwritten|merge conflict|\bCONFLICT\b|unmerged files)/i.test(hay)) {
    return 'GIT_DIRTY_TREE';
  }
  if (
    ['syntax', 'import', 'missing-export'].includes(st) ||
    /(syntaxerror|err_module_not_found|missing named export|missing default export|cannot access .+ before initialization|referenceerror|preflight thất bại|preflight failed)/i.test(hay)
  ) {
    return 'SYNTAX_OR_IMPORT_ERROR';
  }
  if (/(eaddrinuse|port_conflict|xung đột cổng|address already in use|instance_already_serving)/i.test(hay)) {
    return 'PORT_CONFLICT';
  }
  if (/(enospc|no space left|disk full|ổ đĩa đầy|vượt ngưỡng 80%|\b80%\b)/i.test(hay)) {
    return 'DISK_FULL';
  }
  if (/(eacces|eperm|permission denied|systemctl|systemd|read-only file system|không có quyền)/i.test(hay)) {
    return 'PERMISSION_OR_SYSTEMD';
  }
  if (
    ['homepage', 'version_stuck', 'health'].includes(st) ||
    /(homepage|get \/|trang chủ|health_timeout|version_stuck|kẹt lại bản cũ|không lên 200 ok|safe-mode)/i.test(hay)
  ) {
    return 'HOMEPAGE_UNREACHABLE';
  }
  return 'UNKNOWN';
}

export function buildActionableRecoveryPlan({
  errorCode = 'UNKNOWN',
  repoDir = '~/TunLink',
  port = 48788,
  targetVersion = '',
  targetSha = '',
  lastKnownGoodVersion = '',
  lastKnownGoodSha = '',
  lastError = '',
  file = ''
} = {}) {
  const code = UPDATE_RECOVERY_ERROR_CODES.includes(errorCode) ? errorCode : 'UNKNOWN';
  const dirArg = shellQuote(repoDir || '~/TunLink');
  const safePort = Number.isInteger(Number(port)) && Number(port) > 0 ? Number(port) : 48788;
  const verLabel = targetVersion ? `v${cleanVer(targetVersion)}` : (targetSha ? targetSha.slice(0, 7) : 'bản mới');
  const goodLabel = lastKnownGoodVersion ? `v${cleanVer(lastKnownGoodVersion)}` : (lastKnownGoodSha ? lastKnownGoodSha.slice(0, 7) : 'bản cũ ổn định');

  switch (code) {
    case 'GIT_LOCK':
      return {
        errorCode: code,
        title: 'Kho mã nguồn Git đang bị kẹt tệp khóa (.lock)',
        userSummary: `Một tiến trình Git trước đó bị ngắt giữa chừng nên ${verLabel} không thể cập nhật. Máy đã giữ an toàn ở ${goodLabel}.`,
        manualSteps: [
          'Mở Terminal trên máy chủ TunLink.',
          'Chạy lệnh xóa tệp khóa Git cũ và kéo lại bản mới từ GitHub.',
          'Khởi động lại dịch vụ tunlink và kiểm tra trang chủ mở bình thường.'
        ],
        fixCommand: `cd ${dirArg} && rm -f .git/index.lock .git/HEAD.lock && git fetch origin main --no-tags && git reset --hard origin/main && systemctl --user restart tunlink.service`
      };
    case 'GIT_DIRTY_TREE':
      return {
        errorCode: code,
        title: 'Có chỉnh sửa mã nguồn cục bộ chưa đồng bộ',
        userSummary: `Trên máy có file code bị sửa khác với GitHub nên hệ thống không dám ghi đè để tránh mất code (${verLabel}). Máy vẫn chạy ổn ở ${goodLabel}.`,
        manualSteps: [
          'Kiểm tra xem có thay đổi quan trọng cần giữ lại bằng `git status` / `git diff`.',
          'Chạy lệnh lưu tạm (stash) thay đổi cục bộ, đồng bộ sạch với `origin/main` (không đụng thư mục `data/`).',
          'Khởi động lại dịch vụ tunlink và bấm "Thử cập nhật lại" nếu cần.'
        ],
        fixCommand: `cd ${dirArg} && git stash push -m "tunlink-pre-update-backup" && git fetch origin main --no-tags && git reset --hard origin/main && systemctl --user restart tunlink.service`
      };
    case 'SYNTAX_OR_IMPORT_ERROR':
      return {
        errorCode: code,
        title: 'Bản cập nhật mới lỗi cú pháp hoặc thiếu module/export',
        userSummary: `Kiểm tra trước khởi động phát hiện lỗi code${file ? ` tại ${file}` : ''} trong ${verLabel}. Hệ thống đã tự Rollback về ${goodLabel} để không làm sập máy.`,
        manualSteps: [
          'Kiểm tra xem trên GitHub đã có bản vá mới hơn bản lỗi chưa.',
          'Chạy lệnh kéo bản vá mới và kiểm tra nhanh `node --check src/server.mjs` trước khi restart.',
          'Nếu lỗi vẫn còn, bấm "Bỏ qua bản này" và chờ bản phát hành tiếp theo.'
        ],
        fixCommand: `cd ${dirArg} && git fetch origin main --no-tags && git reset --hard origin/main && node --check src/server.mjs && node --check src/launcher.mjs && systemctl --user restart tunlink.service`
      };
    case 'PORT_CONFLICT':
      return {
        errorCode: code,
        title: `Cổng cục bộ :${safePort} đang bị tiến trình khác chiếm`,
        userSummary: `Một bản TunLink cũ hoặc ứng dụng khác đang giữ cổng :${safePort} khiến bản ${verLabel} không khởi động sạch được.`,
        manualSteps: [
          `Xem tiến trình nào đang giữ cổng :${safePort}.`,
          'Tắt tiến trình trùng lặp cũ rồi khởi động lại duy nhất dịch vụ `tunlink.service`.',
          `Xác nhận http://127.0.0.1:${safePort}/api/health trả về 200 OK.`
        ],
        fixCommand: `ss -ltnp | grep ':${safePort}' || true; pkill -f "src/server.mjs" 2>/dev/null || true; sleep 1; systemctl --user restart tunlink.service && curl -fsS http://127.0.0.1:${safePort}/api/health`
      };
    case 'PERMISSION_OR_SYSTEMD':
      return {
        errorCode: code,
        title: 'Lỗi quyền truy cập tệp hoặc cấu hình dịch vụ systemd',
        userSummary: `TunLink không đủ quyền ghi file hoặc chưa cài chuẩn dịch vụ tự phục hồi systemd khi cập nhật lên ${verLabel}.`,
        manualSteps: [
          'Kiểm tra quyền sở hữu thư mục repo và quyền chạy file script.',
          'Cài lại unit `tunlink.service` (`Restart=always`, `StartLimitIntervalSec=0`) và bật linger.',
          'Khởi động lại dịch vụ và kiểm tra `/api/health`.'
        ],
        fixCommand: `cd ${dirArg} && chmod +x start-tunlink.sh setup-ubuntu.sh update-tunlink.sh 2>/dev/null || true; bash setup-ubuntu.sh && systemctl --user restart tunlink.service && curl -fsS http://127.0.0.1:${safePort}/api/health`
      };
    case 'DISK_FULL':
      return {
        errorCode: code,
        title: 'Ổ đĩa hệ điều hành gần đầy / hết dung lượng',
        userSummary: `Không đủ dung lượng đĩa trống để hoàn tất cập nhật ${verLabel}. Giữ nguyên ổ OS (/) dưới mức 80% để tránh treo máy.`,
        manualSteps: [
          'Kiểm tra mức sử dụng ổ đĩa bằng `df -h /`.',
          'Dọn dẹp tệp `.tmp`, cache npm/journal cũ (không xóa thư mục `data/` hoặc model AI).',
          'Sau khi đủ dung lượng, bấm "Thử cập nhật lại" trên giao diện.'
        ],
        fixCommand: `df -h / && find ${dirArg} -maxdepth 3 -name "*.tmp" -delete 2>/dev/null || true; journalctl --user --vacuum-time=3d 2>/dev/null || true; systemctl --user restart tunlink.service`
      };
    case 'HOMEPAGE_UNREACHABLE':
      return {
        errorCode: code,
        title: 'Sau cập nhật không vào được trang chủ hoặc bị kẹt bản cũ',
        userSummary: `Bản ${verLabel} không vượt qua kiểm tra kép (/api/health đúng version + trang chủ HTML 200 OK) trong 20 giây nên đã tự Rollback về ${goodLabel}.`,
        manualSteps: [
          'Xem log lỗi gần nhất của dịch vụ TunLink bằng `journalctl --user -u tunlink -n 60`.',
          'Kiểm tra `public/index.html`, `src/server.mjs` và cổng cục bộ đang phản hồi.',
          'Chạy lệnh cập nhật sạch & xác minh cả `/api/health` lẫn trang chủ `/`.'
        ],
        fixCommand: `cd ${dirArg} && journalctl --user -u tunlink -n 40 --no-pager; systemctl --user restart tunlink.service && sleep 3 && curl -fsS http://127.0.0.1:${safePort}/api/health && curl -fsI http://127.0.0.1:${safePort}/ | head -n 5`
      };
    default:
      return {
        errorCode: 'UNKNOWN',
        title: 'Cập nhật thất bại sau nhiều lần thử tự động',
        userSummary: `Bản ${verLabel} gặp lỗi${lastError ? `: ${String(lastError).slice(0, 140)}` : ''}. Hệ thống đã tạm dừng tự thử lại và giữ an toàn ở ${goodLabel}.`,
        manualSteps: [
          'Xem chi tiết log cập nhật trong `journalctl --user -u tunlink -n 60`.',
          'Chạy lệnh đồng bộ lại từ GitHub và khởi động lại dịch vụ.',
          'Kiểm tra trang chủ TunLink hoặc gửi log cho quản trị viên nếu vẫn lỗi.'
        ],
        fixCommand: `cd ${dirArg} && git fetch origin main --no-tags && git status -sb && journalctl --user -u tunlink -n 40 --no-pager && systemctl --user restart tunlink.service`
      };
  }
}

export function recordKnownGoodBoot(dataDir, { sha = '', version = '' } = {}) {
  const plan = readRecoveryPlan(dataDir);
  const nextSha = cleanSha(sha);
  const nextVer = cleanVer(version);
  if (nextSha) plan.lastKnownGoodSha = nextSha;
  if (nextVer) plan.lastKnownGoodVersion = nextVer;
  plan.lastKnownGoodAt = new Date().toISOString();

  const active = plan.activeFailure;
  if (active) {
    const gt = (a, b) => Boolean(a && b && a !== b && a.split('.').map(Number).reduce((acc, n, i) => acc || (n - (b.split('.').map(Number)[i] || 0)), 0) > 0);
    const matchedTarget = Boolean(nextSha && active.targetSha && (nextSha === active.targetSha || nextSha.startsWith(active.targetSha) || active.targetSha.startsWith(nextSha)));
    const supersededByVersion = gt(nextVer, active.targetVersion) || (!active.targetVersion && gt(nextVer, active.restoredVersion));
    const pollutedByTempTest = /[/\\]tunlink-(?:updater-test|self-heal|verify)-/i.test(String(active.actionPlan?.fixCommand || ''));
    if (matchedTarget || supersededByVersion || pollutedByTempTest) {
      plan.activeFailure = null;
      plan.blockedFailedSha = '';
    }
  }
  return writeRecoveryPlan(dataDir, plan);
}

export function recordUpdateFailureAttempt(dataDir, {
  targetSha = '',
  targetVersion = '',
  fromSha = '',
  fromVersion = '',
  stage = '',
  reason = '',
  error = '',
  file = '',
  repoDir = '',
  port = 48788,
  maxAttempts = MAX_UPDATE_ATTEMPTS
} = {}) {
  const plan = readRecoveryPlan(dataDir);
  const effectiveMax = Math.max(1, Number(maxAttempts) || plan.maxAttempts || MAX_UPDATE_ATTEMPTS);
  const cleanTargetSha = cleanSha(targetSha);
  const cleanTargetVer = cleanVer(targetVersion);
  const cleanFromSha = cleanSha(fromSha);
  const cleanFromVer = cleanVer(fromVersion);

  if (!plan.lastKnownGoodSha && cleanFromSha) {
    plan.lastKnownGoodSha = cleanFromSha;
  }
  if (!plan.lastKnownGoodVersion && cleanFromVer) {
    plan.lastKnownGoodVersion = cleanFromVer;
  }

  const errorCode = classifyUpdateFailure({ stage, reason, error, file });
  const prev = plan.activeFailure;
  const sameTarget = Boolean(
    prev && (
      (cleanTargetSha && prev.targetSha && prev.targetSha === cleanTargetSha) ||
      (!cleanTargetSha && cleanTargetVer && prev.targetVersion === cleanTargetVer)
    )
  );
  const attempts = sameTarget ? (Number(prev.attempts) || 0) + 1 : 1;
  const blocked = attempts >= effectiveMax;
  const history = sameTarget && Array.isArray(prev.history) ? [...prev.history] : [];
  const lastError = String(reason || error || 'Lỗi cập nhật không xác định').slice(0, 260);
  history.push({
    at: new Date().toISOString(),
    attempt: attempts,
    stage: String(stage || ''),
    errorCode,
    reason: lastError,
    file: String(file || '')
  });
  if (history.length > MAX_HISTORY_ENTRIES) {
    history.splice(0, history.length - MAX_HISTORY_ENTRIES);
  }

  const actionPlan = buildActionableRecoveryPlan({
    errorCode,
    repoDir: repoDir || '~/TunLink',
    port,
    targetVersion: cleanTargetVer,
    targetSha: cleanTargetSha,
    lastKnownGoodVersion: plan.lastKnownGoodVersion || cleanFromVer,
    lastKnownGoodSha: plan.lastKnownGoodSha || cleanFromSha,
    lastError,
    file
  });

  plan.maxAttempts = effectiveMax;
  plan.activeFailure = {
    targetSha: cleanTargetSha,
    targetVersion: cleanTargetVer,
    restoredSha: cleanFromSha || plan.lastKnownGoodSha,
    restoredVersion: cleanFromVer || plan.lastKnownGoodVersion,
    attempts,
    maxAttempts: effectiveMax,
    blocked,
    skipped: false,
    dismissed: false,
    errorCode,
    stage: String(stage || ''),
    file: String(file || ''),
    lastError,
    firstFailedAt: sameTarget ? (prev.firstFailedAt || new Date().toISOString()) : new Date().toISOString(),
    lastFailedAt: new Date().toISOString(),
    history,
    actionPlan
  };
  if (blocked && cleanTargetSha) {
    plan.blockedFailedSha = cleanTargetSha;
  }

  const saved = writeRecoveryPlan(dataDir, plan);
  return { state: saved, attempts, maxAttempts: effectiveMax, blocked, errorCode, actionPlan };
}

export function resetRecoveryPlanForRetry(dataDir) {
  const plan = readRecoveryPlan(dataDir);
  const targetSha = cleanSha(plan.activeFailure?.targetSha || plan.blockedFailedSha);
  plan.activeFailure = null;
  plan.blockedFailedSha = '';
  if (targetSha) {
    plan.skippedShas = (plan.skippedShas || []).filter((s) => s !== targetSha);
  }
  return writeRecoveryPlan(dataDir, plan);
}

export function skipBlockedTargetVersion(dataDir, targetSha = '') {
  const plan = readRecoveryPlan(dataDir);
  const sha = cleanSha(targetSha || plan.activeFailure?.targetSha || plan.blockedFailedSha);
  if (sha && !plan.skippedShas.includes(sha)) {
    plan.skippedShas.push(sha);
  }
  if (sha) plan.blockedFailedSha = sha;
  if (plan.activeFailure) {
    plan.activeFailure = {
      ...plan.activeFailure,
      blocked: true,
      skipped: true,
      dismissed: true
    };
  }
  return writeRecoveryPlan(dataDir, plan);
}

export function isShaBlockedByRecoveryPlan(dataDir, sha) {
  const clean = cleanSha(sha);
  if (!clean) return false;
  const plan = readRecoveryPlan(dataDir);
  if (plan.skippedShas.includes(clean)) return true;
  if (plan.blockedFailedSha && plan.blockedFailedSha === clean) return true;
  if (plan.activeFailure?.blocked && plan.activeFailure?.targetSha === clean) return true;
  return false;
}
