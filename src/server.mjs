import { handleGpuFanRequest, initGpuFanOnStartup, stopGpuFanLoop } from './gpu-fan.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
const execFileAsync = promisify(execFile);
import {
  ROOT_DIR,
  DATA_DIR,
  HISTORY_PATH,
  FILES_LOG_PATH,
  loadConfig,
  saveConfig,
  loadHistory,
  saveHistory,
  loadFilesLog,
  saveFilesLog,
  generatePairPassword,
  formatNumericPairCode,
  generateMobilePin,
  normalizeEndpointUrl,
  isPrivateLanUrl,
  sanitizeLocalAiConfig,
  normalizeLocalEngineToggles,
  getOsUsername
} from './config.mjs';
import { getSystemProfile, getPrimaryLanIp, getPhysicalMacInfo, invalidateSystemProfileCache, detectGpu } from './system.mjs';
import { getPouwSystem, localKeystorePassphrase } from '../ledger/index.mjs';
import { handlePouwApi } from '../ledger/pouw-api.mjs';
import { MeshDiscovery } from './discovery.mjs';
import {
  PairingManager,
  verifyPassword,
  verifySecret,
  deriveSharedSecret,
  deriveSharedSecretLegacy,
  computeNonceProof,
  normalizeIp,
  getClientIp
} from './pairing.mjs';
import { executeTaskLocally } from './executor.mjs';
import { CHAT_MEDIA_MIME_EXT, inferChatMediaMime, normalizeLocalMediaPath } from './chat-media-utils.mjs';
import { ChatMediaVault, sanitizeChatAttachmentId } from './chat-media-vault.mjs';
import {
  saveIncomingStream,
  listInboxFiles,
  resolveDownloadableFile,
  deleteInboxFile,
  sanitizeFileName
} from './files.mjs';
import {
  listDirectory,
  readExplorerTextFile,
  writeExplorerTextFile,
  createExplorerDir,
  renameExplorerEntry,
  deleteExplorerEntry,
  saveStreamToDirectory,
  resolveAbsoluteFile
} from './explorer.mjs';
import { runTerminalCommand } from './terminal.mjs';
import { BridgeManager } from './bridge.mjs';
import { AutoUpdater } from './updater.mjs';
import {
  getHostUpdateManifest,
  getHostUpdateBundlePath,
  getHostInstallersCatalog,
  syncHostInstallersFromGitHub,
  readUpdateTransaction,
  writeUpdateTransaction,
  readSystemIncident,
  recordSystemIncident,
  dismissSystemIncident
} from './update-mirror.mjs';
import {
  packDataDirectory,
  verifyAndUnpackDataArchive,
  createDataBackupFile,
  restoreDataBackupFile,
  mergeMigratedHostConfig
} from './host-migration.mjs';
import { AutoPushManager } from './auto-push.mjs';
import { AiPoolManager, GENERATED_IMAGES_DIR, saveGeneratedImageBuffer, extractTextFromMessageContent } from './ai-pool.mjs';
import { probeAndroidGeminiStatus, runAndroidGeminiWorker } from './android-gemini-worker.mjs';
import { CloudHubManager } from './cloud-hub.mjs';
import { LocalNasHost } from './nas-host.mjs';
import { EcosystemManager } from './ecosystem.mjs';
import { ChatBridgeManager } from './chat-bridge.mjs';
import { runComputerControlSequence, runAndroidAutonomousTask, selectBestLocalModelAcrossMesh } from './autonomous-router.mjs';
import {
  ANDROID_TOOL_DEFINITIONS,
  isAllowedMobileProxyPath,
  isAndroidNode,
  discoverSwarmAndroidDevices,
  resolveAndroidTarget,
  invokeAndroidDevice,
  executeAndroidTool,
  handleMcpJsonRpc
} from './android-testbed.mjs';
import { SelfEvolveManager } from './self-evolve.mjs';
import { DailyTaskManager } from './daily-tasks.mjs';
import { ModelCatalogManager } from './model-catalog.mjs';
import { MeshWatchdog } from './watchdog.mjs';
import { ActivityMatrix } from './activity-matrix.mjs';
import { WorkLogManager, WORKLOG_PATH, MAX_WORKLOG_ENTRIES, getFileSizeSafe } from './worklog.mjs';
import { LogAuditor } from './log-auditor.mjs';
import { TunnelManager, clearCloudflaredCache, setupCloudflareNamedDomain } from './tunnel.mjs';
import { getVoiceCapabilities, transcribeAudio, synthesizeSpeech, stopLocalVoiceWorker, VoiceEngineError } from './voice.mjs';
import { sendWakeOnLan, sendWakeOnLanMany, normalizeMac } from './wol.mjs';
import { WsEventHub } from './ws-events.mjs';
import { buildAiNodeManifest } from './ai-node-manifest.mjs';
import {
  SwarmCrdtLedger,
  calculateFairTaskPrice,
  decomposeMapReducePlan
} from './ledger.mjs';
import {
  powerManager,
  startPowerManager,
  stopPowerManager,
  getSystemPowerStatus,
  updateSystemPowerConfig
} from './power-manager.mjs';
import {
  getLiveTelemetry,
  getTopProcesses,
  killProcessById,
  executePowerAction,
  getClipboardText,
  setClipboardText,
  readOsClipboardMedia,
  openUrlOnMachine,
  captureScreenJpeg,
  sendRemoteInput,
  stopRemoteWorkers,
  MACHINE_SETTING_ACTIONS,
  getMachineSettingsStatus,
  executeMachineSettingAction,
  buildRemoteMachineSettingCommand,
  restorePowerGuardOnStartup,
  stopPowerGuard,
  getActiveDesktopWindow,
  listDesktopWindows,
  focusDesktopWindow
} from './control.mjs';
import {
  detectRustDesk,
  applyLocalRustDeskPassword,
  launchRustDeskConnect,
  installRustDeskOnThisMachine,
  detectCrossDesk,
  launchCrossDeskApp,
  installCrossDeskOnThisMachine,
  normalizeCrossDeskWebUrl,
  detectTailscale,
  controlTailscale,
  applyLocalRdpCredentials,
  launchRdpWithCredentials,
  buildRdpFileContent
} from './integrations.mjs';
import {
  detectAllAiClis,
  getEnhancedEnv,
  clearCliDetectCache,
  getOllamaDetails,
  switchOllamaModel,
  unloadOllamaModel,
  stopLocalOllama,
  startPullOllamaModel,
  getPullProgress,
  getPullProgressByModel,
  cancelPullOllamaModel,
  startLocalOllama,
  deleteOllamaModel,
  inspectLocalOllamaModelBlobs,
  resolveLocalBlobPath,
  checkOllamaBlobExists,
  pushStreamToOllamaBlob,
  createOllamaModelFromBlobs,
  getStrataDetails,
  getStrataLocalApiKey,
  startLocalStrata,
  stopLocalStrata,
  getBasaltDetails,
  DEFAULT_BASALT_URL,
  startLocalBasalt,
  stopLocalBasalt,
  updateLinuxBasaltServiceUnit,
  getMagnitudeDetails,
  DEFAULT_MAGNITUDE_URL,
  startLocalMagnitude,
  stopLocalMagnitude,
  updateLinuxMagnitudeServiceUnit,
  switchLocalAiRuntime,
  syncLocalEngineAutostart,
  setLocalEngineAutostart,
  updateLinuxStrataServiceUnit,
  applyOllamaRuntimeEnvToSystem,
  getEffectiveOllamaRuntimeSettings,
  classifyOllamaLoadFailure,
  noteModelLoadFailure,
  clearModelLoadFailure
} from './ai-models.mjs';
import { ModelLabManager, runLocalBenchmark, classifyModelLoadFailure } from './model-lab.mjs';
import {
  SwarmOrchestrator,
  buildAiRoster,
  getHostProjectTree,
  readHostProjectFiles,
  applyHostProjectPatches,
  verifyHostProject,
  getHostProjectFileDiff
} from './swarm.mjs';
import { runIsolatedWorkerSubtask, runCliAgent, coerceModelName } from './executor.mjs';
import { SwarmAllianceManager } from './alliance.mjs';
import { WebAuthManager, parseCookies, parseUserAgent, findTrustedLanPeer } from './auth.mjs';
import {
  syncNodeSlots,
  assignNodeSlot,
  parseSlotRoute,
  isAllowedGatewayApiPath,
  isAllowedPortalSlotApiPath,
  resolveClientSlotHint,
  proxyPeerSlotRequest
} from './slots.mjs';
import {
  ensureControlAclConfig,
  isPeerControlAllowed,
  checkRequestControlPermission,
  grantPeerControl,
  canGrantPeerControl,
  revokePeerControl,
  rotateControlPin,
  verifyControlPin,
  verifyControlPinAndGrant,
  syncSwarmKnownPeers,
  listControlPermissions,
  isControlProtectedPeerPath,
  isTrustedPortalOriginValue,
  isLocalOriginRestrictedPath
} from './control-acl.mjs';
import {
  ownSwarmId,
  ensureSwarmState,
  addMemberSwarm,
  tagPeerSwarm,
  getPeerSwarmIds,
  getActiveSwarmId,
  setActiveSwarm,
  isNodeInSwarm,
  getSwarmMemberIds,
  sharedSwarmIds,
  leaveSwarm,
  renameSwarm,
  listSwarmViews,
  autoSelectJoinedSwarmIfOwnEmpty
} from './swarm-membership.mjs';
import { AgentTunnelManager, DesktopOutboundTunnelClient } from './agent-tunnel.mjs';
import {
  normalizePlatform,
  getPlatformDisplayLabel,
  getEssentialSoftwareCatalog,
  detectMachineSoftwareStatus,
  installMachineSoftware,
  checkMachineSoftwareUpdates,
  updateMachineSoftware,
  getAutoLoginStatus,
  configureAutoLogin,
  configureSavedOsCredentials,
  getSwarmReadinessReport
} from './machine-setup.mjs';
import {
  getToolsStatus,
  streamToolInstall,
  loadToolsManifest,
  isToolInstalling
} from './tool-installer.mjs';
import {
  VM_TEMPLATES,
  detectHostVmCapabilities,
  listLocalVms,
  getLocalVmStatus,
  installLocalVmEngine,
  createLocalVm,
  controlLocalVm,
  execInLocalVm,
  connectLocalVmToTunLink
} from './vm-manager.mjs';
import { WorkflowEngine } from './workflow-engine.mjs';
import {
  ExternalApiManager,
  buildOpenAiError,
  buildIntegrationSnippets,
  normalizeExternalV1Path
} from './external-api.mjs';
import { createIntegrationHub } from '../hub/index.mjs';
import { CustomizationManager } from './customizations.mjs';
import { LocalAiSkillManager } from './local-ai-skills.mjs';
import { analyzeProjectDependencyMatrix } from './project-matrix.mjs';
import { FeedbackForumManager } from './feedback-forum.mjs';
import { readLatestOtpForAccount, runAccountConnectionTest } from './email-otp-reader.mjs';
import { AuthAssistManager } from './auth-assist.mjs';
import { BrowserAgentManager } from './browser-agent.mjs';
import { CliAutoPilotManager } from './cli-autopilot.mjs';
import { FreeLlmApiManager } from './freellmapi.mjs';
import { checkTextForSecrets } from './secret-guard.mjs';
import { saveOsCredentials } from './machine-credentials.mjs';
import {
  STUDIO_PRODUCTS,
  StudioCompanionManager,
  detectLocalStudioApps,
  buildStudioToolsCatalog,
  TUNLINK_MCP_TOOLS,
  handleTunLinkMcpRpc
} from './studio-products.mjs';
import { StudioModuleManager } from './studio-modules.mjs';
import { StudioStorageManager } from './studio-storage.mjs';
import { StudioChatManager, buildStudioSystemPrompt } from './studio-chat.mjs';
import { getGuideLibrary, syncGuideDocWithLibrary } from './guide-library.mjs';
import { HelpRequestManager, buildHelpVerifier } from './help-requests.mjs';
import { getMachineHardwareId, computePhysicalHostId, annotateMultiBootSiblings, recordCanonicalInstance, reconcileDuplicatePeerByHardware, normalizeMacList } from './machine-identity.mjs';
import {
  collectLocalAutoConfigSnapshot,
  generateLocalAutoConfigPlan,
  applyLocalAutoConfigPlan,
  LOCAL_AUTOCONFIG_PRESETS,
  redactSecretsForPlanning
} from './local-autoconfig.mjs';
import { ObsidianVaultManager } from './obsidian-vault.mjs';
import { detectProjectHarnessRecommendation } from './dev-worktree.mjs';
import { LearningSignalsManager } from './learning-signals.mjs';
import { BanditRouter } from './bandit-router.mjs';
import { LocalMemoryManager } from './local-memory.mjs';
import { DatasetBuilder } from './dataset-builder.mjs';
import { LoraTrainer } from './lora-trainer.mjs';
import { buildClusterDiagnostics } from './cluster-diagnostics.mjs';
import { createBootIdentityReader } from './boot-identity.mjs';
import { createDiskHealthReader } from './disk-watch.mjs';

let APP_VERSION = '5.25.5';
const SERVER_BOOT_ID = crypto.randomBytes(6).toString('hex');
const SERVER_STARTED_AT = new Date().toISOString();
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const pkgVer = String(pkg?.version || '').trim();
  if (/^\d+\.\d+\.\d+$/.test(pkgVer)) {
    const pa = pkgVer.split('.').map(Number);
    const pb = APP_VERSION.split('.').map(Number);
    if (pa[0] > pb[0] || (pa[0] === pb[0] && (pa[1] > pb[1] || (pa[1] === pb[1] && pa[2] > pb[2])))) {
      APP_VERSION = pkgVer;
    }
  }
} catch {}
// Snapshot the on-disk identity at boot so /api/health can warn when a checkout,
// rollback or manual edit under the running process changed the code on disk.
const readBootIdentity = createBootIdentityReader(ROOT_DIR, APP_VERSION);
// Warn (within 30 s) when /tmp or the checkout is running out of room. A forgotten
// tcpdump filled the hub's 5.6 GB /tmp on 2026-12-12 while health still said "ok".
const readDiskHealth = createDiskHealthReader({ rootDir: ROOT_DIR });
const PORT_CONFLICT_CODE = 76;
const INSTANCE_ALREADY_SERVING_CODE = 77;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const GUIDE_FILE_PATH = process.env.TUNLINK_GUIDE_PATH
  ? path.resolve(process.env.TUNLINK_GUIDE_PATH)
  : path.join(ROOT_DIR, 'docs', 'USER_GUIDE.md');
try {
  syncGuideDocWithLibrary(GUIDE_FILE_PATH, APP_VERSION);
} catch (err) {
  console.warn('[guide-library] startup sync skipped:', err?.message || err);
}
const MOBILE_DIST_DIR = process.env.TUNLINK_MOBILE_DIST_DIR
  ? path.resolve(process.env.TUNLINK_MOBILE_DIST_DIR)
  : path.join(ROOT_DIR, 'mobile', 'dist');
const MOBILE_APK_PATH = path.join(MOBILE_DIST_DIR, 'tunlink-agent.apk');
const MOBILE_VERSION_PATH = path.join(MOBILE_DIST_DIR, 'version.json');
const GITHUB_APK_RELEASE_URL = 'https://github.com/tungstalker/tunlink/releases/download/mobile-latest/tunlink-agent.apk';
const GITHUB_DESKTOP_RELEASE_BASE = 'https://github.com/tungstalker/tunlink/releases/download/desktop-latest';
const GITHUB_RELEASES_PAGE_URL = 'https://github.com/tungstalker/tunlink/releases';
let cachedMobileApkMeta = null;

function getMobileApkVersionMeta() {
  if (!fs.existsSync(MOBILE_APK_PATH)) {
    cachedMobileApkMeta = null;
    return { ok: true, apkAvailable: false, versionCode: 0, versionName: '', sha256: '', sizeBytes: 0, apkUrl: '/tunlink-agent.apk' };
  }
  const stat = fs.statSync(MOBILE_APK_PATH);
  let metaMtime = 0;
  if (fs.existsSync(MOBILE_VERSION_PATH)) {
    try { metaMtime = fs.statSync(MOBILE_VERSION_PATH).mtimeMs; } catch {}
  }
  if (cachedMobileApkMeta && cachedMobileApkMeta._mtime === stat.mtimeMs && cachedMobileApkMeta._metaMtime === metaMtime) {
    return cachedMobileApkMeta.data;
  }
  let vCode = 2;
  let vName = '0.2.0-rust';
  let sha256 = '';
  let builtAt = new Date(stat.mtimeMs).toISOString();
  if (fs.existsSync(MOBILE_VERSION_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(MOBILE_VERSION_PATH, 'utf8'));
      if (Number(parsed.versionCode) > 0) vCode = Number(parsed.versionCode);
      if (parsed.versionName) vName = String(parsed.versionName);
      if (parsed.sha256) sha256 = String(parsed.sha256);
      if (parsed.builtAt) builtAt = String(parsed.builtAt);
    } catch {}
  }
  if (!sha256) {
    sha256 = crypto.createHash('sha256').update(fs.readFileSync(MOBILE_APK_PATH)).digest('hex');
  }
  const data = {
    ok: true,
    apkAvailable: true,
    versionCode: vCode,
    versionName: vName,
    sha256,
    sizeBytes: stat.size,
    builtAt,
    apkUrl: '/tunlink-agent.apk'
  };
  cachedMobileApkMeta = { _mtime: stat.mtimeMs, _metaMtime: metaMtime, data };
  return data;
}

let cachedSwarmApkFallback = { checkedAt: 0, result: null };
let mobileApkSyncPromise = null;

function syncMobileApkFromPeer(peerResolved, peerMeta = {}) {
  if (process.env.TUNLINK_DISABLE_APK_SYNC === '1') {
    return Promise.resolve({ ok: false, skipped: true });
  }
  if (!peerResolved || peerResolved.isSelf) {
    return Promise.resolve({ ok: false, reason: 'invalid-peer' });
  }
  if (mobileApkSyncPromise) {
    return mobileApkSyncPromise;
  }
  mobileApkSyncPromise = (async () => {
    const tmpApk = `${MOBILE_APK_PATH}.tmp.${process.pid}.${Date.now()}`;
    const tmpVer = `${MOBILE_VERSION_PATH}.tmp.${process.pid}.${Date.now()}`;
    try {
      const res = await peerFetch(peerResolved, '/api/mobile/apk', {
        method: 'GET',
        timeoutMs: 120000
      });
      if (!res || !res.ok) {
        return { ok: false, status: res?.status || 0 };
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 100 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
        return { ok: false, reason: 'invalid-apk-bytes' };
      }
      const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
      const expectedSha = String(peerMeta?.sha256 || '').trim().toLowerCase();
      if (/^[a-f0-9]{64}$/.test(expectedSha) && expectedSha !== actualSha) {
        return { ok: false, reason: 'sha256-mismatch' };
      }
      fs.mkdirSync(MOBILE_DIST_DIR, { recursive: true });
      fs.writeFileSync(tmpApk, buf);
      fs.renameSync(tmpApk, MOBILE_APK_PATH);

      const metaPayload = {
        versionCode: Number(peerMeta?.versionCode) || 20,
        versionName: String(peerMeta?.versionName || '0.4.0-rust'),
        sha256: actualSha,
        sizeBytes: buf.length,
        builtAt: String(peerMeta?.builtAt || new Date().toISOString()),
        syncedFrom: String(peerMeta?.relayedFrom || peerResolved?.node?.nodeName || peerResolved?.node?.nodeId || '')
      };
      fs.writeFileSync(tmpVer, JSON.stringify(metaPayload, null, 2), 'utf8');
      fs.renameSync(tmpVer, MOBILE_VERSION_PATH);

      cachedMobileApkMeta = null;
      cachedSwarmApkFallback = { checkedAt: 0, result: null };
      return { ok: true, sizeBytes: buf.length, sha256: actualSha };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    } finally {
      try { if (fs.existsSync(tmpApk)) fs.unlinkSync(tmpApk); } catch {}
      try { if (fs.existsSync(tmpVer)) fs.unlinkSync(tmpVer); } catch {}
      mobileApkSyncPromise = null;
    }
  })();
  return mobileApkSyncPromise;
}

async function syncSwarmMobileApkIfNewer() {
  if (process.env.TUNLINK_DISABLE_APK_SYNC === '1') return { ok: false, skipped: true };
  try {
    const localMeta = getMobileApkVersionMeta();
    const localCode = localMeta.apkAvailable ? (Number(localMeta.versionCode) || 0) : 0;
    const peers = discovery
      .getTrustedNodes()
      .filter((n) => n && n.online && n.platform !== 'android' && n.deviceType !== 'mobile');
    let best = null;
    for (const p of peers) {
      const resolved = findLinkedTarget(p.nodeId, null);
      if (!resolved || resolved.isSelf) continue;
      try {
        const res = await peerFetch(resolved, '/api/mobile/version', {
          method: 'GET',
          signal: AbortSignal.timeout(2500)
        });
        if (!res || !res.ok) continue;
        const peerMeta = await res.json().catch(() => null);
        if (!peerMeta?.apkAvailable) continue;
        const peerCode = Number(peerMeta.versionCode) || 0;
        if (!best || peerCode > best.code) {
          best = {
            code: peerCode,
            resolved,
            meta: { ...peerMeta, relayedFrom: p.nodeName || p.nodeId }
          };
        }
      } catch {}
    }
    if (!best) return { ok: false, reason: 'no-peer-apk' };
    if (!localMeta.apkAvailable || best.code > localCode) {
      return await syncMobileApkFromPeer(best.resolved, best.meta);
    }
    return { ok: true, upToDate: true, versionCode: localCode };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

async function resolveSwarmMobileApkMeta() {
  const localMeta = getMobileApkVersionMeta();
  if (localMeta.apkAvailable) {
    return { meta: localMeta, source: 'local', peerResolved: null };
  }
  const now = Date.now();
  const cacheTtl = cachedSwarmApkFallback.result?.source === 'peer' ? 30000 : 1500;
  if (cachedSwarmApkFallback.result && now - cachedSwarmApkFallback.checkedAt < cacheTtl) {
    return cachedSwarmApkFallback.result;
  }
  try {
    const peers = discovery
      .getTrustedNodes()
      .filter((n) => n && n.online && n.platform !== 'android' && n.deviceType !== 'mobile');
    for (const p of peers) {
      const resolved = findLinkedTarget(p.nodeId, null);
      if (!resolved || resolved.isSelf) continue;
      try {
        const res = await peerFetch(resolved, '/api/mobile/version', {
          method: 'GET',
          signal: AbortSignal.timeout(2500)
        });
        if (!res || !res.ok) continue;
        const peerMeta = await res.json().catch(() => null);
        if (peerMeta?.apkAvailable) {
          const out = {
            meta: {
              ...peerMeta,
              ok: true,
              apkAvailable: true,
              apkUrl: '/tunlink-agent.apk',
              relayedFrom: p.nodeName || p.nodeId
            },
            source: 'peer',
            peerResolved: resolved
          };
          cachedSwarmApkFallback = { checkedAt: now, result: out };
          syncMobileApkFromPeer(resolved, out.meta).catch(() => {});
          return out;
        }
      } catch {}
    }
  } catch {}
  const miss = { meta: localMeta, source: 'none', peerResolved: null };
  cachedSwarmApkFallback = { checkedAt: now, result: miss };
  return miss;
}
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

let config = loadConfig();
const autoSwarmRes = autoSelectJoinedSwarmIfOwnEmpty(config);
if (autoSwarmRes.switched) {
  saveConfig(config);
  console.log(`[Swarm] Tự động chuyển từ Swarm trống sang Swarm Hub "${autoSwarmRes.hubNodeName}" (${autoSwarmRes.swarmId}).`);
}
// Auto-detect and permanently save this machine's physical NIC MAC address(es) on startup/install!
function syncSelfMacToConfig() {
  const info = getPhysicalMacInfo();
  let dirty = false;
  if (info.macAddress && config.selfMacAddress !== info.macAddress) {
    config.selfMacAddress = info.macAddress;
    dirty = true;
  }
  if (info.broadcastIp && info.broadcastIp !== '255.255.255.255' && config.selfBroadcastIp !== info.broadcastIp) {
    config.selfBroadcastIp = info.broadcastIp;
    dirty = true;
  }
  const merged = Array.from(new Set([
    ...(info.macAddresses || []),
    ...(Array.isArray(config.selfMacAddresses) ? config.selfMacAddresses : []),
    ...(config.selfMacAddress ? [config.selfMacAddress] : [])
  ].filter(Boolean)));
  if (merged.length > 0 && JSON.stringify(merged) !== JSON.stringify(config.selfMacAddresses || [])) {
    config.selfMacAddresses = merged;
    dirty = true;
  }
  const hwId = getMachineHardwareId();
  if (hwId && config.machineId !== hwId) {
    config.machineId = hwId;
    dirty = true;
  }
  if (dirty) saveConfig(config);
  return {
    machineId: config.machineId || hwId,
    macAddress: config.selfMacAddress || info.macAddress || '',
    macAddresses: config.selfMacAddresses || info.macAddresses || [],
    broadcastIp: config.selfBroadcastIp || info.broadcastIp || '255.255.255.255'
  };
}
syncSelfMacToConfig();

let history = loadHistory();
let filesLog = loadFilesLog();
const busyState = { busy: false, currentTask: null, startedAt: null };
const pairing = new PairingManager();
const tunnel = new TunnelManager(() => config);
let cloudHub = null;
const aiPool = new AiPoolManager({
  getExtraEnv: () => (cloudHub ? cloudHub.buildAiCloudEnv() : {})
});
cloudHub = new CloudHubManager({
  getConfig: () => config,
  saveConfig,
  getAiPool: () => aiPool,
  getNodeProfile: () => getLocalProfile()
});
const nasHost = new LocalNasHost({
  cloudHub,
  getConfig: () => config,
  getPrimaryLanIp,
  getPublicUrl: () => tunnel.getActivePublicUrl() || config.publicUrl || '',
  getSelfSlot: () => {
    const { nodeToSlot } = syncNodeSlots(config, null);
    return nodeToSlot[config.nodeId] || 1;
  }
});
const matrix = new ActivityMatrix();
const activityMatrix = matrix;
// Alias ở trên giữ tương thích với các handler cũ vẫn gọi activityMatrix.* —
// trước đây binding này không tồn tại nên JS ném ReferenceError và route trả HTTP 500
// (đã xảy ra với POST /api/peer-ai/switch-model). Trỏ đúng cùng một instance để
// không nhân bản trạng thái activity và không phải sửa lẻ 7 điểm gọi trong file.

function getLocalBeacon() {
  const macInfo = syncSelfMacToConfig();
  return {
    nodeId: config.nodeId,
    nodeName: config.nodeName,
    machineId: macInfo.machineId,
    platform: os.platform(),
    arch: os.arch(),
    lanIp: getPrimaryLanIp(),
    httpPort: config.httpPort,
    publicUrl: tunnel.getActivePublicUrl(),
    macAddress: macInfo.macAddress,
    macAddresses: macInfo.macAddresses,
    broadcastIp: macInfo.broadcastIp
  };
}

function preservePeerSwarmIds(nodeId, addSwarmId = '') {
  const prev = Array.isArray(config.trustedPeers?.[nodeId]?.swarmIds)
    ? [...config.trustedPeers[nodeId].swarmIds]
    : [];
  if (addSwarmId && !prev.includes(addSwarmId)) prev.push(addSwarmId);
  return prev;
}

async function buildSwarmMembershipsPayload(existingNodes = null) {
  ensureSwarmState(config);
  const nodes = existingNodes || await getLinkedNodes();
  return {
    ok: true,
    selfNodeId: config.nodeId,
    activeSwarmId: getActiveSwarmId(config),
    swarms: listSwarmViews(config, nodes)
  };
}

function getOwnSwarmSlotsForPeer() {
  ensureSwarmState(config);
  const ownId = ownSwarmId(config);
  const activeId = getActiveSwarmId(config);
  if (activeId === ownId) {
    const { slotToNode } = syncNodeSlots(config, saveConfig);
    return {
      nodeSlots: slotToNode,
      nodeSlotsUpdatedAt: Number(config.nodeSlotsUpdatedAt || 0)
    };
  }
  const ownSw = config.swarms?.[ownId];
  const validIds = getSwarmMemberIds(config, ownId);
  const cleanSlots = {};
  const seen = new Set();
  for (const [k, nid] of Object.entries(ownSw?.nodeSlots || {})) {
    const num = Number(k);
    if (Number.isInteger(num) && num >= 1 && num <= 99 && validIds.has(nid) && !seen.has(nid)) {
      cleanSlots[String(num)] = nid;
      seen.add(nid);
    }
  }
  const nextFree = () => {
    let n = 1;
    while (cleanSlots[String(n)]) n++;
    return String(n);
  };
  if (validIds.has(config.nodeId) && !seen.has(config.nodeId)) {
    cleanSlots[!cleanSlots['1'] ? '1' : nextFree()] = config.nodeId;
    seen.add(config.nodeId);
  }
  for (const pid of validIds) {
    if (!seen.has(pid)) {
      cleanSlots[nextFree()] = pid;
      seen.add(pid);
    }
  }
  return {
    nodeSlots: cleanSlots,
    nodeSlotsUpdatedAt: Number(ownSw?.nodeSlotsUpdatedAt || 0)
  };
}

function buildOwnSwarmMembersForPeer(peerNodeId) {
  const ownId = ownSwarmId(config);
  if (!peerNodeId || !isNodeInSwarm(config, peerNodeId, ownId)) {
    return [];
  }
  const liveNodes = typeof discovery !== 'undefined' && discovery?.getTrustedNodes ? discovery.getTrustedNodes() : [];
  const liveNodesById = new Map((liveNodes || []).map((n) => [n.nodeId, n]));
  const { nodeSlots: ownSlots } = getOwnSwarmSlotsForPeer();
  const slotByNodeId = {};
  for (const [slotNum, nid] of Object.entries(ownSlots || {})) {
    if (nid && !slotByNodeId[nid]) slotByNodeId[nid] = Number(slotNum);
  }
  return Object.values(config.trustedPeers || {})
    .filter((p) => p && p.nodeId && p.deviceType !== 'browser' && isNodeInSwarm(config, p.nodeId, ownId))
    .map((p) => {
      const live = liveNodesById.get(p.nodeId);
      const lanUrl = live?.lanUrl || p.lanUrl || (live?.lanIp ? `http://${live.lanIp}:${live.httpPort || p.httpPort || 48788}` : '');
      return {
        nodeId: p.nodeId,
        nodeName: live?.nodeName || p.nodeName || p.nodeId,
        platform: live?.platform || p.platform || 'unknown',
        online: Boolean(live?.online),
        activeModel: live?.activeModel || '',
        ollamaAvailable: Boolean(live?.ollama?.available),
        vramGb: Number(live?.gpu?.vramGb || 0),
        projects: Array.isArray(live?.projects)
          ? live.projects.slice(0, 32).map((pr) => ({
              id: String(pr.id || pr.name || ''),
              name: String(pr.name || pr.id || ''),
              path: String(pr.path || '')
            }))
          : [],
        ...(lanUrl ? { lanUrl } : {}),
        ...(live?.remoteUrl || p.remoteUrl ? { remoteUrl: live?.remoteUrl || p.remoteUrl } : {}),
        ...(slotByNodeId[p.nodeId] ? { slot: slotByNodeId[p.nodeId] } : {})
      };
    });
}

async function syncLocalStrataInPool(strataDetails, { enabled = null } = {}) {
  try {
    if (enabled === false) {
      const rec = aiPool.vault?.apiProviders?.find((p) => p.id === 'prov-strata-local');
      if (rec && rec.enabled !== false) {
        rec.enabled = false;
        aiPool.save();
      }
      return;
    }
    if (strataDetails?.available) {
      const key = await getStrataLocalApiKey().catch(() => '');
      aiPool.syncStrataProvider(strataDetails, {
        nodeId: config.nodeId,
        shareWithMesh: true,
        apiKey: key || ''
      });
    }
  } catch {}
}

/**
 * Cancels all local active jobs/flows and unloads/stops Ollama + Strata + Basalt to reclaim RAM/VRAM.
 */
async function runLocalEmergencyStopAndClean() {
  const stoppedJobs = swarm.cancelActiveJobsForNode(config.nodeId);
  const endedFlows = matrix.endFlowsForNode(config.nodeId);
  const [ollamaOut, strataOut, basaltOut, magnitudeOut] = await Promise.all([
    stopLocalOllama(config.ollamaUrl).catch((e) => ({ ok: false, error: e.message })),
    stopLocalStrata(config.strataUrl || 'http://127.0.0.1:11435').catch((e) => ({ ok: false, error: e.message })),
    stopLocalBasalt(config.basaltUrl || DEFAULT_BASALT_URL).catch((e) => ({ ok: false, error: e.message })),
    stopLocalMagnitude(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL).catch((e) => ({ ok: false, error: e.message }))
  ]);
  if (!strataOut?.strata?.available) {
    await syncLocalStrataInPool({ available: false, models: [] }, { enabled: false }).catch(() => {});
  }
  invalidateSystemProfileCache();
  desktopTunnelClient.pushProfilesNow().catch(() => {});
  return {
    ok: true,
    nodeId: config.nodeId,
    nodeName: config.nodeName,
    stoppedJobs,
    endedFlows,
    ollama: ollamaOut,
    strata: strataOut,
    basalt: basaltOut,
    magnitude: magnitudeOut,
    message: `🛑 Đã dừng ${stoppedJobs.length + endedFlows.length} tác vụ và dọn RAM/VRAM Local AI trên ${config.nodeName}.`
  };
}

let lastStrataActivityAt = Date.now();
let strataIdleStopInFlight = false;

function touchStrataActivity() {
  lastStrataActivityAt = Date.now();
}

function getStrataIdleAutoStopMin() {
  const n = Number(config.strataIdleAutoStopMin || 0);
  return Number.isFinite(n) && n > 0 ? Math.min(240, Math.round(n)) : 0;
}

function isLocalStrataBusyNow() {
  const activeStatuses = new Set(['planning', 'running', 'reviewing', 'syncing', 'verifying']);
  const jobBusy = (swarm.jobs || []).some((j) => {
    if (!j || !activeStatuses.has(j.status)) return false;
    return !j.leadAi?.nodeId || j.leadAi.nodeId === config.nodeId || (j.subtasks || []).some((s) => s && s.nodeId === config.nodeId && (s.status === 'running' || s.status === 'pending'));
  });
  if (jobBusy) return true;
  return (matrix.flows || []).some((f) => f && f.status === 'running' && (f.fromNodeId === config.nodeId || f.toNodeId === config.nodeId));
}

async function checkStrataIdleAutoStop() {
  const idleMin = getStrataIdleAutoStopMin();
  if (idleMin <= 0 || strataIdleStopInFlight) return { skipped: true };
  if (isLocalStrataBusyNow()) {
    touchStrataActivity();
    return { busy: true };
  }
  for (const f of matrix.flows || []) {
    if (!f || f.engine !== 'strata') continue;
    if (f.fromNodeId !== config.nodeId && f.toNodeId !== config.nodeId) continue;
    const ts = new Date(f.finishedAt || f.startedAt || 0).getTime();
    if (Number.isFinite(ts) && ts > lastStrataActivityAt) lastStrataActivityAt = ts;
  }
  const idleMs = Date.now() - lastStrataActivityAt;
  if (idleMs < idleMin * 60 * 1000) return { waiting: true };

  strataIdleStopInFlight = true;
  try {
    const st = await getStrataDetails(config.strataUrl || 'http://127.0.0.1:11435', { timeoutMs: 2500 }).catch(() => ({ available: false }));
    if (!st.available || st.starting) {
      touchStrataActivity();
      return { notRunning: true };
    }
    await stopLocalStrata(config.strataUrl || 'http://127.0.0.1:11435');
    await syncLocalStrataInPool({ available: false, models: [] }, { enabled: false }).catch(() => {});
    matrix.recordInstant({
      fromNodeId: config.nodeId,
      fromNodeName: config.nodeName,
      toNodeId: config.nodeId,
      toNodeName: config.nodeName,
      actionType: 'ai-work',
      icon: '🌙',
      actionLabel: 'Tự ngủ Strata & dọn RAM',
      engine: 'strata',
      detail: `Đã tự dừng Strata sau ${idleMin} phút rảnh`
    });
    invalidateSystemProfileCache();
    desktopTunnelClient.pushProfilesNow().catch(() => {});
    touchStrataActivity();
    console.log(`[Strata Auto-Sleep] Đã tự động dừng Strata & giải phóng RAM/VRAM sau ${idleMin} phút rảnh.`);
    return { stopped: true, idleMin };
  } finally {
    strataIdleStopInFlight = false;
  }
}

setInterval(() => {
  checkStrataIdleAutoStop().catch(() => {});
}, 30000).unref();

async function getLocalProfile() {
  const base = await getSystemProfile(config, busyState);
  const publicUrl = tunnel.getActivePublicUrl();
  const { slotToNode } = syncNodeSlots(config, saveConfig);
  const nodeSlotsAuthority = Boolean(
    config.slotAuthority === true ||
    config.tunnelMode === 'config' ||
    config.tunnelMode === 'manual' ||
    (publicUrl && !String(publicUrl).includes('.trycloudflare.com'))
  );
  let ecosystemSummary = [];
  try {
    const builtins = await ecosystem.detectBuiltins().catch(() => []);
    ecosystemSummary = (builtins || []).map((b) => ({
      id: b.id,
      name: b.name,
      icon: b.icon,
      installed: Boolean(b.installed),
      running: Boolean(b.running),
      gatewayOnline: Boolean(b.gatewayOnline),
      model: b.model || ''
    }));
  } catch {}
  if (base?.strata?.available && config.preferredLocalEngine !== 'ollama' && config.preferredLocalEngine !== 'none') {
    await syncLocalStrataInPool(base.strata);
  } else if (config.preferredLocalEngine === 'ollama' || config.preferredLocalEngine === 'none') {
    await syncLocalStrataInPool(null, { enabled: false });
  }
  const strataIdleAutoStopMin = getStrataIdleAutoStopMin();
  const strataIdleRemainingSec = (strataIdleAutoStopMin > 0 && base?.strata?.available)
    ? Math.max(0, Math.round((strataIdleAutoStopMin * 60 * 1000 - (Date.now() - lastStrataActivityAt)) / 1000))
    : null;
  return {
    ...base,
    version: APP_VERSION,
    lanUrl: `http://${base.lanIp}:${base.httpPort}`,
    publicUrl,
    remoteUrl: publicUrl,
    aiPoolSummary: aiPool.getMeshSummary(),
    ecosystemSummary,
    strataIdleAutoStopMin,
    strataIdleRemainingSec,
    nodeSlots: slotToNode,
    nodeSlotsAuthority,
    nodeSlotsUpdatedAt: Number(config.nodeSlotsUpdatedAt || 0)
  };
}

const agentTunnel = new AgentTunnelManager({
  getConfig: () => config,
  getLocalMacInfo: () => syncSelfMacToConfig(),
  isPeerControlAllowed: (peerId) => isPeerControlAllowed(config, peerId),
  getSwarmMembersForPeer: (peerNodeId) => buildOwnSwarmMembersForPeer(peerNodeId),
  onPeerDisconnected: (nodeId, reason) => {
    try { discovery?.markPeerOffline?.(nodeId, reason || 'WS_DISCONNECTED'); } catch {}
    try { matrix?.cancelFlowsForNode?.(nodeId, reason || 'WS_DISCONNECTED'); } catch {}
  },
  onPeerUpdated: (nodeId, profile) => {
    const peer = config.trustedPeers?.[nodeId];
    if (peer) {
      let dirty = false;
      if (profile.nodeName && peer.nodeName !== profile.nodeName) {
        peer.nodeName = profile.nodeName;
        dirty = true;
      }
      if (profile.defaultName && peer.defaultName !== profile.defaultName) {
        peer.defaultName = profile.defaultName;
        dirty = true;
      }
      if (profile.platform && peer.platform !== profile.platform) {
        peer.platform = profile.platform;
        dirty = true;
      }
      if (profile.version && peer.version !== profile.version) {
        peer.version = profile.version;
        dirty = true;
      }
      if (profile.version && typeof updater !== 'undefined') {
        try { updater.notifyPeerVersion(profile.version, { peerName: profile.nodeName || nodeId }); } catch {}
      }
      if (profile.lanIp && (peer.lanIp !== profile.lanIp || String(peer.lanIp || '').startsWith('192.168.137.'))) {
        peer.lanIp = profile.lanIp;
        peer.lanUrl = `http://${profile.lanIp}:${profile.httpPort || peer.httpPort || 48788}`;
        dirty = true;
      }
      if (profile.macAddress && peer.macAddress !== profile.macAddress) {
        peer.macAddress = profile.macAddress;
        dirty = true;
      }
      if (profile.machineId && peer.machineId !== profile.machineId) {
        peer.machineId = profile.machineId;
        dirty = true;
      }
      if (profile.physicalHostId && peer.physicalHostId !== profile.physicalHostId) {
        peer.physicalHostId = profile.physicalHostId;
        dirty = true;
      }
      const mergedWsMacs = normalizeMacList([
        ...(Array.isArray(peer.macAddresses) ? peer.macAddresses : []),
        peer.macAddress,
        ...(Array.isArray(profile.macAddresses) ? profile.macAddresses : []),
        profile.macAddress
      ]);
      if (mergedWsMacs.length > (peer.macAddresses?.length || 0)) {
        peer.macAddresses = mergedWsMacs;
        dirty = true;
      }
      const dedup = reconcileDuplicatePeerByHardware(
        config,
        nodeId,
        {
          machineId: peer.machineId || profile.machineId || '',
          macAddresses: peer.macAddresses,
          platform: peer.platform,
          deviceType: peer.deviceType || profile.deviceType || ''
        },
        {
          isPeerActive: (id) => Boolean(discovery?.trustedProfiles?.get(id)?.online || agentTunnel.hasSession(id)),
          onRemovedPeer: (oldId) => {
            discovery?.trustedProfiles?.delete(oldId);
            discovery?.unpairedStrikes?.delete(oldId);
            discovery?.offlineStrikes?.delete(oldId);
          }
        }
      );
      if (dedup.merged) dirty = true;
      if (dirty) saveConfig(config);
    }
  }
});

const discovery = new MeshDiscovery(
  () => config,
  getLocalBeacon,
  () => saveConfig(config),
  agentTunnel
);

const desktopTunnelClient = new DesktopOutboundTunnelClient({
  getConfig: () => config,
  getLocalProfile,
  isPeerAllowed: (peerId) => isPeerControlAllowed(config, peerId),
  onHello: (peerId, msg) => {
    if (Array.isArray(msg?.swarmMembers)) {
      if (syncSwarmKnownPeers(config, peerId, { swarmMembers: msg.swarmMembers })) {
        saveConfig(config);
      }
    }
    const peerVer = msg?.profile?.version || msg?.version;
    if (peerVer && typeof updater !== 'undefined') {
      try { updater.notifyPeerVersion(peerVer, { peerName: msg?.profile?.nodeName || peerId }); } catch {}
    }
  }
});

const bridge = new BridgeManager({
  getConfig: () => config,
  getOnlinePeers: () =>
    discovery
      .getTrustedNodes()
      .filter((n) => n.online && config.trustedPeers?.[n.nodeId])
      .map((n) => {
        const peer = config.trustedPeers[n.nodeId];
        return { node: n, peer, baseUrl: getPeerBaseUrl(n, peer) };
      }),
  peerAuthHeaders
});

// Call External API locally first; if none configured locally, seamlessly proxy via any online Trusted Peer sharing API!
async function callMeshExternalApi({ messages = [], prompt = '', imageParts = [], model = '', providerId = '', preferredProvider = '', workerNodeId = '', targetNodeId = '' } = {}) {
  const effectiveWorkerId = workerNodeId || config.nodeId;
  const localState = aiPool.getPublicState();
  const tryRemotePeer = async (peerNode) => {
    const peerCfg = config.trustedPeers?.[peerNode.nodeId];
    if (!peerCfg) throw new Error('Không tìm thấy địa chỉ máy chia sẻ API.');
    // FIX(iss-26b0f18f): thử lần lượt các địa chỉ của peer (LAN -> Tailscale -> remote)
    // và chuẩn hoá lỗi mạng ("fetch failed") thành Error có .code/.upstream để route
    // trả về 502 rõ nghĩa thay vì 500 + text thô.
    const bases = peerBaseCandidates(peerNode, peerCfg);
    if (!bases.length) throw new Error('Không tìm thấy địa chỉ máy chia sẻ API.');
    let lastErr = null;
    for (const baseUrl of bases) {
      try {
        const res = await fetch(`${baseUrl}/api/ai-pool/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(peerCfg) },
          body: JSON.stringify({
            messages,
            prompt,
            imageParts,
            model,
            providerId,
            preferredProvider,
            workerNodeId: effectiveWorkerId
          }),
          signal: AbortSignal.timeout(95000)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const httpErr = new Error(data.error || `Lỗi gọi External API từ ${peerNode.nodeName}`);
          httpErr.code = 'peer_http';
          throw httpErr;
        }
        return { ...data, servedByNodeId: peerNode.nodeId, servedByNodeName: peerNode.nodeName };
      } catch (err) {
        lastErr = err;
        if (err && err.code === 'peer_http') throw err;
      }
    }
    const info = describeFetchFailure(lastErr);
    const netErr = new Error((lastErr && lastErr.message) || info.message);
    netErr.code = info.code;
    netErr.upstream = true;
    throw netErr;
  };

  if (targetNodeId && targetNodeId !== config.nodeId) {
    const nodes = await getLinkedNodes();
    const target = nodes.find((n) => n.nodeId === targetNodeId && n.online && (n.aiPoolSummary?.sharedApiCount || 0) > 0);
    if (target) return tryRemotePeer(target);
  }

  if (localState.activeApiCount > 0) {
    const flowId = matrix.beginFlow({
      fromNodeId: effectiveWorkerId,
      fromNodeName: config.nodeName,
      toNodeId: '__external_api__',
      toNodeName: 'External API Cloud',
      actionType: 'api-call',
      actionLabel: 'Gọi External API (0% RAM/GPU)',
      engine: 'external-api',
      model: model || 'auto',
      detail: extractTextFromMessageContent(prompt || messages?.[messages.length - 1]?.content || '').slice(0, 90)
    });
    try {
      const res = await aiPool.callExternalApi({
        messages,
        prompt,
        imageParts,
        model,
        providerId,
        preferredProvider,
        workerNodeId: effectiveWorkerId,
        meshRequest: false
      });
      matrix.endFlow(flowId, { status: 'done', model: `${res.providerName || res.provider}: ${res.model}`, detail: `~${res.estTokens || 0} tok` });
      return { ...res, servedByNodeId: config.nodeId, servedByNodeName: config.nodeName };
    } catch (err) {
      matrix.endFlow(flowId, { status: 'error', detail: err.message });
      throw err;
    }
  }

  // Fallback to any online trusted peer sharing External API (saves local RAM/GPU!)
  const nodes = await getLinkedNodes();
  const sharers = nodes.filter((n) => !n.isSelf && n.online && (n.aiPoolSummary?.sharedApiCount || 0) > 0);
  for (const peerNode of sharers) {
    const flowId = matrix.beginFlow({
      fromNodeId: config.nodeId,
      fromNodeName: config.nodeName,
      toNodeId: peerNode.nodeId,
      toNodeName: peerNode.nodeName,
      actionType: 'api-call',
      actionLabel: `Mượn External API từ ${peerNode.nodeName}`,
      engine: 'external-api',
      model: model || 'shared-api',
      detail: 'Dùng chung API trong mạng TunLink'
    });
    try {
      const r = await tryRemotePeer(peerNode);
      matrix.endFlow(flowId, { status: 'done', model: `${r.providerName || r.provider}: ${r.model}` });
      return r;
    } catch (err) {
      matrix.endFlow(flowId, { status: 'error', detail: err.message });
    }
  }

  throw new Error('Chưa có External API nào trong mạng. Hãy thêm API Key ở tab "🔑 API & Xoay vòng AI"!');
}

async function callMeshGenerateImage({
  prompt = '',
  model = '',
  aspectRatio = '1:1',
  size = '1024x1024',
  providerId = '',
  preferredProvider = '',
  channel = 'auto',
  workerNodeId = ''
} = {}) {
  const effectiveWorkerId = workerNodeId || config.nodeId;
  const localState = aiPool.getPublicState();
  const wantChan = String(channel || 'auto').toLowerCase();

  if (wantChan !== 'web' && localState.activeApiCount > 0) {
    try {
      return await aiPool.generateImage({
        prompt,
        model,
        aspectRatio,
        size,
        providerId,
        preferredProvider,
        channel: wantChan,
        workerNodeId: effectiveWorkerId,
        openUrlFn: openUrlOnMachine,
        setClipboardFn: setClipboardText
      });
    } catch (err) {
      if (wantChan === 'api') throw err;
    }
  }

  if (wantChan !== 'web') {
    const nodes = await getLinkedNodes();
    const sharers = nodes.filter((n) => !n.isSelf && n.online && (n.aiPoolSummary?.sharedApiCount || 0) > 0);
    for (const peerNode of sharers) {
      const peerCfg = config.trustedPeers?.[peerNode.nodeId];
      const baseUrl = getPeerBaseUrl(peerNode, peerCfg);
      if (!peerCfg || !baseUrl) continue;
      const flowId = matrix.beginFlow({
        fromNodeId: config.nodeId,
        fromNodeName: config.nodeName,
        toNodeId: peerNode.nodeId,
        toNodeName: peerNode.nodeName,
        actionType: 'image-gen',
        actionLabel: `Tạo ảnh qua ${peerNode.nodeName}`,
        engine: 'image-gen',
        model: model || 'gemini-image',
        detail: String(prompt || '').slice(0, 90)
      });
      try {
        const res = await fetch(`${baseUrl}/api/ai-pool/image-gen`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(peerCfg) },
          body: JSON.stringify({
            prompt,
            model,
            aspectRatio,
            size,
            providerId,
            preferredProvider,
            workerNodeId: effectiveWorkerId,
            includeBase64: true
          }),
          signal: AbortSignal.timeout(95000)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Lỗi tạo ảnh qua ${peerNode.nodeName}`);
        let localSaved = null;
        if (data.base64) {
          localSaved = aiPool.saveGeneratedImageBase64({ base64: data.base64, mimeType: data.mimeType || 'image/png' });
        }
        matrix.endFlow(flowId, { status: 'done', model: data.model || 'gemini-image' });
        return {
          ...data,
          imageUrl: localSaved?.imageUrl || data.imageUrl,
          fileName: localSaved?.fileName || data.fileName,
          servedByNodeId: peerNode.nodeId,
          servedByNodeName: peerNode.nodeName
        };
      } catch (err) {
        matrix.endFlow(flowId, { status: 'error', detail: err.message });
      }
    }
  }

  return aiPool.generateImage({
    prompt,
    model,
    aspectRatio,
    size,
    providerId,
    preferredProvider,
    channel: wantChan === 'api' ? 'api' : 'web',
    workerNodeId: effectiveWorkerId,
    openUrlFn: openUrlOnMachine,
    setClipboardFn: setClipboardText
  });
}

// Push non-secret worker lease metadata (dedicated CLI, leased Gmail identity, next rotation time, API preference, CLI model pools)
// to online remote workers so each machine honors its anti-ban isolation locally. Never transmits passwords or secrets!
async function syncWorkerLeasesToPeers(assignments = [], linkedNodes = null, onlyNodeId = '') {
  const nodes = Array.isArray(linkedNodes) ? linkedNodes : await getLinkedNodes();
  const state = aiPool.getPublicState();
  const syncedNodes = [];
  const list = Array.isArray(assignments) && assignments.length > 0 ? assignments : (state.nodeAssignments || []);

  await Promise.all(
    list.map(async (item) => {
      if (!item?.nodeId || item.nodeId === config.nodeId) return;
      if (onlyNodeId && item.nodeId !== onlyNodeId) return;
      const peerNode = nodes.find((n) => n.nodeId === item.nodeId && n.online && !n.isSelf);
      const peerCfg = config.trustedPeers?.[item.nodeId];
      if (!peerNode || !peerCfg) return;
      const resolved = { isSelf: false, node: peerNode, peer: peerCfg, baseUrl: getPeerBaseUrl(peerNode, peerCfg) };
      try {
        const res = await peerFetch(resolved, '/api/peer-ai/worker-lease/apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nodeId: item.nodeId,
            nodeName: item.nodeName || peerNode.nodeName,
            platform: item.platform || peerNode.platform || '',
            dedicatedCli: item.dedicatedCli || 'auto',
            effectiveCli: item.effectiveCli || '',
            accountId: item.accountId || '',
            accountEmail: item.accountEmail || '',
            assignedAt: item.assignedAt || null,
            rotateAt: item.rotateAt || null,
            preferredApiProvider: item.preferredApiProvider || '',
            preferredApiId: item.preferredApiId || '',
            workerPolicy: state.workerPolicy,
            cliModelPools: state.cliModelPools
          }),
          signal: AbortSignal.timeout(8000)
        });
        if (res.ok) syncedNodes.push(item.nodeId);
      } catch {
        // Remote peer temporarily unreachable; will re-sync on next periodic tick
      }
    })
  );
  return { syncedNodes };
}

const getPeerSyncSecret = (peer) => String(peer?.sharedSecret || peer?.token || '').trim();

// Push encrypted WebDAV NAS drive configs to online peers in the active Swarm.
// Each peer's password payload is encrypted with AES-256-GCM derived from that peer's pair token.
async function syncNasConfigToPeers(onlyNodeId = '') {
  const nodes = await getLinkedNodes();
  const syncedNodes = [];
  const skippedNodes = [];
  const failedNodes = [];

  await Promise.all(
    nodes.map(async (peerNode) => {
      if (!peerNode?.nodeId || peerNode.nodeId === config.nodeId || peerNode.isSelf) return;
      if (onlyNodeId && peerNode.nodeId !== onlyNodeId) return;
      if (!peerNode.online || peerNode.deviceType === 'mobile' || peerNode.platform === 'android' || peerNode.deviceType === 'browser') {
        return;
      }
      const peerCfg = config.trustedPeers?.[peerNode.nodeId];
      const peerSecret = getPeerSyncSecret(peerCfg);
      if (!peerSecret) {
        skippedNodes.push(peerNode.nodeId);
        return;
      }
      const resolved = { isSelf: false, node: peerNode, peer: peerCfg, baseUrl: getPeerBaseUrl(peerNode, peerCfg) };
      try {
        const payload = cloudHub.exportSwarmNasSyncPayload(peerSecret, {
          lanIp: getPrimaryLanIp(),
          publicUrl: tunnel.getActivePublicUrl() || config.publicUrl || ''
        });
        const res = await peerFetch(resolved, '/api/peer-ai/nas/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          timeoutMs: 10000
        });
        if (res.ok) syncedNodes.push(peerNode.nodeName || peerNode.nodeId);
        else failedNodes.push(peerNode.nodeName || peerNode.nodeId);
      } catch {
        failedNodes.push(peerNode.nodeName || peerNode.nodeId);
      }
    })
  );
  return { ok: true, syncedNodes, skippedNodes, failedNodes };
}

/**
 * Push AES-256-GCM encrypted account credentials (Gmail / App Password / API Key / 2FA) to online trusted peers.
 */
async function syncAccountsToTrustedPeers({ accountId = '', onlyNodeId = '' } = {}) {
  const nodes = await getLinkedNodes();
  const syncedNodes = [];
  const skippedNodes = [];
  const failedNodes = [];

  await Promise.all(
    nodes.map(async (peerNode) => {
      if (!peerNode?.nodeId || peerNode.nodeId === config.nodeId || peerNode.isSelf) return;
      if (onlyNodeId && peerNode.nodeId !== onlyNodeId) return;
      if (!peerNode.online || peerNode.deviceType === 'browser') return;
      const peerCfg = config.trustedPeers?.[peerNode.nodeId];
      const peerSecret = getPeerSyncSecret(peerCfg);
      if (!peerSecret) {
        skippedNodes.push(peerNode.nodeId);
        return;
      }
      const resolved = { isSelf: false, node: peerNode, peer: peerCfg, baseUrl: getPeerBaseUrl(peerNode, peerCfg) };
      try {
        const payload = aiPool.exportSwarmAccountsSyncPayload(peerSecret, { accountId });
        if (!payload.count) return;
        const res = await peerFetch(resolved, '/api/peer-ai/accounts/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          timeoutMs: 10000
        });
        if (res.ok) syncedNodes.push(peerNode.nodeName || peerNode.nodeId);
        else failedNodes.push(peerNode.nodeName || peerNode.nodeId);
      } catch {
        failedNodes.push(peerNode.nodeName || peerNode.nodeId);
      }
    })
  );
  return { ok: true, syncedNodes, skippedNodes, failedNodes };
}

/**
 * Push encrypted shared API providers (FreeLLMAPI, Strata, provider keys) to online trusted peers.
 */
async function syncProvidersToTrustedPeers({ providerId = '', onlyNodeId = '' } = {}) {
  const nodes = await getLinkedNodes();
  const syncedNodes = [];
  const skippedNodes = [];
  const failedNodes = [];

  await Promise.all(
    nodes.map(async (peerNode) => {
      if (!peerNode?.nodeId || peerNode.nodeId === config.nodeId || peerNode.isSelf) return;
      if (onlyNodeId && peerNode.nodeId !== onlyNodeId) return;
      if (!peerNode.online || peerNode.deviceType === 'browser') return;
      const peerCfg = config.trustedPeers?.[peerNode.nodeId];
      const peerSecret = getPeerSyncSecret(peerCfg);
      if (!peerSecret) {
        skippedNodes.push(peerNode.nodeId);
        return;
      }
      const resolved = { isSelf: false, node: peerNode, peer: peerCfg, baseUrl: getPeerBaseUrl(peerNode, peerCfg) };
      try {
        const payload = aiPool.exportSwarmProvidersSyncPayload(peerSecret, {
          providerId,
          defaultSourceNodeId: config.nodeId,
          defaultSourceNodeName: config.nodeName
        });
        if (!payload.count && !payload.hasOrder) return;
        const res = await peerFetch(resolved, '/api/peer-ai/providers/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          timeoutMs: 10000
        });
        if (res.ok) syncedNodes.push(peerNode.nodeName || peerNode.nodeId);
        else failedNodes.push(peerNode.nodeName || peerNode.nodeId);
      } catch {
        failedNodes.push(peerNode.nodeName || peerNode.nodeId);
      }
    })
  );
  return { ok: true, syncedNodes, skippedNodes, failedNodes };
}

/**
 * Pull encrypted shared API providers from online trusted peers so the whole Swarm stays converged.
 */
async function pullProvidersFromTrustedPeers({ onlyNodeId = '' } = {}) {
  const nodes = await getLinkedNodes();
  const pulledNodes = [];
  const failedNodes = [];
  let importedCount = 0;

  await Promise.all(
    nodes.map(async (peerNode) => {
      if (!peerNode?.nodeId || peerNode.nodeId === config.nodeId || peerNode.isSelf) return;
      if (onlyNodeId && peerNode.nodeId !== onlyNodeId) return;
      if (!peerNode.online || peerNode.deviceType === 'browser' || peerNode.deviceType === 'mobile' || peerNode.platform === 'android') return;
      const peerCfg = config.trustedPeers?.[peerNode.nodeId];
      const peerSecret = getPeerSyncSecret(peerCfg);
      if (!peerSecret) return;
      const resolved = { isSelf: false, node: peerNode, peer: peerCfg, baseUrl: getPeerBaseUrl(peerNode, peerCfg) };
      try {
        const res = await peerFetch(resolved, '/api/peer-ai/providers/pull', { timeoutMs: 8000 });
        if (!res.ok) {
          failedNodes.push(peerNode.nodeName || peerNode.nodeId);
          return;
        }
        const parsed = await safeParseJsonResponse(res);
        if (parsed?.ok && parsed.data) {
          const imp = aiPool.importSwarmProvidersSyncPayload(peerSecret, parsed, {
            fallbackSourceNodeId: peerNode.nodeId,
            fallbackSourceNodeName: parsed.nodeName || peerNode.nodeName || peerNode.nodeId
          });
          importedCount += Number(imp?.count || 0);
          pulledNodes.push(peerNode.nodeName || peerNode.nodeId);
        }
      } catch {
        failedNodes.push(peerNode.nodeName || peerNode.nodeId);
      }
    })
  );
  return { ok: true, pulledNodes, importedCount, failedNodes };
}

let lastSwarmProvidersSyncAt = 0;
let swarmProvidersSyncInFlight = null;
function maybeBackgroundSwarmProvidersSync() {
  const now = Date.now();
  if (swarmProvidersSyncInFlight || now - lastSwarmProvidersSyncAt < 30000) return;
  lastSwarmProvidersSyncAt = now;
  swarmProvidersSyncInFlight = (async () => {
    try {
      await pullProvidersFromTrustedPeers();
      await syncProvidersToTrustedPeers();
    } catch {}
  })().finally(() => {
    swarmProvidersSyncInFlight = null;
  });
}

const worklog = new WorkLogManager({
  getConfig: () => config,
  getOnlinePeers: () =>
    discovery
      .getTrustedNodes()
      .filter((n) => n.online && n.deviceType !== 'browser' && config.trustedPeers?.[n.nodeId])
      .map((n) => {
        const peer = config.trustedPeers[n.nodeId];
        return { node: n, peer, baseUrl: getPeerBaseUrl(n, peer) };
      }),
  peerAuthHeaders
});

const ecosystem = new EcosystemManager({
  getConfig: () => config,
  getOllamaUrl: () => config.ollamaUrl
});
let chatBridge = null;
let dailyTasks = null;

// Instance ActivityMatrix duy nhất trong file này có tên là `matrix` (xem `const matrix = new ActivityMatrix();`).
// Trước đây switchNodeModelShared gọi `activityMatrix.clearNodeRecentActivity(...)` — một binding không tồn tại —
// gây ReferenceError và trả 500 cho POST /api/peer-ai/switch-model. Helper dưới đây gom việc xoá activity
// recent vào một chỗ, dùng optional chaining + try/catch để không bao giờ làm hỏng luồng đổi model.
function clearRecentActivityForNode(nodeId) {
  const id = String(nodeId || '').trim();
  if (!id) return;
  try {
    matrix?.clearNodeRecentActivity?.(id);
  } catch {
    // Activity bookkeeping là phụ trợ: bỏ qua lỗi, không làm fail việc switch model.
  }
}

// Chuẩn hoá lỗi khi đổi/nạp model thành lỗi có cấu trúc (statusCode + code + message
// hành động được) để endpoint trả 4xx thay vì 500 trần, đồng thời ghi nhận model hỏng
// vào cache để lần sau không cố nạp lại (VD: GGUF thiếu split -> illegal split file idx).
function normalizeAiSwitchError(err, model) {
  const raw = String((err && err.message) || err || '');
  const info = classifyOllamaLoadFailure(raw, { model });
  if (info) {
    noteModelLoadFailure(model, info);
    const wrapped = new Error(info.hint || raw);
    wrapped.code = info.code;
    wrapped.statusCode = info.statusCode || 422;
    wrapped.modelLoadFailure = info;
    wrapped.model = String(model || '');
    return wrapped;
  }
  if (err && typeof err === 'object' && Number(err.statusCode)) return err;
  const wrapped = new Error(raw || 'Đổi model thất bại.');
  wrapped.statusCode = 500;
  return wrapped;
}

const switchNodeModelShared = async ({ targetNodeId, model, persistDefault = true }) => {
  const resolved = findLinkedTarget(targetNodeId || config.nodeId, null);
  if (!resolved) throw new Error('Không tìm thấy máy để đổi model.');
  if (resolved.isSelf) {
    let out;
    try {
      out = await switchOllamaModel(config.ollamaUrl, {
        model,
        preload: true,
        unloadOthers: true,
        numCtx: Number(config.ollamaNumCtx) || 0,
        keepAlive: config.localAiConfig?.ollama?.keepAlive || ''
      });
    } catch (err) {
      // Model hỏng/hết VRAM: ném lỗi 4xx có message hướng dẫn, không để văng 500.
      throw normalizeAiSwitchError(err, model);
    }
    clearModelLoadFailure(model);
    config.activeModel = model;
    if (persistDefault !== false) {
      config.defaultModel = model;
    }
    saveConfig(config);
    invalidateSystemProfileCache();
    clearRecentActivityForNode(config.nodeId);
    desktopTunnelClient.pushProfilesNow().catch(() => {});
    return out;
  }
  const r = await peerFetch(resolved, '/api/peer-ai/switch-model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    timeoutMs: 185000,
    body: JSON.stringify({ model, preload: true, unloadOthers: true, persistDefault: persistDefault !== false, numCtx: Number(config.ollamaNumCtx) || 0 })
  });
  const data = await readJsonSafe(r);
  if (!r.ok) throw new Error(data?.error || `Đổi model trên ${resolved.node.nodeName} thất bại (${r.status})`);
  syncPeerProfileAfterAiControl(resolved.node.nodeId, { activeModel: model, ollama: data?.ollama });
  clearRecentActivityForNode(resolved.node.nodeId);
  await discovery.pollTrustedPeers().catch(() => {});
  return data;
};

const banditRouter = new BanditRouter({ dataDir: DATA_DIR });
const learningSignals = new LearningSignalsManager({
  dataDir: DATA_DIR,
  onSignal: (rec) => {
    try { banditRouter.observeSignal(rec); } catch {}
  },
  onFeedback: (rec) => {
    try { banditRouter.observeSignal(rec); } catch {}
  }
});
const localMemory = new LocalMemoryManager({ dataDir: DATA_DIR });

const modelLab = new ModelLabManager({
  getConfig: () => config,
  saveConfig,
  getLinkedNodes: () => getLinkedNodes(),
  resolveTarget: (nodeId, projectId) => findLinkedTarget(nodeId, projectId),
  peerFetch,
  peerAuthHeaders,
  switchNodeModel: switchNodeModelShared,
  refreshPeers: () => discovery.pollTrustedPeers(),
  matrix,
  worklog,
  banditRouter
});

const datasetBuilder = new DatasetBuilder({ dataDir: DATA_DIR, learningSignals, localMemory });
const loraTrainer = new LoraTrainer({ dataDir: DATA_DIR, datasetBuilder, modelLab });

const modelCatalog = new ModelCatalogManager({
  getConfig: () => config,
  getLinkedNodes: () => getLinkedNodes(),
  aiPool,
  peerFetch,
  worklog
});
aiPool.setModelCatalog(modelCatalog);

const workflowEngine = new WorkflowEngine({
  dataDir: DATA_DIR,
  getConfig: () => config
});

async function getVmClusterOverview() {
  const nodes = await getLinkedNodes();
  const desktopNodes = (nodes || []).filter((n) => n && n.platform !== 'android' && n.deviceType !== 'mobile' && n.deviceType !== 'browser');

  const hosts = await Promise.all(
    desktopNodes.map(async (n) => {
      if (n.isSelf) {
        try {
          const st = await getLocalVmStatus({ nodeId: config.nodeId, nodeName: config.nodeName });
          return {
            nodeId: config.nodeId,
            nodeName: config.nodeName,
            platform: os.platform(),
            isSelf: true,
            online: true,
            canControl: true,
            capabilities: st.capabilities,
            vms: st.vms || []
          };
        } catch (err) {
          return {
            nodeId: config.nodeId,
            nodeName: config.nodeName,
            platform: os.platform(),
            isSelf: true,
            online: true,
            canControl: true,
            error: err.message,
            capabilities: null,
            vms: []
          };
        }
      }
      if (!n.online) {
        return {
          nodeId: n.nodeId,
          nodeName: n.nodeName || n.nodeId,
          platform: n.platform || 'unknown',
          isSelf: false,
          online: false,
          canControl: n.controlAclSupported ? Boolean(n.callerControlAllowed) : true,
          capabilities: null,
          vms: []
        };
      }
      const resolved = findLinkedTarget(n.nodeId, null);
      if (!resolved || resolved.isSelf) {
        return {
          nodeId: n.nodeId,
          nodeName: n.nodeName || n.nodeId,
          platform: n.platform || 'unknown',
          isSelf: false,
          online: false,
          canControl: false,
          capabilities: null,
          vms: []
        };
      }
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 3500);
        const r = await peerFetch(resolved, '/api/vms/status', { signal: ctrl.signal });
        clearTimeout(timer);
        if (r.status === 404) {
          return {
            nodeId: n.nodeId,
            nodeName: n.nodeName || n.nodeId,
            platform: n.platform || 'unknown',
            isSelf: false,
            online: true,
            peerNeedsUpdate: true,
            canControl: n.controlAclSupported ? Boolean(n.callerControlAllowed) : true,
            capabilities: null,
            vms: []
          };
        }
        const data = await r.json().catch(() => ({}));
        return {
          nodeId: n.nodeId,
          nodeName: n.nodeName || n.nodeId,
          platform: n.platform || 'unknown',
          isSelf: false,
          online: true,
          canControl: n.controlAclSupported ? Boolean(n.callerControlAllowed) : true,
          capabilities: data.capabilities || null,
          vms: Array.isArray(data.vms) ? data.vms : []
        };
      } catch (err) {
        return {
          nodeId: n.nodeId,
          nodeName: n.nodeName || n.nodeId,
          platform: n.platform || 'unknown',
          isSelf: false,
          online: false,
          error: err.message,
          canControl: n.controlAclSupported ? Boolean(n.callerControlAllowed) : true,
          capabilities: null,
          vms: []
        };
      }
    })
  );

  const vms = [];
  for (const h of hosts) {
    for (const vm of h.vms || []) {
      vms.push({
        ...vm,
        hostNodeId: h.nodeId,
        hostNodeName: h.nodeName,
        hostPlatform: h.platform,
        hostIsSelf: Boolean(h.isSelf),
        hostOnline: Boolean(h.online)
      });
    }
  }

  return {
    ok: true,
    hosts,
    vms,
    templates: Object.values(VM_TEMPLATES),
    summary: {
      totalHosts: hosts.length,
      readyHosts: hosts.filter((h) => h.online && h.capabilities?.canCreateVm).length,
      installableHosts: hosts.filter((h) => h.online && !h.capabilities?.canCreateVm && h.capabilities?.canInstallEngine).length,
      totalVms: vms.length,
      runningVms: vms.filter((v) => v.state === 'running').length,
      aiEnabledVms: vms.filter((v) => v.allowAiUse !== false).length
    }
  };
}

async function runVmClusterOperation({ targetNodeId = '', op = 'list', payload = {}, forAi = false } = {}) {
  const cleanOp = String(op || 'list').toLowerCase().trim();

  if (cleanOp === 'list') {
    const overview = await getVmClusterOverview();
    return {
      ok: true,
      summary: overview.summary,
      hosts: overview.hosts,
      vms: overview.vms
    };
  }

  let resolvedNodeId = String(targetNodeId || payload?.hostNodeId || '').trim();
  if (forAi && !resolvedNodeId) {
    const overview = await getVmClusterOverview();
    if (cleanOp === 'create') {
      const host = overview.hosts.find((h) => h.online && h.capabilities?.canCreateVm);
      resolvedNodeId = host?.nodeId || config.nodeId;
    } else if (payload?.name) {
      const matchedVm = overview.vms.find((v) => v.name === payload.name && v.hostOnline);
      resolvedNodeId = matchedVm?.hostNodeId || config.nodeId;
    } else if (cleanOp === 'exec') {
      const runningAiVm = overview.vms.find((v) => v.hostOnline && v.state === 'running' && v.allowAiUse !== false && v.canExec);
      if (runningAiVm) {
        resolvedNodeId = runningAiVm.hostNodeId;
        payload = { ...payload, name: runningAiVm.name, engine: runningAiVm.engine };
      } else {
        resolvedNodeId = config.nodeId;
      }
    } else {
      resolvedNodeId = config.nodeId;
    }
  }

  const resolved = findLinkedTarget(resolvedNodeId || config.nodeId, null);
  if (!resolved) {
    throw new Error(`Không tìm thấy máy chủ "${resolvedNodeId}".`);
  }

  if (resolved.isSelf) {
    if (cleanOp === 'install-engine') {
      return installLocalVmEngine(payload.engine || 'docker', { sudoPassword: payload.sudoPassword || '' });
    }
    if (cleanOp === 'create') {
      const created = await createLocalVm(payload);
      if (payload.autoConnectTunLink && created.vm) {
        const hostUrl = created.vm.engine === 'docker'
          ? `http://host.docker.internal:${config.httpPort}`
          : `http://${getPrimaryLanIp()}:${config.httpPort}`;
        try {
          const conn = await connectLocalVmToTunLink({
            name: created.vm.name,
            engine: created.vm.engine,
            hostConfig: config,
            pairing,
            hostUrl
          });
          created.connectResult = conn;
          created.message = `${created.message} ${conn.message || ''}`.trim();
        } catch (connErr) {
          created.connectError = connErr.message;
        }
      }
      return created;
    }
    if (cleanOp === 'connect-tunlink') {
      const hostUrl = String(payload.engine || '').toLowerCase() === 'docker'
        ? `http://host.docker.internal:${config.httpPort}`
        : `http://${getPrimaryLanIp()}:${config.httpPort}`;
      return connectLocalVmToTunLink({
        name: payload.name,
        engine: payload.engine || 'docker',
        hostConfig: config,
        pairing,
        hostUrl
      });
    }
    if (cleanOp === 'exec') {
      return execInLocalVm({
        name: payload.name,
        engine: payload.engine || 'docker',
        command: payload.command,
        timeoutMs: Number(payload.timeoutMs) || 45000,
        forAi: Boolean(forAi)
      });
    }
    return controlLocalVm({
      name: payload.name,
      engine: payload.engine || 'docker',
      action: cleanOp,
      allowAiUse: payload.allowAiUse
    });
  }

  if (!resolved.node.online) {
    throw new Error(`Máy "${resolved.node.nodeName}" đang offline.`);
  }

  const routeMap = {
    'install-engine': '/api/vms/install-engine',
    create: '/api/vms/create',
    exec: '/api/vms/exec',
    start: '/api/vms/action',
    stop: '/api/vms/action',
    restart: '/api/vms/action',
    delete: '/api/vms/action',
    'toggle-ai': '/api/vms/action',
    'connect-tunlink': '/api/vms/action'
  };
  const targetPath = routeMap[cleanOp];
  if (!targetPath) {
    // FIX(iss-fa8fc518): op lạ là lỗi tham số từ client -> 400, không phải 500.
    throw makeBadRequestError(`Thao tác máy ảo "${cleanOp}" không hợp lệ.`, 'INVALID_VM_OP');
  }

  const remoteBody = cleanOp === 'exec'
    ? { ...payload, forAi: Boolean(forAi) }
    : targetPath === '/api/vms/action'
    ? { ...payload, action: cleanOp }
    : payload;

  const remoteRes = await peerFetch(resolved, targetPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(remoteBody)
  });
  const data = await remoteRes.json().catch(() => ({ ok: false, error: `HTTP ${remoteRes.status}` }));
  if (!remoteRes.ok && !data.needsSudoPassword) {
    const err = new Error(data.error || `Lỗi từ máy ${resolved.node.nodeName} (HTTP ${remoteRes.status})`);
    err.status = remoteRes.status;
    err.payload = data;
    throw err;
  }
  return data;
}

const localAiSkills = new LocalAiSkillManager({ dataDir: DATA_DIR });
try { localAiSkills.ensureDefaultCommunitySkills(); } catch {}
try { localAiSkills.ensureDefaultExecutionSkillsAndRules(); } catch {}
function maybeSaveValidSudoPassword(body) {
  if (body?.sudoPassword && body?.saveSudoPassword !== false) {
    try {
      saveOsCredentials({ password: String(body.sudoPassword) });
    } catch {}
  }
}
const obsidianVault = new ObsidianVaultManager({ dataDir: DATA_DIR });
try { obsidianVault.ensureVaultStructure(); } catch {}
const feedbackForum = new FeedbackForumManager({ dataDir: DATA_DIR });
const authAssist = new AuthAssistManager();
const studioCompanions = new StudioCompanionManager();
const studioModules = new StudioModuleManager({ modulesRoot: path.join(DATA_DIR, 'modules') });
const studioStorage = new StudioStorageManager({ dataDir: DATA_DIR });
const studioChat = new StudioChatManager({ dataDir: DATA_DIR });
const helpRequests = new HelpRequestManager({
  dataDir: DATA_DIR,
  verifier: buildHelpVerifier({ callAi: async (opts) => (await buildTunLinkMcpCtx()).callAi(opts) }),
  onResolved: (req) => {
    try {
      swarm.postBusMessage({
        from: 'user-help',
        channel: req.source?.jobId || 'global',
        content: `✅ Người dùng đã hỗ trợ xong & được xác thực: "${req.title}". Hãy tiếp tục công việc.`
      });
    } catch {}
  }
});

async function readAccountOtpInternal({ accountId = '', email = '', senderFilter = '', subjectFilter = '', withinMinutes = 25, requestedBy = 'user' } = {}) {
  let creds = aiPool.getAccountCredentialsForTrustedUse(accountId || email);
  if (!creds) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const gmailCh = (cloudHub?.vault?.channels || []).find(
      (c) =>
        c &&
        c.kind === 'gmail' &&
        c.enabled !== false &&
        (!cleanEmail || String(c.config?.email || '').trim().toLowerCase() === cleanEmail)
    );
    if (gmailCh) {
      creds = {
        id: '',
        label: gmailCh.name || gmailCh.config?.email || 'Gmail OAuth2',
        engine: 'gmail',
        accountEmail: gmailCh.config?.email || email || '',
        allowAiOtpRead: true
      };
    }
  }
  if (!creds) {
    return {
      ok: false,
      error: `Không tìm thấy tài khoản${email || accountId ? ` "${email || accountId}"` : ''} trong kho API & Xoay vòng hoặc kênh Gmail Cloud Hub.`
    };
  }
  const androidNotificationsFetcher = async () => {
    try {
      const ctx = await buildAndroidToolCtx();
      const target = await resolveAndroidTarget({ targetNodeId: '', ...ctx });
      if (!target) return [];
      const out = await invokeAndroidDevice({ target, method: 'GET', path: '/api/mobile/notifications', peerFetch });
      return Array.isArray(out?.data?.notifications) ? out.data.notifications : [];
    } catch {
      return [];
    }
  };
  const out = await readLatestOtpForAccount({
    account: creds,
    cloudHub,
    senderFilter,
    subjectFilter,
    withinMinutes,
    requestedBy,
    androidNotificationsFetcher
  });
  try {
    aiPool.recordLog({
      kind: 'email-otp-read',
      engine: creds.engine || 'gmail',
      target: creds.accountEmail || creds.label,
      status: out.ok ? 'ok' : 'warning',
      message: out.ok
        ? `📩 Đọc OTP thành công (${out.source}) từ ${out.from || 'Email'}`
        : `⚠️ Đọc OTP chưa có kết quả: ${out.error}`
    });
  } catch {}
  return out;
}

const browserAgent = new BrowserAgentManager({ dataDir: DATA_DIR });
const cliAutoPilot = new CliAutoPilotManager({
  browserAgent,
  authAssist,
  readAccountOtpFn: readAccountOtpInternal
});
const freeLlmApi = new FreeLlmApiManager({
  dataDir: DATA_DIR,
  getPrimaryLanIp,
  aiPool,
  browserAgent,
  authAssist,
  readAccountOtpInternal,
  getConfig: () => config,
  onProvidersUpdated: () => { syncProvidersToTrustedPeers().catch(() => {}); },
  callLocalAiFn: async (prompt) => {
    try {
      const base = String(config.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
      const model = config.activeModel || config.defaultModel || 'qwen2.5:3b';
      const r = await fetch(`${base}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, prompt, stream: false }),
        signal: AbortSignal.timeout(8000)
      });
      if (!r.ok) return '';
      const d = await r.json().catch(() => ({}));
      return d?.response || '';
    } catch {
      return '';
    }
  }
});

function resolveCliAutoPilotInvocation(account = null, { targetEngine = '', command = '', args = [] } = {}) {
  const customCmd = String(command || '').trim();
  if (customCmd) {
    return {
      engine: String(targetEngine || customCmd).trim(),
      command: customCmd,
      args: Array.isArray(args) ? args.map(String) : []
    };
  }
  const eng = String(targetEngine || (account?.engine && account.engine !== 'all' ? account.engine : 'gemini')).toLowerCase().trim();
  const cmdMap = {
    claude: { command: 'claude', args: [] },
    codex: { command: 'codex', args: ['login'] },
    gemini: { command: 'gemini', args: [] },
    agy: { command: 'agy', args: [] },
    opencode: { command: 'opencode', args: ['auth', 'login'] }
  };
  const spec = cmdMap[eng] || { command: eng, args: [] };
  return { engine: eng, command: spec.command, args: spec.args };
}

// Proof-of-Useful-Work token ledger. Runs beside the existing alliance blockchain:
// same wallet address format, but Ed25519-signed escrow ledger with tamper detection.
// The keystore passphrase comes from TUNLINK_POUW_KEYSTORE_PASSWORD when set, otherwise
// from a local 0600 secret file so an unattended hub can still pay workers after a reboot.
// Set TUNLINK_POUW_UNATTENDED=0 to keep the wallet locked until /api/pouw/wallet/unlock.
const pouwUnattended = process.env.TUNLINK_POUW_UNATTENDED !== '0';
const pouwKeystorePassword = process.env.TUNLINK_POUW_KEYSTORE_PASSWORD
  || (pouwUnattended ? localKeystorePassphrase(DATA_DIR) : '');
const pouwSystem = getPouwSystem({
  dataDir: DATA_DIR,
  nodeId: config?.nodeId || '',
  password: pouwKeystorePassword,
  difficulty: Number(process.env.TUNLINK_POUW_DIFFICULTY || 2),
  feeBps: Number(process.env.TUNLINK_POUW_FEE_BPS || 100),
  faucet: {
    amount: Number(process.env.TUNLINK_POUW_FAUCET_AMOUNT || 100),
    difficulty: Number(process.env.TUNLINK_POUW_FAUCET_DIFFICULTY || 4),
    maxPerAddress: Number(process.env.TUNLINK_POUW_FAUCET_MAX_PER_ADDRESS || 3)
  }
});

const chatMediaVault = new ChatMediaVault({
  dataDir: DATA_DIR,
  getConfig: () => config,
  saveConfig
});

function ensureChatAttachmentsDir() {
  return chatMediaVault.getStorageDir();
}

function stripBase64DataUrl(raw = '') {
  const str = String(raw || '').trim();
  const m = /^data:([^;]+);base64,(.+)$/i.exec(str);
  if (m) return { mimeType: m[1], base64: m[2] };
  return { mimeType: '', base64: str };
}

function readAttachmentMeta(id) {
  return chatMediaVault.readMeta(id);
}

function writeAttachmentMeta(id, meta) {
  return chatMediaVault.writeMeta(id, meta);
}

async function saveChatAttachmentBuffer({ buf, mimeType, rawName = '', width = 0, height = 0, durationSec = 0, clientFrames = [] }) {
  const dir = ensureChatAttachmentsDir();
  const id = `att-${crypto.randomBytes(8).toString('hex')}`;
  const ext = CHAT_MEDIA_MIME_EXT[mimeType] || 'bin';
  const kind = mimeType.startsWith('video/') ? 'video' : 'image';
  const safeName = sanitizeFileName(rawName || `${kind}.${ext}`);
  const fileName = `${id}.${ext}`;
  chatMediaVault.writeMediaFile(fileName, buf);

  const frameFiles = [];
  let hasThumb = false;
  if (kind === 'video') {
    const arr = Array.isArray(clientFrames) ? clientFrames : [];
    for (let i = 0; i < Math.min(6, arr.length); i += 1) {
      const f = arr[i];
      const stripped = stripBase64DataUrl(f?.dataBase64 || '');
      if (!stripped.base64) continue;
      const fBuf = Buffer.from(stripped.base64, 'base64');
      if (fBuf.length === 0 || fBuf.length > 2 * 1024 * 1024) continue;
      const fName = `${id}-frame-${frameFiles.length}.jpg`;
      chatMediaVault.writeMediaFile(fName, fBuf);
      if (frameFiles.length === 0) {
        chatMediaVault.writeMediaFile(`${id}-thumb.jpg`, fBuf);
        hasThumb = true;
      }
      frameFiles.push({ fileName: fName, timestampSec: Number(f?.timestampSec) || 0 });
    }
    if (frameFiles.length === 0) {
      const ffRes = await extractVideoKeyframesFromFfmpeg(buf, ext, id, 4);
      if (!durationSec && ffRes.durationSec) durationSec = ffRes.durationSec;
      frameFiles.push(...ffRes.frames);
      hasThumb = ffRes.frames.length > 0;
    }
  }

  const thumbUrl = kind === 'image'
    ? `/api/chat/attachments/${id}`
    : ((hasThumb || fs.existsSync(path.join(dir, `${id}-thumb.jpg`))) ? `/api/chat/attachments/${id}/thumb` : '');
  const frameUrls = frameFiles.map((_f, idx) => `/api/chat/attachments/${id}/frame/${idx}`);
  const meta = {
    id,
    kind,
    name: safeName,
    mimeType,
    size: buf.length,
    fileName,
    width: Number(width) || 0,
    height: Number(height) || 0,
    durationSec: Number(durationSec) || 0,
    frameFiles,
    url: `/api/chat/attachments/${id}`,
    thumbUrl,
    frameUrls,
    frameCount: frameFiles.length,
    encryptedAtRest: chatMediaVault.getPolicy().encryptAtRest,
    createdAt: new Date().toISOString()
  };
  writeAttachmentMeta(id, meta);
  if (chatMediaVault.getPolicy().autoCleanup) {
    try { chatMediaVault.cleanup({ mode: 'policy' }); } catch {}
  }
  return {
    id: meta.id,
    kind: meta.kind,
    name: meta.name,
    mimeType: meta.mimeType,
    size: meta.size,
    url: meta.url,
    thumbUrl: meta.thumbUrl,
    width: meta.width,
    height: meta.height,
    durationSec: meta.durationSec,
    frameUrls: meta.frameUrls,
    frameCount: meta.frameCount
  };
}

async function saveAndMaybeForwardLocalChatAttachment({ buf, mimeType, fileName }) {
  const localHostInfo = getSwarmHostProxyTarget();
  if (localHostInfo?.target) {
    try {
      const qs = new URLSearchParams({ name: fileName, mimeType });
      const fwdRes = await peerFetch(localHostInfo.target, `/api/chat/attachments/upload?${qs.toString()}`, {
        method: 'POST',
        headers: {
          'x-tunlink-chat-proxy': '1',
          'content-type': mimeType,
          'x-attachment-mime': mimeType,
          'x-attachment-name': encodeURIComponent(fileName)
        },
        body: buf,
        timeoutMs: 90000
      });
      const fwdData = await safeParseJsonResponse(fwdRes);
      if (fwdRes.ok && fwdData?.attachment) {
        return fwdData.attachment;
      }
    } catch {}
  }
  return saveChatAttachmentBuffer({ buf, mimeType, rawName: fileName });
}

async function extractVideoKeyframesWithFfmpeg(videoBuf, ext, id, maxFrames = 4) {
  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-ff-'));
  try {
    const tmpVideoPath = path.join(scratchDir, `${id}.${ext || 'mp4'}`);
    fs.writeFileSync(tmpVideoPath, videoBuf, { mode: 0o600 });
    const env = getEnhancedEnv();
    let durationSec = 0;
    try {
      const { stdout } = await execFileAsync(
        'ffprobe',
        ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', tmpVideoPath],
        { env, timeout: 6000 }
      );
      durationSec = Math.max(0, Number(String(stdout || '').trim()) || 0);
    } catch {}
    const outFiles = [];
    const stamps = durationSec >= 1.5
      ? [0.1, 0.35, 0.6, 0.85].slice(0, maxFrames).map((r) => Math.max(0.1, Number((durationSec * r).toFixed(2))))
      : [0];
    for (let i = 0; i < stamps.length; i += 1) {
      const frameName = `${id}-frame-${i}.jpg`;
      const tmpFramePath = path.join(scratchDir, frameName);
      await execFileAsync(
        'ffmpeg',
        ['-y', '-ss', String(stamps[i]), '-i', tmpVideoPath, '-vframes', '1', '-vf', 'scale=\'min(960,iw)\':-2', '-q:v', '4', tmpFramePath],
        { env, timeout: 10000 }
      );
      if (fs.existsSync(tmpFramePath)) {
        const fBuf = fs.readFileSync(tmpFramePath);
        if (fBuf.length > 0) {
          chatMediaVault.writeMediaFile(frameName, fBuf);
          if (outFiles.length === 0) chatMediaVault.writeMediaFile(`${id}-thumb.jpg`, fBuf);
          outFiles.push({ fileName: frameName, timestampSec: stamps[i] });
        }
      }
    }
    return { durationSec, frames: outFiles };
  } catch {
    return { durationSec: 0, frames: [] };
  } finally {
    try { fs.rmSync(scratchDir, { recursive: true, force: true }); } catch {}
  }
}

async function loadChatAttachmentsAsImages(attachments = []) {
  const out = [];
  const MAX_PARTS = 6;
  const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
  for (const att of (Array.isArray(attachments) ? attachments : [])) {
    if (out.length >= MAX_PARTS) break;
    const safeId = sanitizeChatAttachmentId(att?.id);
    if (!safeId) continue;
    const meta = readAttachmentMeta(safeId);
    if (!meta) continue;
    if (meta.kind === 'image' && meta.fileName) {
      const buf = chatMediaVault.readMediaFile(meta.fileName, meta._dir || null);
      if (!buf || buf.length === 0 || buf.length > MAX_IMAGE_BYTES) continue;
      out.push({
        attachmentId: safeId,
        kind: 'image',
        label: meta.name || safeId,
        mimeType: meta.mimeType || 'image/jpeg',
        base64: buf.toString('base64')
      });
    } else if (meta.kind === 'video' && Array.isArray(meta.frameFiles)) {
      for (const f of meta.frameFiles) {
        if (out.length >= MAX_PARTS) break;
        const fName = typeof f === 'string' ? f : f?.fileName;
        if (!fName) continue;
        const buf = chatMediaVault.readMediaFile(path.basename(fName), meta._dir || null);
        if (!buf || buf.length === 0 || buf.length > MAX_IMAGE_BYTES) continue;
        const tsLabel = typeof f === 'object' && f?.timestampSec != null ? ` @ ${Number(f.timestampSec).toFixed(1)}s` : '';
        out.push({
          attachmentId: safeId,
          kind: 'video-frame',
          label: `${meta.name || safeId}${tsLabel}`,
          mimeType: 'image/jpeg',
          base64: buf.toString('base64')
        });
      }
    }
  }
  return out;
}

function serveChatAttachmentBuffer(req, res, plainBuf, mimeType) {
  const total = plainBuf.length;
  const rangeHdr = String(req.headers.range || '').trim();
  const baseHeaders = {
    'Content-Type': mimeType || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store, no-cache, must-revalidate',
    'Pragma': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    ...(res.__tunlinkCorsHeaders || {})
  };
  if (rangeHdr) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHdr);
    if (m) {
      let start = m[1] ? Number(m[1]) : 0;
      let end = m[2] ? Number(m[2]) : total - 1;
      if (!m[1] && m[2]) {
        start = Math.max(0, total - Number(m[2]));
        end = total - 1;
      }
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
        res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` });
        return res.end();
      }
      end = Math.min(end, total - 1);
      res.writeHead(206, {
        ...baseHeaders,
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': end - start + 1
      });
      return res.end(plainBuf.subarray(start, end + 1));
    }
  }
  res.writeHead(200, {
    ...baseHeaders,
    'Content-Length': total
  });
  return res.end(plainBuf);
}

const swarm = new SwarmOrchestrator({
  helpRequests,
  getConfig: () => config,
  getLinkedNodes: () => getLinkedNodes(),
  resolveTarget: (nodeId, projectId) => findLinkedTarget(nodeId, projectId),
  peerAuthHeaders,
  peerFetch,
  switchNodeModel: switchNodeModelShared,
  resolveChatAttachmentImages: loadChatAttachmentsAsImages,
  aiPool,
  cloudHub,
  ecosystem,
  modelLab,
  modelCatalog,
  workflowEngine,
  localAiSkills,
  obsidianVault,
  feedbackForum,
  authAssist,
  browserAgent,
  cliAutoPilot,
  learningSignals,
  localMemory,
  loraTrainer,
  readAccountOtpFn: readAccountOtpInternal,
  getVmClusterOverview,
  runVmClusterOperation,
  getToolsStatus: () => getToolsStatus(),
  pouw: pouwSystem.engine,
  onJobFinished: (job) => {
    if (chatMediaVault.getPolicy().deleteAfterAiRead && Array.isArray(job?.attachments) && job.attachments.length > 0) {
      const ids = job.attachments.map((a) => a?.id).filter(Boolean);
      if (ids.length > 0) {
        try { chatMediaVault.cleanup({ mode: 'ids', attachmentIds: ids }); } catch {}
      }
    }
    dailyTasks?.onSwarmJobFinished(job);
    chatBridge?.mirrorWebReply({
      sender: job?.sender || 'Web Chat',
      instruction: job?.instruction || '',
      reply: job?.finalSummary || ''
    });
  },
  callMeshExternalApi,
  callMeshGenerateImage,
  runAndroidGemini: async ({ prompt, nodeId = '', mode = 'text', newChat = false } = {}) =>
    runAndroidGeminiWorker({
      prompt,
      nodeId,
      mode,
      newChat,
      getLinkedNodes: () => getLinkedNodes(),
      findLinkedTarget: (nid, hint) => resolveTarget(nid, hint),
      peerFetch,
      saveImageFn: saveGeneratedImageBuffer
    }),
  matrix,
  worklog
});
dailyTasks = new DailyTaskManager({
  getConfig: () => config,
  getLinkedNodes: () => getLinkedNodes(),
  swarm,
  matrix,
  aiPool,
  modelCatalog,
  selfEvolve: () => selfEvolve,
  worklog
});
chatBridge = new ChatBridgeManager({
  getConfig: () => config,
  swarm,
  ecosystem,
  cloudHub,
  selfEvolve: () => selfEvolve,
  getLinkedNodes: () => getLinkedNodes()
});

const swarmAlliance = new SwarmAllianceManager({
  dataDir: DATA_DIR,
  rootDir: ROOT_DIR,
  getConfig: () => config,
  getAppVersion: () => APP_VERSION,
  getPublicUrl: () => tunnel.getActivePublicUrl(),
  isTunnelAvailable: () => Boolean(tunnel.cloudflaredAvailable),
  startQuickTunnel: () => tunnel.startQuickTunnel(),
  getLinkedNodes: () => getLinkedNodes(),
  getAiPoolState: () => aiPool.getPublicState(),
  callExternalApi: (args) => callMeshExternalApi(args),
  callLocalOllama: async ({ model, messages, targetNodeId = '', maxTokens = 8192 }) => {
    const reqBody = {
      model: model || config.activeModel || config.defaultModel,
      messages,
      stream: false,
      options: {
        temperature: 0.2,
        num_predict: Math.max(256, Math.min(16384, Number(maxTokens) || 4096))
      }
    };
    let data = null;
    if (targetNodeId && targetNodeId !== config.nodeId) {
      const resolved = findLinkedTarget(targetNodeId);
      if (resolved && !resolved.isSelf) {
        const res = await peerFetch(resolved, '/api/ai/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(reqBody),
          signal: AbortSignal.timeout(160000)
        });
        data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Remote Ollama error (${res.status})`);
      }
    }
    if (!data) {
      const base = String(config.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
      const res = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reqBody),
        signal: AbortSignal.timeout(160000)
      });
      data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Local Ollama error (${res.status})`);
    }
    return {
      content: data.message?.content || data.choices?.[0]?.message?.content || '',
      promptTokens: Number(data.prompt_eval_count || 0),
      completionTokens: Number(data.eval_count || 0),
      model: data.model || reqBody.model
    };
  },
  runCliEngine: async ({ engine, prompt, model = '' }) => {
    // Runs in an empty sandbox temp dir (never inside user projects) — only reachable when owner explicitly unlocks paid CLIs
    const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-alliance-'));
    try {
      const res = await runCliAgent({ engine, instruction: prompt, cwd: sandboxDir, timeoutMs: 160000, model });
      return { output: res?.output || res?.stdout || '' };
    } finally {
      try { fs.rmSync(sandboxDir, { recursive: true, force: true }); } catch {}
    }
  },
  getLiveTelemetry: () => getLiveTelemetry(),
  isLocalSwarmBusy: () => {
    const activeSwarm = (swarm.jobs || []).some((j) => j && ['planning', 'running', 'syncing', 'verifying'].includes(j.status));
    let activeFlows = false;
    try { activeFlows = Number(matrix.getSnapshot([], null)?.activeCount || 0) > 0; } catch {}
    return activeSwarm || activeFlows;
  },
  matrix
});
swarm.setSwarmAlliance(swarmAlliance);

const externalApi = new ExternalApiManager({
  dataDir: DATA_DIR,
  getConfig: () => config
});

const swarmLedger = new SwarmCrdtLedger({
  dataDir: DATA_DIR,
  nodeId: config.nodeId
});

const wsEventHub = new WsEventHub({
  nodeId: config.nodeId,
  getTelemetry: async () => ({
    nodeId: config.nodeId,
    nodeName: config.nodeName,
    version: APP_VERSION,
    power: getSystemPowerStatus(),
    ledger: swarmLedger.getSummary(),
    cache: externalApi.responseCache?.getStats?.() || null,
    telemetry: getLiveTelemetry()
  })
});

// =========================================================
// TunLink Connect & Integration Hub
// API keys per app + OpenAI-compatible /v1 + connectors + /hub studio.
// =========================================================
function hubMessagesInstruction(messages = []) {
  const list = Array.isArray(messages) ? messages : [];
  const lastUser = [...list].reverse().find((m) => String(m?.role || '') === 'user');
  const text = String(lastUser?.content ?? list[list.length - 1]?.content ?? '');
  return text.slice(0, 6000);
}

const hubNasSyncLast = new Map();
const hubNasSyncTimers = new Map();
function syncHubFileToNas(fileName, data) {
  // NAS sync is optional and best effort: only when a WebDAV drive is enabled.
  const now = Date.now();
  const last = hubNasSyncLast.get(fileName) || 0;
  if (now - last < 15000) {
    if (!hubNasSyncTimers.has(fileName)) {
      const timer = setTimeout(() => {
        hubNasSyncTimers.delete(fileName);
        syncHubFileToNas(fileName, data);
      }, 15000 - (now - last));
      timer.unref?.();
      hubNasSyncTimers.set(fileName, timer);
    }
    return;
  }
  hubNasSyncLast.set(fileName, now);
  Promise.resolve()
    .then(async () => {
      const drives = (cloudHub?.vault?.drives || []).filter(
        (d) => d && d.kind === 'nas-webdav' && d.enabled !== false && d.webdavUrl
      );
      for (const drive of drives) {
        await cloudHub.writeDriveFile(
          drive.id,
          {
            relPath: `TunLink-Hub/${fileName}`,
            content: JSON.stringify(data, null, 2),
            mimeType: 'application/json; charset=utf-8'
          },
          { caller: 'user' }
        );
      }
    })
    .catch((err) => console.warn(`[Hub] NAS sync ${fileName} lỗi: ${err.message}`));
}

const integrationHub = createIntegrationHub({
  dataDir: DATA_DIR,
  publicDir: PUBLIC_DIR,
  version: APP_VERSION,
  hubName: config.nodeName || 'TunLink Hub',
  onSync: syncHubFileToNas,
  logger: console,
  isAdmin: (req) => getWebAuthContext(req, '/api/hub').ok,
  listModels: async () => {
    const nodes = await getLinkedNodes().catch(() => []);
    const roster = buildAiRoster(nodes);
    const out = [];
    const seen = new Set();
    const push = (id, owner) => {
      const clean = String(id || '').trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      out.push({ id: clean, owned_by: owner || 'tunlink-swarm' });
    };
    for (const node of roster) {
      const slot = node.slot || '';
      for (const model of node.models || []) {
        push(model, node.nodeName);
        if (slot) push(`node/${slot}/${model}`, node.nodeName);
      }
      for (const model of [...(node.strataModels || []), ...(node.basaltModels || []), ...(node.magnitudeModels || [])]) {
        push(model, node.nodeName);
      }
      if ((node.engines || []).includes('external-api')) push('api/auto', 'tunlink-api-pool');
    }
    return out;
  },
  generate: async ({ messages = [], route = {}, signal = null, onDelta = null } = {}) => {
    const nodes = await getLinkedNodes().catch(() => []);
    const roster = buildAiRoster(nodes);
    const instruction = hubMessagesInstruction(messages);
    let targetNodeId = '';
    let model = String(route?.model || '').trim();

    if (route?.slot) {
      try {
        const { slotToNode } = syncNodeSlots(config, saveConfig);
        targetNodeId = slotToNode[String(route.slot)] || '';
      } catch {}
    }

    if (model) {
      const owner = roster.find(
        (n) => (n.models || []).some((m) => String(m).toLowerCase() === model.toLowerCase())
      );
      if (owner) targetNodeId = targetNodeId || owner.nodeId;
    }

    if (!targetNodeId) {
      const mode =
        route?.mode === 'speed_first'
          ? 'speed_first'
          : route?.mode === 'quality_first'
            ? 'quality_first'
            : 'auto_smart';
      const pick = selectBestLocalModelAcrossMesh({
        instruction,
        roster,
        categoryOverride: route?.category || '',
        rotation: { mode, allowCrossNode: true }
      });
      if (pick?.recommended) {
        targetNodeId = pick.recommended.nodeId;
        if (!model) model = pick.recommended.model || '';
      }
    }

    if (!targetNodeId) {
      const self = nodes.find((n) => n.isSelf) || nodes.find((n) => n.online) || null;
      if (!self) throw new Error('Swarm chưa có máy nào online để xử lý request.');
      targetNodeId = self.nodeId;
      model = model || self.activeModel || self.ollama?.models?.[0]?.name || config.activeModel || config.defaultModel || '';
    }

    const res = await swarm.callNodeAi({
      targetNodeId,
      engine: 'local-ai',
      model,
      messages,
      prompt: instruction,
      signal,
      onDelta
    });
    return {
      reply: res?.reply || '',
      model: res?.model || model || '',
      servedBy: res?.nodeName || targetNodeId,
      nodeId: res?.nodeId || targetNodeId,
      engine: res?.engine || 'local-ai'
    };
  }
});

const remoteKeyRouteCache = new Map();

/**
 * Look up which online peer owns an External API key hash so keys created on a remote node
 * (e.g. per-machine keys or unsynced keys) still work transparently on the Hub gateway.
 */
async function findRemoteOwnerByKeyHash(keyHash) {
  const cleanHash = String(keyHash || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanHash)) return null;

  const cached = remoteKeyRouteCache.get(cleanHash);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) {
    const resolved = findLinkedTarget(cached.nodeId, null);
    if (resolved?.node?.online || agentTunnel.hasSession(cached.nodeId)) {
      return cached;
    }
    remoteKeyRouteCache.delete(cleanHash);
  }

  const allNodes = await getLinkedNodes().catch(() => []);
  const peers = (Array.isArray(allNodes) ? allNodes : []).filter(
    (n) => n && !n.isSelf && n.nodeId && (n.online || agentTunnel.hasSession(n.nodeId))
  );
  if (peers.length === 0) return null;

  const settled = await Promise.allSettled(
    peers.map(async (peer) => {
      const resolved = findLinkedTarget(peer.nodeId, null);
      if (!resolved || resolved.isSelf) return null;
      const r = await peerFetch(resolved, '/api/peer-ai/ext-api/lookup-key-hash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        timeoutMs: 2500,
        body: JSON.stringify({ keyHash: cleanHash })
      });
      if (!r.ok) return null;
      const d = await readJsonSafe(r);
      if (d?.ok && d.found) {
        return {
          nodeId: peer.nodeId,
          nodeName: d.ownerNodeName || peer.nodeName || peer.nodeId,
          syncedFromPeer: Boolean(d.key?.syncedFromPeer),
          enabled: d.key?.enabled !== false,
          at: Date.now()
        };
      }
      return null;
    })
  );

  const hits = settled
    .map((s) => (s.status === 'fulfilled' ? s.value : null))
    .filter((h) => h && h.enabled);
  const chosen = hits.find((h) => !h.syncedFromPeer) || hits[0] || null;
  if (chosen) {
    remoteKeyRouteCache.set(cleanHash, chosen);
    if (remoteKeyRouteCache.size > 256) {
      const oldestKey = remoteKeyRouteCache.keys().next().value;
      if (oldestKey) remoteKeyRouteCache.delete(oldestKey);
    }
  }
  return chosen;
}

/**
 * Proxy an External API (/v1/*) HTTP request cleanly to another node over HTTP or WS tunnel,
 * without leaking browser cookies or internal control headers.
 */
async function forwardExternalV1ToNode(targetNodeId, { req, res, v1Path, search = '', clientIp = '', extraHeaders = {} }) {
  const resolved = findLinkedTarget(targetNodeId, null);
  const hasWs = Boolean(agentTunnel.hasSession(targetNodeId));
  if (!resolved || resolved.isSelf || !resolved.node?.online || (!resolved.baseUrl && !hasWs)) {
    return false;
  }

  if ((!resolved.baseUrl || resolved.baseUrl.startsWith('agent-ws://') || resolved.node?.routeType === 'agent-ws') && hasWs) {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const rawBody = chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : undefined;
    const wsHeaders = { ...extraHeaders };
    if (req.headers['content-type']) wsHeaders['Content-Type'] = req.headers['content-type'];
    if (req.headers.authorization) wsHeaders.Authorization = req.headers.authorization;
    if (req.headers['x-api-key']) wsHeaders['X-API-Key'] = req.headers['x-api-key'];
    if (req.headers['api-key']) wsHeaders['api-key'] = req.headers['api-key'];
    const wsRes = await agentTunnel.fetchLike(targetNodeId, `${v1Path}${search}`, {
      method: req.method,
      headers: wsHeaders,
      body: rawBody
    });
    const wsText = await wsRes.text();
    res.writeHead(wsRes.status || 200, {
      'Content-Type': wsRes.headers?.get?.('content-type') || 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(wsText);
    return true;
  }

  await proxyPeerSlotRequest({
    req,
    res,
    targetBaseUrl: resolved.baseUrl,
    targetApiPath: v1Path,
    search,
    clientIp,
    stripInternalHeaders: true,
    extraHeaders
  });
  return true;
}

const customizations = new CustomizationManager({
  dataDir: DATA_DIR,
  callAiFn: async (promptText) =>
    swarm.callNodeAi({
      targetNodeId: config.leadAi?.nodeId || config.nodeId,
      engine: config.leadAi?.engine || 'local-ai',
      model: config.leadAi?.model || config.activeModel || '',
      prompt: promptText
    })
});

const remoteScreenPulseMap = new Map();

function buildMatrixExtras(nodes = [], ecosystemState = null) {
  const { nodeToSlot } = syncNodeSlots(config, null);
  const activeSwarmId = getActiveSwarmId(config);
  const swarms = listSwarmViews(config, nodes);
  const activeSwarm = swarms.find((s) => s.swarmId === activeSwarmId) || swarms[0] || null;
  const extState = externalApi.getPublicState();
  const extKeys = extState.keys || [];
  let allianceJoined = false;
  try {
    allianceJoined = Boolean(swarmAlliance.state?.joined);
  } catch {}
  let quotaGraph = null;
  try {
    quotaGraph = aiPool.buildCliQuotaGraph({ nodes, ecosystemState });
  } catch {}
  let privateGroups = [];
  try {
    privateGroups = (swarmAlliance.getPrivateGroupsList() || []).map((g) => ({
      groupId: g.groupId,
      name: g.name,
      active: Boolean(g.active),
      memberCount: g.memberCount || 0
    }));
  } catch {}
  let requestSources = null;
  try {
    requestSources = swarmAlliance.getRequestSourceStats();
    const liveSources = matrix.getSourceStats();
    for (const key of Object.keys(requestSources)) {
      const live = liveSources[key];
      if (live) {
        requestSources[key].sessionCount = live.count;
        requestSources[key].lastAt = live.lastAt || requestSources[key].lastAt;
        requestSources[key].lastPeer = live.lastPeer || requestSources[key].lastPeer;
        requestSources[key].lastModel = live.lastModel || requestSources[key].lastModel;
        requestSources[key].running = Math.max(Number(requestSources[key].running || 0), Number(live.running || 0));
      }
    }
  } catch {}
  let envSummary = null;
  try {
    const chState = cloudHub.getPublicState();
    envSummary = {
      nasDrives: (chState?.nasDrives || []).length,
      vmTotal: Array.isArray(nodes) ? nodes.reduce((acc, x) => acc + Number(x?.vms?.length || 0), 0) : 0
    };
  } catch {}
  return {
    nodeToSlot,
    activeSwarmId,
    activeSwarmName: activeSwarm?.name || `Swarm của ${config.nodeName}`,
    swarms: swarms.map((s) => ({
      swarmId: s.swarmId,
      name: s.name,
      role: s.role,
      active: s.swarmId === activeSwarmId,
      onlineCount: s.onlineCount,
      memberCount: s.memberCount
    })),
    allianceJoined,
    privateGroups,
    requestSources,
    ecosystemState,
    quotaGraph,
    leadAi: config.leadAi || null,
    envSummary,
    activeJobs: (swarm.jobs || [])
      .filter((j) => j && ['planning', 'running', 'reviewing', 'syncing', 'verifying'].includes(j.status))
      .slice(0, 12)
      .map((j) => ({
        id: j.id,
        status: j.status,
        prompt: String(j.prompt || '').slice(0, 180),
        createdAt: j.createdAt || null,
        leadNodeId: j.leadAi?.nodeId || j.leadNodeId || '',
        leadEngine: j.leadAi?.engine || '',
        leadModel: j.leadAi?.model || '',
        subtasks: (j.subtasks || [])
          .filter((s) => s && (s.status === 'running' || s.status === 'pending'))
          .map((s) => ({
            id: s.id,
            title: String(s.title || s.prompt || '').slice(0, 140),
            status: s.status,
            nodeId: s.nodeId || '',
            engine: s.engine || '',
            model: s.model || ''
          }))
      })),
    worldGateway: {
      enabled: extState.settings?.enabled !== false,
      keysCount: extKeys.length,
      activeKeysCount: extKeys.filter((k) => k.enabled !== false).length,
      todayRequests: extKeys.reduce((acc, k) => acc + (k.stats?.todayRequests || 0), 0),
      publicUrl: tunnel.getActivePublicUrl() || ''
    }
  };
}

function resolvePreferredGatewayOrigins(req = null) {
  const port = config.httpPort || 48788;
  const localOrigin = `http://127.0.0.1:${port}`;
  const lanIp = getPrimaryLanIp();
  const lanOrigin = lanIp ? `http://${lanIp}:${port}` : localOrigin;
  let publicOrigin = String(tunnel.getActivePublicUrl() || '').replace(/\/+$/, '');
  if (!publicOrigin && req?.headers?.host) {
    const rawHost = String(req.headers.host).trim();
    const isLocalHost = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(rawHost);
    if (!isLocalHost) {
      const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || (req.socket?.encrypted ? 'https' : 'http');
      publicOrigin = `${proto}://${rawHost}`;
    }
  }
  const preferredOrigin = publicOrigin || lanOrigin || localOrigin;
  return { localOrigin, lanOrigin, publicOrigin, preferredOrigin };
}

async function buildExternalApiEndpoints(req = null) {
  const { slotToNode, nodeToSlot } = syncNodeSlots(config, saveConfig);
  const { localOrigin, lanOrigin, publicOrigin, preferredOrigin } = resolvePreferredGatewayOrigins(req);
  const activeSwarmId = getActiveSwarmId(config);
  const allNodes = await getLinkedNodes();
  const swarmNodes = allNodes.filter((n) => n.isSelf || isNodeInSwarm(config, n.nodeId, activeSwarmId));

  const machines = swarmNodes.map((n) => {
    const slot = nodeToSlot[n.nodeId] || (n.isSelf ? 1 : null);
    const peerCfg = n.isSelf ? null : config.trustedPeers?.[n.nodeId];
    const directOrigin = n.isSelf
      ? lanOrigin
      : getPeerBaseUrl(n, peerCfg);
    const directV1 = directOrigin && !directOrigin.startsWith('agent-ws://') ? `${directOrigin}/v1` : '';
    const hubSlotV1 = slot ? `${preferredOrigin}/${slot}/v1` : '';
    const publicSlotV1 = publicOrigin && slot ? `${publicOrigin}/${slot}/v1` : '';
    return {
      nodeId: n.nodeId,
      nodeName: n.nodeName || n.nodeId,
      slot,
      isSelf: Boolean(n.isSelf),
      online: Boolean(n.online),
      platform: n.platform || '',
      gpu: n.gpu?.name || 'CPU',
      vramGb: Number(n.gpu?.vramGb || 0),
      models: (n.ollama?.models || []).map((m) => m.name),
      modelsCount: (n.ollama?.models || []).length,
      engines: {
        ollama: Boolean(n.ollama?.available),
        magnitude: Boolean(n.magnitude?.available),
        strata: Boolean(n.strata?.available),
        basalt: Boolean(n.basalt?.available)
      },
      magnitudeModels: (n.magnitude?.models || []).map((m) => m.name).filter(Boolean),
      directV1Url: directV1,
      hubSlotV1Url: hubSlotV1,
      publicSlotV1Url: publicSlotV1,
      preferredV1Url: publicSlotV1 || directV1 || hubSlotV1 || `${preferredOrigin}/v1`
    };
  });

  const totalSwarmVramGb = Math.round(
    machines.filter((m) => m.online).reduce((acc, m) => acc + Number(m.vramGb || 0), 0) * 10
  ) / 10;

  return {
    localV1Url: `${localOrigin}/v1`,
    lanV1Url: `${lanOrigin}/v1`,
    publicV1Url: publicOrigin ? `${publicOrigin}/v1` : '',
    swarmV1Url: `${preferredOrigin}/v1`,
    totalSwarmVramGb,
    slotToNode,
    nodeToSlot,
    machines
  };
}

let cachedStorageStats = { at: 0, data: null };

function getStorageStats(force = false) {
  const now = Date.now();
  const mediaStats = chatMediaVault.getStats();
  if (!force && cachedStorageStats.data && now - cachedStorageStats.at < 5000) {
    return {
      ...cachedStorageStats.data,
      totalBytes: (cachedStorageStats.data._baseTotalBytes || 0) + (mediaStats.totalBytes || 0),
      sizes: {
        ...cachedStorageStats.data.sizes,
        chatMedia: mediaStats.totalBytes || 0
      },
      counts: {
        worklog: worklog.entries.length,
        tasks: history.length,
        filesLog: filesLog.length,
        chat: swarm.chatMessages.length,
        jobs: swarm.jobs.length,
        bus: swarm.busMessages.length,
        notes: bridge.notes.length,
        chatMedia: mediaStats.attachmentCount || 0
      },
      mediaStorage: mediaStats
    };
  }
  const files = {
    worklog: WORKLOG_PATH,
    tasks: HISTORY_PATH,
    filesLog: FILES_LOG_PATH,
    chat: path.join(DATA_DIR, 'chat.messages.json'),
    jobs: path.join(DATA_DIR, 'swarm.jobs.json'),
    bus: path.join(DATA_DIR, 'aibus.messages.json'),
    notes: path.join(DATA_DIR, 'notes.history.json')
  };
  const sizes = {};
  let baseTotalBytes = 0;
  for (const [k, fp] of Object.entries(files)) {
    const sz = getFileSizeSafe(fp);
    sizes[k] = sz;
    baseTotalBytes += sz;
  }
  sizes.chatMedia = mediaStats.totalBytes || 0;
  const totalBytes = baseTotalBytes + (mediaStats.totalBytes || 0);
  const stats = {
    _baseTotalBytes: baseTotalBytes,
    totalBytes,
    sizes,
    counts: {
      worklog: worklog.entries.length,
      tasks: history.length,
      filesLog: filesLog.length,
      chat: swarm.chatMessages.length,
      jobs: swarm.jobs.length,
      bus: swarm.busMessages.length,
      notes: bridge.notes.length,
      chatMedia: mediaStats.attachmentCount || 0
    },
    retention: {
      enabled: Boolean(config.logRetention?.enabled),
      days: Number(config.logRetention?.days) || 14,
      lastCleanupAt: config.logRetention?.lastCleanupAt || null
    },
    mediaStorage: mediaStats
  };
  cachedStorageStats = { at: now, data: stats };
  return stats;
}

function runStorageCleanup({ mode = 'retention', days = null } = {}) {
  const beforeStats = getStorageStats(true);
  const removed = { worklog: 0, tasks: 0, filesLog: 0, chat: 0, jobs: 0, bus: 0, notes: 0, chatMedia: 0 };

  if (mode === 'clear-worklog') {
    removed.worklog = worklog.clearAll();
  } else if (mode === 'clear-media') {
    const mRes = chatMediaVault.cleanup({ mode: 'all' });
    removed.chatMedia = mRes.removedAttachments || 0;
  } else if (mode === 'clear-all') {
    removed.worklog = worklog.clearAll();
    removed.tasks = history.length;
    history = [];
    saveHistory(history);
    removed.filesLog = filesLog.length;
    filesLog = [];
    saveFilesLog(filesLog);
    const sw = swarm.clearAllLogs();
    removed.chat = sw.chat;
    removed.jobs = sw.jobs;
    removed.bus = sw.bus;
    removed.notes = bridge.clearNotes();
    matrix.clearHistory();
    const mRes = chatMediaVault.cleanup({ mode: 'all' });
    removed.chatMedia = mRes.removedAttachments || 0;
  } else {
    const keepDays = [7, 14, 30].includes(Number(days))
      ? Number(days)
      : (Number(config.logRetention?.days) || 14);
    const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000;
    const keepFresh = (item) => {
      const ts = new Date(item?.createdAt || item?.startedAt || 0).getTime();
      return !ts || ts >= cutoff;
    };

    removed.worklog = worklog.pruneOlderThanDays(keepDays);
    const hBefore = history.length;
    history = history.filter(keepFresh);
    removed.tasks = hBefore - history.length;
    if (removed.tasks > 0) saveHistory(history);

    const fBefore = filesLog.length;
    filesLog = filesLog.filter(keepFresh);
    removed.filesLog = fBefore - filesLog.length;
    if (removed.filesLog > 0) saveFilesLog(filesLog);

    const sw = swarm.pruneOlderThanDays(keepDays);
    removed.chat = sw.chat;
    removed.jobs = sw.jobs;
    removed.bus = sw.bus;
    removed.notes = bridge.pruneOlderThanDays(keepDays);
    const mRes = chatMediaVault.cleanup({ mode: 'policy' });
    removed.chatMedia = mRes.removedAttachments || 0;
  }

  config.logRetention = {
    enabled: Boolean(config.logRetention?.enabled),
    days: Number(config.logRetention?.days) || 14,
    lastCleanupAt: new Date().toISOString()
  };
  saveConfig(config);

  const afterStats = getStorageStats(true);
  const freedBytes = Math.max(0, beforeStats.totalBytes - afterStats.totalBytes);
  const totalRemoved = Object.values(removed).reduce((a, b) => a + b, 0);
  return { ok: true, mode, removed, totalRemoved, freedBytes, storage: afterStats };
}

const webAuth = new WebAuthManager({
  getConfig: () => config,
  saveConfig
});

function getWebAuthContext(req, currentPath = '') {
  const dev = webAuth.verifySessionCookie(req, currentPath);
  if (dev) {
    return { ok: true, isLocal: isLocalRequest(req), authMethod: 'device', device: dev, deviceId: dev.id };
  }
  if (isLocalRequest(req)) {
    return { ok: true, isLocal: true, authMethod: 'localhost', device: null, deviceId: null };
  }
  // Paired machines on the home LAN (the owner's desktop app) keep full web
  // access without a password even when the hub LAN IP changes, so the 1-year
  // session cookie is never required from the origin that moved. This does NOT
  // grant remote-control permission: peerNodeId stays null so the control ACL
  // still applies to every machine action.
  if (
    String(req.headers['x-tunlink-tunneled-peer'] || '') !== '1' &&
    String(req.headers['x-tunlink-portal-proxy'] || '') !== '1'
  ) {
    const trustedLan = findTrustedLanPeer(config, normalizeIp(req.socket?.remoteAddress || ''));
    if (trustedLan) {
      return {
        ok: true,
        isLocal: false,
        authMethod: 'trusted-lan',
        device: null,
        deviceId: null,
        peerNodeId: null,
        homeLan: true
      };
    }
  }
  // Authenticated Hub-to-Peer slot settings proxy (verified by mutual sharedSecret, strictly limited to per-machine settings paths)
  if (
    String(req.headers['x-tunlink-portal-proxy'] || '') === '1' &&
    isAllowedPortalSlotApiPath(currentPath)
  ) {
    const peerAuth = authenticatePeer(req);
    if (peerAuth.ok && !peerAuth.isLocal) {
      // POST /api/control-acl/grant enforces verifyControlPin + rate limiting inside the handler
      // (canExposeOwnPin(req) is always false when x-tunlink-portal-proxy === '1').
      const skipControlPrecheck = req.method === 'POST' && currentPath === '/api/control-acl/grant';
      if (!skipControlPrecheck) {
        const perm = checkRequestControlPermission(config, req, peerAuth);
        if (!perm.allowed) {
          return {
            ok: false,
            isLocal: false,
            authMethod: 'peer-portal',
            controlDenied: true,
            peerNodeId: peerAuth.peerNodeId,
            peer: peerAuth.peer
          };
        }
      }
      return { ok: true, isLocal: false, authMethod: 'peer-portal', device: null, deviceId: null, peerNodeId: peerAuth.peerNodeId };
    }
  }
  return { ok: false, isLocal: false, authMethod: null, device: null, deviceId: null };
}

function isSwarmPeerAuthorized(req) {
  const peerAuth = authenticatePeer(req);
  if (!peerAuth?.ok) return false;
  if (peerAuth.isLocal) return true;
  const peerId = String(peerAuth.peerNodeId || '').trim();
  if (!peerId || isBlocked(peerId)) return false;
  const activeSwarmId = getActiveSwarmId(config);
  if (isNodeInSwarm(config, peerId, activeSwarmId)) return true;
  return Boolean(config.trustedPeers?.[peerId]);
}

function getSwarmHostProxyTarget() {
  ensureSwarmState(config);
  const activeSwarmId = getActiveSwarmId(config);
  const localNodes = [
    { nodeId: config.nodeId, nodeName: config.nodeName, isSelf: true, online: true, publicUrl: config.publicUrl || '' },
    ...discovery.getTrustedNodes()
  ];
  const hostNodeId = resolveSwarmHostNodeId(config, activeSwarmId, localNodes);
  if (!hostNodeId || hostNodeId === config.nodeId) return null;
  const target = findLinkedTarget(hostNodeId, null);
  const hostName = target?.node?.nodeName || config.trustedPeers?.[hostNodeId]?.nodeName || config.swarms?.[activeSwarmId]?.hubNodeName || hostNodeId;
  return { hostNodeId, hostName, target };
}

let hostSwarmSummaryCache = { at: 0, hostNodeId: '', data: null };
async function fetchHostSwarmSummaryCached(hostInfo) {
  if (!hostInfo?.target || !hostInfo.hostNodeId) return null;
  const now = Date.now();
  if (hostSwarmSummaryCache.data && hostSwarmSummaryCache.hostNodeId === hostInfo.hostNodeId && now - hostSwarmSummaryCache.at < 3000) {
    return hostSwarmSummaryCache.data;
  }
  try {
    const r = await peerFetch(hostInfo.target, '/api/chat/state?summary=1', {
      method: 'GET',
      headers: { 'x-tunlink-chat-proxy': '1' },
      timeoutMs: 4000
    });
    if (!r.ok) return null;
    const data = await r.json();
    if (data && typeof data === 'object') {
      hostSwarmSummaryCache = { at: now, hostNodeId: hostInfo.hostNodeId, data };
      return data;
    }
  } catch {}
  return null;
}

function createMobileSessionToken() {
  const exp = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const sig = computeNonceProof(config.mobileSecret, `mobile:${exp}`);
  return `${exp}.${sig}`;
}

function isMobileOrLocalAuthorized(req) {
  if (getWebAuthContext(req).ok) return true;
  const pinHeader = String(req.headers['x-tunlink-pin'] || '').trim();
  if (pinHeader && verifyPassword(pinHeader, config.mobilePin)) return true;
  const cookies = parseCookies(req);
  const tok = cookies.tunlink_mobile_sess || '';
  const [expStr, sig] = tok.split('.');
  const exp = Number(expStr);
  if (!exp || !sig || Date.now() > exp) return false;
  const expected = computeNonceProof(config.mobileSecret, `mobile:${exp}`);
  return verifySecret(sig, expected);
}

const autoPush = new AutoPushManager({
  getConfig: () => config,
  isBusy: () => busyState.busy,
  onVersionBump: (nextVer) => {
    if (nextVer) APP_VERSION = nextVer;
  }
});

const selfEvolve = new SelfEvolveManager({
  getConfig: () => config,
  swarm,
  autoPush,
  cloudHub,
  worklog,
  localMemory,
  onVersionBump: (nextVer) => {
    if (nextVer) APP_VERSION = nextVer;
  }
});

setInterval(() => {
  selfEvolve.checkCanaryWatchdog({ healthOk: true }).catch(() => {});
}, 60_000).unref();

setTimeout(() => {
  if ((localMemory.index?.chunks?.length || 0) === 0) {
    localMemory.reindex({
      vaultDir: obsidianVault?.vaultDir || path.join(DATA_DIR, 'obsidian-vault'),
      learningSignals,
      selfEvolve
    }).catch(() => {});
  }
}, 4000).unref();

const watchdog = new MeshWatchdog({
  getConfig: () => config,
  getLinkedNodes: () => discovery.getTrustedNodes().map((p) => ({ ...p, isSelf: false })),
  peerAuthHeaders,
  peerFetch,
  resolveTarget: (nodeId, projectId) => findLinkedTarget(nodeId, projectId),
  getMobileApkMeta: () => getMobileApkVersionMeta(),
  notifyChannel: (payload) => cloudHub.notifyEvent('watchdog', payload),
  getBusyState: () => busyState,
  clearHungBusyState: () => {
    busyState.busy = false;
    busyState.currentTask = null;
    busyState.startedAt = null;
  },
  getTunnelStatus: () => tunnel.getState(),
  restartTunnel: async () => {
    tunnel.stop();
    await new Promise((r) => setTimeout(r, 600));
    await tunnel.init().catch(() => {});
    const st = tunnel.getState();
    if (!st.cloudflaredAvailable || (st.status !== 'running' && st.status !== 'starting')) {
      return {
        ok: false,
        message: st.lastError || 'Không thể khởi động lại Cloudflare Tunnel.'
      };
    }
    return { ok: true, message: 'Đã khởi động lại Cloudflare Tunnel.' };
  },
  restartTunLink: () => {
    // Exit 75 triggers instant clean restart by launcher.mjs supervisor!
    process.exit(75);
  },
  onIncident: (entry) => {
    if (entry.severity === 'critical' || entry.healed) {
      swarm.postBusMessage({
        from: `Watchdog (${entry.sourceNode})`,
        to: entry.targetNode,
        channel: 'watchdog',
        content: `[${entry.healed ? 'ĐÃ TỰ SỬA' : 'CẢNH BÁO'}] ${entry.issue} → ${entry.action}${entry.detail ? ` (${entry.detail})` : ''}`
      });
    }
  }
});

const logAuditor = new LogAuditor({
  dataDir: DATA_DIR,
  rootDir: ROOT_DIR,
  worklog,
  dailyTasks: () => dailyTasks,
  swarm,
  selfEvolve,
  watchdog
});

const updater = new AutoUpdater({
  getConfig: () => config,
  saveConfig,
  isBusy: () => busyState.busy,
  dataDir: DATA_DIR,
  getAppVersion: () => APP_VERSION,
  getPeerVersions: () => {
    try {
      return discovery
        .getTrustedNodes()
        .filter((n) => n.online && n.version)
        .map((n) => ({ nodeId: n.nodeId, nodeName: n.nodeName || n.nodeId, version: n.version }));
    } catch {
      return [];
    }
  },
  getTunnelSnapshot: () => {
    const tState = tunnel.getState();
    const tMode = config.tunnelMode || 'manual';
    const hasCf = ['named', 'config', 'quick'].includes(tMode) &&
      (tState.status === 'running' || Boolean(config.cfTunnelToken || config.cfTunnelConfig));
    return {
      hadActiveTunnel: Boolean(hasCf),
      tunnelMode: tMode,
      publicUrl: tunnel.getActivePublicUrl() || config.publicUrl || ''
    };
  },
  getHostUpdateSource: async () => {
    const activeId = getActiveSwarmId(config);
    const linked = await getLinkedNodes();
    const hostId = resolveSwarmHostNodeId(config, activeId, linked);
    if (!hostId || hostId === config.nodeId) return null;
    const hostResolved = findLinkedTarget(hostId, null);
    if (!hostResolved || hostResolved.isSelf || !hostResolved.node?.online) return null;
    return {
      nodeId: hostId,
      nodeName: hostResolved.node.nodeName || hostId,
      fetch: (p, init = {}) => peerFetch(hostResolved, p, init)
    };
  },
  onBeforeRestart: async () => {
    discovery.stop();
    agentTunnel.stop();
    autoPush.stop();
    watchdog.stop();
    updater.stop();
    bridge.stop();
    tunnel.stop();
    stopRemoteWorkers();
    clearInterval(claimPoller);
    await new Promise((resolve) => {
      server.close(() => resolve());
      setTimeout(resolve, 1000);
    });
  }
});

// Poll outgoing NAT pairing requests so a machine behind NAT can complete pairing with a public-domain peer
async function pollOutgoingClaims() {
  const list = pairing.getAllOutgoing();
  for (const outReq of list) {
    if (!outReq.targetUrl) continue;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(`${outReq.targetUrl}/api/pair/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reqId: outReq.reqId,
          fromNodeId: config.nodeId,
          halfSecretA: outReq.halfSecretA
        }),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const data = await res.json();
      if (data.status === 'rejected') {
        pairing.deleteOutgoing(outReq.reqId);
        continue;
      }
      if (data.status !== 'approved' || !data.requesterPassword || !data.halfSecretB) continue;

      if (!verifyPassword(data.requesterPassword, config.pairPassword)) {
        // Inform remote peer that password entered for THIS machine was wrong
        fetch(`${outReq.targetUrl}/api/pair/claim-error`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reqId: outReq.reqId,
            fromNodeId: config.nodeId,
            halfSecretA: outReq.halfSecretA,
            error: 'Mật khẩu của máy yêu cầu không đúng! Vui lòng nhập lại.'
          })
        }).catch(() => {});
        continue;
      }

      const sharedSecret = deriveSharedSecretLegacy(outReq.halfSecretA, data.halfSecretB, config.nodeId, outReq.targetNodeId);
      const proof = computeNonceProof(sharedSecret, outReq.reqId);

      const finRes = await fetch(`${outReq.targetUrl}/api/pair/finalize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reqId: outReq.reqId,
          fromNodeId: config.nodeId,
          proof
        })
      });
      if (!finRes.ok) continue;

      const isTargetLan = isPrivateLanUrl(outReq.targetUrl);
      const prevSwarmIds = preservePeerSwarmIds(outReq.targetNodeId, ownSwarmId(config));
      config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== outReq.targetNodeId);
      config.trustedPeers[outReq.targetNodeId] = {
        nodeId: outReq.targetNodeId,
        nodeName: data.targetNodeName || outReq.targetNodeName,
        lanIp: isTargetLan ? new URL(outReq.targetUrl).hostname : '',
        httpPort: isTargetLan ? (Number(new URL(outReq.targetUrl).port) || 48788) : 443,
        lanUrl: outReq.targetLanUrl || (isTargetLan ? outReq.targetUrl : ''),
        remoteUrl: outReq.targetRemoteUrl || data.targetPublicUrl || (!isTargetLan ? outReq.targetUrl : ''),
        platform: data.targetPlatform || 'unknown',
        sharedSecret,
        pairedAt: new Date().toISOString(),
        swarmIds: prevSwarmIds
      };
      tagPeerSwarm(config, outReq.targetNodeId, ownSwarmId(config));
      ensureSwarmState(config);
      saveConfig(config);
      pairing.deleteOutgoing(outReq.reqId);
      discovery.syncAll();
    } catch {
      // transient network error, retry next tick
    }
  }
}

async function claimSingleOutgoingJoin(outJoin) {
  if (!outJoin || !outJoin.hubUrl) return { status: 'pending' };
  if (outJoin.status === 'rejected') {
    return { status: 'rejected', error: outJoin.error || 'Chủ Swarm đã từ chối yêu cầu gia nhập.' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(`${outJoin.hubUrl}/api/swarm/join-claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reqId: outJoin.reqId,
        fromNodeId: config.nodeId,
        halfSecretA: outJoin.halfSecretA
      }),
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) return { status: 'pending' };
    const data = await res.json();
    if (data.status === 'rejected') {
      outJoin.status = 'rejected';
      outJoin.error = 'Chủ Swarm đã từ chối yêu cầu gia nhập.';
      pairing.persist();
      return { status: 'rejected', error: outJoin.error };
    }
    if (data.status === 'not_found') {
      return { status: 'not_found' };
    }
    if (data.status !== 'approved' || !data.halfSecretB) {
      return { status: 'pending' };
    }

    const sharedSecret = deriveSharedSecret(outJoin.halfSecretA, data.halfSecretB, config.nodeId, outJoin.hubNodeId);
    const proof = computeNonceProof(sharedSecret, outJoin.reqId);

    const finRes = await fetch(`${outJoin.hubUrl}/api/swarm/join-finalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reqId: outJoin.reqId,
        fromNodeId: config.nodeId,
        proof
      })
    });
    if (!finRes.ok) return { status: 'pending' };

    const isTargetLan = isPrivateLanUrl(outJoin.hubUrl);
    const hubRemoteUrl = data.targetPublicUrl
      ? normalizeEndpointUrl(data.targetPublicUrl)
      : (!isTargetLan ? outJoin.hubUrl : '');
    const hubLanUrl = isTargetLan ? outJoin.hubUrl : '';

    const memberSwarmId = `swarm-${outJoin.hubNodeId}`;
    const prevJoinSwarmIds = preservePeerSwarmIds(outJoin.hubNodeId, memberSwarmId);
    config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== outJoin.hubNodeId);
    config.trustedPeers[outJoin.hubNodeId] = {
      nodeId: outJoin.hubNodeId,
      nodeName: data.targetNodeName || outJoin.hubNodeName,
      lanIp: isTargetLan ? new URL(outJoin.hubUrl).hostname : '',
      httpPort: isTargetLan ? (Number(new URL(outJoin.hubUrl).port) || 48788) : 443,
      lanUrl: hubLanUrl,
      remoteUrl: hubRemoteUrl,
      platform: data.targetPlatform || 'unknown',
      sharedSecret,
      pairedAt: new Date().toISOString(),
      swarmIds: prevJoinSwarmIds
    };
    addMemberSwarm(config, {
      hubNodeId: outJoin.hubNodeId,
      hubNodeName: data.targetNodeName || outJoin.hubNodeName
    });
    ensureSwarmState(config);
    revokePeerControl(config, outJoin.hubNodeId);
    saveConfig(config);
    pairing.deleteJoinOutgoing(outJoin.reqId);
    setTimeout(() => {
      discovery.syncAll();
      desktopTunnelClient.syncPeers();
    }, 500);
    return {
      status: 'joined',
      hubNodeId: outJoin.hubNodeId,
      hubNodeName: data.targetNodeName || outJoin.hubNodeName
    };
  } catch {
    clearTimeout(timer);
    return { status: 'pending' };
  }
}

async function pollOutgoingJoinRequests() {
  const list = pairing.getAllJoinOutgoing();
  for (const outJoin of list) {
    if (!outJoin.hubUrl || outJoin.status === 'rejected') continue;
    try {
      await claimSingleOutgoingJoin(outJoin);
    } catch {
      // retry next tick
    }
  }
}

const claimPoller = setInterval(() => {
  pollOutgoingClaims().catch(() => {});
  pollOutgoingJoinRequests().catch(() => {});
}, 2500);

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Private-Network': 'true',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-TunLink-Node, X-TunLink-Origin-Node, X-TunLink-Pin, X-TunLink-Portal-Proxy, X-TunLink-Chat-Proxy, X-TunLink-Chat-Local, Range, X-File-Name, X-Target-Node, X-Target-Dir, X-Project-Id, X-Sub-Dir',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Expose-Headers': 'X-Screen-Width, X-Screen-Height, X-File-Name',
    ...(res.__tunlinkCorsHeaders || {}),
    ...extraHeaders
  });
  res.end(body);
}

// FIX(iss-fa8fc518): gom việc tạo lỗi validate tham số đầu vào thành lỗi có cấu trúc
// (statusCode=400 + code) để guard 4xx ở catch cuối handleRequestInner trả HTTP 400
// đúng semantics cho client, thay vì 500 + báo lỗi giả. Đây là function declaration
// top-level nên được hoist: dùng được ở mọi nơi trong module, kể cả trước dòng định nghĩa.
function makeBadRequestError(message, code = 'INVALID_PARAM') {
  const err = new Error(String(message || 'Tham số không hợp lệ.'));
  err.statusCode = 400;
  err.code = String(code || 'INVALID_PARAM');
  return err;
}

// FIX(iss-fc3a7ca1): readJsonBody trước đây ném Error thô ('Payload too large' /
// SyntaxError từ JSON.parse) nên body hỏng hoặc quá cỡ luôn bị catch cuối
// handleRequestInner biến thành 500 + selfEvolve.reportIssue(...). Giờ lỗi mang
// statusCode/code rõ ràng để trả 4xx đúng semantics cho client:
//   * 413 PAYLOAD_TOO_LARGE khi vượt maxBytes
//   * 400 INVALID_JSON      khi body không phải JSON hợp lệ
async function readJsonRaw(req, maxBytes = 10 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('Payload too large');
      err.statusCode = 413;
      err.code = 'PAYLOAD_TOO_LARGE';
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function readJsonBody(req, maxBytes = 10 * 1024 * 1024) {
  const raw = await readJsonRaw(req, maxBytes);
  let parsed = {};
  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      const e = new Error('Invalid JSON body: ' + String((err && err.message) || err));
      e.statusCode = 400;
      e.code = 'INVALID_JSON';
      throw e;
    }
  }
  // FIX(iss-d70722dc): chuẩn hoá body cho các endpoint /api/ai-control/* để handler
  // không còn đọc 'nodeId' của undefined (gây 500 ở POST /api/ai-control/emergency-stop).
  return normalizeAiControlTargetBody(req, parsed);
}

async function readStreamLimited(readable, maxBytes = 11 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of readable) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      const err = new Error(`Kích thước file qua Reverse WebSocket vượt giới hạn ${Math.round(maxBytes / 1024 / 1024)} MB.`);
      err.statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readBodyBufOrPreRead(req, preReadBuf, maxBytes = 11 * 1024 * 1024) {
  if (Buffer.isBuffer(preReadBuf)) return preReadBuf;
  return readStreamLimited(req, maxBytes);
}

// FIX(iss-d70722dc): POST /api/ai-control/emergency-stop từng trả 500 với lỗi
// 'Cannot read properties of undefined (reading nodeId)' khi payload thiếu hoặc sai cấu trúc
// (body rỗng, {}, { target: null }, hoặc body không phải object). Các handler AI-control
// thường truy cập thẳng body.target.nodeId / body.node.nodeId mà không kiểm tra tồn tại.
// Helper này chuẩn hoá body thành object an toàn và luôn đảm bảo có targetNodeId hợp lệ
// (fallback là nodeId của chính node) trước khi chuyển cho handler.
function normalizeAiControlTargetBody(req, parsed) {
  const obj = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  let urlPath = String(req && req.url ? req.url : '/');
  const qIdx = urlPath.indexOf('?');
  if (qIdx >= 0) urlPath = urlPath.slice(0, qIdx);
  if (urlPath.indexOf('/api/ai-control/') < 0) return obj;
  const pickId = (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
    return String(value.nodeId || value.id || '').trim();
  };
  const candidates = [obj.targetNodeId, obj.nodeId, pickId(obj.target), pickId(obj.node), pickId(obj.peer)];
  let targetNodeId = '';
  for (const cand of candidates) {
    const text = String(cand === null || cand === undefined ? '' : cand).trim();
    if (text && text !== 'undefined' && text !== 'null') {
      targetNodeId = text;
      break;
    }
  }
  if (!targetNodeId) {
    try {
      targetNodeId = String((config && config.nodeId) || '').trim();
    } catch (err) {
      targetNodeId = '';
    }
  }
  obj.targetNodeId = targetNodeId;
  if (!obj.nodeId) obj.nodeId = targetNodeId;
  if (!obj.target || typeof obj.target !== 'object') obj.target = { nodeId: targetNodeId };
  if (!obj.node || typeof obj.node !== 'object') obj.node = { nodeId: targetNodeId };
  return obj;
}

async function readJsonOrPreRead(req, preReadBuf, maxBytes = 10 * 1024 * 1024) {
  let parsed;
  if (Buffer.isBuffer(preReadBuf)) {
    if (preReadBuf.length > maxBytes) {
      // FIX(iss-fc3a7ca1): 413 thay vì 500 khi body pre-read vượt giới hạn.
      const err = new Error('Payload too large');
      err.statusCode = 413;
      err.code = 'PAYLOAD_TOO_LARGE';
      throw err;
    }
    const raw = preReadBuf.toString('utf8').trim();
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        // FIX(iss-fc3a7ca1): 400 INVALID_JSON thay vì SyntaxError -> 500.
        const e = new Error('Invalid JSON body: ' + String((err && err.message) || err));
        e.statusCode = 400;
        e.code = 'INVALID_JSON';
        throw e;
      }
    } else {
      parsed = {};
    }
  } else {
    parsed = await readJsonBody(req, maxBytes);
  }
  return normalizeAiControlTargetBody(req, parsed);
}

async function safeParseJsonResponse(res) {
  const txt = await res.text().catch(() => '');
  if (!txt || !txt.trim()) return {};
  try {
    return JSON.parse(txt);
  } catch {
    return { error: txt.trim().slice(0, 220) || `HTTP ${res.status}` };
  }
}

// STRICT reverse-proxy-proof localhost check!
// Requests arriving via Cloudflare Tunnel / Nginx / Caddy / Reverse Proxy have proxy headers or non-localhost Host
// and will NEVER be treated as local dashboard requests even though socket.remoteAddress is 127.0.0.1!
let ownIpCache = { at: 0, ips: new Set() };
function getOwnInterfaceIps() {
  const now = Date.now();
  if (now - ownIpCache.at < 10000) return ownIpCache.ips;
  const ips = new Set();
  try {
    const ifaces = os.networkInterfaces();
    for (const entries of Object.values(ifaces || {})) {
      for (const info of entries || []) {
        if (info && info.family === 'IPv4' && info.address) ips.add(info.address);
      }
    }
  } catch {}
  ownIpCache = { at: now, ips };
  return ips;
}

function isLocalRequest(req) {
  if (
    String(req.headers['x-tunlink-tunneled-peer'] || '') === '1' ||
    String(req.headers['x-tunlink-portal-proxy'] || '') === '1'
  ) {
    return false;
  }
  const remote = normalizeIp(req.socket?.remoteAddress || '');
  const ownIps = getOwnInterfaceIps();
  const isSelfIp = (ip) =>
    Boolean(ip) && (ip === '127.0.0.1' || ip === '::1' || ip === '0.0.0.0' || ownIps.has(ip));

  // Dia chi that cua nguoi gui, do proxy (cloudflared/nginx) bao lai. Khi co header nay
  // thi socket peer chi la proxy, khong phai may khach, nen phai xet theo dia chi that.
  const forwarded = [
    normalizeIp(String(req.headers['cf-connecting-ip'] || '')),
    normalizeIp(String(req.headers['x-real-ip'] || '')),
    normalizeIp(String(req.headers['x-forwarded-for'] || '').split(',')[0].trim())
  ].filter(Boolean);

  if (forwarded.length) {
    // Chi may chu nay (hoac chinh no qua LAN/tunnel) moi duoc bo qua mat khau.
    return forwarded.every(isSelfIp);
  }

  const proxyHeaders = [
    'x-forwarded-host',
    'x-forwarded-proto',
    'cf-ray',
    'cf-visitor',
    'forwarded',
    'via'
  ];
  for (const h of proxyHeaders) {
    if (req.headers[h]) return false;
  }

  if (remote !== '127.0.0.1' && remote !== '::1') {
    // Truy cap truc tiep bang IP LAN cua chinh may nay
    return ownIps.has(remote);
  }

  const hostHeader = String(req.headers.host || '').toLowerCase();
  const hostname = hostHeader.startsWith('[')
    ? hostHeader.slice(0, hostHeader.indexOf(']') + 1)
    : hostHeader.split(':')[0];

  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname === 'tunlink.localhost'
  );
}

function getTrustedPortalUrls() {
  const urls = [];
  if (config.publicUrl) urls.push(config.publicUrl);
  const activePub = tunnel.getActivePublicUrl();
  if (activePub) urls.push(activePub);
  try {
    urls.push(`http://${getPrimaryLanIp()}:${config.httpPort}`);
  } catch {}
  try {
    const ifaces = os.networkInterfaces();
    for (const entries of Object.values(ifaces || {})) {
      for (const info of entries || []) {
        if (info && info.family === 'IPv4' && !info.internal && info.address) {
          urls.push(`http://${info.address}:${config.httpPort}`);
        }
      }
    }
  } catch {}
  for (const peer of Object.values(config.trustedPeers || {})) {
    if (!peer || isBlocked(peer.nodeId)) continue;
    if (peer.remoteUrl) urls.push(peer.remoteUrl);
    if (peer.lanUrl) urls.push(peer.lanUrl);
    if (peer.tailscaleUrl) urls.push(peer.tailscaleUrl);
    const pPort = Number(peer.httpPort) || 48788;
    if (peer.lanIp) urls.push(`http://${peer.lanIp}:${pPort}`);
    if (peer.tailscaleIp) urls.push(`http://${peer.tailscaleIp}:${pPort}`);
  }
  try {
    const liveNodes = typeof discovery !== 'undefined' && discovery?.getTrustedNodes ? discovery.getTrustedNodes() : [];
    for (const node of liveNodes || []) {
      if (!node || node.isSelf || isBlocked(node.nodeId)) continue;
      if (node.publicUrl) urls.push(node.publicUrl);
      if (node.remoteUrl) urls.push(node.remoteUrl);
      if (node.lanUrl) urls.push(node.lanUrl);
      if (node.tailscaleUrl) urls.push(node.tailscaleUrl);
      if (node.activeUrl) urls.push(node.activeUrl);
      const nPort = Number(node.httpPort) || 48788;
      if (node.lanIp) urls.push(`http://${node.lanIp}:${nPort}`);
      const tsIp = node.tailscaleIp || node.tailscale?.selfIp || '';
      if (tsIp) urls.push(`http://${tsIp}:${nPort}`);
    }
  } catch {}
  return urls;
}

function isTrustedPortalOrigin(req) {
  return isTrustedPortalOriginValue(req?.headers?.origin || '', getTrustedPortalUrls());
}

function isPinSensitivePath(pathname) {
  const p = String(pathname || '');
  return (
    p === '/api/control-acl' ||
    p === '/api/control-acl/pin' ||
    p === '/api/control-acl/grant' ||
    p === '/api/control-acl/revoke' ||
    p === '/api/pair/regenerate' ||
    /^\/\d+\/api\/(control-acl(\/(pin|grant|revoke))?|pair\/regenerate)$/.test(p)
  );
}

function buildPinCorsHeaders(req) {
  const origin = String(req?.headers?.origin || '').trim();
  if (!origin) {
    return {
      'Access-Control-Allow-Origin': 'null',
      'Vary': 'Origin',
      'Access-Control-Allow-Private-Network': 'true'
    };
  }
  if (isTrustedPortalOrigin(req)) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Vary': 'Origin',
      'Access-Control-Allow-Private-Network': 'true'
    };
  }
  return {
    'Access-Control-Allow-Origin': 'null',
    'Vary': 'Origin'
  };
}

function canExposeOwnPin(req) {
  return (
    isLocalRequest(req) &&
    isTrustedPortalOrigin(req) &&
    String(req.headers['x-tunlink-portal-proxy'] || '') !== '1' &&
    String(req.headers['x-tunlink-tunneled-peer'] || '') !== '1'
  );
}

function isBlocked(nodeId) {
  return (config.blockedPeers || []).some((b) => b.nodeId === nodeId);
}

function addBlockedPeer(nodeId, nodeName) {
  if (!nodeId || nodeId === config.nodeId) return;
  if (!isBlocked(nodeId)) {
    config.blockedPeers.push({
      nodeId,
      nodeName: nodeName || nodeId,
      blockedAt: new Date().toISOString()
    });
  }
}

function authenticatePeer(req) {
  const senderId = String(req.headers['x-tunlink-node'] || '').trim();
  const auth = String(req.headers.authorization || '').trim();
  if (!senderId && !auth && isLocalRequest(req)) {
    return { ok: true, isLocal: true, peerNodeId: config.nodeId, peer: null };
  }
  if (!senderId || !auth.startsWith('Bearer ')) {
    return { ok: false, code: 'UNPAIRED', error: 'Thiếu thông tin xác thực TunLink peer.' };
  }
  if (senderId === config.nodeId) {
    return { ok: false, code: 'SELF_LOOPBACK', error: 'Yêu cầu đang trỏ ngược về chính máy này (URL/domain bị trùng).' };
  }
  if (isBlocked(senderId)) {
    return { ok: false, code: 'UNPAIRED', error: 'Máy này đã bị chặn hoặc gỡ liên kết.' };
  }
  const peer = config.trustedPeers?.[senderId];
  if (!peer || !peer.sharedSecret) {
    return { ok: false, code: 'UNPAIRED', error: 'Hai máy chưa liên kết hoặc đã bị gỡ liên kết.' };
  }
  const token = auth.slice('Bearer '.length).trim();
  if (!verifySecret(token, peer.sharedSecret)) {
    return { ok: false, code: 'UNPAIRED', error: 'Token xác thực không hợp lệ.' };
  }
  return { ok: true, isLocal: false, peerNodeId: senderId, peer };
}

function peerAuthHeaders(peer) {
  return {
    'X-TunLink-Node': config.nodeId,
    Authorization: `Bearer ${peer.sharedSecret}`
  };
}

function getPeerBaseUrl(node, peer) {
  const url = node?.activeUrl || peer?.remoteUrl || peer?.lanUrl || (peer?.lanIp ? `http://${peer.lanIp}:${peer.httpPort || 48788}` : '');
  return String(url || '').replace(/\/+$/, '');
}

async function parseRemoteJsonSafe(res, fallbackError = 'Phản hồi không hợp lệ từ máy đích.') {
  try {
    const raw = await res.text();
    if (!raw || !raw.trim()) return {};
    return JSON.parse(raw);
  } catch {
    return { error: fallbackError };
  }
}

function isBrowserBridgeNode(resolved) {
  const n = resolved?.node;
  if (!n) return false;
  return Boolean(
    n.deviceType === 'browser' ||
    String(n.nodeId || '').startsWith('br-') ||
    (!Number(n.httpPort) && n.routeType === 'browser')
  );
}

async function readJsonSafe(res) {
  try {
    const txt = await res.text();
    return txt && txt.trim() ? JSON.parse(txt) : {};
  } catch {
    return {};
  }
}

function reconcileLeadAiWithRoster(roster = []) {
  const la = config?.leadAi;
  if (!la || !la.nodeId || la.nodeId === '__auto__') return la;
  const localEngines = ['local-ai', 'strata', 'basalt', 'magnitude'];
  if (!localEngines.includes(la.engine)) return la;
  const rNode = (Array.isArray(roster) ? roster : []).find((r) => r && r.nodeId === la.nodeId);
  if (!rNode) return config.leadAi;

  const isCurrentAlive =
    (la.engine === 'local-ai' && Boolean(rNode.ollamaAvailable)) ||
    (la.engine === 'strata' && Boolean(rNode.strataAvailable)) ||
    (la.engine === 'basalt' && Boolean(rNode.basaltAvailable)) ||
    (la.engine === 'magnitude' && Boolean(rNode.magnitudeAvailable));

  if (!isCurrentAlive) {
    const pref = String(rNode.preferredLocalEngine || 'auto').toLowerCase();
    const fallbackOrder = [
      pref === 'ollama' ? 'local-ai' : pref,
      'local-ai',
      'strata',
      'basalt',
      'magnitude'
    ].filter(Boolean);
    for (const candEng of fallbackOrder) {
      if (candEng === 'local-ai' && rNode.ollamaAvailable) {
        const mod = rNode.activeModel || rNode.models?.[0] || la.model || '';
        config.leadAi = { nodeId: la.nodeId, engine: 'local-ai', model: mod };
        saveConfig(config);
        return config.leadAi;
      }
      if (candEng === 'strata' && rNode.strataAvailable) {
        config.leadAi = { nodeId: la.nodeId, engine: 'strata', model: rNode.strataModels?.[0] || 'auto' };
        saveConfig(config);
        return config.leadAi;
      }
      if (candEng === 'basalt' && rNode.basaltAvailable) {
        config.leadAi = { nodeId: la.nodeId, engine: 'basalt', model: rNode.basaltModels?.[0] || 'auto' };
        saveConfig(config);
        return config.leadAi;
      }
      if (candEng === 'magnitude' && rNode.magnitudeAvailable) {
        config.leadAi = { nodeId: la.nodeId, engine: 'magnitude', model: rNode.magnitudeModels?.[0] || 'auto' };
        saveConfig(config);
        return config.leadAi;
      }
    }
    return config.leadAi;
  }

  if (la.engine === 'local-ai' && rNode.ollamaAvailable && rNode.activeModel && rNode.activeModel !== la.model) {
    config.leadAi = { ...la, model: rNode.activeModel };
    saveConfig(config);
  }
  return config.leadAi;
}

function syncPeerProfileAfterAiControl(nodeId, patch = {}) {
  const prof = discovery?.trustedProfiles?.get(nodeId);
  if (!prof) return;
  const next = { ...prof };
  if (patch.activeModel !== undefined) next.activeModel = patch.activeModel;
  if (patch.aiRole !== undefined) next.aiRole = patch.aiRole;
  if (patch.preferredLocalEngine !== undefined) next.preferredLocalEngine = patch.preferredLocalEngine;
  if (patch.localEngines && typeof patch.localEngines === 'object') {
    next.localEngines = normalizeLocalEngineToggles({ ...(prof.localEngines || {}), ...patch.localEngines });
  }
  if (patch.strataIdleAutoStopMin !== undefined) next.strataIdleAutoStopMin = patch.strataIdleAutoStopMin;
  if (patch.localAiConfig && typeof patch.localAiConfig === 'object') {
    next.localAiConfig = { ...(prof.localAiConfig || {}), ...patch.localAiConfig };
  }
  if (patch.ollama && typeof patch.ollama === 'object') {
    next.ollama = { ...(prof.ollama || {}), ...patch.ollama };
  }
  if (patch.strata && typeof patch.strata === 'object') {
    next.strata = { ...(prof.strata || {}), ...patch.strata };
  }
  if (patch.basalt && typeof patch.basalt === 'object') {
    next.basalt = { ...(prof.basalt || {}), ...patch.basalt };
  }
  next.lastSync = Date.now();
  discovery.trustedProfiles.set(nodeId, next);
}

const LOCAL_ENGINE_IDS = ['ollama', 'strata', 'basalt', 'magnitude'];

async function probeLocalEngines() {
  const [ollama, strata, basalt, magnitude] = await Promise.all([
    getOllamaDetails(config.ollamaUrl).catch(() => ({ available: false })),
    getStrataDetails(config.strataUrl || 'http://127.0.0.1:11435').catch(() => ({ available: false })),
    getBasaltDetails(config.basaltUrl || DEFAULT_BASALT_URL).catch(() => ({ available: false })),
    getMagnitudeDetails(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL).catch(() => ({ available: false }))
  ]);
  return { ollama, strata, basalt, magnitude };
}

function computePreferredFromToggles(toggles = {}, statuses = {}) {
  const live = LOCAL_ENGINE_IDS.filter((id) => toggles[id] !== false && Boolean(statuses[id]?.available));
  if (live.length >= 2) return 'parallel';
  if (live.length === 1) return live[0];
  return 'none';
}

// Start/stop ONE local AI engine and persist its On/Off state without
// touching the other engines. This is what makes parallel Local AI possible.
async function applyLocalEngineToggle({ engine, enabled, sudoPassword = '' } = {}) {
  const id = String(engine || '').trim().toLowerCase();
  if (!LOCAL_ENGINE_IDS.includes(id)) {
    const err = new Error('Động cơ không hợp lệ (chọn ollama, strata, basalt hoặc magnitude).');
    err.statusCode = 400;
    throw err;
  }
  let result = null;
  if (enabled) {
    if (id === 'ollama') {
      result = await startLocalOllama(config.ollamaUrl, {
        ollamaConfig: config.localAiConfig?.ollama || null,
        sudoPassword
      });
    } else if (id === 'strata') {
      const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
      result = await startLocalStrata(config.strataUrl || 'http://127.0.0.1:11435', {
        strataConfig: config.localAiConfig?.strata || null,
        gpuCount
      });
      touchStrataActivity();
    } else if (id === 'basalt') {
      result = await startLocalBasalt(config.basaltUrl || DEFAULT_BASALT_URL, {
        basaltConfig: config.localAiConfig?.basalt || null
      });
    } else {
      result = await startLocalMagnitude(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL, {
        magnitudeConfig: config.localAiConfig?.magnitude || null
      });
    }
  } else {
    if (id === 'ollama') {
      result = await stopLocalOllama(config.ollamaUrl, { sudoPassword, disableAutostart: true });
    } else if (id === 'strata') {
      result = await stopLocalStrata(config.strataUrl || 'http://127.0.0.1:11435', { disableAutostart: true });
    } else if (id === 'basalt') {
      result = await stopLocalBasalt(config.basaltUrl || DEFAULT_BASALT_URL, { disableAutostart: true });
    } else {
      result = await stopLocalMagnitude(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL, { disableAutostart: true });
    }
  }
  if (result?.needsSudoPassword || result?.stillRunning) {
    const err = new Error(result?.error || 'Cần mật khẩu sudo để tắt Ollama đang chạy ở quyền hệ thống.');
    err.needsSudoPassword = true;
    throw err;
  }
  if (enabled && result && result.ok === false) {
    // Keep the persisted switch ON so the user can retry, but report the failure.
    const err = new Error(result.error || result.message || `Không bật được ${id}.`);
    throw err;
  }
  await setLocalEngineAutostart(id, Boolean(enabled), { sudoPassword }).catch(() => null);
  const toggles = normalizeLocalEngineToggles({ ...(config.localEngines || {}), [id]: Boolean(enabled) });
  const statuses = await probeLocalEngines();
  config.localEngines = toggles;
  config.preferredLocalEngine = computePreferredFromToggles(toggles, statuses);
  if (config.leadAi?.nodeId === config.nodeId) {
    const laEng = config.leadAi.engine;
    const mappedId = laEng === 'local-ai' ? 'ollama' : laEng;
    if (LOCAL_ENGINE_IDS.includes(mappedId) && (!enabled && id === mappedId || !statuses[mappedId]?.available)) {
      const nextLive = LOCAL_ENGINE_IDS.find((e) => toggles[e] !== false && Boolean(statuses[e]?.available));
      if (nextLive === 'ollama') {
        config.leadAi = { nodeId: config.nodeId, engine: 'local-ai', model: config.activeModel || statuses.ollama?.models?.[0]?.name || '' };
      } else if (nextLive) {
        config.leadAi = { nodeId: config.nodeId, engine: nextLive, model: statuses[nextLive]?.activeModel || statuses[nextLive]?.models?.[0]?.name || 'auto' };
      }
    }
  }
  saveConfig(config);
  invalidateSystemProfileCache();
  if (statuses.strata?.available) {
    await syncLocalStrataInPool(statuses.strata, { enabled: true }).catch(() => null);
  } else if (config.preferredLocalEngine !== 'strata') {
    await syncLocalStrataInPool(null, { enabled: false }).catch(() => null);
  }
  desktopTunnelClient.pushProfilesNow().catch(() => {});
  const liveCount = LOCAL_ENGINE_IDS.filter((e) => toggles[e] !== false && Boolean(statuses[e]?.available)).length;
  return {
    ok: true,
    engine: id,
    enabled: Boolean(enabled),
    localEngines: toggles,
    preferredLocalEngine: config.preferredLocalEngine,
    parallel: liveCount > 1,
    liveCount,
    message: enabled
      ? `${liveCount > 1 ? '⚡ Đang chạy song song' : 'Đã bật'} ${id.toUpperCase()}${liveCount > 1 ? ` cùng ${liveCount} động cơ` : ''} — trạng thái đã lưu.`
      : `Đã tắt ${id.toUpperCase()} và tắt tự khởi động; trạng thái đã lưu.`,
    runtimeActions: result?.actions || [],
    ...statuses
  };
}

async function peerFetch(resolved, apiPath, options = {}) {
  const nodeId = resolved?.node?.nodeId || resolved?.peer?.nodeId;
  const baseUrl = resolved?.baseUrl || '';
  const hasWs = Boolean(nodeId && agentTunnel.hasSession(nodeId));
  const useWsFirst = !baseUrl || baseUrl.startsWith('agent-ws://') || resolved?.node?.routeType === 'agent-ws';

  if (useWsFirst && hasWs) {
    return agentTunnel.fetchLike(nodeId, apiPath, options);
  }
  if (!baseUrl || baseUrl.startsWith('agent-ws://')) {
    throw new Error('Máy đích hiện đang offline.');
  }
  const { timeoutMs: explicitTimeoutMs, ...restOptions } = options || {};
  const mergedHeaders = {
    ...peerAuthHeaders(resolved.peer),
    ...(restOptions.headers || {})
  };
  const defaultHttpTimeout =
    apiPath.includes('/swarm/worker-run') ||
    apiPath.includes('/swarm/computer-control') ||
    apiPath.includes('/swarm/host-verify') ||
    apiPath.includes('/api/ai/') ||
    apiPath.includes('/api/pull')
      ? 600000
      : apiPath.includes('/machine/software/install') ||
        apiPath.includes('/machine/software/update')
      ? 300000
      : apiPath.includes('/switch-model') || apiPath.includes('/model-lab/benchmark-local')
      ? 185000
      : apiPath.includes('/task')
      ? 120000
      : apiPath.includes('/machine/software/check-updates') ||
        apiPath.includes('/start-ollama') ||
        apiPath.includes('/toggle-engine') ||
        apiPath.includes('/engine-chat') ||
        apiPath.includes('/start-strata') ||
        apiPath.includes('/stop-strata') ||
        apiPath.includes('/start-basalt') ||
        apiPath.includes('/stop-basalt') ||
        apiPath.includes('/start-magnitude') ||
        apiPath.includes('/stop-magnitude') ||
        apiPath.includes('/unload-model') ||
        apiPath.includes('/emergency-stop') ||
        apiPath.includes('/set-strata-idle') ||
        apiPath.includes('/pull-model') ||
        apiPath.includes('/pull-status') ||
        apiPath.includes('/pull-cancel')
      ? 35000
      : 12000;
  const effectiveTimeout = Number(explicitTimeoutMs) || defaultHttpTimeout;
  const fetchOpts = { ...restOptions, headers: mergedHeaders };
  if (!fetchOpts.signal && (explicitTimeoutMs || hasWs || effectiveTimeout > 12000)) {
    fetchOpts.signal = AbortSignal.timeout(effectiveTimeout);
  }
  try {
    return await fetch(`${baseUrl}${apiPath}`, fetchOpts);
  } catch (err) {
    if (hasWs) {
      return agentTunnel.fetchLike(nodeId, apiPath, options);
    }
    throw err;
  }
}

async function getLinkedNodes() {
  const local = await getLocalProfile();
  const trusted = discovery.getTrustedNodes().map((p) => ({ ...p, isSelf: false }));
  return [{ ...local, isSelf: true, online: true, paired: true, routeType: 'self', source: 'self' }, ...trusted];
}

async function buildAndroidToolCtx() {
  const linkedNodes = await getLinkedNodes();
  return {
    linkedNodes,
    findLinkedTarget,
    peerFetch,
    runAndroidAutonomousTask,
    callAiBrain: async (stepPrompt) => {
      return await swarm.callNodeAi({
        targetNodeId: config.nodeId,
        engine: 'local-ai',
        model: config.activeModel || config.defaultModel || '',
        prompt: stepPrompt
      });
    }
  };
}

async function buildTunLinkMcpCtx() {
  const linkedNodes = await getLinkedNodes();
  return {
    appVersion: APP_VERSION,
    companionManager: studioCompanions,
    powerManager,
    swarmLedger,
    getAiNodeManifest: async () => {
      const profile = await getLocalProfile().catch(() => null);
      return buildAiNodeManifest({
        config,
        appVersion: APP_VERSION,
        powerManager,
        aiPool,
        externalApi,
        swarmLedger,
        ollamaModels: profile?.ollama?.models || []
      });
    },
    getLinkedNodes: async () => linkedNodes,
    detectStudioApps: async ({ nodeId = '' } = {}) => {
      const targetId = String(nodeId || '').trim();
      if (!targetId || targetId === config.nodeId) {
        return await detectLocalStudioApps();
      }
      const companionMatch = studioCompanions.listCompanions().find((c) => c.id === targetId || c.hostname === targetId);
      if (companionMatch?.apps?.length) return companionMatch.apps;
      return await detectLocalStudioApps();
    },
    callAi: async ({ prompt = '', systemPrompt = '', nodeId = '', model = '' } = {}) => {
      const targetNode = nodeId ? linkedNodes.find((n) => n.nodeId === nodeId && n.online) : null;
      let engine = 'local-ai';
      let pickedNode = targetNode || linkedNodes.find((n) => n.isSelf && n.online) || linkedNodes.find((n) => n.online);
      if (pickedNode) {
        if (pickedNode.basalt?.available) engine = 'basalt';
        else if (pickedNode.magnitude?.available) engine = 'magnitude';
        else if (pickedNode.strata?.available) engine = 'strata';
        else if (pickedNode.ollama?.available) engine = 'local-ai';
      }
      const messages = [];
      if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
      messages.push({ role: 'user', content: prompt });

      if (pickedNode && (pickedNode.basalt?.available || pickedNode.magnitude?.available || pickedNode.strata?.available || pickedNode.ollama?.available)) {
        try {
          return await swarm.callNodeAi({
            targetNodeId: pickedNode.nodeId,
            engine,
            model: model || pickedNode[engine]?.activeModel || pickedNode.activeModel || config.activeModel || '',
            messages,
            prompt
          });
        } catch {}
      }
      if (aiPool && typeof aiPool.chat === 'function') {
        const ext = await aiPool.chat({ messages, prompt });
        return {
          ok: true,
          nodeId: config.nodeId,
          nodeName: config.nodeName,
          engine: 'external-api',
          model: `${ext.providerName || ext.provider || 'api'}:${ext.model || 'auto'}`,
          reply: ext.reply || ''
        };
      }
      return await swarm.callNodeAi({
        targetNodeId: pickedNode?.nodeId || config.nodeId,
        engine: 'local-ai',
        model: model || config.activeModel || config.defaultModel || '',
        messages,
        prompt
      });
    },
    runNodeCommand: async ({ nodeId = '', command = '', cwd = '' } = {}) => {
      const resolved = findLinkedTarget(nodeId || config.nodeId, null);
      if (!resolved) return { ok: false, error: 'Không tìm thấy máy đích.' };
      if (resolved.isSelf) {
        return await runTerminalCommand({ command, cwd });
      }
      if (!resolved.node.online) return { ok: false, error: 'Máy đích đang offline.' };
      const remoteRes = await peerFetch(resolved, '/api/terminal/exec', {
        method: 'POST',
        timeoutMs: 65000,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command, cwd })
      });
      return await remoteRes.json().catch(() => ({ ok: false, error: `HTTP ${remoteRes.status}` }));
    },
    listNodeFiles: async ({ nodeId = '', dirPath = '' } = {}) => {
      const resolved = findLinkedTarget(nodeId || config.nodeId, null);
      if (!resolved) return { ok: false, error: 'Không tìm thấy máy đích.' };
      if (resolved.isSelf) return listDirectory(dirPath, {});
      if (!resolved.node.online) return { ok: false, error: 'Máy đích đang offline.' };
      const remoteRes = await peerFetch(resolved, `/api/fs/list?path=${encodeURIComponent(dirPath)}`);
      return await remoteRes.json().catch(() => ({ ok: false, error: `HTTP ${remoteRes.status}` }));
    },
    runLocalStudioAction: async ({ app = '', action = '', args = {} } = {}) => {
      const cleanApp = String(app || '').toLowerCase();
      const cleanAct = String(action || '').toLowerCase();
      if (cleanApp === 'ops' && cleanAct === 'check') {
        const apps = await detectLocalStudioApps();
        return { ok: true, apps, hostname: os.hostname(), platform: process.platform };
      }
      if (cleanApp === 'blender' && cleanAct === 'version') {
        return await runTerminalCommand({ command: 'blender --version' });
      }
      if (cleanApp === 'blender' && cleanAct === 'run_python') {
        const script = String(args.script || '').trim();
        if (!script) return { ok: false, error: 'Thiếu nội dung Python script (bpy).' };
        const tmpPy = path.join(os.tmpdir(), `tunlink-local-bpy-${Date.now()}.py`);
        fs.writeFileSync(tmpPy, script, 'utf8');
        try {
          const blendArg = args.blendFile ? `"${String(args.blendFile).replace(/"/g, '')}" ` : '';
          return await runTerminalCommand({ command: `blender -b ${blendArg}--python "${tmpPy}"` });
        } finally {
          try { fs.unlinkSync(tmpPy); } catch {}
        }
      }
      if (cleanApp === 'ffmpeg' && cleanAct === 'version') {
        return await runTerminalCommand({ command: 'ffmpeg -version | head -n 4' });
      }
      if (cleanApp === 'ffmpeg' && cleanAct === 'run') {
        const cmd = String(args.command || (Array.isArray(args.argv) ? `ffmpeg ${args.argv.join(' ')}` : '')).trim();
        if (!cmd) return { ok: false, error: 'Thiếu lệnh ffmpeg.' };
        return await runTerminalCommand({ command: cmd });
      }
      if (cleanApp === 'edge-tts' && cleanAct === 'speak') {
        const text = String(args.text || '').trim().replace(/"/g, '\\"');
        const voice = String(args.voice || 'vi-VN-HoaiMyNeural').replace(/[^a-zA-Z0-9_-]/g, '');
        const outFile = String(args.outputPath || path.join(os.tmpdir(), `tunlink-tts-${Date.now()}.mp3`));
        if (!text) return { ok: false, error: 'Thiếu nội dung text cho Edge-TTS.' };
        const resCmd = await runTerminalCommand({ command: `edge-tts --voice ${voice} --text "${text}" --write-media "${outFile}"` });
        return { ...resCmd, outputPath: outFile, voice };
      }
      if (cleanApp === 'godot' && cleanAct === 'version') {
        return await runTerminalCommand({ command: 'godot --version' });
      }
      return { ok: false, error: `Tác vụ ${cleanApp}.${cleanAct} cần TunLink Studio Bridge hoặc công cụ cài trên máy.` };
    }
  };
}

async function findBestAiHub(swarmId = '', peerScopeNodeId = '', existingNodes = null) {
  const allNodes = Array.isArray(existingNodes) ? existingNodes : await getLinkedNodes();
  let nodes;
  if (peerScopeNodeId) {
    const shared = sharedSwarmIds(config, peerScopeNodeId);
    nodes = allNodes.filter((n) => n.isSelf || shared.some((sid) => isNodeInSwarm(config, n.nodeId, sid)));
  } else {
    const targetSwarmId = String(swarmId || '').trim() || getActiveSwarmId(config);
    nodes = allNodes.filter((n) => isNodeInSwarm(config, n.nodeId, targetSwarmId));
  }
  const candidates = nodes
    .filter((n) => n.online && n.ollama?.available && (n.ollama.models?.length || 0) > 0)
    .sort((a, b) => (b.aiScore || 0) - (a.aiScore || 0));

  if (candidates.length === 0) return null;
  const best = candidates[0];
  const preferredModel =
    best.ollama.models.find((m) => m.name.startsWith(config.defaultModel))?.name ||
    best.ollama.models[0].name;

  if (best.isSelf) {
    return {
      nodeId: best.nodeId,
      nodeName: best.nodeName,
      isRemote: false,
      model: preferredModel,
      chatUrl: `${config.ollamaUrl}/api/chat`,
      openaiUrl: `${config.ollamaUrl}/v1/chat/completions`,
      authHeaders: null
    };
  }

  const peer = config.trustedPeers[best.nodeId];
  const baseUrl = getPeerBaseUrl(best, peer);
  if (!peer || !baseUrl) return null;
  return {
    nodeId: best.nodeId,
    nodeName: best.nodeName,
    isRemote: true,
    model: preferredModel,
    chatUrl: `${baseUrl}/api/ai/api/chat`,
    openaiUrl: `${baseUrl}/api/ai/v1/chat/completions`,
    authHeaders: peerAuthHeaders(peer)
  };
}

function recordHistory(entry) {
  history.unshift(entry);
  if (history.length > 100) history = history.slice(0, 100);
  saveHistory(history);
}

function recordFileTransfer(entry) {
  filesLog.unshift(entry);
  if (filesLog.length > 200) filesLog = filesLog.slice(0, 200);
  saveFilesLog(filesLog);
}

async function notifyPeersShutdown(reason = 'shutdown') {
  try { desktopTunnelClient?.stop?.(reason); } catch {}
  const peers = Object.values(config.trustedPeers || {}).filter((p) => p && p.sharedSecret && p.nodeId && p.nodeId !== config.nodeId);
  await Promise.allSettled(
    peers.map(async (peer) => {
      const candidates = [
        peer.lanUrl || (peer.lanIp ? `http://${peer.lanIp}:${peer.httpPort || 48788}` : ''),
        peer.tailscaleIp ? `http://${peer.tailscaleIp}:${peer.httpPort || 48788}` : '',
        peer.remoteUrl || ''
      ].map((u) => String(u || '').trim().replace(/\/+$/, '')).filter(Boolean);
      const unique = [...new Set(candidates)];
      for (const base of unique) {
        try {
          const r = await fetch(`${base}/api/peer/offline`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-TunLink-Node': config.nodeId,
              Authorization: `Bearer ${peer.sharedSecret}`
            },
            body: JSON.stringify({ reason, nodeId: config.nodeId }),
            signal: AbortSignal.timeout(700)
          });
          if (r.ok) return;
        } catch {}
      }
    })
  );
}

async function handleLocalControlAction(body) {
  const act = String(body.action || '').toLowerCase();
  if (['lock', 'unlock', 'sleep', 'restart', 'shutdown', 'cancel_shutdown'].includes(act)) {
    if (['sleep', 'restart', 'shutdown'].includes(act)) {
      await Promise.race([
        notifyPeersShutdown(act),
        new Promise((r) => setTimeout(r, 850))
      ]).catch(() => {});
    }
    return executePowerAction(act);
  }
  if (MACHINE_SETTING_ACTIONS.has(act)) {
    return executeMachineSettingAction(act, body.value ?? null);
  }
  if (act === 'clipboard_get') return getClipboardText();
  if (act === 'clipboard_set') return setClipboardText(body.value || '');
  if (act === 'open_url') return openUrlOnMachine(body.value || '');
  if (act === 'kill_process') return killProcessById(body.pid);
  if (['volume_up', 'volume_down', 'volume_mute'].includes(act)) {
    await sendRemoteInput({ cmd: 'key', key: act });
    return { ok: true, message: `Đã gửi lệnh ${act}` };
  }
  throw makeBadRequestError(`Hành động điều khiển không hợp lệ: ${act}`, 'INVALID_CONTROL_ACTION');
}

function extractCloudflaredBundle(cfg) {
  if (!cfg || cfg.tunnelMode !== 'config' || !cfg.cfTunnelConfig || !cfg.cfTunnelName) return null;
  try {
    if (!fs.existsSync(cfg.cfTunnelConfig)) return null;
    const configYml = fs.readFileSync(cfg.cfTunnelConfig, 'utf8');
    let credentialsJson = '';
    let credentialsFilename = '';
    const credMatch = configYml.match(/^\s*credentials-file:\s*(.+)$/m);
    if (credMatch) {
      let credPath = credMatch[1].trim().replace(/^["']|["']$/g, '');
      if (credPath.startsWith('~/') || credPath.startsWith('~\\')) {
        credPath = path.join(os.homedir(), credPath.slice(2));
      } else if (!path.isAbsolute(credPath)) {
        credPath = path.resolve(path.dirname(cfg.cfTunnelConfig), credPath);
      }
      if (fs.existsSync(credPath)) {
        credentialsJson = fs.readFileSync(credPath, 'utf8');
        credentialsFilename = path.basename(credPath);
      }
    }
    if (!credentialsJson) return null;
    return {
      tunnelName: String(cfg.cfTunnelName).trim(),
      configYml,
      credentialsJson,
      credentialsFilename
    };
  } catch {
    return null;
  }
}

function installCloudflaredBundle({ tunnelName, configYml, credentialsJson, credentialsFilename, httpPort = 48788 }) {
  const cleanName = String(tunnelName || '').trim();
  if (!cleanName || !configYml || !credentialsJson) {
    // FIX(iss-fa8fc518): thiếu payload takeover là lỗi tham số client -> 400.
    throw makeBadRequestError('Thiếu dữ liệu cấu hình Cloudflare Tunnel để tiếp quản Host.', 'MISSING_TUNNEL_CONFIG');
  }
  const cfDir = path.join(os.homedir(), '.cloudflared');
  if (!fs.existsSync(cfDir)) fs.mkdirSync(cfDir, { recursive: true });
  const safeCredFile = path.basename(String(credentialsFilename || `${cleanName}.json`).trim() || `${cleanName}.json`);
  const credDest = path.join(cfDir, safeCredFile);
  fs.writeFileSync(credDest, credentialsJson, 'utf8');

  const yamlCredPath = credDest.replace(/\\/g, '/');
  let nextYml = String(configYml);
  if (/^\s*credentials-file:/m.test(nextYml)) {
    nextYml = nextYml.replace(/^\s*credentials-file:.*$/m, `credentials-file: ${yamlCredPath}`);
  } else {
    nextYml = `credentials-file: ${yamlCredPath}\n${nextYml}`;
  }
  const targetPort = Number(httpPort) || 48788;
  nextYml = nextYml.replace(/http:\/\/(?:127\.0\.0\.1|localhost):\d+/gi, `http://127.0.0.1:${targetPort}`);
  const cfgDest = path.join(cfDir, 'tunlink-host-config.yml');
  fs.writeFileSync(cfgDest, nextYml, 'utf8');
  return { configPath: cfgDest, tunnelName: cleanName };
}

function resolveSwarmHostNodeId(cfg, activeSwarmId, nodes = []) {
  if (!cfg || !cfg.nodeId) return '';
  const sw = cfg.swarms?.[activeSwarmId];
  if (sw && sw.role === 'member' && sw.hubNodeId && sw.hubNodeId !== cfg.nodeId) {
    return sw.hubNodeId;
  }
  const selfIsAuthority = Boolean(
    cfg.slotAuthority === true ||
    cfg.tunnelMode === 'named' ||
    cfg.tunnelMode === 'config' ||
    (cfg.publicUrl && !String(cfg.publicUrl).includes('.trycloudflare.com'))
  );
  if (!selfIsAuthority && Array.isArray(nodes)) {
    const authPeers = nodes.filter(
      (n) =>
        n &&
        !n.isSelf &&
        n.nodeId &&
        (n.nodeSlotsAuthority === true || (n.publicUrl && !String(n.publicUrl).includes('.trycloudflare.com')))
    );
    if (authPeers.length === 1) {
      return authPeers[0].nodeId;
    }
    const domainPeer = authPeers.find((n) => n.publicUrl && !String(n.publicUrl).includes('.trycloudflare.com'));
    if (domainPeer) return domainPeer.nodeId;
  }
  return cfg.nodeId;
}

let pendingSelfHostTakeover = null;
let pendingHostTakeoverRollback = null;

async function verifyTargetDirectHealth(resolvedTarget, expectedNodeId) {
  for (let i = 0; i < 3; i++) {
    try {
      const hRes = await peerFetch(resolvedTarget, '/api/health', { timeoutMs: 4000 });
      if (hRes.ok) {
        const hData = await hRes.json().catch(() => null);
        if (hData && hData.nodeId === expectedNodeId) {
          return { ok: true, health: hData };
        }
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 900));
  }
  return { ok: false };
}

async function verifyPublicUrlReachesNode(publicUrl, expectedNodeId, maxWaitMs = 20000) {
  if (!publicUrl) return true;
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(`${publicUrl.replace(/\/+$/, '')}/api/health`, { signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data && data.nodeId === expectedNodeId) {
          return true;
        }
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 1800));
  }
  return false;
}

async function executeHostTransferOut({ targetNodeId, publicUrl, cfTunnelToken, viaPublicCloudflare = false }) {
  const resolved = findLinkedTarget(targetNodeId, null);
  if (!resolved || resolved.isSelf) {
    return { status: 400, body: { ok: false, error: 'Hãy chọn một máy khác trong Swarm để dời Host.' } };
  }
  const targetPlatform = String(resolved.node.platform || resolved.peer?.platform || '').toLowerCase();
  const targetDeviceType = String(resolved.node.deviceType || resolved.peer?.deviceType || '').toLowerCase();
  if (targetDeviceType === 'browser' || targetPlatform === 'android' || targetPlatform === 'ios') {
    return { status: 400, body: { ok: false, error: 'Chỉ có thể dời Host sang máy tính Desktop/Server (Windows, Linux, macOS).' } };
  }
  if (!resolved.node.online) {
    return { status: 503, body: { ok: false, error: `Máy "${resolved.node.nodeName || targetNodeId}" đang Offline. Hãy mở máy đó trước khi dời Host.` } };
  }

  const activePub = tunnel.getActivePublicUrl();
  const fallbackPub = activePub && !String(activePub).includes('.trycloudflare.com') ? activePub : '';
  const rawPublic = String(publicUrl ?? (config.publicUrl || fallbackPub)).trim();
  let resolvedPublicUrl = '';
  if (rawPublic) {
    try {
      resolvedPublicUrl = normalizeEndpointUrl(rawPublic);
    } catch {
      return { status: 400, body: { ok: false, error: 'Domain công khai (publicUrl) không hợp lệ.' } };
    }
  }

  const targetName = resolved.node.nodeName || targetNodeId;
  const migrationId = `mig-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const prevSourceSnapshot = {
    publicUrl: config.publicUrl || '',
    tunnelMode: config.tunnelMode || 'manual',
    cfTunnelToken: config.cfTunnelToken || '',
    cfTunnelConfig: config.cfTunnelConfig || '',
    cfTunnelName: config.cfTunnelName || '',
    slotAuthority: Boolean(config.slotAuthority)
  };
  let sourceBackup = null;
  try {
    sourceBackup = createDataBackupFile(DATA_DIR, `pre-transfer-source-${migrationId}`);
  } catch {}

  let packedData = null;
  try {
    packedData = packDataDirectory(DATA_DIR);
  } catch (err) {
    return { status: 500, body: { ok: false, error: `Không nén được thư mục data trước khi dời Host: ${err.message}` } };
  }

  const resolvedToken = String(cfTunnelToken || config.cfTunnelToken || '').trim();
  const bundle = !resolvedToken ? extractCloudflaredBundle(config) : null;
  const mode = resolvedToken ? 'named' : (bundle ? 'config' : 'manual');

  const takeoverPayload = {
    migrationId,
    dataArchiveBase64: packedData.buffer.toString('base64'),
    dataArchiveSha256: packedData.sha256,
    dataFileCount: packedData.fileCount,
    publicUrl: resolvedPublicUrl,
    tunnelMode: mode,
    cfTunnelToken: mode === 'named' ? resolvedToken : '',
    cfTunnelName: mode === 'config' ? bundle.tunnelName : '',
    cfTunnelConfigYml: mode === 'config' ? bundle.configYml : '',
    cfCredentialsJson: mode === 'config' ? bundle.credentialsJson : '',
    cfCredentialsFilename: mode === 'config' ? bundle.credentialsFilename : '',
    previousHostNodeId: config.nodeId
  };

  let remoteRes;
  try {
    remoteRes = await peerFetch(resolved, '/api/remote/host-takeover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(takeoverPayload),
      timeoutMs: 65000
    });
  } catch (err) {
    return {
      status: 502,
      body: {
        ok: false,
        error: `Lỗi gửi gói dữ liệu sang "${targetName}": ${err.message}. Máy Host cũ vẫn giữ nguyên 100%.`
      }
    };
  }

  const remoteData = await remoteRes.json().catch(() => ({}));
  if (!remoteRes.ok) {
    return {
      status: remoteRes.status,
      body: {
        ...remoteData,
        ok: false,
        error: remoteData.error || `Máy đích "${targetName}" từ chối tiếp quản Host.`
      }
    };
  }

  const performRollback = async (reason) => {
    try {
      await peerFetch(resolved, '/api/remote/host-takeover-rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ migrationId }),
        timeoutMs: 25000
      }).catch(() => {});

      config.publicUrl = prevSourceSnapshot.publicUrl;
      config.tunnelMode = prevSourceSnapshot.tunnelMode;
      config.cfTunnelToken = prevSourceSnapshot.cfTunnelToken;
      config.cfTunnelConfig = prevSourceSnapshot.cfTunnelConfig;
      config.cfTunnelName = prevSourceSnapshot.cfTunnelName;
      config.slotAuthority = prevSourceSnapshot.slotAuthority;
      saveConfig(config);

      if (prevSourceSnapshot.tunnelMode === 'named' && prevSourceSnapshot.cfTunnelToken) {
        await tunnel.startNamedTunnel(prevSourceSnapshot.cfTunnelToken, { waitForRegisteredMs: 15000 }).catch(() => {});
      } else if (prevSourceSnapshot.tunnelMode === 'config' && prevSourceSnapshot.cfTunnelConfig) {
        await tunnel.startConfigTunnel({
          configPath: prevSourceSnapshot.cfTunnelConfig,
          tunnelName: prevSourceSnapshot.cfTunnelName,
          waitForRegisteredMs: 15000
        }).catch(() => {});
      }

      recordSystemIncident(DATA_DIR, {
        type: 'host_transfer_rollback',
        title: `Chuyển Host sang "${targetName}" thất bại — Đã tự động Rollback về máy Host cũ`,
        reason,
        fromVersion: APP_VERSION,
        failedVersion: targetName,
        sourceBackupPath: sourceBackup?.backupPath || ''
      });
    } catch {}
  };

  // Verify Target responds cleanly on direct LAN/peer health before cutting over Source Cloudflare!
  const directCheck = await verifyTargetDirectHealth(resolved, targetNodeId);
  if (!directCheck.ok) {
    const errReason = `Máy đích "${targetName}" không vượt qua kiểm tra sức khỏe (/api/health) sau khi giải nén data.`;
    await performRollback(errReason);
    return {
      status: 502,
      body: {
        ok: false,
        rolledBack: true,
        error: `${errReason} Hệ thống đã tự động Rollback an toàn về máy Host cũ!`
      }
    };
  }

  const finalizeCutover = async () => {
    try {
      if (mode === 'named' || mode === 'config') {
        tunnel.stop();
        await tunnel.stopExternalCloudflared({
          matchToken: mode === 'named' ? resolvedToken : '',
          matchConfigName: mode === 'config' ? 'tunlink-host-config.yml' : ''
        }).catch(() => {});
      }

      if (resolvedPublicUrl && mode !== 'manual') {
        const cfOk = await verifyPublicUrlReachesNode(resolvedPublicUrl, targetNodeId, 20000);
        if (!cfOk) {
          const cfErr = `Domain Cloudflare (${resolvedPublicUrl}) bị treo hoặc chưa trỏ về "${targetName}" sau khi chuyển mạch.`;
          await performRollback(cfErr);
          return { ok: false, rolledBack: true, error: `${cfErr} Đã tự động Rollback về Host cũ!` };
        }
      }

      if (mode === 'named' || mode === 'config') {
        config.cfTunnelToken = '';
        config.cfTunnelConfig = '';
        config.cfTunnelName = '';
      }
      config.tunnelMode = 'manual';
      config.publicUrl = '';
      config.slotAuthority = false;
      if (resolvedPublicUrl && config.trustedPeers?.[targetNodeId]) {
        config.trustedPeers[targetNodeId].remoteUrl = resolvedPublicUrl;
      }
      addMemberSwarm(config, {
        hubNodeId: targetNodeId,
        hubNodeName: targetName
      });
      setActiveSwarm(config, `swarm-${targetNodeId}`);
      ensureSwarmState(config);
      syncNodeSlots(config, saveConfig);
      saveConfig(config);

      await peerFetch(resolved, '/api/remote/host-takeover-commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ migrationId }),
        timeoutMs: 15000
      }).catch(() => {});

      discovery.syncAll();
      desktopTunnelClient.syncPeers();
      return { ok: true, verified: true };
    } catch (err) {
      await performRollback(`Lỗi khi chuyển mạch Host: ${err.message}`);
      return { ok: false, rolledBack: true, error: err.message };
    }
  };

  if (viaPublicCloudflare && mode !== 'manual') {
    setTimeout(() => {
      finalizeCutover().catch(() => {});
    }, 1500);
    return {
      status: 200,
      body: {
        ok: true,
        migrationId,
        newHostNodeId: targetNodeId,
        newHostName: targetName,
        publicUrl: resolvedPublicUrl,
        tunnelMode: mode,
        tunnelTransferred: true,
        registered: Boolean(remoteData.registered),
        dataMigrated: {
          fileCount: packedData.fileCount,
          compressedBytes: packedData.compressedBytes,
          sha256: packedData.sha256
        },
        cutoverDelayMs: 2500,
        cutoverVerifying: true,
        targetLanUrl: resolved.node.lanUrl || ''
      }
    };
  }

  const cutRes = await finalizeCutover();
  if (!cutRes.ok) {
    return {
      status: 502,
      body: {
        ok: false,
        rolledBack: Boolean(cutRes.rolledBack),
        error: cutRes.error || 'Chuyển mạch Cloudflare thất bại — đã rollback về máy Host cũ.'
      }
    };
  }

  return {
    status: 200,
    body: {
      ok: true,
      migrationId,
      newHostNodeId: targetNodeId,
      newHostName: targetName,
      publicUrl: resolvedPublicUrl,
      tunnelMode: mode,
      tunnelTransferred: mode !== 'manual',
      registered: Boolean(remoteData.registered),
      dataMigrated: {
        fileCount: packedData.fileCount,
        compressedBytes: packedData.compressedBytes,
        sha256: packedData.sha256
      },
      cutoverDelayMs: 0,
      targetLanUrl: resolved.node.lanUrl || ''
    }
  };
}

function findLinkedTarget(targetNodeId, projectId) {
  const trustedList = discovery.getTrustedNodes();
  if (targetNodeId) {
    if (targetNodeId === config.nodeId || targetNodeId === config.nodeName) {
      return { isSelf: true, nodeId: config.nodeId, nodeName: config.nodeName };
    }
    const found = trustedList.find(
      (n) => n.nodeId === targetNodeId || n.nodeName.toLowerCase() === String(targetNodeId).toLowerCase()
    );
    if (found) {
      const peer = config.trustedPeers[found.nodeId];
      return { isSelf: false, node: found, peer, baseUrl: getPeerBaseUrl(found, peer) };
    }
    return null;
  }

  if (projectId && projectId !== '__system__') {
    if ((config.projects || []).some((p) => p.id === projectId || p.name.toLowerCase() === projectId.toLowerCase())) {
      return { isSelf: true, nodeId: config.nodeId, nodeName: config.nodeName };
    }
    const found = trustedList.find((n) =>
      (n.projects || []).some((p) => p.id === projectId || p.name.toLowerCase() === projectId.toLowerCase())
    );
    if (found) {
      const peer = config.trustedPeers[found.nodeId];
      return { isSelf: false, node: found, peer, baseUrl: getPeerBaseUrl(found, peer) };
    }
  }

  return { isSelf: true, nodeId: config.nodeId, nodeName: config.nodeName };
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderJoinSwarmHtml({ hubUrl, hubName, hubNodeId, invite, uiNonce, localNodeName, localNodeId, auto = false }) {
  const payloadJson = JSON.stringify({ hubUrl, hubName, hubNodeId, invite, uiNonce, localNodeName, localNodeId, auto: Boolean(auto) }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Xác nhận Gia nhập Swarm • TunLink</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #070b14;
      --card: rgba(15, 23, 42, 0.88);
      --border: rgba(148, 163, 184, 0.22);
      --accent: #38bdf8;
      --accent2: #818cf8;
      --ok: #34d399;
      --warn: #fbbf24;
      --err: #f87171;
      --text: #f1f5f9;
      --muted: #94a3b8;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at top right, rgba(56,189,248,0.16), transparent 45%),
                  radial-gradient(circle at bottom left, rgba(129,140,248,0.16), transparent 45%),
                  var(--bg);
      color: var(--text);
    }
    .card {
      width: 100%;
      max-width: 520px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 18px;
      padding: 26px;
      backdrop-filter: blur(18px);
      box-shadow: 0 24px 60px rgba(0,0,0,0.55);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      background: rgba(56,189,248,0.14);
      border: 1px solid rgba(56,189,248,0.35);
      color: var(--accent);
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 12px;
    }
    h1 { margin: 0 0 8px; font-size: 21px; }
    p { margin: 0 0 14px; color: var(--muted); font-size: 14px; line-height: 1.5; }
    .info-box {
      background: rgba(2, 6, 23, 0.6);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 14px;
      margin: 14px 0;
      font-size: 13px;
    }
    .row { display: flex; justify-content: space-between; gap: 12px; padding: 5px 0; border-bottom: 1px dashed rgba(148,163,184,0.14); }
    .row:last-child { border-bottom: none; }
    .lbl { color: var(--muted); }
    .val { font-weight: 600; text-align: right; word-break: break-all; }
    .notice {
      background: rgba(52, 211, 153, 0.1);
      border: 1px solid rgba(52, 211, 153, 0.3);
      color: #a7f3d0;
      border-radius: 12px;
      padding: 12px 14px;
      font-size: 13px;
      line-height: 1.5;
      margin: 14px 0;
    }
    .sas-box {
      display: none;
      text-align: center;
      padding: 16px;
      border-radius: 12px;
      background: rgba(251, 191, 36, 0.1);
      border: 1px solid rgba(251, 191, 36, 0.35);
      margin: 14px 0;
    }
    .sas-code { font-size: 28px; font-weight: 800; letter-spacing: 3px; color: var(--warn); margin: 6px 0; }
    .actions { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 18px; }
    button, a.btn {
      flex: 1;
      min-width: 160px;
      padding: 12px 16px;
      border-radius: 11px;
      border: none;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      text-align: center;
      text-decoration: none;
      transition: opacity 0.15s, transform 0.1s;
    }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-primary {
      background: linear-gradient(135deg, var(--accent), var(--accent2));
      color: #06101f;
    }
    .btn-ghost {
      background: rgba(148, 163, 184, 0.14);
      color: var(--text);
      border: 1px solid var(--border);
    }
    .status { margin-top: 14px; font-size: 13px; min-height: 20px; color: var(--muted); }
    .status.ok { color: var(--ok); font-weight: 600; }
    .status.err { color: var(--err); font-weight: 600; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">🛡️ TunLink Zero-Trust Swarm Join</div>
    <h1>Xác nhận Gia nhập Swarm</h1>
    <p>Trình duyệt đang yêu cầu kết nối máy cục bộ này vào một cụm Swarm TunLink.</p>

    <div class="info-box">
      <div class="row"><span class="lbl">Máy của bạn (Local)</span><span class="val">${escapeHtml(localNodeName)} (${escapeHtml(localNodeId)})</span></div>
      <div class="row"><span class="lbl">Swarm đích</span><span class="val">${escapeHtml(hubName || hubNodeId || hubUrl)}</span></div>
      <div class="row"><span class="lbl">Địa chỉ Swarm</span><span class="val">${escapeHtml(hubUrl)}</span></div>
      ${invite ? '<div class="row"><span class="lbl">Chế độ</span><span class="val">Mã mời 1 chạm (Invite Token)</span></div>' : '<div class="row"><span class="lbl">Chế độ</span><span class="val">Gửi yêu cầu chờ chủ Swarm duyệt</span></div>'}
    </div>

    <div class="notice">
      <strong>🔒 Bảo mật Zero-Trust:</strong> Việc gia nhập Swarm <strong>KHÔNG</strong> cấp quyền điều khiển máy tính này từ xa (Terminal, File, Màn hình, Cài đặt) cho các máy khác trong Swarm. Máy khác chỉ điều khiển được máy này nếu bạn chủ động cấp quyền hoặc nhập đúng <strong>Mã PIN điều khiển</strong> của máy này.
    </div>

    <div class="sas-box" id="sasBox">
      <div style="font-size:12px;color:var(--muted);">Mã đối chiếu xác thực (SAS) — kiểm tra khớp trên máy chủ Swarm:</div>
      <div class="sas-code" id="sasCode">---</div>
      <div style="font-size:12px;color:var(--muted);">Đang chờ chủ Swarm bấm duyệt...</div>
    </div>

    <div class="actions">
      <button class="btn-primary" id="joinConfirmBtn">✅ Đồng ý Gia nhập Swarm này</button>
      <button class="btn-ghost" id="closeBtn" type="button">Đóng</button>
    </div>
    <div class="status" id="statusMsg"></div>
  </div>

  <script>
    const DATA = ${payloadJson};
    const btn = document.getElementById('joinConfirmBtn');
    const closeBtn = document.getElementById('closeBtn');
    const statusEl = document.getElementById('statusMsg');
    const sasBox = document.getElementById('sasBox');
    const sasCodeEl = document.getElementById('sasCode');
    let pollTimer = null;
    let hasJoined = false;

    closeBtn.addEventListener('click', () => {
      if (window.opener) { window.close(); } else { window.location.href = '/'; }
    });

    function onJoined(hubNodeId) {
      hasJoined = true;
      if (pollTimer) clearInterval(pollTimer);
      statusEl.className = 'status ok';
      statusEl.textContent = '🎉 Đã gia nhập Swarm thành công! Bạn có thể quay lại trang Swarm.';
      btn.disabled = true;
      btn.textContent = '✅ Đã gia nhập Swarm';
      try {
        window.opener?.postMessage({ type: 'tunlink-swarm-joined', hubNodeId: hubNodeId || DATA.hubNodeId }, '*');
      } catch {}
    }

    async function pollStatus(reqId, hubNodeId) {
      try {
        const res = await fetch('/api/swarm/local-join-status?reqId=' + encodeURIComponent(reqId) + '&hubNodeId=' + encodeURIComponent(hubNodeId || ''));
        const st = await res.json();
        if (st.status === 'joined') {
          onJoined(st.hubNodeId || hubNodeId);
        } else if (st.status === 'rejected' || st.status === 'not_found') {
          clearInterval(pollTimer);
          statusEl.className = 'status err';
          statusEl.textContent = st.error || 'Chủ Swarm đã từ chối hoặc yêu cầu đã hết hạn.';
          btn.disabled = false;
        }
      } catch {}
    }

    btn.addEventListener('click', async () => {
      if (hasJoined) return;
      btn.disabled = true;
      statusEl.className = 'status';
      statusEl.textContent = 'Đang gửi yêu cầu gia nhập Swarm...';
      try {
        const res = await fetch('/api/swarm/local-join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            hubUrl: DATA.hubUrl,
            hubName: DATA.hubName,
            hubNodeId: DATA.hubNodeId,
            invite: DATA.invite,
            uiNonce: DATA.uiNonce
          })
        });
        const out = await res.json();
        if (!res.ok) {
          statusEl.className = 'status err';
          statusEl.textContent = out.error || 'Không thể gia nhập Swarm.';
          btn.disabled = false;
          return;
        }
        if (out.joined) {
          onJoined(out.hubNodeId);
          return;
        }
        if (out.status === 'pending_approval') {
          sasCodeEl.textContent = out.verificationCode || '---';
          sasBox.style.display = 'block';
          statusEl.textContent = 'Đã gửi yêu cầu! Vui lòng nhờ chủ Swarm xác nhận...';
          pollTimer = setInterval(() => pollStatus(out.reqId, out.hubNodeId || DATA.hubNodeId), 2000);
        }
      } catch (err) {
        statusEl.className = 'status err';
        statusEl.textContent = 'Lỗi kết nối: ' + err.message;
        btn.disabled = false;
      }
    });

    if (DATA.auto && DATA.invite && DATA.hubUrl) {
      setTimeout(() => btn.click(), 120);
    }
  </script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// FIX(iss-26b0f18f): Server từng trả 500 kèm thông điệp thô "fetch failed" tại
// POST /api/ai/v1/chat/completions (và các route proxy AI khác) mỗi khi không
// gọi được peer / Ollama / External API. "fetch failed" là TypeError của undici
// khi TCP/DNS thất bại; nó bị ném thẳng lên trên và biến thành 500 + text/plain
// nên client OpenAI-compatible lẫn chat.js đều không đọc được nguyên nhân.
//
// Cách sửa: đổi tên handler cũ thành handleRequestInner và bọc lại bằng một lớp
// chuẩn hoá lỗi. Mọi lỗi mạng giờ được dịch thành phản hồi JSON có cấu trúc:
//   * route OpenAI-compatible (/.../v1/chat/completions, /v1/completions, ...)
//       -> 502 { error: { message, type, code, param } }
//   * route nội bộ khác -> 502 { ok: false, error, code }
// ---------------------------------------------------------------------------
function describeFetchFailure(err) {
  const cause = err && typeof err === 'object' ? err.cause : null;
  const code = String((cause && cause.code) || (err && err.code) || '').toUpperCase();
  const name = String((err && err.name) || '');
  const raw = String((err && err.message) || err || '');
  if (name === 'AbortError' || name === 'TimeoutError') {
    return { code: 'upstream_timeout', message: 'Máy chia sẻ AI không phản hồi kịp thời (hết thời gian chờ).' };
  }
  if (code === 'ECONNREFUSED') {
    return { code: 'peer_unreachable', message: 'Không kết nối được máy chia sẻ AI (cổng bị từ chối).' };
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ERR_NAME_NOT_RESOLVED') {
    return { code: 'peer_dns', message: 'Không phân giải được tên/địa chỉ máy chia sẻ AI (DNS).' };
  }
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'UND_ERR_SOCKET') {
    return { code: 'peer_closed', message: 'Máy chia sẻ AI đóng kết nối giữa chừng khi đang trả phản hồi.' };
  }
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT') {
    return { code: 'upstream_timeout', message: 'Hết thời gian chờ khi gọi máy chia sẻ AI / External API.' };
  }
  if (/fetch failed/i.test(raw)) {
    return { code: 'upstream_unreachable', message: 'Không gọi được máy chia sẻ AI / External API (peer offline hoặc mất mạng).' };
  }
  return { code: 'upstream_error', message: raw || 'Lỗi không xác định khi gọi upstream.' };
}

// Gom các địa chỉ khả dụng của một peer (LAN -> Tailscale -> remote) để proxy AI
// không "fetch failed" chỉ vì một địa chỉ cũ của máy chia sẻ.
function peerBaseCandidates(peerNode, peerCfg) {
  const raw = [];
  try {
    raw.push(getPeerBaseUrl(peerNode, peerCfg));
  } catch {
    raw.push('');
  }
  const port = Number(peerCfg && peerCfg.httpPort) || 48788;
  raw.push(peerCfg && peerCfg.lanUrl);
  raw.push(peerCfg && peerCfg.lanIp ? `http://${peerCfg.lanIp}:${port}` : '');
  raw.push(peerCfg && peerCfg.tailscaleIp ? `http://${peerCfg.tailscaleIp}:${port}` : '');
  raw.push(peerCfg && peerCfg.remoteUrl);
  return [...new Set(raw.map((u) => String(u || '').trim().replace(/\/+$/, '')).filter(Boolean))];
}

function sendNormalizedError(req, res, err) {
  let pathname = String((req && req.url) || '/');
  try {
    pathname = new URL(pathname, `http://${(req && req.headers && req.headers.host) || 'localhost'}`).pathname;
  } catch {
    const q = pathname.indexOf('?');
    if (q >= 0) pathname = pathname.slice(0, q);
  }
  if (!res || res.headersSent || res.writableEnded) {
    try {
      if (res && typeof res.destroy === 'function') res.destroy();
    } catch { }
    return { handled: false, pathname };
  }
  // FIX(iss-fc3a7ca1): lỗi phía client (4xx) không phải lỗi upstream — giữ nguyên
  // status gốc (400 INVALID_JSON / 413 PAYLOAD_TOO_LARGE ...) thay vì ép thành 502/504.
  const passthroughStatus = Number(err && err.statusCode);
  if (Number.isFinite(passthroughStatus) && passthroughStatus >= 400 && passthroughStatus < 500) {
    const clientCode = String((err && err.code) || 'BAD_REQUEST');
    const clientMessage = String((err && err.message) || 'Bad request');
    try {
      console.error(`[tunlink] ${String((req && req.method) || '?')} ${pathname} -> ${passthroughStatus} (${clientCode}) ${clientMessage}`);
    } catch { }
    const clientPayload = { ok: false, code: clientCode, error: clientMessage };
    try {
      res.writeHead(passthroughStatus, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(clientPayload));
    } catch {
      try {
        if (res && typeof res.destroy === 'function') res.destroy();
      } catch { }
    }
    return { handled: true, status: passthroughStatus, code: clientCode, payload: clientPayload };
  }
  const info = describeFetchFailure(err);
  const isAbort = String((err && err.name) || '') === 'AbortError';
  const status = isAbort ? 504 : 502;
  const isOpenAiRoute = /\/v1\/(chat\/completions|completions|embeddings|images\/generations)$/.test(pathname);
  try {
    console.error(`[tunlink] ${String((req && req.method) || '?')} ${pathname} -> ${status} (${info.code}) ${String((err && err.message) || err)}`);
  } catch { }
  const payload = isOpenAiRoute
    ? { error: { message: info.message, type: 'server_error', code: info.code, param: null } }
    : { ok: false, error: info.message, code: info.code };
  try {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(payload));
  } catch {
    try {
      if (res && typeof res.destroy === 'function') res.destroy();
    } catch { }
  }
  return { handled: true, status, code: info.code, payload };
}

// FIX(iss-4d4df39c): Ánh xạ kết quả cài đặt phần mềm -> HTTP status, khớp thiết kế iss-6ea81311.
// Khi apt/dpkg đang giữ lock thì đó là xung đột tài nguyên TẠM thời (retry được),
// không phải request sai => phải là 409 + code "aptLockBusy" thay vì 400/200 lẫn lộn,
// để UI/CLI và peer proxy phân biệt được mà tự động thử lại.
function toSoftwareInstallHttpResponse(out) {
  const payload = out && typeof out === 'object' ? { ...out } : {};
  // FIX(iss-4d4df39c): khi kết quả đi qua peer proxy (JSON) `aptLockBusy` có thể thành chuỗi
  // "true"; nếu chỉ so sánh === true thì lock bị nhận nhầm là lỗi thường (400) và UI không tự retry.
  const rawLockFlag = payload.aptLockBusy;
  const lockBusy =
    rawLockFlag === true ||
    rawLockFlag === 1 ||
    ['true', '1'].includes(String(rawLockFlag ?? '').trim().toLowerCase());
  if (lockBusy) {
    return {
      status: 409,
      payload: {
        ...payload,
        ok: false,
        code: 'aptLockBusy',
        error: String(payload.error || '').trim() || 'Trình quản lý gói của hệ thống đang bận (apt/dpkg lock). Vui lòng thử lại sau ít phút.'
      }
    };
  }
  // Giữ nguyên ngữ nghĩa cũ: cần mật khẩu sudo vẫn là 200 (không phải lỗi).
  const ok = payload.ok === true || payload.needsSudoPassword === true;
  // FIX(iss-4d4df39c): chuẩn hoá payload để client (UI/CLI/peer proxy) không phải đoán `undefined`.
  // Trước đây kết quả rỗng khiến `payload.ok` là undefined nên UI hiển thị nhầm "thành công"
  // và nhánh lỗi không có `error` để hiện thông điệp.
  payload.ok = ok;
  if (!ok && !String(payload.error || '').trim()) {
    payload.error = 'Cài đặt phần mềm thất bại (không rõ nguyên nhân). Vui lòng thử lại.';
  }
  return { status: ok ? 200 : 400, payload };
}

async function handleRequest(req, res) {
  // FIX(iss-4d4df39c): GET /api/health là 'nhịp tim' của UI/CLI/peer-proxy và là nguồn phát hiện
  // phiên bản sau khi cập nhật. Nếu Cloudflare hoặc trình duyệt cache lại phản hồi cũ thì
  // update-reload-guard đọc nhầm bootId/appVersion cũ -> reload sai hoặc lặp vô hạn.
  // Đặt header no-store ở entry point sớm nhất (res.setHeader) để MỌI nhánh trả lời của
  // /api/health (sendJson mặc định, 503 khi bảo trì, lỗi bắt ngoài) đều không bị cache.
  try {
    const healthPath = String((req && req.url) || '').split('?')[0].replace(/\/+$/, '');
    if (healthPath === '/api/health') {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('CDN-Cache-Control', 'no-store');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  } catch {}
  try {
    return await handleRequestInner(req, res);
  } catch (err) {
    return sendNormalizedError(req, res, err);
  }
}

async function handleRequestInner(req, res) {
  // FIX(iss-c5627665): trước đây `webCtx` chỉ được khai báo bằng `const` bên trong khối auth,
  // nên các handler khác (vd. GET /api/mesh/nodes) tham chiếu tới nó sẽ ném
  // ReferenceError "webCtx is not defined" -> server trả 500.
  // Khai báo ở phạm vi hàm với mặc định an toàn: coi như thiết bị từ xa (không phải local),
  // không bị chặn điều khiển, và không tự ý từ chối yêu cầu.
  let webCtx = { ok: true, isLocal: false, authMethod: 'unresolved', controlDenied: false };
  try {
    webCtx.isLocal = isLocalRequest(req);
  } catch {}
  const rawReqUrl = String(req.url || '/');
  const qIdx = rawReqUrl.indexOf('?');
  const rawReqPath = qIdx >= 0 ? rawReqUrl.slice(0, qIdx) : rawReqUrl;
  const preSearch = qIdx >= 0 ? rawReqUrl.slice(qIdx) : '';
  let prePathname = rawReqPath;
  if (!rawReqPath.startsWith('/dav') && !/^\/\d+\/dav(?:\/|$)/.test(rawReqPath)) {
    try {
      const preUrl = new URL(rawReqUrl, `http://${req.headers.host || 'localhost'}`);
      prePathname = preUrl.pathname;
    } catch {}
  }

  if (prePathname === '/dav' || prePathname.startsWith('/dav/')) {
    return await nasHost.handleWebdavRequest(req, res, prePathname);
  }
  const preDavSlot = parseSlotRoute(prePathname);
  if (preDavSlot && (preDavSlot.restPath === '/dav' || preDavSlot.restPath.startsWith('/dav/'))) {
    const { slotToNode } = syncNodeSlots(config, saveConfig);
    const targetNodeId = slotToNode[preDavSlot.slotStr];
    if (!targetNodeId) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(`Chưa có máy nào ở vị trí /${preDavSlot.slot}.`);
    }
    if (targetNodeId === config.nodeId) {
      return await nasHost.handleWebdavRequest(req, res, preDavSlot.restPath, { davPrefix: `/${preDavSlot.slotStr}` });
    }
    const resolved = findLinkedTarget(targetNodeId, null);
    const hasWs = Boolean(agentTunnel.hasSession(targetNodeId));
    if (!resolved || resolved.isSelf || !resolved.node?.online || (!resolved.baseUrl && !hasWs)) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(`Máy #${preDavSlot.slot} hiện đang offline.`);
    }
    let rewrittenDest = '';
    if (req.headers.destination) {
      try {
        const rawDest = String(req.headers.destination);
        const isAbs = /^https?:\/\//i.test(rawDest);
        const destUrl = isAbs ? new URL(rawDest) : null;
        const origPath = destUrl ? destUrl.pathname : rawDest;
        const slotPrefix = `/${preDavSlot.slotStr}`;
        if (origPath.startsWith(`${slotPrefix}/dav`)) {
          const stripped = origPath.slice(slotPrefix.length);
          rewrittenDest = destUrl ? `${destUrl.origin}${stripped}${destUrl.search}` : stripped;
        }
      } catch {}
    }
    const extraDavHeaders = {
      'x-tunlink-dav-prefix': `/${preDavSlot.slotStr}`,
      ...(rewrittenDest ? { destination: rewrittenDest } : {})
    };
    if ((!resolved.baseUrl || resolved.baseUrl.startsWith('agent-ws://') || resolved.node?.routeType === 'agent-ws') && hasWs) {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const rawBuf = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const wsHeaders = {
        ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
        ...(req.headers.depth !== undefined ? { depth: String(req.headers.depth) } : {}),
        ...(req.headers['content-type'] ? { 'content-type': req.headers['content-type'] } : {}),
        ...(req.headers.range ? { range: req.headers.range } : {}),
        ...(req.headers.overwrite ? { overwrite: req.headers.overwrite } : {}),
        ...(req.headers['lock-token'] ? { 'lock-token': req.headers['lock-token'] } : {}),
        ...(rewrittenDest ? { destination: rewrittenDest } : req.headers.destination ? { destination: req.headers.destination } : {}),
        'x-tunlink-dav-prefix': `/${preDavSlot.slotStr}`
      };
      const wsRes = await agentTunnel.fetchLike(targetNodeId, `${preDavSlot.restPath}${preSearch}`, {
        method: req.method,
        headers: wsHeaders,
        body: rawBuf,
        timeoutMs: 180000
      });
      const outHdrs = {};
      if (wsRes.headers && typeof wsRes.headers.forEach === 'function') {
        wsRes.headers.forEach((v, k) => { outHdrs[k] = v; });
      }
      res.writeHead(wsRes.status || 200, outHdrs);
      const outBuf = Buffer.from(await wsRes.arrayBuffer());
      return res.end(outBuf);
    }
    return await proxyPeerSlotRequest({
      req,
      res,
      targetBaseUrl: resolved.baseUrl,
      targetApiPath: preDavSlot.restPath,
      search: preSearch,
      clientIp: getClientIp(req),
      extraHeaders: extraDavHeaders
    });
  }

  if (req.method === 'OPTIONS') {
    let optPath = '';
    try {
      optPath = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;
    } catch {}
    const reqOrigin = String(req.headers.origin || '').trim();
    if (isPinSensitivePath(optPath) || isLocalOriginRestrictedPath(optPath)) {
      if (reqOrigin && !isTrustedPortalOrigin(req)) {
        res.writeHead(403, { Vary: 'Origin' });
        return res.end();
      }
      res.writeHead(204, {
        ...buildPinCorsHeaders(req),
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-TunLink-Node, X-TunLink-Origin-Node, X-TunLink-Pin, X-TunLink-Portal-Proxy, X-TunLink-Chat-Proxy, X-TunLink-Chat-Local, Range, X-File-Name, X-Target-Node, X-Target-Dir, X-Project-Id, X-Sub-Dir',
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
        'Access-Control-Expose-Headers': 'X-Screen-Width, X-Screen-Height, X-File-Name'
      });
      return res.end();
    }
    const reqAllowHeaders = String(req.headers['access-control-request-headers'] || '')
      .replace(/[\r\n]/g, '')
      .trim();
    const allowHeaders = reqAllowHeaders
      ? `${reqAllowHeaders}, Content-Type, Authorization, X-API-Key, api-key`
      : 'Content-Type, Authorization, X-API-Key, api-key, X-TunLink-Node, X-TunLink-Origin-Node, X-TunLink-Pin, X-TunLink-Portal-Proxy, X-File-Name, X-Target-Node, X-Target-Dir, X-Project-Id, X-Sub-Dir';
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Private-Network': 'true',
      'Access-Control-Allow-Headers': allowHeaders,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Expose-Headers': 'X-Screen-Width, X-Screen-Height, X-File-Name',
      'Access-Control-Max-Age': '86400'
    });
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname = url.pathname;
  const clientIp = getClientIp(req);
  const directRemoteIp = normalizeIp(req.socket?.remoteAddress || '');

  if (isLocalRequest(req) && (isPinSensitivePath(pathname) || isLocalOriginRestrictedPath(pathname))) {
    const restrictedCors = buildPinCorsHeaders(req);
    res.__tunlinkCorsHeaders = {
      ...restrictedCors,
      'Access-Control-Expose-Headers': 'X-Screen-Width, X-Screen-Height, X-File-Name'
    };
    if (req.headers.origin && !isTrustedPortalOrigin(req)) {
      return sendJson(res, 403, { error: 'Origin không được phép truy cập điều khiển máy cục bộ.' }, restrictedCors);
    }
  }

  try {
    // =========================================================
    // 0. MULTI-MACHINE SLOT GATEWAY PROXY (/<slot>/api/... -> Machine #1, #2, #3...)
    //    Lets external machines & apps connect via https://tunlink.yourdomain.com/1, /2, /3!
    //    Also lets authenticated Hub Web Portal users manage Machine #2 / #3's own settings directly!
    // =========================================================
    const slotMatch = parseSlotRoute(pathname);
    if (slotMatch && slotMatch.restPath.startsWith('/api/')) {
      const { slotToNode } = syncNodeSlots(config, saveConfig);
      const targetNodeId = slotToNode[slotMatch.slotStr];
      if (!targetNodeId) {
        return sendJson(res, 404, {
          error: `Chưa có máy nào ở vị trí /${slotMatch.slot}.`,
          slot: slotMatch.slot
        });
      }
      const isGatewayAllowed = isAllowedGatewayApiPath(slotMatch.restPath);
      const isPortalSlotAllowed = isAllowedPortalSlotApiPath(slotMatch.restPath);
      let usePortalProxyAuth = false;

      if (isPortalSlotAllowed && !isGatewayAllowed) {
        const portalAuth = getWebAuthContext(req, slotMatch.restPath);
        if (!portalAuth.ok) {
          return sendJson(res, 401, {
            error: 'Vui lòng đăng nhập mật khẩu để chỉnh cài đặt máy qua cổng /slot.',
            code: 'AUTH_REQUIRED'
          });
        }
        usePortalProxyAuth = true;
      } else if (isPortalSlotAllowed && isGatewayAllowed) {
        // Overlap (e.g. /api/remote/config, /api/remote/quick-tunnel, /api/remote/test):
        // Attach peer portal auth automatically when caller is an authenticated Web Portal user
        if (getWebAuthContext(req, slotMatch.restPath).ok) {
          usePortalProxyAuth = true;
        }
      } else if (!isGatewayAllowed) {
        return sendJson(res, 403, { error: 'Endpoint này không được phép chuyển tiếp qua cổng /slot.' });
      }

      if (targetNodeId === config.nodeId) {
        // Slot points to THIS Hub machine: rewrite internally to /api/...
        pathname = slotMatch.restPath;
      } else {
        const resolved = findLinkedTarget(targetNodeId, null);
        const hasWs = Boolean(agentTunnel.hasSession(targetNodeId));
        if (!resolved || resolved.isSelf || !resolved.node?.online || (!resolved.baseUrl && !hasWs)) {
          return sendJson(res, 503, {
            error: `Máy #${slotMatch.slot} (${config.trustedPeers?.[targetNodeId]?.nodeName || targetNodeId}) hiện đang offline.`,
            slot: slotMatch.slot,
            nodeId: targetNodeId
          });
        }
        const extraHeaders = usePortalProxyAuth && resolved.peer
          ? { ...peerAuthHeaders(resolved.peer), 'x-tunlink-portal-proxy': '1' }
          : null;

        if ((!resolved.baseUrl || resolved.baseUrl.startsWith('agent-ws://') || resolved.node?.routeType === 'agent-ws') && hasWs) {
          const chunks = [];
          for await (const ch of req) chunks.push(ch);
          const rawBody = chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : undefined;
          const originNodeHdr = req.headers['x-tunlink-origin-node'] || req.headers['x-tunlink-node'];
          const wsHeaders = {
            ...(req.headers['content-type'] ? { 'Content-Type': req.headers['content-type'] } : {}),
            ...(originNodeHdr ? { 'x-tunlink-origin-node': String(originNodeHdr).trim() } : {}),
            ...(extraHeaders || {})
          };
          const wsRes = await agentTunnel.fetchLike(targetNodeId, `${slotMatch.restPath}${url.search || ''}`, {
            method: req.method,
            headers: wsHeaders,
            body: rawBody
          });
          const wsText = await wsRes.text();
          if (req.method === 'POST' && slotMatch.restPath === '/api/config') {
            setTimeout(() => discovery.pollTrustedPeers().catch(() => {}), 250);
          }
          res.writeHead(wsRes.status || 200, {
            'Content-Type': wsRes.headers?.get?.('content-type') || 'application/json; charset=utf-8'
          });
          return res.end(wsText);
        }

        await proxyPeerSlotRequest({
          req,
          res,
          targetBaseUrl: resolved.baseUrl,
          targetApiPath: slotMatch.restPath,
          search: url.search || '',
          clientIp,
          extraHeaders
        });
        if (req.method === 'POST' && slotMatch.restPath === '/api/config') {
          setTimeout(() => discovery.pollTrustedPeers().catch(() => {}), 250);
        }
        return;
      }
    }

    // =========================================================
    // 0.5. PER-MACHINE EXTERNAL API SLOT GATEWAY (/<slot>/v1/* -> Machine #1, #2, #3...)
    //      Allows 3rd-party tools & Hermes Agent to target any machine via https://domain/<slot>/v1
    //      using that machine's own API Key (zero cookies / zero internal headers leaked).
    // =========================================================
    const normSlotRest = slotMatch ? normalizeExternalV1Path(slotMatch.restPath) : '';
    if (slotMatch && (normSlotRest === '/v1' || normSlotRest.startsWith('/v1/'))) {
      const { slotToNode } = syncNodeSlots(config, saveConfig);
      const targetNodeId = slotToNode[slotMatch.slotStr];
      if (!targetNodeId) {
        const err = buildOpenAiError(404, `Machine slot /${slotMatch.slot} does not exist.`, 'invalid_request_error', 'SLOT_NOT_FOUND');
        res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify(err.body));
      }
      if (targetNodeId === config.nodeId) {
        pathname = normSlotRest;
      } else {
        const forwarded = await forwardExternalV1ToNode(targetNodeId, {
          req,
          res,
          v1Path: normSlotRest,
          search: url.search || '',
          clientIp
        });
        if (!forwarded) {
          const err = buildOpenAiError(503, `Machine #${slotMatch.slot} is currently offline.`, 'service_unavailable', 'MACHINE_OFFLINE');
          res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify(err.body));
        }
        return;
      }
    }

    // =========================================================
    // 1. PUBLIC ENDPOINTS (Minimal info + Mutual Pairing Handshake)
    // =========================================================
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        app: 'TunLink',
        version: APP_VERSION,
        status: 'ok',
        bootId: SERVER_BOOT_ID,
        startedAt: SERVER_STARTED_AT,
        updaterStatus: updater?.state?.status || 'idle',
        nodeId: config.nodeId,
        nodeName: config.nodeName,
        machineId: config.machineId || getMachineHardwareId(),
        physicalHostId: computePhysicalHostId([...(config.selfMacAddresses || []), config.selfMacAddress].filter(Boolean)),
        platform: os.platform(),
        remoteReady: Boolean(tunnel.getActivePublicUrl()),
        bootIdentity: (() => {
          try {
            return readBootIdentity();
          } catch (err) {
            return { mismatch: false, reason: '', error: err?.message || String(err) };
          }
        })(),
        disk: (() => {
          try {
            return readDiskHealth();
          } catch (err) {
            return { level: 'unknown', volumes: [], warnings: [], error: err?.message || String(err) };
          }
        })()
      }, { 'Cache-Control': 'no-store' });
    }

    if (req.method === 'GET' && pathname === '/.well-known/ai-node.json') {
      try {
        const profile = await getLocalProfile().catch(() => null);
        const manifest = await buildAiNodeManifest({
          config,
          appVersion: APP_VERSION,
          powerManager,
          aiPool,
          externalApi,
          swarmLedger,
          ollamaModels: profile?.ollama?.models || []
        });
        return sendJson(res, 200, manifest, {
          'Cache-Control': 'no-cache',
          'Access-Control-Allow-Origin': '*'
        });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err?.message || 'Failed to build ai-node manifest' });
      }
    }

    // =========================================================
    // 1.02. TUNLINK CONNECT & INTEGRATION HUB
    //      /hub studio, /hub/v1 OpenAI gateway, /hub/webhook/:id, /api/hub/*
    // =========================================================
    try {
      const hubHandled = await integrationHub.handleHttp({
        req,
        res,
        url,
        pathname,
        clientIp
      });
      if (hubHandled) return;
    } catch (hubErr) {
      console.warn(`[Hub] ${req.method} ${pathname} lỗi: ${hubErr.message}`);
      return sendJson(res, hubErr.statusCode || 500, {
        ok: false,
        error: hubErr.message || 'Integration Hub error'
      });
    }

    // =========================================================
    // 1.05. PUBLIC INTERNET SWARM ALLIANCE P2P PROTOCOL (Ed25519 + Official Version Attestation)
    // =========================================================
    if (pathname.startsWith('/api/alliance/p2p/')) {
      try {
        if (req.method === 'GET' && pathname === '/api/alliance/p2p/info') {
          const info = await swarmAlliance.handleP2pInfo();
          return sendJson(res, 200, info);
        }
        if (req.method === 'POST' && pathname === '/api/alliance/p2p/handshake') {
          const body = await readJsonBody(req);
          const out = await swarmAlliance.handleP2pHandshake(body);
          return sendJson(res, out.status || 200, out.body);
        }
        if (req.method === 'POST' && pathname === '/api/alliance/p2p/group/handshake') {
          const body = await readJsonBody(req);
          const out = await swarmAlliance.handleP2pGroupHandshake(body);
          return sendJson(res, out.status || 200, out.body);
        }
        if (req.method === 'GET' && pathname === '/api/alliance/p2p/chain') {
          const out = swarmAlliance.handleP2pGetChain();
          return sendJson(res, out.status || 200, out.body);
        }
        if (req.method === 'POST' && pathname === '/api/alliance/p2p/chain/gossip') {
          const body = await readJsonBody(req);
          const out = await swarmAlliance.handleP2pChainGossip(body);
          return sendJson(res, out.status || 200, out.body);
        }
        if (req.method === 'POST' && pathname === '/api/alliance/p2p/execute') {
          const body = await readJsonBody(req);
          const out = await swarmAlliance.handleP2pExecute(body);
          return sendJson(res, out.status || 200, out.body);
        }
        if (req.method === 'POST' && pathname === '/api/alliance/p2p/settle') {
          const body = await readJsonBody(req);
          const out = await swarmAlliance.handleP2pSettle(body);
          return sendJson(res, out.status || 200, out.body);
        }
        return sendJson(res, 404, { ok: false, error: `Alliance P2P endpoint không tồn tại: ${pathname}` });
      } catch (err) {
        return sendJson(res, err.statusCode || 400, {
          ok: false,
          code: err.code || 'ALLIANCE_P2P_ERROR',
          error: err.message || 'Lỗi xử lý giao thức Liên minh Swarm.'
        });
      }
    }

    // =========================================================
    // 1.08. EXTERNAL API GATEWAY (OpenAI-Compatible /v1/* + Hermes Agent & 3rd-Party Access)
    //       Authenticated strictly via scoped Bearer sk-tl-... / x-api-key.
    //       NEVER grants access to internal /api/* administration endpoints.
    // =========================================================
    const rawV1Candidate = normalizeExternalV1Path(pathname);
    const hasIncomingExtKey = Boolean(externalApi.extractBearerKey(req));
    const wantsHtmlBrowser = String(req.headers.accept || '').toLowerCase().includes('text/html');
    const isExternalV1Request =
      pathname === '/v1' ||
      pathname.startsWith('/v1/') ||
      ((rawV1Candidate === '/v1/models' ||
        rawV1Candidate.startsWith('/v1/models/') ||
        rawV1Candidate === '/v1/chat/completions') &&
        hasIncomingExtKey &&
        !wantsHtmlBrowser);

    if (isExternalV1Request) {
      const v1Path = rawV1Candidate;
      if (integrationHub.isHubKeyRequest(req)) {
        let hubBody = null;
        if (req.method === 'POST') {
          try {
            hubBody = await readJsonBody(req);
          } catch (parseErr) {
            const err = buildOpenAiError(400, `Invalid JSON body: ${parseErr.message}`);
            res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
            return res.end(JSON.stringify(err.body));
          }
        }
        const handled = await integrationHub.gateway.handle({
          req,
          res,
          urlPath: v1Path,
          clientIp,
          body: hubBody
        });
        if (handled) return;
      }
      const extAuth = externalApi.authenticateRequest(req, clientIp);
      if (!extAuth.ok) {
        if (
          extAuth.code === 'INVALID_API_KEY' &&
          extAuth.keyHash &&
          !req.headers['x-tunlink-extapi-forwarded']
        ) {
          const remoteOwner = await findRemoteOwnerByKeyHash(extAuth.keyHash).catch(() => null);
          if (remoteOwner?.nodeId) {
            const proxied = await forwardExternalV1ToNode(remoteOwner.nodeId, {
              req,
              res,
              v1Path,
              search: url.search || '',
              clientIp,
              extraHeaders: { 'x-tunlink-extapi-forwarded': '1' }
            }).catch(() => false);
            if (proxied) return;
          }
        }
        externalApi.recordAuthFailure({
          status: extAuth.status || 401,
          code: extAuth.code || 'AUTH_ERROR',
          error: extAuth.error,
          endpoint: v1Path,
          clientIp,
          userAgent: req.headers['user-agent'] || ''
        });
        const err = buildOpenAiError(extAuth.status || 401, extAuth.error, extAuth.type || 'authentication_error', extAuth.code);
        const hdrs = {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*'
        };
        if (extAuth.retryAfterSec) hdrs['Retry-After'] = String(extAuth.retryAfterSec);
        res.writeHead(err.status, hdrs);
        return res.end(JSON.stringify(err.body));
      }

      const extKey = extAuth.key;
      const allNodes = await getLinkedNodes();
      const { nodeToSlot } = syncNodeSlots(config, saveConfig);
      const extCtx = {
        config,
        linkedNodes: allNodes,
        nodeToSlot,
        aiPoolState: aiPool.getPublicState(),
        modelLab
      };

      if (req.method === 'GET' && (v1Path === '/v1' || v1Path === '/v1/status' || v1Path === '/v1/swarm/info')) {
        const statusData = await externalApi.handleStatusForKey(extKey, extCtx);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify(statusData));
      }

      if (req.method === 'GET' && v1Path === '/v1/models') {
        const list = externalApi.listModelsForKey(extKey, extCtx);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify(list));
      }

      if (req.method === 'GET' && v1Path.startsWith('/v1/models/')) {
        const requestedModelId = decodeURIComponent(v1Path.slice('/v1/models/'.length));
        const list = externalApi.listModelsForKey(extKey, extCtx);
        const foundModel = (list.data || []).find((m) => m.id === requestedModelId);
        if (!foundModel) {
          const err = buildOpenAiError(404, `Model "${requestedModelId}" not found or not permitted for this API key.`, 'invalid_request_error', 'MODEL_NOT_FOUND');
          res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify(err.body));
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify(foundModel));
      }

      if (req.method === 'POST' && v1Path === '/v1/chat/completions') {
        let body = {};
        try {
          body = await readJsonBody(req);
        } catch (parseErr) {
          const err = buildOpenAiError(400, `Invalid JSON body: ${parseErr.message}`);
          res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify(err.body));
        }
        return await externalApi.handleChatCompletions({
          key: extKey,
          body,
          req,
          res,
          clientIp,
          deps: {
            ...extCtx,
            matrix,
            callMeshExternalApi,
            peerFetch,
            findLinkedTarget,
            peerAuthHeaders,
            aiPool,
            swarm,
            getStrataLocalApiKey
          }
        });
      }

      if (req.method === 'POST' && v1Path === '/v1/swarm/tasks') {
        if (!extKey.allowSwarmOrchestrate) {
          const err = buildOpenAiError(403, 'API key does not have allowSwarmOrchestrate permission.', 'permission_error', 'ORCHESTRATE_FORBIDDEN');
          res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify(err.body));
        }
        const body = await readJsonBody(req).catch(() => ({}));
        const instruction = String(body.instruction || body.prompt || body.text || '').trim();
        if (!instruction) {
          const err = buildOpenAiError(400, 'Field "instruction" (or "prompt") is required.');
          res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify(err.body));
        }
        const job = await swarm.submitChatRequest({
          text: instruction,
          mode: body.mode === 'direct' ? 'direct' : 'swarm',
          swarmId: extKey.swarmId || getActiveSwarmId(config),
          sender: `API:${extKey.name}`
        });
        externalApi.recordUsage(extKey, {
          model: 'swarm/tasks',
          promptTokens: Math.max(1, Math.ceil(instruction.length / 4)),
          status: 200,
          ok: true,
          clientIp,
          userAgent: req.headers['user-agent'] || '',
          servedBy: config.nodeName
        });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify({ ok: true, jobId: job.jobId, status: job.status || 'queued', job }));
      }

      if (req.method === 'GET' && v1Path.startsWith('/v1/swarm/tasks/')) {
        if (!extKey.allowSwarmOrchestrate) {
          const err = buildOpenAiError(403, 'API key does not have allowSwarmOrchestrate permission.', 'permission_error', 'ORCHESTRATE_FORBIDDEN');
          res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify(err.body));
        }
        const jobId = decodeURIComponent(v1Path.slice('/v1/swarm/tasks/'.length));
        const job = swarm.getJob(jobId);
        if (!job) {
          const err = buildOpenAiError(404, `Swarm task "${jobId}" not found.`, 'invalid_request_error', 'TASK_NOT_FOUND');
          res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify(err.body));
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify({ ok: true, job }));
      }

      // === EXTERNAL API ANDROID TESTBED & MCP GATEWAY (/v1/mobile/*) ===
      if (v1Path === '/v1/mobile' || v1Path.startsWith('/v1/mobile/')) {
        if (!extKey.allowSwarmOrchestrate) {
          const err = buildOpenAiError(403, 'API key does not have allowSwarmOrchestrate permission.', 'permission_error', 'ORCHESTRATE_FORBIDDEN');
          res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify(err.body));
        }
        const sendExtJson = (statusCode, payload) => {
          res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify(payload));
        };
        const ctx = await buildAndroidToolCtx();
        const recordExtMobile = (endpoint, ok = true, status = 200) => {
          externalApi.recordUsage(extKey, {
            model: `mobile:${endpoint}`,
            promptTokens: 1,
            status,
            ok,
            clientIp,
            userAgent: req.headers['user-agent'] || '',
            servedBy: config.nodeName
          });
        };

        if (req.method === 'GET' && v1Path === '/v1/mobile/devices') {
          const out = await executeAndroidTool({ name: 'android_list_devices', args: {}, ctx });
          recordExtMobile('devices', true, 200);
          return sendExtJson(200, out);
        }
        if (req.method === 'GET' && v1Path === '/v1/mobile/tools') {
          recordExtMobile('tools', true, 200);
          return sendExtJson(200, {
            ok: true,
            tools: ANDROID_TOOL_DEFINITIONS,
            mcpEndpoint: '/v1/mobile/mcp'
          });
        }
        if (req.method === 'GET' && v1Path === '/v1/mobile/state') {
          const out = await executeAndroidTool({
            name: 'android_get_state',
            args: {
              nodeId: url.searchParams.get('nodeId') || '',
              screenshot: url.searchParams.get('screenshot') === '1' || url.searchParams.get('screenshot') === 'true'
            },
            ctx
          });
          recordExtMobile('state', out.ok, out.ok ? 200 : 400);
          return sendExtJson(out.ok ? 200 : 400, out);
        }
        if (req.method === 'GET' && v1Path === '/v1/mobile/screenshot') {
          const nodeId = url.searchParams.get('nodeId') || '';
          const quality = Number(url.searchParams.get('quality') || 60);
          const maxWidth = Number(url.searchParams.get('maxWidth') || 720);
          if (url.searchParams.get('format') === 'json') {
            const out = await executeAndroidTool({ name: 'android_screenshot', args: { nodeId, quality, maxWidth }, ctx });
            recordExtMobile('screenshot', out.ok, out.ok ? 200 : 503);
            return sendExtJson(out.ok ? 200 : 503, out);
          }
          const target = await resolveAndroidTarget({ targetNodeId: nodeId, ...ctx });
          if (!target) {
            recordExtMobile('screenshot', false, 404);
            return sendExtJson(404, { ok: false, error: 'Không tìm thấy thiết bị Android đang online.' });
          }
          const out = await invokeAndroidDevice({
            target,
            method: 'GET',
            path: `/api/remote/screen?quality=${encodeURIComponent(quality)}&maxWidth=${encodeURIComponent(maxWidth)}`,
            peerFetch,
            rawBinary: true
          });
          recordExtMobile('screenshot', out.ok, out.status || 200);
          if (!out.ok || !out.buffer?.length) {
            return sendExtJson(out.status || 503, out.data || { ok: false, error: 'Chụp màn hình thất bại.' });
          }
          const hdrs = {
            'Content-Type': out.contentType || 'image/jpeg',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*'
          };
          if (out.headers?.['x-screen-width']) hdrs['X-Screen-Width'] = out.headers['x-screen-width'];
          if (out.headers?.['x-screen-height']) hdrs['X-Screen-Height'] = out.headers['x-screen-height'];
          res.writeHead(200, hdrs);
          return res.end(out.buffer);
        }
        if (req.method === 'POST' && v1Path === '/v1/mobile/act') {
          const body = await readJsonBody(req);
          const out = await executeAndroidTool({ name: 'android_act', args: body, ctx });
          recordExtMobile('act', out.ok, out.ok ? 200 : 400);
          return sendExtJson(out.ok ? 200 : 400, out);
        }
        if (req.method === 'GET' && v1Path === '/v1/mobile/apps') {
          const out = await executeAndroidTool({
            name: 'android_apps',
            args: { nodeId: url.searchParams.get('nodeId') || '' },
            ctx
          });
          recordExtMobile('apps', out.ok, out.ok ? 200 : 400);
          return sendExtJson(out.ok ? 200 : 400, out);
        }
        if (req.method === 'GET' && v1Path === '/v1/mobile/notifications') {
          const out = await executeAndroidTool({
            name: 'android_notifications',
            args: { nodeId: url.searchParams.get('nodeId') || '' },
            ctx
          });
          recordExtMobile('notifications', out.ok, out.ok ? 200 : 400);
          return sendExtJson(out.ok ? 200 : 400, out);
        }
        if (req.method === 'POST' && v1Path === '/v1/mobile/shell') {
          const body = await readJsonBody(req);
          const out = await executeAndroidTool({ name: 'android_shell', args: body, ctx });
          recordExtMobile('shell', out.ok, out.ok ? 200 : 400);
          return sendExtJson(out.ok ? 200 : 400, out);
        }
        if (req.method === 'GET' && v1Path === '/v1/mobile/logcat') {
          const out = await executeAndroidTool({
            name: 'android_logcat',
            args: {
              nodeId: url.searchParams.get('nodeId') || '',
              lines: Number(url.searchParams.get('lines') || 80),
              filter: url.searchParams.get('filter') || ''
            },
            ctx
          });
          recordExtMobile('logcat', out.ok, out.ok ? 200 : 400);
          return sendExtJson(out.ok ? 200 : 400, out);
        }
        if (req.method === 'POST' && v1Path === '/v1/mobile/install-apk') {
          const body = await readJsonBody(req);
          const out = await executeAndroidTool({ name: 'android_install_apk', args: body, ctx });
          recordExtMobile('install-apk', out.ok, out.ok ? 200 : 400);
          return sendExtJson(out.ok ? 200 : 400, out);
        }
        if (req.method === 'POST' && v1Path === '/v1/mobile/run') {
          const body = await readJsonBody(req);
          const out = await executeAndroidTool({ name: 'android_run_task', args: body, ctx });
          recordExtMobile('run', out.ok, out.ok ? 200 : 400);
          return sendExtJson(out.ok ? 200 : 400, out);
        }
        if (req.method === 'POST' && v1Path === '/v1/mobile/mcp') {
          const body = await readJsonBody(req);
          const rpcRes = await handleMcpJsonRpc({ body, ctx });
          recordExtMobile(`mcp:${body?.method || 'rpc'}`, !rpcRes.error, 200);
          return sendExtJson(200, rpcRes);
        }
      }

      // === EXTERNAL API TUNLINK STUDIO MCP & COMPANION BRIDGE (/v1/mcp*, /v1/studio/*) ===
      if (v1Path === '/v1/mcp/manifest' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify({
          ok: true,
          protocolVersion: '2024-11-05',
          server: { name: 'tunlink-mcp-server', version: APP_VERSION },
          products: STUDIO_PRODUCTS,
          tools: TUNLINK_MCP_TOOLS
        }));
      }
      if (v1Path === '/v1/mcp' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const ctx = await buildTunLinkMcpCtx();
        const rpcRes = await handleTunLinkMcpRpc({ body, ctx });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify(rpcRes));
      }
      if (v1Path === '/v1/studio/companions/register' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const companion = studioCompanions.registerCompanion(body || {});
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify({ ok: true, companion }));
      }
      if (v1Path.startsWith('/v1/studio/companions/')) {
        const parts = v1Path.slice('/v1/studio/companions/'.length).split('/').filter(Boolean);
        const companionId = decodeURIComponent(parts[0] || '');
        if (parts[1] === 'heartbeat' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const companion = studioCompanions.heartbeatCompanion(companionId, body || {});
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify({ ok: true, companion }));
        }
        if (parts[1] === 'jobs' && parts.length === 2 && req.method === 'GET') {
          const jobs = studioCompanions.claimPendingJobs(companionId);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify({ ok: true, jobs }));
        }
        if (parts[1] === 'jobs' && parts[3] === 'result' && req.method === 'POST') {
          const jobId = decodeURIComponent(parts[2] || '');
          const body = await readJsonBody(req);
          const job = studioCompanions.completeJob(companionId, jobId, body || {});
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify({ ok: true, job }));
        }
      }

      externalApi.recordAuthFailure({
        status: 404,
        code: 'ENDPOINT_NOT_FOUND',
        error: `Unknown External API endpoint: ${req.method} ${pathname}`,
        endpoint: v1Path,
        clientIp,
        userAgent: req.headers['user-agent'] || '',
        keyId: extKey.id,
        keyName: extKey.name
      });
      const notFound = buildOpenAiError(404, `Unknown External API endpoint: ${req.method} ${pathname}`, 'invalid_request_error', 'ENDPOINT_NOT_FOUND');
      res.writeHead(notFound.status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify(notFound.body));
    }

    // Lightweight nodeId -> slot lookup so secondary machines opening Hub's "/" can immediately redirect to /2, /3...
    if (req.method === 'GET' && pathname === '/api/slots/resolve') {
      const targetNodeId = String(url.searchParams.get('nodeId') || '').trim();
      if (!targetNodeId) {
        return sendJson(res, 400, { matched: false, error: 'Thiếu nodeId.' });
      }
      const { nodeToSlot } = syncNodeSlots(config, saveConfig);
      const slot = nodeToSlot[targetNodeId] || null;
      if (!slot) {
        return sendJson(res, 200, { matched: false, slot: null, isSelf: false });
      }
      const isSelf = targetNodeId === config.nodeId;
      const nodeName = isSelf ? config.nodeName : (config.trustedPeers?.[targetNodeId]?.nodeName || targetNodeId);
      return sendJson(res, 200, { matched: true, slot, isSelf, nodeName });
    }

    if (req.method === 'GET' && pathname === '/api/pair/info') {
      const b = getLocalBeacon();
      return sendJson(res, 200, {
        nodeId: b.nodeId,
        nodeName: b.nodeName,
        platform: b.platform,
        arch: b.arch,
        httpPort: b.httpPort,
        publicUrl: b.publicUrl,
        macAddress: b.macAddress,
        macAddresses: b.macAddresses,
        broadcastIp: b.broadcastIp
      });
    }

    // Step 1 (on Machine B): Receive pairing request from Machine A with B's password
    if (req.method === 'POST' && pathname === '/api/pair/request') {
      const rate = pairing.checkRateLimit(clientIp);
      if (!rate.allowed) {
        return sendJson(res, 429, {
          error: `Nhập sai quá nhiều lần. Vui lòng thử lại sau ${rate.retrySec} giây.`
        });
      }

      const body = await readJsonBody(req);
      const { reqId, fromNodeId, fromNodeName, fromPlatform, fromPort, fromPublicUrl, fromLanUrl, targetPassword, halfSecretA } = body;
      if (!reqId || !fromNodeId || !targetPassword || !halfSecretA) {
        return sendJson(res, 400, { error: 'Thiếu dữ liệu yêu cầu kết nối.' });
      }
      if (fromNodeId === config.nodeId) {
        return sendJson(res, 400, { error: 'Không thể tự liên kết với chính mình.' });
      }
      if (isBlocked(fromNodeId)) {
        return sendJson(res, 403, { error: 'Máy này đã bị chặn liên kết trên máy đích.' });
      }
      if (!verifyPassword(targetPassword, config.pairPassword)) {
        pairing.recordFailure(clientIp);
        return sendJson(res, 401, { error: 'Mật khẩu của máy đích không đúng!' });
      }

      pairing.clearFailures(clientIp);
      const cameViaProxy = Boolean(req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'] || req.headers['cf-ray']);
      const observedLanUrl = !cameViaProxy && directRemoteIp && directRemoteIp !== '::1'
        ? `http://${directRemoteIp}:${Number(fromPort) || 48788}`
        : (fromLanUrl || '');
      const cleanRemote = fromPublicUrl ? normalizeEndpointUrl(fromPublicUrl) : '';
      const bestCallbackUrl = cleanRemote || observedLanUrl;

      // CROSSING AUTO-PAIR: If THIS machine already initiated a pairing request to `fromNodeId`,
      // both machines have now verified each other's password — complete pairing immediately!
      const crossingOut = pairing.findOutgoingByTarget(fromNodeId);
      if (crossingOut) {
        const sharedSecret = deriveSharedSecret(crossingOut.halfSecretA, halfSecretA, config.nodeId, fromNodeId);
        let lanIp = '';
        let httpPort = Number(fromPort) || 48788;
        if (observedLanUrl) {
          try {
            const u = new URL(observedLanUrl);
            lanIp = u.hostname;
            httpPort = Number(u.port) || 48788;
          } catch {}
        }
        const prevCrossSwarmIds = preservePeerSwarmIds(fromNodeId, ownSwarmId(config));
        config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== fromNodeId);
        config.trustedPeers[fromNodeId] = {
          nodeId: fromNodeId,
          nodeName: fromNodeName || crossingOut.targetNodeName || fromNodeId,
          lanIp,
          httpPort,
          lanUrl: observedLanUrl,
          remoteUrl: cleanRemote || crossingOut.targetRemoteUrl || '',
          platform: fromPlatform || 'unknown',
          sharedSecret,
          pairedAt: new Date().toISOString(),
          swarmIds: prevCrossSwarmIds
        };
        tagPeerSwarm(config, fromNodeId, ownSwarmId(config));
        ensureSwarmState(config);
        saveConfig(config);
        pairing.clearNodeRequests(fromNodeId);
        setTimeout(() => discovery.syncAll(), 1200);

        return sendJson(res, 200, {
          ok: true,
          paired: true,
          autoCompleted: true,
          halfSecretB: crossingOut.halfSecretA,
          targetNodeId: config.nodeId,
          targetNodeName: config.nodeName,
          targetPlatform: os.platform(),
          targetPublicUrl: tunnel.getActivePublicUrl(),
          message: `🎉 Hai máy đã xác nhận mật khẩu của nhau — Đã tự động liên kết với "${config.nodeName}"!`
        });
      }

      pairing.addIncoming({
        reqId,
        fromNodeId,
        fromNodeName: fromNodeName || fromNodeId,
        fromPlatform: fromPlatform || 'unknown',
        fromUrl: bestCallbackUrl,
        fromLanUrl: observedLanUrl,
        fromRemoteUrl: cleanRemote,
        halfSecretA
      });

      return sendJson(res, 200, {
        ok: true,
        status: 'pending_peer_approval',
        targetNodeId: config.nodeId,
        targetNodeName: config.nodeName,
        targetPublicUrl: tunnel.getActivePublicUrl(),
        message: `Mật khẩu đúng! Hãy sang máy "${config.nodeName}" nhập mật khẩu của máy bạn để hoàn tất liên kết.`
      });
    }

    // Step 2 Direct (on Machine A): Machine B calls directly when A is reachable over LAN or A's Domain
    if (req.method === 'POST' && pathname === '/api/pair/complete') {
      const rate = pairing.checkRateLimit(clientIp);
      if (!rate.allowed) {
        return sendJson(res, 429, {
          error: `Nhập sai quá nhiều lần. Vui lòng thử lại sau ${rate.retrySec} giây.`
        });
      }

      const body = await readJsonBody(req);
      const { reqId, fromNodeId, fromNodeName, fromPlatform, fromPort, fromPublicUrl, requesterPassword, halfSecretB } = body;
      if (!reqId || !fromNodeId || !requesterPassword || !halfSecretB) {
        return sendJson(res, 400, { error: 'Thiếu dữ liệu xác nhận liên kết.' });
      }

      const pending = pairing.getOutgoing(reqId);
      if (!pending || pending.targetNodeId !== fromNodeId) {
        return sendJson(res, 404, { error: 'Yêu cầu liên kết không tồn tại hoặc đã hết hạn.' });
      }
      if (!verifyPassword(requesterPassword, config.pairPassword)) {
        pairing.recordFailure(clientIp);
        return sendJson(res, 401, { error: 'Mật khẩu của máy yêu cầu không đúng!' });
      }

      pairing.clearFailures(clientIp);
      const sharedSecret = deriveSharedSecretLegacy(pending.halfSecretA, halfSecretB, config.nodeId, fromNodeId);
      const targetIsLan = isPrivateLanUrl(pending.targetUrl);
      const cleanRemote = fromPublicUrl ? normalizeEndpointUrl(fromPublicUrl) : (pending.targetRemoteUrl || (!targetIsLan ? pending.targetUrl : ''));
      const cleanLan = pending.targetLanUrl || (targetIsLan ? pending.targetUrl : '');

      let lanIp = '';
      let httpPort = Number(fromPort) || 48788;
      if (cleanLan) {
        try {
          const u = new URL(cleanLan);
          lanIp = u.hostname;
          httpPort = Number(u.port) || 48788;
        } catch {}
      }

      const prevCompleteSwarmIds = preservePeerSwarmIds(fromNodeId, ownSwarmId(config));
      config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== fromNodeId);
      config.trustedPeers[fromNodeId] = {
        nodeId: fromNodeId,
        nodeName: fromNodeName || pending.targetNodeName || fromNodeId,
        lanIp,
        httpPort,
        lanUrl: cleanLan,
        remoteUrl: cleanRemote,
        platform: fromPlatform || 'unknown',
        sharedSecret,
        pairedAt: new Date().toISOString(),
        swarmIds: prevCompleteSwarmIds
      };
      tagPeerSwarm(config, fromNodeId, ownSwarmId(config));
      ensureSwarmState(config);
      saveConfig(config);
      pairing.deleteOutgoing(reqId);
      setTimeout(() => discovery.syncAll(), 1200);

      return sendJson(res, 200, {
        ok: true,
        paired: true,
        nodeId: config.nodeId,
        nodeName: config.nodeName,
        publicUrl: tunnel.getActivePublicUrl()
      });
    }

    // Step 2 NAT Fallback (on Machine B): Machine A (behind NAT) polls to claim approval
    if (req.method === 'POST' && pathname === '/api/pair/claim') {
      const body = await readJsonBody(req);
      const { reqId, fromNodeId, halfSecretA } = body;
      const inc = pairing.getIncoming(reqId);
      if (!inc || inc.fromNodeId !== fromNodeId || !verifySecret(halfSecretA, inc.halfSecretA)) {
        return sendJson(res, 200, { status: 'not_found' });
      }
      if (!inc.approval) {
        return sendJson(res, 200, { status: 'pending' });
      }
      return sendJson(res, 200, {
        status: 'approved',
        requesterPassword: inc.approval.requesterPassword,
        halfSecretB: inc.approval.halfSecretB,
        targetNodeId: config.nodeId,
        targetNodeName: config.nodeName,
        targetPlatform: os.platform(),
        targetPublicUrl: tunnel.getActivePublicUrl()
      });
    }

    // Step 2 NAT Fallback Error (on Machine B): Machine A reports wrong password entered on B
    if (req.method === 'POST' && pathname === '/api/pair/claim-error') {
      const body = await readJsonBody(req);
      const inc = pairing.getIncoming(body.reqId);
      if (inc && inc.fromNodeId === body.fromNodeId && verifySecret(body.halfSecretA, inc.halfSecretA)) {
        inc.approval = null;
        inc.lastError = body.error || 'Mật khẩu của máy yêu cầu không đúng!';
      }
      return sendJson(res, 200, { ok: true });
    }

    // Step 2 NAT Fallback Finalize (on Machine B): Machine A proves it derived sharedSecret
    if (req.method === 'POST' && pathname === '/api/pair/finalize') {
      const body = await readJsonBody(req);
      const { reqId, fromNodeId, proof } = body;
      const inc = pairing.getIncoming(reqId);
      if (!inc || !inc.approval || inc.fromNodeId !== fromNodeId) {
        return sendJson(res, 404, { error: 'Yêu cầu xác nhận không hợp lệ.' });
      }
      const sharedSecret = deriveSharedSecretLegacy(inc.halfSecretA, inc.approval.halfSecretB, inc.fromNodeId, config.nodeId);
      const expectedProof = computeNonceProof(sharedSecret, reqId);
      if (!verifySecret(proof, expectedProof)) {
        return sendJson(res, 401, { error: 'Xác thực khóa thất bại.' });
      }

      let lanIp = '';
      let httpPort = 48788;
      if (inc.fromLanUrl) {
        try {
          const u = new URL(inc.fromLanUrl);
          lanIp = u.hostname;
          httpPort = Number(u.port) || 48788;
        } catch {}
      }

      const prevFinSwarmIds = preservePeerSwarmIds(inc.fromNodeId, ownSwarmId(config));
      config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== inc.fromNodeId);
      config.trustedPeers[inc.fromNodeId] = {
        nodeId: inc.fromNodeId,
        nodeName: inc.fromNodeName,
        lanIp,
        httpPort,
        lanUrl: inc.fromLanUrl || '',
        remoteUrl: inc.fromRemoteUrl || '',
        platform: inc.fromPlatform,
        sharedSecret,
        pairedAt: new Date().toISOString(),
        swarmIds: prevFinSwarmIds
      };
      tagPeerSwarm(config, inc.fromNodeId, ownSwarmId(config));
      ensureSwarmState(config);
      saveConfig(config);
      pairing.deleteIncoming(reqId);
      setTimeout(() => discovery.syncAll(), 1200);
      return sendJson(res, 200, { ok: true, paired: true });
    }

    // Remote rejection notification
    if (req.method === 'POST' && pathname === '/api/pair/reject-notify') {
      const body = await readJsonBody(req);
      const pending = pairing.getOutgoing(body.reqId);
      if (pending && pending.targetNodeId === body.fromNodeId) {
        pairing.deleteOutgoing(body.reqId);
      }
      return sendJson(res, 200, { ok: true });
    }

    // 1-Touch QR / Deep-Link Mobile Agent Invite Redemption (Zero-typing pairing with 256-bit sharedSecret!)
    if (req.method === 'POST' && pathname === '/api/pair/invite-redeem') {
      const rate = pairing.checkRateLimit(clientIp);
      if (!rate.allowed) {
        return sendJson(res, 429, { error: `Thử sai quá nhiều lần. Vui lòng chờ ${rate.retrySec}s.` });
      }
      const body = await readJsonBody(req);
      const {
        token,
        nodeId,
        nodeName,
        platform = 'android',
        deviceType = 'mobile',
        arch = 'arm64',
        lanIp = '',
        httpPort = 48788,
        halfSecretA = '',
        capabilities = []
      } = body;

      if (!token || !nodeId || !halfSecretA) {
        return sendJson(res, 400, { error: 'Thiếu token, nodeId hoặc halfSecretA.' });
      }
      if (nodeId === config.nodeId) {
        return sendJson(res, 400, { error: 'Không thể tự liên kết với chính mình.' });
      }
      const check = pairing.consumeInvite(token);
      if (!check.ok) {
        pairing.recordFailure(clientIp);
        return sendJson(res, 401, { error: check.error });
      }
      pairing.clearFailures(clientIp);

      const halfSecretB = crypto.randomBytes(32).toString('hex');
      const sharedSecret = deriveSharedSecret(halfSecretA, halfSecretB, nodeId, config.nodeId);
      const cameViaProxy = Boolean(req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'] || req.headers['cf-ray']);
      const observedLanIp = lanIp || (!cameViaProxy && directRemoteIp && directRemoteIp !== '::1' ? directRemoteIp : '');
      const peerLanUrl = observedLanIp ? `http://${observedLanIp}:${Number(httpPort) || 48788}` : '';

      const prevInviteSwarmIds = preservePeerSwarmIds(nodeId, ownSwarmId(config));
      if (String(deviceType || '') !== 'browser') {
        for (const [oldId, oldPeer] of Object.entries(config.trustedPeers || {})) {
          if (oldPeer?.deviceType === 'browser' && (!platform || oldPeer.platform === platform)) {
            delete config.trustedPeers[oldId];
            discovery.trustedProfiles.delete(oldId);
          }
        }
      }
      config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== nodeId);
      config.trustedPeers[nodeId] = {
        nodeId,
        nodeName: String(nodeName || nodeId).trim().slice(0, 64),
        lanIp: observedLanIp,
        httpPort: Number(httpPort) || 48788,
        lanUrl: peerLanUrl,
        remoteUrl: '',
        platform: String(platform || 'android'),
        deviceType: String(deviceType || 'mobile'),
        arch: String(arch || 'arm64'),
        capabilities: Array.isArray(capabilities) ? capabilities : [],
        sharedSecret,
        pairedAt: new Date().toISOString(),
        swarmIds: prevInviteSwarmIds
      };
      tagPeerSwarm(config, nodeId, ownSwarmId(config));
      ensureSwarmState(config);
      saveConfig(config);
      setTimeout(() => discovery.syncAll(), 800);

      const hubLanUrl = `http://${getPrimaryLanIp()}:${config.httpPort}`;
      const hubPublicUrl = tunnel.getActivePublicUrl();
      const hubMacInfo = syncSelfMacToConfig();
      const ownId = ownSwarmId(config);
      const knownPeers = Object.values(config.trustedPeers || {})
        .filter((p) => p.nodeId !== nodeId && p.macAddress && isNodeInSwarm(config, p.nodeId, ownId))
        .map((p) => ({
          nodeId: p.nodeId,
          nodeName: p.nodeName || p.nodeId,
          platform: p.platform || 'unknown',
          macAddress: p.macAddress || '',
          macAddresses: Array.isArray(p.macAddresses) ? p.macAddresses : (p.macAddress ? [p.macAddress] : []),
          broadcastIp: p.broadcastIp || '255.255.255.255',
          controlAllowed: isPeerControlAllowed(config, nodeId)
        }));
      return sendJson(res, 200, {
        ok: true,
        paired: true,
        hubNodeId: config.nodeId,
        hubNodeName: config.nodeName,
        hubPlatform: os.platform(),
        hubLanUrl,
        hubPublicUrl,
        hubMacAddress: hubMacInfo.macAddress,
        hubMacAddresses: hubMacInfo.macAddresses,
        hubBroadcastIp: hubMacInfo.broadcastIp,
        controlAllowed: isPeerControlAllowed(config, nodeId),
        knownPeers,
        halfSecretB,
        wsPath: '/api/agent/ws'
      });
    }

    if (req.method === 'GET' && pathname === '/api/download/installers') {
      const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
      const proto = forwardedProto === 'https' || req.socket?.encrypted ? 'https' : 'http';
      const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`).split(',')[0].trim();
      const safeHost = rawHost.replace(/[^a-zA-Z0-9.:[\]-]/g, '') || `127.0.0.1:${PORT}`;
      const publicOrigin = `${proto}://${safeHost}`;
      const lanIp = getPrimaryLanIp();
      const lanOrigin = lanIp && lanIp !== '127.0.0.1' ? `http://${lanIp}:${config.httpPort}` : '';
      const catalog = getHostInstallersCatalog({
        repoDir: ROOT_DIR,
        mobileDistDir: MOBILE_DIST_DIR,
        publicOrigin,
        lanOrigin
      });
      return sendJson(res, 200, {
        ...catalog,
        appVersion: APP_VERSION,
        hostNodeId: config.nodeId,
        hostNodeName: config.nodeName
      });
    }

    // Expose built Mobile APK version metadata for Android in-app Auto-Updater (with Swarm peer fallback)
    if (req.method === 'GET' && pathname === '/api/mobile/version') {
      const apkInfo = await resolveSwarmMobileApkMeta();
      const lanIp = getPrimaryLanIp();
      const lanApkUrl = lanIp && lanIp !== '127.0.0.1' ? `http://${lanIp}:${config.httpPort}/tunlink-agent.apk` : '';
      const pubBase = tunnel.getActivePublicUrl() || '';
      const publicApkUrl = pubBase ? `${pubBase}/tunlink-agent.apk` : '';
      const peerLanBase = apkInfo.source === 'peer'
        ? (apkInfo.peerResolved?.node?.lanUrl || (apkInfo.peerResolved?.node?.lanIp ? `http://${apkInfo.peerResolved.node.lanIp}:${apkInfo.peerResolved.node.httpPort || 48788}` : ''))
        : '';
      const peerLanApkUrl = peerLanBase ? `${String(peerLanBase).replace(/\/+$/, '')}/tunlink-agent.apk` : '';
      return sendJson(res, 200, {
        ...apkInfo.meta,
        source: apkInfo.source,
        lanApkUrl,
        publicApkUrl,
        peerLanApkUrl,
        githubApkUrl: GITHUB_APK_RELEASE_URL,
        githubReleasesUrl: GITHUB_RELEASES_PAGE_URL
      });
    }

    // Serve built TunLink Mobile Android APK directly over LAN/WAN (or relay from Swarm peer if not local)
    if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/api/mobile/apk' || pathname === '/tunlink-agent.apk')) {
      const apkInfo = await resolveSwarmMobileApkMeta();
      if (apkInfo.source === 'local' && fs.existsSync(MOBILE_APK_PATH)) {
        const stat = fs.statSync(MOBILE_APK_PATH);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Length': stat.size,
          'Content-Disposition': 'attachment; filename="tunlink-agent.apk"',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store'
        });
        if (req.method === 'HEAD') return res.end();
        return fs.createReadStream(MOBILE_APK_PATH).pipe(res);
      }
      if (apkInfo.source === 'peer' && apkInfo.peerResolved) {
        try {
          if (req.method === 'GET') {
            syncMobileApkFromPeer(apkInfo.peerResolved, apkInfo.meta).catch(() => {});
          }
          const remoteRes = await peerFetch(apkInfo.peerResolved, '/api/mobile/apk', {
            method: req.method,
            timeoutMs: 120000
          });
          if (remoteRes && remoteRes.ok) {
            const hdrs = {
              'Content-Type': 'application/vnd.android.package-archive',
              'Content-Disposition': 'attachment; filename="tunlink-agent.apk"',
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'no-store'
            };
            const cLen = remoteRes.headers?.get?.('content-length') || apkInfo.meta?.sizeBytes;
            if (cLen) hdrs['Content-Length'] = String(cLen);
            res.writeHead(200, hdrs);
            if (req.method === 'HEAD') return res.end();
            if (remoteRes.body) {
              return Readable.fromWeb(remoteRes.body).pipe(res);
            }
            const buf = Buffer.from(await remoteRes.arrayBuffer());
            return res.end(buf);
          }
        } catch {}
      }
      return sendJson(res, 404, { error: 'Chưa có file tunlink-agent.apk. Hãy build bản Android trước.' });
    }

    // =========================================================
    // 1.1. PUBLIC SWARM MEMBERSHIP & ZERO-TRUST JOIN HANDSHAKE
    // =========================================================
    if (req.method === 'GET' && pathname === '/api/swarm/membership') {
      const nodeId = String(url.searchParams.get('nodeId') || '').trim();
      const ownId = ownSwarmId(config);
      const { nodeSlots: ownSlots } = getOwnSwarmSlotsForPeer();
      const isSelf = Boolean(nodeId && nodeId === config.nodeId);
      const inSwarm = isSelf || Boolean(nodeId && config.trustedPeers?.[nodeId] && !isBlocked(nodeId) && isNodeInSwarm(config, nodeId, ownId));
      const pendingJoin = Boolean(nodeId && pairing.findJoinIncomingBySender(nodeId));
      let slot = null;
      if (nodeId) {
        for (const [k, nid] of Object.entries(ownSlots || {})) {
          if (nid === nodeId) {
            slot = Number(k);
            break;
          }
        }
      }
      return sendJson(res, 200, {
        ok: true,
        hubNodeId: config.nodeId,
        hubNodeName: config.nodeName,
        hubPlatform: os.platform(),
        swarmId: ownId,
        inSwarm,
        isSelf,
        pendingJoin,
        slot,
        hasMobileApk: fs.existsSync(MOBILE_APK_PATH)
      });
    }

    if (req.method === 'POST' && pathname === '/api/swarm/join-request') {
      const rate = pairing.checkRateLimit(clientIp);
      if (!rate.allowed) {
        return sendJson(res, 429, {
          error: `Gửi quá nhiều yêu cầu. Vui lòng thử lại sau ${rate.retrySec} giây.`
        });
      }
      const body = await readJsonBody(req);
      const {
        reqId,
        fromNodeId,
        fromNodeName,
        fromPlatform = 'unknown',
        fromPort = 48788,
        fromPublicUrl = '',
        fromLanUrl = '',
        halfSecretA,
        verificationCode = ''
      } = body;
      if (!reqId || !fromNodeId || !halfSecretA) {
        return sendJson(res, 400, { error: 'Thiếu dữ liệu yêu cầu gia nhập Swarm.' });
      }
      if (fromNodeId === config.nodeId) {
        return sendJson(res, 400, { error: 'Không thể tự gia nhập Swarm của chính mình.' });
      }
      if (isBlocked(fromNodeId)) {
        return sendJson(res, 403, { error: 'Máy này đã bị chặn trên Hub.' });
      }
      if (config.trustedPeers?.[fromNodeId] && isNodeInSwarm(config, fromNodeId, ownSwarmId(config))) {
        return sendJson(res, 200, {
          ok: true,
          alreadyPaired: true,
          hubNodeId: config.nodeId,
          hubNodeName: config.nodeName
        });
      }
      const cameViaProxy = Boolean(req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'] || req.headers['cf-ray']);
      const observedLanUrl = !cameViaProxy && directRemoteIp && directRemoteIp !== '::1'
        ? `http://${directRemoteIp}:${Number(fromPort) || 48788}`
        : (fromLanUrl || '');
      const cleanRemote = fromPublicUrl ? normalizeEndpointUrl(fromPublicUrl) : '';
      const bestCallbackUrl = cleanRemote || observedLanUrl;

      const rec = pairing.addJoinIncoming({
        reqId,
        fromNodeId,
        fromNodeName: fromNodeName || fromNodeId,
        fromPlatform,
        fromUrl: bestCallbackUrl,
        fromLanUrl: observedLanUrl,
        fromRemoteUrl: cleanRemote,
        halfSecretA,
        verificationCode
      });
      return sendJson(res, 200, {
        ok: true,
        status: 'pending_approval',
        hubNodeId: config.nodeId,
        hubNodeName: config.nodeName,
        verificationCode: rec.verificationCode
      });
    }

    if (req.method === 'POST' && pathname === '/api/swarm/join-claim') {
      const body = await readJsonBody(req);
      const { reqId, fromNodeId, halfSecretA } = body;
      const inc = pairing.getJoinIncoming(reqId);
      if (!inc || inc.fromNodeId !== fromNodeId || !verifySecret(halfSecretA, inc.halfSecretA)) {
        return sendJson(res, 200, { status: 'not_found' });
      }
      if (inc.rejected) {
        pairing.deleteJoinIncoming(reqId);
        return sendJson(res, 200, { status: 'rejected' });
      }
      if (!inc.approval) {
        return sendJson(res, 200, { status: 'pending' });
      }
      return sendJson(res, 200, {
        status: 'approved',
        halfSecretB: inc.approval.halfSecretB,
        targetNodeId: config.nodeId,
        targetNodeName: config.nodeName,
        targetPlatform: os.platform(),
        targetPublicUrl: tunnel.getActivePublicUrl()
      });
    }

    if (req.method === 'POST' && pathname === '/api/swarm/join-finalize') {
      const body = await readJsonBody(req);
      const { reqId, fromNodeId, proof } = body;
      const inc = pairing.getJoinIncoming(reqId);
      if (!inc || !inc.approval || inc.fromNodeId !== fromNodeId) {
        return sendJson(res, 404, { error: 'Yêu cầu gia nhập không hợp lệ hoặc đã hết hạn.' });
      }
      const sharedSecret = deriveSharedSecret(inc.halfSecretA, inc.approval.halfSecretB, inc.fromNodeId, config.nodeId);
      const expectedProof = computeNonceProof(sharedSecret, reqId);
      if (!verifySecret(proof, expectedProof)) {
        return sendJson(res, 401, { error: 'Xác thực khóa thất bại.' });
      }

      let lanIp = '';
      let httpPort = 48788;
      if (inc.fromLanUrl) {
        try {
          const u = new URL(inc.fromLanUrl);
          lanIp = u.hostname;
          httpPort = Number(u.port) || 48788;
        } catch {}
      }

      const prevJoinFinSwarmIds = preservePeerSwarmIds(inc.fromNodeId, ownSwarmId(config));
      config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== inc.fromNodeId);
      config.trustedPeers[inc.fromNodeId] = {
        nodeId: inc.fromNodeId,
        nodeName: inc.fromNodeName,
        lanIp,
        httpPort,
        lanUrl: inc.fromLanUrl || '',
        remoteUrl: inc.fromRemoteUrl || '',
        platform: inc.fromPlatform || 'unknown',
        sharedSecret,
        pairedAt: new Date().toISOString(),
        swarmIds: prevJoinFinSwarmIds
      };
      tagPeerSwarm(config, inc.fromNodeId, ownSwarmId(config));
      ensureSwarmState(config);
      if (inc.approval.grantControl === true) {
        grantPeerControl(config, {
          nodeId: inc.fromNodeId,
          nodeName: inc.fromNodeName,
          grantedBy: 'join-approve'
        });
      } else {
        revokePeerControl(config, inc.fromNodeId);
      }
      saveConfig(config);
      pairing.deleteJoinIncoming(reqId);
      setTimeout(() => discovery.syncAll(), 500);
      return sendJson(res, 200, {
        ok: true,
        joined: true,
        hubNodeId: config.nodeId,
        hubNodeName: config.nodeName
      });
    }

    if (req.method === 'POST' && pathname === '/api/swarm/join-reject-notify') {
      const body = await readJsonBody(req);
      const pending = pairing.getJoinOutgoing(body.reqId);
      if (pending && pending.hubNodeId === body.fromNodeId) {
        pairing.deleteJoinOutgoing(body.reqId);
      }
      return sendJson(res, 200, { ok: true });
    }

    // =========================================================
    // 1.2. LOCALHOST-ONLY SWARM JOIN CONFIRMATION FLOW
    // =========================================================
    if (req.method === 'GET' && (pathname === '/join.sh' || pathname === '/join.ps1')) {
      const rawInvite = String(url.searchParams.get('invite') || '').trim();
      if (!/^[a-zA-Z0-9_-]{6,128}$/.test(rawInvite)) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(
          pathname === '/join.sh'
            ? 'echo "Loi: Thieu hoac sai ma moi (?invite=...)" >&2; exit 1\n'
            : 'Write-Error "Loi: Thieu hoac sai ma moi (?invite=...)"; exit 1\r\n'
        );
      }
      const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      const safeHost = /^[a-zA-Z0-9._:-]+$/.test(rawHost) ? rawHost : '';
      const activePub = tunnel.getActivePublicUrl();
      let hubUrl = activePub || '';
      if (!hubUrl && safeHost) {
        const isLocalOrLanHost = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/i.test(safeHost);
        hubUrl = `${isLocalOrLanHost ? 'http' : 'https'}://${safeHost}`;
      }
      if (!hubUrl) {
        hubUrl = `http://${getPrimaryLanIp()}:${config.httpPort}`;
      }

      if (pathname === '/join.sh') {
        const sh = [
          '#!/usr/bin/env bash',
          'set -e',
          `HUB_URL=${JSON.stringify(hubUrl)}`,
          `INVITE_TOKEN=${JSON.stringify(rawInvite)}`,
          'LOCAL_PORT="${TUNLINK_PORT:-48788}"',
          'LOCAL_BASE="http://127.0.0.1:${LOCAL_PORT}"',
          '',
          'if ! curl -sf "${LOCAL_BASE}/api/health" >/dev/null 2>&1; then',
          '  echo ">>> TunLink Agent chua chay tren may nay. Dang tim va khoi dong..."',
          '  FOUND_DIR=""',
          '  for d in "$PWD" "$HOME/TunLink" "$HOME/tunlink" "/opt/tunlink" "$HOME/NOD AI/TunLink"; do',
          '    if [ -f "$d/src/launcher.mjs" ]; then FOUND_DIR="$d"; break; fi',
          '  done',
          '  if [ -z "$FOUND_DIR" ]; then',
          '    echo "Loi: Khong tim thay TunLink tren may nay (~/TunLink/src/launcher.mjs)." >&2',
          '    echo "Hay cai hoac chay TunLink truoc, roi chay lai lenh nay." >&2',
          '    exit 1',
          '  fi',
          '  cd "$FOUND_DIR"',
          '  nohup node src/launcher.mjs >/tmp/tunlink-agent.log 2>&1 &',
          '  for i in $(seq 1 24); do',
          '    if curl -sf "${LOCAL_BASE}/api/health" >/dev/null 2>&1; then break; fi',
          '    sleep 0.5',
          '  done',
          '  if ! curl -sf "${LOCAL_BASE}/api/health" >/dev/null 2>&1; then',
          '    echo "Loi: Khong khoi dong duoc TunLink Agent. Xem log: /tmp/tunlink-agent.log" >&2',
          '    exit 1',
          '  fi',
          'fi',
          '',
          'echo ">>> Dang lay phien cuc bo tu ${LOCAL_BASE}/join-swarm..."',
          'JOIN_HTML="$(curl -sf "${LOCAL_BASE}/join-swarm")"',
          'UI_NONCE="$(printf "%s" "$JOIN_HTML" | node -e \'const fs=require("fs");const s=fs.readFileSync(0,"utf8");const m=s.match(/"uiNonce":"([^"]+)"/);if(m)process.stdout.write(m[1]);\')"',
          'if [ -z "$UI_NONCE" ]; then',
          '  echo "Loi: Khong lay duoc uiNonce tu ${LOCAL_BASE}/join-swarm" >&2',
          '  exit 1',
          'fi',
          '',
          'echo ">>> Dang gia nhap Swarm ${HUB_URL}..."',
          'PAYLOAD="$(HUB_URL="$HUB_URL" INVITE_TOKEN="$INVITE_TOKEN" UI_NONCE="$UI_NONCE" node -e \'process.stdout.write(JSON.stringify({hubUrl:process.env.HUB_URL,invite:process.env.INVITE_TOKEN,uiNonce:process.env.UI_NONCE}))\')"',
          'RESP="$(curl -s -w "\\n%{http_code}" -X POST "${LOCAL_BASE}/api/swarm/local-join" -H "Content-Type: application/json" -d "$PAYLOAD")"',
          'HTTP_CODE="$(printf "%s" "$RESP" | tail -n1)"',
          'BODY="$(printf "%s" "$RESP" | sed "$ d")"',
          'if [ "$HTTP_CODE" -ge 200 ] && [ "$HTTP_CODE" -lt 300 ]; then',
          '  echo "✅ Thanh cong! May nay da gia nhap Swarm (${HUB_URL})."',
          '  echo "$BODY"',
          'else',
          '  echo "❌ Gia nhap that bai (HTTP $HTTP_CODE): $BODY" >&2',
          '  exit 1',
          'fi',
          ''
        ].join('\n');
        res.writeHead(200, {
          'Content-Type': 'text/x-shellscript; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, must-revalidate'
        });
        return res.end(sh);
      }

      const ps1 = [
        '$ErrorActionPreference = "Stop"',
        `$hubUrl = ${JSON.stringify(hubUrl)}`,
        `$invite = ${JSON.stringify(rawInvite)}`,
        '$localPort = if ($env:TUNLINK_PORT) { $env:TUNLINK_PORT } else { "48788" }',
        '$localBase = "http://127.0.0.1:$localPort"',
        '',
        '$healthy = $false',
        'try { $null = Invoke-RestMethod -Uri "$localBase/api/health" -TimeoutSec 2; $healthy = $true } catch {}',
        'if (-not $healthy) {',
        '  Write-Host ">>> TunLink Agent chua chay. Dang tim va khoi dong..."',
        '  $candidates = @($PWD.Path, "D:\\NOD AI\\TunLink", "$env:USERPROFILE\\TunLink", "$env:LOCALAPPDATA\\TunLink")',
        '  $found = $candidates | Where-Object { Test-Path (Join-Path $_ "src\\launcher.mjs") } | Select-Object -First 1',
        '  if (-not $found) { Write-Error "Khong tim thay TunLink (src\\launcher.mjs) tren may nay."; exit 1 }',
        '  Start-Process -FilePath "node" -ArgumentList "src\\launcher.mjs" -WorkingDirectory $found -WindowStyle Hidden',
        '  for ($i = 0; $i -lt 24; $i++) {',
        '    Start-Sleep -Milliseconds 500',
        '    try { $null = Invoke-RestMethod -Uri "$localBase/api/health" -TimeoutSec 1; $healthy = $true; break } catch {}',
        '  }',
        '  if (-not $healthy) { Write-Error "Khong khoi dong duoc TunLink Agent tren cong $localPort."; exit 1 }',
        '}',
        '',
        '$html = (Invoke-WebRequest -Uri "$localBase/join-swarm" -UseBasicParsing).Content',
        'if ($html -notmatch \'"uiNonce":"([^"]+)"\') { Write-Error "Khong lay duoc uiNonce tu /join-swarm"; exit 1 }',
        '$uiNonce = $Matches[1]',
        '$payload = @{ hubUrl = $hubUrl; invite = $invite; uiNonce = $uiNonce } | ConvertTo-Json',
        '$res = Invoke-RestMethod -Method Post -Uri "$localBase/api/swarm/local-join" -ContentType "application/json" -Body $payload',
        'Write-Host "✅ Thanh cong! May nay da gia nhap Swarm ($hubUrl)."',
        '$res | ConvertTo-Json -Compress',
        ''
      ].join('\r\n');
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate'
      });
      return res.end(ps1);
    }

    if (req.method === 'GET' && pathname === '/join-swarm') {
      if (!isLocalRequest(req)) {
        return sendJson(res, 403, { error: 'Trang xác nhận gia nhập Swarm chỉ mở được trực tiếp trên localhost.' });
      }
      const uiNonce = webAuth.mintLocalUiNonce();
      const hubUrl = String(url.searchParams.get('hubUrl') || '').trim();
      const hubName = String(url.searchParams.get('hubName') || '').trim();
      const hubNodeId = String(url.searchParams.get('hubNodeId') || '').trim();
      const invite = String(url.searchParams.get('invite') || '').trim();
      const auto = url.searchParams.get('auto') === '1';
      const html = renderJoinSwarmHtml({
        hubUrl,
        hubName,
        hubNodeId,
        invite,
        uiNonce,
        localNodeName: config.nodeName,
        localNodeId: config.nodeId,
        auto
      });
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate'
      });
      return res.end(html);
    }

    if (req.method === 'GET' && pathname === '/grant-control') {
      if (!isLocalRequest(req)) {
        return sendJson(res, 403, { error: 'Trang xem PIN & cấp quyền chỉ mở được trực tiếp trên localhost của máy đó.' });
      }
      const mode = String(url.searchParams.get('mode') || 'acl').trim();
      const action = String(url.searchParams.get('action') || 'grant').trim();
      const peerNodeId = String(url.searchParams.get('peerNodeId') || '').trim();
      const peerNodeName = String(url.searchParams.get('peerNodeName') || peerNodeId || 'Máy chủ Hub').trim();
      const viaHubNodeId = String(url.searchParams.get('viaHubNodeId') || url.searchParams.get('hubNodeId') || '').trim();
      const swarmId = String(url.searchParams.get('swarmId') || '').trim();
      const expectedNodeId = String(url.searchParams.get('expectedNodeId') || '').trim();
      const escHtml = (v) => String(v || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

      if (expectedNodeId && expectedNodeId !== config.nodeId) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache, no-store, must-revalidate' });
        return res.end(`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"/><title>Sai máy cục bộ • TunLink</title></head><body style="background:#0b0f19;color:#e5e7eb;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;"><div style="max-width:440px;padding:24px;border-radius:16px;background:#111827;border:1px solid #7f1d1d;text-align:center;"><h3 style="color:#f87171;margin:0 0 10px;">⚠️ Bạn đang ngồi trên ${escHtml(config.nodeName)}</h3><p style="margin:0 0 16px;color:#cbd5e1;font-size:14px;">Bạn không phải đang ngồi trên máy đích nên không thể xem PIN hoặc cấp quyền trực tiếp hộ máy khác.</p><button onclick="window.close()" style="padding:8px 18px;border-radius:8px;border:none;background:#334155;color:#fff;cursor:pointer;">Đóng</button></div></body></html>`);
      }

      if (mode === 'pin') {
        const pinPayload = JSON.stringify({ pin: config.controlPin || config.pairPassword || '', nodeName: config.nodeName }).replace(/</g, '\\u003c');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache, no-store, must-revalidate' });
        return res.end(`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>PIN của ${escHtml(config.nodeName)} • TunLink</title></head><body style="background:#070b14;color:#e5e7eb;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;"><div style="width:92%;max-width:400px;padding:22px;border-radius:16px;background:#0f172a;border:1px solid rgba(56,189,248,0.35);text-align:center;"><h3 style="margin:0 0 8px;">🔐 Mã PIN của ${escHtml(config.nodeName)}</h3><p style="margin:0 0 14px;color:#94a3b8;font-size:13px;">Chỉ hiển thị trực tiếp trên chính máy ${escHtml(config.nodeName)}</p><div style="font-size:28px;font-weight:800;letter-spacing:3px;padding:12px;border-radius:10px;background:#020617;color:#38bdf8;margin-bottom:14px;" id="pinVal"></div><div style="display:flex;gap:8px;justify-content:center;"><button id="btnCopy" style="padding:9px 16px;border-radius:8px;border:none;background:#2563eb;color:#fff;font-weight:600;cursor:pointer;">📋 Copy PIN</button><button onclick="window.close()" style="padding:9px 16px;border-radius:8px;border:1px solid #334155;background:transparent;color:#cbd5e1;cursor:pointer;">Đóng</button></div><div id="msg" style="margin-top:10px;font-size:12px;color:#34d399;"></div></div><script>const D=${pinPayload};document.getElementById('pinVal').textContent=D.pin;document.getElementById('btnCopy').onclick=()=>{navigator.clipboard.writeText(D.pin);document.getElementById('msg').textContent='✅ Đã copy Mã PIN của '+D.nodeName+'!';};</script></body></html>`);
      }

      const isRevoke = action === 'revoke';
      const canProceed = isRevoke
        ? Boolean(peerNodeId && peerNodeId !== config.nodeId)
        : canGrantPeerControl(config, { nodeId: peerNodeId, viaHubNodeId, swarmId, allowSwarmSibling: true });
      if (!canProceed) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache, no-store, must-revalidate' });
        return res.end(`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"/><title>Lỗi • TunLink</title></head><body style="background:#070b14;color:#e5e7eb;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;"><div style="max-width:420px;padding:22px;border-radius:16px;background:#0f172a;border:1px solid #7f1d1d;text-align:center;"><h3 style="color:#f87171;margin:0 0 10px;">❌ Máy chưa liên kết với ${escHtml(config.nodeName)}</h3><button onclick="window.close()" style="padding:8px 18px;border-radius:8px;border:none;background:#334155;color:#fff;cursor:pointer;">Đóng</button></div></body></html>`);
      }

      const aclPayload = JSON.stringify({
        endpoint: isRevoke ? '/api/control-acl/revoke' : '/api/control-acl/grant',
        peerNodeId,
        peerNodeName,
        viaHubNodeId,
        swarmId,
        localNodeName: config.nodeName,
        isRevoke
      }).replace(/</g, '\\u003c');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache, no-store, must-revalidate' });
      return res.end(`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Phân quyền • ${escHtml(config.nodeName)}</title></head><body style="background:#070b14;color:#e5e7eb;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;"><div style="width:92%;max-width:420px;padding:24px;border-radius:16px;background:#0f172a;border:1px solid rgba(52,211,153,0.35);text-align:center;"><h3 style="margin:0 0 10px;">${isRevoke ? '🔒 Thu hồi quyền' : '✅ Cấp quyền điều khiển'}</h3><p id="st" style="margin:0 0 16px;color:#cbd5e1;font-size:14px;">Đang xử lý trên ${escHtml(config.nodeName)}...</p><button onclick="window.close()" style="padding:8px 18px;border-radius:8px;border:1px solid #334155;background:transparent;color:#cbd5e1;cursor:pointer;">Đóng</button></div><script>const D=${aclPayload};(async()=>{const st=document.getElementById('st');try{const r=await fetch(D.endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({nodeId:D.peerNodeId,nodeName:D.peerNodeName,viaHubNodeId:D.viaHubNodeId,swarmId:D.swarmId})});const j=await r.json().catch(()=>({}));if(!r.ok){st.style.color='#f87171';st.textContent='❌ '+(j.error||'Thao tác thất bại');return;}st.style.color='#34d399';st.textContent=D.isRevoke?'🔒 Đã thu hồi quyền của '+D.peerNodeName+' trên '+D.localNodeName+'!':'✅ Đã cấp quyền cho '+D.peerNodeName+' điều khiển '+D.localNodeName+'!';if(window.opener){window.opener.postMessage({type:'tunlink-acl-updated'},'*');}setTimeout(()=>window.close(),900);}catch(e){st.style.color='#f87171';st.textContent='❌ '+e.message;}})();</script></body></html>`);
    }

    if (req.method === 'POST' && pathname === '/api/swarm/local-join') {
      if (!isLocalRequest(req)) {
        return sendJson(res, 403, { error: 'Chỉ localhost được phép gửi yêu cầu gia nhập Swarm.' });
      }
      const body = await readJsonBody(req);
      if (!webAuth.isValidLocalUiNonce(body.uiNonce)) {
        return sendJson(res, 403, { error: 'Thiếu hoặc sai mã phiên giao diện cục bộ (uiNonce).' });
      }
      let hubUrl = '';
      try {
        hubUrl = normalizeEndpointUrl(body.hubUrl);
      } catch {
        return sendJson(res, 400, { error: 'Địa chỉ Swarm (hubUrl) không hợp lệ.' });
      }
      if (!hubUrl) {
        return sendJson(res, 400, { error: 'Thiếu địa chỉ Swarm (hubUrl).' });
      }

      let hubNodeId = String(body.hubNodeId || '').trim();
      let hubNodeName = String(body.hubName || '').trim();
      if (!hubNodeId) {
        const probeCtrl = new AbortController();
        const probeTimer = setTimeout(() => probeCtrl.abort(), 5000);
        try {
          const infoRes = await fetch(`${hubUrl}/api/pair/info`, { signal: probeCtrl.signal });
          clearTimeout(probeTimer);
          if (!infoRes.ok) {
            return sendJson(res, 502, { error: `Không kết nối được tới máy chủ Swarm tại ${hubUrl}` });
          }
          const info = await infoRes.json();
          hubNodeId = String(info.nodeId || '').trim();
          hubNodeName = hubNodeName || String(info.nodeName || hubNodeId).trim();
        } catch (err) {
          clearTimeout(probeTimer);
          return sendJson(res, 502, { error: `Không kết nối được tới ${hubUrl}: ${err.message}` });
        }
      }
      if (!hubNodeId) {
        return sendJson(res, 400, { error: 'Không xác định được nodeId của Swarm đích.' });
      }
      if (hubNodeId === config.nodeId) {
        return sendJson(res, 400, { error: 'Máy này chính là chủ Swarm này rồi.' });
      }

      if (body.invite) {
        const halfSecretA = crypto.randomBytes(32).toString('hex');
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 7000);
        try {
          const remoteRes = await fetch(`${hubUrl}/api/pair/invite-redeem`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              token: String(body.invite).trim(),
              nodeId: config.nodeId,
              nodeName: config.nodeName,
              platform: os.platform(),
              deviceType: 'desktop',
              arch: os.arch(),
              lanIp: getPrimaryLanIp(),
              httpPort: config.httpPort,
              halfSecretA
            }),
            signal: ctrl.signal
          });
          clearTimeout(timer);
          const data = await remoteRes.json().catch(() => ({}));
          if (!remoteRes.ok || !data.halfSecretB || !data.hubNodeId) {
            return sendJson(res, remoteRes.ok ? 400 : remoteRes.status, {
              error: data.error || 'Mã mời không hợp lệ hoặc đã hết hạn.'
            });
          }
          const sharedSecret = deriveSharedSecret(halfSecretA, data.halfSecretB, config.nodeId, data.hubNodeId);
          const hubIsLan = isPrivateLanUrl(hubUrl);
          const hubLanUrl = data.hubLanUrl || (hubIsLan ? hubUrl : '');
          const reportedHubPublic = data.hubPublicUrl ? normalizeEndpointUrl(data.hubPublicUrl) : '';
          const hubIsCustomDomain = !hubIsLan && !hubUrl.includes('.trycloudflare.com');
          const reportedIsQuickTunnel = reportedHubPublic.includes('.trycloudflare.com');
          const hubRemoteUrl = hubIsCustomDomain && (!reportedHubPublic || reportedIsQuickTunnel)
            ? hubUrl
            : (reportedHubPublic || (!hubIsLan ? hubUrl : ''));
          let lanIp = '';
          let httpPort = 48788;
          if (hubLanUrl) {
            try {
              const u = new URL(hubLanUrl);
              lanIp = u.hostname;
              httpPort = Number(u.port) || 48788;
            } catch {}
          }
          const inviteMemberSwarmId = `swarm-${data.hubNodeId}`;
          const prevHubSwarmIds = preservePeerSwarmIds(data.hubNodeId, inviteMemberSwarmId);
          config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== data.hubNodeId);
          config.trustedPeers[data.hubNodeId] = {
            nodeId: data.hubNodeId,
            nodeName: data.hubNodeName || hubNodeName || data.hubNodeId,
            lanIp,
            httpPort,
            lanUrl: hubLanUrl,
            remoteUrl: hubRemoteUrl,
            platform: data.hubPlatform || 'unknown',
            sharedSecret,
            pairedAt: new Date().toISOString(),
            swarmIds: prevHubSwarmIds
          };
          addMemberSwarm(config, {
            hubNodeId: data.hubNodeId,
            hubNodeName: data.hubNodeName || hubNodeName || data.hubNodeId
          });
          ensureSwarmState(config);
          revokePeerControl(config, data.hubNodeId);
          saveConfig(config);
          setTimeout(() => {
            discovery.syncAll();
            desktopTunnelClient.syncPeers();
          }, 500);
          return sendJson(res, 200, {
            ok: true,
            joined: true,
            mode: 'invite',
            hubNodeId: data.hubNodeId,
            hubNodeName: data.hubNodeName || hubNodeName
          });
        } catch (err) {
          clearTimeout(timer);
          return sendJson(res, 502, { error: `Lỗi khi gửi mã mời tới ${hubUrl}: ${err.message}` });
        }
      }

      const outJoin = pairing.createJoinOutgoing({
        hubNodeId,
        hubNodeName: hubNodeName || hubNodeId,
        hubUrl
      });
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7000);
      try {
        const localLanUrl = `http://${getPrimaryLanIp()}:${config.httpPort}`;
        const remoteRes = await fetch(`${hubUrl}/api/swarm/join-request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reqId: outJoin.reqId,
            fromNodeId: config.nodeId,
            fromNodeName: config.nodeName,
            fromPlatform: os.platform(),
            fromPort: config.httpPort,
            fromLanUrl: localLanUrl,
            fromPublicUrl: tunnel.getActivePublicUrl(),
            halfSecretA: outJoin.halfSecretA,
            verificationCode: outJoin.verificationCode
          }),
          signal: ctrl.signal
        });
        clearTimeout(timer);
        const data = await remoteRes.json().catch(() => ({}));
        if (!remoteRes.ok) {
          pairing.deleteJoinOutgoing(outJoin.reqId);
          return sendJson(res, remoteRes.status, { error: data.error || 'Swarm từ chối yêu cầu gia nhập.' });
        }
        if (data.alreadyPaired) {
          pairing.deleteJoinOutgoing(outJoin.reqId);
          const resolvedHubId = data.hubNodeId || hubNodeId;
          if (resolvedHubId && config.trustedPeers?.[resolvedHubId]) {
            addMemberSwarm(config, {
              hubNodeId: resolvedHubId,
              hubNodeName: data.hubNodeName || hubNodeName || resolvedHubId
            });
            ensureSwarmState(config);
            saveConfig(config);
          }
          return sendJson(res, 200, {
            ok: true,
            joined: true,
            alreadyPaired: true,
            hubNodeId: resolvedHubId,
            hubNodeName: data.hubNodeName || hubNodeName
          });
        }
        return sendJson(res, 200, {
          ok: true,
          status: 'pending_approval',
          reqId: outJoin.reqId,
          verificationCode: outJoin.verificationCode,
          hubNodeId,
          hubNodeName: data.hubNodeName || hubNodeName
        });
      } catch (err) {
        clearTimeout(timer);
        pairing.deleteJoinOutgoing(outJoin.reqId);
        return sendJson(res, 502, { error: `Không gửi được yêu cầu tới ${hubUrl}: ${err.message}` });
      }
    }

    if (req.method === 'GET' && pathname === '/api/swarm/local-join-status') {
      if (!isLocalRequest(req)) {
        return sendJson(res, 403, { error: 'Chỉ localhost được phép kiểm tra trạng thái gia nhập.' });
      }
      const reqId = String(url.searchParams.get('reqId') || '').trim();
      const hubNodeIdParam = String(url.searchParams.get('hubNodeId') || '').trim();
      const outJoin = reqId ? pairing.getJoinOutgoing(reqId) : null;
      if (outJoin) {
        if (outJoin.status === 'rejected') {
          return sendJson(res, 200, {
            ok: true,
            status: 'rejected',
            verificationCode: outJoin.verificationCode,
            hubNodeName: outJoin.hubNodeName,
            error: outJoin.error || 'Chủ Swarm đã từ chối yêu cầu gia nhập.'
          });
        }
        const claimRes = await claimSingleOutgoingJoin(outJoin);
        if (claimRes.status === 'joined') {
          return sendJson(res, 200, {
            ok: true,
            status: 'joined',
            hubNodeId: claimRes.hubNodeId,
            hubNodeName: claimRes.hubNodeName,
            verificationCode: outJoin.verificationCode
          });
        }
        if (claimRes.status === 'rejected') {
          return sendJson(res, 200, {
            ok: true,
            status: 'rejected',
            hubNodeName: outJoin.hubNodeName,
            verificationCode: outJoin.verificationCode,
            error: claimRes.error || 'Chủ Swarm đã từ chối yêu cầu gia nhập.'
          });
        }
        return sendJson(res, 200, {
          ok: true,
          status: claimRes.status || 'pending',
          hubNodeId: outJoin.hubNodeId,
          hubNodeName: outJoin.hubNodeName,
          verificationCode: outJoin.verificationCode,
          error: null
        });
      }
      if (hubNodeIdParam && config.trustedPeers?.[hubNodeIdParam]) {
        return sendJson(res, 200, {
          ok: true,
          status: 'joined',
          hubNodeId: hubNodeIdParam,
          hubNodeName: config.trustedPeers[hubNodeIdParam].nodeName || hubNodeIdParam
        });
      }
      return sendJson(res, 200, {
        ok: true,
        status: 'not_found',
        verificationCode: '',
        hubNodeName: '',
        error: 'Không tìm thấy yêu cầu gia nhập hoặc đã bị từ chối/hủy.'
      });
    }

    // =========================================================
    // 1A. WEB PORTAL PASSWORD AUTH, HINT & ANTI-AI LOCALHOST RESET (/api/auth/*)
    // =========================================================
    if (req.method === 'GET' && pathname === '/api/auth/session') {
      const ctx = getWebAuthContext(req, pathname);
      const { slotToNode, nodeToSlot } = syncNodeSlots(config, saveConfig);
      const trustedNodes = discovery.getTrustedNodes();
      const slotHint = resolveClientSlotHint({
        config,
        trustedNodes,
        clientIp,
        directRemoteIp,
        isLocal: ctx.isLocal,
        userAgent: req.headers['user-agent'] || '',
        secChUaPlatform: req.headers['sec-ch-ua-platform'] || '',
        localPlatform: os.platform()
      });
      const probePorts = Array.from(
        new Set(
          [
            Number(config.httpPort) || 48788,
            ...Object.values(config.trustedPeers || {}).map((p) => Number(p?.httpPort) || 0),
            ...trustedNodes.map((n) => Number(n?.httpPort) || 0)
          ].filter((p) => Number.isInteger(p) && p > 0 && p <= 65535)
        )
      ).slice(0, 6);

      return sendJson(res, 200, {
        authenticated: ctx.ok,
        needsPasswordSetup: webAuth.needsPasswordSetup(),
        hasPasswordHint: webAuth.hasPasswordHint(),
        totpEnabled: webAuth.isTotpEnabled(),
        isLocal: ctx.isLocal,
        localUiNonce: ctx.isLocal ? webAuth.mintLocalUiNonce() : null,
        authMethod: ctx.authMethod,
        homeLan: Boolean(ctx.homeLan),
        currentDeviceId: ctx.deviceId,
        currentDeviceName: ctx.device?.name || (ctx.isLocal ? 'Máy chủ cục bộ (localhost)' : (ctx.homeLan ? 'Máy nhà (LAN)' : null)),
        nodeId: config.nodeId,
        nodeName: config.nodeName,
        selfSlot: nodeToSlot[config.nodeId] || 1,
        detectedSlot: slotHint?.slot || null,
        detectedNodeId: slotHint?.nodeId || null,
        detectedNodeName: slotHint?.nodeName || null,
        detectedReason: slotHint?.reason || null,
        probePorts,
        publicUrl: tunnel.getActivePublicUrl(),
        version: APP_VERSION,
        isDefaultPassword: false,
        slotCount: Object.keys(slotToNode).length
      });
    }

    // On-demand Password Hint lookup (shown ONLY when user clicks "Xem gợi ý mật khẩu" on Login screen)
    if (req.method === 'GET' && pathname === '/api/auth/hint') {
      const rate = pairing.checkRateLimit(clientIp);
      if (!rate.allowed) {
        return sendJson(res, 429, { error: `Vui lòng thử lại sau ${rate.retrySec} giây.` });
      }
      const hint = webAuth.getPasswordHint();
      return sendJson(res, 200, {
        ok: true,
        hasHint: Boolean(hint),
        hint: hint || ''
      });
    }

    if (req.method === 'POST' && pathname === '/api/auth/setup') {
      const rate = pairing.checkRateLimit(clientIp);
      if (!rate.allowed) {
        return sendJson(res, 429, { error: `Thử quá nhiều lần. Vui lòng chờ ${rate.retrySec} giây.` });
      }
      const body = await readJsonBody(req);
      const setupRes = webAuth.setupInitialPassword({
        password: body.password,
        confirmPassword: body.confirmPassword,
        hint: body.hint || ''
      });
      if (!setupRes.ok) {
        return sendJson(res, setupRes.status || 400, { error: setupRes.error });
      }
      pairing.clearFailures(clientIp);
      const { cookieHeader, device } = webAuth.createTrustedDevice(req, {
        deviceName: body.deviceName || '',
        remember: body.remember !== false,
        clientIp
      });
      return sendJson(
        res,
        200,
        { ok: true, authenticated: true, setupCompleted: true, device, hint: setupRes.hint, nodeName: config.nodeName },
        { 'Set-Cookie': cookieHeader }
      );
    }

    if (req.method === 'POST' && pathname === '/api/auth/login') {
      if (webAuth.needsPasswordSetup()) {
        return sendJson(res, 400, {
          error: 'Lần đầu truy cập: hãy tạo mật khẩu và lưu tên thiết bị trước.',
          code: 'SETUP_REQUIRED'
        });
      }
      const rate = pairing.checkRateLimit(clientIp);
      if (!rate.allowed) {
        return sendJson(res, 429, { error: `Nhập sai mật khẩu quá nhiều lần. Vui lòng thử lại sau ${rate.retrySec} giây.` });
      }
      const body = await readJsonBody(req);
      if (!webAuth.verifyWebPassword(body.password)) {
        pairing.recordFailure(clientIp);
        return sendJson(res, 401, { error: 'Mật khẩu truy cập không đúng!' });
      }
      pairing.clearFailures(clientIp);

      if (webAuth.isTotpEnabled()) {
        if (body.totpCode) {
          const ver = webAuth.verifyTotpOrRecovery(body.totpCode);
          if (!ver.ok) {
            pairing.recordFailure(clientIp);
            return sendJson(res, 401, { error: 'Mã xác thực 2 bước (2FA) không đúng!' });
          }
          const { cookieHeader, device } = webAuth.createTrustedDevice(req, {
            deviceName: body.deviceName || '',
            remember: body.remember !== false,
            clientIp
          });
          return sendJson(
            res,
            200,
            {
              ok: true,
              authenticated: true,
              device,
              nodeName: config.nodeName,
              usedRecoveryCode: ver.method === 'recovery',
              recoveryRemaining: ver.recoveryRemaining
            },
            { 'Set-Cookie': cookieHeader }
          );
        }
        const { challengeToken, expiresInSec } = webAuth.createLogin2faChallenge({
          remember: body.remember !== false,
          deviceName: body.deviceName || '',
          clientIp
        });
        return sendJson(res, 200, {
          ok: true,
          authenticated: false,
          requires2fa: true,
          challengeToken,
          expiresInSec,
          nodeName: config.nodeName
        });
      }

      const { cookieHeader, device } = webAuth.createTrustedDevice(req, {
        deviceName: body.deviceName || '',
        remember: body.remember !== false,
        clientIp
      });
      return sendJson(
        res,
        200,
        { ok: true, authenticated: true, device, nodeName: config.nodeName },
        { 'Set-Cookie': cookieHeader }
      );
    }

    if (req.method === 'POST' && pathname === '/api/auth/login-2fa') {
      const rate = pairing.checkRateLimit(clientIp);
      if (!rate.allowed) {
        return sendJson(res, 429, { error: `Thử quá nhiều lần. Vui lòng thử lại sau ${rate.retrySec} giây.` });
      }
      const body = await readJsonBody(req);
      const res2fa = webAuth.verifyLogin2faChallenge({
        challengeToken: body.challengeToken,
        code: body.code
      });
      if (!res2fa.ok) {
        pairing.recordFailure(clientIp);
        return sendJson(res, res2fa.status || 401, { error: res2fa.error });
      }
      pairing.clearFailures(clientIp);
      const { cookieHeader, device } = webAuth.createTrustedDevice(req, {
        deviceName: res2fa.deviceName || '',
        remember: res2fa.remember !== false,
        clientIp
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          authenticated: true,
          device,
          nodeName: config.nodeName,
          usedRecoveryCode: res2fa.method === 'recovery',
          recoveryRemaining: res2fa.recoveryRemaining
        },
        { 'Set-Cookie': cookieHeader }
      );
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      const ctx = getWebAuthContext(req, pathname);
      if (ctx.deviceId) {
        webAuth.revokeDevice(ctx.deviceId);
      }
      return sendJson(
        res,
        200,
        { ok: true },
        {
          'Set-Cookie': [
            webAuth.buildLogoutCookie(req),
            'tunlink_mobile_sess=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'
          ]
        }
      );
    }

    if (pathname.startsWith('/api/auth/')) {
      const ctx = getWebAuthContext(req, pathname);
      if (!ctx.ok) {
        return sendJson(res, 401, { error: 'Vui lòng đăng nhập mật khẩu TunLink.', code: 'AUTH_REQUIRED' });
      }

      if (req.method === 'GET' && pathname === '/api/auth/devices') {
        return sendJson(res, 200, {
          devices: webAuth.listDevices(ctx.deviceId),
          currentDeviceId: ctx.deviceId,
          isDefaultPassword: Boolean(config.webAuth?.isDefault),
          initialPasswordHint: ctx.isLocal ? webAuth.getInitialPasswordHint() : null
        });
      }

      if (req.method === 'POST' && pathname === '/api/auth/devices/rename') {
        const body = await readJsonBody(req);
        const result = webAuth.renameDevice(body.deviceId, body.name);
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (req.method === 'POST' && pathname === '/api/auth/devices/revoke-others') {
        const result = webAuth.revokeOtherDevices(ctx.deviceId);
        return sendJson(res, 200, { ...result, devices: webAuth.listDevices(ctx.deviceId) });
      }

      if (req.method === 'DELETE' && pathname.startsWith('/api/auth/devices/')) {
        const id = decodeURIComponent(pathname.slice('/api/auth/devices/'.length));
        const result = webAuth.revokeDevice(id);
        return sendJson(res, result.ok ? 200 : 404, { ...result, devices: webAuth.listDevices(ctx.deviceId) });
      }

      if (req.method === 'POST' && pathname === '/api/auth/change-password') {
        const body = await readJsonBody(req);
        const result = webAuth.changePassword({
          oldPassword: body.oldPassword,
          newPassword: body.newPassword,
          hint: body.hint,
          revokeOthers: Boolean(body.revokeOthers),
          keepDeviceId: ctx.deviceId
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { error: result.error });
        }
        return sendJson(res, 200, { ...result, devices: webAuth.listDevices(ctx.deviceId) });
      }

      if (req.method === 'POST' && pathname === '/api/auth/update-hint') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, webAuth.updatePasswordHint(body.hint || ''));
      }

      // 2FA (TOTP Authenticator) management endpoints
      if (req.method === 'GET' && pathname === '/api/auth/2fa/status') {
        return sendJson(res, 200, { ok: true, ...webAuth.getTotpStatus() });
      }

      if (req.method === 'POST' && pathname === '/api/auth/2fa/setup') {
        return sendJson(res, 200, webAuth.startTotpSetup({ nodeName: config.nodeName }));
      }

      if (req.method === 'POST' && pathname === '/api/auth/2fa/verify-setup') {
        const body = await readJsonBody(req);
        const result = webAuth.confirmTotpSetup({ code: body.code });
        return sendJson(res, result.ok ? 200 : (result.status || 400), result);
      }

      if (req.method === 'POST' && pathname === '/api/auth/2fa/disable') {
        const body = await readJsonBody(req);
        const result = webAuth.disableTotp({
          password: body.password,
          code: body.code,
          isLocal: ctx.isLocal
        });
        return sendJson(res, result.ok ? 200 : (result.status || 400), result);
      }

      if (req.method === 'POST' && pathname === '/api/auth/2fa/recovery-codes') {
        const body = await readJsonBody(req);
        const result = webAuth.regenerateRecoveryCodes({
          password: body.password,
          code: body.code
        });
        return sendJson(res, result.ok ? 200 : (result.status || 400), result);
      }

      // ANTI-AI LOCALHOST-ONLY PASSWORD RESET (No old password needed, but REQUIRES physical OS Desktop Dialog!)
      if (req.method === 'POST' && pathname === '/api/auth/localhost-reset/request') {
        if (!isLocalRequest(req)) {
          return sendJson(res, 403, {
            error: 'Chỉ máy chủ truy cập trực tiếp qua localhost mới được đặt mật khẩu không cần mật khẩu cũ!'
          });
        }
        const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase();
        if (sfs && sfs !== 'same-origin' && sfs !== 'none') {
          return sendJson(res, 403, { error: 'Chặn yêu cầu cross-site.' });
        }
        const uiNonce = String(req.headers['x-tunlink-ui-nonce'] || '').trim();
        const result = webAuth.requestLocalhostHumanReset({
          uiNonce,
          nodeName: config.nodeName
        });
        return sendJson(res, result.ok ? 200 : (result.status || 400), result);
      }

      if (req.method === 'POST' && pathname === '/api/auth/localhost-reset/confirm') {
        if (!isLocalRequest(req)) {
          return sendJson(res, 403, {
            error: 'Chỉ máy chủ truy cập trực tiếp qua localhost mới được đặt mật khẩu không cần mật khẩu cũ!'
          });
        }
        const body = await readJsonBody(req);
        const result = webAuth.confirmLocalhostHumanReset({
          challengeId: body.challengeId,
          humanCode: body.humanCode,
          newPassword: body.newPassword,
          hint: body.hint,
          revokeOthers: Boolean(body.revokeOthers),
          keepDeviceId: ctx.deviceId
        });
        if (!result.ok) {
          return sendJson(res, result.status || 400, { error: result.error });
        }
        return sendJson(res, 200, { ...result, devices: webAuth.listDevices(ctx.deviceId) });
      }
    }

    // =========================================================
    // 1B. MOBILE CHAT PWA AUTH & CHAT/SWARM ENDPOINTS (Phone + Desktop!)
    // =========================================================
    if (req.method === 'GET' && pathname === '/api/chat/session') {
      return sendJson(res, 200, {
        authenticated: isMobileOrLocalAuthorized(req),
        isLocal: isLocalRequest(req),
        nodeName: config.nodeName,
        version: APP_VERSION
      });
    }

    if (req.method === 'POST' && pathname === '/api/chat/login') {
      const rate = pairing.checkRateLimit(clientIp);
      if (!rate.allowed) {
        return sendJson(res, 429, { error: `Nhập sai PIN quá nhiều lần. Thử lại sau ${rate.retrySec}s.` });
      }
      const body = await readJsonBody(req);
      if (!verifyPassword(body.pin, config.mobilePin)) {
        pairing.recordFailure(clientIp);
        return sendJson(res, 401, { error: 'Mã PIN điện thoại không đúng!' });
      }
      pairing.clearFailures(clientIp);
      const token = createMobileSessionToken();
      return sendJson(
        res,
        200,
        { ok: true, authenticated: true, nodeName: config.nodeName },
        { 'Set-Cookie': `tunlink_mobile_sess=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000` }
      );
    }

    if (req.method === 'POST' && pathname === '/api/chat/logout') {
      return sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': 'tunlink_mobile_sess=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' }
      );
    }

    if (
      (pathname.startsWith('/api/chat/') ||
        pathname.startsWith('/api/obsidian/') ||
        pathname.startsWith('/api/harness/')) &&
      pathname !== '/api/chat/pin'
    ) {
      if (!isMobileOrLocalAuthorized(req) && !isSwarmPeerAuthorized(req)) {
        return sendJson(res, 401, { error: 'Vui lòng nhập mã PIN điện thoại để sử dụng Mobile Chat.' });
      }

      // Transparent Worker -> Host proxy so any Swarm machine reads the exact same Host chat & projects
      const skipHostProxy =
        pathname === '/api/chat/pin' ||
        pathname === '/api/chat/session' ||
        pathname === '/api/chat/attachments/from-local-path' ||
        pathname === '/api/chat/attachments/from-clipboard' ||
        pathname.startsWith('/api/chat/local-autoconfig') ||
        String(req.headers['x-tunlink-chat-proxy'] || '') === '1' ||
        String(req.headers['x-tunlink-chat-local'] || '') === '1';
      let preReadBodyBuf = null;
      const swarmHostInfo = !skipHostProxy ? getSwarmHostProxyTarget() : null;
      if (swarmHostInfo?.target) {
        try {
          const isUpload = pathname === '/api/chat/attachments/upload';
          const isMediaBody = isUpload || pathname.endsWith('/frames') || pathname === '/api/chat/send' || pathname === '/api/chat/voice/transcribe';
          const maxBodyBytes = isUpload ? 105 * 1024 * 1024 : 32 * 1024 * 1024;
          preReadBodyBuf = (req.method !== 'GET' && req.method !== 'HEAD')
            ? await readStreamLimited(req, maxBodyBytes)
            : null;
          const fwdHeaders = { 'x-tunlink-chat-proxy': '1' };
          for (const hName of ['content-type', 'range', 'x-file-name', 'x-target-dir', 'x-target-node', 'x-project-id', 'x-sub-dir', 'x-attachment-mime', 'x-attachment-name']) {
            if (req.headers[hName]) fwdHeaders[hName] = req.headers[hName];
          }
          const timeoutMs = pathname === '/api/chat/send'
            ? 120000
            : (isMediaBody ? 90000 : 25000);
          const remoteRes = await peerFetch(swarmHostInfo.target, pathname + (url.search || ''), {
            method: req.method,
            headers: fwdHeaders,
            ...(preReadBodyBuf && preReadBodyBuf.length > 0 ? { body: preReadBodyBuf } : {}),
            timeoutMs
          });
          // If Host is running an older version without media/context-clear routes, fall back to local handler
          const isNewEndpoint =
            pathname.startsWith('/api/chat/attachments/') ||
            pathname === '/api/chat/context/clear';
          if (isNewEndpoint && (remoteRes.status === 404 || remoteRes.status >= 500)) {
            throw new Error(`Host endpoint returned ${remoteRes.status}`);
          }
          const ctype = String(remoteRes.headers?.get?.('content-type') || 'application/octet-stream');
          if (ctype.includes('application/json')) {
            const txt = await remoteRes.text();
            let parsed = {};
            try { parsed = txt ? JSON.parse(txt) : {}; } catch { parsed = { raw: txt }; }
            if (req.method === 'GET' && pathname === '/api/chat/state' && remoteRes.ok && parsed && typeof parsed === 'object') {
              parsed.isLocal = isLocalRequest(req);
              parsed.chatSource = {
                mode: 'host-proxy',
                hostNodeId: swarmHostInfo.hostNodeId,
                hostNodeName: swarmHostInfo.hostName
              };
            }
            return sendJson(res, remoteRes.status, parsed, {
              'Cache-Control': 'no-store, no-cache, must-revalidate',
              'CDN-Cache-Control': 'no-store'
            });
          }
          const ab = await remoteRes.arrayBuffer();
          const outBuf = Buffer.from(ab);
          const outHeaders = {
            'Content-Type': ctype,
            'Content-Length': outBuf.length,
            'Access-Control-Allow-Origin': '*',
            ...(res.__tunlinkCorsHeaders || {})
          };
          for (const hCopy of ['content-range', 'accept-ranges', 'content-disposition', 'cache-control']) {
            const val = remoteRes.headers?.get?.(hCopy);
            if (val) outHeaders[hCopy] = val;
          }
          res.writeHead(remoteRes.status, outHeaders);
          return res.end(outBuf);
        } catch {
          // Graceful fallback to local handler (using preReadBodyBuf so request body is preserved)
        }
      }

      if (req.method === 'GET' && pathname === '/api/chat/state') {
        const nodes = await getLinkedNodes();
        const selfNode = nodes.find((n) => n.isSelf);
        const loadedCtx = Number(selfNode?.ollama?.loadedModels?.[0]?.contextLength) || 0;
        const reqConvId = url.searchParams.get('conversationId') || '';
        const projectCatalog = [];
        for (const n of nodes) {
          for (const p of n.projects || []) {
            projectCatalog.push({
              workspaceKey: `${n.nodeId}:${p.id}`,
              hostNodeId: n.nodeId,
              nodeName: n.nodeName || n.nodeId,
              platform: n.platform || 'win32',
              online: Boolean(n.online),
              projectId: p.id,
              projectName: p.name || p.id,
              projectPath: p.path || ''
            });
          }
        }
        const chatRoster = buildAiRoster(nodes);
        const syncedLeadAi = reconcileLeadAiWithRoster(chatRoster);
        const contextUsage = swarm.getConversationContextUsage({
          conversationId: reqConvId,
          leadAi: syncedLeadAi,
          roster: chatRoster,
          loadedContextLength: loadedCtx
        });
        if (url.searchParams.get('summary') === '1') {
          return sendJson(res, 200, {
            version: APP_VERSION,
            selfNodeId: config.nodeId,
            nodeName: config.nodeName,
            leadAi: syncedLeadAi,
            contextUsage,
            roster: chatRoster,
            projectCatalog,
            conversations: swarm.getConversations(),
            messages: swarm.getChatHistory(25, reqConvId),
            jobs: swarm.getJobs(20),
            busMessages: swarm.getBusMessages(30),
            latestUpdates: swarm.getLatestUpdates(12)
          }, {
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'CDN-Cache-Control': 'no-store'
          });
        }
        const modelLabJobs = typeof modelLab?.getJobsStatus === 'function' ? modelLab.getJobsStatus(nodes) : { pulls: [], transfers: [] };
        const modelDownloads = [
          ...(modelLabJobs.pulls || []).map((p) => ({
            id: p.id || `pull-${p.nodeId || 'self'}-${p.model || 'model'}`,
            kind: 'ollama-pull',
            label: `Tải model ${p.model || ''}`.trim(),
            nodeId: p.nodeId || config.nodeId,
            nodeName: p.nodeName || config.nodeName,
            percent: Number.isFinite(Number(p.percent)) ? Number(p.percent) : null,
            downloadedBytes: Number(p.completed) || 0,
            totalBytes: Number(p.total) || 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            status: 'downloading',
            detail: p.stage || p.status || 'Đang tải model...',
            updatedAt: p.updatedAt || new Date().toISOString()
          })),
          ...(modelLabJobs.transfers || [])
            .filter((t) => !['done', 'completed', 'error', 'failed', 'cancelled'].includes(t.status))
            .map((t) => ({
              id: t.id || `xfer-${t.model || 'model'}`,
              kind: 'model-transfer',
              label: `Chuyển model ${t.model || ''}`.trim(),
              nodeId: t.targetNodeId || config.nodeId,
              nodeName: t.targetNodeName || config.nodeName,
              percent: Number.isFinite(Number(t.percent)) ? Number(t.percent) : null,
              downloadedBytes: Number(t.transferredBytes) || 0,
              totalBytes: Number(t.totalBytes) || 0,
              speedBytesPerSec: Number(t.speedMBps) ? Number(t.speedMBps) * 1024 * 1024 : 0,
              etaSeconds: null,
              status: 'downloading',
              detail: t.stage || t.status || 'Đang chuyển qua LAN...',
              updatedAt: t.updatedAt || new Date().toISOString()
            }))
        ];
        const swarmDownloads = typeof swarm.getActiveDownloads === 'function' ? swarm.getActiveDownloads() : [];
        const fallbackHostInfo = !swarmHostInfo ? getSwarmHostProxyTarget() : swarmHostInfo;
        return sendJson(res, 200, {
          version: APP_VERSION,
          isLocal: isLocalRequest(req),
          selfNodeId: config.nodeId,
          nodeName: config.nodeName,
          chatSource: fallbackHostInfo
            ? { mode: 'local-fallback', hostNodeId: fallbackHostInfo.hostNodeId, hostNodeName: fallbackHostInfo.hostName, hostOffline: true }
            : { mode: 'host-local', hostNodeId: config.nodeId, hostNodeName: config.nodeName },
          leadAi: syncedLeadAi,
          contextUsage,
          contextConfig: {
            ollamaNumCtx: Number(config.ollamaNumCtx) || 0,
            chatContextMessages: Number(config.chatContextMessages) || 16,
            loadedContextLength: loadedCtx
          },
          roster: chatRoster,
          projectCatalog,
          activeConversationId: reqConvId || null,
          conversations: swarm.getConversations(),
          messages: swarm.getChatHistory(80, reqConvId),
          jobs: swarm.getJobs(25),
          activeDownloads: [...swarmDownloads, ...modelDownloads],
          busMessages: swarm.getBusMessages(30),
          latestUpdates: swarm.getLatestUpdates(12),
          liveMatrix: matrix.getSnapshot(nodes, aiPool.getPublicState(), buildMatrixExtras(nodes, await ecosystem.getPublicState().catch(() => null))),
          chatBridge: chatBridge.getPublicState(),
          dailyTasks: dailyTasks.getPublicState(),
          modelCatalog: modelCatalog.getPublicState(),
          nasDrops: await cloudHub.listNasDropFolders().catch(() => ({ hasNas: false, folders: [] })),
          worklog: (worklog.entries || []).slice(0, 18),
          worklogSummary: worklog.getSummary(),
          openIssues: (selfEvolve?.getPublicState?.()?.issues || []).filter((i) => i.status === 'open').slice(0, 12),
          alliance: {
            joined: Boolean(swarmAlliance.state.joined),
            onlinePublicPeers: Object.values(swarmAlliance.state.peers || {}).filter((p) => p?.online).length,
            privateGroups: swarmAlliance.getPrivateGroupsList().map((g) => ({
              groupId: g.groupId,
              name: g.name,
              active: g.active,
              onlineMembers: g.onlineMembers,
              memberCount: g.memberCount
            })),
            defaultChatAlliance: swarmAlliance.getDefaultChatAlliance(),
            projectAlliancePrefs: swarmAlliance.getAllProjectAlliancePolicies()
          }
        }, {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'CDN-Cache-Control': 'no-store'
        });
      }

      if (req.method === 'POST' && pathname === '/api/chat/alliance-defaults') {
        const body = await readJsonBody(req).catch(() => ({}));
        const out = swarmAlliance.setDefaultChatAlliance(body, {
          applyToAllExistingProjects: Boolean(body.applyToAllExistingProjects)
        });
        return sendJson(res, out.ok ? 200 : 400, out);
      }

      if (req.method === 'POST' && pathname === '/api/chat/project-alliance') {
        const body = await readJsonBody(req).catch(() => ({}));
        const workspaceKey = String(body.workspaceKey || '').trim() || (body.hostNodeId && body.projectId ? `${body.hostNodeId}:${body.projectId}` : '');
        const out = body.resetToDefault
          ? swarmAlliance.resetProjectAlliancePolicy(workspaceKey)
          : swarmAlliance.setProjectAlliancePolicy(workspaceKey, {
              enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
              scope: body.scope,
              groupId: body.groupId,
              maxTokenBudget: body.maxTokenBudget
            });
        return sendJson(res, out.ok ? 200 : 400, out);
      }

      if (req.method === 'POST' && pathname === '/api/chat/conversations/create') {
        const body = await readJsonBody(req);
        const conv = swarm.createConversation({
          hostNodeId: body.hostNodeId || '',
          projectId: body.projectId || '',
          projectName: body.projectName || '',
          nodeName: body.nodeName || '',
          title: body.title || ''
        });
        return sendJson(res, 200, { ok: true, conversation: conv, conversations: swarm.getConversations() });
      }

      if (req.method === 'POST' && pathname === '/api/chat/conversations/rename') {
        const body = await readJsonBody(req);
        try {
          const conv = swarm.renameConversation(body.conversationId, body.title);
          return sendJson(res, 200, { ok: true, conversation: conv, conversations: swarm.getConversations() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/conversations/delete') {
        const body = await readJsonBody(req);
        try {
          const removed = swarm.deleteConversation(body.conversationId);
          return sendJson(res, 200, { ok: true, removed, conversations: swarm.getConversations() });
        } catch (err) {
          return sendJson(res, 404, { error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/conversations/update') {
        const body = await readJsonBody(req);
        try {
          const conv = swarm.updateConversationMeta(body.conversationId, body);
          return sendJson(res, 200, { ok: true, conversation: conv, conversations: swarm.getConversations() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/conversations/move') {
        const body = await readJsonBody(req);
        try {
          const conv = swarm.moveConversation(body.conversationId, {
            hostNodeId: body.hostNodeId || '',
            projectId: body.projectId || '',
            projectName: body.projectName || '',
            nodeName: body.nodeName || ''
          });
          return sendJson(res, 200, { ok: true, conversation: conv, conversations: swarm.getConversations() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/conversations/auto-title') {
        const body = await readJsonBody(req);
        try {
          const nodes = await getLinkedNodes();
          const conv = await swarm.autoTitleConversation(body.conversationId, {
            leadAi: config.leadAi,
            roster: buildAiRoster(nodes),
            force: true
          });
          return sendJson(res, 200, { ok: true, conversation: conv, conversations: swarm.getConversations() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      if (req.method === 'GET' && pathname === '/api/chat/conversations/export') {
        const convId = url.searchParams.get('conversationId') || '';
        try {
          const exported = swarm.exportConversationMarkdown(convId);
          return sendJson(res, 200, exported);
        } catch (err) {
          return sendJson(res, 404, { error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/send') {
        const body = await readJsonOrPreRead(req, preReadBodyBuf, 32 * 1024 * 1024);
        const result = await swarm.submitChatRequest({
          text: body.text,
          attachments: Array.isArray(body.attachments) ? body.attachments : [],
          mode: body.mode || 'swarm',
          leadAi: body.leadAi || config.leadAi,
          hostNodeId: body.hostNodeId || '',
          projectId: body.projectId || '',
          nasFolder: body.nasFolder || '',
          conversationId: body.conversationId || '',
          swarmId: body.swarmId || '',
          requestAlliance: Boolean(body.requestAlliance),
          allianceScope: body.allianceScope || '',
          allianceGroupId: body.allianceGroupId || '',
          sender: body.sender || (isLocalRequest(req) ? 'Bạn (PC)' : 'Bạn (Điện thoại)')
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/chat/attachments/upload') {
        const ctypeHeader = String(req.headers['content-type'] || '').toLowerCase();
        let rawName = '';
        let declaredMime = '';
        let buf = null;
        let width = 0;
        let height = 0;
        let durationSec = 0;
        let clientFrames = [];

        if (ctypeHeader.includes('application/json')) {
          const body = await readJsonOrPreRead(req, preReadBodyBuf, 32 * 1024 * 1024);
          rawName = String(body.name || 'media');
          const parsed = stripBase64DataUrl(body.dataBase64 || '');
          declaredMime = String(body.mimeType || parsed.mimeType || '').toLowerCase().split(';')[0].trim();
          buf = Buffer.from(parsed.base64, 'base64');
          width = Number(body.width) || 0;
          height = Number(body.height) || 0;
          durationSec = Number(body.durationSec) || 0;
          clientFrames = Array.isArray(body.frames) ? body.frames : [];
        } else {
          rawName = decodeURIComponent(String(url.searchParams.get('name') || req.headers['x-attachment-name'] || req.headers['x-file-name'] || 'media'));
          declaredMime = String(url.searchParams.get('mimeType') || req.headers['x-attachment-mime'] || ctypeHeader || '').toLowerCase().split(';')[0].trim();
          width = Number(url.searchParams.get('width') || 0) || 0;
          height = Number(url.searchParams.get('height') || 0) || 0;
          durationSec = Number(url.searchParams.get('durationSec') || 0) || 0;
          buf = await readBodyBufOrPreRead(req, preReadBodyBuf, 100 * 1024 * 1024);
        }

        const mimeType = inferChatMediaMime(declaredMime, rawName, buf);
        const ext = CHAT_MEDIA_MIME_EXT[mimeType];
        if (!ext || !buf || buf.length === 0) {
          return sendJson(res, 400, { ok: false, error: 'Định dạng ảnh hoặc video không được hỗ trợ (nhận PNG/JPG/WEBP/GIF/BMP/AVIF hoặc MP4/WEBM/MOV/MKV).' });
        }
        const attachment = await saveChatAttachmentBuffer({
          buf,
          mimeType,
          rawName,
          width,
          height,
          durationSec,
          clientFrames
        });
        return sendJson(res, 200, { ok: true, attachment });
      }

      if (req.method === 'POST' && pathname === '/api/chat/attachments/from-local-path') {
        if (!isLocalRequest(req) || String(req.headers['x-tunlink-chat-proxy'] || '') === '1') {
          return sendJson(res, 403, { ok: false, error: 'Chỉ cho phép đọc đường dẫn media cục bộ khi truy cập trực tiếp từ localhost.' });
        }
        const body = await readJsonOrPreRead(req, preReadBodyBuf, 256 * 1024);
        const cleanPath = normalizeLocalMediaPath(body?.filePath || '');
        if (!cleanPath) {
          return sendJson(res, 400, { ok: false, error: 'Đường dẫn file ảnh hoặc video cục bộ không hợp lệ.' });
        }
        const resolvedPath = path.resolve(cleanPath);
        if (!fs.existsSync(resolvedPath)) {
          return sendJson(res, 404, { ok: false, error: 'Không tìm thấy file media tại đường dẫn vừa dán.' });
        }
        const st = fs.statSync(resolvedPath);
        if (!st.isFile() || st.size <= 0 || st.size > 100 * 1024 * 1024) {
          return sendJson(res, 400, { ok: false, error: 'File media không hợp lệ hoặc vượt quá giới hạn 100 MB.' });
        }
        const buf = fs.readFileSync(resolvedPath);
        const fileName = path.basename(resolvedPath);
        const mimeType = inferChatMediaMime('', fileName, buf);
        if (!mimeType || !CHAT_MEDIA_MIME_EXT[mimeType]) {
          return sendJson(res, 400, { ok: false, error: 'Định dạng file tại đường dẫn vừa dán không được hỗ trợ.' });
        }
        if (body?.returnBase64 === true && buf.length <= 16 * 1024 * 1024) {
          return sendJson(res, 200, {
            ok: true,
            found: true,
            mimeType,
            fileName,
            dataBase64: `data:${mimeType};base64,${buf.toString('base64')}`
          });
        }
        const attachment = await saveAndMaybeForwardLocalChatAttachment({ buf, mimeType, fileName });
        return sendJson(res, 200, { ok: true, attachment });
      }

      if (req.method === 'POST' && pathname === '/api/chat/attachments/from-clipboard') {
        if (!isLocalRequest(req) || String(req.headers['x-tunlink-chat-proxy'] || '') === '1') {
          return sendJson(res, 403, { ok: false, error: 'Chỉ cho phép đọc clipboard trực tiếp khi truy cập từ localhost.' });
        }
        const body = await readJsonOrPreRead(req, preReadBodyBuf, 64 * 1024).catch(() => ({}));
        const clip = await readOsClipboardMedia();
        if (!clip?.found || !clip.buf || clip.buf.length === 0) {
          return sendJson(res, 200, { ok: true, found: false });
        }
        const mimeType = inferChatMediaMime(clip.mimeType, clip.fileName, clip.buf);
        if (!mimeType || !CHAT_MEDIA_MIME_EXT[mimeType]) {
          return sendJson(res, 200, { ok: true, found: false });
        }
        const outName = clip.fileName || `clipboard-image.${CHAT_MEDIA_MIME_EXT[mimeType]}`;
        if (body?.returnBase64 === true && clip.buf.length <= 16 * 1024 * 1024) {
          return sendJson(res, 200, {
            ok: true,
            found: true,
            mimeType,
            fileName: outName,
            dataBase64: `data:${mimeType};base64,${clip.buf.toString('base64')}`
          });
        }
        const attachment = await saveAndMaybeForwardLocalChatAttachment({
          buf: clip.buf,
          mimeType,
          fileName: outName
        });
        return sendJson(res, 200, { ok: true, found: true, attachment });
      }

      if (req.method === 'POST' && /^\/api\/chat\/attachments\/(att-[a-f0-9]{12,24})\/frames$/.test(pathname)) {
        const match = /^\/api\/chat\/attachments\/(att-[a-f0-9]{12,24})\/frames$/.exec(pathname);
        const safeId = sanitizeChatAttachmentId(match?.[1]);
        const meta = readAttachmentMeta(safeId);
        if (!meta) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy tệp đính kèm.' });
        const body = await readJsonOrPreRead(req, preReadBodyBuf, 20 * 1024 * 1024);
        ensureChatAttachmentsDir();
        const incoming = Array.isArray(body.frames) ? body.frames.slice(0, 6) : [];
        const frameFiles = [];
        for (const f of incoming) {
          const stripped = stripBase64DataUrl(f?.dataBase64 || '');
          if (!stripped.base64) continue;
          const fBuf = Buffer.from(stripped.base64, 'base64');
          if (fBuf.length === 0 || fBuf.length > 2 * 1024 * 1024) continue;
          const fName = `${safeId}-frame-${frameFiles.length}.jpg`;
          chatMediaVault.writeMediaFile(fName, fBuf);
          if (frameFiles.length === 0) chatMediaVault.writeMediaFile(`${safeId}-thumb.jpg`, fBuf);
          frameFiles.push({ fileName: fName, timestampSec: Number(f?.timestampSec) || 0 });
        }
        if (frameFiles.length > 0) {
          meta.frameFiles = frameFiles;
          meta.frameCount = frameFiles.length;
          meta.frameUrls = frameFiles.map((_f, idx) => `/api/chat/attachments/${safeId}/frame/${idx}`);
          meta.thumbUrl = `/api/chat/attachments/${safeId}/thumb`;
        }
        if (Number(body.durationSec) > 0) meta.durationSec = Number(body.durationSec);
        if (Number(body.width) > 0) meta.width = Number(body.width);
        if (Number(body.height) > 0) meta.height = Number(body.height);
        writeAttachmentMeta(safeId, meta);
        return sendJson(res, 200, {
          ok: true,
          attachment: {
            id: meta.id,
            kind: meta.kind,
            name: meta.name,
            mimeType: meta.mimeType,
            size: meta.size,
            url: meta.url,
            thumbUrl: meta.thumbUrl,
            width: meta.width,
            height: meta.height,
            durationSec: meta.durationSec,
            frameUrls: meta.frameUrls,
            frameCount: meta.frameCount
          }
        });
      }

      if (req.method === 'GET' && /^\/api\/chat\/attachments\/(att-[a-f0-9]{12,24})(?:\/(thumb|frame\/\d+))?$/.test(pathname)) {
        const m = /^\/api\/chat\/attachments\/(att-[a-f0-9]{12,24})(?:\/(thumb|frame\/(\d+)))?$/.exec(pathname);
        const safeId = sanitizeChatAttachmentId(m?.[1]);
        const meta = readAttachmentMeta(safeId);
        if (!meta) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy tệp đính kèm.' });
        const sub = m?.[2] || '';
        let targetName = meta.fileName;
        let outMime = meta.mimeType;
        if (sub === 'thumb') {
          targetName = `${safeId}-thumb.jpg`;
          outMime = 'image/jpeg';
        } else if (sub.startsWith('frame/')) {
          const idx = Number(m?.[3]);
          const fEntry = Array.isArray(meta.frameFiles) ? meta.frameFiles[idx] : null;
          if (!fEntry?.fileName) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy khung hình.' });
          targetName = path.basename(fEntry.fileName);
          outMime = 'image/jpeg';
        }
        const plainBuf = chatMediaVault.readMediaFile(targetName, meta._dir || null);
        if (!plainBuf) {
          return sendJson(res, 404, { ok: false, error: 'Không tìm thấy file media.' });
        }
        return serveChatAttachmentBuffer(req, res, plainBuf, outMime);
      }

      if (req.method === 'POST' && pathname === '/api/chat/stop') {
        try {
          const body = await readJsonBody(req).catch(() => ({}));
          const jobId = String(body?.jobId || '').trim();
          const conversationId = String(body?.conversationId || '').trim();
          if (jobId) {
            const job = swarm.cancelJob(jobId);
            return sendJson(res, 200, { ok: true, stoppedJobIds: [job.id] });
          }
          const stoppedJobIds = swarm.cancelActiveJobsInConversation(conversationId);
          return sendJson(res, 200, { ok: true, stoppedJobIds });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Không thể dừng tác vụ AI.' });
        }
      }

      if (req.method === 'GET' && pathname === '/api/chat/voice/capabilities') {
        const caps = await getVoiceCapabilities({ aiPool });
        return sendJson(res, 200, caps);
      }

      if (req.method === 'POST' && pathname === '/api/chat/voice/transcribe') {
        try {
          const contentType = String(req.headers['content-type'] || '').toLowerCase();
          let audioBuffer = null;
          let mimeType = contentType || 'audio/webm';
          let language = url.searchParams.get('lang') || req.headers['x-voice-lang'] || 'vi-VN';
          let prompt = url.searchParams.get('hint') || '';
          let hostNodeId = url.searchParams.get('hostNodeId') || '';
          let projectId = url.searchParams.get('projectId') || '';
          let mode = url.searchParams.get('mode') === 'preview' ? 'preview' : 'final';
          if (contentType.includes('application/json')) {
            const rawBuf = await readStreamLimited(req, 22 * 1024 * 1024);
            const body = JSON.parse(rawBuf.toString('utf8') || '{}');
            const b64 = String(body.audioBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
            audioBuffer = Buffer.from(b64, 'base64');
            if (body.mimeType) mimeType = body.mimeType;
            if (body.language) language = body.language;
            if (body.prompt) prompt = body.prompt;
            if (body.hostNodeId) hostNodeId = body.hostNodeId;
            if (body.projectId) projectId = body.projectId;
            if (body.mode === 'preview') mode = 'preview';
          } else {
            audioBuffer = await readStreamLimited(req, 16 * 1024 * 1024);
            if (url.searchParams.get('mime')) mimeType = url.searchParams.get('mime');
          }
          if (projectId && typeof swarm.getProjectVoiceContext === 'function') {
            const pctx = await swarm.getProjectVoiceContext({
              hostNodeId,
              projectId,
              fallbackHint: prompt
            }).catch(() => null);
            if (pctx?.whisperPrompt) {
              prompt = [pctx.whisperPrompt, prompt].filter(Boolean).join(' ').trim();
            }
          }
          const result = await transcribeAudio({ audioBuffer, mimeType, language, prompt, mode, aiPool });
          return sendJson(res, 200, result);
        } catch (err) {
          const status = err instanceof VoiceEngineError ? err.statusCode : Number(err?.statusCode) || 500;
          return sendJson(res, status, {
            ok: false,
            error: err?.message || 'Lỗi nhận diện giọng nói.',
            code: err?.code || 'VOICE_ERROR',
            ...(err?.details || {})
          });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/voice/tts') {
        try {
          const body = await readJsonBody(req);
          const out = await synthesizeSpeech({
            text: body?.text,
            language: body?.language || 'vi-VN',
            voice: body?.voice || '',
            rate: body?.rate ?? 1.0,
            aiPool
          });
          res.writeHead(200, {
            'Content-Type': out.contentType,
            'Content-Length': out.buffer.length,
            'Cache-Control': 'no-store',
            'X-TunLink-Voice-Provider': out.provider,
            'X-TunLink-Voice-Rate-Applied': out.rateApplied === false ? '0' : '1'
          });
          return res.end(out.buffer);
        } catch (err) {
          const status = err instanceof VoiceEngineError ? err.statusCode : Number(err?.statusCode) || 500;
          return sendJson(res, status, {
            ok: false,
            error: err?.message || 'Lỗi tổng hợp giọng nói.',
            code: err?.code || 'VOICE_TTS_ERROR',
            ...(err?.details || {})
          });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/voice/refine') {
        try {
          const body = await readJsonBody(req);
          const out = await swarm.refineVoiceTranscript({
            text: body?.text || '',
            altTranscript: body?.altTranscript || '',
            language: body?.language || 'vi-VN',
            leadAi: body?.leadAi || null,
            hostNodeId: body?.hostNodeId || '',
            projectId: body?.projectId || '',
            contextHint: body?.contextHint || '',
            timeoutMs: body?.timeoutMs ?? 24000
          });
          return sendJson(res, 200, out);
        } catch (err) {
          return sendJson(res, 500, {
            ok: false,
            error: err?.message || 'Lỗi biên tập văn bản giọng nói.'
          });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/review-file') {
        try {
          const body = await readJsonBody(req);
          const out = await swarm.hostGetFileDiff(
            body?.hostNodeId || '',
            body?.projectId || '',
            body?.path || '',
            { jobId: body?.jobId || '' }
          );
          return sendJson(res, out?.ok === false ? 404 : 200, out);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi tải diff tệp.' });
        }
      }

      if (pathname === '/api/chat/skills-rules' || pathname.startsWith('/api/chat/skills-rules/')) {
        try {
          if (req.method === 'GET' && pathname === '/api/chat/skills-rules') {
            const workspaceKey = url.searchParams.get('workspaceKey') || '';
            return sendJson(res, 200, localAiSkills.getPublicState({ workspaceKey }));
          }
          if (req.method === 'POST' && pathname === '/api/chat/skills-rules/skill') {
            const body = await readJsonBody(req);
            const item = localAiSkills.upsertSkill(body || {});
            return sendJson(res, 200, { ok: true, item, state: localAiSkills.getPublicState({ workspaceKey: body?.workspaceKey || '' }) });
          }
          if (req.method === 'POST' && pathname === '/api/chat/skills-rules/skill/toggle') {
            const body = await readJsonBody(req);
            const item = localAiSkills.toggleSkill(body?.id, body?.enabled);
            return sendJson(res, 200, { ok: true, item, state: localAiSkills.getPublicState({ workspaceKey: body?.workspaceKey || '' }) });
          }
          if (req.method === 'DELETE' && pathname.startsWith('/api/chat/skills-rules/skill/')) {
            const id = decodeURIComponent(pathname.slice('/api/chat/skills-rules/skill/'.length));
            const out = localAiSkills.deleteSkill(id);
            return sendJson(res, 200, { ...out, state: localAiSkills.getPublicState({ workspaceKey: url.searchParams.get('workspaceKey') || '' }) });
          }
          if (req.method === 'POST' && pathname === '/api/chat/skills-rules/rule') {
            const body = await readJsonBody(req);
            const item = localAiSkills.upsertRule(body || {});
            return sendJson(res, 200, { ok: true, item, state: localAiSkills.getPublicState({ workspaceKey: body?.workspaceKey || '' }) });
          }
          if (req.method === 'POST' && pathname === '/api/chat/skills-rules/rule/toggle') {
            const body = await readJsonBody(req);
            const item = localAiSkills.toggleRule(body?.id, body?.enabled);
            return sendJson(res, 200, { ok: true, item, state: localAiSkills.getPublicState({ workspaceKey: body?.workspaceKey || '' }) });
          }
          if (req.method === 'DELETE' && pathname.startsWith('/api/chat/skills-rules/rule/')) {
            const id = decodeURIComponent(pathname.slice('/api/chat/skills-rules/rule/'.length));
            const out = localAiSkills.deleteRule(id);
            return sendJson(res, 200, { ...out, state: localAiSkills.getPublicState({ workspaceKey: url.searchParams.get('workspaceKey') || '' }) });
          }
          if (req.method === 'POST' && pathname === '/api/chat/skills-rules/install-template') {
            const body = await readJsonBody(req);
            const item = localAiSkills.installTemplate(body?.kind, body?.templateId, {
              scope: body?.scope || 'global',
              projectKey: body?.projectKey || ''
            });
            return sendJson(res, 200, { ok: true, item, state: localAiSkills.getPublicState({ workspaceKey: body?.workspaceKey || '' }) });
          }
          if (req.method === 'POST' && pathname === '/api/chat/skills-rules/import-md') {
            const body = await readJsonBody(req);
            const item = localAiSkills.importMarkdown({
              kind: body?.kind || 'skill',
              filename: body?.filename || '',
              content: body?.content || '',
              scope: body?.scope || 'global',
              projectKey: body?.projectKey || ''
            });
            return sendJson(res, 200, { ok: true, item, state: localAiSkills.getPublicState({ workspaceKey: body?.workspaceKey || '' }) });
          }
          if (req.method === 'POST' && pathname === '/api/chat/skills-rules/profile') {
            const body = await readJsonBody(req);
            const wsKey = body?.workspaceKey || body?.projectKey || '';
            const profile = localAiSkills.upsertProjectProfile(wsKey, body || {});
            return sendJson(res, 200, { ok: true, profile, state: localAiSkills.getPublicState({ workspaceKey: wsKey }) });
          }
          if (req.method === 'GET' && pathname === '/api/chat/skills-rules/discover') {
            const query = url.searchParams.get('q') || url.searchParams.get('query') || '';
            const category = url.searchParams.get('category') || 'all';
            const includeGithub = url.searchParams.get('includeGithub') !== '0';
            const out = await localAiSkills.discoverSkills({ query, category, includeGithub });
            return sendJson(res, 200, out);
          }
          if (req.method === 'POST' && pathname === '/api/chat/skills-rules/install-remote') {
            const body = await readJsonBody(req);
            const wsKey = body?.workspaceKey || '';
            const out = await localAiSkills.installRemoteSkill(body || {});
            return sendJson(res, 200, { ...out, state: localAiSkills.getPublicState({ workspaceKey: wsKey }) });
          }
          if (req.method === 'POST' && pathname === '/api/chat/skills-rules/install-pack') {
            const body = await readJsonBody(req);
            const wsKey = body?.workspaceKey || '';
            const out = localAiSkills.installPack(body?.templateIds, {
              scope: body?.scope || 'global',
              projectKey: body?.projectKey || ''
            });
            return sendJson(res, 200, { ...out, state: localAiSkills.getPublicState({ workspaceKey: wsKey }) });
          }
          if (req.method === 'POST' && pathname === '/api/chat/skills-rules/check-updates') {
            const body = await readJsonBody(req).catch(() => ({}));
            const wsKey = body?.workspaceKey || url.searchParams.get('workspaceKey') || '';
            const out = await localAiSkills.checkSkillUpdates();
            return sendJson(res, 200, { ...out, state: localAiSkills.getPublicState({ workspaceKey: wsKey }) });
          }
          if (req.method === 'POST' && pathname === '/api/chat/skills-rules/update') {
            const body = await readJsonBody(req).catch(() => ({}));
            const wsKey = body?.workspaceKey || '';
            const out = body?.id
              ? await localAiSkills.updateSkill(body.id)
              : await localAiSkills.updateAllSkills();
            return sendJson(res, 200, { ...out, state: localAiSkills.getPublicState({ workspaceKey: wsKey }) });
          }
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi xử lý Skill & Rule.' });
        }
      }

      // === OBSIDIAN KNOWLEDGE VAULT & PROJECT-AWARE HARNESS ALLOCATION ===
      if (pathname.startsWith('/api/obsidian/') || pathname.startsWith('/api/harness/')) {
        const buildHarnessCatalog = async () => {
          const nodes = await getLinkedNodes().catch(() => []);
          const items = [];
          const seenKeys = new Set();
          const addProj = (node, p) => {
            if (!p || !p.id) return;
            const nodeId = node?.nodeId || config.nodeId;
            const wsKey = `${nodeId}:${p.id}`;
            if (seenKeys.has(wsKey)) return;
            seenKeys.add(wsKey);
            const isSelfNode = !node || node.isSelf || nodeId === config.nodeId;
            const projPath = p.path || '';
            const recommendation = isSelfNode && projPath
              ? detectProjectHarnessRecommendation(projPath)
              : null;
            const profile = localAiSkills.getProjectProfile(wsKey);
            items.push({
              workspaceKey: wsKey,
              hostNodeId: nodeId,
              nodeName: node?.nodeName || config.nodeName || nodeId,
              online: node ? Boolean(node.online) : true,
              isSelf: isSelfNode,
              projectId: p.id,
              projectName: p.name || p.id,
              projectPath: projPath,
              harness: localAiSkills.getEffectiveHarness(wsKey),
              profileUpdatedAt: profile.updatedAt || null,
              recommendation
            });
          };
          for (const p of config.projects || []) addProj(null, p);
          for (const n of nodes) {
            for (const p of n?.projects || []) addProj(n, p);
          }
          return items;
        };

        try {
          if (req.method === 'GET' && pathname === '/api/obsidian/status') {
            return sendJson(res, 200, obsidianVault.getStatus());
          }
          if (req.method === 'POST' && pathname === '/api/obsidian/config') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, obsidianVault.updateConfig(body || {}));
          }
          if (req.method === 'GET' && pathname === '/api/obsidian/notes') {
            const folder = url.searchParams.get('folder') || '';
            const q = url.searchParams.get('q') || '';
            const limit = Number(url.searchParams.get('limit') || 60);
            return sendJson(res, 200, { ok: true, notes: obsidianVault.listNotes({ folder, q, limit }) });
          }
          if (req.method === 'GET' && pathname === '/api/obsidian/note') {
            const relPath = url.searchParams.get('path') || '00-Dashboard/Home.md';
            return sendJson(res, 200, obsidianVault.getNote(relPath));
          }
          if (req.method === 'POST' && pathname === '/api/obsidian/note') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, obsidianVault.saveNote(body.relPath || body.path || '', body.content || ''));
          }
          if (req.method === 'POST' && pathname === '/api/obsidian/open') {
            const body = await readJsonBody(req).catch(() => ({}));
            return sendJson(res, 200, obsidianVault.openNoteInObsidian(body.relPath || '00-Dashboard/Home.md'));
          }
          if (req.method === 'POST' && pathname === '/api/obsidian/sync') {
            const projects = await buildHarnessCatalog();
            const harnesses = {};
            for (const item of projects) harnesses[item.workspaceKey] = item.harness;
            const skillState = localAiSkills.getPublicState();
            const out = obsidianVault.syncFromTunLink({
              projects,
              harnesses,
              jobs: swarm.getJobs(20),
              skills: skillState.skills || [],
              rules: skillState.rules || [],
              dailyTasks: dailyTasks?.getPublicState?.()?.tasks || [],
              issues: selfEvolve?.getPublicState?.()?.issues || []
            });
            return sendJson(res, 200, out);
          }

          if (req.method === 'GET' && pathname === '/api/harness/projects') {
            const projects = await buildHarnessCatalog();
            return sendJson(res, 200, {
              ok: true,
              globalHarness: localAiSkills.getEffectiveHarness('__global__'),
              projects
            });
          }
          if (req.method === 'POST' && pathname === '/api/harness/auto-allocate') {
            const body = await readJsonBody(req).catch(() => ({}));
            const catalog = await buildHarnessCatalog();
            const wsKey = String(body.workspaceKey || '').trim();
            const target = wsKey
              ? catalog.find((c) => c.workspaceKey === wsKey || c.projectId === wsKey)
              : (catalog.find((c) => c.isSelf) || catalog[0]);
            if (!target) {
              return sendJson(res, 404, { ok: false, error: 'Chưa có dự án nào để phân bổ Harness.' });
            }
            const resAlloc = localAiSkills.autoAllocateProjectHarness(target.workspaceKey, target.projectPath || ROOT_DIR, { force: body.force !== false });
            try {
              const projects = await buildHarnessCatalog();
              const harnesses = {};
              for (const item of projects) harnesses[item.workspaceKey] = item.harness;
              obsidianVault.syncFromTunLink({ projects, harnesses });
            } catch {}
            return sendJson(res, 200, { ok: true, project: target, ...resAlloc });
          }
          if (req.method === 'POST' && pathname === '/api/harness/save') {
            const body = await readJsonBody(req);
            const wsKey = String(body.workspaceKey || '').trim();
            if (!wsKey) return sendJson(res, 400, { ok: false, error: 'Thiếu workspaceKey dự án.' });
            const profile = localAiSkills.upsertProjectProfile(wsKey, { harness: body.harness || body });
            return sendJson(res, 200, {
              ok: true,
              workspaceKey: wsKey,
              harness: localAiSkills.getEffectiveHarness(wsKey),
              profile
            });
          }
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi xử lý Obsidian / Harness.' });
        }
      }

      if (req.method === 'GET' && pathname === '/api/chat/project-matrix') {
        try {
          const hostNodeId = url.searchParams.get('hostNodeId') || config.nodeId;
          const projectId = url.searchParams.get('projectId') || '';
          if (!projectId) {
            return sendJson(res, 400, { ok: false, error: 'Chưa chọn dự án để phân tích ma trận liên kết file.' });
          }
          const resolved = findLinkedTarget(hostNodeId, projectId);
          if (!resolved) {
            return sendJson(res, 404, { ok: false, error: 'Không tìm thấy máy chứa dự án.' });
          }
          if (resolved.isSelf) {
            const proj = (config.projects || []).find((p) => p.id === projectId || p.name === projectId);
            if (!proj) return sendJson(res, 404, { ok: false, error: `Không tìm thấy dự án "${projectId}".` });
            const out = analyzeProjectDependencyMatrix(proj.path);
            localAiSkills.updateCachedMatrixSummary(`${config.nodeId}:${proj.id}`, out.promptSummary || '');
            return sendJson(res, 200, {
              ok: true,
              hostNodeId: config.nodeId,
              hostNodeName: config.nodeName,
              projectId: proj.id,
              projectName: proj.name,
              ...out
            });
          }
          if (!resolved.node.online) {
            return sendJson(res, 503, { ok: false, error: 'Máy chứa dự án đang offline.' });
          }
          const remoteRes = await peerFetch(resolved, `/api/swarm/project-matrix?projectId=${encodeURIComponent(projectId)}`, {
            method: 'GET',
            timeoutMs: 25000
          });
          const data = await readJsonSafe(remoteRes);
          if (remoteRes.ok && data?.promptSummary) {
            localAiSkills.updateCachedMatrixSummary(`${resolved.node.nodeId}:${projectId}`, data.promptSummary);
          }
          return sendJson(res, remoteRes.status, data);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi phân tích ma trận dự án.' });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/clear') {
        const body = await readJsonOrPreRead(req, preReadBodyBuf).catch(() => ({}));
        swarm.clearChatHistory(body?.conversationId || '');
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && pathname === '/api/chat/context/clear') {
        const body = await readJsonOrPreRead(req, preReadBodyBuf).catch(() => ({}));
        const cleared = swarm.clearConversationContext(body?.conversationId || '');
        const nodes = await getLinkedNodes();
        const chatRoster = buildAiRoster(nodes);
        const syncedLeadAi = reconcileLeadAiWithRoster(chatRoster);
        const selfNode = nodes.find((n) => n.isSelf);
        const loadedCtx = Number(selfNode?.ollama?.loadedModels?.[0]?.contextLength) || 0;
        const contextUsage = swarm.getConversationContextUsage({
          conversationId: cleared.conversationId,
          leadAi: syncedLeadAi,
          roster: chatRoster,
          loadedContextLength: loadedCtx
        });
        return sendJson(res, 200, { ok: true, ...cleared, contextUsage });
      }

      if (req.method === 'POST' && pathname === '/api/chat/lead') {
        const body = await readJsonOrPreRead(req, preReadBodyBuf);
        config.leadAi = {
          nodeId: body.nodeId || config.nodeId,
          engine: body.engine || 'local-ai',
          model: body.model || ''
        };
        saveConfig(config);
        return sendJson(res, 200, { ok: true, leadAi: config.leadAi });
      }

      if (req.method === 'POST' && pathname === '/api/chat/context') {
        const body = await readJsonOrPreRead(req, preReadBodyBuf);
        if (body.ollamaNumCtx !== undefined) {
          const rawCtx = Number(body.ollamaNumCtx);
          if (!Number.isFinite(rawCtx) || rawCtx < 0 || rawCtx > 1048576) {
            return sendJson(res, 400, { error: 'Giá trị num_ctx phải là 0 (Auto) hoặc từ 1024 đến 1048576 (1M).' });
          }
          if (rawCtx > 0 && rawCtx < 1024) {
            return sendJson(res, 400, { error: 'Giá trị num_ctx tối thiểu là 1024 (hoặc 0 để Auto).' });
          }
          config.ollamaNumCtx = Math.round(rawCtx);
        }
        if (body.chatContextMessages !== undefined) {
          const rawTurns = Number(body.chatContextMessages);
          if (!Number.isFinite(rawTurns) || rawTurns < 2 || rawTurns > 60) {
            return sendJson(res, 400, { error: 'Số tin nhắn nhớ ngữ cảnh phải từ 2 đến 60.' });
          }
          config.chatContextMessages = Math.round(rawTurns);
        }
        saveConfig(config);
        let reloadResult = null;
        if (body.reloadModel && config.activeModel && config.ollamaNumCtx >= 1024) {
          reloadResult = await switchOllamaModel(config.ollamaUrl, {
            model: config.activeModel,
            preload: true,
            unloadOthers: false,
            numCtx: config.ollamaNumCtx
          }).catch((e) => ({ ok: false, error: e.message }));
        }
        const ollamaInfo = await getOllamaDetails(config.ollamaUrl).catch(() => null);
        return sendJson(res, 200, {
          ok: true,
          contextConfig: {
            ollamaNumCtx: Number(config.ollamaNumCtx) || 0,
            chatContextMessages: Number(config.chatContextMessages) || 16,
            loadedContextLength: Number(ollamaInfo?.loadedModels?.[0]?.contextLength) || 0
          },
          reloadResult
        });
      }

      if (req.method === 'POST' && pathname === '/api/chat/switch-model') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          let out;
          try {
            out = await switchOllamaModel(config.ollamaUrl, {
              model: body.model,
              preload: body.preload !== false,
              unloadOthers: body.unloadOthers !== false,
              numCtx: Number(body.numCtx ?? config.ollamaNumCtx) || 0,
              keepAlive: body.keepAlive ?? config.localAiConfig?.ollama?.keepAlive ?? ''
            });
          } catch (err) {
            const normalized = normalizeAiSwitchError(err, body.model);
            const status = Number(normalized.statusCode) || 500;
            return sendJson(res, status, {
              ok: false,
              error: normalized.message,
              code: normalized.code || 'MODEL_SWITCH_FAILED',
              model: String(body.model || '')
            });
          }
          clearModelLoadFailure(body.model);
          config.activeModel = body.model;
          config.defaultModel = body.model;
          if (body.syncLeadAi || config.leadAi?.nodeId === config.nodeId) {
            config.leadAi = { nodeId: config.nodeId, engine: 'local-ai', model: body.model };
          }
          saveConfig(config);
          invalidateSystemProfileCache();
          clearRecentActivityForNode(config.nodeId);
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, 200, { ...out, nodeId: config.nodeId, leadAi: config.leadAi });
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/switch-model', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 185000,
          body: JSON.stringify({ ...body, numCtx: Number(body.numCtx ?? config.ollamaNumCtx) || 0 })
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            activeModel: body.model,
            ollama: data.ollama
          });
          activityMatrix.clearNodeRecentActivity(resolved.node.nodeId);
          if (body.syncLeadAi || config.leadAi?.nodeId === resolved.node.nodeId) {
            config.leadAi = { nodeId: resolved.node.nodeId, engine: 'local-ai', model: body.model };
            saveConfig(config);
          }
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, { ...data, nodeId: resolved.node.nodeId, leadAi: config.leadAi });
      }

      if (req.method === 'POST' && pathname === '/api/chat/start-ollama') {
        const body = await readJsonBody(req).catch(() => ({}));
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
          const rt = await switchLocalAiRuntime({
            engine: 'ollama',
            ollamaUrl: config.ollamaUrl,
            strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
            basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
            magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
            strataConfig: config.localAiConfig?.strata || null,
            ollamaConfig: config.localAiConfig?.ollama || null,
            basaltConfig: config.localAiConfig?.basalt || null,
            magnitudeConfig: config.localAiConfig?.magnitude || null,
            gpuCount,
            sudoPassword: String(body.sudoPassword || '')
          }).catch((err) => ({ ok: false, error: err.message }));
          if (rt?.ok) {
            config.preferredLocalEngine = 'ollama';
            saveConfig(config);
            maybeSaveValidSudoPassword(body);
          }
          const out = rt?.ok
            ? { ok: true, message: rt.actions?.join(' • ') || 'Đã bật Ollama (:11434)!', ollama: rt.ollama, strata: rt.strata, basalt: rt.basalt, magnitude: rt.magnitude }
            : { ok: false, error: rt?.error || 'Không khởi động được Ollama (:11434).' };
          invalidateSystemProfileCache();
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, out.ok ? 200 : 400, out);
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/start-ollama', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 30000,
          body: JSON.stringify({
            ...(body.sudoPassword ? { sudoPassword: body.sudoPassword, saveSudoPassword: body.saveSudoPassword !== false } : {})
          })
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok && data.ok !== false) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            preferredLocalEngine: 'ollama',
            ollama: data.ollama,
            ...(data.strata ? { strata: data.strata } : {}),
            ...(data.basalt ? { basalt: data.basalt } : {}),
            ...(data.magnitude ? { magnitude: data.magnitude } : {})
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      // Daily Tasks & Automated Idle/Worker/External Workflow Scheduler APIs
      if (req.method === 'GET' && pathname === '/api/chat/daily-tasks') {
        return sendJson(res, 200, dailyTasks.getPublicState());
      }

      if (req.method === 'POST' && pathname === '/api/chat/daily-tasks/settings') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, dailyTasks: dailyTasks.updateSettings(body) });
      }

      if (req.method === 'POST' && pathname === '/api/chat/daily-tasks/save') {
        const body = await readJsonBody(req);
        try {
          const task = dailyTasks.saveTask(body);
          return sendJson(res, 200, { ok: true, task, dailyTasks: dailyTasks.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message || 'Không lưu được Daily Task.' });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/daily-tasks/toggle') {
        const body = await readJsonBody(req);
        try {
          const task = dailyTasks.toggleTask(body.id, body.enabled);
          return sendJson(res, 200, { ok: true, task, dailyTasks: dailyTasks.getPublicState() });
        } catch (err) {
          return sendJson(res, 404, { error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/daily-tasks/delete') {
        const body = await readJsonBody(req);
        try {
          const removed = dailyTasks.deleteTask(body.id);
          return sendJson(res, 200, { ok: true, removed, dailyTasks: dailyTasks.getPublicState() });
        } catch (err) {
          return sendJson(res, 404, { error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/daily-tasks/trash/restore') {
        const body = await readJsonBody(req);
        try {
          const task = dailyTasks.restoreTask(body.id);
          return sendJson(res, 200, { ok: true, task, dailyTasks: dailyTasks.getPublicState() });
        } catch (err) {
          return sendJson(res, 404, { error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/daily-tasks/trash/purge') {
        const body = await readJsonBody(req);
        const removedCount = dailyTasks.purgeTrashTask(body?.id || '');
        return sendJson(res, 200, { ok: true, removedCount, dailyTasks: dailyTasks.getPublicState() });
      }

      if (req.method === 'POST' && pathname === '/api/chat/daily-tasks/machines') {
        const body = await readJsonBody(req);
        try {
          const task = dailyTasks.setTaskMachines(body.id, body.targetNodeIds || []);
          return sendJson(res, 200, { ok: true, task, dailyTasks: dailyTasks.getPublicState() });
        } catch (err) {
          return sendJson(res, 404, { error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/daily-tasks/run') {
        const body = await readJsonBody(req);
        try {
          const result = await dailyTasks.runTaskNow(body.id, {
            triggerDetail: body.triggerDetail || 'Chạy thủ công từ Chat AI',
            activeNodeId: body.activeNodeId || ''
          });
          return sendJson(res, result.ok ? 200 : 500, { ...result, dailyTasks: dailyTasks.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/daily-tasks/event') {
        const body = await readJsonBody(req);
        const ev = dailyTasks.reportEvent({
          kind: body.kind || 'external_fix',
          source: body.source || (isLocalRequest(req) ? 'PC / Quản trị' : 'Remote / Bên ngoài'),
          title: body.title || '',
          detail: body.detail || '',
          nodeId: body.nodeId || ''
        });
        let tickResult = null;
        if (body.evaluateNow !== false) {
          tickResult = await dailyTasks.tick().catch(() => null);
        }
        return sendJson(res, 200, { ok: true, event: ev, tickResult, dailyTasks: dailyTasks.getPublicState() });
      }

      if (req.method === 'POST' && pathname === '/api/chat/daily-tasks/tick') {
        const tickResult = await dailyTasks.tick();
        return sendJson(res, 200, { ok: true, tickResult, dailyTasks: dailyTasks.getPublicState() });
      }

      if (req.method === 'GET' && pathname === '/api/chat/daily-tasks/logs') {
        const taskId = url.searchParams.get('taskId') || '';
        const date = url.searchParams.get('date') || '';
        const status = url.searchParams.get('status') || '';
        const q = url.searchParams.get('q') || '';
        const limit = Number(url.searchParams.get('limit') || 150);
        return sendJson(res, 200, dailyTasks.listLogs({ taskId, date, status, q, limit }));
      }

      if (req.method === 'POST' && pathname === '/api/chat/daily-tasks/logs/report') {
        const body = await readJsonBody(req);
        try {
          const log = dailyTasks.addManualLog(body);
          return sendJson(res, 200, {
            ok: true,
            log,
            logsState: dailyTasks.listLogs({ limit: 150 }),
            dailyTasks: dailyTasks.getPublicState()
          });
        } catch (err) {
          return sendJson(res, 400, { error: err.message || 'Không lưu được báo cáo Daily Task.' });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/daily-tasks/logs/clear') {
        const body = await readJsonBody(req);
        const removed = dailyTasks.clearLogs({
          taskId: body?.taskId || '',
          date: body?.date || ''
        });
        return sendJson(res, 200, {
          ok: true,
          removed,
          logsState: dailyTasks.listLogs({ limit: 150 }),
          dailyTasks: dailyTasks.getPublicState()
        });
      }

      if (req.method === 'DELETE' && pathname.startsWith('/api/chat/daily-tasks/logs/')) {
        const id = decodeURIComponent(pathname.slice('/api/chat/daily-tasks/logs/'.length));
        const deleted = dailyTasks.deleteLog(id);
        return sendJson(res, 200, {
          ok: true,
          deleted,
          logsState: dailyTasks.listLogs({ limit: 150 }),
          dailyTasks: dailyTasks.getPublicState()
        });
      }

      // Live AI Model Catalog (per App/CLI/API & Logged-in Account across all nodes)
      if (req.method === 'GET' && pathname === '/api/chat/model-catalog') {
        return sendJson(res, 200, modelCatalog.getPublicState());
      }

      if (req.method === 'POST' && pathname === '/api/chat/model-catalog/refresh') {
        const body = await readJsonBody(req).catch(() => ({}));
        const result = await modelCatalog.refreshAll({
          includePeers: body?.includePeers !== false,
          reason: body?.reason || 'manual-chat'
        });
        return sendJson(res, result.ok ? 200 : 500, result);
      }

      if (req.method === 'POST' && pathname === '/api/chat/bus') {
        const body = await readJsonBody(req);
        const content = String(body.content || '').trim();
        if (!content) return sendJson(res, 400, { error: 'Vui lòng nhập nội dung tin nhắn AI Bus.' });
        const msg = swarm.postBusMessage({
          from: body.from || (isLocalRequest(req) ? 'worker-local' : 'external-client'),
          to: body.to || 'all',
          channel: body.channel || 'worker',
          content
        });
        const tickResult = await dailyTasks.tick().catch(() => null);
        return sendJson(res, 200, { ok: true, message: msg, tickResult, dailyTasks: dailyTasks.getPublicState() });
      }

      // Antigravity-Style Project Workspace Browser (Local & Remote Computers + USB/External SSDs)
      if (req.method === 'GET' && pathname === '/api/chat/fs/list') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const dirPath = url.searchParams.get('path') || '';
        const refreshDrives = url.searchParams.get('refresh') === '1';
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy vi tính.' });
        try {
          if (resolved.isSelf) {
            return sendJson(res, 200, listDirectory(dirPath, { refreshDrives }));
          }
          if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích hiện đang offline.' });
          const qs = `path=${encodeURIComponent(dirPath)}${refreshDrives ? '&refresh=1' : ''}`;
          const remoteRes = await peerFetch(resolved, `/api/fs/list?${qs}`);
          return sendJson(res, remoteRes.status, await remoteRes.json());
        } catch (err) {
          return sendJson(res, 400, { error: err.message || 'Không đọc được thư mục trên máy này.' });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/fs/mkdir') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy vi tính.' });
        try {
          if (resolved.isSelf) return sendJson(res, 200, createExplorerDir(body.parentPath, body.name));
          if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích hiện đang offline.' });
          const remoteRes = await peerFetch(resolved, '/api/fs/mkdir', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ parentPath: body.parentPath, name: body.name })
          });
          return sendJson(res, remoteRes.status, await remoteRes.json());
        } catch (err) {
          return sendJson(res, 400, { error: err.message || 'Không tạo được thư mục mới.' });
        }
      }

      if (req.method === 'POST' && pathname === '/api/chat/projects/save') {
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        const projPath = String(body.path || '').trim();
        if (!name || !projPath) {
          return sendJson(res, 400, { error: 'Vui lòng nhập tên dự án và chọn thư mục dự án.' });
        }
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy vi tính chứa dự án.' });

        if (resolved.isSelf) {
          const absPath = path.resolve(projPath);
          if (!fs.existsSync(absPath)) {
            if (body.createIfMissing) {
              fs.mkdirSync(absPath, { recursive: true });
            } else {
              return sendJson(res, 400, { error: `Thư mục không tồn tại trên máy này: ${absPath}` });
            }
          }
          if (!fs.statSync(absPath).isDirectory()) {
            return sendJson(res, 400, { error: `Đường dẫn không phải thư mục: ${absPath}` });
          }
          const id = body.id || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `proj-${Date.now()}`;
          const item = { id, name, path: absPath, description: String(body.description || '').trim() };
          if (!Array.isArray(config.projects)) config.projects = [];
          const existingIdx = config.projects.findIndex((p) => p.id === id);
          if (existingIdx >= 0) config.projects[existingIdx] = item;
          else config.projects.push(item);
          saveConfig(config);
          try {
            localAiSkills.autoAllocateProjectHarness(`${config.nodeId}:${id}`, absPath, { force: false });
          } catch {}
          return sendJson(res, 200, { ok: true, hostNodeId: config.nodeId, project: item, projects: config.projects });
        }

        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích hiện đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/projects/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: body.id,
            name,
            path: projPath,
            description: body.description || '',
            createIfMissing: Boolean(body.createIfMissing)
          })
        });
        const data = await remoteRes.json();
        if (remoteRes.ok) await discovery.pollTrustedPeers().catch(() => {});
        return sendJson(res, remoteRes.status, { ...data, hostNodeId: resolved.node.nodeId });
      }

      if (req.method === 'POST' && pathname === '/api/chat/projects/delete') {
        const body = await readJsonBody(req);
        const projectId = String(body.projectId || '').trim();
        if (!projectId) return sendJson(res, 400, { error: 'Thiếu mã dự án cần xóa.' });
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy vi tính.' });

        if (resolved.isSelf) {
          config.projects = (config.projects || []).filter((p) => p.id !== projectId);
          saveConfig(config);
          return sendJson(res, 200, { ok: true, projects: config.projects });
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích hiện đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/projects/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId })
        });
        const data = await remoteRes.json();
        if (remoteRes.ok) await discovery.pollTrustedPeers().catch(() => {});
        return sendJson(res, remoteRes.status, data);
      }

      // Strictly Local-Only AI Auto-Configurator (Settings, OS 24/24 Always-On & Cloudflare Tunnel)
      if (
        pathname === '/api/chat/local-autoconfig/status' ||
        pathname === '/api/chat/local-autoconfig/plan' ||
        pathname === '/api/chat/local-autoconfig/apply'
      ) {
        if (!isLocalRequest(req)) {
          return sendJson(res, 403, {
            error: 'Tính năng Tự động Cài đặt TunLink chỉ khả dụng trực tiếp trên máy cục bộ (localhost) để đảm bảo an toàn hệ thống.'
          });
        }

        const getLocalAutoConfigDeps = () => ({
          config,
          saveConfig,
          tunnel,
          discovery,
          updater,
          autoPush,
          watchdog,
          dailyTasks,
          swarmAlliance,
          desktopTunnelClient,
          startLocalOllama,
          switchOllamaModel,
          invalidateSystemProfileCache,
          installMachineSoftware,
          executeMachineSettingAction,
          setupCloudflareNamedDomain,
          clearCloudflaredCache,
          getAppVersion: () => APP_VERSION
        });

        const buildLocalAiPlannerFn = async () => {
          try {
            const nodes = await getLinkedNodes();
            const roster = buildAiRoster(nodes);
            const chosen = swarm.pickDefaultLeadAi(roster, config.leadAi);
            if (!chosen) return null;
            return async ({ systemPrompt, prompt }) =>
              swarm.callNodeAi({
                targetNodeId: chosen.nodeId,
                engine: chosen.engine,
                model: chosen.model,
                messages: [{ role: 'system', content: systemPrompt }],
                prompt
              });
          } catch {
            return null;
          }
        };

        if (req.method === 'GET' && pathname === '/api/chat/local-autoconfig/status') {
          const snapshot = await collectLocalAutoConfigSnapshot(getLocalAutoConfigDeps());
          return sendJson(res, 200, {
            ok: true,
            isLocal: true,
            presets: LOCAL_AUTOCONFIG_PRESETS,
            snapshot
          });
        }

        if (req.method === 'POST' && pathname === '/api/chat/local-autoconfig/plan') {
          const body = await readJsonBody(req).catch(() => ({}));
          const preset = body.presetId
            ? LOCAL_AUTOCONFIG_PRESETS.find((p) => p.id === body.presetId)
            : null;
          const idea = String(body.idea || preset?.idea || '').trim();
          const deps = getLocalAutoConfigDeps();
          const snapshot = await collectLocalAutoConfigSnapshot(deps);
          const aiCallFn = body.useAi === false ? null : await buildLocalAiPlannerFn();
          const plan = await generateLocalAutoConfigPlan({
            idea,
            snapshot,
            aiCallFn,
            overrides: {
              customDomain: body.customDomain || '',
              cfTunnelToken: body.cfTunnelToken || ''
            },
            useAi: body.useAi !== false
          });
          return sendJson(res, 200, { ok: true, plan, snapshot });
        }

        if (req.method === 'POST' && pathname === '/api/chat/local-autoconfig/apply') {
          const body = await readJsonBody(req).catch(() => ({}));
          const deps = getLocalAutoConfigDeps();
          const { sanitizedIdea, secrets } = redactSecretsForPlanning(body.idea || '', {
            cfTunnelToken: body.cfTunnelToken || ''
          });

          let stepsToRun = Array.isArray(body.steps) ? body.steps : null;
          if (!stepsToRun || stepsToRun.length === 0) {
            const snapshot = await collectLocalAutoConfigSnapshot(deps);
            const aiCallFn = body.useAi === false ? null : await buildLocalAiPlannerFn();
            const generated = await generateLocalAutoConfigPlan({
              idea: body.idea || '',
              snapshot,
              aiCallFn,
              overrides: {
                customDomain: body.customDomain || '',
                cfTunnelToken: secrets.cfTunnelToken || body.cfTunnelToken || ''
              },
              useAi: body.useAi !== false
            });
            stepsToRun = generated.steps;
          }

          const result = await applyLocalAutoConfigPlan({
            steps: stepsToRun,
            deps,
            secrets,
            sudoPassword: body.sudoPassword || ''
          });

          if (body.postToChat !== false) {
            try {
              const targetConv = swarm.resolveOrCreateConversation({
                conversationId: String(body.conversationId || '').trim()
              });
              const convId = targetConv.id;
              if (sanitizedIdea) {
                swarm.appendChat({
                  conversationId: convId,
                  role: 'user',
                  sender: 'Bạn (Tự cài đặt Local)',
                  text: `🛠️ Tự cài đặt TunLink theo ý tưởng: ${sanitizedIdea}`
                });
              }
              swarm.appendChat({
                conversationId: convId,
                role: 'assistant',
                sender: `🛠️ TunLink Auto-Config (${config.nodeName})`,
                text: result.chatSummaryMarkdown,
                meta: {
                  status: result.ok ? 'done' : 'warning',
                  livePublicUrl: result.livePublicUrl || ''
                }
              });
            } catch {}
          }

          return sendJson(res, 200, { ok: result.ok, ...result });
        }
      }
    }

    // =========================================================
    // 1.9 OAUTH2 CALLBACKS (Google Drive/Gmail & Microsoft OneDrive)
    //     Protected strictly by single-use cryptographic state + PKCE
    // =========================================================
    if (req.method === 'GET' && (pathname === '/api/cloud/oauth/google/callback' || pathname === '/api/cloud/oauth/onedrive/callback')) {
      const provider = pathname.includes('/google/') ? 'google' : 'onedrive';
      const code = url.searchParams.get('code') || '';
      const state = url.searchParams.get('state') || '';
      const oauthErr = url.searchParams.get('error_description') || url.searchParams.get('error') || '';
      try {
        const result = await cloudHub.handleOAuthCallback(provider, { code, state, error: oauthErr });
        const safeEmail = String(result.email || result.drive?.name || provider).replace(/[<>&"]/g, '');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"/><title>TunLink Cloud Connected</title></head><body style="background:#0b0f19;color:#e5e7eb;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;"><div style="max-width:440px;padding:28px;border-radius:16px;background:#111827;border:1px solid #1f2937;text-align:center;"><h2 style="color:#4ade80;margin:0 0 10px;">✅ Kết nối Cloud thành công!</h2><p style="margin:0 0 16px;color:#cbd5e1;">Đã liên kết <strong>${safeEmail}</strong> vào TunLink Cloud Hub.</p><p style="font-size:13px;color:#94a3b8;">Cửa sổ này sẽ tự đóng sau 2 giây...</p><script>try{if(window.opener){window.opener.postMessage({type:'tunlink-cloud-connected',provider:'${provider}'},'*');}}catch{}setTimeout(()=>{window.close();location.href='/';},1800);</script></div></body></html>`);
      } catch (err) {
        const safeMsg = String(err.message || 'OAuth lỗi').replace(/[<>&"]/g, '');
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"/><title>TunLink OAuth Error</title></head><body style="background:#0b0f19;color:#e5e7eb;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;"><div style="max-width:480px;padding:28px;border-radius:16px;background:#111827;border:1px solid #7f1d1d;text-align:center;"><h2 style="color:#f87171;margin:0 0 10px;">❌ Kết nối Cloud chưa thành công</h2><p style="margin:0 0 18px;color:#fecaca;">${safeMsg}</p><a href="/" style="display:inline-block;padding:10px 18px;border-radius:10px;background:#2563eb;color:#fff;text-decoration:none;">Quay về TunLink</a></div></body></html>`);
      }
    }

    // =========================================================
    // 1.95 SCOPED LOCAL AI NAS SANDBOX ENDPOINTS (/api/nas-ai/*)
    //      Authenticated strictly by per-AI cryptographic bearer token (tlnas_...)
    // =========================================================
    if (pathname.startsWith('/api/nas-ai/')) {
      const authHdr = String(req.headers.authorization || '').trim();
      const bearer = /^Bearer\s+(.+)$/i.test(authHdr) ? authHdr.replace(/^Bearer\s+/i, '').trim() : '';
      const nasToken = String(req.headers['x-tunlink-nas-token'] || bearer || '').trim();
      const spaceCtx = cloudHub.resolveSpaceByToken(nasToken);
      if (!spaceCtx) {
        return sendJson(res, 401, { ok: false, code: 'NAS_UNAUTHORIZED', error: 'Thiếu hoặc sai Token kho NAS của Local AI.' });
      }
      try {
        if (req.method === 'GET' && pathname === '/api/nas-ai/info') {
          return sendJson(res, 200, await cloudHub.executeScopedAiNasOp(spaceCtx, 'info'));
        }
        if (req.method === 'GET' && pathname === '/api/nas-ai/browse') {
          const area = url.searchParams.get('area') || 'private';
          const folder = url.searchParams.get('path') || '';
          return sendJson(res, 200, await cloudHub.executeScopedAiNasOp(spaceCtx, 'browse', { area, path: folder }));
        }
        if (req.method === 'POST' && pathname === '/api/nas-ai/read') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await cloudHub.executeScopedAiNasOp(spaceCtx, 'read', body));
        }
        if (req.method === 'POST' && pathname === '/api/nas-ai/write') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await cloudHub.executeScopedAiNasOp(spaceCtx, 'write', body));
        }
        if (req.method === 'POST' && pathname === '/api/nas-ai/append') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await cloudHub.executeScopedAiNasOp(spaceCtx, 'append', body));
        }
        if (req.method === 'POST' && pathname === '/api/nas-ai/mkdir') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await cloudHub.executeScopedAiNasOp(spaceCtx, 'mkdir', body));
        }
        if (req.method === 'POST' && pathname === '/api/nas-ai/delete') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await cloudHub.executeScopedAiNasOp(spaceCtx, 'delete', body));
        }
        return sendJson(res, 404, { ok: false, error: 'NAS AI endpoint không tồn tại.' });
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'NAS_ERROR', error: err.message });
      }
    }

    // =========================================================
    // 1C. IMAGE GENERATION & ANDROID GEMINI WORKER (Web + Chat PWA)
    // =========================================================
    if (
      pathname === '/api/ai-pool/images' ||
      pathname.startsWith('/api/ai-pool/images/') ||
      pathname === '/api/ai-pool/generate-image' ||
      pathname === '/api/android/gemini-worker/status' ||
      pathname === '/api/android/gemini-worker/run'
    ) {
      if (!isMobileOrLocalAuthorized(req) && !isSwarmPeerAuthorized(req)) {
        return sendJson(res, 401, { ok: false, error: 'Vui lòng đăng nhập để sử dụng Tạo ảnh AI / Android Gemini Worker.' });
      }

      if (req.method === 'GET' && pathname === '/api/ai-pool/images') {
        return sendJson(res, 200, { ok: true, images: aiPool.listGeneratedImages(24) });
      }

      if (req.method === 'GET' && pathname.startsWith('/api/ai-pool/images/')) {
        const rawName = decodeURIComponent(pathname.slice('/api/ai-pool/images/'.length));
        if (!/^[a-zA-Z0-9._-]+\.(png|jpg|jpeg|webp)$/i.test(rawName)) {
          return sendJson(res, 400, { ok: false, error: 'Tên file ảnh không hợp lệ.' });
        }
        const resolvedImg = path.resolve(GENERATED_IMAGES_DIR, rawName);
        if (!resolvedImg.startsWith(path.resolve(GENERATED_IMAGES_DIR) + path.sep) || !fs.existsSync(resolvedImg)) {
          const hostProxy = String(req.headers['x-tunlink-chat-proxy'] || '') !== '1' ? getSwarmHostProxyTarget() : null;
          if (hostProxy?.target) {
            try {
              const r = await peerFetch(hostProxy.target, pathname, { method: 'GET', headers: { 'x-tunlink-chat-proxy': '1' }, timeoutMs: 20000 });
              if (r.ok) {
                const buf = Buffer.from(await r.arrayBuffer());
                res.writeHead(200, {
                  'Content-Type': r.headers?.get?.('content-type') || 'image/png',
                  'Content-Length': buf.length,
                  'Cache-Control': 'private, max-age=86400'
                });
                return res.end(buf);
              }
            } catch {}
          }
          return sendJson(res, 404, { ok: false, error: 'Không tìm thấy ảnh.' });
        }
        const ext = path.extname(rawName).toLowerCase();
        const ctype = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : (ext === '.webp' ? 'image/webp' : 'image/png');
        res.writeHead(200, {
          'Content-Type': ctype,
          'Cache-Control': 'private, max-age=86400'
        });
        return fs.createReadStream(resolvedImg).pipe(res);
      }

      if (req.method === 'POST' && pathname === '/api/ai-pool/generate-image') {
        const body = await readJsonBody(req).catch(() => ({}));
        const flowId = matrix.beginFlow({
          fromNodeId: config.nodeId,
          fromNodeName: config.nodeName,
          toNodeId: '__external_api__',
          toNodeName: 'Gemini / Imagen Image Gen',
          actionType: 'image-gen',
          actionLabel: 'Tạo ảnh AI',
          engine: 'image-gen',
          model: body.model || body.channel || 'auto',
          detail: String(body.prompt || '').slice(0, 90)
        });
        try {
          const out = await callMeshGenerateImage({
            prompt: body.prompt || '',
            model: body.model || '',
            aspectRatio: body.aspectRatio || '1:1',
            size: body.size || '1024x1024',
            providerId: body.providerId || '',
            preferredProvider: body.preferredProvider || '',
            channel: body.channel || 'auto',
            workerNodeId: body.workerNodeId || config.nodeId
          });
          matrix.endFlow(flowId, { status: 'done', model: out.model || out.channelName || 'image-gen' });
          return sendJson(res, 200, { ...out, aiPool: aiPool.getPublicState() });
        } catch (err) {
          matrix.endFlow(flowId, { status: 'error', detail: err.message });
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }

      if (req.method === 'GET' && pathname === '/api/android/gemini-worker/status') {
        try {
          const out = await probeAndroidGeminiStatus({
            getLinkedNodes: () => getLinkedNodes(),
            findLinkedTarget: (nid, hint) => resolveTarget(nid, hint),
            peerFetch
          });
          return sendJson(res, 200, out);
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/android/gemini-worker/run') {
        const body = await readJsonBody(req).catch(() => ({}));
        const targetHint = body.nodeId || 'Android';
        const flowId = matrix.beginFlow({
          fromNodeId: config.nodeId,
          fromNodeName: config.nodeName,
          toNodeId: targetHint,
          toNodeName: targetHint,
          actionType: 'android-gemini',
          actionLabel: 'Android Gemini Worker',
          engine: 'android-gemini',
          model: 'Gemini Android',
          detail: String(body.prompt || '').slice(0, 90)
        });
        try {
          const out = await runAndroidGeminiWorker({
            prompt: body.prompt || '',
            nodeId: body.nodeId || '',
            mode: body.mode || 'text',
            newChat: Boolean(body.newChat),
            timeoutMs: Number(body.timeoutMs) || 45000,
            getLinkedNodes: () => getLinkedNodes(),
            findLinkedTarget: (nid, hint) => resolveTarget(nid, hint),
            peerFetch,
            saveImageFn: saveGeneratedImageBuffer
          });
          matrix.endFlow(flowId, {
            status: 'done',
            toNodeId: out.nodeId,
            toNodeName: out.nodeName,
            model: out.packageName || 'Gemini Android'
          });
          return sendJson(res, 200, out);
        } catch (err) {
          matrix.endFlow(flowId, { status: 'error', detail: err.message });
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }
    }

    // =========================================================
    // 2. AUTHENTICATED WEB PORTAL & ORCHESTRATOR ENDPOINTS
    //    (Localhost OR Password-Authenticated Trusted Device Browser/Phone!)
    // =========================================================
    const webPortalRoutes = new Set([
      '/api/mesh/nodes',
      '/api/mesh/dispatch',
      '/api/mesh/files/upload',
      '/api/mesh/files/send-path',
      '/api/mesh/files/pull',
      '/api/mesh/files/list',
      '/api/pair/regenerate',
      '/api/pair/initiate',
      '/api/pair/approve',
      '/api/pair/reject',
      '/api/pair/cancel',
      '/api/pair/remove',
      '/api/pair/block',
      '/api/pair/unblock',
      '/api/pair/invite-create',
      '/api/pair/invites',
      '/api/pair/invite-revoke',
      '/api/swarm/browser-join',
      '/api/swarm/browser-heartbeat',
      '/api/swarm/transfer-host',
      '/api/mesh/mobile/devices',
      '/api/mesh/mobile/tools',
      '/api/mesh/mobile/state',
      '/api/mesh/mobile/screenshot',
      '/api/mesh/mobile/act',
      '/api/mesh/mobile/apps',
      '/api/mesh/mobile/notifications',
      '/api/mesh/mobile/shell',
      '/api/mesh/mobile/logcat',
      '/api/mesh/mobile/install-apk',
      '/api/mesh/mobile/uninstall-app',
      '/api/mesh/mobile/open-app',
      '/api/mesh/mobile/upload',
      '/api/mesh/mobile/run',
      '/api/mesh/mobile/mcp',
      '/api/config',
      '/api/projects',
      '/api/peers/probe',
      '/api/peers/update-remote',
      '/api/peers/update-mac',
      '/api/update/check',
      '/api/update/broadcast',
      '/api/update/versions',
      '/api/update/rollback',
      '/api/update/stage-cache',
      '/api/update/sync-installers',
      '/api/system/incidents',
      '/api/system/incidents/dismiss',
      '/api/autopush/now',
      '/api/autopush/status',
      '/api/ai-pool',
      '/api/ai-pool/providers',
      '/api/ai-pool/providers/bulk',
      '/api/ai-pool/providers/sync-devices',
      '/api/ai-pool/web-channels',
      '/api/ai-pool/accounts',
      '/api/ai-pool/rotation',
      '/api/ai-pool/reorder',
      '/api/ai-pool/reset-cooldown',
      '/api/ai-pool/worker-policy',
      '/api/ai-pool/worker-assignments',
      '/api/ai-pool/worker-rotate',
      '/api/ai-pool/cli-models',
      '/api/ai-pool/quota-graph',
      '/api/ai-pool/quota-graph/probe',
      '/api/ext-api/state',
      '/api/ext-api/cluster',
      '/api/ext-api/settings',
      '/api/ext-api/keys',
      '/api/ext-api/snippets',
      '/api/ext-api/sync-key',
      '/api/watchdog/status',
      '/api/watchdog/settings',
      '/api/watchdog/scan',
      '/api/watchdog/apps',
      '/api/watchdog/heal-node',
      '/api/matrix',
      '/api/matrix/clear',
      '/api/worklog',
      '/api/worklog/report',
      '/api/worklog/clear',
      '/api/worklog/audit',
      '/api/worklog/audit/scan',
      '/api/worklog/audit/verify',
      '/api/worklog/audit/retest',
      '/api/worklog/audit/dispatch',
      '/api/feedback',
      '/api/feedback/export',
      '/api/feedback/comment',
      '/api/feedback/status',
      '/api/feedback/vote',
      '/api/feedback/ai-analyze',
      '/api/auth-assist',
      '/api/browser-agent',
      '/api/desktop-agent',
      '/api/cli-autopilot',
      '/api/ai-control/auto-model-switch',
      '/api/ai-pool/probe-all-channels',
      '/api/storage/stats',
      '/api/storage/cleanup',
      '/api/storage/retention',
      '/api/storage/media-config',
      '/api/storage/media-cleanup',
      '/api/ui/sidebar',
      '/api/remote/config',
      '/api/remote/quick-tunnel',
      '/api/remote/test',
      '/api/mesh/wol',
      '/api/mesh/telemetry',
      '/api/mesh/processes',
      '/api/mesh/control',
      '/api/mesh/machine/software',
      '/api/mesh/machine/software/install',
      '/api/mesh/machine/software/check-updates',
      '/api/mesh/machine/software/update',
      '/api/mesh/machine/autologin',
      '/api/mesh/machine/credentials',
      '/api/mesh/machine/settings',
      '/api/mesh/gpu/fan',
      '/api/gpu/fan',
      '/api/mesh/vms/overview',
      '/api/mesh/vms/install-engine',
      '/api/mesh/vms/create',
      '/api/mesh/vms/action',
      '/api/mesh/vms/exec',
      '/api/mesh/remote/screen',
      '/api/mesh/remote/input',
      '/api/mesh/remote/rdp',
      '/api/mesh/remote/rdp-file',
      '/api/mesh/remote/rustdesk',
      '/api/mesh/remote/crossdesk',
      '/api/integrations/rdp-creds',
      '/api/integrations/rustdesk',
      '/api/integrations/crossdesk',
      '/api/integrations/tailscale',
      '/api/mesh/sync',
      '/api/mesh/fs/list',
      '/api/mesh/fs/read',
      '/api/mesh/fs/write',
      '/api/mesh/fs/mkdir',
      '/api/mesh/fs/rename',
      '/api/mesh/fs/delete',
      '/api/mesh/fs/download',
      '/api/mesh/fs/upload',
      '/api/mesh/terminal/exec',
      '/api/mesh/bridge/note',
      '/api/mesh/bridge/clipboard-sync',
      '/api/chat/pin',
      '/api/ai-control/switch-model',
      '/api/ai-control/unload-model',
      '/api/ai-control/emergency-stop',
      '/api/ai-control/pull-model',
      '/api/ai-control/start-ollama',
      '/api/ai-control/start-strata',
      '/api/ai-control/stop-strata',
      '/api/ai-control/start-basalt',
      '/api/ai-control/stop-basalt',
      '/api/ai-control/start-magnitude',
      '/api/ai-control/stop-magnitude',
      '/api/ai-control/set-strata-idle',
      '/api/ai-control/set-local-engine',
      '/api/ai-control/toggle-engine',
      '/api/ai-control/local-ai-config',
      '/api/ai-control/set-role',
      '/api/ai-bus/roster',
      '/api/ai-bus/ask',
      '/api/ai-bus/swarm',
      '/api/ai-bus/jobs',
      '/api/ai-bus/messages',
      '/api/slots',
      '/api/slots/assign',
      '/api/node/settings-snapshot',
      '/api/swarm/join-approve',
      '/api/swarm/join-reject',
      '/api/swarm/join-cancel',
      '/api/swarm/memberships',
      '/api/swarm/memberships/active',
      '/api/swarm/memberships/leave',
      '/api/swarm/memberships/rename',
      '/api/workflows/overview',
      '/api/workflows/profile/save',
      '/api/workflows/profile/reset',
      '/api/workflows/profile/apply-preset',
      '/api/workflows/job/control',
      '/api/machine/readiness',
      '/api/control-acl',
      '/api/control-acl/pin',
      '/api/control-acl/grant',
      '/api/control-acl/revoke',
      '/api/mesh/control-acl/unlock',
      '/api/mesh/control-acl/relinquish'
    ]);

    if (
      webPortalRoutes.has(pathname) ||
      pathname === '/api/customizations' ||
      pathname.startsWith('/api/customizations/') ||
      pathname === '/api/guide' ||
      pathname.startsWith('/api/guide/') ||
      pathname.startsWith('/api/projects/') ||
      pathname.startsWith('/api/files/download/') ||
      pathname.startsWith('/api/mesh/bridge/note/') ||
      pathname.startsWith('/api/ai-pool/providers/') ||
      pathname.startsWith('/api/ai-pool/web-channels/') ||
      pathname.startsWith('/api/ai-pool/accounts/') ||
      pathname.startsWith('/api/auth-assist/') ||
      pathname.startsWith('/api/browser-agent/') ||
      pathname.startsWith('/api/desktop-agent/') ||
      pathname.startsWith('/api/cli-autopilot/') ||
      pathname.startsWith('/api/mesh/freellmapi/') ||
      pathname.startsWith('/api/freellmapi/') ||
      pathname.startsWith('/api/ext-api/') ||
      pathname.startsWith('/api/cloud/') ||
      pathname.startsWith('/api/ecosystem/') ||
      pathname.startsWith('/api/chat-bridge/') ||
      pathname.startsWith('/api/evolve/') ||
      pathname.startsWith('/api/learning/') ||
      pathname.startsWith('/api/bandit/') ||
      pathname.startsWith('/api/memory/') ||
      pathname.startsWith('/api/skills/') ||
      pathname.startsWith('/api/dataset/') ||
      pathname.startsWith('/api/lora/') ||
      pathname.startsWith('/api/watchdog/') ||
      pathname.startsWith('/api/worklog/') ||
      pathname.startsWith('/api/model-lab/') ||
      pathname.startsWith('/api/alliance/') ||
      pathname.startsWith('/api/pouw/') ||
      pathname === '/api/tools/status' ||
      pathname.startsWith('/api/tools/') ||
      pathname === '/api/mcp' ||
      pathname.startsWith('/api/mcp/') ||
      pathname.startsWith('/api/studio/') ||
      pathname.startsWith('/api/feedback/') ||
      pathname.startsWith('/api/help/') ||
      (req.method === 'DELETE' && pathname.startsWith('/api/files/'))
    ) {
      const isLocalCompanionRoute = isLocalRequest(req) && pathname.startsWith('/api/studio/companions/');
      // Gán vào biến cấp hàm (đã khai báo ở đầu handleRequest) thay vì khai báo `const` mới,
      // để mọi nhánh route đọc được đúng ngữ cảnh xác thực mà không gây ReferenceError.
      webCtx = isLocalCompanionRoute
        ? { ok: true, isLocal: true, authMethod: 'localhost-companion', controlDenied: false }
        : getWebAuthContext(req, pathname);
      if (!webCtx.ok) {
        if (webCtx.controlDenied) {
          return sendJson(res, 403, {
            ok: false,
            code: 'CONTROL_PERMISSION_REQUIRED',
            targetNodeId: config.nodeId,
            targetNodeName: config.nodeName,
            error: `Máy "${config.nodeName}" chưa cấp quyền điều khiển cho máy này. Hãy bấm "Xin cấp quyền truy cập" và nhập Mã PIN điều khiển của máy đó.`
          });
        }
        return sendJson(res, 401, {
          error: 'Vui lòng đăng nhập mật khẩu để truy cập TunLink.',
          code: 'AUTH_REQUIRED'
        });
      }

      // Slot assignment management (/1, /2, /3...)
      if (req.method === 'GET' && pathname === '/api/slots') {
        const { slotToNode, nodeToSlot } = syncNodeSlots(config, saveConfig);
        return sendJson(res, 200, { slotToNode, nodeToSlot, basePublicUrl: tunnel.getActivePublicUrl() });
      }

      if (req.method === 'POST' && pathname === '/api/slots/assign') {
        const body = await readJsonBody(req);
        config.slotAuthority = true;
        config.nodeSlotsUpdatedAt = Date.now();
        const result = assignNodeSlot(config, saveConfig, { slot: body.slot, nodeId: body.nodeId });
        discovery.broadcastOnce();
        return sendJson(res, 200, { ok: true, ...result });
      }

      // 1-Click AI Video & Media Tool Installer (status + SSE streaming install)
      if (req.method === 'GET' && pathname === '/api/tools/status') {
        const force = url.searchParams.get('refresh') === '1' || url.searchParams.get('force') === '1';
        return sendJson(res, 200, await getToolsStatus({ force }));
      }
      const toolInstallMatch = pathname.match(/^\/api\/tools\/install\/([a-z0-9_-]+)$/i);
      if (req.method === 'POST' && toolInstallMatch) {
        const toolId = String(toolInstallMatch[1] || '').toLowerCase();
        const manifest = loadToolsManifest();
        const exists = manifest.tools.some((t) => t.id.toLowerCase() === toolId);
        if (!exists) {
          return sendJson(res, 404, { ok: false, error: `Không tìm thấy công cụ "${toolId}" trong tools_manifest.json.` });
        }
        if (isToolInstalling(toolId)) {
          return sendJson(res, 409, { ok: false, error: `Công cụ "${toolId}" đang trong quá trình cài đặt.` });
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no'
        });

        let closed = false;
        const sendSse = (eventName, payload) => {
          if (closed || res.writableEnded) return;
          try {
            res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
          } catch {
            closed = true;
          }
        };
        const pingTimer = setInterval(() => {
          if (closed || res.writableEnded) return;
          try {
            res.write(': keepalive\n\n');
          } catch {
            closed = true;
          }
        }, 15000);

        req.on('close', () => {
          closed = true;
          clearInterval(pingTimer);
        });

        const run = streamToolInstall(toolId, {
          onEvent: (evt) => sendSse(evt.type || 'log', evt)
        });
        if (!run.ok) {
          clearInterval(pingTimer);
          sendSse('error', { type: 'error', toolId, message: run.error || 'Không thể bắt đầu cài đặt.' });
          if (!closed && !res.writableEnded) res.end();
          return;
        }
        await run.promise;
        clearInterval(pingTimer);
        if (!closed && !res.writableEnded) {
          res.end();
        }
        return;
      }

      // Per-machine settings snapshot (used directly or via /<slot>/api/node/settings-snapshot so /2 edits Machine #2!)
      if (req.method === 'GET' && pathname === '/api/node/settings-snapshot') {
        const [localRustDesk, localCrossDesk, localTailscale] = await Promise.all([
          detectRustDesk(config),
          detectCrossDesk(config),
          detectTailscale()
        ]);
        if (localCrossDesk?.id && !config.crossdesk?.id) {
          config.crossdesk = config.crossdesk || { id: '', password: '', directPort: 52888, serverHost: '', serverPort: 9099, webUrl: 'https://web.crossdesk.cn/' };
          config.crossdesk.id = localCrossDesk.id;
          saveConfig(config);
        }
        const { nodeToSlot } = syncNodeSlots(config, saveConfig);
        const allowPin = canExposeOwnPin(req);
        return sendJson(res, 200, {
          ok: true,
          nodeId: config.nodeId,
          nodeName: config.nodeName,
          defaultName: config.defaultNodeName || os.hostname(),
          platform: os.platform(),
          version: APP_VERSION,
          slot: nodeToSlot[config.nodeId] || null,
          pinVisible: allowPin,
          pairPassword: allowPin ? config.pairPassword : '',
          controlPin: allowPin ? config.controlPin : '',
          controlPermissions: listControlPermissions(config, discovery.getTrustedNodes()),
          preferredLocalEngine: config.preferredLocalEngine || 'auto',
          strataIdleAutoStopMin: getStrataIdleAutoStopMin(),
          inboxDir: config.inboxDir,
          projects: config.projects || [],
          updater: updater.getState(),
          autoPush: autoPush.getState(),
          remote: tunnel.getState(),
          storage: getStorageStats(),
          watchdog: watchdog.getState(),
          integrations: {
            rdpCredentials: {
              username: config.rdpCredentials?.username || getOsUsername() || '',
              hasPassword: Boolean(config.rdpCredentials?.password),
              port: config.rdpCredentials?.port || (os.platform() === 'darwin' ? 5900 : 3389)
            },
            rustdesk: localRustDesk,
            crossdesk: localCrossDesk,
            tailscale: localTailscale
          }
        }, allowPin ? buildPinCorsHeaders(req) : {});
      }

      // Full cluster overview for Website Portal, Mobile & NOD
      if (req.method === 'GET' && pathname === '/api/mesh/nodes') {
        ensureSwarmState(config);
        const activeSwarmId = getActiveSwarmId(config);
        const rawNodes = await getLinkedNodes();
        const [aiHub, localRustDesk, localCrossDesk, localTailscale, cloudHubState, ecosystemState] = await Promise.all([
          findBestAiHub(activeSwarmId, '', rawNodes),
          detectRustDesk(config),
          detectCrossDesk(config),
          detectTailscale(),
          cloudHub.getPublicState(),
          ecosystem.getPublicState().catch(() => null)
        ]);
        let cfgDirty = false;
        if (localRustDesk?.id && !config.rustdesk?.id) {
          config.rustdesk = config.rustdesk || { id: '', password: '' };
          config.rustdesk.id = localRustDesk.id;
          cfgDirty = true;
        }
        if (localCrossDesk?.id && !config.crossdesk?.id) {
          config.crossdesk = config.crossdesk || { id: '', password: '', directPort: 52888, serverHost: '', serverPort: 9099, webUrl: 'https://web.crossdesk.cn/' };
          config.crossdesk.id = localCrossDesk.id;
          cfgDirty = true;
        }
        if (cfgDirty) saveConfig(config);
        const { slotToNode, nodeToSlot } = syncNodeSlots(config, saveConfig);
        const activePublicBase = tunnel.getActivePublicUrl();
        const lanBase = `http://${getPrimaryLanIp()}:${config.httpPort}`;
        const portalBase = activePublicBase || lanBase;

        const nodes = rawNodes
          .map((n) => {
            const inActiveSwarm = n.isSelf ? true : isNodeInSwarm(config, n.nodeId, activeSwarmId);
            const swarmIds = getPeerSwarmIds(config, n.nodeId);
            const slot = inActiveSwarm ? (nodeToSlot[n.nodeId] || null) : null;
            return {
              ...n,
              swarmIds,
              inActiveSwarm,
              slot,
              slotPath: slot ? `/${slot}` : '',
              slotUrl: slot ? `${portalBase}/${slot}` : '',
              slotLanUrl: slot ? `${lanBase}/${slot}` : '',
              canControl: n.isSelf ? true : (n.controlAclSupported ? Boolean(n.callerControlAllowed) : true),
              allowsInboundControl: n.isSelf ? true : isPeerControlAllowed(config, n.nodeId)
            };
          })
          .sort((a, b) => (a.slot || 999) - (b.slot || 999));

        // On member machines, expose Hub-synced Swarm siblings so member view matches Hub's full cluster list
        const activeSwarmCfg = config.swarms?.[activeSwarmId];
        if (activeSwarmCfg?.role === 'member' && activeSwarmCfg.knownPeers && typeof activeSwarmCfg.knownPeers === 'object') {
          const existingIds = new Set(nodes.map((n) => n.nodeId));
          const hubNode = nodes.find((n) => n.nodeId === activeSwarmCfg.hubNodeId) || null;
          const hubPeerCfg = config.trustedPeers?.[activeSwarmCfg.hubNodeId] || null;
          const hubOnline = Boolean(hubNode?.online);
          const hubName = hubNode?.nodeName || hubPeerCfg?.nodeName || activeSwarmCfg.hubNodeName || activeSwarmCfg.hubNodeId || 'Hub';
          const hubBase = String(hubNode?.remoteUrl || hubPeerCfg?.remoteUrl || hubNode?.lanUrl || hubPeerCfg?.lanUrl || '').replace(/\/+$/, '');
          const hubLan = String(hubNode?.lanUrl || hubPeerCfg?.lanUrl || '').replace(/\/+$/, '');
          for (const [sibId, kp] of Object.entries(activeSwarmCfg.knownPeers)) {
            if (!sibId || existingIds.has(sibId) || isBlocked(sibId)) continue;
            const siblingSlot = nodeToSlot[sibId] || (Number.isInteger(Number(kp?.slot)) ? Number(kp.slot) : null);
            nodes.push({
              nodeId: sibId,
              nodeName: String(kp?.nodeName || sibId),
              platform: String(kp?.platform || 'unknown'),
              online: Boolean(hubOnline && kp?.online),
              isSelf: false,
              paired: false,
              viaHub: true,
              hubNodeId: activeSwarmCfg.hubNodeId,
              hubNodeName: hubName,
              inActiveSwarm: true,
              swarmIds: [activeSwarmId],
              slot: siblingSlot,
              slotPath: siblingSlot ? `/${siblingSlot}` : '',
              slotUrl: hubBase && siblingSlot ? `${hubBase}/${siblingSlot}` : '',
              slotLanUrl: hubLan && siblingSlot ? `${hubLan}/${siblingSlot}` : '',
              lanUrl: kp?.lanUrl || '',
              remoteUrl: kp?.remoteUrl || '',
              macAddress: kp?.macAddress || '',
              macAddresses: Array.isArray(kp?.macAddresses) ? kp.macAddresses : [],
              physicalHostId: kp?.physicalHostId || '',
              activeModel: kp?.activeModel || '',
              ollama: kp?.ollamaAvailable !== undefined ? { available: Boolean(kp.ollamaAvailable), models: [] } : undefined,
              gpu: kp?.vramGb ? { name: 'GPU', vramGb: Number(kp.vramGb) } : undefined,
              projects: Array.isArray(kp?.projects) ? kp.projects : [],
              routeType: 'hub-relay',
              canControl: false,
              allowsInboundControl: false
            });
            existingIds.add(sibId);
          }
          nodes.sort((a, b) => (a.slot || 999) - (b.slot || 999));
        }

        annotateMultiBootSiblings(nodes);

        const activeSwarmNodes = nodes.filter((n) => n.inActiveSwarm);
        const swarms = listSwarmViews(config, nodes);
        const swarmHostNodeId = resolveSwarmHostNodeId(config, activeSwarmId, activeSwarmNodes);
        const hostPeerNode = swarmHostNodeId !== config.nodeId ? nodes.find((n) => n.nodeId === swarmHostNodeId) : null;
        const hostPeerCfg = swarmHostNodeId !== config.nodeId ? config.trustedPeers?.[swarmHostNodeId] : null;
        const hostChatSummary = (swarmHostNodeId && swarmHostNodeId !== config.nodeId && hostPeerNode?.online)
          ? await fetchHostSwarmSummaryCached({
              hostNodeId: swarmHostNodeId,
              hostName: hostPeerNode.nodeName || swarmHostNodeId,
              target: findLinkedTarget(swarmHostNodeId, null)
            })
          : null;
        const localProjectCatalog = [];
        for (const n of activeSwarmNodes) {
          for (const p of n.projects || []) {
            localProjectCatalog.push({
              workspaceKey: `${n.nodeId}:${p.id}`,
              hostNodeId: n.nodeId,
              nodeName: n.nodeName || n.nodeId,
              platform: n.platform || 'win32',
              online: Boolean(n.online),
              projectId: p.id,
              projectName: p.name || p.id,
              projectPath: p.path || ''
            });
          }
        }
        const viewerHint = resolveClientSlotHint({
          config,
          trustedNodes: rawNodes,
          clientIp,
          directRemoteIp,
          isLocal: isLocalRequest(req),
          userAgent: req.headers['user-agent'] || '',
          secChUaPlatform: req.headers['sec-ch-ua-platform'] || '',
          localPlatform: os.platform()
        });

        const allowPin = canExposeOwnPin(req);
        return sendJson(res, 200, {
          version: APP_VERSION,
          isLocal: isLocalRequest(req),
          selfNodeId: config.nodeId,
          swarmHostNodeId,
          viewerHintNodeId: viewerHint?.nodeId || '',
          viewerHintReason: viewerHint?.reason || '',
          hostTunnelInfo: swarmHostNodeId === config.nodeId
            ? {
                publicUrl: config.publicUrl || '',
                tunnelMode: config.tunnelMode || 'manual',
                hasCfToken: Boolean(config.cfTunnelToken),
                hasCfConfig: Boolean(config.tunnelMode === 'config' && config.cfTunnelConfig && config.cfTunnelName),
                status: tunnel.getState().status
              }
            : {
                publicUrl: hostPeerCfg?.remoteUrl || hostPeerNode?.publicUrl || '',
                tunnelMode: 'remote-host',
                hasCfToken: false,
                hasCfConfig: false,
                status: hostPeerNode?.online ? 'running' : 'idle'
              },
          activeSwarmId,
          swarms,
          pinVisible: allowPin,
          pairPassword: allowPin ? config.pairPassword : '',
          controlPin: allowPin ? config.controlPin : '',
          controlPermissions: listControlPermissions(config, nodes),
          inboxDir: config.inboxDir,
          aiHub: aiHub ? { nodeId: aiHub.nodeId, nodeName: aiHub.nodeName, model: aiHub.model, isRemote: aiHub.isRemote } : null,
          nodes,
          slots: slotToNode,
          portalUrl: portalBase,
          discovered: discovery.getDiscoveredUnpaired(),
          pending: pairing.getPublicPending(),
          blockedPeers: config.blockedPeers || [],
          inboxFiles: listInboxFiles(config),
          filesHistory: filesLog.slice(0, 40),
          history: history.slice(0, 30),
          updater: updater.getState(),
          hostUpdateCache: getHostUpdateManifest(DATA_DIR),
          hostInstallers: getHostInstallersCatalog({ repoDir: ROOT_DIR, mobileDistDir: MOBILE_DIST_DIR }),
          lastIncident: readSystemIncident(DATA_DIR),
          autoPush: autoPush.getState(),
          aiPool: (() => {
            maybeBackgroundSwarmProvidersSync();
            return {
              ...aiPool.getPublicState(),
              quotaGraph: aiPool.buildCliQuotaGraph({ nodes: activeSwarmNodes, ecosystemState })
            };
          })(),
          cloudHub: cloudHubState,
          ecosystem: ecosystemState,
          chatBridge: chatBridge.getPublicState(),
          selfEvolve: selfEvolve.getPublicState(),
          autoModelSwitch: config.autoModelSwitch !== false,
          watchdog: watchdog.getState(),
          liveMatrix: matrix.getSnapshot(nodes, aiPool.getPublicState(), buildMatrixExtras(nodes, ecosystemState)),
          worklog: worklog.list({ limit: 80 }),
          worklogSummary: worklog.getSummary(),
          storage: getStorageStats(),
          sidebarModules: config.sidebarModules || null,
          chatMessages: Array.isArray(hostChatSummary?.messages) ? hostChatSummary.messages : swarm.getChatHistory(25),
          latestUpdates: Array.isArray(hostChatSummary?.latestUpdates) ? hostChatSummary.latestUpdates : swarm.getLatestUpdates(10),
          chatSource: hostChatSummary
            ? { mode: 'host-proxy', hostNodeId: swarmHostNodeId, hostNodeName: hostPeerNode?.nodeName || swarmHostNodeId }
            : (swarmHostNodeId !== config.nodeId
                ? { mode: 'local-fallback', hostNodeId: swarmHostNodeId, hostNodeName: hostPeerNode?.nodeName || swarmHostNodeId, hostOffline: true }
                : { mode: 'host-local', hostNodeId: config.nodeId, hostNodeName: config.nodeName }),
          contextConfig: {
            ollamaNumCtx: Number(config.ollamaNumCtx) || 0,
            chatContextMessages: Number(config.chatContextMessages) || 16,
            loadedContextLength: Number(nodes.find((n) => n.isSelf)?.ollama?.loadedModels?.[0]?.contextLength) || 0
          },
          remote: tunnel.getState(),
          bridge: bridge.getState(),
          webAuth: {
            isLocal: webCtx.isLocal,
            authMethod: webCtx.authMethod,
            needsPasswordSetup: webAuth.needsPasswordSetup(),
            hasPasswordHint: webAuth.hasPasswordHint(),
            passwordHint: webAuth.getPasswordHint(),
            totp: webAuth.getTotpStatus(),
            currentDeviceId: webCtx.deviceId,
            currentDeviceName: webCtx.device?.name || (webCtx.isLocal ? 'Máy chủ cục bộ (localhost)' : ''),
            isDefaultPassword: false,
            initialPasswordHint: null,
            devices: webAuth.listDevices(webCtx.deviceId)
          },
          mobileChat: {
            pin: config.mobilePin,
            lanUrl: `${lanBase}/chat`,
            remoteUrl: activePublicBase ? `${activePublicBase}/chat` : '',
            tailscaleUrl: localTailscale?.selfIp ? `http://${localTailscale.selfIp}:${config.httpPort}/chat` : ''
          },
          swarm: (() => {
            const selfLoadedCtx = Number(nodes.find((n) => n.isSelf)?.ollama?.loadedModels?.[0]?.contextLength) || 0;
            if (hostChatSummary && Array.isArray(hostChatSummary.roster)) {
              const effLead = hostChatSummary.leadAi || config.leadAi;
              return {
                activeSwarmId,
                leadAi: effLead,
                contextUsage: hostChatSummary.contextUsage || swarm.getConversationContextUsage({
                  leadAi: effLead,
                  roster: hostChatSummary.roster,
                  loadedContextLength: selfLoadedCtx
                }),
                roster: hostChatSummary.roster,
                projectCatalog: Array.isArray(hostChatSummary.projectCatalog) ? hostChatSummary.projectCatalog : localProjectCatalog,
                jobs: Array.isArray(hostChatSummary.jobs) ? hostChatSummary.jobs : swarm.getJobs(20),
                busMessages: Array.isArray(hostChatSummary.busMessages) ? hostChatSummary.busMessages : swarm.getBusMessages(30)
              };
            }
            const activeRoster = buildAiRoster(activeSwarmNodes);
            const syncedLeadAi = reconcileLeadAiWithRoster(activeRoster);
            return {
              activeSwarmId,
              leadAi: syncedLeadAi,
              contextUsage: swarm.getConversationContextUsage({
                leadAi: syncedLeadAi,
                roster: activeRoster,
                loadedContextLength: selfLoadedCtx
              }),
              roster: activeRoster,
              projectCatalog: localProjectCatalog,
              jobs: swarm.getJobs(20),
              busMessages: swarm.getBusMessages(30)
            };
          })(),
          workflowsSummary: {
            activeCount: swarm.getJobs(30).filter((j) => j && ['planning', 'running', 'reviewing', 'syncing', 'verifying'].includes(j.status)).length,
            globalPresetId: workflowEngine.getGlobalProfile().presetId,
            globalPresetName: workflowEngine.getGlobalProfile().name
          },
          integrations: {
            rdpCredentials: {
              username: config.rdpCredentials?.username || getOsUsername() || '',
              hasPassword: Boolean(config.rdpCredentials?.password),
              port: config.rdpCredentials?.port || (os.platform() === 'darwin' ? 5900 : 3389)
            },
            rustdesk: localRustDesk,
            crossdesk: localCrossDesk,
            tailscale: localTailscale
          }
        }, {
          ...(allowPin ? buildPinCorsHeaders(req) : {}),
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'CDN-Cache-Control': 'no-store'
        });
      }

      // Force immediate LAN discovery + trusted peer sync
      if (req.method === 'POST' && pathname === '/api/mesh/sync') {
        discovery.broadcastOnce();
        await discovery.syncAll();
        return sendJson(res, 200, { ok: true, nodes: await getLinkedNodes(), discovered: discovery.getDiscoveredUnpaired() });
      }

      // Configure Custom Domain / Cloudflare Tunnel Token
      if (req.method === 'POST' && pathname === '/api/remote/config') {
        const body = await readJsonBody(req);
        if (typeof body.publicUrl === 'string') {
          config.publicUrl = body.publicUrl.trim() ? normalizeEndpointUrl(body.publicUrl.trim()) : '';
        }
        if (typeof body.tunnelMode === 'string' && ['manual', 'named', 'config', 'quick'].includes(body.tunnelMode)) {
          config.tunnelMode = body.tunnelMode;
        }
        if (typeof body.cfTunnelToken === 'string') {
          if (body.cfTunnelToken.trim() === '__CLEAR__') config.cfTunnelToken = '';
          else if (body.cfTunnelToken.trim()) config.cfTunnelToken = body.cfTunnelToken.trim();
        }
        if (typeof body.cfTunnelName === 'string') config.cfTunnelName = body.cfTunnelName.trim();
        if (typeof body.cfTunnelConfig === 'string') config.cfTunnelConfig = body.cfTunnelConfig.trim();
        saveConfig(config);

        if (config.tunnelMode === 'named' && config.cfTunnelToken) {
          await tunnel.startNamedTunnel(config.cfTunnelToken);
        } else if (config.tunnelMode === 'config' && config.cfTunnelConfig && config.cfTunnelName) {
          await tunnel.startConfigTunnel({ configPath: config.cfTunnelConfig, tunnelName: config.cfTunnelName });
        } else if (config.tunnelMode === 'quick') {
          await tunnel.startQuickTunnel();
        } else {
          tunnel.stop();
        }
        discovery.broadcastOnce();
        return sendJson(res, 200, { ok: true, remote: tunnel.getState() });
      }

      // 1-Click Quick Tunnel start/stop
      if (req.method === 'POST' && pathname === '/api/remote/quick-tunnel') {
        const body = await readJsonBody(req);
        if (body.action === 'stop') {
          config.tunnelMode = 'manual';
          saveConfig(config);
          tunnel.stop();
          return sendJson(res, 200, { ok: true, remote: tunnel.getState() });
        }
        const state = await tunnel.startQuickTunnel();
        if (state.status === 'running') {
          config.tunnelMode = 'quick';
          saveConfig(config);
          discovery.broadcastOnce();
        }
        return sendJson(res, 200, { ok: state.status === 'running', remote: state });
      }

      // Test public custom domain / tunnel reachability + verify Dashboard is protected (403)
      if (req.method === 'POST' && pathname === '/api/remote/test') {
        const body = await readJsonBody(req);
        const targetRaw = body.url || tunnel.getActivePublicUrl();
        if (!targetRaw) return sendJson(res, 400, { error: 'Chưa cấu hình Domain hoặc Tunnel.' });
        const testUrl = normalizeEndpointUrl(targetRaw);

        let health = null;
        let lastErr = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 6000);
          try {
            const healthRes = await fetch(`${testUrl}/api/health`, { signal: controller.signal });
            clearTimeout(timer);
            if (!healthRes.ok) {
              lastErr = `Domain phản hồi mã HTTP ${healthRes.status}.`;
            } else {
              health = await healthRes.json();
              break;
            }
          } catch (err) {
            clearTimeout(timer);
            lastErr = err.message;
          }
          if (attempt < 3) await new Promise((r) => setTimeout(r, 2000));
        }

        if (!health) {
          return sendJson(res, 502, { error: `Không truy cập được ${testUrl} (${lastErr || 'DNS chưa kịp cập nhật, hãy thử lại sau vài giây'}).` });
        }
        if (health.nodeId !== config.nodeId) {
          return sendJson(res, 400, { error: `Domain này đang trỏ tới máy khác (${health.nodeName || health.nodeId}), không phải máy này.` });
        }

        let dashboardProtected = false;
        try {
          const meshRes = await fetch(`${testUrl}/api/mesh/nodes`, { redirect: 'manual' });
          dashboardProtected = meshRes.status === 401 || meshRes.status === 403;
        } catch {}

        return sendJson(res, 200, {
          ok: true,
          url: testUrl,
          nodeName: health.nodeName,
          version: health.version,
          dashboardProtected
        });
      }

      // Check & apply GitHub auto-update immediately
      if (req.method === 'POST' && pathname === '/api/update/check') {
        const body = await readJsonBody(req);
        const result = await updater.checkAndMaybeUpdate({
          forceApply: Boolean(body.apply),
          trigger: 'manual'
        });
        return sendJson(res, 200, result);
      }

      // Broadcast update check/apply to online Swarm peers (Host + workers)
      if (req.method === 'POST' && pathname === '/api/update/broadcast') {
        const body = await readJsonBody(req).catch(() => ({}));
        const apply = body?.apply !== false;
        const includeSelf = Boolean(body?.includeSelf);
        const targetFilter = Array.isArray(body?.targetNodeIds) && body.targetNodeIds.length > 0
          ? new Set(body.targetNodeIds.map((x) => String(x || '').trim()).filter(Boolean))
          : null;
        const nodes = discovery.getTrustedNodes().filter((n) => {
          if (!n?.online) return false;
          if (n.platform === 'android') return false;
          if (targetFilter && !targetFilter.has(n.nodeId)) return false;
          return true;
        });

        const tasks = nodes.map(async (n) => {
          const resolved = findLinkedTarget(n.nodeId, null);
          if (!resolved || resolved.isSelf) {
            return { nodeId: n.nodeId, nodeName: n.nodeName || n.nodeId, ok: false, error: 'Không phân giải được peer.' };
          }
          try {
            const r = await peerFetch(resolved, '/api/update/check', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ apply }),
              timeoutMs: 25000
            });
            const data = await readJsonSafe(r);
            return {
              nodeId: n.nodeId,
              nodeName: n.nodeName || n.nodeId,
              ok: Boolean(r?.ok && data?.ok !== false),
              status: r?.status || 0,
              updated: Boolean(data?.updated),
              restarting: Boolean(data?.restarting),
              deferred: Boolean(data?.deferred),
              skippedPublisher: Boolean(data?.skippedPublisher),
              version: data?.version || data?.state?.currentCommit || '',
              message: data?.message || '',
              error: r?.ok ? '' : (data?.error || `HTTP ${r?.status || 0}`)
            };
          } catch (err) {
            return {
              nodeId: n.nodeId,
              nodeName: n.nodeName || n.nodeId,
              ok: false,
              status: 0,
              error: err?.message || 'Lỗi kết nối peer'
            };
          }
        });

        const settled = await Promise.all(tasks);
        if (includeSelf) {
          const selfRes = await updater.checkAndMaybeUpdate({ forceApply: apply, trigger: 'broadcast' }).catch((e) => ({ ok: false, error: e.message }));
          settled.unshift({
            nodeId: config.nodeId,
            nodeName: config.nodeName,
            isSelf: true,
            ok: Boolean(selfRes?.ok !== false),
            updated: Boolean(selfRes?.updated),
            restarting: Boolean(selfRes?.restarting),
            version: selfRes?.version || APP_VERSION,
            message: selfRes?.message || '',
            error: selfRes?.error || ''
          });
        }
        const triggered = settled.filter((x) => x.ok && (x.updated || x.restarting || x.deferred)).length;
        return sendJson(res, 200, { ok: true, total: settled.length, triggered, results: settled });
      }

      // List GitHub version history for Rollback
      if (req.method === 'GET' && pathname === '/api/update/versions') {
        const limit = Number(url.searchParams.get('limit')) || 50;
        const refresh = url.searchParams.get('refresh') !== '0';
        const result = await updater.listAvailableVersions({ limit, refresh });
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      // Rollback to any stored GitHub commit / version tag (keeps data/ intact & disables autoUpdate)
      if (req.method === 'POST' && pathname === '/api/update/rollback') {
        const body = await readJsonBody(req);
        const result = await updater.rollbackToVersion(body.ref || body.sha || '', {
          versionLabel: body.version || ''
        });
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (req.method === 'POST' && pathname === '/api/update/stage-cache') {
        const result = await updater.stageLocalCache();
        return sendJson(res, result.ok ? 200 : 500, result);
      }

      if (req.method === 'POST' && pathname === '/api/update/sync-installers') {
        const result = await syncHostInstallersFromGitHub({
          repoDir: ROOT_DIR,
          mobileDistDir: MOBILE_DIST_DIR,
          force: true
        });
        return sendJson(res, result.ok ? 200 : 502, result);
      }

      if (req.method === 'GET' && pathname === '/api/system/incidents') {
        return sendJson(res, 200, {
          ok: true,
          incident: readSystemIncident(DATA_DIR),
          transaction: readUpdateTransaction(DATA_DIR)
        });
      }

      if (req.method === 'POST' && pathname === '/api/system/incidents/dismiss') {
        const dismissed = dismissSystemIncident(DATA_DIR);
        return sendJson(res, 200, { ok: true, incident: dismissed });
      }

      // Safe Auto-Push to GitHub (2-layer secret guard blocks account/password/data leaks!)
      if (req.method === 'GET' && pathname === '/api/autopush/status') {
        return sendJson(res, 200, autoPush.getState());
      }
      if (req.method === 'POST' && pathname === '/api/autopush/now') {
        const body = await readJsonBody(req);
        const result = await autoPush.pushNow({
          trigger: 'manual',
          customMessage: body.message || ''
        });
        return sendJson(res, result.ok ? 200 : (result.blocked ? 400 : 500), result);
      }

      // =========================================================
      // AI API Pool, CLI Rotation & Multi-Account Management
      // =========================================================
      if (req.method === 'GET' && pathname === '/api/ai-pool') {
        maybeBackgroundSwarmProvidersSync();
        return sendJson(res, 200, aiPool.getPublicState());
      }
      if (req.method === 'POST' && pathname === '/api/ai-pool/providers') {
        const body = await readJsonBody(req);
        try {
          const item = aiPool.upsertApiProvider({
            ...body,
            addedByNodeId: body.addedByNodeId || config.nodeId,
            addedByNodeName: body.addedByNodeName || config.nodeName
          });
          if (item?.shareWithMesh !== false) {
            syncProvidersToTrustedPeers({ providerId: item.id }).catch(() => {});
          }
          return sendJson(res, 200, { ok: true, provider: item, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/ai-pool/providers/bulk') {
        const body = await readJsonBody(req);
        try {
          const out = aiPool.upsertManyApiTokens({
            ...body,
            addedByNodeId: body.addedByNodeId || config.nodeId,
            addedByNodeName: body.addedByNodeName || config.nodeName
          });
          if (body?.shareWithMesh !== false) {
            syncProvidersToTrustedPeers().catch(() => {});
          }
          return sendJson(res, 200, { ...out, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/ai-pool/providers/sync-devices') {
        try {
          const body = await readJsonBody(req).catch(() => ({}));
          const pullOut = await pullProvidersFromTrustedPeers({ onlyNodeId: body?.targetNodeId || '' }).catch(() => null);
          const syncOut = await syncProvidersToTrustedPeers({
            providerId: body?.providerId || '',
            onlyNodeId: body?.targetNodeId || ''
          });
          return sendJson(res, 200, { ...syncOut, pullOut, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi đồng bộ API.' });
        }
      }
      if (req.method === 'POST' && pathname === '/api/ai-pool/web-channels') {
        const body = await readJsonBody(req);
        try {
          const channel = aiPool.upsertWebAiChannel(body);
          return sendJson(res, 200, { ok: true, channel, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/ai-pool/web-channels/')) {
        const id = decodeURIComponent(pathname.slice('/api/ai-pool/web-channels/'.length));
        aiPool.deleteWebAiChannel(id);
        return sendJson(res, 200, { ok: true, aiPool: aiPool.getPublicState() });
      }
      if (req.method === 'POST' && pathname.startsWith('/api/ai-pool/web-channels/') && pathname.endsWith('/test')) {
        const id = decodeURIComponent(pathname.slice('/api/ai-pool/web-channels/'.length, -'/test'.length));
        try {
          const out = await aiPool.testWebAiChannel(id);
          return sendJson(res, out.ok ? 200 : 502, { ...out, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 404, { ok: false, error: err.message, aiPool: aiPool.getPublicState() });
        }
      }
      if (req.method === 'POST' && pathname.startsWith('/api/ai-pool/web-channels/') && pathname.endsWith('/open')) {
        const id = decodeURIComponent(pathname.slice('/api/ai-pool/web-channels/'.length, -'/open'.length));
        const body = await readJsonBody(req).catch(() => ({}));
        const flowId = matrix.beginFlow({
          fromNodeId: config.nodeId,
          fromNodeName: config.nodeName,
          toNodeId: config.nodeId,
          toNodeName: config.nodeName,
          actionType: 'web-ai',
          actionLabel: 'Mở AI Bản Web',
          engine: 'web-ai',
          model: id,
          detail: String(body.prompt || '').slice(0, 90)
        });
        try {
          const out = await aiPool.callWebAiChannel({
            channelId: id,
            prompt: body.prompt || '',
            workerNodeId: body.nodeId || config.nodeId,
            openUrlFn: openUrlOnMachine,
            setClipboardFn: setClipboardText
          });
          matrix.endFlow(flowId, { status: 'done', model: out.channelName, detail: out.mode });
          return sendJson(res, 200, { ...out, aiPool: aiPool.getPublicState() });
        } catch (err) {
          matrix.endFlow(flowId, { status: 'error', detail: err.message });
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }
      if (req.method === 'GET' && pathname === '/api/ai-pool/providers/export') {
        const format = String(url.searchParams.get('format') || 'txt').trim().toLowerCase();
        const rows = aiPool.exportAllApiKeysPlain();
        const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
        if (format === 'json') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify({ ok: true, count: rows.length, items: rows }, null, 2));
        }
        if (format === 'csv') {
          const csvCell = (val) => {
            const str = String(val ?? '');
            return `"${str.replace(/"/g, '""')}"`;
          };
          const header = ['Provider', 'Ten', 'Email', 'Model', 'Base URL', 'API Key', 'Uu tien', 'Trang thai', 'Ghi chu', 'Loi gan nhat'];
          const lines = [header.map(csvCell).join(',')];
          for (const r of rows) {
            lines.push([
              r.provider,
              r.name,
              r.accountEmail,
              r.model,
              r.baseUrl,
              r.apiKey,
              r.priority,
              r.enabled ? 'active' : 'paused',
              r.notes,
              r.lastError
            ].map(csvCell).join(','));
          }
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="tunlink-api-keys-${stamp}.csv"`,
            'Cache-Control': 'no-store'
          });
          return res.end(`\uFEFF${lines.join('\r\n')}`);
        }
        const txtLines = [
          `# TunLink Kho API Keys Export (${new Date().toISOString()})`,
          `# Tong so key: ${rows.length}`,
          ''
        ];
        rows.forEach((r, idx) => {
          txtLines.push(`[${idx + 1}] ${r.provider.toUpperCase()} — ${r.name}`);
          txtLines.push(`  Email   : ${r.accountEmail || '(chua gan)'}`);
          txtLines.push(`  API Key : ${r.apiKey || '(chua co)'}`);
          txtLines.push(`  Model   : ${r.model}`);
          txtLines.push(`  BaseURL : ${r.baseUrl}`);
          txtLines.push(`  Status  : ${r.enabled ? 'active' : 'paused'} | Priority: ${r.priority}${r.lastError ? ` | Error: ${r.lastError}` : ''}`);
          txtLines.push('');
        });
        txtLines.push('# === DAN HANG LOAT SANG MAY KHAC (Ten | API Key) ===');
        rows.filter((r) => Boolean(r.apiKey)).forEach((r) => {
          txtLines.push(`${r.name || r.provider} | ${r.apiKey}`);
        });
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="tunlink-api-keys-${stamp}.txt"`,
          'Cache-Control': 'no-store'
        });
        return res.end(txtLines.join('\n'));
      }
      if (req.method === 'GET' && pathname.startsWith('/api/ai-pool/providers/') && pathname.endsWith('/reveal')) {
        const id = decodeURIComponent(pathname.slice('/api/ai-pool/providers/'.length, -'/reveal'.length));
        try {
          return sendJson(res, 200, { ok: true, ...aiPool.getRevealedApiProviderKey(id) });
        } catch (err) {
          return sendJson(res, 404, { ok: false, error: err?.message || 'Không tìm thấy API Provider.' });
        }
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/ai-pool/providers/')) {
        const id = decodeURIComponent(pathname.slice('/api/ai-pool/providers/'.length));
        aiPool.deleteApiProvider(id);
        return sendJson(res, 200, { ok: true, aiPool: aiPool.getPublicState() });
      }
      if (req.method === 'POST' && pathname.startsWith('/api/ai-pool/providers/') && pathname.endsWith('/test')) {
        const id = decodeURIComponent(pathname.slice('/api/ai-pool/providers/'.length, -'/test'.length));
        const provMeta = aiPool.getPublicState().apiProviders.find((x) => x.id === id) || null;
        try {
          const out = await aiPool.callExternalApi({
            providerId: id,
            strictProviderId: true,
            prompt: 'Trả lời đúng 1 dòng ngắn: OK TunLink API hoạt động!'
          });
          if (provMeta?.provider) {
            freeLlmApi.syncExternalHealthFromPoolTest(provMeta.provider, {
              ok: true,
              durationMs: out.durationMs || 0
            });
          }
          return sendJson(res, 200, { ok: true, ...out, aiPool: aiPool.getPublicState() });
        } catch (err) {
          if (provMeta?.provider) {
            freeLlmApi.syncExternalHealthFromPoolTest(provMeta.provider, {
              ok: false,
              error: err.message
            });
          }
          return sendJson(res, 502, { ok: false, error: err.message, aiPool: aiPool.getPublicState() });
        }
      }
      if (req.method === 'POST' && pathname === '/api/ai-pool/accounts') {
        const body = await readJsonBody(req);
        try {
          const account = aiPool.upsertCliAccount(body);
          // Auto-assign newly added Gmail to any unassigned desktop worker if policy enabled
          try {
            if (aiPool.getPublicState().workerPolicy?.autoAssignGmail !== false) {
              const nodes = await getLinkedNodes();
              const rec = aiPool.reconcileWorkerLeases(nodes);
              if (rec.changed) await syncWorkerLeasesToPeers(rec.assignments, nodes);
            }
          } catch {}
          if (account?.autoSyncToDevices !== false) {
            syncAccountsToTrustedPeers({ accountId: account.id }).catch(() => {});
          }
          return sendJson(res, 200, { ok: true, account, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname.startsWith('/api/ai-pool/accounts/') && pathname.endsWith('/clear-error')) {
        const id = decodeURIComponent(pathname.slice('/api/ai-pool/accounts/'.length, -'/clear-error'.length));
        try {
          const pub = aiPool.clearAccountError(id);
          return sendJson(res, 200, { ok: true, aiPool: pub });
        } catch (err) {
          return sendJson(res, 404, { ok: false, error: err?.message || 'Không tìm thấy tài khoản.' });
        }
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/ai-pool/accounts/')) {
        const id = decodeURIComponent(pathname.slice('/api/ai-pool/accounts/'.length));
        aiPool.deleteCliAccount(id);
        return sendJson(res, 200, { ok: true, aiPool: aiPool.getPublicState() });
      }
      if (req.method === 'POST' && pathname === '/api/ai-pool/accounts/sync-devices') {
        try {
          const body = await readJsonBody(req).catch(() => ({}));
          const syncOut = await syncAccountsToTrustedPeers({
            accountId: body?.accountId || '',
            onlyNodeId: body?.targetNodeId || ''
          });
          const nodes = await getLinkedNodes();
          const rec = aiPool.reconcileWorkerLeases(nodes);
          if (rec.changed) await syncWorkerLeasesToPeers(rec.assignments, nodes).catch(() => {});
          return sendJson(res, 200, {
            ok: true,
            ...syncOut,
            reassigned: Boolean(rec.changed),
            aiPool: aiPool.getPublicState()
          });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi đồng bộ tài khoản.' });
        }
      }
      if (req.method === 'POST' && pathname === '/api/ai-pool/accounts/read-otp') {
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const out = await readAccountOtpInternal({
            accountId: body?.accountId || '',
            email: body?.email || '',
            senderFilter: body?.senderFilter || '',
            subjectFilter: body?.subjectFilter || '',
            withinMinutes: Number(body?.withinMinutes || 25),
            requestedBy: 'user'
          });
          return sendJson(res, out.ok ? 200 : 400, out);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Không đọc được mã OTP từ Email.' });
        }
      }
      if (pathname === '/api/auth-assist' || pathname.startsWith('/api/auth-assist/')) {
        try {
          if (req.method === 'GET' && pathname === '/api/auth-assist/sessions') {
            const includeFinished = url.searchParams.get('all') === '1';
            return sendJson(res, 200, { ok: true, sessions: authAssist.listSessions({ includeFinished }) });
          }
          if (req.method === 'POST' && pathname === '/api/auth-assist/start') {
            const body = await readJsonBody(req).catch(() => ({}));
            const accCreds = aiPool.getAccountCredentialsForTrustedUse(body.accountId || body.email || '');
            const allNodes = await getLinkedNodes();
            const targetResolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
            const targetNode = targetResolved?.node || { nodeId: config.nodeId, nodeName: config.nodeName };
            const phoneNode = allNodes.find((n) => n.online && (n.platform === 'android' || n.deviceType === 'mobile')) || null;

            const session = authAssist.createSession({
              accountId: accCreds?.id || body.accountId || '',
              accountEmail: accCreds?.accountEmail || body.email || '',
              targetNodeId: targetNode.nodeId,
              targetNodeName: targetNode.nodeName,
              service: body.service || accCreds?.engine || 'AI CLI / Account',
              verifyUrl: body.verifyUrl || '',
              phoneNodeId: phoneNode?.nodeId || '',
              phoneNodeName: phoneNode?.nodeName || '',
              requestedBy: 'user',
              notes: body.notes || ''
            });

            if (accCreds?.id && body.launchCli !== false) {
              if (!targetResolved || targetResolved.isSelf) {
                if (body.legacyTerminal === true) {
                  try { aiPool.autoSetupCliAccount(accCreds.id, { targetEngine: body.targetEngine || '' }); } catch {}
                } else {
                  try {
                    const rawAcc = aiPool.vault.cliAccounts.find((a) => a.id === accCreds.id) || null;
                    const env = rawAcc ? aiPool.buildAccountEnv(rawAcc) : process.env;
                    const inv = resolveCliAutoPilotInvocation(rawAcc, { targetEngine: body.targetEngine || '' });
                    await cliAutoPilot.startSession({
                      command: inv.command,
                      args: inv.args,
                      env,
                      accountId: accCreds.id,
                      accountEmail: accCreds.accountEmail,
                      engine: inv.engine
                    });
                  } catch {}
                }
              } else if (targetNode.online) {
                try {
                  await syncAccountsToTrustedPeers({ accountId: accCreds.id, onlyNodeId: targetNode.nodeId });
                  await peerFetch(targetResolved, '/api/peer-ai/login-assist', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    timeoutMs: 10000,
                    body: JSON.stringify({ accountId: accCreds.id, email: accCreds.accountEmail, targetEngine: body.targetEngine || '' })
                  });
                } catch {}
              }
            }

            if (body.verifyUrl && phoneNode) {
              try {
                const phonePeer = config.trustedPeers?.[phoneNode.nodeId];
                if (phonePeer) {
                  await peerFetch(
                    { isSelf: false, node: phoneNode, peer: phonePeer, baseUrl: getPeerBaseUrl(phoneNode, phonePeer) },
                    '/api/peer-control',
                    {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      timeoutMs: 6000,
                      body: JSON.stringify({ action: 'open_url', url: body.verifyUrl })
                    }
                  );
                }
              } catch {}
            }

            let initialOtp = null;
            const hasGmailOAuthChannel = (cloudHub?.vault?.channels || []).some((c) => c.kind === 'gmail' && c.enabled !== false);
            const canAutoReadOtp = Boolean(accCreds?.gmailAppPassword || hasGmailOAuthChannel || phoneNode);
            if (canAutoReadOtp && (accCreds?.id || session.accountEmail || hasGmailOAuthChannel)) {
              initialOtp = await readAccountOtpInternal({
                accountId: accCreds?.id || '',
                email: session.accountEmail,
                senderFilter: body.senderFilter || '',
                subjectFilter: body.subjectFilter || '',
                requestedBy: 'user'
              }).catch(() => null);
              if (initialOtp?.ok) {
                authAssist.attachOtp(session.id, initialOtp);
              } else if (body.autoPoll !== false) {
                authAssist.startAutoOtpPolling(session.id, () =>
                  readAccountOtpInternal({
                    accountId: session.accountId,
                    email: session.accountEmail,
                    senderFilter: body.senderFilter || '',
                    subjectFilter: body.subjectFilter || '',
                    requestedBy: 'user'
                  })
                );
              }
            }

            return sendJson(res, 200, {
              ok: true,
              session: authAssist.getSession(session.id),
              initialOtp,
              phoneNodeName: phoneNode?.nodeName || ''
            });
          }
          if (req.method === 'POST' && pathname === '/api/auth-assist/confirm') {
            const body = await readJsonBody(req).catch(() => ({}));
            const session = authAssist.confirmSession(body?.sessionId, {
              approved: body?.approved !== false,
              confirmedByNodeId: body?.nodeId || config.nodeId,
              confirmedByNodeName: body?.nodeName || config.nodeName,
              note: body?.note || ''
            });
            return sendJson(res, 200, { ok: true, session });
          }
          if (req.method === 'POST' && pathname === '/api/auth-assist/fetch-otp') {
            const body = await readJsonBody(req).catch(() => ({}));
            const session = authAssist.getSession(body?.sessionId);
            if (!session) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy phiên xác minh.' });
            const otpOut = await readAccountOtpInternal({
              accountId: session.accountId,
              email: session.accountEmail,
              senderFilter: body?.senderFilter || '',
              subjectFilter: body?.subjectFilter || '',
              requestedBy: 'user'
            });
            if (otpOut?.ok) {
              authAssist.attachOtp(session.id, otpOut);
            }
            return sendJson(res, otpOut.ok ? 200 : 400, { ...otpOut, session: authAssist.getSession(session.id) });
          }
          if (req.method === 'POST' && pathname === '/api/auth-assist/cancel') {
            const body = await readJsonBody(req).catch(() => ({}));
            const session = authAssist.cancelSession(body?.sessionId);
            return sendJson(res, 200, { ok: true, session });
          }
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi xử lý xác minh đăng nhập.' });
        }
      }
      if (pathname === '/api/browser-agent' || pathname.startsWith('/api/browser-agent/')) {
        try {
          if (req.method === 'GET' && pathname === '/api/browser-agent/status') {
            return sendJson(res, 200, browserAgent.getStatus());
          }
          if (req.method === 'POST' && pathname === '/api/browser-agent/action') {
            const body = await readJsonBody(req).catch(() => ({}));
            const act = String(body?.action || 'status').toLowerCase().trim();
            if (act === 'open') return sendJson(res, 200, await browserAgent.open(body));
            if (act === 'read') return sendJson(res, 200, await browserAgent.readPage(body));
            if (act === 'click') return sendJson(res, 200, await browserAgent.click(body));
            if (act === 'fill') return sendJson(res, 200, await browserAgent.fill(body));
            if (act === 'key') return sendJson(res, 200, await browserAgent.pressKey(body));
            if (act === 'scroll') return sendJson(res, 200, await browserAgent.scroll(body));
            if (act === 'wait') return sendJson(res, 200, await browserAgent.waitFor(body));
            if (act === 'eval') return sendJson(res, 200, await browserAgent.evalJs(body));
            if (act === 'screenshot') return sendJson(res, 200, await browserAgent.screenshot());
            if (act === 'close') return sendJson(res, 200, await browserAgent.close());
            return sendJson(res, 200, browserAgent.getStatus());
          }
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi điều khiển trình duyệt tự động.' });
        }
      }
      if (pathname.startsWith('/api/mesh/freellmapi/')) {
        try {
          const sub = pathname.slice('/api/mesh/freellmapi/'.length);
          let body0 = req.method === 'GET' ? {} : await readJsonBody(req).catch(() => ({}));
          const isDesktopNode = (n) => n && !isAndroidNode(n) && String(n.platform || '').toLowerCase() !== 'browser';
          const dispatchToNode = async (nodeId, subPath, method, payload) => {
            const resolved = findLinkedTarget(nodeId, null);
            if (!resolved) return { nodeId, ok: false, error: 'Không tìm thấy máy đích.' };
            if (resolved.isSelf) {
              if (subPath === 'status') return { nodeId: config.nodeId, nodeName: config.nodeName, ...(await freeLlmApi.getStatus({ probe: payload?.probe === true })) };
              if (subPath === 'install') return { nodeId: config.nodeId, nodeName: config.nodeName, ...(await freeLlmApi.startInstall(payload)) };
              if (subPath === 'control') return { nodeId: config.nodeId, nodeName: config.nodeName, ...(await freeLlmApi.controlService(payload)) };
              if (subPath === 'provision') return { nodeId: config.nodeId, nodeName: config.nodeName, ...(await freeLlmApi.startAutoProvision(payload)) };
              if (subPath === 'provision/action') return { nodeId: config.nodeId, nodeName: config.nodeName, ...(await freeLlmApi.handleProvisionAction(payload)) };
            }
            if (!resolved.node.online) {
              return { nodeId: resolved.node.nodeId, nodeName: resolved.node.nodeName, ok: true, offline: true };
            }
            const peerPath = subPath === 'status' && payload?.probe ? 'status?probe=1' : subPath;
            const peerTimeout = payload?.probe || payload?.action === 'probe-health' || payload?.action === 'sync-keys' ? 18000 : 12000;
            const rr = method === 'GET'
              ? await peerFetch(resolved, `/api/freellmapi/${peerPath}`, { timeoutMs: payload?.probe ? 18000 : 8000 })
              : await peerFetch(resolved, `/api/freellmapi/${subPath}`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(payload || {}),
                  timeoutMs: peerTimeout
                });
            if (rr.status === 404) {
              return { nodeId: resolved.node.nodeId, nodeName: resolved.node.nodeName, ok: true, peerNeedsUpdate: true };
            }
            const parsed = await safeParseJsonResponse(rr);
            return { nodeId: resolved.node.nodeId, nodeName: resolved.node.nodeName, ...parsed };
          };

          if (req.method === 'GET' && sub === 'status') {
            const wantProbe = url.searchParams.get('probe') === '1';
            if (url.searchParams.get('all') === '1') {
              const allNodes = await getLinkedNodes();
              const desktopNodes = allNodes.filter((n) => n.online && isDesktopNode(n));
              const results = await Promise.all(
                desktopNodes.map((n) =>
                  dispatchToNode(n.nodeId, 'status', 'GET', { probe: wantProbe }).catch((e) => ({
                    nodeId: n.nodeId,
                    nodeName: n.nodeName,
                    ok: false,
                    error: e?.message || 'network'
                  }))
                )
              );
              const targetId = url.searchParams.get('nodeId') || config.nodeId;
              const selected = results.find((r) => r.nodeId === targetId) || results[0] || { ok: true };
              return sendJson(res, 200, { ...selected, nodes: results });
            }
            const targetId = url.searchParams.get('nodeId') || config.nodeId;
            return sendJson(res, 200, await dispatchToNode(targetId, 'status', 'GET', { probe: wantProbe }));
          }

          if (req.method === 'POST' && (sub === 'install' || sub === 'control' || sub === 'provision' || sub === 'provision/action')) {
            const targetId = String(body0?.targetNodeId || config.nodeId).trim();
            if (sub === 'provision' && !body0?.email) {
              const pinned = body0?.accountId
                ? aiPool.getAccountCredentialsForTrustedUse(body0.accountId)
                : aiPool.getAssignedAccountForNode(targetId);
              if (pinned?.accountEmail) {
                body0 = {
                  ...body0,
                  accountId: body0?.accountId || pinned.id || '',
                  email: pinned.accountEmail,
                  password: body0?.password || pinned.password || '',
                  appPassword: body0?.appPassword || pinned.gmailAppPassword || ''
                };
              }
            }
            if (targetId === 'all' && (sub === 'install' || sub === 'control')) {
              const allNodes = await getLinkedNodes();
              const desktopNodes = allNodes.filter((n) => n.online && isDesktopNode(n));
              const results = await Promise.all(
                desktopNodes.map((n) =>
                  dispatchToNode(n.nodeId, sub, 'POST', body0).catch((e) => ({
                    nodeId: n.nodeId,
                    nodeName: n.nodeName,
                    ok: false,
                    error: e?.message || 'network'
                  }))
                )
              );
              return sendJson(res, 200, { ok: true, all: true, results });
            }
            const out = await dispatchToNode(targetId, sub, 'POST', body0);
            if (out.ok !== false && sub === 'provision/action' && body0?.action === 'submit-manual') {
              if (targetId && targetId !== config.nodeId) {
                await pullProvidersFromTrustedPeers({ onlyNodeId: targetId }).catch(() => null);
              }
              syncProvidersToTrustedPeers().catch(() => {});
              out.aiPool = aiPool.getPublicState();
            }
            if (out.ok !== false && sub === 'control' && (body0?.action === 'sync-keys' || body0?.action === 'reorder')) {
              if (targetId && targetId !== config.nodeId) {
                await pullProvidersFromTrustedPeers({ onlyNodeId: targetId }).catch(() => null);
              }
              const swarmSync = await syncProvidersToTrustedPeers().catch(() => null);
              if (swarmSync) out.swarmSync = swarmSync;
              out.aiPool = aiPool.getPublicState();
            }
            return sendJson(res, out.ok === false ? 400 : 200, out);
          }
          return sendJson(res, 404, { ok: false, error: 'Route FreeLLMAPI không tồn tại.' });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi FreeLLMAPI mesh.' });
        }
      }
      if (pathname === '/api/desktop-agent' || pathname.startsWith('/api/desktop-agent/')) {
        try {
          if (req.method === 'GET' && pathname === '/api/desktop-agent/windows') {
            const [active, list] = await Promise.all([getActiveDesktopWindow(), listDesktopWindows(30)]);
            return sendJson(res, 200, { ok: true, active, windows: list.windows || [] });
          }
          if (req.method === 'POST' && pathname === '/api/desktop-agent/run') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = await runComputerControlSequence({
              actions: Array.isArray(body?.actions) ? body.actions : [],
              instruction: String(body?.instruction || ''),
              callAiBrain: async (stepPrompt, opts = {}) => swarm.callNodeAi({
                targetNodeId: config.nodeId,
                engine: 'local-ai',
                model: config.activeModel || config.defaultModel || '',
                prompt: stepPrompt,
                images: Array.isArray(opts?.images) ? opts.images : []
              }),
              ecosystem,
              browserAgent,
              cliAutoPilot,
              readAccountOtpFn: readAccountOtpInternal,
              authAssist,
              maxSteps: Number(body?.maxSteps || 10),
              useVision: Boolean(body?.useVision)
            });
            return sendJson(res, 200, out);
          }
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi điều khiển Desktop Agent.' });
        }
      }
      if (pathname === '/api/cli-autopilot' || pathname.startsWith('/api/cli-autopilot/')) {
        try {
          if (req.method === 'GET' && pathname === '/api/cli-autopilot/sessions') {
            return sendJson(res, 200, { ok: true, sessions: cliAutoPilot.listSessions() });
          }
          if (req.method === 'GET' && pathname.startsWith('/api/cli-autopilot/sessions/')) {
            const id = decodeURIComponent(pathname.slice('/api/cli-autopilot/sessions/'.length));
            const session = cliAutoPilot.getSession(id);
            if (!session) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy phiên CLI Auto-Pilot.' });
            return sendJson(res, 200, { ok: true, session });
          }
          if (req.method === 'POST' && pathname === '/api/cli-autopilot/start') {
            const body = await readJsonBody(req).catch(() => ({}));
            const accCreds = aiPool.getAccountCredentialsForTrustedUse(body.accountId || body.email || '');
            const rawAcc = accCreds ? aiPool.vault.cliAccounts.find((a) => a.id === accCreds.id) : null;
            const env = rawAcc ? aiPool.buildAccountEnv(rawAcc) : process.env;
            if (rawAcc?.profileDir) {
              for (const d of ['.claude', '.codex', '.gemini', '.opencode', '.agy']) {
                try { fs.mkdirSync(path.join(rawAcc.profileDir, d), { recursive: true }); } catch {}
              }
            }
            const inv = resolveCliAutoPilotInvocation(rawAcc, {
              targetEngine: body.targetEngine || '',
              command: body.command || '',
              args: body.args || []
            });
            const session = await cliAutoPilot.startSession({
              command: inv.command,
              args: inv.args,
              cwd: body.cwd || os.homedir(),
              env,
              accountId: rawAcc?.id || body.accountId || '',
              accountEmail: rawAcc?.accountEmail || body.email || '',
              engine: inv.engine,
              autoConfirmPrompts: body.autoConfirmPrompts !== false,
              autoOpenUrls: body.autoOpenUrls !== false,
              autoSubmitOtp: body.autoSubmitOtp !== false,
              timeoutMs: Number(body.timeoutMs || 180000)
            });
            return sendJson(res, 200, { ok: true, session });
          }
          if (req.method === 'POST' && pathname === '/api/cli-autopilot/input') {
            const body = await readJsonBody(req).catch(() => ({}));
            return sendJson(res, 200, cliAutoPilot.sendInput(body?.sessionId, body?.text || ''));
          }
          if (req.method === 'POST' && pathname === '/api/cli-autopilot/stop') {
            const body = await readJsonBody(req).catch(() => ({}));
            const session = cliAutoPilot.stopSession(body?.sessionId);
            return sendJson(res, 200, { ok: true, session });
          }
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi CLI Auto-Pilot.' });
        }
      }
      if (req.method === 'POST' && pathname.startsWith('/api/ai-pool/accounts/') && pathname.endsWith('/login')) {
        const id = decodeURIComponent(pathname.slice('/api/ai-pool/accounts/'.length, -'/login'.length));
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const out = await aiPool.autoSetupAndTestAccount(id, { targetEngine: body.targetEngine || '', cloudHub });
          return sendJson(res, 200, { ...out, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname.startsWith('/api/ai-pool/accounts/') && pathname.endsWith('/auto-setup')) {
        const id = decodeURIComponent(pathname.slice('/api/ai-pool/accounts/'.length, -'/auto-setup'.length));
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const out = await aiPool.autoSetupAndTestAccount(id, { targetEngine: body.targetEngine || '', cloudHub });
          return sendJson(res, 200, { ...out, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname.startsWith('/api/ai-pool/accounts/') && pathname.endsWith('/password')) {
        const id = decodeURIComponent(pathname.slice('/api/ai-pool/accounts/'.length, -'/password'.length));
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const out = aiPool.updateAccountPassword(id, {
            newPassword: body.newPassword ?? body.password ?? '',
            twoFaNote: body.twoFaNote
          });
          return sendJson(res, 200, { ...out, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname.startsWith('/api/ai-pool/accounts/') && pathname.endsWith('/app-password')) {
        const id = decodeURIComponent(pathname.slice('/api/ai-pool/accounts/'.length, -'/app-password'.length));
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const out = aiPool.updateAccountAppPassword(id, {
            gmailAppPassword: body.gmailAppPassword ?? body.appPassword ?? '',
            imapHost: body.imapHost,
            imapPort: body.imapPort,
            allowAiOtpRead: body.allowAiOtpRead
          });
          return sendJson(res, 200, { ...out, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }
      if (req.method === 'POST' && pathname.startsWith('/api/ai-pool/accounts/') && pathname.endsWith('/test-connection')) {
        const id = decodeURIComponent(pathname.slice('/api/ai-pool/accounts/'.length, -'/test-connection'.length));
        try {
          const creds = aiPool.getAccountCredentialsForTrustedUse(id);
          const accountPublic = aiPool.getPublicState().cliAccounts.find((a) => a.id === id) || null;
          if (!creds || !accountPublic) {
            return sendJson(res, 404, { ok: false, error: 'Không tìm thấy tài khoản.' });
          }
          const companionResult = await aiPool.testCompanionIntegrations(id, { cloudHub }).catch(() => null);
          const result = await runAccountConnectionTest({
            creds,
            accountPublic,
            cloudHub,
            browserAgent,
            companionResult
          });
          aiPool.recordAccountConnectionTest(id, result);
          return sendJson(res, 200, { ok: true, result, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi kiểm tra kết nối tài khoản.' });
        }
      }
      if (req.method === 'POST' && pathname.startsWith('/api/ai-pool/accounts/') && pathname.endsWith('/credentials')) {
        if (!webCtx.isLocal) {
          return sendJson(res, 403, { error: 'Chỉ cho phép truy xuất thông tin đăng nhập cục bộ trên localhost của máy này.' });
        }
        const id = decodeURIComponent(pathname.slice('/api/ai-pool/accounts/'.length, -'/credentials'.length));
        try {
          return sendJson(res, 200, { ok: true, credentials: aiPool.getDecryptedAccountForLocalSetup(id) });
        } catch (err) {
          return sendJson(res, 404, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/ai-pool/reorder') {
        const body = await readJsonBody(req);
        const state = aiPool.reorderItems({ kind: body.kind, order: body.order });
        return sendJson(res, 200, { ok: true, aiPool: state });
      }
      if (req.method === 'POST' && pathname === '/api/ai-pool/rotation') {
        const body = await readJsonBody(req);
        aiPool.updateRotationSettings(body);
        return sendJson(res, 200, { ok: true, aiPool: aiPool.getPublicState() });
      }
      if (req.method === 'POST' && pathname === '/api/ai-pool/reset-cooldown') {
        aiPool.resetAllCooldowns();
        return sendJson(res, 200, { ok: true, aiPool: aiPool.getPublicState() });
      }
      if (req.method === 'POST' && pathname === '/api/ai-pool/worker-policy') {
        const body = await readJsonBody(req);
        try {
          const workerPolicy = aiPool.updateWorkerPolicy(body);
          const nodes = await getLinkedNodes();
          const reconciled = aiPool.reconcileWorkerLeases(nodes);
          const syncResult = await syncWorkerLeasesToPeers(reconciled.assignments, nodes);
          return sendJson(res, 200, { ok: true, workerPolicy, reconciled, syncResult, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/ai-pool/worker-assignments') {
        const body = await readJsonBody(req);
        try {
          const nodes = await getLinkedNodes();
          const matchNode = nodes.find((n) => n.nodeId === body.nodeId);
          const assignment = aiPool.updateWorkerAssignment(body.nodeId, {
            ...body,
            nodeName: body.nodeName || matchNode?.nodeName || body.nodeId,
            platform: body.platform || matchNode?.platform || ''
          });
          const rec = aiPool.reconcileWorkerLeases(nodes);
          const syncResult = await syncWorkerLeasesToPeers(rec.assignments, nodes, body.nodeId);
          return sendJson(res, 200, { ok: true, assignment, syncResult, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/ai-pool/worker-rotate') {
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const nodes = await getLinkedNodes();
          const rec = aiPool.reconcileWorkerLeases(nodes, {
            forceRotateNodeId: body.reconcileOnly ? '' : (body.nodeId || ''),
            forceRotateAll: Boolean(body.forceAll && !body.reconcileOnly)
          });
          const syncResult = await syncWorkerLeasesToPeers(rec.assignments, nodes, body.nodeId || '');
          return sendJson(res, 200, { ok: true, ...rec, ...syncResult, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/ai-pool/cli-models') {
        const body = await readJsonBody(req);
        try {
          const cliModelPools = aiPool.updateCliModelPool(body.engine, body);
          try {
            const nodes = await getLinkedNodes();
            await syncWorkerLeasesToPeers(aiPool.getWorkerAssignmentsList(nodes), nodes);
          } catch {}
          return sendJson(res, 200, { ok: true, cliModelPools, aiPool: aiPool.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      if (req.method === 'GET' && pathname === '/api/ai-pool/quota-graph') {
        ensureSwarmState(config);
        const activeSwarmId = getActiveSwarmId(config);
        const allNodes = await getLinkedNodes();
        const activeNodes = allNodes.filter((n) => n.isSelf || isNodeInSwarm(config, n.nodeId, activeSwarmId));
        const ecoState = await ecosystem.getPublicState().catch(() => null);
        return sendJson(res, 200, {
          ok: true,
          quotaGraph: aiPool.buildCliQuotaGraph({ nodes: activeNodes, ecosystemState: ecoState })
        });
      }

      // =========================================================
      // 2.1B. EXTERNAL API GATEWAY MANAGEMENT (/api/ext-api/*)
      // =========================================================
      const syncSwarmKeyToPeers = async (action, payload = {}) => {
        const activeSwarmId = getActiveSwarmId(config);
        const allNodes = await getLinkedNodes();
        const peers = allNodes.filter((n) => !n.isSelf && n.online && (!activeSwarmId || isNodeInSwarm(config, n.nodeId, activeSwarmId)));
        if (peers.length === 0) return { syncedCount: 0, attemptedCount: 0 };
        const results = await Promise.allSettled(
          peers.map(async (p) => {
            const resolved = findLinkedTarget(p.nodeId, null);
            if (!resolved || resolved.isSelf) return false;
            const r = await peerFetch(resolved, '/api/ext-api/sync-key', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
              body: JSON.stringify({ action, ...payload }),
              signal: AbortSignal.timeout(5000)
            });
            return r.ok;
          })
        );
        const syncedCount = results.filter((x) => x.status === 'fulfilled' && x.value === true).length;
        return { syncedCount, attemptedCount: peers.length };
      };

      if (req.method === 'POST' && pathname === '/api/ext-api/sync-key') {
        const body = await readJsonBody(req).catch(() => ({}));
        const action = String(body.action || '').trim();
        try {
          if (action === 'upsert') {
            const key = externalApi.upsertSyncedKey(body.record);
            return sendJson(res, 200, { ok: true, action, key });
          }
          if (action === 'delete') {
            return sendJson(res, 200, externalApi.deleteSyncedKey(body.keyId || body.id));
          }
          return sendJson(res, 400, { ok: false, error: 'Unsupported sync-key action.' });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }

      if (req.method === 'GET' && pathname === '/api/ext-api/state') {
        const endpoints = await buildExternalApiEndpoints(req);
        return sendJson(res, 200, {
          ok: true,
          nodeId: config.nodeId,
          nodeName: config.nodeName,
          ...externalApi.getPublicState(endpoints)
        });
      }

      if (req.method === 'GET' && pathname === '/api/ext-api/cluster') {
        const endpoints = await buildExternalApiEndpoints(req);
        const localState = externalApi.getPublicState(endpoints);
        const remoteStates = {};
        const peerErrors = {};

        await Promise.all(
          endpoints.machines
            .filter((m) => !m.isSelf && m.online)
            .map(async (m) => {
              try {
                const resolved = findLinkedTarget(m.nodeId, null);
                if (!resolved || resolved.isSelf) return;
                const r = await peerFetch(resolved, '/api/ext-api/state', {
                  headers: { 'x-tunlink-portal-proxy': '1' },
                  signal: AbortSignal.timeout(4500)
                });
                const d = await r.json().catch(() => null);
                if (r.ok && d && Array.isArray(d.keys)) {
                  remoteStates[m.nodeId] = d;
                } else {
                  peerErrors[m.nodeId] = d?.error || `HTTP ${r.status}`;
                }
              } catch (err) {
                peerErrors[m.nodeId] = err.message || 'Unreachable';
              }
            })
        );

        const rawCombinedKeys = [
          ...localState.keys.map((k) => ({
            ...k,
            ownerNodeId: config.nodeId,
            ownerNodeName: config.nodeName
          }))
        ];
        for (const [peerId, st] of Object.entries(remoteStates)) {
          const machineMeta = endpoints.machines.find((m) => m.nodeId === peerId);
          for (const k of st.keys || []) {
            rawCombinedKeys.push({
              ...k,
              ownerNodeId: peerId,
              ownerNodeName: machineMeta?.nodeName || st.nodeName || peerId
            });
          }
        }

        // Deduplicate keys by id (preferring local node first) & count synced nodes for Swarm keys
        const keyMap = new Map();
        for (const item of rawCombinedKeys) {
          const existing = keyMap.get(item.id);
          if (!existing) {
            keyMap.set(item.id, {
              ...item,
              secretOwnerNodeId: item.hasStoredSecret ? item.ownerNodeId : '',
              syncedNodesCount: 1
            });
          } else {
            existing.syncedNodesCount = (existing.syncedNodesCount || 1) + 1;
            if (!existing.hasStoredSecret && item.hasStoredSecret) {
              existing.hasStoredSecret = true;
              existing.secretOwnerNodeId = item.ownerNodeId;
            }
          }
        }
        const combinedKeys = Array.from(keyMap.values());

        const machineStates = {};
        machineStates[config.nodeId] = {
          nodeId: config.nodeId,
          nodeName: config.nodeName,
          settings: localState.settings,
          keysCount: localState.keys.length,
          nativeSupported: true
        };
        for (const m of endpoints.machines) {
          if (m.isSelf) continue;
          const rs = remoteStates[m.nodeId];
          machineStates[m.nodeId] = {
            nodeId: m.nodeId,
            nodeName: m.nodeName,
            settings: rs?.settings || null,
            keysCount: rs?.keys?.length || 0,
            nativeSupported: Boolean(rs),
            error: peerErrors[m.nodeId] || ''
          };
        }

        return sendJson(res, 200, {
          ok: true,
          hubNodeId: config.nodeId,
          hubNodeName: config.nodeName,
          settings: localState.settings,
          endpoints,
          machineStates,
          keys: combinedKeys,
          recentLogs: localState.recentLogs
        });
      }

      if (req.method === 'POST' && pathname === '/api/ext-api/settings') {
        const body = await readJsonBody(req).catch(() => ({}));
        const targetNodeId = String(body.targetNodeId || '').trim();
        if (targetNodeId && targetNodeId !== config.nodeId) {
          const resolved = findLinkedTarget(targetNodeId, null);
          if (!resolved || resolved.isSelf || !resolved.node?.online) {
            return sendJson(res, 503, { ok: false, error: 'Máy đích hiện đang offline.' });
          }
          const r = await peerFetch(resolved, '/api/ext-api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
            body: JSON.stringify({ ...body, targetNodeId: '' })
          });
          const data = await r.json().catch(() => ({}));
          return sendJson(res, r.status, data);
        }
        const settings = externalApi.updateSettings(body);
        return sendJson(res, 200, { ok: true, settings });
      }

      if (req.method === 'POST' && pathname === '/api/ext-api/keys') {
        const body = await readJsonBody(req).catch(() => ({}));
        const scopeType = body.scopeType === 'swarm' ? 'swarm' : 'machine';
        const targetNodeId = scopeType === 'machine' ? String(body.targetNodeId || config.nodeId).trim() : config.nodeId;
        const endpoints = await buildExternalApiEndpoints(req);
        const targetMachine = endpoints.machines.find((m) => m.nodeId === targetNodeId);

        if (scopeType === 'machine' && targetNodeId !== config.nodeId) {
          const resolved = findLinkedTarget(targetNodeId, null);
          if (resolved && !resolved.isSelf && resolved.node?.online) {
            try {
              const r = await peerFetch(resolved, '/api/ext-api/keys', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
                body: JSON.stringify({
                  ...body,
                  scopeType: 'machine',
                  targetNodeId,
                  targetNodeName: targetMachine?.nodeName || resolved.node?.nodeName || targetNodeId
                }),
                signal: AbortSignal.timeout(8000)
              });
              const d = await r.json().catch(() => null);
              if (r.ok && d?.ok && d?.secret) {
                const useBase = targetMachine?.preferredV1Url || endpoints.swarmV1Url;
                const defaultModel = targetMachine?.models?.[0] || 'auto';
                return sendJson(res, 200, {
                  ...d,
                  ownerNodeId: targetNodeId,
                  ownerNodeName: targetMachine?.nodeName || targetNodeId,
                  snippets: buildIntegrationSnippets({
                    baseUrl: useBase,
                    apiKey: d.secret,
                    model: defaultModel,
                    scopeType: 'machine',
                    nodeName: targetMachine?.nodeName || targetNodeId
                  })
                });
              }
              if (body.fallbackToHubProxy === false) {
                return sendJson(res, r.status || 502, { ok: false, error: d?.error || 'Không tạo được API Key trực tiếp trên máy đích.' });
              }
            } catch {}
          }
          // Fallback: host machine-pinned key on Hub proxy (routes via Hub to targetNodeId)
          const created = externalApi.createKey({
            ...body,
            scopeType: 'machine',
            targetNodeId,
            targetNodeName: targetMachine?.nodeName || targetNodeId,
            hostedOn: 'hub-proxy'
          });
          const useBase = targetMachine?.hubSlotV1Url || endpoints.swarmV1Url;
          return sendJson(res, 200, {
            ok: true,
            hostedOn: 'hub-proxy',
            ownerNodeId: config.nodeId,
            ownerNodeName: config.nodeName,
            ...created,
            snippets: buildIntegrationSnippets({
              baseUrl: endpoints.swarmV1Url,
              apiKey: created.secret,
              model: targetMachine?.models?.[0] || 'auto',
              scopeType: 'machine',
              nodeName: `${targetMachine?.nodeName || targetNodeId} (via Hub)`
            }),
            hubSlotV1Url: useBase
          });
        }

        const created = externalApi.createKey({
          ...body,
          scopeType,
          targetNodeId: scopeType === 'machine' ? config.nodeId : '',
          targetNodeName: scopeType === 'machine' ? config.nodeName : '',
          swarmId: body.swarmId || getActiveSwarmId(config),
          hostedOn: 'local'
        });
        let syncedPeersCount = 0;
        if (scopeType === 'swarm') {
          const rec = externalApi.exportKeyRecordForSync(created.key.id);
          if (rec) {
            const syncRes = await syncSwarmKeyToPeers('upsert', { record: rec });
            syncedPeersCount = syncRes.syncedCount;
          }
        }
        const useBase = scopeType === 'swarm'
          ? endpoints.swarmV1Url
          : (targetMachine?.preferredV1Url || endpoints.swarmV1Url);
        const defaultModel = scopeType === 'swarm'
          ? 'swarm/auto'
          : (targetMachine?.models?.[0] || 'auto');

        return sendJson(res, 200, {
          ok: true,
          hostedOn: 'local',
          ownerNodeId: config.nodeId,
          ownerNodeName: config.nodeName,
          syncedPeersCount,
          ...created,
          snippets: buildIntegrationSnippets({
            baseUrl: useBase,
            apiKey: created.secret,
            model: defaultModel,
            scopeType,
            nodeName: scopeType === 'swarm' ? 'Swarm' : config.nodeName
          })
        });
      }

      if (req.method === 'POST' && pathname.startsWith('/api/ext-api/keys/') && pathname.endsWith('/toggle')) {
        const id = decodeURIComponent(pathname.slice('/api/ext-api/keys/'.length, -'/toggle'.length));
        const body = await readJsonBody(req).catch(() => ({}));
        const ownerNodeId = String(body.ownerNodeId || '').trim();
        if (ownerNodeId && ownerNodeId !== config.nodeId) {
          const resolved = findLinkedTarget(ownerNodeId, null);
          if (!resolved || resolved.isSelf || !resolved.node?.online) {
            return sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' });
          }
          const r = await peerFetch(resolved, `/api/ext-api/keys/${encodeURIComponent(id)}/toggle`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
            body: JSON.stringify({ enabled: body.enabled })
          });
          return sendJson(res, r.status, await r.json().catch(() => ({})));
        }
        try {
          const key = externalApi.toggleKey(id, body.enabled);
          if (key.scopeType === 'swarm') {
            const rec = externalApi.exportKeyRecordForSync(id);
            if (rec) await syncSwarmKeyToPeers('upsert', { record: rec });
          }
          return sendJson(res, 200, { ok: true, key });
        } catch (err) {
          return sendJson(res, 404, { ok: false, error: err.message });
        }
      }

      if (req.method === 'POST' && pathname.startsWith('/api/ext-api/keys/') && pathname.endsWith('/rename')) {
        const id = decodeURIComponent(pathname.slice('/api/ext-api/keys/'.length, -'/rename'.length));
        const body = await readJsonBody(req).catch(() => ({}));
        const newName = String(body.name || '').trim();
        if (!newName) return sendJson(res, 400, { ok: false, error: 'Tên API Key không được để trống.' });
        const ownerNodeId = String(body.ownerNodeId || '').trim();
        if (ownerNodeId && ownerNodeId !== config.nodeId) {
          const resolved = findLinkedTarget(ownerNodeId, null);
          if (!resolved || resolved.isSelf || !resolved.node?.online) {
            return sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' });
          }
          const r = await peerFetch(resolved, `/api/ext-api/keys/${encodeURIComponent(id)}/rename`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
            timeoutMs: 8000,
            body: JSON.stringify({ name: newName })
          });
          return sendJson(res, r.status, await readJsonSafe(r));
        }
        try {
          const key = externalApi.renameKey(id, newName);
          if (key.scopeType === 'swarm') {
            const rec = externalApi.exportKeyRecordForSync(id);
            if (rec) await syncSwarmKeyToPeers('upsert', { record: rec });
          }
          return sendJson(res, 200, { ok: true, key });
        } catch (err) {
          const status = /trống/i.test(err.message) ? 400 : 404;
          return sendJson(res, status, { ok: false, error: err.message });
        }
      }

      if (req.method === 'POST' && pathname.startsWith('/api/ext-api/keys/') && pathname.endsWith('/routing')) {
        const id = decodeURIComponent(pathname.slice('/api/ext-api/keys/'.length, -'/routing'.length));
        const body = await readJsonBody(req).catch(() => ({}));
        const routingMode = String(body.routingMode || 'auto').trim();
        const ownerNodeId = String(body.ownerNodeId || '').trim();
        if (ownerNodeId && ownerNodeId !== config.nodeId) {
          const resolved = findLinkedTarget(ownerNodeId, null);
          if (!resolved || resolved.isSelf || !resolved.node?.online) {
            return sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' });
          }
          const r = await peerFetch(resolved, `/api/ext-api/keys/${encodeURIComponent(id)}/routing`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
            timeoutMs: 8000,
            body: JSON.stringify({ routingMode })
          });
          return sendJson(res, r.status, await readJsonSafe(r));
        }
        try {
          const key = externalApi.updateRoutingMode(id, routingMode);
          if (key.scopeType === 'swarm') {
            const rec = externalApi.exportKeyRecordForSync(id);
            if (rec) await syncSwarmKeyToPeers('upsert', { record: rec });
          }
          return sendJson(res, 200, { ok: true, key });
        } catch (err) {
          return sendJson(res, 404, { ok: false, error: err.message });
        }
      }

      if (req.method === 'POST' && pathname.startsWith('/api/ext-api/keys/') && pathname.endsWith('/target')) {
        const id = decodeURIComponent(pathname.slice('/api/ext-api/keys/'.length, -'/target'.length));
        const body = await readJsonBody(req).catch(() => ({}));
        const ownerNodeId = String(body.ownerNodeId || '').trim();
        const patch = {
          engine: body.engine !== undefined ? String(body.engine || '') : undefined,
          model: body.model !== undefined ? String(body.model || '') : undefined,
          nodeId: body.nodeId !== undefined ? String(body.nodeId || '') : undefined
        };
        if (ownerNodeId && ownerNodeId !== config.nodeId) {
          const resolved = findLinkedTarget(ownerNodeId, null);
          if (!resolved || resolved.isSelf || !resolved.node?.online) {
            return sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' });
          }
          const r = await peerFetch(resolved, `/api/ext-api/keys/${encodeURIComponent(id)}/target`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
            timeoutMs: 8000,
            body: JSON.stringify(patch)
          });
          return sendJson(res, r.status, await readJsonSafe(r));
        }
        try {
          const key = externalApi.updateKeyTarget(id, patch);
          if (key.scopeType === 'swarm') {
            const rec = externalApi.exportKeyRecordForSync(id);
            if (rec) await syncSwarmKeyToPeers('upsert', { record: rec });
          }
          return sendJson(res, 200, { ok: true, key });
        } catch (err) {
          return sendJson(res, 404, { ok: false, error: err.message });
        }
      }

      if (req.method === 'POST' && pathname.startsWith('/api/ext-api/keys/') && pathname.endsWith('/rotate')) {
        const id = decodeURIComponent(pathname.slice('/api/ext-api/keys/'.length, -'/rotate'.length));
        const body = await readJsonBody(req).catch(() => ({}));
        const ownerNodeId = String(body.ownerNodeId || '').trim();
        const endpoints = await buildExternalApiEndpoints(req);
        if (ownerNodeId && ownerNodeId !== config.nodeId) {
          const resolved = findLinkedTarget(ownerNodeId, null);
          if (!resolved || resolved.isSelf || !resolved.node?.online) {
            return sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' });
          }
          const r = await peerFetch(resolved, `/api/ext-api/keys/${encodeURIComponent(id)}/rotate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
            body: JSON.stringify({})
          });
          const d = await r.json().catch(() => ({}));
          if (r.ok && d.secret) {
            const m = endpoints.machines.find((x) => x.nodeId === ownerNodeId);
            d.snippets = buildIntegrationSnippets({
              baseUrl: m?.preferredV1Url || endpoints.swarmV1Url,
              apiKey: d.secret,
              model: m?.models?.[0] || 'auto',
              scopeType: 'machine',
              nodeName: m?.nodeName || ownerNodeId
            });
          }
          return sendJson(res, r.status, d);
        }
        try {
          const out = externalApi.rotateKey(id);
          if (out.key.scopeType === 'swarm') {
            const rec = externalApi.exportKeyRecordForSync(id);
            if (rec) await syncSwarmKeyToPeers('upsert', { record: rec });
          }
          const m = out.key.scopeType === 'machine'
            ? endpoints.machines.find((x) => x.nodeId === out.key.targetNodeId)
            : null;
          const useBase = out.key.scopeType === 'swarm' || out.key.hostedOn === 'hub-proxy'
            ? endpoints.swarmV1Url
            : (m?.preferredV1Url || endpoints.swarmV1Url);
          return sendJson(res, 200, {
            ok: true,
            ...out,
            snippets: buildIntegrationSnippets({
              baseUrl: useBase,
              apiKey: out.secret,
              model: out.key.scopeType === 'swarm' ? 'swarm/auto' : (m?.models?.[0] || 'auto'),
              scopeType: out.key.scopeType,
              nodeName: m?.nodeName || out.key.targetNodeName || config.nodeName
            })
          });
        } catch (err) {
          return sendJson(res, 404, { ok: false, error: err.message });
        }
      }

      if (req.method === 'DELETE' && pathname.startsWith('/api/ext-api/keys/')) {
        const id = decodeURIComponent(pathname.slice('/api/ext-api/keys/'.length));
        const ownerNodeId = String(url.searchParams.get('ownerNodeId') || '').trim();
        if (ownerNodeId && ownerNodeId !== config.nodeId) {
          const resolved = findLinkedTarget(ownerNodeId, null);
          if (!resolved || resolved.isSelf || !resolved.node?.online) {
            return sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' });
          }
          const r = await peerFetch(resolved, `/api/ext-api/keys/${encodeURIComponent(id)}`, {
            method: 'DELETE',
            headers: { 'x-tunlink-portal-proxy': '1' }
          });
          return sendJson(res, r.status, await r.json().catch(() => ({})));
        }
        try {
          const existingKey = externalApi.getKeyById(id);
          const delOut = externalApi.deleteKey(id);
          if (existingKey?.scopeType === 'swarm') {
            await syncSwarmKeyToPeers('delete', { keyId: id });
          }
          return sendJson(res, 200, delOut);
        } catch (err) {
          return sendJson(res, 404, { ok: false, error: err.message });
        }
      }

      const revealSecretFromOnlinePeers = async (keyId, endpoints, skipNodeIds = new Set()) => {
        for (const m of endpoints?.machines || []) {
          if (!m || m.isSelf || !m.online || skipNodeIds.has(m.nodeId)) continue;
          const resolved = findLinkedTarget(m.nodeId, null);
          if (!resolved || resolved.isSelf || !resolved.node?.online) continue;
          try {
            const r = await peerFetch(resolved, `/api/ext-api/keys/${encodeURIComponent(keyId)}/reveal`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
              timeoutMs: 5000,
              body: JSON.stringify({ noPeerFallback: true })
            });
            const d = await readJsonSafe(r);
            if (r.ok && d?.secret) {
              return { secret: d.secret, key: d.key || null };
            }
          } catch {}
        }
        return null;
      };

      if (req.method === 'POST' && pathname.startsWith('/api/ext-api/keys/') && pathname.endsWith('/reveal')) {
        const id = decodeURIComponent(pathname.slice('/api/ext-api/keys/'.length, -'/reveal'.length));
        const body = await readJsonBody(req).catch(() => ({}));
        const ownerNodeId = String(body.ownerNodeId || '').trim();
        const endpoints = await buildExternalApiEndpoints(req);
        if (ownerNodeId && ownerNodeId !== config.nodeId) {
          const resolved = findLinkedTarget(ownerNodeId, null);
          if (!resolved || resolved.isSelf || !resolved.node?.online) {
            return sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' });
          }
          const r = await peerFetch(resolved, `/api/ext-api/keys/${encodeURIComponent(id)}/reveal`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
            timeoutMs: 8000,
            body: JSON.stringify({ noPeerFallback: Boolean(body.noPeerFallback) })
          });
          const d = await readJsonSafe(r);
          if (r.ok && !d.secret && !body.noPeerFallback) {
            const localRev = (() => {
              try { return externalApi.revealKeySecret(id); } catch { return null; }
            })();
            const peerRev = localRev?.secret ? localRev : await revealSecretFromOnlinePeers(id, endpoints, new Set([ownerNodeId]));
            if (peerRev?.secret) {
              d.secret = peerRev.secret;
              d.hasStoredSecret = true;
            }
          }
          if (r.ok && d.key) {
            const m = d.key.scopeType === 'machine'
              ? endpoints.machines.find((x) => x.nodeId === d.key.targetNodeId || x.nodeId === ownerNodeId)
              : null;
            const useBase = d.key.scopeType === 'swarm' || d.key.hostedOn === 'hub-proxy'
              ? endpoints.swarmV1Url
              : (m?.preferredV1Url || endpoints.swarmV1Url);
            d.snippets = buildIntegrationSnippets({
              baseUrl: useBase,
              apiKey: d.secret || '<YOUR_API_KEY>',
              model: d.key.scopeType === 'swarm' ? 'swarm/auto' : (m?.models?.[0] || 'auto'),
              scopeType: d.key.scopeType,
              nodeName: m?.nodeName || d.key.targetNodeName || ownerNodeId
            });
          }
          return sendJson(res, r.status, d);
        }
        try {
          const revealed = externalApi.revealKeySecret(id);
          if (!revealed.secret && !body.noPeerFallback) {
            const peerRev = await revealSecretFromOnlinePeers(id, endpoints);
            if (peerRev?.secret) {
              revealed.secret = peerRev.secret;
              revealed.hasStoredSecret = true;
            }
          }
          const m = revealed.key.scopeType === 'machine'
            ? endpoints.machines.find((x) => x.nodeId === revealed.key.targetNodeId)
            : null;
          const useBase = revealed.key.scopeType === 'swarm' || revealed.key.hostedOn === 'hub-proxy'
            ? endpoints.swarmV1Url
            : (m?.preferredV1Url || endpoints.swarmV1Url);
          return sendJson(res, 200, {
            ok: true,
            ...revealed,
            snippets: buildIntegrationSnippets({
              baseUrl: useBase,
              apiKey: revealed.secret || '<YOUR_API_KEY>',
              model: revealed.key.scopeType === 'swarm' ? 'swarm/auto' : (m?.models?.[0] || 'auto'),
              scopeType: revealed.key.scopeType,
              nodeName: m?.nodeName || revealed.key.targetNodeName || config.nodeName
            })
          });
        } catch (err) {
          return sendJson(res, 404, { ok: false, error: err.message });
        }
      }

      if (req.method === 'POST' && pathname.startsWith('/api/ext-api/keys/') && pathname.endsWith('/test')) {
        const id = decodeURIComponent(pathname.slice('/api/ext-api/keys/'.length, -'/test'.length));
        const body = await readJsonBody(req).catch(() => ({}));
        const ownerNodeId = String(body.ownerNodeId || '').trim();
        if (ownerNodeId && ownerNodeId !== config.nodeId) {
          const resolved = findLinkedTarget(ownerNodeId, null);
          if (!resolved || resolved.isSelf || !resolved.node?.online) {
            return sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' });
          }
          const r = await peerFetch(resolved, `/api/ext-api/keys/${encodeURIComponent(id)}/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
            body: JSON.stringify({})
          });
          return sendJson(res, r.status, await r.json().catch(() => ({})));
        }
        const key = externalApi.getKeyById(id);
        if (!key) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy API Key.' });
        const t0 = Date.now();
        const allNodes = await getLinkedNodes();
        const { nodeToSlot } = syncNodeSlots(config, saveConfig);
        const list = externalApi.listModelsForKey(key, {
          config,
          linkedNodes: allNodes,
          nodeToSlot,
          aiPoolState: aiPool.getPublicState()
        });
        const eligible = externalApi.getEligibleNodesForKey(key, { config, linkedNodes: allNodes });
        let hasStoredSecret = false;
        let secretVerified = null;
        try {
          const revealed = externalApi.revealKeySecret(id);
          hasStoredSecret = Boolean(revealed.secret);
          if (revealed.secret && key.keyHash) {
            const actualHash = crypto.createHash('sha256').update(revealed.secret, 'utf8').digest('hex');
            secretVerified = actualHash === key.keyHash;
          }
        } catch {}
        return sendJson(res, 200, {
          ok: true,
          latencyMs: Date.now() - t0,
          hasStoredSecret,
          secretVerified,
          eligibleNodesCount: eligible.length,
          modelsCount: list.data.length,
          sampleModels: list.data.slice(0, 8).map((m) => m.id)
        });
      }

      if (req.method === 'POST' && pathname === '/api/ext-api/snippets') {
        const body = await readJsonBody(req).catch(() => ({}));
        const endpoints = await buildExternalApiEndpoints(req);
        const keyId = String(body.keyId || '').trim();
        const ownerNodeId = String(body.ownerNodeId || '').trim();
        let resolvedApiKey = String(body.apiKey || '').trim();
        let resolvedKeyObj = null;

        if ((!resolvedApiKey || resolvedApiKey === '<YOUR_API_KEY>') && keyId) {
          const triedNodes = new Set();
          if (ownerNodeId && ownerNodeId !== config.nodeId) {
            triedNodes.add(ownerNodeId);
            const resolved = findLinkedTarget(ownerNodeId, null);
            if (resolved && !resolved.isSelf && resolved.node?.online) {
              try {
                const r = await peerFetch(resolved, `/api/ext-api/keys/${encodeURIComponent(keyId)}/reveal`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'x-tunlink-portal-proxy': '1' },
                  timeoutMs: 6000,
                  body: JSON.stringify({ noPeerFallback: true })
                });
                const d = await readJsonSafe(r);
                if (r.ok && d.secret) {
                  resolvedApiKey = d.secret;
                  resolvedKeyObj = d.key || null;
                }
              } catch {}
            }
          }
          if (!resolvedApiKey || resolvedApiKey === '<YOUR_API_KEY>') {
            try {
              const rev = externalApi.revealKeySecret(keyId);
              if (rev.secret) resolvedApiKey = rev.secret;
              if (!resolvedKeyObj) resolvedKeyObj = rev.key;
            } catch {}
          }
          if (!resolvedApiKey || resolvedApiKey === '<YOUR_API_KEY>') {
            const peerRev = await revealSecretFromOnlinePeers(keyId, endpoints, triedNodes);
            if (peerRev?.secret) {
              resolvedApiKey = peerRev.secret;
              if (!resolvedKeyObj && peerRev.key) resolvedKeyObj = peerRev.key;
            }
          }
        }

        const scopeType = (resolvedKeyObj?.scopeType || body.scopeType) === 'machine' ? 'machine' : 'swarm';
        const targetNodeId = resolvedKeyObj?.targetNodeId || body.targetNodeId;
        const m = scopeType === 'machine'
          ? endpoints.machines.find((x) => x.nodeId === targetNodeId)
          : null;
        const baseUrl = body.baseUrl || (scopeType === 'swarm' || resolvedKeyObj?.hostedOn === 'hub-proxy'
          ? endpoints.swarmV1Url
          : (m?.preferredV1Url || endpoints.swarmV1Url));
        const model = body.model || (scopeType === 'swarm' ? 'swarm/auto' : (m?.models?.[0] || 'auto'));
        const finalKey = (resolvedApiKey && resolvedApiKey !== '<YOUR_API_KEY>') ? resolvedApiKey : '<YOUR_API_KEY>';
        const hasRealSecret = finalKey !== '<YOUR_API_KEY>';
        return sendJson(res, 200, {
          ok: true,
          secret: hasRealSecret ? finalKey : '',
          hasStoredSecret: hasRealSecret,
          snippets: buildIntegrationSnippets({
            baseUrl,
            apiKey: finalKey,
            model,
            scopeType,
            nodeName: m?.nodeName || resolvedKeyObj?.targetNodeName || config.nodeName
          })
        });
      }

      // =========================================================
      // 2.1C. CUSTOMIZATION STUDIO & SANDBOXED EXTENSIONS (/api/customizations*)
      // =========================================================
      if (pathname === '/api/customizations' || pathname.startsWith('/api/customizations/')) {
        const sendCustomErr = (err) =>
          sendJson(res, err?.statusCode || 400, {
            ok: false,
            blocked: Array.isArray(err?.violations) && err.violations.length > 0,
            code: err?.code || 'CUSTOMIZATION_ERROR',
            error: err?.message || 'Lỗi xử lý Tùy biến.',
            violations: Array.isArray(err?.violations) ? err.violations : []
          });

        if (req.method === 'GET' && pathname === '/api/customizations') {
          return sendJson(res, 200, customizations.getPublicState());
        }
        try {
          if (req.method === 'POST' && pathname === '/api/customizations/toggle') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, customizations.setEnabled(body.enabled));
          }
          if (req.method === 'POST' && pathname === '/api/customizations/branding') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, customizations.updateBrandingAndCss(body));
          }
          if (req.method === 'POST' && pathname === '/api/customizations/plugins') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, customizations.upsertPlugin(body));
          }
          if (req.method === 'POST' && pathname === '/api/customizations/plugins/install-template') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, customizations.installTemplate(body.templateId));
          }
          if (req.method === 'DELETE' && pathname.startsWith('/api/customizations/plugins/')) {
            const pluginId = decodeURIComponent(pathname.slice('/api/customizations/plugins/'.length));
            return sendJson(res, 200, customizations.deletePlugin(pluginId));
          }
          if (req.method === 'POST' && pathname === '/api/customizations/actions') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, customizations.upsertQuickAction(body));
          }
          if (req.method === 'DELETE' && pathname.startsWith('/api/customizations/actions/')) {
            const actionId = decodeURIComponent(pathname.slice('/api/customizations/actions/'.length));
            return sendJson(res, 200, customizations.deleteQuickAction(actionId));
          }
          if (req.method === 'POST' && pathname === '/api/customizations/validate') {
            const body = await readJsonBody(req);
            const check = customizations.validateDraft(body);
            return sendJson(res, 200, {
              ok: check.ok,
              blocked: !check.ok,
              violations: check.violations || []
            });
          }
          if (req.method === 'POST' && pathname === '/api/customizations/ai-build') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, await customizations.buildPluginWithAi(body));
          }
          if (req.method === 'POST' && pathname === '/api/customizations/import') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, customizations.importBundle(body));
          }
          if (req.method === 'POST' && pathname === '/api/customizations/reset') {
            return sendJson(res, 200, customizations.resetAll());
          }
        } catch (err) {
          return sendCustomErr(err);
        }
      }

      // =========================================================
      // 2.1D. USER GUIDE & LOCAL AI DOC WRITER (/api/guide*)
      // =========================================================
      if (pathname === '/api/guide' || pathname.startsWith('/api/guide/')) {
        const readGuideState = () => {
          const exists = fs.existsSync(GUIDE_FILE_PATH);
          const content = exists ? fs.readFileSync(GUIDE_FILE_PATH, 'utf8') : '';
          const stat = exists ? fs.statSync(GUIDE_FILE_PATH) : null;
          return {
            ok: true,
            path: 'docs/USER_GUIDE.md',
            content,
            exists,
            updatedAt: stat ? stat.mtime.toISOString() : null,
            sizeBytes: Buffer.byteLength(content, 'utf8'),
            appVersion: APP_VERSION,
            libraryCount: getGuideLibrary(APP_VERSION).count,
            defaultModel: config.leadAi?.model || config.activeModel || ''
          };
        };

        const writeGuideAtomically = (text) => {
          const dir = path.dirname(GUIDE_FILE_PATH);
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          const tmpFile = `${GUIDE_FILE_PATH}.tmp-${process.pid}-${Date.now()}`;
          fs.writeFileSync(tmpFile, text, 'utf8');
          fs.renameSync(tmpFile, GUIDE_FILE_PATH);
        };

        if (req.method === 'GET' && pathname === '/api/guide/library') {
          return sendJson(res, 200, getGuideLibrary(APP_VERSION));
        }

        if (req.method === 'POST' && pathname === '/api/guide/sync-library') {
          const syncRes = syncGuideDocWithLibrary(GUIDE_FILE_PATH, APP_VERSION, { force: true });
          return sendJson(res, syncRes.ok ? 200 : 500, {
            ...syncRes,
            state: readGuideState()
          });
        }

        if (req.method === 'GET' && pathname === '/api/guide') {
          // Startup already syncs the doc with the guide library. A GET must not rewrite the
          // user's file: that made every read mutate docs/USER_GUIDE.md and broke save/read round-trips.
          return sendJson(res, 200, readGuideState());
        }

        if ((req.method === 'PUT' || req.method === 'POST') && pathname === '/api/guide') {
          const body = await readJsonBody(req);
          if (typeof body.content !== 'string') {
            return sendJson(res, 400, { ok: false, error: 'Thiếu trường content (chuỗi Markdown).' });
          }
          if (Buffer.byteLength(body.content, 'utf8') > 512 * 1024) {
            return sendJson(res, 400, { ok: false, error: 'Nội dung hướng dẫn vượt quá giới hạn 512 KB.' });
          }
          const secretCheck = checkTextForSecrets(body.content);
          if (!secretCheck.ok) {
            return sendJson(res, 400, {
              ok: false,
              code: 'SECRET_DETECTED',
              error: `Phát hiện thông tin nhạy cảm (${secretCheck.secretName}) trong tài liệu — đã chặn lưu để bảo vệ hệ thống.`
            });
          }
          writeGuideAtomically(body.content);
          return sendJson(res, 200, readGuideState());
        }

        if (req.method === 'POST' && pathname === '/api/guide/generate') {
          const body = await readJsonBody(req);
          const customPrompt = String(body.prompt || '').trim();
          const requestedModel = String(body.model || config.leadAi?.model || config.activeModel || '').trim();
          const builtPrompt = [
            'Bạn là trợ lý kỹ thuật viết tài liệu cho phần mềm TunLink v5 (Cổng Website Đa Máy, Điều khiển từ xa, AI Swarm, Workflow, Test Local AI Model, Liên minh Swarm, API ngoài /v1, Cloud Backup & Tùy biến Studio).',
            'Hãy viết tài liệu Markdown tiếng Việt rõ ràng, dễ hiểu, có mục lục/tiêu đề chuẩn (##, ###), bảng hoặc ví dụ lệnh thực tế.',
            'TUYỆT ĐỐI KHÔNG bịa hay chèn bất kỳ API key, mật khẩu, mã PIN hay secret thật nào.',
            '',
            customPrompt || 'Hãy viết toàn bộ Hướng dẫn sử dụng từ A-Z và mô tả chi tiết từng tính năng của TunLink.'
          ].join('\n');

          try {
            const aiRes = await swarm.callNodeAi({
              targetNodeId: config.leadAi?.nodeId || config.nodeId,
              engine: 'local-ai',
              model: requestedModel,
              prompt: builtPrompt
            });
            const draft = String(typeof aiRes === 'string' ? aiRes : (aiRes?.reply || aiRes?.text || '')).trim();
            if (!draft) {
              return sendJson(res, 503, { ok: false, error: 'Local AI chưa trả về nội dung.' });
            }
            const secretCheck = checkTextForSecrets(draft);
            if (!secretCheck.ok) {
              return sendJson(res, 400, {
                ok: false,
                code: 'SECRET_DETECTED',
                error: `Bản nháp AI chứa chuỗi nhạy cảm (${secretCheck.secretName}) nên không thể lưu.`
              });
            }
            const autoSave = Boolean(body.autoSave);
            if (autoSave) {
              writeGuideAtomically(draft);
            }
            return sendJson(res, 200, {
              ok: true,
              draft,
              saved: autoSave,
              modelUsed: aiRes?.model || requestedModel || 'local-ai',
              state: autoSave ? readGuideState() : null
            });
          } catch (err) {
            return sendJson(res, 503, {
              ok: false,
              error: err?.message || 'Không gọi được Local AI trên node hiện tại.'
            });
          }
        }
      }

      if (req.method === 'POST' && pathname === '/api/ai-pool/quota-graph/probe') {
        clearCliDetectCache();
        await Promise.all([
          detectAllAiClis(true).catch(() => null),
          aiPool.probeAllCliQuotas().catch(() => null)
        ]);
        ensureSwarmState(config);
        const activeSwarmId = getActiveSwarmId(config);
        const allNodes = await getLinkedNodes();
        const activeNodes = allNodes.filter((n) => n.isSelf || isNodeInSwarm(config, n.nodeId, activeSwarmId));
        const ecoState = await ecosystem.getPublicState(true).catch(() => null);
        return sendJson(res, 200, {
          ok: true,
          quotaGraph: aiPool.buildCliQuotaGraph({ nodes: activeNodes, ecosystemState: ecoState }),
          aiPool: aiPool.getPublicState()
        });
      }

      if (req.method === 'POST' && pathname === '/api/ai-pool/probe-all-channels') {
        try {
          const allNodes = await getLinkedNodes();
          const ecoState = await ecosystem.getPublicState(true).catch(() => null);
          const rec = aiPool.reconcileWorkerLeases(allNodes);
          if (rec.changed) {
            await syncWorkerLeasesToPeers(rec.assignments, allNodes).catch(() => {});
          }
          await Promise.all([
            detectAllAiClis(true).catch(() => null),
            aiPool.probeAllCliQuotas().catch(() => null)
          ]);
          const refreshedNodes = await getLinkedNodes();
          const poolPub = aiPool.getPublicState();
          const qGraph = aiPool.buildCliQuotaGraph({ nodes: refreshedNodes, ecosystemState: ecoState });
          const results = [];

          for (const n of refreshedNodes) {
            if (!n || n.deviceType === 'browser') continue;
            if (!n.online) {
              matrix.recordChannelSignal(n.nodeId, 'machine', {
                status: 'no-signal',
                error: 'Máy đang offline',
                hint: 'Kiểm tra nguồn máy, mạng LAN hoặc dịch vụ TunLink.'
              });
              continue;
            }
            if (n.strata?.available) {
              matrix.recordChannelSignal(n.nodeId, 'strata-ai', { status: 'ok', engine: 'strata', model: n.strata.activeModel || 'auto' });
            } else if (n.preferredLocalEngine === 'strata' && !n.strata?.starting) {
              matrix.recordChannelSignal(n.nodeId, 'strata-ai', {
                status: 'no-signal',
                error: 'Strata AI (:11435) chưa mở tín hiệu',
                hint: 'Bấm "▶️ Bật Strata" hoặc chuyển sang Ollama / External API.'
              });
            } else if (n.preferredLocalEngine !== 'strata') {
              matrix.recordChannelSignal(n.nodeId, 'strata-ai', { status: 'ok', engine: 'strata', model: 'standby' });
            }
            if (n.basalt?.available) {
              matrix.recordChannelSignal(n.nodeId, 'basalt-ai', { status: 'ok', engine: 'basalt', model: n.basalt.activeModel || 'auto' });
            } else if (n.preferredLocalEngine === 'basalt' && !n.basalt?.starting) {
              matrix.recordChannelSignal(n.nodeId, 'basalt-ai', {
                status: 'no-signal',
                error: 'Basalt AI (:11436) chưa mở tín hiệu',
                hint: 'Bấm "▶️ Bật Basalt" hoặc chuyển sang Ollama / External API.'
              });
            } else if (n.preferredLocalEngine !== 'basalt') {
              matrix.recordChannelSignal(n.nodeId, 'basalt-ai', { status: 'ok', engine: 'basalt', model: 'standby' });
            }
            if (n.ollama?.available) {
              matrix.recordChannelSignal(n.nodeId, 'local-ai', { status: 'ok', engine: 'local-ai', model: n.activeModel || '' });
            } else if (n.preferredLocalEngine === 'ollama') {
              matrix.recordChannelSignal(n.nodeId, 'local-ai', {
                status: 'no-signal',
                error: 'Ollama (:11434) chưa có tín hiệu',
                hint: 'Khởi động Ollama trên máy này.'
              });
            } else if (
              n.strata?.available ||
              n.basalt?.available ||
              n.preferredLocalEngine === 'strata' ||
              n.preferredLocalEngine === 'basalt' ||
              n.preferredLocalEngine === 'none'
            ) {
              matrix.recordChannelSignal(n.nodeId, 'local-ai', { status: 'ok', engine: 'local-ai', model: 'standby' });
            }
          }

          for (const p of poolPub.apiProviders || []) {
            if (!p || p.enabled === false) continue;
            const targetId = p.assignedNodeId || config.nodeId;
            if (p.inCooldown) {
              matrix.recordChannelSignal(targetId, `api:${String(p.provider || 'custom').toLowerCase()}`, {
                status: 'no-signal',
                error: p.lastError || `${p.name} đang cooldown / hết quota`,
                hint: 'Chờ hết cooldown hoặc thêm key dự phòng.'
              });
            } else if (p.hasKey === false && p.provider !== 'custom' && p.provider !== 'strata') {
              matrix.recordChannelSignal(targetId, `api:${String(p.provider || 'custom').toLowerCase()}`, {
                status: 'no-signal',
                error: `${p.name} thiếu API Key`,
                hint: 'Nhập API Key ở tab API & Xoay vòng.'
              });
            } else {
              matrix.recordChannelSignal(targetId, `api:${String(p.provider || 'custom').toLowerCase()}`, { status: 'ok', engine: 'external-api', model: p.model });
            }
            results.push({ id: p.id, name: p.name, provider: p.provider, ok: !p.inCooldown && (p.hasKey || p.provider === 'strata' || p.provider === 'custom') });
          }

          const liveMatrix = matrix.getSnapshot(refreshedNodes, poolPub, buildMatrixExtras(refreshedNodes, ecoState));
          return sendJson(res, 200, {
            ok: true,
            reassigned: Boolean(rec.changed),
            assignmentsCount: (rec.assignments || []).length,
            results,
            quotaGraph: qGraph,
            signalAlerts: liveMatrix.signalAlerts || [],
            liveMatrix
          });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi kiểm tra tín hiệu các kênh AI.' });
        }
      }

      // =========================================================
      // Built-in Local Disk / Partition WebDAV NAS Host (/api/cloud/nas/host/*)
      // =========================================================
      if (req.method === 'GET' && pathname === '/api/cloud/nas/host/disks') {
        const refresh = url.searchParams.get('refresh') === '1';
        const { nodeToSlot } = syncNodeSlots(config, null);
        const baseUrls = nasHost.getShareBaseUrls();
        return sendJson(res, 200, {
          ok: true,
          nodeId: config.nodeId,
          nodeName: config.nodeName || os.hostname(),
          platform: process.platform,
          slot: nodeToSlot[config.nodeId] || 1,
          ...baseUrls,
          disks: nasHost.scanLocalDisks({ refresh }),
          shares: nasHost.listShares()
        });
      }
      if (req.method === 'GET' && pathname === '/api/cloud/nas/host/shares') {
        const { nodeToSlot } = syncNodeSlots(config, null);
        const baseUrls = nasHost.getShareBaseUrls();
        return sendJson(res, 200, {
          ok: true,
          nodeId: config.nodeId,
          nodeName: config.nodeName || os.hostname(),
          slot: nodeToSlot[config.nodeId] || 1,
          ...baseUrls,
          shares: nasHost.listShares()
        });
      }
      if (req.method === 'POST' && pathname === '/api/cloud/nas/host/shares') {
        const body = await readJsonBody(req);
        try {
          const out = nasHost.upsertShare(body);
          let swarmSync = null;
          if (body.syncNow !== false && out.drive?.syncToSwarm !== false) {
            swarmSync = await syncNasConfigToPeers().catch(() => null);
          }
          return sendJson(res, 200, {
            ...out,
            swarmSync,
            shares: nasHost.listShares(),
            disks: nasHost.scanLocalDisks(),
            cloudHub: await cloudHub.getPublicState()
          });
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'NAS_ERROR', error: err.message });
        }
      }
      if (pathname.startsWith('/api/cloud/nas/host/shares/')) {
        const rest = pathname.slice('/api/cloud/nas/host/shares/'.length);
        const parts = rest.split('/').filter(Boolean);
        const shareId = decodeURIComponent(parts[0] || '');
        const action = parts[1] || '';
        try {
          if (req.method === 'DELETE' && !action) {
            const removeHubDrive = url.searchParams.get('removeHubDrive') !== '0';
            const out = nasHost.deleteShare(shareId, { removeHubDrive });
            return sendJson(res, 200, {
              ...out,
              shares: nasHost.listShares(),
              disks: nasHost.scanLocalDisks(),
              cloudHub: await cloudHub.getPublicState()
            });
          }
          if (req.method === 'POST' && action === 'toggle') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = nasHost.toggleShare(shareId, body);
            return sendJson(res, 200, {
              ...out,
              shares: nasHost.listShares(),
              disks: nasHost.scanLocalDisks(),
              cloudHub: await cloudHub.getPublicState()
            });
          }
          if (req.method === 'POST' && action === 'reveal-credentials') {
            return sendJson(res, 200, nasHost.revealCredentials(shareId));
          }
          if (req.method === 'POST' && action === 'rotate-password') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = nasHost.rotatePassword(shareId, body.password || '');
            let swarmSync = null;
            if (out.share?.syncToSwarm !== false) {
              swarmSync = await syncNasConfigToPeers().catch(() => null);
            }
            return sendJson(res, 200, {
              ...out,
              swarmSync,
              shares: nasHost.listShares(),
              cloudHub: await cloudHub.getPublicState()
            });
          }
          return sendJson(res, 404, { ok: false, error: 'NAS host endpoint không tồn tại.' });
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'NAS_ERROR', error: err.message });
        }
      }

      // =========================================================
      // WebDAV NAS & Isolated Per-Local-AI Storage (/api/cloud/nas/*)
      // =========================================================
      if (req.method === 'POST' && pathname === '/api/cloud/nas/drives') {
        const body = await readJsonBody(req);
        try {
          const drive = cloudHub.upsertNasDrive(body);
          let swarmSync = null;
          if (body.syncNow) {
            swarmSync = await syncNasConfigToPeers().catch(() => null);
          }
          return sendJson(res, 200, { ok: true, drive, swarmSync, cloudHub: await cloudHub.getPublicState() });
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/nas/test') {
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const result = await cloudHub.testNasDrive(body.driveId ? body.driveId : body);
          return sendJson(res, 200, { ...result, cloudHub: await cloudHub.getPublicState() });
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { ok: false, error: err.message, cloudHub: await cloudHub.getPublicState() });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/nas/sync-swarm') {
        const body = await readJsonBody(req).catch(() => ({}));
        const out = await syncNasConfigToPeers(body.nodeId || '');
        return sendJson(res, 200, { ...out, cloudHub: await cloudHub.getPublicState() });
      }
      if (req.method === 'GET' && pathname === '/api/cloud/nas/spaces') {
        const nodes = await getLinkedNodes();
        const candidates = [];
        for (const n of nodes) {
          if (n.deviceType === 'mobile' || n.platform === 'android' || n.deviceType === 'browser') continue;
          const models = (n.ollama?.models || []).map((m) => m?.name).filter(Boolean);
          for (const mod of models) {
            candidates.push({
              nodeId: n.nodeId,
              nodeName: n.nodeName,
              engine: 'local-ai',
              model: mod,
              agentLabel: mod
            });
          }
        }
        const ecoState = await ecosystem.getPublicState().catch(() => null);
        for (const b of ecoState?.builtins || []) {
          if (b.installed || b.running) {
            candidates.push({
              nodeId: config.nodeId,
              nodeName: config.nodeName,
              engine: `ecosystem:${b.id}`,
              model: '',
              agentLabel: b.name || b.id
            });
          }
        }
        for (const c of ecoState?.customAgents || []) {
          if (c.enabled !== false) {
            candidates.push({
              nodeId: config.nodeId,
              nodeName: config.nodeName,
              engine: `ecosystem:${c.id}`,
              model: '',
              agentLabel: c.name || c.id
            });
          }
        }
        const st = await cloudHub.getPublicState();
        return sendJson(res, 200, { ok: true, spaces: st.nasSpaces || [], candidates, cloudHub: st });
      }
      if (req.method === 'POST' && pathname === '/api/cloud/nas/spaces/auto-provision') {
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const nodes = await getLinkedNodes();
          const ecoState = await ecosystem.getPublicState().catch(() => null);
          const createdSpaces = [];
          const targetNodes = body.localOnly
            ? nodes.filter((n) => n.isSelf)
            : nodes.filter((n) => n.deviceType !== 'mobile' && n.platform !== 'android' && n.deviceType !== 'browser');

          for (const n of targetNodes) {
            const models = (n.ollama?.models || []).map((m) => m?.name).filter(Boolean);
            for (const mod of models) {
              const resSp = await cloudHub.ensureLocalAiSpace({
                driveId: body.driveId || '',
                nodeId: n.nodeId,
                nodeName: n.nodeName,
                engine: 'local-ai',
                model: mod,
                scope: body.scope || '',
                createFoldersOnNas: body.createFoldersOnNas !== false
              });
              createdSpaces.push(resSp.space.id);
            }
          }
          for (const b of ecoState?.builtins || []) {
            if (b.installed || b.running) {
              const resSp = await cloudHub.ensureLocalAiSpace({
                driveId: body.driveId || '',
                nodeId: config.nodeId,
                nodeName: config.nodeName,
                engine: `ecosystem:${b.id}`,
                agentLabel: b.name || b.id,
                scope: body.scope || '',
                createFoldersOnNas: body.createFoldersOnNas !== false
              });
              createdSpaces.push(resSp.space.id);
            }
          }
          return sendJson(res, 200, { ok: true, count: createdSpaces.length, cloudHub: await cloudHub.getPublicState() });
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/nas/spaces') {
        const body = await readJsonBody(req);
        try {
          let out;
          if (body.id) {
            out = cloudHub.updateLocalAiSpace(body.id, body);
          } else {
            out = await cloudHub.ensureLocalAiSpace({
              ...body,
              createFoldersOnNas: body.createFoldersOnNas !== false
            });
          }
          return sendJson(res, 200, { ok: true, spaceId: out.space?.id, rawToken: out.rawToken || out.rotatedToken || '', cloudHub: await cloudHub.getPublicState() });
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
        }
      }
      if (pathname.startsWith('/api/cloud/nas/spaces/')) {
        const rest = pathname.slice('/api/cloud/nas/spaces/'.length);
        const parts = rest.split('/').filter(Boolean);
        const spaceId = decodeURIComponent(parts[0] || '');
        const action = parts[1] || '';
        try {
          if (req.method === 'DELETE' && !action) {
            const delRemote = url.searchParams.get('deleteRemote') === '1';
            const out = await cloudHub.deleteLocalAiSpace(spaceId, { deleteRemote });
            return sendJson(res, 200, { ...out, cloudHub: await cloudHub.getPublicState() });
          }
          if (req.method === 'POST' && action === 'rotate-token') {
            const out = cloudHub.updateLocalAiSpace(spaceId, { rotateToken: true });
            return sendJson(res, 200, { ok: true, spaceId, token: out.rotatedToken, cloudHub: await cloudHub.getPublicState() });
          }
          if (req.method === 'POST' && action === 'reveal-token') {
            return sendJson(res, 200, cloudHub.revealLocalAiSpaceToken(spaceId));
          }
          const space = (cloudHub.vault.nasSpaces || []).find((sp) => sp.id === spaceId);
          if (!space) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy phân vùng NAS.' });
          const drive = cloudHub.vault.drives.find((d) => d.id === space.driveId && d.kind === 'nas-webdav');
          if (!drive) return sendJson(res, 404, { ok: false, error: 'Ổ NAS của phân vùng này không tồn tại.' });

          if (req.method === 'GET' && action === 'browse') {
            const area = url.searchParams.get('area') || 'private';
            const folder = url.searchParams.get('path') || '';
            return sendJson(res, 200, await cloudHub.executeScopedAiNasOp({ space, drive }, 'browse', { area, path: folder }));
          }
          if (req.method === 'POST' && ['read', 'write', 'mkdir', 'delete'].includes(action)) {
            const body = await readJsonBody(req);
            return sendJson(res, 200, await cloudHub.executeScopedAiNasOp({ space, drive }, action, body));
          }
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'NAS_ERROR', error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/nas/upload/init') {
        const body = await readJsonBody(req);
        try {
          return sendJson(res, 200, cloudHub.initNasChunkUpload(body));
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/nas/upload/chunk') {
        const uploadId = url.searchParams.get('uploadId') || '';
        const chunkIndex = url.searchParams.get('index') || '0';
        try {
          const out = await cloudHub.writeNasUploadChunk(uploadId, chunkIndex, req);
          return sendJson(res, 200, out);
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/nas/upload/complete') {
        const body = await readJsonBody(req);
        try {
          const out = await cloudHub.completeNasChunkUpload(body.uploadId);
          return sendJson(res, 200, { ...out, cloudHub: await cloudHub.getPublicState() });
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/nas/upload/abort') {
        const body = await readJsonBody(req).catch(() => ({}));
        return sendJson(res, 200, cloudHub.abortNasChunkUpload(body.uploadId));
      }
      if (req.method === 'GET' && pathname === '/api/cloud/nas/drops') {
        const driveId = url.searchParams.get('driveId') || '';
        const force = url.searchParams.get('refresh') === '1';
        const drops = await cloudHub.listNasDropFolders({ driveId, force }).catch((err) => ({ ok: false, hasNas: false, folders: [], error: err.message }));
        const internetUrl = tunnel.getActivePublicUrl() || config.publicUrl || '';
        const lanUrl = `http://${getPrimaryLanIp()}:${config.httpPort}`;
        return sendJson(res, 200, {
          ...drops,
          internetUrl,
          lanUrl,
          tunnelOnline: Boolean(tunnel.getActivePublicUrl() || config.publicUrl)
        });
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/cloud/nas/drops/')) {
        const folderName = decodeURIComponent(pathname.slice('/api/cloud/nas/drops/'.length));
        const driveId = url.searchParams.get('driveId') || '';
        try {
          const out = await cloudHub.deleteNasDropFolder(folderName, { driveId });
          return sendJson(res, 200, { ...out, cloudHub: await cloudHub.getPublicState() });
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
        }
      }

      // =========================================================
      // Cloud Hub: Google Drive, OneDrive, rclone, Device Backups & Channels
      // =========================================================
      if (req.method === 'GET' && pathname === '/api/cloud/state') {
        const force = url.searchParams.get('refresh') === '1';
        return sendJson(res, 200, await cloudHub.getPublicState({ includeRclone: force }));
      }
      if (req.method === 'POST' && pathname === '/api/cloud/oauth-app') {
        const body = await readJsonBody(req);
        try {
          cloudHub.saveOAuthApp(body.provider, body);
          return sendJson(res, 200, { ok: true, cloudHub: await cloudHub.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && (pathname === '/api/cloud/oauth/google/start' || pathname === '/api/cloud/oauth/onedrive/start')) {
        const body = await readJsonBody(req).catch(() => ({}));
        const proto = String(req.headers['x-forwarded-proto'] || (req.socket?.encrypted ? 'https' : 'http')).split(',')[0].trim();
        const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${config.httpPort}`).split(',')[0].trim();
        const baseUrl = `${proto}://${host}`;
        try {
          const out = pathname.includes('/google/')
            ? cloudHub.startGoogleOAuth({
                baseUrl,
                emailHint: body.emailHint || '',
                scopesMode: body.scopesMode || 'drive-and-gmail',
                driveName: body.driveName || '',
                linkedAccountId: body.linkedAccountId || ''
              })
            : cloudHub.startOneDriveOAuth({
                baseUrl,
                emailHint: body.emailHint || '',
                driveName: body.driveName || ''
              });
          return sendJson(res, 200, out);
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/drives') {
        const body = await readJsonBody(req);
        try {
          const drive = cloudHub.upsertDrive(body);
          return sendJson(res, 200, { ok: true, drive, cloudHub: await cloudHub.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/cloud/drives/')) {
        const id = decodeURIComponent(pathname.slice('/api/cloud/drives/'.length));
        cloudHub.deleteDrive(id);
        return sendJson(res, 200, { ok: true, cloudHub: await cloudHub.getPublicState() });
      }
      if (req.method === 'POST' && pathname === '/api/cloud/rclone/action') {
        const body = await readJsonBody(req);
        const out = cloudHub.launchRcloneAction(body.action || 'config', body.remoteName || 'gdrive', body.remoteType || 'drive');
        return sendJson(res, out.ok ? 200 : 400, { ...out, cloudHub: await cloudHub.getPublicState({ includeRclone: true }) });
      }
      if (req.method === 'GET' && pathname === '/api/cloud/browse') {
        const driveId = url.searchParams.get('driveId') || '';
        const folder = url.searchParams.get('path') || '';
        const caller = url.searchParams.get('caller') === 'ai' ? 'ai' : 'user';
        try {
          return sendJson(res, 200, await cloudHub.browseDrive(driveId, folder, { caller }));
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/mkdir') {
        const body = await readJsonBody(req);
        try {
          return sendJson(res, 200, await cloudHub.mkdirDrive(body.driveId, body.path, { caller: body.caller === 'ai' ? 'ai' : 'user' }));
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/read') {
        const body = await readJsonBody(req);
        try {
          return sendJson(res, 200, await cloudHub.readDriveFile(body.driveId, { relPath: body.path || '', fileId: body.fileId || '' }, { caller: body.caller === 'ai' ? 'ai' : 'user' }));
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/write') {
        const body = await readJsonBody(req);
        try {
          const out = await cloudHub.writeDriveFile(
            body.driveId,
            { relPath: body.path, content: body.content, contentBase64: body.contentBase64, mimeType: body.mimeType || 'text/plain; charset=utf-8' },
            { caller: body.caller === 'ai' ? 'ai' : 'user' }
          );
          return sendJson(res, 200, out);
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/delete') {
        const body = await readJsonBody(req);
        try {
          return sendJson(res, 200, await cloudHub.deleteDriveEntry(body.driveId, { relPath: body.path || '', fileId: body.fileId || '' }, { caller: body.caller === 'ai' ? 'ai' : 'user' }));
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/sync-file') {
        const body = await readJsonBody(req);
        try {
          return sendJson(res, 200, await cloudHub.syncLocalFileWithDrive(body));
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/backup/policy') {
        const body = await readJsonBody(req);
        cloudHub.updateBackupPolicy(body);
        return sendJson(res, 200, { ok: true, cloudHub: await cloudHub.getPublicState() });
      }
      if (req.method === 'POST' && pathname === '/api/cloud/backup/create') {
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const out = await cloudHub.createDeviceBackup(body);
          return sendJson(res, 200, { ...out, cloudHub: await cloudHub.getPublicState() });
        } catch (err) {
          return sendJson(res, 500, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/backup/restore') {
        const body = await readJsonBody(req);
        try {
          const out = await cloudHub.restoreDeviceBackup(body);
          if (!body.dryRun && out.restored?.includes('tunlink.config.json')) {
            config = loadConfig();
          }
          return sendJson(res, 200, { ...out, cloudHub: await cloudHub.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'GET' && pathname.startsWith('/api/cloud/backup/download/')) {
        const id = decodeURIComponent(pathname.slice('/api/cloud/backup/download/'.length));
        try {
          const envObj = await cloudHub.loadBackupEnvelope({ backupId: id });
          const raw = JSON.stringify(envObj, null, 2);
          const fname = envObj.fileName || `tunlink-backup-${id}.tlbak`;
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': `attachment; filename="${fname.replace(/"/g, '')}"`,
            'Content-Length': Buffer.byteLength(raw, 'utf8')
          });
          return res.end(raw);
        } catch (err) {
          return sendJson(res, 404, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/channels') {
        const body = await readJsonBody(req);
        try {
          const ch = cloudHub.upsertChannel(body);
          return sendJson(res, 200, { ok: true, channel: ch, cloudHub: await cloudHub.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/cloud/channels/')) {
        const id = decodeURIComponent(pathname.slice('/api/cloud/channels/'.length));
        cloudHub.deleteChannel(id);
        return sendJson(res, 200, { ok: true, cloudHub: await cloudHub.getPublicState() });
      }
      if (req.method === 'POST' && pathname.startsWith('/api/cloud/channels/') && pathname.endsWith('/test')) {
        const id = decodeURIComponent(pathname.slice('/api/cloud/channels/'.length, -'/test'.length));
        try {
          const out = await cloudHub.sendChannelMessage(id, {
            title: `✅ TunLink Test — ${config.nodeName}`,
            message: `Kiểm tra kết nối kênh thành công từ máy ${config.nodeName} lúc ${new Date().toLocaleString('vi-VN')}.`
          });
          return sendJson(res, 200, { ok: true, result: out, cloudHub: await cloudHub.getPublicState() });
        } catch (err) {
          return sendJson(res, 502, { ok: false, error: err.message, cloudHub: await cloudHub.getPublicState() });
        }
      }
      if (req.method === 'POST' && pathname.startsWith('/api/cloud/channels/') && pathname.endsWith('/send')) {
        const id = decodeURIComponent(pathname.slice('/api/cloud/channels/'.length, -'/send'.length));
        const body = await readJsonBody(req);
        try {
          const out = await cloudHub.sendChannelMessage(id, body, { caller: body.caller === 'ai' ? 'ai' : 'user' });
          return sendJson(res, 200, { ok: true, result: out, cloudHub: await cloudHub.getPublicState() });
        } catch (err) {
          return sendJson(res, 502, { ok: false, error: err.message });
        }
      }
      if (req.method === 'GET' && pathname === '/api/cloud/github/repos') {
        const channelId = url.searchParams.get('channelId') || '';
        try {
          return sendJson(res, 200, await cloudHub.listGitHubRepos(channelId));
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/github/issue') {
        const body = await readJsonBody(req);
        try {
          return sendJson(res, 200, await cloudHub.createGitHubIssue(body.channelId || '', body));
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/cloud/github/gist') {
        const body = await readJsonBody(req);
        try {
          return sendJson(res, 200, await cloudHub.createGitHubGist(body.channelId || '', body));
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'GET' && pathname === '/api/cloud/gmail/messages') {
        const channelId = url.searchParams.get('channelId') || '';
        const max = Number(url.searchParams.get('max') || 10);
        try {
          return sendJson(res, 200, await cloudHub.listRecentGmailMessages(channelId, max));
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      // =========================================================
      // Ecosystem Hub: NOD, Unsloth, OpenClaw, Hermes & Custom Agents
      // =========================================================
      if (req.method === 'GET' && pathname === '/api/ecosystem/state') {
        const force = url.searchParams.get('refresh') === '1';
        return sendJson(res, 200, await ecosystem.getPublicState({ force }));
      }
      if (req.method === 'POST' && pathname === '/api/ecosystem/builtin') {
        const body = await readJsonBody(req);
        try {
          ecosystem.saveBuiltinConfig(body.id, body);
          return sendJson(res, 200, { ok: true, ecosystem: await ecosystem.getPublicState({ force: true }) });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/ecosystem/launch') {
        const body = await readJsonBody(req);
        try {
          const out = await ecosystem.launchApp(body.id);
          return sendJson(res, 200, { ...out, ecosystem: await ecosystem.getPublicState({ force: true }) });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/ecosystem/install') {
        const body = await readJsonBody(req);
        const out = ecosystem.installApp(body.id);
        return sendJson(res, out.ok ? 200 : 400, out);
      }
      if (req.method === 'POST' && pathname === '/api/ecosystem/agents') {
        const body = await readJsonBody(req);
        try {
          const agent = ecosystem.upsertCustomAgent(body);
          return sendJson(res, 200, { ok: true, agent, ecosystem: await ecosystem.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/ecosystem/agents/')) {
        const id = decodeURIComponent(pathname.slice('/api/ecosystem/agents/'.length));
        ecosystem.deleteCustomAgent(id);
        return sendJson(res, 200, { ok: true, ecosystem: await ecosystem.getPublicState() });
      }
      if (req.method === 'POST' && pathname === '/api/ecosystem/dispatch') {
        const body = await readJsonBody(req);
        try {
          const out = await ecosystem.dispatchToAgent(body.agentId, {
            prompt: body.prompt,
            systemPrompt: body.systemPrompt || '',
            model: body.model || ''
          });
          if (body.logToChat !== false) {
            swarm.appendChat({ role: 'user', sender: `Bạn → ${out.agentName}`, text: String(body.prompt || '') });
            swarm.appendChat({ role: 'assistant', sender: `🔌 ${out.agentName} (${out.model || body.agentId})`, text: out.reply });
          }
          return sendJson(res, 200, { ...out, ecosystem: await ecosystem.getPublicState() });
        } catch (err) {
          return sendJson(res, 502, { ok: false, error: err.message, ecosystem: await ecosystem.getPublicState() });
        }
      }

      // =========================================================
      // Software Feedback & Bug Forum (/api/feedback/*)
      // =========================================================
      if (pathname === '/api/feedback' || pathname.startsWith('/api/feedback/')) {
        try {
          if (req.method === 'GET' && pathname === '/api/feedback') {
            const category = url.searchParams.get('category') || '';
            const status = url.searchParams.get('status') || '';
            const q = url.searchParams.get('q') || '';
            return sendJson(res, 200, {
              ok: true,
              posts: feedbackForum.list({ category, status, q }),
              stats: feedbackForum.getStats()
            });
          }
          if (req.method === 'GET' && pathname === '/api/feedback/export') {
            const md = feedbackForum.exportMarkdownReport();
            res.writeHead(200, {
              'Content-Type': 'text/markdown; charset=utf-8',
              'Content-Disposition': 'attachment; filename="tunlink-feedback-report.md"'
            });
            res.end(md);
            return;
          }
          if (req.method === 'POST' && pathname === '/api/feedback') {
            const body = await readJsonBody(req);
            const post = feedbackForum.createPost({
              ...body,
              appVersion: body?.appVersion || APP_VERSION,
              sourceNodeId: body?.sourceNodeId || config.nodeId,
              sourceNodeName: body?.sourceNodeName || config.nodeName
            });
            return sendJson(res, 200, { ok: true, post, stats: feedbackForum.getStats() });
          }
          if (req.method === 'POST' && pathname === '/api/feedback/comment') {
            const body = await readJsonBody(req);
            const out = feedbackForum.addComment(body?.postId, body || {});
            return sendJson(res, 200, { ok: true, ...out, stats: feedbackForum.getStats() });
          }
          if (req.method === 'POST' && pathname === '/api/feedback/status') {
            const body = await readJsonBody(req);
            const post = feedbackForum.updateStatus(body?.postId, body?.status);
            return sendJson(res, 200, { ok: true, post, stats: feedbackForum.getStats() });
          }
          if (req.method === 'POST' && pathname === '/api/feedback/vote') {
            const body = await readJsonBody(req);
            const post = feedbackForum.upvote(body?.postId);
            return sendJson(res, 200, { ok: true, post, stats: feedbackForum.getStats() });
          }
          if (req.method === 'POST' && pathname === '/api/feedback/ai-analyze') {
            const body = await readJsonBody(req);
            const post = feedbackForum.getPost(body?.postId);
            if (!post) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy bài viết.' });
            const recentLogs = (worklog.list({ limit: 8 }) || [])
              .map((w) => `- [${w.status}] ${w.title} (${w.nodeName || ''}): ${String(w.error || w.report || '').slice(0, 140)}`)
              .join('\n');
            const aiPrompt = [
              `Phân tích lỗi / góp ý phần mềm TunLink v${APP_VERSION} sau đây cho developer:`,
              `- Tiêu đề: ${post.title}`,
              `- Loại: ${post.category} | Mức độ: ${post.severity} | Thành phần: ${post.component}`,
              `- Nội dung: ${post.body}`,
              post.reproSteps ? `- Tái hiện: ${post.reproSteps}` : '',
              post.expectedFix ? `- Mong muốn: ${post.expectedFix}` : '',
              recentLogs ? `\nLog công việc gần nhất:\n${recentLogs}` : '',
              '\nHãy trả lời ngắn gọn bằng tiếng Việt theo 3 mục: 1) Nguyên nhân khả dĩ & file cần kiểm tra, 2) Cách test xác minh, 3) Phương án sửa/tối ưu tối ưu nhất.'
            ].filter(Boolean).join('\n');
            let aiOut = null;
            const tryEngines = [
              { engine: config.leadAi?.engine || 'strata', nodeId: config.leadAi?.nodeId || config.nodeId, model: config.leadAi?.model || '' },
              { engine: 'external-api', nodeId: config.nodeId, model: '' },
              { engine: 'local-ai', nodeId: config.nodeId, model: config.activeModel || '' }
            ];
            for (const cand of tryEngines) {
              try {
                aiOut = await swarm.callNodeAi({ targetNodeId: cand.nodeId, engine: cand.engine, model: cand.model, prompt: aiPrompt });
                if (aiOut?.reply) break;
              } catch {}
            }
            if (!aiOut?.reply) {
              return sendJson(res, 503, { ok: false, error: 'Hiện chưa có AI nào phản hồi để phân tích. Hãy kiểm tra Live Topology.' });
            }
            const added = feedbackForum.addComment(post.id, {
              authorType: 'ai',
              authorName: `${aiOut.model || aiOut.engine || 'AI'} (${aiOut.nodeName || config.nodeName})`,
              body: aiOut.reply
            });
            return sendJson(res, 200, { ok: true, ...added, stats: feedbackForum.getStats() });
          }
          if (req.method === 'DELETE' && pathname.startsWith('/api/feedback/')) {
            const id = decodeURIComponent(pathname.slice('/api/feedback/'.length));
            const out = feedbackForum.deletePost(id);
            return sendJson(res, 200, { ...out, stats: feedbackForum.getStats() });
          }
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi xử lý diễn đàn góp ý.' });
        }
      }

      // =========================================================
      // 2-Way Chat Bot Bridge (Telegram Long-Polling & Discord Gateway)
      // =========================================================
      if (req.method === 'GET' && pathname === '/api/chat-bridge/state') {
        return sendJson(res, 200, chatBridge.getPublicState());
      }
      if (req.method === 'POST' && pathname === '/api/chat-bridge/telegram') {
        const body = await readJsonBody(req);
        try {
          return sendJson(res, 200, { ok: true, chatBridge: chatBridge.updateTelegramConfig(body) });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/chat-bridge/discord') {
        const body = await readJsonBody(req);
        try {
          return sendJson(res, 200, { ok: true, chatBridge: chatBridge.updateDiscordConfig(body) });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/chat-bridge/pair') {
        const body = await readJsonBody(req);
        try {
          const out = chatBridge.enablePairing(body.platform, body.durationSec || 90);
          return sendJson(res, 200, { ...out, chatBridge: chatBridge.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/chat-bridge/test') {
        const body = await readJsonBody(req);
        try {
          const out = await chatBridge.testConnection(body.platform);
          return sendJson(res, 200, { ...out, chatBridge: chatBridge.getPublicState() });
        } catch (err) {
          return sendJson(res, 502, { ok: false, error: err.message, chatBridge: chatBridge.getPublicState() });
        }
      }

      // =========================================================
      // Mesh Watchdog & Auto-Healing Dashboard APIs
      // =========================================================
      if (req.method === 'GET' && pathname === '/api/watchdog/status') {
        return sendJson(res, 200, watchdog.getState());
      }
      if (req.method === 'POST' && pathname === '/api/watchdog/settings') {
        const body = await readJsonBody(req);
        watchdog.updateSettings(body);
        return sendJson(res, 200, { ok: true, watchdog: watchdog.getState() });
      }
      if (req.method === 'POST' && pathname === '/api/watchdog/scan') {
        const state = await watchdog.runCycle({ trigger: 'manual' });
        return sendJson(res, 200, { ok: true, watchdog: state });
      }
      if (req.method === 'POST' && pathname === '/api/watchdog/apps') {
        const body = await readJsonBody(req);
        try {
          const app = watchdog.addWatchedApp(body);
          return sendJson(res, 200, { ok: true, app, watchdog: watchdog.getState() });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/watchdog/apps/')) {
        const id = decodeURIComponent(pathname.slice('/api/watchdog/apps/'.length));
        watchdog.deleteWatchedApp(id);
        return sendJson(res, 200, { ok: true, watchdog: watchdog.getState() });
      }
      if (req.method === 'POST' && pathname === '/api/watchdog/mobile-update') {
        const body = await readJsonBody(req).catch(() => ({}));
        const out = await watchdog.triggerMobileUpdateCheck(body.nodeId || '');
        return sendJson(res, out.ok ? 200 : 400, { ...out, watchdog: watchdog.getState() });
      }
      if (req.method === 'POST' && pathname === '/api/ai-control/auto-model-switch') {
        const body = await readJsonBody(req);
        config.autoModelSwitch = Boolean(body.enabled);
        saveConfig(config);
        modelLab.updateRotationConfig({ enabled: config.autoModelSwitch });
        return sendJson(res, 200, { ok: true, autoModelSwitch: config.autoModelSwitch });
      }

      // =========================================================
      // Self-Evolve: Error/Friction Log -> AI Auto-Fix -> Test -> Publish GitHub
      // =========================================================
      if (req.method === 'GET' && pathname === '/api/evolve/state') {
        return sendJson(res, 200, selfEvolve.getPublicState());
      }
      if (req.method === 'POST' && pathname === '/api/evolve/settings') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, selfEvolve: selfEvolve.updateSettings(body) });
      }
      if (req.method === 'POST' && pathname === '/api/evolve/report') {
        const body = await readJsonBody(req);
        const issue = selfEvolve.reportIssue(body);
        return sendJson(res, 200, { ok: true, issue, selfEvolve: selfEvolve.getPublicState() });
      }
      if (req.method === 'POST' && pathname === '/api/evolve/fix') {
        const body = await readJsonBody(req);
        try {
          const out = await selfEvolve.runSelfHealPipeline(body.issueId, {
            autoPublish: body.autoPublish !== undefined ? Boolean(body.autoPublish) : null,
            mode: body.mode || null
          });
          return sendJson(res, out.ok ? 200 : 400, { ...out, selfEvolve: selfEvolve.getPublicState() });
        } catch (err) {
          return sendJson(res, 409, { ok: false, error: err.message, selfEvolve: selfEvolve.getPublicState() });
        }
      }
      if (req.method === 'GET' && /^\/api\/evolve\/review\/[^/]+\/diff$/.test(pathname)) {
        const id = decodeURIComponent(pathname.split('/')[4]);
        try {
          return sendJson(res, 200, selfEvolve.getReviewDiff(id));
        } catch (err) {
          return sendJson(res, 404, { ok: false, error: err.message });
        }
      }
      if (req.method === 'POST' && /^\/api\/evolve\/review\/[^/]+\/approve$/.test(pathname)) {
        const id = decodeURIComponent(pathname.split('/')[4]);
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const out = await selfEvolve.approveReviewAndMerge(id, {
            autoPublish: body.autoPublish !== undefined ? Boolean(body.autoPublish) : null,
            canary: Boolean(body.canary)
          });
          return sendJson(res, 200, { ...out, selfEvolve: selfEvolve.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message, selfEvolve: selfEvolve.getPublicState() });
        }
      }
      if (req.method === 'POST' && /^\/api\/evolve\/review\/[^/]+\/discard$/.test(pathname)) {
        const id = decodeURIComponent(pathname.split('/')[4]);
        try {
          const out = await selfEvolve.discardReview(id);
          return sendJson(res, 200, { ...out, selfEvolve: selfEvolve.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message, selfEvolve: selfEvolve.getPublicState() });
        }
      }
      if (req.method === 'POST' && pathname === '/api/evolve/backlog/collect') {
        const out = selfEvolve.collectPriorityBacklog({ logAuditor, feedbackForum, learningSignals });
        return sendJson(res, 200, { ...out, selfEvolve: selfEvolve.getPublicState() });
      }
      if (req.method === 'POST' && pathname === '/api/evolve/canary/check') {
        const body = await readJsonBody(req).catch(() => ({}));
        const out = await selfEvolve.checkCanaryWatchdog({ healthOk: body.healthOk !== false });
        return sendJson(res, 200, { ...out, selfEvolve: selfEvolve.getPublicState() });
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/evolve/issues/')) {
        const id = decodeURIComponent(pathname.slice('/api/evolve/issues/'.length));
        selfEvolve.deleteIssue(id);
        return sendJson(res, 200, { ok: true, selfEvolve: selfEvolve.getPublicState() });
      }

      // =========================================================
      // GĐ 1-5: Learning Signals, Bandit Router, Local RAG Memory, Dataset & LoRA
      // =========================================================
      if (req.method === 'POST' && pathname === '/api/learning/feedback') {
        const body = await readJsonBody(req);
        try {
          const record = learningSignals.recordFeedback(body);
          return sendJson(res, 200, { ok: true, record, stats: learningSignals.getLearningStats() });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }
      if (req.method === 'GET' && pathname === '/api/learning/stats') {
        return sendJson(res, 200, learningSignals.getLearningStats({
          taskCategory: url.searchParams.get('taskCategory') || '',
          nodeId: url.searchParams.get('nodeId') || '',
          runtime: url.searchParams.get('runtime') || '',
          model: url.searchParams.get('model') || ''
        }));
      }
      if (req.method === 'GET' && pathname === '/api/learning/signals') {
        const limit = Number(url.searchParams.get('limit') || 100);
        return sendJson(res, 200, {
          ok: true,
          items: learningSignals.listSignals({
            limit,
            taskCategory: url.searchParams.get('taskCategory') || '',
            vote: url.searchParams.get('vote') || '',
            nodeId: url.searchParams.get('nodeId') || ''
          })
        });
      }

      if (req.method === 'GET' && (pathname === '/api/bandit/state' || pathname === '/api/bandit/rankings')) {
        return sendJson(res, 200, banditRouter.getRankingsByCategory());
      }
      if (req.method === 'POST' && pathname === '/api/bandit/reset') {
        return sendJson(res, 200, banditRouter.resetState());
      }
      if (req.method === 'POST' && pathname === '/api/bandit/select') {
        const body = await readJsonBody(req).catch(() => ({}));
        const result = banditRouter.selectCandidate({
          taskCategory: body.taskCategory || 'fast_chat',
          candidates: Array.isArray(body.candidates) ? body.candidates : []
        });
        return sendJson(res, 200, { ok: true, selection: result });
      }

      if (req.method === 'GET' && pathname === '/api/memory/state') {
        return sendJson(res, 200, localMemory.getPublicState());
      }
      if (req.method === 'GET' && pathname === '/api/memory/search') {
        const q = url.searchParams.get('q') || '';
        const topK = Number(url.searchParams.get('topK') || 3);
        const projectKey = url.searchParams.get('projectKey') || '';
        const out = await localMemory.search(q, { topK, projectKey });
        return sendJson(res, 200, out);
      }
      if (req.method === 'POST' && pathname === '/api/memory/add') {
        const body = await readJsonBody(req);
        try {
          const item = await localMemory.addMemory(body);
          return sendJson(res, 200, { ok: true, item, state: localMemory.getPublicState() });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/memory/reindex') {
        const body = await readJsonBody(req).catch(() => ({}));
        const out = await localMemory.reindex({
          vaultDir: obsidianVault?.vaultDir || path.join(DATA_DIR, 'obsidian-vault'),
          learningSignals,
          selfEvolve,
          clearAutoSources: Boolean(body.clearAutoSources)
        });
        return sendJson(res, 200, { ...out, state: localMemory.getPublicState() });
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/memory/')) {
        const id = decodeURIComponent(pathname.slice('/api/memory/'.length));
        try {
          const out = localMemory.deleteMemory(id);
          return sendJson(res, 200, { ...out, state: localMemory.getPublicState() });
        } catch (err) {
          return sendJson(res, 404, { ok: false, error: err.message });
        }
      }

      if (req.method === 'GET' && pathname === '/api/skills/suggestions') {
        const status = url.searchParams.get('status') || '';
        return sendJson(res, 200, { ok: true, suggestions: localMemory.listSuggestions({ status }) });
      }
      if (req.method === 'POST' && pathname === '/api/skills/suggestions/generate') {
        const created = localMemory.generateSuggestionsFromSignals(learningSignals);
        return sendJson(res, 200, { ok: true, created, suggestions: localMemory.listSuggestions() });
      }
      if (req.method === 'POST' && /^\/api\/skills\/suggestions\/[^/]+\/approve$/.test(pathname)) {
        const id = decodeURIComponent(pathname.split('/')[4]);
        try {
          const out = localMemory.approveSuggestion(id, { localAiSkills });
          return sendJson(res, 200, out);
        } catch (err) {
          return sendJson(res, 404, { ok: false, error: err.message });
        }
      }
      if (req.method === 'POST' && /^\/api\/skills\/suggestions\/[^/]+\/reject$/.test(pathname)) {
        const id = decodeURIComponent(pathname.split('/')[4]);
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const out = localMemory.rejectSuggestion(id, body.reason || '');
          return sendJson(res, 200, out);
        } catch (err) {
          return sendJson(res, 404, { ok: false, error: err.message });
        }
      }

      if (req.method === 'GET' && pathname === '/api/dataset/state') {
        return sendJson(res, 200, datasetBuilder.getPublicState());
      }
      if (req.method === 'POST' && pathname === '/api/dataset/export') {
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const out = datasetBuilder.buildDataset(body);
          return sendJson(res, 200, out);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }

      if (req.method === 'GET' && pathname === '/api/lora/state') {
        const gpu = await loraTrainer.checkGpuIdle().catch(() => null);
        return sendJson(res, 200, { ...loraTrainer.getPublicState(), gpu });
      }
      if (req.method === 'POST' && pathname === '/api/lora/prepare') {
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const out = loraTrainer.prepareTrainingJob(body);
          return sendJson(res, 200, out);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/lora/start') {
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const out = await loraTrainer.startTraining(body.jobId, { force: Boolean(body.force) });
          return sendJson(res, out.ok ? 200 : 409, out);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/lora/abort') {
        const body = await readJsonBody(req).catch(() => ({}));
        return sendJson(res, 200, loraTrainer.abortTraining(body.reason || 'aborted'));
      }
      if (req.method === 'POST' && pathname === '/api/lora/evaluate') {
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const out = await loraTrainer.evaluateAndPromote(body.jobId);
          return sendJson(res, 200, out);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }
      if (req.method === 'GET' && pathname === '/api/matrix') {
        const [nodes, ecoState] = await Promise.all([
          getLinkedNodes(),
          ecosystem.getPublicState().catch(() => null)
        ]);
        return sendJson(res, 200, matrix.getSnapshot(nodes, aiPool.getPublicState(), buildMatrixExtras(nodes, ecoState)));
      }
      if (req.method === 'POST' && pathname === '/api/matrix/clear') {
        matrix.clearHistory();
        const [nodes, ecoState] = await Promise.all([
          getLinkedNodes(),
          ecosystem.getPublicState().catch(() => null)
        ]);
        return sendJson(res, 200, { ok: true, liveMatrix: matrix.getSnapshot(nodes, aiPool.getPublicState(), buildMatrixExtras(nodes, ecoState)) });
      }

      // === CENTRALIZED AI WORK LOG ===
      if (req.method === 'GET' && pathname === '/api/worklog') {
        const limit = Number(url.searchParams.get('limit') || MAX_WORKLOG_ENTRIES);
        const nodeId = url.searchParams.get('nodeId') || '';
        const status = url.searchParams.get('status') || '';
        const range = url.searchParams.get('range') || '';
        const date = url.searchParams.get('date') || '';
        const q = url.searchParams.get('q') || '';
        const data = worklog.listWithMeta({ limit, nodeId, status, range, date, q });
        return sendJson(res, 200, { ok: true, ...data });
      }
      if (req.method === 'GET' && pathname === '/api/worklog/audit') {
        const format = String(url.searchParams.get('format') || 'json').toLowerCase();
        const auditor = new LogAuditor({
          dataDir: DATA_DIR,
          rootDir: ROOT_DIR,
          worklog,
          dailyTasks,
          swarm,
          selfEvolve,
          watchdog
        });
        const report = auditor.scan();
        if (format === 'markdown' || format === 'md') {
          const md = auditor.toMarkdown(report);
          res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(md);
        }
        return sendJson(res, 200, { ...report, markdown: auditor.toMarkdown(report) });
      }
      if (req.method === 'POST' && pathname === '/api/worklog/audit/scan') {
        const auditor = new LogAuditor({
          dataDir: DATA_DIR,
          rootDir: ROOT_DIR,
          worklog,
          dailyTasks,
          swarm,
          selfEvolve,
          watchdog
        });
        const report = auditor.scan();
        return sendJson(res, 200, { ...report, markdown: auditor.toMarkdown(report) });
      }
      if (req.method === 'POST' && pathname === '/api/worklog/audit/verify') {
        const body = await readJsonBody(req);
        const auditor = new LogAuditor({
          dataDir: DATA_DIR,
          rootDir: ROOT_DIR,
          worklog,
          dailyTasks,
          swarm,
          selfEvolve,
          watchdog
        });
        const saved = auditor.verifyFinding(body.findingId || body.id, {
          status: body.status || 'verified_bug',
          note: body.note || '',
          verifiedBy: body.verifiedBy || 'AI Auditor'
        });
        const report = auditor.scan();
        return sendJson(res, 200, { ok: true, saved, ...report, markdown: auditor.toMarkdown(report) });
      }
      if (req.method === 'POST' && pathname === '/api/worklog/audit/retest') {
        const body = await readJsonBody(req).catch(() => ({}));
        const auditor = new LogAuditor({
          dataDir: DATA_DIR,
          rootDir: ROOT_DIR,
          worklog,
          dailyTasks,
          swarm,
          selfEvolve,
          watchdog
        });
        const retest = await auditor.runRetest(body.findingId || '');
        const report = auditor.scan();
        return sendJson(res, 200, { ok: true, retest, ...report, markdown: auditor.toMarkdown(report) });
      }
      if (req.method === 'POST' && pathname === '/api/worklog/audit/dispatch') {
        const body = await readJsonBody(req);
        const auditor = new LogAuditor({
          dataDir: DATA_DIR,
          rootDir: ROOT_DIR,
          worklog,
          dailyTasks,
          swarm,
          selfEvolve,
          watchdog
        });
        const report = auditor.scan();
        const finding = body.findingId
          ? report.findings.find((f) => f.id === body.findingId)
          : null;
        const targetPrompt = finding
          ? [
              `Kiểm chứng & sửa dứt điểm bất thường trong log TunLink:`,
              `- Vấn đề: ${finding.title}`,
              `- Nguyên nhân nghi ngờ: ${finding.suspectedCause}`,
              `- File liên quan: ${(finding.sourceFiles || []).join(', ') || 'TunLink'}`,
              `- Số lần gặp: ${finding.occurrences}`,
              `- Mẫu log:`,
              ...(finding.samples || []).slice(0, 3).map((s) => `  * [${s.sourceType}/${s.status}] ${s.title}: ${s.snippet}`),
              '',
              'Hãy kiểm tra mã nguồn thực tế xem đây là lỗi thật hay do môi trường; nếu lỗi thật thì sửa dứt điểm rồi chạy kiểm tra lại (retest) và báo cáo kết quả.'
            ].join('\n')
          : auditor.toMarkdown(report);
        const resJob = await swarm.submitChatRequest({
          text: targetPrompt,
          mode: body.mode || 'auto',
          hostNodeId: config.nodeId,
          projectId: (config.projects || [])[0]?.id || '',
          sender: '🩺 Log Auditor'
        });
        return sendJson(res, 200, { ok: true, job: resJob?.job || null, prompt: targetPrompt });
      }
      if (req.method === 'POST' && pathname === '/api/worklog/report') {
        const body = await readJsonBody(req);
        const entry = worklog.addReport({
          nodeId: body.nodeId || config.nodeId,
          nodeName: body.nodeName || config.nodeName,
          agent: body.agent || body.model || body.engine || 'AI Agent',
          engine: body.engine || '',
          model: body.model || '',
          title: body.title || '',
          report: body.report || body.content || body.message || '',
          status: body.status || 'done',
          projectName: body.projectName || '',
          durationMs: body.durationMs || 0,
          modifiedFiles: body.modifiedFiles || [],
          source: body.source || 'ai-report',
          broadcast: body.broadcast !== false
        });
        return sendJson(res, 200, { ok: true, entry, entries: worklog.list({ limit: 80 }), summary: worklog.getSummary() });
      }
      if (req.method === 'POST' && pathname === '/api/worklog/clear') {
        const cleared = worklog.clearAll();
        return sendJson(res, 200, { ok: true, cleared, entries: [], summary: worklog.getSummary(), storage: getStorageStats() });
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/worklog/')) {
        const id = decodeURIComponent(pathname.slice('/api/worklog/'.length));
        const deleted = worklog.deleteReport(id);
        return sendJson(res, 200, { ok: true, deleted, entries: worklog.list({ limit: 80 }), summary: worklog.getSummary(), storage: getStorageStats() });
      }

      // === STORAGE MEMORY CLEANUP & AUTO-RETENTION (7 / 14 / 30 DAYS) ===
      if (req.method === 'GET' && pathname === '/api/storage/stats') {
        return sendJson(res, 200, { ok: true, storage: getStorageStats() });
      }
      if (req.method === 'POST' && pathname === '/api/storage/cleanup') {
        const body = await readJsonBody(req);
        const mode = ['clear-worklog', 'clear-all', 'retention'].includes(body.mode) ? body.mode : 'clear-worklog';
        const result = runStorageCleanup({ mode, days: body.days });
        return sendJson(res, 200, result);
      }
      if (req.method === 'POST' && pathname === '/api/storage/retention') {
        const body = await readJsonBody(req);
        const validDays = [7, 14, 30];
        const days = validDays.includes(Number(body.days)) ? Number(body.days) : (Number(config.logRetention?.days) || 14);
        const enabled = typeof body.enabled === 'boolean' ? body.enabled : Boolean(config.logRetention?.enabled);
        config.logRetention = {
          enabled,
          days,
          lastCleanupAt: config.logRetention?.lastCleanupAt || null
        };
        saveConfig(config);
        let cleanupResult = null;
        if (enabled && body.runNow !== false) {
          cleanupResult = runStorageCleanup({ mode: 'retention', days });
        }
        return sendJson(res, 200, {
          ok: true,
          retention: config.logRetention,
          cleanup: cleanupResult,
          storage: getStorageStats()
        });
      }

      if (req.method === 'POST' && pathname === '/api/storage/media-config') {
        const body = await readJsonBody(req);
        try {
          const nextPolicy = chatMediaVault.updatePolicy(body || {});
          let cleanupResult = null;
          if (body?.runNow !== false && nextPolicy.autoCleanup) {
            cleanupResult = chatMediaVault.cleanup({ mode: 'policy' });
          }
          cachedStorageStats = { at: 0, data: null };
          return sendJson(res, 200, {
            ok: true,
            mediaStorage: chatMediaVault.getStats(),
            cleanup: cleanupResult,
            storage: getStorageStats(true)
          });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Cấu hình lưu trữ ảnh/video tạm không hợp lệ.' });
        }
      }

      if (req.method === 'POST' && pathname === '/api/storage/media-cleanup') {
        const body = await readJsonBody(req).catch(() => ({}));
        const mode = body?.mode === 'all' ? 'all' : 'policy';
        const result = chatMediaVault.cleanup({
          mode,
          retentionHours: body?.retentionHours,
          maxStorageMb: body?.maxStorageMb
        });
        cachedStorageStats = { at: 0, data: null };
        return sendJson(res, 200, {
          ...result,
          storage: getStorageStats(true)
        });
      }

      // === RIGHT SIDEBAR MODULES LAYOUT PERSISTENCE ===
      if (req.method === 'POST' && pathname === '/api/ui/sidebar') {
        const body = await readJsonBody(req);
        if (body.reset) {
          config.sidebarModules = null;
        } else if (Array.isArray(body.modules)) {
          config.sidebarModules = body.modules
            .map((m) => String(m || '').trim())
            .filter(Boolean)
            .slice(0, 20);
        }
        saveConfig(config);
        return sendJson(res, 200, { ok: true, sidebarModules: config.sidebarModules });
      }

      if (req.method === 'POST' && pathname === '/api/watchdog/heal-node') {
        const body = await readJsonBody(req);
        const targetNodeId = body.targetNodeId || config.nodeId;
        const action = body.action || 'auto-heal';
        const resolved = findLinkedTarget(targetNodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          const out = await watchdog.executeLocalHealAction(action, `${config.nodeName} (Thủ công)`);
          return sendJson(res, 200, { ...out, watchdog: watchdog.getState() });
        }
        if (!resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích hiện đang offline.' });
        const out = await watchdog.triggerPeerHeal(resolved.baseUrl, resolved.peer, action, resolved.node.nodeName);
        return sendJson(res, out.ok ? 200 : 502, { ...out, watchdog: watchdog.getState() });
      }

      // Regenerate or set custom numeric pairing password / Control PIN (preserves controlAllowedPeers!)
      if (req.method === 'POST' && pathname === '/api/pair/regenerate') {
        const pinCors = buildPinCorsHeaders(req);
        if (req.headers.origin && !isTrustedPortalOrigin(req)) {
          return sendJson(res, 403, { error: 'Origin không được phép truy cập Mã PIN cục bộ.' }, pinCors);
        }
        if (!canExposeOwnPin(req)) {
          return sendJson(res, 403, { error: 'Mã PIN chỉ có thể xem hoặc đổi trực tiếp trên chính máy đó (localhost).' }, pinCors);
        }
        const body = await readJsonBody(req);
        const result = rotateControlPin(config, body.customPassword || body.customPin || '');
        if (!result.ok) {
          return sendJson(res, 400, { error: result.error }, pinCors);
        }
        saveConfig(config);
        return sendJson(res, 200, {
          ok: true,
          nodeId: config.nodeId,
          pairPassword: result.pairPassword,
          controlPin: result.controlPin,
          preservedCount: result.preservedCount
        }, pinCors);
      }

      // === ZERO-TRUST SWARM JOIN APPROVAL & CONTROL ACL MANAGEMENT ===
      if (req.method === 'POST' && pathname === '/api/swarm/join-approve') {
        const body = await readJsonBody(req);
        const inc = pairing.getJoinIncoming(body.reqId);
        if (!inc) {
          return sendJson(res, 404, { error: 'Yêu cầu gia nhập không còn tồn tại hoặc đã hết hạn.' });
        }
        inc.rejected = false;
        inc.approval = {
          halfSecretB: crypto.randomBytes(32).toString('hex'),
          grantControl: Boolean(body.grantControl),
          createdAt: Date.now()
        };
        inc.lastError = null;
        pairing.persist();
        return sendJson(res, 200, {
          ok: true,
          waitingClaim: true,
          fromNodeName: inc.fromNodeName,
          grantControl: Boolean(body.grantControl)
        });
      }

      if (req.method === 'POST' && pathname === '/api/swarm/join-reject') {
        const body = await readJsonBody(req);
        const inc = pairing.getJoinIncoming(body.reqId);
        if (inc) {
          inc.rejected = true;
          inc.approval = null;
          pairing.persist();
          const cbUrl = inc.fromRemoteUrl || inc.fromLanUrl || inc.fromUrl;
          if (cbUrl) {
            fetch(`${cbUrl}/api/swarm/join-reject-notify`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ reqId: inc.reqId, fromNodeId: config.nodeId })
            }).catch(() => {});
          }
        }
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && pathname === '/api/swarm/join-cancel') {
        const body = await readJsonBody(req);
        pairing.deleteJoinOutgoing(body.reqId);
        return sendJson(res, 200, { ok: true });
      }

      // === MULTI-SWARM MEMBERSHIP MANAGEMENT (Web-Auth / Localhost Only) ===
      if (req.method === 'GET' && pathname === '/api/swarm/memberships') {
        return sendJson(res, 200, await buildSwarmMembershipsPayload());
      }

      if (req.method === 'POST' && pathname === '/api/swarm/transfer-host') {
        const body = await readJsonBody(req);
        const targetNodeId = String(body?.targetNodeId || '').trim();
        if (!targetNodeId) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu targetNodeId của máy nhận Host.' });
        }

        const activeSwarmId = getActiveSwarmId(config);
        const linkedNow = await getLinkedNodes();
        const currentHostId = resolveSwarmHostNodeId(config, activeSwarmId, linkedNow);
        if (targetNodeId === currentHostId) {
          return sendJson(res, 400, { ok: false, error: 'Máy này hiện đã là Host của Swarm rồi.' });
        }

        if (currentHostId === config.nodeId) {
          const viaPublicCloudflare = Boolean(
            req.headers['cf-ray'] ||
            req.headers['cf-connecting-ip'] ||
            (config.publicUrl && req.headers.host && config.publicUrl.includes(String(req.headers.host)))
          );
          const out = await executeHostTransferOut({
            targetNodeId,
            publicUrl: body?.publicUrl,
            cfTunnelToken: body?.cfTunnelToken,
            viaPublicCloudflare
          });
          return sendJson(res, out.status, out.body);
        }

        const hostResolved = findLinkedTarget(currentHostId, null);
        if (!hostResolved || !hostResolved.node?.online) {
          return sendJson(res, 503, {
            ok: false,
            error: `Host hiện tại (${hostResolved?.node?.nodeName || currentHostId}) đang Offline nên chưa thể bàn giao Host tự động.`
          });
        }
        const isPullingToSelf = targetNodeId === config.nodeId;
        if (isPullingToSelf) {
          pendingSelfHostTakeover = {
            fromHostId: currentHostId,
            expiresAt: Date.now() + 60000
          };
        }
        let handoverRes;
        try {
          handoverRes = await peerFetch(hostResolved, '/api/remote/host-handover', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              targetNodeId,
              publicUrl: body?.publicUrl,
              cfTunnelToken: body?.cfTunnelToken
            }),
            timeoutMs: 40000
          });
        } catch (err) {
          if (isPullingToSelf && pendingSelfHostTakeover?.fromHostId === currentHostId) {
            pendingSelfHostTakeover = null;
          }
          throw err;
        }
        if (handoverRes.status === 404) {
          if (isPullingToSelf && pendingSelfHostTakeover?.fromHostId === currentHostId) {
            pendingSelfHostTakeover = null;
          }
          return sendJson(res, 502, {
            ok: false,
            error: `Máy Host "${hostResolved.node.nodeName}" đang chạy bản cũ chưa hỗ trợ dời Host từ xa. Hãy cập nhật máy Host lên bản mới nhất hoặc thao tác dời Host từ máy Host.`
          });
        }
        const handoverData = await handoverRes.json().catch(() => ({}));
        if (!handoverRes.ok || !handoverData.ok) {
          if (isPullingToSelf && pendingSelfHostTakeover?.fromHostId === currentHostId) {
            pendingSelfHostTakeover = null;
          }
          return sendJson(res, handoverRes.status, {
            ...handoverData,
            ok: false,
            error: handoverData.error || 'Không thể dời Host từ máy Host hiện tại.'
          });
        }
        if (isPullingToSelf && pendingSelfHostTakeover?.fromHostId === currentHostId) {
          pendingSelfHostTakeover = null;
        }

        if (targetNodeId !== config.nodeId && config.trustedPeers?.[targetNodeId]) {
          const targetName = handoverData.newHostName || config.trustedPeers[targetNodeId].nodeName || targetNodeId;
          if (handoverData.publicUrl) {
            config.trustedPeers[targetNodeId].remoteUrl = handoverData.publicUrl;
          }
          addMemberSwarm(config, { hubNodeId: targetNodeId, hubNodeName: targetName });
          setActiveSwarm(config, `swarm-${targetNodeId}`);
          ensureSwarmState(config);
          syncNodeSlots(config, saveConfig);
          saveConfig(config);
        }

        return sendJson(res, 200, handoverData);
      }

      if (req.method === 'POST' && pathname === '/api/swarm/memberships/active') {
        const body = await readJsonBody(req);
        const swarmId = String(body?.swarmId || '').trim();
        if (!swarmId) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu swarmId.' });
        }
        try {
          setActiveSwarm(config, swarmId, { userInitiated: true });
          syncNodeSlots(config, saveConfig);
          saveConfig(config);
          return sendJson(res, 200, await buildSwarmMembershipsPayload());
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/swarm/memberships/rename') {
        const body = await readJsonBody(req);
        const swarmId = String(body?.swarmId || '').trim();
        const name = String(body?.name || '').trim();
        if (!swarmId || !name) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu swarmId hoặc tên Swarm mới.' });
        }
        try {
          renameSwarm(config, swarmId, name);
          saveConfig(config);
          return sendJson(res, 200, await buildSwarmMembershipsPayload());
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/swarm/memberships/leave') {
        const body = await readJsonBody(req);
        const swarmId = String(body?.swarmId || '').trim();
        if (!swarmId) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu swarmId.' });
        }
        let leaveRes;
        try {
          leaveRes = leaveSwarm(config, swarmId);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
        const trustedSnapshot = discovery.getTrustedNodes();
        for (const nodeId of leaveRes.unpairNodeIds || []) {
          const peer = config.trustedPeers?.[nodeId];
          if (peer) {
            const cached = trustedSnapshot.find((n) => n.nodeId === nodeId);
            const targetUrl = getPeerBaseUrl(cached, peer);
            if (targetUrl) {
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), 3500);
              try {
                await fetch(`${targetUrl}/api/pair/unpair`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(peer) },
                  body: JSON.stringify({ hideMutual: false }),
                  signal: controller.signal
                });
              } catch {
                // Peer may be offline
              } finally {
                clearTimeout(timer);
              }
            }
            revokePeerControl(config, nodeId);
            delete config.trustedPeers[nodeId];
          }
          pairing.clearNodeRequests(nodeId);
          discovery.removeNode(nodeId);
        }
        ensureSwarmState(config);
        ensureControlAclConfig(config);
        syncNodeSlots(config, saveConfig);
        saveConfig(config);
        const payload = await buildSwarmMembershipsPayload();
        return sendJson(res, 200, {
          ...payload,
          left: leaveRes.left,
          unpaired: leaveRes.unpairNodeIds || []
        });
      }

      // === HARDWARE-AWARE AI SWARM WORKFLOW ENGINE & READINESS (Web-Auth) ===
      if (req.method === 'GET' && pathname === '/api/workflows/overview') {
        ensureSwarmState(config);
        const activeSwarmId = getActiveSwarmId(config);
        const [allNodes, ecoState] = await Promise.all([
          getLinkedNodes(),
          ecosystem.getPublicState().catch(() => null)
        ]);
        const activeNodes = allNodes.filter((n) => n.isSelf || isNodeInSwarm(config, n.nodeId, activeSwarmId));
        const quotaGraph = aiPool.buildCliQuotaGraph({ nodes: activeNodes, ecosystemState: ecoState });
        const liveMatrix = matrix.getSnapshot(activeNodes, aiPool.getPublicState(), buildMatrixExtras(activeNodes, ecoState));
        return sendJson(res, 200, workflowEngine.getOverview({
          nodes: activeNodes,
          jobs: swarm.getJobs(25),
          activeSwarmId,
          quotaGraph,
          dailyTasksState: dailyTasks.getPublicState(),
          liveMatrix
        }));
      }

      if (req.method === 'POST' && pathname === '/api/workflows/profile/save') {
        const body = await readJsonBody(req);
        const projectKey = String(body?.projectKey || '__global__').trim() || '__global__';
        const profile = workflowEngine.saveProfile(projectKey, body?.profile || body || {});
        return sendJson(res, 200, { ok: true, profile });
      }

      if (req.method === 'POST' && pathname === '/api/workflows/profile/reset') {
        const body = await readJsonBody(req);
        const projectKey = String(body?.projectKey || '__global__').trim() || '__global__';
        const profile = workflowEngine.resetProfile(projectKey);
        return sendJson(res, 200, { ok: true, profile });
      }

      if (req.method === 'POST' && pathname === '/api/workflows/profile/apply-preset') {
        const body = await readJsonBody(req);
        const projectKey = String(body?.projectKey || '__global__').trim() || '__global__';
        const presetId = String(body?.presetId || 'hardware-optimal').trim();
        const activeSwarmId = getActiveSwarmId(config);
        const allNodes = await getLinkedNodes();
        const activeNodes = allNodes.filter((n) => n.isSelf || isNodeInSwarm(config, n.nodeId, activeSwarmId));
        const out = workflowEngine.applyPreset(projectKey, presetId, {
          projectName: String(body?.projectName || ''),
          nodes: activeNodes
        });
        return sendJson(res, 200, { ok: true, ...out });
      }

      if (req.method === 'POST' && pathname === '/api/workflows/job/control') {
        const body = await readJsonBody(req);
        const action = String(body?.action || '').trim().toLowerCase();
        const jobId = String(body?.jobId || '').trim();
        if (!jobId) return sendJson(res, 400, { ok: false, error: 'Thiếu jobId.' });
        try {
          if (action === 'cancel') {
            const job = swarm.cancelJob(jobId);
            return sendJson(res, 200, { ok: true, job });
          }
          if (action === 'retry-subtask') {
            const out = await swarm.retrySubtask(jobId, String(body?.subtaskId || '').trim(), {
              targetNodeId: String(body?.targetNodeId || '').trim()
            });
            return sendJson(res, 200, out);
          }
          return sendJson(res, 400, { ok: false, error: `Thao tác không hỗ trợ: ${action}` });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }

      if (req.method === 'GET' && pathname === '/api/machine/readiness') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved || resolved.isSelf) {
          return sendJson(res, 200, await getSwarmReadinessReport());
        }
        if (!resolved.node.online) {
          return sendJson(res, 503, { ok: false, error: `Máy "${resolved.node.nodeName}" hiện đang offline.` });
        }
        try {
          const remoteRes = await peerFetch(resolved, '/api/machine/readiness');
          const data = await safeParseJsonResponse(remoteRes);
          return sendJson(res, remoteRes.status, data);
        } catch (err) {
          return sendJson(res, 502, { ok: false, error: err.message });
        }
      }

      if (req.method === 'GET' && pathname === '/api/control-acl') {
        const pinCors = buildPinCorsHeaders(req);
        if (req.headers.origin && !isTrustedPortalOrigin(req)) {
          return sendJson(res, 403, { error: 'Origin không được phép đọc Mã PIN cục bộ.' }, pinCors);
        }
        const allowPin = canExposeOwnPin(req);
        return sendJson(res, 200, {
          ok: true,
          nodeId: config.nodeId,
          pinVisible: allowPin,
          controlPin: allowPin ? config.controlPin : '',
          pairPassword: allowPin ? config.pairPassword : '',
          permissions: listControlPermissions(config, discovery.getTrustedNodes())
        }, pinCors);
      }

      if (req.method === 'POST' && pathname === '/api/control-acl/pin') {
        const pinCors = buildPinCorsHeaders(req);
        if (req.headers.origin && !isTrustedPortalOrigin(req)) {
          return sendJson(res, 403, { error: 'Origin không được phép truy cập Mã PIN cục bộ.' }, pinCors);
        }
        if (!canExposeOwnPin(req)) {
          return sendJson(res, 403, { error: 'Mã PIN chỉ có thể xem hoặc đổi trực tiếp trên chính máy đó (localhost).' }, pinCors);
        }
        const body = await readJsonBody(req);
        const result = rotateControlPin(config, body.customPin || body.customPassword || '');
        if (!result.ok) {
          return sendJson(res, 400, { error: result.error }, pinCors);
        }
        saveConfig(config);
        return sendJson(res, 200, { nodeId: config.nodeId, ...result }, pinCors);
      }

      if (req.method === 'POST' && pathname === '/api/control-acl/grant') {
        const pinCors = buildPinCorsHeaders(req);
        if (req.headers.origin && !isTrustedPortalOrigin(req)) {
          return sendJson(res, 403, { error: 'Origin không được phép cấp quyền điều khiển.' }, pinCors);
        }
        const body = await readJsonBody(req);
        const isPhysicalHost = canExposeOwnPin(req);
        if (!isPhysicalHost) {
          const rate = pairing.checkRateLimit(clientIp);
          if (!rate.allowed) {
            return sendJson(res, 429, {
              ok: false,
              error: `Nhập sai Mã PIN quá nhiều lần. Vui lòng thử lại sau ${rate.retrySec} giây.`
            }, pinCors);
          }
          const suppliedPin = String(body.pin || '').trim();
          if (!suppliedPin || !verifyControlPin(suppliedPin, config.controlPin)) {
            pairing.recordFailure(clientIp);
            return sendJson(res, 403, {
              ok: false,
              code: 'HOST_LOCAL_OR_PIN_REQUIRED',
              error: `Chỉ khi ngồi trực tiếp trên ${config.nodeName} (localhost) mới được cấp quyền không cần PIN! Từ máy khác bắt buộc phải nhập Mã PIN của ${config.nodeName}.`
            }, pinCors);
          }
          pairing.clearFailures(clientIp);
        }
        const result = grantPeerControl(config, {
          nodeId: body.nodeId,
          nodeName: body.nodeName || '',
          platform: body.platform || '',
          viaHubNodeId: body.viaHubNodeId || body.hubNodeId || '',
          swarmId: body.swarmId || '',
          allowSwarmSibling: true,
          grantedBy: isPhysicalHost ? 'owner' : 'pin'
        });
        if (!result.ok) {
          return sendJson(res, 400, { error: result.error }, pinCors);
        }
        saveConfig(config);
        agentTunnel.notifyControlAcl(body.nodeId, true);
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, 200, {
          ok: true,
          entry: result.entry,
          permissions: listControlPermissions(config, discovery.getTrustedNodes())
        }, pinCors);
      }

      if (req.method === 'POST' && pathname === '/api/control-acl/revoke') {
        const pinCors = buildPinCorsHeaders(req);
        if (req.headers.origin && !isTrustedPortalOrigin(req)) {
          return sendJson(res, 403, { error: 'Origin không được phép thu hồi quyền điều khiển.' }, pinCors);
        }
        const body = await readJsonBody(req);
        const result = revokePeerControl(config, body.nodeId);
        saveConfig(config);
        agentTunnel.notifyControlAcl(body.nodeId, false);
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, 200, {
          ok: true,
          removed: result.removed,
          permissions: listControlPermissions(config, discovery.getTrustedNodes())
        }, pinCors);
      }

      if (req.method === 'POST' && pathname === '/api/mesh/control-acl/unlock') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, {
            ok: true,
            granted: true,
            targetNodeId: config.nodeId,
            targetNodeName: config.nodeName
          });
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/control-acl/unlock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin: body.pin || '' })
        });
        const data = await remoteRes.json().catch(() => ({ ok: false, error: 'Phản hồi không hợp lệ từ máy đích.' }));
        if (remoteRes.ok) {
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      if (req.method === 'POST' && pathname === '/api/mesh/control-acl/relinquish') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          return sendJson(res, 400, { error: 'Không thể tự bỏ quyền điều khiển chính máy này.' });
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/control-acl/relinquish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        });
        const data = await remoteRes.json().catch(() => ({ ok: false, error: 'Phản hồi không hợp lệ từ máy đích.' }));
        if (remoteRes.ok) {
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      // Local UI initiates Step 1 pairing to another machine (LAN IP OR Internet Custom Domain!)
      if (req.method === 'POST' && pathname === '/api/pair/initiate') {
        const body = await readJsonBody(req);
        const { targetNodeId, targetNodeName, targetUrl: rawTargetUrl, targetIp, targetPort = 48788, targetPassword } = body;
        const targetUrl = rawTargetUrl
          ? normalizeEndpointUrl(rawTargetUrl)
          : (targetIp ? normalizeEndpointUrl(`${targetIp}:${targetPort}`) : '');

        if (!targetUrl || !targetPassword) {
          return sendJson(res, 400, { error: 'Vui lòng nhập địa chỉ máy đích và mật khẩu.' });
        }

        let resolvedNodeId = targetNodeId;
        let resolvedNodeName = targetNodeName;
        let discoveredPublicUrl = '';
        if (!resolvedNodeId) {
          const probed = await discovery.probeManualUrl(targetUrl);
          if (!probed) return sendJson(res, 502, { error: `Không kết nối được tới ${targetUrl}` });
          resolvedNodeId = probed.nodeId;
          resolvedNodeName = probed.nodeName;
          discoveredPublicUrl = probed.publicUrl || '';
        }

        if (config.trustedPeers[resolvedNodeId]) {
          return sendJson(res, 409, { error: 'Hai máy này đã liên kết với nhau rồi.' });
        }

        // If the target machine ALREADY sent us an incoming pairing request, entering its password here
        // automatically completes the approval instead of creating a duplicate crossing request!
        const existingInc = pairing.findIncomingBySender(resolvedNodeId);
        if (existingInc) {
          const approveRes = await fetch(`http://127.0.0.1:${config.httpPort}/api/pair/approve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reqId: existingInc.reqId, requesterPassword: targetPassword })
          });
          const approveData = await approveRes.json();
          return sendJson(res, approveRes.status, approveData);
        }

        config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== resolvedNodeId);
        saveConfig(config);

        const targetIsLan = isPrivateLanUrl(targetUrl);
        const outReq = pairing.createOutgoing({
          targetNodeId: resolvedNodeId,
          targetNodeName: resolvedNodeName || resolvedNodeId,
          targetUrl,
          targetLanUrl: targetIsLan ? targetUrl : '',
          targetRemoteUrl: !targetIsLan ? targetUrl : discoveredPublicUrl
        });

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);
        try {
          const localLanUrl = `http://${getPrimaryLanIp()}:${config.httpPort}`;
          const remoteRes = await fetch(`${targetUrl}/api/pair/request`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              reqId: outReq.reqId,
              fromNodeId: config.nodeId,
              fromNodeName: config.nodeName,
              fromPlatform: os.platform(),
              fromPort: config.httpPort,
              fromLanUrl: localLanUrl,
              fromPublicUrl: tunnel.getActivePublicUrl(),
              targetPassword,
              halfSecretA: outReq.halfSecretA
            }),
            signal: controller.signal
          });
          clearTimeout(timer);
          const data = await remoteRes.json();
          if (!remoteRes.ok) {
            pairing.deleteOutgoing(outReq.reqId);
            return sendJson(res, remoteRes.status, { error: data.error || 'Máy đích từ chối yêu cầu.' });
          }
          if (data.paired && data.autoCompleted && data.halfSecretB) {
            // Crossing auto-pair succeeded immediately on BOTH sides!
            const sharedSecret = deriveSharedSecret(outReq.halfSecretA, data.halfSecretB, config.nodeId, resolvedNodeId);
            const cleanLan = targetIsLan ? targetUrl : '';
            const cleanRemote = data.targetPublicUrl
              ? normalizeEndpointUrl(data.targetPublicUrl)
              : (!targetIsLan ? targetUrl : discoveredPublicUrl);
            let lanIp = '';
            let httpPort = 48788;
            if (cleanLan) {
              try {
                const u = new URL(cleanLan);
                lanIp = u.hostname;
                httpPort = Number(u.port) || 48788;
              } catch {}
            }
            const prevAutoSwarmIds = preservePeerSwarmIds(resolvedNodeId, ownSwarmId(config));
            config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== resolvedNodeId);
            config.trustedPeers[resolvedNodeId] = {
              nodeId: resolvedNodeId,
              nodeName: data.targetNodeName || resolvedNodeName || resolvedNodeId,
              lanIp,
              httpPort,
              lanUrl: cleanLan,
              remoteUrl: cleanRemote,
              platform: data.targetPlatform || 'unknown',
              sharedSecret,
              pairedAt: new Date().toISOString(),
              swarmIds: prevAutoSwarmIds
            };
            tagPeerSwarm(config, resolvedNodeId, ownSwarmId(config));
            ensureSwarmState(config);
            saveConfig(config);
            pairing.clearNodeRequests(resolvedNodeId);
            await discovery.syncAll();
            return sendJson(res, 200, {
              ok: true,
              paired: true,
              message: data.message || `🎉 Đã tự động liên kết thành công với ${data.targetNodeName || resolvedNodeName}!`
            });
          }
          if (data.targetPublicUrl) outReq.targetRemoteUrl = normalizeEndpointUrl(data.targetPublicUrl);
          return sendJson(res, 200, {
            ok: true,
            reqId: outReq.reqId,
            message: data.message
          });
        } catch (err) {
          clearTimeout(timer);
          pairing.deleteOutgoing(outReq.reqId);
          return sendJson(res, 502, { error: `Không gọi được tới máy đích (${targetUrl}): ${err.message}` });
        }
      }

      // Local UI approves Step 2 incoming request (tries direct callback first, falls back to NAT Claim!)
      if (req.method === 'POST' && pathname === '/api/pair/approve') {
        const body = await readJsonBody(req);
        const { reqId, requesterPassword } = body;
        if (!reqId || !requesterPassword) {
          return sendJson(res, 400, { error: 'Vui lòng nhập mật khẩu của máy gửi yêu cầu.' });
        }

        const inc = pairing.getIncoming(reqId);
        if (!inc) {
          return sendJson(res, 404, { error: 'Yêu cầu liên kết không còn tồn tại hoặc đã hết hạn.' });
        }

        const halfSecretB = crypto.randomBytes(32).toString('hex');
        const tryUrls = [inc.fromRemoteUrl, inc.fromLanUrl, inc.fromUrl].filter(Boolean);
        const uniqueUrls = Array.from(new Set(tryUrls));

        let directError = null;
        for (const cbUrl of uniqueUrls) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 4500);
          try {
            const remoteRes = await fetch(`${cbUrl}/api/pair/complete`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                reqId: inc.reqId,
                fromNodeId: config.nodeId,
                fromNodeName: config.nodeName,
                fromPlatform: os.platform(),
                fromPort: config.httpPort,
                fromPublicUrl: tunnel.getActivePublicUrl(),
                requesterPassword,
                halfSecretB
              }),
              signal: controller.signal
            });
            clearTimeout(timer);
            const data = await remoteRes.json();
            if (remoteRes.status === 401 || remoteRes.status === 429) {
              return sendJson(res, remoteRes.status, { error: data.error || 'Mật khẩu của máy yêu cầu không đúng!' });
            }
            if (remoteRes.ok && data.paired) {
              const sharedSecret = deriveSharedSecretLegacy(inc.halfSecretA, halfSecretB, inc.fromNodeId, config.nodeId);
              const peerLanUrl = inc.fromLanUrl || (isPrivateLanUrl(cbUrl) ? cbUrl : '');
              const peerRemoteUrl = data.publicUrl
                ? normalizeEndpointUrl(data.publicUrl)
                : (inc.fromRemoteUrl || (!isPrivateLanUrl(cbUrl) ? cbUrl : ''));

              let lanIp = '';
              let httpPort = 48788;
              if (peerLanUrl) {
                try {
                  const u = new URL(peerLanUrl);
                  lanIp = u.hostname;
                  httpPort = Number(u.port) || 48788;
                } catch {}
              }

              const prevApproveSwarmIds = preservePeerSwarmIds(inc.fromNodeId, ownSwarmId(config));
              config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== inc.fromNodeId);
              config.trustedPeers[inc.fromNodeId] = {
                nodeId: inc.fromNodeId,
                nodeName: inc.fromNodeName,
                lanIp,
                httpPort,
                lanUrl: peerLanUrl,
                remoteUrl: peerRemoteUrl,
                platform: inc.fromPlatform,
                sharedSecret,
                pairedAt: new Date().toISOString(),
                swarmIds: prevApproveSwarmIds
              };
              tagPeerSwarm(config, inc.fromNodeId, ownSwarmId(config));
              ensureSwarmState(config);
              saveConfig(config);
              pairing.deleteIncoming(reqId);
              await discovery.syncAll();

              return sendJson(res, 200, {
                ok: true,
                paired: true,
                peer: { nodeId: inc.fromNodeId, nodeName: inc.fromNodeName }
              });
            }
          } catch (err) {
            clearTimeout(timer);
            directError = err.message;
          }
        }

        // Direct callback unreachable (requester is behind NAT without its own domain) -> Queue for NAT Claim!
        inc.approval = { requesterPassword, halfSecretB, createdAt: Date.now() };
        inc.lastError = null;
        return sendJson(res, 200, {
          ok: true,
          paired: false,
          waitingClaim: true,
          message: `Đã lưu xác nhận! Đang đợi máy "${inc.fromNodeName}" (sau NAT) tự nhận khóa trong vài giây...${directError ? '' : ''}`
        });
      }

      // Reject incoming pairing request
      if (req.method === 'POST' && pathname === '/api/pair/reject') {
        const body = await readJsonBody(req);
        const inc = pairing.getIncoming(body.reqId);
        if (inc) {
          pairing.deleteIncoming(body.reqId);
          const cbUrl = inc.fromRemoteUrl || inc.fromLanUrl || inc.fromUrl;
          if (cbUrl) {
            fetch(`${cbUrl}/api/pair/reject-notify`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ reqId: inc.reqId, fromNodeId: config.nodeId })
            }).catch(() => {});
          }
        }
        return sendJson(res, 200, { ok: true });
      }

      // Cancel outgoing pairing request
      if (req.method === 'POST' && pathname === '/api/pair/cancel') {
        const body = await readJsonBody(req);
        pairing.deleteOutgoing(body.reqId);
        return sendJson(res, 200, { ok: true });
      }

      // Remove/Unlink a trusted peer
      if (req.method === 'POST' && pathname === '/api/pair/remove') {
        const body = await readJsonBody(req);
        const { nodeId, hide = false, hideMutual = false } = body;
        if (!nodeId) return sendJson(res, 400, { error: 'Thiếu nodeId.' });

        const peer = config.trustedPeers?.[nodeId];
        if (peer) {
          const cached = discovery.getTrustedNodes().find((n) => n.nodeId === nodeId);
          const targetUrl = getPeerBaseUrl(cached, peer);
          if (targetUrl) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 3500);
            try {
              await fetch(`${targetUrl}/api/pair/unpair`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(peer) },
                body: JSON.stringify({ hideMutual: Boolean(hideMutual) }),
                signal: controller.signal
              });
            } catch {
              // Peer may be offline
            } finally {
              clearTimeout(timer);
            }
          }
          revokePeerControl(config, nodeId);
          delete config.trustedPeers[nodeId];
        } else {
          revokePeerControl(config, nodeId);
        }

        if (hide || hideMutual) {
          addBlockedPeer(nodeId, peer?.nodeName || body.nodeName || nodeId);
        }
        pairing.clearNodeRequests(nodeId);
        discovery.removeNode(nodeId);
        ensureSwarmState(config);
        ensureControlAclConfig(config);
        syncNodeSlots(config, saveConfig);
        saveConfig(config);
        return sendJson(res, 200, { ok: true, removed: nodeId, hidden: Boolean(hide || hideMutual) });
      }

      // Update custom remote domain for an already-linked peer
      if (req.method === 'POST' && pathname === '/api/peers/update-remote') {
        const body = await readJsonBody(req);
        const peer = config.trustedPeers?.[body.nodeId];
        if (!peer) return sendJson(res, 404, { error: 'Không tìm thấy máy đã liên kết.' });
        peer.remoteUrl = body.remoteUrl && body.remoteUrl.trim() ? normalizeEndpointUrl(body.remoteUrl.trim()) : '';
        saveConfig(config);
        await discovery.pollTrustedPeers();
        return sendJson(res, 200, { ok: true, remoteUrl: peer.remoteUrl });
      }

      // Update MAC address for Wake-on-LAN
      if (req.method === 'POST' && pathname === '/api/peers/update-mac') {
        const body = await readJsonBody(req);
        const peer = config.trustedPeers?.[body.nodeId];
        if (!peer) return sendJson(res, 404, { error: 'Không tìm thấy máy đã liên kết.' });
        const norm = body.macAddress && body.macAddress.trim() ? normalizeMac(body.macAddress) : '';
        if (body.macAddress && body.macAddress.trim() && !norm) {
          return sendJson(res, 400, { error: 'Địa chỉ MAC không hợp lệ (vd: AA:BB:CC:DD:EE:FF).' });
        }
        peer.macAddress = norm;
        saveConfig(config);
        return sendJson(res, 200, { ok: true, macAddress: peer.macAddress });
      }

      // Wake-on-LAN (1-click using auto-saved MACs! Supports multi-NIC MACs + LAN/Android Relay!)
      if (req.method === 'POST' && pathname === '/api/mesh/wol') {
        const body = await readJsonBody(req);
        let macs = [];
        if (Array.isArray(body.macAddresses)) macs.push(...body.macAddresses);
        if (body.macAddress) macs.push(body.macAddress);
        let broadcastIp = body.broadcastIp || '';
        let targetName = body.macAddress || body.targetNodeId || '';

        if (body.targetNodeId) {
          if (body.targetNodeId === config.nodeId) {
            const selfMac = syncSelfMacToConfig();
            macs.push(...selfMac.macAddresses, selfMac.macAddress);
            broadcastIp = broadcastIp || selfMac.broadcastIp;
            targetName = config.nodeName;
          } else {
            const peer = config.trustedPeers?.[body.targetNodeId];
            if (peer) {
              if (peer.platform === 'android') {
                const resolvedMob = findLinkedTarget(body.targetNodeId, null);
                if (resolvedMob?.node?.online) {
                  const wakeAction = body.unlock ? 'wake_and_unlock' : 'wake';
                  const wakeRes = await peerFetch(resolvedMob, '/api/control/exec', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      action: wakeAction,
                      ...(body.pin ? { pin: body.pin } : {}),
                      ...(body.lockType ? { lockType: body.lockType } : {})
                    })
                  });
                  const wakeData = await wakeRes.json().catch(() => ({}));
                  return sendJson(res, wakeRes.ok ? 200 : wakeRes.status, {
                    ok: wakeRes.ok,
                    mac: 'SCREEN-WAKE',
                    targetName: peer.nodeName,
                    unlocked: wakeData.unlocked,
                    message: wakeData.message || `Đã đánh thức màn hình ${peer.nodeName}!`
                  });
                }
                return sendJson(res, 400, {
                  error: `Thiết bị Android "${peer.nodeName}" hiện đang offline — không thể bật nguồn từ xa khi máy tắt nguồn hoàn toàn (chỉ đánh thức khi TunLink Keep-Alive đang chạy).`
                });
              }
              if (Array.isArray(peer.macAddresses)) macs.push(...peer.macAddresses);
              if (peer.macAddress) macs.push(peer.macAddress);
              broadcastIp = broadcastIp || peer.broadcastIp || '';
              targetName = peer.nodeName || body.targetNodeId;
            }
          }
        }

        const uniqueMacs = Array.from(new Set(macs.map((m) => normalizeMac(m)).filter(Boolean)));
        if (uniqueMacs.length === 0) {
          return sendJson(res, 400, { error: `Máy "${targetName}" chưa có địa chỉ MAC đã lưu. Hãy bật máy đó online 1 lần (hoặc bấm 🖧 MAC để gán thủ công).` });
        }

        if (body.relayNodeId && body.relayNodeId !== config.nodeId) {
          const relay = findLinkedTarget(body.relayNodeId, null);
          if (!relay || relay.isSelf || !relay.node?.online) {
            return sendJson(res, 503, { error: 'Máy trung gian (Relay) đang offline.' });
          }
          const remoteRes = await peerFetch(relay, '/api/wol/relay', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ macAddress: uniqueMacs[0], macAddresses: uniqueMacs, broadcastIp })
          });
          const data = await remoteRes.json();
          return sendJson(res, remoteRes.status, { ...data, relayedBy: relay.node.nodeName, targetName });
        }

        const wolRes = await sendWakeOnLanMany(uniqueMacs, broadcastIp);

        // Best-effort fan-out via up to 3 online Swarm peers so waking works across LAN segments / 4G
        const ownId = ownSwarmId(config);
        const autoRelays = discovery
          .getTrustedNodes()
          .filter(
            (n) =>
              n.online &&
              !n.isSelf &&
              n.deviceType !== 'browser' &&
              n.nodeId !== body.targetNodeId &&
              isNodeInSwarm(config, n.nodeId, ownId) &&
              config.trustedPeers?.[n.nodeId]
          )
          .slice(0, 3);

        const relayedBy = [];
        if (autoRelays.length > 0) {
          const results = await Promise.allSettled(
            autoRelays.map(async (n) => {
              const target = findLinkedTarget(n.nodeId, null);
              if (!target || target.isSelf) return null;
              const r = await peerFetch(
                target,
                '/api/wol/relay',
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ macAddress: uniqueMacs[0], macAddresses: uniqueMacs, broadcastIp })
                },
                { timeoutMs: 4000 }
              );
              return r.ok ? (n.nodeName || n.nodeId) : null;
            })
          );
          for (const item of results) {
            if (item.status === 'fulfilled' && item.value) relayedBy.push(item.value);
          }
        }

        return sendJson(res, 200, {
          ...wolRes,
          targetName,
          ...(relayedBy.length > 0 ? { relayedBy } : {})
        });
      }

      // Live Telemetry (CPU/RAM/GPU/Battery)
      if (req.method === 'GET' && pathname === '/api/mesh/telemetry') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, await getLiveTelemetry());
        }
        if (isBrowserBridgeNode(resolved) && !agentTunnel.hasSession(resolved.node?.nodeId)) {
          return sendJson(res, 200, {
            unsupported: true,
            isBrowserNode: true,
            nodeId: resolved.node?.nodeId || nodeId,
            nodeName: resolved.node?.nodeName || 'Web Browser',
            platform: resolved.node?.platform || 'web',
            message: 'Nút trình duyệt Web không cung cấp thông số phần cứng trực tiếp.'
          });
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        try {
          const remoteRes = await peerFetch(resolved, '/api/control/telemetry');
          const data = await parseRemoteJsonSafe(remoteRes, 'Không đọc được thông số từ máy đích.');
          return sendJson(res, remoteRes.status, data);
        } catch (err) {
          return sendJson(res, 502, { error: `Không kết nối được telemetry tới ${resolved.node?.nodeName || nodeId}: ${err.message}` });
        }
      }

      // Top Processes list
      if (req.method === 'GET' && pathname === '/api/mesh/processes') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, { processes: await getTopProcesses(15) });
        }
        if (isBrowserBridgeNode(resolved) && !agentTunnel.hasSession(resolved.node?.nodeId)) {
          return sendJson(res, 200, { processes: [], unsupported: true, isBrowserNode: true });
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        try {
          const remoteRes = await peerFetch(resolved, '/api/control/processes');
          const data = await parseRemoteJsonSafe(remoteRes, 'Không đọc được danh sách tiến trình từ máy đích.');
          return sendJson(res, remoteRes.status, data);
        } catch (err) {
          return sendJson(res, 502, { error: `Không lấy được tiến trình từ ${resolved.node?.nodeName || nodeId}: ${err.message}` });
        }
      }

      // Execute System Control Action (Power / Clipboard / Volume / Open URL / Kill Process)
      if (req.method === 'POST' && pathname === '/api/mesh/control') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        const ctrlFlowId = matrix.beginFlow({
          fromNodeId: config.nodeId,
          fromNodeName: config.nodeName,
          toNodeId: resolved.node?.nodeId || config.nodeId,
          toNodeName: resolved.node?.nodeName || config.nodeName,
          actionType: 'remote-control',
          actionLabel: `🎮 Điều khiển: ${body.action || 'action'}`,
          detail: body.url || body.text || body.pid || ''
        });
        try {
          if (resolved.isSelf) {
            const result = await handleLocalControlAction(body);
            matrix.endFlow(ctrlFlowId, { status: 'done' });
            return sendJson(res, 200, result);
          }
          if (!resolved.node.online) {
            matrix.endFlow(ctrlFlowId, { status: 'error', detail: 'Offline' });
            return sendJson(res, 503, { error: 'Máy đích đang offline.' });
          }
          const remoteRes = await peerFetch(resolved, '/api/control/exec', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          });
          matrix.endFlow(ctrlFlowId, { status: remoteRes.ok ? 'done' : 'error' });
          const data = await parseRemoteJsonSafe(remoteRes, 'Phản hồi điều khiển không hợp lệ từ máy đích.');
          return sendJson(res, remoteRes.status, data);
        } catch (err) {
          matrix.endFlow(ctrlFlowId, { status: 'error', detail: err.message });
          return sendJson(res, 502, { error: `Điều khiển máy đích thất bại: ${err.message}` });
        }
      }

      // OS-Aware Essential Software Catalog & Status for Any Machine in the Mesh
      if (req.method === 'GET' && pathname === '/api/mesh/machine/software') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, await detectMachineSoftwareStatus());
        }
        const peerPlatform = normalizePlatform(resolved.node.platform);
        const fallbackCatalog = getEssentialSoftwareCatalog(peerPlatform);
        if (!resolved.node.online) {
          return sendJson(res, 200, {
            ok: true,
            offline: true,
            platform: peerPlatform,
            osLabel: getPlatformDisplayLabel(peerPlatform),
            hostname: resolved.node.nodeName || '',
            osUser: resolved.node.osUser || '',
            items: peerPlatform === 'android' ? [] : fallbackCatalog.map((i) => ({ ...i, installed: false, detail: 'Máy đang offline' }))
          });
        }
        try {
          const includeSys = url.searchParams.get('includeSystem') === '1' || url.searchParams.get('includeSystem') === 'true';
          const swPath = includeSys ? '/api/machine/software?includeSystem=1' : '/api/machine/software';
          const remoteRes = await peerFetch(resolved, swPath);
          if (remoteRes.ok) {
            return sendJson(res, 200, await remoteRes.json());
          }
          if (remoteRes.status === 404) {
            if (peerPlatform === 'android') {
              return sendJson(res, 200, {
                ok: true,
                peerNeedsUpdate: true,
                platform: 'android',
                osLabel: 'Android',
                hostname: resolved.node.nodeName || '',
                osUser: 'Android',
                apps: [],
                items: []
              });
            }
            return sendJson(res, 200, {
              ok: true,
              peerNeedsUpdate: true,
              platform: peerPlatform,
              osLabel: getPlatformDisplayLabel(peerPlatform),
              hostname: resolved.node.nodeName || '',
              osUser: resolved.node.osUser || '',
              items: fallbackCatalog.map((i) => ({ ...i, installed: false, detail: 'Cập nhật TunLink máy đích lên v5.10.0 để cài 1 chạm' }))
            });
          }
          const errData = await remoteRes.json().catch(() => ({}));
          return sendJson(res, remoteRes.status, {
            ...errData,
            error: errData.error || 'Không quét được phần mềm máy đích.'
          });
        } catch (err) {
          return sendJson(res, 502, { error: `Lỗi kết nối máy đích: ${err.message}` });
        }
      }

      // Install Essential Software on Local or Remote Target Machine (OS-Aware)
      if (req.method === 'POST' && pathname === '/api/mesh/machine/software/install') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          const out = await installMachineSoftware({ id: body.id, sudoPassword: body.sudoPassword || '' });
          const idLow = String(body.id || '').toLowerCase();
          if ((idLow === 'strata' || idLow === 'basalt' || idLow === 'ollama') && out.ok) {
            invalidateSystemProfileCache();
            if (idLow === 'strata' && out.strata?.available) {
              await syncLocalStrataInPool(out.strata);
            }
            desktopTunnelClient.pushProfilesNow().catch(() => {});
          }
          // FIX(iss-4d4df39c): apt/dpkg lock => HTTP 409 (aptLockBusy) theo iss-6ea81311.
        const softwareInstallResponse = toSoftwareInstallHttpResponse(out);
        return sendJson(res, softwareInstallResponse.status, softwareInstallResponse.payload);
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const peerPlatform = normalizePlatform(resolved.node.platform);
        if (peerPlatform === 'android') {
          const androidUrls = {
            'android-tailscale': 'https://play.google.com/store/apps/details?id=com.tailscale.ipn',
            'android-rustdesk': 'https://github.com/rustdesk/rustdesk/releases/latest',
            'android-crossdesk': 'https://github.com/kunkundi/crossdesk/releases/latest'
          };
          const targetUrl = androidUrls[String(body.id || '').toLowerCase()];
          if (!targetUrl) return sendJson(res, 400, { error: 'Mã ứng dụng Android không hợp lệ.' });
          const remoteRes = await peerFetch(resolved, '/api/control/exec', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'open_url', value: targetUrl })
          });
          const data = await remoteRes.json().catch(() => ({}));
          return sendJson(res, remoteRes.status, {
            ...data,
            ok: remoteRes.ok,
            message: remoteRes.ok ? `Đã mở trang tải ứng dụng trên điện thoại ${resolved.node.nodeName}!` : (data.error || 'Không mở được link trên Android.')
          });
        }
        const remoteRes = await peerFetch(resolved, '/api/machine/software/install', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: body.id, sudoPassword: body.sudoPassword || '' })
        });
        if (remoteRes.status === 404) {
          return sendJson(res, 400, { error: `Máy "${resolved.node.nodeName}" đang chạy phiên bản TunLink cũ. Hãy cập nhật máy đó lên v5.10.0 trong tab Cập nhật trước.` });
        }
        const data = await remoteRes.json().catch(() => ({}));
        // FIX(iss-4d4df39c): peer cũ/proxy cache có thể trả 200 kèm aptLockBusy dạng chuỗi "true"
        // (JSON) -> bắt buộc chuẩn hoá lại thành 409 + code aptLockBusy, nếu không UI/CLI sẽ báo
        // "cài đặt thành công" trong khi apt/dpkg vẫn đang giữ lock và không hề retry.
        const proxiedInstall = toSoftwareInstallHttpResponse(data);
        if (proxiedInstall.status === 409) return sendJson(res, 409, proxiedInstall.payload);
        const idLow = String(body.id || '').toLowerCase();
        if (remoteRes.ok && (idLow === 'strata' || idLow === 'basalt' || idLow === 'ollama')) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            ...(data.strata ? { strata: data.strata } : {}),
            ...(data.basalt ? { basalt: data.basalt } : {}),
            ...(data.ollama ? { ollama: data.ollama } : {})
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      // Check Software Updates on Local or Remote Target Machine
      if ((req.method === 'GET' || req.method === 'POST') && pathname === '/api/mesh/machine/software/check-updates') {
        const body = req.method === 'POST' ? await readJsonBody(req).catch(() => ({})) : {};
        const nodeId = url.searchParams.get('nodeId') || body.targetNodeId || config.nodeId;
        const force = url.searchParams.get('force') === '1' || body.force === true;
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, await checkMachineSoftwareUpdates({ force }));
        }
        if (!resolved.node.online) {
          return sendJson(res, 200, { ok: true, offline: true, updatableCount: 0, items: [], error: 'Máy đích đang offline.' });
        }
        try {
          const remoteRes = await peerFetch(resolved, `/api/machine/software/check-updates${force ? '?force=1' : ''}`, {
            method: 'GET',
            timeoutMs: 35000
          });
          const data = await readJsonSafe(remoteRes);
          return sendJson(res, remoteRes.status, data);
        } catch (err) {
          return sendJson(res, 502, { error: `Lỗi kiểm tra cập nhật trên máy đích: ${err.message}` });
        }
      }

      // Update One Software Package OR All Installed Updatable Software ('all-updates')
      if (req.method === 'POST' && pathname === '/api/mesh/machine/software/update') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          const out = await updateMachineSoftware({
            id: body.id || 'all-updates',
            sudoPassword: body.sudoPassword || '',
            updateAllInstalled: Boolean(body.updateAllInstalled)
          });
          if (out.ok) {
            invalidateSystemProfileCache();
            desktopTunnelClient.pushProfilesNow().catch(() => {});
          }
          return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/machine/software/update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 300000,
          body: JSON.stringify({
            id: body.id || 'all-updates',
            sudoPassword: body.sudoPassword || '',
            updateAllInstalled: Boolean(body.updateAllInstalled)
          })
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            ...(data.strata ? { strata: data.strata } : {}),
            ...(data.basalt ? { basalt: data.basalt } : {}),
            ...(data.ollama ? { ollama: data.ollama } : {})
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      // Inspect Auto-Login on Boot Status for Local or Remote Machine
      if (req.method === 'GET' && pathname === '/api/mesh/machine/autologin') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, await getAutoLoginStatus());
        }
        const peerPlatform = normalizePlatform(resolved.node.platform);
        if (!resolved.node.online) {
          return sendJson(res, 200, {
            ok: true,
            supported: peerPlatform !== 'android',
            offline: true,
            platform: peerPlatform,
            osLabel: getPlatformDisplayLabel(peerPlatform),
            enabled: false,
            username: resolved.node.osUser || '',
            currentUser: resolved.node.osUser || '',
            tunlinkAutoStart: false
          });
        }
        try {
          const remoteRes = await peerFetch(resolved, '/api/machine/autologin');
          if (remoteRes.ok) {
            return sendJson(res, 200, await remoteRes.json());
          }
          if (remoteRes.status === 404) {
            return sendJson(res, 200, {
              ok: true,
              supported: true,
              peerNeedsUpdate: true,
              platform: peerPlatform,
              osLabel: getPlatformDisplayLabel(peerPlatform),
              enabled: false,
              username: resolved.node.osUser || '',
              currentUser: resolved.node.osUser || '',
              tunlinkAutoStart: false
            });
          }
          const errData = await remoteRes.json().catch(() => ({}));
          return sendJson(res, remoteRes.status, {
            ...errData,
            error: errData.error || 'Không kiểm tra được trạng thái tự đăng nhập.'
          });
        } catch (err) {
          return sendJson(res, 502, { error: `Lỗi kết nối máy đích: ${err.message}` });
        }
      }

      // Configure Auto-Login on Boot + Auto-Start TunLink on Local or Remote Machine
      if (req.method === 'POST' && pathname === '/api/mesh/machine/autologin') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          const out = await configureAutoLogin({
            enabled: body.enabled !== false,
            username: body.username || '',
            password: body.password || '',
            domain: body.domain || '',
            sudoPassword: body.sudoPassword || '',
            savePassword: body.savePassword !== false
          });
          return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/machine/autologin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enabled: body.enabled !== false,
            username: body.username || '',
            password: body.password || '',
            lockType: body.lockType || '',
            domain: body.domain || '',
            sudoPassword: body.sudoPassword || '',
            savePassword: body.savePassword !== false
          })
        });
        if (remoteRes.status === 404) {
          return sendJson(res, 400, { error: `Máy "${resolved.node.nodeName}" đang chạy phiên bản TunLink cũ. Hãy cập nhật máy đó lên v5.10.0 trước.` });
        }
        const data = await remoteRes.json().catch(() => ({}));
        const idLow = String(body.id || '').toLowerCase();
        if (remoteRes.ok && (idLow === 'strata' || idLow === 'basalt' || idLow === 'ollama')) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            ...(data.strata ? { strata: data.strata } : {}),
            ...(data.basalt ? { basalt: data.basalt } : {}),
            ...(data.ollama ? { ollama: data.ollama } : {})
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      // Check Software Updates on Local or Remote Target Machine
      if ((req.method === 'GET' || req.method === 'POST') && pathname === '/api/mesh/machine/software/check-updates') {
        const body = req.method === 'POST' ? await readJsonBody(req).catch(() => ({})) : {};
        const nodeId = url.searchParams.get('nodeId') || body.targetNodeId || config.nodeId;
        const force = url.searchParams.get('force') === '1' || body.force === true;
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, await checkMachineSoftwareUpdates({ force }));
        }
        if (!resolved.node.online) {
          return sendJson(res, 200, { ok: true, offline: true, updatableCount: 0, items: [], error: 'Máy đích đang offline.' });
        }
        try {
          const remoteRes = await peerFetch(resolved, `/api/machine/software/check-updates${force ? '?force=1' : ''}`, {
            method: 'GET',
            timeoutMs: 35000
          });
          const data = await readJsonSafe(remoteRes);
          return sendJson(res, remoteRes.status, data);
        } catch (err) {
          return sendJson(res, 502, { error: `Lỗi kiểm tra cập nhật trên máy đích: ${err.message}` });
        }
      }

      // Update One Software Package OR All Installed Updatable Software ('all-updates')
      if (req.method === 'POST' && pathname === '/api/mesh/machine/software/update') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          const out = await updateMachineSoftware({
            id: body.id || 'all-updates',
            sudoPassword: body.sudoPassword || '',
            updateAllInstalled: Boolean(body.updateAllInstalled)
          });
          if (out.ok) {
            invalidateSystemProfileCache();
            desktopTunnelClient.pushProfilesNow().catch(() => {});
          }
          return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/machine/software/update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 300000,
          body: JSON.stringify({
            id: body.id || 'all-updates',
            sudoPassword: body.sudoPassword || '',
            updateAllInstalled: Boolean(body.updateAllInstalled)
          })
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            ...(data.strata ? { strata: data.strata } : {}),
            ...(data.basalt ? { basalt: data.basalt } : {}),
            ...(data.ollama ? { ollama: data.ollama } : {})
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      if (req.method === 'POST' && pathname === '/api/mesh/machine/credentials') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          const out = await configureSavedOsCredentials({
            action: body.action || 'save',
            username: body.username || '',
            password: body.password || '',
            domain: body.domain || '',
            enableAutoLogin: Boolean(body.enableAutoLogin),
            disableScreenLock: body.disableScreenLock !== false
          });
          return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/machine/credentials', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: body.action || 'save',
            username: body.username || '',
            password: body.password || '',
            lockType: body.lockType || '',
            domain: body.domain || '',
            enableAutoLogin: Boolean(body.enableAutoLogin),
            disableScreenLock: body.disableScreenLock !== false
          })
        });
        if (remoteRes.status === 404) {
          return sendJson(res, 400, { error: `Máy "${resolved.node.nodeName}" đang chạy phiên bản TunLink cũ. Hãy cập nhật máy đó lên v5.17.55 trước.` });
        }
        const data = await remoteRes.json().catch(() => ({}));
        const idLow = String(body.id || '').toLowerCase();
        if (remoteRes.ok && (idLow === 'strata' || idLow === 'basalt' || idLow === 'ollama')) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            ...(data.strata ? { strata: data.strata } : {}),
            ...(data.basalt ? { basalt: data.basalt } : {}),
            ...(data.ollama ? { ollama: data.ollama } : {})
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      // Check Software Updates on Local or Remote Target Machine
      if ((req.method === 'GET' || req.method === 'POST') && pathname === '/api/mesh/machine/software/check-updates') {
        const body = req.method === 'POST' ? await readJsonBody(req).catch(() => ({})) : {};
        const nodeId = url.searchParams.get('nodeId') || body.targetNodeId || config.nodeId;
        const force = url.searchParams.get('force') === '1' || body.force === true;
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, await checkMachineSoftwareUpdates({ force }));
        }
        if (!resolved.node.online) {
          return sendJson(res, 200, { ok: true, offline: true, updatableCount: 0, items: [], error: 'Máy đích đang offline.' });
        }
        try {
          const remoteRes = await peerFetch(resolved, `/api/machine/software/check-updates${force ? '?force=1' : ''}`, {
            method: 'GET',
            timeoutMs: 35000
          });
          const data = await readJsonSafe(remoteRes);
          return sendJson(res, remoteRes.status, data);
        } catch (err) {
          return sendJson(res, 502, { error: `Lỗi kiểm tra cập nhật trên máy đích: ${err.message}` });
        }
      }

      // Update One Software Package OR All Installed Updatable Software ('all-updates')
      if (req.method === 'POST' && pathname === '/api/mesh/machine/software/update') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          const out = await updateMachineSoftware({
            id: body.id || 'all-updates',
            sudoPassword: body.sudoPassword || '',
            updateAllInstalled: Boolean(body.updateAllInstalled)
          });
          if (out.ok) {
            invalidateSystemProfileCache();
            desktopTunnelClient.pushProfilesNow().catch(() => {});
          }
          return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/machine/software/update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 300000,
          body: JSON.stringify({
            id: body.id || 'all-updates',
            sudoPassword: body.sudoPassword || '',
            updateAllInstalled: Boolean(body.updateAllInstalled)
          })
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            ...(data.strata ? { strata: data.strata } : {}),
            ...(data.basalt ? { basalt: data.basalt } : {}),
            ...(data.ollama ? { ollama: data.ollama } : {})
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      // Cluster Virtual Machines & AI Sandboxes Overview / Control
      if (req.method === 'GET' && pathname === '/api/mesh/vms/overview') {
        return sendJson(res, 200, await getVmClusterOverview());
      }
      if (req.method === 'POST' && pathname === '/api/mesh/vms/install-engine') {
        const body = await readJsonBody(req);
        try {
          const out = await runVmClusterOperation({
            targetNodeId: body.targetNodeId || config.nodeId,
            op: 'install-engine',
            payload: body
          });
          return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
        } catch (err) {
          return sendJson(res, err.status || 400, err.payload || { ok: false, error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/mesh/vms/create') {
        const body = await readJsonBody(req);
        try {
          const out = await runVmClusterOperation({
            targetNodeId: body.targetNodeId || config.nodeId,
            op: 'create',
            payload: body
          });
          return sendJson(res, 200, out);
        } catch (err) {
          return sendJson(res, err.status || 400, err.payload || { ok: false, error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/mesh/vms/action') {
        const body = await readJsonBody(req);
        try {
          const out = await runVmClusterOperation({
            targetNodeId: body.targetNodeId || config.nodeId,
            op: body.action || 'start',
            payload: body
          });
          return sendJson(res, 200, out);
        } catch (err) {
          return sendJson(res, err.status || 400, err.payload || { ok: false, error: err.message });
        }
      }
      if (req.method === 'POST' && pathname === '/api/mesh/vms/exec') {
        const body = await readJsonBody(req);
        try {
          const out = await runVmClusterOperation({
            targetNodeId: body.targetNodeId || config.nodeId,
            op: 'exec',
            payload: body,
            forAi: Boolean(body.forAi)
          });
          return sendJson(res, 200, out);
        } catch (err) {
          return sendJson(res, err.status || 400, err.payload || { ok: false, error: err.message });
        }
      }

      // Inspect & Apply Machine Display / Power / Lid Settings on Local or Remote Machine
      if (req.method === 'GET' && pathname === '/api/mesh/machine/settings') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, await getMachineSettingsStatus());
        }
        const peerPlatform = normalizePlatform(resolved.node.platform);
        if (!resolved.node.online) {
          return sendJson(res, 200, {
            ok: true,
            offline: true,
            platform: peerPlatform,
            unsupported: false
          });
        }
        try {
          const remoteRes = await peerFetch(resolved, '/api/machine/settings');
          if (remoteRes.ok) {
            return sendJson(res, 200, await remoteRes.json());
          }
          if (remoteRes.status === 404) {
            return sendJson(res, 200, { ok: true, peerNeedsUpdate: true, platform: peerPlatform });
          }
          const errData = await safeParseJsonResponse(remoteRes);
          return sendJson(res, remoteRes.status, errData);
        } catch (err) {
          return sendJson(res, 502, { error: `Lỗi kết nối máy đích: ${err.message}` });
        }
      }

      if (req.method === 'POST' && pathname === '/api/mesh/machine/settings') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          try {
            const out = await executeMachineSettingAction(body.action, body.value ?? null);
            return sendJson(res, 200, out);
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: err?.message || 'Thực thi cài đặt thất bại.' });
          }
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });

        let remoteRes;
        try {
          remoteRes = await peerFetch(resolved, '/api/machine/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: body.action, value: body.value ?? null })
          });
        } catch (err) {
          return sendJson(res, 502, { ok: false, error: `Lỗi kết nối máy đích: ${err?.message || 'Network error'}` });
        }

        if (remoteRes.status === 401 || remoteRes.status === 403) {
          return sendJson(res, remoteRes.status, await safeParseJsonResponse(remoteRes));
        }

        let parsedRemote = null;
        let shouldFallbackTerminal = remoteRes.status === 404;
        if (!shouldFallbackTerminal && remoteRes.status >= 400) {
          parsedRemote = await safeParseJsonResponse(remoteRes);
          const errTxt = String(parsedRemote?.error || '');
          if (/chưa hỗ trợ thao tác|not supported|not found/i.test(errTxt)) {
            shouldFallbackTerminal = true;
          } else {
            return sendJson(res, remoteRes.status, parsedRemote);
          }
        }

        if (shouldFallbackTerminal) {
          const peerPlatform = normalizePlatform(resolved.node.platform);
          const fallback = buildRemoteMachineSettingCommand(peerPlatform, body.action, body.value ?? null);
          if (fallback) {
            try {
              const termRes = await peerFetch(resolved, '/api/terminal/exec', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sessionId: 'tunlink-mset', command: fallback.command })
              });
              const termData = await safeParseJsonResponse(termRes);
              if (!termRes.ok) {
                return sendJson(res, termRes.status, termData);
              }
              const outText = String(termData.stdout || '').trim();
              if (termData.exitCode === 0) {
                if (outText === 'UNSUPPORTED') {
                  return sendJson(res, 400, {
                    ok: false,
                    error: 'Màn hình máy đích không hỗ trợ chỉnh độ sáng phần mềm (WMI/DDC-CI).'
                  });
                }
                const pctMatch = outText.match(/^(?:WMI|DDC)\|(\d+)/m);
                let refreshedSettings = null;
                try {
                  const stRes = await peerFetch(resolved, '/api/machine/settings');
                  if (stRes.ok) refreshedSettings = await stRes.json();
                } catch {}
                if (pctMatch) {
                  const pct = Number(pctMatch[1]);
                  return sendJson(res, 200, {
                    ok: true,
                    fallback: 'terminal',
                    brightnessPercent: pct,
                    ...(refreshedSettings ? { settings: refreshedSettings } : {}),
                    message: `Đã chỉnh độ sáng màn hình thành ${pct}%.`
                  });
                }
                return sendJson(res, 200, {
                  ok: true,
                  fallback: 'terminal',
                  ...(refreshedSettings ? { settings: refreshedSettings } : {}),
                  message: fallback.successMessage
                });
              }
              return sendJson(res, 400, {
                ok: false,
                error: String(termData.stderr || termData.error || 'Thực thi cài đặt trên máy đích thất bại.').trim().slice(0, 320)
              });
            } catch (termErr) {
              return sendJson(res, 502, { ok: false, error: `Lỗi thực thi cài đặt từ xa: ${termErr.message}` });
            }
          }
          return sendJson(res, 400, {
            ok: false,
            error: parsedRemote?.error || `Máy "${resolved.node.nodeName}" chưa hỗ trợ thao tác "${body.action}" hoặc cần cập nhật TunLink.`
          });
        }
        return sendJson(res, remoteRes.status, parsedRemote || (await safeParseJsonResponse(remoteRes)));
      }

      // Inspect & Control GPU / System Fans on Local or Remote Machine
      if (pathname === '/api/mesh/gpu/fan') {
        const fanNodeId = url.searchParams.get('nodeId') || (req.method === 'GET' ? config.nodeId : '');
        const body0 = req.method === 'GET' ? {} : await readJsonBody(req);
        const targetId = fanNodeId || body0.targetNodeId || config.nodeId;
        const resolved = findLinkedTarget(targetId, null);
        if (!resolved) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          try {
            return await handleGpuFanRequest(req, res, url, sendJson, async () => body0);
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: err && err.message ? err.message : 'GPU fan error' });
          }
        }
        if (!resolved.node.online) {
          return sendJson(res, 200, { ok: true, offline: true, gpus: [], systemFans: [], warnings: [] });
        }
        try {
          const rr = req.method === 'GET'
            ? await peerFetch(resolved, '/api/gpu/fan')
            : await peerFetch(resolved, '/api/gpu/fan', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body0)
              });
          if (rr.ok) return sendJson(res, 200, await rr.json());
          if (rr.status === 404) {
            return sendJson(res, 200, { ok: true, peerNeedsUpdate: true, gpus: [], systemFans: [], warnings: [] });
          }
          return sendJson(res, rr.status, await safeParseJsonResponse(rr));
        } catch (err) {
          return sendJson(res, 502, { ok: false, error: 'Lỗi kết nối máy đích: ' + (err && err.message ? err.message : 'network') });
        }
      }

      // Live Remote Desktop Screen Frame (JPEG)
      if (req.method === 'GET' && pathname === '/api/mesh/remote/screen') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const quality = url.searchParams.get('quality') || '60';
        const maxWidth = url.searchParams.get('maxWidth') || '1280';
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });

        if (resolved.isSelf) {
          let frame;
          try {
            frame = await captureScreenJpeg({ quality, maxWidth });
          } catch (err) {
            return sendJson(res, 409, { ok: false, error: err?.message || 'Máy này không cho phép chụp màn hình.' });
          }
          res.writeHead(200, {
            'Content-Type': 'image/jpeg',
            'Content-Length': frame.buffer.length,
            'Cache-Control': 'no-store',
            'X-Screen-Width': String(frame.width),
            'X-Screen-Height': String(frame.height)
          });
          return res.end(frame.buffer);
        }

        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const lastPulse = remoteScreenPulseMap.get(nodeId) || 0;
        if (Date.now() - lastPulse > 4000) {
          remoteScreenPulseMap.set(nodeId, Date.now());
          matrix.recordInstant({
            fromNodeId: config.nodeId,
            fromNodeName: config.nodeName,
            toNodeId: resolved.node.nodeId || nodeId,
            toNodeName: resolved.node.nodeName || nodeId,
            actionType: 'remote-control',
            actionLabel: '🖥️ Remote màn hình 60fps',
            detail: `${maxWidth}px q=${quality}`
          });
        }
        const remoteRes = await peerFetch(
          resolved,
          `/api/remote/screen?quality=${encodeURIComponent(quality)}&maxWidth=${encodeURIComponent(maxWidth)}`
        );
        if (!remoteRes.ok) {
          let err = {};
          try { err = await remoteRes.json(); } catch {}
          return sendJson(res, remoteRes.status, {
            ...err,
            error: err.error || 'Không chụp được màn hình máy đích.'
          });
        }
        const remoteCt = String(remoteRes.headers.get('content-type') || '').toLowerCase();
        const buf = Buffer.from(await remoteRes.arrayBuffer());
        if (!remoteCt.startsWith('image/') || buf.length < 32) {
          let errMsg = 'Máy đích chưa hỗ trợ hoặc chưa bật chụp màn hình Remote Web.';
          if (remoteCt.includes('json')) {
            try {
              const jErr = JSON.parse(buf.toString('utf8'));
              if (jErr?.error) errMsg = jErr.error;
            } catch {}
          }
          return sendJson(res, 502, { error: errMsg });
        }
        res.writeHead(200, {
          'Content-Type': remoteCt.split(';')[0] || 'image/jpeg',
          'Content-Length': buf.length,
          'Cache-Control': 'no-store',
          'X-Screen-Width': remoteRes.headers.get('x-screen-width') || '1080',
          'X-Screen-Height': remoteRes.headers.get('x-screen-height') || '2340'
        });
        return res.end(buf);
      }

      // Live Remote Desktop Input (Mouse / Keyboard / Android Touch & Keys)
      if (req.method === 'POST' && pathname === '/api/mesh/remote/input') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, await sendRemoteInput(body));
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/remote/input', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      // === 1-TOUCH QR / LINK INVITE MANAGEMENT (For Mobile Rust Agents!) ===
      if (req.method === 'POST' && pathname === '/api/pair/invite-create') {
        const body = await readJsonBody(req);
        const inv = pairing.createInvite({
          ttlMinutes: body.ttlMinutes || 20,
          multiUse: Boolean(body.multiUse),
          maxUses: body.maxUses || (body.multiUse ? 25 : 1),
          label: body.label || 'Mobile Agent'
        });
        const lanBase = `http://${getPrimaryLanIp()}:${config.httpPort}`;
        const tsInfo = await detectTailscale();
        const tsBase = tsInfo.selfIp ? `http://${tsInfo.selfIp}:${config.httpPort}` : '';
        const pubBase = tunnel.getActivePublicUrl() || '';
        const q = new URLSearchParams();
        q.set('v', '1');
        q.set('hub', config.nodeId);
        q.set('name', config.nodeName);
        q.set('lan', lanBase);
        if (tsBase) q.set('ts', tsBase);
        if (pubBase) q.set('pub', pubBase);
        q.set('tok', inv.token);
        const joinUri = `tunlink://join?${q.toString()}`;
        const apkLanUrl = `${lanBase}/tunlink-agent.apk`;
        const apkPublicUrl = pubBase ? `${pubBase}/tunlink-agent.apk` : '';
        const apkTailscaleUrl = tsBase ? `${tsBase}/tunlink-agent.apk` : '';
        const apkInfo = await resolveSwarmMobileApkMeta();
        const peerLanBase = apkInfo.source === 'peer'
          ? (apkInfo.peerResolved?.node?.lanUrl || (apkInfo.peerResolved?.node?.lanIp ? `http://${apkInfo.peerResolved.node.lanIp}:${apkInfo.peerResolved.node.httpPort || 48788}` : ''))
          : '';
        const apkPeerLanUrl = peerLanBase ? `${String(peerLanBase).replace(/\/+$/, '')}/tunlink-agent.apk` : '';
        return sendJson(res, 200, {
          ok: true,
          invite: {
            token: inv.token,
            multiUse: inv.multiUse,
            maxUses: inv.maxUses,
            usedCount: inv.usedCount,
            expiresAt: new Date(inv.expiresAt).toISOString()
          },
          joinUri,
          lanBase,
          tsBase,
          pubBase,
          apkAvailable: Boolean(apkInfo.meta?.apkAvailable),
          apkVersionName: apkInfo.meta?.versionName || '',
          apkSizeBytes: Number(apkInfo.meta?.sizeBytes) || 0,
          apkSource: apkInfo.source,
          apkRelayedFrom: apkInfo.meta?.relayedFrom || '',
          apkLanUrl,
          apkPublicUrl,
          apkTailscaleUrl,
          apkPeerLanUrl,
          apkGithubUrl: GITHUB_APK_RELEASE_URL,
          apkGithubReleasesUrl: GITHUB_RELEASES_PAGE_URL
        });
      }

      if (req.method === 'GET' && pathname === '/api/pair/invites') {
        const apkInfo = await resolveSwarmMobileApkMeta();
        return sendJson(res, 200, {
          invites: pairing.listInvites(),
          apkAvailable: Boolean(apkInfo.meta?.apkAvailable)
        });
      }

      if (req.method === 'POST' && pathname === '/api/pair/invite-revoke') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: pairing.revokeInvite(body.token) });
      }

      // === 1-CLICK BROWSER NODE JOIN & HEARTBEAT (Works without local 127.0.0.1:48788 agent!) ===
      if (req.method === 'POST' && pathname === '/api/swarm/browser-join') {
        const body = await readJsonBody(req);
        const uaRaw = String(req.headers['user-agent'] || body.userAgent || '');
        const uaInfo = parseUserAgent(uaRaw);
        const rawId = String(body.browserNodeId || '').trim();
        const nodeId = /^br-[a-f0-9]{8,24}$/.test(rawId)
          ? rawId
          : `br-${crypto.createHash('sha256').update(String(webCtx.deviceId || `${clientIp}|${uaRaw}`)).digest('hex').slice(0, 10)}`;

        const platformMap = {
          Linux: 'linux',
          Windows: 'win32',
          macOS: 'darwin',
          Android: 'android',
          iPhone: 'ios',
          iPad: 'ios'
        };
        const resolvedPlatform = String(body.platform || platformMap[uaInfo.os] || 'web').slice(0, 32);
        const cleanName = String(body.nodeName || uaInfo.defaultName || 'Web Browser').trim().slice(0, 60);
        const targetSwarmId = getActiveSwarmId(config) || ownSwarmId(config);
        const prevSwarmIds = preservePeerSwarmIds(nodeId, targetSwarmId);
        const nowMs = Date.now();
        const existingPeer = config.trustedPeers[nodeId];

        config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== nodeId);
        config.trustedPeers[nodeId] = {
          ...(existingPeer || {}),
          nodeId,
          nodeName: cleanName,
          defaultName: cleanName,
          lanIp: clientIp || existingPeer?.lanIp || '',
          httpPort: 0,
          lanUrl: '',
          remoteUrl: '',
          platform: resolvedPlatform,
          deviceType: 'browser',
          arch: 'browser',
          capabilities: ['web-portal', 'chat', 'files'],
          sharedSecret: existingPeer?.sharedSecret || crypto.randomBytes(32).toString('hex'),
          pairedAt: existingPeer?.pairedAt || new Date(nowMs).toISOString(),
          lastHeartbeatAt: nowMs,
          swarmIds: prevSwarmIds
        };
        tagPeerSwarm(config, nodeId, targetSwarmId);
        ensureSwarmState(config);
        const { nodeToSlot } = syncNodeSlots(config, saveConfig);
        saveConfig(config);
        await discovery.syncAll();

        return sendJson(res, 200, {
          ok: true,
          joined: true,
          nodeId,
          nodeName: cleanName,
          platform: resolvedPlatform,
          deviceType: 'browser',
          slot: nodeToSlot[nodeId] || null
        });
      }

      if (req.method === 'POST' && pathname === '/api/swarm/browser-heartbeat') {
        const body = await readJsonBody(req);
        const nodeId = String(body.nodeId || '').trim();
        const peer = nodeId ? config.trustedPeers?.[nodeId] : null;
        if (!peer || peer.deviceType !== 'browser') {
          return sendJson(res, 404, { ok: false, error: 'Browser node not found' });
        }
        const nowMs = Date.now();
        peer.lastHeartbeatAt = nowMs;
        const prof = discovery.trustedProfiles.get(nodeId);
        if (prof) {
          prof.online = true;
          prof.lastSync = nowMs;
          prof.routeType = 'browser';
          prof.source = 'browser-node';
        }
        return sendJson(res, 200, { ok: true, online: true, nodeId });
      }

      // === MOBILE AGENT AI TOOL & TESTBED PROXIES (/api/mesh/mobile/*) ===
      if (req.method === 'GET' && pathname === '/api/mesh/mobile/devices') {
        const ctx = await buildAndroidToolCtx();
        const devices = await discoverSwarmAndroidDevices(ctx);
        return sendJson(res, 200, { ok: true, count: devices.length, devices });
      }

      if (req.method === 'GET' && pathname === '/api/mesh/mobile/tools') {
        return sendJson(res, 200, {
          ok: true,
          tools: ANDROID_TOOL_DEFINITIONS,
          mcpEndpoint: '/api/mesh/mobile/mcp',
          externalMcpEndpoint: '/v1/mobile/mcp'
        });
      }

      if (req.method === 'GET' && pathname === '/api/mesh/mobile/state') {
        const nodeId = url.searchParams.get('nodeId') || '';
        const screenshot = url.searchParams.get('screenshot') || '0';
        const ctx = await buildAndroidToolCtx();
        const target = await resolveAndroidTarget({ targetNodeId: nodeId, ...ctx });
        if (!target) return sendJson(res, 404, { error: 'Không tìm thấy thiết bị di động đang online.' });
        const out = await invokeAndroidDevice({
          target,
          method: 'GET',
          path: `/api/mobile/state?screenshot=${encodeURIComponent(screenshot)}`,
          peerFetch
        });
        return sendJson(res, out.status, out.data);
      }

      if (req.method === 'GET' && pathname === '/api/mesh/mobile/screenshot') {
        const nodeId = url.searchParams.get('nodeId') || '';
        const quality = Number(url.searchParams.get('quality') || 60);
        const maxWidth = Number(url.searchParams.get('maxWidth') || 720);
        const ctx = await buildAndroidToolCtx();
        const target = await resolveAndroidTarget({ targetNodeId: nodeId, ...ctx });
        if (!target) return sendJson(res, 404, { error: 'Không tìm thấy thiết bị di động đang online.' });
        const out = await invokeAndroidDevice({
          target,
          method: 'GET',
          path: `/api/remote/screen?quality=${encodeURIComponent(quality)}&maxWidth=${encodeURIComponent(maxWidth)}`,
          peerFetch,
          rawBinary: true
        });
        if (!out.ok || !out.buffer?.length) {
          return sendJson(res, out.status || 503, out.data || { error: 'Chụp màn hình Android thất bại.' });
        }
        const hdrs = {
          'Content-Type': out.contentType || 'image/jpeg',
          'Cache-Control': 'no-store'
        };
        if (out.headers?.['x-screen-width']) hdrs['X-Screen-Width'] = out.headers['x-screen-width'];
        if (out.headers?.['x-screen-height']) hdrs['X-Screen-Height'] = out.headers['x-screen-height'];
        res.writeHead(200, hdrs);
        return res.end(out.buffer);
      }

      if (req.method === 'POST' && pathname === '/api/mesh/mobile/act') {
        const body = await readJsonBody(req);
        const ctx = await buildAndroidToolCtx();
        const target = await resolveAndroidTarget({ targetNodeId: body.targetNodeId || body.nodeId || '', ...ctx });
        if (!target) return sendJson(res, 404, { error: 'Không tìm thấy thiết bị di động đang online.' });
        const mobFlow = matrix.beginFlow({
          fromNodeId: config.nodeId,
          fromNodeName: config.nodeName,
          toNodeId: target.device.nodeId,
          toNodeName: target.device.nodeName,
          actionType: 'mobile-act',
          actionLabel: `Lệnh Android: ${body.action || 'act'}`,
          engine: 'android-agent',
          model: 'Rust Mobile Agent',
          detail: body.text || body.packageName || body.query || `${body.x ?? ''},${body.y ?? ''}`
        });
        const out = await invokeAndroidDevice({
          target,
          method: 'POST',
          path: '/api/mobile/act',
          body,
          peerFetch
        });
        matrix.endFlow(mobFlow, { status: out.ok ? 'done' : 'error' });
        return sendJson(res, out.status, out.data);
      }

      if (req.method === 'GET' && pathname === '/api/mesh/mobile/apps') {
        const nodeId = url.searchParams.get('nodeId') || '';
        const includeSystem = url.searchParams.get('includeSystem') || '0';
        const ctx = await buildAndroidToolCtx();
        const target = await resolveAndroidTarget({ targetNodeId: nodeId, ...ctx });
        if (!target) return sendJson(res, 404, { error: 'Không tìm thấy thiết bị di động đang online.' });
        const out = await invokeAndroidDevice({
          target,
          method: 'GET',
          path: `/api/mobile/apps?includeSystem=${encodeURIComponent(includeSystem)}`,
          peerFetch
        });
        return sendJson(res, out.status, out.data);
      }

      if (req.method === 'GET' && pathname === '/api/mesh/mobile/notifications') {
        const nodeId = url.searchParams.get('nodeId') || '';
        const ctx = await buildAndroidToolCtx();
        const target = await resolveAndroidTarget({ targetNodeId: nodeId, ...ctx });
        if (!target) return sendJson(res, 404, { error: 'Không tìm thấy thiết bị di động đang online.' });
        const out = await invokeAndroidDevice({ target, method: 'GET', path: '/api/mobile/notifications', peerFetch });
        return sendJson(res, out.status, out.data);
      }

      if (req.method === 'POST' && pathname === '/api/mesh/mobile/shell') {
        const body = await readJsonBody(req);
        const ctx = await buildAndroidToolCtx();
        const out = await executeAndroidTool({ name: 'android_shell', args: body, ctx });
        return sendJson(res, out.ok ? 200 : 400, out);
      }

      if (req.method === 'GET' && pathname === '/api/mesh/mobile/logcat') {
        const ctx = await buildAndroidToolCtx();
        const out = await executeAndroidTool({
          name: 'android_logcat',
          args: {
            nodeId: url.searchParams.get('nodeId') || '',
            lines: Number(url.searchParams.get('lines') || 80),
            filter: url.searchParams.get('filter') || ''
          },
          ctx
        });
        return sendJson(res, out.ok ? 200 : 400, out);
      }

      if (req.method === 'POST' && pathname === '/api/mesh/mobile/install-apk') {
        const body = await readJsonBody(req);
        const ctx = await buildAndroidToolCtx();
        const out = await executeAndroidTool({ name: 'android_install_apk', args: body, ctx });
        return sendJson(res, out.ok ? 200 : 400, out);
      }

      if (req.method === 'POST' && pathname === '/api/mesh/mobile/uninstall-app') {
        const body = await readJsonBody(req);
        const ctx = await buildAndroidToolCtx();
        const target = await resolveAndroidTarget({ targetNodeId: body.targetNodeId || body.nodeId || '', ...ctx });
        if (!target) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy thiết bị di động đang online.' });
        const out = await invokeAndroidDevice({
          target,
          method: 'POST',
          path: '/api/mobile/uninstall-app',
          body: {
            packageName: body.packageName || '',
            autoConfirm: body.autoConfirm !== false,
            allowSelf: Boolean(body.allowSelf)
          },
          peerFetch
        });
        return sendJson(res, out.status, out.data);
      }

      if (req.method === 'POST' && pathname === '/api/mesh/mobile/open-app') {
        const body = await readJsonBody(req);
        const ctx = await buildAndroidToolCtx();
        const target = await resolveAndroidTarget({ targetNodeId: body.targetNodeId || body.nodeId || '', ...ctx });
        if (!target) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy thiết bị di động đang online.' });
        const out = await invokeAndroidDevice({
          target,
          method: 'POST',
          path: '/api/mobile/open-app',
          body: { packageName: body.packageName || body.app || '' },
          peerFetch
        });
        return sendJson(res, out.status, out.data);
      }

      if (req.method === 'POST' && pathname === '/api/mesh/mobile/upload') {
        const body = await readJsonBody(req);
        const ctx = await buildAndroidToolCtx();
        const target = await resolveAndroidTarget({ targetNodeId: body.targetNodeId || body.nodeId || '', ...ctx });
        if (!target) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy thiết bị di động đang online.' });
        const out = await invokeAndroidDevice({
          target,
          method: 'POST',
          path: '/api/fs/upload',
          body: { path: body.path || '', contentBase64: body.contentBase64 || '' },
          peerFetch
        });
        return sendJson(res, out.status, out.data);
      }

      if (req.method === 'POST' && pathname === '/api/mesh/mobile/run') {
        const body = await readJsonBody(req);
        const ctx = await buildAndroidToolCtx();
        const out = await executeAndroidTool({ name: 'android_run_task', args: body, ctx });
        return sendJson(res, out.ok ? 200 : 400, out);
      }

      if (req.method === 'POST' && pathname === '/api/mesh/mobile/mcp') {
        const body = await readJsonBody(req);
        const ctx = await buildAndroidToolCtx();
        const rpcRes = await handleMcpJsonRpc({ body, ctx });
        return sendJson(res, 200, rpcRes);
      }

      // === CẦN NGƯỜI DÙNG HỖ TRỢ (/api/help/*) ===
      if (pathname === '/api/help/requests' || pathname.startsWith('/api/help/requests/')) {
        const parts = pathname.split('/').filter(Boolean); // api, help, requests, :id, :action
        const hid = parts[3] ? decodeURIComponent(parts[3]) : '';
        const action = parts[4] || '';
        try {
          if (!hid && req.method === 'GET') {
            return sendJson(res, 200, {
              ok: true,
              counts: helpRequests.counts(),
              items: helpRequests.list({ status: url.searchParams.get('status') || '' })
            });
          }
          if (!hid && req.method === 'POST') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, { ok: true, item: helpRequests.create(body || {}), counts: helpRequests.counts() });
          }
          if (hid && !action && req.method === 'GET') {
            const reveal = url.searchParams.get('reveal') === '1' && isLocalRequest(req);
            const item = helpRequests.get(hid, { reveal });
            return item ? sendJson(res, 200, { ok: true, item }) : sendJson(res, 404, { ok: false, error: 'Không tìm thấy yêu cầu.' });
          }
          if (hid && action === 'provide' && req.method === 'POST') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, { ok: true, item: helpRequests.provide(hid, { values: body?.values || {}, note: body?.note }) });
          }
          if (hid && action === 'complete' && req.method === 'POST') {
            const body = await readJsonBody(req).catch(() => ({}));
            if (body && (body.values || body.note !== undefined)) helpRequests.provide(hid, { values: body.values || {}, note: body.note });
            const item = await helpRequests.complete(hid);
            return sendJson(res, 200, { ok: true, verified: item.status === 'done', item, counts: helpRequests.counts() });
          }
          if (hid && action === 'reopen' && req.method === 'POST') {
            return sendJson(res, 200, { ok: true, item: helpRequests.reopen(hid), counts: helpRequests.counts() });
          }
          if (hid && !action && req.method === 'DELETE') {
            return sendJson(res, 200, { ok: helpRequests.remove(hid), counts: helpRequests.counts() });
          }
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi yêu cầu hỗ trợ.' });
        }
      }

      // === TUNLINK STUDIO PRODUCTS & MCP GATEWAY (/api/mcp*, /api/studio/*) ===
      if (req.method === 'GET' && pathname === '/api/mcp/manifest') {
        return sendJson(res, 200, {
          ok: true,
          protocolVersion: '2024-11-05',
          server: { name: 'tunlink-mcp-server', version: APP_VERSION },
          products: STUDIO_PRODUCTS,
          tools: TUNLINK_MCP_TOOLS
        });
      }
      if (req.method === 'POST' && pathname === '/api/mcp') {
        const body = await readJsonBody(req);
        const ctx = await buildTunLinkMcpCtx();
        const rpcRes = await handleTunLinkMcpRpc({ body, ctx });
        return sendJson(res, 200, rpcRes);
      }
      if (req.method === 'GET' && pathname === '/api/studio/overview') {
        const [nodes, apps, optionalModules] = await Promise.all([
          getLinkedNodes().catch(() => []),
          detectLocalStudioApps().catch(() => []),
          studioModules.listModules().catch(() => [])
        ]);
        return sendJson(res, 200, {
          ok: true,
          appVersion: APP_VERSION,
          hubNode: { nodeId: config.nodeId, nodeName: config.nodeName },
          products: STUDIO_PRODUCTS,
          optionalModules,
          localApps: apps,
          companions: studioCompanions.listCompanions(),
          recentJobs: studioCompanions.listJobs({ limit: 30 }),
          nodes: nodes.map((n) => ({
            nodeId: n.nodeId,
            nodeName: n.nodeName,
            isSelf: Boolean(n.isSelf),
            online: Boolean(n.online),
            platform: n.platform,
            gpu: n.gpu?.name || '',
            vramGb: n.gpu?.vramGb || 0,
            ramGb: n.ram?.totalGb || 0,
            preferredLocalEngine: n.preferredLocalEngine || 'auto',
            activeEngine: n.basalt?.available ? 'basalt' : (n.magnitude?.available ? 'magnitude' : (n.strata?.available ? 'strata' : (n.ollama?.available ? 'ollama' : 'none')))
          }))
        });
      }
      if (req.method === 'GET' && pathname === '/api/studio/tools-catalog') {
        const force = url.searchParams.get('refresh') === '1';
        const [localApps, toolsStatus, optionalModules] = await Promise.all([
          detectLocalStudioApps().catch(() => []),
          getToolsStatus({ force }).catch(() => null),
          studioModules.listModules().catch(() => [])
        ]);
        const tools = buildStudioToolsCatalog({
          localApps,
          toolsStatus,
          optionalModules,
          companions: studioCompanions.listCompanions()
        });
        return sendJson(res, 200, { ok: true, tools });
      }
      if (req.method === 'GET' && pathname === '/api/studio/guide') {
        const guidePath = path.join(ROOT_DIR, 'docs', 'STUDIO_PRODUCTS_SETUP_GUIDE.md');
        const markdown = fs.existsSync(guidePath)
          ? fs.readFileSync(guidePath, 'utf8')
          : '# Hướng dẫn cấu hình TunLink Studio Hub\n\nTài liệu đang được cập nhật.';
        return sendJson(res, 200, {
          ok: true,
          title: 'Hướng dẫn cấu hình TunLink Sản phẩm khác',
          path: 'docs/STUDIO_PRODUCTS_SETUP_GUIDE.md',
          markdown
        });
      }
      if (req.method === 'GET' && pathname === '/api/studio/bridge/download') {
        const bridgePath = path.join(ROOT_DIR, 'scripts', 'tunlink-studio-bridge.mjs');
        if (!fs.existsSync(bridgePath)) {
          return sendJson(res, 404, { ok: false, error: 'Không tìm thấy file tunlink-studio-bridge.mjs.' });
        }
        const raw = fs.readFileSync(bridgePath);
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Content-Disposition': 'attachment; filename="tunlink-studio-bridge.mjs"',
          'Content-Length': raw.length,
          'Cache-Control': 'no-store'
        });
        return res.end(raw);
      }
      if (pathname === '/api/studio/companions/register' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, companion: studioCompanions.registerCompanion(body || {}) });
      }
      if (pathname.startsWith('/api/studio/companions/')) {
        const parts = pathname.slice('/api/studio/companions/'.length).split('/').filter(Boolean);
        const companionId = decodeURIComponent(parts[0] || '');
        if (parts[1] === 'heartbeat' && req.method === 'POST') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, { ok: true, companion: studioCompanions.heartbeatCompanion(companionId, body || {}) });
        }
        if (parts[1] === 'jobs' && parts.length === 2 && req.method === 'GET') {
          return sendJson(res, 200, { ok: true, jobs: studioCompanions.claimPendingJobs(companionId) });
        }
        if (parts[1] === 'jobs' && parts[3] === 'result' && req.method === 'POST') {
          const jobId = decodeURIComponent(parts[2] || '');
          const body = await readJsonBody(req);
          return sendJson(res, 200, { ok: true, job: studioCompanions.completeJob(companionId, jobId, body || {}) });
        }
      }

      // Optional on-demand Studio modules (e.g. OpenMotion by Nexu.io)
      if (pathname === '/api/studio/modules' && req.method === 'GET') {
        const modules = await studioModules.listModules().catch(() => []);
        return sendJson(res, 200, { ok: true, modules });
      }
      if (pathname.startsWith('/api/studio/modules/')) {
        const parts = pathname.slice('/api/studio/modules/'.length).split('/').filter(Boolean);
        const modId = decodeURIComponent(parts[0] || '');
        const action = parts[1] || 'status';
        try {
          if (action === 'status' && req.method === 'GET') {
            const mod = await studioModules.getModuleStatus(modId);
            if (!mod) return sendJson(res, 404, { ok: false, error: `Không tìm thấy module: ${modId}` });
            return sendJson(res, 200, { ok: true, module: mod });
          }
          if (action === 'install' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const result = await studioModules.installModule(modId, { mode: body?.mode, port: body?.port });
            return sendJson(res, 202, { ok: true, started: true, mode: result.mode, module: result.module });
          }
          if (action === 'start' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const mod = await studioModules.startModule(modId, { port: body?.port });
            return sendJson(res, 200, { ok: true, module: mod });
          }
          if (action === 'stop' && req.method === 'POST') {
            const mod = await studioModules.stopModule(modId);
            return sendJson(res, 200, { ok: true, module: mod });
          }
          if (action === 'uninstall' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const mod = await studioModules.uninstallModule(modId, { target: body?.target });
            return sendJson(res, 200, { ok: true, module: mod });
          }
          return sendJson(res, 404, { ok: false, error: 'Endpoint module không hợp lệ.' });
        } catch (err) {
          const code = err?.statusCode || 400;
          return sendJson(res, code, { ok: false, error: err?.message || 'Lỗi xử lý module.' });
        }
      }

      // Studio Storage Routing, Inbox Upload, Project Export & Swarm NAS Integration
      if (req.method === 'GET' && pathname === '/api/studio/routing') {
        const projectId = url.searchParams.get('projectId') || 'default';
        const productId = url.searchParams.get('productId') || 'video';
        return sendJson(res, 200, { ok: true, routing: studioStorage.getRouting({ projectId, productId }) });
      }
      if (req.method === 'POST' && pathname === '/api/studio/routing') {
        try {
          const body = await readJsonBody(req);
          const routing = studioStorage.setRouting(body || {});
          return sendJson(res, 200, { ok: true, routing });
        } catch (err) {
          return sendJson(res, err?.statusCode || 400, { ok: false, code: err?.code || 'ROUTING_ERROR', error: err?.message || 'Lỗi lưu cấu hình thư mục.' });
        }
      }
      if (req.method === 'GET' && pathname === '/api/studio/folders') {
        const targets = await studioStorage.listAvailableTargets({
          projects: config.projects || [],
          cloudHub,
          nasHost
        });
        return sendJson(res, 200, { ok: true, ...targets });
      }
      if (req.method === 'GET' && pathname === '/api/studio/files') {
        const projectId = url.searchParams.get('projectId') || '';
        const productId = url.searchParams.get('productId') || '';
        const role = url.searchParams.get('role') || '';
        const limit = Number(url.searchParams.get('limit') || 50);
        return sendJson(res, 200, { ok: true, files: studioStorage.listSavedFiles({ projectId, productId, role, limit }) });
      }
      if (req.method === 'POST' && (pathname === '/api/studio/upload' || pathname === '/api/studio/export')) {
        const role = pathname === '/api/studio/export' ? 'export' : 'inbox';
        try {
          const ctype = String(req.headers['content-type'] || '').toLowerCase();
          let payload = {};
          if (ctype.includes('application/json')) {
            payload = await readJsonBody(req, 32 * 1024 * 1024);
          } else {
            const rawBuf = await readStreamLimited(req, 32 * 1024 * 1024);
            payload = {
              projectId: url.searchParams.get('projectId') || 'default',
              productId: url.searchParams.get('productId') || 'video',
              filename: decodeURIComponent(String(req.headers['x-filename'] || url.searchParams.get('filename') || 'upload.bin')),
              mimeType: String(req.headers['content-type'] || url.searchParams.get('mimeType') || 'application/octet-stream'),
              prompt: url.searchParams.get('prompt') || '',
              buffer: rawBuf
            };
          }
          const saved = await studioStorage.saveFile({
            ...payload,
            role,
            projects: config.projects || [],
            cloudHub,
            nasHost
          });
          return sendJson(res, 200, saved);
        } catch (err) {
          return sendJson(res, err?.statusCode || 400, { ok: false, code: err?.code || 'STUDIO_FILE_ERROR', error: err?.message || 'Lỗi lưu file Studio.' });
        }
      }
      if (req.method === 'GET' && pathname === '/api/studio/files/preview') {
        const fileId = url.searchParams.get('id') || '';
        const loaded = await studioStorage.readSavedFile(fileId, { cloudHub }).catch(() => null);
        if (!loaded) {
          return sendJson(res, 404, { ok: false, error: 'Không tìm thấy file Studio.' });
        }
        const safeName = String(loaded.entry.filename || 'file').replace(/["\r\n]/g, '_');
        res.writeHead(200, {
          'Content-Type': loaded.entry.mimeType || 'application/octet-stream',
          'Content-Length': loaded.buffer.length,
          'Content-Disposition': `inline; filename="${safeName}"`,
          'Cache-Control': 'private, max-age=300'
        });
        return res.end(loaded.buffer);
      }

      // Studio Project-Scoped Chat (/api/studio/chat/*)
      if (req.method === 'GET' && pathname === '/api/studio/chat/state') {
        const projectId = url.searchParams.get('projectId') || 'default';
        const productId = url.searchParams.get('productId') || 'video';
        const conversationId = url.searchParams.get('conversationId') || '';
        const conversations = studioChat.listConversations({ projectId, productId });
        const activeConversation = conversationId
          ? studioChat.getConversation(conversationId)
          : (conversations[0] ? studioChat.getConversation(conversations[0].id) : null);
        return sendJson(res, 200, {
          ok: true,
          projectId,
          productId,
          conversations: conversations.map(({ messages: _m, ...summary }) => summary),
          activeConversation
        });
      }
      if (req.method === 'POST' && pathname === '/api/studio/chat/conversations') {
        const body = await readJsonBody(req);
        const conv = studioChat.createConversation({
          projectId: body?.projectId || 'default',
          productId: body?.productId || 'video',
          title: body?.title || ''
        });
        return sendJson(res, 200, { ok: true, conversation: conv });
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/studio/chat/conversations/')) {
        const cid = decodeURIComponent(pathname.slice('/api/studio/chat/conversations/'.length));
        const deleted = studioChat.deleteConversation(cid);
        return sendJson(res, 200, { ok: true, deleted });
      }
      if (req.method === 'POST' && pathname === '/api/studio/chat/clear') {
        const body = await readJsonBody(req);
        const conv = studioChat.clearConversation(body?.conversationId || '');
        if (!conv) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy phiên chat.' });
        return sendJson(res, 200, { ok: true, conversation: conv });
      }
      if (req.method === 'POST' && pathname === '/api/studio/chat/send') {
        try {
          const body = await readJsonBody(req);
          const projectId = String(body?.projectId || 'default').trim() || 'default';
          const productId = String(body?.productId || 'video').trim().toLowerCase() || 'video';
          const message = String(body?.message || body?.prompt || '').trim();
          const attachments = Array.isArray(body?.attachments) ? body.attachments : [];
          if (!message && attachments.length === 0) {
            return sendJson(res, 400, { ok: false, error: 'Vui lòng nhập nội dung hoặc đính kèm file/hình ảnh.' });
          }
          const conv = studioChat.ensureConversation({
            conversationId: body?.conversationId || '',
            projectId,
            productId
          });
          const promptWithHistory = studioChat.formatPromptWithHistory(conv, message || 'Phân tích các tệp đính kèm.', attachments);
          const userMsg = studioChat.appendMessage(conv.id, {
            role: 'user',
            content: message || '(Đã gửi tệp đính kèm)',
            attachments
          });
          const project = (config.projects || []).find((p) => p.id === projectId) || null;
          const routing = studioStorage.getRouting({ projectId, productId });
          const systemPrompt = buildStudioSystemPrompt({ productId, project, routing });
          const mcpCtx = await buildTunLinkMcpCtx();
          const aiOut = await mcpCtx.callAi({
            product: productId,
            systemPrompt,
            prompt: promptWithHistory,
            nodeId: String(body?.nodeId || ''),
            model: String(body?.model || '')
          });
          const replyText = aiOut?.reply || aiOut?.error || 'Không nhận được phản hồi từ AI.';
          const assistantMsg = studioChat.appendMessage(conv.id, {
            role: 'assistant',
            content: replyText,
            meta: {
              engine: aiOut?.engine || 'local-ai',
              model: aiOut?.model || '',
              nodeId: aiOut?.nodeId || '',
              nodeName: aiOut?.nodeName || '',
              ok: aiOut?.ok !== false
            }
          });
          return sendJson(res, 200, {
            ok: aiOut?.ok !== false,
            conversation: studioChat.getConversation(conv.id),
            userMessage: userMsg,
            assistantMessage: assistantMsg,
            reply: replyText,
            meta: assistantMsg.meta
          });
        } catch (err) {
          return sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'Lỗi gửi tin nhắn Studio.' });
        }
      }

      // Download portable .rdp connection file (works for ANY OS / remote browser viewer / Hub / peer!)
      if (req.method === 'GET' && pathname === '/api/mesh/remote/rdp-file') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        const { node, peer } = resolved;
        const targetPlatform = node?.platform || peer?.platform || os.platform();
        if (!resolved.isSelf && node?.online && node?.controlAclSupported && node?.callerControlAllowed === false) {
          try {
            const aclRes = await peerFetch(resolved, '/api/control-acl/status');
            if (aclRes.ok) {
              const aclData = await aclRes.json().catch(() => ({}));
              if (aclData.allowed === false) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'CONTROL_PERMISSION_REQUIRED',
                  targetNodeId: node.nodeId,
                  targetNodeName: node.nodeName || peer?.nodeName || node.nodeId,
                  error: `Máy "${node.nodeName || peer?.nodeName || node.nodeId}" chưa cấp quyền điều khiển cho máy này.`
                });
              }
            }
          } catch {}
        }
        const defaultHost = resolved.isSelf
          ? (getPrimaryLanIp() || '127.0.0.1')
          : (node?.routeType === 'tailscale' && (node.tailscaleIp || peer?.tailscaleIp)
            ? (node.tailscaleIp || peer.tailscaleIp)
            : (node?.lanIp || peer?.lanIp || node?.tailscaleIp || peer?.tailscaleIp || ''));
        const host = String(url.searchParams.get('host') || defaultHost || '').trim();
        const port = Number(url.searchParams.get('port')) || node?.rdp?.port || (resolved.isSelf ? config.rdpCredentials?.port : 0) || (targetPlatform === 'darwin' ? 5900 : 3389);
        const username = String(
          url.searchParams.get('username') ||
          peer?.savedRdp?.username ||
          node?.rdp?.username ||
          node?.osUser ||
          (resolved.isSelf ? config.rdpCredentials?.username || getOsUsername() : '') ||
          ''
        ).trim();
        const rdpText = buildRdpFileContent({ host, port, username, targetPlatform });
        const targetNodeName = node?.nodeName || peer?.nodeName || resolved.nodeName || nodeId;
        const safeFileName = sanitizeFileName(`tunlink-${targetNodeName}.rdp`);
        res.writeHead(200, {
          'Content-Type': 'application/x-rdp; charset=utf-8',
          'Content-Disposition': `attachment; filename="${safeFileName}"`,
          'Cache-Control': 'no-store'
        });
        return res.end(rdpText);
      }

      // Launch native 60 FPS RDP / Screen Sharing with auto-login credentials (Windows / Ubuntu / macOS!)
      if (req.method === 'POST' && pathname === '/api/mesh/remote/rdp') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId, null);
        if (!resolved) {
          return sendJson(res, 404, { error: 'Không tìm thấy máy đích để mở RDP.' });
        }
        const localViewer = isLocalRequest(req);
        const mode = String(body.mode || '').toLowerCase();
        if (resolved.isSelf && localViewer && mode !== 'info' && mode !== 'file') {
          return sendJson(res, 400, { error: 'Bạn đang ngồi trực tiếp trên máy này rồi — không cần mở RDP vào chính mình.' });
        }
        const { node, peer, baseUrl } = resolved;
        const targetPlatform = node?.platform || peer?.platform || os.platform();

        // Prefer LAN IP when on LAN, otherwise Tailscale VPN IP!
        const defaultHost = resolved.isSelf
          ? (getPrimaryLanIp() || node?.lanIp || node?.tailscaleIp || '')
          : (node?.routeType === 'tailscale' && (node.tailscaleIp || peer?.tailscaleIp)
            ? (node.tailscaleIp || peer.tailscaleIp)
            : (node?.lanIp || peer?.lanIp || node?.tailscaleIp || peer?.tailscaleIp || ''));
        const host = (body.host && String(body.host).trim()) || defaultHost;
        let port = Number(body.port) || node?.rdp?.port || (targetPlatform === 'darwin' ? 5900 : 3389);
        let username = typeof body.username === 'string' ? body.username.trim() : '';
        let password = typeof body.password === 'string' ? body.password : '';

        // Zero-Trust Control ACL check on remote machine when peer supports Control ACL
        if (!resolved.isSelf && node?.online && node?.controlAclSupported && node?.callerControlAllowed === false) {
          try {
            const aclRes = await peerFetch(resolved, '/api/control-acl/status');
            if (aclRes.ok) {
              const aclData = await aclRes.json().catch(() => ({}));
              if (aclData.allowed === false) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'CONTROL_PERMISSION_REQUIRED',
                  targetNodeId: node.nodeId,
                  targetNodeName: node.nodeName || peer?.nodeName || node.nodeId,
                  error: `Máy "${node.nodeName || peer?.nodeName || node.nodeId}" chưa cấp quyền điều khiển cho máy này. Hãy bấm "Xin cấp quyền truy cập" và nhập Mã PIN điều khiển của máy đó.`
                });
              }
            }
          } catch {}
        }

        // Option A: Provision/apply new RDP username & password directly on the remote target machine (e.g. Ubuntu grdctl!)
        let provisionedMsg = '';
        if (body.applyOnTarget && username && password) {
          if (resolved.isSelf) {
            config.rdpCredentials = { username, password, port };
            saveConfig(config);
            const applied = await applyLocalRdpCredentials({ username, password, port });
            if (applied?.message) provisionedMsg = applied.message;
          } else if (baseUrl) {
            try {
              const provRes = await fetch(`${baseUrl}/api/integrations/peer-rdp-creds`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(peer) },
                body: JSON.stringify({ username, password, port })
              });
              const provData = await provRes.json().catch(() => ({}));
              if (provRes.status === 403) {
                return sendJson(res, 403, provData);
              }
              if (provRes.ok && provData.message) provisionedMsg = provData.message;
            } catch {}
          }
        }

        // Option B: If user didn't type credentials, fetch saved credentials from peer (or local saved override)
        if (!username || !password) {
          if (resolved.isSelf) {
            if (!username) username = config.rdpCredentials?.username || getOsUsername() || '';
            if (!password) password = config.rdpCredentials?.password || '';
          } else {
            if (peer?.savedRdp?.username) username = username || peer.savedRdp.username;
            if (peer?.savedRdp?.password) password = password || peer.savedRdp.password;
            if ((!username || !password) && baseUrl && node?.online) {
              try {
                const credRes = await fetch(`${baseUrl}/api/integrations/peer-creds`, {
                  headers: peerAuthHeaders(peer)
                });
                if (credRes.status === 403) {
                  return sendJson(res, 403, await credRes.json().catch(() => ({})));
                }
                if (credRes.ok) {
                  const creds = await credRes.json();
                  if (!username && creds.rdp?.username) username = creds.rdp.username;
                  if (!password && creds.rdp?.password) password = creds.rdp.password;
                  if (!body.port && creds.rdp?.port) port = creds.rdp.port;
                }
              } catch {}
            }
          }
        }

        if (body.saveForPeer && peer && (username || password)) {
          peer.savedRdp = { username, password, port };
          saveConfig(config);
        }

        const rdpFileUrl = `/api/mesh/remote/rdp-file?nodeId=${encodeURIComponent(node?.nodeId || body.targetNodeId)}&host=${encodeURIComponent(host)}&port=${encodeURIComponent(String(port))}&username=${encodeURIComponent(username)}`;
        if (resolved.isSelf || !localViewer || mode === 'file' || mode === 'info') {
          return sendJson(res, 200, {
            ok: true,
            clientSideOnly: true,
            client: '.rdp',
            target: `${host}:${port}`,
            host,
            port,
            username,
            autoLogin: false,
            rdpFileUrl,
            nodeName: node?.nodeName || peer?.nodeName || config.nodeName,
            provisionedMsg
          });
        }

        const result = await launchRdpWithCredentials({ host, port, username, password, targetPlatform });
        return sendJson(res, 200, {
          ...result,
          rdpFileUrl,
          nodeName: node?.nodeName || peer?.nodeName,
          username,
          provisionedMsg
        });
      }

      // Configure RDP credentials on THIS machine (or on a linked peer!)
      if (req.method === 'POST' && pathname === '/api/integrations/rdp-creds') {
        const body = await readJsonBody(req);
        const targetNodeId = body.targetNodeId || config.nodeId;
        const resolved = findLinkedTarget(targetNodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });

        if (resolved.isSelf) {
          const username = String(body.username || config.rdpCredentials?.username || getOsUsername() || '').trim();
          const password = typeof body.password === 'string' && body.password !== '' ? body.password : (config.rdpCredentials?.password || '');
          const port = Number(body.port) || config.rdpCredentials?.port || (os.platform() === 'darwin' ? 5900 : 3389);
          config.rdpCredentials = { username, password, port };
          saveConfig(config);
          const applied = await applyLocalRdpCredentials({ username, password, port });
          return sendJson(res, 200, applied);
        }

        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/integrations/peer-rdp-creds`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: JSON.stringify({ username: body.username, password: body.password, port: body.port })
        });
        const data = await remoteRes.json();
        if (remoteRes.ok && body.username && body.password) {
          resolved.peer.savedRdp = { username: body.username, password: body.password, port: Number(body.port) || 3389 };
          saveConfig(config);
        }
        return sendJson(res, remoteRes.status, data);
      }

      // RustDesk: save ID/password, auto-apply fixed password, rescan OR install
      if (req.method === 'POST' && pathname === '/api/integrations/rustdesk') {
        const body = await readJsonBody(req);
        if (body.action === 'install') {
          const out = process.platform === 'win32'
            ? await installRustDeskOnThisMachine()
            : await installMachineSoftware({ id: 'rustdesk', sudoPassword: body.sudoPassword || '' });
          const rd = await detectRustDesk(config, true);
          if (rd.id && !config.rustdesk.id) {
            config.rustdesk.id = rd.id;
            saveConfig(config);
          }
          return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, { ...out, rustdesk: rd });
        }
        if (body.action === 'detect' || body.action === 'rescan') {
          const rd = await detectRustDesk(config, true);
          if (rd.id && !config.rustdesk.id) {
            config.rustdesk.id = rd.id;
            saveConfig(config);
          }
          return sendJson(res, 200, {
            ok: true,
            rustdesk: rd,
            message: rd.installed
              ? (rd.id ? `Đã nhận diện RustDesk ID: ${rd.id}` : 'Đã thấy RustDesk nhưng chưa có ID (hãy mở app RustDesk 1 lần để sinh ID).')
              : 'Chưa thấy RustDesk trên máy này.'
          });
        }
        if (body.action === 'auto-password') {
          const generatedPass = `TL${crypto.randomBytes(6).toString('base64url').slice(0, 10)}`;
          const applyRes = await applyLocalRustDeskPassword(generatedPass);
          if (!applyRes.ok) return sendJson(res, 400, applyRes);
          config.rustdesk.password = generatedPass;
          const rd = await detectRustDesk(config, true);
          if (rd.id && !config.rustdesk.id) config.rustdesk.id = rd.id;
          saveConfig(config);
          return sendJson(res, 200, {
            ok: true,
            generatedPassword: generatedPass,
            appliedToRustDesk: Boolean(applyRes.appliedToRustDesk),
            message: applyRes.message,
            rustdesk: await detectRustDesk(config, true)
          });
        }
        if (typeof body.id === 'string') config.rustdesk.id = body.id.trim();
        let applyMsg = '';
        if (typeof body.password === 'string') {
          if (body.password === '__CLEAR__') {
            config.rustdesk.password = '';
          } else if (body.password.trim()) {
            const cleanPw = body.password.trim();
            config.rustdesk.password = cleanPw;
            if (body.applyToRustDesk !== false) {
              const applyRes = await applyLocalRustDeskPassword(cleanPw);
              applyMsg = applyRes.message || '';
            }
          }
        }
        const rd = await detectRustDesk(config, true);
        if (rd.id && !config.rustdesk.id) config.rustdesk.id = rd.id;
        saveConfig(config);
        return sendJson(res, 200, { ok: true, message: applyMsg, rustdesk: await detectRustDesk(config, true) });
      }

      // Launch RustDesk connecting to a linked peer (or return client URI/creds for remote viewers)
      if (req.method === 'POST' && pathname === '/api/mesh/remote/rustdesk') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId, null);
        if (!resolved) {
          return sendJson(res, 404, { error: 'Không tìm thấy máy đích để kết nối RustDesk.' });
        }
        const localViewer = isLocalRequest(req);
        if (resolved.isSelf && localViewer && !body.clientSideOnly) {
          return sendJson(res, 400, { error: 'Bạn đang ngồi trực tiếp trên máy này rồi — không cần mở RustDesk tự kết nối chính mình.' });
        }
        const { node, peer, baseUrl } = resolved;
        const localRd = resolved.isSelf ? await detectRustDesk(config) : null;
        let targetId = resolved.isSelf
          ? ((body.targetId && String(body.targetId).trim()) || config.rustdesk?.id || localRd?.id || '')
          : ((body.targetId && String(body.targetId).trim()) || node?.rustdesk?.id || peer?.rustdeskId || '');
        let password = resolved.isSelf
          ? (typeof body.password === 'string' && body.password ? body.password : (config.rustdesk?.password || ''))
          : (typeof body.password === 'string' ? body.password : (peer?.savedRustDeskPassword || ''));
        const directHost = resolved.isSelf
          ? (getPrimaryLanIp() || node?.lanIp || node?.tailscaleIp || '')
          : (node?.lanIp || peer?.lanIp || node?.tailscaleIp || peer?.tailscaleIp || '');

        // Zero-Trust Control ACL check on remote machine when peer supports Control ACL
        if (!resolved.isSelf && node?.online && node?.controlAclSupported && node?.callerControlAllowed === false) {
          try {
            const aclRes = await peerFetch(resolved, '/api/control-acl/status');
            if (aclRes.ok) {
              const aclData = await aclRes.json().catch(() => ({}));
              if (aclData.allowed === false) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'CONTROL_PERMISSION_REQUIRED',
                  targetNodeId: node.nodeId,
                  targetNodeName: node.nodeName || peer?.nodeName || node.nodeId,
                  error: `Máy "${node.nodeName || peer?.nodeName || node.nodeId}" chưa cấp quyền điều khiển cho máy này. Hãy bấm "Xin cấp quyền truy cập" và nhập Mã PIN điều khiển của máy đó.`
                });
              }
            }
          } catch {}
        }

        if (!resolved.isSelf && (!targetId || !password) && baseUrl && node?.online) {
          try {
            const credRes = await fetch(`${baseUrl}/api/integrations/peer-creds`, { headers: peerAuthHeaders(peer) });
            if (credRes.status === 403) {
              return sendJson(res, 403, await credRes.json().catch(() => ({})));
            }
            if (credRes.ok) {
              const creds = await credRes.json();
              if (!targetId && creds.rustdesk?.id) targetId = creds.rustdesk.id;
              if (!password && creds.rustdesk?.password) password = creds.rustdesk.password;
            }
          } catch {}
        }

        if (body.saveForPeer && peer) {
          if (targetId) peer.rustdeskId = targetId;
          if (password) peer.savedRustDeskPassword = password;
          saveConfig(config);
        }

        const uriTarget = targetId || directHost;
        const rustdeskUri = targetId ? `rustdesk://connection/new/${targetId}` : '';
        if (resolved.isSelf || !localViewer || body.clientSideOnly) {
          if (!uriTarget) {
            return sendJson(res, 400, { error: 'Máy đích chưa có RustDesk ID hoặc IP để kết nối.' });
          }
          return sendJson(res, 200, {
            ok: true,
            clientSideOnly: true,
            target: uriTarget,
            targetId,
            password,
            directHost,
            usedPassword: Boolean(password),
            uri: rustdeskUri,
            nodeName: node?.nodeName || peer?.nodeName || config.nodeName
          });
        }

        try {
          const result = await launchRustDeskConnect({ targetId, directHost, password });
          return sendJson(res, 200, {
            ...result,
            targetId,
            password,
            uri: rustdeskUri,
            nodeName: node?.nodeName || peer?.nodeName
          });
        } catch (err) {
          // If client still has targetId, let UI fall back to rustdesk:// URI cleanly instead of dead-ending when possible.
          if (targetId && body.allowUriFallback) {
            return sendJson(res, 200, {
              ok: true,
              clientSideOnly: true,
              serverLaunchError: err.message,
              target: uriTarget,
              targetId,
              password,
              usedPassword: Boolean(password),
              uri: rustdeskUri,
              nodeName: node?.nodeName || peer?.nodeName
            });
          }
          return sendJson(res, 400, { error: err.message, targetId, uri: rustdeskUri });
        }
      }

      // CrossDesk: save ID/password/directPort/webUrl, rescan, launch local OR install
      if (req.method === 'POST' && pathname === '/api/integrations/crossdesk') {
        const body = await readJsonBody(req);
        config.crossdesk = config.crossdesk || {
          id: '',
          password: '',
          directPort: 52888,
          serverHost: '',
          serverPort: 9099,
          webUrl: 'https://web.crossdesk.cn/'
        };
        if (body.action === 'install') {
          const out = await installMachineSoftware({ id: 'crossdesk', sudoPassword: body.sudoPassword || '' });
          const cd = await detectCrossDesk(config, true);
          if (cd.id && !config.crossdesk.id) {
            config.crossdesk.id = cd.id;
            saveConfig(config);
          }
          return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, { ...out, crossdesk: cd });
        }
        if (body.action === 'detect' || body.action === 'rescan') {
          const cd = await detectCrossDesk(config, true);
          if (cd.id && !config.crossdesk.id) {
            config.crossdesk.id = cd.id;
            saveConfig(config);
          }
          return sendJson(res, 200, {
            ok: true,
            crossdesk: cd,
            message: cd.installed
              ? (cd.id ? `Đã nhận diện CrossDesk ID: ${cd.id}` : 'Đã thấy CrossDesk! Mở app để lấy ID 9 số và nhập vào TunLink.')
              : 'Chưa thấy CrossDesk trên máy này.'
          });
        }
        if (body.action === 'launch-local') {
          const launched = await launchCrossDeskApp({ mode: 'desktop', webUrl: config.crossdesk.webUrl });
          return sendJson(res, 200, {
            ...launched,
            message: 'Đã mở ứng dụng CrossDesk trên máy này!',
            crossdesk: await detectCrossDesk(config, true)
          });
        }

        if (typeof body.id === 'string') config.crossdesk.id = body.id.trim();
        if (typeof body.password === 'string') {
          if (body.password === '__CLEAR__') {
            config.crossdesk.password = '';
          } else if (body.password.trim()) {
            config.crossdesk.password = body.password.trim();
          }
        }
        if (body.directPort !== undefined) {
          const port = Number(body.directPort);
          if (Number.isInteger(port) && port >= 1 && port <= 65535) {
            config.crossdesk.directPort = port;
          }
        }
        if (typeof body.serverHost === 'string') {
          config.crossdesk.serverHost = body.serverHost.trim();
        }
        if (body.serverPort !== undefined) {
          const sp = Number(body.serverPort);
          if (Number.isInteger(sp) && sp >= 1 && sp <= 65535) {
            config.crossdesk.serverPort = sp;
          }
        }
        if (typeof body.webUrl === 'string') {
          config.crossdesk.webUrl = normalizeCrossDeskWebUrl(body.webUrl);
        }
        const cd = await detectCrossDesk(config, true);
        if (cd.id && !config.crossdesk.id) config.crossdesk.id = cd.id;
        saveConfig(config);
        return sendJson(res, 200, {
          ok: true,
          message: 'Đã lưu cấu hình CrossDesk!',
          crossdesk: await detectCrossDesk(config, true)
        });
      }

      // CrossDesk peer connection info / Web Client / Desktop App launch
      if (req.method === 'POST' && pathname === '/api/mesh/remote/crossdesk') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId, null);
        if (!resolved) {
          return sendJson(res, 404, { error: 'Không tìm thấy máy đích để kết nối CrossDesk.' });
        }
        const localViewer = isLocalRequest(req);
        const reqMode = String(body.mode || 'desktop').toLowerCase();
        if (resolved.isSelf && localViewer && reqMode === 'desktop' && !body.clientSideOnly) {
          return sendJson(res, 400, { error: 'Bạn đang ngồi trực tiếp trên máy này rồi — dùng mode Web hoặc kết nối từ máy khác.' });
        }
        const { node, peer, baseUrl } = resolved;
        const localTargetCd = resolved.isSelf ? await detectCrossDesk(config) : null;
        let targetId = resolved.isSelf
          ? ((body.targetId && String(body.targetId).trim()) || config.crossdesk?.id || localTargetCd?.id || '')
          : ((body.targetId && String(body.targetId).trim()) || node?.crossdesk?.id || peer?.crossdeskId || '');
        let password = resolved.isSelf
          ? (typeof body.password === 'string' && body.password !== '' ? body.password : (config.crossdesk?.password || ''))
          : (typeof body.password === 'string' && body.password !== '' ? body.password : (peer?.savedCrossDeskPassword || ''));
        let directPort = resolved.isSelf
          ? (Number(body.directPort) || config.crossdesk?.directPort || localTargetCd?.directPort || 52888)
          : (Number(body.directPort) || node?.crossdesk?.directPort || peer?.crossdeskDirectPort || 52888);
        let webUrl = normalizeCrossDeskWebUrl(body.webUrl || node?.crossdesk?.webUrl || config.crossdesk?.webUrl);
        const directHost = resolved.isSelf
          ? (getPrimaryLanIp() || node?.lanIp || node?.tailscaleIp || '')
          : (node?.routeType === 'tailscale' && node?.tailscaleIp
            ? node.tailscaleIp
            : (node?.lanIp || peer?.lanIp || node?.tailscaleIp || peer?.tailscaleIp || ''));

        // Zero-Trust Control ACL check on remote machine when peer supports Control ACL
        if (!resolved.isSelf && node?.online && node?.controlAclSupported && node?.callerControlAllowed === false) {
          try {
            const aclRes = await peerFetch(resolved, '/api/control-acl/status');
            if (aclRes.ok) {
              const aclData = await aclRes.json().catch(() => ({}));
              if (aclData.allowed === false) {
                return sendJson(res, 403, {
                  ok: false,
                  code: 'CONTROL_PERMISSION_REQUIRED',
                  targetNodeId: node.nodeId,
                  targetNodeName: node.nodeName || peer?.nodeName || node.nodeId,
                  error: `Máy "${node.nodeName || peer?.nodeName || node.nodeId}" chưa cấp quyền điều khiển cho máy này. Hãy bấm "Xin cấp quyền truy cập" và nhập Mã PIN điều khiển của máy đó.`
                });
              }
            }
          } catch {}
        }

        if (!resolved.isSelf && (!targetId || !password) && baseUrl && node?.online) {
          try {
            const credRes = await fetch(`${baseUrl}/api/integrations/peer-creds`, { headers: peerAuthHeaders(peer) });
            if (credRes.status === 403) {
              return sendJson(res, 403, await credRes.json().catch(() => ({})));
            }
            if (credRes.ok) {
              const creds = await credRes.json();
              if (!targetId && creds.crossdesk?.id) targetId = creds.crossdesk.id;
              if (!password && creds.crossdesk?.password) password = creds.crossdesk.password;
              if (!body.directPort && creds.crossdesk?.directPort) directPort = Number(creds.crossdesk.directPort) || directPort;
              if (!body.webUrl && creds.crossdesk?.webUrl) webUrl = normalizeCrossDeskWebUrl(creds.crossdesk.webUrl);
            }
          } catch {}
        }

        if (body.saveForPeer && peer) {
          if (targetId) peer.crossdeskId = targetId;
          if (typeof body.password === 'string') {
            peer.savedCrossDeskPassword = body.password.trim();
            password = peer.savedCrossDeskPassword;
          } else if (password) {
            peer.savedCrossDeskPassword = password;
          }
          if (directPort >= 1 && directPort <= 65535) peer.crossdeskDirectPort = directPort;
          saveConfig(config);
        }

        const directAddress = directHost ? `${directHost}:${directPort}` : '';
        const localCd = localTargetCd || await detectCrossDesk(config);
        const mode = reqMode;
        const nodeName = node?.nodeName || peer?.nodeName || resolved.nodeId || config.nodeName;

        if (mode === 'info' || mode === 'web' || resolved.isSelf || !localViewer || body.clientSideOnly) {
          return sendJson(res, 200, {
            ok: true,
            mode: (resolved.isSelf || !localViewer || body.clientSideOnly) && mode === 'desktop' ? 'web' : mode,
            clientSideOnly: resolved.isSelf || !localViewer || Boolean(body.clientSideOnly),
            nodeName,
            platform: node?.platform || peer?.platform || os.platform(),
            targetId,
            password,
            hasPassword: Boolean(password),
            directHost,
            directPort,
            directAddress,
            webUrl,
            localInstalled: localCd.installed
          });
        }

        const result = await launchCrossDeskApp({
          targetId,
          directHost,
          directPort,
          password,
          mode: 'desktop',
          webUrl
        });
        return sendJson(res, 200, {
          ...result,
          nodeName,
          password,
          directHost,
          directPort,
          localInstalled: true
        });
      }

      // Tailscale control (up / down / install / scan tailnet for TunLink peers!)
      if (req.method === 'POST' && pathname === '/api/integrations/tailscale') {
        const body = await readJsonBody(req);
        if (body.action === 'scan') {
          const ts = await detectTailscale(true);
          if (!ts.running) {
            return sendJson(res, 400, { error: 'Tailscale chưa bật trên máy này.' });
          }
          const onlineTsPeers = (ts.peers || []).filter((p) => p.online && p.ip);
          const found = [];
          await Promise.all(
            onlineTsPeers.map(async (p) => {
              const probed = await discovery.probeManualUrl(`http://${p.ip}:48788`);
              if (probed) found.push(probed);
            })
          );
          return sendJson(res, 200, { ok: true, scanned: onlineTsPeers.length, found, tailscale: ts });
        }
        const resTs = await controlTailscale(body.action);
        discovery.broadcastOnce();
        return sendJson(res, 200, resTs);
      }

      // === FULL REMOTE FILE EXPLORER (Local or Any Linked Peer) ===
      if (req.method === 'GET' && pathname === '/api/mesh/fs/list') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const dirPath = url.searchParams.get('path') || '';
        const refreshDrives = url.searchParams.get('refresh') === '1';
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, listDirectory(dirPath, { refreshDrives }));
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, `/api/fs/list?path=${encodeURIComponent(dirPath)}${refreshDrives ? '&refresh=1' : ''}`);
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      if (req.method === 'GET' && pathname === '/api/mesh/fs/read') {
        {
          const __meshFsReadUrl = new URL(req.url, 'http://localhost');
          const __meshFsReadPath = String(
            __meshFsReadUrl.searchParams.get('path') ||
            __meshFsReadUrl.searchParams.get('filePath') ||
            ''
          ).trim();
          if (!__meshFsReadPath) {
            return sendJson(res, 400, { ok: false, error: 'Thiếu tham số path cần đọc.' });
          }
        }
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const filePath = url.searchParams.get('path') || '';
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          try {
            return sendJson(res, 200, readExplorerTextFile(filePath));
          } catch (err) {
            const status = /không tồn tại|not found|ENOENT/i.test(err?.message || '') ? 404 : 400;
            return sendJson(res, status, { ok: false, error: err?.message || 'Thiếu tham số hoặc không đọc được tệp yêu cầu.' });
          }
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, `/api/fs/read?path=${encodeURIComponent(filePath)}`);
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      if (req.method === 'POST' && pathname === '/api/mesh/fs/write') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, writeExplorerTextFile(body.path, body.content));
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/fs/write', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: body.path, content: body.content })
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      if (req.method === 'POST' && pathname === '/api/mesh/fs/mkdir') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, createExplorerDir(body.parentPath, body.name));
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/fs/mkdir', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parentPath: body.parentPath, name: body.name })
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      if (req.method === 'POST' && pathname === '/api/mesh/fs/rename') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, renameExplorerEntry(body.oldPath, body.newName));
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/fs/rename', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ oldPath: body.oldPath, newName: body.newName })
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      if (req.method === 'POST' && pathname === '/api/mesh/fs/delete') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, deleteExplorerEntry(body.path));
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/fs/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: body.path })
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      if (req.method === 'GET' && pathname === '/api/mesh/fs/download') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const filePath = url.searchParams.get('path') || '';
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          const f = resolveAbsoluteFile(filePath);
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': f.size,
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`
          });
          return fs.createReadStream(f.fullPath).pipe(res);
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, `/api/fs/download?path=${encodeURIComponent(filePath)}`, {
          timeoutMs: 60000
        });
        if (!remoteRes.ok) return sendJson(res, remoteRes.status, await remoteRes.json().catch(() => ({ error: 'Không tải được file' })));
        const fName = decodeURIComponent(remoteRes.headers.get('x-file-name') || path.basename(filePath));
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fName)}`
        });
        if (remoteRes.body) {
          return Readable.fromWeb(remoteRes.body).pipe(res);
        }
        return res.end(Buffer.from(await remoteRes.arrayBuffer()));
      }

      if (req.method === 'POST' && pathname === '/api/mesh/fs/upload') {
        const targetNodeId = decodeURIComponent(String(req.headers['x-target-node'] || config.nodeId));
        const targetDir = decodeURIComponent(String(req.headers['x-target-dir'] || ''));
        const fileName = decodeURIComponent(String(req.headers['x-file-name'] || 'file.bin'));
        const resolved = findLinkedTarget(targetNodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, await saveStreamToDirectory(req, targetDir, fileName));
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const useWs = resolved.node.routeType === 'agent-ws' || !resolved.baseUrl || resolved.baseUrl.startsWith('agent-ws://');
        if (useWs) {
          const buf = await readStreamLimited(req, 11 * 1024 * 1024);
          const targetPath = targetDir ? path.posix.join(targetDir, fileName) : `/sdcard/Download/${fileName}`;
          const remoteRes = await peerFetch(resolved, '/api/fs/upload', {
            method: 'POST',
            timeoutMs: 60000,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: targetPath, contentBase64: buf.toString('base64') })
          });
          return sendJson(res, remoteRes.status, await remoteRes.json().catch(() => ({ ok: remoteRes.ok })));
        }
        const remoteRes = await fetch(`${resolved.baseUrl}/api/fs/upload`, {
          method: 'POST',
          headers: {
            ...peerAuthHeaders(resolved.peer),
            'X-Target-Dir': encodeURIComponent(targetDir),
            'X-File-Name': encodeURIComponent(fileName)
          },
          body: Readable.toWeb(req),
          duplex: 'half'
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      // === INTERACTIVE STATEFUL TERMINAL ===
      if (req.method === 'POST' && pathname === '/api/mesh/terminal/exec') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        const termFlowId = matrix.beginFlow({
          fromNodeId: config.nodeId,
          fromNodeName: config.nodeName,
          toNodeId: resolved.node?.nodeId || config.nodeId,
          toNodeName: resolved.node?.nodeName || config.nodeName,
          actionType: 'remote-control',
          actionLabel: '💻 Terminal từ xa',
          detail: String(body.command || '').slice(0, 80)
        });
        try {
          if (resolved.isSelf) {
            const out = await runTerminalCommand(body);
            matrix.endFlow(termFlowId, { status: 'done' });
            return sendJson(res, 200, out);
          }
          if (!resolved.node.online) {
            matrix.endFlow(termFlowId, { status: 'error', detail: 'Offline' });
            return sendJson(res, 503, { error: 'Máy đích đang offline.' });
          }
          const remoteRes = await peerFetch(resolved, '/api/terminal/exec', {
            method: 'POST',
            timeoutMs: 65000,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: body.sessionId, command: body.command, cwd: body.cwd })
          });
          matrix.endFlow(termFlowId, { status: remoteRes.ok ? 'done' : 'error' });
          return sendJson(res, remoteRes.status, await remoteRes.json());
        } catch (err) {
          matrix.endFlow(termFlowId, { status: 'error', detail: err.message });
          throw err;
        }
      }

      // === SHARED NOTES & AUTO CLIPBOARD SYNC ===
      if (req.method === 'POST' && pathname === '/api/mesh/bridge/note') {
        const body = await readJsonBody(req);
        const entry = bridge.addLocalNote(body.text, config.nodeId, config.nodeName);
        bridge.broadcastNote(entry).catch(() => {});
        return sendJson(res, 200, { ok: true, note: entry });
      }

      if (req.method === 'DELETE' && pathname.startsWith('/api/mesh/bridge/note/')) {
        const id = decodeURIComponent(pathname.slice('/api/mesh/bridge/note/'.length));
        bridge.deleteNote(id);
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && pathname === '/api/mesh/bridge/clipboard-sync') {
        const body = await readJsonBody(req);
        config.clipboardSync = Boolean(body.enabled);
        saveConfig(config);
        return sendJson(res, 200, { ok: true, clipboardSync: config.clipboardSync });
      }

      // === MOBILE CHAT PIN MANAGEMENT ===
      if (req.method === 'POST' && pathname === '/api/chat/pin') {
        const body = await readJsonBody(req);
        if (body.customPin && String(body.customPin).trim()) {
          const clean = String(body.customPin).trim();
          if (clean.length < 4) return sendJson(res, 400, { error: 'Mã PIN điện thoại tối thiểu 4 ký tự.' });
          config.mobilePin = clean;
        } else {
          config.mobilePin = generateMobilePin();
        }
        if (body.revokeSessions) {
          config.mobileSecret = crypto.randomBytes(32).toString('hex');
        }
        saveConfig(config);
        return sendJson(res, 200, { ok: true, mobilePin: config.mobilePin });
      }

      // === PER-MACHINE AI MODEL SWITCHER & ROLE CONTROL ===
      if (req.method === 'POST' && pathname === '/api/ai-control/switch-model') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          const out = await switchOllamaModel(config.ollamaUrl, {
            model: body.model,
            preload: body.preload !== false,
            unloadOthers: body.unloadOthers !== false,
            numCtx: Number(body.numCtx ?? config.ollamaNumCtx) || 0,
            keepAlive: body.keepAlive ?? config.localAiConfig?.ollama?.keepAlive ?? ''
          });
          config.activeModel = body.model;
          config.defaultModel = body.model;
          if (body.syncLeadAi || config.leadAi?.nodeId === config.nodeId) {
            config.leadAi = { nodeId: config.nodeId, engine: 'local-ai', model: body.model };
          }
          saveConfig(config);
          invalidateSystemProfileCache();
          activityMatrix.clearNodeRecentActivity(config.nodeId);
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, 200, { ...out, nodeId: config.nodeId, leadAi: config.leadAi });
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/switch-model', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 185000,
          body: JSON.stringify({ ...body, numCtx: Number(body.numCtx ?? config.ollamaNumCtx) || 0 })
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            activeModel: body.model,
            ollama: data.ollama
          });
          activityMatrix.clearNodeRecentActivity(resolved.node.nodeId);
          activityMatrix.clearNodeRecentActivity(resolved.node.nodeId);
          if (body.syncLeadAi || config.leadAi?.nodeId === resolved.node.nodeId) {
            config.leadAi = { nodeId: resolved.node.nodeId, engine: 'local-ai', model: body.model };
            saveConfig(config);
          }
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, { ...data, nodeId: resolved.node.nodeId, leadAi: config.leadAi });
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/unload-model') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          const out = await unloadOllamaModel(config.ollamaUrl, body.model);
          invalidateSystemProfileCache();
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, 200, out);
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/unload-model', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 30000,
          body: JSON.stringify(body)
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok) await discovery.pollTrustedPeers().catch(() => {});
        return sendJson(res, remoteRes.status, data);
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/emergency-stop') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        const targetId = resolved.node?.nodeId || resolved.nodeId || config.nodeId;
        const hubStoppedJobs = swarm.cancelActiveJobsForNode(targetId);
        const hubEndedFlows = matrix.endFlowsForNode(targetId);
        if (resolved.isSelf) {
          const out = await runLocalEmergencyStopAndClean();
          return sendJson(res, 200, {
            ...out,
            stoppedJobs: Array.from(new Set([...hubStoppedJobs, ...(out.stoppedJobs || [])])),
            endedFlows: Array.from(new Set([...hubEndedFlows, ...(out.endedFlows || [])]))
          });
        }
        if (!resolved.node.online) {
          return sendJson(res, 200, {
            ok: true,
            offline: true,
            nodeId: targetId,
            nodeName: resolved.node.nodeName,
            stoppedJobs: hubStoppedJobs,
            endedFlows: hubEndedFlows,
            message: 'Đã dừng các tác vụ trên Hub (máy đích đang offline).'
          });
        }
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/emergency-stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 30000,
          body: '{}'
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok) await discovery.pollTrustedPeers().catch(() => {});
        return sendJson(res, remoteRes.status, {
          ok: remoteRes.ok,
          ...data,
          nodeId: targetId,
          nodeName: resolved.node.nodeName,
          stoppedJobs: Array.from(new Set([...hubStoppedJobs, ...(data?.stoppedJobs || [])])),
          endedFlows: Array.from(new Set([...hubEndedFlows, ...(data?.endedFlows || [])]))
        });
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/pull-model') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, startPullOllamaModel(config.ollamaUrl, body.model));
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/pull-model', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 30000,
          body: JSON.stringify(body)
        });
        return sendJson(res, remoteRes.status, await readJsonSafe(remoteRes));
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/start-ollama') {
        const body = await readJsonBody(req).catch(() => ({}));
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
          const rt = await switchLocalAiRuntime({
            engine: 'ollama',
            ollamaUrl: config.ollamaUrl,
            strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
            basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
            magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
            strataConfig: config.localAiConfig?.strata || null,
            ollamaConfig: config.localAiConfig?.ollama || null,
            basaltConfig: config.localAiConfig?.basalt || null,
            magnitudeConfig: config.localAiConfig?.magnitude || null,
            gpuCount,
            sudoPassword: String(body.sudoPassword || '')
          }).catch((err) => ({ ok: false, error: err.message }));
          if (rt?.ok) {
            config.preferredLocalEngine = 'ollama';
            saveConfig(config);
            maybeSaveValidSudoPassword(body);
          }
          const out = rt?.ok
            ? { ok: true, message: rt.actions?.join(' • ') || 'Đã bật Ollama (:11434)!', ollama: rt.ollama, strata: rt.strata, basalt: rt.basalt, magnitude: rt.magnitude }
            : { ok: false, error: rt?.error || 'Không khởi động được Ollama (:11434).' };
          invalidateSystemProfileCache();
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, out.ok ? 200 : 400, out);
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/start-ollama', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 30000,
          body: JSON.stringify({
            ...(body.sudoPassword ? { sudoPassword: body.sudoPassword, saveSudoPassword: body.saveSudoPassword !== false } : {})
          })
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok && data.ok !== false) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            preferredLocalEngine: 'ollama',
            ollama: data.ollama,
            ...(data.strata ? { strata: data.strata } : {}),
            ...(data.basalt ? { basalt: data.basalt } : {}),
            ...(data.magnitude ? { magnitude: data.magnitude } : {})
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/start-strata') {
        const body = await readJsonBody(req).catch(() => ({}));
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          touchStrataActivity();
          const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
          const strataCfg = config.localAiConfig?.strata || null;
          const rt = await switchLocalAiRuntime({
            engine: 'strata',
            ollamaUrl: config.ollamaUrl,
            strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
            basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
            magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
            strataConfig: strataCfg,
            ollamaConfig: config.localAiConfig?.ollama || null,
            basaltConfig: config.localAiConfig?.basalt || null,
            magnitudeConfig: config.localAiConfig?.magnitude || null,
            gpuCount,
            sudoPassword: String(body.sudoPassword || '')
          }).catch((err) => ({ ok: false, needsSudoPassword: Boolean(err?.needsSudoPassword), error: err.message }));
          let out;
          if (rt?.ok) {
            config.preferredLocalEngine = 'strata';
            saveConfig(config);
            maybeSaveValidSudoPassword(body);
            out = {
              ok: true,
              starting: Boolean(rt.strata?.starting && !rt.strata?.available),
              message: rt.actions?.join(' • ') || 'Đã bật Strata AI (:11435)!',
              strata: rt.strata,
              ollama: rt.ollama,
              basalt: rt.basalt,
              magnitude: rt.magnitude
            };
          } else {
            out = { ok: false, needsSudoPassword: Boolean(rt?.needsSudoPassword), error: rt?.error || 'Không khởi động được Strata AI.' };
          }
          invalidateSystemProfileCache();
          if (out.strata?.available) {
            await syncLocalStrataInPool(out.strata);
          }
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/start-strata', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 30000,
          body: JSON.stringify({
            ...(body.sudoPassword ? { sudoPassword: body.sudoPassword, saveSudoPassword: body.saveSudoPassword !== false } : {})
          })
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok && data.ok !== false && !data.needsSudoPassword) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            preferredLocalEngine: 'strata',
            ...(data.ollama ? { ollama: data.ollama } : {}),
            ...(data.basalt ? { basalt: data.basalt } : {}),
            ...(data.magnitude ? { magnitude: data.magnitude } : {}),
            strata: data.strata
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/stop-strata') {
        const body = await readJsonBody(req).catch(() => ({}));
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          const stOut = await stopLocalStrata(config.strataUrl || 'http://127.0.0.1:11435', { disableAutostart: true });
          await syncLocalStrataInPool(null, { enabled: false }).catch(() => {});
          if (config.preferredLocalEngine === 'strata') {
            const ol = await getOllamaDetails(config.ollamaUrl).catch(() => ({ available: false }));
            config.preferredLocalEngine = ol?.available ? 'ollama' : 'none';
            saveConfig(config);
          }
          invalidateSystemProfileCache();
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, stOut.ok ? 200 : 400, {
            ...stOut,
            nodeId: config.nodeId,
            preferredLocalEngine: config.preferredLocalEngine
          });
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/stop-strata', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 25000,
          body: '{}'
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            ...(data.preferredLocalEngine ? { preferredLocalEngine: data.preferredLocalEngine } : {}),
            strata: data.strata
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/start-basalt') {
        const body = await readJsonBody(req).catch(() => ({}));
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
          const basaltCfg = config.localAiConfig?.basalt || null;
          const rt = await switchLocalAiRuntime({
            engine: 'basalt',
            ollamaUrl: config.ollamaUrl,
            strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
            basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
            magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
            strataConfig: config.localAiConfig?.strata || null,
            ollamaConfig: config.localAiConfig?.ollama || null,
            basaltConfig: basaltCfg,
            magnitudeConfig: config.localAiConfig?.magnitude || null,
            gpuCount,
            sudoPassword: String(body.sudoPassword || '')
          }).catch((err) => ({ ok: false, needsSudoPassword: Boolean(err?.needsSudoPassword), error: err.message }));
          let out;
          if (rt?.ok) {
            config.preferredLocalEngine = 'basalt';
            saveConfig(config);
            maybeSaveValidSudoPassword(body);
            out = {
              ok: true,
              starting: Boolean(rt.basalt?.starting && !rt.basalt?.available),
              message: rt.actions?.join(' • ') || 'Đã bật Basalt AI (:11436)!',
              basalt: rt.basalt,
              strata: rt.strata,
              ollama: rt.ollama,
              magnitude: rt.magnitude
            };
          } else {
            out = { ok: false, needsSudoPassword: Boolean(rt?.needsSudoPassword), error: rt?.error || 'Không khởi động được Basalt AI.' };
          }
          invalidateSystemProfileCache();
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/start-basalt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 35000,
          body: JSON.stringify({
            ...(body.sudoPassword ? { sudoPassword: body.sudoPassword, saveSudoPassword: body.saveSudoPassword !== false } : {})
          })
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok && data.ok !== false && !data.needsSudoPassword) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            preferredLocalEngine: 'basalt',
            ...(data.ollama ? { ollama: data.ollama } : {}),
            ...(data.strata ? { strata: data.strata } : {}),
            ...(data.magnitude ? { magnitude: data.magnitude } : {}),
            basalt: data.basalt
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/stop-basalt') {
        const body = await readJsonBody(req).catch(() => ({}));
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          const baOut = await stopLocalBasalt(config.basaltUrl || DEFAULT_BASALT_URL, { disableAutostart: true });
          if (config.preferredLocalEngine === 'basalt') {
            const ol = await getOllamaDetails(config.ollamaUrl).catch(() => ({ available: false }));
            config.preferredLocalEngine = ol?.available ? 'ollama' : 'none';
            saveConfig(config);
          }
          invalidateSystemProfileCache();
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, baOut.ok ? 200 : 400, {
            ...baOut,
            nodeId: config.nodeId,
            preferredLocalEngine: config.preferredLocalEngine
          });
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/stop-basalt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 25000,
          body: '{}'
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            ...(data.preferredLocalEngine ? { preferredLocalEngine: data.preferredLocalEngine } : {}),
            basalt: data.basalt
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/start-magnitude') {
        const body = await readJsonBody(req).catch(() => ({}));
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
          const magCfg = config.localAiConfig?.magnitude || null;
          const rt = await switchLocalAiRuntime({
            engine: 'magnitude',
            ollamaUrl: config.ollamaUrl,
            strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
            basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
            magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
            strataConfig: config.localAiConfig?.strata || null,
            ollamaConfig: config.localAiConfig?.ollama || null,
            basaltConfig: config.localAiConfig?.basalt || null,
            magnitudeConfig: magCfg,
            gpuCount,
            sudoPassword: String(body.sudoPassword || '')
          }).catch((err) => ({ ok: false, needsSudoPassword: Boolean(err?.needsSudoPassword), error: err.message }));
          let out;
          if (rt?.ok) {
            config.preferredLocalEngine = 'magnitude';
            saveConfig(config);
            maybeSaveValidSudoPassword(body);
            out = {
              ok: true,
              starting: Boolean(rt.magnitude?.starting && !rt.magnitude?.available),
              message: rt.actions?.join(' • ') || 'Đã bật Magnitude AI (:10100)!',
              magnitude: rt.magnitude,
              basalt: rt.basalt,
              strata: rt.strata,
              ollama: rt.ollama
            };
          } else {
            out = { ok: false, needsSudoPassword: Boolean(rt?.needsSudoPassword), error: rt?.error || 'Không khởi động được Magnitude AI.' };
          }
          invalidateSystemProfileCache();
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/start-magnitude', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 35000,
          body: JSON.stringify({
            ...(body.sudoPassword ? { sudoPassword: body.sudoPassword, saveSudoPassword: body.saveSudoPassword !== false } : {})
          })
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok && data.ok !== false && !data.needsSudoPassword) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            preferredLocalEngine: 'magnitude',
            ...(data.ollama ? { ollama: data.ollama } : {}),
            ...(data.strata ? { strata: data.strata } : {}),
            ...(data.basalt ? { basalt: data.basalt } : {}),
            magnitude: data.magnitude
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/stop-magnitude') {
        const body = await readJsonBody(req).catch(() => ({}));
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          const mgOut = await stopLocalMagnitude(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL, { disableAutostart: true });
          if (config.preferredLocalEngine === 'magnitude') {
            const ol = await getOllamaDetails(config.ollamaUrl).catch(() => ({ available: false }));
            config.preferredLocalEngine = ol?.available ? 'ollama' : 'none';
            saveConfig(config);
          }
          invalidateSystemProfileCache();
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, mgOut.ok ? 200 : 400, {
            ...mgOut,
            nodeId: config.nodeId,
            preferredLocalEngine: config.preferredLocalEngine
          });
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/stop-magnitude', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 25000,
          body: '{}'
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            ...(data.preferredLocalEngine ? { preferredLocalEngine: data.preferredLocalEngine } : {}),
            magnitude: data.magnitude
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/set-strata-idle') {
        const body = await readJsonBody(req).catch(() => ({}));
        const idleMinutes = Math.max(0, Math.min(240, Math.round(Number(body.idleMinutes) || 0)));
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          config.strataIdleAutoStopMin = idleMinutes;
          saveConfig(config);
          touchStrataActivity();
          invalidateSystemProfileCache();
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, 200, { ok: true, nodeId: config.nodeId, strataIdleAutoStopMin: idleMinutes });
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/set-strata-idle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 12000,
          body: JSON.stringify({ idleMinutes })
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, { strataIdleAutoStopMin: idleMinutes });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, { ...data, nodeId: resolved.node.nodeId });
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/toggle-engine') {
        const body = await readJsonBody(req).catch(() => ({}));
        const engine = String(body.engine || '').trim().toLowerCase();
        const enabled = body.enabled !== false && body.enabled !== 0 && body.enabled !== 'false' && body.enabled !== '0';
        if (!LOCAL_ENGINE_IDS.includes(engine)) {
          return sendJson(res, 400, { ok: false, error: 'Động cơ không hợp lệ (chọn ollama, strata, basalt hoặc magnitude).' });
        }
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          try {
            const out = await applyLocalEngineToggle({ engine, enabled, sudoPassword: String(body.sudoPassword || '') });
            maybeSaveValidSudoPassword(body);
            return sendJson(res, 200, { ...out, nodeId: config.nodeId });
          } catch (err) {
            if (err?.needsSudoPassword) {
              return sendJson(res, 200, { ok: false, needsSudoPassword: true, error: err.message, localEngines: normalizeLocalEngineToggles(config.localEngines) });
            }
            return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
          }
        }
        if (!resolved.node.online) return sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' });
        let remoteRes;
        try {
          remoteRes = await peerFetch(resolved, '/api/peer-ai/toggle-engine', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            timeoutMs: 120000,
            body: JSON.stringify({
              engine,
              enabled,
              ...(body.sudoPassword ? { sudoPassword: body.sudoPassword, saveSudoPassword: body.saveSudoPassword !== false } : {})
            })
          });
        } catch (err) {
          return sendJson(res, 502, { ok: false, error: err.message });
        }
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok && data.ok !== false && !data.needsSudoPassword) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            preferredLocalEngine: data.preferredLocalEngine,
            localEngines: data.localEngines,
            ...(data.ollama ? { ollama: data.ollama } : {}),
            ...(data.strata ? { strata: data.strata } : {}),
            ...(data.basalt ? { basalt: data.basalt } : {}),
            ...(data.magnitude ? { magnitude: data.magnitude } : {})
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, { ...data, nodeId: resolved.node.nodeId });
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/set-local-engine') {
        const body = await readJsonBody(req).catch(() => ({}));
        const engine = String(body.engine || 'auto').trim().toLowerCase();
        if (!['auto', 'ollama', 'strata', 'basalt', 'magnitude', 'none'].includes(engine)) {
          return sendJson(res, 400, { error: 'Động cơ không hợp lệ (chọn auto, ollama, strata, basalt, magnitude hoặc none).' });
        }
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });

        const applyLeadSync = (targetId) => {
          if (body.syncLeadAi === false) return;
          if (engine === 'magnitude') {
            config.leadAi = {
              nodeId: targetId,
              engine: 'magnitude',
              model: body.model || resolved.node?.magnitude?.activeModel || 'auto'
            };
          } else if (engine === 'basalt') {
            config.leadAi = {
              nodeId: targetId,
              engine: 'basalt',
              model: body.model || resolved.node?.basalt?.activeModel || 'auto'
            };
          } else if (engine === 'strata') {
            config.leadAi = {
              nodeId: targetId,
              engine: 'strata',
              model: body.model || resolved.node?.strata?.activeModel || 'auto'
            };
          } else if (engine === 'ollama') {
            config.leadAi = {
              nodeId: targetId,
              engine: 'local-ai',
              model: body.model || resolved.node?.activeModel || config.activeModel || config.defaultModel || ''
            };
          } else if (engine === 'none') {
            if (config.leadAi?.nodeId === targetId && ['strata', 'basalt', 'magnitude', 'local-ai'].includes(config.leadAi?.engine)) {
              config.leadAi = { nodeId: '', engine: 'local-ai', model: '' };
            }
          } else if (config.leadAi?.nodeId === targetId && ['strata', 'basalt', 'magnitude', 'local-ai'].includes(config.leadAi?.engine)) {
            config.leadAi = { ...config.leadAi, engine: 'local-ai' };
          }
        };

        if (resolved.isSelf) {
          if (engine === 'strata') touchStrataActivity();
          let rt = null;
          if (body.manageRuntime !== false) {
            try {
              const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
              rt = await switchLocalAiRuntime({
                engine,
                ollamaUrl: config.ollamaUrl,
                strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
                basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
                magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
                strataConfig: config.localAiConfig?.strata || null,
                ollamaConfig: config.localAiConfig?.ollama || null,
                basaltConfig: config.localAiConfig?.basalt || null,
                magnitudeConfig: config.localAiConfig?.magnitude || null,
                gpuCount,
                sudoPassword: String(body.sudoPassword || '')
              });
              maybeSaveValidSudoPassword(body);
              if (rt?.strata?.available && !['ollama', 'basalt', 'magnitude', 'none'].includes(engine)) {
                await syncLocalStrataInPool(rt.strata, { enabled: true });
              } else if (['ollama', 'basalt', 'magnitude', 'none'].includes(engine)) {
                await syncLocalStrataInPool(null, { enabled: false });
              }
            } catch (rtErr) {
              if (rtErr?.needsSudoPassword) {
                return sendJson(res, 200, { ok: false, needsSudoPassword: true, error: rtErr.message });
              }
              return sendJson(res, 400, { ok: false, error: rtErr.message });
            }
          }
          config.preferredLocalEngine = engine;
          applyLeadSync(config.nodeId);
          saveConfig(config);
          invalidateSystemProfileCache();
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, 200, {
            ok: true,
            nodeId: config.nodeId,
            preferredLocalEngine: config.preferredLocalEngine,
            leadAi: config.leadAi,
            runtimeActions: rt?.actions || [],
            ...(rt?.ollama ? { ollama: rt.ollama } : {}),
            ...(rt?.strata ? { strata: rt.strata } : {}),
            ...(rt?.basalt ? { basalt: rt.basalt } : {}),
            ...(rt?.magnitude ? { magnitude: rt.magnitude } : {})
          });
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/set-local-engine', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 35000,
          body: JSON.stringify({
            engine,
            manageRuntime: body.manageRuntime !== false,
            ...(body.sudoPassword ? { sudoPassword: body.sudoPassword, saveSudoPassword: body.saveSudoPassword !== false } : {})
          })
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok && data.ok !== false && !data.needsSudoPassword) {
          applyLeadSync(resolved.node.nodeId);
          saveConfig(config);
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            preferredLocalEngine: engine,
            ...(data.ollama ? { ollama: data.ollama } : {}),
            ...(data.strata ? { strata: data.strata } : {}),
            ...(data.basalt ? { basalt: data.basalt } : {}),
            ...(data.magnitude ? { magnitude: data.magnitude } : {})
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, { ...data, nodeId: resolved.node.nodeId, ...(data.ok !== false && !data.needsSudoPassword ? { preferredLocalEngine: engine, leadAi: config.leadAi } : {}) });
      }

      const applyLocalAiConfigUpdate = async (body = {}) => {
        if (body.ollamaNumCtx !== undefined) {
          const rawCtx = Number(body.ollamaNumCtx);
          if (!Number.isFinite(rawCtx) || rawCtx < 0 || rawCtx > 1048576 || (rawCtx > 0 && rawCtx < 1024)) {
            // FIX(iss-fa8fc518): num_ctx ngoài khoảng -> 400 thay vì 500.
            throw makeBadRequestError('Giá trị num_ctx phải là 0 (Auto) hoặc từ 1024 đến 1048576 (1M).', 'INVALID_NUM_CTX');
          }
          config.ollamaNumCtx = Math.round(rawCtx);
        }
        if (body.chatContextMessages !== undefined) {
          const rawTurns = Number(body.chatContextMessages);
          if (!Number.isFinite(rawTurns) || rawTurns < 2 || rawTurns > 60) {
            // FIX(iss-fa8fc518): số tin nhắn ngữ cảnh ngoài khoảng -> 400 thay vì 500.
            throw makeBadRequestError('Số tin nhắn nhớ ngữ cảnh phải từ 2 đến 60.', 'INVALID_CONTEXT_TURNS');
          }
          config.chatContextMessages = Math.round(rawTurns);
        }
        if (body.autoModelSwitch !== undefined) {
          config.autoModelSwitch = Boolean(body.autoModelSwitch);
        }
        if (body.strataIdleAutoStopMin !== undefined) {
          config.strataIdleAutoStopMin = Math.max(0, Math.min(240, Math.round(Number(body.strataIdleAutoStopMin) || 0)));
          touchStrataActivity();
        }
        if (body.ollama || body.strata || body.basalt || body.magnitude) {
          config.localAiConfig = sanitizeLocalAiConfig(
            {
              ollama: body.ollama ?? config.localAiConfig?.ollama,
              strata: body.strata ?? config.localAiConfig?.strata,
              basalt: body.basalt ?? config.localAiConfig?.basalt,
              magnitude: body.magnitude ?? config.localAiConfig?.magnitude
            },
            config.localAiConfig
          );
          const nextPort = config.localAiConfig?.strata?.port || 11435;
          config.strataUrl = `http://127.0.0.1:${nextPort}`;
          const nextBasaltPort = config.localAiConfig?.basalt?.port || 11436;
          config.basaltUrl = `http://127.0.0.1:${nextBasaltPort}`;
          const nextMagPort = config.localAiConfig?.magnitude?.port || 10100;
          config.magnitudeUrl = `http://127.0.0.1:${nextMagPort}`;
        }
        saveConfig(config);

        const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
        let systemEnvResult = null;
        let reloadResult = null;
        let strataResult = null;
        let basaltResult = null;
        let magnitudeResult = null;

        if (body.section === 'ollama' || body.ollama) {
          if (body.applySystemEnv) {
            systemEnvResult = await applyOllamaRuntimeEnvToSystem({
              ollamaConfig: config.localAiConfig?.ollama || {},
              restartService: Boolean(body.restartOllama)
            }).catch((e) => ({ ok: false, error: e.message }));
          }
          if (body.reloadModel && config.activeModel) {
            reloadResult = await switchOllamaModel(config.ollamaUrl, {
              model: config.activeModel,
              preload: true,
              unloadOthers: false,
              numCtx: Number(config.ollamaNumCtx) || 0,
              keepAlive: config.localAiConfig?.ollama?.keepAlive || ''
            }).catch((e) => ({ ok: false, error: e.message }));
          }
        }

        if (body.section === 'strata' || body.strata) {
          const stDetails = await getStrataDetails(config.strataUrl || 'http://127.0.0.1:11435').catch(() => ({ installed: false }));
          if (process.platform === 'linux' && stDetails?.installed) {
            const stCfg = config.localAiConfig?.strata || {};
            await updateLinuxStrataServiceUnit({
              port: stCfg.port || 11435,
              access: stCfg.access || 'lan',
              gpuIds: stCfg.gpuIds || '',
              gpuCount,
              extraArgs: stCfg.extraArgs || ''
            }).catch(() => {});
          }
          if (body.restartStrata) {
            await stopLocalStrata(config.strataUrl || 'http://127.0.0.1:11435', {
              disableAutostart: config.preferredLocalEngine !== 'strata'
            }).catch(() => {});
            const rt = await switchLocalAiRuntime({
              engine: 'strata',
              ollamaUrl: config.ollamaUrl,
              strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
              basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
              strataConfig: config.localAiConfig?.strata || null,
              ollamaConfig: config.localAiConfig?.ollama || null,
              basaltConfig: config.localAiConfig?.basalt || null,
              gpuCount
            }).catch((e) => ({ ok: false, error: e.message }));
            if (rt?.ok) {
              config.preferredLocalEngine = 'strata';
              saveConfig(config);
              if (rt.strata?.available) await syncLocalStrataInPool(rt.strata);
            }
            strataResult = rt;
          }
        }

        if (body.section === 'basalt' || body.basalt) {
          const baDetails = await getBasaltDetails(config.basaltUrl || DEFAULT_BASALT_URL).catch(() => ({ installed: false }));
          if (process.platform === 'linux' && baDetails?.installed) {
            const baCfg = config.localAiConfig?.basalt || {};
            await updateLinuxBasaltServiceUnit({
              port: baCfg.port || 11436,
              access: baCfg.access || 'lan',
              gpuIds: baCfg.gpuIds || '',
              kvCache: baCfg.kvCache || 'bf16',
              extraArgs: baCfg.extraArgs || ''
            }).catch(() => {});
          }
          if (body.restartBasalt) {
            await stopLocalBasalt(config.basaltUrl || DEFAULT_BASALT_URL, {
              disableAutostart: config.preferredLocalEngine !== 'basalt'
            }).catch(() => {});
            const rt = await switchLocalAiRuntime({
              engine: 'basalt',
              ollamaUrl: config.ollamaUrl,
              strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
              basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
              strataConfig: config.localAiConfig?.strata || null,
              ollamaConfig: config.localAiConfig?.ollama || null,
              basaltConfig: config.localAiConfig?.basalt || null,
              gpuCount
            }).catch((e) => ({ ok: false, error: e.message }));
            if (rt?.ok) {
              config.preferredLocalEngine = 'basalt';
              saveConfig(config);
            }
            basaltResult = rt;
          }
        }

        if (body.section === 'magnitude' || body.magnitude) {
          const mgDetails = await getMagnitudeDetails(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL).catch(() => ({ installed: false }));
          if (process.platform === 'linux' && mgDetails?.installed) {
            const mgCfg = config.localAiConfig?.magnitude || {};
            await updateLinuxMagnitudeServiceUnit({
              port: mgCfg.port || 10100,
              extraArgs: mgCfg.extraArgs || ''
            }).catch(() => {});
          }
          if (body.restartMagnitude) {
            await stopLocalMagnitude(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL, {
              disableAutostart: config.preferredLocalEngine !== 'magnitude'
            }).catch(() => {});
            const rt = await switchLocalAiRuntime({
              engine: 'magnitude',
              ollamaUrl: config.ollamaUrl,
              strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
              basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
              magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
              strataConfig: config.localAiConfig?.strata || null,
              ollamaConfig: config.localAiConfig?.ollama || null,
              basaltConfig: config.localAiConfig?.basalt || null,
              magnitudeConfig: config.localAiConfig?.magnitude || null,
              gpuCount
            }).catch((e) => ({ ok: false, error: e.message }));
            if (rt?.ok) {
              config.preferredLocalEngine = 'magnitude';
              saveConfig(config);
            }
            magnitudeResult = rt;
          }
        }

        invalidateSystemProfileCache();
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        const localAiConfig = {
          ollama: getEffectiveOllamaRuntimeSettings(config),
          strata: {
            ...(config.localAiConfig?.strata || {}),
            idleAutoStopMin: Number(config.strataIdleAutoStopMin || 0)
          },
          basalt: {
            ...(config.localAiConfig?.basalt || {})
          },
          magnitude: {
            ...(config.localAiConfig?.magnitude || {})
          }
        };
        return {
          ok: true,
          nodeId: config.nodeId,
          preferredLocalEngine: config.preferredLocalEngine,
          strataIdleAutoStopMin: getStrataIdleAutoStopMin(),
          localAiConfig,
          systemEnvResult,
          reloadResult,
          strataResult,
          basaltResult,
          magnitudeResult
        };
      };

      if (req.method === 'POST' && pathname === '/api/ai-control/local-ai-config') {
        const body = await readJsonBody(req).catch(() => ({}));
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          try {
            const out = await applyLocalAiConfigUpdate(body);
            return sendJson(res, 200, out);
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: err.message });
          }
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/local-ai-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 35000,
          body: JSON.stringify(body)
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, {
            ...(data.localAiConfig ? { localAiConfig: data.localAiConfig } : {}),
            ...(data.preferredLocalEngine ? { preferredLocalEngine: data.preferredLocalEngine } : {}),
            ...(data.strataIdleAutoStopMin !== undefined ? { strataIdleAutoStopMin: data.strataIdleAutoStopMin } : {}),
            ...(data.strataResult?.strata ? { strata: data.strataResult.strata } : {}),
            ...(data.basaltResult?.basalt ? { basalt: data.basaltResult.basalt } : {})
          });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/set-role') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          config.aiRole = String(body.aiRole || 'auto').trim();
          saveConfig(config);
          invalidateSystemProfileCache();
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, 200, { ok: true, aiRole: config.aiRole });
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await peerFetch(resolved, '/api/peer-ai/set-role', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 15000,
          body: JSON.stringify({ aiRole: body.aiRole })
        });
        const data = await readJsonSafe(remoteRes);
        if (remoteRes.ok) {
          syncPeerProfileAfterAiControl(resolved.node.nodeId, { aiRole: data.aiRole || body.aiRole });
          await discovery.pollTrustedPeers().catch(() => {});
        }
        return sendJson(res, remoteRes.status, data);
      }

      // === TEST LOCAL AI MODEL LAB (Benchmark, Top-3 Quota + Lock/Unlock, P2P Transfer, Search/Pull, Dynamic Rotation) ===
      if (pathname.startsWith('/api/model-lab/')) {
        try {
          if (req.method === 'GET' && pathname === '/api/model-lab/overview') {
            if (url.searchParams.get('refresh') === '1' || url.searchParams.get('force') === '1') {
              invalidateSystemProfileCache();
              await Promise.race([
                discovery.pollTrustedPeers().catch(() => {}),
                new Promise((r) => setTimeout(r, 3500))
              ]);
            }
            return sendJson(res, 200, await modelLab.getOverview());
          }

          if (req.method === 'GET' && pathname === '/api/model-lab/jobs') {
            const nodes = await getLinkedNodes().catch(() => []);
            return sendJson(res, 200, modelLab.getJobsStatus(nodes));
          }

          if (req.method === 'GET' && pathname === '/api/model-lab/search') {
            const query = url.searchParams.get('q') || '';
            const category = url.searchParams.get('category') || 'all';
            const targetNodeId = url.searchParams.get('nodeId') || '';
            return sendJson(res, 200, await modelLab.searchModels({ query, category, targetNodeId }));
          }

          if (req.method === 'GET' && pathname === '/api/model-lab/discover') {
            const query = url.searchParams.get('q') || '';
            const category = url.searchParams.get('category') || 'all';
            const runtime = url.searchParams.get('runtime') || 'all';
            const vramTier = url.searchParams.get('vram') || 'all';
            const sort = url.searchParams.get('sort') || 'recent';
            const source = url.searchParams.get('source') || 'all';
            const targetNodeId = url.searchParams.get('nodeId') || '';
            const force = url.searchParams.get('force') === '1';
            return sendJson(res, 200, await modelLab.discoverModels({ query, category, runtime, vramTier, sort, source, targetNodeId, force }));
          }

          if (req.method === 'POST' && pathname === '/api/model-lab/settings') {
            const body = await readJsonBody(req);
            const settings = modelLab.updateSettings(body || {});
            return sendJson(res, 200, { ok: true, settings });
          }

          if (req.method === 'POST' && pathname === '/api/model-lab/lock') {
            const body = await readJsonBody(req);
            const targetNodeId = body.nodeId || body.targetNodeId || config.nodeId;
            const locked = Boolean(body.locked);
            const meta = modelLab.setModelLock(targetNodeId, body.model, locked, {
              source: body.source || (locked ? 'user_request' : undefined)
            });
            let quotaResult = null;
            if (!locked && body.enforceIfUnlocked) {
              quotaResult = await modelLab.enforceQuotaOnNode({ nodeId: targetNodeId, dryRun: false }).catch(() => null);
              if (quotaResult?.deleted?.length) await discovery.pollTrustedPeers().catch(() => {});
            }
            return sendJson(res, 200, { ok: true, meta, quotaResult });
          }

          if (req.method === 'POST' && pathname === '/api/model-lab/delete') {
            const body = await readJsonBody(req);
            const out = await modelLab.deleteModelOnNode({
              nodeId: body.nodeId || body.targetNodeId || config.nodeId,
              model: body.model,
              forceBypassLock: false
            });
            await discovery.pollTrustedPeers().catch(() => {});
            return sendJson(res, 200, out);
          }

          if (req.method === 'POST' && pathname === '/api/model-lab/enforce-quota') {
            const body = await readJsonBody(req).catch(() => ({}));
            const allNodes = Boolean(body.allNodes) || body.nodeId === null || body.nodeId === '';
            const out = await modelLab.enforceQuotaOnNode({
              nodeId: allNodes ? null : (body.nodeId || config.nodeId),
              allNodes,
              dryRun: Boolean(body.dryRun)
            });
            if (!body.dryRun && (out.removedCount || 0) > 0) {
              await discovery.pollTrustedPeers().catch(() => {});
            }
            return sendJson(res, 200, out);
          }

          if (req.method === 'POST' && pathname === '/api/model-lab/benchmark') {
            const body = await readJsonBody(req);
            const out = await modelLab.startBenchmarkJob({
              nodeId: body.nodeId || body.targetNodeId || '',
              nodeIds: Array.isArray(body.nodeIds) ? body.nodeIds : null,
              model: body.model || '',
              runtime: body.runtime || 'ollama',
              targets: Array.isArray(body.targets) ? body.targets : null,
              scope: body.scope || 'single',
              profile: body.profile || '',
              numCtx: Number(body.numCtx) || 0,
              autoEnforceQuota: Boolean(body.autoEnforceQuota ?? body.autoPrune)
            });
            return sendJson(res, 200, out);
          }

          if (req.method === 'POST' && pathname === '/api/model-lab/delivery-plan') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = await modelLab.getDeliveryPlan({
              targets: Array.isArray(body.targets) ? body.targets : [],
              nodeId: body.nodeId || body.targetNodeId || '',
              model: body.model || ''
            });
            return sendJson(res, 200, out);
          }

          if (req.method === 'POST' && pathname === '/api/model-lab/pull') {
            const body = await readJsonBody(req);
            const lockOnDownload =
              body.lockOnDownload !== undefined
                ? Boolean(body.lockOnDownload)
                : body.lock !== undefined
                ? Boolean(body.lock)
                : body.autoLock !== undefined
                ? Boolean(body.autoLock)
                : true;
            const out = await modelLab.pullModelOnDemand({
              targetNodeId: body.targetNodeId || body.nodeId || config.nodeId,
              model: body.model,
              lockOnDownload,
              autoBenchmark: Boolean(body.autoBenchmark ?? body.benchmarkAfter),
              benchmarkProfile: body.benchmarkProfile || '',
              forceOnline: Boolean(body.forceOnline)
            });
            return sendJson(res, 200, out);
          }

          if (req.method === 'POST' && pathname === '/api/model-lab/transfer') {
            const body = await readJsonBody(req);
            const out = await modelLab.startTransferJob({
              sourceNodeId: body.sourceNodeId || config.nodeId,
              targetNodeId: body.targetNodeId,
              model: body.model,
              targetModelName: body.targetModelName || '',
              lockOnTarget: Boolean(body.lockOnTarget),
              autoBenchmark: Boolean(body.autoBenchmark),
              autoEnforceQuota: Boolean(body.autoEnforceQuota ?? body.autoPrune),
              benchmarkProfile: body.benchmarkProfile || '',
              trigger: body.trigger || 'manual-lan',
              allowInternetTransfer: Boolean(body.allowInternetTransfer)
            });
            return sendJson(res, 200, out);
          }

          if (req.method === 'POST' && pathname === '/api/model-lab/rotation/config') {
            const body = await readJsonBody(req);
            const rotation = modelLab.updateRotationConfig(body || {});
            if (typeof body?.enabled === 'boolean') {
              config.autoModelSwitch = body.enabled;
              saveConfig(config);
            }
            return sendJson(res, 200, { ok: true, rotation });
          }

          if (req.method === 'POST' && pathname === '/api/model-lab/rotation/recommend') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = await modelLab.recommendRotation({
              instruction: body.instruction || body.prompt || '',
              category: body.category || body.taskType || '',
              nodeId: body.nodeId || '',
              mode: body.mode || '',
              allowCrossNode: body.allowCrossNode
            });
            return sendJson(res, 200, out);
          }

          if (req.method === 'POST' && pathname === '/api/model-lab/rotation/apply') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = await modelLab.applyRotation({
              instruction: body.instruction || body.prompt || '',
              category: body.category || body.taskType || '',
              nodeId: body.nodeId || body.targetNodeId || '',
              model: body.model || '',
              mode: body.mode || '',
              allowCrossNode: body.allowCrossNode
            });
            return sendJson(res, 200, out);
          }

          return sendJson(res, 404, { ok: false, error: `Model Lab endpoint không tồn tại: ${pathname}` });
        } catch (err) {
          return sendJson(res, err.statusCode || 400, {
            ok: false,
            code: err.code || 'MODEL_LAB_ERROR',
            error: err.message || 'Lỗi xử lý Model Lab'
          });
        }
      }

      // === SWARM ALLIANCE (Liên minh Swarm Toàn Cầu — Blockchain Token 10M + Give-to-Get + Paid CLI/API Cutoff) ===
      if (pathname.startsWith('/api/pouw/')) {
        return handlePouwApi({
          req,
          res,
          url,
          dataDir: DATA_DIR,
          nodeId: config?.nodeId || '',
          readJsonBody,
          sendJson,
          logger: console
        });
      }

      if (pathname.startsWith('/api/alliance/')) {
        try {
          if (req.method === 'GET' && pathname === '/api/alliance/status') {
            return sendJson(res, 200, await swarmAlliance.getDashboardStatus());
          }
          if (req.method === 'POST' && pathname === '/api/alliance/attestation/check') {
            const attestation = await swarmAlliance.checkAttestation({ force: true });
            return sendJson(res, 200, { ok: true, attestation });
          }
          if (req.method === 'POST' && pathname === '/api/alliance/join') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = await swarmAlliance.join({
              publicUrl: body.publicUrl || '',
              autoStartQuickTunnel: Boolean(body.autoStartQuickTunnel),
              bootstrapSeeds: Array.isArray(body.bootstrapSeeds) ? body.bootstrapSeeds : null
            });
            return sendJson(res, out.ok ? 200 : 403, out);
          }
          if (req.method === 'POST' && pathname === '/api/alliance/leave') {
            return sendJson(res, 200, await swarmAlliance.leave());
          }
          if (req.method === 'POST' && pathname === '/api/alliance/policy') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = await swarmAlliance.updatePolicy(body.policy || body);
            return sendJson(res, 200, out);
          }
          if (req.method === 'POST' && pathname === '/api/alliance/peers/add') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = await swarmAlliance.addPeerByUrl(body.url || '');
            return sendJson(res, out.ok ? 200 : 400, out);
          }
          if (req.method === 'POST' && pathname === '/api/alliance/peers/remove') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = swarmAlliance.removePeer({
              walletAddress: body.walletAddress || '',
              url: body.url || ''
            });
            return sendJson(res, 200, out);
          }
          if (req.method === 'POST' && pathname === '/api/alliance/peers/sync') {
            return sendJson(res, 200, await swarmAlliance.syncPeersAndChain());
          }
          if (req.method === 'POST' && pathname === '/api/alliance/dispatch') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = await swarmAlliance.dispatchJob({
              prompt: body.prompt || '',
              systemPrompt: body.systemPrompt || '',
              taskType: body.taskType || 'general',
              preferredModel: body.preferredModel || '',
              engineType: body.engineType || 'local-ai',
              targetPeerAddress: body.targetPeerAddress || '',
              mode: body.mode || 'auto',
              maxTokenBudget: body.maxTokenBudget,
              swarmPeersCount: body.swarmPeersCount,
              groupId: body.groupId || '',
              projectName: body.projectName || ''
            });
            return sendJson(res, out.ok ? 200 : 400, out);
          }
          if (req.method === 'GET' && pathname === '/api/alliance/groups') {
            return sendJson(res, 200, { ok: true, privateGroups: swarmAlliance.getPrivateGroupsList() });
          }
          if (req.method === 'POST' && pathname === '/api/alliance/groups/create') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = swarmAlliance.createPrivateGroup({
              name: body.name || '',
              description: body.description || '',
              seedUrl: body.seedUrl || ''
            });
            return sendJson(res, out.ok ? 200 : 400, out);
          }
          if (req.method === 'POST' && pathname === '/api/alliance/groups/join') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = await swarmAlliance.joinPrivateGroup({
              inviteCode: body.inviteCode || '',
              groupId: body.groupId || '',
              name: body.name || '',
              description: body.description || '',
              inviteSecret: body.inviteSecret || '',
              seedUrl: body.seedUrl || ''
            });
            return sendJson(res, out.ok ? 200 : 400, out);
          }
          if (req.method === 'POST' && pathname === '/api/alliance/groups/leave') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = swarmAlliance.leavePrivateGroup({ groupId: body.groupId || '' });
            return sendJson(res, out.ok ? 200 : 400, out);
          }
          if (req.method === 'POST' && pathname === '/api/alliance/groups/delete') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = swarmAlliance.deletePrivateGroup({ groupId: body.groupId || '' });
            return sendJson(res, out.ok ? 200 : 400, out);
          }
          if (req.method === 'POST' && pathname === '/api/alliance/groups/sync') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = await swarmAlliance.syncPrivateGroup(body.groupId || '');
            return sendJson(res, out.ok ? 200 : 400, out);
          }
          if (req.method === 'POST' && pathname === '/api/alliance/groups/member-block') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = swarmAlliance.toggleBlockGroupMember({
              groupId: body.groupId || '',
              walletAddress: body.walletAddress || '',
              blocked: body.blocked !== false
            });
            return sendJson(res, out.ok ? 200 : 400, out);
          }
          if (req.method === 'GET' && pathname === '/api/alliance/defaults') {
            return sendJson(res, 200, {
              ok: true,
              defaultChatAlliance: swarmAlliance.getDefaultChatAlliance(),
              privateGroups: swarmAlliance.getPrivateGroupsList().map((g) => ({
                groupId: g.groupId,
                name: g.name,
                active: g.active,
                onlineMembers: g.onlineMembers
              }))
            });
          }
          if (req.method === 'POST' && pathname === '/api/alliance/defaults') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = swarmAlliance.setDefaultChatAlliance(body, {
              applyToAllExistingProjects: Boolean(body.applyToAllExistingProjects)
            });
            return sendJson(res, out.ok ? 200 : 400, out);
          }
          if (req.method === 'GET' && pathname === '/api/alliance/projects') {
            return sendJson(res, 200, {
              ok: true,
              defaultChatAlliance: swarmAlliance.getDefaultChatAlliance(),
              projectAlliancePrefs: swarmAlliance.getAllProjectAlliancePolicies()
            });
          }
          if (req.method === 'POST' && pathname === '/api/alliance/projects/policy') {
            const body = await readJsonBody(req).catch(() => ({}));
            const out = body.resetToDefault
              ? swarmAlliance.resetProjectAlliancePolicy(body.workspaceKey || '')
              : swarmAlliance.setProjectAlliancePolicy(body.workspaceKey || '', body);
            return sendJson(res, out.ok ? 200 : 400, out);
          }
          if (req.method === 'GET' && pathname === '/api/alliance/chain') {
            const limit = Number(url.searchParams.get('limit') || 25);
            return sendJson(res, 200, swarmAlliance.getChainExplorerData({ limit }));
          }
          if (req.method === 'POST' && pathname === '/api/alliance/chain/verify') {
            return sendJson(res, 200, swarmAlliance.verifyBlockchainIntegrity());
          }
          return sendJson(res, 404, { ok: false, error: `Swarm Alliance endpoint không tồn tại: ${pathname}` });
        } catch (err) {
          return sendJson(res, err.statusCode || 400, {
            ok: false,
            code: err.code || 'ALLIANCE_ERROR',
            error: err.message || 'Lỗi xử lý Liên minh Swarm'
          });
        }
      }

      // === UNRESTRICTED INTER-AI COLLABORATION BUS (For Antigravity, Claude, OpenCode, NOD, Codex, Gemini!) ===
      if (req.method === 'GET' && pathname === '/api/ai-bus/roster') {
        ensureSwarmState(config);
        const requestedSwarmId = String(url.searchParams.get('swarmId') || '').trim();
        const targetSwarmId = (requestedSwarmId && config.swarms?.[requestedSwarmId]) ? requestedSwarmId : getActiveSwarmId(config);
        const nodes = (await getLinkedNodes()).filter((n) => isNodeInSwarm(config, n.nodeId, targetSwarmId));
        return sendJson(res, 200, {
          swarmId: targetSwarmId,
          leadAi: config.leadAi,
          roster: buildAiRoster(nodes)
        });
      }

      if (req.method === 'POST' && pathname === '/api/ai-bus/ask') {
        const body = await readJsonBody(req);
        const result = await swarm.callNodeAi({
          targetNodeId: body.targetNodeId || config.nodeId,
          engine: body.engine || 'local-ai',
          pinEngine: true,
          model: body.model || '',
          messages: Array.isArray(body.messages) ? body.messages : [],
          prompt: body.prompt || body.instruction || ''
        });
        swarm.postBusMessage({
          from: body.from || 'external-ai',
          to: `${result.nodeName} (${result.model})`,
          channel: 'direct',
          content: String(body.prompt || body.instruction || '').slice(0, 300)
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/ai-bus/swarm') {
        const body = await readJsonBody(req);
        const result = await swarm.submitChatRequest({
          text: body.instruction || body.text || body.prompt,
          mode: 'swarm',
          leadAi: body.leadAi || config.leadAi,
          hostNodeId: body.hostNodeId || '',
          projectId: body.projectId || '',
          swarmId: body.swarmId || '',
          sender: body.from || 'AI Agent'
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'GET' && pathname === '/api/ai-bus/jobs') {
        const jobId = url.searchParams.get('jobId');
        if (jobId) {
          const job = swarm.getJob(jobId);
          return job ? sendJson(res, 200, job) : sendJson(res, 404, { error: 'Không tìm thấy swarm job.' });
        }
        return sendJson(res, 200, { jobs: swarm.getJobs(30) });
      }

      if (req.method === 'GET' && pathname === '/api/ai-bus/messages') {
        return sendJson(res, 200, { messages: swarm.getBusMessages(60) });
      }

      if (req.method === 'POST' && pathname === '/api/ai-bus/messages') {
        const body = await readJsonBody(req);
        const msg = swarm.postBusMessage(body);
        return sendJson(res, 200, { ok: true, message: msg });
      }

      // Hide/Block an unpaired discovered peer
      if (req.method === 'POST' && pathname === '/api/pair/block') {
        const body = await readJsonBody(req);
        if (!body.nodeId) return sendJson(res, 400, { error: 'Thiếu nodeId.' });
        addBlockedPeer(body.nodeId, body.nodeName || body.nodeId);
        revokePeerControl(config, body.nodeId);
        pairing.clearNodeRequests(body.nodeId);
        discovery.removeNode(body.nodeId);
        saveConfig(config);
        return sendJson(res, 200, { ok: true, blockedPeers: config.blockedPeers });
      }

      // Unhide/Unblock a previously hidden peer
      if (req.method === 'POST' && pathname === '/api/pair/unblock') {
        const body = await readJsonBody(req);
        config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== body.nodeId);
        saveConfig(config);
        return sendJson(res, 200, { ok: true, blockedPeers: config.blockedPeers });
      }

      // Update local config
      if (req.method === 'POST' && pathname === '/api/config') {
        const body = await readJsonBody(req);
        if (body.nodeName && body.nodeName.trim()) config.nodeName = body.nodeName.trim();
        if (body.defaultModel && body.defaultModel.trim()) config.defaultModel = body.defaultModel.trim();
        if (body.ollamaUrl && body.ollamaUrl.trim()) config.ollamaUrl = body.ollamaUrl.trim();
        if (body.inboxDir && body.inboxDir.trim()) config.inboxDir = body.inboxDir.trim();
        if (typeof body.autoUpdate === 'boolean') config.autoUpdate = body.autoUpdate;
        if (typeof body.updateSourcePreference === 'string') {
          const pref = body.updateSourcePreference.trim().toLowerCase();
          if (pref === 'auto' || pref === 'host' || pref === 'github') {
            config.updateSourcePreference = pref;
          }
        }
        if (body.autoUpdateIntervalMin && Number(body.autoUpdateIntervalMin) >= 1) {
          config.autoUpdateIntervalMin = Math.min(1440, Math.round(Number(body.autoUpdateIntervalMin)));
        }
        if (typeof body.autoPush === 'boolean') config.autoPush = body.autoPush;
        if (typeof body.autoPushRepoDir === 'string') config.autoPushRepoDir = body.autoPushRepoDir.trim();
        if (body.autoPushDebounceSec && Number(body.autoPushDebounceSec) >= 5) {
          config.autoPushDebounceSec = Math.min(600, Math.round(Number(body.autoPushDebounceSec)));
        }
        saveConfig(config);
        discovery.broadcastOnce();
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        updater.scheduleLoop();
        if (typeof body.autoPush === 'boolean') {
          autoPush.start();
        }
        return sendJson(res, 200, {
          ok: true,
          config: {
            nodeName: config.nodeName,
            defaultName: config.defaultNodeName || os.hostname(),
            defaultModel: config.defaultModel,
            inboxDir: config.inboxDir,
            autoUpdate: config.autoUpdate,
            updateSourcePreference: config.updateSourcePreference || 'auto',
            autoUpdateIntervalMin: config.autoUpdateIntervalMin,
            autoPush: config.autoPush,
            autoPushDebounceSec: config.autoPushDebounceSec
          }
        });
      }

      // Projects CRUD on this node
      if (req.method === 'GET' && pathname === '/api/projects') {
        return sendJson(res, 200, { ok: true, projects: config.projects || [] });
      }
      if (req.method === 'POST' && pathname === '/api/projects') {
        const body = await readJsonBody(req);
        if (!body.name || !body.path) {
          return sendJson(res, 400, { error: 'Thiếu name hoặc path của dự án.' });
        }
        const id = body.id || body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `proj-${Date.now()}`;
        const existingIdx = config.projects.findIndex((p) => p.id === id);
        const item = {
          id,
          name: body.name.trim(),
          path: body.path.trim(),
          description: (body.description || '').trim()
        };
        if (existingIdx >= 0) config.projects[existingIdx] = item;
        else config.projects.push(item);
        saveConfig(config);
        return sendJson(res, 200, { ok: true, project: item, projects: config.projects });
      }

      if (req.method === 'DELETE' && pathname.startsWith('/api/projects/')) {
        const id = decodeURIComponent(pathname.slice('/api/projects/'.length));
        config.projects = config.projects.filter((p) => p.id !== id);
        saveConfig(config);
        return sendJson(res, 200, { ok: true, projects: config.projects });
      }

      // Probe a remote Domain or Manual IP (e.g., https://tunlink.yourdomain.com/2 or 192.168.1.50)
      if (req.method === 'POST' && pathname === '/api/peers/probe') {
        const body = await readJsonBody(req);
        if (!body.url) return sendJson(res, 400, { error: 'Thiếu Domain hoặc IP máy đích (vd: tunlink.yourdomain.com/2 hoặc 192.168.1.50)' });
        let cleanUrl;
        try {
          cleanUrl = normalizeEndpointUrl(body.url);
        } catch {
          return sendJson(res, 400, { error: 'Địa chỉ Domain/IP không hợp lệ.' });
        }

        const probed = await discovery.probeManualUrl(cleanUrl);
        if (!probed) {
          return sendJson(res, 502, { error: `Không tìm thấy máy TunLink đang chạy tại ${cleanUrl}` });
        }
        if (!config.manualPeers.includes(cleanUrl)) {
          config.manualPeers.push(cleanUrl);
          saveConfig(config);
        }
        return sendJson(res, 200, { ok: true, peer: probed });
      }

      // Smart Mesh Dispatch (Local or Linked Peer over LAN / Internet Domain!)
      if (req.method === 'POST' && pathname === '/api/mesh/dispatch') {
        const body = await readJsonBody(req);
        const { targetNodeId, projectId, engine = 'local-ai', instruction, continueLast = false } = body;
        if (!instruction || !instruction.trim()) {
          return sendJson(res, 400, { error: 'Thiếu nội dung yêu cầu (instruction).' });
        }

        const resolved = findLinkedTarget(targetNodeId, projectId);
        if (!resolved) {
          return sendJson(res, 404, { error: `Không tìm thấy máy đã liên kết: ${targetNodeId}` });
        }

        if (resolved.isSelf) {
          const localRes = await fetch(`http://127.0.0.1:${config.httpPort}/api/task`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ projectId, engine, instruction, continueLast })
          });
          const data = await localRes.json();
          return sendJson(res, localRes.status, data);
        }

        const { node } = resolved;
        if (!node.online) {
          return sendJson(res, 503, { error: `Máy "${node.nodeName}" hiện đang offline.` });
        }
        const remoteRes = await peerFetch(resolved, '/api/task', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId, engine, instruction, continueLast })
        });
        const data = await remoteRes.json();
        if (remoteRes.ok) recordHistory(data);
        return sendJson(res, remoteRes.status, data);
      }

      // File Bridge: Browser streams upload to a linked peer (LAN, Remote Domain, or Reverse WS Tunnel)
      if (req.method === 'POST' && pathname === '/api/mesh/files/upload') {
        const targetNodeId = decodeURIComponent(String(req.headers['x-target-node'] || '').trim());
        const fileName = decodeURIComponent(String(req.headers['x-file-name'] || 'file.bin'));
        const projectId = decodeURIComponent(String(req.headers['x-project-id'] || '__inbox__'));
        const subDir = decodeURIComponent(String(req.headers['x-sub-dir'] || ''));

        const resolved = findLinkedTarget(targetNodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Máy đích chưa liên kết hoặc không tồn tại.' });

        if (resolved.isSelf) {
          const saved = await saveIncomingStream({ stream: req, config, fileName, projectId, subDir });
          const entry = {
            id: `file-${crypto.randomBytes(4).toString('hex')}`,
            direction: 'received',
            fromNodeName: config.nodeName,
            toNodeName: config.nodeName,
            ...saved,
            createdAt: new Date().toISOString()
          };
          recordFileTransfer(entry);
          return sendJson(res, 200, { ok: true, transfer: entry });
        }

        const { node, peer, baseUrl } = resolved;
        if (!node.online) return sendJson(res, 503, { error: `Máy "${node.nodeName}" hiện đang offline.` });
        matrix.recordInstant({
          fromNodeId: config.nodeId,
          fromNodeName: config.nodeName,
          toNodeId: node.nodeId,
          toNodeName: node.nodeName,
          actionType: 'send-file',
          actionLabel: '📤 Gửi File sang máy',
          detail: fileName
        });

        const isWs = !baseUrl || baseUrl.startsWith('agent-ws://') || node.routeType === 'agent-ws' || agentTunnel.hasSession(node.nodeId);
        let remoteRes;
        if (isWs && (!baseUrl || baseUrl.startsWith('agent-ws://') || node.routeType === 'agent-ws')) {
          let buf;
          try {
            buf = await readStreamLimited(req, 11 * 1024 * 1024);
          } catch (err) {
            return sendJson(res, err.statusCode || 413, { error: err.message });
          }
          remoteRes = await peerFetch(resolved, '/api/files/receive', {
            method: 'POST',
            timeoutMs: 60000,
            headers: {
              'X-File-Name': encodeURIComponent(fileName),
              'X-Project-Id': encodeURIComponent(projectId),
              'X-Sub-Dir': encodeURIComponent(subDir)
            },
            body: buf
          });
        } else {
          if (!baseUrl) return sendJson(res, 503, { error: `Máy "${node.nodeName}" hiện đang offline.` });
          remoteRes = await fetch(`${baseUrl}/api/files/receive`, {
            method: 'POST',
            headers: {
              ...peerAuthHeaders(peer),
              'X-File-Name': encodeURIComponent(fileName),
              'X-Project-Id': encodeURIComponent(projectId),
              'X-Sub-Dir': encodeURIComponent(subDir)
            },
            body: Readable.toWeb(req),
            duplex: 'half'
          });
        }

        const data = await safeParseJsonResponse(remoteRes);
        if (!remoteRes.ok || !data?.transfer) {
          return sendJson(res, remoteRes.ok ? 502 : remoteRes.status, {
            ...data,
            error: data?.error || `Máy "${node.nodeName}" trả về lỗi HTTP ${remoteRes.status}`
          });
        }

        const entry = {
          id: `file-${crypto.randomBytes(4).toString('hex')}`,
          direction: 'sent',
          fromNodeName: config.nodeName,
          toNodeName: node.nodeName,
          fileName: data.transfer.fileName,
          savedPath: data.transfer.savedPath,
          size: data.transfer.size,
          sha256: data.transfer.sha256,
          destinationName: data.transfer.destinationName,
          createdAt: new Date().toISOString()
        };
        recordFileTransfer(entry);
        return sendJson(res, 200, { ok: true, transfer: entry });
      }

      // File Bridge (for NOD / CLI): Send a local file path directly to a linked peer
      if (req.method === 'POST' && pathname === '/api/mesh/files/send-path') {
        const body = await readJsonBody(req);
        const { targetNodeId, localPath, projectId = '__inbox__', subDir = '' } = body;
        if (!targetNodeId || !localPath) {
          return sendJson(res, 400, { error: 'Thiếu targetNodeId hoặc localPath.' });
        }
        if (!fs.existsSync(localPath) || !fs.statSync(localPath).isFile()) {
          return sendJson(res, 404, { error: `File nguồn không tồn tại: ${localPath}` });
        }
        const resolved = findLinkedTarget(targetNodeId, null);
        if (!resolved || resolved.isSelf) {
          return sendJson(res, 404, { error: 'Không tìm thấy máy đích đã liên kết.' });
        }
        const { node, peer, baseUrl } = resolved;
        if (!node.online) return sendJson(res, 503, { error: `Máy "${node.nodeName}" hiện đang offline.` });
        matrix.recordInstant({
          fromNodeId: config.nodeId,
          fromNodeName: config.nodeName,
          toNodeId: node.nodeId,
          toNodeName: node.nodeName,
          actionType: 'send-file',
          actionLabel: '📤 Gửi File sang máy',
          detail: fileName
        });

        const fileName = path.basename(localPath);
        const useWs = !baseUrl || baseUrl.startsWith('agent-ws://') || node.routeType === 'agent-ws';
        let remoteRes;
        if (useWs) {
          const stat = fs.statSync(localPath);
          if (stat.size > 11 * 1024 * 1024) {
            return sendJson(res, 413, { error: 'File vượt quá giới hạn 11 MB khi gửi qua Reverse WebSocket Tunnel.' });
          }
          const fileBuf = fs.readFileSync(localPath);
          remoteRes = await peerFetch(resolved, '/api/files/receive', {
            method: 'POST',
            timeoutMs: 60000,
            headers: {
              'X-File-Name': encodeURIComponent(fileName),
              'X-Project-Id': encodeURIComponent(projectId),
              'X-Sub-Dir': encodeURIComponent(subDir)
            },
            body: fileBuf
          });
        } else {
          const fileStream = fs.createReadStream(localPath);
          remoteRes = await fetch(`${baseUrl}/api/files/receive`, {
            method: 'POST',
            headers: {
              ...peerAuthHeaders(peer),
              'X-File-Name': encodeURIComponent(fileName),
              'X-Project-Id': encodeURIComponent(projectId),
              'X-Sub-Dir': encodeURIComponent(subDir)
            },
            body: Readable.toWeb(fileStream),
            duplex: 'half'
          });
        }

        const data = await safeParseJsonResponse(remoteRes);
        if (!remoteRes.ok || !data?.transfer) {
          return sendJson(res, remoteRes.ok ? 502 : remoteRes.status, {
            ...data,
            error: data?.error || `Máy "${node.nodeName}" trả về lỗi HTTP ${remoteRes.status}`
          });
        }

        const entry = {
          id: `file-${crypto.randomBytes(4).toString('hex')}`,
          direction: 'sent',
          fromNodeName: config.nodeName,
          toNodeName: node.nodeName,
          fileName: data.transfer.fileName,
          savedPath: data.transfer.savedPath,
          size: data.transfer.size,
          sha256: data.transfer.sha256,
          destinationName: data.transfer.destinationName,
          createdAt: new Date().toISOString()
        };
        recordFileTransfer(entry);
        return sendJson(res, 200, { ok: true, transfer: entry });
      }

      // File Bridge: Pull a file from a linked peer
      if (req.method === 'POST' && pathname === '/api/mesh/files/pull') {
        const body = await readJsonBody(req);
        const { sourceNodeId, fileName, sourceProjectId = '__inbox__', relPath = '', localProjectId = '__inbox__', localSubDir = '' } = body;
        if (!sourceNodeId || (!fileName && !relPath)) {
          return sendJson(res, 400, { error: 'Thiếu sourceNodeId hoặc tên file cần lấy.' });
        }
        const resolved = findLinkedTarget(sourceNodeId, null);
        if (!resolved || resolved.isSelf) {
          return sendJson(res, 404, { error: 'Không tìm thấy máy nguồn đã liên kết.' });
        }
        const { node } = resolved;
        if (!node.online) return sendJson(res, 503, { error: `Máy "${node.nodeName}" hiện đang offline.` });

        const qs = new URLSearchParams({
          fileName: fileName || '',
          projectId: sourceProjectId,
          relPath
        });
        const remoteRes = await peerFetch(resolved, `/api/files/raw?${qs.toString()}`, { timeoutMs: 60000 });
        if (!remoteRes.ok) {
          const errData = await safeParseJsonResponse(remoteRes);
          return sendJson(res, remoteRes.status, {
            ...errData,
            error: errData.error || 'Không thể tải file từ máy nguồn.'
          });
        }
        const remoteName = decodeURIComponent(remoteRes.headers.get('x-file-name') || fileName || path.basename(relPath));
        const nodeStream = remoteRes.body
          ? Readable.fromWeb(remoteRes.body)
          : Readable.from(Buffer.from(await remoteRes.arrayBuffer()));
        const saved = await saveIncomingStream({
          stream: nodeStream,
          config,
          fileName: remoteName,
          projectId: localProjectId,
          subDir: localSubDir
        });
        const entry = {
          id: `file-${crypto.randomBytes(4).toString('hex')}`,
          direction: 'received',
          fromNodeName: node.nodeName,
          toNodeName: config.nodeName,
          ...saved,
          createdAt: new Date().toISOString()
        };
        recordFileTransfer(entry);
        return sendJson(res, 200, { ok: true, transfer: entry });
      }

      // List files on self or a linked peer
      if (req.method === 'GET' && pathname === '/api/mesh/files/list') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, { nodeId: config.nodeId, nodeName: config.nodeName, inboxDir: config.inboxDir, files: listInboxFiles(config) });
        }
        if (!resolved.node.online) return sendJson(res, 503, { error: `Máy "${resolved.node.nodeName}" hiện đang offline.` });
        const remoteRes = await peerFetch(resolved, '/api/files/list');
        const data = await safeParseJsonResponse(remoteRes);
        return sendJson(res, remoteRes.status, data);
      }

      // Download local inbox file
      if (req.method === 'GET' && pathname.startsWith('/api/files/download/')) {
        const name = decodeURIComponent(pathname.slice('/api/files/download/'.length));
        const file = resolveDownloadableFile(config, { fileName: name });
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': file.size,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`
        });
        return fs.createReadStream(file.fullPath).pipe(res);
      }

      // Delete local inbox file
      if (req.method === 'DELETE' && pathname.startsWith('/api/files/')) {
        const name = decodeURIComponent(pathname.slice('/api/files/'.length));
        return sendJson(res, 200, deleteInboxFile(config, name));
      }
    }

    // =========================================================
    // 3. PEER-AUTHENTICATED API ENDPOINTS (Local OR Trusted Peer)
    // =========================================================
    if (pathname.startsWith('/api/')) {
      const peerAuth = authenticatePeer(req);
      const webAuthFallback = !peerAuth.ok ? getWebAuthContext(req, pathname) : { ok: false };
      const auth = peerAuth.ok
        ? peerAuth
        : (webAuthFallback.ok ? { ok: true, isLocal: true, peerNodeId: config.nodeId, peer: null } : peerAuth);
      if (!auth.ok) {
        return sendJson(res, 401, { error: auth.error, code: auth.code, responderNodeId: config.nodeId });
      }

      // Cluster-wide diagnostics: capabilities, slots, telemetry scores and
      // circuit breaker states in one payload (behind peer/portal auth).
      if (req.method === 'GET' && pathname === '/api/diagnostics/topology') {
        if (process.env.TUNLINK_DIAGNOSTICS === '0') {
          return sendJson(res, 404, { error: 'Endpoint chẩn đoán đã tắt (TUNLINK_DIAGNOSTICS=0).' });
        }
        const nodes = await getLinkedNodes().catch(() => []);
        const payload = buildClusterDiagnostics({
          nodes,
          roster: buildAiRoster(nodes),
          aiPool,
          swarm,
          nowMs: Date.now()
        });
        let requestSources = null;
        try {
          requestSources = swarmAlliance.getRequestSourceStats();
        } catch {}
        return sendJson(res, 200, {
          app: 'TunLink',
          version: APP_VERSION,
          bootId: SERVER_BOOT_ID,
          requestSources,
          ...payload
        });
      }

      if (!auth.isLocal && isControlProtectedPeerPath(pathname, req.method, url.searchParams, req.headers)) {
        const isTakeoverRoute =
          pathname === '/api/remote/host-takeover' ||
          pathname === '/api/remote/host-takeover-rollback' ||
          pathname === '/api/remote/host-takeover-commit';
        const isAuthorizedSelfTakeover =
          isTakeoverRoute &&
          pendingSelfHostTakeover &&
          pendingSelfHostTakeover.fromHostId === auth.peerNodeId &&
          Date.now() <= pendingSelfHostTakeover.expiresAt;
        if (isAuthorizedSelfTakeover) {
          if (pathname === '/api/remote/host-takeover-commit') {
            pendingSelfHostTakeover = null;
          }
        } else {
          const perm = checkRequestControlPermission(config, req, auth);
          if (!perm.allowed) {
            return sendJson(res, 403, {
              ok: false,
              code: 'CONTROL_PERMISSION_REQUIRED',
              targetNodeId: config.nodeId,
              targetNodeName: config.nodeName,
              requiredPeerNodeId: auth.peerNodeId || '',
              error: `Máy "${config.nodeName}" chưa cấp quyền điều khiển cho máy này. Hãy bấm "Xin cấp quyền truy cập" và nhập Mã PIN điều khiển của máy đó.`
            });
          }
        }
      }

      if (req.method === 'GET' && pathname === '/api/control-acl/status') {
        return sendJson(res, 200, {
          ok: true,
          allowed: auth.isLocal ? true : isPeerControlAllowed(config, auth.peerNodeId),
          targetNodeId: config.nodeId,
          targetNodeName: config.nodeName
        });
      }

      if (req.method === 'POST' && pathname === '/api/control-acl/relinquish') {
        if (auth.isLocal || !auth.peerNodeId) {
          return sendJson(res, 400, { ok: false, error: 'Không xác định được máy gọi để bỏ quyền.' });
        }
        const resRevoke = revokePeerControl(config, auth.peerNodeId);
        saveConfig(config);
        agentTunnel.notifyControlAcl(auth.peerNodeId, false);
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, 200, {
          ok: true,
          revoked: Boolean(resRevoke.removed),
          targetNodeId: config.nodeId,
          targetNodeName: config.nodeName
        });
      }

      if (req.method === 'POST' && pathname === '/api/control-acl/unlock') {
        const rate = pairing.checkRateLimit(clientIp);
        if (!rate.allowed) {
          return sendJson(res, 429, {
            ok: false,
            error: `Nhập sai Mã PIN quá nhiều lần. Vui lòng thử lại sau ${rate.retrySec} giây.`
          });
        }
        const body = await readJsonBody(req);
        if (auth.isLocal) {
          return sendJson(res, 200, {
            ok: true,
            granted: true,
            targetNodeId: config.nodeId,
            targetNodeName: config.nodeName
          });
        }
        const unlockRes = verifyControlPinAndGrant(config, {
          peerNodeId: auth.peerNodeId,
          peerNodeName: auth.peer?.nodeName || auth.peerNodeId,
          pin: body.pin || ''
        });
        if (!unlockRes.ok) {
          pairing.recordFailure(clientIp);
          return sendJson(res, 401, { ok: false, error: unlockRes.error });
        }
        pairing.clearFailures(clientIp);
        const originNodeId = String(req.headers['x-tunlink-origin-node'] || '').trim();
        if (originNodeId && originNodeId !== config.nodeId && originNodeId !== auth.peerNodeId) {
          grantPeerControl(config, {
            nodeId: originNodeId,
            nodeName: body.originNodeName || originNodeId,
            grantedBy: 'pin',
            viaHubNodeId: auth.peerNodeId,
            allowSwarmSibling: true
          });
        }
        saveConfig(config);
        agentTunnel.notifyControlAcl(auth.peerNodeId, true);
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, 200, {
          ok: true,
          granted: true,
          targetNodeId: config.nodeId,
          targetNodeName: config.nodeName,
          message: `🔓 Đã mở khóa quyền điều khiển máy "${config.nodeName}" thành công!`
        });
      }

      // Mesh-shared External API Chat Proxy (Trusted Peers & WebAuth can use Hub's External APIs without local GPU/RAM!)
      if (req.method === 'POST' && pathname === '/api/ai-pool/chat') {
        const body = await readJsonBody(req, 32 * 1024 * 1024);
        const callerName = auth.isLocal ? config.nodeName : (auth.peer?.nodeName || auth.peerNodeId || 'Peer');
        const callerId = auth.isLocal ? config.nodeId : (auth.peerNodeId || config.nodeId);
        const flowId = matrix.beginFlow({
          fromNodeId: callerId,
          fromNodeName: callerName,
          toNodeId: '__external_api__',
          toNodeName: 'External API Cloud',
          actionType: 'api-call',
          actionLabel: auth.isLocal ? 'Gọi External API' : `Nhận yêu cầu API từ ${callerName}`,
          engine: 'external-api',
          model: body.model || 'auto',
          detail: extractTextFromMessageContent(body.prompt || body.messages?.[body.messages.length - 1]?.content || '').slice(0, 90)
        });
        try {
          const out = await aiPool.callExternalApi({
            messages: body.messages || [],
            prompt: body.prompt || '',
            imageParts: Array.isArray(body.imageParts) ? body.imageParts : [],
            model: body.model || '',
            providerId: body.providerId || '',
            preferredProvider: body.preferredProvider || '',
            workerNodeId: body.workerNodeId || callerId,
            meshRequest: !auth.isLocal,
            temperature: typeof body.temperature === 'number' ? body.temperature : 0.2
          });
          matrix.endFlow(flowId, { status: 'done', model: `${out.providerName || out.provider}: ${out.model}`, detail: `~${out.estTokens || 0} tok` });
          return sendJson(res, 200, out);
        } catch (err) {
          matrix.endFlow(flowId, { status: 'error', detail: err.message });
          return sendJson(res, 502, { ok: false, error: err.message });
        }
      }

      // Mesh-shared Image Generation Proxy (allows 3080 & member nodes to generate images via Hub's shared Gemini/Imagen API)
      if (req.method === 'POST' && pathname === '/api/ai-pool/image-gen') {
        const body = await readJsonBody(req);
        const callerName = auth.isLocal ? config.nodeName : (auth.peer?.nodeName || auth.peerNodeId || 'Peer');
        const callerId = auth.isLocal ? config.nodeId : (auth.peerNodeId || config.nodeId);
        const flowId = matrix.beginFlow({
          fromNodeId: callerId,
          fromNodeName: callerName,
          toNodeId: '__external_api__',
          toNodeName: 'Gemini / Imagen Image Gen',
          actionType: 'image-gen',
          actionLabel: auth.isLocal ? 'Tạo ảnh AI' : `Tạo ảnh cho ${callerName}`,
          engine: 'image-gen',
          model: body.model || 'gemini-image',
          detail: String(body.prompt || '').slice(0, 90)
        });
        try {
          const out = await aiPool.generateImage({
            prompt: body.prompt || '',
            model: body.model || '',
            aspectRatio: body.aspectRatio || '1:1',
            size: body.size || '1024x1024',
            providerId: body.providerId || '',
            preferredProvider: body.preferredProvider || '',
            channel: body.channel || 'api',
            workerNodeId: body.workerNodeId || callerId,
            meshRequest: !auth.isLocal,
            includeBase64: Boolean(body.includeBase64)
          });
          matrix.endFlow(flowId, { status: 'done', model: out.model || 'gemini-image' });
          return sendJson(res, 200, out);
        } catch (err) {
          matrix.endFlow(flowId, { status: 'error', detail: err.message });
          return sendJson(res, 502, { ok: false, error: err.message });
        }
      }

      // Watchdog lightweight health ping & cross-machine auto-heal receiver
      if (req.method === 'GET' && pathname === '/api/watchdog/ping') {
        return sendJson(res, 200, watchdog.getPingPayload());
      }
      if (req.method === 'POST' && pathname === '/api/watchdog/heal') {
        const body = await readJsonBody(req);
        const requester = body.requestedBy || auth.peer?.nodeName || auth.peerNodeId || 'peer';
        const out = await watchdog.executeLocalHealAction(body.action || 'auto-heal', requester);
        return sendJson(res, out.ok ? 200 : 500, out);
      }

      // Swarm Multi-Hop Mobile Discovery & Proxy (Peer-Authenticated)
      if (req.method === 'GET' && pathname === '/api/peer/mobile/devices') {
        const devices = discovery
          .getTrustedNodes()
          .filter((n) => n && isAndroidNode(n))
          .map((n) => ({
            nodeId: n.nodeId,
            nodeName: n.nodeName || n.nodeId,
            platform: n.platform || 'android',
            deviceType: n.deviceType || 'mobile',
            online: Boolean(n.online),
            lanIp: n.lanIp || '',
            capabilities: Array.isArray(n.capabilities) ? n.capabilities : [],
            android: n.android || null,
            telemetry: n.telemetry || null
          }));
        return sendJson(res, 200, { ok: true, devices });
      }

      if (req.method === 'POST' && pathname === '/api/peer/mobile/proxy') {
        const body = await readJsonBody(req);
        const targetNodeId = String(body.targetNodeId || '').trim();
        const proxyMethod = String(body.method || 'GET').toUpperCase();
        const proxyPath = String(body.path || '').trim();
        if (!targetNodeId || !isAllowedMobileProxyPath(proxyPath)) {
          return sendJson(res, 400, { ok: false, error: 'Đích hoặc đường dẫn Mobile proxy không hợp lệ.' });
        }
        const resolved = findLinkedTarget(targetNodeId, null);
        if (!resolved || resolved.isSelf || !isAndroidNode(resolved.node)) {
          return sendJson(res, 404, { ok: false, error: 'Không tìm thấy thiết bị Android trực thuộc Hub này.' });
        }
        if (!resolved.node.online) {
          return sendJson(res, 503, { ok: false, error: `Thiết bị Android "${resolved.node.nodeName}" đang offline.` });
        }
        const fetchOpts = { method: proxyMethod };
        if (body.body !== undefined && proxyMethod !== 'GET' && proxyMethod !== 'HEAD') {
          fetchOpts.headers = { 'Content-Type': 'application/json' };
          fetchOpts.body = typeof body.body === 'string' ? body.body : JSON.stringify(body.body);
        }
        const remoteRes = await peerFetch(resolved, proxyPath, fetchOpts);
        if (body.rawBinary) {
          const ctype = remoteRes.headers?.get?.('content-type') || 'application/octet-stream';
          const ab = await remoteRes.arrayBuffer();
          const buf = Buffer.from(ab);
          if (!remoteRes.ok && ctype.includes('application/json')) {
            const errJson = JSON.parse(buf.toString('utf8') || '{}');
            return sendJson(res, remoteRes.status, errJson);
          }
          const headers = {};
          if (remoteRes.headers?.get?.('x-screen-width')) headers['x-screen-width'] = remoteRes.headers.get('x-screen-width');
          if (remoteRes.headers?.get?.('x-screen-height')) headers['x-screen-height'] = remoteRes.headers.get('x-screen-height');
          return sendJson(res, 200, {
            ok: remoteRes.ok,
            status: remoteRes.status,
            contentType: ctype,
            bodyBase64: buf.toString('base64'),
            headers
          });
        }
        const remoteJson = await remoteRes.json().catch(() => ({}));
        return sendJson(res, remoteRes.status, remoteJson);
      }

      // Authenticated Node Profile (with HMAC nonce proof against spoofing & per-Swarm slot isolation)
      if (req.method === 'GET' && pathname === '/api/node/profile') {
        const profile = await getLocalProfile();
        profile.controlAclSupported = true;
        profile.callerControlAllowed = auth.isLocal ? true : isPeerControlAllowed(config, auth.peerNodeId);
        if (!auth.isLocal && auth.peerNodeId) {
          const ownId = ownSwarmId(config);
          if (isNodeInSwarm(config, auth.peerNodeId, ownId)) {
            const ownSlotInfo = getOwnSwarmSlotsForPeer();
            profile.nodeSlots = ownSlotInfo.nodeSlots;
            profile.nodeSlotsUpdatedAt = ownSlotInfo.nodeSlotsUpdatedAt;
            profile.swarmMembers = buildOwnSwarmMembersForPeer(auth.peerNodeId);
          } else {
            profile.nodeSlots = {};
            profile.nodeSlotsAuthority = false;
            profile.nodeSlotsUpdatedAt = 0;
            profile.swarmMembers = [];
          }
        }
        const extra = {};
        const nonce = url.searchParams.get('nonce');
        if (nonce && auth.peer?.sharedSecret) {
          extra['X-TunLink-Proof'] = computeNonceProof(auth.peer.sharedSecret, nonce);
        }
        return sendJson(res, 200, profile, extra);
      }

      // Remote Peer Unpair Notification
      if (req.method === 'POST' && pathname === '/api/pair/unpair') {
        const body = await readJsonBody(req);
        if (!auth.isLocal && auth.peerNodeId) {
          const peerName = auth.peer?.nodeName || auth.peerNodeId;
          revokePeerControl(config, auth.peerNodeId);
          delete config.trustedPeers[auth.peerNodeId];
          if (body.hideMutual) {
            addBlockedPeer(auth.peerNodeId, peerName);
          }
          pairing.clearNodeRequests(auth.peerNodeId);
          discovery.removeNode(auth.peerNodeId);
          ensureSwarmState(config);
          ensureControlAclConfig(config);
          syncNodeSlots(config, saveConfig);
          saveConfig(config);
        }
        return sendJson(res, 200, { ok: true });
      }

      // Immediate peer shutdown/offline notice so Host marks node offline without waiting for timeouts
      if (req.method === 'POST' && pathname === '/api/peer/offline') {
        const body = await readJsonBody(req).catch(() => ({}));
        if (!auth.isLocal && auth.peerNodeId) {
          const reason = String(body.reason || 'peer-shutdown');
          try { agentTunnel.disconnectPeer(auth.peerNodeId, reason); } catch {}
          try { discovery.markPeerOffline(auth.peerNodeId, 'SHUTDOWN'); } catch {}
          try { matrix.cancelFlowsForNode(auth.peerNodeId, reason); } catch {}
        }
        return sendJson(res, 200, { ok: true });
      }

      // Receive File from Trusted Peer
      if (req.method === 'POST' && pathname === '/api/files/receive') {
        const fileName = decodeURIComponent(String(req.headers['x-file-name'] || 'file.bin'));
        const projectId = decodeURIComponent(String(req.headers['x-project-id'] || '__inbox__'));
        const subDir = decodeURIComponent(String(req.headers['x-sub-dir'] || ''));

        const saved = await saveIncomingStream({ stream: req, config, fileName, projectId, subDir });
        const fromName = auth.isLocal ? config.nodeName : (auth.peer?.nodeName || auth.peerNodeId);
        const fromId = auth.isLocal ? config.nodeId : auth.peerNodeId;
        matrix.recordInstant({
          fromNodeId: fromId,
          fromNodeName: fromName,
          toNodeId: config.nodeId,
          toNodeName: config.nodeName,
          actionType: 'send-file',
          actionLabel: `Nhận file: ${saved.fileName || fileName}`,
          engine: 'file-bridge',
          model: `${Math.max(1, Math.round((saved.size || 0) / 1024))} KB`,
          detail: `Lưu vào ${saved.destinationName || 'Inbox'}`
        });
        const entry = {
          id: `file-${crypto.randomBytes(4).toString('hex')}`,
          direction: 'received',
          fromNodeName: fromName,
          toNodeName: config.nodeName,
          ...saved,
          createdAt: new Date().toISOString()
        };
        recordFileTransfer(entry);
        return sendJson(res, 200, { ok: true, transfer: entry });
      }

      // List Inbox Files for Trusted Peer
      if (req.method === 'GET' && pathname === '/api/files/list') {
        return sendJson(res, 200, {
          nodeId: config.nodeId,
          nodeName: config.nodeName,
          inboxDir: config.inboxDir,
          files: listInboxFiles(config)
        });
      }

      // Stream Raw File to Trusted Peer
      if (req.method === 'GET' && pathname === '/api/files/raw') {
        const fileName = url.searchParams.get('fileName') || '';
        const projectId = url.searchParams.get('projectId') || '__inbox__';
        const relPath = url.searchParams.get('relPath') || '';
        let file;
        try {
          file = resolveDownloadableFile(config, { fileName, projectId, relPath });
        } catch (err) {
          const status = /không tìm thấy|không tồn tại|not found|ENOENT/i.test(err?.message || '') ? 404 : 400;
          return sendJson(res, status, { ok: false, error: err?.message || 'Thiếu tham số hoặc không đọc được tệp yêu cầu.' });
        }
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': file.size,
          'X-File-Name': encodeURIComponent(sanitizeFileName(file.name))
        });
        return fs.createReadStream(file.fullPath).pipe(res);
      }

      // Execute Task on THIS Node
      if (req.method === 'POST' && pathname === '/api/task') {
        if (busyState.busy) {
          return sendJson(res, 409, {
            error: 'Máy này đang xử lý một tác vụ khác, vui lòng đợi xong.',
            currentTask: busyState.currentTask
          });
        }
        const body = await readJsonBody(req);
        const { projectId, engine = 'local-ai', instruction, continueLast = false } = body;
        if (!instruction || !instruction.trim()) {
          return sendJson(res, 400, { error: 'Thiếu nội dung yêu cầu (instruction).' });
        }

        let project = null;
        if (projectId === '__system__' || (engine === 'shell' && !projectId)) {
          project = { id: '__system__', name: 'Hệ thống (Home)', path: os.homedir() };
        } else {
          project =
            config.projects.find((p) => p.id === projectId || p.name === projectId) ||
            config.projects[0];
        }

        if (!project) {
          if (engine === 'shell' || engine === 'external-api' || engine === 'auto-rotate') {
            project = { id: '__system__', name: 'Hệ thống (Home)', path: os.homedir() };
          } else {
            return sendJson(res, 400, { error: 'Máy này chưa khai báo thư mục dự án nào.' });
          }
        }

        const taskId = `task-${crypto.randomBytes(4).toString('hex')}`;
        busyState.busy = true;
        busyState.startedAt = new Date().toISOString();
        busyState.currentTask = { taskId, project: project.name, engine, instruction: instruction.slice(0, 120) };

        const execFlowId = matrix.beginFlow({
          fromNodeId: auth.isLocal ? config.nodeId : auth.peerNodeId,
          fromNodeName: auth.isLocal ? config.nodeName : (auth.peer?.nodeName || auth.peerNodeId),
          toNodeId: config.nodeId,
          toNodeName: config.nodeName,
          actionType: engine === 'external-api' ? 'api-call' : (engine === 'auto-rotate' ? 'cli-rotate' : 'ai-work'),
          actionLabel: `Thực thi tác vụ (${project.name})`,
          engine,
          model: engine === 'local-ai' ? (config.activeModel || config.defaultModel || 'Ollama') : engine,
          detail: instruction.trim().slice(0, 100)
        });

        try {
          const localProf = await getLocalProfile();
          const availableClis = Object.values(localProf.agents || {}).filter((a) => a && a.available).map((a) => a.id);
          const aiHub = engine === 'local-ai'
            ? await findBestAiHub('', auth.isLocal ? '' : auth.peerNodeId)
            : null;
          if (aiHub?.model) matrix.updateFlow(execFlowId, { model: aiHub.model });
          const execRes = await executeTaskLocally({
            project,
            engine,
            instruction: instruction.trim(),
            continueLast: Boolean(continueLast),
            aiHub,
            config,
            aiPool,
            availableClis,
            nodeId: config.nodeId,
            callExternalApiFn: callMeshExternalApi
          });
          matrix.endFlow(execFlowId, {
            status: execRes.exitCode === 0 ? 'done' : 'error',
            model: aiHub?.model || engine,
            detail: execRes.modifiedFiles?.length ? `Đã sửa ${execRes.modifiedFiles.length} file` : (execRes.output || '').slice(0, 80)
          });

          const entry = {
            taskId,
            nodeId: config.nodeId,
            nodeName: config.nodeName,
            projectId: project.id,
            projectName: project.name,
            engine,
            aiHubName: aiHub?.nodeName || null,
            aiModel: aiHub?.model || null,
            instruction: instruction.trim(),
            status: execRes.exitCode === 0 ? 'success' : 'error',
            output: execRes.output,
            logs: execRes.logs,
            modifiedFiles: execRes.modifiedFiles,
            git: execRes.git,
            durationMs: execRes.durationMs,
            createdAt: new Date().toISOString()
          };
          recordHistory(entry);
          try {
            worklog.addReport({
              nodeId: config.nodeId,
              nodeName: config.nodeName,
              agent: aiHub?.model || engine,
              engine,
              model: aiHub?.model || '',
              title: `${project.name}: ${instruction.trim().slice(0, 90)}`,
              report: String(execRes.output || '(Hoàn tất)').slice(0, 2500),
              status: execRes.exitCode === 0 ? 'done' : 'error',
              projectName: project.name,
              durationMs: execRes.durationMs || 0,
              modifiedFiles: execRes.modifiedFiles || [],
              source: 'task-dispatch'
            });
          } catch {}
          return sendJson(res, 200, entry);
        } catch (err) {
          matrix.endFlow(execFlowId, { status: 'error', detail: err.message });
          try {
            worklog.addReport({
              nodeId: config.nodeId,
              nodeName: config.nodeName,
              agent: engine,
              engine,
              title: `${project.name}: ${instruction.trim().slice(0, 90)}`,
              report: `Lỗi thực thi: ${err.message}`,
              status: 'error',
              projectName: project.name,
              source: 'task-dispatch'
            });
          } catch {}
          throw err;
        } finally {
          busyState.busy = false;
          busyState.currentTask = null;
          busyState.startedAt = null;
          updater.onTaskFinished();
        }
      }

      // Wake-on-LAN Relay (allows waking a sleeping LAN machine via an online peer)
      if (req.method === 'POST' && pathname === '/api/wol/relay') {
        const body = await readJsonBody(req);
        const list = Array.isArray(body.macAddresses) && body.macAddresses.length > 0
          ? body.macAddresses
          : [body.macAddress];
        const wolRes = await sendWakeOnLanMany(list, body.broadcastIp);
        return sendJson(res, 200, wolRes);
      }

      // System Telemetry, Processes & Control on THIS machine
      if (req.method === 'GET' && pathname === '/api/control/telemetry') {
        return sendJson(res, 200, await getLiveTelemetry());
      }

      if (req.method === 'GET' && pathname === '/api/control/processes') {
        return sendJson(res, 200, { processes: await getTopProcesses(15) });
      }

      if (req.method === 'POST' && pathname === '/api/control/exec') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await handleLocalControlAction(body));
      }

      // Peer-to-Peer OS Software Installer & Auto-Login on Boot (Authenticated Trusted Peers Only)
      if (req.method === 'GET' && pathname === '/api/machine/readiness') {
        return sendJson(res, 200, await getSwarmReadinessReport());
      }
      if (req.method === 'GET' && pathname === '/api/machine/software') {
        return sendJson(res, 200, await detectMachineSoftwareStatus());
      }
      if ((req.method === 'GET' || req.method === 'POST') && pathname === '/api/machine/software/check-updates') {
        const force = url.searchParams.get('force') === '1';
        return sendJson(res, 200, await checkMachineSoftwareUpdates({ force }));
      }
      if (req.method === 'POST' && pathname === '/api/machine/software/install') {
        const body = await readJsonBody(req);
        const out = await installMachineSoftware({ id: body.id, sudoPassword: body.sudoPassword || '' });
        const idLow = String(body.id || '').toLowerCase();
        if ((idLow === 'strata' || idLow === 'basalt' || idLow === 'ollama') && out.ok) {
          invalidateSystemProfileCache();
          if (idLow === 'strata' && out.strata?.available) {
            await syncLocalStrataInPool(out.strata);
          }
          desktopTunnelClient.pushProfilesNow().catch(() => {});
        }
        return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
      }
      if (req.method === 'POST' && pathname === '/api/machine/software/update') {
        const body = await readJsonBody(req);
        const out = await updateMachineSoftware({
          id: body.id || 'all-updates',
          sudoPassword: body.sudoPassword || '',
          updateAllInstalled: Boolean(body.updateAllInstalled)
        });
        if (out.ok) {
          invalidateSystemProfileCache();
          desktopTunnelClient.pushProfilesNow().catch(() => {});
        }
        return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
      }
      if (req.method === 'GET' && pathname === '/api/machine/autologin') {
        return sendJson(res, 200, await getAutoLoginStatus());
      }
      if (req.method === 'POST' && pathname === '/api/machine/autologin') {
        const body = await readJsonBody(req);
        const out = await configureAutoLogin({
          enabled: body.enabled !== false,
          username: body.username || '',
          password: body.password || '',
          domain: body.domain || '',
          sudoPassword: body.sudoPassword || '',
          savePassword: body.savePassword !== false
        });
        return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
      }
      if (req.method === 'POST' && pathname === '/api/machine/credentials') {
        const body = await readJsonBody(req);
        const out = await configureSavedOsCredentials({
          action: body.action || 'save',
          username: body.username || '',
          password: body.password || '',
          domain: body.domain || '',
          enableAutoLogin: Boolean(body.enableAutoLogin),
          disableScreenLock: body.disableScreenLock !== false
        });
        return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
      }
      if (pathname === '/api/gpu/fan') {
        try { return await handleGpuFanRequest(req, res, url, sendJson, readJsonBody); }
        catch (err) { return sendJson(res, 400, { ok: false, error: err && err.message ? err.message : 'GPU fan error' }); }
      }
      if (pathname.startsWith('/api/freellmapi/')) {
        try {
          const sub = pathname.slice('/api/freellmapi/'.length);
          if (req.method === 'GET' && sub === 'status') {
            return sendJson(res, 200, await freeLlmApi.getStatus({ probe: url.searchParams.get('probe') === '1' }));
          }
          const body = await readJsonBody(req).catch(() => ({}));
          if (req.method === 'POST' && sub === 'install') {
            return sendJson(res, 200, await freeLlmApi.startInstall(body));
          }
          if (req.method === 'POST' && sub === 'control') {
            return sendJson(res, 200, await freeLlmApi.controlService(body));
          }
          if (req.method === 'POST' && sub === 'provision') {
            return sendJson(res, 200, await freeLlmApi.startAutoProvision(body));
          }
          if (req.method === 'POST' && sub === 'provision/action') {
            return sendJson(res, 200, await freeLlmApi.handleProvisionAction(body));
          }
          return sendJson(res, 404, { ok: false, error: 'Route FreeLLMAPI không tồn tại.' });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'FreeLLMAPI error' });
        }
      }
      if (req.method === 'GET' && pathname === '/api/machine/settings') {
        return sendJson(res, 200, await getMachineSettingsStatus());
      }
      if (req.method === 'GET' && pathname === '/api/v1/system/power') {
        return sendJson(res, 200, { ok: true, ...getSystemPowerStatus() });
      }
      if (req.method === 'POST' && pathname === '/api/v1/system/power') {
        const body = await readJsonBody(req);
        try {
          const updated = await updateSystemPowerConfig({
            keepAwake: body?.keepAwake,
            screenOffSeconds: body?.screenOffSeconds,
            screenOffNow: Boolean(body?.screenOffNow)
          });
          return sendJson(res, 200, { ok: true, ...updated });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Power manager update failed.' });
        }
      }
      if (req.method === 'GET' && pathname === '/api/v1/ledger/status') {
        return sendJson(res, 200, { ok: true, ...swarmLedger.getSummary() });
      }
      if (req.method === 'POST' && pathname === '/api/v1/ledger/price') {
        const body = await readJsonBody(req);
        const quote = calculateFairTaskPrice(body || {});
        const mapReducePlan = body?.includePlan ? decomposeMapReducePlan({ jobId: body?.jobId || '', totalBudget: quote.totalTokens }) : null;
        return sendJson(res, 200, { ok: true, quote, ...(mapReducePlan ? { mapReducePlan } : {}) });
      }
      if (req.method === 'GET' && pathname === '/api/v1/ledger/crdt/snapshot') {
        return sendJson(res, 200, { ok: true, ...swarmLedger.exportSnapshot() });
      }
      if (req.method === 'POST' && pathname === '/api/v1/ledger/crdt/merge') {
        const body = await readJsonBody(req);
        const merged = swarmLedger.merge(body || {});
        return sendJson(res, 200, merged);
      }
      if (req.method === 'GET' && pathname === '/api/vms/status') {
        return sendJson(res, 200, await getLocalVmStatus({ nodeId: config.nodeId, nodeName: config.nodeName }));
      }
      if (req.method === 'POST' && pathname === '/api/vms/install-engine') {
        const body = await readJsonBody(req);
        const out = await installLocalVmEngine(body.engine || 'docker', { sudoPassword: body.sudoPassword || '' });
        return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
      }
      if (req.method === 'POST' && pathname === '/api/vms/create') {
        const body = await readJsonBody(req);
        const out = await createLocalVm(body);
        if (body.autoConnectTunLink && out.vm) {
          const hostUrl = out.vm.engine === 'docker'
            ? `http://host.docker.internal:${config.httpPort}`
            : `http://${getPrimaryLanIp()}:${config.httpPort}`;
          try {
            const conn = await connectLocalVmToTunLink({
              name: out.vm.name,
              engine: out.vm.engine,
              hostConfig: config,
              pairing,
              hostUrl
            });
            out.connectResult = conn;
            out.message = `${out.message} ${conn.message || ''}`.trim();
          } catch (connErr) {
            out.connectError = connErr.message;
          }
        }
        return sendJson(res, 200, out);
      }
      if (req.method === 'POST' && pathname === '/api/vms/action') {
        const body = await readJsonBody(req);
        const act = String(body.action || '').toLowerCase().trim();
        if (act === 'connect-tunlink') {
          const hostUrl = String(body.engine || '').toLowerCase() === 'docker'
            ? `http://host.docker.internal:${config.httpPort}`
            : `http://${getPrimaryLanIp()}:${config.httpPort}`;
          const out = await connectLocalVmToTunLink({
            name: body.name,
            engine: body.engine || 'docker',
            hostConfig: config,
            pairing,
            hostUrl
          });
          return sendJson(res, 200, out);
        }
        const out = await controlLocalVm({
          name: body.name,
          engine: body.engine || 'docker',
          action: act,
          allowAiUse: body.allowAiUse
        });
        return sendJson(res, 200, out);
      }
      if (req.method === 'POST' && pathname === '/api/vms/exec') {
        const body = await readJsonBody(req);
        const out = await execInLocalVm({
          name: body.name,
          engine: body.engine || 'docker',
          command: body.command,
          timeoutMs: Number(body.timeoutMs) || 45000,
          forAi: Boolean(body.forAi)
        });
        return sendJson(res, 200, out);
      }
      if (req.method === 'POST' && pathname === '/api/machine/settings') {
        const body = await readJsonBody(req);
        try {
          return sendJson(res, 200, await executeMachineSettingAction(body.action, body.value ?? null));
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Thực thi cài đặt thất bại.' });
        }
      }

      // Remote Desktop Screen Capture & Input on THIS machine
      if (req.method === 'GET' && pathname === '/api/remote/screen') {
        const quality = url.searchParams.get('quality') || '60';
        const maxWidth = url.searchParams.get('maxWidth') || '1280';
        let frame;
        try {
          frame = await captureScreenJpeg({ quality, maxWidth });
        } catch (err) {
          return sendJson(res, 409, { ok: false, error: err?.message || 'Máy này không cho phép chụp màn hình.' });
        }
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': frame.buffer.length,
          'Cache-Control': 'no-store',
          'X-Screen-Width': String(frame.width),
          'X-Screen-Height': String(frame.height),
          'Access-Control-Expose-Headers': 'X-Screen-Width, X-Screen-Height',
          ...(res.__tunlinkCorsHeaders || {})
        });
        return res.end(frame.buffer);
      }

      if (req.method === 'POST' && pathname === '/api/remote/input') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await sendRemoteInput(body));
      }

      // Remote File Explorer on THIS machine (authenticated peers only)
      if (req.method === 'GET' && pathname === '/api/fs/list') {
        return sendJson(res, 200, listDirectory(url.searchParams.get('path') || '', {
          refreshDrives: url.searchParams.get('refresh') === '1'
        }));
      }
      if (req.method === 'GET' && pathname === '/api/fs/read') {
        try {
          return sendJson(res, 200, readExplorerTextFile(url.searchParams.get('path') || ''));
        } catch (err) {
          const status = /không tồn tại|not found|ENOENT/i.test(err?.message || '') ? 404 : 400;
          return sendJson(res, status, { ok: false, error: err?.message || 'Thiếu tham số hoặc không đọc được tệp yêu cầu.' });
        }
      }
      if (req.method === 'POST' && pathname === '/api/fs/write') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, writeExplorerTextFile(body.path, body.content));
      }
      if (req.method === 'POST' && pathname === '/api/fs/mkdir') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, createExplorerDir(body.parentPath, body.name));
      }
      if (req.method === 'POST' && pathname === '/api/fs/rename') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, renameExplorerEntry(body.oldPath, body.newName));
      }
      if (req.method === 'POST' && pathname === '/api/fs/delete') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, deleteExplorerEntry(body.path));
      }
      if (req.method === 'GET' && pathname === '/api/fs/download') {
        const f = resolveAbsoluteFile(url.searchParams.get('path') || '');
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': f.size,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(sanitizeFileName(f.name))}`,
          'X-File-Name': encodeURIComponent(sanitizeFileName(f.name)),
          'Access-Control-Expose-Headers': 'X-File-Name',
          ...(res.__tunlinkCorsHeaders || {})
        });
        return fs.createReadStream(f.fullPath).pipe(res);
      }
      if (req.method === 'POST' && pathname === '/api/fs/upload') {
        const targetDir = decodeURIComponent(String(req.headers['x-target-dir'] || ''));
        const fileName = decodeURIComponent(String(req.headers['x-file-name'] || 'file.bin'));
        return sendJson(res, 200, await saveStreamToDirectory(req, targetDir, fileName));
      }

      // Interactive Stateful Terminal on THIS machine
      if (req.method === 'POST' && pathname === '/api/terminal/exec') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await runTerminalCommand(body));
      }

      // Shared Notes, Work Log & Auto Clipboard Sync receiver
      if (req.method === 'POST' && pathname === '/api/bridge/note') {
        const body = await readJsonBody(req);
        bridge.receiveNote(body);
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && pathname === '/api/worklog/sync') {
        const body = await readJsonBody(req);
        worklog.receiveReport(body);
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && pathname === '/api/bridge/clipboard') {
        const body = await readJsonBody(req);
        const fromName = auth.peer?.nodeName || auth.peerNodeId || 'Peer';
        return sendJson(res, 200, await bridge.receiveClipboard(body.text, fromName));
      }

      // Trusted Peer Credentials Exchange (for 1-click Auto-Login RDP, RustDesk & CrossDesk!)
      if (req.method === 'GET' && pathname === '/api/integrations/peer-creds') {
        const [rd, cd] = await Promise.all([detectRustDesk(config), detectCrossDesk(config)]);
        return sendJson(res, 200, {
          rdp: config.rdpCredentials || { username: getOsUsername() || '', password: '', port: os.platform() === 'darwin' ? 5900 : 3389 },
          rustdesk: { id: config.rustdesk?.id || rd.id || '', password: config.rustdesk?.password || '' },
          crossdesk: {
            id: config.crossdesk?.id || cd.id || '',
            password: config.crossdesk?.password || '',
            directPort: Number(config.crossdesk?.directPort) || cd.directPort || 52888,
            webUrl: normalizeCrossDeskWebUrl(config.crossdesk?.webUrl || cd.webUrl)
          }
        });
      }

      if (req.method === 'POST' && pathname === '/api/integrations/peer-rdp-creds') {
        const body = await readJsonBody(req);
        const username = String(body.username || config.rdpCredentials?.username || getOsUsername() || '').trim();
        const password = typeof body.password === 'string' && body.password !== '' ? body.password : (config.rdpCredentials?.password || '');
        const port = Number(body.port) || config.rdpCredentials?.port || (os.platform() === 'darwin' ? 5900 : 3389);
        config.rdpCredentials = { username, password, port };
        saveConfig(config);
        return sendJson(res, 200, await applyLocalRdpCredentials({ username, password, port }));
      }

      if (req.method === 'GET' && pathname === '/api/update/host-manifest') {
        const manifest = getHostUpdateManifest(DATA_DIR);
        return sendJson(res, 200, {
          ...manifest,
          hostNodeId: config.nodeId,
          hostNodeName: config.nodeName,
          mobileApk: getMobileApkVersionMeta()
        });
      }

      if (req.method === 'GET' && pathname === '/api/update/host-bundle') {
        const bundlePath = getHostUpdateBundlePath(DATA_DIR);
        if (!bundlePath || !fs.existsSync(bundlePath)) {
          return sendJson(res, 404, { error: 'Host chưa tạo gói cache cập nhật.' });
        }
        const manifest = getHostUpdateManifest(DATA_DIR);
        const stat = fs.statSync(bundlePath);
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': stat.size,
          'X-TunLink-Bundle-Sha256': manifest.bundleSha256 || '',
          'X-TunLink-Commit': manifest.commitSha || '',
          'Cache-Control': 'no-store'
        });
        fs.createReadStream(bundlePath).pipe(res);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/remote/host-takeover') {
        const body = await readJsonBody(req, 128 * 1024 * 1024);
        const migrationId = String(body?.migrationId || `mig-${Date.now()}`).trim();
        const prevSnapshot = {
          publicUrl: config.publicUrl || '',
          tunnelMode: config.tunnelMode || 'manual',
          cfTunnelToken: config.cfTunnelToken || '',
          cfTunnelConfig: config.cfTunnelConfig || '',
          cfTunnelName: config.cfTunnelName || '',
          slotAuthority: Boolean(config.slotAuthority),
          trustedPeers: structuredClone(config.trustedPeers || {}),
          blockedPeers: structuredClone(config.blockedPeers || []),
          nodeSlots: structuredClone(config.nodeSlots || {})
        };
        const restoreTargetSnapshot = (backupPath) => {
          if (backupPath && fs.existsSync(backupPath)) {
            try { restoreDataBackupFile(backupPath, DATA_DIR); } catch {}
          }
          config.publicUrl = prevSnapshot.publicUrl;
          config.tunnelMode = prevSnapshot.tunnelMode;
          config.cfTunnelToken = prevSnapshot.cfTunnelToken;
          config.cfTunnelConfig = prevSnapshot.cfTunnelConfig;
          config.cfTunnelName = prevSnapshot.cfTunnelName;
          config.slotAuthority = prevSnapshot.slotAuthority;
          config.trustedPeers = prevSnapshot.trustedPeers;
          config.blockedPeers = prevSnapshot.blockedPeers;
          config.nodeSlots = prevSnapshot.nodeSlots;
          saveConfig(config);
        };

        let targetBackup = null;
        try {
          targetBackup = createDataBackupFile(DATA_DIR, `pre-takeover-${migrationId}`);
        } catch {}

        let nextPublicUrl = '';
        if (typeof body.publicUrl === 'string' && body.publicUrl.trim()) {
          try {
            nextPublicUrl = normalizeEndpointUrl(body.publicUrl.trim());
          } catch {
            return sendJson(res, 400, { ok: false, error: 'Domain công khai (publicUrl) không hợp lệ.' });
          }
        }

        const prevHostId = String(body.previousHostNodeId || auth.peerNodeId || '').trim();
        let dataUnpacked = { fileCount: 0, sha256: '' };
        if (typeof body.dataArchiveBase64 === 'string' && body.dataArchiveBase64.length > 0) {
          try {
            const archiveBuf = Buffer.from(body.dataArchiveBase64, 'base64');
            const unpacked = verifyAndUnpackDataArchive(archiveBuf, DATA_DIR, {
              expectedSha256: String(body.dataArchiveSha256 || '')
            });
            mergeMigratedHostConfig(config, unpacked.hostConfig, { prevHostNodeId: prevHostId });
            dataUnpacked = { fileCount: unpacked.fileCount, sha256: unpacked.sha256 };
          } catch (err) {
            restoreTargetSnapshot(targetBackup?.backupPath);
            return sendJson(res, 502, {
              ok: false,
              rolledBackTarget: true,
              stage: 'unpack',
              error: `Giải nén gói data từ Host thất bại: ${err.message}`
            });
          }
        }

        const mode = String(body.tunnelMode || 'manual').trim().toLowerCase();
        let tunnelRegistered = false;
        if (mode === 'named') {
          const tok = String(body.cfTunnelToken || '').trim();
          if (!tok) {
            restoreTargetSnapshot(targetBackup?.backupPath);
            return sendJson(res, 400, { ok: false, error: 'Thiếu Cloudflare Tunnel Token để khởi chạy trên máy đích.' });
          }
          await tunnel.stopExternalCloudflared({ matchToken: tok }).catch(() => {});
          if (nextPublicUrl) config.publicUrl = nextPublicUrl;
          config.tunnelMode = 'named';
          config.cfTunnelToken = tok;
          const st = await tunnel.startNamedTunnel(tok, { waitForRegisteredMs: 18000 });
          tunnelRegistered = Boolean(st.registered);
          if (st.status !== 'running' || !st.registered) {
            tunnel.stop();
            restoreTargetSnapshot(targetBackup?.backupPath);
            return sendJson(res, 502, {
              ok: false,
              rolledBackTarget: true,
              stage: 'cloudflare',
              error: st.lastError || 'Cloudflare Named Tunnel chưa đăng ký kết nối trên máy đích — đã tự hoàn tác.'
            });
          }
        } else if (mode === 'config') {
          let installed;
          try {
            installed = installCloudflaredBundle({
              tunnelName: body.cfTunnelName,
              configYml: body.cfTunnelConfigYml,
              credentialsJson: body.cfCredentialsJson,
              credentialsFilename: body.cfCredentialsFilename,
              httpPort: config.httpPort
            });
          } catch (err) {
            restoreTargetSnapshot(targetBackup?.backupPath);
            return sendJson(res, 400, { ok: false, rolledBackTarget: true, error: err.message });
          }
          await tunnel.stopExternalCloudflared({ matchConfigName: 'tunlink-host-config.yml' }).catch(() => {});
          if (nextPublicUrl) config.publicUrl = nextPublicUrl;
          config.tunnelMode = 'config';
          config.cfTunnelConfig = installed.configPath;
          config.cfTunnelName = installed.tunnelName;
          const st = await tunnel.startConfigTunnel({ configPath: installed.configPath, tunnelName: installed.tunnelName, waitForRegisteredMs: 18000 });
          tunnelRegistered = Boolean(st.registered);
          if (st.status !== 'running' || !st.registered) {
            tunnel.stop();
            restoreTargetSnapshot(targetBackup?.backupPath);
            return sendJson(res, 502, {
              ok: false,
              rolledBackTarget: true,
              stage: 'cloudflare',
              error: st.lastError || 'Cloudflare Config Tunnel chưa đăng ký kết nối trên máy đích — đã tự hoàn tác.'
            });
          }
        } else {
          if (nextPublicUrl) config.publicUrl = nextPublicUrl;
          config.tunnelMode = 'manual';
        }

        const ownId = ownSwarmId(config);
        config.slotAuthority = true;
        ensureSwarmState(config);
        setActiveSwarm(config, ownId);
        config.nodeSlots = { '1': config.nodeId };
        if (prevHostId && config.trustedPeers?.[prevHostId]) {
          tagPeerSwarm(config, prevHostId, ownId);
          config.nodeSlots['2'] = prevHostId;
          if (config.publicUrl && config.trustedPeers[prevHostId].remoteUrl === config.publicUrl) {
            config.trustedPeers[prevHostId].remoteUrl = '';
          }
        }
        config.nodeSlotsUpdatedAt = Date.now();
        syncNodeSlots(config, saveConfig);
        saveConfig(config);

        pendingHostTakeoverRollback = {
          migrationId,
          backupPath: targetBackup?.backupPath || '',
          prevSnapshot,
          tunnelMode: mode,
          cfTunnelToken: body.cfTunnelToken || '',
          createdAt: Date.now()
        };

        discovery.broadcastOnce();
        setTimeout(() => discovery.syncAll(), 300);

        return sendJson(res, 200, {
          ok: true,
          migrationId,
          hostNodeId: config.nodeId,
          hostNodeName: config.nodeName,
          publicUrl: config.publicUrl || '',
          registered: tunnelRegistered,
          dataUnpacked,
          tunnelState: tunnel.getState()
        });
      }

      if (req.method === 'POST' && pathname === '/api/remote/host-takeover-rollback') {
        const body = await readJsonBody(req).catch(() => ({}));
        const pending = pendingHostTakeoverRollback;
        tunnel.stop();
        if (pending?.tunnelMode === 'named' && pending.cfTunnelToken) {
          await tunnel.stopExternalCloudflared({ matchToken: pending.cfTunnelToken }).catch(() => {});
        } else if (pending?.tunnelMode === 'config') {
          await tunnel.stopExternalCloudflared({ matchConfigName: 'tunlink-host-config.yml' }).catch(() => {});
        }
        if (pending) {
          if (pending.backupPath && fs.existsSync(pending.backupPath)) {
            try { restoreDataBackupFile(pending.backupPath, DATA_DIR); } catch {}
          }
          const p = pending.prevSnapshot;
          config.publicUrl = p.publicUrl;
          config.tunnelMode = p.tunnelMode;
          config.cfTunnelToken = p.cfTunnelToken;
          config.cfTunnelConfig = p.cfTunnelConfig;
          config.cfTunnelName = p.cfTunnelName;
          config.slotAuthority = p.slotAuthority;
          config.trustedPeers = p.trustedPeers;
          config.blockedPeers = p.blockedPeers;
          config.nodeSlots = p.nodeSlots;
          saveConfig(config);
          pendingHostTakeoverRollback = null;
        }
        return sendJson(res, 200, { ok: true, rolledBack: true, migrationId: body?.migrationId || '' });
      }

      if (req.method === 'POST' && pathname === '/api/remote/host-takeover-commit') {
        const body = await readJsonBody(req).catch(() => ({}));
        pendingHostTakeoverRollback = null;
        updater.stageLocalCache().catch(() => {});
        return sendJson(res, 200, { ok: true, committed: true, migrationId: body?.migrationId || '' });
      }

      if (req.method === 'POST' && pathname === '/api/remote/host-handover') {
        const body = await readJsonBody(req);
        const targetNodeId = String(body?.targetNodeId || auth.peerNodeId || '').trim();
        if (!targetNodeId) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu targetNodeId của máy nhận Host.' });
        }
        const out = await executeHostTransferOut({
          targetNodeId,
          publicUrl: body?.publicUrl,
          cfTunnelToken: body?.cfTunnelToken
        });
        return sendJson(res, out.status, out.body);
      }

      // === PEER-AUTHENTICATED AI MODEL CONTROL & SWARM WORKER/HOST ENDPOINTS ===
      if (req.method === 'POST' && pathname === '/api/peer-ai/ext-api/lookup-key-hash') {
        const body = await readJsonBody(req).catch(() => ({}));
        const keyHash = String(body?.keyHash || '').trim().toLowerCase();
        const foundKey = keyHash ? externalApi.findKeyByHash(keyHash) : null;
        return sendJson(res, 200, {
          ok: true,
          found: Boolean(foundKey),
          ownerNodeId: config.nodeId,
          ownerNodeName: config.nodeName,
          key: foundKey ? externalApi.sanitizeKeyForUi(foundKey) : null
        });
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/switch-model') {
        const body = await readJsonBody(req);
        const out = await switchOllamaModel(config.ollamaUrl, {
          model: body.model,
          preload: body.preload !== false,
          unloadOthers: body.unloadOthers !== false,
          numCtx: Number(body.numCtx ?? config.ollamaNumCtx) || 0,
          keepAlive: body.keepAlive ?? config.localAiConfig?.ollama?.keepAlive ?? ''
        });
        config.activeModel = body.model;
        if (body.persistDefault !== false) {
          config.defaultModel = body.model;
        }
        saveConfig(config);
        invalidateSystemProfileCache();
        activityMatrix.clearNodeRecentActivity(config.nodeId);
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, 200, out);
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/unload-model') {
        const body = await readJsonBody(req);
        const out = await unloadOllamaModel(config.ollamaUrl, body.model);
        invalidateSystemProfileCache();
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, 200, out);
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/emergency-stop') {
        const out = await runLocalEmergencyStopAndClean();
        return sendJson(res, 200, out);
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/pull-model') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, startPullOllamaModel(config.ollamaUrl, body.model));
      }

      if (req.method === 'GET' && pathname === '/api/peer-ai/pull-status') {
        const reqModel = String(url.searchParams.get('model') || '').trim();
        return sendJson(res, 200, {
          ok: true,
          progress: reqModel ? getPullProgressByModel(reqModel) : null,
          all: getPullProgress()
        });
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/pull-cancel') {
        const body = await readJsonBody(req).catch(() => ({}));
        return sendJson(res, 200, cancelPullOllamaModel(body?.model || ''));
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/engine-chat') {
        const body = await readJsonBody(req, 32 * 1024 * 1024).catch(() => ({}));
        const engine = String(body.engine || '').trim().toLowerCase();
        const model = String(body.model || 'auto').trim() || 'auto';
        const messages = Array.isArray(body.messages) && body.messages.length > 0
          ? body.messages
          : [{ role: 'user', content: String(body.prompt || '') }];
        let base = '';
        if (engine === 'magnitude') base = `${String(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL).replace(/\/+$/, '')}/inference/v1`;
        else if (engine === 'basalt') base = `${String(config.basaltUrl || DEFAULT_BASALT_URL).replace(/\/+$/, '')}/v1`;
        else if (engine === 'strata') base = `${String(config.strataUrl || 'http://127.0.0.1:11435').replace(/\/+$/, '')}/v1`;
        else return sendJson(res, 400, { ok: false, error: 'Động cơ không hợp lệ (strata, basalt hoặc magnitude).' });
        const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
        const headers = { 'Content-Type': 'application/json' };
        if (engine === 'strata') {
          const key = await getStrataLocalApiKey().catch(() => '');
          if (key) headers.Authorization = `Bearer ${key}`;
        }
        // Nạp model lần đầu (nhất là model 20-35B phải tràn sang CPU) có thể mất
        // vài phút. Mức 90s cố định làm request Magnitude/Basalt đầu tiên báo
        // "fetch failed" dù engine vẫn khoẻ. Cho hạn mức rộng hơn và báo lỗi rõ.
        const engineTimeoutMs = engine === 'magnitude' ? 600000 : 300000;
        const originNodeId = String(req.headers['x-tunlink-node'] || req.headers['x-tunlink-origin-node'] || '').trim() || '__external_client__';
        const originNodeName = config.trustedPeers?.[originNodeId]?.nodeName || (originNodeId === '__external_client__' ? 'Swarm Gateway' : originNodeId);
        const flowId = matrix.beginFlow({
          fromNodeId: originNodeId,
          fromNodeName: originNodeName,
          toNodeId: config.nodeId,
          toNodeName: config.nodeName,
          actionType: 'local-llm',
          actionLabel: `Chạy ${engine} AI`,
          engine,
          model,
          detail: `${messages.length} msgs`
        });
        try {
          const upstream = await fetch(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({ model, temperature: 0.2, messages }),
            signal: AbortSignal.timeout(engineTimeoutMs)
          });
          const rawText = await upstream.text();
          if (!upstream.ok) {
            matrix.endFlow(flowId, { status: 'error', detail: `HTTP ${upstream.status}` });
            return sendJson(res, upstream.status, { ok: false, error: `HTTP ${upstream.status}: ${rawText.slice(0, 220)}` });
          }
          let data = {};
          try { data = JSON.parse(rawText); } catch {}
          const reply = String(data.choices?.[0]?.message?.content || data.message?.content || '').trim();
          matrix.endFlow(flowId, { status: 'done', model: data.model || model });
          return sendJson(res, 200, { ok: true, engine, model: data.model || model, reply });
        } catch (err) {
          matrix.endFlow(flowId, { status: 'error', detail: err.message });
          const timedOut = err && (err.name === 'TimeoutError' || /aborted due to timeout/i.test(String(err.message)));
          if (timedOut) {
            return sendJson(res, 504, {
              ok: false,
              engine,
              model,
              timeoutMs: engineTimeoutMs,
              error: `${engine} chưa trả lời trong ${Math.round(engineTimeoutMs / 1000)}s (model có thể đang nạp lần đầu).`
            });
          }
          return sendJson(res, 502, { ok: false, error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/toggle-engine') {
        const body = await readJsonBody(req).catch(() => ({}));
        const engine = String(body.engine || '').trim().toLowerCase();
        const enabled = body.enabled !== false && body.enabled !== 0 && body.enabled !== 'false' && body.enabled !== '0';
        if (!LOCAL_ENGINE_IDS.includes(engine)) {
          return sendJson(res, 400, { ok: false, error: 'Động cơ không hợp lệ (chọn ollama, strata, basalt hoặc magnitude).' });
        }
        try {
          const out = await applyLocalEngineToggle({ engine, enabled, sudoPassword: String(body.sudoPassword || '') });
          maybeSaveValidSudoPassword(body);
          return sendJson(res, 200, out);
        } catch (err) {
          if (err?.needsSudoPassword) {
            return sendJson(res, 200, { ok: false, needsSudoPassword: true, error: err.message, localEngines: normalizeLocalEngineToggles(config.localEngines) });
          }
          return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
        }
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/start-ollama') {
        const body = await readJsonBody(req).catch(() => ({}));
        const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
        const rt = await switchLocalAiRuntime({
          engine: 'ollama',
          ollamaUrl: config.ollamaUrl,
          strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
          basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
          magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
          strataConfig: config.localAiConfig?.strata || null,
          ollamaConfig: config.localAiConfig?.ollama || null,
          basaltConfig: config.localAiConfig?.basalt || null,
          magnitudeConfig: config.localAiConfig?.magnitude || null,
          gpuCount,
          sudoPassword: String(body.sudoPassword || '')
        }).catch((err) => ({ ok: false, error: err.message }));
        if (rt?.ok) {
          config.preferredLocalEngine = 'ollama';
          saveConfig(config);
          maybeSaveValidSudoPassword(body);
        }
        const out = rt?.ok
          ? { ok: true, message: rt.actions?.join(' • ') || 'Đã bật Ollama (:11434)!', ollama: rt.ollama, strata: rt.strata, basalt: rt.basalt, magnitude: rt.magnitude }
          : { ok: false, error: rt?.error || 'Không khởi động được Ollama (:11434).' };
        invalidateSystemProfileCache();
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, out.ok ? 200 : 400, out);
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/set-role') {
        const body = await readJsonBody(req);
        config.aiRole = String(body.aiRole || 'auto').trim();
        saveConfig(config);
        invalidateSystemProfileCache();
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, 200, { ok: true, aiRole: config.aiRole });
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/start-strata') {
        const body = await readJsonBody(req).catch(() => ({}));
        touchStrataActivity();
        const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
        const strataCfg = config.localAiConfig?.strata || null;
        const rt = await switchLocalAiRuntime({
          engine: 'strata',
          ollamaUrl: config.ollamaUrl,
          strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
          basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
          magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
          strataConfig: strataCfg,
          ollamaConfig: config.localAiConfig?.ollama || null,
          basaltConfig: config.localAiConfig?.basalt || null,
          magnitudeConfig: config.localAiConfig?.magnitude || null,
          gpuCount,
          sudoPassword: String(body.sudoPassword || '')
        }).catch((err) => ({ ok: false, needsSudoPassword: Boolean(err?.needsSudoPassword), error: err.message }));
        let out;
        if (rt?.ok) {
          config.preferredLocalEngine = 'strata';
          saveConfig(config);
          maybeSaveValidSudoPassword(body);
          out = {
            ok: true,
            starting: Boolean(rt.strata?.starting && !rt.strata?.available),
            message: rt.actions?.join(' • ') || 'Đã bật Strata AI (:11435)!',
            strata: rt.strata,
            ollama: rt.ollama,
            basalt: rt.basalt,
            magnitude: rt.magnitude
          };
        } else {
          out = { ok: false, needsSudoPassword: Boolean(rt?.needsSudoPassword), error: rt?.error || 'Không khởi động được Strata AI.' };
        }
        invalidateSystemProfileCache();
        if (out.strata?.available) {
          await syncLocalStrataInPool(out.strata);
        }
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/stop-strata') {
        const stOut = await stopLocalStrata(config.strataUrl || 'http://127.0.0.1:11435', { disableAutostart: true });
        await syncLocalStrataInPool(null, { enabled: false }).catch(() => {});
        if (config.preferredLocalEngine === 'strata') {
          const ol = await getOllamaDetails(config.ollamaUrl).catch(() => ({ available: false }));
          config.preferredLocalEngine = ol?.available ? 'ollama' : 'none';
          saveConfig(config);
        }
        invalidateSystemProfileCache();
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, stOut.ok ? 200 : 400, {
          ...stOut,
          preferredLocalEngine: config.preferredLocalEngine
        });
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/start-basalt') {
        const body = await readJsonBody(req).catch(() => ({}));
        const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
        const basaltCfg = config.localAiConfig?.basalt || null;
        const rt = await switchLocalAiRuntime({
          engine: 'basalt',
          ollamaUrl: config.ollamaUrl,
          strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
          basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
          magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
          strataConfig: config.localAiConfig?.strata || null,
          ollamaConfig: config.localAiConfig?.ollama || null,
          basaltConfig: basaltCfg,
          magnitudeConfig: config.localAiConfig?.magnitude || null,
          gpuCount,
          sudoPassword: String(body.sudoPassword || '')
        }).catch((err) => ({ ok: false, needsSudoPassword: Boolean(err?.needsSudoPassword), error: err.message }));
        let out;
        if (rt?.ok) {
          config.preferredLocalEngine = 'basalt';
          saveConfig(config);
          maybeSaveValidSudoPassword(body);
          out = {
            ok: true,
            starting: Boolean(rt.basalt?.starting && !rt.basalt?.available),
            message: rt.actions?.join(' • ') || 'Đã bật Basalt AI (:11436)!',
            basalt: rt.basalt,
            strata: rt.strata,
            ollama: rt.ollama,
            magnitude: rt.magnitude
          };
        } else {
          out = { ok: false, needsSudoPassword: Boolean(rt?.needsSudoPassword), error: rt?.error || 'Không khởi động được Basalt AI.' };
        }
        invalidateSystemProfileCache();
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/stop-basalt') {
        const baOut = await stopLocalBasalt(config.basaltUrl || DEFAULT_BASALT_URL, { disableAutostart: true });
        if (config.preferredLocalEngine === 'basalt') {
          const ol = await getOllamaDetails(config.ollamaUrl).catch(() => ({ available: false }));
          config.preferredLocalEngine = ol?.available ? 'ollama' : 'none';
          saveConfig(config);
        }
        invalidateSystemProfileCache();
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, baOut.ok ? 200 : 400, {
          ...baOut,
          preferredLocalEngine: config.preferredLocalEngine
        });
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/start-magnitude') {
        const body = await readJsonBody(req).catch(() => ({}));
        const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
        const magCfg = config.localAiConfig?.magnitude || null;
        const rt = await switchLocalAiRuntime({
          engine: 'magnitude',
          ollamaUrl: config.ollamaUrl,
          strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
          basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
          magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
          strataConfig: config.localAiConfig?.strata || null,
          ollamaConfig: config.localAiConfig?.ollama || null,
          basaltConfig: config.localAiConfig?.basalt || null,
          magnitudeConfig: magCfg,
          gpuCount,
          sudoPassword: String(body.sudoPassword || '')
        }).catch((err) => ({ ok: false, needsSudoPassword: Boolean(err?.needsSudoPassword), error: err.message }));
        let out;
        if (rt?.ok) {
          config.preferredLocalEngine = 'magnitude';
          saveConfig(config);
          maybeSaveValidSudoPassword(body);
          out = {
            ok: true,
            starting: Boolean(rt.magnitude?.starting && !rt.magnitude?.available),
            message: rt.actions?.join(' • ') || 'Đã bật Magnitude AI (:10100)!',
            magnitude: rt.magnitude,
            basalt: rt.basalt,
            strata: rt.strata,
            ollama: rt.ollama
          };
        } else {
          out = { ok: false, needsSudoPassword: Boolean(rt?.needsSudoPassword), error: rt?.error || 'Không khởi động được Magnitude AI.' };
        }
        invalidateSystemProfileCache();
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, out.ok || out.needsSudoPassword ? 200 : 400, out);
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/stop-magnitude') {
        const mgOut = await stopLocalMagnitude(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL, { disableAutostart: true });
        if (config.preferredLocalEngine === 'magnitude') {
          const ol = await getOllamaDetails(config.ollamaUrl).catch(() => ({ available: false }));
          config.preferredLocalEngine = ol?.available ? 'ollama' : 'none';
          saveConfig(config);
        }
        invalidateSystemProfileCache();
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, mgOut.ok ? 200 : 400, {
          ...mgOut,
          preferredLocalEngine: config.preferredLocalEngine
        });
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/set-strata-idle') {
        const body = await readJsonBody(req).catch(() => ({}));
        const idleMinutes = Math.max(0, Math.min(240, Math.round(Number(body.idleMinutes) || 0)));
        config.strataIdleAutoStopMin = idleMinutes;
        saveConfig(config);
        touchStrataActivity();
        invalidateSystemProfileCache();
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, 200, { ok: true, strataIdleAutoStopMin: idleMinutes });
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/set-local-engine') {
        const body = await readJsonBody(req).catch(() => ({}));
        const engine = String(body.engine || 'auto').trim().toLowerCase();
        if (engine === 'strata') touchStrataActivity();
        if (!['auto', 'ollama', 'strata', 'basalt', 'magnitude', 'none'].includes(engine)) {
          return sendJson(res, 400, { error: 'Động cơ không hợp lệ.' });
        }
        let rt = null;
        if (body.manageRuntime !== false) {
          try {
            const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
            rt = await switchLocalAiRuntime({
              engine,
              ollamaUrl: config.ollamaUrl,
              strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
              basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
              magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
              strataConfig: config.localAiConfig?.strata || null,
              ollamaConfig: config.localAiConfig?.ollama || null,
              basaltConfig: config.localAiConfig?.basalt || null,
              magnitudeConfig: config.localAiConfig?.magnitude || null,
              gpuCount,
              sudoPassword: String(body.sudoPassword || '')
            });
            maybeSaveValidSudoPassword(body);
            if (rt?.strata?.available && !['ollama', 'basalt', 'magnitude', 'none'].includes(engine)) {
              await syncLocalStrataInPool(rt.strata, { enabled: true });
            } else if (['ollama', 'basalt', 'magnitude', 'none'].includes(engine)) {
              await syncLocalStrataInPool(null, { enabled: false });
            }
          } catch (rtErr) {
            if (rtErr?.needsSudoPassword) {
              return sendJson(res, 200, { ok: false, needsSudoPassword: true, error: rtErr.message });
            }
            return sendJson(res, 400, { ok: false, error: rtErr.message });
          }
        }
        config.preferredLocalEngine = engine;
        saveConfig(config);
        invalidateSystemProfileCache();
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, 200, {
          ok: true,
          preferredLocalEngine: config.preferredLocalEngine,
          runtimeActions: rt?.actions || [],
          ...(rt?.ollama ? { ollama: rt.ollama } : {}),
          ...(rt?.strata ? { strata: rt.strata } : {}),
          ...(rt?.basalt ? { basalt: rt.basalt } : {}),
          ...(rt?.magnitude ? { magnitude: rt.magnitude } : {})
        });
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/local-ai-config') {
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          if (body.ollamaNumCtx !== undefined) {
            const rawCtx = Number(body.ollamaNumCtx);
            if (!Number.isFinite(rawCtx) || rawCtx < 0 || rawCtx > 1048576 || (rawCtx > 0 && rawCtx < 1024)) {
              return sendJson(res, 400, { error: 'Giá trị num_ctx phải là 0 (Auto) hoặc từ 1024 đến 1048576 (1M).' });
            }
            config.ollamaNumCtx = Math.round(rawCtx);
          }
          if (body.chatContextMessages !== undefined) {
            const rawTurns = Number(body.chatContextMessages);
            if (!Number.isFinite(rawTurns) || rawTurns < 2 || rawTurns > 60) {
              return sendJson(res, 400, { error: 'Số tin nhắn nhớ ngữ cảnh phải từ 2 đến 60.' });
            }
            config.chatContextMessages = Math.round(rawTurns);
          }
          if (body.autoModelSwitch !== undefined) {
            config.autoModelSwitch = Boolean(body.autoModelSwitch);
          }
          if (body.strataIdleAutoStopMin !== undefined) {
            config.strataIdleAutoStopMin = Math.max(0, Math.min(240, Math.round(Number(body.strataIdleAutoStopMin) || 0)));
            touchStrataActivity();
          }
          if (body.ollama || body.strata || body.basalt || body.magnitude) {
            config.localAiConfig = sanitizeLocalAiConfig(
              {
                ollama: body.ollama ?? config.localAiConfig?.ollama,
                strata: body.strata ?? config.localAiConfig?.strata,
                basalt: body.basalt ?? config.localAiConfig?.basalt,
                magnitude: body.magnitude ?? config.localAiConfig?.magnitude
              },
              config.localAiConfig
            );
            const nextPort = config.localAiConfig?.strata?.port || 11435;
            config.strataUrl = `http://127.0.0.1:${nextPort}`;
            const nextBasaltPort = config.localAiConfig?.basalt?.port || 11436;
            config.basaltUrl = `http://127.0.0.1:${nextBasaltPort}`;
            const nextMagPort = config.localAiConfig?.magnitude?.port || 10100;
            config.magnitudeUrl = `http://127.0.0.1:${nextMagPort}`;
          }
          saveConfig(config);

          const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
          let systemEnvResult = null;
          let reloadResult = null;
          let strataResult = null;
          let basaltResult = null;
          let magnitudeResult = null;

          if (body.section === 'ollama' || body.ollama) {
            if (body.applySystemEnv) {
              systemEnvResult = await applyOllamaRuntimeEnvToSystem({
                ollamaConfig: config.localAiConfig?.ollama || {},
                restartService: Boolean(body.restartOllama)
              }).catch((e) => ({ ok: false, error: e.message }));
            }
            if (body.reloadModel && config.activeModel) {
              reloadResult = await switchOllamaModel(config.ollamaUrl, {
                model: config.activeModel,
                preload: true,
                unloadOthers: false,
                numCtx: Number(config.ollamaNumCtx) || 0,
                keepAlive: config.localAiConfig?.ollama?.keepAlive || ''
              }).catch((e) => ({ ok: false, error: e.message }));
            }
          }

          if (body.section === 'strata' || body.strata) {
            const stDetails = await getStrataDetails(config.strataUrl || 'http://127.0.0.1:11435').catch(() => ({ installed: false }));
            if (process.platform === 'linux' && stDetails?.installed) {
              const stCfg = config.localAiConfig?.strata || {};
              await updateLinuxStrataServiceUnit({
                port: stCfg.port || 11435,
                access: stCfg.access || 'lan',
                gpuIds: stCfg.gpuIds || '',
                gpuCount,
                extraArgs: stCfg.extraArgs || ''
              }).catch(() => {});
            }
            if (body.restartStrata) {
              await stopLocalStrata(config.strataUrl || 'http://127.0.0.1:11435', {
                disableAutostart: config.preferredLocalEngine !== 'strata'
              }).catch(() => {});
              const rt = await switchLocalAiRuntime({
                engine: 'strata',
                ollamaUrl: config.ollamaUrl,
                strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
                basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
                strataConfig: config.localAiConfig?.strata || null,
                ollamaConfig: config.localAiConfig?.ollama || null,
                basaltConfig: config.localAiConfig?.basalt || null,
                gpuCount
              }).catch((e) => ({ ok: false, error: e.message }));
              if (rt?.ok) {
                config.preferredLocalEngine = 'strata';
                saveConfig(config);
                if (rt.strata?.available) await syncLocalStrataInPool(rt.strata);
              }
              strataResult = rt;
            }
          }

          if (body.section === 'basalt' || body.basalt) {
            const baDetails = await getBasaltDetails(config.basaltUrl || DEFAULT_BASALT_URL).catch(() => ({ installed: false }));
            if (process.platform === 'linux' && baDetails?.installed) {
              const baCfg = config.localAiConfig?.basalt || {};
              await updateLinuxBasaltServiceUnit({
                port: baCfg.port || 11436,
                access: baCfg.access || 'lan',
                gpuIds: baCfg.gpuIds || '',
                kvCache: baCfg.kvCache || 'bf16',
                extraArgs: baCfg.extraArgs || ''
              }).catch(() => {});
            }
            if (body.restartBasalt) {
              await stopLocalBasalt(config.basaltUrl || DEFAULT_BASALT_URL, {
                disableAutostart: config.preferredLocalEngine !== 'basalt'
              }).catch(() => {});
              const rt = await switchLocalAiRuntime({
                engine: 'basalt',
                ollamaUrl: config.ollamaUrl,
                strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
                basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
                strataConfig: config.localAiConfig?.strata || null,
                ollamaConfig: config.localAiConfig?.ollama || null,
                basaltConfig: config.localAiConfig?.basalt || null,
                gpuCount
              }).catch((e) => ({ ok: false, error: e.message }));
              if (rt?.ok) {
                config.preferredLocalEngine = 'basalt';
                saveConfig(config);
              }
              basaltResult = rt;
            }
          }

          if (body.section === 'magnitude' || body.magnitude) {
            const mgDetails = await getMagnitudeDetails(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL).catch(() => ({ installed: false }));
            if (process.platform === 'linux' && mgDetails?.installed) {
              const mgCfg = config.localAiConfig?.magnitude || {};
              await updateLinuxMagnitudeServiceUnit({
                port: mgCfg.port || 10100,
                extraArgs: mgCfg.extraArgs || ''
              }).catch(() => {});
            }
            if (body.restartMagnitude) {
              await stopLocalMagnitude(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL, {
                disableAutostart: config.preferredLocalEngine !== 'magnitude'
              }).catch(() => {});
              const rt = await switchLocalAiRuntime({
                engine: 'magnitude',
                ollamaUrl: config.ollamaUrl,
                strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
                basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
                magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
                strataConfig: config.localAiConfig?.strata || null,
                ollamaConfig: config.localAiConfig?.ollama || null,
                basaltConfig: config.localAiConfig?.basalt || null,
                magnitudeConfig: config.localAiConfig?.magnitude || null,
                gpuCount
              }).catch((e) => ({ ok: false, error: e.message }));
              if (rt?.ok) {
                config.preferredLocalEngine = 'magnitude';
                saveConfig(config);
              }
              magnitudeResult = rt;
            }
          }

          invalidateSystemProfileCache();
          desktopTunnelClient.pushProfilesNow().catch(() => {});
          return sendJson(res, 200, {
            ok: true,
            preferredLocalEngine: config.preferredLocalEngine,
            strataIdleAutoStopMin: getStrataIdleAutoStopMin(),
            localAiConfig: {
              ollama: getEffectiveOllamaRuntimeSettings(config),
              strata: {
                ...(config.localAiConfig?.strata || {}),
                idleAutoStopMin: Number(config.strataIdleAutoStopMin || 0)
              },
              basalt: {
                ...(config.localAiConfig?.basalt || {})
              },
              magnitude: {
                ...(config.localAiConfig?.magnitude || {})
              }
            },
            systemEnvResult,
            reloadResult,
            strataResult,
            basaltResult,
            magnitudeResult
          });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }

      // Remote Project CRUD on THIS machine (authenticated peers only)
      if (req.method === 'POST' && pathname === '/api/peer-ai/projects/save') {
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        const projPath = String(body.path || '').trim();
        if (!name || !projPath) return sendJson(res, 400, { error: 'Thiếu name hoặc path dự án.' });
        const absPath = path.resolve(projPath);
        if (!fs.existsSync(absPath)) {
          if (body.createIfMissing) fs.mkdirSync(absPath, { recursive: true });
          else return sendJson(res, 400, { error: `Thư mục không tồn tại trên máy ${config.nodeName}: ${absPath}` });
        }
        if (!fs.statSync(absPath).isDirectory()) {
          return sendJson(res, 400, { error: `Đường dẫn không phải thư mục: ${absPath}` });
        }
        const id = body.id || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `proj-${Date.now()}`;
        const item = { id, name, path: absPath, description: String(body.description || '').trim() };
        if (!Array.isArray(config.projects)) config.projects = [];
        const existingIdx = config.projects.findIndex((p) => p.id === id);
        if (existingIdx >= 0) config.projects[existingIdx] = item;
        else config.projects.push(item);
        saveConfig(config);
        return sendJson(res, 200, { ok: true, project: item, projects: config.projects });
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/projects/delete') {
        const body = await readJsonBody(req);
        const projectId = String(body.projectId || '').trim();
        config.projects = (config.projects || []).filter((p) => p.id !== projectId);
        saveConfig(config);
        return sendJson(res, 200, { ok: true, projects: config.projects });
      }

      // Peer-Authenticated Live Model Catalog Probe & Sync RPCs (Hub <-> Ubuntu/Windows Workers)
      if (req.method === 'POST' && pathname === '/api/peer-ai/model-catalog/refresh') {
        const localRes = await modelCatalog.probeLocalMachine();
        return sendJson(res, 200, localRes);
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/model-catalog/sync') {
        const body = await readJsonBody(req);
        const merged = modelCatalog.mergeRemoteEntries(body.entries || []);
        return sendJson(res, 200, { ok: true, merged });
      }

      // Non-secret Worker Lease Sync RPC (Hub -> Remote Worker: dedicated CLI, active Gmail identity, API affinity, CLI model pools)
      if (req.method === 'POST' && pathname === '/api/peer-ai/worker-lease/apply') {
        const body = await readJsonBody(req);
        const applied = aiPool.applyRemoteWorkerLease({
          ...body,
          nodeId: body.nodeId || config.nodeId,
          nodeName: body.nodeName || config.nodeName
        });
        return sendJson(res, 200, { ok: true, lease: applied });
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/accounts/sync') {
        const body = await readJsonBody(req);
        const peerRec = config.trustedPeers?.[auth.peerNodeId];
        const candidateToken = getPeerSyncSecret(peerRec) || config.pairPassword || '';
        const imported = aiPool.importSwarmAccountsSyncPayload(candidateToken, body);
        return sendJson(res, 200, imported);
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/providers/sync') {
        const body = await readJsonBody(req);
        const peerRec = config.trustedPeers?.[auth.peerNodeId];
        const candidateToken = getPeerSyncSecret(peerRec) || config.pairPassword || '';
        const imported = aiPool.importSwarmProvidersSyncPayload(candidateToken, body, {
          fallbackSourceNodeId: auth.peerNodeId || '',
          fallbackSourceNodeName: peerRec?.nodeName || auth.peerNodeId || ''
        });
        return sendJson(res, 200, imported);
      }

      if (req.method === 'GET' && pathname === '/api/peer-ai/providers/pull') {
        const peerRec = config.trustedPeers?.[auth.peerNodeId];
        const candidateToken = getPeerSyncSecret(peerRec) || config.pairPassword || '';
        const payload = aiPool.exportSwarmProvidersSyncPayload(candidateToken, {
          defaultSourceNodeId: config.nodeId,
          defaultSourceNodeName: config.nodeName
        });
        return sendJson(res, 200, { ok: true, nodeId: config.nodeId, nodeName: config.nodeName, ...payload });
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/login-assist') {
        const body = await readJsonBody(req).catch(() => ({}));
        const acc = aiPool.getAccountCredentialsForTrustedUse(body.accountId || body.email || '');
        if (!acc) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy tài khoản đồng bộ trên máy này.' });
        const out = aiPool.autoSetupCliAccount(acc.id, { targetEngine: body.targetEngine || '' });
        return sendJson(res, 200, out);
      }

      // Swarm Peer NAS Sync Receiver (Hub -> Remote Worker: WebDAV NAS config encrypted with peer token)
      if (req.method === 'POST' && pathname === '/api/peer-ai/nas/sync') {
        const body = await readJsonBody(req);
        const peerRec = config.trustedPeers?.[auth.peerNodeId];
        const applied = cloudHub.applySwarmNasSyncPayload(body, {
          peerToken: getPeerSyncSecret(peerRec),
          fromNodeId: auth.peerNodeId || body.fromNodeId || '',
          fromNodeName: peerRec?.nodeName || body.fromNodeName || ''
        });
        const localProf = await getLocalProfile().catch(() => null);
        const localModels = (localProf?.ollama?.models || []).map((m) => m?.name).filter(Boolean);
        for (const drv of applied.drives || []) {
          if (drv.autoProvisionSpaces === false) continue;
          for (const mod of localModels) {
            try {
              cloudHub.ensureLocalAiSpace({
                driveId: drv.id,
                nodeId: config.nodeId,
                nodeName: config.nodeName,
                engine: 'local-ai',
                model: mod,
                createFoldersOnNas: false
              });
            } catch {}
          }
        }
        return sendJson(res, 200, { ok: true, appliedCount: applied.appliedCount });
      }

      // === PEER-AUTHENTICATED MODEL LAB RPCs (Remote Benchmark, Delete & P2P Blob Streaming!) ===
      if (req.method === 'POST' && pathname === '/api/peer-ai/model-lab/benchmark-local') {
        const body = await readJsonBody(req);
        const localProf = await getLocalProfile();
        try {
          const record = await runLocalBenchmark({
            ollamaUrl: config.ollamaUrl,
            strataUrl: config.strataUrl || 'http://127.0.0.1:11435',
            basaltUrl: config.basaltUrl || DEFAULT_BASALT_URL,
            magnitudeUrl: config.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
            runtime: body.runtime || 'ollama',
            model: body.model,
            profile: body.profile || 'quick',
            numCtx: Number(body.numCtx) || 0,
            nodeId: config.nodeId,
            nodeName: config.nodeName,
            gpuName: localProf?.gpu?.name || '',
            gpuCount: Number(localProf?.gpu?.count) || 1,
            gpus: Array.isArray(localProf?.gpu?.gpus) ? localProf.gpu.gpus : [],
            gpuVramGb: localProf?.gpu?.vramGb || 0,
            ramTotalGb: localProf?.ram?.totalGb || 0
          });
          return sendJson(res, 200, record);
        } catch (err) {
          const diag = classifyModelLoadFailure(err?.message || '', body.model || '');
          const code = err?.code || diag.code || 'BENCHMARK_FAILED';
          const fatal = Boolean(diag.fatal || err?.fatal);
          const corruptModel = Boolean(diag.corruptModel || err?.corruptModel);
          return sendJson(res, fatal ? 422 : 500, {
            ok: false,
            error: err?.message || 'Benchmark thất bại',
            code,
            fatal,
            corruptModel,
            model: body.model || '',
            runtime: body.runtime || 'ollama',
            hint: err?.hint || diag.hint || ''
          });
        }
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/model-lab/delete-model') {
        const body = await readJsonBody(req);
        const out = await deleteOllamaModel(config.ollamaUrl, body.model);
        const norm = (s) => {
          const c = String(s || '').trim().toLowerCase();
          return c ? (c.includes(':') ? c : `${c}:latest`) : '';
        };
        const delNorm = norm(body.model);
        if (norm(config.activeModel) === delNorm || norm(config.defaultModel) === delNorm) {
          const afterDetails = await getOllamaDetails(config.ollamaUrl).catch(() => ({ models: [] }));
          const fallback = afterDetails.models?.[0]?.name || '';
          if (norm(config.activeModel) === delNorm) config.activeModel = fallback;
          if (norm(config.defaultModel) === delNorm) config.defaultModel = fallback;
          saveConfig(config);
        }
        invalidateSystemProfileCache();
        desktopTunnelClient.pushProfilesNow().catch(() => {});
        return sendJson(res, 200, out);
      }

      if (req.method === 'GET' && pathname === '/api/peer-ai/model-lab/inspect-model') {
        const modelName = url.searchParams.get('model') || '';
        if (!modelName.trim()) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu tham số model cần kiểm tra blobs.' });
        }
        const extraDirs = [path.resolve(ROOT_DIR, '..', 'OllamaModels')];
        if (process.env.OLLAMA_MODELS) extraDirs.unshift(process.env.OLLAMA_MODELS);
        let info;
        try {
          info = await inspectLocalOllamaModelBlobs(config.ollamaUrl, modelName, extraDirs);
        } catch (err) {
          const status = /không tìm thấy|not found/i.test(err?.message || '') ? 404 : 400;
          return sendJson(res, status, { ok: false, error: err?.message || 'Không kiểm tra được model trên máy này.' });
        }
        // Never leak local filesystem paths over peer RPC — strip filePath before sending
        const safeBlobs = (info.blobs || []).map(({ digest, fileName, mediaType, size }) => ({
          digest,
          fileName,
          mediaType,
          size
        }));
        return sendJson(res, 200, {
          ok: true,
          model: info.model,
          blobs: safeBlobs,
          totalBytes: info.totalBytes,
          template: info.template,
          system: info.system,
          parameters: info.parameters,
          license: info.license,
          details: info.details,
          capabilities: info.capabilities
        });
      }

      if (req.method === 'GET' && pathname === '/api/peer-ai/model-lab/export-blob') {
        req.setTimeout(0);
        res.setTimeout(0);
        const digest = String(url.searchParams.get('digest') || '').trim().toLowerCase();
        if (!digest) return sendJson(res, 400, { ok: false, error: 'Thiếu tham số digest blob.' });
        const extraDirs = [path.resolve(ROOT_DIR, '..', 'OllamaModels')];
        if (process.env.OLLAMA_MODELS) extraDirs.unshift(process.env.OLLAMA_MODELS);
        const blobPath = resolveLocalBlobPath(digest, extraDirs);
        if (!blobPath || !fs.existsSync(blobPath)) {
          return sendJson(res, 404, { ok: false, error: `Không tìm thấy blob ${digest}` });
        }
        const stat = fs.statSync(blobPath);
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(stat.size),
          'Cache-Control': 'no-store'
        });
        const stream = fs.createReadStream(blobPath, { highWaterMark: 256 * 1024 });
        res.on('close', () => {
          if (!stream.destroyed) stream.destroy();
        });
        stream.on('error', () => {
          if (!res.writableEnded) res.end();
        });
        return stream.pipe(res);
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/model-lab/blob-exists') {
        const body = await readJsonBody(req);
        const exists = await checkOllamaBlobExists(config.ollamaUrl, body.digest);
        return sendJson(res, 200, { ok: true, digest: body.digest, exists });
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/model-lab/receive-blob') {
        req.setTimeout(0);
        res.setTimeout(0);
        const digest = String(url.searchParams.get('digest') || '').trim().toLowerCase();
        const contentLength = Number(req.headers['content-length']) || 0;
        const out = await pushStreamToOllamaBlob(config.ollamaUrl, digest, req, contentLength);
        return sendJson(res, 200, out);
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/model-lab/finalize-model') {
        const body = await readJsonBody(req);
        const out = await createOllamaModelFromBlobs(config.ollamaUrl, {
          model: body.model,
          files: body.files || {},
          template: body.template || '',
          system: body.system || '',
          parameters: body.parameters || {},
          license: body.license || ''
        });
        return sendJson(res, 200, out);
      }

      if (req.method === 'GET' && pathname === '/api/swarm/project-tree') {
        const projectId = url.searchParams.get('projectId') || '';
        if (!projectId.trim()) {
          return sendJson(res, 400, { ok: false, error: 'Thiếu tham số projectId.' });
        }
        try {
          return sendJson(res, 200, getHostProjectTree(config, projectId));
        } catch (err) {
          const status = /không tìm thấy|not found/i.test(err?.message || '') ? 404 : 400;
          return sendJson(res, status, { ok: false, error: err?.message || 'Không đọc được cây thư mục dự án.' });
        }
      }

      if (req.method === 'GET' && pathname === '/api/swarm/project-matrix') {
        try {
          const projectId = url.searchParams.get('projectId') || '';
          if (!String(projectId).trim()) return sendJson(res, 400, { ok: false, error: 'Thiếu tham số projectId.' });
          const proj = (config.projects || []).find((p) => p.id === projectId || p.name === projectId);
          if (!proj) return sendJson(res, 404, { ok: false, error: `Không tìm thấy dự án "${projectId}" trên máy này.` });
          const out = analyzeProjectDependencyMatrix(proj.path);
          return sendJson(res, 200, {
            ok: true,
            hostNodeId: config.nodeId,
            hostNodeName: config.nodeName,
            projectId: proj.id,
            projectName: proj.name,
            ...out
          });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi quét ma trận liên kết file.' });
        }
      }

      if (req.method === 'POST' && pathname === '/api/swarm/read-files') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, readHostProjectFiles(config, body.projectId, body.paths));
      }

      if (req.method === 'POST' && pathname === '/api/swarm/file-diff') {
        try {
          const body = await readJsonBody(req);
          const out = await getHostProjectFileDiff(config, body.projectId, body.path);
          return sendJson(res, out?.ok === false ? 404 : 200, out);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi đọc diff tệp dự án.' });
        }
      }

      if (req.method === 'POST' && pathname === '/api/swarm/apply-patches') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await applyHostProjectPatches(config, body.projectId, body.patches));
      }

      if (req.method === 'POST' && pathname === '/api/swarm/verify') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await verifyHostProject(config, body.projectId, body.verifyCommand));
      }

      if (req.method === 'POST' && pathname === '/api/swarm/worker-run') {
        const body = await readJsonBody(req, 32 * 1024 * 1024);
        // AI Hub (Go) chỉ nhận ChatRequest.model là string → ép buộc trước khi dispatch worker.
        const workerModel = coerceModelName(body.model);
        const localProf = await getLocalProfile();
        const availableClis = Object.values(localProf.agents || {}).filter((a) => a && a.available).map((a) => a.id);
        // Resolve projectPath strictly from locally registered config.projects (never accept arbitrary raw path over network)
        const matchedProj = body.projectId
          ? (config.projects || []).find((p) => p.id === body.projectId || p.name === body.projectId)
          : null;
        const result = await runIsolatedWorkerSubtask({
          instruction: body.instruction,
          projectTree: body.projectTree || [],
          filesContext: body.filesContext || [],
          targetFiles: body.targetFiles || [],
          seedPatches: Array.isArray(body.seedPatches) ? body.seedPatches : [],
          engine: body.engine || 'local-ai',
          model: workerModel,
          config,
          aiPool,
          cloudHub,
          nasTaskDir: body.nasTaskDir || '',
          availableClis,
          nodeId: config.nodeId,
          callExternalApiFn: callMeshExternalApi,
          projectPath: matchedProj?.path || '',
          useGitWorktree: body.useGitWorktree !== false,
          harness: body.harness || null,
          verifyCommand: body.verifyCommand || '',
          maxRepairRounds: body.maxRepairRounds ?? 2,
          images: Array.isArray(body.images) ? body.images : [],
          imageParts: Array.isArray(body.imageParts) ? body.imageParts : [],
          deferLocalFallback: Boolean(body.deferLocalFallback)
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/swarm/computer-control') {
        const body = await readJsonBody(req);
        const result = await runComputerControlSequence({
          actions: body.actions || [],
          instruction: body.instruction || '',
          callAiBrain: async (stepPrompt, opts = {}) => swarm.callNodeAi({
            targetNodeId: config.nodeId,
            engine: 'local-ai',
            model: config.activeModel || config.defaultModel || '',
            prompt: stepPrompt,
            images: Array.isArray(opts?.images) ? opts.images : []
          }),
          ecosystem,
          browserAgent,
          cliAutoPilot,
          readAccountOtpFn: readAccountOtpInternal,
          authAssist,
          maxSteps: Number(body?.maxSteps || 10),
          useVision: Boolean(body?.useVision)
        });
        return sendJson(res, 200, result);
      }

      // Shared Local AI Proxy (supports Ollama / Magnitude / Strata / Basalt + SSE / NDJSON streaming pass-through!)
      if (pathname.startsWith('/api/ai/')) {
        const subPath = pathname.slice('/api/ai'.length);
        const reqEngine = String(req.headers['x-tunlink-engine'] || url.searchParams.get('engine') || 'ollama').trim().toLowerCase();
        let targetBase = String(config.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
        const upstreamHeaders = { 'Content-Type': 'application/json' };
        if (reqEngine === 'magnitude') {
          targetBase = `${String(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL).replace(/\/+$/, '')}/inference`;
        } else if (reqEngine === 'strata') {
          targetBase = String(config.strataUrl || 'http://127.0.0.1:11435').replace(/\/+$/, '');
          const strataKey = await getStrataLocalApiKey().catch(() => '');
          if (strataKey) upstreamHeaders.Authorization = `Bearer ${strataKey}`;
        } else if (reqEngine === 'basalt') {
          targetBase = String(config.basaltUrl || DEFAULT_BASALT_URL).replace(/\/+$/, '');
        }
        const targetUrl = `${targetBase}${subPath}`;
        let parsedBody = null;
        let rawBody;
        if (req.method === 'POST') {
          parsedBody = await readJsonBody(req, 32 * 1024 * 1024);
          rawBody = JSON.stringify(parsedBody);
        }
        const isInferencePost = req.method === 'POST' && /(?:chat\/completions|completions|\/api\/chat|\/api\/generate)/i.test(subPath);
        const originNodeId = String(req.headers['x-tunlink-node'] || req.headers['x-tunlink-origin-node'] || '').trim() || '__external_client__';
        const originNodeName = config.trustedPeers?.[originNodeId]?.nodeName || (originNodeId === '__external_client__' ? 'Swarm Gateway' : originNodeId);
        const matrixEngine = reqEngine === 'ollama' ? 'local-ai' : reqEngine;
        const flowId = isInferencePost
          ? matrix.beginFlow({
              fromNodeId: originNodeId,
              fromNodeName: originNodeName,
              toNodeId: config.nodeId,
              toNodeName: config.nodeName,
              actionType: 'ext-api',
              actionLabel: `Local AI (${reqEngine})`,
              engine: matrixEngine,
              model: String(parsedBody?.model || reqEngine),
              detail: `${Array.isArray(parsedBody?.messages) ? parsedBody.messages.length : 1} msgs${parsedBody?.stream ? ' • stream' : ''}`
            })
          : null;
        try {
          const upstream = await fetch(targetUrl, {
            method: req.method,
            headers: upstreamHeaders,
            body: rawBody,
            signal: AbortSignal.timeout(900000)
          });
          const ct = String(upstream.headers.get('content-type') || 'application/json');
          const wantsStream = Boolean(parsedBody?.stream) || ct.includes('text/event-stream') || ct.includes('application/x-ndjson');
          if (wantsStream && upstream.ok && upstream.body) {
            res.writeHead(upstream.status, {
              'Content-Type': ct,
              'Cache-Control': 'no-cache, no-transform',
              'Access-Control-Allow-Origin': '*'
            });
            const nodeStream = Readable.fromWeb(upstream.body);
            nodeStream.on('end', () => {
              if (flowId) matrix.endFlow(flowId, { status: 'done', model: String(parsedBody?.model || reqEngine) });
            });
            nodeStream.on('error', (streamErr) => {
              if (flowId) matrix.endFlow(flowId, { status: 'error', detail: streamErr.message });
            });
            req.on('close', () => {
              if (flowId) matrix.endFlow(flowId, { status: 'done' });
              try { nodeStream.destroy(); } catch {}
            });
            return nodeStream.pipe(res);
          }
          const text = await upstream.text();
          if (flowId) {
            matrix.endFlow(flowId, {
              status: upstream.ok ? 'done' : 'error',
              detail: upstream.ok ? '' : `HTTP ${upstream.status}`
            });
          }
          res.writeHead(upstream.status, {
            'Content-Type': ct,
            'Access-Control-Allow-Origin': '*'
          });
          return res.end(text);
        } catch (aiProxyErr) {
          // FIX(iss-8731e844): undici ném TypeError "fetch failed" mỗi khi TCP/DNS tới
          // peer / Ollama / External API thất bại. Trả nguyên thông điệp thô khiến
          // client (chat.js, OpenAI SDK) không đọc được nguyên nhân. Chuẩn hoá qua
          // describeFetchFailure() -> thông điệp rõ nguyên nhân + code ổn định
          // (upstream_timeout / peer_unreachable / peer_dns / peer_closed / ...).
          const aiProxyInfo = describeFetchFailure(aiProxyErr);
          const aiProxyMessage = aiProxyInfo.message || `Local AI (${reqEngine}) upstream failed.`;
          if (flowId) matrix.endFlow(flowId, { status: 'error', detail: aiProxyMessage });
          const isTimeout = aiProxyInfo.code === 'upstream_timeout';
          return sendJson(res, isTimeout ? 504 : 502, {
            ok: false,
            code: aiProxyInfo.code,
            error: {
              message: aiProxyMessage,
              type: 'api_error',
              code: aiProxyInfo.code,
              codeUpper: String(aiProxyInfo.code || '').toUpperCase(),
              upstream: true,
              engine: String(reqEngine || ''),
              param: null
            }
          });
        }
      }

      return sendJson(res, 404, { error: 'API endpoint not found' });
    }

    // =========================================================
    // 4. WEB APPLICATION & SPA SLOT ROUTING (/, /1, /2, /3, /chat)
    //    Static shell loads cleanly on Desktop & Mobile; ALL data & APIs require Password Login!
    //    Send strict no-cache + Cloudflare CDN-Cache-Control: no-store + dynamic ?v=<mtime>
    //    so remote Cloudflare domains NEVER serve stale CSS/JS after updates.
    // =========================================================
    if (req.method === 'GET' || req.method === 'HEAD') {
      const serveStaticAsset = (filePath) => {
        const ext = path.extname(filePath).toLowerCase();
        const headers = {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'CDN-Cache-Control': 'no-store',
          'Pragma': 'no-cache',
          'Expires': '0'
        };
        if (ext === '.html') {
          let html = fs.readFileSync(filePath, 'utf8');
          const verOf = (name) => {
            try {
              return Math.floor(fs.statSync(path.join(PUBLIC_DIR, name)).mtimeMs);
            } catch {
              return Date.now();
            }
          };
          html = html
            .replace(/href="\/style\.css(?:\?[^"]*)?"/g, `href="/style.css?v=${verOf('style.css')}"`)
            .replace(/href="\/alliance\.css(?:\?[^"]*)?"/g, `href="/alliance.css?v=${verOf('alliance.css')}"`)
            .replace(/href="\/model-lab\.css(?:\?[^"]*)?"/g, `href="/model-lab.css?v=${verOf('model-lab.css')}"`)
            .replace(/href="\/discover-models\.css(?:\?[^"]*)?"/g, `href="/discover-models.css?v=${verOf('discover-models.css')}"`)
            .replace(/href="\/ext-api\.css(?:\?[^"]*)?"/g, `href="/ext-api.css?v=${verOf('ext-api.css')}"`)
            .replace(/href="\/customizations\.css(?:\?[^"]*)?"/g, `href="/customizations.css?v=${verOf('customizations.css')}"`)
            .replace(/href="\/guide\.css(?:\?[^"]*)?"/g, `href="/guide.css?v=${verOf('guide.css')}"`)
            .replace(/href="\/topology-flow\.css(?:\?[^"]*)?"/g, `href="/topology-flow.css?v=${verOf('topology-flow.css')}"`)
            .replace(/href="\/worklog-daily\.css(?:\?[^"]*)?"/g, `href="/worklog-daily.css?v=${verOf('worklog-daily.css')}"`)
            .replace(/href="\/theme\.css(?:\?[^"]*)?"/g, `href="/theme.css?v=${verOf('theme.css')}"`)
            .replace(/href="\/easy-mode\.css(?:\?[^"]*)?"/g, `href="/easy-mode.css?v=${verOf('easy-mode.css')}"`)
            .replace(/src="\/i18n\.js(?:\?[^"]*)?"/g, `src="/i18n.js?v=${verOf('i18n.js')}"`)
            .replace(/src="\/theme\.js(?:\?[^"]*)?"/g, `src="/theme.js?v=${verOf('theme.js')}"`)
            .replace(/src="\/time-picker-24h\.js(?:\?[^"]*)?"/g, `src="/time-picker-24h.js?v=${verOf('time-picker-24h.js')}"`)
            .replace(/src="\/voice-assistant\.js(?:\?[^"]*)?"/g, `src="/voice-assistant.js?v=${verOf('voice-assistant.js')}"`)
            .replace(/src="\/qr\.js(?:\?[^"]*)?"/g, `src="/qr.js?v=${verOf('qr.js')}"`)
            .replace(/src="\/alliance\.js(?:\?[^"]*)?"/g, `src="/alliance.js?v=${verOf('alliance.js')}"`)
            .replace(/src="\/topology-flow\.js(?:\?[^"]*)?"/g, `src="/topology-flow.js?v=${verOf('topology-flow.js')}"`)
            .replace(/src="\/worklog-daily\.js(?:\?[^"]*)?"/g, `src="/worklog-daily.js?v=${verOf('worklog-daily.js')}"`)
            .replace(/src="\/failsafe-bar\.js(?:\?[^"]*)?"/g, `src="/failsafe-bar.js?v=${verOf('failsafe-bar.js')}"`)
            .replace(/src="\/app\.js(?:\?[^"]*)?"/g, `src="/app.js?v=${verOf('app.js')}"`)
            .replace(/src="\/ext-api\.js(?:\?[^"]*)?"/g, `src="/ext-api.js?v=${verOf('ext-api.js')}"`)
            .replace(/src="\/model-lab\.js(?:\?[^"]*)?"/g, `src="/model-lab.js?v=${verOf('model-lab.js')}"`)
            .replace(/src="\/discover-models\.js(?:\?[^"]*)?"/g, `src="/discover-models.js?v=${verOf('discover-models.js')}"`)
            .replace(/src="\/customizations\.js(?:\?[^"]*)?"/g, `src="/customizations.js?v=${verOf('customizations.js')}"`)
            .replace(/src="\/guide\.js(?:\?[^"]*)?"/g, `src="/guide.js?v=${verOf('guide.js')}"`)
            .replace(/href="\/chat\.css(?:\?[^"]*)?"/g, `href="/chat.css?v=${verOf('chat.css')}"`)
            .replace(/src="\/chat\.js(?:\?[^"]*)?"/g, `src="/chat.js?v=${verOf('chat.js')}"`)
            .replace(/href="\/products\.css(?:\?[^"]*)?"/g, `href="/products.css?v=${verOf('products.css')}"`)
            .replace(/src="\/products\.js(?:\?[^"]*)?"/g, `src="/products.js?v=${verOf('products.js')}"`)
            .replace(/href="\/help\.css(?:\?[^"]*)?"/g, `href="/help.css?v=${verOf('help.css')}"`)
            .replace(/src="\/help\.js(?:\?[^"]*)?"/g, `src="/help.js?v=${verOf('help.js')}"`)
            .replace(/href="\/logo\.svg(?:\?[^"]*)?"/g, `href="/logo.svg?v=${verOf('logo.svg')}"`)
            .replace(/src="\/logo\.svg(?:\?[^"]*)?"/g, `src="/logo.svg?v=${verOf('logo.svg')}"`)
            .replace(/(<span id="(?:login-version|badge-version)" class="badge-ver">)[^<]*(<\/span>)/g, `$1v${APP_VERSION}$2`);
          res.writeHead(200, headers);
          return req.method === 'HEAD' ? res.end() : res.end(html);
        }
        res.writeHead(200, headers);
        if (req.method === 'HEAD') return res.end();
        return fs.createReadStream(filePath).pipe(res);
      };

      // Public 1-Click Installer & Uninstaller Downloads + Permalink Center (/download, /download/windows, /download/desktop, /download/linux, /download/macos)
      const installerFiles = new Map([
        ['/download/windows', path.join('installer', 'windows', 'dist', 'TunLink-Setup.exe')],
        ['/download/desktop', path.join('desktop', 'dist', 'TunLink-Desktop.exe')],
        ['/download/windows-uninstall', path.join('installer', 'windows', 'dist', 'TunLink-Uninstall.exe')],
        ['/download/TunLink-Setup.exe', path.join('installer', 'windows', 'dist', 'TunLink-Setup.exe')],
        ['/download/TunLink-Desktop.exe', path.join('desktop', 'dist', 'TunLink-Desktop.exe')],
        ['/download/WebView2Loader.dll', path.join('desktop', 'dist', 'WebView2Loader.dll')],
        ['/download/TunLink.exe', path.join('installer', 'windows', 'dist', 'TunLink.exe')],
        ['/download/TunLink-Uninstall.exe', path.join('installer', 'windows', 'dist', 'TunLink-Uninstall.exe')],
        ['/download/Install-TunLink.bat', 'Install-TunLink.bat'],
        ['/download/Uninstall-TunLink.bat', 'Uninstall-TunLink.bat'],
        ['/download/setup-ubuntu.sh', 'setup-ubuntu.sh'],
        ['/download/uninstall-tunlink.sh', 'uninstall-tunlink.sh'],
        ['/download/setup-macos.sh', 'setup-macos.sh'],
        ['/download/uninstall-macos.sh', 'uninstall-macos.sh'],
        ['/download/install-ubuntu-app.sh', path.join('desktop', 'linux', 'install-ubuntu-app.sh')]
      ]);
      const desktopReleaseFiles = new Map([
        ['/download/linux-deb', { rel: path.join('desktop', 'dist', 'TunLink-Desktop-amd64.deb'), name: 'TunLink-Desktop-amd64.deb' }],
        ['/download/TunLink-Desktop-amd64.deb', { rel: path.join('desktop', 'dist', 'TunLink-Desktop-amd64.deb'), name: 'TunLink-Desktop-amd64.deb' }],
        ['/download/linux-tar', { rel: path.join('desktop', 'dist', 'TunLink-Desktop-linux-x86_64.tar.gz'), name: 'TunLink-Desktop-linux-x86_64.tar.gz' }],
        ['/download/TunLink-Desktop-linux-x86_64.tar.gz', { rel: path.join('desktop', 'dist', 'TunLink-Desktop-linux-x86_64.tar.gz'), name: 'TunLink-Desktop-linux-x86_64.tar.gz' }],
        ['/download/macos-dmg', { rel: path.join('desktop', 'dist', 'TunLink-Desktop-macos-universal.dmg'), name: 'TunLink-Desktop-macos-universal.dmg' }],
        ['/download/TunLink-Desktop-macos-universal.dmg', { rel: path.join('desktop', 'dist', 'TunLink-Desktop-macos-universal.dmg'), name: 'TunLink-Desktop-macos-universal.dmg' }],
        ['/download/macos-zip', { rel: path.join('desktop', 'dist', 'TunLink-Desktop-macos-universal.zip'), name: 'TunLink-Desktop-macos-universal.zip' }],
        ['/download/TunLink-Desktop-macos-universal.zip', { rel: path.join('desktop', 'dist', 'TunLink-Desktop-macos-universal.zip'), name: 'TunLink-Desktop-macos-universal.zip' }],
        ['/download/desktop-version.json', { rel: path.join('desktop', 'dist', 'desktop-version.json'), name: 'desktop-version.json', contentType: 'application/json; charset=utf-8' }]
      ]);
      const dlSlotMatch = parseSlotRoute(pathname);
      const rawDlPath = dlSlotMatch && (dlSlotMatch.restPath === '/download' || dlSlotMatch.restPath.startsWith('/download/'))
        ? dlSlotMatch.restPath
        : pathname;
      const downloadPath = rawDlPath.length > 1 ? rawDlPath.replace(/\/+$/, '') : rawDlPath;

      if (downloadPath === '/download' || downloadPath === '/downloads' || downloadPath === '/tai-phan-mem') {
        const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
        const proto = forwardedProto === 'https' || req.socket?.encrypted ? 'https' : 'http';
        const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`).split(',')[0].trim();
        const safeHost = rawHost.replace(/[^a-zA-Z0-9.:[\]-]/g, '') || `127.0.0.1:${PORT}`;
        const publicOrigin = `${proto}://${safeHost}`;
        const fmtSize = (rel) => {
          try {
            const st = fs.statSync(path.join(ROOT_DIR, rel));
            return `${(st.size / 1024).toFixed(0)} KB`;
          } catch {
            return 'GitHub';
          }
        };
        const lanIp = getPrimaryLanIp();
        const lanOrigin = lanIp && lanIp !== '127.0.0.1' ? `http://${lanIp}:${config.httpPort}` : '';
        const hostCatalog = getHostInstallersCatalog({
          repoDir: ROOT_DIR,
          mobileDistDir: MOBILE_DIST_DIR,
          publicOrigin,
          lanOrigin
        });
        const fmtItemSize = (item, fallbackText = 'GitHub') => {
          const bytes = Number(item?.sizeBytes) || 0;
          if (!item?.hostAvailable || bytes <= 0) return fallbackText;
          if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
          return `${Math.max(1, Math.round(bytes / 1024))} KB`;
        };
        const setupSize = fmtItemSize(hostCatalog.items.windowsSetup);
        const desktopSize = fmtItemSize(hostCatalog.items.windowsDesktop);
        const debSize = fmtItemSize(hostCatalog.items.linuxDeb);
        const dmgSize = fmtItemSize(hostCatalog.items.macosDmg);
        const deskTag = hostCatalog.desktopVersion ? `v${hostCatalog.desktopVersion}` : `v${APP_VERSION}`;
        const apkInfo = await resolveSwarmMobileApkMeta();
        const hasApk = Boolean(apkInfo.meta?.apkAvailable);
        const rawApkBytes = Number(apkInfo.meta?.sizeBytes) || 0;
        const apkSize = hasApk
          ? (rawApkBytes >= 1024 * 1024
            ? `${(rawApkBytes / (1024 * 1024)).toFixed(1)} MB`
            : rawApkBytes > 0
              ? `${(rawApkBytes / 1024).toFixed(0)} KB`
              : fmtSize(path.join('mobile', 'dist', 'tunlink-agent.apk')))
          : '';
        const lanApkUrl = lanIp && lanIp !== '127.0.0.1' ? `http://${lanIp}:${config.httpPort}/tunlink-agent.apk` : '';
        const peerLanBase = apkInfo.source === 'peer'
          ? (apkInfo.peerResolved?.node?.lanUrl || (apkInfo.peerResolved?.node?.lanIp ? `http://${apkInfo.peerResolved.node.lanIp}:${apkInfo.peerResolved.node.httpPort || 48788}` : ''))
          : '';
        const peerLanApkUrl = peerLanBase ? `${String(peerLanBase).replace(/\/+$/, '')}/tunlink-agent.apk` : '';
        const apkBtnParts = [];
        const dlExtAttr = (u) => {
          try {
            return new URL(u, publicOrigin).origin !== publicOrigin
              ? 'target="_blank" rel="noopener"'
              : 'download="TunLink-Agent.apk"';
          } catch {
            return 'target="_blank" rel="noopener"';
          }
        };
        if (hasApk) {
          apkBtnParts.push(`<a class="btn btn-primary" href="/api/mobile/apk" download="TunLink-Agent.apk">🏠 Tải APK từ Host (${apkSize})</a>`);
          if (lanApkUrl) {
            apkBtnParts.push(`<a class="btn btn-green" href="${escapeHtml(lanApkUrl)}" ${dlExtAttr(lanApkUrl)}>🏠 Tải từ Host Local LAN (${escapeHtml(lanIp)})</a>`);
          }
          if (peerLanApkUrl && peerLanApkUrl !== lanApkUrl) {
            apkBtnParts.push(`<a class="btn btn-green" href="${escapeHtml(peerLanApkUrl)}" ${dlExtAttr(peerLanApkUrl)}>⚡ Tải LAN từ ${escapeHtml(apkInfo.meta?.relayedFrom || 'Peer')}</a>`);
          }
          apkBtnParts.push(`<a class="btn" href="${GITHUB_APK_RELEASE_URL}" target="_blank" rel="noopener">🐙 Tải APK từ GitHub</a>`);
          apkBtnParts.push(`<a class="btn" href="${GITHUB_RELEASES_PAGE_URL}" target="_blank" rel="noopener">📦 GitHub Releases ↗</a>`);
        } else {
          apkBtnParts.push(`<a class="btn btn-primary" href="${GITHUB_APK_RELEASE_URL}" target="_blank" rel="noopener">🐙 Tải APK từ GitHub</a>`);
          apkBtnParts.push(`<a class="btn btn-green" href="${GITHUB_RELEASES_PAGE_URL}" target="_blank" rel="noopener">📦 GitHub Releases ↗</a>`);
        }
        const apkBtnHtml = apkBtnParts.join('\n          ');
        const apkPermaHtml = hasApk
          ? `\n        <code id="p-apk">${publicOrigin}/tunlink-agent.apk</code>\n        <button type="button" class="btn" onclick="copyPerma('p-apk')">📋 Copy APK</button>`
          : '';
        const dlHtml = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Tải TunLink Desktop v${APP_VERSION} — Permalink Chính Thức</title>
  <link rel="icon" href="/logo.svg" type="image/svg+xml" />
  <style>
    :root { color-scheme: dark; --bg:#0b1120; --card:#111827; --card2:#0f172a; --border:#1e293b; --blue:#2563eb; --green:#10b981; --text:#f8fafc; --muted:#94a3b8; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:"Segoe UI",system-ui,-apple-system,sans-serif; background:radial-gradient(circle at top right, rgba(37,99,235,0.16), transparent 48%), var(--bg); color:var(--text); padding:calc(28px + var(--tl-topbar-h, 38px)) 18px 28px; }
    .wrap { max-width:960px; margin:0 auto; }
    .head { display:flex; align-items:center; justify-content:space-between; gap:16px; flex-wrap:wrap; margin-bottom:20px; }
    .head-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
    .brand { display:flex; align-items:center; gap:14px; }
    .brand h1 { margin:0; font-size:22px; }
    .ver { display:inline-block; background:rgba(16,185,129,0.16); color:var(--green); border:1px solid rgba(16,185,129,0.4); border-radius:999px; padding:2px 10px; font-size:12px; font-weight:700; margin-left:8px; }
    .sub { margin:4px 0 0; color:var(--muted); font-size:13px; }
    .perma-box { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:14px 16px; margin-bottom:18px; }
    .perma-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-top:8px; }
    .perma-row code { background:var(--card2); border:1px solid var(--border); border-radius:8px; padding:6px 10px; font-size:12.5px; color:#7dd3fc; word-break:break-all; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:14px; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:16px; padding:18px; display:flex; flex-direction:column; gap:10px; }
    .card h2 { margin:0; font-size:16px; }
    .card p { margin:0; color:var(--muted); font-size:13px; line-height:1.45; }
    .btns { display:flex; gap:8px; flex-wrap:wrap; margin-top:4px; }
    a.btn, button.btn { display:inline-flex; align-items:center; gap:6px; border:1px solid var(--border); border-radius:10px; padding:9px 13px; font-size:13px; font-weight:600; text-decoration:none; cursor:pointer; color:#fff; background:#1e293b; white-space:nowrap; }
    a.btn-primary { background:var(--blue); border-color:var(--blue); }
    a.btn-green { background:#059669; border-color:#059669; }
    a.btn:hover, button.btn:hover { opacity:0.92; }
    .cmd { display:flex; align-items:center; justify-content:space-between; gap:8px; background:var(--card2); border:1px solid var(--border); border-radius:10px; padding:8px 10px; }
    .cmd code { font-size:12px; color:#e2e8f0; word-break:break-all; min-width:0; }
    .cmd button.btn { flex-shrink:0; white-space:nowrap; }
    #dl-toast { position:fixed; bottom:18px; right:18px; background:#0f172a; border:1px solid var(--green); color:#f8fafc; padding:10px 14px; border-radius:10px; font-size:13px; display:none; box-shadow:0 12px 30px rgba(0,0,0,0.4); z-index:999; max-width:min(420px, calc(100vw - 36px)); }
  </style>
</head>
<body>
  <nav id="tunlink-failsafe-topbar" class="tl-failsafe-topbar" aria-label="Thanh điều hướng nhanh & Cập nhật" style="position:fixed;top:0;left:0;right:0;height:38px;z-index:2147483000;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 12px;background:rgba(9,13,24,0.96);color:#f8fafc;border-bottom:1px solid rgba(56,189,248,0.28);">
    <div class="tl-fs-left" style="display:flex;align-items:center;gap:6px;min-width:0;">
      <a id="tl-fs-home-btn" class="tl-fs-btn tl-fs-btn-home" href="/">🏠 <span>Quay về trang chủ</span></a>
      <button type="button" id="tl-fs-update-btn" class="tl-fs-btn tl-fs-btn-update">🔄 <span>Cập nhật</span></button>
      <span id="tl-fs-status" class="tl-fs-status"></span>
    </div>
    <div class="tl-fs-right" style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
      <span id="tl-fs-ver" class="tl-fs-ver">v${APP_VERSION}</span>
      <button type="button" id="tl-fs-reload-btn" class="tl-fs-btn tl-fs-btn-reload" title="Tải lại trang">↻</button>
    </div>
  </nav>
  <script src="/failsafe-bar.js"></script>
  <div class="wrap">
    <div class="head">
      <div class="brand">
        <img src="/logo.svg" width="44" height="44" alt="TunLink" />
        <div>
          <h1>TunLink Desktop &amp; Swarm <span class="ver">v${APP_VERSION}</span></h1>
          <p class="sub">Trang tải chính thức &amp; Permalink cố định — tải thẳng về máy không cần đăng nhập.</p>
        </div>
      </div>
      <div class="head-actions">
        <a class="btn btn-primary" href="/chat">💬 Về Chat AI</a>
        <a class="btn" href="/">⬅️ Về Portal</a>
      </div>
    </div>

    <div class="perma-box">
      <strong>🔗 Permalink cố định &amp; Đồng bộ trên Host (${hostCatalog.hostReadyCount}/${hostCatalog.totalCount} bộ cài sẵn trên Host ${escapeHtml(config.nodeName)} • Desktop ${escapeHtml(deskTag)}):</strong>
      <p class="sub" style="margin:6px 0 0;">Host tự đồng bộ file cài đặt các hệ điều hành từ GitHub về máy để các máy Client tải trực tiếp từ <strong>🏠 Host</strong> (nhanh, đồng bộ) hoặc chọn <strong>🐙 GitHub</strong> tùy thích.</p>
      <div class="perma-row">
        <code id="p-hub">${publicOrigin}/download</code>
        <button type="button" class="btn" onclick="copyPerma('p-hub')">📋 Copy</button>
        <code id="p-win">${publicOrigin}/download/windows</code>
        <button type="button" class="btn" onclick="copyPerma('p-win')">📋 Copy Windows</button>
        <code id="p-desk">${publicOrigin}/download/desktop</code>
        <button type="button" class="btn" onclick="copyPerma('p-desk')">📋 Copy Desktop EXE</button>
        <code id="p-deb">${publicOrigin}/download/linux-deb</code>
        <button type="button" class="btn" onclick="copyPerma('p-deb')">📋 Copy Ubuntu .deb</button>
        <code id="p-dmg">${publicOrigin}/download/macos-dmg</code>
        <button type="button" class="btn" onclick="copyPerma('p-dmg')">📋 Copy macOS .dmg</button>${apkPermaHtml}
      </div>
    </div>

    <div class="grid">
      <div class="card">
        <h2>🪟 Windows (App Desktop Độc lập)</h2>
        <p>Bộ cài <strong>TunLink-Setup.exe</strong> tự cài Node.js, Git (Auto-Update), WebView2 Runtime, Cloudflared (Tunnel) &amp; chạy cửa sổ Desktop riêng (không cần Chrome/Edge).</p>
        <div class="btns">
          <a class="btn btn-primary" href="/download/windows" download="TunLink-Setup.exe">🏠 Tải Setup từ Host (${setupSize})</a>
          <a class="btn" href="${escapeHtml(hostCatalog.items.windowsSetup.githubUrl)}" target="_blank" rel="noopener">🐙 Từ GitHub</a>
          <a class="btn btn-green" href="/download/desktop" download="TunLink-Desktop.exe">🖥️ Desktop.exe (${desktopSize})</a>
          <a class="btn" href="/download/windows-uninstall" download="TunLink-Uninstall.exe">🗑️ Gỡ cài đặt (.exe)</a>
          <a class="btn" href="/download/Install-TunLink.bat" download="Install-TunLink.bat">📄 Bản .bat</a>
        </div>
      </div>

      <div class="card">
        <h2>🐧 Ubuntu / Linux (App Desktop + Service)</h2>
        <p>Cài gói <strong>TunLink-Desktop (.deb)</strong> hoặc chạy 1 dòng trong Terminal để tự cài App Desktop Ubuntu, Node.js, Git, systemd &amp; mở cổng Firewall:</p>
        <div class="cmd">
          <code id="p-linux">curl -fsSL ${publicOrigin}/download/linux | bash</code>
          <button type="button" class="btn" onclick="copyPerma('p-linux')">📋 Copy</button>
        </div>
        <div class="btns">
          <a class="btn btn-primary" href="/download/linux-deb" download="TunLink-Desktop-amd64.deb">${hostCatalog.items.linuxDeb.hostAvailable ? `🏠 Tải .deb từ Host (${debSize})` : '⬇️ Tải App Ubuntu (.deb)'}</a>
          <a class="btn" href="/download/linux-deb?source=github" target="_blank" rel="noopener">🐙 .deb từ GitHub</a>
          <a class="btn" href="/download/setup-ubuntu.sh" download="setup-ubuntu.sh">⬇️ setup-ubuntu.sh</a>
          <a class="btn" href="/download/uninstall-tunlink.sh" download="uninstall-tunlink.sh">🗑️ uninstall-tunlink.sh</a>
        </div>
      </div>

      <div class="card">
        <h2>🍎 macOS (App Desktop Universal)</h2>
        <p>Tải file <strong>TunLink.dmg</strong> (Apple Silicon M1-M4 &amp; Intel) hoặc chạy 1 dòng lệnh để tự cài <strong>TunLink.app</strong> vào Applications + tự khởi động nền:</p>
        <div class="cmd">
          <code id="p-macos">curl -fsSL ${publicOrigin}/download/macos | bash</code>
          <button type="button" class="btn" onclick="copyPerma('p-macos')">📋 Copy</button>
        </div>
        <div class="btns">
          <a class="btn btn-primary" href="/download/macos-dmg" download="TunLink-Desktop-macos-universal.dmg">${hostCatalog.items.macosDmg.hostAvailable ? `🏠 Tải .dmg từ Host (${dmgSize})` : '⬇️ Tải TunLink.dmg (Universal)'}</a>
          <a class="btn" href="/download/macos-dmg?source=github" target="_blank" rel="noopener">🐙 .dmg từ GitHub</a>
          <a class="btn" href="/download/setup-macos.sh" download="setup-macos.sh">⬇️ setup-macos.sh</a>
          <a class="btn" href="/download/uninstall-macos.sh" download="uninstall-macos.sh">🗑️ uninstall-macos.sh</a>
        </div>
      </div>

      <div class="card">
        <h2>📱 Android (7.0+)</h2>
        <p>${hasApk ? 'Chọn tải trực tiếp từ Host Local LAN / Domain này hoặc tải từ GitHub Release (kèm mã nguồn ZIP):' : 'Máy chủ này chưa lưu sẵn file APK — hãy bấm tải trực tiếp từ GitHub Release hoặc tải mã nguồn ZIP:'}</p>
        <div class="btns">
          ${apkBtnHtml}
          <a class="btn" href="https://github.com/tungstalker/tunlink/archive/refs/heads/main.zip" target="_blank" rel="noopener">📦 Tải ZIP từ GitHub</a>
        </div>
      </div>
    </div>
  </div>
  <div id="dl-toast"></div>
  <script>
    function showDlToast(msg) {
      var el = document.getElementById('dl-toast');
      if (!el) return;
      el.textContent = msg;
      el.style.display = 'block';
      clearTimeout(window.__dlTimer);
      window.__dlTimer = setTimeout(function(){ el.style.display = 'none'; }, 5000);
    }
    window.__onDesktopUpdateResult = showDlToast;
    async function copyPerma(id) {
      var t = ((document.getElementById(id) || {}).textContent || '').trim();
      if (!t) return;
      var copied = false;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(t);
          copied = true;
        }
      } catch (e) {}
      if (!copied) {
        try {
          var ta = document.createElement('textarea');
          ta.value = t;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          copied = document.execCommand('copy');
          ta.remove();
        } catch (e2) {}
      }
      showDlToast(copied ? ('📋 Đã copy: ' + t) : '⚠️ Trình duyệt chặn copy tự động, hãy bôi đen link để copy.');
    }
    document.addEventListener('click', async function(e) {
      var a = e.target && e.target.closest ? e.target.closest('a[download], a[href*="/api/mobile/apk"], a[href*="/tunlink-agent.apk"]') : null;
      if (!a) return;
      var href = a.getAttribute('href') || '';
      if (!href) return;
      var fname = a.getAttribute('download') || 'TunLink';
      var parsed = new URL(href, location.origin);
      var fullUrl = parsed.href;
      if (window.__TUNLINK_DESKTOP__ && typeof window.__TUNLINK_DESKTOP__.downloadFile === 'function') {
        e.preventDefault();
        window.__TUNLINK_DESKTOP__.downloadFile(fullUrl, fname);
        showDlToast('⬇️ Đang tải ' + fname + ' vào thư mục Downloads...');
        return;
      }
      var isCrossOrigin = parsed.origin !== location.origin;
      var isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
      var isApk = new RegExp('\\\\.apk($|\\\\?)', 'i').test(parsed.pathname) || parsed.pathname.indexOf('/api/mobile/apk') !== -1;
      var isGithubSource = parsed.search.indexOf('source=github') !== -1;
      if (isCrossOrigin || isMobile || isApk || isGithubSource) {
        showDlToast('⬇️ Trình duyệt đang tải ' + fname + ' — xem thanh thông báo / thư mục Downloads.');
        return;
      }
      e.preventDefault();
      if (a.dataset.downloading === '1') return;
      var origHtml = a.innerHTML;
      a.dataset.downloading = '1';
      a.textContent = '⏳ Đang tải...';
      showDlToast('⬇️ Đang tải ' + fname + '...');
      try {
        var res = await fetch(fullUrl, { cache: 'no-store' });
        if (!res.ok) {
          var errMsg = 'HTTP ' + res.status;
          try {
            var errJson = await res.json();
            if (errJson && errJson.error) errMsg = errJson.error;
          } catch (je) {}
          showDlToast('❌ ' + errMsg);
          return;
        }
        var blob = await res.blob();
        if (!blob || blob.size === 0) throw new Error('Empty');
        var blobUrl = URL.createObjectURL(blob);
        var tmp = document.createElement('a');
        tmp.href = blobUrl;
        tmp.download = fname;
        tmp.style.display = 'none';
        document.body.appendChild(tmp);
        tmp.click();
        tmp.remove();
        setTimeout(function(){ URL.revokeObjectURL(blobUrl); }, 60000);
        a.innerHTML = '✅ Đã tải ' + fname;
        showDlToast('✅ Đã tải xong ' + fname + ' (' + Math.max(1, Math.round(blob.size / 1024)) + ' KB)!');
        setTimeout(function(){ a.innerHTML = origHtml; }, 2500);
      } catch (err) {
        a.innerHTML = origHtml;
        location.assign(fullUrl);
      } finally {
        delete a.dataset.downloading;
        if (a.textContent === '⏳ Đang tải...') a.innerHTML = origHtml;
      }
    });
  </script>
</body>
</html>`;
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'CDN-Cache-Control': 'no-store'
        });
        return req.method === 'HEAD' ? res.end() : res.end(dlHtml);
      }

      if (installerFiles.has(downloadPath)) {
        const relFile = installerFiles.get(downloadPath);
        const fname = path.basename(relFile);
        const fpath = path.join(ROOT_DIR, relFile);
        const forceGithub = url.searchParams.get('source') === 'github';
        if (!forceGithub && fs.existsSync(fpath)) {
          const stat = fs.statSync(fpath);
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': `attachment; filename="${fname}"`,
            'Content-Length': stat.size,
            'Accept-Ranges': 'bytes',
            'X-Content-Type-Options': 'nosniff',
            'X-TunLink-Source': 'host',
            'Cache-Control': 'no-store',
            'CDN-Cache-Control': 'no-store'
          });
          return req.method === 'HEAD' ? res.end() : fs.createReadStream(fpath).pipe(res);
        }
        const rawGithubUrl = `https://raw.githubusercontent.com/tungstalker/tunlink/main/${relFile.replace(/\\/g, '/')}`;
        res.writeHead(302, {
          Location: rawGithubUrl,
          'X-TunLink-Source': 'github',
          'Cache-Control': 'no-store',
          'CDN-Cache-Control': 'no-store'
        });
        return res.end();
      }
      if (desktopReleaseFiles.has(downloadPath)) {
        const entry = desktopReleaseFiles.get(downloadPath);
        const fpath = path.join(ROOT_DIR, entry.rel);
        const forceGithub = url.searchParams.get('source') === 'github';
        if (!forceGithub && fs.existsSync(fpath)) {
          const stat = fs.statSync(fpath);
          res.writeHead(200, {
            'Content-Type': entry.contentType || 'application/octet-stream',
            'Content-Disposition': `attachment; filename="${entry.name}"`,
            'Content-Length': stat.size,
            'Accept-Ranges': 'bytes',
            'X-Content-Type-Options': 'nosniff',
            'X-TunLink-Source': 'host',
            'Cache-Control': 'no-store',
            'CDN-Cache-Control': 'no-store'
          });
          return req.method === 'HEAD' ? res.end() : fs.createReadStream(fpath).pipe(res);
        }
        res.writeHead(302, {
          Location: `${GITHUB_DESKTOP_RELEASE_BASE}/${entry.name}`,
          'X-TunLink-Source': 'github',
          'Cache-Control': 'no-store',
          'CDN-Cache-Control': 'no-store'
        });
        return res.end();
      }
      if (downloadPath === '/download/install-ubuntu.sh' || downloadPath === '/download/linux') {
        const script = [
          '#!/usr/bin/env bash',
          'set -euo pipefail',
          'echo "=== TunLink 1-Click Ubuntu/Linux Installer ==="',
          'if ! command -v git >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then',
          '  sudo apt-get update -qq && sudo apt-get install -y git curl',
          'fi',
          'if ! command -v node >/dev/null 2>&1; then',
          '  echo "[*] Installing Node.js 20 LTS..."',
          '  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -',
          '  sudo apt-get install -y nodejs',
          'fi',
          'TARGET_DIR="$HOME/TunLink"',
          'if [ -d "$TARGET_DIR/.git" ]; then',
          '  echo "[*] Updating existing $TARGET_DIR..."',
          '  git -C "$TARGET_DIR" pull --ff-only || true',
          'else',
          '  echo "[*] Cloning TunLink into $TARGET_DIR..."',
          '  git clone --depth 1 https://github.com/tungstalker/tunlink.git "$TARGET_DIR"',
          'fi',
          'cd "$TARGET_DIR"',
          'bash setup-ubuntu.sh',
          ''
        ].join('\n');
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': 'inline; filename="install-ubuntu.sh"',
          'Cache-Control': 'no-store',
          'CDN-Cache-Control': 'no-store'
        });
        return res.end(script);
      }
      if (downloadPath === '/download/install-macos.sh' || downloadPath === '/download/macos') {
        const script = [
          '#!/usr/bin/env bash',
          'set -euo pipefail',
          'echo "=== TunLink 1-Click macOS Installer ==="',
          'if ! command -v git >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then',
          '  echo "[!] Can git va curl. Hay chay: xcode-select --install"',
          '  exit 1',
          'fi',
          'TARGET_DIR="$HOME/TunLink"',
          'if [ -d "$TARGET_DIR/.git" ]; then',
          '  echo "[*] Updating existing $TARGET_DIR..."',
          '  git -C "$TARGET_DIR" pull --ff-only || true',
          'else',
          '  echo "[*] Cloning TunLink into $TARGET_DIR..."',
          '  git clone --depth 1 https://github.com/tungstalker/tunlink.git "$TARGET_DIR"',
          'fi',
          'cd "$TARGET_DIR"',
          'bash setup-macos.sh',
          ''
        ].join('\n');
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': 'inline; filename="install-macos.sh"',
          'Cache-Control': 'no-store',
          'CDN-Cache-Control': 'no-store'
        });
        return res.end(script);
      }

      const mobileShortcuts = new Map([
        ['/chat', 'chat.html'],
        ['/chat/', 'chat.html'],
        ['/chat.html', 'chat.html'],
        ['/products', 'products.html'],
        ['/products/', 'products.html'],
        ['/products/video', 'products.html'],
        ['/products/game', 'products.html'],
        ['/products/admin', 'products.html'],
        ['/products/bridge', 'products.html'],
        ['/products/openmotion', 'products.html'],
        ['/products.html', 'products.html'],
        ['/products.js', 'products.js'],
        ['/products.css', 'products.css'],
        ['/help', 'help.html'],
        ['/help/', 'help.html'],
        ['/help.html', 'help.html'],
        ['/help.js', 'help.js'],
        ['/help.css', 'help.css'],
        ['/models/discover', 'discover-models.html'],
        ['/models/discover/', 'discover-models.html'],
        ['/discover-models', 'discover-models.html'],
        ['/discover-models.html', 'discover-models.html'],
        ['/discover-models.js', 'discover-models.js'],
        ['/discover-models.css', 'discover-models.css'],
        ['/chat.js', 'chat.js'],
        ['/chat.css', 'chat.css'],
        ['/ext-api.css', 'ext-api.css'],
        ['/ext-api.js', 'ext-api.js'],
        ['/customizations.css', 'customizations.css'],
        ['/customizations.js', 'customizations.js'],
        ['/guide.css', 'guide.css'],
        ['/guide.js', 'guide.js'],
        ['/topology-flow.css', 'topology-flow.css'],
        ['/topology-flow.js', 'topology-flow.js'],
        ['/theme.css', 'theme.css'],
        ['/theme.js', 'theme.js'],
        ['/update-reload-guard.js', 'update-reload-guard.js'],
        ['/failsafe-bar.js', 'failsafe-bar.js'],
        ['/voice-assistant.js', 'voice-assistant.js'],
        ['/manifest.json', 'manifest.json'],
        ['/logo.svg', 'logo.svg'],
        ['/favicon.ico', 'logo.svg']
      ]);
      if (mobileShortcuts.has(pathname)) {
        const targetFile = path.join(PUBLIC_DIR, mobileShortcuts.get(pathname));
        if (fs.existsSync(targetFile)) {
          return serveStaticAsset(targetFile);
        }
      }

      // Auto-redirect secondary machines visiting homepage ("/" or "/index.html") to their own /2, /3... slot!
      // Skipped when user explicitly requests overview (?all=1, ?stay=1, ?slot=all).
      if (pathname === '/' || pathname === '/index.html') {
        const stayOnRoot =
          url.searchParams.get('all') === '1' ||
          url.searchParams.get('stay') === '1' ||
          url.searchParams.get('slot') === 'all';
        if (!stayOnRoot) {
          const slotHint = resolveClientSlotHint({
            config,
            trustedNodes: discovery.getTrustedNodes(),
            clientIp,
            directRemoteIp,
            isLocal: isLocalRequest(req),
            userAgent: req.headers['user-agent'] || '',
            secChUaPlatform: req.headers['sec-ch-ua-platform'] || '',
            localPlatform: os.platform()
          });
          if (slotHint && slotHint.confident && slotHint.slot && slotHint.slot > 1) {
            const targetLoc = `/${slotHint.slot}${url.search || ''}`;
            res.writeHead(302, {
              Location: targetLoc,
              'Cache-Control': 'no-cache, no-store, must-revalidate',
              'CDN-Cache-Control': 'no-store'
            });
            return res.end();
          }
        }
      }

      // Slot browser route: /1, /2, /3, /2/remote, /2/files, /2/ai, /2/chat
      const browserSlot = parseSlotRoute(pathname);
      if (browserSlot) {
        const htmlFile = (browserSlot.restPath === '/chat' || browserSlot.restPath === '/chat/')
          ? path.join(PUBLIC_DIR, 'chat.html')
          : (browserSlot.restPath === '/models/discover' || browserSlot.restPath === '/models/discover/')
            ? path.join(PUBLIC_DIR, 'discover-models.html')
            : (browserSlot.restPath === '/products' || browserSlot.restPath.startsWith('/products/'))
              ? path.join(PUBLIC_DIR, 'products.html')
              : (browserSlot.restPath === '/help' || browserSlot.restPath === '/help/')
                ? path.join(PUBLIC_DIR, 'help.html')
                : path.join(PUBLIC_DIR, 'index.html');
        return serveStaticAsset(htmlFile);
      }

      // SPA tab permalinks (/ai, /workflow, /alliance, /models, /security, ...)
      const SPA_TAB_SLUGS = new Set([
        'home', 'control', 'ai', 'swarm', 'workflow', 'workflows',
        'daily', 'daily-tasks', 'dailytasks', 'worklog', 'worklogs',
        'audit', 'worklog-audit',
        'alliance', 'models', 'bench', 'model-lab', 'aipool', 'cloud',
        'ecosystem', 'watchdog', 'vms', 'vm', 'explorer', 'files', 'terminal', 'term',
        'bridge', 'customize', 'guide', 'feedback', 'security', 'tools'
      ]);
      const rootSlug = pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
      if (rootSlug && !rootSlug.includes('/') && SPA_TAB_SLUGS.has(rootSlug)) {
        return serveStaticAsset(path.join(PUBLIC_DIR, 'index.html'));
      }

      // Static frontend assets (/ -> index.html, /style.css, /app.js, etc.)
      const relAsset = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const candidatePath = path.resolve(PUBLIC_DIR, relAsset);
      if (candidatePath.startsWith(PUBLIC_DIR) && fs.existsSync(candidatePath) && !fs.statSync(candidatePath).isDirectory()) {
        return serveStaticAsset(candidatePath);
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not Found');
  } catch (err) {
    // FIX(iss-fc3a7ca1): catch nay chay TRUOC lớp sendNormalizedError trong handleRequest,
    // nên lỗi phía client (400 INVALID_JSON từ readJsonBody, 413 PAYLOAD_TOO_LARGE, ...)
    // nếu không chặn ở đây sẽ bị selfEvolve.reportIssue(...) ghi nhận và trả 500.
    // Giữ nguyên semantics 4xx cho client và không phát sinh issue giả.
    const clientStatus = Number(err && err.statusCode);
    if (Number.isFinite(clientStatus) && clientStatus >= 400 && clientStatus < 500) {
      return sendJson(res, clientStatus, { ok: false, code: String((err && err.code) || 'BAD_REQUEST'), error: String((err && err.message) || 'Bad request') });
    }
    try {
      selfEvolve.reportIssue({
        kind: 'error',
        severity: 'high',
        source: 'server',
        title: `Server 500 tại ${req.method} ${req.url}: ${err.message || 'Internal error'}`,
        detail: err.message || '',
        stack: err.stack || ''
      });
    } catch {}
    return sendJson(res, 500, { error: err.message || 'Internal server error' });
  }
}

const server = http.createServer(handleRequest);
// Allow multi-GB P2P model blob transfers and long remote benchmarks without Node's default 300s requestTimeout abort
server.requestTimeout = 0;
server.on('upgrade', (req, socket, head) => {
  try {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;
    if (pathname === '/ws/events' || pathname === '/v1/ws') {
      wsEventHub.handleUpgrade(req, socket, head);
      return;
    }
  } catch {}
  agentTunnel.handleUpgrade(req, socket, head);
});
server.on('error', async (err) => {
  if (err && err.code === 'EADDRINUSE') {
    let ownerMsg = '';
    try {
      const r = await fetch(`http://127.0.0.1:${config.httpPort}/api/health`, {
        signal: AbortSignal.timeout(1500)
      });
      if (r.ok) {
        const info = await r.json();
        ownerMsg = ` (đang giữ bởi ${info.nodeName || 'TunLink'} / ${info.nodeId || '?'} v${info.version || '?'})`;
      }
    } catch {}
    console.error(`[TunLink] ⚠️ Xung đột cổng ${config.httpPort}${ownerMsg}. Đảm bảo chỉ chạy 1 bản TunLink trên máy này! Thư mục hiện tại: ${ROOT_DIR}`);
    process.exit(PORT_CONFLICT_CODE);
  }
  console.error('[TunLink] Lỗi HTTP Server:', err);
  process.exit(1);
});

async function restorePersistedLocalEngines() {
  const toggles = normalizeLocalEngineToggles(config.localEngines);
  const entries = Object.entries(toggles);
  if (entries.length === 0) return;
  const statuses = await probeLocalEngines();
  for (const [id, on] of entries) {
    await setLocalEngineAutostart(id, on).catch(() => null);
    if (!on || statuses[id]?.available) continue;
    try {
      if (id === 'ollama') {
        await startLocalOllama(config.ollamaUrl, { ollamaConfig: config.localAiConfig?.ollama || null });
      } else if (id === 'strata') {
        const gpuCount = (await detectGpu().catch(() => null))?.count || 1;
        await startLocalStrata(config.strataUrl || 'http://127.0.0.1:11435', {
          strataConfig: config.localAiConfig?.strata || null,
          gpuCount
        });
      } else if (id === 'basalt') {
        await startLocalBasalt(config.basaltUrl || DEFAULT_BASALT_URL, {
          basaltConfig: config.localAiConfig?.basalt || null
        });
      } else if (id === 'magnitude') {
        await startLocalMagnitude(config.magnitudeUrl || DEFAULT_MAGNITUDE_URL, {
          magnitudeConfig: config.localAiConfig?.magnitude || null
        });
      }
    } catch (err) {
      console.warn(`[local-ai] Không khôi phục được ${id} sau khởi động: ${err?.message || err}`);
    }
  }
  invalidateSystemProfileCache();
  desktopTunnelClient.pushProfilesNow().catch(() => {});
}

/**
 * Pre-flight single-instance guard.
 *
 * Two supervisors starting TunLink at the same time (desktop launcher + a service
 * unit, or a watchdog racing the launcher) used to fight over port 48788 and could
 * trip the auto-rollback. If a healthy TunLink already answers on our port, this
 * process is redundant: exit with INSTANCE_ALREADY_SERVING_CODE and let the
 * supervisor stop instead of retrying forever.
 */
async function anotherInstanceIsServing() {
  try {
    const res = await fetch(`http://127.0.0.1:${config.httpPort}/api/health`, {
      signal: AbortSignal.timeout(1500)
    });
    if (!res.ok) return null;
    const info = await res.json();
    if (!info || info.app !== 'TunLink') return null;
    return info;
  } catch {
    return null;
  }
}

const servingInstance = await anotherInstanceIsServing();
if (servingInstance) {
  const sameProfile = servingInstance.nodeId && servingInstance.nodeId === config.nodeId;
  console.error(
    `[TunLink] Bỏ qua khởi động: cổng ${config.httpPort} đã có TunLink phục vụ` +
    ` (${servingInstance.nodeName || '?'} / v${servingInstance.version || '?'}` +
    `${sameProfile ? ', cùng hồ sơ' : ', hồ sơ khác'}). Chỉ một tiến trình được giữ cổng này.`
  );
  process.exit(INSTANCE_ALREADY_SERVING_CODE);
}

server.listen(config.httpPort, '0.0.0.0', async () => {
  try {
    fs.writeFileSync(
      path.join(os.tmpdir(), `tunlink-port-${config.httpPort}.json`),
      JSON.stringify({
        pid: process.pid,
        nodeId: config.nodeId,
        nodeName: config.nodeName,
        rootDir: ROOT_DIR,
        httpPort: config.httpPort,
        startedAt: new Date().toISOString()
      }, null, 2),
      'utf8'
    );
  } catch {}
  recordCanonicalInstance({
    dataDir: DATA_DIR,
    rootDir: ROOT_DIR,
    nodeId: config.nodeId,
    nodeName: config.nodeName,
    machineId: config.machineId || getMachineHardwareId(),
    macAddresses: config.selfMacAddresses || [],
    trustedPeersCount: Object.keys(config.trustedPeers || {}).length
  });
  discovery.start();
  desktopTunnelClient.start();
  bridge.start();
  setTimeout(() => { restorePersistedLocalEngines().catch(() => null); }, 7000).unref();

  const verifyPendingUpdateAfterBoot = async () => {
    const tx = readUpdateTransaction(DATA_DIR);
    if (!tx || tx.status !== 'verifying') {
      // Ensure Swarm Host always stages a valid local update bundle for Clients
      setTimeout(() => {
        const activeId = getActiveSwarmId(config);
        const hostId = resolveSwarmHostNodeId(config, activeId, []);
        if (hostId === config.nodeId) {
          updater.stageLocalCache().catch(() => {});
        }
      }, 9000).unref();
      return;
    }

    try {
      // 1. Check local HTTP health
      let localHealthy = false;
      for (let i = 0; i < 4; i++) {
        try {
          const r = await fetch(`http://127.0.0.1:${config.httpPort}/api/health`);
          if (r.ok) {
            localHealthy = true;
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 1000));
      }

      if (!localHealthy) {
        throw new Error('Máy chủ HTTP nội bộ không phản hồi /api/health sau cập nhật.');
      }

      // 2. If host/node had an active Cloudflare Tunnel before update, verify it did NOT hang!
      if (tx.hadActiveTunnel && ['named', 'config', 'quick'].includes(config.tunnelMode)) {
        const waitHealthyTunnel = async (maxMs = 16000) => {
          const deadline = Date.now() + maxMs;
          while (Date.now() < deadline) {
            const st = tunnel.getState();
            if (st.status === 'running' && (st.registered || st.activePublicUrl)) {
              return true;
            }
            if (st.status === 'error') return false;
            await new Promise((r) => setTimeout(r, 1200));
          }
          return false;
        };

        let tunnelOk = await waitHealthyTunnel(16000);
        if (!tunnelOk) {
          // One clean recovery attempt before triggering rollback
          tunnel.stop();
          await tunnel.stopExternalCloudflared({
            matchToken: config.tunnelMode === 'named' ? config.cfTunnelToken : '',
            matchConfigName: config.tunnelMode === 'config' ? 'tunlink-host-config.yml' : ''
          }).catch(() => {});
          await tunnel.init().catch(() => {});
          tunnelOk = await waitHealthyTunnel(14000);
        }

        if (!tunnelOk) {
          throw new Error(tunnel.getState().lastError || 'Cloudflare Tunnel bị treo hoặc không kết nối được sau khi cập nhật.');
        }
      }

      tx.status = 'verified';
      tx.verifiedAt = new Date().toISOString();
      writeUpdateTransaction(DATA_DIR, tx);
      console.log(`[TunLink Updater] ✅ Bản cập nhật ${tx.toVersion || tx.toSha?.slice(0, 7)} đã chạy ổn định & xác thực Tunnel xong!`);

      const activeId = getActiveSwarmId(config);
      const hostId = resolveSwarmHostNodeId(config, activeId, []);
      if (hostId === config.nodeId) {
        updater.stageLocalCache().catch(() => {});
      }
    } catch (err) {
      const reason = `Phát hiện lỗi sau khi cập nhật lên ${tx.toVersion || tx.toSha?.slice(0, 7)}: ${err.message}`;
      console.error(`[TunLink Updater] 🛡️ ${reason} — Đang tự động Rollback về ${tx.fromSha?.slice(0, 7)}!`);
      tx.status = 'rolled_back';
      tx.rolledBackAt = new Date().toISOString();
      tx.rollbackReason = reason;
      writeUpdateTransaction(DATA_DIR, tx);
      recordSystemIncident(DATA_DIR, {
        type: 'update_rollback',
        title: 'Đã tự động Rollback do lỗi ổn định / Cloudflare sau cập nhật',
        reason,
        fromVersion: tx.fromVersion || '',
        failedVersion: tx.toVersion || '',
        failedSha: tx.toSha || '',
        restoredSha: tx.fromSha || '',
        blockedFailedSha: tx.toSha || ''
      });
      await updater.rollbackToVersion(tx.fromSha, { versionLabel: tx.fromVersion || '' }).catch(() => {});
    }
  };

  tunnel
    .init()
    .catch(() => {})
    .finally(() => {
      verifyPendingUpdateAfterBoot().catch(() => {});
    });
  restorePowerGuardOnStartup().catch(() => {});
  startPowerManager({ applyDisplay: true }).catch(() => {});
  initGpuFanOnStartup();
  const reconcileLocalEngineOnStartup = async () => {
    const pref = String(config.preferredLocalEngine || 'auto').toLowerCase();
    const strataUrl = config.strataUrl || 'http://127.0.0.1:11435';
    const basaltUrl = config.basaltUrl || DEFAULT_BASALT_URL;
    const magnitudeUrl = config.magnitudeUrl || DEFAULT_MAGNITUDE_URL;
    await syncLocalEngineAutostart({ engine: pref }).catch(() => {});
    const [ol, st, ba, mg] = await Promise.all([
      getOllamaDetails(config.ollamaUrl).catch(() => ({ available: false })),
      getStrataDetails(strataUrl, { timeoutMs: 2500 }).catch(() => ({ available: false, starting: false, serviceActive: false })),
      getBasaltDetails(basaltUrl, { timeoutMs: 2000 }).catch(() => ({ available: false, starting: false, serviceActive: false })),
      getMagnitudeDetails(magnitudeUrl, { timeoutMs: 2000 }).catch(() => ({ available: false, starting: false, serviceActive: false }))
    ]);
    if (pref === 'ollama') {
      if (st.available || st.starting || st.serviceActive) {
        await stopLocalStrata(strataUrl, { disableAutostart: true }).catch(() => {});
        await syncLocalStrataInPool(null, { enabled: false }).catch(() => {});
        invalidateSystemProfileCache();
        console.log('[Local AI Guard] Máy ưu tiên Ollama -> đã dừng & tắt tự khởi động Strata (:11435) để tránh quá tải.');
      }
      if (ba.available || ba.starting || ba.serviceActive) {
        await stopLocalBasalt(basaltUrl, { disableAutostart: true }).catch(() => {});
        invalidateSystemProfileCache();
        console.log('[Local AI Guard] Máy ưu tiên Ollama -> đã dừng & tắt tự khởi động Basalt (:11436) để tránh quá tải.');
      }
      if (mg.available || mg.starting || mg.serviceActive) {
        await stopLocalMagnitude(magnitudeUrl, { disableAutostart: true }).catch(() => {});
        invalidateSystemProfileCache();
        console.log('[Local AI Guard] Máy ưu tiên Ollama -> đã dừng & tắt tự khởi động Magnitude (:10100) để tránh quá tải.');
      }
    } else if (pref === 'none') {
      if (st.available || st.starting || st.serviceActive) {
        await stopLocalStrata(strataUrl, { disableAutostart: true }).catch(() => {});
      }
      if (ba.available || ba.starting || ba.serviceActive) {
        await stopLocalBasalt(basaltUrl, { disableAutostart: true }).catch(() => {});
      }
      if (mg.available || mg.starting || mg.serviceActive) {
        await stopLocalMagnitude(magnitudeUrl, { disableAutostart: true }).catch(() => {});
      }
      if (ol.available) {
        await stopLocalOllama(config.ollamaUrl).catch(() => {});
      }
      await syncLocalStrataInPool(null, { enabled: false }).catch(() => {});
      invalidateSystemProfileCache();
      console.log('[Local AI Guard] Máy đang ở chế độ "Tắt Local AI" -> đã dừng cả Ollama, Strata, Basalt & Magnitude.');
    } else if (pref === 'strata') {
      if (ol.available) {
        await stopLocalOllama(config.ollamaUrl).catch(() => {});
        invalidateSystemProfileCache();
        console.log('[Local AI Guard] Máy ưu tiên Strata -> đã dừng Ollama (:11434) để tránh chạy trùng.');
      }
      if (ba.available || ba.starting || ba.serviceActive) {
        await stopLocalBasalt(basaltUrl, { disableAutostart: true }).catch(() => {});
        invalidateSystemProfileCache();
      }
      if (mg.available || mg.starting || mg.serviceActive) {
        await stopLocalMagnitude(magnitudeUrl, { disableAutostart: true }).catch(() => {});
        invalidateSystemProfileCache();
      }
    } else if (pref === 'basalt') {
      if (ol.available) {
        await stopLocalOllama(config.ollamaUrl).catch(() => {});
        invalidateSystemProfileCache();
        console.log('[Local AI Guard] Máy ưu tiên Basalt -> đã dừng Ollama (:11434) để tránh chạy trùng.');
      }
      if (st.available || st.starting || st.serviceActive) {
        await stopLocalStrata(strataUrl, { disableAutostart: true }).catch(() => {});
        await syncLocalStrataInPool(null, { enabled: false }).catch(() => {});
        invalidateSystemProfileCache();
      }
      if (mg.available || mg.starting || mg.serviceActive) {
        await stopLocalMagnitude(magnitudeUrl, { disableAutostart: true }).catch(() => {});
        invalidateSystemProfileCache();
      }
    } else if (pref === 'magnitude') {
      if (ol.available) {
        await stopLocalOllama(config.ollamaUrl).catch(() => {});
        invalidateSystemProfileCache();
        console.log('[Local AI Guard] Máy ưu tiên Magnitude -> đã dừng Ollama (:11434) để tránh chạy trùng.');
      }
      if (st.available || st.starting || st.serviceActive) {
        await stopLocalStrata(strataUrl, { disableAutostart: true }).catch(() => {});
        await syncLocalStrataInPool(null, { enabled: false }).catch(() => {});
        invalidateSystemProfileCache();
      }
      if (ba.available || ba.starting || ba.serviceActive) {
        await stopLocalBasalt(basaltUrl, { disableAutostart: true }).catch(() => {});
        invalidateSystemProfileCache();
      }
    } else {
      if (ol.available && (st.available || st.starting || st.serviceActive)) {
        await stopLocalStrata(strataUrl, { disableAutostart: true }).catch(() => {});
        await syncLocalStrataInPool(null, { enabled: false }).catch(() => {});
        invalidateSystemProfileCache();
        console.log('[Local AI Guard] Phát hiện chạy trùng Ollama + Strata ở chế độ Auto -> đã dừng Strata (:11435).');
      }
      if ((ol.available || st.available) && (ba.available || ba.starting || ba.serviceActive)) {
        await stopLocalBasalt(basaltUrl, { disableAutostart: true }).catch(() => {});
        invalidateSystemProfileCache();
        console.log('[Local AI Guard] Phát hiện chạy trùng với Basalt ở chế độ Auto -> đã dừng Basalt (:11436).');
      }
      if ((ol.available || st.available || ba.available) && (mg.available || mg.starting || mg.serviceActive)) {
        await stopLocalMagnitude(magnitudeUrl, { disableAutostart: true }).catch(() => {});
        invalidateSystemProfileCache();
        console.log('[Local AI Guard] Phát hiện chạy trùng với Magnitude ở chế độ Auto -> đã dừng Magnitude (:10100).');
      }
    }
  };
  if (process.env.TUNLINK_DISABLE_ENGINE_RECONCILE !== '1') {
    setTimeout(() => {
      reconcileLocalEngineOnStartup().catch(() => {});
    }, 3500).unref();
  }
  if (process.env.TUNLINK_DISABLE_AUTOUPDATE !== '1') {
    updater.start();
  }
  autoPush.start();
  watchdog.start();
  cloudHub.startScheduler();
  chatBridge.start();
  dailyTasks.start();
  swarmAlliance.startBackgroundSync();
  try { swarm.startWarmPool(); } catch {}
  // Non-blocking startup Live Model Catalog scan (probes local + online peers once network settles)
  setTimeout(() => {
    modelCatalog.refreshAll({ includePeers: true, reason: 'startup' }).catch(() => {});
  }, 18000);
  if (process.env.TUNLINK_DISABLE_APK_SYNC !== '1') {
    setTimeout(() => { syncSwarmMobileApkIfNewer().catch(() => {}); }, 15000).unref();
    setInterval(() => { syncSwarmMobileApkIfNewer().catch(() => {}); }, 10 * 60 * 1000).unref();
  }
  if (process.env.TUNLINK_DISABLE_INSTALLER_SYNC !== '1') {
    const runHostInstallerSyncTick = () => {
      const activeId = getActiveSwarmId(config);
      const hostId = resolveSwarmHostNodeId(config, activeId, []);
      if (hostId === config.nodeId) {
        syncHostInstallersFromGitHub({ repoDir: ROOT_DIR, mobileDistDir: MOBILE_DIST_DIR }).catch(() => {});
      }
    };
    setTimeout(runHostInstallerSyncTick, 16000).unref();
    setInterval(runHostInstallerSyncTick, 30 * 60 * 1000).unref();
  }
  // Periodic auto-cleanup for memory/log retention (7 / 14 / 30 days)
  const runAutoRetentionTick = () => {
    try {
      if (config.logRetention?.enabled) {
        runStorageCleanup({ mode: 'retention', days: config.logRetention.days || 14 });
      }
    } catch {}
  };
  setTimeout(runAutoRetentionTick, 15000);
  setInterval(runAutoRetentionTick, 6 * 60 * 60 * 1000);
  // Periodic auto-cleanup for temporary chat images & videos (enforces retentionHours & maxStorageMb)
  const runAutoMediaCleanupTick = () => {
    try {
      if (chatMediaVault.getPolicy().autoCleanup) {
        chatMediaVault.cleanup({ mode: 'policy' });
      }
    } catch {}
  };
  setTimeout(runAutoMediaCleanupTick, 10000).unref();
  setInterval(runAutoMediaCleanupTick, 15 * 60 * 1000).unref();
  // Automatic per-worker Gmail assignment & 5-10h timed rotation scheduler
  const runWorkerLeaseTick = async () => {
    try {
      const state = aiPool.getPublicState();
      if (state.workerPolicy?.autoAssignGmail === false) return;
      if (!Array.isArray(state.cliAccounts) || state.cliAccounts.length === 0) return;
      const nodes = await getLinkedNodes();
      const rec = aiPool.reconcileWorkerLeases(nodes);
      if (rec.changed) {
        await syncWorkerLeasesToPeers(rec.assignments, nodes);
      }
    } catch {}
  };
  setTimeout(runWorkerLeaseTick, 12000).unref();
  setInterval(runWorkerLeaseTick, 60 * 1000).unref();
  const profile = await getLocalProfile();
  const { slotToNode } = syncNodeSlots(config, saveConfig);
  const linkedCount = Object.keys(config.trustedPeers || {}).length;
  const webHint = webAuth.getInitialPasswordHint();
  console.log('======================================================');
  console.log(`  TunLink v${APP_VERSION} đang chạy!`);
  console.log(`  Tên máy     : ${profile.nodeName} (${profile.nodeId})`);
  console.log(`  Dashboard   : http://localhost:${config.httpPort}`);
  console.log(`  LAN Web App : http://${profile.lanIp}:${config.httpPort}`);
  if (profile.publicUrl) {
    console.log(`  Domain Web  : ${profile.publicUrl}`);
    console.log(`  Cổng máy    : ${Object.keys(slotToNode).map((s) => `${profile.publicUrl}/${s}`).join(' | ')}`);
  }
  if (webHint) {
    console.log(`  Mật khẩu Web: ${webHint}  (đổi ngay trong tab Bảo mật!)`);
  }
  console.log(`  Mã ghép đôi : ${config.pairPassword}  (dùng để liên kết máy khác)`);
  console.log(`  Đã liên kết : ${linkedCount} máy`);
  console.log(`  Auto-Update : ${config.autoUpdate !== false ? `Bật (mỗi ${config.autoUpdateIntervalMin || 10} phút)` : 'Tắt'}`);
  console.log(`  Inbox File  : ${config.inboxDir}`);
  try {
    for (const warning of readDiskHealth().warnings) {
      console.log(`  Dung lượng  : ⚠ ${warning}`);
    }
  } catch {}
  console.log(`  GPU / RAM   : ${profile.gpu.count > 1 ? `[${profile.gpu.count} VGA] ` : ''}${profile.gpu.name} (${profile.gpu.vramGb} GB VRAM) • ${profile.ram.totalGb} GB RAM`);
  console.log(`  Ollama      : ${profile.ollama.available ? profile.ollama.models.map((m) => m.name).join(', ') : 'Chưa chạy'}`);
  console.log('======================================================');
});

let serverShuttingDown = false;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    if (serverShuttingDown) return;
    serverShuttingDown = true;
    const forceTimer = setTimeout(() => process.exit(0), 1000);
    try {
      await Promise.race([
        notifyPeersShutdown(sig),
        new Promise((r) => setTimeout(r, 750))
      ]);
    } catch {}
    try { agentTunnel.stop(); } catch {}
    try { wsEventHub.closeAll(); } catch {}
    try { discovery.stop(); } catch {}
    try { stopLocalVoiceWorker(); } catch {}
    try { stopPowerGuard(); } catch {}
    try { stopPowerManager(); } catch {}
    try { stopGpuFanLoop(); } catch {}
    try { studioModules.stopAll(); } catch {}
    try { integrationHub.flush?.(); } catch {}
    try { tunnel.stop(); } catch {}
    clearTimeout(forceTimer);
    process.exit(0);
  });
}
