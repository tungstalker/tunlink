import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(here);
const appJs = readFileSync(join(repoRoot, 'public', 'app.js'), 'utf8');
const gtkPy = readFileSync(join(repoRoot, 'desktop', 'linux', 'tunlink-desktop-gtk.py'), 'utf8');
const serverMjs = readFileSync(join(repoRoot, 'src', 'server.mjs'), 'utf8');

function extractSlice(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, `missing marker: ${startMarker}`);
  const e = src.indexOf(endMarker, s + startMarker.length);
  assert.ok(e > s, `missing end marker: ${endMarker}`);
  return src.slice(s, e);
}

test('public/app.js exposes getDesktopBridgeLocalAgent and falls back to it in probeLocalTunLinkAgent', () => {
  assert.ok(appJs.includes('function getDesktopBridgeLocalAgent()'), 'missing getDesktopBridgeLocalAgent helper');
  const probeSlice = extractSlice(appJs, 'async function probeLocalTunLinkAgent(', 'let localBrowserAgent = null;');
  assert.ok(probeSlice.includes('getDesktopBridgeLocalAgent() || null'), 'probeLocalTunLinkAgent must fall back to desktop bridge');
});

test('public/app.js hides remote-join-swarm-banner and blocks duplicate browser-join for tunnel-ip / same-IP desktop agents', () => {
  const helperSlice = extractSlice(appJs, 'function getServerConfirmedLocalAgentNode()', 'function updateRemoteJoinSwarmBanner()');
  assert.ok(helperSlice.includes("'tunnel-ip'"), 'must check tunnel-ip viewer hint reason');
  assert.ok(helperSlice.includes("'peer-ip'"), 'must check peer-ip viewer hint reason');
  assert.ok(helperSlice.includes('viewerSameIpDesktopAgents'), 'must check viewerSameIpDesktopAgents for desktop shell');

  const bannerSlice = extractSlice(appJs, 'function updateRemoteJoinSwarmBanner()', 'function startBrowserNodeHeartbeat(');
  assert.ok(bannerSlice.includes('getDesktopBridgeLocalAgent()'), 'banner must check desktop bridge agent');
  assert.ok(bannerSlice.includes('getServerConfirmedLocalAgentNode()'), 'banner must check server-confirmed local agent');
  assert.ok(bannerSlice.includes('TunLink Desktop kết nối tới'), 'desktop fallback text should not ask user to start TunLink app');

  const quickJoinSlice = extractSlice(appJs, 'async function triggerQuickJoinCurrentSwarm()', 'let joinModalProbedAgent = null;');
  assert.ok(quickJoinSlice.includes('getServerConfirmedLocalAgentNode()'), 'triggerQuickJoinCurrentSwarm must prevent duplicate browser-join when server confirms tunnel/peer agent');

  const loginGateSlice = extractSlice(appJs, 'async function detectLoginGateSwarmState(', 'function renderDownloadModalBody(');
  assert.ok(loginGateSlice.includes("'tunnel-ip'"), 'login gate must honor tunnel-ip hint');
  assert.ok(loginGateSlice.includes('viewerSameIpDesktopAgents'), 'login gate must honor viewerSameIpDesktopAgents on desktop');
});

test('desktop/linux/tunlink-desktop-gtk.py injects localAgent into __TUNLINK_DESKTOP__ bridge', () => {
  assert.ok(gtkPy.includes('def probe_local_agent_info('), 'missing probe_local_agent_info');
  assert.ok(gtkPy.includes('localAgent: __LOCAL_AGENT_JSON__,'), 'missing localAgent field in bridge template');
  assert.ok(gtkPy.includes('.replace("__LOCAL_AGENT_JSON__", json.dumps(probe_local_agent_info(state["local_port"])))'), 'missing __LOCAL_AGENT_JSON__ injection');
});

test('src/server.mjs wires agentTunnelSessions and exposes viewerSameIpDesktopAgents', () => {
  assert.ok(serverMjs.includes('findSameIpTunnelDesktopNodes,'), 'server must import findSameIpTunnelDesktopNodes');
  const countSessions = (serverMjs.match(/agentTunnelSessions:/g) || []).length;
  assert.ok(countSessions >= 3, `expected >= 3 agentTunnelSessions usages in server.mjs, got ${countSessions}`);
  const countViewerSameIp = (serverMjs.match(/viewerSameIpDesktopAgents/g) || []).length;
  assert.ok(countViewerSameIp >= 4, `expected viewerSameIpDesktopAgents computed & returned in /api/auth/session and /api/mesh/nodes, got ${countViewerSameIp}`);
});

test('getViewerNode does not mislabel remote Hub as current machine and listens for GTK localAgent updates', () => {
  const viewerSlice = extractSlice(appJs, 'function getViewerNode(', 'function isViewingOnSameNode(');
  assert.ok(viewerSlice.includes('getDesktopBridgeLocalAgent()'), 'getViewerNode must check getDesktopBridgeLocalAgent()');
  assert.ok(viewerSlice.includes('!isLocalOrigin && !meshData?.isLocal'), 'getViewerNode must guard remote fallback');
  assert.ok(viewerSlice.includes('return null;'), 'getViewerNode must return null instead of Hub isSelf on unconfirmed remote origin');

  assert.ok(appJs.includes("'tunlink-desktop-local-agent'"), 'app.js must listen for tunlink-desktop-local-agent event');
  assert.ok(gtkPy.includes('tunlink-desktop-local-agent'), 'GTK app must dispatch tunlink-desktop-local-agent event on page loads');

  const renderSlice = extractSlice(appJs, 'const viewerNode = getViewerNode(normalized);', 'const swarmHostId = getSwarmHostNodeId();');
  assert.ok(renderSlice.includes("const viewerId = viewerNode?.nodeId || '';"), 'renderHomeMachineTiles must not fall back viewerId to selfNodeId');

  const installSh = readFileSync(join(repoRoot, 'desktop', 'linux', 'install-ubuntu-app.sh'), 'utf8');
  assert.ok(installSh.includes('data["appDir"] = app_dir'), 'install-ubuntu-app.sh must merge appDir into existing instance.json');
});
