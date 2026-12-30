let chatState = null;
let isLocalClient = false;
let lastMsgFingerprint = '';
let lastRosterFingerprint = '';
let lastUpdatesFingerprint = '';
let lastCtxFingerprint = '';
let lastDailyFingerprint = '';
let lastDockAuxFingerprint = '';
let lastWorkspaceTreeFingerprint = '';
let pollTimer = null;
let activeDailyTab = 'tasks';
let activeConversationId = '';
let profileSwitchSeq = 0;
let chatFetchAbortCtrl = null;
let pendingProfileSwitchPick = false;
let forceEmptyNewConv = false;
let currentProfileSlug = (() => {
  if (window.TunLinkProfileSession?.getActiveProfile) {
    return window.TunLinkProfileSession.getActiveProfile('local');
  }
  try { return String(localStorage.getItem('tunlink_mcp_memory_profile') || 'default').trim().toLowerCase() || 'default'; } catch { return 'default'; }
})();

function getChatProfileHeaders(slug = '') {
  const target = String(slug || currentProfileSlug || 'default').trim().toLowerCase() || 'default';
  const swarmKey = (typeof chatProfilesState !== 'undefined' && chatProfilesState?.activeSwarmId) || 'local';
  if (window.TunLinkProfileSession?.getAuthHeaders) {
    return window.TunLinkProfileSession.getAuthHeaders(target, swarmKey);
  }
  let tok = '';
  try { tok = sessionStorage.getItem(`tunlink_profile_token:${target}`) || ''; } catch {}
  return {
    'X-TunLink-Memory-Profile': target,
    ...(tok ? { 'X-TunLink-Profile-Token': tok } : {})
  };
}
let expandedWorkspaceKeys = new Set(['']);
const MAX_VISIBLE_CONVS_PER_PROJECT = 5;
const expandedAllWorkspaces = new Set();
let convSearchQuery = '';
let convFilterMode = 'all'; // all | starred | archived
let openConvMenuId = '';
let inlineRenamingConvId = '';
let moveTargetConvId = '';

// Scroll & Messenger-Style Unread AI Tracking State
let initialScrollDone = false;
let pinnedToLatest = true;
let userJustSentScrollLock = false;
let lastRenderedConvId = '';
const READ_AI_STORAGE_KEY = 'tunlink_chat_read_ai_v1';
let readAiVersions = {};
let readAiInitialized = false;
let unreadObserver = null;
const pendingReadTimers = new Map();

function loadReadAiVersions() {
  try {
    const raw = localStorage.getItem(READ_AI_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        readAiVersions = parsed;
        readAiInitialized = true;
        return;
      }
    }
  } catch {}
  readAiVersions = {};
  readAiInitialized = false;
}

function saveReadAiVersions() {
  try {
    const entries = Object.entries(readAiVersions);
    if (entries.length > 500) {
      readAiVersions = Object.fromEntries(entries.slice(-500));
    }
    localStorage.setItem(READ_AI_STORAGE_KEY, JSON.stringify(readAiVersions));
  } catch {}
}

function getAiMessageVersionKey(m) {
  return `${m.updatedAt || m.createdAt || ''}:${String(m.text || '').length}:${m.meta?.status || ''}`;
}

function isAiMessageUnread(m) {
  if (!m || m.role === 'user') return false;
  return readAiVersions[m.id] !== getAiMessageVersionKey(m);
}

loadReadAiVersions();

// Voice STT + TTS State (powered by TunLinkVoice)
const VoiceApi = window.TunLinkVoice || {};
const hasTts = Boolean(VoiceApi.hasTts);
let voiceSession = null;
let isListening = false;
let isSpeaking = false;
let isTranscribing = false;
let speakingMsgId = null;
let voiceCallActive = false;
let voicePaused = false;
let autoSpeakReplies = localStorage.getItem('tunlink_voice_auto_tts') === '1';
let voiceLang = localStorage.getItem('tunlink_voice_lang') || 'vi-VN';
let voiceRate = Number(localStorage.getItem('tunlink_voice_rate')) || 1.0;
let voiceAutoSend = localStorage.getItem('tunlink_voice_autosend') === '1';
let voiceSttEngine = localStorage.getItem('tunlink_voice_stt_engine') || 'auto';
let voiceTtsChoice = localStorage.getItem('tunlink_voice_tts_voice') || '__auto__';
let voiceMicDeviceId = localStorage.getItem('tunlink_voice_mic_device') || '';
let serverVoiceCaps = null;
let waitingVoiceJobId = null;
let lastSpokenMessageKey = '';
let voiceHoldTimer = null;
let voiceHoldTriggered = false;
let suppressMicClickUntil = 0;
let voiceSessionSeq = 0;
let forceSubmitOnFinal = false;
let micTestRunning = false;
let voiceAiRefine = localStorage.getItem('tunlink_voice_ai_refine') !== '0';
let isRefiningVoice = false;
let lastVoiceRefineUndo = null;
let refineSeq = 0;

const expandedMsgIds = new Set();
const openFilesTrayMsgIds = new Set();
const codeBlockCopyStore = new Map();
const codeReviewCache = new Map();
let codeReviewState = {
  open: false,
  path: '',
  files: [],
  hostNodeId: '',
  projectId: '',
  jobId: '',
  mode: 'diff',
  data: null,
  loading: false,
  error: ''
};

function showToast(msg, variant = '') {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden', 'is-success', 'is-error');
  if (variant === 'success') el.classList.add('is-success');
  if (variant === 'error') el.classList.add('is-error');
  clearTimeout(window.__t);
  window.__t = setTimeout(() => el.classList.add('hidden'), variant === 'error' ? 4800 : 3600);
}

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function escapeHtml(str) { return esc(str); }

function escJsAttr(str) {
  return esc(
    String(str ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/\r?\n/g, ' ')
  );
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

window.tunlinkCopyText = async function (text) {
  const clean = String(text ?? '');
  if (!clean) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(clean);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = clean;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
};

window.__onDesktopUpdateResult = (msg) => {
  if (!msg) return;
  const text = String(msg);
  showToast(text);
  if (/khởi động lại|cập nhật lên|restarting/i.test(text) && window.TunLinkSafeReload?.beginUpdateReload) {
    window.TunLinkSafeReload.beginUpdateReload({
      reason: 'desktop-update',
      minDelayMs: 6000,
      message: text
    });
  }
};

function syncChatDrawerMenuLabels() {
  const shell = document.getElementById('chat-view');
  const wsBtn = document.getElementById('btn-menu-ws-panel');
  if (wsBtn) {
    const isOpen = window.innerWidth <= 980
      ? Boolean(document.getElementById('chat-workspace-aside')?.classList.contains('mobile-open'))
      : !shell?.classList.contains('ws-collapsed');
    wsBtn.classList.toggle('active-item', isOpen);
    setMenuItemLabel(wsBtn, '📁', isOpen ? 'Bảng Dự án & Hội thoại: Mở' : 'Bảng Dự án & Hội thoại: Ẩn');
  }
  const dockBtn = document.getElementById('btn-menu-right-dock');
  if (dockBtn) {
    const isOpen = window.innerWidth <= 1120
      ? Boolean(document.getElementById('chat-right-dock')?.classList.contains('mobile-open'))
      : !dockConfig.collapsed;
    dockBtn.classList.toggle('active-item', isOpen);
    setMenuItemLabel(dockBtn, '🧩', isOpen ? 'Cột Module phải: Đang mở' : 'Cột Module phải: Đã thu gọn');
  }
}

function closeMobileMenu() {
  document.getElementById('chat-menu-aside')?.classList.remove('open');
  document.getElementById('chat-workspace-aside')?.classList.remove('mobile-open');
  document.getElementById('chat-right-dock')?.classList.remove('mobile-open');
  document.getElementById('menu-backdrop')?.classList.add('hidden');
  syncChatDrawerMenuLabels();
}

function openMobileMenu() {
  if (window.innerWidth > 860) {
    const shell = document.getElementById('chat-view');
    const collapsed = shell?.classList.toggle('left-collapsed');
    localStorage.setItem('tunlink_chat_left_collapsed', collapsed ? '1' : '0');
    return;
  }
  document.getElementById('chat-workspace-aside')?.classList.remove('mobile-open');
  document.getElementById('chat-right-dock')?.classList.remove('mobile-open');
  document.getElementById('chat-menu-aside')?.classList.add('open');
  document.getElementById('menu-backdrop')?.classList.remove('hidden');
  syncChatDrawerMenuLabels();
}

function renderVoiceMeter(level = 0, forceActive = false) {
  const meter = document.getElementById('voice-meter');
  if (!meter) return;
  const bars = meter.querySelectorAll('.v-bar');
  const active = forceActive || (isListening && !voicePaused);
  meter.classList.toggle('active', active);
  const weights = [0.55, 0.85, 1.0, 0.82, 0.52];
  bars.forEach((bar, i) => {
    const pct = active
      ? Math.min(100, Math.max(18, Math.round(level * 100 * weights[i % weights.length]) + (level > 0.04 ? 14 : 0)))
      : 18;
    bar.style.height = `${pct}%`;
  });
}

async function populateMicDevices() {
  const micEl = document.getElementById('sel-voice-mic-device');
  if (!micEl || !VoiceApi.listMicrophones) return;
  try {
    const list = await VoiceApi.listMicrophones();
    const opts = ['<option value="">🎙️ Micro mặc định của hệ thống</option>'];
    for (const d of list) {
      if (!d.deviceId && !d.label) continue;
      opts.push(`<option value="${esc(d.deviceId)}">${esc(d.label || 'Micro')}</option>`);
    }
    micEl.innerHTML = opts.join('');
    if (voiceMicDeviceId && Array.from(micEl.options).some((o) => o.value === voiceMicDeviceId)) {
      micEl.value = voiceMicDeviceId;
    } else {
      micEl.value = '';
    }
  } catch {}
}

function populateVoiceSelects() {
  const langEl = document.getElementById('sel-voice-lang');
  const rateEl = document.getElementById('sel-voice-rate');
  const autoEl = document.getElementById('sel-voice-autosend');
  const aiRefineEl = document.getElementById('sel-voice-ai-refine');
  const engEl = document.getElementById('sel-voice-stt-engine');
  const ttsEl = document.getElementById('sel-voice-tts-voice');

  if (langEl && langEl.value !== voiceLang) langEl.value = voiceLang;
  if (rateEl) {
    const rv = String(voiceRate);
    if (Array.from(rateEl.options).some((o) => o.value === rv)) rateEl.value = rv;
  }
  if (autoEl) autoEl.value = voiceAutoSend ? '1' : '0';
  if (aiRefineEl) aiRefineEl.value = voiceAiRefine ? '1' : '0';
  if (engEl && Array.from(engEl.options).some((o) => o.value === voiceSttEngine)) engEl.value = voiceSttEngine;

  if (ttsEl) {
    const opts = ['<option value="__auto__">✨ Tự động (Giọng AI tiếng Việt tự nhiên)</option>'];
    const serverVoices = Array.isArray(serverVoiceCaps?.tts?.voices) ? serverVoiceCaps.tts.voices : [];
    if (serverVoices.length > 0) {
      for (const sv of serverVoices) {
        opts.push(`<option value="${esc(sv.id)}">${esc(sv.label)}</option>`);
      }
    } else if (serverVoiceCaps?.tts?.available) {
      const provLabel = serverVoiceCaps.tts.recommended || 'Server AI TTS';
      opts.push(`<option value="__server__">☁️ ${esc(provLabel)} (Giọng AI máy chủ)</option>`);
    }
    const voices = VoiceApi.getVoices ? VoiceApi.getVoices(voiceLang) : [];
    for (const v of voices) {
      const tag = v.localService ? 'Local' : 'Cloud';
      opts.push(`<option value="${esc(v.voiceURI || v.name)}">🌐 ${esc(v.name)} (${esc(v.lang)} • ${tag})</option>`);
    }
    ttsEl.innerHTML = opts.join('');
    if (Array.from(ttsEl.options).some((o) => o.value === voiceTtsChoice)) {
      ttsEl.value = voiceTtsChoice;
    } else {
      ttsEl.value = '__auto__';
    }
  }
}

function stopSpeaking() {
  if (VoiceApi.stopSpeaking) VoiceApi.stopSpeaking();
  isSpeaking = false;
  speakingMsgId = null;
  updateVoiceUi();
}

function speakText(rawText, msgId = null, onDone = null) {
  if (!VoiceApi.speak) {
    if (onDone) onDone();
    return;
  }
  const summary = typeof parseAssistantResponse === 'function'
    ? (parseAssistantResponse(rawText).summaryText || String(rawText || '').trim())
    : String(rawText || '').trim();
  const speechClean = VoiceApi.cleanTextForSpeech ? VoiceApi.cleanTextForSpeech(summary) : summary;
  if (!speechClean) {
    if (onDone) onDone();
    return;
  }
  stopSpeaking();
  VoiceApi.speak(speechClean, {
    lang: voiceLang,
    rate: voiceRate,
    voiceURI: voiceTtsChoice,
    preferServerTts: voiceTtsChoice === '__server__' || String(voiceTtsChoice || '').startsWith('__server__:'),
    onStart: () => {
      isSpeaking = true;
      speakingMsgId = msgId;
      updateVoiceUi();
    },
    onEnd: () => {
      isSpeaking = false;
      speakingMsgId = null;
      updateVoiceUi();
      if (onDone) onDone();
    },
    onError: (msg) => {
      if (msg) showToast(`⚠️ ${msg}`);
    }
  });
}

function stopListening({ commit = false } = {}) {
  isListening = false;
  const sess = voiceSession;
  if (!commit) {
    voiceSessionSeq += 1;
    voiceSession = null;
    isTranscribing = false;
    forceSubmitOnFinal = false;
  }
  if (sess) {
    try { sess.stop({ commit }); } catch {}
  }
  renderVoiceMeter(0);
  updateVoiceUi();
}

function syncChatInputHeight() {
  const inp = document.getElementById('chat-input');
  const form = document.getElementById('chat-form');
  const hint = document.getElementById('composer-char-hint');
  const refineBtn = document.getElementById('btn-voice-refine-now');
  const clearBtn = document.getElementById('btn-clear-draft');
  if (!inp) return;
  const maxH = window.innerWidth <= 768 ? 112 : 140;
  inp.style.height = 'auto';
  inp.style.height = `${Math.min(maxH, Math.max(44, inp.scrollHeight))}px`;

  const val = inp.value || '';
  const hasDraft = val.trim().length > 0;
  const lineCount = val ? val.split(/\r?\n/).length : 1;
  const expanded = val.includes('\n') || val.length >= 75 || inp.scrollHeight > 66;
  if (form) form.classList.toggle('is-expanded', expanded);
  if (refineBtn) refineBtn.classList.toggle('hidden', val.trim().length < 4);
  if (clearBtn) clearBtn.classList.toggle('hidden', !hasDraft);
  if (!hasDraft && clearDraftArmed) resetClearDraftConfirm();
  if (hint) {
    if (expanded && val.trim()) {
      hint.textContent = `${lineCount} dòng • ${val.length} ký tự • Shift+Enter xuống dòng`;
      hint.classList.remove('hidden');
    } else {
      hint.textContent = '';
      hint.classList.add('hidden');
    }
  }
}

function joinVoicePrefix(prefix, spoken) {
  const p = String(prefix || '');
  const s = String(spoken || '').trim();
  if (!p.trim()) return s;
  if (!s) return p;
  if (/\r?\n[ \t]*$/.test(p)) return `${p.replace(/[ \t]+$/, '')}${s}`;
  return `${p.trim()} ${s}`;
}

function getRefineContextPayload() {
  let leadAi = null;
  try { leadAi = JSON.parse(document.getElementById('sel-lead-ai')?.value || 'null'); } catch {}
  let proj = null;
  try { proj = JSON.parse(document.getElementById('sel-project')?.value || 'null'); } catch {}
  const projSel = document.getElementById('sel-project');
  const projTitle = proj?.projectId && projSel?.selectedOptions?.[0]?.textContent
    ? projSel.selectedOptions[0].textContent.trim()
    : '';
  return {
    leadAi,
    hostNodeId: String(proj?.hostNodeId || '').trim(),
    projectId: String(proj?.projectId || '').trim(),
    contextHint: projTitle
  };
}

async function runAiVoiceRefine({ prefixText = '', spokenText = '', altTranscript = '', fullDraft = false, timeoutMs = 24000 } = {}) {
  const inp = document.getElementById('chat-input');
  const statusEl = document.getElementById('voice-status-text');
  const sourceText = fullDraft ? String(inp?.value || '').trim() : String(spokenText || '').trim();
  if (!sourceText || !VoiceApi.refineTranscript) return null;

  const myRefineSeq = ++refineSeq;
  const expectedInputValue = inp ? inp.value : '';
  const { leadAi, hostNodeId, projectId, contextHint } = getRefineContextPayload();

  isRefiningVoice = true;
  lastVoiceRefineUndo = null;
  updateVoiceUi();

  try {
    const res = await VoiceApi.refineTranscript(sourceText, {
      lang: voiceLang,
      leadAi,
      hostNodeId,
      projectId,
      contextHint,
      altTranscript,
      timeoutMs
    });
    if (myRefineSeq !== refineSeq) return res;
    isRefiningVoice = false;

    const polishedSegment = String(res?.text || sourceText).trim();
    const nextFullVal = fullDraft ? polishedSegment : joinVoicePrefix(prefixText, polishedSegment);

    if (inp && inp.value === expectedInputValue && nextFullVal) {
      if (nextFullVal !== expectedInputValue) {
        lastVoiceRefineUndo = { raw: expectedInputValue, refined: nextFullVal };
      }
      inp.value = nextFullVal;
      syncChatInputHeight();
      inp.scrollTop = inp.scrollHeight;
      try {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      } catch {}
    }

    if (statusEl) {
      if (res?.usedAi) {
        const projBadge = res?.projectName ? ` theo dự án ${res.projectName}` : '';
        statusEl.textContent = `✨ AI Swarm (${res.provider || 'AI'}) đã chuẩn hóa tiếng Việt${projBadge} — kiểm tra rồi bấm Gửi tin`;
      } else {
        statusEl.textContent = '✅ Đã đưa chữ vào ô chat — hãy kiểm tra rồi bấm Gửi tin';
      }
    }
    updateVoiceUi();
    return res;
  } catch {
    if (myRefineSeq === refineSeq) {
      isRefiningVoice = false;
      updateVoiceUi();
    }
    return null;
  }
}

const VOICE_ICON_MIC = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"></rect><path d="M5 10a7 7 0 0 0 14 0"></path><line x1="12" y1="17" x2="12" y2="21"></line><line x1="8" y1="21" x2="16" y2="21"></line></svg>';
const VOICE_ICON_STOP = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.5"></rect></svg>';
const VOICE_ICON_WAIT = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v4"></path><path d="M12 18v4"></path><path d="M4.93 4.93l2.83 2.83"></path><path d="M16.24 16.24l2.83 2.83"></path><path d="M2 12h4"></path><path d="M18 12h4"></path><path d="M4.93 19.07l2.83-2.83"></path><path d="M16.24 7.76l2.83-2.83"></path></svg>';
const VOICE_ICON_WAVE = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="10" x2="4" y2="14"></line><line x1="9" y1="6" x2="9" y2="18"></line><line x1="14" y1="4" x2="14" y2="20"></line><line x1="19" y1="8" x2="19" y2="16"></line></svg>';
const VOICE_ICON_TRASH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>';
const VOICE_ICON_CHECK = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';

let clearDraftArmed = false;
let clearDraftTimer = null;

function resetClearDraftConfirm() {
  if (clearDraftTimer) {
    clearTimeout(clearDraftTimer);
    clearDraftTimer = null;
  }
  clearDraftArmed = false;
  const clearBtn = document.getElementById('btn-clear-draft');
  if (clearBtn) {
    clearBtn.classList.remove('is-confirming');
    setIconButtonMeta(clearBtn, VOICE_ICON_TRASH, 'Xóa đoạn chữ đang nhập');
  }
}

function setIconButtonMeta(btn, iconHtml, tooltipText, ariaLabel = tooltipText) {
  if (!btn) return;
  if (iconHtml !== null) btn.innerHTML = iconHtml;
  btn.setAttribute('data-tooltip', tooltipText);
  btn.title = tooltipText;
  btn.setAttribute('aria-label', ariaLabel);
}

function startListening({ autoSubmit = false, continuous = false, append = false } = {}) {
  if (!VoiceApi.createSession) {
    showToast('⚠️ Bộ nhận diện giọng nói chưa sẵn sàng.');
    return;
  }
  if (VoiceApi.unlockAudio) VoiceApi.unlockAudio();

  stopSpeaking();
  stopListening({ commit: false });

  const mySeq = ++voiceSessionSeq;
  forceSubmitOnFinal = false;
  lastVoiceRefineUndo = null;
  isRefiningVoice = false;
  const inp = document.getElementById('chat-input');
  const statusEl = document.getElementById('voice-status-text');
  const baseText = append && inp ? inp.value : '';
  let scheduledRetry = false;

  const session = VoiceApi.createSession({
    lang: voiceLang,
    engine: voiceSttEngine,
    autoSubmit,
    continuous,
    baseText,
    deviceId: voiceMicDeviceId,
    projectContext: getRefineContextPayload(),
    onStart: (usedEngine) => {
      if (mySeq !== voiceSessionSeq) return;
      isListening = true;
      isTranscribing = false;
      populateMicDevices();
      if (statusEl) {
        statusEl.textContent = voiceCallActive
          ? `🗣️ Voice Chat (${usedEngine === 'server' ? 'Server AI' : 'Trình duyệt'}): Mời bạn nói...`
          : `🎙️ Đang nghe (${usedEngine === 'server' ? 'Server AI' : 'Trình duyệt'})...`;
      }
      updateVoiceUi();
    },
    onState: (phase, detail) => {
      if (mySeq !== voiceSessionSeq) return;
      isTranscribing = phase === 'transcribing';
      if (phase === 'listening') isListening = true;
      if (phase === 'transcribing' || phase === 'idle') isListening = false;
      if (statusEl && detail) statusEl.textContent = detail;
      updateVoiceUi();
    },
    onInterim: (combined) => {
      if (mySeq !== voiceSessionSeq) return;
      if (inp && combined) {
        inp.value = combined;
        syncChatInputHeight();
        inp.scrollTop = inp.scrollHeight;
      }
      if (statusEl && combined) statusEl.textContent = `🎙️ "${combined.slice(-90)}"`;
    },
    onFinal: async (combined, rawSegment = '', meta = null) => {
      if (mySeq !== voiceSessionSeq) return;
      isListening = false;
      isTranscribing = false;
      if (voiceSession === session) voiceSession = null;
      if (inp && combined) {
        inp.value = combined;
        syncChatInputHeight();
        inp.scrollTop = inp.scrollHeight;
        if (!autoSubmit) {
          try {
            inp.focus();
            inp.setSelectionRange(inp.value.length, inp.value.length);
          } catch {}
          if (statusEl) statusEl.textContent = '✅ Đã chuyển giọng nói vào ô chat — hãy kiểm tra rồi bấm Gửi tin';
        }
      }
      const shouldForceSend = forceSubmitOnFinal && !autoSubmit && String(combined || '').trim();
      forceSubmitOnFinal = false;
      updateVoiceUi();
      if (shouldForceSend) {
        submitChatMessage(combined, { fromVoice: true });
        return;
      }
      const spokenPart = String(rawSegment || combined || '').trim();
      if (voiceAiRefine && !autoSubmit && spokenPart) {
        await runAiVoiceRefine({
          prefixText: baseText,
          spokenText: spokenPart,
          altTranscript: meta?.altTranscript || '',
          fullDraft: false
        });
      }
    },
    onSubmit: async (combined) => {
      if (mySeq !== voiceSessionSeq) return;
      isListening = false;
      isTranscribing = false;
      forceSubmitOnFinal = false;
      if (voiceSession === session) voiceSession = null;
      let text = String(combined || inp?.value || '').trim();
      updateVoiceUi();
      if (text && voiceAiRefine && VoiceApi.refineTranscript) {
        const refRes = await runAiVoiceRefine({ prefixText: '', spokenText: text, fullDraft: true, timeoutMs: 6500 });
        if (mySeq !== voiceSessionSeq) return;
        if (refRes?.text) text = String(refRes.text).trim();
        lastVoiceRefineUndo = null;
        updateVoiceUi();
      }
      if (text) {
        submitChatMessage(text, { fromVoice: true });
      }
    },
    onLevel: (lv) => {
      if (mySeq !== voiceSessionSeq) return;
      renderVoiceMeter(lv);
    },
    onEngineFallback: () => {
      if (mySeq !== voiceSessionSeq) return;
      if (statusEl) statusEl.textContent = '☁️ Tự chuyển sang ghi âm Server AI...';
    },
    onError: (msg, code) => {
      if (mySeq !== voiceSessionSeq) return;
      isListening = false;
      isTranscribing = false;
      forceSubmitOnFinal = false;
      if (voiceSession === session) voiceSession = null;
      if (code === 'insecure-context') {
        showToast(`🔒 ${msg}`);
        return;
      }
      if (code === 'not-allowed' || code === 'needs-stt-engine' || code === 'unsupported' || code === 'no-media' || code === 'silent-mic') {
        if (msg) showToast(`❌ ${msg}`);
        voiceCallActive = false;
        voicePaused = false;
      } else if (code === 'no-speech') {
        if (voiceCallActive && !voicePaused && !isSpeaking && !waitingVoiceJobId && !scheduledRetry) {
          scheduledRetry = true;
          setTimeout(() => {
            if (mySeq === voiceSessionSeq && voiceCallActive && !voicePaused && !isListening && !isSpeaking && !waitingVoiceJobId) {
              startListening({ autoSubmit: true });
            }
          }, 550);
        } else {
          showToast('🎙️ Chưa nghe rõ giọng nói. Hãy nói sát Micro hơn hoặc thử bấm "Thử Micro".');
        }
      } else if (msg) {
        showToast(`⚠️ ${msg}`);
      }
      updateVoiceUi();
    }
  });

  voiceSession = session;
  session.start();
}

function updateVoiceUi() {
  const micBtn = document.getElementById('btn-mic');
  const callBtn = document.getElementById('btn-voice-call');
  const composerCallBtn = document.getElementById('btn-composer-voice-call');
  const ttsBtn = document.getElementById('btn-tts-toggle');
  const bar = document.getElementById('voice-bar');
  const statusEl = document.getElementById('voice-status-text');
  const commitBtn = document.getElementById('btn-voice-commit');
  const bargeBtn = document.getElementById('btn-voice-bargein');
  const undoRefineBtn = document.getElementById('btn-voice-undo-refine');
  const refineNowBtn = document.getElementById('btn-voice-refine-now');
  const pauseBtn = document.getElementById('btn-voice-pause');
  const stopTtsBtn = document.getElementById('btn-voice-stop-tts');
  const supportEl = document.getElementById('voice-support-info');

  if (micBtn) {
    micBtn.classList.toggle('listening', isListening);
    micBtn.classList.toggle('transcribing', isTranscribing && !isListening);
    if (isTranscribing && !isListening) {
      setIconButtonMeta(micBtn, VOICE_ICON_WAIT, 'Đang chuyển giọng nói thành chữ...', 'Đang xử lý giọng nói');
    } else if (isListening) {
      setIconButtonMeta(micBtn, VOICE_ICON_STOP, 'Dừng nói và đưa chữ vào ô chat', 'Dừng nói');
    } else {
      setIconButtonMeta(micBtn, VOICE_ICON_MIC, 'Nói để nhập chữ (Voice-to-Text)', 'Nói để nhập chữ');
    }
  }
  if (callBtn) {
    callBtn.classList.toggle('active', voiceCallActive);
    setMenuItemLabel(
      callBtn,
      '🗣️',
      voiceCallActive ? 'Đang Voice Chat (Bấm tắt)' : 'Hội thoại giọng nói với AI'
    );
  }
  if (composerCallBtn) {
    composerCallBtn.classList.toggle('active', voiceCallActive);
    setIconButtonMeta(
      composerCallBtn,
      voiceCallActive ? VOICE_ICON_STOP : VOICE_ICON_WAVE,
      voiceCallActive ? 'Đang Voice Chat hai chiều (bấm để tắt)' : 'Hội thoại giọng nói hai chiều với AI (Voice Chat)',
      voiceCallActive ? 'Tắt Voice Chat' : 'Bật Voice Chat'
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
  if (commitBtn) {
    commitBtn.classList.toggle('hidden', !isListening);
    setIconButtonMeta(commitBtn, VOICE_ICON_STOP, 'Dừng nói và đưa chữ vào ô chat', 'Dừng nói');
  }
  if (undoRefineBtn) {
    undoRefineBtn.classList.toggle('hidden', !lastVoiceRefineUndo || isListening || isRefiningVoice);
  }
  if (refineNowBtn) {
    refineNowBtn.classList.toggle('is-refining', isRefiningVoice);
    refineNowBtn.disabled = isRefiningVoice || isListening || isTranscribing;
    setIconButtonMeta(
      refineNowBtn,
      isRefiningVoice ? VOICE_ICON_WAIT : '✨',
      isRefiningVoice ? 'AI Swarm đang sửa chính tả tiếng Việt...' : 'Nhờ AI Swarm sửa chính tả & dấu câu tiếng Việt',
      'Sửa chính tả tiếng Việt bằng AI'
    );
  }
  if (bargeBtn) bargeBtn.classList.toggle('hidden', !(isSpeaking && voiceCallActive));
  if (pauseBtn) {
    pauseBtn.classList.toggle('hidden', !voiceCallActive);
    setIconButtonMeta(
      pauseBtn,
      voicePaused ? '▶️' : '⏸️',
      voicePaused ? 'Tiếp tục lắng nghe' : 'Tạm dừng lắng nghe',
      voicePaused ? 'Tiếp tục' : 'Tạm dừng'
    );
  }
  if (stopTtsBtn) {
    stopTtsBtn.classList.toggle('hidden', !isSpeaking);
  }
  if (bar) {
    const showBar = isListening || isTranscribing || isRefiningVoice || Boolean(lastVoiceRefineUndo) || isSpeaking || voiceCallActive || micTestRunning || Boolean(waitingVoiceJobId);
    bar.classList.toggle('hidden', !showBar);
    if (statusEl) {
      if (isSpeaking) statusEl.textContent = '🔊 Trợ lý AI đang đọc câu trả lời...';
      else if (micTestRunning) statusEl.textContent = '🎙️ Đang kiểm tra Micro — hãy thử nói vài từ...';
      else if (isRefiningVoice) statusEl.textContent = '✨ AI Swarm đang biên tập & sửa chính tả tiếng Việt...';
      else if (isTranscribing) statusEl.textContent = '⏳ Đang chuyển giọng nói thành chữ...';
      else if (waitingVoiceJobId) statusEl.textContent = '🧠 Trợ lý AI đang xử lý câu hỏi của bạn...';
      else if (voiceCallActive && voicePaused) statusEl.textContent = '⏸️ Voice Chat đang tạm dừng — bấm Tiếp tục để nói';
      else if (isListening && !statusEl.textContent.startsWith('🎙️ "')) statusEl.textContent = '🎙️ Đang lắng nghe bạn nói...';
      else if (voiceCallActive && !isListening) statusEl.textContent = '🗣️ Voice Chat hai chiều đang bật';
    }
  }
  if (supportEl) {
    const browserStt = VoiceApi.hasSpeechRec ? 'Trình duyệt' : 'Không WebSpeech';
    const srvStt = serverVoiceCaps?.stt?.available
      ? `Server AI (${serverVoiceCaps.stt.recommended})`
      : VoiceApi.hasMediaRec
        ? 'Micro ghi âm (chưa có STT key)'
        : 'Không Micro';
    const ttsTxt = serverVoiceCaps?.tts?.available
      ? `TTS: ${serverVoiceCaps.tts.recommended} + Trình duyệt`
      : hasTts
        ? 'TTS: Trình duyệt'
        : 'TTS: Tắt';
    const langLabel = voiceLang === 'en-US' ? 'EN' : 'VI';
    supportEl.textContent = `STT: ${browserStt} / ${srvStt} • ${ttsTxt} • ${langLabel}`;
  }

  document.querySelectorAll('.msg-speak-btn').forEach((btn) => {
    const active = isSpeaking && btn.dataset.msgId === speakingMsgId;
    btn.classList.toggle('speaking', active);
    btn.textContent = active ? '⏹️ Dừng đọc' : '🔊 Nghe đọc';
  });
}

function updateJumpLatestButton() {
  const stream = document.getElementById('chat-stream');
  const jumpBtn = document.getElementById('btn-jump-latest');
  const dotEl = document.getElementById('jump-unread-dot');
  const lblEl = document.getElementById('jump-latest-label');
  if (!stream || !jumpBtn) return;

  const renderApi = window.TunLinkChatRender;
  const atBottom = renderApi && typeof renderApi.isNearBottom === 'function'
    ? renderApi.isNearBottom(stream, 120)
    : (stream.scrollHeight - stream.scrollTop - stream.clientHeight) <= 120;
  pinnedToLatest = atBottom;

  const messages = chatState?.messages || [];
  const unreadCount = messages.filter((m) => isAiMessageUnread(m)).length;

  const shouldShow = !atBottom || unreadCount > 0;
  jumpBtn.classList.toggle('hidden', !shouldShow);
  jumpBtn.classList.toggle('has-new', unreadCount > 0);
  if (dotEl) dotEl.classList.toggle('hidden', unreadCount === 0);
  if (lblEl) {
    lblEl.textContent = unreadCount > 0
      ? `↓ Tin mới (${unreadCount})`
      : '↓ Tin mới';
  }
}

function markAiMessageRead(msgId, versionKey, el = null) {
  if (!msgId || !versionKey) return;
  if (readAiVersions[msgId] === versionKey) return;

  readAiVersions[msgId] = versionKey;
  readAiInitialized = true;
  saveReadAiVersions();

  const card = el || document.querySelector(`.msg.assistant[data-msg-id="${CSS.escape(msgId)}"]`);
  if (card) {
    const dot = card.querySelector('.unread-ai-dot');
    if (dot) {
      dot.classList.add('fade-out');
      setTimeout(() => dot.remove(), 360);
    }
    card.classList.remove('is-unread');
  }
  updateJumpLatestButton();
}

function scheduleMarkVisibleAiRead(card, delayMs = 650) {
  if (!card || !card.classList.contains('is-unread')) return;
  if (document.visibilityState !== 'visible') return;
  const msgId = card.dataset.msgId;
  const versionKey = card.dataset.verKey;
  if (!msgId || !versionKey) return;
  if (pendingReadTimers.has(msgId)) return;

  const timer = setTimeout(() => {
    pendingReadTimers.delete(msgId);
    if (document.visibilityState !== 'visible') return;
    markAiMessageRead(msgId, versionKey, card);
  }, delayMs);
  pendingReadTimers.set(msgId, timer);
}

function checkScrolledPastUnreadMessages() {
  const stream = document.getElementById('chat-stream');
  if (!stream || document.visibilityState !== 'visible') return;
  const streamRect = stream.getBoundingClientRect();
  stream.querySelectorAll('.msg.assistant.is-unread[data-msg-id]').forEach((card) => {
    const rect = card.getBoundingClientRect();
    // Visible inside chat viewport OR already scrolled past above the bottom edge
    const isVisible = rect.top < streamRect.bottom - 16 && rect.bottom > streamRect.top + 16;
    const scrolledPast = rect.bottom <= streamRect.bottom;
    if (isVisible || scrolledPast) {
      scheduleMarkVisibleAiRead(card, scrolledPast && !isVisible ? 150 : 650);
    }
  });
}

function observeUnreadAiMessages() {
  const stream = document.getElementById('chat-stream');
  if (!stream) return;

  if (unreadObserver) {
    try { unreadObserver.disconnect(); } catch {}
    unreadObserver = null;
  }

  const unreadEls = stream.querySelectorAll('.msg.assistant.is-unread[data-msg-id]');
  if (unreadEls.length === 0) return;

  if (typeof IntersectionObserver === 'function') {
    unreadObserver = new IntersectionObserver((entries) => {
      if (document.visibilityState !== 'visible') return;
      for (const entry of entries) {
        if (entry.isIntersecting) {
          scheduleMarkVisibleAiRead(entry.target, 650);
        }
      }
    }, { root: stream, threshold: 0.25 });

    unreadEls.forEach((el) => unreadObserver.observe(el));
  }
  checkScrolledPastUnreadMessages();
}

function scrollToLatest(smooth = false) {
  const stream = document.getElementById('chat-stream');
  if (!stream) return;
  pinnedToLatest = true;
  requestAnimationFrame(() => {
    const targetTop = stream.scrollHeight;
    if (smooth && typeof stream.scrollTo === 'function') {
      stream.scrollTo({ top: targetTop, behavior: 'smooth' });
    } else {
      stream.scrollTop = targetTop;
    }
    setTimeout(() => {
      updateJumpLatestButton();
      checkScrolledPastUnreadMessages();
    }, smooth ? 320 : 60);
  });
}

function initScrollWatcher() {
  const stream = document.getElementById('chat-stream');
  if (!stream) return;
  stream.addEventListener('scroll', () => {
    updateJumpLatestButton();
    checkScrolledPastUnreadMessages();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkScrolledPastUnreadMessages();
    }
  });
  window.addEventListener('focus', () => {
    checkScrolledPastUnreadMessages();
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
  initScrollWatcher();

  if (hasTts && typeof window.speechSynthesis.onvoiceschanged !== 'undefined') {
    window.speechSynthesis.onvoiceschanged = () => updateVoiceUi();
  }

  try {
    const res = await fetch('/api/chat/session');
    const sess = await res.json().catch(() => null);
    if (!res.ok || !sess || typeof sess !== 'object') {
      showToast(`Lỗi kết nối máy chủ (HTTP ${res.status}).`);
      return;
    }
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

let chatFetchInFlight = null;

function scheduleChatPoll() {
  clearTimeout(pollTimer);
  pollTimer = null;
  if (document.hidden) return;
  if (document.getElementById('chat-view')?.classList.contains('hidden')) return;
  const activeJobs = Number(chatState?.liveMatrix?.activeCount) || (getActiveConversationJob() ? 1 : 0);
  const hasActiveDl = Array.isArray(chatState?.activeDownloads) && chatState.activeDownloads.some((d) => d.status === 'downloading');
  const delay = (activeJobs > 0 || hasActiveDl) ? 600 : 3500;
  pollTimer = setTimeout(() => {
    fetchChatState();
  }, delay);
}

function showChatView() {
  document.getElementById('login-view').classList.add('hidden');
  document.getElementById('chat-view').classList.remove('hidden');
  if (!isLocalClient) {
    document.getElementById('btn-logout')?.classList.remove('hidden');
    document.getElementById('btn-local-autoconfig')?.classList.add('is-remote-locked');
    document.getElementById('btn-menu-local-autoconfig')?.classList.add('is-remote-locked');
  } else {
    document.getElementById('btn-local-autoconfig')?.classList.remove('is-remote-locked');
    document.getElementById('btn-menu-local-autoconfig')?.classList.remove('is-remote-locked');
  }
  fetchChatState();
  try {
    const params = new URLSearchParams(window.location.search);
    const openSkillsTab = params.get('openSkills');
    const skillAction = params.get('action');
    const handoff = parseStudioHandoffFromUrlOrStorage();
    if (handoff) {
      pendingStudioHandoff = handoff;
      studioHandoffApplied = false;
      renderStudioHandoffBar();
    }
    if (params.get('autoconfig') === '1') {
      const cleanUrl = window.location.pathname + window.location.hash;
      window.history.replaceState({}, '', cleanUrl);
      if (isLocalClient) {
        setTimeout(() => openLocalAutoConfigModal(), 120);
      } else {
        showToast('🔒 Tự động cài đặt TunLink chỉ chạy trực tiếp trên máy local (localhost).');
      }
    } else if (openSkillsTab) {
      const cleanUrl = window.location.pathname + window.location.hash;
      window.history.replaceState({}, '', cleanUrl);
      const validTab = ['skills', 'rules', 'harness', 'matrix', 'templates', 'discover'].includes(openSkillsTab)
        ? openSkillsTab
        : 'skills';
      setTimeout(async () => {
        openSkillsRulesModal(validTab);
        if (skillAction === 'update') {
          await checkAllLocalSkillUpdates(document.getElementById('btn-sr-check-updates'));
        }
      }, 150);
    }
  } catch {}
}

async function fetchChatState({ force = false, seq = profileSwitchSeq, expectedProfile = null, _retrying = false } = {}) {
  if (!force && chatFetchInFlight) return chatFetchInFlight;
  if (force && chatFetchAbortCtrl) {
    try { chatFetchAbortCtrl.abort(); } catch {}
    chatFetchAbortCtrl = null;
    chatFetchInFlight = null;
  }
  const reqSeq = seq;
  const activeProf = String(expectedProfile || getActiveChatMemoryProfile() || 'default').trim().toLowerCase() || 'default';
  const requestedConvId = activeConversationId || '';
  const stateCtrl = new AbortController();
  chatFetchAbortCtrl = stateCtrl;
  const runPromise = (async () => {
    try {
      const params = new URLSearchParams();
      if (requestedConvId) params.set('conversationId', requestedConvId);
      else if (forceEmptyNewConv) params.set('conversationId', '__new__');
      params.set('profile', activeProf);
      const qs = `?${params.toString()}`;
      const stateTimer = setTimeout(() => stateCtrl.abort(), 12000);
      let res;
      try {
        res = await fetch(`/api/chat/state${qs}`, {
          cache: 'no-store',
          signal: stateCtrl.signal,
          headers: getChatProfileHeaders(activeProf)
        });
      } finally {
        clearTimeout(stateTimer);
      }
      if (reqSeq !== profileSwitchSeq || activeProf !== String(getActiveChatMemoryProfile() || 'default').trim().toLowerCase()) {
        return;
      }
      if (res.status === 401) {
        const errData = await res.clone().json().catch(() => null);
        if (errData?.code === 'PROFILE_LOCKED') {
          const targetSlug = String(errData.profile || activeProf).trim().toLowerCase();
          showToast(`🔒 Profile "${targetSlug}" đang khóa mật khẩu.`);
          const pw = window.prompt(`Profile "${targetSlug}" đang khóa mật khẩu. Nhập mật khẩu để mở khóa:`);
          if (pw) {
            const clientId = window.TunLinkProfileSession?.getClientId?.() || '';
            const uRes = await fetch(`/api/memory/profiles/${encodeURIComponent(targetSlug)}/unlock`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(clientId ? { 'X-TunLink-Client-Id': clientId } : {})
              },
              body: JSON.stringify({ password: pw, clientId })
            });
            const uData = await safeReadJson(uRes);
            if (uRes.ok && uData?.ok && uData.token) {
              if (window.TunLinkProfileSession?.setSession) {
                window.TunLinkProfileSession.setSession({
                  swarmKey: chatProfilesState?.activeSwarmId || 'local',
                  profile: targetSlug,
                  token: uData.token,
                  isLocked: true,
                  expiresAt: uData.expiresAt || 0,
                  silent: true
                });
              } else {
                try { sessionStorage.setItem(`tunlink_profile_token:${targetSlug}`, uData.token); } catch {}
              }
              if (chatFetchInFlight === runPromise) chatFetchInFlight = null;
              return fetchChatState({ force: true, seq: reqSeq, expectedProfile: targetSlug });
            }
            showToast(`❌ ${uData?.error || 'Mật khẩu không đúng.'}`);
          }
          return;
        }
        clearTimeout(pollTimer);
        pollTimer = null;
        document.getElementById('chat-view').classList.add('hidden');
        document.getElementById('login-view').classList.remove('hidden');
        return;
      }
      if (!res.ok) return;
      const incoming = await res.json().catch(() => null);
      if (!incoming || typeof incoming !== 'object') return;
      if (reqSeq !== profileSwitchSeq || activeProf !== String(getActiveChatMemoryProfile() || 'default').trim().toLowerCase()) {
        return;
      }
      if (optimisticPendingTurn && optimisticPendingTurn.convId === (activeConversationId || incoming?.activeConversationId)) {
        const alreadyInServer = (incoming.messages || []).some((m) => m.role === 'user' && m.text === optimisticPendingTurn.userMsg.text && Math.abs(new Date(m.createdAt).getTime() - optimisticPendingTurn.createdAt) < 15000);
        if (alreadyInServer) {
          const matchedJob = optimisticPendingTurn.jobId
            ? (incoming.jobs || []).find((j) => j && j.id === optimisticPendingTurn.jobId)
            : (incoming.jobs || []).find((j) => j && (j.conversationId || 'conv-default') === optimisticPendingTurn.convId && TERMINAL_JOB_STATUSES.has(String(j.status || '')));
          if (matchedJob && (matchedJob.finishedAt || TERMINAL_JOB_STATUSES.has(String(matchedJob.status || '')))) {
            optimisticPendingTurn = null;
          }
        } else if (Array.isArray(incoming.messages)) {
          incoming.messages = [...incoming.messages, optimisticPendingTurn.userMsg, optimisticPendingTurn.assistantMsg];
        }
      }
      chatState = incoming;
      const prevConvId = requestedConvId;
      syncActiveConversationWithState(incoming.activeConversationId || '');
      const hasConvs = Array.isArray(incoming.conversations) && incoming.conversations.length > 0;
      if ((!hasConvs || !activeConversationId) && !optimisticPendingTurn) {
        chatState.messages = [];
        forceEmptyNewConv = true;
      } else if (activeConversationId) {
        forceEmptyNewConv = false;
      }
      syncConversationUrlForProfile(activeConversationId);
      if (!_retrying && activeConversationId && activeConversationId !== prevConvId && activeConversationId !== (incoming.activeConversationId || '')) {
        if (chatFetchInFlight === runPromise) chatFetchInFlight = null;
        return fetchChatState({ force: true, seq: reqSeq, expectedProfile: activeProf, _retrying: true });
      }
      renderState();
    } catch (err) {
      if (err?.name === 'AbortError') return;
    } finally {
      if (chatFetchAbortCtrl === stateCtrl) chatFetchAbortCtrl = null;
      if (chatFetchInFlight === runPromise) {
        chatFetchInFlight = null;
        scheduleChatPoll();
      }
    }
  })();
  chatFetchInFlight = runPromise;
  return runPromise;
}

function formatDlBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function renderDownloadProgressCards(downloads = []) {
  const list = Array.isArray(downloads) ? downloads.filter(Boolean) : [];
  if (list.length === 0) return '';
  return `<div class="dl-progress-list">${list.map((d) => {
    const isErr = d.status === 'error';
    const isDone = d.status === 'done';
    const hasPct = typeof d.percent === 'number' && Number.isFinite(d.percent);
    const pctVal = isDone ? 100 : (hasPct ? Math.min(100, Math.max(0, Math.round(d.percent))) : null);
    const icon = isErr ? '❌' : (isDone ? '✅' : (d.kind === 'ollama-pull' ? '📦' : (d.kind === 'model-transfer' ? '⚡' : '⬇️')));
    const pctBadge = isErr ? 'Lỗi' : (pctVal !== null ? `${pctVal}%` : 'Đang tải...');
    const fillClass = isErr ? 'dl-progress-fill is-error' : (isDone ? 'dl-progress-fill is-done' : (pctVal === null ? 'dl-progress-fill indeterminate' : 'dl-progress-fill'));
    const fillWidth = pctVal !== null ? `${pctVal}%` : '38%';
    const speedPart = !isDone && !isErr && d.speedBytesPerSec > 0 ? `${formatDlBytes(d.speedBytesPerSec)}/s` : (d.speedText || '');
    const metaText = [d.detail, speedPart].filter(Boolean).join(' • ');
    return `
      <div class="dl-progress-card status-${esc(d.status || 'downloading')}">
        <div class="dl-progress-head">
          <div class="dl-progress-title">${icon} <span>${esc(d.label || 'Đang tải xuống')}</span>${d.nodeName ? `<span class="dl-progress-node">${esc(d.nodeName)}</span>` : ''}</div>
          <span class="dl-progress-pct">${esc(pctBadge)}</span>
        </div>
        <div class="dl-progress-track"><div class="${fillClass}" style="width:${fillWidth}"></div></div>
        ${metaText ? `<div class="dl-progress-meta">${esc(metaText)}</div>` : ''}
      </div>`;
  }).join('')}</div>`;
}

function renderLiveDownloadsBar() {
  const bar = document.getElementById('chat-live-downloads-bar');
  if (!bar) return;
  const active = Array.isArray(chatState?.activeDownloads) ? chatState.activeDownloads : [];
  if (active.length === 0) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML = `
    <div class="dl-bar-head">⬇️ <strong>Tiến trình tải xuống trực tiếp (${active.length})</strong></div>
    ${renderDownloadProgressCards(active)}
  `;
}

function renderState() {
  if (!chatState) return;
  const roster = chatState.roster || [];
  const aiCount = roster.reduce((acc, r) => acc + r.models.length + r.clis.length, 0);
  const androidCount = roster.filter((r) => r.deviceType === 'mobile' || r.platform === 'android').length;
  const pcCount = roster.length - androidCount;
  const hdrSubEl = document.getElementById('hdr-sub');
  if (hdrSubEl) {
    const src = chatState?.chatSource;
    const syncTag = src?.mode === 'host-proxy'
      ? ` • 🔗 Đồng bộ Host: ${src.hostNodeName || src.hostNodeId}`
      : (src?.mode === 'local-fallback' ? ` • ⚠️ Host offline (Local)` : '');
    hdrSubEl.textContent = `${pcCount} máy tính${androidCount ? ` và ${androidCount} điện thoại Android` : ''} trực tuyến • ${aiCount} mô hình AI sẵn sàng${syncTag}`;
  }

  renderContextControls(chatState.contextConfig);
  renderChatContextMeter(chatState.contextUsage);
  renderLatestUpdates(chatState.latestUpdates || []);
  renderRosterControls(roster, chatState.leadAi);
  renderWorkspaceTree(roster, chatState.conversations || []);
  renderMessages(chatState.messages || [], chatState.jobs || []);
  renderLiveDownloadsBar();
  syncComposerRunState();
  renderChatMatrix(chatState.liveMatrix);
  renderDailyTasksModule(chatState.dailyTasks);
  renderDockAuxModules(chatState);
  renderChatNasFolderBar(chatState.nasDrops);
  syncProjectAllianceBar();
  checkVoiceReplyCompletion(chatState.messages || [], chatState.jobs || []);
  applyPendingStudioHandoff();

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

function formatCompactTokens(n) {
  const num = Number(n) || 0;
  if (num >= 1000000) return `${(num / 1000000).toFixed(num % 1000000 === 0 ? 0 : 1)}M`;
  if (num >= 1000) return `${Math.round(num / 100) / 10}K`.replace(/\.0K$/, 'K');
  return String(num);
}

let lastCtxUsageData = null;

function renderChatContextMeter(usage) {
  const wrap = document.getElementById('chat-ctx-wrap');
  const btn = document.getElementById('btn-chat-ctx-gauge');
  const ring = document.getElementById('chat-ctx-ring-fg');
  const label = document.getElementById('chat-ctx-label');
  if (!wrap || !btn || !ring || !label) return;
  if (!usage || typeof usage !== 'object') return;
  lastCtxUsageData = usage;

  const remPct = Math.max(0, Math.min(100, Number(usage.remainingPct ?? 100)));
  const usedPct = Math.max(0, Math.min(100, Number(usage.usedPct ?? 0)));
  const maxTok = Number(usage.maxTokens) || 0;
  const usedTok = Number(usage.usedTokens) || 0;
  const remTok = Number(usage.remainingTokens) || 0;
  const status = usage.status || (usedPct >= 85 ? 'critical' : (usedPct >= 65 ? 'warn' : 'ok'));

  const circ = 2 * Math.PI * 7.5; // ~47.12
  const dashOffset = circ * (1 - remPct / 100);
  ring.style.strokeDasharray = `${circ.toFixed(2)}`;
  ring.style.strokeDashoffset = `${dashOffset.toFixed(2)}`;

  btn.classList.remove('is-ok', 'is-warn', 'is-crit');
  btn.classList.add(status === 'critical' ? 'is-crit' : (status === 'warn' ? 'is-warn' : 'is-ok'));
  const remInt = Math.round(remPct);
  label.innerHTML = `<span class="ctx-lbl-prefix">Còn </span>${remInt}%`;
  btn.title = `Ngữ cảnh Swarm còn ${remPct}% (${formatCompactTokens(remTok)} / ${formatCompactTokens(maxTok)} token)`;

  const popPct = document.getElementById('chat-ctx-pop-pct');
  const popModel = document.getElementById('chat-ctx-pop-model');
  const popFill = document.getElementById('chat-ctx-pop-fill');
  const popUsed = document.getElementById('chat-ctx-pop-used');
  const popRem = document.getElementById('chat-ctx-pop-rem');
  const popBk = document.getElementById('chat-ctx-pop-breakdown');

  if (popPct) {
    popPct.textContent = `Còn ${remPct}%`;
    popPct.style.color = status === 'critical' ? '#f87171' : (status === 'warn' ? '#fbbf24' : '#34d399');
  }
  if (popModel) {
    const modelStr = [usage.nodeName, usage.model || usage.engine].filter(Boolean).join(' • ') || 'Auto';
    popModel.textContent = `${modelStr} (${formatCompactTokens(maxTok)} ctx)`;
  }
  if (popFill) {
    popFill.style.width = `${Math.max(2, usedPct)}%`;
    popFill.classList.remove('is-warn', 'is-crit');
    if (status === 'critical') popFill.classList.add('is-crit');
    else if (status === 'warn') popFill.classList.add('is-warn');
  }
  if (popUsed) popUsed.textContent = `${formatCompactTokens(usedTok)} (${usedPct}%)`;
  if (popRem) popRem.textContent = `${formatCompactTokens(remTok)} / ${formatCompactTokens(maxTok)}`;
  if (popBk) {
    const bd = usage.breakdown || {};
    popBk.innerHTML = [
      `<span>• Tin nhắn nhớ: <strong>${Number(usage.activeMessageCount) || 0}</strong> / ${Number(usage.historyWindow) || 16} lượt (${formatCompactTokens(bd.historyTokens || 0)} tok)</span>`,
      `<span>• Hệ thống &amp; Dự án: ${formatCompactTokens(bd.systemTokens || 0)} tok</span>`,
      bd.mediaTokens ? `<span>• Ảnh / Video frame: ${formatCompactTokens(bd.mediaTokens)} tok</span>` : ''
    ].filter(Boolean).join('');
  }
}

async function clearChatContextNow() {
  const clearBtn = document.getElementById('btn-clear-context');
  const popBtn = document.getElementById('btn-pop-clear-ctx');
  if (clearBtn) clearBtn.disabled = true;
  if (popBtn) popBtn.disabled = true;
  try {
    const activeProf = getActiveChatMemoryProfile();
    const res = await fetch('/api/chat/context/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({ conversationId: activeConversationId || '', profileSlug: activeProf })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
      showToast(`❌ ${data?.error || 'Không xóa được ngữ cảnh AI.'}`);
      return;
    }
    if (data.contextUsage) renderChatContextMeter(data.contextUsage);
    document.getElementById('chat-ctx-popover')?.classList.add('hidden');
    lastMsgFingerprint = '';
    showToast('🧹 Đã xóa ngữ cảnh AI — bộ nhớ mới sẵn sàng (100%)');
    await fetchChatState();
  } catch (err) {
    showToast(`❌ Lỗi mạng: ${err?.message || 'Không xác định'}`);
  } finally {
    if (clearBtn) clearBtn.disabled = false;
    if (popBtn) popBtn.disabled = false;
  }
}

document.getElementById('btn-chat-ctx-gauge')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const pop = document.getElementById('chat-ctx-popover');
  if (!pop) return;
  pop.classList.toggle('hidden');
  if (lastCtxUsageData) renderChatContextMeter(lastCtxUsageData);
});
document.getElementById('btn-clear-context')?.addEventListener('click', () => clearChatContextNow());
document.getElementById('btn-pop-clear-ctx')?.addEventListener('click', () => clearChatContextNow());
document.getElementById('btn-pop-open-ctx-modal')?.addEventListener('click', () => {
  document.getElementById('chat-ctx-popover')?.classList.add('hidden');
  document.getElementById('ctx-badge')?.click();
});
document.addEventListener('click', (e) => {
  const wrap = document.getElementById('chat-ctx-wrap');
  const pop = document.getElementById('chat-ctx-popover');
  if (pop && wrap && !wrap.contains(e.target)) {
    pop.classList.add('hidden');
  }
});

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
    const presets = ['0', '4096', '8192', '16384', '32768', '65536', '131072', '262144', '524288', '1048576'];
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
    const mobUpdText = document.getElementById('mob-sheet-updates-text');
    if (mobUpdText) mobUpdText.textContent = 'Chưa có cập nhật mới';
    document.getElementById('mob-more-dot')?.classList.add('hidden');
    return;
  }

  const top = updates[0];
  const isTopWarn = ['warning', 'partial', 'partial_failure', 'completed_with_errors'].includes(top.status);
  const pillCls = (top.status === 'error' || top.status === 'failed') ? 'pill-err' : (isTopWarn ? 'pill-warn' : (top.status === 'running' || top.status === 'planning' ? 'pill-run' : 'pill-done'));
  const stIcon = (top.status === 'error' || top.status === 'failed') ? '❌' : (isTopWarn ? '⚠️' : (top.status === 'running' || top.status === 'planning' ? '⏳' : '🆕'));
  mainEl.innerHTML = `
    <span class="pill ${pillCls}">${stIcon} Cập nhật lúc ${esc(formatTime(top.at) || 'mới nhất')}</span>
    <span class="latest-text"><strong>${esc(top.actor)}:</strong> ${esc(top.summary)}</span>
  `;
  const mobUpdText = document.getElementById('mob-sheet-updates-text');
  if (mobUpdText) mobUpdText.textContent = `${top.actor || 'Swarm'}: ${top.summary || ''}`;
  document.getElementById('mob-more-dot')?.classList.toggle('hidden', top.status !== 'running' && top.status !== 'planning');

  listEl.innerHTML = updates.slice(0, 6).map((u) => {
    const isWarn = ['warning', 'partial', 'partial_failure', 'completed_with_errors'].includes(u.status);
    const ic = (u.status === 'error' || u.status === 'failed') ? '❌' : (isWarn ? '⚠️' : (u.status === 'running' || u.status === 'planning' ? '⏳' : (u.kind === 'swarm' ? '🔀' : (u.kind === 'worklog' ? '📋' : '💬'))));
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
  const isFinished = TERMINAL_JOB_STATUSES.has(status) || Boolean(job?.finishedAt);
  if (!isFinished) return;

  const msgKey = `${lastAssistant.id}:${lastAssistant.updatedAt || lastAssistant.createdAt}:${status}`;
  if (waitingVoiceJobId && lastAssistant.jobId === waitingVoiceJobId) {
    waitingVoiceJobId = null;
    lastSpokenMessageKey = msgKey;
    updateVoiceUi();
    if (autoSpeakReplies || voiceCallActive) {
      speakText(lastAssistant.text, lastAssistant.id, () => {
        if (voiceCallActive && !voicePaused && !isListening) {
          setTimeout(() => {
            if (voiceCallActive && !voicePaused && !isListening && !isSpeaking && !waitingVoiceJobId) {
              startListening({ autoSubmit: true });
            }
          }, 420);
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

// Left Menu Drawer & Collapse controls (Desktop + Mobile)
document.getElementById('btn-open-menu')?.addEventListener('click', openMobileMenu);
document.getElementById('btn-close-menu')?.addEventListener('click', () => {
  if (window.innerWidth > 860) {
    document.getElementById('chat-view')?.classList.add('left-collapsed');
    localStorage.setItem('tunlink_chat_left_collapsed', '1');
  }
  closeMobileMenu();
});
document.getElementById('menu-backdrop')?.addEventListener('click', closeMobileMenu);

// Reliable internal navigation (/ , /download, /?tab=..., /chat, /products) across browsers, webviews & PWA shells
document.addEventListener('click', (e) => {
  const navAnchor = e.target?.closest?.('a[href="/"], a[href^="/?"], a[href="/download"], a[href^="/download"], a[href^="/chat"], a[href="/products"], a[href^="/products/"], #btn-menu-products, a[href="/help"], #btn-menu-help');
  if (!navAnchor) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  if (navAnchor.getAttribute('target') === '_blank' || navAnchor.hasAttribute('download')) return;
  let href = navAnchor.getAttribute('href') || '/';
  if (href === '/products' || href.startsWith('/products/') || href === '/help') {
    const slotMatch = String(window.location.pathname || '').match(/^\/(\d+)\//);
    if (slotMatch) href = `/${slotMatch[1]}${href}`;
  }
  e.preventDefault();
  e.stopPropagation();
  closeMobileMenu();
  window.location.assign(href);
}, true);

// Reliable submit-button activation across desktop browsers, mobile webviews & PWA shells
document.addEventListener('click', (e) => {
  const submitBtn = e.target?.closest?.('button[type="submit"], input[type="submit"]');
  if (!submitBtn || submitBtn.disabled) return;
  const form = submitBtn.form || submitBtn.closest('form');
  if (!form) return;
  e.preventDefault();
  if (typeof form.requestSubmit === 'function') {
    form.requestSubmit(submitBtn);
  } else {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (openConvMenuId) closeConvActionMenu();
  if (inlineRenamingConvId) cancelInlineRenameConversation();
  const lacModal = document.getElementById('local-autoconfig-modal');
  const srModal = document.getElementById('skills-rules-modal');
  const projModal = document.getElementById('project-browser-modal');
  const dtModal = document.getElementById('daily-task-modal');
  const modModal = document.getElementById('chat-mod-picker-modal');
  const moveModal = document.getElementById('conv-move-modal');
  if (lacModal && !lacModal.classList.contains('hidden')) closeLocalAutoConfigModal();
  if (srModal && !srModal.classList.contains('hidden')) closeSkillsRulesModal();
  if (projModal && !projModal.classList.contains('hidden')) closeProjectBrowserModal();
  if (dtModal && !dtModal.classList.contains('hidden')) closeDailyTaskModal();
  if (modModal && !modModal.classList.contains('hidden')) closeModulePickerModal();
  if (moveModal && !moveModal.classList.contains('hidden')) closeMoveConversationModal();
  const cfgDrawer = document.getElementById('config-drawer');
  if (cfgDrawer && !cfgDrawer.classList.contains('hidden')) {
    cfgDrawer.classList.add('hidden');
    document.getElementById('btn-toggle-cfg')?.classList.remove('active-item');
  }
  const matDrawer = document.getElementById('chat-matrix-drawer');
  if (matDrawer && !matDrawer.classList.contains('hidden')) {
    setChatMatrixDrawerOpen(false);
  }
  if (codeReviewState.open) closeCodeReviewPanel();
  if (
    document.getElementById('chat-menu-aside')?.classList.contains('open') ||
    document.getElementById('chat-workspace-aside')?.classList.contains('mobile-open') ||
    document.getElementById('chat-right-dock')?.classList.contains('mobile-open')
  ) {
    closeMobileMenu();
  }
  closeMobileToolsSheet();
  setMobileComposerExtrasOpen(false);
}, true);

const MATRIX_DRAWER_PREF_KEY = 'tunlink_chat_matrix_drawer_pref_v1';
let chatMatrixDrawerPref = (() => {
  try { return localStorage.getItem(MATRIX_DRAWER_PREF_KEY) || 'collapsed'; } catch { return 'collapsed'; }
})();
let chatMatrixRecentFlowsOpen = false;

function shortMatrixModel(model) {
  const raw = String(model || '').trim();
  if (!raw) return '';
  const cleaned = raw.replace(/^hf\.co\/[^/]+\//i, '').replace(/^https?:\/\/[^/]+\//i, '');
  return cleaned.length > 34 ? `${cleaned.slice(0, 31)}…` : cleaned;
}

function formatMatrixDuration(ms) {
  const val = Math.max(0, Number(ms) || 0);
  if (val >= 60000) {
    const totalSec = Math.floor(val / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${min}:${String(sec).padStart(2, '0')}`;
  }
  return `${(val / 1000).toFixed(1)}s`;
}

function buildActiveMatrixView(mat) {
  const now = Date.now();
  const flows = Array.isArray(mat?.flows) ? mat.flows : [];
  const runningFlows = flows.filter((f) => f && f.status === 'running');
  const recentFinishedFlows = flows.filter((f) => f && f.status !== 'running').slice(0, 4);
  const activeJobs = Array.isArray(mat?.activeJobs) ? mat.activeJobs : [];

  const running = [];
  const errored = [];
  const ready = [];

  for (const n of (mat?.nodes || [])) {
    if (!n || n.online === false || n.state === 'offline') continue;

    const nodeRunningFlows = runningFlows.filter((f) => f.fromNodeId === n.nodeId || f.toNodeId === n.nodeId);
    const nodeRunningSubtasks = [];
    const nodeLeadJobs = [];
    for (const j of activeJobs) {
      if (!j) continue;
      if (j.leadNodeId && j.leadNodeId === n.nodeId) nodeLeadJobs.push(j);
      for (const st of (j.subtasks || [])) {
        if (st && st.status === 'running' && st.nodeId === n.nodeId) {
          nodeRunningSubtasks.push({ ...st, parentPrompt: j.prompt || '' });
        }
      }
    }

    const isRunning = n.state === 'running' || Boolean(n.busy) || nodeRunningFlows.length > 0 || nodeRunningSubtasks.length > 0;
    const isError = !isRunning && n.state === 'error';
    const isVirtual = n.deviceType === 'cloud' || n.deviceType === 'world';

    // Hide idle virtual nodes (External API Cloud / World API) unless actively running or errored
    if (isVirtual && !isRunning && !isError) continue;

    const primaryFlow = nodeRunningFlows[0] || null;
    const primarySub = nodeRunningSubtasks[0] || null;
    const primaryJob = nodeLeadJobs[0] || null;

    if (isRunning) {
      const taskTitle = String(
        primarySub?.title ||
        primaryJob?.prompt ||
        primaryFlow?.actionLabel ||
        n.actionLabel ||
        'Đang xử lý tác vụ AI'
      ).trim();

      const metaParts = [];
      if (primaryFlow && primaryFlow.fromNodeName && primaryFlow.toNodeName && primaryFlow.fromNodeId !== primaryFlow.toNodeId) {
        metaParts.push(`${primaryFlow.fromNodeName} → ${primaryFlow.toNodeName}`);
      }
      const rawDetail = String(primaryFlow?.detail || n.detail || '').trim();
      if (rawDetail && rawDetail !== taskTitle) metaParts.push(rawDetail);
      const taskDetail = metaParts.join(' • ');

      const model = String(
        primaryFlow?.model ||
        primarySub?.model ||
        primaryJob?.leadModel ||
        n.activeModel ||
        n.activeEngine ||
        'AI'
      ).trim();

      let durationMs = 0;
      for (const f of nodeRunningFlows) {
        const d = Number(f.liveDurationMs || f.durationMs || 0);
        if (d > durationMs) durationMs = d;
      }
      if (!durationMs && primaryJob?.createdAt) {
        const started = new Date(primaryJob.createdAt).getTime();
        if (Number.isFinite(started)) durationMs = Math.max(0, now - started);
      }
      if (!durationMs && n.updatedAt) {
        const updated = new Date(n.updatedAt).getTime();
        if (Number.isFinite(updated)) durationMs = Math.max(0, now - updated);
      }

      running.push({
        nodeId: n.nodeId,
        nodeName: n.nodeName || n.nodeId,
        icon: n.icon || '💻',
        isSelf: Boolean(n.isSelf),
        engine: primaryFlow?.engine || primarySub?.engine || n.activeEngine || 'ai',
        taskTitle,
        taskDetail,
        subtaskCount: nodeRunningSubtasks.length,
        flowCount: nodeRunningFlows.length,
        model,
        modelShort: shortMatrixModel(model),
        durationMs,
        state: 'running'
      });
    } else if (isError) {
      const errTask = String(n.actionLabel || n.detail || 'Gặp lỗi khi xử lý').trim();
      const model = String(n.activeModel || n.activeEngine || '').trim();
      errored.push({
        nodeId: n.nodeId,
        nodeName: n.nodeName || n.nodeId,
        icon: n.icon || '💻',
        isSelf: Boolean(n.isSelf),
        engine: n.activeEngine || 'error',
        taskTitle: errTask,
        taskDetail: String(n.detail || '').trim(),
        subtaskCount: 0,
        flowCount: 0,
        model,
        modelShort: shortMatrixModel(model),
        durationMs: 0,
        state: 'error'
      });
    } else {
      const model = String(n.activeModel || '').trim();
      ready.push({
        nodeId: n.nodeId,
        nodeName: n.nodeName || n.nodeId,
        icon: n.icon || '💻',
        isSelf: Boolean(n.isSelf),
        engine: n.activeEngine || 'idle',
        model,
        modelShort: shortMatrixModel(model),
        vramGb: Number(n.vramGb || 0)
      });
    }
  }

  return { running, errored, ready, runningFlows, recentFinishedFlows };
}

function updateChatMatrixMiniStrip(view) {
  const drawer = document.getElementById('chat-matrix-drawer');
  const miniStrip = document.getElementById('chat-matrix-mini-strip');
  const miniText = document.getElementById('chat-matrix-mini-text');
  const menuBadge = document.getElementById('matrix-menu-badge');
  const running = view?.running || [];

  if (menuBadge) {
    menuBadge.textContent = String(running.length);
    menuBadge.classList.toggle('hidden', running.length === 0);
  }
  if (!miniStrip) return;

  const isCollapsed = !drawer || drawer.classList.contains('hidden');
  if (isCollapsed && running.length > 0) {
    const preview = running.slice(0, 2).map((r) => `${r.nodeName} (${r.taskTitle})`).join(' • ');
    const extra = running.length > 2 ? ` +${running.length - 2}` : '';
    if (miniText) miniText.textContent = `⚡ ${running.length} máy đang chạy: ${preview}${extra}`;
    miniStrip.classList.remove('hidden');
  } else {
    miniStrip.classList.add('hidden');
  }
}

function setChatMatrixDrawerOpen(open, { persist = true } = {}) {
  const drawer = document.getElementById('chat-matrix-drawer');
  const isOpen = Boolean(open);
  chatMatrixDrawerPref = isOpen ? 'open' : 'collapsed';
  if (persist) {
    try { localStorage.setItem(MATRIX_DRAWER_PREF_KEY, chatMatrixDrawerPref); } catch {}
  }
  drawer?.classList.toggle('hidden', !isOpen);
  document.getElementById('btn-toggle-matrix')?.classList.toggle('active-item', isOpen);
  if (isOpen) {
    document.getElementById('config-drawer')?.classList.add('hidden');
    document.getElementById('btn-toggle-cfg')?.classList.remove('active-item');
    document.getElementById('chat-matrix-mini-strip')?.classList.add('hidden');
  } else {
    updateChatMatrixMiniStrip(buildActiveMatrixView(chatState?.liveMatrix));
  }
}

setChatMatrixDrawerOpen(chatMatrixDrawerPref === 'open', { persist: false });

document.getElementById('btn-toggle-matrix')?.addEventListener('click', () => {
  const drawer = document.getElementById('chat-matrix-drawer');
  setChatMatrixDrawerOpen(drawer ? drawer.classList.contains('hidden') : true);
  closeMobileMenu();
});

document.getElementById('btn-close-matrix')?.addEventListener('click', () => {
  setChatMatrixDrawerOpen(false);
});

document.getElementById('btn-expand-matrix')?.addEventListener('click', (e) => {
  e.stopPropagation();
  setChatMatrixDrawerOpen(true);
});

document.getElementById('chat-matrix-mini-strip')?.addEventListener('click', () => {
  setChatMatrixDrawerOpen(true);
});

document.getElementById('chat-matrix-mini-strip')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    setChatMatrixDrawerOpen(true);
  }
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
  setChatMatrixDrawerOpen(false);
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
  userJustSentScrollLock = true;
  pinnedToLatest = true;
  scrollToLatest(true);
  userJustSentScrollLock = false;
});

function renderChatMatrix(mat) {
  if (!mat) return;
  const drawer = document.getElementById('chat-matrix-drawer');
  const pill = document.getElementById('chat-matrix-pill');
  const nodesEl = document.getElementById('chat-matrix-nodes');
  const flowsEl = document.getElementById('chat-matrix-flows');
  if (!drawer || !nodesEl || !flowsEl) return;

  // Never auto-open the drawer during polling — respect user's collapse choice.
  const view = buildActiveMatrixView(mat);
  updateChatMatrixMiniStrip(view);

  if (pill) {
    if (view.running.length > 0) {
      pill.textContent = `⚡ ${view.running.length} máy đang chạy`;
      pill.className = 'pill pill-run';
    } else if (view.errored.length > 0) {
      pill.textContent = `⚠️ ${view.errored.length} máy gặp lỗi`;
      pill.className = 'pill pill-err';
    } else {
      pill.textContent = `🟢 ${view.ready.length} máy trực tuyến • Rảnh`;
      pill.className = 'pill pill-done';
    }
  }

  const activeRows = [...view.running, ...view.errored];
  const parts = [];
  if (activeRows.length > 0) {
    parts.push(`<div class="cm-active-list">${activeRows.map((r) => `
      <div class="cm-task-row ${r.state}">
        <div class="cm-col-node">
          <span class="cm-live-dot ${r.state}" aria-hidden="true"></span>
          <div class="cm-node-info">
            <div class="cm-node-name" title="${esc(r.nodeName)}">${esc(r.icon)} ${esc(r.nodeName)}${r.isSelf ? ' ★' : ''}</div>
            <div class="cm-node-engine">${esc(r.engine)}</div>
          </div>
        </div>
        <div class="cm-col-task">
          <div class="cm-task-title" title="${esc(r.taskTitle)}">${esc(r.taskTitle)}</div>
          ${(r.taskDetail || r.subtaskCount > 1) ? `
            <div class="cm-task-meta">
              ${r.taskDetail ? `<span>${esc(r.taskDetail)}</span>` : ''}
              ${r.subtaskCount > 1 ? `<span class="cm-subtask-pill">${r.subtaskCount} tác vụ con</span>` : ''}
            </div>` : ''}
        </div>
        <div class="cm-col-model">
          ${r.model ? `<span class="cm-model-chip" title="${esc(r.model)}">🧠 ${esc(r.modelShort)}</span>` : ''}
        </div>
        <div class="cm-col-time">
          <span class="cm-time-badge ${r.state}">${r.state === 'error' ? '⚠️ Lỗi' : `⏳ ${formatMatrixDuration(r.durationMs)}`}</span>
        </div>
      </div>`).join('')}</div>`);
  } else {
    parts.push('<div class="cm-idle-banner">🟢 Hiện không có tác vụ AI nào đang chạy.</div>');
  }

  if (view.ready.length > 0) {
    parts.push(`<div class="cm-ready-strip">
      <span class="cm-ready-label">🟢 Online sẵn sàng (${view.ready.length}):</span>
      ${view.ready.map((n) => {
        const tip = [n.model || 'Sẵn sàng', n.engine, n.vramGb ? `${n.vramGb}GB VRAM` : ''].filter(Boolean).join(' • ');
        return `<span class="cm-ready-chip" title="${esc(tip)}">${esc(n.icon)} <span>${esc(n.nodeName)}${n.isSelf ? ' ★' : ''}</span>${n.modelShort ? `<span class="cm-rc-model">${esc(n.modelShort)}</span>` : ''}</span>`;
      }).join('')}
    </div>`);
  } else if (activeRows.length === 0) {
    parts.push('<div class="cm-ready-strip muted">⚪ Chưa có máy nào đang trực tuyến.</div>');
  }
  nodesEl.innerHTML = parts.join('');

  if (view.recentFinishedFlows.length === 0) {
    flowsEl.innerHTML = '';
  } else {
    flowsEl.innerHTML = `
      <details class="cm-recent-flows"${chatMatrixRecentFlowsOpen ? ' open' : ''}>
        <summary>📜 ${view.recentFinishedFlows.length} luồng vừa hoàn tất</summary>
        <div class="cm-flow-list">${view.recentFinishedFlows.map((f) => `
          <div class="cm-flow">
            <span>${esc(f.icon || '⚡')} <strong>${esc(f.fromNodeName)}</strong> → <strong>${esc(f.toNodeName)}</strong>: ${esc(f.actionLabel)}${f.model ? ` (${esc(shortMatrixModel(f.model))})` : ''}</span>
            <span>${f.status === 'error' ? '❌' : '✅'} ${formatMatrixDuration(f.liveDurationMs || f.durationMs || 0)}</span>
          </div>`).join('')}
        </div>
      </details>`;
    const det = flowsEl.querySelector('.cm-recent-flows');
    det?.addEventListener('toggle', () => { chatMatrixRecentFlowsOpen = det.open; });
  }
}

const lastRosterActiveModelMap = new Map();

function renderRosterControls(roster, leadAi) {
  const projCat = chatState?.projectCatalog || [];
  const fp = JSON.stringify({ roster, leadAi, projCat: projCat.map((p) => [p.workspaceKey, p.online, p.projectName]) });
  if (fp === lastRosterFingerprint) return;
  lastRosterFingerprint = fp;

  const leadSel = document.getElementById('sel-lead-ai');
  const hdrModelSel = document.getElementById('hdr-quick-model');
  const prevLead = leadSel.value;
  const autoOpt = {
    val: JSON.stringify({ nodeId: '__auto__', engine: 'auto-smart', model: '' }),
    label: '✨ Tự động chọn trợ lý AI tối ưu nhất',
    shortLabel: '✨ AI: Tự động'
  };
  const leadOptions = [autoOpt];
  for (const r of roster) {
    if (Array.isArray(r.engines) && r.engines.includes('external-api')) {
      leadOptions.push({
        val: JSON.stringify({ nodeId: r.nodeId, engine: 'external-api', model: '' }),
        label: `☁️ ${r.nodeName} • Dịch vụ API đám mây (không tốn tài nguyên máy)`,
        shortLabel: `☁️ ${r.nodeName} • Cloud API`
      });
    }
    if (Array.isArray(r.engines) && r.engines.includes('web-ai')) {
      leadOptions.push({
        val: JSON.stringify({ nodeId: r.nodeId, engine: 'web-ai', model: '' }),
        label: `🌐 ${r.nodeName} • AI Bản Web (Gemini Web / ChatGPT / Claude Web)`,
        shortLabel: `🌐 ${r.nodeName} • Web AI`
      });
    }
    if (Array.isArray(r.engines) && r.engines.includes('auto-rotate')) {
      leadOptions.push({
        val: JSON.stringify({ nodeId: r.nodeId, engine: 'auto-rotate', model: 'auto-rotate' }),
        label: `🔄 ${r.nodeName} • Tự động xoay vòng công cụ AI & tài khoản`,
        shortLabel: `🔄 ${r.nodeName} • Auto-Rotate`
      });
    }
    if (r.splashAvailable || (Array.isArray(r.splashModels) && r.splashModels.length > 0)) {
      for (const spm of (r.splashModels?.length ? r.splashModels : ['auto'])) {
        leadOptions.push({
          val: JSON.stringify({ nodeId: r.nodeId, engine: 'splash', model: spm }),
          label: `✨ ${r.nodeName} • Splash AI: ${spm}`,
          shortLabel: `✨ ${r.nodeName}: ${spm}`
        });
      }
    }
    if (r.omlxAvailable || (Array.isArray(r.omlxModels) && r.omlxModels.length > 0)) {
      for (const om of (r.omlxModels?.length ? r.omlxModels : ['auto'])) {
        leadOptions.push({
          val: JSON.stringify({ nodeId: r.nodeId, engine: 'omlx', model: om }),
          label: `🍏 ${r.nodeName} • oMLX: ${om}`,
          shortLabel: `🍏 ${r.nodeName}: ${om}`
        });
      }
    }
    if (r.ollamaAvailable) {
      for (const m of r.models) {
        const star = m === r.activeModel ? ' ★' : '';
        leadOptions.push({
          val: JSON.stringify({ nodeId: r.nodeId, engine: 'local-ai', model: m }),
          label: `🧠 ${r.nodeName} • Mô hình Ollama: ${m}${star}`,
          shortLabel: `🧠 ${r.nodeName}: ${m}${star}`
        });
      }
    }
    if (r.strataAvailable) {
      for (const sm of (r.strataModels?.length ? r.strataModels : ['auto'])) {
        leadOptions.push({
          val: JSON.stringify({ nodeId: r.nodeId, engine: 'strata', model: sm }),
          label: `⚡ ${r.nodeName} • Strata AI: ${sm}`,
          shortLabel: `⚡ ${r.nodeName}: ${sm}`
        });
      }
    }
    if (r.basaltAvailable) {
      for (const bm of (r.basaltModels?.length ? r.basaltModels : ['auto'])) {
        leadOptions.push({
          val: JSON.stringify({ nodeId: r.nodeId, engine: 'basalt', model: bm }),
          label: `🪨 ${r.nodeName} • Basalt AI: ${bm}`,
          shortLabel: `🪨 ${r.nodeName}: ${bm}`
        });
      }
    }
    if (r.magnitudeAvailable) {
      for (const mm of (r.magnitudeModels?.length ? r.magnitudeModels : ['auto'])) {
        leadOptions.push({
          val: JSON.stringify({ nodeId: r.nodeId, engine: 'magnitude', model: mm }),
          label: `🧲 ${r.nodeName} • Magnitude AI: ${mm}`,
          shortLabel: `🧲 ${r.nodeName}: ${mm}`
        });
      }
    }
    const cliPretty = { agy: 'Antigravity', claude: 'Claude Code', opencode: 'OpenCode', gemini: 'Gemini CLI', codex: 'Codex', openclaw: 'OpenClaw', hermes: 'Hermes' };
    for (const cli of r.clis) {
      const cliName = cliPretty[cli] || cli.toUpperCase();
      leadOptions.push({
        val: JSON.stringify({ nodeId: r.nodeId, engine: cli, model: cli }),
        label: `⚡ ${r.nodeName} • Phần mềm AI: ${cliName}`,
        shortLabel: `⚡ ${r.nodeName}: ${cliName}`
      });
    }
  }
  if (document.activeElement !== leadSel) {
    leadSel.innerHTML = leadOptions.map((o) => `<option value="${esc(o.val)}">${esc(o.label)}</option>`).join('');
  }
  if (hdrModelSel && document.activeElement !== hdrModelSel) {
    hdrModelSel.innerHTML = leadOptions.map((o) => `<option value="${esc(o.val)}">${esc(o.shortLabel)}</option>`).join('');
  }
  let selectedVal = '';
  let prevLeadObj = null;
  try { prevLeadObj = prevLead ? JSON.parse(prevLead) : null; } catch {}
  const changedActiveNode = prevLeadObj?.nodeId && prevLeadObj?.engine === 'local-ai'
    ? roster.find((r) => {
        if (r.nodeId !== prevLeadObj.nodeId || !r.activeModel) return false;
        const prevKnown = lastRosterActiveModelMap.get(r.nodeId);
        return Boolean(prevKnown && prevKnown !== r.activeModel && prevLeadObj.model === prevKnown);
      })
    : null;
  if (changedActiveNode) {
    const syncedVal = JSON.stringify({ nodeId: changedActiveNode.nodeId, engine: 'local-ai', model: changedActiveNode.activeModel });
    if (leadOptions.some((o) => o.val === syncedVal)) selectedVal = syncedVal;
  }
  for (const r of roster) {
    if (r?.nodeId && r.activeModel) lastRosterActiveModelMap.set(r.nodeId, r.activeModel);
  }
  if (!selectedVal && prevLead && leadOptions.some((o) => o.val === prevLead)) {
    selectedVal = prevLead;
  } else if (!selectedVal && leadAi?.nodeId) {
    const rMatch = leadAi.engine === 'local-ai'
      ? roster.find((r) => r.nodeId === leadAi.nodeId && r.activeModel)
      : null;
    const preferredModel = rMatch?.activeModel || leadAi.model || '';
    const match = leadOptions.find((o) => {
      const p = JSON.parse(o.val);
      return p.nodeId === leadAi.nodeId && p.engine === leadAi.engine && (!preferredModel || p.model === preferredModel);
    });
    if (match) selectedVal = match.val;
  }
  if (selectedVal) {
    if (document.activeElement !== leadSel) leadSel.value = selectedVal;
    if (hdrModelSel && document.activeElement !== hdrModelSel) hdrModelSel.value = selectedVal;
  }
  const activeAiPill = document.getElementById('composer-active-ai-pill');
  if (activeAiPill) {
    const activeOpt = leadOptions.find((o) => o.val === (leadSel.value || selectedVal)) || leadOptions[0];
    if (activeOpt) {
      activeAiPill.textContent = activeOpt.shortLabel;
      activeAiPill.classList.remove('hidden');
    }
  }
  syncMobileSheetState();

  const projSel = document.getElementById('sel-project');
  const savedProjStr = localStorage.getItem('tunlink_chat_active_project_v1') || '';
  const prevProj = projSel.value || savedProjStr;
  const unifiedProjects = buildUnifiedProjects(roster);
  const onlineProjects = unifiedProjects.filter((p) => p.online);
  const offlineProjects = unifiedProjects.filter((p) => !p.online);
  const projOpts = ['<option value="">💬 Hỏi đáp và điều phối tự do (không gắn dự án)</option>'];
  for (const p of onlineProjects) {
    projOpts.push(`<option value="${esc(JSON.stringify({ hostNodeId: p.hostNodeId, projectId: p.projectId }))}">📁 ${esc(p.hostNodeName)} / ${esc(p.projectName)}</option>`);
  }
  if (offlineProjects.length > 0) {
    projOpts.push('<optgroup label="📁 Dự án có lịch sử (Offline)">');
    for (const p of offlineProjects) {
      projOpts.push(`<option value="${esc(JSON.stringify({ hostNodeId: p.hostNodeId, projectId: p.projectId }))}">📁 ${esc(p.hostNodeName)} / ${esc(p.projectName)} (Offline)</option>`);
    }
    projOpts.push('</optgroup>');
  }
  projSel.innerHTML = projOpts.join('');
  if (prevProj && Array.from(projSel.options).some((o) => o.value === prevProj)) {
    projSel.value = prevProj;
  } else {
    projSel.value = '';
  }
  updateActiveWorkspaceBadge();
  syncRightDockToWorkspace();
  syncProjectAllianceBar();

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
          <select id="m-sel-${esc(r.nodeId)}" onchange="switchModelOn('${esc(r.nodeId)}', this.value)">${opts || '<option value="">Chưa có mô hình</option>'}</select>
          <button type="button" class="btn btn-xs btn-primary" onclick="switchModelOn('${esc(r.nodeId)}')">Đổi mô hình</button>
        </div>
      </div>`;
  }).join('');
}

function renderChatNasFolderBar(nasDrops) {
  const bar = document.getElementById('chat-nas-folder-bar');
  const sel = document.getElementById('sel-chat-nas-folder');
  if (!bar || !sel) return;
  if (!nasDrops?.hasNas) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  const urlNas = new URLSearchParams(window.location.search).get('nasFolder') || '';
  const prev = sel.value || urlNas;
  const folders = nasDrops.folders || [];
  const opts = ['<option value="">✨ Tự nhận tên folder NAS từ tin nhắn (vd: folder bao-cao-q4)</option>'];
  for (const f of folders) {
    opts.push(`<option value="${esc(f.name)}">📦 ${esc(f.name)} (${esc(f.nasPath)})</option>`);
  }
  if (urlNas && !folders.some((f) => f.name === urlNas)) {
    opts.push(`<option value="${esc(urlNas)}">📦 ${esc(urlNas)}</option>`);
  }
  sel.innerHTML = opts.join('');
  if (prev && Array.from(sel.options).some((o) => o.value === prev)) {
    sel.value = prev;
  }
  syncMobileExtrasIndicator();
}

const SHELL_CMD_LINE_RE = /^\s*(?:\$\s+)?(?:git|npm|npx|node|curl|wget|sudo|systemctl|docker|docker-compose|python3?|pip3?|bash|sh|chmod|chown|mkdir|rm|cp|mv|ls|cat|grep|rg|sed|awk|tail|head|cd|export|adb|gradle|\.\/gradlew)\s+.+$/i;
const TREE_LINE_RE = /^\s*(?:[│├└┌┐┘┤┬┴┼─|+\s]*[├└]──|│\s{2,}).*$/;
const CHANGED_FILE_HINT_LINE_RE = /(?:Đã\s+(?:cập nhật|đồng bộ|sửa|tạo|thay đổi)|Tệp đã sửa|File đã thay đổi|Modified|Updated|Created)\s*[:：]/i;
const REL_FILE_TOKEN_RE = /`([^`\n]+\.[a-z0-9]{1,8})`/gi;

function extractMentionedChangedFiles(rawText) {
  const out = [];
  const seen = new Set();
  for (const line of String(rawText || '').split(/\r?\n/)) {
    if (!CHANGED_FILE_HINT_LINE_RE.test(line)) continue;
    let m;
    REL_FILE_TOKEN_RE.lastIndex = 0;
    while ((m = REL_FILE_TOKEN_RE.exec(line)) !== null) {
      const listPart = m[1];
      for (const item of listPart.split(',')) {
        const clean = item.trim().replace(/^\/+/, '');
        if (!clean || clean.includes(' ') || !clean.includes('.')) continue;
        if (!seen.has(clean)) {
          seen.add(clean);
          out.push({ path: clean, status: 'modified', added: 0, removed: 0 });
        }
      }
    }
  }
  return out;
}

function parseAssistantResponse(rawText) {
  const fullText = String(rawText || '');
  if (!fullText.trim()) {
    return {
      summaryText: '',
      fullText: '',
      hasHiddenDetails: false,
      hiddenCounts: { codeBlocks: 0, commandLines: 0, treeBlocks: 0 },
      hiddenBadgeLabel: '',
      mentionedFiles: []
    };
  }

  let codeBlocks = 0;
  let commandLines = 0;
  let treeBlocks = 0;

  // Replace fenced code blocks with clean placeholder marker
  let stripped = fullText.replace(/```[\s\S]*?```/g, () => {
    codeBlocks += 1;
    return '\n[[TUNLINK_OMIT_BLOCK]]\n';
  });

  const lines = stripped.split(/\r?\n/);
  const keptLines = [];
  let inTree = false;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const trimmed = ln.trim();
    if (trimmed === '[[TUNLINK_OMIT_BLOCK]]') {
      inTree = false;
      continue;
    }
    if (TREE_LINE_RE.test(ln)) {
      if (!inTree) {
        treeBlocks += 1;
        inTree = true;
      }
      continue;
    }
    inTree = false;
    if (SHELL_CMD_LINE_RE.test(trimmed)) {
      commandLines += 1;
      continue;
    }
    if (/^🧪\s*\*\*Kiểm tra:\*\*\s*$/.test(trimmed)) {
      continue;
    }
    keptLines.push(ln);
  }

  let summaryText = keptLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const hasHiddenDetails = codeBlocks > 0 || commandLines > 0 || treeBlocks > 0;
  if (!summaryText && hasHiddenDetails) {
    summaryText = 'Đã hoàn tất xử lý. Bấm **📄 Hiện toàn bộ** bên dưới để xem mã lệnh và chi tiết kỹ thuật.';
  }

  const labelParts = [];
  if (codeBlocks > 0) labelParts.push(`${codeBlocks} đoạn mã`);
  if (commandLines > 0) labelParts.push(`${commandLines} lệnh`);
  if (treeBlocks > 0) labelParts.push(`${treeBlocks} cấu trúc file`);

  return {
    summaryText,
    fullText,
    hasHiddenDetails,
    hiddenCounts: { codeBlocks, commandLines, treeBlocks },
    hiddenBadgeLabel: labelParts.join(' • '),
    mentionedFiles: extractMentionedChangedFiles(fullText)
  };
}

function renderInlineMarkdown(escapedText) {
  let out = escapedText;
  out = out.replace(/`([^`]+)`/g, '<code class="md-inline-code">$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Inline MP4/WebM video player from ComfyUI / Wan 2.2
  out = out.replace(
    /!?\[([^\]]*)\]\(((?:\/api\/ai-pool\/images\/[^\s)]+|\/api\/chat\/attachments\/[^\s)]+|https?:\/\/[^\s)]+)\.(?:mp4|webm)(?:\?[^\s)]*)?)\)/gi,
    (_, label, url) => `
      <figure class="md-video-wrap">
        <video class="md-video-player" src="${url}" controls playsinline preload="metadata"></video>
        <div class="md-media-actions">
          <button type="button" class="md-media-btn" onclick="openChatMediaLightbox('${url}', '${label}', { kind: 'video' })">🔍 Phóng to</button>
          <a class="md-media-btn" href="${url}" download>⬇️ Tải video</a>
          <a class="md-media-btn" href="${url}" target="_blank" rel="noopener noreferrer">↗ Tab mới</a>
        </div>
        ${label ? `<figcaption class="md-img-cap">${label}</figcaption>` : ''}
      </figure>`
  );
  // Crisp inline images with zoom-in Lightbox + Upscale 2K/4K/8K + I2V mini-bar
  out = out.replace(
    /!\[([^\]]*)\]\(((?:\/api\/ai-pool\/images\/[^\s)]+|\/api\/chat\/attachments\/[^\s)]+|https?:\/\/[^\s)]+))\)/g,
    (_, alt, url) => `
      <figure class="md-img-wrap">
        <img class="md-img" src="${url}" alt="${alt}" loading="lazy" onclick="openChatMediaLightbox('${url}', '${alt}')" />
        <div class="md-media-actions">
          <a class="md-media-btn" href="${url}" download>⬇️ Tải</a>
          <a class="md-media-btn" href="${url}" target="_blank" rel="noopener noreferrer">↗ Tab mới</a>
          <button type="button" class="md-media-btn is-upscale" onclick="triggerChatMediaUpscale('${url}', '2K', this)">✨ 2K</button>
          <button type="button" class="md-media-btn is-upscale" onclick="triggerChatMediaUpscale('${url}', '4K', this)">✨ 4K</button>
          <button type="button" class="md-media-btn is-upscale" onclick="triggerChatMediaUpscale('${url}', '8K', this)">✨ 8K</button>
          <button type="button" class="md-media-btn is-i2v" onclick="triggerChatMediaAnimateI2v('${url}', '', this)">🎬 I2V</button>
        </div>
        ${alt ? `<figcaption class="md-img-cap">${alt}</figcaption>` : ''}
      </figure>`
  );
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a class="md-link" href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  return out;
}

function renderProseBlock(rawProse) {
  const lines = String(rawProse || '').split(/\r?\n/);
  const html = [];
  let listTag = null;
  let quoteLines = [];
  let paraLines = [];

  const flushPara = () => {
    if (paraLines.length === 0) return;
    html.push(`<p>${renderInlineMarkdown(esc(paraLines.join('\n')))}</p>`);
    paraLines = [];
  };
  const flushList = () => {
    if (!listTag) return;
    html.push(`</${listTag}>`);
    listTag = null;
  };
  const flushQuote = () => {
    if (quoteLines.length === 0) return;
    html.push(`<blockquote>${renderInlineMarkdown(esc(quoteLines.join('\n')))}</blockquote>`);
    quoteLines = [];
  };

  for (const ln of lines) {
    const trimmed = ln.trim();
    if (!trimmed) {
      flushPara();
      flushList();
      flushQuote();
      continue;
    }
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      flushPara();
      flushList();
      flushQuote();
      const lvl = hMatch[1].length;
      html.push(`<h${lvl}>${renderInlineMarkdown(esc(hMatch[2]))}</h${lvl}>`);
      continue;
    }
    const qMatch = ln.match(/^\s*>\s?(.*)$/);
    if (qMatch) {
      flushPara();
      flushList();
      quoteLines.push(qMatch[1]);
      continue;
    }
    flushQuote();

    const ulMatch = ln.match(/^\s*[-*•+]\s+(.+)$/);
    if (ulMatch) {
      flushPara();
      if (listTag !== 'ul') {
        flushList();
        listTag = 'ul';
        html.push('<ul>');
      }
      html.push(`<li>${renderInlineMarkdown(esc(ulMatch[1]))}</li>`);
      continue;
    }
    const olMatch = ln.match(/^\s*(\d+)[.)]\s+(.+)$/);
    if (olMatch) {
      flushPara();
      const num = parseInt(olMatch[1], 10) || 1;
      if (listTag !== 'ol') {
        flushList();
        listTag = 'ol';
        html.push(num === 1 ? '<ol>' : `<ol start="${num}">`);
      }
      html.push(`<li value="${num}">${renderInlineMarkdown(esc(olMatch[2]))}</li>`);
      continue;
    }
    flushList();
    paraLines.push(ln);
  }
  flushPara();
  flushList();
  flushQuote();
  return html.join('');
}

function hashCodeBlockKey(lang, codeRaw) {
  const src = `${lang}\n${codeRaw}`;
  let h = 2166136261;
  for (let i = 0; i < src.length; i += 1) {
    h ^= src.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `cb-${(h >>> 0).toString(36)}-${src.length.toString(36)}`;
}

function renderCodeBlockHtml(lang, codeRaw) {
  const blockId = hashCodeBlockKey(lang, codeRaw);
  if (!codeBlockCopyStore.has(blockId)) {
    if (codeBlockCopyStore.size > 600) {
      const oldestKey = codeBlockCopyStore.keys().next().value;
      if (oldestKey) codeBlockCopyStore.delete(oldestKey);
    }
    codeBlockCopyStore.set(blockId, codeRaw);
  }
  return `<div class="md-code-wrap"><div class="md-code-head"><span>${esc(lang)}</span><button type="button" class="md-code-copy" onclick="copyCodeBlock('${esc(blockId)}', this)">📋 Chép</button></div><pre><code>${esc(codeRaw)}</code></pre></div>`;
}

function renderSafeMarkdown(mdText) {
  const text = String(mdText || '');
  if (!text.trim()) return '';
  const renderApi = window.TunLinkChatRender;
  if (renderApi && typeof renderApi.renderOrderedSafeMarkdown === 'function') {
    return renderApi.renderOrderedSafeMarkdown(text, {
      esc,
      renderInlineMarkdown,
      renderCodeBlock: renderCodeBlockHtml
    });
  }
  const parts = [];
  const codeFenceRe = /```([^\n`]*)\n([\s\S]*?)```/g;
  let lastIdx = 0;
  let match;
  while ((match = codeFenceRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parts.push(renderProseBlock(text.slice(lastIdx, match.index)));
    }
    parts.push(renderCodeBlockHtml((match[1] || 'code').trim(), match[2] || ''));
    lastIdx = codeFenceRe.lastIndex;
  }
  if (lastIdx < text.length) {
    parts.push(renderProseBlock(text.slice(lastIdx)));
  }
  return parts.join('');
}

window.copyCodeBlock = async function (blockId, btnEl) {
  const code = codeBlockCopyStore.get(blockId);
  if (typeof code !== 'string') return;
  const ok = await window.tunlinkCopyText(code);
  if (ok && btnEl) {
    const prev = btnEl.textContent;
    btnEl.textContent = '✅ Đã chép';
    setTimeout(() => { btnEl.textContent = prev; }, 1400);
  }
};

function collectMessageFileChanges(msg, job, parsed) {
  const result = [];
  const seen = new Set();
  const addItem = (item) => {
    if (!item) return;
    const path = String(typeof item === 'string' ? item : item.path || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!path || seen.has(path)) return;
    seen.add(path);
    result.push({
      path,
      status: typeof item === 'object' && item.status ? item.status : 'modified',
      added: typeof item === 'object' ? Number(item.added) || 0 : 0,
      removed: typeof item === 'object' ? Number(item.removed) || 0 : 0
    });
  };
  if (Array.isArray(msg?.meta?.fileChanges)) msg.meta.fileChanges.forEach(addItem);
  if (Array.isArray(job?.fileChanges)) job.fileChanges.forEach(addItem);
  if (Array.isArray(msg?.meta?.appliedFiles)) msg.meta.appliedFiles.forEach(addItem);
  if (Array.isArray(job?.appliedFiles)) job.appliedFiles.forEach(addItem);
  if (Array.isArray(job?.subtasks)) {
    for (const s of job.subtasks) {
      if (Array.isArray(s.modifiedFiles)) s.modifiedFiles.forEach(addItem);
    }
  }
  if (result.length === 0 && Array.isArray(parsed?.mentionedFiles)) {
    parsed.mentionedFiles.forEach(addItem);
  }
  return result;
}

function renderMessages(messages, jobs) {
  const jobMap = new Map(jobs.map((j) => [j.id, j]));
  const fp = JSON.stringify({
    m: messages.map((x) => [
      x.id, x.text, x.updatedAt || x.createdAt, x.meta?.status,
      (x.attachments || []).length,
      (x.meta?.fileChanges || []).length,
      (x.meta?.steps || []).map((s) => `${s.id}:${s.status}:${s.detail || ''}`).join('|'),
      (x.meta?.downloads || []).map((d) => `${d.id}:${d.status}:${d.percent ?? ''}:${d.downloadedBytes || 0}`).join('|'),
      x.meta?.orchestration ? `${x.meta.orchestration.id}:${x.meta.orchestration.status}:${x.meta.orchestration.pct}:${(x.meta.orchestration.subtasks || []).map((s) => `${s.id}:${s.status}:${s.pct}:${(s.artifacts || []).length}`).join(',')}` : ''
    ]),
    j: jobs.slice(0, 12).map((j) => [
      j.id, j.status, j.finishedAt, j.planSummary, j.error,
      (j.subtasks || []).map((s) => [s.id, s.status, s.output?.length || 0, s.modifiedFiles?.length || 0]),
      (j.progressSteps || []).map((s) => `${s.id}:${s.status}:${s.detail || ''}`).join('|'),
      (j.downloads || []).map((d) => `${d.id}:${d.status}:${d.percent ?? ''}:${d.downloadedBytes || 0}`).join('|')
    ]),
    exp: Array.from(expandedMsgIds),
    trays: Array.from(openFilesTrayMsgIds),
    votes: Object.entries(learningVotesByMsgId || {}),
    dislikeOpen: openDislikeReasonMsgId || '',
    crp: codeReviewState.open ? codeReviewState.path : ''
  });
  if (fp === lastMsgFingerprint) return;
  lastMsgFingerprint = fp;

  const stream = document.getElementById('chat-stream');
  if (!stream) return;
  const curConvId = activeConversationId || '';
  if (curConvId !== lastRenderedConvId) {
    lastRenderedConvId = curConvId;
    initialScrollDone = false;
    stream.innerHTML = '';
  }

  const renderApi = window.TunLinkChatRender;
  const prevScrollTop = stream.scrollTop;
  const shouldStick = renderApi && typeof renderApi.computeShouldAutoScroll === 'function'
    ? renderApi.computeShouldAutoScroll({
        scrollHeight: stream.scrollHeight,
        scrollTop: stream.scrollTop,
        clientHeight: stream.clientHeight,
        userJustSent: userJustSentScrollLock,
        initialLoad: !initialScrollDone,
        thresholdPx: 120
      })
    : (!initialScrollDone || userJustSentScrollLock || pinnedToLatest);

  // On very first visit ever, mark old history (except the latest AI reply) as read so old chat isn't full of green dots
  if (!readAiInitialized && messages.length > 0) {
    const aiMsgs = messages.filter((m) => m.role !== 'user');
    for (let i = 0; i < Math.max(0, aiMsgs.length - 1); i++) {
      readAiVersions[aiMsgs[i].id] = getAiMessageVersionKey(aiMsgs[i]);
    }
    readAiInitialized = true;
    saveReadAiVersions();
  }

  if (messages.length === 0) {
    const activeProj = getActiveWorkspaceProject();
    const convObj = (chatState?.conversations || []).find((c) => c.id === activeConversationId);
    const introHtml = activeProj
      ? `📁 Bạn đang ở dự án <strong>${esc(activeProj.projectName)}</strong> (${esc(activeProj.hostNodeName)}) — Hội thoại: <strong>${esc(convObj?.title || 'Hội thoại mới')}</strong>.<br/>Đây là hội thoại độc lập mới tinh: AI sẽ chỉ đọc ngữ cảnh trong hội thoại này (không bị nặng lịch sử cũ), và cột Module bên phải chỉ hiển thị dữ liệu riêng của dự án này.`
      : `🖥️ Bạn đang ở chế độ <strong>Theo máy (Ngoài dự án)</strong> — Hội thoại: <strong>${esc(convObj?.title || 'Hội thoại chung')}</strong>.<br/>Hãy chọn 1 Dự án ở cột <strong>📁 Dự án &amp; Hội thoại</strong> bên trái (hoặc bấm <strong>＋ Hội thoại mới</strong>) để bắt đầu đoạn chat sạch gọn!`;
    stream.innerHTML = `
      <div class="msg assistant">
        <div class="msg-meta-row"><span class="msg-meta">🤖 TunLink AI Swarm</span></div>
        <div class="bubble">${introHtml}</div>
      </div>`;
    initialScrollDone = true;
    userJustSentScrollLock = false;
    updateJumpLatestButton();
    return;
  }

  // Always chronological Messenger-style: oldest on top -> newest at the bottom!
  const latestMsgId = messages[messages.length - 1]?.id;

  const buildMsgSlots = (m, job, isLatest) => {
    if (m.role === 'system' && m.meta?.kind === 'context-reset') {
      return {
        isDivider: true,
        dividerTitle: String(m.text || ''),
        dividerText: `🧹 Đã xóa ngữ cảnh (${formatTime(m.createdAt)}) • AI bắt đầu phiên nhớ mới từ đây`
      };
    }
    let jobHtml = '';
    const executedSubtasksCount = typeof m.meta?.executedSubtasks === 'number'
      ? m.meta.executedSubtasks
      : (Array.isArray(job?.subtasks)
        ? job.subtasks.filter((s) => s && !['pending', 'skipped'].includes(String(s.status || '').toLowerCase())).length
        : 0);
    if (job && job.subtasks && job.subtasks.length > 0 && executedSubtasksCount > 0) {
      const disp = resolveSwarmJobDisplayStatus(job);
      const stPill = `<span class="pill ${disp.pillClass}">${esc(disp.label)}</span>`;
      const subHtml = job.subtasks.map((s) => {
        const ic = s.status === 'done' ? '✅' : s.status === 'warning' ? '⚠️' : (s.status === 'error' || s.status === 'failed') ? '❌' : s.status === 'cancelled' ? '⏹️' : s.status === 'running' ? '⏳' : '🕒';
        const filesTag = s.modifiedFiles?.length ? ` • 📝 Tệp đã sửa: ${esc(s.modifiedFiles.join(', '))}` : '';
        const exitTag = typeof s.exitCode === 'number' && s.exitCode !== 0 ? ` • exit ${s.exitCode}` : '';
        const previewOut = s.output || s.stderr || s.error || '';
        return `
          <div class="subtask-item">
            <div class="subtask-top">
              <strong>${ic} ${esc(s.title)}</strong>
              <span class="hdr-sub">${esc(s.targetNodeName)} (${esc(s.model || s.engine)})${esc(exitTag)}</span>
            </div>
            ${filesTag ? `<div class="hdr-sub">${filesTag}</div>` : ''}
            ${previewOut ? `<div class="subtask-out">${esc(String(previewOut).slice(0, 320))}</div>` : ''}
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
    const latestTag = isLatest ? ' • 🆕 Mới nhất' : '';
    const isAssistant = m.role !== 'user';
    const unread = isAssistant && isAiMessageUnread(m);
    const verKey = isAssistant ? getAiMessageVersionKey(m) : '';
    const unreadDotHtml = unread
      ? '<span class="unread-ai-dot" title="Tin nhắn mới từ AI chưa đọc — lướt qua đọc sẽ tự ẩn"></span>'
      : '';
    const speakBtn = isAssistant && (hasTts || serverVoiceCaps?.tts?.available)
      ? `<button type="button" class="msg-speak-btn ${isSpeaking && speakingMsgId === m.id ? 'speaking' : ''}" data-msg-id="${esc(m.id)}" onclick="toggleSpeakMsg('${esc(m.id)}')">${isSpeaking && speakingMsgId === m.id ? '⏹️ Dừng đọc' : '🔊 Nghe đọc'}</button>`
      : '';

    const renderMsgAttachments = (atts = []) => {
      if (!Array.isArray(atts) || atts.length === 0) return '';
      return `<div class="msg-attachments">${atts.map((a) => {
        if (!a || !a.url) return '';
        const safeUrl = esc(a.url);
        const safeName = esc(a.name || (a.kind === 'video' ? 'video' : 'ảnh'));
        if (a.kind === 'video') {
          const durTxt = a.durationSec ? ` • ${Math.round(a.durationSec)}s` : '';
          const frameTxt = a.frameCount ? ` • ${a.frameCount} khung hình AI đọc` : '';
          const posterAttr = a.thumbUrl ? ` poster="${esc(a.thumbUrl)}"` : '';
          return `
            <div class="msg-att-card">
              <video class="msg-att-video" src="${safeUrl}"${posterAttr} controls playsinline preload="metadata"></video>
              <div class="msg-att-cap">🎬 ${safeName}${esc(durTxt)}${esc(frameTxt)}</div>
            </div>`;
        }
        return `
          <div class="msg-att-card">
            <img class="msg-att-img" src="${safeUrl}" alt="${safeName}" loading="lazy" onclick="openChatMediaLightbox('${esc(a.url)}', '${esc(a.name || '')}')" />
            <div class="msg-att-cap">🖼️ ${safeName}</div>
          </div>`;
      }).join('')}</div>`;
    };
    const userAttachmentsHtml = !isAssistant ? renderMsgAttachments(m.attachments) : '';
    let bubbleHtml = `<div class="bubble">${esc(m.text)}${userAttachmentsHtml}</div>`;
    let stepsHtml = '';
    let extraJobHtml = jobHtml;
    if (m.meta?.orchestration && typeof m.meta.orchestration === 'object') {
      const orch = m.meta.orchestration;
      const orchExecCount = Array.isArray(orch.subtasks)
        ? orch.subtasks.filter((s) => s && !['pending', 'skipped'].includes(String(s.status || '').toLowerCase())).length
        : 0;
      if (orchExecCount > 0 || ACTIVE_JOB_STATUSES.has(String(orch.status || ''))) {
        extraJobHtml += renderOrchestrationCard(orch);
      }
    }
    if (isAssistant && Array.isArray(m.meta?.brainUpdates) && m.meta.brainUpdates.length > 0) {
      const iconByKind = { skill: '⚡', harness: '🧪', plugin: '🔌', memory: '🧠', rule: '🛡️', device: '🖥️' };
      const labelByKind = { skill: 'Skill', harness: 'Harness', plugin: 'Plugin', memory: 'Memory', rule: 'Rule', device: 'Thiết bị' };
      const pills = m.meta.brainUpdates.map((u) => {
        const ic = iconByKind[u.kind] || '🧠';
        const lk = labelByKind[u.kind] || u.kind;
        const act = u.action === 'staged' ? 'Chờ duyệt' : (u.action === 'created' ? 'Đã tạo' : 'Đã cập nhật');
        return `<span class="hermes-update-pill ${u.action === 'staged' ? 'is-staged' : ''}" title="${esc(u.summary || '')}">${ic} ${act} ${lk}: <strong>${esc(u.name || u.id || '')}</strong></span>`;
      }).join('');
      extraJobHtml += `<div class="hermes-updates-strip">${pills}<a href="/memory" class="small-text">⚙️ Mở Brain Hub</a></div>`;
    } else if (isAssistant && m.meta?.brainToast) {
      const cap = Array.isArray(m.meta.brainCaptured) ? m.meta.brainCaptured[0] : null;
      const undoBtn = cap?.id && cap?.kind
        ? ` <button type="button" class="btn btn-xs btn-ghost" onclick="undoBrainCapture('${esc(m.meta.brainProfile || 'default')}','${esc(cap.kind)}','${esc(cap.id)}',this)">↩ Undo</button>`
        : '';
      extraJobHtml += `<div class="muted small-text" style="margin-top:4px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><span>🧠 ${esc(m.meta.brainToast)}</span>${undoBtn}<a href="/memory" class="small-text">Sửa</a></div>`;
    }
    if (isAssistant && m.meta?.projectBadge) {
      extraJobHtml += `<div class="msg-project-badge">${esc(m.meta.projectBadge)}</div>`;
    }
    if (isAssistant && m.meta?.projectDisambiguation) {
      const pd = m.meta.projectDisambiguation;
      const origEnc = encodeURIComponent(String(pd.originalPrompt || ''));
      const cardId = `pd-new-${esc(m.id)}`;
      const btns = (Array.isArray(pd.actions) ? pd.actions : []).map((a) => {
        if (a.action === 'new_project') {
          return `<button type="button" class="btn btn-xs btn-secondary" onclick="resolveProjectDisambiguationChoice('new_project', '__new_project__', '${origEnc}', '${cardId}', this)">${esc(a.label)}</button>`;
        }
        return `<button type="button" class="btn btn-xs btn-primary" onclick="resolveProjectDisambiguationChoice('${escJsAttr(a.action)}', '${escJsAttr(a.projectSlug || '')}', '${origEnc}', '', this)">${esc(a.label)}</button>`;
      }).join('');
      extraJobHtml += `
        <div class="proj-disambig-card">
          <div style="font-size:0.8rem;font-weight:600;color:#fde68a;">🤔 ${esc(pd.question || 'Bạn muốn lưu vào dự án nào?')}</div>
          <div class="proj-disambig-actions">
            ${btns}
            <input type="text" id="${cardId}" class="proj-disambig-new-input" placeholder="Tên dự án mới (nếu chọn + Tạo mới)..." />
          </div>
        </div>`;
    }
    if (isAssistant && m.meta?.suggestedProject && !getActiveWorkspaceProject()) {
      const sp = m.meta.suggestedProject;
      const spConvId = m.conversationId || activeConversationId || '';
      extraJobHtml += `
        <div class="proj-suggest-banner" data-suggest-proj="${esc(sp.projectId)}">
          <span>📁 Hội thoại này liên quan tới dự án <strong>${esc(sp.projectName)}</strong>${sp.reason ? ` <span class="hdr-sub">(${esc(sp.reason)})</span>` : ''} — Chuyển vào dự án này?</span>
          <div class="proj-suggest-actions">
            <button type="button" class="btn btn-xs btn-primary" onclick="acceptSuggestedProjectMove('${escJsAttr(spConvId)}','${escJsAttr(sp.hostNodeId || '')}','${escJsAttr(sp.projectId)}','${escJsAttr(sp.projectName)}','${escJsAttr(sp.nodeName || '')}')">✅ Chuyển vào dự án</button>
            <button type="button" class="btn btn-xs btn-ghost" onclick="dismissSuggestedProjectMove('${escJsAttr(spConvId)}','${escJsAttr(sp.projectId)}', this)">✕ Giữ ngoài dự án</button>
          </div>
        </div>`;
    }
    let footerHtml = '';

    if (isAssistant) {
      const steps = (Array.isArray(job?.progressSteps) && job.progressSteps.length > 0)
        ? job.progressSteps
        : (Array.isArray(m.meta?.steps) ? m.meta.steps : []);
      const msgDownloads = Array.isArray(job?.downloads) && job.downloads.length > 0
        ? job.downloads
        : (Array.isArray(m.meta?.downloads) ? m.meta.downloads : []);
      const jobStatus = String(job?.status || '');
      const metaStatus = String(m.meta?.status || '');
      const allSubsDone = Array.isArray(job?.subtasks) && job.subtasks.length > 0 && job.subtasks.every((s) => TERMINAL_SUBTASK_STATUSES.has(String(s?.status || '')));
      const resolvedJobStatus = (job && (TERMINAL_JOB_STATUSES.has(jobStatus) || job.finishedAt || allSubsDone))
        ? resolveSwarmJobDisplayStatus(job).state
        : '';
      const msgStatus = resolvedJobStatus || (TERMINAL_JOB_STATUSES.has(metaStatus) ? metaStatus : (metaStatus || jobStatus || ''));
      const activeRun = ACTIVE_JOB_STATUSES.has(msgStatus) && !job?.finishedAt && !(allSubsDone && !['reviewing', 'syncing', 'verifying'].includes(jobStatus));
      const hasDownloadingItem = msgDownloads.some((d) => d.status === 'downloading');
      if ((steps.length > 0 && (activeRun || expandedMsgIds.has(m.id))) || msgDownloads.length > 0) {
        const doneStepCnt = steps.filter((st) => st.status === 'done' || st.status === 'warning').length;
        const pctSteps = steps.length > 0 ? Math.round((doneStepCnt / steps.length) * 100) : 0;
        const elapsedSec = activeRun && job?.startedAt ? Math.max(0, Math.round((Date.now() - Date.parse(job.startedAt)) / 1000)) : 0;
        const lastBeatTs = activeRun ? Date.parse(job?.lastActivityAt || job?.startedAt || '') : NaN;
        const idleSec = Number.isFinite(lastBeatTs) ? Math.max(0, Math.round((Date.now() - lastBeatTs) / 1000)) : 0;
        const isStalled = activeRun && idleSec >= 60;
        const stepsRowsHtml = steps.length > 0 && (activeRun || expandedMsgIds.has(m.id))
          ? `${steps.length > 1 || activeRun ? `
            <div class="msg-steps-head">
              <span>${activeRun ? (isStalled ? '⚠️ Tạm chậm' : '⚡ Đang thực thi') : '📋 Tiến độ'}: <strong>${doneStepCnt}/${steps.length} bước</strong>${elapsedSec > 0 ? ` • ${elapsedSec}s` : ''}${isStalled ? ` • chưa có nhịp mới ${idleSec}s` : ''}</span>
              ${activeRun ? `<span style="display:inline-flex;gap:4px;">${isStalled && job?.id ? `<button type="button" class="btn btn-xs btn-secondary" onclick="resumeChatJob('${esc(job.id)}', '${esc(activeConversationId || '')}')" title="Tiếp tục hoàn thành từ checkpoint">▶️ Tiếp tục</button>` : ''}<button type="button" class="btn btn-xs btn-danger" onclick="stopActiveChatJob({ jobId: '${esc(m.jobId || job?.id || '')}' })">⏹ Dừng</button></span>` : ''}
            </div>
            <div class="msg-steps-bar"><div class="msg-steps-bar-fill${activeRun && pctSteps < 15 ? ' indeterminate' : ''}" style="width:${Math.max(8, pctSteps)}%"></div></div>` : ''}
            ${steps.map((st) => {
              const ic = st.status === 'done' ? '✅' : st.status === 'error' ? '❌' : st.status === 'cancelled' ? '⏹️' : st.status === 'warning' ? '⚠️' : st.status === 'running' ? '⏳' : '🕒';
              const det = st.detail ? `<span class="msg-step-detail">(${esc(st.detail)})</span>` : '';
              return `<div class="msg-step-row st-${esc(st.status || 'pending')}"><span>${ic}</span><span>${esc(st.title)}</span>${det}</div>`;
            }).join('')}`
          : '';
        const dlHtml = (activeRun || hasDownloadingItem || expandedMsgIds.has(m.id) || msgDownloads.length > 0)
          ? renderDownloadProgressCards(msgDownloads)
          : '';
        if (stepsRowsHtml || dlHtml) {
          stepsHtml = `<div class="msg-steps-box">${stepsRowsHtml}${dlHtml}</div>`;
        }
      }
      const parsed = parseAssistantResponse(m.text);
      const isExpanded = expandedMsgIds.has(m.id);
      const fileChanges = collectMessageFileChanges(m, job, parsed);
      const hasSubtaskCard = Boolean(jobHtml);
      const hasCollapsibleDetails = parsed.hasHiddenDetails || hasSubtaskCard;

      const shownMarkdown = isExpanded ? parsed.fullText : parsed.summaryText;
      bubbleHtml = `<div class="bubble msg-md">${renderSafeMarkdown(shownMarkdown) || esc(shownMarkdown)}</div>`;
      extraJobHtml = isExpanded ? jobHtml : '';

      const actions = [];
      if (hasCollapsibleDetails) {
        const detailBadge = parsed.hiddenBadgeLabel
          ? parsed.hiddenBadgeLabel
          : `${job?.subtasks?.length || 0} bước`;
        actions.push(
          `<button type="button" class="msg-detail-toggle-btn ${isExpanded ? 'active' : ''}" data-msg-id="${esc(m.id)}" onclick="toggleMsgDetails('${esc(m.id)}')">${isExpanded ? '✨ Thu gọn chi tiết kỹ thuật' : `📄 Hiện toàn bộ (${esc(detailBadge)})`}</button>`
        );
      }
      if (fileChanges.length > 0) {
        const trayOpen = openFilesTrayMsgIds.has(m.id);
        actions.push(
          `<button type="button" class="msg-files-toggle-btn ${trayOpen ? 'active' : ''}" data-msg-id="${esc(m.id)}" onclick="toggleMsgFiles('${esc(m.id)}')">📁 File đã thay đổi (${fileChanges.length})</button>`
        );
      }
      if (!activeRun && String(m.text || '').trim()) {
        actions.push(
          `<button type="button" class="msg-copy-btn" onclick="copyAssistantMsg('${esc(m.id)}', this)" title="Chép toàn bộ phản hồi">📋 Chép</button>`
        );
      }
      if (!activeRun && ['error', 'warning', 'cancelled'].includes(msgStatus)) {
        if (job?.id) {
          actions.push(
            `<button type="button" class="msg-resume-btn" onclick="resumeChatJob('${esc(job.id)}', '${esc(activeConversationId || '')}')" title="Tiếp tục hoàn thành từ checkpoint cũ">▶️ Tiếp tục</button>`
          );
        }
        actions.push(
          `<button type="button" class="msg-retry-btn" onclick="retryAssistantMsg('${esc(m.id)}')" title="Gửi lại yêu cầu này">🔄 Thử lại</button>`
        );
      }
      if (!activeRun && String(m.text || '').trim()) {
        const curVote = learningVotesByMsgId[m.id]?.vote || '';
        actions.push(
          `<button type="button" class="msg-vote-btn ${curVote === 'up' ? 'active-up' : ''}" onclick="submitLearningFeedback('${esc(m.id)}', 'up')" title="Câu trả lời tốt 👍">👍</button>`,
          `<button type="button" class="msg-vote-btn ${curVote === 'down' ? 'active-down' : ''}" onclick="toggleLearningDislikeReasons('${esc(m.id)}')" title="Chưa ổn 👎">👎</button>`
        );
      }

      if (actions.length > 0) {
        footerHtml += `<div class="msg-footer-actions">${actions.join('')}</div>`;
      }
      if (!activeRun && openDislikeReasonMsgId === m.id) {
        const reasons = ['Sai nội dung', 'Quá chậm', 'Hết ngữ cảnh', 'Lỗi điều phối'];
        const curNote = learningVotesByMsgId[m.id]?.note || '';
        footerHtml += `<div class="msg-dislike-reasons">${reasons.map((rsn) => `<button type="button" class="msg-dislike-chip ${curNote === rsn ? 'active' : ''}" onclick="submitLearningFeedback('${esc(m.id)}', 'down', '${esc(rsn)}')">${esc(rsn)}</button>`).join('')}</div>`;
      }
      if (fileChanges.length > 0 && openFilesTrayMsgIds.has(m.id)) {
        const chipsHtml = fileChanges.map((fc) => {
          const stChar = fc.status === 'added' ? 'A' : (fc.status === 'deleted' ? 'D' : 'M');
          const stClass = fc.status === 'added' ? 'st-added' : (fc.status === 'deleted' ? 'st-deleted' : 'st-modified');
          const activeChip = codeReviewState.open && codeReviewState.path === fc.path ? ' active' : '';
          const statsHtml = (fc.added > 0 || fc.removed > 0)
            ? `<span class="file-diff-add">+${fc.added}</span><span class="file-diff-del">-${fc.removed}</span>`
            : '';
          return `<button type="button" class="msg-file-chip${activeChip}" data-file-path="${esc(fc.path)}" onclick="openMsgReviewFile('${esc(m.id)}', '${esc(fc.path)}')" title="Bấm để mở Review Code bên phải"><span class="file-status-badge ${stClass}">${stChar}</span><span>${esc(fc.path)}</span>${statsHtml}</button>`;
        }).join('');
        footerHtml += `<div class="msg-files-tray" data-msg-id="${esc(m.id)}">${chipsHtml}</div>`;
      }
    }

    return {
      isDivider: false,
      roleClass: m.role === 'user' ? 'user' : 'assistant',
      unread,
      verKey,
      metaHtml: `<span class="msg-meta">${unreadDotHtml}${esc(m.sender)} • ${esc(displayTime)}${latestTag}</span>${speakBtn}`,
      stepsHtml,
      bubbleHtml,
      footerHtml,
      extraJobHtml
    };
  };

  const applyMsgSlots = (el, item) => {
    const slots = item.getSlots();
    if (slots.isDivider) {
      el.className = 'msg-context-divider';
      el.setAttribute('title', slots.dividerTitle);
      if (el.textContent !== slots.dividerText) el.textContent = slots.dividerText;
      return;
    }
    el.className = `msg ${slots.roleClass}${slots.unread ? ' is-unread' : ''}`;
    el.setAttribute('data-ver-key', slots.verKey || '');
    if (el.dataset) el.dataset.verKey = slots.verKey || '';
    const ensureSlot = (cls) => {
      let s = el.querySelector(`:scope > .${cls}`);
      if (!s) {
        s = document.createElement('div');
        s.className = cls;
        el.appendChild(s);
      }
      return s;
    };
    const metaEl = ensureSlot('msg-meta-row');
    const stepsEl = ensureSlot('msg-steps-slot');
    const bubbleEl = ensureSlot('msg-bubble-slot');
    const footerEl = ensureSlot('msg-footer-slot');
    const extraEl = ensureSlot('msg-extra-slot');
    if (metaEl.innerHTML !== slots.metaHtml) metaEl.innerHTML = slots.metaHtml;
    if (stepsEl.innerHTML !== slots.stepsHtml) stepsEl.innerHTML = slots.stepsHtml;
    if (bubbleEl.innerHTML !== slots.bubbleHtml) bubbleEl.innerHTML = slots.bubbleHtml;
    if (footerEl.innerHTML !== slots.footerHtml) footerEl.innerHTML = slots.footerHtml;
    if (extraEl.innerHTML !== slots.extraJobHtml) extraEl.innerHTML = slots.extraJobHtml;
  };

  const items = messages.map((m, idx) => {
    const id = m.id || `sys-${idx}-${m.createdAt || ''}`;
    const job = m.jobId ? jobMap.get(m.jobId) : null;
    const isLatest = m.id === latestMsgId;
    const isAssistant = m.role !== 'user';
    const unread = isAssistant && isAiMessageUnread(m);
    const uiState = {
      isLatest,
      unread,
      isSpeaking: isSpeaking && speakingMsgId === m.id,
      isExpanded: expandedMsgIds.has(m.id),
      trayOpen: openFilesTrayMsgIds.has(m.id),
      vote: learningVotesByMsgId[m.id]?.vote || '',
      voteNote: learningVotesByMsgId[m.id]?.note || '',
      dislikeOpen: openDislikeReasonMsgId === m.id,
      activeReviewPath: codeReviewState.open ? codeReviewState.path : ''
    };
    const renderKey = renderApi && typeof renderApi.computeMessageRenderKey === 'function'
      ? renderApi.computeMessageRenderKey(m, job, uiState)
      : JSON.stringify([m.id, m.text, m.updatedAt || m.createdAt, m.meta?.status, job?.status, uiState]);
    return {
      id,
      renderKey,
      getSlots: () => buildMsgSlots(m, job, isLatest)
    };
  });

  if (renderApi && typeof renderApi.reconcileMessageList === 'function') {
    renderApi.reconcileMessageList(stream, items, {
      createNode: (item) => {
        const el = document.createElement('div');
        applyMsgSlots(el, item);
        return el;
      },
      updateNode: (el, item) => applyMsgSlots(el, item)
    });
  } else {
    stream.innerHTML = '';
    for (const item of items) {
      const el = document.createElement('div');
      el.setAttribute('data-msg-id', item.id);
      el.setAttribute('data-render-key', item.renderKey);
      applyMsgSlots(el, item);
      stream.appendChild(el);
    }
  }

  if (shouldStick) {
    userJustSentScrollLock = false;
    scrollToLatest(false);
    initialScrollDone = true;
  } else {
    if (Math.abs(stream.scrollTop - prevScrollTop) > 1) {
      stream.scrollTop = prevScrollTop;
    }
    initialScrollDone = true;
  }
  updateJumpLatestButton();
  observeUnreadAiMessages();
}

window.openOrchestratedStudioTab = function (url, label = 'Studio', icon = '🚀') {
  try {
    const ws = window.TunLinkWorkspaceTabs || (window.top && window.top !== window && window.top.TunLinkWorkspaceTabs);
    if (ws && typeof ws.openTab === 'function') {
      ws.openTab(url, label, icon);
      return;
    }
  } catch {}
  window.open(url, '_blank', 'noopener');
};

function renderOrchestrationCard(orch) {
  if (!orch || typeof orch !== 'object') return '';
  const prodIcons = { design: '🎨', video: '🎬', web: '🌐', game: '🎮', admin: '🛡️' };
  const modeLabel = orch.mode === 'delta_subtask' ? 'Sửa riêng 1 phần' : 'Toàn bộ dự án';
  const subsArr = Array.isArray(orch.subtasks) ? orch.subtasks : [];
  const doneCnt = subsArr.filter((s) => s.status === 'done').length;
  const primaryProduct = subsArr[0]?.productId || 'design';
  const primaryStudioUrl = `/products/${encodeURIComponent(primaryProduct)}?projectId=${encodeURIComponent(orch.projectId || 'default')}${orch.hostNodeId ? `&hostNodeId=${encodeURIComponent(orch.hostNodeId)}` : ''}`;
  const safePrimaryUrl = primaryStudioUrl.replace(/'/g, "\\'");
  const safePrimaryLabel = String(orch.projectName || orch.projectId || 'Studio').replace(/'/g, "\\'").slice(0, 26);
  const statusPill = orch.status === 'done'
    ? '<span class="pill pill-done">✅ Hoàn tất</span>'
    : (orch.status === 'error'
      ? '<span class="pill pill-err">❌ Thất bại</span>'
      : (orch.status === 'partial' ? `<span class="pill pill-err">⚠️ Chưa xong (${doneCnt}/${subsArr.length})</span>` : `<span class="pill pill-run">⏳ ${Number(orch.pct) || 5}%</span>`));
  const subsHtml = subsArr.map((s) => {
    const ic = prodIcons[s.productId] || '•';
    const stIc = s.status === 'done' ? '✅' : (s.status === 'error' ? '❌' : (s.status === 'running' ? '⏳' : '🕒'));
    const safeUrl = String(s.studioUrl || `/products/${s.productId || 'design'}`).replace(/'/g, "\\'");
    const safeTitle = String(s.title || s.productId || 'Studio').replace(/'/g, "\\'").slice(0, 26);
    const arts = (Array.isArray(s.artifacts) ? s.artifacts : []).map((a) =>
      `<a class="orch-asset-link" href="${esc(a.previewUrl || '#')}" target="_blank" rel="noopener">📄 ${esc(a.name)}</a>`
    ).join(' ');
    const siteHref = s.site?.publicUrl || s.site?.lanUrl || s.site?.localUrl || s.site?.previewUrl || '';
    const siteLink = siteHref
      ? `<a class="orch-asset-link" href="${esc(siteHref)}" target="_blank" rel="noopener">🌐 Mở Web</a>`
      : '';
    const pctBadge = s.status === 'error' ? '❌ Lỗi' : `${Number(s.pct) || 0}%`;
    const errRow = s.status === 'error' && s.error
      ? `<div class="orch-subtask-err" style="color:#f87171;font-size:12px;margin-top:4px;">⚠️ ${esc(String(s.error).slice(0, 180))}</div>`
      : '';
    return `
      <div class="orch-subtask is-${esc(s.status || 'queued')}">
        <div class="orch-subtask-top">
          <strong>${stIc} ${ic} ${esc(s.title)}</strong>
          <span class="orch-badges">
            <span class="orch-badge">Wave ${esc(s.wave || 1)}</span>
            <span class="orch-badge">${esc(s.computeLabel || 'Local AI')}</span>
            <span class="orch-badge">${pctBadge}</span>
          </span>
        </div>
        ${errRow}
        ${(arts || siteLink) ? `<div class="orch-assets-row">${arts}${siteLink}</div>` : ''}
        <div class="orch-subtask-actions">
          <button type="button" class="orch-open-tab-btn" onclick="openOrchestratedStudioTab('${safeUrl}', '${safeTitle}', '${ic}')">🚀 Mở trong Studio (${esc(s.productId)})</button>
        </div>
      </div>`;
  }).join('');
  return `
    <div class="orch-plan-card">
      <div class="orch-head">
        <div>
          <strong>🧩 ${esc(orch.title || 'Kế hoạch Dự án Swarm')}</strong>
          <div class="hdr-sub">📁 ${esc(orch.projectName || orch.projectId || 'default')} • <code>${esc(orch.projectDir || '')}</code> • ${modeLabel}</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button type="button" class="orch-open-tab-btn" onclick="openOrchestratedStudioTab('${safePrimaryUrl}', '${safePrimaryLabel}', '${prodIcons[primaryProduct] || '🚀'}')">🚀 Mở trong Studio</button>
          ${statusPill}
        </div>
      </div>
      <div class="orch-progress-track"><div class="orch-progress-fill" style="width:${Math.max(4, Math.min(100, Number(orch.pct) || 5))}%;"></div></div>
      ${orch.script ? `<details class="orch-script"><summary>📜 Xem kịch bản phân bổ</summary><pre>${esc(orch.script)}</pre></details>` : ''}
      <div class="orch-subtasks-list">${subsHtml}</div>
    </div>`;
}

const STUDIO_HANDOFF_STORAGE_KEY = 'tunlink_studio_to_chat_handoff_v1';
const STUDIO_PRODUCT_LABELS = {
  video: 'Video Studio',
  game: 'Game & 3D',
  design: 'Design Studio',
  web: 'Website Studio',
  admin: 'Ops Studio',
  bridge: 'Studio Bridge',
  openmotion: 'OpenMotion'
};
const STUDIO_PRODUCT_ICONS = {
  video: '🎬',
  game: '🎮',
  design: '🎨',
  web: '🌐',
  admin: '🛡️',
  bridge: '🌉',
  openmotion: '🎞️'
};
let pendingStudioHandoff = null;
let studioHandoffApplied = false;

function parseStudioHandoffFromUrlOrStorage() {
  try {
    const params = new URLSearchParams(window.location.search);
    const hasUrlHandoff = params.get('fromStudio') === '1' || params.has('studioProduct') || params.has('studioFile');
    if (hasUrlHandoff) {
      const payload = {
        fromStudio: '1',
        studioProduct: String(params.get('studioProduct') || '').trim().toLowerCase(),
        projectId: String(params.get('projectId') || '').trim(),
        hostNodeId: String(params.get('hostNodeId') || '').trim(),
        projectName: String(params.get('projectName') || '').trim(),
        studioFile: String(params.get('studioFile') || '').trim(),
        studioFilePath: String(params.get('studioFilePath') || '').trim(),
        studioFileUrl: String(params.get('studioFileUrl') || '').trim()
      };
      for (const key of ['fromStudio', 'studioProduct', 'projectId', 'hostNodeId', 'projectName', 'studioFile', 'studioFilePath', 'studioFileUrl']) {
        params.delete(key);
      }
      const nextQs = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}${window.location.hash || ''}`);
      return payload;
    }
    const raw = sessionStorage.getItem(STUDIO_HANDOFF_STORAGE_KEY);
    if (raw) {
      sessionStorage.removeItem(STUDIO_HANDOFF_STORAGE_KEY);
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && (parsed.fromStudio === '1' || parsed.studioProduct || parsed.studioFile || parsed.projectId)) {
        return parsed;
      }
    }
  } catch {}
  return null;
}

function buildStudioBackUrl(h) {
  if (!h) return '/products';
  const prod = STUDIO_PRODUCT_LABELS[h.studioProduct] ? h.studioProduct : '';
  const qs = new URLSearchParams();
  if (h.projectId) qs.set('projectId', h.projectId);
  if (h.hostNodeId) qs.set('hostNodeId', h.hostNodeId);
  return `${prod ? `/products/${prod}` : '/products'}${qs.toString() ? `?${qs.toString()}` : ''}`;
}

function renderStudioHandoffBar() {
  const bar = document.getElementById('chat-studio-handoff-bar');
  if (!bar) return;
  if (!pendingStudioHandoff) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  const h = pendingStudioHandoff;
  const prodIc = STUDIO_PRODUCT_ICONS[h.studioProduct] || '🎨';
  const prodName = STUDIO_PRODUCT_LABELS[h.studioProduct] || 'Studio Hub';
  const projLabel = h.projectName || h.projectId || '';
  const backUrl = buildStudioBackUrl(h).replace(/'/g, "\\'");
  bar.classList.remove('hidden');
  bar.innerHTML = `
    <div class="handoff-info">
      <span>${prodIc} <strong>Đang chỉnh tiếp từ ${esc(prodName)}</strong></span>
      ${projLabel ? `<span class="handoff-pill" title="Dự án">📁 ${esc(projLabel)}</span>` : ''}
      ${h.studioFile ? `<span class="handoff-pill" title="${esc(h.studioFilePath || h.studioFile)}">📄 ${esc(h.studioFile)}</span>` : ''}
    </div>
    <div class="handoff-actions">
      <button type="button" class="btn btn-xs btn-secondary" onclick="openOrchestratedStudioTab('${backUrl}', '${escJsAttr(prodName)}', '${prodIc}')">↗ Mở lại Studio</button>
      <button type="button" class="btn btn-xs btn-ghost" onclick="clearStudioHandoff()" title="Gỡ ngữ cảnh Studio">✕</button>
    </div>`;
}

window.clearStudioHandoff = function () {
  pendingStudioHandoff = null;
  studioHandoffApplied = false;
  renderStudioHandoffBar();
};

function applyPendingStudioHandoff() {
  if (!pendingStudioHandoff || studioHandoffApplied) return;
  if (!chatState) return;
  const h = pendingStudioHandoff;
  studioHandoffApplied = true;
  if (h.projectId && h.projectId !== 'default') {
    const unified = buildUnifiedProjects(chatState?.roster || []);
    const matched = unified.find((p) => h.hostNodeId ? (p.hostNodeId === h.hostNodeId && p.projectId === h.projectId) : p.projectId === h.projectId)
      || unified.find((p) => p.projectId === h.projectId);
    if (matched) {
      const cur = getActiveWorkspaceProject();
      if (!cur || cur.hostNodeId !== matched.hostNodeId || cur.projectId !== matched.projectId) {
        window.selectWorkspaceProject(matched.hostNodeId, matched.projectId);
      }
    }
  }
  renderStudioHandoffBar();
  const inp = document.getElementById('chat-input');
  if (inp) setTimeout(() => inp.focus(), 60);
  const ctxDesc = [STUDIO_PRODUCT_LABELS[h.studioProduct] || 'Studio', h.projectName || h.projectId, h.studioFile].filter(Boolean).join(' • ');
  showToast(`💬 Đã gắn ngữ cảnh từ ${ctxDesc}`);
}

window.addEventListener('message', (ev) => {
  if (ev.origin !== window.location.origin) return;
  const data = ev.data;
  if (!data || data.type !== 'tunlink-studio-to-chat' || !data.payload) return;
  pendingStudioHandoff = data.payload;
  studioHandoffApplied = false;
  try { window.TunLinkWorkspaceTabs?.goHome?.(); } catch {}
  if (chatState) {
    applyPendingStudioHandoff();
  } else {
    renderStudioHandoffBar();
  }
});

window.toggleMsgDetails = function (msgId) {
  if (expandedMsgIds.has(msgId)) expandedMsgIds.delete(msgId);
  else expandedMsgIds.add(msgId);
  lastMsgFingerprint = '';
  renderMessages(chatState?.messages || [], chatState?.jobs || []);
};

window.toggleMsgFiles = function (msgId) {
  if (openFilesTrayMsgIds.has(msgId)) openFilesTrayMsgIds.delete(msgId);
  else openFilesTrayMsgIds.add(msgId);
  lastMsgFingerprint = '';
  renderMessages(chatState?.messages || [], chatState?.jobs || []);
};

window.copyAssistantMsg = async function (msgId, btnEl) {
  const msg = (chatState?.messages || []).find((m) => m.id === msgId);
  if (!msg?.text) return;
  const ok = await window.tunlinkCopyText(msg.text);
  if (ok) {
    if (btnEl) {
      const prev = btnEl.textContent;
      btnEl.textContent = '✅ Đã chép';
      setTimeout(() => { btnEl.textContent = prev; }, 1400);
    }
    showToast('📋 Đã chép nội dung trả lời!');
  }
};

const learningVotesByMsgId = {};
let openDislikeReasonMsgId = '';

window.toggleLearningDislikeReasons = function (msgId) {
  openDislikeReasonMsgId = openDislikeReasonMsgId === msgId ? '' : msgId;
  lastMsgFingerprint = '';
  renderMessages(chatState?.messages || [], chatState?.jobs || []);
};

window.submitLearningFeedback = async function (msgId, vote, note = '') {
  try {
    const res = await fetch('/api/learning/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId: msgId, vote, note })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(`❌ ${err.error || 'Không gửi được đánh giá'}`);
      return;
    }
    learningVotesByMsgId[msgId] = { vote, note };
    openDislikeReasonMsgId = '';
    lastMsgFingerprint = '';
    renderMessages(chatState?.messages || [], chatState?.jobs || []);
    showToast(vote === 'up' ? '👍 Đã ghi nhận phản hồi tích cực!' : `👎 Đã ghi nhận (${note || 'Cần cải thiện'})!`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.retryAssistantMsg = async function (msgId) {
  const msgs = chatState?.messages || [];
  const idx = msgs.findIndex((m) => m.id === msgId);
  if (idx <= 0) return;
  for (let i = idx - 1; i >= 0; i--) {
    if (msgs[i].role === 'user' && msgs[i].text) {
      await submitChatMessage(msgs[i].text, { forceNow: false });
      return;
    }
  }
};

document.getElementById('composer-active-ai-pill')?.addEventListener('click', () => {
  if (window.innerWidth <= 768) {
    openMobileToolsSheet();
    setTimeout(() => document.getElementById('mob-sheet-model-select')?.focus(), 60);
    return;
  }
  const quick = document.getElementById('hdr-quick-model');
  if (quick && quick.offsetParent !== null) {
    quick.focus();
  } else {
    openSettingsDrawer();
    document.getElementById('sel-lead-ai')?.focus();
  }
});

window.openMsgReviewFile = function (msgId, relPath) {
  const msg = (chatState?.messages || []).find((m) => m.id === msgId);
  const job = msg?.jobId ? (chatState?.jobs || []).find((j) => j.id === msg.jobId) : null;
  const parsed = msg ? parseAssistantResponse(msg.text) : { mentionedFiles: [] };
  const files = collectMessageFileChanges(msg, job, parsed);
  const activeProj = typeof getActiveWorkspaceProject === 'function' ? getActiveWorkspaceProject() : null;
  const hostNodeId = msg?.meta?.hostNodeId || job?.hostNodeId || activeProj?.hostNodeId || '';
  const projectId = msg?.meta?.projectId || job?.projectId || activeProj?.projectId || '';
  openCodeReviewPanel({
    path: relPath,
    files: files.length > 0 ? files : [{ path: relPath, status: 'modified', added: 0, removed: 0 }],
    hostNodeId,
    projectId,
    jobId: msg?.jobId || ''
  });
};

function parseUnifiedDiffLines(diffText) {
  const rows = [];
  let oldLn = 0;
  let newLn = 0;
  for (const line of String(diffText || '').split('\n')) {
    if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('new file') || line.startsWith('deleted file') || line.startsWith('--- ') || line.startsWith('+++ ')) {
      rows.push({ type: 'meta', text: line });
      continue;
    }
    const hunkMatch = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (hunkMatch) {
      oldLn = Number(hunkMatch[1]) || 0;
      newLn = Number(hunkMatch[2]) || 0;
      rows.push({ type: 'hunk', text: line });
      continue;
    }
    if (line.startsWith('+')) {
      rows.push({ type: 'add', oldNo: '', newNo: newLn++, sigil: '+', text: line.slice(1) });
    } else if (line.startsWith('-')) {
      rows.push({ type: 'del', oldNo: oldLn++, newNo: '', sigil: '-', text: line.slice(1) });
    } else if (line.startsWith('\\ No newline')) {
      rows.push({ type: 'meta', text: line });
    } else {
      const content = line.startsWith(' ') ? line.slice(1) : line;
      rows.push({ type: 'ctx', oldNo: oldLn > 0 ? oldLn++ : '', newNo: newLn > 0 ? newLn++ : '', sigil: ' ', text: content });
    }
  }
  return rows;
}

function renderCodeReviewPanel() {
  const shell = document.getElementById('chat-view');
  const panel = document.getElementById('code-review-panel');
  if (!panel) return;
  panel.classList.toggle('hidden', !codeReviewState.open);
  shell?.classList.toggle('review-open', Boolean(codeReviewState.open));
  if (!codeReviewState.open) return;

  const fnEl = document.getElementById('crp-filename');
  const fpEl = document.getElementById('crp-filepath');
  const statsEl = document.getElementById('crp-stats');
  const tabsEl = document.getElementById('crp-file-tabs');
  const bodyEl = document.getElementById('crp-body');
  const btnDiff = document.getElementById('btn-crp-mode-diff');
  const btnFull = document.getElementById('btn-crp-mode-full');

  const baseName = codeReviewState.path.split('/').pop() || codeReviewState.path || 'Review Code';
  if (fnEl) fnEl.textContent = `📝 ${baseName}`;
  if (fpEl) {
    const projName = codeReviewState.data?.projectName ? `${codeReviewState.data.projectName} • ` : '';
    fpEl.textContent = `${projName}${codeReviewState.path}`;
  }
  if (btnDiff) btnDiff.classList.toggle('active', codeReviewState.mode === 'diff');
  if (btnFull) btnFull.classList.toggle('active', codeReviewState.mode === 'full');

  if (statsEl) {
    const added = Number(codeReviewState.data?.added) || 0;
    const removed = Number(codeReviewState.data?.removed) || 0;
    if (codeReviewState.data && !codeReviewState.loading && (added > 0 || removed > 0)) {
      statsEl.innerHTML = `<span class="file-diff-add">+${added}</span><span class="file-diff-del">-${removed}</span>`;
      statsEl.classList.remove('hidden');
    } else {
      statsEl.classList.add('hidden');
    }
  }

  if (tabsEl) {
    if (Array.isArray(codeReviewState.files) && codeReviewState.files.length > 1) {
      tabsEl.innerHTML = codeReviewState.files.map((fc) => {
        const isAct = fc.path === codeReviewState.path ? ' active' : '';
        const leaf = fc.path.split('/').pop() || fc.path;
        return `<button type="button" class="crp-tab-btn${isAct}" data-file-path="${esc(fc.path)}" title="${esc(fc.path)}">${esc(leaf)}</button>`;
      }).join('');
      tabsEl.querySelectorAll('.crp-tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextPath = btn.getAttribute('data-file-path');
          if (nextPath && nextPath !== codeReviewState.path) {
            openCodeReviewPanel({ ...codeReviewState, path: nextPath });
          }
        });
      });
      tabsEl.classList.remove('hidden');
    } else {
      tabsEl.classList.add('hidden');
    }
  }

  if (!bodyEl) return;
  if (codeReviewState.loading) {
    bodyEl.innerHTML = '<div class="dock-empty">⏳ Đang tải diff và mã nguồn...</div>';
    return;
  }
  if (codeReviewState.error) {
    bodyEl.innerHTML = `<div class="dock-empty">⚠️ ${esc(codeReviewState.error)}</div>`;
    return;
  }

  const data = codeReviewState.data || {};
  const wantDiff = codeReviewState.mode === 'diff' && Boolean(String(data.diffText || '').trim());
  if (wantDiff) {
    const rows = parseUnifiedDiffLines(data.diffText);
    const htmlRows = rows.map((r) => {
      if (r.type === 'meta') return `<div class="diff-line diff-meta">${esc(r.text)}</div>`;
      if (r.type === 'hunk') return `<div class="diff-line diff-hunk">${esc(r.text)}</div>`;
      const cls = r.type === 'add' ? 'diff-add' : (r.type === 'del' ? 'diff-del' : '');
      return `<div class="diff-line ${cls}"><span class="diff-ln">${r.oldNo === '' ? '' : r.oldNo}</span><span class="diff-ln">${r.newNo === '' ? '' : r.newNo}</span><span class="diff-sigil">${esc(r.sigil)}</span><span class="diff-code">${esc(r.text)}</span></div>`;
    }).join('');
    bodyEl.innerHTML = `<div class="diff-table">${htmlRows}</div>`;
    return;
  }

  const content = String(data.content || '');
  if (!content) {
    bodyEl.innerHTML = '<div class="dock-empty">File chưa có diff thay đổi hoặc không có nội dung văn bản.</div>';
    return;
  }
  const fullRows = content.replace(/\r\n/g, '\n').split('\n').map((line, idx) => (
    `<div class="diff-line"><span class="diff-ln">${idx + 1}</span><span class="diff-sigil"> </span><span class="diff-code">${esc(line)}</span></div>`
  )).join('');
  bodyEl.innerHTML = `<div class="diff-table">${fullRows}</div>`;
}

async function openCodeReviewPanel({ path, files = [], hostNodeId = '', projectId = '', jobId = '' } = {}) {
  const cleanPath = String(path || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!cleanPath) return;
  const activeProj = typeof getActiveWorkspaceProject === 'function' ? getActiveWorkspaceProject() : null;
  const effHost = hostNodeId || activeProj?.hostNodeId || '';
  const effProj = projectId || activeProj?.projectId || '';
  const cacheKey = `${effHost}|${effProj}|${jobId}|${cleanPath}`;

  codeReviewState = {
    open: true,
    path: cleanPath,
    files: Array.isArray(files) && files.length > 0 ? files : [{ path: cleanPath, status: 'modified', added: 0, removed: 0 }],
    hostNodeId: effHost,
    projectId: effProj,
    jobId: jobId || '',
    mode: codeReviewState.mode || 'diff',
    data: codeReviewCache.get(cacheKey) || null,
    loading: !codeReviewCache.has(cacheKey),
    error: ''
  };
  lastMsgFingerprint = '';
  renderMessages(chatState?.messages || [], chatState?.jobs || []);
  renderCodeReviewPanel();

  if (codeReviewCache.has(cacheKey)) {
    const cached = codeReviewCache.get(cacheKey);
    if (!String(cached.diffText || '').trim() && cached.content) {
      codeReviewState.mode = 'full';
      renderCodeReviewPanel();
    }
    return;
  }

  try {
    const res = await fetch('/api/chat/review-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hostNodeId: effHost,
        projectId: effProj,
        path: cleanPath,
        jobId: jobId || ''
      })
    });
    const out = await safeReadJson(res);
    if (codeReviewState.path !== cleanPath) return;
    if (!res.ok || !out || out.ok === false) {
      codeReviewState.loading = false;
      codeReviewState.error = out?.error || 'Không tải được diff của file.';
      renderCodeReviewPanel();
      return;
    }
    codeReviewCache.set(cacheKey, out);
    codeReviewState.loading = false;
    codeReviewState.data = out;
    if (!String(out.diffText || '').trim() && out.content) {
      codeReviewState.mode = 'full';
    } else {
      codeReviewState.mode = 'diff';
    }
    renderCodeReviewPanel();
  } catch (err) {
    if (codeReviewState.path !== cleanPath) return;
    codeReviewState.loading = false;
    codeReviewState.error = err?.message || 'Lỗi kết nối khi tải review code.';
    renderCodeReviewPanel();
  }
}

function closeCodeReviewPanel() {
  if (!codeReviewState.open) return;
  codeReviewState.open = false;
  lastMsgFingerprint = '';
  renderMessages(chatState?.messages || [], chatState?.jobs || []);
  renderCodeReviewPanel();
}

document.getElementById('btn-crp-close')?.addEventListener('click', closeCodeReviewPanel);
document.getElementById('btn-crp-mode-diff')?.addEventListener('click', () => {
  codeReviewState.mode = 'diff';
  renderCodeReviewPanel();
});
document.getElementById('btn-crp-mode-full')?.addEventListener('click', () => {
  codeReviewState.mode = 'full';
  renderCodeReviewPanel();
});
document.getElementById('btn-crp-copy')?.addEventListener('click', async () => {
  const data = codeReviewState.data;
  if (!data) return;
  const txt = codeReviewState.mode === 'diff' && data.diffText ? data.diffText : (data.content || data.diffText || '');
  const ok = await window.tunlinkCopyText(txt);
  if (ok) showToast('📋 Đã sao chép nội dung đang xem!');
});

window.__TunLinkChatUi = {
  parseAssistantResponse,
  renderSafeMarkdown,
  parseUnifiedDiffLines,
  safeReadJson
};

window.toggleSpeakMsg = function (msgId) {
  if (isSpeaking && speakingMsgId === msgId) {
    stopSpeaking();
    return;
  }
  const msg = (chatState?.messages || []).find((m) => m.id === msgId);
  if (!msg) return;
  speakText(msg.text, msgId);
};

async function safeReadJson(res) {
  try {
    const data = await res.json();
    return (data && typeof data === "object") ? data : null;
  } catch {
    return null;
  }
}

window.fillPrompt = function (txt) {
  const inp = document.getElementById('chat-input');
  inp.value = txt;
  syncChatInputHeight();
  inp.focus();
};

window.switchModelOn = async function (nodeId, explicitModel = '') {
  const sel = document.getElementById(`m-sel-${nodeId}`);
  const model = String(explicitModel || (sel ? sel.value : '') || '').trim();
  if (!model) return;
  if (sel && sel.value !== model) sel.value = model;
  showToast(`⏳ Đang nạp mô hình ${model}...`);
  try {
    const res = await fetch('/api/chat/switch-model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: nodeId, model, preload: true, unloadOthers: true })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không chuyển được mô hình.'}`);
    showToast(`✅ Đã chuyển sang mô hình ${model}!`);
    lastRosterFingerprint = '';
    lastCtxFingerprint = '';
    fetchChatState();
  } catch (err) {
    showToast(`❌ ${err?.message || 'Lỗi khi chuyển mô hình.'}`);
  }
};

window.startOllamaOn = async function (nodeId) {
  showToast('⏳ Đang khởi động Ollama...');
  try {
    const res = await fetch('/api/chat/start-ollama', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: nodeId })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data || data.ok === false) return showToast(`❌ ${data?.error || 'Không khởi động được Ollama.'}`);
    showToast(`✅ ${data.message || 'Đã gửi lệnh khởi động Ollama.'}`);
    lastRosterFingerprint = '';
    fetchChatState();
  } catch (err) {
    showToast(`❌ ${err?.message || 'Lỗi khi khởi động Ollama.'}`);
  }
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

  if (selCtx?.value === 'custom' && (!Number.isFinite(ollamaNumCtx) || ollamaNumCtx < 1024 || ollamaNumCtx > 1048576)) {
    return showToast('❌ Hãy nhập số token ngữ cảnh từ 1,024 đến 1,048,576!');
  }
  showToast(reloadModel ? '⏳ Đang lưu cài đặt ngữ cảnh và nạp lại mô hình...' : '⏳ Đang lưu cài đặt ngữ cảnh...');
  let res;
  try {
    res = await fetch('/api/chat/context', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ollamaNumCtx, chatContextMessages, reloadModel })
    });
  } catch (err) {
    showToast(`❌ ${err?.message || 'Lỗi kết nối khi lưu cài đặt ngữ cảnh.'}`);
    return;
  }
  const data = await safeReadJson(res);
  if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không lưu được cài đặt ngữ cảnh'}`);
  lastCtxFingerprint = '';
  renderContextControls(data.contextConfig);
  const ctxLabel = formatCtxNumber(ollamaNumCtx);
  showToast(`✅ Đã cập nhật ngữ cảnh: ${ctxLabel} • ghi nhớ ${chatContextMessages} tin nhắn!`);
}

document.getElementById('btn-save-ctx')?.addEventListener('click', () => saveContextSettings(false));
document.getElementById('btn-reload-ctx')?.addEventListener('click', () => saveContextSettings(true));

// Voice Controls Handlers (Dictation + Push-to-Talk + 2-Way Voice Chat)
function toggleVoiceCall() {
  if (VoiceApi.unlockAudio) VoiceApi.unlockAudio();
  voiceCallActive = !voiceCallActive;
  voicePaused = false;
  closeMobileMenu();
  if (voiceCallActive) {
    autoSpeakReplies = true;
    localStorage.setItem('tunlink_voice_auto_tts', '1');
    showToast('🗣️ Đã bật Voice Chat hai chiều với AI!');
    startListening({ autoSubmit: true });
  } else {
    waitingVoiceJobId = null;
    stopListening({ commit: false });
    stopSpeaking();
    showToast('Đã tắt Voice Chat.');
  }
  updateVoiceUi();
}

const micBtnEl = document.getElementById('btn-mic');
if (micBtnEl) {
  micBtnEl.addEventListener('pointerdown', (e) => {
    if (e.button && e.button !== 0) return;
    if (VoiceApi.unlockAudio) VoiceApi.unlockAudio();
    voiceHoldTriggered = false;
    clearTimeout(voiceHoldTimer);
    if (!isListening && !isTranscribing) {
      voiceHoldTimer = setTimeout(() => {
        voiceHoldTriggered = true;
        startListening({ autoSubmit: voiceAutoSend, continuous: !voiceAutoSend, append: true });
      }, 360);
    }
  });
  const endHold = () => {
    clearTimeout(voiceHoldTimer);
    if (voiceHoldTriggered) {
      suppressMicClickUntil = Date.now() + 450;
      voiceHoldTriggered = false;
      if (isListening) {
        stopListening({ commit: true });
      }
    }
  };
  micBtnEl.addEventListener('pointerup', endHold);
  micBtnEl.addEventListener('pointercancel', endHold);
  micBtnEl.addEventListener('click', () => {
    if (Date.now() < suppressMicClickUntil || voiceHoldTriggered) {
      voiceHoldTriggered = false;
      return;
    }
    if (isTranscribing) return;
    if (isListening) {
      stopListening({ commit: true });
    } else {
      startListening({
        autoSubmit: voiceAutoSend,
        continuous: !voiceAutoSend,
        append: true
      });
    }
  });
}

document.getElementById('btn-voice-call')?.addEventListener('click', toggleVoiceCall);
document.getElementById('btn-composer-voice-call')?.addEventListener('click', toggleVoiceCall);

document.getElementById('btn-tts-toggle')?.addEventListener('click', () => {
  if (VoiceApi.unlockAudio) VoiceApi.unlockAudio();
  autoSpeakReplies = !autoSpeakReplies;
  localStorage.setItem('tunlink_voice_auto_tts', autoSpeakReplies ? '1' : '0');
  if (!autoSpeakReplies) stopSpeaking();
  updateVoiceUi();
  closeMobileMenu();
  showToast(autoSpeakReplies ? '🔊 Đã bật tự động đọc câu trả lời của AI' : '🔇 Đã tắt tự động đọc câu trả lời');
});

document.getElementById('btn-voice-commit')?.addEventListener('click', () => {
  if (isListening) {
    stopListening({ commit: true });
  }
});

document.getElementById('btn-voice-bargein')?.addEventListener('click', () => {
  if (VoiceApi.unlockAudio) VoiceApi.unlockAudio();
  stopSpeaking();
  voicePaused = false;
  startListening({ autoSubmit: true });
});

document.getElementById('btn-voice-pause')?.addEventListener('click', () => {
  if (!voiceCallActive) return;
  voicePaused = !voicePaused;
  if (voicePaused) {
    stopListening({ commit: false });
    stopSpeaking();
  } else {
    startListening({ autoSubmit: true });
  }
  updateVoiceUi();
});

document.getElementById('btn-voice-stop-tts')?.addEventListener('click', () => stopSpeaking());
document.getElementById('btn-voice-undo-refine')?.addEventListener('click', () => {
  if (!lastVoiceRefineUndo) return;
  const inp = document.getElementById('chat-input');
  if (inp) {
    inp.value = lastVoiceRefineUndo.raw;
    syncChatInputHeight();
    inp.focus();
  }
  lastVoiceRefineUndo = null;
  updateVoiceUi();
  showToast('↩️ Đã khôi phục bản chữ gốc.');
});
document.getElementById('btn-voice-refine-now')?.addEventListener('click', async () => {
  if (isRefiningVoice || isListening || isTranscribing) return;
  await runAiVoiceRefine({ fullDraft: true });
});
document.getElementById('btn-clear-draft')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const clearBtn = document.getElementById('btn-clear-draft');
  const inp = document.getElementById('chat-input');
  if (!inp || !inp.value.trim()) {
    resetClearDraftConfirm();
    return;
  }
  if (!clearDraftArmed) {
    clearDraftArmed = true;
    if (clearBtn) {
      clearBtn.classList.add('is-confirming');
      setIconButtonMeta(clearBtn, VOICE_ICON_CHECK, 'Bấm ✓ lần nữa để xác nhận xóa (tự hủy sau 4 giây)', 'Xác nhận xóa');
    }
    if (clearDraftTimer) clearTimeout(clearDraftTimer);
    clearDraftTimer = setTimeout(() => resetClearDraftConfirm(), 4000);
    return;
  }
  resetClearDraftConfirm();
  if (isListening || isTranscribing) {
    stopListening({ commit: false });
  }
  refineSeq += 1;
  isRefiningVoice = false;
  lastVoiceRefineUndo = null;
  inp.value = '';
  syncChatInputHeight();
  updateVoiceUi();
  try { inp.focus(); } catch {}
  showToast('🗑️ Đã xóa đoạn chữ đang nhập.');
});
document.addEventListener('click', (e) => {
  if (!clearDraftArmed) return;
  const clearBtn = document.getElementById('btn-clear-draft');
  if (clearBtn && e.target !== clearBtn && !clearBtn.contains(e.target)) {
    resetClearDraftConfirm();
  }
});
document.getElementById('btn-voice-end')?.addEventListener('click', () => {
  voiceCallActive = false;
  voicePaused = false;
  waitingVoiceJobId = null;
  isRefiningVoice = false;
  lastVoiceRefineUndo = null;
  refineSeq += 1;
  stopListening({ commit: false });
  stopSpeaking();
  updateVoiceUi();
});

document.getElementById('sel-voice-stt-engine')?.addEventListener('change', (e) => {
  voiceSttEngine = e.target.value || 'auto';
  localStorage.setItem('tunlink_voice_stt_engine', voiceSttEngine);
  updateVoiceUi();
});
document.getElementById('sel-voice-lang')?.addEventListener('change', (e) => {
  voiceLang = e.target.value || 'vi-VN';
  localStorage.setItem('tunlink_voice_lang', voiceLang);
  populateVoiceSelects();
  updateVoiceUi();
});
document.getElementById('sel-voice-tts-voice')?.addEventListener('change', (e) => {
  voiceTtsChoice = e.target.value || '__auto__';
  localStorage.setItem('tunlink_voice_tts_voice', voiceTtsChoice);
});
document.getElementById('sel-voice-rate')?.addEventListener('change', (e) => {
  voiceRate = Number(e.target.value) || 1.0;
  localStorage.setItem('tunlink_voice_rate', String(voiceRate));
});
document.getElementById('sel-voice-autosend')?.addEventListener('change', (e) => {
  voiceAutoSend = e.target.value === '1';
  localStorage.setItem('tunlink_voice_autosend', voiceAutoSend ? '1' : '0');
});
document.getElementById('sel-voice-ai-refine')?.addEventListener('change', (e) => {
  voiceAiRefine = e.target.value !== '0';
  localStorage.setItem('tunlink_voice_ai_refine', voiceAiRefine ? '1' : '0');
});
document.getElementById('sel-voice-mic-device')?.addEventListener('change', (e) => {
  voiceMicDeviceId = e.target.value || '';
  localStorage.setItem('tunlink_voice_mic_device', voiceMicDeviceId);
});
document.getElementById('btn-voice-test-mic')?.addEventListener('click', async () => {
  if (!VoiceApi.testMicrophone) return;
  if (micTestRunning) return;
  if (isListening) stopListening({ commit: false });
  micTestRunning = true;
  updateVoiceUi();
  const btn = document.getElementById('btn-voice-test-mic');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '🎙️ Đang thử (2.5s)...';
  }
  try {
    const res = await VoiceApi.testMicrophone({
      deviceId: voiceMicDeviceId,
      durationMs: 2500,
      onLevel: (lv) => renderVoiceMeter(lv, true)
    });
    await populateMicDevices();
    if (res.ok) {
      const pct = Math.min(100, Math.round(res.peakRms * 500));
      showToast(`✅ Micro hoạt động tốt (${res.deviceLabel} • mức tín hiệu ${pct}%)`);
    } else {
      showToast(`❌ ${res.error || 'Micro chưa thu được âm thanh rõ.'}`);
    }
  } finally {
    micTestRunning = false;
    renderVoiceMeter(0, false);
    updateVoiceUi();
    if (btn) {
      btn.disabled = false;
      btn.textContent = '🎙️ Thử Micro';
    }
  }
});
document.getElementById('btn-voice-test-tts')?.addEventListener('click', () => {
  if (VoiceApi.unlockAudio) VoiceApi.unlockAudio();
  const sample = voiceLang === 'en-US'
    ? 'Hello! TunLink Voice Chat is ready to assist you smoothly.'
    : 'Xin chào anh! Hệ thống đọc tiếng Việt của TunLink đã được nâng cấp, giúp đọc trôi chảy và tự nhiên hơn.';
  speakText(sample, null);
});

function initVoiceControls() {
  populateVoiceSelects();
  populateMicDevices();
  if (VoiceApi.onVoicesChanged) {
    VoiceApi.onVoicesChanged(() => populateVoiceSelects());
  }
  if (VoiceApi.fetchCapabilities) {
    VoiceApi.fetchCapabilities().then((caps) => {
      serverVoiceCaps = caps;
      populateVoiceSelects();
      updateVoiceUi();
    }).catch(() => {});
  }
  updateVoiceUi();
}

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const secret = document.getElementById('pin-input').value.trim();
  const errEl = document.getElementById('login-err');
  errEl.textContent = '';

  let data = null;
  try {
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
    data = await safeReadJson(res);
    if (!res.ok || !data) {
      errEl.textContent = data?.error || 'Sai mật khẩu hoặc mã PIN!';
      return;
    }
  } catch (err) {
    errEl.textContent = err?.message || 'Lỗi kết nối máy chủ!';
    return;
  }
  document.getElementById('pin-input').value = '';
  showChatView();
});

document.getElementById('btn-logout')?.addEventListener('click', async () => {
  try {
    const res = await fetch('/api/auth/logout', { method: 'POST' });
    const out = await safeReadJson(res);
    if (res.ok && out?.ok !== false) {
      window.location.reload();
    } else {
      showToast(`❌ Lỗi đăng xuất: ${out?.error || `HTTP ${res.status}`}`, 'error');
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối khi đăng xuất: ${err?.message || 'Network error'}`, 'error');
  }
});

document.getElementById('btn-toggle-cfg')?.addEventListener('click', () => {
  const drawer = document.getElementById('config-drawer');
  const hidden = drawer?.classList.toggle('hidden');
  document.getElementById('btn-toggle-cfg')?.classList.toggle('active-item', !hidden);
  if (!hidden) {
    setChatMatrixDrawerOpen(false);
  }
  closeMobileMenu();
});

document.getElementById('btn-clear-chat')?.addEventListener('click', async () => {
  closeMobileMenu();
  if (!confirm('Xóa toàn bộ tin nhắn trong hội thoại hiện tại? (Các dự án & hội thoại khác vẫn được giữ nguyên)')) return;
  try {
    const res = await fetch('/api/chat/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: activeConversationId || '' })
    });
    const out = await safeReadJson(res);
    if (res.ok && out?.ok !== false) {
      lastMsgFingerprint = '';
      lastUpdatesFingerprint = '';
      lastWorkspaceTreeFingerprint = '';
      fetchChatState();
    } else {
      showToast(`❌ Lỗi xóa tin nhắn hội thoại: ${out?.error || `HTTP ${res.status}`}`, 'error');
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối khi xóa hội thoại: ${err?.message || 'Network error'}`, 'error');
  }
});

async function handleLeadOrModelSelectChange(rawVal, sourceEl = null) {
  if (!rawVal) return;
  try {
    const lead = JSON.parse(rawVal);
    const leadSel = document.getElementById('sel-lead-ai');
    const hdrModelSel = document.getElementById('hdr-quick-model');
    if (leadSel && sourceEl !== leadSel) leadSel.value = rawVal;
    if (hdrModelSel && sourceEl !== hdrModelSel) hdrModelSel.value = rawVal;

    await fetch('/api/chat/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lead)
    });

    if (lead.engine === 'local-ai' && lead.nodeId && lead.nodeId !== '__auto__' && lead.model) {
      const rNode = (chatState?.roster || []).find((r) => r.nodeId === lead.nodeId);
      if (rNode && rNode.ollamaAvailable && rNode.activeModel !== lead.model) {
        if (sourceEl) sourceEl.disabled = true;
        showToast(`⏳ Đang nạp model ${lead.model} trên ${rNode.nodeName}...`);
        try {
          const swRes = await fetch('/api/chat/switch-model', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targetNodeId: lead.nodeId, model: lead.model, preload: true, unloadOthers: true, syncLeadAi: true })
          });
          const swData = await swRes.json().catch(() => ({}));
          if (!swRes.ok) {
            showToast(`❌ ${swData.error || 'Không chuyển được model.'}`);
            return;
          }
          showToast(`✅ Đã chuyển sang model ${lead.model} (${rNode.nodeName})!`);
          lastRosterFingerprint = '';
          lastCtxFingerprint = '';
          fetchChatState();
          return;
        } finally {
          if (sourceEl) sourceEl.disabled = false;
        }
      }
    }
    showToast(`🧠 Đã chọn trợ lý AI điều phối chính: ${lead.model || lead.engine}`);
  } catch {}
}

document.getElementById('sel-lead-ai').addEventListener('change', (e) => {
  handleLeadOrModelSelectChange(e.target.value, e.target);
});

document.getElementById('hdr-quick-model')?.addEventListener('change', (e) => {
  handleLeadOrModelSelectChange(e.target.value, e.target);
});

const chatInput = document.getElementById('chat-input');
let pendingChatAttachments = [];
let uploadingChatMediaCount = 0;

let chatLightboxState = { url: '', alt: '', kind: 'image', zoomMode: 'fit', zoomScale: 1 };

function classifyLightboxResolutionTier(w = 0, h = 0) {
  const maxDim = Math.max(Number(w) || 0, Number(h) || 0);
  if (maxDim >= 7000) return '8K';
  if (maxDim >= 3400) return '4K';
  if (maxDim >= 1900) return '2K';
  return '1K';
}

function applyChatLightboxZoom() {
  const img = document.getElementById('chat-media-lightbox-img');
  const pctEl = document.getElementById('lb-zoom-pct');
  if (!img) return;
  if (chatLightboxState.zoomMode === 'fit') {
    img.classList.remove('is-zoomed');
    img.style.transform = '';
    if (pctEl) pctEl.textContent = 'Fit';
    return;
  }
  img.classList.add('is-zoomed');
  const scale = Math.max(0.25, Math.min(5, Number(chatLightboxState.zoomScale) || 1));
  chatLightboxState.zoomScale = scale;
  img.style.transform = `scale(${scale})`;
  if (pctEl) pctEl.textContent = `${Math.round(scale * 100)}%`;
}

window.setChatLightboxZoomMode = function (mode = 'fit') {
  chatLightboxState.zoomMode = mode === '100' ? 'custom' : 'fit';
  if (mode === '100') chatLightboxState.zoomScale = 1;
  applyChatLightboxZoom();
};

window.stepChatLightboxZoom = function (delta = 0.25) {
  if (chatLightboxState.kind === 'video') return;
  if (chatLightboxState.zoomMode === 'fit') {
    chatLightboxState.zoomMode = 'custom';
    chatLightboxState.zoomScale = 1 + delta;
  } else {
    chatLightboxState.zoomScale = Math.max(0.25, Math.min(5, chatLightboxState.zoomScale + delta));
  }
  applyChatLightboxZoom();
};

function resolveActiveConversationIdForMedia() {
  return String(activeConversationId || chatState?.activeConversationId || '').trim();
}

function setLightboxActionsLocked(locked = false) {
  const group = document.getElementById('lb-image-only-actions');
  if (!group) return;
  group.querySelectorAll('button, input').forEach((el) => {
    el.disabled = Boolean(locked);
  });
}

function updateLightboxStatus(msg = '', state = '') {
  const el = document.getElementById('lb-action-status');
  if (!el) return;
  el.classList.remove('is-loading', 'is-success', 'is-error');
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
  } else {
    el.classList.remove('hidden');
    if (state === 'loading' || state === 'success' || state === 'error') {
      el.classList.add(`is-${state}`);
    }
    el.textContent = msg;
  }
}

window.openChatMediaLightbox = function (url, alt = '', opts = {}) {
  const box = document.getElementById('chat-media-lightbox');
  const img = document.getElementById('chat-media-lightbox-img');
  const vid = document.getElementById('chat-media-lightbox-video');
  const titleEl = document.getElementById('lb-title');
  const dimsEl = document.getElementById('lb-meta-dims');
  const tierEl = document.getElementById('lb-meta-tier');
  const dlEl = document.getElementById('lb-btn-download');
  const tabEl = document.getElementById('lb-btn-newtab');
  const imgOnlyGroup = document.getElementById('lb-image-only-actions');
  if (!box || !img) return;

  const isVideo = opts?.kind === 'video' || /\.(mp4|webm)(?:\?|$)/i.test(String(url || ''));
  chatLightboxState = { url: String(url || ''), alt: String(alt || ''), kind: isVideo ? 'video' : 'image', zoomMode: 'fit', zoomScale: 1 };

  if (titleEl) titleEl.textContent = alt || (isVideo ? 'Video' : 'Hình ảnh');
  if (dimsEl) dimsEl.textContent = 'Đang đo...';
  if (tierEl) tierEl.classList.add('hidden');
  if (dlEl) {
    dlEl.href = url;
    dlEl.textContent = isVideo ? '⬇️ Tải video' : '⬇️ Tải ảnh gốc';
  }
  if (tabEl) tabEl.href = url;
  if (imgOnlyGroup) imgOnlyGroup.classList.toggle('hidden', isVideo);
  updateLightboxStatus('');

  if (isVideo && vid) {
    img.classList.add('hidden');
    img.src = '';
    vid.classList.remove('hidden');
    vid.src = url;
    vid.onloadedmetadata = () => {
      if (dimsEl) dimsEl.textContent = `${vid.videoWidth} × ${vid.videoHeight}`;
      if (tierEl) {
        tierEl.textContent = 'VIDEO';
        tierEl.className = 'lb-badge-tier';
        tierEl.classList.remove('hidden');
      }
    };
  } else {
    if (vid) {
      vid.pause?.();
      vid.src = '';
      vid.classList.add('hidden');
    }
    img.classList.remove('hidden');
    img.onload = () => {
      const nw = img.naturalWidth || 0;
      const nh = img.naturalHeight || 0;
      if (dimsEl) dimsEl.textContent = nw && nh ? `${nw} × ${nh}` : '—';
      if (tierEl && nw && nh) {
        const tier = classifyLightboxResolutionTier(nw, nh);
        tierEl.textContent = tier;
        tierEl.className = `lb-badge-tier tier-${tier.toLowerCase()}`;
        tierEl.classList.remove('hidden');
      }
    };
    img.src = url;
    img.alt = alt || '';
    applyChatLightboxZoom();
  }
  box.classList.remove('hidden');
};

window.closeChatMediaLightbox = function () {
  const box = document.getElementById('chat-media-lightbox');
  const img = document.getElementById('chat-media-lightbox-img');
  const vid = document.getElementById('chat-media-lightbox-video');
  if (box) box.classList.add('hidden');
  if (img) { img.src = ''; img.style.transform = ''; img.classList.remove('is-zoomed'); }
  if (vid) { vid.pause?.(); vid.src = ''; vid.classList.add('hidden'); }
  updateLightboxStatus('');
};

window.triggerChatMediaUpscale = async function (imageUrl, targetResolution = '4K', btnEl = null) {
  if (!imageUrl) return;
  const origTxt = btnEl?.textContent || '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = `⏳ ${targetResolution}...`; }
  setLightboxActionsLocked(true);
  updateLightboxStatus(`⏳ Đang upscale ảnh ${targetResolution} trên TunU3080 (4x-UltraSharp + Detail Refine)...`, 'loading');
  showToast(`✨ Đang upscale ảnh lên ${targetResolution}...`);
  try {
    const activeProf = typeof getActiveChatMemoryProfile === 'function' ? getActiveChatMemoryProfile() : 'default';
    const convId = resolveActiveConversationIdForMedia();
    const res = await fetch('/api/image-engine/upscale', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({
        imageUrl,
        targetResolution,
        prompt: chatLightboxState.alt || '',
        conversationId: convId,
        profileSlug: activeProf,
        appendToChat: true
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok || !data.imageUrl) throw new Error(data?.error || `HTTP ${res.status}`);
    const badge = data.resolutionBadge || targetResolution;
    const dims = data.width && data.height ? `${data.width} × ${data.height}` : badge;
    const lbBox = document.getElementById('chat-media-lightbox');
    if (lbBox && !lbBox.classList.contains('hidden')) {
      window.openChatMediaLightbox(data.imageUrl, `Upscale ${badge} (${dims})`, { kind: 'image' });
      const dimsEl = document.getElementById('lb-meta-dims');
      const tierEl = document.getElementById('lb-meta-tier');
      if (dimsEl) dimsEl.textContent = dims;
      if (tierEl) {
        tierEl.textContent = badge;
        tierEl.className = `lb-badge-tier tier-${badge.toLowerCase()}`;
        tierEl.classList.remove('hidden');
      }
      updateLightboxStatus(`✅ Đã upscale xong ảnh ${badge} (${dims}) qua ${data.servedByNodeName || 'TunU3080'} và lưu vào hội thoại!`, 'success');
    }
    showToast(`✅ Đã upscale xong ảnh ${badge} và lưu vào hội thoại!`, 'success');
    if (typeof fetchChatState === 'function') await fetchChatState({ force: true });
  } catch (err) {
    updateLightboxStatus(`❌ Upscale ${targetResolution} thất bại: ${err?.message || 'Lỗi không xác định'}`, 'error');
    showToast(`❌ Upscale ${targetResolution} thất bại: ${err?.message || ''}`, 'error');
  } finally {
    setLightboxActionsLocked(false);
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origTxt || `✨ ${targetResolution}`; }
  }
};

window.triggerChatMediaAnimateI2v = async function (imageUrl, promptHint = '', btnEl = null) {
  if (!imageUrl) return;
  const origTxt = btnEl?.textContent || '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ I2V...'; }
  setLightboxActionsLocked(true);
  updateLightboxStatus('⏳ Đang tạo Video I2V (Wan 2.2 TI2V-5B) trên TunU3080...', 'loading');
  showToast('🎬 Đang tạo Video (I2V) bằng Wan 2.2 TI2V-5B...');
  try {
    const activeProf = typeof getActiveChatMemoryProfile === 'function' ? getActiveChatMemoryProfile() : 'default';
    const convId = resolveActiveConversationIdForMedia();
    const res = await fetch('/api/image-engine/animate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({
        imageUrl,
        prompt: String(promptHint || '').trim(),
        conversationId: convId,
        profileSlug: activeProf,
        appendToChat: true
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok || !(data.videoUrl || data.imageUrl)) throw new Error(data?.error || `HTTP ${res.status}`);
    const videoUrl = data.videoUrl || data.imageUrl;
    const lbBox = document.getElementById('chat-media-lightbox');
    if (lbBox && !lbBox.classList.contains('hidden')) {
      window.openChatMediaLightbox(videoUrl, 'Video I2V (Wan 2.2 TI2V-5B)', { kind: 'video' });
      updateLightboxStatus(`✅ Đã tạo xong Video I2V qua ${data.servedByNodeName || 'TunU3080'} và lưu vào hội thoại!`, 'success');
    }
    showToast('✅ Đã tạo xong Video I2V và lưu vào hội thoại!', 'success');
    if (typeof fetchChatState === 'function') await fetchChatState({ force: true });
  } catch (err) {
    updateLightboxStatus(`❌ Tạo Video I2V thất bại: ${err?.message || 'Lỗi không xác định'}`, 'error');
    showToast(`❌ Tạo Video I2V thất bại: ${err?.message || ''}`, 'error');
  } finally {
    setLightboxActionsLocked(false);
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origTxt || '🎬 I2V'; }
  }
};

window.triggerChatLightboxUpscale = function (targetResolution, btnEl) {
  return window.triggerChatMediaUpscale(chatLightboxState.url, targetResolution, btnEl);
};

window.triggerChatLightboxI2v = function (btnEl) {
  const inp = document.getElementById('lb-i2v-prompt');
  return window.triggerChatMediaAnimateI2v(chatLightboxState.url, inp?.value || '', btnEl);
};

// Escape closes Lightbox; wheel zooms; double-click toggles Fit/100%
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    const box = document.getElementById('chat-media-lightbox');
    if (box && !box.classList.contains('hidden')) window.closeChatMediaLightbox();
  }
});
document.getElementById('chat-media-lightbox-stage')?.addEventListener('wheel', (ev) => {
  if (chatLightboxState.kind === 'video') return;
  const box = document.getElementById('chat-media-lightbox');
  if (!box || box.classList.contains('hidden')) return;
  ev.preventDefault();
  window.stepChatLightboxZoom(ev.deltaY < 0 ? 0.2 : -0.2);
}, { passive: false });
document.getElementById('chat-media-lightbox-img')?.addEventListener('dblclick', () => {
  window.setChatLightboxZoomMode(chatLightboxState.zoomMode === 'fit' ? '100' : 'fit');
});

function renderPendingChatAttachments() {
  const bar = document.getElementById('chat-attachments-bar');
  if (!bar) return;
  if (pendingChatAttachments.length === 0) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML = pendingChatAttachments.map((a, idx) => {
    const thumbSrc = a.previewUrl || (a.kind === 'image' ? a.url : (a.thumbUrl || ''));
    const safeName = esc(a.name || (a.kind === 'video' ? 'video' : 'image'));
    const mediaHtml = thumbSrc
      ? `<img class="att-tile-img" src="${esc(thumbSrc)}" alt="${safeName}" ${a.url && a.kind === 'image' ? `onclick="openChatMediaLightbox('${esc(a.url)}', '${safeName}')"` : ''} />`
      : `<div class="att-tile-video-icon">🎬</div>`;
    const badgeTxt = a.error
      ? '⚠️ Lỗi'
      : a.kind === 'video'
        ? (a.frameCount ? `${a.frameCount} khung` : (a.durationSec ? `${Math.round(a.durationSec)}s` : 'VIDEO'))
        : 'IMG';
    return `
      <div class="att-tile${a.error ? ' is-error' : ''}" title="${safeName}${a.error ? ` — ${esc(a.error)}` : ''}">
        ${mediaHtml}
        <span class="att-tile-badge">${esc(badgeTxt)}</span>
        ${a.uploading ? '<div class="att-tile-spinner">⏳</div>' : ''}
        <button type="button" class="att-tile-remove" onclick="removePendingChatAttachment(${idx})" title="Gỡ bỏ">✕</button>
      </div>`;
  }).join('');
}

window.removePendingChatAttachment = function (idx) {
  const [removed] = pendingChatAttachments.splice(idx, 1);
  if (removed?.previewUrl && String(removed.previewUrl).startsWith('blob:')) {
    try { URL.revokeObjectURL(removed.previewUrl); } catch {}
  }
  renderPendingChatAttachments();
};

const SUPPORTED_MEDIA_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif|svg|tiff?|mp4|m4v|webm|mov|mkv|ogv)$/i;
function isSupportedMediaFile(file) {
  if (!file) return false;
  if (window.TunLinkMobileMedia?.isAcceptedMediaFile) {
    return window.TunLinkMobileMedia.isAcceptedMediaFile(file);
  }
  if (/^image\//i.test(file.type) || /^video\//i.test(file.type)) return true;
  if (!file.type && file.name && SUPPORTED_MEDIA_EXT_RE.test(file.name)) return true;
  if (file.type === 'application/octet-stream' && file.name && SUPPORTED_MEDIA_EXT_RE.test(file.name)) return true;
  if (Number(file.size) > 0 && (!file.type || file.type === 'application/octet-stream')) return true;
  return false;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

async function normalizeImageForUpload(file) {
  if (window.TunLinkMobileMedia?.normalizeImageForMobileUpload) {
    return window.TunLinkMobileMedia.normalizeImageForMobileUpload(file);
  }
  const mime = String(file.type || '').toLowerCase();
  const needsTranscode = /image\/(bmp|x-ms-bmp|tiff|svg\+xml|heic|heif)/i.test(mime) || file.size > 3.5 * 1024 * 1024;
  if (!needsTranscode) {
    return { blob: file, name: file.name || 'image.png', mimeType: mime || 'image/png' };
  }
  return new Promise((resolve) => {
    const objUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const maxSide = 2048;
        const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
        const cw = Math.max(1, Math.round((img.width || 1) * scale));
        const ch = Math.max(1, Math.round((img.height || 1) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        canvas.getContext('2d').drawImage(img, 0, 0, cw, ch);
        const outMime = /png/i.test(mime) ? 'image/png' : 'image/jpeg';
        canvas.toBlob((outBlob) => {
          try { URL.revokeObjectURL(objUrl); } catch {}
          if (outBlob && outBlob.size > 0) {
            const base = (file.name || 'pasted-image').replace(/\.[^.]+$/, '');
            resolve({ blob: outBlob, name: `${base}.${outMime === 'image/png' ? 'png' : 'jpg'}`, mimeType: outMime });
          } else {
            resolve({ blob: file, name: file.name || 'image.png', mimeType: mime || 'image/png' });
          }
        }, outMime, 0.9);
      } catch {
        try { URL.revokeObjectURL(objUrl); } catch {}
        resolve({ blob: file, name: file.name || 'image.png', mimeType: mime || 'image/png' });
      }
    };
    img.onerror = () => {
      try { URL.revokeObjectURL(objUrl); } catch {}
      resolve({ blob: file, name: file.name || 'image.png', mimeType: mime || 'image/png' });
    };
    img.src = objUrl;
  });
}

function flashChatComposerPaste() {
  const form = document.getElementById('chat-form');
  if (form) {
    form.classList.remove('composer-paste-flash');
    void form.offsetWidth;
    form.classList.add('composer-paste-flash');
  }
  try { chatInput?.focus(); } catch {}
}

async function extractVideoKeyframesForChat(file, maxFrames = 4) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    video.src = url;
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      try { URL.revokeObjectURL(url); } catch {}
      resolve(res);
    };
    const timer = setTimeout(() => finish({ durationSec: 0, width: 0, height: 0, frames: [] }), 15000);
    video.addEventListener('error', () => {
      clearTimeout(timer);
      finish({ durationSec: 0, width: 0, height: 0, frames: [] });
    });
    video.addEventListener('loadedmetadata', async () => {
      const durationSec = Number.isFinite(video.duration) ? Number(video.duration) : 0;
      const vw = video.videoWidth || 640;
      const vh = video.videoHeight || 360;
      const scale = vw > 960 ? (960 / vw) : 1;
      const cw = Math.max(1, Math.round(vw * scale));
      const ch = Math.max(1, Math.round(vh * scale));
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d');
      const ratios = durationSec >= 1.5 ? [0.1, 0.35, 0.6, 0.85].slice(0, maxFrames) : [0];
      const frames = [];
      for (const r of ratios) {
        const ts = durationSec > 0 ? Math.min(Math.max(0, durationSec - 0.05), durationSec * r) : 0;
        await new Promise((resSeek) => {
          const onSeeked = () => {
            video.removeEventListener('seeked', onSeeked);
            resSeek();
          };
          video.addEventListener('seeked', onSeeked);
          try {
            video.currentTime = ts;
          } catch {
            video.removeEventListener('seeked', onSeeked);
            resSeek();
          }
          setTimeout(() => {
            video.removeEventListener('seeked', onSeeked);
            resSeek();
          }, 2500);
        });
        try {
          ctx.drawImage(video, 0, 0, cw, ch);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
          frames.push({ mimeType: 'image/jpeg', dataBase64: dataUrl, timestampSec: Number(ts.toFixed(2)) });
        } catch {}
      }
      clearTimeout(timer);
      finish({ durationSec, width: vw, height: vh, frames });
    });
  });
}

async function uploadLocalMediaPathForChat(filePath) {
  const clean = String(filePath || '').trim();
  if (!clean) return false;
  const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const isVid = /\.(mp4|m4v|webm|mov|mkv|ogv)$/i.test(clean);
  const shortName = clean.split(/[\\/]/).pop() || (isVid ? 'video' : 'image');
  pendingChatAttachments.push({ tempId, kind: isVid ? 'video' : 'image', name: shortName, uploading: true });
  uploadingChatMediaCount += 1;
  renderPendingChatAttachments();
  flashChatComposerPaste();
  try {
    const res = await fetch('/api/chat/attachments/from-local-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath: clean })
    });
    const data = await res.json().catch(() => ({}));
    const idx = pendingChatAttachments.findIndex((x) => x.tempId === tempId);
    if (!res.ok || !data?.attachment) {
      if (idx !== -1) pendingChatAttachments.splice(idx, 1);
      showToast(`❌ ${data?.error || 'Không đọc được file ảnh/video từ đường dẫn vừa dán.'}`);
      return false;
    }
    if (idx !== -1) pendingChatAttachments[idx] = data.attachment;
    else pendingChatAttachments.push(data.attachment);
    return true;
  } catch (err) {
    const idx = pendingChatAttachments.findIndex((x) => x.tempId === tempId);
    if (idx !== -1) pendingChatAttachments.splice(idx, 1);
    showToast(`❌ Lỗi đọc media cục bộ: ${err?.message || 'Không xác định'}`);
    return false;
  } finally {
    uploadingChatMediaCount = Math.max(0, uploadingChatMediaCount - 1);
    renderPendingChatAttachments();
  }
}

async function uploadChatMediaFiles(fileList) {
  const rawList = Array.from(fileList || []);
  const files = rawList.filter((f) => isSupportedMediaFile(f));
  if (rawList.length > 0 && files.length === 0) {
    showToast('⚠️ Định dạng ảnh hoặc video không được hỗ trợ.');
    return;
  }
  if (files.length === 0) return;
  flashChatComposerPaste();
  for (const rawFile of files.slice(0, 6)) {
    const isVideo = window.TunLinkMobileMedia?.isVideoMediaFile
      ? window.TunLinkMobileMedia.isVideoMediaFile(rawFile)
      : (/^video\//i.test(rawFile.type) || /\.(mp4|m4v|webm|mov|mkv|ogv)$/i.test(rawFile.name || ''));
    const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    let localPreview = '';
    if (!isVideo) {
      try { localPreview = URL.createObjectURL(rawFile); } catch {}
    }
    pendingChatAttachments.push({
      tempId,
      kind: isVideo ? 'video' : 'image',
      name: rawFile.name || (isVideo ? 'clip.mp4' : 'pasted-image.png'),
      size: rawFile.size || 0,
      previewUrl: localPreview,
      uploading: true
    });
    uploadingChatMediaCount += 1;
    renderPendingChatAttachments();

    try {
      let uploadBlob = rawFile;
      let uploadName = rawFile.name || (isVideo ? 'clip.mp4' : 'pasted-image.png');
      let uploadMime = rawFile.type || '';
      let videoInfo = { durationSec: 0, width: 0, height: 0, frames: [] };
      if (isVideo) {
        videoInfo = await extractVideoKeyframesForChat(rawFile, 4);
      } else {
        const norm = await normalizeImageForUpload(rawFile);
        uploadBlob = norm.blob;
        uploadName = norm.name;
        uploadMime = norm.mimeType;
      }

      let res;
      const profileHdrs = typeof getChatProfileHeaders === 'function' ? getChatProfileHeaders() : {};
      if (!isVideo && uploadBlob.size <= 10 * 1024 * 1024) {
        const dataBase64 = await blobToDataUrl(uploadBlob);
        res = await fetch('/api/chat/attachments/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...profileHdrs },
          body: JSON.stringify({
            name: uploadName,
            mimeType: uploadMime || 'image/jpeg',
            dataBase64
          })
        });
      } else {
        const qs = new URLSearchParams({
          name: uploadName,
          mimeType: uploadMime || (isVideo ? 'video/mp4' : 'image/jpeg'),
          ...(videoInfo.durationSec ? { durationSec: String(videoInfo.durationSec) } : {}),
          ...(videoInfo.width ? { width: String(videoInfo.width) } : {}),
          ...(videoInfo.height ? { height: String(videoInfo.height) } : {})
        });
        let binBody = uploadBlob;
        if (uploadBlob && typeof uploadBlob.arrayBuffer === 'function') {
          try { binBody = await uploadBlob.arrayBuffer(); } catch {}
        }
        res = await fetch(`/api/chat/attachments/upload?${qs.toString()}`, {
          method: 'POST',
          headers: {
            'Content-Type': uploadMime || 'application/octet-stream',
            'X-Attachment-Mime': uploadMime || '',
            'X-Attachment-Name': encodeURIComponent(uploadName),
            ...profileHdrs
          },
          body: binBody
        });
      }

      const data = await res.json().catch(() => ({}));
      const idx = pendingChatAttachments.findIndex((x) => x.tempId === tempId);
      if (!res.ok || !data?.attachment) {
        if (idx !== -1) {
          pendingChatAttachments[idx].uploading = false;
          pendingChatAttachments[idx].error = data?.error || `HTTP ${res.status}`;
        }
        showToast(`❌ ${data?.error || 'Không tải lên được tệp đính kèm.'}`);
        continue;
      }
      let att = data.attachment;
      if (isVideo && videoInfo.frames.length > 0) {
        const fRes = await fetch(`/api/chat/attachments/${encodeURIComponent(att.id)}/frames`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            frames: videoInfo.frames,
            durationSec: videoInfo.durationSec,
            width: videoInfo.width,
            height: videoInfo.height
          })
        });
        const fData = await fRes.json().catch(() => ({}));
        if (fRes.ok && fData?.attachment) att = fData.attachment;
      }
      if (localPreview) {
        try { URL.revokeObjectURL(localPreview); } catch {}
      }
      if (idx !== -1) pendingChatAttachments[idx] = att;
      else pendingChatAttachments.push(att);
    } catch (err) {
      const idx = pendingChatAttachments.findIndex((x) => x.tempId === tempId);
      if (idx !== -1) {
        pendingChatAttachments[idx].uploading = false;
        pendingChatAttachments[idx].error = err?.message || 'Lỗi mạng';
      }
      showToast(`❌ Lỗi tải media: ${err?.message || 'Không xác định'}`);
    } finally {
      uploadingChatMediaCount = Math.max(0, uploadingChatMediaCount - 1);
      renderPendingChatAttachments();
    }
  }
}

function isLocalPasteCapable() {
  if (isLocalClient) return true;
  if (typeof window !== 'undefined') {
    if (window.__TUNLINK_DESKTOP__?.isDesktop) return true;
    const h = String(window.location.hostname || '').toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]') return true;
  }
  return false;
}

function isDesktopClientBrowser() {
  if (typeof window !== 'undefined' && window.__TUNLINK_DESKTOP__?.isDesktop) return true;
  const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '';
  return !/(android|iphone|ipad|ipod|mobile)/i.test(ua);
}

let lastMediaPasteHandledAt = 0;
let osClipboardPasteInFlight = false;

async function uploadDataUrlAsChatAttachment({ dataBase64, mimeType = 'image/png', fileName = 'clipboard-image.png' }) {
  const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  pendingChatAttachments.push({
    tempId,
    kind: 'image',
    name: fileName,
    previewUrl: dataBase64,
    uploading: true
  });
  uploadingChatMediaCount += 1;
  renderPendingChatAttachments();
  flashChatComposerPaste();
  try {
    const res = await fetch('/api/chat/attachments/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: fileName, mimeType, dataBase64 })
    });
    const data = await res.json().catch(() => ({}));
    const idx = pendingChatAttachments.findIndex((x) => x.tempId === tempId);
    if (!res.ok || !data?.attachment) {
      if (idx !== -1) {
        pendingChatAttachments[idx].uploading = false;
        pendingChatAttachments[idx].error = data?.error || `HTTP ${res.status}`;
      }
      showToast(`❌ ${data?.error || 'Không tải lên được ảnh từ Clipboard.'}`);
      return false;
    }
    if (idx !== -1) pendingChatAttachments[idx] = data.attachment;
    else pendingChatAttachments.push(data.attachment);
    return true;
  } catch (err) {
    const idx = pendingChatAttachments.findIndex((x) => x.tempId === tempId);
    if (idx !== -1) {
      pendingChatAttachments[idx].uploading = false;
      pendingChatAttachments[idx].error = err?.message || 'Lỗi mạng';
    }
    showToast(`❌ Lỗi tải ảnh: ${err?.message || 'Không xác định'}`);
    return false;
  } finally {
    uploadingChatMediaCount = Math.max(0, uploadingChatMediaCount - 1);
    renderPendingChatAttachments();
  }
}

async function uploadOsClipboardMediaForChat({ showNotFoundToast = false } = {}) {
  if ((!isLocalPasteCapable() && !isDesktopClientBrowser()) || osClipboardPasteInFlight) return false;
  osClipboardPasteInFlight = true;
  try {
    // 1. Native TunLink Desktop GTK3 / WebView IPC clipboard bridge (works even on remote Hub URLs)
    if (typeof window !== 'undefined' && typeof window.__TUNLINK_DESKTOP__?.readClipboardMedia === 'function') {
      try {
        const bridgeClip = await window.__TUNLINK_DESKTOP__.readClipboardMedia();
        if (bridgeClip?.found && bridgeClip.dataBase64) {
          lastMediaPasteHandledAt = Date.now();
          return await uploadDataUrlAsChatAttachment(bridgeClip);
        }
      } catch {}
    }

    // 2. Same-origin local TunLink daemon
    if (isLocalPasteCapable()) {
      try {
        const res = await fetch('/api/chat/attachments/from-clipboard', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.found && data?.attachment) {
          lastMediaPasteHandledAt = Date.now();
          pendingChatAttachments.push(data.attachment);
          renderPendingChatAttachments();
          flashChatComposerPaste();
          return true;
        }
      } catch {}
    }

    // 3. Trusted Local Companion at 127.0.0.1:48788 when opened via remote Hub (e.g. https://hub.example.com)
    if (isDesktopClientBrowser() && !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(String(window.location.hostname || '').toLowerCase())) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2500);
      try {
        const compRes = await fetch('http://127.0.0.1:48788/api/chat/attachments/from-clipboard', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ returnBase64: true }),
          signal: ctrl.signal
        });
        clearTimeout(timer);
        const compData = await compRes.json().catch(() => ({}));
        if (compRes.ok && compData?.found && compData?.dataBase64) {
          lastMediaPasteHandledAt = Date.now();
          return await uploadDataUrlAsChatAttachment(compData);
        }
      } catch {
        clearTimeout(timer);
      }
    }

    if (showNotFoundToast) {
      if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
        try {
          const clipItems = await navigator.clipboard.read();
          const readFiles = [];
          for (const ci of clipItems) {
            const imgType = ci.types.find((t) => /^image\//i.test(t));
            if (imgType) {
              const blob = await ci.getType(imgType);
              const ext = (imgType.split('/')[1] || 'png').split('+')[0];
              readFiles.push(new File([blob], `clipboard-${Date.now()}.${ext}`, { type: imgType }));
            }
          }
          if (readFiles.length > 0) {
            lastMediaPasteHandledAt = Date.now();
            uploadChatMediaFiles(readFiles);
            return true;
          }
        } catch {}
      }
      showToast('ℹ️ Clipboard hiện không có hình ảnh (hãy copy ảnh trước rồi bấm 📋 hoặc Ctrl+V).');
    }
  } finally {
    osClipboardPasteInFlight = false;
  }
  return false;
}

function extractClipboardMedia(e) {
  const dt = e?.clipboardData;
  const files = [];
  if (dt) {
    for (const item of Array.from(dt.items || [])) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f && isSupportedMediaFile(f)) files.push(f);
      }
    }
    if (files.length === 0 && dt.files?.length) {
      for (const f of Array.from(dt.files)) {
        if (isSupportedMediaFile(f)) files.push(f);
      }
    }
    // Check pasted HTML <img src="data:image/..."> (e.g. copied image from browser / VS Code / Antigravity)
    if (files.length === 0 && dt.types?.includes('text/html')) {
      const html = dt.getData('text/html') || '';
      const imgMatch = /<img[^>]+src=["'](data:image\/[^"']+)["']/i.exec(html);
      if (imgMatch && imgMatch[1]) {
        try {
          const [metaPart, b64] = imgMatch[1].split(',');
          const mime = (metaPart.match(/^data:([^;]+)/i)?.[1]) || 'image/png';
          const bin = atob(b64);
          const u8 = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) u8[i] = bin.charCodeAt(i);
          const ext = (mime.split('/')[1] || 'png').split('+')[0];
          files.push(new File([u8], `clipboard-image.${ext}`, { type: mime }));
        } catch {}
      }
    }
  }
  const uriRaw = dt ? (dt.getData('text/uri-list') || dt.getData('text/plain') || '').trim() : '';
  const firstUriLine = uriRaw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#')) || '';
  const localPathMatch = (isLocalPasteCapable() && files.length === 0 && firstUriLine && SUPPORTED_MEDIA_EXT_RE.test(firstUriLine.replace(/^["']|["']$/g, '').trim()))
    ? firstUriLine
    : '';
  return { files, localPath: localPathMatch, hasAnyText: Boolean(uriRaw) };
}

async function handleChatPasteEvent(e) {
  const { files, localPath, hasAnyText } = extractClipboardMedia(e);
  if (files.length > 0) {
    lastMediaPasteHandledAt = Date.now();
    e.preventDefault();
    uploadChatMediaFiles(files);
    return true;
  }
  if (localPath && (/^(file:\/\/|\/|[A-Za-z]:[\\/]|\\\\)/i.test(localPath.replace(/^["']|["']$/g, '').trim()))) {
    lastMediaPasteHandledAt = Date.now();
    e.preventDefault();
    uploadLocalMediaPathForChat(localPath);
    return true;
  }
  // Async Clipboard API fallback when OS clipboard holds an image without populating clipboardData.items
  if (!hasAnyText && navigator.clipboard && typeof navigator.clipboard.read === 'function') {
    try {
      const clipItems = await navigator.clipboard.read();
      const readFiles = [];
      for (const ci of clipItems) {
        const imgType = ci.types.find((t) => /^image\//i.test(t));
        if (imgType) {
          const blob = await ci.getType(imgType);
          const ext = (imgType.split('/')[1] || 'png').split('+')[0];
          readFiles.push(new File([blob], `clipboard-${Date.now()}.${ext}`, { type: imgType }));
        }
      }
      if (readFiles.length > 0) {
        lastMediaPasteHandledAt = Date.now();
        uploadChatMediaFiles(readFiles);
        return true;
      }
    } catch {}
  }
  // Native OS clipboard fallback (GTK3 / Wayland / X11 / Local Companion)
  if (!hasAnyText && (isLocalPasteCapable() || isDesktopClientBrowser())) {
    const ok = await uploadOsClipboardMediaForChat();
    if (ok) return true;
  }
  return false;
}

document.getElementById('btn-attach-media')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    document.getElementById('chat-media-input')?.click();
  }
});
document.getElementById('btn-paste-clipboard')?.addEventListener('click', () => {
  uploadOsClipboardMediaForChat({ showNotFoundToast: true });
});
document.getElementById('chat-media-input')?.addEventListener('change', (e) => {
  if (e.target.files?.length) {
    uploadChatMediaFiles(e.target.files);
    e.target.value = '';
  }
});

const chatFormEl = document.getElementById('chat-form');
const chatStreamEl = document.getElementById('chat-stream');
const chatDropOverlay = document.getElementById('chat-drop-overlay');
let dropDragCounter = 0;
for (const dropZone of [chatFormEl, chatStreamEl]) {
  if (!dropZone) continue;
  dropZone.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dropDragCounter += 1;
    chatFormEl?.classList.add('composer-drop-active');
    chatDropOverlay?.classList.remove('hidden');
  });
  dropZone.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    chatFormEl?.classList.add('composer-drop-active');
    chatDropOverlay?.classList.remove('hidden');
  });
  dropZone.addEventListener('dragleave', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dropDragCounter = Math.max(0, dropDragCounter - 1);
    if (dropDragCounter === 0) {
      chatFormEl?.classList.remove('composer-drop-active');
      chatDropOverlay?.classList.add('hidden');
    }
  });
  dropZone.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    dropDragCounter = 0;
    chatFormEl?.classList.remove('composer-drop-active');
    chatDropOverlay?.classList.add('hidden');
    uploadChatMediaFiles(e.dataTransfer.files);
  });
}

chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    document.getElementById('chat-form').requestSubmit();
  }
});
chatInput.addEventListener('input', () => {
  if (clearDraftArmed) resetClearDraftConfirm();
  syncChatInputHeight();
});
chatInput.addEventListener('paste', (e) => {
  handleChatPasteEvent(e).then((handled) => {
    if (!handled) setTimeout(syncChatInputHeight, 0);
  });
});
// Document-level Antigravity-style paste: paste images anywhere in /chat even when focus isn't inside chatInput!
document.addEventListener('paste', (e) => {
  if (e.defaultPrevented) return;
  const loginView = document.getElementById('login-view');
  if (loginView && !loginView.classList.contains('hidden')) return;
  const active = document.activeElement;
  if (active === chatInput) return;
  if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.isContentEditable)) return;
  handleChatPasteEvent(e);
});
// Ctrl+V / Cmd+V keydown fallback for GTK WebKit2 / Electron / remote Hub desktop browsers
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (e.key !== 'v' && e.key !== 'V' && e.code !== 'KeyV') return;
  const loginView = document.getElementById('login-view');
  if (loginView && !loginView.classList.contains('hidden')) return;
  const active = document.activeElement;
  if (active && active !== chatInput && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.isContentEditable)) return;
  if (!isLocalPasteCapable() && !isDesktopClientBrowser()) return;
  const triggeredAt = Date.now();
  const beforeVal = chatInput ? chatInput.value : '';
  setTimeout(() => {
    if (lastMediaPasteHandledAt >= triggeredAt - 20) return;
    if (chatInput && chatInput.value !== beforeVal) return;
    uploadOsClipboardMediaForChat();
  }, 90);
});
window.addEventListener('resize', syncChatInputHeight);

const PROMPT_QUEUE_STORAGE_KEY = 'tunlink_chat_prompt_queues_v1';
const ACTIVE_JOB_STATUSES = new Set(['planning', 'running', 'reviewing', 'syncing', 'verifying']);
const TERMINAL_JOB_STATUSES = new Set(['done', 'error', 'failed', 'cancelled', 'warning', 'partial', 'partial_failure', 'completed_with_errors']);
const TERMINAL_SUBTASK_STATUSES = new Set(['done', 'warning', 'error', 'failed', 'cancelled']);

function resolveSwarmJobDisplayStatus(job) {
  const st = String(job?.status || '').trim().toLowerCase();
  const subs = Array.isArray(job?.subtasks) ? job.subtasks : [];
  const hasFailedSub = subs.some((s) => s && (s.status === 'error' || s.status === 'failed'));
  const hasWarnSub = subs.some((s) => s && s.status === 'warning');
  const allSubsTerminal = subs.length > 0 && subs.every((s) => TERMINAL_SUBTASK_STATUSES.has(String(s?.status || '')));
  if (st === 'error' || st === 'failed') return { state: 'error', pillClass: 'pill-err', label: 'Thất bại' };
  if (st === 'warning' || st === 'partial' || st === 'partial_failure' || st === 'completed_with_errors') {
    return { state: 'warning', pillClass: 'pill-warn', label: 'Hoàn tất có lỗi' };
  }
  if (st === 'cancelled') return { state: 'cancelled', pillClass: 'pill-err', label: 'Đã dừng' };
  if (st === 'done') {
    return hasFailedSub
      ? { state: 'warning', pillClass: 'pill-warn', label: 'Hoàn tất có lỗi' }
      : { state: 'done', pillClass: 'pill-done', label: 'Hoàn thành' };
  }
  if (allSubsTerminal && !['reviewing', 'syncing', 'verifying'].includes(st)) {
    const doneCnt = subs.filter((s) => s.status === 'done').length;
    if (doneCnt === 0 && !hasWarnSub && hasFailedSub) return { state: 'error', pillClass: 'pill-err', label: 'Thất bại' };
    if (hasFailedSub || hasWarnSub) return { state: 'warning', pillClass: 'pill-warn', label: 'Hoàn tất có lỗi' };
    return { state: 'done', pillClass: 'pill-done', label: 'Hoàn thành' };
  }
  return { state: 'running', pillClass: 'pill-run', label: 'Đang xử lý...' };
}
let promptQueuesByConv = {};
try {
  promptQueuesByConv = JSON.parse(sessionStorage.getItem(PROMPT_QUEUE_STORAGE_KEY) || '{}') || {};
} catch {
  promptQueuesByConv = {};
}
let optimisticPendingTurn = null;
let wasConvBusy = false;
let queuePausedByStop = false;
let queueAutoDispatching = false;

function savePromptQueues() {
  try {
    sessionStorage.setItem(PROMPT_QUEUE_STORAGE_KEY, JSON.stringify(promptQueuesByConv));
  } catch {}
}

function getConvQueue(convId = activeConversationId || 'conv-default') {
  const key = convId || 'conv-default';
  if (!Array.isArray(promptQueuesByConv[key])) promptQueuesByConv[key] = [];
  return promptQueuesByConv[key];
}

function getActiveConversationJob() {
  if (optimisticPendingTurn && (!activeConversationId || optimisticPendingTurn.convId === activeConversationId)) {
    return { id: optimisticPendingTurn.jobId || '', status: 'running', optimistic: true };
  }
  const jobs = chatState?.jobs || [];
  const convId = activeConversationId || chatState?.activeConversationId || 'conv-default';
  return jobs.find((j) => {
    if (!j || ((j.conversationId || 'conv-default') !== convId)) return false;
    if (j.finishedAt || !ACTIVE_JOB_STATUSES.has(j.status)) return false;
    const subs = Array.isArray(j.subtasks) ? j.subtasks : [];
    const allSubsTerminal = subs.length > 0 && subs.every((s) => TERMINAL_SUBTASK_STATUSES.has(String(s?.status || '')));
    if (allSubsTerminal && !['reviewing', 'syncing', 'verifying'].includes(j.status)) return false;
    return true;
  }) || null;
}

function renderPromptQueueBar() {
  const bar = document.getElementById('chat-queue-bar');
  const countEl = document.getElementById('chat-queue-count');
  const hintEl = document.getElementById('chat-queue-hint');
  const listEl = document.getElementById('chat-queue-list');
  if (!bar || !listEl) return;
  const q = getConvQueue();
  if (q.length === 0) {
    bar.classList.add('hidden');
    listEl.innerHTML = '';
    return;
  }
  bar.classList.remove('hidden');
  if (countEl) countEl.textContent = String(q.length);
  if (hintEl) {
    hintEl.textContent = queuePausedByStop
      ? 'Đã tạm dừng — bấm ⚡ Gửi ngay để chạy tiếp'
      : 'Tự động gửi khi tác vụ hiện tại hoàn thành';
  }
  listEl.innerHTML = q.map((item, idx) => `
    <div class="queue-item" data-queue-id="${esc(item.id)}">
      <div class="queue-item-main">
        <span class="queue-item-idx">#${idx + 1}</span>
        <span class="queue-item-text" title="${esc(item.text)}">${esc(item.text)}</span>
      </div>
      <div class="queue-item-actions">
        <button type="button" class="queue-send-now-btn" onclick="sendQueuedPromptNow('${esc(item.id)}')" title="Dừng tác vụ đang chạy (nếu có) và gửi yêu cầu này ngay">⚡ Gửi ngay</button>
        <button type="button" class="queue-remove-btn" onclick="removeQueuedPrompt('${esc(item.id)}')" title="Xóa khỏi hàng đợi">✕</button>
      </div>
    </div>
  `).join('');
}

function enqueuePrompt(text, { fromVoice = false } = {}) {
  const clean = String(text || '').trim();
  if (!clean) return;
  const q = getConvQueue();
  q.push({
    id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    text: clean,
    fromVoice: Boolean(fromVoice),
    createdAt: new Date().toISOString()
  });
  queuePausedByStop = false;
  savePromptQueues();
  chatInput.value = '';
  lastVoiceRefineUndo = null;
  isRefiningVoice = false;
  refineSeq += 1;
  syncChatInputHeight();
  renderPromptQueueBar();
  showToast(`📥 Đã thêm vào hàng đợi (#${q.length}). Tự động gửi khi xong hoặc bấm "⚡ Gửi ngay".`);
}

window.removeQueuedPrompt = function (itemId) {
  const q = getConvQueue();
  const next = q.filter((x) => x.id !== itemId);
  promptQueuesByConv[activeConversationId || 'conv-default'] = next;
  savePromptQueues();
  renderPromptQueueBar();
};

document.getElementById('btn-queue-clear')?.addEventListener('click', () => {
  promptQueuesByConv[activeConversationId || 'conv-default'] = [];
  savePromptQueues();
  renderPromptQueueBar();
});

async function stopActiveChatJob({ silent = false, jobId = '' } = {}) {
  queuePausedByStop = true;
  if (typeof stopSpeaking === 'function') stopSpeaking();
  const activeJob = getActiveConversationJob();
  const convId = activeConversationId || chatState?.activeConversationId || 'conv-default';
  const staleActiveMsg = !jobId && !activeJob?.id
    ? [...(chatState?.messages || [])]
        .reverse()
        .find((m) => m && m.role === 'assistant' && ((m.conversationId || 'conv-default') === convId) && ACTIVE_JOB_STATUSES.has(String(m.meta?.status || '')))
    : null;
  const targetJobId = String(jobId || activeJob?.id || staleActiveMsg?.jobId || '').trim();
  optimisticPendingTurn = null;
  try {
    const res = await fetch('/api/chat/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId: targetJobId,
        conversationId: activeConversationId || ''
      })
    });
    if (res.ok && !silent) {
      showToast('⏹️ Đã dừng Local AI.');
    }
  } catch (err) {
    if (!silent) showToast(`❌ Không dừng được: ${err?.message || 'Lỗi mạng'}`);
  }
  lastMsgFingerprint = '';
  await fetchChatState();
  syncComposerRunState();
}

window.sendQueuedPromptNow = async function (itemId) {
  const convKey = activeConversationId || 'conv-default';
  const q = getConvQueue(convKey);
  const idx = q.findIndex((x) => x.id === itemId);
  if (idx === -1) return;
  const [item] = q.splice(idx, 1);
  promptQueuesByConv[convKey] = q;
  savePromptQueues();
  queuePausedByStop = false;
  renderPromptQueueBar();

  const busy = getActiveConversationJob();
  if (busy) {
    await stopActiveChatJob({ silent: true });
  }
  await submitChatMessage(item.text, { fromVoice: item.fromVoice, forceNow: true });
};

function syncComposerRunState() {
  const activeJob = getActiveConversationJob();
  const isBusy = Boolean(activeJob);
  const stopBtn = document.getElementById('btn-stop-ai');
  const sendBtn = document.getElementById('btn-send');
  if (stopBtn) stopBtn.classList.toggle('hidden', !isBusy);
  if (sendBtn) {
    sendBtn.disabled = false;
    sendBtn.textContent = isBusy ? '📥 Xếp hàng đợi' : 'Gửi tin';
    sendBtn.title = isBusy
      ? 'Thêm tin nhắn vào hàng đợi (chờ xong tự gửi, hoặc bấm ⚡ Gửi ngay)'
      : 'Gửi tin nhắn';
  }
  renderPromptQueueBar();

  if (wasConvBusy && !isBusy && !queuePausedByStop && !queueAutoDispatching) {
    const convKey = activeConversationId || 'conv-default';
    const q = getConvQueue(convKey);
    if (q.length > 0) {
      const next = q.shift();
      promptQueuesByConv[convKey] = q;
      savePromptQueues();
      renderPromptQueueBar();
      queueAutoDispatching = true;
      Promise.resolve(submitChatMessage(next.text, { fromVoice: next.fromVoice, forceNow: true }))
        .finally(() => { queueAutoDispatching = false; });
    }
  }
  wasConvBusy = isBusy;
}

window.resumeChatJob = async function (jobId, conversationId = '') {
  try {
    const res = await fetch('/api/chat/resume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId, conversationId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    if (typeof showToast === 'function') showToast('▶️ Đang tiếp tục hoàn thành công việc từ checkpoint...');
    if (typeof fetchChatState === 'function') fetchChatState();
  } catch (err) {
    if (typeof showToast === 'function') showToast(`⚠️ Không thể tiếp tục: ${err.message}`);
  }
};

document.getElementById('btn-stop-ai')?.addEventListener('click', () => stopActiveChatJob());

async function submitChatMessage(rawText, { fromVoice = false, forceNow = false, attachmentsOverride = null } = {}) {
  const text = String(rawText || '').trim();
  if (!Array.isArray(attachmentsOverride) && uploadingChatMediaCount > 0) {
    showToast('⏳ Đang tải ảnh/video lên — đợi 1 giây rồi gửi lại...');
    return;
  }
  const rawList = Array.isArray(attachmentsOverride) ? attachmentsOverride : pendingChatAttachments;
  const attachmentsToSend = rawList.filter((a) => a && a.id && !a.uploading && !a.error);
  if (!text && attachmentsToSend.length === 0) {
    chatInput?.focus();
    return;
  }

  if (!forceNow && getActiveConversationJob()) {
    enqueuePrompt(text || '🖼️ Đã gửi media đính kèm', { fromVoice });
    return;
  }

  queuePausedByStop = false;
  const mode = document.getElementById('sel-mode')?.value || 'swarm';
  let leadAi = null;
  try { leadAi = JSON.parse(document.getElementById('sel-lead-ai')?.value || 'null'); } catch {}
  let proj = { hostNodeId: '', projectId: '' };
  try { proj = JSON.parse(document.getElementById('sel-project')?.value || '{}'); } catch {}
  const nasFolder = document.getElementById('sel-chat-nas-folder')?.value || '';
  const allyChoice = getCurrentProjectAllianceSelection();
  const senderLabel = fromVoice
    ? (isLocalClient ? '🎙️ Bạn (Giọng nói máy tính)' : '🎙️ Bạn (Giọng nói điện thoại)')
    : (isLocalClient ? 'Bạn (PC)' : 'Bạn (Điện thoại)');
  const displayUserText = text || (attachmentsToSend.some((a) => a.kind === 'video') ? '🎬 Đã gửi video đính kèm' : '🖼️ Đã gửi hình ảnh đính kèm');

  // Optimistic instant prompt + live AI placeholder rendering BEFORE network fetch
  const nowIso = new Date().toISOString();
  const optConvId = activeConversationId || chatState?.activeConversationId || 'conv-default';
  const optUserMsg = {
    id: `opt-u-${Date.now()}`,
    conversationId: optConvId,
    role: 'user',
    sender: senderLabel,
    text: displayUserText,
    attachments: attachmentsToSend,
    createdAt: nowIso
  };
  const optBotMsg = {
    id: `opt-a-${Date.now()}`,
    conversationId: optConvId,
    role: 'assistant',
    sender: `🤖 ${leadAi?.model || 'Local AI'}`,
    text: '⏳ Đang tiếp nhận yêu cầu và phân tích...',
    createdAt: nowIso,
    meta: {
      status: 'running',
      steps: [{ id: 'analyze', title: '🧠 Tiếp nhận yêu cầu', status: 'running', detail: '' }]
    }
  };
  optimisticPendingTurn = { convId: optConvId, userMsg: optUserMsg, assistantMsg: optBotMsg, createdAt: Date.now() };
  userJustSentScrollLock = true;
  pinnedToLatest = true;
  if (chatState && Array.isArray(chatState.messages)) {
    chatState.messages = [...chatState.messages, optUserMsg, optBotMsg];
    lastMsgFingerprint = '';
    renderMessages(chatState.messages, chatState.jobs || []);
  }

  if (!Array.isArray(attachmentsOverride)) {
    pendingChatAttachments = [];
    renderPendingChatAttachments();
  }
  chatInput.value = '';
  lastVoiceRefineUndo = null;
  isRefiningVoice = false;
  refineSeq += 1;
  syncChatInputHeight();
  syncComposerRunState();
  pinnedToLatest = true;
  scrollToLatest(true);

  try {
    const activeProf = getActiveChatMemoryProfile();
    const handoffPrefix = (pendingStudioHandoff && (pendingStudioHandoff.studioFile || pendingStudioHandoff.studioProduct))
      ? `[Ngữ cảnh từ ${STUDIO_PRODUCT_LABELS[pendingStudioHandoff.studioProduct] || 'Studio'}${pendingStudioHandoff.projectName || pendingStudioHandoff.projectId ? ` | Dự án: ${pendingStudioHandoff.projectName || pendingStudioHandoff.projectId}` : ''}${pendingStudioHandoff.studioFile ? ` | File: ${pendingStudioHandoff.studioFile}${pendingStudioHandoff.studioFilePath ? ` (${pendingStudioHandoff.studioFilePath})` : ''}` : ''}]\n\n`
      : '';
    const outgoingText = handoffPrefix ? `${handoffPrefix}${text}` : text;
    const res = await fetch('/api/chat/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getChatProfileHeaders(activeProf)
      },
      body: JSON.stringify({
        text: outgoingText,
        attachments: attachmentsToSend,
        mode,
        leadAi,
        hostNodeId: proj.hostNodeId || '',
        projectId: proj.projectId || '',
        nasFolder,
        conversationId: activeConversationId || (forceEmptyNewConv ? '__new__' : ''),
        profileSlug: activeProf,
        profileId: activeProf,
        memoryProfile: getActiveChatMemoryProfile(),
        requestAlliance: allyChoice.enabled,
        allianceScope: allyChoice.scope,
        allianceGroupId: allyChoice.groupId,
        sender: fromVoice
          ? (isLocalClient ? '🎙️ Bạn (Giọng nói máy tính)' : '🎙️ Bạn (Giọng nói điện thoại)')
          : undefined
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      optimisticPendingTurn = null;
      if (chatState && Array.isArray(chatState.messages)) {
        chatState.messages = chatState.messages.filter((m) => m.id !== optUserMsg.id && m.id !== optBotMsg.id);
        lastMsgFingerprint = '';
        renderMessages(chatState.messages, chatState.jobs || []);
      }
      if (res.status === 401 && typeof showLogin === 'function') {
        showLogin(data.error || 'Phiên đăng nhập đã hết hạn, vui lòng mở khóa lại.');
      }
      showToast(`❌ ${data.error || `Lỗi gửi tin (HTTP ${res.status})`}`);
      chatInput.value = text;
      syncChatInputHeight();
      syncComposerRunState();
      return;
    }
    optimisticPendingTurn = null;
    if (pendingStudioHandoff) {
      pendingStudioHandoff = null;
      studioHandoffApplied = false;
      renderStudioHandoffBar();
    }
    if (data.conversation?.id) {
      forceEmptyNewConv = false;
      activeConversationId = data.conversation.id;
      saveActiveConversationForWorkspace(getActiveWorkspaceKey(), activeConversationId);
    }
    if (fromVoice || voiceCallActive) {
      waitingVoiceJobId = data.job?.id || null;
      updateVoiceUi();
    }
    lastMsgFingerprint = '';
    lastUpdatesFingerprint = '';
    lastWorkspaceTreeFingerprint = '';
    const keepStickAfterSend = userJustSentScrollLock || pinnedToLatest;
    await fetchChatState();
    if (keepStickAfterSend) {
      scrollToLatest(true);
      userJustSentScrollLock = false;
    }
  } catch (err) {
    optimisticPendingTurn = null;
    if (chatState && Array.isArray(chatState.messages)) {
      chatState.messages = chatState.messages.filter((m) => m.id !== optUserMsg.id && m.id !== optBotMsg.id);
      lastMsgFingerprint = '';
      renderMessages(chatState.messages, chatState.jobs || []);
    }
    chatInput.value = text;
    syncChatInputHeight();
    showToast(`❌ Không gửi được tin nhắn: ${err?.message || 'Lỗi kết nối máy chủ'}`);
  } finally {
    syncComposerRunState();
  }
}

document.getElementById('chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  await submitChatMessage(chatInput.value, { fromVoice: false });
});

// =====================================================================
// FULLSCREEN WORKSPACE, RESIZABLE RIGHT DOCK & CUSTOMIZABLE MODULES
// =====================================================================
const CHAT_DOCK_STORAGE_KEY = 'tunlink_chat_right_dock_v1';
const CHAT_QP_STORAGE_KEY = 'tunlink_chat_quick_prompts_v1';
const CHAT_SCRATCH_STORAGE_KEY = 'tunlink_chat_scratchpad_v1';

const CHAT_MODULE_CATALOG = [
  {
    id: 'mod-daily-task',
    icon: '📅',
    title: 'Daily Task AI (Tự động hóa)',
    desc: 'Lập lịch nhiệm vụ theo prompt, khung giờ hoạt động và hoàn cảnh (máy rảnh, yêu cầu worker, yêu cầu sửa từ bên ngoài).',
    defaultOn: true
  },
  {
    id: 'mod-live-workers',
    icon: '🖥️',
    title: 'Máy & Worker trực tiếp',
    desc: 'Theo dõi máy đang rảnh hay đang chạy, GPU/VRAM, mô hình đang nạp và giao việc nhanh.',
    defaultOn: true
  },
  {
    id: 'mod-quick-prompts',
    icon: '⚡',
    title: 'Prompt nhanh & Mẫu lệnh',
    desc: 'Lưu các câu lệnh workflow dùng thường xuyên để điền hoặc gửi 1 chạm.',
    defaultOn: true
  },
  {
    id: 'mod-live-matrix',
    icon: '🗺️',
    title: 'Ma trận Hoạt động AI',
    desc: 'Xem luồng trao đổi & xử lý trực tiếp giữa các máy ngay trong cột phải.',
    defaultOn: false
  },
  {
    id: 'mod-ai-bus',
    icon: '📡',
    title: 'AI Bus & Yêu cầu sửa',
    desc: 'Luồng tin nhắn giữa các AI/worker, lỗi đang mở và gửi yêu cầu trực tiếp lên Bus.',
    defaultOn: false
  },
  {
    id: 'mod-worklog',
    icon: '📋',
    title: 'Nhật ký Công việc AI',
    desc: 'Tổng hợp kết quả công việc gần nhất của các AI trong hệ thống.',
    defaultOn: false
  },
  {
    id: 'mod-scratchpad',
    icon: '📝',
    title: 'Ghi chú & Prompt nháp',
    desc: 'Nháp ý tưởng workflow và chuyển nhanh thành tin nhắn Chat hoặc Daily Task.',
    defaultOn: false
  },
  {
    id: 'mod-model-catalog',
    icon: '🧠',
    title: 'Danh mục Model AI sống (App & Tài khoản)',
    desc: 'Danh sách model còn hoạt động theo từng ứng dụng (Antigravity, Claude, Gemini, Codex, OpenCode, API, Ollama) & tài khoản đăng nhập, tự chặn model đã khai tử.',
    defaultOn: true
  }
];

const DEFAULT_QUICK_PROMPTS = [
  {
    id: 'qp-status',
    title: '📊 Kiểm tra sức khỏe cụm máy',
    text: 'Kiểm tra tình trạng tất cả máy AI, CPU/RAM/GPU, các mô hình Ollama đang chạy và báo cáo nếu có máy nào cần chú ý.'
  },
  {
    id: 'qp-idle-review',
    title: '🔍 Rà soát việc tồn & tối ưu code',
    text: 'Rà soát nhanh các hạng mục còn tồn đọng hoặc lỗi tiềm ẩn trong dự án hiện tại, đề xuất danh sách ưu tiên ngắn gọn.'
  },
  {
    id: 'qp-worker-sync',
    title: '🤝 Tổng hợp tiến độ các Worker',
    text: 'Tổng hợp các cập nhật mới nhất từ AI Bus và Worklog của các worker, chỉ ra điểm nghẽn nếu có.'
  }
];

const CHAT_DOCK_WS_STORAGE_KEY = 'tunlink_chat_right_dock_by_ws_v2';
const CHAT_QP_WS_PREFIX = 'tunlink_chat_qp_ws_v2:';
const CHAT_SCRATCH_WS_PREFIX = 'tunlink_chat_scratch_ws_v2:';
const CHAT_CONV_BY_WS_KEY = 'tunlink_chat_conv_by_ws_v1';
const CHAT_CONV_BY_PROFILE_WS_KEY = 'tunlink_chat_conv_by_profile_ws_v1';

function getActiveWorkspaceKey() {
  const ap = getActiveWorkspaceProject();
  return ap ? `${ap.hostNodeId}:${ap.projectId}` : '';
}

function getSavedConvMap() {
  try {
    const parsed = JSON.parse(localStorage.getItem(CHAT_CONV_BY_WS_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function getSavedProfileConvMap() {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(CHAT_CONV_BY_PROFILE_WS_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveActiveConversationForWorkspace(wsKey, convId, profileSlug = '') {
  const cleanProf = String(profileSlug || getActiveChatMemoryProfile() || 'default').trim().toLowerCase() || 'default';
  const k = `${cleanProf}::${wsKey || '__global__'}`;
  try {
    const pMap = getSavedProfileConvMap();
    if (convId) pMap[k] = convId;
    else delete pMap[k];
    sessionStorage.setItem(CHAT_CONV_BY_PROFILE_WS_KEY, JSON.stringify(pMap));
  } catch {}
  if (cleanProf === 'default') {
    try {
      const map = getSavedConvMap();
      if (convId) map[wsKey || '__global__'] = convId;
      else delete map[wsKey || '__global__'];
      localStorage.setItem(CHAT_CONV_BY_WS_KEY, JSON.stringify(map));
    } catch {}
  }
}

function getSavedConversationForWorkspace(wsKey, profileSlug = '') {
  const cleanProf = String(profileSlug || getActiveChatMemoryProfile() || 'default').trim().toLowerCase() || 'default';
  const k = `${cleanProf}::${wsKey || '__global__'}`;
  const pMap = getSavedProfileConvMap();
  if (pMap[k]) return pMap[k];
  if (cleanProf === 'default') {
    const map = getSavedConvMap();
    return map[wsKey || '__global__'] || '';
  }
  return '';
}

function syncConversationUrlForProfile(validConvId = '') {
  try {
    const url = new URL(window.location.href);
    let changed = false;
    for (const key of ['chatId', 'conversationId']) {
      if (url.searchParams.has(key)) {
        const cur = url.searchParams.get(key) || '';
        if (!validConvId) {
          url.searchParams.delete(key);
          changed = true;
        } else if (cur !== validConvId) {
          url.searchParams.set(key, validConvId);
          changed = true;
        }
      }
    }
    if (url.hash && /(?:^|[&#?])(chatId|conversationId)=/i.test(url.hash)) {
      const rawHash = url.hash.replace(/^#/, '');
      const hParams = new URLSearchParams(rawHash);
      for (const key of ['chatId', 'conversationId']) {
        if (hParams.has(key)) {
          if (!validConvId) hParams.delete(key);
          else hParams.set(key, validConvId);
          changed = true;
        }
      }
      const nextHash = hParams.toString();
      url.hash = nextHash ? `#${nextHash}` : '';
    }
    if (changed) {
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
  } catch {}
}

function getDefaultDockConfig(isProject = false) {
  if (isProject) {
    return {
      activeIds: ['mod-daily-task', 'mod-live-workers', 'mod-quick-prompts', 'mod-scratchpad'],
      foldedIds: [],
      collapsed: false,
      width: 390
    };
  }
  return {
    activeIds: CHAT_MODULE_CATALOG.filter((m) => m.defaultOn).map((m) => m.id),
    foldedIds: [],
    collapsed: false,
    width: 390
  };
}

function loadAllDockConfigs() {
  try {
    const raw = JSON.parse(localStorage.getItem(CHAT_DOCK_WS_STORAGE_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function loadDockConfig(wsKey = '') {
  const validIds = new Set(CHAT_MODULE_CATALOG.map((m) => m.id));
  const map = loadAllDockConfigs();
  const key = wsKey || '__global__';
  const raw = map[key];
  if (!raw || !Array.isArray(raw.activeIds)) {
    return getDefaultDockConfig(Boolean(wsKey));
  }
  return {
    activeIds: [...new Set(raw.activeIds.filter((id) => validIds.has(id)))],
    foldedIds: Array.isArray(raw.foldedIds) ? raw.foldedIds.filter((id) => validIds.has(id)) : [],
    collapsed: Boolean(raw.collapsed),
    width: Math.max(290, Math.min(620, Number(raw.width) || 390))
  };
}

let currentDockWorkspaceKey = '__init__';
let dockConfig = loadDockConfig('');

function saveDockConfig() {
  try {
    const wsKey = currentDockWorkspaceKey === '__init__' ? '' : currentDockWorkspaceKey;
    const map = loadAllDockConfigs();
    map[wsKey || '__global__'] = dockConfig;
    localStorage.setItem(CHAT_DOCK_WS_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

function syncRightDockToWorkspace() {
  const activeProj = getActiveWorkspaceProject();
  const wsKey = activeProj ? `${activeProj.hostNodeId}:${activeProj.projectId}` : '';

  const subEl = document.getElementById('dock-scope-subtitle');
  if (subEl) {
    subEl.classList.toggle('is-project', Boolean(activeProj));
    subEl.textContent = activeProj
      ? `📁 Riêng dự án: ${activeProj.projectName}`
      : '🖥️ Chế độ theo Máy (Ngoài dự án)';
    subEl.title = activeProj
      ? `Cột Module phải đang tải riêng theo dự án ${activeProj.projectName} (${activeProj.hostNodeName})`
      : 'Cột Module phải đang ở chế độ ngoài dự án (theo máy)';
  }

  if (wsKey !== currentDockWorkspaceKey) {
    currentDockWorkspaceKey = wsKey;
    dockConfig = loadDockConfig(wsKey);
    applyDockLayout();

    // Reload per-project Scratchpad & Quick Prompts cleanly!
    const scratchEl = document.getElementById('dock-scratchpad-input');
    if (scratchEl) {
      scratchEl.value = localStorage.getItem(`${CHAT_SCRATCH_WS_PREFIX}${wsKey || '__global__'}`) || '';
      scratchEl.placeholder = activeProj
        ? `Ghi chú riêng cho dự án "${activeProj.projectName}" (tự động lưu riêng theo dự án)...`
        : 'Viết ghi chú workflow theo máy hoặc prompt nháp tại đây (tự động lưu)...';
    }
    renderQuickPromptsModule();
    lastDailyFingerprint = '';
    lastDockAuxFingerprint = '';
  }
}

function applyDockLayout() {
  const shell = document.getElementById('chat-view');
  const container = document.getElementById('chat-dock-modules');
  const emptyNotice = document.getElementById('dock-empty-notice');
  const countBadge = document.getElementById('right-dock-count-badge');
  const menuDockBtn = document.getElementById('btn-menu-right-dock');

  document.documentElement.style.setProperty('--right-dock-width', `${dockConfig.width}px`);

  if (shell) {
    shell.classList.toggle('right-collapsed', Boolean(dockConfig.collapsed));
  }
  const expandPill = document.getElementById('btn-chat-right-dock-expand');
  if (expandPill) {
    const isNarrow = window.innerWidth <= 1120;
    const dockOpenNarrow = Boolean(document.getElementById('chat-right-dock')?.classList.contains('mobile-open'));
    const showPill = isNarrow ? !dockOpenNarrow : Boolean(dockConfig.collapsed);
    expandPill.classList.toggle('hidden', !showPill);
  }
  try {
    localStorage.setItem('tunlink_chat_right_dock_collapsed', dockConfig.collapsed ? '1' : '0');
  } catch {}
  if (menuDockBtn) {
    const isOpen = !dockConfig.collapsed;
    menuDockBtn.classList.toggle('active-item', isOpen);
    setMenuItemLabel(menuDockBtn, '🧩', isOpen ? 'Cột Module phải: Đang mở' : 'Cột Module phải: Đang ẩn');
  }
  if (countBadge) {
    countBadge.textContent = String(dockConfig.activeIds.length);
  }
  syncMobileSheetState();

  if (!container) return;
  const modMap = new Map();
  container.querySelectorAll('.dock-mod[data-mod-id]').forEach((el) => {
    modMap.set(el.dataset.modId, el);
  });

  // Hide all first
  for (const el of modMap.values()) {
    el.classList.add('hidden');
  }

  // Append active modules in user-chosen order
  for (const id of dockConfig.activeIds) {
    const el = modMap.get(id);
    if (!el) continue;
    el.classList.remove('hidden');
    const isFolded = dockConfig.foldedIds.includes(id);
    el.classList.toggle('folded', isFolded);
    const foldBtn = el.querySelector('.mod-fold');
    if (foldBtn) foldBtn.textContent = isFolded ? '+' : '−';
    container.appendChild(el);
  }

  if (emptyNotice) {
    emptyNotice.classList.toggle('hidden', dockConfig.activeIds.length > 0);
  }
}

function toggleRightDock(forceState = null) {
  const isNarrow = window.innerWidth <= 1120;
  const dockEl = document.getElementById('chat-right-dock');
  const backdrop = document.getElementById('menu-backdrop');
  if (isNarrow) {
    const willOpen = forceState !== null ? Boolean(forceState) : !dockEl?.classList.contains('mobile-open');
    document.getElementById('chat-menu-aside')?.classList.remove('open');
    document.getElementById('chat-workspace-aside')?.classList.remove('mobile-open');
    dockEl?.classList.toggle('mobile-open', willOpen);
    backdrop?.classList.toggle('hidden', !willOpen);
    syncChatDrawerMenuLabels();
    return;
  }
  dockConfig.collapsed = forceState !== null ? !forceState : !dockConfig.collapsed;
  saveDockConfig();
  applyDockLayout();
  syncChatDrawerMenuLabels();
}

function renderModulePickerModal() {
  const listEl = document.getElementById('chat-mod-picker-list');
  if (!listEl) return;
  listEl.innerHTML = CHAT_MODULE_CATALOG.map((m) => {
    const isOn = dockConfig.activeIds.includes(m.id);
    return `
      <div class="mod-picker-item ${isOn ? 'is-on' : ''}">
        <div class="mod-picker-info">
          <strong>${m.icon} ${esc(m.title)}</strong>
          <span>${esc(m.desc)}</span>
        </div>
        <button type="button" class="btn btn-xs ${isOn ? 'btn-danger' : 'btn-accent'}" onclick="toggleChatModule('${esc(m.id)}')">
          ${isOn ? '✕ Gỡ' : '➕ Gắn'}
        </button>
      </div>`;
  }).join('');
}

window.toggleChatModule = function (modId) {
  const idx = dockConfig.activeIds.indexOf(modId);
  if (idx >= 0) {
    dockConfig.activeIds.splice(idx, 1);
  } else {
    dockConfig.activeIds.push(modId);
    if (dockConfig.collapsed && window.innerWidth > 1120) {
      dockConfig.collapsed = false;
    }
  }
  saveDockConfig();
  applyDockLayout();
  renderModulePickerModal();
  if (chatState) {
    lastDockAuxFingerprint = '';
    renderDockAuxModules(chatState);
  }
};

function openModulePickerModal() {
  renderModulePickerModal();
  document.getElementById('chat-mod-picker-modal')?.classList.remove('hidden');
  closeMobileMenu();
}

function closeModulePickerModal() {
  document.getElementById('chat-mod-picker-modal')?.classList.add('hidden');
}

function initDockInteractions() {
  // Collapse left Menu điều khiển column by default on desktop unless user explicitly expanded it ('0')
  const savedLeft = localStorage.getItem('tunlink_chat_left_collapsed');
  if (window.innerWidth > 860 && savedLeft !== '0') {
    document.getElementById('chat-view')?.classList.add('left-collapsed');
  } else if (window.innerWidth > 860 && savedLeft === '0') {
    document.getElementById('chat-view')?.classList.remove('left-collapsed');
  }

  applyDockLayout();

  document.getElementById('btn-toggle-right-dock')?.addEventListener('click', () => toggleRightDock());
  document.getElementById('btn-close-right-dock')?.addEventListener('click', () => toggleRightDock(false));
  document.getElementById('btn-chat-right-dock-expand')?.addEventListener('click', () => toggleRightDock(true));
  document.getElementById('btn-menu-right-dock')?.addEventListener('click', () => {
    closeMobileMenu();
    toggleRightDock();
  });

  document.getElementById('btn-open-chat-mod-picker')?.addEventListener('click', openModulePickerModal);
  document.getElementById('btn-menu-module-picker')?.addEventListener('click', openModulePickerModal);
  document.getElementById('btn-dock-empty-add')?.addEventListener('click', openModulePickerModal);
  document.getElementById('btn-close-mod-picker')?.addEventListener('click', closeModulePickerModal);
  document.getElementById('btn-done-mod-picker')?.addEventListener('click', closeModulePickerModal);
  document.getElementById('chat-mod-picker-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'chat-mod-picker-modal') closeModulePickerModal();
  });
  document.getElementById('btn-reset-dock-mods')?.addEventListener('click', () => {
    dockConfig = getDefaultDockConfig();
    saveDockConfig();
    applyDockLayout();
    renderModulePickerModal();
    showToast('↺ Đã khôi phục bố cục Module mặc định!');
  });

  // Browser native fullscreen toggle
  const toggleBrowserFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      showToast('⚠️ Trình duyệt không cho phép chuyển chế độ toàn màn hình.');
    }
  };
  document.getElementById('btn-fullscreen-toggle')?.addEventListener('click', toggleBrowserFullscreen);
  document.getElementById('btn-menu-fullscreen')?.addEventListener('click', () => {
    closeMobileMenu();
    toggleBrowserFullscreen();
  });
  document.addEventListener('fullscreenchange', () => {
    const isFs = Boolean(document.fullscreenElement);
    const hdrBtn = document.getElementById('btn-fullscreen-toggle');
    if (hdrBtn) hdrBtn.textContent = isFs ? '🗗 Thoát Full' : '⛶ Full';
    const menuBtn = document.getElementById('btn-menu-fullscreen');
    if (menuBtn) setMenuItemLabel(menuBtn, isFs ? '🗗' : '⛶', isFs ? 'Thoát toàn màn hình' : 'Toàn màn hình trình duyệt');
  });

  // Drag-and-drop & up/down/fold/remove inside Right Module Dock
  const container = document.getElementById('chat-dock-modules');
  let draggedModId = null;

  container?.addEventListener('click', (e) => {
    const modEl = e.target.closest('.dock-mod[data-mod-id]');
    if (!modEl) return;
    const modId = modEl.dataset.modId;

    if (e.target.closest('.mod-remove')) {
      dockConfig.activeIds = dockConfig.activeIds.filter((id) => id !== modId);
      saveDockConfig();
      applyDockLayout();
      showToast('Đã gỡ module khỏi cột phải (có thể gắn lại bằng nút ➕ Module).');
      return;
    }
    if (e.target.closest('.mod-fold')) {
      const idx = dockConfig.foldedIds.indexOf(modId);
      if (idx >= 0) dockConfig.foldedIds.splice(idx, 1);
      else dockConfig.foldedIds.push(modId);
      saveDockConfig();
      applyDockLayout();
      return;
    }
    if (e.target.closest('.mod-up')) {
      const idx = dockConfig.activeIds.indexOf(modId);
      if (idx > 0) {
        [dockConfig.activeIds[idx - 1], dockConfig.activeIds[idx]] = [dockConfig.activeIds[idx], dockConfig.activeIds[idx - 1]];
        saveDockConfig();
        applyDockLayout();
      }
      return;
    }
    if (e.target.closest('.mod-down')) {
      const idx = dockConfig.activeIds.indexOf(modId);
      if (idx >= 0 && idx < dockConfig.activeIds.length - 1) {
        [dockConfig.activeIds[idx + 1], dockConfig.activeIds[idx]] = [dockConfig.activeIds[idx], dockConfig.activeIds[idx + 1]];
        saveDockConfig();
        applyDockLayout();
      }
    }
  });

  container?.addEventListener('dragstart', (e) => {
    const modEl = e.target.closest('.dock-mod[data-mod-id]');
    if (!modEl) return;
    // Allow drag only when dragging from header/handle (avoid interfering with text selection in inputs)
    if (['INPUT', 'TEXTAREA', 'SELECT', 'OPTION'].includes(e.target.tagName)) {
      e.preventDefault();
      return;
    }
    draggedModId = modEl.dataset.modId;
    modEl.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  });

  container?.addEventListener('dragover', (e) => {
    if (!draggedModId) return;
    e.preventDefault();
    const targetEl = e.target.closest('.dock-mod[data-mod-id]');
    container.querySelectorAll('.dock-mod.drag-over').forEach((el) => el.classList.remove('drag-over'));
    if (targetEl && targetEl.dataset.modId !== draggedModId) {
      targetEl.classList.add('drag-over');
    }
  });

  container?.addEventListener('drop', (e) => {
    if (!draggedModId) return;
    e.preventDefault();
    const targetEl = e.target.closest('.dock-mod[data-mod-id]');
    container.querySelectorAll('.dock-mod.drag-over').forEach((el) => el.classList.remove('drag-over'));
    if (!targetEl || targetEl.dataset.modId === draggedModId) return;
    const fromIdx = dockConfig.activeIds.indexOf(draggedModId);
    const toIdx = dockConfig.activeIds.indexOf(targetEl.dataset.modId);
    if (fromIdx >= 0 && toIdx >= 0) {
      dockConfig.activeIds.splice(fromIdx, 1);
      dockConfig.activeIds.splice(toIdx, 0, draggedModId);
      saveDockConfig();
      applyDockLayout();
    }
  });

  container?.addEventListener('dragend', () => {
    draggedModId = null;
    container.querySelectorAll('.dock-mod').forEach((el) => el.classList.remove('dragging', 'drag-over'));
  });

  // Resizable right dock width via drag divider
  const resizer = document.getElementById('right-dock-resizer');
  let resizing = false;
  resizer?.addEventListener('mousedown', (e) => {
    if (window.innerWidth <= 1120) return;
    resizing = true;
    resizer.classList.add('dragging');
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!resizing) return;
    const newWidth = Math.max(290, Math.min(620, window.innerWidth - e.clientX));
    dockConfig.width = Math.round(newWidth);
    document.documentElement.style.setProperty('--right-dock-width', `${dockConfig.width}px`);
  });
  window.addEventListener('mouseup', () => {
    if (!resizing) return;
    resizing = false;
    resizer?.classList.remove('dragging');
    document.body.style.userSelect = '';
    saveDockConfig();
  });

  // Scratchpad auto-save & quick actions (isolated per Project / Workspace!)
  const scratchEl = document.getElementById('dock-scratchpad-input');
  if (scratchEl) {
    const initKey = getActiveWorkspaceKey() || '__global__';
    scratchEl.value = localStorage.getItem(`${CHAT_SCRATCH_WS_PREFIX}${initKey}`) || '';
    scratchEl.addEventListener('input', () => {
      try {
        const wsKey = getActiveWorkspaceKey() || '__global__';
        localStorage.setItem(`${CHAT_SCRATCH_WS_PREFIX}${wsKey}`, scratchEl.value);
      } catch {}
    });
  }
  document.getElementById('btn-scratch-to-chat')?.addEventListener('click', () => {
    const val = (scratchEl?.value || '').trim();
    if (!val) return showToast('Ghi chú đang trống.');
    fillPrompt(val);
    showToast('✅ Đã đưa ghi chú vào ô nhập Chat!');
  });
  document.getElementById('btn-scratch-to-daily')?.addEventListener('click', () => {
    const val = (scratchEl?.value || '').trim();
    openDailyTaskModal(null, val);
  });
  document.getElementById('btn-scratch-clear')?.addEventListener('click', () => {
    if (!scratchEl) return;
    scratchEl.value = '';
    const wsKey = getActiveWorkspaceKey() || '__global__';
    localStorage.setItem(`${CHAT_SCRATCH_WS_PREFIX}${wsKey}`, '');
  });

  // Quick prompts custom list
  renderQuickPromptsModule();
  document.getElementById('btn-qp-toggle-add')?.addEventListener('click', () => {
    document.getElementById('qp-add-form')?.classList.toggle('hidden');
  });
  document.getElementById('qp-add-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = document.getElementById('qp-new-title')?.value.trim();
    const text = document.getElementById('qp-new-text')?.value.trim();
    if (!title || !text) return;
    const list = loadQuickPrompts();
    list.unshift({ id: `qp-${Date.now()}`, title, text });
    saveQuickPrompts(list);
    document.getElementById('qp-new-title').value = '';
    document.getElementById('qp-new-text').value = '';
    document.getElementById('qp-add-form')?.classList.add('hidden');
    renderQuickPromptsModule();
    showToast('✅ Đã lưu mẫu Prompt nhanh!');
  });

  // Dock AI Bus submit form
  document.getElementById('dock-bus-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const channel = document.getElementById('dock-bus-channel')?.value || 'worker';
    const from = document.getElementById('dock-bus-from')?.value.trim() || 'chat-user';
    const msgInput = document.getElementById('dock-bus-msg');
    const rawContent = msgInput?.value.trim() || '';
    if (!rawContent) return;
    const activeProj = getActiveWorkspaceProject();
    const content = activeProj ? `[${activeProj.projectName}] ${rawContent}` : rawContent;
    try {
      const res = await fetch('/api/chat/bus', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel, from, content })
      });
      const data = await safeReadJson(res);
      if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không gửi được AI Bus'}`);
      msgInput.value = '';
      const triggered = data.tickResult?.triggered?.length || 0;
      showToast(triggered > 0 ? `📡 Đã gửi lên Bus & kích hoạt ${triggered} Daily Task!` : '📡 Đã gửi tin lên AI Bus!');
      lastDockAuxFingerprint = '';
      lastDailyFingerprint = '';
      fetchChatState();
    } catch (err) {
      showToast(`❌ ${err.message}`);
    }
  });
}

function getDefaultPromptsForWorkspace(activeProj) {
  if (activeProj) {
    return [
      {
        id: 'qp-proj-overview',
        title: `📂 Quét cấu trúc dự án ${activeProj.projectName}`,
        text: `Đọc cấu trúc thư mục dự án "${activeProj.projectName}" (${activeProj.projectPath}), tóm tắt kiến trúc hiện tại và các đầu việc cần ưu tiên.`
      },
      {
        id: 'qp-proj-review',
        title: '🔍 Soát bug & kiểm thử dự án',
        text: `Kiểm tra lỗi cú pháp, bug tiềm ẩn và chạy kiểm thử cho riêng dự án "${activeProj.projectName}", sau đó báo cáo ngắn gọn.`
      }
    ];
  }
  return [...DEFAULT_QUICK_PROMPTS];
}

function loadQuickPrompts() {
  const activeProj = getActiveWorkspaceProject();
  const wsKey = activeProj ? `${activeProj.hostNodeId}:${activeProj.projectId}` : '__global__';
  try {
    const parsed = JSON.parse(localStorage.getItem(`${CHAT_QP_WS_PREFIX}${wsKey}`) || 'null');
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {}
  return getDefaultPromptsForWorkspace(activeProj);
}

function saveQuickPrompts(list) {
  const wsKey = getActiveWorkspaceKey() || '__global__';
  try { localStorage.setItem(`${CHAT_QP_WS_PREFIX}${wsKey}`, JSON.stringify(list)); } catch {}
}

function renderQuickPromptsModule() {
  const el = document.getElementById('dock-quick-prompts');
  if (!el) return;
  const list = loadQuickPrompts();
  el.innerHTML = list.map((item) => `
    <div class="qp-item">
      <div class="qp-item-top">
        <span>${esc(item.title)}</span>
        <button type="button" class="mod-icon-btn" title="Xóa mẫu này" onclick="deleteQuickPrompt('${esc(item.id)}')">✕</button>
      </div>
      <div class="qp-item-txt">${esc(item.text)}</div>
      <div class="qp-item-btns">
        <button type="button" class="btn btn-xs btn-ghost" onclick="useQuickPrompt('${esc(item.id)}', false)">✍️ Điền</button>
        <button type="button" class="btn btn-xs btn-primary" onclick="useQuickPrompt('${esc(item.id)}', true)">🚀 Gửi ngay</button>
      </div>
    </div>
  `).join('');
}

window.useQuickPrompt = function (id, autoSend) {
  const item = loadQuickPrompts().find((x) => x.id === id);
  if (!item) return;
  if (autoSend) {
    submitChatMessage(item.text, { fromVoice: false });
  } else {
    fillPrompt(item.text);
  }
};

window.deleteQuickPrompt = function (id) {
  const next = loadQuickPrompts().filter((x) => x.id !== id);
  saveQuickPrompts(next);
  renderQuickPromptsModule();
};

// =====================================================================
// DAILY TASK MODULE UI & API CONTROLLER (Project Scope & Machine Ticks)
// =====================================================================
const CONDITION_LABELS = {
  machines_idle: '💤 Máy rảnh',
  worker_request: '🤖 Worker yêu cầu',
  external_fix: '🔧 Yêu cầu sửa',
  schedule_interval: '⏱️ Định kỳ'
};

let activeDailyFilter = 'scoped'; // scoped (strictly current project or machine mode) | all

function buildUnifiedProjects(roster = []) {
  const byKey = new Map();
  for (const r of roster || []) {
    for (const p of r.projects || []) {
      const wsKey = `${r.nodeId}:${p.id}`;
      byKey.set(wsKey, {
        wsKey,
        hostNodeId: r.nodeId,
        hostNodeName: r.nodeName || r.nodeId,
        platform: r.platform || 'win32',
        online: true,
        projectId: p.id,
        projectName: p.name || p.id,
        projectPath: p.path || ''
      });
    }
  }
  for (const item of chatState?.projectCatalog || []) {
    if (!item?.workspaceKey || byKey.has(item.workspaceKey)) continue;
    byKey.set(item.workspaceKey, {
      wsKey: item.workspaceKey,
      hostNodeId: item.hostNodeId,
      hostNodeName: item.nodeName || item.hostNodeId,
      platform: item.platform || 'win32',
      online: Boolean(item.online),
      projectId: item.projectId,
      projectName: item.projectName || item.projectId,
      projectPath: item.projectPath || ''
    });
  }
  for (const c of chatState?.conversations || []) {
    const wk = c.workspaceKey || '';
    if (!wk || byKey.has(wk)) continue;
    const idx = wk.indexOf(':');
    const hostId = c.hostNodeId || (idx > 0 ? wk.slice(0, idx) : '');
    const projId = c.projectId || (idx > 0 ? wk.slice(idx + 1) : wk);
    if (!hostId || !projId) continue;
    byKey.set(wk, {
      wsKey: wk,
      hostNodeId: hostId,
      hostNodeName: c.nodeName || hostId,
      platform: 'win32',
      online: false,
      projectId: projId,
      projectName: c.projectName || projId,
      projectPath: ''
    });
  }
  return Array.from(byKey.values());
}

function getActiveWorkspaceProject() {
  const sel = document.getElementById('sel-project');
  if (!sel || !sel.value) return null;
  try {
    const parsed = JSON.parse(sel.value);
    if (!parsed?.projectId) return null;
    const roster = chatState?.roster || [];
    const host = roster.find((r) => r.nodeId === parsed.hostNodeId);
    const proj = host?.projects?.find((p) => p.id === parsed.projectId);
    const wsKey = `${parsed.hostNodeId}:${parsed.projectId}`;
    const cat = (chatState?.projectCatalog || []).find((p) => p.workspaceKey === wsKey);
    const convMeta = (chatState?.conversations || []).find((c) => c.workspaceKey === wsKey && (c.projectName || c.nodeName));
    return {
      hostNodeId: parsed.hostNodeId,
      hostNodeName: host?.nodeName || cat?.nodeName || convMeta?.nodeName || parsed.hostNodeId,
      projectId: parsed.projectId,
      projectName: proj?.name || cat?.projectName || convMeta?.projectName || parsed.projectId,
      projectPath: proj?.path || cat?.projectPath || ''
    };
  } catch {
    return null;
  }
}

function getActiveSelectedNodeId() {
  try {
    const leadVal = document.getElementById('sel-lead-ai')?.value;
    if (leadVal) {
      const parsed = JSON.parse(leadVal);
      if (parsed?.nodeId && parsed.nodeId !== '__auto__') return parsed.nodeId;
    }
  } catch {}
  return chatState?.selfNodeId || '';
}

function getDesktopComputersFromRoster() {
  const roster = chatState?.roster || [];
  return roster.filter((r) => r.deviceType !== 'mobile' && r.platform !== 'android');
}

function renderDailyTasksModule(dt) {
  if (!dt) return;
  const activeProj = getActiveWorkspaceProject();
  const computers = getDesktopComputersFromRoster();
  const fp = JSON.stringify({
    tab: activeDailyTab,
    flt: activeDailyFilter,
    ap: activeProj ? `${activeProj.hostNodeId}:${activeProj.projectId}` : '',
    comp: computers.map((c) => [c.nodeId, c.nodeName]),
    s: dt.settings,
    st: dt.status,
    t: (dt.tasks || []).map((x) => [
      x.id, x.enabled, x.title, x.scope, x.projectId, x.hostNodeId,
      x.targetNodeIds, x.startTime, x.endTime, x.inActiveWindow,
      x.lastStatus, x.runsToday, x.readinessText, x.updatedAt
    ]),
    e: (dt.events || []).slice(0, 10).map((x) => [x.id, x.handledByTaskIds?.length || 0]),
    r: (dt.runs || []).slice(0, 12).map((x) => [x.id, x.status, x.finishedAt, x.targetNodeName])
  });
  if (fp === lastDailyFingerprint) return;
  lastDailyFingerprint = fp;

  const st = dt.status || {};
  const enabledMaster = Boolean(dt.settings?.schedulerEnabled);

  const hdrBadge = document.getElementById('dt-header-badge');
  if (hdrBadge) {
    hdrBadge.textContent = enabledMaster
      ? `📅 Daily: ${st.enabledCount || 0} bật${st.runningDailyCount ? ` (⚡${st.runningDailyCount})` : ''}`
      : '📅 Daily: Tắt';
  }

  const masterPill = document.getElementById('dt-master-pill');
  if (masterPill) {
    masterPill.textContent = !enabledMaster ? 'Tắt' : (st.runningDailyCount > 0 ? `⚡ ${st.runningDailyCount} chạy` : `${st.enabledCount || 0} bật`);
    masterPill.className = `pill ${!enabledMaster ? 'pill-muted' : (st.runningDailyCount > 0 ? 'pill-run' : 'pill-done')}`;
  }

  const masterChk = document.getElementById('chk-dt-master');
  if (masterChk) masterChk.checked = enabledMaster;

  const idleChip = document.getElementById('dt-idle-status');
  if (idleChip) {
    idleChip.classList.toggle('is-idle', Boolean(st.isClusterIdle));
    idleChip.textContent = st.isClusterIdle
      ? `💤 Rảnh ${st.idleForMin || 0}p (${st.idleNodeCount}/${st.onlineNodeCount} máy) • ${st.nowTime || ''}`
      : `⚡ Đang bận (${st.idleNodeCount}/${st.onlineNodeCount} rảnh) • ${st.nowTime || ''}`;
  }

  const scopedBtn = document.getElementById('btn-dt-filter-scoped');
  if (scopedBtn) {
    scopedBtn.textContent = activeProj ? `📁 Chỉ ${activeProj.projectName}` : '🖥️ Chỉ theo Máy';
  }

  const allTasks = dt.tasks || [];
  const tasks = allTasks.filter((t) => {
    if (activeDailyFilter === 'scoped') {
      if (activeProj) {
        return t.projectId === activeProj.projectId && (!t.hostNodeId || t.hostNodeId === activeProj.hostNodeId);
      }
      return !t.projectId;
    }
    return true;
  });
  const scopedTaskIds = new Set(tasks.map((t) => t.id));
  const events = dt.events || [];
  const allRuns = dt.runs || [];
  const runs = activeDailyFilter === 'scoped'
    ? allRuns.filter((r) => scopedTaskIds.has(r.taskId) || (activeProj ? r.projectName === activeProj.projectName : !r.projectName))
    : allRuns;

  const cT = document.getElementById('dt-count-tasks');
  const cE = document.getElementById('dt-count-events');
  const cR = document.getElementById('dt-count-runs');
  if (cT) cT.textContent = String(tasks.length);
  if (cE) cE.textContent = String(events.length);
  if (cR) cR.textContent = String(runs.length);

  // Render Task Cards
  const listEl = document.getElementById('dt-task-list');
  if (listEl) {
    if (tasks.length === 0) {
      const emptyHint = activeDailyFilter === 'scoped'
        ? (activeProj
          ? `Chưa có Daily Task nào cho riêng dự án <strong>${esc(activeProj.projectName)}</strong>. Bấm <strong>➕ Thêm Daily Task</strong> để tạo riêng cho dự án này!`
          : 'Chưa có Daily Task nào ở chế độ theo Máy. Bấm <strong>➕ Thêm Daily Task</strong> để tạo!')
        : 'Chưa có Daily Task nào. Bấm <strong>➕ Thêm Daily Task</strong> để tạo!';
      listEl.innerHTML = `<div class="dock-empty">${emptyHint}</div>`;
    } else {
      const roster = chatState?.roster || [];
      const allComputers = computers.length > 0 ? computers : roster;
      listEl.innerHTML = tasks.map((t) => {
        const winLabel = t.startTime === t.endTime ? '24/7' : `${t.startTime}–${t.endTime}`;
        const condChips = (t.conditions || []).map((c) => `<span class="dt-chip cond">${esc(CONDITION_LABELS[c] || c)}</span>`).join('');
        const capLabel = t.maxRunsPerDay > 0 ? `${t.runsToday || 0}/${t.maxRunsPerDay} hôm nay` : `${t.runsToday || 0} lượt`;
        const statusCls = t.lastStatus === 'running' ? 'running' : (t.enabled ? 'enabled' : '');

        let scopeHtml = '';
        if (t.projectId) {
          const hostObj = roster.find((r) => r.nodeId === t.hostNodeId);
          const projObj = hostObj?.projects?.find((p) => p.id === t.projectId);
          const pName = projObj?.name || t.projectName || t.projectId;
          const hName = hostObj?.nodeName || t.hostNodeName || '';
          const pPath = projObj?.path || t.projectPath || '';
          scopeHtml = `
            <div class="dt-scope-banner project" title="${esc(pPath || pName)}">
              <span>📁 Chỉ dự án: <strong>${esc(pName)}</strong>${hName ? ` (${esc(hName)})` : ''}</span>
            </div>`;
        } else {
          const ticked = Array.isArray(t.targetNodeIds) ? t.targetNodeIds : (t.targetNodeId ? [t.targetNodeId] : []);
          const ticksHtml = allComputers.length > 0
            ? allComputers.map((n) => {
                const ic = n.platform === 'linux' ? '🐧' : (n.platform === 'darwin' ? '🍎' : '💻');
                const checked = ticked.includes(n.nodeId);
                return `
                  <label class="dt-mach-tick" title="Tick để chạy Daily Task này trên máy ${esc(n.nodeName)}">
                    <input type="checkbox" ${checked ? 'checked' : ''} onchange="toggleTaskMachineTick('${esc(t.id)}', '${esc(n.nodeId)}', this.checked)" />
                    <span>${ic} ${esc(n.nodeName)}</span>
                  </label>`;
              }).join('')
            : `<span class="hdr-sub">Chưa có máy nào trực tuyến</span>`;
          scopeHtml = `
            <div class="dt-machine-ticks-box">
              <div class="dt-machine-ticks-head">
                <span>🖥️ Máy chạy task này:</span>
                <span>${ticked.length > 0 ? `${ticked.length} máy đã tick` : 'Mặc định: máy đang chọn'}</span>
              </div>
              <div class="dt-machine-ticks-row">${ticksHtml}</div>
            </div>`;
        }

        return `
          <div class="dt-card ${statusCls}">
            <div class="dt-card-top">
              <label class="dt-card-title-row">
                <input type="checkbox" ${t.enabled ? 'checked' : ''} onchange="toggleDailyTaskItem('${esc(t.id)}', this.checked)" />
                <span class="dt-card-title">${esc(t.title)}</span>
              </label>
              <span class="pill ${t.lastStatus === 'running' ? 'pill-run' : (t.lastStatus === 'error' ? 'pill-err' : (t.enabled ? 'pill-done' : 'pill-muted'))}">
                ${t.lastStatus === 'running' ? '⚡ Đang chạy' : (t.enabled ? 'Đang bật' : 'Tắt')}
              </span>
            </div>
            ${scopeHtml}
            <div class="dt-meta-chips">
              <span class="dt-chip ${t.inActiveWindow ? 'in-window' : ''}">🕒 ${esc(winLabel)}</span>
              ${condChips}
              <span class="dt-chip">⏳ ${t.cooldownMin}p</span>
            </div>
            <div class="dt-prompt-preview" title="${esc(t.prompt)}">${esc(t.prompt)}</div>
            <div class="dt-readiness">
              <span>${esc(t.readinessText || '')}</span>
              <span>${esc(capLabel)}</span>
            </div>
            ${t.lastOutputPreview ? `<div class="hdr-sub" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">↳ ${esc(t.lastOutputPreview)}</div>` : ''}
            <div class="dt-card-actions">
              <button type="button" class="btn btn-xs btn-accent" onclick="runDailyTaskNow('${esc(t.id)}')" ${t.lastStatus === 'running' ? 'disabled' : ''}>▶ Chạy ngay</button>
              <button type="button" class="btn btn-xs btn-ghost" onclick="editDailyTask('${esc(t.id)}')">✏️ Sửa</button>
              <button type="button" class="btn btn-xs btn-danger" onclick="deleteDailyTaskItem('${esc(t.id)}')">🗑️</button>
            </div>
          </div>`;
      }).join('');
    }
  }

  // Render Signals / Events
  const evEl = document.getElementById('dt-events-list');
  if (evEl) {
    if (events.length === 0) {
      evEl.innerHTML = `<div class="dock-empty">Chưa có tín hiệu Worker / Yêu cầu sửa nào được gửi vào hàng đợi.</div>`;
    } else {
      evEl.innerHTML = events.slice(0, 15).map((e) => {
        const handled = (e.handledByTaskIds || []).length > 0;
        const ic = e.kind === 'worker_request' ? '🤖' : '🔧';
        return `
          <div class="dt-card">
            <div class="dt-card-top">
              <span class="dt-card-title">${ic} ${esc(e.title)}</span>
              <span class="pill ${handled ? 'pill-done' : 'pill-run'}">${handled ? 'Đã xử lý' : 'Chờ xử lý'}</span>
            </div>
            <div class="hdr-sub">Nguồn: ${esc(e.source)} • ${esc(formatTime(e.createdAt))}</div>
            ${e.detail ? `<div class="dt-prompt-preview">${esc(e.detail)}</div>` : ''}
          </div>`;
      }).join('');
    }
  }

  // Render Run History
  const runsEl = document.getElementById('dt-runs-list');
  if (runsEl) {
    if (runs.length === 0) {
      runsEl.innerHTML = `<div class="dock-empty">Chưa có lượt chạy Daily Task nào.</div>`;
    } else {
      runsEl.innerHTML = runs.slice(0, 20).map((r) => {
        const pillCls = r.status === 'done' ? 'pill-done' : (r.status === 'error' ? 'pill-err' : 'pill-run');
        const stTxt = r.status === 'done' ? '✅ Xong' : (r.status === 'error' ? '❌ Lỗi' : '⏳ Chạy');
        const targetTag = r.projectName ? `📁 ${r.projectName}` : (r.targetNodeName ? `🖥️ ${r.targetNodeName}` : '');
        return `
          <div class="dt-card">
            <div class="dt-card-top">
              <span class="dt-card-title">${esc(r.taskTitle)}</span>
              <span class="pill ${pillCls}">${stTxt}</span>
            </div>
            <div class="hdr-sub">${targetTag ? `${esc(targetTag)} • ` : ''}${esc(r.triggerLabel || r.triggerType)} • ${esc(formatTime(r.startedAt))}</div>
            ${r.summary ? `<div class="dt-prompt-preview">${esc(r.summary)}</div>` : ''}
          </div>`;
      }).join('');
    }
  }
}

function updateDailyScopeModalUi() {
  const isProj = Boolean(document.getElementById('dt-scope-project')?.checked);
  document.getElementById('dt-scope-project-box')?.classList.toggle('hidden', !isProj);
  document.getElementById('dt-scope-machines-box')?.classList.toggle('hidden', isProj);
}

function populateDailyTaskModalSelectors(selectedNodeIds = [], selectedHostNodeId = '', selectedProjectId = '') {
  const roster = chatState?.roster || [];
  const computers = getDesktopComputersFromRoster();
  const listNodes = computers.length > 0 ? computers : roster;

  // Populate multi-machine checkboxes
  const machBox = document.getElementById('dt-f-machines-list');
  if (machBox) {
    const picked = new Set(Array.isArray(selectedNodeIds) ? selectedNodeIds : []);
    if (listNodes.length === 0) {
      machBox.innerHTML = `<span class="hdr-sub">Chưa phát hiện máy trực tuyến.</span>`;
    } else {
      machBox.innerHTML = listNodes.map((r) => {
        const ic = r.platform === 'linux' ? '🐧' : (r.platform === 'darwin' ? '🍎' : '💻');
        return `
          <label class="dt-mach-tick">
            <input type="checkbox" name="dt-target-node" value="${esc(r.nodeId)}" ${picked.has(r.nodeId) ? 'checked' : ''} />
            <span>${ic} ${esc(r.nodeName)}</span>
          </label>`;
      }).join('');
    }
  }

  // Populate project selector
  const projSel = document.getElementById('dt-f-project');
  if (projSel) {
    const opts = ['<option value="">— Chọn dự án cần gán —</option>'];
    for (const r of roster) {
      for (const p of r.projects || []) {
        const val = JSON.stringify({
          hostNodeId: r.nodeId,
          hostNodeName: r.nodeName,
          projectId: p.id,
          projectName: p.name,
          projectPath: p.path
        });
        opts.push(`<option value="${esc(val)}">📁 ${esc(r.nodeName)} / ${esc(p.name)} (${esc(p.path)})</option>`);
      }
    }
    projSel.innerHTML = opts.join('');
    if (selectedHostNodeId && selectedProjectId) {
      const matchOpt = Array.from(projSel.options).find((o) => {
        if (!o.value) return false;
        try {
          const p = JSON.parse(o.value);
          return p.hostNodeId === selectedHostNodeId && p.projectId === selectedProjectId;
        } catch {
          return false;
        }
      });
      projSel.value = matchOpt ? matchOpt.value : '';
    } else {
      projSel.value = '';
    }
  }
}

function openDailyTaskModal(task = null, prefillPrompt = '') {
  const activeProj = getActiveWorkspaceProject();
  const activeNode = getActiveSelectedNodeId();

  document.getElementById('dt-modal-title').textContent = task ? `✏️ Sửa Daily Task: ${task.title}` : '📅 Tạo Daily Task mới';
  document.getElementById('dt-f-id').value = task?.id || '';
  document.getElementById('dt-f-title').value = task?.title || '';
  document.getElementById('dt-f-priority').value = task?.priority || 'normal';
  document.getElementById('dt-f-prompt').value = task?.prompt || prefillPrompt || '';
  document.getElementById('dt-f-start').value = task?.startTime || '08:00';
  document.getElementById('dt-f-end').value = task?.endTime || '22:00';
  document.getElementById('dt-f-idle-min').value = String(task?.idleMinutes ?? 5);
  document.getElementById('dt-f-cooldown').value = String(task?.cooldownMin ?? 60);
  document.getElementById('dt-f-max-day').value = String(task?.maxRunsPerDay ?? 6);
  document.getElementById('dt-f-mode').value = task?.mode || 'auto';
  document.getElementById('dt-f-enabled').checked = task ? Boolean(task.enabled) : true;

  const days = Array.isArray(task?.daysOfWeek) ? task.daysOfWeek : [0, 1, 2, 3, 4, 5, 6];
  document.querySelectorAll('#dt-f-days input[type="checkbox"]').forEach((chk) => {
    chk.checked = days.includes(Number(chk.value));
  });

  const conds = Array.isArray(task?.conditions) ? task.conditions : ['machines_idle'];
  document.querySelectorAll('input[name="dt-cond"]').forEach((chk) => {
    chk.checked = conds.includes(chk.value);
  });

  // Determine default scope: existing task scope OR currently open Chat project OR active machine
  const useProjectScope = task ? Boolean(task.projectId) : Boolean(activeProj);
  const hostId = task ? (task.hostNodeId || '') : (activeProj?.hostNodeId || '');
  const projId = task ? (task.projectId || '') : (activeProj?.projectId || '');
  const tickedMachines = task
    ? (Array.isArray(task.targetNodeIds) ? task.targetNodeIds : (task.targetNodeId ? [task.targetNodeId] : []))
    : (activeNode ? [activeNode] : []);

  const rProj = document.getElementById('dt-scope-project');
  const rMach = document.getElementById('dt-scope-machines');
  if (rProj) rProj.checked = useProjectScope;
  if (rMach) rMach.checked = !useProjectScope;

  populateDailyTaskModalSelectors(tickedMachines, hostId, projId);
  updateDailyScopeModalUi();
  document.getElementById('daily-task-modal')?.classList.remove('hidden');
  closeMobileMenu();
}

function closeDailyTaskModal() {
  document.getElementById('daily-task-modal')?.classList.add('hidden');
}

window.toggleTaskMachineTick = async function (taskId, nodeId, checked) {
  const task = (chatState?.dailyTasks?.tasks || []).find((t) => t.id === taskId);
  if (!task) return;
  const current = new Set(Array.isArray(task.targetNodeIds) ? task.targetNodeIds : (task.targetNodeId ? [task.targetNodeId] : []));
  if (checked) current.add(nodeId);
  else current.delete(nodeId);
  const nextList = Array.from(current);

  try {
    const res = await fetch('/api/chat/daily-tasks/machines', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: taskId, targetNodeIds: nextList })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không cập nhật được máy chạy task'}`);
    lastDailyFingerprint = '';
    if (data.dailyTasks && chatState) {
      chatState.dailyTasks = data.dailyTasks;
      renderDailyTasksModule(data.dailyTasks);
    }
    showToast(nextList.length > 0 ? `✅ Đã gán ${nextList.length} máy chạy Daily Task!` : 'ℹ️ Chưa tick máy cụ thể — sẽ chạy trên máy đang chọn.');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.editDailyTask = function (id) {
  const task = (chatState?.dailyTasks?.tasks || []).find((t) => t.id === id);
  if (!task) return showToast('Không tìm thấy Daily Task này.');
  openDailyTaskModal(task);
};

window.toggleDailyTaskItem = async function (id, enabled) {
  try {
    const res = await fetch('/api/chat/daily-tasks/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, enabled })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Lỗi cập nhật'}`);
    lastDailyFingerprint = '';
    if (data.dailyTasks) {
      if (chatState) chatState.dailyTasks = data.dailyTasks;
      renderDailyTasksModule(data.dailyTasks);
    }
    showToast(enabled ? '✅ Đã bật Daily Task!' : '⏸️ Đã tạm tắt Daily Task.');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.runDailyTaskNow = async function (id) {
  showToast('⏳ Đang kích hoạt chạy Daily Task...');
  try {
    const res = await fetch('/api/chat/daily-tasks/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, activeNodeId: getActiveSelectedNodeId() })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data || data.ok === false) return showToast(`❌ ${data?.error || 'Không chạy được Daily Task'}`);
    lastDailyFingerprint = '';
    lastMsgFingerprint = '';
    const cnt = data.dispatchedCount || 1;
    showToast(cnt > 1 ? `🚀 Đã gửi Daily Task tới ${cnt} máy đã tick!` : '🚀 Đã gửi Daily Task vào luồng xử lý AI!');
    fetchChatState();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.deleteDailyTaskItem = async function (id) {
  if (!confirm('Xóa Daily Task này?')) return;
  try {
    const res = await fetch('/api/chat/daily-tasks/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không xóa được Daily Task'}`);
    lastDailyFingerprint = '';
    if (data.dailyTasks) {
      if (chatState) chatState.dailyTasks = data.dailyTasks;
      renderDailyTasksModule(data.dailyTasks);
    }
    showToast('🗑️ Đã xóa Daily Task.');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

function initDailyTaskControls() {
  document.getElementById('btn-dt-new')?.addEventListener('click', () => openDailyTaskModal(null));
  document.getElementById('btn-dt-add-bottom')?.addEventListener('click', () => openDailyTaskModal(null));
  document.getElementById('btn-menu-daily-new')?.addEventListener('click', () => openDailyTaskModal(null));
  document.getElementById('btn-close-dt-modal')?.addEventListener('click', closeDailyTaskModal);
  document.getElementById('btn-cancel-dt-modal')?.addEventListener('click', closeDailyTaskModal);
  document.getElementById('daily-task-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'daily-task-modal') closeDailyTaskModal();
  });

  // Scope radio toggles inside Daily Task modal
  document.getElementById('dt-scope-project')?.addEventListener('change', updateDailyScopeModalUi);
  document.getElementById('dt-scope-machines')?.addEventListener('change', updateDailyScopeModalUi);
  document.getElementById('btn-dt-tick-all')?.addEventListener('click', () => {
    document.querySelectorAll('input[name="dt-target-node"]').forEach((el) => { el.checked = true; });
  });
  document.getElementById('btn-dt-tick-none')?.addEventListener('click', () => {
    document.querySelectorAll('input[name="dt-target-node"]').forEach((el) => { el.checked = false; });
  });
  document.getElementById('btn-dt-create-project')?.addEventListener('click', () => {
    openProjectBrowserModal({ returnToDailyTaskModal: true });
  });

  // Daily Task scope filter bar
  document.querySelectorAll('.dt-filter-btn[data-dt-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeDailyFilter = btn.dataset.dtFilter || 'all';
      document.querySelectorAll('.dt-filter-btn[data-dt-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      lastDailyFingerprint = '';
      if (chatState?.dailyTasks) renderDailyTasksModule(chatState.dailyTasks);
    });
  });

  document.getElementById('dt-header-badge')?.addEventListener('click', () => {
    if (!dockConfig.activeIds.includes('mod-daily-task')) {
      dockConfig.activeIds.unshift('mod-daily-task');
      saveDockConfig();
      applyDockLayout();
    }
    toggleRightDock(true);
  });

  // Daily Task sub-tabs
  document.querySelectorAll('.dt-tab[data-dt-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeDailyTab = btn.dataset.dtTab || 'tasks';
      document.querySelectorAll('.dt-tab[data-dt-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      document.getElementById('dt-pane-tasks')?.classList.toggle('hidden', activeDailyTab !== 'tasks');
      document.getElementById('dt-pane-events')?.classList.toggle('hidden', activeDailyTab !== 'events');
      document.getElementById('dt-pane-runs')?.classList.toggle('hidden', activeDailyTab !== 'runs');
    });
  });

  // Master auto-run switch
  document.getElementById('chk-dt-master')?.addEventListener('change', async (e) => {
    const schedulerEnabled = Boolean(e.target.checked);
    try {
      const res = await fetch('/api/chat/daily-tasks/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schedulerEnabled })
      });
      const data = await safeReadJson(res);
      if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không cập nhật được bộ lập lịch'}`);
      if (data.dailyTasks) {
        lastDailyFingerprint = '';
        if (chatState) chatState.dailyTasks = data.dailyTasks;
        renderDailyTasksModule(data.dailyTasks);
      }
      showToast(schedulerEnabled ? '🟢 Đã bật bộ lập lịch Daily Task tự động!' : '⏸️ Đã tạm dừng tự động chạy Daily Task.');
    } catch (err) {
      showToast(`❌ ${err?.message || 'Không cập nhật được bộ lập lịch'}`);
    }
  });

  // Manual evaluation tick
  document.getElementById('btn-dt-tick')?.addEventListener('click', async () => {
    showToast('🔄 Đang kiểm tra điều kiện các Daily Task...');
    try {
      const res = await fetch('/api/chat/daily-tasks/tick', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = await safeReadJson(res);
      if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Lỗi kiểm tra'}`);
      const count = data.tickResult?.triggered?.length || 0;
      lastDailyFingerprint = '';
      if (data.dailyTasks && chatState) {
        chatState.dailyTasks = data.dailyTasks;
        renderDailyTasksModule(data.dailyTasks);
      }
      showToast(count > 0 ? `🚀 Đã tự kích hoạt ${count} Daily Task thỏa điều kiện!` : '✅ Đã kiểm tra xong — hiện chưa có task nào tới lượt.');
    } catch (err) {
      showToast(`❌ ${err?.message || 'Lỗi kiểm tra'}`);
    }
  });

  // Time range quick presets inside modal
  document.querySelectorAll('.dt-preset-btn[data-start]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const st = document.getElementById('dt-f-start');
      const en = document.getElementById('dt-f-end');
      if (st) st.value = btn.dataset.start || '08:00';
      if (en) en.value = btn.dataset.end || '22:00';
    });
  });

  // Insert template variables into prompt textarea
  document.querySelectorAll('.dt-var-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ta = document.getElementById('dt-f-prompt');
      if (!ta) return;
      const token = btn.dataset.var || '';
      const start = ta.selectionStart ?? ta.value.length;
      const end = ta.selectionEnd ?? ta.value.length;
      ta.value = ta.value.slice(0, start) + token + ta.value.slice(end);
      ta.focus();
      ta.selectionStart = ta.selectionEnd = start + token.length;
    });
  });

  // Save Daily Task form submit
  document.getElementById('dt-task-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const conditions = Array.from(document.querySelectorAll('input[name="dt-cond"]:checked')).map((el) => el.value);
    if (conditions.length === 0) {
      return showToast('⚠️ Hãy chọn ít nhất 1 hoàn cảnh kích hoạt cho Daily Task!');
    }
    const daysOfWeek = Array.from(document.querySelectorAll('#dt-f-days input[type="checkbox"]:checked')).map((el) => Number(el.value));
    const scope = document.getElementById('dt-scope-project')?.checked ? 'project' : 'machines';

    let hostNodeId = '';
    let hostNodeName = '';
    let projectId = '';
    let projectName = '';
    let projectPath = '';
    let targetNodeIds = [];

    if (scope === 'project') {
      const projVal = document.getElementById('dt-f-project')?.value;
      if (!projVal) {
        return showToast('⚠️ Vui lòng chọn Dự án cần gán (hoặc bấm ➕ Tạo Project mới).');
      }
      try {
        const parsed = JSON.parse(projVal);
        hostNodeId = parsed.hostNodeId || '';
        hostNodeName = parsed.hostNodeName || '';
        projectId = parsed.projectId || '';
        projectName = parsed.projectName || '';
        projectPath = parsed.projectPath || '';
      } catch {}
    } else {
      targetNodeIds = Array.from(document.querySelectorAll('input[name="dt-target-node"]:checked')).map((el) => el.value);
    }

    const payload = {
      id: document.getElementById('dt-f-id')?.value || undefined,
      title: document.getElementById('dt-f-title')?.value.trim(),
      priority: document.getElementById('dt-f-priority')?.value || 'normal',
      prompt: document.getElementById('dt-f-prompt')?.value.trim(),
      scope,
      startTime: document.getElementById('dt-f-start')?.value || '08:00',
      endTime: document.getElementById('dt-f-end')?.value || '22:00',
      daysOfWeek,
      conditions,
      idleMinutes: Number(document.getElementById('dt-f-idle-min')?.value || 5),
      cooldownMin: Number(document.getElementById('dt-f-cooldown')?.value || 60),
      maxRunsPerDay: Number(document.getElementById('dt-f-max-day')?.value ?? 6),
      mode: document.getElementById('dt-f-mode')?.value || 'auto',
      targetNodeIds,
      hostNodeId,
      hostNodeName,
      projectId,
      projectName,
      projectPath,
      enabled: Boolean(document.getElementById('dt-f-enabled')?.checked)
    };

    try {
      const res = await fetch('/api/chat/daily-tasks/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await safeReadJson(res);
      if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không lưu được Daily Task'}`);
      closeDailyTaskModal();
      lastDailyFingerprint = '';
      if (data.dailyTasks && chatState) {
        chatState.dailyTasks = data.dailyTasks;
        renderDailyTasksModule(data.dailyTasks);
      }
      showToast(scope === 'project'
        ? `✅ Đã lưu Daily Task riêng cho dự án "${projectName}"!`
        : '✅ Đã lưu Daily Task theo máy! Bạn có thể tick thêm/bớt máy ngay trên thẻ.');
    } catch (err) {
      showToast(`❌ ${err.message}`);
    }
  });

  // Incoming Worker / External Fix event trigger form
  document.getElementById('dt-event-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const kind = document.getElementById('dt-ev-kind')?.value || 'worker_request';
    const source = document.getElementById('dt-ev-source')?.value.trim() || (kind === 'worker_request' ? 'Worker' : 'Bên ngoài');
    const title = document.getElementById('dt-ev-title')?.value.trim();
    const detail = document.getElementById('dt-ev-detail')?.value.trim();
    if (!title) return;

    try {
      const res = await fetch('/api/chat/daily-tasks/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, source, title, detail, evaluateNow: true })
      });
      const data = await safeReadJson(res);
      if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không gửi được tín hiệu'}`);
      document.getElementById('dt-ev-title').value = '';
      document.getElementById('dt-ev-detail').value = '';
      lastDailyFingerprint = '';
      if (data.dailyTasks && chatState) {
        chatState.dailyTasks = data.dailyTasks;
        renderDailyTasksModule(data.dailyTasks);
      }
      const triggered = data.tickResult?.triggered?.length || 0;
      showToast(triggered > 0
        ? `🚀 Tín hiệu đã kích hoạt ngay ${triggered} Daily Task phù hợp!`
        : '📥 Đã ghi nhận tín hiệu vào hàng đợi Daily Task!');
      fetchChatState();
    } catch (err) {
      showToast(`❌ ${err.message}`);
    }
  });
}

// =====================================================================
// OTHER DOCKED MODULES RENDERERS (Workers, Matrix, AI Bus, Worklog)
// =====================================================================
function renderDockAuxModules(state) {
  const roster = state.roster || [];
  const mat = state.liveMatrix || { nodes: [], flows: [], activeCount: 0, summary: 'Sẵn sàng' };
  const bus = state.busMessages || [];
  const issues = state.openIssues || [];
  const wlog = state.worklog || [];

  const activeProj = getActiveWorkspaceProject();
  const scopedRoster = activeProj
    ? roster.filter((r) => r.nodeId === activeProj.hostNodeId)
    : roster;
  const projMatchText = (txt) => {
    if (!activeProj) return true;
    const hay = String(txt || '').toLowerCase();
    return hay.includes(activeProj.projectName.toLowerCase())
      || hay.includes(activeProj.projectId.toLowerCase())
      || (activeProj.hostNodeName && hay.includes(activeProj.hostNodeName.toLowerCase()));
  };

  const fp = JSON.stringify({
    ap: activeProj ? `${activeProj.hostNodeId}:${activeProj.projectId}` : '',
    r: scopedRoster.map((x) => [x.nodeId, x.activeModel, x.ollamaAvailable, x.clis?.length || 0]),
    m: [(mat.activeCount || 0), (mat.nodes || []).map((n) => [n.nodeId, n.state, n.actionLabel]), (mat.flows || []).slice(0, 6).map((f) => [f.id, f.status])],
    b: bus.slice(0, 10).map((x) => x.id),
    i: issues.slice(0, 6).map((x) => [x.id, x.count]),
    w: wlog.slice(0, 10).map((x) => [x.id, x.status]),
    cat: [state.modelCatalog?.updatedAt || '', state.modelCatalog?.counts?.models || 0, state.modelCatalog?.counts?.deprecated || 0]
  });
  if (fp === lastDockAuxFingerprint) return;
  lastDockAuxFingerprint = fp;

  // 1. Live Workers Module (strictly scoped to Project Host Machine when a Project is open!)
  const workerPill = document.getElementById('dock-workers-pill');
  const workersList = document.getElementById('dock-workers-list');
  const matNodeMap = new Map((mat.nodes || []).map((n) => [n.nodeId, n]));
  if (workerPill) {
    const idleCnt = scopedRoster.filter((r) => matNodeMap.get(r.nodeId)?.state !== 'running').length;
    workerPill.textContent = activeProj ? `★ Máy dự án` : `${idleCnt}/${scopedRoster.length} rảnh`;
    workerPill.className = `pill ${idleCnt > 0 ? 'pill-done' : 'pill-run'}`;
  }
  if (workersList) {
    if (scopedRoster.length === 0) {
      workersList.innerHTML = `<div class="dock-empty">${activeProj ? `Máy chứa dự án (${esc(activeProj.hostNodeName)}) hiện đang offline.` : 'Chưa phát hiện máy AI trực tuyến.'}</div>`;
    } else {
      workersList.innerHTML = scopedRoster.map((r) => {
        const mn = matNodeMap.get(r.nodeId);
        const running = mn?.state === 'running';
        const icon = r.deviceType === 'mobile' || r.platform === 'android' ? '📱' : (r.platform === 'linux' ? '🐧' : '💻');
        return `
          <div class="dock-worker-card ${running ? 'running' : ''}">
            <div class="dock-worker-top">
              <strong>${icon} ${esc(r.nodeName)}${activeProj ? ' ★' : ''}</strong>
              <span class="pill ${running ? 'pill-run' : 'pill-done'}">${running ? '⚡ Đang chạy' : '🟢 Đang rảnh'}</span>
            </div>
            ${activeProj ? `<div class="hdr-sub" style="color:var(--accent-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">📁 ${esc(activeProj.projectPath || activeProj.projectName)}</div>` : ''}
            <div class="dock-worker-sub">
              <span>🧠 ${esc(r.activeModel || (r.clis?.[0] ? `CLI: ${r.clis.join(', ')}` : 'Sẵn sàng'))}</span>
              <span>${r.vramGb ? `${r.vramGb}GB VRAM` : esc(r.gpu || '')}</span>
            </div>
            <div class="dock-worker-sub">
              <span>${esc(mn?.actionLabel || 'Chờ lệnh mới')}</span>
              ${!r.ollamaAvailable && r.deviceType !== 'mobile'
                ? `<button type="button" class="btn btn-xs btn-accent" style="padding:2px 7px;font-size:0.69rem;" onclick="startOllamaOn('${esc(r.nodeId)}')">▶ Bật Ollama</button>`
                : `<button type="button" class="btn btn-xs btn-ghost" style="padding:2px 7px;font-size:0.69rem;" onclick="focusWorkerPrompt('${escJsAttr(r.nodeName)}')">💬 Giao việc</button>`}
            </div>
          </div>`;
      }).join('');
    }
  }

  // 2. Docked Live Matrix Module (online-only, running tasks first)
  const dockMatPill = document.getElementById('dock-matrix-pill');
  const dockMatFlows = document.getElementById('dock-matrix-flows');
  const dockMatView = buildActiveMatrixView(mat);
  const scopedRunning = activeProj
    ? dockMatView.running.filter((r) => r.nodeId === activeProj.hostNodeId || dockMatView.running.length > 0)
    : dockMatView.running;
  const scopedFlows = activeProj
    ? (mat.flows || []).filter((f) => f.fromNodeId === activeProj.hostNodeId || f.toNodeId === activeProj.hostNodeId).slice(0, 6)
    : (mat.flows || []).slice(0, 6);
  const recentDoneFlows = scopedFlows.filter((f) => f.status !== 'running').slice(0, 4);
  if (dockMatPill) {
    if (scopedRunning.length > 0) {
      dockMatPill.textContent = `⚡ ${scopedRunning.length} máy chạy`;
      dockMatPill.className = 'pill pill-run';
    } else {
      dockMatPill.textContent = `🟢 ${dockMatView.ready.length} online`;
      dockMatPill.className = 'pill pill-done';
    }
  }
  if (dockMatFlows) {
    const dockParts = [];
    for (const r of scopedRunning) {
      dockParts.push(`
        <div class="cm-flow running" style="flex-direction:column;align-items:stretch;gap:3px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.icon)} ${esc(r.nodeName)}</strong>
            <span class="cm-time-badge running">⏳ ${formatMatrixDuration(r.durationMs)}</span>
          </div>
          <div style="font-weight:600;color:#f1f5f9;">${esc(r.taskTitle)}</div>
          ${r.model ? `<div class="cm-node-engine">🧠 ${esc(r.modelShort)}</div>` : ''}
        </div>`);
    }
    for (const f of recentDoneFlows) {
      dockParts.push(`
        <div class="cm-flow">
          <span>${esc(f.icon || '⚡')} <strong>${esc(f.fromNodeName)}</strong> → <strong>${esc(f.toNodeName)}</strong>: ${esc(f.actionLabel)}</span>
          <span>${f.status === 'error' ? '❌' : '✅'} ${formatMatrixDuration(f.liveDurationMs || f.durationMs || 0)}</span>
        </div>`);
    }
    if (dockParts.length === 0) {
      dockMatFlows.innerHTML = `<div class="dock-empty">${dockMatView.ready.length > 0 ? `🟢 ${dockMatView.ready.length} máy đang trực tuyến • Chưa có tác vụ nào đang chạy.` : '⚪ Chưa có máy nào đang trực tuyến.'}</div>`;
    } else {
      dockMatFlows.innerHTML = dockParts.join('');
    }
  }

  // 3. AI Bus & Open Fix Issues Module (scoped to project when open)
  const busPill = document.getElementById('dock-bus-pill');
  const busList = document.getElementById('dock-bus-list');
  const scopedIssues = activeProj ? issues.filter((iss) => projMatchText(`${iss.title} ${iss.detail} ${iss.fileHint}`)) : issues;
  const scopedBus = activeProj ? bus.filter((m) => projMatchText(`${m.from} ${m.to} ${m.content}`)) : bus;
  if (busPill) busPill.textContent = String(scopedBus.length + scopedIssues.length);
  if (busList) {
    const rows = [];
    for (const iss of scopedIssues.slice(0, 5)) {
      rows.push(`
        <div class="dt-card" style="border-color:rgba(245,158,11,0.45);">
          <div class="dt-card-top">
            <span class="dt-card-title">🔧 ${esc(iss.title)}</span>
            <span class="pill pill-run">Lỗi mở</span>
          </div>
          <div class="hdr-sub">Nguồn: ${esc(iss.source)} • ${esc(formatTime(iss.lastSeenAt || iss.createdAt))}</div>
        </div>`);
    }
    for (const m of scopedBus.slice(0, 10)) {
      rows.push(`
        <div class="dt-card">
          <div class="dt-card-top">
            <span class="dt-card-title">📡 ${esc(m.from)} → ${esc(m.to)}</span>
            <span class="dt-chip">#${esc(m.channel || 'general')}</span>
          </div>
          <div class="dt-prompt-preview">${esc(m.content)}</div>
          <div class="hdr-sub">${esc(formatTime(m.createdAt))}</div>
        </div>`);
    }
    busList.innerHTML = rows.length > 0
      ? rows.join('')
      : `<div class="dock-empty">${activeProj ? `Chưa có tin AI Bus / lỗi riêng của dự án "${esc(activeProj.projectName)}".` : 'Chưa có tin AI Bus hay yêu cầu sửa nào.'}</div>`;
  }

  // 4. AI Worklog Module (scoped to project when open)
  const wlogEl = document.getElementById('dock-worklog-list');
  const scopedWlog = activeProj ? wlog.filter((w) => projMatchText(`${w.title} ${w.summary} ${w.actor} ${w.nodeName}`)) : wlog;
  if (wlogEl) {
    wlogEl.innerHTML = scopedWlog.length === 0
      ? `<div class="dock-empty">${activeProj ? `Chưa có nhật ký công việc riêng cho dự án "${esc(activeProj.projectName)}".` : 'Chưa có nhật ký công việc nào.'}</div>`
      : scopedWlog.slice(0, 12).map((w) => `
          <div class="dt-card">
            <div class="dt-card-top">
              <span class="dt-card-title">${esc(w.title || w.actor || 'Công việc AI')}</span>
              <span class="pill ${w.status === 'error' ? 'pill-err' : (w.status === 'running' ? 'pill-run' : 'pill-done')}">${esc(w.status || 'done')}</span>
            </div>
            <div class="dt-prompt-preview">${esc(w.summary || '')}</div>
            <div class="hdr-sub">${esc(w.actor || '')} • ${esc(formatTime(w.createdAt || w.at))}</div>
          </div>`).join('');
  }

  // 5. Live Model Catalog Module (All Apps, CLIs, APIs & Accounts)
  renderModelCatalogModule(state.modelCatalog);
}

function renderModelCatalogModule(cat) {
  const pill = document.getElementById('dock-catalog-pill');
  const updEl = document.getElementById('dock-catalog-updated');
  const listEl = document.getElementById('dock-catalog-list');
  if (!listEl || !cat) return;

  const counts = cat.counts || { sources: 0, models: 0, deprecated: 0 };
  if (pill) {
    pill.textContent = `${counts.models} sống${counts.deprecated ? ` • ${counts.deprecated} chặn` : ''}`;
    pill.className = `pill ${counts.models > 0 ? 'pill-done' : 'pill-muted'}`;
  }
  if (updEl) {
    updEl.textContent = cat.updatedAt
      ? `Cập nhật: ${formatTime(cat.updatedAt)} (${counts.sources} nguồn)`
      : 'Chưa quét danh mục model';
  }

  const entries = cat.entries || [];
  if (entries.length === 0) {
    listEl.innerHTML = `<div class="dock-empty">Bấm <strong>🔄 Quét toàn bộ App</strong> để cập nhật model sống theo từng tài khoản.</div>`;
    return;
  }

  listEl.innerHTML = entries.map((e) => {
    const appBadge = e.appType === 'cli' ? '⚡ CLI' : (e.appType === 'api' ? '☁️ API' : '🦙 Ollama');
    const accTxt = e.accountEmail ? `${e.accountLabel} (${e.accountEmail})` : e.accountLabel;
    const liveChips = (e.models || []).slice(0, 8).map((m) => `<span class="dt-chip in-window">${esc(m)}</span>`).join('');
    const moreCnt = Math.max(0, (e.models || []).length - 8);
    const depChips = (e.deprecated || []).slice(0, 4).map((m) => `<span class="dt-chip" style="color:var(--danger-ink);border-color:var(--danger-border);text-decoration:line-through;" title="Đã khai tử / không hợp lệ">${esc(m)}</span>`).join('');
    return `
      <div class="dt-card ${e.models?.length ? 'enabled' : ''}">
        <div class="dt-card-top">
          <span class="dt-card-title">${appBadge} ${esc(e.app.toUpperCase())} • ${esc(e.nodeName)}</span>
          <span class="pill ${e.models?.length ? 'pill-done' : 'pill-muted'}">${e.models?.length || 0} model</span>
        </div>
        <div class="hdr-sub">👤 ${esc(accTxt)}${e.checkedAt ? ` • ${esc(formatTime(e.checkedAt))}` : ''}</div>
        <div class="dt-meta-chips">
          ${liveChips}${moreCnt > 0 ? `<span class="dt-chip">+${moreCnt} nữa</span>` : ''}
          ${depChips}
        </div>
        ${e.error && !e.models?.length ? `<div class="hdr-sub" style="color:var(--danger-ink);">⚠️ ${esc(e.error)}</div>` : ''}
      </div>`;
  }).join('');
}

async function triggerLiveModelCatalogRefresh() {
  showToast('🔄 Đang quét model sống trên toàn bộ ứng dụng, tài khoản & các máy...');
  const btn1 = document.getElementById('btn-catalog-scan-now');
  const btn2 = document.getElementById('btn-catalog-refresh');
  if (btn1) btn1.disabled = true;
  if (btn2) btn2.disabled = true;
  try {
    const res = await fetch('/api/chat/model-catalog/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ includePeers: true, reason: 'manual-chat' })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data || data.ok === false) {
      return showToast(`❌ ${data?.error || 'Không quét được danh mục model'}`);
    }
    lastDockAuxFingerprint = '';
    if (data.catalog && chatState) {
      chatState.modelCatalog = data.catalog;
      renderModelCatalogModule(data.catalog);
    }
    showToast(`✅ ${data.summary || 'Đã cập nhật danh mục Model AI sống!'}`);
    fetchChatState();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btn1) btn1.disabled = false;
    if (btn2) btn2.disabled = false;
  }
}

document.getElementById('btn-catalog-scan-now')?.addEventListener('click', triggerLiveModelCatalogRefresh);
document.getElementById('btn-catalog-refresh')?.addEventListener('click', triggerLiveModelCatalogRefresh);

window.focusWorkerPrompt = function (nodeName) {
  fillPrompt(`@${nodeName} `);
  showToast(`💬 Nhập lệnh giao riêng cho máy ${nodeName}`);
};

// =====================================================================
// ANTIGRAVITY-STYLE PROJECTS WORKSPACE & USB/SSD FOLDER BROWSER
// =====================================================================
const projBrowserState = {
  nodeId: '',
  currentPath: '',
  parentPath: null,
  nameEditedManually: false,
  returnToDailyTaskModal: false
};

function updateActiveWorkspaceBadge() {
  const pill = document.getElementById('active-workspace-pill');
  const convTitleEl = document.getElementById('hdr-conv-title');
  const activeProj = getActiveWorkspaceProject();
  const activeConv = (chatState?.conversations || []).find((c) => c.id === activeConversationId);

  if (convTitleEl) {
    convTitleEl.textContent = activeConv
      ? `💬 ${activeConv.title}`
      : (activeProj ? `📁 ${activeProj.projectName}` : 'TunLink AI Swarm');
  }
  if (!pill) return;
  if (activeProj) {
    pill.classList.add('is-project');
    pill.textContent = `📁 ${activeProj.projectName} (${activeProj.hostNodeName})`;
    pill.title = `Dự án đang mở: ${activeProj.projectName} • ${activeProj.projectPath || ''}\nBấm để tạo Project mới`;
  } else {
    pill.classList.remove('is-project');
    const nodeId = getActiveSelectedNodeId();
    const nodeObj = (chatState?.roster || []).find((r) => r.nodeId === nodeId);
    const label = nodeObj?.nodeName || chatState?.nodeName || 'Tự động';
    pill.textContent = `🖥️ Máy: ${label}`;
    pill.title = 'Không gắn dự án — Daily Task ngoài dự án sẽ chạy cho máy đang chọn.\nBấm để tạo Project mới';
  }
}

function syncActiveConversationWithState(serverSuggestedConvId = '') {
  const convs = chatState?.conversations || [];
  const activeProf = getActiveChatMemoryProfile();
  const wsKey = getActiveWorkspaceKey();
  expandedWorkspaceKeys.add(wsKey);

  // If this profile has NO conversations at all, show clean empty "Hội thoại mới" state
  if (convs.length === 0) {
    pendingProfileSwitchPick = false;
    activeConversationId = '';
    forceEmptyNewConv = true;
    saveActiveConversationForWorkspace(wsKey, '', activeProf);
    lastMsgFingerprint = '';
    return;
  }

  // Keep user on empty draft conversation across background polls until first message or explicit switch
  if (!pendingProfileSwitchPick && forceEmptyNewConv && !activeConversationId) {
    forceEmptyNewConv = true;
    return;
  }

  // If we just switched profile, prefer saved conv for (profile, wsKey) or latest conv across this profile
  if (pendingProfileSwitchPick) {
    pendingProfileSwitchPick = false;
    const savedId = getSavedConversationForWorkspace(wsKey, activeProf);
    const savedInProf = savedId ? convs.find((c) => c.id === savedId) : null;
    const pick = savedInProf
      || convs.find((c) => (c.workspaceKey || '') === wsKey && !c.archived)
      || convs.find((c) => !c.archived)
      || convs[0];
    if (pick) {
      activeConversationId = pick.id;
      const pickWsKey = pick.workspaceKey || '';
      if (pickWsKey !== wsKey) {
        const sel = document.getElementById('sel-project');
        const nextVal = pick.hostNodeId && pick.projectId ? JSON.stringify({ hostNodeId: pick.hostNodeId, projectId: pick.projectId }) : '';
        if (sel) {
          sel.value = nextVal;
          try { localStorage.setItem('tunlink_chat_active_project_v1', nextVal); } catch {}
        }
        expandedWorkspaceKeys.add(pickWsKey);
      }
      saveActiveConversationForWorkspace(pickWsKey, pick.id, activeProf);
      forceEmptyNewConv = false;
      lastMsgFingerprint = '';
      return;
    }
  }

  // If current activeConversationId still exists and belongs to current workspace, keep it
  const curObj = convs.find((c) => c.id === activeConversationId);
  if (curObj && (curObj.workspaceKey || '') === wsKey) {
    forceEmptyNewConv = false;
    return;
  }

  // Try saved conversation for this (profile, workspace)
  const savedId = getSavedConversationForWorkspace(wsKey, activeProf);
  const savedObj = convs.find((c) => c.id === savedId && (c.workspaceKey || '') === wsKey);
  if (savedObj) {
    activeConversationId = savedObj.id;
    forceEmptyNewConv = false;
    lastMsgFingerprint = '';
    return;
  }

  // Otherwise pick the latest non-archived conversation in this workspace (falling back to any in workspace)
  const firstInWs = convs.find((c) => (c.workspaceKey || '') === wsKey && !c.archived)
    || convs.find((c) => (c.workspaceKey || '') === wsKey);
  if (firstInWs) {
    activeConversationId = firstInWs.id;
    saveActiveConversationForWorkspace(wsKey, activeConversationId, activeProf);
    forceEmptyNewConv = false;
    lastMsgFingerprint = '';
  } else if (serverSuggestedConvId && convs.some((c) => c.id === serverSuggestedConvId)) {
    const sug = convs.find((c) => c.id === serverSuggestedConvId);
    activeConversationId = sug.id;
    const sugWsKey = sug.workspaceKey || '';
    if (sugWsKey !== wsKey) {
      const sel = document.getElementById('sel-project');
      const nextVal = sug.hostNodeId && sug.projectId ? JSON.stringify({ hostNodeId: sug.hostNodeId, projectId: sug.projectId }) : '';
      if (sel) {
        sel.value = nextVal;
        try { localStorage.setItem('tunlink_chat_active_project_v1', nextVal); } catch {}
      }
      expandedWorkspaceKeys.add(sugWsKey);
    }
    saveActiveConversationForWorkspace(sugWsKey, sug.id, activeProf);
    forceEmptyNewConv = false;
    lastMsgFingerprint = '';
  } else {
    activeConversationId = '';
    forceEmptyNewConv = true;
  }
}

const THREE_DOTS_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="8" cy="3" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="8" cy="13" r="1.4"/></svg>`;

function formatConvMetaTime(iso) {
  if (!iso) return '';
  try {
    const ts = Date.parse(String(iso));
    if (!Number.isFinite(ts)) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 14) return `${diffDay}d`;
    return `${Math.floor(diffDay / 7)}w`;
  } catch {
    return '';
  }
}

function updateArchivedFilterBadge(conversations = []) {
  const badge = document.getElementById('ws-archived-count');
  if (!badge) return;
  const archivedCount = (conversations || []).filter((c) => Boolean(c.archived)).length;
  badge.textContent = String(archivedCount);
  badge.classList.toggle('hidden', archivedCount === 0);
}

function renderWorkspaceTree(roster, conversations = []) {
  const listEl = document.getElementById('workspace-tree-list');
  if (!listEl) return;

  updateArchivedFilterBadge(conversations);

  const activeProj = getActiveWorkspaceProject();
  const activeWsKey = activeProj ? `${activeProj.hostNodeId}:${activeProj.projectId}` : '';
  expandedWorkspaceKeys.add(activeWsKey);

  const unifiedProjects = buildUnifiedProjects(roster);

  const fp = JSON.stringify({
    activeWsKey,
    activeConversationId,
    convSearchQuery,
    convFilterMode,
    openConvMenuId,
    inlineRenamingConvId,
    exp: Array.from(expandedWorkspaceKeys).sort(),
    expAll: Array.from(expandedAllWorkspaces).sort(),
    projs: unifiedProjects.map((p) => [p.wsKey, p.projectName, p.online]),
    convs: (conversations || []).map((c) => [c.id, c.workspaceKey, c.title, c.messageCount, c.updatedAt, c.pinned, c.starred, c.archived])
  });
  if (fp === lastWorkspaceTreeFingerprint) return;
  lastWorkspaceTreeFingerprint = fp;

  const query = convSearchQuery.trim().toLowerCase();

  // Partition conversations by workspaceKey and apply mode + search filters
  const byWsAll = new Map();
  const byWsFiltered = new Map();
  for (const c of conversations || []) {
    const k = c.workspaceKey || '';
    if (!byWsAll.has(k)) byWsAll.set(k, []);
    byWsAll.get(k).push(c);

    if (convFilterMode === 'starred' && (c.archived || !c.starred)) continue;
    if (convFilterMode === 'archived' && !c.archived) continue;
    if (convFilterMode === 'all' && c.archived) continue;

    if (query) {
      const hay = `${c.title || ''} ${c.preview || ''} ${c.projectName || ''}`.toLowerCase();
      if (!hay.includes(query)) continue;
    }
    if (!byWsFiltered.has(k)) byWsFiltered.set(k, []);
    byWsFiltered.get(k).push(c);
  }

  const sortConvList = (arr) => [...arr].sort((a, b) => {
    const ap = Boolean(a.pinned);
    const bp = Boolean(b.pinned);
    if (ap !== bp) return ap ? -1 : 1;
    const ta = new Date((ap ? a.pinnedAt : null) || a.updatedAt || a.createdAt || 0).getTime();
    const tb = new Date((bp ? b.pinnedAt : null) || b.updatedAt || b.createdAt || 0).getTime();
    return tb - ta;
  });

  const renderConvItem = (c, hostNodeId, projectId) => {
    const isAct = c.id === activeConversationId;
    const isMenuOpen = c.id === openConvMenuId;
    const isRenaming = c.id === inlineRenamingConvId;
    const countTxt = `${c.messageCount || 0} tin`;
    const timeTxt = formatConvMetaTime(c.updatedAt || c.createdAt);
    const unreadDot = c.unread ? '<span class="ws-conv-unread-dot" title="Chưa đọc"></span>' : '';
    const pinBadge = c.pinned ? '<span class="ws-conv-badge" title="Đã ghim">📌</span>' : '';
    const starBadge = c.starred ? '<span class="ws-conv-badge" title="Đã đánh dấu sao">⭐</span>' : '';
    const rowClasses = [
      'ws-h2-conv',
      isAct ? 'active' : '',
      isMenuOpen ? 'menu-open' : '',
      c.pinned ? 'is-pinned' : '',
      c.unread ? 'is-unread' : '',
      c.archived ? 'is-archived' : ''
    ].filter(Boolean).join(' ');

    const titleInner = isRenaming
      ? `<input type="text" id="ws-inline-rename-${esc(c.id)}" class="ws-conv-inline-input" value="${esc(c.title)}" maxlength="90" onclick="event.stopPropagation()" onkeydown="handleInlineRenameKey(event, '${escJsAttr(c.id)}')" onblur="commitInlineRenameConversation('${escJsAttr(c.id)}', this.value)" />`
      : `<div class="ws-h2-conv-row-compact"><div class="ws-h2-conv-title-row">${unreadDot}${pinBadge}${starBadge}<div class="ws-h2-conv-title">${esc(c.title)}</div></div>${timeTxt ? `<span class="ws-h2-conv-time-short">${esc(timeTxt)}</span>` : ''}</div>`;

    return `
      <div class="${rowClasses}" data-conv-id="${esc(c.id)}" onclick="selectConversation('${escJsAttr(c.id)}', '${escJsAttr(hostNodeId)}', '${escJsAttr(projectId)}')" title="${esc(c.title)} (${esc(countTxt)})">
        <div class="ws-h2-conv-main">
          ${titleInner}
        </div>
        <button type="button" class="ws-conv-quick-arch" aria-label="${c.archived ? 'Khôi phục' : 'Lưu trữ'}" title="${c.archived ? 'Khôi phục' : 'Lưu trữ nhanh'}" onclick="event.stopPropagation(); toggleArchiveConversation('${escJsAttr(c.id)}')">${c.archived ? '📤' : '📥'}</button>
        <button type="button" class="ws-conv-more-btn" aria-label="Tùy chọn hội thoại" title="Tùy chọn hội thoại" onclick="event.stopPropagation(); openConvActionMenu(event, '${escJsAttr(c.id)}')">${THREE_DOTS_SVG}</button>
      </div>`;
  };

  const renderH2Branch = (wsKey, hostNodeId, projectId) => {
    const convList = sortConvList(byWsFiltered.get(wsKey) || []);
    const isShowAll = Boolean(query) || expandedAllWorkspaces.has(wsKey);
    const visibleList = isShowAll ? convList : convList.slice(0, MAX_VISIBLE_CONVS_PER_PROJECT);
    const hiddenCount = Math.max(0, convList.length - visibleList.length);
    const convRows = visibleList.map((c) => renderConvItem(c, hostNodeId, projectId)).join('');

    let showMoreHtml = '';
    if (!query && convList.length > MAX_VISIBLE_CONVS_PER_PROJECT) {
      showMoreHtml = hiddenCount > 0
        ? `<button type="button" class="ws-h2-show-more" onclick="event.stopPropagation(); toggleShowAllConvs('${escJsAttr(wsKey)}')">Hiển thị thêm (${hiddenCount})</button>`
        : `<button type="button" class="ws-h2-show-more is-collapse" onclick="event.stopPropagation(); toggleShowAllConvs('${escJsAttr(wsKey)}')">Thu gọn</button>`;
    }

    const emptyMsg = convFilterMode === 'starred'
      ? 'Chưa có hội thoại gắn sao.'
      : (convFilterMode === 'archived'
        ? 'Chưa có hội thoại lưu trữ.'
        : 'Chưa có hội thoại nào — bấm <strong>＋ Hội thoại mới</strong> để bắt đầu.');

    return `
      <div class="ws-h2-branch">
        ${convFilterMode === 'all' && !query ? `<button type="button" class="ws-h2-new-btn" onclick="createNewConversation('${escJsAttr(hostNodeId)}', '${escJsAttr(projectId)}')"><span>＋</span><span>Hội thoại mới</span></button>` : ''}
        ${convRows || `<div class="hdr-sub" style="padding:3px 6px;font-size:0.7rem;">${emptyMsg}</div>`}
        ${showMoreHtml}
      </div>`;
  };

  const groups = [];

  // Sort projects: online + most recently updated first, keeping active project visible
  const sortedProjects = [...unifiedProjects].sort((a, b) => {
    const aActive = a.wsKey === activeWsKey ? 1 : 0;
    const bActive = b.wsKey === activeWsKey ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    const aList = byWsAll.get(a.wsKey) || [];
    const bList = byWsAll.get(b.wsKey) || [];
    const aLast = aList[0] ? new Date(aList[0].updatedAt || aList[0].createdAt || 0).getTime() : 0;
    const bLast = bList[0] ? new Date(bList[0].updatedAt || bList[0].createdAt || 0).getTime() : 0;
    if (aLast !== bLast) return bLast - aLast;
    if (a.online !== b.online) return a.online ? -1 : 1;
    return String(a.projectName).localeCompare(String(b.projectName));
  });

  // H1 Groups 1..N: Projects grouped with their conversation histories (max 5 visible per project + "Hiển thị thêm")
  for (const p of sortedProjects) {
    const wsKey = p.wsKey;
    const filteredCount = (byWsFiltered.get(wsKey) || []).length;
    const totalCount = (byWsAll.get(wsKey) || []).length;
    const projNameMatches = query && `${p.projectName} ${p.hostNodeName}`.toLowerCase().includes(query);
    if ((convFilterMode !== 'all' || query) && filteredCount === 0 && !projNameMatches) {
      continue;
    }

    const ic = p.platform === 'linux' ? '🐧' : (p.platform === 'darwin' ? '🍎' : '💻');
    const isAct = activeWsKey === wsKey;
    const isExp = Boolean(query) || convFilterMode !== 'all' || expandedWorkspaceKeys.has(wsKey);
    const offlineTag = p.online ? '' : ' • Offline';
    const delBtn = p.online
      ? `<button type="button" class="sb-proj-del" title="Gỡ Project khỏi danh sách" onclick="event.stopPropagation(); deleteWorkspaceProject('${escJsAttr(p.hostNodeId)}', '${escJsAttr(p.projectId)}', '${escJsAttr(p.projectName)}')">✕</button>`
      : '';

    groups.push(`
      <div class="ws-h1-group">
        <div class="ws-h1 ${isAct ? 'active' : ''}" onclick="selectWorkspaceProject('${escJsAttr(p.hostNodeId)}', '${escJsAttr(p.projectId)}')" title="${esc(p.projectPath || p.projectName)}">
          <div class="ws-h1-left">
            <span class="ws-h1-chev" onclick="event.stopPropagation(); toggleWorkspaceBranch('${escJsAttr(wsKey)}')">${isExp ? '▾' : '▸'}</span>
            <div class="ws-h1-text">
              <div class="ws-h1-title">📁 ${esc(p.projectName)}</div>
              <div class="ws-h1-sub">${ic} ${esc(p.hostNodeName)}${offlineTag} • ${convFilterMode === 'all' && !query ? totalCount : filteredCount} hội thoại</div>
            </div>
          </div>
          <div class="ws-h1-actions">
            <button type="button" class="sb-proj-del" title="Tạo hội thoại mới trong dự án này" onclick="event.stopPropagation(); createNewConversation('${escJsAttr(p.hostNodeId)}', '${escJsAttr(p.projectId)}')">＋</button>
            ${delBtn}
          </div>
        </div>
        ${isExp ? renderH2Branch(wsKey, p.hostNodeId, p.projectId) : ''}
      </div>`);
  }

  // H1 Group: Outside Project (Machine Mode)
  const globalFiltered = (byWsFiltered.get('') || []).length;
  const globalTotal = (byWsAll.get('') || []).length;
  const globalMatchesQuery = !query || globalFiltered > 0 || 'ngoài dự án theo máy'.includes(query);
  if ((convFilterMode === 'all' && globalMatchesQuery) || globalFiltered > 0) {
    const globalExpanded = Boolean(query) || convFilterMode !== 'all' || expandedWorkspaceKeys.has('');
    const globalActive = activeWsKey === '';
    groups.push(`
      <div class="ws-h1-group">
        <div class="ws-h1 ${globalActive ? 'active' : ''}" onclick="selectWorkspaceProject('', '')">
          <div class="ws-h1-left">
            <span class="ws-h1-chev" onclick="event.stopPropagation(); toggleWorkspaceBranch('')">${globalExpanded ? '▾' : '▸'}</span>
            <div class="ws-h1-text">
              <div class="ws-h1-title">🖥️ Ngoài dự án (Theo máy)</div>
              <div class="ws-h1-sub">${convFilterMode === 'all' && !query ? globalTotal : globalFiltered} hội thoại • Bảo trì / cập nhật máy</div>
            </div>
          </div>
          <div class="ws-h1-actions">
            <button type="button" class="sb-proj-del" title="Tạo hội thoại mới ở chế độ theo máy" onclick="event.stopPropagation(); createNewConversation('', '')">＋</button>
          </div>
        </div>
        ${globalExpanded ? renderH2Branch('', '', '') : ''}
      </div>`);
  }

  if (groups.length === 0) {
    listEl.innerHTML = `<div class="dock-empty">${query ? 'Không tìm thấy hội thoại phù hợp.' : (convFilterMode === 'starred' ? 'Chưa có hội thoại nào được gắn sao.' : 'Chưa có hội thoại nào trong mục Lưu trữ.')}</div>`;
  } else {
    listEl.innerHTML = groups.join('');
  }

  if (inlineRenamingConvId) {
    const inp = document.getElementById(`ws-inline-rename-${inlineRenamingConvId}`);
    if (inp && document.activeElement !== inp) {
      requestAnimationFrame(() => {
        inp.focus();
        inp.select();
      });
    }
  }
  updateActiveWorkspaceBadge();
}

window.toggleShowAllConvs = function (wsKey) {
  if (expandedAllWorkspaces.has(wsKey)) expandedAllWorkspaces.delete(wsKey);
  else expandedAllWorkspaces.add(wsKey);
  lastWorkspaceTreeFingerprint = '';
  if (chatState) renderWorkspaceTree(chatState.roster || [], chatState.conversations || []);
};

function closeConvActionMenu() {
  if (!openConvMenuId) return;
  openConvMenuId = '';
  const pop = document.getElementById('conv-action-popover');
  if (pop) {
    pop.classList.add('hidden');
    pop.innerHTML = '';
  }
  document.querySelectorAll('.ws-h2-conv.menu-open').forEach((el) => el.classList.remove('menu-open'));
}

window.openConvActionMenu = function (ev, convId) {
  ev?.stopPropagation?.();
  const pop = document.getElementById('conv-action-popover');
  if (!pop) return;

  if (openConvMenuId === convId && !pop.classList.contains('hidden')) {
    closeConvActionMenu();
    return;
  }

  const conv = (chatState?.conversations || []).find((c) => c.id === convId);
  if (!conv) return;

  openConvMenuId = convId;
  document.querySelectorAll('.ws-h2-conv.menu-open').forEach((el) => el.classList.remove('menu-open'));
  const rowEl = ev?.currentTarget?.closest?.('.ws-h2-conv')
    || document.querySelector(`.ws-h2-conv[data-conv-id="${CSS.escape(convId)}"]`);
  rowEl?.classList.add('menu-open');

  const cid = escJsAttr(conv.id);
  const ctitle = escJsAttr(conv.title);
  pop.innerHTML = `
    <button type="button" class="conv-pop-item" onclick="startInlineRenameConversation('${cid}')">✏️ Đổi tên</button>
    <button type="button" class="conv-pop-item" onclick="togglePinConversation('${cid}')">${conv.pinned ? '📌 Bỏ ghim' : '📌 Ghim lên đầu'}</button>
    <button type="button" class="conv-pop-item" onclick="toggleUnreadConversation('${cid}')">${conv.unread ? '✅ Đánh dấu đã đọc' : '🔵 Đánh dấu chưa đọc'}</button>
    <button type="button" class="conv-pop-item" onclick="toggleStarConversation('${cid}')">${conv.starred ? '⭐ Bỏ dấu sao' : '⭐ Đánh dấu sao'}</button>
    <div class="conv-pop-sep"></div>
    <button type="button" class="conv-pop-item" onclick="autoTitleConversationAction('${cid}')">✨ Tự đặt tiêu đề AI</button>
    <button type="button" class="conv-pop-item" onclick="openMoveConversationModal('${cid}')">📁 Chuyển vào dự án...</button>
    <button type="button" class="conv-pop-item" onclick="toggleShareConversation('${cid}')">${conv.is_shared_with_project ? '🔒 Bỏ chia sẻ với Project' : '👥 Chia sẻ với Project'}</button>
    <button type="button" class="conv-pop-item" onclick="copyConversationMarkdown('${cid}')">📋 Sao chép hội thoại</button>
    <button type="button" class="conv-pop-item" onclick="forkConversationAction('${cid}')">🔀 Rẽ nhánh (Fork)</button>
    <button type="button" class="conv-pop-item" onclick="downloadConversationMarkdown('${cid}')">⬇️ Xuất file Markdown</button>
    <div class="conv-pop-sep"></div>
    <button type="button" class="conv-pop-item" onclick="toggleArchiveConversation('${cid}')">${conv.archived ? '📤 Khôi phục' : '📦 Lưu trữ'}</button>
    <button type="button" class="conv-pop-item conv-pop-danger" onclick="closeConvActionMenu(); deleteConversationItem('${cid}', '${ctitle}')">🗑️ Xóa hội thoại</button>
  `;
  pop.classList.remove('hidden');

  const anchor = ev?.currentTarget || rowEl;
  if (anchor && typeof anchor.getBoundingClientRect === 'function') {
    const rect = anchor.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = rect.right + 6;
    if (left + popRect.width > vw - 10) {
      left = Math.max(8, rect.right - popRect.width);
    }
    let top = rect.bottom + 4;
    if (top + popRect.height > vh - 10) {
      top = Math.max(8, rect.top - popRect.height - 4);
    }
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }
  if (window.tunlinkI18n?.apply) {
    window.tunlinkI18n.apply(pop);
  }
};

window.togglePinConversation = async function (convId) {
  const conv = (chatState?.conversations || []).find((c) => c.id === convId);
  closeConvActionMenu();
  if (!conv) return;
  try {
    const activeProf = getActiveChatMemoryProfile();
    const res = await fetch('/api/chat/conversations/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({ conversationId: convId, pinned: !conv.pinned, profileSlug: activeProf })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không cập nhật được'}`);
    lastWorkspaceTreeFingerprint = '';
    await fetchChatState();
    showToast(!conv.pinned ? '📌 Đã ghim hội thoại lên đầu!' : '📌 Đã bỏ ghim hội thoại.');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.toggleUnreadConversation = async function (convId) {
  const conv = (chatState?.conversations || []).find((c) => c.id === convId);
  closeConvActionMenu();
  if (!conv) return;
  try {
    const activeProf = getActiveChatMemoryProfile();
    const res = await fetch('/api/chat/conversations/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({ conversationId: convId, unread: !conv.unread, profileSlug: activeProf })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không cập nhật được'}`);
    lastWorkspaceTreeFingerprint = '';
    await fetchChatState();
    showToast(!conv.unread ? '🔵 Đã đánh dấu chưa đọc.' : '✅ Đã đánh dấu đã đọc.');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.forkConversationAction = async function (convId) {
  closeConvActionMenu();
  try {
    const activeProf = getActiveChatMemoryProfile();
    const res = await fetch('/api/chat/conversations/fork', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({ conversationId: convId, profileSlug: activeProf })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data?.conversation) return showToast(`❌ ${data?.error || 'Không rẽ nhánh được'}`);
    activeConversationId = data.conversation.id;
    saveActiveConversationForWorkspace(data.conversation.workspaceKey || '', activeConversationId);
    lastMsgFingerprint = '';
    lastWorkspaceTreeFingerprint = '';
    await fetchChatState();
    showToast(`🔀 Đã tạo nhánh hội thoại: "${data.conversation.title}"`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.resolveProjectDisambiguationChoice = async function (action, projectSlug, encodedPrompt, newInputId = '', btnEl = null) {
  const originalPrompt = decodeURIComponent(encodedPrompt || '');
  const newProjectName = newInputId ? (document.getElementById(newInputId)?.value?.trim() || '') : '';
  if (btnEl) btnEl.disabled = true;
  try {
    const activeProf = typeof getActiveChatMemoryProfile === 'function' ? getActiveChatMemoryProfile() : 'default';
    const res = await fetch('/api/chat/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({
        text: originalPrompt,
        resolverAction: action,
        resolvedProjectSlug: projectSlug,
        newProjectName,
        conversationId: activeConversationId || '',
        profileSlug: activeProf
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${res.status}`);
    if (typeof fetchChatState === 'function') await fetchChatState();
  } catch (err) {
    showToast(`❌ ${err?.message || 'Lỗi chọn dự án'}`);
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
};

window.acceptSuggestedProjectMove = async function (convId, hostNodeId, projectId, projectName, nodeName) {
  if (!convId || !projectId) return;
  moveTargetConvId = convId;
  await window.confirmMoveConversation(hostNodeId, projectId, projectName, nodeName);
};

window.dismissSuggestedProjectMove = async function (convId, projectId, btnEl) {
  btnEl?.closest?.('.proj-suggest-banner')?.remove();
  if (!convId || !projectId) return;
  try {
    const activeProf = getActiveChatMemoryProfile();
    await fetch('/api/chat/conversations/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({ conversationId: convId, dismissSuggestedProjectId: projectId, profileSlug: activeProf })
    });
  } catch {}
};

window.toggleStarConversation = async function (convId) {
  const conv = (chatState?.conversations || []).find((c) => c.id === convId);
  closeConvActionMenu();
  if (!conv) return;
  try {
    const activeProf = getActiveChatMemoryProfile();
    const res = await fetch('/api/chat/conversations/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({ conversationId: convId, starred: !conv.starred, profileSlug: activeProf })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không cập nhật được'}`);
    lastWorkspaceTreeFingerprint = '';
    await fetchChatState();
    showToast(!conv.starred ? '⭐ Đã đánh dấu sao hội thoại!' : '⭐ Đã bỏ dấu sao.');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.toggleShareConversation = async function (convId) {
  const conv = (chatState?.conversations || []).find((c) => c.id === convId);
  closeConvActionMenu();
  if (!conv) return;
  const nextShared = !conv.is_shared_with_project;
  const activeProf = getActiveChatMemoryProfile();
  try {
    const res = await fetch('/api/chat/conversations/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({ conversationId: convId, is_shared_with_project: nextShared, profileSlug: activeProf })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không cập nhật được'}`);
    lastWorkspaceTreeFingerprint = '';
    await fetchChatState();
    showToast(nextShared ? '👥 Đã chia sẻ hội thoại với mọi Profile trong Project.' : '🔒 Đã đặt hội thoại về riêng tư theo Profile.');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.toggleArchiveConversation = async function (convId) {
  const conv = (chatState?.conversations || []).find((c) => c.id === convId);
  closeConvActionMenu();
  if (!conv) return;
  const nextArchived = !conv.archived;
  try {
    const activeProf = getActiveChatMemoryProfile();
    const res = await fetch('/api/chat/conversations/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({ conversationId: convId, archived: nextArchived, profileSlug: activeProf })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không cập nhật được'}`);
    if (nextArchived && activeConversationId === convId) {
      activeConversationId = '';
      saveActiveConversationForWorkspace(getActiveWorkspaceKey(), '');
    }
    lastMsgFingerprint = '';
    lastWorkspaceTreeFingerprint = '';
    await fetchChatState();
    showToast(nextArchived ? '📦 Đã chuyển vào mục Lưu trữ.' : '📤 Đã khôi phục hội thoại.');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.startInlineRenameConversation = function (convId) {
  closeConvActionMenu();
  inlineRenamingConvId = convId;
  lastWorkspaceTreeFingerprint = '';
  if (chatState) renderWorkspaceTree(chatState.roster || [], chatState.conversations || []);
};

function cancelInlineRenameConversation() {
  if (!inlineRenamingConvId) return;
  inlineRenamingConvId = '';
  lastWorkspaceTreeFingerprint = '';
  if (chatState) renderWorkspaceTree(chatState.roster || [], chatState.conversations || []);
}

window.handleInlineRenameKey = function (ev, convId) {
  if (ev.key === 'Enter') {
    ev.preventDefault();
    ev.stopPropagation();
    commitInlineRenameConversation(convId, ev.target.value);
  } else if (ev.key === 'Escape') {
    ev.preventDefault();
    ev.stopPropagation();
    cancelInlineRenameConversation();
  }
};

window.commitInlineRenameConversation = async function (convId, newTitleRaw) {
  if (inlineRenamingConvId !== convId) return;
  const conv = (chatState?.conversations || []).find((c) => c.id === convId);
  const clean = String(newTitleRaw || '').trim();
  inlineRenamingConvId = '';
  if (!clean || (conv && clean === conv.title)) {
    lastWorkspaceTreeFingerprint = '';
    if (chatState) renderWorkspaceTree(chatState.roster || [], chatState.conversations || []);
    return;
  }
  try {
    const activeProf = getActiveChatMemoryProfile();
    const res = await fetch('/api/chat/conversations/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({ conversationId: convId, title: clean, profileSlug: activeProf })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) {
      showToast(`❌ ${data?.error || 'Không đổi tên được hội thoại'}`);
    } else {
      showToast('✅ Đã đổi tên hội thoại!');
    }
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    lastWorkspaceTreeFingerprint = '';
    await fetchChatState();
  }
};

window.autoTitleConversationAction = async function (convId) {
  closeConvActionMenu();
  showToast('✨ AI đang đọc nội dung để đặt tiêu đề phù hợp...');
  try {
    const activeProf = getActiveChatMemoryProfile();
    const res = await fetch('/api/chat/conversations/auto-title', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({ conversationId: convId, profileSlug: activeProf })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không tự đặt tiêu đề được'}`);
    lastWorkspaceTreeFingerprint = '';
    await fetchChatState();
    showToast(`✨ Tiêu đề mới: "${data.conversation?.title || ''}"`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.copyConversationMarkdown = async function (convId) {
  closeConvActionMenu();
  try {
    const res = await fetch(`/api/chat/conversations/export?conversationId=${encodeURIComponent(convId)}`, {
      headers: getChatProfileHeaders(getActiveChatMemoryProfile())
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không sao chép được'}`);
    const ok = await window.tunlinkCopyText(data.markdown || '');
    if (!ok) return showToast('❌ Trình duyệt chặn copy tự động, hãy dùng Xuất Markdown.');
    showToast(`📋 Đã sao chép toàn bộ hội thoại (${data.messageCount || 0} tin nhắn)!`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.downloadConversationMarkdown = async function (convId) {
  closeConvActionMenu();
  try {
    const res = await fetch(`/api/chat/conversations/export?conversationId=${encodeURIComponent(convId)}`, {
      headers: getChatProfileHeaders(getActiveChatMemoryProfile())
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không xuất được file'}`);
    const blob = new Blob([data.markdown || ''], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = data.filename || `${convId}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`⬇️ Đã xuất file ${a.download}`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

function closeMoveConversationModal() {
  moveTargetConvId = '';
  document.getElementById('conv-move-modal')?.classList.add('hidden');
}

window.openMoveConversationModal = function (convId) {
  closeConvActionMenu();
  const conv = (chatState?.conversations || []).find((c) => c.id === convId);
  if (!conv) return;
  moveTargetConvId = convId;
  const sub = document.getElementById('conv-move-subtitle');
  if (sub) sub.textContent = `Chuyển "${conv.title}" sang dự án:`;

  const listEl = document.getElementById('conv-move-list');
  if (listEl) {
    const projects = buildUnifiedProjects(chatState?.roster || []);
    const curWs = conv.workspaceKey || '';
    const rows = [
      `<button type="button" class="conv-move-item ${curWs === '' ? 'active' : ''}" onclick="confirmMoveConversation('', '', '', '')">
        <span>🖥️ Ngoài dự án (Theo máy)</span>
        <span class="conv-move-sub">${curWs === '' ? 'Hiện tại' : 'Chọn'}</span>
      </button>`
    ];
    for (const p of projects) {
      const isCur = curWs === p.wsKey;
      rows.push(`
        <button type="button" class="conv-move-item ${isCur ? 'active' : ''}" onclick="confirmMoveConversation('${escJsAttr(p.hostNodeId)}', '${escJsAttr(p.projectId)}', '${escJsAttr(p.projectName)}', '${escJsAttr(p.hostNodeName)}')">
          <span>📁 ${esc(p.projectName)} <span class="conv-move-sub">(${esc(p.hostNodeName)}${p.online ? '' : ' • Offline'})</span></span>
          <span class="conv-move-sub">${isCur ? 'Hiện tại' : 'Chọn'}</span>
        </button>`);
    }
    listEl.innerHTML = rows.join('');
  }
  document.getElementById('conv-move-modal')?.classList.remove('hidden');
};

window.confirmMoveConversation = async function (hostNodeId, projectId, projectName, nodeName) {
  const convId = moveTargetConvId;
  closeMoveConversationModal();
  if (!convId) return;
  try {
    const activeProf = getActiveChatMemoryProfile();
    const res = await fetch('/api/chat/conversations/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({ conversationId: convId, hostNodeId, projectId, projectName, nodeName, profileSlug: activeProf })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không di chuyển được'}`);
    const wsKey = hostNodeId && projectId ? `${hostNodeId}:${projectId}` : '';
    expandedWorkspaceKeys.add(wsKey);
    if (activeConversationId === convId) {
      const sel = document.getElementById('sel-project');
      const val = hostNodeId && projectId ? JSON.stringify({ hostNodeId, projectId }) : '';
      if (sel) {
        sel.value = val;
        try { localStorage.setItem('tunlink_chat_active_project_v1', val); } catch {}
      }
      saveActiveConversationForWorkspace(wsKey, convId);
      syncRightDockToWorkspace();
    }
    lastMsgFingerprint = '';
    lastWorkspaceTreeFingerprint = '';
    await fetchChatState();
    showToast(projectName ? `📁 Đã chuyển sang dự án "${projectName}"!` : '🖥️ Đã chuyển ra Ngoài dự án (Theo máy).');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.toggleWorkspaceBranch = function (wsKey) {
  if (expandedWorkspaceKeys.has(wsKey)) expandedWorkspaceKeys.delete(wsKey);
  else expandedWorkspaceKeys.add(wsKey);
  lastWorkspaceTreeFingerprint = '';
  if (chatState) renderWorkspaceTree(chatState.roster || [], chatState.conversations || []);
};

window.selectConversation = async function (convId, hostNodeId, projectId) {
  const sel = document.getElementById('sel-project');
  const val = hostNodeId && projectId ? JSON.stringify({ hostNodeId, projectId }) : '';
  if (sel) {
    sel.value = val;
    try { localStorage.setItem('tunlink_chat_active_project_v1', val); } catch {}
  }
  const wsKey = hostNodeId && projectId ? `${hostNodeId}:${projectId}` : '';
  expandedWorkspaceKeys.add(wsKey);
  forceEmptyNewConv = false;
  activeConversationId = convId;
  saveActiveConversationForWorkspace(wsKey, convId);
  const clickedConv = (chatState?.conversations || []).find((c) => c.id === convId);
  if (clickedConv?.unread) {
    const activeProf = getActiveChatMemoryProfile();
    fetch('/api/chat/conversations/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({ conversationId: convId, unread: false, profileSlug: activeProf })
    }).catch(() => {});
  }

  syncRightDockToWorkspace();
  updateActiveWorkspaceBadge();
  updateProjectContextBar();
  projectMatrixState = null;
  fetchSkillsRulesState();
  lastMsgFingerprint = '';
  lastWorkspaceTreeFingerprint = '';
  lastDailyFingerprint = '';
  lastDockAuxFingerprint = '';
  closeMobileMenu();
  await fetchChatState();
  scrollToLatest(false);
};

window.createNewConversation = async function (hostNodeId = '', projectId = '') {
  // Draft mode: never persist an empty 0-message conversation until the user actually sends a message!
  const sel = document.getElementById('sel-project');
  const val = hostNodeId && projectId ? JSON.stringify({ hostNodeId, projectId }) : '';
  if (sel) {
    sel.value = val;
    try { localStorage.setItem('tunlink_chat_active_project_v1', val); } catch {}
  }
  const wsKey = hostNodeId && projectId ? `${hostNodeId}:${projectId}` : '';
  expandedWorkspaceKeys.add(wsKey);
  convFilterMode = 'all';
  document.querySelectorAll('.ws-filter-pill[data-conv-filter]').forEach((b) => {
    b.classList.toggle('active', b.dataset.convFilter === 'all');
  });
  activeConversationId = '';
  forceEmptyNewConv = true;
  saveActiveConversationForWorkspace(wsKey, '');

  syncRightDockToWorkspace();
  updateActiveWorkspaceBadge();
  updateProjectContextBar();
  lastMsgFingerprint = '';
  lastWorkspaceTreeFingerprint = '';
  lastDailyFingerprint = '';
  lastDockAuxFingerprint = '';
  closeMobileMenu();
  if (chatState) {
    chatState = { ...chatState, messages: [], activeConversationId: null };
    renderMessages([], chatState.jobs || []);
    renderWorkspaceTree(chatState.roster || [], chatState.conversations || []);
  }
  document.getElementById('chat-input')?.focus();
  const ap = getActiveWorkspaceProject();
  showToast(ap
    ? `💬 Nháp mới trong "${ap.projectName}" — sẽ tự lưu khi bạn gửi tin nhắn đầu tiên.`
    : '💬 Nháp mới ngoài dự án — sẽ tự lưu khi bạn gửi tin nhắn đầu tiên.');
};

window.renameConversationPrompt = async function (convId, oldTitle) {
  const nextTitle = prompt('Đặt tên mới cho hội thoại:', oldTitle || '');
  if (!nextTitle || !nextTitle.trim()) return;
  try {
    const activeProf = getActiveChatMemoryProfile();
    const res = await fetch('/api/chat/conversations/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({ conversationId: convId, title: nextTitle.trim(), profileSlug: activeProf })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không đổi tên được hội thoại'}`);
    lastWorkspaceTreeFingerprint = '';
    await fetchChatState();
    showToast('✅ Đã đổi tên hội thoại!');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.deleteConversationItem = async function (convId, title) {
  if (!confirm(`Xóa hội thoại "${title}" và toàn bộ tin nhắn bên trong?`)) return;
  try {
    const activeProf = getActiveChatMemoryProfile();
    const res = await fetch('/api/chat/conversations/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf) },
      body: JSON.stringify({ conversationId: convId, profileSlug: activeProf })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không xóa được hội thoại'}`);
    if (openConvMenuId === convId) closeConvActionMenu();
    if (inlineRenamingConvId === convId) inlineRenamingConvId = '';
    if (activeConversationId === convId) {
      activeConversationId = '';
      saveActiveConversationForWorkspace(getActiveWorkspaceKey(), '');
    }
    lastMsgFingerprint = '';
    lastWorkspaceTreeFingerprint = '';
    await fetchChatState();
    showToast('🗑️ Đã xóa hội thoại.');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.selectWorkspaceProject = async function (hostNodeId, projectId) {
  const sel = document.getElementById('sel-project');
  const val = hostNodeId && projectId ? JSON.stringify({ hostNodeId, projectId }) : '';
  if (sel) {
    sel.value = val;
    try { localStorage.setItem('tunlink_chat_active_project_v1', val); } catch {}
  }

  const wsKey = hostNodeId && projectId ? `${hostNodeId}:${projectId}` : '';
  expandedWorkspaceKeys.add(wsKey);

  // Switch to saved or latest conversation in this project; auto-create a fresh one if this project has none yet!
  const convs = chatState?.conversations || [];
  const savedId = getSavedConversationForWorkspace(wsKey);
  const existing = convs.find((c) => c.id === savedId && (c.workspaceKey || '') === wsKey)
    || convs.find((c) => (c.workspaceKey || '') === wsKey);

  if (existing) {
    forceEmptyNewConv = false;
    activeConversationId = existing.id;
    saveActiveConversationForWorkspace(wsKey, existing.id);
  } else {
    // No saved conversations yet: enter draft mode without persisting an empty 0-message chat
    forceEmptyNewConv = true;
    activeConversationId = '';
    saveActiveConversationForWorkspace(wsKey, '');
  }

  // Strictly scope right-column modules & data to this workspace!
  activeDailyFilter = 'scoped';
  document.querySelectorAll('.dt-filter-btn[data-dt-filter]').forEach((b) => {
    b.classList.toggle('active', b.dataset.dtFilter === 'scoped');
  });
  syncRightDockToWorkspace();
  updateActiveWorkspaceBadge();
  updateProjectContextBar();
  projectMatrixState = null;
  fetchSkillsRulesState();
  lastMsgFingerprint = '';
  lastWorkspaceTreeFingerprint = '';
  lastDailyFingerprint = '';
  lastDockAuxFingerprint = '';
  closeMobileMenu();

  await fetchChatState();
  scrollToLatest(false);
  const ap = getActiveWorkspaceProject();
  showToast(ap
    ? `📁 Đã mở dự án "${ap.projectName}" — Cột Module phải chỉ tải riêng cho dự án này!`
    : '🖥️ Đã chuyển ra chế độ Theo máy (Ngoài dự án).');
};

let safeDeleteTarget = null;

function syncSafeDeleteModeUi(forcedMode = '') {
  const modal = document.getElementById('safe-delete-project-modal');
  if (!modal) return 'archive_keep_folder';
  if (forcedMode) {
    const targetRadio = modal.querySelector(`input[name="sdel-mode"][value="${forcedMode}"]`);
    if (targetRadio) targetRadio.checked = true;
  }
  const mode = modal.querySelector('input[name="sdel-mode"]:checked')?.value || 'archive_keep_folder';
  modal.querySelectorAll('.sdel-radio-card').forEach((card) => {
    const cardMode = card.getAttribute('data-sdel-mode') || card.querySelector('input[name="sdel-mode"]')?.value || '';
    card.classList.toggle('is-selected', cardMode === mode);
  });
  document.getElementById('sdel-retention-wrap')?.classList.toggle('hidden', mode !== 'archive_and_delete');
  const confirmBtn = document.getElementById('btn-confirm-sdel-modal');
  if (confirmBtn && !/Đang/.test(confirmBtn.textContent || '')) {
    confirmBtn.textContent = mode === 'archive_and_delete' ? '🗜️ Nén Backup & Xóa thư mục' : '🗄️ Chuyển về Lưu trữ';
  }
  return mode;
}

function normalizeConfirmText(val) {
  return String(val || '').normalize('NFC').trim();
}

function openSafeDeleteProjectModal(targetNodeId, projectId, projectName, projectPath = '') {
  const modal = document.getElementById('safe-delete-project-modal');
  if (!modal) return;
  safeDeleteTarget = { targetNodeId, projectId, projectName: normalizeConfirmText(projectName || projectId), projectPath };
  const nameEl = document.getElementById('sdel-proj-name');
  const hintEl = document.getElementById('sdel-confirm-hint');
  const pathEl = document.getElementById('sdel-proj-path');
  const inp = document.getElementById('sdel-confirm-input');
  const lockHint = document.getElementById('sdel-lock-hint');
  const errEl = document.getElementById('sdel-error');
  const confirmBtn = document.getElementById('btn-confirm-sdel-modal');
  if (nameEl) nameEl.textContent = safeDeleteTarget.projectName;
  if (hintEl) hintEl.textContent = safeDeleteTarget.projectName;
  if (pathEl) pathEl.textContent = projectPath ? `📁 ${projectPath}` : '';
  if (inp) inp.value = '';
  if (lockHint) {
    lockHint.textContent = '🔒 Nhập đúng tên dự án ở trên để mở khóa nút xác nhận.';
    lockHint.classList.remove('is-unlocked');
  }
  if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
  if (confirmBtn) confirmBtn.disabled = true;
  syncSafeDeleteModeUi('archive_keep_folder');
  modal.classList.remove('hidden');
  setTimeout(() => inp?.focus(), 60);
}

window.deleteWorkspaceProject = async function (targetNodeId, projectId, projectName) {
  const proj = (chatState?.roster || []).flatMap((n) => (n.projects || []).map((p) => ({ ...p, nodeId: n.nodeId })))
    .find((p) => p.nodeId === targetNodeId && p.id === projectId);
  openSafeDeleteProjectModal(targetNodeId, projectId, projectName || proj?.name || projectId, proj?.path || '');
};

function closeSafeDeleteModal() {
  document.getElementById('safe-delete-project-modal')?.classList.add('hidden');
  safeDeleteTarget = null;
}

async function refreshProjectArchivesModal() {
  const tbody = document.getElementById('arch-table-body');
  const errEl = document.getElementById('arch-error');
  const statusEl = document.getElementById('arch-policy-status');
  const auditEl = document.getElementById('arch-audit-list');
  if (errEl) errEl.classList.add('hidden');
  try {
    const res = await fetch('/api/projects/archives', { cache: 'no-store' });
    const data = await safeReadJson(res);
    if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    const pol = data.policy || {};
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    setVal('arch-policy-dir', pol.archiveDir || '');
    setVal('arch-policy-host-days', String(Math.max(30, Math.min(90, Number(pol.hostRetentionDays ?? 30)))));
    setVal('arch-policy-target', pol.remoteTarget || 'none');
    setVal('arch-policy-remote', pol.remoteTarget === 'gdrive' ? (pol.rcloneRemote || '') : (pol.nasArchiveDir || ''));
    setVal('arch-policy-remote-days', String(pol.remoteRetentionDays ?? 30));
    if (statusEl) {
      statusEl.textContent = `Vault hiện tại: ${data.hostArchiveDir || '—'} • NAS: ${data.detectedNasDir || 'Chưa cấu hình'} • rclone: ${data.detectedRcloneRemote || 'Chưa cấu hình'}`;
    }
    const list = Array.isArray(data.archives) ? data.archives : [];
    if (tbody) {
      if (list.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="dock-empty">Chưa có bản lưu trữ dự án nào.</td></tr>';
      } else {
        tbody.innerHTML = list.map((a) => {
          const sizeStr = a.sizeBytes >= 1048576 ? `${(a.sizeBytes / 1048576).toFixed(2)} MB` : `${(a.sizeBytes / 1024).toFixed(1)} KB`;
          const shaShort = a.sha256 ? `${a.sha256.slice(0, 12)}…` : '—';
          let statusHtml = '';
          if (a.status === 'host_vault') {
            statusHtml = `<span class="arch-badge is-host">Host Vault • còn ${a.hostDaysRemaining ?? '?'} ngày</span>`;
          } else if (a.status === 'offloaded') {
            const remTxt = a.remoteRetentionDays > 0 ? `còn ${a.remoteDaysRemaining ?? '?'} ngày` : 'Vĩnh viễn';
            statusHtml = `<span class="arch-badge is-remote">${esc(a.remoteTarget || 'remote')} • ${remTxt}</span>`;
          } else {
            statusHtml = `<span class="arch-badge is-purged">Đã xóa vĩnh viễn</span>`;
          }
          const openFolderBtn = a.originalPath && a.originalExists !== false
            ? `<button type="button" class="btn btn-xs btn-ghost" data-arch-open-folder="${esc(a.id)}" title="Mở vị trí thư mục trên máy">📂 Mở thư mục</button>`
            : '';
          const missingTag = a.originalExists === false ? `<div class="hdr-sub" style="color:#fbbf24;">⚠️ Thư mục gốc đã xóa khỏi đĩa</div>` : '';
          const actHtml = a.status === 'purged'
            ? (openFolderBtn || '<span class="hdr-sub">—</span>')
            : `<button type="button" class="btn btn-xs btn-primary" data-arch-restore="${esc(a.id)}">♻️ Khôi phục</button>
               ${openFolderBtn}
               ${a.status === 'host_vault' ? `<button type="button" class="btn btn-xs btn-secondary" data-arch-offload="${esc(a.id)}" title="Đẩy sang NAS/Drive ngay">☁️</button>` : ''}`;
          return `
            <tr>
              <td><strong>${esc(a.projectName || a.projectId)}</strong><div class="hdr-sub" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;">${esc(a.originalPath || '')}</div>${missingTag}</td>
              <td>${sizeStr}<div class="hdr-sub">${esc(a.format || '')}</div></td>
              <td><code title="${esc(a.sha256 || '')}">${esc(shaShort)}</code></td>
              <td>${statusHtml}${a.lastOffloadError ? `<div class="hdr-sub" style="color:#fca5a5;">${esc(a.lastOffloadError)}</div>` : ''}</td>
              <td>
                ${a.status === 'purged' ? '—' : `
                  <select class="arch-ret-sel" data-arch-retention="${esc(a.id)}">
                    <option value="30" ${Number(a.remoteRetentionDays) === 30 ? 'selected' : ''}>30 ngày</option>
                    <option value="90" ${Number(a.remoteRetentionDays) === 90 ? 'selected' : ''}>90 ngày</option>
                    <option value="0" ${Number(a.remoteRetentionDays) === 0 ? 'selected' : ''}>Vĩnh viễn</option>
                  </select>`}
              </td>
              <td><div style="display:flex;gap:4px;flex-wrap:wrap;">${actHtml}</div></td>
            </tr>`;
        }).join('');
      }
    }
    if (auditEl) {
      const logs = Array.isArray(data.auditLog) ? data.auditLog : [];
      auditEl.innerHTML = logs.length > 0
        ? logs.map((l) => `<div>[${esc((l.at || '').slice(0, 19).replace('T', ' '))}] <strong>${esc(l.status)}</strong> ${esc(l.message || '')}</div>`).join('')
        : 'Chưa có nhật ký.';
    }
  } catch (err) {
    if (errEl) { errEl.textContent = `❌ ${err.message}`; errEl.classList.remove('hidden'); }
  }
}

window.openProjectArchivesModal = function () {
  document.getElementById('project-archives-modal')?.classList.remove('hidden');
  refreshProjectArchivesModal();
};

function renderProjectBrowserNodes() {
  const el = document.getElementById('proj-node-pills');
  if (!el) return;
  const computers = getDesktopComputersFromRoster();
  const list = computers.length > 0 ? computers : (chatState?.roster || []);
  if (list.length === 0) {
    el.innerHTML = `<span class="hdr-sub">Chưa có máy vi tính nào trực tuyến.</span>`;
    return;
  }
  if (!projBrowserState.nodeId || !list.some((n) => n.nodeId === projBrowserState.nodeId)) {
    projBrowserState.nodeId = chatState?.selfNodeId || list[0].nodeId;
  }
  el.innerHTML = list.map((n) => {
    const ic = n.platform === 'linux' ? '🐧' : (n.platform === 'darwin' ? '🍎' : '💻');
    const act = n.nodeId === projBrowserState.nodeId;
    return `
      <button type="button" class="proj-node-pill ${act ? 'active' : ''}" onclick="selectProjectBrowserNode('${esc(n.nodeId)}')">
        <span>${ic} ${esc(n.nodeName)}</span>
        <span class="hdr-sub">${n.isSelf ? '(Máy này)' : esc(n.platform || '')}</span>
      </button>`;
  }).join('');
}

window.selectProjectBrowserNode = function (nodeId) {
  projBrowserState.nodeId = nodeId;
  projBrowserState.currentPath = '';
  projBrowserState.parentPath = null;
  projBrowserState.nameEditedManually = false;
  renderProjectBrowserNodes();
  loadProjectBrowserDir('', { refresh: true });
};

function guessFolderNameFromPath(p) {
  const clean = String(p || '').replace(/[\\/]+$/, '');
  if (!clean) return '';
  const parts = clean.split(/[\\/]/).filter(Boolean);
  const last = parts[parts.length - 1] || '';
  return last.replace(/:$/, '');
}

async function loadProjectBrowserDir(dirPath = '', { refresh = false } = {}) {
  const entriesEl = document.getElementById('proj-dir-entries');
  const extEl = document.getElementById('proj-external-drives');
  const rootsEl = document.getElementById('proj-standard-roots');
  const extCount = document.getElementById('proj-ext-count');
  const pathInp = document.getElementById('proj-path-input');
  const nameInp = document.getElementById('proj-name-input');
  const upBtn = document.getElementById('btn-proj-up');

  if (!projBrowserState.nodeId) return;
  if (entriesEl) entriesEl.innerHTML = `<div class="dock-empty">⏳ Đang đọc thư mục &amp; thiết bị lưu trữ trên máy...</div>`;

  try {
    const qs = new URLSearchParams({ nodeId: projBrowserState.nodeId });
    if (dirPath) qs.set('path', dirPath);
    if (refresh) qs.set('refresh', '1');
    const res = await fetch(`/api/chat/fs/list?${qs.toString()}`);
    const data = await safeReadJson(res);
    if (!res.ok || !data) {
      if (entriesEl) entriesEl.innerHTML = `<div class="dock-empty">❌ ${esc(data?.error || 'Không mở được thư mục')}</div>`;
      return;
    }

    projBrowserState.currentPath = data.currentPath || '';
    projBrowserState.parentPath = data.parentPath || null;
    if (pathInp) pathInp.value = projBrowserState.currentPath;
    if (upBtn) upBtn.disabled = !projBrowserState.parentPath;

    if (nameInp && !projBrowserState.nameEditedManually) {
      nameInp.value = guessFolderNameFromPath(projBrowserState.currentPath);
    }

    const roots = Array.isArray(data.roots) ? data.roots : [];
    const externals = Array.isArray(data.externalDrives)
      ? data.externalDrives
      : roots.filter((r) => r.isExternal);
    const standardRoots = roots.filter((r) => !r.isExternal);

    if (extCount) {
      extCount.textContent = externals.length > 0
        ? `Phát hiện ${externals.length} thiết bị gắn rời (USB / SSD / NAS)`
        : 'Chưa thấy USB / SSD gắn rời — cắm thiết bị rồi bấm Quét lại';
    }
    if (extEl) {
      extEl.innerHTML = externals.length > 0
        ? externals.map((d) => `
            <button type="button" class="proj-drive-chip external" data-browse-path="${esc(d.path)}" title="${esc(d.path)}">
              ${esc(d.label)}
            </button>`).join('')
        : `<span class="hdr-sub" style="font-size:0.73rem;">💡 Hỗ trợ tự nhận USB, SSD/HDD gắn rời (Windows / Ubuntu / macOS) và ổ mạng.</span>`;
    }
    if (rootsEl) {
      rootsEl.innerHTML = standardRoots.map((r) => `
        <button type="button" class="proj-drive-chip" data-browse-path="${esc(r.path)}" title="${esc(r.path)}">
          ${esc(r.label)}
        </button>`).join('');
    }

    const entries = Array.isArray(data.entries) ? data.entries : [];
    if (entriesEl) {
      if (entries.length === 0) {
        entriesEl.innerHTML = `<div class="dock-empty">Thư mục này đang trống — bạn có thể chọn luôn làm Project hoặc tạo thư mục con mới!</div>`;
      } else {
        entriesEl.innerHTML = entries.map((item) => {
          if (item.isDirectory) {
            return `
              <div class="proj-dir-row is-dir" data-browse-path="${esc(item.path)}">
                <span>📁 <strong>${esc(item.name)}</strong></span>
                <span class="hdr-sub">Mở →</span>
              </div>`;
          }
          return `
            <div class="proj-dir-row is-file">
              <span>📄 ${esc(item.name)}</span>
              <span>${item.size ? `${(item.size / 1024).toFixed(1)} KB` : ''}</span>
            </div>`;
        }).join('');
      }
    }
  } catch (err) {
    if (entriesEl) entriesEl.innerHTML = `<div class="dock-empty">❌ Lỗi kết nối: ${esc(err.message)}</div>`;
  }
}

function openProjectBrowserModal({ returnToDailyTaskModal = false, mode = 'create', projectId = '', hostNodeId = '', projectName = '', currentPath = '' } = {}) {
  projBrowserState.returnToDailyTaskModal = Boolean(returnToDailyTaskModal);
  projBrowserState.modalMode = mode === 'relocate' ? 'relocate' : 'create';
  projBrowserState.relocateProjectId = projectId || '';
  projBrowserState.relocateHostNodeId = hostNodeId || '';
  projBrowserState.relocateProjectName = projectName || '';
  projBrowserState.nameEditedManually = mode === 'relocate';

  const modeBox = document.getElementById('proj-folder-mode-box');
  const submitBtn = document.getElementById('btn-submit-proj-modal');
  const nameInp = document.getElementById('proj-name-input');
  const descInp = document.getElementById('proj-desc-input');
  const titleEl = document.getElementById('proj-modal-title');
  const modalEl = document.getElementById('project-browser-modal');
  const errEl = document.getElementById('proj-modal-error');
  const progEl = document.getElementById('proj-modal-progress');
  if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
  if (progEl) progEl.classList.add('hidden');
  if (submitBtn) submitBtn.disabled = false;

  if (mode === 'relocate') {
    if (hostNodeId) projBrowserState.nodeId = hostNodeId;
    if (titleEl) titleEl.textContent = `📂 Gán / Dời thư mục dự án — ${projectName || projectId}`;
    if (modalEl) modalEl.setAttribute('aria-label', 'Gán / Dời thư mục dự án');
    if (modeBox) modeBox.classList.remove('hidden');
    if (submitBtn) submitBtn.textContent = '📂 Cập nhật thư mục dự án';
    if (nameInp) { nameInp.value = projectName || projectId || 'project'; nameInp.readOnly = true; nameInp.required = false; }
    if (descInp) descInp.value = '';
    const rBind = document.querySelector('input[name="proj-folder-mode"][value="bind"]');
    if (rBind) rBind.checked = true;
  } else {
    if (titleEl) titleEl.textContent = '📁 Tạo Project mới — Chọn Máy vi tính & Thư mục dự án';
    if (modalEl) modalEl.setAttribute('aria-label', 'Tạo Project mới');
    if (modeBox) modeBox.classList.add('hidden');
    if (submitBtn) submitBtn.textContent = '✅ Tạo & Mở Project này';
    if (nameInp) { nameInp.readOnly = false; nameInp.required = true; }
    if (descInp) descInp.value = '';
  }
  document.getElementById('proj-create-missing').checked = mode === 'relocate';
  renderProjectBrowserNodes();
  document.getElementById('project-browser-modal')?.classList.remove('hidden');
  closeMobileMenu();
  loadProjectBrowserDir(mode === 'relocate' ? (currentPath || '') : '', { refresh: true });
}

function closeProjectBrowserModal() {
  document.getElementById('project-browser-modal')?.classList.add('hidden');
}

function toggleWorkspacePanel(forceState = null) {
  const isNarrow = window.innerWidth <= 980;
  const wsAside = document.getElementById('chat-workspace-aside');
  const backdrop = document.getElementById('menu-backdrop');
  if (isNarrow) {
    const willOpen = forceState !== null ? Boolean(forceState) : !wsAside?.classList.contains('mobile-open');
    document.getElementById('chat-menu-aside')?.classList.remove('open');
    document.getElementById('chat-right-dock')?.classList.remove('mobile-open');
    wsAside?.classList.toggle('mobile-open', willOpen);
    backdrop?.classList.toggle('hidden', !willOpen);
    syncChatDrawerMenuLabels();
    return;
  }
  const shell = document.getElementById('chat-view');
  const collapsed = forceState !== null ? !forceState : !shell?.classList.contains('ws-collapsed');
  shell?.classList.toggle('ws-collapsed', collapsed);
  localStorage.setItem('tunlink_chat_ws_collapsed', collapsed ? '1' : '0');
  syncChatDrawerMenuLabels();
}

function initProjectWorkspaceControls() {
  if (window.innerWidth > 980 && localStorage.getItem('tunlink_chat_ws_collapsed') === '1') {
    document.getElementById('chat-view')?.classList.add('ws-collapsed');
    const menuBtn = document.getElementById('btn-menu-ws-panel');
    if (menuBtn) {
      menuBtn.classList.remove('active-item');
      setMenuItemLabel(menuBtn, '📁', 'Bảng Dự án & Hội thoại: Ẩn');
    }
  }

  document.getElementById('btn-toggle-ws-panel')?.addEventListener('click', () => toggleWorkspacePanel());
  document.getElementById('btn-collapse-ws')?.addEventListener('click', () => toggleWorkspacePanel(false));
  document.getElementById('btn-menu-ws-panel')?.addEventListener('click', () => {
    closeMobileMenu();
    toggleWorkspacePanel();
  });
  document.getElementById('btn-hdr-new-conv')?.addEventListener('click', () => {
    freeChatAllianceOverride = null;
    lastProjAllyFp = '';
    if (typeof syncProjectAllianceBar === 'function') syncProjectAllianceBar();
    const ap = getActiveWorkspaceProject();
    createNewConversation(ap?.hostNodeId || '', ap?.projectId || '');
  });

  document.getElementById('btn-open-project-archives')?.addEventListener('click', () => window.openProjectArchivesModal());
  document.getElementById('btn-sdel-open-folder')?.addEventListener('click', async () => {
    if (!safeDeleteTarget) return;
    try {
      const res = await fetch('/api/projects/open-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetNodeId: safeDeleteTarget.targetNodeId, projectId: safeDeleteTarget.projectId, path: safeDeleteTarget.projectPath })
      });
      const d = await safeReadJson(res);
      if (!res.ok || !d?.ok) return showToast(`❌ ${d?.error || 'Không mở được thư mục'}`);
      showToast(`📂 Đã mở thư mục: ${d.openedPath}`);
    } catch (err) {
      showToast(`❌ ${err.message}`);
    }
  });
  document.getElementById('btn-close-arch-modal')?.addEventListener('click', () => document.getElementById('project-archives-modal')?.classList.add('hidden'));
  document.getElementById('btn-close-sdel-modal')?.addEventListener('click', closeSafeDeleteModal);
  document.getElementById('btn-cancel-sdel-modal')?.addEventListener('click', closeSafeDeleteModal);
  const sdelModal = document.getElementById('safe-delete-project-modal');
  sdelModal?.addEventListener('click', (e) => {
    const card = e.target.closest?.('.sdel-radio-card');
    if (card) {
      const m = card.getAttribute('data-sdel-mode') || card.querySelector('input[name="sdel-mode"]')?.value || 'unlink_only';
      syncSafeDeleteModeUi(m);
    } else if (e.target === sdelModal) {
      closeSafeDeleteModal();
    }
  });
  sdelModal?.addEventListener('change', (e) => {
    if (e.target?.name === 'sdel-mode') {
      syncSafeDeleteModeUi(e.target.value);
    }
  });
  document.getElementById('sdel-confirm-input')?.addEventListener('input', (e) => {
    const confirmBtn = document.getElementById('btn-confirm-sdel-modal');
    const lockHint = document.getElementById('sdel-lock-hint');
    if (!confirmBtn || !safeDeleteTarget) return;
    const matched = normalizeConfirmText(e.target.value) === normalizeConfirmText(safeDeleteTarget.projectName);
    confirmBtn.disabled = !matched;
    if (lockHint) {
      lockHint.textContent = matched
        ? '✅ Đã khớp tên dự án — có thể bấm xác nhận.'
        : '🔒 Nhập đúng tên dự án ở trên để mở khóa nút xác nhận.';
      lockHint.classList.toggle('is-unlocked', matched);
    }
  });
  document.getElementById('btn-confirm-sdel-modal')?.addEventListener('click', async () => {
    if (!safeDeleteTarget) return;
    const errEl = document.getElementById('sdel-error');
    const confirmBtn = document.getElementById('btn-confirm-sdel-modal');
    const mode = syncSafeDeleteModeUi();
    const confirmProjectName = normalizeConfirmText(document.getElementById('sdel-confirm-input')?.value);
    const remoteRetentionDays = Number(document.getElementById('sdel-retention-select')?.value ?? 30);
    if (confirmProjectName !== normalizeConfirmText(safeDeleteTarget.projectName)) {
      if (errEl) { errEl.textContent = `Vui lòng gõ chính xác "${safeDeleteTarget.projectName}".`; errEl.classList.remove('hidden'); }
      return;
    }
    if (errEl) errEl.classList.add('hidden');
    if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = mode === 'archive_and_delete' ? '⏳ Đang nén & xác minh...' : '⏳ Đang gỡ...'; }
    try {
      const res = await fetch('/api/chat/projects/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetNodeId: safeDeleteTarget.targetNodeId,
          projectId: safeDeleteTarget.projectId,
          deleteMode: mode,
          confirmProjectName,
          remoteRetentionDays
        })
      });
      const data = await safeReadJson(res);
      if (!res.ok || !data?.ok) {
        if (errEl) { errEl.textContent = `❌ ${data?.error || `Lỗi xóa dự án (HTTP ${res.status})`}`; errEl.classList.remove('hidden'); }
        return;
      }
      const deletedTarget = { ...safeDeleteTarget };
      closeSafeDeleteModal();
      const ap = getActiveWorkspaceProject();
      if (ap && ap.hostNodeId === deletedTarget.targetNodeId && ap.projectId === deletedTarget.projectId) {
        localStorage.removeItem('tunlink_chat_active_project_v1');
        const sel = document.getElementById('sel-project');
        if (sel) sel.value = '';
      }
      lastRosterFingerprint = '';
      lastDailyFingerprint = '';
      showToast(mode === 'archive_and_delete'
        ? `🗄️ Đã nén backup, xác minh SHA-256 & xóa dự án "${deletedTarget.projectName}".`
        : `🗄️ Đã chuyển dự án "${deletedTarget.projectName}" về mục Lưu trữ (30–90 ngày).`);
      fetchChatState();
    } catch (err) {
      if (errEl) { errEl.textContent = `❌ ${err.message}`; errEl.classList.remove('hidden'); }
    } finally {
      if (confirmBtn) {
        const curMode = document.querySelector('input[name="sdel-mode"]:checked')?.value || 'archive_keep_folder';
        confirmBtn.textContent = curMode === 'archive_and_delete' ? '🗜️ Nén Backup & Xóa thư mục' : '🗄️ Chuyển về Lưu trữ';
        const matched = Boolean(safeDeleteTarget && normalizeConfirmText(document.getElementById('sdel-confirm-input')?.value) === normalizeConfirmText(safeDeleteTarget.projectName));
        confirmBtn.disabled = !matched;
      }
    }
  });
  document.getElementById('btn-arch-save-policy')?.addEventListener('click', async () => {
    const target = document.getElementById('arch-policy-target')?.value || 'none';
    const remoteVal = document.getElementById('arch-policy-remote')?.value.trim() || '';
    const payload = {
      archiveDir: document.getElementById('arch-policy-dir')?.value.trim() || '',
      hostRetentionDays: Math.max(30, Math.min(90, Number(document.getElementById('arch-policy-host-days')?.value || 30))),
      remoteTarget: target,
      nasArchiveDir: target === 'nas' ? remoteVal : '',
      rcloneRemote: target === 'gdrive' ? remoteVal : '',
      remoteRetentionDays: Number(document.getElementById('arch-policy-remote-days')?.value ?? 30)
    };
    const res = await fetch('/api/projects/archives/policy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await safeReadJson(res);
    if (!res.ok || !data?.ok) return showToast(`❌ ${data?.error || 'Không lưu được chính sách'}`);
    showToast('✅ Đã lưu chính sách lưu trữ dự án.');
    refreshProjectArchivesModal();
  });
  document.getElementById('btn-arch-run-tick')?.addEventListener('click', async () => {
    const res = await fetch('/api/projects/archives/offload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
    const data = await safeReadJson(res);
    if (!res.ok || !data?.ok) return showToast(`❌ ${data?.error || 'Lỗi chạy lifecycle'}`);
    showToast(`✅ Lifecycle xong (offload: ${data.offloaded?.length || 0}, purge: ${data.purged?.length || 0})`);
    refreshProjectArchivesModal();
  });
  document.getElementById('arch-table-body')?.addEventListener('click', async (e) => {
    const openBtn = e.target.closest('[data-arch-open-folder]');
    if (openBtn) {
      const res = await fetch('/api/projects/open-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archiveId: openBtn.dataset.archOpenFolder })
      });
      const data = await safeReadJson(res);
      if (!res.ok || !data?.ok) return showToast(`❌ ${data?.error || 'Không mở được thư mục'}`);
      showToast(`📂 Đã mở thư mục: ${data.openedPath}`);
      return;
    }
    const restBtn = e.target.closest('[data-arch-restore]');
    if (restBtn) {
      restBtn.disabled = true;
      const res = await fetch('/api/projects/archives/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archiveId: restBtn.dataset.archRestore }) });
      const data = await safeReadJson(res);
      restBtn.disabled = false;
      if (!res.ok || !data?.ok) return showToast(`❌ ${data?.error || 'Khôi phục thất bại'}`);
      showToast(`♻️ Đã khôi phục dự án → ${data.restoredPath}`);
      lastRosterFingerprint = '';
      fetchChatState();
      refreshProjectArchivesModal();
      return;
    }
    const offBtn = e.target.closest('[data-arch-offload]');
    if (offBtn) {
      offBtn.disabled = true;
      const res = await fetch('/api/projects/archives/offload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archiveId: offBtn.dataset.archOffload }) });
      const data = await safeReadJson(res);
      offBtn.disabled = false;
      if (!res.ok || !data?.ok) return showToast(`❌ ${data?.error || 'Offload thất bại'}`);
      showToast('☁️ Đã đẩy lưu trữ sang remote & xác minh xong!');
      refreshProjectArchivesModal();
    }
  });
  document.getElementById('arch-table-body')?.addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-arch-retention]');
    if (!sel) return;
    const res = await fetch('/api/projects/archives/retention', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archiveId: sel.dataset.archRetention, remoteRetentionDays: Number(sel.value) }) });
    const data = await safeReadJson(res);
    if (!res.ok || !data?.ok) return showToast(`❌ ${data?.error || 'Cập nhật retention lỗi'}`);
    showToast('✅ Đã cập nhật thời hạn lưu trữ.');
    refreshProjectArchivesModal();
  });

  document.getElementById('btn-open-project-modal')?.addEventListener('click', () => openProjectBrowserModal());
  document.getElementById('active-workspace-pill')?.addEventListener('click', () => openProjectBrowserModal());
  document.getElementById('btn-close-proj-modal')?.addEventListener('click', closeProjectBrowserModal);
  document.getElementById('btn-cancel-proj-modal')?.addEventListener('click', closeProjectBrowserModal);
  document.getElementById('project-browser-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'project-browser-modal') closeProjectBrowserModal();
  });

  // Search, filter pills, 3-dots popover dismissal, Move-to-Project modal & header quick rename
  document.getElementById('ws-conv-search')?.addEventListener('input', (e) => {
    convSearchQuery = e.target.value || '';
    lastWorkspaceTreeFingerprint = '';
    if (chatState) renderWorkspaceTree(chatState.roster || [], chatState.conversations || []);
  });
  document.querySelectorAll('.ws-filter-pill[data-conv-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      convFilterMode = btn.dataset.convFilter || 'all';
      document.querySelectorAll('.ws-filter-pill[data-conv-filter]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      closeConvActionMenu();
      lastWorkspaceTreeFingerprint = '';
      if (chatState) renderWorkspaceTree(chatState.roster || [], chatState.conversations || []);
    });
  });
  document.getElementById('workspace-tree-list')?.addEventListener('scroll', closeConvActionMenu);
  document.addEventListener('click', (e) => {
    if (!openConvMenuId) return;
    if (e.target?.closest?.('#conv-action-popover') || e.target?.closest?.('.ws-conv-more-btn')) return;
    closeConvActionMenu();
  });
  window.addEventListener('resize', closeConvActionMenu);

  document.getElementById('btn-close-move-modal')?.addEventListener('click', closeMoveConversationModal);
  document.getElementById('btn-cancel-move-modal')?.addEventListener('click', closeMoveConversationModal);
  document.getElementById('conv-move-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'conv-move-modal') closeMoveConversationModal();
  });
  document.getElementById('hdr-conv-title')?.addEventListener('dblclick', () => {
    if (!activeConversationId) return;
    const conv = (chatState?.conversations || []).find((c) => c.id === activeConversationId);
    if (conv) renameConversationPrompt(conv.id, conv.title);
  });

  // Sync manual changes on #sel-project in Settings drawer
  document.getElementById('sel-project')?.addEventListener('change', (e) => {
    let hostNodeId = '';
    let projectId = '';
    try {
      const parsed = JSON.parse(e.target.value || '{}');
      hostNodeId = parsed.hostNodeId || '';
      projectId = parsed.projectId || '';
    } catch {}
    selectWorkspaceProject(hostNodeId, projectId);
  });
  document.getElementById('sel-lead-ai')?.addEventListener('change', () => {
    updateActiveWorkspaceBadge();
  });

  document.getElementById('proj-name-input')?.addEventListener('input', () => {
    projBrowserState.nameEditedManually = true;
  });

  document.getElementById('btn-proj-refresh-drives')?.addEventListener('click', () => {
    showToast('🔄 Đang quét lại USB, SSD gắn rời & ổ đĩa...');
    loadProjectBrowserDir(projBrowserState.currentPath, { refresh: true });
  });

  document.getElementById('btn-proj-up')?.addEventListener('click', () => {
    if (projBrowserState.parentPath) {
      projBrowserState.nameEditedManually = false;
      loadProjectBrowserDir(projBrowserState.parentPath);
    }
  });

  document.getElementById('btn-proj-go')?.addEventListener('click', () => {
    const p = document.getElementById('proj-path-input')?.value.trim() || '';
    projBrowserState.nameEditedManually = false;
    loadProjectBrowserDir(p);
  });

  document.getElementById('proj-path-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const p = e.target.value.trim();
      projBrowserState.nameEditedManually = false;
      loadProjectBrowserDir(p);
    }
  });

  // Click delegation for drives, roots & directory entries
  const modalBody = document.querySelector('#project-browser-modal .proj-modal-body');
  modalBody?.addEventListener('click', (e) => {
    const target = e.target.closest('[data-browse-path]');
    if (!target) return;
    const nextPath = target.dataset.browsePath || '';
    if (!nextPath) return;
    projBrowserState.nameEditedManually = false;
    loadProjectBrowserDir(nextPath);
  });

  // Create new folder right on target machine / USB / SSD
  document.getElementById('btn-proj-mkdir')?.addEventListener('click', async () => {
    const folderName = prompt('Nhập tên thư mục mới muốn tạo trong thư mục hiện tại:');
    if (!folderName || !folderName.trim()) return;
    try {
      const res = await fetch('/api/chat/fs/mkdir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetNodeId: projBrowserState.nodeId,
          parentPath: projBrowserState.currentPath,
          name: folderName.trim()
        })
      });
      const data = await safeReadJson(res);
      if (!res.ok || !data) return showToast(`❌ ${data?.error || 'Không tạo được thư mục'}`);
      projBrowserState.nameEditedManually = false;
      showToast(`📁 Đã tạo thư mục: ${data.name}`);
      loadProjectBrowserDir(data.path);
    } catch (err) {
      showToast(`❌ ${err.message}`);
    }
  });

  async function handleProjectRelocateSubmit({ projPath, createIfMissing, submitBtn, errEl, progEl, progFill, progText, showModalErr }) {
    if (!projPath) return showModalErr('⚠️ Hãy chọn hoặc nhập đường dẫn thư mục đích.');
    const folderMode = document.querySelector('input[name="proj-folder-mode"]:checked')?.value || 'bind';
    const srcHostNodeId = projBrowserState.relocateHostNodeId || projBrowserState.nodeId;
    const dstNodeId = projBrowserState.nodeId || srcHostNodeId;
    const useAsync = folderMode !== 'bind' || (dstNodeId && dstNodeId !== srcHostNodeId);
    if (submitBtn) submitBtn.disabled = true;
    if (progEl && useAsync) {
      progEl.classList.remove('hidden');
      if (progFill) progFill.style.width = '8%';
      if (progText) progText.textContent = 'Đang khởi tạo tác vụ...';
    }
    try {
      const res = await fetch('/api/chat/projects/folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hostNodeId: srcHostNodeId,
          targetNodeId: dstNodeId,
          projectId: projBrowserState.relocateProjectId,
          targetPath: projPath,
          mode: folderMode,
          createIfMissing,
          async: useAsync
        })
      });
      const data = await safeReadJson(res);
      if (!res.ok || !data?.ok) {
        return showModalErr(`❌ ${data?.error || `Lỗi cập nhật thư mục (HTTP ${res.status})`}`);
      }
      let finalResult = data;
      if (data.async && data.jobId) {
        const startedAt = Date.now();
        while (Date.now() - startedAt < 10 * 60 * 1000) {
          await new Promise((r) => setTimeout(r, 400));
          const jr = await fetch(`/api/chat/projects/jobs/${encodeURIComponent(data.jobId)}`, { cache: 'no-store' });
          const jd = await safeReadJson(jr);
          if (!jr.ok || !jd?.job) {
            return showModalErr(`❌ ${jd?.error || 'Mất kết nối theo dõi tiến trình.'}`);
          }
          const job = jd.job;
          if (progFill) progFill.style.width = `${Math.max(5, Math.min(100, Number(job.percent || 0)))}%`;
          if (progText) progText.textContent = job.message || job.phase || 'Đang xử lý...';
          if (job.status === 'done') {
            finalResult = job.result || data;
            break;
          }
          if (job.status === 'error') {
            return showModalErr(`❌ ${job.error || 'Di dời/sao chép thư mục thất bại.'}`);
          }
        }
      }
      closeProjectBrowserModal();
      lastRosterFingerprint = '';
      await fetchChatState();
      updateProjectContextBar();
      const modeLabel = folderMode === 'move' ? 'Đã di dời' : folderMode === 'copy' ? 'Đã sao chép' : 'Đã gán';
      showToast(`✅ ${modeLabel} thư mục dự án → ${finalResult.newPath || projPath}`);
    } catch (err) {
      showModalErr(`❌ ${err?.message || 'Lỗi mạng'}`);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  // Submit Create OR Relocate Project Folder
  document.getElementById('proj-create-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('proj-name-input')?.value.trim();
    const projPath = document.getElementById('proj-path-input')?.value.trim();
    const description = document.getElementById('proj-desc-input')?.value.trim();
    const createIfMissing = Boolean(document.getElementById('proj-create-missing')?.checked);
    const submitBtn = document.getElementById('btn-submit-proj-modal');
    const errEl = document.getElementById('proj-modal-error');
    const progEl = document.getElementById('proj-modal-progress');
    const progFill = document.getElementById('proj-progress-fill');
    const progText = document.getElementById('proj-progress-text');
    const showModalErr = (msg) => {
      if (errEl) { errEl.textContent = msg; errEl.classList.remove('hidden'); }
      showToast(msg);
    };
    if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }

    if (projBrowserState.modalMode === 'relocate' && projBrowserState.relocateProjectId) {
      await handleProjectRelocateSubmit({ projPath, createIfMissing, submitBtn, errEl, progEl, progFill, progText, showModalErr });
      return;
    }

    if (!name || !projPath) {
      return showModalErr('⚠️ Dự án bắt buộc phải có thư mục trên máy và tên Project.');
    }
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await fetch('/api/chat/projects/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetNodeId: projBrowserState.nodeId,
          name,
          path: projPath,
          description,
          createIfMissing
        })
      });
      const data = await safeReadJson(res);
      if (!res.ok || !data || !data.project) return showModalErr(`❌ ${data?.error || 'Không tạo được Project'}`);

      closeProjectBrowserModal();
      const createdProj = data.project;
      const hostNodeId = data.hostNodeId || projBrowserState.nodeId;
      const projVal = JSON.stringify({ hostNodeId, projectId: createdProj.id });
      try { localStorage.setItem('tunlink_chat_active_project_v1', projVal); } catch {}

      lastRosterFingerprint = '';
      lastDailyFingerprint = '';
      await fetchChatState();

      // Ensure newly created project is selected cleanly with a fresh conversation & scoped right dock
      const sel = document.getElementById('sel-project');
      if (sel) sel.value = projVal;
      await selectWorkspaceProject(hostNodeId, createdProj.id);

      if (projBrowserState.returnToDailyTaskModal) {
        populateDailyTaskModalSelectors([], hostNodeId, createdProj.id);
        const rProj = document.getElementById('dt-scope-project');
        if (rProj) rProj.checked = true;
        updateDailyScopeModalUi();
      }

      showToast(`✅ Đã tạo & mở Project "${createdProj.name}"!`);
    } catch (err) {
      showModalErr(`❌ ${err.message}`);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

// =====================================================================
// PER-PROJECT PERSISTENT AI CONTEXT BRAIN & FOLDER BIND/RELOCATE UI
// =====================================================================
let activeProjectCtxState = null;

function updateProjectContextBar() {
  const bar = document.getElementById('project-context-bar');
  const lbl = document.getElementById('proj-ctx-folder-label');
  if (!bar) return;
  const ap = typeof getActiveWorkspaceProject === 'function' ? getActiveWorkspaceProject() : null;
  if (!ap || !ap.projectId) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  if (lbl) {
    const pText = ap.projectPath ? `📁 ${ap.projectPath}` : '⚠️ Chưa gán thư mục — bấm "Gán / Dời folder"';
    lbl.textContent = pText;
    lbl.title = ap.projectPath || 'Chưa gán thư mục';
  }
}

async function openProjectContextModal(hostNodeId = '', projectId = '') {
  const ap = (!projectId && typeof getActiveWorkspaceProject === 'function') ? getActiveWorkspaceProject() : null;
  const hId = hostNodeId || ap?.hostNodeId || '';
  const pId = projectId || ap?.projectId || '';
  if (!pId) return showToast('⚠️ Hãy chọn một dự án trước.');

  const modal = document.getElementById('project-context-modal');
  const titleEl = document.getElementById('pctx-title');
  const healthEl = document.getElementById('pctx-folder-health');
  if (modal) modal.classList.remove('hidden');
  if (healthEl) healthEl.textContent = '⏳ Đang tải ngữ cảnh dự án...';

  try {
    const res = await fetch(`/api/chat/projects/context?hostNodeId=${encodeURIComponent(hId)}&projectId=${encodeURIComponent(pId)}`);
    const data = await safeReadJson(res);
    if (!res.ok || !data?.ok || !data.context) {
      if (healthEl) healthEl.textContent = `❌ ${data?.error || `HTTP ${res.status}`}`;
      return;
    }
    const ctx = data.context;
    activeProjectCtxState = { hostNodeId: data.hostNodeId || hId, projectId: pId, context: ctx };
    if (titleEl) titleEl.textContent = `🧠 Ngữ cảnh AI: ${ctx.project_name || pId}`;
    if (healthEl) {
      const fh = ctx.folder_health || {};
      healthEl.textContent = !fh.bound
        ? '⚠️ Chưa gán thư mục dự án'
        : fh.missingFolder
        ? `⚠️ Thư mục không tồn tại: ${ctx.project_path}`
        : `📁 ${ctx.project_path}${fh.hasContextFile ? ' • ✅ .tunlink/CONTEXT.md' : ''}`;
    }
    document.getElementById('pctx-goal').value = ctx.goal || '';
    document.getElementById('pctx-stack').value = ctx.stack || '';
    document.getElementById('pctx-key-files').value = (ctx.key_files || []).join(', ');
    document.getElementById('pctx-architecture').value = ctx.architecture || '';
    document.getElementById('pctx-rules').value = ctx.rules || '';
    document.getElementById('pctx-decisions').value = (ctx.decisions || []).map((d) => d.text).join('\n');
    document.getElementById('pctx-tasks').value = (ctx.active_tasks || []).filter((t) => t.status !== 'done').map((t) => t.title).join('\n');
    const runsEl = document.getElementById('pctx-recent-runs');
    if (runsEl) {
      const runs = ctx.recent_runs || [];
      runsEl.innerHTML = runs.length > 0
        ? `<strong>🕒 ${runs.length} lần AI chạy gần nhất:</strong><br/>` + runs.slice(0, 5).map((r) => `• ${esc(String(r.instruction || '').slice(0, 100))}${r.summary ? ` → ${esc(String(r.summary).slice(0, 120))}` : ''}`).join('<br/>')
        : 'Chưa có lịch sử AI chạy nào cho dự án này.';
    }
  } catch (err) {
    if (healthEl) healthEl.textContent = `❌ ${err?.message || 'Lỗi tải ngữ cảnh'}`;
  }
}

document.getElementById('btn-open-project-context')?.addEventListener('click', () => openProjectContextModal());
document.getElementById('btn-open-project-folder')?.addEventListener('click', () => {
  const ap = typeof getActiveWorkspaceProject === 'function' ? getActiveWorkspaceProject() : null;
  if (!ap?.projectId) return showToast('⚠️ Hãy chọn một dự án trước.');
  openProjectBrowserModal({
    mode: 'relocate',
    hostNodeId: ap.hostNodeId,
    projectId: ap.projectId,
    projectName: ap.projectName,
    currentPath: ap.projectPath || ''
  });
});
document.getElementById('btn-close-pctx-modal')?.addEventListener('click', () => document.getElementById('project-context-modal')?.classList.add('hidden'));
document.getElementById('btn-cancel-pctx-modal')?.addEventListener('click', () => document.getElementById('project-context-modal')?.classList.add('hidden'));
document.getElementById('btn-pctx-relocate')?.addEventListener('click', () => {
  if (!activeProjectCtxState) return;
  document.getElementById('project-context-modal')?.classList.add('hidden');
  openProjectBrowserModal({
    mode: 'relocate',
    hostNodeId: activeProjectCtxState.hostNodeId,
    projectId: activeProjectCtxState.projectId,
    projectName: activeProjectCtxState.context?.project_name || activeProjectCtxState.projectId,
    currentPath: activeProjectCtxState.context?.project_path || ''
  });
});
document.getElementById('btn-pctx-rescan')?.addEventListener('click', async () => {
  if (!activeProjectCtxState) return;
  try {
    const res = await fetch('/api/chat/projects/context', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hostNodeId: activeProjectCtxState.hostNodeId,
        projectId: activeProjectCtxState.projectId,
        rescanFolder: true
      })
    });
    const data = await safeReadJson(res);
    if (res.ok && data?.ok && data.context) {
      showToast('🔍 Đã tự quét Tech Stack & file chính từ thư mục!');
      openProjectContextModal(activeProjectCtxState.hostNodeId, activeProjectCtxState.projectId);
    } else {
      showToast(`❌ ${data?.error || `HTTP ${res.status}`}`);
    }
  } catch (err) {
    showToast(`❌ ${err?.message || 'Lỗi quét thư mục'}`);
  }
});
document.getElementById('pctx-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!activeProjectCtxState) return;
  const decisions = String(document.getElementById('pctx-decisions')?.value || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const active_tasks = String(document.getElementById('pctx-tasks')?.value || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map((title) => ({ title, status: 'open' }));
  try {
    const res = await fetch('/api/chat/projects/context', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hostNodeId: activeProjectCtxState.hostNodeId,
        projectId: activeProjectCtxState.projectId,
        goal: document.getElementById('pctx-goal')?.value || '',
        stack: document.getElementById('pctx-stack')?.value || '',
        key_files: document.getElementById('pctx-key-files')?.value || '',
        architecture: document.getElementById('pctx-architecture')?.value || '',
        rules: document.getElementById('pctx-rules')?.value || '',
        decisions,
        active_tasks
      })
    });
    const data = await safeReadJson(res);
    if (!res.ok || !data?.ok) return showToast(`❌ ${data?.error || `HTTP ${res.status}`}`);
    showToast('💾 Đã lưu bộ nhớ ngữ cảnh dự án (.tunlink/CONTEXT.md)!');
    document.getElementById('project-context-modal')?.classList.add('hidden');
  } catch (err) {
    showToast(`❌ ${err?.message || 'Lỗi lưu ngữ cảnh'}`);
  }
});

// =====================================================================
// GLOBAL DEFAULT & PER-PROJECT SWARM ALLIANCE OPT-IN BAR (Inheritance + Override)
// =====================================================================
let freeChatAllianceOverride = null; // null = inherit server defaultChatAlliance for new chats!
let lastProjAllyFp = '';
let lastChatAllyDefFp = '';

function getDefaultChatAllianceObj() {
  const def = chatState?.alliance?.defaultChatAlliance || {};
  return {
    enabled: Boolean(def.defaultEnabled),
    scope: def.defaultScope || 'private-only',
    groupId: String(def.defaultGroupId || ''),
    maxTokenBudget: Number(def.defaultMaxTokenBudget) || 4000,
    inheritedFromDefault: true
  };
}

function getCurrentProjectAllianceSelection() {
  const chk = document.getElementById('chk-project-alliance');
  const sel = document.getElementById('sel-project-alliance-scope');
  const enabled = Boolean(chk && chk.checked);
  const rawVal = sel ? String(sel.value || 'private-only') : 'private-only';
  if (rawVal.startsWith('group:')) {
    return { enabled, scope: 'group', groupId: rawVal.slice('group:'.length) };
  }
  return { enabled, scope: rawVal || 'private-only', groupId: '' };
}

function syncChatAllianceDefaultsDrawer() {
  const chk = document.getElementById('chk-chat-ally-def-enabled');
  const sel = document.getElementById('sel-chat-ally-def-scope');
  const pill = document.getElementById('chat-ally-def-pill');
  if (!chk || !sel) return;

  const allyMeta = chatState?.alliance || {};
  const def = allyMeta.defaultChatAlliance || {};
  const activeGroups = (allyMeta.privateGroups || []).filter((g) => g && g.active);
  const fp = JSON.stringify({ def, groups: activeGroups, onlinePub: allyMeta.onlinePublicPeers || 0 });
  if (fp === lastChatAllyDefFp) return;
  lastChatAllyDefFp = fp;

  const opts = [
    `<option value="private-only">🔒 Chỉ Nhóm Bạn Riêng (0 Token • Bảo mật nhất)</option>`
  ];
  for (const g of activeGroups) {
    opts.push(`<option value="${esc(`group:${g.groupId}`)}">👥 Nhóm chỉ định: ${esc(g.name)} (0 Token • ${g.onlineMembers || 0} online)</option>`);
  }
  opts.push(`<option value="auto-private-first">🌐 Nhóm Bạn ưu tiên + Liên minh Toàn cầu (${allyMeta.onlinePublicPeers || 0} online)</option>`);
  opts.push(`<option value="public">⛓️ Liên minh Toàn cầu (Blockchain Token • ${allyMeta.onlinePublicPeers || 0} online)</option>`);
  sel.innerHTML = opts.join('');

  const targetVal = def.defaultScope === 'group' && def.defaultGroupId ? `group:${def.defaultGroupId}` : (def.defaultScope || 'private-only');
  sel.value = Array.from(sel.options).some((o) => o.value === targetVal) ? targetVal : 'private-only';
  chk.checked = Boolean(def.defaultEnabled);
  if (pill) {
    pill.textContent = chk.checked ? '🟢 Mặc định: BẬT' : '🔒 Mặc định: TẮT';
  }
}

function syncProjectAllianceBar() {
  syncChatAllianceDefaultsDrawer();
  const bar = document.getElementById('project-alliance-bar');
  const chk = document.getElementById('chk-project-alliance');
  const sel = document.getElementById('sel-project-alliance-scope');
  const lbl = document.getElementById('proj-ally-label');
  const shield = document.getElementById('proj-ally-shield-pill');
  const resetBtn = document.getElementById('btn-proj-ally-reset');
  if (!bar || !chk || !sel) return;

  const wsKey = getActiveWorkspaceKey();
  const ap = getActiveWorkspaceProject();
  const allyMeta = chatState?.alliance || {};
  const activeGroups = (allyMeta.privateGroups || []).filter((g) => g && g.active);
  const defObj = getDefaultChatAllianceObj();
  const explicitProjPref = wsKey ? allyMeta.projectAlliancePrefs?.[wsKey] : null;
  const effectivePref = wsKey
    ? (explicitProjPref ? { ...explicitProjPref, inheritedFromDefault: false } : defObj)
    : (freeChatAllianceOverride ? { ...freeChatAllianceOverride, inheritedFromDefault: false } : defObj);

  const fp = JSON.stringify({ wsKey, projName: ap?.projectName || '', effectivePref, groups: activeGroups, onlinePub: allyMeta.onlinePublicPeers || 0, joined: Boolean(allyMeta.joined) });
  if (fp === lastProjAllyFp) return;
  lastProjAllyFp = fp;

  if (lbl) {
    const modeHint = effectivePref.inheritedFromDefault ? ' (theo mặc định)' : ' (tùy chỉnh riêng)';
    lbl.textContent = ap?.projectName
      ? `Cho phép nhờ Liên minh hỗ trợ dự án "${ap.projectName}"${modeHint}`
      : `Nhờ Liên minh hỗ trợ đoạn chat này${modeHint}`;
  }

  const opts = [
    `<option value="private-only">🔒 Chỉ Nhóm Bạn Riêng (0 Token • Bảo mật nhất)</option>`
  ];
  for (const g of activeGroups) {
    opts.push(
      `<option value="${esc(`group:${g.groupId}`)}">👥 Nhóm: ${esc(g.name)} (0 Token • ${g.onlineMembers || 0} online)</option>`
    );
  }
  opts.push(`<option value="auto-private-first">🌐 Nhóm Bạn ưu tiên + Liên minh Toàn cầu (${allyMeta.onlinePublicPeers || 0} online)</option>`);
  opts.push(`<option value="public">⛓️ Liên minh Toàn cầu (Blockchain Token • ${allyMeta.onlinePublicPeers || 0} online)</option>`);
  sel.innerHTML = opts.join('');

  const targetVal = effectivePref.scope === 'group' && effectivePref.groupId ? `group:${effectivePref.groupId}` : (effectivePref.scope || 'private-only');
  if (Array.from(sel.options).some((o) => o.value === targetVal)) {
    sel.value = targetVal;
  } else {
    sel.value = 'private-only';
  }

  chk.checked = Boolean(effectivePref.enabled);
  sel.disabled = !chk.checked;
  bar.classList.toggle('is-off', !chk.checked);
  if (resetBtn) {
    resetBtn.classList.toggle('hidden', Boolean(effectivePref.inheritedFromDefault));
  }

  if (shield) {
    shield.textContent = chk.checked
      ? '🛡️ BẬT bảo vệ: Tự ẩn bí mật • Chỉ gửi văn bản • Cấm Shell/File'
      : '🔒 ĐANG TẮT: 100% xử lý nội bộ trên máy của bạn';
  }
  syncMobileExtrasIndicator();
}

async function saveProjectAllianceBarSelection() {
  const wsKey = getActiveWorkspaceKey();
  const choice = getCurrentProjectAllianceSelection();
  const bar = document.getElementById('project-alliance-bar');
  const sel = document.getElementById('sel-project-alliance-scope');
  const shield = document.getElementById('proj-ally-shield-pill');
  const resetBtn = document.getElementById('btn-proj-ally-reset');
  if (sel) sel.disabled = !choice.enabled;
  if (bar) bar.classList.toggle('is-off', !choice.enabled);
  if (resetBtn) resetBtn.classList.remove('hidden');
  if (shield) {
    shield.textContent = choice.enabled
      ? '🛡️ BẬT bảo vệ: Tự ẩn bí mật • Chỉ gửi văn bản • Cấm Shell/File'
      : '🔒 ĐANG TẮT: 100% xử lý nội bộ trên máy của bạn';
  }
  syncMobileExtrasIndicator();

  if (!wsKey) {
    freeChatAllianceOverride = { ...choice };
    lastProjAllyFp = '';
    return;
  }

  try {
    const res = await fetch('/api/chat/project-alliance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceKey: wsKey,
        enabled: choice.enabled,
        scope: choice.scope,
        groupId: choice.groupId
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      showToast(`❌ ${data.error || 'Không lưu được cài đặt Liên minh cho dự án.'}`);
      return;
    }
    if (chatState?.alliance) {
      if (!chatState.alliance.projectAlliancePrefs) chatState.alliance.projectAlliancePrefs = {};
      chatState.alliance.projectAlliancePrefs[wsKey] = data.policy;
    }
    lastProjAllyFp = '';
    syncProjectAllianceBar();
    showToast(
      choice.enabled
        ? '🤝 Đã BẬT hỗ trợ Liên minh cho dự án này (tự động ẩn bí mật, cấm Shell/File).'
        : '🔒 Đã TẮT hỗ trợ Liên minh cho dự án này — 100% giữ nội bộ.'
    );
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
}

async function resetProjectAllianceToDefault() {
  const wsKey = getActiveWorkspaceKey();
  if (!wsKey) {
    freeChatAllianceOverride = null;
    lastProjAllyFp = '';
    syncProjectAllianceBar();
    showToast('↩ Đã đưa đoạn chat này về theo Cài đặt mặc định chung.');
    return;
  }
  try {
    const res = await fetch('/api/chat/project-alliance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceKey: wsKey, resetToDefault: true })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      return showToast(`❌ ${data.error || 'Không đặt lại mặc định được.'}`);
    }
    if (chatState?.alliance?.projectAlliancePrefs) {
      delete chatState.alliance.projectAlliancePrefs[wsKey];
    }
    lastProjAllyFp = '';
    syncProjectAllianceBar();
    showToast('↩ Dự án này đã chuyển về dùng Cài đặt mặc định chung!');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
}

async function saveChatAllianceDefaultsFromDrawer() {
  const chk = document.getElementById('chk-chat-ally-def-enabled');
  const sel = document.getElementById('sel-chat-ally-def-scope');
  const applyAll = document.getElementById('chk-chat-ally-def-apply-all');
  const rawVal = String(sel?.value || 'private-only');
  const defaultScope = rawVal.startsWith('group:') ? 'group' : rawVal;
  const defaultGroupId = rawVal.startsWith('group:') ? rawVal.slice('group:'.length) : '';
  try {
    const res = await fetch('/api/chat/alliance-defaults', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        defaultEnabled: Boolean(chk?.checked),
        defaultScope,
        defaultGroupId,
        applyToAllExistingProjects: Boolean(applyAll?.checked)
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      return showToast(`❌ ${data.error || 'Không lưu được mặc định Liên minh.'}`);
    }
    if (applyAll) applyAll.checked = false;
    freeChatAllianceOverride = null;
    if (chatState?.alliance) {
      chatState.alliance.defaultChatAlliance = data.defaultChatAlliance;
      if (data.projectAlliancePrefs) chatState.alliance.projectAlliancePrefs = data.projectAlliancePrefs;
    }
    lastChatAllyDefFp = '';
    lastProjAllyFp = '';
    syncProjectAllianceBar();
    showToast(
      chk?.checked
        ? '✅ Đã lưu mặc định BẬT nhờ Liên minh cho mọi Chat mới & Dự án mới!'
        : '🔒 Đã lưu mặc định TẮT nhờ Liên minh cho mọi Chat mới & Dự án mới!'
    );
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
}

function initProjectAllianceControls() {
  const chk = document.getElementById('chk-project-alliance');
  const sel = document.getElementById('sel-project-alliance-scope');
  const projSel = document.getElementById('sel-project');
  const resetBtn = document.getElementById('btn-proj-ally-reset');
  const saveDefBtn = document.getElementById('btn-save-chat-ally-def');
  if (chk) chk.addEventListener('change', () => saveProjectAllianceBarSelection());
  if (sel) sel.addEventListener('change', () => saveProjectAllianceBarSelection());
  if (projSel) projSel.addEventListener('change', () => { lastProjAllyFp = ''; syncProjectAllianceBar(); });
  if (resetBtn) resetBtn.addEventListener('click', () => resetProjectAllianceToDefault());
  if (saveDefBtn) saveDefBtn.addEventListener('click', () => saveChatAllianceDefaultsFromDrawer());
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearTimeout(pollTimer);
    pollTimer = null;
  } else if (!document.getElementById('chat-view')?.classList.contains('hidden')) {
    fetchChatState();
  }
});

// =====================================================================
// LOCAL AUTO-CONFIGURATOR (SETTINGS + CLOUDFLARE + 24/24 ONLINE)
// =====================================================================
let lacStatusData = null;
let lacCurrentPlan = null;
let lacLastResults = null;
let lacBusy = false;

function renderLacStatusGrid(snapshot) {
  const grid = document.getElementById('lac-status-grid');
  const badge = document.getElementById('lac-readiness-badge');
  const sudoWrap = document.getElementById('lac-sudo-wrap');
  if (!grid || !snapshot) return;

  if (badge) {
    const score = Number(snapshot.readinessScore) || 0;
    badge.textContent = `Sẵn sàng 24/24: ${score}%`;
    badge.className = `pill ${score >= 80 ? 'pill-done' : score >= 40 ? 'pill-warn' : 'pill-err'}`;
  }
  if (sudoWrap) {
    sudoWrap.classList.toggle('hidden', snapshot.platform !== 'linux');
  }

  const cl = snapshot.checklist || {};
  const entries = [
    cl.alwaysOn247,
    cl.autoStartFirewall,
    cl.cloudflareTunnel,
    cl.watchdog247,
    cl.localAiOllama
  ].filter(Boolean);

  grid.innerHTML = entries
    .map(
      (item) => `
      <div class="lac-status-chip ${item.ok ? 'is-ok' : 'is-warn'}">
        <div class="lac-status-chip-top">
          <span>${esc(item.label)}</span>
          <span>${item.ok ? '✅' : '⚠️'}</span>
        </div>
        <div class="lac-status-chip-sub">${esc(item.detail || '')}</div>
      </div>`
    )
    .join('');

  const liveUrl = snapshot?.cloudflare?.activePublicUrl || snapshot?.cloudflare?.publicUrl || '';
  updateLacLiveUrlBox(liveUrl);
}

function updateLacLiveUrlBox(url) {
  const box = document.getElementById('lac-live-url-box');
  const codeEl = document.getElementById('lac-live-url-code');
  const openEl = document.getElementById('btn-lac-open-url');
  if (!box || !codeEl || !openEl) return;
  const clean = String(url || '').trim();
  if (!clean) {
    box.classList.add('hidden');
    return;
  }
  codeEl.textContent = clean;
  openEl.href = clean;
  box.classList.remove('hidden');
}

function renderLacPresets(presets = []) {
  const row = document.getElementById('lac-presets-row');
  if (!row) return;
  row.innerHTML = presets
    .map(
      (p) =>
        `<button type="button" class="lac-preset-chip" data-preset-id="${esc(p.id)}" title="${esc(p.desc || '')}">${esc(p.icon || '⚡')} ${esc(p.title)}</button>`
    )
    .join('');

  row.querySelectorAll('.lac-preset-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pid = btn.getAttribute('data-preset-id');
      const found = presets.find((p) => p.id === pid);
      if (!found) return;
      row.querySelectorAll('.lac-preset-chip').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const ideaEl = document.getElementById('lac-idea-input');
      if (ideaEl) {
        ideaEl.value = found.idea;
        ideaEl.focus();
      }
      if (pid === 'online-247-domain') {
        const adv = document.getElementById('lac-advanced-details');
        if (adv) adv.open = true;
      }
    });
  });
}

function renderLacPlanAndResults() {
  const panel = document.getElementById('lac-plan-panel');
  const summaryEl = document.getElementById('lac-plan-summary');
  const badgeEl = document.getElementById('lac-planner-badge');
  const countEl = document.getElementById('lac-plan-count');
  const noticesEl = document.getElementById('lac-plan-notices');
  const listEl = document.getElementById('lac-steps-list');
  const applyBtn = document.getElementById('btn-lac-apply');
  if (!panel || !listEl) return;

  if (!lacCurrentPlan) {
    panel.classList.add('hidden');
    return;
  }

  panel.classList.remove('hidden');
  const steps = Array.isArray(lacCurrentPlan.steps) ? lacCurrentPlan.steps : [];
  if (summaryEl) {
    summaryEl.textContent = lacCurrentPlan.summary || `Kế hoạch gồm ${steps.length} bước.`;
  }
  if (badgeEl) {
    badgeEl.textContent = lacCurrentPlan.plannerSource === 'ai' ? '🧠 AI + Bộ kiểm tra an toàn' : '⚡ Bộ phân tích cục bộ';
  }
  if (countEl) {
    const activeCount = steps.filter((s) => s.enabled !== false).length;
    countEl.textContent = `${activeCount}/${steps.length} bước`;
  }

  const notices = [
    ...(Array.isArray(lacCurrentPlan.warnings) ? lacCurrentPlan.warnings.map((w) => `⚠️ ${w}`) : []),
    ...(Array.isArray(lacCurrentPlan.questions) ? lacCurrentPlan.questions.map((q) => `💡 ${q}`) : [])
  ];
  if (noticesEl) {
    if (notices.length > 0) {
      noticesEl.innerHTML = notices.map((n) => `<div>${esc(n)}</div>`).join('');
      noticesEl.classList.remove('hidden');
    } else {
      noticesEl.innerHTML = '';
      noticesEl.classList.add('hidden');
    }
  }

  const resById = new Map((lacLastResults || []).map((r) => [r.id, r]));
  listEl.innerHTML = steps
    .map((s, idx) => {
      const res = resById.get(s.id);
      const stCls = res ? `status-${res.status}` : '';
      const riskLabel = s.risk === 'admin' ? '🛡️ Quyền Admin/Sudo' : s.risk === 'browser' ? '🌐 Mở trình duyệt' : '⚡ Tự động';
      const riskCls = s.risk === 'admin' ? 'risk-admin' : s.risk === 'browser' ? 'risk-browser' : '';
      const resIcon = res?.status === 'done' ? '✅' : res?.status === 'warning' ? '⚠️' : res?.status === 'error' ? '❌' : '';
      return `
        <div class="lac-step-card ${stCls}">
          <input type="checkbox" class="lac-step-check" data-step-idx="${idx}" ${s.enabled !== false ? 'checked' : ''} ${lacBusy ? 'disabled' : ''} />
          <div class="lac-step-main">
            <div class="lac-step-title-row">
              <span class="lac-step-title">${resIcon ? `${resIcon} ` : ''}${esc(s.title)}</span>
              <span class="lac-step-risk ${riskCls}">${riskLabel}</span>
            </div>
            <div class="lac-step-reason">${esc(s.reason || s.action)}</div>
            ${res ? `<div class="lac-step-result">${esc(res.message || '')}</div>` : ''}
          </div>
        </div>`;
    })
    .join('');

  listEl.querySelectorAll('.lac-step-check').forEach((chk) => {
    chk.addEventListener('change', () => {
      const i = Number(chk.getAttribute('data-step-idx'));
      if (lacCurrentPlan?.steps?.[i]) {
        lacCurrentPlan.steps[i].enabled = chk.checked;
        const activeCount = lacCurrentPlan.steps.filter((x) => x.enabled !== false).length;
        if (countEl) countEl.textContent = `${activeCount}/${lacCurrentPlan.steps.length} bước`;
      }
    });
  });

  if (applyBtn) {
    applyBtn.disabled = lacBusy || steps.filter((s) => s.enabled !== false).length === 0;
  }
}

function setLacBusy(busy, label = '') {
  lacBusy = busy;
  const btnPlan = document.getElementById('btn-lac-plan');
  const btnAuto = document.getElementById('btn-lac-autopilot');
  const btnApply = document.getElementById('btn-lac-apply');
  const btnRefresh = document.getElementById('btn-lac-refresh');
  if (btnPlan) btnPlan.disabled = busy;
  if (btnAuto) {
    btnAuto.disabled = busy;
    btnAuto.textContent = busy && label === 'autopilot' ? '⏳ Đang phân tích & cài đặt...' : '⚡ Phân tích & Cài đặt tự động ngay';
  }
  if (btnApply) {
    btnApply.disabled = busy;
    btnApply.textContent = busy && label === 'apply' ? '⏳ Đang áp dụng cấu hình...' : '✅ Áp dụng các bước đã chọn';
  }
  if (btnRefresh) btnRefresh.disabled = busy;
}

async function refreshLocalAutoConfigStatus() {
  const res = await fetch('/api/chat/local-autoconfig/status');
  const data = await safeReadJson(res);
  if (!res.ok || !data) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  lacStatusData = data;
  renderLacStatusGrid(data.snapshot);
  renderLacPresets(data.presets || []);
  return data;
}

async function openLocalAutoConfigModal() {
  if (!isLocalClient) {
    showToast('🔒 Tự động cài đặt TunLink chỉ khả dụng trực tiếp trên máy cục bộ (localhost) để bảo vệ hệ thống.');
    return;
  }
  const modal = document.getElementById('local-autoconfig-modal');
  if (!modal) return;
  modal.classList.remove('hidden');

  // Close mobile left menu drawer if open
  document.getElementById('chat-menu-aside')?.classList.remove('open');
  document.getElementById('menu-backdrop')?.classList.add('hidden');

  const ideaEl = document.getElementById('lac-idea-input');
  if (ideaEl && !ideaEl.value.trim()) {
    let draft = '';
    try {
      draft = sessionStorage.getItem('tunlink_lac_draft_idea') || '';
      if (draft) sessionStorage.removeItem('tunlink_lac_draft_idea');
    } catch {}
    if (!draft && chatInput?.value?.trim()) {
      draft = chatInput.value.trim();
    }
    if (draft) ideaEl.value = draft;
  }

  try {
    await refreshLocalAutoConfigStatus();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
  ideaEl?.focus();
}

function closeLocalAutoConfigModal() {
  document.getElementById('local-autoconfig-modal')?.classList.add('hidden');
}

async function generateLacPlanOnly() {
  const idea = (document.getElementById('lac-idea-input')?.value || '').trim();
  const customDomain = (document.getElementById('lac-domain-input')?.value || '').trim();
  const cfTunnelToken = (document.getElementById('lac-token-input')?.value || '').trim();
  if (!idea && !customDomain && !cfTunnelToken) {
    showToast('💡 Hãy nhập ý tưởng của bạn hoặc chọn 1 mẫu gợi ý ở trên.');
    document.getElementById('lac-idea-input')?.focus();
    return null;
  }

  setLacBusy(true, 'plan');
  try {
    const res = await fetch('/api/chat/local-autoconfig/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idea, customDomain, cfTunnelToken, useAi: true })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.plan) {
      throw new Error(data.error || 'Không lập được kế hoạch cấu hình.');
    }
    lacCurrentPlan = data.plan;
    lacLastResults = null;
    if (data.snapshot) renderLacStatusGrid(data.snapshot);
    renderLacPlanAndResults();
    return data.plan;
  } catch (err) {
    showToast(`❌ ${err.message}`);
    return null;
  } finally {
    setLacBusy(false);
    renderLacPlanAndResults();
  }
}

async function applyLacSteps({ autopilot = false } = {}) {
  const idea = (document.getElementById('lac-idea-input')?.value || '').trim();
  const customDomain = (document.getElementById('lac-domain-input')?.value || '').trim();
  const cfTunnelToken = (document.getElementById('lac-token-input')?.value || '').trim();
  const sudoPassword = (document.getElementById('lac-sudo-input')?.value || '').trim();
  const postToChat = document.getElementById('lac-post-chat')?.checked !== false;

  if (autopilot && !idea && !customDomain && !cfTunnelToken) {
    showToast('💡 Hãy nhập ý tưởng của bạn hoặc chọn 1 mẫu gợi ý trước khi chạy tự động.');
    document.getElementById('lac-idea-input')?.focus();
    return;
  }

  setLacBusy(true, autopilot ? 'autopilot' : 'apply');
  try {
    if (autopilot) {
      const planRes = await fetch('/api/chat/local-autoconfig/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idea, customDomain, cfTunnelToken, useAi: true })
      });
      const planData = await planRes.json().catch(() => ({}));
      if (!planRes.ok || !planData.plan) {
        throw new Error(planData.error || 'Không lập được kế hoạch cấu hình.');
      }
      lacCurrentPlan = planData.plan;
      lacLastResults = null;
      if (planData.snapshot) renderLacStatusGrid(planData.snapshot);
      renderLacPlanAndResults();
    }

    const res = await fetch('/api/chat/local-autoconfig/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idea,
        steps: lacCurrentPlan?.steps || [],
        customDomain,
        cfTunnelToken,
        sudoPassword,
        postToChat,
        conversationId: activeConversationId || ''
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }

    lacLastResults = data.results || [];
    if (data.snapshot) renderLacStatusGrid(data.snapshot);
    updateLacLiveUrlBox(data.livePublicUrl || '');
    showToast(
      data.errorCount === 0
        ? `✅ Đã cài đặt xong (${data.doneCount} bước hoàn tất${data.livePublicUrl ? ` • ${data.livePublicUrl}` : ''})!`
        : `⚠️ Đã chạy xong với ${data.errorCount} lỗi / ${data.warningCount} lưu ý.`
    );

    if (postToChat) {
      lastMsgFingerprint = '';
      lastUpdatesFingerprint = '';
      await fetchChatState();
      scrollToLatest(true);
    }
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    setLacBusy(false);
    renderLacPlanAndResults();
  }
}

function initLocalAutoConfigControls() {
  document.getElementById('btn-local-autoconfig')?.addEventListener('click', () => openLocalAutoConfigModal());
  document.getElementById('btn-menu-local-autoconfig')?.addEventListener('click', () => openLocalAutoConfigModal());
  document.getElementById('btn-close-lac-modal')?.addEventListener('click', () => closeLocalAutoConfigModal());
  document.getElementById('btn-lac-cancel')?.addEventListener('click', () => closeLocalAutoConfigModal());
  document.getElementById('btn-lac-refresh')?.addEventListener('click', () => {
    refreshLocalAutoConfigStatus()
      .then(() => showToast('🔄 Đã cập nhật trạng thái máy local!'))
      .catch((err) => showToast(`❌ ${err.message}`));
  });
  document.getElementById('btn-lac-plan')?.addEventListener('click', () => generateLacPlanOnly());
  document.getElementById('btn-lac-autopilot')?.addEventListener('click', () => applyLacSteps({ autopilot: true }));
  document.getElementById('btn-lac-apply')?.addEventListener('click', () => applyLacSteps({ autopilot: false }));
  document.getElementById('btn-lac-copy-url')?.addEventListener('click', async () => {
    const url = (document.getElementById('lac-live-url-code')?.textContent || '').trim();
    if (!url) return;
    const ok = await window.tunlinkCopyText(url);
    showToast(ok ? `📋 Đã copy link: ${url}` : '❌ Không thể copy vào clipboard.');
  });
  document.getElementById('local-autoconfig-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeLocalAutoConfigModal();
  });
}

function syncMobileExtrasIndicator() {
  const dot = document.getElementById('mob-extras-active-dot');
  if (!dot) return;
  const allyOn = Boolean(document.getElementById('chk-project-alliance')?.checked);
  const nasSelected = Boolean((document.getElementById('sel-chat-nas-folder')?.value || '').trim());
  dot.classList.toggle('hidden', !allyOn && !nasSelected);
}

function renderMobileSheetProfiles() {
  const listEl = document.getElementById('mob-sheet-profile-list');
  const nameEl = document.getElementById('mob-sheet-profile-name');
  let ps = null;
  try { ps = chatProfilesState; } catch {}
  const list = Array.isArray(ps?.profiles) && ps.profiles.length > 0
    ? ps.profiles
    : [{ slug: 'default', name: 'Mặc định (Swarm)' }];
  const activeSlug = ps?.activeProfile || 'default';
  const active = list.find((p) => p.slug === activeSlug) || list[0];
  if (nameEl) {
    const hdrName = document.getElementById('chat-header-profile-name')?.textContent?.trim();
    nameEl.textContent = active?.name || hdrName || active?.slug || 'Mặc định (Swarm)';
  }
  if (!listEl) return;
  listEl.innerHTML = list.map((p) => {
    const isAct = p.slug === (active?.slug || 'default');
    const lock = (p.isLocked || p.hasPassword) ? '🔒 ' : '';
    return `<button type="button" class="mob-sheet-profile-item${isAct ? ' active' : ''}" data-mob-profile-slug="${esc(p.slug)}"><span>${lock}${esc(p.name || p.slug)}</span><span>${isAct ? '✓' : '→'}</span></button>`;
  }).join('');
}

function syncMobileSheetState() {
  const hdrSel = document.getElementById('hdr-quick-model');
  const mobSel = document.getElementById('mob-sheet-model-select');
  if (hdrSel && mobSel) {
    if (mobSel.innerHTML !== hdrSel.innerHTML) {
      mobSel.innerHTML = hdrSel.innerHTML;
    }
    if (document.activeElement !== mobSel && hdrSel.value) {
      mobSel.value = hdrSel.value;
    }
  }
  const modCount = document.getElementById('right-dock-count-badge')?.textContent || '0';
  const mobModCount = document.getElementById('mob-sheet-mod-count');
  if (mobModCount) mobModCount.textContent = modCount;
  const srCount = document.getElementById('skills-rules-count-badge')?.textContent || '0';
  const mobSrCount = document.getElementById('mob-sheet-sr-count');
  if (mobSrCount) mobSrCount.textContent = srCount;
  const swarmCnt = document.getElementById('chat-header-swarm-count')?.textContent || '•';
  const mobSwarmCnt = document.getElementById('mob-sheet-swarm-count');
  if (mobSwarmCnt) mobSwarmCnt.textContent = swarmCnt;
  renderMobileSheetProfiles();
}

function openMobileToolsSheet() {
  closeMobileMenu();
  setMobileComposerExtrasOpen(false);
  syncMobileSheetState();
  const sheet = document.getElementById('mob-chat-tools-sheet');
  const backdrop = document.getElementById('mob-sheet-backdrop');
  const btn = document.getElementById('btn-mob-header-more');
  sheet?.classList.add('mob-open');
  sheet?.setAttribute('aria-hidden', 'false');
  backdrop?.classList.add('mob-open');
  btn?.setAttribute('aria-expanded', 'true');
}

function closeMobileToolsSheet() {
  const sheet = document.getElementById('mob-chat-tools-sheet');
  const backdrop = document.getElementById('mob-sheet-backdrop');
  const btn = document.getElementById('btn-mob-header-more');
  sheet?.classList.remove('mob-open');
  sheet?.setAttribute('aria-hidden', 'true');
  backdrop?.classList.remove('mob-open');
  btn?.setAttribute('aria-expanded', 'false');
}

function setMobileComposerExtrasOpen(open) {
  const wrap = document.getElementById('composer-extras-wrap');
  const btn = document.getElementById('btn-mob-composer-extras');
  if (!wrap) return;
  const next = typeof open === 'boolean' ? open : !wrap.classList.contains('mob-open');
  wrap.classList.toggle('mob-open', next);
  btn?.setAttribute('aria-expanded', next ? 'true' : 'false');
}

function initMobileChatUx() {
  document.getElementById('btn-mob-header-more')?.addEventListener('click', () => {
    const sheet = document.getElementById('mob-chat-tools-sheet');
    if (sheet?.classList.contains('mob-open')) {
      closeMobileToolsSheet();
    } else {
      openMobileToolsSheet();
    }
  });
  document.getElementById('btn-close-mob-sheet')?.addEventListener('click', closeMobileToolsSheet);
  document.getElementById('mob-sheet-backdrop')?.addEventListener('click', closeMobileToolsSheet);

  document.getElementById('hdr-conv-title')?.addEventListener('click', () => {
    if (window.innerWidth <= 768 && typeof toggleWorkspacePanel === 'function') {
      toggleWorkspacePanel();
    }
  });

  document.getElementById('mob-sheet-model-select')?.addEventListener('change', (e) => {
    const hdrSel = document.getElementById('hdr-quick-model');
    if (!hdrSel) return;
    hdrSel.value = e.target.value;
    hdrSel.dispatchEvent(new Event('change', { bubbles: true }));
    closeMobileToolsSheet();
  });

  const delegateSheetClick = (mobId, targetId) => {
    document.getElementById(mobId)?.addEventListener('click', () => {
      closeMobileToolsSheet();
      document.getElementById(targetId)?.click();
    });
  };
  delegateSheetClick('btn-mob-sheet-modules', 'btn-toggle-right-dock');
  delegateSheetClick('btn-mob-sheet-skills', 'btn-open-skills-rules');
  delegateSheetClick('btn-mob-sheet-cfg', 'btn-toggle-cfg');
  delegateSheetClick('btn-mob-sheet-swarm', 'btn-chat-header-swarm-toggle');
  delegateSheetClick('btn-mob-sheet-archives', 'btn-chat-hdr-archives');
  delegateSheetClick('btn-mob-sheet-matrix', 'btn-toggle-matrix');
  delegateSheetClick('btn-mob-sheet-autoconfig', 'btn-local-autoconfig');
  delegateSheetClick('btn-mob-sheet-theme', 'btn-chat-theme-toggle');
  delegateSheetClick('btn-mob-sheet-clear-ctx', 'btn-clear-context');

  document.getElementById('btn-mob-sheet-profile-switch')?.addEventListener('click', () => {
    const listEl = document.getElementById('mob-sheet-profile-list');
    if (!listEl) return;
    renderMobileSheetProfiles();
    listEl.classList.toggle('hidden');
  });
  document.getElementById('mob-sheet-profile-list')?.addEventListener('click', async (e) => {
    const item = e.target.closest('[data-mob-profile-slug]');
    if (!item) return;
    const slug = item.dataset.mobProfileSlug || 'default';
    item.closest('#mob-sheet-profile-list')?.classList.add('hidden');
    closeMobileToolsSheet();
    if (typeof window.__tunlinkSwitchChatProfile === 'function') {
      await window.__tunlinkSwitchChatProfile(slug);
      renderMobileSheetProfiles();
    }
  });
  document.getElementById('btn-mob-sheet-profile-manage')?.addEventListener('click', () => {
    closeMobileToolsSheet();
    const manageBtn = document.getElementById('btn-chat-header-profile-manage');
    if (manageBtn) manageBtn.click();
    else window.location.assign('/memory');
  });

  document.getElementById('btn-mob-mode-easy')?.addEventListener('click', () => setTimeout(closeMobileToolsSheet, 40));
  document.getElementById('btn-mob-mode-advanced')?.addEventListener('click', () => setTimeout(closeMobileToolsSheet, 40));

  document.getElementById('mob-sheet-updates-btn')?.addEventListener('click', () => {
    closeMobileToolsSheet();
    const strip = document.getElementById('latest-updates-strip');
    if (!strip) return;
    const shown = strip.classList.toggle('mob-force-show');
    if (shown) {
      document.getElementById('latest-updates-list')?.classList.remove('hidden');
    }
  });

  document.getElementById('btn-mob-composer-extras')?.addEventListener('click', () => {
    closeMobileToolsSheet();
    setMobileComposerExtrasOpen();
  });
  document.getElementById('btn-close-mob-extras')?.addEventListener('click', () => setMobileComposerExtrasOpen(false));
  document.getElementById('btn-mob-paste-extra')?.addEventListener('click', () => {
    setMobileComposerExtrasOpen(false);
    document.getElementById('btn-paste-clipboard')?.click();
  });
  document.getElementById('sel-chat-nas-folder')?.addEventListener('change', syncMobileExtrasIndicator);
  document.querySelectorAll('#composer-extras-wrap .q-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      if (window.innerWidth <= 768) setMobileComposerExtrasOpen(false);
    });
  });
  document.getElementById('chat-input')?.addEventListener('focus', () => {
    if (window.innerWidth <= 768) setMobileComposerExtrasOpen(false);
  });

  let mobBaseHeight = window.innerHeight || 0;
  const syncViewportHeight = () => {
    const shell = document.getElementById('chat-view');
    if (!shell) return;
    if (window.innerWidth > 768) {
      shell.style.removeProperty('--mob-vvh');
      document.documentElement.style.removeProperty('--mob-vvh');
      document.body.classList.remove('mob-kb-open');
      mobBaseHeight = window.innerHeight || 0;
      return;
    }
    const bodyPadTop = parseFloat(getComputedStyle(document.body).paddingTop) || 0;
    const rawVh = Math.round(window.visualViewport?.height || window.innerHeight || 0);
    const vh = Math.max(240, rawVh - bodyPadTop);
    if (rawVh > mobBaseHeight) mobBaseHeight = rawVh;
    const isKbOpen = (mobBaseHeight - rawVh) > 120;
    document.documentElement.style.setProperty('--mob-vvh', `${vh}px`);
    shell.style.setProperty('--mob-vvh', `${vh}px`);
    document.body.classList.toggle('mob-kb-open', isKbOpen);
  };
  syncViewportHeight();
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewportHeight);
    window.visualViewport.addEventListener('scroll', syncViewportHeight);
  }
  window.addEventListener('resize', syncViewportHeight);
  window.addEventListener('orientationchange', () => {
    mobBaseHeight = 0;
    setTimeout(syncViewportHeight, 120);
  });
  document.getElementById('chat-input')?.addEventListener('focus', () => setTimeout(syncViewportHeight, 180));
  document.getElementById('chat-input')?.addEventListener('blur', () => setTimeout(syncViewportHeight, 180));

  syncMobileSheetState();
  syncMobileExtrasIndicator();
}

initDockInteractions();
initDailyTaskControls();
initProjectWorkspaceControls();
initProjectAllianceControls();
initLocalAutoConfigControls();
initSkillsRulesControls();
initVoiceControls();
initMobileChatUx();
initChatSwarmEvolveStrip();
init();

function initChatSwarmEvolveStrip() {
  const chkAuto = document.getElementById('chk-chat-auto-escalate');
  const btnGemini = document.getElementById('btn-chat-ask-gemini-web');
  const btnChatGpt = document.getElementById('btn-chat-ask-chatgpt-web');
  const btnEvolve = document.getElementById('btn-chat-run-evolve');
  const lnkProducts = document.getElementById('lnk-chat-open-products');
  const statusEl = document.getElementById('chat-evolve-strip-status');
  const projSel = document.getElementById('sel-project');
  if (!chkAuto && !btnGemini && !btnChatGpt && !btnEvolve && !lnkProducts) return;

  const LS_KEY = 'tunlink_chat_auto_escalate_v1';
  const setStatus = (msg) => {
    if (statusEl) statusEl.textContent = String(msg || '').slice(0, 140);
  };

  const getSelectedProjectId = () => {
    try {
      if (projSel && projSel.value) {
        const parsed = JSON.parse(projSel.value);
        if (parsed?.projectId) return String(parsed.projectId);
      }
    } catch {}
    try {
      if (typeof activeProj !== 'undefined' && activeProj?.projectId) {
        return String(activeProj.projectId);
      }
    } catch {}
    return '';
  };

  const syncProductsLink = () => {
    if (!lnkProducts) return;
    const pid = getSelectedProjectId();
    lnkProducts.setAttribute('href', pid ? `/products?projectId=${encodeURIComponent(pid)}` : '/products');
  };

  if (projSel) projSel.addEventListener('change', syncProductsLink);
  if (lnkProducts) lnkProducts.addEventListener('click', syncProductsLink);
  syncProductsLink();

  if (chkAuto) {
    try {
      chkAuto.checked = localStorage.getItem(LS_KEY) === '1';
    } catch {}
    (async () => {
      try {
        const res = await fetch('/api/swarm/escalate/status', { cache: 'no-store' });
        if (!res.ok) return;
        const data = await safeReadJson(res);
        if (data && typeof data === 'object' && data.policy) {
          const isAuto = data.policy.mode === 'auto';
          chkAuto.checked = isAuto;
          try { localStorage.setItem(LS_KEY, isAuto ? '1' : '0'); } catch {}
        }
      } catch {}
    })();

    chkAuto.addEventListener('change', async () => {
      const mode = chkAuto.checked ? 'auto' : 'local';
      try { localStorage.setItem(LS_KEY, chkAuto.checked ? '1' : '0'); } catch {}
      setStatus(chkAuto.checked ? 'Đang bật Auto-Escalate...' : 'Đang chuyển Local-only...');
      try {
        const res = await fetch('/api/swarm/escalate/policy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode })
        });
        const data = await safeReadJson(res);
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        setStatus(chkAuto.checked ? '⚡ Auto-Escalate: BẬT (Local → Web AI → Antigravity)' : 'Local-only: Đã tắt tự leo thang');
      } catch (err) {
        setStatus(`⚠️ Lưu chế độ thất bại: ${err?.message || ''}`);
      }
    });
  }

  const askWebAiQuick = async (provider, label) => {
    const inp = document.getElementById('chat-input');
    const prompt = inp?.value?.trim() || '';
    if (!prompt) {
      setStatus(`Nhập nội dung vào ô chat trước khi hỏi ${label}.`);
      inp?.focus();
      return;
    }
    setStatus(`⏳ Đang hỏi ${label}...`);
    const btn = provider === 'chatgpt-web' ? btnChatGpt : btnGemini;
    if (btn) btn.disabled = true;
    try {
      const res = await fetch('/api/studio/web-ai/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, prompt, timeoutMs: 45000 })
      });
      const data = await safeReadJson(res);
      if (!data) throw new Error(`HTTP ${res.status}`);
      if (data.status === 'LOGIN_REQUIRED' || data.status === 'CHALLENGE_DETECTED') {
        setStatus(`⚠️ ${label} cần đăng nhập / xác minh thủ công trong tab trình duyệt.`);
        return;
      }
      if (!data.ok || !data.reply) {
        setStatus(`⚠️ ${label}: ${data.error || 'Chưa có phản hồi'}`);
        return;
      }
      const snippet = String(data.reply).replace(/\s+/g, ' ').slice(0, 100);
      setStatus(`✅ ${label}: ${snippet}${data.reply.length > 100 ? '…' : ''}`);
      if (typeof showToast === 'function') {
        showToast(`✅ ${label} đã trả lời — đã đưa vào ô soạn thảo/clipboard.`);
      }
      try { await navigator.clipboard?.writeText(String(data.reply)); } catch {}
    } catch (err) {
      setStatus(`❌ ${label}: ${err?.message || 'Lỗi kết nối'}`);
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  btnGemini?.addEventListener('click', () => askWebAiQuick('gemini-web', 'Gemini Web'));
  btnChatGpt?.addEventListener('click', () => askWebAiQuick('chatgpt-web', 'ChatGPT Web'));

  btnEvolve?.addEventListener('click', async () => {
    const inp = document.getElementById('chat-input');
    const goal = inp?.value?.trim() || 'Kiểm tra sức khỏe TunLink và đồng bộ tri thức mới lên NAS Swarm';
    setStatus('⏳ Đang chạy VM/NAS Evolve...');
    btnEvolve.disabled = true;
    try {
      const res = await fetch('/api/evolve/workflows/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workflowId: 'local-first-escalate-evolve', goal })
      });
      const data = await safeReadJson(res);
      if (!data) throw new Error(`HTTP ${res.status}`);
      const run = data.run || data;
      setStatus(run.ok === false
        ? `⚠️ Evolve có cảnh báo: ${String(run.summary || run.error || '').slice(0, 90)}`
        : `🧬 Evolve hoàn tất: ${String(run.workflowId || 'local-first-escalate-evolve')}`);
    } catch (err) {
      setStatus(`❌ Evolve lỗi: ${err?.message || 'Không kết nối được'}`);
    } finally {
      btnEvolve.disabled = false;
    }
  });
}

// =====================================================================
// Local AI Skills & Rules Studio (Advanced Chat)
// =====================================================================
let srState = {
  skills: [],
  rules: [],
  profile: null,
  globalProfile: null,
  templates: { skills: [], rules: [] },
  activeCounts: { skills: 0, rules: 0, total: 0 }
};
let projectMatrixState = null;
let projectMatrixLoading = false;
let projectMatrixViewMode = 'table';
let projectMatrixFilterQuery = '';
let srDiscoverItems = [];
let srDiscoverCategory = 'all';
let srDiscoverLoading = false;
let srLastCheckResult = null;

function getCurrentWorkspaceKeyForSkills() {
  const activeProj = typeof getActiveWorkspaceProject === 'function' ? getActiveWorkspaceProject() : null;
  if (activeProj?.hostNodeId && activeProj?.projectId) {
    return `${activeProj.hostNodeId}:${activeProj.projectId}`;
  }
  return '__global__';
}

function updateSkillsRulesBadges() {
  const badge = document.getElementById('skills-rules-count-badge');
  const cntSkills = document.getElementById('sr-count-skills');
  const cntRules = document.getElementById('sr-count-rules');
  const scopePill = document.getElementById('sr-scope-pill');
  const total = Number(srState?.activeCounts?.total) || 0;
  if (badge) badge.textContent = String(total);
  if (typeof syncMobileSheetState === 'function') syncMobileSheetState();
  if (cntSkills) cntSkills.textContent = String((srState?.skills || []).length);
  if (cntRules) cntRules.textContent = String((srState?.rules || []).length);
  if (scopePill) {
    const activeProj = typeof getActiveWorkspaceProject === 'function' ? getActiveWorkspaceProject() : null;
    scopePill.textContent = activeProj?.projectName
      ? `📁 Dự án: ${activeProj.projectName}`
      : '🌐 Áp dụng toàn cục';
  }
}

async function fetchSkillsRulesState() {
  try {
    const wsKey = getCurrentWorkspaceKeyForSkills();
    const res = await fetch(`/api/chat/skills-rules?workspaceKey=${encodeURIComponent(wsKey)}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await safeReadJson(res);
    if (data && data.ok) {
      srState = data;
      updateSkillsRulesBadges();
      const modal = document.getElementById('skills-rules-modal');
      if (modal && !modal.classList.contains('hidden')) {
        renderSkillsRulesModal();
      }
    }
  } catch {}
}

function resetSkillForm() {
  const idEl = document.getElementById('sr-skill-id');
  const nameEl = document.getElementById('sr-skill-name');
  const iconEl = document.getElementById('sr-skill-icon');
  const scopeEl = document.getElementById('sr-skill-scope');
  const trigEl = document.getElementById('sr-skill-triggers');
  const descEl = document.getElementById('sr-skill-desc');
  const contentEl = document.getElementById('sr-skill-content');
  const titleEl = document.getElementById('sr-skill-form-title');
  const resetBtn = document.getElementById('btn-sr-skill-reset');
  if (idEl) idEl.value = '';
  if (nameEl) nameEl.value = '';
  if (iconEl) iconEl.value = '⚡';
  if (scopeEl) scopeEl.value = 'global';
  if (trigEl) trigEl.value = '';
  if (descEl) descEl.value = '';
  if (contentEl) contentEl.value = '';
  if (titleEl) titleEl.textContent = '➕ Thêm Skill mới';
  resetBtn?.classList.add('hidden');
}

function resetRuleForm() {
  const idEl = document.getElementById('sr-rule-id');
  const nameEl = document.getElementById('sr-rule-name');
  const iconEl = document.getElementById('sr-rule-icon');
  const priEl = document.getElementById('sr-rule-priority');
  const scopeEl = document.getElementById('sr-rule-scope');
  const contentEl = document.getElementById('sr-rule-content');
  const titleEl = document.getElementById('sr-rule-form-title');
  const resetBtn = document.getElementById('btn-sr-rule-reset');
  if (idEl) idEl.value = '';
  if (nameEl) nameEl.value = '';
  if (iconEl) iconEl.value = '🛡️';
  if (priEl) priEl.value = 'high';
  if (scopeEl) scopeEl.value = 'global';
  if (contentEl) contentEl.value = '';
  if (titleEl) titleEl.textContent = '➕ Thêm Rule mới';
  resetBtn?.classList.add('hidden');
}

function renderSkillsRulesModal() {
  updateSkillsRulesBadges();
  const skillsHost = document.getElementById('sr-skills-list');
  const rulesHost = document.getElementById('sr-rules-list');
  const tplSkillsHost = document.getElementById('sr-tpl-skills');
  const tplRulesHost = document.getElementById('sr-tpl-rules');
  const wsKey = getCurrentWorkspaceKeyForSkills();

  if (skillsHost) {
    const list = srState.skills || [];
    const updatesPending = list.filter((s) => s.updateAvailable).length;
    const statusPill = document.getElementById('sr-update-status-pill');
    if (statusPill) {
      if (updatesPending > 0) {
        statusPill.textContent = `⬆️ ${updatesPending} Skill có bản mới`;
      } else if (srLastCheckResult?.checkedAt) {
        statusPill.textContent = `✓ Đã kiểm tra (${srLastCheckResult.checkedCount || list.length} Skill)`;
      } else {
        statusPill.textContent = list.length > 0 ? `${list.length} Skill đã lưu` : '';
      }
    }
    if (list.length === 0) {
      skillsHost.innerHTML = '<div class="dock-empty">Chưa có Skill nào. Tạo mới bên dưới, cài từ tab <strong>📦 Kho mẫu cài nhanh</strong> hoặc <strong>🔍 Tìm Skill mới</strong>.</div>';
    } else {
      skillsHost.innerHTML = list.map((s) => {
        const trigLabel = (s.triggerKeywords || []).length > 0
          ? `🎯 Từ khóa: ${esc(s.triggerKeywords.join(', '))} (hoặc /${esc(s.slug)})`
          : '🔥 Luôn kích hoạt';
        const scopeLabel = s.scope === 'project' ? '📁 Chỉ dự án' : '🌐 Toàn cục';
        const srcBadge = s.sourceRepo
          ? `<span class="sr-source-badge" title="${esc(s.sourceRawUrl || s.sourceRepo)}">🐙 ${esc(s.sourceRepo)}</span>`
          : (s.builtinTemplateId ? '<span class="sr-source-badge">📦 Mẫu TunLink</span>' : '');
        const updBadge = s.updateAvailable
          ? '<span class="sr-update-pill has-update">⬆️ Có bản mới</span>'
          : (s.lastSyncedAt ? '<span class="sr-update-pill up-to-date">✓ Đã đồng bộ</span>' : '');
        const canUpdate = Boolean(s.sourceRawUrl || s.builtinTemplateId);
        return `
          <div class="sr-item-card${s.enabled ? '' : ' is-disabled'}">
            <div class="sr-item-head">
              <div class="sr-item-title">
                <span>${esc(s.icon || '⚡')}</span>
                <strong>${esc(s.name)}</strong>
                <span class="pill ${s.enabled ? 'pill-done' : 'pill-muted'}">${s.enabled ? 'Đang bật' : 'Đã tắt'}</span>
                ${srcBadge}
                ${updBadge}
              </div>
              <div class="sr-item-actions">
                ${canUpdate ? `<button type="button" class="btn btn-xs ${s.updateAvailable ? 'btn-accent' : 'btn-ghost'}" onclick="updateSingleLocalSkill('${esc(s.id)}', this)" title="Kéo bản mới nhất từ GitHub / Kho mẫu">🔄</button>` : ''}
                <button type="button" class="btn btn-xs btn-ghost" onclick="toggleLocalSkill('${esc(s.id)}', ${s.enabled ? 'false' : 'true'})">${s.enabled ? '⏸ Tắt' : '▶ Bật'}</button>
                <button type="button" class="btn btn-xs btn-ghost" onclick="editLocalSkill('${esc(s.id)}')">✏️ Sửa</button>
                <button type="button" class="btn btn-xs btn-ghost" onclick="deleteLocalSkill('${esc(s.id)}')">🗑️</button>
              </div>
            </div>
            <div class="sr-item-meta">
              <span>${scopeLabel}</span>
              <span>•</span>
              <span>${trigLabel}</span>
            </div>
            ${s.description ? `<div class="hdr-sub">${esc(s.description)}</div>` : ''}
            <div class="sr-item-body">${esc(s.content)}</div>
          </div>`;
      }).join('');
    }
  }

  if (rulesHost) {
    const list = srState.rules || [];
    if (list.length === 0) {
      rulesHost.innerHTML = '<div class="dock-empty">Chưa có Rule nào. Tạo mới bên dưới hoặc cài nhanh từ tab <strong>📦 Kho mẫu cài nhanh</strong>.</div>';
    } else {
      rulesHost.innerHTML = list.map((r) => {
        const priClass = r.priority === 'always' ? 'p-always' : (r.priority === 'normal' ? 'p-normal' : 'p-high');
        const priLabel = r.priority === 'always' ? 'ALWAYS' : (r.priority === 'normal' ? 'NORMAL' : 'HIGH');
        const scopeLabel = r.scope === 'project' ? '📁 Chỉ dự án' : '🌐 Toàn cục';
        return `
          <div class="sr-item-card${r.enabled ? '' : ' is-disabled'}">
            <div class="sr-item-head">
              <div class="sr-item-title">
                <span>${esc(r.icon || '🛡️')}</span>
                <strong>${esc(r.name)}</strong>
                <span class="sr-priority-pill ${priClass}">${priLabel}</span>
                <span class="pill ${r.enabled ? 'pill-done' : 'pill-muted'}">${r.enabled ? 'Đang bật' : 'Đã tắt'}</span>
              </div>
              <div class="sr-item-actions">
                <button type="button" class="btn btn-xs btn-ghost" onclick="toggleLocalRule('${esc(r.id)}', ${r.enabled ? 'false' : 'true'})">${r.enabled ? '⏸ Tắt' : '▶ Bật'}</button>
                <button type="button" class="btn btn-xs btn-ghost" onclick="editLocalRule('${esc(r.id)}')">✏️ Sửa</button>
                <button type="button" class="btn btn-xs btn-ghost" onclick="deleteLocalRule('${esc(r.id)}')">🗑️</button>
              </div>
            </div>
            <div class="sr-item-meta"><span>${scopeLabel}</span></div>
            <div class="sr-item-body">${esc(r.content)}</div>
          </div>`;
      }).join('');
    }
  }

  const tplScope = document.getElementById('sr-tpl-scope')?.value || 'global';
  if (tplSkillsHost) {
    tplSkillsHost.innerHTML = (srState.templates?.skills || []).map((t) => {
      const installed = (srState.skills || []).some(
        (s) => s.builtinTemplateId === t.id && (tplScope === 'global' ? s.scope === 'global' : (s.scope === 'project' && s.projectKey === wsKey))
      );
      return `
        <div class="sr-tpl-card">
          <div>
            <strong>${esc(t.icon)} ${esc(t.name)}</strong>
            <div class="sr-tpl-desc">${esc(t.description)}</div>
          </div>
          <div class="sr-tpl-foot">
            <span class="hdr-sub">${(t.triggerKeywords || []).length ? `${t.triggerKeywords.length} từ khóa` : 'Luôn bật'}</span>
            <button type="button" class="btn btn-xs ${installed ? 'btn-ghost' : 'btn-primary'}" onclick="installBuiltinSkillOrRule('skill', '${esc(t.id)}')">${installed ? '✅ Đã cài' : '➕ Cài ngay'}</button>
          </div>
        </div>`;
    }).join('');
  }

  if (tplRulesHost) {
    tplRulesHost.innerHTML = (srState.templates?.rules || []).map((t) => {
      const installed = (srState.rules || []).some(
        (r) => r.builtinTemplateId === t.id && (tplScope === 'global' ? r.scope === 'global' : (r.scope === 'project' && r.projectKey === wsKey))
      );
      return `
        <div class="sr-tpl-card">
          <div>
            <strong>${esc(t.icon)} ${esc(t.name)}</strong>
            <div class="sr-tpl-desc">${esc(t.content)}</div>
          </div>
          <div class="sr-tpl-foot">
            <span class="sr-priority-pill ${t.priority === 'always' ? 'p-always' : 'p-high'}">${esc(String(t.priority || 'high').toUpperCase())}</span>
            <button type="button" class="btn btn-xs ${installed ? 'btn-ghost' : 'btn-primary'}" onclick="installBuiltinSkillOrRule('rule', '${esc(t.id)}')">${installed ? '✅ Đã cài' : '➕ Cài ngay'}</button>
          </div>
        </div>`;
    }).join('');
  }

  fillHarnessFormFromState();
}

function fillHarnessFormFromState() {
  const wsKey = getCurrentWorkspaceKeyForSkills();
  const scopeSel = document.getElementById('sr-harness-scope');
  if (scopeSel && wsKey === '__global__') {
    scopeSel.value = 'global';
  }
  const activeScope = scopeSel?.value || (wsKey !== '__global__' ? 'project' : 'global');
  const prof = (activeScope === 'project' && wsKey !== '__global__')
    ? (srState?.profile || {})
    : (srState?.globalProfile || srState?.profile || {});
  const h = prof.harness || {};

  const notesEl = document.getElementById('sr-user-notes');
  const testEl = document.getElementById('sr-harness-test');
  const buildEl = document.getElementById('sr-harness-build');
  const lintEl = document.getElementById('sr-harness-lint');
  const chkEl = document.getElementById('sr-harness-checklist');
  const autoEl = document.getElementById('sr-harness-auto-verify');
  const incEl = document.getElementById('sr-harness-include-matrix');

  if (notesEl) notesEl.value = prof.userNotes || '';
  if (testEl) testEl.value = h.testCommand || '';
  if (buildEl) buildEl.value = h.buildCommand || '';
  if (lintEl) lintEl.value = h.lintCommand || '';
  if (chkEl) chkEl.value = h.verifyChecklist || '';
  if (autoEl) autoEl.checked = h.autoVerify !== false;
  if (incEl) incEl.checked = prof.includeMatrixInPrompt !== false;
}

async function fetchProjectDependencyMatrix(force = false) {
  const activeProj = typeof getActiveWorkspaceProject === 'function' ? getActiveWorkspaceProject() : null;
  const sumEl = document.getElementById('sr-matrix-summary');
  const bodyEl = document.getElementById('sr-matrix-content');
  if (!activeProj?.hostNodeId || !activeProj?.projectId) {
    if (sumEl) sumEl.textContent = '⚠️ Bạn chưa chọn dự án nào. Hãy chọn 1 dự án ở cột trái (hoặc tạo dự án bằng nút ➕ Dự án) để xem Ma trận liên kết file.';
    if (bodyEl) bodyEl.innerHTML = '<div class="dock-empty">Chưa có dự án được chọn.</div>';
    return;
  }
  const targetKey = `${activeProj.hostNodeId}:${activeProj.projectId}`;
  if (!force && projectMatrixState && projectMatrixState._key === targetKey) {
    renderProjectMatrixPane();
    return;
  }
  if (projectMatrixLoading) return;
  projectMatrixLoading = true;
  if (sumEl) sumEl.textContent = `⏳ Đang quét liên kết giữa các file của dự án "${activeProj.projectName}"...`;
  try {
    const res = await fetch(`/api/chat/project-matrix?hostNodeId=${encodeURIComponent(activeProj.hostNodeId)}&projectId=${encodeURIComponent(activeProj.projectId)}`, { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Không quét được ma trận liên kết file.');
    }
    projectMatrixState = { ...data, _key: targetKey };
    renderProjectMatrixPane();
  } catch (err) {
    if (sumEl) sumEl.textContent = `❌ ${err.message}`;
    if (bodyEl) bodyEl.innerHTML = `<div class="dock-empty">${esc(err.message)}</div>`;
  } finally {
    projectMatrixLoading = false;
  }
}

window.filterProjectMatrixByFile = function (filePath) {
  const inp = document.getElementById('sr-matrix-search');
  projectMatrixFilterQuery = String(filePath || '');
  if (inp) inp.value = projectMatrixFilterQuery;
  renderProjectMatrixPane();
};

function renderProjectMatrixPane() {
  const sumEl = document.getElementById('sr-matrix-summary');
  const bodyEl = document.getElementById('sr-matrix-content');
  if (!bodyEl) return;
  if (!projectMatrixState) {
    bodyEl.innerHTML = '<div class="dock-empty">Chưa có dữ liệu ma trận. Bấm 🔄 Quét lại.</div>';
    return;
  }
  const s = projectMatrixState.summary || {};
  if (sumEl) {
    sumEl.innerHTML = `📁 <strong>${esc(projectMatrixState.projectName || '')}</strong> • <strong>${s.totalFiles || 0}</strong> file • <strong>${s.totalEdges || 0}</strong> liên kết • 🌟 ${s.hubCount || 0} file trung tâm • 🏝️ ${s.orphanCount || 0} file độc lập`;
  }

  document.querySelectorAll('.sr-matrix-view-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-matrix-view') === projectMatrixViewMode);
    btn.classList.toggle('btn-primary', btn.getAttribute('data-matrix-view') === projectMatrixViewMode);
    btn.classList.toggle('btn-ghost', btn.getAttribute('data-matrix-view') !== projectMatrixViewMode);
  });

  if (projectMatrixViewMode === 'grid') {
    const top = projectMatrixState.matrixTop || { labels: [], cells: [] };
    if (!top.labels || top.labels.length === 0) {
      bodyEl.innerHTML = '<div class="dock-empty">Chưa phát hiện liên kết import/link trực tiếp giữa các file để vẽ lưới N×N.</div>';
      return;
    }
    const shortName = (p) => String(p).split('/').pop();
    const headCols = top.labels.map((p, idx) => `<th title="${esc(p)}">${idx + 1}. ${esc(shortName(p))}</th>`).join('');
    const rowsHtml = top.labels.map((rowPath, rIdx) => {
      const colsHtml = (top.cells[rIdx] || []).map((val, cIdx) => {
        if (val === -1) return '<td class="mx-self" title="Chính nó">—</td>';
        if (val === 3) return `<td class="mx-both" title="${esc(rowPath)} ⇄ ${esc(top.labels[cIdx])}">⇄</td>`;
        if (val === 1) return `<td class="mx-out" title="${esc(rowPath)} → gọi ${esc(top.labels[cIdx])}">→</td>`;
        if (val === 2) return `<td class="mx-in" title="${esc(rowPath)} ← được gọi bởi ${esc(top.labels[cIdx])}">←</td>`;
        return '<td class="mx-none">·</td>';
      }).join('');
      return `<tr><th title="${esc(rowPath)}" onclick="filterProjectMatrixByFile('${escJsAttr(rowPath)}')">${rIdx + 1}. ${esc(rowPath)}</th>${colsHtml}</tr>`;
    }).join('');
    bodyEl.innerHTML = `
      <div class="sr-matrix-legend">Chú thích (Hàng đối chiếu với Cột): <span class="mx-out">→ Gọi tới</span> • <span class="mx-in">← Được gọi bởi</span> • <span class="mx-both">⇄ Liên kết 2 chiều</span> (Top ${top.labels.length} file kết nối nhiều nhất)</div>
      <div class="sr-matrix-grid-wrap">
        <table class="sr-matrix-grid">
          <thead><tr><th>File</th>${headCols}</tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`;
    return;
  }

  const q = String(projectMatrixFilterQuery || '').trim().toLowerCase();
  const files = (projectMatrixState.files || []).filter((f) => {
    if (!q) return true;
    return f.path.toLowerCase().includes(q)
      || (f.imports || []).some((x) => x.toLowerCase().includes(q))
      || (f.importedBy || []).some((x) => x.toLowerCase().includes(q));
  });

  if (files.length === 0) {
    bodyEl.innerHTML = '<div class="dock-empty">Không có file nào khớp bộ lọc.</div>';
    return;
  }

  const renderChips = (arr, cls) => {
    if (!arr || arr.length === 0) return '<span class="muted">—</span>';
    return arr.slice(0, 12).map((p) => `<button type="button" class="sr-matrix-chip ${cls}" onclick="filterProjectMatrixByFile('${escJsAttr(p)}')" title="Bấm để lọc theo ${esc(p)}">${esc(p)}</button>`).join('')
      + (arr.length > 12 ? `<span class="muted">+${arr.length - 12}</span>` : '');
  };

  bodyEl.innerHTML = `
    <div class="sr-matrix-table-wrap">
      <table class="sr-matrix-table">
        <thead>
          <tr>
            <th>File dự án</th>
            <th>Gọi tới (→ Imports)</th>
            <th>Được gọi bởi (← Dependents)</th>
          </tr>
        </thead>
        <tbody>
          ${files.slice(0, 120).map((f) => `
            <tr>
              <td>
                <div class="sr-mx-file"><strong>${esc(f.path)}</strong></div>
                <div class="sr-mx-sub">${f.linkCount} link • ${f.sizeKb} KB${f.externalDeps?.length ? ` • pkg: ${esc(f.externalDeps.slice(0, 3).join(', '))}` : ''}</div>
              </td>
              <td>${renderChips(f.imports, 'is-out')}</td>
              <td>${renderChips(f.importedBy, 'is-in')}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

function switchSkillsRulesTab(tabName) {
  document.querySelectorAll('#skills-rules-modal .sr-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-sr-tab') === tabName);
  });
  ['skills', 'rules', 'harness', 'matrix', 'templates', 'discover'].forEach((t) => {
    document.getElementById(`sr-pane-${t}`)?.classList.toggle('hidden', t !== tabName);
  });
  if (tabName === 'matrix') {
    fetchProjectDependencyMatrix(false);
  }
  if (tabName === 'discover') {
    fetchDiscoverSkills();
  }
}

function renderDiscoverSkills() {
  const host = document.getElementById('sr-discover-results');
  if (!host) return;
  if (srDiscoverLoading) {
    host.innerHTML = '<div class="dock-empty">⏳ Đang tìm kiếm Skill từ kho cộng đồng &amp; GitHub...</div>';
    return;
  }
  if (!Array.isArray(srDiscoverItems) || srDiscoverItems.length === 0) {
    host.innerHTML = '<div class="dock-empty">Không tìm thấy Skill nào khớp bộ lọc. Hãy thử từ khóa khác hoặc dán thẳng link GitHub ở trên.</div>';
    return;
  }
  host.innerHTML = srDiscoverItems.map((item, idx) => {
    const installed = Boolean(item.installed) || (srState?.skills || []).some((s) =>
      (item.id && s.builtinTemplateId === item.id)
      || (item.sourceRawUrl && s.sourceRawUrl === item.sourceRawUrl)
    );
    const repoBadge = item.sourceRepo
      ? `<span class="sr-source-badge">🐙 ${esc(item.sourceRepo)}${item.stars ? ` ★${item.stars}` : ''}</span>`
      : '';
    return `
      <div class="sr-tpl-card">
        <div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <strong>${esc(item.icon || '⚡')} ${esc(item.name)}</strong>
            ${repoBadge}
          </div>
          <div class="sr-tpl-desc">${esc(item.description || 'Skill hướng dẫn AI Agent')}</div>
        </div>
        <div class="sr-tpl-foot">
          <span class="hdr-sub">${esc(item.category || 'skill')}${(item.triggerKeywords || []).length ? ` • ${item.triggerKeywords.slice(0, 3).join(', ')}` : ''}</span>
          <button type="button" class="btn btn-xs ${installed ? 'btn-ghost' : 'btn-primary'}" onclick="installRemoteDiscoveredSkill(${idx}, this)">${installed ? '🔄 Đồng bộ lại' : '⬇️ Cài Skill'}</button>
        </div>
      </div>`;
  }).join('');
}

async function fetchDiscoverSkills() {
  const q = document.getElementById('sr-discover-search')?.value || '';
  srDiscoverLoading = true;
  renderDiscoverSkills();
  try {
    const qs = new URLSearchParams({
      q: String(q).trim(),
      category: srDiscoverCategory || 'all',
      includeGithub: String(q).trim().length >= 2 ? '1' : '0'
    });
    const res = await fetch(`/api/chat/skills-rules/discover?${qs.toString()}`, { cache: 'no-store' });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) throw new Error(out.error || 'Không tải được danh mục Skill.');
    srDiscoverItems = Array.isArray(out.items) ? out.items : [];
  } catch (err) {
    srDiscoverItems = [];
    showToast(`❌ ${err.message}`);
  } finally {
    srDiscoverLoading = false;
    renderDiscoverSkills();
  }
}

window.installRemoteDiscoveredSkill = async function (idx, btnEl = null) {
  const item = srDiscoverItems[Number(idx)];
  if (!item) return;
  const scope = document.getElementById('sr-discover-scope')?.value || 'global';
  const wsKey = getCurrentWorkspaceKeyForSkills();
  if (scope === 'project' && wsKey === '__global__') {
    return showToast('⚠️ Hãy chọn một Dự án đang mở trước khi cài theo phạm vi Dự án.');
  }
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ Đang cài...'; }
  try {
    const res = await fetch('/api/chat/skills-rules/install-remote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        catalogId: item.source === 'curated' || item.source === 'builtin' ? item.id : '',
        url: item.sourceRawUrl || '',
        repo: item.sourceRepo || '',
        name: item.name || '',
        icon: item.icon || '⚡',
        scope,
        projectKey: scope === 'project' ? wsKey : '',
        workspaceKey: wsKey
      })
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) throw new Error(out.error || 'Cài Skill thất bại');
    if (out.state) srState = out.state;
    item.installed = true;
    renderSkillsRulesModal();
    renderDiscoverSkills();
    showToast(`✅ Đã cài Skill "${out.item?.name || item.name}"${out.fetchedLive ? ' (từ GitHub)' : ''}!`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origText; }
  }
};

async function installSkillFromGithubInput(btnEl = null) {
  const inputEl = document.getElementById('sr-discover-github-url');
  const rawUrl = String(inputEl?.value || '').trim();
  if (!rawUrl) return showToast('⚠️ Nhập tên GitHub repo (vd: JuliusBrussee/caveman) hoặc link SKILL.md.');
  const scope = document.getElementById('sr-discover-scope')?.value || 'global';
  const wsKey = getCurrentWorkspaceKeyForSkills();
  if (scope === 'project' && wsKey === '__global__') {
    return showToast('⚠️ Hãy chọn một Dự án đang mở trước khi cài theo phạm vi Dự án.');
  }
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ Đang tải...'; }
  try {
    const res = await fetch('/api/chat/skills-rules/install-remote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: rawUrl,
        scope,
        projectKey: scope === 'project' ? wsKey : '',
        workspaceKey: wsKey
      })
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) throw new Error(out.error || 'Không cài được Skill từ GitHub');
    if (out.state) srState = out.state;
    if (inputEl) inputEl.value = '';
    renderSkillsRulesModal();
    renderDiscoverSkills();
    showToast(`✅ Đã tải & cài Skill "${out.item?.name}" từ GitHub!`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origText; }
  }
}

async function checkAllLocalSkillUpdates(btnEl = null) {
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ Đang kiểm tra...'; }
  try {
    const res = await fetch('/api/chat/skills-rules/check-updates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceKey: getCurrentWorkspaceKeyForSkills() })
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) throw new Error(out.error || 'Không kiểm tra được cập nhật Skill');
    srLastCheckResult = out;
    if (out.state) srState = out.state;
    renderSkillsRulesModal();
    showToast(out.updatesAvailable > 0
      ? `⬆️ Phát hiện ${out.updatesAvailable} Skill có phiên bản mới! Bấm "🔄 Cập nhật Skills" để nâng cấp.`
      : `✅ Đã kiểm tra ${out.checkedCount} Skill — tất cả đang ở bản mới nhất!`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origText; }
  }
}

window.updateSingleLocalSkill = async function (id, btnEl = null) {
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳'; }
  try {
    const res = await fetch('/api/chat/skills-rules/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, workspaceKey: getCurrentWorkspaceKeyForSkills() })
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) throw new Error(out.error || 'Cập nhật Skill thất bại');
    if (out.state) srState = out.state;
    renderSkillsRulesModal();
    showToast(out.changed
      ? `✅ Đã cập nhật Skill "${out.item?.name}" lên bản mới nhất!`
      : `✓ Skill "${out.item?.name}" đã là bản mới nhất.`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origText; }
  }
};

async function updateAllLocalSkills(btnEl = null) {
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ Đang cập nhật...'; }
  try {
    const res = await fetch('/api/chat/skills-rules/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceKey: getCurrentWorkspaceKeyForSkills() })
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) throw new Error(out.error || 'Cập nhật Skills thất bại');
    srLastCheckResult = { checkedAt: new Date().toISOString(), checkedCount: (out.updatedCount || 0) + (out.upToDateCount || 0) };
    if (out.state) srState = out.state;
    renderSkillsRulesModal();
    showToast(`🔄 Cập nhật xong: ${out.updatedCount || 0} nâng cấp mới, ${out.upToDateCount || 0} đã mới nhất${out.failedCount ? `, ${out.failedCount} lỗi mạng` : ''}.`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origText; }
  }
}

async function installDefaultCommunitySkillPack(btnEl = null) {
  const scope = document.getElementById('sr-tpl-scope')?.value || 'global';
  const wsKey = getCurrentWorkspaceKeyForSkills();
  if (scope === 'project' && wsKey === '__global__') {
    return showToast('⚠️ Hãy chọn một Dự án đang mở trước khi cài theo phạm vi Dự án.');
  }
  const origText = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ Đang cài 6 Skill...'; }
  try {
    const res = await fetch('/api/chat/skills-rules/install-pack', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope,
        projectKey: scope === 'project' ? wsKey : '',
        workspaceKey: wsKey
      })
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) throw new Error(out.error || 'Cài gói 6 Skill thất bại');
    if (out.state) srState = out.state;
    renderSkillsRulesModal();
    showToast(`✅ Đã cài đủ ${out.installedCount || 6} Skill nổi bật (Auto Skill, Caveman, Playwright, Taste, GSAP, Superpowers)!`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origText; }
  }
}

function openSkillsRulesModal(initialTab = 'skills') {
  const modal = document.getElementById('skills-rules-modal');
  if (!modal) return;
  modal.classList.remove('hidden');
  switchSkillsRulesTab(initialTab);
  renderSkillsRulesModal();
  fetchSkillsRulesState();
}

function closeSkillsRulesModal() {
  document.getElementById('skills-rules-modal')?.classList.add('hidden');
}

window.toggleLocalSkill = async function (id, enabled) {
  try {
    const res = await fetch('/api/chat/skills-rules/skill/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, enabled, workspaceKey: getCurrentWorkspaceKeyForSkills() })
    });
    const out = await safeReadJson(res);
    if (!res.ok || !out || !out.ok) return showToast(`❌ ${out?.error || 'Lỗi bật/tắt Skill'}`);
    if (out.state) srState = out.state;
    renderSkillsRulesModal();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.editLocalSkill = function (id) {
  const s = (srState.skills || []).find((x) => x.id === id);
  if (!s) return;
  document.getElementById('sr-skill-id').value = s.id;
  document.getElementById('sr-skill-name').value = s.name;
  document.getElementById('sr-skill-icon').value = s.icon || '⚡';
  document.getElementById('sr-skill-scope').value = s.scope === 'project' ? 'project' : 'global';
  document.getElementById('sr-skill-triggers').value = (s.triggerKeywords || []).join(', ');
  document.getElementById('sr-skill-desc').value = s.description || '';
  document.getElementById('sr-skill-content').value = s.content || '';
  document.getElementById('sr-skill-form-title').textContent = `✏️ Sửa Skill: ${s.name}`;
  document.getElementById('btn-sr-skill-reset')?.classList.remove('hidden');
  document.getElementById('sr-skill-form')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};

window.deleteLocalSkill = async function (id) {
  try {
    const wsKey = getCurrentWorkspaceKeyForSkills();
    const res = await fetch(`/api/chat/skills-rules/skill/${encodeURIComponent(id)}?workspaceKey=${encodeURIComponent(wsKey)}`, {
      method: 'DELETE'
    });
    const out = await safeReadJson(res);
    if (!res.ok || !out || !out.ok) return showToast(`❌ ${out?.error || 'Không xóa được Skill'}`);
    if (out.state) srState = out.state;
    if (document.getElementById('sr-skill-id')?.value === id) resetSkillForm();
    renderSkillsRulesModal();
    showToast('🗑️ Đã xóa Skill.');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.toggleLocalRule = async function (id, enabled) {
  try {
    const res = await fetch('/api/chat/skills-rules/rule/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, enabled, workspaceKey: getCurrentWorkspaceKeyForSkills() })
    });
    const out = await safeReadJson(res);
    if (!res.ok || !out || !out.ok) return showToast(`❌ ${out?.error || 'Lỗi bật/tắt Rule'}`);
    if (out.state) srState = out.state;
    renderSkillsRulesModal();
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.editLocalRule = function (id) {
  const r = (srState.rules || []).find((x) => x.id === id);
  if (!r) return;
  document.getElementById('sr-rule-id').value = r.id;
  document.getElementById('sr-rule-name').value = r.name;
  document.getElementById('sr-rule-icon').value = r.icon || '🛡️';
  document.getElementById('sr-rule-priority').value = r.priority || 'high';
  document.getElementById('sr-rule-scope').value = r.scope === 'project' ? 'project' : 'global';
  document.getElementById('sr-rule-content').value = r.content || '';
  document.getElementById('sr-rule-form-title').textContent = `✏️ Sửa Rule: ${r.name}`;
  document.getElementById('btn-sr-rule-reset')?.classList.remove('hidden');
  document.getElementById('sr-rule-form')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};

window.deleteLocalRule = async function (id) {
  try {
    const wsKey = getCurrentWorkspaceKeyForSkills();
    const res = await fetch(`/api/chat/skills-rules/rule/${encodeURIComponent(id)}?workspaceKey=${encodeURIComponent(wsKey)}`, {
      method: 'DELETE'
    });
    const out = await safeReadJson(res);
    if (!res.ok || !out || !out.ok) return showToast(`❌ ${out?.error || 'Không xóa được Rule'}`);
    if (out.state) srState = out.state;
    if (document.getElementById('sr-rule-id')?.value === id) resetRuleForm();
    renderSkillsRulesModal();
    showToast('🗑️ Đã xóa Rule.');
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

window.installBuiltinSkillOrRule = async function (kind, templateId) {
  try {
    const scope = document.getElementById('sr-tpl-scope')?.value || 'global';
    const wsKey = getCurrentWorkspaceKeyForSkills();
    if (scope === 'project' && wsKey === '__global__') {
      return showToast('⚠️ Hãy chọn một Dự án đang mở trước khi cài theo phạm vi Dự án.');
    }
    const res = await fetch('/api/chat/skills-rules/install-template', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind,
        templateId,
        scope,
        projectKey: scope === 'project' ? wsKey : '',
        workspaceKey: wsKey
      })
    });
    const out = await safeReadJson(res);
    if (!res.ok || !out || !out.ok) return showToast(`❌ ${out?.error || 'Không cài được mẫu'}`);
    if (out.state) srState = out.state;
    renderSkillsRulesModal();
    showToast(`✅ Đã cài đặt "${out.item?.name || templateId}" cho Local AI!`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  }
};

let chatProfilesState = {
  profiles: [],
  activeSwarmId: 'local',
  activeProfile: (() => {
    try { return localStorage.getItem('tunlink_mcp_memory_profile') || 'default'; } catch { return 'default'; }
  })()
};

function getActiveChatMemoryProfile() {
  return String(chatProfilesState.activeProfile || 'default').trim() || 'default';
}

function saveChatMemoryProfile(swarmKey, slug) {
  const clean = String(slug || 'default').trim().toLowerCase() || 'default';
  currentProfileSlug = clean;
  chatProfilesState.activeProfile = clean;
  if (window.TunLinkProfileSession?.setSession) {
    const curTok = window.TunLinkProfileSession.getToken(clean, swarmKey || 'local');
    const curSess = window.TunLinkProfileSession.getSession(swarmKey || 'local');
    const sameSlug = curSess && curSess.activeProfile === clean;
    window.TunLinkProfileSession.setSession({
      swarmKey: swarmKey || 'local',
      profile: clean,
      token: sameSlug ? curTok : '',
      isLocked: sameSlug ? Boolean(curSess?.isLocked) : false,
      expiresAt: sameSlug ? (Number(curSess?.expiresAt) || 0) : 0,
      silent: true
    });
    return;
  }
  try {
    if (swarmKey) localStorage.setItem(`tunlink_mcp_memory_profile::${swarmKey}`, clean);
    localStorage.setItem('tunlink_mcp_memory_profile', clean);
  } catch {}
}

async function switchChatProfile(rawSlug, { silent = false, skipServerSwitch = false } = {}) {
  const prev = getActiveChatMemoryProfile();
  const next = String(rawSlug || 'default').trim().toLowerCase() || 'default';
  const swarmKey = chatProfilesState.activeSwarmId || 'local';
  const sel = document.getElementById('hdr-chat-profile');
  if (!skipServerSwitch && window.TunLinkProfileSession?.switchProfile) {
    const swOut = await window.TunLinkProfileSession.switchProfile(next, {
      swarmKey,
      silent: true,
      promptPassword: (ctx) => window.prompt(`${ctx?.error ? ctx.error + '\n' : ''}Profile "${ctx?.profile || next}" đang khóa mật khẩu. Nhập mật khẩu để mở khóa:`)
    });
    if (!swOut?.ok) {
      if (sel) sel.value = prev;
      if (!swOut?.cancelled && swOut?.error) showToast(`❌ ${swOut.error}`);
      return false;
    }
  }
  saveChatMemoryProfile(swarmKey, next);
  if (sel) {
    if (!Array.from(sel.options || []).some((o) => o.value === next)) {
      const opt = document.createElement('option');
      opt.value = next;
      opt.textContent = `🧠 ${next}`;
      sel.appendChild(opt);
    }
    sel.value = next;
  }
  const prof = (chatProfilesState.profiles || []).find((p) => p.slug === next);
  if (!silent) {
    showToast(`🧠 Chat AI đang dùng Profile: ${prof?.name || next}`);
  }
  profileSwitchSeq += 1;
  const mySeq = profileSwitchSeq;
  if (chatFetchAbortCtrl) {
    try { chatFetchAbortCtrl.abort(); } catch {}
    chatFetchAbortCtrl = null;
  }
  chatFetchInFlight = null;
  optimisticPendingTurn = null;
  pendingProfileSwitchPick = true;
  forceEmptyNewConv = false;
  const wsKey = getActiveWorkspaceKey();
  activeConversationId = getSavedConversationForWorkspace(wsKey, next) || '';
  syncConversationUrlForProfile(activeConversationId);
  lastWorkspaceTreeFingerprint = '';
  lastMsgFingerprint = '';
  lastCtxFingerprint = '';
  lastDailyFingerprint = '';
  lastDockAuxFingerprint = '';
  if (chatState && typeof chatState === 'object') {
    chatState = { ...chatState, conversations: [], messages: [], activeConversationId: activeConversationId || null };
  }
  const stream = document.getElementById('chat-stream');
  if (stream) {
    stream.innerHTML = `<div class="chat-loading-profile" style="padding:28px 18px;text-align:center;color:var(--text-muted,#94a3b8);font-size:0.92rem;">⏳ Đang tải hội thoại của Profile <strong>${escapeHtml(prof?.name || next)}</strong>...</div>`;
  }
  renderWorkspaceTree(chatState?.roster || [], []);
  await fetchChatState({ force: true, seq: mySeq, expectedProfile: next });
  return true;
}
window.__tunlinkSwitchChatProfile = switchChatProfile;

function renderChatProfileSelector() {
  const sel = document.getElementById('hdr-chat-profile');
  if (!sel) return;
  const list = Array.isArray(chatProfilesState.profiles) && chatProfilesState.profiles.length > 0
    ? chatProfilesState.profiles
    : [{ slug: 'default', name: 'Mặc định (Swarm)', skills: [], rules: [], plugins: [] }];
  sel.innerHTML = list.map((p) => {
    const sCnt = Array.isArray(p.skills) ? p.skills.filter((x) => x?.enabled !== false).length : 0;
    const rCnt = Array.isArray(p.rules) ? p.rules.filter((x) => x?.enabled !== false).length : 0;
    const pCnt = Array.isArray(p.plugins) ? p.plugins.filter((x) => x?.enabled !== false).length : 0;
    const meta = (sCnt || rCnt || pCnt) ? ` (${sCnt}S•${rCnt}R•${pCnt}P)` : '';
    return `<option value="${escapeHtml(p.slug)}">🧠 ${escapeHtml(p.name || p.slug)}${meta}</option>`;
  }).join('');
  if (list.some((p) => p.slug === chatProfilesState.activeProfile)) {
    sel.value = chatProfilesState.activeProfile;
  } else {
    chatProfilesState.activeProfile = list[0]?.slug || 'default';
    sel.value = chatProfilesState.activeProfile;
  }
}

async function loadChatMemoryProfiles() {
  try {
    const res = await fetch('/api/memory/profiles', { cache: 'no-store', headers: getChatProfileHeaders() });
    const data = await safeReadJson(res);
    if (!res.ok || !data?.ok || !Array.isArray(data.profiles)) return;
    const swarmKey = data.activeSwarmId || 'local';
    chatProfilesState.activeSwarmId = swarmKey;
    chatProfilesState.profiles = data.profiles;
    let saved = 'default';
    if (window.TunLinkProfileSession?.getActiveProfile) {
      saved = window.TunLinkProfileSession.getActiveProfile(swarmKey);
    } else {
      try {
        saved = localStorage.getItem(`tunlink_mcp_memory_profile::${swarmKey}`) ||
          localStorage.getItem('tunlink_mcp_memory_profile') ||
          'default';
      } catch {}
    }
    chatProfilesState.activeProfile = data.profiles.some((p) => p.slug === saved)
      ? saved
      : (data.profiles[0]?.slug || 'default');
    currentProfileSlug = chatProfilesState.activeProfile;
    renderChatProfileSelector();
  } catch {}
}

async function packCurrentSkillsHarnessToProfile(btn) {
  const slug = getActiveChatMemoryProfile();
  const activeProf = (chatProfilesState.profiles || []).find((p) => p.slug === slug);
  if (!activeProf) return showToast('⚠️ Chưa tải xong danh sách Profile.');
  const prevText = btn?.textContent || '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang gói...'; }
  try {
    const wsKey = getCurrentWorkspaceKeyForSkills();
    const srRes = await fetch(`/api/chat/skills-rules?workspaceKey=${encodeURIComponent(wsKey)}`, { cache: 'no-store' });
    const srData = await safeReadJson(srRes);
    if (!srRes.ok || !srData?.ok) throw new Error(srData?.error || `HTTP ${srRes.status}`);
    const effHarness = srData.profile?.harness || srData.globalProfile?.harness || {};
    const packedSkills = (srData.skills || []).filter((s) => s && s.enabled !== false).map((s) => ({
      id: s.id,
      name: s.name,
      icon: s.icon || '⚡',
      description: s.description || '',
      triggerKeywords: Array.isArray(s.triggerKeywords) ? s.triggerKeywords : [],
      content: s.content || '',
      source: s.sourceRepo || 'tunlink-chat',
      enabled: true
    }));
    const packedRules = (srData.rules || []).filter((r) => r && r.enabled !== false).map((r) => ({
      id: r.id,
      name: r.name,
      icon: r.icon || '🛡️',
      priority: r.priority || 'high',
      content: r.content || '',
      enabled: true
    }));
    const res = await fetch('/api/memory/profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getChatProfileHeaders(activeProf.slug) },
      body: JSON.stringify({
        slug: activeProf.slug,
        name: activeProf.name || activeProf.slug,
        harness: effHarness,
        skills: packedSkills,
        rules: packedRules,
        plugins: Array.isArray(activeProf.plugins) ? activeProf.plugins : []
      })
    });
    const out = await safeReadJson(res);
    if (!res.ok || !out?.ok) throw new Error(out?.error || `HTTP ${res.status}`);
    if (Array.isArray(out.profiles)) {
      chatProfilesState.profiles = out.profiles;
      renderChatProfileSelector();
    }
    showToast(`✅ Đã gói Harness + ${packedSkills.length} Skill + ${packedRules.length} Rule vào Profile "${activeProf.name || activeProf.slug}"!`);
  } catch (err) {
    showToast(`❌ ${err?.message || 'Lỗi gói vào Profile'}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = prevText || '📦 Gói vào Profile'; }
  }
}

window.undoBrainCapture = async function (profile, kind, id, btn) {
  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/memory/brain/undo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile, kind, id })
    });
    const d = await safeReadJson(res);
    if (!res.ok || !d?.ok) return showToast(`❌ ${d?.error || res.status}`);
    if (btn) btn.textContent = '✅ Đã hoàn tác';
    showToast('↩ Đã hoàn tác mục tự ghi nhớ.');
  } catch (err) {
    showToast(`❌ ${err?.message || 'Lỗi Undo'}`);
    if (btn) btn.disabled = false;
  }
};

function initSkillsRulesControls() {
  fetchSkillsRulesState();
  loadChatMemoryProfiles();
  document.getElementById('hdr-chat-profile')?.addEventListener('change', (e) => {
    const next = String(e.target?.value || 'default').trim().toLowerCase() || 'default';
    switchChatProfile(next);
  });
  window.addEventListener('tunlink:profile-changed', (e) => {
    const next = String(e?.detail?.slug || e?.detail?.profile || 'default').trim().toLowerCase() || 'default';
    if (next === currentProfileSlug && profileSwitchSeq > 0) return;
    switchChatProfile(next, { skipServerSwitch: true, silent: true });
  });
  window.addEventListener('tunlink:profile-session-changed', (e) => {
    if (!e?.detail?.fromStorage) return;
    const next = String(e?.detail?.slug || e?.detail?.profile || 'default').trim().toLowerCase() || 'default';
    if (next !== currentProfileSlug) {
      switchChatProfile(next, { skipServerSwitch: true, silent: true });
    }
  });
  document.getElementById('btn-sr-pack-to-profile')?.addEventListener('click', (e) => packCurrentSkillsHarnessToProfile(e.currentTarget));
  document.getElementById('btn-open-skills-rules')?.addEventListener('click', () => openSkillsRulesModal('skills'));
  document.getElementById('btn-menu-skills-rules')?.addEventListener('click', () => {
    closeMobileMenu();
    openSkillsRulesModal('skills');
  });
  document.getElementById('btn-close-skills-rules')?.addEventListener('click', closeSkillsRulesModal);
  document.getElementById('skills-rules-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeSkillsRulesModal();
  });

  document.querySelectorAll('#skills-rules-modal .sr-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchSkillsRulesTab(btn.getAttribute('data-sr-tab') || 'skills'));
  });
  document.getElementById('btn-sr-open-discover')?.addEventListener('click', () => switchSkillsRulesTab('discover'));
  document.getElementById('btn-sr-check-updates')?.addEventListener('click', (e) => checkAllLocalSkillUpdates(e.currentTarget));
  document.getElementById('btn-sr-update-all')?.addEventListener('click', (e) => updateAllLocalSkills(e.currentTarget));
  document.getElementById('btn-sr-discover-search')?.addEventListener('click', () => fetchDiscoverSkills());
  document.getElementById('sr-discover-search')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      fetchDiscoverSkills();
    }
  });
  document.getElementById('btn-sr-install-github-url')?.addEventListener('click', (e) => installSkillFromGithubInput(e.currentTarget));
  document.getElementById('btn-sr-install-community-pack')?.addEventListener('click', (e) => installDefaultCommunitySkillPack(e.currentTarget));
  document.querySelectorAll('#sr-pane-discover .sr-chip[data-sr-cat]').forEach((chip) => {
    chip.addEventListener('click', () => {
      srDiscoverCategory = chip.getAttribute('data-sr-cat') || 'all';
      document.querySelectorAll('#sr-pane-discover .sr-chip[data-sr-cat]').forEach((c) => {
        c.classList.toggle('active', c === chip);
      });
      fetchDiscoverSkills();
    });
  });
  document.getElementById('sr-tpl-scope')?.addEventListener('change', () => renderSkillsRulesModal());
  document.getElementById('sr-harness-scope')?.addEventListener('change', () => fillHarnessFormFromState());
  document.getElementById('sr-matrix-search')?.addEventListener('input', (e) => {
    projectMatrixFilterQuery = e.target.value || '';
    renderProjectMatrixPane();
  });
  document.querySelectorAll('.sr-matrix-view-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      projectMatrixViewMode = btn.getAttribute('data-matrix-view') || 'table';
      renderProjectMatrixPane();
    });
  });
  document.getElementById('btn-sr-matrix-refresh')?.addEventListener('click', () => fetchProjectDependencyMatrix(true));
  document.getElementById('sr-harness-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const wsKey = getCurrentWorkspaceKeyForSkills();
    const scope = document.getElementById('sr-harness-scope')?.value || 'global';
    const targetKey = (scope === 'project' && wsKey !== '__global__') ? wsKey : '__global__';
    try {
      const res = await fetch('/api/chat/skills-rules/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceKey: targetKey,
          userNotes: document.getElementById('sr-user-notes')?.value || '',
          includeMatrixInPrompt: document.getElementById('sr-harness-include-matrix')?.checked !== false,
          harness: {
            testCommand: document.getElementById('sr-harness-test')?.value || '',
            buildCommand: document.getElementById('sr-harness-build')?.value || '',
            lintCommand: document.getElementById('sr-harness-lint')?.value || '',
            verifyChecklist: document.getElementById('sr-harness-checklist')?.value || '',
            autoVerify: document.getElementById('sr-harness-auto-verify')?.checked !== false
          }
        })
      });
      const out = await safeReadJson(res);
      if (!res.ok || !out?.ok) return showToast(`❌ ${out?.error || `Lưu Harness & Lưu ý thất bại (HTTP ${res.status})`}`, 'error');
      await fetchSkillsRulesState();
      showToast('✅ Đã lưu Harness & Lưu ý — áp dụng cho Local AI, API và CLI!');
    } catch (err) {
      showToast(`❌ Lỗi kết nối khi lưu Harness: ${err?.message || 'Network error'}`, 'error');
    }
  });
  document.getElementById('btn-sr-skill-reset')?.addEventListener('click', resetSkillForm);
  document.getElementById('btn-sr-rule-reset')?.addEventListener('click', resetRuleForm);

  document.getElementById('sr-skill-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const wsKey = getCurrentWorkspaceKeyForSkills();
    const scope = document.getElementById('sr-skill-scope')?.value || 'global';
    if (scope === 'project' && wsKey === '__global__') {
      return showToast('⚠️ Bạn đang ở chế độ ngoài dự án — chọn phạm vi Toàn cục hoặc mở 1 Dự án.');
    }
    try {
      const res = await fetch('/api/chat/skills-rules/skill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: document.getElementById('sr-skill-id')?.value || '',
          name: document.getElementById('sr-skill-name')?.value || '',
          icon: document.getElementById('sr-skill-icon')?.value || '⚡',
          scope,
          projectKey: scope === 'project' ? wsKey : '',
          triggerKeywords: document.getElementById('sr-skill-triggers')?.value || '',
          description: document.getElementById('sr-skill-desc')?.value || '',
          content: document.getElementById('sr-skill-content')?.value || '',
          workspaceKey: wsKey
        })
      });
      const out = await safeReadJson(res);
      if (!res.ok || !out || !out.ok) return showToast(`❌ ${out?.error || 'Lưu Skill thất bại'}`);
      if (out.state) srState = out.state;
      resetSkillForm();
      renderSkillsRulesModal();
      showToast(`✅ Đã lưu Skill "${out.item?.name}"!`);
    } catch (err) {
      showToast(`❌ ${err?.message || 'Lưu Skill thất bại'}`);
    }
  });

  document.getElementById('sr-rule-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const wsKey = getCurrentWorkspaceKeyForSkills();
    const scope = document.getElementById('sr-rule-scope')?.value || 'global';
    if (scope === 'project' && wsKey === '__global__') {
      return showToast('⚠️ Bạn đang ở chế độ ngoài dự án — chọn phạm vi Toàn cục hoặc mở 1 Dự án.');
    }
    try {
      const res = await fetch('/api/chat/skills-rules/rule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: document.getElementById('sr-rule-id')?.value || '',
          name: document.getElementById('sr-rule-name')?.value || '',
          icon: document.getElementById('sr-rule-icon')?.value || '🛡️',
          priority: document.getElementById('sr-rule-priority')?.value || 'high',
          scope,
          projectKey: scope === 'project' ? wsKey : '',
          content: document.getElementById('sr-rule-content')?.value || '',
          workspaceKey: wsKey
        })
      });
      const out = await safeReadJson(res);
      if (!res.ok || !out || !out.ok) return showToast(`❌ ${out?.error || 'Lưu Rule thất bại'}`);
      if (out.state) srState = out.state;
      resetRuleForm();
      renderSkillsRulesModal();
      showToast(`✅ Đã lưu Rule "${out.item?.name}"!`);
    } catch (err) {
      showToast(`❌ ${err?.message || 'Lưu Rule thất bại'}`);
    }
  });

  const wireMdImport = (btnId, inputId, kind, scopeSelId) => {
    const btn = document.getElementById(btnId);
    const inp = document.getElementById(inputId);
    if (!btn || !inp) return;
    btn.addEventListener('click', () => inp.click());
    inp.addEventListener('change', async () => {
      const file = inp.files?.[0];
      inp.value = '';
      if (!file) return;
      try {
        const content = await file.text();
        const wsKey = getCurrentWorkspaceKeyForSkills();
        const scope = document.getElementById(scopeSelId)?.value || 'global';
        const res = await fetch('/api/chat/skills-rules/import-md', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind,
            filename: file.name,
            content,
            scope,
            projectKey: scope === 'project' ? wsKey : '',
            workspaceKey: wsKey
          })
        });
        const out = await safeReadJson(res);
        if (!res.ok || !out || !out.ok) return showToast(`❌ ${out?.error || 'Không nạp được file .md'}`);
        if (out.state) srState = out.state;
        renderSkillsRulesModal();
        showToast(`📂 Đã nhập ${kind === 'rule' ? 'Rule' : 'Skill'} "${out.item?.name}" từ ${file.name}!`);
      } catch (err) {
        showToast(`❌ ${err?.message || 'Không nạp được file .md'}`);
      }
    });
  };
  wireMdImport('btn-sr-import-skill-md', 'inp-sr-import-skill-md', 'skill', 'sr-skill-scope');
  wireMdImport('btn-sr-import-rule-md', 'inp-sr-import-rule-md', 'rule', 'sr-rule-scope');
}


// Badge "Cần người dùng hỗ trợ" trong menu Chat
(function () {
  async function refresh() {
    try {
      const res = await fetch('/api/help/requests?status=pending', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await safeReadJson(res);
      if (!data) return;
      const n = Number(data?.counts?.pending || 0);
      document.querySelectorAll('.help-badge').forEach((el) => {
        el.textContent = String(n);
        el.classList.toggle('hidden', n <= 0);
      });
    } catch {}
  }
  setTimeout(refresh, 1500);
  setInterval(refresh, 15000);
})();

// Pulse 9: Resumable interrupted jobs banner on /chat
window.refreshResumableBanner = async function () {
  const el = document.getElementById('chat-resumable-banner');
  if (!el) return;
  try {
    const qs = activeConversationId ? `?conversationId=${encodeURIComponent(activeConversationId)}` : '';
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    let res;
    try { res = await fetch(`/api/chat/resumable${qs}`, { cache: 'no-store', signal: ctrl.signal }); }
    finally { clearTimeout(t); }
    const data = await res.json().catch(() => ({}));
    const jobs = Array.isArray(data?.jobs) ? data.jobs : [];
    if (jobs.length === 0) {
      el.classList.add('hidden');
      el.innerHTML = '';
      window.syncChatUnifiedStatusBar?.();
      return;
    }
    const top = jobs[0];
    el.classList.remove('hidden');
    el.innerHTML = `<span>⏸️ Có <strong>${jobs.length}</strong> tác vụ bị gián đoạn${top.interruptedByRestart ? ' do khởi động lại' : ''}: <em>${esc(String(top.instruction || '').slice(0, 70))}</em> (${top.completedSteps}/${top.totalSteps} bước)</span>`
      + `<span style="display:inline-flex;gap:6px;"><button type="button" class="btn btn-xs btn-primary" onclick="resumeChatJob('${esc(top.id)}', '${esc(top.conversationId || '')}').then(() => window.refreshResumableBanner?.())">▶️ Tiếp tục ngay</button><button type="button" class="btn btn-xs btn-ghost" onclick="document.getElementById('chat-resumable-banner')?.classList.add('hidden');window.syncChatUnifiedStatusBar?.();">✕</button></span>`;
    window.syncChatUnifiedStatusBar?.();
  } catch {}
};

window.syncChatUnifiedStatusBar = function () {
  const bar = document.getElementById('chat-unified-status-bar');
  const sumEl = document.getElementById('chat-unified-status-summary');
  if (!bar || !sumEl) return;
  const parts = [];
  const updTxt = (document.querySelector('#latest-strip-summary .latest-text')?.textContent || '').trim();
  if (updTxt) {
    parts.push(`<span class="cus-summary-item">🆕 ${esc(updTxt)}</span>`);
  }
  const matStrip = document.getElementById('chat-matrix-mini-strip');
  if (matStrip && !matStrip.classList.contains('hidden')) {
    const matTxt = (document.getElementById('chat-matrix-mini-text')?.textContent || '').trim();
    if (matTxt) parts.push(`<span class="pill pill-busy">${esc(matTxt)}</span>`);
  }
  const resStrip = document.getElementById('chat-resumable-banner');
  if (resStrip && !resStrip.classList.contains('hidden')) {
    const resMatch = (resStrip.textContent || '').match(/Có\s+\d+\s+tác vụ bị gián đoạn/);
    parts.push(`<span class="pill pill-warn">⏸️ ${esc(resMatch ? resMatch[0] : 'Có tác vụ gián đoạn')}</span>`);
  }
  if (parts.length === 0) {
    sumEl.innerHTML = '<span class="cus-summary-item muted">🟢 Hệ thống sẵn sàng</span>';
  } else {
    sumEl.innerHTML = parts.join('');
  }
};

(function initUnifiedChatStatusBar() {
  const bind = () => {
    const toggleBtn = document.getElementById('btn-chat-unified-status-toggle');
    const detailsEl = document.getElementById('chat-unified-status-details');
    if (toggleBtn && detailsEl && !toggleBtn.dataset.bound) {
      toggleBtn.dataset.bound = '1';
      toggleBtn.addEventListener('click', () => {
        const isCollapsed = detailsEl.classList.toggle('is-collapsed');
        toggleBtn.setAttribute('aria-expanded', String(!isCollapsed));
        toggleBtn.textContent = isCollapsed ? 'Chi tiết ▼' : 'Thu gọn ▲';
      });
    }
    const obsTargets = ['latest-updates-strip', 'chat-matrix-mini-strip', 'chat-resumable-banner']
      .map((id) => document.getElementById(id))
      .filter(Boolean);
    if (typeof MutationObserver === 'function' && obsTargets.length > 0) {
      const obs = new MutationObserver(() => window.syncChatUnifiedStatusBar?.());
      for (const node of obsTargets) {
        obs.observe(node, { attributes: true, childList: true, subtree: true, characterData: true });
      }
    }
    window.syncChatUnifiedStatusBar?.();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => setTimeout(() => window.refreshResumableBanner?.(), 800));
} else {
  setTimeout(() => window.refreshResumableBanner?.(), 800);
}

// v5.25.214: Unified Chat Session Config Popover + 1-line Summary Chips + Header Swarm Selector
(function initChatPolishV214() {
  function syncSessionConfigSummary() {
    const chipsEl = document.getElementById('composer-summary-chips');
    if (!chipsEl) return;
    const chips = [];
    const projText = (document.getElementById('proj-ctx-folder-label')?.textContent || '').trim();
    const hasProj = projText && !projText.includes('Chưa chọn dự án');
    chips.push(`<span class="composer-sum-chip ${hasProj ? 'is-on' : ''}" data-open-sess-pop="1">${escapeHtml(hasProj ? projText.slice(0, 32) : '🖥️ Theo máy')}</span>`);
    if (document.getElementById('chk-project-alliance')?.checked) {
      chips.push('<span class="composer-sum-chip is-on" data-open-sess-pop="1">🤝 Liên minh: BẬT</span>');
    }
    if (document.getElementById('chk-chat-auto-escalate')?.checked) {
      chips.push('<span class="composer-sum-chip is-on" data-open-sess-pop="1">⚡ Auto-Escalate</span>');
    }
    const nasVal = (document.getElementById('sel-chat-nas-folder')?.value || '').trim();
    if (nasVal) {
      chips.push(`<span class="composer-sum-chip is-on" data-open-sess-pop="1">🗄️ NAS: ${escapeHtml(nasVal.slice(0, 18))}</span>`);
    }
    chipsEl.innerHTML = chips.join('');
  }

  function setPopoverOpen(open) {
    const pop = document.getElementById('composer-session-popover');
    const btn = document.getElementById('btn-session-config-popover');
    if (!pop || !btn) return;
    pop.classList.toggle('hidden', !open);
    btn.setAttribute('aria-expanded', String(Boolean(open)));
    btn.textContent = open ? '⚙️ Cấu hình phiên ▴' : '⚙️ Cấu hình phiên ▾';
  }

  async function loadChatSwarmSelector() {
    const sel = document.getElementById('hdr-chat-swarm');
    if (!sel) return;
    try {
      const res = await fetch('/api/mesh/nodes', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      const swarms = Array.isArray(data?.swarms) ? data.swarms : [];
      const activeId = data?.activeSwarmId || '';
      if (swarms.length === 0) {
        sel.classList.add('hidden');
        return;
      }
      sel.classList.remove('hidden');
      sel.innerHTML = swarms.map((sw) => `<option value="${escapeHtml(sw.swarmId)}" ${sw.swarmId === activeId ? 'selected' : ''}>🐝 ${escapeHtml(sw.name)} (${sw.onlineCount}/${sw.memberCount})</option>`).join('');
    } catch {}
  }

  function bind() {
    document.getElementById('btn-session-config-popover')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const pop = document.getElementById('composer-session-popover');
      setPopoverOpen(pop?.classList.contains('hidden'));
    });
    document.getElementById('btn-close-session-popover')?.addEventListener('click', () => setPopoverOpen(false));
    document.getElementById('composer-summary-chips')?.addEventListener('click', (e) => {
      if (e.target?.closest?.('[data-open-sess-pop]')) setPopoverOpen(true);
    });
    document.addEventListener('click', (e) => {
      const pop = document.getElementById('composer-session-popover');
      if (!pop || pop.classList.contains('hidden')) return;
      if (pop.contains(e.target) || e.target?.closest?.('#btn-session-config-popover, #composer-summary-chips')) return;
      setPopoverOpen(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') setPopoverOpen(false);
    });
    ['chk-project-alliance', 'chk-chat-auto-escalate', 'sel-chat-nas-folder'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', syncSessionConfigSummary);
    });
    document.querySelectorAll('#composer-extras-wrap .q-chip').forEach((chip) => {
      chip.addEventListener('click', () => setPopoverOpen(false));
    });
    document.getElementById('hdr-chat-swarm')?.addEventListener('change', async (e) => {
      const swarmId = String(e.target?.value || '').trim();
      if (!swarmId) return;
      try {
        const res = await fetch('/api/swarm/memberships/active', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ swarmId })
        });
        const d = await res.json().catch(() => null);
        if (!res.ok || d?.ok === false) return showToast(`❌ ${d?.error || 'Không chuyển được Swarm'}`);
        showToast('🐝 Đã chuyển Swarm — đang tải lại Profile & máy...');
        if (typeof loadChatMemoryProfiles === 'function') await loadChatMemoryProfiles();
        lastWorkspaceTreeFingerprint = '';
        await fetchChatState();
      } catch (err) {
        showToast(`❌ ${err?.message || 'Lỗi chuyển Swarm'}`);
      }
    });
    syncSessionConfigSummary();
    setTimeout(syncSessionConfigSummary, 1000);
    loadChatSwarmSelector();
  }

  window.syncChatSessionConfigSummary = syncSessionConfigSummary;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
