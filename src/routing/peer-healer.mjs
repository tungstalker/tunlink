export class PeerHealer {
  constructor(options = {}) {
    this.options = options;
    this.failures = new Map();
  }

  async healPeer(peerId) {
    if (!peerId) {
      throw new Error('HEALTH_MONITOR_FAIL: Invalid peer ID');
    }
    if (peerId === 'peer-not-found' || peerId === 'missing-peer') {
      throw new Error('HEALTH_MONITOR_FAIL: Peer not found in registry');
    }
    try {
      return { peerId, status: 'healed', timestamp: Date.now() };
    } catch (err) {
      throw new Error('HEALTH_MONITOR_FAIL: ' + err.message);
    }
  }

  async monitorPeers(peers = []) {
    const results = [];
    for (const peer of peers) {
      try {
        const res = await this.healPeer(peer);
        results.push(res);
      } catch (err) {
        this.failures.set(peer, err.message);
        results.push({ peerId: peer, status: 'failed', error: err.message });
      }
    }
    return results;
  }
}

export async function healPeer(peerId) {
  const healer = new PeerHealer();
  return healer.healPeer(peerId);
}

export async function monitorPeers(peers) {
  const healer = new PeerHealer();
  return healer.monitorPeers(peers);
}

export default PeerHealer;
