import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  sanitizeAutoProvisionConfig,
  provisionGpt4AllConfig,
  provisionHermesConfig,
  provisionOpenClawConfig,
  SwarmAutoProvisioner
} from '../src/swarm-auto-provision.mjs';

function makeTmpDir(prefix = 'tunlink-autoprov-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('sanitizeAutoProvisionConfig clamps ports, preserves editable defaults, and respects toggles', () => {
  const cfg = sanitizeAutoProvisionConfig({
    enabled: true,
    respectUserEdits: true,
    targets: {
      gpt4all: { port: 11434, access: 'lan', model: 'Phi-3-mini', idleAutoStopMin: 999 },
      hermes: { model: 'swarm/coding', gatewayPort: 8650 },
      openclaw: { model: 'swarm/fast', gatewayPort: 18799 }
    }
  });
  assert.equal(cfg.targets.gpt4all.port, 4891, 'colliding port must reset to 4891');
  assert.equal(cfg.targets.gpt4all.access, 'lan');
  assert.equal(cfg.targets.gpt4all.model, 'Phi-3-mini');
  assert.equal(cfg.targets.gpt4all.idleAutoStopMin, 240);
  assert.equal(cfg.targets.hermes.model, 'swarm/coding');
  assert.equal(cfg.targets.hermes.gatewayPort, 8650);
  assert.equal(cfg.targets.openclaw.gatewayPort, 18799);
});

