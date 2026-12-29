import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let filterSwarmMachinesForExternalApi;
let ExternalApiAntiBanPacer;
let AiPoolManager;

before(async () => {
  const routing = await import(path.join(ROOT, 'src', 'routing', 'index.mjs'));
  filterSwarmMachinesForExternalApi = routing.filterSwarmMachinesForExternalApi;
  ExternalApiAntiBanPacer = routing.ExternalApiAntiBanPacer;

  const aiPool = await import(path.join(ROOT, 'src', 'ai-pool.mjs'));
  AiPoolManager = aiPool.AiPoolManager;
});

describe('filterSwarmMachinesForExternalApi', () => {
  const ACTIVE_SWARM = 'swarm-alpha';
  const config = { activeSwarmId: ACTIVE_SWARM };

  it('keeps isSelf even if isNodeInSwarmFn returns false', () => {
    const res = filterSwarmMachinesForExternalApi(
      [{ nodeId: 'node-self', isSelf: true, online: true, swarmId: ACTIVE_SWARM }],
      config,
      ACTIVE_SWARM,
      () => false
    );
    assert.equal(res.length, 1);
    assert.equal(res[0].nodeId, 'node-self');
  });

  it('keeps peers matched by isNodeInSwarmFn including includeKnownPeers: true', () => {
    const peer = { nodeId: 'node-peer-2', isSelf: false, online: true, swarmId: ACTIVE_SWARM };
    const matchFn = (_cfg, nodeId, _sw, opts) => Boolean(opts?.includeKnownPeers && nodeId === 'node-peer-2');
    const res = filterSwarmMachinesForExternalApi([peer], config, ACTIVE_SWARM, matchFn);
    assert.equal(res.length, 1);
    assert.equal(res[0].nodeId, 'node-peer-2');
  });

  it('keeps hub-siblings across all flag variants so worker sees 52 GB VRAM (24+4+24)', () => {
    const nodes = [
      { nodeId: 'node-worker', isSelf: true, vramGb: 24, swarmId: ACTIVE_SWARM },
      { nodeId: 'node-hub', isSelf: false, vramGb: 4, swarmId: ACTIVE_SWARM },
      { nodeId: 'node-mac-1', isSelf: false, viaHub: true, vramGb: 24, swarmId: ACTIVE_SWARM },
      { nodeId: 'node-mac-2', isSelf: false, relayedViaHub: true, swarmId: ACTIVE_SWARM },
      { nodeId: 'node-mac-3', isSelf: false, hubSibling: true, swarmId: ACTIVE_SWARM },
      { nodeId: 'node-mac-4', isSelf: false, source: 'hub-sibling', swarmId: ACTIVE_SWARM },
      { nodeId: 'node-mac-5', isSelf: false, connectionType: 'hub-relay', swarmId: ACTIVE_SWARM }
    ];
    const matchHub = (_cfg, id) => id === 'node-hub';
    const res = filterSwarmMachinesForExternalApi(nodes, config, ACTIVE_SWARM, matchHub);
    assert.equal(res.length, 7);
    const totalVram = res.slice(0, 3).reduce((acc, n) => acc + (n.vramGb || 0), 0);
    assert.equal(totalVram, 52);
  });

  it('excludes hub-sibling with mismatched swarmId and allows empty swarmId', () => {
    const nodes = [
      { nodeId: 'other-swarm', viaHub: true, swarmId: 'swarm-beta' },
      { nodeId: 'empty-swarm', viaHub: true, swarmId: '' }
    ];
    const res = filterSwarmMachinesForExternalApi(nodes, config, ACTIVE_SWARM, () => false);
    assert.deepEqual(res.map((n) => n.nodeId), ['empty-swarm']);

    const allAllowed = filterSwarmMachinesForExternalApi(nodes, config, '', () => false);
    assert.equal(allAllowed.length, 2);
  });

  it('excludes untrusted peer, deduplicates by nodeId, and skips invalid entries', () => {
    const nodes = [
      null,
      undefined,
      { nodeId: '', isSelf: true },
      { nodeId: 123, isSelf: true },
      { nodeId: 'untrusted', isSelf: false, online: true, swarmId: ACTIVE_SWARM },
      { nodeId: 'dup-node', isSelf: true, vramGb: 8 },
      { nodeId: ' dup-node ', isSelf: false, vramGb: 24 }
    ];
    const res = filterSwarmMachinesForExternalApi(nodes, config, ACTIVE_SWARM, () => false);
    assert.equal(res.length, 1);
    assert.equal(res[0].nodeId, 'dup-node');
    assert.equal(res[0].vramGb, 8);
  });

  it('handles throwing isNodeInSwarmFn safely', () => {
    const res = filterSwarmMachinesForExternalApi(
      [{ nodeId: 'hub-safe', relayedViaHub: true }],
      config,
      ACTIVE_SWARM,
      () => { throw new Error('boom'); }
    );
    assert.equal(res.length, 1);
  });
});

