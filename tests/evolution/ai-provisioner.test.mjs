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
  const mockCaller = async () => '{"action":"pull_model","model_id":"invalid-model"}';
  const result = await planCapabilityProvision('text-generation', [], {
    callPlannerFn: mockCaller,
    guardrailOptions: { ledger: { listQuarantined: () => [] } }
  });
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
