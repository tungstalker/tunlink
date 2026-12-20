// TunLink PoUW - Proof of Useful AI Work escrow engine + anti-Sybil faucet.
//
// Closed token loop:
//   requester locks tokens (ESCROW_LOCK) -> worker delivers AI output
//   -> evidence is verified (sha256(output) + optional Ed25519 worker signature)
//   -> ledger pays the worker (ESCROW_SETTLE, minus a network fee) or refunds
//      the requester when the job fails, returns empty output, or evidence is invalid.
//
// All balance changes happen inside SurvivalLedger's mutex, so two concurrent jobs
// cannot spend the same tokens (atomic check-and-apply, no double spend).

import { sha256Hex, canonicalJson, verifyPayloadSignature, deriveWalletAddress, walletPublicInfo } from './crypto-wallet.mjs';

export const DEFAULT_FEE_BPS = 100; // 1% network maintenance fee
export const DEFAULT_FAUCET = Object.freeze({
  amount: 100,
  difficulty: 4,
  cooldownMs: 24 * 60 * 60 * 1000,
  maxPerAddress: 3,
  maxPerIpPerWindow: 10,
  windowMs: 60 * 60 * 1000
});

export function evidenceSigningBody({ jobId, workerAddress, outputHash }) {
  return {
    purpose: 'TUNLINK_POUW_WORK_PROOF',
    jobId: String(jobId || ''),
    workerAddress: String(workerAddress || ''),
    outputHash: String(outputHash || '')
  };
}

export function normalizeOutput(output) {
  if (output === null || output === undefined) return { ok: false, text: '', bytes: 0 };
  if (Buffer.isBuffer(output) || output instanceof Uint8Array) {
    const buf = Buffer.from(output);
    return { ok: buf.length > 0, text: buf.toString('utf8'), bytes: buf.length, buffer: buf };
  }
  if (typeof output === 'string') {
    return { ok: output.trim().length > 0, text: output, bytes: Buffer.byteLength(output, 'utf8') };
  }
  if (typeof output === 'object') {
    const text = canonicalJson(output);
    return { ok: text.length > 2, text, bytes: Buffer.byteLength(text, 'utf8') };
  }
  const text = String(output);
  return { ok: text.trim().length > 0, text, bytes: Buffer.byteLength(text, 'utf8') };
}

export function outputHashOf(output) {
  const normalized = normalizeOutput(output);
  if (!normalized.ok) return '';
  return sha256Hex(normalized.buffer ? normalized.buffer : normalized.text);
}

export class PouwEscrowEngine {
  constructor({
    ledger,
    wallet = null,
    feeBps = DEFAULT_FEE_BPS,
    faucet = {},
    now = () => Date.now(),
    requireWorkerSignature = true,
    estimateBudget = null,
    treasuryAddress = '',
    guard = null
  } = {}) {
    if (!ledger) throw new Error('PouwEscrowEngine cần một SurvivalLedger.');
    this.ledger = ledger;
    this.wallet = wallet || null;
    this.guard = guard || null;
    this.feeBps = Math.max(0, Math.min(5000, Math.floor(Number(feeBps) || 0)));
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.requireWorkerSignature = Boolean(requireWorkerSignature);
    this.estimateBudget = typeof estimateBudget === 'function' ? estimateBudget : null;
    this.treasuryAddress = treasuryAddress || 'TLA1_TREASURY';
    this.faucetConfig = { ...DEFAULT_FAUCET, ...(faucet && typeof faucet === 'object' ? faucet : {}) };
    this.ipWindows = new Map();
    this.events = [];
    this.jobMeta = new Map();
  }

  setWallet(wallet) {
    this.wallet = wallet || null;
    return this.wallet ? walletPublicInfo(this.wallet) : null;
  }

  hasSigner() {
    return Boolean(this.wallet && this.wallet.privateKeyPem);
  }

  _logEvent(event) {
    this.events.push({ at: this.now(), ...event });
    if (this.events.length > 500) this.events.splice(0, this.events.length - 500);
  }

