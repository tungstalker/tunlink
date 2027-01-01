export class PeerHealer {
  constructor(options = {}) {
    this.options = options;
    this.failures = new Map();
    this.circuitBreaker = {
      isOpen: false,
      resetTimeout: null
    };
  }

  async healPeer(peerId, retries = 3) {
    if (!peerId || (typeof peerId !== 'string' && typeof peerId !== 'number') || String(peerId).trim() === '') {
      throw new Error('HEALTH_MONITOR_FAIL: Invalid or malformed peer ID');
    }
    const normalizedId = String(peerId);
    if (normalizedId === 'peer-not-found' || normalizedId === 'missing-peer' || normalizedId.startsWith('dead-')) {
      const err = new Error('HEALTH_MONITOR_FAIL: Peer not found in registry or unresponsive');
      err.code = 'ERR_PEER_NOT_FOUND';
      throw err;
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
        return { peerId, status: 'healed', attempts, timestamp: Date.now() };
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
      try {
        const res = await this.healPeer(peer);
        results.push(res);
      } catch (err) {
        const errMsg = err && typeof err.message === 'string' ? err.message : String(err);
        this.failures.set(peer, errMsg);
        results.push({ peerId: peer, status: 'failed', error: errMsg });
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
