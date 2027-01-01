import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CapabilityProvisionHook,
  HITL_CARD_STATUS,
  detectMissingCapabilityTag,
  hasActiveCapabilityProvider
} from '../../src/routing/capability-provision-hook.mjs';

test('detectMissingCapabilityTag extracts cap correctly', () => {
  assert.equal(detectMissingCapabilityTag('please use cap:llama3 for this', ''), 'cap:llama3');
  assert.equal(detectMissingCapabilityTag('', 'CAP:MISTRAL'), 'cap:mistral');
  assert.equal(detectMissingCapabilityTag('plain text', ''), '');
});

test('hasActiveCapabilityProvider checks roster and ledger correctly', () => {
  const roster = [
    { online: true, capabilities: ['cap:embedding', 'vision'] },
    { online: false, capabilities: ['cap:audio'] }
  ];
  assert.equal(hasActiveCapabilityProvider('cap:embedding', { roster }), true);
  assert.equal(hasActiveCapabilityProvider('vision', { roster }), true);
  assert.equal(hasActiveCapabilityProvider('cap:audio', { roster }), false);
  assert.equal(hasActiveCapabilityProvider('cap:missing', { roster }), false);

  const mockLedger = {
    listActive: () => [{ capability: 'cap:custom-ledger' }]
  };
  assert.equal(hasActiveCapabilityProvider('cap:custom-ledger', { roster: [], ledger: mockLedger }), true);
});

test('CapabilityProvisionHook handles already available capabilities', async () => {
  const hook = new CapabilityProvisionHook();
  const res = await hook.ensureCapability({
    capability: 'cap:vision',
    roster: [{ online: true, capabilities: ['cap:vision'] }]
  });
  assert.equal(res.status, 'already_available');
  assert.equal(res.provisioned, false);
});

test('CapabilityProvisionHook handles missing planner configuration', async () => {
  const hook = new CapabilityProvisionHook({ planFn: null });
  const res = await hook.ensureCapability({
    capability: 'cap:new-feature',
    roster: []
  });
  assert.equal(res.status, 'unavailable');
  assert.equal(res.reason, 'NO_PLANNER_CONFIGURED');
});

test('CapabilityProvisionHook handles dry run planning and execution', async () => {
  const planFn = async (cap) => ({
    plan: {
      action: 'provision',
      target_node_id: 'node-1',
      target_slot_id: 'slot-1',
      engine: 'llama.cpp',
      model_id: 'test-model',
      reasoning: 'Testing dry run'
    }
  });

  const hook = new CapabilityProvisionHook({ planFn });
  const res = await hook.ensureCapability({
    capability: 'cap:test-cap',
    roster: [],
    dryRun: true
  });

  assert.equal(res.status, 'auto_approved_dry_run');
  assert.equal(res.dry_run, true);
  assert.equal(res.model_id, 'test-model');
});

test('CapabilityProvisionHook handles HITL approval flow and card management', async () => {
  const planFn = async () => ({
    approval_status: 'require_human_approval',
    plan: {
      action: 'provision',
      target_node_id: 'node-2',
      target_slot_id: 'slot-2',
      engine: 'vllm',
      model_id: 'hitl-model',
      reasoning: 'Need approval'
    }
  });

  let cardCreatedCalled = false;
  const hook = new CapabilityProvisionHook({
    planFn,
    executeFn: async () => ({ ok: true, status: 'active', tok_per_sec: 45 }),
    onHitlCardCreated: () => { cardCreatedCalled = true; }
  });

  const res = await hook.ensureCapability({
    capability: 'cap:hitl-cap',
    roster: []
  });

  assert.equal(res.status, 'pending_human_approval');
  assert.equal(res.require_human_approval, true);
  assert.equal(cardCreatedCalled, true);

  const approvals = hook.listApprovals();
  assert.equal(approvals.length, 1);
  const cardId = approvals[0].id;

  const approvalRes = await hook.approveCard(cardId);
  assert.equal(approvalRes.ok, true);
  assert.equal(approvalRes.card.status, HITL_CARD_STATUS.APPROVED);

  const rejectedCardHook = new CapabilityProvisionHook({
    planFn,
    executeFn: async () => ({ ok: true, status: 'active' })
  });

  const res2 = await rejectedCardHook.ensureCapability({ capability: 'cap:reject-test', roster: [] });
  const cardId2 = rejectedCardHook.listApprovals()[0].id;
  const rejectRes = rejectedCardHook.rejectCard(cardId2, { reason: 'not allowed' });
  assert.equal(rejectRes.ok, true);
  assert.equal(rejectRes.card.status, HITL_CARD_STATUS.REJECTED);
  assert.equal(rejectedCardHook.getSessionRejections('default').length, 1);
});

test('CapabilityProvisionHook handles HEALTH_MONITOR_FAIL and execution errors gracefully', async () => {
  const planFn = async () => ({
    plan: {
      action: 'provision',
      target_node_id: 'node-fail',
      target_slot_id: 'slot-fail',
      engine: 'llama.cpp',
      model_id: 'fail-model',
      reasoning: 'Testing failure recovery'
    }
  });

  const executeFn = async () => {
    throw new Error('HEALTH_MONITOR_FAIL');
  };

  const hook = new CapabilityProvisionHook({ planFn, executeFn });
  const res = await hook.ensureCapability({
    capability: 'cap:failing-cap',
    roster: []
  });

  assert.equal(res.status, 'fallback_cloud_api');
  assert.equal(res.fallback, true);
  assert.equal(res.reason, 'HEALTH_MONITOR_FAIL');
});
