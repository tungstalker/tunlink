import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ProfileSessionStore,
  filterProfileCookies,
  buildSessionSetCookies
} from '../src/profile-session-store.mjs';
import {
  hashProfilePassword,
  verifyProfilePassword,
  authorizeProfileAccess
} from '../src/profile-auth.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';
import { McpMemoryStore } from '../src/mcp-memory-store.mjs';
import { McpMemoryProfileManager } from '../src/mcp-memory-profiles.mjs';

function makeTmpDir(tag = 'tunlink-pssm-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), tag));
}

function makeProfilesFixture() {
  return {
    default: { slug: 'default', password_hash: '' },
    'profile-a': { slug: 'profile-a', password_hash: hashProfilePassword('alpha-secret-1') },
    'profile-b': { slug: 'profile-b', password_hash: '' },
    'profile-c': { slug: 'profile-c', password_hash: hashProfilePassword('charlie-secret-3') }
  };
}

function makeStore(extra = {}) {
  return new ProfileSessionStore({
    idleTimeoutMs: 30 * 60 * 1000,
    verifyPassword: verifyProfilePassword,
    ...extra
  });
}

test('P0 Sticky Session: Home unlock -> Swarm Chat / reload with token or cookie has 0 re-prompts', (t) => {
  const dir = makeTmpDir('tunlink-pssm-p0-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const profiles = makeProfilesFixture();
  const store = makeStore();
  const sw = new SwarmOrchestrator({
    dataDir: dir,
    getLinkedNodes: async () => [],
    getConfig: () => ({ nodeId: 'node-1', nodeName: 'Node 1' })
  });

  const convA = sw.createConversation({
    hostNodeId: 'node-1',
    projectId: 'my-app',
    title: 'Profile A Sticky Thread',
    profileSlug: 'profile-a'
  });
  sw.appendChat({
    conversationId: convA.id,
    role: 'user',
    sender: 'User',
    text: 'Hello from Profile A'
  });

  // Unlock on Home for client-x
  const unlocked = store.unlockProfile({
    clientId: 'client-x',
    profile: profiles['profile-a'],
    password: 'alpha-secret-1'
  });
  assert.equal(unlocked.ok, true);
  assert.ok(unlocked.token.startsWith('ptk_'));

  // Enter Swarm Chat using client-id + token header (no password re-prompt)
  const chatReqHdr = {
    headers: {
      'x-tunlink-client-id': 'client-x',
      'x-tunlink-memory-profile': 'profile-a',
      'x-tunlink-profile-token': unlocked.token
    }
  };
  const gateHdr = authorizeProfileAccess({ req: chatReqHdr, profile: profiles['profile-a'], sessionMgr: store });
  assert.deepEqual(gateHdr, { ok: true, via: 'session' });

  // Reload Swarm Chat using HttpOnly cookie + client-id header (no password re-prompt)
  const chatReqCookie = {
    headers: {
      'x-tunlink-client-id': 'client-x',
      cookie: `tunlink_profile_token_profile-a=${encodeURIComponent(unlocked.token)}`
    }
  };
  const gateCookie = authorizeProfileAccess({ req: chatReqCookie, profile: profiles['profile-a'], sessionMgr: store });
  assert.deepEqual(gateCookie, { ok: true, via: 'session' });

  const unlockedSet = store.getUnlockedSlugs(chatReqCookie);
  assert.equal(unlockedSet.has('profile-a'), true);

  const lockedProfiles = new Set(['profile-a', 'profile-c'].filter((s) => !unlockedSet.has(s)));
  const convs = sw.getConversations({ profileSlug: 'profile-a', lockedProfiles });
  assert.equal(convs.length, 1);
  assert.equal(convs[0].id, convA.id);
  const history = sw.getChatHistory(50, convA.id, { profileSlug: 'profile-a' });
  assert.equal(history.length, 1);
  assert.equal(history[0].text, 'Hello from Profile A');
});

test('State Machine: all 4 switching cases (Default->A, A->B revokes A, B->A prompts, A->C preserves A on fail)', () => {
  const profiles = makeProfilesFixture();
  const store = makeStore();

  // Case 1: Default -> Protected A
  const missPw = store.switchProfile({ clientId: 'client-x', targetProfile: profiles['profile-a'], password: '' });
  assert.equal(missPw.ok, false);
  assert.equal(missPw.statusCode, 401);
  assert.equal(missPw.code, 'PROFILE_LOCKED');
  assert.equal(missPw.requiresPassword, true);

  const wrongPw = store.switchProfile({ clientId: 'client-x', targetProfile: profiles['profile-a'], password: 'wrong' });
  assert.equal(wrongPw.ok, false);
  assert.equal(wrongPw.statusCode, 401);
  assert.equal(wrongPw.code, 'INVALID_PROFILE_PASSWORD');
  assert.equal(wrongPw.requiresPassword, true);

  const okA = store.switchProfile({ clientId: 'client-x', targetProfile: profiles['profile-a'], password: 'alpha-secret-1' });
  assert.equal(okA.ok, true);
  assert.equal(okA.profile, 'profile-a');
  assert.ok(okA.token);
  const tokenA = okA.token;

  // Case 2: Protected A -> No-Pass B (no password needed, immediately revokes A)
  const okB = store.switchProfile({ clientId: 'client-x', targetProfile: profiles['profile-b'], currentToken: tokenA });
  assert.equal(okB.ok, true);
  assert.equal(okB.profile, 'profile-b');
  assert.equal(okB.isLocked, false);
  assert.equal(okB.revokedPrevious, true);
  assert.ok(okB.revokedSlugs.includes('profile-a'));
  assert.equal(okB.token, '');

  // Replaying revoked A token is strictly rejected
  assert.equal(store.validateSession('profile-a', tokenA, { clientId: 'client-x' }), false);
  const replayGate = authorizeProfileAccess({
    req: { headers: { 'x-tunlink-client-id': 'client-x', 'x-tunlink-profile-token': tokenA } },
    profile: profiles['profile-a'],
    sessionMgr: store
  });
  assert.equal(replayGate.ok, false);
  assert.equal(replayGate.statusCode, 401);
  assert.equal(replayGate.code, 'PROFILE_LOCKED');

  // Case 3: No-Pass B -> Protected A (MUST require password again even with stale token)
  const backWithoutPw = store.switchProfile({
    clientId: 'client-x',
    targetProfile: profiles['profile-a'],
    password: '',
    currentToken: tokenA
  });
  assert.equal(backWithoutPw.ok, false);
  assert.equal(backWithoutPw.statusCode, 401);
  assert.equal(backWithoutPw.code, 'PROFILE_LOCKED');
  assert.equal(backWithoutPw.requiresPassword, true);

  const backWithPw = store.switchProfile({
    clientId: 'client-x',
    targetProfile: profiles['profile-a'],
    password: 'alpha-secret-1'
  });
  assert.equal(backWithPw.ok, true);
  assert.notEqual(backWithPw.token, tokenA);
  const tokenA2 = backWithPw.token;

  // Case 4: Protected A -> Protected C (wrong/empty pass preserves A; valid pass revokes A and activates C)
  const cEmpty = store.switchProfile({
    clientId: 'client-x',
    targetProfile: profiles['profile-c'],
    password: '',
    currentToken: tokenA2
  });
  assert.equal(cEmpty.ok, false);
  assert.equal(cEmpty.statusCode, 401);
  assert.equal(cEmpty.preservedProfile, 'profile-a');
  assert.equal(store.validateSession('profile-a', tokenA2, { clientId: 'client-x' }), true);
  assert.equal(store.getClientSession('client-x').activeProfile, 'profile-a');

  const cWrong = store.switchProfile({
    clientId: 'client-x',
    targetProfile: profiles['profile-c'],
    password: 'bad-password',
    currentToken: tokenA2
  });
  assert.equal(cWrong.ok, false);
  assert.equal(cWrong.statusCode, 401);
  assert.equal(cWrong.code, 'INVALID_PROFILE_PASSWORD');
  assert.equal(store.validateSession('profile-a', tokenA2, { clientId: 'client-x' }), true);

  const cOk = store.switchProfile({
    clientId: 'client-x',
    targetProfile: profiles['profile-c'],
    password: 'charlie-secret-3',
    currentToken: tokenA2
  });
  assert.equal(cOk.ok, true);
  assert.equal(cOk.profile, 'profile-c');
  assert.ok(cOk.token);
  assert.ok(cOk.revokedSlugs.includes('profile-a'));
  assert.equal(store.validateSession('profile-a', tokenA2, { clientId: 'client-x' }), false);
  assert.equal(store.validateSession('profile-c', cOk.token, { clientId: 'client-x' }), true);
});

test('Multi-Machine Isolation: concurrent clients X, Y, Z never leak tokens, chats, or memory', async (t) => {
  const dir = makeTmpDir('tunlink-pssm-iso-');
  const sharedStore = new McpMemoryStore({ dbPath: path.join(dir, 'shared.sqlite') });
  const profileMgr = new McpMemoryProfileManager({ dataDir: dir, sharedStore });
  t.after(async () => {
    await profileMgr.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const profiles = makeProfilesFixture();
  const store = makeStore();
  const sw = new SwarmOrchestrator({
    dataDir: dir,
    getLinkedNodes: async () => [],
    getConfig: () => ({ nodeId: 'node-1', nodeName: 'Node 1' })
  });

  profileMgr.upsertProfile({ slug: 'profile-a', name: 'A' });
  profileMgr.upsertProfile({ slug: 'profile-b', name: 'B' });
  profileMgr.upsertProfile({ slug: 'profile-c', name: 'C' });

  const hostActor = { isAdmin: true, role: 'host', nodeId: 'node-1', agentName: 'host', scopes: ['memory:admin', 'memory:write_shared'] };
  const memA = profileMgr.getServiceForProfile('profile-a');
  const memB = profileMgr.getServiceForProfile('profile-b');
  const memC = profileMgr.getServiceForProfile('profile-c');
  await memA.service.upsert({ namespace: 'profile/profile-a/notes', key: 'k', content: 'only-x', confidence: 'verified', profile: memA.profile }, hostActor, { profile: memA.profile });
  await memB.service.upsert({ namespace: 'profile/profile-b/notes', key: 'k', content: 'only-y', confidence: 'verified', profile: memB.profile }, hostActor, { profile: memB.profile });
  await memC.service.upsert({ namespace: 'profile/profile-c/notes', key: 'k', content: 'only-z', confidence: 'verified', profile: memC.profile }, hostActor, { profile: memC.profile });

  const sessX = store.unlockProfile({ clientId: 'client-x', profile: profiles['profile-a'], password: 'alpha-secret-1' });
  const sessY = store.unlockProfile({ clientId: 'client-y', profile: profiles['profile-b'] });
  const sessZ = store.unlockProfile({ clientId: 'client-z', profile: profiles['profile-c'], password: 'charlie-secret-3' });
  assert.equal(sessX.ok && sessY.ok && sessZ.ok, true);

  // client-x token presented with client-y OR missing client-id MUST be rejected
  assert.equal(store.validateSession('profile-a', sessX.token, { clientId: 'client-y' }), false);
  assert.equal(store.validateSession('profile-a', sessX.token, { clientId: '' }), false);
  const hijackGate = authorizeProfileAccess({
    req: { headers: { 'x-tunlink-client-id': 'client-y', 'x-tunlink-profile-token': sessX.token } },
    profile: profiles['profile-a'],
    sessionMgr: store
  });
  assert.equal(hijackGate.ok, false);
  assert.equal(hijackGate.statusCode, 401);

  // Isolated conversations
  const cX = sw.createConversation({ title: 'Chat X', profileSlug: 'profile-a' });
  const cY = sw.createConversation({ title: 'Chat Y', profileSlug: 'profile-b' });
  const cZ = sw.createConversation({ title: 'Chat Z', profileSlug: 'profile-c' });
  sw.appendChat({ conversationId: cX.id, role: 'user', sender: 'X', text: 'msg-x' });
  sw.appendChat({ conversationId: cY.id, role: 'user', sender: 'Y', text: 'msg-y' });
  sw.appendChat({ conversationId: cZ.id, role: 'user', sender: 'Z', text: 'msg-z' });
  assert.deepEqual(sw.getConversations({ profileSlug: 'profile-a' }).map((c) => c.id), [cX.id]);
  assert.deepEqual(sw.getConversations({ profileSlug: 'profile-b' }).map((c) => c.id), [cY.id]);
  assert.deepEqual(sw.getConversations({ profileSlug: 'profile-c' }).map((c) => c.id), [cZ.id]);
  assert.equal(sw.getChatHistory(20, cX.id, { profileSlug: 'profile-b' }).length, 0);

  // Isolated private memory
  const sB = await memB.service.search({ query: '', include_drafts: true, limit: 20, profile: memB.profile }, hostActor, { profile: memB.profile });
  assert.ok(sB.items.some((r) => r.content === 'only-y'));
  assert.ok(!sB.items.some((r) => r.content === 'only-x' || r.content === 'only-z'));

  // Switching / revoking client-x leaves client-z untouched
  store.switchProfile({ clientId: 'client-x', targetProfile: profiles.default, currentToken: sessX.token });
  assert.equal(store.validateSession('profile-a', sessX.token, { clientId: 'client-x' }), false);
  assert.equal(store.validateSession('profile-c', sessZ.token, { clientId: 'client-z' }), true);
  store.revokeClientSessions('client-x');
  assert.equal(store.validateSession('profile-c', sessZ.token, { clientId: 'client-z' }), true);
});

test('Persistence reload keeps valid sessions and purges expired ones', (t) => {
  const dir = makeTmpDir('tunlink-pssm-persist-');
  const file = path.join(dir, 'sessions.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.now();
  const s1 = makeStore({ persistPath: file });
  const valid = s1.createSession('profile-a', { now, clientId: 'client-x' });
  const expired = s1.createSession('profile-c', { now: now - 60 * 60 * 1000, clientId: 'client-y' });
  assert.ok(fs.existsSync(file));

  const s2 = makeStore({ persistPath: file });
  assert.equal(s2.validateSession('profile-a', valid.token, { now, clientId: 'client-x' }), true);
  assert.equal(s2.validateSession('profile-c', expired.token, { now, clientId: 'client-y' }), false);
  assert.equal(s2.getClientSession('client-x', { now }).activeProfile, 'profile-a');
  assert.equal(s2.getClientSession('client-y', { now }).activeProfile, 'default');
});

test('Cookie helpers strip unrelated cookies and build safe Set-Cookie directives', () => {
  const filtered = filterProfileCookies('tunlink_session=secret; tunlink_owner=admin; tunlink_profile_token_profile-a=tokA; foo=bar');
  assert.equal(filtered, 'tunlink_profile_token_profile-a=tokA');
  assert.equal(filterProfileCookies('tunlink_session=secret; foo=bar'), '');

  const setCookies = buildSessionSetCookies({
    activeSlug: 'profile-c',
    token: 'ptk_abc',
    revokedSlugs: ['profile-a'],
    idleTimeoutMs: 1800_000,
    secure: true
  });
  const clearA = setCookies.find((c) => c.startsWith('tunlink_profile_token_profile-a='));
  const setC = setCookies.find((c) => c.startsWith('tunlink_profile_token_profile-c='));
  assert.ok(clearA && clearA.includes('tunlink_profile_token_profile-a=;') && clearA.includes('Max-Age=0'));
  assert.ok(setC && setC.includes('HttpOnly') && setC.includes('SameSite=Lax') && setC.includes('Secure') && setC.includes('Max-Age=1800'));
});

test('Frontend & Server contracts wire TunLinkProfileSession, client-id, cookies & /switch', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  const psJs = read('public/profile-session.js');
  const chatJs = read('public/chat.js');
  const appJs = read('public/app.js');
  const brainJs = read('public/brain-hub.js');
  const hdrJs = read('public/chat-global-header.js');
  const serverMjs = read('src/server.mjs');
  const memRoutes = read('src/routes/memory-profiles-routes.mjs');
  const peerRoutes = read('src/routes/peer-ai-memory-routes.mjs');

  for (const [name, src] of [['profile-session.js', psJs], ['chat.js', chatJs], ['app.js', appJs], ['brain-hub.js', brainJs], ['chat-global-header.js', hdrJs]]) {
    assert.ok(src.includes('TunLinkProfileSession'), `${name} must use TunLinkProfileSession`);
  }
  assert.ok(psJs.includes('X-TunLink-Client-Id'));
  assert.ok(psJs.includes('/api/memory/profiles/switch'));
  assert.ok(chatJs.includes('getChatProfileHeaders'));
  assert.ok(!chatJs.includes("sessionStorage.getItem(`tunlink_profile_token:${activeProf"), 'chat.js should not read tab-isolated sessionStorage directly');
  assert.ok(serverMjs.includes('filterProfileCookies'));
  assert.ok(serverMjs.includes('buildSessionSetCookies'));
  assert.ok(serverMjs.includes('buildForwardedProfileHeaders'));
  assert.ok(serverMjs.includes("rel === '/switch'"));
  assert.ok(serverMjs.includes('targetConv.profileSlug || targetConv.profile_id'));
  assert.ok(memRoutes.includes('/api/memory/profiles/session'));
  assert.ok(peerRoutes.includes('/api/peer-ai/memory/profiles/session'));
});
