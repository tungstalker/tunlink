import {
  discoverSwarmAndroidDevices,
  resolveAndroidTarget,
  invokeAndroidDevice
} from './android-testbed.mjs';

export const GEMINI_ANDROID_PACKAGES = [
  'com.google.android.apps.bard',
  'com.google.android.googlequicksearchbox'
];

export const GEMINI_WEB_FALLBACK_URL = 'https://gemini.google.com/app';

const UI_CHROME_RE = /^(ask gemini|hỏi gemini|nhập câu lệnh|enter a prompt|message gemini|send|gửi|submit|copy|sao chép|share|chia sẻ|good response|bad response|thích|không thích|new chat|cuộc trò chuyện mới|gemini|stop generating|dừng tạo|thinking|đang suy nghĩ|listen|nghe|modify response|sửa câu trả lời|regenerate|tạo lại|sources|nguồn|show drafts|xem bản nháp|gemini can make mistakes.*|gemini có thể mắc lỗi.*)$/i;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

/**
 * Detect whether the official Gemini Android app (or Google app fallback) is installed.
 */
export function detectGeminiAppFromList(apps = []) {
  const list = Array.isArray(apps) ? apps : [];
  if (list.length === 0) {
    return { installed: false, packageName: '', label: '', isOfficialBard: false };
  }

  const norm = list.map((a) => ({
    packageName: String(a?.packageName || a?.pkg || '').trim(),
    label: String(a?.label || a?.name || '').trim()
  })).filter((a) => a.packageName || a.label);

  const bard = norm.find((a) => a.packageName === 'com.google.android.apps.bard');
  if (bard) {
    return {
      installed: true,
      packageName: bard.packageName,
      label: bard.label || 'Gemini',
      isOfficialBard: true
    };
  }

  const namedGemini = norm.find((a) => /\bgemini\b/i.test(a.label) || /\b(bard|gemini)\b/i.test(a.packageName));
  if (namedGemini) {
    return {
      installed: true,
      packageName: namedGemini.packageName,
      label: namedGemini.label || 'Gemini',
      isOfficialBard: true
    };
  }

  const googleQuick = norm.find((a) => a.packageName === 'com.google.android.googlequicksearchbox');
  if (googleQuick) {
    return {
      installed: true,
      packageName: googleQuick.packageName,
      label: googleQuick.label || 'Google',
      isOfficialBard: false
    };
  }

  return { installed: false, packageName: '', label: '', isOfficialBard: false };
}

/**
 * Inspect Android accessibility tree to locate Gemini's prompt box, send button,
 * copy button, new chat button, and active generation indicator.
 */
export function findGeminiUiElements(uiState = {}) {
  const elements = Array.isArray(uiState?.elements) ? uiState.elements : [];

  const textBlob = (el) => [el?.text, el?.desc, el?.hint, el?.res, el?.cls].filter(Boolean).join(' ').trim();

  const inputEl =
    elements.find((el) => el && el.editable === true) ||
    elements.find((el) => el && /EditText/i.test(String(el.cls || ''))) ||
    elements.find((el) => el && /(ask gemini|hỏi gemini|nhập câu lệnh|enter a prompt|message gemini|nhắn tin|type a prompt)/i.test(textBlob(el))) ||
    null;

  const clickableEls = elements.filter((el) => el && el.clickable !== false);

  const sendBtn =
    clickableEls.find((el) => /\b(send|gửi|submit)\b/i.test([el.desc, el.text, el.res].filter(Boolean).join(' '))) ||
    null;

  const copyMatches = clickableEls.filter((el) =>
    /\b(copy|sao chép)\b/i.test([el.desc, el.text, el.res].filter(Boolean).join(' '))
  );
  const copyBtn = copyMatches.length > 0 ? copyMatches[copyMatches.length - 1] : null;

  const newChatBtn =
    clickableEls.find((el) => /(new chat|cuộc trò chuyện mới|tạo cuộc trò chuyện|bắt đầu đoạn chat mới)/i.test([el.desc, el.text, el.res].filter(Boolean).join(' '))) ||
    null;

  const isGenerating = elements.some((el) => {
    if (!el) return false;
    const blob = [el.desc, el.text, el.res].filter(Boolean).join(' ');
    return /(stop generating|dừng tạo|stop response|đang suy nghĩ|thinking\.\.\.|stop_button)/i.test(blob);
  });

  return {
    inputEl,
    sendBtn,
    copyBtn,
    newChatBtn,
    isGenerating
  };
}