test('provisioners write ready-to-run GPT4All, Hermes, and OpenClaw configs and preserve user edits', () => {
  const tmpHome = makeTmpDir();
  try {
    const config = { localAiConfig: {} };
    let saved = 0;

    // 1. GPT4All pre-config (Linux .conf + TunLink config)
    const g4 = provisionGpt4AllConfig({
      homeDir: tmpHome,
      platform: 'linux',
      config,
      saveConfig: () => { saved += 1; }
    });
    assert.equal(g4.ok, true);
    assert.equal(g4.written, true);
    assert.equal(saved, 1);
    const g4Text = fs.readFileSync(g4.configPath, 'utf8');
    assert.match(g4Text, /serverChat=true/);
    assert.match(g4Text, /networkPort=4891/);
    assert.equal(config.gpt4allUrl, 'http://127.0.0.1:4891');

    // User marks custom edit -> must be preserved
    fs.writeFileSync(g4.configPath, `${g4Text}# tunlink-user-edited\nnetworkPort=4999\n`, 'utf8');
    const g4Keep = provisionGpt4AllConfig({
      homeDir: tmpHome,
      platform: 'linux',
      config,
      respectUserEdits: true
    });
    assert.equal(g4Keep.preservedUserEdit, true);
    assert.ok(fs.readFileSync(g4.configPath, 'utf8').includes('networkPort=4999'));

    // 2. Hermes config.yaml wired to TunLink Gateway (never writes password)
    const he = provisionHermesConfig({
      homeDir: tmpHome,
      tunlinkBaseUrl: 'http://127.0.0.1:48788',
      apiKey: 'tlk_swarm_test_key',
      accountEmail: 'owner@gmail.com'
    });
    assert.equal(he.ok, true);
    assert.equal(he.written, true);
    const heYaml = fs.readFileSync(he.configPath, 'utf8');
    assert.match(heYaml, /base_url: "http:\/\/127\.0\.0\.1:48788\/v1"/);
    assert.match(heYaml, /api_key: "tlk_swarm_test_key"/);
    assert.match(heYaml, /account_email: "owner@gmail\.com"/);

    // User adds lock marker -> preserved
    fs.writeFileSync(he.configPath, `# tunlink-user-edited\nmodel:\n  default: custom-user-model\n`, 'utf8');
    const heKeep = provisionHermesConfig({
      homeDir: tmpHome,
      tunlinkBaseUrl: 'http://127.0.0.1:48788',
      apiKey: 'tlk_new_key',
      respectUserEdits: true
    });
    assert.equal(heKeep.preservedUserEdit, true);
    assert.ok(fs.readFileSync(he.configPath, 'utf8').includes('custom-user-model'));

    // 3. OpenClaw openclaw.json + SKILL.md merges cleanly with existing user keys
    const ocDir = path.join(tmpHome, '.openclaw');
    fs.mkdirSync(ocDir, { recursive: true });
    fs.writeFileSync(path.join(ocDir, 'openclaw.json'), JSON.stringify({ customUserFlag: true }), 'utf8');
    const oc = provisionOpenClawConfig({
      homeDir: tmpHome,
      tunlinkBaseUrl: 'http://127.0.0.1:48788',
      apiKey: 'tlk_swarm_test_key',
      accountEmail: 'owner@gmail.com'
    });
    assert.equal(oc.ok, true);
    assert.equal(oc.written, true);
    const ocJson = JSON.parse(fs.readFileSync(oc.configPath, 'utf8'));
    assert.equal(ocJson.customUserFlag, true, 'existing user keys in openclaw.json must be preserved');
    assert.equal(ocJson.models.providers.tunlink.baseUrl, 'http://127.0.0.1:48788/v1');
    assert.equal(ocJson.models.providers.tunlink.apiKey, 'tlk_swarm_test_key');
    assert.ok(fs.existsSync(oc.skillPath));
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('SwarmAutoProvisioner runs full GPT4All + Hermes + OpenClaw install/config and fans out to peers on credential trigger', async () => {
  const tmpData = makeTmpDir('tunlink-ap-data-');
  const tmpHome = makeTmpDir('tunlink-ap-home-');
  const installed = [];
  const ecoSaved = [];
  const pushedPeers = [];
  try {
    const mockExtApi = {
      vault: { keys: [] },
      createKey: (opts) => ({
        secret: 'tlk_auto_secret_123',
        key: { id: 'extk-auto-1', name: opts.name, note: opts.note }
      }),
      decryptSecret: (s) => s
    };
    const mockEco = {
      saveBuiltinConfig: (id, patch) => ecoSaved.push({ id, patch })
    };
    const prov = new SwarmAutoProvisioner({
      dataDir: tmpData,
      homeDir: tmpHome,
      platform: 'linux',
      config: { httpPort: 48788, nodeName: 'MasterPC', localAiConfig: {} },
      saveConfig: () => {},
      externalApi: mockExtApi,
      ecosystem: mockEco,
      installGpt4AllFn: async () => { installed.push('gpt4all'); return { ok: true, message: 'gpt4all ready' }; },
      installHermesFn: async () => { installed.push('hermes'); return { ok: true, message: 'hermes ready' }; },
      installOpenClawFn: async () => { installed.push('openclaw'); return { ok: true, message: 'openclaw ready' }; },
      getLinkedNodesFn: async () => [
        { nodeId: 'master', isSelf: true, online: true },
        { nodeId: 'worker-1', nodeName: 'Worker1', isSelf: false, online: true }
      ],
      pushToPeerFn: async (peer, payload) => {
        pushedPeers.push({ nodeId: peer.nodeId, trigger: payload.trigger });
        return { ok: true };
      }
    });

    const out = await prov.runProvision({
      trigger: 'gmail_credential_saved',
      accountEmail: 'boss@gmail.com',
      pushToPeers: true
    });
    assert.equal(out.ok, true);
    assert.deepEqual(installed, ['gpt4all', 'hermes', 'openclaw']);
    assert.ok(ecoSaved.some((e) => e.id === 'hermes' && e.patch.apiKey === 'tlk_auto_secret_123'));
    assert.ok(ecoSaved.some((e) => e.id === 'openclaw' && e.patch.apiKey === 'tlk_auto_secret_123'));
    assert.equal(pushedPeers.length, 1);
    assert.equal(pushedPeers[0].nodeId, 'worker-1');

    // User can edit settings anytime and they persist
    const updated = prov.updateConfig({ targets: { hermes: { model: 'swarm/coding' } } });
    assert.equal(updated.settings.targets.hermes.model, 'swarm/coding');
    assert.ok(fs.existsSync(path.join(tmpData, 'swarm-auto-provision.json')));
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('server.mjs and Web UI wire GPT4All install + Swarm Auto-Provision endpoints and editable controls', () => {
  const srv = fs.readFileSync(path.resolve('src/server.mjs'), 'utf8');
  const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
  const html = fs.readFileSync(path.resolve('public/index.html'), 'utf8');

  assert.match(srv, /\/api\/auto-provision\/state/);
  assert.match(srv, /\/api\/auto-provision\/config/);
  assert.match(srv, /\/api\/auto-provision\/run/);
  assert.match(srv, /\/api\/peer-ai\/auto-provision/);
  assert.match(srv, /\/api\/ai-control\/install-gpt4all/);
  assert.match(srv, /gmail_credential_saved/);
  assert.match(srv, /os_credential_saved/);

  assert.match(appJs, /installGpt4AllOnNode/);
  assert.match(appJs, /saveAutoProvisionConfig/);
  assert.match(appJs, /runSwarmAutoProvision/);
  assert.match(html, /eco-auto-provision-card/);
});
