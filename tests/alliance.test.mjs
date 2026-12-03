import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

// CRITICAL ISOLATION RULE:
// Set TUNLINK_DATA_DIR BEFORE dynamically importing any TunLink module so
// config.mjs / alliance*.mjs never read or touch real TunLink/data/ files.
const rootTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-alliance-test-'));
process.env.TUNLINK_DATA_DIR = rootTempDir;

const {
  ALLIANCE_CHAIN_ID,
  WELCOME_GRANT_TOKENS,
  MIN_JOB_TOKENS,
  ALLIANCE_CHAIN_FILENAME,
  AllianceBlockchain,
  canonicalJson,
  sha256Hex,
  computeMerkleRoot,
  generateWallet,
  deriveWalletAddress,
  signPayload,
  verifyPayloadSignature,
  createGenesisBlock,
  validateChain,
  calculateComputeCost
} = await import('../src/alliance-blockchain.mjs');

const {
  OFFICIAL_REPO_URL,
  OfficialAttestationVerifier,
  compareSemver,
  isOfficialRepoUrl,
  computeCodeIntegrityDigest
} = await import('../src/alliance-attestation.mjs');

const {
  SwarmAllianceManager,
  DEFAULT_ALLIANCE_POLICY,
  sanitizeTextForAlliance,
  encodeGroupInviteCode,
  decodeGroupInviteCode
} = await import('../src/alliance.mjs');

const { checkPathAllowed } = await import('../src/secret-guard.mjs');

const cleanupDirs = [rootTempDir];
const openServers = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

function makeCleanCodeDir(version = '5.7.0', extraContent = '') {
  const dir = makeTempDir('tunlink-code-');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'tunlink', version }), 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'server.mjs'), `export const APP_VERSION = '${version}';\n${extraContent}`, 'utf8');
  fs.writeFileSync(path.join(dir, 'public', 'index.html'), `<html>v${version}</html>\n`, 'utf8');
  return dir;
}

