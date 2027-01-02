import { inferNodeCapabilities } from '../capability-routing.mjs';

export function filterFallbackRoster(roster, failedNode, errorMessage = '') {
  if (!Array.isArray(roster)) return [];
  if (typeof failedNode?.nodeId !== 'string' || failedNode?.nodeId.trim() === '') return [];

  const base = (roster || []).filter((n) => n && n.online !== false && n.nodeId !== failedNode?.nodeId);
  const isHubNetErr = /hub-relay|hub|relay|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|socket hang up|timeout|50[234]/i.test(String(errorMessage || ''));
  if (!isHubNetErr) return base;

  let filtered = base;
  if (failedNode?.viaHub && failedNode?.hubNodeId) {
    const deadHubId = failedNode.hubNodeId;
    filtered = base.filter((n) => n.nodeId !== deadHubId && !(n.viaHub && n.hubNodeId === deadHubId));
  } else if (!failedNode?.viaHub && failedNode?.nodeId) {
    const deadHubId = failedNode.nodeId;
    filtered = base.filter((n) => !(n.viaHub && n.hubNodeId === deadHubId));
  }

  const directFirst = filtered.filter((n) => !n.viaHub);
  return directFirst.length > 0 ? directFirst : filtered;
}

export function buildAiRoster(nodes, { includeOffline = false, activeWorkByNode = null } = {}) {
  if (!Array.isArray(nodes)) return [];

  return (nodes || [])
    .filter((n) => n && (includeOffline || n.online))
    .map((n) => {
      const cliList = Array.from(new Set([
        ...Object.values(n.agents || {}).filter((a) => a && a.available).map((a) => String(a.id || '').toLowerCase()),
        ...(Array.isArray(n.clis) ? n.clis.map((c) => String(c || '').toLowerCase()) : [])
      ].filter(Boolean)));
      const prefLocal = String(n.preferredLocalEngine || 'auto').toLowerCase();
      const engines = [];
      const detectedEngines = Array.isArray(n.detected_engines) ? n.detected_engines : [];
      const findDet = (type) => detectedEngines.find((e) => e && String(e.type || '').toLowerCase() === type) || null;
      const splashEng = findDet('splash');
      const omlxEng = findDet('omlx');
      const lmstudioEng = findDet('lmstudio');
      const splashReady = Boolean(splashEng?.running && (splashEng.active_models?.length || 0) > 0);
      const omlxReady = Boolean(omlxEng?.running && (omlxEng.active_models?.length || 0) > 0);
      const lmstudioReady = Boolean(lmstudioEng?.running && (lmstudioEng.active_models?.length || 0) > 0);
      const maxConcurrency = Math.max(
        1,
        Number(n.max_concurrency) || 0,
        ...detectedEngines
          .filter((e) => e && e.running && (e.active_models?.length || 0) > 0)
          .map((e) => Number(e.max_concurrency) || 1)
      );

      if (prefLocal !== 'none') {
        if (n.ollama?.available && (n.ollama.models?.length || 0) > 0) {
          engines.push('local-ai');
        }
        if (splashReady) {
          engines.push('splash');
        }
        if (omlxReady) {
          engines.push('omlx');
        }
        if (lmstudioReady) {
          engines.push('lmstudio');
        }
        if (n.strata?.available) {
          engines.push('strata');
        }
        if (n.basalt?.available) {
          engines.push('basalt');
        }
        if (n.magnitude?.available) {
          engines.push('magnitude');
        }
        if (n.unsloth?.available) {
          engines.push('unsloth');
        }
        if (n.gpt4all?.available) {
          engines.push('gpt4all');
        }
      }
      if ((n.aiPoolSummary?.sharedApiCount || 0) > 0 || (n.aiPoolSummary?.activeApiCount || 0) > 0) {
        engines.push('external-api');
      }
      if ((n.aiPoolSummary?.activeWebAiCount || 0) > 0) {
        engines.push('web-ai');
      }
      if (cliList.length > 0 || (n.aiPoolSummary?.sharedApiCount || 0) > 0 || (n.aiPoolSummary?.activeApiCount || 0) > 0 || (n.aiPoolSummary?.activeWebAiCount || 0) > 0) {
        engines.push('auto-rotate');
      }
      if (n.platform === 'android' || (Array.isArray(n.capabilities) && n.capabilities.includes('android-ui'))) {
        engines.push('android-agent');
        engines.push('android-gemini');
      }
      if (
        (n.imageEngine?.installed && Array.isArray(n.imageEngine.installedPresets) && n.imageEngine.installedPresets.length > 0) ||
        (n.aiPoolSummary?.sharedApiCount || 0) > 0 ||
        (n.aiPoolSummary?.activeApiCount || 0) > 0 ||
        (n.aiPoolSummary?.activeWebAiCount || 0) > 0
      ) {
        engines.push('image-gen');
      }
      for (const c of cliList) engines.push(c);
      if (!n.agentless) engines.push('shell');

      const gpusList = Array.isArray(n.gpu?.gpus) ? n.gpu.gpus : (Array.isArray(n.gpus) ? n.gpus : []);
      const modelsList = (() => {
        const fromOllama = (n.ollama?.available ? (n.ollama?.models || []) : []).map((m) => (typeof m === 'string' ? m : m?.name || m?.model)).filter(Boolean);
        const fromDetectedActive = detectedEngines
          .filter((e) => e && e.running)
          .flatMap((e) => (e.active_models || []))
          .map((m) => (typeof m === 'string' ? m : m?.name || m?.id))
          .filter(Boolean);
        const fromDetectedInst = detectedEngines
          .flatMap((e) => (e?.installed_models || []))
          .map((m) => (typeof m === 'string' ? m : m?.name || m?.id))
          .filter(Boolean);
        const fromUnsloth = (n.unsloth?.available ? (n.unsloth?.models || []) : []).map((m) => (typeof m === 'string' ? m : m?.name || m?.id)).filter(Boolean);
        const fromOllamaFallback = (!n.ollama?.available ? (n.ollama?.models || []) : []).map((m) => (typeof m === 'string' ? m : m?.name || m?.model)).filter(Boolean);
        const merged = [...new Set([...fromDetectedActive, ...fromOllama, ...fromUnsloth, ...fromDetectedInst, ...fromOllamaFallback])];
        if (merged.length > 0) return merged;
        return (Array.isArray(n.models) ? n.models : []).map((m) => (typeof m === 'string' ? m : m?.name || m?.model)).filter(Boolean);
      })();
      const ollamaModelsMaxCtx = (Array.isArray(n.ollama?.models) ? n.ollama.models : []).reduce(
        (max, m) => (m && typeof m === 'object' ? Math.max(max, Number(m.contextLength || m.maxContext || m.details?.context_length || 0)) : max),
        0
      );
      const loadedModelsMaxCtx = (Array.isArray(n.ollama?.loadedModels) ? n.ollama.loadedModels : []).reduce(
        (max, m) => (m && typeof m === 'object' ? Math.max(max, Number(m.contextLength || m.context_length || 0)) : max),
        0
      );
      const cap = inferNodeCapabilities({ ...n, engines, clis: cliList, models: modelsList });
      const activeEntry = activeWorkByNode
        ? (activeWorkByNode instanceof Map ? activeWorkByNode.get(n.nodeId) : activeWorkByNode[n.nodeId])
        : null;
      const activeTasks = activeEntry instanceof Map
        ? Array.from(activeEntry.values()).map((t) => ({ taskId: t.taskId, rootTaskId: t.rootTaskId || '', model: t.model || '', startedAt: t.startedAt || 0 }))
        : [];
      return {
        nodeId: n.nodeId,
        nodeName: n.nodeName,
        isSelf: Boolean(n.isSelf),
        online: Boolean(n.online),
        viaHub: Boolean(n.viaHub),
        hubNodeId: n.hubNodeId || '',
        agentless: Boolean(n.agentless),
        engine_status: n.engine_status || '',
        api_key_state: n.api_key_state === 'SET' ? 'SET' : 'UNSET',
        routeType: n.routeType || (n.isSelf ? 'self' : 'direct'),
        active_work: {
          count: activeTasks.length,
          busy: activeTasks.length > 0,
          tasks: activeTasks
        },
        slot: n.slot || null,
        platform: n.platform,
        deviceType: n.deviceType || (n.platform === 'android' ? 'mobile' : 'desktop'),
        tier: cap.swarmTier,
        hardwareTier: cap.tier,
        capabilities: cap.capabilities,
        aiRole: n.aiRole || 'auto',
        preferredLocalEngine: n.preferredLocalEngine || 'auto',
        gpu: n.gpu?.name || 'CPU',
        gpuCount: Number(n.gpu?.count) || (gpusList.length > 0 ? gpusList.length : (n.gpu?.vramGb > 0 ? 1 : 0)),
        gpus: gpusList,
        vramGb: n.gpu?.vramGb || 0,
        ramGb: n.ram?.totalGb || 0,
        ramFreeGb: typeof n.ram?.freeGb === 'number' ? n.ram.freeGb : null,
        telemetry: n.telemetry || null,
        version: n.version || '',
        offlineReason: n.offlineReason || '',
        lastSeen: n.lastSeen || null,
        ollamaAvailable: Boolean(n.ollama?.available),
        loadedModels: Array.isArray(n.ollama?.loadedModels) ? n.ollama.loadedModels : [],
        strataAvailable: Boolean(n.strata?.available),
        strataInstalled: Boolean(n.strata?.installed || n.strata?.available),
        strataStarting: Boolean(n.strata?.starting),
        strataStatusDetail: n.strata?.statusDetail || '',
        strataIdleAutoStopMin: Number(n.strataIdleAutoStopMin || 0),
        strataModels: (n.strata?.models || []).map((m) => m.name || m.id || m).filter(Boolean),
        strataLatencyMs: Number(n.strata?.latencyMs || 0),
        strataBaseUrl: n.strata?.apiBaseUrl || '',
        basaltAvailable: Boolean(n.basalt?.available),
        basaltInstalled: Boolean(n.basalt?.installed || n.basalt?.available),
        basaltStarting: Boolean(n.basalt?.starting),
        basaltStatusDetail: n.basalt?.statusDetail || '',
        basaltVersion: n.basalt?.version || '',
        basaltModels: (n.basalt?.models || []).map((m) => m.name || m.id || m).filter(Boolean),
        basaltLatencyMs: Number(n.basalt?.latencyMs || 0),
        basaltBaseUrl: n.basalt?.apiBaseUrl || '',
        magnitudeAvailable: Boolean(n.magnitude?.available),
        magnitudeInstalled: Boolean(n.magnitude?.installed || n.magnitude?.available),
        magnitudeStarting: Boolean(n.magnitude?.starting),
        magnitudeStatusDetail: n.magnitude?.statusDetail || '',
        magnitudeVersion: n.magnitude?.version || '',
        magnitudeModels: (n.magnitude?.models || []).map((m) => m.name || m.id || m).filter(Boolean),
        magnitudeLatencyMs: Number(n.magnitude?.latencyMs || 0),
        magnitudeBaseUrl: n.magnitude?.apiBaseUrl || '',
        unslothAvailable: Boolean(n.unsloth?.available),
        unslothInstalled: Boolean(n.unsloth?.installed || n.unsloth?.available),
        unslothStarting: Boolean(n.unsloth?.starting),
        unslothStatusDetail: n.unsloth?.statusDetail || '',
        unslothVersion: n.unsloth?.version || '',
        unslothModels: (n.unsloth?.models || []).map((m) => m.name || m.id || m).filter(Boolean),
        unslothLatencyMs: Number(n.unsloth?.latencyMs || 0),
        unslothBaseUrl: n.unsloth?.apiBaseUrl || '',
        gpt4allAvailable: Boolean(n.gpt4all?.available),
        gpt4allInstalled: Boolean(n.gpt4all?.installed || n.gpt4all?.available),
        gpt4allStarting: Boolean(n.gpt4all?.starting),
        gpt4allStatusDetail: n.gpt4all?.statusDetail || '',
        gpt4allVersion: n.gpt4all?.version || '',
        gpt4allModels: (n.gpt4all?.models || []).map((m) => m.name || m.id || m).filter(Boolean),
        gpt4allLatencyMs: Number(n.gpt4all?.latencyMs || 0),
        gpt4allBaseUrl: n.gpt4all?.apiBaseUrl || '',
        detected_engines: detectedEngines,
        max_concurrency: maxConcurrency,
        splashAvailable: splashReady,
        splashModels: Array.isArray(splashEng?.active_models) ? splashEng.active_models : [],
        splashBaseUrl: String(splashEng?.base_url || ''),
        omlxAvailable: omlxReady,
        omlxModels: Array.isArray(omlxEng?.active_models) ? omlxEng.active_models : [],
        omlxBaseUrl: String(omlxEng?.base_url || ''),
        lmstudioAvailable: lmstudioReady,
        lmstudioModels: Array.isArray(lmstudioEng?.active_models) ? lmstudioEng.active_models : [],
        localAiRecommendation: n.localAiRecommendation || null,
        localAiConfig: n.localAiConfig || null,
        activeModel: (n.ollama?.available && n.ollama?.loadedModels?.[0]?.name)
          || splashEng?.active_models?.[0]
          || omlxEng?.active_models?.[0]
          || lmstudioEng?.active_models?.[0]
          || (n.unsloth?.available ? n.unsloth?.activeModel : '')
          || n.activeModel
          || n.ollama?.models?.[0]?.name
          || '',
        models: modelsList,
        modelSizes: (() => {
          const sizes = {};
          for (const m of Array.isArray(n.ollama?.models) ? n.ollama.models : []) {
            if (!m || typeof m !== 'object') continue;
            const name = String(m.name || m.model || '').trim();
            const gb = typeof m.sizeGb === 'number' && m.sizeGb > 0
              ? Number(m.sizeGb.toFixed(2))
              : (typeof m.size === 'number' && m.size > 0 ? Number((m.size / 1e9).toFixed(2)) : 0);
            if (name && gb > 0) sizes[name] = gb;
          }
          for (const m of Array.isArray(n.ollama?.loadedModels) ? n.ollama.loadedModels : []) {
            if (!m || typeof m !== 'object') continue;
            const name = String(m.name || m.model || '').trim();
            const gb = Number(m.sizeGb || m.vramGb || 0);
            if (name && gb > 0 && !sizes[name]) sizes[name] = Number(gb.toFixed(2));
          }
          return sizes;
        })(),
        ollamaPulls: Array.isArray(n.ollama?.pulls) ? n.ollama.pulls : [],
        probeError: n.probeError || n.error || '',
        clis: cliList,
        hostSensor: n.hostSensor || null,
        fact_sheet: n.fact_sheet || null,
        node_state: n.hostSensor?.node_state || n.node_state || 'READY',
        vram_free: n.hostSensor?.vram_free ?? n.vram_free ?? n.gpu?.vramGb ?? 0,
        modelMaxContext: ollamaModelsMaxCtx,
        max_ctx: (() => {
          const sensorCap = Number(n.hostSensor?.max_ctx) || Number(n.max_ctx) || 0;
          const clampedModelsMeta = (sensorCap >= 1024 && ollamaModelsMaxCtx > 0)
            ? Math.min(ollamaModelsMaxCtx, sensorCap)
            : ollamaModelsMaxCtx;
          return Math.max(
            sensorCap,
            loadedModelsMaxCtx,
            Number(n.localAiConfig?.ollama?.ollamaNumCtx) || 0,
            clampedModelsMeta
          );
        })(),
        active_model_tier: n.hostSensor?.active_model_tier || n.active_model_tier || '',
        imageEngine: n.imageEngine || null,
        webAiChannels: Array.isArray(n.aiPoolSummary?.webAiChannels) ? n.aiPoolSummary.webAiChannels : [],
        configuredApis: Array.isArray(n.aiPoolSummary?.configuredApis) ? n.aiPoolSummary.configuredApis : [],
        engines,
        projects: (n.projects || []).map((p) => ({ id: p.id, name: p.name, path: p.path }))
      };
    });
}

