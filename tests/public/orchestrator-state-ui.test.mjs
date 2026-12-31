import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeHandoffState,
  normalizeFailoverReason,
  buildOrchestratorStatusView,
  canOrchestratorAct
} from '../../public/orchestrator-state-ui.js';

describe('normalizeHandoffState', () => {
  it('returns inProgress=false for completed state (stuck-state regression)', () => {
    const result = normalizeHandoffState('completed');
    assert.equal(result.label, 'completed');
    assert.equal(result.inProgress, false);
  });

  it('returns inProgress=false for aborted state (stuck-state regression)', () => {
    const result = normalizeHandoffState('aborted');
    assert.equal(result.label, 'aborted');
    assert.equal(result.inProgress, false);
  });

  it('returns inProgress=true for in_progress state', () => {
    const result = normalizeHandoffState('in_progress');
    assert.equal(result.label, 'in_progress');
    assert.equal(result.inProgress, true);
  });

  it('returns inProgress=true for preparing state', () => {
    const result = normalizeHandoffState('preparing');
    assert.equal(result.label, 'preparing');
    assert.equal(result.inProgress, true);
  });

  it('normalizes spaces and hyphens to underscores', () => {
    const result = normalizeHandoffState('in progress');
    assert.equal(result.label, 'in_progress');
    assert.equal(result.inProgress, true);
  });

  it('returns unknown for undefined input', () => {
    const result = normalizeHandoffState(undefined);
    assert.equal(result.label, 'unknown');
    assert.equal(result.inProgress, false);
  });

  it('returns unknown for null input', () => {
    const result = normalizeHandoffState(null);
    assert.equal(result.label, 'unknown');
    assert.equal(result.inProgress, false);
  });

  it('returns unknown for empty string input', () => {
    const result = normalizeHandoffState('');
    assert.equal(result.label, 'unknown');
    assert.equal(result.inProgress, false);
  });

  it('returns unknown for unrecognized enum value', () => {
    const result = normalizeHandoffState('xyz_nonexistent_state');
    assert.equal(result.label, 'unknown');
    assert.equal(result.inProgress, false);
  });

  it('never yields an empty label for any input', () => {
    const inputs = [undefined, null, '', '   ', 'completed', 'in_progress', 'bad_value', '123'];
    for (const inp of inputs) {
      const result = normalizeHandoffState(inp);
      assert.ok(result.label.length > 0, `label must be non-empty for input: ${JSON.stringify(inp)}`);
    }
  });

  it('preserves raw input in result', () => {
    const result = normalizeHandoffState('in_progress');
    assert.equal(result.raw, 'in_progress');
  });

  it('handles empty string raw correctly', () => {
    const result = normalizeHandoffState('');
    assert.equal(result.raw, '');
  });
});

describe('normalizeFailoverReason', () => {
  it('returns active=false for none reason', () => {
    const result = normalizeFailoverReason('none');
    assert.equal(result.label, 'none');
    assert.equal(result.active, false);
  });

  it('returns active=true for auth_error reason', () => {
    const result = normalizeFailoverReason('auth_error');
    assert.equal(result.label, 'auth_error');
    assert.equal(result.active, true);
  });

  it('returns active=true for quota_exhausted reason', () => {
    const result = normalizeFailoverReason('quota_exhausted');
    assert.equal(result.label, 'quota_exhausted');
    assert.equal(result.active, true);
  });

  it('returns unknown for undefined input', () => {
    const result = normalizeFailoverReason(undefined);
    assert.equal(result.label, 'unknown');
    assert.equal(result.active, false);
  });

  it('returns unknown for null input', () => {
    const result = normalizeFailoverReason(null);
    assert.equal(result.label, 'unknown');
    assert.equal(result.active, false);
  });

  it('returns unknown for empty string input', () => {
    const result = normalizeFailoverReason('');
    assert.equal(result.label, 'unknown');
    assert.equal(result.active, false);
  });

  it('never yields an empty label for any input', () => {
    const inputs = [undefined, null, '', '   ', 'auth_error', 'bad_value'];
    for (const inp of inputs) {
      const result = normalizeFailoverReason(inp);
      assert.ok(result.label.length > 0, `label must be non-empty for input: ${JSON.stringify(inp)}`);
    }
  });

  it('normalizes spaces and hyphens to underscores', () => {
    const result = normalizeFailoverReason('auth error');
    assert.equal(result.label, 'auth_error');
    assert.equal(result.active, true);
  });
});

