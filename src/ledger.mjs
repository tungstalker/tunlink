import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import {
  generateWallet,
  canonicalJson,
  sha256Hex,
  signPayload,
  verifyPayloadSignature,
  deriveWalletAddress,
  walletPublicInfo
} from '../ledger/crypto-wallet.mjs';

export { generateWallet, walletPublicInfo, deriveWalletAddress, sha256Hex, canonicalJson };

export const HARDWARE_TIERS = Object.freeze({
  edge: Object.freeze({ watts: 15, amortizationPerHourUsd: 0.01, minMarginPct: 0.35 }),
  consumer_gpu: Object.freeze({ watts: 75, amortizationPerHourUsd: 0.05, minMarginPct: 0.28 }),
  workstation_gpu: Object.freeze({ watts: 250, amortizationPerHourUsd: 0.20, minMarginPct: 0.25 }),
  datacenter: Object.freeze({ watts: 400, amortizationPerHourUsd: 0.60, minMarginPct: 0.22 })
});

export const DELIVERABLE_BASE_VALUES = Object.freeze({
  classification: 10,
  extraction: 15,
  verification: 15,
  summarization: 25,
  synthesis: 50,
  code: 65,
  reasoning: 90
});

export const CRDT_ENTRY_TYPES = Object.freeze([
  'GENESIS_MINT',
  'TRANSFER',
  'ESCROW_LOCK',
  'SUBTASK_CONTRIBUTION',
  'ESCROW_SETTLE_SPLIT',
  'ESCROW_REFUND'
]);

const DEFAULT_MAP_REDUCE_STAGES = Object.freeze([
  { stageId: 'edge_filter', role: 'edge_filter', hardwareTier: 'edge', deliverableType: 'extraction', weight: 0.20 },
  { stageId: 'gpu_synthesis', role: 'gpu_synthesis', hardwareTier: 'consumer_gpu', deliverableType: 'synthesis', weight: 0.60 },
  { stageId: 'peer_verification', role: 'peer_verification', hardwareTier: 'edge', deliverableType: 'verification', weight: 0.20 }
]);

/**
 * Outcome-to-cost pricing engine combining deliverable complexity with a physical
 * kWh + hardware amortization floor so weak edge nodes earn healthy margins on
 * light tasks while heavy GPU nodes earn proportionally on complex reasoning.
 */
export function calculateFairTaskPrice({
  deliverableType = 'summarization',
  complexityScore = 50,
  hardwareTier = 'consumer_gpu',
  estimatedDurationSec = 10,
  kwhRateUsd = 0.12,
  tokenUsdRate = 0.0005
} = {}) {
  const tierSpec = HARDWARE_TIERS[hardwareTier] || HARDWARE_TIERS.consumer_gpu;
  const baseValue = DELIVERABLE_BASE_VALUES[deliverableType] ?? DELIVERABLE_BASE_VALUES.summarization;
  const durationSec = Math.max(0.2, Number(estimatedDurationSec) || 1);
  const complexity = Math.max(0, Math.min(100, Number(complexityScore) || 0));

  const energyKwh = (tierSpec.watts / 1000) * (durationSec / 3600);
  const kwhCostUsd = energyKwh * Math.max(0.01, Number(kwhRateUsd) || 0.12);
  const amortUsd = tierSpec.amortizationPerHourUsd * (durationSec / 3600);
  const usdRate = Math.max(0.00001, Number(tokenUsdRate) || 0.0005);

  const physicalCostFloor = Math.max(1, Math.ceil((kwhCostUsd + amortUsd) / usdRate));
  const outcomeValue = Math.max(1, Math.round(baseValue * (0.5 + (complexity / 100) * 1.5)));
  const minViableTokens = Math.ceil(physicalCostFloor * (1 + tierSpec.minMarginPct));
  const totalTokens = Math.max(minViableTokens, outcomeValue);
  const marginTokens = Math.max(0, totalTokens - physicalCostFloor);
  const marginPct = Number((marginTokens / Math.max(1, physicalCostFloor)).toFixed(4));

  return {
    deliverableType,
    hardwareTier: HARDWARE_TIERS[hardwareTier] ? hardwareTier : 'consumer_gpu',
    complexityScore: complexity,
    estimatedDurationSec: durationSec,
    energyKwh: Number(energyKwh.toFixed(8)),
    physicalCostFloor,
    outcomeValue,
    minViableTokens,
    marginTokens,
    marginPct,
    totalTokens
  };
}

