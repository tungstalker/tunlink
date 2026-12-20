import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';
import {
  normalizeSettlementRail,
  quoteComputeTask,
  DEFAULT_PROTOCOL_FEE_BPS,
  DEFAULT_TREASURY_PAY_TO,
  USDC_DECIMALS
} from './swarm-economy-gateway.mjs';

const VALID_CATEGORIES = new Set(['compute', 'token']);
const VALID_SIDES = new Set(['sell', 'buy']);
const MICRO_SCALE = 10 ** USDC_DECIMALS;

function toMicroUsdc(amountUsdc) {
  const num = Number(amountUsdc);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.max(1, Math.round(num * MICRO_SCALE));
}

function fromMicroUsdc(micro) {
  return Number((Number(micro || 0) / MICRO_SCALE).toFixed(USDC_DECIMALS));
}

function normalizeFeeBps(bps = DEFAULT_PROTOCOL_FEE_BPS) {
  const n = Math.floor(Number(bps ?? DEFAULT_PROTOCOL_FEE_BPS));
  if (!Number.isFinite(n)) return DEFAULT_PROTOCOL_FEE_BPS;
  return Math.max(50, Math.min(500, n));
}

export class SwarmMarketplaceManager {
  constructor({
    dataDir = DATA_DIR,
    protocolFeeBps = DEFAULT_PROTOCOL_FEE_BPS,
    treasuryPayTo = DEFAULT_TREASURY_PAY_TO,
    maxRecords = 300
  } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.storePath = path.join(this.dataDir, 'swarm-marketplace.json');
    this.protocolFeeBps = normalizeFeeBps(protocolFeeBps);
    this.treasuryPayTo = String(treasuryPayTo || DEFAULT_TREASURY_PAY_TO);
    this.maxRecords = Math.max(50, Number(maxRecords) || 300);
    this.state = this._load();
  }

  _defaultState() {
    return {
      listings: [],
      escrows: [],
      earningsByWallet: {},
      stats: {
        settledTrades: 0,
        totalVolumeUsdcMicro: 0,
        totalFeesUsdcMicro: 0
      }
    };
  }

