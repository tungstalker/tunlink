(function (global) {
  'use strict';

  const SpeechRecCtor = global.SpeechRecognition || global.webkitSpeechRecognition || null;
  const hasTts = typeof global !== 'undefined' && 'speechSynthesis' in global;
  const hasMediaRec = Boolean(
    global.navigator?.mediaDevices?.getUserMedia && typeof global.MediaRecorder !== 'undefined'
  );

  let cachedCapabilities = null;
  let cachedCapsAt = 0;
  let audioCtx = null;
  let audioUnlocked = false;
  let voicesListenerAttached = false;
  const voiceChangeCallbacks = new Set();

  let activeAudioEl = null;
  let activeAudioUrl = '';
  let activeTtsSession = null;
  let activeTtsAbort = null;
  const pendingAudioUrls = new Set();
  let activeTtsResumeTimer = null;
  let activeTtsWatchdog = null;
  let consecutiveNoSpeech = 0;

  let browserSttFailed = false;
  try {
    browserSttFailed = global.sessionStorage?.getItem('tunlink_voice_browser_stt_failed') === '1';
  } catch {}

  function setBrowserSttFailed(val) {
    browserSttFailed = Boolean(val);
    try {
      if (global.sessionStorage) {
        if (browserSttFailed) global.sessionStorage.setItem('tunlink_voice_browser_stt_failed', '1');
        else global.sessionStorage.removeItem('tunlink_voice_browser_stt_failed');
      }
    } catch {}
  }

  function fetchWithBoundedTimeout(promise, ms = 1200) {
    return Promise.race([
      promise,
      new Promise((resolve) => setTimeout(() => resolve(null), ms))
    ]);
  }

  function cleanTextForSpeech(raw) {
    let out = String(raw || '');
    if (!out.trim()) return '';
    out = out
      .replace(/```[\s\S]*?```/g, '\n')
      .replace(/^\s*(?:[│├└┌┐┘┤┬┴┼─|+\s]*[├└]──|│\s{2,}).*$/gm, '')
      .replace(/^\s*(?:\$\s+)?(?:git|npm|npx|node|curl|wget|sudo|systemctl|docker|docker-compose|python3?|pip3?|bash|sh|chmod|chown|mkdir|rm|cp|mv|ls|cat|grep|rg|sed|awk|tail|head|cd|export|adb|gradle|\.\/gradlew)\s+.*$/gim, '')
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/\b(?:https?|file):\/\/\S+/gi, '')
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
      .replace(/\b[0-9a-f]{16,}\b/gi, '')
      .replace(/(?:\/[\w.-]+){3,}\/([\w.-]+)/g, '$1')
      .replace(/(?:[A-Za-z]:)?(?:\\[\w.-]+){3,}\\([\w.-]+)/g, '$1')
      .replace(/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-*:?\s*$/gm, '')
      .replace(/\|/g, ', ');

    out = out
      .split(/\r?\n/)
      .map((line) => {
        let trimmed = line.trim();
        if (!trimmed) return '';
        trimmed = trimmed.replace(/^#{1,6}\s+/, '');
        trimmed = trimmed.replace(/^(?:[-*•+]|\d+[.)])\s+/, '');
        trimmed = trimmed.replace(/^>\s+/, '').trim();
        if (/^(?:🧪\s*)?(?:kiểm tra|lệnh chạy|command|cấu trúc file|thư mục)\s*:?\s*$/i.test(trimmed)) return '';
        if (!trimmed) return '';
        if (!/[.!?:;。！？…]$/.test(trimmed)) trimmed += '.';
        return trimmed;
      })
      .filter(Boolean)
      .join(' ');

    out = out
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/[*_~#>]/g, '')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
      .replace(/<->|↔/g, ' qua lại ')
      .replace(/=>|->|→/g, ' sang ')
      .replace(/>=/g, ' lớn hơn hoặc bằng ')
      .replace(/<=/g, ' nhỏ hơn hoặc bằng ')
      .replace(/(\d+(?:[.,]\d+)?)\s*%/g, '$1 phần trăm')
      .replace(/(\d+(?:[.,]\d+)?)\s*°\s*C\b/gi, '$1 độ C')
      .replace(/\b24\/7\b/g, '24 trên 7')
      .replace(/\b1[- ]click\b/gi, 'một chạm')
      .replace(/\bv(\d+)\.(\d+)\.(\d+)\b/gi, 'phiên bản $1 chấm $2 chấm $3')
      .replace(/(\d+(?:[.,]\d+)?)\s*ms\b/gi, '$1 mili giây')
      .replace(/(\d+(?:[.,]\d+)?)(KB|MB|GB|TB|Hz|MHz|GHz|fps)\b/gi, '$1 $2')
      .replace(/\s+/g, ' ')
      .replace(/\s+([,.!?;:])/g, '$1')
      .replace(/,\s*\./g, '.')
      .replace(/\.{2,}/g, '.')
      .replace(/([,.!?;:])\s*\1+/g, '$1')
      .trim();

    return out.slice(0, 6000);
  }

  function splitServerTtsChunks(text, firstMax = 150, nextMax = 320) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    const rawSentences = clean.match(/[^.!?;。！？…]+[.!?;。！？…]*\s*/g) || [clean];
    const pieces = [];
    for (const raw of rawSentences) {
      let s = raw.trim();
      if (!s) continue;
      const limit = pieces.length === 0 ? firstMax : nextMax;
      while (s.length > limit) {
        let cut = -1;
        for (const sep of ['; ', ': ', ', ']) {
          const idx = s.lastIndexOf(sep, limit);
          if (idx >= Math.floor(limit * 0.35)) {
            cut = idx + 1;
            break;
          }
        }
        if (cut === -1) {
          const sp = s.lastIndexOf(' ', limit);
          cut = sp >= Math.floor(limit * 0.3) ? sp : limit;
        }
        const head = s.slice(0, cut).trim();
        if (head) pieces.push(head);
        s = s.slice(cut).trim();
      }
      if (s) pieces.push(s);
    }
    const chunks = [];
    let cur = '';
    for (const p of pieces) {
      const cap = chunks.length === 0 ? firstMax : nextMax;
      if (!cur) {
        cur = p;
      } else if (cur.length + 1 + p.length <= cap) {
        cur = `${cur} ${p}`;
      } else {
        chunks.push(cur);
        cur = p;
      }
    }
    if (cur) chunks.push(cur);
    return chunks;
  }

  // Chrome/Android TTS silently stalls after ~15s -> split into short chunks.
  function splitSpeechChunks(text, maxLen = 200) {
    const parts = String(text || '').match(/[^.!?;:\n。！？]+[.!?;:。！？]*\s*/g) || [String(text || '')];
    const chunks = [];
    let cur = '';
    for (const raw of parts) {
      let p = raw;
      while (p.length > maxLen) {
        const cutAt = p.lastIndexOf(' ', maxLen) > 40 ? p.lastIndexOf(' ', maxLen) : maxLen;
        if (cur.trim()) {
          chunks.push(cur.trim());
          cur = '';
        }
        chunks.push(p.slice(0, cutAt).trim());
        p = p.slice(cutAt);
      }
      if ((cur + p).length > maxLen && cur.trim()) {
        chunks.push(cur.trim());
        cur = '';
      }
      cur += p;
    }
    if (cur.trim()) chunks.push(cur.trim());
    return chunks.filter(Boolean);
  }

  function ensureVoicesListener() {
    if (!hasTts || voicesListenerAttached) return;
    voicesListenerAttached = true;
    const notify = () => {
      voiceChangeCallbacks.forEach((cb) => {
        try { cb(getVoices()); } catch {}
      });
    };
    try {
      if (typeof global.speechSynthesis.addEventListener === 'function') {
        global.speechSynthesis.addEventListener('voiceschanged', notify);
      } else {
        global.speechSynthesis.onvoiceschanged = notify;
      }
    } catch {}
  }

  function getVoices(langFilter = '') {
    if (!hasTts) return [];
    ensureVoicesListener();
    let list = [];
    try {
      list = global.speechSynthesis.getVoices() || [];
    } catch {
      list = [];
    }
    if (!langFilter) return list;
    const prefix = String(langFilter).toLowerCase().slice(0, 2);
    return [...list].sort((a, b) => {
      const al = String(a.lang || '').toLowerCase();
      const bl = String(b.lang || '').toLowerCase();
      const aExact = al === String(langFilter).toLowerCase() ? 0 : al.startsWith(prefix) ? 1 : 2;
      const bExact = bl === String(langFilter).toLowerCase() ? 0 : bl.startsWith(prefix) ? 1 : 2;
      if (aExact !== bExact) return aExact - bExact;
      const aNat = /natural|neural|google|microsoft|hoaimy|namminh|linh/i.test(a.name || '') ? 0 : 1;
      const bNat = /natural|neural|google|microsoft|hoaimy|namminh|linh/i.test(b.name || '') ? 0 : 1;
      return aNat - bNat;
    });
  }

  function onVoicesChanged(cb) {
    if (typeof cb !== 'function') return () => {};
    ensureVoicesListener();
    voiceChangeCallbacks.add(cb);
    return () => voiceChangeCallbacks.delete(cb);
  }

  function scoreBrowserVoice(v, targetLang) {
    const vLang = String(v?.lang || '').toLowerCase();
    const target = String(targetLang || 'vi-VN').toLowerCase();
    const prefix = target.slice(0, 2);
    const name = String(v?.name || '');
    let score = 0;
    if (vLang === target) score += 80;
    else if (vLang.startsWith(prefix)) score += 50;
    else score -= 100;

    if (/online\s*\(natural\)|neural|hoaimy|namminh/i.test(name)) score += 100;
    else if (/google/i.test(name)) score += 60;
    else if (/\b(linh|an|mai)\b/i.test(name)) score += 40;
    if (/espeak/i.test(name)) score -= 100;
    return score;
  }

  function pickBestVoice(lang, preferredUri = '') {
    const uri = String(preferredUri || '');
    if (uri === '__auto__' || uri === '__server__' || uri.startsWith('__server__:')) {
      return null;
    }
    const voices = getVoices(lang);
    if (uri) {
      const matched = voices.find((v) => v.voiceURI === uri || v.name === uri);
      if (matched) return matched;
    }
    if (voices.length === 0) return null;
    const prefix = String(lang || 'vi-VN').toLowerCase().slice(0, 2);
    const langMatches = voices.filter((v) => String(v.lang || '').toLowerCase().startsWith(prefix));
    const pool = langMatches.length > 0 ? langMatches : voices;
    return [...pool].sort((a, b) => scoreBrowserVoice(b, lang) - scoreBrowserVoice(a, lang))[0] || null;
  }

  function unlockAudio() {
    try {
      const Ctx = global.AudioContext || global.webkitAudioContext;
      if (Ctx && !audioCtx) audioCtx = new Ctx();
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
    } catch {}
    if (hasTts && !audioUnlocked) {
      audioUnlocked = true;
      try {
        const u = new SpeechSynthesisUtterance('');
        u.volume = 0;
        global.speechSynthesis.speak(u);
      } catch {}
    }
  }

  function clearTtsTimers() {
    if (activeTtsResumeTimer) {
      clearInterval(activeTtsResumeTimer);
      activeTtsResumeTimer = null;
    }
    if (activeTtsWatchdog) {
      clearTimeout(activeTtsWatchdog);
      activeTtsWatchdog = null;
    }
  }

  function releasePendingAudioUrls() {
    if (activeAudioUrl) {
      try { URL.revokeObjectURL(activeAudioUrl); } catch {}
      activeAudioUrl = '';
    }
    for (const u of pendingAudioUrls) {
      try { URL.revokeObjectURL(u); } catch {}
    }
    pendingAudioUrls.clear();
  }

  function stopSpeaking() {
    activeTtsSession = null;
    clearTtsTimers();
    if (activeTtsAbort) {
      try { activeTtsAbort.abort(); } catch {}
      activeTtsAbort = null;
    }
    if (activeAudioEl) {
      try {
        activeAudioEl.pause();
        activeAudioEl.src = '';
      } catch {}
      activeAudioEl = null;
    }
    releasePendingAudioUrls();
    if (hasTts) {
      try { global.speechSynthesis.cancel(); } catch {}
    }
  }

  async function fetchCapabilities(force = false) {
    const now = Date.now();
    if (!force && cachedCapabilities && now - cachedCapsAt < 30_000) {
      return cachedCapabilities;
    }
    try {
      const res = await fetch('/api/chat/voice/capabilities', { cache: 'no-store' });
      if (res.ok) {
        const parsed = await res.json().catch(() => null);
        if (parsed && typeof parsed === 'object' && parsed.ok !== false) {
          cachedCapabilities = parsed;
          cachedCapsAt = now;
          return cachedCapabilities;
        }
      }
    } catch {}
    return cachedCapabilities || { stt: { available: false, providers: [] }, tts: { available: false, providers: [] } };
  }

  async function fetchServerTtsChunk(chunkText, { lang, voice, rate }, signal) {
    const res = await fetch('/api/chat/voice/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: chunkText, language: lang, voice, rate }),
      signal
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Server TTS HTTP ${res.status}`);
    }
    const rateHeader = res.headers?.get?.('X-TunLink-Voice-Rate-Applied');
    const rateApplied = rateHeader !== '0';
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    pendingAudioUrls.add(blobUrl);
    return { blobUrl, rateApplied };
  }

  async function playAudioUrl(blobUrl, playbackRate, rateApplied, session) {
    if (activeTtsSession !== session) return;
    activeAudioUrl = blobUrl;
    const audio = new Audio(blobUrl);
    audio.preservesPitch = true;
    audio.mozPreservesPitch = true;
    audio.webkitPreservesPitch = true;
    if (!rateApplied && playbackRate !== 1.0) {
      audio.playbackRate = playbackRate;
    }
    activeAudioEl = audio;
    try {
      await new Promise((resolve, reject) => {
        audio.onended = () => resolve();
        audio.onerror = () => reject(new Error('Không phát được âm thanh phản hồi.'));
        const p = audio.play();
        if (p && typeof p.catch === 'function') p.catch(reject);
      });
    } finally {
      pendingAudioUrls.delete(blobUrl);
      if (activeAudioUrl === blobUrl) activeAudioUrl = '';
      try { URL.revokeObjectURL(blobUrl); } catch {}
    }
  }

  async function tryServerTts(cleanText, { lang, voice, rate }, session) {
    const chunks = splitServerTtsChunks(cleanText, 150, 320);
    if (chunks.length === 0) return true;
    const abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activeTtsAbort = abortCtrl;
    const signal = abortCtrl ? abortCtrl.signal : undefined;

    let nextPromise = fetchServerTtsChunk(chunks[0], { lang, voice, rate }, signal);
    for (let i = 0; i < chunks.length; i++) {
      const chunkData = await nextPromise;
      if (activeTtsSession !== session) {
        if (chunkData?.blobUrl) {
          pendingAudioUrls.delete(chunkData.blobUrl);
          try { URL.revokeObjectURL(chunkData.blobUrl); } catch {}
        }
        return true;
      }
      if (i + 1 < chunks.length) {
        nextPromise = fetchServerTtsChunk(chunks[i + 1], { lang, voice, rate }, signal);
      }
      await playAudioUrl(chunkData.blobUrl, rate, chunkData.rateApplied, session);
    }
    if (activeTtsAbort === abortCtrl) activeTtsAbort = null;
    return true;
  }

  async function speak(rawText, {
    lang = 'vi-VN',
    rate = 1.0,
    voiceURI = '',
    preferServerTts = false,
    onStart = null,
    onEnd = null,
    onError = null
  } = {}) {
    const clean = cleanTextForSpeech(rawText);
    if (!clean) {
      if (onEnd) onEnd();
      return;
    }

    stopSpeaking();
    const session = Symbol('tts');
    activeTtsSession = session;
    const clampedRate = Math.max(0.7, Math.min(1.6, Number(rate) || 1.0));
    const uriStr = String(voiceURI || '');
    const isServerChoice = uriStr === '__server__' || uriStr.startsWith('__server__:');
    const isAutoChoice = !uriStr || uriStr === '__auto__';
    const serverVoice = uriStr.startsWith('__server__:') ? uriStr.slice('__server__:'.length) : '';
    const bestVoice = pickBestVoice(lang, uriStr);

    const finish = () => {
      if (activeTtsSession !== session) return;
      activeTtsSession = null;
      clearTtsTimers();
      if (activeTtsAbort) {
        try { activeTtsAbort.abort(); } catch {}
        activeTtsAbort = null;
      }
      if (activeAudioEl) {
        try { activeAudioEl.pause(); } catch {}
        activeAudioEl = null;
      }
      releasePendingAudioUrls();
      if (onEnd) onEnd();
    };

    if (onStart) onStart();

    if (!cachedCapabilities) {
      await fetchWithBoundedTimeout(fetchCapabilities(), 1500);
      if (activeTtsSession !== session) return;
    }

    const serverAvailable = Boolean(cachedCapabilities?.tts?.available);
    const serverHasNatural = Boolean(serverAvailable && cachedCapabilities?.tts?.hasNaturalVoice !== false);
    const shouldTryServer = preferServerTts
      || isServerChoice
      || (isAutoChoice && serverHasNatural)
      || (!bestVoice && serverAvailable);

    if (shouldTryServer) {
      try {
        await tryServerTts(clean, { lang, voice: serverVoice, rate: clampedRate }, session);
        finish();
        return;
      } catch (err) {
        if (activeTtsSession !== session) return;
        if (err?.name === 'AbortError') return;
        // Fallback smoothly to browser speechSynthesis
      }
    }

    if (!hasTts) {
      if (onError) onError('Trình duyệt không hỗ trợ đọc giọng nói và máy chủ chưa cài bộ đọc TTS.');
      finish();
      return;
    }

    const chunks = splitSpeechChunks(clean);
    let idx = 0;

    // Workaround for Chromium's 15-second speechSynthesis auto-pause bug
    activeTtsResumeTimer = setInterval(() => {
      if (activeTtsSession !== session) return;
      try {
        if (global.speechSynthesis.paused) global.speechSynthesis.resume();
      } catch {}
    }, 6000);

    const speakNext = () => {
      if (activeTtsSession !== session) return;
      if (activeTtsWatchdog) {
        clearTimeout(activeTtsWatchdog);
        activeTtsWatchdog = null;
      }
      if (idx >= chunks.length) {
        finish();
        return;
      }
      const chunk = chunks[idx++];
      const utter = new SpeechSynthesisUtterance(chunk);
      utter.lang = lang;
      utter.rate = clampedRate;
      if (bestVoice) utter.voice = bestVoice;

      let settled = false;
      const advance = (stopAll = false) => {
        if (settled) return;
        settled = true;
        if (activeTtsWatchdog) {
          clearTimeout(activeTtsWatchdog);
          activeTtsWatchdog = null;
        }
        if (stopAll) finish();
        else speakNext();
      };

      utter.onend = () => advance(false);
      utter.onerror = (ev) => {
        if (ev?.error === 'interrupted' || ev?.error === 'canceled') advance(true);
        else advance(false);
      };

      // Safety watchdog in case browser drops onend silently (Linux / missing voice)
      const guardMs = Math.max(9000, Math.round((chunk.length * 140) / clampedRate) + 4000);
      activeTtsWatchdog = setTimeout(() => advance(false), guardMs);

      try {
        global.speechSynthesis.speak(utter);
      } catch {
        finish();
      }
    };

    speakNext();
  }

  function pickRecorderMime() {
    if (typeof global.MediaRecorder === 'undefined') return '';
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/ogg;codecs=opus',
      'audio/mp4'
    ];
    for (const mime of candidates) {
      try {
        if (typeof global.MediaRecorder.isTypeSupported !== 'function' || global.MediaRecorder.isTypeSupported(mime)) {
          return mime;
        }
      } catch {}
    }
    return '';
  }

  function joinTranscript(baseText, spokenText) {
    const base = String(baseText || '').trim();
    const spoken = String(spokenText || '').trim();
    if (!base) return spoken;
    if (!spoken) return base;
    return `${base} ${spoken}`.trim();
  }

  async function listMicrophones() {
    if (!global.navigator?.mediaDevices?.enumerateDevices) return [];
    try {
      const devices = await global.navigator.mediaDevices.enumerateDevices();
      return devices
        .filter((d) => d && d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId || '',
          label: d.label || `Micro ${idx + 1}`,
          groupId: d.groupId || ''
        }));
    } catch {
      return [];
    }
  }

  async function openMicStream(deviceId = '', { echoCancellation = false } = {}) {
    const baseAudio = {
      echoCancellation: Boolean(echoCancellation),
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1
    };
    const cleanId = String(deviceId || '').trim();
    if (!cleanId) {
      return global.navigator.mediaDevices.getUserMedia({ audio: baseAudio });
    }
    try {
      return await global.navigator.mediaDevices.getUserMedia({
        audio: { ...baseAudio, deviceId: { exact: cleanId } }
      });
    } catch (err) {
      if (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError') {
        return global.navigator.mediaDevices.getUserMedia({ audio: baseAudio });
      }
      throw err;
    }
  }

  async function createPassiveAnalyser(rawStream) {
    const noopCleanup = () => {};
    const Ctx = global.AudioContext || global.webkitAudioContext;
    if (!Ctx || !rawStream) {
      return { analyser: null, cleanup: noopCleanup };
    }
    try {
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
      const srcNode = audioCtx.createMediaStreamSource(rawStream);
      const an = typeof audioCtx.createAnalyser === 'function' ? audioCtx.createAnalyser() : null;
      if (an) {
        an.fftSize = 512;
        srcNode.connect(an);
      }
      return {
        analyser: an,
        cleanup: () => {
          try { srcNode?.disconnect(); } catch {}
        }
      };
    } catch {
      return { analyser: null, cleanup: noopCleanup };
    }
  }

  async function testMicrophone({ deviceId = '', durationMs = 2500, onLevel = null } = {}) {
    if (!global.navigator?.mediaDevices?.getUserMedia) {
      return { ok: false, peakRms: 0, avgRms: 0, deviceLabel: '', silent: true, error: 'Trình duyệt không hỗ trợ truy cập Micro.' };
    }
    let stream = null;
    let src = null;
    let timer = null;
    try {
      stream = await openMicStream(deviceId);
    } catch (err) {
      const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
      return {
        ok: false,
        peakRms: 0,
        avgRms: 0,
        deviceLabel: '',
        silent: true,
        error: denied ? 'Chưa cấp quyền Micro trên trình duyệt.' : `Không mở được Micro: ${err?.message || 'Lỗi thiết bị'}`
      };
    }

    const track = stream.getAudioTracks?.()[0];
    const deviceLabel = track?.label || 'Micro mặc định';
    let peakRms = 0;
    let sumRms = 0;
    let samples = 0;

    try {
      const Ctx = global.AudioContext || global.webkitAudioContext;
      if (Ctx) {
        if (!audioCtx) audioCtx = new Ctx();
        if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
        src = audioCtx.createMediaStreamSource(stream);
        const an = audioCtx.createAnalyser();
        an.fftSize = 512;
        src.connect(an);
        const buf = new Uint8Array(an.fftSize);
        await new Promise((resolve) => {
          const startedAt = Date.now();
          timer = setInterval(() => {
            an.getByteTimeDomainData(buf);
            let s = 0;
            for (let i = 0; i < buf.length; i++) {
              const v = (buf[i] - 128) / 128;
              s += v * v;
            }
            const rms = Math.sqrt(s / buf.length);
            if (rms > peakRms) peakRms = rms;
            sumRms += rms;
            samples += 1;
            const norm = Math.min(1, rms > 0.002 ? Math.pow(rms * 10, 0.72) : 0);
            if (onLevel) onLevel(norm);
            if (Date.now() - startedAt >= durationMs) {
              clearInterval(timer);
              timer = null;
              resolve();
            }
          }, 60);
        });
      } else {
        await new Promise((r) => setTimeout(r, Math.min(durationMs, 600)));
      }
      const avgRms = samples > 0 ? sumRms / samples : 0;
      const silent = peakRms < 0.0012;
      return { ok: !silent, peakRms, avgRms, deviceLabel, silent, error: silent ? 'Không thu được tín hiệu âm thanh từ Micro.' : '' };
    } finally {
      if (timer) clearInterval(timer);
      if (src) { try { src.disconnect(); } catch {} }
      try { stream.getTracks().forEach((t) => t.stop()); } catch {}
      if (onLevel) onLevel(0);
    }
  }

  function createSession({
    lang = 'vi-VN',
    engine = 'auto', // auto | browser | server
    autoSubmit = false,
    continuous = false,
    baseText = '',
    deviceId = '',
    vadSilenceMs = 1600,
    maxRecordMs = null,
    projectContext = null,
    onStart = null,
    onInterim = null,
    onFinal = null,
    onSubmit = null,
    onLevel = null,
    onState = null,
    onError = null,
    onEngineFallback = null
  } = {}) {
    let stopped = false;
    const effectiveMaxRecordMs = Number(maxRecordMs) || (autoSubmit ? 45000 : 120000);
    let modeUsed = null;
    let rec = null;
    let mediaRec = null;
    let mediaStream = null;
    let audioChunks = [];
    let meterTimer = null;
    let maxTimer = null;
    let analyserSrc = null;
    let analyser = null;
    let meterCleanup = null;
    let shadowRec = null;
    let shadowWatchdog = null;
    let previewTimer = null;
    let previewAbortCtrl = null;
    let browserSilenceTimer = null;
    let browserPulseTimer = null;

    const buildTranscribeUrl = (usedMime, mode = 'final') => {
      const parts = [
        `lang=${encodeURIComponent(String(lang || 'vi-VN'))}`,
        `mime=${encodeURIComponent(String(usedMime || 'audio/webm'))}`,
        `mode=${mode === 'preview' ? 'preview' : 'final'}`
      ];
      if (projectContext?.hostNodeId) parts.push(`hostNodeId=${encodeURIComponent(String(projectContext.hostNodeId))}`);
      if (projectContext?.projectId) parts.push(`projectId=${encodeURIComponent(String(projectContext.projectId))}`);
      if (projectContext?.contextHint) parts.push(`hint=${encodeURIComponent(String(projectContext.contextHint).slice(0, 120))}`);
      return `/api/chat/voice/transcribe?${parts.join('&')}`;
    };

    const cleanupBrowserTimers = () => {
      if (browserSilenceTimer) {
        clearTimeout(browserSilenceTimer);
        browserSilenceTimer = null;
      }
      if (browserPulseTimer) {
        clearInterval(browserPulseTimer);
        browserPulseTimer = null;
      }
      if (onLevel) onLevel(0);
    };

    const cleanupPreviewAndShadow = () => {
      if (shadowWatchdog) {
        clearTimeout(shadowWatchdog);
        shadowWatchdog = null;
      }
      if (previewTimer) {
        clearTimeout(previewTimer);
        previewTimer = null;
      }
      if (previewAbortCtrl) {
        try { previewAbortCtrl.abort(); } catch {}
        previewAbortCtrl = null;
      }
      if (shadowRec) {
        try {
          shadowRec.onresult = null;
          shadowRec.onerror = null;
          shadowRec.onend = null;
          shadowRec.stop();
        } catch {}
        shadowRec = null;
      }
    };

    const cleanupMedia = () => {
      cleanupPreviewAndShadow();
      if (meterTimer) {
        clearInterval(meterTimer);
        meterTimer = null;
      }
      if (maxTimer) {
        clearTimeout(maxTimer);
        maxTimer = null;
      }
      if (meterCleanup) {
        try { meterCleanup(); } catch {}
        meterCleanup = null;
      }
      if (analyserSrc) {
        try { analyserSrc.disconnect(); } catch {}
        analyserSrc = null;
      }
      analyser = null;
      if (mediaStream) {
        try {
          mediaStream.getTracks().forEach((t) => t.stop());
        } catch {}
        mediaStream = null;
      }
      if (onLevel) onLevel(0);
    };

    const startRecorder = async ({ commitOnStop = true } = {}) => {
      if (!hasMediaRec) {
        if (onError) onError('Trình duyệt không hỗ trợ ghi âm Micro (MediaRecorder).', 'no-media');
        return;
      }
      modeUsed = 'server';
      unlockAudio();
      if (onState) onState('requesting-mic', '🎙️ Đang xin quyền Micro...');

      try {
        mediaStream = await openMicStream(deviceId, { echoCancellation: Boolean(autoSubmit) });
      } catch (err) {
        const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
        const msg = denied
          ? 'Chưa cấp quyền Micro. Hãy cho phép quyền Micro trên trình duyệt.'
          : `Không mở được Micro: ${err?.message || 'Lỗi thiết bị'}`;
        if (onError) onError(msg, denied ? 'not-allowed' : 'mic-error');
        return;
      }

      if (stopped) {
        cleanupMedia();
        return;
      }

      const passiveMeter = await createPassiveAnalyser(mediaStream);
      if (stopped) {
        passiveMeter.cleanup?.();
        cleanupMedia();
        return;
      }
      meterCleanup = passiveMeter.cleanup;
      analyser = passiveMeter.analyser;

      const mimeType = pickRecorderMime();
      audioChunks = [];
      try {
        const recOpts = mimeType
          ? { mimeType, audioBitsPerSecond: 128000 }
          : { audioBitsPerSecond: 128000 };
        mediaRec = new global.MediaRecorder(mediaStream, recOpts);
      } catch {
        try {
          mediaRec = mimeType ? new global.MediaRecorder(mediaStream, { mimeType }) : new global.MediaRecorder(mediaStream);
        } catch {
          mediaRec = new global.MediaRecorder(mediaStream);
        }
      }

      let discardAudio = !commitOnStop;
      let heardSpeech = false;
      let lastSpeechAt = Date.now();
      let maxRms = 0;
      let noiseFloor = 0.004;
      let noiseSum = 0;
      let noiseSamples = 0;
      let submitSettled = false;
      const startedAt = Date.now();

      // Hybrid live-preview state (non-fatal; MediaRecorder remains source of truth)
      let shadowFinalText = '';
      let shadowInterim = '';
      let shadowActive = false;
      let shadowDisabled = false;
      let shadowGotResult = false;
      let previewInFlight = false;
      let lastPreviewChunkCount = 0;
      let lastServerPreviewText = '';

      const launchShadowRec = () => {
        if (stopped || discardAudio || shadowDisabled || !SpeechRecCtor) return;
        try {
          const srec = new SpeechRecCtor();
          srec.lang = lang;
          srec.interimResults = true;
          srec.continuous = true;
          shadowRec = srec;
          shadowActive = true;

          srec.onresult = (ev) => {
            if (stopped || discardAudio || shadowRec !== srec) return;
            shadowGotResult = true;
            if (shadowWatchdog) {
              clearTimeout(shadowWatchdog);
              shadowWatchdog = null;
            }
            let fin = '';
            let intm = '';
            for (let i = 0; i < ev.results.length; i++) {
              const r = ev.results[i];
              const t = r?.[0]?.transcript || '';
              if (r?.isFinal) fin += `${t} `;
              else intm += t;
            }
            const cleanFin = fin.trim();
            const cleanInt = intm.trim();
            if (cleanFin) shadowFinalText = cleanFin;
            shadowInterim = cleanInt;
            const liveSeg = joinTranscript(shadowFinalText, shadowInterim);
            if (liveSeg && onInterim) {
              onInterim(joinTranscript(baseText, liveSeg));
            }
          };

          srec.onerror = () => {
            shadowDisabled = true;
            shadowActive = false;
            if (shadowWatchdog) {
              clearTimeout(shadowWatchdog);
              shadowWatchdog = null;
            }
            if (shadowRec === srec) {
              try { srec.stop(); } catch {}
              shadowRec = null;
            }
          };

          srec.onend = () => {
            if (shadowRec !== srec) return;
            if (shadowInterim) {
              shadowFinalText = joinTranscript(shadowFinalText, shadowInterim);
              shadowInterim = '';
            }
            shadowRec = null;
            if (!stopped && !discardAudio && !shadowDisabled) {
              setTimeout(() => launchShadowRec(), 80);
            } else {
              shadowActive = false;
            }
          };

          srec.start();
        } catch {
          shadowDisabled = true;
          shadowActive = false;
          shadowRec = null;
        }
      };

      const scheduleNextPreview = (delayMs) => {
        if (stopped || discardAudio || autoSubmit) return;
        if (previewTimer) clearTimeout(previewTimer);
        previewTimer = setTimeout(async () => {
          previewTimer = null;
          if (stopped || discardAudio) return;
          const elapsed = Date.now() - startedAt;
          const usedMimeNow = mediaRec?.mimeType || mimeType || 'audio/webm';
          const canPreview =
            (!shadowActive || shadowDisabled || !shadowGotResult) &&
            !previewInFlight &&
            audioChunks.length > 0 &&
            audioChunks.length !== lastPreviewChunkCount &&
            (heardSpeech || (elapsed >= 2000 && audioChunks.length >= 2));

          if (canPreview) {
            previewInFlight = true;
            lastPreviewChunkCount = audioChunks.length;
            const snapBlob = new Blob(audioChunks, { type: usedMimeNow });
            previewAbortCtrl = typeof global.AbortController === 'function' ? new global.AbortController() : null;
            try {
              const pOpts = {
                method: 'POST',
                headers: {
                  'Content-Type': usedMimeNow,
                  'X-Voice-Lang': lang
                },
                body: snapBlob
              };
              if (previewAbortCtrl) pOpts.signal = previewAbortCtrl.signal;
              const res = await fetch(buildTranscribeUrl(usedMimeNow, 'preview'), pOpts);
              if (!stopped && !discardAudio && res.ok) {
                const data = await res.json().catch(() => null);
                const ptxt = String(data?.text || '').trim();
                if (ptxt && !shadowGotResult && onInterim) {
                  lastServerPreviewText = ptxt;
                  onInterim(joinTranscript(baseText, ptxt));
                }
              }
            } catch {} finally {
              previewInFlight = false;
              previewAbortCtrl = null;
            }
          }
          const nextElapsed = Date.now() - startedAt;
          const nextDelay = nextElapsed < 15000 ? 1800 : nextElapsed < 35000 ? 2800 : 4000;
          scheduleNextPreview(nextDelay);
        }, delayMs);
      };

      // Adaptive noise floor + passive volume meter + VAD auto-stop
      try {
        if (analyser) {
          const dataArr = new Uint8Array(analyser.fftSize);
          meterTimer = setInterval(() => {
            if (!analyser || stopped) return;
            analyser.getByteTimeDomainData(dataArr);
            let sum = 0;
            for (let i = 0; i < dataArr.length; i++) {
              const v = (dataArr[i] - 128) / 128;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / dataArr.length);
            if (rms > maxRms) maxRms = rms;
            const elapsed = Date.now() - startedAt;
            if (elapsed <= 350) {
              noiseSum += rms;
              noiseSamples += 1;
              noiseFloor = Math.max(0.0025, noiseSum / Math.max(1, noiseSamples));
            }
            const speechThreshold = Math.max(0.008, Math.min(0.025, noiseFloor * 2.4));
            const norm = Math.min(1, rms > 0.002 ? Math.pow(rms * 10, 0.72) : 0);
            if (onLevel) onLevel(norm);

            if (rms > speechThreshold) {
              if (!heardSpeech && shadowActive && !shadowGotResult && !shadowWatchdog) {
                shadowWatchdog = setTimeout(() => {
                  shadowWatchdog = null;
                  if (!shadowGotResult) {
                    shadowDisabled = true;
                    shadowActive = false;
                  }
                }, 2800);
              }
              heardSpeech = true;
              lastSpeechAt = Date.now();
            } else if (
              autoSubmit &&
              heardSpeech &&
              elapsed > 850 &&
              Date.now() - lastSpeechAt >= vadSilenceMs
            ) {
              if (mediaRec && mediaRec.state === 'recording') {
                try { mediaRec.stop(); } catch {}
              }
            }
          }, 70);
        }
      } catch {}

      maxTimer = setTimeout(() => {
        if (mediaRec && mediaRec.state === 'recording') {
          try { mediaRec.stop(); } catch {}
        }
      }, effectiveMaxRecordMs);

      mediaRec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) audioChunks.push(ev.data);
      };

      mediaRec.onstart = () => {
        if (onStart) onStart('server');
        if (onState) onState('listening', '🎙️ Đang nghe & ghi âm (GPU Whisper)...');
        if (!autoSubmit) {
          const isBrave = Boolean(global.navigator?.brave);
          if (engine === 'auto' && SpeechRecCtor && !browserSttFailed && !isBrave) {
            launchShadowRec();
          }
          scheduleNextPreview(1600);
        }
      };

      mediaRec.onstop = async () => {
        const usedMime = mediaRec?.mimeType || mimeType || 'audio/webm';
        const duration = Date.now() - startedAt;
        const altShadow = joinTranscript(shadowFinalText, shadowInterim).trim();
        cleanupMedia();
        mediaRec = null;
        if (discardAudio) {
          if (onState) onState('idle', '');
          return;
        }
        const blob = new Blob(audioChunks, { type: usedMime });
        audioChunks = [];
        if (duration >= 1000 && noiseSamples > 0 && maxRms < 0.0012) {
          if (onError) {
            onError(
              'Micro không có tín hiệu âm thanh (có thể đang tắt tiếng hoặc chọn sai thiết bị Micro). Hãy bấm "Thử Micro" trong Cài đặt giọng nói.',
              'silent-mic'
            );
          }
          return;
        }
        if (blob.size < 450 && !altShadow && !lastServerPreviewText) {
          if (onError) onError('', 'no-speech');
          return;
        }
        if (onState) onState('transcribing', '⏳ Đang chuyển giọng nói chuẩn xác bằng GPU Whisper...');
        try {
          const fetchOpts = {
            method: 'POST',
            headers: {
              'Content-Type': usedMime,
              'X-Voice-Lang': lang
            },
            body: blob
          };
          if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
            fetchOpts.signal = AbortSignal.timeout(45_000);
          }
          const res = await fetch(buildTranscribeUrl(usedMime, 'final'), fetchOpts);
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            const recovered = altShadow || lastServerPreviewText;
            if (recovered) {
              if (submitSettled) return;
              submitSettled = true;
              const combinedFb = joinTranscript(baseText, recovered);
              if (onFinal) onFinal(combinedFb, recovered, { altTranscript: altShadow, provider: 'preview-fallback' });
              if (autoSubmit && onSubmit) onSubmit(combinedFb);
              return;
            }
            const code = data?.needsSttEngine ? 'needs-stt-engine' : 'transcribe-error';
            if (onError) onError(data?.error || `Lỗi chuyển giọng nói (HTTP ${res.status})`, code);
            return;
          }
          const text = String(data.text || '').trim() || lastServerPreviewText || altShadow;
          if (!text) {
            if (onError) onError('', 'no-speech');
            return;
          }
          if (submitSettled) return;
          submitSettled = true;
          const combined = joinTranscript(baseText, text);
          if (onFinal) onFinal(combined, text, { altTranscript: altShadow, provider: data.provider || 'server' });
          if (autoSubmit && onSubmit) onSubmit(combined);
        } catch (err) {
          const recovered = altShadow || lastServerPreviewText;
          if (recovered && !submitSettled) {
            submitSettled = true;
            const combinedFb = joinTranscript(baseText, recovered);
            if (onFinal) onFinal(combinedFb, recovered, { altTranscript: altShadow, provider: 'preview-fallback' });
            if (autoSubmit && onSubmit) onSubmit(combinedFb);
            return;
          }
          const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
          if (onError) {
            onError(
              isTimeout ? 'Quá thời gian chờ nhận diện giọng nói trên máy chủ.' : `Lỗi kết nối nhận diện giọng nói: ${err?.message || 'Network'}`,
              'transcribe-error'
            );
          }
        }
      };

      mediaRec._setDiscard = (v) => {
        discardAudio = Boolean(v);
      };

      try {
        mediaRec.start(1000);
      } catch (err) {
        cleanupMedia();
        if (onError) onError(`Không bắt đầu ghi âm được: ${err?.message || ''}`, 'mic-error');
      }
    };

    const startBrowserRec = () => {
      modeUsed = 'browser';
      unlockAudio();
      const ua = String(global.navigator?.userAgent || '');
      const isIosDevice = /iPad|iPhone|iPod/.test(ua);
      const isDictationLoop = Boolean(continuous && !autoSubmit);

      let accumulatedText = '';
      let finalText = '';
      let latestInterim = '';
      let emptyPauseRestarts = 0;
      let startedNotified = false;
      let switchedToServer = false;
      let cancelRequested = false;
      let settled = false;
      let heardSound = false;
      let heardSpeech = false;
      let speechActive = false;

      const canServerFallback = () => Boolean(engine === 'auto' && hasMediaRec && cachedCapabilities?.stt?.available);

      const triggerServerFallback = (reason) => {
        if (switchedToServer || cancelRequested) return;
        switchedToServer = true;
        setBrowserSttFailed(true);
        cleanupBrowserTimers();
        if (rec) {
          try { rec.onend = null; rec.onerror = null; rec.onresult = null; rec.stop(); } catch {}
          rec = null;
        }
        if (onEngineFallback) onEngineFallback(reason);
        startRecorder({ commitOnStop: true });
      };

      const startBrowserMeterPulse = () => {
        if (browserPulseTimer || !onLevel) return;
        onLevel(0.14);
        browserPulseTimer = setInterval(() => {
          if (!rec || stopped || cancelRequested) return;
          if (speechActive) {
            const amp = 0.42 + (Date.now() % 400) / 1000;
            onLevel(Math.min(0.88, amp));
          } else {
            onLevel(0.14);
          }
        }, 120);
      };

      const commitAndFinish = ({ stopRec = false } = {}) => {
        if (settled || switchedToServer || cancelRequested) return;
        settled = true;
        cleanupBrowserTimers();
        const segRaw = `${finalText} ${latestInterim}`.trim();
        const totalRaw = joinTranscript(accumulatedText, segRaw);
        finalText = '';
        latestInterim = '';
        accumulatedText = '';
        if (stopRec && rec) {
          try {
            rec.onend = null;
            rec.stop();
          } catch {}
          rec = null;
        }
        if (totalRaw) {
          consecutiveNoSpeech = 0;
          const combined = joinTranscript(baseText, totalRaw);
          if (onFinal) onFinal(combined, totalRaw);
          if (autoSubmit && onSubmit) onSubmit(combined);
        } else {
          consecutiveNoSpeech += 1;
          if ((heardSpeech || heardSound || consecutiveNoSpeech >= 2) && canServerFallback()) {
            settled = false;
            triggerServerFallback(heardSpeech || heardSound ? 'silent-browser-stt' : 'repeated-no-speech');
            return;
          }
          if (!stopped && onError) onError('', 'no-speech');
          else if (stopped && onFinal) onFinal(String(baseText || '').trim(), '');
        }
      };

      const scheduleSilenceCommit = () => {
        if (!autoSubmit) return;
        if (browserSilenceTimer) clearTimeout(browserSilenceTimer);
        browserSilenceTimer = setTimeout(() => {
          const segRaw = `${finalText} ${latestInterim}`.trim();
          const totalRaw = joinTranscript(accumulatedText, segRaw);
          if (totalRaw && !settled && !cancelRequested && !switchedToServer) {
            commitAndFinish({ stopRec: true });
          }
        }, vadSilenceMs);
      };

      const launchRecInstance = () => {
        if (stopped || cancelRequested || switchedToServer || settled) return;
        const r = new SpeechRecCtor();
        r.lang = lang;
        r.interimResults = true;
        r.continuous = !isIosDevice || Boolean(continuous);
        r.maxAlternatives = 1;
        rec = r;
        finalText = '';
        latestInterim = '';
        let noSpeechPauseInSeg = false;

        r.onstart = () => {
          startBrowserMeterPulse();
          if (!startedNotified) {
            startedNotified = true;
            if (onStart) onStart('browser');
            if (onState) onState('listening', '🎙️ Đang lắng nghe giọng nói...');
          }
        };

        r.onaudiostart = () => {
          heardSound = true;
          startBrowserMeterPulse();
        };
        r.onsoundstart = () => {
          heardSound = true;
        };
        r.onspeechstart = () => {
          heardSpeech = true;
          speechActive = true;
          if (onLevel) onLevel(0.65);
        };
        r.onspeechend = () => {
          speechActive = false;
          if (onLevel) onLevel(0.16);
        };
        r.onsoundend = () => {
          speechActive = false;
        };

        r.onresult = (event) => {
          let fin = '';
          let intr = '';
          for (let i = 0; i < event.results.length; i++) {
            const resItem = event.results[i];
            const piece = resItem?.[0]?.transcript || '';
            if (resItem?.isFinal) fin += `${piece} `;
            else intr += piece;
          }
          finalText = fin.trim();
          latestInterim = intr.trim();
          const segRaw = `${finalText} ${latestInterim}`.trim();
          const totalRaw = joinTranscript(accumulatedText, segRaw);
          if (segRaw) {
            heardSpeech = true;
            emptyPauseRestarts = 0;
            consecutiveNoSpeech = 0;
            scheduleSilenceCommit();
          }
          const combined = joinTranscript(baseText, totalRaw);
          if (onInterim) onInterim(combined, totalRaw);
        };

        r.onerror = (event) => {
          const code = event?.error || 'unknown';
          if (code === 'aborted' && cancelRequested) {
            cleanupBrowserTimers();
            return;
          }
          const fallbackCodes = new Set(['network', 'service-not-allowed', 'language-not-supported', 'bad-grammar', 'aborted']);
          if (fallbackCodes.has(code) && canServerFallback()) {
            triggerServerFallback(code);
            return;
          }
          if (code === 'no-speech') {
            if (isDictationLoop && !stopped && !cancelRequested && emptyPauseRestarts < 2) {
              noSpeechPauseInSeg = true;
              return;
            }
            cleanupBrowserTimers();
            if (accumulatedText && !stopped) {
              commitAndFinish({ stopRec: false });
              return;
            }
            consecutiveNoSpeech += 1;
            if ((heardSpeech || heardSound || consecutiveNoSpeech >= 2) && canServerFallback()) {
              triggerServerFallback('no-speech');
              return;
            }
            if (onError) onError('', 'no-speech');
            return;
          }
          cleanupBrowserTimers();
          if (code === 'not-allowed') {
            if (onError) onError('Chưa cấp quyền Micro. Hãy cho phép quyền Micro trên trình duyệt.', 'not-allowed');
            return;
          }
          if (fallbackCodes.has(code)) {
            if (onError) {
              onError(
                'Trình duyệt không kết nối được dịch vụ nhận diện giọng nói và máy chủ chưa có bộ STT dự phòng.',
                'needs-stt-engine'
              );
            }
            return;
          }
          if (onError) onError(`Lỗi nhận diện giọng nói: ${code}`, code);
        };

        r.onend = () => {
          if (rec === r) rec = null;
          if (switchedToServer || cancelRequested || settled) {
            cleanupBrowserTimers();
            return;
          }
          const segRaw = `${finalText} ${latestInterim}`.trim();
          if (isDictationLoop && !stopped) {
            if (segRaw) {
              accumulatedText = joinTranscript(accumulatedText, segRaw);
              finalText = '';
              latestInterim = '';
              emptyPauseRestarts = 0;
              const combined = joinTranscript(baseText, accumulatedText);
              if (onInterim) onInterim(combined, accumulatedText);
            } else {
              emptyPauseRestarts += 1;
            }
            if (emptyPauseRestarts <= 2) {
              setTimeout(() => launchRecInstance(), noSpeechPauseInSeg ? 80 : 40);
              return;
            }
          }
          commitAndFinish({ stopRec: false });
        };

        r._markCancel = () => {
          cancelRequested = true;
          cleanupBrowserTimers();
        };

        r._flushCommit = () => {
          commitAndFinish({ stopRec: true });
        };

        try {
          r.start();
        } catch (err) {
          cleanupBrowserTimers();
          if (canServerFallback()) {
            triggerServerFallback('start-throw');
          } else if (engine === 'auto' && hasMediaRec) {
            startRecorder({ commitOnStop: true });
          } else if (onError) {
            onError(`Không mở được Micro: ${err?.message || ''}`, 'mic-error');
          }
        }
      };

      launchRecInstance();
    };

    const start = async () => {
      if (stopped) return;
      if (!global.isSecureContext && global.location?.hostname !== 'localhost' && global.location?.hostname !== '127.0.0.1') {
        if (onError) onError('Để sử dụng Micro, hãy mở trang bằng địa chỉ bảo mật HTTPS hoặc localhost.', 'insecure-context');
      }
      if (engine === 'server') {
        await startRecorder({ commitOnStop: true });
        return;
      }
      if (engine === 'browser') {
        if (!SpeechRecCtor) {
          if (onError) onError('Trình duyệt này không hỗ trợ Web Speech API. Hãy chuyển bộ nhận diện sang "Tự động" hoặc "Server AI".', 'unsupported');
          return;
        }
        startBrowserRec();
        return;
      }
      // engine === 'auto': probe server capabilities briefly so Linux/Brave/high-accuracy Whisper GPU works automatically
      await fetchWithBoundedTimeout(fetchCapabilities(), 1200);
      if (stopped) return;
      const serverSttAvailable = Boolean(cachedCapabilities?.stt?.available);
      const serverHighAccuracy = Boolean(cachedCapabilities?.stt?.highAccuracy);
      const isBrave = Boolean(global.navigator?.brave);
      if (serverSttAvailable && hasMediaRec && (!SpeechRecCtor || browserSttFailed || isBrave || (serverHighAccuracy && !autoSubmit))) {
        await startRecorder({ commitOnStop: true });
      } else if (SpeechRecCtor) {
        startBrowserRec();
      } else if (hasMediaRec) {
        await startRecorder({ commitOnStop: true });
      } else if (onError) {
        onError('Trình duyệt không hỗ trợ nhận diện giọng nói hoặc Micro.', 'unsupported');
      }
    };

    const stop = ({ commit = true } = {}) => {
      stopped = true;
      cleanupBrowserTimers();
      if (rec) {
        try {
          if (!commit && rec._markCancel) rec._markCancel();
          if (commit && rec._flushCommit) rec._flushCommit();
          else rec.stop();
        } catch {}
        rec = null;
      }
      if (mediaRec) {
        try {
          if (mediaRec._setDiscard) mediaRec._setDiscard(!commit);
          if (mediaRec.state === 'recording') mediaRec.stop();
          else cleanupMedia();
        } catch {
          cleanupMedia();
        }
      } else {
        cleanupMedia();
      }
    };

    return {
      start,
      stop,
      getMode: () => modeUsed
    };
  }

  async function refineTranscript(rawText, {
    lang = 'vi-VN',
    leadAi = null,
    hostNodeId = '',
    projectId = '',
    contextHint = '',
    altTranscript = '',
    timeoutMs = 24000
  } = {}) {
    const clean = String(rawText || '').trim();
    if (!clean) {
      return { ok: true, text: '', originalText: '', refined: false, usedAi: false, provider: 'none' };
    }
    try {
      const fetchOpts = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: clean,
          altTranscript: String(altTranscript || '').trim(),
          language: lang,
          leadAi,
          hostNodeId: String(hostNodeId || '').trim(),
          projectId: String(projectId || '').trim(),
          contextHint,
          timeoutMs
        })
      };
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        fetchOpts.signal = AbortSignal.timeout(Math.max(4000, Number(timeoutMs) + 2500));
      }
      const res = await fetch('/api/chat/voice/refine', fetchOpts);
      if (!res.ok) {
        return { ok: true, text: clean, originalText: clean, refined: false, usedAi: false, provider: 'none' };
      }
      const data = await res.json().catch(() => null);
      if (data && typeof data.text === 'string' && data.text.trim()) {
        return data;
      }
    } catch {}
    return { ok: true, text: clean, originalText: clean, refined: false, usedAi: false, provider: 'none' };
  }

  global.TunLinkVoice = {
    hasSpeechRec: Boolean(SpeechRecCtor),
    hasMediaRec,
    hasTts,
    cleanTextForSpeech,
    splitSpeechChunks,
    splitServerTtsChunks,
    getVoices,
    onVoicesChanged,
    pickBestVoice,
    unlockAudio,
    fetchCapabilities,
    listMicrophones,
    testMicrophone,
    refineTranscript,
    speak,
    stopSpeaking,
    createSession
  };
})(window);
