import crypto from 'node:crypto';

export const ACTION_META = {
  plan: { icon: '🧠', label: 'Lập kế hoạch & chia việc', color: 'blue' },
  'fetch-data': { icon: '📥', label: 'Lấy data / Đọc file', color: 'cyan' },
  'ai-work': { icon: '⚙️', label: 'Xử lý AI / Viết code', color: 'indigo' },
  'api-call': { icon: '☁️', label: 'Gọi / Nhận External API', color: 'purple' },
  'ext-api': { icon: '🌍', label: 'Luồng External API ra thế giới', color: 'purple' },
  'web-ai': { icon: '🌐', label: 'Chạy AI bản Web', color: 'teal' },
  'local-llm': { icon: '🦙', label: 'Chạy Local LLM (Ollama)', color: 'cyan' },
  'remote-control': { icon: '🎮', label: 'Điều khiển / Remote máy', color: 'amber' },
  'swarm-alliance': { icon: '🤝', label: 'Chạy cho Liên minh / Swarm', color: 'emerald' },
  'alliance-api': { icon: '🤝', label: 'Nhận request API từ Liên minh', color: 'emerald' },
  'group-api': { icon: '👥', label: 'Nhận request API từ Nhóm bạn (0 TLT)', color: 'teal' },
  'cli-rotate': { icon: '🔄', label: 'Xoay vòng CLI / Tài khoản', color: 'teal' },
  'send-file': { icon: '📤', label: 'Gửi file / Đồng bộ patch', color: 'amber' },
  'mobile-act': { icon: '📱', label: 'Điều khiển Android Agent', color: 'emerald' },
  'android-gemini': { icon: '💎', label: 'Android Gemini Worker', color: 'emerald' },
  'image-gen': { icon: '🎨', label: 'Tạo ảnh AI', color: 'purple' },
  verify: { icon: '✅', label: 'Kiểm tra & Chạy test', color: 'green' },
  watchdog: { icon: '🐕', label: 'Watchdog cứu hộ', color: 'orange' }
};

const CLI_SERVICE_META = {
  agy: { label: 'Antigravity', icon: '🚀' },
  claude: { label: 'Claude Code', icon: '🟠' },
  opencode: { label: 'OpenCode', icon: '⚡' },
  gemini: { label: 'Gemini CLI', icon: '💎' },
  codex: { label: 'Codex', icon: '🟢' },
  openclaw: { label: 'OpenClaw', icon: '🦞' },
  hermes: { label: 'Hermes', icon: '🪽' }
};

const API_VENDOR_META = {
  gemini: { label: 'Gemini API', icon: '💎' },
  openai: { label: 'OpenAI API', icon: '🤖' },
  anthropic: { label: 'Claude API', icon: '🟠' },
  openrouter: { label: 'OpenRouter', icon: '🔀' },
  groq: { label: 'Groq API', icon: '⚡' },
  deepseek: { label: 'DeepSeek API', icon: '🐋' },
  grok: { label: 'Grok API', icon: '⚡' },
  kimi: { label: 'Kimi API', icon: '🌙' },
  qwen: { label: 'Qwen API', icon: '🟣' },
  zhipu: { label: 'Zhipu GLM', icon: '🧠' },
  mistral: { label: 'Mistral API', icon: '🌊' },
  perplexity: { label: 'Perplexity', icon: '🔍' },
  huggingface: { label: 'HuggingFace', icon: '🤗' },
  strata: { label: 'Strata AI', icon: '⚡' },
  custom: { label: 'Custom API', icon: '☁️' }
};

