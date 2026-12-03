import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';

export const ALLIANCE_CHAIN_ID = 'tunlink-swarm-alliance-mainnet-v1';
export const WELCOME_GRANT_TOKENS = 10_000_000;
export const MIN_JOB_TOKENS = 100;
export const DEFAULT_BLOCK_DIFFICULTY = 3;
export const GRANT_POW_DIFFICULTY = 3;
export const ALLIANCE_WALLET_FILENAME = 'swarm-alliance.wallet.json';
export const ALLIANCE_CHAIN_FILENAME = 'swarm-alliance.chain.json';

const LARGE_MODEL_RE = /\b(27b|30b|32b|34b|70b|72b|120b|405b)\b/i;
const HEX_RE = /^[a-f0-9]+$/i;

function serializeCanonical(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (t === 'string') return JSON.stringify(value);
  if (t === 'bigint') return JSON.stringify(value.toString());
  if (t === 'undefined' || t === 'function' || t === 'symbol') return undefined;

  if (typeof value.toJSON === 'function') {
    return serializeCanonical(value.toJSON());
  }

  if (Array.isArray(value)) {
    const items = [];
    for (let i = 0; i < value.length; i += 1) {
      const serialized = serializeCanonical(value[i]);
      items.push(serialized === undefined ? 'null' : serialized);
    }
    return `[${items.join(',')}]`;
  }

  const keys = Object.keys(value).sort();
  const pairs = [];
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    const serialized = serializeCanonical(value[key]);
    if (serialized !== undefined) {
      pairs.push(`${JSON.stringify(key)}:${serialized}`);
    }
  }
  return `{${pairs.join(',')}}`;
}

export function canonicalJson(value) {
  const result = serializeCanonical(value);
  return result === undefined ? 'null' : result;
}

export function sha256Hex(input) {
  const buf = Buffer.isBuffer(input)
    ? input
    : input instanceof Uint8Array
      ? Buffer.from(input)
      : Buffer.from(String(input ?? ''), 'utf8');
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function computeTransactionHash(tx) {
  return sha256Hex(canonicalJson(tx));
}

export function computeMerkleRoot(transactions) {
  if (!Array.isArray(transactions) || transactions.length === 0) {
    return sha256Hex(`EMPTY_MERKLE:${ALLIANCE_CHAIN_ID}`);
  }

  let level = transactions.map((tx) => computeTransactionHash(tx));
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : left;
      const combined = Buffer.concat([Buffer.from(left, 'hex'), Buffer.from(right, 'hex')]);
      next.push(sha256Hex(combined));
    }
    level = next;
  }
  return level[0];
}

export function deriveWalletAddress(publicKeyPem) {
  const keyObj = crypto.createPublicKey(publicKeyPem);
  const der = keyObj.export({ type: 'spki', format: 'der' });
  return `TLA1_${sha256Hex(der).slice(0, 32)}`;
}

function safeDeriveWalletAddress(publicKeyPem) {
  if (typeof publicKeyPem !== 'string' || !publicKeyPem.trim()) return '';
  try {
    return deriveWalletAddress(publicKeyPem);
  } catch {
    return '';
  }
}

export function computeHardwareFingerprint(hardwareSeed) {
  if (hardwareSeed !== undefined && hardwareSeed !== null && hardwareSeed !== '') {
    if (Buffer.isBuffer(hardwareSeed)) {
      return sha256Hex(Buffer.concat([Buffer.from('TLA_HW_SEED:', 'utf8'), hardwareSeed]));
    }
    const normalized = typeof hardwareSeed === 'object'
      ? canonicalJson(hardwareSeed)
      : String(hardwareSeed);
    return sha256Hex(`TLA_HW_SEED:${normalized}`);
  }

  const cpus = os.cpus();
  const traits = {
    platform: os.platform(),
    arch: os.arch(),
    hostname: os.hostname(),
    cpuModel: Array.isArray(cpus) && cpus[0]?.model ? String(cpus[0].model) : '',
    totalmem: Number(os.totalmem()) || 0
  };
  return sha256Hex(canonicalJson(traits));
}

export function generateWallet(hardwareSeed) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  const der = crypto.createPublicKey(publicKey).export({ type: 'spki', format: 'der' });
  const walletAddress = deriveWalletAddress(publicKey);
  const publicKeyHex = der.toString('hex');
  const hardwareFingerprint = computeHardwareFingerprint(hardwareSeed);
  return {
    walletAddress,
    publicKeyPem: publicKey,
    privateKeyPem: privateKey,
    publicKeyHex,
    hardwareFingerprint,
    createdAt: Date.now()
  };
}

export function signPayload(privateKeyPem, payloadObj) {
  const buf = Buffer.from(canonicalJson(payloadObj), 'utf8');
  return crypto.sign(null, buf, privateKeyPem).toString('base64');
}

export function verifyPayloadSignature(publicKeyPem, payloadObj, signatureB64) {
  if (typeof publicKeyPem !== 'string' || !publicKeyPem.trim()) return false;
  if (typeof signatureB64 !== 'string' || !signatureB64.trim()) return false;
  try {
    const buf = Buffer.from(canonicalJson(payloadObj), 'utf8');
    const sigBuf = Buffer.from(signatureB64, 'base64');
    if (sigBuf.length === 0) return false;
    return crypto.verify(null, buf, publicKeyPem, sigBuf);
  } catch {
    return false;
  }
}

export function computeBlockHash(blockHeader) {
  return sha256Hex(
    canonicalJson({
      chainId: ALLIANCE_CHAIN_ID,
      index: blockHeader.index,
      timestamp: blockHeader.timestamp,
      prevHash: blockHeader.prevHash,
      merkleRoot: blockHeader.merkleRoot,
      difficulty: blockHeader.difficulty,
      nonce: blockHeader.nonce,
      proposerAddress: blockHeader.proposerAddress,
      proposerVersion: blockHeader.proposerVersion,
      proposerIntegrityHash: blockHeader.proposerIntegrityHash
    })
  );
}

export function mineProofOfWork(baseObj, difficulty) {
  const diff = Math.max(0, Math.floor(Number(difficulty) || 0));
  const prefix = '0'.repeat(diff);
  let nonce = 0;
  while (true) {
    const hash = sha256Hex(canonicalJson({ ...baseObj, nonce }));
    if (hash.startsWith(prefix)) {
      return { nonce, hash };
    }
    nonce += 1;
  }
}

function mineWelcomeGrantPoW(baseObj, difficulty) {
  const diff = Math.max(0, Math.floor(Number(difficulty) || 0));
  const prefix = '0'.repeat(diff);
  let powNonce = 0;
  while (true) {
    const powHash = sha256Hex(canonicalJson({ ...baseObj, powNonce }));
    if (powHash.startsWith(prefix)) {
      return { powNonce, powHash };
    }
    powNonce += 1;
  }
}

