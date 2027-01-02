/**
 * Force Delegate Guard & Direct-Mode Anti-Fabrication Rule.
 * Layer 2 `routing` domain: pure ESM, zero cross-domain imports, zero npm deps.
 */

export const DIRECT_MODE_ANTI_FABRICATION_RULE = [
  '[QUY TẮC CHỐNG BỊA ĐẶT CHẾ ĐỘ DIRECT — 0 LỆNH THỰC THI]',
  'KHÔNG có lệnh nào vừa được chạy. CẤM tuyệt đối việc giả vờ đã chạy lệnh, tạo bảng kết quả lệnh (df -h, nvidia-smi, ollama list...), hoặc báo dung lượng ổ đĩa/VRAM/RAM chưa kiểm chứng.',
  'Nếu phiên này không có tool output thực thi, hãy nói thẳng chưa chạy lệnh kiểm tra thực tế và gợi ý nêu rõ lệnh/node cần kiểm tra; CẤM tự bịa lệnh curl, Step 1/2, delegate → shell hay bảng "Kết quả kiểm tra" Offline/Online.'
].join('\n');

export const FORCE_DELEGATE_COMMAND_RE = /(?:(?:\bdf\s+-|\bnvidia-smi\b|\bfree\s+-|\bollama\s+(?:list|ps|show|run|pull|rm)\b|\bgit\s+(?:status|log|diff|branch|rev-parse|remote|pull|fetch|show)\b|\bshell\b|\bbash\b|\bls\s+-|\bdu\s+-|\bps\s+(?:aux|-ef|-e)\b|\blsof\b|\bss\s+-|\bnetstat\b|\bsystemctl\b|\bjournalctl\b|\buname\b|\btop\b|\bhtop\b|\bwget\b|\bcurl\b|CUDA_VISIBLE_DEVICES)|chạy\s+lệnh|run\s+command|execute\s+command)/i;

export const REAL_NODE_INSPECTION_RE = /(?:kiểm\s*tra|xem|đo|quét|liệt\s*kê|check|inspect|verify|list|show)\s+(?:(?:thực\s*tế|lại|các|toàn\s*bộ|tình\s*trạng)\s+)*(?:ổ\s*đĩa|dung\s*lượng(?:\s+ổ\s*đĩa|\s+đĩa)?|disk|gpu|vram|ram|bộ\s*nhớ|cpu|nhiệt\s*độ|thư\s*mục|folder|directory|tiến\s*trình|process(?:es)?|cổng|port|dịch\s*vụ|service|model\s+(?:ollama|đã\s*cài|trên\s+máy)|trạng\s*thái|tự\s*tối\s*ưu|tự\s*tiến\s*hóa|self[\s-]?evolv\w*|evolver|daily[\s-]?task\w*|cụm|swarm|cluster|node\b|topology|phiên\s*bản|version|log\b|health)/i;

const NODE_ACTION_VERB_RE = /(?:kiểm\s*tra|xem|đo|quét|chạy|check|inspect|run|list|thông\s*số|ổ\s*đĩa|dung\s*lượng|disk|gpu|vram|ram|thư\s*mục|tiến\s*trình|folder|process|trạng\s*thái|tự\s*tối\s*ưu|tự\s*tiến\s*hóa|self[\s-]?evolv\w*|evolver|daily[\s-]?task\w*|topology|phiên\s*bản|version|\blog\b|health)/i;

