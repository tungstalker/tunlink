import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.next', 'dist', 'build', '.cache',
  '__pycache__', '.venv', 'venv', 'OllamaModels', 'Ollama'
]);

function safeResolve(projectRoot, relPath) {
  const full = path.resolve(projectRoot, relPath);
  const rootNorm = path.resolve(projectRoot);
  if (full !== rootNorm && !full.startsWith(rootNorm + path.sep)) {
    throw new Error(`Path escapes project root: ${relPath}`);
  }
  return full;
}

function listProjectFiles(projectRoot, maxFiles = 120) {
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

async function getGitSnapshot(projectRoot) {
  try {
    const [{ stdout: status }, { stdout: diffStat }, { stdout: branch }] = await Promise.all([
      execFileAsync('git', ['status', '--short'], { cwd: projectRoot, timeout: 5000, windowsHide: true }),
      execFileAsync('git', ['diff', '--stat'], { cwd: projectRoot, timeout: 5000, windowsHide: true }),
      execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: projectRoot, timeout: 5000, windowsHide: true })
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

async function runShell(command, cwd, timeoutMs = 120000) {
  const shell = process.platform === 'win32' ? 'cmd.exe' : 'sh';
  const args = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', command];
  try {
    const { stdout, stderr } = await execFileAsync(shell, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true
    });
    return { exitCode: 0, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    return {
      exitCode: typeof err.code === 'number' ? err.code : 1,
      stdout: (err.stdout || '').trim(),
      stderr: (err.stderr || err.message || '').trim()
    };
  }
}

async function callOllamaChat(aiEndpoint, authHeaders, model, messages) {
  const headers = { 'Content-Type': 'application/json', ...(authHeaders || {}) };

  const res = await fetch(aiEndpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      messages,
      stream: false,
      options: { num_ctx: 16384, temperature: 0.2 }
    })
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`AI Hub error (${res.status}): ${text.slice(0, 300)}`);
  }
  const data = await res.json();
  return data.message?.content || data.choices?.[0]?.message?.content || '';
}

function extractJsonObject(text) {
  const fenced = text.match(/```json\s*([\s\S]*?)```/i) || text.match(/```\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function runLocalAiAgent({ projectRoot, instruction, aiEndpoint, authHeaders, model }) {
  const files = listProjectFiles(projectRoot, 100);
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

  const maxSteps = 6;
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
        const content = fs.readFileSync(target, 'utf8').slice(0, 12000);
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
        modifiedFiles.push(actionObj.path);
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

export async function executeTaskLocally({ project, engine, instruction, continueLast, aiHub, config }) {
  const projectRoot = project?.path || os.homedir();
  if (!fs.existsSync(projectRoot)) {
    throw new Error(`Thư mục không tồn tại: ${projectRoot}`);
  }

  const startedAt = Date.now();
  let result = { output: '', logs: [], modifiedFiles: [], exitCode: 0 };

  if (engine === 'agy') {
    const args = ['-p', instruction, '--mode', 'accept-edits', '--output-format', 'text'];
    if (continueLast) args.unshift('-c');
    const cmd = process.platform === 'win32' ? 'agy.cmd' : 'agy';
    try {
      const { stdout, stderr } = await execFileAsync(cmd, args, {
        cwd: projectRoot,
        timeout: 300000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true
      });
      result.output = stdout.trim() || stderr.trim() || 'Antigravity CLI đã thực thi xong.';
      result.logs = stderr ? [stderr.trim()] : [];
    } catch (err) {
      if (process.platform === 'win32' && err.code === 'ENOENT') {
        const safeInstr = instruction.replace(/"/g, '\\"');
        const fullCmd = `agy ${continueLast ? '-c ' : ''}-p "${safeInstr}" --mode accept-edits --output-format text`;
        const shRes = await runShell(fullCmd, projectRoot, 300000);
        result.exitCode = shRes.exitCode;
        result.output = shRes.stdout || shRes.stderr;
      } else {
        result.exitCode = 1;
        result.output = (err.stdout || err.stderr || err.message || 'Lỗi chạy agy').trim();
      }
    }
  } else if (engine === 'shell') {
    const shRes = await runShell(instruction, projectRoot, 120000);
    result.exitCode = shRes.exitCode;
    result.output = [shRes.stdout, shRes.stderr].filter(Boolean).join('\n--- STDERR ---\n') || '(Không có output)';
  } else {
    if (!aiHub) {
      throw new Error('Chưa tìm thấy máy nào đã liên kết đang chạy Ollama Local AI.');
    }
    const model = aiHub.model || config.defaultModel || 'qwen3.6';
    const aiRes = await runLocalAiAgent({
      projectRoot,
      instruction,
      aiEndpoint: aiHub.chatUrl,
      authHeaders: aiHub.isRemote ? aiHub.authHeaders : null,
      model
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