export function decomposeMapReducePlan({
  jobId = '',
  totalBudget = 100,
  stages = DEFAULT_MAP_REDUCE_STAGES
} = {}) {
  const cleanStages = Array.isArray(stages) && stages.length > 0 ? stages : DEFAULT_MAP_REDUCE_STAGES;
  const totalWeight = cleanStages.reduce((s, st) => s + Math.max(0.01, Number(st.weight) || 0), 0);
  const budget = Math.max(cleanStages.length, Math.floor(Number(totalBudget) || 100));

  let allocated = 0;
  const planned = cleanStages.map((st, idx) => {
    const normWeight = Math.max(0.01, Number(st.weight) || 0) / totalWeight;
    const isLast = idx === cleanStages.length - 1;
    const estTokens = isLast ? Math.max(1, budget - allocated) : Math.max(1, Math.floor(budget * normWeight));
    allocated += estTokens;
    return {
      stageId: String(st.stageId || `stage-${idx + 1}`),
      role: String(st.role || st.stageId || `stage-${idx + 1}`),
      hardwareTier: st.hardwareTier || 'edge',
      deliverableType: st.deliverableType || 'processing',
      weight: Number(normWeight.toFixed(4)),
      estimatedTokens: estTokens
    };
  });

  return {
    jobId: String(jobId || ''),
    totalBudget: budget,
    stages: planned
  };
}

export function computeRevenueSplit({ lockedAmount = 0, contributions = [], feeBps = 100 } = {}) {
  const total = Math.max(0, Math.floor(Number(lockedAmount) || 0));
  const cleanFeeBps = Math.max(0, Math.min(5000, Math.floor(Number(feeBps) || 0)));
  const networkFee = total <= 1 || cleanFeeBps === 0
    ? 0
    : Math.max(0, Math.min(total - 1, Math.floor((total * cleanFeeBps) / 10000)));
  const distributable = total - networkFee;

  const list = (Array.isArray(contributions) ? contributions : [])
    .filter((c) => c && c.workerAddress && Number(c.weight) > 0);
  if (list.length === 0 || distributable <= 0) {
    return { lockedAmount: total, networkFee, distributable: 0, payouts: [] };
  }

  // Aggregate by workerAddress deterministically in case one worker completed multiple stages
  const byWorker = new Map();
  for (const c of list) {
    const addr = String(c.workerAddress);
    const prev = byWorker.get(addr) || { workerAddress: addr, weight: 0, stages: [] };
    prev.weight += Number(c.weight);
    if (c.stageId) prev.stages.push(String(c.stageId));
    byWorker.set(addr, prev);
  }

  const workers = [...byWorker.values()].sort((a, b) => a.workerAddress.localeCompare(b.workerAddress));
  const totalWeight = workers.reduce((sum, w) => sum + w.weight, 0);

  let assigned = 0;
  const payouts = workers.map((w) => {
    const exact = (distributable * w.weight) / totalWeight;
    const amount = Math.floor(exact);
    assigned += amount;
    return {
      workerAddress: w.workerAddress,
      weight: Number(w.weight.toFixed(6)),
      stages: w.stages,
      amount,
      _frac: exact - amount
    };
  });

  // Assign deterministic integer remainder by largest fractional remainder (Hamilton method)
  let remainder = distributable - assigned;
  if (remainder > 0 && payouts.length > 0) {
    const ranked = [...payouts].sort(
      (a, b) => (b._frac - a._frac) || (b.weight - a.weight) || a.workerAddress.localeCompare(b.workerAddress)
    );
    let idx = 0;
    while (remainder > 0) {
      ranked[idx % ranked.length].amount += 1;
      remainder -= 1;
      idx += 1;
    }
  }
  for (const p of payouts) delete p._frac;

  return {
    lockedAmount: total,
    networkFee,
    distributable,
    payouts
  };
}

function unsignedEntryBody(entry) {
  return {
    type: entry.type,
    nodeId: entry.nodeId,
    seq: entry.seq,
    timestamp: entry.timestamp,
    actorAddress: entry.actorAddress,
    publicKeyPem: entry.publicKeyPem,
    payload: entry.payload
  };
}

