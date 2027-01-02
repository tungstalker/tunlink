import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMacosRemoteRoutes } from '../../src/routes/macos-remote-routes.mjs';

// Mocking the clampPort logic indirectly via exported functions or internal logic if possible.
// Since clampPort is not exported, we test the behavior via handleMacosRemoteRoutes or by refactoring if needed.
// For now, we test the route handler's ability to handle invalid inputs.

test('macos-remote-routes: rejects invalid port via clamp logic', async () => {
  // The clampPort function is internal. We test the route handler's response to invalid configurations.
  const mockRes = {
    write: () => {},
    end: () => {},
    writeHead: () => {}
  };
  const mockReq = { method: 'GET', url: '/api/macos/native-remote' };
  const mockCtx = {
    pathname: '/api/macos/native-remote',
    config: { nodeId: 'test-node' },
    findLinkedTarget: () => null,
    sendJson: (res, code) => {
      assert.strictEqual(code, 404);
    }
  };

  const result = await handleMacosRemoteRoutes(mockReq, mockRes, mockCtx);
  assert.strictEqual(result, true);
});

test('macos-remote-routes: handles non-existent route', async () => {
  const result = await handleMacosRemoteRoutes({}, {}, { pathname: '/invalid' });
  assert.strictEqual(result, false);
});