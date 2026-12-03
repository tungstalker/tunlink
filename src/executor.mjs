import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { exec, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getEnhancedEnv } from './ai-models.mjs';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.next', 'dist', 'build', '.cache',
  '__pycache__', '.venv', 'venv', 'OllamaModels', 'Ollama', '.tunlink-staging'
]);

export function safeResolve(projectRoot, relPath) {
  const full = path.resolve(projectRoot, relPath);
  const rootNorm = path.resolve(projectRoot);
  if (full !== rootNorm && !full.startsWith(rootNorm + path.sep)) {
    throw new Error(`Path escapes project root: ${relPath}`);
  }
  return full;
}

export function listProjectFiles(projectRoot, maxFiles = 150) {
  const results = [];
  function walk(dir, depth) {
    if (depth > 4 || results.length >= maxFiles) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (IGNORE_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(projectRoot, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        results.push(rel + '/');
        walk(full, depth + 1);
      } else {
        results.push(rel);
      }
    }
  }
  walk(projectRoot, 0);
  return results;
}

export async function getGitSnapshot(projectRoot) {
  try {
    const env = getEnhancedEnv();
    const [{ stdout: status }, { stdout: diffStat }, { stdout: branch }] = await Promise.all([
      execFileAsync('git', ['status', '--short'], { cwd: projectRoot, timeout: 5000, windowsHide: true, env }),
      execFileAsync('git', ['diff', '--stat'], { cwd: projectRoot, timeout: 5000, windowsHide: true, env }),
      execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: projectRoot, timeout: 5000, windowsHide: true, env })
    ]);
    return {
      isGit: true,
      branch: branch.trim(),
      status: status.trim(),
      diffStat: diffStat.trim()
    };
  } catch {
    return { isGit: false, branch: null, status: '', diffStat: '' };
  }
}

export async function runShell(command, cwd, timeoutMs = 120000) {
  const env = getEnhancedEnv();
  try {
    const { stdout, stderr } = await execAsync(command, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env
    });
    return { exitCode: 0, stdout: (stdout || '').trim(), stderr: (stderr || '').trim() };
  } catch (err) {
    return {
      exitCode: typeof err.code === 'number' ? err.code : 1,
      stdout: (err.stdout || '').trim(),
      stderr: (err.stderr || err.message || '').trim()
    };
  }
}

export async function callOllamaChat(aiEndpoint, authHeaders, model, messages, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(authHeaders || {}) };
  const modelOpts = {
    temperature: typeof options.temperature === 'number' ? options.temperature : 0.2
  };
  // Only send num_ctx when explicitly configured (>0); 0/auto keeps Ollama's loaded context_length with zero model reload!
  const reqCtx = Number(options.numCtx);
  if (Number.isFinite(reqCtx) && reqCtx >= 1024) {
    modelOpts.num_ctx = Math.round(reqCtx);
  }

  const controller = new AbortController();
  const timeoutMs = Math.max(15000, Number(options.timeoutMs) || 300000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res;
  try {
    res = await fetch(aiEndpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        options: modelOpts
      })
    });
  } catch (err) {
    clearTimeout(timer);
    const detail = err?.name === 'AbortError'
      ? `Quá thời gian chờ (${Math.round(timeoutMs / 1000)}s)`
      : (err?.cause?.code || err?.cause?.message || err?.message || 'fetch failed');
    throw new Error(`Không kết nối được AI (${aiEndpoint}): ${detail}`);
  }
  clearTimeout(timer);

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`AI Hub error (${res.status}): ${text.slice(0, 300)}`);
  }
  const data = await res.json();
  return data.message?.content || data.choices?.[0]?.message?.content || '';
}

