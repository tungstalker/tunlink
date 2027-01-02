import test from 'node:test';
import assert from 'node:assert/strict';
import { hitlCardStateToActions } from '../../public/provision-hitl-card.js';

test('hitlCardStateToActions maps pending state correctly', () => {
  const card = { id: 'c1', status: 'pending', capability: 'llm' };
  const res = hitlCardStateToActions(card, false);
  assert.equal(res.status, 'pending');
  assert.equal(res.disabled, false);
  assert.equal(res.canApprove, true);
  assert.equal(res.approveText, 'Duyệt tải');
});

test('hitlCardStateToActions maps submitting or non-pending state to disabled', () => {
  const card = { id: 'c2', status: 'approved', capability: 'llm' };
  const res = hitlCardStateToActions(card, false);
  assert.equal(res.disabled, true);
  assert.equal(res.canApprove, false);

  const submittingRes = hitlCardStateToActions({ id: 'c3', status: 'pending' }, true);
  assert.equal(submittingRes.disabled, true);
  assert.equal(submittingRes.approveText, 'Đang duyệt...');
});

test('hitlCardStateToActions handles missing card and unavailable node metadata', () => {
  const missingCard = hitlCardStateToActions();
  assert.equal(missingCard.status, 'pending');
  assert.equal(missingCard.disabled, false);
  assert.equal(missingCard.canApprove, true);
  assert.equal(missingCard.canReject, true);

  const unavailableNode = hitlCardStateToActions({
    id: 'c-unavailable',
    status: 'pending',
    capability: null,
    target_node_id: null,
    target_slot_id: null,
    model_id: null
  }, false);
  assert.equal(unavailableNode.status, 'pending');
  assert.equal(unavailableNode.disabled, false);
  assert.equal(unavailableNode.canApprove, true);
  assert.equal(unavailableNode.canReject, true);
});

test('hitlCardStateToActions models pending escalation and failed retry recovery', () => {
  const card = { id: 'c-retry', status: 'pending', capability: 'llm' };

  const submitting = hitlCardStateToActions(card, true);
  assert.equal(submitting.status, 'pending');
  assert.equal(submitting.disabled, true);
  assert.equal(submitting.canApprove, false);
  assert.equal(submitting.canReject, false);
  assert.equal(submitting.approveText, 'Đang duyệt...');

  const retry = hitlCardStateToActions(card, false);
  assert.equal(retry.status, 'pending');
  assert.equal(retry.disabled, false);
  assert.equal(retry.canApprove, true);
  assert.equal(retry.canReject, true);
  assert.equal(retry.approveText, 'Duyệt tải');
});
