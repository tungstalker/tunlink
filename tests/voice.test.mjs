import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  applyVietnameseTechGlossary,
  buildVoiceRefinePrompt,
  cleanTextForSpeech,
  detectLocalVoiceTools,
  getVoiceCapabilities,
  getVoiceVenvPaths,
  normalizeAudioMime,
  normalizeVoiceLang,
  sanitizeRefinedTranscript,
  stopLocalVoiceWorker,
  synthesizeSpeech,
  transcribeAudio,
  VoiceEngineError
} from '../src/voice.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function mockAiPool(providers = []) {
  return {
    getDecryptedApiProvidersForProbe: () => providers
  };
}

const NO_LOCAL_TOOLS = {
  hasWhisperCli: false,
  hasFasterWhisper: false,
  hasEdgeTts: false,
  hasPiper: false,
  hasEspeakNg: false
};

test('normalizeAudioMime and normalizeVoiceLang normalize codecs and locales cleanly', () => {
  assert.deepEqual(normalizeAudioMime('audio/webm;codecs=opus'), { mime: 'audio/webm', ext: 'webm' });
  assert.deepEqual(normalizeAudioMime('audio/mp4; codecs=mp4a.40.2'), { mime: 'audio/mp4', ext: 'm4a' });
  assert.deepEqual(normalizeVoiceLang('en-GB'), { bcp47: 'en-US', iso2: 'en', label: 'English' });
  assert.deepEqual(normalizeVoiceLang('vi-VN'), { bcp47: 'vi-VN', iso2: 'vi', label: 'Vietnamese' });
});

test('cleanTextForSpeech strips code blocks, URLs, markdown, and emojis', () => {
  const cleaned = cleanTextForSpeech('Xin chào **bạn**! Xem https://example.com ```js\nconsole.log(1)\n``` 🚀 `test`');
  assert.equal(cleaned, 'Xin chào bạn ! Xem (đoạn mã nguồn) test');
});

test('getVoiceCapabilities reports STT and TTS providers without exposing keys', async () => {
  const aiPool = mockAiPool([
    { id: 'p1', provider: 'groq', label: 'Groq Free', baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'secret-1' },
    { id: 'p2', provider: 'openai', label: 'OpenAI Main', baseUrl: 'https://api.openai.com/v1', apiKey: 'secret-2' }
  ]);
  const caps = await getVoiceCapabilities({ aiPool, localToolsOverride: NO_LOCAL_TOOLS });
  assert.equal(caps.stt.available, true);
  assert.equal(caps.tts.available, true);
  assert.equal(caps.stt.providers.length, 2);
  assert.equal(caps.tts.providers.length, 1);
  assert.equal(JSON.stringify(caps).includes('secret-'), false);
});

test('transcribeAudio validates empty audio and missing providers cleanly', async () => {
  await assert.rejects(
    () => transcribeAudio({ audioBuffer: Buffer.alloc(0), aiPool: mockAiPool([]), localToolsOverride: NO_LOCAL_TOOLS }),
    (err) => err instanceof VoiceEngineError && err.statusCode === 400 && err.code === 'EMPTY_AUDIO'
  );

  await assert.rejects(
    () => transcribeAudio({ audioBuffer: Buffer.from('abc'), aiPool: mockAiPool([]), localToolsOverride: NO_LOCAL_TOOLS }),
    (err) => err instanceof VoiceEngineError && err.statusCode === 501 && err.code === 'NO_STT_PROVIDER' && err.details?.needsSttEngine === true
  );
});