const SIMULATED_CMD_OUTPUT_RE = /(?:Filesystem\s+Size\s+Used\s+Avail|\bMounted on\b|\/dev\/\S+\s+\d+(?:\.\d+)?[KMGT]i?\s+\d+(?:\.\d+)?[KMGT]i?\s+\d+(?:\.\d+)?[KMGT]i?\s+\d+%|Driver Version:\s*[\d.]+|\bGPU-Util\b|\d+\s*MiB\s*\/\s*\d+\s*MiB|^\s*Mem:\s+\d+|^\s*Swap:\s+\d+|total\s+used\s+free\s+shared\s+buff\/cache\s+available|NAME\s+ID\s+SIZE\s+MODIFIED|USER\s+PID\s+%CPU|\bup\s+\d+\s+(?:days?|min|hrs?|\d+:\d+)[^\n]*load\s+average:\s*[\d.,]+|\bload\s+average:\s*\d+\.\d+,\s*\d+\.\d+,\s*\d+\.\d+|CPU(?:\s+usage|\s+load)?\s*[:=]\s*\d+(?:\.\d+)?%[^\n]*(?:RAM|Mem)|(?:RAM|Memory)\s*(?:used|đã\s*dùng)\s*[:=]\s*\d+(?:\.\d+)?\s*(?:GiB|MiB|GB|MB)\s*\/\s*\d+(?:\.\d+)?\s*(?:GiB|GB)|Uptime\s*[:=]\s*(?:up\s+)?\d+\s*(?:days?|ngày|hours?|giờ)|(?:tôi|hệ\s+thống|mình|em)\s+(?:vừa|đã)\s+chạy\s+(?:xong\s+)?(?:lệnh\s+)?`?(?:df\s+-|nvidia-smi|free\s+-|uptime|top|htop|ps\s+aux|ollama\s+list)`?)/im;

const NVIDIA_SMI_HEADER_RE = /\bNVIDIA-SMI\b/;
export const EXPLANATORY_QUESTION_RE = /^\s*(?:tại\s+sao|vì\s+sao|giải\s+thích|làm\s+sao|như\s+thế\s+nào|cơ\s+chế|why\b|explain\b|how\s+(?:does|did|do)\b)/i;
export const FAKE_EXECUTION_TRACE_RE = /(?:\bStep\s+\d+\s*\/\s*\d+\b|\bdelegate\s*(?:→|->)\s*shell\b)/i;

function matchesSimulatedCommandOutput(text = '') {
  const s = String(text || '');
  return SIMULATED_CMD_OUTPUT_RE.test(s) || NVIDIA_SMI_HEADER_RE.test(s);
}

const TABLE_SEP_RE = /^\s*\|[\s:|-]+\|\s*$/;
const TABLE_ROW_RE = /^\s*\|.+\|\s*$/;
const LIVE_METRIC_CELL_RE = /(?:\d+(?:\.\d+)?%|\d+(?:\.\d+)?\s*(?:GiB|MiB|GB|MB)\s*(?:\/|\|)|\bup\s+\d+\b|\bload\s+average\b|\/dev\/)/i;

function extractMarkdownTables(text = '') {
  const lines = String(text || '').split(/\r?\n/);
  const tables = [];
  let i = 0;
  while (i < lines.length - 1) {
    if (TABLE_ROW_RE.test(lines[i]) && TABLE_SEP_RE.test(lines[i + 1])) {
      const header = lines[i];
      const bodyLines = [];
      let j = i + 2;
      while (j < lines.length && TABLE_ROW_RE.test(lines[j])) {
        bodyLines.push(lines[j]);
        j += 1;
      }
      tables.push({ header, body: bodyLines.join('\n') });
      i = j;
    } else {
      i += 1;
    }
  }
  return tables;
}

