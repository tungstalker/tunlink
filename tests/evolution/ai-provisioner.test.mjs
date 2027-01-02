import { strict as assert } from 'node:assert';
import test from 'node:test';
import { 
  buildProvisionPrompt, 
  parseStrictProvisionJson, 
  buildCloudFallbackPlan, 
  createTier1SwarmCaller, 
  planCapabilityProvision,
  PROVISION_PLAN_KEYS,
  DEFAULT_TIER1_MODEL,
  MAX_PROVISION_RETRIES
} from '../../src/evolution/ai-provisioner.mjs';

test('buildProvisionPrompt - handles missing capability and quarantined models', () => {
  const prompt = buildProvisionPrompt('text-generation', [], { quarantinedModels: ['model-a', 'model-b'] });
  assert.match(prompt, /Missing capability: text-generation/);
  assert.match(prompt, /DO NOT SELECT THESE QUARANTINED MODELS: model-a, model-b/);
});

test('parseStrictProvisionJson - rejects invalid JSON and missing keys', () => {
  const invalidJson = '{ invalid: json }';
  const result = parseStrictProvisionJson(invalidJson);
  assert.equal(result.ok, false);
  assert.equal(result.error.startsWith('INVALID_JSON'), true);

  const missingKey = '{"action":"pull_model"}';
  const missingResult = parseStrictProvisionJson(missingKey);
  assert.equal(missingResult.ok, false);
  assert.equal(missingResult.error.startsWith('MISSING_KEY'), true);
});

test('buildCloudFallbackPlan - generates fallback plan with reason', () => {
  const plan = buildCloudFallbackPlan('text-generation', 'No local models available');
  assert.equal(plan.action, 'route_cloud_api');
  assert.equal(plan.reasoning, 'Fallback to cloud API for "text-generation": No local models available');
});

test('createTier1SwarmCaller - throws on invalid fetch function', async () => {
  const caller = createTier1SwarmCaller({ fetchFn: 'not-a-function' });
  await assert.rejects(async () => {
    await caller('test prompt');
  }, /fetch is not available/);
});

test('planCapabilityProvision - retries and falls back on guardrail rejection', async () => {
  let callCount = 0;
  const mockCaller = async () => {
    callCount++;
    return '{"action":"pull_model","model_id":"invalid-model","target_node_id":"n1","target_slot_id":"s1","engine":"e1","estimated_vram_gb":1,"estimated_disk_gb":1,"reasoning":"test"}';
  };
  const result = await planCapabilityProvision('text-generation', [], {
    callPlannerFn: mockCaller,
    maxRetries: 1,
    guardrailOptions: { ledger: { listQuarantined: () => [] } }
  });
  assert.equal(callCount, 2, 'Should have retried once');
  assert.equal(result.fallback, true);
  assert.equal(result.plan.action, 'route_cloud_api');
});

test('parseStrictProvisionJson - handles empty or non-object input gracefully', () => {
  const emptyResult = parseStrictProvisionJson('');
  assert.equal(emptyResult.ok, false);
  assert.equal(emptyResult.error, 'EMPTY_PLANNER_OUTPUT');

  const arrayResult = parseStrictProvisionJson('[1, 2, 3]');
  assert.equal(arrayResult.ok, false);
  assert.equal(arrayResult.error, 'INVALID_JSON: expected JSON object');
});

test('buildCloudFallbackPlan - defaults unknown capability correctly', () => {
  const fallback = buildCloudFallbackPlan(null, 'Custom failure');
  assert.equal(fallback.action, 'route_cloud_api');
  assert.match(fallback.reasoning, /unknown/);
});

test('createTier1SwarmCaller - handles roster fetch error', async () => {
  const mockFetch = async () => ({
    ok: false,
    status: 500
  });
  const caller = createTier1SwarmCaller({ fetchFn: mockFetch, targetNodeId: '' });
  await assert.rejects(async () => {
    await caller('test prompt');
  }, /Roster request failed: HTTP 500/);
});

test('buildProvisionPrompt - includes rejection feedback block when provided', () => {
  const prompt = buildProvisionPrompt('cap', [], { rejectionFeedback: 'bad vram' });
  assert.match(prompt, /PREVIOUS PLAN REJECTED BY HARD GUARDRAILS/);
  assert.match(prompt, /bad vram/);
});

test('parseStrictProvisionJson - rejects non-finite numeric estimates', () => {
  const result = parseStrictProvisionJson('{"action":"pull_model","target_node_id":null,"target_slot_id":null,"engine":"e","model_id":"m","estimated_vram_gb":"x","estimated_disk_gb":1,"evict_models":[],"reasoning":"r"}');
  assert.equal(result.ok, false);
  assert.equal(result.error, 'INVALID_NUMERIC_ESTIMATE: estimated_vram_gb and estimated_disk_gb must be numbers');
});

test('createTier1SwarmCaller - uses resolveBrainFn when targetNodeId missing', async () => {
  const mockFetch = async (url, opts) => {
    if (String(url).includes('/api/ai-bus/ask')) {
      return { ok: true, json: async () => ({ ok: true, reply: 'planned' }) };
    }
    return { ok: true, json: async () => ({ roster: [] }) };
  };
  const caller = createTier1SwarmCaller({
    fetchFn: mockFetch,
    targetNodeId: '',
    resolveBrainFn: async () => ({ node_id: 'node-1', engine: 'splash', model: 'm1' })
  });
  const out = await caller('prompt');
  assert.equal(out, 'planned');
});