export function normalizePlannedEngine(rawEngine = '', targetNode = null) {
  const s = String(rawEngine || '').trim();
  const low = s.toLowerCase();
  if (!low || ['local', 'local_ai', 'local-ai', 'ollama', 'local-llm', 'localllm', 'llm', 'ai'].includes(low)) {
    return 'local-ai';
  }
  if (['splash', 'splash-ai', 'splash_ai'].includes(low)) return 'splash';
  if (['omlx', 'omlx-ai', 'omlx_ai'].includes(low)) return 'omlx';
  if (['lmstudio', 'lm-studio', 'lm_studio', 'lms'].includes(low)) return 'lmstudio';
  if (['strata', 'strata-ai', 'strata_ai'].includes(low)) return 'strata';
  if (['basalt', 'basalt-ai', 'basalt_ai'].includes(low)) return 'basalt';
  if (['magnitude', 'magnitude-ai', 'magnitude_ai'].includes(low)) return 'magnitude';
  if (['unsloth', 'unsloth-studio', 'unsloth_studio'].includes(low)) return 'unsloth';
  if (['gpt4all', 'gtp4all', 'gpt4all-api', 'gpt4all_local'].includes(low)) return 'gpt4all';
  if (['bash', 'sh', 'zsh', 'cmd', 'powershell', 'pwsh', 'terminal', 'cli-shell', 'shell'].includes(low)) {
    return 'shell';
  }
  if (['api', 'ext-api', 'external_api', 'external-api', 'cloud-api'].includes(low)) return 'external-api';
  if (['pc', 'desktop', 'computer', 'computer-control'].includes(low)) return 'computer-control';
  if (['browser', 'browser-control', 'web-browser'].includes(low)) return 'browser-control';
  if (['android', 'phone', 'android-agent'].includes(low)) return 'android-agent';
  if (['vm', 'sandbox', 'docker', 'vm-agent'].includes(low)) return 'vm-agent';
  // If planner accidentally wrote an Ollama model name like "qwen4:35b-a3b" into `engine`
  const nodeModels = Array.isArray(targetNode?.models) ? targetNode.models.map((m) => String(m).toLowerCase()) : [];
  if (nodeModels.includes(low) || /^(?:qwen|deepseek|llama|gemma|mistral|phi|codellama|yi|mixtral|gpt-oss)[:/\-]/i.test(low)) {
    return 'local-ai';
  }
  return s;
}

