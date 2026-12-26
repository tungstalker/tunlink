import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, ROOT_DIR, ensureDataDir } from './config.mjs';
import { analyzeWorklogEntryHealth, localDateKeyFromValue, shiftLocalDateKey } from './worklog.mjs';

const execFileAsync = promisify(execFile);
export const WORKLOG_AUDIT_PATH = path.join(DATA_DIR, 'worklog-audit.json');

const VALID_VERIFICATION_STATUSES = new Set([
  'unverified',
  'verified_bug',
  'fixed_retested',
  'env_issue',
  'false_positive'
]);

const AUDIT_PATTERNS = [
  {
    id: 'audit-telemetry-500-bridge',
    severity: 'high',
    category: 'code-bug',
    title: 'Server 500 tại GET /api/mesh/telemetry (node br-* / peer fetch failed)',
    suspectedCause: 'Route /api/mesh/telemetry và /api/mesh/processes gọi peerFetch mà không chặn browser-bridge node (br-*) và thiếu try/catch + JSON parse an toàn khi peer rớt mạng.',
    recommendedFix: 'Trả về phản hồi thân thiện cho browser node (httpPort=0/deviceType=browser) và bọc try/catch + parse JSON an toàn quanh peerFetch để không bao giờ ném HTTP 500.',
    sourceFiles: ['src/server.mjs', 'public/app.js'],
    matchText: /\/api\/mesh\/(telemetry|processes).*fetch failed|Server 500 tại GET \/api\/mesh\/telemetry/i,
    matchSelfEvolve: true
  },
  {
    id: 'audit-frontend-json-parse',
    severity: 'high',
    category: 'code-bug',
    title: 'Frontend Promise lỗi JSON.parse: unexpected character tại vị trí 1:1',
    suspectedCause: 'Frontend gọi trực tiếp res.json() khi server hoặc proxy/tunnel trả về HTML/text (502/504/404 hoặc body rỗng) dẫn tới Unhandled Promise Rejection.',
    recommendedFix: 'Dùng helper đọc JSON an toàn (kiểm tra content-type & text trước khi JSON.parse) trong fetchMesh, loadTelemetry và các API caller chính.',
    sourceFiles: ['public/app.js', 'public/worklog-daily.js'],
    matchText: /JSON\.parse:\s*unexpected character|Unexpected token ['<]|Frontend Promise:.*JSON/i,
    matchSelfEvolve: true
  },
  {
    id: 'audit-worker-placeholder-overwrite',
    severity: 'critical',
    category: 'code-bug',
    title: 'Swarm Worker ghi đè file thật bằng chuỗi mẫu / đường dẫn giả (Path escapes / placeholder)',
    suspectedCause: 'Prompt của Isolated Local AI Worker chứa chuỗi ví dụ tiếng Việt ("TOÀN BỘ nội dung...") và hostApplyPatches không kiểm tra placeholder, cắt ngắn quá mức, hay lỗi cú pháp JS/JSON trước khi ghi.',
    recommendedFix: 'Thêm validateWorkerPatch trong executor.mjs & swarm.mjs để chặn placeholder, đường dẫn giả, file bị rút ngắn bất thường, và kiểm tra cú pháp JS/JSON trước khi áp dụng patch.',
    sourceFiles: ['src/executor.mjs', 'src/swarm.mjs'],
    matchText: /TOÀN BỘ nội dung file mới|Nội dung mới hoặc đã chỉnh sửa|Path escapes project root|file_bị_lỗi\.js/i
  },
  {
    id: 'audit-swarm-timeout-and-status-mismatch',
    severity: 'high',
    category: 'code-bug',
    title: 'Swarm Job bị timeout / lỗi worker nhưng vẫn ghi "✅ Hoàn thành" hoặc status "done"',
    suspectedCause: 'executeJobAsync luôn đặt tiêu đề "✅ Hoàn thành điều phối", đánh dấu done khi chỉ có 1 phần subtask lỗi, và có thể ghi đè status=done sau khi reapStaleJobs đã timeout job.',
    recommendedFix: 'Ngăn executeJobAsync ghi đè job đã bị cancelled/auto-reaped; phản ánh đúng status warning/error và tiêu đề ⚠️/❌ khi có worker con hoặc verify thất bại.',
    sourceFiles: ['src/swarm.mjs', 'src/daily-tasks.mjs'],
    matchText: /Quá thời gian xử lý \(auto-reaped\)|^\s*\{\s*"mode"\s*:\s*"delegate"|❌\s*\*\*\[W\d+\]/i,
    detectContradictoryLead: true
  },
  {
    id: 'audit-computer-control-shell-false-done',
    severity: 'medium',
    category: 'code-bug',
    title: 'Computer-Control / Shell lỗi lệnh nhưng vẫn báo trạng thái "✅ Hoàn thành"',
    suspectedCause: 'runComputerControlSequence bỏ qua r.ok === false từ hành động shell (như lệnh Linux chạy trên Windows, Cannot find module, HTTP 500), nên log vẫn ghi done.',
    recommendedFix: 'Tổng hợp trạng thái r.ok cho tất cả bước trong runComputerControlSequence và gắn cờ warning/error khi lệnh shell thoát khác 0.',
    sourceFiles: ['src/autonomous-router.mjs', 'src/worklog.mjs'],
    matchText: /Cannot find module|is not recognized as an internal or external command|Command failed:|HTTP\/1\.[01]\s+500|Internal Server Error|Unknown cmd/i
  },
  {
    id: 'audit-missing-tool-access-false-done',
    severity: 'medium',
    category: 'code-bug',
    title: 'Local AI Worker thiếu công cụ đọc/ghi file hoặc rỗng output nhưng vẫn báo "done"',
    suspectedCause: 'Model Local AI chạy dạng JSON one-shot không có tool đọc/ghi tương tác trả về báo cáo "không có công cụ/không truy cập được" hoặc rỗng output, nhưng worklog vẫn ghi done.',
    recommendedFix: 'Tự động phát hiện các cụm từ từ chối/thiếu ngữ cảnh hoặc empty output trong executor/worklog để gắn nhãn warning (hoặc thử lại/chuyển bước) thay vì done.',
    sourceFiles: ['src/executor.mjs', 'src/worklog.mjs'],
    matchText: /không có công cụ đọc\/?ghi|không có quyền đọc trực tiếp|không thể truy cập thực tế|no output produced|run ended with no output|không có kết quả.*được đính kèm/i
  },
  {
    id: 'audit-dead-model-404-and-catalog',
    severity: 'high',
    category: 'code-bug',
    title: 'Lỗi 404 model Ollama không tồn tại & Model Catalog gọi nhầm worklog.add()',
    suspectedCause: 'Khi node fallback/chọn model không còn tồn tại trong Ollama (404 model not found) job bị lỗi lặp lại; ngoài ra model-catalog.mjs gọi worklog.add() không tồn tại.',
    recommendedFix: 'Sửa model-catalog.mjs gọi worklog.addReport(); tự động tra danh sách /api/tags thực tế trên node đích để fallback sang model đang cài khi gặp lỗi 404 model not found.',
    sourceFiles: ['src/model-catalog.mjs', 'src/swarm.mjs'],
    matchText: /AI Hub error \(404\):.*model.*not found/i
  },
  {
    id: 'audit-ubuntu-wayland-blocked',
    severity: 'medium',
    category: 'env-config',
    title: 'Ubuntu GNOME Wayland chặn chụp màn hình & chuột phím (scrot / xdotool)',
    suspectedCause: 'Cấu hình hệ điều hành máy Linux đang đăng nhập phiên GNOME Wayland, cơ chế bảo mật Wayland chặn scrot/xdotool của agent desktop.',
    recommendedFix: 'Đây là cấu hình môi trường HĐH (không phải bug code). Chuyển phiên đăng nhập Ubuntu sang "Ubuntu on Xorg (X11)" hoặc dùng RDP 60 FPS.',
    sourceFiles: ['src/control.mjs'],
    matchText: /GNOME Wayland|chế độ.*Wayland|chặn chụp màn hình/i
  },
  {
    id: 'audit-peer-acl-pin-required',
    severity: 'low',
    category: 'env-config',
    title: 'Peer chưa cấp quyền điều khiển chéo (thiếu Mã PIN Control ACL)',
    suspectedCause: 'Máy gửi lệnh điều khiển chưa được máy đích cấp quyền trong Zero-Trust Control ACL.',
    recommendedFix: 'Mở Tab Bảo mật hoặc bấm "Xin cấp quyền truy cập" và nhập Mã PIN điều khiển 1 lần giữa 2 máy.',
    sourceFiles: ['src/control-acl.mjs'],
    matchText: /chưa cấp quyền điều khiển cho máy này|CONTROL_PERMISSION_REQUIRED/i
  },
  {
    id: 'audit-cli-quota-exhausted',
    severity: 'low',
    category: 'model-quota',
    title: 'Tài khoản AI CLI hết quota / giới hạn gói (cooldown)',
    suspectedCause: 'Tài khoản CLI đạt giới hạn gói hoặc rate-limit.',
    recommendedFix: 'Dùng AI Pool xoay vòng nhiều tài khoản / External API / Local AI GPU dự phòng.',
    sourceFiles: ['src/ai-pool.mjs', 'src/executor.mjs'],
    matchText: /Individual quota reached|rate[ _-]?limit|quota[ _-]?exceeded/i
  },
  {
    id: 'audit-android-offline',
    severity: 'low',
    category: 'env-config',
    title: 'Thiết bị Android mục tiêu đang offline khi điều phối',
    suspectedCause: 'Tác vụ yêu cầu android-agent nhưng điện thoại chưa kết nối hoặc app TunLink Mobile chưa online.',
    recommendedFix: 'Kiểm tra kết nối TunLink Mobile trên điện thoại hoặc kiểm tra trạng thái online trước khi gửi tác vụ Android.',
    sourceFiles: ['src/swarm.mjs'],
    matchText: /Không tìm thấy thiết bị Android mục tiêu đang online|Điện thoại Android.*offline/i
  },
  {
    id: 'audit-open-url-scheme',
    severity: 'medium',
    category: 'code-bug',
    title: 'Mở URL thiếu giao thức http:// (Chỉ hỗ trợ mở liên kết http:// hoặc https://)',
    suspectedCause: 'AI planner truyền localhost:PORT hoặc domain trần vào action open_url khiến openUrlOnMachine từ chối.',
    recommendedFix: 'Tự động chuẩn hóa thêm tiền tố http:// cho localhost/IP/domain hợp lệ trong openUrlOnMachine (control.mjs) mà vẫn chặn scheme nguy hiểm.',
    sourceFiles: ['src/control.mjs'],
    matchText: /Chỉ hỗ trợ mở liên kết http:\/\/ hoặc https:\/\//i
  },
  {
    id: 'audit-ollama-timeout-unreachable',
    severity: 'low',
    category: 'env-config',
    title: 'Mất kết nối tạm thời giữa các node / Ollama (fetch failed / timeout)',
    suspectedCause: 'Kết nối mạng giữa các node hoặc dịch vụ Ollama bị timeout / mất kết nối tạm thời khi thực thi.',
    recommendedFix: 'Kiểm tra kết nối LAN/Tailscale, bật Watchdog tự khởi động lại Ollama hoặc chọn model nhẹ hơn cho VRAM.',
    sourceFiles: ['src/executor.mjs', 'src/swarm.mjs'],
    matchText: /Không kết nối được AI \(http:\/\/127\.0\.0\.1:11434|UND_ERR_HEADERS_TIMEOUT|Quá thời gian chờ \(Không nhận được dữ liệu|Lỗi khi thực thi: fetch failed/i
  },
  {
    id: 'audit-server-restart-interrupted',
    severity: 'low',
    category: 'env-config',
    title: 'Job đang chạy bị ngắt do khởi động lại máy chủ TunLink',
    suspectedCause: 'Quá trình cập nhật/khởi động lại tiến trình TunLink khi có tác vụ đang thực thi; cơ chế reconcile đã tự dọn trạng thái treo.',
    recommendedFix: 'Sự kiện vận hành bình thường; dùng nút Chạy lại trong Daily Task hoặc Workflow nếu cần thực thi lại.',
    sourceFiles: ['src/swarm.mjs'],
    matchText: /Bị gián đoạn do khởi động lại máy chủ TunLink|Phiên job không còn chạy trong bộ nhớ/i
  }
];

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export class LogAuditor {
  constructor({
    dataDir = DATA_DIR,
    rootDir = ROOT_DIR,
    worklog = null,
    dailyTasks = null,
    swarm = null,
    selfEvolve = null,
    watchdog = null,
    nowProvider = null
  } = {}) {
    this.dataDir = dataDir || DATA_DIR;
    this.rootDir = rootDir || ROOT_DIR;
    this.auditPath = path.join(this.dataDir, 'worklog-audit.json');
    this.worklog = worklog;
    this.dailyTasks = dailyTasks;
    this.swarm = swarm;
    this.selfEvolve = selfEvolve;
    this.watchdog = watchdog;
    this.nowProvider = typeof nowProvider === 'function' ? nowProvider : () => new Date();
    this.state = this._loadState();
  }

  _now() {
    return this.nowProvider();
  }

  _loadState() {
    ensureDataDir();
    const def = { findingsState: {}, lastScanAt: null, lastRetestAt: null, lastRetestResult: null };
    try {
      const parsed = JSON.parse(fs.readFileSync(this.auditPath, 'utf8'));
      return {
        findingsState: parsed?.findingsState && typeof parsed.findingsState === 'object' ? parsed.findingsState : {},
        lastScanAt: parsed?.lastScanAt || null,
        lastRetestAt: parsed?.lastRetestAt || null,
        lastRetestResult: parsed?.lastRetestResult || null
      };
    } catch {
      return def;
    }
  }

  _saveState() {
    fs.mkdirSync(path.dirname(this.auditPath), { recursive: true });
    const tmpPath = `${this.auditPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.auditPath);
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch {}
      throw err;
    }
  }

  _collectSourceRecords() {
    const records = [];

    // 1. Worklog entries
    const wlEntries = this.worklog?.entries
      || readJsonSafe(path.join(this.dataDir, 'worklog.json'), [])
      || [];
    for (const e of wlEntries) {
      if (!e) continue;
      records.push({
        sourceType: 'worklog',
        id: e.id || '',
        status: String(e.status || 'done'),
        createdAt: e.createdAt || '',
        nodeName: e.nodeName || '',
        agent: e.agent || e.model || e.engine || '',
        title: String(e.title || ''),
        text: String(e.report || ''),
        health: analyzeWorklogEntryHealth(e)
      });
    }

    // 2. Daily Task runs
    const dtState = this.dailyTasks?.state
      || readJsonSafe(path.join(this.dataDir, 'daily-tasks.json'), { runs: [] })
      || { runs: [] };
    for (const r of dtState.runs || []) {
      if (!r) continue;
      const synthetic = {
        status: r.status || 'done',
        title: r.taskTitle || '',
        report: r.report || r.summary || '',
        source: 'daily-task'
      };
      records.push({
        sourceType: 'daily-task',
        id: r.id || '',
        status: String(r.status || 'done'),
        createdAt: r.startedAt || r.finishedAt || '',
        nodeName: r.targetNodeName || '',
        agent: r.triggerLabel || 'Daily Task',
        title: String(r.taskTitle || 'Daily Task'),
        text: String(r.report || r.summary || ''),
        health: analyzeWorklogEntryHealth(synthetic)
      });
    }

    // 3. Swarm Jobs
    const jobs = this.swarm?.jobs
      || readJsonSafe(path.join(this.dataDir, 'swarm.jobs.json'), [])
      || [];
    for (const j of jobs) {
      if (!j) continue;
      const errParts = [
        j.error || '',
        ...(j.subtasks || []).filter((s) => s.status === 'error').map((s) => `${s.title}: ${s.error || s.output || ''}`)
      ].filter(Boolean);
      const hasTimedOutButDone = Boolean(j.error && j.status === 'done');
      const hasPartialFail = (j.subtasks || []).some((s) => s.status === 'error') && j.status === 'done';
      if (j.status === 'error' || j.status === 'warning' || hasTimedOutButDone || hasPartialFail || j.error) {
        records.push({
          sourceType: 'swarm-job',
          id: j.id || '',
          status: j.status || 'error',
          createdAt: j.finishedAt || j.startedAt || '',
          nodeName: j.leadAi?.nodeName || '',
          agent: j.leadAi?.model || j.leadAi?.engine || 'Swarm',
          title: String(j.planSummary || j.instruction || j.id).slice(0, 140),
          text: [j.error ? `Error: ${j.error}` : '', errParts.join(' | '), String(j.finalSummary || '').slice(0, 400)].filter(Boolean).join('\n'),
          health: {
            hasAnomaly: hasTimedOutButDone || hasPartialFail || (j.status === 'error' && /^✅/.test(String(j.finalSummary || '').trim())),
            suggestedStatus: j.status === 'error' ? 'error' : 'warning',
            reasonCode: hasTimedOutButDone ? 'timeout-reaped' : (hasPartialFail ? 'partial-worker-failure' : ''),
            reasonLabel: hasTimedOutButDone
              ? 'Job bị auto-reaped nhưng status vẫn ghi done'
              : (hasPartialFail ? 'Job có subtask lỗi nhưng status ghi done' : '')
          }
        });
      }
    }

    // 4. Self-Evolve issues
    const evoState = this.selfEvolve?.state
      || readJsonSafe(path.join(this.dataDir, 'self-evolve.state.json'), { issues: [] })
      || { issues: [] };
    for (const iss of evoState.issues || []) {
      if (!iss) continue;
      records.push({
        sourceType: 'self-evolve',
        id: iss.id || '',
        status: iss.status === 'published' || iss.status === 'verified' ? 'done' : 'error',
        createdAt: iss.lastSeenAt || iss.createdAt || '',
        nodeName: 'Hub',
        agent: iss.source || 'self-evolve',
        title: String(iss.title || ''),
        text: `${iss.detail || ''}\n${iss.stack || ''}`.trim(),
        countOverride: Number(iss.count) || 1,
        evolveStatus: iss.status || 'open',
        health: { hasAnomaly: iss.status === 'open' || iss.status === 'failed', suggestedStatus: 'error', reasonCode: 'runtime-issue', reasonLabel: 'Sự cố runtime được Self-Evolve ghi nhận' }
      });
    }

    // 5. Watchdog incidents summary (count only unhealed or repeated restarts)
    const wdState = this.watchdog?.getState?.()
      || readJsonSafe(path.join(this.dataDir, 'watchdog.state.json'), { incidents: [] })
      || { incidents: [] };
    for (const inc of wdState.incidents || []) {
      if (!inc) continue;
      if (inc.healed && inc.severity !== 'critical') continue;
      records.push({
        sourceType: 'watchdog',
        id: inc.id || '',
        status: inc.healed ? 'warning' : 'error',
        createdAt: inc.at || '',
        nodeName: inc.targetNode || inc.sourceNode || '',
        agent: 'Watchdog',
        title: String(inc.issue || 'Watchdog incident'),
        text: `${inc.action || ''} — ${inc.detail || ''}`.trim(),
        health: { hasAnomaly: !inc.healed, suggestedStatus: inc.healed ? 'warning' : 'error', reasonCode: 'watchdog', reasonLabel: inc.issue || '' }
      });
    }

    return records;
  }

  _checkCodeFixPresence(patternId) {
    const safeRead = (rel) => {
      try {
        const p = path.join(this.rootDir, rel);
        return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
      } catch {
        return '';
      }
    };
    if (patternId === 'audit-telemetry-500-bridge') {
      const srv = safeRead('src/server.mjs');
      const ok = srv.includes("deviceType === 'browser'") && srv.includes('parseRemoteJsonSafe');
      return { verifiedInCode: ok, detail: ok ? 'Đã có guard cho browser node & try/catch parse JSON an toàn trong server.mjs' : 'Chưa thấy guard browser node trong /api/mesh/telemetry' };
    }
    if (patternId === 'audit-frontend-json-parse') {
      const app = safeRead('public/app.js');
      const ok = app.includes('function readJsonResponseSafe');
      return { verifiedInCode: ok, detail: ok ? 'Đã có helper readJsonResponseSafe tránh crash JSON.parse' : 'Chưa có helper readJsonResponseSafe' };
    }
    if (patternId === 'audit-worker-placeholder-overwrite') {
      const ex = safeRead('src/executor.mjs');
      const sw = safeRead('src/swarm.mjs');
      const ok = ex.includes('validateWorkerPatch') && sw.includes('validateWorkerPatch');
      return { verifiedInCode: ok, detail: ok ? 'Đã có validateWorkerPatch chặn placeholder & lỗi cú pháp ở cả executor.mjs và swarm.mjs' : 'Chưa có validateWorkerPatch guard' };
    }
    if (patternId === 'audit-swarm-timeout-and-status-mismatch') {
      const sw = safeRead('src/swarm.mjs');
      const ok = sw.includes('this.cancelledJobs.add(job.id)') && sw.includes("hasAllFailed ? 'error'");
      return { verifiedInCode: ok, detail: ok ? 'Đã chặn job auto-reaped bị ghi đè thành done và sửa tiêu đề/status theo kết quả thực tế' : 'Vẫn còn chỗ ghi cứng ✅ hoặc ghi đè sau timeout' };
    }
    if (patternId === 'audit-computer-control-shell-false-done') {
      const ar = safeRead('src/autonomous-router.mjs');
      const ok = ar.includes('allOk = allOk && (r?.ok !== false)');
      return { verifiedInCode: ok, detail: ok ? 'runComputerControlSequence đã truyền đúng ok=false khi bước shell lỗi' : 'runComputerControlSequence vẫn trả về ok=true cứng' };
    }
    if (patternId === 'audit-missing-tool-access-false-done') {
      const wl = safeRead('src/worklog.mjs');
      const ex = safeRead('src/executor.mjs');
      const ok = wl.includes('analyzeWorklogEntryHealth') && ex.includes('hasPlaceholderOrMissingTool');
      return { verifiedInCode: ok, detail: ok ? 'Đã phát hiện và tự động gắn cảnh báo khi AI thiếu công cụ hoặc output rỗng' : 'Chưa phát hiện báo cáo thiếu công cụ' };
    }
    if (patternId === 'audit-dead-model-404-and-catalog') {
      const mc = safeRead('src/model-catalog.mjs');
      const sw = safeRead('src/swarm.mjs');
      const ok = !mc.includes('this.worklog.add(') && mc.includes('this.worklog.addReport(') && sw.includes('resolveLiveOllamaFallback');
      return { verifiedInCode: ok, detail: ok ? 'Đã sửa model-catalog.mjs dùng addReport() và thêm auto-fallback model Ollama khi 404' : 'Chưa sửa xong model-catalog/fallback 404' };
    }
    if (patternId === 'audit-open-url-scheme') {
      const ct = safeRead('src/control.mjs');
      const ok = ct.includes('openUrlOnMachine') && ct.includes('clean = `http://${clean}`');
      return { verifiedInCode: ok, detail: ok ? 'Đã tự động chuẩn hóa http:// cho localhost/domain trong openUrlOnMachine' : 'Chưa chuẩn hóa URL trong control.mjs' };
    }
    return { verifiedInCode: false, detail: 'Mục cấu hình môi trường / quota bên ngoài mã nguồn' };
  }

  scan({ now = this._now() } = {}) {
    const records = this._collectSourceRecords();
    const todayKey = localDateKeyFromValue(now);
    const yesterdayKey = shiftLocalDateKey(-1, now);

    const buckets = new Map();
    const ensureBucket = (pat) => {
      if (!buckets.has(pat.id)) {
        buckets.set(pat.id, {
          id: pat.id,
          severity: pat.severity,
          category: pat.category,
          title: pat.title,
          suspectedCause: pat.suspectedCause,
          recommendedFix: pat.recommendedFix,
          sourceFiles: pat.sourceFiles || [],
          occurrences: 0,
          todayCount: 0,
          yesterdayCount: 0,
          firstSeenAt: '',
          lastSeenAt: '',
          nodes: new Set(),
          sources: new Set(),
          samples: []
        });
      }
      return buckets.get(pat.id);
    };

    let totalAbnormalRecords = 0;
    let hiddenInDoneCount = 0;
    let explicitErrorWarningCount = 0;
    let yesterdayAbnormalCount = 0;
    let todayAbnormalCount = 0;

    for (const rec of records) {
      const isExplicitIssue = rec.status === 'error' || rec.status === 'warning';
      const isHiddenAnomaly = rec.status === 'done' && Boolean(rec.health?.hasAnomaly);
      const isContradictoryLead = rec.status === 'error' && Boolean(rec.health?.hasAnomaly);
      if (!isExplicitIssue && !isHiddenAnomaly && !isContradictoryLead) continue;

      totalAbnormalRecords += 1;
      if (isHiddenAnomaly) hiddenInDoneCount += 1;
      if (isExplicitIssue) explicitErrorWarningCount += 1;

      const dayKey = localDateKeyFromValue(rec.createdAt);
      if (dayKey === todayKey) todayAbnormalCount += 1;
      else if (dayKey === yesterdayKey) yesterdayAbnormalCount += 1;

      const fullText = `${rec.title}\n${rec.text}`;
      let matched = null;
      for (const pat of AUDIT_PATTERNS) {
        if (pat.detectContradictoryLead && isContradictoryLead) {
          matched = pat;
          break;
        }
        if (pat.matchText && pat.matchText.test(fullText)) {
          matched = pat;
          break;
        }
      }

      if (!matched) {
        matched = {
          id: `audit-other-${rec.sourceType}`,
          severity: rec.status === 'error' ? 'medium' : 'low',
          category: rec.health?.hasAnomaly ? 'misclassified-log' : 'code-bug',
          title: `Bất thường khác trong ${rec.sourceType}`,
          suspectedCause: 'Bản ghi được đánh dấu lỗi/cảnh báo hoặc có dấu hiệu bất thường cần rà soát thủ công.',
          recommendedFix: 'Kiểm tra sample log bên dưới và xác nhận lỗi thật hay cảnh báo tạm thời.',
          sourceFiles: []
        };
      }

      const b = ensureBucket(matched);
      const weight = rec.countOverride || 1;
      b.occurrences += weight;
      if (dayKey === todayKey) b.todayCount += weight;
      if (dayKey === yesterdayKey) b.yesterdayCount += weight;
      if (rec.nodeName) b.nodes.add(rec.nodeName);
      if (rec.sourceType) b.sources.add(rec.sourceType);
      if (rec.createdAt) {
        if (!b.firstSeenAt || rec.createdAt < b.firstSeenAt) b.firstSeenAt = rec.createdAt;
        if (!b.lastSeenAt || rec.createdAt > b.lastSeenAt) b.lastSeenAt = rec.createdAt;
      }
      if (b.samples.length < 8) {
        b.samples.push({
          id: rec.id,
          sourceType: rec.sourceType,
          status: rec.status,
          createdAt: rec.createdAt,
          nodeName: rec.nodeName,
          agent: rec.agent,
          title: rec.title.slice(0, 140),
          snippet: rec.text.replace(/\s+/g, ' ').slice(0, 260),
          anomalyReason: rec.health?.reasonLabel || ''
        });
      }
    }

    const severityRank = { critical: 0, high: 1, medium: 2, low: 3 };
    const findings = Array.from(buckets.values()).map((b) => {
      const saved = this.state.findingsState?.[b.id] || {};
      const codeProbe = this._checkCodeFixPresence(b.id);
      let status = VALID_VERIFICATION_STATUSES.has(saved.status) ? saved.status : 'unverified';
      if (status === 'unverified') {
        if (b.category === 'env-config' || b.category === 'model-quota') {
          status = 'env_issue';
        } else if (codeProbe.verifiedInCode && saved.retestPassed) {
          status = 'fixed_retested';
        }
      }
      return {
        id: b.id,
        severity: b.severity,
        category: b.category,
        title: b.title,
        suspectedCause: b.suspectedCause,
        recommendedFix: b.recommendedFix,
        sourceFiles: b.sourceFiles,
        occurrences: b.occurrences,
        todayCount: b.todayCount,
        yesterdayCount: b.yesterdayCount,
        firstSeenAt: b.firstSeenAt,
        lastSeenAt: b.lastSeenAt,
        nodes: Array.from(b.nodes),
        sources: Array.from(b.sources),
        samples: b.samples,
        verificationStatus: status,
        verificationNote: saved.note || '',
        verifiedBy: saved.verifiedBy || '',
        verifiedAt: saved.verifiedAt || null,
        codeProbe,
        lastRetest: saved.retestResult || null
      };
    }).sort((a, b) => {
      const sr = (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9);
      if (sr !== 0) return sr;
      return b.occurrences - a.occurrences;
    });

    const summary = {
      scannedAt: now.toISOString(),
      todayKey,
      yesterdayKey,
      totalRecordsScanned: records.length,
      totalAbnormalRecords,
      explicitErrorWarningCount,
      hiddenInDoneCount,
      yesterdayAbnormalCount,
      todayAbnormalCount,
      findingsCount: findings.length,
      codeBugsCount: findings.filter((f) => f.category === 'code-bug').length,
      fixedRetestedCount: findings.filter((f) => f.verificationStatus === 'fixed_retested').length,
      unverifiedCount: findings.filter((f) => f.verificationStatus === 'unverified' || f.verificationStatus === 'verified_bug').length,
      envOrQuotaCount: findings.filter((f) => f.category === 'env-config' || f.category === 'model-quota').length
    };

    this.state.lastScanAt = summary.scannedAt;
    this._saveState();

    return {
      ok: true,
      summary,
      lastRetestAt: this.state.lastRetestAt,
      lastRetestResult: this.state.lastRetestResult,
      findings
    };
  }

  verifyFinding(findingId, { status = 'verified_bug', note = '', verifiedBy = 'AI Auditor' } = {}) {
    const id = String(findingId || '').trim();
    if (!id) throw new Error('Thiếu mã phát hiện bất thường.');
    const resolvedStatus = VALID_VERIFICATION_STATUSES.has(status) ? status : 'verified_bug';
    const prev = this.state.findingsState[id] || {};
    this.state.findingsState[id] = {
      ...prev,
      status: resolvedStatus,
      note: String(note || prev.note || '').slice(0, 2000),
      verifiedBy: String(verifiedBy || 'AI Auditor').slice(0, 80),
      verifiedAt: this._now().toISOString()
    };
    this._saveState();
    return this.state.findingsState[id];
  }

  async runRetest(findingId = '') {
    const checks = [];
    const checkSyntax = async (relDir, extRe) => {
      const dirPath = path.join(this.rootDir, relDir);
      if (!fs.existsSync(dirPath)) return;
      const files = fs.readdirSync(dirPath).filter((f) => extRe.test(f));
      let passed = 0;
      const failed = [];
      for (const f of files) {
        const full = path.join(dirPath, f);
        try {
          await execFileAsync(process.execPath, ['--check', full], { timeout: 8000, windowsHide: true });
          passed += 1;
        } catch (err) {
          failed.push(`${relDir}/${f}: ${(err.stderr || err.message || '').trim().slice(0, 160)}`);
        }
      }
      checks.push({
        name: `Syntax check ${relDir}/* (${passed}/${files.length})`,
        ok: failed.length === 0,
        detail: failed.length === 0 ? `Tất cả ${passed} file hợp lệ` : failed.join(' | ')
      });
    };

    await checkSyntax('src', /\.mjs$/i);
    await checkSyntax('public', /\.js$/i);

    // Check JSON files in data/
    if (fs.existsSync(this.dataDir)) {
      const jsonFiles = fs.readdirSync(this.dataDir).filter((f) => f.endsWith('.json'));
      const badJson = [];
      for (const jf of jsonFiles) {
        try {
          JSON.parse(fs.readFileSync(path.join(this.dataDir, jf), 'utf8'));
        } catch (err) {
          badJson.push(`${jf}: ${err.message}`);
        }
      }
      checks.push({
        name: `Kiểm tra JSON data/* (${jsonFiles.length - badJson.length}/${jsonFiles.length})`,
        ok: badJson.length === 0,
        detail: badJson.length === 0 ? 'Tất cả file dữ liệu JSON hợp lệ' : badJson.join(' | ')
      });
    }

    // Check worklog filtering capabilities
    if (this.worklog && typeof this.worklog.listWithMeta === 'function') {
      const resIssues = this.worklog.listWithMeta({ status: 'issues', limit: 500 });
      const resYesterday = this.worklog.listWithMeta({ range: 'yesterday', limit: 500 });
      checks.push({
        name: 'Bộ lọc Worklog (issues + yesterday + cap 500)',
        ok: Boolean(resIssues.summary && typeof resIssues.summary.issuesCount === 'number' && resYesterday),
        detail: `Tổng ${resIssues.summary.totalAll} bản ghi • ${resIssues.summary.issuesCount} lỗi/bất thường • Hôm qua: ${resYesterday.summary.yesterdayCount}`
      });
    }

    // Check code-fix probes for all code-bug patterns (or specific findingId)
    const targetPatterns = findingId
      ? AUDIT_PATTERNS.filter((p) => p.id === findingId)
      : AUDIT_PATTERNS.filter((p) => p.category === 'code-bug');
    const nowIso = this._now().toISOString();

    for (const pat of targetPatterns) {
      const probe = this._checkCodeFixPresence(pat.id);
      checks.push({
        name: `Xác minh bản vá: ${pat.title.slice(0, 65)}`,
        ok: probe.verifiedInCode,
        detail: probe.detail
      });

      const prev = this.state.findingsState[pat.id] || {};
      const allSyntaxOk = checks.every((c) => c.ok || !c.name.startsWith('Syntax'));
      const passedFinding = probe.verifiedInCode && allSyntaxOk;
      this.state.findingsState[pat.id] = {
        ...prev,
        status: passedFinding ? 'fixed_retested' : (prev.status || 'verified_bug'),
        retestPassed: passedFinding,
        note: prev.note || probe.detail,
        verifiedBy: prev.verifiedBy || 'Automated Retest',
        verifiedAt: nowIso,
        retestResult: {
          ok: passedFinding,
          checkedAt: nowIso,
          detail: probe.detail
        }
      };
    }

    const overallOk = checks.every((c) => c.ok);
    const result = {
      ok: overallOk,
      checkedAt: nowIso,
      passedCount: checks.filter((c) => c.ok).length,
      totalChecks: checks.length,
      checks
    };
    this.state.lastRetestAt = nowIso;
    this.state.lastRetestResult = result;
    this._saveState();

    try {
      this.worklog?.addReport({
        agent: 'AI Log Auditor',
        engine: 'log-auditor',
        title: `Kiểm chứng & Retest bất thường log (${result.passedCount}/${result.totalChecks} đạt)`,
        report: checks.map((c) => `${c.ok ? '✅' : '❌'} ${c.name}: ${c.detail}`).join('\n'),
        status: overallOk ? 'done' : 'warning',
        source: 'log-auditor',
        broadcast: false
      });
    } catch {}

    return result;
  }

  toMarkdown(scanData = null) {
    const report = scanData || this.scan();
    const s = report.summary;
    const lines = [
      '# Báo cáo Kiểm chứng Bất thường Log Công Việc TunLink (Dành cho AI & Kỹ thuật viên)',
      `- Thời điểm quét: ${s.scannedAt}`,
      `- Tổng số bản ghi đã quét: ${s.totalRecordsScanned} (worklog, daily-tasks, swarm jobs, self-evolve, watchdog)`,
      `- Tổng bất thường phát hiện: ${s.totalAbnormalRecords} (Lỗi/Cảnh báo rõ: ${s.explicitErrorWarningCount} • Bất thường ẩn trong log 'done': ${s.hiddenInDoneCount})`,
      `- Hôm qua (${s.yesterdayKey}): ${s.yesterdayAbnormalCount} bất thường • Hôm nay (${s.todayKey}): ${s.todayAbnormalCount} bất thường`,
      `- Nhóm lỗi mã nguồn (code-bug): ${s.codeBugsCount} • Đã sửa & retest đạt: ${s.fixedRetestedCount} • Cấu hình/Quota môi trường: ${s.envOrQuotaCount}`,
      ''
    ];

    if (report.lastRetestResult) {
      const r = report.lastRetestResult;
      lines.push(`## Kết quả Retest gần nhất (${r.checkedAt}): ${r.ok ? 'ĐẠT' : 'CHƯA ĐẠT'} (${r.passedCount}/${r.totalChecks})`);
      for (const c of r.checks || []) {
        lines.push(`- [${c.ok ? 'PASS' : 'FAIL'}] ${c.name} — ${c.detail}`);
      }
      lines.push('');
    }

    lines.push('## Danh sách các nhóm bất thường cần kiểm chứng');
    for (const f of report.findings) {
      lines.push(`### [${f.severity.toUpperCase()}] ${f.title}`);
      lines.push(`- ID: \`${f.id}\` | Phân loại: \`${f.category}\` | Trạng thái xác minh: \`${f.verificationStatus}\``);
      lines.push(`- Số lần xuất hiện: ${f.occurrences} (Hôm qua: ${f.yesterdayCount}, Hôm nay: ${f.todayCount}) | Máy: ${f.nodes.join(', ') || 'N/A'}`);
      if (f.sourceFiles?.length) lines.push(`- File liên quan: ${f.sourceFiles.map((sf) => `\`${sf}\``).join(', ')}`);
      lines.push(`- Nguyên nhân nghi ngờ: ${f.suspectedCause}`);
      lines.push(`- Hướng xử lý dứt điểm: ${f.recommendedFix}`);
      if (f.codeProbe) lines.push(`- Kiểm tra code hiện tại: ${f.codeProbe.verifiedInCode ? '✅' : '⚠️'} ${f.codeProbe.detail}`);
      if (f.verificationNote) lines.push(`- Ghi chú kiểm chứng: ${f.verificationNote}`);
      if (f.samples?.length) {
        lines.push('- Mẫu log đại diện:');
        for (const sm of f.samples.slice(0, 3)) {
          lines.push(`  - [${sm.sourceType}/${sm.status}] ${sm.createdAt} (${sm.nodeName}) — ${sm.title}: ${sm.snippet.slice(0, 160)}`);
        }
      }
      lines.push('');
    }
    return lines.join('\n');
  }
}