test('createTier1SwarmCaller - handles ask non-ok and failure response cleanly', async () => {
  const mockFetch = async (url) => {
    if (String(url).includes('/api/ai-bus/roster')) {
      return { ok: true, json: async () => ({ roster: [{ nodeId: 'n1', online: true, platform: 'darwin', splashModels: ['m1'] }] }) };
    }
    return { ok: false, status: 400 };
  };
  const caller = createTier1SwarmCaller({ fetchFn: mockFetch });
  await assert.rejects(async () => {
    await caller('hello');
  }, /Swarm ask failed: HTTP 400/);
});

test('createTier1SwarmCaller - handles ask ok=false response cleanly', async () => {
  const mockFetch = async (url) => {
    if (String(url).includes('/api/ai-bus/roster')) {
      return { ok: true, json: async () => ({ roster: [{ nodeId: 'n1', online: true, platform: 'darwin', splashModels: ['m1'] }] }) };
    }
    return { ok: true, json: async () => ({ ok: false, error: 'Model busy' }) };
  };
  const caller = createTier1SwarmCaller({ fetchFn: mockFetch });
  await assert.rejects(async () => {
    await caller('hello');
  }, /Model busy/);
});

test('planCapabilityProvision - handles missing capability object structure', async () => {
  let calledPrompt = '';
  const mockCaller = async (prompt) => {
    calledPrompt = prompt;
    return '{"action":"route_cloud_api","target_node_id":null,"target_slot_id":null,"engine":"cloud-api","model_id":"cloud-default","estimated_vram_gb":0,"estimated_disk_gb":0,"evict_models":[],"reasoning":"cloud fallback"}';
  };
  const result = await planCapabilityProvision({ capability: 'custom-cap', name: 'custom-cap' }, [], {
    callPlannerFn: mockCaller,
    maxRetries: 0
  });
  assert.equal(result.ok, true);
  assert.match(calledPrompt, /custom-cap/);
});

test('buildProvisionPrompt throws on null or undefined missingCapability', () => {
  assert.throws(() => buildProvisionPrompt(null, []), /missingCapability cannot be null or undefined/);
  assert.throws(() => buildProvisionPrompt(undefined, []), /missingCapability cannot be null or undefined/);
});

test('buildProvisionPrompt generates prompt with quarantined models and feedback', () => {
  const prompt = buildProvisionPrompt('embedding', [{ id: 'node-1' }], {
    rejectionFeedback: 'VRAM exceeded',
    quarantinedModels: ['bad-model-1']
  });
  assert.ok(prompt.includes('embedding'));
  assert.ok(prompt.includes('bad-model-1'));
  assert.ok(prompt.includes('VRAM exceeded'));
});

test('parseStrictProvisionJson handles empty or invalid json', () => {
  const resEmpty = parseStrictProvisionJson('');
  assert.strictEqual(resEmpty.ok, false);
  assert.strictEqual(resEmpty.error, 'EMPTY_PLANNER_OUTPUT');

  const resInvalid = parseStrictProvisionJson('{ bad json');
  assert.strictEqual(resInvalid.ok, false);
  assert.ok(resInvalid.error.startsWith('INVALID_JSON'));

  const resArray = parseStrictProvisionJson('[1, 2, 3]');
  assert.strictEqual(resArray.ok, false);
  assert.strictEqual(resArray.error, 'INVALID_JSON: expected JSON object');
});

test('parseStrictProvisionJson validates required keys and numbers', () => {
  const partialObj = JSON.stringify({ action: 'pull_model' });
  const resPartial = parseStrictProvisionJson(partialObj);
  assert.strictEqual(resPartial.ok, false);
  assert.ok(resPartial.error.startsWith('MISSING_KEY'));

  const validObj = {
    action: 'pull_model',
    target_node_id: 'node-1',
    target_slot_id: 'slot-1',
    engine: 'ollama',
    model_id: 'qwen:latest',
    estimated_vram_gb: 'not-a-number',
    estimated_disk_gb: 10,
    evict_models: [],
    reasoning: 'Need embedding'
  };
  const resNum = parseStrictProvisionJson(JSON.stringify(validObj));
  assert.strictEqual(resNum.ok, false);
  assert.ok(resNum.error.startsWith('INVALID_NUMERIC_ESTIMATE'));

  validObj.estimated_vram_gb = 4;
  const resValid = parseStrictProvisionJson(JSON.stringify(validObj));
  assert.strictEqual(resValid.ok, true);
  assert.strictEqual(resValid.plan.estimated_vram_gb, 4);
});

test('buildCloudFallbackPlan constructs correct fallback plan', () => {
  const fallback = buildCloudFallbackPlan('code-gen', 'Out of memory');
  assert.strictEqual(fallback.action, 'route_cloud_api');
  assert.strictEqual(fallback.engine, 'cloud-api');
  assert.ok(fallback.reasoning.includes('code-gen'));
  assert.ok(fallback.reasoning.includes('Out of memory'));
});

test('aiProvisioner - network failure handling and robust rejection logs', async () => {
  const failingCaller = async () => {
    throw new Error('Network error');
  };
  const result = await planCapabilityProvision('embedding', [], {
    callPlannerFn: failingCaller,
    maxRetries: 0
  });
  assert.equal(result.fallback, true);
  assert.equal(result.plan.action, 'route_cloud_api');
  assert.ok(result.rejection_history.length > 0);
  assert.match(result.rejection_history[0].reason, /Network error/);
});
