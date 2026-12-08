import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cleanTextForSpeech,
  getVoiceCapabilities,
  normalizeAudioMime,
  normalizeVoiceLang,
  synthesizeSpeech,
  transcribeAudio,
  VoiceEngineError
} from '../src/voice.mjs';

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
});