  computeFee(amount) {
    const amt = Math.max(0, Math.floor(Number(amount) || 0));
    if (!this.feeBps || amt <= 1) return 0;
    return Math.max(0, Math.min(amt - 1, Math.floor((amt * this.feeBps) / 10000)));
  }

  estimateTokenBudget(job) {
    if (Number.isFinite(Number(job?.pouwBudget)) && Number(job.pouwBudget) > 0) {
      return Math.floor(Number(job.pouwBudget));
    }
    if (this.estimateBudget) {
      try {
        const estimate = Math.floor(Number(this.estimateBudget(job?.instruction || '', job || {})) || 0);
        if (estimate > 0) return estimate;
      } catch {}
    }
    return 100;
  }

  async lockJob({ jobId, amount, requestHash = '', wallet = null, provenance = null, prompt = '', budget = null } = {}) {
    const signer = wallet || this.wallet;
    if (!signer) {
      return { ok: false, code: 'SIGNER_REQUIRED', error: 'Chưa mở khóa ví để khóa escrow.' };
    }
    const id = String(jobId || '').trim();
    if (!id) return { ok: false, code: 'INVALID_JOB_ID', error: 'Thiếu jobId.' };
    if (provenance && this.guard) {
      const admit = this.guard.admitTask({
        envelope: provenance,
        prompt,
        budget,
        nowMs: this.now()
      });
      if (!admit.ok) return admit;
    }
    const amt = Math.max(1, Math.floor(Number(amount) || 0));
    const res = await this.ledger.escrowLock({
      wallet: signer,
      jobId: id,
      amount: amt,
      requestHash: requestHash || sha256Hex(id)
    });
    if (res.ok) {
      this.jobMeta.set(id, {
        requester: signer.walletAddress,
        amount: amt,
        createdAt: this.now(),
        requestHash: requestHash || sha256Hex(id)
      });
      this._logEvent({ type: 'escrow_locked', jobId: id, amount: amt, requester: signer.walletAddress });
    }
    return res;
  }

