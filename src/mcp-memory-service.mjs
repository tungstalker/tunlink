import { checkTextForSecrets } from './secret-guard.mjs';

export const PRIVILEGED_MEMORY_ROLES = new Set(['host', 'admin', 'orchestrator', 'reflector']);
export const DEFAULT_MEMORY_INJECT_MAX_TOKENS = 600;
export const DEFAULT_PREINJECT_TIMEOUT_MS = 300;
const MAX_CONTENT_CHARS = 16_000;
const MAX_TITLE_CHARS = 200;

const EXTRA_SECRET_PATTERNS = [
  { name: 'TunLink API Key (sk-tl-...)', re: /\bsk-tl-[A-Za-z0-9_-]{12,}\b/ },
  { name: 'Bearer Token', re: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/i },
  { name: 'Password Assignment', re: /\b(?:password|passwd|pwd)\s*[:=]\s*['"]?[^\s'",;}{)\]]{6,}/i },
  { name: 'API Key Assignment', re: /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)\s*[:=]\s*['"]?[^\s'",;}{)\]]{8,}/i },
  { name: 'Secret Assignment', re: /\b(?:secret[_-]?key|auth[_-]?token|webhook[_-]?secret)\s*[:=]\s*['"]?[^\s'",;}{)\]]{8,}/i }
];

const EPHEMERAL_STATES_RE = /"(?:status|state)"\s*:\s*"(?:QUEUED|LEASED|CHECKPOINTED)"/i;

function makeMemoryError(message, code = 'MEMORY_ERROR', statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

export function estimateMemoryTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  return Math.ceil(s.length / 3.5);
}

export function isSmallWorkerModel(modelName = '') {
  const raw = String(modelName || '').trim().toLowerCase();
  if (!raw) return false;
  const m = /(?:^|[:\-_/])([1-9](?:\.\d+)?)\s*b(?:$|[:\-_/])/i.exec(raw);
  if (!m) return false;
  const size = Number(m[1]);
  return Number.isFinite(size) && size > 0 && size <= 9;
}

export function isPrivilegedMemoryActor(actor = {}) {
  if (!actor || typeof actor !== 'object') return false;
  if (actor.isAdmin === true) return true;
  const role = String(actor.role || '').trim().toLowerCase();
  if (PRIVILEGED_MEMORY_ROLES.has(role)) return true;
  const scopes = Array.isArray(actor.scopes) ? actor.scopes : [];
  return scopes.includes('memory:write_shared') || scopes.includes('memory:admin');
}

export function normalizeNamespace(raw) {
  const ns = String(raw || '').trim().replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
  if (!ns) throw makeMemoryError('Thiếu namespace.', 'MEMORY_INVALID_NAMESPACE', 400);
  if (ns.includes('..') || !/^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/.test(ns)) {
    throw makeMemoryError(`Namespace không hợp lệ: "${ns}".`, 'MEMORY_INVALID_NAMESPACE', 400);
  }
  const top = ns.split('/')[0];
  if (!['shared', 'project', 'agent', 'pending'].includes(top)) {
    throw makeMemoryError(
      `Namespace "${ns}" phải bắt đầu bằng shared/, project/, agent/<node_id>/<agent_name>, hoặc pending/.`,
      'MEMORY_INVALID_NAMESPACE',
      400
    );
  }
  if (top === 'agent' && ns.split('/').length < 3) {
    throw makeMemoryError(
      'Namespace agent phải có định dạng agent/<node_id>/<agent_name>.',
      'MEMORY_INVALID_NAMESPACE',
      400
    );
  }
  return ns;
}

export function normalizeMemoryKey(raw) {
  const key = String(raw || '').trim();
  if (!key) throw makeMemoryError('Thiếu key (khóa logic trong namespace).', 'MEMORY_INVALID_KEY', 400);
  if (key.length > 160 || !/^[a-zA-Z0-9._:/-]+$/.test(key)) {
    throw makeMemoryError(`Key không hợp lệ: "${key}".`, 'MEMORY_INVALID_KEY', 400);
  }
  return key;
}

export function getOwnAgentNamespace(actor = {}) {
  const nodeId = String(actor.nodeId || '').trim().replace(/[^a-zA-Z0-9._-]/g, '-');
  const agentName = String(actor.agentName || '').trim().replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!nodeId || !agentName) return '';
  return `agent/${nodeId}/${agentName}`;
}

export function validateMemoryContent({ key = '', title = '', content = '' } = {}) {
  const cleanKey = String(key || '').trim();
  const cleanTitle = String(title || '').trim();
  const cleanContent = String(content || '').trim();
  if (!cleanContent) {
    throw makeMemoryError('Nội dung memory không được để trống.', 'MEMORY_EMPTY_CONTENT', 400);
  }
  if (cleanContent.length > MAX_CONTENT_CHARS) {
    throw makeMemoryError(`Nội dung memory vượt giới hạn ${MAX_CONTENT_CHARS} ký tự.`, 'MEMORY_TOO_LARGE', 400);
  }

  const combined = `${cleanTitle}\n${cleanContent}`;
  const guardCheck = checkTextForSecrets(combined);
  if (!guardCheck.ok) {
    throw makeMemoryError(
      `Từ chối lưu memory chứa bí mật/token (${guardCheck.secretName}). Hãy xóa secret trước khi ghi.`,
      'MEMORY_SECRET_BLOCKED',
      400
    );
  }
  for (const rule of EXTRA_SECRET_PATTERNS) {
    if (rule.re.test(combined)) {
      throw makeMemoryError(
        `Từ chối lưu memory chứa thông tin nhạy cảm (${rule.name}).`,
        'MEMORY_SECRET_BLOCKED',
        400
      );
    }
  }

  if (/^task_lease:/i.test(cleanKey) || (cleanContent.includes('attempt_id') && EPHEMERAL_STATES_RE.test(cleanContent))) {
    throw makeMemoryError(
      'Không lưu trạng thái task tạm thời (QUEUED/LEASED/CHECKPOINTED, attempt_id) vào MCP Memory dài hạn.',
      'MEMORY_EPHEMERAL_BLOCKED',
      400
    );
  }

  return {
    title: cleanTitle.slice(0, MAX_TITLE_CHARS) || cleanKey,
    content: cleanContent
  };
}

/**
 * Evaluate namespace ACL for read | write | delete | approve.
 * Returns { allowed, redirectNamespace?, forceConfidence?, notice? } or throws 403.
 */
export function evaluateNamespaceAcl(namespace, action = 'read', actor = {}) {
  const ns = normalizeNamespace(namespace);
  const parts = ns.split('/');
  const top = parts[0];
  const privileged = isPrivilegedMemoryActor(actor);
  const ownAgentNs = getOwnAgentNamespace(actor);

  if (top === 'shared' || top === 'project') {
    if (action === 'read') return { allowed: true, namespace: ns };
    if (privileged) return { allowed: true, namespace: ns };
    if (action === 'write') {
      const shouldRoutePending = Boolean(
        actor.autoDraftSmallModel === true ||
        actor.routeToPending === true ||
        isSmallWorkerModel(actor.modelName)
      );
      if (shouldRoutePending) {
        return {
          allowed: true,
          namespace: `pending/${ns}`,
          routedToPending: true,
          forceConfidence: 'draft',
          notice: `Worker không có quyền ghi trực tiếp "${ns}" — đã chuyển sang "${`pending/${ns}`}" ở trạng thái draft chờ duyệt.`
        };
      }
      const hint = ownAgentNs ? ` Ghi vào "${ownAgentNs}" hoặc nhờ host/orchestrator duyệt.` : ' Cần role host/orchestrator/reflector hoặc scope memory:write_shared.';
      throw makeMemoryError(`Không có quyền ghi vào namespace "${ns}".${hint}`, 'MEMORY_ACL_DENIED', 403);
    }
    throw makeMemoryError(`Không có quyền ${action} trên namespace "${ns}".`, 'MEMORY_ACL_DENIED', 403);
  }

  if (top === 'agent') {
    if (actor.isAdmin === true || String(actor.role || '').toLowerCase() === 'host') {
      return { allowed: true, namespace: ns };
    }
    const targetNode = parts[1];
    const targetAgent = parts.slice(2).join('/');
    if (ownAgentNs && actor.nodeId === targetNode && actor.agentName === targetAgent) {
      return { allowed: true, namespace: ns };
    }
    throw makeMemoryError(
      `Không được truy cập chéo namespace "${ns}" của agent khác.`,
      'MEMORY_ACL_DENIED',
      403
    );
  }

  if (top === 'pending') {
    if (action === 'write') {
      return { allowed: true, namespace: ns, forceConfidence: 'draft' };
    }
    if (privileged) {
      return { allowed: true, namespace: ns };
    }
    throw makeMemoryError(`Chỉ host/admin/orchestrator mới được ${action} trong "pending/*".`, 'MEMORY_ACL_DENIED', 403);
  }

  throw makeMemoryError(`Namespace "${ns}" không được phép.`, 'MEMORY_ACL_DENIED', 403);
}

export class CentralMemoryService {
  constructor({ store, getConfig = () => ({}) } = {}) {
    if (!store) throw new Error('CentralMemoryService requires store');
    this.store = store;
    this.getConfig = getConfig;
  }

  _normalizeActor(actor = {}) {
    return {
      isAdmin: Boolean(actor?.isAdmin),
      role: String(actor?.role || 'worker').trim().toLowerCase(),
      nodeId: String(actor?.nodeId || '').trim(),
      agentName: String(actor?.agentName || '').trim(),
      scopes: Array.isArray(actor?.scopes) ? actor.scopes : [],
      modelName: String(actor?.modelName || '').trim(),
      autoDraftSmallModel: Boolean(actor?.autoDraftSmallModel),
      routeToPending: Boolean(actor?.routeToPending)
    };
  }

  async search(params = {}, actor = {}, callOpts = {}) {
    const a = this._normalizeActor(actor);
    const privileged = isPrivilegedMemoryActor(a);
    const ownAgentNs = getOwnAgentNamespace(a);
    const includeDrafts = Boolean(params.include_drafts ?? params.includeDrafts ?? false);
    const limit = Math.max(1, Math.min(100, Number(params.limit) || 5));
    const offset = Math.max(0, Number(params.offset) || 0);
    const confidence = String(params.confidence || '').trim().toLowerCase();

    let requestedNs = params.namespaces || [];
    if (typeof requestedNs === 'string') {
      requestedNs = requestedNs.split(',').map((s) => s.trim()).filter(Boolean);
    }
    if (!Array.isArray(requestedNs)) requestedNs = [];

    // If non-privileged caller explicitly requests another agent's namespace, deny immediately
    if (!privileged && requestedNs.length > 0) {
      for (const ns of requestedNs) {
        const clean = ns.replace(/\/\*$/, '').replace(/\/+$/, '');
        if (clean.startsWith('agent/') && clean !== ownAgentNs) {
          throw makeMemoryError(`Không được tìm kiếm chéo namespace "${clean}".`, 'MEMORY_ACL_DENIED', 403);
        }
      }
    }

    const res = await this.store.search(
      {
        query: String(params.query ?? params.q ?? '').trim(),
        namespaces: requestedNs,
        tags: params.tags || [],
        confidence,
        include_drafts: includeDrafts || confidence === 'draft',
        limit,
        offset,
        enforce_acl: !privileged,
        own_agent_ns: ownAgentNs,
        allow_pending_read: privileged
      },
      callOpts
    );

    const compact = Boolean(params.compact);
    const items = compact
      ? (res.items || []).map((r) => ({
          id: r.id,
          namespace: r.namespace,
          key: r.key,
          title: r.title,
          content: r.content,
          updated_at: r.updated_at,
          score: r.score
        }))
      : (res.items || []);

    return { ok: true, items, query: res.query, mode: res.mode, total: items.length };
  }

  async get(params = {}, actor = {}) {
    const a = this._normalizeActor(actor);
    const res = await this.store.get({
      id: params.id || '',
      namespace: params.namespace || '',
      key: params.key || ''
    });
    if (!res?.record) {
      throw makeMemoryError('Không tìm thấy bản ghi memory.', 'MEMORY_NOT_FOUND', 404);
    }
    evaluateNamespaceAcl(res.record.namespace, 'read', a);
    return { ok: true, record: res.record };
  }

  async upsert(params = {}, actor = {}) {
    const a = this._normalizeActor(actor);
    const requestedNs = normalizeNamespace(params.namespace);
    const key = normalizeMemoryKey(params.key);
    const validated = validateMemoryContent({
      key,
      title: params.title || key,
      content: params.content
    });

    const acl = evaluateNamespaceAcl(
      requestedNs,
      'write',
      params.route_to_pending ? { ...a, routeToPending: true } : a
    );
    const targetNs = acl.namespace || requestedNs;
    const privileged = isPrivilegedMemoryActor(a);
    let confidence = String(params.confidence || '').trim().toLowerCase();
    if (acl.forceConfidence) {
      confidence = acl.forceConfidence;
    } else if (!['verified', 'inferred', 'draft'].includes(confidence)) {
      confidence = privileged ? 'verified' : 'inferred';
    }

    const res = await this.store.upsert({
      namespace: targetNs,
      key,
      title: validated.title,
      content: validated.content,
      tags: params.tags || [],
      source_node: String(params.source_node || a.nodeId || '').trim(),
      source_agent: String(params.source_agent || a.agentName || a.role || '').trim(),
      confidence
    });

    return {
      ok: true,
      created: Boolean(res.created),
      routedToPending: Boolean(acl.routedToPending),
      notice: acl.notice || '',
      record: res.record
    };
  }

  async delete(params = {}, actor = {}) {
    const a = this._normalizeActor(actor);
    const found = await this.store.get({
      id: params.id || '',
      namespace: params.namespace || '',
      key: params.key || ''
    });
    if (!found?.record) {
      throw makeMemoryError('Không tìm thấy bản ghi memory cần xóa.', 'MEMORY_NOT_FOUND', 404);
    }
    evaluateNamespaceAcl(found.record.namespace, 'delete', a);
    const res = await this.store.delete({ id: found.record.id });
    return { ok: true, deleted: Boolean(res.deleted), record: res.record };
  }

  async listNamespaces(actor = {}) {
    const a = this._normalizeActor(actor);
    const privileged = isPrivilegedMemoryActor(a);
    const ownAgentNs = getOwnAgentNamespace(a);
    const res = await this.store.listNamespaces({
      enforce_acl: !privileged,
      own_agent_ns: ownAgentNs,
      allow_pending_read: privileged
    });
    return { ok: true, namespaces: res.namespaces || [] };
  }

  async approve({ id = '', targetNamespace = '' } = {}, actor = {}) {
    const a = this._normalizeActor(actor);
    if (!isPrivilegedMemoryActor(a)) {
      throw makeMemoryError('Chỉ host/admin/orchestrator mới được duyệt Draft → Verified.', 'MEMORY_ACL_DENIED', 403);
    }
    const cleanTarget = targetNamespace ? normalizeNamespace(targetNamespace) : '';
    const res = await this.store.approve({ id, target_namespace: cleanTarget });
    if (!res?.approved) {
      throw makeMemoryError('Không tìm thấy bản ghi draft cần duyệt.', 'MEMORY_NOT_FOUND', 404);
    }
    return { ok: true, ...res };
  }

  async stats() {
    return this.store.stats();
  }

  async exportSnapshotJsonl(actor = {}) {
    const a = this._normalizeActor(actor);
    if (!isPrivilegedMemoryActor(a)) {
      throw makeMemoryError('Chỉ admin/host mới được export snapshot.', 'MEMORY_ACL_DENIED', 403);
    }
    return this.store.exportJsonl();
  }

  async importSnapshotJsonl(jsonlText, actor = {}) {
    const a = this._normalizeActor(actor);
    if (!isPrivilegedMemoryActor(a)) {
      throw makeMemoryError('Chỉ admin/host mới được import snapshot.', 'MEMORY_ACL_DENIED', 403);
    }
    const lines = String(jsonlText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let imported = 0;
    let skipped = 0;
    for (const line of lines) {
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        skipped += 1;
        continue;
      }
      try {
        await this.upsert(obj, a);
        imported += 1;
      } catch {
        skipped += 1;
      }
    }
    return { ok: true, imported, skipped };
  }

  async backupSqlite(destPath, actor = {}) {
    const a = this._normalizeActor(actor);
    if (!isPrivilegedMemoryActor(a)) {
      throw makeMemoryError('Chỉ admin/host mới được backup SQLite.', 'MEMORY_ACL_DENIED', 403);
    }
    return this.store.backupSqlite(destPath);
  }

  /**
   * Build <shared_memory>...</shared_memory> block capped tightly at maxTokens.
   * Never throws: on timeout (>timeoutMs) or DB error, logs a warning and returns injected:false.
   */
  async buildPreInjectContext({
    prompt = '',
    messages = [],
    project = '',
    disableMemoryInject = false,
    disable_memory_inject = false,
    maxTokens = 0,
    timeoutMs = DEFAULT_PREINJECT_TIMEOUT_MS,
    actor = null
  } = {}) {
    if (disableMemoryInject === true || disable_memory_inject === true) {
      return { injected: false, reason: 'disabled_by_task', text: '', tokens: 0, count: 0 };
    }
    const cfg = this.getConfig ? (this.getConfig() || {}) : {};
    if (cfg.memoryAutoInject === false) {
      return { injected: false, reason: 'disabled_globally', text: '', tokens: 0, count: 0 };
    }

    const lastUser = Array.isArray(messages)
      ? [...messages].reverse().find((m) => String(m?.role || '').toLowerCase() === 'user')
      : null;
    const rawPrompt = String(prompt || (typeof lastUser?.content === 'string' ? lastUser.content : '') || '').trim();
    const cleanProject = String(project || '').trim();
    const queryText = [cleanProject, rawPrompt.slice(0, 400)].filter(Boolean).join(' ').trim();
    if (!queryText) {
      return { injected: false, reason: 'empty_query', text: '', tokens: 0, count: 0 };
    }

    const envCap = Number(process.env.MEMORY_INJECT_MAX_TOKENS);
    const resolvedMaxTokens = Math.max(
      60,
      Number(maxTokens) > 0
        ? Number(maxTokens)
        : (Number.isFinite(envCap) && envCap > 0 ? envCap : (Number(cfg.memoryInjectMaxTokens) || DEFAULT_MEMORY_INJECT_MAX_TOKENS))
    );
    const resolvedTimeoutMs = Math.max(50, Number(timeoutMs) || DEFAULT_PREINJECT_TIMEOUT_MS);

    const namespaces = ['shared/'];
    if (cleanProject) {
      const projNs = cleanProject.startsWith('project/') ? cleanProject : `project/${cleanProject}`;
      namespaces.push(projNs);
    } else {
      namespaces.push('project/');
    }

    let timeoutTimer = null;
    let searchRes;
    try {
      const searchActor = actor || { isAdmin: false, role: 'worker', nodeId: cfg.nodeId || '', agentName: 'dispatcher' };
      searchRes = await Promise.race([
        this.search(
          {
            query: queryText,
            namespaces,
            limit: 5,
            include_drafts: false,
            confidence: 'verified'
          },
          searchActor,
          { timeoutMs: resolvedTimeoutMs }
        ),
        new Promise((_, reject) => {
          timeoutTimer = setTimeout(
            () => reject(new Error(`memory search timeout >${resolvedTimeoutMs}ms`)),
            resolvedTimeoutMs
          );
          if (typeof timeoutTimer.unref === 'function') timeoutTimer.unref();
        })
      ]);
    } catch (err) {
      console.warn(`[MCP Memory] Pre-inject skipped: ${err?.message || err}`);
      return { injected: false, reason: 'timeout_or_error', error: String(err?.message || err), text: '', tokens: 0, count: 0 };
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
    }

    const items = Array.isArray(searchRes?.items) ? searchRes.items : [];
    if (items.length === 0) {
      return { injected: false, reason: 'no_matches', text: '', tokens: 0, count: 0 };
    }

    const openTag = '<shared_memory>\n';
    const closeTag = '\n</shared_memory>';
    const overheadChars = openTag.length + closeTag.length;
    const maxChars = Math.floor(resolvedMaxTokens * 3.5);
    const budgetChars = Math.max(0, maxChars - overheadChars);
    if (budgetChars < 40) {
      return { injected: false, reason: 'budget_too_small', text: '', tokens: 0, count: 0 };
    }

    const lines = [];
    let usedChars = 0;
    for (const item of items.slice(0, 5)) {
      const entry = `- [${item.namespace}/${item.key}] ${item.title}: ${String(item.content || '').replace(/\s+/g, ' ').trim()}`;
      const sepLen = lines.length > 0 ? 1 : 0;
      if (usedChars + sepLen + entry.length <= budgetChars) {
        lines.push(entry);
        usedChars += sepLen + entry.length;
      } else {
        const remaining = budgetChars - usedChars - sepLen;
        if (remaining >= 60) {
          lines.push(`${entry.slice(0, remaining - 3)}...`);
        }
        break;
      }
    }

    if (lines.length === 0) {
      return { injected: false, reason: 'budget_exceeded', text: '', tokens: 0, count: 0 };
    }

    const block = `${openTag}${lines.join('\n')}${closeTag}`;
    return {
      injected: true,
      text: block,
      tokens: estimateMemoryTokens(block),
      maxTokens: resolvedMaxTokens,
      count: lines.length
    };
  }

  async applyPreInjectToCallArgs(args = {}, opts = {}) {
    if (!args || typeof args !== 'object') return args;
    if (args.disable_memory_inject === true || args.disableMemoryInject === true) return args;

    const existingMsgs = Array.isArray(args.messages) ? args.messages : [];
    const existingPrompt = String(args.prompt || '');
    if (
      existingPrompt.includes('<shared_memory>') ||
      existingMsgs.some((m) => String(m?.content || '').includes('<shared_memory>'))
    ) {
      return args;
    }

    const ctx = await this.buildPreInjectContext({
      prompt: existingPrompt,
      messages: existingMsgs,
      project: args.project || opts.project || '',
      disableMemoryInject: args.disableMemoryInject,
      disable_memory_inject: args.disable_memory_inject,
      maxTokens: opts.maxTokens || args.memoryMaxTokens || 0,
      timeoutMs: opts.timeoutMs || DEFAULT_PREINJECT_TIMEOUT_MS,
      actor: opts.actor || null
    });

    if (!ctx.injected || !ctx.text) return args;

    if (existingMsgs.length > 0) {
      const nextMsgs = existingMsgs.map((m) => ({ ...m }));
      const sysIdx = nextMsgs.findIndex((m) => String(m?.role || '').toLowerCase() === 'system');
      if (sysIdx >= 0 && typeof nextMsgs[sysIdx].content === 'string') {
        nextMsgs[sysIdx].content = `${nextMsgs[sysIdx].content}\n\n${ctx.text}`;
      } else {
        nextMsgs.unshift({ role: 'system', content: ctx.text });
      }
      return { ...args, messages: nextMsgs, memoryInjectedTokens: ctx.tokens, memoryInjectedCount: ctx.count };
    }

    if (existingPrompt) {
      return {
        ...args,
        prompt: `${ctx.text}\n\n${existingPrompt}`,
        memoryInjectedTokens: ctx.tokens,
        memoryInjectedCount: ctx.count
      };
    }

    return args;
  }
}

export const MCP_MEMORY_TOOLS = Object.freeze([
  {
    name: 'memory_search',
    description: 'Search centralized long-term shared memories using SQLite FTS5 (BM25). Supports Vietnamese with or without diacritics.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search keywords or question.' },
        namespaces: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of namespaces or prefixes (e.g. ["shared/infra", "project/tunlink"]).'
        },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional tag filters.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 5 },
        include_drafts: { type: 'boolean', default: false }
      },
      required: ['query']
    }
  },
  {
    name: 'memory_get',
    description: 'Fetch a full memory record by id or by (namespace + key).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Record UUID.' },
        namespace: { type: 'string', description: 'Namespace (when fetching by key).' },
        key: { type: 'string', description: 'Logical key inside namespace.' }
      }
    }
  },
  {
    name: 'memory_upsert',
    description: 'Create or update a long-term memory entry keyed uniquely by (namespace, key). Blocks secrets and ephemeral task states.',
    inputSchema: {
      type: 'object',
      properties: {
        namespace: { type: 'string', description: 'e.g. shared/infra, project/tunlink, agent/<node_id>/<agent_name>' },
        key: { type: 'string', description: 'Stable logical key within namespace.' },
        title: { type: 'string', description: 'Concise title.' },
        content: { type: 'string', description: 'Concise long-term fact, decision, or fix note (no secrets).' },
        tags: { type: 'array', items: { type: 'string' } },
        confidence: { type: 'string', enum: ['verified', 'inferred', 'draft'] }
      },
      required: ['namespace', 'key', 'title', 'content']
    }
  },
  {
    name: 'memory_delete',
    description: 'Delete a memory record by id or by (namespace + key). Requires ACL write/delete permission.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        namespace: { type: 'string' },
        key: { type: 'string' }
      }
    }
  },
  {
    name: 'memory_list_namespaces',
    description: 'List readable namespaces and record counts.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  }
]);

