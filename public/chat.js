let chatState = null;
let isLocalClient = false;
let lastMsgFingerprint = '';
let lastRosterFingerprint = '';
let lastUpdatesFingerprint = '';
let lastCtxFingerprint = '';
let pollTimer = null;

// Scroll & Display Order State
let initialScrollDone = false;
let pinnedToLatest = true;
let newestFirst = localStorage.getItem('tunlink_chat_newest_first') === '1';

// Voice STT + TTS State
const SpeechRecCtor = window.SpeechRecognition || window.webkitSpeechRecognition || null;
const hasTts = typeof window !== 'undefined' && 'speechSynthesis' in window;
let recognition = null;
let isListening = false;
let isSpeaking = false;
let speakingMsgId = null;
let voiceCallActive = false;
let autoSpeakReplies = localStorage.getItem('tunlink_voice_auto_tts') === '1';
let voiceLang = localStorage.getItem('tunlink_voice_lang') || 'vi-VN';
let voiceRate = Number(localStorage.getItem('tunlink_voice_rate')) || 1.0;
let voiceAutoSend = localStorage.getItem('tunlink_voice_autosend') !== '0';
let waitingVoiceJobId = null;
let lastSpokenMessageKey = '';

function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(window.__t);
  window.__t = setTimeout(() => el.classList.add('hidden'), 3400);
}

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

function formatCtxNumber(num) {
  const n = Number(num) || 0;
  if (!n) return 'Tự động';
  return `${n.toLocaleString('en-US')} token`;
}

function setMenuItemLabel(el, icon, text) {
  if (!el) return;
  const ic = el.querySelector('.mi-ic');
  const tx = el.querySelector('.mi-txt');
  if (ic) ic.textContent = icon;
  if (tx) tx.textContent = text;
}

function closeMobileMenu() {
  document.getElementById('chat-menu-aside')?.classList.remove('open');
  document.getElementById('menu-backdrop')?.classList.add('hidden');
}

function openMobileMenu() {
  document.getElementById('chat-menu-aside')?.classList.add('open');
  document.getElementById('menu-backdrop')?.classList.remove('hidden');
}

function cleanTextForSpeech(raw) {
  return String(raw || '')
    .replace(/```[\s\S]*?```/g, ' (đoạn mã nguồn) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_~#>|]/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1400);
}

function pickBestVoice(lang) {
  if (!hasTts) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  const prefix = String(lang || 'vi-VN').toLowerCase().slice(0, 2);
  const exact = voices.find((v) => String(v.lang || '').toLowerCase() === String(lang).toLowerCase());
  if (exact) return exact;
  return voices.find((v) => String(v.lang || '').toLowerCase().startsWith(prefix)) || null;
}

function stopSpeaking() {
  if (hasTts) {
    try { window.speechSynthesis.cancel(); } catch {}
  }
  isSpeaking = false;
  speakingMsgId = null;
  updateVoiceUi();
}

function speakText(rawText, msgId = null, onDone = null) {
  if (!hasTts) {
    showToast('⚠️ Trình duyệt không hỗ trợ đọc giọng nói.');
    if (onDone) onDone();
    return;
  }
  const clean = cleanTextForSpeech(rawText);
  if (!clean) {
    if (onDone) onDone();
    return;
  }
  stopSpeaking();

  const utter = new SpeechSynthesisUtterance(clean);
  utter.lang = voiceLang;
  utter.rate = Math.max(0.7, Math.min(1.6, Number(voiceRate) || 1.0));
  const best = pickBestVoice(voiceLang);
  if (best) utter.voice = best;

  isSpeaking = true;
  speakingMsgId = msgId;
  updateVoiceUi();

  utter.onend = () => {
    isSpeaking = false;
    speakingMsgId = null;
    updateVoiceUi();
    if (onDone) onDone();
  };
  utter.onerror = () => {
    isSpeaking = false;
    speakingMsgId = null;
    updateVoiceUi();
    if (onDone) onDone();
  };

  try {
    window.speechSynthesis.speak(utter);
  } catch {
    isSpeaking = false;
    speakingMsgId = null;
    updateVoiceUi();
    if (onDone) onDone();
  }
}

function stopListening() {
  isListening = false;
  if (recognition) {
    try { recognition.onend = null; recognition.stop(); } catch {}
    recognition = null;
  }
  updateVoiceUi();
}

function startListening({ autoSubmit = false } = {}) {
  if (!SpeechRecCtor) {
    showToast('⚠️ Trình duyệt không hỗ trợ nhận diện giọng nói. Hãy dùng trình duyệt Chrome hoặc Edge trên địa chỉ bảo mật HTTPS hoặc localhost.');
    voiceCallActive = false;
    updateVoiceUi();
    return;
  }
  if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    showToast('🔒 Để sử dụng Micro, hãy mở trang bằng địa chỉ bảo mật HTTPS hoặc localhost.');
  }

  stopSpeaking();
  stopListening();

  const rec = new SpeechRecCtor();
  rec.lang = voiceLang;
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  recognition = rec;

  let finalTranscript = '';
  const inp = document.getElementById('chat-input');
  const statusEl = document.getElementById('voice-status-text');

  rec.onstart = () => {
    isListening = true;
    if (statusEl) statusEl.textContent = voiceCallActive ? '🗣️ Hội thoại giọng nói: Mời bạn nói...' : '🎙️ Đang lắng nghe giọng nói của bạn...';
    updateVoiceUi();
  };

  rec.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const piece = event.results[i][0]?.transcript || '';
      if (event.results[i].isFinal) {
        finalTranscript += piece + ' ';
      } else {
        interim += piece;
      }
    }
    const combined = `${finalTranscript}${interim}`.trim();
    if (inp && combined) inp.value = combined;
    if (statusEl && combined) statusEl.textContent = `🎙️ "${combined.slice(-90)}"`;
  };

  rec.onerror = (event) => {
    isListening = false;
    const code = event?.error || 'unknown';
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      showToast('❌ Chưa cấp quyền Micro. Hãy cho phép quyền Micro trên trình duyệt.');
      voiceCallActive = false;
    } else if (code === 'no-speech') {
      if (voiceCallActive && !isSpeaking && !waitingVoiceJobId) {
        setTimeout(() => { if (voiceCallActive && !isListening && !isSpeaking && !waitingVoiceJobId) startListening({ autoSubmit: true }); }, 600);
      }
    } else if (code !== 'aborted') {
      showToast(`⚠️ Lỗi nhận diện giọng nói: ${code}`);
    }
    updateVoiceUi();
  };

  rec.onend = () => {
    isListening = false;
    recognition = null;
    const text = (finalTranscript || inp?.value || '').trim();
    updateVoiceUi();
    if (text && (autoSubmit || voiceCallActive || voiceAutoSend)) {
      submitChatMessage(text, { fromVoice: true });
    } else if (voiceCallActive && !isSpeaking && !waitingVoiceJobId) {
      setTimeout(() => { if (voiceCallActive && !isListening && !isSpeaking && !waitingVoiceJobId) startListening({ autoSubmit: true }); }, 700);
    }
  };

  try {
    rec.start();
  } catch (err) {
    isListening = false;
    showToast(`❌ Không mở được Micro: ${err.message}`);
    updateVoiceUi();
  }
}

