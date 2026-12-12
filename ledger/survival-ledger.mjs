// TunLink PoUW - append-only, tamper-evident survival ledger.
// Zero dependencies: node:crypto, node:fs, node:path only.
//
// Properties:
// - Every block stores prevHash, merkleRoot of its transactions, and stateHash of the
//   post-block account snapshot. Editing any balance or transaction in the file breaks
//   the hash chain and is reported as tampering, not silently accepted.
// - A separate anchor file pins the latest (height, blockHash, stateHash), so even a
//   fully re-mined copy of the ledger file is detected as a fork.
// - All mutations are serialized through an in-process mutex, and every spend is
//   balance-checked inside that mutex (atomic check-and-apply, no double spend).
// - Nonces must increase by exactly 1 per wallet, and timestamps must be inside a
//   clock-skew window, so replaying a signed transaction is rejected.
// - Dynamic quorum shrinks from N validators down to 1 without stalling block sealing
//   (solo-survival mode) and is recorded in each block header.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  canonicalJson,
  sha256Hex,
  isValidWalletAddress,
  deriveWalletAddress,
  verifyTransactionSignature
} from './crypto-wallet.mjs';

export const POUW_CHAIN_ID = 'tunlink-pouw-ledger-v1';
export const LEDGER_VERSION = 1;
export const GENESIS_TIMESTAMP = 1764720000000;
export const SYSTEM_ADDRESS = 'TLA1_SYSTEM';
export const TREASURY_ADDRESS = 'TLA1_TREASURY';
export const DEFAULT_LEDGER_FILENAME = 'pouw-ledger.json';
export const DEFAULT_ANCHOR_FILENAME = 'pouw-ledger.anchor.json';
export const MAX_CLOCK_SKEW_MS = 10 * 60 * 1000;
export const MAX_FAUCET_AMOUNT = 1000;
export const MAX_BLOCK_TXS = 500;

export const TX_TYPES = Object.freeze([
  'GENESIS_ALLOC',
  'TRANSFER',
  'FAUCET',
  'ESCROW_LOCK',
  'ESCROW_SETTLE',
  'ESCROW_REFUND'
]);

const HEX_RE = /^[a-f0-9]+$/i;
const EMPTY_STATE_MERKLE = sha256Hex('EMPTY_MERKLE:TUNLINK_POUW');

export function computeTransactionHash(tx) {
  return sha256Hex(canonicalJson(tx));
}

export function computeMerkleRoot(transactions) {
  if (!Array.isArray(transactions) || transactions.length === 0) return EMPTY_STATE_MERKLE;
  let level = transactions.map((tx) => computeTransactionHash(tx));
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : left;
      next.push(sha256Hex(Buffer.concat([Buffer.from(left, 'hex'), Buffer.from(right, 'hex')])));
    }
    level = next;
  }
  return level[0];
}

export function createEmptyState() {
  return { accounts: {}, escrows: {}, settledJobs: {}, faucets: {}, faucetClaims: {} };
}

export function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

function accountOf(state, address) {
  const addr = String(address || '');
  if (!state.accounts[addr]) {
    state.accounts[addr] = {
      balance: 0,
      locked: 0,
      nonce: 0,
      lastTimestamp: 0,
      totalIn: 0,
      totalOut: 0
    };
  }
  return state.accounts[addr];
}

export function availableBalance(state, address) {
  const acc = state.accounts[String(address || '')];
  if (!acc) return 0;
  return Math.max(0, Number(acc.balance || 0) - Number(acc.locked || 0));
}

export function computeStateHash(state) {
  return sha256Hex(canonicalJson(state));
}

export function computeQuorum(activeNodes) {
  const total = Math.max(1, Math.floor(Number(activeNodes) || 1));
  if (total <= 1) return { total: 1, required: 1, mode: 'solo' };
  const required = Math.max(1, Math.min(total, Math.ceil((total * 2) / 3)));
  return { total, required, mode: required === 1 ? 'solo' : 'quorum' };
}

export function computeBlockHash(header) {
  return sha256Hex(canonicalJson({
    chainId: header.chainId,
    version: header.version,
    index: header.index,
    timestamp: header.timestamp,
    prevHash: header.prevHash,
    merkleRoot: header.merkleRoot,
    stateHash: header.stateHash,
    difficulty: header.difficulty,
    quorum: header.quorum,
    proposer: header.proposer,
    nonce: header.nonce
  }));
}

export function mineBlockHeader(headerBase, difficulty) {
  const diff = Math.max(0, Math.min(6, Math.floor(Number(difficulty) || 0)));
  const prefix = '0'.repeat(diff);
  let nonce = 0;
  while (true) {
    const header = { ...headerBase, nonce };
    const hash = computeBlockHash(header);
    if (hash.startsWith(prefix)) return { ...header, hash };
    nonce += 1;
  }
}

