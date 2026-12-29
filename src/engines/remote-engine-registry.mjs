/**
 * Host-side registry for Agentless / Remote OpenAI-compatible & Ollama engines over Tailscale.
 * Public metadata is persisted separately from secrets (0600); raw keys never leave Host call time.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  ALLOWED_ENGINES,
  resolveEnginePort,
  resolveEngineConcurrency,
  fingerprintEngineEndpoint,
  validateAndPinRemoteEndpoint,
  isTailscaleIp,
  isPrivateLanIp,
  formatApiKeyState,
  redactAuthHeaders,
  sanitizeEnginePublicView
} from './engine-policy.mjs';

function readJsonObj(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeJsonAtomic(filePath, obj, mode = 0o644) {
  if (!filePath) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode });
  try { fs.chmodSync(tmp, mode); } catch {}
  fs.renameSync(tmp, filePath);
}

function slugifyId(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function parseModelsFromJson(engine, json) {
  const arr = engine === 'ollama'
    ? (Array.isArray(json?.models) ? json.models : [])
    : (Array.isArray(json?.data) ? json.data : (Array.isArray(json?.models) ? json.models : []));
  const seen = new Set();
  const out = [];
  for (const m of arr) {
    const id = typeof m === 'string' ? m : (m?.id || m?.name || m?.model || '');
    const clean = String(id || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

async function fetchJsonSafe(fetchFn, url, { headers = {}, timeoutMs = 4000 } = {}) {
  try {
    const res = await fetchFn(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
    let json = null;
    try { json = await res.json(); } catch {}
    return { ok: Boolean(res?.ok), status: Number(res?.status) || 0, json, headers: res?.headers || null, error: '' };
  } catch (err) {
    return { ok: false, status: 0, json: null, headers: null, error: String(err?.message || 'fetch failed') };
  }
}

export function createRemoteEngineRegistry({
  dataDir = '',
  env = process.env,
  fetchFn = globalThis.fetch,
  staleAfterMs = 120000,
  logger = console
} = {}) {
  const publicPath = dataDir ? path.join(dataDir, 'remote-engines.json') : '';
  const secretPath = dataDir ? path.join(dataDir, 'remote-engines.secrets.json') : '';

  const store = readJsonObj(publicPath);
  const secrets = readJsonObj(secretPath);

  const savePublic = () => {
    try { writeJsonAtomic(publicPath, store, 0o644); } catch (err) {
      logger?.warn?.('[RemoteEngines] savePublic error:', err?.message || err);
    }
  };
  const saveSecrets = () => {
    try { writeJsonAtomic(secretPath, secrets, 0o600); } catch (err) {
      logger?.warn?.('[RemoteEngines] saveSecrets error:', err?.message || err);
    }
  };

  const getSecretKey = (nodeId) => {
    const id = String(nodeId || '').trim();
    const stored = String(secrets[id] || '').trim();
    if (stored) return stored;
    return String(env?.TUNLINK_SPLASH_API_KEY || '').trim();
  };

  const hasStoredOrEnvKey = (nodeId) => Boolean(getSecretKey(nodeId));

  const formatPublic = (entry) => {
    if (!entry) return null;
    const hasKey = hasStoredOrEnvKey(entry.node_id);
    const { api_key: _ak, apiKey: _ak2, authorization: _au, ...rest } = entry;
    return {
      ...rest,
      api_key_state: formatApiKeyState(hasKey),
      port_squatted_by: entry.port_squatted_by || null,
      last_error: entry.last_error ? redactAuthHeaders(String(entry.last_error)) : ''
    };
  };

  const probe = async (nodeId, { timeoutMs = 4000 } = {}) => {
    const entry = store[String(nodeId || '').trim()];
    if (!entry) return { ok: false, statusCode: 404, error: 'Không tìm thấy remote engine.' };

    const origin = `${entry.protocol || 'http:'}//${entry.pinned_host.includes(':') ? `[${entry.pinned_host}]` : entry.pinned_host}:${entry.port}`;
    const apiKey = getSecretKey(entry.node_id);
    const authHeaders = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
    const now = Date.now();
    let fp;
    let activeModels = [];
    let installedModels = [];
    let errMsg = '';
    let reached = false;

    if (entry.engine === 'ollama') {
      const [tagsRes, psRes] = await Promise.all([
        fetchJsonSafe(fetchFn, `${origin}/api/tags`, { timeoutMs }),
        fetchJsonSafe(fetchFn, `${origin}/api/ps`, { timeoutMs })
      ]);
      reached = tagsRes.status > 0 || psRes.status > 0;
      fp = fingerprintEngineEndpoint({
        expectedType: 'ollama',
        ollamaTagsStatus: tagsRes.status,
        ollamaTagsJson: tagsRes.json
      });
      if (!tagsRes.ok && !fp.port_squatted_by) {
        const modelsRes = await fetchJsonSafe(fetchFn, `${origin}/v1/models`, { headers: authHeaders, timeoutMs });
        if (modelsRes.status > 0) {
          reached = true;
          fp = fingerprintEngineEndpoint({
            expectedType: 'ollama',
            modelsStatus: modelsRes.status,
            modelsHeaders: modelsRes.headers,
            modelsJson: modelsRes.json,
            ollamaTagsStatus: tagsRes.status,
            ollamaTagsJson: tagsRes.json
          });
        }
      }
      if (fp.matched && tagsRes.ok) {
        installedModels = parseModelsFromJson('ollama', tagsRes.json);
        activeModels = psRes.ok ? parseModelsFromJson('ollama', psRes.json) : installedModels;
      }
      errMsg = tagsRes.error || psRes.error || '';
    } else {
      const [healthRes, modelsRes] = await Promise.all([
        fetchJsonSafe(fetchFn, `${origin}/health`, { timeoutMs }),
        fetchJsonSafe(fetchFn, `${origin}/v1/models`, { headers: authHeaders, timeoutMs })
      ]);
      reached = healthRes.status > 0 || modelsRes.status > 0;
      let ollamaTagsRes = { status: 0, json: null };
      if (!healthRes.ok || !modelsRes.ok) {
        ollamaTagsRes = await fetchJsonSafe(fetchFn, `${origin}/api/tags`, { timeoutMs: Math.min(timeoutMs, 2000) });
        if (ollamaTagsRes.status > 0) reached = true;
      }
      fp = fingerprintEngineEndpoint({
        expectedType: entry.engine,
        healthStatus: healthRes.status,
        healthJson: healthRes.json,
        modelsStatus: modelsRes.status,
        modelsHeaders: modelsRes.headers,
        modelsJson: modelsRes.json,
        ollamaTagsStatus: ollamaTagsRes.status,
        ollamaTagsJson: ollamaTagsRes.json
      });
      if (fp.matched && (modelsRes.ok || (entry.engine === 'splash' && healthRes.ok))) {
        activeModels = parseModelsFromJson(entry.engine, modelsRes.json);
        installedModels = [...activeModels];
      }
      errMsg = modelsRes.error || healthRes.error || '';
    }

    entry.last_probe_at = new Date(now).toISOString();
    entry.api_key_state = formatApiKeyState(Boolean(apiKey));

    if (fp.port_squatted_by) {
      entry.running = false;
      entry.status = 'SQUATTED';
      entry.port_squatted_by = fp.port_squatted_by;
      entry.active_models = [];
      entry.last_error = `Cổng ${entry.port} đang bị chiếm bởi engine khác: ${fp.port_squatted_by}`;
    } else if (reached && fp.matched && (activeModels.length > 0 || fp.confidence !== 'none')) {
      entry.running = true;
      entry.port_squatted_by = null;
      entry.active_models = activeModels;
      entry.installed_models = installedModels.length > 0 ? installedModels : activeModels;
      entry.status = activeModels.length > 0 ? 'RUNNING' : 'IDLE';
      entry.last_ok_at = entry.last_probe_at;
      entry.last_error = '';
    } else {
      entry.running = false;
      entry.port_squatted_by = null;
      const lastOkMs = entry.last_ok_at ? Date.parse(entry.last_ok_at) : 0;
      entry.status = (lastOkMs > 0 && (now - lastOkMs) >= 0) ? (now - lastOkMs > staleAfterMs ? 'STALE' : 'STALE') : 'STOPPED';
      entry.last_error = redactAuthHeaders(errMsg || (reached ? `HTTP response không khớp chữ ký ${entry.engine}.` : 'Không kết nối được endpoint.'), [apiKey]);
    }

    savePublic();
    return { ok: true, entry: formatPublic(entry) };
  };

  const register = async ({
    node_id = '',
    node_name = '',
    engine = 'splash',
    host = '',
    port = 0,
    base_url = '',
    api_key = '',
    max_concurrency,
    platform = 'darwin'
  } = {}) => {
    const eng = String(engine || 'splash').trim().toLowerCase();
    if (!ALLOWED_ENGINES.has(eng)) {
      return { ok: false, statusCode: 400, code: 'INVALID_ENGINE', error: `engine phải thuộc: ${[...ALLOWED_ENGINES].join(', ')}.` };
    }
    const pinned = validateAndPinRemoteEndpoint({
      baseUrl: base_url,
      host,
      port: port || resolveEnginePort(eng, env),
      engine: eng,
      allowLan: true
    });
    if (!pinned.ok) return { ok: false, statusCode: 400, code: pinned.code, error: pinned.error };

    const slug = slugifyId(node_id || node_name || `${eng}-${pinned.pinned_host.replace(/\./g, '-')}`);
    const nid = slug ? (slug.startsWith('remote-') || node_id ? slug : `remote-${slug}`) : `remote-${eng}-${pinned.port}`;
    const displayName = String(node_name || nid).trim().slice(0, 80);
    const cc = resolveEngineConcurrency(eng, env, max_concurrency);

    const existing = store[nid];
    if (existing && existing.pinned_host !== pinned.pinned_host && !base_url && !host) {
      return { ok: false, statusCode: 409, code: 'PINNED_HOST_MISMATCH', error: `node_id "${nid}" đã ghim host ${existing.pinned_host}.` };
    }

    const cleanKey = String(api_key || '').trim();
    if (cleanKey) {
      secrets[nid] = cleanKey;
      saveSecrets();
    }

    store[nid] = {
      node_id: nid,
      node_name: displayName,
      engine: eng,
      platform: String(platform || 'darwin').trim().toLowerCase(),
      protocol: pinned.protocol,
      pinned_host: pinned.pinned_host,
      port: pinned.port,
      base_url: pinned.base_url,
      max_concurrency: cc,
      agentless: true,
      running: existing?.running || false,
      status: existing?.status || 'STOPPED',
      port_squatted_by: null,
      installed_models: existing?.installed_models || [],
      active_models: existing?.active_models || [],
      api_key_state: formatApiKeyState(Boolean(secrets[nid] || env?.TUNLINK_SPLASH_API_KEY)),
      last_ok_at: existing?.last_ok_at || null,
      last_probe_at: existing?.last_probe_at || null,
      last_error: ''
    };
    savePublic();
    const probed = await probe(nid);
    return { ok: true, entry: probed.entry || formatPublic(store[nid]) };
  };

  const probeAll = async () => {
    const ids = Object.keys(store);
    const results = await Promise.all(ids.map((id) => probe(id).catch((err) => ({ ok: false, node_id: id, error: err?.message }))));
    return results;
  };

  const remove = (nodeId) => {
    const id = String(nodeId || '').trim();
    if (!store[id]) return { ok: false, statusCode: 404, error: 'Không tìm thấy remote engine.' };
    delete store[id];
    savePublic();
    if (secrets[id] !== undefined) {
      delete secrets[id];
      saveSecrets();
    }
    return { ok: true, removed: id };
  };

  const listPublic = () => Object.values(store).map(formatPublic);
  const getPublic = (nodeId) => formatPublic(store[String(nodeId || '').trim()] || null);
  const findByIdOrName = (idOrName) => {
    const q = String(idOrName || '').trim().toLowerCase();
    if (!q) return null;
    if (store[String(idOrName || '').trim()]) return formatPublic(store[String(idOrName || '').trim()]);
    const hit = Object.values(store).find((e) => e.node_id.toLowerCase() === q || e.node_name.toLowerCase() === q);
    return formatPublic(hit || null);
  };

  const toLinkedNodes = ({ activeWorkByNode = null, slotAccountant = null } = {}) => {
    return Object.values(store).map((entry) => {
      const hasKey = hasStoredOrEnvKey(entry.node_id);
      const slotActive = slotAccountant?.getActiveCount?.({ nodeId: entry.node_id, engineType: entry.engine, endpoint: entry.base_url }) || 0;
      const workActive = activeWorkByNode?.get?.(entry.node_id)?.size || 0;
      const activeSlots = Math.max(slotActive, workActive);
      const effectiveStatus = activeSlots > 0 ? 'BUSY' : (entry.status || 'STOPPED');
      const engView = sanitizeEnginePublicView({
        type: entry.engine,
        installed: true,
        running: Boolean(entry.running),
        managed_by_tunlink: false,
        agentless: true,
        port: entry.port,
        base_url: entry.base_url,
        api_format: entry.engine === 'ollama' ? 'ollama' : 'openai',
        installed_models: entry.installed_models || [],
        active_models: entry.active_models || [],
        max_concurrency: entry.max_concurrency || 1,
        status: effectiveStatus,
        port_squatted_by: entry.port_squatted_by || null,
        active_slots: activeSlots,
        last_error: entry.last_error || ''
      }, { hasKey });
      const activeModel = entry.active_models?.[0] || '';
      const online = entry.status === 'RUNNING' || entry.status === 'IDLE';
      return {
        nodeId: entry.node_id,
        nodeName: entry.node_name,
        isSelf: false,
        agentless: true,
        paired: true,
        online,
        routeType: 'tailscale-agentless',
        source: 'remote-engine',
        platform: entry.platform || 'darwin',
        deviceType: 'desktop',
        pinned_host: entry.pinned_host,
        lanIp: isPrivateLanIp(entry.pinned_host) ? entry.pinned_host : '',
        tailscale: { selfIp: isTailscaleIp(entry.pinned_host) ? entry.pinned_host : entry.pinned_host, available: isTailscaleIp(entry.pinned_host) },
        engine_status: effectiveStatus,
        api_key_state: formatApiKeyState(hasKey),
        max_concurrency: entry.max_concurrency || 1,
        activeModel,
        detected_engines: [engView],
        ollama: entry.engine === 'ollama'
          ? { available: Boolean(entry.running), models: (entry.installed_models || []).map((n) => ({ name: n })), loadedModels: (entry.active_models || []).map((n) => ({ name: n })) }
          : { available: false, models: [], loadedModels: [] },
        last_probe_at: entry.last_probe_at,
        last_ok_at: entry.last_ok_at,
        last_error: entry.last_error || ''
      };
    });
  };

  return { register, probe, probeAll, remove, listPublic, getPublic, findByIdOrName, getSecretKey, toLinkedNodes };
}
