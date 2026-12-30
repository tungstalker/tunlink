// TunLink PoUW ledger - public entry point.
// Wires the wallet, the tamper-evident survival ledger and the escrow engine
// together, and loads/creates an encrypted keystore on disk.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  WALLET_ADDRESS_PREFIX,
  generateWallet,
  createKeystore,
  decryptKeystore,
  saveKeystore,
  fromLegacyWallet,
  readLegacyWalletFile,
  walletPublicInfo,
  deriveWalletAddress,
  redactPrivateMaterial
} from './crypto-wallet.mjs';
import { SurvivalLedger, POUW_CHAIN_ID } from './survival-ledger.mjs';
import { PouwEscrowEngine, DEFAULT_FEE_BPS } from './pouw-escrow.mjs';
import { PouwAntiAbuseGuard } from './pouw-guard.mjs';
import { handlePouwApi as _handlePouwApi, isPouwPath } from './pouw-api.mjs';
import { estimatePouwTokenBudget } from '../src/autonomous-router.mjs';

export * from './crypto-wallet.mjs';
export * from './survival-ledger.mjs';
export * from './pouw-escrow.mjs';
export * from './pouw-provenance.mjs';
export * from './pouw-loop-guard.mjs';
export * from './pouw-verifier.mjs';
export * from './pouw-vesting-ledger.mjs';
export * from './pouw-guard.mjs';
export * from './provision-model-ledger.mjs';

export const POUW_WALLET_FILENAME = 'pouw-wallet.keystore.json';
export const LEGACY_WALLET_FILENAME = 'swarm-alliance.wallet.json';
export const POUW_LOCAL_SECRET_FILENAME = 'pouw-keystore.key';

/**
 * Passphrase for the unattended keystore on this machine.
 *
 * The owner should keep a human passphrase for cold backups, but a hub that boots
 * unattended (overnight, no desktop session) still needs to unlock its wallet to
 * pay workers. So we derive one from a local 0600 secret file instead of asking
 * in chat. `TUNLINK_POUW_KEYSTORE_PASSWORD` always wins when set, and setting
 * `TUNLINK_POUW_UNATTENDED=0` disables this path entirely.
 *
 * The secret never leaves the machine, is never logged, and is never returned by
 * any API. Back up both this file and pouw-wallet.keystore.json together, or the
 * keystore cannot be opened again.
 */
export function localKeystorePassphrase(dataDir) {
  const dir = path.resolve(String(dataDir || ''));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, POUW_LOCAL_SECRET_FILENAME);
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch {}
  const created = crypto.randomBytes(32).toString('base64url');
  fs.writeFileSync(file, created, { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch {}
  return created;
}

const systems = new Map();

export function openPouwSystem({
  dataDir,
  nodeId = '',
  password = '',
  difficulty = 2,
  feeBps = DEFAULT_FEE_BPS,
  faucet = {},
  activeNodes = 1,
  genesisAlloc = [],
  clock = () => Date.now(),
  fsync = false,
  allowedHosts = null
} = {}) {
  if (!dataDir) throw new Error('openPouwSystem cần dataDir.');
  const dir = path.resolve(String(dataDir));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ledger = new SurvivalLedger({
    dataDir: dir,
    chainId: POUW_CHAIN_ID,
    nodeId,
    difficulty,
    genesisAlloc,
    faucetAmount: faucet?.amount || 100,
    faucetDifficulty: faucet?.difficulty ?? 4,
    maxFaucetPerAddress: faucet?.maxPerAddress || 3,
    activeNodes,
    clock,
    fsync
  });

  const keystorePath = path.join(dir, POUW_WALLET_FILENAME);
  const legacyPath = path.join(dir, LEGACY_WALLET_FILENAME);
  let wallet = null;
  let walletCreated = false;
  let migratedLegacy = false;

  if (fs.existsSync(keystorePath)) {
    if (password) {
      try {
        const raw = JSON.parse(fs.readFileSync(keystorePath, 'utf8'));
        wallet = decryptKeystore(raw, password);
      } catch {
        wallet = null;
      }
    }
  } else if (fs.existsSync(legacyPath) && password) {
    try {
      wallet = readLegacyWalletFile(legacyPath);
      saveKeystore(keystorePath, createKeystore(wallet, password));
      migratedLegacy = true;
    } catch {
      wallet = null;
    }
  } else if (password) {
    wallet = generateWallet();
    saveKeystore(keystorePath, createKeystore(wallet, password));
    walletCreated = true;
  }

  const guard = new PouwAntiAbuseGuard({
    dataDir: dir,
    mode: 'shadow',
    gatewayPublicKey: wallet?.publicKeyPem || '',
    requireSignature: Boolean(wallet?.publicKeyPem),
    offlineSingleNode: activeNodes <= 1,
    clock
  });

  const engine = new PouwEscrowEngine({
    ledger,
    wallet,
    guard,
    feeBps,
    faucet,
    now: clock,
    requireWorkerSignature: false,
    estimateBudget: (instruction) => estimatePouwTokenBudget(instruction)
  });

  return {
    ledger,
    engine,
    guard,
    wallet,
    keystorePath,
    legacyPath,
    walletCreated,
    migratedLegacy,
    dataDir: dir,
    allowedHosts
  };
}

export function getPouwSystem(options = {}) {
  const key = path.resolve(String(options.dataDir || 'default'));
  if (!systems.has(key)) {
    systems.set(key, openPouwSystem(options));
  }
  return systems.get(key);
}

export function resetPouwSystem(dataDir) {
  if (dataDir) systems.delete(path.resolve(String(dataDir)));
  else systems.clear();
}

export function publicWalletInfo(wallet) {
  return wallet ? walletPublicInfo(wallet) : null;
}

export function sanitizePouwResponse(payload) {
  return redactPrivateMaterial(payload);
}

export { isPouwPath };

export function handlePouwApi(options = {}) {
  return _handlePouwApi({ getPouwSystem, ...options });
}