export function hasSimulatedSystemTable(text = '') {
  const tables = extractMarkdownTables(text);
  for (const { header, body } of tables) {
    const h = header.toLowerCase();
    const b = body.toLowerCase();
    const full = `${h}\n${b}`;

    // Disk (df -h) table
    if (/(?:filesystem|mount(?:ed)? on|ổ\s*đĩa|phân\s*vùng|1k-blocks)/i.test(h) && /(?:size|used|avail|use%|used%|còn\s*trống|đã\s*dùng|khả\s*dụng|available)/i.test(h)) {
      return true;
    }
    // Fallback: detect disk table by full text even if header wording differs
    if (/(?:filesystem|mounted\s+on)/i.test(full) && /(?:size|used|avail|use%)/i.test(full) && /\/dev\//i.test(full)) {
      return true;
    }
    // GPU (nvidia-smi) table
    if (/(?:gpu-?util|temp(?:erature)?|nhiệt\s*độ|memory-?usage|vram\s+(?:used|đã\s*dùng|free|trống)|\bpower\b|\bpwr\b)/i.test(h)
      || /\d+\s*mib\s*\/\s*\d+\s*mib/i.test(b)
      || /\bnvidia-smi\b/i.test(b)) {
      return true;
    }
    // RAM / CPU / Uptime (free -h / top / uptime) live measurement table
    if (/(?:used|free|avail(?:able)?|buff\/cache|đã\s*dùng|còn\s*trống|uptime|load\s*average|cpu\s*%|%\s*cpu)/i.test(h)
      && /(?:mem(?:ory)?|\bram\b|swap|\bcpu\b|uptime|load\s*average)/i.test(full)
      && LIVE_METRIC_CELL_RE.test(body)) {
      return true;
    }
  }
  return false;
}

function matchNamedNode(instruction = '', roster = []) {
  const lower = String(instruction || '').toLowerCase();
  const list = Array.isArray(roster) ? roster.filter(Boolean) : [];
  let best = null;
  let bestLen = 0;
  for (const n of list) {
    for (const candidate of [n.nodeName, n.nodeId]) {
      const token = String(candidate || '').trim().toLowerCase();
      if (token.length < 3) continue;
      if (lower.includes(token) && token.length > bestLen) {
        best = n;
        bestLen = token.length;
      }
    }
  }
  return best;
}

export function resolveTargetNodeFromPrompt(instruction = '', roster = [], fallbackNode = null) {
  const list = Array.isArray(roster) ? roster.filter(Boolean) : [];
  if (list.length === 0) return fallbackNode || null;

  const named = matchNamedNode(instruction, list);
  if (named) {
    if (named.online === false) {
      throw new Error('PEER_NOT_FOUND: Node is offline');
    }
    return named;
  }

  const lower = String(instruction || '').toLowerCase();
  const desktops = list.filter((n) => n.deviceType !== 'mobile' && n.platform !== 'android');
  const pool = desktops.length > 0 ? desktops : list;

  if (/(?:macbook|mac\s*mini|macos|\bdarwin\b)/i.test(lower)) {
    const matches = pool.filter((n) => String(n.platform || '').toLowerCase() === 'darwin');
    if (matches.length === 1) return matches[0];
  } else if (/(?:\bwindows\b|\bwin32\b)/i.test(lower)) {
    const matches = pool.filter((n) => String(n.platform || '').toLowerCase() === 'win32');
    if (matches.length === 1) return matches[0];
  } else if (/(?:\bubuntu\b|\blinux\b)/i.test(lower)) {
    const matches = pool.filter((n) => String(n.platform || '').toLowerCase() === 'linux');
    if (matches.length === 1) return matches[0];
  }

  if (fallbackNode?.nodeId) {
    const matchedFallback = list.find((n) => n.nodeId === fallbackNode.nodeId);
    if (matchedFallback) return matchedFallback;
  }
  return pool.find((n) => n.isSelf && n.online !== false)
    || pool.find((n) => n.online !== false)
    || pool[0]
    || null;
}

