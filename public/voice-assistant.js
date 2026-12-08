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
  let activeTtsResumeTimer = null;
  let activeTtsWatchdog = null;

  function cleanTextForSpeech(raw) {
    return String(raw || '')
      .replace(/```[\s\S]*?```/g, ' (đoạn mã nguồn) ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/[*_~#>|]/g, ' ')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 8000);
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

  function pickBestVoice(lang, preferredUri = '') {
    const voices = getVoices(lang);
    if (preferredUri && preferredUri !== '__auto__' && preferredUri !== '__server__') {
      const matched = voices.find((v) => v.voiceURI === preferredUri || v.name === preferredUri);
      if (matched) return matched;
    }
    const target = String(lang || 'vi-VN').toLowerCase();
    const prefix = target.slice(0, 2);
    const exact = voices.find((v) => String(v.lang || '').toLowerCase() === target);
    if (exact) return exact;
    return voices.find((v) => String(v.lang || '').toLowerCase().startsWith(prefix)) || null;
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

  function stopSpeaking() {
    activeTtsSession = null;
    clearTtsTimers();
    if (activeAudioEl) {
      try {
        activeAudioEl.pause();
        activeAudioEl.src = '';
      } catch {}
      activeAudioEl = null;
    }
    if (activeAudioUrl) {
      try { URL.revokeObjectURL(activeAudioUrl); } catch {}
      activeAudioUrl = '';
    }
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
        cachedCapabilities = await res.json();
        cachedCapsAt = now;
        return cachedCapabilities;
      }
    } catch {}
    return cachedCapabilities || { stt: { available: false, providers: [] }, tts: { available: false, providers: [] } };
  }

  async function tryServerTts(cleanText, { lang, voice, rate }, session) {
    const res = await fetch('/api/chat/voice/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: cleanText, language: lang, voice, rate })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Server TTS HTTP ${res.status}`);
    }
    if (activeTtsSession !== session) return true;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    activeAudioUrl = url;
    const audio = new Audio(url);
    activeAudioEl = audio;
    await new Promise((resolve, reject) => {
      audio.onended = () => resolve();
      audio.onerror = () => reject(new Error('Không phát được âm thanh phản hồi.'));
      const p = audio.play();
      if (p && typeof p.catch === 'function') p.catch(reject);
    });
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
    const bestVoice = pickBestVoice(lang, voiceURI);

    const finish = () => {
      if (activeTtsSession !== session) return;
      activeTtsSession = null;
      clearTtsTimers();
      if (activeAudioEl) {
        try { activeAudioEl.pause(); } catch {}
        activeAudioEl = null;
      }
      if (activeAudioUrl) {
        try { URL.revokeObjectURL(activeAudioUrl); } catch {}
        activeAudioUrl = '';
      }
      if (onEnd) onEnd();
    };

    if (onStart) onStart();

    const shouldTryServer = preferServerTts || voiceURI === '__server__' || (!bestVoice && cachedCapabilities?.tts?.available);
    if (shouldTryServer) {
      try {
        await tryServerTts(clean, { lang, voice: voiceURI === '__server__' ? '' : voiceURI, rate: clampedRate }, session);
        finish();
        return;
      } catch {
        if (activeTtsSession !== session) return;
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

  function createSession({
    lang = 'vi-VN',
    engine = 'auto', // auto | browser | server
    autoSubmit = false,
    continuous = false,
    baseText = '',
    vadSilenceMs = 1500,
    maxRecordMs = 45000,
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
    let modeUsed = null;
    let rec = null;
    let mediaRec = null;
    let mediaStream = null;
    let audioChunks = [];
    let meterTimer = null;
    let maxTimer = null;
    let analyserSrc = null;
    let analyser = null;
    let finalTranscript = '';

    const cleanupMedia = () => {
      if (meterTimer) {
        clearInterval(meterTimer);
        meterTimer = null;
      }
      if (maxTimer) {
        clearTimeout(maxTimer);
        maxTimer = null;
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
        mediaStream = await global.navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          }
        });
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

      const mimeType = pickRecorderMime();
      audioChunks = [];
      try {
        mediaRec = mimeType ? new global.MediaRecorder(mediaStream, { mimeType }) : new global.MediaRecorder(mediaStream);
      } catch {
        mediaRec = new global.MediaRecorder(mediaStream);
      }

      let discardAudio = !commitOnStop;
      let heardSpeech = false;
      let lastSpeechAt = Date.now();
      const startedAt = Date.now();

      // Volume meter + optional VAD auto-stop for hands-free Voice Chat / autoSubmit
      try {
        const Ctx = global.AudioContext || global.webkitAudioContext;
        if (Ctx) {
          if (!audioCtx) audioCtx = new Ctx();
          if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
          analyserSrc = audioCtx.createMediaStreamSource(mediaStream);
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 512;
          analyserSrc.connect(analyser);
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
            const norm = Math.min(1, rms * 4.5);
            if (onLevel) onLevel(norm);

            if (rms > 0.022) {
              heardSpeech = true;
              lastSpeechAt = Date.now();
            } else if (
              autoSubmit &&
              heardSpeech &&
              Date.now() - startedAt > 900 &&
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
      }, maxRecordMs);

      mediaRec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) audioChunks.push(ev.data);
      };

      mediaRec.onstart = () => {
        if (onStart) onStart('server');
        if (onState) onState('listening', '🎙️ Đang ghi âm giọng nói (Server AI)...');
      };

      mediaRec.onstop = async () => {
        const usedMime = mediaRec?.mimeType || mimeType || 'audio/webm';
        cleanupMedia();
        mediaRec = null;
        if (discardAudio) {
          if (onState) onState('idle', '');
          return;
        }
        const blob = new Blob(audioChunks, { type: usedMime });
        audioChunks = [];
        if (blob.size < 450) {
          if (onError) onError('', 'no-speech');
          return;
        }
        if (onState) onState('transcribing', '⏳ Đang chuyển giọng nói thành chữ...');
        try {
          const res = await fetch(
            `/api/chat/voice/transcribe?lang=${encodeURIComponent(lang)}&mime=${encodeURIComponent(usedMime)}`,
            {
              method: 'POST',
              headers: {
                'Content-Type': usedMime,
                'X-Voice-Lang': lang
              },
              body: blob
            }
          );
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            const code = data?.needsSttEngine ? 'needs-stt-engine' : 'transcribe-error';
            if (onError) onError(data?.error || `Lỗi chuyển giọng nói (HTTP ${res.status})`, code);
            return;
          }
          const text = String(data.text || '').trim();
          if (!text) {
            if (onError) onError('', 'no-speech');
            return;
          }
          const combined = joinTranscript(baseText, text);
          if (onFinal) onFinal(combined, text);
          if (autoSubmit && onSubmit) onSubmit(combined);
        } catch (err) {
          if (onError) onError(`Lỗi kết nối nhận diện giọng nói: ${err?.message || 'Network'}`, 'transcribe-error');
        }
      };

      mediaRec._setDiscard = (v) => {
        discardAudio = Boolean(v);
      };

      try {
        mediaRec.start(250);
      } catch (err) {
        cleanupMedia();
        if (onError) onError(`Không bắt đầu ghi âm được: ${err?.message || ''}`, 'mic-error');
      }
    };

    const startBrowserRec = () => {
      modeUsed = 'browser';
      unlockAudio();
      const r = new SpeechRecCtor();
      r.lang = lang;
      r.interimResults = true;
      r.continuous = Boolean(continuous || !autoSubmit);
      r.maxAlternatives = 1;
      rec = r;
      finalTranscript = '';
      let switchedToServer = false;
      let cancelRequested = false;

      r.onstart = () => {
        if (onStart) onStart('browser');
        if (onState) onState('listening', '🎙️ Đang lắng nghe giọng nói...');
      };

      r.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const piece = event.results[i][0]?.transcript || '';
          if (event.results[i].isFinal) {
            finalTranscript += piece + ' ';
          } else {
            interim += piece;
          }
        }
        const raw = `${finalTranscript}${interim}`.trim();
        const combined = joinTranscript(baseText, raw);
        if (onInterim) onInterim(combined, raw);
      };

      r.onerror = (event) => {
        const code = event?.error || 'unknown';
        if (
          engine === 'auto' &&
          hasMediaRec &&
          (code === 'network' || code === 'service-not-allowed' || code === 'language-not-supported')
        ) {
          switchedToServer = true;
          try { r.onend = null; r.stop(); } catch {}
          rec = null;
          if (onEngineFallback) onEngineFallback(code);
          startRecorder({ commitOnStop: true });
          return;
        }
        if (code === 'aborted' && cancelRequested) return;
        if (code === 'not-allowed') {
          if (onError) onError('Chưa cấp quyền Micro. Hãy cho phép quyền Micro trên trình duyệt.', 'not-allowed');
          return;
        }
        if (code === 'no-speech') {
          if (onError) onError('', 'no-speech');
          return;
        }
        if (code !== 'aborted') {
          if (onError) onError(`Lỗi nhận diện giọng nói: ${code}`, code);
        }
      };

      r.onend = () => {
        rec = null;
        if (switchedToServer || cancelRequested) return;
        const raw = finalTranscript.trim();
        const combined = joinTranscript(baseText, raw);
        if (raw && onFinal) onFinal(combined, raw);
        if (raw && autoSubmit && onSubmit) {
          onSubmit(combined);
        } else if (!raw && !stopped) {
          if (onError) onError('', 'no-speech');
        }
      };

      r._markCancel = () => {
        cancelRequested = true;
      };

      try {
        r.start();
      } catch (err) {
        if (engine === 'auto' && hasMediaRec) {
          startRecorder({ commitOnStop: true });
        } else if (onError) {
          onError(`Không mở được Micro: ${err?.message || ''}`, 'mic-error');
        }
      }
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
      // engine === 'auto'
      if (SpeechRecCtor) {
        startBrowserRec();
      } else if (hasMediaRec) {
        await startRecorder({ commitOnStop: true });
      } else if (onError) {
        onError('Trình duyệt không hỗ trợ nhận diện giọng nói hoặc Micro.', 'unsupported');
      }
    };

    const stop = ({ commit = true } = {}) => {
      stopped = true;
      if (rec) {
        try {
          if (!commit && rec._markCancel) rec._markCancel();
          rec.stop();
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

  global.TunLinkVoice = {
    hasSpeechRec: Boolean(SpeechRecCtor),
    hasMediaRec,
    hasTts,
    cleanTextForSpeech,
    splitSpeechChunks,
    getVoices,
    onVoicesChanged,
    pickBestVoice,
    unlockAudio,
    fetchCapabilities,
    speak,
    stopSpeaking,
    createSession
  };
})(window);
