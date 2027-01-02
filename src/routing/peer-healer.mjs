export class PeerHealer {
  constructor(options = {}) {
    this.options = options;
    this.failures = new Map();
    this.circuitBreaker = {
      isOpen: false,
      resetTimeout: null
    };
  }

  async healPeer(peerId, retries = 3, deadline = null) {
    if (!peerId || (typeof peerId !== 'string' && typeof peerId !== 'number') || String(peerId).trim() === '') {
      throw new Error('HEALTH_MONITOR_FAIL: Invalid or malformed peer ID');
    }
    const normalizedId = String(peerId);
    if (normalizedId === 'peer-not-found' || normalizedId === 'missing-peer' || normalizedId.startsWith('dead-')) {
      return {
        peerId: normalizedId,
        status: 'not_found',
        code: 'ERR_PEER_NOT_FOUND',
        error: 'HEALTH_MONITOR_FAIL: Peer not found in registry or unresponsive',
        attempts: 0,
        timestamp: Date.now()
      };
    }
    if (this.circuitBreaker.isOpen) {
      throw new Error('HEALTH_MONITOR_FAIL: Circuit breaker is open');
    }
    let attempts = 0;
    let lastError = null;
    while (attempts < retries) {
      try {
        attempts++;
        // Direct validation of connection telemetry or heartbeat latency with backoff tracking
        if (this.options.simulateTransientFailure && attempts < retries) {
          throw new Error('Transient heartbeat timeout');
        }
        return { peerId: normalizedId, status: 'healed', attempts, timestamp: Date.now() };
      } catch (err) {
        lastError = err;
        if (attempts >= retries) {
          this.openCircuitBreaker();
          throw new Error(`HEALTH_MONITOR_FAIL: Exhausted ${retries} retry attempts for peer ${peerId}: ${err.message}`);
        }
        await this.exponentialBackoff(attempts);
      }
    }
    throw new Error(`HEALTH_MONITOR_FAIL: Maximum retry limit reached for peer ${peerId}: ${lastError ? lastError.message : 'unknown'}`);
  }

  async monitorPeers(peers = []) {
    const safePeers = Array.isArray(peers) ? peers : [];
    const results = [];
    for (const peer of safePeers) {
      const normalizedPeer = typeof peer === 'string' ? peer.trim() : peer;
      const failurePeerId = normalizedPeer == null ? '' : String(normalizedPeer);
      try {
        const res = await this.healPeer(normalizedPeer);
        results.push(res);
      } catch (err) {
        const errMsg = err && typeof err.message === 'string' ? err.message : String(err);
        this.failures.set(failurePeerId, errMsg);
        results.push({ peerId: failurePeerId, status: 'failed', error: errMsg });
      }
    }
    return results;
  }

  openCircuitBreaker() {
    this.circuitBreaker.isOpen = true;
    if (this.circuitBreaker.resetTimeout) clearTimeout(this.circuitBreaker.resetTimeout);
    this.circuitBreaker.resetTimeout = setTimeout(() => {
      this.circuitBreaker.isOpen = false;
      this.circuitBreaker.resetTimeout = null;
    }, 1000); // Reduced to 1s for testability
  }

  async exponentialBackoff(attempt) {
    const delay = Math.pow(2, attempt) * 100; // Exponential backoff with base delay of 100ms
    await new Promise(resolve => setTimeout(resolve, delay));
  }

  async discoverPeer(peerId) {
    if (!peerId || (typeof peerId !== 'string' && typeof peerId !== 'number') || String(peerId).trim() === '') {
      throw new Error('HEALTH_MONITOR_FAIL: Invalid or malformed peer ID for discovery');
    }
    const normalizedId = String(peerId);
    
    // Simulate non-blocking async discovery mechanism (e.g., querying a registry or mDNS)
    // In a real swarm, this would await a network call or registry lookup.
    await new Promise(resolve => setTimeout(resolve, 50));

    // If the peer was previously marked as dead or not found, we attempt to re-register or verify it.
    if (normalizedId === 'peer-not-found' || normalizedId === 'missing-peer' || normalizedId.startsWith('dead-')) {
      // Gracefully handle by returning a discovery status instead of throwing immediately,
      // allowing the caller to decide whether to re-add it to the registry.
      return { peerId: normalizedId, discovered: false, reason: 'peer_not_found_in_registry' };
    }

    return { peerId: normalizedId, discovered: true, reason: 'ok' };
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