describe('buildOrchestratorStatusView', () => {
  it('returns a fully defined view model with no undefined fields', () => {
    const view = buildOrchestratorStatusView({
      handoffState: 'completed',
      failoverReason: 'none',
      activeBrainId: 'brain-1',
      ready: true,
      detail: 'All systems go'
    });
    assert.equal(typeof view.label, 'string');
    assert.equal(typeof view.detail, 'string');
    assert.equal(typeof view.canAct, 'boolean');
    assert.equal(typeof view.inProgress, 'boolean');
    assert.equal(typeof view.activeBrainId, 'string');
    assert.equal(typeof view.failoverReason, 'string');
    assert.ok(view.label.length > 0);
    assert.ok(view.detail.length > 0);
    assert.ok(view.activeBrainId.length > 0);
    assert.ok(view.failoverReason.length > 0);
  });

  it('returns canAct=true when idle and ready', () => {
    const view = buildOrchestratorStatusView({
      handoffState: 'completed',
      failoverReason: 'none',
      activeBrainId: 'brain-1',
      ready: true
    });
    assert.equal(view.canAct, true);
  });

  it('returns canAct=false when handoff is in progress', () => {
    const view = buildOrchestratorStatusView({
      handoffState: 'in_progress',
      failoverReason: 'none',
      activeBrainId: 'brain-1',
      ready: true
    });
    assert.equal(view.canAct, false);
    assert.equal(view.inProgress, true);
  });

  it('returns canAct=false when failover is active', () => {
    const view = buildOrchestratorStatusView({
      handoffState: 'completed',
      failoverReason: 'auth_error',
      activeBrainId: 'brain-1',
      ready: true
    });
    assert.equal(view.canAct, false);
  });

  it('returns canAct=false when not ready', () => {
    const view = buildOrchestratorStatusView({
      handoffState: 'completed',
      failoverReason: 'none',
      activeBrainId: 'brain-1',
      ready: false
    });
    assert.equal(view.canAct, false);
  });

  it('handles empty state object without errors', () => {
    const view = buildOrchestratorStatusView({});
    assert.equal(typeof view.label, 'string');
    assert.equal(typeof view.detail, 'string');
    assert.equal(typeof view.canAct, 'boolean');
    assert.ok(view.label.length > 0);
    assert.ok(view.detail.length > 0);
    assert.ok(view.activeBrainId.length > 0);
    assert.ok(view.failoverReason.length > 0);
  });

  it('handles undefined state without errors', () => {
    const view = buildOrchestratorStatusView(undefined);
    assert.equal(typeof view.label, 'string');
    assert.equal(typeof view.detail, 'string');
    assert.equal(typeof view.canAct, 'boolean');
    assert.ok(view.label.length > 0);
    assert.ok(view.detail.length > 0);
  });

  it('provides default detail when none is given', () => {
    const view = buildOrchestratorStatusView({
      handoffState: 'completed',
      failoverReason: 'none',
      activeBrainId: 'brain-1',
      ready: true
    });
    assert.ok(view.detail.length > 0);
    assert.ok(view.detail.includes('brain-1'));
  });

  it('provides default detail for in-progress handoff', () => {
    const view = buildOrchestratorStatusView({
      handoffState: 'in_progress',
      failoverReason: 'none',
      activeBrainId: 'brain-2',
      ready: true
    });
    assert.ok(view.detail.includes('in_progress'));
  });

  it('provides default detail for active failover', () => {
    const view = buildOrchestratorStatusView({
      handoffState: 'completed',
      failoverReason: 'quota_exhausted',
      activeBrainId: 'brain-3',
      ready: true
    });
    assert.ok(view.detail.includes('quota_exhausted'));
  });

  it('defaults activeBrainId to default when empty', () => {
    const view = buildOrchestratorStatusView({
      handoffState: 'completed',
      failoverReason: 'none',
      activeBrainId: '',
      ready: true
    });
    assert.equal(view.activeBrainId, 'default');
  });

  it('defaults activeBrainId to default when undefined', () => {
    const view = buildOrchestratorStatusView({
      handoffState: 'completed',
      failoverReason: 'none',
      ready: true
    });
    assert.equal(view.activeBrainId, 'default');
  });
});

describe('canOrchestratorAct', () => {
  it('returns true when idle and ready', () => {
    assert.equal(canOrchestratorAct({ handoffState: 'completed', failoverReason: 'none', ready: true }), true);
  });

  it('returns false when handoff in progress', () => {
    assert.equal(canOrchestratorAct({ handoffState: 'in_progress', failoverReason: 'none', ready: true }), false);
  });

  it('returns false when failover active', () => {
    assert.equal(canOrchestratorAct({ handoffState: 'completed', failoverReason: 'rate_limited', ready: true }), false);
  });

  it('returns false when not ready', () => {
    assert.equal(canOrchestratorAct({ handoffState: 'completed', failoverReason: 'none', ready: false }), false);
  });

  it('returns false for empty state', () => {
    assert.equal(canOrchestratorAct({}), false);
  });

  it('returns false for undefined state', () => {
    assert.equal(canOrchestratorAct(undefined), false);
  });
});