export function createGenesisBlock() {
  const header = {
    chainId: ALLIANCE_CHAIN_ID,
    index: 0,
    timestamp: 1764720000000,
    prevHash: '0'.repeat(64),
    merkleRoot: computeMerkleRoot([]),
    difficulty: 0,
    nonce: 0,
    proposerAddress: 'TLA1_GENESIS_ALLIANCE_PROTOCOL',
    proposerVersion: '5.7.0',
    proposerIntegrityHash: 'genesis'
  };
  return {
    ...header,
    proposerPubKeyPem: '',
    transactions: [],
    hash: computeBlockHash(header),
    proposerSignature: 'genesis'
  };
}

export function calculateComputeCost({
  promptTokens = 0,
  completionTokens = 0,
  engineType = 'local-ai',
  modelName = '',
  multiplier = null
} = {}) {
  const baseUnits =
    Math.max(0, Number(promptTokens) || 0) +
    Math.max(0, Number(completionTokens) || 0) * 2;

  let mult;
  if (multiplier !== null && multiplier !== undefined && Number.isFinite(Number(multiplier)) && Number(multiplier) > 0) {
    mult = Number(multiplier);
  } else if (engineType !== 'local-ai') {
    mult = 3.0;
  } else if (LARGE_MODEL_RE.test(String(modelName || ''))) {
    mult = 1.5;
  } else {
    mult = 1.0;
  }

  return Math.max(MIN_JOB_TOKENS, Math.ceil(baseUnits * mult));
}

function createEmptyLedgerState() {
  return {
    accounts: new Map(),
    welcomeClaimedWallets: new Set(),
    welcomeClaimedHardware: new Set(),
    settledJobIds: new Set(),
    totalSupply: 0,
    txCount: 0
  };
}

function cloneLedgerState(state) {
  const accounts = new Map();
  for (const [addr, acc] of state.accounts.entries()) {
    accounts.set(addr, { ...acc });
  }
  return {
    accounts,
    welcomeClaimedWallets: new Set(state.welcomeClaimedWallets),
    welcomeClaimedHardware: new Set(state.welcomeClaimedHardware),
    settledJobIds: new Set(state.settledJobIds),
    totalSupply: state.totalSupply,
    txCount: state.txCount
  };
}

function getOrCreateAccount(ledgerState, walletAddress) {
  let acc = ledgerState.accounts.get(walletAddress);
  if (!acc) {
    acc = {
      walletAddress,
      balance: 0,
      welcomeGrantClaimed: false,
      earnedTotal: 0,
      spentTotal: 0,
      jobsProvided: 0,
      jobsRequested: 0
    };
    ledgerState.accounts.set(walletAddress, acc);
  }
  return acc;
}

function buildWelcomeGrantSignBody(tx) {
  return {
    type: 'WELCOME_GRANT',
    chainId: tx.chainId || ALLIANCE_CHAIN_ID,
    toAddress: tx.toAddress,
    amount: tx.amount,
    hardwareFingerprint: tx.hardwareFingerprint,
    timestamp: tx.timestamp,
    powNonce: tx.powNonce,
    powHash: tx.powHash
  };
}

function buildBlockSignBody(block) {
  return {
    chainId: block.chainId,
    index: block.index,
    timestamp: block.timestamp,
    prevHash: block.prevHash,
    merkleRoot: block.merkleRoot,
    difficulty: block.difficulty,
    nonce: block.nonce,
    proposerAddress: block.proposerAddress,
    proposerVersion: block.proposerVersion,
    proposerIntegrityHash: block.proposerIntegrityHash,
    hash: block.hash
  };
}

function stripSignature(envelope) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return null;
  const { signature, ...rest } = envelope;
  return { signature, payload: rest };
}