test('transcribeAudio calls Groq/OpenAI Whisper endpoint and falls back to Gemini on error', async () => {
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, method: opts.method, headers: opts.headers });
    if (url.includes('groq.com')) {
      return new Response('rate limit', { status: 429 });
    }
    if (url.includes('generativelanguage.googleapis.com')) {
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Xin chào TunLink AI' }] } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('unexpected', { status: 500 });
  };

  const aiPool = mockAiPool([
    { id: 'g1', provider: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'k-groq' },
    { id: 'gm1', provider: 'gemini', label: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', apiKey: 'k-gem' }
  ]);

  const out = await transcribeAudio({
    audioBuffer: Buffer.from('fake-webm-bytes'),
    mimeType: 'audio/webm;codecs=opus',
    language: 'vi-VN',
    aiPool,
    fetchImpl: fakeFetch,
    localToolsOverride: NO_LOCAL_TOOLS
  });

  assert.equal(out.ok, true);
  assert.equal(out.text, 'Xin chào TunLink AI');
  assert.equal(out.provider, 'gemini');
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /groq\.com\/openai\/v1\/audio\/transcriptions$/);
  assert.equal(calls[1].headers['x-goog-api-key'], 'k-gem');
});

test('synthesizeSpeech uses OpenAI /audio/speech when configured', async () => {
  const fakeAudio = Buffer.from('ID3-mp3-bytes');
  const fakeFetch = async (url, opts) => {
    assert.match(url, /api\.openai\.com\/v1\/audio\/speech$/);
    const body = JSON.parse(opts.body);
    assert.equal(body.input, 'Xin chào');
    assert.equal(body.voice, 'nova');
    return new Response(fakeAudio, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
  };

  const aiPool = mockAiPool([
    { id: 'o1', provider: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: 'k-openai' }
  ]);
  const res = await synthesizeSpeech({
    text: 'Xin chào',
    language: 'vi-VN',
    rate: 1.1,
    aiPool,
    fetchImpl: fakeFetch,
    localToolsOverride: NO_LOCAL_TOOLS
  });
  assert.equal(res.contentType, 'audio/mpeg');
  assert.equal(res.provider, 'openai');
  assert.equal(Buffer.compare(res.buffer, fakeAudio), 0);
});

test('Frontend and server wire voice-assistant.js, Voice Chat UI, and /api/chat/voice/* routes', () => {
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const voiceJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'voice-assistant.js'), 'utf8');
  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');

  assert.match(chatHtml, /src="\/voice-assistant\.js"/);
  assert.match(chatHtml, /id="btn-composer-voice-call"/);
  assert.match(chatHtml, /id="sel-voice-stt-engine"/);
  assert.match(chatHtml, /id="sel-voice-tts-voice"/);
  assert.match(indexHtml, /src="\/voice-assistant\.js"/);
  assert.match(indexHtml, /id="btn-qchat-voice-call"/);

  assert.match(voiceJs, /global\.TunLinkVoice\s*=/);
  assert.match(voiceJs, /\/api\/chat\/voice\/transcribe/);
  assert.match(voiceJs, /\/api\/chat\/voice\/tts/);
  assert.match(chatJs, /TunLinkVoice/);
  assert.match(appJs, /TunLinkVoice/);

  assert.match(serverMjs, /\/api\/chat\/voice\/capabilities/);
  assert.match(serverMjs, /\/api\/chat\/voice\/transcribe/);
  assert.match(serverMjs, /\/api\/chat\/voice\/tts/);
  assert.match(serverMjs, /stopLocalVoiceWorker/);

  assert.match(chatHtml, /id="sel-voice-mic-device"/);
  assert.match(chatHtml, /id="btn-voice-test-mic"/);
  assert.match(chatJs, /suppressMicClickUntil/);
  assert.match(chatJs, /voiceSessionSeq/);
  assert.match(appJs, /qchatVoiceSeq/);
  assert.match(voiceJs, /listMicrophones/);
  assert.match(voiceJs, /testMicrophone/);
  assert.match(voiceJs, /silent-mic/);

  // Dictation-first UX, Stop button instead of "Gửi ngay", icon-only tooltips & dual-axis composer
  assert.match(chatHtml, /class="composer composer-card"/);
  assert.match(chatHtml, /id="btn-voice-commit"[^>]*icon-tip-btn[^>]*data-tooltip="Dừng nói và đưa chữ vào ô chat"/);
  assert.doesNotMatch(chatHtml, /Gửi ngay/);
  assert.match(chatHtml, /id="btn-mic"[^>]*icon-tip-btn[^>]*data-tooltip=/);
  assert.match(chatHtml, /id="btn-composer-voice-call"[^>]*icon-tip-btn[^>]*data-tooltip=/);
  assert.match(indexHtml, /id="btn-qchat-mic"[^>]*qchat-icon-btn icon-tip-btn[^>]*data-tooltip=/);
  assert.match(indexHtml, /id="btn-qchat-voice-call"[^>]*qchat-icon-btn icon-tip-btn[^>]*data-tooltip=/);
  assert.match(indexHtml, /id="btn-qchat-tts"[^>]*qchat-icon-btn icon-tip-btn[^>]*data-tooltip=/);
  assert.match(chatJs, /voiceAutoSend = localStorage\.getItem\('tunlink_voice_autosend'\) === '1'/);
  assert.match(chatJs, /syncChatInputHeight/);
  assert.match(chatJs, /\.classList\.toggle\('is-expanded'/);
  assert.match(appJs, /syncQchatInputHeight/);

  // AI Swarm voice refinement contracts
  assert.match(serverMjs, /\/api\/chat\/voice\/refine/);
  assert.match(chatHtml, /id="sel-voice-ai-refine"/);
  assert.match(chatHtml, /id="btn-voice-undo-refine"/);
  assert.match(chatHtml, /id="btn-voice-refine-now"/);
  assert.match(voiceJs, /refineTranscript/);
  assert.match(chatJs, /runAiVoiceRefine/);
  assert.match(appJs, /refineTranscript/);
});

