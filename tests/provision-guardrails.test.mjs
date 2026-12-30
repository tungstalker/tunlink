import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_DISK_HEADROOM_GB,
  DISCRETE_GPU_VRAM_RATIO,
  UNIFIED_RAM_VRAM_RATIO,
  HITL_AUTO_APPROVE_MAX_GB,
  ALLOWED_ACTIONS,
  isRegistryWhitelisted,
  checkDiskGuard,
  checkVramGuard,
  evaluateHitlGate,
  validateProvisionPlan,
  PROVISION_PLAN_KEYS,
  parseStrictProvisionJson,
  planCapabilityProvision
} from '../src/evolution/index.mjs';

const makeLinuxSheet = (overrides = {}) => ({
  os: 'linux',
  arch: 'x64',
  host_state: 'IDLE',
  storage: [
    { id: 'os', mount: '/', role: 'os', allow_models: false, total_gb: 200, free_gb: 120, used_percent: 40 },
    { id: 'model0', mount: '/mnt/models', role: 'model', allow_models: true, total_gb: 500, free_gb: 100, used_percent: 80 }
  ],
  compute_slots: [
    { slot_id: 'gpu0', kind: 'cuda', name: 'RTX 3080', cuda_visible: '0', vram_total_gb: 12, vram_free_gb: 10, engines: ['ollama'], loaded_models: [] }
  ],
  ...overrides
});

describe('guardrail constants & parser', () => {
  it('exports expected thresholds and plan keys', () => {
    assert.equal(MIN_DISK_HEADROOM_GB, 20);
    assert.equal(DISCRETE_GPU_VRAM_RATIO, 0.85);
    assert.equal(UNIFIED_RAM_VRAM_RATIO, 0.75);
    assert.equal(HITL_AUTO_APPROVE_MAX_GB, 10);
    assert.ok(ALLOWED_ACTIONS.includes('route_cloud_api'));
    assert.equal(PROVISION_PLAN_KEYS.length, 9);
  });

  it('parses fenced strict JSON and rejects missing keys', () => {
    const valid = parseStrictProvisionJson('```json\n' + JSON.stringify({
      action: 'pull_model', target_node_id: 'n1', target_slot_id: 'gpu0',
      engine: 'ollama', model_id: 'qwen2.5-coder:7b',
      estimated_vram_gb: 6, estimated_disk_gb: 5, evict_models: [], reasoning: 'fit'
    }) + '\n```');
    assert.equal(valid.ok, true);
    assert.equal(valid.plan.model_id, 'qwen2.5-coder:7b');
    assert.equal(parseStrictProvisionJson('{"action":"pull_model"}').ok, false);
  });
});

describe('isRegistryWhitelisted', () => {
  it('accepts official Ollama and whitelisted HuggingFace models', () => {
    assert.deepEqual(isRegistryWhitelisted('qwen2.5-coder:7b'), { ok: true, source: 'ollama_official', reason: '' });
    assert.equal(isRegistryWhitelisted('library/llama3.2:3b').source, 'ollama_official');
    assert.equal(isRegistryWhitelisted('Qwen/Qwen2.5-Coder-7B-Instruct').source, 'huggingface_whitelist');
    assert.equal(isRegistryWhitelisted('mlx-community/Qwen4-35B-A3B-4bit').source, 'huggingface_whitelist');
    assert.equal(isRegistryWhitelisted('Systran/faster-whisper-large-v3').source, 'huggingface_whitelist');
    assert.equal(isRegistryWhitelisted('hf.co/Qwen/Qwen2.5-3B').source, 'huggingface_whitelist');
  });

  it('rejects unknown org, raw URL, shell injection, and empty id', () => {
    assert.equal(isRegistryWhitelisted('evil-org/model').ok, false);
    assert.equal(isRegistryWhitelisted('https://example.com/model.gguf').ok, false);
    assert.equal(isRegistryWhitelisted('qwen2.5; rm -rf /').ok, false);
    assert.equal(isRegistryWhitelisted('').ok, false);
  });
});

