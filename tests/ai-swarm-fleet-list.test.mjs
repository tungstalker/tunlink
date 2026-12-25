import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildAiRoster } from '../src/swarm.mjs';

test('buildAiRoster hides offline nodes by default and preserves online models', () => {
  const nodes = [
    {
      nodeId: 'node-on-1',
      nodeName: 'Workstation',
      online: true,
      platform: 'linux',
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }], pulls: [] }
    },
    {
      nodeId: 'node-off-1',
      nodeName: 'Laptop-Off',
      online: false,
      platform: 'win32',
      ollama: { available: false, models: [{ name: 'qwen2.5:3b' }] }
    }
  ];
  const roster = buildAiRoster(nodes);
  assert.equal(roster.length, 1);
  assert.equal(roster[0].nodeId, 'node-on-1');
  assert.deepEqual(roster[0].models, ['qwen4:35b-a3b']);
  assert.deepEqual(roster[0].ollamaPulls, []);
});

test('buildAiRoster with includeOffline keeps offline nodes and falls back to n.models', () => {
  const nodes = [
    {
      nodeId: 'node-on-1',
      nodeName: 'Online-PC',
      online: true,
      platform: 'win32',
      ollama: { available: true, models: [], pulls: [{ model: 'gemma3:4b', status: 'pulling', percent: 40 }] },
      models: ['qwen3.5:4b'],
      activeModel: 'qwen3.5:4b'
    },
    {
      nodeId: 'node-off-1',
      nodeName: 'Offline-PC',
      online: false,
      platform: 'linux',
      models: ['qwen2.5:3b'],
      probeError: 'timeout'
    }
  ];
  const roster = buildAiRoster(nodes, { includeOffline: true });
  assert.equal(roster.length, 2);
  const onNode = roster.find((r) => r.nodeId === 'node-on-1');
  const offNode = roster.find((r) => r.nodeId === 'node-off-1');
  assert.equal(onNode.online, true);
  assert.deepEqual(onNode.models, ['qwen3.5:4b']);
  assert.equal(onNode.ollamaPulls.length, 1);
  assert.equal(offNode.online, false);
  assert.deepEqual(offNode.models, ['qwen2.5:3b']);
  assert.equal(offNode.probeError, 'timeout');
});

test('public/app.js renderMobileChatAndSwarm does not reference undefined n and caches fleetFp after render', () => {
  const src = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.equal(src.includes('renderNodeOllamaPullsHtml(n)'), false, 'must not pass undefined n');
  assert.equal(src.includes('renderNodeOllamaPullsHtml(pullSourceNode)'), true, 'must pass pullSourceNode');
  const renderIdx = src.indexOf('fleetEl.innerHTML = renderedCards;');
  const fpIdx = src.indexOf('lastAiFleetFp = fleetFp;', renderIdx);
  assert.ok(renderIdx > 0 && fpIdx > renderIdx, 'lastAiFleetFp must only update after innerHTML assignment');
  assert.match(src, /meshCtrl\s*=\s*new AbortController\(\)/);
  assert.match(src, /Swarm chưa trả dữ liệu danh sách AI/);
});

test('public/model-lab.js and public/chat.js enforce fetch timeout on list/state loaders', () => {
  const mlab = fs.readFileSync(new URL('../public/model-lab.js', import.meta.url), 'utf8');
  assert.match(mlab, /new AbortController\(\)/);
  assert.match(mlab, /Chưa tải được danh sách máy & model Local AI/);
  const chat = fs.readFileSync(new URL('../public/chat.js', import.meta.url), 'utf8');
  assert.match(chat, /stateCtrl\s*=\s*new AbortController\(\)/);
});