export function validateTransaction(tx, ledgerState, opts = {}) {
  if (!tx || typeof tx !== 'object' || Array.isArray(tx)) {
    return { ok: false, error: 'Giao dịch không hợp lệ (không phải object).', code: 'INVALID_TX_OBJECT' };
  }
  if (!ledgerState || !(ledgerState.accounts instanceof Map)) {
    return { ok: false, error: 'Trạng thái sổ cái không hợp lệ.', code: 'INVALID_LEDGER_STATE' };
  }

  const grantDifficulty = Math.max(
    0,
    Math.floor(
      opts.grantDifficulty !== undefined && opts.grantDifficulty !== null
        ? Number(opts.grantDifficulty)
        : GRANT_POW_DIFFICULTY
    )
  );

  if (tx.type === 'WELCOME_GRANT') {
    if (tx.amount !== WELCOME_GRANT_TOKENS) {
      return {
        ok: false,
        error: `Số lượng Welcome Grant phải đúng ${WELCOME_GRANT_TOKENS} Token.`,
        code: 'INVALID_GRANT_AMOUNT'
      };
    }

    const derived = safeDeriveWalletAddress(tx.toPubKeyPem);
    if (!derived || derived !== tx.toAddress) {
      return {
        ok: false,
        error: 'Địa chỉ ví không khớp với khóa công khai Ed25519.',
        code: 'INVALID_GRANT_ADDRESS'
      };
    }

    if (typeof tx.hardwareFingerprint !== 'string' || tx.hardwareFingerprint.length < 16 || !HEX_RE.test(tx.hardwareFingerprint)) {
      return {
        ok: false,
        error: 'Dấu vân tay phần cứng (hardwareFingerprint) không hợp lệ.',
        code: 'INVALID_HARDWARE_FINGERPRINT'
      };
    }

    if (!Number.isFinite(Number(tx.timestamp)) || !Number.isInteger(tx.powNonce) || tx.powNonce < 0) {
      return {
        ok: false,
        error: 'Thông số thời gian hoặc powNonce của Welcome Grant không hợp lệ.',
        code: 'INVALID_GRANT_POW_FIELDS'
      };
    }

    const expectedPowHash = sha256Hex(
      canonicalJson({
        type: 'WELCOME_GRANT',
        toAddress: tx.toAddress,
        hardwareFingerprint: tx.hardwareFingerprint,
        timestamp: tx.timestamp,
        powNonce: tx.powNonce
      })
    );
    const powPrefix = '0'.repeat(grantDifficulty);
    if (tx.powHash !== expectedPowHash || !tx.powHash.startsWith(powPrefix)) {
      return {
        ok: false,
        error: 'Proof-of-Work chống tạo ví ảo của Welcome Grant không hợp lệ.',
        code: 'INVALID_GRANT_POW'
      };
    }

    const signBody = buildWelcomeGrantSignBody(tx);
    if (!verifyPayloadSignature(tx.toPubKeyPem, signBody, tx.signature)) {
      return {
        ok: false,
        error: 'Chữ ký Ed25519 của giao dịch Welcome Grant không hợp lệ.',
        code: 'INVALID_GRANT_SIGNATURE'
      };
    }

    if (ledgerState.welcomeClaimedWallets.has(tx.toAddress)) {
      return {
        ok: false,
        error: 'Ví này đã nhận quỹ khởi đầu 10,000,000 Token trước đó.',
        code: 'WALLET_GRANT_ALREADY_CLAIMED'
      };
    }

    if (ledgerState.welcomeClaimedHardware.has(tx.hardwareFingerprint)) {
      return {
        ok: false,
        error: 'Thiết bị này đã nhận quỹ 10,000,000 Token miễn phí trước đó (chống tạo ví ảo).',
        code: 'HARDWARE_GRANT_ALREADY_CLAIMED'
      };
    }

    return { ok: true };
  }

  if (tx.type === 'COMPUTE_SETTLE') {
    if (typeof tx.jobId !== 'string' || !tx.jobId.trim()) {
      return { ok: false, error: 'Thiếu mã jobId trong giao dịch thanh toán.', code: 'INVALID_JOB_ID' };
    }

    if (!tx.requesterAddress || !tx.providerAddress || tx.requesterAddress === tx.providerAddress) {
      return {
        ok: false,
        error: 'Không cho phép tự thanh toán cho chính mình (chống tự giao dịch).',
        code: 'SELF_DEALING_FORBIDDEN'
      };
    }

    const derivedReq = safeDeriveWalletAddress(tx.requesterPubKeyPem);
    if (!derivedReq || derivedReq !== tx.requesterAddress) {
      return {
        ok: false,
        error: 'Khóa công khai của bên yêu cầu (requester) không khớp địa chỉ ví.',
        code: 'INVALID_REQUESTER_KEY'
      };
    }

    const derivedProv = safeDeriveWalletAddress(tx.providerPubKeyPem);
    if (!derivedProv || derivedProv !== tx.providerAddress) {
      return {
        ok: false,
        error: 'Khóa công khai của bên cung cấp AI (provider) không khớp địa chỉ ví.',
        code: 'INVALID_PROVIDER_KEY'
      };
    }

    if (ledgerState.settledJobIds.has(tx.jobId)) {
      return {
        ok: false,
        error: `Tác vụ ${tx.jobId} đã được thanh toán trên chuỗi (chống phát lại / chi tiêu kép).`,
        code: 'JOB_ALREADY_SETTLED'
      };
    }

    if (
      !Number.isInteger(tx.billedTokens) ||
      !Number.isInteger(tx.maxTokenBudget) ||
      tx.billedTokens < MIN_JOB_TOKENS ||
      tx.billedTokens > tx.maxTokenBudget
    ) {
      return {
        ok: false,
        error: 'Số Token thanh toán (billedTokens) nằm ngoài giới hạn hợp lệ hoặc vượt quá ngân sách tối đa.',
        code: 'INVALID_BILLED_TOKENS'
      };
    }

    const { jobRequest, jobResult, receiptAck } = tx;
    const reqParts = stripSignature(jobRequest);
    const resParts = stripSignature(jobResult);
    const ackParts = stripSignature(receiptAck);
    if (!reqParts || !resParts || !ackParts) {
      return {
        ok: false,
        error: 'Thiếu bộ chứng từ ký 3 bước (jobRequest, jobResult, receiptAck).',
        code: 'MISSING_SETTLE_ENVELOPES'
      };
    }

    // Cross-check envelope bindings
    if (
      jobRequest.jobId !== tx.jobId ||
      jobResult.jobId !== tx.jobId ||
      receiptAck.jobId !== tx.jobId
    ) {
      return { ok: false, error: 'jobId không đồng nhất giữa các chứng từ ký.', code: 'JOB_ID_MISMATCH' };
    }

    if (
      jobRequest.requesterAddress !== tx.requesterAddress ||
      jobRequest.providerAddress !== tx.providerAddress ||
      jobResult.requesterAddress !== tx.requesterAddress ||
      jobResult.providerAddress !== tx.providerAddress ||
      receiptAck.requesterAddress !== tx.requesterAddress ||
      receiptAck.providerAddress !== tx.providerAddress
    ) {
      return {
        ok: false,
        error: 'Địa chỉ bên yêu cầu hoặc bên cung cấp không đồng nhất giữa 3 chứng từ.',
        code: 'PARTY_ADDRESS_MISMATCH'
      };
    }

    if (jobRequest.maxTokenBudget !== tx.maxTokenBudget) {
      return {
        ok: false,
        error: 'maxTokenBudget không khớp với jobRequest đã ký.',
        code: 'BUDGET_MISMATCH'
      };
    }

    // 1. Verify jobRequest signature by requester
    if (!verifyPayloadSignature(tx.requesterPubKeyPem, reqParts.payload, reqParts.signature)) {
      return {
        ok: false,
        error: 'Chữ ký Ed25519 của jobRequest không hợp lệ.',
        code: 'INVALID_JOB_REQUEST_SIGNATURE'
      };
    }

    // 2. Verify jobResult signature by provider + requestHash binding
    const expectedRequestHash = sha256Hex(canonicalJson(jobRequest));
    if (jobResult.requestHash !== expectedRequestHash) {
      return {
        ok: false,
        error: 'requestHash trong jobResult không khớp với jobRequest đã ký.',
        code: 'REQUEST_HASH_MISMATCH'
      };
    }
    if (!verifyPayloadSignature(tx.providerPubKeyPem, resParts.payload, resParts.signature)) {
      return {
        ok: false,
        error: 'Chữ ký Ed25519 của jobResult không hợp lệ.',
        code: 'INVALID_JOB_RESULT_SIGNATURE'
      };
    }

    // 3. Verify receiptAck signature by requester + resultHash & billedTokens binding
    if (receiptAck.resultHash !== jobResult.resultHash) {
      return {
        ok: false,
        error: 'resultHash trong receiptAck không khớp với jobResult.',
        code: 'RESULT_HASH_MISMATCH'
      };
    }
    if (receiptAck.billedTokens !== tx.billedTokens) {
      return {
        ok: false,
        error: 'billedTokens trong receiptAck không khớp với giao dịch thanh toán.',
        code: 'ACK_BILLED_MISMATCH'
      };
    }
    if (!verifyPayloadSignature(tx.requesterPubKeyPem, ackParts.payload, ackParts.signature)) {
      return {
        ok: false,
        error: 'Chữ ký Ed25519 của receiptAck không hợp lệ.',
        code: 'INVALID_RECEIPT_ACK_SIGNATURE'
      };
    }

    // Balance & Give-to-Get invariant
    const requester = ledgerState.accounts.get(tx.requesterAddress);
    if (!requester || requester.balance < tx.billedTokens) {
      return {
        ok: false,
        error: 'Tài khoản người yêu cầu không tồn tại hoặc không đủ số dư Token.',
        code: 'INSUFFICIENT_BALANCE'
      };
    }

    if (requester.spentTotal >= WELCOME_GRANT_TOKENS && requester.earnedTotal <= 0) {
      return {
        ok: false,
        error: 'Vi phạm quy tắc Give-to-Get: tài khoản đã dùng hết 10,000,000 Token khởi đầu nhưng chưa chia sẻ tài nguyên AI để kiếm Token.',
        code: 'GIVE_TO_GET_VIOLATION'
      };
    }

    return { ok: true };
  }

  return { ok: false, error: `Loại giao dịch không được hỗ trợ: ${String(tx.type)}`, code: 'UNKNOWN_TX_TYPE' };
}