export function buildNodeAiServices(node, { aiPoolPublic = null, ecosystemState = null, runningFlow = null, recentActivity = null, activeFlows = [], allNodes = [], quotaGraph = null, leadAi = null, channelSignals = null, swarmHostNodeId = '' } = {}) {
  if (!node) return [];
  const services = [];
  const isSelf = Boolean(node.isSelf);
  const isNodeOnline = node.online !== false;
  const nodeId = node.nodeId || '';
  const cleanSwarmHostId = String(swarmHostNodeId || '').trim();
  const isSwarmHost = cleanSwarmHostId ? nodeId === cleanSwarmHostId : isSelf;
  const activeEngine = isNodeOnline ? String(runningFlow?.engine || (recentActivity?.status === 'running' ? recentActivity.engine : '') || '').toLowerCase() : '';
  const activeModel = isNodeOnline ? String(runningFlow?.model || (recentActivity?.status === 'running' ? recentActivity.model : '') || '').toLowerCase() : '';

  const nodeActiveFlows = isNodeOnline
    ? (Array.isArray(activeFlows) ? activeFlows : []).filter(
        (f) => f && f.status === 'running' && (f.fromNodeId === nodeId || f.toNodeId === nodeId)
      )
    : [];
  const hasFlowEngine = (eng) =>
    activeEngine === eng || nodeActiveFlows.some((f) => String(f.engine || '').toLowerCase() === eng);
  const hasFlowModel = (mod) => {
    const clean = String(mod || '').trim().toLowerCase();
    if (!clean || clean.length < 3 || clean.startsWith(':')) return false;
    const base = clean.split('/').pop();
    const matchStr = (v) => {
      const s = String(v || '').toLowerCase();
      return Boolean(s && (s.includes(clean) || (base && base.length >= 4 && s.includes(base))));
    };
    return matchStr(activeModel) || nodeActiveFlows.some((f) => matchStr(f.model));
  };
  const hasGenericAiFlow = nodeActiveFlows.some((f) =>
    ['local-ai', 'react-coder', 'swarm-24x7', 'auto'].includes(String(f.engine || '').toLowerCase())
  );
  const getSig = (svcId) => {
    if (!channelSignals || typeof channelSignals.get !== 'function') return null;
    const rec = channelSignals.get(`${nodeId}::${svcId}`) || null;
    if (!rec) return null;
    if (rec.status !== 'ok' && rec.updatedAt && Date.now() - Date.parse(rec.updatedAt) > 15 * 60 * 1000) {
      return null;
    }
    return rec;
  };
  const quotaById = new Map((quotaGraph?.items || []).map((it) => [String(it.id || '').toLowerCase(), it]));

  // 1. Local AI (Ollama)
  const prefEngine = String(node.preferredLocalEngine || 'auto').toLowerCase();
  const loadedModels = Array.isArray(node.ollama?.loadedModels) ? node.ollama.loadedModels : [];
  const installedModels = Array.isArray(node.ollama?.models) ? node.ollama.models : [];
  const ollamaOn = Boolean(node.ollama?.available || loadedModels.length > 0 || installedModels.length > 0);
  const ollamaAvail = Boolean(node.ollama?.available);
  const strataOn = Boolean(node.strata?.available);
  const basaltOn = Boolean(node.basalt?.available);
  const magnitudeOn = Boolean(node.magnitude?.available);
  const unslothOn = Boolean(node.unsloth?.available);
  const detectedEngines = Array.isArray(node.detected_engines) ? node.detected_engines : [];
  const splashDet = detectedEngines.find((e) => e && String(e.type || '').toLowerCase() === 'splash' && (e.running || e.installed)) || null;
  const omlxDet = detectedEngines.find((e) => e && String(e.type || '').toLowerCase() === 'omlx' && (e.running || e.installed)) || null;
  const lmsDet = detectedEngines.find((e) => e && String(e.type || '').toLowerCase() === 'lmstudio' && (e.running || e.installed)) || null;
  const altLocalRunning = Boolean(
    strataOn || basaltOn || magnitudeOn || unslothOn
    || splashDet?.running || omlxDet?.running || lmsDet?.running
  );
  const strataStarting = Boolean(node.strata?.starting);
  const strataInstalled = Boolean(node.strata?.installed || prefEngine === 'strata');
  const preferStrataOnly = prefEngine === 'strata' && strataOn;
  const preferNonOllamaOnly = (prefEngine === 'strata' && strataOn) || (prefEngine === 'magnitude' && magnitudeOn) || (prefEngine === 'basalt' && basaltOn);
  const ollamaExpected = prefEngine === 'ollama' || (prefEngine === 'auto' && !altLocalRunning);
  const strataExpected = prefEngine === 'strata' || (prefEngine === 'auto' && !ollamaAvail && !basaltOn && !magnitudeOn && !hasFlowEngine('local-ai'));
  if (ollamaOn) {
    const runningModel = loadedModels[0]?.name || (hasFlowEngine('local-ai') ? activeModel : '');
    const defaultModel = runningModel || node.activeModel || installedModels[0]?.name || 'Ollama';
    const isRunningLocal = !preferNonOllamaOnly && (Boolean(hasFlowEngine('local-ai')) || loadedModels.length > 0);
    const recordedSig = getSig('local-ai');
    const signalHealth = (!ollamaAvail && ollamaExpected)
      ? {
          status: 'no-signal',
          error: recordedSig?.error || 'Ollama (:11434) chưa có tín hiệu phản hồi',
          hint: recordedSig?.hint || 'Kiểm tra/bật lại Ollama ở mục Điều khiển máy hoặc đổi sang Strata / API.'
        }
      : (ollamaExpected && recordedSig && recordedSig.status !== 'ok'
          ? recordedSig
          : { status: 'ok', error: '', hint: '' });
    const setupCompliance = prefEngine === 'ollama' && !ollamaAvail
      ? { ok: false, label: '⚠️ Lệch tiêu chí setup', detail: 'Bạn chọn ưu tiên Ollama nhưng cổng 11434 đang mất tín hiệu.' }
      : (prefEngine === 'strata' && isRunningLocal
          ? { ok: false, label: '⚠️ Lệch tiêu chí setup', detail: 'Bạn chọn ưu tiên Strata nhưng Ollama đang chiếm VRAM.' }
          : { ok: true, label: '✅ Đúng tiêu chí setup', detail: ollamaAvail ? `Local Ollama sẵn sàng${leadAi?.nodeId === nodeId && leadAi?.engine === 'local-ai' ? ' (Lead AI)' : ''}` : 'Ollama dự phòng (đang tắt)' });
    services.push({
      id: 'local-ai',
      kind: 'local',
      label: 'Local AI',
      icon: '🦙',
      detail: defaultModel,
      activeModel: runningModel || defaultModel,
      quota: { label: 'Local Unlimited', remainingPct: 100, unlimited: true },
      signalHealth,
      setupCompliance,
      status: isRunningLocal ? 'active' : (ollamaAvail ? 'configured' : 'stopped'),
      active: isRunningLocal,
      configured: true,
      verified: ollamaAvail
    });
  }

  // 1B. Strata AI (:11435)
  if (strataOn || strataStarting || strataInstalled) {
    const strataModels = Array.isArray(node.strata?.models) ? node.strata.models : [];
    const strataModel = node.strata?.activeModel || strataModels[0]?.name || strataModels[0]?.id || ':11435';
    const isRunningStrata = Boolean(
      strataOn && (hasFlowEngine('strata') || hasFlowEngine('strata-ai') || prefEngine === 'strata')
    );
    const strataStatus = strataOn ? (isRunningStrata ? 'active' : 'configured') : (strataStarting ? 'starting' : 'stopped');
    const strataDetail = strataOn
      ? (node.strata?.latencyMs ? `${strataModel} (${node.strata.latencyMs}ms)` : strataModel)
      : (strataStarting
          ? (node.strata?.statusDetail || 'Đang nạp model vào RAM/VRAM...')
          : (!strataExpected && (prefEngine === 'ollama' || ollamaAvail)
              ? 'Dự phòng (đang dùng Ollama)'
              : 'Đã dừng (bấm để bật lại)'));
    const recordedStrataSig = getSig('strata-ai') || getSig('strata');
    const strataSignal = (!strataOn && !strataStarting)
      ? (strataExpected
          ? {
              status: 'no-signal',
              error: recordedStrataSig?.error || 'Strata AI (:11435) chưa bật hoặc chưa có tín hiệu',
              hint: recordedStrataSig?.hint || 'Bấm "▶️ Bật Strata" để nạp model hoặc chuyển động cơ sang Ollama/API.'
            }
          : { status: 'ok', error: '', hint: '' })
      : (strataExpected && recordedStrataSig && recordedStrataSig.status !== 'ok'
          ? recordedStrataSig
          : { status: 'ok', error: '', hint: '' });
    const strataCompliance = (prefEngine === 'strata' && !strataOn && !strataStarting)
      ? { ok: false, label: '⚠️ Lệch tiêu chí setup', detail: 'Bạn đã chọn Strata làm động cơ chính nhưng cổng 11435 đang tắt.' }
      : { ok: true, label: '✅ Đúng tiêu chí setup', detail: strataOn ? `Strata :11435 (${strataModel})` : (strataStarting ? 'Đang nạp model...' : 'Sẵn sàng bật khi cần') };
    services.push({
      id: 'strata-ai',
      kind: 'local',
      label: 'Strata AI',
      icon: '⚡',
      detail: strataDetail,
      activeModel: strataModel,
      quota: { label: 'Local Unlimited', remainingPct: 100, unlimited: true },
      signalHealth: strataSignal,
      setupCompliance: strataCompliance,
      status: strataStatus,
      active: isRunningStrata,
      configured: true,
      verified: strataOn
    });
  }

  // 1C. Basalt (:10200?) & Magnitude (:10100) local engines
  for (const eng of [
    { id: 'magnitude-ai', key: 'magnitude', label: 'Magnitude AI', icon: '🧲', port: 10100 },
    { id: 'basalt-ai', key: 'basalt', label: 'Basalt AI', icon: '🪨', port: 0 }
  ]) {
    const st = node[eng.key] || {};
    const on = Boolean(st.available);
    const starting = Boolean(st.starting);
    const installed = Boolean(st.installed || prefEngine === eng.key);
    if (!(on || starting || installed)) continue;
    const modelName = st.activeModel || (Array.isArray(st.models) && (st.models[0]?.name || st.models[0]?.id || st.models[0])) || (eng.port ? `:${eng.port}` : eng.label);
    const running = Boolean(on && (hasFlowEngine(eng.key) || hasFlowEngine(eng.id)));
    const expected = prefEngine === eng.key;
    services.push({
      id: eng.id,
      kind: 'local',
      label: eng.label,
      icon: eng.icon,
      detail: on ? String(modelName) : (starting ? (st.statusDetail || 'Đang khởi động...') : 'Đã dừng (bấm để bật lại)'),
      activeModel: String(modelName),
      quota: { label: 'Local Unlimited', remainingPct: 100, unlimited: true },
      signalHealth: (!on && !starting && expected)
        ? { status: 'no-signal', error: `${eng.label} chưa bật hoặc chưa có tín hiệu`, hint: `Bật ${eng.label} ở mục Điều khiển máy.` }
        : { status: 'ok', error: '', hint: '' },
      setupCompliance: { ok: !(expected && !on && !starting), label: (expected && !on && !starting) ? '⚠️ Lệch tiêu chí setup' : '✅ Đúng tiêu chí setup', detail: on ? `${eng.label} đang chạy` : 'Sẵn sàng bật khi cần' },
      status: on ? (running ? 'active' : 'configured') : (starting ? 'starting' : 'stopped'),
      active: running,
      configured: true,
      verified: on
    });
  }

  // 1D. macOS/OpenAI Detected Engines (Splash, oMLX, LM Studio) & Unsloth MLX
  const detMeta = [
    { key: 'splash', id: 'splash-ai', label: 'Splash', icon: '🌊', det: splashDet },
    { key: 'omlx', id: 'omlx-ai', label: 'oMLX', icon: '🍏', det: omlxDet },
    { key: 'lmstudio', id: 'lmstudio-ai', label: 'LM Studio', icon: '🧪', det: lmsDet }
  ];
  let splashActiveModel = '';
  for (const item of detMeta) {
    const de = item.det;
    if (!de) continue;
    const isRun = Boolean(de.running);
    const activeMod = Array.isArray(de.active_models) && de.active_models.length > 0 ? String(de.active_models[0]) : '';
    const instMod = Array.isArray(de.installed_models) && de.installed_models.length > 0 ? String(de.installed_models[0]) : '';
    const modelTxt = activeMod || instMod || (de.port ? `:${de.port}` : item.label);
    const slots = Math.max(1, Number(de.max_concurrency) || 1);
    const activeSlots = Math.max(0, Number(de.active_requests ?? de.active_slots) || 0);
    const flowOn = hasFlowEngine(item.key)
      || hasFlowEngine(item.id)
      || hasFlowModel(activeMod)
      || hasFlowModel(instMod)
      || (item.key === 'splash' && isRun && !ollamaAvail && hasGenericAiFlow);
    const squattedBy = de.port_squatted_by ? String(de.port_squatted_by) : '';
    const rawStatus = String(de.status || '').toUpperCase();
    const trulyActive = Boolean(!squattedBy && isRun && (activeSlots > 0 || flowOn));
    const effStatus = squattedBy
      ? 'SQUATTED'
      : (trulyActive ? 'BUSY' : (rawStatus === 'STALE' ? 'STALE' : (isRun ? 'IDLE' : 'STOPPED')));
    const agentTag = (node.agentless || de.agentless) ? ' • Agentless' : '';
    if (item.key === 'splash' && isRun && activeMod) splashActiveModel = activeMod;
    services.push({
      id: item.id,
      kind: 'local',
      label: `${item.label} (${effStatus})`,
      icon: item.icon,
      detail: squattedBy
        ? `Chiếm cổng bởi ${squattedBy} (:${de.port || ''})`
        : `${modelTxt} • ${activeSlots}/${slots} slots${agentTag}`,
      activeModel: modelTxt,
      engineStatus: effStatus,
      agentless: Boolean(node.agentless || de.agentless),
      portSquattedBy: squattedBy || null,
      maxConcurrency: slots,
      quota: { label: 'Local Unlimited', remainingPct: 100, unlimited: true },
      signalHealth: squattedBy
        ? { status: 'no-signal', error: `Port :${de.port} bị ${squattedBy} chiếm`, hint: 'Đổi port hoặc dừng tiến trình xung đột.' }
        : (effStatus === 'STALE'
          ? { status: 'no-signal', error: 'Endpoint mất phản hồi (STALE)', hint: 'Kiểm tra Tailscale và engine từ xa.' }
          : { status: 'ok', error: '', hint: '' }),
      setupCompliance: {
        ok: !squattedBy && effStatus !== 'STALE',
        label: squattedBy ? '⚠️ Xung đột cổng' : (effStatus === 'STALE' ? '⚠️ STALE' : '✅ Đúng tiêu chí setup'),
        detail: squattedBy ? `Bị ${squattedBy} chiếm cổng` : `${item.label} ${effStatus} (${activeSlots}/${slots} slots)`
      },
      active_requests: activeSlots,
      status: squattedBy || effStatus === 'STALE' ? 'stopped' : (isRun ? (trulyActive ? 'active' : 'configured') : 'stopped'),
      active: trulyActive,
      configured: true,
      verified: Boolean(!squattedBy && isRun)
    });
  }
  if (unslothOn) {
    const uModel = String(node.unsloth?.activeModel || node.unsloth?.models?.[0]?.name || ':8888');
    if (!splashActiveModel || uModel !== splashActiveModel) {
      services.push({
        id: 'unsloth-ai',
        kind: 'local',
        label: 'Unsloth MLX',
        icon: '🦥',
        detail: uModel,
        activeModel: uModel,
        quota: { label: 'Local Unlimited', remainingPct: 100, unlimited: true },
        signalHealth: { status: 'ok', error: '', hint: '' },
        setupCompliance: { ok: true, label: '✅ Đúng tiêu chí setup', detail: `Unsloth (${uModel})` },
        status: hasFlowEngine('unsloth') ? 'active' : 'configured',
        active: Boolean(hasFlowEngine('unsloth')),
        configured: true,
        verified: true
      });
    }
  }

  // 2. Installed AI CLIs & Software Agents (Antigravity, Claude Code, OpenCode, Gemini, Codex, OpenClaw, Hermes)
  const cliAccounts = Array.isArray(aiPoolPublic?.cliAccounts) ? aiPoolPublic.cliAccounts : [];
  const nodeAssign = aiPoolPublic?.nodeAssignmentsMap?.[nodeId] || null;
  const leasedCli = String(nodeAssign?.effectiveCli || (nodeAssign?.dedicatedCli && nodeAssign.dedicatedCli !== 'auto' ? nodeAssign.dedicatedCli : '') || '').toLowerCase();
  const seenIds = new Set(['local-ai']);

  const agentsObj = node.agents && typeof node.agents === 'object' ? node.agents : {};
  const cliEntries = Object.values(agentsObj).filter((ag) => ag && ag.available);
  if (Array.isArray(node.clis)) {
    for (const cid of node.clis) {
      const cleanId = String(cid || '').trim().toLowerCase();
      if (cleanId && !cliEntries.some((x) => String(x.id || '').toLowerCase() === cleanId)) {
        cliEntries.push({ id: cleanId, available: true, version: 'installed' });
      }
    }
  }
  for (const ag of cliEntries) {
    if (!ag || !ag.available) continue;
    const cliId = String(ag.id || '').toLowerCase();
    if (!cliId || seenIds.has(cliId)) continue;
    seenIds.add(cliId);

    const meta = CLI_SERVICE_META[cliId] || { label: cliId.toUpperCase(), icon: '⚡' };
    const matchedAccs = cliAccounts.filter((a) => {
      if (!a || a.enabled === false) return false;
      if (String(a.engine || '').toLowerCase() === cliId) return true;
      return Boolean(a.platforms?.[cliId]);
    });
    const allCooldown = matchedAccs.length > 0 && matchedAccs.every((a) => Boolean(a.inCooldown));
    const hasVerifiedAcc = matchedAccs.some((a) => Boolean(a.hasSessionFiles || a.hasApiKey || a.autoSetupDone));
    const isActiveCli = Boolean(
      hasFlowEngine(cliId) ||
      (leasedCli && leasedCli === cliId && (hasFlowEngine('auto-rotate') || node.busy))
    );
    const status = isActiveCli ? 'active' : (allCooldown ? 'cooldown' : 'configured');
    const qInfo = quotaById.get(cliId) || null;
    const activeMatchedAcc = matchedAccs.find((a) => !a.inCooldown) || matchedAccs[0] || null;
    const recordedCliSig = getSig(cliId) || getSig('auto-rotate');
    const remPct = qInfo?.remainingPct !== undefined ? Number(qInfo.remainingPct) : (activeMatchedAcc?.remainingPct !== undefined ? Number(activeMatchedAcc.remainingPct) : (allCooldown ? 0 : 100));
    const cliSignal = (recordedCliSig && recordedCliSig.status !== 'ok')
      ? recordedCliSig
      : (allCooldown || qInfo?.status === 'exhausted'
          ? { status: 'no-signal', error: `${meta.label} đang hết quota hoặc cooldown`, hint: 'Đợi hết cooldown hoặc thêm/xoay vòng tài khoản Gmail khác trong API & Xoay vòng.' }
          : (cliAccounts.length > 0 && matchedAccs.length === 0 && !hasVerifiedAcc
              ? { status: 'degraded', error: `Chưa liên kết tài khoản đăng nhập cho ${meta.label}`, hint: 'Vào API & Xoay vòng → Tự động phân bổ tài khoản.' }
              : { status: 'ok', error: '', hint: '' }));
    const cliCompliance = (leasedCli && leasedCli === cliId)
      ? { ok: true, label: '✅ Đúng phân bổ tài khoản', detail: nodeAssign?.accountEmail ? `Tài khoản: ${nodeAssign.accountEmail}` : `CLI chuyên trách của máy` }
      : (cliAccounts.length > 0 && matchedAccs.length === 0
          ? { ok: false, label: '⚠️ Chưa gán tài khoản CLI', detail: `Máy có ${meta.label} nhưng chưa có tài khoản nào gắn cho ${cliId}.` }
          : { ok: true, label: '✅ Đúng tiêu chí setup', detail: activeMatchedAcc?.accountEmail ? `Tài khoản: ${activeMatchedAcc.accountEmail}` : 'Sẵn sàng gọi CLI' });

    services.push({
      id: cliId,
      kind: 'cli',
      label: meta.label,
      icon: meta.icon,
      detail: nodeAssign?.accountEmail && leasedCli === cliId
        ? `${nodeAssign.accountEmail}`
        : (ag.version && ag.version !== 'installed' ? ag.version : 'Đã cài sẵn'),
      activeModel: activeMatchedAcc?.model || ag.model || meta.label,
      quota: {
        label: qInfo ? `${Math.round(remPct)}% (${qInfo.status || 'ok'})` : `${Math.round(remPct)}%`,
        remainingPct: Math.max(0, Math.min(100, Math.round(remPct))),
        usedPct: qInfo?.usedPct ?? (100 - Math.round(remPct)),
        resetAt: qInfo?.resetAt || activeMatchedAcc?.cooldownUntil || null,
        accountEmail: (leasedCli === cliId ? nodeAssign?.accountEmail : '') || activeMatchedAcc?.email || activeMatchedAcc?.label || ''
      },
      signalHealth: cliSignal,
      setupCompliance: cliCompliance,
      status,
      active: isActiveCli,
      configured: true,
      verified: Boolean(ag.version || hasVerifiedAcc)
    });
  }

  // 3. External APIs configured on this node (or shared from Hub on Swarm Host)
  const rawApis = [];
  const seenApiIds = new Set();
  for (const p of (aiPoolPublic?.apiProviders || [])) {
    if (!p || p.enabled === false) continue;
    const assigned = String(p.assignedNodeId || '').trim();
    const appliesHere = assigned === nodeId || (isSwarmHost && (!assigned || p.shareWithMesh !== false));
    if (appliesHere && !seenApiIds.has(p.id)) {
      seenApiIds.add(p.id);
      rawApis.push(p);
    }
  }
  for (const p of (node.aiPoolSummary?.configuredApis || [])) {
    if (!p || p.enabled === false) continue;
    const assigned = String(p.assignedNodeId || '').trim();
    const appliesHere = !assigned || assigned === nodeId || p.shareWithMesh !== false;
    if (appliesHere && !seenApiIds.has(p.id)) {
      seenApiIds.add(p.id);
      rawApis.push(p);
    }
  }

  const groupedApis = new Map();
  for (const p of rawApis) {
    const provKey = String(p.provider || 'custom').toLowerCase();
    if (!groupedApis.has(provKey)) {
      groupedApis.set(provKey, {
        provider: provKey,
        items: []
      });
    }
    groupedApis.get(provKey).items.push(p);
  }
  const apiFlowActive = Boolean(
    hasFlowEngine('external-api') ||
    nodeActiveFlows.some((f) => f.actionType === 'api-call' && f.fromNodeId === nodeId)
  );
  for (const [provKey, grp] of groupedApis.entries()) {
    if (provKey === 'strata' && strataOn) continue;
    const meta = API_VENDOR_META[provKey] || { label: `${provKey.toUpperCase()} API`, icon: '☁️' };
    const readyItems = grp.items.filter((x) => !x.inCooldown);
    const allCd = grp.items.length > 0 && readyItems.length === 0;
    const anyVerified = grp.items.some((x) => Boolean(x.verified || (x.stats?.success || 0) > 0));
    const matchesActiveModel = apiFlowActive && grp.items.some((x) => {
      const m = String(x.model || '').toLowerCase();
      const n = String(x.name || '').toLowerCase();
      return (m && activeModel.includes(m)) || (n && activeModel.includes(n)) || activeModel.includes(provKey);
    });
    const isApiActive = matchesActiveModel || (apiFlowActive && groupedApis.size === 1);
    const modelPreview = readyItems[0]?.model || grp.items[0]?.model || '';
    const countTag = grp.items.length > 1 ? ` (${grp.items.length})` : '';
    const readyPct = grp.items.length > 0 ? Math.round((readyItems.length / grp.items.length) * 100) : 0;
    const firstErr = grp.items.find((x) => x.lastError)?.lastError || '';
    const recordedApiSig = getSig(`api:${provKey}`) || getSig('external-api');
    const missingKey = grp.items.every((x) => x.hasKey === false && x.provider !== 'custom' && x.provider !== 'strata');
    const apiSignal = (recordedApiSig && recordedApiSig.status !== 'ok')
      ? recordedApiSig
      : (missingKey
          ? { status: 'no-signal', error: `${meta.label} chưa nhập API Key`, hint: 'Vào API & Xoay vòng để nhập API Key hợp lệ.' }
          : (allCd
              ? { status: 'no-signal', error: firstErr || `${meta.label} đang hết quota / cooldown`, hint: 'Đợi hết cooldown hoặc thêm key dự phòng để xoay vòng.' }
              : { status: 'ok', error: '', hint: '' }));
    const apiCompliance = (missingKey || allCd)
      ? { ok: false, label: '⚠️ Kênh API đang gián đoạn', detail: apiSignal.error }
      : { ok: true, label: '✅ Đúng tiêu chí setup', detail: `${readyItems.length}/${grp.items.length} key sẵn sàng` };

    services.push({
      id: `api:${provKey}`,
      kind: 'api',
      label: `${meta.label}${countTag}`,
      icon: meta.icon,
      detail: modelPreview || `${readyItems.length}/${grp.items.length} key`,
      activeModel: modelPreview || meta.label,
      quota: {
        label: `${readyItems.length}/${grp.items.length} key (${readyPct}%)`,
        remainingPct: readyPct,
        todayRequests: grp.items.reduce((acc, x) => acc + Number(x.stats?.todayRequests || 0), 0)
      },
      signalHealth: apiSignal,
      setupCompliance: apiCompliance,
      status: isApiActive ? 'active' : (allCd ? 'cooldown' : 'configured'),
      active: isApiActive,
      configured: true,
      verified: anyVerified
    });
  }

  // 3B. Hub-shared External APIs available to non-Hub / member nodes (e.g., 3080 using Hub's shared Gemini API)
  if (!isSwarmHost && node.deviceType !== 'browser' && node.online !== false) {
    const sharedFromPool = (aiPoolPublic?.apiProviders || []).filter((p) => {
      if (!p || p.enabled === false || p.shareWithMesh === false) return false;
      if (p.hasKey === false && p.provider !== 'custom') return false;
      const assigned = String(p.assignedNodeId || '').trim();
      return !assigned || assigned !== nodeId;
    });
    const peerSharers = (Array.isArray(allNodes) ? allNodes : []).filter((pNode) => {
      if (!pNode || pNode.nodeId === nodeId || pNode.online === false) return false;
      const sCnt = Number(pNode.aiPoolSummary?.sharedApiCount || 0);
      const cfgApis = Array.isArray(pNode.aiPoolSummary?.configuredApis) ? pNode.aiPoolSummary.configuredApis : [];
      return sCnt > 0 || cfgApis.some((a) => a && a.enabled !== false && a.shareWithMesh !== false);
    });
    const hostNodeInCluster = (Array.isArray(allNodes) ? allNodes : []).find((x) => x && (cleanSwarmHostId ? x.nodeId === cleanSwarmHostId : x.isSelf));
    const hasOwnDirectApi = rawApis.length > 0;

    let hubLabel = '';
    let sharedItems = [];
    if (sharedFromPool.length > 0 && !hasOwnDirectApi) {
      hubLabel = hostNodeInCluster?.nodeName || 'Hub';
      sharedItems = sharedFromPool;
    } else if (peerSharers.length > 0) {
      const hubSharer = peerSharers.find((p) => cleanSwarmHostId ? p.nodeId === cleanSwarmHostId : !p.isSelf) || peerSharers[0];
      const peerApis = Array.isArray(hubSharer.aiPoolSummary?.configuredApis)
        ? hubSharer.aiPoolSummary.configuredApis.filter((a) => a && a.enabled !== false && a.shareWithMesh !== false)
        : [];
      if (!hasOwnDirectApi) {
        hubLabel = hubSharer.nodeName || hubSharer.nodeId || 'Hub';
        sharedItems = peerApis.length > 0
          ? peerApis
          : [{ provider: 'api', name: 'API Pool', model: `${hubSharer.aiPoolSummary?.sharedApiCount || 1} API`, inCooldown: false, verified: true }];
      }
    }

    if (sharedItems.length > 0) {
      const readyShared = sharedItems.filter((x) => !x.inCooldown);
      const allSharedCd = readyShared.length === 0;
      const anySharedVerified = sharedItems.some((x) => Boolean(x.verified || (x.stats?.success || 0) > 0));
      const previewItem = readyShared[0] || sharedItems[0];
      const provMeta = API_VENDOR_META[String(previewItem?.provider || '').toLowerCase()];
      const provTitle = provMeta?.label || previewItem?.name || 'External API';
      const provDetail = previewItem?.model ? `${provTitle} (${previewItem.model})` : provTitle;
      const sharedCount = Math.max(sharedItems.length, Number(peerSharers[0]?.aiPoolSummary?.sharedApiCount || 0));
      const isSharedFlowActive = Boolean(
        nodeActiveFlows.some((f) => f.actionType === 'api-call' && (f.fromNodeId === nodeId || f.toNodeId === nodeId))
      );

      const sharedPct = sharedItems.length > 0 ? Math.round((readyShared.length / sharedItems.length) * 100) : 0;
      services.push({
        id: 'api:hub-shared',
        kind: 'api-shared',
        label: 'API dùng chung từ Hub',
        icon: '☁️',
        detail: `${hubLabel}: ${provDetail}${sharedCount > 1 ? ` +${sharedCount - 1}` : ''}`,
        activeModel: previewItem?.model || provTitle,
        quota: { label: `${readyShared.length}/${sharedItems.length} key Hub (${sharedPct}%)`, remainingPct: sharedPct },
        signalHealth: allSharedCd
          ? { status: 'no-signal', error: 'API dùng chung từ Hub đang cooldown', hint: 'Kiểm tra quota API trên Hub.' }
          : { status: 'ok', error: '', hint: '' },
        setupCompliance: { ok: !allSharedCd, label: allSharedCd ? '⚠️ Hub API đang cooldown' : '✅ Đúng tiêu chí setup', detail: `Chia sẻ từ ${hubLabel}` },
        status: isSharedFlowActive ? 'active' : (allSharedCd ? 'cooldown' : 'configured'),
        active: isSharedFlowActive,
        configured: true,
        verified: anySharedVerified,
        sharedFromHub: true,
        hubNodeName: hubLabel,
        sharedCount
      });
    }
  }

  // 3C. Android Gemini Worker badge on online Android devices
  if ((node.platform === 'android' || node.deviceType === 'mobile') && node.online !== false) {
    const isAndroidGeminiActive = Boolean(
      hasFlowEngine('android-gemini') ||
      nodeActiveFlows.some((f) => f.actionType === 'android-gemini' && (f.fromNodeId === nodeId || f.toNodeId === nodeId))
    );
    services.push({
      id: 'android-gemini',
      kind: 'cli',
      label: 'Gemini Android',
      icon: '💎',
      detail: node.android?.geminiPackage || 'Android Gemini Worker',
      status: isAndroidGeminiActive ? 'active' : 'configured',
      active: isAndroidGeminiActive,
      configured: true,
      verified: Boolean(node.android?.geminiInstalled || node.online)
    });
  }

  // 4. Web AI Channels ("Bản Web": Gemini Web, AI Studio, ChatGPT Web, Claude Web...)
  const rawWeb = [];
  const seenWebIds = new Set();
  for (const w of (aiPoolPublic?.webAiChannels || [])) {
    if (!w || w.enabled === false) continue;
    const assigned = String(w.assignedNodeId || '').trim();
    const appliesHere = assigned === nodeId || (isSwarmHost && (!assigned || w.shareWithMesh !== false));
    if (appliesHere && !seenWebIds.has(w.id)) {
      seenWebIds.add(w.id);
      rawWeb.push(w);
    }
  }
  for (const w of (node.aiPoolSummary?.webAiChannels || [])) {
    if (!w || w.enabled === false) continue;
    const assigned = String(w.assignedNodeId || '').trim();
    const appliesHere = !assigned || assigned === nodeId;
    if (appliesHere && !seenWebIds.has(w.id)) {
      seenWebIds.add(w.id);
      rawWeb.push(w);
    }
  }
  const webFlowActive = Boolean(
    hasFlowEngine('web-ai') ||
    nodeActiveFlows.some((f) => f.actionType === 'web-ai')
  );
  for (const w of rawWeb) {
    const isThisWebActive = webFlowActive && (
      activeModel.includes(String(w.name || '').toLowerCase()) || rawWeb.length === 1
    );
    services.push({
      id: `web:${w.id}`,
      kind: 'web',
      label: w.name || 'Web AI',
      icon: w.icon || '🌐',
      detail: w.hasBridge ? 'Bridge API + Web' : (w.verified ? 'Đã kiểm tra Web' : 'Bản Web'),
      url: w.url || '',
      status: isThisWebActive ? 'active' : 'configured',
      active: isThisWebActive,
      configured: true,
      verified: Boolean(w.verified || w.hasBridge)
    });
  }

  // 5. Ecosystem Software (NOD AI, Unsloth Studio, OpenClaw, Hermes, Custom Agents)
  const ecoItems = isSelf && Array.isArray(ecosystemState?.builtins)
    ? ecosystemState.builtins
    : (Array.isArray(node.ecosystemSummary) ? node.ecosystemSummary : []);
  for (const b of ecoItems) {
    if (!b || (!b.installed && !b.running && !b.gatewayOnline)) continue;
    const bid = String(b.id || '').toLowerCase();
    if (!bid || seenIds.has(bid)) continue;
    seenIds.add(bid);
    const isRunningSw = isNodeOnline && Boolean(b.running || b.gatewayOnline || hasFlowEngine(`ecosystem:${bid}`));
    services.push({
      id: `sw:${bid}`,
      kind: 'software',
      label: b.name || bid,
      icon: b.icon || '🔌',
      detail: !isNodeOnline ? 'Máy tắt' : (isRunningSw ? 'Đang chạy' : (b.model || 'Đã cài sẵn')),
      status: !isNodeOnline ? 'offline' : (isRunningSw ? 'active' : 'configured'),
      active: isRunningSw,
      configured: true,
      verified: isNodeOnline
    });
  }

  if (!isNodeOnline) {
    for (const svc of services) {
      svc.active = false;
      if (svc.status === 'active' || svc.status === 'starting' || svc.status === 'configured') {
        svc.status = 'offline';
      }
      if (svc.detail === 'Đang chạy') svc.detail = 'Máy tắt';
    }
  }

  const kindRank = { local: 0, api: 1, 'api-shared': 1.5, cli: 2, web: 3, software: 4 };
  services.sort((a, b) => {
    if (a.active !== b.active) return Number(b.active) - Number(a.active);
    const ka = kindRank[a.kind] ?? 9;
    const kb = kindRank[b.kind] ?? 9;
    if (ka !== kb) return ka - kb;
    if (a.kind === 'local' && b.kind === 'local') {
      const lr = (id) => (id === 'strata-ai' ? 0 : 1);
      if (lr(a.id) !== lr(b.id)) return lr(a.id) - lr(b.id);
    }
    return String(a.label).localeCompare(String(b.label));
  });

  return services;
}

