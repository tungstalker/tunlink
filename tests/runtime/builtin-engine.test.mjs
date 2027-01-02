import test from 'node:test';
import assert from 'node:assert/strict';
import { BuiltinEngineManager, validateBuiltinModelPath } from '../../src/runtime/builtin-engine.mjs';

test('BuiltinEngineManager lifecycle operations', async () => {
  const fakeProc = {
    pid: 123,
    on: (ev, cb) => {},
    kill: () => {}
  };
  const mgr = new BuiltinEngineManager({
    spawnFn: () => fakeProc,
    storage: [{ mount: '/models', allow_models: true }],
    allowedRoots: ['/models']
  });
  const start = mgr.startSlot({ slotId: 's1', modelPath: '/models/m.gguf', port: 11438 });
  assert.equal(start.ok, true);
  assert.equal(start.slotId, 's1');
  const status = mgr.getSlotStatus('s1');
  assert.equal(status.status, 'running');
  const stopped = await mgr.stopSlot('s1');
  assert.equal(stopped.ok, true);
  assert.equal(mgr.getSlotStatus('s1'), null);
});

test('BuiltinEngineManager rejects invalid model path when no allow roots', () => {
  const mgr = new BuiltinEngineManager({ storage: [], allowedRoots: [] });
  const res = mgr.startSlot({ slotId: 's2', modelPath: '/tmp/x.gguf' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'NO_ALLOW_MODELS_ROOT');
});

test('BuiltinEngineManager rejects unsafe public bind', () => {
  const mgr = new BuiltinEngineManager({ storage: [{ mount: '/models', allow_models: true }], allowedRoots: ['/models'] });
  const res = mgr.startSlot({ slotId: 's3', modelPath: '/models/m.gguf', host: '0.0.0.0' });
  assert.equal(res.ok, false);
});

test('validateBuiltinModelPath returns NO_ALLOW_MODELS_ROOT without roots', () => {
  const r = validateBuiltinModelPath('/models/m.gguf', { storage: [], allowedRoots: [] });
  assert.equal(r.allowed, false);
  assert.equal(r.code, 'NO_ALLOW_MODELS_ROOT');
});

test('BuiltinEngineManager handles spawn failure', () => {
  const mgr = new BuiltinEngineManager({
    spawnFn: () => { throw new Error('boom'); },
    storage: [{ mount: '/models', allow_models: true }],
    allowedRoots: ['/models']
  });
  const res = mgr.startSlot({ slotId: 's4', modelPath: '/models/m.gguf' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'SPAWN_FAILED');
});