test('getVoiceVenvPaths & detectLocalVoiceTools resolve Linux/Windows venv paths and stopLocalVoiceWorker is safe', async () => {
  const lin = getVoiceVenvPaths({ homeDir: '/home/demo', platform: 'linux' });
  assert.equal(lin.venvDir, '/home/demo/.local/share/tunlink-voice/venv');
  assert.equal(lin.pythonCandidates[0], '/home/demo/.local/share/tunlink-voice/venv/bin/python');
  assert.equal(lin.edgeTtsCandidates[0], '/home/demo/.local/share/tunlink-voice/venv/bin/edge-tts');

  const win = getVoiceVenvPaths({
    homeDir: 'C:\\Users\\Demo',
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\Demo\\AppData\\Local' }
  });
  assert.equal(win.venvDir, 'C:\\Users\\Demo\\AppData\\Local\\TunLink\\voice-venv');
  assert.equal(win.pythonCandidates[0], 'C:\\Users\\Demo\\AppData\\Local\\TunLink\\voice-venv\\Scripts\\python.exe');
  assert.equal(win.edgeTtsCandidates[0], 'C:\\Users\\Demo\\AppData\\Local\\TunLink\\voice-venv\\Scripts\\edge-tts.exe');

  const missing = await detectLocalVoiceTools({
    force: true,
    customPaths: {
      pythonCandidates: ['/nonexistent/tunlink-venv/bin/python'],
      edgeTtsCandidates: ['/nonexistent/tunlink-venv/bin/edge-tts']
    }
  });
  assert.equal(missing.hasFasterWhisper, false);
  assert.equal(missing.hasEdgeTts, false);

  stopLocalVoiceWorker();
});