export const PARALLEL_LOCAL_ENGINES = [
  { key: 'ollama', engine: 'local-ai', label: 'Ollama' },
  { key: 'splash', engine: 'splash', label: 'Splash' },
  { key: 'omlx', engine: 'omlx', label: 'oMLX' },
  { key: 'lmstudio', engine: 'lmstudio', label: 'LM Studio' },
  { key: 'strata', engine: 'strata', label: 'Strata' },
  { key: 'basalt', engine: 'basalt', label: 'Basalt' },
  { key: 'magnitude', engine: 'magnitude', label: 'Magnitude' },
  { key: 'unsloth', engine: 'unsloth', label: 'Unsloth' },
  { key: 'gpt4all', engine: 'gpt4all', label: 'GPT4All' }
];

export function localEngineToggleValue(node, key) {
  const toggles = node && node.localEngines;
  if (toggles && typeof toggles[key] === 'boolean') return toggles[key];
  const pref = String(node?.preferredLocalEngine || 'auto').toLowerCase();
  if (pref === 'none') return false;
  // No saved switch yet: reflect what is actually running so engines that
  // already run side by side immediately participate in parallel mode.
  return localEngineRuntimeAvailable(node, key);
}

export function localEngineRuntimeAvailable(node, key) {
  if (!node) return false;
  if (key === 'ollama') {
    const on = node.ollamaAvailable !== undefined ? Boolean(node.ollamaAvailable) : Boolean(node.ollama?.available);
    const modelCount = (node.models?.length || 0) + (node.loadedModels?.length || 0) + (node.ollama?.models?.length || 0) + (node.ollama?.loadedModels?.length || 0);
    return on && modelCount > 0;
  }
  if (key === 'splash') return Boolean(node.splashAvailable || (Array.isArray(node.detected_engines) && node.detected_engines.some((e) => e?.type === 'splash' && e.running && (e.active_models?.length || 0) > 0)));
  if (key === 'omlx') return Boolean(node.omlxAvailable || (Array.isArray(node.detected_engines) && node.detected_engines.some((e) => e?.type === 'omlx' && e.running && (e.active_models?.length || 0) > 0)));
  if (key === 'lmstudio') return Boolean(node.lmstudioAvailable || (Array.isArray(node.detected_engines) && node.detected_engines.some((e) => e?.type === 'lmstudio' && e.running && (e.active_models?.length || 0) > 0)));
  if (key === 'strata') return Boolean(node.strataAvailable !== undefined ? node.strataAvailable : node.strata?.available);
  if (key === 'basalt') return Boolean(node.basaltAvailable !== undefined ? node.basaltAvailable : node.basalt?.available);
  if (key === 'magnitude') return Boolean(node.magnitudeAvailable !== undefined ? node.magnitudeAvailable : node.magnitude?.available);
  if (key === 'unsloth') return Boolean(node.unslothAvailable !== undefined ? node.unslothAvailable : node.unsloth?.available);
  if (key === 'gpt4all') return Boolean(node.gpt4allAvailable !== undefined ? node.gpt4allAvailable : node.gpt4all?.available);
  return false;
}