function updateVoiceUi() {
  const micBtn = document.getElementById('btn-mic');
  const callBtn = document.getElementById('btn-voice-call');
  const ttsBtn = document.getElementById('btn-tts-toggle');
  const bar = document.getElementById('voice-bar');
  const statusEl = document.getElementById('voice-status-text');
  const stopTtsBtn = document.getElementById('btn-voice-stop-tts');
  const supportEl = document.getElementById('voice-support-info');

  if (micBtn) {
    micBtn.classList.toggle('listening', isListening);
    micBtn.textContent = isListening ? '⏹️ Dừng' : '🎙️ Nói';
  }
  if (callBtn) {
    callBtn.classList.toggle('active', voiceCallActive);
    setMenuItemLabel(
      callBtn,
      '🗣️',
      voiceCallActive ? 'Đang hội thoại giọng nói (Bấm tắt)' : 'Hội thoại giọng nói với AI'
    );
  }
  if (ttsBtn) {
    const on = autoSpeakReplies || voiceCallActive;
    ttsBtn.classList.toggle('active-item', on);
    setMenuItemLabel(
      ttsBtn,
      on ? '🔊' : '🔇',
      on ? 'Tự đọc phản hồi AI: Đang bật' : 'Tự đọc phản hồi AI: Đang tắt'
    );
  }
  if (stopTtsBtn) {
    stopTtsBtn.classList.toggle('hidden', !isSpeaking);
  }
  if (bar) {
    const showBar = isListening || isSpeaking || voiceCallActive || Boolean(waitingVoiceJobId);
    bar.classList.toggle('hidden', !showBar);
    if (statusEl) {
      if (isSpeaking) statusEl.textContent = '🔊 Trợ lý AI đang đọc câu trả lời...';
      else if (waitingVoiceJobId) statusEl.textContent = '🧠 Trợ lý AI đang xử lý câu hỏi của bạn...';
      else if (isListening && !statusEl.textContent.startsWith('🎙️ "')) statusEl.textContent = '🎙️ Đang lắng nghe bạn nói...';
      else if (voiceCallActive && !isListening) statusEl.textContent = '🗣️ Chế độ hội thoại giọng nói hai chiều đang bật';
    }
  }
  if (supportEl) {
    const sttTxt = SpeechRecCtor ? 'Nhận giọng nói: Sẵn sàng' : 'Nhận giọng nói: Không hỗ trợ';
    const ttsTxt = hasTts ? 'Đọc phản hồi: Sẵn sàng' : 'Đọc phản hồi: Không hỗ trợ';
    const langLabel = voiceLang === 'en-US' ? 'Tiếng Anh' : 'Tiếng Việt';
    supportEl.textContent = `${sttTxt} • ${ttsTxt} • ${langLabel}`;
  }

  document.querySelectorAll('.msg-speak-btn').forEach((btn) => {
    const active = isSpeaking && btn.dataset.msgId === speakingMsgId;
    btn.classList.toggle('speaking', active);
    btn.textContent = active ? '⏹️ Dừng đọc' : '🔊 Nghe đọc';
  });
}

function updateSortButtonUi() {
  const btn = document.getElementById('btn-sort-order');
  if (!btn) return;
  btn.classList.toggle('active-item', newestFirst);
  setMenuItemLabel(
    btn,
    newestFirst ? '⬆️' : '⬇️',
    newestFirst ? 'Tin mới nhất ở trên cùng' : 'Tin mới nhất ở dưới cùng'
  );
}