export async function handleMcpMemoryRpc({ body = {}, actor = {}, service, appVersion = '5.25.201' } = {}) {
  const id = body?.id ?? null;
  const method = String(body?.method || '').trim();
  const params = body?.params && typeof body.params === 'object' ? body.params : {};

  if (!method) {
    return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid MCP request: missing method.' } };
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'tunlink-mcp-memory', version: String(appVersion) }
      }
    };
  }

  if (method === 'notifications/initialized' || method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_MEMORY_TOOLS } };
  }

  if (method === 'tools/call') {
    const toolName = String(params.name || '').trim();
    const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    try {
      let result;
      if (toolName === 'memory_search') {
        result = await service.search({ ...args, compact: true }, actor);
      } else if (toolName === 'memory_get') {
        result = await service.get(args, actor);
      } else if (toolName === 'memory_upsert') {
        result = await service.upsert(args, actor);
      } else if (toolName === 'memory_delete') {
        result = await service.delete(args, actor);
      } else if (toolName === 'memory_list_namespaces') {
        result = await service.listNamespaces(actor);
      } else {
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown MCP memory tool: ${toolName}` } };
      }
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result
        }
      };
    } catch (err) {
      const payload = {
        ok: false,
        code: err?.code || 'MEMORY_ERROR',
        error: err?.message || String(err)
      };
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          structuredContent: payload
        }
      };
    }
  }

  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unsupported MCP method: ${method}` } };
}