export function getPlatformIcon(platform, deviceType) {
  if (deviceType === 'cloud' || platform === 'cloud') return '☁️';
  if (deviceType === 'mobile' || platform === 'android') return '📱';
  if (platform === 'darwin') return '🍎';
  if (platform === 'linux') return '🐧';
  return '💻';
}

export function extractPromptPreview(payload, maxLen = 110) {
  let raw = '';
  if (typeof payload === 'string') {
    raw = payload;
  } else if (payload && typeof payload === 'object') {
    const pickContent = (c) => {
      if (typeof c === 'string') return c;
      if (Array.isArray(c)) {
        return c
          .map((part) => (typeof part === 'string' ? part : (part?.type === 'text' ? part.text : '')))
          .filter(Boolean)
          .join(' ');
      }
      return '';
    };
    if (Array.isArray(payload.messages) && payload.messages.length > 0) {
      for (let i = payload.messages.length - 1; i >= 0; i -= 1) {
        const m = payload.messages[i];
        if (m && m.role === 'user') {
          const txt = pickContent(m.content);
          if (txt.trim()) {
            raw = txt;
            break;
          }
        }
      }
      if (!raw) {
        const last = payload.messages[payload.messages.length - 1];
        raw = pickContent(last?.content);
      }
    }
    if (!raw && typeof payload.prompt === 'string') raw = payload.prompt;
    if (!raw && typeof payload.input === 'string') raw = payload.input;
  }
  const cleaned = String(raw || '')
    .replace(/\b(?:sk-[a-zA-Z0-9_-]{12,}|AIza[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9]{16,})\b/g, '[REDACTED]')
    .replace(/\bBearer\s+[a-zA-Z0-9._-]{12,}/gi, 'Bearer [REDACTED]')
    .replace(/\s+/g, ' ')
    .replace(/^[#>*`\s-]+/, '')
    .trim();
  if (!cleaned) return '';
  const limit = Math.max(20, Number(maxLen) || 110);
  return cleaned.length > limit ? `${cleaned.slice(0, limit - 1).trimEnd()}…` : cleaned;
}

export const VALID_FLOW_SOURCE_TYPES = Object.freeze(['daily_task', 'chat_ai', 'evolution', 'probe']);

export function inferFlowSourceType({ sourceType = '', source = '', actionType = '', actionLabel = '', detail = '' } = {}) {
  const explicit = String(sourceType || '').trim().toLowerCase();
  if (VALID_FLOW_SOURCE_TYPES.includes(explicit)) return explicit;
  const hay = `${source} ${actionType} ${actionLabel} ${detail}`.toLowerCase();
  if (source === 'daily_task' || /daily[\s_-]*task|project_self_heal/.test(hay)) return 'daily_task';
  if (source === 'evolution' || /overnight|self[-_\s]?evolv|self[-_\s]?heal|tiến\s*hóa|evolver/.test(hay)) return 'evolution';
  if (source === 'probe' || /probe|kiểm\s*tra\s*kênh|model-catalog|refresh_model_catalog/.test(hay)) return 'probe';
  return 'chat_ai';
}

export class ActivityMatrix {
  constructor() {
    this.flows = []; // newest first, max 40
    this.nodeLastActivity = new Map(); // nodeId -> { actionType, icon, actionLabel, engine, model, detail, status, updatedAt, targetNodeName }
    this.channelSignals = new Map(); // `${nodeId}::${serviceId}` -> { status, error, hint, model, engine, updatedAt }
    // Số liệu request theo nguồn gọi vào cụm: world (API công khai), alliance (liên minh), friend-group (nhóm bạn)
    this.sourceStats = new Map();
    this.nodeSpeedStats = new Map(); // nodeId -> { last: number|null, samples: number[], avg: number|null, updatedAt }
    this._flowCleanups = new Map();
  }

  recordNodeTokPerSec(nodeId = '', tokPerSec = null) {
    const id = String(nodeId || '').trim();
    const val = Number(tokPerSec);
    if (!id || !Number.isFinite(val) || val <= 0) return null;
    const clean = Number(val.toFixed(1));
    const prev = this.nodeSpeedStats.get(id) || { last: null, samples: [], avg: null, updatedAt: null };
    const samples = [...prev.samples, clean].slice(-12);
    const avg = Number((samples.reduce((s, x) => s + x, 0) / samples.length).toFixed(1));
    const next = { last: clean, samples, avg, updatedAt: new Date().toISOString() };
    this.nodeSpeedStats.set(id, next);
    return next;
  }

  getNodeSpeedStats(nodeId = '') {
    const st = this.nodeSpeedStats.get(String(nodeId || '').trim());
    return st ? { last: st.last, avg: st.avg, updatedAt: st.updatedAt } : { last: null, avg: null, updatedAt: null };
  }

  noteRequestSource(source = '', { peerName = '', model = '', detail = '', running = false } = {}) {
    const key = String(source || '').trim().toLowerCase();
    if (!key) return null;
    const prev = this.sourceStats.get(key) || {
      source: key,
      count: 0,
      running: 0,
      lastAt: null,
      lastPeer: '',
      lastModel: '',
      lastDetail: ''
    };
    const next = {
      ...prev,
      count: prev.count + 1,
      running: Math.max(0, Number(prev.running || 0) + (running ? 1 : 0)),
      lastAt: new Date().toISOString(),
      lastPeer: String(peerName || prev.lastPeer || '').slice(0, 120),
      lastModel: String(model || prev.lastModel || '').slice(0, 120),
      lastDetail: String(detail || prev.lastDetail || '').slice(0, 180)
    };
    this.sourceStats.set(key, next);
    return next;
  }

  releaseRequestSource(source = '') {
    const key = String(source || '').trim().toLowerCase();
    const prev = this.sourceStats.get(key);
    if (!prev) return null;
    prev.running = Math.max(0, Number(prev.running || 0) - 1);
    return prev;
  }

  getSourceStats() {
    const out = {};
    for (const [key, val] of this.sourceStats.entries()) out[key] = { ...val };
    return out;
  }

  recordChannelSignal(nodeId = '', serviceId = '', { status = 'ok', error = '', hint = '', model = '', engine = '' } = {}) {
    const cleanNode = String(nodeId || '').trim();
    const cleanSvc = String(serviceId || '').trim().toLowerCase();
    if (!cleanNode || !cleanSvc) return null;
    const key = `${cleanNode}::${cleanSvc}`;
    const entry = {
      nodeId: cleanNode,
      serviceId: cleanSvc,
      status: status === 'ok' ? 'ok' : (status === 'degraded' ? 'degraded' : 'no-signal'),
      error: status === 'ok' ? '' : String(error || '').trim().slice(0, 240),
      hint: status === 'ok' ? '' : String(hint || '').trim().slice(0, 240),
      model: String(model || '').trim().slice(0, 100),
      engine: String(engine || '').trim().slice(0, 48),
      updatedAt: new Date().toISOString()
    };
    this.channelSignals.set(key, entry);
    return entry;
  }

  getChannelSignal(nodeId = '', serviceId = '') {
    const rec = this.channelSignals.get(`${String(nodeId || '').trim()}::${String(serviceId || '').trim().toLowerCase()}`) || null;
    if (!rec) return null;
    if (rec.status !== 'ok' && rec.updatedAt && Date.now() - Date.parse(rec.updatedAt) > 15 * 60 * 1000) {
      return null;
    }
    return rec;
  }

  reapStaleFlows(maxAgeMs = 4 * 60 * 1000) {
    const limit = Math.max(1000, Number(maxAgeMs) || 4 * 60 * 1000);
    const now = Date.now();
    let reaped = 0;
    for (const f of this.flows) {
      if (!f || f.status !== 'running') continue;
      const startedMs = Date.parse(f.startedAt || '');
      if (Number.isFinite(startedMs) && (now - startedMs) > limit) {
        this.endFlow(f.id, {
          status: 'error',
          detail: '⏱️ Tự động ngắt luồng treo quá giới hạn thời gian'
        });
        reaped += 1;
      }
    }
    return reaped;
  }

  _clearFlowCleanup(flowId) {
    const handle = this._flowCleanups?.get(flowId);
    if (!handle) return;
    if (handle.timer) clearTimeout(handle.timer);
    if (handle.signal && handle.onAbort) {
      try { handle.signal.removeEventListener('abort', handle.onAbort); } catch {}
    }
    this._flowCleanups.delete(flowId);
  }

  beginFlow({
    fromNodeId = '',
    fromNodeName = '',
    toNodeId = '',
    toNodeName = '',
    actionType = 'ai-work',
    actionLabel = '',
    icon = '',
    engine = '',
    model = '',
    detail = '',
    source = '',
    sourceType = '',
    taskLabel = '',
    timeoutMs = 0,
    signal = null
  } = {}) {
    const meta = ACTION_META[actionType] || ACTION_META['ai-work'];
    const cleanSource = String(source || '').trim().toLowerCase();
    const resolvedSourceType = inferFlowSourceType({ sourceType, source: cleanSource, actionType, actionLabel, detail });
    const resolvedTaskLabel = String(taskLabel || actionLabel || meta.label).trim().slice(0, 80);
    const engLow = String(engine || '').trim().toLowerCase();
    const engineIcon = engLow === 'magnitude' || engLow === 'magnitude-ai'
      ? '🧲'
      : engLow === 'strata' || engLow === 'strata-ai'
      ? '⚡'
      : engLow === 'basalt' || engLow === 'basalt-ai'
      ? '🪨'
      : '';
    const id = `flow-${crypto.randomBytes(4).toString('hex')}`;
    const now = new Date().toISOString();
    const entry = {
      id,
      fromNodeId: fromNodeId || '',
      fromNodeName: fromNodeName || fromNodeId || 'Hub',
      toNodeId: toNodeId || fromNodeId || '',
      toNodeName: toNodeName || fromNodeName || toNodeId || 'Hub',
      actionType,
      actionLabel: actionLabel || meta.label,
      icon: icon || engineIcon || meta.icon,
      color: meta.color,
      engine: engine || '',
      model: model || '',
      source: cleanSource,
      sourceType: resolvedSourceType,
      taskLabel: resolvedTaskLabel,
      detail: String(detail || '').slice(0, 220),
      tok_per_sec: null,
      status: 'running', // running | done | error | cancelled
      startedAt: now,
      finishedAt: null,
      durationMs: 0
    };

    if (cleanSource) this.noteRequestSource(cleanSource, { peerName: fromNodeName, model, detail, running: true });

    this.flows.unshift(entry);
    if (this.flows.length > 40) this.flows = this.flows.slice(0, 40);

    this._touchNode(entry.fromNodeId, entry, 'source');
    if (entry.toNodeId && entry.toNodeId !== entry.fromNodeId) {
      this._touchNode(entry.toNodeId, entry, 'target');
    }

    if (signal?.aborted) {
      this.endFlow(id, { status: 'cancelled', detail: '⏹️ Luồng đã hủy / abort' });
      return id;
    }

    let timer = null;
    let onAbort = null;
    if (signal && typeof signal.addEventListener === 'function') {
      onAbort = () => {
        this.endFlow(id, { status: 'cancelled', detail: '⏹️ Luồng đã hủy / abort' });
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const ms = Math.max(0, Number(timeoutMs) || 0);
    if (ms > 0) {
      timer = setTimeout(() => {
        this.endFlow(id, { status: 'error', detail: `⏱️ Tự dọn zombie sau timeout ${Math.round(ms / 1000)}s` });
      }, ms);
      if (typeof timer.unref === 'function') timer.unref();
    }
    if (timer || onAbort) {
      this._flowCleanups.set(id, { timer, signal, onAbort });
    }
    return id;
  }

  updateFlow(flowId, patch = {}) {
    const f = this.flows.find((x) => x.id === flowId);
    if (!f) return;
    f.updatedAt = new Date().toISOString();
    if (patch.engine) f.engine = patch.engine;
    if (patch.model) f.model = patch.model;
    if (patch.detail) f.detail = String(patch.detail).slice(0, 180);
    if (patch.actionLabel) f.actionLabel = patch.actionLabel;
    if (patch.sourceType) f.sourceType = inferFlowSourceType({ sourceType: patch.sourceType, source: f.source, actionType: f.actionType, actionLabel: f.actionLabel, detail: f.detail });
    if (patch.taskLabel) f.taskLabel = String(patch.taskLabel).trim().slice(0, 80);
    if (patch.toNodeId) f.toNodeId = patch.toNodeId;
    if (patch.toNodeName) f.toNodeName = patch.toNodeName;
    if (patch.tok_per_sec !== undefined) {
      const tps = Number(patch.tok_per_sec);
      if (Number.isFinite(tps) && tps > 0) {
        f.tok_per_sec = Number(tps.toFixed(1));
        this.recordNodeTokPerSec(f.toNodeId || f.fromNodeId, f.tok_per_sec);
      }
    }
    this._touchNode(f.fromNodeId, f, 'source');
    if (f.toNodeId && f.toNodeId !== f.fromNodeId) {
      this._touchNode(f.toNodeId, f, 'target');
    }
  }

  endFlow(flowId, { status = 'done', detail = '', engine = '', model = '', tok_per_sec = undefined } = {}) {
    if (!flowId) return;
    this._clearFlowCleanup(flowId);
    const f = this.flows.find((x) => x.id === flowId);
    if (!f || f.status !== 'running') return;
    f.status = status;
    if (f.source) this.releaseRequestSource(f.source);
    f.finishedAt = new Date().toISOString();
    f.durationMs = Math.max(0, Date.now() - new Date(f.startedAt).getTime());
    if (detail) f.detail = String(detail).slice(0, 180);
    if (engine) f.engine = engine;
    if (model) f.model = model;
    if (tok_per_sec !== undefined) {
      const tps = Number(tok_per_sec);
      if (Number.isFinite(tps) && tps > 0) {
        f.tok_per_sec = Number(tps.toFixed(1));
        this.recordNodeTokPerSec(f.toNodeId || f.fromNodeId, f.tok_per_sec);
      }
    }
    this._touchNode(f.fromNodeId, f, 'source');
    if (f.toNodeId && f.toNodeId !== f.fromNodeId) {
      this._touchNode(f.toNodeId, f, 'target');
    }
  }

  async withFlow(params, fn) {
    const flowId = this.beginFlow(params);
    try {
      const result = await fn(flowId);
      this.endFlow(flowId, { status: 'done' });
      return result;
    } catch (err) {
      this.endFlow(flowId, { status: 'error', detail: err?.message || String(err) });
      throw err;
    } finally {
      this.endFlow(flowId, { status: 'done' });
    }
  }

  recordInstant(params) {
    const id = this.beginFlow(params);
    this.endFlow(id, { status: params.status || 'done', detail: params.detail || '' });
    return id;
  }

  clearHistory() {
    this.flows = this.flows.filter((f) => f.status === 'running');
    for (const [k, v] of this.nodeLastActivity.entries()) {
      if (v.status !== 'running') this.nodeLastActivity.delete(k);
    }
  }

  clearNodeRecentActivity(nodeId = '') {
    const target = String(nodeId || '').trim();
    if (!target) return;
    const prev = this.nodeLastActivity.get(target);
    if (prev && prev.status !== 'running') {
      this.nodeLastActivity.delete(target);
    }
  }

  /**
   * Ends all currently running flows associated with a given node ID (or all nodes if empty).
   * @param {string} nodeId
   * @param {{ status?: string, detail?: string }} options
   * @returns {string[]}
   */
  endFlowsForNode(nodeId = '', { status = 'cancelled', detail = '⏹️ Đã dừng khẩn cấp theo yêu cầu' } = {}) {
    const target = String(nodeId || '').trim();
    const endedIds = [];
    for (const f of this.flows) {
      if (!f || f.status !== 'running') continue;
      if (target && f.fromNodeId !== target && f.toNodeId !== target) continue;
      this.endFlow(f.id, { status, detail });
      endedIds.push(f.id);
    }
    return endedIds;
  }

  cancelFlowsForNode(nodeId = '', reason = 'offline') {
    if (!nodeId) return [];
    return this.endFlowsForNode(nodeId, {
      status: 'error',
      detail: `Máy ngắt kết nối (${reason})`
    });
  }

  _touchNode(nodeId, flow, role) {
    if (!nodeId) return;
    this.nodeLastActivity.set(nodeId, {
      flowId: flow.id,
      role,
      actionType: flow.actionType,
      icon: flow.icon,
      actionLabel: flow.actionLabel,
      color: flow.color,
      engine: flow.engine,
      model: flow.model,
      detail: flow.detail,
      peerName: role === 'source' ? flow.toNodeName : flow.fromNodeName,
      status: flow.status,
      updatedAt: new Date().toISOString()
    });
  }

  getSnapshot(linkedNodes = [], aiPoolPublic = null, extras = null) {
    this.reapStaleFlows();
    const now = Date.now();
    const runningFlows = this.flows.filter((f) => f.status === 'running');
    const activeByNode = new Map();
    for (const f of runningFlows) {
      if (f.fromNodeId && !activeByNode.has(f.fromNodeId)) activeByNode.set(f.fromNodeId, f);
      if (f.toNodeId && !activeByNode.has(f.toNodeId)) activeByNode.set(f.toNodeId, f);
    }

    const matrixNodes = (linkedNodes || []).map((n) => {
      const nodeOnline = n.online !== false;
      const running = nodeOnline ? (activeByNode.get(n.nodeId) || null) : null;
      const recent = nodeOnline ? (this.nodeLastActivity.get(n.nodeId) || null) : null;
      const isRecentFresh = recent && now - new Date(recent.updatedAt).getTime() < 90000;
      const current = running || (isRecentFresh ? recent : null);

      const loadedModels = Array.isArray(n.ollama?.loadedModels)
        ? n.ollama.loadedModels.map((m) => ({ name: m.name, vramGb: Number(m.vramGb || 0) }))
        : [];
      const installedModels = Array.isArray(n.ollama?.models)
        ? n.ollama.models.map((m) => m.name)
        : [];
      const defaultModel =
        loadedModels[0]?.name ||
        n.activeModel ||
        installedModels[0] ||
        (n.platform === 'android' ? 'Android Agent (Rust)' : '');
      const clis = Array.from(new Set([
        ...Object.values(n.agents || {}).filter((a) => a && a.available).map((a) => String(a.id || '').toLowerCase()),
        ...(Array.isArray(n.clis) ? n.clis.map((c) => String(c || '').toLowerCase()) : [])
      ].filter(Boolean)));
      const aiServices = buildNodeAiServices(n, {
        aiPoolPublic,
        ecosystemState: extras?.ecosystemState || null,
        runningFlow: running,
        recentActivity: current,
        activeFlows: runningFlows,
        allNodes: linkedNodes,
        quotaGraph: extras?.quotaGraph || null,
        leadAi: extras?.leadAi || null,
        channelSignals: this.channelSignals,
        swarmHostNodeId: extras?.swarmHostNodeId || ''
      });

      const cliQuotas = aiServices.filter((s) => s.kind === 'cli' && s.quota).map((s) => s.quota.remainingPct);
      const avgQuotaPct = cliQuotas.length > 0 ? Math.round(cliQuotas.reduce((a, b) => a + b, 0) / cliQuotas.length) : 100;
      const failingServices = aiServices.filter((s) => s.signalHealth && s.signalHealth.status !== 'ok');
      const nonCompliantServices = aiServices.filter((s) => s.setupCompliance && s.setupCompliance.ok === false);
      const nodeSignalHealth = !n.online
        ? { status: 'offline', error: 'Máy đang tắt (Offline)', hint: 'Bật máy hoặc dùng Wake-on-LAN khi cần sử dụng.' }
        : (failingServices.some((s) => s.signalHealth.status === 'no-signal')
            ? {
                status: 'no-signal',
                error: failingServices.map((s) => `${s.label}: ${s.signalHealth.error}`).slice(0, 2).join(' | '),
                hint: failingServices[0]?.signalHealth?.hint || 'Kiểm tra cấu hình kênh trong Live Topology.'
              }
            : (failingServices.length > 0
                ? { status: 'degraded', error: failingServices[0].signalHealth.error, hint: failingServices[0].signalHealth.hint }
                : { status: 'ok', error: '', hint: '' }));
      const nodeCompliance = nonCompliantServices.length > 0
        ? { ok: false, label: `⚠️ ${nonCompliantServices.length} mục lệch tiêu chí`, detail: nonCompliantServices.map((s) => `${s.label}: ${s.setupCompliance.detail}`).slice(0, 2).join(' | ') }
        : { ok: true, label: '✅ Đúng tiêu chí setup', detail: `Động cơ: ${n.preferredLocalEngine || 'auto'}` };

      const prefLow = String(n.preferredLocalEngine || 'auto').toLowerCase();
      const magOn = Boolean(n.magnitude?.available);
      const basOn = Boolean(n.basalt?.available);
      const strOn = Boolean(n.strata?.available);
      const detList = Array.isArray(n.detected_engines) ? n.detected_engines : [];
      const splashDet = detList.find((e) => e && String(e.type || '').toLowerCase() === 'splash');
      const omlxDet = detList.find((e) => e && String(e.type || '').toLowerCase() === 'omlx');
      const lmsDet = detList.find((e) => e && String(e.type || '').toLowerCase() === 'lmstudio');
      const splashModels = Array.from(new Set([
        ...(Array.isArray(splashDet?.active_models) ? splashDet.active_models : []),
        ...(Array.isArray(splashDet?.models) ? splashDet.models : []),
        ...(Array.isArray(n.splashModels) ? n.splashModels : []),
        ...(Array.isArray(n.splash?.models) ? n.splash.models.map((m) => m.name || m.id || m) : [])
      ].filter(Boolean)));
      const omlxModels = Array.from(new Set([
        ...(Array.isArray(omlxDet?.active_models) ? omlxDet.active_models : []),
        ...(Array.isArray(omlxDet?.models) ? omlxDet.models : []),
        ...(Array.isArray(n.omlxModels) ? n.omlxModels : []),
        ...(Array.isArray(n.omlx?.models) ? n.omlx.models.map((m) => m.name || m.id || m) : [])
      ].filter(Boolean)));
      const lmsModels = Array.from(new Set([
        ...(Array.isArray(lmsDet?.active_models) ? lmsDet.active_models : []),
        ...(Array.isArray(lmsDet?.models) ? lmsDet.models : []),
        ...(Array.isArray(n.lmstudioModels) ? n.lmstudioModels : [])
      ].filter(Boolean)));
      const splashOn = Boolean(splashDet?.running || n.splashAvailable || n.splash?.available || splashModels.length > 0);
      const omlxOn = Boolean(omlxDet?.running || n.omlxAvailable || n.omlx?.available || omlxModels.length > 0);
      const lmsOn = Boolean(lmsDet?.running || n.lmstudioAvailable || lmsModels.length > 0);
      const splashModel = splashModels[0] || splashDet?.active_models?.[0] || 'Splash MLX';
      const omlxModel = omlxModels[0] || omlxDet?.active_models?.[0] || 'oMLX';
      const lmsModel = lmsModels[0] || lmsDet?.active_models?.[0] || 'LM Studio';
      const magModel = n.magnitude?.activeModel || n.magnitude?.models?.[0]?.name || n.magnitude?.models?.[0]?.id || 'Magnitude AI';
      const basModel = n.basalt?.activeModel || n.basalt?.models?.[0]?.name || n.basalt?.models?.[0]?.id || 'Basalt AI';
      const strModel = n.strata?.activeModel || n.strata?.models?.[0]?.name || n.strata?.models?.[0]?.id || 'Strata AI';
      const activeLocalEng =
        (prefLow === 'splash' && splashOn) ? { eng: 'splash', icon: '🍎', model: splashModel, label: `Splash MLX sẵn sàng: ${splashModel}`, color: 'cyan' }
        : (prefLow === 'omlx' && omlxOn) ? { eng: 'omlx', icon: '🍎', model: omlxModel, label: `oMLX sẵn sàng: ${omlxModel}`, color: 'cyan' }
        : (prefLow === 'magnitude' && magOn) ? { eng: 'magnitude', icon: '🧲', model: magModel, label: `Magnitude AI sẵn sàng: ${magModel}`, color: 'cyan' }
        : (prefLow === 'strata' && strOn) ? { eng: 'strata', icon: '⚡', model: strModel, label: `Strata AI sẵn sàng: ${strModel}`, color: 'cyan' }
        : (prefLow === 'basalt' && basOn) ? { eng: 'basalt', icon: '🪨', model: basModel, label: `Basalt AI sẵn sàng: ${basModel}`, color: 'cyan' }
        : splashOn ? { eng: 'splash', icon: '🍎', model: splashModel, label: `Splash MLX sẵn sàng: ${splashModel}`, color: 'cyan' }
        : omlxOn ? { eng: 'omlx', icon: '🍎', model: omlxModel, label: `oMLX sẵn sàng: ${omlxModel}`, color: 'cyan' }
        : (!n.ollama?.available && lmsOn) ? { eng: 'lmstudio', icon: '🧩', model: lmsModel, label: `LM Studio sẵn sàng: ${lmsModel}`, color: 'cyan' }
        : (!n.ollama?.available && magOn) ? { eng: 'magnitude', icon: '🧲', model: magModel, label: `Magnitude AI sẵn sàng: ${magModel}`, color: 'cyan' }
        : (!n.ollama?.available && strOn) ? { eng: 'strata', icon: '⚡', model: strModel, label: `Strata AI sẵn sàng: ${strModel}`, color: 'cyan' }
        : (!n.ollama?.available && basOn) ? { eng: 'basalt', icon: '🪨', model: basModel, label: `Basalt AI sẵn sàng: ${basModel}`, color: 'cyan' }
        : null;

      const workMap = extras?.activeWorkByNode;
      const workBucket = workMap instanceof Map ? workMap.get(n.nodeId) : null;
      const workTasks = workBucket instanceof Map
        ? Array.from(workBucket.values())
        : (Array.isArray(workBucket) ? workBucket : []);
      const activeWorkCount = workBucket instanceof Map
        ? workBucket.size
        : (typeof workBucket === 'number' ? workBucket : (Number(n.active_work?.count) || workTasks.length || 0));
      const hasActiveWork = nodeOnline && activeWorkCount > 0;
      const isNodeRunning = Boolean(nodeOnline && (running || hasActiveWork));
      const activeWorkObj = { count: activeWorkCount, busy: hasActiveWork, tasks: workTasks };
      const isOrchestratorBrain = Boolean(extras?.orchestratorBrainNodeId && n.nodeId === extras.orchestratorBrainNodeId);

      return {
        nodeId: n.nodeId,
        nodeName: n.nodeName,
        isSelf: Boolean(n.isSelf),
        online: Boolean(n.online),
        platform: n.platform,
        deviceType: n.deviceType || (n.platform === 'android' ? 'mobile' : 'desktop'),
        icon: getPlatformIcon(n.platform, n.deviceType),
        gpu: n.gpu?.name || 'CPU',
        vramGb: n.gpu?.vramGb || 0,
        ramGb: n.ram?.totalGb || 0,
        slot: extras?.nodeToSlot?.[n.nodeId] || (n.isSelf ? 1 : null),
        swarmIds: Array.isArray(n.swarmIds) ? n.swarmIds : [],
        ollamaAvailable: Boolean(n.ollama?.available),
        strataAvailable: strOn,
        magnitudeAvailable: magOn,
        basaltAvailable: basOn,
        splashAvailable: splashOn,
        splashActive: splashOn,
        splashModels,
        omlxAvailable: omlxOn,
        omlxActive: omlxOn,
        omlxModels,
        lmstudioAvailable: lmsOn,
        lmstudioModels: lmsModels,
        preferredLocalEngine: n.preferredLocalEngine || 'auto',
        strataModels: Array.isArray(n.strata?.models) ? n.strata.models.map((m) => m.name || m.id || m) : [],
        magnitudeModels: Array.isArray(n.magnitude?.models) ? n.magnitude.models.map((m) => m.name || m.id || m) : [],
        basaltModels: Array.isArray(n.basalt?.models) ? n.basalt.models.map((m) => m.name || m.id || m) : [],
        loadedModels,
        installedModels,
        clis,
        aiServices,
        quotaSummary: { avgRemainingPct: avgQuotaPct, label: `${avgQuotaPct}%` },
        signalHealth: nodeSignalHealth,
        setupCompliance: nodeCompliance,
        active_work: activeWorkObj,
        isOrchestratorBrain,
        activeModel: running?.model || workTasks[0]?.model || (loadedModels[0]?.name || (activeLocalEng ? activeLocalEng.model : (n.activeModel || current?.model || defaultModel || (clis[0] ? `CLI: ${clis[0]}` : 'Sẵn sàng')))),
        activeEngine: current?.engine || (activeLocalEng ? activeLocalEng.eng : (n.ollama?.available ? 'local-ai' : (clis[0] || (n.platform === 'android' ? 'android-agent' : 'idle')))),
        state: !n.online ? 'offline' : (isNodeRunning ? 'running' : (current?.status === 'error' ? 'error' : (current ? 'recent' : 'idle'))),
        actionIcon: current?.icon || (hasActiveWork ? '⚡' : (activeLocalEng ? activeLocalEng.icon : (loadedModels.length > 0 ? '🦙' : (n.online ? '💤' : '🔌')))),
        actionLabel: current?.actionLabel || (hasActiveWork ? `⚡ Đang xử lý ${activeWorkCount} tác vụ AI` : (activeLocalEng ? activeLocalEng.label : (loadedModels.length > 0 ? `Local LLM chạy: ${loadedModels[0].name}` : (n.online ? 'Đang rảnh — Chờ lệnh' : 'Đang offline')))),
        actionColor: current?.color || (hasActiveWork ? 'indigo' : (activeLocalEng ? activeLocalEng.color : (loadedModels.length > 0 ? 'cyan' : 'idle'))),
        detail: current?.detail || '',
        peerName: current?.peerName || '',
        tok_per_sec: running?.tok_per_sec ?? (this.getNodeSpeedStats(n.nodeId).last),
        avg_tok_per_sec: this.getNodeSpeedStats(n.nodeId).avg,
        busy: Boolean(n.busy || isNodeRunning),
        updatedAt: current?.updatedAt || (hasActiveWork ? new Date(now).toISOString() : null)
      };
    });

    // Include virtual Cloud External API Pool node whenever External APIs are configured or recently called!
    const cloudRunning = activeByNode.get('__external_api__') || null;
    const cloudRecent = this.nodeLastActivity.get('__external_api__') || null;
    const hasCloudApis = (aiPoolPublic?.activeApiCount || 0) > 0 || (aiPoolPublic?.apiProviders?.length || 0) > 0;
    if (hasCloudApis || cloudRunning || cloudRecent) {
      const cur = cloudRunning || (cloudRecent && now - new Date(cloudRecent.updatedAt).getTime() < 120000 ? cloudRecent : null);
      const topProv = (aiPoolPublic?.apiProviders || []).find((p) => p.enabled);
      matrixNodes.push({
        nodeId: '__external_api__',
        nodeName: 'External API Cloud',
        isSelf: false,
        online: hasCloudApis,
        platform: 'cloud',
        deviceType: 'cloud',
        icon: '☁️',
        gpu: 'Cloud API',
        vramGb: 0,
        ramGb: 0,
        clis: (aiPoolPublic?.apiProviders || []).filter((p) => p.enabled).map((p) => p.provider).slice(0, 4),
        activeModel: cur?.model || (topProv ? `${topProv.name} (${topProv.model})` : 'API Pool'),
        activeEngine: cur?.engine || 'external-api',
        state: cloudRunning ? 'running' : (cur?.status === 'error' ? 'error' : (cur ? 'recent' : 'idle')),
        actionIcon: cur?.icon || '☁️',
        actionLabel: cur?.actionLabel || `${aiPoolPublic?.activeApiCount || 0} API sẵn sàng phục vụ cụm`,
        actionColor: cur?.color || 'purple',
        detail: cur?.detail || '',
        peerName: cur?.peerName || '',
        busy: Boolean(cloudRunning),
        updatedAt: cur?.updatedAt || null
      });
    }

    // Include virtual World / External /v1 Gateway client node when configured or active
    const worldRunning = activeByNode.get('__external_client__') || null;
    const worldRecent = this.nodeLastActivity.get('__external_client__') || null;
    const worldFresh = worldRecent && now - new Date(worldRecent.updatedAt).getTime() < 120000 ? worldRecent : null;
    const wg = extras?.worldGateway || null;
    if (wg || worldRunning || worldFresh) {
      const cur = worldRunning || worldFresh;
      matrixNodes.push({
        nodeId: '__external_client__',
        nodeName: 'World API (/v1 & Hermes)',
        isSelf: false,
        online: Boolean(wg?.enabled !== false),
        platform: 'world',
        deviceType: 'world',
        icon: '🌍',
        gpu: 'OpenAI /v1',
        vramGb: 0,
        ramGb: 0,
        clis: [],
        activeModel: cur?.model || `${wg?.activeKeysCount || 0} key hoạt động`,
        activeEngine: 'ext-api',
        state: worldRunning ? 'running' : (cur?.status === 'error' ? 'error' : (cur ? 'recent' : 'idle')),
        actionIcon: cur?.icon || '🌍',
        actionLabel: cur?.actionLabel || (wg?.publicUrl ? 'Mở cổng Internet /v1' : 'Cổng /v1 nội bộ & Hermes'),
        actionColor: 'purple',
        detail: cur?.detail || '',
        peerName: cur?.peerName || '',
        busy: Boolean(worldRunning),
        updatedAt: cur?.updatedAt || null
      });
    }

    const flowsOut = this.flows.slice(0, 24).map((f) => ({
      ...f,
      liveDurationMs: f.status === 'running' ? Math.max(0, now - new Date(f.startedAt).getTime()) : f.durationMs,
      ...(f.status === 'running' ? { updatedAt: new Date(now).toISOString(), updated_at: new Date(now).toISOString() } : {})
    }));

    const signalAlerts = [];
    for (const mn of matrixNodes) {
      if (mn.deviceType === 'cloud' || mn.deviceType === 'world') continue;
      if (!mn.online) {
        continue;
      }
      for (const svc of mn.aiServices || []) {
        if (svc.signalHealth && svc.signalHealth.status !== 'ok') {
          signalAlerts.push({
            nodeId: mn.nodeId,
            nodeName: mn.nodeName,
            serviceId: svc.id,
            label: svc.label,
            status: svc.signalHealth.status,
            error: svc.signalHealth.error,
            hint: svc.signalHealth.hint,
            updatedAt: svc.signalHealth.updatedAt || null
          });
        }
      }
    }

    return {
      activeCount: runningFlows.length,
      summary:
        runningFlows.length > 0
          ? `🔵 Đang chạy ${runningFlows.length} luồng hoạt động AI trong cụm`
          : '🟢 Cụm đang rảnh — Sẵn sàng nhận lệnh AI',
      nodes: matrixNodes,
      flows: flowsOut,
      activeJobs: Array.isArray(extras?.activeJobs) ? extras.activeJobs : [],
      signalAlerts,
      envSummary: extras?.envSummary || null,
      ...(extras ? {
        topologyMeta: {
          activeSwarmId: extras.activeSwarmId || '',
          activeSwarmName: extras.activeSwarmName || '',
          swarmHostNodeId: extras.swarmHostNodeId || '',
          swarmHostNodeName: extras.swarmHostNodeName || '',
          swarms: Array.isArray(extras.swarms) ? extras.swarms : [],
          allianceJoined: Boolean(extras.allianceJoined),
          privateGroups: Array.isArray(extras.privateGroups) ? extras.privateGroups : [],
          requestSources: extras.requestSources || null,
          worldGateway: wg
        }
      } : {})
    };
  }
}
