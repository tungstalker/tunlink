import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectOrchestratorBrain, estimateModelTierScore } from '../../src/routing/orchestrator-brain.mjs';

test('orchestrator brain selection handles unknown capabilities and by_task fallback deterministically', () => {
  const nodes = [
    {
      nodeId: 'node-1',
      online: true,
      platform: 'linux',
      active_work: { count: 0 },
      fact_sheet: {
        compute_slots: [
          {
            slot_id: 'gpu0',
            kind: 'cuda',
            engines: ['ollama'],
            loaded_models: ['qwen2.5:7b-instruct-q4_K_M'],
            vram_total_gb: 16
          }
        ]
      }
    }
  ];

  const res = selectOrchestratorBrain({
    config: { mode: 'by_task', manual_node_id: '', manual_model_id: '', manual_engine: '' },
    nodes,
    taskType: 'reasoning'
  });

  assert.equal(res.mode, 'by_task');
  assert.equal(res.node_id, 'node-1');
  assert.ok(res.score > 0);
});

test('orchestrator brain selection handles empty candidates and invalid manual pins gracefully', () => {
  const res = selectOrchestratorBrain({
    config: { mode: 'manual', manual_node_id: 'non-existent', manual_model_id: '', manual_engine: '' },
    nodes: [],
    taskType: 'general'
  });
  assert.equal(res.node_id, null);
  assert.ok(res.warning.length > 0);
});

test('orchestrator brain selection handles peer-healer incident recovery and fallback gracefully', () => {
  const nodes = [
    {
      nodeId: 'node-degraded',
      online: true,
      platform: 'linux',
      active_work: { count: 5 },
      hostSensor: { host_state: 'HEAVY_GPU' },
      fact_sheet: {
        compute_slots: [
          {
            slot_id: 'gpu0',
            kind: 'cuda',
            engines: ['ollama'],
            loaded_models: ['heavy-model:70b'],
            vram_total_gb: 24
          }
        ]
      }
    },
    {
      nodeId: 'node-fallback',
      online: true,
      platform: 'linux',
      active_work: { count: 0 },
      hostSensor: { host_state: 'IDLE' },
      fact_sheet: {
        compute_slots: [
          {
            slot_id: 'gpu0',
            kind: 'cuda',
            engines: ['ollama'],
            loaded_models: ['qwen2.5:7b-instruct-q4_K_M'],
            vram_total_gb: 16
          }
        ]
      }
    }
  ];

  const res = selectOrchestratorBrain({
    config: {
      mode: 'manual',
      manual_node_id: 'node-degraded',
      manual_model_id: 'heavy-model:70b',
      manual_engine: 'ollama'
    },
    nodes,
    taskType: 'reasoning'
  });

  assert.equal(res.fallback_used, true);
  assert.equal(res.node_id, 'node-fallback');
  assert.ok(res.warning.includes('node-degraded'));
});

test('orchestrator brain selection handles HEALTH_MONITOR_FAIL incidents and severe load gracefully', () => {
  const nodes = [
    {
      nodeId: 'node-fail-mon',
      online: true,
      platform: 'linux',
      active_work: { count: 12 },
      hostSensor: { host_state: 'HEAVY_GPU' },
      fact_sheet: {
        compute_slots: [
          {
            slot_id: 'gpu0',
            kind: 'cuda',
            engines: ['ollama'],
            loaded_models: ['heavy:70b'],
            vram_total_gb: 24
          }
        ]
      }
    },
    {
      nodeId: 'node-healthy',
      online: true,
      platform: 'linux',
      active_work: { count: 0 },
      hostSensor: { host_state: 'IDLE' },
      fact_sheet: {
        compute_slots: [
          {
            slot_id: 'gpu0',
            kind: 'cuda',
            engines: ['ollama'],
            loaded_models: ['qwen2.5:7b-instruct-q4_K_M'],
            vram_total_gb: 16
          }
        ]
      }
    }
  ];

  const res = selectOrchestratorBrain({
    config: { mode: 'by_task', manual_node_id: '', manual_model_id: '', manual_engine: '' },
    nodes,
    taskType: 'reasoning'
  });

  assert.equal(res.node_id, 'node-healthy');
  assert.ok(res.score > 0);
});