  _load() {
    try {
      if (!fs.existsSync(this.storePath)) return this._defaultState();
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      const def = this._defaultState();
      return {
        listings: Array.isArray(parsed?.listings) ? parsed.listings.slice(0, this.maxRecords) : [],
        escrows: Array.isArray(parsed?.escrows) ? parsed.escrows.slice(0, this.maxRecords) : [],
        earningsByWallet: parsed?.earningsByWallet && typeof parsed.earningsByWallet === 'object' ? parsed.earningsByWallet : {},
        stats: {
          settledTrades: Number(parsed?.stats?.settledTrades || 0),
          totalVolumeUsdcMicro: Number(parsed?.stats?.totalVolumeUsdcMicro || 0),
          totalFeesUsdcMicro: Number(parsed?.stats?.totalFeesUsdcMicro || 0)
        }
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
    const openListings = this.state.listings.filter((l) => l.status === 'open').length;
    const activeEscrows = this.state.escrows.filter((e) => e.status === 'locked').length;
    return {
      ok: true,
      custodial: false,
      fiatEnabled: false,
      networkMode: 'testnet',
      protocolFeeBps: this.protocolFeeBps,
      treasuryPayTo: this.treasuryPayTo,
      openListings,
      activeEscrows,
      settledTrades: this.state.stats.settledTrades,
      totalVolumeUsdc: fromMicroUsdc(this.state.stats.totalVolumeUsdcMicro),
      totalFeesUsdc: fromMicroUsdc(this.state.stats.totalFeesUsdcMicro),
      listings: this.state.listings.slice(0, 20),
      escrows: this.state.escrows.slice(0, 20)
    };
  }

  listListings({ category = '', side = '', status = '', rail = '', limit = 50 } = {}) {
    const cat = String(category || '').trim().toLowerCase();
    const sd = String(side || '').trim().toLowerCase();
    const st = String(status || '').trim().toLowerCase();
    const rl = String(rail || '').trim().toLowerCase();
    const cap = Math.max(1, Math.min(this.maxRecords, Number(limit) || 50));

    return this.state.listings
      .filter((l) => (!cat || l.category === cat))
      .filter((l) => (!sd || l.side === sd))
      .filter((l) => (!st || l.status === st))
      .filter((l) => (!rl || l.rail === rl))
      .slice(0, cap);
  }

  createListing({
    category = 'compute',
    side = 'sell',
    sellerWallet = '',
    title = '',
    hardwareTier = 'consumer_gpu',
    deliverableType = 'code',
    amountTla = 0,
    priceUsdc = 0,
    rail = 'base-sepolia',
    note = ''
  } = {}) {
    const cat = String(category || 'compute').trim().toLowerCase();
    if (!VALID_CATEGORIES.has(cat)) {
      throw new Error(`Loại niêm yết không hợp lệ: ${category} (chỉ hỗ trợ compute hoặc token).`);
    }
    const sd = String(side || 'sell').trim().toLowerCase();
    if (!VALID_SIDES.has(sd)) {
      throw new Error(`Chiều giao dịch không hợp lệ: ${side} (chỉ hỗ trợ sell hoặc buy).`);
    }
    const wallet = String(sellerWallet || '').trim();
    if (!wallet || wallet.length < 4) {
      throw new Error('Cần cung cấp địa chỉ ví tự quản (sellerWallet) hợp lệ.');
    }

    const railSpec = normalizeSettlementRail(rail);
    let finalTla = Math.floor(Number(amountTla) || 0);
    let finalUsdcMicro = toMicroUsdc(priceUsdc);

    if (cat === 'compute' && (finalTla <= 0 || finalUsdcMicro <= 0)) {
      const q = quoteComputeTask({ deliverableType, hardwareTier, rail: railSpec.id });
      if (finalTla <= 0) finalTla = q.tlaAmount;
      if (finalUsdcMicro <= 0) finalUsdcMicro = q.usdcMicroUnits;
    }

    if (finalTla <= 0) throw new Error('Số lượng TLA phải lớn hơn 0.');
    if (finalUsdcMicro <= 0) throw new Error('Giá USDC phải lớn hơn 0.');

    const now = new Date().toISOString();
    const listing = {
      id: `lst_${crypto.randomBytes(8).toString('hex')}`,
      category: cat,
      side: sd,
      status: 'open',
      custodial: false,
      fiatEnabled: false,
      networkMode: railSpec.networkMode,
      rail: railSpec.id,
      sellerWallet: wallet,
      title: String(title || (cat === 'compute' ? `${hardwareTier} • ${deliverableType}` : `P2P ${sd.toUpperCase()} ${finalTla} TLA`)).trim().slice(0, 140),
      hardwareTier: String(hardwareTier || 'consumer_gpu'),
      deliverableType: String(deliverableType || 'code'),
      amountTla: finalTla,
      priceUsdcMicro: finalUsdcMicro,
      priceUsdc: fromMicroUsdc(finalUsdcMicro),
      note: String(note || '').slice(0, 240),
      createdAt: now,
      updatedAt: now
    };

    this.state.listings.unshift(listing);
    this.state.listings = this.state.listings.slice(0, this.maxRecords);
    this._save();
    return listing;
  }

  cancelListing({ listingId = '', actorWallet = '' } = {}) {
    const listing = this.state.listings.find((l) => l.id === String(listingId));
    if (!listing) throw new Error('Không tìm thấy lệnh niêm yết.');
    if (listing.status !== 'open') throw new Error(`Không thể hủy lệnh ở trạng thái ${listing.status}.`);
    const actor = String(actorWallet || '').trim();
    if (!actor || actor !== listing.sellerWallet) {
      throw new Error('Chỉ chủ lệnh mới có quyền hủy lệnh niêm yết này.');
    }
    listing.status = 'cancelled';
    listing.updatedAt = new Date().toISOString();
    this._save();
    return listing;
  }

  matchListing({ listingId = '', buyerWallet = '', escrowTxRef = '' } = {}) {
    const listing = this.state.listings.find((l) => l.id === String(listingId));
    if (!listing) throw new Error('Không tìm thấy lệnh niêm yết.');
    if (listing.status !== 'open') throw new Error(`Lệnh hiện không mở (${listing.status}).`);
    const buyer = String(buyerWallet || '').trim();
    if (!buyer || buyer.length < 4) {
      throw new Error('Cần cung cấp địa chỉ ví người mua (buyerWallet) hợp lệ.');
    }
    if (buyer === listing.sellerWallet) {
      throw new Error('Chặn tự khớp lệnh với chính mình (anti-wash-trading).');
    }

    const feeUsdcMicroUnits = Math.floor((listing.priceUsdcMicro * this.protocolFeeBps) / 10_000);
    const sellerNetUsdcMicroUnits = Math.max(0, listing.priceUsdcMicro - feeUsdcMicroUnits);
    const now = new Date().toISOString();

    const escrow = {
      id: `esc_${crypto.randomBytes(8).toString('hex')}`,
      listingId: listing.id,
      category: listing.category,
      side: listing.side,
      rail: listing.rail,
      networkMode: listing.networkMode,
      custodial: false,
      status: 'locked',
      sellerWallet: listing.sellerWallet,
      buyerWallet: buyer,
      amountTla: listing.amountTla,
      priceUsdcMicro: listing.priceUsdcMicro,
      priceUsdc: listing.priceUsdc,
      protocolFeeBps: this.protocolFeeBps,
      feeUsdcMicroUnits,
      feeUsdc: fromMicroUsdc(feeUsdcMicroUnits),
      sellerNetUsdcMicroUnits,
      sellerNetUsdc: fromMicroUsdc(sellerNetUsdcMicroUnits),
      treasuryPayTo: this.treasuryPayTo,
      escrowTxRef: String(escrowTxRef || `dryrun_tx_${crypto.randomBytes(6).toString('hex')}`).slice(0, 140),
      pouwProofHash: '',
      verifierNote: '',
      createdAt: now,
      settledAt: ''
    };

    listing.status = 'escrowed';
    listing.escrowId = escrow.id;
    listing.updatedAt = now;
    this.state.escrows.unshift(escrow);
    this.state.escrows = this.state.escrows.slice(0, this.maxRecords);
    this._save();
    return { listing, escrow };
  }

  settleEscrow({ escrowId = '', pouwOutputHash = '', verifierNote = '' } = {}) {
    const escrow = this.state.escrows.find((e) => e.id === String(escrowId));
    if (!escrow) throw new Error('Không tìm thấy giao dịch Escrow.');
    if (escrow.status !== 'locked') throw new Error(`Escrow không ở trạng thái locked (${escrow.status}).`);
    const proof = String(pouwOutputHash || '').trim();
    if (!proof || proof.length < 8) {
      throw new Error('Cần cung cấp bằng chứng PoUW (pouwOutputHash) trước khi giải ngân Escrow.');
    }

    const now = new Date().toISOString();
    escrow.status = 'settled';
    escrow.pouwProofHash = proof.slice(0, 128);
    escrow.verifierNote = String(verifierNote || '').slice(0, 200);
    escrow.settledAt = now;

    const listing = this.state.listings.find((l) => l.id === escrow.listingId);
    if (listing) {
      listing.status = 'filled';
      listing.updatedAt = now;
    }

    this.state.stats.settledTrades += 1;
    this.state.stats.totalVolumeUsdcMicro += escrow.priceUsdcMicro;
    this.state.stats.totalFeesUsdcMicro += escrow.feeUsdcMicroUnits;

    const wKey = escrow.sellerWallet;
    if (!this.state.earningsByWallet[wKey]) {
      this.state.earningsByWallet[wKey] = {
        wallet: wKey,
        settledTrades: 0,
        earnedUsdcMicro: 0,
        earnedTla: 0
      };
    }
    this.state.earningsByWallet[wKey].settledTrades += 1;
    this.state.earningsByWallet[wKey].earnedUsdcMicro += escrow.sellerNetUsdcMicroUnits;
    this.state.earningsByWallet[wKey].earnedTla += escrow.amountTla;

    this._save();
    return { escrow, listing };
  }

  refundEscrow({ escrowId = '', reason = '' } = {}) {
    const escrow = this.state.escrows.find((e) => e.id === String(escrowId));
    if (!escrow) throw new Error('Không tìm thấy giao dịch Escrow.');
    if (escrow.status !== 'locked') throw new Error(`Escrow không ở trạng thái locked (${escrow.status}).`);

    const now = new Date().toISOString();
    escrow.status = 'refunded';
    escrow.verifierNote = String(reason || 'Hoàn tiền theo yêu cầu / hết hạn.').slice(0, 200);
    escrow.settledAt = now;

    const listing = this.state.listings.find((l) => l.id === escrow.listingId);
    if (listing && listing.status === 'escrowed') {
      listing.status = 'open';
      delete listing.escrowId;
      listing.updatedAt = now;
    }

    this._save();
    return { escrow, listing };
  }

  getWalletSummary(walletAddress = '') {
    const wallet = String(walletAddress || '').trim();
    const rec = this.state.earningsByWallet[wallet] || {
      wallet,
      settledTrades: 0,
      earnedUsdcMicro: 0,
      earnedTla: 0
    };
    const activeEscrows = this.state.escrows.filter(
      (e) => e.status === 'locked' && (e.sellerWallet === wallet || e.buyerWallet === wallet)
    );
    return {
      ok: true,
      custodial: false,
      wallet,
      settledTrades: rec.settledTrades,
      earnedUsdc: fromMicroUsdc(rec.earnedUsdcMicro),
      earnedUsdcMicro: rec.earnedUsdcMicro,
      earnedTla: rec.earnedTla,
      activeEscrowsCount: activeEscrows.length,
      activeEscrows
    };
  }

  listSettledEscrowsForBatch({ rail = '', limit = 100 } = {}) {
    const filterRail = String(rail || '').trim().toLowerCase();
    const cap = Math.max(1, Math.min(this.maxRecords, Number(limit) || 100));
    const eligible = this.state.escrows
      .filter((e) => e.status === 'settled' && !e.batchId)
      .filter((e) => !filterRail || e.rail === filterRail)
      .slice(0, cap);

    const byWallet = new Map();
    const escrowIds = [];
    for (const e of eligible) {
      escrowIds.push(e.id);
      const cur = byWallet.get(e.sellerWallet) || {
        walletAddress: e.sellerWallet,
        destinationAddress: e.sellerWallet,
        amountTla: 0,
        escrowIds: []
      };
      cur.amountTla += Math.floor(Number(e.amountTla) || 0);
      cur.escrowIds.push(e.id);
      byWallet.set(e.sellerWallet, cur);
    }

    return {
      escrowIds,
      claims: Array.from(byWallet.values()).filter((c) => c.amountTla > 0)
    };
  }

  markEscrowsBatched(escrowIds = [], batchId = '') {
    const idSet = new Set((Array.isArray(escrowIds) ? escrowIds : []).map(String));
    const cleanBatchId = String(batchId || '').trim();
    if (!cleanBatchId || idSet.size === 0) return 0;
    let updated = 0;
    const now = new Date().toISOString();
    for (const e of this.state.escrows) {
      if (idSet.has(e.id) && e.status === 'settled' && !e.batchId) {
        e.batchId = cleanBatchId;
        e.batchedAt = now;
        updated += 1;
      }
    }
    if (updated > 0) this._save();
    return updated;
  }

  exportEscrowsCsv({ status = '', wallet = '' } = {}) {
    const filterStatus = String(status || '').trim().toLowerCase();
    const filterWallet = String(wallet || '').trim();
    const safeCell = (raw) => {
      let s = String(raw ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
      return s;
    };

    const header = [
      'escrow_id',
      'listing_id',
      'category',
      'side',
      'rail',
      'status',
      'seller_wallet',
      'buyer_wallet',
      'amount_tla',
      'price_usdc',
      'fee_usdc',
      'seller_net_usdc',
      'pouw_proof_hash',
      'batch_id',
      'settled_at'
    ].join(',');

    const rows = this.state.escrows
      .filter((e) => (!filterStatus || e.status === filterStatus))
      .filter((e) => (!filterWallet || e.sellerWallet === filterWallet || e.buyerWallet === filterWallet))
      .map((e) => [
        e.id,
        e.listingId,
        e.category,
        e.side,
        e.rail,
        e.status,
        e.sellerWallet,
        e.buyerWallet,
        e.amountTla,
        e.priceUsdc,
        e.feeUsdc,
        e.sellerNetUsdc,
        e.pouwProofHash || '',
        e.batchId || '',
        e.settledAt || ''
      ].map(safeCell).join(','));

    return [header, ...rows].join('\n') + '\n';
  }
}
