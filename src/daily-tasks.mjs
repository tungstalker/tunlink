import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { analyzeWorklogEntryHealth, shiftLocalDateKey } from './worklog.mjs';
import { estimateModelTierScore, pickLeastBusyBalancedNode } from './routing/index.mjs';

export function scoreNodeForDailyOrchestration(node) {
  if (!node || typeof node !== 'object') return { engine: 'auto-smart', model: '', score: -Infinity };
  const pairs = [];
  const seen = new Set();
  const add = (eng, mod, bonus = 0) => {
    const m = String(mod || '').trim();
    const e = String(eng || '').trim().toLowerCase();
    if (!m || !e) return;
    const k = `${e}::${m.toLowerCase()}`;
    if (seen.has(k)) return;
    seen.add(k);
    pairs.push({ engine: e, model: m, bonus });
  };
  const detList = Array.isArray(node.detected_engines) ? node.detected_engines : [];
  for (const det of detList) {
    if (!det?.running) continue;
    const t = String(det.type || '').toLowerCase();
    const bonus = (t === 'splash' || t === 'omlx') ? 18 : 0;
    for (const m of [...(det.active_models || []), ...(det.models || [])]) add(t, m, bonus);
  }
  for (const m of Array.isArray(node.splashModels) ? node.splashModels : []) add('splash', m, 18);
  for (const m of Array.isArray(node.omlxModels) ? node.omlxModels : []) add('omlx', m, 18);
  for (const m of Array.isArray(node.strataModels) ? node.strataModels : []) add('strata', m, 4);
  for (const m of Array.isArray(node.basaltModels) ? node.basaltModels : []) add('basalt', m, 4);
  for (const m of Array.isArray(node.magnitudeModels) ? node.magnitudeModels : []) add('magnitude', m, 4);
  for (const m of Array.isArray(node.ollama?.models) ? node.ollama.models : []) add('local-ai', m?.name || m, 0);
  for (const m of Array.isArray(node.models) ? node.models : []) {
    const eng = node.ollamaAvailable ? 'local-ai' : (node.splashAvailable ? 'splash' : (node.omlxAvailable ? 'omlx' : 'local-ai'));
    add(eng, m?.name || m, eng === 'splash' || eng === 'omlx' ? 18 : 0);
  }
  if (node.activeModel) {
    const eng = node.splashAvailable ? 'splash' : (node.omlxAvailable ? 'omlx' : (node.ollamaAvailable ? 'local-ai' : 'local-ai'));
    add(eng, node.activeModel, eng === 'splash' || eng === 'omlx' ? 18 : 0);
  }

  const vramGb = Number(node.vramGb || node.gpu?.vramGb || 0);
  const ramGb = Number(node.ramGb || node.ram?.totalGb || 0);
  const activeCount = Number(node.active_work?.count) || (node.busy ? 1 : 0);
  const tieBreak = vramGb * 0.4 + ramGb * 0.05 - activeCount * 15;

  if (pairs.length === 0) {
    return {
      engine: node.splashAvailable ? 'splash' : (node.omlxAvailable ? 'omlx' : 'auto-smart'),
      model: '',
      score: Number(tieBreak.toFixed(2))
    };
  }
  let best = null;
  for (const p of pairs) {
    const score = Number((estimateModelTierScore(p.model) + p.bonus + tieBreak).toFixed(2));
    if (!best || score > best.score) best = { engine: p.engine, model: p.model, score };
  }
  return best;
}

export const DAILY_TASKS_PATH = path.join(DATA_DIR, 'daily-tasks.json');
export const DEFAULT_DAILY_TASK_TIMEOUT_MS = 15 * 60 * 1000;
export const TRASH_RETENTION_DAYS = 7;
export const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export const VALID_CONDITIONS = [
  'machines_idle',
  'worker_request',
  'external_fix',
  'schedule_interval'
];

export const CONDITION_META = {
  machines_idle: {
    id: 'machines_idle',
    icon: '💤',
    label: 'Các máy đang rảnh',
    description: 'Tự kích hoạt khi các máy AI không có việc chạy quá thời gian chờ rảnh.'
  },
  worker_request: {
    id: 'worker_request',
    icon: '🤖',
    label: 'Có yêu cầu mới từ Worker',
    description: 'Tự kích hoạt khi nhận yêu cầu, bàn giao hoặc hỏi hỗ trợ mới từ worker / AI Bus.'
  },
  external_fix: {
    id: 'external_fix',
    icon: '🔧',
    label: 'Bên khác yêu cầu sửa lỗi / chỉnh sửa',
    description: 'Tự kích hoạt khi có lỗi mới, báo cáo sửa từ Telegram/Discord/External API hoặc Self-Evolve.'
  },
  schedule_interval: {
    id: 'schedule_interval',
    icon: '⏱️',
    label: 'Định kỳ trong khung giờ',
    description: 'Chạy đều đặn theo chu kỳ giãn cách trong khung giờ hoạt động.'
  }
};

export function parseTimeToMinutes(hhmm) {
  const m = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return h * 60 + min;
}