test('orchestrator brain selection handles HEALTH_MONITOR_FAIL incidents and heavy load with healthy node fallback', () => {
  const nodes = [
    {
      nodeId: 'node-fail-mon',
      online: true,
      platform: 'linux',
      active_work: { count: 12 },
      hostSensor: { host_state: 'HEAVY_GPU' },
      fact_sheet: {
        compute_slots: [
          {
            slot_id: 'gpu0',
            kind: 'cuda',
            engines: ['ollama'],
            loaded_models: ['heavy:70b'],
            vram_total_gb: 24
          }
        ]
      }
    },
    {
      nodeId: 'node-healthy',
      online: true,
      platform: 'linux',
      active_work: { count: 0 },
      hostSensor: { host_state: 'IDLE' },
      fact_sheet: {
        compute_slots: [
          {
            slot_id: 'gpu0',
            kind: 'cuda',
            engines: ['ollama'],
            loaded_models: ['qwen2.5:7b-instruct-q4_K_M'],
            vram_total_gb: 16
          }
        ]
      }
    }
  ];

  const res = selectOrchestratorBrain({
    config: { mode: 'by_task', manual_node_id: '', manual_model_id: '', manual_engine: '' },
    nodes,
    taskType: 'reasoning'
  });

  assert.equal(res.node_id, 'node-healthy');
  assert.ok(res.score > 0);
});

test('orchestrator brain selection handles peer-healer HEALTH_MONITOR_FAIL node failure and selects healthy backup node deterministically', () => {
  const nodes = [
    {
      nodeId: 'node-failed',
      online: true,
      health_monitor_fail: true,
      platform: 'linux',
      active_work: { count: 0 },
      fact_sheet: {
        compute_slots: [
          {
            slot_id: 'gpu0',
            kind: 'cuda',
            engines: ['ollama'],
            loaded_models: ['qwen2.5:7b-instruct-q4_K_M'],
            vram_total_gb: 16
          }
        ]
      }
    },
    {
      nodeId: 'node-backup',
      online: true,
      health_monitor_fail: false,
      platform: 'linux',
      active_work: { count: 0 },
      fact_sheet: {
        compute_slots: [
          {
            slot_id: 'gpu0',
            kind: 'cuda',
            engines: ['ollama'],
            loaded_models: ['qwen2.5:7b-instruct-q4_K_M'],
            vram_total_gb: 16
          }
        ]
      }
    }
  ];

  const res = selectOrchestratorBrain({
    config: { mode: 'by_task', manual_node_id: '', manual_model_id: '', manual_engine: '' },
    nodes,
    taskType: 'reasoning'
  });

  assert.equal(res.node_id, 'node-backup');
  assert.ok(res.score > 0);
});

test('orchestrator brain selection handles peer-healer HEALTH_MONITOR_FAIL and status failures gracefully', () => {
  const nodes = [
    {
      nodeId: 'node-mon-fail',
      online: true,
      health_status: 'FAIL',
      platform: 'linux',
      active_work: { count: 0 },
      fact_sheet: {
        compute_slots: [
          {
            slot_id: 'gpu0',
            kind: 'cuda',
            engines: ['ollama'],
            loaded_models: ['qwen2.5:7b-instruct-q4_K_M'],
            vram_total_gb: 16
          }
        ]
      }
    },
    {
      nodeId: 'node-healthy-peer',
      online: true,
      health_status: 'OK',
      platform: 'linux',
      active_work: { count: 0 },
      fact_sheet: {
        compute_slots: [
          {
            slot_id: 'gpu0',
            kind: 'cuda',
            engines: ['ollama'],
            loaded_models: ['qwen2.5:7b-instruct-q4_K_M'],
            vram_total_gb: 16
          }
        ]
      }
    }
  ];

  const res = selectOrchestratorBrain({
    config: { mode: 'by_task', manual_node_id: '', manual_model_id: '', manual_engine: '' },
    nodes,
    taskType: 'reasoning'
  });

  assert.equal(res.node_id, 'node-healthy-peer');
  assert.ok(res.score > 0);
});