  async submitWorkProof({
    jobId,
    workerAddress,
    workerPublicKey = '',
    workerSignature = '',
    output,
    outputHash = '',
    requireWorkerSignature = this.requireWorkerSignature,
    meta = {},
    guardContext = null
  } = {}) {
    const id = String(jobId || '').trim();
    const escrow = this.ledger.getEscrow(id);
    if (!escrow) {
      return { ok: false, code: 'ESCROW_NOT_FOUND', error: 'Không tìm thấy escrow đang mở cho job này.' };
    }
    if (escrow.status !== 'open') {
      return { ok: false, code: 'ESCROW_NOT_OPEN', error: `Escrow đang ở trạng thái ${escrow.status}.` };
    }
    const worker = String(workerAddress || '').trim();
    if (!worker || worker === escrow.requester) {
      return { ok: false, code: 'INVALID_WORKER', error: 'Worker không hợp lệ hoặc trùng ví người yêu cầu (self-dealing).' };
    }
    const normalized = normalizeOutput(output);
    if (!normalized.ok) {
      // Empty/failed output must never be paid: refund instead.
      const refund = await this.ledger.escrowRefund({ jobId: id, reason: 'empty-output' });
      if (refund.ok) this._logEvent({ type: 'escrow_refunded', jobId: id, reason: 'empty-output' });
      return {
        ok: false,
        code: 'EMPTY_OUTPUT',
        error: 'Kết quả rỗng hoặc lỗi, không giải ngân. Escrow đã được hoàn lại.',
        refunded: Boolean(refund.ok),
        refund
      };
    }
    const computedHash = normalized.buffer ? sha256Hex(normalized.buffer) : sha256Hex(normalized.text);
    if (outputHash && String(outputHash).toLowerCase() !== computedHash) {
      return { ok: false, code: 'EVIDENCE_HASH_MISMATCH', error: 'Hash bằng chứng không khớp nội dung output.' };
    }

    if (requireWorkerSignature) {
      if (!workerPublicKey || !workerSignature) {
        return { ok: false, code: 'MISSING_WORKER_SIGNATURE', error: 'Thiếu chữ ký Ed25519 của worker cho bằng chứng kết quả.' };
      }
      try {
        if (deriveWalletAddress(workerPublicKey) !== worker) {
          return { ok: false, code: 'WORKER_KEY_MISMATCH', error: 'Public key không khớp địa chỉ ví worker.' };
        }
      } catch {
        return { ok: false, code: 'INVALID_WORKER_KEY', error: 'Public key worker không hợp lệ.' };
      }
      const body = evidenceSigningBody({ jobId: id, workerAddress: worker, outputHash: computedHash });
      if (!verifyPayloadSignature(workerPublicKey, body, workerSignature)) {
        return { ok: false, code: 'INVALID_WORKER_SIGNATURE', error: 'Chữ ký bằng chứng của worker không hợp lệ.' };
      }
    }

    const amount = Math.max(1, Number(escrow.amount) || 0);
    const fee = this.computeFee(amount);
    let shadowGuard = null;
    if (guardContext && this.guard) {
      const guardRes = this.guard.verifyAndCredit({
        task: guardContext.task || { task_id: id },
        output,
        workerId: worker,
        amount: amount - fee,
        durationMs: guardContext.durationMs ?? null,
        offline: Boolean(guardContext.offline),
        nowMs: this.now()
      });
      if (!guardRes.ok) return guardRes;
      shadowGuard = guardRes;
    }
    const settlement = await this.ledger.escrowSettle({
      jobId: id,
      workerAddress: worker,
      amount,
      fee,
      evidenceHash: computedHash,
      reason: String(meta?.reason || 'work-verified')
    });
    if (!settlement.ok) return settlement;
    this._logEvent({ type: 'escrow_settled', jobId: id, worker, amount, fee, evidenceHash: computedHash });
    return {
      ok: true,
      jobId: id,
      worker,
      payout: amount - fee,
      fee,
      evidenceHash: computedHash,
      block: settlement.block,
      workerAccount: this.ledger.accountOf(worker),
      requesterAccount: this.ledger.accountOf(escrow.requester),
      ...(shadowGuard ? { shadowGuard } : {})
    };
  }

  async failJob({ jobId, reason = 'job-failed' } = {}) {
    const id = String(jobId || '').trim();
    const escrow = this.ledger.getEscrow(id);
    if (!escrow) return { ok: false, code: 'ESCROW_NOT_FOUND', error: 'Không tìm thấy escrow để hoàn tiền.' };
    if (escrow.status !== 'open') {
      return { ok: true, alreadyClosed: true, status: escrow.status };
    }
    const res = await this.ledger.escrowRefund({ jobId: id, reason });
    if (res.ok) this._logEvent({ type: 'escrow_refunded', jobId: id, reason: String(reason) });
    return res;
  }

  _checkFaucetRate(address, fingerprint, ip) {
    const now = this.now();
    const cfg = this.faucetConfig;
    const record = this.ledger.state.faucets[fingerprint];
    if (record) {
      const elapsed = now - Number(record.claimedAt || 0);
      if (elapsed < Number(cfg.cooldownMs)) {
        return {
          ok: false,
          code: 'FAUCET_COOLDOWN',
          error: `Thiết bị này vừa nhận faucet, phải chờ thêm ${Math.ceil((Number(cfg.cooldownMs) - elapsed) / 60000)} phút.`
        };
      }
    }
    const key = String(ip || 'unknown');
    const windowStart = now - Number(cfg.windowMs);
    const hits = (this.ipWindows.get(key) || []).filter((ts) => ts >= windowStart);
    if (hits.length >= Number(cfg.maxPerIpPerWindow)) {
      this.ipWindows.set(key, hits);
      return { ok: false, code: 'FAUCET_IP_LIMIT', error: 'Địa chỉ IP này đã yêu cầu faucet quá nhiều lần trong khung giờ.' };
    }
    hits.push(now);
    this.ipWindows.set(key, hits);
    return { ok: true };
  }