export function deriveDeterministicShellCommand(instruction = '', targetNode = null) {
  const text = String(instruction || '');
  const lower = text.toLowerCase();
  const platform = String(targetNode?.platform || process.platform || 'linux').toLowerCase();
  const cmds = [];
  const push = (c) => { if (c && !cmds.includes(c)) cmds.push(c); };

  if (/\bdf\s+-[a-z]*h\b|\bdf\s+-/i.test(text)) push('df -h');
  if (/\bnvidia-smi\b/i.test(text)) push('nvidia-smi');
  if (/\bfree\s+-[a-z]*h\b|\bfree\s+-/i.test(text)) push(platform === 'darwin' ? 'vm_stat' : 'free -h');
  if (/\bollama\s+list\b/i.test(text)) push('(command -v ollama >/dev/null 2>&1 && ollama list || curl -s http://127.0.0.1:8000/v1/models || echo no-local-runtime)');
  if (/\bollama\s+ps\b/i.test(text)) push('ollama ps');
  if (/\bgit\s+status\b/i.test(text)) push('git status -sb');
  if (/\bgit\s+log\b/i.test(text)) push('git log -n 5 --oneline');
  if (/\bgit\s+diff\b/i.test(text)) push('git diff --stat');
  if (/\bgit\s+branch\b/i.test(text)) push('git branch -a');
  if (/\bps\s+(?:aux|-ef|-e)\b/i.test(text)) push('ps aux | head -n 25');
  if (/\bls\s+-/i.test(text)) push('ls -la');
  if (/\buname\b/i.test(text)) push('uname -a');

  if (cmds.length === 0) {
    if (/(ổ\s*đĩa|dung\s*lượng|\bdisk\b)/i.test(lower)) push(platform === 'win32' ? 'powershell -NoProfile -Command "Get-PSDrive -PSProvider FileSystem"' : 'df -h');
    if (/(\bgpu\b|\bvram\b)/i.test(lower)) {
      push(platform === 'darwin' ? 'system_profiler SPDisplaysDataType' : 'nvidia-smi');
    }
    if (/(\bram\b|bộ\s*nhớ)/i.test(lower)) {
      push(platform === 'darwin' ? 'vm_stat' : (platform === 'win32' ? 'powershell -NoProfile -Command "Get-CimInstance Win32_OperatingSystem | Select-Object TotalVisibleMemorySize,FreePhysicalMemory"' : 'free -h'));
    }
    if (/\bollama\b|model\s+(?:ollama|đã\s*cài|trên\s+máy)/i.test(lower)) push('(command -v ollama >/dev/null 2>&1 && ollama list || curl -s http://127.0.0.1:8000/v1/models || echo no-local-runtime)');
    if (/(thư\s*mục|folder|directory)/i.test(lower)) push(platform === 'win32' ? 'dir' : 'ls -la');
    if (/(tiến\s*trình|process)/i.test(lower)) push(platform === 'win32' ? 'tasklist' : 'ps aux | head -n 25');
    if (/\bgit\b/i.test(lower)) push('git status -sb');
    if (/(?:daily[\s-]?task\w*|tự\s*tối\s*ưu|tự\s*tiến\s*hóa|self[\s-]?evolv\w*|evolver)/i.test(lower)) {
      push(`node -e "const fs=require('fs'),r=p=>{try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return null}};const dt=r('data/daily-tasks.json'),se=r('data/self-evolve.state.json'),ov=r('data/overnight-evolution-log.json');console.log(JSON.stringify({dailyTasks:(dt?.tasks||[]).map(t=>({id:t.id,enabled:t.enabled,status:t.lastStatus,preferred:t.preferredNodeIds||[],lastRunAt:t.lastRunAt})),recentRuns:(dt?.runs||[]).slice(0,5).map(x=>({taskId:x.taskId,status:x.status,node:x.targetNodeName,at:x.startedAt})),selfEvolveRuns:(se?.runs||[]).slice(-5).map(x=>({id:x.id,status:x.status,at:x.startedAt})),overnightLast:(ov?.cycles||[])[0]?{id:ov.cycles[0].id,ok:ov.cycles[0].ok,at:ov.cycles[0].at}:null},null,2))"`);
    }
    if (/(?:trạng\s*thái\s*(?:cụm|swarm|cluster)|cụm|swarm|cluster|topology|\bhealth\b)/i.test(lower)) {
      push('curl -s --max-time 4 http://127.0.0.1:48788/api/ai-bus/roster | head -c 4000');
    }
    if (/(?:phiên\s*bản|\bversion\b)/i.test(lower)) {
      push('node -p "require(\'./package.json\').version"');
    }
    if (/\blog\b/i.test(lower)) {
      push('git log -n 5 --oneline');
    }
  }

  return cmds.length > 0 ? cmds.join('; ') : (platform === 'win32' ? 'hostname' : 'uname -a; df -h');
}

