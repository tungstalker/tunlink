import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  HITL_CARD_STATUS,
  detectMissingCapabilityTag,
  hasActiveCapabilityProvider,
  CapabilityProvisionHook
} from '../src/routing/index.mjs';
import { handleProvisionRoutes } from '../src/routes/index.mjs';
import { ProvisionModelLedger } from '../ledger/index.mjs';

const makePlan = (overrides = {}) => ({
  action: 'pull_model',
  target_node_id: 'tun-ubun-3080',
  target_slot_id: 'gpu1',
  engine: 'ollama',
  model_id: 'qwen2.5vl:3b',
  estimated_vram_gb: 4.5,
  estimated_disk_gb: 3.8,
  evict_models: [],
  reasoning: 'fits gpu1',
  ...overrides
});

describe('detectMissingCapabilityTag & hasActiveCapabilityProvider', () => {
  it('extracts normalized cap: tag from text or explicit parameter', () => {
    assert.equal(detectMissingCapabilityTag('please run cap:vision.ocr on invoice'), 'cap:vision.ocr');
    assert.equal(detectMissingCapabilityTag('hello', 'vision.ocr'), 'cap:vision.ocr');
    assert.equal(detectMissingCapabilityTag('normal chat message'), '');
  });

  it('checks roster capabilities and active ledger entries', () => {
    const ledger = new ProvisionModelLedger();
    assert.equal(hasActiveCapabilityProvider('cap:vision.ocr', { roster: [], ledger }), false);
    assert.equal(hasActiveCapabilityProvider('cap:vision.ocr', {
      roster: [{ nodeId: 'n1', online: true, capabilities: ['vision.ocr'] }],
      ledger
    }), true);

    ledger.recordModel({ node_id: 'n1', slot_id: 'gpu1', engine: 'ollama', model_id: 'qwen2.5vl:3b', status: 'active', capability: 'cap:vision.ocr' });
    assert.equal(hasActiveCapabilityProvider('cap:vision.ocr', { roster: [], ledger }), true);
  });
});

