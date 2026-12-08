import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getEnhancedEnv } from './ai-models.mjs';

const execFileAsync = promisify(execFile);

const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const MAX_TTS_CHARS = 2500;

export class VoiceEngineError extends Error {
  constructor(message, { statusCode = 500, code = 'VOICE_ERROR', details = null } = {}) {
    super(message);
    this.name = 'VoiceEngineError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function normalizeAudioMime(rawMime) {
  const base = String(rawMime || 'audio/webm')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const map = {
    'audio/webm': { mime: 'audio/webm', ext: 'webm' },
    'video/webm': { mime: 'audio/webm', ext: 'webm' },
    'audio/ogg': { mime: 'audio/ogg', ext: 'ogg' },
    'audio/opus': { mime: 'audio/ogg', ext: 'ogg' },
    'audio/mp4': { mime: 'audio/mp4', ext: 'm4a' },
    'audio/x-m4a': { mime: 'audio/mp4', ext: 'm4a' },
    'audio/m4a': { mime: 'audio/mp4', ext: 'm4a' },
    'audio/mpeg': { mime: 'audio/mpeg', ext: 'mp3' },
    'audio/mp3': { mime: 'audio/mpeg', ext: 'mp3' },
    'audio/wav': { mime: 'audio/wav', ext: 'wav' },
    'audio/x-wav': { mime: 'audio/wav', ext: 'wav' },
    'audio/wave': { mime: 'audio/wav', ext: 'wav' },
    'audio/flac': { mime: 'audio/flac', ext: 'flac' }
  };
  return map[base] || { mime: 'audio/webm', ext: 'webm' };
}

export function normalizeVoiceLang(rawLang) {
  const clean = String(rawLang || 'vi-VN').trim();
  if (/^en/i.test(clean)) return { bcp47: 'en-US', iso2: 'en', label: 'English' };
  return { bcp47: 'vi-VN', iso2: 'vi', label: 'Vietnamese' };
}

export function cleanTextForSpeech(raw) {
  return String(raw || '')
    .replace(/```[\s\S]*?```/g, ' (đoạn mã nguồn) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_~#>|]/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TTS_CHARS);
}

let cachedLocalVoiceTools = null;
let cachedLocalVoiceAt = 0;

async function commandCheck(bin, args = ['--version'], timeout = 2500) {
  try {
    await execFileAsync(bin, args, { timeout, windowsHide: true, env: getEnhancedEnv() });
    return true;
  } catch {
    return false;
  }
}

export async function detectLocalVoiceTools({ force = false } = {}) {
  const now = Date.now();
  if (!force && cachedLocalVoiceTools && now - cachedLocalVoiceAt < 60_000) {
    return cachedLocalVoiceTools;
  }
  const [hasWhisperCli, hasFasterWhisper, hasEdgeTts, hasPiper, hasEspeakNg] = await Promise.all([
    commandCheck('whisper', ['--help']),
    commandCheck('python3', ['-c', 'import faster_whisper']),
    commandCheck('edge-tts', ['--version']),
    commandCheck('piper', ['--help']),
    commandCheck('espeak-ng', ['--version'])
  ]);
  cachedLocalVoiceTools = {
    hasWhisperCli,
    hasFasterWhisper,
    hasEdgeTts,
    hasPiper,
    hasEspeakNg
  };
  cachedLocalVoiceAt = now;
  return cachedLocalVoiceTools;
}

function listAiPoolVoiceProviders(aiPool) {
  if (!aiPool || typeof aiPool.getDecryptedApiProvidersForProbe !== 'function') return [];
  const all = aiPool.getDecryptedApiProvidersForProbe();
  return all.filter((p) => p && p.apiKey);
}

function classifySttProviders(apiProviders, localTools) {
  const stt = [];
  for (const p of apiProviders) {
    const prov = String(p.provider || '').toLowerCase();
    const base = String(p.baseUrl || '').toLowerCase();
    if (prov === 'groq' || base.includes('api.groq.com')) {
      stt.push({
        id: p.id,
        kind: 'openai-transcribe',
        provider: 'groq',
        label: p.label || 'Groq Whisper',
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        model: 'whisper-large-v3-turbo'
      });
    } else if (prov === 'openai' || base.includes('api.openai.com')) {
      stt.push({
        id: p.id,
        kind: 'openai-transcribe',
        provider: 'openai',
        label: p.label || 'OpenAI Whisper',
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        model: 'gpt-4o-mini-transcribe'
      });
    } else if (prov === 'gemini' || base.includes('generativelanguage.googleapis.com')) {
      stt.push({
        id: p.id,
        kind: 'gemini-audio',
        provider: 'gemini',
        label: p.label || 'Google Gemini Audio',
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        model: p.model || 'gemini-2.5-flash'
      });
    }
  }
  if (localTools?.hasFasterWhisper) {
    stt.push({ id: 'local-faster-whisper', kind: 'local-faster-whisper', provider: 'faster-whisper', label: 'Local Faster-Whisper', model: 'base' });
  }
  if (localTools?.hasWhisperCli) {
    stt.push({ id: 'local-whisper-cli', kind: 'local-whisper-cli', provider: 'whisper', label: 'Local Whisper CLI', model: 'base' });
  }
  return stt;
}

function classifyTtsProviders(apiProviders, localTools) {
  const tts = [];
  for (const p of apiProviders) {
    const prov = String(p.provider || '').toLowerCase();
    const base = String(p.baseUrl || '').toLowerCase();
    if (prov === 'openai' || base.includes('api.openai.com')) {
      tts.push({
        id: p.id,
        kind: 'openai-tts',
        provider: 'openai',
        label: p.label || 'OpenAI TTS',
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        model: 'gpt-4o-mini-tts'
      });
    }
  }
  if (localTools?.hasEdgeTts) {
    tts.push({ id: 'local-edge-tts', kind: 'local-edge-tts', provider: 'edge-tts', label: 'Edge Neural TTS', model: 'neural' });
  }
  if (localTools?.hasEspeakNg) {
    tts.push({ id: 'local-espeak-ng', kind: 'local-espeak-ng', provider: 'espeak-ng', label: 'eSpeak-NG (Offline)', model: 'espeak-ng' });
  }
  return tts;
}

export async function getVoiceCapabilities({ aiPool, localToolsOverride = null } = {}) {
  const localTools = localToolsOverride || (await detectLocalVoiceTools());
  const apiProviders = listAiPoolVoiceProviders(aiPool);
  const stt = classifySttProviders(apiProviders, localTools);
  const tts = classifyTtsProviders(apiProviders, localTools);
  return {
    stt: {
      available: stt.length > 0,
      providers: stt.map(({ id, provider, label, model }) => ({ id, provider, label, model })),
      recommended: stt[0]?.label || null
    },
    tts: {
      available: tts.length > 0,
      providers: tts.map(({ id, provider, label, model }) => ({ id, provider, label, model })),
      recommended: tts[0]?.label || null
    },
    localTools
  };
}

async function transcribeWithOpenAiCompat(providerCfg, audioBuffer, audioMeta, langInfo, prompt, fetchImpl) {
  const base = String(providerCfg.baseUrl || '').replace(/\/+$/, '');
  const endpoint = `${base}/audio/transcriptions`;
  const form = new FormData();
  const blob = new Blob([audioBuffer], { type: audioMeta.mime });
  form.append('file', blob, `voice.${audioMeta.ext}`);
  form.append('model', providerCfg.model);
  form.append('language', langInfo.iso2);
  if (prompt) form.append('prompt', String(prompt).slice(0, 400));

  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${providerCfg.apiKey}` },
    body: form,
    signal: AbortSignal.timeout(45_000)
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    if (providerCfg.provider === 'openai' && providerCfg.model === 'gpt-4o-mini-transcribe' && res.status === 404) {
      return transcribeWithOpenAiCompat({ ...providerCfg, model: 'whisper-1' }, audioBuffer, audioMeta, langInfo, prompt, fetchImpl);
    }
    throw new Error(`${providerCfg.label} HTTP ${res.status}: ${errTxt.slice(0, 180)}`);
  }
  const data = await res.json();
  return String(data?.text || '').trim();
}

async function transcribeWithGemini(providerCfg, audioBuffer, audioMeta, langInfo, prompt, fetchImpl) {
  const cleanModel = String(providerCfg.model || 'gemini-2.5-flash')
    .replace(/^models\//i, '')
    .trim();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;
  const instruction =
    `Transcribe the user's spoken audio verbatim in ${langInfo.label} (${langInfo.bcp47}). ` +
    `Return ONLY the exact spoken words with natural punctuation, no timestamps, no commentary, no markdown.` +
    (prompt ? ` Context hint: ${String(prompt).slice(0, 240)}` : '');

  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': providerCfg.apiKey
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: instruction },
            { inlineData: { mimeType: audioMeta.mime, data: audioBuffer.toString('base64') } }
          ]
        }
      ],
      generationConfig: { temperature: 0 }
    }),
    signal: AbortSignal.timeout(45_000)
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`Gemini Audio HTTP ${res.status}: ${errTxt.slice(0, 180)}`);
  }
  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return parts
    .map((p) => p?.text || '')
    .join(' ')
    .trim();
}

