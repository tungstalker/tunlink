import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';
import { isDestructiveCommand } from './studio-products.mjs';

export const STUDIO_WORKFLOW_TEMPLATES = [
  {
    id: 'video-ai-pipeline',
    productId: 'video',
    icon: '🎬',
    title: 'Pipeline Video AI 1-Prompt',
    description: 'Tạo kịch bản phân cảnh + gợi ý Edge-TTS/FFmpeg và xuất file kịch bản vào thư mục Dự án / NAS.',
    samplePrompt: 'Tạo video 45 giây giới thiệu AI chạy Local trên TunLink, có lời thoại tiếng Việt tự nhiên và lệnh FFmpeg ghép cảnh.',
    defaultSteps: [
      {
        id: 'step-script',
        title: 'Sinh kịch bản & storyboard phân cảnh',
        action: 'ai_generate',
        params: {
          systemPrompt: 'Bạn là Đạo diễn Video AI. Viết kịch bản ngắn gọn gồm: Tiêu đề, Hook, Bảng phân cảnh chi tiết và lời thoại voice-over tiếng Việt.'
        }
      },
      {
        id: 'step-tts-script',
        title: 'Trích xuất lời thoại & lệnh Edge-TTS / FFmpeg',
        action: 'ai_generate',
        params: {
          systemPrompt: 'Dựa vào kịch bản vừa tạo, hãy trích xuất riêng phần lời thoại sạch để chạy Edge-TTS và gợi ý lệnh FFmpeg hoàn chỉnh.',
          usePrevOutput: true
        }
      },
      {
        id: 'step-export',
        title: 'Xuất kịch bản vào thư mục Export dự án / NAS',
        action: 'export_file',
        params: {
          filename: 'video_storyboard.md',
          mimeType: 'text/markdown',
          sourceStep: 'step-script'
        }
      }
    ]
  },
  {
    id: 'game-blender-pipeline',
    productId: 'game',
    icon: '🎮',
    title: 'Pipeline Game & Blender bpy 1-Prompt',
    description: 'Thiết kế thông số asset/scene 3D, sinh script Python Blender (bpy) và xuất file .py vào dự án.',
    samplePrompt: 'Thiết kế một trạm năng lượng sci-fi phát sáng neon trong Blender 3D (bpy) kèm ánh sáng 3 điểm và camera.',
    defaultSteps: [
      {
        id: 'step-gdd',
        title: 'Thiết kế cấu trúc Scene & Asset 3D',
        action: 'ai_generate',
        params: {
          systemPrompt: 'Bạn là Lead Game & 3D Technical Artist. Tóm tắt thông số hình học, vật liệu, ánh sáng và camera cho asset 3D.'
        }
      },
      {
        id: 'step-bpy',
        title: 'Sinh mã Python Blender (import bpy)',
        action: 'ai_generate',
        params: {
          systemPrompt: 'Chỉ xuất code Python sạch cho Blender 4.x (`import bpy`), có thể chạy headless `blender -b --python`.',
          usePrevOutput: true
        }
      },
      {
        id: 'step-export-py',
        title: 'Lưu script Blender (.py) vào Dự án / NAS',
        action: 'export_file',
        params: {
          filename: 'blender_scene.py',
          mimeType: 'text/x-python',
          sourceStep: 'step-bpy',
          stripCodeFences: true
        }
      }
    ]
  },
  {
    id: 'admin-fleet-audit',
    productId: 'admin',
    icon: '🛡️',
    title: 'Kiểm tra sức khỏe Swarm & Báo cáo SRE',
    description: 'Thu thập danh sách node Swarm, chạy lệnh kiểm tra an toàn (RAM/Disk) và xuất báo cáo SRE.',
    samplePrompt: 'Kiểm tra tình trạng bộ nhớ, ổ đĩa của cụm máy Swarm và đề xuất tối ưu tài nguyên.',
    defaultSteps: [
      {
        id: 'step-nodes',
        title: 'Quét trạng thái node trong Swarm',
        action: 'mcp_list_nodes',
        params: {}
      },
      {
        id: 'step-sys',
        title: 'Chạy kiểm tra an toàn RAM & Ổ đĩa',
        action: 'run_command',
        params: { command: 'uname -a && free -h && df -hT | head -n 10' }
      },
      {
        id: 'step-report',
        title: 'AI SRE tổng hợp phân tích & runbook',
        action: 'ai_generate',
        params: {
          systemPrompt: 'Bạn là Senior SRE. Phân tích telemetry vừa thu thập, nêu cảnh báo (nếu có) và đề xuất hành động ngắn gọn.',
          usePrevOutput: true
        }
      },
      {
        id: 'step-export-rep',
        title: 'Lưu báo cáo SRE vào Dự án / NAS',
        action: 'export_file',
        params: {
          filename: 'swarm_audit_report.md',
          mimeType: 'text/markdown',
          sourceStep: 'step-report'
        }
      }
    ]
  },
  {
    id: 'openmotion-storyboard',
    productId: 'openmotion',
    icon: '🎞️',
    title: 'Tạo Motion.md 1-Prompt cho OpenMotion',
    description: 'Sinh file đặc tả Motion.md nhiều phân cảnh và lưu trực tiếp vào thư mục dự án.',
    samplePrompt: 'Tạo file Motion.md 4 phân cảnh giới thiệu tính năng AI Swarm của TunLink phong cách hiện đại.',
    defaultSteps: [
      {
        id: 'step-motion',
        title: 'Sinh kịch bản đặc tả Motion.md',
        action: 'ai_generate',
        params: {
          systemPrompt: 'Bạn là chuyên gia Motion Graphics. Viết file Motion.md rõ ràng theo từng shot, timing, transition và typography.'
        }
      },
      {
        id: 'step-export-md',
        title: 'Lưu Motion.md vào Dự án / NAS',
        action: 'export_file',
        params: {
          filename: 'Motion.md',
          mimeType: 'text/markdown',
          sourceStep: 'step-motion'
        }
      }
    ]
  },
  {
    id: 'bridge-batch-render',
    productId: 'bridge',
    icon: '🌉',
    title: 'Chuẩn bị & Kiểm tra Job Studio Bridge',
    description: 'Kiểm tra app trên Studio Bridge, tạo cấu hình job MCP và xuất manifest job.',
    samplePrompt: 'Kiểm tra Studio Bridge đang kết nối và tạo cấu hình job mẫu cho Blender/FFmpeg.',
    defaultSteps: [
      {
        id: 'step-apps',
        title: 'Kiểm tra Bridge & app cài đặt',
        action: 'companion_dispatch',
        params: { app: 'ops', action: 'check', args: {} }
      },
      {
        id: 'step-plan-job',
        title: 'Sinh cấu hình job MCP JSON',
        action: 'ai_generate',
        params: {
          systemPrompt: 'Tạo hướng dẫn ngắn + JSON payload chuẩn cho `tunlink_companion_dispatch` theo yêu cầu người dùng.',
          usePrevOutput: true
        }
      },
      {
        id: 'step-export-job',
        title: 'Lưu cấu hình job vào Dự án',
        action: 'export_file',
        params: {
          filename: 'bridge_job_plan.md',
          mimeType: 'text/markdown',
          sourceStep: 'step-plan-job'
        }
      }
    ]
  }
];