export function localEngineModelFor(node, key) {
  if (!node) return '';
  if (key === 'ollama') return node.activeModel || node.ollama?.loadedModels?.[0]?.name || node.models?.[0] || node.ollama?.models?.[0]?.name || '';
  if (key === 'splash') return node.splashModels?.[0] || (Array.isArray(node.detected_engines) ? node.detected_engines.find((e) => e?.type === 'splash')?.active_models?.[0] : '') || 'auto';
  if (key === 'omlx') return node.omlxModels?.[0] || (Array.isArray(node.detected_engines) ? node.detected_engines.find((e) => e?.type === 'omlx')?.active_models?.[0] : '') || 'auto';
  if (key === 'lmstudio') return node.lmstudioModels?.[0] || (Array.isArray(node.detected_engines) ? node.detected_engines.find((e) => e?.type === 'lmstudio')?.active_models?.[0] : '') || 'auto';
  if (key === 'strata') return node.strataModels?.[0] || node.strata?.activeModel || 'auto';
  if (key === 'basalt') return node.basaltModels?.[0] || node.basalt?.activeModel || 'auto';
  if (key === 'magnitude') return node.magnitudeModels?.[0] || node.magnitude?.activeModel || 'auto';
  if (key === 'unsloth') return node.unslothModels?.[0] || node.unsloth?.activeModel || 'auto';
  if (key === 'gpt4all') return node.gpt4allModels?.[0] || node.gpt4all?.activeModel || 'auto';
  return '';
}

export function listEnabledLocalEngines(node) {
  return PARALLEL_LOCAL_ENGINES.filter((meta) => localEngineRuntimeAvailable(node, meta.key) && localEngineToggleValue(node, meta.key));
}
