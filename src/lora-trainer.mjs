import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR, ensureDataDir } from './config.mjs';

const execFileAsync = promisify(execFile);
const DEFAULT_IDLE_THRESHOLD_MS = 10 * 60 * 1000;
const DEFAULT_MAX_GPU_UTIL_PCT = 15;

export class LoraTrainer {
  constructor({
    dataDir = DATA_DIR,
    datasetBuilder = null,
    modelLab = null,
    idleThresholdMs = DEFAULT_IDLE_THRESHOLD_MS,
    maxGpuUtilPct = DEFAULT_MAX_GPU_UTIL_PCT,
    gpuProbeFn = null,
    spawnFn = null,
    nowFn = () => Date.now()
  } = {}) {
    this.dataDir = dataDir || DATA_DIR;
    this.datasetBuilder = datasetBuilder;
    this.modelLab = modelLab;
    this.idleThresholdMs = Math.max(0, Number(idleThresholdMs) ?? DEFAULT_IDLE_THRESHOLD_MS);
    this.maxGpuUtilPct = Math.max(1, Math.min(95, Number(maxGpuUtilPct) || DEFAULT_MAX_GPU_UTIL_PCT));
    this.gpuProbeFn = typeof gpuProbeFn === 'function' ? gpuProbeFn : null;
    this.spawnFn = typeof spawnFn === 'function' ? spawnFn : spawn;
    this.nowFn = nowFn;

    this.runsDir = path.join(this.dataDir, 'lora-runs');
    this.jobsPath = path.join(this.runsDir, 'jobs.json');
    this.jobs = this._loadJobs();

    this._idleSinceMs = null;
    this._activeChild = null;
    this.activeJobId = null;
  }

  _ensureDir() {
    if (this.dataDir === DATA_DIR) ensureDataDir();
    fs.mkdirSync(this.runsDir, { recursive: true });
  }