export function formatMinutesToTime(totalMinutes) {
  const clamped = ((Math.round(Number(totalMinutes) || 0) % 1440) + 1440) % 1440;
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatLocalDateKey(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatLocalHHMM(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function normalizeDaysOfWeek(days) {
  if (!Array.isArray(days) || days.length === 0) return [0, 1, 2, 3, 4, 5, 6];
  const valid = [...new Set(days.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))];
  valid.sort((a, b) => a - b);
  return valid.length > 0 ? valid : [0, 1, 2, 3, 4, 5, 6];
}

export function normalizeConditionList(raw) {
  if (!Array.isArray(raw)) return ['machines_idle'];
  const list = [...new Set(raw.map((c) => String(c || '').trim()).filter((c) => VALID_CONDITIONS.includes(c)))];
  return list.length > 0 ? list : ['machines_idle'];
}

export function normalizeNodeIdList(raw, legacySingleId = '') {
  const arr = Array.isArray(raw) ? raw : [];
  const merged = [...arr, ...(legacySingleId ? [legacySingleId] : [])];
  return [...new Set(merged.map((x) => String(x || '').trim()).filter(Boolean))];
}

export function orderNodesByPreference(nodes = [], preferredNodeIds = []) {
  const list = Array.isArray(nodes) ? nodes.slice() : [];
  const prefs = normalizeNodeIdList(preferredNodeIds);
  if (prefs.length === 0 || list.length <= 1) return list;
  const rank = new Map(prefs.map((id, idx) => [id, idx]));
  const preferred = [];
  const rest = [];
  for (const node of list) {
    const id = String(node?.nodeId || '').trim();
    if (id && rank.has(id)) preferred.push(node);
    else rest.push(node);
  }
  preferred.sort((a, b) => rank.get(String(a.nodeId).trim()) - rank.get(String(b.nodeId).trim()));
  return [...preferred, ...rest];
}

export function isWithinActiveWindow(task, now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const days = normalizeDaysOfWeek(task?.daysOfWeek);
  const startMin = parseTimeToMinutes(task?.startTime ?? '08:00');
  const endMin = parseTimeToMinutes(task?.endTime ?? '22:00');
  if (startMin === null || endMin === null) return false;

  const nowMin = d.getHours() * 60 + d.getMinutes();
  const todayDow = d.getDay();

  // Full 24h window when start == end
  if (startMin === endMin) {
    return days.includes(todayDow);
  }

  // Standard daytime window (e.g., 08:00 -> 22:00)
  if (startMin < endMin) {
    return days.includes(todayDow) && nowMin >= startMin && nowMin <= endMin;
  }

  // Overnight window (e.g., 22:00 -> 06:00)
  if (nowMin >= startMin) {
    return days.includes(todayDow);
  }
  if (nowMin <= endMin) {
    const prevDow = (todayDow + 6) % 7;
    return days.includes(prevDow);
  }
  return false;
}

export function buildDailyPrompt(task, context = {}) {
  const rawPrompt = String(task?.prompt || '').trim();
  const nowStr = context.nowTime || formatLocalHHMM(new Date());
  const triggerLabel = context.triggerLabel || CONDITION_META[context.triggerType]?.label || 'Kích hoạt thủ công';
  const idleNodesText = Array.isArray(context.idleNodes) && context.idleNodes.length > 0
    ? context.idleNodes.map((n) => n.nodeName || n.nodeId).join(', ')
    : 'Không xác định';
  const eventSource = context.event?.source || '';
  const eventTitle = context.event?.title || '';
  const eventDetail = context.event?.detail || context.triggerDetail || '';
  const projectName = context.projectInfo?.name || task?.projectName || task?.projectId || '';
  const projectPath = context.projectInfo?.path || task?.projectPath || '';
  const hostNodeName = context.projectInfo?.hostNodeName || task?.hostNodeName || '';
  const targetNodeName = context.targetNode?.nodeName || context.targetNode?.nodeId || '';

  let rendered = rawPrompt
    .replace(/\{\{\s*time\s*\}\}/gi, nowStr)
    .replace(/\{\{\s*trigger\s*\}\}/gi, triggerLabel)
    .replace(/\{\{\s*idle_nodes\s*\}\}/gi, idleNodesText)
    .replace(/\{\{\s*event_source\s*\}\}/gi, eventSource)
    .replace(/\{\{\s*event_title\s*\}\}/gi, eventTitle)
    .replace(/\{\{\s*event_detail\s*\}\}/gi, eventDetail)
    .replace(/\{\{\s*project_name\s*\}\}/gi, projectName)
    .replace(/\{\{\s*project_path\s*\}\}/gi, projectPath)
    .replace(/\{\{\s*target_node\s*\}\}/gi, targetNodeName);

  const ctxLines = [
    `[Daily Task Tự Động • "${task?.title || 'Nhiệm vụ hàng ngày'}" • ${nowStr}]`,
    `- Hoàn cảnh kích hoạt: ${triggerLabel}${context.triggerDetail ? ` — ${context.triggerDetail}` : ''}`
  ];

  const isProjectScope = Boolean(task?.projectId);
  if (isProjectScope) {
    ctxLines.push(
      `- Phạm vi thực thi: CHỈ DÀNH RIÊNG CHO DỰ ÁN "${projectName || task.projectId}"${hostNodeName ? ` (trên máy ${hostNodeName})` : ''}${projectPath ? ` • Thư mục: ${projectPath}` : ''}. Chỉ tập trung làm việc trong phạm vi dự án này.`
    );
  } else if (targetNodeName) {
    ctxLines.push(
      `- Phạm vi thực thi: TÁC VỤ RIÊNG TRÊN MÁY "${targetNodeName}"${context.targetNode?.platform ? ` (${context.targetNode.platform})` : ''} — không gắn dự án cụ thể; thực hiện trực tiếp cho riêng máy này.`
    );
  }

  if (context.triggerType === 'machines_idle' && idleNodesText !== 'Không xác định') {
    ctxLines.push(`- Các máy đang rảnh: ${idleNodesText}`);
  }
  if (context.event) {
    ctxLines.push(`- Nguồn yêu cầu: ${context.event.source || 'Không rõ'} (${context.event.kind})`);
    if (context.event.title) ctxLines.push(`- Tiêu đề yêu cầu: ${context.event.title}`);
    if (context.event.detail) ctxLines.push(`- Chi tiết yêu cầu: ${context.event.detail}`);
  }

  return `${ctxLines.join('\n')}\n\nYêu cầu công việc:\n${rendered}`;
}

function classifyBusMessage(msg) {
  if (!msg) return null;
  const from = String(msg.from || '').toLowerCase();
  if (from.includes('daily-task') || from.includes('daily task')) return null;

  const channel = String(msg.channel || 'general').toLowerCase();
  const content = String(msg.content || '').trim();
  if (!content) return null;

  const isFixChannel = ['fix', 'bug', 'issue', 'external', 'review', 'hotfix', 'patch'].includes(channel);
  const isFixText = /\b(fix|bug|error|hotfix|patch|sửa lỗi|yêu cầu sửa|cần sửa|khắc phục|lỗi)\b/i.test(content);

  if (isFixChannel || (isFixText && (channel === 'external' || from.includes('external') || from.includes('telegram') || from.includes('discord') || from.includes('user') || from.includes('watchdog')))) {
    return {
      id: `bus-ext-${msg.id}`,
      kind: 'external_fix',
      source: msg.from || 'external',
      title: `Yêu cầu sửa từ ${msg.from || 'bên ngoài'} (#${channel})`,
      detail: content.slice(0, 800),
      createdAt: msg.createdAt || new Date().toISOString()
    };
  }

  const isWorkerChannel = ['worker', 'handoff', 'request', 'task', 'help', 'swarm', 'general'].includes(channel);
  if (isWorkerChannel) {
    return {
      id: `bus-wrk-${msg.id}`,
      kind: 'worker_request',
      source: msg.from || 'worker',
      title: `Yêu cầu mới từ Worker ${msg.from || ''}`.trim(),
      detail: content.slice(0, 800),
      createdAt: msg.createdAt || new Date().toISOString()
    };
  }
  return null;
}

function createModelCatalogDailyTask() {
  const now = new Date().toISOString();
  return {
    id: 'dt-daily-model-catalog',
    title: '🔄 Cập nhật danh sách Model AI sống hàng ngày (Toàn bộ ứng dụng & tài khoản)',
    prompt: 'Quét tự động toàn bộ các ứng dụng AI (Antigravity, Gemini CLI, Claude Code, Codex, OpenCode, toàn bộ External API Keys và Ollama) theo từng tài khoản đăng nhập trên mọi máy tính để cập nhật danh sách model còn hoạt động, chặn các model đã khai tử và đồng bộ cho toàn hệ thống AI dùng đúng.',
    systemAction: 'refresh_model_catalog',
    enabled: true,
    scope: 'machines',
    startTime: '06:00',
    endTime: '23:59',
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    conditions: ['schedule_interval', 'machines_idle'],
    idleMinutes: 2,
    cooldownMin: 1440,
    maxRunsPerDay: 1,
    mode: 'auto',
    targetNodeId: '',
    targetNodeIds: [],
    preferredNodeIds: [],
    hostNodeId: '',
    hostNodeName: '',
    projectId: '',
    projectName: '',
    projectPath: '',
    priority: 'high',
    lastRunAt: null,
    lastTriggerReason: '',
    lastJobId: null,
    lastStatus: 'idle',
    lastOutputPreview: '',
    runsToday: 0,
    runsDate: formatLocalDateKey(),
    totalRuns: 0,
    createdAt: now,
    updatedAt: now
  };
}

export function withDailyTaskTimeout(promise, timeoutMs = DEFAULT_DAILY_TASK_TIMEOUT_MS, label = 'Daily Task') {
  const ms = Math.max(50, Number(timeoutMs) || DEFAULT_DAILY_TASK_TIMEOUT_MS);
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const mins = Math.max(1, Math.round(ms / 60000));
      const err = new Error(`Quá thời gian chờ (${mins} phút): ${label}`);
      err.code = 'DAILY_TASK_TIMEOUT';
      reject(err);
    }, ms);
  });
  return Promise.race([Promise.resolve(promise), timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function createOvernightEvolverDailyTask(nowIso = new Date().toISOString()) {
  return {
    id: 'dt-overnight-evolver',
    title: '🌙 Overnight Evolver (Tự tiến hóa theo lịch)',
    prompt: 'Chạy vòng kiểm chứng & tự tiến hóa an toàn theo lịch Daily Task (mặc định tắt cho người dùng thường).',
    systemAction: 'overnight_evolver',
    enabled: false,
    scope: 'machines',
    startTime: '01:00',
    endTime: '05:30',
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    conditions: ['machines_idle'],
    run_condition: 'only_when_swarm_idle',
    report_time: '07:30',
    idleMinutes: 5,
    cooldownMin: 60,
    maxRunsPerDay: 12,
    timeoutMs: DEFAULT_DAILY_TASK_TIMEOUT_MS,
    mode: 'auto',
    targetNodeId: '',
    targetNodeIds: [],
    preferredNodeIds: [],
    hostNodeId: '',
    hostNodeName: '',
    projectId: '',
    projectName: '',
    projectPath: '',
    priority: 'low',
    lastRunAt: null,
    lastTriggerReason: '',
    lastJobId: null,
    lastStatus: 'idle',
    lastOutputPreview: '',
    runsToday: 0,
    runsDate: formatLocalDateKey(nowIso),
    totalRuns: 0,
    createdAt: nowIso,
    updatedAt: nowIso
  };
}

export const TUNLINK_SELF_EVOLVE_DAILY_TASK_ID = 'dt-tunlink-self-evolve-idle';

export function createTunLinkSelfEvolveIdleTask(nowIso = new Date().toISOString()) {
  return {
    id: TUNLINK_SELF_EVOLVE_DAILY_TASK_ID,
    title: '🧬 Tự tiến hóa TunLink toàn diện khi Swarm rảnh (Kiểm tra nút, bảo mật, code & UI)',
    prompt: [
      'Nhiệm vụ tự tiến hóa định kỳ toàn diện cho TunLink mỗi khi cụm Swarm rảnh ({{idle_nodes}}):',
      '1. Kiểm tra từng nút bấm UI, modal, route, API trên toàn bộ `public/*.js` (chú ý event delegation và các module JS tách rời, tránh xóa nhầm nút đang hoạt động), phát hiện nút chết/lỗi console.',
      '2. Rà soát bảo mật: kiểm tra `ownerSovereignty.requireOwnerSession` trên mọi endpoint nhạy cảm (`owner_dev_mode`, core/update/rollback), bảo vệ Layer 1 Frozen Kernel, chống rò rỉ secret, path traversal và leo thang đặc quyền.',
      '3. Tối ưu code, kiến trúc 3 tầng (`node scripts/check-boundaries.mjs --strict`), độ ổn định auto-update, rollback, recovery plan và auto-failover giữa các máy.',
      '4. Luật phân quyền Owner vs Contributor: CHỈ Chủ sở hữu TungStalker (`owner_dev_mode: true` + phiên Owner xác thực) mới có quyền sửa code core/bảo mật. Mọi contributor khác khi động tới core/bảo mật PHẢI gán lệnh cho AI của họ tổng hợp báo cáo (title, affectedFiles, securityImpact, patch, verification) gửi về `POST /api/evolution/contributor-proposals` để anh TungStalker review sau.',
      '5. Thực thi phân tán trên toàn bộ máy Swarm online; nếu máy nào tắt hoặc lỗi thì tự động failover sang máy khác làm tiếp, không dừng giữa chừng.',
      '6. Kiểm chứng thực tế bằng `node --check`, `node scripts/check-boundaries.mjs --strict`, và `node --test` liên quan; tổng hợp báo cáo rõ ràng các lỗi phát hiện & cải tiến đề xuất.'
    ].join('\n'),
    enabled: true,
    scope: 'machines',
    startTime: '00:00',
    endTime: '00:00',
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    conditions: ['machines_idle', 'schedule_interval'],
    idleMinutes: 5,
    intervalMin: 180,
    cooldownMin: 60,
    maxRunsPerDay: 6,
    timeoutMs: DEFAULT_DAILY_TASK_TIMEOUT_MS,
    mode: 'swarm',
    autoFailover: true,
    targetNodeId: '',
    targetNodeIds: [],
    preferredNodeIds: [],
    hostNodeId: '',
    hostNodeName: '',
    projectId: '',
    projectName: '',
    projectPath: '',
    priority: 'high',
    lastRunAt: null,
    lastTriggerReason: '',
    lastJobId: null,
    lastStatus: 'idle',
    lastOutputPreview: '',
    runsToday: 0,
    runsDate: formatLocalDateKey(nowIso),
    totalRuns: 0,
    createdAt: nowIso,
    updatedAt: nowIso
  };
}

export function ensureBuiltInDailyTasks(tasks = [], nowIso = new Date().toISOString(), { trashIds = null, includeSelfEvolveIdle = false } = {}) {
  const list = Array.isArray(tasks) ? tasks.slice() : [];
  const skipSet = trashIds instanceof Set ? trashIds : new Set(Array.isArray(trashIds) ? trashIds : []);
  let added = false;
  if (!list.some((t) => t && (t.id === 'dt-daily-model-catalog' || t.systemAction === 'refresh_model_catalog'))) {
    list.unshift(createModelCatalogDailyTask());
    added = true;
  }
  if (includeSelfEvolveIdle && !skipSet.has(TUNLINK_SELF_EVOLVE_DAILY_TASK_ID) && !list.some((t) => t && t.id === TUNLINK_SELF_EVOLVE_DAILY_TASK_ID)) {
    list.push(createTunLinkSelfEvolveIdleTask(nowIso));
    added = true;
  }
  if (!list.some((t) => t && (t.id === 'dt-overnight-evolver' || t.systemAction === 'overnight_evolver'))) {
    list.push(createOvernightEvolverDailyTask(nowIso));
    added = true;
  }
  return { tasks: list, added };
}

export function loadDailyTasks(storagePath = DAILY_TASKS_PATH) {
  const mgr = new DailyTaskManager({ storagePath });
  return mgr.state;
}

function createStarterTasks() {
  const now = new Date().toISOString();
  return [
    createModelCatalogDailyTask(),
    createOvernightEvolverDailyTask(now),
    {
      id: 'dt-starter-idle',
      title: 'Cập nhật phần mềm & bảo trì định kỳ trên máy',
      prompt: 'Kiểm tra tình trạng hệ thống, cập nhật phần mềm/gói cần thiết và dọn bộ nhớ tạm trên máy {{target_node}} (không ảnh hưởng dữ liệu người dùng), sau đó báo cáo ngắn gọn.',
      enabled: false,
      scope: 'machines',
      startTime: '08:00',
      endTime: '22:00',
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      conditions: ['machines_idle'],
      idleMinutes: 5,
      cooldownMin: 180,
      maxRunsPerDay: 2,
      mode: 'auto',
      targetNodeId: '',
      targetNodeIds: [],
      preferredNodeIds: [],
      hostNodeId: '',
      hostNodeName: '',
      projectId: '',
      projectName: '',
      projectPath: '',
      priority: 'normal',
      lastRunAt: null,
      lastTriggerReason: '',
      lastJobId: null,
      lastStatus: 'idle',
      lastOutputPreview: '',
      runsToday: 0,
      runsDate: formatLocalDateKey(),
      totalRuns: 0,
      createdAt: now,
      updatedAt: now
    },
    {
      id: 'dt-starter-worker',
      title: 'Phản hồi & điều phối yêu cầu từ Worker',
      prompt: 'Có yêu cầu mới từ worker ({{event_source}}): {{event_title}}. Hãy phân tích nội dung, phân bổ xử lý hoặc phản hồi hướng dẫn rõ ràng để workflow không bị tắc nghẽn.',
      enabled: false,
      scope: 'machines',
      startTime: '07:00',
      endTime: '23:30',
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      conditions: ['worker_request'],
      idleMinutes: 2,
      cooldownMin: 15,
      maxRunsPerDay: 20,
      mode: 'auto',
      targetNodeId: '',
      targetNodeIds: [],
      preferredNodeIds: [],
      hostNodeId: '',
      hostNodeName: '',
      projectId: '',
      projectName: '',
      projectPath: '',
      priority: 'high',
      lastRunAt: null,
      lastTriggerReason: '',
      lastJobId: null,
      lastStatus: 'idle',
      lastOutputPreview: '',
      runsToday: 0,
      runsDate: formatLocalDateKey(),
      totalRuns: 0,
      createdAt: now,
      updatedAt: now
    },
    {
      id: 'dt-starter-fix',
      title: 'Tiếp nhận & xử lý yêu cầu sửa lỗi từ bên ngoài',
      prompt: 'Nhận được yêu cầu sửa mới: {{event_title}}. Hãy xác định nguyên nhân gốc, đề xuất hoặc thực thi bản vá an toàn và liệt kê các bước kiểm chứng.',
      enabled: false,
      scope: 'machines',
      startTime: '00:00',
      endTime: '00:00',
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      conditions: ['external_fix'],
      idleMinutes: 1,
      cooldownMin: 10,
      maxRunsPerDay: 20,
      mode: 'swarm',
      targetNodeId: '',
      targetNodeIds: [],
      preferredNodeIds: [],
      hostNodeId: '',
      hostNodeName: '',
      projectId: '',
      projectName: '',
      projectPath: '',
      priority: 'high',
      lastRunAt: null,
      lastTriggerReason: '',
      lastJobId: null,
      lastStatus: 'idle',
      lastOutputPreview: '',
      runsToday: 0,
      runsDate: formatLocalDateKey(),
      totalRuns: 0,
      createdAt: now,
      updatedAt: now
    }
  ];
}

export class DailyTaskManager {
  constructor({
    storagePath = DAILY_TASKS_PATH,
    getConfig = () => ({}),
    getLinkedNodes = async () => [],
    swarm = null,
    matrix = null,
    aiPool = null,
    modelCatalog = null,
    selfEvolve = null,
    worklog = null,
    overnightDailyController = null,
    projectSelfHealer = null,
    projectHealQueue = null,
    swarmContinuousOrchestrator = null,
    onTaskFinished = null,
    nowProvider = () => new Date()
  } = {}) {
    this.storagePath = storagePath;
    this.getConfig = getConfig;
    this.getLinkedNodes = getLinkedNodes;
    this.swarm = swarm;
    this.matrix = matrix;
    this.aiPool = aiPool;
    this.modelCatalog = modelCatalog;
    this.selfEvolve = selfEvolve;
    this.worklog = worklog;
    this.getOvernightDailyController = typeof overnightDailyController === 'function'
      ? overnightDailyController
      : () => overnightDailyController || null;
    this.getProjectSelfHealer = typeof projectSelfHealer === 'function'
      ? projectSelfHealer
      : () => projectSelfHealer || null;
    this.getProjectHealQueue = typeof projectHealQueue === 'function'
      ? projectHealQueue
      : () => projectHealQueue || null;
    this.getSwarmContinuousOrchestrator = typeof swarmContinuousOrchestrator === 'function'
      ? swarmContinuousOrchestrator
      : () => swarmContinuousOrchestrator || null;
    this.onTaskFinished = typeof onTaskFinished === 'function' ? onTaskFinished : null;
    this.nowProvider = nowProvider;

    this.timer = null;
    this.tickInFlight = false;
    this.bootedAtMs = this._now().getTime();
    this.lastBusyAtMs = this.bootedAtMs;
    this.runningTaskIds = new Set();
    this.runningJobsByTask = new Map(); // taskId -> Set<jobId>
    this.jobToRun = new Map(); // jobId -> { taskId, runId }
    this.lastClusterStatus = {
      isClusterIdle: false,
      idleForMin: 0,
      idleNodeCount: 0,
      onlineNodeCount: 0,
      idleNodes: [],
      onlineNodes: [],
      busyNodeIds: new Set()
    };

    this.state = this.load();
  }

  _now() {
    const val = this.nowProvider();
    return val instanceof Date ? val : new Date(val);
  }

  defaultState() {
    return {
      settings: {
        schedulerEnabled: true,
        tickIntervalSec: 30,
        maxConcurrentDailyRuns: 1,
        idleGraceMin: 5
      },
      tasks: createStarterTasks(),
      trash: [],
      events: [],
      processedEventIds: [],
      runs: []
    };
  }

  load() {
    ensureDataDir();
    const dir = path.dirname(this.storagePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(this.storagePath)) {
      const def = this.defaultState();
      this._writeState(def);
      return def;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'));
      const def = this.defaultState();
      const rawTrash = Array.isArray(parsed.trash) ? parsed.trash : [];
      const trashIds = new Set(rawTrash.map((it) => it?.id).filter(Boolean));
      const tasks = Array.isArray(parsed.tasks) ? parsed.tasks.map((t) => this._sanitizeLoadedTask(t)) : def.tasks;
      // Ensure built-in tasks (model catalog refresh + self-evolve idle + overnight evolver) exist on upgraded installs
      const ensured = ensureBuiltInDailyTasks(tasks, this._now().toISOString(), { trashIds });
      tasks.length = 0;
      tasks.push(...ensured.tasks);
      const addedBuiltIn = ensured.added;
      const nowMs = this._now().getTime();
      const trash = [];
      let purgedExpired = false;
      for (const item of rawTrash.slice(0, 100)) {
        if (!item) continue;
        const deletedAt = item.deletedAt || new Date(nowMs).toISOString();
        const delMs = new Date(deletedAt).getTime() || nowMs;
        const expiresAt = item.expiresAt || new Date(delMs + TRASH_RETENTION_MS).toISOString();
        const expMs = new Date(expiresAt).getTime() || (delMs + TRASH_RETENTION_MS);
        if (expMs <= nowMs) {
          purgedExpired = true;
          continue;
        }
        const sanitized = this._sanitizeLoadedTask(item);
        trash.push({
          ...sanitized,
          enabled: false,
          wasEnabled: Boolean(item.wasEnabled),
          deletedAt,
          expiresAt
        });
      }
      const loaded = {
        settings: { ...def.settings, ...(parsed.settings || {}) },
        tasks,
        trash,
        events: Array.isArray(parsed.events) ? parsed.events.slice(0, 60) : [],
        processedEventIds: Array.isArray(parsed.processedEventIds) ? parsed.processedEventIds.slice(-300) : [],
        runs: Array.isArray(parsed.runs)
          ? parsed.runs.slice(0, 300).map((r) => {
              if (!r) return r;
              const isInterrupted = r.status === 'running';
              const finishedAt = isInterrupted ? (r.finishedAt || new Date().toISOString()) : (r.finishedAt || null);
              const startedAt = r.startedAt || finishedAt || new Date().toISOString();
              const summary = isInterrupted && r.summary === 'Đang gửi vào luồng xử lý AI...'
                ? 'Bị gián đoạn do khởi động lại máy chủ TunLink'
                : String(r.summary || '');
              const durationMs = Number(r.durationMs) || (startedAt && finishedAt
                ? Math.max(0, new Date(finishedAt).getTime() - new Date(startedAt).getTime())
                : 0);
              return {
                ...r,
                status: isInterrupted ? 'error' : (r.status || 'done'),
                startedAt,
                finishedAt,
                dateKey: r.dateKey || formatLocalDateKey(startedAt || new Date()),
                durationMs,
                summary,
                report: String(r.report || summary || '').slice(0, 4000),
                source: r.source || (r.triggerType === 'manual' ? 'manual' : 'auto')
              };
            })
          : []
      };
      if (addedBuiltIn || purgedExpired) this._writeState(loaded);
      return loaded;
    } catch {
      return this.defaultState();
    }
  }

  _sanitizeLoadedTask(raw) {
    const now = this._now().toISOString();
    const lastStatus = raw?.lastStatus === 'running' ? 'idle' : (raw?.lastStatus || 'idle');
    const projectId = String(raw?.projectId || '').trim();
    const hostNodeId = String(raw?.hostNodeId || '').trim();
    const scope = projectId ? 'project' : 'machines';
    const targetNodeIds = scope === 'project'
      ? []
      : normalizeNodeIdList(raw?.targetNodeIds, raw?.targetNodeId);
    const preferredNodeIds = normalizeNodeIdList(raw?.preferredNodeIds);

    return {
      id: String(raw?.id || `dt-${crypto.randomBytes(4).toString('hex')}`),
      title: String(raw?.title || 'Daily Task').trim().slice(0, 140),
      prompt: String(raw?.prompt || '').trim().slice(0, 6000),
      systemAction: String(raw?.systemAction || '').trim(),
      continuous: Boolean(raw?.continuous),
      continuous24x7: Boolean(raw?.continuous24x7),
      autoPublish: Boolean(raw?.autoPublish),
      enabled: Boolean(raw?.enabled),
      scope,
      startTime: parseTimeToMinutes(raw?.startTime) !== null ? String(raw.startTime).trim() : '08:00',
      endTime: parseTimeToMinutes(raw?.endTime) !== null ? String(raw.endTime).trim() : '22:00',
      daysOfWeek: normalizeDaysOfWeek(raw?.daysOfWeek),
      conditions: normalizeConditionList(raw?.conditions),
      run_condition: raw?.run_condition === 'always_at_time' ? 'always_at_time' : (raw?.run_condition === 'only_when_swarm_idle' ? 'only_when_swarm_idle' : undefined),
      report_time: parseTimeToMinutes(raw?.report_time) !== null ? String(raw.report_time).trim() : undefined,
      timeoutMs: Number(raw?.timeoutMs) > 0 ? Math.max(10_000, Number(raw.timeoutMs)) : DEFAULT_DAILY_TASK_TIMEOUT_MS,
      idleMinutes: Math.max(1, Math.min(240, Number(raw?.idleMinutes) || 5)),
      cooldownMin: raw?.continuous24x7 ? Math.max(0, Math.min(1440, Number(raw?.cooldownMin ?? 0) || 0)) : Math.max(1, Math.min(1440, Number(raw?.cooldownMin) || 60)),
      maxRunsPerDay: Math.max(0, Math.min(200, Number(raw?.maxRunsPerDay ?? 6))),
      mode: ['auto', 'swarm', 'direct'].includes(raw?.mode) ? raw.mode : 'auto',
      targetNodeId: targetNodeIds[0] || '',
      targetNodeIds,
      preferredNodeIds,
      hostNodeId: scope === 'project' ? hostNodeId : '',
      hostNodeName: scope === 'project' ? String(raw?.hostNodeName || '').trim() : '',
      projectId,
      projectName: scope === 'project' ? String(raw?.projectName || '').trim() : '',
      projectPath: scope === 'project' ? String(raw?.projectPath || '').trim() : '',
      priority: ['high', 'normal', 'low'].includes(raw?.priority) ? raw.priority : 'normal',
      lastRunAt: raw?.lastRunAt || null,
      lastTriggerReason: String(raw?.lastTriggerReason || ''),
      lastJobId: raw?.lastJobId || null,
      lastStatus,
      lastOutputPreview: String(raw?.lastOutputPreview || '').slice(0, 400),
      runsToday: Number(raw?.runsToday) || 0,
      runsDate: String(raw?.runsDate || formatLocalDateKey(this._now())),
      totalRuns: Number(raw?.totalRuns) || 0,
      createdAt: raw?.createdAt || now,
      updatedAt: raw?.updatedAt || now
    };
  }

  _writeState(stateObj) {
    atomicWriteFileSync(this.storagePath, JSON.stringify(stateObj, null, 2), 'utf8');
  }

  save() {
    this.state.trash = (this.state.trash || []).slice(0, 100);
    this.state.events = (this.state.events || []).slice(0, 60);
    this.state.processedEventIds = (this.state.processedEventIds || []).slice(-300);
    this.state.runs = (this.state.runs || []).slice(0, 300);
    this._writeState(this.state);
  }

  purgeExpiredTrash(now = this._now()) {
    const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
    const current = Array.isArray(this.state.trash) ? this.state.trash : [];
    const kept = current.filter((item) => {
      if (!item) return false;
      const expMs = new Date(item.expiresAt || 0).getTime();
      return expMs > nowMs;
    });
    const removed = current.length - kept.length;
    if (removed > 0) {
      this.state.trash = kept;
      this.save();
    }
    return removed;
  }

  start() {
    this.stop();
    const intervalMs = Math.max(10, Math.min(300, Number(this.state.settings.tickIntervalSec) || 30)) * 1000;
    this.timer = setInterval(() => {
      this.tick().catch(() => {});
    }, intervalMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  updateSettings(patch = {}) {
    const s = this.state.settings;
    let restartTimer = false;
    if (typeof patch.schedulerEnabled === 'boolean') s.schedulerEnabled = patch.schedulerEnabled;
    if (patch.tickIntervalSec !== undefined) {
      const sec = Math.max(10, Math.min(300, Math.round(Number(patch.tickIntervalSec) || 30)));
      if (sec !== s.tickIntervalSec) restartTimer = true;
      s.tickIntervalSec = sec;
    }
    if (patch.maxConcurrentDailyRuns !== undefined) {
      s.maxConcurrentDailyRuns = Math.max(1, Math.min(4, Math.round(Number(patch.maxConcurrentDailyRuns) || 1)));
    }
    if (patch.idleGraceMin !== undefined) {
      s.idleGraceMin = Math.max(1, Math.min(180, Math.round(Number(patch.idleGraceMin) || 5)));
    }
    this.save();
    if (restartTimer && this.timer) this.start();
    return this.getPublicState();
  }

  saveTask(payload = {}) {
    const title = String(payload.title || '').trim().slice(0, 140);
    const prompt = String(payload.prompt || '').trim().slice(0, 6000);
    if (!title) throw new Error('Vui lòng nhập tên Daily Task.');
    if (!prompt) throw new Error('Vui lòng nhập nội dung prompt cho Daily Task.');

    const startTime = String(payload.startTime ?? '08:00').trim();
    const endTime = String(payload.endTime ?? '22:00').trim();
    if (parseTimeToMinutes(startTime) === null || parseTimeToMinutes(endTime) === null) {
      throw new Error('Khung giờ hoạt động phải theo định dạng HH:MM (ví dụ 08:00 đến 22:00).');
    }

    const nowIso = this._now().toISOString();
    const existing = payload.id ? this.state.tasks.find((t) => t.id === payload.id) : null;

    // Resolve scope cleanly: Project scope vs Machine-ticked scope
    const incomingScope = payload.scope === 'project' || payload.scope === 'machines' ? payload.scope : null;
    const rawProjectId = String(payload.projectId !== undefined ? payload.projectId : (existing?.projectId || '')).trim();
    const isProject = incomingScope === 'machines' ? false : Boolean(rawProjectId);
    const scope = isProject ? 'project' : 'machines';

    const projectId = isProject ? rawProjectId : '';
    const hostNodeId = isProject ? String(payload.hostNodeId !== undefined ? payload.hostNodeId : (existing?.hostNodeId || '')).trim() : '';
    const hostNodeName = isProject ? String(payload.hostNodeName !== undefined ? payload.hostNodeName : (existing?.hostNodeName || '')).trim() : '';
    const projectName = isProject ? String(payload.projectName !== undefined ? payload.projectName : (existing?.projectName || '')).trim() : '';
    const projectPath = isProject ? String(payload.projectPath !== undefined ? payload.projectPath : (existing?.projectPath || '')).trim() : '';

    let targetNodeIds = [];
    if (!isProject) {
      if (Array.isArray(payload.targetNodeIds)) {
        targetNodeIds = normalizeNodeIdList(payload.targetNodeIds);
      } else if (payload.targetNodeId !== undefined) {
        targetNodeIds = normalizeNodeIdList([], payload.targetNodeId);
      } else if (existing) {
        targetNodeIds = normalizeNodeIdList(existing.targetNodeIds, existing.targetNodeId);
      }
    }
    const preferredNodeIds = Array.isArray(payload.preferredNodeIds)
      ? normalizeNodeIdList(payload.preferredNodeIds)
      : (existing ? normalizeNodeIdList(existing.preferredNodeIds) : []);

    if (existing) {
      existing.title = title;
      existing.prompt = prompt;
      if (typeof payload.enabled === 'boolean') existing.enabled = payload.enabled;
      existing.scope = scope;
      existing.startTime = startTime;
      existing.endTime = endTime;
      existing.daysOfWeek = normalizeDaysOfWeek(payload.daysOfWeek ?? existing.daysOfWeek);
      existing.conditions = normalizeConditionList(payload.conditions ?? existing.conditions);
      if (payload.run_condition === 'always_at_time' || payload.run_condition === 'only_when_swarm_idle') {
        existing.run_condition = payload.run_condition;
      }
      if (parseTimeToMinutes(payload.report_time) !== null) {
        existing.report_time = String(payload.report_time).trim();
      }
      existing.idleMinutes = Math.max(1, Math.min(240, Math.round(Number(payload.idleMinutes ?? existing.idleMinutes) || 5)));
      const next24x7 = payload.continuous24x7 !== undefined ? Boolean(payload.continuous24x7) : Boolean(existing.continuous24x7);
      existing.cooldownMin = next24x7
        ? Math.max(0, Math.min(1440, Math.round(Number(payload.cooldownMin ?? existing.cooldownMin ?? 0) || 0)))
        : Math.max(1, Math.min(1440, Math.round(Number(payload.cooldownMin ?? existing.cooldownMin) || 60)));
      existing.maxRunsPerDay = Math.max(0, Math.min(200, Math.round(Number(payload.maxRunsPerDay ?? existing.maxRunsPerDay))));
      existing.mode = ['auto', 'swarm', 'direct'].includes(payload.mode) ? payload.mode : existing.mode;
      if (typeof payload.autoFailover === 'boolean') existing.autoFailover = payload.autoFailover;
      existing.targetNodeIds = targetNodeIds;
      existing.targetNodeId = targetNodeIds[0] || '';
      existing.preferredNodeIds = preferredNodeIds;
      if (payload.systemAction !== undefined) {
        const nextAct = String(payload.systemAction || '').trim();
        existing.systemAction = (nextAct === 'project_self_heal' && !isProject) ? '' : nextAct;
      } else if (existing.systemAction === 'project_self_heal' && !isProject) {
        existing.systemAction = '';
      }
      if (payload.continuous !== undefined) existing.continuous = Boolean(payload.continuous);
      if (payload.continuous24x7 !== undefined) existing.continuous24x7 = Boolean(payload.continuous24x7);
      if (payload.autoPublish !== undefined) existing.autoPublish = Boolean(payload.autoPublish);
      existing.hostNodeId = hostNodeId;
      existing.hostNodeName = hostNodeName;
      existing.projectId = projectId;
      existing.projectName = projectName;
      existing.projectPath = projectPath;
      existing.priority = ['high', 'normal', 'low'].includes(payload.priority) ? payload.priority : existing.priority;
      existing.updatedAt = nowIso;
      this.save();
      if (existing.id === 'dt-overnight-evolver' || existing.systemAction === 'overnight_evolver') {
        try {
          this.getOvernightDailyController()?.updateConfig?.({
            enabled: existing.enabled,
            schedule: { days_of_week: existing.daysOfWeek, start_time: existing.startTime, end_time: existing.endTime },
            preferred_node_ids: existing.preferredNodeIds,
            ...(existing.run_condition ? { run_condition: existing.run_condition } : {}),
            ...(existing.report_time ? { report_time: existing.report_time } : {})
          });
        } catch {}
      }
      return existing;
    }

    const requestedAction = String(payload.systemAction || '').trim();
    const is24x7 = Boolean(payload.continuous24x7 || requestedAction === 'swarm_continuous_evolve');
    const created = {
      id: `dt-${crypto.randomBytes(4).toString('hex')}`,
      title,
      prompt,
      systemAction: requestedAction === 'project_self_heal' ? (isProject ? 'project_self_heal' : '') : requestedAction,
      continuous: Boolean(payload.continuous || is24x7),
      continuous24x7: is24x7,
      autoPublish: Boolean(payload.autoPublish),
      enabled: payload.enabled !== false,
      scope,
      startTime,
      endTime,
      daysOfWeek: normalizeDaysOfWeek(payload.daysOfWeek),
      conditions: normalizeConditionList(payload.conditions),
      idleMinutes: Math.max(1, Math.min(240, Math.round(Number(payload.idleMinutes) || this.state.settings.idleGraceMin || 5))),
      cooldownMin: is24x7 ? Math.max(0, Math.min(1440, Math.round(Number(payload.cooldownMin ?? 0) || 0))) : Math.max(1, Math.min(1440, Math.round(Number(payload.cooldownMin) || 60))),
      maxRunsPerDay: Math.max(0, Math.min(200, Math.round(Number(payload.maxRunsPerDay ?? 6)))),
      mode: ['auto', 'swarm', 'direct'].includes(payload.mode) ? payload.mode : 'auto',
      autoFailover: payload.autoFailover !== false,
      targetNodeIds,
      targetNodeId: targetNodeIds[0] || '',
      preferredNodeIds,
      hostNodeId,
      hostNodeName,
      projectId,
      projectName,
      projectPath,
      priority: ['high', 'normal', 'low'].includes(payload.priority) ? payload.priority : 'normal',
      lastRunAt: null,
      lastTriggerReason: '',
      lastJobId: null,
      lastStatus: 'idle',
      lastOutputPreview: '',
      runsToday: 0,
      runsDate: formatLocalDateKey(this._now()),
      totalRuns: 0,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    this.state.tasks.unshift(created);
    this.save();
    return created;
  }

  setTaskMachines(id, targetNodeIds = []) {
    const task = this.state.tasks.find((t) => t.id === id);
    if (!task) throw new Error('Không tìm thấy Daily Task.');
    const cleaned = normalizeNodeIdList(targetNodeIds);
    task.scope = 'machines';
    task.projectId = '';
    task.hostNodeId = '';
    task.hostNodeName = '';
    task.projectName = '';
    task.projectPath = '';
    task.targetNodeIds = cleaned;
    task.targetNodeId = cleaned[0] || '';
    task.updatedAt = this._now().toISOString();
    this.save();
    return task;
  }

  setTaskPreferredNodes(id, preferredNodeIds = []) {
    const task = this.state.tasks.find((t) => t.id === id);
    if (!task) throw new Error('Không tìm thấy Daily Task.');
    task.preferredNodeIds = normalizeNodeIdList(preferredNodeIds);
    task.updatedAt = this._now().toISOString();
    this.save();
    if (task.id === 'dt-overnight-evolver' || task.systemAction === 'overnight_evolver') {
      try {
        this.getOvernightDailyController()?.updateConfig?.({
          preferred_node_ids: task.preferredNodeIds
        });
      } catch {}
    }
    return task;
  }

  syncOvernightTaskConfig(cfg = {}) {
    const task = this.state.tasks.find((t) => t.id === 'dt-overnight-evolver' || t.systemAction === 'overnight_evolver');
    if (!task) return null;
    if (typeof cfg.enabled === 'boolean') task.enabled = cfg.enabled;
    if (cfg.schedule && typeof cfg.schedule === 'object') {
      if (Array.isArray(cfg.schedule.days_of_week)) task.daysOfWeek = normalizeDaysOfWeek(cfg.schedule.days_of_week);
      if (parseTimeToMinutes(cfg.schedule.start_time) !== null) task.startTime = cfg.schedule.start_time;
      if (parseTimeToMinutes(cfg.schedule.end_time) !== null) task.endTime = cfg.schedule.end_time;
    }
    if (Array.isArray(cfg.preferred_node_ids)) {
      task.preferredNodeIds = normalizeNodeIdList(cfg.preferred_node_ids);
    }
    if (cfg.run_condition === 'always_at_time') task.conditions = ['schedule_interval'];
    else if (cfg.run_condition === 'only_when_swarm_idle') task.conditions = ['machines_idle'];
    task.updatedAt = this._now().toISOString();
    this.save();
    return task;
  }

  toggleTask(id, enabled) {
    const task = this.state.tasks.find((t) => t.id === id);
    if (!task) throw new Error('Không tìm thấy Daily Task.');
    task.enabled = typeof enabled === 'boolean' ? enabled : !task.enabled;
    task.updatedAt = this._now().toISOString();
    this.save();
    if (task.id === 'dt-overnight-evolver' || task.systemAction === 'overnight_evolver') {
      try { this.getOvernightDailyController()?.updateConfig?.({ enabled: task.enabled }); } catch {}
    }
    return task;
  }

  deleteTask(id) {
    const idx = this.state.tasks.findIndex((t) => t.id === id);
    if (idx === -1) throw new Error('Không tìm thấy Daily Task.');
    const [removed] = this.state.tasks.splice(idx, 1);
    this.runningTaskIds.delete(id);
    this.runningJobsByTask.delete(id);
    const now = this._now();
    const trashed = {
      ...removed,
      wasEnabled: Boolean(removed.enabled),
      enabled: false,
      lastStatus: removed.lastStatus === 'running' ? 'idle' : removed.lastStatus,
      deletedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + TRASH_RETENTION_MS).toISOString(),
      updatedAt: now.toISOString()
    };
    if (!Array.isArray(this.state.trash)) this.state.trash = [];
    this.state.trash = this.state.trash.filter((t) => t.id !== trashed.id);
    this.state.trash.unshift(trashed);
    this.save();
    return trashed;
  }

  restoreTask(id) {
    if (!Array.isArray(this.state.trash)) this.state.trash = [];
    const idx = this.state.trash.findIndex((t) => t.id === id);
    if (idx === -1) throw new Error('Không tìm thấy Daily Task trong Thùng rác.');
    const [item] = this.state.trash.splice(idx, 1);
    const restored = { ...item };
    const wasEnabled = Boolean(restored.wasEnabled);
    delete restored.deletedAt;
    delete restored.expiresAt;
    delete restored.wasEnabled;
    restored.enabled = wasEnabled;
    restored.updatedAt = this._now().toISOString();
    this.state.tasks = this.state.tasks.filter((t) => t.id !== restored.id);
    this.state.tasks.unshift(restored);
    this.save();
    return restored;
  }

  purgeTrashTask(id = '') {
    if (!Array.isArray(this.state.trash)) this.state.trash = [];
    const wantedId = String(id || '').trim();
    const before = this.state.trash.length;
    if (!wantedId) {
      this.state.trash = [];
    } else {
      this.state.trash = this.state.trash.filter((t) => t.id !== wantedId);
    }
    const removedCount = before - this.state.trash.length;
    if (removedCount > 0) this.save();
    return removedCount;
  }

  reportEvent({
    kind = 'external_fix',
    source = 'external',
    title = '',
    detail = '',
    nodeId = '',
    metadata = null
  } = {}) {
    const normalizedKind = kind === 'worker_request' ? 'worker_request' : 'external_fix';
    const cleanTitle = String(title || detail || 'Yêu cầu mới').replace(/\s+/g, ' ').trim().slice(0, 180);
    const cleanDetail = String(detail || '').trim().slice(0, 1500);
    const ev = {
      id: `evt-${crypto.randomBytes(4).toString('hex')}`,
      kind: normalizedKind,
      source: String(source || (normalizedKind === 'worker_request' ? 'worker' : 'external')).trim().slice(0, 80),
      title: cleanTitle,
      detail: cleanDetail,
      nodeId: String(nodeId || '').trim(),
      metadata,
      handledByTaskIds: [],
      createdAt: this._now().toISOString()
    };
    this.state.events.unshift(ev);
    this.save();
    return ev;
  }

  _collectPendingSignals() {
    const processed = new Set(this.state.processedEventIds || []);
    const signals = [];

    for (const ev of this.state.events || []) {
      if (!processed.has(ev.id)) {
        signals.push(ev);
      }
    }

    if (this.swarm && typeof this.swarm.getBusMessages === 'function') {
      const busMsgs = this.swarm.getBusMessages(25) || [];
      for (const m of busMsgs) {
        const ts = new Date(m.createdAt || 0).getTime();
        if (ts && ts < this.bootedAtMs - 1000) continue;
        const classified = classifyBusMessage(m);
        if (classified && !processed.has(classified.id)) {
          signals.push(classified);
        }
      }
    }

    const evolveInst = typeof this.selfEvolve === 'function' ? this.selfEvolve() : this.selfEvolve;
    if (evolveInst && typeof evolveInst.getPublicState === 'function') {
      const evo = evolveInst.getPublicState();
      for (const iss of evo?.issues || []) {
        if (iss.status !== 'open') continue;
        const ts = new Date(iss.lastSeenAt || iss.createdAt || 0).getTime();
        if (ts && ts < this.bootedAtMs - 1000) continue;
        const sigId = `iss-ext-${iss.id}-${iss.count || 1}`;
        if (!processed.has(sigId)) {
          signals.push({
            id: sigId,
            kind: 'external_fix',
            source: iss.source || 'self-evolve',
            title: iss.title || 'Yêu cầu sửa lỗi mới',
            detail: [iss.detail, iss.fileHint ? `File liên quan: ${iss.fileHint}` : ''].filter(Boolean).join('\n').slice(0, 1200),
            createdAt: iss.lastSeenAt || iss.createdAt || this._now().toISOString()
          });
        }
      }
    }

    return signals;
  }

  _markSignalProcessed(signalId, taskId) {
    if (!signalId) return;
    if (!this.state.processedEventIds.includes(signalId)) {
      this.state.processedEventIds.push(signalId);
    }
    const stored = (this.state.events || []).find((e) => e.id === signalId);
    if (stored) {
      if (!Array.isArray(stored.handledByTaskIds)) stored.handledByTaskIds = [];
      if (!stored.handledByTaskIds.includes(taskId)) stored.handledByTaskIds.push(taskId);
    }
  }

  _resetDailyCountIfNeeded(task, now) {
    const todayKey = formatLocalDateKey(now);
    if (task.runsDate !== todayKey) {
      task.runsDate = todayKey;
      task.runsToday = 0;
    }
  }

  _isOnCooldown(task, now) {
    if (!task.lastRunAt) return false;
    if (task.continuous24x7 || task.systemAction === 'swarm_continuous_evolve') return false;
    const lastMs = new Date(task.lastRunAt).getTime();
    if (!Number.isFinite(lastMs)) return false;
    const cooldownMs = Math.max(1, Number(task.cooldownMin) || 60) * 60 * 1000;
    return now.getTime() - lastMs < cooldownMs;
  }

  _syncStaleRunningTasks() {
    const nowMs = this._now().getTime();
    let dirty = false;
    for (const task of this.state.tasks) {
      if (task.lastStatus !== 'running') continue;
      const timeoutMs = Math.max(10_000, Number(task.timeoutMs) || Number(this.state.settings.defaultTimeoutMs) || DEFAULT_DAILY_TASK_TIMEOUT_MS);
      const tracked = this.runningJobsByTask.get(task.id);
      if (tracked && tracked.size > 0 && this.swarm && typeof this.swarm.getJob === 'function') {
        for (const jid of [...tracked]) {
          const job = this.swarm.getJob(jid);
          if (job && (job.status === 'done' || job.status === 'error')) {
            this.onSwarmJobFinished(job);
          }
        }
      } else {
        const job = (task.lastJobId && this.swarm && typeof this.swarm.getJob === 'function')
          ? this.swarm.getJob(task.lastJobId)
          : null;
        if (job && (job.status === 'done' || job.status === 'error')) {
          this.onSwarmJobFinished(job);
        } else {
          const lastMs = new Date(task.lastRunAt || 0).getTime();
          if (!lastMs || nowMs - lastMs > timeoutMs) {
            const mins = Math.max(1, Math.round(timeoutMs / 60000));
            task.lastStatus = 'error';
            task.lastOutputPreview = `Quá thời gian chờ (timeout ${mins} phút)`;
            this.runningTaskIds.delete(task.id);
            this.runningJobsByTask.delete(task.id);
            dirty = true;
          }
        }
      }
    }
    for (const run of this.state.runs || []) {
      if (!run || run.status !== 'running') continue;
      const startedMs = new Date(run.startedAt || 0).getTime();
      const timeoutMs = Math.max(10_000, Number(this.state.settings.defaultTimeoutMs) || DEFAULT_DAILY_TASK_TIMEOUT_MS);
      if (startedMs && nowMs - startedMs > timeoutMs) {
        const mins = Math.max(1, Math.round(timeoutMs / 60000));
        run.status = 'error';
        run.finishedAt = new Date(nowMs).toISOString();
        run.durationMs = Math.max(0, nowMs - startedMs);
        run.summary = `Quá thời gian chờ (timeout ${mins} phút)`;
        run.report = run.summary;
        dirty = true;
      }
    }
    if (dirty) this.save();
  }

  async _computeClusterStatus() {
    const nowMs = this._now().getTime();
    if (this.swarm && typeof this.swarm.reapStaleJobs === 'function') {
      try { this.swarm.reapStaleJobs(20 * 60 * 1000, { inactivityMs: 10 * 60 * 1000 }); } catch {}
    }
    const nodes = await Promise.resolve(this.getLinkedNodes()).catch(() => []);
    const liveMatrix = this.matrix && typeof this.matrix.getSnapshot === 'function'
      ? this.matrix.getSnapshot(nodes, this.aiPool?.getPublicState?.() || null)
      : { activeCount: 0, nodes: [] };
    const jobs = this.swarm && typeof this.swarm.getJobs === 'function' ? this.swarm.getJobs(15) : [];
    const activeJobs = jobs.filter((j) => {
      if (!j || !['running', 'planning', 'reviewing', 'syncing', 'verifying'].includes(j.status)) return false;
      if (typeof this.swarm?.isJobActiveInMemory === 'function') {
        return this.swarm.isJobActiveInMemory(j.id);
      }
      const ageMs = nowMs - new Date(j.startedAt || 0).getTime();
      return !Number.isFinite(ageMs) || ageMs < 20 * 60 * 1000;
    });
    const busy = activeJobs.length > 0 || (liveMatrix.activeCount || 0) > 0;

    if (busy) {
      this.lastBusyAtMs = nowMs;
    } else {
      for (const j of jobs) {
        const finishMs = new Date(j.finishedAt || j.startedAt || 0).getTime();
        if (Number.isFinite(finishMs) && finishMs > this.lastBusyAtMs && finishMs <= nowMs) {
          this.lastBusyAtMs = finishMs;
        }
      }
    }

    const onlineNodes = (nodes || []).filter((n) => n && n.online);
    const busyNodeIds = new Set(
      (liveMatrix.nodes || [])
        .filter((n) => n.state === 'running')
        .map((n) => n.nodeId)
    );
    const idleNodes = onlineNodes.filter((n) => !busyNodeIds.has(n.nodeId));
    const idleForMs = busy ? 0 : Math.max(0, nowMs - this.lastBusyAtMs);

    this.lastClusterStatus = {
      isClusterIdle: !busy && idleNodes.length > 0,
      idleForMs,
      idleForMin: Number((idleForMs / 60000).toFixed(1)),
      idleNodeCount: idleNodes.length,
      onlineNodeCount: onlineNodes.length,
      idleNodes: idleNodes.map((n) => ({ nodeId: n.nodeId, nodeName: n.nodeName, platform: n.platform })),
      onlineNodes,
      busyNodeIds
    };
    return this.lastClusterStatus;
  }

  _resolveProjectInfo(task, nodes = []) {
    if (!task?.projectId) return null;
    const host = (nodes || []).find((n) => n.nodeId === task.hostNodeId) || null;
    const proj = host?.projects?.find((p) => p.id === task.projectId) || null;
    return {
      hostNodeId: task.hostNodeId || host?.nodeId || '',
      hostNodeName: host?.nodeName || task.hostNodeName || task.hostNodeId || '',
      id: task.projectId,
      name: proj?.name || task.projectName || task.projectId,
      path: proj?.path || task.projectPath || ''
    };
  }

  _getHealthyAiFailoverNodes(cluster, { excludeNodeIds = [], onlyIdle = false } = {}) {
    const exclude = excludeNodeIds instanceof Set ? excludeNodeIds : new Set(Array.isArray(excludeNodeIds) ? excludeNodeIds : []);
    const online = Array.isArray(cluster?.onlineNodes) ? cluster.onlineNodes : [];
    const busySet = cluster?.busyNodeIds || new Set();
    const candidates = online.filter((n) => {
      if (!n || !n.nodeId || n.online === false) return false;
      if (exclude.has(n.nodeId)) return false;
      if (String(n.platform || '').toLowerCase() === 'android' || String(n.deviceType || '').toLowerCase() === 'mobile') return false;
      if (onlyIdle && busySet.has(n.nodeId)) return false;
      return true;
    });
    candidates.sort((a, b) => scoreNodeForDailyOrchestration(b).score - scoreNodeForDailyOrchestration(a).score);
    return candidates;
  }

  _resolveMachineTargets(task, cluster, { onlyIdle = false, fallbackActiveNodeId = '' } = {}) {
    const online = cluster?.onlineNodes || [];
    const busySet = cluster?.busyNodeIds || new Set();
    const tickedIds = normalizeNodeIdList(task?.targetNodeIds, task?.targetNodeId);
    const prefIds = normalizeNodeIdList(task?.preferredNodeIds);
    const allowFailover = task?.autoFailover !== false;

    if (tickedIds.length > 0) {
      const matched = online.filter((n) => tickedIds.includes(n.nodeId));
      const available = onlyIdle ? matched.filter((n) => !busySet.has(n.nodeId)) : matched;
      if (available.length > 0) {
        return orderNodesByPreference(available, prefIds.length > 0 ? prefIds : tickedIds);
      }
      if (allowFailover) {
        const failoverIdle = orderNodesByPreference(
          this._getHealthyAiFailoverNodes(cluster, { excludeNodeIds: tickedIds, onlyIdle: true }),
          prefIds
        );
        if (failoverIdle.length > 0) return [failoverIdle[0]];
        const failoverAny = orderNodesByPreference(
          this._getHealthyAiFailoverNodes(cluster, { excludeNodeIds: tickedIds, onlyIdle: false }),
          prefIds
        );
        if (failoverAny.length > 0) return [failoverAny[0]];
      }
      return [];
    }

    if (prefIds.length > 0) {
      const prefMatched = orderNodesByPreference(
        online.filter((n) => prefIds.includes(n.nodeId)),
        prefIds
      );
      const prefAvailable = onlyIdle ? prefMatched.filter((n) => !busySet.has(n.nodeId)) : prefMatched;
      if (prefAvailable.length > 0) {
        return task?.mode === 'swarm' ? prefAvailable : [prefAvailable[0]];
      }
      if (allowFailover) {
        const failoverIdle = this._getHealthyAiFailoverNodes(cluster, { excludeNodeIds: prefIds, onlyIdle: true });
        if (failoverIdle.length > 0) return [failoverIdle[0]];
        const failoverAny = this._getHealthyAiFailoverNodes(cluster, { excludeNodeIds: prefIds, onlyIdle: false });
        if (failoverAny.length > 0) return [failoverAny[0]];
      }
      return [];
    }

    // No specific machines ticked -> use active selected machine if provided, else config leadAi node, else healthiest AI failover node / null (auto)
    const cfg = this.getConfig() || {};
    const preferredId = String(fallbackActiveNodeId || (cfg.leadAi?.nodeId && cfg.leadAi.nodeId !== '__auto__' ? cfg.leadAi.nodeId : '')).trim();
    if (preferredId) {
      const found = online.find((n) => n.nodeId === preferredId);
      if (found) {
        if (onlyIdle && busySet.has(found.nodeId)) {
          if (allowFailover) {
            const alt = this._getHealthyAiFailoverNodes(cluster, { excludeNodeIds: [preferredId], onlyIdle: true });
            return alt.length > 0 ? [alt[0]] : [];
          }
          return [];
        }
        return [found];
      }
      if (allowFailover) {
        const alt = this._getHealthyAiFailoverNodes(cluster, { excludeNodeIds: [preferredId], onlyIdle });
        if (alt.length > 0) return [alt[0]];
      }
    }
    return [null]; // null means let Swarm auto-select best idle node
  }

  async _dispatchSingleRun(task, {
    triggerType = 'manual',
    triggerDetail = '',
    event = null,
    idleNodes = [],
    targetNode = null,
    projectInfo = null,
    cluster = null
  } = {}) {
    const now = this._now();
    const meta = CONDITION_META[triggerType];
    const triggerLabel = triggerType === 'manual' ? '▶️ Chạy thủ công' : (meta ? `${meta.icon} ${meta.label}` : triggerType);
    const cfg = this.getConfig() || {};
    const isProject = Boolean(task.projectId);
    const allowFailover = task.autoFailover !== false;

    const runId = `drun-${crypto.randomBytes(4).toString('hex')}`;
    const failoverChain = [];
    const triedNodeIds = new Set();
    const prefIds = normalizeNodeIdList(task?.preferredNodeIds);
    const liveCluster = cluster || this.lastClusterStatus;
    const preferredProjectNode = (isProject && prefIds.length > 0)
      ? orderNodesByPreference((liveCluster?.onlineNodes || []).filter((n) => n && n.online !== false && prefIds.includes(n.nodeId)), prefIds)[0] || null
      : null;

    const candidateQueue = [{ node: targetNode, autoFallback: false }];
    if (allowFailover && !isProject) {
      const initialExcl = targetNode?.nodeId ? [targetNode.nodeId] : [];
      const orderedAlts = orderNodesByPreference(
        this._getHealthyAiFailoverNodes(liveCluster, { excludeNodeIds: initialExcl }),
        prefIds
      );
      for (const alt of orderedAlts) {
        candidateQueue.push({ node: alt, autoFallback: false });
      }
      if (targetNode?.nodeId) {
        candidateQueue.push({ node: null, autoFallback: true });
      }
    }

    const runEntry = {
      id: runId,
      taskId: task.id,
      taskTitle: task.title,
      scope: isProject ? 'project' : 'machines',
      projectName: isProject ? (projectInfo?.name || task.projectName || task.projectId) : '',
      targetNodeId: targetNode?.nodeId || (isProject ? task.hostNodeId : ''),
      targetNodeName: targetNode?.nodeName || (isProject ? (projectInfo?.hostNodeName || '') : 'Tự động'),
      preferredNodeIds: prefIds,
      preferredNodeId: preferredProjectNode?.nodeId || (prefIds.includes(targetNode?.nodeId) ? targetNode.nodeId : ''),
      preferredNodeName: preferredProjectNode?.nodeName || (prefIds.includes(targetNode?.nodeId) ? (targetNode.nodeName || targetNode.nodeId) : ''),
      triggerType,
      triggerLabel,
      triggerDetail: String(triggerDetail || event?.title || '').slice(0, 220),
      failoverChain,
      jobId: null,
      status: 'running',
      dateKey: formatLocalDateKey(now),
      startedAt: now.toISOString(),
      finishedAt: null,
      durationMs: 0,
      summary: 'Đang gửi vào luồng xử lý AI...',
      report: '',
      source: triggerType === 'manual' ? 'manual' : 'auto'
    };

    this.state.runs.unshift(runEntry);
    let lastErr = null;
    let prevFailedNode = null;

    for (let idx = 0; idx < candidateQueue.length; idx += 1) {
      const { node: candidate } = candidateQueue[idx];
      const candKey = candidate?.nodeId || '__auto__';
      if (triedNodeIds.has(candKey)) continue;
      triedNodeIds.add(candKey);

      if (prevFailedNode) {
        failoverChain.push({
          fromNodeId: prevFailedNode.nodeId || '__auto__',
          fromNodeName: prevFailedNode.nodeName || 'Tự động',
          toNodeId: candidate?.nodeId || '__auto__',
          toNodeName: candidate?.nodeName || 'Tự động',
          error: String(lastErr?.message || lastErr || 'node_unavailable').slice(0, 180)
        });
      }

      const finalPrompt = buildDailyPrompt(task, {
        nowTime: formatLocalHHMM(now),
        triggerType,
        triggerLabel,
        triggerDetail: failoverChain.length > 0
          ? `${triggerDetail ? `${triggerDetail} • ` : ''}Auto-failover từ ${failoverChain[failoverChain.length - 1].fromNodeName}`
          : triggerDetail,
        event,
        idleNodes,
        targetNode: candidate,
        projectInfo
      });

      const scoredCand = candidate?.nodeId ? scoreNodeForDailyOrchestration(candidate) : null;
      const scoredPrefProj = preferredProjectNode?.nodeId ? scoreNodeForDailyOrchestration(preferredProjectNode) : null;
      const leadAi = candidate?.nodeId
        ? {
          nodeId: candidate.nodeId,
          engine: (scoredCand?.engine && scoredCand.engine !== 'auto-smart') ? scoredCand.engine : 'auto-smart',
          model: scoredCand?.model || ''
        }
        : (isProject && preferredProjectNode?.nodeId
          ? {
            nodeId: preferredProjectNode.nodeId,
            engine: (scoredPrefProj?.engine && scoredPrefProj.engine !== 'auto-smart') ? scoredPrefProj.engine : 'auto-smart',
            model: scoredPrefProj?.model || ''
          }
          : (isProject && task.hostNodeId
            ? { nodeId: task.hostNodeId, engine: 'auto-smart', model: '' }
            : (cfg.leadAi || { nodeId: '__auto__', engine: 'auto-smart', model: '' })));

      const scopeSuffix = isProject
        ? ` [${projectInfo?.name || task.projectName || task.projectId}]`
        : (candidate?.nodeName ? ` [${candidate.nodeName}]` : '');

      try {
        const result = await this.swarm.submitChatRequest({
          text: finalPrompt,
          mode: task.mode || 'auto',
          leadAi,
          hostNodeId: isProject ? (task.hostNodeId || '') : '',
          projectId: isProject ? (task.projectId || '') : '',
          sender: `📅 Daily Task: ${task.title}${scopeSuffix}`,
          sourceType: 'daily_task',
          taskLabel: String(task.title || '').slice(0, 80)
        });

        runEntry.targetNodeId = candidate?.nodeId || (isProject ? task.hostNodeId : '');
        runEntry.targetNodeName = candidate?.nodeName || (isProject ? (projectInfo?.hostNodeName || '') : 'Tự động');
        runEntry.failoverChain = failoverChain;
        const jobId = result?.job?.id || null;
        runEntry.jobId = jobId;
        task.lastJobId = jobId;
        if (jobId) {
          this.jobToRun.set(jobId, { taskId: task.id, runId });
          if (!this.runningJobsByTask.has(task.id)) this.runningJobsByTask.set(task.id, new Set());
          this.runningJobsByTask.get(task.id).add(jobId);
        } else {
          const fin = this._now();
          runEntry.status = 'done';
          runEntry.finishedAt = fin.toISOString();
          runEntry.durationMs = Math.max(0, fin.getTime() - now.getTime());
          runEntry.summary = failoverChain.length > 0
            ? `Đã auto-failover sang ${runEntry.targetNodeName} và gửi yêu cầu thành công.`
            : 'Đã gửi yêu cầu thành công.';
          runEntry.report = runEntry.summary;
        }
        return { ok: true, run: runEntry, job: result?.job || null, failoverChain };
      } catch (err) {
        lastErr = err;
        prevFailedNode = candidate || { nodeId: '__auto__', nodeName: 'Tự động' };
        if (!allowFailover || isProject) break;
      }
    }

    const fin = this._now();
    runEntry.status = 'error';
    runEntry.finishedAt = fin.toISOString();
    runEntry.durationMs = Math.max(0, fin.getTime() - now.getTime());
    runEntry.failoverChain = failoverChain;
    runEntry.summary = lastErr?.message || 'Lỗi khi chạy Daily Task trên tất cả các máy online.';
    runEntry.report = runEntry.summary;
    return { ok: false, error: runEntry.summary, run: runEntry, failoverChain };
  }

  async executeTask(task, {
    triggerType = 'manual',
    triggerDetail = '',
    event = null,
    cluster = null,
    targetNodesOverride = null,
    activeNodeId = ''
  } = {}) {
    if (!task) throw new Error('Không tìm thấy Daily Task.');

    // Built-in deterministic system Daily Task: Overnight Evolver (scheduled via Daily Task only)
    if (task.systemAction === 'overnight_evolver') {
      const ctrl = this.getOvernightDailyController();
      const now = this._now();
      this._resetDailyCountIfNeeded(task, now);
      const triggerLabel = triggerType === 'manual' ? '▶️ Chạy thủ công' : '🌙 Theo lịch Daily Task';
      const preferredNodeIds = normalizeNodeIdList(task.preferredNodeIds, task.targetNodeIds);
      const liveNodes = this.lastClusterStatus?.onlineNodes || [];
      const prefLabels = preferredNodeIds.map((nid) => liveNodes.find((n) => n?.nodeId === nid)?.nodeName || nid);
      const runEntry = {
        id: `drun-${crypto.randomBytes(4).toString('hex')}`,
        taskId: task.id,
        taskTitle: task.title,
        scope: 'machines',
        projectName: '',
        targetNodeId: preferredNodeIds[0] || '',
        targetNodeName: prefLabels.length > 0 ? `Overnight Evolver (ưu tiên: ${prefLabels.join(' → ')})` : 'Overnight Evolver',
        preferredNodeIds,
        triggerType,
        triggerLabel,
        triggerDetail: String(triggerDetail || '').slice(0, 220),
        jobId: null,
        status: 'running',
        dateKey: formatLocalDateKey(now),
        startedAt: now.toISOString(),
        finishedAt: null,
        durationMs: 0,
        summary: 'Đang chạy vòng kiểm chứng Overnight Evolver...',
        report: '',
        source: triggerType === 'manual' ? 'manual' : 'auto'
      };
      this.runningTaskIds.add(task.id);
      task.lastRunAt = now.toISOString();
      task.lastTriggerReason = triggerLabel;
      task.lastStatus = 'running';
      task.runsToday = (task.runsToday || 0) + 1;
      task.totalRuns = (task.totalRuns || 0) + 1;
      task.updatedAt = now.toISOString();
      this.state.runs.unshift(runEntry);
      this.save();
      const cfg = this.getConfig() || {};
      const ovFlowId = this.matrix?.beginFlow?.({
        fromNodeId: cfg.nodeId || '',
        fromNodeName: cfg.nodeName || 'Hub',
        toNodeId: preferredNodeIds[0] || cfg.nodeId || '',
        toNodeName: prefLabels[0] || cfg.nodeName || 'Overnight Evolver',
        actionType: 'ai-work',
        actionLabel: task.title,
        sourceType: 'evolution',
        taskLabel: task.title,
        engine: 'overnight-evolver',
        model: 'evolution',
        detail: triggerLabel
      });
      try {
        const taskTimeoutMs = Math.max(10_000, Number(task.timeoutMs) || Number(this.state.settings.defaultTimeoutMs) || DEFAULT_DAILY_TASK_TIMEOUT_MS);
        const res = ctrl && typeof ctrl.runNow === 'function'
          ? await withDailyTaskTimeout(ctrl.runNow({ force: triggerType === 'manual', reason: `daily_task:${triggerType}`, preferredNodeIds }), taskTimeoutMs, task.title)
          : { ok: false, skipped: true, reason: 'overnight_daily_unavailable' };
        const fin = this._now();
        runEntry.status = res?.ok ? 'done' : (res?.skipped ? 'warning' : 'error');
        runEntry.finishedAt = fin.toISOString();
        runEntry.durationMs = Math.max(0, fin.getTime() - now.getTime());
        runEntry.summary = res?.report?.summary || (res?.skipped ? `Bỏ qua: ${res.reason}` : 'Hoàn tất Overnight Evolver');
        runEntry.report = res?.report?.markdown || runEntry.summary;
        task.lastStatus = runEntry.status;
        task.lastOutputPreview = String(runEntry.summary || '').slice(0, 320);
        this.runningTaskIds.delete(task.id);
        this.save();
        if (ovFlowId) this.matrix?.endFlow?.(ovFlowId, { status: res?.ok ? 'done' : 'error', detail: runEntry.summary });
        return { ok: Boolean(res?.ok), skipped: Boolean(res?.skipped), reason: res?.reason || '', run: runEntry };
      } catch (err) {
        const fin = this._now();
        runEntry.status = 'error';
        runEntry.finishedAt = fin.toISOString();
        runEntry.durationMs = Math.max(0, fin.getTime() - now.getTime());
        runEntry.summary = err?.message || 'Lỗi chạy Overnight Evolver';
        runEntry.report = runEntry.summary;
        task.lastStatus = 'error';
        this.runningTaskIds.delete(task.id);
        this.save();
        if (ovFlowId) this.matrix?.endFlow?.(ovFlowId, { status: 'error', detail: runEntry.summary });
        return { ok: false, error: runEntry.summary, run: runEntry };
      }
    }

    // Built-in deterministic system Daily Task: Live Model Catalog Refresh across ALL apps & accounts!
    if (task.systemAction === 'refresh_model_catalog' && this.modelCatalog && typeof this.modelCatalog.refreshAll === 'function') {
      const now = this._now();
      this._resetDailyCountIfNeeded(task, now);
      const meta = CONDITION_META[triggerType];
      const triggerLabel = triggerType === 'manual' ? '▶️ Chạy thủ công' : (meta ? `${meta.icon} ${meta.label}` : triggerType);
      const runId = `drun-${crypto.randomBytes(4).toString('hex')}`;
      const runEntry = {
        id: runId,
        taskId: task.id,
        taskTitle: task.title,
        scope: 'machines',
        projectName: '',
        targetNodeId: '',
        targetNodeName: 'Toàn bộ cụm máy & ứng dụng',
        triggerType,
        triggerLabel,
        triggerDetail: String(triggerDetail || '').slice(0, 220),
        jobId: null,
        status: 'running',
        dateKey: formatLocalDateKey(now),
        startedAt: now.toISOString(),
        finishedAt: null,
        durationMs: 0,
        summary: 'Đang quét danh mục Model AI sống trên tất cả ứng dụng & tài khoản...',
        report: '',
        source: triggerType === 'manual' ? 'manual' : 'auto'
      };
      this.runningTaskIds.add(task.id);
      task.lastRunAt = now.toISOString();
      task.lastTriggerReason = `${triggerLabel}${triggerDetail ? `: ${triggerDetail}` : ''}`.slice(0, 220);
      task.lastStatus = 'running';
      task.runsToday = (task.runsToday || 0) + 1;
      task.totalRuns = (task.totalRuns || 0) + 1;
      task.updatedAt = now.toISOString();
      this.state.runs.unshift(runEntry);
      this.save();

      try {
        const taskTimeoutMs = Math.max(10_000, Number(task.timeoutMs) || Number(this.state.settings.defaultTimeoutMs) || DEFAULT_DAILY_TASK_TIMEOUT_MS);
        const res = await withDailyTaskTimeout(
          this.modelCatalog.refreshAll({ includePeers: true, reason: `daily-task:${triggerType}` }),
          taskTimeoutMs,
          task.title
        );
        const summary = res?.summary || (res?.ok ? 'Đã cập nhật danh mục Model AI sống.' : (res?.error || 'Không quét được danh mục model.'));
        const fin = this._now();
        runEntry.status = res?.ok ? 'done' : 'error';
        runEntry.finishedAt = fin.toISOString();
        runEntry.durationMs = Math.max(0, fin.getTime() - now.getTime());
        runEntry.summary = summary;
        const catalogSummary = res?.ok ? (this.modelCatalog.getPromptSummaryForAgents(20) || '') : '';
        runEntry.report = `${summary}${catalogSummary ? `\n\n${catalogSummary}` : ''}`.slice(0, 4000);
        task.lastStatus = runEntry.status;
        task.lastOutputPreview = summary.slice(0, 320);
        this.runningTaskIds.delete(task.id);
        this.save();

        if (res?.ok && this.swarm && typeof this.swarm.appendChat === 'function') {
          const agentPrompt = catalogSummary || this.modelCatalog.getPromptSummaryForAgents(20);
          this.swarm.appendChat({
            role: 'assistant',
            sender: '🧠 Daily Task • Cập nhật Model AI',
            text: `✅ **${summary}**\n\n${agentPrompt || 'Chưa phát hiện thêm model mới.'}`,
            meta: { status: 'done', category: 'model-catalog' }
          });
        }
        return { ok: Boolean(res?.ok), dispatchedCount: 1, run: runEntry, runs: [runEntry], error: res?.ok ? undefined : summary };
      } catch (err) {
        const fin = this._now();
        runEntry.status = 'error';
        runEntry.finishedAt = fin.toISOString();
        runEntry.durationMs = Math.max(0, fin.getTime() - now.getTime());
        runEntry.summary = err.message || 'Lỗi quét danh mục model.';
        runEntry.report = runEntry.summary;
        task.lastStatus = 'error';
        task.lastOutputPreview = runEntry.summary.slice(0, 300);
        this.runningTaskIds.delete(task.id);
        this.save();
        return { ok: false, error: err.message, run: runEntry };
      }
    }

    // Owner-exclusive 24/7 Dual-Brain Continuous Swarm Evolution daemon
    if (task.systemAction === 'swarm_continuous_evolve' || (task.systemAction === 'project_self_heal' && task.continuous24x7)) {
      const orch = this.getSwarmContinuousOrchestrator();
      const now = this._now();
      this._resetDailyCountIfNeeded(task, now);
      const preferredNodeIds = normalizeNodeIdList(task.preferredNodeIds, task.targetNodeIds);
      const liveCluster = cluster || await this._computeClusterStatus();
      const projectInfo = this._resolveProjectInfo(task, liveCluster.onlineNodes);
      const projectPath = String(projectInfo?.path || task.projectPath || '__self__').trim() || '__self__';
      const curStatus = orch?.getStatus?.();
      if (curStatus?.running) {
        return { ok: true, alreadyRunning: true, status: curStatus };
      }
      const triggerLabel = triggerType === 'manual' ? '▶️ Chạy thủ công' : '🧬 Swarm 24/7 Dual-Brain';
      const runEntry = {
        id: `drun-${crypto.randomBytes(4).toString('hex')}`,
        taskId: task.id,
        taskTitle: task.title,
        scope: task.scope || 'machines',
        projectName: projectInfo?.name || task.projectName || 'TunLink Swarm',
        targetNodeId: preferredNodeIds[0] || '',
        targetNodeName: preferredNodeIds.length >= 2 ? `Dual-Brain (${preferredNodeIds.length} máy)` : (preferredNodeIds[0] || 'Swarm 24/7'),
        preferredNodeIds,
        triggerType,
        triggerLabel,
        triggerDetail: String(triggerDetail || '').slice(0, 220),
        jobId: null,
        status: 'done',
        dateKey: formatLocalDateKey(now),
        startedAt: now.toISOString(),
        finishedAt: now.toISOString(),
        durationMs: 0,
        summary: !orch
          ? 'Swarm 24/7 orchestrator chưa sẵn sàng.'
          : `🚀 Đã kích hoạt vòng lặp Dual-Brain 24/7 liên tục (ưu tiên ${preferredNodeIds.length || 'auto'} Brain, theo dõi tiến độ trực tiếp trên Live Topology).`,
        report: '',
        source: triggerType === 'manual' ? 'manual' : 'auto'
      };
      if (!orch) {
        runEntry.status = 'error';
        this.state.runs.unshift(runEntry);
        this.save();
        return { ok: false, error: runEntry.summary, run: runEntry };
      }
      task.lastRunAt = now.toISOString();
      task.lastTriggerReason = triggerLabel;
      task.lastStatus = 'done';
      task.lastOutputPreview = runEntry.summary.slice(0, 320);
      task.runsToday = (task.runsToday || 0) + 1;
      task.totalRuns = (task.totalRuns || 0) + 1;
      task.updatedAt = now.toISOString();
      this.state.runs.unshift(runEntry);
      this.save();
      orch.start24x7({
        projectPath,
        preferredNodeIds,
        autoPublish: Boolean(task.autoPublish),
        taskId: task.id
      }).catch(() => {});
      return { ok: true, started: true, status: orch.getStatus(), run: runEntry };
    }

    // Built-in generic project Audit & Self-Heal Daily Task (project-agnostic; runs on any user project)
    if (task.systemAction === 'project_self_heal') {
      const healer = this.getProjectSelfHealer();
      const now = this._now();
      this._resetDailyCountIfNeeded(task, now);
      const liveCluster = cluster || await this._computeClusterStatus();
      const projectInfo = this._resolveProjectInfo(task, liveCluster.onlineNodes);
      const projectPath = String(projectInfo?.path || task.projectPath || '').trim();
      const preferredNodeIds = normalizeNodeIdList(task.preferredNodeIds, task.targetNodeIds);
      const triggerLabel = triggerType === 'manual' ? '▶️ Chạy thủ công' : '🛠️ Audit & Self-Heal';
      const runEntry = {
        id: `drun-${crypto.randomBytes(4).toString('hex')}`,
        taskId: task.id,
        taskTitle: task.title,
        scope: 'project',
        projectName: projectInfo?.name || task.projectName || projectPath,
        targetNodeId: preferredNodeIds[0] || task.hostNodeId || '',
        targetNodeName: projectInfo?.name || task.projectName || projectPath || 'Project Self-Heal',
        preferredNodeIds,
        triggerType,
        triggerLabel,
        triggerDetail: String(triggerDetail || '').slice(0, 220),
        jobId: null,
        status: 'running',
        dateKey: formatLocalDateKey(now),
        startedAt: now.toISOString(),
        finishedAt: null,
        durationMs: 0,
        summary: 'Đang quét & tự sửa lỗi dự án trên nhánh cô lập ai-nightly/*...',
        report: '',
        source: triggerType === 'manual' ? 'manual' : 'auto'
      };
      this.runningTaskIds.add(task.id);
      task.lastRunAt = now.toISOString();
      task.lastTriggerReason = triggerLabel;
      task.lastStatus = 'running';
      task.runsToday = (task.runsToday || 0) + 1;
      task.totalRuns = (task.totalRuns || 0) + 1;
      task.updatedAt = now.toISOString();
      this.state.runs.unshift(runEntry);
      this.save();
      const cfg = this.getConfig() || {};
      const shFlowId = this.matrix?.beginFlow?.({
        fromNodeId: cfg.nodeId || '',
        fromNodeName: cfg.nodeName || 'Hub',
        toNodeId: preferredNodeIds[0] || task.hostNodeId || cfg.nodeId || '',
        toNodeName: projectInfo?.name || task.projectName || projectPath || 'Project Self-Heal',
        actionType: 'ai-work',
        actionLabel: task.title,
        sourceType: 'daily_task',
        taskLabel: task.title,
        engine: 'react-coder',
        model: 'self-heal',
        detail: triggerLabel
      });
      try {
        const taskTimeoutMs = Math.max(10_000, Number(task.timeoutMs) || Number(this.state.settings.defaultTimeoutMs) || DEFAULT_DAILY_TASK_TIMEOUT_MS);
        const healQueue = this.getProjectHealQueue();
        const useContinuous = Boolean(task.continuous && healQueue && typeof healQueue.startContinuous === 'function');
        const res = useContinuous
          ? (!projectPath
            ? { ok: false, skipped: true, reason: 'project_path_missing' }
            : await healQueue.startContinuous({ projectPath, preferredNodeIds, taskId: task.id, autoPublish: Boolean(task.autoPublish) }))
          : ((!healer || typeof healer.runSelfHealForProject !== 'function')
            ? { ok: false, skipped: true, reason: 'project_self_healer_unavailable' }
            : (!projectPath
              ? { ok: false, skipped: true, reason: 'project_path_missing' }
              : await withDailyTaskTimeout(healer.runSelfHealForProject({ projectPath, preferredNodeIds, taskId: task.id }), taskTimeoutMs, task.title)));
        const fin = this._now();
        runEntry.status = res?.ok ? 'done' : (res?.skipped ? 'warning' : 'error');
        runEntry.finishedAt = fin.toISOString();
        runEntry.durationMs = Math.max(0, fin.getTime() - now.getTime());
        runEntry.summary = useContinuous
          ? `🔁 Continuous Self-Heal kết thúc (${res?.stopReason || 'DONE'}): ${res?.released || 0} released, ${res?.proposed || 0} proposed, ${res?.skipped || 0} skipped`
          : (res?.proposal
            ? `Đã tạo nhánh chờ duyệt ${res.proposal.branch} (sửa ${res.issue?.priority || 'P1'}: ${res.issue?.file || ''})`
            : (res?.skipped ? `Bỏ qua: ${res.reason}` : (res?.rolledBack ? `Đã rollback sạch (${res.reason || 'VERIFY_FAILED'})` : (res?.error || 'Hoàn tất Audit & Self-Heal'))));
        runEntry.report = JSON.stringify({ ok: res?.ok, continuous: useContinuous, autoPublish: Boolean(task.autoPublish), stopReason: res?.stopReason || '', released: res?.released || 0, proposed: res?.proposed || 0, skipped: res?.skipped || Boolean(res?.skipped), rolledBack: res?.rolledBack, reason: res?.reason, issue: res?.issue, branch: res?.proposal?.branch || '' }, null, 2);
        task.lastStatus = runEntry.status;
        task.lastOutputPreview = runEntry.summary.slice(0, 320);
        this.runningTaskIds.delete(task.id);
        this.save();
        if (shFlowId) this.matrix?.endFlow?.(shFlowId, { status: res?.ok ? 'done' : 'error', detail: runEntry.summary });
        return { ok: Boolean(res?.ok), skipped: Boolean(res?.skipped), reason: res?.reason || '', proposal: res?.proposal || null, run: runEntry };
      } catch (err) {
        const fin = this._now();
        runEntry.status = 'error';
        runEntry.finishedAt = fin.toISOString();
        runEntry.durationMs = Math.max(0, fin.getTime() - now.getTime());
        runEntry.summary = err?.message || 'Lỗi chạy Project Self-Heal';
        runEntry.report = runEntry.summary;
        task.lastStatus = 'error';
        task.lastOutputPreview = runEntry.summary.slice(0, 320);
        this.runningTaskIds.delete(task.id);
        this.save();
        if (shFlowId) this.matrix?.endFlow?.(shFlowId, { status: 'error', detail: runEntry.summary });
        return { ok: false, error: runEntry.summary, run: runEntry };
      }
    }

    if (!this.swarm || typeof this.swarm.submitChatRequest !== 'function') {
      throw new Error('Swarm Orchestrator chưa sẵn sàng để chạy Daily Task.');
    }

    const liveCluster = cluster || await this._computeClusterStatus();
    const now = this._now();
    this._resetDailyCountIfNeeded(task, now);

    const isProject = Boolean(task.projectId);
    const projectInfo = isProject ? this._resolveProjectInfo(task, liveCluster.onlineNodes) : null;
    const targets = isProject
      ? [null]
      : (Array.isArray(targetNodesOverride) && targetNodesOverride.length > 0
        ? targetNodesOverride
        : this._resolveMachineTargets(task, liveCluster, { onlyIdle: false, fallbackActiveNodeId: activeNodeId }));

    if (!isProject && targets.length === 0) {
      return { ok: false, error: 'Các máy được tick cho Daily Task này hiện đang offline.' };
    }

    const meta = CONDITION_META[triggerType];
    const triggerLabel = triggerType === 'manual' ? '▶️ Chạy thủ công' : (meta ? `${meta.icon} ${meta.label}` : triggerType);

    this.runningTaskIds.add(task.id);
    task.lastRunAt = now.toISOString();
    task.lastTriggerReason = `${triggerLabel}${triggerDetail ? `: ${triggerDetail}` : ''}`.slice(0, 220);
    task.lastStatus = 'running';
    task.runsToday = (task.runsToday || 0) + 1;
    task.totalRuns = (task.totalRuns || 0) + 1;
    task.updatedAt = now.toISOString();
    if (event?.id) this._markSignalProcessed(event.id, task.id);
    this.save();

    const results = [];
    const prefIds = normalizeNodeIdList(task?.preferredNodeIds);
    const shouldCoordinateSwarm = !isProject && task.mode === 'swarm' && targets.length > 1;
    if (shouldCoordinateSwarm) {
      const scored = targets.map((node) => ({ node, ...scoreNodeForDailyOrchestration(node) })).sort((a, b) => b.score - a.score);
      let picked = null;
      if (prefIds.length > 0) {
        const orderedTargets = orderNodesByPreference(targets, prefIds);
        const firstPref = orderedTargets.find((n) => n && prefIds.includes(n.nodeId));
        if (firstPref) picked = scored.find((s) => s.node?.nodeId === firstPref.nodeId) || null;
      }
      if (!picked) {
        picked = pickLeastBusyBalancedNode(scored, { poolKey: `daily-swarm-lead:${task.id}`, scoreTolerance: 8, advanceCursor: true }) || scored[0];
      }
      const leadNode = picked.node;
      const collaborators = orderNodesByPreference(
        scored.map((x) => x.node).filter((n) => n && n.nodeId !== leadNode?.nodeId),
        prefIds
      );
      const collabSummary = collaborators.length > 0
        ? `Lead mạnh nhất: ${leadNode.nodeName || leadNode.nodeId} (${picked.model || 'auto'}) • Đồng phối hợp song song: ${collaborators.map((c) => c.nodeName || c.nodeId).join(', ')}`
        : '';
      const r = await this._dispatchSingleRun(task, {
        triggerType,
        triggerDetail: [triggerDetail, collabSummary].filter(Boolean).join(' | '),
        event,
        idleNodes: [...targets, ...collaborators].filter(Boolean),
        targetNode: leadNode,
        projectInfo,
        cluster: liveCluster
      });
      if (r.run) r.run.collaboratorNodes = collaborators.map((c) => ({ nodeId: c.nodeId, nodeName: c.nodeName || c.nodeId }));
      results.push(r);
    } else {
      for (const targetNode of targets) {
        const r = await this._dispatchSingleRun(task, {
          triggerType,
          triggerDetail,
          event,
          idleNodes: liveCluster.idleNodes,
          targetNode,
          projectInfo,
          cluster: liveCluster
        });
        results.push(r);
      }
    }

    const tracked = this.runningJobsByTask.get(task.id);
    if (!tracked || tracked.size === 0) {
      const anyOk = results.some((r) => r.ok);
      task.lastStatus = anyOk ? 'done' : 'error';
      task.lastOutputPreview = (results[0]?.error || results[0]?.run?.summary || '').slice(0, 300);
      this.runningTaskIds.delete(task.id);
    }

    this.save();
    const anyOk = results.some((r) => r.ok);
    return {
      ok: anyOk,
      dispatchedCount: results.filter((r) => r.ok).length,
      runs: results.map((r) => r.run),
      run: results[0]?.run || null,
      job: results[0]?.job || null,
      error: anyOk ? undefined : (results[0]?.error || 'Không chạy được Daily Task.')
    };
  }

  async runTaskNow(id, { triggerDetail = 'Kích hoạt trực tiếp từ bảng Daily Task', activeNodeId = '' } = {}) {
    const task = this.state.tasks.find((t) => t.id === id);
    if (!task) throw new Error('Không tìm thấy Daily Task.');
    const cluster = await this._computeClusterStatus();
    return this.executeTask(task, {
      triggerType: 'manual',
      triggerDetail,
      cluster,
      activeNodeId
    });
  }

  onSwarmJobFinished(job) {
    if (!job?.id) return;
    const mapping = this.jobToRun.get(job.id);
    const task = mapping
      ? this.state.tasks.find((t) => t.id === mapping.taskId)
      : this.state.tasks.find((t) => t.lastJobId === job.id);
    if (!task) return;

    const run = mapping
      ? this.state.runs.find((r) => r.id === mapping.runId)
      : this.state.runs.find((r) => r.jobId === job.id);

    const finalStatus = job.status === 'error' ? 'error' : (job.status === 'warning' ? 'warning' : 'done');
    const fullReport = String(job.finalSummary || job.error || 'Đã hoàn thành').trim().slice(0, 4000);
    const preview = fullReport.slice(0, 320);

    this.jobToRun.delete(job.id);
    const tracked = this.runningJobsByTask.get(task.id);
    if (tracked) {
      tracked.delete(job.id);
      if (tracked.size === 0) {
        this.runningJobsByTask.delete(task.id);
        this.runningTaskIds.delete(task.id);
        task.lastStatus = finalStatus;
      }
    } else {
      this.runningTaskIds.delete(task.id);
      task.lastStatus = finalStatus;
    }

    task.lastOutputPreview = preview;
    task.updatedAt = this._now().toISOString();

    if (run) {
      run.status = finalStatus;
      run.finishedAt = job.finishedAt || this._now().toISOString();
      run.durationMs = run.startedAt ? Math.max(0, new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()) : 0;
      run.summary = preview;
      run.report = fullReport;
      run.dateKey = run.dateKey || formatLocalDateKey(run.startedAt || run.finishedAt);
    }
    this.save();
    if (typeof this.onTaskFinished === 'function') {
      try {
        this.onTaskFinished({
          task,
          run,
          status: finalStatus,
          summary: preview,
          report: fullReport
        });
      } catch {}
    }
  }

  async tick() {
    if (this.tickInFlight) return { skipped: true, reason: 'tick_in_flight', triggered: [] };
    this.tickInFlight = true;
    const triggered = [];

    try {
      this.purgeExpiredTrash();
      this._syncStaleRunningTasks();
      try { this.getOvernightDailyController()?.checkScheduledReport?.(this._now()); } catch {}
      const cluster = await this._computeClusterStatus();
      const now = this._now();

      if (!this.state.settings.schedulerEnabled) {
        return { skipped: true, reason: 'scheduler_disabled', triggered, cluster };
      }

      const maxConc = Math.max(1, Number(this.state.settings.maxConcurrentDailyRuns) || 1);
      if (this.runningTaskIds.size >= maxConc) {
        return { skipped: true, reason: 'max_concurrency_reached', triggered, cluster };
      }

      const pendingSignals = this._collectPendingSignals();
      const priorityRank = { high: 0, normal: 1, low: 2 };
      const sortedTasks = [...this.state.tasks]
        .filter((t) => t.enabled)
        .sort((a, b) => (priorityRank[a.priority] ?? 1) - (priorityRank[b.priority] ?? 1));

      for (const task of sortedTasks) {
        if (this.runningTaskIds.size >= maxConc) break;
        if (this.runningTaskIds.has(task.id) || task.lastStatus === 'running') continue;
        if (task.systemAction === 'refresh_model_catalog' && !this.modelCatalog) continue;
        if (task.systemAction === 'overnight_evolver') {
          const ovCtrl = this.getOvernightDailyController();
          if (!ovCtrl) continue;
          const gate = ovCtrl.evaluateGate({ force: false, now });
          if (gate?.allowed && !this._isOnCooldown(task, now)) {
            const res = await this.executeTask(task, { triggerType: 'schedule_interval', triggerDetail: 'Đủ điều kiện lịch Overnight Evolver', cluster });
            if (res.ok) triggered.push({ taskId: task.id, title: task.title, triggerType: 'schedule_interval' });
          }
          continue;
        }

        this._resetDailyCountIfNeeded(task, now);
        if (!isWithinActiveWindow(task, now)) continue;
        if (task.maxRunsPerDay > 0 && task.runsToday >= task.maxRunsPerDay) continue;
        if (this._isOnCooldown(task, now)) continue;

        const conds = normalizeConditionList(task.conditions);
        const isProject = Boolean(task.projectId);
        let match = null;

        // 1. Reactive external fix request
        if (!match && conds.includes('external_fix')) {
          const sig = pendingSignals.find((s) => s.kind === 'external_fix' && !this.state.processedEventIds.includes(s.id));
          if (sig) {
            match = {
              triggerType: 'external_fix',
              triggerDetail: sig.title || 'Có yêu cầu sửa mới',
              event: sig
            };
          }
        }

        // 2. Reactive worker request
        if (!match && conds.includes('worker_request')) {
          const sig = pendingSignals.find((s) => s.kind === 'worker_request' && !this.state.processedEventIds.includes(s.id));
          if (sig) {
            match = {
              triggerType: 'worker_request',
              triggerDetail: sig.title || 'Có yêu cầu mới từ worker',
              event: sig
            };
          }
        }

        // 3. Machines idle condition
        if (!match && conds.includes('machines_idle')) {
          const neededIdleMin = Math.max(1, Number(task.idleMinutes) || Number(this.state.settings.idleGraceMin) || 5);
          if (isProject) {
            const hostIdle = task.hostNodeId
              ? cluster.idleNodes.some((n) => n.nodeId === task.hostNodeId)
              : cluster.isClusterIdle;
            if (hostIdle && cluster.idleForMin >= neededIdleMin) {
              match = {
                triggerType: 'machines_idle',
                triggerDetail: `Máy dự án rảnh ${cluster.idleForMin} phút`,
                event: null
              };
            }
          } else {
            const idleTargets = this._resolveMachineTargets(task, cluster, { onlyIdle: true });
            const hasConcreteTicked = normalizeNodeIdList(task.targetNodeIds, task.targetNodeId).length > 0;
            const eligible = hasConcreteTicked
              ? idleTargets.length > 0 && cluster.idleForMin >= neededIdleMin
              : cluster.isClusterIdle && cluster.idleForMin >= neededIdleMin;
            if (eligible) {
              match = {
                triggerType: 'machines_idle',
                triggerDetail: hasConcreteTicked
                  ? `Máy đã tick (${idleTargets.map((n) => n.nodeName).join(', ')}) rảnh ${cluster.idleForMin} phút`
                  : `Máy rảnh ${cluster.idleForMin} phút (${cluster.idleNodeCount}/${cluster.onlineNodeCount} máy sẵn sàng)`,
                event: null,
                targetNodesOverride: hasConcreteTicked ? idleTargets : null
              };
            }
          }
        }

        // 4. Periodic schedule inside active window
        if (!match && conds.includes('schedule_interval')) {
          match = {
            triggerType: 'schedule_interval',
            triggerDetail: `Đến chu kỳ định kỳ (mỗi ${task.cooldownMin} phút trong khung ${task.startTime}–${task.endTime})`,
            event: null
          };
        }

        if (match) {
          const res = await this.executeTask(task, {
            ...match,
            cluster
          });
          if (res.ok) {
            triggered.push({
              taskId: task.id,
              title: task.title,
              scope: task.scope,
              triggerType: match.triggerType,
              dispatchedCount: res.dispatchedCount || 1,
              ok: res.ok
            });
          }
        }
      }

      return { skipped: false, triggered, cluster };
    } finally {
      this.tickInFlight = false;
    }
  }

  _describeTaskReadiness(task, now) {
    if (!task.enabled) return 'Đang tắt';
    if (task.lastStatus === 'running' || this.runningTaskIds.has(task.id)) return '⚡ Đang chạy...';
    if (!isWithinActiveWindow(task, now)) return `Ngoài khung giờ (${task.startTime}–${task.endTime})`;
    this._resetDailyCountIfNeeded(task, now);
    if (task.maxRunsPerDay > 0 && task.runsToday >= task.maxRunsPerDay) {
      return `Đã đủ ${task.runsToday}/${task.maxRunsPerDay} lượt hôm nay`;
    }
    if (this._isOnCooldown(task, now)) {
      const remMs = (Number(task.cooldownMin) || 60) * 60000 - (now.getTime() - new Date(task.lastRunAt).getTime());
      if (!Number.isFinite(remMs) || remMs <= 0) return 'Sẵn sàng chạy';
      const remMin = Math.ceil(remMs / 60000);
      if (remMin <= 0) return 'Sẵn sàng chạy';
      return `Chờ giãn cách (~${remMin} phút nữa)`;
    }
    const labels = normalizeConditionList(task.conditions).map((c) => CONDITION_META[c]?.label || c);
    return `Đang canh: ${labels.join(' • ')}`;
  }

  _normalizeRunEntry(r) {
    if (!r) return null;
    const startedAt = r.startedAt || r.finishedAt || this._now().toISOString();
    const finishedAt = r.finishedAt || null;
    const durationMs = Number(r.durationMs) || (startedAt && finishedAt
      ? Math.max(0, new Date(finishedAt).getTime() - new Date(startedAt).getTime())
      : 0);
    const summary = String(r.summary || '').trim();
    const report = String(r.report || summary || '').slice(0, 4000);
    return {
      ...r,
      dateKey: r.dateKey || formatLocalDateKey(startedAt),
      startedAt,
      finishedAt,
      durationMs,
      summary,
      report,
      source: r.source || (r.triggerType === 'report' ? 'report' : (r.triggerType === 'manual' ? 'manual' : 'auto'))
    };
  }

  _computeLogStats(list) {
    const out = { total: 0, done: 0, running: 0, warning: 0, error: 0, info: 0, totalDurationMs: 0 };
    for (const r of list || []) {
      out.total += 1;
      const st = String(r.status || 'done');
      if (st === 'done') out.done += 1;
      else if (st === 'running') out.running += 1;
      else if (st === 'warning') out.warning += 1;
      else if (st === 'error') out.error += 1;
      else if (st === 'info') out.info += 1;
      out.totalDurationMs += Number(r.durationMs) || 0;
    }
    return out;
  }

  listLogs({ taskId = '', date = '', status = '', q = '', limit = 150 } = {}) {
    const now = this._now();
    const todayKey = formatLocalDateKey(now);
    const yesterdayKey = shiftLocalDateKey(-1, now);
    const normalized = (this.state.runs || [])
      .map((r) => this._normalizeRunEntry(r))
      .filter(Boolean)
      .map((r) => ({
        ...r,
        health: analyzeWorklogEntryHealth({
          status: r.status || 'done',
          title: r.taskTitle || '',
          report: r.report || r.summary || '',
          source: 'daily-task'
        })
      }));
    const availableDateSet = new Set([todayKey]);
    for (const r of normalized) {
      if (r.dateKey) availableDateSet.add(r.dateKey);
    }
    const availableDates = [...availableDateSet].sort((a, b) => b.localeCompare(a));

    const wantedTaskId = String(taskId || '').trim();
    const rawDate = String(date || '').trim();
    const selectedDate = rawDate === 'today' ? todayKey : (rawDate === 'yesterday' ? yesterdayKey : rawDate);
    const wantedStatus = String(status || '').trim();
    const query = String(q || '').trim().toLowerCase();

    const filtered = normalized.filter((r) => {
      if (wantedTaskId && r.taskId !== wantedTaskId) return false;
      if (selectedDate && r.dateKey !== selectedDate) return false;
      if (wantedStatus === 'issues') {
        if (r.status !== 'error' && r.status !== 'warning' && !r.health?.hasAnomaly) return false;
      } else if (wantedStatus === 'anomaly') {
        if (!r.health?.hasAnomaly) return false;
      } else if (wantedStatus && r.status !== wantedStatus) {
        return false;
      }
      if (query) {
        const hay = [
          r.taskTitle,
          r.summary,
          r.report,
          r.targetNodeName,
          r.projectName,
          r.triggerLabel,
          r.triggerDetail,
          r.health?.reasonLabel
        ].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    const todayAll = normalized.filter((r) => r.dateKey === todayKey);
    const capped = Math.max(1, Math.min(300, Number(limit) || 150));

    return {
      ok: true,
      todayKey,
      yesterdayKey,
      selectedDate,
      availableDates,
      summary: this._computeLogStats(filtered),
      todaySummary: this._computeLogStats(todayAll),
      total: filtered.length,
      logs: filtered.slice(0, capped)
    };
  }

  addManualLog({
    taskId = '',
    taskTitle = '',
    status = 'done',
    summary = '',
    report = '',
    targetNodeName = '',
    projectName = '',
    dateKey = '',
    source = 'report'
  } = {}) {
    const cleanSummary = String(summary || '').trim();
    const cleanReport = String(report || '').trim();
    if (!cleanSummary && !cleanReport) {
      throw new Error('Nội dung báo cáo Daily Task không được để trống.');
    }

    const now = this._now();
    const nowIso = now.toISOString();
    const task = taskId ? this.state.tasks.find((t) => t.id === taskId) : null;
    const resolvedStatus = ['done', 'warning', 'error', 'info'].includes(status) ? status : 'done';
    const resolvedTitle = String(taskTitle || task?.title || 'Báo cáo Daily Task hàng ngày').trim().slice(0, 140);
    const resolvedSummary = (cleanSummary || cleanReport.split('\n')[0] || resolvedTitle).slice(0, 360);
    const resolvedReport = (cleanReport || cleanSummary).slice(0, 4000);
    const resolvedDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateKey || '').trim())
      ? String(dateKey).trim()
      : formatLocalDateKey(now);

    const entry = {
      id: `drun-${crypto.randomBytes(4).toString('hex')}`,
      taskId: task?.id || String(taskId || ''),
      taskTitle: resolvedTitle,
      scope: task?.projectId ? 'project' : 'machines',
      projectName: String(projectName || task?.projectName || '').slice(0, 100),
      targetNodeId: task?.hostNodeId || task?.targetNodeId || '',
      targetNodeName: String(targetNodeName || task?.hostNodeName || (task?.targetNodeIds?.length ? `${task.targetNodeIds.length} máy` : 'Thủ công')).slice(0, 100),
      triggerType: 'report',
      triggerLabel: '📝 Báo cáo hàng ngày',
      triggerDetail: 'Ghi nhận tình trạng công việc Daily Task',
      jobId: null,
      status: resolvedStatus,
      dateKey: resolvedDate,
      startedAt: nowIso,
      finishedAt: nowIso,
      durationMs: 0,
      summary: resolvedSummary,
      report: resolvedReport,
      source: String(source || 'report').slice(0, 32)
    };

    this.state.runs.unshift(entry);
    if (task) {
      task.lastOutputPreview = resolvedSummary.slice(0, 320);
      task.updatedAt = nowIso;
    }
    this.save();
    return entry;
  }

  deleteLog(runId) {
    const targetId = String(runId || '').trim();
    if (!targetId) return false;
    const before = (this.state.runs || []).length;
    this.state.runs = (this.state.runs || []).filter((r) => r.id !== targetId);
    if (this.state.runs.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  clearLogs({ taskId = '', date = '' } = {}) {
    const wantedTaskId = String(taskId || '').trim();
    const rawDate = String(date || '').trim();
    const now = this._now();
    const wantedDate = rawDate === 'today'
      ? formatLocalDateKey(now)
      : (rawDate === 'yesterday' ? shiftLocalDateKey(-1, now) : rawDate);
    const before = (this.state.runs || []).length;
    if (!wantedTaskId && !wantedDate) {
      this.state.runs = [];
    } else {
      this.state.runs = (this.state.runs || []).filter((r) => {
        const rDate = r.dateKey || formatLocalDateKey(r.startedAt || new Date());
        const matchTask = wantedTaskId ? r.taskId === wantedTaskId : true;
        const matchDate = wantedDate ? rDate === wantedDate : true;
        return !(matchTask && matchDate);
      });
    }
    const removed = before - this.state.runs.length;
    if (removed > 0) this.save();
    return removed;
  }

  getPublicState() {
    const now = this._now();
    this.purgeExpiredTrash(now);
    const ensured = ensureBuiltInDailyTasks(this.state.tasks, now.toISOString());
    if (ensured.added) {
      this.state.tasks = ensured.tasks;
      this.save();
    }
    const nowMs = now.getTime();
    const processed = new Set(this.state.processedEventIds || []);
    const pendingEvents = (this.state.events || []).filter((e) => !processed.has(e.id));
    const trashList = (Array.isArray(this.state.trash) ? this.state.trash : []).map((t) => {
      const expMs = new Date(t.expiresAt || 0).getTime();
      const remMs = Math.max(0, expMs - nowMs);
      return {
        ...t,
        remainingHours: Math.max(0, Math.ceil(remMs / 3600000)),
        remainingDays: Math.max(0, Math.ceil(remMs / 86400000))
      };
    });

    return {
      settings: { ...this.state.settings },
      conditionCatalog: Object.values(CONDITION_META),
      status: {
        nowTime: formatLocalHHMM(now),
        todayKey: formatLocalDateKey(now),
        isClusterIdle: Boolean(this.lastClusterStatus.isClusterIdle),
        idleForMin: Number(this.lastClusterStatus.idleForMin) || 0,
        idleNodeCount: Number(this.lastClusterStatus.idleNodeCount) || 0,
        onlineNodeCount: Number(this.lastClusterStatus.onlineNodeCount) || 0,
        runningDailyCount: this.runningTaskIds.size,
        enabledCount: this.state.tasks.filter((t) => t.enabled).length,
        totalCount: this.state.tasks.length,
        trashCount: trashList.length,
        trashRetentionDays: TRASH_RETENTION_DAYS,
        pendingWorkerEvents: pendingEvents.filter((e) => e.kind === 'worker_request').length,
        pendingExternalEvents: pendingEvents.filter((e) => e.kind === 'external_fix').length
      },
      tasks: this.state.tasks.map((t) => {
        const conds = normalizeConditionList(t.conditions);
        const neededIdle = Math.max(1, Number(t.idleMinutes) || Number(this.state.settings.idleGraceMin) || 5);
        const readinessText = this._describeTaskReadiness(t, now);
        let diagnosticReason = readinessText;
        if (t.enabled && conds.includes('machines_idle') && readinessText.startsWith('Đang canh:')) {
          const idleNow = Number(this.lastClusterStatus.idleForMin) || 0;
          if (!this.lastClusterStatus.isClusterIdle) {
            diagnosticReason = 'Chờ cụm máy hết bận';
          } else if (idleNow < neededIdle) {
            diagnosticReason = `Đang đếm giờ rảnh (${idleNow}/${neededIdle} phút)`;
          } else {
            diagnosticReason = `Đủ điều kiện chạy (rảnh ${idleNow}p ≥ ${neededIdle}p)`;
          }
        }
        return {
          ...t,
          scope: t.projectId ? 'project' : 'machines',
          targetNodeIds: t.projectId ? [] : normalizeNodeIdList(t.targetNodeIds, t.targetNodeId),
          inActiveWindow: isWithinActiveWindow(t, now),
          readinessText,
          diagnosticReason
        };
      }),
      trash: trashList,
      runs: (this.state.runs || []).slice(0, 50),
      events: (this.state.events || []).slice(0, 20)
    };
  }
}