function scrollToLatest(smooth = false) {
  const stream = document.getElementById('chat-stream');
  const jumpBtn = document.getElementById('btn-jump-latest');
  if (!stream) return;
  pinnedToLatest = true;
  if (jumpBtn) {
    jumpBtn.classList.add('hidden');
    jumpBtn.classList.remove('has-new');
    jumpBtn.textContent = newestFirst ? '⬆️ Lên cập nhật mới nhất' : '⬇️ Xem cập nhật mới nhất';
  }
  requestAnimationFrame(() => {
    const targetTop = newestFirst ? 0 : stream.scrollHeight;
    if (smooth && typeof stream.scrollTo === 'function') {
      stream.scrollTo({ top: targetTop, behavior: 'smooth' });
    } else {
      stream.scrollTop = targetTop;
    }
  });
}

function initScrollWatcher() {
  const stream = document.getElementById('chat-stream');
  const jumpBtn = document.getElementById('btn-jump-latest');
  if (!stream) return;
  stream.addEventListener('scroll', () => {
    const atLatest = newestFirst
      ? stream.scrollTop < 90
      : (stream.scrollHeight - stream.scrollTop - stream.clientHeight < 90);
    pinnedToLatest = atLatest;
    if (jumpBtn) {
      jumpBtn.classList.toggle('hidden', atLatest);
      if (atLatest) jumpBtn.classList.remove('has-new');
    }
  });
}

async function init() {
  const langSel = document.getElementById('sel-voice-lang');
  const rateSel = document.getElementById('sel-voice-rate');
  const autoSel = document.getElementById('sel-voice-autosend');
  if (langSel) langSel.value = voiceLang;
  if (rateSel) rateSel.value = String(voiceRate);
  if (autoSel) autoSel.value = voiceAutoSend ? '1' : '0';
  updateVoiceUi();
  updateSortButtonUi();
  initScrollWatcher();

  if (hasTts && typeof window.speechSynthesis.onvoiceschanged !== 'undefined') {
    window.speechSynthesis.onvoiceschanged = () => updateVoiceUi();
  }

  try {
    const res = await fetch('/api/chat/session');
    const sess = await res.json();
    isLocalClient = Boolean(sess.isLocal);
    if (!sess.authenticated) {
      document.getElementById('login-sub').textContent = `Máy chủ: ${sess.nodeName} • Nhập mật khẩu trang quản trị hoặc mã PIN để kết nối.`;
      document.getElementById('login-view').classList.remove('hidden');
      document.getElementById('chat-view').classList.add('hidden');
      return;
    }
    showChatView();
  } catch (err) {
    showToast(`Lỗi kết nối: ${err.message}`);
  }
}

function showChatView() {
  document.getElementById('login-view').classList.add('hidden');
  document.getElementById('chat-view').classList.remove('hidden');
  if (!isLocalClient) {
    document.getElementById('btn-logout')?.classList.remove('hidden');
  }
  fetchChatState();
  clearInterval(pollTimer);
  pollTimer = setInterval(fetchChatState, 2200);
}

async function fetchChatState() {
  try {
    const res = await fetch('/api/chat/state');
    if (res.status === 401) {
      clearInterval(pollTimer);
      document.getElementById('chat-view').classList.add('hidden');
      document.getElementById('login-view').classList.remove('hidden');
      return;
    }
    if (!res.ok) return;
    chatState = await res.json();
    renderState();
  } catch {}
}

function renderState() {
  if (!chatState) return;
  const roster = chatState.roster || [];
  const aiCount = roster.reduce((acc, r) => acc + r.models.length + r.clis.length, 0);
  const androidCount = roster.filter((r) => r.deviceType === 'mobile' || r.platform === 'android').length;
  const pcCount = roster.length - androidCount;
  document.getElementById('hdr-sub').textContent = `${pcCount} máy tính${androidCount ? ` và ${androidCount} điện thoại Android` : ''} trực tuyến • ${aiCount} mô hình AI sẵn sàng`;

  renderContextControls(chatState.contextConfig);
  renderLatestUpdates(chatState.latestUpdates || []);
  renderRosterControls(roster, chatState.leadAi);
  renderMessages(chatState.messages || [], chatState.jobs || []);
  renderChatMatrix(chatState.liveMatrix);
  checkVoiceReplyCompletion(chatState.messages || [], chatState.jobs || []);

  const badge = document.getElementById('chat-bridge-badge');
  const cb = chatState.chatBridge;
  if (badge && cb) {
    const active = [];
    if (cb.telegram?.connected) active.push('Telegram');
    if (cb.discord?.connected) active.push('Discord');
    if (active.length > 0) {
      setMenuItemLabel(badge, '🟢', `Đang kết nối ${active.join(' & ')}`);
    } else {
      setMenuItemLabel(badge, '✈️', 'Cầu nối Telegram & Discord');
    }
  }
}