/**
 * Extract clean assistant reply text from Gemini's Android UI accessibility tree.
 */
export function extractGeminiReplyFromTree(uiState = {}, promptText = '') {
  const elements = Array.isArray(uiState?.elements) ? uiState.elements : [];
  const normPrompt = String(promptText || '').trim().toLowerCase();
  const candidates = [];
  const seen = new Set();

  for (const el of elements) {
    if (!el || el.editable) continue;
    const rawText = String(el.text || el.desc || '').trim();
    if (!rawText) continue;
    if (rawText.length < 2) continue;
    if (UI_CHROME_RE.test(rawText)) continue;
    if (/^\d{1,2}:\d{2}(\s*(AM|PM))?$/i.test(rawText)) continue;
    if (/^\d{1,3}%$/.test(rawText)) continue;
    if (normPrompt && rawText.toLowerCase() === normPrompt) continue;
    if (seen.has(rawText)) continue;
    seen.add(rawText);
    candidates.push(rawText);
  }

  if (candidates.length === 0) return '';
  return candidates.join('\n\n').trim();
}

/**
 * Probe all linked / Swarm-relayed Android devices for Gemini app readiness.
 */
export async function probeAndroidGeminiStatus({
  linkedNodes = null,
  getLinkedNodes = null,
  findLinkedTarget = null,
  resolveTarget = null,
  peerFetch
} = {}) {
  const nodes = Array.isArray(linkedNodes)
    ? linkedNodes
    : (typeof getLinkedNodes === 'function' ? await getLinkedNodes() : []);
  const targetLookup = findLinkedTarget || resolveTarget;

  const rawDevices = await discoverSwarmAndroidDevices({
    linkedNodes: nodes,
    findLinkedTarget: targetLookup,
    peerFetch
  });

  const devices = await Promise.all(
    rawDevices.map(async (dev) => {
      if (!dev.online) {
        return {
          ...dev,
          geminiInstalled: false,
          geminiPackage: '',
          geminiLabel: '',
          canUseWebFallback: false,
          ready: false
        };
      }
      try {
        const target = await resolveAndroidTarget({
          targetNodeId: dev.nodeId,
          linkedNodes: nodes,
          findLinkedTarget: targetLookup,
          peerFetch
        });
        if (!target) {
          return {
            ...dev,
            geminiInstalled: false,
            geminiPackage: '',
            geminiLabel: '',
            canUseWebFallback: true,
            ready: false
          };
        }
        const appsOut = await invokeAndroidDevice({
          target,
          method: 'GET',
          path: '/api/mobile/apps',
          peerFetch
        });
        const apps = Array.isArray(appsOut?.data?.apps) ? appsOut.data.apps : [];
        const detected = detectGeminiAppFromList(apps);
        return {
          ...dev,
          geminiInstalled: detected.installed,
          geminiPackage: detected.packageName,
          geminiLabel: detected.label,
          isOfficialBard: detected.isOfficialBard,
          canUseWebFallback: true,
          ready: true
        };
      } catch {
        return {
          ...dev,
          geminiInstalled: false,
          geminiPackage: '',
          geminiLabel: '',
          canUseWebFallback: true,
          ready: Boolean(dev.online)
        };
      }
    })
  );

  return {
    ok: true,
    count: devices.length,
    onlineCount: devices.filter((d) => d.online).length,
    geminiReadyCount: devices.filter((d) => d.online && d.geminiInstalled).length,
    devices
  };
}

/**
 * Execute a prompt on an Android phone's Gemini app (or Gemini Web fallback on Chrome)
 * via TunLink Accessibility UI control and return the extracted text (plus optional screenshot).
 */
