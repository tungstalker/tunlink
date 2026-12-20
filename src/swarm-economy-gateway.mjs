import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';
import {
  HARDWARE_TIERS,
  DELIVERABLE_BASE_VALUES,
  calculateFairTaskPrice
} from './ledger.mjs';

export const DEFAULT_PROTOCOL_FEE_BPS = 100; // 1.00% -> TLA1_TREASURY
export const DEFAULT_TOKEN_USD_RATE = 0.0005; // 1 TLA = $0.0005
export const USDC_DECIMALS = 6;
export const DEFAULT_TREASURY_PAY_TO = 'TLA1_TREASURY';

export const SUPPORTED_SETTLEMENT_RAILS = Object.freeze({
  'base-sepolia': Object.freeze({
    id: 'base-sepolia',
    chain: 'base',
    networkMode: 'testnet',
    asset: 'USDC',
    assetAddress: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    decimals: 6,
    avgFeeUsd: 0.001,
    custodial: false
  }),
  'solana-devnet': Object.freeze({
    id: 'solana-devnet',
    chain: 'solana',
    networkMode: 'testnet',
    asset: 'USDC',
    assetAddress: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    decimals: 6,
    avgFeeUsd: 0.0005,
    custodial: false
  }),
  'internal-pouw': Object.freeze({
    id: 'internal-pouw',
    chain: 'tunlink-pouw',
    networkMode: 'internal',
    asset: 'TLA',
    assetAddress: 'TLA1_LEDGER',
    decimals: 0,
    avgFeeUsd: 0,
    custodial: false
  })
});

export function normalizeSettlementRail(rail = 'base-sepolia') {
  const key = String(rail || 'base-sepolia').trim().toLowerCase();
  return SUPPORTED_SETTLEMENT_RAILS[key] || SUPPORTED_SETTLEMENT_RAILS['base-sepolia'];
}

export function computeNodeReputation({
  completedJobs = 0,
  verifiedJobs = 0,
  failedJobs = 0,
  slashedCount = 0,
  avgLatencyMs = 0,
  stakeTla = 0
} = {}) {
  const completed = Math.max(0, Math.floor(Number(completedJobs) || 0));
  const verified = Math.min(completed, Math.max(0, Math.floor(Number(verifiedJobs) || 0)));
  const failed = Math.max(0, Math.floor(Number(failedJobs) || 0));
  const slashed = Math.max(0, Math.floor(Number(slashedCount) || 0));
  const latency = Math.max(0, Number(avgLatencyMs) || 0);
  const stake = Math.max(0, Number(stakeTla) || 0);

  const flags = [];
  if (completed === 0) flags.push('NO_VERIFIED_HISTORY');
  if (slashed > 0) flags.push('SLASHED_HISTORY');
  if (failed > completed && failed >= 3) flags.push('HIGH_FAILURE_RATE');
  if (stake < 50) flags.push('LOW_STAKE');

  const verifyRatio = completed > 0 ? verified / completed : 0.5;
  const failPenalty = Math.min(35, failed * 3);
  const slashPenalty = Math.min(60, slashed * 25);
  const latencyBonus = latency > 0 && latency <= 2500 ? 6 : latency > 0 && latency <= 8000 ? 3 : 0;
  const stakeBonus = Math.min(10, Math.floor(stake / 100));
  const historyBonus = Math.min(12, Math.floor(verified / 5));

  const rawScore = 40 + (verifyRatio * 38) + latencyBonus + stakeBonus + historyBonus - failPenalty - slashPenalty;
  const score = Math.max(0, Math.min(100, Math.round(rawScore)));

  let tier = 'new';
  if (slashed > 0 || score < 35) tier = 'slashed';
  else if (verified >= 10 && score >= 82 && stake >= 50) tier = 'trusted';
  else if (verified >= 3 && score >= 60) tier = 'verified';

  const priceMultiplier = tier === 'trusted' ? 1.15 : tier === 'verified' ? 1.0 : tier === 'slashed' ? 0.75 : 0.9;
  return {
    score,
    tier,
    verifyRatio: Number(verifyRatio.toFixed(4)),
    priceMultiplier,
    flags,
    antiSybilPassed: slashed === 0 && score >= 40
  };
}