function renderContextControls(ctx) {
  if (!ctx) return;
  const fp = JSON.stringify(ctx);
  if (fp === lastCtxFingerprint) return;
  lastCtxFingerprint = fp;

  const numCtx = Number(ctx.ollamaNumCtx) || 0;
  const turns = Number(ctx.chatContextMessages) || 16;
  const loaded = Number(ctx.loadedContextLength) || 0;

  const ctxDisplay = numCtx > 0
    ? `${numCtx.toLocaleString('en-US')} token`
    : (loaded ? `Tự động (${loaded.toLocaleString('en-US')} token)` : 'Tự động');

  const badge = document.getElementById('ctx-badge');
  if (badge) {
    badge.textContent = `📏 Ngữ cảnh: ${ctxDisplay} • Nhớ ${turns} tin`;
  }
  const menuDetail = document.getElementById('menu-ctx-detail');
  if (menuDetail) {
    menuDetail.textContent = `Độ dài mô hình: ${ctxDisplay} • Ghi nhớ ${turns} tin nhắn gần nhất`;
  }
  const info = document.getElementById('ctx-loaded-info');
  if (info) {
    info.textContent = loaded
      ? `Ollama đang nạp: ${loaded.toLocaleString('en-US')} token`
      : 'Ollama chưa nạp mô hình hoặc đang dùng mặc định';
  }

  const selCtx = document.getElementById('sel-num-ctx');
  const wrapCustom = document.getElementById('wrap-custom-ctx');
  const inpCustom = document.getElementById('inp-custom-ctx');
  const selTurns = document.getElementById('sel-chat-turns');

  if (selCtx && document.activeElement !== selCtx && document.activeElement !== inpCustom) {
    const presets = ['0', '4096', '8192', '16384', '32768', '65536', '131072'];
    if (presets.includes(String(numCtx))) {
      selCtx.value = String(numCtx);
      wrapCustom?.classList.add('hidden');
    } else {
      selCtx.value = 'custom';
      wrapCustom?.classList.remove('hidden');
      if (inpCustom) inpCustom.value = String(numCtx);
    }
  }
  if (selTurns && document.activeElement !== selTurns) {
    const hasOpt = Array.from(selTurns.options).some((o) => Number(o.value) === turns);
    if (!hasOpt) {
      const opt = document.createElement('option');
      opt.value = String(turns);
      opt.textContent = `${turns} tin nhắn gần nhất`;
      selTurns.appendChild(opt);
    }
    selTurns.value = String(turns);
  }
}

function renderLatestUpdates(updates) {
  const fp = JSON.stringify(updates.slice(0, 8).map((u) => [u.id, u.at, u.status, u.summary]));
  if (fp === lastUpdatesFingerprint) return;
  lastUpdatesFingerprint = fp;

  const mainEl = document.getElementById('latest-strip-summary');
  const listEl = document.getElementById('latest-updates-list');
  if (!mainEl || !listEl) return;

  if (!updates || updates.length === 0) {
    mainEl.innerHTML = `<span class="pill pill-done">🆕 Cập nhật mới nhất</span><span class="latest-text">Chưa có cập nhật mới — hãy nhắn tin hoặc bấm nút Nói để bắt đầu.</span>`;
    listEl.innerHTML = '';
    return;
  }

  const top = updates[0];
  const pillCls = top.status === 'error' ? 'pill-err' : (top.status === 'running' || top.status === 'planning' ? 'pill-run' : 'pill-done');
  const stIcon = top.status === 'error' ? '❌' : (top.status === 'running' || top.status === 'planning' ? '⏳' : '🆕');
  mainEl.innerHTML = `
    <span class="pill ${pillCls}">${stIcon} Cập nhật lúc ${esc(formatTime(top.at) || 'mới nhất')}</span>
    <span class="latest-text"><strong>${esc(top.actor)}:</strong> ${esc(top.summary)}</span>
  `;

  listEl.innerHTML = updates.slice(0, 6).map((u) => {
    const ic = u.status === 'error' ? '❌' : (u.status === 'running' || u.status === 'planning' ? '⏳' : (u.kind === 'swarm' ? '🔀' : (u.kind === 'worklog' ? '📋' : '💬')));
    return `
      <div class="upd-item">
        <div class="upd-item-summary">${ic} <strong>${esc(u.actor)}</strong>: ${esc(u.summary)}</div>
        <div class="upd-item-time">${esc(formatTime(u.at))}</div>
      </div>`;
  }).join('');
}

function checkVoiceReplyCompletion(messages, jobs) {
  if (!messages || messages.length === 0) return;
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  if (!lastAssistant) return;

  const job = lastAssistant.jobId ? jobs.find((j) => j.id === lastAssistant.jobId) : null;
  const status = job?.status || lastAssistant.meta?.status || 'done';
  const isFinished = status === 'done' || status === 'error';
  if (!isFinished) return;

  const msgKey = `${lastAssistant.id}:${lastAssistant.updatedAt || lastAssistant.createdAt}:${status}`;
  if (waitingVoiceJobId && lastAssistant.jobId === waitingVoiceJobId) {
    waitingVoiceJobId = null;
    lastSpokenMessageKey = msgKey;
    updateVoiceUi();
    if (autoSpeakReplies || voiceCallActive) {
      speakText(lastAssistant.text, lastAssistant.id, () => {
        if (voiceCallActive && !isListening) {
          setTimeout(() => {
            if (voiceCallActive && !isListening && !isSpeaking && !waitingVoiceJobId) {
              startListening({ autoSubmit: true });
            }
          }, 450);
        }
      });
    }
    return;
  }

  if (autoSpeakReplies && lastSpokenMessageKey && lastSpokenMessageKey !== msgKey && initialScrollDone) {
    lastSpokenMessageKey = msgKey;
    speakText(lastAssistant.text, lastAssistant.id);
  } else if (!lastSpokenMessageKey) {
    lastSpokenMessageKey = msgKey;
  }
}

// Right Menu Drawer controls (mobile)
document.getElementById('btn-open-menu')?.addEventListener('click', openMobileMenu);
document.getElementById('btn-close-menu')?.addEventListener('click', closeMobileMenu);
document.getElementById('menu-backdrop')?.addEventListener('click', closeMobileMenu);

document.getElementById('btn-toggle-matrix')?.addEventListener('click', () => {
  const drawer = document.getElementById('chat-matrix-drawer');
  const hidden = drawer?.classList.toggle('hidden');
  document.getElementById('btn-toggle-matrix')?.classList.toggle('active-item', !hidden);
  closeMobileMenu();
});