describe('checkDiskGuard', () => {
  it('passes when allow_models=true and headroom >= 20GB', () => {
    const ok = checkDiskGuard(makeLinuxSheet(), { estimatedDiskGb: 50, targetMount: '/mnt/models' });
    assert.equal(ok.ok, true);
    assert.equal(ok.free_after_gb, 50);

    const exact = checkDiskGuard(makeLinuxSheet(), { estimatedDiskGb: 80, targetMount: '/mnt/models' });
    assert.equal(exact.ok, true);
    assert.equal(exact.free_after_gb, 20);
  });

  it('rejects OS disk and insufficient headroom', () => {
    const osDisk = checkDiskGuard(makeLinuxSheet(), { estimatedDiskGb: 5, targetMount: '/' });
    assert.equal(osDisk.ok, false);
    assert.match(osDisk.reason, /DISK_OS_FORBIDDEN/);

    const low = checkDiskGuard(makeLinuxSheet(), { estimatedDiskGb: 85, targetMount: '/mnt/models' });
    assert.equal(low.ok, false);
    assert.match(low.reason, /DISK_GUARD_FAILED/);
  });
});

describe('checkVramGuard', () => {
  it('enforces 0.85 ratio on discrete CUDA GPU', () => {
    const slot = { slot_id: 'gpu0', kind: 'cuda', vram_total_gb: 12 };
    const pass = checkVramGuard(slot, { estimatedVramGb: 10.2 });
    assert.equal(pass.ok, true);
    assert.equal(pass.max_allowed_vram_gb, 10.2);

    const fail = checkVramGuard(slot, { estimatedVramGb: 10.5 });
    assert.equal(fail.ok, false);
    assert.match(fail.reason, /VRAM_GUARD_FAILED/);
  });

  it('enforces 0.75 ratio on Apple Silicon Unified RAM', () => {
    const slot = { slot_id: 'unified0', kind: 'unified_ram', vram_total_gb: 24 };
    assert.equal(checkVramGuard(slot, { estimatedVramGb: 18 }).ok, true);
    const fail = checkVramGuard(slot, { estimatedVramGb: 19 });
    assert.equal(fail.ok, false);
    assert.match(fail.reason, /VRAM_GUARD_FAILED/);
  });
});

describe('evaluateHitlGate', () => {
  it('auto-approves <= 10GB on installed engine', () => {
    const r = evaluateHitlGate({ action: 'pull_model', engine: 'ollama', estimatedDiskGb: 10, slot: { slot_id: 'gpu0', engines: ['ollama'] } });
    assert.equal(r.approval_status, 'auto_approve');
    assert.equal(r.require_human_approval, false);
    assert.equal(r.approval_channel, 'none');
  });

  it('requires web_ui approval for >10GB or new engine install', () => {
    const large = evaluateHitlGate({ action: 'pull_model', engine: 'ollama', estimatedDiskGb: 12, slot: { slot_id: 'gpu0', engines: ['ollama'] } });
    assert.equal(large.approval_status, 'require_human_approval');
    assert.equal(large.require_human_approval, true);
    assert.equal(large.approval_channel, 'web_ui');

    const install = evaluateHitlGate({ action: 'install_engine_and_pull', engine: 'vllm', estimatedDiskGb: 5, slot: { slot_id: 'gpu0', engines: ['ollama'] } });
    assert.equal(install.approval_status, 'require_human_approval');
    assert.equal(install.approval_channel, 'web_ui');

    const missing = evaluateHitlGate({ action: 'pull_model', engine: 'splash', estimatedDiskGb: 5, slot: { slot_id: 'gpu0', engines: ['ollama'] } });
    assert.equal(missing.approval_status, 'require_human_approval');
    assert.equal(missing.approval_channel, 'web_ui');
  });
});