export function extractJsonObject(text) {
  const str = String(text || '');
  const fenced = str.match(/```json\s*([\s\S]*?)```/i) || str.match(/```\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : str;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

// Run ANY external AI Coding CLI: agy | claude | opencode | codex | gemini
// Supports optional `customEnv` for multi-account isolated profiles & API key rotation!
export async function runCliAgent({ engine, instruction, cwd, continueLast = false, timeoutMs = 300000, customEnv = null }) {
  const env = customEnv || getEnhancedEnv();
  const isWin = process.platform === 'win32';
  let bin = engine;
  let args = [];

  if (engine === 'agy') {
    bin = isWin ? 'agy.cmd' : 'agy';
    args = ['-p', instruction, '--mode', 'accept-edits', '--output-format', 'text'];
    if (continueLast) args.unshift('-c');
  } else if (engine === 'claude') {
    bin = isWin ? 'claude.cmd' : 'claude';
    args = ['-p', instruction, '--dangerously-skip-permissions'];
    if (continueLast) args.unshift('--continue');
  } else if (engine === 'opencode') {
    bin = isWin ? 'opencode.cmd' : 'opencode';
    args = ['run', instruction];
  } else if (engine === 'codex') {
    bin = isWin ? 'codex.cmd' : 'codex';
    args = ['exec', instruction];
  } else if (engine === 'gemini') {
    bin = isWin ? 'gemini.cmd' : 'gemini';
    args = ['-p', instruction, '--yolo'];
  } else if (engine === 'openclaw') {
    bin = isWin ? 'openclaw.cmd' : 'openclaw';
    args = ['agent', '--message', instruction];
  } else if (engine === 'hermes') {
    bin = isWin ? 'hermes.exe' : 'hermes';
    args = ['chat', '-q', instruction];
  } else {
    throw new Error(`Engine CLI không hỗ trợ: ${engine}`);
  }

  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      env
    });
    return {
      exitCode: 0,
      output: (stdout || '').trim() || (stderr || '').trim() || `${engine} đã hoàn thành tác vụ.`,
      logs: stderr ? [stderr.trim()] : []
    };
  } catch (err) {
    // Fallback on Windows when .cmd isn't resolved directly
    if (isWin && err.code === 'ENOENT') {
      const safeInstr = instruction.replace(/"/g, '\\"');
      let fullCmd = `${engine} "${safeInstr}"`;
      if (engine === 'agy') fullCmd = `agy ${continueLast ? '-c ' : ''}-p "${safeInstr}" --mode accept-edits --output-format text`;
      else if (engine === 'claude') fullCmd = `claude ${continueLast ? '--continue ' : ''}-p "${safeInstr}" --dangerously-skip-permissions`;
      else if (engine === 'opencode') fullCmd = `opencode run "${safeInstr}"`;
      else if (engine === 'codex') fullCmd = `codex exec "${safeInstr}"`;
      else if (engine === 'gemini') fullCmd = `gemini -p "${safeInstr}" --yolo`;
      try {
        const { stdout, stderr } = await execAsync(fullCmd, {
          cwd,
          timeout: timeoutMs,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          env
        });
        return {
          exitCode: 0,
          output: (stdout || stderr || `${engine} đã hoàn thành.`).trim(),
          logs: stderr ? [stderr.trim()] : []
        };
      } catch (shErr) {
        return {
          exitCode: typeof shErr.code === 'number' ? shErr.code : 1,
          output: (shErr.stdout || shErr.stderr || shErr.message || `Lỗi chạy ${engine}`).trim(),
          logs: shErr.stderr ? [shErr.stderr.trim()] : []
        };
      }
    }
    return {
      exitCode: typeof err.code === 'number' ? err.code : 1,
      output: (err.stdout || err.stderr || err.message || `Lỗi chạy ${engine}`).trim(),
      logs: err.stderr ? [err.stderr.trim()] : []
    };
  }
}

/**
 * Run CLI agent with automatic multi-account & multi-CLI rotation + rate-limit failover!
 */
export async function runCliWithRotation({
  requestedEngine = 'auto-rotate',
  instruction,
  cwd,
  continueLast = false,
  timeoutMs = 300000,
  aiPool = null,
  availableClis = []
}) {
  const logs = [];
  if (!aiPool) {
    const eng = requestedEngine === 'auto-rotate' ? (availableClis[0] || 'gemini') : requestedEngine;
    const res = await runCliAgent({ engine: eng, instruction, cwd, continueLast, timeoutMs });
    return { ...res, usedEngine: eng, usedAccount: null };
  }

  const plan = aiPool.buildCliRotationPlan({ requestedEngine, availableClis });
  if (plan.length === 0) {
    return {
      exitCode: 1,
      output: 'Không có phần mềm CLI nào khả dụng để xoay vòng trên máy này.',
      logs: ['Không có CLI khả dụng trong hàng xoay vòng.'],
      usedEngine: requestedEngine,
      usedAccount: null
    };
  }

  let lastRes = null;
  for (const step of plan) {
    const label = step.account ? `${step.engine} [${step.account.label}]` : `${step.engine} [mặc định]`;
    logs.push(`🔄 Xoay vòng thử: ${label}`);
    const t0 = Date.now();
    const customEnv = step.account ? aiPool.buildAccountEnv(step.account) : null;
    const res = await runCliAgent({
      engine: step.engine,
      instruction,
      cwd,
      continueLast: continueLast && !step.account,
      timeoutMs,
      customEnv
    });
    const dur = Date.now() - t0;
    const combinedText = `${res.output || ''}\n${(res.logs || []).join('\n')}`;
    const ok = res.exitCode === 0 && !/not recognized|command not found|ENOENT/i.test(combinedText);
    const { hitLimit } = aiPool.reportCliResult({
      engine: step.engine,
      accountId: step.account?.id || null,
      ok,
      output: combinedText,
      durationMs: dur
    });

    if (ok) {
      logs.push(`✅ Thành công với ${label} (${(dur / 1000).toFixed(1)}s)`);
      return {
        exitCode: 0,
        output: res.output,
        logs: [...logs, ...(res.logs || [])],
        usedEngine: step.engine,
        usedAccount: step.account?.label || null
      };
    }

    lastRes = res;
    logs.push(
      hitLimit
        ? `⏳ ${label} chạm giới hạn token/quota → đưa vào cooldown & chuyển sang mục kế tiếp`
        : `⚠️ ${label} lỗi (exit=${res.exitCode}) → thử phương án kế tiếp`
    );
  }

  return {
    exitCode: lastRes?.exitCode ?? 1,
    output: lastRes?.output || 'Tất cả CLI/tài khoản trong vòng xoay đều thất bại hoặc hết hạn mức.',
    logs,
    usedEngine: requestedEngine,
    usedAccount: null
  };
}

async function runLocalAiAgent({ projectRoot, instruction, aiEndpoint, authHeaders, model }) {
  const files = listProjectFiles(projectRoot, 120);
  const logs = [];
  const modifiedFiles = [];

  const systemPrompt = [
    'Bạn là TunLink Local Coding Agent đang làm việc trực tiếp trên dự án phần mềm.',
    'Luôn trả về DUY NHẤT một đối tượng JSON hợp lệ (không thêm văn bản ngoài JSON) theo một trong 4 hành động sau:',
    '1) Đọc file: {"action":"read_file","path":"đường/dẫn/tương/đối"}',
    '2) Ghi/tạo file: {"action":"write_file","path":"đường/dẫn/tương/đối","content":"toàn bộ nội dung mới"}',
    '3) Chạy lệnh kiểm tra (build/test/git): {"action":"run_cmd","command":"lệnh ngắn"}',
    '4) Hoàn thành và báo cáo: {"action":"done","summary":"tóm tắt ngắn gọn bằng tiếng Việt những gì đã làm"}',
    'Quy tắc an toàn: Không chạy git push, không xóa thư mục gốc, chỉ sửa đúng yêu cầu.'
  ].join('\n');

  const messages = [
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: `Yêu cầu từ người dùng:\n${instruction}\n\nCấu trúc file hiện có trong dự án:\n${files.join('\n')}`
    }
  ];

  const maxSteps = 8;
  let finalSummary = '';

  for (let step = 1; step <= maxSteps; step++) {
    const reply = await callOllamaChat(aiEndpoint, authHeaders, model, messages);
    messages.push({ role: 'assistant', content: reply });
    const actionObj = extractJsonObject(reply);

    if (!actionObj || !actionObj.action) {
      finalSummary = reply.trim();
      logs.push(`[Step ${step}] Trả lời trực tiếp từ Local AI.`);
      break;
    }

    if (actionObj.action === 'done') {
      finalSummary = actionObj.summary || 'Đã hoàn thành tác vụ.';
      logs.push(`[Step ${step}] Hoàn thành: ${finalSummary}`);
      break;
    }

    if (actionObj.action === 'read_file' && actionObj.path) {
      try {
        const target = safeResolve(projectRoot, actionObj.path);
        const content = fs.readFileSync(target, 'utf8').slice(0, 16000);
        logs.push(`[Step ${step}] Đọc file: ${actionObj.path}`);
        messages.push({ role: 'user', content: `Nội dung file ${actionObj.path}:\n\`\`\`\n${content}\n\`\`\`` });
      } catch (err) {
        logs.push(`[Step ${step}] Lỗi đọc ${actionObj.path}: ${err.message}`);
        messages.push({ role: 'user', content: `Không đọc được file ${actionObj.path}: ${err.message}` });
      }
      continue;
    }

    if (actionObj.action === 'write_file' && actionObj.path && typeof actionObj.content === 'string') {
      try {
        const target = safeResolve(projectRoot, actionObj.path);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, actionObj.content, 'utf8');
        if (!modifiedFiles.includes(actionObj.path)) modifiedFiles.push(actionObj.path);
        logs.push(`[Step ${step}] Đã ghi file: ${actionObj.path}`);
        messages.push({ role: 'user', content: `Đã ghi thành công file ${actionObj.path}. Tiếp tục hoặc trả về action "done".` });
      } catch (err) {
        logs.push(`[Step ${step}] Lỗi ghi ${actionObj.path}: ${err.message}`);
        messages.push({ role: 'user', content: `Lỗi ghi file ${actionObj.path}: ${err.message}` });
      }
      continue;
    }

    if (actionObj.action === 'run_cmd' && actionObj.command) {
      if (/\bgit\s+push\b/i.test(actionObj.command)) {
        logs.push(`[Step ${step}] Chặn lệnh bị cấm: ${actionObj.command}`);
        messages.push({ role: 'user', content: 'Lệnh git push bị chặn vì lý do an toàn. Hãy trả về action "done".' });
        continue;
      }
      logs.push(`[Step ${step}] Chạy lệnh: ${actionObj.command}`);
      const res = await runShell(actionObj.command, projectRoot, 60000);
      const out = `exit=${res.exitCode}\nstdout:\n${res.stdout.slice(0, 4000)}\nstderr:\n${res.stderr.slice(0, 2000)}`;
      messages.push({ role: 'user', content: `Kết quả lệnh:\n${out}` });
      continue;
    }

    finalSummary = reply.trim();
    break;
  }

  return {
    output: finalSummary || logs.join('\n'),
    logs,
    modifiedFiles
  };
}