document.getElementById('btn-expand-updates')?.addEventListener('click', () => {
  const list = document.getElementById('latest-updates-list');
  const btn = document.getElementById('btn-expand-updates');
  if (!list) return;
  const hidden = list.classList.toggle('hidden');
  if (btn) btn.textContent = hidden ? 'Xem thêm ▼' : 'Thu gọn ▲';
});

document.getElementById('latest-strip-summary')?.addEventListener('click', () => {
  scrollToLatest(true);
});

function openSettingsDrawer() {
  document.getElementById('config-drawer')?.classList.remove('hidden');
  document.getElementById('btn-toggle-cfg')?.classList.add('active-item');
  closeMobileMenu();
}

document.getElementById('ctx-badge')?.addEventListener('click', () => {
  openSettingsDrawer();
  document.getElementById('sel-num-ctx')?.focus();
});

document.getElementById('menu-ctx-card')?.addEventListener('click', () => {
  openSettingsDrawer();
  document.getElementById('sel-num-ctx')?.focus();
});

document.getElementById('btn-close-cfg')?.addEventListener('click', () => {
  document.getElementById('config-drawer')?.classList.add('hidden');
  document.getElementById('btn-toggle-cfg')?.classList.remove('active-item');
});

document.getElementById('btn-jump-latest')?.addEventListener('click', () => {
  scrollToLatest(true);
});

document.getElementById('btn-sort-order')?.addEventListener('click', () => {
  newestFirst = !newestFirst;
  localStorage.setItem('tunlink_chat_newest_first', newestFirst ? '1' : '0');
  updateSortButtonUi();
  lastMsgFingerprint = '';
  if (chatState) renderMessages(chatState.messages || [], chatState.jobs || []);
  scrollToLatest(false);
  closeMobileMenu();
  showToast(newestFirst ? '⬆️ Đã chuyển: Tin mới nhất hiển thị ở trên cùng' : '⬇️ Đã chuyển: Tin mới nhất hiển thị ở dưới cùng');
});

function renderChatMatrix(mat) {
  if (!mat) return;
  const drawer = document.getElementById('chat-matrix-drawer');
  const pill = document.getElementById('chat-matrix-pill');
  const nodesEl = document.getElementById('chat-matrix-nodes');
  const flowsEl = document.getElementById('chat-matrix-flows');
  if (!drawer || !nodesEl || !flowsEl) return;

  if ((mat.activeCount || 0) > 0 && drawer.classList.contains('hidden')) {
    drawer.classList.remove('hidden');
  }

  if (pill) {
    pill.textContent = mat.summary || '🟢 Sẵn sàng';
    pill.className = `pill ${(mat.activeCount || 0) > 0 ? 'pill-run' : 'pill-done'}`;
  }

  nodesEl.innerHTML = (mat.nodes || []).map((n) => `
    <div class="cm-node ${n.state === 'running' ? 'running' : ''}">
      <div class="cm-node-top">
        <span>${esc(n.icon || '💻')} ${esc(n.nodeName)}</span>
        <span>${n.state === 'running' ? '⚡' : (n.online ? '🟢' : '⚪')}</span>
      </div>
      <div class="cm-model">🧠 ${esc(n.activeModel || 'Sẵn sàng')}</div>
      <div class="cm-act">${esc(n.actionIcon || '💤')} ${esc(n.actionLabel || 'Đang rảnh')}</div>
    </div>
  `).join('');

  const flows = (mat.flows || []).slice(0, 4);
  flowsEl.innerHTML = flows.length === 0 ? '' : flows.map((f) => `
    <div class="cm-flow ${f.status === 'running' ? 'running' : ''}">
      <span>${esc(f.icon || '⚡')} <strong>${esc(f.fromNodeName)}</strong> → <strong>${esc(f.toNodeName)}</strong>: ${esc(f.actionLabel)}${f.model ? ` (${esc(f.model)})` : ''}</span>
      <span>${f.status === 'running' ? '⏳' : (f.status === 'error' ? '❌' : '✅')} ${(((f.liveDurationMs || f.durationMs || 0) / 1000).toFixed(1))} giây</span>
    </div>
  `).join('');
}