export function createGenesisBlock({ chainId = POUW_CHAIN_ID, timestamp = GENESIS_TIMESTAMP, alloc = [] } = {}) {
  const state = createEmptyState();
  for (const entry of Array.isArray(alloc) ? alloc : []) {
    const address = String(entry?.address || '');
    const amount = Math.floor(Number(entry?.amount) || 0);
    if (!amount) continue;
    const acc = accountOf(state, address);
    acc.balance += amount;
    acc.totalIn += amount;
  }
  const stateHash = computeStateHash(state);
  const header = {
    chainId,
    version: LEDGER_VERSION,
    index: 0,
    timestamp,
    prevHash: '0'.repeat(64),
    merkleRoot: EMPTY_STATE_MERKLE,
    stateHash,
    difficulty: 0,
    quorum: 1,
    proposer: SYSTEM_ADDRESS
  };
  return { ...header, nonce: 0, hash: computeBlockHash({ ...header, nonce: 0 }), txs: [], state };
}

function powHashForFaucet({ to, fingerprint, amount, powNonce, chainId }) {
  return sha256Hex(canonicalJson({
    purpose: 'TUNLINK_FAUCET_POW',
    chainId,
    to,
    fingerprint,
    amount,
    powNonce
  }));
}

export function validateTransaction(tx, state, opts = {}) {
  const chainId = opts.chainId || POUW_CHAIN_ID;
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const maxSkew = Number.isFinite(opts.maxClockSkewMs) ? opts.maxClockSkewMs : MAX_CLOCK_SKEW_MS;
  const faucetAmount = Math.max(1, Math.min(MAX_FAUCET_AMOUNT, Math.floor(Number(opts.faucetAmount) || 100)));
  const faucetDifficulty = Math.max(0, Math.min(5, Math.floor(Number(opts.faucetDifficulty) ?? 4)));
  const maxFaucetPerAddress = Math.max(1, Math.floor(Number(opts.maxFaucetPerAddress) || 3));

  if (!tx || typeof tx !== 'object' || Array.isArray(tx)) {
    return { ok: false, code: 'INVALID_TX', error: 'Giao dịch không hợp lệ (không phải object).' };
  }
  if (!TX_TYPES.includes(tx.type)) {
    return { ok: false, code: 'UNKNOWN_TX_TYPE', error: `Loại giao dịch không được hỗ trợ: ${String(tx.type)}` };
  }
  if (tx.chainId && tx.chainId !== chainId) {
    return { ok: false, code: 'WRONG_CHAIN', error: 'Giao dịch thuộc chuỗi khác.' };
  }
  const timestamp = Number(tx.timestamp);
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return { ok: false, code: 'INVALID_TIMESTAMP', error: 'Giao dịch thiếu timestamp hợp lệ.' };
  }
  if (Math.abs(now - timestamp) > maxSkew) {
    return {
      ok: false,
      code: 'STALE_TIMESTAMP',
      error: `Timestamp giao dịch nằm ngoài cửa sổ cho phép (${Math.round(maxSkew / 1000)} giây).`
    };
  }
  const amount = Number(tx.amount);
  const fee = Number(tx.fee || 0);

  if (tx.type === 'TRANSFER') {
    if (!isValidWalletAddress(tx.from) || !isValidWalletAddress(tx.to)) {
      return { ok: false, code: 'INVALID_ADDRESS', error: 'Địa chỉ ví gửi/nhận không hợp lệ.' };
    }
    if (tx.from === tx.to) {
      return { ok: false, code: 'SELF_TRANSFER', error: 'Không thể tự chuyển token cho chính mình.' };
    }
    if (!Number.isInteger(amount) || amount <= 0) {
      return { ok: false, code: 'INVALID_AMOUNT', error: 'Số lượng token phải là số nguyên dương.' };
    }
    if (!Number.isInteger(fee) || fee < 0) {
      return { ok: false, code: 'INVALID_FEE', error: 'Phí giao dịch không hợp lệ.' };
    }
    const acc = state.accounts[tx.from] || { nonce: 0, balance: 0, locked: 0 };
    if (!Number.isInteger(tx.nonce) || tx.nonce !== Number(acc.nonce || 0) + 1) {
      return {
        ok: false,
        code: 'INVALID_NONCE',
        error: `Nonce không hợp lệ (nhận ${String(tx.nonce)}, cần ${Number(acc.nonce || 0) + 1}). Giao dịch có thể đã bị phát lại.`
      };
    }
    if (availableBalance(state, tx.from) < amount + fee) {
      return { ok: false, code: 'INSUFFICIENT_FUNDS', error: 'Số dư khả dụng không đủ cho giao dịch.' };
    }
    if (!verifyTransactionSignature(tx)) {
      return { ok: false, code: 'INVALID_SIGNATURE', error: 'Chữ ký Ed25519 của giao dịch không hợp lệ.' };
    }
    return { ok: true };
  }

  if (tx.type === 'FAUCET') {
    if (!isValidWalletAddress(tx.to)) {
      return { ok: false, code: 'INVALID_ADDRESS', error: 'Địa chỉ nhận faucet không hợp lệ.' };
    }
    if (amount !== faucetAmount) {
      return { ok: false, code: 'INVALID_FAUCET_AMOUNT', error: `Faucet chỉ cấp đúng ${faucetAmount} token mỗi lần.` };
    }
    if (typeof tx.fingerprint !== 'string' || !HEX_RE.test(tx.fingerprint) || tx.fingerprint.length < 16) {
      return { ok: false, code: 'INVALID_FINGERPRINT', error: 'Thiếu dấu vân tay thiết bị hợp lệ (proof chống Sybil).' };
    }
    const powNonce = Number(tx.pow?.nonce);
    if (!Number.isInteger(powNonce) || powNonce < 0) {
      return { ok: false, code: 'INVALID_FAUCET_POW', error: 'Thiếu proof-of-work hợp lệ cho faucet.' };
    }
    const expected = powHashForFaucet({
      to: tx.to,
      fingerprint: tx.fingerprint,
      amount,
      powNonce,
      chainId
    });
    if (tx.pow?.hash !== expected || !expected.startsWith('0'.repeat(faucetDifficulty))) {
      return { ok: false, code: 'INVALID_FAUCET_POW', error: 'Proof-of-work của faucet không hợp lệ hoặc quá yếu.' };
    }
    if (state.faucets[tx.fingerprint]) {
      return { ok: false, code: 'FAUCET_ALREADY_CLAIMED', error: 'Thiết bị này đã nhận faucet trước đó.' };
    }
    const claims = state.faucetClaims[tx.to] || [];
    if (claims.length >= maxFaucetPerAddress) {
      return { ok: false, code: 'FAUCET_RATE_LIMITED', error: 'Ví này đã nhận faucet quá số lần cho phép.' };
    }
    if (!verifyTransactionSignature(tx)) {
      return { ok: false, code: 'INVALID_SIGNATURE', error: 'Chữ ký Ed25519 xác nhận quyền sở hữu ví không hợp lệ.' };
    }
    return { ok: true };
  }

  if (tx.type === 'ESCROW_LOCK') {
    if (!isValidWalletAddress(tx.from)) {
      return { ok: false, code: 'INVALID_ADDRESS', error: 'Địa chỉ người yêu cầu không hợp lệ.' };
    }
    if (typeof tx.jobId !== 'string' || !tx.jobId.trim()) {
      return { ok: false, code: 'INVALID_JOB_ID', error: 'Thiếu jobId để khóa escrow.' };
    }
    if (state.escrows[tx.jobId]) {
      return { ok: false, code: 'ESCROW_EXISTS', error: `Escrow cho job ${tx.jobId} đã tồn tại.` };
    }
    if (!Number.isInteger(amount) || amount <= 0) {
      return { ok: false, code: 'INVALID_AMOUNT', error: 'Số token khóa escrow phải là số nguyên dương.' };
    }
    const acc = state.accounts[tx.from] || { nonce: 0 };
    if (!Number.isInteger(tx.nonce) || tx.nonce !== Number(acc.nonce || 0) + 1) {
      return {
        ok: false,
        code: 'INVALID_NONCE',
        error: `Nonce không hợp lệ khi khóa escrow (cần ${Number(acc.nonce || 0) + 1}).`
      };
    }
    if (availableBalance(state, tx.from) < amount) {
      return { ok: false, code: 'INSUFFICIENT_FUNDS', error: 'Số dư khả dụng không đủ để khóa escrow.' };
    }
    if (!verifyTransactionSignature(tx)) {
      return { ok: false, code: 'INVALID_SIGNATURE', error: 'Chữ ký Ed25519 của lệnh khóa escrow không hợp lệ.' };
    }
    return { ok: true };
  }

  if (tx.type === 'ESCROW_SETTLE') {
    if (opts.allowSystemOps === false) {
      return { ok: false, code: 'SYSTEM_OP_FORBIDDEN', error: 'Lệnh giải ngân chỉ được thực hiện bởi node xác thực.' };
    }
    if (tx.from !== SYSTEM_ADDRESS) {
      return { ok: false, code: 'UNAUTHORIZED_SYSTEM_OP', error: 'Lệnh giải ngân phải do hệ thống phát hành.' };
    }
    if (!isValidWalletAddress(tx.to)) {
      return { ok: false, code: 'INVALID_ADDRESS', error: 'Địa chỉ worker nhận thưởng không hợp lệ.' };
    }
    const escrow = state.escrows[tx.jobId];
    if (!escrow || escrow.status !== 'open') {
      return { ok: false, code: 'ESCROW_NOT_FOUND', error: 'Không có escrow đang mở cho job này.' };
    }
    if (state.settledJobs[tx.jobId]) {
      return { ok: false, code: 'JOB_ALREADY_SETTLED', error: 'Job đã được thanh toán (chống chi tiêu kép).' };
    }
    if (!Number.isInteger(amount) || amount <= 0 || amount > Number(escrow.amount)) {
      return { ok: false, code: 'INVALID_AMOUNT', error: 'Số token giải ngân vượt quá escrow đã khóa.' };
    }
    if (!Number.isInteger(fee) || fee < 0 || fee >= amount) {
      return { ok: false, code: 'INVALID_FEE', error: 'Phí mạng không hợp lệ.' };
    }
    if (typeof tx.evidenceHash !== 'string' || !HEX_RE.test(tx.evidenceHash) || tx.evidenceHash.length !== 64) {
      return { ok: false, code: 'INVALID_EVIDENCE', error: 'Thiếu hash bằng chứng kết quả (SHA-256) hợp lệ.' };
    }
    return { ok: true };
  }

  if (tx.type === 'ESCROW_REFUND') {
    if (opts.allowSystemOps === false) {
      return { ok: false, code: 'SYSTEM_OP_FORBIDDEN', error: 'Lệnh hoàn escrow chỉ được thực hiện bởi node xác thực.' };
    }
    if (tx.from !== SYSTEM_ADDRESS) {
      return { ok: false, code: 'UNAUTHORIZED_SYSTEM_OP', error: 'Lệnh hoàn escrow phải do hệ thống phát hành.' };
    }
    const escrow = state.escrows[tx.jobId];
    if (!escrow || escrow.status !== 'open') {
      return { ok: false, code: 'ESCROW_NOT_FOUND', error: 'Không có escrow đang mở để hoàn tiền.' };
    }
    return { ok: true };
  }

  return { ok: false, code: 'UNKNOWN_TX_TYPE', error: 'Loại giao dịch không được hỗ trợ.' };
}

