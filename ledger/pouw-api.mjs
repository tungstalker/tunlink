// HTTP surface for the TunLink PoUW ledger (mounted at /api/pouw/*).
// The server owns authentication; this module only validates input, never logs or
// returns private key material, and keeps the decrypted wallet in memory only.

import fs from 'node:fs';
import {
  createKeystore,
  decryptKeystore,
  saveKeystore,
  generateWallet,
  walletPublicInfo,
  sha256Hex
} from './crypto-wallet.mjs';

function jsonError(sendJson, res, status, code, error, extra = {}) {
  return sendJson(res, status, { ok: false, code, error, ...extra });
}

function requireSigner(system, sendJson, res) {
  if (system.engine.hasSigner()) return true;
  jsonError(sendJson, res, 423, 'WALLET_LOCKED', 'Ví PoUW chưa mở khóa. Gọi POST /api/pouw/wallet/unlock với mật khẩu keystore.');
  return false;
}

export async function handlePouwApi({
  req,
  res,
  url,
  dataDir,
  nodeId = '',
  readJsonBody,
  sendJson,
  logger = null,
  getPouwSystem
}) {
  const pathname = url.pathname;
  if (!pathname.startsWith('/api/pouw/')) return false;
  if (typeof getPouwSystem !== 'function') {
    throw new Error('handlePouwApi requires getPouwSystem');
  }

  const password = process.env.TUNLINK_POUW_KEYSTORE_PASSWORD || '';
  const system = getPouwSystem({ dataDir, nodeId, password, difficulty: 2 });

  try {
    if (req.method === 'GET' && pathname === '/api/pouw/status') {
      return sendJson(res, 200, {
        ok: true,
        ...system.engine.status(),
        walletCreated: system.walletCreated,
        migratedLegacy: system.migratedLegacy,
        keystoreExists: fs.existsSync(system.keystorePath),
        legacyWalletExists: fs.existsSync(system.legacyPath)
      });
    }

    if (req.method === 'POST' && pathname === '/api/pouw/wallet/create') {
      const body = await readJsonBody(req).catch(() => ({}));
      const pass = String(body.password || '');
      if (fs.existsSync(system.keystorePath)) {
        return jsonError(sendJson, res, 409, 'KEYSTORE_EXISTS', 'Keystore PoUW đã tồn tại. Dùng unlock hoặc sao lưu rồi xóa thủ công.');
      }
      const wallet = generateWallet();
      saveKeystore(system.keystorePath, createKeystore(wallet, pass));
      system.engine.setWallet(wallet);
      system.wallet = wallet;
      return sendJson(res, 201, {
        ok: true,
        wallet: walletPublicInfo(wallet),
        account: system.ledger.accountOf(wallet.walletAddress)
      });
    }

    if (req.method === 'POST' && pathname === '/api/pouw/wallet/unlock') {
      const body = await readJsonBody(req).catch(() => ({}));
      const pass = String(body.password || '');
      if (!fs.existsSync(system.keystorePath)) {
        if (fs.existsSync(system.legacyPath) && pass) {
          const legacy = JSON.parse(fs.readFileSync(system.legacyPath, 'utf8'));
          const { fromLegacyWallet } = await import('./crypto-wallet.mjs');
          const wallet = fromLegacyWallet(legacy);
          saveKeystore(system.keystorePath, createKeystore(wallet, pass));
          system.engine.setWallet(wallet);
          system.wallet = wallet;
          system.migratedLegacy = true;
          return sendJson(res, 200, { ok: true, wallet: walletPublicInfo(wallet), migratedLegacy: true });
        }
        return jsonError(sendJson, res, 404, 'KEYSTORE_NOT_FOUND', 'Chưa có keystore. Tạo ví bằng POST /api/pouw/wallet/create.');
      }
      let wallet;
      try {
        wallet = decryptKeystore(JSON.parse(fs.readFileSync(system.keystorePath, 'utf8')), pass);
      } catch (err) {
        return jsonError(sendJson, res, 401, err.code || 'KEYSTORE_AUTH_FAILED', 'Không mở được keystore: sai mật khẩu hoặc tệp bị sửa.');
      }
      system.engine.setWallet(wallet);
      system.wallet = wallet;
      return sendJson(res, 200, {
        ok: true,
        wallet: walletPublicInfo(wallet),
        account: system.ledger.accountOf(wallet.walletAddress)
      });
    }

    if (req.method === 'POST' && pathname === '/api/pouw/wallet/lock') {
      system.engine.setWallet(null);
      system.wallet = null;
      return sendJson(res, 200, { ok: true, locked: true });
    }

    if (req.method === 'POST' && pathname === '/api/pouw/faucet') {
      if (!requireSigner(system, sendJson, res)) return true;
      const body = await readJsonBody(req).catch(() => ({}));
      const fingerprint = String(body.fingerprint || '').trim();
      const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
      const out = await system.engine.claimFaucet({
        fingerprint,
        powNonce: Number.isInteger(body.powNonce) ? body.powNonce : undefined,
        ip
      });
      return sendJson(res, out.ok ? 200 : 400, { ...out, account: system.ledger.accountOf(system.wallet.walletAddress) });
    }

    if (req.method === 'POST' && pathname === '/api/pouw/transfer') {
      if (!requireSigner(system, sendJson, res)) return true;
      const body = await readJsonBody(req).catch(() => ({}));
      const out = await system.ledger.transfer({
        wallet: system.engine.wallet,
        to: String(body.to || ''),
        amount: Number(body.amount),
        fee: Number(body.fee || 0)
      });
      if (!out.ok) return sendJson(res, 400, out);
      return sendJson(res, 200, {
        ok: true,
        txHash: out.txHash,
        block: out.block,
        account: system.ledger.accountOf(system.engine.wallet.walletAddress),
        recipient: system.ledger.accountOf(String(body.to || ''))
      });
    }

    if (req.method === 'POST' && pathname === '/api/pouw/escrow/lock') {
      if (!requireSigner(system, sendJson, res)) return true;
      const body = await readJsonBody(req).catch(() => ({}));
      const jobId = String(body.jobId || '').trim();
      const out = await system.engine.lockJob({
        jobId,
        amount: Number(body.amount),
        requestHash: body.requestHash ? String(body.requestHash) : sha256Hex(String(body.instruction || jobId))
      });
      return sendJson(res, out.ok ? 200 : 400, {
        ...out,
        escrow: system.ledger.getEscrow(jobId),
        account: system.ledger.accountOf(system.engine.wallet.walletAddress)
      });
    }

    if (req.method === 'POST' && pathname === '/api/pouw/escrow/settle') {
      const body = await readJsonBody(req).catch(() => ({}));
      const out = await system.engine.submitWorkProof({
        jobId: String(body.jobId || ''),
        workerAddress: String(body.workerAddress || ''),
        workerPublicKey: String(body.workerPublicKey || ''),
        workerSignature: String(body.workerSignature || ''),
        output: body.output,
        outputHash: String(body.outputHash || ''),
        requireWorkerSignature: body.requireWorkerSignature !== false
      });
      return sendJson(res, out.ok ? 200 : 400, out);
    }

    if (req.method === 'POST' && pathname === '/api/pouw/escrow/refund') {
      const body = await readJsonBody(req).catch(() => ({}));
      const out = await system.engine.failJob({
        jobId: String(body.jobId || ''),
        reason: String(body.reason || 'refund-requested')
      });
      return sendJson(res, out.ok ? 200 : 400, out);
    }

    if (req.method === 'GET' && pathname === '/api/pouw/chain') {
      const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') || 20)));
      const blocks = system.ledger.blocks.slice(-limit).map((b) => ({
        index: b.index,
        timestamp: b.timestamp,
        prevHash: b.prevHash,
        merkleRoot: b.merkleRoot,
        stateHash: b.stateHash,
        difficulty: b.difficulty,
        quorum: b.quorum,
        hash: b.hash,
        txCount: b.txs.length,
        txs: b.txs.map((tx) => ({
          type: tx.type,
          from: tx.from,
          to: tx.to,
          amount: tx.amount,
          fee: tx.fee || 0,
          jobId: tx.jobId || '',
          timestamp: tx.timestamp,
          txHash: sha256Hex(JSON.stringify(tx))
        }))
      }));
      return sendJson(res, 200, { ok: true, chainId: system.ledger.chainId, height: system.ledger.height, blocks });
    }

    if (req.method === 'POST' && pathname === '/api/pouw/chain/verify') {
      return sendJson(res, 200, { ok: true, ...system.ledger.verifyIntegrity() });
    }

    if (req.method === 'POST' && pathname === '/api/pouw/chain/sync') {
      const body = await readJsonBody(req).catch(() => ({}));
      const out = await system.ledger.reconcile(body.blocks);
      return sendJson(res, out.ok ? 200 : 400, out);
    }

    // ---- Shadow-mode Anti-Abuse Guard endpoints ----
    if (req.method === 'GET' && pathname === '/api/pouw/guard/status') {
      return sendJson(res, 200, { ok: true, ...(system.guard ? system.guard.status() : { mode: 'disabled' }) });
    }

    if (req.method === 'POST' && pathname === '/api/pouw/guard/validate-task') {
      const body = await readJsonBody(req).catch(() => ({}));
      if (!system.guard) return jsonError(sendJson, res, 503, 'GUARD_UNAVAILABLE', 'PoUW anti-abuse guard chưa khởi tạo.');
      const out = system.guard.admitTask({
        envelope: body.envelope,
        prompt: String(body.prompt || ''),
        embedding: Array.isArray(body.embedding) ? body.embedding : null,
        budget: body.budget || null,
        expectedWorkerId: String(body.expectedWorkerId || ''),
        requireSignature: body.requireSignature
      });
      return sendJson(res, out.ok ? 200 : 400, out);
    }

    if (req.method === 'POST' && pathname === '/api/pouw/guard/verify/commit') {
      const body = await readJsonBody(req).catch(() => ({}));
      if (!system.guard) return jsonError(sendJson, res, 503, 'GUARD_UNAVAILABLE', 'PoUW anti-abuse guard chưa khởi tạo.');
      const out = system.guard.commitReveal.commit({
        task_id: String(body.task_id || ''),
        verifier_id: String(body.verifier_id || ''),
        commit_hash: String(body.commit_hash || '')
      });
      return sendJson(res, out.ok ? 200 : 400, out);
    }

    if (req.method === 'POST' && pathname === '/api/pouw/guard/verify/reveal') {
      const body = await readJsonBody(req).catch(() => ({}));
      if (!system.guard) return jsonError(sendJson, res, 503, 'GUARD_UNAVAILABLE', 'PoUW anti-abuse guard chưa khởi tạo.');
      const out = system.guard.commitReveal.reveal({
        task_id: String(body.task_id || ''),
        verifier_id: String(body.verifier_id || ''),
        verdictObj: body.verdict,
        salt: String(body.salt || ''),
        verifierPublicKey: String(body.verifierPublicKey || '')
      });
      return sendJson(res, out.ok ? 200 : 400, {
        ...out,
        consensus: system.guard.commitReveal.getConsensus(String(body.task_id || ''))
      });
    }

    if (req.method === 'GET' && pathname === '/api/pouw/guard/vesting/status') {
      if (!system.guard) return jsonError(sendJson, res, 503, 'GUARD_UNAVAILABLE', 'PoUW anti-abuse guard chưa khởi tạo.');
      const nodeIdParam = url.searchParams.get('nodeId');
      return sendJson(res, 200, {
        ok: true,
        vesting: system.guard.vesting.status(),
        ...(nodeIdParam ? { node: system.guard.vesting.getNodeStatus(nodeIdParam) } : {})
      });
    }

    if (req.method === 'POST' && pathname === '/api/pouw/guard/vesting/confirm') {
      const body = await readJsonBody(req).catch(() => ({}));
      if (!system.guard) return jsonError(sendJson, res, 503, 'GUARD_UNAVAILABLE', 'PoUW anti-abuse guard chưa khởi tạo.');
      const out = body.rewardId
        ? system.guard.vesting.confirmReward(String(body.rewardId))
        : system.guard.vesting.confirmMatured();
      return sendJson(res, out.ok ? 200 : 400, out);
    }

    if (req.method === 'POST' && pathname === '/api/pouw/guard/local-credit/convert') {
      const body = await readJsonBody(req).catch(() => ({}));
      const out = system.guard
        ? system.guard.vesting.convertLocalCreditToSwarmToken({ nodeId: body.nodeId, amount: body.amount })
        : { ok: false, code: 'LOCAL_CREDIT_NON_CONVERTIBLE', error: 'local_credit không thể quy đổi thẳng sang swarm_token.' };
      return sendJson(res, 403, out);
    }

    if (req.method === 'POST' && pathname === '/api/pouw/faucet/pow') {
      const body = await readJsonBody(req).catch(() => ({}));
      const { findFaucetPowNonce, faucetPowHash } = await import('./survival-ledger.mjs');
      const to = String(body.address || '');
      const fingerprint = String(body.fingerprint || '').trim();
      const nonce = findFaucetPowNonce({
        to,
        fingerprint,
        amount: system.ledger.faucetAmount,
        difficulty: system.ledger.faucetDifficulty,
        chainId: system.ledger.chainId
      });
      return sendJson(res, 200, {
        ok: true,
        powNonce: nonce,
        powHash: faucetPowHash({ to, fingerprint, amount: system.ledger.faucetAmount, powNonce: nonce, chainId: system.ledger.chainId }),
        difficulty: system.ledger.faucetDifficulty
      });
    }

    return jsonError(sendJson, res, 404, 'POUW_ENDPOINT_NOT_FOUND', `Endpoint PoUW không tồn tại: ${pathname}`);
  } catch (err) {
    if (logger) {
      try { logger.warn?.(`[pouw] ${pathname} lỗi: ${err.message}`); } catch {}
    }
    return jsonError(sendJson, res, 500, 'POUW_API_ERROR', 'Lỗi xử lý PoUW ledger.', { detail: String(err.message || '') });
  }
}

export function isPouwPath(pathname) {
  return typeof pathname === 'string' && pathname.startsWith('/api/pouw/');
}