async function transcribeWithLocalWhisper(providerCfg, audioBuffer, audioMeta, langInfo) {
  const tmpId = crypto.randomBytes(6).toString('hex');
  const tmpDir = path.join(os.tmpdir(), `tunlink-stt-${tmpId}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const audioPath = path.join(tmpDir, `input.${audioMeta.ext}`);
  fs.writeFileSync(audioPath, audioBuffer);
  const env = getEnhancedEnv();
  try {
    if (providerCfg.kind === 'local-faster-whisper') {
      const pyScript = [
        'import sys',
        'from faster_whisper import WhisperModel',
        'model = WhisperModel("base", device="cpu", compute_type="int8")',
        'segs, _ = model.transcribe(sys.argv[1], language=sys.argv[2], vad_filter=True)',
        'print(" ".join(s.text.strip() for s in segs).strip())'
      ].join('\n');
      const { stdout } = await execFileAsync('python3', ['-c', pyScript, audioPath, langInfo.iso2], {
        timeout: 90_000,
        windowsHide: true,
        env
      });
      return String(stdout || '').trim();
    }
    await execFileAsync(
      'whisper',
      [audioPath, '--model', 'base', '--language', langInfo.iso2, '--output_format', 'txt', '--output_dir', tmpDir],
      { timeout: 90_000, windowsHide: true, env }
    );
    const outTxt = path.join(tmpDir, 'input.txt');
    return fs.existsSync(outTxt) ? fs.readFileSync(outTxt, 'utf8').trim() : '';
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

export async function transcribeAudio({
  audioBuffer,
  mimeType = 'audio/webm',
  language = 'vi-VN',
  prompt = '',
  aiPool = null,
  fetchImpl = fetch,
  localToolsOverride = null
} = {}) {
  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
    throw new VoiceEngineError('Không có dữ liệu âm thanh để nhận diện.', { statusCode: 400, code: 'EMPTY_AUDIO' });
  }
  if (audioBuffer.length > MAX_AUDIO_BYTES) {
    throw new VoiceEngineError('Đoạn ghi âm vượt quá giới hạn 15 MB.', { statusCode: 413, code: 'AUDIO_TOO_LARGE' });
  }

  const audioMeta = normalizeAudioMime(mimeType);
  const langInfo = normalizeVoiceLang(language);
  const localTools = localToolsOverride || (await detectLocalVoiceTools());
  const candidates = classifySttProviders(listAiPoolVoiceProviders(aiPool), localTools);

  if (candidates.length === 0) {
    throw new VoiceEngineError(
      'Chưa có bộ nhận diện giọng nói trên máy chủ (cần thêm Groq / Gemini / OpenAI API Key trong Kho AI Pool hoặc cài faster-whisper cục bộ).',
      { statusCode: 501, code: 'NO_STT_PROVIDER', details: { needsSttEngine: true } }
    );
  }

  const errors = [];
  const startedAt = Date.now();
  for (const cand of candidates) {
    try {
      let text = '';
      if (cand.kind === 'openai-transcribe') {
        text = await transcribeWithOpenAiCompat(cand, audioBuffer, audioMeta, langInfo, prompt, fetchImpl);
      } else if (cand.kind === 'gemini-audio') {
        text = await transcribeWithGemini(cand, audioBuffer, audioMeta, langInfo, prompt, fetchImpl);
      } else {
        text = await transcribeWithLocalWhisper(cand, audioBuffer, audioMeta, langInfo);
      }
      return {
        ok: true,
        text: String(text || '').trim(),
        provider: cand.provider,
        label: cand.label,
        model: cand.model,
        language: langInfo.bcp47,
        durationMs: Date.now() - startedAt
      };
    } catch (err) {
      errors.push(`${cand.label}: ${err.message}`);
    }
  }

  throw new VoiceEngineError(`Nhận diện giọng nói thất bại (${errors.join(' | ')})`, {
    statusCode: 502,
    code: 'STT_FAILED',
    details: { errors }
  });
}

async function synthesizeWithOpenAi(providerCfg, cleanText, langInfo, voice, rate, fetchImpl) {
  const base = String(providerCfg.baseUrl || '').replace(/\/+$/, '');
  const chosenVoice = voice && /^(alloy|ash|ballad|coral|echo|fable|nova|onyx|sage|shimmer)$/i.test(voice)
    ? voice.toLowerCase()
    : (langInfo.iso2 === 'vi' ? 'nova' : 'alloy');
  const speed = Math.max(0.25, Math.min(4.0, Number(rate) || 1.0));
  const res = await fetchImpl(`${base}/audio/speech`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${providerCfg.apiKey}`
    },
    body: JSON.stringify({
      model: 'tts-1',
      input: cleanText,
      voice: chosenVoice,
      speed,
      response_format: 'mp3'
    }),
    signal: AbortSignal.timeout(45_000)
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`OpenAI TTS HTTP ${res.status}: ${errTxt.slice(0, 160)}`);
  }
  const ab = await res.arrayBuffer();
  return { buffer: Buffer.from(ab), contentType: 'audio/mpeg', provider: 'openai' };
}

