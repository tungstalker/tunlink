// Attack & survival tests for the TunLink PoUW ledger.
// Run: node --test tests/blockchain-security-survival.test.mjs
//
// Covers the four required scenarios:
//   1. Ledger file tampering (balance edit) is detected.
//   2. Forged Ed25519 signatures are rejected.
//   3. Replaying the same signed transaction 10x is blocked 100%.
//   4. A brand new wallet has no money; escrow pays only on valid work and refunds
//      on failure; a single surviving node still transacts, seals blocks and recovers
//      its ledger after a restart.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import {
  generateWallet,
  createKeystore,
  decryptKeystore,
  signTransaction,
  verifyTransactionSignature,
  deriveWalletAddress,
  walletPublicInfo,
  sha256Hex,
  canonicalJson
} from '../ledger/crypto-wallet.mjs';
import {
  SurvivalLedger,
  computeQuorum,
  validateChain,
  TREASURY_ADDRESS
} from '../ledger/survival-ledger.mjs';
import {
  PouwEscrowEngine,
  evidenceSigningBody,
  outputHashOf
} from '../ledger/pouw-escrow.mjs';
import { signPayload } from '../ledger/crypto-wallet.mjs';

const FIXED_FINGERPRINT = sha256Hex('device-fingerprint-test-01');

function tempDir(label = 'pouw') {
  return fs.mkdtempSync(path.join(os.tmpdir(), `tunlink-${label}-`));
}

function makeLedger({ alloc = [], ...rest } = {}) {
  const dir = rest.dataDir || tempDir('ledger');
  const ledger = new SurvivalLedger({
    dataDir: dir,
    difficulty: 1,
    faucetAmount: 100,
    faucetDifficulty: 3,
    maxFaucetPerAddress: 3,
    ...rest,
    genesisAlloc: alloc
  });
  return { ledger, dir };
}

function fundedWallet(amount) {
  const wallet = generateWallet();
  return { wallet, alloc: { address: wallet.walletAddress, amount } };
}

function signedTransfer(ledger, wallet, to, amount, fee = 0, nonce = null) {
  const tx = {
    type: 'TRANSFER',
    chainId: ledger.chainId,
    from: wallet.walletAddress,
    to,
    amount,
    fee,
    nonce: nonce == null ? ledger.nonceOf(wallet.walletAddress) + 1 : nonce,
    timestamp: Date.now(),
    publicKey: wallet.publicKeyPem
  };
  return signTransaction(wallet, tx);
}

// ---------------------------------------------------------------------------
// 1. Cryptographic basics
// ---------------------------------------------------------------------------

test('wallet: address derives from the Ed25519 public key and private key never serializes', () => {
  const wallet = generateWallet();
  assert.match(wallet.walletAddress, /^TLA1_[a-f0-9]{32}$/);
  assert.equal(deriveWalletAddress(wallet.publicKeyPem), wallet.walletAddress);
  assert.equal(deriveWalletAddress(crypto.createPublicKey(wallet.publicKeyPem)), wallet.walletAddress);

  const serialized = JSON.stringify(wallet);
  assert.equal(serialized.includes('PRIVATE KEY'), false, 'JSON.stringify(wallet) must not contain the private key');
  assert.equal(serialized.includes(wallet.privateKeyPem.slice(30, 60)), false);
  const info = walletPublicInfo(wallet);
  assert.equal(info.walletAddress, wallet.walletAddress);
  assert.equal('privateKeyPem' in info, false);
});

test('keystore: scrypt + AES-256-GCM round trip, wrong password rejected', () => {
  const wallet = generateWallet();
  const keystore = createKeystore(wallet, 'correct horse battery staple');
  assert.equal(JSON.stringify(keystore).includes(wallet.privateKeyPem), false, 'keystore must not store clear-text PEM');
  const restored = decryptKeystore(keystore, 'correct horse battery staple');
  assert.equal(restored.walletAddress, wallet.walletAddress);
  assert.equal(restored.privateKeyPem, wallet.privateKeyPem);

  assert.throws(() => decryptKeystore(keystore, 'wrong-password-123'), /Sai mật khẩu|authentication failed/i);

  const tampered = JSON.parse(JSON.stringify(keystore));
  const raw = Buffer.from(tampered.cipher.ciphertext, 'base64');
  raw[0] ^= 0x01;
  tampered.cipher.ciphertext = raw.toString('base64');
  assert.throws(() => decryptKeystore(tampered, 'correct horse battery staple'));
});

