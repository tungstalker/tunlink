import { collectNodeExternalModelsAndEngines, filterSwarmMachinesForExternalApi } from '../../src/routing/ext-api-pacer.mjs';
import assert from 'node:assert/strict';

// Test collectNodeExternalModelsAndEngines
function testCollectNodeExternalModelsAndEngines() {
  const node = {
    ollama: { available: true, models: ['model1', 'model2'] },
    magnitude: { available: true, models: ['model3'] }
  };
  const result = collectNodeExternalModelsAndEngines(node);
  assert.strictEqual(result.models.length, 3);
  assert.strictEqual(result.engines.ollama, true);
  assert.strictEqual(result.engines.magnitude, true);
}

// Test filterSwarmMachinesForExternalApi
function testFilterSwarmMachinesForExternalApi() {
  const nodes = [
    { nodeId: 'node1', isSelf: true },
    { nodeId: 'node2', viaHub: true, swarmId: 'swarm1' },
    { nodeId: 'node3', swarmId: 'swarm2' }
  ];
  const config = {};
  const activeSwarmId = 'swarm1';
  const result = filterSwarmMachinesForExternalApi(nodes, config, activeSwarmId);
  assert.strictEqual(result.length, 2);
  assert.strictEqual(result[0].nodeId, 'node1');
  assert.strictEqual(result[1].nodeId, 'node2');
}

// Run tests
testCollectNodeExternalModelsAndEngines();
testFilterSwarmMachinesForExternalApi();