async function synthesizeWithLocalCli(providerCfg, cleanText, langInfo, voice, rate) {
  const tmpFile = path.join(os.tmpdir(), `tunlink-tts-${crypto.randomBytes(6).toString('hex')}`);
  const env = getEnhancedEnv();
  try {
    if (providerCfg.kind === 'local-edge-tts') {
      const mp3Path = `${tmpFile}.mp3`;
      const edgeVoice = voice && /Neural$/i.test(voice)
        ? voice
        : (langInfo.iso2 === 'vi' ? 'vi-VN-HoaiMyNeural' : 'en-US-AriaNeural');
      const pct = Math.round(((Math.max(0.7, Math.min(1.6, Number(rate) || 1.0)) - 1) * 100));
      const rateFlag = `${pct >= 0 ? '+' : ''}${pct}%`;
      await execFileAsync('edge-tts', ['--voice', edgeVoice, `--rate=${rateFlag}`, '--text', cleanText, '--write-media', mp3Path], {
        timeout: 30_000,
        windowsHide: true,
        env
      });
      const buf = fs.readFileSync(mp3Path);
      return { buffer: buf, contentType: 'audio/mpeg', provider: 'edge-tts' };
    }
    const wavPath = `${tmpFile}.wav`;
    const wpm = Math.round(165 * Math.max(0.7, Math.min(1.6, Number(rate) || 1.0)));
    await execFileAsync('espeak-ng', ['-v', langInfo.iso2 === 'vi' ? 'vi' : 'en-us', '-s', String(wpm), '-w', wavPath, cleanText], {
      timeout: 20_000,
      windowsHide: true,
      env
    });
    const buf = fs.readFileSync(wavPath);
    return { buffer: buf, contentType: 'audio/wav', provider: 'espeak-ng' };
  } finally {
    try { fs.unlinkSync(`${tmpFile}.mp3`); } catch {}
    try { fs.unlinkSync(`${tmpFile}.wav`); } catch {}
  }
}