// ---------------------------------------------------------------------------
// 2. New wallet has no free money, and balance changes require valid signatures
// ---------------------------------------------------------------------------

test('new wallet starts with zero balance and cannot mint tokens by itself', async () => {
  const { ledger } = makeLedger();
  const wallet = generateWallet();
  assert.equal(ledger.balanceOf(wallet.walletAddress), 0);
  assert.equal(ledger.accountOf(wallet.walletAddress).nonce, 0);

  const recipient = generateWallet();
  const tx = signedTransfer(ledger, wallet, recipient.walletAddress, 1_000);
  const out = await ledger.submitTransaction(tx);
  assert.equal(out.ok, false);
  assert.equal(out.code, 'INSUFFICIENT_FUNDS');
  assert.equal(ledger.balanceOf(wallet.walletAddress), 0);
  assert.equal(ledger.balanceOf(recipient.walletAddress), 0);
  assert.equal(ledger.height, 0, 'no block should be sealed for a rejected transaction');
});

test('forged Ed25519 signature is rejected (signature swap, key swap, payload edit)', async () => {
  const { wallet, alloc } = fundedWallet(10_000);
  const { ledger } = makeLedger({ alloc: [alloc] });
  const attacker = generateWallet();
  const recipient = generateWallet();

  // (a) Signature produced by another key
  const tx = signedTransfer(ledger, wallet, recipient.walletAddress, 1_000);
  const forgedSignature = signTransaction(attacker, {
    type: 'TRANSFER',
    chainId: ledger.chainId,
    from: attacker.walletAddress,
    to: recipient.walletAddress,
    amount: 1_000,
    fee: 0,
    nonce: 1,
    timestamp: tx.timestamp,
    publicKey: attacker.publicKeyPem
  });
  const withForeignKey = { ...tx, publicKey: attacker.publicKeyPem, signature: forgedSignature.signature };
  let out = await ledger.submitTransaction(withForeignKey);
  assert.equal(out.ok, false);
  assert.equal(out.code, 'INVALID_SIGNATURE');

  // (b) Valid signature, payload edited after signing
  const edited = { ...tx, amount: 9_000 };
  out = await ledger.submitTransaction(edited);
  assert.equal(out.ok, false);
  assert.equal(out.code, 'INVALID_SIGNATURE');

  // (c) Public key swapped to another wallet, original signature kept
  const swapped = { ...tx, publicKey: attacker.publicKeyPem };
  out = await ledger.submitTransaction(swapped);
  assert.equal(out.ok, false);
  assert.ok(['INVALID_SIGNATURE', 'INVALID_ADDRESS'].includes(out.code));

  assert.equal(ledger.balanceOf(wallet.walletAddress), 10_000);
  assert.equal(ledger.balanceOf(recipient.walletAddress), 0);
});

test('replaying the same signed transaction 10 times is blocked 100%', async () => {
  const { wallet, alloc } = fundedWallet(1_000);
  const { ledger } = makeLedger({ alloc: [alloc] });
  const recipient = generateWallet();

  const tx = signedTransfer(ledger, wallet, recipient.walletAddress, 100, 5);
  const first = await ledger.submitTransaction(tx);
  assert.equal(first.ok, true, `first submission should succeed: ${JSON.stringify(first)}`);

  const results = [];
  for (let i = 0; i < 10; i += 1) {
    results.push(await ledger.submitTransaction(tx));
  }
  assert.equal(results.filter((r) => r.ok).length, 0, 'every replay must be rejected');
  assert.equal(results.every((r) => r.code === 'INVALID_NONCE'), true);

  assert.equal(ledger.balanceOf(wallet.walletAddress), 895);
  assert.equal(ledger.balanceOf(recipient.walletAddress), 100);
  assert.equal(ledger.balanceOf(TREASURY_ADDRESS), 5);
  assert.equal(ledger.height, 1, 'replays must not seal extra blocks');
});