describe('CapabilityProvisionHook', () => {
  it('auto-approves <=10GB plan and supports both execute and dryRun paths', async () => {
    const ledger = new ProvisionModelLedger();
    const hook = new CapabilityProvisionHook({
      ledger,
      planFn: async () => ({ ok: true, fallback: false, approval_status: 'auto_approve', require_human_approval: false, plan: makePlan() }),
      executeFn: async (plan, ctx) => {
        ctx.ledger.recordModel({ node_id: plan.target_node_id, slot_id: plan.target_slot_id, engine: plan.engine, model_id: plan.model_id, status: 'active', capability: ctx.capability });
        return { ok: true, status: 'active', tok_per_sec: 44 };
      }
    });

    const dry = await hook.ensureCapability({ capability: 'cap:vision.ocr', dryRun: true });
    assert.equal(dry.status, 'auto_approved_dry_run');
    assert.equal(dry.dry_run, true);
    assert.equal(dry.target_slot_id, 'gpu1');

    const live = await hook.ensureCapability({ capability: 'cap:vision.ocr', dryRun: false });
    assert.equal(live.status, 'provisioned_ready');
    assert.equal(live.provisioned, true);
    assert.equal(live.tok_per_sec, 44);

    const already = await hook.ensureCapability({ capability: 'cap:vision.ocr' });
    assert.equal(already.status, 'already_available');
  });

  it('deduplicates concurrent requests for the same missing capability', async () => {
    let planCalls = 0;
    let execCalls = 0;
    const hook = new CapabilityProvisionHook({
      planFn: async () => {
        planCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        return { ok: true, fallback: false, approval_status: 'auto_approve', plan: makePlan() };
      },
      executeFn: async () => {
        execCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        return { ok: true, status: 'active', tok_per_sec: 30 };
      }
    });

    const [a, b] = await Promise.all([
      hook.ensureCapability({ capability: 'cap:vision.ocr' }),
      hook.ensureCapability({ capability: 'cap:vision.ocr' })
    ]);
    assert.equal(planCalls, 1);
    assert.equal(execCalls, 1);
    assert.equal(a.status, 'provisioned_ready');
    assert.equal(b.status, 'provisioned_ready');
    assert.equal(Boolean(a.deduped) || Boolean(b.deduped), true);
  });

  it('creates pending Web UI HITL card for >10GB model and supports approve/reject', async () => {
    let execCount = 0;
    const bigPlan = makePlan({ model_id: 'Qwen/Qwen2.5-Coder-14B-Instruct', estimated_vram_gb: 9.5, estimated_disk_gb: 14, reasoning: '14B coding model' });
    const hook = new CapabilityProvisionHook({
      planFn: async () => ({
        ok: true,
        fallback: false,
        approval_status: 'require_human_approval',
        require_human_approval: true,
        approval_channel: 'web_ui',
        approval_card: { reasons: ['Model size 14GB exceeds auto-approve limit (10GB)'] },
        plan: bigPlan
      }),
      executeFn: async () => {
        execCount += 1;
        return { ok: true, status: 'active', tok_per_sec: 28 };
      }
    });

    const pending = await hook.ensureCapability({ capability: 'cap:coding.14b', sessionId: 'sess-1' });
    assert.equal(pending.status, 'pending_human_approval');
    assert.equal(pending.approval_channel, 'web_ui');
    assert.equal(pending.card.status, HITL_CARD_STATUS.PENDING);
    assert.equal(execCount, 0);

    const approved = await hook.approveCard(pending.card.id);
    assert.equal(approved.ok, true);
    assert.equal(approved.card.status, HITL_CARD_STATUS.APPROVED);
    assert.equal(execCount, 1);

    const pending2 = await hook.ensureCapability({ capability: 'cap:coding.32b', sessionId: 'sess-2' });
    const rejected = hook.rejectCard(pending2.card.id, { sessionId: 'sess-2', reason: 'too_big' });
    assert.equal(rejected.ok, true);
    assert.equal(rejected.card.status, HITL_CARD_STATUS.REJECTED);
    assert.equal(hook.getSessionRejections('sess-2').length, 1);
  });

  it('falls back smoothly to cloud API on guardrail rejection or pull failure', async () => {
    const guardrailHook = new CapabilityProvisionHook({
      planFn: async () => ({ ok: true, fallback: true, plan: makePlan({ action: 'route_cloud_api', reasoning: 'VRAM cap' }) })
    });
    const r1 = await guardrailHook.ensureCapability({ capability: 'cap:huge.70b' });
    assert.equal(r1.status, 'fallback_cloud_api');
    assert.equal(r1.fallback, true);

    const pullFailHook = new CapabilityProvisionHook({
      planFn: async () => ({ ok: true, fallback: false, approval_status: 'auto_approve', plan: makePlan() }),
      executeFn: async () => ({ ok: false, status: 'pull_failed', reason: 'network error' })
    });
    const r2 = await pullFailHook.ensureCapability({ capability: 'cap:vision.ocr' });
    assert.equal(r2.status, 'fallback_cloud_api');
    assert.equal(r2.fallback, true);
  });
});

describe('handleProvisionRoutes integration', () => {
  it('lists pending approvals and handles approve/reject endpoints', async () => {
    const hook = new CapabilityProvisionHook({
      planFn: async () => ({
        ok: true, fallback: false, approval_status: 'require_human_approval', require_human_approval: true,
        plan: makePlan({ estimated_disk_gb: 14 })
      }),
      executeFn: async () => ({ ok: true, status: 'active', tok_per_sec: 22 })
    });
    const res1 = await hook.ensureCapability({ capability: 'cap:vision.14b', sessionId: 's-http' });
    const cardId = res1.card.id;

    const callRoute = async (method, pathname, body = {}, search = '') => {
      let captured = null;
      const matched = await handleProvisionRoutes(
        { method },
        {},
        {
          phase: 'auth',
          pathname,
          url: new URL(`http://127.0.0.1:48788${pathname}${search}`),
          provisionHook: hook,
          sendJson: (_res, status, data) => { captured = { status, data }; },
          readJsonBody: async () => body
        }
      );
      assert.equal(matched, true);
      return captured;
    };

    const listResp = await callRoute('GET', '/api/provision/approvals', {}, '?status=pending');
    assert.equal(listResp.status, 200);
    assert.equal(listResp.data.items.length, 1);
    assert.equal(listResp.data.items[0].id, cardId);

    const approveResp = await callRoute('POST', `/api/provision/approvals/${cardId}/approve`, {});
    assert.equal(approveResp.status, 200);
    assert.equal(approveResp.data.card.status, 'approved');

    const res2 = await hook.ensureCapability({ capability: 'cap:audio.large', sessionId: 's-http' });
    const rejectResp = await callRoute('POST', `/api/provision/approvals/${res2.card.id}/reject`, { sessionId: 's-http', reason: 'skip' });
    assert.equal(rejectResp.status, 200);
    assert.equal(rejectResp.data.card.status, 'rejected');
  });
});