// =========================================================
// Distributed Swarm Worker (Runs on ANY remote machine & returns file patches back to Host!)
// =========================================================
function snapshotDirHashes(rootDir) {
  const map = new Map();
  function walk(dir, depth) {
    if (depth > 5) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (IGNORE_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile()) {
        try {
          const buf = fs.readFileSync(full);
          if (buf.length <= 2 * 1024 * 1024) {
            const rel = path.relative(rootDir, full).replace(/\\/g, '/');
            const hash = crypto.createHash('sha256').update(buf).digest('hex');
            map.set(rel, { hash, full });
          }
        } catch {}
      }
    }
  }
  walk(rootDir, 0);
  return map;
}

export async function runIsolatedWorkerSubtask({
  instruction,
  projectTree = [],
  filesContext = [],
  targetFiles = [],
  engine = 'local-ai',
  model = '',
  config,
  aiPool = null,
  availableClis = [],
  callExternalApiFn = null
}) {
  const startedAt = Date.now();
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-worker-'));

  try {
    // Materialize context files into staging directory
    for (const f of filesContext) {
      if (!f?.path || typeof f.content !== 'string') continue;
      const dst = safeResolve(stageDir, f.path);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, f.content, 'utf8');
    }

    const before = snapshotDirHashes(stageDir);
    let output = '';
    let exitCode = 0;
    let resolvedModel = model;
    const logs = [];

    const runApiWorkerPrompt = async (chatFn, labelModel) => {
      const contextBlock = filesContext
        .map((f) => `--- FILE: ${f.path} ---\n${String(f.content || '').slice(0, 14000)}`)
        .join('\n\n');

      const systemPrompt = [
        'Bạn là AI Worker trong mạng lưới TunLink Swarm đang phát triển một phần công việc của dự án.',
        'Hãy trả về DUY NHẤT một đối tượng JSON hợp lệ theo đúng cấu trúc sau:',
        '{',
        '  "summary": "Tóm tắt ngắn gọn tiếng Việt kết quả đã viết/sửa",',
        '  "files": [',
        '    { "path": "đường/dẫn/tương/đối/file", "content": "TOÀN BỘ nội dung file mới hoặc đã chỉnh sửa" }',
        '  ]',
        '}',
        'Nếu tác vụ chỉ yêu cầu phân tích/trả lời mà không cần sửa file, để "files": [] và viết câu trả lời chi tiết trong "summary".'
      ].join('\n');

      const userPrompt = [
        `Nhiệm vụ được giao:\n${instruction}`,
        targetFiles.length > 0 ? `File mục tiêu cần tạo/sửa:\n${targetFiles.join('\n')}` : '',
        projectTree.length > 0 ? `Cấu trúc thư mục dự án host:\n${projectTree.slice(0, 120).join('\n')}` : '',
        contextBlock ? `Nội dung các file liên quan:\n${contextBlock}` : ''
      ].filter(Boolean).join('\n\n');

      const reply = await chatFn([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]);

      const parsed = extractJsonObject(reply);
      if (parsed && Array.isArray(parsed.files)) {
        output = parsed.summary || 'Đã hoàn thành công việc.';
        for (const f of parsed.files) {
          if (!f?.path || typeof f.content !== 'string') continue;
          const dst = safeResolve(stageDir, f.path);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.writeFileSync(dst, f.content, 'utf8');
          logs.push(`Tạo/cập nhật: ${f.path}`);
        }
      } else {
        output = String(reply || '').trim();
      }
      if (labelModel) resolvedModel = labelModel;
    };

    if (engine === 'external-api') {
      if (!callExternalApiFn && !aiPool) {
        throw new Error('Chưa cấu hình External API Pool.');
      }
      await runApiWorkerPrompt(async (msgs) => {
        const r = callExternalApiFn
          ? await callExternalApiFn({ messages: msgs, model })
          : await aiPool.callExternalApi({ messages: msgs, model });
        resolvedModel = `${r.providerName || r.provider}: ${r.model}`;
        logs.push(`☁️ External API: ${resolvedModel} (~${r.estTokens || 0} tok)`);
        return r.reply;
      });
    } else if (engine === 'local-ai') {
      const useModel = model || config.activeModel || config.defaultModel || 'qwen3.6';
      await runApiWorkerPrompt(
        (msgs) => callOllamaChat(`${config.ollamaUrl}/api/chat`, null, useModel, msgs, { numCtx: config?.ollamaNumCtx || 0 }),
        useModel
      );
    } else if (engine === 'auto-rotate' || ['agy', 'claude', 'opencode', 'codex', 'gemini'].includes(engine)) {
      const fullPrompt = [
        instruction,
        targetFiles.length > 0 ? `\nFile mục tiêu: ${targetFiles.join(', ')}` : '',
        projectTree.length > 0 ? `\nCấu trúc tổng thể dự án host:\n${projectTree.slice(0, 80).join('\n')}` : ''
      ].join('\n');
      const cliRes = await runCliWithRotation({
        requestedEngine: engine,
        instruction: fullPrompt,
        cwd: stageDir,
        timeoutMs: 300000,
        aiPool,
        availableClis
      });
      exitCode = cliRes.exitCode;
      output = cliRes.output;
      logs.push(...(cliRes.logs || []));
      resolvedModel = cliRes.usedAccount ? `${cliRes.usedEngine} (${cliRes.usedAccount})` : (cliRes.usedEngine || engine);

      // Seamless fallback to External API if all CLIs hit quota/unavailable and fallback is enabled!
      if (exitCode !== 0 && aiPool?.vault?.rotation?.fallbackToExternalApi && (callExternalApiFn || aiPool.getPublicState().activeApiCount > 0)) {
        try {
          logs.push('☁️ Tất cả CLI bận/hết quota → tự động chuyển sang External API Pool...');
          await runApiWorkerPrompt(async (msgs) => {
            const r = callExternalApiFn
              ? await callExternalApiFn({ messages: msgs, model })
              : await aiPool.callExternalApi({ messages: msgs, model });
            resolvedModel = `Fallback API: ${r.providerName || r.provider} (${r.model})`;
            return r.reply;
          });
          exitCode = 0;
        } catch (fbErr) {
          logs.push(`⚠️ Fallback External API thất bại: ${fbErr.message}`);
        }
      }
    } else {
      const shRes = await runShell(instruction, stageDir, 120000);
      exitCode = shRes.exitCode;
      output = [shRes.stdout, shRes.stderr].filter(Boolean).join('\n--- STDERR ---\n') || '(Không có output)';
    }

    // Collect every created or changed file in stageDir to sync back to Host project!
    const after = snapshotDirHashes(stageDir);
    const patches = [];
    for (const [rel, info] of after.entries()) {
      const prev = before.get(rel);
      if (!prev || prev.hash !== info.hash) {
        try {
          const buf = fs.readFileSync(info.full);
          if (!buf.subarray(0, 2048).includes(0)) {
            patches.push({ path: rel, content: buf.toString('utf8') });
          }
        } catch {}
      }
    }

    return {
      ok: exitCode === 0,
      exitCode,
      engine,
      model: resolvedModel || (engine === 'local-ai' ? (model || config.activeModel || config.defaultModel) : engine),
      output,
      logs,
      patches,
      durationMs: Date.now() - startedAt
    };
  } finally {
    try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
  }
}

