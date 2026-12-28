import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const {
  ensureSwarmWebPasswordState,
  recordLocalWebPasswordUpdated,
  markWebPasswordSetupSkipped,
  exportSwarmWebPasswordPayload,
  exportPublicSwarmWebPasswordMeta,
  applySwarmWebPasswordSync,
  shouldShowWebPasswordSetupBanner
} = await import('../src/swarm-web-password.mjs');

test('ensureSwarmWebPasswordState hydrates from legacy config.webAuth and mirrors synced state durably', () => {
  const legacyCfg = {
    nodeId: 'node-host',
    webAuth: {
      hash: 'scrypt-hash-abc',
      salt: 'salt-xyz',
      hint: 'my hint',
      initialized: true,
      updatedAt: '2026-12-28T10:00:00.000Z'
    }
  };
  const r1 = ensureSwarmWebPasswordState(legacyCfg);
  assert.equal(r1.changed, true);
  assert.equal(r1.state.web_password_initialized, true);
  assert.equal(r1.state.web_password_hash, 'scrypt-hash-abc');
  assert.equal(r1.state.web_password_salt, 'salt-xyz');
  assert.equal(r1.state.web_password_owner_node_id, 'node-host');
  assert.equal(r1.state.web_password_updated_at, '2026-12-28T10:00:00.000Z');

  // Public metadata NEVER leaks hash or salt
  const pub = exportPublicSwarmWebPasswordMeta(legacyCfg);
  assert.equal(pub.web_password_initialized, true);
  assert.equal('web_password_hash' in pub, false);
  assert.equal('web_password_salt' in pub, false);

  // Synced member node mirrors swarmWebPassword back into config.webAuth
  const memberCfg = {
    nodeId: 'node-member',
    swarmWebPassword: {
      web_password_hash: 'host-hash-1',
      web_password_salt: 'host-salt-1',
      web_password_hint: 'from-host',
      web_password_initialized: true,
      web_password_owner_node_id: 'node-host',
      web_password_updated_at: '2026-12-28T10:05:00.000Z',
      web_password_setup_skipped: false,
      web_password_setup_skipped_at: null
    }
  };
  const r2 = ensureSwarmWebPasswordState(memberCfg);
  assert.equal(r2.changed, true);
  assert.equal(memberCfg.webAuth.hash, 'host-hash-1');
  assert.equal(memberCfg.webAuth.salt, 'host-salt-1');
  assert.equal(memberCfg.webAuth.initialized, true);
});

test('Swarm Join sync and Host password change propagate newer hash without downgrading', () => {
  const hostCfg = {
    nodeId: 'node-host',
    webAuth: { hash: 'h1', salt: 's1', hint: 'hint1', initialized: true }
  };
  recordLocalWebPasswordUpdated(hostCfg, { ownerNodeId: 'node-host' });
  const joinPayload = exportSwarmWebPasswordPayload(hostCfg);
  assert.equal(joinPayload.web_password_initialized, true);
  assert.equal(joinPayload.web_password_owner_node_id, 'node-host');

  // Member receives on join
  const memberCfg = { nodeId: 'node-worker' };
  const s1 = applySwarmWebPasswordSync(memberCfg, joinPayload, { fromNodeId: 'node-host', force: true });
  assert.equal(s1.applied, true);
  assert.equal(s1.changed, true);
  assert.equal(memberCfg.webAuth.hash, 'h1');

  // Older timestamp must NOT downgrade member hash
  const older = applySwarmWebPasswordSync(memberCfg, {
    ...joinPayload,
    web_password_hash: 'stale-old-hash',
    web_password_salt: 'stale-old-salt',
    web_password_updated_at: '2020-01-01T00:00:00.000Z'
  }, { fromNodeId: 'node-other' });
  assert.equal(older.applied, false);
  assert.equal(memberCfg.webAuth.hash, 'h1');

  // Newer Host password change updates member hash
  const newer = applySwarmWebPasswordSync(memberCfg, {
    ...joinPayload,
    web_password_hash: 'h2-new',
    web_password_salt: 's2-new',
    web_password_updated_at: '2099-01-01T00:00:00.000Z'
  }, { fromNodeId: 'node-host' });
  assert.equal(newer.applied, true);
  assert.equal(newer.changed, true);
  assert.equal(memberCfg.webAuth.hash, 'h2-new');
});

