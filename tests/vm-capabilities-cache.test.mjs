import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectHostVmCapabilities,
  invalidateVmCapabilitiesCache
} from '../src/vm-manager.mjs';

test('detectHostVmCapabilities caches probes and invalidateVmCapabilitiesCache clears cache', async () => {
  invalidateVmCapabilitiesCache();
  const c1 = await detectHostVmCapabilities({ force: true });
  assert.ok(Array.isArray(c1.engines));
  assert.equal(typeof c1.canCreateVm, 'boolean');

  const c2 = await detectHostVmCapabilities();
  assert.strictEqual(c2, c1, 'second call within TTL should return cached capability snapshot');

  invalidateVmCapabilitiesCache();
  const c3 = await detectHostVmCapabilities();
  assert.notStrictEqual(c3, c1, 'call after invalidation should re-probe capabilities');
});