function renderRosterControls(roster, leadAi) {
  const fp = JSON.stringify({ roster, leadAi });
  if (fp === lastRosterFingerprint) return;
  lastRosterFingerprint = fp;

  const leadSel = document.getElementById('sel-lead-ai');
  const prevLead = leadSel.value;
  const autoOpt = {
    val: JSON.stringify({ nodeId: '__auto__', engine: 'auto-smart', model: '' }),
    label: '✨ Tự động chọn trợ lý AI tối ưu nhất'
  };
  const leadOptions = [autoOpt];
  for (const r of roster) {
    if (Array.isArray(r.engines) && r.engines.includes('external-api')) {
      leadOptions.push({ val: JSON.stringify({ nodeId: r.nodeId, engine: 'external-api', model: '' }), label: `☁️ ${r.nodeName} • Dịch vụ API đám mây (không tốn tài nguyên máy)` });
    }
    if (Array.isArray(r.engines) && r.engines.includes('auto-rotate')) {
      leadOptions.push({ val: JSON.stringify({ nodeId: r.nodeId, engine: 'auto-rotate', model: 'auto-rotate' }), label: `🔄 ${r.nodeName} • Tự động xoay vòng công cụ AI & tài khoản` });
    }
    if (r.ollamaAvailable) {
      for (const m of r.models) {
        leadOptions.push({ val: JSON.stringify({ nodeId: r.nodeId, engine: 'local-ai', model: m }), label: `🧠 ${r.nodeName} • Mô hình Ollama: ${m}${m === r.activeModel ? ' ★' : ''}` });
      }
    }
    for (const cli of r.clis) {
      leadOptions.push({ val: JSON.stringify({ nodeId: r.nodeId, engine: cli, model: cli }), label: `⚡ ${r.nodeName} • Công cụ dòng lệnh: ${cli.toUpperCase()}` });
    }
  }
  leadSel.innerHTML = leadOptions.map((o) => `<option value="${esc(o.val)}">${esc(o.label)}</option>`).join('');
  if (prevLead && leadOptions.some((o) => o.val === prevLead)) {
    leadSel.value = prevLead;
  } else if (leadAi?.nodeId) {
    const match = leadOptions.find((o) => {
      const p = JSON.parse(o.val);
      return p.nodeId === leadAi.nodeId && p.engine === leadAi.engine && (!leadAi.model || p.model === leadAi.model);
    });
    if (match) leadSel.value = match.val;
  }

  const projSel = document.getElementById('sel-project');
  const prevProj = projSel.value;
  const projOpts = ['<option value="">💬 Hỏi đáp và điều phối tự do (không gắn dự án)</option>'];
  for (const r of roster) {
    for (const p of r.projects || []) {
      projOpts.push(`<option value="${esc(JSON.stringify({ hostNodeId: r.nodeId, projectId: p.id }))}">📁 ${esc(r.nodeName)} / ${esc(p.name)}</option>`);
    }
  }
  projSel.innerHTML = projOpts.join('');
  if (prevProj && Array.from(projSel.options).some((o) => o.value === prevProj)) {
    projSel.value = prevProj;
  }

  const machEl = document.getElementById('mobile-machines');
  machEl.innerHTML = roster.map((r) => {
    const cliBadges = r.clis.length > 0 ? ` • Công cụ AI: ${r.clis.join(', ')}` : '';
    if (!r.ollamaAvailable) {
      return `
        <div class="machine-row">
          <div><strong>${esc(r.nodeName)}</strong> <span class="hdr-sub">(${esc(r.gpu)}${esc(cliBadges)})</span></div>
          <button type="button" class="btn btn-xs btn-accent" onclick="startOllamaOn('${esc(r.nodeId)}')">▶ Khởi động Ollama</button>
        </div>`;
    }
    const opts = r.models.map((m) => `<option value="${esc(m)}" ${m === r.activeModel ? 'selected' : ''}>${esc(m)}</option>`).join('');
    return `
      <div class="machine-row">
        <div><strong>${esc(r.nodeName)}</strong> <span class="hdr-sub">(Bộ nhớ đồ họa ${r.vramGb}GB${esc(cliBadges)})</span></div>
        <div style="display:flex;gap:6px;align-items:center;">
          <select id="m-sel-${esc(r.nodeId)}">${opts || '<option value="">Chưa có mô hình</option>'}</select>
          <button type="button" class="btn btn-xs btn-primary" onclick="switchModelOn('${esc(r.nodeId)}')">Đổi mô hình</button>
        </div>
      </div>`;
  }).join('');
}

function renderMessages(messages, jobs) {
  const jobMap = new Map(jobs.map((j) => [j.id, j]));
  const fp = JSON.stringify({
    order: newestFirst,
    m: messages.map((x) => [x.id, x.text, x.updatedAt || x.createdAt, x.meta?.status]),
    j: jobs.slice(0, 12).map((j) => [
      j.id, j.status, j.finishedAt, j.planSummary, j.error,
      (j.subtasks || []).map((s) => [s.id, s.status, s.output?.length || 0, s.modifiedFiles?.length || 0])
    ])
  });
  if (fp === lastMsgFingerprint) return;
  const hadPrevious = Boolean(lastMsgFingerprint);
  lastMsgFingerprint = fp;

  const stream = document.getElementById('chat-stream');
  const jumpBtn = document.getElementById('btn-jump-latest');
  const shouldStick = !initialScrollDone || pinnedToLatest;

  if (messages.length === 0) {
    stream.innerHTML = `
      <div class="msg assistant">
        <div class="msg-meta-row"><span class="msg-meta">🤖 TunLink AI Swarm</span></div>
        <div class="bubble">Xin chào! Bạn có thể gõ yêu cầu bên dưới hoặc chọn <strong>Hội thoại giọng nói với AI</strong> ở bảng Menu bên phải để trò chuyện trực tiếp. Vào <strong>Cài đặt AI &amp; Ngữ cảnh</strong> để tùy chỉnh mô hình, độ dài ngữ cảnh và dự án đích.</div>
      </div>`;
    initialScrollDone = true;
    return;
  }

  const ordered = newestFirst ? [...messages].reverse() : messages;
  const latestMsgId = messages[messages.length - 1]?.id;

  stream.innerHTML = ordered.map((m) => {
    const job = m.jobId ? jobMap.get(m.jobId) : null;
    let jobHtml = '';
    if (job && job.subtasks && job.subtasks.length > 0) {
      const stPill =
        job.status === 'done'
          ? '<span class="pill pill-done">Hoàn thành</span>'
          : job.status === 'error'
          ? '<span class="pill pill-err">Có lỗi</span>'
          : `<span class="pill pill-run">Đang xử lý...</span>`;
      const subHtml = job.subtasks.map((s) => {
        const ic = s.status === 'done' ? '✅' : s.status === 'error' ? '❌' : s.status === 'running' ? '⏳' : '🕒';
        const filesTag = s.modifiedFiles?.length ? ` • 📝 Tệp đã sửa: ${esc(s.modifiedFiles.join(', '))}` : '';
        return `
          <div class="subtask-item">
            <div class="subtask-top">
              <strong>${ic} ${esc(s.title)}</strong>
              <span class="hdr-sub">${esc(s.targetNodeName)} (${esc(s.model || s.engine)})</span>
            </div>
            ${filesTag ? `<div class="hdr-sub">${filesTag}</div>` : ''}
            ${s.output ? `<div class="subtask-out">${esc(s.output.slice(0, 320))}</div>` : ''}
          </div>`;
      }).join('');
      jobHtml = `
        <div class="swarm-card">
          <div class="swarm-head">
            <strong>🔀 Phân bổ đa máy (${job.subtasks.length} công việc con)</strong>
            ${stPill}
          </div>
          ${subHtml}
        </div>`;
    }

    const displayTime = formatTime(m.updatedAt || m.createdAt);
    const isLatest = m.id === latestMsgId;
    const latestTag = isLatest ? ' • 🆕 Cập nhật mới nhất' : '';
    const speakBtn = m.role !== 'user' && hasTts
      ? `<button type="button" class="msg-speak-btn ${isSpeaking && speakingMsgId === m.id ? 'speaking' : ''}" data-msg-id="${esc(m.id)}" onclick="toggleSpeakMsg('${esc(m.id)}')">${isSpeaking && speakingMsgId === m.id ? '⏹️ Dừng đọc' : '🔊 Nghe đọc'}</button>`
      : '';

    return `
      <div class="msg ${m.role === 'user' ? 'user' : 'assistant'}" data-msg-id="${esc(m.id)}">
        <div class="msg-meta-row">
          <span class="msg-meta">${esc(m.sender)} • ${esc(displayTime)}${latestTag}</span>
          ${speakBtn}
        </div>
        <div class="bubble">${esc(m.text)}</div>
        ${jobHtml}
      </div>`;
  }).join('');

  if (shouldStick) {
    scrollToLatest(false);
    initialScrollDone = true;
  } else if (hadPrevious && jumpBtn) {
    jumpBtn.classList.remove('hidden');
    jumpBtn.classList.add('has-new');
    jumpBtn.textContent = newestFirst ? '⬆️ Có cập nhật mới!' : '⬇️ Có cập nhật mới!';
  }
}

