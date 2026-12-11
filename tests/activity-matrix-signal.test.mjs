import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ActivityMatrix } from '../src/activity-matrix.mjs';
import { isAllowedPortalSlotApiPath, isAllowedGatewayApiPath } from '../src/slots.mjs';

test('ActivityMatrix does not emit Strata no-signal alert when machine runs Ollama or auto with Ollama available', () => {
  const matrix = new ActivityMatrix();
  const baseNode = {
    nodeId: 'node-3080',
    nodeName: 'tun-ubun-3080',
    online: true,
    platform: 'linux',
    ollama: {
      available: true,
      models: [{ name: 'qwen4:35b-a3b' }],
      loadedModels: []
    },
    strata: {
      available: false,
      installed: true,
      starting: false,
      models: []
    }
  };

  for (const pref of ['ollama', 'auto']) {
    const snap = matrix.getSnapshot([{ ...baseNode, preferredLocalEngine: pref }], { activeApiCount: 0, apiProviders: [] });
    const mn = snap.nodes.find((n) => n.nodeId === 'node-3080');
    assert.ok(mn);
    assert.equal(mn.signalHealth.status, 'ok', `Node should be ok under preferredLocalEngine=${pref}`);
    const strataSvc = mn.aiServices.find((s) => s.id === 'strata-ai');
    assert.ok(strataSvc);
    assert.equal(strataSvc.signalHealth.status, 'ok');
    assert.equal(snap.signalAlerts.filter((a) => a.serviceId === 'strata-ai').length, 0);
  }
});

test('ActivityMatrix alerts when Strata is preferred and down, and suppresses false Ollama alert when Strata is active', () => {
  const matrix = new ActivityMatrix();

  // Case 1: User explicitly prefers Strata while Strata is stopped -> should alert
  const snapStrataDown = matrix.getSnapshot([
    {
      nodeId: 'node-1',
      nodeName: 'strata-box',
      online: true,
      preferredLocalEngine: 'strata',
      ollama: { available: false, models: [], loadedModels: [] },
      strata: { available: false, installed: true, starting: false, models: [] }
    }
  ], { activeApiCount: 0, apiProviders: [] });
  assert.equal(snapStrataDown.signalAlerts.some((a) => a.serviceId === 'strata-ai' && a.status === 'no-signal'), true);

  // Case 2: Machine explicitly runs Strata while Ollama happens to be installed & stopped -> no false Ollama alert
  const snapStrataUp = matrix.getSnapshot([
    {
      nodeId: 'node-2',
      nodeName: 'strata-active-box',
      online: true,
      preferredLocalEngine: 'strata',
      ollama: { available: false, models: [{ name: 'qwen3:8b' }], loadedModels: [] },
      strata: { available: true, installed: true, starting: false, activeModel: 'strata-model', models: [] }
    }
  ], { activeApiCount: 0, apiProviders: [] });
  const mn2 = snapStrataUp.nodes.find((n) => n.nodeId === 'node-2');
  assert.equal(mn2.signalHealth.status, 'ok');
  assert.equal(snapStrataUp.signalAlerts.filter((a) => a.serviceId === 'local-ai').length, 0);
});

test('slots portal proxy allows GĐ 1-5 & Self-Evolve routes while keeping gateway routes strict', () => {
  const routes = [
    '/api/learning/stats',
    '/api/bandit/state',
    '/api/memory/state',
    '/api/skills/suggestions',
    '/api/dataset/state',
    '/api/lora/state',
    '/api/evolve/state'
  ];
  for (const r of routes) {
    assert.equal(isAllowedPortalSlotApiPath(r), true, `Portal slot should allow ${r}`);
    assert.equal(isAllowedGatewayApiPath(r), false, `Gateway should still reject ${r}`);
  }
});