const SELF_EVOLVE_DIRECTIVE_RE = /(?:tự\s*tiến\s*hóa\s*(?:toàn\s*diện|liên\s*tục|đi)|chạy\s+tự\s*tiến\s*hóa|tự\s*sửa\s*lỗi|auto[\s-]?heal|self[\s-]?heal)/i;
const EXPLICIT_STATUS_CHECK_RE = /(?:trạng\s*thái|\bstatus\b|\bxem\b|kiểm\s*tra\s+trạng\s*thái|check\s+status)/i;

export function evaluateForceDelegateGuard(instruction = '', options = {}) {
  try {
    const opts = (options && typeof options === 'object') ? options : {};
    const roster = Array.isArray(opts.roster) ? opts.roster : [];
    const fallbackNode = opts.fallbackNode || null;
    const retryCount = opts.retryCount;
    const maxRetries = opts.maxRetries;
    const safeRetryCount = Number.isInteger(retryCount) && retryCount >= 0 ? retryCount : 0;
    const resolvedMaxRetries = Number.isInteger(maxRetries) && maxRetries > 0 ? maxRetries : 3;
    if (safeRetryCount >= resolvedMaxRetries) {
      return {
        allow: false,
        forceDelegate: false,
        reason: 'DELEGATION_RETRY_LIMIT_EXCEEDED',
        matchedRule: 'MAX_RETRIES',
        targetNode: null,
        suggestedSubtasks: []
      };
    }

    const clean = typeof instruction === 'string' ? instruction.trim() : (instruction != null ? String(instruction).trim() : '');
    if (!clean) return { allow: true, forceDelegate: false, reason: '', matchedRule: null, targetNode: null, suggestedSubtasks: [] };

    const isExplanatoryQuestion = EXPLANATORY_QUESTION_RE.test(clean);
    if (SELF_EVOLVE_DIRECTIVE_RE.test(clean) && !EXPLICIT_STATUS_CHECK_RE.test(clean)) {
      return { allow: true, forceDelegate: false, reason: '', matchedRule: null, targetNode: null, suggestedSubtasks: [] };
    }

    const hasExplicitCmd = FORCE_DELEGATE_COMMAND_RE.test(clean);
    const hasRealInspect = REAL_NODE_INSPECTION_RE.test(clean);
    const safeRoster = Array.isArray(roster) ? roster.filter(Boolean) : [];
    const namedNode = matchNamedNode(clean, safeRoster);
    const hasNamedNodeCheck = Boolean(namedNode && NODE_ACTION_VERB_RE.test(clean) && !isExplanatoryQuestion);

    if (!hasExplicitCmd && !hasRealInspect && !hasNamedNodeCheck) {
      return { allow: true, forceDelegate: false, reason: '', matchedRule: null, targetNode: null, suggestedSubtasks: [] };
    }

    const safeFallback = (fallbackNode && typeof fallbackNode === 'object') ? fallbackNode : { nodeId: 'local', nodeName: 'Local Host', platform: process.platform };
    const targetNode = resolveTargetNodeFromPrompt(clean, safeRoster, safeFallback) || safeFallback;
    const command = deriveDeterministicShellCommand(clean, targetNode);
    return {
      allow: true,
      forceDelegate: true,
      reason: 'Yêu cầu kiểm tra thực tế/chạy lệnh trên node — bắt buộc mode="delegate" với engine="shell".',
      matchedRule: 'FORCE_DELEGATE_ANTIFABRICATION',
      targetNode,
      retryCount: safeRetryCount + 1,
      suggestedSubtasks: [
        {
          id: 'sub-1',
          type: 'shell_command',
          title: 'Chạy kiểm tra thực tế trên ' + (targetNode?.nodeName || 'host'),
          role: 'tester',
          deps: [],
          targetNodeId: targetNode?.nodeId || '',
          engine: 'shell',
          command,
          description: 'Thực thi lệnh kiểm tra thực tế theo yêu cầu: ' + command,
          instruction: command
        }
      ]
    };
  } catch (err) {
    return {
      allow: false,
      forceDelegate: false,
      reason: 'GUARD_EVALUATION_ERROR: ' + (err?.message || String(err)),
      matchedRule: 'ERROR',
      targetNode: null,
      suggestedSubtasks: []
    };
  }
}