  async claimFaucet({ wallet = null, fingerprint, powNonce, ip = '' } = {}) {
    const signer = wallet || this.wallet;
    if (!signer) return { ok: false, code: 'SIGNER_REQUIRED', error: 'Cần ví để nhận faucet.' };
    const fp = String(fingerprint || '').trim();
    if (!fp) return { ok: false, code: 'INVALID_FINGERPRINT', error: 'Thiếu dấu vân tay thiết bị.' };
    const rate = this._checkFaucetRate(signer.walletAddress, fp, ip);
    if (!rate.ok) return rate;

    const res = await this.ledger.faucetClaim({
      wallet: signer,
      address: signer.walletAddress,
      fingerprint: fp,
      powNonce: Number.isInteger(powNonce) ? powNonce : undefined
    });
    if (res.ok) {
      this._logEvent({ type: 'faucet_claimed', address: signer.walletAddress, amount: this.ledger.faucetAmount });
    }
    return res;
  }

  status() {
    return {
      wallet: this.wallet ? walletPublicInfo(this.wallet) : null,
      balance: this.wallet ? this.ledger.accountOf(this.wallet.walletAddress) : null,
      height: this.ledger.height,
      integrity: this.ledger.verifyIntegrity(),
      quorum: this.ledger.quorum,
      feeBps: this.feeBps,
      faucet: {
        amount: this.ledger.faucetAmount,
        difficulty: this.ledger.faucetDifficulty,
        cooldownMs: Number(this.faucetConfig.cooldownMs),
        maxPerAddress: this.ledger.maxFaucetPerAddress
      },
      openEscrows: this.ledger.listEscrows().filter((e) => e.status === 'open').length,
      recentEvents: this.events.slice(-20),
      guard: this.guard ? this.guard.status(this.now()) : null
    };
  }

  // ---- Swarm integration hooks -------------------------------------------
  // Called from SwarmOrchestrator so every chat/AI job can participate in PoUW
  // without changing the job flow: lock on start, settle or refund on finish.

  async onJobStarted(job) {
    if (!job || !this.hasSigner()) return { ok: false, skipped: true, reason: 'no-signer' };
    const existing = this.ledger.getEscrow(job.id);
    if (existing) return { ok: true, alreadyLocked: true, escrow: existing };
    const amount = this.estimateTokenBudget(job);
    const res = await this.lockJob({
      jobId: job.id,
      amount,
      requestHash: sha256Hex(String(job.instruction || job.id || ''))
    });
    if (res.ok) {
      job.pouwEscrow = { jobId: job.id, amount, requester: this.wallet.walletAddress };
    } else {
      job.pouwEscrowError = res.code || 'ESCROW_LOCK_FAILED';
    }
    return res;
  }

  async onJobFinished(job, { ok = true, output = '', reason = '' } = {}) {
    if (!job || !job.id) return { ok: false, skipped: true };
    const escrow = this.ledger.getEscrow(job.id);
    if (!escrow || escrow.status !== 'open') return { ok: true, skipped: true, reason: 'no-open-escrow' };

    const workerAddress = String(job.pouwWorkerAddress || job.leadAi?.walletAddress || '').trim();
    if (!ok) {
      return this.failJob({ jobId: job.id, reason: reason || 'job-failed' });
    }
    if (!workerAddress || workerAddress === escrow.requester) {
      // No verifiable worker wallet: release the lock instead of paying ourselves.
      return this.failJob({ jobId: job.id, reason: 'no-worker-wallet' });
    }
    return this.submitWorkProof({
      jobId: job.id,
      workerAddress,
      output,
      requireWorkerSignature: false,
      meta: { reason: reason || 'swarm-job-finished' }
    });
  }

  async onJobFailed(job, reason = 'job-error') {
    if (!job || !job.id) return { ok: false, skipped: true };
    return this.failJob({ jobId: job.id, reason });
  }
}

export function createPouwEngine(options) {
  return new PouwEscrowEngine(options);
}
