import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { sanitizeTextForStorage } from './secret-guard.mjs';

const MIN_RECOMMENDED_SAMPLES = 200;

export class DatasetBuilder {
  constructor({
    dataDir = DATA_DIR,
    learningSignals = null,
    localMemory = null
  } = {}) {
    this.dataDir = dataDir || DATA_DIR;
    this.learningSignals = learningSignals;
    this.localMemory = localMemory;
    this.datasetsDir = path.join(this.dataDir, 'datasets');
    this.manifestPath = path.join(this.datasetsDir, 'manifest.json');
    this.manifest = this._loadManifest();
  }

  _ensureDir() {
    if (this.dataDir === DATA_DIR) ensureDataDir();
    fs.mkdirSync(this.datasetsDir, { recursive: true });
  }

  _loadManifest() {
    try {
      if (!fs.existsSync(this.manifestPath)) return [];
      const parsed = JSON.parse(fs.readFileSync(this.manifestPath, 'utf8') || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  _saveManifest() {
    this._ensureDir();
    const tmp = `${this.manifestPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.manifest.slice(0, 50), null, 2), 'utf8');
    fs.renameSync(tmp, this.manifestPath);
  }

  buildDataset({
    format = 'sharegpt',
    includeCleanImplicit = true,
    includeMemoryFixes = true,
    extraSamples = [],
    name = ''
  } = {}) {
    const cleanFormat = String(format || 'sharegpt').toLowerCase() === 'alpaca' ? 'alpaca' : 'sharegpt';
    const rawSamples = [];

    // 1. Collect from Learning Signals
    if (this.learningSignals && typeof this.learningSignals.listSignals === 'function') {
      const all = this.learningSignals.listSignals({ limit: 800 });
      for (const sig of all) {
        if (!sig || sig.userVote === 'down') continue;
        const qualified = sig.userVote === 'up' || (includeCleanImplicit && sig.implicitSignal === 'completed_clean');
        if (!qualified) continue;
        const p = String(sig.promptExcerpt || sig.prompt || '').trim();
        const r = String(sig.replyExcerpt || sig.answer || '').trim();
        if (!p || !r) continue;
        rawSamples.push({ prompt: p, reply: r, source: sig.userVote === 'up' ? 'vote_up' : 'clean_implicit' });
      }
    }

    // 2. Collect verified Self-Evolve / Obsidian Q&A notes from Local Memory
    if (includeMemoryFixes && this.localMemory && typeof this.localMemory.listMemories === 'function') {
      const mems = this.localMemory.listMemories({ limit: 150 });
      for (const m of mems) {
        if (!m || !['self_evolve', 'learning_signal'].includes(m.source)) continue;
        const title = String(m.title || '').trim();
        const content = String(m.content || '').trim();
        if (!title || !content) continue;
        rawSamples.push({
          prompt: `Giải thích hoặc hướng dẫn xử lý: ${title}`,
          reply: content,
          source: m.source
        });
      }
    }

    // 3. Explicit extra samples (for manual imports / tests)
    if (Array.isArray(extraSamples)) {
      for (const ex of extraSamples) {
        if (!ex) continue;
        const p = String(ex.prompt || ex.instruction || '').trim();
        const r = String(ex.reply || ex.output || '').trim();
        if (p && r) rawSamples.push({ prompt: p, reply: r, source: 'extra' });
      }
    }

    // Sanitize (secrets + PII) & deduplicate
    const seen = new Set();
    let skippedDuplicates = 0;
    const rows = [];

    for (const s of rawSamples) {
      const cleanPrompt = sanitizeTextForStorage(s.prompt, { redactPii: true }).trim();
      const cleanReply = sanitizeTextForStorage(s.reply, { redactPii: true }).trim();
      if (!cleanPrompt || !cleanReply) continue;

      const normKey = `${cleanPrompt.toLowerCase().replace(/\s+/g, ' ')}\n${cleanReply.toLowerCase().replace(/\s+/g, ' ')}`;
      const hash = crypto.createHash('sha1').update(normKey).digest('hex');
      if (seen.has(hash)) {
        skippedDuplicates += 1;
        continue;
      }
      seen.add(hash);

      if (cleanFormat === 'alpaca') {
        rows.push({
          instruction: cleanPrompt,
          input: '',
          output: cleanReply
        });
      } else {
        rows.push({
          conversations: [
            { from: 'human', value: cleanPrompt },
            { from: 'gpt', value: cleanReply }
          ]
        });
      }
    }

    this._ensureDir();
    const id = `ds-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const filename = `${id}-${cleanFormat}.jsonl`;
    const filePath = path.join(this.datasetsDir, filename);
    const jsonl = rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
    fs.writeFileSync(filePath, jsonl, 'utf8');

    const warning = rows.length < MIN_RECOMMENDED_SAMPLES
      ? `Dataset hiện có ${rows.length} mẫu (< ${MIN_RECOMMENDED_SAMPLES} mẫu tối thiểu khuyến nghị) — nên thu thập thêm phản hồi 👍 trước khi fine-tune LoRA.`
      : null;

    const entry = {
      id,
      name: String(name || filename).slice(0, 120),
      format: cleanFormat,
      filename,
      path: filePath,
      count: rows.length,
      skippedDuplicates,
      bytes: Buffer.byteLength(jsonl, 'utf8'),
      warning,
      createdAt: new Date().toISOString()
    };

    this.manifest.unshift(entry);
    this._saveManifest();

    return { ok: true, ...entry };
  }

  listDatasets() {
    return this.manifest.filter((d) => d && fs.existsSync(d.path));
  }

  getPublicState() {
    return {
      ok: true,
      minRecommendedSamples: MIN_RECOMMENDED_SAMPLES,
      datasets: this.listDatasets()
    };
  }
}

export default DatasetBuilder;