describe('validateProvisionPlan', () => {
  it('allows route_cloud_api and blocks GAMING/HEAVY_GPU nodes', () => {
    const cloud = validateProvisionPlan({ action: 'route_cloud_api' }, []);
    assert.equal(cloud.valid, true);
    assert.equal(cloud.approval_status, 'auto_approve');

    const basePlan = {
      action: 'pull_model', target_node_id: 'n1', target_slot_id: 'gpu0',
      engine: 'ollama', model_id: 'qwen2.5-coder:7b',
      estimated_vram_gb: 6, estimated_disk_gb: 5, evict_models: [], reasoning: 'test'
    };
    const gaming = validateProvisionPlan(basePlan, [{ node_id: 'n1', fact_sheet: makeLinuxSheet({ host_state: 'GAMING' }) }]);
    assert.equal(gaming.valid, false);
    assert.ok(gaming.violations.some((v) => v.code === 'HOST_BUSY_GPU'));

    const heavy = validateProvisionPlan(basePlan, [{ node_id: 'n1', fact_sheet: makeLinuxSheet({ host_state: 'HEAVY_GPU' }) }]);
    assert.equal(heavy.valid, false);
    assert.ok(heavy.violations.some((v) => v.code === 'HOST_BUSY_GPU'));
  });
});

describe('planCapabilityProvision retry & HITL flow', () => {
  const swarm = [{ node_id: 'n1', fact_sheet: makeLinuxSheet() }];

  it('retries once with rejection reason and succeeds', async () => {
    const prompts = [];
    const callPlannerFn = async (prompt) => {
      prompts.push(prompt);
      if (prompts.length === 1) {
        return JSON.stringify({
          action: 'pull_model', target_node_id: 'n1', target_slot_id: 'gpu0',
          engine: 'ollama', model_id: 'evil-org/bad-model',
          estimated_vram_gb: 11, estimated_disk_gb: 5, evict_models: [], reasoning: 'bad'
        });
      }
      return JSON.stringify({
        action: 'pull_model', target_node_id: 'n1', target_slot_id: 'gpu0',
        engine: 'ollama', model_id: 'qwen2.5-coder:7b',
        estimated_vram_gb: 8, estimated_disk_gb: 5, evict_models: [], reasoning: 'fixed'
      });
    };
    const r = await planCapabilityProvision('coding', swarm, { callPlannerFn, maxRetries: 1 });
    assert.equal(r.attempts, 2);
    assert.equal(r.fallback, false);
    assert.equal(r.rejection_history.length, 1);
    assert.equal(r.approval_status, 'auto_approve');
    assert.match(prompts[1], /REGISTRY_NOT_WHITELISTED/);
    assert.match(prompts[1], /VRAM_GUARD_FAILED/);
  });

  it('falls back to route_cloud_api after retry exhaustion or malformed JSON', async () => {
    const badCall = async () => 'not valid json';
    const r = await planCapabilityProvision('vision', swarm, { callPlannerFn: badCall, maxRetries: 1 });
    assert.equal(r.fallback, true);
    assert.equal(r.attempts, 2);
    assert.equal(r.plan.action, 'route_cloud_api');
    assert.equal(r.rejection_history.length, 2);
  });

  it('returns web_ui approval_card for valid >10GB plan', async () => {
    const bigCall = async () => JSON.stringify({
      action: 'pull_model', target_node_id: 'n1', target_slot_id: 'gpu0',
      engine: 'ollama', model_id: 'Qwen/Qwen2.5-Coder-14B-Instruct',
      estimated_vram_gb: 9.5, estimated_disk_gb: 14, evict_models: [], reasoning: 'large'
    });
    const r = await planCapabilityProvision('coding', swarm, { callPlannerFn: bigCall, maxRetries: 1 });
    assert.equal(r.fallback, false);
    assert.equal(r.require_human_approval, true);
    assert.equal(r.approval_channel, 'web_ui');
    assert.equal(r.approval_card.type, 'provision_approval');
    assert.equal(r.approval_card.channel, 'web_ui');
  });
});