export function quoteComputeTask({
  deliverableType = 'summarization',
  complexityScore = 50,
  hardwareTier = 'consumer_gpu',
  estimatedDurationSec = 10,
  kwhRateUsd = 0.12,
  tokenUsdRate = DEFAULT_TOKEN_USD_RATE,
  rail = 'base-sepolia',
  protocolFeeBps = DEFAULT_PROTOCOL_FEE_BPS,
  reputation = null,
  treasuryPayTo = DEFAULT_TREASURY_PAY_TO
} = {}) {
  const safeRate = Math.max(0.00001, Number(tokenUsdRate) || DEFAULT_TOKEN_USD_RATE);
  const safeFeeBps = Math.max(0, Math.min(500, Math.floor(Number(protocolFeeBps ?? DEFAULT_PROTOCOL_FEE_BPS))));
  const railSpec = normalizeSettlementRail(rail);
  const rep = reputation && typeof reputation.score === 'number'
    ? reputation
    : computeNodeReputation(reputation || {});

  const fair = calculateFairTaskPrice({
    deliverableType,
    complexityScore,
    hardwareTier,
    estimatedDurationSec,
    kwhRateUsd,
    tokenUsdRate: safeRate
  });

  const tlaAmount = Math.max(1, Math.round(fair.totalTokens * rep.priceMultiplier));
  const usdcAmount = Number((tlaAmount * safeRate).toFixed(USDC_DECIMALS));
  const usdcMicroUnits = Math.max(1, Math.ceil(tlaAmount * safeRate * (10 ** USDC_DECIMALS)));
  const feeUsdcMicroUnits = Math.floor((usdcMicroUnits * safeFeeBps) / 10_000);
  const providerNetUsdcMicroUnits = Math.max(0, usdcMicroUnits - feeUsdcMicroUnits);

  return {
    ok: true,
    custodial: false,
    fiatEnabled: false,
    networkMode: railSpec.networkMode,
    rail: railSpec,
    pricing: fair,
    tokenUsdRate: safeRate,
    tlaAmount,
    usdcAmount,
    usdcMicroUnits,
    protocolFeeBps: safeFeeBps,
    feeUsdcMicroUnits,
    providerNetUsdcMicroUnits,
    treasuryPayTo: String(treasuryPayTo || DEFAULT_TREASURY_PAY_TO),
    reputation: rep
  };
}

export function buildX402PaymentChallenge({
  resource = '/v1/chat/completions',
  quote = null,
  payTo = DEFAULT_TREASURY_PAY_TO,
  expiresInSec = 300,
  memo = '',
  nowSec = Math.floor(Date.now() / 1000)
} = {}) {
  const q = quote || quoteComputeTask({});
  const ttl = Math.max(30, Math.min(3600, Math.floor(Number(expiresInSec) || 300)));
  const nonce = `x402_${crypto.randomBytes(12).toString('hex')}`;
  const expiresAt = nowSec + ttl;
  const maxAmountRequired = q.rail.asset === 'USDC'
    ? String(q.usdcMicroUnits)
    : String(q.tlaAmount);

  const accept = {
    scheme: 'exact',
    network: q.rail.id,
    asset: q.rail.asset,
    assetAddress: q.rail.assetAddress,
    maxAmountRequired,
    payTo: String(payTo || q.treasuryPayTo || DEFAULT_TREASURY_PAY_TO),
    resource: String(resource || '/v1/chat/completions'),
    maxTimeoutSeconds: ttl,
    extra: {
      nonce,
      expiresAt,
      tlaAmount: q.tlaAmount,
      usdcAmount: q.usdcAmount,
      protocolFeeBps: q.protocolFeeBps,
      memo: String(memo || '').slice(0, 120),
      mode: 'non-custodial-testnet'
    }
  };

  const payload = {
    x402Version: 1,
    custodial: false,
    networkMode: q.rail.networkMode,
    error: 'Payment Required (x402 testnet challenge)',
    accepts: [accept]
  };

  const headerValue = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  return {
    httpStatus: 402,
    nonce,
    expiresAt,
    payload,
    headers: {
      'X-PAYMENT-REQUIRED': headerValue,
      'PAYMENT-REQUIRED': headerValue
    }
  };
}

