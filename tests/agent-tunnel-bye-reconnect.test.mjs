import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DesktopOutboundTunnelClient } from '../src/agent-tunnel.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CANDIDATES = ['http://192.168.1.100:48788', 'http://192.168.1.101:48788'];

function makeMockWsClass() {
  const instances = [];
  class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this._listeners = { open: [], close: [], message: [], error: [] };
      this.closed = false;
      this.closeCode = null;
      this.closeReason = null;
      instances.push(this);
    }
    addEventListener(type, fn) {
      if (this._listeners[type]) this._listeners[type].push(fn);
    }
    send() {}
    close(code, reason) {
      this.closed = true;
      this.closeCode = code;
      this.closeReason = reason;
      this.readyState = 3;
      for (const fn of this._listeners.close) fn({ code, reason });
    }
    simulateOpen() {
      this.readyState = 1;
      for (const fn of this._listeners.open) fn({});
    }
    simulateMessage(obj) {
      const ev = { data: JSON.stringify(obj) };
      for (const fn of this._listeners.message) fn(ev);
    }
  }
  return { MockWebSocket, instances };
}

describe('DesktopOutboundTunnelClient bye fast-reconnect', () => {
  let client = null;
  const makeCfg = () => ({ nodeId: 'node-self', trustedPeers: {} });

  afterEach(() => {
    try { client?.stop?.(); } catch {}
    client = null;
  });

  it('defaults fastReconnectMs to 1200 and clamps below 200 to 200', () => {
    const { MockWebSocket } = makeMockWsClass();
    client = new DesktopOutboundTunnelClient({ getConfig: makeCfg, wsCtor: MockWebSocket });
    assert.equal(client.fastReconnectMs, 1200);
    client.stop();

    client = new DesktopOutboundTunnelClient({ getConfig: makeCfg, wsCtor: MockWebSocket, fastReconnectMs: 50 });
    assert.equal(client.fastReconnectMs, 200);
  });

  it('closes and schedules fast reconnect on same candIndex when opened peer sends bye', async () => {
    const { MockWebSocket, instances } = makeMockWsClass();
    client = new DesktopOutboundTunnelClient({ getConfig: makeCfg, wsCtor: MockWebSocket, fastReconnectMs: 1100 });
    client.connectToPeer('peer-hub', CANDIDATES, 'secret-1', 0);

    const ws1 = instances[0];
    ws1.simulateOpen();
    ws1.simulateMessage({ type: 'bye', reason: 'update-restart' });

    assert.equal(ws1.closed, true);
    assert.equal(ws1.closeReason, 'update-restart');
    const st = client.connections.get('peer-hub');
    assert.ok(st.reconnectTimer, 'Expected fast reconnect timer armed');
    assert.equal(st.fastReconnectOnce, false, 'fastReconnectOnce consumed immediately');

    await new Promise((r) => setTimeout(r, 1280));
    assert.equal(instances.length, 2);
    assert.ok(instances[1].url.includes('192.168.1.100:48788'), 'Should reconnect to same candIndex');
  });

  it('does not arm fastReconnectOnce if bye arrives before socket opened', () => {
    const { MockWebSocket, instances } = makeMockWsClass();
    client = new DesktopOutboundTunnelClient({ getConfig: makeCfg, wsCtor: MockWebSocket, fastReconnectMs: 1000 });
    client.connectToPeer('peer-hub', CANDIDATES, 'secret-1', 0);

    instances[0].simulateMessage({ type: 'bye', reason: 'storm' });
    const st = client.connections.get('peer-hub');
    assert.equal(st.candIndex, 0);
    assert.equal(Boolean(st.fastReconnectOnce), false);
    assert.ok(st.reconnectTimer);
  });

  it('static source check for bye fast-reconnect guards', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'agent-tunnel.mjs'), 'utf8');
    assert.ok(src.includes("msg.type === 'bye'"));
    assert.ok(src.includes('st.fastReconnectOnce'));
  });
});