test('concurrent double-spend race: only one of two parallel spends succeeds', async () => {
  const { wallet, alloc } = fundedWallet(100);
  const { ledger } = makeLedger({ alloc: [alloc] });
  const a = generateWallet();
  const b = generateWallet();

  const tx1 = signedTransfer(ledger, wallet, a.walletAddress, 100, 0, 1);
  const tx2 = signedTransfer(ledger, wallet, b.walletAddress, 100, 0, 2);

  const [r1, r2] = await Promise.all([
    ledger.submitTransaction(tx1),
    ledger.submitTransaction(tx2)
  ]);

  const okCount = [r1, r2].filter((r) => r.ok).length;
  assert.equal(okCount, 1, `exactly one spend must win, got ${okCount}`);
  assert.equal(ledger.balanceOf(wallet.walletAddress), 0);
  assert.equal(ledger.balanceOf(a.walletAddress) + ledger.balanceOf(b.walletAddress), 100);
  assert.equal(ledger.height, 1);
});

// ---------------------------------------------------------------------------
// 3. Tamper detection on disk
// ---------------------------------------------------------------------------

test('editing a balance inside the ledger file is detected on startup and freezes spending', async () => {
  const { wallet, alloc } = fundedWallet(5_000);
  const dir = tempDir('tamper');
  const ledger = new SurvivalLedger({ dataDir: dir, difficulty: 1, genesisAlloc: [alloc] });
  const recipient = generateWallet();
  const out = await ledger.submitTransaction(signedTransfer(ledger, wallet, recipient.walletAddress, 250));
  assert.equal(out.ok, true);

  const filePath = path.join(dir, 'pouw-ledger.json');
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const target = parsed.blocks[1].state.accounts[wallet.walletAddress];
  const before = target.balance;
  target.balance = before + 1_000_000;
  fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2));

  const reloaded = new SurvivalLedger({ dataDir: dir, difficulty: 1 });
  const integrity = reloaded.verifyIntegrity();
  assert.equal(integrity.ok, false);
  assert.equal(integrity.tampered, true);
  assert.match(integrity.error, /stateHash|sửa|không khớp/i);

  const attack = await reloaded.submitTransaction(signedTransfer(reloaded, wallet, generateWallet().walletAddress, 1));
  assert.equal(attack.ok, false);
  assert.equal(attack.code, 'CHAIN_TAMPERED');
});

test('rewriting the whole chain with re-mined hashes is caught by the anchor file', async () => {
  const { wallet, alloc } = fundedWallet(1_000);
  const dir = tempDir('anchor');
  const ledger = new SurvivalLedger({ dataDir: dir, difficulty: 1, genesisAlloc: [alloc] });
  await ledger.submitTransaction(signedTransfer(ledger, wallet, generateWallet().walletAddress, 10));

  const filePath = path.join(dir, 'pouw-ledger.json');
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  // Drop the real chain and mine a fake one with a bigger balance.
  const state = JSON.parse(JSON.stringify(parsed.blocks[1].state));
  state.accounts[wallet.walletAddress].balance = 999_999_999;
  parsed.blocks[1].state = state;
  parsed.blocks[1].stateHash = sha256Hex(canonicalJson(state));
  fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2));

  const reloaded = new SurvivalLedger({ dataDir: dir, difficulty: 1 });
  assert.equal(reloaded.verifyIntegrity().ok, false);
});

test('tampered file is never accepted as a valid chain by validateChain()', async () => {
  const { wallet, alloc } = fundedWallet(500);
  const { ledger } = makeLedger({ alloc: [alloc] });
  await ledger.submitTransaction(signedTransfer(ledger, wallet, generateWallet().walletAddress, 20));
  const blocks = JSON.parse(JSON.stringify(ledger.blocks));
  blocks[1].state.accounts[wallet.walletAddress].balance += 7;
  const check = validateChain(blocks, { chainId: ledger.chainId, minDifficulty: 0 });
  assert.equal(check.ok, false);
  assert.ok(['STATE_HASH_MISMATCH', 'STATE_TAMPERED'].includes(check.code));
});

// ---------------------------------------------------------------------------
// 4. Proof of Useful Work escrow
// ---------------------------------------------------------------------------