function applyTransactionToLedger(tx, ledgerState) {
  if (tx.type === 'WELCOME_GRANT') {
    const acc = getOrCreateAccount(ledgerState, tx.toAddress);
    acc.balance += tx.amount;
    acc.welcomeGrantClaimed = true;
    ledgerState.welcomeClaimedWallets.add(tx.toAddress);
    ledgerState.welcomeClaimedHardware.add(tx.hardwareFingerprint);
    ledgerState.totalSupply += tx.amount;
    ledgerState.txCount += 1;
    return;
  }

  if (tx.type === 'COMPUTE_SETTLE') {
    const requester = getOrCreateAccount(ledgerState, tx.requesterAddress);
    const provider = getOrCreateAccount(ledgerState, tx.providerAddress);
    requester.balance -= tx.billedTokens;
    requester.spentTotal += tx.billedTokens;
    requester.jobsRequested += 1;
    provider.balance += tx.billedTokens;
    provider.earnedTotal += tx.billedTokens;
    provider.jobsProvided += 1;
    ledgerState.settledJobIds.add(tx.jobId);
    ledgerState.txCount += 1;
  }
}

export function validateChain(blocks, opts = {}) {
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return { ok: false, error: 'Chuỗi khối rỗng hoặc không phải mảng.', failedBlockIndex: 0 };
  }

  const minBlockDifficulty = Math.max(
    1,
    Math.floor(
      opts.minBlockDifficulty !== undefined && opts.minBlockDifficulty !== null
        ? Number(opts.minBlockDifficulty)
        : DEFAULT_BLOCK_DIFFICULTY
    )
  );
  const grantDifficulty =
    opts.grantDifficulty !== undefined && opts.grantDifficulty !== null
      ? Math.max(0, Math.floor(Number(opts.grantDifficulty)))
      : GRANT_POW_DIFFICULTY;

  const expectedGenesis = createGenesisBlock();
  const genesis = blocks[0];
  if (
    !genesis ||
    typeof genesis !== 'object' ||
    genesis.index !== 0 ||
    genesis.chainId !== ALLIANCE_CHAIN_ID ||
    genesis.prevHash !== expectedGenesis.prevHash ||
    genesis.merkleRoot !== expectedGenesis.merkleRoot ||
    genesis.hash !== expectedGenesis.hash ||
    !Array.isArray(genesis.transactions) ||
    genesis.transactions.length !== 0
  ) {
    return {
      ok: false,
      error: 'Genesis block không khớp với giao thức chuẩn của TunLink Swarm Alliance.',
      failedBlockIndex: 0
    };
  }

  const ledgerState = createEmptyLedgerState();
  let cumulativeWork = 0;

  for (let i = 1; i < blocks.length; i += 1) {
    const block = blocks[i];
    const prevBlock = blocks[i - 1];

    if (!block || typeof block !== 'object' || Array.isArray(block)) {
      return { ok: false, error: `Block #${i} không hợp lệ.`, failedBlockIndex: i };
    }
    if (block.chainId !== ALLIANCE_CHAIN_ID) {
      return { ok: false, error: `Block #${i} sai chainId.`, failedBlockIndex: i };
    }
    if (block.index !== i) {
      return { ok: false, error: `Block #${i} sai chỉ số index (${block.index}).`, failedBlockIndex: i };
    }
    if (block.prevHash !== prevBlock.hash) {
      return { ok: false, error: `Block #${i} đứt liên kết prevHash.`, failedBlockIndex: i };
    }
    if (!Array.isArray(block.transactions)) {
      return { ok: false, error: `Block #${i} thiếu danh sách giao dịch.`, failedBlockIndex: i };
    }

    const expectedMerkle = computeMerkleRoot(block.transactions);
    if (block.merkleRoot !== expectedMerkle) {
      return { ok: false, error: `Block #${i} sai Merkle Root (giao dịch đã bị sửa đổi).`, failedBlockIndex: i };
    }

    if (!Number.isInteger(block.difficulty) || block.difficulty < minBlockDifficulty) {
      return {
        ok: false,
        error: `Block #${i} có độ khó PoW (${block.difficulty}) thấp hơn mức tối thiểu (${minBlockDifficulty}).`,
        failedBlockIndex: i
      };
    }

    const recomputedHash = computeBlockHash(block);
    if (block.hash !== recomputedHash) {
      return { ok: false, error: `Block #${i} sai mã băm header (hash mismatch).`, failedBlockIndex: i };
    }
    if (!block.hash.startsWith('0'.repeat(block.difficulty))) {
      return { ok: false, error: `Block #${i} không đạt Proof-of-Work độ khó ${block.difficulty}.`, failedBlockIndex: i };
    }

    const derivedProposer = safeDeriveWalletAddress(block.proposerPubKeyPem);
    if (!derivedProposer || derivedProposer !== block.proposerAddress) {
      return {
        ok: false,
        error: `Block #${i} có proposerAddress không khớp với khóa công khai proposer.`,
        failedBlockIndex: i
      };
    }

    const blockSignBody = buildBlockSignBody(block);
    if (!verifyPayloadSignature(block.proposerPubKeyPem, blockSignBody, block.proposerSignature)) {
      return {
        ok: false,
        error: `Block #${i} có chữ ký Ed25519 của proposer không hợp lệ.`,
        failedBlockIndex: i
      };
    }

    for (let t = 0; t < block.transactions.length; t += 1) {
      const tx = block.transactions[t];
      const txCheck = validateTransaction(tx, ledgerState, { grantDifficulty });
      if (!txCheck.ok) {
        return {
          ok: false,
          error: `Block #${i} tx #${t} không hợp lệ: ${txCheck.error}`,
          failedBlockIndex: i
        };
      }
      applyTransactionToLedger(tx, ledgerState);
    }

    cumulativeWork += Math.pow(16, block.difficulty);
  }

  return {
    ok: true,
    ledgerState,
    blockCount: blocks.length,
    txCount: ledgerState.txCount,
    totalSupply: ledgerState.totalSupply,
    cumulativeWork,
    tipHash: blocks[blocks.length - 1].hash
  };
}

