import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HITL_CARD_STATUS,
  CAPABILITY_TAG_RE,
  detectMissingCapabilityTag,
  hasActiveCapabilityProvider,
  CapabilityProvisionHook
} from '../../src/routing/capability-provision-hook.mjs';

test('detectMissingCapabilityTag handles explicit capability and text extraction', () => {
  assert.strictEqual(detectMissingCapabilityTag('Please run cap:llama3 on this', ''), 'cap:llama3');
  assert.strictEqual(detectMissingCapabilityTag('no tag here', 'cap:Mistral-7b'), 'cap:mistral-7b');
  assert.strictEqual(detectMissingCapabilityTag('no tag here', 'codellama'), 'cap:codellama');
  assert.strictEqual(detectMissingCapabilityTag('no tag anywhere', ''), '');
});

test('hasActiveCapabilityProvider validates roster and ledger correctly', () => {
  const roster = [
    { online: false, capabilities: ['cap:llama3'] },
    { online: true, capabilities: ['cap:mistral-7b', 'coder'] }
  ];
  const ledger = {
    listActive() {
      return [{ capability: 'cap:llama3' }];
    }
  };

  // Ledger has cap:llama3 active
  assert.strictEqual(hasActiveCapabilityProvider('cap:llama3', { roster, ledger }), true);
  // Roster has cap:mistral-7b online
  assert.strictEqual(hasActiveCapabilityProvider('cap:mistral-7b', { roster, ledger }), true);
  // Bare capability match in roster ('coder' matches via cleanBare or direct)
  assert.strictEqual(hasActiveCapabilityProvider('coder', { roster, ledger }), true);
  // Missing capability
  assert.strictEqual(hasActiveCapabilityProvider('cap:nonexistent', { roster, ledger }), false);
  // Empty capability returns true
  assert.strictEqual(hasActiveCapabilityProvider('', { roster, ledger }), true);
});

test('CapabilityProvisionHook ensures capability when already available', async () => {
  const hook = new CapabilityProvisionHook();
  const res = await hook.ensureCapability({
    capability: 'cap:llama3',
    roster: [{ online: true, capabilities: ['cap:llama3'] }]
  });
  assert.strictEqual(res.status, 'already_available');
  assert.strictEqual(res.provisioned, false);
});

test('CapabilityProvisionHook returns unavailable when no planner configured', async () => {
  const hook = new CapabilityProvisionHook();
  const res = await hook.ensureCapability({
    capability: 'cap:llama3',
    roster: []
  });
  assert.strictEqual(res.status, 'unavailable');
  assert.strictEqual(res.reason, 'NO_PLANNER_CONFIGURED');
});

test('CapabilityProvisionHook handles dry run successfully', async () => {
  const planFn = async () => ({
    plan: {
      target_node_id: 'node-1',
      target_slot_id: 'slot-1',
      engine: 'ollama',
      model_id: 'llama3:8b'
    }
  });
  const hook = new CapabilityProvisionHook({ planFn });
  const res = await hook.ensureCapability({
    capability: 'cap:llama3',
    roster: [],
    dryRun: true
  });
  assert.strictEqual(res.status, 'auto_approved_dry_run');
  assert.strictEqual(res.dry_run, true);
  assert.strictEqual(res.model_id, 'llama3:8b');
});

test('CapabilityProvisionHook executes provisioning when planned', async () => {
  const planFn = async () => ({
    plan: {
      target_node_id: 'node-1',
      target_slot_id: 'slot-1',
      engine: 'ollama',
      model_id: 'llama3:8b'
    }
  });
  const executeFn = async () => ({
    ok: true,
    status: 'active',
    tok_per_sec: 42.5
  });
  const hook = new CapabilityProvisionHook({ planFn, executeFn });
  const res = await hook.ensureCapability({
    capability: 'cap:llama3',
    roster: []
  });
  assert.strictEqual(res.status, 'provisioned_ready');
  assert.strictEqual(res.provisioned, true);
  assert.strictEqual(res.tok_per_sec, 42.5);
});

test('CapabilityProvisionHook handles HITL approval flow and card management', async () => {
  let cardCreatedCalled = false;
  const planFn = async () => ({
    approval_status: 'require_human_approval',
    approval_card: { reasons: ['High resource usage'] },
    plan: {
      target_node_id: 'node-1',
      target_slot_id: 'slot-1',
      engine: 'ollama',
      model_id: 'heavy-model'
    }
  });
  const executeFn = async () => ({
    ok: true,
    status: 'active'
  });

  const hook = new CapabilityProvisionHook({
    planFn,
    executeFn,
    onHitlCardCreated: () => { cardCreatedCalled = true; }
  });

  const res = await hook.ensureCapability({
    capability: 'cap:heavy',
    roster: [],
    sessionId: 'sess-123'
  });

  assert.strictEqual(res.status, 'pending_human_approval');
  assert.strictEqual(res.require_human_approval, true);
  assert.strictEqual(cardCreatedCalled, true);

  const approvals = hook.listApprovals();
  assert.strictEqual(approvals.length, 1);
  const cardId = approvals[0].id;

  const fetched = hook.getApproval(cardId);
  assert.strictEqual(fetched.id, cardId);
  assert.strictEqual(fetched.status, HITL_CARD_STATUS.PENDING);

  // Test rejection
  const rejRes = hook.rejectCard(cardId, { sessionId: 'sess-123', reason: 'declined' });
  assert.strictEqual(rejRes.ok, true);
  assert.strictEqual(rejRes.card.status, HITL_CARD_STATUS.REJECTED);
  assert.deepStrictEqual(hook.getSessionRejections('sess-123').length, 1);
});

test('CapabilityProvisionHook approval execution', async () => {
  const planFn = async () => ({
    approval_status: 'require_human_approval',
    plan: {
      target_node_id: 'node-1',
      engine: 'ollama',
      model_id: 'model-x'
    }
  });
  const executeFn = async () => ({
    ok: true,
    status: 'active'
  });

  const hook = new CapabilityProvisionHook({ planFn, executeFn });
  await hook.ensureCapability({ capability: 'cap:x', roster: [] });

  const [card] = hook.listApprovals();
  const approveRes = await hook.approveCard(card.id);
  assert.strictEqual(approveRes.ok, true);
  assert.strictEqual(approveRes.card.status, HITL_CARD_STATUS.APPROVED);
});
