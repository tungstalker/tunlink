/**
 * Swarm-wide Web Password Single Source of Truth for TunLink.
 *
 * Stores durable, non-plaintext scrypt hash metadata on `config.swarmWebPassword`
 * and mirrors seamlessly with `config.webAuth` (without modifying `src/auth.mjs`):
 * - web_password_hash
 * - web_password_salt
 * - web_password_hint
 * - web_password_initialized (boolean)
 * - web_password_owner_node_id
 * - web_password_updated_at
 * - web_password_setup_skipped (boolean)
 * - web_password_setup_skipped_at
 *
 * Security rule:
 * - Hash & salt are ONLY exchanged over authenticated paired-peer endpoints.
 * - Public APIs (`/api/auth/session`, `/api/node/profile`, `/api/mesh`) receive
 *   ONLY `exportPublicSwarmWebPasswordMeta()` (never hash or salt).
 */

export function createDefaultSwarmWebPasswordState() {
  return {
    web_password_hash: '',
    web_password_salt: '',
    web_password_hint: '',
    web_password_initialized: false,
    web_password_owner_node_id: '',
    web_password_updated_at: null,
    web_password_setup_skipped: false,
    web_password_setup_skipped_at: null
  };
}

function parseIsoMs(val) {
  if (!val) return 0;
  const ms = Date.parse(String(val));
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Normalize and two-way mirror `config.swarmWebPassword` <-> `config.webAuth`.
 */
export function ensureSwarmWebPasswordState(config) {
  if (!config || typeof config !== 'object') {
    return { changed: false, state: createDefaultSwarmWebPasswordState() };
  }
  let changed = false;
  const raw = config.swarmWebPassword && typeof config.swarmWebPassword === 'object' && !Array.isArray(config.swarmWebPassword)
    ? config.swarmWebPassword
    : null;

  if (!raw) {
    config.swarmWebPassword = createDefaultSwarmWebPasswordState();
    changed = true;
  } else {
    const def = createDefaultSwarmWebPasswordState();
    for (const [k, v] of Object.entries(def)) {
      if (raw[k] === undefined) {
        raw[k] = v;
        changed = true;
      }
    }
  }

  const state = config.swarmWebPassword;
  const wa = config.webAuth && typeof config.webAuth === 'object' ? config.webAuth : null;
  const waHasHash = Boolean(wa?.hash && wa?.salt);
  const stateHasHash = Boolean(state.web_password_hash && state.web_password_salt);

  if (waHasHash) {
    if (
      !state.web_password_initialized ||
      state.web_password_hash !== wa.hash ||
      state.web_password_salt !== wa.salt
    ) {
      state.web_password_hash = String(wa.hash);
      state.web_password_salt = String(wa.salt);
      state.web_password_hint = String(wa.hint || '');
      state.web_password_initialized = true;
      state.web_password_owner_node_id = String(state.web_password_owner_node_id || config.nodeId || '');
      state.web_password_updated_at = wa.updatedAt || state.web_password_updated_at || new Date().toISOString();
      state.web_password_setup_skipped = false;
      state.web_password_setup_skipped_at = null;
      changed = true;
    }
  } else if (state.web_password_initialized && stateHasHash) {
    config.webAuth = {
      ...(wa || {}),
      salt: String(state.web_password_salt),
      hash: String(state.web_password_hash),
      hint: String(state.web_password_hint || ''),
      initialized: true,
      isDefault: false,
      updatedAt: state.web_password_updated_at || new Date().toISOString()
    };
    changed = true;
  }

  return { changed, state };
}

/**
 * Snapshot local `config.webAuth` into `config.swarmWebPassword` after setup/change/reset.
 */
export function recordLocalWebPasswordUpdated(config, { ownerNodeId = '' } = {}) {
  const { state } = ensureSwarmWebPasswordState(config);
  const wa = config?.webAuth && typeof config.webAuth === 'object' ? config.webAuth : {};
  const hasHash = Boolean(wa.hash && wa.salt);
  const nowIso = new Date().toISOString();

  state.web_password_hash = hasHash ? String(wa.hash) : '';
  state.web_password_salt = hasHash ? String(wa.salt) : '';
  state.web_password_hint = String(wa.hint || '');
  state.web_password_initialized = hasHash;
  state.web_password_owner_node_id = String(ownerNodeId || config?.nodeId || state.web_password_owner_node_id || '');
  state.web_password_updated_at = nowIso;
  if (hasHash) {
    state.web_password_setup_skipped = false;
    state.web_password_setup_skipped_at = null;
  }
  return { ...state };
}

/**
 * Persist "Bỏ qua / Không hỏi lại" on the Host (and sync to Swarm).
 */
export function markWebPasswordSetupSkipped(config, { skipped = true, ownerNodeId = '' } = {}) {
  const { state } = ensureSwarmWebPasswordState(config);
  const nowIso = new Date().toISOString();
  state.web_password_setup_skipped = Boolean(skipped);
  state.web_password_setup_skipped_at = skipped ? nowIso : null;
  state.web_password_owner_node_id = String(state.web_password_owner_node_id || ownerNodeId || config?.nodeId || '');
  state.web_password_updated_at = nowIso;
  return { ...state };
}

/**
 * Export full hash metadata ONLY for authenticated paired-peer sync channels.
 * Never expose via public or browser-facing HTTP endpoints.
 */
export function exportSwarmWebPasswordPayload(config) {
  const { state } = ensureSwarmWebPasswordState(config);
  if (!state.web_password_initialized && !state.web_password_setup_skipped) {
    return null;
  }
  return {
    web_password_hash: state.web_password_hash,
    web_password_salt: state.web_password_salt,
    web_password_hint: state.web_password_hint,
    web_password_initialized: Boolean(state.web_password_initialized && state.web_password_hash && state.web_password_salt),
    web_password_owner_node_id: state.web_password_owner_node_id || '',
    web_password_updated_at: state.web_password_updated_at || null,
    web_password_setup_skipped: Boolean(state.web_password_setup_skipped),
    web_password_setup_skipped_at: state.web_password_setup_skipped_at || null
  };
}

/**
 * Safe non-secret metadata for `/api/auth/session`, `/api/node/profile`, `/api/mesh`.
 * NEVER includes hash or salt.
 */
export function exportPublicSwarmWebPasswordMeta(config) {
  const { state } = ensureSwarmWebPasswordState(config);
  const initialized = Boolean(
    (state.web_password_initialized && state.web_password_hash) ||
    (config?.webAuth?.hash && config?.webAuth?.salt)
  );
  return {
    web_password_initialized: initialized,
    web_password_owner_node_id: state.web_password_owner_node_id || '',
    web_password_updated_at: state.web_password_updated_at || null,
    web_password_setup_skipped: Boolean(state.web_password_setup_skipped)
  };
}

/**
 * Apply incoming Swarm web password sync payload from Host/peer.
 * Accepts newer timestamps (or forced join sync); never downgrades to an older hash.
 */
export function applySwarmWebPasswordSync(config, incoming, { fromNodeId = '', force = false } = {}) {
  if (!config || typeof config !== 'object' || !incoming || typeof incoming !== 'object') {
    return { applied: false, changed: false, state: config?.swarmWebPassword || createDefaultSwarmWebPasswordState() };
  }
  const { state } = ensureSwarmWebPasswordState(config);
  const inHash = String(incoming.web_password_hash || '').trim();
  const inSalt = String(incoming.web_password_salt || '').trim();
  const inInit = Boolean(incoming.web_password_initialized && inHash && inSalt);
  const inSkipped = Boolean(incoming.web_password_setup_skipped);
  const inUpdatedMs = parseIsoMs(incoming.web_password_updated_at);
  const localUpdatedMs = parseIsoMs(state.web_password_updated_at);

  if (inInit) {
    const isNewer = inUpdatedMs > 0 && (localUpdatedMs === 0 || inUpdatedMs > localUpdatedMs);
    const shouldApply = Boolean(force || !state.web_password_initialized || isNewer);
    if (!shouldApply) {
      return { applied: false, changed: false, state: { ...state } };
    }
    const changed =
      state.web_password_hash !== inHash ||
      state.web_password_salt !== inSalt ||
      !state.web_password_initialized ||
      state.web_password_owner_node_id !== String(incoming.web_password_owner_node_id || fromNodeId || '');

    const resolvedTs = incoming.web_password_updated_at || new Date().toISOString();
    const ownerId = String(incoming.web_password_owner_node_id || fromNodeId || '');
    const hint = String(incoming.web_password_hint || '');

    state.web_password_hash = inHash;
    state.web_password_salt = inSalt;
    state.web_password_hint = hint;
    state.web_password_initialized = true;
    state.web_password_owner_node_id = ownerId;
    state.web_password_updated_at = resolvedTs;
    state.web_password_setup_skipped = false;
    state.web_password_setup_skipped_at = null;

    config.webAuth = {
      ...(config.webAuth || {}),
      salt: inSalt,
      hash: inHash,
      hint,
      initialized: true,
      isDefault: false,
      updatedAt: resolvedTs
    };
    return { applied: true, changed, state: { ...state } };
  }

  if (inSkipped && !state.web_password_initialized) {
    const changed = !state.web_password_setup_skipped;
    state.web_password_setup_skipped = true;
    state.web_password_setup_skipped_at = incoming.web_password_setup_skipped_at || new Date().toISOString();
    state.web_password_owner_node_id = String(incoming.web_password_owner_node_id || fromNodeId || state.web_password_owner_node_id || '');
    state.web_password_updated_at = incoming.web_password_updated_at || new Date().toISOString();
    return { applied: true, changed, state: { ...state } };
  }

  return { applied: false, changed: false, state: { ...state } };
}

/**
 * Determine whether this node has joined a Swarm as a non-Host member/worker/backup gateway.
 */
export function isNodeSwarmMemberNotHost(config, { activeSwarmId = '', swarmHostNodeId = '' } = {}) {
  const selfId = String(config?.nodeId || '').trim();
  if (!selfId) return false;
  if (swarmHostNodeId && swarmHostNodeId !== selfId) return true;

  const activeSw = activeSwarmId ? config?.swarms?.[activeSwarmId] : null;
  if (activeSw?.role === 'member' && activeSw.hubNodeId && activeSw.hubNodeId !== selfId) {
    return true;
  }

  const isExplicitAuthority = Boolean(
    config?.slotAuthority === true ||
    config?.tunnelMode === 'named' ||
    config?.tunnelMode === 'config' ||
    (config?.publicUrl && !String(config.publicUrl).includes('.trycloudflare.com'))
  );
  if (!isExplicitAuthority) {
    const anyMember = Object.values(config?.swarms || {}).some(
      (sw) => sw && sw.role === 'member' && sw.hubNodeId && sw.hubNodeId !== selfId
    );
    if (anyMember) return true;
  }
  return false;
}

/**
 * Single source of truth for displaying the "Chưa tạo mật khẩu bảo vệ Website" banner.
 *
 * Shown ONLY when ALL hold:
 *   a) Node is NOT a joined Swarm member (standalone OR primary Host).
 *   b) `web_password_initialized !== true` AND `web_password_hash` is empty (and no Swarm peer reports initialized).
 *   c) User has NOT dismissed/skipped (`web_password_setup_skipped !== true`).
 */
export function shouldShowWebPasswordSetupBanner(config, { activeSwarmId = '', swarmHostNodeId = '', nodes = [] } = {}) {
  const { state } = ensureSwarmWebPasswordState(config);
  const isSwarmMember = isNodeSwarmMemberNotHost(config, { activeSwarmId, swarmHostNodeId });
  const isSwarmHost = !isSwarmMember;

  const peerReportedInitialized = Array.isArray(nodes) && nodes.some(
    (n) => n && !n.isSelf && n.swarmWebPasswordMeta?.web_password_initialized === true
  );
  const peerReportedSkipped = Array.isArray(nodes) && nodes.some(
    (n) => n && !n.isSelf && n.swarmWebPasswordMeta?.web_password_setup_skipped === true
  );

  const initialized = Boolean(
    (state.web_password_initialized && state.web_password_hash) ||
    (config?.webAuth?.hash && config?.webAuth?.salt) ||
    peerReportedInitialized
  );
  const skipped = Boolean(state.web_password_setup_skipped || peerReportedSkipped);

  return {
    showBanner: Boolean(isSwarmHost && !initialized && !skipped),
    isSwarmHost,
    isSwarmMember,
    web_password_initialized: initialized,
    web_password_owner_node_id: state.web_password_owner_node_id || '',
    web_password_updated_at: state.web_password_updated_at || null,
    web_password_setup_skipped: skipped
  };
}
