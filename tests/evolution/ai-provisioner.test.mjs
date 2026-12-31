import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProvisionPrompt,
  parseStrictProvisionJson,
  buildCloudFallbackPlan,
  createTier1SwarmCaller,
  planCapabilityProvision,
  PROVISION_PLAN_KEYS
} from '../../src/evolution/ai-provisioner.mjs';

test('AI Provisioner tests', async (t) => {
  await t.test('buildProvisionPrompt includes keys and missing capability', () => {
    const prompt = buildProvisionPrompt('custom-embedding', [{ nodeId: 'node-1' }]);
    assert.ok(prompt.includes('custom-embedding'));
    for (const key of PROVISION_PLAN_KEYS) {
      assert.ok(prompt.includes(key));
    }
  });

  await t.test('parseStrictProvisionJson handles valid JSON and missing keys', () => {
    const validObj = {
      action: 'pull_model',
      target_node_id: 'node-1',
      target_slot_id: 'slot-1',
      engine: 'splash',
      model_id: 'mlx-community/Qwen4-35B-A3B-4bit',
      estimated_vram_gb: 12,
      estimated_disk_gb: 15,
      evict_models: [],
      reasoning: 'Need model'
    };
    const res = parseStrictProvisionJson(JSON.stringify(validObj));
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.plan.action, 'pull_model');

    const invalid = parseStrictProvisionJson('{"action": "pull_model"}');
    assert.strictEqual(invalid.ok, false);
  });

  await t.test('buildCloudFallbackPlan generates route_cloud_api', () => {
    const fallback = buildCloudFallbackPlan('test-cap', 'out of memory');
    assert.strictEqual(fallback.action, 'route_cloud_api');
    assert.strictEqual(fallback.engine, 'cloud-api');
  });
});