/**
 * Pure deterministic, Ed25519-signed, CRDT-mergeable Swarm Token Ledger.
 * Strictly separated from AI/LLM inference logic.
 */
export class SwarmCrdtLedger {
  constructor({
    dataDir = null,
    filename = 'swarm-crdt-ledger.json',
    nodeId = 'local-node',
    feeBps = 100,
    now = () => Date.now()
  } = {}) {
    this.dataDir = dataDir ? path.resolve(String(dataDir)) : null;
    this.filePath = this.dataDir ? path.join(this.dataDir, filename) : null;
    this.nodeId = String(nodeId || 'local-node');
    this.feeBps = Math.max(0, Math.min(5000, Math.floor(Number(feeBps) || 100)));
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.entries = new Map(); // entryId -> signedEntry
    this.vectorClock = { [this.nodeId]: 0 };
    this.state = this._emptyState();
    this._load();
  }

  _emptyState() {
    return {
      balances: {},
      locked: {},
      treasuryBalance: 0,
      escrows: {},
      stateHash: sha256Hex('empty')
    };
  }

  _load() {
    if (!this.filePath) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (parsed?.vectorClock && typeof parsed.vectorClock === 'object' && !Array.isArray(parsed.vectorClock)) {
        const forbidden = new Set([...Object.getOwnPropertyNames(Object.prototype), '__proto__', 'constructor', 'prototype']);
        for (const [nid, cnt] of Object.entries(parsed.vectorClock)) {
          if (!nid || forbidden.has(nid)) continue;
          const n = Number(cnt);
          const safe = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
          const prev = Object.prototype.hasOwnProperty.call(this.vectorClock, nid) ? (this.vectorClock[nid] || 0) : 0;
          this.vectorClock[nid] = Math.max(prev, safe);
        }
      }
      for (const entry of Array.isArray(parsed?.entries) ? parsed.entries : []) {
        if (this.verifyEntry(entry).ok) {
          this.entries.set(entry.entryId, entry);
        }
      }
      this.recomputeState();
    } catch {}
  }

  _save() {
    if (!this.filePath) return;
    try {
      const snapshot = {
        version: 1,
        nodeId: this.nodeId,
        vectorClock: this.vectorClock,
        entries: [...this.entries.values()],
        stateHash: this.state.stateHash
      };
      atomicWriteFileSync(this.filePath, JSON.stringify(snapshot, null, 2), 'utf8');
    } catch {}
  }

  verifyEntry(entry) {
    if (!entry || typeof entry !== 'object') {
      return { ok: false, code: 'MALFORMED_ENTRY', error: 'Entry is not an object.' };
    }
    if (!CRDT_ENTRY_TYPES.includes(entry.type)) {
      return { ok: false, code: 'INVALID_TYPE', error: `Unsupported entry type: ${entry.type}` };
    }
    if (typeof entry.publicKeyPem !== 'string' || typeof entry.signature !== 'string') {
      return { ok: false, code: 'MISSING_SIGNATURE', error: 'Missing Ed25519 key or signature.' };
    }
    let derivedAddr = '';
    try {
      derivedAddr = deriveWalletAddress(entry.publicKeyPem);
    } catch {
      return { ok: false, code: 'INVALID_PUBLIC_KEY', error: 'Malformed Ed25519 public key.' };
    }
    if (derivedAddr !== entry.actorAddress) {
      return { ok: false, code: 'ADDRESS_MISMATCH', error: 'actorAddress does not match publicKeyPem.' };
    }
    const unsigned = unsignedEntryBody(entry);
    const expectedId = sha256Hex(canonicalJson(unsigned));
    if (entry.entryId !== expectedId) {
      return { ok: false, code: 'ENTRY_ID_MISMATCH', error: 'entryId hash does not match unsigned payload.' };
    }
    if (!verifyPayloadSignature(entry.publicKeyPem, unsigned, entry.signature)) {
      return { ok: false, code: 'INVALID_SIGNATURE', error: 'Ed25519 signature verification failed.' };
    }
    return { ok: true };
  }

  _createSignedEntry({ wallet, type, payload }) {
    if (!wallet || !wallet.privateKeyPem || !wallet.publicKeyPem || !wallet.walletAddress) {
      throw new Error('Valid Ed25519 wallet with privateKeyPem is required.');
    }
    const nextSeq = (this.vectorClock[this.nodeId] || 0) + 1;
    this.vectorClock[this.nodeId] = nextSeq;
    const unsigned = {
      type,
      nodeId: this.nodeId,
      seq: nextSeq,
      timestamp: this.now(),
      actorAddress: wallet.walletAddress,
      publicKeyPem: wallet.publicKeyPem,
      payload
    };
    const entryId = sha256Hex(canonicalJson(unsigned));
    const signature = signPayload(wallet.privateKeyPem, unsigned);
    return {
      entryId,
      ...unsigned,
      signature
    };
  }

  _appendEntry(entry) {
    const check = this.verifyEntry(entry);
    if (!check.ok) throw new Error(check.error);
    this.entries.set(entry.entryId, entry);
    this.vectorClock[entry.nodeId] = Math.max(this.vectorClock[entry.nodeId] || 0, Number(entry.seq) || 0);
    this.recomputeState();
    this._save();
    return entry;
  }

  mintGenesis({ wallet, toAddress = '', amount = 1000, reason = 'genesis' } = {}) {
    const target = String(toAddress || wallet?.walletAddress || '');
    const amt = Math.max(1, Math.floor(Number(amount) || 0));
    const entry = this._createSignedEntry({
      wallet,
      type: 'GENESIS_MINT',
      payload: { toAddress: target, amount: amt, reason: String(reason || 'genesis') }
    });
    return this._appendEntry(entry);
  }

  transfer({ fromWallet, toAddress, amount, memo = '' } = {}) {
    const amt = Math.max(1, Math.floor(Number(amount) || 0));
    const avail = this.getBalance(fromWallet.walletAddress);
    if (avail < amt) {
      throw new Error(`Insufficient balance: have ${avail}, need ${amt}.`);
    }
    const entry = this._createSignedEntry({
      wallet: fromWallet,
      type: 'TRANSFER',
      payload: {
        fromAddress: fromWallet.walletAddress,
        toAddress: String(toAddress || ''),
        amount: amt,
        memo: String(memo || '')
      }
    });
    return this._appendEntry(entry);
  }

  lockEscrow({ requesterWallet, jobId, amount, stages = null, metadata = {} } = {}) {
    const id = String(jobId || '').trim();
    if (!id) throw new Error('jobId is required.');
    const amt = Math.max(1, Math.floor(Number(amount) || 0));
    if (this.state.escrows[id]) {
      throw new Error(`Escrow already exists for job "${id}".`);
    }
    const avail = this.getBalance(requesterWallet.walletAddress);
    if (avail < amt) {
      throw new Error(`Insufficient balance to lock escrow: have ${avail}, need ${amt}.`);
    }
    const plan = decomposeMapReducePlan({ jobId: id, totalBudget: amt, stages });
    const entry = this._createSignedEntry({
      wallet: requesterWallet,
      type: 'ESCROW_LOCK',
      payload: {
        jobId: id,
        requesterAddress: requesterWallet.walletAddress,
        amount: amt,
        stages: plan.stages,
        metadata
      }
    });
    return this._appendEntry(entry);
  }

  recordSubtaskContribution({ workerWallet, jobId, stageId, outputHash, weight = 1 } = {}) {
    const id = String(jobId || '').trim();
    const escrow = this.state.escrows[id];
    if (!escrow) throw new Error(`Escrow not found for job "${id}".`);
    if (escrow.status !== 'open') throw new Error(`Escrow for job "${id}" is ${escrow.status}.`);
    if (workerWallet.walletAddress === escrow.requesterAddress) {
      throw new Error('Requester cannot self-deal as worker on the same escrow.');
    }
    const outHash = String(outputHash || '').trim();
    if (!outHash) throw new Error('outputHash is required.');

    const entry = this._createSignedEntry({
      wallet: workerWallet,
      type: 'SUBTASK_CONTRIBUTION',
      payload: {
        jobId: id,
        stageId: String(stageId || 'default'),
        workerAddress: workerWallet.walletAddress,
        outputHash: outHash,
        weight: Math.max(0.01, Number(weight) || 1)
      }
    });
    return this._appendEntry(entry);
  }

  settleMapReduceEscrow({ authorityWallet, jobId, feeBps = this.feeBps } = {}) {
    const id = String(jobId || '').trim();
    const escrow = this.state.escrows[id];
    if (!escrow) throw new Error(`Escrow not found for job "${id}".`);
    if (escrow.status !== 'open') throw new Error(`Escrow for job "${id}" is already ${escrow.status}.`);
    if (escrow.contributions.length === 0) {
      throw new Error(`No verified subtask contributions for job "${id}".`);
    }

    const split = computeRevenueSplit({
      lockedAmount: escrow.amount,
      contributions: escrow.contributions,
      feeBps
    });
    const entry = this._createSignedEntry({
      wallet: authorityWallet,
      type: 'ESCROW_SETTLE_SPLIT',
      payload: {
        jobId: id,
        lockedAmount: escrow.amount,
        networkFee: split.networkFee,
        payouts: split.payouts
      }
    });
    return this._appendEntry(entry);
  }

  refundEscrow({ authorityWallet, jobId, reason = 'cancelled' } = {}) {
    const id = String(jobId || '').trim();
    const escrow = this.state.escrows[id];
    if (!escrow) throw new Error(`Escrow not found for job "${id}".`);
    if (escrow.status !== 'open') throw new Error(`Escrow for job "${id}" is already ${escrow.status}.`);
    const entry = this._createSignedEntry({
      wallet: authorityWallet,
      type: 'ESCROW_REFUND',
      payload: {
        jobId: id,
        reason: String(reason || 'cancelled')
      }
    });
    return this._appendEntry(entry);
  }

  /**
   * Deterministically materializes ledger state from the verified CRDT entry set.
   * Ordered by causal phase so concurrent offline merges converge identically.
   */
  recomputeState() {
    const TYPE_RANK = {
      ESCROW_LOCK: 1,
      SUBTASK_CONTRIBUTION: 2,
      ESCROW_SETTLE_SPLIT: 3,
      ESCROW_REFUND: 4,
      TRANSFER: 5
    };
    const byTimeId = (a, b) => (a.timestamp - b.timestamp) || a.entryId.localeCompare(b.entryId);
    const byCausalTimeId = (a, b) =>
      (a.timestamp - b.timestamp) ||
      ((TYPE_RANK[a.type] || 99) - (TYPE_RANK[b.type] || 99)) ||
      a.entryId.localeCompare(b.entryId);
    const all = [...this.entries.values()];

    const genesis = all.filter((e) => e.type === 'GENESIS_MINT').sort(byTimeId);
    const ops = all.filter((e) => e.type !== 'GENESIS_MINT').sort(byCausalTimeId);

    const balances = {};
    const locked = {};
    const escrows = {};
    let treasuryBalance = 0;

    const addBal = (addr, delta) => {
      if (!addr) return;
      balances[addr] = (balances[addr] || 0) + delta;
    };

    for (const e of genesis) {
      const amt = Math.max(0, Math.floor(Number(e.payload?.amount) || 0));
      addBal(e.payload?.toAddress || e.actorAddress, amt);
    }

    for (const e of ops) {
      if (e.type === 'TRANSFER') {
        const from = e.actorAddress;
        const to = String(e.payload?.toAddress || '');
        const amt = Math.max(0, Math.floor(Number(e.payload?.amount) || 0));
        if (to && amt > 0 && (balances[from] || 0) >= amt) {
          addBal(from, -amt);
          addBal(to, amt);
        }
      } else if (e.type === 'ESCROW_LOCK') {
        const jobId = String(e.payload?.jobId || '');
        const requester = e.actorAddress;
        const amt = Math.max(0, Math.floor(Number(e.payload?.amount) || 0));
        if (jobId && !escrows[jobId] && amt > 0 && (balances[requester] || 0) >= amt) {
          addBal(requester, -amt);
          locked[requester] = (locked[requester] || 0) + amt;
          escrows[jobId] = {
            jobId,
            requesterAddress: requester,
            amount: amt,
            status: 'open',
            stages: Array.isArray(e.payload?.stages) ? e.payload.stages : [],
            contributions: [],
            payouts: [],
            networkFee: 0,
            lockedAt: e.timestamp
          };
        }
      } else if (e.type === 'SUBTASK_CONTRIBUTION') {
        const jobId = String(e.payload?.jobId || '');
        const esc = escrows[jobId];
        if (!esc || esc.status !== 'open') continue;
        if (e.actorAddress === esc.requesterAddress) continue;
        esc.contributions.push({
          entryId: e.entryId,
          stageId: String(e.payload?.stageId || 'default'),
          workerAddress: e.actorAddress,
          outputHash: String(e.payload?.outputHash || ''),
          weight: Math.max(0.01, Number(e.payload?.weight) || 1),
          timestamp: e.timestamp
        });
      } else if (e.type === 'ESCROW_SETTLE_SPLIT') {
        const jobId = String(e.payload?.jobId || '');
        const esc = escrows[jobId];
        if (!esc || esc.status !== 'open') continue;
        const split = computeRevenueSplit({
          lockedAmount: esc.amount,
          contributions: esc.contributions,
          feeBps: this.feeBps
        });
        if (split.payouts.length === 0) continue;
        locked[esc.requesterAddress] = Math.max(0, (locked[esc.requesterAddress] || 0) - esc.amount);
        for (const p of split.payouts) {
          addBal(p.workerAddress, p.amount);
        }
        treasuryBalance += split.networkFee;
        esc.status = 'settled';
        esc.payouts = split.payouts;
        esc.networkFee = split.networkFee;
        esc.settledAt = e.timestamp;
      } else if (e.type === 'ESCROW_REFUND') {
        const jobId = String(e.payload?.jobId || '');
        const esc = escrows[jobId];
        if (!esc || esc.status !== 'open') continue;
        locked[esc.requesterAddress] = Math.max(0, (locked[esc.requesterAddress] || 0) - esc.amount);
        addBal(esc.requesterAddress, esc.amount);
        esc.status = 'refunded';
        esc.refundedAt = e.timestamp;
      }
    }

    const stateObj = { balances, locked, treasuryBalance, escrows };
    const stateHash = sha256Hex(canonicalJson(stateObj));
    this.state = { ...stateObj, stateHash };
    return this.state;
  }

  /**
   * CRDT state merge: verifies Ed25519 signature of every incoming entry, takes
   * the set-union of valid entries, component-wise max of vectorClock, and
   * deterministically recomputes state. Commutative, associative, idempotent.
   */
  merge(remoteSnapshot = {}) {
    const incomingEntries = Array.isArray(remoteSnapshot?.entries) ? remoteSnapshot.entries : [];
    let accepted = 0;
    const rejected = [];

    for (const entry of incomingEntries) {
      if (!entry || typeof entry !== 'object') {
        rejected.push({ entryId: null, reason: 'MALFORMED_ENTRY' });
        continue;
      }
      if (this.entries.has(entry.entryId)) continue;
      const check = this.verifyEntry(entry);
      if (!check.ok) {
        rejected.push({ entryId: entry.entryId || null, reason: check.code, error: check.error });
        continue;
      }
      this.entries.set(entry.entryId, entry);
      this.vectorClock[entry.nodeId] = Math.max(this.vectorClock[entry.nodeId] || 0, Number(entry.seq) || 0);
      accepted += 1;
    }

    if (remoteSnapshot?.vectorClock && typeof remoteSnapshot.vectorClock === 'object') {
      for (const [nid, cnt] of Object.entries(remoteSnapshot.vectorClock)) {
        this.vectorClock[nid] = Math.max(this.vectorClock[nid] || 0, Number(cnt) || 0);
      }
    }

    if (accepted > 0) {
      this.recomputeState();
      this._save();
    }

    return {
      ok: true,
      accepted,
      rejected,
      totalEntries: this.entries.size,
      stateHash: this.state.stateHash,
      vectorClock: { ...this.vectorClock }
    };
  }

  getBalance(address) {
    return Number(this.state.balances[address] || 0);
  }

  getEscrow(jobId) {
    return this.state.escrows[String(jobId || '')] || null;
  }

  exportSnapshot() {
    return {
      nodeId: this.nodeId,
      vectorClock: { ...this.vectorClock },
      entries: [...this.entries.values()],
      stateHash: this.state.stateHash
    };
  }

  getSummary() {
    return {
      nodeId: this.nodeId,
      entryCount: this.entries.size,
      vectorClock: { ...this.vectorClock },
      treasuryBalance: this.state.treasuryBalance,
      escrowCount: Object.keys(this.state.escrows).length,
      accountCount: Object.keys(this.state.balances).length,
      stateHash: this.state.stateHash
    };
  }
}