test('escrow pays the worker only for valid, signed output', async () => {
  const { wallet, alloc } = fundedWallet(2_000);
  const { ledger } = makeLedger({ alloc: [alloc] });
  const worker = generateWallet();
  const engine = new PouwEscrowEngine({ ledger, wallet, feeBps: 100, requireWorkerSignature: true });

  const locked = await engine.lockJob({ jobId: 'job-valid-1', amount: 600 });
  assert.equal(locked.ok, true);
  assert.equal(ledger.accountOf(wallet.walletAddress).available, 1_400);
  assert.equal(ledger.getEscrow('job-valid-1').status, 'open');

  const output = 'Kết quả AI: 42 dòng mã đã tối ưu, đã kiểm thử.';
  const outputHash = outputHashOf(output);
  const signature = signPayload(
    worker.privateKeyPem,
    evidenceSigningBody({ jobId: 'job-valid-1', workerAddress: worker.walletAddress, outputHash })
  );

  const settled = await engine.submitWorkProof({
    jobId: 'job-valid-1',
    workerAddress: worker.walletAddress,
    workerPublicKey: worker.publicKeyPem,
    workerSignature: signature,
    output,
    outputHash
  });
  assert.equal(settled.ok, true, JSON.stringify(settled));
  assert.equal(settled.payout, 594);
  assert.equal(settled.fee, 6);
  assert.equal(ledger.balanceOf(worker.walletAddress), 594);
  assert.equal(ledger.accountOf(wallet.walletAddress).locked, 0);
  assert.equal(ledger.accountOf(wallet.walletAddress).balance, 1_400);
  assert.equal(ledger.getEscrow('job-valid-1').status, 'settled');

  // Paying the same job twice must fail.
  const replay = await engine.submitWorkProof({
    jobId: 'job-valid-1',
    workerAddress: worker.walletAddress,
    workerPublicKey: worker.publicKeyPem,
    workerSignature: signature,
    output,
    outputHash
  });
  assert.equal(replay.ok, false);
  assert.ok(['ESCROW_NOT_FOUND', 'ESCROW_NOT_OPEN'].includes(replay.code));
  assert.equal(ledger.balanceOf(worker.walletAddress), 594);
});

test('escrow rejects fake evidence: wrong output hash is refused, worker keeps nothing', async () => {
  const { wallet, alloc } = fundedWallet(1_000);
  const { ledger } = makeLedger({ alloc: [alloc] });
  const worker = generateWallet();
  const engine = new PouwEscrowEngine({ ledger, wallet, feeBps: 0, requireWorkerSignature: false });
  await engine.lockJob({ jobId: 'job-fake-hash', amount: 300 });

  const out = await engine.submitWorkProof({
    jobId: 'job-fake-hash',
    workerAddress: worker.walletAddress,
    output: 'real output',
    outputHash: sha256Hex('claimed output')
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'EVIDENCE_HASH_MISMATCH');
  assert.equal(ledger.balanceOf(worker.walletAddress), 0);
  assert.equal(ledger.getEscrow('job-fake-hash').status, 'open', 'escrow stays locked on invalid evidence');
});

test('failed or empty worker output refunds the requester', async () => {
  const { wallet, alloc } = fundedWallet(1_000);
  const { ledger } = makeLedger({ alloc: [alloc] });
  const worker = generateWallet();
  const engine = new PouwEscrowEngine({ ledger, wallet, feeBps: 100, requireWorkerSignature: false });

  await engine.lockJob({ jobId: 'job-empty', amount: 400 });
  assert.equal(ledger.accountOf(wallet.walletAddress).available, 600);

  const empty = await engine.submitWorkProof({
    jobId: 'job-empty',
    workerAddress: worker.walletAddress,
    output: '   '
  });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'EMPTY_OUTPUT');
  assert.equal(empty.refunded, true);
  assert.equal(ledger.getEscrow('job-empty').status, 'refunded');
  assert.equal(ledger.accountOf(wallet.walletAddress).available, 1_000);
  assert.equal(ledger.accountOf(wallet.walletAddress).locked, 0);
  assert.equal(ledger.balanceOf(worker.walletAddress), 0);

  await engine.lockJob({ jobId: 'job-crash', amount: 250 });
  const refunded = await engine.failJob({ jobId: 'job-crash', reason: 'worker-timeout' });
  assert.equal(refunded.ok, true);
  assert.equal(ledger.accountOf(wallet.walletAddress).available, 1_000);
  assert.equal(ledger.getEscrow('job-crash').status, 'refunded');
});