export function applyTransaction(tx, state, opts = {}) {
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const fee = Number(tx.fee || 0);

  if (tx.type === 'TRANSFER') {
    const from = accountOf(state, tx.from);
    const to = accountOf(state, tx.to);
    const total = Number(tx.amount) + fee;
    from.balance -= total;
    from.locked = Math.max(0, Number(from.locked || 0));
    from.nonce = Number(from.nonce || 0) + 1;
    from.lastTimestamp = Number(tx.timestamp);
    from.totalOut += total;
    to.balance += Number(tx.amount);
    to.totalIn += Number(tx.amount);
    if (fee > 0) {
      const treasury = accountOf(state, TREASURY_ADDRESS);
      treasury.balance += fee;
      treasury.totalIn += fee;
    }
    return;
  }

  if (tx.type === 'FAUCET') {
    const to = accountOf(state, tx.to);
    to.balance += Number(tx.amount);
    to.totalIn += Number(tx.amount);
    state.faucets[tx.fingerprint] = {
      address: tx.to,
      amount: Number(tx.amount),
      claimedAt: Number(tx.timestamp)
    };
    if (!Array.isArray(state.faucetClaims[tx.to])) state.faucetClaims[tx.to] = [];
    state.faucetClaims[tx.to].push(Number(tx.timestamp));
    return;
  }

  if (tx.type === 'ESCROW_LOCK') {
    const from = accountOf(state, tx.from);
    from.locked = Number(from.locked || 0) + Number(tx.amount);
    from.nonce = Number(from.nonce || 0) + 1;
    from.lastTimestamp = Number(tx.timestamp);
    state.escrows[tx.jobId] = {
      requester: tx.from,
      amount: Number(tx.amount),
      status: 'open',
      createdAt: Number(tx.timestamp),
      requestHash: String(tx.requestHash || '')
    };
    return;
  }

  if (tx.type === 'ESCROW_SETTLE') {
    const escrow = state.escrows[tx.jobId];
    const requester = accountOf(state, escrow.requester);
    const worker = accountOf(state, tx.to);
    requester.balance = Math.max(0, Number(requester.balance) - Number(escrow.amount));
    requester.locked = Math.max(0, Number(requester.locked || 0) - Number(escrow.amount));
    requester.totalOut += Number(escrow.amount);
    worker.balance += Number(tx.amount) - fee;
    worker.totalIn += Number(tx.amount) - fee;
    if (fee > 0) {
      const treasury = accountOf(state, TREASURY_ADDRESS);
      treasury.balance += fee;
      treasury.totalIn += fee;
    }
    escrow.status = 'settled';
    escrow.settledAt = now;
    escrow.worker = tx.to;
    escrow.paid = Number(tx.amount);
    state.settledJobs[tx.jobId] = {
      worker: tx.to,
      amount: Number(tx.amount),
      fee,
      evidenceHash: tx.evidenceHash,
      settledAt: now
    };
    return;
  }

  if (tx.type === 'ESCROW_REFUND') {
    const escrow = state.escrows[tx.jobId];
    const requester = accountOf(state, escrow.requester);
    requester.locked = Math.max(0, Number(requester.locked || 0) - Number(escrow.amount));
    escrow.status = 'refunded';
    escrow.refundedAt = now;
    escrow.refundReason = String(tx.reason || '');
    return;
  }

  if (tx.type === 'GENESIS_ALLOC') {
    const to = accountOf(state, tx.to);
    to.balance += Number(tx.amount);
    to.totalIn += Number(tx.amount);
  }
}