function makeMockVerifier({
  rootDir,
  currentVersion = '5.7.0',
  latestOfficialVersion = '5.7.0',
  remoteUrl = 'https://github.com/tungstalker/tunlink.git',
  dirtyOutput = '',
  currentCommit = '1111111111111111111111111111111111111111',
  latestOfficialCommit = '1111111111111111111111111111111111111111',
  behindCount = 0,
  networkFail = false
}) {
  return new OfficialAttestationVerifier({
    rootDir,
    getAppVersion: () => currentVersion,
    cacheTtlMs: 0,
    fetchFn: async (url) => {
      if (networkFail) throw new Error('network unreachable');
      if (String(url).includes('package.json')) {
        return { ok: true, status: 200, json: async () => ({ version: latestOfficialVersion }) };
      }
      if (String(url).includes('/commits/main')) {
        return { ok: true, status: 200, json: async () => ({ sha: latestOfficialCommit }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
    execGitFn: async (args) => {
      const cmd = args.join(' ');
      if (cmd.startsWith('remote get-url origin')) return remoteUrl;
      if (cmd.startsWith('status --porcelain')) return dirtyOutput;
      if (cmd.startsWith('rev-parse HEAD')) return currentCommit;
      if (cmd.startsWith('rev-list --count')) return String(behindCount);
      if (cmd.startsWith('ls-remote')) return `${latestOfficialCommit}\trefs/heads/main`;
      return '';
    }
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

async function startAlliancePeerServer(manager) {
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === 'GET' && pathname === '/api/alliance/p2p/info') {
        return send(200, await manager.handleP2pInfo());
      }
      if (req.method === 'POST' && pathname === '/api/alliance/p2p/handshake') {
        const body = await readJsonBody(req);
        const out = await manager.handleP2pHandshake(body);
        return send(out.status || 200, out.body);
      }
      if (req.method === 'POST' && pathname === '/api/alliance/p2p/group/handshake') {
        const body = await readJsonBody(req);
        const out = await manager.handleP2pGroupHandshake(body);
        return send(out.status || 200, out.body);
      }
      if (req.method === 'GET' && pathname === '/api/alliance/p2p/chain') {
        const out = manager.handleP2pGetChain();
        return send(out.status || 200, out.body);
      }
      if (req.method === 'POST' && pathname === '/api/alliance/p2p/chain/gossip') {
        const body = await readJsonBody(req);
        const out = await manager.handleP2pChainGossip(body);
        return send(out.status || 200, out.body);
      }
      if (req.method === 'POST' && pathname === '/api/alliance/p2p/execute') {
        const body = await readJsonBody(req);
        const out = await manager.handleP2pExecute(body);
        return send(out.status || 200, out.body);
      }
      if (req.method === 'POST' && pathname === '/api/alliance/p2p/settle') {
        const body = await readJsonBody(req);
        const out = await manager.handleP2pSettle(body);
        return send(out.status || 200, out.body);
      }
      return send(404, { ok: false, error: 'Not found' });
    } catch (err) {
      return send(500, { ok: false, error: err.message });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const url = `http://127.0.0.1:${addr.port}`;
  openServers.push(server);
  return { server, url };
}

after(async () => {
  for (const s of openServers) {
    await new Promise((resolve) => {
      s.closeAllConnections?.();
      s.close(() => resolve());
    });
  }
  for (const dir of cleanupDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe('1. Alliance Blockchain Core, 10M Grant, Give-to-Get & Anti-Tamper', () => {
  it('verifies deterministic genesis, canonicalJson, Ed25519 signatures, and Merkle roots', () => {
    const g1 = createGenesisBlock();
    const g2 = createGenesisBlock();
    assert.equal(g1.hash, g2.hash);
    assert.equal(g1.index, 0);
    assert.equal(g1.chainId, ALLIANCE_CHAIN_ID);

    assert.equal(canonicalJson({ b: 2, a: 1 }), canonicalJson({ a: 1, b: 2 }));

    const w = generateWallet('unit-hw-1');
    assert.ok(w.walletAddress.startsWith('TLA1_'));
    assert.equal(deriveWalletAddress(w.publicKeyPem), w.walletAddress);

    const payload = { hello: 'alliance', amount: 12345 };
    const sig = signPayload(w.privateKeyPem, payload);
    assert.equal(verifyPayloadSignature(w.publicKeyPem, payload, sig), true);
    assert.equal(verifyPayloadSignature(w.publicKeyPem, { hello: 'alliance', amount: 99999 }, sig), false);

    const m1 = computeMerkleRoot([{ a: 1 }, { a: 2 }]);
    const m2 = computeMerkleRoot([{ a: 1 }, { a: 3 }]);
    assert.notEqual(m1, m2);
  });

  it('grants exact 10,000,000 TLT once and blocks Sybil clone on same hardwareFingerprint', () => {
    const dirA = makeTempDir('chain-a-');
    const dirClone = makeTempDir('chain-clone-');

    const chainA = new AllianceBlockchain({ dataDir: dirA, hardwareSeed: 'same-pc-hw', difficulty: 2, grantDifficulty: 2 });
    const g1 = chainA.claimWelcomeGrant();
    assert.equal(g1.ok, true);
    assert.equal(g1.alreadyClaimed, false);
    assert.equal(g1.account.balance, WELCOME_GRANT_TOKENS);
    assert.equal(g1.account.welcomeGrantRemaining, WELCOME_GRANT_TOKENS);

    // Re-claim on same wallet -> idempotent, no extra mint
    const g2 = chainA.claimWelcomeGrant();
    assert.equal(g2.ok, true);
    assert.equal(g2.alreadyClaimed, true);
    assert.equal(chainA.getAccountState().balance, WELCOME_GRANT_TOKENS);

    // Sybil clone wallet with SAME hardwareSeed syncs chainA then tries to claim another 10M
    const chainClone = new AllianceBlockchain({ dataDir: dirClone, hardwareSeed: 'same-pc-hw', difficulty: 2, grantDifficulty: 2 });
    const rec = chainClone.reconcileRemoteChain(chainA.getChainExport());
    assert.equal(rec.ok, true);
    assert.equal(rec.adopted, true);

    const cloneClaim = chainClone.claimWelcomeGrant();
    assert.equal(cloneClaim.ok, false);
    assert.equal(cloneClaim.code, 'HARDWARE_GRANT_ALREADY_CLAIMED');
  });

  it('detects on-disk JSON tampering immediately and locks spending', () => {
    const dir = makeTempDir('chain-tamper-');
    const bc = new AllianceBlockchain({ dataDir: dir, hardwareSeed: 'tamper-hw', difficulty: 2, grantDifficulty: 2 });
    bc.claimWelcomeGrant();
    assert.equal(bc.verifyIntegrity().ok, true);

    // Attacker edits swarm-alliance.chain.json to inflate 10M -> 99M
    const chainFile = path.join(dir, ALLIANCE_CHAIN_FILENAME);
    const raw = JSON.parse(fs.readFileSync(chainFile, 'utf8'));
    raw.blocks[1].transactions[0].amount = 99_000_000;
    fs.writeFileSync(chainFile, JSON.stringify(raw, null, 2), 'utf8');

    const reloaded = new AllianceBlockchain({ dataDir: dir, hardwareSeed: 'tamper-hw', difficulty: 2, grantDifficulty: 2 });
    assert.equal(reloaded.tamperDetected, true);
    assert.equal(reloaded.verifyIntegrity().ok, false);

    const spend = reloaded.canSpendTokens(reloaded.wallet.walletAddress, 500);
    assert.equal(spend.allowed, false);
    assert.equal(spend.code, 'CHAIN_TAMPERED');
  });

  it('rejects self-dealing, forged signatures, over-budget billing, replay jobId, and difficulty-downgrade chains', () => {
    const dirA = makeTempDir('fraud-a-');
    const dirB = makeTempDir('fraud-b-');
    const chainA = new AllianceBlockchain({ dataDir: dirA, hardwareSeed: 'fraud-hw-a', difficulty: 2, grantDifficulty: 2 });
    const chainB = new AllianceBlockchain({ dataDir: dirB, hardwareSeed: 'fraud-hw-b', difficulty: 2, grantDifficulty: 2 });

    chainA.claimWelcomeGrant();
    chainB.claimWelcomeGrant();
    chainB.reconcileRemoteChain(chainA.getChainExport());
    chainA.reconcileRemoteChain(chainB.getChainExport());

    // 1. Self-dealing attempt (A requests from A)
    const selfReq = chainA.createSignedJobRequest({
      jobId: 'job-self-1',
      providerAddress: chainA.wallet.walletAddress,
      promptHash: sha256Hex('hi'),
      maxTokenBudget: 1000
    });
    const selfRes = chainA.createSignedJobResult({
      jobId: 'job-self-1',
      requestHash: sha256Hex(canonicalJson(selfReq)),
      requesterAddress: chainA.wallet.walletAddress,
      resultHash: sha256Hex('ok'),
      promptTokens: 10,
      completionTokens: 20,
      billedTokens: 500
    });
    const selfAck = chainA.createSignedReceiptAck({
      jobId: 'job-self-1',
      resultHash: selfRes.resultHash,
      providerAddress: chainA.wallet.walletAddress,
      billedTokens: 500
    });
    const selfSettle = chainA.settleComputeJob({ jobRequest: selfReq, jobResult: selfRes, receiptAck: selfAck });
    assert.equal(selfSettle.ok, false);

    // 2. Valid job between A -> B
    const req = chainA.createSignedJobRequest({
      jobId: 'job-valid-1',
      providerAddress: chainB.wallet.walletAddress,
      promptHash: sha256Hex('write code'),
      maxTokenBudget: 2000
    });
    const res = chainB.createSignedJobResult({
      jobId: 'job-valid-1',
      requestHash: sha256Hex(canonicalJson(req)),
      requesterAddress: chainA.wallet.walletAddress,
      resultHash: sha256Hex('console.log(1)'),
      promptTokens: 50,
      completionTokens: 100,
      billedTokens: 500
    });

    // 2a. Tampered signature in ack fails
    const badAck = {
      ...chainA.createSignedReceiptAck({
        jobId: 'job-valid-1',
        resultHash: res.resultHash,
        providerAddress: chainB.wallet.walletAddress,
        billedTokens: 500
      }),
      billedTokens: 1999 // altered after signing!
    };
    assert.equal(chainA.settleComputeJob({ jobRequest: req, jobResult: res, receiptAck: badAck }).ok, false);

    // 2b. Legit ack succeeds
    const goodAck = chainA.createSignedReceiptAck({
      jobId: 'job-valid-1',
      resultHash: res.resultHash,
      providerAddress: chainB.wallet.walletAddress,
      billedTokens: 500
    });
    const okSettle = chainA.settleComputeJob({ jobRequest: req, jobResult: res, receiptAck: goodAck });
    assert.equal(okSettle.ok, true);
    assert.equal(okSettle.requesterAccount.balance, WELCOME_GRANT_TOKENS - 500);
    assert.equal(okSettle.providerAccount.balance, WELCOME_GRANT_TOKENS + 500);

    // 2c. Replaying the exact same jobId fails
    const replaySettle = chainA.settleComputeJob({ jobRequest: req, jobResult: res, receiptAck: goodAck });
    assert.equal(replaySettle.ok, false);

    // 3. Difficulty-downgrade attack: low-difficulty chain (diff 1) rejected by difficulty-2 node!
    const dirLow = makeTempDir('fraud-low-');
    const lowChain = new AllianceBlockchain({ dataDir: dirLow, hardwareSeed: 'fraud-low-hw', difficulty: 1, grantDifficulty: 1 });
    lowChain.claimWelcomeGrant();
    const lowRec = chainA.reconcileRemoteChain(lowChain.getChainExport());
    assert.equal(lowRec.ok, false);
    assert.equal(lowRec.adopted, false);
  });

  it('enforces Give-to-Get rule: locks after 10M free grant exhausted, unlocks after providing work', () => {
    const dirA = makeTempDir('g2g-a-');
    const dirB = makeTempDir('g2g-b-');
    const chainA = new AllianceBlockchain({ dataDir: dirA, hardwareSeed: 'g2g-hw-a', difficulty: 2, grantDifficulty: 2 });
    const chainB = new AllianceBlockchain({ dataDir: dirB, hardwareSeed: 'g2g-hw-b', difficulty: 2, grantDifficulty: 2 });

    chainA.claimWelcomeGrant();
    chainB.claimWelcomeGrant();
    chainB.reconcileRemoteChain(chainA.getChainExport());
    chainA.reconcileRemoteChain(chainB.getChainExport());

    // A spends entire 10,000,000 TLT free grant paying B
    const reqFull = chainA.createSignedJobRequest({
      jobId: 'job-drain-10m',
      providerAddress: chainB.wallet.walletAddress,
      promptHash: sha256Hex('giant batch'),
      maxTokenBudget: WELCOME_GRANT_TOKENS
    });
    const resFull = chainB.createSignedJobResult({
      jobId: 'job-drain-10m',
      requestHash: sha256Hex(canonicalJson(reqFull)),
      requesterAddress: chainA.wallet.walletAddress,
      resultHash: sha256Hex('giant result'),
      promptTokens: 2_000_000,
      completionTokens: 4_000_000,
      billedTokens: WELCOME_GRANT_TOKENS
    });
    const ackFull = chainA.createSignedReceiptAck({
      jobId: 'job-drain-10m',
      resultHash: resFull.resultHash,
      providerAddress: chainB.wallet.walletAddress,
      billedTokens: WELCOME_GRANT_TOKENS
    });
    const drained = chainA.settleComputeJob({ jobRequest: reqFull, jobResult: resFull, receiptAck: ackFull });
    assert.equal(drained.ok, true);

    const accLocked = chainA.getAccountState();
    assert.equal(accLocked.balance, 0);
    assert.equal(accLocked.welcomeGrantRemaining, 0);
    assert.equal(accLocked.giveToGetLocked, true);
    assert.equal(accLocked.canRequestHelp, false);

    const spendBlocked = chainA.canSpendTokens(chainA.wallet.walletAddress, MIN_JOB_TOKENS);
    assert.equal(spendBlocked.allowed, false);
    assert.equal(spendBlocked.code, 'GIVE_TO_GET_LOCKED');

    // Now A provides compute to B and earns 2,500 TLT!
    chainB.reconcileRemoteChain(chainA.getChainExport());
    const reqFromB = chainB.createSignedJobRequest({
      jobId: 'job-earn-back-1',
      providerAddress: chainA.wallet.walletAddress,
      promptHash: sha256Hex('help B'),
      maxTokenBudget: 5000
    });
    const resFromA = chainA.createSignedJobResult({
      jobId: 'job-earn-back-1',
      requestHash: sha256Hex(canonicalJson(reqFromB)),
      requesterAddress: chainB.wallet.walletAddress,
      resultHash: sha256Hex('helped B'),
      promptTokens: 500,
      completionTokens: 1000,
      billedTokens: 2500
    });
    const ackFromB = chainB.createSignedReceiptAck({
      jobId: 'job-earn-back-1',
      resultHash: resFromA.resultHash,
      providerAddress: chainA.wallet.walletAddress,
      billedTokens: 2500
    });
    const earned = chainA.settleComputeJob({ jobRequest: reqFromB, jobResult: resFromA, receiptAck: ackFromB });
    assert.equal(earned.ok, true);

    const accUnlocked = chainA.getAccountState();
    assert.equal(accUnlocked.balance, 2500);
    assert.equal(accUnlocked.earnedTotal, 2500);
    assert.equal(accUnlocked.giveToGetLocked, false);
    assert.equal(accUnlocked.canRequestHelp, true);
    assert.equal(chainA.canSpendTokens(chainA.wallet.walletAddress, 1000).allowed, true);
  });

  it('reconciles longer valid remote chain and rebases non-conflicting local transactions', () => {
    const dirA = makeTempDir('rebase-a-');
    const dirB = makeTempDir('rebase-b-');
    const chainA = new AllianceBlockchain({ dataDir: dirA, hardwareSeed: 'rebase-hw-a', difficulty: 2, grantDifficulty: 2 });
    const chainB = new AllianceBlockchain({ dataDir: dirB, hardwareSeed: 'rebase-hw-b', difficulty: 2, grantDifficulty: 2 });

    // Both claim their welcome grants independently (diverged at block 1)
    chainA.claimWelcomeGrant();
    chainB.claimWelcomeGrant();

    // Add a 2nd wallet on B so B's chain is strictly longer
    const dirC = makeTempDir('rebase-c-');
    const chainC = new AllianceBlockchain({ dataDir: dirC, hardwareSeed: 'rebase-hw-c', difficulty: 2, grantDifficulty: 2 });
    chainC.reconcileRemoteChain(chainB.getChainExport());
    chainC.claimWelcomeGrant(); // chainC has 2 blocks (B grant + C grant)

    // A reconciles chainC -> adopts chainC AND rebases A's own welcome grant!
    const rec = chainA.reconcileRemoteChain(chainC.getChainExport());
    assert.equal(rec.ok, true);
    assert.equal(rec.adopted, true);
    assert.equal(rec.rebasedTxCount, 1);
    assert.equal(chainA.getAccountState(chainA.wallet.walletAddress).balance, WELCOME_GRANT_TOKENS);
    assert.equal(chainA.getAccountState(chainB.wallet.walletAddress).balance, WELCOME_GRANT_TOKENS);
    assert.equal(chainA.getAccountState(chainC.wallet.walletAddress).balance, WELCOME_GRANT_TOKENS);
    assert.equal(validateChain(chainA.getChainExport(), { minBlockDifficulty: 2, grantDifficulty: 2 }).ok, true);
  });
});

describe('2. Official & Latest TunLink Version Attestation', () => {
  it('verifies official repo URLs and semver comparison accurately', () => {
    assert.equal(isOfficialRepoUrl('https://github.com/tungstalker/tunlink.git'), true);
    assert.equal(isOfficialRepoUrl('https://github.com/tungstalker/tunlink'), true);
    assert.equal(isOfficialRepoUrl('git@github.com:tungstalker/tunlink.git'), true);
    assert.equal(isOfficialRepoUrl('https://github.com/attacker/tunlink.git'), false);
    assert.equal(isOfficialRepoUrl('https://github.com/tungstalker/tunlink-fork.git'), false);

    assert.equal(compareSemver('5.7.0', '5.7.0'), 0);
    assert.equal(compareSemver('5.7.0', '5.6.9'), 1);
    assert.equal(compareSemver('5.6.9', '5.7.0'), -1);
  });

  it('passes only official + latest + clean builds, and blocks outdated, forked, tampered, or offline builds', async () => {
    const codeDir = makeCleanCodeDir('5.7.0');
    const digestRes = computeCodeIntegrityDigest(codeDir);
    assert.equal(digestRes.fileCount, 3);
    assert.equal(digestRes.digest.length, 64);

    // Verified official latest clean
    const vOk = await makeMockVerifier({ rootDir: codeDir }).verify({ force: true });
    assert.equal(vOk.eligible, true);
    assert.equal(vOk.status, 'verified');

    // Outdated version
    const vOld = await makeMockVerifier({ rootDir: codeDir, currentVersion: '5.6.10', latestOfficialVersion: '5.7.0' }).verify({ force: true });
    assert.equal(vOld.eligible, false);
    assert.equal(vOld.status, 'outdated');

    // Behind official commit
    const vBehind = await makeMockVerifier({
      rootDir: codeDir,
      currentCommit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      latestOfficialCommit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      behindCount: 2
    }).verify({ force: true });
    assert.equal(vBehind.eligible, false);
    assert.equal(vBehind.status, 'outdated');

    // Unofficial fork repo
    const vFork = await makeMockVerifier({
      rootDir: codeDir,
      remoteUrl: 'https://github.com/eviluser/tunlink-hacked.git'
    }).verify({ force: true });
    assert.equal(vFork.eligible, false);
    assert.equal(vFork.status, 'unofficial');

    // Tampered dirty source files
    const vDirty = await makeMockVerifier({
      rootDir: codeDir,
      dirtyOutput: ' M src/alliance-blockchain.mjs'
    }).verify({ force: true });
    assert.equal(vDirty.eligible, false);
    assert.equal(vDirty.status, 'tampered');

    // Offline unverified
    const vOff = await makeMockVerifier({ rootDir: codeDir, networkFail: true }).verify({ force: true });
    assert.equal(vOff.eligible, false);
    assert.equal(vOff.status, 'offline-unverified');
  });

  it('signs and verifies peer attestation envelopes and rejects tampered/outdated envelopes', async () => {
    const codeDir = makeCleanCodeDir('5.7.0');
    const verifier = makeMockVerifier({ rootDir: codeDir });
    const verification = await verifier.verify({ force: true });
    const wallet = generateWallet('att-hw-1');

    const env = verifier.createSignedAttestation(wallet, verification);
    assert.equal(verifier.verifyPeerAttestation(env, { minVersion: '5.7.0' }).ok, true);
    assert.equal(verifier.verifyPeerAttestation(env, { minVersion: '5.8.0' }).ok, false);
    assert.equal(verifier.verifyPeerAttestation({ ...env, appVersion: '9.9.9' }, { minVersion: '5.7.0' }).ok, false);
  });
});

describe('3. Resource Sharing Policy & Paid CLI/API Cutoff Enforcement', () => {
  it('blocks ALL paid CLIs, paid APIs, shell & file access by default (Local AI only 0-cost)', async () => {
    const dataDir = makeTempDir('pol-data-');
    const codeDir = makeCleanCodeDir('5.7.0');
    const mgr = new SwarmAllianceManager({
      dataDir,
      rootDir: codeDir,
      hardwareSeed: 'pol-hw-1',
      difficulty: 2,
      grantDifficulty: 2,
      attestationVerifier: makeMockVerifier({ rootDir: codeDir })
    });
    await mgr.join();

    assert.equal(mgr.state.policy.blockAllPaidResources, true);
    assert.equal(mgr.state.policy.allowPaidApis, false);
    assert.equal(mgr.state.policy.allowPaidClis, false);
    assert.equal(mgr.state.policy.allowShellExecution, false);
    assert.equal(mgr.state.policy.allowFileAccess, false);

    const localResources = {
      localModels: [
        { name: 'qwen3.6', nodeId: 'n1', nodeName: 'PC' },
        { name: 'private-secret-model', nodeId: 'n1', nodeName: 'PC' }
      ],
      cliEngines: [{ id: 'claude', available: true, paid: true }, { id: 'gemini', available: true, paid: true }],
      apiProviders: [{ id: 'api-openai', name: 'OpenAI', paid: true, enabled: true }]
    };

    // Local AI allowed
    const okLocal = mgr.evaluateIncomingResourcePolicy({ engineType: 'local-ai', modelName: 'qwen3.6', localResources });
    assert.equal(okLocal.allowed, true);
    assert.equal(okLocal.resolvedModel, 'qwen3.6');

    // Paid APIs & Paid CLIs HARD BLOCKED
    assert.equal(mgr.evaluateIncomingResourcePolicy({ engineType: 'external-api', providerId: 'api-openai', localResources }).code, 'PAID_RESOURCES_BLOCKED');
    for (const cli of ['claude', 'codex', 'gemini', 'agy', 'opencode']) {
      const r = mgr.evaluateIncomingResourcePolicy({ engineType: cli, localResources });
      assert.equal(r.allowed, false);
      assert.equal(r.code, 'PAID_RESOURCES_BLOCKED');
    }

    // Shell / File / Computer-Control ALWAYS HARD BLOCKED
    for (const bad of ['shell', 'file', 'terminal', 'computer-control', 'android-agent']) {
      const r = mgr.evaluateIncomingResourcePolicy({ engineType: bad, localResources });
      assert.equal(r.allowed, false);
      assert.equal(r.code, 'SECURITY_SANDBOX_BLOCKED');
    }

    // Model exclusion + GPU thermal + owner busy guards
    await mgr.updatePolicy({ excludedLocalModels: ['private-secret-model'], pauseWhenGpuTempAboveC: 80, pauseWhenLocalBusy: true });
    assert.equal(mgr.evaluateIncomingResourcePolicy({ engineType: 'local-ai', modelName: 'private-secret-model', localResources }).code, 'MODEL_NOT_ALLOWED');
    assert.equal(mgr.evaluateIncomingResourcePolicy({ engineType: 'local-ai', modelName: 'qwen3.6', localResources, gpuTempC: 85 }).code, 'GPU_THERMAL_GUARD');
    assert.equal(mgr.evaluateIncomingResourcePolicy({ engineType: 'local-ai', modelName: 'qwen3.6', localResources, localBusy: true }).code, 'OWNER_LOCAL_BUSY');

    // User explicitly unlocks paid CLIs ONLY for 'gemini' — shell & file STILL hard-locked false!
    await mgr.updatePolicy({
      blockAllPaidResources: false,
      allowPaidClis: true,
      allowedCliEngines: ['gemini'],
      allowPaidApis: false,
      allowShellExecution: true, // MUST be sanitized back to false!
      allowFileAccess: true // MUST be sanitized back to false!
    });
    assert.equal(mgr.state.policy.allowShellExecution, false);
    assert.equal(mgr.state.policy.allowFileAccess, false);
    assert.equal(mgr.evaluateIncomingResourcePolicy({ engineType: 'gemini', localResources }).allowed, true);
    assert.equal(mgr.evaluateIncomingResourcePolicy({ engineType: 'claude', localResources }).code, 'CLI_ENGINE_NOT_ALLOWED');
    assert.equal(mgr.evaluateIncomingResourcePolicy({ engineType: 'external-api', localResources }).code, 'PAID_API_DISABLED');
    assert.equal(mgr.evaluateIncomingResourcePolicy({ engineType: 'shell', localResources }).code, 'SECURITY_SANDBOX_BLOCKED');
  });
});

describe('4. End-to-End Multi-Node Live HTTP Swarm Alliance Federation & Secret Guard', () => {
  it('runs real P2P handshake, gossip, local-AI compute dispatch, dual-signed blockchain settlement, swarm fan-out, and blocks outdated/tampered peers', async () => {
    const cleanCodeDir = makeCleanCodeDir('5.7.0');
    const tamperedCodeDir = makeCleanCodeDir('5.7.0', '// sneaky modification\n');

    let urlA = '';
    let urlB = '';
    let urlC = '';

    const makeNode = ({ id, name, model, getUrl, verifier }) =>
      new SwarmAllianceManager({
        dataDir: makeTempDir(`p2p-${id}-`),
        rootDir: verifier.rootDir,
        getConfig: () => ({ nodeId: id, nodeName: name }),
        getAppVersion: () => verifier._readLocalPackageVersion(),
        getPublicUrl: getUrl,
        hardwareSeed: `hw-${id}`,
        difficulty: 2,
        grantDifficulty: 2,
        attestationVerifier: verifier,
        getLinkedNodes: async () => [
          {
            nodeId: id,
            nodeName: name,
            isSelf: true,
            online: true,
            gpu: { name: 'RTX 3080', vramGb: 12 },
            ollama: { available: true, models: [{ name: model, size: 4 * 1024 ** 3 }] },
            agents: { claude: { id: 'claude', name: 'Claude', available: true } }
          }
        ],
        callLocalOllama: async ({ model: reqModel, messages }) => ({
          content: `[${name}/${reqModel}] Solved: ${messages[messages.length - 1].content.slice(0, 60)}`,
          promptTokens: 120,
          completionTokens: 240,
          model: reqModel
        })
      });

    const nodeA = makeNode({ id: 'node-a', name: 'Alpha-PC', model: 'qwen3.6', getUrl: () => urlA, verifier: makeMockVerifier({ rootDir: cleanCodeDir }) });
    const nodeB = makeNode({ id: 'node-b', name: 'Beta-GPU', model: 'qwen3.6', getUrl: () => urlB, verifier: makeMockVerifier({ rootDir: cleanCodeDir }) });
    const nodeC = makeNode({ id: 'node-c', name: 'Gamma-Rig', model: 'llama3.3', getUrl: () => urlC, verifier: makeMockVerifier({ rootDir: cleanCodeDir }) });
    const nodeOutdated = makeNode({
      id: 'node-old',
      name: 'Old-Node',
      model: 'qwen3.6',
      getUrl: () => '',
      verifier: makeMockVerifier({ rootDir: cleanCodeDir, currentVersion: '5.6.0', latestOfficialVersion: '5.7.0' })
    });
    const nodeModified = makeNode({
      id: 'node-mod',
      name: 'Modified-Node',
      model: 'qwen3.6',
      getUrl: () => '',
      verifier: makeMockVerifier({ rootDir: tamperedCodeDir, currentVersion: '5.7.0', latestOfficialVersion: '5.7.0' })
    });

    const srvA = await startAlliancePeerServer(nodeA);
    const srvB = await startAlliancePeerServer(nodeB);
    const srvC = await startAlliancePeerServer(nodeC);
    urlA = srvA.url;
    urlB = srvB.url;
    urlC = srvC.url;

    // 1. Official latest nodes join and claim 10M free TLT each
    const jA = await nodeA.join();
    const jB = await nodeB.join();
    const jC = await nodeC.join();
    assert.equal(jA.ok, true);
    assert.equal(jB.ok, true);
    assert.equal(jC.ok, true);
    assert.equal(nodeA.blockchain.getAccountState().balance, WELCOME_GRANT_TOKENS);

    // 2. Outdated node is BLOCKED from joining
    const jOld = await nodeOutdated.join();
    assert.equal(jOld.ok, false);
    assert.equal(jOld.code, 'OFFICIAL_LATEST_REQUIRED');

    // 3. Modified code node (different SHA-256 digest claiming v5.7.0) is REJECTED during handshake with Beta!
    await nodeModified.join();
    const modAdd = await nodeModified.addPeerByUrl(urlB);
    assert.equal(modAdd.ok, false);
    assert.equal(modAdd.code, 'CODE_DIGEST_MISMATCH');

    // 4. Beta connects to Gamma, then Alpha connects to Beta -> Alpha discovers Gamma via Gossip!
    const linkBC = await nodeB.addPeerByUrl(urlC);
    assert.equal(linkBC.ok, true);
    const linkAB = await nodeA.addPeerByUrl(urlB);
    assert.equal(linkAB.ok, true);
    assert.equal(Object.keys(nodeA.state.peers).length, 2, 'Alpha should discover both Beta and Gamma via gossip');

    // 5. Alpha tries requesting paid 'claude' CLI on Beta (which has Local-AI-only cutoff ON) -> BLOCKED!
    const blockedPaid = await nodeA.dispatchJob({
      prompt: 'Use paid claude please',
      engineType: 'claude',
      mode: 'single',
      targetPeerAddress: nodeB.blockchain.wallet.walletAddress,
      maxTokenBudget: 2000
    });
    assert.equal(blockedPaid.ok, false);
    assert.equal(blockedPaid.code, 'PAID_RESOURCES_BLOCKED');

    // 6. Alpha dispatches a Local AI task to Beta -> executed, dual-signed, settled on Blockchain!
    const expectedCost = calculateComputeCost({ promptTokens: 120, completionTokens: 240, engineType: 'local-ai', modelName: 'qwen3.6' });
    const jobRes = await nodeA.dispatchJob({
      prompt: 'Analyze distributed consensus in Node.js',
      engineType: 'local-ai',
      preferredModel: 'qwen3.6',
      mode: 'single',
      targetPeerAddress: nodeB.blockchain.wallet.walletAddress,
      maxTokenBudget: 4000
    });
    assert.equal(jobRes.ok, true, jobRes.error);
    assert.equal(jobRes.job.billedTokens, expectedCost);
    assert.ok(jobRes.job.output.includes('Beta-GPU/qwen3.6'));

    assert.equal(nodeA.blockchain.getAccountState().balance, WELCOME_GRANT_TOKENS - expectedCost);
    assert.equal(nodeA.blockchain.getAccountState().spentTotal, expectedCost);
    assert.equal(nodeB.blockchain.getAccountState().balance, WELCOME_GRANT_TOKENS + expectedCost);
    assert.equal(nodeB.blockchain.getAccountState().earnedTotal, expectedCost);
    assert.equal(nodeA.blockchain.verifyIntegrity().ok, true);
    assert.equal(nodeB.blockchain.verifyIntegrity().ok, true);

    // 7. Alpha dispatches multi-peer Swarm fan-out across Beta AND Gamma in parallel!
    const swarmRes = await nodeA.dispatchJob({
      prompt: 'Design a resilient peer-to-peer architecture',
      mode: 'swarm',
      swarmPeersCount: 2,
      maxTokenBudget: 6000
    });
    assert.equal(swarmRes.ok, true, swarmRes.error);
    assert.equal(swarmRes.job.peerCount, 2);
    assert.ok(swarmRes.job.output.includes('Beta-GPU'));
    assert.ok(swarmRes.job.output.includes('Gamma-Rig'));
    assert.ok(nodeC.blockchain.getAccountState().earnedTotal >= MIN_JOB_TOKENS);

    // 8. Secret-guard protection verified for all Alliance sensitive data files
    assert.equal(checkPathAllowed('data/swarm-alliance.wallet.json').allowed, false);
    assert.equal(checkPathAllowed('swarm-alliance.wallet.json').allowed, false);
    assert.equal(checkPathAllowed('swarm-alliance.chain.json').allowed, false);
    assert.equal(checkPathAllowed('swarm-alliance.state.json').allowed, false);
    assert.equal(checkPathAllowed('src/alliance.mjs').allowed, true);
  });
});

describe('5. Private Friend Alliance Groups (0 Token + Send/Receive Log + Leave) & Project Security Opt-in', () => {
  it('sanitizes outbound prompts to redact API keys, DB credentials, passwords, and local paths', () => {
    const fakeOpenAi = ['sk', 'proj', 'ABCDEF1234567890abcdef1234567890'].join('-');
    const fakeGh = ['ghp', '1234567890abcdef1234567890abcdef1234'].join('_');
    const raw = [
      `Fix login bug in D:\\SecretProj\\src\\auth.js`,
      `Home path C:\\Users\\Alice\\Desktop\\notes.txt`,
      `OPENAI_API_KEY=${fakeOpenAi}`,
      `GITHUB_TOKEN=${fakeGh}`,
      `DATABASE_URL=postgres://admin:SuperSecret99@db.internal:5432/prod`,
      `Authorization: Bearer my-super-secret-bearer-token-value`
    ].join('\n');

    const res = sanitizeTextForAlliance(raw, { projectPath: 'D:\\SecretProj' });
    assert.ok(res.redactedCount >= 6, `Expected >=6 redactions, got ${res.redactedCount}`);
    assert.equal(res.sanitizedText.includes(fakeOpenAi), false);
    assert.equal(res.sanitizedText.includes(fakeGh), false);
    assert.equal(res.sanitizedText.includes('SuperSecret99'), false);
    assert.equal(res.sanitizedText.includes('Alice'), false);
    assert.equal(res.sanitizedText.includes('D:\\SecretProj'), false);
    assert.ok(res.sanitizedText.includes('[PROJECT_ROOT]'));
    assert.ok(res.sanitizedText.includes('[USER_HOME]'));
  });

  it('supports Private Friend Groups with 0 Token billing, Send/Receive logs, Member Block, 1-Click Leave, and Per-Project Opt-in Security Gate', async () => {
    const cleanCodeDir = makeCleanCodeDir('5.8.0');
    let urlOwner = '';
    let urlFriend = '';
    const promptsReceivedByFriend = [];

    const makeFriendNode = ({ id, name, getUrl, onPrompt }) =>
      new SwarmAllianceManager({
        dataDir: makeTempDir(`grp-${id}-`),
        rootDir: cleanCodeDir,
        getConfig: () => ({ nodeId: id, nodeName: name }),
        getAppVersion: () => '5.8.0',
        getPublicUrl: getUrl,
        hardwareSeed: `hw-grp-${id}`,
        difficulty: 2,
        grantDifficulty: 2,
        attestationVerifier: makeMockVerifier({ rootDir: cleanCodeDir, currentVersion: '5.8.0', latestOfficialVersion: '5.8.0' }),
        getLinkedNodes: async () => [
          {
            nodeId: id,
            nodeName: name,
            isSelf: true,
            online: true,
            gpu: { name: 'RTX 4080', vramGb: 16 },
            ollama: { available: true, models: [{ name: 'qwen3.6', size: 4 * 1024 ** 3 }] },
            agents: { claude: { id: 'claude', name: 'Claude', available: true } }
          }
        ],
        callLocalOllama: async ({ model, messages }) => {
          const userMsg = messages[messages.length - 1].content;
          if (onPrompt) onPrompt(userMsg);
          return {
            content: `[Friend:${name}/${model}] Helped cleanly!`,
            promptTokens: 80,
            completionTokens: 160,
            model
          };
        }
      });

    // Neither node joins the Public Global Alliance — ZERO tokens in wallet!
    const owner = makeFriendNode({ id: 'owner-1', name: 'Tung-PC', getUrl: () => urlOwner });
    const friend = makeFriendNode({
      id: 'friend-1',
      name: 'Minh-RTX',
      getUrl: () => urlFriend,
      onPrompt: (txt) => promptsReceivedByFriend.push(txt)
    });

    const srvOwner = await startAlliancePeerServer(owner);
    const srvFriend = await startAlliancePeerServer(friend);
    urlOwner = srvOwner.url;
    urlFriend = srvFriend.url;

    // 1. Owner creates Private Friend Group & generates tla-group:// invite code
    const created = owner.createPrivateGroup({
      name: 'Nhóm Bạn Dev Thân',
      description: 'Xài chung RTX miễn phí 0 Token'
    });
    assert.equal(created.ok, true);
    assert.ok(created.inviteCode.startsWith('tla-group://'));
    const decoded = decodeGroupInviteCode(created.inviteCode);
    assert.equal(decoded.groupId, created.group.groupId);

    // 2. Friend joins via invite code (mutual HMAC-SHA256 + Ed25519 handshake!)
    const joined = await friend.joinPrivateGroup({ inviteCode: created.inviteCode });
    assert.equal(joined.ok, true);
    assert.equal(joined.group.onlineMembers, 1);
    assert.equal(Object.keys(owner.state.privateGroups[created.group.groupId].members).length, 1);

    // 3. Attacker with wrong inviteSecret is REJECTED (403 INVALID_GROUP_PROOF)
    const fakeInvite = encodeGroupInviteCode({
      groupId: created.group.groupId,
      name: 'Fake',
      inviteSecret: 'deadbeef'.repeat(8),
      seedUrl: urlOwner
    });
    const attacker = makeFriendNode({ id: 'evil-1', name: 'Attacker', getUrl: () => '' });
    const badJoin = await attacker.joinPrivateGroup({ inviteCode: fakeInvite });
    assert.ok(badJoin.syncWarning, 'Attacker with wrong group secret must be rejected during handshake');

    // 4. Paid CLI cutoff STILL enforced inside Private Friend Group!
    const paidBlocked = await owner.dispatchJob({
      prompt: 'Run paid claude',
      engineType: 'claude',
      groupId: created.group.groupId
    });
    assert.equal(paidBlocked.ok, false);
    assert.equal(paidBlocked.code, 'PAID_RESOURCES_BLOCKED');

    // 5. Per-Project Security Gate: Project defaults to OFF -> BLOCKED until user explicitly ticks checkbox!
    const wsKey = 'owner-1:proj-banking';
    const blockedBeforeTick = await owner.requestProjectAssistance({
      workspaceKey: wsKey,
      projectName: 'Banking App',
      prompt: 'Optimize SQL query'
    });
    assert.equal(blockedBeforeTick.ok, false);
    assert.equal(blockedBeforeTick.code, 'PROJECT_ALLIANCE_DISABLED');

    // 6. User ticks ON for project (scope: private-only) and sends prompt containing secret ->
    //    Routed to Friend Group at 0 Token, secret is REDACTED before leaving owner's PC!
    const savedPref = owner.setProjectAlliancePolicy(wsKey, { enabled: true, scope: 'private-only' });
    assert.equal(savedPref.ok, true);

    const secretApiKey = ['sk', 'live', '99998888777766665555444433332222'].join('-');
    const helpRes = await owner.requestProjectAssistance({
      workspaceKey: wsKey,
      projectName: 'Banking App',
      projectPath: 'D:\\PrivateBankApp',
      prompt: `Review D:\\PrivateBankApp\\db.js with API_KEY=${secretApiKey} and fix N+1 query`
    });
    assert.equal(helpRes.ok, true, helpRes.error);
    assert.equal(helpRes.billingMode, 'group-free');
    assert.equal(helpRes.billedTokens, 0);
    assert.ok(helpRes.redactedCount >= 2);
    // Verify Friend NEVER received the plaintext API key or local path!
    assert.equal(promptsReceivedByFriend.length, 1);
    assert.equal(promptsReceivedByFriend[0].includes(secretApiKey), false);
    assert.equal(promptsReceivedByFriend[0].includes('D:\\PrivateBankApp'), false);
    // Verify Blockchain balance remained 0 (zero tokens charged or minted!)
    assert.equal(owner.blockchain.getAccountState().balance, 0);
    assert.equal(friend.blockchain.getAccountState().balance, 0);

    // 7. Verify transparent Send/Receive Fair-Use Logs recorded on BOTH owner & friend!
    const ownerGroupView = owner.getPrivateGroupsList().find((g) => g.groupId === created.group.groupId);
    const friendGroupView = friend.getPrivateGroupsList().find((g) => g.groupId === created.group.groupId);
    assert.equal(ownerGroupView.totals.sentJobs, 1);
    assert.ok(ownerGroupView.totals.sentTokens > 0);
    assert.equal(ownerGroupView.logs[0].direction, 'sent');
    assert.equal(ownerGroupView.logs[0].billedTokens, 0);
    assert.equal(friendGroupView.totals.receivedJobs, 1);
    assert.ok(friendGroupView.totals.receivedTokens > 0);
    assert.equal(friendGroupView.logs[0].direction, 'received');

    // 8. Friend sees log and clicks "Leave Group" -> immediately blocks further requests, preserves logs!
    const leftRes = friend.leavePrivateGroup({ groupId: created.group.groupId });
    assert.equal(leftRes.ok, true);
    assert.equal(leftRes.group.active, false);
    assert.equal(leftRes.group.logs.length, 1, 'Send/Receive log must be preserved after leaving');

    const afterLeave = await owner.dispatchJob({
      prompt: 'One more free job please',
      groupId: created.group.groupId
    });
    assert.equal(afterLeave.ok, false);
    assert.equal(afterLeave.code, 'GROUP_LEFT');
  });
});

describe('6. Global Default Alliance Settings (ON/OFF + Designated Group Inheritance & Override)', () => {
  it('inherits global ON/OFF & designated group for new projects, respects per-project override, and supports reset/apply-all', async () => {
    const cleanCodeDir = makeCleanCodeDir('5.8.1');
    let urlOwner = '';
    let urlFriend = '';

    const makeNode = ({ id, name, getUrl }) =>
      new SwarmAllianceManager({
        dataDir: makeTempDir(`def-${id}-`),
        rootDir: cleanCodeDir,
        getConfig: () => ({ nodeId: id, nodeName: name }),
        getAppVersion: () => '5.8.1',
        getPublicUrl: getUrl,
        hardwareSeed: `hw-def-${id}`,
        difficulty: 2,
        grantDifficulty: 2,
        attestationVerifier: makeMockVerifier({ rootDir: cleanCodeDir, currentVersion: '5.8.1', latestOfficialVersion: '5.8.1' }),
        getLinkedNodes: async () => [
          {
            nodeId: id,
            nodeName: name,
            isSelf: true,
            online: true,
            gpu: { name: 'RTX 4090', vramGb: 24 },
            ollama: { available: true, models: [{ name: 'qwen3.6', size: 4 * 1024 ** 3 }] }
          }
        ],
        callLocalOllama: async ({ model }) => ({
          content: `[DefaultGroup:${name}] Solved via designated group!`,
          promptTokens: 40,
          completionTokens: 80,
          model
        })
      });

    const owner = makeNode({ id: 'def-owner', name: 'Owner-PC', getUrl: () => urlOwner });
    const friend = makeNode({ id: 'def-friend', name: 'Bestie-GPU', getUrl: () => urlFriend });
    const srvOwner = await startAlliancePeerServer(owner);
    const srvFriend = await startAlliancePeerServer(friend);
    urlOwner = srvOwner.url;
    urlFriend = srvFriend.url;

    const grp = owner.createPrivateGroup({ name: 'Nhóm Chỉ Định Mặc Định' });
    assert.equal(grp.ok, true);
    await friend.joinPrivateGroup({ inviteCode: grp.inviteCode });

    // 1. Default initially OFF
    assert.equal(owner.getDefaultChatAlliance().defaultEnabled, false);
    assert.equal(owner.getProjectAlliancePolicy('def-owner:brand-new').enabled, false);
    assert.equal(owner.getProjectAlliancePolicy('def-owner:brand-new').inheritedFromDefault, true);

    // 2. User turns Global Default ON with specific designated Private Group!
    const setRes = owner.setDefaultChatAlliance({
      defaultEnabled: true,
      defaultScope: 'group',
      defaultGroupId: grp.group.groupId,
      defaultMaxTokenBudget: 6000
    });
    assert.equal(setRes.ok, true);
    assert.equal(setRes.defaultChatAlliance.defaultEnabled, true);
    assert.equal(setRes.defaultChatAlliance.defaultGroupId, grp.group.groupId);

    // 3. Brand-new project automatically inherits default ON + designated group!
    const newProjPol = owner.getProjectAlliancePolicy('def-owner:brand-new');
    assert.equal(newProjPol.enabled, true);
    assert.equal(newProjPol.scope, 'group');
    assert.equal(newProjPol.groupId, grp.group.groupId);
    assert.equal(newProjPol.inheritedFromDefault, true);

    const helpRes = await owner.requestProjectAssistance({
      workspaceKey: 'def-owner:brand-new',
      projectName: 'Brand New App',
      prompt: 'Suggest unit test structure'
    });
    assert.equal(helpRes.ok, true, helpRes.error);
    assert.equal(helpRes.groupId, grp.group.groupId);
    assert.equal(helpRes.billedTokens, 0);

    // 4. Sensitive project explicitly overrides to OFF -> stays HARD BLOCKED despite global default ON!
    owner.setProjectAlliancePolicy('def-owner:top-secret', { enabled: false });
    assert.equal(owner.getProjectAlliancePolicy('def-owner:top-secret').inheritedFromDefault, false);
    const blocked = await owner.requestProjectAssistance({
      workspaceKey: 'def-owner:top-secret',
      projectName: 'Top Secret',
      prompt: 'Do not send outside'
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'PROJECT_ALLIANCE_DISABLED');

    // 5. Resetting that project restores inheritance from global default!
    const resetRes = owner.resetProjectAlliancePolicy('def-owner:top-secret');
    assert.equal(resetRes.ok, true);
    assert.equal(resetRes.policy.inheritedFromDefault, true);
    assert.equal(resetRes.policy.enabled, true);

    // 6. Setting global default OFF with applyToAllExistingProjects clears all overrides!
    owner.setProjectAlliancePolicy('def-owner:custom-1', { enabled: true });
    const applyAllRes = owner.setDefaultChatAlliance({ defaultEnabled: false }, { applyToAllExistingProjects: true });
    assert.equal(applyAllRes.ok, true);
    assert.equal(applyAllRes.clearedOverridesCount, 1);
    assert.equal(owner.getProjectAlliancePolicy('def-owner:custom-1').enabled, false);
    assert.equal(owner.getProjectAlliancePolicy('def-owner:custom-1').inheritedFromDefault, true);
  });
});

describe('7. Bilingual Vietnamese / English i18n Engine (public/i18n.js)', () => {
  it('translates core Dashboard, Swarm Alliance, Private Groups & dynamic Chat AI phrases cleanly between VI and EN', async () => {
    const vm = await import('node:vm');
    const code = fs.readFileSync(path.resolve('public/i18n.js'), 'utf8');
    const storage = new Map();
    const sandbox = {
      window: {
        location: { search: '?lang=en' },
        requestAnimationFrame: (fn) => fn(),
        dispatchEvent: () => {}
      },
      document: {
        readyState: 'complete',
        documentElement: { lang: 'vi', dataset: {} },
        title: 'TunLink — Không gian Đa Máy & AI Swarm',
        body: null,
        addEventListener: () => {},
        querySelectorAll: () => []
      },
      navigator: { language: 'vi-VN' },
      localStorage: {
        getItem: (k) => storage.get(k) || null,
        setItem: (k, v) => storage.set(k, String(v))
      },
      URLSearchParams,
      CustomEvent: class CustomEvent { constructor(name, opts) { this.name = name; this.detail = opts?.detail; } }
    };
    vm.runInNewContext(code, sandbox);

    const i18n = sandbox.window.TunLinkI18n;
    assert.ok(i18n, 'window.TunLinkI18n must be exposed');
    assert.equal(i18n.getLang(), 'en');
    assert.equal(i18n.translateString('Liên minh Swarm'), 'Swarm Alliance');
    assert.equal(i18n.translateString('🚀 Tham gia Liên minh Swarm'), '🚀 Join Swarm Alliance');
    assert.equal(i18n.translateString('🚪 Rời nhóm'), '🚪 Leave Group');
    assert.equal(
      i18n.translateString('Cho phép nhờ Liên minh hỗ trợ dự án "MyApp" (theo mặc định)'),
      'Allow Alliance help for project "MyApp" (default)'
    );
    assert.equal(
      i18n.translateString('👥 Nhóm chỉ định: DevTeam (0 Token • 3 online)'),
      '👥 Designated Group: DevTeam (0 Tokens • 3 online)'
    );

    // Switching back to VI returns original Vietnamese verbatim
    i18n.setLang('vi');
    assert.equal(i18n.getLang(), 'vi');
    assert.equal(i18n.translateString('Liên minh Swarm'), 'Liên minh Swarm');
  });
});