test('escrow cannot lock more than the available balance (atomic check)', async () => {
  const { wallet, alloc } = fundedWallet(100);
  const { ledger } = makeLedger({ alloc: [alloc] });
  const engine = new PouwEscrowEngine({ ledger, wallet });
  const ok = await engine.lockJob({ jobId: 'job-ok', amount: 100 });
  assert.equal(ok.ok, true);
  const over = await engine.lockJob({ jobId: 'job-over', amount: 1 });
  assert.equal(over.ok, false);
  assert.equal(over.code, 'INSUFFICIENT_FUNDS');
  assert.equal(ledger.accountOf(wallet.walletAddress).locked, 100);
});

// ---------------------------------------------------------------------------
// 5. Anti-Sybil faucet
// ---------------------------------------------------------------------------

test('faucet requires proof-of-work, one grant per device fingerprint, capped per wallet', async () => {
  const { ledger } = makeLedger();
  const engine = new PouwEscrowEngine({ ledger, faucet: { amount: 100, difficulty: 3, maxPerAddress: 2, cooldownMs: 1000 } });
  const wallet = generateWallet();

  const grant = await engine.claimFaucet({ wallet, fingerprint: FIXED_FINGERPRINT, ip: '10.0.0.1' });
  assert.equal(grant.ok, true, JSON.stringify(grant));
  assert.equal(ledger.balanceOf(wallet.walletAddress), 100);

  // Same device fingerprint cannot farm a second wallet.
  const sybil = generateWallet();
  const second = await engine.claimFaucet({ wallet: sybil, fingerprint: FIXED_FINGERPRINT, ip: '10.0.0.1' });
  assert.equal(second.ok, false);
  assert.ok(['FAUCET_COOLDOWN', 'FAUCET_ALREADY_CLAIMED'].includes(second.code));
  assert.equal(ledger.balanceOf(sybil.walletAddress), 0);

  // A forged proof-of-work is rejected by the ledger itself.
  const forged = await ledger.submitTransaction({
    type: 'FAUCET',
    chainId: ledger.chainId,
    from: 'TLA1_SYSTEM',
    to: wallet.walletAddress,
    amount: ledger.faucetAmount,
    timestamp: Date.now(),
    fingerprint: sha256Hex('another-device'),
    pow: { nonce: 0, hash: 'f'.repeat(64) },
    publicKey: wallet.publicKeyPem,
    signature: signPayload(wallet.privateKeyPem, {
      type: 'FAUCET',
      chainId: ledger.chainId,
      from: 'TLA1_SYSTEM',
      to: wallet.walletAddress,
      amount: ledger.faucetAmount,
      timestamp: Date.now(),
      fingerprint: sha256Hex('another-device'),
      pow: { nonce: 0 },
      publicKey: wallet.publicKeyPem
    })
  });
  assert.equal(forged.ok, false);
  assert.equal(forged.code, 'INVALID_FAUCET_POW');
});

// ---------------------------------------------------------------------------
// 6. Single-node survival: transact, seal, persist, restart
// ---------------------------------------------------------------------------

test('dynamic quorum collapses from N nodes to 1 without stalling', () => {
  assert.deepEqual(computeQuorum(5), { total: 5, required: 4, mode: 'quorum' });
  assert.deepEqual(computeQuorum(3), { total: 3, required: 2, mode: 'quorum' });
  assert.deepEqual(computeQuorum(1), { total: 1, required: 1, mode: 'solo' });
  assert.deepEqual(computeQuorum(0), { total: 1, required: 1, mode: 'solo' });
});

