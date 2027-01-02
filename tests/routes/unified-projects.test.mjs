import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUnifiedProjectsList, handleUnifiedProjectsRoutes } from '../../src/routes/unified-projects.mjs';

test('buildUnifiedProjectsList handles empty and malformed inputs gracefully', () => {
  const res = buildUnifiedProjectsList({
    nodes: [null, 'invalid', { nodeId: 'n1', projects: [null, { id: 'p1', name: 'Proj 1' }] }],
    localProjects: [null, { id: 'p2', name: 'Local Proj' }],
    selfNodeId: 'n1',
    selfNodeName: 'Node One',
    orchestrationRuns: [null, { projectId: 'p3', projectName: 'Orch Proj' }]
  });
  assert.ok(Array.isArray(res));
  assert.ok(res.length >= 2);
});

test('handleUnifiedProjectsRoutes correctly processes requests', async () => {
  let sentStatus = 0;
  let sentBody = null;
  const req = { method: 'GET' };
  const res = {
    writeHead: () => {},
    end: (body) => { sentBody = JSON.parse(body); }
  };
  const ctx = {
    pathname: '/api/projects/unified',
    sendJson: (r, status, data) => {
      sentStatus = status;
      sentBody = data;
    },
    getLinkedNodes: async () => [{ nodeId: 'peer1', nodeName: 'Peer', online: true, projects: [{ id: 'peer-proj' }] }],
    config: { nodeId: 'self1', nodeName: 'Self', projects: [{ id: 'local-proj' }] }
  };
  const handled = await handleUnifiedProjectsRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentStatus, 200);
  assert.strictEqual(sentBody.ok, true);
  assert.ok(Array.isArray(sentBody.projects));
});