function stripCodeFence(text = '') {
  const raw = String(text || '').trim();
  const match = raw.match(/```(?:[a-zA-Z0-9_-]+)?\s*\n([\s\S]*?)```/);
  return match ? match[1].trim() : raw;
}

function buildFallbackSteps(productId, prompt) {
  const tpl = STUDIO_WORKFLOW_TEMPLATES.find((t) => t.productId === productId) || STUDIO_WORKFLOW_TEMPLATES[0];
  return tpl.defaultSteps.map((s) => ({
    id: s.id,
    title: s.title,
    action: s.action,
    params: { ...(s.params || {}), promptHint: prompt }
  }));
}

export async function planWorkflowFromPrompt({
  productId = 'video',
  prompt = '',
  templateId = '',
  attachments = [],
  routing = null,
  askLocalAiFn = null
} = {}) {
  const cleanProd = String(productId || 'video').trim().toLowerCase() || 'video';
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) {
    throw new Error('Vui lòng nhập prompt để lập kế hoạch Workflow.');
  }

  const chosenTpl = templateId
    ? STUDIO_WORKFLOW_TEMPLATES.find((t) => t.id === templateId)
    : STUDIO_WORKFLOW_TEMPLATES.find((t) => t.productId === cleanProd);

  let steps = null;
  let plannerSource = 'template';

  if (!templateId && typeof askLocalAiFn === 'function') {
    try {
      const aiRes = await Promise.race([
        askLocalAiFn(
          `Return ONLY valid JSON array of 2-4 steps for product="${cleanProd}" given user prompt: "${cleanPrompt.slice(0, 300)}". Each step object: {"id":"step-1","title":"short Vietnamese title","action":"ai_generate|mcp_list_nodes|run_command|export_file","params":{"systemPrompt":"...","filename":"...","command":"..."}}. Never use destructive commands.`
        ),
        new Promise((_, reject) => setTimeout(() => reject(new Error('PLANNER_TIMEOUT')), 8000))
      ]);
      const rawReply = String(aiRes?.reply || aiRes || '');
      const jsonMatch = rawReply.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const validActions = new Set(['ai_generate', 'mcp_list_nodes', 'run_command', 'companion_dispatch', 'export_file']);
          const safeSteps = parsed
            .slice(0, 6)
            .filter((s) => s && validActions.has(s.action))
            .map((s, idx) => {
              if (s.action === 'run_command' && isDestructiveCommand(s.params?.command || '')) {
                return {
                  id: String(s.id || `step-${idx + 1}`),
                  title: String(s.title || 'Kiểm tra hệ thống an toàn'),
                  action: 'ai_generate',
                  params: { systemPrompt: 'Đề xuất lệnh an toàn, không chạy lệnh phá hủy.' }
                };
              }
              return {
                id: String(s.id || `step-${idx + 1}`),
                title: String(s.title || `Bước ${idx + 1}`).slice(0, 80),
                action: s.action,
                params: s.params && typeof s.params === 'object' ? { ...s.params } : {}
              };
            });
          if (safeSteps.length > 0) {
            steps = safeSteps;
            plannerSource = 'local-ai';
          }
        }
      }
    } catch {}
  }

  if (!steps) {
    steps = chosenTpl
      ? chosenTpl.defaultSteps.map((s) => ({ id: s.id, title: s.title, action: s.action, params: { ...(s.params || {}) } }))
      : buildFallbackSteps(cleanProd, cleanPrompt);
    plannerSource = chosenTpl ? `template:${chosenTpl.id}` : 'default';
  }

  return {
    id: `wfplan-${crypto.randomBytes(5).toString('hex')}`,
    productId: cleanProd,
    templateId: chosenTpl?.id || '',
    title: chosenTpl?.title || `Workflow ${cleanProd.toUpperCase()}`,
    prompt: cleanPrompt,
    attachmentsCount: Array.isArray(attachments) ? attachments.length : 0,
    routingSummary: routing ? `${routing.exportTarget?.kind || 'local'}:${routing.exportTarget?.relPath || 'exports'}` : 'local:exports',
    plannerSource,
    steps
  };
}