describe('AiPoolManager ExternalApiAntiBanPacer integration', () => {
  let tmpDir;
  let pool;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-antiban-test-'));
    pool = new AiPoolManager({
      vaultPath: path.join(tmpDir, 'vault.json'),
      cliProfilesDir: path.join(tmpDir, 'cli'),
      isTest: true
    });
  });

  after(() => {
    try { pool?.apiCallSlots?.destroy?.(); } catch {}
    try { pool?.cliCallSlots?.destroy?.(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it('exposes antiBanPacer and getAntiBanTelemetry with expected shape', () => {
    assert.ok(pool.antiBanPacer instanceof ExternalApiAntiBanPacer);
    assert.equal(typeof pool.getAntiBanTelemetry, 'function');
    const tel = pool.getAntiBanTelemetry();
    assert.equal(typeof tel.totalDispatched, 'number');
    assert.equal(typeof tel.totalRateLimited, 'number');
    assert.equal(typeof tel.activeCooldowns, 'number');
    assert.ok(Array.isArray(tel.accounts));
  });

  it('paces rapid calls and applies exponential backoff on recordRateLimit', () => {
    let now = 1_000_000;
    const pacer = new ExternalApiAntiBanPacer({ nowFn: () => now, baseCooldownMs: 1000, maxCooldownMs: 16_000 });
    assert.equal(pacer.canDispatch('k1', 'openrouter').ok, true);
    pacer.recordDispatch('k1', 'openrouter');
    const spaced = pacer.canDispatch('k1', 'openrouter');
    assert.equal(spaced.ok, false);
    assert.equal(spaced.reason, 'SPACING');

    now += 6500;
    assert.equal(pacer.canDispatch('k1', 'openrouter').ok, true);

    const rl1 = pacer.recordRateLimit('k1', { retryAfterMs: 0 });
    assert.equal(rl1.strikes, 1);
    assert.equal(rl1.backoffMs, 1000);
    assert.equal(pacer.canDispatch('k1', 'openrouter').reason, 'COOLDOWN');

    const rl2 = pacer.recordRateLimit('k1', { retryAfterMs: 0 });
    assert.equal(rl2.strikes, 2);
    assert.equal(rl2.backoffMs, 2000);

    pacer.recordSuccess('k1');
    now += 6500;
    assert.equal(pacer.canDispatch('k1', 'openrouter').ok, true);
  });

  it('static wiring checks in src/server.mjs and src/ai-pool.mjs', () => {
    const serverSrc = fs.readFileSync(path.join(ROOT, 'src', 'server.mjs'), 'utf8');
    assert.ok(serverSrc.includes('filterSwarmMachinesForExternalApi'));
    assert.ok(serverSrc.includes('getAntiBanTelemetry'));
    assert.ok(serverSrc.includes('antiBanPacer'));

    const aiPoolSrc = fs.readFileSync(path.join(ROOT, 'src', 'ai-pool.mjs'), 'utf8');
    assert.ok(aiPoolSrc.includes('this.antiBanPacer.canDispatch'));
    assert.ok(aiPoolSrc.includes('this.antiBanPacer.recordDispatch'));
    assert.ok(aiPoolSrc.includes('this.antiBanPacer.recordRateLimit'));
    assert.ok(aiPoolSrc.includes('this.antiBanPacer.recordSuccess'));
  });
});