export async function executeTaskLocally({
  project,
  engine,
  model,
  instruction,
  continueLast,
  aiHub,
  config,
  aiPool = null,
  availableClis = [],
  callExternalApiFn = null
}) {
  const projectRoot = project?.path || os.homedir();
  if (!fs.existsSync(projectRoot)) {
    throw new Error(`Thư mục không tồn tại: ${projectRoot}`);
  }

  const startedAt = Date.now();
  let result = { output: '', logs: [], modifiedFiles: [], exitCode: 0 };

  if (engine === 'external-api') {
    const r = callExternalApiFn
      ? await callExternalApiFn({ prompt: instruction, model })
      : await aiPool.callExternalApi({ prompt: instruction, model });
    result.output = r.reply;
    result.logs = [`☁️ External API: ${r.providerName || r.provider} (${r.model}) • ~${r.estTokens || 0} tok`];
  } else if (engine === 'auto-rotate' || ['agy', 'claude', 'opencode', 'codex', 'gemini'].includes(engine)) {
    const cliRes = await runCliWithRotation({
      requestedEngine: engine,
      instruction,
      cwd: projectRoot,
      continueLast,
      aiPool,
      availableClis
    });
    result.exitCode = cliRes.exitCode;
    result.output = cliRes.output;
    result.logs = cliRes.logs;

    if (result.exitCode !== 0 && aiPool?.vault?.rotation?.fallbackToExternalApi && (callExternalApiFn || aiPool.getPublicState().activeApiCount > 0)) {
      try {
        const r = callExternalApiFn
          ? await callExternalApiFn({ prompt: instruction, model })
          : await aiPool.callExternalApi({ prompt: instruction, model });
        result.exitCode = 0;
        result.output = r.reply;
        result.logs.push(`☁️ Đã tự động chuyển sang External API: ${r.providerName || r.provider} (${r.model})`);
      } catch {}
    }
  } else if (engine === 'shell') {
    const shRes = await runShell(instruction, projectRoot, 120000);
    result.exitCode = shRes.exitCode;
    result.output = [shRes.stdout, shRes.stderr].filter(Boolean).join('\n--- STDERR ---\n') || '(Không có output)';
  } else {
    if (!aiHub) {
      throw new Error('Chưa tìm thấy máy nào đã liên kết đang chạy Ollama Local AI.');
    }
    const useModel = model || aiHub.model || config.activeModel || config.defaultModel || 'qwen3.6';
    const aiRes = await runLocalAiAgent({
      projectRoot,
      instruction,
      aiEndpoint: aiHub.chatUrl,
      authHeaders: aiHub.isRemote ? aiHub.authHeaders : null,
      model: useModel
    });
    result.output = aiRes.output;
    result.logs = aiRes.logs;
    result.modifiedFiles = aiRes.modifiedFiles;
  }

  const git = project?.id === '__system__' ? { isGit: false, branch: null, status: '', diffStat: '' } : await getGitSnapshot(projectRoot);
  return {
    ...result,
    git,
    durationMs: Date.now() - startedAt
  };
}