export async function runAndroidGeminiWorker({
  prompt = '',
  nodeId = '',
  mode = 'text',
  newChat = false,
  timeoutMs = 45000,
  pollIntervalMs = 1500,
  linkedNodes = null,
  getLinkedNodes = null,
  findLinkedTarget = null,
  resolveTarget = null,
  peerFetch,
  saveImageFn = null
} = {}) {
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) {
    throw new Error('Vui lòng nhập nội dung câu lệnh gửi tới Gemini Android.');
  }

  const startedAt = Date.now();
  const nodes = Array.isArray(linkedNodes)
    ? linkedNodes
    : (typeof getLinkedNodes === 'function' ? await getLinkedNodes() : []);
  const targetLookup = findLinkedTarget || resolveTarget;

  const target = await resolveAndroidTarget({
    targetNodeId: nodeId,
    linkedNodes: nodes,
    findLinkedTarget: targetLookup,
    peerFetch
  });
  if (!target) {
    throw new Error(
      nodeId
        ? `Không tìm thấy thiết bị Android "${nodeId}" đang online.`
        : 'Hiện chưa có điện thoại Android nào đang online trong Swarm.'
    );
  }

  const device = target.device;
  const steps = [];

  // 1. Detect installed Gemini package on Android
  let detected = { installed: false, packageName: '', label: '' };
  try {
    const appsRes = await invokeAndroidDevice({
      target,
      method: 'GET',
      path: '/api/mobile/apps',
      peerFetch
    });
    const apps = Array.isArray(appsRes?.data?.apps) ? appsRes.data.apps : [];
    detected = detectGeminiAppFromList(apps);
  } catch {}

  const usePackage = detected.packageName || 'com.google.android.apps.bard';
  const launchAction = detected.installed || !detected.packageName
    ? { action: 'open_app', packageName: usePackage }
    : { action: 'open_url', url: GEMINI_WEB_FALLBACK_URL };

  // 2. Wake & launch Gemini app (fallback to Gemini Web URL if app open fails)
  const openRes = await invokeAndroidDevice({
    target,
    method: 'POST',
    path: '/api/mobile/act',
    body: {
      actions: [{ action: 'wake' }, launchAction, { action: 'wait', ms: 600 }],
      returnState: true
    },
    peerFetch
  });
  if (!openRes.ok && launchAction.action === 'open_app') {
    await invokeAndroidDevice({
      target,
      method: 'POST',
      path: '/api/mobile/act',
      body: {
        actions: [{ action: 'open_url', url: GEMINI_WEB_FALLBACK_URL }, { action: 'wait', ms: 800 }],
        returnState: true
      },
      peerFetch
    });
    steps.push('Mở Gemini bản Web trên Android');
  } else {
    steps.push(`Mở ${detected.label || 'Gemini'} (${usePackage})`);
  }

  // 3. Locate input box (and optionally start a new chat)
  let uiState = openRes.data?.state || null;
  let uiEls = findGeminiUiElements(uiState);
  for (let retry = 0; retry < 3 && !uiEls.inputEl; retry++) {
    await sleep(Math.min(600, pollIntervalMs));
    const stRes = await invokeAndroidDevice({
      target,
      method: 'GET',
      path: '/api/mobile/state?screenshot=0',
      peerFetch
    });
    if (stRes.ok) {
      uiState = stRes.data;
      uiEls = findGeminiUiElements(uiState);
    }
  }

  if (newChat && uiEls.newChatBtn) {
    await invokeAndroidDevice({
      target,
      method: 'POST',
      path: '/api/mobile/act',
      body: {
        actions: [{ action: 'tap_id', id: uiEls.newChatBtn.id }, { action: 'wait', ms: 400 }],
        returnState: true
      },
      peerFetch
    }).then((r) => {
      if (r?.data?.state) {
        uiState = r.data.state;
        uiEls = findGeminiUiElements(uiState);
      }
    }).catch(() => {});
    steps.push('Mở cuộc trò chuyện mới');
  }

  if (!uiEls.inputEl) {
    throw new Error(
      `Không tìm thấy ô nhập liệu của Gemini trên "${device.nodeName}". Hãy đảm bảo đã cấp quyền Accessibility cho TunLink và đăng nhập ứng dụng Gemini trên điện thoại.`
    );
  }

  // 4. Input prompt and tap Send
  const inputRes = await invokeAndroidDevice({
    target,
    method: 'POST',
    path: '/api/mobile/act',
    body: {
      actions: [
        { action: 'tap_id', id: uiEls.inputEl.id },
        { action: 'input_text', id: uiEls.inputEl.id, text: cleanPrompt }
      ],
      returnState: true
    },
    peerFetch
  });
  if (!inputRes.ok) {
    throw new Error(inputRes.data?.error || 'Không nhập được câu lệnh vào Gemini Android.');
  }
  uiState = inputRes.data?.state || uiState;
  uiEls = findGeminiUiElements(uiState);
  steps.push('Nhập câu lệnh vào Gemini');

  const submitAction = uiEls.sendBtn
    ? { action: 'tap_id', id: uiEls.sendBtn.id }
    : { action: 'press_key', key: 'enter' };
  await invokeAndroidDevice({
    target,
    method: 'POST',
    path: '/api/mobile/act',
    body: { actions: [submitAction], returnState: false },
    peerFetch
  });
  steps.push(uiEls.sendBtn ? 'Bấm nút Gửi' : 'Nhấn Enter gửi câu lệnh');

  // 5. Poll until Gemini finishes generating and UI text stabilizes
  const deadline = startedAt + Math.max(5000, Number(timeoutMs) || 45000);
  let lastCandidate = '';
  let stablePolls = 0;
  let lastUi = uiState;
  let lastEls = uiEls;

  while (Date.now() < deadline) {
    await sleep(pollIntervalMs);
    const stRes = await invokeAndroidDevice({
      target,
      method: 'GET',
      path: '/api/mobile/state?screenshot=0',
      peerFetch
    });
    if (!stRes.ok) continue;
    lastUi = stRes.data;
    lastEls = findGeminiUiElements(lastUi);
    const candidate = extractGeminiReplyFromTree(lastUi, cleanPrompt);

    if (!lastEls.isGenerating && candidate) {
      if (candidate === lastCandidate) {
        stablePolls += 1;
      } else {
        lastCandidate = candidate;
        stablePolls = 1;
      }
      if (stablePolls >= 2 || (lastEls.copyBtn && stablePolls >= 1)) {
        break;
      }
    } else if (candidate) {
      lastCandidate = candidate;
      stablePolls = 0;
    }
  }

  // 6. Prefer tapping Copy button + reading Android clipboard for clean full response
  let reply = '';
  let usedClipboard = false;
  if (lastEls.copyBtn) {
    try {
      const copyRes = await invokeAndroidDevice({
        target,
        method: 'POST',
        path: '/api/mobile/act',
        body: {
          actions: [
            { action: 'tap_id', id: lastEls.copyBtn.id },
            { action: 'wait', ms: 300 },
            { action: 'get_clipboard' }
          ],
          returnState: false
        },
        peerFetch
      });
      const clipText = String(
        copyRes?.data?.clipboard ??
        copyRes?.data?.results?.find?.((r) => typeof r?.clipboard === 'string')?.clipboard ??
        copyRes?.data?.results?.[2]?.text ??
        ''
      ).trim();
      if (clipText && clipText.toLowerCase() !== cleanPrompt.toLowerCase()) {
        reply = clipText;
        usedClipboard = true;
        steps.push('Sao chép câu trả lời từ Clipboard');
      }
    } catch {}
  }

  if (!reply) {
    reply = extractGeminiReplyFromTree(lastUi, cleanPrompt) || lastCandidate;
  }
  if (!reply) {
    throw new Error(`Gemini trên "${device.nodeName}" chưa trả về nội dung trong thời gian chờ.`);
  }

  // 7. Optional screenshot capture when mode === 'image'
  let imageUrl = '';
  let fileName = '';
  if (String(mode || '').toLowerCase() === 'image') {
    try {
      const ss = await invokeAndroidDevice({
        target,
        method: 'GET',
        path: '/api/remote/screen?quality=85&maxWidth=1080',
        peerFetch,
        rawBinary: true
      });
      if (ss.ok && ss.buffer?.length && typeof saveImageFn === 'function') {
        const saved = saveImageFn({ buffer: ss.buffer, mimeType: ss.contentType || 'image/jpeg' });
        imageUrl = saved.imageUrl || '';
        fileName = saved.fileName || '';
        steps.push('Chụp ảnh kết quả trên màn hình điện thoại');
      }
    } catch {}
  }

  return {
    ok: true,
    engine: 'android-gemini',
    nodeId: device.nodeId,
    nodeName: device.nodeName,
    packageName: usePackage,
    usedClipboard,
    reply,
    ...(imageUrl ? { imageUrl, fileName } : {}),
    steps,
    durationMs: Date.now() - startedAt
  };
}