function atomicWriteJson(filePath, data, { mode = null } = {}) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const serialized = JSON.stringify(data, null, 2);
  try {
    fs.writeFileSync(tmpPath, serialized, mode ? { encoding: 'utf8', mode } : 'utf8');
    fs.renameSync(tmpPath, filePath);
    if (mode) {
      try { fs.chmodSync(filePath, mode); } catch {}
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export class AllianceBlockchain {
  constructor({
    dataDir = DATA_DIR,
    hardwareSeed = null,
    difficulty = DEFAULT_BLOCK_DIFFICULTY,
    grantDifficulty = GRANT_POW_DIFFICULTY
  } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.difficulty = Math.max(1, Math.floor(Number(difficulty) || DEFAULT_BLOCK_DIFFICULTY));
    this.grantDifficulty = Math.max(0, Math.floor(Number(grantDifficulty) ?? GRANT_POW_DIFFICULTY));
    this.walletPath = path.join(this.dataDir, ALLIANCE_WALLET_FILENAME);
    this.chainPath = path.join(this.dataDir, ALLIANCE_CHAIN_FILENAME);

    this.tamperDetected = false;
    this.tamperError = null;
    this.escrows = new Map();
    this.blocks = [];
    this.ledgerState = createEmptyLedgerState();
    this.cumulativeWork = 0;

    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }

    this.wallet = this._loadOrCreateWallet(hardwareSeed);
    this._loadOrCreateChain();
  }

  _loadOrCreateWallet(hardwareSeed) {
    if (fs.existsSync(this.walletPath)) {
      try {
        const raw = fs.readFileSync(this.walletPath, 'utf8').replace(/^\uFEFF/, '');
        const parsed = JSON.parse(raw);
        const derived = safeDeriveWalletAddress(parsed?.publicKeyPem);
        if (parsed?.privateKeyPem && parsed?.publicKeyPem && derived && derived === parsed.walletAddress) {
          if (!parsed.hardwareFingerprint) {
            parsed.hardwareFingerprint = computeHardwareFingerprint(hardwareSeed);
            atomicWriteJson(this.walletPath, parsed, { mode: 0o600 });
          }
          return parsed;
        }
      } catch {
        // Fall through to backup & regenerate
      }
      try {
        fs.copyFileSync(this.walletPath, `${this.walletPath}.corrupt-${Date.now()}.bak`);
      } catch {}
    }

    const wallet = generateWallet(hardwareSeed);
    atomicWriteJson(this.walletPath, wallet, { mode: 0o600 });
    return wallet;
  }

  _loadOrCreateChain() {
    if (!fs.existsSync(this.chainPath)) {
      this.blocks = [createGenesisBlock()];
      this.ledgerState = createEmptyLedgerState();
      this.cumulativeWork = 0;
      this.tamperDetected = false;
      this.tamperError = null;
      this._persistChain();
      return;
    }

    try {
      const raw = fs.readFileSync(this.chainPath, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      const blocks = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.blocks) ? parsed.blocks : null;
      if (!blocks) {
        this.blocks = [];
        this.ledgerState = createEmptyLedgerState();
        this.cumulativeWork = 0;
        this.tamperDetected = true;
        this.tamperError = 'Tệp sổ cái Blockchain bị hỏng cấu trúc JSON.';
        return;
      }

      const check = validateChain(blocks, {
        minBlockDifficulty: this.difficulty,
        grantDifficulty: this.grantDifficulty
      });
      if (!check.ok) {
        this.blocks = blocks;
        this.ledgerState = createEmptyLedgerState();
        this.cumulativeWork = 0;
        this.tamperDetected = true;
        this.tamperError = check.error;
        return;
      }

      this.blocks = blocks;
      this.ledgerState = check.ledgerState;
      this.cumulativeWork = check.cumulativeWork;
      this.tamperDetected = false;
      this.tamperError = null;
    } catch (err) {
      this.blocks = [];
      this.ledgerState = createEmptyLedgerState();
      this.cumulativeWork = 0;
      this.tamperDetected = true;
      this.tamperError = `Không thể đọc tệp sổ cái Blockchain: ${err.message}`;
    }
  }

  _persistChain() {
    atomicWriteJson(this.chainPath, {
      chainId: ALLIANCE_CHAIN_ID,
      updatedAt: Date.now(),
      blocks: this.blocks
    });
  }

  _mineAndAppendBlock(transactions, { proposerAttestation = null } = {}) {
    const prevBlock = this.blocks[this.blocks.length - 1];
    const index = prevBlock.index + 1;
    const timestamp = Math.max(Date.now(), prevBlock.timestamp + 1);
    const merkleRoot = computeMerkleRoot(transactions);
    const proposerVersion = String(proposerAttestation?.appVersion || '5.7.0');
    const proposerIntegrityHash = String(proposerAttestation?.codeIntegrityDigest || 'local');

    const headerBase = {
      chainId: ALLIANCE_CHAIN_ID,
      index,
      timestamp,
      prevHash: prevBlock.hash,
      merkleRoot,
      difficulty: this.difficulty,
      proposerAddress: this.wallet.walletAddress,
      proposerVersion,
      proposerIntegrityHash
    };

    const { nonce, hash } = mineProofOfWork(headerBase, this.difficulty);
    const blockUnsigned = {
      ...headerBase,
      nonce,
      proposerPubKeyPem: this.wallet.publicKeyPem,
      transactions: deepClone(transactions),
      hash
    };
    const proposerSignature = signPayload(this.wallet.privateKeyPem, buildBlockSignBody(blockUnsigned));
    const block = {
      ...blockUnsigned,
      proposerSignature
    };

    const nextBlocks = [...this.blocks, block];
    const validation = validateChain(nextBlocks, {
      minBlockDifficulty: this.difficulty,
      grantDifficulty: this.grantDifficulty
    });
    if (!validation.ok) {
      return { ok: false, error: validation.error, code: 'BLOCK_VALIDATION_FAILED' };
    }

    this.blocks = nextBlocks;
    this.ledgerState = validation.ledgerState;
    this.cumulativeWork = validation.cumulativeWork;
    this.tamperDetected = false;
    this.tamperError = null;
    this._persistChain();

    return { ok: true, block };
  }

  getWalletPublicInfo() {
    return {
      walletAddress: this.wallet.walletAddress,
      publicKeyPem: this.wallet.publicKeyPem,
      publicKeyHex: this.wallet.publicKeyHex,
      hardwareFingerprint: this.wallet.hardwareFingerprint,
      createdAt: this.wallet.createdAt
    };
  }

  getAccountState(walletAddress = this.wallet.walletAddress) {
    const addr = String(walletAddress || this.wallet.walletAddress);
    const acc = this.ledgerState.accounts.get(addr) || {
      walletAddress: addr,
      balance: 0,
      welcomeGrantClaimed: false,
      earnedTotal: 0,
      spentTotal: 0,
      jobsProvided: 0,
      jobsRequested: 0
    };

    let pendingEscrow = 0;
    if (addr === this.wallet.walletAddress) {
      for (const amount of this.escrows.values()) {
        pendingEscrow += amount;
      }
    }

    const availableBalance = Math.max(0, acc.balance - pendingEscrow);
    const welcomeGrantRemaining = acc.welcomeGrantClaimed
      ? Math.max(0, WELCOME_GRANT_TOKENS - acc.spentTotal)
      : 0;
    const giveToGetLocked = acc.spentTotal >= WELCOME_GRANT_TOKENS && acc.earnedTotal <= 0;
    const canRequestHelp =
      !this.tamperDetected &&
      !giveToGetLocked &&
      availableBalance >= MIN_JOB_TOKENS;
    const giveRatio = acc.spentTotal > 0
      ? Number((acc.earnedTotal / acc.spentTotal).toFixed(4))
      : acc.earnedTotal > 0
        ? 1
        : 0;

    return {
      walletAddress: addr,
      balance: acc.balance,
      availableBalance,
      pendingEscrow,
      welcomeGrantClaimed: Boolean(acc.welcomeGrantClaimed),
      welcomeGrantTotal: WELCOME_GRANT_TOKENS,
      welcomeGrantRemaining,
      earnedTotal: acc.earnedTotal,
      spentTotal: acc.spentTotal,
      jobsProvided: acc.jobsProvided,
      jobsRequested: acc.jobsRequested,
      giveToGetLocked,
      canRequestHelp,
      giveRatio
    };
  }

  canSpendTokens(walletAddress, estimatedAmount = MIN_JOB_TOKENS) {
    const addr = String(walletAddress || this.wallet.walletAddress);
    const required = Math.max(MIN_JOB_TOKENS, Math.ceil(Number(estimatedAmount) || MIN_JOB_TOKENS));
    const account = this.getAccountState(addr);

    if (this.tamperDetected) {
      return {
        allowed: false,
        code: 'CHAIN_TAMPERED',
        reason: `Phát hiện sổ cái Blockchain bị sửa đổi bất hợp pháp (${this.tamperError || 'integrity error'}). Đã tạm khóa chi tiêu để bảo vệ liên minh.`,
        account
      };
    }

    if (!account.welcomeGrantClaimed && account.balance < required) {
      return {
        allowed: false,
        code: 'WELCOME_GRANT_NOT_CLAIMED',
        reason: 'Ví chưa nhận gói khởi đầu 10,000,000 Token miễn phí và chưa đủ số dư để gửi yêu cầu xử lý AI.',
        account
      };
    }

    if (account.giveToGetLocked) {
      return {
        allowed: false,
        code: 'GIVE_TO_GET_LOCKED',
        reason: 'Bạn đã dùng hết 10,000,000 Token khởi đầu. Theo quy tắc Give-to-Get (Cho để Nhận), bạn cần chia sẻ tài nguyên AI cho liên minh để kiếm thêm Token trước khi tiếp tục gửi yêu cầu.',
        account
      };
    }

    if (account.availableBalance < required) {
      if (account.spentTotal >= WELCOME_GRANT_TOKENS) {
        return {
          allowed: false,
          code: 'GIVE_TO_GET_INSUFFICIENT_BALANCE',
          reason: `Số dư khả dụng (${account.availableBalance.toLocaleString('en-US')} Token) không đủ cho tác vụ (${required.toLocaleString('en-US')} Token). Quỹ khởi đầu 10,000,000 Token đã dùng hết — theo quy tắc Give-to-Get, hãy cung cấp tài nguyên AI để kiếm thêm Token.`,
          account
        };
      }
      return {
        allowed: false,
        code: 'INSUFFICIENT_BALANCE',
        reason: `Số dư khả dụng (${account.availableBalance.toLocaleString('en-US')} Token) không đủ cho tác vụ dự kiến (${required.toLocaleString('en-US')} Token).`,
        account
      };
    }

    return { allowed: true, account };
  }

  reserveEscrow(jobId, amount) {
    const id = String(jobId || '').trim();
    const amt = Math.max(MIN_JOB_TOKENS, Math.ceil(Number(amount) || 0));
    if (!id) return { ok: false, error: 'Thiếu jobId để khóa ký quỹ (escrow).', code: 'INVALID_JOB_ID' };
    if (this.escrows.has(id)) {
      return { ok: true, alreadyReserved: true, amount: this.escrows.get(id), account: this.getAccountState() };
    }
    const check = this.canSpendTokens(this.wallet.walletAddress, amt);
    if (!check.allowed) {
      return { ok: false, error: check.reason, code: check.code, account: check.account };
    }
    this.escrows.set(id, amt);
    return { ok: true, alreadyReserved: false, amount: amt, account: this.getAccountState() };
  }

  releaseEscrow(jobId) {
    const id = String(jobId || '').trim();
    const existed = this.escrows.delete(id);
    return { ok: true, released: existed, account: this.getAccountState() };
  }

  claimWelcomeGrant({ attestation = null } = {}) {
    if (this.tamperDetected) {
      return {
        ok: false,
        error: `Sổ cái Blockchain đang ở trạng thái bị sửa đổi bất hợp pháp: ${this.tamperError}`,
        code: 'CHAIN_TAMPERED'
      };
    }

    const addr = this.wallet.walletAddress;
    if (this.ledgerState.welcomeClaimedWallets.has(addr)) {
      return {
        ok: true,
        alreadyClaimed: true,
        account: this.getAccountState(addr)
      };
    }

    if (this.ledgerState.welcomeClaimedHardware.has(this.wallet.hardwareFingerprint)) {
      return {
        ok: false,
        error: 'Thiết bị này đã nhận quỹ 10,000,000 Token miễn phí trước đó (chống tạo ví ảo).',
        code: 'HARDWARE_GRANT_ALREADY_CLAIMED'
      };
    }

    const timestamp = Date.now();
    const { powNonce, powHash } = mineWelcomeGrantPoW(
      {
        type: 'WELCOME_GRANT',
        toAddress: addr,
        hardwareFingerprint: this.wallet.hardwareFingerprint,
        timestamp
      },
      this.grantDifficulty
    );

    const txBase = {
      id: `grant_${powHash.slice(0, 16)}`,
      type: 'WELCOME_GRANT',
      chainId: ALLIANCE_CHAIN_ID,
      toAddress: addr,
      toPubKeyPem: this.wallet.publicKeyPem,
      amount: WELCOME_GRANT_TOKENS,
      hardwareFingerprint: this.wallet.hardwareFingerprint,
      timestamp,
      powNonce,
      powHash,
      attestation: attestation || null
    };

    const signature = signPayload(this.wallet.privateKeyPem, buildWelcomeGrantSignBody(txBase));
    const tx = { ...txBase, signature };

    const check = validateTransaction(tx, this.ledgerState, { grantDifficulty: this.grantDifficulty });
    if (!check.ok) {
      return { ok: false, error: check.error, code: check.code };
    }

    const mined = this._mineAndAppendBlock([tx], { proposerAttestation: attestation });
    if (!mined.ok) {
      return { ok: false, error: mined.error, code: mined.code };
    }

    return {
      ok: true,
      alreadyClaimed: false,
      block: deepClone(mined.block),
      tx: deepClone(tx),
      account: this.getAccountState(addr)
    };
  }

  createSignedJobRequest({
    jobId,
    providerAddress,
    promptHash,
    maxTokenBudget,
    taskType = 'general',
    preferredModel = '',
    engineType = 'local-ai',
    attestation = null
  }) {
    const payload = {
      type: 'JOB_REQUEST',
      chainId: ALLIANCE_CHAIN_ID,
      jobId: String(jobId),
      requesterAddress: this.wallet.walletAddress,
      requesterPubKeyPem: this.wallet.publicKeyPem,
      providerAddress: String(providerAddress),
      promptHash: String(promptHash),
      maxTokenBudget: Math.floor(Number(maxTokenBudget)),
      taskType: String(taskType || 'general'),
      preferredModel: String(preferredModel || ''),
      engineType: String(engineType || 'local-ai'),
      attestation: attestation || null,
      timestamp: Date.now()
    };
    const signature = signPayload(this.wallet.privateKeyPem, payload);
    return { ...payload, signature };
  }

  createSignedJobResult({
    jobId,
    requestHash,
    requesterAddress,
    resultHash,
    promptTokens,
    completionTokens,
    billedTokens,
    engineType = 'local-ai',
    modelName = '',
    attestation = null
  }) {
    const payload = {
      type: 'JOB_RESULT',
      chainId: ALLIANCE_CHAIN_ID,
      jobId: String(jobId),
      requestHash: String(requestHash),
      requesterAddress: String(requesterAddress),
      providerAddress: this.wallet.walletAddress,
      providerPubKeyPem: this.wallet.publicKeyPem,
      resultHash: String(resultHash),
      promptTokens: Math.max(0, Math.floor(Number(promptTokens) || 0)),
      completionTokens: Math.max(0, Math.floor(Number(completionTokens) || 0)),
      billedTokens: Math.floor(Number(billedTokens)),
      engineType: String(engineType || 'local-ai'),
      modelName: String(modelName || ''),
      attestation: attestation || null,
      timestamp: Date.now()
    };
    const signature = signPayload(this.wallet.privateKeyPem, payload);
    return { ...payload, signature };
  }

  createSignedReceiptAck({ jobId, resultHash, providerAddress, billedTokens }) {
    const payload = {
      type: 'RECEIPT_ACK',
      chainId: ALLIANCE_CHAIN_ID,
      jobId: String(jobId),
      requesterAddress: this.wallet.walletAddress,
      providerAddress: String(providerAddress),
      resultHash: String(resultHash),
      billedTokens: Math.floor(Number(billedTokens)),
      timestamp: Date.now()
    };
    const signature = signPayload(this.wallet.privateKeyPem, payload);
    return { ...payload, signature };
  }

  settleComputeJob({ jobRequest, jobResult, receiptAck, proposerAttestation = null }) {
    if (this.tamperDetected) {
      return {
        ok: false,
        error: `Sổ cái Blockchain đang bị khóa do phát hiện sửa đổi bất hợp pháp: ${this.tamperError}`,
        code: 'CHAIN_TAMPERED'
      };
    }

    if (!jobRequest || !jobResult || !receiptAck) {
      return {
        ok: false,
        error: 'Thiếu dữ liệu ký 3 bước (jobRequest, jobResult, receiptAck).',
        code: 'MISSING_SETTLE_ENVELOPES'
      };
    }

    const tx = {
      id: `settle_${sha256Hex(canonicalJson({
        jobId: jobRequest.jobId,
        requestHash: jobResult.requestHash,
        resultHash: jobResult.resultHash
      })).slice(0, 16)}`,
      type: 'COMPUTE_SETTLE',
      chainId: ALLIANCE_CHAIN_ID,
      jobId: jobRequest.jobId,
      requesterAddress: jobRequest.requesterAddress,
      requesterPubKeyPem: jobRequest.requesterPubKeyPem,
      providerAddress: jobResult.providerAddress,
      providerPubKeyPem: jobResult.providerPubKeyPem,
      maxTokenBudget: jobRequest.maxTokenBudget,
      billedTokens: receiptAck.billedTokens,
      promptTokens: jobResult.promptTokens,
      completionTokens: jobResult.completionTokens,
      engineType: jobResult.engineType,
      modelName: jobResult.modelName,
      timestamp: Date.now(),
      jobRequest: deepClone(jobRequest),
      jobResult: deepClone(jobResult),
      receiptAck: deepClone(receiptAck)
    };

    const check = validateTransaction(tx, this.ledgerState, { grantDifficulty: this.grantDifficulty });
    if (!check.ok) {
      return { ok: false, error: check.error, code: check.code };
    }

    const mined = this._mineAndAppendBlock([tx], { proposerAttestation });
    if (!mined.ok) {
      return { ok: false, error: mined.error, code: mined.code };
    }

    this.releaseEscrow(tx.jobId);

    return {
      ok: true,
      block: deepClone(mined.block),
      tx: deepClone(tx),
      requesterAccount: this.getAccountState(tx.requesterAddress),
      providerAccount: this.getAccountState(tx.providerAddress)
    };
  }

  reconcileRemoteChain(remoteBlocks) {
    if (!Array.isArray(remoteBlocks) || remoteBlocks.length === 0) {
      return { ok: false, adopted: false, reason: 'Chuỗi từ peer rỗng hoặc không hợp lệ.' };
    }

    // SECURITY: never accept remote blocks below our own PoW difficulty (prevents difficulty-downgrade
    // attacks where a peer cheaply mines a long low-difficulty chain, and prevents adopting a chain
    // that our own loader would later flag as tampered on restart).
    const minDiff = this.difficulty;
    const minGrantDiff = this.grantDifficulty;
    const val = validateChain(remoteBlocks, {
      minBlockDifficulty: minDiff,
      grantDifficulty: minGrantDiff
    });
    if (!val.ok) {
      return { ok: false, adopted: false, reason: val.error };
    }

    const localWork = this.tamperDetected ? -1 : this.cumulativeWork;
    const localTip = this.blocks.length > 0 ? this.blocks[this.blocks.length - 1]?.hash || '' : '';
    const isStronger =
      val.cumulativeWork > localWork ||
      (val.cumulativeWork === localWork && val.tipHash !== localTip && val.tipHash < localTip);

    if (!isStronger) {
      return {
        ok: true,
        adopted: false,
        reason: 'Chuỗi cục bộ đang có tổng công Proof-of-Work lớn hơn hoặc bằng.',
        blockCount: this.blocks.length,
        tipHash: localTip,
        cumulativeWork: this.cumulativeWork
      };
    }

    const remoteTxHashes = new Set();
    for (let i = 1; i < remoteBlocks.length; i += 1) {
      for (const tx of remoteBlocks[i].transactions || []) {
        remoteTxHashes.add(computeTransactionHash(tx));
      }
    }

    const localCandidateTxs = [];
    if (!this.tamperDetected) {
      for (let i = 1; i < this.blocks.length; i += 1) {
        for (const tx of this.blocks[i].transactions || []) {
          if (tx?.type !== 'WELCOME_GRANT' && tx?.type !== 'COMPUTE_SETTLE') continue;
          const txHash = computeTransactionHash(tx);
          if (!remoteTxHashes.has(txHash)) {
            localCandidateTxs.push(deepClone(tx));
          }
        }
      }
    }

    const workingState = cloneLedgerState(val.ledgerState);
    const rebaseTxs = [];
    for (const tx of localCandidateTxs) {
      const txCheck = validateTransaction(tx, workingState, { grantDifficulty: minGrantDiff });
      if (txCheck.ok) {
        applyTransactionToLedger(tx, workingState);
        rebaseTxs.push(tx);
      }
    }

    this.blocks = deepClone(remoteBlocks);
    this.ledgerState = val.ledgerState;
    this.cumulativeWork = val.cumulativeWork;
    this.tamperDetected = false;
    this.tamperError = null;

    let rebasedTxCount = 0;
    if (rebaseTxs.length > 0) {
      const prevBlock = this.blocks[this.blocks.length - 1];
      const index = prevBlock.index + 1;
      const timestamp = Math.max(Date.now(), prevBlock.timestamp + 1);
      const merkleRoot = computeMerkleRoot(rebaseTxs);
      const headerBase = {
        chainId: ALLIANCE_CHAIN_ID,
        index,
        timestamp,
        prevHash: prevBlock.hash,
        merkleRoot,
        difficulty: this.difficulty,
        proposerAddress: this.wallet.walletAddress,
        proposerVersion: '5.7.0',
        proposerIntegrityHash: 'rebase'
      };
      const { nonce, hash } = mineProofOfWork(headerBase, this.difficulty);
      const blockUnsigned = {
        ...headerBase,
        nonce,
        proposerPubKeyPem: this.wallet.publicKeyPem,
        transactions: rebaseTxs,
        hash
      };
      const proposerSignature = signPayload(this.wallet.privateKeyPem, buildBlockSignBody(blockUnsigned));
      const rebaseBlock = { ...blockUnsigned, proposerSignature };
      const rebasedBlocks = [...this.blocks, rebaseBlock];
      const recheck = validateChain(rebasedBlocks, {
        minBlockDifficulty: minDiff,
        grantDifficulty: minGrantDiff
      });
      if (recheck.ok) {
        this.blocks = rebasedBlocks;
        this.ledgerState = recheck.ledgerState;
        this.cumulativeWork = recheck.cumulativeWork;
        rebasedTxCount = rebaseTxs.length;
      }
    }

    this._persistChain();

    return {
      ok: true,
      adopted: true,
      rebasedTxCount,
      blockCount: this.blocks.length,
      tipHash: this.blocks[this.blocks.length - 1].hash,
      cumulativeWork: this.cumulativeWork
    };
  }

  verifyIntegrity() {
    const verifiedAt = Date.now();
    if (this.tamperDetected) {
      return {
        ok: false,
        error: this.tamperError || 'Sổ cái Blockchain bị sửa đổi bất hợp pháp.',
        chainId: ALLIANCE_CHAIN_ID,
        blockCount: this.blocks.length,
        txCount: this.ledgerState.txCount,
        totalSupply: this.ledgerState.totalSupply,
        tipHash: this.blocks.length > 0 ? this.blocks[this.blocks.length - 1]?.hash || '' : '',
        tamperDetected: true,
        verifiedAt
      };
    }

    const check = validateChain(this.blocks, {
      minBlockDifficulty: Math.min(this.difficulty, 1),
      grantDifficulty: Math.min(this.grantDifficulty, 1)
    });
    if (!check.ok) {
      this.tamperDetected = true;
      this.tamperError = check.error;
      return {
        ok: false,
        error: check.error,
        chainId: ALLIANCE_CHAIN_ID,
        blockCount: this.blocks.length,
        txCount: this.ledgerState.txCount,
        totalSupply: this.ledgerState.totalSupply,
        tipHash: this.blocks.length > 0 ? this.blocks[this.blocks.length - 1]?.hash || '' : '',
        tamperDetected: true,
        verifiedAt
      };
    }

    return {
      ok: true,
      chainId: ALLIANCE_CHAIN_ID,
      blockCount: check.blockCount,
      txCount: check.txCount,
      totalSupply: check.totalSupply,
      tipHash: check.tipHash,
      tamperDetected: false,
      verifiedAt
    };
  }

  getBlocks({ limit = 20, offset = 0 } = {}) {
    const cap = Math.max(1, Math.min(200, Math.floor(Number(limit) || 20)));
    const start = Math.max(0, Math.floor(Number(offset) || 0));
    const reversed = [...this.blocks].reverse();
    return reversed.slice(start, start + cap).map((b) => deepClone(b));
  }

  getTransactions({ walletAddress = '', limit = 40 } = {}) {
    const cap = Math.max(1, Math.min(200, Math.floor(Number(limit) || 40)));
    const filterAddr = String(walletAddress || '').trim();
    const out = [];

    for (let i = this.blocks.length - 1; i >= 0 && out.length < cap; i -= 1) {
      const block = this.blocks[i];
      const txs = Array.isArray(block?.transactions) ? block.transactions : [];
      for (let j = txs.length - 1; j >= 0 && out.length < cap; j -= 1) {
        const tx = txs[j];
        if (filterAddr) {
          const matches =
            tx.toAddress === filterAddr ||
            tx.requesterAddress === filterAddr ||
            tx.providerAddress === filterAddr;
          if (!matches) continue;
        }
        out.push({
          ...deepClone(tx),
          txHash: computeTransactionHash(tx),
          blockIndex: block.index,
          blockHash: block.hash,
          blockTimestamp: block.timestamp
        });
      }
    }

    return out;
  }

  getChainExport() {
    return deepClone(this.blocks);
  }
}