export function countExecutedSubtasks(subtasks = []) {
  if (!Array.isArray(subtasks)) return 0;
  return subtasks.filter((s) => {
    if (!s || typeof s !== 'object') return false;
    const st = String(s.status || '').trim().toLowerCase();
    if (st && st !== 'pending' && st !== 'skipped') return true;
    if (Array.isArray(s.commandOutputs) && s.commandOutputs.length > 0) return true;
    return Number(s.durationMs) > 0;
  }).length;
}

export function hasSimulatedCheckStatusTable(text = '') {
  const fullText = String(text || '');
  const hasHeading = /kết\s*quả\s*kiểm\s*tra/i.test(fullText);
  const tables = extractMarkdownTables(fullText);
  for (const { header, body } of tables) {
    const hasOnlineOffline = /\b(?:offline|online)\b/i.test(body);
    if (!hasOnlineOffline) continue;
    if (/kết\s*quả\s*kiểm\s*tra/i.test(header)) return true;
    if (hasHeading && /(?:trạng\s*thái|status|kết\s*quả|máy|node|dịch\s*vụ|service)/i.test(header)) {
      return true;
    }
  }
  return false;
}

export function detectSimulatedCommandReport(text = '') {
  const s = String(text || '');
  if (!s.trim()) return false;
  return matchesSimulatedCommandOutput(s)
    || hasSimulatedSystemTable(s)
    || FAKE_EXECUTION_TRACE_RE.test(s)
    || hasSimulatedCheckStatusTable(s);
}

export function guardZeroSubtaskReply({ reply = '', executedSubtasks = 0, hasLiveTelemetry = false, instruction = '', mode = 'direct' } = {}) {
  const count = Math.max(0, Number(executedSubtasks) || 0);
  const raw = String(reply || '');
  if (count > 0) return { blocked: false, reply: raw, executedSubtasks: count, reason: '' };

  void mode;
  const isExplanatory = EXPLANATORY_QUESTION_RE.test(String(instruction || '').trim());
  const hasRawSimulated = matchesSimulatedCommandOutput(raw);
  const hasSimulatedTable = hasSimulatedSystemTable(raw);
  const hasFakeTrace = !isExplanatory && FAKE_EXECUTION_TRACE_RE.test(raw);
  const hasFakeCheckTable = !isExplanatory && !hasLiveTelemetry && hasSimulatedCheckStatusTable(raw);
  const shouldBlock = hasRawSimulated || hasFakeTrace || hasFakeCheckTable || (!hasLiveTelemetry && hasSimulatedTable);
  if (!shouldBlock) return { blocked: false, reply: raw, executedSubtasks: 0, reason: '' };

  return {
    blocked: true,
    executedSubtasks: 0,
    reason: 'SIMULATED_COMMAND_REPORT_BLOCKED',
    reply: '⚠️ **Chưa có lệnh hay subtask thực tế nào được thực thi (executedSubtasks = 0).**\n\nHệ thống đã chặn báo cáo giả lập kết quả kiểm tra để tránh bịa thông số. Phiên này chưa chạy lệnh kiểm tra thực tế — vui lòng nêu rõ lệnh hoặc node/dịch vụ cần kiểm tra để chạy lấy kết quả thật.'
  };
}