export function buildMcpClientConfigs({ baseUrl = '', tailscaleUrl = '', lanUrl = '' } = {}) {
  const clean = (u) => String(u || '').replace(/\/+$/, '');
  const primary = clean(tailscaleUrl || lanUrl || baseUrl || 'http://127.0.0.1:48788');
  const endpoint = `${primary}/mcp/memory`;
  const tokenPlaceholder = '<YOUR_TUNLINK_API_KEY>';

  return {
    endpoint,
    tailscaleEndpoint: tailscaleUrl ? `${clean(tailscaleUrl)}/mcp/memory` : '',
    lanEndpoint: lanUrl ? `${clean(lanUrl)}/mcp/memory` : '',
    antigravity: {
      mcpServers: {
        'tunlink-memory': {
          url: endpoint,
          headers: { Authorization: `Bearer ${tokenPlaceholder}` }
        }
      }
    },
    opencode: {
      mcp: {
        'tunlink-memory': {
          type: 'remote',
          url: endpoint,
          enabled: true,
          headers: { Authorization: `Bearer ${tokenPlaceholder}` }
        }
      }
    },
    hermes: {
      mcp_servers: {
        'tunlink-memory': {
          url: endpoint,
          transport: 'streamable-http',
          headers: { Authorization: `Bearer ${tokenPlaceholder}` }
        }
      }
    }
  };
}
