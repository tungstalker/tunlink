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
