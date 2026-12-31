import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pickerPath = join(__dirname, '../../public/orchestrator-brain-picker.js');

describe('orchestrator brain picker wiring and state handling', () => {
  let source;

  before(() => {
    source = readFileSync(pickerPath, 'utf8');
  });

  it('should export expected API methods', () => {
    assert.ok(source.includes('window.TunLinkBrainPicker'), 'Should export TunLinkBrainPicker');
    assert.ok(source.includes('updateFromMesh'), 'Should have updateFromMesh method');
    assert.ok(source.includes('refresh'), 'Should have refresh method');
  });

  it('should have proper DOM ID wiring for stat-aihub elements', () => {
    assert.ok(source.includes("byId('stat-aihub')"), 'Should wire stat-aihub element');
    assert.ok(source.includes("byId('stat-aihub-warn')"), 'Should wire stat-aihub-warn element');
  });

  it('should have setTextSafe function for safe DOM updates', () => {
    assert.ok(source.includes('function setTextSafe'), 'Should define setTextSafe');
    assert.ok(source.includes('if (elNode) elNode.textContent'), 'Should check element before setting text');
  });

  it('should have proper state handling in renderLabel', () => {
    assert.ok(source.includes('function renderLabel'), 'Should define renderLabel');
    assert.ok(source.includes('state?.resolved'), 'Should handle resolved state');
    assert.ok(source.includes('state?.fallbackText'), 'Should handle fallback text');
  });

  it('should have proper event binding for profile changes', () => {
    assert.ok(source.includes("tunlink:profile-changed"), 'Should listen to profile-changed event');
    assert.ok(source.includes("tunlink:profile-session-changed"), 'Should listen to profile-session-changed event');
  });

  it('should have proper fetch state handling', () => {
    assert.ok(source.includes('async function fetchState'), 'Should define fetchState');
    assert.ok(source.includes('/api/routing/orchestrator'), 'Should call orchestrator API');
    assert.ok(source.includes('cache: \'no-store\''), 'Should use no-store cache');
  });

  it('should have proper popover handling', () => {
    assert.ok(source.includes('function openPopover'), 'Should define openPopover');
    assert.ok(source.includes('function closePopover'), 'Should define closePopover');
    assert.ok(source.includes('popoverEl'), 'Should track popover element');
  });

  it('should have proper mode definitions', () => {
    assert.ok(source.includes("'auto'"), 'Should support auto mode');
    assert.ok(source.includes("'by_task'"), 'Should support by_task mode');
    assert.ok(source.includes("'manual'"), 'Should support manual mode');
  });

  it('should have proper initialization', () => {
    assert.ok(source.includes('function init'), 'Should define init function');
    assert.ok(source.includes('DOMContentLoaded'), 'Should handle DOMContentLoaded');
  });

  it('should have proper error handling in fetch', () => {
    assert.ok(source.includes('catch (err)'), 'Should catch fetch errors');
    assert.ok(source.includes('Mất kết nối'), 'Should show connection error message');
  });

  it('should have proper save button handling', () => {
    assert.ok(source.includes('saveBtn.disabled'), 'Should disable save button during save');
    assert.ok(source.includes('aria-busy'), 'Should set aria-busy during save');
  });

  it('should have proper candidate handling', () => {
    assert.ok(source.includes('data.candidates'), 'Should access candidates from data');
    assert.ok(source.includes('Array.isArray(data.candidates)'), 'Should check if candidates is array');
  });

  it('should have proper profile session handling', () => {
    assert.ok(source.includes('TunLinkProfileSession'), 'Should use TunLinkProfileSession');
    assert.ok(source.includes('getAuthHeaders'), 'Should get auth headers');
    assert.ok(source.includes('getActiveProfile'), 'Should get active profile');
  });

  it('should have proper request ID tracking for race conditions', () => {
    assert.ok(source.includes('activeFetchRequestId'), 'Should track request ID');
    assert.ok(source.includes('currentRequestId !== activeFetchRequestId'), 'Should check request ID for race conditions');
  });

  it('should have proper mode selection UI', () => {
    assert.ok(source.includes('tl-brain-opt'), 'Should have mode option class');
    assert.ok(source.includes('tl-brain-select'), 'Should have select class');
    assert.ok(source.includes('is-active'), 'Should have active state class');
  });

  it('should have proper manual node selection', () => {
    assert.ok(source.includes('manual_node_id'), 'Should handle manual_node_id');
    assert.ok(source.includes('manual_engine'), 'Should handle manual_engine');
    assert.ok(source.includes('manual_model_id'), 'Should handle manual_model_id');
  });

  it('should have proper PATCH request for saving', () => {
    assert.ok(source.includes("method: 'PATCH'"), 'Should use PATCH method');
    assert.ok(source.includes('/api/routing/orchestrator'), 'Should call orchestrator API');
  });

  it('should have proper close on outside click', () => {
    assert.ok(source.includes('!popoverEl.contains(ev.target)'), 'Should check if click is outside popover');
    assert.ok(source.includes('closePopover'), 'Should call closePopover');
  });

  it('should have proper style injection', () => {
    assert.ok(source.includes('tl-brain-picker-style'), 'Should have style ID');
    assert.ok(source.includes('document.head.appendChild'), 'Should append style to head');
  });

  it('should have proper anchor positioning', () => {
    assert.ok(source.includes('getBoundingClientRect'), 'Should use getBoundingClientRect');
    assert.ok(source.includes('window.innerHeight'), 'Should use window.innerHeight');
    assert.ok(source.includes('window.innerWidth'), 'Should use window.innerWidth');
  });
});
