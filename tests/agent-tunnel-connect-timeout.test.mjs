import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DesktopOutboundTunnelClient } from '../src/agent-tunnel.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createHangingWsFactory() {
  const calls = { constructorCount: 0, closeCalls: [] };
  function FakeWs(url) {
    calls.constructorCount += 1;
    this.url = url;
    this.readyState = 0;
    this.close = () => {
      calls.closeCalls.push({ url, time: Date.now() });
      this.readyState = 3;
    };
    this.send = () => {};
    this.addEventListener = () => {};
  }
  FakeWs.CALLS = calls;
  return FakeWs;
}

describe('DesktopOutboundTunnelClient connectTimeoutMs', () => {
  let client = null;
  const makeCfg = () => ({
    nodeId: 'node-self',
    trustedPeers: {
      'peer-hub': { lanIp: '192.168.1.100', httpPort: 48788, sharedSecret: 'secret-1' }
    }
  });

  afterEach(() => {
    try { client?.stop?.(); } catch {}
    client = null;
  });

  it('defaults connectTimeoutMs to 12000 and clamps below 1000', () => {
    const FakeWs = createHangingWsFactory();
    client = new DesktopOutboundTunnelClient({ getConfig: makeCfg, wsCtor: FakeWs });
    assert.equal(client.connectTimeoutMs, 12000);
    client.stop();

    client = new DesktopOutboundTunnelClient({ getConfig: makeCfg, wsCtor: FakeWs, connectTimeoutMs: 50 });
    assert.equal(client.connectTimeoutMs, 1000);
  });

  it('aborts hanging CONNECTING socket after connectTimeoutMs and schedules reconnect', async () => {
    const FakeWs = createHangingWsFactory();
    client = new DesktopOutboundTunnelClient({
      getConfig: makeCfg,
      wsCtor: FakeWs,
      connectTimeoutMs: 1000
    });
    client.connectToPeer(
      'peer-hub',
      ['http://192.168.1.100:48788', 'http://192.168.1.101:48788'],
      'secret-1',
      0
    );
    await new Promise((r) => setTimeout(r, 1180));
    assert.ok(FakeWs.CALLS.closeCalls.length >= 1, 'Expected hanging socket to be closed');
    const st = client.connections.get('peer-hub');
    assert.ok(st, 'Expected connection state to remain tracked for reconnect');
    assert.equal(st.connectTimer, null, 'Expected connectTimer to be cleared');
    assert.ok(Boolean(st.reconnectTimer) || FakeWs.CALLS.constructorCount >= 2, 'Expected reconnect scheduled or attempted');

    client.stop();
    const afterStopCount = FakeWs.CALLS.constructorCount;
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(FakeWs.CALLS.constructorCount, afterStopCount);
  });

  it('static source guards for connectTimeoutMs & clearTimeout(st.connectTimer)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'agent-tunnel.mjs'), 'utf8');
    assert.ok(src.includes('this.connectTimeoutMs'));
    assert.ok(src.includes('st.connectTimer'));
    assert.ok(src.includes('clearTimeout(st.connectTimer)'));
  });
});