export function validateChain(blocks, opts = {}) {
  const chainId = opts.chainId || POUW_CHAIN_ID;
  const minDifficulty = Math.max(0, Math.floor(Number(opts.minDifficulty) || 0));
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return { ok: false, code: 'EMPTY_CHAIN', error: 'Chuỗi rỗng.' };
  }
  const genesis = blocks[0];
  if (!genesis || Number(genesis.index) !== 0 || genesis.prevHash !== '0'.repeat(64)) {
    return { ok: false, code: 'INVALID_GENESIS', error: 'Khối genesis không hợp lệ.' };
  }
  if (!genesis.state || genesis.stateHash !== computeStateHash(genesis.state)) {
    return { ok: false, code: 'INVALID_GENESIS', error: 'Khối genesis có stateHash không khớp trạng thái.' };
  }
  let state = cloneState(genesis.state);
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (!block || Number(block.index) !== i) {
      return { ok: false, code: 'INVALID_INDEX', error: `Sai chỉ số khối tại vị trí ${i}.` };
    }
    if (i > 0) {
      const prev = blocks[i - 1];
      if (block.prevHash !== prev.hash) {
        return { ok: false, code: 'BROKEN_CHAIN', error: `Chuỗi hash bị gãy tại khối ${i}.` };
      }
      if (!Number.isFinite(Number(block.timestamp)) || Number(block.timestamp) <= Number(prev.timestamp)) {
        return { ok: false, code: 'INVALID_TIMESTAMP', error: `Timestamp khối ${i} không tăng dần.` };
      }
      if (Number(block.difficulty) < minDifficulty) {
        return { ok: false, code: 'LOW_DIFFICULTY', error: `Khối ${i} có độ khó thấp hơn mức tối thiểu.` };
      }
      const hash = computeBlockHash(block);
      if (hash !== block.hash) {
        return { ok: false, code: 'INVALID_BLOCK_HASH', error: `Hash khối ${i} không khớp nội dung.` };
      }
      if (!String(block.hash).startsWith('0'.repeat(Math.max(0, Number(block.difficulty) || 0)))) {
        return { ok: false, code: 'INVALID_BLOCK_POW', error: `Khối ${i} không đạt proof-of-work.` };
      }
    }
    if (!Array.isArray(block.txs) || block.txs.length > MAX_BLOCK_TXS) {
      return { ok: false, code: 'INVALID_BLOCK_TXS', error: `Danh sách giao dịch khối ${i} không hợp lệ.` };
    }
    if (computeMerkleRoot(block.txs) !== block.merkleRoot) {
      return { ok: false, code: 'INVALID_MERKLE_ROOT', error: `Merkle root khối ${i} không khớp giao dịch.` };
    }
    if (i === 0) {
      // Genesis is the root of trust: its allocation is validated by the stateHash
      // above, so balances can never be added later without breaking block 1.
      continue;
    }
    const quorum = Number(block.quorum);
    if (!Number.isInteger(quorum) || quorum < 1) {
      return { ok: false, code: 'INVALID_QUORUM', error: `Khối ${i} có quorum không hợp lệ.` };
    }
    for (const tx of block.txs) {
      const check = validateTransaction(tx, state, {
        chainId,
        now: Number(block.timestamp),
        maxClockSkewMs: MAX_CLOCK_SKEW_MS,
        faucetAmount: opts.faucetAmount || 100,
        faucetDifficulty: opts.faucetDifficulty ?? 3,
        maxFaucetPerAddress: opts.maxFaucetPerAddress || 3,
        allowSystemOps: true
      });
      if (!check.ok) {
        return {
          ok: false,
          code: 'INVALID_TX_IN_BLOCK',
          error: `Giao dịch trong khối ${i} không hợp lệ: ${check.error}`
        };
      }
      applyTransaction(tx, state, { now: Number(block.timestamp) });
    }
    if (block.stateHash !== computeStateHash(state)) {
      return {
        ok: false,
        code: 'STATE_HASH_MISMATCH',
        error: `Số dư/trạng thái trong khối ${i} đã bị sửa (stateHash không khớp).`
      };
    }
    if (block.state && canonicalJson(block.state) !== canonicalJson(state)) {
      return {
        ok: false,
        code: 'STATE_TAMPERED',
        error: `Bản sao trạng thái trong khối ${i} không khớp chuỗi giao dịch (số dư bị sửa).`
      };
    }
  }
  const last = blocks[blocks.length - 1];
  return { ok: true, state, height: blocks.length - 1, tipHash: last.hash, work: blocks.reduce((sum, b) => sum + (Number(b.difficulty) || 0), 0) };
}

