/* Sticky Per-Machine Profile Session Store for TunLink (Home <-> Swarm Chat <-> Mobile AI) */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  if (window.TunLinkProfileSession) return;

  var LS_CLIENT_ID_KEY = 'tunlink_client_id_v1';
  var LS_SESSION_PREFIX = 'tunlink_profile_session_v1';
  var LS_LEGACY_PROFILE_PREFIX = 'tunlink_mcp_memory_profile';
  var SS_TOKEN_PREFIX = 'tunlink_profile_token:';
  var DEFAULT_SWARM = 'local';
  var DEFAULT_PROFILE = 'default';

  function normalizeSlug(slug) {
    return String(slug || '').trim().toLowerCase() || DEFAULT_PROFILE;
  }

  function normalizeSwarm(swarmKey) {
    return String(swarmKey || '').trim() || DEFAULT_SWARM;
  }

  function generateId() {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
    } catch (_) {}
    var hex = '';
    for (var i = 0; i < 32; i++) {
      hex += '0123456789abcdef'[(Math.random() * 16) | 0];
    }
    return 'tl-' + hex;
  }

  function ensureClientId() {
    var id = '';
    try { id = String(localStorage.getItem(LS_CLIENT_ID_KEY) || '').trim(); } catch (_) {}
    if (!id) {
      id = generateId();
      try { localStorage.setItem(LS_CLIENT_ID_KEY, id); } catch (_) {}
    }
    return id;
  }

  var _clientId = ensureClientId();

  function sessionKey(swarmKey) {
    return LS_SESSION_PREFIX + '::' + normalizeSwarm(swarmKey);
  }

  function isTokenExpired(expiresAt) {
    var exp = Number(expiresAt) || 0;
    if (exp <= 0) return false; // 0 means unknown/migrated; let server enforce authoritative TTL
    return Date.now() >= exp;
  }

  function normalizeSession(obj) {
    if (!obj || typeof obj !== 'object') return null;
    return {
      clientId: String(obj.clientId || _clientId).trim() || _clientId,
      activeProfile: normalizeSlug(obj.activeProfile || obj.profile),
      token: String(obj.token || '').trim(),
      isLocked: Boolean(obj.isLocked),
      expiresAt: Number(obj.expiresAt) || 0,
      updatedAt: Number(obj.updatedAt) || Date.now()
    };
  }

  function parseRawSession(raw) {
    if (!raw) return null;
    try {
      return normalizeSession(JSON.parse(raw));
    } catch (_) {
      return null;
    }
  }

  function readSession(swarmKey) {
    var sk = normalizeSwarm(swarmKey);
    var bySwarm = null;
    var globalSess = null;
    try { bySwarm = parseRawSession(localStorage.getItem(sessionKey(sk))); } catch (_) {}
    try { globalSess = parseRawSession(localStorage.getItem(LS_SESSION_PREFIX)); } catch (_) {}
    if (!bySwarm) return globalSess;
    if (!globalSess) return bySwarm;
    return globalSess.updatedAt >= bySwarm.updatedAt ? globalSess : bySwarm;
  }

  function syncLegacyProfileKeys(swarmKey, profile) {
    var sk = normalizeSwarm(swarmKey);
    var val = normalizeSlug(profile);
    try {
      localStorage.setItem(LS_LEGACY_PROFILE_PREFIX + '::' + sk, val);
      localStorage.setItem(LS_LEGACY_PROFILE_PREFIX, val);
    } catch (_) {}
  }

  function clearLegacySessionStorageTokens() {
    try {
      var toRemove = [];
      for (var i = 0; i < sessionStorage.length; i++) {
        var k = sessionStorage.key(i);
        if (k && k.indexOf(SS_TOKEN_PREFIX) === 0) toRemove.push(k);
      }
      for (var j = 0; j < toRemove.length; j++) {
        sessionStorage.removeItem(toRemove[j]);
      }
    } catch (_) {}
  }

  function writeSession(swarmKey, session) {
    var sk = normalizeSwarm(swarmKey);
    var raw = JSON.stringify(session);
    try {
      localStorage.setItem(sessionKey(sk), raw);
      localStorage.setItem(sessionKey(DEFAULT_SWARM), raw);
      localStorage.setItem(LS_SESSION_PREFIX, raw);
    } catch (_) {}
    syncLegacyProfileKeys(sk, session.activeProfile);
    clearLegacySessionStorageTokens();
  }

  function emitChanged(swarmKey, session, previousProfile, silent, settings) {
    if (silent) return;
    var slug = session.activeProfile;
    try {
      window.dispatchEvent(new CustomEvent('tunlink:profile-session-changed', {
        detail: { swarmKey: normalizeSwarm(swarmKey), session: session, slug: slug, profile: slug, previousProfile: previousProfile || null, settings: settings || null }
      }));
      window.dispatchEvent(new CustomEvent('tunlink:profile-changed', {
        detail: { swarmKey: normalizeSwarm(swarmKey), slug: slug, profile: slug, previousProfile: previousProfile || null, settings: settings || null }
      }));
    } catch (_) {}
  }

  function dropExpiredToken(session) {
    if (session && session.token && isTokenExpired(session.expiresAt)) {
      session.token = '';
      session.expiresAt = 0;
    }
    return session;
  }

  var api = {
    getClientId: function () {
      return _clientId;
    },

    getSession: function (swarmKey) {
      var s = readSession(swarmKey);
      return s ? dropExpiredToken(s) : null;
    },

    getActiveProfile: function (swarmKey) {
      var sk = normalizeSwarm(swarmKey);
      var s = readSession(sk);
      if (s && s.activeProfile) return s.activeProfile;
      try {
        return normalizeSlug(
          localStorage.getItem(LS_LEGACY_PROFILE_PREFIX + '::' + sk) ||
          localStorage.getItem(LS_LEGACY_PROFILE_PREFIX) ||
          DEFAULT_PROFILE
        );
      } catch (_) {
        return DEFAULT_PROFILE;
      }
    },

    getToken: function (slug, swarmKey) {
      var target = slug ? normalizeSlug(slug) : '';
      var s = readSession(swarmKey);
      if (s && s.token && !isTokenExpired(s.expiresAt) && (!target || target === s.activeProfile)) {
        return s.token;
      }
      var globalSess = null;
      try { globalSess = parseRawSession(localStorage.getItem(LS_SESSION_PREFIX)); } catch (_) {}
      if (globalSess && globalSess.token && !isTokenExpired(globalSess.expiresAt) && (!target || target === globalSess.activeProfile)) {
        return globalSess.token;
      }
      return '';
    },

    setSession: function (opts) {
      opts = opts || {};
      var sk = normalizeSwarm(opts.swarmKey);
      var prev = api.getActiveProfile(sk);
      var session = {
        clientId: _clientId,
        activeProfile: normalizeSlug(opts.profile || opts.activeProfile),
        token: String(opts.token || '').trim(),
        isLocked: Boolean(opts.isLocked),
        expiresAt: Number(opts.expiresAt) || 0,
        updatedAt: Date.now()
      };
      writeSession(sk, session);
      emitChanged(sk, session, prev, Boolean(opts.silent), opts.settings || null);
      return session;
    },

    clearSession: function (swarmKey, opts) {
      opts = opts || {};
      var sk = normalizeSwarm(swarmKey);
      var prev = api.getActiveProfile(sk);
      var cleared = {
        clientId: _clientId,
        activeProfile: opts.keepProfile ? prev : DEFAULT_PROFILE,
        token: '',
        isLocked: false,
        expiresAt: 0,
        updatedAt: Date.now()
      };
      writeSession(sk, cleared);
      emitChanged(sk, cleared, prev, Boolean(opts.silent));
      return cleared;
    },

    clearToken: function (slug, swarmKey) {
      var sk = normalizeSwarm(swarmKey);
      var s = readSession(sk);
      if (!s) return;
      if (slug && normalizeSlug(slug) !== s.activeProfile) return;
      s.token = '';
      s.expiresAt = 0;
      s.updatedAt = Math.max(Date.now(), (Number(s.updatedAt) || 0) + 1);
      writeSession(sk, s);
      emitChanged(sk, s, s.activeProfile, false);
    },

    getAuthHeaders: function (slug, swarmKey) {
      var sk = normalizeSwarm(swarmKey);
      var targetSlug = slug ? normalizeSlug(slug) : api.getActiveProfile(sk);
      var headers = {
        'X-TunLink-Client-Id': _clientId,
        'X-TunLink-Memory-Profile': targetSlug
      };
      var tok = api.getToken(targetSlug, sk);
      if (tok) headers['X-TunLink-Profile-Token'] = tok;
      return headers;
    },

    switchProfile: async function (targetSlug, opts) {
      opts = opts || {};
      var sk = normalizeSwarm(opts.swarmKey);
      var target = normalizeSlug(targetSlug);
      var promptPassword = typeof opts.promptPassword === 'function' ? opts.promptPassword : null;
      var silent = Boolean(opts.silent);
      var currentSession = readSession(sk);
      var preservedProfile = currentSession ? currentSession.activeProfile : api.getActiveProfile(sk);
      var currentToken = (currentSession && currentSession.token && !isTokenExpired(currentSession.expiresAt))
        ? currentSession.token
        : '';

      var pw = String(opts.password || '');
      var maxAttempts = 3;
      for (var attempt = 0; attempt < maxAttempts; attempt++) {
        var res;
        var data = null;
        try {
          var headers = api.getAuthHeaders('', sk);
          headers['Content-Type'] = 'application/json';
          res = await fetch('/api/memory/profiles/switch', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({
              clientId: _clientId,
              profile: target,
              targetProfile: target,
              password: pw,
              currentToken: currentToken
            })
          });
          data = await res.json().catch(function () { return null; });
        } catch (err) {
          return { ok: false, status: 0, error: (err && err.message) || 'Network error', preservedProfile: preservedProfile };
        }

        if (res.ok && data && data.ok) {
          var nextSlug = normalizeSlug(data.profile || target);
          var newSession = api.setSession({
            swarmKey: sk,
            profile: nextSlug,
            token: data.token || '',
            isLocked: Boolean(data.isLocked),
            expiresAt: Number(data.expiresAt) || 0,
            settings: data.settings || null,
            silent: silent
          });
          return Object.assign({}, data, { ok: true, profile: nextSlug, session: newSession });
        }

        var code = (data && data.code) || '';
        if (res.status === 401 && (code === 'PROFILE_LOCKED' || code === 'INVALID_PROFILE_PASSWORD')) {
          if (!promptPassword || attempt + 1 >= maxAttempts) {
            return {
              ok: false,
              status: 401,
              code: code,
              requiresPassword: true,
              profile: target,
              preservedProfile: preservedProfile,
              error: (data && data.error) || 'Mật khẩu không đúng.'
            };
          }
          var entered = await Promise.resolve(promptPassword({
            profile: target,
            error: code === 'INVALID_PROFILE_PASSWORD' ? ((data && data.error) || 'Mật khẩu không đúng.') : '',
            code: code
          }));
          if (entered === null || entered === false || entered === undefined || String(entered) === '') {
            return { ok: false, cancelled: true, profile: target, preservedProfile: preservedProfile };
          }
          pw = String(entered);
          continue;
        }

        return {
          ok: false,
          status: res.status,
          code: code,
          preservedProfile: preservedProfile,
          error: (data && data.error) || ('HTTP ' + res.status)
        };
      }
      return { ok: false, status: 401, preservedProfile: preservedProfile, error: 'Quá số lần thử mật khẩu.' };
    },

    syncFromServer: async function (swarmKey) {
      var sk = normalizeSwarm(swarmKey);
      var current = readSession(sk);
      try {
        var res = await fetch('/api/memory/profiles/session', {
          method: 'GET',
          cache: 'no-store',
          headers: api.getAuthHeaders('', sk)
        });
        if (!res.ok) return null;
        var data = await res.json().catch(function () { return null; });
        if (!data || !data.ok) return null;
        if (data.requiresUnlock && current && current.token && normalizeSlug(data.profile) === current.activeProfile) {
          api.clearToken(current.activeProfile, sk);
        }
        return data;
      } catch (_) {
        return null;
      }
    },

    migrateLegacySessionStorage: function () {
      try {
        var active = api.getActiveProfile(DEFAULT_SWARM);
        var existing = readSession(DEFAULT_SWARM);
        if (existing && existing.token && !isTokenExpired(existing.expiresAt)) return false;
        var legacyTok = sessionStorage.getItem(SS_TOKEN_PREFIX + active) || '';
        if (legacyTok) {
          api.setSession({
            swarmKey: DEFAULT_SWARM,
            profile: active,
            token: legacyTok,
            isLocked: true,
            expiresAt: 0,
            silent: true
          });
          return true;
        }
      } catch (_) {}
      return false;
    }
  };

  api.migrateLegacySessionStorage();

  var _staleTimer = null;
  function scheduleTeardownCleanup() {
    if (_staleTimer) clearTimeout(_staleTimer);
    _staleTimer = setTimeout(function () {
      try {
        clearLegacySessionStorageTokens();
      } catch (_) {}
    }, 300000);
  }
  scheduleTeardownCleanup();

  document.addEventListener('DOMContentLoaded', function () {
    try {
      var btn = (typeof document !== 'undefined' && document.getElementById) ? (document.getElementById('tunlink-profile-switch-btn') || document.querySelector('.tunlink-profile-switch')) : null;
      if (!btn) return;
      if (btn && !btn._tunlinkListenerBound) {
        btn._tunlinkListenerBound = true;
        btn.addEventListener('click', function () {
          var active = api.getActiveProfile(DEFAULT_SWARM);
          if (api && typeof api.switchProfile === 'function') {
            api.switchProfile(active).catch(function () {});
          }
        });
      }
    } catch (_) {}
  });

  window.addEventListener('storage', function (ev) {
    if (!ev || !ev.key) return;
    if (ev.key === LS_SESSION_PREFIX || ev.key.indexOf(LS_SESSION_PREFIX + '::') === 0) {
      var sk = ev.key.indexOf('::') !== -1 ? ev.key.split('::').slice(1).join('::') : DEFAULT_SWARM;
      var nextSession = null;
      try { nextSession = ev.newValue ? normalizeSession(JSON.parse(ev.newValue)) : null; } catch (_) {}
      var slug = nextSession ? (nextSession.activeProfile || DEFAULT_PROFILE) : DEFAULT_PROFILE;
      try {
        if (typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new CustomEvent('tunlink:profile-session-changed', {
            detail: { swarmKey: sk, session: nextSession, slug: slug, profile: slug, fromStorage: true }
          }));
        }
      } catch (_) {}
    }
  });

  window.TunLinkProfileSession = api;
})();
