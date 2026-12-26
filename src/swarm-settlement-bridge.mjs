import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';
import { DEFAULT_ANCHOR_FILENAME } from '../ledger/survival-ledger.mjs';
import {
  SUPPORTED_SETTLEMENT_RAILS,
  normalizeSettlementRail,
  DEFAULT_TOKEN_USD_RATE,
  USDC_DECIMALS
} from './swarm-economy-gateway.mjs';

const MICRO_SCALE = 10 ** USDC_DECIMALS;

function finiteNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function hashPairSorted(a, b) {
  const left = String(a);
  const right = String(b);
  return left <= right ? sha256(`${left}:${right}`) : sha256(`${right}:${left}`);
}

export function hashClaimLeaf({
  claimId = '',
  walletAddress = '',
  destinationAddress = '',
  rail = 'base-sepolia',
  amountTla = 0,
  amountUsdcMicro = 0
} = {}) {
  const canonical = JSON.stringify({
    amountTla: Math.floor(Number(amountTla) || 0),
    amountUsdcMicro: Math.floor(Number(amountUsdcMicro) || 0),
    claimId: String(claimId || ''),
    destinationAddress: String(destinationAddress || ''),
    rail: String(rail || 'base-sepolia').toLowerCase(),
    walletAddress: String(walletAddress || '')
  });
  return sha256(`TLA_CLAIM_V1:${canonical}`);
}

export function buildMerkleTree(leaves = []) {
  const cleanLeaves = Array.isArray(leaves) ? leaves.map((l) => String(l)) : [];
  if (cleanLeaves.length === 0) {
    return { root: '', levels: [], proofs: [] };
  }
  const levels = [cleanLeaves];
  while (levels[levels.length - 1].length > 1) {
    const cur = levels[levels.length - 1];
    const next = [];
    for (let i = 0; i < cur.length; i += 2) {
      const a = cur[i];
      const b = i + 1 < cur.length ? cur[i + 1] : cur[i];
      next.push(hashPairSorted(a, b));
    }
    levels.push(next);
  }

  const proofs = cleanLeaves.map((_, leafIdx) => {
    const proof = [];
    let idx = leafIdx;
    for (let lvl = 0; lvl < levels.length - 1; lvl += 1) {
      const layer = levels[lvl];
      const siblingIdx = idx % 2 === 0 ? idx + 1 : idx - 1;
      const sibling = siblingIdx < layer.length ? layer[siblingIdx] : layer[idx];
      proof.push(sibling);
      idx = Math.floor(idx / 2);
    }
    return proof;
  });

  return {
    root: levels[levels.length - 1][0],
    levels,
    proofs
  };
}

export function verifyMerkleProof({ leafHash = '', proof = [], root = '' } = {}) {
  if (!leafHash || !root || !Array.isArray(proof)) return false;
  let acc = String(leafHash);
  for (const sibling of proof) {
    acc = hashPairSorted(acc, String(sibling));
  }
  return acc === String(root);
}

export function readLedgerAnchor(dataDir = DATA_DIR) {
  const anchorPath = path.join(path.resolve(dataDir || DATA_DIR), DEFAULT_ANCHOR_FILENAME);
  try {
    if (!fs.existsSync(anchorPath)) {
      return { found: false, path: DEFAULT_ANCHOR_FILENAME, height: 0, blockHash: '', stateHash: '' };
    }
    const parsed = JSON.parse(fs.readFileSync(anchorPath, 'utf8'));
    return {
      found: true,
      path: DEFAULT_ANCHOR_FILENAME,
      height: Number(parsed?.height || 0),
      blockHash: String(parsed?.blockHash || ''),
      stateHash: String(parsed?.stateHash || ''),
      updatedAt: parsed?.updatedAt || ''
    };
  } catch {
    return { found: false, path: DEFAULT_ANCHOR_FILENAME, height: 0, blockHash: '', stateHash: '' };
  }
}

export const SETTLEMENT_CONTRACT_SPEC = Object.freeze({
  contractName: 'TunLinkMerkleClaim',
  status: 'spec_only_not_deployed',
  custodial: false,
  fiatEnabled: false,
  networkMode: 'testnet',
  dryRunOnly: true,
  abiDocPath: 'docs/contracts/SETTLEMENT_ESCROW_ABI.json',
  targetRails: Object.values(SUPPORTED_SETTLEMENT_RAILS).filter((r) => r.networkMode === 'testnet')
});

export class SwarmSettlementBridge {
  constructor({
    dataDir = DATA_DIR,
    tokenUsdRate = DEFAULT_TOKEN_USD_RATE,
    maxBatches = 100
  } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.storePath = path.join(this.dataDir, 'swarm-settlement-bridge.json');
    const rate = finiteNumber(tokenUsdRate, DEFAULT_TOKEN_USD_RATE);
    this.tokenUsdRate = Math.max(0.00001, rate > 0 ? rate : DEFAULT_TOKEN_USD_RATE);
    this.maxBatches = Math.max(20, Math.floor(finiteNumber(maxBatches, 100)));
    this.state = this._load();
  }