test('shouldShowWebPasswordSetupBanner enforces strict Swarm-wide visibility rules', () => {
  // 1. Standalone unjoined node, no password, not skipped -> SHOW
  const standalone = { nodeId: 'node-solo', swarms: {} };
  assert.equal(shouldShowWebPasswordSetupBanner(standalone).showBanner, true);

  // 2. Primary Host, no password, not skipped -> SHOW
  const hostEmpty = {
    nodeId: 'node-host',
    activeSwarmId: 'swarm-node-host',
    swarms: { 'swarm-node-host': { swarmId: 'swarm-node-host', role: 'owner' } }
  };
  assert.equal(
    shouldShowWebPasswordSetupBanner(hostEmpty, { activeSwarmId: 'swarm-node-host', swarmHostNodeId: 'node-host' }).showBanner,
    true
  );

  // 3. Primary Host with password initialized -> HIDE
  const hostSet = {
    nodeId: 'node-host',
    webAuth: { hash: 'abc', salt: 'def', initialized: true }
  };
  assert.equal(shouldShowWebPasswordSetupBanner(hostSet, { swarmHostNodeId: 'node-host' }).showBanner, false);

  // 4. Primary Host skipped ("Bỏ qua / Không hỏi lại") -> HIDE persistently
  const hostSkipped = { nodeId: 'node-host' };
  markWebPasswordSetupSkipped(hostSkipped, { skipped: true, ownerNodeId: 'node-host' });
  assert.equal(shouldShowWebPasswordSetupBanner(hostSkipped, { swarmHostNodeId: 'node-host' }).showBanner, false);
  // Persisted across restart / reload simulation
  const reloadedHost = JSON.parse(JSON.stringify(hostSkipped));
  assert.equal(shouldShowWebPasswordSetupBanner(reloadedHost, { swarmHostNodeId: 'node-host' }).showBanner, false);

  // 5. Joined Swarm member/worker/backup gateway with EMPTY local hash -> ALWAYS HIDE
  const member = {
    nodeId: 'node-worker',
    activeSwarmId: 'swarm-node-host',
    swarms: { 'swarm-node-host': { swarmId: 'swarm-node-host', role: 'member', hubNodeId: 'node-host' } }
  };
  assert.equal(
    shouldShowWebPasswordSetupBanner(member, { activeSwarmId: 'swarm-node-host', swarmHostNodeId: 'node-host' }).showBanner,
    false
  );

  // 6. Node observing another Swarm peer reporting initialized -> HIDE
  assert.equal(
    shouldShowWebPasswordSetupBanner(standalone, {
      nodes: [{ nodeId: 'node-host', isSelf: false, swarmWebPasswordMeta: { web_password_initialized: true } }]
    }).showBanner,
    false
  );
});

test('server.mjs, index.html, and app.js wire Swarm web password sync and persistent skip', () => {
  const serverSrc = readFileSync(fileURLToPath(new URL('../src/server.mjs', import.meta.url)), 'utf8');
  const htmlSrc = readFileSync(fileURLToPath(new URL('../public/index.html', import.meta.url)), 'utf8');
  const appSrc = readFileSync(fileURLToPath(new URL('../public/app.js', import.meta.url)), 'utf8');

  assert.ok(serverSrc.includes("'/api/peer/web-password/sync'"));
  assert.ok(serverSrc.includes("'/api/peer/web-password/pull'"));
  assert.ok(serverSrc.includes("'/api/auth/skip-password-setup'"));
  assert.ok(serverSrc.includes('showPasswordSetupBanner: pwBannerEval.showBanner'));
  assert.ok(serverSrc.includes('swarmWebPasswordMeta: exportPublicSwarmWebPasswordMeta(config)'));
  assert.ok(serverSrc.includes('broadcastSwarmWebPasswordToPeers'));

  assert.ok(htmlSrc.includes('id="btn-skip-web-pw-banner"'));
  assert.ok(htmlSrc.includes('Bỏ qua / Không hỏi lại'));

  assert.ok(appSrc.includes("fetch('/api/auth/skip-password-setup'"));
  assert.ok(appSrc.includes('wa.showPasswordSetupBanner'));
  assert.ok(appSrc.includes('!isRemoteSlotFocused()'));
});