window.toggleSpeakMsg = function (msgId) {
  if (isSpeaking && speakingMsgId === msgId) {
    stopSpeaking();
    return;
  }
  const msg = (chatState?.messages || []).find((m) => m.id === msgId);
  if (!msg) return;
  speakText(msg.text, msgId);
};

window.fillPrompt = function (txt) {
  const inp = document.getElementById('chat-input');
  inp.value = txt;
  inp.focus();
};

window.switchModelOn = async function (nodeId) {
  const sel = document.getElementById(`m-sel-${nodeId}`);
  const model = sel ? sel.value : '';
  if (!model) return;
  showToast(`⏳ Đang nạp mô hình ${model}...`);
  const res = await fetch('/api/chat/switch-model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId: nodeId, model, preload: true, unloadOthers: true })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`✅ Đã chuyển sang mô hình ${model}!`);
  lastRosterFingerprint = '';
  lastCtxFingerprint = '';
  fetchChatState();
};

window.startOllamaOn = async function (nodeId) {
  showToast('⏳ Đang khởi động Ollama...');
  const res = await fetch('/api/chat/start-ollama', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId: nodeId })
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) return showToast(`❌ ${data.error}`);
  showToast(`✅ ${data.message}`);
  lastRosterFingerprint = '';
  fetchChatState();
};

// Context Controls Handlers
document.getElementById('sel-num-ctx')?.addEventListener('change', (e) => {
  const wrap = document.getElementById('wrap-custom-ctx');
  if (wrap) wrap.classList.toggle('hidden', e.target.value !== 'custom');
});