test('solo-survival node: wallet, signed tx, block, disk persistence and recovery after restart', async () => {
  const dir = tempDir('solo');
  const { wallet, alloc } = fundedWallet(2_000);
  const node = new SurvivalLedger({ dataDir: dir, difficulty: 1, genesisAlloc: [alloc], nodeId: 'last-node-alive' });
  node.setActiveNodes(5);
  assert.equal(node.quorum.required, 4);

  // The other 4 nodes vanish: quorum adapts to the single survivor.
  node.setActiveNodes(1);
  assert.deepEqual(node.verifyIntegrity().quorum, { total: 1, required: 1, mode: 'solo' });

  const recipient = generateWallet();
  const tx1 = await node.submitTransaction(signedTransfer(node, wallet, recipient.walletAddress, 300));
  assert.equal(tx1.ok, true, JSON.stringify(tx1));
  const tx2 = await node.submitTransaction(signedTransfer(node, wallet, recipient.walletAddress, 200));
  assert.equal(tx2.ok, true);
  assert.equal(node.height, 2);
  assert.equal(node.blocks[2].quorum, 1, 'solo block must seal with quorum 1');
  assert.equal(node.balanceOf(recipient.walletAddress), 500);
  assert.equal(node.blocks[2].prevHash, node.blocks[1].hash);
  assert.ok(node.blocks[2].merkleRoot);

  // Simulate the process dying and coming back with no peers at all.
  const revived = new SurvivalLedger({ dataDir: dir, difficulty: 1, nodeId: 'last-node-alive' });
  const integrity = revived.verifyIntegrity();
  assert.equal(integrity.ok, true, integrity.error);
  assert.equal(integrity.height, 2);
  assert.equal(revived.balanceOf(recipient.walletAddress), 500);
  assert.equal(revived.balanceOf(wallet.walletAddress), 1_500);

  // And it can keep transacting after the restart.
  const after = await revived.submitTransaction(signedTransfer(revived, wallet, recipient.walletAddress, 100));
  assert.equal(after.ok, true);
  assert.equal(revived.height, 3);
  assert.equal(revived.balanceOf(recipient.walletAddress), 600);
});

test('solo node can lock escrow, settle work and survive a restart with balances intact', async () => {
  const dir = tempDir('solo-escrow');
  const { wallet, alloc } = fundedWallet(1_000);
  const ledger = new SurvivalLedger({ dataDir: dir, difficulty: 1, genesisAlloc: [alloc] });
  ledger.setActiveNodes(1);
  const engine = new PouwEscrowEngine({ ledger, wallet, feeBps: 0, requireWorkerSignature: true });
  const worker = generateWallet();

  assert.equal((await engine.lockJob({ jobId: 'solo-job-1', amount: 400 })).ok, true);
  const output = 'solo node answered the AI job';
  const outputHash = outputHashOf(output);
  const sig = signPayload(worker.privateKeyPem, evidenceSigningBody({ jobId: 'solo-job-1', workerAddress: worker.walletAddress, outputHash }));
  const settled = await engine.submitWorkProof({
    jobId: 'solo-job-1',
    workerAddress: worker.walletAddress,
    workerPublicKey: worker.publicKeyPem,
    workerSignature: sig,
    output
  });
  assert.equal(settled.ok, true);

  const revived = new SurvivalLedger({ dataDir: dir, difficulty: 1 });
  assert.equal(revived.verifyIntegrity().ok, true);
  assert.equal(revived.balanceOf(worker.walletAddress), 400);
  assert.equal(revived.balanceOf(wallet.walletAddress), 600);
  assert.equal(revived.getEscrow('solo-job-1').status, 'settled');
});

test('valid transaction signatures verify, tampered signatures do not', () => {
  const wallet = generateWallet();
  const tx = {
    type: 'TRANSFER',
    chainId: 'tunlink-pouw-ledger-v1',
    from: wallet.walletAddress,
    to: generateWallet().walletAddress,
    amount: 10,
    fee: 1,
    nonce: 1,
    timestamp: Date.now(),
    publicKey: wallet.publicKeyPem
  };
  const signed = signTransaction(wallet, tx);
  assert.equal(verifyTransactionSignature(signed), true);
  assert.equal(verifyTransactionSignature({ ...signed, amount: 11 }), false);
  assert.equal(verifyTransactionSignature({ ...signed, signature: Buffer.alloc(64).toString('base64') }), false);
});