export class StudioWorkflowManager {
  constructor({ dataDir = DATA_DIR, maxSaved = 80, maxRuns = 80 } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.storePath = path.join(this.dataDir, 'studio-workflows.json');
    this.maxSaved = Math.max(20, Number(maxSaved) || 80);
    this.maxRuns = Math.max(20, Number(maxRuns) || 80);
    this.state = this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.storePath)) return { saved: [], runs: [] };
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      return {
        saved: Array.isArray(parsed?.saved) ? parsed.saved : [],
        runs: Array.isArray(parsed?.runs) ? parsed.runs : []
      };
    } catch {
      return { saved: [], runs: [] };
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    const tmp = `${this.storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.storePath);
  }

  listTemplates(productId = '') {
    const cleanProd = String(productId || '').trim().toLowerCase();
    return cleanProd
      ? STUDIO_WORKFLOW_TEMPLATES.filter((t) => t.productId === cleanProd)
      : [...STUDIO_WORKFLOW_TEMPLATES];
  }

  listSavedAutomations(productId = '') {
    const cleanProd = String(productId || '').trim().toLowerCase();
    return cleanProd
      ? this.state.saved.filter((a) => a.productId === cleanProd)
      : [...this.state.saved];
  }

  saveAutomation({ name = '', productId = 'video', projectId = 'default', prompt = '', templateId = '', steps = [] } = {}) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) throw new Error('Thiếu prompt để lưu Automation.');
    const item = {
      id: `auto-${crypto.randomBytes(5).toString('hex')}`,
      name: String(name || cleanPrompt.slice(0, 46)).trim().slice(0, 80),
      productId: String(productId || 'video').trim().toLowerCase(),
      projectId: String(projectId || 'default').trim(),
      templateId: String(templateId || '').trim(),
      prompt: cleanPrompt,
      steps: Array.isArray(steps) ? steps : [],
      createdAt: new Date().toISOString()
    };
    this.state.saved.unshift(item);
    if (this.state.saved.length > this.maxSaved) this.state.saved.length = this.maxSaved;
    this._save();
    return item;
  }

  deleteAutomation(id) {
    const before = this.state.saved.length;
    this.state.saved = this.state.saved.filter((a) => a.id !== String(id || '').trim());
    if (this.state.saved.length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  listRuns({ projectId = '', productId = '', limit = 25 } = {}) {
    const cap = Math.max(1, Math.min(100, Number(limit) || 25));
    return this.state.runs
      .filter((r) => (!projectId || r.projectId === projectId) && (!productId || r.productId === productId))
      .slice(0, cap);
  }

  getRun(runId) {
    return this.state.runs.find((r) => r.id === String(runId || '').trim()) || null;
  }

  async executeWorkflow({
    plan,
    projectId = 'default',
    productId = 'video',
    attachments = [],
    nodeId = '',
    projects = [],
    cloudHub = null,
    nasHost = null,
    storageManager = null,
    mcpCtx = null,
    onProgress = null
  } = {}) {
    if (!plan || !Array.isArray(plan.steps) || plan.steps.length === 0) {
      throw new Error('Kế hoạch Workflow không có bước thực thi.');
    }
    const runRecord = {
      id: `wfrun-${crypto.randomBytes(6).toString('hex')}`,
      planId: plan.id || '',
      title: plan.title || 'Studio Automation',
      projectId,
      productId: plan.productId || productId,
      prompt: plan.prompt || '',
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      stepResults: [],
      exportedFiles: [],
      error: ''
    };

    const outputsByStep = new Map();
    let prevOutputText = '';
    const attachmentContext = Array.isArray(attachments) && attachments.length > 0
      ? `\nTệp đính kèm đầu vào: ${attachments.map((a) => `${a.filename} (${a.savedLocation || a.relPath || ''})`).join(', ')}`
      : '';

    try {
      for (let i = 0; i < plan.steps.length; i += 1) {
        const step = plan.steps[i];
        const params = step.params && typeof step.params === 'object' ? step.params : {};
        if (typeof onProgress === 'function') {
          try { onProgress({ index: i, total: plan.steps.length, step }); } catch {}
        }

        let stepText = '';
        let stepMeta = {};

        if (step.action === 'ai_generate') {
          if (!mcpCtx || typeof mcpCtx.callAi !== 'function') {
            throw new Error('AI engine chưa được gắn vào MCP context.');
          }
          const promptText = params.usePrevOutput && prevOutputText
            ? `Yêu cầu gốc: ${plan.prompt}${attachmentContext}\n\nKết quả bước trước:\n${prevOutputText.slice(0, 6000)}`
            : `${plan.prompt}${attachmentContext}`;
          const out = await mcpCtx.callAi({
            product: runRecord.productId,
            systemPrompt: String(params.systemPrompt || ''),
            prompt: promptText,
            nodeId: String(nodeId || params.nodeId || '')
          });
          if (out?.ok === false) {
            throw new Error(out.error || 'AI generation failed');
          }
          stepText = String(out?.reply || '');
          stepMeta = { engine: out?.engine || 'local-ai', model: out?.model || '' };
        } else if (step.action === 'mcp_list_nodes') {
          const nodes = mcpCtx && typeof mcpCtx.getLinkedNodes === 'function'
            ? await mcpCtx.getLinkedNodes()
            : [];
          const summary = nodes.map((n) => ({
            nodeId: n.nodeId,
            nodeName: n.nodeName,
            online: Boolean(n.online),
            gpu: n.gpu?.name || '',
            ramGb: n.ram?.totalGb || 0
          }));
          stepText = JSON.stringify(summary, null, 2);
          stepMeta = { nodeCount: summary.length };
        } else if (step.action === 'run_command') {
          const cmd = String(params.command || '').trim();
          if (!cmd) throw new Error('Thiếu lệnh shell ở bước run_command.');
          if (isDestructiveCommand(cmd)) {
            throw new Error(`Lệnh bị chặn bởi bộ lọc an toàn: "${cmd}"`);
          }
          if (!mcpCtx || typeof mcpCtx.runNodeCommand !== 'function') {
            throw new Error('Không có terminal runner trong MCP context.');
          }
          const out = await mcpCtx.runNodeCommand({ nodeId, command: cmd, cwd: String(params.cwd || '') });
          if (out?.ok === false) {
            throw new Error(out.error || out.stderr || 'Command failed');
          }
          stepText = String(out?.stdout || out?.stderr || JSON.stringify(out));
        } else if (step.action === 'companion_dispatch') {
          const cm = mcpCtx?.companionManager;
          const onlineBridge = cm ? cm.listCompanions().find((c) => c.online) : null;
          if (onlineBridge && cm) {
            const job = cm.enqueueJob({
              companionId: onlineBridge.id,
              product: runRecord.productId,
              app: String(params.app || 'ops'),
              action: String(params.action || 'check'),
              args: params.args || {}
            });
            stepText = `Đã gửi job ${job.id} tới Studio Bridge "${onlineBridge.name}".`;
            stepMeta = { mode: 'bridge-queued', jobId: job.id };
          } else if (mcpCtx && typeof mcpCtx.runLocalStudioAction === 'function') {
            const out = await mcpCtx.runLocalStudioAction({
              product: runRecord.productId,
              app: String(params.app || 'ops'),
              action: String(params.action || 'check'),
              args: params.args || {}
            });
            stepText = JSON.stringify(out, null, 2);
            stepMeta = { mode: 'local-direct' };
          } else {
            stepText = 'Chưa có Studio Bridge online — bỏ qua bước kiểm tra Bridge.';
            stepMeta = { mode: 'skipped-no-bridge' };
          }
        } else if (step.action === 'export_file') {
          const rawBody = (params.sourceStep && outputsByStep.get(params.sourceStep)) || prevOutputText || plan.prompt;
          const finalBody = params.stripCodeFences ? stripCodeFence(rawBody) : rawBody;
          if (storageManager && typeof storageManager.saveFile === 'function') {
            const saved = await storageManager.saveFile({
              projectId,
              productId: runRecord.productId,
              role: 'export',
              filename: String(params.filename || `${runRecord.productId}_workflow_output.md`),
              mimeType: String(params.mimeType || 'text/markdown'),
              prompt: plan.prompt,
              contentText: finalBody,
              projects,
              cloudHub,
              nasHost
            });
            runRecord.exportedFiles.push(saved);
            stepText = `Đã xuất file ${saved.filename} → ${saved.savedLocation}`;
            stepMeta = { fileId: saved.id, savedLocation: saved.savedLocation };
          } else {
            stepText = 'Không có StudioStorageManager để xuất file.';
          }
        } else {
          throw new Error(`Action không hợp lệ: ${step.action}`);
        }

        outputsByStep.set(step.id, stepText);
        if (step.action !== 'export_file' && stepText) {
          prevOutputText = stepText;
        }
        runRecord.stepResults.push({
          id: step.id,
          title: step.title,
          action: step.action,
          ok: true,
          output: stepText.slice(0, 8000),
          meta: stepMeta
        });
      }

      runRecord.status = 'done';
      runRecord.finishedAt = new Date().toISOString();
    } catch (err) {
      runRecord.status = 'error';
      runRecord.error = err?.message || 'Workflow execution failed';
      runRecord.finishedAt = new Date().toISOString();
    }

    this.state.runs.unshift(runRecord);
    if (this.state.runs.length > this.maxRuns) this.state.runs.length = this.maxRuns;
    this._save();
    return runRecord;
  }
}