async function saveContextSettings(reloadModel = false) {
  const selCtx = document.getElementById('sel-num-ctx');
  const inpCustom = document.getElementById('inp-custom-ctx');
  const selTurns = document.getElementById('sel-chat-turns');

  const ollamaNumCtx = selCtx?.value === 'custom'
    ? Number(inpCustom?.value || 0)
    : Number(selCtx?.value || 0);
  const chatContextMessages = Number(selTurns?.value || 16);

  if (selCtx?.value === 'custom' && (!Number.isFinite(ollamaNumCtx) || ollamaNumCtx < 1024 || ollamaNumCtx > 262144)) {
    return showToast('❌ Hãy nhập số token ngữ cảnh từ 1,024 đến 262,144!');
  }
  showToast(reloadModel ? '⏳ Đang lưu cài đặt ngữ cảnh và nạp lại mô hình...' : '⏳ Đang lưu cài đặt ngữ cảnh...');
  const res = await fetch('/api/chat/context', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ollamaNumCtx, chatContextMessages, reloadModel })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error || 'Không lưu được cài đặt ngữ cảnh'}`);
  lastCtxFingerprint = '';
  renderContextControls(data.contextConfig);
  const ctxLabel = formatCtxNumber(ollamaNumCtx);
  showToast(`✅ Đã cập nhật ngữ cảnh: ${ctxLabel} • ghi nhớ ${chatContextMessages} tin nhắn!`);
}

document.getElementById('btn-save-ctx')?.addEventListener('click', () => saveContextSettings(false));
document.getElementById('btn-reload-ctx')?.addEventListener('click', () => saveContextSettings(true));

// Voice Controls Handlers
document.getElementById('btn-mic')?.addEventListener('click', () => {
  if (isListening) {
    stopListening();
  } else {
    startListening({ autoSubmit: voiceAutoSend });
  }
});

document.getElementById('btn-voice-call')?.addEventListener('click', () => {
  voiceCallActive = !voiceCallActive;
  closeMobileMenu();
  if (voiceCallActive) {
    autoSpeakReplies = true;
    localStorage.setItem('tunlink_voice_auto_tts', '1');
    showToast('🗣️ Đã bật chế độ hội thoại giọng nói hai chiều với AI!');
    startListening({ autoSubmit: true });
  } else {
    waitingVoiceJobId = null;
    stopListening();
    stopSpeaking();
    showToast('Đã tắt chế độ hội thoại giọng nói.');
  }
  updateVoiceUi();
});

document.getElementById('btn-tts-toggle')?.addEventListener('click', () => {
  autoSpeakReplies = !autoSpeakReplies;
  localStorage.setItem('tunlink_voice_auto_tts', autoSpeakReplies ? '1' : '0');
  if (!autoSpeakReplies) stopSpeaking();
  updateVoiceUi();
  closeMobileMenu();
  showToast(autoSpeakReplies ? '🔊 Đã bật tự động đọc câu trả lời của AI' : '🔇 Đã tắt tự động đọc câu trả lời');
});

document.getElementById('btn-voice-stop-tts')?.addEventListener('click', () => stopSpeaking());
document.getElementById('btn-voice-end')?.addEventListener('click', () => {
  voiceCallActive = false;
  waitingVoiceJobId = null;
  stopListening();
  stopSpeaking();
  updateVoiceUi();
});

document.getElementById('sel-voice-lang')?.addEventListener('change', (e) => {
  voiceLang = e.target.value || 'vi-VN';
  localStorage.setItem('tunlink_voice_lang', voiceLang);
  updateVoiceUi();
});
document.getElementById('sel-voice-rate')?.addEventListener('change', (e) => {
  voiceRate = Number(e.target.value) || 1.0;
  localStorage.setItem('tunlink_voice_rate', String(voiceRate));
});
document.getElementById('sel-voice-autosend')?.addEventListener('change', (e) => {
  voiceAutoSend = e.target.value === '1';
  localStorage.setItem('tunlink_voice_autosend', voiceAutoSend ? '1' : '0');
});

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const secret = document.getElementById('pin-input').value.trim();
  const errEl = document.getElementById('login-err');
  errEl.textContent = '';

  let res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: secret, remember: true })
  });
  if (!res.ok) {
    res = await fetch('/api/chat/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: secret })
    });
  }
  const data = await res.json();
  if (!res.ok) {
    errEl.textContent = data.error || 'Sai mật khẩu hoặc mã PIN!';
    return;
  }
  document.getElementById('pin-input').value = '';
  showChatView();
});

document.getElementById('btn-logout')?.addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  window.location.reload();
});

document.getElementById('btn-toggle-cfg')?.addEventListener('click', () => {
  const drawer = document.getElementById('config-drawer');
  const hidden = drawer?.classList.toggle('hidden');
  document.getElementById('btn-toggle-cfg')?.classList.toggle('active-item', !hidden);
  closeMobileMenu();
});

document.getElementById('btn-clear-chat')?.addEventListener('click', async () => {
  closeMobileMenu();
  if (!confirm('Xóa toàn bộ lịch sử cuộc trò chuyện?')) return;
  await fetch('/api/chat/clear', { method: 'POST' });
  lastMsgFingerprint = '';
  lastUpdatesFingerprint = '';
  fetchChatState();
});

document.getElementById('sel-lead-ai').addEventListener('change', async (e) => {
  if (!e.target.value) return;
  try {
    const lead = JSON.parse(e.target.value);
    await fetch('/api/chat/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lead)
    });
    showToast(`🧠 Đã chọn trợ lý AI điều phối chính: ${lead.model || lead.engine}`);
  } catch {}
});

const chatInput = document.getElementById('chat-input');
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    document.getElementById('chat-form').requestSubmit();
  }
});

async function submitChatMessage(rawText, { fromVoice = false } = {}) {
  const text = String(rawText || '').trim();
  if (!text) return;

  const btn = document.getElementById('btn-send');
  const mode = document.getElementById('sel-mode').value;
  let leadAi = null;
  try { leadAi = JSON.parse(document.getElementById('sel-lead-ai').value); } catch {}
  let proj = { hostNodeId: '', projectId: '' };
  try { proj = JSON.parse(document.getElementById('sel-project').value || '{}'); } catch {}

  btn.disabled = true;
  chatInput.value = '';
  pinnedToLatest = true;
  try {
    const res = await fetch('/api/chat/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        mode,
        leadAi,
        hostNodeId: proj.hostNodeId || '',
        projectId: proj.projectId || '',
        sender: fromVoice
          ? (isLocalClient ? '🎙️ Bạn (Giọng nói máy tính)' : '🎙️ Bạn (Giọng nói điện thoại)')
          : undefined
      })
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(`❌ ${data.error}`);
      chatInput.value = text;
      return;
    }
    if (fromVoice || voiceCallActive) {
      waitingVoiceJobId = data.job?.id || null;
      updateVoiceUi();
    }
    lastMsgFingerprint = '';
    lastUpdatesFingerprint = '';
    await fetchChatState();
    scrollToLatest(true);
  } finally {
    btn.disabled = false;
  }
}

document.getElementById('chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  await submitChatMessage(chatInput.value, { fromVoice: false });
});

init();