  _defaultState() {
    return {
      batches: [],
      claimedKeys: [],
      stats: {
        batchesCreated: 0,
        claimsVerified: 0,
        totalClaimedUsdcMicro: 0
      }
    };
  }

  _load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      return {
        batches: Array.isArray(parsed?.batches) ? parsed.batches.slice(0, this.maxBatches) : [],
        claimedKeys: Array.isArray(parsed?.claimedKeys) ? parsed.claimedKeys.slice(-5000) : [],
        stats: {
          batchesCreated: Math.max(0, Math.floor(finiteNumber(parsed?.stats?.batchesCreated, 0))),
          claimsVerified: Math.max(0, Math.floor(finiteNumber(parsed?.stats?.claimsVerified, 0))),
          totalClaimedUsdcMicro: Math.max(0, Math.floor(finiteNumber(parsed?.stats?.totalClaimedUsdcMicro, 0)))
        }
      };
    } catch {
      return this._defaultState();
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    const tmp = `${this.storePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.storePath);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }

  getStatus() {
    const anchor = readLedgerAnchor(this.dataDir);
    return {
      ok: true,
      custodial: false,
      fiatEnabled: false,
      networkMode: 'testnet',
      dryRunOnly: true,
      tokenUsdRate: this.tokenUsdRate,
      anchor,
      contractSpec: SETTLEMENT_CONTRACT_SPEC,
      stats: {
        ...this.state.stats,
        totalClaimedUsdc: Number((this.state.stats.totalClaimedUsdcMicro / MICRO_SCALE).toFixed(USDC_DECIMALS))
      },
      batchesCount: this.state.batches.length
    };
  }

  listBatches(limit = 20) {
    const cap = Math.max(1, Math.min(this.maxBatches, Number(limit) || 20));
    return this.state.batches.slice(0, cap).map((b) => ({
      id: b.id,
      rail: b.rail,
      networkMode: b.networkMode,
      status: b.status,
      merkleRoot: b.merkleRoot,
      anchor: b.anchor,
      claimsCount: b.claims.length,
      claimedCount: b.claims.filter((c) => c.status === 'claimed_dryrun').length,
      totalUsdc: Number((b.totalUsdcMicro / MICRO_SCALE).toFixed(USDC_DECIMALS)),
      createdAt: b.createdAt
    }));
  }

  createBatch({ claims = [], rail = 'base-sepolia', anchorOverride = null } = {}) {
    if (!Array.isArray(claims) || claims.length === 0) {
      throw new Error('Cần ít nhất 1 claim để tạo settlement batch.');
    }
    const railSpec = normalizeSettlementRail(rail);
    const seenWallets = new Set();
    const claimedSet = new Set(this.state.claimedKeys);
    const batchId = `batch_${crypto.randomBytes(8).toString('hex')}`;

    const normalizedClaims = claims.map((c, idx) => {
      const walletAddress = String(c?.walletAddress || '').trim();
      const destinationAddress = String(c?.destinationAddress || '').trim();
      const amountTla = Math.floor(Number(c?.amountTla) || 0);
      if (!walletAddress || walletAddress.length < 4) throw new Error(`Claim #${idx + 1}: thiếu walletAddress hợp lệ.`);
      if (!destinationAddress || destinationAddress.length < 4) throw new Error(`Claim #${idx + 1}: thiếu destinationAddress hợp lệ.`);
      if (amountTla <= 0) throw new Error(`Claim #${idx + 1}: amountTla phải > 0.`);
      if (seenWallets.has(walletAddress)) throw new Error(`Trùng walletAddress trong cùng batch: ${walletAddress}`);
      seenWallets.add(walletAddress);

      const claimId = String(c?.claimId || `${batchId}_c${idx + 1}`);
      if (claimedSet.has(claimId)) throw new Error(`Claim đã được rút trước đó: ${claimId}`);

      const amountUsdcMicro = Math.max(1, Math.floor(amountTla * this.tokenUsdRate * MICRO_SCALE));
      const leafHash = hashClaimLeaf({
        claimId,
        walletAddress,
        destinationAddress,
        rail: railSpec.id,
        amountTla,
        amountUsdcMicro
      });
      return {
        claimId,
        walletAddress,
        destinationAddress,
        rail: railSpec.id,
        amountTla,
        amountUsdcMicro,
        amountUsdc: Number((amountUsdcMicro / MICRO_SCALE).toFixed(USDC_DECIMALS)),
        leafHash,
        status: 'pending_claim',
        claimedAt: '',
        txSignature: ''
      };
    });

    const tree = buildMerkleTree(normalizedClaims.map((c) => c.leafHash));
    normalizedClaims.forEach((c, idx) => {
      c.proof = tree.proofs[idx];
    });

    const anchor = anchorOverride && typeof anchorOverride === 'object'
      ? anchorOverride
      : readLedgerAnchor(this.dataDir);

    const totalUsdcMicro = normalizedClaims.reduce((s, c) => s + c.amountUsdcMicro, 0);
    const batch = {
      id: batchId,
      rail: railSpec.id,
      networkMode: railSpec.networkMode,
      custodial: false,
      dryRunOnly: true,
      status: 'ready_testnet',
      merkleRoot: tree.root,
      anchor,
      totalUsdcMicro,
      claims: normalizedClaims,
      createdAt: new Date().toISOString()
    };

    this.state.batches.unshift(batch);
    this.state.batches = this.state.batches.slice(0, this.maxBatches);
    this.state.stats.batchesCreated += 1;
    this._save();
    return batch;
  }

  getClaimProof({ batchId = '', walletAddress = '' } = {}) {
    const batch = this.state.batches.find((b) => b.id === String(batchId));
    if (!batch) return null;
    const claim = batch.claims.find((c) => c.walletAddress === String(walletAddress).trim());
    if (!claim) return null;
    return {
      ok: true,
      custodial: false,
      dryRunOnly: true,
      networkMode: batch.networkMode,
      batchId: batch.id,
      rail: batch.rail,
      merkleRoot: batch.merkleRoot,
      anchor: batch.anchor,
      claim: {
        claimId: claim.claimId,
        walletAddress: claim.walletAddress,
        destinationAddress: claim.destinationAddress,
        amountTla: claim.amountTla,
        amountUsdc: claim.amountUsdc,
        amountUsdcMicro: claim.amountUsdcMicro,
        status: claim.status
      },
      leafHash: claim.leafHash,
      proof: claim.proof
    };
  }

  verifyAndRecordClaim({ batchId = '', walletAddress = '', proof = null, txSignature = '' } = {}) {
    const batch = this.state.batches.find((b) => b.id === String(batchId));
    if (!batch) return { ok: false, code: 'BATCH_NOT_FOUND', error: 'Không tìm thấy settlement batch.' };
    const claim = batch.claims.find((c) => c.walletAddress === String(walletAddress).trim());
    if (!claim) return { ok: false, code: 'CLAIM_NOT_FOUND', error: 'Không tìm thấy claim cho ví này.' };

    const key = `${batch.id}:${claim.walletAddress}`;
    if (claim.status === 'claimed_dryrun' || this.state.claimedKeys.includes(key) || this.state.claimedKeys.includes(claim.claimId)) {
      return { ok: false, code: 'ALREADY_CLAIMED', error: 'Claim đã được xử lý trước đó (double-claim blocked).' };
    }

    const useProof = Array.isArray(proof) ? proof : claim.proof;
    const recomputedLeaf = hashClaimLeaf({
      claimId: claim.claimId,
      walletAddress: claim.walletAddress,
      destinationAddress: claim.destinationAddress,
      rail: batch.rail,
      amountTla: claim.amountTla,
      amountUsdcMicro: claim.amountUsdcMicro
    });
    if (recomputedLeaf !== claim.leafHash || !verifyMerkleProof({ leafHash: recomputedLeaf, proof: useProof, root: batch.merkleRoot })) {
      return { ok: false, code: 'INVALID_MERKLE_PROOF', error: 'Merkle proof không hợp lệ hoặc dữ liệu bị giả mạo.' };
    }

    claim.status = 'claimed_dryrun';
    claim.claimedAt = new Date().toISOString();
    claim.txSignature = String(txSignature || `dryrun_claim_${crypto.randomBytes(6).toString('hex')}`).slice(0, 140);

    this.state.claimedKeys.push(key, claim.claimId);
    this.state.stats.claimsVerified += 1;
    this.state.stats.totalClaimedUsdcMicro += claim.amountUsdcMicro;
    this._save();

    return {
      ok: true,
      custodial: false,
      dryRunOnly: true,
      networkMode: batch.networkMode,
      batchId: batch.id,
      rail: batch.rail,
      merkleRoot: batch.merkleRoot,
      claim: {
        claimId: claim.claimId,
        walletAddress: claim.walletAddress,
        destinationAddress: claim.destinationAddress,
        amountTla: claim.amountTla,
        amountUsdc: claim.amountUsdc,
        amountUsdcMicro: claim.amountUsdcMicro,
        status: claim.status,
        txSignature: claim.txSignature
      }
    };
  }
}