test('TunLinkVoice browser session preserves interim transcripts, sets continuous=true, and falls back to server recorder', async () => {
  const voiceJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'voice-assistant.js'), 'utf8');
  const recInstances = [];
  const mediaRecInstances = [];
  let transcribeCalls = 0;

  class MockSpeechRecognition {
    constructor() {
      this.lang = '';
      this.interimResults = false;
      this.continuous = false;
      recInstances.push(this);
    }
    start() {
      if (this.onstart) this.onstart();
    }
    stop() {
      if (this.onend) this.onend();
    }
  }

  class MockMediaRecorder {
    constructor(stream, opts = {}) {
      this.stream = stream;
      this.mimeType = opts.mimeType || 'audio/webm';
      this.state = 'inactive';
      mediaRecInstances.push(this);
    }
    static isTypeSupported() {
      return true;
    }
    start() {
      this.state = 'recording';
      if (this.onstart) this.onstart();
    }
    stop() {
      this.state = 'inactive';
      if (this.ondataavailable) {
        this.ondataavailable({ data: new Blob([new Uint8Array(900)], { type: this.mimeType }) });
      }
      if (this.onstop) this.onstop();
    }
  }

  const sandbox = {
    window: null,
    navigator: {
      userAgent: 'Mozilla/5.0 X11; Linux x86_64',
      mediaDevices: {
        getUserMedia: async () => ({ getTracks: () => [{ stop() {}, label: 'Mock Mic' }], getAudioTracks: () => [{ label: 'Mock Mic' }] }),
        enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'm1', label: 'Mock Mic' }]
      }
    },
    location: { hostname: 'localhost' },
    isSecureContext: true,
    SpeechRecognition: MockSpeechRecognition,
    MediaRecorder: MockMediaRecorder,
    Blob,
    AbortSignal,
    URL,
    fetch: async (url) => {
      if (url === '/api/chat/voice/capabilities') {
        return new Response(JSON.stringify({ stt: { available: true, providers: [] }, tts: { available: true, providers: [] } }), { status: 200 });
      }
      if (String(url).startsWith('/api/chat/voice/transcribe')) {
        transcribeCalls += 1;
        return new Response(JSON.stringify({ ok: true, text: 'kiểm tra server whisper' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval
  };
  sandbox.window = sandbox;
  vm.runInNewContext(voiceJs, sandbox);

  // 1. Browser mode: continuous must be true and interim transcript must NOT be dropped on end
  let submitted = '';
  const s1 = sandbox.TunLinkVoice.createSession({
    engine: 'browser',
    autoSubmit: true,
    vadSilenceMs: 40,
    onSubmit: (txt) => { submitted = txt; }
  });
  await s1.start();
  assert.equal(recInstances[0].continuous, true);
  recInstances[0].onresult({
    results: [Object.assign([{ transcript: 'xin chào tunlink' }], { isFinal: false })]
  });
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(submitted, 'xin chào tunlink');

  // 2. Auto mode: network error on Web Speech API immediately falls back to Server AI recorder
  let fallbackSubmitted = '';
  const s2 = sandbox.TunLinkVoice.createSession({
    engine: 'auto',
    autoSubmit: true,
    onSubmit: (txt) => { fallbackSubmitted = txt; }
  });
  await s2.start();
  const r2 = recInstances[1];
  r2.onerror({ error: 'network' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(mediaRecInstances.length, 1);
  mediaRecInstances[0].stop();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(transcribeCalls, 1);
  assert.equal(fallbackSubmitted, 'kiểm tra server whisper');

  // 3. Dictation loop mode (continuous=true, autoSubmit=false): accumulates across browser pauses and waits for Stop without auto-submitting
  let dictFinal = '';
  let dictSubmitted = false;
  const dictInterims = [];
  const s3 = sandbox.TunLinkVoice.createSession({
    engine: 'browser',
    autoSubmit: false,
    continuous: true,
    baseText: 'Dòng 1:',
    onInterim: (txt) => dictInterims.push(txt),
    onFinal: (txt) => { dictFinal = txt; },
    onSubmit: () => { dictSubmitted = true; }
  });
  await s3.start();
  const r3a = recInstances[2];
  r3a.onresult({ results: [Object.assign([{ transcript: 'câu thứ nhất' }], { isFinal: true })] });
  r3a.onend(); // simulates browser pause before user presses Stop
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(recInstances.length, 4);
  const r3b = recInstances[3];
  r3b.onresult({ results: [Object.assign([{ transcript: 'câu thứ hai' }], { isFinal: false })] });
  s3.stop({ commit: true });
  assert.equal(dictSubmitted, false);
  assert.equal(dictFinal, 'Dòng 1: câu thứ nhất câu thứ hai');
  assert.ok(dictInterims.includes('Dòng 1: câu thứ nhất'));
});

test('applyVietnameseTechGlossary, buildVoiceRefinePrompt, and sanitizeRefinedTranscript normalize Vietnamese speech cleanly', () => {
  const fixed = applyVietnameseTechGlossary('tối ưu lại đoạn chát bên tương linh và chống ngủ trên u bun tu rồi đẩy lên gít húp như anti gravity');
  assert.equal(fixed, 'tối ưu lại đoạn chat bên TunLink và chống ngủ trên Ubuntu rồi đẩy lên GitHub như Antigravity');

  // Preserve real Vietnamese word "chát" when not preceded by chat-noun
  assert.equal(applyVietnameseTechGlossary('trà xanh vị chát'), 'trà xanh vị chát');

  const promptObj = buildVoiceRefinePrompt({ text: 'kiem tra tương linh', language: 'vi-VN', contextHint: 'TunLink' });
  assert.equal(promptObj.messages.length, 2);
  assert.match(promptObj.system, /KHÔNG trả lời câu hỏi/);
  assert.match(promptObj.user, /Ngữ cảnh hiện tại: TunLink/);

  const sanitized = sanitizeRefinedTranscript('<think>suy nghĩ...</think>\nĐoạn văn đã sửa: "Tối ưu lại đoạn chat trên tương linh và gít húp giúp anh."', 'toi uu tuong linh');
  assert.equal(sanitized, 'Tối ưu lại đoạn chat trên TunLink và GitHub giúp anh.');

  // Guard against runaway AI answers
  const runaway = sanitizeRefinedTranscript('Chắc chắn rồi! '.repeat(80), 'kiểm tra giúp anh');
  assert.equal(runaway, 'kiểm tra giúp anh');
});

test('SwarmOrchestrator.refineVoiceTranscript calls available Swarm AI and falls back to glossary when offline', async () => {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-refine-test-'));
  try {
    let aiOnline = true;
    const orch = new SwarmOrchestrator({
      dataDir: tmpDataDir,
      getConfig: () => ({ nodeId: 'n1', nodeName: 'Ubuntu-Main', activeModel: 'qwen3:8b' }),
      getLinkedNodes: async () => aiOnline
        ? [{ nodeId: 'n1', nodeName: 'Ubuntu-Main', isSelf: true, online: true, ollama: { available: true, models: [{ name: 'qwen3:8b' }] }, agents: {} }]
        : [{ nodeId: 'n1', nodeName: 'Ubuntu-Main', isSelf: true, online: true, ollama: { available: false, models: [] }, agents: {} }],
      resolveTarget: () => ({ isSelf: true }),
      peerAuthHeaders: () => ({})
    });

    orch.callNodeAi = async ({ messages }) => {
      assert.equal(messages.length, 2);
      return { ok: true, engine: 'local-ai', model: 'qwen3:8b', nodeName: 'Ubuntu-Main', reply: 'Tối ưu lại đoạn chat trên TunLink giúp anh.' };
    };

    const resOnline = await orch.refineVoiceTranscript({ text: 'toi uu doan chat tuong linh giup anh', language: 'vi-VN' });
    assert.equal(resOnline.ok, true);
    assert.equal(resOnline.usedAi, true);
    assert.equal(resOnline.provider, 'qwen3:8b');
    assert.equal(resOnline.text, 'Tối ưu lại đoạn chat trên TunLink giúp anh.');

    aiOnline = false;
    const resOffline = await orch.refineVoiceTranscript({ text: 'đẩy lên gít húp cho tương linh', language: 'vi-VN' });
    assert.equal(resOffline.ok, true);
    assert.equal(resOffline.usedAi, false);
    assert.equal(resOffline.provider, 'glossary');
    assert.equal(resOffline.text, 'đẩy lên GitHub cho TunLink');
  } finally {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
});

test('SwarmOrchestrator.refineVoiceTranscript skips dead local Ollama lead and fails over CLI auth errors with cooldown', async () => {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-refine-failover-'));
  try {
    const calledEngines = [];
    const orch = new SwarmOrchestrator({
      dataDir: tmpDataDir,
      getConfig: () => ({
        nodeId: 'n1',
        nodeName: 'Ubuntu-Main',
        leadAi: { nodeId: 'n1', engine: 'local-ai', model: 'qwen3.6' }
      }),
      getLinkedNodes: async () => [
        {
          nodeId: 'n1',
          nodeName: 'Ubuntu-Main',
          isSelf: true,
          online: true,
          ollama: { available: false, models: [] },
          agents: { agy: { id: 'agy', available: true }, gemini: { id: 'gemini', available: true } }
        },
        {
          nodeId: 'n2',
          nodeName: 'Worker-3080',
          isSelf: false,
          online: true,
          ollama: { available: true, models: [] },
          agents: { claude: { id: 'claude', available: false }, gemini: { id: 'gemini', available: true } }
        }
      ],
      resolveTarget: () => ({ isSelf: true }),
      peerAuthHeaders: () => ({})
    });

    const roster = [
      { nodeId: 'n1', isSelf: true, engines: [], ollamaAvailable: false, models: [], clis: ['gemini', 'agy'] },
      { nodeId: 'n2', isSelf: false, engines: [], ollamaAvailable: true, models: [], clis: ['gemini'] }
    ];
    // Dead local-ai lead (ollamaAvailable=false) is skipped; agy ranks ahead of gemini
    const cands = orch._listVoiceRefineCandidates({ nodeId: 'n1', engine: 'local-ai', model: 'qwen3.6' }, roster);
    assert.deepEqual(
      cands.map((c) => `${c.nodeId}:${c.engine}`),
      ['n1:agy', 'n1:gemini', 'n2:gemini']
    );

    // Override _listVoiceRefineCandidates? No, let's test real failover & cooldown when first CLI fails auth
    orch._listVoiceRefineCandidates = ((orig) => (lead, r, now) => {
      const base = orig.call(orch, lead, r, now);
      // Put gemini first only if it is not cooled down so we prove auth error triggers failover + cooldown
      const g = base.find((c) => c.engine === 'gemini' && c.nodeId === 'n1');
      const a = base.find((c) => c.engine === 'agy' && c.nodeId === 'n1');
      if (g && a) return [g, a];
      return base;
    })(orch._listVoiceRefineCandidates);

    orch.callNodeAi = async ({ targetNodeId, engine }) => {
      calledEngines.push(`${targetNodeId}:${engine}`);
      if (engine === 'gemini') {
        return { ok: false, engine: 'gemini', reply: 'Please set an Auth method in your config' };
      }
      return { ok: true, engine: 'agy', model: 'agy', nodeName: 'Ubuntu-Main', reply: 'Tối ưu lại đoạn chat bên TunLink giúp anh.' };
    };

    const firstRes = await orch.refineVoiceTranscript({ text: 'tối ưu đoạn chát tương linh', language: 'vi-VN' });
    assert.equal(firstRes.usedAi, true);
    assert.equal(firstRes.provider, 'agy');
    assert.equal(firstRes.text, 'Tối ưu lại đoạn chat bên TunLink giúp anh.');
    assert.deepEqual(calledEngines, ['n1:gemini', 'n1:agy']);

    // Second call skips cooled-down n1:gemini directly!
    calledEngines.length = 0;
    const secondRes = await orch.refineVoiceTranscript({ text: 'tối ưu đoạn chát tương linh', language: 'vi-VN' });
    assert.equal(secondRes.usedAi, true);
    assert.deepEqual(calledEngines, ['n1:agy']);
  } finally {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
});

test('getVoiceCapabilities reports highAccuracy GPU Whisper and TunLinkVoice auto mode prefers server GPU with vocal audio chain', async () => {
  const gpuCaps = await getVoiceCapabilities({
    aiPool: mockAiPool([]),
    localToolsOverride: {
      hasFasterWhisper: true,
      hasCuda: true,
      hasWhisperCli: false,
      hasEdgeTts: true,
      hasPiper: false,
      hasEspeakNg: false,
      pythonBin: '/usr/bin/python3'
    }
  });
  assert.equal(gpuCaps.stt.available, true);
  assert.equal(gpuCaps.stt.highAccuracy, true);
  assert.equal(gpuCaps.stt.providers[0].model, 'deepdml/faster-whisper-large-v3-turbo-ct2');

  const voiceJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'voice-assistant.js'), 'utf8');
  const recorderCalls = [];
  const gumConstraints = [];
  const createdFilters = [];
  let compressorUsed = false;
  let webSpeechStarted = false;

  class MockSpeechRecognition {
    start() { webSpeechStarted = true; }
    stop() {}
  }

  class MockMediaRecorder {
    constructor(stream, opts = {}) {
      this.stream = stream;
      this.mimeType = opts.mimeType || 'audio/webm';
      this.audioBitsPerSecond = opts.audioBitsPerSecond || 0;
      this.state = 'inactive';
      recorderCalls.push(this);
    }
    static isTypeSupported() { return true; }
    start() {
      this.state = 'recording';
      if (this.onstart) this.onstart();
    }
    stop() {
      this.state = 'inactive';
      if (this.ondataavailable) {
        this.ondataavailable({ data: new Blob([new Uint8Array(900)], { type: this.mimeType }) });
      }
      if (this.onstop) this.onstop();
    }
  }

  const processedStream = { id: 'studio-stream', getTracks: () => [], getAudioTracks: () => [{ label: 'Studio Processed' }] };
  class MockAudioContext {
    constructor() { this.state = 'running'; }
    async resume() {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createBiquadFilter() {
      const f = { type: '', frequency: { value: 0 }, Q: { value: 0 }, gain: { value: 0 }, connect() {}, disconnect() {} };
      createdFilters.push(f);
      return f;
    }
    createDynamicsCompressor() {
      compressorUsed = true;
      return { threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, connect() {}, disconnect() {} };
    }
    createMediaStreamDestination() {
      return { stream: processedStream, disconnect() {} };
    }
    createAnalyser() {
      return { fftSize: 512, getByteTimeDomainData(arr) { arr.fill(140); } };
    }
  }

  const sandbox = {
    window: null,
    navigator: {
      userAgent: 'Mozilla/5.0 X11; Linux x86_64',
      mediaDevices: {
        getUserMedia: async (c) => {
          gumConstraints.push(c);
          return { getTracks: () => [{ stop() {}, label: 'Studio Mic' }], getAudioTracks: () => [{ label: 'Studio Mic' }] };
        },
        enumerateDevices: async () => []
      }
    },
    location: { hostname: 'localhost' },
    isSecureContext: true,
    AudioContext: MockAudioContext,
    SpeechRecognition: MockSpeechRecognition,
    MediaRecorder: MockMediaRecorder,
    Blob,
    AbortSignal,
    URL,
    fetch: async (url) => {
      if (url === '/api/chat/voice/capabilities') {
        return new Response(JSON.stringify({ stt: { available: true, highAccuracy: true, providers: [] }, tts: { available: true, providers: [] } }), { status: 200 });
      }
      if (String(url).startsWith('/api/chat/voice/transcribe')) {
        return new Response(JSON.stringify({ ok: true, text: 'nhận diện gpu chuẩn xác' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval
  };
  sandbox.window = sandbox;
  vm.runInNewContext(voiceJs, sandbox);

  let finalOut = '';
  const sess = sandbox.TunLinkVoice.createSession({
    engine: 'auto',
    autoSubmit: false,
    onFinal: (txt) => { finalOut = txt; }
  });
  await sess.start();
  assert.equal(webSpeechStarted, false);
  assert.equal(gumConstraints[0].audio.echoCancellation, false);
  assert.equal(createdFilters.some((f) => f.type === 'highpass' && f.frequency.value === 85), true);
  assert.equal(createdFilters.some((f) => f.type === 'peaking' && f.frequency.value === 2800 && f.gain.value === 3), true);
  assert.equal(compressorUsed, true);
  assert.equal(recorderCalls[0].stream, processedStream);
  assert.equal(recorderCalls[0].audioBitsPerSecond, 128000);
  sess.stop({ commit: true });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(finalOut, 'nhận diện gpu chuẩn xác');
});