test('orchestrator brain selection explicitly excludes nodes with HEALTH_MONITOR_FAIL status', () => {
  const nodes = [
    {
      nodeId: 'node-bad',
      online: true,
      health_status: 'HEALTH_MONITOR_FAIL',
      fact_sheet: { compute_slots: [{ slot_id: 'gpu0', kind: 'cuda', engines: ['ollama'], loaded_models: ['model-a'], vram_total_gb: 8 }] }
    },
    {
      nodeId: 'node-good',
      online: true,
      health_status: 'OK',
      fact_sheet: { compute_slots: [{ slot_id: 'gpu0', kind: 'cuda', engines: ['ollama'], loaded_models: ['model-a'], vram_total_gb: 8 }] }
    }
  ];

  const res = selectOrchestratorBrain({ nodes, taskType: 'general' });
  assert.equal(res.node_id, 'node-good');
  assert.notEqual(res.node_id, 'node-bad');
});

test('orchestrator brain selection handles offline hub-relay entries and missing local models robustly', () => {
  const nodes = [
    {
      nodeId: 'node-offline',
      online: false,
      fact_sheet: {
        compute_slots: [
          {
            slot_id: 'gpu0',
            kind: 'cuda',
            engines: ['ollama'],
            loaded_models: ['qwen2.5:7b'],
            vram_total_gb: 16
          }
        ]
      }
    },
    {
      nodeId: 'node-modelless',
      online: true,
      fact_sheet: {
        compute_slots: [
          {
            slot_id: 'gpu0',
            kind: 'cuda',
            engines: ['ollama'],
            loaded_models: [],
            vram_total_gb: 16
          }
        ]
      }
    },
    {
      nodeId: 'node-valid',
      online: true,
      fact_sheet: {
        compute_slots: [
          {
            slot_id: 'gpu0',
            kind: 'cuda',
            engines: ['ollama'],
            loaded_models: ['qwen2.5:7b-instruct-q4_K_M'],
            vram_total_gb: 16
          }
        ]
      }
    }
  ];

  const res = selectOrchestratorBrain({
    config: { mode: 'by_task', manual_node_id: '', manual_model_id: '', manual_engine: '' },
    nodes,
    taskType: 'reasoning'
  });

  assert.equal(res.node_id, 'node-valid');
  assert.ok(res.score > 0);
});

test('orchestrator brain selection handles malformed peer metadata without crashing and returns controlled empty state', () => {
  const nodes = [
    null,
    undefined,
    {
      nodeId: '',
      online: true,
      fact_sheet: null
    },
    {
      nodeId: 'node-malformed',
      online: true,
      fact_sheet: { compute_slots: 'not-an-array' },
      detected_engines: 'invalid'
    }
  ];

  const res = selectOrchestratorBrain({
    config: { mode: 'auto', manual_node_id: '', manual_model_id: '', manual_engine: '' },
    nodes,
    taskType: 'general'
  });

  assert.equal(res.node_id, null);
  assert.ok(res.warning.length > 0);
});

test('orchestrator brain selection handles defensive robustness for null and edge inputs', () => {
  const res = selectOrchestratorBrain({
    config: null,
    nodes: null,
    candidates: [],
    taskType: 'general',
    ledger: null,
    aliasStore: null
  });
  assert.equal(res.node_id, null);
  assert.equal(res.mode, 'auto');
});
