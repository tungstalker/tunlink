import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DesktopOutboundTunnelClient } from '../src/agent-tunnel.mjs';

function makeFakeWsCtor(created) {
  return class FakeWs {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this._listeners = new Map();
      this.closed = false;
      created.push(this);
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    send() {}
    close() {
      this.closed = true;
      this.readyState = 3;
    }
    emit(type, ev = {}) {
      for (const fn of this._listeners.get(type) || []) fn(ev);
    }
  };
}

describe('DesktopOutboundTunnelClient v5.25.314 watchdog & lastWorkingUrl failover', () => {
  it('syncPeers forces reconnect and rotates candidate on rx-stale opened socket', () => {
    const created = [];
    const client = new DesktopOutboundTunnelClient({
      getConfig: () => ({
        nodeId: 'node-mac',
        trustedPeers: {
          hub: {
            nodeId: 'hub',
            sharedSecret: 'secret-1',
            remoteUrl: 'https://hub.example.com',
            tailscaleIp: '100.64.0.1',
            httpPort: 48788
          }
        }
      }),
      wsCtor: makeFakeWsCtor(created),
      pongTimeoutMs: 200
    });
    client.syncPeers();
    assert.equal(created.length, 1);
    const st = client.connections.get('hub');
    st.openedOnce = true;
    created[0].readyState = 1;
    st.lastRxAt = Date.now() - 20_000;

    client.syncPeers();
    assert.equal(created[0].closed, true);
    assert.equal(created.length, 2);
    assert.match(created[1].url, /100\.64\.0\.1:48788/);
    client.stop();
  });

  it('syncPeers forces reconnect when socket lingers in CLOSED state without reconnectTimer', () => {
    const created = [];
    const client = new DesktopOutboundTunnelClient({
      getConfig: () => ({
        nodeId: 'node-mac',
        trustedPeers: {
          hub: {
            nodeId: 'hub',
            sharedSecret: 'secret-1',
            remoteUrl: 'https://hub.example.com',
            tailscaleIp: '100.64.0.1',
            httpPort: 48788
          }
        }
      }),
      wsCtor: makeFakeWsCtor(created)
    });
    client.syncPeers();
    const st = client.connections.get('hub');
    created[0].readyState = 3;
    st.reconnectTimer = null;
    st.attemptStartedAt = Date.now() - 10_000;

    client.syncPeers();
    assert.equal(created.length, 2);
    assert.match(created[1].url, /100\.64\.0\.1:48788/);
    client.stop();
  });

  it('scheduleReconnect clears stale lastWorkingUrl after 2 consecutive unopened failures', () => {
    const created = [];
    const client = new DesktopOutboundTunnelClient({
      getConfig: () => ({ nodeId: 'node-mac' }),
      wsCtor: makeFakeWsCtor(created)
    });
    const st = {
      peerId: 'hub',
      candidates: ['https://hub.example.com', 'http://100.64.0.1:48788'],
      candIndex: 0,
      targetBase: 'https://hub.example.com',
      lastWorkingUrl: 'https://hub.example.com',
      openedOnce: false,
      consecutiveUnopenedFailures: 0,
      backoffMs: 2000,
      reconnectTimer: null
    };
    client.connections.set('hub', st);

    client.scheduleReconnect('hub', st, 'secret-1');
    clearTimeout(st.reconnectTimer);
    st.reconnectTimer = null;
    assert.equal(st.lastWorkingUrl, 'https://hub.example.com');
    assert.equal(st.consecutiveUnopenedFailures, 1);

    client.scheduleReconnect('hub', st, 'secret-1');
    clearTimeout(st.reconnectTimer);
    st.reconnectTimer = null;
    assert.equal(st.lastWorkingUrl, '');
    assert.equal(st.consecutiveUnopenedFailures, 2);
    client.stop();
  });
});