export function decodeX402Header(headerValue) {
  if (!headerValue) return null;
  if (typeof headerValue === 'object') return headerValue;
  const raw = String(headerValue).trim();
  if (!raw) return null;
  try {
    if (raw.startsWith('{')) return JSON.parse(raw);
    return JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

export function verifyX402PaymentProof({
  challenge = null,
  paymentProof = null,
  usedNonces = new Set(),
  nowSec = Math.floor(Date.now() / 1000)
} = {}) {
  const accept = challenge?.payload?.accepts?.[0] || challenge?.accepts?.[0] || null;
  if (!accept) return { ok: false, code: 'INVALID_CHALLENGE', error: 'Thiếu challenge x402 hợp lệ.' };

  const proof = decodeX402Header(paymentProof);
  if (!proof || typeof proof !== 'object') {
    return { ok: false, code: 'INVALID_PROOF', error: 'Thiếu hoặc sai định dạng proof thanh toán x402.' };
  }

  const nonce = String(proof.nonce || accept.extra?.nonce || '').trim();
  if (!nonce) return { ok: false, code: 'MISSING_NONCE', error: 'Thiếu nonce x402.' };
  if (usedNonces && usedNonces.has(nonce)) {
    return { ok: false, code: 'REPLAY_DETECTED', error: 'Nonce x402 đã được sử dụng (replay attack blocked).' };
  }

  const expiresAt = Number(accept.extra?.expiresAt || 0);
  if (expiresAt > 0 && nowSec > expiresAt) {
    return { ok: false, code: 'CHALLENGE_EXPIRED', error: 'Challenge x402 đã hết hạn.' };
  }

  if (String(proof.network || '').toLowerCase() !== String(accept.network || '').toLowerCase()) {
    return { ok: false, code: 'NETWORK_MISMATCH', error: `Sai mạng: cần ${accept.network}.` };
  }
  if (String(proof.asset || '').toUpperCase() !== String(accept.asset || '').toUpperCase()) {
    return { ok: false, code: 'ASSET_MISMATCH', error: `Sai tài sản: cần ${accept.asset}.` };
  }
  if (String(proof.payTo || '') !== String(accept.payTo || '')) {
    return { ok: false, code: 'RECIPIENT_MISMATCH', error: 'Sai địa chỉ ví nhận thanh toán.' };
  }

  const paid = BigInt(String(proof.amount || '0').replace(/[^\d]/g, '') || '0');
  const required = BigInt(String(accept.maxAmountRequired || '0'));
  if (paid < required) {
    return { ok: false, code: 'INSUFFICIENT_AMOUNT', error: `Số tiền chưa đủ: ${paid} < ${required}.` };
  }

  const signature = String(proof.signature || '').trim();
  const payer = String(proof.payer || '').trim();
  if (!payer || signature.length < 12) {
    return { ok: false, code: 'MISSING_SIGNATURE', error: 'Thiếu địa chỉ người trả (payer) hoặc chữ ký giao dịch.' };
  }

  return {
    ok: true,
    dryRun: true,
    custodial: false,
    network: accept.network,
    asset: accept.asset,
    payer,
    payTo: accept.payTo,
    amount: paid.toString(),
    nonce,
    verifiedAt: nowSec
  };
}

export class SwarmEconomyGateway {
  constructor({ dataDir = DATA_DIR, maxRecords = 200 } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.storePath = path.join(this.dataDir, 'swarm-economy-gateway.json');
    this.maxRecords = Math.max(20, Number(maxRecords) || 200);
    this.state = this._load();
  }

  _defaultState() {
    return {
      quotesCount: 0,
      verifiedCount: 0,
      usedNonces: [],
      challenges: {},
      recentVerifications: []
    };
  }

  _load() {
    try {
      if (!fs.existsSync(this.storePath)) return this._defaultState();
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      const def = this._defaultState();
      return {
        quotesCount: Number(parsed?.quotesCount || 0),
        verifiedCount: Number(parsed?.verifiedCount || 0),
        usedNonces: Array.isArray(parsed?.usedNonces) ? parsed.usedNonces.slice(-this.maxRecords * 2) : [],
        challenges: parsed?.challenges && typeof parsed.challenges === 'object' ? parsed.challenges : {},
        recentVerifications: Array.isArray(parsed?.recentVerifications) ? parsed.recentVerifications.slice(0, this.maxRecords) : []
      };
    } catch {
      return this._defaultState();
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    const tmp = `${this.storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.storePath);
  }

  getStatus() {
    return {
      ok: true,
      custodial: false,
      fiatEnabled: false,
      networkMode: 'testnet',
      protocolFeeBps: DEFAULT_PROTOCOL_FEE_BPS,
      tokenUsdRate: DEFAULT_TOKEN_USD_RATE,
      rails: Object.values(SUPPORTED_SETTLEMENT_RAILS),
      hardwareTiers: Object.keys(HARDWARE_TIERS),
      deliverableTypes: Object.keys(DELIVERABLE_BASE_VALUES),
      quotesCount: this.state.quotesCount,
      verifiedCount: this.state.verifiedCount,
      recentVerifications: this.state.recentVerifications.slice(0, 10)
    };
  }

  createQuoteAndChallenge(options = {}) {
    const quote = quoteComputeTask(options);
    const challenge = buildX402PaymentChallenge({
      resource: options.resource || '/v1/chat/completions',
      quote,
      payTo: options.payTo || quote.treasuryPayTo,
      expiresInSec: options.expiresInSec || 300,
      memo: options.memo || ''
    });
    this.state.quotesCount += 1;
    this.state.challenges[challenge.nonce] = challenge;
    const keys = Object.keys(this.state.challenges);
    if (keys.length > this.maxRecords) {
      for (const oldKey of keys.slice(0, keys.length - this.maxRecords)) {
        delete this.state.challenges[oldKey];
      }
    }
    this._save();
    return { quote, challenge };
  }

  verifyProof({ nonce = '', paymentProof = null, challenge = null, nowSec } = {}) {
    const resolvedChallenge = challenge || (nonce ? this.state.challenges[String(nonce)] : null);
    const usedSet = new Set(this.state.usedNonces);
    const result = verifyX402PaymentProof({
      challenge: resolvedChallenge,
      paymentProof,
      usedNonces: usedSet,
      nowSec: nowSec ?? Math.floor(Date.now() / 1000)
    });
    if (result.ok) {
      this.state.usedNonces.push(result.nonce);
      if (this.state.usedNonces.length > this.maxRecords * 2) {
        this.state.usedNonces = this.state.usedNonces.slice(-this.maxRecords * 2);
      }
      this.state.verifiedCount += 1;
      this.state.recentVerifications.unshift(result);
      this.state.recentVerifications = this.state.recentVerifications.slice(0, this.maxRecords);
      delete this.state.challenges[result.nonce];
      this._save();
    }
    return result;
  }
}

export function buildEconomyHealthReport({
  economy = null,
  marketplace = null,
  settlement = null,
  pouwGuard = null,
  nowIso = new Date().toISOString()
} = {}) {
  const safeCheck = (fn) => {
    try {
      const res = fn();
      return { ok: true, data: res };
    } catch (err) {
      return { ok: false, error: err?.message || 'Subsystem error' };
    }
  };

  const eco = economy ? safeCheck(() => economy.getStatus()) : { ok: false, error: 'Missing economy gateway' };
  const mkt = marketplace ? safeCheck(() => marketplace.getStatus()) : { ok: false, error: 'Missing marketplace manager' };
  const stl = settlement ? safeCheck(() => settlement.getStatus()) : { ok: false, error: 'Missing settlement bridge' };

  const custodialOk = (
    eco.data?.custodial !== true &&
    mkt.data?.custodial !== true &&
    stl.data?.custodial !== true &&
    eco.data?.fiatEnabled !== true &&
    mkt.data?.fiatEnabled !== true &&
    stl.data?.fiatEnabled !== true
  );

  const allOk = Boolean(eco.ok && mkt.ok && stl.ok && custodialOk);
  return {
    ok: allOk,
    status: allOk ? 'healthy' : 'degraded',
    checkedAt: nowIso,
    invariants: {
      custodial: false,
      fiatEnabled: false,
      networkMode: 'testnet',
      dryRunOnly: true,
      enforced: custodialOk
    },
    checks: {
      x402Gateway: eco.ok
        ? {
            ok: true,
            quotesCount: Number(eco.data?.quotesCount || 0),
            verifiedCount: Number(eco.data?.verifiedCount || 0),
            railsCount: Array.isArray(eco.data?.rails) ? eco.data.rails.length : 0
          }
        : { ok: false, error: eco.error },
      marketplace: mkt.ok
        ? {
            ok: true,
            openListings: Number(mkt.data?.openListings || 0),
            activeEscrows: Number(mkt.data?.activeEscrows || 0),
            settledTrades: Number(mkt.data?.settledTrades || 0)
          }
        : { ok: false, error: mkt.error },
      settlementBridge: stl.ok
        ? {
            ok: true,
            batchesCount: Number(stl.data?.batchesCount || 0),
            claimsVerified: Number(stl.data?.stats?.claimsVerified || 0),
            anchorFound: Boolean(stl.data?.anchor?.found),
            anchorHeight: Number(stl.data?.anchor?.height || 0)
          }
        : { ok: false, error: stl.error },
      ...(pouwGuard
        ? (() => {
            const grd = safeCheck(() => pouwGuard.status());
            return {
              pouwGuard: grd.ok
                ? {
                    ok: true,
                    mode: grd.data?.mode || 'shadow',
                    dailyCap: Number(grd.data?.loopGuard?.daily?.dailyCap ?? 0),
                    dailyUsed: Number(grd.data?.loopGuard?.daily?.used ?? 0),
                    quarantinedCount: Number(grd.data?.vesting?.quarantinedCount ?? 0)
                  }
                : { ok: false, error: grd.error }
            };
          })()
        : {})
    }
  };
}