  _loadJobs() {
    try {
      if (!fs.existsSync(this.jobsPath)) return [];
      const parsed = JSON.parse(fs.readFileSync(this.jobsPath, 'utf8') || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  _saveJobs() {
    this._ensureDir();
    const tmp = `${this.jobsPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.jobs.slice(0, 40), null, 2), 'utf8');
    fs.renameSync(tmp, this.jobsPath);
  }

  async _probeGpu() {
    if (this.gpuProbeFn) {
      return await this.gpuProbeFn();
    }
    try {
      const { stdout } = await execFileAsync(
        'nvidia-smi',
        ['--query-gpu=utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'],
        { timeout: 3000, windowsHide: true }
      );
      const firstLine = String(stdout || '').trim().split('\n')[0] || '';
      const [u, used, total] = firstLine.split(',').map((n) => Number(String(n).trim()));
      if (!Number.isFinite(u)) {
        return { available: false, utilPct: 100, vramUsedMb: 0, vramTotalMb: 0 };
      }
      return {
        available: true,
        utilPct: u,
        vramUsedMb: Number.isFinite(used) ? used : 0,
        vramTotalMb: Number.isFinite(total) ? total : 0
      };
    } catch {
      return { available: false, utilPct: 100, vramUsedMb: 0, vramTotalMb: 0 };
    }
  }

  async checkGpuIdle() {
    const probe = await this._probeGpu();
    const now = this.nowFn();
    if (!probe?.available || Number(probe.utilPct) >= this.maxGpuUtilPct) {
      this._idleSinceMs = null;
      return {
        ok: true,
        available: Boolean(probe?.available),
        utilPct: Number(probe?.utilPct ?? 100),
        vramUsedMb: Number(probe?.vramUsedMb || 0),
        vramTotalMb: Number(probe?.vramTotalMb || 0),
        idleElapsedMs: 0,
        idleThresholdMs: this.idleThresholdMs,
        ready: false
      };
    }

    if (this._idleSinceMs === null) {
      this._idleSinceMs = now;
    }
    const idleElapsedMs = Math.max(0, now - this._idleSinceMs);
    const ready = idleElapsedMs >= this.idleThresholdMs;
    return {
      ok: true,
      available: true,
      utilPct: Number(probe.utilPct),
      vramUsedMb: Number(probe.vramUsedMb || 0),
      vramTotalMb: Number(probe.vramTotalMb || 0),
      idleElapsedMs,
      idleThresholdMs: this.idleThresholdMs,
      ready
    };
  }

  prepareTrainingJob({
    datasetPath = '',
    baseModel = 'qwen2.5-coder:7b',
    tag = '',
    rank = 16,
    epochs = 2,
    maxSteps = 200
  } = {}) {
    const cleanBase = String(baseModel || 'qwen2.5-coder:7b').trim().slice(0, 120);
    const cleanTag = String(tag || `v${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`)
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .slice(0, 48) || 'latest';
    const resolvedDataset = String(datasetPath || this.datasetBuilder?.listDatasets?.()[0]?.path || '').trim();
    if (!resolvedDataset || !fs.existsSync(resolvedDataset)) {
      throw new Error('Chưa có file Dataset JSONL hợp lệ để tạo job LoRA. Hãy xuất Dataset trước.');
    }

    this._ensureDir();
    const id = `lora-${crypto.randomBytes(4).toString('hex')}`;
    const runDir = path.join(this.runsDir, id);
    fs.mkdirSync(runDir, { recursive: true });

    const ollamaModel = `tunlink-custom:${cleanTag}`;
    const trainPyPath = path.join(runDir, 'train_qlora.py');
    const modelfilePath = path.join(runDir, 'Modelfile');
    const scriptPath = path.join(runDir, 'run-train.sh');
    const adapterDir = path.join(runDir, 'adapter');

    const pySource = `#!/usr/bin/env python3
"""TunLink QLoRA 4-bit Training Script (auto-generated)"""
import json
import os
import sys

DATASET_PATH = ${JSON.stringify(resolvedDataset)}
BASE_MODEL = ${JSON.stringify(cleanBase)}
OUTPUT_DIR = ${JSON.stringify(adapterDir)}
LORA_R = ${Math.max(4, Math.min(64, Number(rank) || 16))}
EPOCHS = ${Math.max(1, Math.min(10, Number(epochs) || 2))}
MAX_STEPS = ${Math.max(10, Math.min(5000, Number(maxSteps) || 200))}

def main():
    try:
        import torch
        from datasets import Dataset
        from transformers import AutoTokenizer, AutoModelForCausalLM, BitsAndBytesConfig, TrainingArguments
        from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
        from trl import SFTTrainer
    except ImportError as exc:
        print(f"Missing QLoRA dependency ({exc}). Install: pip install torch transformers datasets peft trl bitsandbytes", file=sys.stderr)
        sys.exit(2)

    rows = []
    with open(DATASET_PATH, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            item = json.loads(line)
            if "conversations" in item:
                text = "\\n".join(f"<{m['from']}>: {m['value']}" for m in item["conversations"])
            else:
                text = f"<human>: {item.get('instruction', '')}\\n<gpt>: {item.get('output', '')}"
            rows.append({"text": text})

    if not rows:
        raise RuntimeError("Dataset is empty")

    ds = Dataset.from_list(rows)
    bnb_cfg = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.float16)
    tokenizer = AutoTokenizer.from_pretrained(BASE_MODEL, trust_remote_code=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    model = AutoModelForCausalLM.from_pretrained(BASE_MODEL, quantization_config=bnb_cfg, device_map="auto", trust_remote_code=True)
    model = prepare_model_for_kbit_training(model)
    lora_cfg = LoraConfig(r=LORA_R, lora_alpha=LORA_R * 2, lora_dropout=0.05, bias="none", task_type="CAUSAL_LM")
    model = get_peft_model(model, lora_cfg)

    args = TrainingArguments(
        output_dir=OUTPUT_DIR,
        num_train_epochs=EPOCHS,
        max_steps=MAX_STEPS,
        per_device_train_batch_size=1,
        gradient_accumulation_steps=4,
        fp16=True,
        logging_steps=10,
        save_strategy="epoch",
        report_to="none",
    )
    trainer = SFTTrainer(model=model, train_dataset=ds, dataset_text_field="text", max_seq_length=2048, args=args)
    trainer.train()
    model.save_pretrained(OUTPUT_DIR)
    tokenizer.save_pretrained(OUTPUT_DIR)
    print(f"QLoRA adapter saved to {OUTPUT_DIR}")

if __name__ == "__main__":
    main()
`;

    const modelfileSource = [
      `FROM ${cleanBase}`,
      `ADAPTER ${adapterDir}`,
      'PARAMETER temperature 0.2',
      `SYSTEM """Bạn là trợ lý TunLink (${ollamaModel}), được tinh chỉnh nội bộ từ các cuộc hội thoại đạt chuẩn."""`
    ].join('\n') + '\n';

    const bashSource = [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      `cd ${JSON.stringify(runDir)}`,
      'python3 ./train_qlora.py',
      `ollama create ${ollamaModel} -f ./Modelfile`,
      `echo "Published Ollama LoRA model: ${ollamaModel}"`
    ].join('\n') + '\n';

    fs.writeFileSync(trainPyPath, pySource, 'utf8');
    fs.writeFileSync(modelfilePath, modelfileSource, 'utf8');
    fs.writeFileSync(scriptPath, bashSource, { mode: 0o755, encoding: 'utf8' });

    const job = {
      id,
      status: 'prepared',
      datasetPath: resolvedDataset,
      baseModel: cleanBase,
      tag: cleanTag,
      ollamaModel,
      rank: Math.max(4, Math.min(64, Number(rank) || 16)),
      epochs: Math.max(1, Math.min(10, Number(epochs) || 2)),
      maxSteps: Math.max(10, Math.min(5000, Number(maxSteps) || 200)),
      runDir,
      trainPyPath,
      modelfilePath,
      scriptPath,
      adapterDir,
      baselineScore: null,
      candidateScore: null,
      promotedModel: '',
      lastLog: '',
      error: '',
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null
    };

    this.jobs.unshift(job);
    this._saveJobs();
    return { ok: true, job };
  }

  async startTraining(jobId, { force = false, command = null } = {}) {
    if (this.activeJobId) {
      throw new Error(`Đang chạy training job ${this.activeJobId}.`);
    }
    const job = this.jobs.find((j) => j.id === jobId);
    if (!job) throw new Error(`Không tìm thấy training job: ${jobId}`);

    const gpuStatus = await this.checkGpuIdle();
    if (!force && !gpuStatus.ready) {
      return {
        ok: false,
        blockedByIdleGuard: true,
        message: gpuStatus.available
          ? `GPU đang ở mức ${gpuStatus.utilPct}% hoặc chưa rảnh đủ ${Math.round(this.idleThresholdMs / 60000)} phút (${Math.round(gpuStatus.idleElapsedMs / 1000)}s).`
          : 'Không phát hiện GPU NVIDIA hoặc GPU đang bận.',
        gpuStatus,
        job
      };
    }

    job.status = 'running';
    job.startedAt = new Date().toISOString();
    job.error = '';
    this.activeJobId = job.id;
    this._saveJobs();

    const cmd = command?.cmd || 'bash';
    const args = command?.args || [job.scriptPath];
    const child = this.spawnFn(cmd, args, { cwd: job.runDir, stdio: ['ignore', 'pipe', 'pipe'] });
    this._activeChild = child;

    let logs = '';
    child.stdout?.on('data', (chunk) => { logs = (logs + chunk.toString()).slice(-6000); });
    child.stderr?.on('data', (chunk) => { logs = (logs + chunk.toString()).slice(-6000); });

    child.on('exit', (code, signal) => {
      if (this._activeChild === child) {
        this._activeChild = null;
        this.activeJobId = null;
      }
      if (job.status === 'aborted_for_user_chat' || job.status === 'aborted') {
        job.lastLog = logs;
        job.finishedAt = new Date().toISOString();
        this._saveJobs();
        return;
      }
      job.lastLog = logs;
      job.finishedAt = new Date().toISOString();
      if (code === 0) {
        job.status = 'trained';
      } else {
        job.status = 'failed';
        job.error = `Exit ${code ?? signal}`;
      }
      this._saveJobs();
    });

    return { ok: true, started: true, gpuStatus, job };
  }

  abortTraining(reason = 'aborted') {
    this._idleSinceMs = null;
    if (!this.activeJobId || !this._activeChild) {
      return { ok: true, aborted: false };
    }
    const job = this.jobs.find((j) => j.id === this.activeJobId);
    const child = this._activeChild;
    const statusLabel = reason === 'aborted_for_user_chat' ? 'aborted_for_user_chat' : 'aborted';
    if (job) {
      job.status = statusLabel;
      job.error = reason === 'aborted_for_user_chat'
        ? 'Tạm dừng ngay lập tức để nhường GPU cho người dùng chat.'
        : 'Đã dừng theo yêu cầu.';
      job.finishedAt = new Date().toISOString();
    }
    try { child.kill('SIGTERM'); } catch {}
    setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 1500).unref?.();
    this._activeChild = null;
    const prevId = this.activeJobId;
    this.activeJobId = null;
    this._saveJobs();
    return { ok: true, aborted: true, jobId: prevId, reason: statusLabel, job };
  }

  notifyUserChatStarted() {
    this._idleSinceMs = null;
    if (this._activeChild) {
      return this.abortTraining('aborted_for_user_chat');
    }
    return { ok: true, aborted: false };
  }

  async evaluateAndPromote(jobId, { benchmarkFn = null, minWinMargin = 0 } = {}) {
    const job = this.jobs.find((j) => j.id === jobId);
    if (!job) throw new Error(`Không tìm thấy training job: ${jobId}`);

    let baselineScore = 0;
    let candidateScore = 0;
    if (typeof benchmarkFn === 'function') {
      const res = await benchmarkFn({ baseModel: job.baseModel, candidateModel: job.ollamaModel, job });
      baselineScore = Number(res?.baselineScore ?? 0);
      candidateScore = Number(res?.candidateScore ?? 0);
    } else if (this.modelLab && typeof this.modelLab.getOverview === 'function') {
      const ov = this.modelLab.getOverview();
      const runs = Array.isArray(ov?.runs) ? ov.runs : [];
      const baseRun = runs.find((r) => String(r.model || '').includes(job.baseModel));
      const candRun = runs.find((r) => String(r.model || '').includes(job.ollamaModel));
      baselineScore = Number(baseRun?.overallScore ?? 70);
      candidateScore = Number(candRun?.overallScore ?? 0);
      if (!candRun) {
        throw new Error(`Chưa có kết quả benchmark cho ${job.ollamaModel} trong Model Lab.`);
      }
    } else {
      throw new Error('Cần chạy Model Lab benchmark hoặc cung cấp benchmarkFn để đánh giá LoRA.');
    }

    job.baselineScore = baselineScore;
    job.candidateScore = candidateScore;

    if (candidateScore >= baselineScore + minWinMargin) {
      job.status = 'promoted';
      job.promotedModel = job.ollamaModel;
      this._saveJobs();
      return { ok: true, promoted: true, baselineScore, candidateScore, promotedModel: job.ollamaModel, job };
    }

    job.status = 'rejected_regression';
    job.error = `Điểm LoRA (${candidateScore}) thấp hơn model gốc (${baselineScore}) — không promote.`;
    this._saveJobs();
    return { ok: false, promoted: false, baselineScore, candidateScore, job };
  }

  getPublicState() {
    return {
      ok: true,
      activeJobId: this.activeJobId,
      idleThresholdMs: this.idleThresholdMs,
      maxGpuUtilPct: this.maxGpuUtilPct,
      idleElapsedMs: this._idleSinceMs ? Math.max(0, this.nowFn() - this._idleSinceMs) : 0,
      jobs: this.jobs.slice(0, 20)
    };
  }
}

export default LoraTrainer;