export async function synthesizeSpeech({
  text,
  language = 'vi-VN',
  voice = '',
  rate = 1.0,
  aiPool = null,
  fetchImpl = fetch,
  localToolsOverride = null
} = {}) {
  const cleanText = cleanTextForSpeech(text);
  if (!cleanText) {
    throw new VoiceEngineError('Không có nội dung để đọc giọng nói.', { statusCode: 400, code: 'EMPTY_TEXT' });
  }
  const langInfo = normalizeVoiceLang(language);
  const localTools = localToolsOverride || (await detectLocalVoiceTools());
  const candidates = classifyTtsProviders(listAiPoolVoiceProviders(aiPool), localTools);

  if (candidates.length === 0) {
    throw new VoiceEngineError(
      'Máy chủ chưa có bộ đọc giọng nói AI (OpenAI TTS / edge-tts / espeak-ng); trình duyệt sẽ dùng giọng đọc nội bộ.',
      { statusCode: 501, code: 'NO_TTS_PROVIDER', details: { needsTtsEngine: true } }
    );
  }

  const errors = [];
  for (const cand of candidates) {
    try {
      if (cand.kind === 'openai-tts') {
        return await synthesizeWithOpenAi(cand, cleanText, langInfo, voice, rate, fetchImpl);
      }
      return await synthesizeWithLocalCli(cand, cleanText, langInfo, voice, rate);
    } catch (err) {
      errors.push(`${cand.label}: ${err.message}`);
    }
  }

  throw new VoiceEngineError(`Tạo giọng đọc thất bại (${errors.join(' | ')})`, {
    statusCode: 502,
    code: 'TTS_FAILED',
    details: { errors }
  });
}