export class SurvivalLedger {
  constructor({
    dataDir,
    chainId = POUW_CHAIN_ID,
    nodeId = '',
    difficulty = 2,
    genesisAlloc = [],
    faucetAmount = 100,
    faucetDifficulty = 4,
    maxFaucetPerAddress = 3,
    activeNodes = 1,
    ledgerFilename = DEFAULT_LEDGER_FILENAME,
    anchorFilename = DEFAULT_ANCHOR_FILENAME,
    clock = () => Date.now(),
    fsync = false
  } = {}) {
    if (!dataDir) throw new Error('SurvivalLedger cần dataDir.');
    this.dataDir = path.resolve(String(dataDir));
    this.chainId = chainId;
    this.nodeId = nodeId;
    this.difficulty = Math.max(0, Math.min(6, Math.floor(Number(difficulty) || 0)));
    this.faucetAmount = Math.max(1, Math.min(MAX_FAUCET_AMOUNT, Math.floor(Number(faucetAmount) || 100)));
    this.faucetDifficulty = Math.max(0, Math.min(5, Math.floor(Number(faucetDifficulty) ?? 4)));
    this.maxFaucetPerAddress = Math.max(1, Math.floor(Number(maxFaucetPerAddress) || 3));
    this.clock = typeof clock === 'function' ? clock : () => Date.now();
    this.fsync = Boolean(fsync);
    this.ledgerPath = path.join(this.dataDir, ledgerFilename);
    this.anchorPath = path.join(this.dataDir, anchorFilename);
    this.genesisAlloc = Array.isArray(genesisAlloc) ? genesisAlloc : [];

    this.blocks = [];
    this.state = createEmptyState();
    this.mempool = [];
    this.tampered = false;
    this.integrityError = '';
    this.activeNodes = Math.max(1, Math.floor(Number(activeNodes) || 1));
    this.quorum = computeQuorum(this.activeNodes);
    this._lock = Promise.resolve();
    this.loadedFromDisk = false;

    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    this._load();
  }

  _withLock(fn) {
    const run = this._lock.then(fn, fn);
    this._lock = run.then(() => undefined, () => undefined);
    return run;
  }

  _atomicWrite(filePath, data) {
    const tmp = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(data, null, 2));
      if (this.fsync) fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, filePath);
    try { fs.chmodSync(filePath, 0o600); } catch {}
  }

  _load() {
    if (!fs.existsSync(this.ledgerPath)) {
      this.blocks = [createGenesisBlock({ chainId: this.chainId, alloc: this.genesisAlloc })];
      this.state = cloneState(this.blocks[0].state);
      this._persist();
      this.loadedFromDisk = false;
      return;
    }

    let parsed = null;
    try {
      parsed = JSON.parse(fs.readFileSync(this.ledgerPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (err) {
      this._markTampered(`Không đọc được tệp sổ cái: ${err.message}`);
      return;
    }
    const blocks = Array.isArray(parsed) ? parsed : parsed?.blocks;
    if (!Array.isArray(blocks) || blocks.length === 0) {
      this._markTampered('Tệp sổ cái không có khối hợp lệ.');
      return;
    }

    const check = validateChain(blocks, {
      chainId: this.chainId,
      minDifficulty: 0,
      faucetAmount: this.faucetAmount,
      faucetDifficulty: this.faucetDifficulty,
      maxFaucetPerAddress: this.maxFaucetPerAddress
    });
    if (!check.ok) {
      this.blocks = blocks;
      this._markTampered(check.error);
      return;
    }

    // Fork / rewrite detection: the anchor file pins the tip we last wrote.
    if (fs.existsSync(this.anchorPath)) {
      try {
        const anchor = JSON.parse(fs.readFileSync(this.anchorPath, 'utf8'));
        const anchorHeight = Number(anchor.height);
        if (Number.isInteger(anchorHeight) && anchorHeight >= 0) {
          if (anchorHeight >= blocks.length) {
            this.blocks = blocks;
            this._markTampered('Sổ cái bị cắt ngắn so với mốc neo (anchor) đã lưu.');
            return;
          }
          const anchored = blocks[anchorHeight];
          if (!anchored || anchored.hash !== anchor.hash || anchored.stateHash !== anchor.stateHash) {
            this.blocks = blocks;
            this._markTampered('Sổ cái bị thay thế bằng chuỗi khác (không khớp mốc neo).');
            return;
          }
        }
      } catch {
        // A corrupt anchor must not brick the ledger; chain validation already passed.
      }
    }

    this.blocks = blocks;
    this.state = check.state;
    this.tampered = false;
    this.integrityError = '';
    this.loadedFromDisk = true;
  }

  _markTampered(reason) {
    this.tampered = true;
    this.integrityError = String(reason || 'Phát hiện sổ cái bị sửa đổi.');
    this.state = createEmptyState();
    try {
      if (fs.existsSync(this.ledgerPath)) {
        fs.copyFileSync(this.ledgerPath, `${this.ledgerPath}.tampered-${Date.now()}.bak`);
      }
    } catch {}
  }

  _persist() {
    this._atomicWrite(this.ledgerPath, {
      chainId: this.chainId,
      version: LEDGER_VERSION,
      updatedAt: this.clock(),
      blocks: this.blocks
    });
    const tip = this.blocks[this.blocks.length - 1];
    this._atomicWrite(this.anchorPath, {
      chainId: this.chainId,
      height: tip.index,
      hash: tip.hash,
      stateHash: tip.stateHash,
      updatedAt: this.clock()
    });
  }

  get height() {
    return this.blocks.length - 1;
  }

  setActiveNodes(activeNodes) {
    this.activeNodes = Math.max(1, Math.floor(Number(activeNodes) || 1));
    this.quorum = computeQuorum(this.activeNodes);
    return this.quorum;
  }

  accountOf(address) {
    const acc = this.state.accounts[String(address || '')];
    return {
      address: String(address || ''),
      balance: Number(acc?.balance || 0),
      locked: Number(acc?.locked || 0),
      available: acc ? availableBalance(this.state, address) : 0,
      nonce: Number(acc?.nonce || 0),
      lastTimestamp: Number(acc?.lastTimestamp || 0),
      totalIn: Number(acc?.totalIn || 0),
      totalOut: Number(acc?.totalOut || 0)
    };
  }

  balanceOf(address) {
    return this.accountOf(address).available;
  }

  nonceOf(address) {
    return this.accountOf(address).nonce;
  }

  getEscrow(jobId) {
    const escrow = this.state.escrows[String(jobId || '')];
    return escrow ? JSON.parse(JSON.stringify(escrow)) : null;
  }

  listEscrows() {
    return Object.entries(this.state.escrows).map(([jobId, escrow]) => ({ jobId, ...JSON.parse(JSON.stringify(escrow)) }));
  }

  assertWritable() {
    if (this.tampered) {
      const err = new Error(`Sổ cái đang bị khóa do phát hiện sửa đổi: ${this.integrityError}`);
      err.code = 'LEDGER_TAMPERED';
      throw err;
    }
  }

  async submitTransaction(tx) {
    return this._withLock(async () => {
      if (this.tampered) {
        return { ok: false, code: 'CHAIN_TAMPERED', error: this.integrityError };
      }
      const now = this.clock();
      const check = validateTransaction(tx, this.state, {
        chainId: this.chainId,
        now,
        faucetAmount: this.faucetAmount,
        faucetDifficulty: this.faucetDifficulty,
        maxFaucetPerAddress: this.maxFaucetPerAddress,
        allowSystemOps: true
      });
      if (!check.ok) return check;

      this.mempool.push(JSON.parse(JSON.stringify(tx)));
      const block = this._sealBlock();
      return {
        ok: true,
        txHash: computeTransactionHash(tx),
        block: block ? this._publicBlock(block) : null,
        account: tx.from && isValidWalletAddress(tx.from) ? this.accountOf(tx.from) : undefined
      };
    });
  }

  _sealBlock() {
    const txs = this.mempool.splice(0, this.mempool.length);
    if (txs.length === 0) return null;

    const now = this.clock();
    const prev = this.blocks[this.blocks.length - 1];
    const timestamp = Math.max(now, prev.timestamp + 1);
    const nextState = cloneState(this.state);
    for (const tx of txs) {
      // Apply with the block timestamp, never the raw wall clock. Escrow settle/refund
      // stamp settledAt into state, and chain validation recomputes state from the block
      // timestamp; using clock() here produced a different stateHash whenever two blocks
      // were sealed in the same millisecond, so a restart flagged its own chain as tampered.
      applyTransaction(tx, nextState, { now: timestamp });
    }
    const stateHash = computeStateHash(nextState);
    const headerBase = {
      chainId: this.chainId,
      version: LEDGER_VERSION,
      index: prev.index + 1,
      timestamp,
      prevHash: prev.hash,
      merkleRoot: computeMerkleRoot(txs),
      stateHash,
      difficulty: this.difficulty,
      quorum: computeQuorum(this.activeNodes).required,
      proposer: this.nodeId || 'local-node'
    };
    const header = mineBlockHeader(headerBase, this.difficulty);
    const block = { ...header, txs, state: nextState };

    // Persist first; only then commit the in-memory state. A failed disk write leaves
    // the ledger untouched instead of a half-applied balance.
    const candidateBlocks = [...this.blocks, block];
    const previousBlocks = this.blocks;
    this.blocks = candidateBlocks;
    try {
      this._persist();
    } catch (err) {
      this.blocks = previousBlocks;
      this.mempool.unshift(...txs);
      throw err;
    }
    this.state = nextState;
    return block;
  }

  _publicBlock(block) {
    return {
      index: block.index,
      timestamp: block.timestamp,
      prevHash: block.prevHash,
      merkleRoot: block.merkleRoot,
      stateHash: block.stateHash,
      difficulty: block.difficulty,
      quorum: block.quorum,
      proposer: block.proposer,
      nonce: block.nonce,
      hash: block.hash,
      txCount: Array.isArray(block.txs) ? block.txs.length : 0
    };
  }

  async transfer({ wallet, from, to, amount, fee = 0, nonce, timestamp } = {}) {
    const sender = wallet || null;
    const address = sender?.walletAddress || from;
    if (!sender?.privateKeyPem) {
      return { ok: false, code: 'SIGNER_REQUIRED', error: 'Cần ví đã mở khóa để ký giao dịch chuyển token.' };
    }
    const { signTransaction } = await import('./crypto-wallet.mjs');
    const tx = {
      type: 'TRANSFER',
      chainId: this.chainId,
      from: address,
      to,
      amount: Math.floor(Number(amount) || 0),
      fee: Math.floor(Number(fee) || 0),
      nonce: Number.isInteger(nonce) ? nonce : this.nonceOf(address) + 1,
      timestamp: Number.isFinite(timestamp) ? timestamp : this.clock(),
      publicKey: sender.publicKeyPem
    };
    return this.submitTransaction(signTransaction(sender, tx));
  }

  async escrowLock({ wallet, from, jobId, amount, requestHash = '', nonce, timestamp } = {}) {
    const sender = wallet || null;
    const address = sender?.walletAddress || from;
    if (!sender?.privateKeyPem) {
      return { ok: false, code: 'SIGNER_REQUIRED', error: 'Cần ví đã mở khóa để ký lệnh khóa escrow.' };
    }
    const { signTransaction } = await import('./crypto-wallet.mjs');
    const tx = {
      type: 'ESCROW_LOCK',
      chainId: this.chainId,
      from: address,
      to: SYSTEM_ADDRESS,
      jobId: String(jobId || ''),
      amount: Math.floor(Number(amount) || 0),
      fee: 0,
      nonce: Number.isInteger(nonce) ? nonce : this.nonceOf(address) + 1,
      timestamp: Number.isFinite(timestamp) ? timestamp : this.clock(),
      requestHash: String(requestHash || ''),
      publicKey: sender.publicKeyPem
    };
    return this.submitTransaction(signTransaction(sender, tx));
  }

  async escrowSettle({ jobId, workerAddress, amount, fee = 0, evidenceHash, reason = '' } = {}) {
    const escrow = this.state.escrows[String(jobId || '')];
    const payout = Number.isInteger(amount) ? amount : Number(escrow?.amount || 0);
    const tx = {
      type: 'ESCROW_SETTLE',
      chainId: this.chainId,
      from: SYSTEM_ADDRESS,
      to: workerAddress,
      jobId: String(jobId || ''),
      amount: payout,
      fee: Math.max(0, Math.min(Math.floor(Number(fee) || 0), payout - 1)),
      timestamp: this.clock(),
      evidenceHash: String(evidenceHash || ''),
      reason: String(reason || '')
    };
    return this.submitTransaction(tx);
  }

  async escrowRefund({ jobId, reason = '' } = {}) {
    const tx = {
      type: 'ESCROW_REFUND',
      chainId: this.chainId,
      from: SYSTEM_ADDRESS,
      jobId: String(jobId || ''),
      amount: Number(this.state.escrows[String(jobId || '')]?.amount || 0),
      fee: 0,
      timestamp: this.clock(),
      reason: String(reason || '')
    };
    return this.submitTransaction(tx);
  }

  async faucetClaim({ wallet, address, fingerprint, powNonce, timestamp } = {}) {
    const recipient = address || wallet?.walletAddress;
    if (!wallet?.privateKeyPem) {
      return { ok: false, code: 'SIGNER_REQUIRED', error: 'Cần ví để ký yêu cầu faucet.' };
    }
    const { signTransaction } = await import('./crypto-wallet.mjs');
    const nonce = Number.isInteger(powNonce) ? powNonce : findFaucetPowNonce({
      to: recipient,
      fingerprint,
      amount: this.faucetAmount,
      difficulty: this.faucetDifficulty,
      chainId: this.chainId
    });
    const powHash = powHashForFaucet({
      to: recipient,
      fingerprint,
      amount: this.faucetAmount,
      powNonce: nonce,
      chainId: this.chainId
    });
    const tx = {
      type: 'FAUCET',
      chainId: this.chainId,
      from: SYSTEM_ADDRESS,
      to: recipient,
      amount: this.faucetAmount,
      fee: 0,
      nonce: 0,
      timestamp: Number.isFinite(timestamp) ? timestamp : this.clock(),
      fingerprint,
      pow: { nonce, hash: powHash },
      publicKey: wallet.publicKeyPem
    };
    delete tx.nonce;
    return this.submitTransaction(signTransaction(wallet, tx));
  }

  verifyIntegrity() {
    const tip = this.blocks[this.blocks.length - 1] || null;
    return {
      ok: !this.tampered,
      tampered: this.tampered,
      error: this.integrityError || '',
      height: this.height,
      tipHash: tip?.hash || '',
      stateHash: tip?.stateHash || '',
      quorum: computeQuorum(this.activeNodes),
      activeNodes: this.activeNodes,
      loadedFromDisk: this.loadedFromDisk
    };
  }

  exportChain() {
    return { chainId: this.chainId, version: LEDGER_VERSION, blocks: JSON.parse(JSON.stringify(this.blocks)) };
  }

  async reconcile(remoteBlocks) {
    return this._withLock(async () => {
      if (!Array.isArray(remoteBlocks) || remoteBlocks.length < 2) {
        return { ok: false, adopted: false, reason: 'Chuỗi từ peer rỗng hoặc quá ngắn.' };
      }
      const check = validateChain(remoteBlocks, {
        chainId: this.chainId,
        minDifficulty: this.difficulty,
        faucetAmount: this.faucetAmount,
        faucetDifficulty: this.faucetDifficulty,
        maxFaucetPerAddress: this.maxFaucetPerAddress
      });
      if (!check.ok) return { ok: false, adopted: false, reason: check.error, code: check.code };
      const localWork = this.blocks.reduce((sum, b) => sum + (Number(b.difficulty) || 0), 0);
      const better = check.height > this.height || (check.height === this.height && check.work > localWork);
      if (!better) {
        return { ok: true, adopted: false, reason: 'Chuỗi cục bộ đã là chuỗi nặng nhất.', height: this.height };
      }
      const previousBlocks = this.blocks;
      const previousState = this.state;
      this.blocks = JSON.parse(JSON.stringify(remoteBlocks));
      this.state = check.state;
      try {
        this._persist();
      } catch (err) {
        this.blocks = previousBlocks;
        this.state = previousState;
        return { ok: false, adopted: false, reason: err.message };
      }
      return { ok: true, adopted: true, height: this.height, tipHash: this.blocks[this.blocks.length - 1].hash };
    });
  }
}

export function findFaucetPowNonce({ to, fingerprint, amount, difficulty, chainId = POUW_CHAIN_ID, maxIterations = 5_000_000 }) {
  const prefix = '0'.repeat(Math.max(0, Math.floor(Number(difficulty) || 0)));
  for (let nonce = 0; nonce < maxIterations; nonce += 1) {
    const hash = powHashForFaucet({ to, fingerprint, amount, powNonce: nonce, chainId });
    if (hash.startsWith(prefix)) return nonce;
  }
  throw new Error('Không tìm được proof-of-work cho faucet trong giới hạn cho phép.');
}

export function faucetPowHash({ to, fingerprint, amount, powNonce, chainId = POUW_CHAIN_ID }) {
  return powHashForFaucet({ to, fingerprint, amount, powNonce, chainId });
}
