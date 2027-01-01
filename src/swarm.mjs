import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';

// Peer RPCs must never hang forever: a dead peer used to block the whole job
// (and its worker slot) because these fetches had no timeout at all.
async function peerRpcFetch(url, opts = {}, timeoutMs = 20000, label = 'Máy đối tác') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted) {
      const timeoutErr = new Error(`${label} không phản hồi trong ${Math.round(timeoutMs / 1000)} giây.`);
      timeoutErr.code = 'PEER_TIMEOUT';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
import {
  callOllamaChat,
  isThinkingCapableOllamaModel,
  extractJsonObject,
  runCliAgent,
  runIsolatedWorkerSubtask,
  pullOllamaModelWithProgress,
  validateWorkerPatch,
  hasPlaceholderOrMissingTool,
  isLocalAiFailureOrInadequate,
  isCliQuotaError
} from './executor.mjs';
import { openUrlOnMachine, setClipboardText } from './control.mjs';
import { getStrataLocalApiKey } from './ai-models.mjs';
import {
  DEFAULT_MAX_SELF_HEAL,
  formatCurrentDateTimeContext,
  classifySubtaskType,
  shouldApplyCodeEditAntiCheatGate,
  requiresNodeToolExecution,
  isTextOnlyCloudApiEngine,
  classifySubtaskFailure,
  planSelfHealRecovery
} from './swarm-self-heal.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { enforceNoLiesGate, detectDishonestNoOpClaim } from './verification-harness.mjs';
import {
  selectSmartComputeStrategy,
  pickBestModelForTask,
  runComputerControlSequence,
  runAndroidAutonomousTask
} from './autonomous-router.mjs';
import { getActiveSwarmId, isNodeInSwarm } from './swarm-membership.mjs';
import {
  buildDefaultWorkflowProfile,
  scoreNodeForSubtask,
  buildExecutionWaves
} from './workflow-engine.mjs';
import { analyzeProjectDependencyMatrix } from './project-matrix.mjs';
import { buildProfileCapabilityPrompt, mergeProfileHarness, normalizeProfileSlug } from './mcp-memory-profiles.mjs';
import { extractNasActionsFromReply } from './nas-webdav.mjs';
import { buildVmSummaryForAiPrompt, extractVmActionsFromReply } from './vm-manager.mjs';
import { getToolsStatus as defaultGetToolsStatus, buildInstalledToolsPromptBlock } from './tool-installer.mjs';
import { buildToolRecommendationsPromptBlock } from './tool-benchmarks.mjs';
import { extractTextFromMessageContent, buildProviderMultimodalMessages } from './ai-pool.mjs';
import { applyVietnameseTechGlossary, buildVoiceRefinePrompt, extractProjectVoiceTerms, sanitizeRefinedTranscript } from './voice.mjs';
import { shouldEscalatePlanner, shouldEscalateDirectTask, sanitizeVerifyCommand } from './dev-worktree.mjs';
import { getSharedCircuitBreakers, nodeEngineKey } from './circuit-breaker.mjs';
import { getSharedTelemetry } from './telemetry-scoring.mjs';
import { WarmPool } from './warm-pool.mjs';
import { SwarmLoopBreaker } from './swarm-loop-breaker.mjs';
import {
  decomposeTask,
  isMapReduceEnabled,
  mapReduceConcurrency,
  mapReduceMaxParts,
  runMapReduce
} from './task-decomposer.mjs';
import {
  routeTaskWithFallback,
  isVisionModel,
  getVisionModelsForNode,
  VISION_MODEL_MISSING_HINT,
  inferNodeCapabilities,
  classifyTaskWeight,
  pickBalancedNodeForTask
} from './capability-routing.mjs';
import {
  selectDynamicNumCtx,
  checkModelVramFit,
  pickVramFittingModel,
  findAlternativeNodeForModel,
  unloadOllamaModelBestEffort,
  estimateModelTierScore,
  pickLeastBusyBalancedNode,
  selectStrongestSynthesisWorker,
  isSynthesisOrAnalysisSubtask
, resolveLocalFirstWorker } from './routing/index.mjs';
import { hasSharedMemoryTag } from './mcp-memory-service.mjs';
import { parseHtmlPageSummary } from './browser-agent.mjs';
import {
  normalizeFanOutSubtasks,
  NodeConcurrencyQueue,
  rankLocalFailoverNodes,
  formatFailoverTrail,
  extractCleanSubtaskTitle,
  shouldAutoFanOut,
  enforceHonestPartialFailureSummary,
  shouldNudgeZeroToolActionReply,
  ZERO_TOOL_NUDGE_PROMPT,
  isShellExecutionSubtask,
  isPureSynthesisSubtask,
  isVerbatimShellSynthesis,
  buildVerbatimShellSynthesis,
  findGitRepoRoot
} from './swarm-stability-guards.mjs';

import {
  buildOpenAiChatPayload,
  callOpenAiEngineChat,
  resolveOpenAiEngineModel
} from './routing/index.mjs';

import {
  buildDirectSystemPrompt,
  estimateTextTokens,
  extractRosterNodeMaxContext,
  inferContextWindowForLead,
  buildGuideContextForAiPrompt,
  makeWorkspaceKey,
  isGenericConversationTitle,
  isLowInfoTitle,
  buildCleanHeuristicTitle,
  sanitizeGeneratedTitle,
  filterFallbackRoster,
  buildAiRoster,
  normalizePlannedEngine,
  PARALLEL_LOCAL_ENGINES,
  localEngineToggleValue,
  localEngineRuntimeAvailable,
  localEngineModelFor,
  listEnabledLocalEngines,
  buildInterAiHandoffBlock,
  prepareSubtaskExecutionInput,
  isShellEngine,
  resolvePureShellCommand,
  CLI_ENGINE_SET,
  CLI_OR_SHELL_ERROR_RE,
  isThirdPartyAuthError,
  isLocalCapableRosterNode,
  isCliOrShellFailoverEligible,
  extractPreferredQuantFromText,
  MAX_AUTO_CONTINUATIONS,
  detectTruncatedReply,
  stitchContinuationText,
  parseDirectOllamaPullIntent,
  validateAndNormalizeHuggingFacePullRef,
  searchHuggingFaceGgufModels,
  getHostProjectTree,
  readHostProjectFiles,
  buildUnifiedFileDiff,
  countDiffStats,
  applyHostProjectPatches,
  getHostProjectFileDiff,
  verifyHostProject,
  EngineSlotAccountant,
  makeEngineSlotKey,
  extractFeedbackTagsFromReply,
  extractOtpRequestsFromReply,
  extractPhoneVerifyRequestsFromReply,
  buildAuthOtpPromptBlock,
  buildWorklogIncidentPromptBlock,
  dedupeAndPruneEmptyConversations,
  detectRelatedProjectForConversation,
  classifyChatIntent,
  resolvePreferredBrainLead,
  formatLiveSwarmStatusReply,
  SYSTEM_TOOL_AND_SYNTHESIS_TEMPERATURE,
  FINISHED_OR_INTERRUPTED_UPSTREAM_STATUSES,
  evaluateSynthesisHardFailGate,
  buildStrictEvidenceSynthesisMessages,
  isSynthesisReportingSubtask,
  isSystemOrSwarmStatusPrompt,
  buildHubLiveTelemetrySnapshot,
  evaluateForceDelegateGuard,
  countExecutedSubtasks,
  guardZeroSubtaskReply
} from './orchestrator/index.mjs';
import { stripBrainUpdateDirectives } from './brain-evolver.mjs';

export {
  buildDirectSystemPrompt,
  estimateTextTokens,
  inferContextWindowForLead,
  buildGuideContextForAiPrompt,
  makeWorkspaceKey,
  isGenericConversationTitle,
  isLowInfoTitle,
  buildCleanHeuristicTitle,
  sanitizeGeneratedTitle,
  filterFallbackRoster,
  buildAiRoster,
  normalizePlannedEngine,
  buildInterAiHandoffBlock,
  isThirdPartyAuthError,
  isLocalCapableRosterNode,
  isCliOrShellFailoverEligible,
  extractPreferredQuantFromText,
  MAX_AUTO_CONTINUATIONS,
  detectTruncatedReply,
  stitchContinuationText,
  parseDirectOllamaPullIntent,
  validateAndNormalizeHuggingFacePullRef,
  searchHuggingFaceGgufModels,
  getHostProjectTree,
  readHostProjectFiles,
  buildUnifiedFileDiff,
  applyHostProjectPatches,
  getHostProjectFileDiff,
  verifyHostProject,
  buildAuthOtpPromptBlock
};

const CHAT_PATH = path.join(DATA_DIR, 'chat.messages.json');
const CONVERSATIONS_PATH = path.join(DATA_DIR, 'chat.conversations.json');
const JOBS_PATH = path.join(DATA_DIR, 'swarm.jobs.json');
const BUS_PATH = path.join(DATA_DIR, 'aibus.messages.json');
export const DEFAULT_CONVERSATION_ID = 'conv-default';

function loadJsonArray(filePath) {
  ensureDataDir();
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveJsonArray(filePath, arr, max = 120) {
  try {
    ensureDataDir();
    atomicWriteFileSync(filePath, JSON.stringify(arr.slice(0, max), null, 2), 'utf8');
  } catch (err) {
    // Never let a disk hiccup (ENOSPC, read-only data dir, deleted temp dir) crash the whole hub.
    console.error(`[SwarmOrchestrator] Không ghi được ${path.basename(filePath)}:`, err?.message || err);
  }
}

export class SwarmOrchestrator {
  constructor({ dataDir = DATA_DIR, getConfig, getLinkedNodes, getKnownPeer = null, resolveTarget, peerAuthHeaders, peerFetch = null, switchNodeModel = null, aiPool = null, cloudHub = null, ecosystem = null, modelLab = null, modelCatalog = null, swarmAlliance = null, onJobFinished = null, callMeshExternalApi = null, callMeshGenerateImage = null, runAndroidGemini = null, resolveChatAttachmentImages = null, matrix = null, worklog = null, workflowEngine = null, localAiSkills = null, feedbackForum = null, authAssist = null, readAccountOtpFn = null, browserAgent = null, cliAutoPilot = null, getVmClusterOverview = null, runVmClusterOperation = null, getToolsStatus = null, obsidianVault = null, learningSignals = null, localMemory = null, centralMemory = null, centralMemoryProfiles = null, brainHub = null, brainVault = null, brainEvolverFn = null, loraTrainer = null, helpRequests = null, pouw = null, hostSensor = null, taskLeaseManager = null, loopBreaker = null, localRuntimeSwitcher = null, projectReplicaManager = null, projectContextManager = null, remoteEngineRegistry = null, resolveOrchestratorBrain = null, getProfileWorkspaceContextFn = null }) {
    this.dataDir = dataDir || DATA_DIR;
    this.chatPath = path.join(this.dataDir, 'chat.messages.json');
    this.conversationsPath = path.join(this.dataDir, 'chat.conversations.json');
    this.jobsPath = path.join(this.dataDir, 'swarm.jobs.json');
    this.busPath = path.join(this.dataDir, 'aibus.messages.json');
    this.getConfig = getConfig;
    this.getLinkedNodes = getLinkedNodes;
    this.getKnownPeer = typeof getKnownPeer === 'function' ? getKnownPeer : null;
    this.resolveTarget = resolveTarget;
    this.peerAuthHeaders = peerAuthHeaders;
    this.peerFetch = peerFetch;
    this.switchNodeModel = switchNodeModel;
    this.aiPool = aiPool;
    this.cloudHub = this._wrapCloudHubFast(cloudHub);
    this.ecosystem = ecosystem;
    this.modelLab = modelLab;
    this.modelCatalog = modelCatalog;
    this.swarmAlliance = swarmAlliance;
    this.onJobFinished = onJobFinished;
    this.callMeshExternalApi = callMeshExternalApi;
    this.callMeshGenerateImage = callMeshGenerateImage;
    this.runAndroidGemini = runAndroidGemini;
    this.resolveChatAttachmentImages = resolveChatAttachmentImages;
    this.matrix = matrix;
    this.worklog = worklog;
    this.workflowEngine = workflowEngine;
    this.localAiSkills = localAiSkills;
    this.feedbackForum = feedbackForum;
    this.authAssist = authAssist;
    this.readAccountOtpFn = readAccountOtpFn;
    this.browserAgent = browserAgent;
    this.cliAutoPilot = cliAutoPilot;
    this._rawGetToolsStatus = getToolsStatus || (() => defaultGetToolsStatus());
    this.getVmClusterOverview = this._wrapFastOptional(getVmClusterOverview, 15);
    this.runVmClusterOperation = runVmClusterOperation;
    this.getToolsStatus = this._wrapFastOptional(this._rawGetToolsStatus, 15);
    this.obsidianVault = obsidianVault;
    this.learningSignals = learningSignals;
    this.localMemory = this._wrapLocalMemoryFast(localMemory);
    this.centralMemory = centralMemory || null;
    this.centralMemoryProfiles = centralMemoryProfiles || null;
    this.brainHub = brainHub || null;
    this.brainVault = brainVault || null;
    this.brainEvolverFn = typeof brainEvolverFn === 'function' ? brainEvolverFn : null;
    this.loraTrainer = loraTrainer;
    this.helpRequests = helpRequests;
    this.pouw = pouw;
    this.hostSensor = hostSensor;
    this.taskLeaseManager = taskLeaseManager;
    this.loopBreaker = loopBreaker || new SwarmLoopBreaker({ maxSameTurn: 4, maxStagnantTurns: 10 });
    this.localRuntimeSwitcher = localRuntimeSwitcher;
    this.projectReplicaManager = projectReplicaManager;
    this.projectContextManager = projectContextManager;
    this.remoteEngineRegistry = remoteEngineRegistry || null;
    this.resolveOrchestratorBrain = typeof resolveOrchestratorBrain === 'function' ? resolveOrchestratorBrain : null;
    this.getProfileWorkspaceContextFn = typeof getProfileWorkspaceContextFn === 'function' ? getProfileWorkspaceContextFn : null;
    this.swarmPeerHealer = null;
    this.breakers = getSharedCircuitBreakers();
    this.telemetry = getSharedTelemetry();
    this.warmPool = new WarmPool();
    this._warmPoolStarted = false;
    this.nodeGpuQueue = new NodeConcurrencyQueue();
    this.engineSlots = new EngineSlotAccountant();
    this.cancelledJobs = new Set();
    this.activeJobIds = new Set();
    this.localEngineCursor = new Map();
    this.localEngineCooldown = new Map();
    this.activeWorkByNode = new Map();
    this.roundRobinState = { lightCursor: 0 };
    this.dispatchLogPath = path.join(dataDir, 'swarm-dispatch.log.jsonl');
    this.autoTitlingConvIds = new Set();
    this._voiceRefineFailedUntil = new Map();
    this._projectVoiceCtxCache = new Map();
    this._jobFileDiffs = new Map();
    this._jobAbortControllers = new Map();
    this.chatMessages = loadJsonArray(this.chatPath);
    this.conversations = loadJsonArray(this.conversationsPath);
    this.jobs = loadJsonArray(this.jobsPath);
    this.busMessages = loadJsonArray(this.busPath);
    this._ensureDefaultConversation();
    this._normalizeAndGroupConversations();
    this._reconcileInterruptedJobs();
  }

  // Resolve an OPTIONAL, non-critical async source with a hard wall-clock budget.
  // Cold caches (GPU/tool probing, VM cluster overview, memory context, NAS folder
  // lookup) must never delay the first token of a chat turn: if the source is slower
  // than `budgetMs` we skip it for THIS turn and let it keep running in the background
  // so the next turn hits a warm cache. Never throws, never blocks the caller.
  async _resolveFastOptional(promiseOrFn, budgetMs = 15) {
    const TIMEOUT = Symbol('fast-optional-timeout');
    let timer = null;
    try {
      const maybe = typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn;
      if (!maybe || typeof maybe.then !== 'function') return maybe ?? null;
      const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => resolve(TIMEOUT), Math.max(1, Number(budgetMs) || 15));
        timer.unref?.();
      });
      const guarded = Promise.resolve(maybe).catch(() => null);
      const res = await Promise.race([guarded, timeoutPromise]);
      return res === TIMEOUT ? null : res;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  _wrapFastOptional(fn, budgetMs = 15) {
    if (typeof fn !== 'function') return fn;
    const self = this;
    return async function wrappedFastOptional(...args) {
      return self._resolveFastOptional(() => fn.apply(self, args), budgetMs);
    };
  }

  // Full-fidelity accessor for callers that MUST have the complete tools snapshot
  // (e.g. /api/tools). The chat/direct path uses the budgeted `this.getToolsStatus`.
  async getToolsStatusRaw(opts = {}) {
    const fn = this._rawGetToolsStatus || (() => defaultGetToolsStatus());
    return fn(opts);
  }

  _wrapLocalMemoryFast(memory, budgetMs = 15) {
    if (!memory || typeof memory !== 'object') return memory;
    if (typeof memory.buildPromptContext !== 'function') return memory;
    const self = this;
    const wrapped = Object.create(memory);
    wrapped.buildPromptContext = async (...args) => self._resolveFastOptional(
      () => memory.buildPromptContext(...args),
      budgetMs
    );
    return wrapped;
  }

  _wrapCloudHubFast(hub, budgetMs = 15) {
    if (!hub || typeof hub !== 'object') return hub;
    if (typeof hub.resolveNasFolderFromPrompt !== 'function') return hub;
    const self = this;
    const wrapped = Object.create(hub);
    wrapped.resolveNasFolderFromPrompt = async (...args) => {
      const explicitFolder = String(args?.[1]?.explicitFolder || '').trim();
      if (explicitFolder) return hub.resolveNasFolderFromPrompt(...args);
      const prompt = typeof args?.[0] === 'string' ? args[0] : '';
      const mentionsNas = /(nas|webdav|onedrive|dropbox|google\s*drive|cloud\s*folder|\bfolder\b|thư\s*mục)/i.test(prompt);
      if (!mentionsNas) return null;
      return self._resolveFastOptional(() => hub.resolveNasFolderFromPrompt(...args), budgetMs);
    };
    return wrapped;
  }

  isJobActiveInMemory(jobId) {
    return this.activeJobIds.has(jobId);
  }

  routeCapabilityTask(nodes = [], taskSpec = {}) {
    const roster = Array.isArray(nodes) ? nodes : [];
    const decision = routeTaskWithFallback(roster, {
      ...taskSpec,
      breakers: taskSpec.breakers || this.breakers
    });
    if (this.taskLeaseManager && taskSpec.taskId) {
      return this.taskLeaseManager.dispatchTask(taskSpec.taskId, roster, {
        ...taskSpec,
        breakers: taskSpec.breakers || this.breakers
      });
    }
    return decision;
  }

  // Proof-of-Useful-Work hooks. Every call is optional and failure-isolated: a
  // ledger problem must never break chat or swarm orchestration.
  async _pouwStart(job) {
    if (!this.pouw?.onJobStarted || !job) return;
    try { await this.pouw.onJobStarted(job); } catch {}
  }

  _getProjectContextBlock(job, maxChars = 2800) {
    if (!job?.projectId || !this.projectContextManager) return '';
    try {
      const cfg = this.getConfig ? this.getConfig() : {};
      const localProj = (!job.hostNodeId || job.hostNodeId === cfg.nodeId)
        ? (cfg.projects || []).find((p) => p && (p.id === job.projectId || p.name === job.projectId))
        : null;
      const projHint = localProj || {
        id: job.projectId,
        name: job.projectName || job.projectId,
        path: job.projectPath || ''
      };
      return this.projectContextManager.buildPromptBlock(job.projectId, {
        hostNodeId: job.hostNodeId || cfg.nodeId,
        project: projHint,
        maxChars
      }) || '';
    } catch {
      return '';
    }
  }

  _recordProjectContextAfterJob(job) {
    if (!job?.projectId || job.status !== 'done' || !this.projectContextManager) return;
    try {
      const cfg = this.getConfig ? this.getConfig() : {};
      const localProj = (!job.hostNodeId || job.hostNodeId === cfg.nodeId)
        ? (cfg.projects || []).find((p) => p && (p.id === job.projectId || p.name === job.projectId))
        : null;
      this.projectContextManager.recordRunOutcome({
        projectId: job.projectId,
        hostNodeId: job.hostNodeId || cfg.nodeId,
        project: localProj || { id: job.projectId, name: job.projectName || job.projectId, path: job.projectPath || '' },
        jobId: job.id,
        instruction: job.instruction,
        status: job.status,
        summary: job.finalSummary || job.planSummary || '',
        files: job.appliedFiles || [],
        engine: job.leadAi?.engine || '',
        model: job.leadAi?.model || '',
        nodeName: job.leadAi?.nodeName || ''
      });
    } catch {}
  }

  _pouwFinish(job, payload) {
    if (!this.pouw?.onJobFinished || !job) return;
    try { Promise.resolve(this.pouw.onJobFinished(job, payload)).catch(() => {}); } catch {}
  }

  _pouwFail(job, reason = 'job-error') {
    if (!this.pouw?.onJobFailed || !job) return;
    try { Promise.resolve(this.pouw.onJobFailed(job, reason)).catch(() => {}); } catch {}
  }

  setDrainMode(enabled, { reason = '' } = {}) {
    this._draining = Boolean(enabled);
    this._drainReason = String(reason || '').slice(0, 200);
    this._drainSince = this._draining ? new Date().toISOString() : null;
    if (this._draining) this.checkpointActiveJobsForShutdown();
    return this.getDrainStatus();
  }

  getDrainStatus() {
    const activeStatuses = new Set(['planning', 'running', 'reviewing', 'syncing', 'verifying']);
    const activeJobs = (this.jobs || []).filter((j) => j && activeStatuses.has(j.status)).length;
    return {
      draining: Boolean(this._draining),
      reason: this._drainReason || '',
      since: this._drainSince || null,
      activeJobs,
      resumableJobs: this.getResumableJobs('').length
    };
  }

  getNonStaleActiveJobCount(maxAgeMs = 12 * 60 * 1000) {
    const limit = Math.max(1000, Number(maxAgeMs) || 12 * 60 * 1000);
    const now = Date.now();
    const activeStatuses = new Set(['planning', 'running', 'reviewing', 'syncing', 'verifying']);
    let count = 0;
    for (const j of this.jobs || []) {
      if (!j || !activeStatuses.has(j.status)) continue;
      const rawTs = j.updatedAt || j.startedAt || j.createdAt || '';
      const ts = typeof rawTs === 'number' ? rawTs : Date.parse(String(rawTs));
      if (!Number.isFinite(ts)) continue;
      if ((now - ts) <= limit) count += 1;
    }
    return count;
  }

  checkpointActiveJobsForShutdown() {
    const activeStatuses = new Set(['planning', 'running', 'reviewing', 'syncing', 'verifying']);
    const nowIso = new Date().toISOString();
    let checkpointed = 0;
    for (const job of this.jobs || []) {
      if (!job || !activeStatuses.has(job.status)) continue;
      job.lastCheckpointAt = nowIso;
      job.interruptedByRestart = true;
      job.resumable = true;
      checkpointed += 1;
    }
    if (checkpointed > 0) this.saveJobs();
    return checkpointed;
  }

  _reconcileInterruptedJobs() {
    const activeStatuses = new Set(['planning', 'running', 'reviewing', 'syncing', 'verifying']);
    const nowIso = new Date().toISOString();
    let changed = false;
    for (const job of this.jobs) {
      if (!job || !activeStatuses.has(job.status) || this.activeJobIds.has(job.id)) continue;
      const subtasks = Array.isArray(job.subtasks) ? job.subtasks : [];
      const steps = Array.isArray(job.progressSteps) ? job.progressSteps : [];
      const hasRealWork = subtasks.length > 0
        || steps.some((st) => st && st.status === 'done')
        || Boolean(String(job.finalReply || job.output || '').trim())
        || (Array.isArray(job.appliedFiles) && job.appliedFiles.length > 0);
      if (!hasRealWork) {
        job.status = 'cancelled';
        job.expired = true;
        job.interruptedByRestart = false;
        job.resumable = false;
        job.error = '';
        job.finishedAt = job.finishedAt || nowIso;
        for (const st of steps) {
          if (st && (st.status === 'pending' || st.status === 'running')) {
            st.status = 'cancelled';
            st.updatedAt = nowIso;
          }
        }
        this._setWorkflowStage(job, 'done', 'cancelled', 'Expired (0/0 bước)');
        this.updateChatByJobId(job.id, {
          text: '⏹️ Tác vụ chưa chạy bước nào (0/0 bước) — đã tự đóng.',
          meta: { status: 'cancelled', resumable: false, steps }
        });
        changed = true;
        continue;
      }
      job.status = 'error';
      job.error = job.error || 'Bị gián đoạn do khởi động lại máy chủ TunLink';
      job.interruptedByRestart = true;
      job.resumable = true;
      job.finishedAt = job.finishedAt || nowIso;
      for (const sub of job.subtasks || []) {
        if (sub && (sub.status === 'pending' || sub.status === 'running')) {
          sub.status = 'error';
          sub.error = sub.error || 'Bị gián đoạn do khởi động lại';
        }
      }
      if (Array.isArray(job.progressSteps)) {
        for (const st of job.progressSteps) {
          if (st && (st.status === 'pending' || st.status === 'running')) {
            st.status = 'error';
            st.updatedAt = nowIso;
          }
        }
      }
      this._setWorkflowStage(job, 'done', 'error', 'Interrupted');
      this.updateChatByJobId(job.id, {
        text: `❌ Lỗi: ${job.error}`,
        meta: { status: 'error', resumable: true, steps: job.progressSteps || [] }
      });
      changed = true;
    }
    let chatChanged = false;
    for (const msg of this.chatMessages || []) {
      if (!msg || msg.role !== 'assistant' || !activeStatuses.has(String(msg.meta?.status || ''))) continue;
      const linkedJob = msg.jobId ? this.jobs.find((j) => j && j.id === msg.jobId) : null;
      if (linkedJob && activeStatuses.has(linkedJob.status) && this.activeJobIds.has(linkedJob.id)) continue;
      const resolvedStatus = linkedJob?.status && !activeStatuses.has(linkedJob.status)
        ? linkedJob.status
        : 'cancelled';
      const stepFinalStatus = resolvedStatus === 'error' ? 'error' : 'cancelled';
      const nextSteps = Array.isArray(linkedJob?.progressSteps) && linkedJob.progressSteps.length > 0
        ? linkedJob.progressSteps
        : (Array.isArray(msg.meta?.steps) ? msg.meta.steps : []);
      for (const st of nextSteps) {
        if (st && (st.status === 'pending' || st.status === 'running')) {
          st.status = stepFinalStatus;
          st.updatedAt = nowIso;
        }
      }
      msg.meta = {
        ...(msg.meta || {}),
        status: resolvedStatus,
        steps: nextSteps
      };
      if (resolvedStatus === 'error' && linkedJob?.error && !String(msg.text || '').startsWith('❌')) {
        msg.text = `❌ Lỗi: ${linkedJob.error}`;
      } else if (resolvedStatus === 'cancelled' && !String(msg.text || '').startsWith('⏹️')) {
        msg.text = '⏹️ Đã dừng Local AI theo yêu cầu.';
      }
      msg.updatedAt = nowIso;
      chatChanged = true;
    }
    if (chatChanged) saveJsonArray(this.chatPath, this.chatMessages, 800);
    if (changed) this.saveJobs();
  }

  getResumableJobs(conversationId = '') {
    const targetConv = String(conversationId || '').trim();
    return (this.jobs || [])
      .filter((j) => j && j.resumable && !j.resumedByJobId && ['error', 'cancelled', 'warning'].includes(j.status))
      .filter((j) => (Array.isArray(j.subtasks) && j.subtasks.length > 0) || (Array.isArray(j.progressSteps) && j.progressSteps.some((s) => s && s.status === 'done')))
      .filter((j) => !targetConv || (j.conversationId || 'default') === targetConv)
      .slice(0, 10)
      .map((j) => ({
        id: j.id,
        conversationId: j.conversationId || 'default',
        instruction: String(j.instruction || '').slice(0, 180),
        error: String(j.error || ''),
        interruptedByRestart: Boolean(j.interruptedByRestart),
        completedSteps: (j.subtasks || []).filter((s) => s?.status === 'done').length,
        totalSteps: (j.subtasks || []).length,
        finishedAt: j.finishedAt || null
      }));
  }

  async autoResumeInterruptedJobs({ maxCount = 2 } = {}) {
    const candidates = this.getResumableJobs('').filter((j) => j.interruptedByRestart).slice(0, Math.max(1, Number(maxCount) || 2));
    const resumed = [];
    for (const c of candidates) {
      try {
        const out = await this.resumeInterruptedJob(c.id, c.conversationId);
        const orig = this.jobs.find((j) => j && j.id === c.id);
        if (orig) orig.resumedByJobId = out?.job?.id || out?.resumedFromJobId || 'resumed';
        resumed.push({ jobId: c.id, ok: true, result: out });
      } catch (err) {
        resumed.push({ jobId: c.id, ok: false, error: err?.message || String(err) });
      }
    }
    if (resumed.some((r) => r.ok)) this.saveJobs();
    return { ok: true, count: resumed.length, resumed };
  }

  touchJobActivity(job) {
    if (!job) return;
    job.lastActivityAt = new Date().toISOString();
  }

  async _withActiveJobHeartbeat(fn, { intervalMs = 30_000, maxDurationMs = 12 * 60 * 1000 } = {}) {
    const startedAt = Date.now();
    const hb = setInterval(() => {
      if (Date.now() - startedAt > maxDurationMs) {
        clearInterval(hb);
        return;
      }
      if (!this.activeJobIds || this.activeJobIds.size === 0) return;
      for (const id of this.activeJobIds) {
        const job = this.jobs?.find?.((j) => j && j.id === id);
        if (job) this.touchJobActivity(job);
      }
    }, intervalMs);
    hb.unref?.();
    try {
      return await fn();
    } finally {
      clearInterval(hb);
    }
  }

  reapStaleJobs(maxAgeMs = 20 * 60 * 1000, { inactivityMs = 10 * 60 * 1000 } = {}) {
    const activeStatuses = new Set(['planning', 'running', 'reviewing', 'syncing', 'verifying']);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const hardMaxAgeMs = Math.max(maxAgeMs * 3, 60 * 60 * 1000);
    let reaped = 0;
    for (const job of this.jobs) {
      if (!job || !activeStatuses.has(job.status)) continue;
      const inMem = this.activeJobIds.has(job.id);
      const startedMs = new Date(job.startedAt || 0).getTime();
      const lastActMs = new Date(job.lastActivityAt || job.startedAt || 0).getTime();
      const idleTooLong = Number.isFinite(lastActMs) && lastActMs > 0 && nowMs - lastActMs > inactivityMs;
      const hardTimedOut = Number.isFinite(startedMs) && startedMs > 0 && nowMs - startedMs > hardMaxAgeMs;
      if (!inMem || idleTooLong || hardTimedOut) {
        job.status = 'error';
        job.error = hardTimedOut
          ? 'Quá thời gian xử lý tối đa (auto-reaped)'
          : (idleTooLong ? 'Bị treo không có tín hiệu hoạt động mới (auto-reaped)' : 'Phiên job không còn chạy trong bộ nhớ');
        job.resumable = true;
        job.finishedAt = nowIso;
        this.cancelledJobs.add(job.id);
        this.activeJobIds.delete(job.id);
        try { this._jobAbortControllers.get(job.id)?.abort(); } catch {}
        this._jobAbortControllers.delete(job.id);
        if (Array.isArray(job.progressSteps)) {
          for (const st of job.progressSteps) {
            if (st && (st.status === 'pending' || st.status === 'running')) {
              st.status = 'error';
              st.updatedAt = nowIso;
            }
          }
        }
        this._setWorkflowStage(job, 'done', 'error', 'Timeout/Stale');
        try {
          this.updateChatByJobId(job.id, {
            text: `❌ Lỗi: ${job.error}`,
            meta: { status: 'error', resumable: true, steps: job.progressSteps || [] }
          });
        } catch {}
        try { this.onJobFinished?.(job); } catch {}
        reaped++;
      }
    }
    if (reaped > 0) this.saveJobs();
    return reaped;
  }

  async resumeInterruptedJob(jobId = '', conversationId = '') {
    let prev = null;
    if (jobId) {
      prev = this.jobs.find((j) => j && j.id === jobId) || null;
    } else if (conversationId) {
      prev = this.jobs.find((j) => j && (j.conversationId || 'default') === conversationId && ['error', 'cancelled', 'warning'].includes(j.status)) || null;
    }
    if (!prev) {
      throw new Error('Không tìm thấy tác vụ bị gián đoạn để tiếp tục.');
    }
    const doneSubs = (prev.subtasks || []).filter((s) => s && s.status === 'done');
    const pendingSubs = (prev.subtasks || []).filter((s) => s && s.status !== 'done');
    const checkpointLines = [];
    if (doneSubs.length > 0) {
      checkpointLines.push('## Checkpoint các bước đã hoàn thành (KHÔNG làm lại):');
      for (const ds of doneSubs.slice(0, 12)) {
        checkpointLines.push(`- ✅ ${ds.title}: ${String(ds.output || 'Đã xong').replace(/\s+/g, ' ').slice(0, 260)}`);
      }
    }
    if (pendingSubs.length > 0) {
      checkpointLines.push('## Các bước còn dang dở cần tiếp tục hoàn thành:');
      for (const ps of pendingSubs.slice(0, 12)) {
        checkpointLines.push(`- ⏳ ${ps.title}${ps.error ? ` (lỗi cũ: ${String(ps.error).slice(0, 140)})` : ''}`);
      }
    }
    const resumeInstruction = [
      `Tiếp tục hoàn thành công việc từ checkpoint cũ (không bỏ dở):`,
      String(prev.instruction || '').trim().slice(0, 2400),
      checkpointLines.length > 0 ? `\n${checkpointLines.join('\n')}` : '',
      prev.finalSummary ? `\n## Kết quả dang dở trước đó:\n${String(prev.finalSummary).slice(-1200)}` : ''
    ].filter(Boolean).join('\n');
    if (typeof this.submitChatMessage === 'function') {
      return await this.submitChatMessage({
        text: resumeInstruction,
        conversationId: prev.conversationId || conversationId || undefined,
        projectId: prev.projectId || undefined,
        hostNodeId: prev.hostNodeId || undefined,
        leadAi: prev.leadAi || undefined,
        resumedFromJobId: prev.id
      });
    }
    return { ok: true, resumedFromJobId: prev.id, resumeInstruction, completedCount: doneSubs.length, pendingCount: pendingSubs.length };
  }

  _setWorkflowStage(job, stageId, status, detail = '') {
    if (!job?.workflow?.stages) return;
    const stage = job.workflow.stages.find((s) => s.id === stageId);
    if (!stage) return;
    stage.status = status;
    if (detail) stage.detail = String(detail).slice(0, 160);
    stage.updatedAt = new Date().toISOString();
  }

  pushJobStep(job, stepId, title, status = 'running', detail = '') {
    if (!job) return [];
    if (!Array.isArray(job.progressSteps)) job.progressSteps = [];
    const now = new Date().toISOString();
    const idx = job.progressSteps.findIndex((s) => s.id === stepId);
    const entry = {
      id: stepId,
      title: String(title || '').slice(0, 140),
      status,
      detail: String(detail || '').slice(0, 200),
      updatedAt: now
    };
    if (idx >= 0) job.progressSteps[idx] = { ...job.progressSteps[idx], ...entry };
    else job.progressSteps.push(entry);
    this.touchJobActivity(job);
    return job.progressSteps;
  }

  upsertJobDownload(job, dlEntry) {
    if (!job || !dlEntry) return;
    if (!Array.isArray(job.downloads)) job.downloads = [];
    const id = String(dlEntry.id || dlEntry.label || `dl-${job.downloads.length + 1}`);
    const entry = {
      id,
      kind: dlEntry.kind || 'download',
      label: String(dlEntry.label || 'Đang tải...').slice(0, 140),
      nodeName: dlEntry.nodeName || '',
      url: dlEntry.url || '',
      destPath: dlEntry.destPath || '',
      percent: dlEntry.percent === null || dlEntry.percent === undefined ? null : Math.min(100, Math.max(0, Number(dlEntry.percent) || 0)),
      downloadedBytes: Number(dlEntry.downloadedBytes) || 0,
      totalBytes: Number(dlEntry.totalBytes) || 0,
      speedBytesPerSec: Number(dlEntry.speedBytesPerSec) || 0,
      speedText: dlEntry.speedText || '',
      etaSeconds: dlEntry.etaSeconds === null || dlEntry.etaSeconds === undefined ? null : Number(dlEntry.etaSeconds),
      etaText: dlEntry.etaText || '',
      status: dlEntry.status || 'downloading',
      detail: String(dlEntry.detail || '').slice(0, 180),
      updatedAt: dlEntry.updatedAt || new Date().toISOString()
    };
    const idx = job.downloads.findIndex((d) => d.id === id);
    if (idx >= 0) job.downloads[idx] = { ...job.downloads[idx], ...entry };
    else job.downloads.push(entry);
    this.touchJobActivity(job);

    const now = Date.now();
    const isTerminal = entry.status === 'done' || entry.status === 'error';
    if (isTerminal || !this._lastDlChatSyncAt || now - this._lastDlChatSyncAt >= 450) {
      this._lastDlChatSyncAt = now;
      const msg = this.chatMessages.find((m) => m.jobId === job.id && m.role === 'assistant');
      if (msg) {
        msg.meta = {
          ...(msg.meta || {}),
          downloads: job.downloads.map((d) => ({ ...d })),
          steps: job.progressSteps || msg.meta?.steps || []
        };
        msg.updatedAt = new Date().toISOString();
        if (isTerminal) {
          saveJsonArray(this.chatPath, this.chatMessages, 800);
        }
      }
    }
  }

  getActiveDownloads() {
    const out = [];
    const seen = new Set();
    const activeJobStates = new Set(['planning', 'running', 'reviewing', 'syncing', 'verifying']);
    const now = Date.now();
    for (const job of this.jobs || []) {
      if (!job || !Array.isArray(job.downloads)) continue;
      const jobIsActive = activeJobStates.has(job.status);
      for (const dl of job.downloads) {
        if (!dl) continue;
        const ageMs = now - Date.parse(dl.updatedAt || 0);
        const include = dl.status === 'downloading' ? ageMs < 600000 : (jobIsActive && ageMs < 15000);
        if (!include || seen.has(dl.id)) continue;
        seen.add(dl.id);
        out.push({ ...dl, jobId: job.id, conversationId: job.conversationId || DEFAULT_CONVERSATION_ID });
      }
    }
    return out;
  }

  cancelJob(jobId) {
    const job = this.getJob(jobId);
    if (!job) throw new Error('Không tìm thấy Workflow / Job.');
    this.cancelledJobs.add(job.id);
    const abortCtrl = this._jobAbortControllers.get(job.id);
    if (abortCtrl) {
      try { abortCtrl.abort(); } catch {}
      this._jobAbortControllers.delete(job.id);
    }
    if (job.workflow) job.workflow.cancelled = true;
    for (const sub of job.subtasks || []) {
      if (sub.status === 'pending' || sub.status === 'running') {
        sub.status = 'cancelled';
        sub.error = 'Đã dừng theo yêu cầu người dùng';
      }
    }
    if (Array.isArray(job.progressSteps)) {
      for (const st of job.progressSteps) {
        if (st.status === 'pending' || st.status === 'running') {
          st.status = 'cancelled';
          st.updatedAt = new Date().toISOString();
        }
      }
    }
    this._setWorkflowStage(job, 'execute', 'cancelled');
    this._setWorkflowStage(job, 'done', 'cancelled');
    this.activeJobIds.delete(job.id);
    job.status = 'cancelled';
    job.resumable = false;
    job.finishedAt = new Date().toISOString();
    job.finalSummary = '⏹️ Đã dừng Local AI theo yêu cầu.';
    this.saveJobs();
    this.updateChatByJobId(job.id, {
      text: '⏹️ Đã dừng Local AI theo yêu cầu.',
      meta: { status: 'cancelled', steps: job.progressSteps || [] }
    });
    return job;
  }

  cancelActiveJobsInConversation(conversationId = '') {
    const targetConv = String(conversationId || '').trim();
    const activeStatuses = new Set(['planning', 'running', 'reviewing', 'syncing', 'verifying']);
    const stoppedJobIds = [];
    for (const job of this.jobs) {
      if (!job || !activeStatuses.has(job.status)) continue;
      if (targetConv && (job.conversationId || DEFAULT_CONVERSATION_ID) !== targetConv) continue;
      try {
        this.cancelJob(job.id);
        stoppedJobIds.push(job.id);
      } catch {}
    }
    const nowIso = new Date().toISOString();
    let chatChanged = false;
    for (const msg of this.chatMessages || []) {
      if (!msg || msg.role !== 'assistant' || !activeStatuses.has(String(msg.meta?.status || ''))) continue;
      if (targetConv && (msg.conversationId || DEFAULT_CONVERSATION_ID) !== targetConv) continue;
      const linkedJob = msg.jobId ? this.jobs.find((j) => j && j.id === msg.jobId) : null;
      if (linkedJob) {
        try {
          this.cancelJob(linkedJob.id);
          if (!stoppedJobIds.includes(linkedJob.id)) stoppedJobIds.push(linkedJob.id);
        } catch {}
        continue;
      }
      const nextSteps = Array.isArray(msg.meta?.steps) ? msg.meta.steps : [];
      for (const st of nextSteps) {
        if (st && (st.status === 'pending' || st.status === 'running')) {
          st.status = 'cancelled';
          st.updatedAt = nowIso;
        }
      }
      msg.text = '⏹️ Đã dừng Local AI theo yêu cầu.';
      msg.meta = {
        ...(msg.meta || {}),
        status: 'cancelled',
        steps: nextSteps
      };
      msg.updatedAt = nowIso;
      chatChanged = true;
      stoppedJobIds.push(msg.jobId || msg.id);
    }
    if (chatChanged) saveJsonArray(this.chatPath, this.chatMessages, 800);
    return stoppedJobIds;
  }

  /**
   * Cancels all active Swarm/Chat jobs currently assigned to a specific node ID.
   * @param {string} nodeId
   * @returns {string[]}
   */
  cancelActiveJobsForNode(nodeId = '') {
    const targetNodeId = String(nodeId || '').trim();
    const selfNodeId = String(this.getConfig?.()?.nodeId || '').trim();
    const activeStatuses = new Set(['planning', 'running', 'reviewing', 'syncing', 'verifying']);
    const stoppedJobIds = [];
    for (const job of this.jobs) {
      if (!job || !activeStatuses.has(job.status)) continue;
      const matchesNode =
        !targetNodeId ||
        job.leadAi?.nodeId === targetNodeId ||
        job.targetNodeId === targetNodeId ||
        (Array.isArray(job.subtasks) && job.subtasks.some((s) => s && s.nodeId === targetNodeId && (s.status === 'running' || s.status === 'pending'))) ||
        (selfNodeId && targetNodeId === selfNodeId && !job.leadAi?.nodeId && !(Array.isArray(job.subtasks) && job.subtasks.some((s) => s?.nodeId)));
      if (!matchesNode) continue;
      try {
        this.cancelJob(job.id);
        stoppedJobIds.push(job.id);
      } catch {}
    }
    return stoppedJobIds;
  }

  async retrySubtask(jobId, subtaskId, { targetNodeId = '' } = {}) {
    const job = this.getJob(jobId);
    if (!job) throw new Error('Không tìm thấy Workflow / Job.');
    const sub = (job.subtasks || []).find((s) => s.id === subtaskId);
    if (!sub) throw new Error(`Không tìm thấy việc con "${subtaskId}".`);

    const cfg = this.getConfig() || {};
    const allNodes = await this.getLinkedNodes();
    const targetSwarmId = job.swarmId || getActiveSwarmId(cfg);
    const hasSwarms = Boolean(cfg.swarms && typeof cfg.swarms === 'object' && Object.keys(cfg.swarms).length > 0);
    const nodes = hasSwarms ? allNodes.filter((n) => n && isNodeInSwarm(cfg, n.nodeId, targetSwarmId, { includeKnownPeers: true })) : allNodes;
    const roster = buildAiRoster(nodes);

    if (targetNodeId && targetNodeId !== sub.targetNodeId) {
      const picked = roster.find((r) => r.nodeId === targetNodeId);
      if (!picked) throw new Error('Máy được chọn không nằm trong Swarm của job này.');
      sub.targetNodeId = picked.nodeId;
      sub.targetNodeName = picked.nodeName;
      if (sub.engine === 'local-ai' && isLocalCapableRosterNode(picked) && picked.models.length > 0) {
        sub.model = picked.activeModel || picked.models[0];
        if (!picked.ollamaAvailable) {
          sub.engine = picked.splashAvailable ? 'splash' : (picked.omlxAvailable ? 'omlx' : (picked.lmstudioAvailable ? 'lmstudio' : (picked.unslothAvailable ? 'unsloth' : sub.engine)));
        }
      }
    }

    sub.status = 'running';
    sub.error = null;
    this.saveJobs();

    let projectTree = [];
    if (job.hostNodeId && job.projectId) {
      try {
        const treeInfo = await this.hostGetTree(job.hostNodeId, job.projectId);
        projectTree = treeInfo.files || [];
      } catch {}
    }

    const contextPaths = Array.from(new Set([...(sub.readFiles || []), ...(sub.targetFiles || [])]));
    let filesContext = [];
    if (job.hostNodeId && job.projectId && contextPaths.length > 0) {
      try {
        filesContext = await this.hostReadFiles(job.hostNodeId, job.projectId, contextPaths);
      } catch {}
    }

    try {
      const workerRes = await this.dispatchWorkerSubtask({
        targetNodeId: sub.targetNodeId,
        engine: sub.engine,
        model: sub.model,
        command: sub.command || '',
        instruction: isShellEngine(sub) ? (sub.command || sub.instruction) : sub.instruction,
        projectTree,
        filesContext,
        targetFiles: sub.targetFiles,
        actions: sub.actions || null,
        leadAi: job.leadAi
      });
      sub.output = workerRes.output || '(Hoàn tất)';
      if (Array.isArray(workerRes.commandOutputs)) sub.commandOutputs = workerRes.commandOutputs;
      if (typeof workerRes.exitCode === 'number') sub.exitCode = workerRes.exitCode;
      if (typeof workerRes.stdout === 'string') sub.stdout = workerRes.stdout;
      if (typeof workerRes.stderr === 'string') sub.stderr = workerRes.stderr;
      sub.durationMs = workerRes.durationMs || 0;
      sub.status = workerRes.ok === false ? 'error' : 'done';
      if (sub.status === 'error') {
        sub.error = workerRes.error || sub.stderr || sub.output || `exit ${sub.exitCode ?? 1}`;
      }
      if (Array.isArray(workerRes.patches) && workerRes.patches.length > 0 && job.hostNodeId && job.projectId) {
        sub.patchesCount = workerRes.patches.length;
        sub.modifiedFiles = workerRes.patches.map((p) => p.path);
        const applyRes = await this.hostApplyPatches(job.hostNodeId, job.projectId, workerRes.patches);
        job.appliedFiles = Array.from(new Set([...(job.appliedFiles || []), ...(applyRes.applied || [])]));
        if (applyRes.git) job.git = applyRes.git;
      }
      const termSet = new Set(['done', 'warning', 'error', 'failed', 'cancelled']);
      if (job.subtasks.length > 0 && job.subtasks.every((s) => termSet.has(String(s?.status || '')))) {
        const doneCnt = job.subtasks.filter((s) => s.status === 'done').length;
        const warnCnt = job.subtasks.filter((s) => s.status === 'warning').length;
        const errCnt = job.subtasks.filter((s) => s.status === 'error' || s.status === 'failed').length;
        const nextStatus = doneCnt === 0 && warnCnt === 0 && errCnt > 0
          ? 'error'
          : (errCnt > 0 || warnCnt > 0 ? 'warning' : 'done');
        job.status = nextStatus;
        job.finishedAt = new Date().toISOString();
        this._setWorkflowStage(job, 'done', nextStatus === 'error' ? 'error' : 'done');
        this.updateChatByJobId(job.id, { meta: { status: nextStatus } });
      }
      this.saveJobs();
      return { ok: true, job, subtask: sub };
    } catch (err) {
      sub.status = 'error';
      sub.error = err.message;
      sub.output = `Lỗi: ${err.message}`;
      this.saveJobs();
      throw err;
    }
  }

  setSwarmAlliance(swarmAlliance) {
    this.swarmAlliance = swarmAlliance || null;
  }

  _ensureDefaultConversation() {
    let dirty = false;
    for (const m of this.chatMessages) {
      if (!m.conversationId) {
        m.conversationId = DEFAULT_CONVERSATION_ID;
        dirty = true;
      }
    }
    if (dirty) saveJsonArray(this.chatPath, this.chatMessages, 800);

    if (!this.conversations.some((c) => c.id === DEFAULT_CONVERSATION_ID) && (this.conversations.length === 0 || this.chatMessages.some((m) => m.conversationId === DEFAULT_CONVERSATION_ID))) {
      const now = new Date().toISOString();
      this.conversations.push({
        id: DEFAULT_CONVERSATION_ID,
        title: 'Hội thoại chung',
        workspaceKey: '',
        hostNodeId: '',
        projectId: '',
        createdAt: now,
        updatedAt: now
      });
      saveJsonArray(this.conversationsPath, this.conversations, 200);
    }
  }

  _normalizeAndGroupConversations() {
    let convsDirty = false;
    let msgsDirty = false;

    const parseWsKey = (wsKey) => {
      const s = String(wsKey || '').trim();
      if (!s) return { hostNodeId: '', projectId: '' };
      const idx = s.indexOf(':');
      if (idx <= 0 || idx === s.length - 1) return { hostNodeId: '', projectId: '' };
      return { hostNodeId: s.slice(0, idx), projectId: s.slice(idx + 1) };
    };

    for (const c of this.conversations) {
      if (!c) continue;
      let cleanHost = String(c.hostNodeId || '').trim();
      let cleanProj = String(c.projectId || '').trim();
      let wsKey = makeWorkspaceKey(cleanHost, cleanProj);

      if (!wsKey && c.workspaceKey) {
        const parsed = parseWsKey(c.workspaceKey);
        if (parsed.hostNodeId && parsed.projectId) {
          cleanHost = parsed.hostNodeId;
          cleanProj = parsed.projectId;
          wsKey = makeWorkspaceKey(cleanHost, cleanProj);
          convsDirty = true;
        }
      }

      if (c.workspaceKey !== wsKey || c.hostNodeId !== (cleanProj ? cleanHost : '') || c.projectId !== cleanProj) {
        c.workspaceKey = wsKey;
        c.hostNodeId = cleanProj ? cleanHost : '';
        c.projectId = cleanProj;
        convsDirty = true;
      }

      const defaults = [
        ['pinned', Boolean(c.pinned)],
        ['pinnedAt', c.pinned ? (c.pinnedAt || c.updatedAt || c.createdAt || null) : null],
        ['starred', Boolean(c.starred)],
        ['archived', Boolean(c.archived)],
        ['archivedAt', c.archived ? (c.archivedAt || c.updatedAt || null) : null],
        ['titleLockedByUser', Boolean(c.titleLockedByUser)],
        ['titleSource', c.titleSource || 'default'],
        ['projectName', String(c.projectName || '')],
        ['nodeName', String(c.nodeName || '')]
      ];
      for (const [k, v] of defaults) {
        if (c[k] !== v) {
          c[k] = v;
          convsDirty = true;
        }
      }
    }

    // Bind non-default ungrouped conversations if all their project-tagged messages belong to one project
    for (const c of this.conversations) {
      if (!c || c.id === DEFAULT_CONVERSATION_ID || c.workspaceKey) continue;
      const taggedKeys = new Set();
      for (const m of this.chatMessages) {
        if ((m.conversationId || DEFAULT_CONVERSATION_ID) !== c.id) continue;
        const wk = makeWorkspaceKey(m.meta?.hostNodeId, m.meta?.projectId);
        if (wk) taggedKeys.add(wk);
      }
      if (taggedKeys.size === 1) {
        const [onlyKey] = Array.from(taggedKeys);
        const parsed = parseWsKey(onlyKey);
        if (parsed.hostNodeId && parsed.projectId) {
          c.hostNodeId = parsed.hostNodeId;
          c.projectId = parsed.projectId;
          c.workspaceKey = onlyKey;
          convsDirty = true;
        }
      }
    }

    // Partition legacy conv-default messages that carry meta.hostNodeId + meta.projectId into per-project conversations
    const legacyBuckets = new Map();
    for (const m of this.chatMessages) {
      if ((m.conversationId || DEFAULT_CONVERSATION_ID) !== DEFAULT_CONVERSATION_ID) continue;
      const wk = makeWorkspaceKey(m.meta?.hostNodeId, m.meta?.projectId);
      if (!wk) continue;
      if (!legacyBuckets.has(wk)) legacyBuckets.set(wk, []);
      legacyBuckets.get(wk).push(m);
    }

    for (const [wk, bucketMsgs] of legacyBuckets.entries()) {
      const parsed = parseWsKey(wk);
      if (!parsed.hostNodeId || !parsed.projectId) continue;

      let targetConv = this.conversations.find((c) => c.workspaceKey === wk && !c.archived);
      if (!targetConv) {
        targetConv = this.conversations.find((c) => c.workspaceKey === wk);
      }
      if (!targetConv) {
        const firstSubstantive = bucketMsgs.find((m) => m.role === 'user' && !isLowInfoTitle(buildCleanHeuristicTitle(m.text)))
          || bucketMsgs.find((m) => m.role === 'user');
        const derivedTitle = firstSubstantive ? buildCleanHeuristicTitle(firstSubstantive.text) : '';
        const firstAt = bucketMsgs[0]?.createdAt || new Date().toISOString();
        const lastAt = bucketMsgs[bucketMsgs.length - 1]?.updatedAt || bucketMsgs[bucketMsgs.length - 1]?.createdAt || firstAt;
        targetConv = {
          id: `conv-${crypto.randomBytes(5).toString('hex')}`,
          title: derivedTitle || `Dự án ${parsed.projectId}`,
          workspaceKey: wk,
          hostNodeId: parsed.hostNodeId,
          projectId: parsed.projectId,
          projectName: '',
          nodeName: '',
          pinned: false,
          pinnedAt: null,
          starred: false,
          archived: false,
          archivedAt: null,
          titleLockedByUser: false,
          titleSource: derivedTitle ? 'auto-heuristic' : 'default',
          createdAt: firstAt,
          updatedAt: lastAt
        };
        this.conversations.unshift(targetConv);
        convsDirty = true;
      }

      for (const m of bucketMsgs) {
        m.conversationId = targetConv.id;
        msgsDirty = true;
      }
      const lastMsgAt = bucketMsgs[bucketMsgs.length - 1]?.updatedAt || bucketMsgs[bucketMsgs.length - 1]?.createdAt;
      if (lastMsgAt && new Date(lastMsgAt).getTime() > new Date(targetConv.updatedAt || 0).getTime()) {
        targetConv.updatedAt = lastMsgAt;
        convsDirty = true;
      }
    }

    // Repair broken Daily Task wrapper titles or empty generic titles that already have messages
    for (const c of this.conversations) {
      if (!c || c.titleLockedByUser) continue;
      const isBrokenDaily = /^-\s*hoàn cảnh kích hoạt\s*:/i.test(String(c.title || '').trim());
      if (!isBrokenDaily && !isGenericConversationTitle(c.title)) continue;
      const convUsers = this.chatMessages.filter((m) => (m.conversationId || DEFAULT_CONVERSATION_ID) === c.id && m.role === 'user');
      if (convUsers.length === 0) continue;
      const bestMsg = convUsers.find((m) => !isLowInfoTitle(buildCleanHeuristicTitle(m.text))) || convUsers[0];
      const repaired = buildCleanHeuristicTitle(bestMsg?.text || '');
      if (repaired && repaired !== c.title) {
        c.title = repaired;
        c.titleSource = 'auto-heuristic';
        c.titleUpdatedAt = new Date().toISOString();
        convsDirty = true;
      }
    }

    // Backfill profileSlug, profile_id and is_shared_with_project on legacy conversations non-destructively
    for (const c of this.conversations) {
      if (!c) continue;
      const normProf = normalizeProfileSlug(c.profileSlug || c.profile_id || 'default') || 'default';
      if (c.profileSlug !== normProf) {
        c.profileSlug = normProf;
        convsDirty = true;
      }
      if (c.profile_id !== normProf) {
        c.profile_id = normProf;
        convsDirty = true;
      }
      if (typeof c.is_shared_with_project !== 'boolean') {
        c.is_shared_with_project = false;
        convsDirty = true;
      }
    }

    // Prune orphan 0-message conversations on startup so sidebar stays clean
    const pruneRes = dedupeAndPruneEmptyConversations(this.conversations, this.chatMessages);
    if (pruneRes.prunedIds.length > 0) {
      this.conversations = pruneRes.conversations;
      convsDirty = true;
    }

    if (convsDirty) saveJsonArray(this.conversationsPath, this.conversations, 200);
    if (msgsDirty) saveJsonArray(this.chatPath, this.chatMessages, 800);
  }

  getConversations({ workspaceKey = null, includeArchived = true, includeEmpty = false, includeConversationId = '', profileSlug = '', profileId = '', strictProfile = false, lockedProfiles = null } = {}) {
    const counts = new Map();
    const previews = new Map();
    for (const m of this.chatMessages) {
      const cid = m.conversationId || DEFAULT_CONVERSATION_ID;
      counts.set(cid, (counts.get(cid) || 0) + 1);
      previews.set(cid, String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 80));
    }
    const rawProfile = profileSlug || profileId || '';
    const targetProfile = rawProfile ? (normalizeProfileSlug(rawProfile) || 'default') : '';
    const list = (this.conversations || [])
      .filter((c) => workspaceKey === null || (c.workspaceKey || '') === workspaceKey)
      .filter((c) => includeArchived || !c.archived)
      .filter((c) => includeEmpty || (counts.get(c.id) || 0) > 0 || Boolean(c.pinned) || Boolean(c.starred) || (includeConversationId && c.id === includeConversationId))
      .filter((c) => {
        const cProf = normalizeProfileSlug(c.profileSlug || c.profile_id || 'default') || 'default';
        const isShared = Boolean(c.is_shared_with_project);
        if (!isShared && lockedProfiles instanceof Set && lockedProfiles.has(cProf)) {
          return false;
        }
        if (targetProfile) {
          return strictProfile ? (cProf === targetProfile) : (cProf === targetProfile || isShared);
        }
        return true;
      })
      .map((c) => {
        const cProf = normalizeProfileSlug(c.profileSlug || c.profile_id || 'default') || 'default';
        return {
          ...c,
          workspaceKey: c.workspaceKey || makeWorkspaceKey(c.hostNodeId, c.projectId),
          profileSlug: cProf,
          profile_id: cProf,
          is_shared_with_project: Boolean(c.is_shared_with_project),
          pinned: Boolean(c.pinned),
          pinnedAt: c.pinned ? (c.pinnedAt || c.updatedAt || c.createdAt || null) : null,
          starred: Boolean(c.starred),
          unread: Boolean(c.unread),
          suggestedProject: c.workspaceKey ? null : (c.suggestedProject || null),
          archived: Boolean(c.archived),
          archivedAt: c.archived ? (c.archivedAt || null) : null,
          titleLockedByUser: Boolean(c.titleLockedByUser),
          titleSource: c.titleSource || 'default',
          projectName: c.projectName || '',
          nodeName: c.nodeName || '',
          messageCount: counts.get(c.id) || 0,
          preview: previews.get(c.id) || ''
        };
      })
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        const ta = new Date((a.pinned ? a.pinnedAt : null) || a.updatedAt || a.createdAt || 0).getTime();
        const tb = new Date((b.pinned ? b.pinnedAt : null) || b.updatedAt || b.createdAt || 0).getTime();
        return tb - ta;
      });
    return list;
  }

  createConversation({ hostNodeId = '', projectId = '', title = '', projectName = '', nodeName = '', profileSlug = '', profileId = '', isSharedWithProject = false } = {}) {
    const now = new Date().toISOString();
    const cleanHost = String(hostNodeId || '').trim();
    const cleanProj = String(projectId || '').trim();
    const cleanProfile = normalizeProfileSlug(profileSlug || profileId || 'default') || 'default';
    const workspaceKey = makeWorkspaceKey(cleanHost, cleanProj);
    const cleanTitle = String(title || '').trim().slice(0, 90);
    const isCustomTitle = Boolean(cleanTitle && !isGenericConversationTitle(cleanTitle));
    if (!isCustomTitle) {
      const existingEmpty = this.conversations.find((c) => {
        if (!c || c.archived) return false;
        if ((c.workspaceKey || '') !== workspaceKey) return false;
        const cProf = normalizeProfileSlug(c.profileSlug || c.profile_id || 'default') || 'default';
        if (cProf !== cleanProfile) return false;
        return !this.chatMessages.some((m) => (m.conversationId || DEFAULT_CONVERSATION_ID) === c.id);
      });
      if (existingEmpty) {
        return { ...existingEmpty, messageCount: 0, preview: '' };
      }
    }
    const conv = {
      id: `conv-${crypto.randomBytes(5).toString('hex')}`,
      title: cleanTitle || 'Hội thoại mới',
      workspaceKey,
      profileSlug: cleanProfile,
      profile_id: cleanProfile,
      is_shared_with_project: Boolean(isSharedWithProject),
      hostNodeId: cleanProj ? cleanHost : '',
      projectId: cleanProj,
      projectName: cleanProj ? String(projectName || '').trim() : '',
      nodeName: cleanProj ? String(nodeName || '').trim() : '',
      pinned: false,
      pinnedAt: null,
      starred: false,
      archived: false,
      archivedAt: null,
      titleLockedByUser: false,
      titleSource: isCustomTitle ? 'manual' : 'default',
      createdAt: now,
      updatedAt: now
    };
    this.conversations.unshift(conv);
    saveJsonArray(this.conversationsPath, this.conversations, 200);
    return { ...conv, messageCount: 0, preview: '' };
  }

  renameConversation(conversationId, title, { manual = true } = {}) {
    const conv = this.conversations.find((c) => c.id === conversationId);
    if (!conv) throw new Error('Không tìm thấy hội thoại.');
    const clean = String(title || '').trim().slice(0, 90);
    if (!clean) throw new Error('Tên hội thoại không được để trống.');
    const now = new Date().toISOString();
    conv.title = clean;
    conv.titleLockedByUser = Boolean(manual);
    conv.titleSource = manual ? 'manual' : (conv.titleSource || 'auto-ai');
    conv.titleUpdatedAt = now;
    conv.updatedAt = now;
    saveJsonArray(this.conversationsPath, this.conversations, 200);
    return conv;
  }

  updateConversationMeta(conversationId, patch = {}) {
    const conv = this.conversations.find((c) => c.id === conversationId);
    if (!conv) throw new Error('Không tìm thấy hội thoại.');
    const now = new Date().toISOString();
    if (typeof patch.pinned === 'boolean') {
      conv.pinned = patch.pinned;
      conv.pinnedAt = patch.pinned ? now : null;
    }
    if (typeof patch.starred === 'boolean') {
      conv.starred = patch.starred;
    }
    if (typeof patch.unread === 'boolean') {
      conv.unread = patch.unread;
    }
    if (typeof patch.dismissSuggestedProjectId === 'string' && patch.dismissSuggestedProjectId.trim()) {
      const dId = patch.dismissSuggestedProjectId.trim();
      const prev = Array.isArray(conv.dismissedProjectSuggestions) ? conv.dismissedProjectSuggestions : [];
      if (!prev.includes(dId)) conv.dismissedProjectSuggestions = [...prev, dId];
      if (conv.suggestedProject?.projectId === dId) conv.suggestedProject = null;
      conv.updatedAt = now;
    }
    if (typeof patch.archived === 'boolean') {
      conv.archived = patch.archived;
      conv.archivedAt = patch.archived ? now : null;
    }
    if (typeof patch.is_shared_with_project === 'boolean' || typeof patch.isSharedWithProject === 'boolean') {
      conv.is_shared_with_project = typeof patch.is_shared_with_project === 'boolean'
        ? patch.is_shared_with_project
        : patch.isSharedWithProject;
      conv.updatedAt = now;
    }
    if (typeof patch.profile_id === 'string' && patch.profile_id.trim()) {
      conv.profile_id = patch.profile_id.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '') || 'default';
      conv.updatedAt = now;
    }
    if (typeof patch.title === 'string' && patch.title.trim()) {
      conv.title = patch.title.trim().slice(0, 90);
      conv.titleLockedByUser = true;
      conv.titleSource = 'manual';
      conv.titleUpdatedAt = now;
      conv.updatedAt = now;
    }
    saveJsonArray(this.conversationsPath, this.conversations, 200);
    return conv;
  }

  moveConversation(conversationId, { hostNodeId = '', projectId = '', projectName = '', nodeName = '' } = {}) {
    const conv = this.conversations.find((c) => c.id === conversationId);
    if (!conv) throw new Error('Không tìm thấy hội thoại.');
    const cleanHost = String(hostNodeId || '').trim();
    const cleanProj = String(projectId || '').trim();
    const wsKey = makeWorkspaceKey(cleanHost, cleanProj);
    conv.hostNodeId = cleanProj ? cleanHost : '';
    conv.projectId = cleanProj;
    conv.workspaceKey = wsKey;
    conv.projectName = cleanProj ? String(projectName || '').trim() : '';
    conv.nodeName = cleanProj ? String(nodeName || '').trim() : '';
    if (cleanProj) conv.suggestedProject = null;
    conv.updatedAt = new Date().toISOString();
    saveJsonArray(this.conversationsPath, this.conversations, 200);
    return conv;
  }

  forkConversation(conversationId, { profileSlug = '' } = {}) {
    const src = this.conversations.find((c) => c.id === conversationId);
    if (!src) throw new Error('Không tìm thấy hội thoại để rẽ nhánh.');
    const now = new Date().toISOString();
    const forkId = `conv-${crypto.randomBytes(5).toString('hex')}`;
    const cProf = normalizeProfileSlug(profileSlug || src.profileSlug || src.profile_id || 'default') || 'default';
    const forked = {
      ...src,
      id: forkId,
      title: `${String(src.title || 'Hội thoại').slice(0, 80)} (Nhánh)`,
      profileSlug: cProf,
      profile_id: cProf,
      pinned: false,
      pinnedAt: null,
      archived: false,
      archivedAt: null,
      titleLockedByUser: false,
      createdAt: now,
      updatedAt: now
    };
    const srcMsgs = this.chatMessages.filter((m) => (m.conversationId || DEFAULT_CONVERSATION_ID) === conversationId);
    const clonedMsgs = srcMsgs.map((m) => ({
      ...m,
      id: `msg-${crypto.randomBytes(5).toString('hex')}`,
      conversationId: forkId,
      jobId: ''
    }));
    this.conversations.unshift(forked);
    this.chatMessages.push(...clonedMsgs);
    saveJsonArray(this.conversationsPath, this.conversations, 200);
    saveJsonArray(this.chatPath, this.chatMessages, 800);
    return { ...forked, messageCount: clonedMsgs.length, preview: String(clonedMsgs[clonedMsgs.length - 1]?.text || '').slice(0, 80) };
  }

  exportConversationMarkdown(conversationId) {
    const conv = this.conversations.find((c) => c.id === conversationId);
    if (!conv) throw new Error('Không tìm thấy hội thoại.');
    const msgs = this.chatMessages.filter((m) => (m.conversationId || DEFAULT_CONVERSATION_ID) === conversationId);
    const projectLabel = conv.projectName || conv.projectId || 'Ngoài dự án (Theo máy)';
    const lines = [
      `# ${conv.title || 'Hội thoại TunLink'}`,
      '',
      `- **Dự án:** ${projectLabel}${conv.nodeName ? ` (${conv.nodeName})` : ''}`,
      `- **ID:** \`${conv.id}\``,
      `- **Cập nhật:** ${conv.updatedAt || conv.createdAt || ''}`,
      `- **Số tin nhắn:** ${msgs.length}`,
      '',
      '---',
      ''
    ];
    for (const m of msgs) {
      const roleLabel = m.role === 'user' ? `👤 ${m.sender || 'Bạn'}` : `🤖 ${m.sender || 'AI'}`;
      const ts = m.createdAt ? ` *(${m.createdAt})*` : '';
      lines.push(`### ${roleLabel}${ts}`, '', String(m.text || '').trim(), '');
    }
    const slug = String(conv.title || 'hoi-thoai')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || conv.id;
    return {
      ok: true,
      id: conv.id,
      title: conv.title,
      filename: `${slug}.md`,
      messageCount: msgs.length,
      markdown: lines.join('\n')
    };
  }

  _pickTitleAiTarget(preferredLead = null, roster = null) {
    const list = Array.isArray(roster) ? roster : [];
    const usable = (cand) => {
      if (!cand || !cand.nodeId) return false;
      if (cand.engine === 'external-api' || cand.engine === 'local-ai') return true;
      return ['agy', 'claude', 'codex', 'gemini', 'opencode'].includes(cand.engine);
    };
    if (preferredLead && preferredLead.nodeId && preferredLead.nodeId !== '__auto__' && usable(preferredLead)) {
      return preferredLead;
    }
    const scoreRosterNode = (r) => {
      const pairs = [];
      for (const m of Array.isArray(r.splashModels) ? r.splashModels : []) pairs.push({ engine: 'splash', model: m, bonus: 18 });
      for (const m of Array.isArray(r.omlxModels) ? r.omlxModels : []) pairs.push({ engine: 'omlx', model: m, bonus: 18 });
      for (const m of Array.isArray(r.strataModels) ? r.strataModels : []) pairs.push({ engine: 'strata', model: m, bonus: 4 });
      for (const m of Array.isArray(r.models) ? r.models : []) {
        const eng = r.ollamaAvailable ? 'local-ai' : (r.splashAvailable ? 'splash' : (r.omlxAvailable ? 'omlx' : (r.lmstudioAvailable ? 'lmstudio' : 'local-ai')));
        pairs.push({ engine: eng, model: m, bonus: (eng === 'splash' || eng === 'omlx') ? 18 : 0 });
      }
      if (pairs.length === 0) return null;
      const busyPen = (Number(r.active_work?.count) || (r.busy ? 1 : 0)) * 12;
      let best = null;
      for (const p of pairs) {
        const sc = estimateModelTierScore(p.model) + p.bonus + (Number(r.vramGb) || 0) * 0.2 - busyPen;
        if (!best || sc > best.score) best = { node: r, engine: p.engine, model: p.model, score: sc };
      }
      return best;
    };
    const rankedLocal = list.filter((r) => isLocalCapableRosterNode(r)).map(scoreRosterNode).filter(Boolean).sort((a, b) => b.score - a.score);
    if (rankedLocal.length > 0) {
      const best = pickLeastBusyBalancedNode(rankedLocal, { poolKey: 'title-ai-lead', scoreTolerance: 8, advanceCursor: true }) || rankedLocal[0];
      return { nodeId: best.node.nodeId, engine: best.engine, model: best.model };
    }
    const anyExt = list.find((r) => Array.isArray(r.engines) && r.engines.includes('external-api'));
    if (anyExt) {
      return { nodeId: anyExt.nodeId, engine: 'external-api', model: '' };
    }
    const anyCli = list.find((r) => Array.isArray(r.clis) && r.clis.length > 0);
    if (anyCli) {
      return { nodeId: anyCli.nodeId, engine: anyCli.clis[0], model: anyCli.clis[0] };
    }
    return null;
  }

  async autoTitleConversation(conversationId, { leadAi = null, roster = null, force = false } = {}) {
    const conv = this.conversations.find((c) => c.id === conversationId);
    if (!conv) {
      if (force) throw new Error('Không tìm thấy hội thoại.');
      return null;
    }
    if (!force && conv.titleLockedByUser) return conv;
    if (this.autoTitlingConvIds.has(conversationId)) return conv;

    const convMsgs = this.chatMessages.filter(
      (m) => (m.conversationId || DEFAULT_CONVERSATION_ID) === conversationId && (m.role === 'user' || m.role === 'assistant') && m.meta?.status !== 'error'
    );
    const userMsgs = convMsgs.filter((m) => m.role === 'user');
    if (userMsgs.length === 0) return conv;

    const sinceLastUpdate = userMsgs.length - (Number(conv.titleUpdatedMsgCount) || 0);
    const needsAiTitle = force
      || conv.titleSource !== 'auto-ai'
      || isLowInfoTitle(conv.title)
      || (userMsgs.length >= 2 && userMsgs.length <= 3 && sinceLastUpdate >= 1)
      || (userMsgs.length >= 4 && sinceLastUpdate >= 3);
    if (!needsAiTitle) return conv;

    this.autoTitlingConvIds.add(conversationId);
    try {
      let resolvedRoster = roster;
      if (!resolvedRoster && typeof this.getLinkedNodes === 'function') {
        try {
          const nodes = await this.getLinkedNodes();
          resolvedRoster = buildAiRoster(nodes);
        } catch {
          resolvedRoster = [];
        }
      }

      const target = this._pickTitleAiTarget(leadAi, resolvedRoster);
      let nextTitle = '';
      let aiSucceeded = false;

      if (target) {
        const firstUser = userMsgs[0];
        const recentSlice = convMsgs.slice(-4);
        const excerpt = [firstUser, ...recentSlice.filter((m) => m.id !== firstUser.id)]
          .map((m) => `${m.role === 'user' ? 'Người dùng' : 'AI'}: ${String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 260)}`)
          .join('\n');

        const aiPromise = this.callNodeAi({
          targetNodeId: target.nodeId,
          engine: target.engine,
          model: target.model || '',
          messages: [
            {
              role: 'system',
              content: 'Bạn là trợ lý đặt tiêu đề ngắn cho lịch sử trò chuyện. Hãy đọc đoạn hội thoại và đặt ĐÚNG 1 tiêu đề tiếng Việt ngắn gọn (4 đến 9 từ, tối đa 56 ký tự) mô tả đúng vấn đề hoặc chủ đề chính đang trao đổi. Chỉ trả về đúng dòng tiêu đề, không dấu ngoặc kép, không giải thích, không dấu chấm cuối câu.'
            },
            {
              role: 'user',
              content: `Đặt tiêu đề ngắn cho cuộc trò chuyện sau:\n\n${excerpt}`
            }
          ]
        }).catch(() => null);

        let titleTimer = null;
        const timeoutPromise = new Promise((resolve) => {
          titleTimer = setTimeout(() => resolve(null), 20000);
          titleTimer.unref?.();
        });
        let resp = null;
        try {
          resp = await Promise.race([aiPromise, timeoutPromise]);
        } finally {
          if (titleTimer) clearTimeout(titleTimer);
        }
        const cleaned = sanitizeGeneratedTitle(resp?.reply || '', { maxLen: 60 });
        if (cleaned && !isLowInfoTitle(cleaned)) {
          nextTitle = cleaned;
          aiSucceeded = true;
        }
      }

      if (!nextTitle) {
        const substantive = [...userMsgs].reverse().find((m) => !isLowInfoTitle(buildCleanHeuristicTitle(m.text)))
          || userMsgs[userMsgs.length - 1];
        const fallback = buildCleanHeuristicTitle(substantive?.text || '', { maxLen: 56 });
        if (fallback && (!isLowInfoTitle(fallback) || isGenericConversationTitle(conv.title))) {
          nextTitle = fallback;
        }
      }

      if (nextTitle) {
        conv.title = nextTitle;
        conv.titleSource = aiSucceeded ? 'auto-ai' : 'auto-heuristic';
        conv.titleUpdatedAt = new Date().toISOString();
        conv.titleUpdatedMsgCount = userMsgs.length;
        if (force) conv.titleLockedByUser = false;
        saveJsonArray(this.conversationsPath, this.conversations, 200);
      }
      return conv;
    } finally {
      this.autoTitlingConvIds.delete(conversationId);
    }
  }

  scheduleAutoTitleConversation(conversationId, opts = {}) {
    if (!conversationId) return;
    this.autoTitleConversation(conversationId, opts).catch(() => {});
  }

  _isVoiceRefineErrorReply(resp) {
    if (!resp || resp.ok === false) return true;
    const txt = String(resp.reply || '').trim();
    if (!txt) return true;
    return /(?:Please set an Auth method|Invalid or expired|API key|ECONNREFUSED|Unauthorized|\b401\b|\b403\b|quota exceeded|rate limit|command failed|exited with code)/i.test(txt);
  }

  _listVoiceRefineCandidates(preferredLead = null, roster = null, now = Date.now()) {
    const list = Array.isArray(roster) ? roster : [];
    const failedMap = this._voiceRefineFailedUntil instanceof Map ? this._voiceRefineFailedUntil : null;
    const allowedCli = new Set(['agy', 'claude', 'codex', 'gemini', 'opencode']);
    const candidates = [];
    const seen = new Set();

    const pushCand = (cand) => {
      if (!cand || !cand.nodeId || !cand.engine) return;
      const key = `${cand.nodeId}:${cand.engine}`;
      if (seen.has(key)) return;
      if (failedMap && (failedMap.get(key) || 0) > now) return;
      seen.add(key);
      candidates.push(cand);
    };

  const pickBestLocalSpec = (r) => {
    const pairs = [];
    for (const m of Array.isArray(r?.splashModels) ? r.splashModels : []) pairs.push({ engine: 'splash', model: m, bonus: 18 });
    for (const m of Array.isArray(r?.omlxModels) ? r.omlxModels : []) pairs.push({ engine: 'omlx', model: m, bonus: 18 });
    for (const m of Array.isArray(r?.strataModels) ? r.strataModels : []) pairs.push({ engine: 'strata', model: m, bonus: 4 });
    for (const m of Array.isArray(r?.basaltModels) ? r.basaltModels : []) pairs.push({ engine: 'basalt', model: m, bonus: 4 });
    for (const m of Array.isArray(r?.magnitudeModels) ? r.magnitudeModels : []) pairs.push({ engine: 'magnitude', model: m, bonus: 4 });
    for (const m of Array.isArray(r?.lmstudioModels) ? r.lmstudioModels : []) pairs.push({ engine: 'lmstudio', model: m, bonus: 0 });
    for (const m of Array.isArray(r?.unslothModels) ? r.unslothModels : []) pairs.push({ engine: 'unsloth', model: m, bonus: 0 });
    for (const m of Array.isArray(r?.models) ? r.models : []) {
      const eng = r.ollamaAvailable ? 'local-ai' : (r.splashAvailable ? 'splash' : (r.omlxAvailable ? 'omlx' : (r.lmstudioAvailable ? 'lmstudio' : (r.unslothAvailable ? 'unsloth' : 'local-ai'))));
      pairs.push({ engine: eng, model: m, bonus: (eng === 'splash' || eng === 'omlx') ? 18 : 0 });
    }
    if (pairs.length === 0) {
      const eng = r?.splashAvailable ? 'splash' : (r?.omlxAvailable ? 'omlx' : (r?.ollamaAvailable ? 'local-ai' : 'local-ai'));
      return { engine: eng, model: r?.activeModel || '', score: (Number(r?.vramGb) || 0) * 0.2 };
    }
    let best = null;
    for (const p of pairs) {
      const score = estimateModelTierScore(p.model) + p.bonus + (Number(r?.vramGb) || 0) * 0.2;
      if (!best || score > best.score) best = { engine: p.engine, model: p.model, score };
    }
    return best;
  };
  const LOCAL_LEAD_ENGINES = new Set(['local-ai', 'splash', 'omlx', 'lmstudio', 'unsloth', 'strata', 'basalt', 'magnitude']);

    const isUsableLead = (lead) => {
      if (!lead || !lead.nodeId || lead.nodeId === '__auto__' || !lead.engine) return false;
      const nodeInfo = list.find((r) => r.nodeId === lead.nodeId);
      if (list.length > 0 && !nodeInfo) return false;
      if (lead.engine === 'external-api') {
        return !nodeInfo || (Array.isArray(nodeInfo.engines) && nodeInfo.engines.includes('external-api'));
      }
      if (LOCAL_LEAD_ENGINES.has(String(lead.engine).toLowerCase())) {
        return !nodeInfo || isLocalCapableRosterNode(nodeInfo);
      }
      if (!allowedCli.has(lead.engine)) return false;
      return !nodeInfo || (Array.isArray(nodeInfo.clis) && nodeInfo.clis.includes(lead.engine));
    };

    if (isUsableLead(preferredLead)) {
      pushCand(preferredLead);
    }
    for (const r of list) {
      if (Array.isArray(r.engines) && r.engines.includes('external-api')) {
        pushCand({ nodeId: r.nodeId, engine: 'external-api', model: '' });
      }
    }
    const rankedLocals = list
      .filter((r) => isLocalCapableRosterNode(r))
      .map((r) => ({ r, ...pickBestLocalSpec(r) }))
      .sort((a, b) => (b.score - a.score) || (Number(Boolean(b.r.isSelf)) - Number(Boolean(a.r.isSelf))));
    for (const item of rankedLocals) {
      pushCand({ nodeId: item.r.nodeId, engine: item.engine, model: item.model || item.r.activeModel || item.r.models?.[0] || '' });
    }
    const orderedNodes = [...list].sort((a, b) => Number(Boolean(b.isSelf)) - Number(Boolean(a.isSelf)));
    for (const cliId of ['agy', 'claude', 'codex', 'gemini', 'opencode']) {
      for (const cliNode of orderedNodes) {
        if (Array.isArray(cliNode.clis) && cliNode.clis.includes(cliId)) {
          pushCand({ nodeId: cliNode.nodeId, engine: cliId, model: cliId });
        }
      }
    }
    return candidates;
  }

  async getProjectVoiceContext({ hostNodeId = '', projectId = '', fallbackHint = '' } = {}) {
    const cleanProjectId = String(projectId || '').trim();
    const cleanFallback = String(fallbackHint || '').trim();
    if (!cleanProjectId) {
      return {
        projectName: '',
        terms: [],
        summary: '',
        contextHint: cleanFallback,
        whisperPrompt: cleanFallback.slice(0, 220)
      };
    }
    if (!(this._projectVoiceCtxCache instanceof Map)) {
      this._projectVoiceCtxCache = new Map();
    }
    const cfg = this.getConfig?.() || {};
    const effectiveHost = String(hostNodeId || cfg.nodeId || '').trim();
    const cacheKey = `${effectiveHost || 'local'}:${cleanProjectId}`;
    const now = Date.now();
    const cached = this._projectVoiceCtxCache.get(cacheKey);
    if (cached && now - cached.fetchedAt < 300_000) {
      return {
        ...cached.value,
        contextHint: cached.value.contextHint || cleanFallback || cleanProjectId
      };
    }

    let tree = null;
    let docFiles = [];
    const fetchMeta = async () => {
      try {
        tree = typeof this.hostGetTree === 'function'
          ? await this.hostGetTree(effectiveHost, cleanProjectId).catch(() => null)
          : null;
      } catch {
        tree = null;
      }
      try {
        docFiles = typeof this.hostReadFiles === 'function'
          ? await this.hostReadFiles(effectiveHost, cleanProjectId, ['package.json', 'README.md', 'AGENTS.md']).catch(() => [])
          : [];
      } catch {
        docFiles = [];
      }
    };

    let timer = null;
    await Promise.race([
      fetchMeta(),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 1500);
        timer.unref?.();
      })
    ]);
    if (timer) clearTimeout(timer);

    const fileList = Array.isArray(docFiles) ? docFiles : [];
    const pkgEntry = fileList.find((f) => String(f?.path || '').toLowerCase() === 'package.json');
    const readmeEntry = fileList.find((f) => String(f?.path || '').toLowerCase() === 'readme.md');
    const agentsEntry = fileList.find((f) => String(f?.path || '').toLowerCase() === 'agents.md');
    const resolvedName = String(tree?.projectName || cleanFallback || cleanProjectId).trim();

    const extracted = extractProjectVoiceTerms({
      projectName: resolvedName,
      files: Array.isArray(tree?.files) ? tree.files : [],
      packageJson: pkgEntry?.content || null,
      readmeText: [readmeEntry?.content || '', agentsEntry?.content || ''].filter(Boolean).join('\n')
    });

    const result = {
      ...extracted,
      contextHint: extracted.projectName || cleanFallback || cleanProjectId
    };
    this._projectVoiceCtxCache.set(cacheKey, { fetchedAt: now, value: result });
    return result;
  }

  async refineVoiceTranscript({
    text,
    altTranscript = '',
    language = 'vi-VN',
    leadAi = null,
    hostNodeId = '',
    projectId = '',
    contextHint = '',
    timeoutMs = 24000
  } = {}) {
    const startedAt = Date.now();
    const rawInput = String(text || '').trim();
    if (!rawInput) {
      return { ok: true, text: '', originalText: '', refined: false, usedAi: false, provider: 'none', nodeName: '', projectName: '', durationMs: 0 };
    }
    const isVi = /^vi/i.test(String(language || 'vi-VN'));
    const fallbackText = isVi ? applyVietnameseTechGlossary(rawInput) : rawInput;
    const cleanAlt = String(altTranscript || '').trim();
    const altForPrompt = cleanAlt && isVi ? applyVietnameseTechGlossary(cleanAlt) : cleanAlt;
    const boundedTimeout = Math.max(3000, Math.min(45000, Number(timeoutMs) || 24000));
    if (!(this._voiceRefineFailedUntil instanceof Map)) {
      this._voiceRefineFailedUntil = new Map();
    }

    const projCtx = await this.getProjectVoiceContext({
      hostNodeId,
      projectId,
      fallbackHint: contextHint
    }).catch(() => ({ projectName: '', terms: [], summary: '', contextHint }));

    let roster = [];
    if (typeof this.getLinkedNodes === 'function') {
      try {
        const nodes = await this.getLinkedNodes();
        roster = buildAiRoster(nodes);
      } catch {
        roster = [];
      }
    }

    const cfg = this.getConfig?.() || {};
    const candidates = this._listVoiceRefineCandidates(leadAi || cfg.leadAi || null, roster);
    if (candidates.length === 0) {
      return {
        ok: true,
        text: fallbackText,
        originalText: rawInput,
        refined: fallbackText !== rawInput,
        usedAi: false,
        provider: 'glossary',
        nodeName: '',
        projectName: projCtx.projectName || '',
        durationMs: Date.now() - startedAt
      };
    }

    const promptObj = buildVoiceRefinePrompt({
      text: fallbackText,
      altTranscript: altForPrompt,
      language,
      contextHint: projCtx.contextHint || contextHint,
      projectTerms: projCtx.terms,
      projectSummary: projCtx.summary
    });
    const deadlineAt = startedAt + boundedTimeout;
    for (const target of candidates.slice(0, 2)) {
      const remainingMs = deadlineAt - Date.now();
      if (remainingMs < 1500) break;
      const failKey = `${target.nodeId}:${target.engine}`;
      let timer = null;
      try {
        const aiPromise = this.callNodeAi({
          targetNodeId: target.nodeId,
          engine: target.engine,
          model: target.model || '',
          messages: promptObj.messages
        }).catch((err) => ({ ok: false, error: err?.message || 'error', reply: '' }));

        const timeoutPromise = new Promise((resolve) => {
          timer = setTimeout(() => resolve({ ok: false, timeout: true, reply: '' }), remainingMs);
          timer.unref?.();
        });

        const resp = await Promise.race([aiPromise, timeoutPromise]);
        if (timer) clearTimeout(timer);
        if (this._isVoiceRefineErrorReply(resp)) {
          this._voiceRefineFailedUntil.set(failKey, Date.now() + 5 * 60 * 1000);
          continue;
        }
        this._voiceRefineFailedUntil.delete(failKey);
        const sanitized = sanitizeRefinedTranscript(resp.reply, fallbackText);
        const finalOut = sanitized || fallbackText;
        return {
          ok: true,
          text: finalOut,
          originalText: rawInput,
          refined: finalOut !== rawInput,
          usedAi: true,
          provider: resp.model || resp.engine || target.engine,
          nodeName: resp.nodeName || '',
          projectName: projCtx.projectName || '',
          durationMs: Date.now() - startedAt
        };
      } catch {
        if (timer) clearTimeout(timer);
        this._voiceRefineFailedUntil.set(failKey, Date.now() + 5 * 60 * 1000);
      }
    }

    return {
      ok: true,
      text: fallbackText,
      originalText: rawInput,
      refined: fallbackText !== rawInput,
      usedAi: false,
      provider: 'glossary',
      nodeName: '',
      projectName: projCtx.projectName || '',
      durationMs: Date.now() - startedAt
    };
  }

  deleteConversation(conversationId) {
    const idx = this.conversations.findIndex((c) => c.id === conversationId);
    if (idx === -1) throw new Error('Không tìm thấy hội thoại.');
    const [removed] = this.conversations.splice(idx, 1);
    this.chatMessages = this.chatMessages.filter((m) => (m.conversationId || DEFAULT_CONVERSATION_ID) !== conversationId);
    saveJsonArray(this.conversationsPath, this.conversations, 200);
    saveJsonArray(this.chatPath, this.chatMessages, 800);
    return removed;
  }

  resolveOrCreateConversation({ conversationId = '', hostNodeId = '', projectId = '', projectName = '', nodeName = '', profileSlug = '', profileId = 'default' } = {}) {
    const cleanProfile = normalizeProfileSlug(profileSlug || profileId || 'default') || 'default';
    const wsKey = makeWorkspaceKey(hostNodeId, projectId);
    if (String(conversationId || '').trim() === '__new__') {
      return this.createConversation({ hostNodeId, projectId, projectName, nodeName, profileSlug: cleanProfile, profileId: cleanProfile, title: wsKey ? 'Hội thoại mới' : 'Hội thoại chung' });
    }
    if (conversationId) {
      const existing = this.conversations.find((c) => c.id === conversationId);
      if (existing) {
        const existingProf = normalizeProfileSlug(existing.profileSlug || existing.profile_id || 'default') || 'default';
        if (existingProf === cleanProfile || Boolean(existing.is_shared_with_project)) {
          return existing;
        }
      }
    }
    const latestInWs = this.getConversations({ workspaceKey: wsKey, includeArchived: false, profileSlug: cleanProfile, profileId: cleanProfile })[0]
      || this.getConversations({ workspaceKey: wsKey, profileSlug: cleanProfile, profileId: cleanProfile })[0];
    if (latestInWs) {
      return this.conversations.find((c) => c.id === latestInWs.id) || latestInWs;
    }
    return this.createConversation({ hostNodeId, projectId, projectName, nodeName, profileSlug: cleanProfile, profileId: cleanProfile, title: wsKey ? 'Hội thoại mới' : 'Hội thoại chung' });
  }

  getChatHistory(limit = 60, conversationId = '', { profileSlug = '' } = {}) {
    const hasProfileFilter = Boolean(profileSlug);
    if (hasProfileFilter) {
      const targetProfile = normalizeProfileSlug(profileSlug) || 'default';
      if (!conversationId) return [];
      const conv = this.conversations.find((c) => c.id === conversationId);
      if (conv) {
        const cProf = normalizeProfileSlug(conv.profileSlug || conv.profile_id || 'default') || 'default';
        if (cProf !== targetProfile && !conv.is_shared_with_project) return [];
      } else {
        return [];
      }
    }
    const list = conversationId
      ? this.chatMessages.filter((m) => (m.conversationId || DEFAULT_CONVERSATION_ID) === conversationId)
      : this.chatMessages;
    return list.slice(-limit);
  }

  getActiveContextMessages(conversationId = '', { excludeJobId = '', excludeMessageId = '', limit = 0 } = {}) {
    const targetConvId = conversationId || DEFAULT_CONVERSATION_ID;
    const conv = this.conversations.find((c) => c.id === targetConvId) || null;
    const clearedMs = conv?.contextClearedAt ? (Date.parse(conv.contextClearedAt) || 0) : 0;
    const filtered = this.chatMessages.filter((m) => {
      if (!m) return false;
      if ((m.conversationId || DEFAULT_CONVERSATION_ID) !== targetConvId) return false;
      if (excludeJobId && m.jobId === excludeJobId) return false;
      if (excludeMessageId && m.id === excludeMessageId) return false;
      if (m.role !== 'user' && m.role !== 'assistant') return false;
      if (m.meta?.status === 'error' || m.meta?.status === 'cancelled' || m.meta?.kind === 'context-reset') return false;
      if (/0\/0\s*bước/i.test(String(m.text || ''))) return false;
      if (clearedMs > 0) {
        const ts = Date.parse(m.createdAt || m.updatedAt || 0) || 0;
        if (ts > 0 && ts <= clearedMs) return false;
      }
      return true;
    });
    return limit > 0 ? filtered.slice(-limit) : filtered;
  }

  clearConversationContext(conversationId = '') {
    const targetConvId = String(conversationId || '').trim()
      || this.conversations[0]?.id
      || DEFAULT_CONVERSATION_ID;
    let conv = this.conversations.find((c) => c.id === targetConvId);
    const nowIso = new Date().toISOString();
    if (!conv) {
      conv = {
        id: targetConvId,
        workspaceKey: '',
        hostNodeId: '',
        projectId: '',
        projectName: '',
        nodeName: '',
        title: 'Hội thoại chung',
        pinned: false,
        archived: false,
        createdAt: nowIso,
        updatedAt: nowIso,
        lastMessageAt: nowIso,
        lastMessagePreview: ''
      };
      this.conversations.unshift(conv);
    }
    conv.contextClearedAt = nowIso;
    conv.contextResetCount = (Number(conv.contextResetCount) || 0) + 1;
    conv.updatedAt = nowIso;
    saveJsonArray(this.conversationsPath, this.conversations, 200);

    this.appendChat({
      conversationId: conv.id,
      role: 'system',
      sender: '🧹 TunLink Swarm',
      text: 'Đã xóa ngữ cảnh AI — các tin nhắn phía trên vẫn được giữ nguyên để xem, AI sẽ bắt đầu bộ nhớ mới từ đây.',
      meta: { kind: 'context-reset', contextClearedAt: nowIso }
    });

    return {
      conversationId: conv.id,
      contextClearedAt: conv.contextClearedAt,
      contextResetCount: conv.contextResetCount
    };
  }

  getConversationContextUsage({ conversationId = '', leadAi = null, roster = [], loadedContextLength = 0, profileSlug = '' } = {}) {
    const hasProfileFilter = Boolean(profileSlug);
    const targetProfile = hasProfileFilter ? (normalizeProfileSlug(profileSlug) || 'default') : '';
    let targetConvId = String(conversationId || '').trim();
    if (!targetConvId && !hasProfileFilter) {
      targetConvId = this.conversations[0]?.id || DEFAULT_CONVERSATION_ID;
    }
    let conv = targetConvId ? (this.conversations.find((c) => c.id === targetConvId) || null) : null;
    if (hasProfileFilter && conv) {
      const cProf = normalizeProfileSlug(conv.profileSlug || conv.profile_id || 'default') || 'default';
      if (cProf !== targetProfile && !conv.is_shared_with_project) {
        conv = null;
        targetConvId = '';
      }
    } else if (hasProfileFilter && targetConvId && !conv) {
      targetConvId = '';
    }
    const cfg = this.getConfig ? (this.getConfig() || {}) : {};
    const historyWindow = Math.max(2, Math.min(120, Number(cfg.chatContextMessages) || 32));
    const activeMsgs = targetConvId ? this.getActiveContextMessages(targetConvId, { limit: historyWindow }) : [];
    const effLead = leadAi || cfg.leadAi || {};
    const safeRoster = Array.isArray(roster) ? [...roster] : [];
    const hasSelf = safeRoster.some((r) => r && (r.isSelf || (cfg.nodeId && r.nodeId === cfg.nodeId)));
    if (!hasSelf) {
      const hs = this.hostSensor?.getHeartbeatPayload?.() || null;
      safeRoster.push({
        nodeId: cfg.nodeId || 'self',
        nodeName: cfg.nodeName || 'Local',
        isSelf: true,
        online: true,
        hostSensor: hs,
        node_state: hs?.node_state || 'READY',
        max_ctx: Number(hs?.max_ctx) || Number(cfg.localAiConfig?.ollama?.ollamaNumCtx) || Number(cfg.ollamaNumCtx) || 0,
        localAiConfig: cfg.localAiConfig || null
      });
    }
    const maxTokens = inferContextWindowForLead({
      leadAi: effLead,
      roster: safeRoster,
      config: cfg,
      loadedContextLength
    });
    const systemTokens = 750 + (conv?.projectId ? 600 : 0);
    let historyTokens = 0;
    let mediaTokens = 0;
    for (const m of activeMsgs) {
      historyTokens += estimateTextTokens(String(m.text || '').slice(0, 4000)) + 12;
      if (Array.isArray(m.attachments)) {
        for (const a of m.attachments) {
          if (!a) continue;
          mediaTokens += a.kind === 'video'
            ? Math.max(1, Number(a.frameCount) || 2) * 350
            : 350;
        }
      }
    }
    const usedTokens = systemTokens + historyTokens + mediaTokens;
    const remainingTokens = Math.max(0, maxTokens - usedTokens);
    const usedPct = Math.min(100, Math.round((usedTokens / maxTokens) * 1000) / 10);
    const remainingPct = Math.max(0, Math.round((remainingTokens / maxTokens) * 1000) / 10);
    const status = usedPct >= 85 ? 'critical' : (usedPct >= 65 ? 'warn' : 'ok');
    const matched = (Array.isArray(roster) ? roster : []).find((r) => r && r.nodeId === effLead?.nodeId) || null;

    return {
      conversationId: targetConvId,
      model: String(effLead?.model || matched?.activeModel || ''),
      engine: String(effLead?.engine || 'local-ai'),
      nodeName: String(effLead?.nodeName || matched?.nodeName || ''),
      maxTokens,
      usedTokens,
      remainingTokens,
      usedPct,
      remainingPct,
      status,
      activeMessageCount: activeMsgs.length,
      historyWindow,
      contextClearedAt: conv?.contextClearedAt || null,
      contextResetCount: Number(conv?.contextResetCount) || 0,
      breakdown: {
        systemTokens,
        historyTokens,
        mediaTokens
      }
    };
  }

  clearChatHistory(conversationId = '') {
    if (conversationId) {
      this.chatMessages = this.chatMessages.filter((m) => (m.conversationId || DEFAULT_CONVERSATION_ID) !== conversationId);
      saveJsonArray(this.chatPath, this.chatMessages, 800);
      return;
    }
    this.chatMessages = [];
    saveJsonArray(this.chatPath, this.chatMessages, 800);
  }

  clearAllLogs() {
    const counts = {
      chat: this.chatMessages.length,
      jobs: this.jobs.length,
      bus: this.busMessages.length
    };
    this.chatMessages = [];
    this.jobs = [];
    this.busMessages = [];
    saveJsonArray(this.chatPath, [], 200);
    saveJsonArray(this.jobsPath, [], 60);
    saveJsonArray(this.busPath, [], 200);
    return counts;
  }

  pruneOlderThanDays(days) {
    const d = Math.max(1, Number(days) || 14);
    const cutoff = Date.now() - d * 24 * 60 * 60 * 1000;
    const keep = (item, key = 'createdAt') => {
      const ts = new Date(item?.[key] || item?.startedAt || 0).getTime();
      return !ts || ts >= cutoff;
    };
    const beforeChat = this.chatMessages.length;
    const beforeJobs = this.jobs.length;
    const beforeBus = this.busMessages.length;
    this.chatMessages = this.chatMessages.filter((m) => keep(m, 'createdAt'));
    this.jobs = this.jobs.filter((j) => keep(j, 'startedAt'));
    this.busMessages = this.busMessages.filter((b) => keep(b, 'createdAt'));
    if (this.chatMessages.length !== beforeChat) saveJsonArray(this.chatPath, this.chatMessages, 200);
    if (this.jobs.length !== beforeJobs) saveJsonArray(this.jobsPath, this.jobs, 60);
    if (this.busMessages.length !== beforeBus) saveJsonArray(this.busPath, this.busMessages, 200);
    return {
      chat: beforeChat - this.chatMessages.length,
      jobs: beforeJobs - this.jobs.length,
      bus: beforeBus - this.busMessages.length
    };
  }

  getJobs(limit = 25) {
    return this.jobs.slice(0, limit);
  }

  getJob(jobId) {
    return this.jobs.find((j) => j.id === jobId) || null;
  }

  getBusMessages(limit = 50) {
    return this.busMessages.slice(0, limit);
  }

  postBusMessage({ from, to = 'all', channel = 'general', content, metadata = null }) {
    const entry = {
      id: `bus-${crypto.randomBytes(5).toString('hex')}`,
      from: String(from || 'external-ai'),
      to: String(to || 'all'),
      channel: String(channel || 'general'),
      content: String(content || ''),
      metadata,
      createdAt: new Date().toISOString()
    };
    this.busMessages.unshift(entry);
    saveJsonArray(this.busPath, this.busMessages, 200);
    return entry;
  }

  appendChat(msg) {
    const now = msg.createdAt || new Date().toISOString();
    const convId = msg.conversationId || DEFAULT_CONVERSATION_ID;
    const conv = this.conversations.find((c) => c.id === convId);
    const msgProfileSlug = normalizeProfileSlug(msg.profileSlug || msg.profile_id || conv?.profileSlug || conv?.profile_id || 'default') || 'default';
    const entry = {
      id: msg.id || `msg-${crypto.randomBytes(5).toString('hex')}`,
      conversationId: convId,
      profileSlug: msgProfileSlug,
      role: msg.role || 'assistant', // user | assistant | system
      sender: msg.sender || 'TunLink',
      text: msg.text || '',
      ...(Array.isArray(msg.attachments) && msg.attachments.length > 0 ? { attachments: msg.attachments } : {}),
      jobId: msg.jobId || null,
      meta: msg.meta || null,
      createdAt: now,
      updatedAt: msg.updatedAt || now
    };
    this.chatMessages.push(entry);
    if (this.chatMessages.length > 800) {
      this.chatMessages = this.chatMessages.slice(-800);
    }
    saveJsonArray(this.chatPath, this.chatMessages, 800);
    if (conv) {
      conv.updatedAt = now;
      saveJsonArray(this.conversationsPath, this.conversations, 200);
    }
    return entry;
  }

  updateChatByJobId(jobId, patch) {
    const msg = this.chatMessages.find((m) => m.jobId === jobId && m.role === 'assistant');
    if (msg) {
      Object.assign(msg, patch, { updatedAt: new Date().toISOString() });
      saveJsonArray(this.chatPath, this.chatMessages, 800);
    }
    const status = String(patch?.meta?.status || '').toLowerCase();
    if (status && !['done', 'error', 'cancelled', 'warning'].includes(status)) {
      const activeJob = this.jobs.find((j) => j && j.id === jobId);
      if (activeJob) this.touchJobActivity(activeJob);
    }
  }

  getLatestUpdates(limit = 10) {
    const items = [];
    const recentMsgs = this.chatMessages.slice(-15);
    for (const m of recentMsgs) {
      const at = m.updatedAt || m.createdAt || '';
      items.push({
        id: `chat-${m.id}`,
        kind: m.role === 'user' ? 'user' : 'chat',
        actor: m.sender || (m.role === 'user' ? 'Bạn' : 'AI'),
        status: m.meta?.status || (m.role === 'user' ? 'sent' : 'done'),
        summary: String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 180),
        jobId: m.jobId || null,
        at
      });
    }
    for (const j of this.jobs.slice(0, 8)) {
      const at = j.finishedAt || j.startedAt || '';
      const subDone = (j.subtasks || []).filter((s) => s.status === 'done').length;
      const subTotal = (j.subtasks || []).length;
      const summary = j.error
        ? `Lỗi: ${j.error}`
        : (j.planSummary || j.finalSummary || j.instruction || '').replace(/\s+/g, ' ').trim().slice(0, 180);
      items.push({
        id: `job-${j.id}`,
        kind: 'swarm',
        actor: j.leadAi?.nodeName ? `${j.leadAi.nodeName} (${j.leadAi.model || j.leadAi.engine})` : 'AI Swarm',
        status: j.status,
        summary: subTotal > 0 ? `[${subDone}/${subTotal}] ${summary}` : summary,
        jobId: j.id,
        at
      });
    }
    if (this.worklog && typeof this.worklog.list === 'function') {
      for (const w of this.worklog.list({ limit: 8 })) {
        items.push({
          id: `wlog-${w.id}`,
          kind: 'worklog',
          actor: `${w.nodeName || 'Node'} (${w.agent || w.engine || 'AI'})`,
          status: w.status || 'done',
          summary: `${w.title || ''}${w.report ? ` — ${String(w.report).replace(/\s+/g, ' ').slice(0, 120)}` : ''}`.trim(),
          jobId: null,
          at: w.createdAt || ''
        });
      }
    }
    items.sort((a, b) => Date.parse(b.at || 0) - Date.parse(a.at || 0));
    return items.slice(0, Math.max(1, Math.min(30, Number(limit) || 10)));
  }

  saveJobs() {
    const cleanJobs = this.jobs.map((j) => {
      if (!j || !Array.isArray(j.imageParts)) return j;
      const { imageParts: _omit, ...rest } = j;
      return rest;
    });
    saveJsonArray(this.jobsPath, cleanJobs, 60);
  }

  // Call a specific node's AI (External API, Auto-Rotate CLI/Account, Local AI, or specific CLI) — works local OR across peer!
  // Remote Strata/Basalt/Magnitude live on the other machine's loopback, so a
  // direct fetch from here would hit our own 127.0.0.1. Ask the peer to run the
  // engine locally and return the answer through the authenticated peer API.
  async callRemoteLocalEngine({ engine, resolved, model, messages, temperature, top_p, max_tokens, reasoning_effort, think, timeoutMs = 120000 }) {
    const bodyPayload = JSON.stringify({ engine, model, messages, temperature, top_p, max_tokens, reasoning_effort, think });
    let res;
    if (typeof this.peerFetch === 'function') {
      res = await this.peerFetch(resolved, '/api/peer-ai/engine-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bodyPayload,
        timeoutMs
      });
    } else {
      const base = String(resolved?.baseUrl || '').replace(/\/+$/, '');
      if (!base) throw new Error(`Máy "${resolved?.node?.nodeName || ''}" không có địa chỉ kết nối.`);
      res = await fetch(`${base}/api/peer-ai/engine-chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.peerAuthHeaders(resolved.peer) },
        body: bodyPayload,
        signal: AbortSignal.timeout(timeoutMs)
      });
    }
    const rawText = await res.text();
    let data = {};
    try { data = JSON.parse(rawText); } catch {}
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `HTTP ${res.status}: ${rawText.slice(0, 220)}`);
    }
    return data;
  }

  markLocalEngineFailure(nodeId, engine, cooldownMs = 180000) {
    if (!nodeId || !engine) return;
    this.localEngineCooldown.set(`${nodeId}:${engine}`, Date.now() + cooldownMs);
  }

  clearLocalEngineFailure(nodeId, engine) {
    if (!nodeId || !engine) return;
    this.localEngineCooldown.delete(`${nodeId}:${engine}`);
  }

  beginNodeWork(nodeId, { taskId = '', rootTaskId = '', model = '', from = '' } = {}) {
    if (!nodeId) return '';
    const tid = taskId || `w-${crypto.randomBytes(4).toString('hex')}`;
    let bucket = this.activeWorkByNode.get(nodeId);
    if (!bucket) {
      bucket = new Map();
      this.activeWorkByNode.set(nodeId, bucket);
    }
    bucket.set(tid, { taskId: tid, rootTaskId, model, from: String(from || ''), startedAt: Date.now() });
    return tid;
  }

  endNodeWork(nodeId, taskId) {
    if (!nodeId || !taskId) return;
    const bucket = this.activeWorkByNode.get(nodeId);
    if (!bucket) return;
    bucket.delete(taskId);
    if (bucket.size === 0) this.activeWorkByNode.delete(nodeId);
  }

  reapStaleActiveWork(maxAgeMs = 12 * 60 * 1000) {
    const limit = Math.max(1000, Number(maxAgeMs) || 12 * 60 * 1000);
    const now = Date.now();
    let reapedCount = 0;
    for (const [nodeId, bucket] of this.activeWorkByNode.entries()) {
      if (!(bucket instanceof Map)) {
        this.activeWorkByNode.delete(nodeId);
        reapedCount += 1;
        continue;
      }
      for (const [tid, entry] of bucket.entries()) {
        const startedAt = Number(entry?.startedAt || 0);
        if (!startedAt || (now - startedAt) > limit) {
          bucket.delete(tid);
          reapedCount += 1;
        }
      }
      if (bucket.size === 0) this.activeWorkByNode.delete(nodeId);
    }
    return { reapedCount };
  }

  recordDispatchTelemetry(entry = {}, { maxBytes = 512 * 1024, keepLines = 1000 } = {}) {
    const rec = {
      ts: new Date().toISOString(),
      root_task_id: String(entry.root_task_id || ''),
      subtask_id: String(entry.subtask_id || ''),
      node_id: String(entry.node_id || ''),
      node_name: String(entry.node_name || ''),
      model: String(entry.model || ''),
      weight: String(entry.weight || ''),
      duration_ms: Math.max(0, Math.round(Number(entry.duration_ms) || 0)),
      tokens: Math.max(0, Math.round(Number(entry.tokens) || 0)),
      ok: entry.ok !== false,
      ...(entry.error ? { error: String(entry.error).slice(0, 240) } : {})
    };
    try {
      fs.mkdirSync(path.dirname(this.dispatchLogPath), { recursive: true });
      fs.appendFileSync(this.dispatchLogPath, `${JSON.stringify(rec)}\n`, 'utf8');
      const st = fs.statSync(this.dispatchLogPath);
      if (st.size > Math.max(1024, Number(maxBytes) || 512 * 1024)) {
        const rawLines = fs.readFileSync(this.dispatchLogPath, 'utf8').trim().split('\n').filter(Boolean);
        const cap = Math.max(10, Number(keepLines) || 1000);
        const trimmed = `${rawLines.slice(-cap).join('\n')}\n`;
        atomicWriteFileSync(this.dispatchLogPath, trimmed, 'utf8');
      }
    } catch {}
    return rec;
  }

  getDispatchTelemetry(limit = 50) {
    const cap = Math.max(1, Math.min(500, Number(limit) || 50));
    try {
      if (!fs.existsSync(this.dispatchLogPath)) return [];
      const lines = fs.readFileSync(this.dispatchLogPath, 'utf8').trim().split('\n').filter(Boolean);
      return lines.slice(-cap).map((l) => {
        try { return JSON.parse(l); } catch { return null; }
      }).filter(Boolean).reverse();
    } catch {
      return [];
    }
  }

  _hasHealthyExternalApi(roster = []) {
    if (typeof this.callMeshExternalApi !== 'function') return false;
    const poolState = this.aiPool?.getPublicState?.();
    const localHasHealthy = Boolean((poolState?.apiProviders || []).some((p) => {
      if (!p || !p.enabled || p.provider === 'strata' || p.inCooldown) return false;
      if (!(p.hasKey || p.provider === 'custom')) return false;
      if (p.id && this.breakers?.state?.(`api:${p.id}`)?.state === 'open') return false;
      return true;
    }));
    if (localHasHealthy) return true;
    return (Array.isArray(roster) ? roster : []).some((r) => (
      r && r.online !== false && ((r.aiPoolSummary?.sharedApiCount || 0) > 0 || (r.engines || []).includes('external-api'))
    ));
  }

  async _tryLocalFailoverChain(args = {}, reason = '', { trail = [], excludeNodeIds = [], taskWeight = '' } = {}) {
    if (args.noFailover || args.signal?.aborted) return null;
    let roster = [];
    try {
      const nodes = await this.getLinkedNodes();
      roster = buildAiRoster(Array.isArray(nodes) ? nodes : [], { activeWorkByNode: this.activeWorkByNode });
    } catch {
      return null;
    }
    const promptText = String(args.prompt || args.messages?.[args.messages?.length - 1]?.content || '');
    const effWeight = taskWeight || classifyTaskWeight(promptText);
    const ranked = rankLocalFailoverNodes(roster, {
      excludeNodeIds,
      activeWorkByNode: this.activeWorkByNode,
      taskWeight: effWeight,
      isBreakerOpen: (nid) => this.breakers?.state?.(nodeEngineKey(nid, 'local-ai'))?.state === 'open'
    });
    const steps = [...trail];
    for (const cand of ranked.ordered) {
      if (args.signal?.aborted) return null;
      let engine = 'local-ai';
      let model = '';
      if (cand.ollamaAvailable && Array.isArray(cand.models) && cand.models.length > 0) {
        engine = 'local-ai';
        model = cand.activeModel || cand.models[0];
      } else if (cand.splashAvailable) {
        engine = 'splash';
        model = cand.splashModels?.[0] || cand.activeModel || 'auto';
      } else if (cand.omlxAvailable) {
        engine = 'omlx';
        model = cand.omlxModels?.[0] || cand.activeModel || 'auto';
      } else if (cand.lmstudioAvailable) {
        engine = 'lmstudio';
        model = cand.lmstudioModels?.[0] || cand.activeModel || 'auto';
      } else if (cand.unslothAvailable) {
        engine = 'unsloth';
        model = cand.unslothModels?.[0] || cand.activeModel || 'auto';
      } else if (cand.strataAvailable) {
        engine = 'strata';
        model = cand.strataModels?.[0] || 'auto';
      } else if (cand.basaltAvailable) {
        engine = 'basalt';
        model = cand.basaltModels?.[0] || 'auto';
      } else if (cand.magnitudeAvailable) {
        engine = 'magnitude';
        model = cand.magnitudeModels?.[0] || 'auto';
      }
      if (cand.busy && ranked.idleCapable.some((n) => !n.isWeak && n.nodeId !== cand.nodeId)) {
        steps.push(`Local[${cand.nodeName}:busy]`);
        continue;
      }
      const gpuLimit = Math.max(1, Number(cand.ollamaNumParallel || process.env.OLLAMA_NUM_PARALLEL || 1));
      const candDet = (Array.isArray(cand.detected_engines) ? cand.detected_engines : []).find((e) => e && String(e.type || '').toLowerCase() === engine);
      const slotLimit = Math.max(gpuLimit, Number(candDet?.max_concurrency) || (engine === 'splash' || engine === 'omlx' ? 4 : 1));
      const slotEndpoint = String(candDet?.base_url || '');
      const workTok = this.beginNodeWork(cand.nodeId, { rootTaskId: args.rootTaskId || '', model, from: args.from || '' });
      try {
        const res = await this.engineSlots.run(
          { nodeId: cand.nodeId, engineType: engine, endpoint: slotEndpoint, limit: slotLimit },
          () => this._callNodeAiCore({
            ...args,
            targetNodeId: cand.nodeId,
            engine,
            model,
            pinEngine: true,
            deferLocalFallback: false,
            failoverFrom: `tier-failover:${reason}`
          }),
          { signal: args.signal || null }
        );
        if (res?.reply && res?.ok !== false) {
          this.breakers?.success?.(nodeEngineKey(cand.nodeId, engine));
          steps.push(`Local[${cand.nodeName}:ok]`);
          const failoverTrail = formatFailoverTrail(steps);
          try {
            this.recordLog?.({
              kind: 'failover',
              engine,
              status: 'local-ai',
              message: failoverTrail
            });
          } catch {}
          try {
            this.postBusMessage?.({
              from: 'orchestrator',
              channel: args.rootTaskId || 'global',
              content: `🔁 Failover: ${failoverTrail}`
            });
          } catch {}
          return {
            ...res,
            failover: true,
            failoverTrail,
            failoverSteps: [...steps],
            failoverReason: reason
          };
        }
        steps.push(`Local[${cand.nodeName}:empty]`);
      } catch (localErr) {
        const aborted = localErr?.code === 'JOB_CANCELLED' || localErr?.name === 'AbortError' || args.signal?.aborted;
        if (aborted) throw localErr;
        const msg = String(localErr?.message || localErr || 'Local AI failed').slice(0, 220);
        const tag = /timeout|timed out/i.test(msg) ? 'timeout' : 'err';
        steps.push(`Local[${cand.nodeName}:${tag}]`);
        this.breakers?.failure?.(nodeEngineKey(cand.nodeId, engine), { error: msg });
      } finally {
        this.endNodeWork(cand.nodeId, workTok);
      }
    }
    return null;
  }

  async runParallelFanOut({ rootTaskId = '', instruction = '', subtasks = null, from = 'AI Agent', swarmId = '', subtaskTimeoutMs = 180_000, engine = 'auto', wantsLocalPrivacy = false, pinLocal = false, explicitFanOut = false } = {}) {
    const rid = rootTaskId || `fanout-${crypto.randomBytes(4).toString('hex')}`;
    const cfg = this.getConfig() || {};
    const allNodes = await this.getLinkedNodes();
    const targetSwarmId = swarmId || getActiveSwarmId(cfg);
    const hasSwarms = Boolean(cfg.swarms && typeof cfg.swarms === 'object' && Object.keys(cfg.swarms).length > 0);
    const scopedNodes = hasSwarms
      ? allNodes.filter((n) => n && isNodeInSwarm(cfg, n.nodeId, targetSwarmId, { includeKnownPeers: true }))
      : allNodes;
    const roster = buildAiRoster(scopedNodes, { activeWorkByNode: this.activeWorkByNode });

    const callerExplicit = Array.isArray(subtasks) && subtasks.length > 0;
    let plan = callerExplicit ? subtasks.filter((s) => s && (s.prompt || s.instruction || s.title)) : [];
    let decomposedBy = plan.length > 0 ? 'caller' : 'none';

    if (plan.length === 0 && instruction && !shouldAutoFanOut(instruction, { explicitFanOut })) {
      plan = [{
        id: 's1',
        title: extractCleanSubtaskTitle(instruction, 'Primary task'),
        weight: classifyTaskWeight(instruction),
        prompt: instruction
      }];
      decomposedBy = 'single-unified';
    } else if (plan.length === 0 && instruction) {
      const plannerPick = pickBalancedNodeForTask(
        roster,
        { instruction, explicitWeight: 'heavy' },
        { roundRobinState: this.roundRobinState, activeWorkByNode: this.activeWorkByNode }
      );
      if (plannerPick.node) {
        try {
          const decompPrompt = [
            'Break the following multi-step request into 2 to 4 independent subtasks as a strict JSON array ONLY (no markdown, no explanation).',
            'IMPORTANT: NEVER split machine hostnames (e.g. tun-ubun-3080, DESKTOP-NNDGK3C) or bare Markdown headings into subtasks. Each subtask prompt MUST be a self-contained task >= 40 characters.',
            'If this is a single unified audit/analysis request, return [].',
            'Each item must have: {"id":"s1","title":"...","weight":"light"|"heavy"|"vision","prompt":"..."}',
            'Use "light" for summarizing, log filtering, formatting, boilerplate, unit tests, or short answers. Use "heavy" for deep reasoning/architecture/multi-file code. Use "vision" only if analyzing images.',
            `Request: ${instruction}`
          ].join('\n');
          const dRes = await this.callNodeAi({
            targetNodeId: plannerPick.node.nodeId,
            engine: 'local-ai',
            model: plannerPick.node.activeModel || plannerPick.node.models?.[0] || '',
            prompt: decompPrompt,
            pinEngine: true,
            temperature: SYSTEM_TOOL_AND_SYNTHESIS_TEMPERATURE
          });
          const raw = String(dRes?.reply || '');
          const m = raw.match(/\[[\s\S]*\]/);
          if (m) {
            const parsed = JSON.parse(m[0]);
            if (Array.isArray(parsed) && parsed.length > 0) {
              plan = parsed.slice(0, 6).map((s, i) => ({
                id: String(s?.id || `s${i + 1}`),
                title: extractCleanSubtaskTitle(String(s?.title || s?.prompt || `Subtask ${i + 1}`)),
                weight: ['light', 'heavy', 'vision'].includes(String(s?.weight || '').toLowerCase())
                  ? String(s.weight).toLowerCase()
                  : classifyTaskWeight(String(s?.prompt || s?.title || '')),
                prompt: String(s?.prompt || s?.instruction || s?.title || '')
              }));
              decomposedBy = `${plannerPick.node.nodeName}:${dRes.model}`;
            }
          }
        } catch {}
      }
      if (plan.length === 0) {
        plan = [{
          id: 's1',
          title: extractCleanSubtaskTitle(instruction, 'Primary task'),
          weight: classifyTaskWeight(instruction),
          prompt: instruction
        }];
        decomposedBy = 'fallback-single';
      }
    }

    const normalized = normalizeFanOutSubtasks(plan, instruction, { minRealChars: 40, callerExplicit });
    plan = normalized.plan.map((s, idx) => ({
      ...s,
      id: String(s.id || `s${idx + 1}`),
      weight: ['light', 'heavy', 'vision'].includes(String(s?.weight || '').toLowerCase())
        ? String(s.weight).toLowerCase()
        : classifyTaskWeight(String(s?.prompt || s?.title || ''))
    }));
    if (normalized.collapsedToSingle) {
      decomposedBy = 'single-unified';
    }

    const fanStart = Date.now();
    const canUseRotatingApi = !wantsLocalPrivacy && !pinLocal && engine === 'auto' && this._hasHealthyExternalApi(roster);
    // Pre-assign targets sequentially so round-robin cursor + simulated in-flight counts distribute across distinct nodes!
    const plannedCounts = new Map(
      Array.from(this.activeWorkByNode.entries()).map(([k, v]) => [k, v.size])
    );
    const assignments = plan.map((st, idx) => {
      const subId = String(st.id || `s${idx + 1}`);
      const subPrompt = String(st.prompt || st.instruction || st.title || '');
      const explicitWeight = String(st.weight || st.tier || '').trim().toLowerCase();
      const requestedModel = String(st.model || '').trim();
      const think = typeof st.think === 'boolean' ? st.think : undefined;
      const explicitNode = st.targetNodeId
        ? roster.find((r) => r && r.online !== false && (r.nodeId === st.targetNodeId || String(r.nodeName || '').toLowerCase() === String(st.targetNodeId).toLowerCase()) && (r.ollamaAvailable || r.splashAvailable || r.omlxAvailable || r.lmstudioAvailable || r.unslothAvailable || r.strataAvailable || r.basaltAvailable || r.magnitudeAvailable))
        : null;
      const pick = explicitNode
        ? {
            node: explicitNode,
            weight: ['light', 'heavy', 'vision'].includes(explicitWeight) ? explicitWeight : classifyTaskWeight(subPrompt),
            reason: `caller targetNodeId (${explicitNode.nodeName})`
          }
        : pickBalancedNodeForTask(
            roster,
            { instruction: subPrompt, explicitWeight },
            { roundRobinState: this.roundRobinState, activeWorkByNode: plannedCounts }
          );
      if (pick.node?.nodeId) {
        plannedCounts.set(pick.node.nodeId, (plannedCounts.get(pick.node.nodeId) || 0) + 1);
      }
      const useAutoApi = canUseRotatingApi && !st.targetNodeId && !pinLocal;
      return {
        subId,
        title: String(st.title || subId),
        prompt: subPrompt,
        weight: explicitWeight,
        requestedModel,
        think,
        pick,
        hasExplicitTarget: Boolean(st.targetNodeId),
        useAutoApi
      };
    });

    const runWithAbortTimeout = async (fn, timeoutMs, ctrl) => {
      const ms = Math.max(0, Number(timeoutMs) || 0);
      if (ms <= 0) return fn(ctrl.signal);
      let timer = null;
      try {
        return await Promise.race([
          Promise.resolve().then(() => fn(ctrl.signal)),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              const e = new Error(`Subtask timeout sau ${Math.round(ms / 1000)}s`);
              e.code = 'FANOUT_SUBTASK_TIMEOUT';
              try { ctrl.abort(e); } catch {}
              reject(e);
            }, ms);
            if (typeof timer.unref === 'function') timer.unref();
          })
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    this.postBusMessage({
      from,
      to: `Swarm (${assignments.length} subtasks)`,
      channel: 'fan-out',
      content: `[${rid}] Khởi chạy ${assignments.length} tác vụ song song: ${assignments.map((a) => `${a.subId}→${a.useAutoApi ? 'API/Auto' : (a.pick.node?.nodeName || 'none')}`).join(', ')}`
    });

    const settled = await Promise.allSettled(
      assignments.map(async ({ subId, title, prompt: subPrompt, weight: explicitWeight, requestedModel, think, pick, hasExplicitTarget, useAutoApi }) => {
        const t0 = Date.now();
        if (!pick.node && !useAutoApi) {
          const rec = this.recordDispatchTelemetry({
            root_task_id: rid,
            subtask_id: subId,
            node_id: '',
            node_name: '',
            model: '',
            weight: pick.weight,
            duration_ms: 0,
            tokens: 0,
            ok: false,
            error: pick.reason
          });
          return { subtask_id: subId, title, ok: false, weight: pick.weight, routingReason: pick.reason, error: pick.reason, telemetry: rec };
        }
        const targetNodeId = pick.node?.nodeId || cfg.nodeId || '';
        const targetNodeName = pick.node?.nodeName || cfg.nodeName || targetNodeId;
        const hasNodeModels = Array.isArray(pick.node?.models) && pick.node.models.length > 0;
        const canUseRequested = Boolean(requestedModel)
          && requestedModel.toLowerCase() !== 'auto'
          && (!hasNodeModels || pick.node.models.includes(requestedModel));
        const chosenModel = canUseRequested
          ? requestedModel
          : (pick.node?.activeModel || pick.node?.models?.[0] || '');
        const detListSub = Array.isArray(pick.node?.detected_engines) ? pick.node.detected_engines : [];
        const pickAltSub = !pick.node?.ollamaAvailable
          ? ['splash', 'omlx', 'lmstudio']
              .map((t) => detListSub.find((e) => e && String(e.type || '').toLowerCase() === t && e.running && Array.isArray(e.active_models) && e.active_models.length > 0))
              .find(Boolean)
          : null;
        const subEngine = useAutoApi ? 'auto' : (pickAltSub ? String(pickAltSub.type).toLowerCase() : 'local-ai');
        const subEndpoint = String(pickAltSub?.base_url || '');
        const gpuLimit = Math.max(1, Number(pickAltSub?.max_concurrency || pick.node?.ollamaNumParallel || process.env.OLLAMA_NUM_PARALLEL || 1));

        const subCtrl = new AbortController();
        const flowId = this.matrix?.beginFlow({
          fromNodeId: cfg.nodeId || '',
          fromNodeName: from || cfg.nodeName || 'Swarm',
          toNodeId: useAutoApi ? '__external_api__' : targetNodeId,
          toNodeName: useAutoApi ? 'External API Cloud' : targetNodeName,
          actionType: useAutoApi ? 'api-call' : 'ai-work',
          actionLabel: `Fan-Out [${subId}]: ${title}`,
          engine: subEngine,
          model: useAutoApi ? 'auto-rotate' : chosenModel,
          detail: subPrompt.slice(0, 90),
          signal: subCtrl.signal
        });

        let queuedMs = 0;
        let inferenceMs = 0;
        let flowStatus = 'error';
        let flowDetail = '';
        let flowModel = useAutoApi ? 'auto' : chosenModel;

        try {
          const callSpec = {
            targetNodeId,
            engine: subEngine,
            model: useAutoApi ? '' : chosenModel,
            prompt: subPrompt,
            pinEngine: !useAutoApi,
            wantsLocalPrivacy,
            rootTaskId: rid,
            ...(typeof think === 'boolean' ? { think } : {})
          };
          const executeSubCall = async () => {
            const infStart = Date.now();
            try {
              const out = await runWithAbortTimeout(
                (sig) => this.callNodeAi({ ...callSpec, signal: sig }),
                subtaskTimeoutMs,
                subCtrl
              );
              inferenceMs = Math.max(0, Date.now() - infStart);
              return out;
            } catch (e) {
              inferenceMs = Math.max(0, Date.now() - infStart);
              throw e;
            }
          };

          const r = useAutoApi
            ? await executeSubCall()
            : await this.engineSlots.run(
                { nodeId: targetNodeId, engineType: subEngine, endpoint: subEndpoint, limit: gpuLimit },
                ({ waitedMs }) => {
                  queuedMs = waitedMs;
                  return executeSubCall();
                },
                { signal: null }
              );

          if (r?.ok === false) {
            throw new Error(r?.error || 'Local AI returned ok=false');
          }
          flowStatus = 'done';
          flowModel = r?.model || flowModel;
          const duration_ms = Date.now() - t0;
          const tokens = estimateTextTokens(subPrompt) + estimateTextTokens(r?.reply || '');
          const rec = this.recordDispatchTelemetry({
            root_task_id: rid,
            subtask_id: subId,
            node_id: r?.nodeId || targetNodeId,
            node_name: r?.nodeName || targetNodeName,
            model: r?.model || chosenModel,
            weight: pick.weight,
            duration_ms,
            tokens,
            ok: true
          });
          this.postBusMessage({
            from,
            to: `${rec.node_name} (${rec.model})`,
            channel: 'fan-out',
            content: `[${rid}/${subId} • ${pick.weight}] ${title}: ${subPrompt.slice(0, 140)}${r?.failoverTrail ? ` | ${r.failoverTrail}` : ''}`
          });
          return {
            subtask_id: subId,
            title,
            ok: true,
            node_id: rec.node_id,
            node_name: rec.node_name,
            model: rec.model,
            weight: pick.weight,
            duration_ms,
            queued_ms: queuedMs,
            inference_ms: inferenceMs,
            tokens,
            routingReason: pick.reason,
            ...(r?.failoverTrail ? { failoverTrail: r.failoverTrail } : {}),
            reply: r?.reply || '',
            telemetry: rec
          };
        } catch (err) {
          const firstErr = String(err?.message || err || 'Primary node failed');
          flowDetail = firstErr;
          const primaryDur = Date.now() - t0;
          const primaryRec = this.recordDispatchTelemetry({
            root_task_id: rid,
            subtask_id: subId,
            node_id: targetNodeId,
            node_name: targetNodeName,
            model: chosenModel,
            weight: pick.weight,
            duration_ms: primaryDur,
            tokens: estimateTextTokens(subPrompt),
            ok: false,
            error: firstErr
          });

          const isTimeoutAbort = err?.code === 'FANOUT_SUBTASK_TIMEOUT' || subCtrl.signal.aborted;
          const subFailTrail = String(
            err?.failoverTrail
            || (Array.isArray(err?.failoverSteps) && err.failoverSteps.length > 0 ? formatFailoverTrail(err.failoverSteps) : '')
            || formatFailoverTrail([useAutoApi ? `API[${isTimeoutAbort ? 'timeout' : 'err'}]` : `Local[${targetNodeName}:${isTimeoutAbort ? 'timeout' : 'err'}]`])
          );
          const fallbackRoster = (!isTimeoutAbort && pick.node)
            ? filterFallbackRoster(roster, pick.node, firstErr)
            : [];
          if (fallbackRoster.length > 0 && !hasExplicitTarget) {
            const fbPick = pickBalancedNodeForTask(
              fallbackRoster,
              { instruction: subPrompt, explicitWeight: explicitWeight || '' },
              { roundRobinState: this.roundRobinState, activeWorkByNode: this.activeWorkByNode }
            );
            if (fbPick.node) {
              const fbModel = fbPick.node.activeModel || fbPick.node.models?.[0] || '';
              const fbGpuLimit = Math.max(1, Number(fbPick.node.ollamaNumParallel || process.env.OLLAMA_NUM_PARALLEL || 1));
              const fbStart = Date.now();
              const fbCtrl = new AbortController();
              try {
                const fbRes = await this.nodeGpuQueue.run(
                  fbPick.node.nodeId,
                  fbGpuLimit,
                  () => runWithAbortTimeout(
                    (sig) => this.callNodeAi({
                      targetNodeId: fbPick.node.nodeId,
                      engine: 'local-ai',
                      model: fbModel,
                      prompt: subPrompt,
                      pinEngine: true,
                      wantsLocalPrivacy,
                      rootTaskId: rid,
                      signal: sig,
                      ...(typeof think === 'boolean' ? { think } : {})
                    }),
                    subtaskTimeoutMs,
                    fbCtrl
                  )
                );
                if (fbRes?.ok === false) {
                  throw new Error(fbRes?.error || 'Fallback Local AI returned ok=false');
                }
                flowStatus = 'done';
                flowModel = fbRes?.model || fbModel;
                flowDetail = `failover → ${fbPick.node.nodeName}`;
                const duration_ms = Date.now() - t0;
                const tokens = estimateTextTokens(subPrompt) + estimateTextTokens(fbRes?.reply || '');
                const fbRec = this.recordDispatchTelemetry({
                  root_task_id: rid,
                  subtask_id: `${subId}-fb`,
                  node_id: fbRes?.nodeId || fbPick.node.nodeId,
                  node_name: fbRes?.nodeName || fbPick.node.nodeName,
                  model: fbRes?.model || fbModel,
                  weight: pick.weight,
                  duration_ms: Date.now() - fbStart,
                  tokens,
                  ok: true
                });
                const trail = formatFailoverTrail([
                  `Local[${targetNodeName}:err]`,
                  `Local[${fbRec.node_name}:ok]`
                ]);
                this.postBusMessage({
                  from,
                  to: `${fbRec.node_name} (${fbRec.model})`,
                  channel: 'fan-out',
                  content: `🔁 Failover [${rid}/${subId}] ${trail} (${firstErr.slice(0, 80)})`
                });
                return {
                  subtask_id: subId,
                  title,
                  ok: true,
                  node_id: fbRec.node_id,
                  node_name: fbRec.node_name,
                  model: fbRec.model,
                  weight: pick.weight,
                  duration_ms,
                  queued_ms: queuedMs,
                  inference_ms: inferenceMs,
                  tokens,
                  routingReason: pick.reason,
                  failoverFrom: targetNodeName,
                  failoverError: firstErr,
                  failoverTrail: trail,
                  reply: fbRes?.reply || '',
                  telemetry: fbRec
                };
              } catch (fbErr) {
                const fbErrMsg = String(fbErr?.message || fbErr || 'Fallback failed');
                flowDetail = fbErrMsg;
                const fbFailRec = this.recordDispatchTelemetry({
                  root_task_id: rid,
                  subtask_id: `${subId}-fb`,
                  node_id: fbPick.node.nodeId,
                  node_name: fbPick.node.nodeName,
                  model: fbModel,
                  weight: pick.weight,
                  duration_ms: Date.now() - fbStart,
                  tokens: estimateTextTokens(subPrompt),
                  ok: false,
                  error: fbErrMsg
                });
                return {
                  subtask_id: subId,
                  title,
                  ok: false,
                  node_id: fbFailRec.node_id,
                  node_name: fbFailRec.node_name,
                  model: fbFailRec.model,
                  weight: pick.weight,
                  duration_ms: Date.now() - t0,
                  queued_ms: queuedMs,
                  inference_ms: inferenceMs,
                  tokens: fbFailRec.tokens,
                  routingReason: pick.reason,
                  failoverAttempted: true,
                  failoverNode: fbPick.node.nodeName,
                  error: `${firstErr} | failover(${fbPick.node.nodeName}): ${fbErrMsg}`,
                  telemetry: fbFailRec
                };
              }
            }
          }

          return {
            subtask_id: subId,
            title,
            ok: false,
            node_id: primaryRec.node_id,
            node_name: primaryRec.node_name,
            model: primaryRec.model,
            weight: pick.weight,
            duration_ms: primaryDur,
            queued_ms: queuedMs,
            inference_ms: inferenceMs,
            tokens: primaryRec.tokens,
            routingReason: pick.reason,
            failoverTrail: subFailTrail,
            error: `${firstErr} [${subFailTrail}]`,
            telemetry: primaryRec
          };
        } finally {
          if (flowId) {
            this.matrix?.endFlow(flowId, { status: flowStatus, model: flowModel, detail: flowDetail });
          }
        }
      })
    );

    const results = settled.map((s) => (s.status === 'fulfilled' ? s.value : { ok: false, error: s.reason?.message || String(s.reason) }));
    const totalTokens = results.reduce((sum, r) => sum + (Number(r.tokens) || 0), 0);
    return {
      ok: results.some((r) => r.ok),
      mode: normalized.collapsedToSingle ? 'single' : 'fan-out',
      root_task_id: rid,
      decomposedBy,
      subtaskCount: results.length,
      succeededCount: results.filter((r) => r.ok).length,
      failedCount: results.filter((r) => !r.ok).length,
      failoverCount: results.filter((r) => Boolean(r.failoverFrom || r.failoverTrail)).length,
      total_duration_ms: Date.now() - fanStart,
      total_tokens: totalTokens,
      results
    };
  }

  // Public guarded entry: circuit breaker + telemetry + local->cloud & CLI->CLI/LocalAI failover.
  async callNodeAi(args = {}) {
    const startedAt = Date.now();
    const rawEngine = String(args.engine || 'local-ai');
    const engine = rawEngine;
    const isAutoEngine = rawEngine.toLowerCase() === 'auto';
    const isCliEng = CLI_ENGINE_SET.has(engine.toLowerCase());
    const targetId = args.targetNodeId || this.getConfig().nodeId;
    const cbKey = nodeEngineKey(targetId, engine);
    const msgOf = (err) => String(err?.message || err || '').slice(0, 220);

    // 3-Tier Automatic Routing: Rotating External API -> Primary Local AI -> Secondary Local AI Queue
    if (isAutoEngine && !args.failoverFrom) {
      const hasMedia = (Array.isArray(args.images) && args.images.length > 0) || (Array.isArray(args.imageParts) && args.imageParts.length > 0);
      const blockCloudMedia = hasMedia && this.getConfig?.()?.mediaStorage?.blockMediaToCloudApi !== false;
      const allowCloud = !args.wantsLocalPrivacy && !blockCloudMedia && this._hasHealthyExternalApi();
      let apiTrail = [];
      let apiReason = 'API không khả dụng';
      if (allowCloud) {
        try {
          const apiRes = await this.callNodeAi({
            ...args,
            engine: 'external-api',
            noFailover: true,
            failoverFrom: 'auto-tier-a'
          });
          if (apiRes?.reply && apiRes?.ok !== false) {
            return apiRes;
          }
          apiTrail = ['API[empty]'];
          apiReason = 'External API trả về rỗng';
        } catch (apiErr) {
          const aborted = apiErr?.code === 'JOB_CANCELLED' || apiErr?.name === 'AbortError' || args.signal?.aborted;
          if (aborted) throw apiErr;
          apiTrail = Array.isArray(apiErr?.failoverSteps) && apiErr.failoverSteps.length > 0
            ? [...apiErr.failoverSteps]
            : ['API[exhausted]'];
          apiReason = msgOf(apiErr);
        }
      } else {
        apiTrail = [args.wantsLocalPrivacy ? 'API[local-only]' : 'API[unavailable]'];
      }
      const localRes = await this._tryLocalFailoverChain(
        { ...args, engine: 'local-ai', model: '' },
        apiReason,
        { trail: apiTrail }
      );
      if (localRes) return localRes;
      const err = new Error(`Tất cả API xoay vòng và Local AI đều lỗi/bận (${formatFailoverTrail(apiTrail)}): ${apiReason}`);
      err.code = 'ALL_TIERS_EXHAUSTED';
      err.failoverSteps = apiTrail;
      err.failoverTrail = formatFailoverTrail(apiTrail);
      throw err;
    }

    if (!this.breakers.allow(cbKey)) {
      let fail = null;
      if (args.noFailover !== true) {
        if (isCliEng) {
          fail = await this._tryCliFailover(args, `circuit breaker mở cho ${cbKey}`);
        } else if (engine.toLowerCase() === 'external-api') {
          fail = await this._tryLocalFailoverChain(args, `circuit breaker mở cho ${cbKey}`, { trail: ['API[exhausted]'] });
        } else {
          fail = await this._tryCloudFailover(args, `circuit breaker mở cho ${cbKey}`);
          if (!fail && ['local-ai', 'strata', 'basalt', 'magnitude', 'unsloth', 'gpt4all'].includes(engine.toLowerCase())) {
            fail = await this._tryLocalFailoverChain(args, `circuit breaker mở cho ${cbKey}`, {
              trail: [`Local[${targetId}:cooldown]`],
              excludeNodeIds: [targetId]
            });
          }
        }
      }
      if (fail) return fail;
      const err = new Error(`Nguồn ${cbKey} đang tạm ngắt sau lỗi liên tiếp; thử lại sau ít giây.`);
      err.code = 'CIRCUIT_OPEN';
      throw err;
    }

    if (args.bypassLoopBreaker !== true && (args.rootTaskId || args.loopKey)) {
      const lb = this.loopBreaker.check({
        callerKey: String(args.loopKey || `${args.rootTaskId}::${targetId}::${engine}`),
        messages: args.messages,
        prompt: args.prompt,
        model: args.model
      });
      if (!lb.allow) {
        const err = new Error(`[TunLink Loop-Breaker] ${lb.error}`);
        err.code = 'SWARM_LOOP_ABORTED';
        err.loopBreaker = lb;
        throw err;
      }
    }

    const workToken = this.beginNodeWork(targetId, { rootTaskId: args.rootTaskId || '', model: args.model || '', from: args.from || '' });
    try {
      let invokeArgs = isCliEng && !args.failoverFrom && args.deferLocalFallback === undefined
        ? { ...args, deferLocalFallback: true }
        : args;
      const isLocalEngine = ['local-ai', 'ollama', 'strata', 'basalt', 'magnitude', 'unsloth', 'gpt4all'].includes(engine.toLowerCase());
      const explicitSlugForCall = String(invokeArgs.memoryProfile || invokeArgs.memory_profile || '').trim().toLowerCase();
      if (this.brainHub && isLocalEngine && invokeArgs.disable_memory_inject !== true && invokeArgs.disableMemoryInject !== true) {
        try {
          const profSlug = explicitSlugForCall || 'default';
          const profObj = this.centralMemoryProfiles?.getProfile?.(profSlug) || null;
          const idHeader = await this.brainHub.buildIdentityHotHeader(profSlug, profObj);
          if (idHeader) {
            const existingMsgs = Array.isArray(invokeArgs.messages) ? invokeArgs.messages : [];
            const alreadyHas = existingMsgs.some((m) => String(m?.content || '').includes('<user_identity')) || String(invokeArgs.prompt || '').includes('<user_identity');
            if (!alreadyHas) {
              if (existingMsgs.length > 0) {
                const nextMsgs = existingMsgs.map((m) => ({ ...m }));
                const sysIdx = nextMsgs.findIndex((m) => String(m?.role || '').toLowerCase() === 'system');
                if (sysIdx >= 0 && typeof nextMsgs[sysIdx].content === 'string') {
                  nextMsgs[sysIdx].content = `${idHeader}\n\n${nextMsgs[sysIdx].content}`;
                } else {
                  nextMsgs.unshift({ role: 'system', content: idHeader });
                }
                invokeArgs = { ...invokeArgs, messages: nextMsgs };
              } else if (invokeArgs.prompt) {
                invokeArgs = { ...invokeArgs, prompt: `${idHeader}\n\n${invokeArgs.prompt}` };
              }
            }
          }
        } catch {}
      }
      if (
        isLocalEngine &&
        (this.centralMemoryProfiles || this.centralMemory) &&
        this.getConfig()?.memoryAutoInject !== false &&
        invokeArgs.disable_memory_inject !== true &&
        invokeArgs.disableMemoryInject !== true &&
        !hasSharedMemoryTag(invokeArgs)
      ) {
        try {
          if (this.centralMemoryProfiles) {
            const explicitSlug = String(invokeArgs.memoryProfile || invokeArgs.memory_profile || '').trim();
            let resolvedProfile = null;
            try {
              resolvedProfile = this.centralMemoryProfiles.resolveProfileForRequest({
                explicitSlug,
                keyProfile: invokeArgs.keyMemoryProfile || '',
                lockKeyProfile: Boolean(invokeArgs.lockMemoryProfile),
                project: invokeArgs.project || ''
              });
            } catch {
              resolvedProfile = this.centralMemoryProfiles.getProfile('default');
            }
            const bundle = resolvedProfile
              ? this.centralMemoryProfiles.getServiceForProfile(resolvedProfile.slug)
              : null;
            if (bundle) {
              invokeArgs = await bundle.service.applyPreInjectToCallArgs(invokeArgs, {
                profile: bundle.profile,
                maxTokens: bundle.profile.maxTokens || Number(process.env.MEMORY_INJECT_MAX_TOKENS || this.getConfig()?.memoryInjectMaxTokens || 600),
                timeoutMs: 300
              });
            }
          } else if (this.centralMemory) {
            const maxTokens = Number(process.env.MEMORY_INJECT_MAX_TOKENS || this.getConfig()?.memoryInjectMaxTokens || 600);
            invokeArgs = await this.centralMemory.applyPreInjectToCallArgs(invokeArgs, {
              maxTokens,
              timeoutMs: 300
            });
          }
        } catch (memErr) {
          console.warn(`[MCP Memory] Pre-inject skipped: ${memErr?.message || memErr}`);
        }
      }
      const res = await this._callNodeAiCore(invokeArgs);
      let finalRes = res;
      if (
        args.autoContinue !== false
        && !args.noContinue
        && !args.signal?.aborted
        && (Date.now() - startedAt) <= 60_000
        && res
        && typeof res.reply === 'string'
        && detectTruncatedReply(res.reply, res)
      ) {
        let combined = res.reply;
        let lastMeta = res;
        let contCount = 0;
        const contDeadline = Date.now() + 90_000;
        const maxCont = Math.max(0, Math.min(MAX_AUTO_CONTINUATIONS, Number(args.maxContinuations ?? MAX_AUTO_CONTINUATIONS)));
        while (contCount < maxCont && !args.signal?.aborted && Date.now() < contDeadline && detectTruncatedReply(combined, lastMeta)) {
          contCount += 1;
          const tail = combined.slice(-600);
          const baseMsgs = Array.isArray(invokeArgs.messages) && invokeArgs.messages.length > 0
            ? invokeArgs.messages
            : (invokeArgs.prompt ? [{ role: 'user', content: String(invokeArgs.prompt) }] : []);
          const remainingMs = Math.max(5_000, Math.min(45_000, contDeadline - Date.now()));
          const contCtrl = new AbortController();
          const onCallerAbort = () => contCtrl.abort(args.signal?.reason);
          if (args.signal) args.signal.addEventListener('abort', onCallerAbort, { once: true });
          const contTimer = setTimeout(() => contCtrl.abort(new Error('AUTO_CONTINUE_TIMEOUT')), remainingMs);
          contTimer.unref?.();
          let contRes = null;
          try {
            contRes = await this._callNodeAiCore({
              ...invokeArgs,
              signal: contCtrl.signal,
              messages: [
                ...baseMsgs,
                { role: 'assistant', content: tail },
                { role: 'user', content: 'Hãy tiếp tục chính xác từ chỗ bạn vừa bị ngắt, không lặp lại phần trước, hoàn tất đầy đủ câu trả lời.' }
              ],
              prompt: ''
            });
          } catch {
            contRes = null;
          } finally {
            clearTimeout(contTimer);
            if (args.signal) args.signal.removeEventListener('abort', onCallerAbort);
          }
          if (!contRes || !contRes.reply || !String(contRes.reply).trim()) break;
          combined = stitchContinuationText(combined, contRes.reply);
          lastMeta = contRes;
        }
        finalRes = { ...res, reply: combined, autoContinuations: contCount };
      }
      if (finalRes?.usedFallbackApi) {
        const fbErr = (Array.isArray(finalRes.cliLogs) && finalRes.cliLogs.length > 0 ? finalRes.cliLogs[finalRes.cliLogs.length - 1] : '') || 'CLI fell back to External API';
        this.breakers.failure(cbKey, { rateLimit: false, error: String(fbErr).slice(0, 220) });
        this.telemetry.record({ key: cbKey, ok: false, latencyMs: Date.now() - startedAt, error: String(fbErr).slice(0, 220) });
      } else {
        this.breakers.success(cbKey);
        this.telemetry.record({ key: cbKey, ok: true, latencyMs: Date.now() - startedAt });
        this.warmPool.touch(targetId, { nodeName: finalRes?.nodeName || '', latencyMs: Date.now() - startedAt });
      }
      return finalRes;
    } catch (err) {
      const aborted = err?.code === 'JOB_CANCELLED' || err?.name === 'AbortError' || args.signal?.aborted;
      const message = msgOf(err);
      if (aborted) {
        this.breakers.releaseProbe?.(cbKey);
        throw err;
      }
      const rateLimited = Boolean(err?.isQuotaError) || isCliQuotaError(message) || /\b429\b|rate.?limit|quota|too many requests/i.test(message);
      this.breakers.failure(cbKey, {
        rateLimit: rateLimited,
        cooldownMs: Math.max(0, Number(err?.retryAfterMs) || 0),
        error: message
      });
      this.telemetry.record({ key: cbKey, ok: false, latencyMs: Date.now() - startedAt, error: message });
      this.warmPool.markCold(targetId, message);
      let fail = null;
      if (isCliEng) {
        fail = await this._tryCliFailover(args, message, err);
      } else if (engine.toLowerCase() === 'external-api') {
        const apiTrail = Array.isArray(err?.failoverSteps) && err.failoverSteps.length > 0
          ? [...err.failoverSteps]
          : ['API[exhausted]'];
        fail = await this._tryLocalFailoverChain(args, message, { trail: apiTrail });
      } else {
        fail = await this._tryCloudFailover(args, message);
        if (!fail && ['local-ai', 'strata', 'basalt', 'magnitude', 'unsloth', 'gpt4all'].includes(engine.toLowerCase())) {
          fail = await this._tryLocalFailoverChain(args, message, {
            trail: [`Local[${targetId}:err]`],
            excludeNodeIds: [targetId]
          });
        }
      }
      if (fail) return fail;
      throw err;
    } finally {
      this.endNodeWork(targetId, workToken);
    }
  }

  async _tryCliFailover(args = {}, reason = '', origErr = null) {
    const engine = String(args.engine || '').trim().toLowerCase();
    if (!CLI_ENGINE_SET.has(engine)) return null;
    if (args.noFailover || args.failoverFrom || args.signal?.aborted) return null;

    const cfg = this.getConfig();
    const failedNodeId = origErr?.failedNodeId || args.targetNodeId || cfg.nodeId;
    const rawImages = (Array.isArray(args.images) && args.images.length > 0
      ? args.images
      : (Array.isArray(args.imageParts) ? args.imageParts.map((p) => p?.base64) : []))
      .filter((img) => typeof img === 'string' && img.length > 0);
    const hasMedia = rawImages.length > 0;
    const blockCloudForMedia = hasMedia && cfg?.mediaStorage?.blockMediaToCloudApi !== false;
    const promptText = String(args.prompt || args.messages?.[args.messages?.length - 1]?.content || '');

    let roster = [];
    try {
      const nodes = await this.getLinkedNodes();
      roster = buildAiRoster(Array.isArray(nodes) ? nodes : []);
    } catch {}

    // 1. Try other online desktop Swarm machines that still have healthy CLIs
    const peerCliNodes = roster.filter((r) => {
      if (!r || r.online === false || r.nodeId === failedNodeId) return false;
      if (r.deviceType === 'mobile' || r.platform === 'android') return false;
      const clis = Array.isArray(r.clis) ? r.clis : [];
      if (clis.length === 0) return false;
      if (this.breakers.state(nodeEngineKey(r.nodeId, 'auto-rotate')).state === 'open') return false;
      return clis.some((c) => this.breakers.state(nodeEngineKey(r.nodeId, c)).state !== 'open');
    });

    for (const cliNode of peerCliNodes) {
      if (args.signal?.aborted) return null;
      try {
        const res = await this._callNodeAiCore({
          ...args,
          targetNodeId: cliNode.nodeId,
          engine: 'auto-rotate',
          model: '',
          deferLocalFallback: true,
          failoverFrom: `cli-failover:${failedNodeId}:${engine}`
        });
        if (res?.reply && res?.ok !== false) {
          this.breakers.success(nodeEngineKey(cliNode.nodeId, 'auto-rotate'));
          try {
            this.recordLog?.({
              kind: 'failover',
              engine,
              status: 'cli-peer',
              message: `CLI ${engine} (${failedNodeId}) hết quota/lỗi → chuyển CLI trên ${cliNode.nodeName} (${res.engine})`
            });
          } catch {}
          return { ...res, failover: true, failoverFromEngine: engine, failoverReason: reason };
        }
      } catch (peerErr) {
        this.breakers.failure(nodeEngineKey(cliNode.nodeId, 'auto-rotate'), {
          rateLimit: isCliQuotaError(peerErr?.message),
          error: peerErr?.message || 'peer CLI failover failed'
        });
      }
    }

    // 2. Try External API Pool (respecting wantsLocalPrivacy and blockMediaToCloudApi)
    const poolState = this.aiPool?.getPublicState?.();
    const allowExt =
      !args.wantsLocalPrivacy &&
      !blockCloudForMedia &&
      poolState?.rotation?.fallbackToExternalApi !== false &&
      typeof this.callMeshExternalApi === 'function' &&
      (poolState?.apiProviders || []).some((p) => p.enabled && p.provider !== 'strata' && (p.hasKey || p.provider === 'custom') && !p.inCooldown);
    if (allowExt) {
      try {
        const res = await this._callNodeAiCore({
          ...args,
          targetNodeId: cfg.nodeId,
          engine: 'external-api',
          model: '',
          failoverFrom: `cli-failover:${failedNodeId}:${engine}`
        });
        if (res?.reply) {
          try {
            this.recordLog?.({
              kind: 'failover',
              engine,
              status: 'cloud',
              message: `CLI ${engine} hết quota/lỗi (${reason.slice(0, 80)}) → chuyển External API (${res.model})`
            });
          } catch {}
          return { ...res, failover: true, failoverFromEngine: engine, failoverReason: reason };
        }
      } catch {}
    }

    // 3. Guarantee Local AI failover: iterate across ALL healthy online Local AI Swarm nodes & local engines
    const localNodes = roster
      .filter((r) => isLocalCapableRosterNode(r))
      .sort((a, b) => {
        const aBusy = Number(Boolean(!a.busy));
        const bBusy = Number(Boolean(!b.busy));
        if (bBusy !== aBusy) return bBusy - aBusy;
        const aSelf = a.nodeId === failedNodeId ? 1 : 0;
        const bSelf = b.nodeId === failedNodeId ? 1 : 0;
        if ((b.vramGb || 0) !== (a.vramGb || 0)) return (b.vramGb || 0) - (a.vramGb || 0);
        return bSelf - aSelf;
      });

    for (const r of localNodes) {
      if (args.signal?.aborted) return null;
      const nodeEngines = [];
      if (r.ollamaAvailable && Array.isArray(r.models) && r.models.length > 0) {
        const pickedMod = r.activeModel || pickBestModelForTask(promptText, r.models, r.activeModel)?.recommendedModel || r.models[0];
        nodeEngines.push({ engine: 'local-ai', model: pickedMod });
      }
      if (r.splashAvailable) {
        nodeEngines.push({ engine: 'splash', model: r.splashModels?.[0] || r.activeModel || 'auto' });
      }
      if (r.omlxAvailable) {
        nodeEngines.push({ engine: 'omlx', model: r.omlxModels?.[0] || r.activeModel || 'auto' });
      }
      if (r.lmstudioAvailable) {
        nodeEngines.push({ engine: 'lmstudio', model: r.lmstudioModels?.[0] || r.activeModel || 'auto' });
      }
      if (r.strataAvailable) {
        nodeEngines.push({ engine: 'strata', model: r.strataModels?.[0] || 'auto' });
      }
      if (r.basaltAvailable) {
        nodeEngines.push({ engine: 'basalt', model: r.basaltModels?.[0] || 'auto' });
      }
      if (r.magnitudeAvailable) {
        nodeEngines.push({ engine: 'magnitude', model: r.magnitudeModels?.[0] || 'auto' });
      }
      if (r.unslothAvailable) {
        nodeEngines.push({ engine: 'unsloth', model: r.unslothModels?.[0] || 'auto' });
      }
      if (r.gpt4allAvailable) {
        nodeEngines.push({ engine: 'gpt4all', model: r.gpt4allModels?.[0] || 'auto' });
      }

      for (const spec of nodeEngines) {
        if (args.signal?.aborted) return null;
        if (this.breakers.state(nodeEngineKey(r.nodeId, spec.engine)).state === 'open') continue;
        try {
          const res = await this._callNodeAiCore({
            ...args,
            targetNodeId: r.nodeId,
            engine: spec.engine,
            model: spec.model,
            pinEngine: true,
            deferLocalFallback: false,
            failoverFrom: `cli-failover:${failedNodeId}:${engine}`
          });
          if (res?.reply) {
            this.breakers.success(nodeEngineKey(r.nodeId, spec.engine));
            try {
              this.recordLog?.({
                kind: 'failover',
                engine,
                status: 'local-ai',
                message: `CLI ${engine} hết quota/lỗi → tự động điều phối sang Local AI ${r.nodeName} (${res.model || spec.model})`
              });
            } catch {}
            return { ...res, failover: true, failoverFromEngine: engine, failoverReason: reason };
          }
        } catch (localErr) {
          this.breakers.failure(nodeEngineKey(r.nodeId, spec.engine), {
            error: localErr?.message || 'Local AI failover failed'
          });
        }
      }
    }

    return null;
  }

  async _tryCloudFailover(args = {}, reason = '') {
    const engine = String(args.engine || 'local-ai');
    if (args.noFailover || args.failoverFrom || args.wantsLocalPrivacy) return null;
    if (!['local-ai', 'strata', 'basalt', 'magnitude', 'unsloth', 'gpt4all'].includes(engine)) return null;
    if (args.signal?.aborted) return null;
    if (process.env.TUNLINK_LOCAL_TO_CLOUD_FAILOVER === '0') return null;
    const poolState = this.aiPool?.getPublicState?.();
    if (this.getConfig?.()?.autoEscalateLocalToApi === false || poolState?.rotation?.autoEscalateLocalToApi === false) {
      return null;
    }
    const hasCloud = Boolean((poolState?.apiProviders || []).some((p) => p.enabled && p.provider !== 'strata' && (p.hasKey || p.provider === 'custom') && !p.inCooldown));
    if (!hasCloud || typeof this.callMeshExternalApi !== 'function') return null;
    try {
      const res = await this._callNodeAiCore({
        ...args,
        targetNodeId: this.getConfig().nodeId,
        engine: 'external-api',
        model: '',
        failoverFrom: `local-failover:${reason}`
      });
      try {
        this.recordLog?.({ kind: 'failover', engine, status: 'cloud', message: `Local lỗi (${reason.slice(0, 80)}) → chuyển External API` });
      } catch {}
      return { ...res, failover: true, failoverReason: reason };
    } catch {
      return null;
    }
  }

  async _callNodeAiCore({ targetNodeId, engine = 'local-ai', model = '', messages = [], prompt = '', images = [], imageParts = [], signal = null, onDelta = null, pinEngine = false, deferLocalFallback = false, noRelay = false, think = undefined, temperature = undefined }) {
    const optThink = typeof think === 'boolean' ? think : undefined;
    const optTemperature = (temperature !== undefined && temperature !== null && Number.isFinite(Number(temperature)))
      ? Number(temperature)
      : undefined;
    const cfg = this.getConfig();
    const resolved = this.resolveTarget(targetNodeId || cfg.nodeId, null);
    if (!resolved || (resolved.node?.viaHub && !resolved.baseUrl)) {
      if (!noRelay) {
        const relayMeta = resolved?.node || (typeof this.getKnownPeer === 'function' ? this.getKnownPeer(targetNodeId) : null);
        const hubNodeId = relayMeta?.hubNodeId || relayMeta?.viaHubNodeId || '';
        const hubResolved = hubNodeId && hubNodeId !== cfg.nodeId ? this.resolveTarget(hubNodeId, null) : null;
        if (hubResolved && hubResolved.baseUrl && !hubResolved.isSelf) {
          const relayRes = await peerRpcFetch(
            `${hubResolved.baseUrl}/api/ai-bus/ask`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(typeof this.peerAuthHeaders === 'function' ? this.peerAuthHeaders(hubResolved.peer) : {})
              },
              body: JSON.stringify({
                targetNodeId: relayMeta?.nodeId || targetNodeId,
                engine,
                model,
                messages,
                prompt,
                from: 'hub-relay',
                noRelay: true,
                ...(optThink !== undefined ? { think: optThink } : {}),
                ...(optTemperature !== undefined ? { temperature: optTemperature } : {})
              }),
              signal: signal || undefined
            },
            320000,
            `Hub-relay ${hubResolved.node?.nodeName || hubNodeId}`
          );
          const relayData = await relayRes.json().catch(() => ({}));
          if (!relayRes.ok || relayData.ok === false) {
            throw new Error(relayData.error || `Hub-relay HTTP ${relayRes.status}`);
          }
          return {
            ...relayData,
            relayedViaHub: hubNodeId,
            nodeName: relayData.nodeName || relayMeta?.nodeName || targetNodeId
          };
        }
      }
      if (!resolved) throw new Error(`Không tìm thấy máy AI: ${targetNodeId}`);
    }

    const rawImages = (Array.isArray(images) && images.length > 0
      ? images
      : (Array.isArray(imageParts) ? imageParts.map((p) => p?.base64) : []))
      .filter((img) => typeof img === 'string' && img.length > 0);
    const validImageParts = (Array.isArray(imageParts) && imageParts.length > 0
      ? imageParts
      : rawImages.map((b64) => ({ base64: b64, mimeType: 'image/jpeg' })))
      .filter((p) => p && typeof p.base64 === 'string' && p.base64.length > 0);

    // Parallel Local AI: when several engines are enabled on the same machine,
    // rotate requests between them ONLY when engine/model are not explicitly pinned.
    const hasPinnedModel = Boolean(model && String(model).trim() && String(model).trim().toLowerCase() !== 'auto');
    if (!pinEngine && !hasPinnedModel && ['local-ai', 'strata', 'basalt', 'magnitude', 'unsloth', 'gpt4all'].includes(engine)) {
      const prefLocal = String(resolved.node?.preferredLocalEngine || cfg.preferredLocalEngine || 'auto').toLowerCase();
      const cursorKey = String(resolved.isSelf ? cfg.nodeId : resolved.node.nodeId || targetNodeId || '');
      const now = Date.now();
      const candidates = listEnabledLocalEngines(resolved.node).filter((c) => {
        const until = this.localEngineCooldown.get(`${cursorKey}:${c.key}`) || 0;
        return until <= now;
      });
      const parallelOn = prefLocal === 'parallel' || candidates.length > 1;
      if (parallelOn && candidates.length > 1 && resolved.node && rawImages.length === 0) {
        const lastKey = this.localEngineCursor.get(cursorKey) || '';
        const lastIdx = candidates.findIndex((c) => c.key === lastKey);
        const picked = candidates[(lastIdx + 1) % candidates.length];
        if (picked) {
          engine = picked.engine;
          model = localEngineModelFor(resolved.node, picked.key) || model;
          this.localEngineCursor.set(cursorKey, picked.key);
        }
      }
    }

    if (engine === 'external-api') {
      if (validImageParts.length > 0 && cfg?.mediaStorage?.blockMediaToCloudApi !== false) {
        throw new Error('🛡️ Bảo mật nội bộ: đang bật chế độ chỉ xử lý ảnh/video bằng AI Cục bộ — chặn gửi ảnh sang External API bên thứ 3 (có thể thay đổi trong Cài đặt Bộ nhớ & Media).');
      }
      if (!this.callMeshExternalApi) throw new Error('External API Pool chưa sẵn sàng.');
      const extTargetId = targetNodeId || cfg.nodeId;
      try {
        const res = await this.callMeshExternalApi({
          messages,
          prompt,
          imageParts: validImageParts,
          model,
          targetNodeId,
          workerNodeId: extTargetId,
          signal,
          ...(optTemperature !== undefined ? { temperature: optTemperature } : {})
        });
        this.matrix?.recordChannelSignal(extTargetId, `api:${String(res.provider || 'external').toLowerCase()}`, { status: 'ok', engine: 'external-api', model: res.model });
        this.matrix?.recordChannelSignal(extTargetId, 'external-api', { status: 'ok', engine: 'external-api', model: res.model });
        if (res.failoverTrail && Array.isArray(res.failoverSteps) && res.failoverSteps.length > 1) {
          try {
            this.recordLog?.({
              kind: 'failover',
              engine: 'external-api',
              status: 'ok',
              message: res.failoverTrail
            });
          } catch {}
        }
        return {
          ok: true,
          nodeId: res.servedByNodeId || cfg.nodeId,
          nodeName: res.servedByNodeName || cfg.nodeName,
          engine: 'external-api',
          model: `${res.providerName || res.provider}: ${res.model}`,
          reply: res.reply,
          ...(res.failoverTrail ? { failoverTrail: res.failoverTrail } : {}),
          ...(Array.isArray(res.failoverSteps) ? { failoverSteps: res.failoverSteps } : {})
        };
      } catch (err) {
        this.matrix?.recordChannelSignal(extTargetId, 'external-api', {
          status: 'no-signal',
          error: err.message,
          hint: 'Kiểm tra API Key, quota hoặc cooldown trong tab API & Xoay vòng.',
          engine: 'external-api',
          model
        });
        throw err;
      }
    }

    if (engine === 'web-ai') {
      if (validImageParts.length > 0 && cfg?.mediaStorage?.blockMediaToCloudApi !== false) {
        throw new Error('🛡️ Bảo mật nội bộ: đang bật chế độ chỉ xử lý ảnh/video bằng AI Cục bộ — chặn gửi ảnh lên AI Bản Web bên ngoài.');
      }
      if (!this.aiPool || typeof this.aiPool.callWebAiChannel !== 'function') {
        throw new Error('Kênh Web AI chưa sẵn sàng.');
      }
      const promptText = prompt || messages?.[messages.length - 1]?.content || '';
      const flowId = this.matrix?.beginFlow({
        fromNodeId: cfg.nodeId,
        fromNodeName: cfg.nodeName,
        toNodeId: targetNodeId || cfg.nodeId,
        toNodeName: resolved.isSelf ? cfg.nodeName : resolved.node.nodeName,
        actionType: 'web-ai',
        actionLabel: 'Chạy AI Bản Web',
        engine: 'web-ai',
        model: model || 'Web AI',
        detail: String(promptText).slice(0, 90),
        signal
      });
      try {
        const matchedWeb = model && model !== 'web-ai' && model !== 'auto'
          ? (this.aiPool.vault?.webAiChannels || []).find((w) => w.id === model || w.name === model)
          : null;
        const res = await this.aiPool.callWebAiChannel({
          messages,
          prompt: promptText,
          channelId: matchedWeb?.id || '',
          workerNodeId: targetNodeId || cfg.nodeId,
          openUrlFn: openUrlOnMachine,
          setClipboardFn: setClipboardText
        });
        this.matrix?.endFlow(flowId, { status: 'done', model: res.channelName, detail: res.mode });
        return {
          ok: true,
          nodeId: cfg.nodeId,
          nodeName: cfg.nodeName,
          engine: 'web-ai',
          model: res.channelName,
          reply: res.reply
        };
      } catch (err) {
        this.matrix?.endFlow(flowId, { status: 'error', detail: err.message });
        throw err;
      } finally {
        this.matrix?.endFlow(flowId, { status: 'error', detail: 'Luồng kết thúc bất thường' });
      }
    }

    if (engine === 'image-gen') {
      const promptText = prompt || messages?.[messages.length - 1]?.content || '';
      const res = await this._withActiveJobHeartbeat(async () => {
        if (this.callMeshGenerateImage) {
          return this.callMeshGenerateImage({
            prompt: promptText,
            model: model && model !== 'Gemini / Imagen' && model !== 'gemini-image' ? model : '',
            workerNodeId: targetNodeId || cfg.nodeId,
            profileSlug: this._activeProfileSlug || 'default',
            projectSlug: this._activeProjectSlug || '',
            quickMedia: Boolean(this._activeQuickMedia)
          });
        }
        if (this.aiPool && typeof this.aiPool.generateImage === 'function') {
          return this.aiPool.generateImage({
            prompt: promptText,
            workerNodeId: targetNodeId || cfg.nodeId,
            openUrlFn: openUrlOnMachine,
            setClipboardFn: setClipboardText
          });
        }
        throw new Error('Dịch vụ tạo ảnh AI chưa sẵn sàng.');
      });
      const safeAlt = String(promptText || 'Generated Media').replace(/[\[\]\r\n]/g, ' ').slice(0, 80);
      const isVideoOut = Boolean(res.mimeType?.startsWith('video/') || /\.(mp4|webm)$/i.test(res.imageUrl || ''));
      const resBadge = res.resolutionBadge && !isVideoOut ? ` • ${res.resolutionBadge}` : '';
      const dimsLabel = res.width && res.height ? ` • ${res.width}×${res.height}` : '';
      const replyText = res.imageUrl
        ? (isVideoOut
          ? `🎬 **Đã tạo video thành công** (${res.providerName || res.channelName || res.mode} • \`${res.model || 'video'}\`${dimsLabel}${res.servedByNodeName ? ` qua **${res.servedByNodeName}**` : ''}):\n\n[Xem/Tải video](${res.imageUrl})${res.revisedPrompt ? `\n\n> ${res.revisedPrompt}` : ''}`
          : `🎨 **Đã tạo ảnh thành công** (${res.providerName || res.channelName || res.mode} • \`${res.model || 'image'}\`${dimsLabel}${resBadge}${res.servedByNodeName ? ` qua **${res.servedByNodeName}**` : ''}):\n\n![${safeAlt}](${res.imageUrl})${res.revisedPrompt ? `\n\n> ${res.revisedPrompt}` : ''}`)
        : (res.reply || '🎨 Đã chuyển yêu cầu tạo ảnh sang kênh Web.');
      return {
        ok: true,
        nodeId: res.servedByNodeId || cfg.nodeId,
        nodeName: res.servedByNodeName || cfg.nodeName,
        engine: 'image-gen',
        model: res.model || res.channelName || 'Gemini Image',
        reply: replyText,
        imageUrl: res.imageUrl || '',
        mimeType: res.mimeType || (isVideoOut ? 'video/mp4' : 'image/png')
      };
    }

    if (engine === 'android-gemini') {
      if (!this.runAndroidGemini) {
        throw new Error('Android Gemini Worker chưa sẵn sàng.');
      }
      const promptText = prompt || messages?.[messages.length - 1]?.content || '';
      const res = await this.runAndroidGemini({
        prompt: promptText,
        nodeId: targetNodeId || ''
      });
      const imgPart = res.imageUrl ? `\n\n![Gemini Android](${res.imageUrl})` : '';
      return {
        ok: true,
        nodeId: res.nodeId || targetNodeId || cfg.nodeId,
        nodeName: res.nodeName || resolved.node?.nodeName || 'Android',
        engine: 'android-gemini',
        model: res.packageName || 'Gemini Android',
        reply: `💎 **Gemini Android (${res.nodeName || 'Phone'}):**\n\n${res.reply}${imgPart}`
      };
    }

    if (engine === 'basalt') {
      const promptText = prompt || messages?.[messages.length - 1]?.content || '';
      const targetName = resolved.isSelf ? cfg.nodeName : resolved.node.nodeName;
      const targetId = resolved.isSelf ? cfg.nodeId : resolved.node.nodeId;
      const basaltBase = resolved.node?.basalt?.apiBaseUrl || (resolved.isSelf ? `${String(cfg.basaltUrl || 'http://127.0.0.1:11436').replace(/\/+$/, '')}/v1` : '');
      const useModel = (model && model !== 'auto' && model !== 'basalt') ? model : (resolved.node?.basalt?.activeModel || 'auto');
      const flowId = this.matrix?.beginFlow({
        fromNodeId: cfg.nodeId,
        fromNodeName: cfg.nodeName,
        toNodeId: targetId,
        toNodeName: targetName,
        actionType: 'local-llm',
        actionLabel: `Chạy Basalt AI (${targetName})`,
        engine: 'basalt',
        model: useModel,
        detail: extractTextFromMessageContent(promptText).slice(0, 90),
        signal
      });
      try {
        const baseChatMsgs = messages.length > 0 ? messages : [{ role: 'user', content: promptText }];
        const chatMessages = validImageParts.length > 0
          ? buildProviderMultimodalMessages(baseChatMsgs, validImageParts, 'openai').messages
          : baseChatMsgs;
        if (!resolved.isSelf) {
          const data = await this.callRemoteLocalEngine({
            engine: 'basalt',
            resolved,
            model: useModel,
            messages: chatMessages,
            ...(optTemperature !== undefined ? { temperature: optTemperature } : {}),
            timeoutMs: 320000
          });
          this.matrix?.endFlow(flowId, { status: 'done', model: `Basalt AI: ${data.model || useModel}` });
          this.clearLocalEngineFailure(targetId, 'basalt');
          this.matrix?.recordChannelSignal(targetId, 'basalt-ai', { status: 'ok', engine: 'basalt', model: data.model || useModel });
          return { ok: true, nodeId: targetId, nodeName: targetName, engine: 'basalt', model: data.model || useModel, reply: data.reply };
        }
        if (basaltBase) {
          const endpoint = basaltBase.endsWith('/chat/completions') ? basaltBase : `${basaltBase.replace(/\/+$/, '')}/chat/completions`;
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: useModel, temperature: optTemperature ?? 0.2, messages: chatMessages }),
            signal: AbortSignal.timeout(320000)
          });
          const rawText = await res.text();
          if (!res.ok) throw new Error(`HTTP ${res.status}: ${rawText.slice(0, 220)}`);
          const data = JSON.parse(rawText);
          const reply = String(data.choices?.[0]?.message?.content || data.message?.content || '').trim();
          this.matrix?.endFlow(flowId, { status: 'done', model: `Basalt AI: ${useModel}` });
          this.clearLocalEngineFailure(targetId, 'basalt');
          this.matrix?.recordChannelSignal(targetId, 'basalt-ai', { status: 'ok', engine: 'basalt', model: useModel });
          return { ok: true, nodeId: targetId, nodeName: targetName, engine: 'basalt', model: useModel, reply };
        }
        throw new Error('Basalt AI (:11436) chưa sẵn sàng trên máy đích.');
      } catch (err) {
        this.markLocalEngineFailure(targetId, 'basalt');
        this.matrix?.endFlow(flowId, { status: 'error', detail: err.message });
        this.matrix?.recordChannelSignal(targetId, 'basalt-ai', {
          status: 'no-signal',
          error: err.message,
          hint: 'Bấm "▶️ Bật Basalt" hoặc chuyển sang Ollama / External API.',
          engine: 'basalt',
          model: useModel
        });
        if (resolved.isSelf || resolved.node?.ollama?.available) {
          try {
            this.postBusMessage({ from: 'orchestrator', channel: 'global', content: `🔄 Basalt lỗi (${String(err.message).slice(0, 140)}) → tự chuyển liền mạch sang Local AI (Ollama) trên ${targetName}` });
            const fbRes = await this.callNodeAi({ targetNodeId, engine: 'local-ai', model: '', messages, prompt, images, signal, onDelta });
            if (fbRes?.reply) {
              return { ...fbRes, reply: `> 🔄 *Basalt chưa phản hồi (${String(err.message).slice(0, 80)}) → đã tự chuyển sang Ollama*\n\n${fbRes.reply}` };
            }
          } catch (fbErr) {
            throw new Error(`${err.message} | Ollama dự phòng cũng lỗi: ${fbErr.message}`);
          }
        }
        throw err;
      } finally {
        this.matrix?.endFlow(flowId, { status: 'error', detail: 'Luồng Basalt AI kết thúc bất thường' });
      }
    }

    if (engine === 'magnitude') {
      const promptText = prompt || messages?.[messages.length - 1]?.content || '';
      const targetName = resolved.isSelf ? cfg.nodeName : resolved.node.nodeName;
      const targetId = resolved.isSelf ? cfg.nodeId : resolved.node.nodeId;
      const magnitudeBase = resolved.node?.magnitude?.apiBaseUrl || (resolved.isSelf ? `${String(cfg.magnitudeUrl || 'http://127.0.0.1:10100').replace(/\/+$/, '')}/inference/v1` : '');
      const useModel = (model && model !== 'auto' && model !== 'magnitude') ? model : (resolved.node?.magnitude?.activeModel || 'auto');
      const flowId = this.matrix?.beginFlow({
        fromNodeId: cfg.nodeId,
        fromNodeName: cfg.nodeName,
        toNodeId: targetId,
        toNodeName: targetName,
        actionType: 'local-llm',
        actionLabel: `Chạy Magnitude AI (${targetName})`,
        engine: 'magnitude',
        model: useModel,
        detail: extractTextFromMessageContent(promptText).slice(0, 90),
        signal
      });
      try {
        const baseChatMsgs = messages.length > 0 ? messages : [{ role: 'user', content: promptText }];
        const chatMessages = validImageParts.length > 0
          ? buildProviderMultimodalMessages(baseChatMsgs, validImageParts, 'openai').messages
          : baseChatMsgs;
        if (!resolved.isSelf) {
          const data = await this.callRemoteLocalEngine({
            engine: 'magnitude',
            resolved,
            model: useModel,
            messages: chatMessages,
            ...(optTemperature !== undefined ? { temperature: optTemperature } : {}),
            timeoutMs: 620000
          });
          this.matrix?.endFlow(flowId, { status: 'done', model: `Magnitude AI: ${data.model || useModel}` });
          this.clearLocalEngineFailure(targetId, 'magnitude');
          this.matrix?.recordChannelSignal(targetId, 'magnitude-ai', { status: 'ok', engine: 'magnitude', model: data.model || useModel });
          return { ok: true, nodeId: targetId, nodeName: targetName, engine: 'magnitude', model: data.model || useModel, reply: data.reply };
        }
        if (magnitudeBase) {
          const endpoint = magnitudeBase.endsWith('/chat/completions') ? magnitudeBase : `${magnitudeBase.replace(/\/+$/, '')}/chat/completions`;
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: useModel, temperature: optTemperature ?? 0.2, messages: chatMessages }),
            signal: AbortSignal.timeout(620000)
          });
          const rawText = await res.text();
          if (!res.ok) throw new Error(`HTTP ${res.status}: ${rawText.slice(0, 220)}`);
          const data = JSON.parse(rawText);
          const reply = String(data.choices?.[0]?.message?.content || data.message?.content || '').trim();
          this.matrix?.endFlow(flowId, { status: 'done', model: `Magnitude AI: ${useModel}` });
          this.clearLocalEngineFailure(targetId, 'magnitude');
          this.matrix?.recordChannelSignal(targetId, 'magnitude-ai', { status: 'ok', engine: 'magnitude', model: useModel });
          return { ok: true, nodeId: targetId, nodeName: targetName, engine: 'magnitude', model: useModel, reply };
        }
        throw new Error('Magnitude AI (:10100) chưa sẵn sàng trên máy đích.');
      } catch (err) {
        this.markLocalEngineFailure(targetId, 'magnitude');
        this.matrix?.endFlow(flowId, { status: 'error', detail: err.message });
        this.matrix?.recordChannelSignal(targetId, 'magnitude-ai', {
          status: 'no-signal',
          error: err.message,
          hint: 'Bấm "🧲 Bật Magnitude" hoặc chuyển sang Ollama / External API.',
          engine: 'magnitude',
          model: useModel
        });
        if (resolved.isSelf || resolved.node?.ollama?.available) {
          try {
            this.postBusMessage({ from: 'orchestrator', channel: 'global', content: `🔄 Magnitude lỗi (${String(err.message).slice(0, 140)}) → tự chuyển liền mạch sang Local AI (Ollama) trên ${targetName}` });
            const fbRes = await this.callNodeAi({ targetNodeId, engine: 'local-ai', model: '', messages, prompt, images, signal, onDelta });
            if (fbRes?.reply) {
              return { ...fbRes, reply: `> 🔄 *Magnitude chưa phản hồi (${String(err.message).slice(0, 80)}) → đã tự chuyển sang Ollama*\n\n${fbRes.reply}` };
            }
          } catch (fbErr) {
            throw new Error(`${err.message} | Ollama dự phòng cũng lỗi: ${fbErr.message}`);
          }
        }
        throw err;
      } finally {
        this.matrix?.endFlow(flowId, { status: 'error', detail: 'Luồng Magnitude AI kết thúc bất thường' });
      }
    }

    if (engine === 'gpt4all') {
      const promptText = prompt || messages?.[messages.length - 1]?.content || '';
      const targetName = resolved.isSelf ? cfg.nodeName : resolved.node.nodeName;
      const targetId = resolved.isSelf ? cfg.nodeId : resolved.node.nodeId;
      const gpt4allBase = resolved.node?.gpt4all?.apiBaseUrl || (resolved.isSelf ? `${String(cfg.localAiConfig?.gpt4all?.endpointUrl || cfg.gpt4allUrl || 'http://127.0.0.1:4891').replace(/\/+$/, '')}/v1` : '');
      const useModel = (model && model !== 'auto' && model !== 'gpt4all') ? model : (cfg.localAiConfig?.gpt4all?.model || resolved.node?.gpt4all?.activeModel || 'auto');
      const flowId = this.matrix?.beginFlow({
        fromNodeId: cfg.nodeId,
        fromNodeName: cfg.nodeName,
        toNodeId: targetId,
        toNodeName: targetName,
        actionType: 'local-llm',
        actionLabel: `Chạy GPT4All (${targetName})`,
        engine: 'gpt4all',
        model: useModel,
        detail: extractTextFromMessageContent(promptText).slice(0, 90),
        signal
      });
      try {
        const baseChatMsgs = messages.length > 0 ? messages : [{ role: 'user', content: promptText }];
        const chatMessages = validImageParts.length > 0
          ? buildProviderMultimodalMessages(baseChatMsgs, validImageParts, 'openai').messages
          : baseChatMsgs;
        if (!resolved.isSelf) {
          const data = await this.callRemoteLocalEngine({
            engine: 'gpt4all',
            resolved,
            model: useModel,
            messages: chatMessages,
            ...(optTemperature !== undefined ? { temperature: optTemperature } : {}),
            timeoutMs: 620000
          });
          this.matrix?.endFlow(flowId, { status: 'done', model: `GPT4All: ${data.model || useModel}` });
          this.clearLocalEngineFailure(targetId, 'gpt4all');
          this.matrix?.recordChannelSignal(targetId, 'gpt4all-ai', { status: 'ok', engine: 'gpt4all', model: data.model || useModel });
          return { ok: true, nodeId: targetId, nodeName: targetName, engine: 'gpt4all', model: data.model || useModel, reply: data.reply };
        }
        if (gpt4allBase) {
          const endpoint = gpt4allBase.endsWith('/chat/completions') ? gpt4allBase : `${gpt4allBase.replace(/\/+$/, '')}/chat/completions`;
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: useModel, temperature: optTemperature ?? 0.2, messages: chatMessages }),
            signal: AbortSignal.timeout(620000)
          });
          const rawText = await res.text();
          if (!res.ok) throw new Error(`HTTP ${res.status}: ${rawText.slice(0, 220)}`);
          const data = JSON.parse(rawText);
          const reply = String(data.choices?.[0]?.message?.content || data.message?.content || '').trim();
          this.matrix?.endFlow(flowId, { status: 'done', model: `GPT4All: ${useModel}` });
          this.clearLocalEngineFailure(targetId, 'gpt4all');
          this.matrix?.recordChannelSignal(targetId, 'gpt4all-ai', { status: 'ok', engine: 'gpt4all', model: useModel });
          return { ok: true, nodeId: targetId, nodeName: targetName, engine: 'gpt4all', model: useModel, reply };
        }
        throw new Error('GPT4All (:4891) chưa sẵn sàng trên máy đích.');
      } catch (err) {
        this.markLocalEngineFailure(targetId, 'gpt4all');
        this.matrix?.endFlow(flowId, { status: 'error', detail: err.message });
        this.matrix?.recordChannelSignal(targetId, 'gpt4all-ai', {
          status: 'no-signal',
          error: err.message,
          hint: 'Bấm "🧠 Bật GPT4All" (và bật Enable Local API Server cổng 4891) hoặc chuyển sang Ollama.',
          engine: 'gpt4all',
          model: useModel
        });
        if (resolved.isSelf || resolved.node?.ollama?.available) {
          try {
            this.postBusMessage({ from: 'orchestrator', channel: 'global', content: `🔄 GPT4All lỗi (${String(err.message).slice(0, 140)}) → tự chuyển liền mạch sang Local AI (Ollama) trên ${targetName}` });
            const fbRes = await this.callNodeAi({ targetNodeId, engine: 'local-ai', model: '', messages, prompt, images, signal, onDelta });
            if (fbRes?.reply) {
              return { ...fbRes, reply: `> 🔄 *GPT4All chưa phản hồi (${String(err.message).slice(0, 80)}) → đã tự chuyển sang Ollama*\n\n${fbRes.reply}` };
            }
          } catch (fbErr) {
            throw new Error(`${err.message} | Ollama dự phòng cũng lỗi: ${fbErr.message}`);
          }
        }
        throw err;
      } finally {
        this.matrix?.endFlow(flowId, { status: 'error', detail: 'Luồng GPT4All kết thúc bất thường' });
      }
    }

    if (engine === 'unsloth') {
      const promptText = prompt || messages?.[messages.length - 1]?.content || '';
      const targetName = resolved.isSelf ? cfg.nodeName : resolved.node.nodeName;
      const targetId = resolved.isSelf ? cfg.nodeId : resolved.node.nodeId;
      const unslothBase = resolved.node?.unsloth?.apiBaseUrl || (resolved.isSelf ? `${String(cfg.localAiConfig?.unsloth?.endpointUrl || cfg.unslothUrl || 'http://127.0.0.1:8888').replace(/\/+$/, '')}/v1` : '');
      const useModel = (model && model !== 'auto' && model !== 'unsloth') ? model : (cfg.localAiConfig?.unsloth?.model || resolved.node?.unsloth?.activeModel || 'auto');
      const flowId = this.matrix?.beginFlow({
        fromNodeId: cfg.nodeId,
        fromNodeName: cfg.nodeName,
        toNodeId: targetId,
        toNodeName: targetName,
        actionType: 'local-llm',
        actionLabel: `Chạy Unsloth Studio (${targetName})`,
        engine: 'unsloth',
        model: useModel,
        detail: extractTextFromMessageContent(promptText).slice(0, 90),
        signal
      });
      try {
        const baseChatMsgs = messages.length > 0 ? messages : [{ role: 'user', content: promptText }];
        const chatMessages = validImageParts.length > 0
          ? buildProviderMultimodalMessages(baseChatMsgs, validImageParts, 'openai').messages
          : baseChatMsgs;
        if (!resolved.isSelf) {
          const data = await this.callRemoteLocalEngine({
            engine: 'unsloth',
            resolved,
            model: useModel,
            messages: chatMessages,
            ...(optTemperature !== undefined ? { temperature: optTemperature } : {}),
            timeoutMs: 620000
          });
          this.matrix?.endFlow(flowId, { status: 'done', model: `Unsloth Studio: ${data.model || useModel}` });
          this.clearLocalEngineFailure(targetId, 'unsloth');
          this.matrix?.recordChannelSignal(targetId, 'unsloth-ai', { status: 'ok', engine: 'unsloth', model: data.model || useModel });
          return { ok: true, nodeId: targetId, nodeName: targetName, engine: 'unsloth', model: data.model || useModel, reply: data.reply };
        }
        if (unslothBase) {
          const endpoint = unslothBase.endsWith('/chat/completions') ? unslothBase : `${unslothBase.replace(/\/+$/, '')}/chat/completions`;
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: useModel, temperature: optTemperature ?? 0.2, messages: chatMessages }),
            signal: AbortSignal.timeout(620000)
          });
          const rawText = await res.text();
          if (!res.ok) throw new Error(`HTTP ${res.status}: ${rawText.slice(0, 220)}`);
          const data = JSON.parse(rawText);
          const reply = String(data.choices?.[0]?.message?.content || data.message?.content || '').trim();
          this.matrix?.endFlow(flowId, { status: 'done', model: `Unsloth Studio: ${useModel}` });
          this.clearLocalEngineFailure(targetId, 'unsloth');
          this.matrix?.recordChannelSignal(targetId, 'unsloth-ai', { status: 'ok', engine: 'unsloth', model: useModel });
          return { ok: true, nodeId: targetId, nodeName: targetName, engine: 'unsloth', model: useModel, reply };
        }
        throw new Error('Unsloth Studio (:8888) chưa sẵn sàng trên máy đích.');
      } catch (err) {
        this.markLocalEngineFailure(targetId, 'unsloth');
        this.matrix?.endFlow(flowId, { status: 'error', detail: err.message });
        this.matrix?.recordChannelSignal(targetId, 'unsloth-ai', {
          status: 'no-signal',
          error: err.message,
          hint: 'Bấm "🦥 Bật Unsloth" hoặc chuyển sang Ollama / Strata.',
          engine: 'unsloth',
          model: useModel
        });
        if (resolved.isSelf || resolved.node?.ollama?.available) {
          try {
            this.postBusMessage({ from: 'orchestrator', channel: 'global', content: `🔄 Unsloth lỗi (${String(err.message).slice(0, 140)}) → tự chuyển liền mạch sang Local AI (Ollama) trên ${targetName}` });
            const fbRes = await this.callNodeAi({ targetNodeId, engine: 'local-ai', model: '', messages, prompt, images, signal, onDelta });
            if (fbRes?.reply) {
              return { ...fbRes, reply: `> 🔄 *Unsloth chưa phản hồi (${String(err.message).slice(0, 80)}) → đã tự chuyển sang Ollama*\n\n${fbRes.reply}` };
            }
          } catch (fbErr) {
            throw new Error(`${err.message} | Ollama dự phòng cũng lỗi: ${fbErr.message}`);
          }
        }
        throw err;
      } finally {
        this.matrix?.endFlow(flowId, { status: 'error', detail: 'Luồng Unsloth kết thúc bất thường' });
      }
    }

    if (engine === 'splash' || engine === 'omlx' || engine === 'lmstudio') {
      const promptText = prompt || messages?.[messages.length - 1]?.content || '';
      const targetName = resolved.isSelf ? cfg.nodeName : resolved.node.nodeName;
      const targetId = resolved.isSelf ? cfg.nodeId : resolved.node.nodeId;
      const defPort = engine === 'lmstudio' ? 1234 : (engine === 'omlx' ? 8001 : 8000);
      const detList = Array.isArray(resolved.node?.detected_engines) ? resolved.node.detected_engines : [];
      const det = detList.find((e) => e && String(e.type || '').toLowerCase() === engine) || null;
      const isAgentless = Boolean(resolved.agentless || resolved.node?.agentless || det?.agentless);
      const knownEngineModels = [
        ...(Array.isArray(det?.active_models) ? det.active_models : []),
        ...(Array.isArray(resolved.node?.[`${engine}Models`]) ? resolved.node[`${engine}Models`] : [])
      ].filter(Boolean);
      const useModel = resolveOpenAiEngineModel({
        requestedModel: (model && model !== 'auto' && model !== engine) ? model : '',
        availableModels: knownEngineModels,
        fallback: resolved.node?.activeModel || 'auto'
      });
      const slotLimit = Math.max(1, Number(det?.max_concurrency) || (engine === 'splash' || engine === 'omlx' ? 4 : 2));
      const directBase = isAgentless
        ? String(det?.base_url || resolved.remoteEngine?.base_url || '').trim()
        : `http://127.0.0.1:${det?.port || defPort}/v1`;
      const flowId = this.matrix?.beginFlow({
        fromNodeId: cfg.nodeId,
        fromNodeName: cfg.nodeName,
        toNodeId: targetId,
        toNodeName: targetName,
        actionType: 'local-llm',
        actionLabel: `Chạy ${engine} AI (${targetName}${isAgentless ? ' • agentless' : ''})`,
        engine,
        model: useModel,
        detail: extractTextFromMessageContent(promptText).slice(0, 90),
        signal
      });
      try {
        const baseChatMsgs = messages.length > 0 ? messages : [{ role: 'user', content: promptText }];
        const chatMessages = validImageParts.length > 0
          ? buildProviderMultimodalMessages(baseChatMsgs, validImageParts, 'openai').messages
          : baseChatMsgs;
        const reasoningEffort = think === true ? 'medium' : 'none';
        const result = await this.engineSlots.run(
          { nodeId: targetId, engineType: engine, endpoint: directBase || `${engine}:${defPort}`, limit: slotLimit },
          async () => {
            if (isAgentless) {
              if (!directBase) throw new Error(`Remote agentless engine "${targetName}" thiếu base_url đã ghim.`);
              const out = await callOpenAiEngineChat({
                baseUrl: directBase,
                getApiKey: () => this.remoteEngineRegistry?.getSecretKey?.(targetId) || '',
                model: useModel,
                availableModels: knownEngineModels,
                messages: chatMessages,
                ...(optTemperature !== undefined ? { temperature: optTemperature } : {}),
                reasoning_effort: reasoningEffort,
                think,
                timeoutMs: 320000,
                signal
              });
              return { model: out.model || useModel, reply: out.reply, tok_per_sec: out.tok_per_sec ?? null };
            }
            if (!resolved.isSelf) {
              const data = await this.callRemoteLocalEngine({
                engine,
                resolved,
                model: useModel,
                messages: chatMessages,
                ...(optTemperature !== undefined ? { temperature: optTemperature } : {}),
                reasoning_effort: reasoningEffort,
                think,
                timeoutMs: 320000
              });
              return { model: data.model || useModel, reply: data.reply, tok_per_sec: Number.isFinite(Number(data?.tok_per_sec)) ? Number(data.tok_per_sec) : null };
            }
            const out = await callOpenAiEngineChat({
              baseUrl: directBase,
              getApiKey: () => ((engine === 'splash' || engine === 'omlx') ? String(process.env.TUNLINK_SPLASH_API_KEY || cfg.swarmSecret || cfg.mobileSecret || '').trim() : ''),
              model: useModel,
              availableModels: knownEngineModels,
              messages: chatMessages,
              ...(optTemperature !== undefined ? { temperature: optTemperature } : {}),
              reasoning_effort: reasoningEffort,
              think,
              timeoutMs: 320000,
              signal
            });
            return { model: out.model || useModel, reply: out.reply, tok_per_sec: out.tok_per_sec ?? null };
          },
          { signal }
        );
        this.matrix?.endFlow(flowId, { status: 'done', model: `${engine}: ${result.model}`, tok_per_sec: result.tok_per_sec ?? undefined });
        this.clearLocalEngineFailure(targetId, engine);
        return { ok: true, nodeId: targetId, nodeName: targetName, engine, model: result.model, reply: result.reply, tok_per_sec: result.tok_per_sec ?? null };
      } catch (err) {
        this.markLocalEngineFailure(targetId, engine);
        this.matrix?.endFlow(flowId, { status: 'error', detail: err.message });
        throw err;
      } finally {
        this.matrix?.endFlow(flowId, { status: 'error', detail: `Luồng ${engine} kết thúc bất thường` });
      }
    }

    if (engine === 'strata') {
      const promptText = prompt || messages?.[messages.length - 1]?.content || '';
      const targetName = resolved.isSelf ? cfg.nodeName : resolved.node.nodeName;
      const targetId = resolved.isSelf ? cfg.nodeId : resolved.node.nodeId;
      const strataBase = resolved.node?.strata?.apiBaseUrl || (resolved.isSelf ? 'http://127.0.0.1:11435/v1' : '');
      const useModel = (model && model !== 'auto' && model !== 'strata') ? model : (resolved.node?.strata?.activeModel || 'auto');
      const flowId = this.matrix?.beginFlow({
        fromNodeId: cfg.nodeId,
        fromNodeName: cfg.nodeName,
        toNodeId: targetId,
        toNodeName: targetName,
        actionType: 'local-llm',
        actionLabel: `Chạy Strata AI (${targetName})`,
        engine: 'strata',
        model: useModel,
        detail: extractTextFromMessageContent(promptText).slice(0, 90),
        signal
      });
      try {
        if (this.callMeshExternalApi && (this.aiPool?.getPublicState()?.apiProviders || []).some((p) => p.enabled && p.provider === 'strata')) {
          const res = await this.callMeshExternalApi({
            messages,
            prompt,
            imageParts: validImageParts,
            model: useModel !== 'auto' ? useModel : '',
            preferredProvider: 'strata',
            targetNodeId,
            workerNodeId: targetNodeId || cfg.nodeId
          });
          this.matrix?.endFlow(flowId, { status: 'done', model: `Strata AI: ${res.model}` });
          return {
            ok: true,
            nodeId: res.servedByNodeId || targetId,
            nodeName: res.servedByNodeName || targetName,
            engine: 'strata',
            model: res.model,
            reply: res.reply
          };
        }
        const baseChatMsgs = messages.length > 0 ? messages : [{ role: 'user', content: promptText }];
        const chatMessages = validImageParts.length > 0
          ? buildProviderMultimodalMessages(baseChatMsgs, validImageParts, 'openai').messages
          : baseChatMsgs;
        if (!resolved.isSelf) {
          const data = await this.callRemoteLocalEngine({
            engine: 'strata',
            resolved,
            model: useModel,
            messages: chatMessages,
            ...(optTemperature !== undefined ? { temperature: optTemperature } : {}),
            timeoutMs: 320000
          });
          this.matrix?.endFlow(flowId, { status: 'done', model: `Strata AI: ${data.model || useModel}` });
          this.clearLocalEngineFailure(targetId, 'strata');
          this.matrix?.recordChannelSignal(targetId, 'strata-ai', { status: 'ok', engine: 'strata', model: data.model || useModel });
          return { ok: true, nodeId: targetId, nodeName: targetName, engine: 'strata', model: data.model || useModel, reply: data.reply };
        }
        if (strataBase) {
          const endpoint = strataBase.endsWith('/chat/completions') ? strataBase : `${strataBase.replace(/\/+$/, '')}/chat/completions`;
          const headers = { 'Content-Type': 'application/json' };
          if (resolved.isSelf) {
            const localKey = await getStrataLocalApiKey().catch(() => '');
            if (localKey) headers.Authorization = `Bearer ${localKey}`;
          }
          const res = await fetch(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({ model: useModel, temperature: optTemperature ?? 0.2, messages: chatMessages }),
            signal: AbortSignal.timeout(320000)
          });
          const rawText = await res.text();
          if (!res.ok) throw new Error(`HTTP ${res.status}: ${rawText.slice(0, 220)}`);
          const data = JSON.parse(rawText);
          const reply = String(data.choices?.[0]?.message?.content || data.message?.content || '').trim();
          this.matrix?.endFlow(flowId, { status: 'done', model: `Strata AI: ${useModel}` });
          this.clearLocalEngineFailure(targetId, 'strata');
          this.matrix?.recordChannelSignal(targetId, 'strata-ai', { status: 'ok', engine: 'strata', model: useModel });
          return { ok: true, nodeId: targetId, nodeName: targetName, engine: 'strata', model: useModel, reply };
        }
        throw new Error('Strata AI (:11435) chưa sẵn sàng trên máy đích.');
      } catch (err) {
        this.markLocalEngineFailure(targetId, 'strata');
        this.matrix?.endFlow(flowId, { status: 'error', detail: err.message });
        this.matrix?.recordChannelSignal(targetId, 'strata-ai', {
          status: 'no-signal',
          error: err.message,
          hint: 'Bấm "▶️ Bật Strata" trên Live Topology hoặc chuyển sang Ollama / External API.',
          engine: 'strata',
          model: useModel
        });
        throw err;
      } finally {
        this.matrix?.endFlow(flowId, { status: 'error', detail: 'Luồng Strata AI kết thúc bất thường' });
      }
    }

    if (engine === 'local-ai') {
      if (!resolved.isSelf && !resolved.node?.ollama?.available) {
        const detList = Array.isArray(resolved.node?.detected_engines) ? resolved.node.detected_engines : [];
        const pickAlt = ['splash', 'omlx', 'lmstudio']
          .map((t) => detList.find((e) => e && String(e.type || '').toLowerCase() === t && e.running && Array.isArray(e.active_models) && e.active_models.length > 0))
          .find(Boolean);
        if (pickAlt) {
          return await this._callNodeAiCore({
            targetNodeId,
            engine: String(pickAlt.type).toLowerCase(),
            model: (model && model !== 'auto' && model !== 'local-ai') ? model : pickAlt.active_models[0],
            messages, prompt, images, imageParts, signal, onDelta, pinEngine, deferLocalFallback, noRelay, think
          });
        }
        if (resolved.node?.unsloth?.available) {
          return await this._callNodeAiCore({
            targetNodeId,
            engine: 'unsloth',
            model: (model && model !== 'auto' && model !== 'local-ai') ? model : (resolved.node.unsloth.activeModel || 'auto'),
            messages, prompt, images, imageParts, signal, onDelta, pinEngine, deferLocalFallback, noRelay, think
          });
        }
      }
      const baseMessages = messages.length > 0 ? messages.map((m) => ({ ...m })) : [{ role: 'user', content: prompt }];
      const trimmedPrompt = String(prompt || '').trim();
      if (trimmedPrompt) {
        const lastMsg = baseMessages[baseMessages.length - 1];
        if (!lastMsg || lastMsg.role !== 'user') {
          baseMessages.push({ role: 'user', content: trimmedPrompt });
        }
      }
      const validImages = rawImages;
      if (validImages.length > 0 && baseMessages.length > 0) {
        let imgTargetIdx = -1;
        for (let i = baseMessages.length - 1; i >= 0; i -= 1) {
          if (baseMessages[i]?.role === 'user') {
            imgTargetIdx = i;
            break;
          }
        }
        if (imgTargetIdx === -1) {
          baseMessages.push({ role: 'user', content: trimmedPrompt || 'Hãy mô tả chi tiết hình ảnh đính kèm.', images: validImages });
        } else {
          baseMessages[imgTargetIdx] = { ...baseMessages[imgTargetIdx], images: validImages };
        }
      }
      const chatMessages = baseMessages;
      const targetName = resolved.isSelf ? cfg.nodeName : resolved.node.nodeName;
      const targetId = resolved.isSelf ? cfg.nodeId : resolved.node.nodeId;
      const pickBestModelName = (names = [], preferred = '', bad = '') => {
        const clean = (Array.isArray(names) ? names : []).map((n) => String(n || '').trim()).filter((n) => n && n !== bad);
        if (clean.length === 0) return '';
        if (preferred && clean.includes(preferred)) return preferred;
        const scoreMod = (s) => {
          const lo = s.toLowerCase();
          if (/qwen4/.test(lo)) return 100;
          if (/70b|72b/.test(lo)) return 90;
          if (/32b|35b|27b|24b/.test(lo)) return 80;
          if (/14b|12b/.test(lo)) return 65;
          if (/7b|8b|9b/.test(lo)) return 50;
          if (/3b|4b/.test(lo)) return 25;
          return 35;
        };
        return [...clean].sort((a, b) => scoreMod(b) - scoreMod(a))[0];
      };
      const nodeModelsRaw = Array.isArray(resolved.node?.ollama?.models) ? resolved.node.ollama.models : [];
      const nodeModelsList = nodeModelsRaw.map((m) => (typeof m === 'string' ? m : m?.name || m?.model)).filter(Boolean);
      const fallbackModelsList = Array.isArray(resolved.node?.models) ? resolved.node.models.map((m) => (typeof m === 'string' ? m : m?.name || m?.model)).filter(Boolean) : [];
      const effectiveNodeModels = nodeModelsList.length > 0 ? nodeModelsList : fallbackModelsList;
      const nodeDetectedEngines = Array.isArray(resolved.node?.detected_engines) ? resolved.node.detected_engines : [];
      const selfRunningAltEngine = !resolved.node?.ollama?.available && nodeModelsList.length === 0
        ? ['splash', 'omlx', 'lmstudio']
            .map((t) => nodeDetectedEngines.find((e) => e && String(e.type || '').toLowerCase() === t && e.running && Array.isArray(e.active_models) && e.active_models.length > 0))
            .find(Boolean) || null
        : null;
      if (selfRunningAltEngine) {
        const altEngType = String(selfRunningAltEngine.type || '').toLowerCase();
        const altModel = (model && selfRunningAltEngine.active_models.includes(model))
          ? model
          : selfRunningAltEngine.active_models[0];
        return await this._callNodeAiCore({
          targetNodeId: targetId,
          engine: altEngType,
          model: altModel,
          messages: chatMessages,
          prompt: '',
          images: validImages,
          imageParts: validImageParts,
          signal,
          onDelta,
          pinEngine: true,
          deferLocalFallback,
          noRelay,
          think
        });
      }
      const nodeVramGb = Number(resolved.node?.gpu?.vramGb || resolved.node?.vramGb || 0);
      const nodeRamGb = Number(resolved.node?.ram?.totalGb || resolved.node?.ramGb || 0);
      const nodePlatform = String(resolved.isSelf ? process.platform : (resolved.node?.platform || '')).trim();
      const rawPreferredModel = resolved.isSelf
        ? (cfg.activeModel || cfg.defaultModel || '')
        : (resolved.node?.activeModel || '');
      const hasExplicitPin = Boolean(model && String(model).trim() && String(model).trim().toLowerCase() !== 'auto');
      let useModel = hasExplicitPin ? String(model).trim() : '';
      if (!useModel) {
        const vramPick = pickVramFittingModel({
          models: nodeModelsRaw.length > 0 ? nodeModelsRaw : effectiveNodeModels,
          modelSizes: resolved.node?.modelSizes || null,
          preferred: rawPreferredModel,
          loadedModels: Array.isArray(resolved.node?.ollama?.loadedModels) ? resolved.node.ollama.loadedModels : [],
          vramGb: nodeVramGb,
          ramGb: nodeRamGb,
          platform: nodePlatform
        });
        if (vramPick.fits && vramPick.model) {
          useModel = vramPick.model;
        } else {
          const linkedNodes = typeof this.getLinkedNodes === 'function'
            ? await Promise.resolve(this.getLinkedNodes()).catch(() => [])
            : [];
          const oversizedName = vramPick.skippedOversized?.[0]?.name || rawPreferredModel || '';
          const alt = findAlternativeNodeForModel({
            nodes: Array.isArray(linkedNodes) ? linkedNodes : [],
            excludeNodeId: targetId,
            model: oversizedName,
            activeWorkByNode: this.activeWorkByNode,
            roundRobinState: this.roundRobinState
          });
          if (alt?.node) {
            const rerouted = await this._callNodeAiCore({
              targetNodeId: alt.node.nodeId,
              engine: alt.engine,
              model: alt.model,
              messages: chatMessages,
              prompt: '',
              images: validImages,
              imageParts: validImageParts,
              signal,
              onDelta,
              pinEngine: true,
              deferLocalFallback,
              noRelay,
              think
            });
            return {
              ...rerouted,
              failover: true,
              failoverFromEngine: `${targetName}:${oversizedName || 'oversized'}`,
              failoverReason: alt.reason
            };
          }
          useModel = rawPreferredModel || pickBestModelName(effectiveNodeModels) || '';
        }
      }
      if (validImages.length > 0) {
        const activeEntry = nodeModelsRaw.find((m) => (m?.name || m) === useModel) || useModel;
        if (!isVisionModel(activeEntry)) {
          const localVisionList = getVisionModelsForNode(resolved.node);
          if (localVisionList.length > 0) {
            useModel = localVisionList[0];
          } else {
            // Target node has NO Vision model → try auto-rerouting to another online Vision node in the cluster
            const linkedNodes = typeof this.getLinkedNodes === 'function'
              ? await Promise.resolve(this.getLinkedNodes()).catch(() => [])
              : [];
            const visionPeer = (Array.isArray(linkedNodes) ? linkedNodes : [])
              .filter((ln) => ln && ln.online && ln.nodeId !== targetId && ln.ollama?.available && getVisionModelsForNode(ln).length > 0)
              .sort((a, b) => Number(b.gpu?.vramGb || b.vramGb || 0) - Number(a.gpu?.vramGb || a.vramGb || 0))[0];
            if (visionPeer) {
              const rerouteModel = getVisionModelsForNode(visionPeer)[0];
              const rerouted = await this._callNodeAiCore({
                targetNodeId: visionPeer.nodeId,
                engine: 'local-ai',
                model: rerouteModel,
                messages: chatMessages,
                prompt: '',
                images: validImages,
                imageParts: validImageParts,
                signal,
                onDelta,
                pinEngine: true,
                deferLocalFallback
              });
              return {
                ...rerouted,
                failover: true,
                failoverFromEngine: `${targetName}:${useModel || 'text-only'}`,
                failoverReason: `Model "${useModel || 'text-only'}" trên ${targetName} chỉ hỗ trợ text → tự động chuyển sang ${visionPeer.nodeName} (${rerouteModel}) có Vision`
              };
            }
            const vErr = new Error(VISION_MODEL_MISSING_HINT);
            vErr.code = 'VISION_MODEL_REQUIRED';
            throw vErr;
          }
        }
      }
      const flowId = this.matrix?.beginFlow({
        fromNodeId: cfg.nodeId,
        fromNodeName: cfg.nodeName,
        toNodeId: targetId,
        toNodeName: targetName,
        actionType: 'ai-work',
        actionLabel: 'Đang suy luận Local AI',
        engine: 'local-ai',
        model: useModel,
        detail: extractTextFromMessageContent(prompt || chatMessages[chatMessages.length - 1]?.content || '').slice(0, 90),
        signal
      });
      const numCtx = Number(cfg.ollamaNumCtx) || 0;
      const estimatedInputTokens = chatMessages.reduce(
        (sum, m) => sum + estimateTextTokens(extractTextFromMessageContent(m?.content || '')),
        0
      );
      const selectedNodeMaxContext = Number(
        resolved.node?.hostSensor?.max_ctx ||
        resolved.node?.max_ctx ||
        resolved.node?.ollama?.loadedModels?.[0]?.contextLength ||
        (resolved.isSelf ? this.hostSensor?.getHeartbeatPayload?.()?.max_ctx : 0) ||
        inferNodeCapabilities(resolved.node || {}).maxContext ||
        0
      );
      const dynamicNumCtx = selectDynamicNumCtx({
        estimatedInputTokens,
        outputHeadroom: 2048,
        nodeMaxContext: selectedNodeMaxContext,
        configuredNumCtx: numCtx
      });
      const resolveLiveOllamaFallback = async (tagsUrl, headers, badModel) => {
        try {
          const tagsRes = await fetch(tagsUrl, { headers: headers || undefined });
          if (!tagsRes.ok) return '';
          const tagsJson = await tagsRes.json().catch(() => null);
          const tagModels = Array.isArray(tagsJson?.models) ? tagsJson.models : [];
          const prefMod = resolved.isSelf ? cfg.activeModel : resolved.node?.activeModel;
          const vramFb = pickVramFittingModel({
            models: tagModels,
            preferred: prefMod,
            bad: badModel,
            vramGb: nodeVramGb,
            ramGb: nodeRamGb,
            platform: nodePlatform
          });
          if (vramFb.fits && vramFb.model) return vramFb.model;
          return '';
        } catch {
          return '';
        }
      };
      try {
        const effectiveKeepAlive = String(cfg.localAiConfig?.ollama?.keepAlive || '10m').trim();
        if (resolved.isSelf) {
          this.localRuntimeSwitcher?.markActivity?.('ollama');
          let activeMod = useModel;
          let effectiveNumCtx = dynamicNumCtx;
          const switcher = this.localRuntimeSwitcher;
          const explicitGguf = Boolean(model && /\.gguf$/i.test(String(model)));
          const allowAutoSwitch = Boolean(switcher?.isEnabled?.()) && (!pinEngine || explicitGguf);
          if (allowAutoSwitch) {
            try {
              const instructionText = extractTextFromMessageContent(prompt || chatMessages[chatMessages.length - 1]?.content || '');
              const promptChars = chatMessages.reduce((sum, m) => sum + extractTextFromMessageContent(m?.content || '').length, 0);
              const plan = await switcher.diagnose({
                instruction: explicitGguf ? `${instructionText} ${model}` : instructionText,
                hasImages: validImages.length > 0,
                attachmentsCount: validImages.length,
                promptChars,
                requestedCtx: dynamicNumCtx,
                availableOllamaModels: effectiveNodeModels
              });
              if (explicitGguf) {
                const matchGguf = switcher.getCatalog().find((g) => g.model === model || g.path === model);
                if (matchGguf) {
                  plan.engine = 'llama-server';
                  plan.model = matchGguf.model;
                  plan.modelPath = matchGguf.path;
                  plan.isMoe = matchGguf.isMoe;
                  plan.numCtx = Math.min(matchGguf.maxSafeCtx, Math.max(16384, Number(dynamicNumCtx) || matchGguf.defaultCtx));
                  plan.maxSafeCtx = matchGguf.maxSafeCtx;
                  plan.tensorSplit = matchGguf.tensorSplit;
                  plan.ncmoe = matchGguf.ncmoe;
                  plan.threads = matchGguf.threads;
                }
              }
              if (plan.engine === 'llama-server' || plan.engine === 'strata' || plan.engine === 'magnitude') {
                const sw = await switcher.ensureRuntime(plan);
                if (sw.ok) {
                  const reply = plan.engine === 'llama-server'
                    ? await switcher.chatWithLlamaServer(chatMessages, { signal, onDelta, ...(optTemperature !== undefined ? { temperature: optTemperature } : {}) })
                    : await switcher.chatWithOpenAiRuntime(chatMessages, { baseUrl: sw.runtime.baseUrl, model: sw.runtime.model, signal, onDelta, ...(optTemperature !== undefined ? { temperature: optTemperature } : {}) });
                  this.matrix?.endFlow(flowId, { status: 'done', model: sw.runtime.model });
                  return {
                    ok: true,
                    nodeId: cfg.nodeId,
                    nodeName: cfg.nodeName,
                    engine: plan.engine,
                    model: sw.runtime.model,
                    numCtx: sw.runtime.numCtx,
                    routingReason: plan.reason,
                    reply
                  };
                }
              } else if (plan.engine === 'ollama') {
                await switcher.ensureRuntime(plan);
                if (plan.numCtx >= 1024) {
                  effectiveNumCtx = selectedNodeMaxContext >= 1024
                    ? Math.min(plan.numCtx, selectedNodeMaxContext)
                    : plan.numCtx;
                }
                if (!model && plan.model) activeMod = plan.model;
              }
            } catch (swErr) {
              if (swErr?.code === 'JOB_CANCELLED' || signal?.aborted) throw swErr;
              console.warn(`[LocalRuntimeSwitcher] fallback to Ollama: ${swErr?.message || swErr}`);
            }
          }
          // Ensure no llama-server/strata/magnitude process holds VRAM before calling Ollama directly
          await this.localRuntimeSwitcher?.ensureOllamaExclusive?.('swarm_ollama_call');
          let reply;
          let measuredTps = null;
          const onMetrics = (m) => {
            if (m && Number.isFinite(Number(m.tok_per_sec)) && Number(m.tok_per_sec) > 0) {
              measuredTps = Number(m.tok_per_sec);
              this.matrix?.updateFlow(flowId, { tok_per_sec: measuredTps });
            }
          };
          try {
            reply = await callOllamaChat(`${cfg.ollamaUrl}/api/chat`, null, activeMod, chatMessages, { numCtx: effectiveNumCtx, signal, onDelta, onMetrics, keepAlive: effectiveKeepAlive, ...(optTemperature !== undefined ? { temperature: optTemperature } : {}), ...(optThink !== undefined ? { think: optThink } : {}) });
          } catch (err) {
            if (err?.code === 'JOB_CANCELLED' || signal?.aborted) throw err;
            const errStr = String(err?.message || '');
            if (/404|not found/i.test(errStr)) {
              const fb = await resolveLiveOllamaFallback(`${cfg.ollamaUrl}/api/tags`, null, activeMod);
              if (!fb) throw err;
              activeMod = fb;
              reply = await callOllamaChat(`${cfg.ollamaUrl}/api/chat`, null, fb, chatMessages, { numCtx: effectiveNumCtx, signal, onDelta, onMetrics, keepAlive: effectiveKeepAlive, ...(optTemperature !== undefined ? { temperature: optTemperature } : {}), ...(optThink !== undefined ? { think: optThink } : {}) });
            } else if (/out of memory|cuda|500|terminated|econnrefused|eof|socket hang up/i.test(errStr)) {
              try {
                await this.localRuntimeSwitcher?.sleepAllLocalEngines?.('oom_auto_heal');
                await new Promise((r) => setTimeout(r, 600));
                const safeCtx = Math.min(Number(effectiveNumCtx) || 16384, 16384);
                reply = await callOllamaChat(`${cfg.ollamaUrl}/api/chat`, null, activeMod, chatMessages, { numCtx: safeCtx, signal, onDelta, onMetrics, keepAlive: effectiveKeepAlive, ...(optTemperature !== undefined ? { temperature: optTemperature } : {}), ...(optThink !== undefined ? { think: optThink } : {}) });
              } catch (retryErr) {
                if (retryErr?.code === 'JOB_CANCELLED' || signal?.aborted) throw retryErr;
                try {
                  this.swarmPeerHealer?.reportLocalAiError?.({
                    nodeId: cfg.nodeId,
                    nodeName: cfg.nodeName,
                    reason: 'LOCAL_AI_OOM_OR_ERROR',
                    errorLog: String(retryErr?.message || errStr),
                    model: activeMod
                  }).catch(() => {});
                } catch {}
                throw retryErr;
              }
            } else {
              throw err;
            }
          }
          this.matrix?.endFlow(flowId, { status: 'done', model: activeMod, tok_per_sec: measuredTps ?? undefined });
          return { ok: true, nodeId: cfg.nodeId, nodeName: cfg.nodeName, engine: 'local-ai', model: activeMod, reply, tok_per_sec: measuredTps };
        }
        if (!resolved.node.online || (!resolved.baseUrl && !this.peerFetch)) {
          throw new Error(`Máy AI "${resolved.node?.nodeName || targetNodeId}" hiện đang offline.`);
        }
        let remoteMod = useModel;
        let reply;
        const callPeerOllamaViaTunnel = async (modelToRun) => {
          if (!this.peerFetch) throw new Error('Peer tunnel unavailable');
          const pRes = await this.peerFetch(resolved, '/api/ai/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-tunlink-engine': 'ollama' },
            body: JSON.stringify({
              model: modelToRun,
              messages: chatMessages,
              stream: false,
              keep_alive: effectiveKeepAlive,
              ...(optThink !== undefined && isThinkingCapableOllamaModel(modelToRun) ? { think: optThink } : {}),
              options: { num_ctx: dynamicNumCtx, ...(optTemperature !== undefined ? { temperature: optTemperature } : {}) }
            }),
            timeoutMs: 320000
          });
          const pRaw = await pRes.text();
          if (!pRes.ok) throw new Error(`HTTP ${pRes.status}: ${pRaw.slice(0, 220)}`);
          const pJson = JSON.parse(pRaw || '{}');
          const contentTxt = String(pJson?.message?.content || pJson?.response || '').trim();
          return contentTxt || String(pJson?.message?.thinking || '').trim();
        };
        try {
          if (resolved.baseUrl) {
            reply = await callOllamaChat(
              `${resolved.baseUrl}/api/ai/api/chat`,
              this.peerAuthHeaders(resolved.peer),
              remoteMod,
              chatMessages,
              { numCtx: dynamicNumCtx, signal, onDelta, keepAlive: effectiveKeepAlive, ...(optTemperature !== undefined ? { temperature: optTemperature } : {}), ...(optThink !== undefined ? { think: optThink } : {}) }
            );
          } else {
            reply = await callPeerOllamaViaTunnel(remoteMod);
          }
        } catch (err) {
          if (err?.code === 'JOB_CANCELLED' || signal?.aborted) throw err;
          if (/404|not found/i.test(String(err?.message || ''))) {
            const fb = resolved.baseUrl
              ? await resolveLiveOllamaFallback(
                  `${resolved.baseUrl}/api/ai/api/tags`,
                  this.peerAuthHeaders(resolved.peer),
                  remoteMod
                )
              : '';
            if (!fb) throw err;
            remoteMod = fb;
            reply = resolved.baseUrl
              ? await callOllamaChat(
                  `${resolved.baseUrl}/api/ai/api/chat`,
                  this.peerAuthHeaders(resolved.peer),
                  fb,
                  chatMessages,
                  { numCtx: dynamicNumCtx, signal, onDelta, keepAlive: effectiveKeepAlive, ...(optTemperature !== undefined ? { temperature: optTemperature } : {}), ...(optThink !== undefined ? { think: optThink } : {}) }
                )
              : await callPeerOllamaViaTunnel(fb);
          } else if (this.peerFetch && resolved.baseUrl) {
            try {
              reply = await callPeerOllamaViaTunnel(remoteMod);
            } catch (tunnelErr) {
              try {
                this.swarmPeerHealer?.reportNodeFailure?.({
                  nodeId: resolved.node.nodeId,
                  nodeName: resolved.node.nodeName || resolved.node.nodeId,
                  reason: 'PEER_LOCAL_AI_ERROR',
                  errorLog: String(tunnelErr?.message || err?.message || '')
                }).catch(() => {});
              } catch {}
              throw tunnelErr;
            }
          } else {
            try {
              this.swarmPeerHealer?.reportNodeFailure?.({
                nodeId: resolved.node.nodeId,
                nodeName: resolved.node.nodeName || resolved.node.nodeId,
                reason: 'PEER_LOCAL_AI_ERROR',
                errorLog: String(err?.message || '')
              }).catch(() => {});
            } catch {}
            throw err;
          }
        }
        this.matrix?.endFlow(flowId, { status: 'done', model: remoteMod });
        this.matrix?.recordChannelSignal(targetId, 'local-ai', { status: 'ok', engine: 'local-ai', model: remoteMod });
        return { ok: true, nodeId: resolved.node.nodeId, nodeName: resolved.node.nodeName, engine: 'local-ai', model: remoteMod, reply };
      } catch (err) {
        this.matrix?.endFlow(flowId, { status: 'error', detail: err.message });
        this.matrix?.recordChannelSignal(targetId, 'local-ai', {
          status: 'no-signal',
          error: err.message,
          hint: 'Kiểm tra dịch vụ Ollama (:11434) hoặc đổi model nhẹ hơn / bật Strata.',
          engine: 'local-ai',
          model: useModel
        });
        throw err;
      } finally {
        this.matrix?.endFlow(flowId, { status: 'error', detail: 'Luồng Local AI kết thúc bất thường' });
      }
    }

    // CLI Engine & Auto-Rotate CLI (auto-rotate, agy, claude, opencode, codex, gemini, openclaw, hermes)
    const isShellCall = isShellEngine(engine);
    const sysMsg = isShellCall ? '' : ((messages || []).find((m) => m && m.role === 'system' && m.content)?.content || '');
    const promptText = isShellCall
      ? String(prompt || '')
      : (prompt
        ? (sysMsg ? `${sysMsg}\n\n---\n\n${prompt}` : prompt)
        : messages.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join('\n\n'));
    const cliTargetId = resolved.isSelf ? cfg.nodeId : resolved.node.nodeId;
    const cliTargetName = resolved.isSelf ? cfg.nodeName : resolved.node.nodeName;
    try {
      const workerRes = await this.dispatchWorkerSubtask({
        targetNodeId: cliTargetId,
        engine,
        model,
        command: isShellCall ? promptText : '',
        instruction: promptText,
        projectTree: [],
        filesContext: [],
        targetFiles: [],
        images: rawImages,
        imageParts: validImageParts,
        deferLocalFallback: Boolean(deferLocalFallback)
      });
      const cliFailed =
        workerRes?.ok === false ||
        !String(workerRes?.output || '').trim() ||
        isCliOrShellFailoverEligible(engine, workerRes);
      if (cliFailed) {
        const failMsg = String(workerRes?.error || workerRes?.output || `CLI ${engine} thất bại hoặc hết quota`).slice(0, 320);
        const cliErr = new Error(failMsg);
        cliErr.isCliFailure = true;
        cliErr.isQuotaError = Boolean(workerRes?.quotaExhausted || isCliQuotaError(failMsg));
        cliErr.failedEngine = workerRes?.usedEngine || workerRes?.engine || engine;
        cliErr.failedNodeId = cliTargetId;
        throw cliErr;
      }
      const servedEngine = workerRes?.usedEngine || workerRes?.engine || engine;
      const usedFallbackApi = Boolean(workerRes?.usedFallbackApi || /^Fallback API:/i.test(String(workerRes?.model || '')));
      const cliLogs = Array.isArray(workerRes?.logs) ? workerRes.logs.slice(-6) : [];
      if (!usedFallbackApi) {
        this.matrix?.recordChannelSignal(cliTargetId, servedEngine, { status: 'ok', engine: servedEngine, model: workerRes.model || servedEngine });
      }
      return {
        ok: true,
        nodeId: cliTargetId,
        nodeName: cliTargetName,
        engine: servedEngine,
        model: workerRes.model || servedEngine,
        usedFallbackApi,
        cliLogs,
        reply: workerRes.output
      };
    } catch (err) {
      this.matrix?.recordChannelSignal(cliTargetId, engine, {
        status: 'no-signal',
        error: err.message,
        hint: `Kiểm tra đăng nhập tài khoản hoặc quota cho ${engine.toUpperCase()} trên ${cliTargetName}.`,
        engine,
        model
      });
      throw err;
    }
  }

  getArchitectureSnapshot() {
    return {
      circuitBreakers: this.breakers.snapshot(),
      telemetry: this.telemetry.snapshot({ limit: 40 }),
      warmPool: this.warmPool.snapshot()
    };
  }

  startWarmPool() {
    if (this._warmPoolStarted) return false;
    this._warmPoolStarted = true;
    return this.warmPool.start({
      getKeys: async () => {
        const nodes = await this.getLinkedNodes();
        return (Array.isArray(nodes) ? nodes : [])
          .filter((n) => n && !n.isSelf && n.nodeId)
          .map((n) => n.nodeId);
      },
      probe: async (nodeId) => {
        const resolved = this.resolveTarget(nodeId, null);
        if (!resolved?.baseUrl) return { ok: false, error: 'không tìm thấy máy' };
        const res = await peerRpcFetch(`${resolved.baseUrl}/api/health`, {
          headers: this.peerAuthHeaders(resolved.peer)
        }, 5000, resolved.node?.nodeName || 'Máy đối tác');
        return { ok: res.ok, nodeName: resolved.node?.nodeName || '' };
      }
    });
  }

  // Host project RPC helpers (abstracts self vs remote host machine cleanly!)
  async hostGetTree(hostNodeId, projectId) {
    const cfg = this.getConfig();
    const resolved = this.resolveTarget(hostNodeId, projectId);
    if (!resolved) throw new Error('Không tìm thấy máy chứa dự án.');
    if (resolved.isSelf) return getHostProjectTree(cfg, projectId);
    if (!resolved.node.online || !resolved.baseUrl) throw new Error('Máy chủ dự án đang offline.');
    const res = await peerRpcFetch(
      `${resolved.baseUrl}/api/swarm/project-tree?projectId=${encodeURIComponent(projectId)}`,
      { headers: this.peerAuthHeaders(resolved.peer) },
      20000,
      resolved.node.nodeName
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Không đọc được cây thư mục dự án.');
    return data;
  }

  async hostReadFiles(hostNodeId, projectId, relPaths) {
    if (!projectId || !relPaths?.length) return [];
    const cfg = this.getConfig();
    const resolved = this.resolveTarget(hostNodeId, projectId);
    if (!resolved) return [];
    if (resolved.isSelf) return readHostProjectFiles(cfg, projectId, relPaths).files;
    if (!resolved.node.online || !resolved.baseUrl) return [];
    const res = await peerRpcFetch(
      `${resolved.baseUrl}/api/swarm/read-files`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.peerAuthHeaders(resolved.peer) },
        body: JSON.stringify({ projectId, paths: relPaths })
      },
      30000,
      resolved.node.nodeName
    );
    if (!res.ok) return [];
    const data = await res.json().catch(() => ({}));
    return data.files || [];
  }

  async hostApplyPatches(hostNodeId, projectId, patches) {
    if (!projectId || !patches?.length) return { applied: [], git: null };
    const cfg = this.getConfig();
    const resolved = this.resolveTarget(hostNodeId, projectId);
    if (!resolved) throw new Error('Không tìm thấy máy chủ dự án để cập nhật file.');
    if (resolved.isSelf) return applyHostProjectPatches(cfg, projectId, patches);
    if (!resolved.node.online || !resolved.baseUrl) throw new Error('Máy chủ dự án đang offline.');
    const res = await peerRpcFetch(
      `${resolved.baseUrl}/api/swarm/apply-patches`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.peerAuthHeaders(resolved.peer) },
        body: JSON.stringify({ projectId, patches })
      },
      60000,
      resolved.node.nodeName
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Lỗi cập nhật file về máy chủ dự án.');
    return data;
  }

  async hostVerify(hostNodeId, projectId, verifyCommand) {
    if (!projectId) return { verifyResult: null, git: null };
    const cfg = this.getConfig();
    const resolved = this.resolveTarget(hostNodeId, projectId);
    if (!resolved) return { verifyResult: null, git: null };
    if (resolved.isSelf) return verifyHostProject(cfg, projectId, verifyCommand);
    if (!resolved.node.online || !resolved.baseUrl) return { verifyResult: null, git: null };
    const res = await peerRpcFetch(
      `${resolved.baseUrl}/api/swarm/verify`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.peerAuthHeaders(resolved.peer) },
        body: JSON.stringify({ projectId, verifyCommand })
      },
      600000,
      resolved.node.nodeName
    );
    if (!res.ok) return { verifyResult: null, git: null };
    return res.json().catch(() => ({ verifyResult: null, git: null }));
  }

  async hostGetFileDiff(hostNodeId, projectId, relPath, { jobId = '' } = {}) {
    const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!cleanRel) return { ok: false, error: 'Thiếu đường dẫn tệp cần xem.' };

    const cfg = this.getConfig();
    let effectiveProjectId = String(projectId || '').trim();
    if (!effectiveProjectId && Array.isArray(cfg?.projects) && cfg.projects.length > 0) {
      effectiveProjectId = cfg.projects[0].id;
    }

    const jobDiffs = jobId ? this._jobFileDiffs.get(jobId) : null;
    const snap = Array.isArray(jobDiffs) ? jobDiffs.find((d) => d.path === cleanRel) : null;

    if (!effectiveProjectId) {
      if (snap) {
        return {
          ok: true,
          path: snap.path,
          projectId: '',
          projectName: '',
          status: snap.status,
          added: snap.added,
          removed: snap.removed,
          diffText: snap.diffText,
          content: '',
          isGitRepo: false,
          source: 'job-snapshot'
        };
      }
      return { ok: false, error: 'Hãy chọn dự án đang hoạt động để xem mã nguồn và diff.' };
    }

    const resolved = this.resolveTarget(hostNodeId || cfg.nodeId, effectiveProjectId);
    let live = null;
    if (resolved?.isSelf) {
      live = await getHostProjectFileDiff(cfg, effectiveProjectId, cleanRel);
    } else if (resolved?.node?.online && resolved?.baseUrl) {
      const res = await fetch(`${resolved.baseUrl}/api/swarm/file-diff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.peerAuthHeaders(resolved.peer) },
        body: JSON.stringify({ projectId: effectiveProjectId, path: cleanRel }),
        signal: AbortSignal.timeout(12_000)
      });
      if (res.ok) live = await res.json();
    }

    if (snap && snap.diffText) {
      return {
        ok: true,
        path: snap.path,
        projectId: live?.projectId || effectiveProjectId,
        projectName: live?.projectName || '',
        status: snap.status || live?.status || 'modified',
        added: snap.added,
        removed: snap.removed,
        diffText: snap.diffText,
        content: live?.content || '',
        isGitRepo: Boolean(live?.isGitRepo),
        source: 'job-snapshot'
      };
    }

    return live || { ok: false, error: 'Không thể tải nội dung file từ máy chủ dự án.' };
  }

  async dispatchWorkerSubtask({
    targetNodeId,
    engine,
    model,
    command = '',
    instruction,
    projectTree,
    filesContext,
    targetFiles,
    seedPatches = [],
    actions = null,
    leadAi = null,
    nasTaskDir = '',
    projectId = '',
    projectPath = '',
    harness = null,
    verifyCommand = '',
    maxRepairRounds = 2,
    images = [],
    imageParts = [],
    deferLocalFallback = false,
    onProgress = null,
    onDownload = null,
    onDelta = null
  }) {
    const cfg = this.getConfig();
    const startedAt = Date.now();
    const eng = String(engine || 'local-ai').trim();

    const makeBrainCaller = () => async (stepPrompt, opts = {}) => {
      const brain = leadAi || { nodeId: cfg.nodeId, engine: 'local-ai', model: cfg.activeModel || cfg.defaultModel || '' };
      return this.callNodeAi({
        targetNodeId: brain.nodeId || cfg.nodeId,
        engine: brain.engine || 'local-ai',
        model: brain.model || '',
        prompt: stepPrompt,
        images: Array.isArray(opts?.images) ? opts.images : []
      });
    };

    // 1. Ecosystem Software & External AI Agents (NOD, Unsloth, OpenClaw, Hermes, Custom Agents)
    if (eng.startsWith('ecosystem:')) {
      if (!this.ecosystem) throw new Error('Ecosystem Hub chưa sẵn sàng.');
      const agentId = eng.slice('ecosystem:'.length).trim();
      const out = await this.ecosystem.dispatchToAgent(agentId, { prompt: instruction, model });
      return {
        ok: true,
        output: `🔌 **${out.agentName}** (${out.model || agentId}):\n${out.reply}`,
        model: out.model || agentId,
        patches: [],
        durationMs: Date.now() - startedAt
      };
    }

    // 2. Cloud Drives & Channels Actions (Google Drive, OneDrive, Device Backup, GitHub, Gmail)
    if (eng === 'cloud-action') {
      if (!this.cloudHub) throw new Error('Cloud Hub chưa sẵn sàng.');
      const lower = String(instruction || '').toLowerCase();
      if (/(backup|sao lưu)/i.test(lower)) {
        const res = await this.cloudHub.createDeviceBackup({ trigger: 'ai-swarm', note: instruction.slice(0, 140) });
        const okC = (res.backup?.cloudCopies || []).filter((c) => c.ok).length;
        return {
          ok: true,
          output: `🛡️ Đã sao lưu thiết bị: \`${res.backup.fileName}\` (${(res.backup.sizeBytes / 1024).toFixed(1)} KB) — đã đẩy lên ${okC}/${(res.backup.cloudCopies || []).length} ổ Cloud!`,
          model: 'cloud-backup',
          patches: [],
          durationMs: Date.now() - startedAt
        };
      }
      if (/(github).*(gist)/i.test(lower)) {
        const g = await this.cloudHub.createGitHubGist('', { description: instruction.slice(0, 120), fileName: 'tunlink-ai.md', content: instruction });
        return { ok: true, output: `🐙 Đã tạo GitHub Gist: ${g.url}`, model: 'github-gist', patches: [], durationMs: Date.now() - startedAt };
      }
      const st = await this.cloudHub.getPublicState();
      const driveNames = (st.drives || []).filter((d) => d.enabled).map((d) => `${d.icon || '☁️'} ${d.name} (${d.rootPath || d.email || d.kind})`).join(', ');
      return {
        ok: true,
        output: `☁️ Cloud Hub sẵn sàng (${(st.drives || []).length} ổ Cloud: ${driveNames || 'chưa gắn'}; ${(st.channels || []).length} kênh liên kết).`,
        model: 'cloud-hub',
        patches: [],
        durationMs: Date.now() - startedAt
      };
    }

    // 3. Android Mobile Environment & Autonomous UI Agent
    if (eng === 'android-agent') {
      const resolved = this.resolveTarget(targetNodeId, null);
      if (!resolved || resolved.isSelf) {
        throw new Error('Không tìm thấy thiết bị Android mục tiêu đang online.');
      }
      if (!resolved.node.online) {
        throw new Error(`Điện thoại Android "${resolved.node.nodeName}" hiện đang offline.`);
      }
      if (this.peerFetch) {
        const out = await runAndroidAutonomousTask({
          resolved,
          peerFetch: this.peerFetch,
          instruction,
          actions,
          callAiBrain: makeBrainCaller()
        });
        return { ...out, model: 'Android UI Agent', patches: [], durationMs: Date.now() - startedAt };
      }
      throw new Error('Cầu nối peerFetch tới Android chưa sẵn sàng.');
    }

    // 3B. Android Gemini Worker (app Gemini on Android phone)
    if (eng === 'android-gemini') {
      if (!this.runAndroidGemini) {
        throw new Error('Android Gemini Worker chưa sẵn sàng.');
      }
      const out = await this.runAndroidGemini({
        prompt: instruction,
        nodeId: targetNodeId || ''
      });
      const imgPart = out.imageUrl ? `\n\n![Gemini Android](${out.imageUrl})` : '';
      return {
        ok: true,
        output: `💎 **Gemini Android (${out.nodeName || 'Phone'}):**\n\n${out.reply}${imgPart}`,
        model: out.packageName || 'Gemini Android',
        patches: [],
        durationMs: Date.now() - startedAt
      };
    }

    // 3C. AI Image Generation (Gemini/Imagen API + Web fallback + Mesh sharing)
    if (eng === 'image-gen') {
      const res = await this._withActiveJobHeartbeat(async () => (
        this.callMeshGenerateImage
          ? this.callMeshGenerateImage({
              prompt: instruction,
              model: model && model !== 'Gemini / Imagen' ? model : '',
              workerNodeId: targetNodeId || cfg.nodeId,
              profileSlug: this._activeProfileSlug || 'default',
              projectSlug: this._activeProjectSlug || '',
              quickMedia: Boolean(this._activeQuickMedia)
            })
          : this.aiPool?.generateImage?.({ prompt: instruction, workerNodeId: targetNodeId || cfg.nodeId, openUrlFn: openUrlOnMachine, setClipboardFn: setClipboardText })
      ));
      if (!res) throw new Error('Dịch vụ tạo ảnh AI chưa sẵn sàng.');
      const safeAlt = String(instruction || 'Generated Media').replace(/[\[\]\r\n]/g, ' ').slice(0, 80);
      const isVideoOut = Boolean(res.mimeType?.startsWith('video/') || /\.(mp4|webm)$/i.test(res.imageUrl || ''));
      const resBadge = res.resolutionBadge && !isVideoOut ? ` • ${res.resolutionBadge}` : '';
      const dimsLabel = res.width && res.height ? ` • ${res.width}×${res.height}` : '';
      const output = res.imageUrl
        ? (isVideoOut
          ? `🎬 **Đã tạo video** (${res.providerName || res.channelName || res.mode} • \`${res.model || 'video'}\`${dimsLabel}):\n\n[Xem/Tải video](${res.imageUrl})`
          : `🎨 **Đã tạo ảnh** (${res.providerName || res.channelName || res.mode} • \`${res.model || 'image'}\`${dimsLabel}${resBadge}):\n\n![${safeAlt}](${res.imageUrl})`)
        : (res.reply || '🎨 Đã mở kênh Web để tạo ảnh.');
      return { ok: true, output, model: res.model || 'Gemini Image', mimeType: res.mimeType || '', patches: [], durationMs: Date.now() - startedAt };
    }

    if (eng === 'splash' || eng === 'omlx' || eng === 'lmstudio') {
      const res = await this.callNodeAi({
        targetNodeId: targetNodeId || cfg.nodeId,
        engine: eng,
        model: model || 'auto',
        prompt: instruction,
        images,
        imageParts
      });
      return {
        ok: true,
        output: res.reply || '',
        model: `${eng}: ${res.model || 'auto'}`,
        patches: [],
        durationMs: Date.now() - startedAt
      };
    }

    // 3D. Strata AI (:11435) & Basalt AI (:11436) Local Parallel Engines
    if (eng === 'strata') {
      const res = await this.callNodeAi({
        targetNodeId: targetNodeId || cfg.nodeId,
        engine: 'strata',
        model: model || 'auto',
        prompt: instruction,
        images,
        imageParts
      });
      return {
        ok: true,
        output: res.reply || '',
        model: `Strata AI: ${res.model || 'auto'}`,
        patches: [],
        durationMs: Date.now() - startedAt
      };
    }

    if (eng === 'basalt') {
      const res = await this.callNodeAi({
        targetNodeId: targetNodeId || cfg.nodeId,
        engine: 'basalt',
        model: model || 'auto',
        prompt: instruction,
        images,
        imageParts
      });
      return {
        ok: true,
        output: res.reply || '',
        model: `Basalt AI: ${res.model || 'auto'}`,
        patches: [],
        durationMs: Date.now() - startedAt
      };
    }

    if (eng === 'magnitude') {
      const res = await this.callNodeAi({
        targetNodeId: targetNodeId || cfg.nodeId,
        engine: 'magnitude',
        model: model || 'auto',
        prompt: instruction,
        images,
        imageParts
      });
      return {
        ok: true,
        output: res.reply || '',
        model: `Magnitude AI: ${res.model || 'auto'}`,
        patches: [],
        durationMs: Date.now() - startedAt
      };
    }

    // 4. PC Desktop & Browser Control (Local PC OR Remote Linked PC!)
    if (eng === 'computer-control' || eng === 'browser-control') {
      const resolved = this.resolveTarget(targetNodeId || cfg.nodeId, null);
      if (!resolved) throw new Error(`Không tìm thấy máy tính mục tiêu: ${targetNodeId}`);
      if (resolved.isSelf) {
        const out = await runComputerControlSequence({
          actions,
          instruction,
          callAiBrain: makeBrainCaller(),
          ecosystem: this.ecosystem,
          browserAgent: this.browserAgent,
          cliAutoPilot: this.cliAutoPilot,
          readAccountOtpFn: this.readAccountOtpFn,
          authAssist: this.authAssist,
          useVision: /(nhìn màn hình|xem màn hình|đọc màn hình|vision|screenshot|chuột)/i.test(String(instruction || ''))
        });
        return { ...out, model: 'PC/Browser Control', patches: [], durationMs: Date.now() - startedAt };
      }
      if (!resolved.node.online) throw new Error(`Máy "${resolved.node.nodeName}" đang offline.`);
      const fetcher = this.peerFetch
        ? (p, opts) => this.peerFetch(resolved, p, opts)
        : (p, opts) => fetch(`${resolved.baseUrl}${p}`, { ...opts, headers: { ...this.peerAuthHeaders(resolved.peer), ...(opts?.headers || {}) } });
      const res = await fetcher('/api/swarm/computer-control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actions, instruction })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Điều khiển máy ${resolved.node.nodeName} thất bại.`);
      return { ok: true, output: data.output || 'Đã thực thi thao tác trên máy đích.', model: 'PC/Browser Control', patches: [], durationMs: Date.now() - startedAt };
    }

    // 4B. Virtual Machine & AI Sandbox Agent (Docker / Multipass / KVM)
    if (eng === 'vm-agent') {
      if (!this.runVmClusterOperation) {
        throw new Error('Dịch vụ Máy ảo trên TunLink chưa sẵn sàng.');
      }
      let vmSteps = Array.isArray(actions) ? actions : [];
      if (vmSteps.length === 0 && instruction) {
        const vmOverview = this.getVmClusterOverview ? await this.getVmClusterOverview().catch(() => null) : null;
        const vmHint = buildVmSummaryForAiPrompt(vmOverview);
        const brain = makeBrainCaller();
        const planPrompt = [
          'Chuyển yêu cầu sử dụng Máy ảo / Sandbox sau thành JSON mảng `actions` (tối đa 4 bước):',
          vmHint || '',
          'Các dạng bước hợp lệ:',
          '- {"op":"list"}',
          '- {"op":"create","hostNodeId":"...","name":"ten-vm","engine":"docker|multipass","template":"ubuntu-ai|node-dev|python-ai|alpine-lite"}',
          '- {"op":"start|stop|restart","hostNodeId":"...","name":"ten-vm","engine":"docker|multipass"}',
          '- {"op":"exec","hostNodeId":"...","name":"ten-vm","engine":"docker|multipass","command":"lệnh bash"}',
          'Trả về DUY NHẤT JSON dạng {"actions":[...]}',
          `Yêu cầu: ${instruction}`
        ].filter(Boolean).join('\n');
        const aiResp = await brain(planPrompt).catch(() => null);
        const parsed = extractJsonObject(aiResp?.reply || '');
        if (Array.isArray(parsed?.actions)) vmSteps = parsed.actions;
      }
      if (vmSteps.length === 0) {
        vmSteps = [{ op: 'list' }];
      }
      const logs = [];
      for (const step of vmSteps.slice(0, 4)) {
        const rawOp = String(step.op || step.action || 'list').toLowerCase().replace(/^vm_/, '').trim();
        const cleanOp = ['list', 'create', 'start', 'stop', 'restart', 'exec'].includes(rawOp) ? rawOp : 'list';
        const out = await this.runVmClusterOperation({
          targetNodeId: step.hostNodeId || targetNodeId || '',
          op: cleanOp,
          payload: step,
          forAi: true
        });
        if (cleanOp === 'list') {
          const listTxt = (out.vms || []).map((v) => `- ${v.name} (${v.engine} @ ${v.hostNodeName}): ${v.state}`).join('\n');
          logs.push(`🖥️ Máy ảo hiện có (${(out.vms || []).length}):\n${listTxt || '(Chưa có máy ảo nào)'}`);
        } else if (cleanOp === 'exec') {
          logs.push(`💻 VM ${step.name || ''} (exit ${out.exitCode}):\n${[out.stdout, out.stderr].filter(Boolean).join('\n') || '(Không có output)'}`);
        } else {
          logs.push(out.message || `🖥️ Đã thực hiện ${cleanOp} trên máy ảo ${step.name || ''}`);
        }
      }
      return { ok: true, output: logs.join('\n\n'), model: 'VM Sandbox Agent', patches: [], durationMs: Date.now() - startedAt };
    }

    // 5. Standard AI Compute Workers (Local AI, External API, Auto-Rotate, CLIs, Shell)
    const resolved = this.resolveTarget(targetNodeId || cfg.nodeId, null);
    if (!resolved) throw new Error(`Không tìm thấy máy worker: ${targetNodeId}`);

    const resolvedNodeId = resolved.isSelf ? cfg.nodeId : resolved.node.nodeId;
    const effectiveEng = eng;
    const isShellDispatch = isShellEngine(effectiveEng);
    let pureShellCmd = '';
    if (isShellDispatch) {
      const shellCheck = resolvePureShellCommand({ command, instruction });
      if (!shellCheck.ok) {
        return {
          ok: false,
          exitCode: 2,
          stdout: '',
          stderr: shellCheck.error,
          output: shellCheck.error,
          error: shellCheck.error,
          engine: 'shell',
          model: 'shell',
          patches: [],
          commandOutputs: [{
            command: String(command || '').trim(),
            exitCode: 2,
            stdout: '',
            stderr: shellCheck.error,
            output: shellCheck.error,
            blocked: true,
            blockCode: shellCheck.code
          }],
          durationMs: Date.now() - startedAt
        };
      }
      pureShellCmd = shellCheck.command;
    }

    if (resolved.isSelf) {
      const selfClis = Object.values(resolved.node?.agents || {}).filter((a) => a && a.available).map((a) => a.id);
      const localProj = projectId
        ? (cfg.projects || []).find((p) => p.id === projectId || p.name === projectId)
        : null;
      let effectiveProjectPath = projectPath || localProj?.path || '';
      if (
        effectiveProjectPath
        && !findGitRepoRoot(effectiveProjectPath)
        && !fs.existsSync(path.join(effectiveProjectPath, 'package.json'))
        && findGitRepoRoot(process.cwd())
        && fs.existsSync(path.join(process.cwd(), 'package.json'))
      ) {
        effectiveProjectPath = process.cwd();
      }
      if (localProj?.storage?.replica && this.projectReplicaManager) {
        const linkedForReplica = await this.getLinkedNodes().catch(() => []);
        const target = await this.projectReplicaManager.resolveExecutionTarget(localProj.id, {
          nodes: linkedForReplica,
          autoReconcile: true
        });
        if (!target.ok) {
          throw new Error(target.error || `Project replica gate blocked execution (${target.code || 'REPLICA_BLOCKED'}).`);
        }
        if (target.path) effectiveProjectPath = target.path;
      }
      return runIsolatedWorkerSubtask({
        command: isShellDispatch ? pureShellCmd : '',
        instruction: isShellDispatch ? pureShellCmd : instruction,
        projectTree,
        filesContext,
        targetFiles,
        seedPatches,
        engine: effectiveEng,
        model,
        config: cfg,
        aiPool: this.aiPool,
        cloudHub: this.cloudHub,
        nasTaskDir,
        availableClis: selfClis,
        nodeId: resolvedNodeId,
        callExternalApiFn: this.callMeshExternalApi,
        projectPath: effectiveProjectPath,
        useGitWorktree: isShellDispatch ? false : Boolean(effectiveProjectPath),
        harness: isShellDispatch ? null : harness,
        verifyCommand: isShellDispatch ? '' : verifyCommand,
        maxRepairRounds,
        images,
        imageParts,
        deferLocalFallback,
        onProgress,
        onDownload,
        onDelta,
        localMemory: isShellDispatch ? null : this.localMemory,
        memoryContext: isShellDispatch ? '' : undefined,
        temperature: SYSTEM_TOOL_AND_SYNTHESIS_TEMPERATURE
      });
    }

    if (!resolved.node.online) {
      throw new Error(`Máy worker "${resolved.node?.nodeName || targetNodeId}" đang offline.`);
    }
    const fetcher = this.peerFetch
      ? (p, opts) => this.peerFetch(resolved, p, opts)
      : (p, opts) => fetch(`${resolved.baseUrl}${p}`, { ...opts, headers: { ...this.peerAuthHeaders(resolved.peer), ...(opts?.headers || {}) } });
    const res = await fetcher('/api/swarm/worker-run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: isShellDispatch ? pureShellCmd : '',
        instruction: isShellDispatch ? pureShellCmd : instruction,
        projectTree,
        filesContext,
        targetFiles,
        seedPatches,
        engine: effectiveEng,
        model,
        nasTaskDir,
        projectId,
        harness: isShellDispatch ? null : harness,
        verifyCommand: isShellDispatch ? '' : verifyCommand,
        maxRepairRounds,
        images,
        imageParts,
        deferLocalFallback,
        ...(isShellDispatch ? { useGitWorktree: false, memoryContext: '' } : {})
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Worker ${resolved.node.nodeName} gặp lỗi.`);
    return data;
  }

  async _runAutonomousWebResearch(query = '', { maxSources = 3 } = {}) {
    const cleanQ = String(query || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    if (!cleanQ) return { ok: false, sources: [], note: 'Thiếu từ khóa tra cứu.' };
    const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(cleanQ)}`;
    try {
      let summary = null;
      if (this.browserAgent && typeof this.browserAgent._fetchHtmlAndParse === 'function') {
        summary = await Promise.race([
          this.browserAgent._fetchHtmlAndParse(searchUrl, { maxChars: 4000 }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('web research timeout')), 6000))
        ]);
      } else {
        const res = await fetch(searchUrl, {
          headers: { 'User-Agent': 'TunLink-Swarm/1.0' },
          signal: AbortSignal.timeout(6000)
        });
        if (!res.ok) return { ok: false, sources: [], note: `HTTP ${res.status}` };
        const html = await res.text();
        summary = parseHtmlPageSummary(html, searchUrl, { maxChars: 4000, maxElements: 12 });
      }
      const text = String(summary?.text || '').replace(/\s+/g, ' ').trim();
      const links = (Array.isArray(summary?.elements) ? summary.elements : [])
        .filter((e) => e?.href && /^https?:\/\//i.test(e.href))
        .slice(0, maxSources)
        .map((e) => `${String(e.text || '').slice(0, 80)} (${e.href})`);
      return {
        ok: Boolean(text),
        sources: links,
        note: text ? text.slice(0, 600) : 'Không tìm thấy kết quả phù hợp.'
      };
    } catch (err) {
      return { ok: false, sources: [], note: `Không truy cập được Internet: ${err?.message || err}` };
    }
  }

  async _escalateToHelpRequest(job, sub, reason, { final = false, attemptedSteps = [], autonomousGate = null } = {}) {
    try {
      if (!this.helpRequests) return null;
      const text = String(reason || '');
      const needsHuman = /(captcha|two[- ]factor|2fa|verify (?:it'?s|that) you|mã xác minh|otp|chưa đăng nhập|not logged in|sign[- ]?in|login required|api key|invalid (?:token|credentials)|expired|401|403|unauthori[sz]ed|permission denied|xác thực)/i.test(text);
      if (needsHuman) {
        return this._raiseHelpRequest(job, sub, reason, { final, kind: 'manual_action', attemptedSteps, autonomousGate });
      }
      if (!final) return null;
      const steps = Array.isArray(attemptedSteps) ? [...attemptedSteps] : [];
      if (!steps.some((s) => /(mcp|memory|project\s*context|bộ nhớ)/i.test(s))) {
        steps.push('Đã tra MCP Memory / Local Memory / Project Context của tác vụ');
      }
      if (!steps.some((s) => /(repair|heal|retry|failover|khắc phục|thử lại)/i.test(s))) {
        steps.push(`Đã chạy vòng tự khắc phục & failover cho "${sub.title}" (${sub.engine})`);
      }
      const webRes = await this._runAutonomousWebResearch(`${sub.title} ${text.slice(0, 120)}`, { maxSources: 3 });
      steps.push(
        webRes.ok
          ? `Đã tra cứu Internet (DuckDuckGo): ${webRes.sources.length} nguồn — ${webRes.note.slice(0, 180)}`
          : `Đã thử tra cứu Internet (browser-agent): ${webRes.note}`
      );
      return this._raiseHelpRequest(job, sub, reason, {
        final: true,
        kind: 'ai_advice',
        attemptedSteps: steps,
        autonomousGate: {
          checkedMemory: true,
          triedRepairOrFailover: true,
          triedWebResearch: true,
          ...(autonomousGate || {})
        }
      });
    } catch {
      return null;
    }
  }

  async resumeFromHelpResponse(helpItem, { responseText = '' } = {}) {
    const cleanResp = String(responseText || '').trim();
    if (!cleanResp) return { ok: false, error: 'Thiếu nội dung phản hồi.' };
    const origJobId = helpItem?.source?.jobId || '';
    const prev = origJobId ? (this.jobs.find((j) => j && j.id === origJobId) || null) : null;
    const checkpointLines = [];
    if (prev) {
      const doneSubs = (prev.subtasks || []).filter((s) => s && s.status === 'done');
      const pendingSubs = (prev.subtasks || []).filter((s) => s && s.status !== 'done');
      if (doneSubs.length > 0) {
        checkpointLines.push('## Các bước đã hoàn thành (KHÔNG làm lại):');
        for (const ds of doneSubs.slice(0, 10)) {
          checkpointLines.push(`- ✅ ${ds.title}`);
        }
      }
      if (pendingSubs.length > 0) {
        checkpointLines.push('## Các bước còn dang dở:');
        for (const ps of pendingSubs.slice(0, 10)) {
          checkpointLines.push(`- ⏳ ${ps.title}`);
        }
      }
    }
    const resumePrompt = [
      `## Mục tiêu gốc:\n${String(prev?.instruction || helpItem?.taskGoal || helpItem?.title || '').trim().slice(0, 2400)}`,
      checkpointLines.length > 0 ? checkpointLines.join('\n') : '',
      `## [CHỈ DẪN ƯU TIÊN CAO NHẤT TỪ NGƯỜI DÙNG / AI NGOÀI]\n${cleanResp}`,
      'Hãy phân tích chỉ dẫn trên (dù là câu trả lời thuần hay prompt/kế hoạch thực thi) và tự động thực hiện tiếp toàn bộ các công việc còn lại cho đến khi hoàn tất.'
    ].filter(Boolean).join('\n\n');

    const submitted = await this.submitChatRequest({
      text: resumePrompt,
      mode: prev?.mode || 'swarm',
      conversationId: prev?.conversationId || '',
      projectId: prev?.projectId || helpItem?.projectId || '',
      hostNodeId: prev?.hostNodeId || '',
      leadAi: prev?.leadAi || undefined,
      sender: '🙋 Phản hồi Hỗ trợ (Auto-Resume)'
    });
    return { ok: true, resumedJobId: submitted?.job?.id || '' };
  }

  // Tạo yêu cầu "Cần người dùng hỗ trợ" khi AI không thể tự xử lý (manual_action: captcha/2FA/đăng nhập/API key; ai_advice: bế tắc kỹ thuật sau khi đã qua Autonomous Gate)
  _raiseHelpRequest(job, sub, reason, { final = false, kind = '', attemptedSteps = [], autonomousGate = null } = {}) {
    try {
      if (!this.helpRequests) return null;
      const text = String(reason || '');
      const needsHuman = /(captcha|two[- ]factor|2fa|verify (?:it'?s|that) you|mã xác minh|otp|chưa đăng nhập|not logged in|sign[- ]?in|login required|api key|invalid (?:token|credentials)|expired|401|403|unauthori[sz]ed|permission denied|xác thực)/i.test(text);
      if (!needsHuman && !final && kind !== 'ai_advice') return null;
      const resolvedKind = kind || (needsHuman ? 'manual_action' : 'ai_advice');
      const lines = [
        `Bước "${sub.title}" (${sub.engine}${sub.targetNodeName ? ` @ ${sub.targetNodeName}` : ''}) gặp lỗi mà AI chưa tự xử lý được:`,
        text.replace(/\s+/g, ' ').slice(0, 500)
      ];
      return this.helpRequests.create({
        kind: resolvedKind,
        projectId: job.projectId || '',
        taskGoal: String(job.instruction || sub.title || '').slice(0, 1200),
        blockerError: text.replace(/\s+/g, ' ').slice(0, 1000),
        attemptedSteps,
        autonomousGate,
        title: `Cần hỗ trợ: ${String(sub.title || 'Tác vụ').slice(0, 120)}`,
        detail: lines.join('\n'),
        steps: resolvedKind === 'manual_action'
          ? [
              'Xử lý thủ công phần mà AI không làm được (đăng nhập, nhập mã xác minh, giải captcha, cấp API key...).',
              'Điền thông tin AI cần (nếu có) vào các ô bên dưới rồi bấm "Hoàn tất" để AI kiểm tra lại.'
            ]
          : [
              'Bấm "Copy câu hỏi gửi AI ngoài (Gemini / Claude / GPT)" để nhờ AI mạnh hơn phân tích.',
              'Dán câu trả lời thuần hoặc prompt hướng dẫn vào ô phản hồi rồi bấm "Gửi & để Swarm tự chạy tiếp".'
            ],
        needs: resolvedKind === 'manual_action'
          ? [{ key: 'result', label: 'Bạn đã làm gì / thông tin cung cấp cho AI', hint: 'Ví dụ: đã đăng nhập Gmail X, mã OTP, đường dẫn file...' }]
          : [],
        severity: final ? 'high' : 'normal',
        source: { jobId: job.id, subtaskId: sub.id, nodeName: sub.targetNodeName, engine: sub.engine, by: 'Swarm' },
        dedupeKey: `${job.id}:${sub.id}`
      });
    } catch {
      return null;
    }
  }

  // Pull a model on either local host or remote peer (uses async peer-ai pull + status polling over agent-ws/LAN so pulls never hang)
  async _pullModelOnTargetNode({ job, targetOllama, finalPullRef, jobAbort = null, onDownload = null, pollIntervalMs = 1500, pollStallMs = 150000 } = {}) {
    const cfg = this.getConfig();
    const resolvedTarget = this.resolveTarget(targetOllama.nodeId, null);
    const isLocalTarget = !resolvedTarget || resolvedTarget.isSelf;

    if (isLocalTarget) {
      return pullOllamaModelWithProgress(cfg.ollamaUrl, finalPullRef, {
        nodeName: targetOllama.nodeName,
        signal: jobAbort?.signal || null,
        onDownload
      });
    }

    const canHttpDirect = Boolean(resolvedTarget.baseUrl && /^https?:\/\//i.test(resolvedTarget.baseUrl));
    if (!this.peerFetch) {
      if (!canHttpDirect) {
        throw new Error(`Không thể kết nối tới máy "${targetOllama.nodeName}" để tải model (máy đang offline hoặc chỉ có agent-ws nhưng thiếu kênh peerFetch).`);
      }
      return pullOllamaModelWithProgress(`${resolvedTarget.baseUrl}/api/ai`, finalPullRef, {
        nodeName: targetOllama.nodeName,
        headers: this.peerAuthHeaders(resolvedTarget.peer),
        signal: jobAbort?.signal || null,
        onDownload
      });
    }

    const dlId = `ollama-pull-${finalPullRef.replace(/[^a-z0-9._:-]/gi, '_')}`;
    const startedAt = Date.now();
    onDownload?.({
      id: dlId,
      kind: 'ollama-pull',
      label: `Tải model Ollama: ${finalPullRef}`,
      nodeName: targetOllama.nodeName,
      percent: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      status: 'downloading',
      detail: `Đang khởi tạo tải ${finalPullRef} trên ${targetOllama.nodeName}...`,
      updatedAt: new Date().toISOString()
    });

    const startRes = await this.peerFetch(resolvedTarget, '/api/peer-ai/pull-model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: finalPullRef }),
      timeoutMs: 25000
    });
    if (!startRes.ok) {
      const startErr = await startRes.text().catch(() => '');
      throw new Error(`Không bắt đầu tải được model trên ${targetOllama.nodeName} (HTTP ${startRes.status}: ${startErr.slice(0, 160)})`);
    }

    let consecutiveErrors = 0;
    let lastObservedUpdatedAt = Date.now();
    let lastProgressSig = '';

    while (true) {
      if (jobAbort?.signal?.aborted || this.cancelledJobs.has(job?.id)) {
        try {
          await this.peerFetch(resolvedTarget, '/api/peer-ai/pull-cancel', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: finalPullRef }),
            timeoutMs: 8000
          });
        } catch {}
        throw Object.assign(new Error('Đã dừng tải model.'), { code: 'JOB_CANCELLED' });
      }

      await new Promise((r) => setTimeout(r, pollIntervalMs));

      if (jobAbort?.signal?.aborted || this.cancelledJobs.has(job?.id)) {
        try {
          await this.peerFetch(resolvedTarget, '/api/peer-ai/pull-cancel', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: finalPullRef }),
            timeoutMs: 8000
          });
        } catch {}
        throw Object.assign(new Error('Đã dừng tải model.'), { code: 'JOB_CANCELLED' });
      }

      let stRes;
      try {
        stRes = await this.peerFetch(resolvedTarget, `/api/peer-ai/pull-status?model=${encodeURIComponent(finalPullRef)}`, {
          method: 'GET',
          timeoutMs: 12000
        });
      } catch (pollErr) {
        consecutiveErrors += 1;
        if (consecutiveErrors >= 6) {
          throw new Error(`Mất kết nối theo dõi tiến trình tải model trên ${targetOllama.nodeName}: ${pollErr.message}`);
        }
        continue;
      }

      if (stRes.status === 404) {
        if (canHttpDirect) {
          return pullOllamaModelWithProgress(`${resolvedTarget.baseUrl}/api/ai`, finalPullRef, {
            nodeName: targetOllama.nodeName,
            headers: this.peerAuthHeaders(resolvedTarget.peer),
            signal: jobAbort?.signal || null,
            onDownload
          });
        }
        throw new Error(`Máy ${targetOllama.nodeName} đang chạy bản TunLink cũ chưa hỗ trợ /api/peer-ai/pull-status — hãy cập nhật máy đích lên bản mới nhất.`);
      }

      if (!stRes.ok) {
        consecutiveErrors += 1;
        if (consecutiveErrors >= 6) {
          throw new Error(`Lỗi đọc trạng thái tải model trên ${targetOllama.nodeName} (HTTP ${stRes.status}).`);
        }
        continue;
      }

      consecutiveErrors = 0;
      const stJson = await stRes.json().catch(() => null);
      const p = stJson?.progress;
      if (!p) {
        if (Date.now() - lastObservedUpdatedAt > 20000) {
          throw new Error(`Không thấy phiên tải model "${finalPullRef}" trên ${targetOllama.nodeName}.`);
        }
        continue;
      }

      const sig = `${p.status}|${p.percent}|${p.downloadedBytes}|${p.updatedAt}`;
      if (sig !== lastProgressSig) {
        lastProgressSig = sig;
        lastObservedUpdatedAt = Date.now();
      } else if (Date.now() - lastObservedUpdatedAt > pollStallMs) {
        try {
          await this.peerFetch(resolvedTarget, '/api/peer-ai/pull-cancel', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: finalPullRef }),
            timeoutMs: 8000
          });
        } catch {}
        throw new Error(`Tải model "${finalPullRef}" trên ${targetOllama.nodeName} bị treo (không có dữ liệu mới sau ${Math.round(pollStallMs / 1000)}s).`);
      }

      if (p.status === 'success') {
        onDownload?.({
          id: dlId,
          kind: 'ollama-pull',
          label: `Tải model Ollama: ${finalPullRef}`,
          nodeName: targetOllama.nodeName,
          percent: 100,
          downloadedBytes: p.downloadedBytes || p.totalBytes || 0,
          totalBytes: p.totalBytes || p.downloadedBytes || 0,
          speedBytesPerSec: 0,
          etaSeconds: 0,
          status: 'done',
          detail: p.detail || `Đã tải xong ${finalPullRef}`,
          updatedAt: new Date().toISOString()
        });
        return { ok: true, model: finalPullRef, status: 'success', durationMs: Date.now() - startedAt };
      }

      if (p.status === 'error') {
        throw new Error(p.error || `Lỗi tải model trên ${targetOllama.nodeName}`);
      }
      if (p.status === 'cancelled') {
        throw Object.assign(new Error('Đã dừng tải model.'), { code: 'JOB_CANCELLED' });
      }

      onDownload?.({
        id: dlId,
        kind: 'ollama-pull',
        label: `Tải model Ollama: ${finalPullRef}`,
        nodeName: targetOllama.nodeName,
        percent: typeof p.percent === 'number' ? p.percent : null,
        downloadedBytes: Number(p.downloadedBytes) || 0,
        totalBytes: Number(p.totalBytes) || 0,
        speedBytesPerSec: Number(p.speedBytesPerSec) || 0,
        etaSeconds: p.etaSeconds ?? null,
        status: 'downloading',
        detail: p.detail || p.status || 'pulling',
        updatedAt: new Date().toISOString()
      });
    }
  }

  async _runBoundedSynthesis({ job, sub, roster = [], rawNodes = [], upstreamSubs = [], effectiveInstruction = '', timeoutMs = 55_000, signal = null } = {}) {
    const t0 = Date.now();
    const gate = evaluateSynthesisHardFailGate(upstreamSubs, { instruction: job?.instruction || effectiveInstruction || sub?.instruction || '' });
    if (gate.blocked) {
      return {
        ok: false,
        hardFailGate: true,
        errorCode: gate.code,
        error: gate.reason,
        output: gate.report,
        model: 'hard-fail-gate',
        patches: [],
        commandOutputs: [],
        durationMs: Date.now() - t0
      };
    }
    const telemetrySnapshot = isSystemOrSwarmStatusPrompt(job?.instruction || effectiveInstruction || sub?.instruction || '')
      ? buildHubLiveTelemetrySnapshot({
          nodes: Array.isArray(rawNodes) ? rawNodes : [],
          roster,
          matrixSnapshot: this.matrix?.getSnapshot?.() || null,
          activeJobs: (this.jobs || []).filter((j) => ['planning', 'running', 'reviewing', 'syncing', 'verifying'].includes(j?.status))
        })
      : '';
    const msgs = buildStrictEvidenceSynthesisMessages({
      instruction: job?.instruction || '',
      subInstruction: effectiveInstruction || sub?.instruction || '',
      upstreamSubs,
      telemetrySnapshot
    });
    const rawBlock = buildVerbatimShellSynthesis(upstreamSubs);
    const runBounded = async (engine, targetNodeId, model, limitMs) => {
      const ctrl = new AbortController();
      const onParent = () => ctrl.abort(signal?.reason || new Error('ABORTED'));
      if (signal) {
        if (signal.aborted) ctrl.abort(signal.reason || new Error('ABORTED'));
        else signal.addEventListener('abort', onParent, { once: true });
      }
      let timer = null;
      try {
        return await Promise.race([
          this.callNodeAi({
            targetNodeId,
            engine,
            model,
            messages: msgs,
            prompt: msgs[1].content,
            temperature: SYSTEM_TOOL_AND_SYNTHESIS_TEMPERATURE,
            signal: ctrl.signal,
            noFailover: true
          }),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              const e = new Error(`Synthesis timeout sau ${limitMs}ms`);
              e.code = 'SYNTHESIS_TIMEOUT';
              ctrl.abort(e);
              reject(e);
            }, Math.max(20, Number(limitMs) || 55_000));
          })
        ]);
      } finally {
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onParent);
      }
    };
    const canApi = !job?.intent?.wantsLocalPrivacy && this._hasHealthyExternalApi(roster);
    const mergedLiveNodes = (() => {
      const byId = new Map();
      for (const n of Array.isArray(rawNodes) ? rawNodes : []) {
        if (n?.nodeId) byId.set(n.nodeId, { ...n });
      }
      for (const r of Array.isArray(roster) ? roster : []) {
        if (!r?.nodeId) continue;
        const raw = byId.get(r.nodeId) || {};
        const mergedActive = Math.max(
          Number(raw.activeWorkCount ?? raw.active_work?.count ?? 0) || 0,
          Number(r.activeWorkCount ?? r.active_work?.count ?? 0) || 0
        );
        const splashModels = (Array.isArray(r.splashModels) && r.splashModels.length > 0) ? r.splashModels : (Array.isArray(raw.splashModels) ? raw.splashModels : []);
        const omlxModels = (Array.isArray(r.omlxModels) && r.omlxModels.length > 0) ? r.omlxModels : (Array.isArray(raw.omlxModels) ? raw.omlxModels : []);
        const models = (Array.isArray(r.models) && r.models.length > 0) ? r.models : (Array.isArray(raw.models) ? raw.models : []);
        byId.set(r.nodeId, {
          ...raw,
          ...r,
          splashAvailable: Boolean(r.splashAvailable || raw.splashAvailable || splashModels.length > 0),
          splashModels,
          omlxAvailable: Boolean(r.omlxAvailable || raw.omlxAvailable || omlxModels.length > 0),
          omlxModels,
          models,
          activeWorkCount: mergedActive,
          maxConcurrency: Number(r.maxConcurrency ?? r.max_concurrency ?? raw.maxConcurrency ?? raw.max_concurrency ?? 4) || 4
        });
      }
      return [...byId.values()];
    })();
    const synthPick = selectStrongestSynthesisWorker(mergedLiveNodes, {
      poolKey: 'synthesis-exec',
      scoreTolerance: 10,
      advanceCursor: false
    });
    const localSynthCandidates = (() => {
      const list = Array.isArray(synthPick?.rankedCandidates) ? [...synthPick.rankedCandidates] : [];
      if (sub?.targetNodeId && list.length > 0) {
        const curIdx = list.findIndex((c) => c.nodeId === sub.targetNodeId);
        const topScore = list[0].score;
        if (curIdx > 0 && list[curIdx].hasCapacity && (topScore - list[curIdx].score) <= 10) {
          const [cur] = list.splice(curIdx, 1);
          list.unshift(cur);
        } else if (curIdx === -1 && job?.explicitPin) {
          list.unshift({
            nodeId: sub.targetNodeId,
            nodeName: sub.targetNodeName || sub.targetNodeId,
            engine: sub.engine || 'local-ai',
            model: sub.model || '',
            score: 0,
            hasCapacity: true
          });
        }
      } else if (list.length === 0) {
        const fbNodeId = sub?.targetNodeId || this.getConfig().nodeId;
        list.push({
          nodeId: fbNodeId,
          nodeName: sub?.targetNodeName || fbNodeId,
          engine: sub?.engine || 'local-ai',
          model: sub?.model || '',
          score: 0,
          hasCapacity: true
        });
      }
      return list.slice(0, 3);
    })();
    try {
      if (canApi) {
        const res = await runBounded('external-api', sub?.targetNodeId || this.getConfig().nodeId, '', Math.min(timeoutMs, 45_000));
        if (res?.reply) return { ok: true, output: res.reply, model: res.model || 'external-api', patches: [], commandOutputs: [], durationMs: Date.now() - t0 };
      }
      for (const cand of localSynthCandidates) {
        if (signal?.aborted) break;
        if (sub) {
          sub.targetNodeId = cand.nodeId;
          sub.targetNodeName = cand.nodeName;
          sub.engine = cand.engine;
          if (cand.model) sub.model = cand.model;
        }
        try {
          const res = await runBounded(cand.engine || 'local-ai', cand.nodeId, cand.model || '', timeoutMs);
          if (res?.reply) {
            return {
              ok: true,
              output: res.reply,
              model: res.model || cand.model || cand.engine || 'local-ai',
              nodeId: cand.nodeId,
              nodeName: cand.nodeName,
              engine: cand.engine,
              patches: [],
              commandOutputs: [],
              durationMs: Date.now() - t0
            };
          }
        } catch (err) {
          if (signal?.aborted) throw err;
        }
      }
    } catch {
      if (canApi && !signal?.aborted) {
        try {
          const fb = await runBounded('external-api', sub?.targetNodeId || this.getConfig().nodeId, '', Math.min(timeoutMs, 45_000));
          if (fb?.reply) return { ok: true, output: fb.reply, model: fb.model || 'external-api', failover: true, patches: [], commandOutputs: [], durationMs: Date.now() - t0 };
        } catch {}
      }
    }
    return { ok: true, output: rawBlock, model: 'direct-shell-synthesis', patches: [], commandOutputs: [], durationMs: Date.now() - t0 };
  }

  // Failover a failed/quota-exhausted non-local worker subtask across healthy Swarm CLIs, External API, and ALL online Local AI nodes.
  async _failoverWorkerSubtask({
    job,
    sub,
    roster = [],
    effectiveInstruction,
    projectTree = [],
    filesContext = [],
    seedPatchesForSub = [],
    nasHydrated = null,
    effectiveHarness = null,
    subVerifyCmd = '',
    subMaxRepairs = 2,
    jobAbort = null,
    renderLiveProgressText = null,
    triedNodeIds = null,
    prevEngine = '',
    failReason = ''
  }) {
    const failedEngine = prevEngine || sub.engine;
    if (String(failedEngine || '').toLowerCase() === 'shell' || isShellExecutionSubtask(sub)) {
      return { recovered: false };
    }
    const cfg = this.getConfig();
    const jobImages = Array.isArray(job?.imageParts) ? job.imageParts.map((p) => p?.base64).filter(Boolean) : [];
    const jobImageParts = Array.isArray(job?.imageParts) ? job.imageParts : [];
    const blockCloudForMedia = jobImages.length > 0 && cfg?.mediaStorage?.blockMediaToCloudApi !== false;
    const notifyProgress = (msg) => {
      try {
        this.pushJobStep(job, `sub:${sub.id}`, sub.title, 'running', msg);
        if (typeof renderLiveProgressText === 'function') {
          this.updateChatByJobId(job.id, {
            text: renderLiveProgressText(msg),
            meta: { status: 'running', steps: job.progressSteps, downloads: job.downloads || [] }
          });
        }
      } catch {}
    };
    const onWorkerProg = (msg) => {
      if (!this.cancelledJobs.has(job.id) && !jobAbort?.signal?.aborted) {
        notifyProgress(msg);
      }
    };

    // 1. Try other online desktop Swarm nodes with healthy CLIs
    const peerCliNodes = (roster || []).filter((r) => {
      if (!r || r.online === false || r.nodeId === sub.targetNodeId) return false;
      if (triedNodeIds?.has?.(r.nodeId)) return false;
      if (r.deviceType === 'mobile' || r.platform === 'android') return false;
      const clis = Array.isArray(r.clis) ? r.clis : [];
      if (clis.length === 0) return false;
      return this.breakers.state(nodeEngineKey(r.nodeId, 'auto-rotate')).state !== 'open';
    });

    for (const cliNode of peerCliNodes) {
      if (this.cancelledJobs.has(job.id) || jobAbort?.signal?.aborted) break;
      triedNodeIds?.add?.(cliNode.nodeId);
      notifyProgress(`🔄 ${failedEngine} hết quota/lỗi → chuyển sang CLI trên ${cliNode.nodeName}...`);
      const cliProjPath = cliNode.nodeId === job.hostNodeId ? (job.projectPath || '') : '';
      const cliRes = await this.dispatchWorkerSubtask({
        targetNodeId: cliNode.nodeId,
        engine: 'auto-rotate',
        model: '',
        instruction: effectiveInstruction,
        projectTree,
        filesContext,
        targetFiles: sub.targetFiles,
        seedPatches: seedPatchesForSub,
        actions: null,
        leadAi: job.leadAi,
        nasTaskDir: nasHydrated?.localDir || '',
        projectId: cliNode.nodeId === job.hostNodeId ? (job.projectId || '') : '',
        projectPath: cliProjPath,
        harness: effectiveHarness,
        verifyCommand: subVerifyCmd,
        maxRepairRounds: subMaxRepairs,
        images: jobImages,
        imageParts: jobImageParts,
        deferLocalFallback: true,
        onProgress: onWorkerProg
      }).catch(() => null);
      if (cliRes && cliRes.ok !== false && !isCliOrShellFailoverEligible('auto-rotate', cliRes)) {
        sub.engine = cliRes.usedEngine || 'auto-rotate';
        sub.model = cliRes.model || sub.engine;
        sub.targetNodeId = cliNode.nodeId;
        sub.targetNodeName = cliNode.nodeName;
        this.postBusMessage({
          from: 'orchestrator',
          channel: job.id,
          content: `🔄 "${sub.title}" (${failedEngine}) hết quota/lỗi → đã chuyển sang CLI ${sub.engine} trên ${cliNode.nodeName}`
        });
        return {
          recovered: true,
          result: {
            ...cliRes,
            output: `🔄 *(${failedEngine} hết quota/lỗi → đã chuyển sang CLI ${sub.engine} @ ${cliNode.nodeName})*\n\n${cliRes.output || ''}`
          }
        };
      }
    }

    // 2. Try External API Pool if allowed (privacy, media shield, and tool-execution guard respected)
    const poolState = this.aiPool?.getPublicState?.();
    const allowExt =
      failedEngine !== 'external-api' &&
      !requiresNodeToolExecution(sub) &&
      !job?.intent?.wantsLocalPrivacy &&
      !blockCloudForMedia &&
      poolState?.rotation?.fallbackToExternalApi !== false &&
      ((poolState?.activeApiCount || 0) > 0 || (roster || []).some((r) => (r.engines || []).includes('external-api')));
    if (allowExt) {
      notifyProgress(`☁️ ${failedEngine} hết quota/lỗi → chuyển sang External API Pool...`);
      const extRes = await this.dispatchWorkerSubtask({
        targetNodeId: sub.targetNodeId || cfg.nodeId,
        engine: 'external-api',
        model: '',
        instruction: effectiveInstruction,
        projectTree,
        filesContext,
        targetFiles: sub.targetFiles,
        seedPatches: seedPatchesForSub,
        actions: null,
        leadAi: job.leadAi,
        nasTaskDir: nasHydrated?.localDir || '',
        projectId: sub.targetNodeId === job.hostNodeId ? (job.projectId || '') : '',
        projectPath: sub.targetNodeId === job.hostNodeId ? (job.projectPath || '') : '',
        harness: effectiveHarness,
        verifyCommand: subVerifyCmd,
        maxRepairRounds: subMaxRepairs,
        images: jobImages,
        imageParts: jobImageParts,
        onProgress: onWorkerProg
      }).catch(() => null);
      if (extRes && extRes.ok !== false && !isCliOrShellFailoverEligible('external-api', extRes)) {
        sub.engine = 'external-api';
        sub.model = extRes.model || 'external-api';
        this.postBusMessage({
          from: 'orchestrator',
          channel: job.id,
          content: `☁️ "${sub.title}" (${failedEngine}) hết quota/lỗi → đã chuyển sang External API (${sub.model})`
        });
        return {
          recovered: true,
          result: {
            ...extRes,
            output: `☁️ *(${failedEngine} hết quota/lỗi → đã chuyển sang External API ${sub.model})*\n\n${extRes.output || ''}`
          }
        };
      }
    }

    // 3. Iterate across ALL healthy online Local AI Swarm nodes & local engines (Ollama, Strata, Basalt, Magnitude)
    const localCandidates = (roster || [])
      .filter((r) => isLocalCapableRosterNode(r))
      .sort((a, b) => {
        const aBusy = Number(Boolean(!a.busy));
        const bBusy = Number(Boolean(!b.busy));
        if (bBusy !== aBusy) return bBusy - aBusy;
        const aHost = a.nodeId === (job.hostNodeId || job.leadAi?.nodeId) && (a.vramGb || 0) >= 8 ? 1 : 0;
        const bHost = b.nodeId === (job.hostNodeId || job.leadAi?.nodeId) && (b.vramGb || 0) >= 8 ? 1 : 0;
        if (bHost !== aHost) return bHost - aHost;
        return (b.vramGb || 0) - (a.vramGb || 0);
      });

    for (const fbNode of localCandidates) {
      if (this.cancelledJobs.has(job.id) || jobAbort?.signal?.aborted) break;
      const engineSpecs = [];
      if (fbNode.ollamaAvailable && Array.isArray(fbNode.models) && fbNode.models.length > 0) {
        const pickedFb = pickBestModelForTask(effectiveInstruction, fbNode.models, fbNode.activeModel);
        const fbModel = fbNode.activeModel || pickedFb?.recommendedModel || fbNode.models[0] || 'auto';
        engineSpecs.push({ engine: 'local-ai', model: fbModel });
      }
      if (fbNode.splashAvailable) {
        engineSpecs.push({ engine: 'splash', model: fbNode.splashModels?.[0] || fbNode.activeModel || 'auto' });
      }
      if (fbNode.omlxAvailable) {
        engineSpecs.push({ engine: 'omlx', model: fbNode.omlxModels?.[0] || fbNode.activeModel || 'auto' });
      }
      if (fbNode.lmstudioAvailable) {
        engineSpecs.push({ engine: 'lmstudio', model: fbNode.lmstudioModels?.[0] || fbNode.activeModel || 'auto' });
      }
      if (fbNode.unslothAvailable) {
        engineSpecs.push({ engine: 'unsloth', model: fbNode.unslothModels?.[0] || fbNode.activeModel || 'auto' });
      }
      if (fbNode.strataAvailable) {
        engineSpecs.push({ engine: 'strata', model: fbNode.strataModels?.[0] || 'auto' });
      }
      if (fbNode.basaltAvailable) {
        engineSpecs.push({ engine: 'basalt', model: fbNode.basaltModels?.[0] || 'auto' });
      }
      if (fbNode.magnitudeAvailable) {
        engineSpecs.push({ engine: 'magnitude', model: fbNode.magnitudeModels?.[0] || 'auto' });
      }

      for (const spec of engineSpecs) {
        if (this.cancelledJobs.has(job.id) || jobAbort?.signal?.aborted) break;
        notifyProgress(`🦙 ${failedEngine} hết quota/lỗi (${failReason.slice(0, 60)}) → tự chuyển sang ${fbNode.nodeName} (${spec.model})...`);
        const fbProjectPath = fbNode.nodeId === job.hostNodeId ? (job.projectPath || '') : '';
        const fbRes = await this.dispatchWorkerSubtask({
          targetNodeId: fbNode.nodeId,
          engine: spec.engine,
          model: spec.model,
          instruction: effectiveInstruction,
          projectTree,
          filesContext,
          targetFiles: sub.targetFiles,
          seedPatches: seedPatchesForSub,
          actions: null,
          leadAi: { nodeId: fbNode.nodeId, nodeName: fbNode.nodeName, engine: spec.engine, model: spec.model },
          nasTaskDir: nasHydrated?.localDir || '',
          projectId: fbNode.nodeId === job.hostNodeId ? (job.projectId || '') : '',
          projectPath: fbProjectPath,
          harness: effectiveHarness,
          verifyCommand: subVerifyCmd,
          maxRepairRounds: subMaxRepairs,
          images: jobImages,
          imageParts: jobImageParts,
          onProgress: onWorkerProg
        }).catch(() => null);

        if (fbRes && fbRes.ok !== false && String(fbRes.output || '').trim()) {
          sub.engine = spec.engine;
          sub.model = fbRes.model || spec.model;
          sub.targetNodeId = fbNode.nodeId;
          sub.targetNodeName = fbNode.nodeName;
          this.postBusMessage({
            from: 'orchestrator',
            channel: job.id,
            content: `🦙 "${sub.title}" (${failedEngine}) hết quota/lỗi → tự động điều phối sang Local AI ${fbNode.nodeName} (${sub.model})`
          });
          return {
            recovered: true,
            result: {
              ...fbRes,
              output: `🔄 *(${failedEngine} chưa sẵn sàng/hết quota → đã chuyển liền mạch sang Local AI ${fbNode.nodeName} • ${sub.model})*\n\n${fbRes.output || ''}`
            }
          };
        }
      }
    }

    return { recovered: false, result: null };
  }

  // Escalate automatically across ALL channels (External API <-> CLI Rotation <-> Healthy Local Ollama/Strata <-> Web AI Bridge)
  async escalateFromLocalAi({ job, roster = [], messages = [], prompt = '', images = [], imageParts = [], reason = '', failedEngine = 'local-ai', bridgeOnly = true, signal = null, onDelta = null, temperature = undefined } = {}) {
    const optTempSpread = (typeof temperature === 'number' && Number.isFinite(temperature)) ? { temperature } : {};
    const failedEngNorm = String(failedEngine || '').toLowerCase();
    const isCliFailed = CLI_ENGINE_SET.has(failedEngNorm);
    if (!isCliFailed && job?.intent?.wantsLocalPrivacy) return { escalated: false, attemptedFailures: [] };
    if (!isCliFailed && this.aiPool?.vault?.rotation?.autoEscalateLocalToApi === false) return { escalated: false, attemptedFailures: [] };
    const escImages = (Array.isArray(images) && images.length > 0) ? images : (Array.isArray(job?.imageParts) ? job.imageParts.map((p) => p?.base64).filter(Boolean) : []);
    const escImageParts = (Array.isArray(imageParts) && imageParts.length > 0) ? imageParts : (Array.isArray(job?.imageParts) ? job.imageParts : []);
    const blockCloudForMedia = escImages.length > 0 && this.getConfig?.()?.mediaStorage?.blockMediaToCloudApi !== false;
    const allowCloud =
      !job?.intent?.wantsLocalPrivacy &&
      !blockCloudForMedia &&
      (isCliFailed
        ? this.aiPool?.vault?.rotation?.fallbackToExternalApi !== false
        : this.aiPool?.vault?.rotation?.autoEscalateLocalToApi !== false);

    const attemptedFailures = [];
    const poolState = this.aiPool ? this.aiPool.getPublicState() : null;
    const hasOnlineApi = Boolean(
      this.callMeshExternalApi &&
      ((poolState?.apiProviders || []).some((p) => p.enabled && !p.inCooldown && p.provider !== 'strata' && (p.hasKey || p.provider === 'custom')) ||
        roster.some((r) => (r.engines || []).includes('external-api')))
    );

    const authFailure = isThirdPartyAuthError(reason);
    if (allowCloud && !authFailure && failedEngine !== 'external-api' && hasOnlineApi) {
      try {
        const res = await this.callNodeAi({
          targetNodeId: job?.leadAi?.nodeId || this.getConfig()?.nodeId,
          engine: 'external-api',
          model: '',
          messages,
          prompt,
          images: escImages,
          imageParts: escImageParts,
          signal,
          onDelta,
          ...optTempSpread
        });
        if (res?.reply) {
          this.postBusMessage({
            from: 'orchestrator',
            channel: job?.id || 'global',
            content: `⚡ Kênh ${failedEngine} gián đoạn (${reason || 'quá tải'}) → Đã tự chuyển sang External API (${res.model})`
          });
          return {
            escalated: true,
            res,
            attemptedFailures,
            note: `> ⚡ *${failedEngine} chưa xử lý được (${reason || 'tác vụ nặng'}) → Đã tự động chuyển sang **External API (${res.model})***\n\n`
          };
        }
      } catch (err) {
        attemptedFailures.push({ channel: 'external-api', error: err.message });
      }
    }

    const desktopCliHosts = roster.filter((r) => {
      if (!r || r.online === false || r.deviceType === 'mobile' || r.platform === 'android') return false;
      if ((r.clis?.length || 0) === 0) return false;
      if (isCliFailed && r.nodeId === job?.leadAi?.nodeId) return false;
      return true;
    });
    if (!authFailure) {
      for (const desktopCliHost of desktopCliHosts) {
        try {
          const res = await this.callNodeAi({
            targetNodeId: desktopCliHost.nodeId,
            engine: 'auto-rotate',
            model: '',
            messages,
            prompt,
            images: escImages,
            imageParts: escImageParts,
            deferLocalFallback: true,
            signal,
            ...optTempSpread
          });
          if (res?.ok && res?.reply) {
            this.postBusMessage({
              from: 'orchestrator',
              channel: job?.id || 'global',
              content: `🔄 Kênh ${failedEngine} gián đoạn (${reason || 'quá tải'}) → Đã xoay vòng sang CLI (${res.engine}) trên ${desktopCliHost.nodeName}`
            });
            return {
              escalated: true,
              res,
              attemptedFailures,
              note: `> 🔄 *${failedEngine} chưa xử lý được (${reason || 'tác vụ nặng'}) → Đã xoay vòng sang **CLI ${res.engine} (${desktopCliHost.nodeName})***\n\n`
            };
          }
        } catch (err) {
          attemptedFailures.push({ channel: `cli@${desktopCliHost.nodeName}`, error: err.message });
        }
      }
    }

    // If an online API, CLI, or a local engine failed, iterate healthy Local AI (Basalt, Magnitude, Strata, and ALL Ollama GPU/CPU nodes) as fallback!
    const failedNodeId = job?.leadAi?.nodeId || '';
    const canTryLocalFallback = (candidateNodeId, candidateEngine) =>
      !(candidateNodeId === failedNodeId && candidateEngine === failedEngine);
    {
      for (const basaltNode of roster.filter((r) => r.online !== false && r.basaltAvailable && canTryLocalFallback(r.nodeId, 'basalt'))) {
        try {
          const res = await this.callNodeAi({
            targetNodeId: basaltNode.nodeId,
            engine: 'basalt',
            model: basaltNode.basaltModels?.[0] || 'auto',
            messages,
            prompt,
            images: escImages,
            imageParts: escImageParts,
            signal,
            onDelta,
            ...optTempSpread
          });
          if (res?.reply) {
            return {
              escalated: true,
              res,
              attemptedFailures,
              note: `> 🪨 *${failedEngine} gián đoạn (${reason || 'mất tín hiệu'}) → Đã dự phòng qua **Basalt AI (${basaltNode.nodeName})***\n\n`
            };
          }
        } catch (err) {
          attemptedFailures.push({ channel: `basalt@${basaltNode.nodeName}`, error: err.message });
        }
      }
      for (const magnitudeNode of roster.filter((r) => r.online !== false && r.magnitudeAvailable && canTryLocalFallback(r.nodeId, 'magnitude'))) {
        try {
          const res = await this.callNodeAi({
            targetNodeId: magnitudeNode.nodeId,
            engine: 'magnitude',
            model: magnitudeNode.magnitudeModels?.[0] || 'auto',
            messages,
            prompt,
            images: escImages,
            imageParts: escImageParts,
            signal,
            onDelta,
            ...optTempSpread
          });
          if (res?.reply) {
            return {
              escalated: true,
              res,
              attemptedFailures,
              note: `> 🧲 *${failedEngine} gián đoạn (${reason || 'mất tín hiệu'}) → Đã dự phòng qua **Magnitude AI (${magnitudeNode.nodeName})***\n\n`
            };
          }
        } catch (err) {
          attemptedFailures.push({ channel: `magnitude@${magnitudeNode.nodeName}`, error: err.message });
        }
      }
      for (const strataNode of roster.filter((r) => r.online !== false && r.strataAvailable && canTryLocalFallback(r.nodeId, 'strata'))) {
        try {
          const res = await this.callNodeAi({
            targetNodeId: strataNode.nodeId,
            engine: 'strata',
            model: strataNode.strataModels?.[0] || 'auto',
            messages,
            prompt,
            images: escImages,
            imageParts: escImageParts,
            signal,
            onDelta,
            ...optTempSpread
          });
          if (res?.reply) {
            return {
              escalated: true,
              res,
              attemptedFailures,
              note: `> ⚡ *${failedEngine} gián đoạn (${reason || 'mất tín hiệu'}) → Đã dự phòng qua **Strata AI (${strataNode.nodeName})***\n\n`
            };
          }
        } catch (err) {
          attemptedFailures.push({ channel: `strata@${strataNode.nodeName}`, error: err.message });
        }
      }
      const resolveBestLocal = (r) => {
        const pairs = [];
        for (const m of Array.isArray(r?.splashModels) ? r.splashModels : []) pairs.push({ engine: 'splash', model: m, bonus: 18 });
        for (const m of Array.isArray(r?.omlxModels) ? r.omlxModels : []) pairs.push({ engine: 'omlx', model: m, bonus: 18 });
        for (const m of Array.isArray(r?.strataModels) ? r.strataModels : []) pairs.push({ engine: 'strata', model: m, bonus: 4 });
        for (const m of Array.isArray(r?.basaltModels) ? r.basaltModels : []) pairs.push({ engine: 'basalt', model: m, bonus: 4 });
        for (const m of Array.isArray(r?.magnitudeModels) ? r.magnitudeModels : []) pairs.push({ engine: 'magnitude', model: m, bonus: 4 });
        for (const m of Array.isArray(r?.lmstudioModels) ? r.lmstudioModels : []) pairs.push({ engine: 'lmstudio', model: m, bonus: 0 });
        for (const m of Array.isArray(r?.unslothModels) ? r.unslothModels : []) pairs.push({ engine: 'unsloth', model: m, bonus: 0 });
        for (const m of Array.isArray(r?.models) ? r.models : []) {
          const eng = r.ollamaAvailable ? 'local-ai' : (r.splashAvailable ? 'splash' : (r.omlxAvailable ? 'omlx' : (r.lmstudioAvailable ? 'lmstudio' : 'local-ai')));
          pairs.push({ engine: eng, model: m, bonus: (eng === 'splash' || eng === 'omlx') ? 18 : 0 });
        }
        if (pairs.length === 0) return { engine: r.splashAvailable ? 'splash' : (r.omlxAvailable ? 'omlx' : 'local-ai'), model: r.activeModel || '', score: (Number(r.vramGb) || 0) * 0.2 };
        let best = null;
        for (const p of pairs) {
          const score = estimateModelTierScore(p.model) + p.bonus + (Number(r.vramGb) || 0) * 0.2;
          if (!best || score > best.score) best = { engine: p.engine, model: p.model, score };
        }
        return best;
      };
      const localCandidates = roster
        .filter((r) => r.online !== false && isLocalCapableRosterNode(r))
        .map((r) => ({ r, ...resolveBestLocal(r) }))
        .filter((x) => canTryLocalFallback(x.r.nodeId, x.engine))
        .sort((a, b) => {
          if (Math.abs(b.score - a.score) > 2) return b.score - a.score;
          if (Number(Boolean(!b.r.busy)) !== Number(Boolean(!a.r.busy))) return Number(Boolean(!b.r.busy)) - Number(Boolean(!a.r.busy));
          if (a.r.nodeId === failedNodeId && b.r.nodeId !== failedNodeId) return -1;
          if (b.r.nodeId === failedNodeId && a.r.nodeId !== failedNodeId) return 1;
          return (b.r.vramGb || 0) - (a.r.vramGb || 0);
        });
      for (const { r: localNode, engine: fbEngine, model: fbModelRaw } of localCandidates) {
        try {
          const fbModel = fbModelRaw || localNode.activeModel || localNode.models?.[0] || 'auto';
          const res = await this.callNodeAi({
            targetNodeId: localNode.nodeId,
            engine: fbEngine,
            model: fbModel,
            messages,
            prompt,
            images: escImages,
            imageParts: escImageParts,
            signal,
            onDelta,
            ...optTempSpread
          });
          if (res?.reply) {
            return {
              escalated: true,
              res,
              attemptedFailures,
              note: `> 🦙 *${failedEngine} gián đoạn (${reason || 'mất tín hiệu'}) → Đã dự phòng qua **Local AI ${fbEngine} (${localNode.nodeName} • ${res.model || fbModel})***\n\n`
            };
          }
        } catch (err) {
          attemptedFailures.push({ channel: `${fbEngine}@${localNode.nodeName}`, error: err.message });
        }
      }
    }

    const rotateWithWeb = poolState?.rotation?.rotateWithWebAi !== false;
    const webBridges = (poolState?.webAiChannels || []).filter((w) => w.enabled && (!bridgeOnly || w.hasBridge));
    if (allowCloud && failedEngine !== 'web-ai' && rotateWithWeb && webBridges.length > 0 && this.aiPool?.callWebAiChannel) {
      try {
        const wRes = await this.aiPool.callWebAiChannel({
          messages,
          prompt,
          bridgeOnly,
          workerNodeId: job?.leadAi?.nodeId || this.getConfig()?.nodeId,
          openUrlFn: openUrlOnMachine,
          setClipboardFn: setClipboardText
        });
        if (wRes?.reply) {
          return {
            escalated: true,
            res: {
              ok: true,
              nodeId: this.getConfig()?.nodeId,
              nodeName: this.getConfig()?.nodeName,
              engine: 'web-ai',
              model: wRes.channelName,
              reply: wRes.reply
            },
            attemptedFailures,
            note: `> 🌐 *${failedEngine} chưa xử lý được (${reason || 'tác vụ nặng'}) → Đã chuyển sang **${wRes.channelName}***\n\n`
          };
        }
      } catch (err) {
        attemptedFailures.push({ channel: 'web-ai', error: err.message });
      }
    }

    return { escalated: false, attemptedFailures };
  }

  // Pick the best available Lead AI automatically if none explicitly set
  pickDefaultLeadAi(roster, preferred) {
    if (preferred?.nodeId) {
      const n = roster.find((r) => r.nodeId === preferred.nodeId);
      if (n) {
        const eng = preferred.engine || (n.ollamaAvailable ? 'local-ai' : n.clis[0] || 'local-ai');
        const mod = preferred.model || n.activeModel || n.models[0] || '';
        if (eng === 'external-api' || eng === 'auto-rotate' || eng === 'web-ai' || eng === 'image-gen' || eng === 'android-gemini' || eng === 'splash' || eng === 'omlx' || eng === 'lmstudio' || eng === 'unsloth' || eng === 'strata' || eng === 'basalt' || eng === 'magnitude' || (eng === 'local-ai' ? isLocalCapableRosterNode(n) : n.clis.includes(eng))) {
          return { nodeId: n.nodeId, nodeName: n.nodeName, engine: eng, model: mod };
        }
      }
    }
    const scoreLocalLead = (r) => {
      const pairs = [];
      for (const m of Array.isArray(r.splashModels) ? r.splashModels : []) pairs.push({ engine: 'splash', model: m, bonus: 18 });
      for (const m of Array.isArray(r.omlxModels) ? r.omlxModels : []) pairs.push({ engine: 'omlx', model: m, bonus: 18 });
      for (const m of Array.isArray(r.strataModels) ? r.strataModels : []) pairs.push({ engine: 'strata', model: m, bonus: 4 });
      for (const m of Array.isArray(r.basaltModels) ? r.basaltModels : []) pairs.push({ engine: 'basalt', model: m, bonus: 4 });
      for (const m of Array.isArray(r.magnitudeModels) ? r.magnitudeModels : []) pairs.push({ engine: 'magnitude', model: m, bonus: 4 });
      for (const m of Array.isArray(r.models) ? r.models : []) {
        const eng = r.ollamaAvailable ? 'local-ai' : (r.splashAvailable ? 'splash' : (r.omlxAvailable ? 'omlx' : (r.lmstudioAvailable ? 'lmstudio' : (r.unslothAvailable ? 'unsloth' : 'local-ai'))));
        pairs.push({ engine: eng, model: m, bonus: (eng === 'splash' || eng === 'omlx') ? 18 : 0 });
      }
      if (pairs.length === 0) return null;
      const busyPen = (Number(r.active_work?.count) || (r.busy ? 1 : 0)) * 12;
      let best = null;
      for (const p of pairs) {
        const sc = estimateModelTierScore(p.model) + p.bonus + (Number(r.vramGb) || 0) * 0.2 - busyPen;
        if (!best || sc > best.score) best = { node: r, engine: p.engine, model: p.model, score: sc };
      }
      return best;
    };
    const rankedLocal = roster.filter((r) => isLocalCapableRosterNode(r)).map(scoreLocalLead).filter(Boolean).sort((a, b) => b.score - a.score);
    if (rankedLocal.length > 0) {
      const best = pickLeastBusyBalancedNode(rankedLocal, { poolKey: 'default-lead', scoreTolerance: 8, advanceCursor: true }) || rankedLocal[0];
      return { nodeId: best.node.nodeId, nodeName: best.node.nodeName, engine: best.engine, model: best.model };
    }
    const withCli = roster.find((r) => r.clis.length > 0);
    if (withCli) {
      return { nodeId: withCli.nodeId, nodeName: withCli.nodeName, engine: withCli.clis[0], model: withCli.clis[0] };
    }
    return null;
  }

  // Main Entry: Start a Chat / Auto-Swarm Job (returns immediately with jobId, runs async with live updates!)
  async submitChatRequest({ text, attachments = [], mode = 'swarm', leadAi = null, hostNodeId = '', projectId = '', nasFolder = '', conversationId = '', sender = 'Bạn', sourceType = '', taskLabel = '', requestAlliance = false, allianceScope = '', allianceGroupId = '', swarmId = '', profileSlug = '', memoryProfile = '', projectBadge = '', quickMedia = false, workflowOverride = null, callback = null }) {
    this._activeProfileSlug = String(profileSlug || memoryProfile || 'default').trim().toLowerCase() || 'default';
    this._activeProjectSlug = String(projectId || '').trim();
    this._activeQuickMedia = Boolean(quickMedia);
    const cleanAttachments = (Array.isArray(attachments) ? attachments : [])
      .filter((a) => a && typeof a === 'object' && a.id)
      .slice(0, 8)
      .map((a) => ({
        id: String(a.id).trim(),
        kind: a.kind === 'video' ? 'video' : 'image',
        name: String(a.name || 'media').slice(0, 140),
        mimeType: String(a.mimeType || (a.kind === 'video' ? 'video/mp4' : 'image/jpeg')).slice(0, 80),
        size: Number(a.size) || 0,
        url: String(a.url || `/api/chat/attachments/${encodeURIComponent(String(a.id))}`),
        thumbUrl: String(a.thumbUrl || ''),
        width: Number(a.width) || 0,
        height: Number(a.height) || 0,
        durationSec: Number(a.durationSec) || 0,
        frameCount: Number(a.frameCount) || 0,
        frameUrls: Array.isArray(a.frameUrls) ? a.frameUrls.slice(0, 8).map((u) => String(u)) : []
      }));
    const rawText = String(text || '').trim();
    if (!rawText && cleanAttachments.length === 0) throw new Error('Vui lòng nhập nội dung yêu cầu hoặc đính kèm ảnh/video.');
    const resolvedImageParts = (cleanAttachments.length > 0 && typeof this.resolveChatAttachmentImages === 'function')
      ? (await this.resolveChatAttachmentImages(cleanAttachments).catch(() => []))
      : [];
    const mediaNoteParts = cleanAttachments.map((a) =>
      a.kind === 'video'
        ? `video "${a.name}"${a.durationSec ? ` (${Math.round(a.durationSec)}s)` : ''}${a.frameCount ? ` [${a.frameCount} khung hình trích xuất]` : ''}`
        : `ảnh "${a.name}"`
    );
    const cleanText = rawText
      ? (mediaNoteParts.length > 0 ? `${rawText}\n\n[Đính kèm media: ${mediaNoteParts.join(', ')}]` : rawText)
      : `Hãy xem và phân tích chi tiết ${mediaNoteParts.join(', ')} đính kèm.`;
    const displayText = rawText || (cleanAttachments.some((a) => a.kind === 'video') ? '🎬 Đã gửi video đính kèm' : '🖼️ Đã gửi hình ảnh đính kèm');
    try { this.loraTrainer?.notifyUserChatStarted?.(); } catch {}

    const cfg = this.getConfig() || {};
    const hasSwarms = Boolean(cfg.swarms && typeof cfg.swarms === 'object' && Object.keys(cfg.swarms).length > 0);
    const requestedSwarmId = String(swarmId || '').trim();
    if (requestedSwarmId && hasSwarms && !cfg.swarms[requestedSwarmId]) {
      throw new Error(`Không tìm thấy Swarm "${requestedSwarmId}".`);
    }
    const targetSwarmId = requestedSwarmId || getActiveSwarmId(cfg);

    const allNodes = await this.getLinkedNodes();
    const nodes = hasSwarms
      ? allNodes.filter((n) => n && isNodeInSwarm(cfg, n.nodeId, targetSwarmId, { includeKnownPeers: true }))
      : allNodes;
    const roster = buildAiRoster(nodes, { activeWorkByNode: this.activeWorkByNode });
    const resolvedProfileSlugEarly = normalizeProfileSlug(profileSlug || memoryProfile || 'default') || 'default';
    const activeBrainState = this.resolveOrchestratorBrain
      ? await this.resolveOrchestratorBrain(nodes, 'general', resolvedProfileSlugEarly).catch(() => null)
      : null;
    const chatIntent = classifyChatIntent(rawText, {
      mode,
      hasAttachments: cleanAttachments.length > 0,
      projectId,
      roster
    });

    // Fast-path: live Swarm status query answers immediately without creating a 0/0 step DAG job!
    if (chatIntent.kind === 'swarm_status' && cleanAttachments.length === 0) {
      let sHostId = hostNodeId || '';
      let sProjectId = projectId || '';
      let sProjectShort = '';
      let sNodeName = '';
      if (projectId) {
        const searchNodes = allNodes.length > 0 ? allNodes : roster;
        for (const n of searchNodes) {
          const found = (n.projects || []).find((p) => p.id === projectId || p.name === projectId);
          if (found && (!hostNodeId || hostNodeId === n.nodeId)) {
            sHostId = n.nodeId;
            sProjectId = found.id;
            sNodeName = n.nodeName || '';
            sProjectShort = found.name || found.id;
            break;
          }
        }
      }
      const statusConv = this.resolveOrCreateConversation({
        conversationId,
        hostNodeId: sHostId,
        projectId: sProjectId,
        projectName: sProjectShort,
        nodeName: sNodeName,
        profileSlug: resolvedProfileSlugEarly,
        profileId: resolvedProfileSlugEarly
      });
      const userMsg = this.appendChat({
        conversationId: statusConv.id,
        profileSlug: resolvedProfileSlugEarly,
        role: 'user',
        sender,
        text: displayText,
        meta: { mode, kind: 'swarm-status-query', hostNodeId: sHostId, projectId: sProjectId, swarmId: targetSwarmId, profileSlug: resolvedProfileSlugEarly }
      });
      const activeJobsNow = (this.jobs || []).filter((j) => ['planning', 'running', 'reviewing', 'syncing', 'verifying'].includes(j?.status));
      const statusReply = formatLiveSwarmStatusReply({
        roster,
        matrixSnapshot: this.matrix?.getSnapshot?.() || null,
        activeJobs: activeJobsNow,
        orchestratorBrain: activeBrainState?.resolved || null
      });
      const assistantMsg = this.appendChat({
        conversationId: statusConv.id,
        profileSlug: resolvedProfileSlugEarly,
        role: 'assistant',
        sender: '🧭 TunLink Live Swarm',
        text: statusReply,
        meta: { status: 'done', kind: 'swarm-status-live' }
      });
      this.scheduleAutoTitleConversation(statusConv.id, { leadAi: null, roster });
      return { ok: true, userMsg, assistantMsg, job: null, conversation: statusConv };
    }

    const previewProjectKey = (hostNodeId && projectId) ? makeWorkspaceKey(hostNodeId, projectId) : '__global__';
    const previewWf = this.workflowEngine
      ? this.workflowEngine.getProfile(previewProjectKey)
      : buildDefaultWorkflowProfile('hardware-optimal', previewProjectKey);
    const candidatePreferred = leadAi || this.getConfig().leadAi;
    const explicitPin = Boolean(
      candidatePreferred &&
      candidatePreferred.nodeId &&
      candidatePreferred.nodeId !== '__auto__' &&
      candidatePreferred.engine &&
      candidatePreferred.engine !== 'auto-smart'
    );
    const effectivePreferred = explicitPin
      ? candidatePreferred
      : (mode === 'auto' ? null : candidatePreferred);
    const mediaLocalOnly = resolvedImageParts.length > 0 && cfg?.mediaStorage?.blockMediaToCloudApi !== false;
    const smart = selectSmartComputeStrategy({
      instruction: mediaLocalOnly ? `${cleanText} (local privacy only)` : cleanText,
      roster,
      aiPool: this.aiPool,
      preferredLead: effectivePreferred,
      workflowPolicy: workflowOverride?.hardwarePolicy || previewWf?.hardwarePolicy || null,
      hasMedia: resolvedImageParts.length > 0,
      needsVision: resolvedImageParts.length > 0
    });
    if (mediaLocalOnly && smart?.intent) {
      smart.intent.wantsLocalPrivacy = true;
    }
    if (smart.visionUnavailable && !smart.leadAi) {
      throw new Error(smart.reason || VISION_MODEL_MISSING_HINT);
    }
    const skipBrainOverride = Boolean(
      explicitPin ||
      smart.intent?.wantsImageGen ||
      smart.intent?.wantsVideoGen ||
      smart.intent?.wantsAndroidGemini ||
      smart.intent?.wantsWebAi ||
      smart.intent?.explicitCli ||
      smart.intent?.wantsOnlineModel ||
      smart.intent?.wantsStrata ||
      resolvedImageParts.length > 0
    );
    const brainPick = !skipBrainOverride
      ? resolvePreferredBrainLead({
          orchestratorBrain: activeBrainState?.resolved || null,
          roster,
          explicitPin,
          preferredLead: candidatePreferred,
          needsVision: resolvedImageParts.length > 0
        })
      : { leadAi: null, reason: '', isBrain: false };
    const usingOrchestratorBrain = Boolean(brainPick?.isBrain && brainPick?.leadAi);
    const chosenLead = usingOrchestratorBrain
      ? brainPick.leadAi
      : (smart.leadAi || this.pickDefaultLeadAi(roster, effectivePreferred));
    if (!chosenLead) {
      throw new Error('Chưa có máy nào đang bật Local AI (Ollama), External API Pool hoặc AI CLI. Hãy bật Ollama hoặc thêm API Key!');
    }
    const chosenNodeMeta = roster.find((r) => r.nodeId === chosenLead.nodeId);
    if (
      !explicitPin &&
      !usingOrchestratorBrain &&
      chosenLead.engine === 'local-ai' &&
      chosenNodeMeta?.preferredLocalEngine === 'strata' &&
      chosenNodeMeta?.strataAvailable &&
      !/\b(ollama|basalt|magnitude)\b/i.test(cleanText)
    ) {
      chosenLead.engine = 'strata';
      chosenLead.model = chosenNodeMeta.strataModels?.[0] || 'auto';
    } else if (
      !explicitPin &&
      chosenLead.engine === 'local-ai' &&
      chosenNodeMeta?.preferredLocalEngine === 'basalt' &&
      chosenNodeMeta?.basaltAvailable &&
      !/\b(ollama|strata|magnitude)\b/i.test(cleanText)
    ) {
      chosenLead.engine = 'basalt';
      chosenLead.model = chosenNodeMeta.basaltModels?.[0] || 'auto';
    } else if (
      !explicitPin &&
      chosenLead.engine === 'local-ai' &&
      chosenNodeMeta?.preferredLocalEngine === 'magnitude' &&
      chosenNodeMeta?.magnitudeAvailable &&
      !/\b(ollama|strata|basalt)\b/i.test(cleanText)
    ) {
      chosenLead.engine = 'magnitude';
      chosenLead.model = chosenNodeMeta.magnitudeModels?.[0] || 'auto';
    }

    // Dynamic Task-Based Model Auto-Switching / Benchmark-Driven Rotation for Local AI!
    // Skip auto-switching whenever the user explicitly pinned a model or Orchestrator Brain is active.
    let autoSwitchNote = '';
    if (chosenLead.engine === 'local-ai' && !explicitPin && !usingOrchestratorBrain && this.getConfig()?.autoModelSwitch !== false && this.switchNodeModel) {
      let targetNodeId = chosenLead.nodeId;
      let targetNodeName = chosenLead.nodeName;
      let targetModel = chosenLead.model;
      let shouldSwitch = false;
      let switchReason = '';
      let switchCategory = 'fast_chat';
      const fromModel = chosenLead.model || '';
      const fromNodeId = chosenLead.nodeId;
      const fromNodeName = chosenLead.nodeName;

      if (this.modelLab && typeof this.modelLab.selectOptimalLocalModelForTask === 'function') {
        const labPick = this.modelLab.selectOptimalLocalModelForTask({
          instruction: cleanText,
          roster: explicitPin ? roster.filter((r) => r.nodeId === chosenLead.nodeId) : roster,
          preferredNodeId: chosenLead.nodeId
        });
        if (labPick.enabled && labPick.recommended?.model) {
          switchCategory = labPick.category || 'fast_chat';
          const rec = labPick.recommended;
          const nodeChanged = rec.nodeId && rec.nodeId !== chosenLead.nodeId;
          if (nodeChanged || rec.shouldSwitch) {
            targetNodeId = rec.nodeId || chosenLead.nodeId;
            targetNodeName = rec.nodeName || chosenLead.nodeName;
            targetModel = rec.model;
            shouldSwitch = true;
            switchReason = rec.reason || `Xoay sang ${rec.model} trên ${targetNodeName}`;
          }
        }
      } else {
        const leadNode = roster.find((r) => r.nodeId === chosenLead.nodeId);
        if (leadNode && (leadNode.models?.length || 0) >= 2) {
          const match = pickBestModelForTask(cleanText, leadNode.models, chosenLead.model || leadNode.activeModel);
          if (match.shouldSwitch && match.recommendedModel) {
            targetModel = match.recommendedModel;
            shouldSwitch = true;
            switchReason = match.reason;
            switchCategory = match.category || 'fast_chat';
          }
        }
      }

      if (shouldSwitch && targetModel) {
        const swFlow = this.matrix?.beginFlow({
          fromNodeId,
          fromNodeName,
          toNodeId: targetNodeId,
          toNodeName: targetNodeName,
          actionType: 'switch-model',
          actionLabel: `Xoay model → ${targetModel}`,
          engine: 'local-ai',
          model: targetModel,
          detail: switchReason
        });
        try {
          await this.switchNodeModel({ targetNodeId, model: targetModel, persistDefault: false });
          chosenLead.nodeId = targetNodeId;
          chosenLead.nodeName = targetNodeName;
          chosenLead.model = targetModel;
          const targetRosterNode = roster.find((r) => r.nodeId === targetNodeId);
          if (targetRosterNode) targetRosterNode.activeModel = targetModel;
          autoSwitchNote = ` • 🎛️ ${switchReason}`;
          this.modelLab?.recordRotation?.({
            category: switchCategory,
            fromNodeId,
            fromNodeName,
            toNodeId: targetNodeId,
            toNodeName: targetNodeName,
            fromModel,
            toModel: targetModel,
            reason: switchReason,
            trigger: 'swarm-auto'
          });
          this.matrix?.endFlow(swFlow, { status: 'done', model: targetModel });
        } catch (swErr) {
          this.matrix?.endFlow(swFlow, { status: 'error', detail: swErr.message });
        } finally {
          this.matrix?.endFlow(swFlow, { status: 'error', detail: 'Xoay model kết thúc bất thường' });
        }
      }
    }
    const forceDelegateEval = evaluateForceDelegateGuard(rawText, { roster, fallbackNode: chosenLead });
    const finalRoutingReason = `${usingOrchestratorBrain ? brainPick.reason : smart.reason}${autoSwitchNote}`;
    const isDirectComfyMedia = !forceDelegateEval.forceDelegate && mode !== 'swarm' && chosenLead?.engine === 'image-gen';
    const effectiveMode = forceDelegateEval.forceDelegate
      ? 'swarm'
      : ((mode === 'direct' || isDirectComfyMedia || (chatIntent.shouldSkipPlanner && !smart.intent?.wantsImageGen && !smart.intent?.wantsVideoGen && !smart.intent?.wantsAndroidGemini))
          ? 'direct'
          : mode);

    let resolvedHostId = hostNodeId || '';
    let resolvedProjectId = projectId || '';
    let resolvedProjectName = '';
    let resolvedProjectShortName = '';
    let resolvedNodeName = '';
    let resolvedProjectPath = '';

    // Locate project metadata early so conversation records cache human-readable project & node names
    if (projectId) {
      const searchNodes = allNodes.length > 0 ? allNodes : roster;
      for (const n of searchNodes) {
        const found = (n.projects || []).find((p) => p.id === projectId || p.name === projectId);
        if (found && (!hostNodeId || hostNodeId === n.nodeId)) {
          resolvedHostId = n.nodeId;
          resolvedProjectId = found.id;
          resolvedNodeName = n.nodeName || '';
          resolvedProjectShortName = found.name || found.id;
          resolvedProjectName = `${n.nodeName} / ${found.name}`;
          resolvedProjectPath = found.path || '';
          break;
        }
      }
    }

    // Resolve or create isolated conversation thread for this Project / Workspace & Profile
    const resolvedProfileSlug = normalizeProfileSlug(profileSlug || memoryProfile || 'default') || 'default';
    const activeConv = this.resolveOrCreateConversation({
      conversationId,
      hostNodeId: resolvedHostId,
      projectId: resolvedProjectId,
      projectName: resolvedProjectShortName,
      nodeName: resolvedNodeName,
      profileSlug: resolvedProfileSlug,
      profileId: resolvedProfileSlug
    });
    const activeConvId = activeConv.id;
    let convMetaDirty = false;
    if (resolvedProjectShortName && !activeConv.projectName) {
      activeConv.projectName = resolvedProjectShortName;
      convMetaDirty = true;
    }
    if (resolvedNodeName && !activeConv.nodeName) {
      activeConv.nodeName = resolvedNodeName;
      convMetaDirty = true;
    }

    const existingCountInConv = this.chatMessages.filter((m) => (m.conversationId || DEFAULT_CONVERSATION_ID) === activeConvId && m.role === 'user').length;
    if (!activeConv.titleLockedByUser) {
      const candidateTitle = buildCleanHeuristicTitle(cleanText, { maxLen: 56 });
      const shouldSetInstant = candidateTitle && (
        (existingCountInConv === 0 && isGenericConversationTitle(activeConv.title))
        || (isLowInfoTitle(activeConv.title) && !isLowInfoTitle(candidateTitle))
      );
      if (shouldSetInstant && candidateTitle !== activeConv.title) {
        activeConv.title = candidateTitle;
        activeConv.titleSource = 'auto-heuristic';
        activeConv.titleUpdatedAt = new Date().toISOString();
        convMetaDirty = true;
      }
    }
    if (convMetaDirty) {
      saveJsonArray(this.conversationsPath, this.conversations, 200);
    }

    const cleanMemoryProfile = resolvedProfileSlug;
    // Record user message in chat (scoped strictly to activeConvId)
    const userMsg = this.appendChat({
      conversationId: activeConvId,
      profileSlug: resolvedProfileSlug,
      role: 'user',
      sender,
      text: displayText,
      attachments: cleanAttachments,
      meta: { mode, leadAi: chosenLead, routingReason: finalRoutingReason, hostNodeId: resolvedHostId, projectId: resolvedProjectId, swarmId: targetSwarmId, profileSlug: resolvedProfileSlug, memoryProfile: cleanMemoryProfile }
    });

    const jobId = `swarm-${crypto.randomBytes(5).toString('hex')}`;

    const projectKey = (resolvedHostId && resolvedProjectId)
      ? makeWorkspaceKey(resolvedHostId, resolvedProjectId)
      : '__global__';
    const baseWf = this.workflowEngine
      ? this.workflowEngine.getProfile(projectKey)
      : buildDefaultWorkflowProfile('hardware-optimal', projectKey, resolvedProjectName);
    const wfMerged = workflowOverride && typeof workflowOverride === 'object'
      ? {
          ...baseWf,
          ...workflowOverride,
          hardwarePolicy: {
            ...baseWf.hardwarePolicy,
            ...(workflowOverride.hardwarePolicy || {})
          }
        }
      : baseWf;

    const wfStages = [
      { id: 'intake', label: 'Tiếp nhận', status: 'done' },
      { id: 'plan', label: 'Lập kế hoạch DAG', status: effectiveMode === 'direct' ? 'skipped' : 'pending' },
      { id: 'execute', label: 'Thực thi các Wave', status: 'pending' },
      ...(wfMerged.autoReviewStage ? [{ id: 'review', label: 'Review kiểm tra', status: 'pending' }] : []),
      { id: 'sync', label: 'Đồng bộ file', status: 'pending' },
      ...(wfMerged.autoVerify ? [{ id: 'verify', label: 'Xác minh (Verify)', status: 'pending' }] : []),
      { id: 'done', label: 'Hoàn tất', status: 'pending' }
    ];

    const job = {
      id: jobId,
      swarmId: targetSwarmId,
      memoryProfile: cleanMemoryProfile,
      conversationId: activeConvId,
      userMessageId: userMsg?.id || '',
      mode: effectiveMode,
      forceDelegate: forceDelegateEval.forceDelegate,
      forcedShellPlan: forceDelegateEval.forceDelegate
        ? { mode: 'delegate', planSummary: forceDelegateEval.reason, subtasks: forceDelegateEval.suggestedSubtasks, verifyCommand: '' }
        : null,
      explicitPin: Boolean(explicitPin),
      sender,
      sourceType: String(sourceType || '').trim() || (String(sender || '').includes('Daily Task') ? 'daily_task' : 'chat_ai'),
      taskLabel: String(taskLabel || '').trim().slice(0, 80) || String(sender || '').replace(/^📅\s*Daily Task:\s*/i, '').trim().slice(0, 64),
      instruction: cleanText,
      attachments: cleanAttachments,
      imageParts: resolvedImageParts,
      leadAi: chosenLead,
      routingReason: finalRoutingReason,
      recommendedWorkerEngine: smart.recommendedWorkerEngine,
      intent: smart.intent,
      hostNodeId: resolvedHostId,
      projectId: resolvedProjectId,
      projectName: resolvedProjectName,
      projectPath: resolvedProjectPath,
      nasFolder: String(nasFolder || '').trim(),
      nasContext: null,
      nasOutputInfo: null,
      workflow: {
        projectKey,
        presetId: wfMerged.presetId || 'hardware-optimal',
        presetName: wfMerged.name || '⚡ Tối ưu phần cứng tự động',
        hardwarePolicy: wfMerged.hardwarePolicy,
        stagesConfig: wfMerged.stages || [],
        fileLocking: wfMerged.fileLocking !== false,
        autoReviewStage: Boolean(wfMerged.autoReviewStage),
        autoVerify: wfMerged.autoVerify !== false,
        verifyCommand: wfMerged.verifyCommand || '',
        maxRetries: Number(wfMerged.maxRetries ?? 1) || 0,
        customInstructions: wfMerged.customInstructions || '',
        stages: wfStages,
        waves: [],
        fileLocks: [],
        retriesCount: 0,
        cancelled: false
      },
      allianceRequest: {
        requested: Boolean(requestAlliance),
        scope: String(allianceScope || ''),
        groupId: String(allianceGroupId || '')
      },
      allianceReport: null,
      callback: callback && typeof callback === 'object' ? { ...callback } : null,
      reviewSummary: '',
      status: effectiveMode === 'direct' ? 'running' : 'planning',
      planSummary: '',
      subtasks: [],
      appliedFiles: [],
      verifyOutput: '',
      git: null,
      finalSummary: '',
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null
    };

    this.jobs.unshift(job);
    this.saveJobs();
    await this._pouwStart(job);

    const assistantMsg = this.appendChat({
      conversationId: activeConvId,
      profileSlug: resolvedProfileSlug,
      role: 'assistant',
      sender: `🧠 ${chosenLead.nodeName} (${['local-ai', 'splash', 'omlx', 'strata', 'basalt', 'magnitude'].includes(chosenLead.engine) ? chosenLead.model : chosenLead.engine})`,
      text: effectiveMode === 'direct'
        ? `🧭 *${finalRoutingReason}*\n⏳ Đang suy nghĩ...`
        : `🧭 **Tự điều phối (${job.workflow.presetName}):** ${finalRoutingReason}\n🧠 Đang phân tích yêu cầu và lập đồ thị công việc (DAG) tối ưu phần cứng...`,
      jobId,
      meta: { status: job.status, routingReason: finalRoutingReason, workflowPreset: job.workflow.presetName }
    });
    job.assistantMessageId = assistantMsg?.id || '';
    this.saveJobs();

    // Run asynchronously so Mobile & Web UI receive live streaming status updates!
    this.activeJobIds.add(job.id);
    this.executeJobAsync(job, roster, nodes)
      .catch((err) => {
        if (this.cancelledJobs.has(job.id) || job.status === 'cancelled' || err?.code === 'JOB_CANCELLED') return;
        job.status = 'error';
        job.error = err.message || 'Lỗi điều phối AI';
        this._pouwFail(job, job.error);
        job.finishedAt = new Date().toISOString();
        this._setWorkflowStage(job, 'done', 'error', job.error);
        this.saveJobs();
        this.updateChatByJobId(jobId, {
          text: `❌ Lỗi: ${job.error}`,
          meta: { status: 'error' }
        });
        try {
          this.learningSignals?.recordInteraction({
            conversationId: job.conversationId,
            messageId: job.assistantMessageId || '',
            nodeId: job.leadAi?.nodeId || '',
            engine: job.leadAi?.engine || 'local-ai',
            model: job.leadAi?.model || '',
            numCtx: Number(cfg.ollamaNumCtx) || 0,
            latencyMs: Math.max(0, Date.now() - new Date(job.startedAt).getTime()),
            escalated: Boolean(job.escalatedFrom),
            error: job.error,
            promptExcerpt: job.instruction,
            replyExcerpt: ''
          });
        } catch {}
        try { this.onJobFinished?.(job); } catch {}
      })
      .finally(() => {
        this.activeJobIds.delete(job.id);
      });

    return { ok: true, userMsg, assistantMsg, job, conversation: activeConv };
  }

  async executeJobAsync(job, roster, rawNodes = null) {
    const jobAbort = new AbortController();
    this._jobAbortControllers.set(job.id, jobAbort);
    try {
      return await this._runExecuteJobAsync(job, roster, rawNodes, jobAbort);
    } catch (err) {
      if (this.cancelledJobs.has(job.id) || job.status === 'cancelled' || jobAbort.signal.aborted || err?.code === 'JOB_CANCELLED') {
        return;
      }
      throw err;
    } finally {
      this._jobAbortControllers.delete(job.id);
      const activeSts = new Set(['planning', 'running', 'reviewing', 'syncing', 'verifying']);
      const termSts = new Set(['done', 'warning', 'error', 'failed', 'cancelled']);
      if (
        !this.cancelledJobs.has(job.id)
        && activeSts.has(String(job.status || ''))
        && Array.isArray(job.subtasks)
        && job.subtasks.length > 0
        && job.subtasks.every((s) => s && termSts.has(String(s.status || '')))
      ) {
        const doneCnt = job.subtasks.filter((s) => s.status === 'done').length;
        const warnCnt = job.subtasks.filter((s) => s.status === 'warning').length;
        const errCnt = job.subtasks.filter((s) => s.status === 'error' || s.status === 'failed').length;
        const reconciled = doneCnt === 0 && warnCnt === 0 && errCnt > 0
          ? 'error'
          : (errCnt > 0 || warnCnt > 0 ? 'warning' : 'done');
        job.status = reconciled;
        job.finishedAt = job.finishedAt || new Date().toISOString();
        this._setWorkflowStage(job, 'done', reconciled === 'error' ? 'error' : 'done');
        try { this.saveJobs(); } catch {}
        try { this.updateChatByJobId(job.id, { meta: { status: reconciled, steps: job.progressSteps || [], downloads: job.downloads || [] } }); } catch {}
      }
    }
  }

  async _runExecuteJobAsync(job, roster, rawNodes = null, jobAbort = null) {
    const cfg = this.getConfig();
    const historyWindow = Math.max(2, Math.min(120, Number(cfg.chatContextMessages) || 32));
    const wf = job.workflow || {
      presetId: 'hardware-optimal',
      presetName: '⚡ Tối ưu phần cứng tự động',
      hardwarePolicy: { mode: 'auto', maxParallelTotal: 4, maxParallelPerGpuNode: 1, minFreeVramGb: 1.0, thermalThrottleTempC: 85, preferLoadedModel: true, allowCloudFallback: true },
      stagesConfig: [],
      fileLocking: true,
      autoReviewStage: false,
      autoVerify: true,
      verifyCommand: '',
      maxRetries: 1,
      customInstructions: '',
      stages: [],
      waves: [],
      fileLocks: [],
      retriesCount: 0,
      cancelled: false
    };

    // 0. Auto-resolve & hydrate NAS Folder if user named a folder or picked one in Chat!
    let nasHydrated = null;
    if (this.cloudHub && typeof this.cloudHub.resolveNasFolderFromPrompt === 'function') {
      try {
        const matched = await this.cloudHub.resolveNasFolderFromPrompt(job.instruction, { explicitFolder: job.nasFolder || '' });
        if (matched) {
          this.updateChatByJobId(job.id, {
            text: `🗄️ Đang lấy dữ liệu từ thư mục NAS \`${matched.folderName}\` (\`${matched.nasFolderPath}\`) cho AI...`,
            meta: { status: job.status }
          });
          nasHydrated = await this.cloudHub.hydrateNasFolderForAiTask({
            drive: matched.drive,
            folderName: matched.folderName,
            nasFolderPath: matched.nasFolderPath,
            jobId: job.id
          });
          job.nasContext = {
            driveId: nasHydrated.driveId,
            driveName: nasHydrated.driveName,
            folderName: nasHydrated.folderName,
            nasFolderPath: nasHydrated.nasFolderPath,
            localDir: nasHydrated.localDir,
            totalFiles: nasHydrated.totalFiles,
            totalBytes: nasHydrated.totalBytes,
            downloadedCount: nasHydrated.downloadedCount
          };
          this.saveJobs();
        }
      } catch (err) {
        this.postBusMessage({ from: 'orchestrator', content: `⚠️ Không thể tải folder NAS: ${err.message}` });
      }
    }

    const buildNasContextPromptBlock = (hyd) => {
      if (!hyd) return '';
      const manifestLines = (hyd.manifest || []).slice(0, 60).map((m) =>
        `- ${m.relPath} (${(m.size / 1024).toFixed(1)} KB${m.downloaded ? `, local: ${m.localPath}` : `, chưa tải: ${m.reason || ''}`})`
      );
      const textBlocks = (hyd.filesContext || []).map((f) =>
        `--- NAS FILE: ${f.path} ---\n${String(f.content || '').slice(0, 12000)}`
      );
      return [
        `## Dữ liệu từ thư mục NAS "${hyd.folderName}" (${hyd.nasFolderPath} trên ${hyd.driveName}):`,
        `- Tổng số file: ${hyd.totalFiles} • Thư mục đã tải sẵn cục bộ: \`${hyd.localDir}\``,
        manifestLines.length > 0 ? `- Danh sách file:\n${manifestLines.join('\n')}` : '',
        textBlocks.length > 0 ? `\nNội dung các file văn bản/code trong folder:\n${textBlocks.join('\n\n')}` : ''
      ].filter(Boolean).join('\n');
    };

    const jobWorkspaceKey = makeWorkspaceKey(job.hostNodeId, job.projectId);
    let matrixSummaryForPrompt = '';
    if (this.localAiSkills && jobWorkspaceKey && jobWorkspaceKey !== '__global__' && job.projectId) {
      try {
        const prof = this.localAiSkills.getProjectProfile(jobWorkspaceKey);
        if (prof.includeMatrixInPrompt && !prof.cachedMatrixSummary) {
          const resolvedProjHost = this.resolveTarget(job.hostNodeId, job.projectId);
          if (resolvedProjHost?.isSelf) {
            const cfgProj = (this.getConfig?.()?.projects || []).find((p) => p.id === job.projectId || p.name === job.projectId);
            if (cfgProj?.path && fs.existsSync(cfgProj.path)) {
              const mx = analyzeProjectDependencyMatrix(cfgProj.path);
              matrixSummaryForPrompt = mx.promptSummary || '';
              if (matrixSummaryForPrompt) {
                this.localAiSkills.updateCachedMatrixSummary(jobWorkspaceKey, matrixSummaryForPrompt);
              }
            }
          }
        }
      } catch {}
    }
    let activeProfile = null;
    if (this.centralMemoryProfiles) {
      try {
        activeProfile = this.centralMemoryProfiles.resolveProfileForRequest({
          explicitSlug: job.memoryProfile || '',
          project: job.projectId || ''
        });
      } catch {
        activeProfile = this.centralMemoryProfiles.getProfile('default');
      }
    }
    const profileCapabilitiesHint = activeProfile
      ? buildProfileCapabilityPrompt(activeProfile, { instruction: job.instruction, maxChars: 4800 })
      : '';
    const baseSkillsRulesHint = this.localAiSkills
      ? this.localAiSkills.buildPromptContext({
          instruction: job.instruction,
          workspaceKey: jobWorkspaceKey,
          matrixSummary: matrixSummaryForPrompt
        })
      : '';
    const skillsRulesHint = [profileCapabilitiesHint, baseSkillsRulesHint].filter(Boolean).join('\n\n');
    const baseEffectiveHarness = this.localAiSkills && typeof this.localAiSkills.getEffectiveHarness === 'function'
      ? this.localAiSkills.getEffectiveHarness(jobWorkspaceKey)
      : null;
    const effectiveHarness = mergeProfileHarness(baseEffectiveHarness, activeProfile);

    // 0B. Instant Fast-Path: Direct Ollama / Hugging Face GGUF Pull (skips slow 1-2 min LLM planning!)
    const pullIntent = parseDirectOllamaPullIntent(job.instruction);
    if (pullIntent?.matched) {
      const instrLower = String(job.instruction || '').toLowerCase();
      const ollamaNodes = roster.filter((r) => r && r.ollamaAvailable);
      const explicitNode = ollamaNodes.find((r) => r.nodeName && instrLower.includes(String(r.nodeName).toLowerCase()));
      const leadOllama = job.leadAi?.nodeId ? ollamaNodes.find((r) => r.nodeId === job.leadAi.nodeId) : null;
      const bestVramNode = [...ollamaNodes].sort((a, b) => ((Number(b.vramGb) || 0) - (Number(a.vramGb) || 0)) || ((b.isSelf ? 1 : 0) - (a.isSelf ? 1 : 0)))[0];
      const targetOllama = explicitNode || leadOllama || bestVramNode;

      if (!targetOllama) {
        const msg = '⚠️ Chưa thấy máy nào trong mạng đang bật Ollama (:11434) để tải model.';
        job.status = 'error';
        job.error = msg;
        job.finishedAt = new Date().toISOString();
        this._pouwFail(job, msg);
        this._setWorkflowStage(job, 'done', 'error', msg);
        this.saveJobs();
        this.updateChatByJobId(job.id, { text: msg, meta: { status: 'error' } });
        return;
      }

      job.status = 'running';
      job.planSummary = `Tải model vào Ollama trên ${targetOllama.nodeName}`;
      this._setWorkflowStage(job, 'plan', 'done', 'Fast-path tải Ollama');
      this._setWorkflowStage(job, 'execute', 'running', targetOllama.nodeName);
      this.pushJobStep(job, 'pull-check', '🔍 Kiểm tra tương thích & quant phù hợp VRAM', 'running', `${targetOllama.nodeName} • ${targetOllama.vramGb || 0}GB VRAM`);
      this.saveJobs();
      this.updateChatByJobId(job.id, {
        text: `🔍 Đang kiểm tra model \`${pullIntent.rawRef}\` cho Ollama trên **${targetOllama.nodeName}** (${targetOllama.vramGb || 0} GB VRAM)...`,
        meta: { status: 'running', steps: job.progressSteps, downloads: job.downloads || [] }
      });

      let finalPullRef = pullIntent.rawRef;
      let pickedNote = '';
      if (pullIntent.needsSearch) {
        this.updateChatByJobId(job.id, {
          text: `🔎 Đang tìm bản GGUF hợp chuẩn Ollama cho **${pullIntent.searchQuery}**${pullIntent.preferredQuant ? ` (${pullIntent.preferredQuant})` : ''} trên Hugging Face...`,
          meta: { status: 'running', steps: job.progressSteps, downloads: job.downloads || [] }
        });
        const sr = await searchHuggingFaceGgufModels(pullIntent.searchQuery, {
          preferredQuant: pullIntent.preferredQuant || '',
          targetVramGb: targetOllama.vramGb || 0,
          signal: jobAbort?.signal || null
        });
        if (!sr.ok) {
          this.pushJobStep(job, 'pull-check', '🔍 Tìm & kiểm tra model Hugging Face / Ollama', 'error', sr.reason);
          job.status = 'error';
          job.error = sr.reason;
          const sugList = (sr.suggestions || []).map((id) => `- \`hf.co/${id}${pullIntent.preferredQuant ? `:${pullIntent.preferredQuant}` : ''}\``).join('\n');
          job.finalSummary = [
            `❌ **Không tìm được bản cài đặt trực tiếp cho \`${pullIntent.rawRef}\`:**`,
            sr.reason,
            sugList ? `\nGợi ý repo gần nhất đã tìm thấy:\n${sugList}` : '',
            '',
            '💡 Anh có thể dán link Hugging Face GGUF đơn cụ thể (vd: `hf.co/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_XL` hoặc `ollama pull qwen4:35b-a3b`).'
          ].filter(Boolean).join('\n');
          job.finishedAt = new Date().toISOString();
          this._setWorkflowStage(job, 'execute', 'error', sr.reason);
          this._setWorkflowStage(job, 'done', 'error', sr.reason);
          this.saveJobs();
          this.updateChatByJobId(job.id, { text: job.finalSummary, meta: { status: 'error', steps: job.progressSteps } });
          return;
        }
        finalPullRef = sr.pullRef;
        const notes = [];
        if (sr.autoPicked) {
          notes.push(`tự chọn bản **${sr.tag}**${sr.sizeGb ? ` • ${sr.sizeGb} GB` : ''} vừa VRAM ${targetOllama.vramGb || 0} GB`);
        } else if (sr.sizeGb) {
          notes.push(`${sr.sizeGb} GB`);
        }
        if (Array.isArray(sr.skippedNotes) && sr.skippedNotes.length > 0) {
          notes.push(sr.skippedNotes[0]);
        }
        if (notes.length > 0) pickedNote = ` (${notes.join(' • ')})`;
      } else if (pullIntent.isHuggingFace) {
        const val = await validateAndNormalizeHuggingFacePullRef(pullIntent.rawRef, {
          targetVramGb: targetOllama.vramGb || 0,
          signal: jobAbort?.signal || null
        });
        if (!val.ok) {
          this.pushJobStep(job, 'pull-check', '🔍 Kiểm tra tương thích Hugging Face / Ollama', 'error', val.reason);
          job.status = 'error';
          job.error = val.reason;
          job.finalSummary = [
            `❌ **Không thể tải trực tiếp \`${pullIntent.rawRef}\` vào Ollama:**`,
            val.reason,
            '',
            '💡 Hãy gửi lại link hoặc tên repo Hugging Face có file **GGUF đơn** (vd: `hf.co/bartowski/Qwen4-35B-A3B-GGUF:IQ2_XS` hoặc `hf.co/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_XL`), TunLink sẽ kéo thẳng về Ollama kèm thanh tiến trình ngay lập tức.'
          ].join('\n');
          job.finishedAt = new Date().toISOString();
          this._setWorkflowStage(job, 'execute', 'error', val.reason);
          this._setWorkflowStage(job, 'done', 'error', val.reason);
          this.saveJobs();
          this.updateChatByJobId(job.id, { text: job.finalSummary, meta: { status: 'error', steps: job.progressSteps } });
          return;
        }
        finalPullRef = val.pullRef;
        if (val.autoPicked) {
          pickedNote = ` (tự chọn bản **${val.tag}**${val.sizeGb ? ` • ${val.sizeGb} GB` : ''} vừa VRAM ${targetOllama.vramGb || 0} GB)`;
        } else if (val.sizeGb) {
          pickedNote = ` (${val.sizeGb} GB)`;
        }
      }

      this.pushJobStep(job, 'pull-check', '🔍 Kiểm tra tương thích & quant', 'done', finalPullRef);
      this.pushJobStep(job, 'pull-exec', `📦 Đang tải ${finalPullRef} vào Ollama`, 'running', targetOllama.nodeName);
      this.saveJobs();
      this.updateChatByJobId(job.id, {
        text: `📦 Đang tải \`${finalPullRef}\`${pickedNote} vào **Ollama** trên **${targetOllama.nodeName}** — theo dõi thanh tiến trình trực tiếp bên dưới...`,
        meta: { status: 'running', steps: job.progressSteps, downloads: job.downloads || [] }
      });

      let lastChatDlUpdateAt = 0;
      const pullRes = await this._pullModelOnTargetNode({
        job,
        targetOllama,
        finalPullRef,
        jobAbort,
        onDownload: (dl) => {
          if (!this.cancelledJobs.has(job.id) && !jobAbort?.signal?.aborted) {
            this.upsertJobDownload(job, dl);
            if (dl.detail) {
              this.pushJobStep(job, 'pull-exec', `📦 Đang tải ${finalPullRef} vào Ollama`, dl.status === 'done' ? 'done' : 'running', `${dl.percent !== null ? `${dl.percent}% • ` : ''}${dl.detail}`);
              const nowMs = Date.now();
              if (dl.status === 'downloading' && nowMs - lastChatDlUpdateAt >= 2000) {
                lastChatDlUpdateAt = nowMs;
                this.updateChatByJobId(job.id, {
                  text: `📦 Đang tải \`${finalPullRef}\`${pickedNote} vào **Ollama** trên **${targetOllama.nodeName}** (${dl.percent !== null ? `${dl.percent}% • ` : ''}${dl.detail})`,
                  meta: { status: 'running', steps: job.progressSteps, downloads: job.downloads || [] }
                });
              }
            }
          }
        }
      });

      this.pushJobStep(job, 'pull-exec', `📦 Tải ${finalPullRef} vào Ollama`, 'done', `${(pullRes.durationMs / 1000).toFixed(1)}s`);
      this._setWorkflowStage(job, 'execute', 'done', finalPullRef);
      this._setWorkflowStage(job, 'sync', 'skipped');
      this._setWorkflowStage(job, 'verify', 'skipped');
      this._setWorkflowStage(job, 'done', 'done');
      job.status = 'done';
      job.finalSummary = `✅ **Đã tải xong model vào Ollama trên ${targetOllama.nodeName}!**\n\n- **Model:** \`${finalPullRef}\`${pickedNote}\n- **Thời gian tải:** ${(pullRes.durationMs / 1000).toFixed(1)} giây\n\nAnh có thể chọn ngay \`${finalPullRef}\` trong danh sách model trên **${targetOllama.nodeName}** để chat luôn.`;
      job.finishedAt = new Date().toISOString();
      this.saveJobs();
      this.updateChatByJobId(job.id, {
        text: job.finalSummary,
        meta: { status: 'done', steps: job.progressSteps, downloads: job.downloads || [] }
      });
      this.scheduleAutoTitleConversation(job.conversationId, { leadAi: job.leadAi, roster });
      try { this.onJobFinished?.(job); } catch {}
      return;
    }

    // 1. Direct Chat Mode (fast 1-on-1 reply from chosen AI — isolated to job.conversationId!)
    if (job.mode === 'direct') {
      this._setWorkflowStage(job, 'execute', 'running');
      const workspaceKey = makeWorkspaceKey(job.hostNodeId, job.projectId);
      let allianceFallbackNote = '';

      // Optional Secure Alliance Assistance (ONLY when explicitly requested, project checkbox ticked ON, AND job contains ZERO private media!)
      const hasJobMedia = (Array.isArray(job.attachments) && job.attachments.length > 0) || (Array.isArray(job.imageParts) && job.imageParts.length > 0);
      if (job.allianceRequest?.requested && hasJobMedia) {
        allianceFallbackNote = '> 🛡️ *Bảo mật nội bộ: Không gửi ảnh/video sang Liên minh Swarm hoặc Nhóm bạn — đang xử lý trực tiếp trên máy AI của bạn.*\n\n';
      } else if (job.allianceRequest?.requested && this.swarmAlliance) {
        const allyRes = await this.swarmAlliance.requestProjectAssistance({
          workspaceKey,
          projectName: job.projectName || '',
          projectPath: job.projectPath || '',
          prompt: job.instruction,
          scope: job.allianceRequest.scope || '',
          groupId: job.allianceRequest.groupId || ''
        });
        if (allyRes.ok) {
          const shieldTag = allyRes.redactedCount > 0 ? ` • 🛡️ Đã tự động ẩn ${allyRes.redactedCount} chuỗi nhạy cảm` : ' • 🛡️ Đã quét bảo mật';
          const header = `> 🤝 **Hỗ trợ từ Liên minh Swarm**: \`${allyRes.peerName}\` (${allyRes.modelName}) • ${allyRes.networkLabel}${shieldTag}\n\n`;
          const finalText = header + allyRes.output;
          job.status = 'done';
          job.allianceReport = allyRes;
          job.finalSummary = finalText;
          job.finishedAt = new Date().toISOString();
          this.saveJobs();
          this.updateChatByJobId(job.id, { text: finalText, meta: { status: 'done', allianceReport: allyRes } });
          this.scheduleAutoTitleConversation(job.conversationId, { leadAi: job.leadAi, roster });
          try { this.onJobFinished?.(job); } catch {}
          return;
        }
        allianceFallbackNote = `> ℹ️ *Không thể gọi Liên minh (${allyRes.error}) — đã tự động xử lý an toàn bằng AI cục bộ của bạn.*\n\n`;
      }

      const targetConvId = job.conversationId || DEFAULT_CONVERSATION_ID;
      const recentContext = this.getActiveContextMessages(targetConvId, { excludeJobId: job.id, excludeMessageId: job.userMessageId || '', limit: historyWindow })
        .map((m) => ({ role: m.role, content: String(m.text || '').slice(0, 4000) }));

      const cloudHint = this.cloudHub
        ? this.cloudHub.getSummaryForAiPrompt({
            nodeId: job.leadAi.nodeId,
            nodeName: job.leadAi.nodeName,
            engine: job.leadAi.engine,
            model: job.leadAi.model
          })
        : '';
      const vmOverview = this.getVmClusterOverview ? await this.getVmClusterOverview().catch(() => null) : null;
      const vmHint = buildVmSummaryForAiPrompt(vmOverview);
      const toolsStatus = this.getToolsStatus ? await this.getToolsStatus().catch(() => null) : null;
      const toolsHint = buildInstalledToolsPromptBlock(toolsStatus);
      const guideHint = buildGuideContextForAiPrompt(job.instruction);
      const incidentHint = buildWorklogIncidentPromptBlock(this.worklog);
      const authOtpHint = buildAuthOtpPromptBlock(this.aiPool, this.cloudHub);
      const nasPromptBlock = buildNasContextPromptBlock(nasHydrated);
      let memoryHint = '';
      let identityHotHeader = '';
      let directMemoryInjected = false;
      const leadCtxWindow = inferContextWindowForLead({ leadAi: job.leadAi, roster, config: cfg });
      if (this.brainHub) {
        try {
          const bSlug = activeProfile?.slug || job.memoryProfile || 'default';
          const bBundle = await this.brainHub.buildBrainPromptBundle(bSlug, { instruction: job.instruction, maxChars: 3600 });
          identityHotHeader = bBundle.identityHeader || '';
          if (bBundle.capabilitiesText) memoryHint = bBundle.capabilitiesText;
        } catch {}
      }
      if (this.centralMemoryProfiles && activeProfile && activeProfile.autoInject !== false && this.getConfig()?.memoryAutoInject !== false) {
        try {
          const bundle = this.centralMemoryProfiles.getServiceForProfile(activeProfile.slug);
          if (bundle) {
            const cRes = await bundle.service.buildPreInjectContext({
              prompt: job.instruction,
              project: job.projectId || '',
              profile: bundle.profile,
              maxTokens: bundle.profile.maxTokens || Number(process.env.MEMORY_INJECT_MAX_TOKENS || this.getConfig()?.memoryInjectMaxTokens || 600),
              timeoutMs: 300
            });
            if (cRes?.injected && cRes.text) {
              memoryHint = [memoryHint, cRes.text].filter(Boolean).join('\n\n');
              if (cRes.text.includes('<shared_memory>')) directMemoryInjected = true;
            }
          }
        } catch {}
      }
      if (this.localMemory && typeof this.localMemory.buildPromptContext === 'function') {
        try {
          const memRes = await this.localMemory.buildPromptContext(job.instruction, { projectKey: jobWorkspaceKey, topK: 3, maxTokens: 1500 });
          const localTxt = typeof memRes === 'string' ? memRes : (memRes?.context || '');
          if (localTxt) memoryHint = [memoryHint, localTxt].filter(Boolean).join('\n\n');
        } catch {}
      }
      const projCtxBudget = /(refactor|audit|kiến trúc|architecture)/i.test(String(job.instruction || ''))
        ? Math.min(8000, Math.max(2800, Math.floor(leadCtxWindow * 0.25)))
        : 2800;
      const projectContextHint = this._getProjectContextBlock(job, projCtxBudget);
      this.pushJobStep(job, 'analyze', '🧠 Phân tích yêu cầu & ngữ cảnh', 'running', job.leadAi.nodeName);
      this.updateChatByJobId(job.id, {
        text: '⏳ Đang phân tích yêu cầu và chuẩn bị câu trả lời...',
        meta: { status: job.status, steps: job.progressSteps }
      });

      const directUserPrompt = nasPromptBlock
        ? `${job.instruction}\n\n${nasPromptBlock}`
        : job.instruction;
      this.pushJobStep(job, 'analyze', '🧠 Phân tích yêu cầu & ngữ cảnh', 'done');
      this.pushJobStep(job, 'generate', '✍️ Local AI đang soạn câu trả lời', 'running', job.leadAi.model || job.leadAi.engine);
      this.updateChatByJobId(job.id, {
        text: '✍️ Đang suy luận và soạn câu trả lời...',
        meta: { status: job.status, steps: job.progressSteps }
      });

      const isStatusPrompt = isSystemOrSwarmStatusPrompt(job.instruction);
      const liveTelemetryHint = isStatusPrompt
        ? buildHubLiveTelemetrySnapshot({
            nodes: Array.isArray(rawNodes) ? rawNodes : [],
            roster,
            matrixSnapshot: this.matrix?.getSnapshot?.() || null,
            activeJobs: (this.jobs || []).filter((j) => ['planning', 'running', 'reviewing', 'syncing', 'verifying'].includes(j?.status))
          })
        : '';
      const directTempSpread = isStatusPrompt ? { temperature: SYSTEM_TOOL_AND_SYNTHESIS_TEMPERATURE } : {};
      let lastStreamPushAt = 0;
      let activeProfileContextHint = '';
      if (this.getProfileWorkspaceContextFn) {
        try {
          const wsSnap = this.getProfileWorkspaceContextFn(job.profileSlug || job.memoryProfile || 'default');
          activeProfileContextHint = wsSnap?.contextBlock || '';
        } catch {}
      }
      const directSystemPrompt = buildDirectSystemPrompt({
        nodeName: job.leadAi.nodeName,
        instruction: job.instruction,
        projectId: job.projectId || '',
        activeNumCtx: leadCtxWindow,
        identityHotHeader,
        projectContextHint,
        cloudHint,
        vmHint,
        toolsHint,
        guideHint,
        authOtpHint,
        incidentHint,
        skillsRulesHint,
        memoryHint,
        liveTelemetryHint,
        activeProfileContextHint
      });
      const directMessages = [
        { role: 'system', content: directSystemPrompt },
        ...recentContext
      ];
      if (!directMemoryInjected && directSystemPrompt.includes('<shared_memory>')) {
        directMemoryInjected = true;
      }
      const isLocalLead = ['local-ai', 'strata', 'basalt', 'magnitude', 'splash', 'omlx'].includes(job.leadAi.engine);
      let res = null;
      let directErr = null;

      // Proactive Local AI -> Swarm External API handoff for complex/hard direct tasks
      const poolPubDirect = this.aiPool ? this.aiPool.getPublicState() : null;
      const hasOnlineApiDirect = Boolean(
        this.callMeshExternalApi &&
        ((poolPubDirect?.apiProviders || []).some((p) => p.enabled && !p.inCooldown && p.provider !== 'strata' && (p.hasKey || p.provider === 'custom')) ||
          roster.some((r) => (r.engines || []).includes('external-api')))
      );
      const hasDirectImages = Array.isArray(job.imageParts) && job.imageParts.length > 0;
      const directBlockMedia = hasDirectImages && this.getConfig?.()?.mediaStorage?.blockMediaToCloudApi !== false;
      const proactiveEsc = (!directBlockMedia && this.aiPool?.vault?.rotation?.autoEscalateLocalToApi !== false)
        ? shouldEscalateDirectTask({
            instruction: job.instruction,
            wantsLocalPrivacy: Boolean(job.intent?.wantsLocalPrivacy),
            explicitPin: Boolean(job.explicitPin),
            leadAi: job.leadAi,
            hasOnlineApi: hasOnlineApiDirect
          })
        : { escalate: false, reason: '' };

      if (proactiveEsc.escalate) {
        this.updateChatByJobId(job.id, {
          text: `⚡ ${proactiveEsc.reason}...`,
          meta: { status: 'running', steps: job.progressSteps }
        });
        const proOut = await this.escalateFromLocalAi({
          job,
          roster,
          messages: [...directMessages, { role: 'user', content: directUserPrompt }],
          prompt: directUserPrompt,
          images: hasDirectImages ? job.imageParts.map((p) => p?.base64).filter(Boolean) : [],
          imageParts: hasDirectImages ? job.imageParts : [],
          reason: proactiveEsc.reason,
          failedEngine: job.leadAi.engine,
          bridgeOnly: true,
          signal: jobAbort?.signal || null,
          onDelta: () => this.touchJobActivity(job),
          ...directTempSpread
        }).catch(() => null);
        if (proOut?.escalated && proOut.res?.reply) {
          job.escalatedFrom = { ...job.leadAi, reason: proactiveEsc.reason };
          res = proOut.res;
          res.reply = `${proOut.note}${res.reply}`;
        }
      }

      if (!res) {
        try {
          const jobImageParts = Array.isArray(job.imageParts) ? job.imageParts : [];
          const jobImages = jobImageParts.map((p) => p?.base64).filter(Boolean);
          res = await this.callNodeAi({
            targetNodeId: job.leadAi.nodeId,
            engine: job.leadAi.engine,
            model: job.leadAi.model,
            pinEngine: Boolean(job.explicitPin),
            wantsLocalPrivacy: Boolean(job.intent?.wantsLocalPrivacy),
            memoryProfile: activeProfile?.slug || job.memoryProfile || '',
            ...(directMemoryInjected ? { disable_memory_inject: true } : {}),
            images: jobImages,
            imageParts: jobImageParts,
            signal: jobAbort?.signal || null,
            onDelta: ({ content, thinking }) => {
              if (this.cancelledJobs.has(job.id) || jobAbort?.signal?.aborted) return;
              const txt = String(content || '').trim();
              const thinkTxt = String(thinking || '').trim();
              if (!txt && !thinkTxt) return;
              this.touchJobActivity(job);
              const now = Date.now();
              if (txt) {
                if (now - lastStreamPushAt < 450) return;
                lastStreamPushAt = now;
                this.updateChatByJobId(job.id, {
                  text: txt,
                  meta: { status: 'running', streaming: true, steps: job.progressSteps }
                });
              } else if (now - lastStreamPushAt >= 1200) {
                lastStreamPushAt = now;
                this.pushJobStep(
                  job,
                  'generate',
                  '🧠 Local AI đang suy luận',
                  'running',
                  `${job.leadAi.model || job.leadAi.engine} (${thinkTxt.length} ký tự)`
                );
                this.updateChatByJobId(job.id, {
                  text: `🧠 **${job.leadAi.nodeName} (${job.leadAi.model || job.leadAi.engine})** đang suy luận (${thinkTxt.length} ký tự)...`,
                  meta: { status: 'running', streaming: true, thinking: true, steps: job.progressSteps }
                });
              }
            },
            messages: [...directMessages, { role: 'user', content: directUserPrompt }],
            prompt: directUserPrompt,
            ...directTempSpread
          });
        } catch (err) {
          if (err?.code === 'JOB_CANCELLED' || jobAbort?.signal?.aborted) throw err;
          directErr = err;
        }
      }

      if (res?.failover && res?.reply && !/^\s*>\s*(?:🔄|⚡|🦙)/u.test(res.reply)) {
        const fromEng = res.failoverFromEngine || job.leadAi.engine;
        res.reply = `> 🔄 *Kênh **${fromEng}** hết quota/gián đoạn → tự động điều phối sang **${res.nodeName || job.leadAi.nodeName} (${res.model || res.engine})***\n\n${res.reply}`;
      }
      const adequacy = isLocalLead
        ? isLocalAiFailureOrInadequate(res?.reply || '', directErr, { instruction: job.instruction })
        : {
            inadequate: Boolean(
              directErr ||
              res?.ok === false ||
              !String(res?.reply || '').trim() ||
              isCliOrShellFailoverEligible(res?.engine || job.leadAi.engine, { ok: res?.ok !== false, output: res?.reply || '' })
            ),
            reason: directErr?.message || (res?.ok === false ? String(res?.reply || 'Kênh CLI gặp lỗi/hết quota').slice(0, 180) : 'Kênh không có phản hồi')
          };
      if (directErr || (adequacy.inadequate && !job.escalatedFrom)) {
        const failReason = directErr?.message || adequacy.reason || 'Kênh không phản hồi';
        this.updateChatByJobId(job.id, {
          text: `⚡ Kênh ${job.leadAi.engine} gặp sự cố (${failReason}) — đang tự động chuyển sang API / CLI / Local dự phòng...`,
          meta: { status: 'running', steps: job.progressSteps }
        });
        const escPrompt = `${directUserPrompt}\n\n[YÊU CẦU HOÀN THIỆN 100%: Kênh trước đó chưa trả lời trọn vẹn (${failReason}). Hãy thực hiện đầy đủ, không cắt bớt placeholder.]`;
        const esc = await this.escalateFromLocalAi({
          job,
          roster,
          messages: [...directMessages, { role: 'user', content: escPrompt }],
          prompt: escPrompt,
          images: Array.isArray(job.imageParts) ? job.imageParts.map((p) => p?.base64).filter(Boolean) : [],
          imageParts: Array.isArray(job.imageParts) ? job.imageParts : [],
          reason: failReason,
          failedEngine: job.leadAi.engine,
          bridgeOnly: true,
          signal: jobAbort?.signal || null,
          onDelta: () => this.touchJobActivity(job)
        });
        if (esc.escalated && esc.res) {
          job.escalatedFrom = { ...job.leadAi, reason: failReason };
          job.failoverChain = [{ channel: job.leadAi.engine, error: failReason }, ...(esc.attemptedFailures || [])];
          res = esc.res;
          res.reply = `${esc.note}${res.reply}`;
          directErr = null;
          try {
            this.worklog?.addReport({
              nodeId: job.leadAi.nodeId,
              nodeName: job.leadAi.nodeName,
              agent: `${job.leadAi.engine} -> ${res.engine}`,
              engine: job.leadAi.engine,
              model: job.leadAi.model,
              title: `Tự chuyển kênh khi ${job.leadAi.engine} mất tín hiệu`,
              report: `Kênh chính ${job.leadAi.engine} (${job.leadAi.nodeName}) gặp lỗi: ${failReason}. Đã tự phục hồi sang ${res.engine} (${res.model}).`,
              status: 'warning',
              projectName: job.projectName || '',
              source: 'failover-diagnostic'
            });
          } catch {}
        } else if (directErr) {
          const chainDetail = (esc.attemptedFailures || []).map((f) => `${f.channel}: ${f.error}`).join(' | ');
          try {
            this.worklog?.addReport({
              nodeId: job.leadAi.nodeId,
              nodeName: job.leadAi.nodeName,
              agent: job.leadAi.engine,
              engine: job.leadAi.engine,
              model: job.leadAi.model,
              title: `Sự cố kênh ${job.leadAi.engine}: ${failReason.slice(0, 80)}`,
              report: `Kênh ${job.leadAi.engine} lỗi: ${failReason}.${chainDetail ? ` Các kênh dự phòng đã thử: ${chainDetail}` : ''} Cần kiểm tra trong Live Topology / API Pool.`,
              error: failReason,
              status: 'error',
              projectName: job.projectName || '',
              source: 'direct-chat'
            });
            this.feedbackForum?.createPost({
              title: `[AI Incident] Kênh ${job.leadAi.engine} trên ${job.leadAi.nodeName} mất tín hiệu`,
              category: 'ai-incident',
              severity: 'high',
              authorType: 'ai',
              authorName: `${job.leadAi.nodeName} Monitor`,
              sourceNodeId: job.leadAi.nodeId,
              sourceNodeName: job.leadAi.nodeName,
              component: `Channel:${job.leadAi.engine}`,
              body: `Lỗi kênh chính: ${failReason}${chainDetail ? `\nThử dự phòng: ${chainDetail}` : ''}`,
              expectedFix: 'Kiểm tra trạng thái dịch vụ/API Key/Quota trên Live Topology hoặc API & Xoay vòng.'
            }, { dedupeWindowMs: 30 * 60 * 1000 });
          } catch {}
        }
      }
      if (directErr) throw directErr;
      if (this.cancelledJobs.has(job.id) || jobAbort?.signal?.aborted) return;
      this.pushJobStep(job, 'generate', '✍️ Local AI đang soạn câu trả lời', 'done');

      let replyText = res.reply;
      if (this.runVmClusterOperation) {
        const vmActions = extractVmActionsFromReply(replyText, 4);
        if (vmActions.length > 0) {
          const vmLogs = [];
          const vmOutputs = [];
          for (const act of vmActions) {
            try {
              const vmOut = await this.runVmClusterOperation({
                targetNodeId: act.hostNodeId || '',
                op: act.op,
                payload: act,
                forAi: true
              });
              if (act.op === 'list') {
                const summaryTxt = (vmOut.vms || [])
                  .map((v) => `${v.name} (${v.engine} @ ${v.hostNodeName}): ${v.state}, ip=${v.ip || 'n/a'}, AI=${v.allowAiUse !== false ? 'on' : 'off'}`)
                  .join('\n');
                vmOutputs.push({ op: 'list', text: summaryTxt || '(Chưa có máy ảo nào)' });
                vmLogs.push(`- 🖥️ Máy ảo (${(vmOut.vms || []).length} VM): ${vmOut.summary?.runningVms || 0} đang chạy`);
              } else if (act.op === 'exec') {
                const execText = [vmOut.stdout, vmOut.stderr].filter(Boolean).join('\n').slice(0, 6000) || `(exit ${vmOut.exitCode})`;
                vmOutputs.push({ op: 'exec', name: act.name, exitCode: vmOut.exitCode, text: execText });
                vmLogs.push(`- 💻 VM \`${act.name || 'auto'}\`: \`${act.command.slice(0, 60)}\` (exit ${vmOut.exitCode})`);
              } else {
                vmOutputs.push({ op: act.op, name: act.name, text: vmOut.message || 'OK' });
                vmLogs.push(`- 🖥️ ${vmOut.message || `${act.op} ${act.name}`}`);
              }
            } catch (vmErr) {
              vmOutputs.push({ op: act.op, name: act.name, error: vmErr.message });
              vmLogs.push(`- ⚠️ VM (${act.op} \`${act.name || ''}\`): ${vmErr.message}`);
            }
          }
          if (vmOutputs.length > 0) {
            const followUpVm = await this.callNodeAi({
              targetNodeId: res.nodeId || job.leadAi.nodeId,
              engine: res.engine || job.leadAi.engine,
              model: res.model || job.leadAi.model,
              messages: [
                {
                  role: 'system',
                  content: `Bạn là trợ lý AI của TunLink trên ${res.nodeName || job.leadAi.nodeName}. Dựa vào kết quả thực thi thực tế trong Máy ảo bên dưới để trả lời người dùng ngắn gọn bằng tiếng Việt (không cần xuất lại block vm-action).`
                },
                ...recentContext,
                { role: 'user', content: job.instruction },
                {
                  role: 'user',
                  content: `Kết quả thao tác Máy ảo:\n${vmOutputs
                    .map((o) => o.error ? `[${o.op} ${o.name || ''}] Lỗi: ${o.error}` : `[${o.op} ${o.name || ''}]\n${o.text}`)
                    .join('\n\n')}`
                }
              ]
            }).catch(() => null);
            if (followUpVm?.reply) {
              replyText = followUpVm.reply;
            }
          }
          if (vmLogs.length > 0) {
            replyText = `${replyText}\n\n${vmLogs.join('\n')}`;
          }
        }
      }
      if (this.cloudHub) {
        const activeReplyEngine = res.engine || job.leadAi.engine;
        const nasActions = extractNasActionsFromReply(replyText, 5);
        if (nasActions.length > 0) {
          try {
            const ensured = this.cloudHub.ensureLocalAiSpace({
              nodeId: res.nodeId || job.leadAi.nodeId,
              nodeName: res.nodeName || job.leadAi.nodeName,
              engine: activeReplyEngine,
              model: res.model || job.leadAi.model,
              createFoldersOnNas: false
            });
            const nasLogs = [];
            const readResults = [];
            for (const act of nasActions) {
              try {
                const nasOut = await this.cloudHub.executeScopedAiNasOp(
                  { space: ensured.space, drive: ensured.drive },
                  act.op,
                  act
                );
                if (act.op === 'read') {
                  readResults.push({ path: act.path, area: act.area, content: String(nasOut.content || '').slice(0, 8000) });
                  nasLogs.push(`- 🗄️ NAS [${ensured.space.agentLabel}]: đã đọc \`${act.area}:${act.path}\` (${nasOut.size || 0} B)`);
                } else if (act.op === 'list') {
                  const listPreview = (nasOut.entries || []).slice(0, 40).map((e) => `${e.isDirectory ? '[DIR]' : '[FILE]'} ${e.path}`).join('\n');
                  readResults.push({ path: act.path || '/', area: act.area, entries: listPreview });
                  nasLogs.push(`- 🗄️ NAS [${ensured.space.agentLabel}]: đã liệt kê \`${act.area}:${act.path || '/'}\` (${(nasOut.entries || []).length} mục)`);
                } else {
                  nasLogs.push(`- 🗄️ NAS [${ensured.space.agentLabel}]: ${act.op} \`${act.area}:${act.path}\` ✅`);
                }
              } catch (nasErr) {
                nasLogs.push(`- ⚠️ NAS [${ensured.space.agentLabel}] chặn/lỗi (${act.op} \`${act.path || ''}\`): ${nasErr.message}`);
              }
            }
            if (readResults.length > 0) {
              const followUp = await this.callNodeAi({
                targetNodeId: res.nodeId || job.leadAi.nodeId,
                engine: activeReplyEngine,
                model: res.model || job.leadAi.model,
                messages: [
                  {
                    role: 'system',
                    content: `Bạn là trợ lý AI của TunLink trên ${res.nodeName || job.leadAi.nodeName}. Dựa vào dữ liệu vừa đọc từ kho NAS riêng của bạn để trả lời người dùng ngắn gọn bằng tiếng Việt (không cần xuất lại block nas-action trừ khi cần ghi mới).`
                  },
                  ...recentContext,
                  { role: 'user', content: job.instruction },
                  {
                    role: 'user',
                    content: `Kết quả từ kho NAS riêng (${ensured.space.rootRelPath}):\n${readResults
                      .map((r) => (r.content !== undefined ? `--- ${r.area}:${r.path} ---\n${r.content}` : `--- LIST ${r.area}:${r.path} ---\n${r.entries || '(trống)'}`))
                      .join('\n\n')}`
                  }
                ]
              }).catch(() => null);
              if (followUp?.reply) {
                replyText = followUp.reply;
              }
            }
            if (nasLogs.length > 0) {
              replyText = `${replyText}\n\n${nasLogs.join('\n')}`;
            }
          } catch {}
        }
      }

      const otpReqs = extractOtpRequestsFromReply(replyText, 2);
      if (otpReqs.length > 0 && this.readAccountOtpFn) {
        const otpLogs = [];
        for (const reqOtp of otpReqs) {
          try {
            const otpOut = await this.readAccountOtpFn({
              accountId: reqOtp.accountId || '',
              email: reqOtp.email || '',
              senderFilter: reqOtp.sender || '',
              subjectFilter: reqOtp.subject || '',
              requestedBy: 'ai'
            });
            if (otpOut?.ok && (otpOut.code || otpOut.verifyUrl) && this.authAssist) {
              try {
                const activeSession = this.authAssist.findActiveSessionByEmail(otpOut.email || reqOtp.email || '');
                if (activeSession) {
                  this.authAssist.attachOtp(activeSession.id, otpOut);
                }
              } catch {}
            }
            if (otpOut?.ok && otpOut.code) {
              otpLogs.push(`- 📩 **OTP (${otpOut.email}):** \`${otpOut.code}\` (từ ${otpOut.from || otpOut.source})`);
            } else if (otpOut?.verifyUrl) {
              otpLogs.push(`- 🔗 **Link xác minh (${otpOut.email}):** ${otpOut.verifyUrl}`);
            } else {
              otpLogs.push(`- ⚠️ **Đọc OTP (${reqOtp.email || ''}):** ${otpOut?.error || 'Chưa thấy thư OTP mới'}`);
            }
          } catch (otpErr) {
            otpLogs.push(`- ⚠️ **Đọc OTP:** ${otpErr.message}`);
          }
        }
        replyText = replyText.replace(/\[read-otp\][\s\S]*?\[\/read-otp\]/gi, '').trim();
        if (otpLogs.length > 0) replyText = `${replyText}\n\n${otpLogs.join('\n')}`;
      }

      const verifyReqs = extractPhoneVerifyRequestsFromReply(replyText, 2);
      if (verifyReqs.length > 0 && this.authAssist) {
        const vLogs = [];
        for (const vr of verifyReqs) {
          try {
            const s = this.authAssist.createSession({
              accountEmail: vr.email || '',
              service: vr.service || res.engine || 'AI CLI / Account',
              verifyUrl: vr.verifyUrl || '',
              requestedBy: 'ai',
              notes: vr.notes || 'Yêu cầu xác minh đăng nhập từ AI',
              targetNodeId: job.leadAi.nodeId,
              targetNodeName: job.leadAi.nodeName
            });
            vLogs.push(`- 📱 **Đã gửi yêu cầu xác minh lên Điện thoại/Web TunLink** (\`${s.id}\`) cho \`${s.accountEmail || s.service}\`.`);
          } catch {}
        }
        replyText = replyText.replace(/\[phone-verify\][\s\S]*?\[\/phone-verify\]/gi, '').trim();
        if (vLogs.length > 0) replyText = `${replyText}\n\n${vLogs.join('\n')}`;
      }

      const aiFeedbackItems = extractFeedbackTagsFromReply(replyText, 3);
      if (aiFeedbackItems.length > 0 && this.feedbackForum) {
        for (const fb of aiFeedbackItems) {
          try {
            this.feedbackForum.createPost({
              ...fb,
              authorType: 'ai',
              authorName: res.model || job.leadAi.model || 'TunLink AI',
              sourceNodeId: res.nodeId || job.leadAi.nodeId,
              sourceNodeName: res.nodeName || job.leadAi.nodeName
            }, { dedupeWindowMs: 10 * 60 * 1000 });
          } catch {}
        }
        replyText = replyText.replace(/\[tunlink-feedback\][\s\S]*?\[\/tunlink-feedback\]/gi, '').trim();
        replyText += `\n\n> 📢 *AI đã ghi nhận ${aiFeedbackItems.length} góp ý/sự cố vào mục **Góp ý phần mềm** cho developer.*`;
      }

      const nasBadge = nasHydrated
        ? `> 🗄️ **NAS Folder:** \`${nasHydrated.nasFolderPath}\` (${nasHydrated.totalFiles} file đã nạp)\n\n`
        : '';
      const rawFinalReply = allianceFallbackNote + nasBadge + replyText;
      const strippedReply = stripBrainUpdateDirectives(rawFinalReply);
      const zeroGuard = guardZeroSubtaskReply({
        reply: strippedReply,
        executedSubtasks: 0,
        hasLiveTelemetry: Boolean(liveTelemetryHint),
        instruction: job.instruction,
        mode: job.mode || 'direct'
      });
      const finalReply = zeroGuard.blocked ? zeroGuard.reply : strippedReply;
      job.executedSubtasks = 0;
      job.status = 'done';
      this._pouwFinish(job, { ok: true, output: finalReply, reason: 'chat-complete' });
      job.finalSummary = finalReply;
      job.finishedAt = new Date().toISOString();
      this._recordProjectContextAfterJob(job);
      this._setWorkflowStage(job, 'execute', 'done');
      this._setWorkflowStage(job, 'sync', 'skipped');
      this._setWorkflowStage(job, 'done', 'done');
      this.saveJobs();
      let suggestedProject = null;
      const activeConvObj = this.conversations.find((c) => c.id === job.conversationId);
      if (activeConvObj && !activeConvObj.workspaceKey) {
        const rosterProjects = [];
        for (const rn of (Array.isArray(roster) ? roster : [])) {
          for (const rp of (Array.isArray(rn?.projects) ? rn.projects : [])) {
            rosterProjects.push({
              hostNodeId: rn.nodeId,
              nodeName: rn.nodeName || rn.nodeId,
              projectId: rp.id,
              projectName: rp.name || rp.id,
              projectPath: rp.path || '',
              description: rp.description || ''
            });
          }
        }
        const recentConvMsgs = this.chatMessages
          .filter((m) => (m.conversationId || DEFAULT_CONVERSATION_ID) === job.conversationId)
          .slice(-6);
        suggestedProject = detectRelatedProjectForConversation({
          messages: recentConvMsgs,
          projects: rosterProjects,
          currentWorkspaceKey: activeConvObj.workspaceKey || '',
          dismissedProjectIds: activeConvObj.dismissedProjectSuggestions || []
        });
        if (suggestedProject) {
          activeConvObj.suggestedProject = suggestedProject;
          saveJsonArray(this.conversationsPath, this.conversations, 200);
        }
      }
      this.updateChatByJobId(job.id, {
        text: finalReply,
        meta: {
          status: 'done',
          executedSubtasks: 0,
          noCommandExecuted: true,
          ...(zeroGuard.blocked ? { simulatedReportBlocked: true } : {}),
          steps: job.progressSteps || [],
          ...(suggestedProject ? { suggestedProject } : {})
        }
      });
      this.scheduleAutoTitleConversation(job.conversationId, { leadAi: job.leadAi, roster });
      if (this.brainEvolverFn) {
        const reflProf = activeProfile?.slug || job.memoryProfile || 'default';
        Promise.resolve().then(() => this.brainEvolverFn({
          userText: job.instruction,
          assistantText: rawFinalReply,
          profileSlug: reflProf,
          turnId: job.id
        })).then((refl) => {
          if (refl && (refl.toastText || refl.autoCaptured?.length || refl.stagedCandidates?.length || refl.brainUpdates?.length)) {
            this.updateChatByJobId(job.id, {
              meta: {
                status: 'done',
                steps: job.progressSteps || [],
                ...(suggestedProject ? { suggestedProject } : {}),
                brainToast: refl.toastText || '',
                brainCaptured: refl.autoCaptured || [],
                brainCandidates: refl.stagedCandidates || [],
                brainUpdates: refl.brainUpdates || [],
                brainProfile: reflProf
              }
            });
          }
        }).catch(() => {});
      }
      try {
        this.learningSignals?.recordInteraction({
          conversationId: job.conversationId,
          messageId: job.assistantMessageId || '',
          nodeId: res.nodeId || job.leadAi.nodeId,
          engine: res.engine || job.leadAi.engine,
          model: res.model || job.leadAi.model,
          numCtx: Number(cfg.ollamaNumCtx) || 0,
          latencyMs: Math.max(0, Date.now() - new Date(job.startedAt).getTime()),
          escalated: Boolean(job.escalatedFrom),
          error: null,
          promptExcerpt: job.instruction,
          replyExcerpt: finalReply
        });
      } catch {}
      try { this.onJobFinished?.(job); } catch {}
      try {
        this.worklog?.addReport({
          nodeId: res.nodeId || job.leadAi.nodeId,
          nodeName: res.nodeName || job.leadAi.nodeName,
          agent: res.model || job.leadAi.model || job.leadAi.engine,
          engine: res.engine || job.leadAi.engine,
          model: res.model || job.leadAi.model,
          title: `Chat AI: ${job.instruction.slice(0, 90)}`,
          report: String(res.reply || '').slice(0, 2000),
          status: 'done',
          projectName: job.projectName || '',
          durationMs: Math.max(0, Date.now() - new Date(job.startedAt).getTime()),
          source: 'direct-chat'
        });
      } catch {}
      return;
    }

    // 2. AUTO SWARM ORCHESTRATION MODE
    this._setWorkflowStage(job, 'plan', 'running', wf.presetName);
    this.pushJobStep(job, 'plan', '🧠 Phân tích yêu cầu & lập kế hoạch từng bước', 'running', job.leadAi.nodeName);
    this.saveJobs();
    this.updateChatByJobId(job.id, {
      text: '🧠 Đang đọc ngữ cảnh dự án và chia công việc thành từng bước rõ ràng...',
      meta: { status: 'planning', steps: job.progressSteps }
    });
    let projectTree = [];
    if (job.hostNodeId && job.projectId) {
      const treeFlow = this.matrix?.beginFlow({
        fromNodeId: job.leadAi.nodeId,
        fromNodeName: job.leadAi.nodeName,
        toNodeId: job.hostNodeId,
        toNodeName: job.projectName || 'Host',
        actionType: 'fetch-data',
        actionLabel: 'Lấy cấu trúc thư mục dự án',
        engine: job.leadAi.engine,
        model: job.leadAi.model,
        detail: `Quét cây file dự án ${job.projectName || job.projectId}`
      });
      try {
        const treeInfo = await this.hostGetTree(job.hostNodeId, job.projectId);
        projectTree = treeInfo.files || [];
        this.matrix?.endFlow(treeFlow, { status: 'done', detail: `Đã lấy ${projectTree.length} file từ dự án` });
      } catch (err) {
        this.matrix?.endFlow(treeFlow, { status: 'error', detail: err.message });
        this.postBusMessage({ from: 'orchestrator', content: `Cảnh báo đọc cây dự án: ${err.message}` });
      } finally {
        this.matrix?.endFlow(treeFlow, { status: 'error', detail: 'Quét cây dự án kết thúc bất thường' });
      }
    } else if (nasHydrated?.tree?.length > 0) {
      projectTree = nasHydrated.tree;
    }

    // 1C. OPTIONAL TASK DECOMPOSER + PARALLEL MAP-REDUCE (TUNLINK_MAP_REDUCE=1)
    // Large multi-part briefs are split into independent chunks, each chunk runs
    // on an idle Local AI node at the same time, then the lead AI merges them.
    // Any failure here falls back to the normal planner below.
    if (isMapReduceEnabled() && job.mode !== 'direct' && !job.mapReduceTried && shouldAutoFanOut(job.instruction, { explicitFanOut: Boolean(job.explicitFanOut) })) {
      job.mapReduceTried = true;
      try {
        const dec = decomposeTask(job.instruction, { maxParts: mapReduceMaxParts(), multiNode: true, explicitParallel: Boolean(job.explicitFanOut) });
        const canUseApiMr = !job.intent?.wantsLocalPrivacy && this._hasHealthyExternalApi(roster);
        const localWorkers = roster.filter((r) => r.nodeId && r.online !== false && (r.ollamaAvailable || r.splashAvailable || r.omlxAvailable) && (r.models?.length || 0) > 0);
        if (dec.parts.length >= 2 && (localWorkers.length > 0 || canUseApiMr)) {
          const heavyWorkers = [...localWorkers].filter((w) => (w.vramGb || 0) >= 12 || w.tier === 'heavy').sort((a, b) => (b.vramGb || 0) - (a.vramGb || 0));
          const lightWorkers = [...localWorkers].filter((w) => !heavyWorkers.includes(w)).sort((a, b) => (b.ramGb || 0) - (a.ramGb || 0));
          const sortedWorkers = [...heavyWorkers, ...lightWorkers];
          this._setWorkflowStage(job, 'plan', 'done', dec.reason);
          this.pushJobStep(job, 'plan', `🧩 Chia ${dec.parts.length} phần để chạy song song`, 'done', dec.reason);
          this.updateChatByJobId(job.id, {
            text: `🧩 Đã chia yêu cầu thành ${dec.parts.length} phần, đang chạy song song trên ${sortedWorkers.length} máy...`,
            meta: { status: job.status, steps: job.progressSteps }
          });
          const assignedCount = new Map();
          const workerForPart = (part, index) => {
            if (sortedWorkers.length === 1) return sortedWorkers[0];
            const localFirst = resolveLocalFirstWorker(`map-${index + 1}`, localWorkers, index);
            if (localFirst.strategy === 'local-first' && localFirst.node) {
              assignedCount.set(localFirst.node.nodeId, (assignedCount.get(localFirst.node.nodeId) || 0) + 1);
              return localFirst.node;
            }
            const wantsLight = part?.weight === 'light';
            const pool = wantsLight && lightWorkers.length > 0
              ? lightWorkers
              : (!wantsLight && heavyWorkers.length > 0 ? heavyWorkers : sortedWorkers);
            // Prefer least-loaded machine across the pool, breaking ties with overall least-assigned node so BOTH machines cooperate!
            const ranked = [...pool].sort((a, b) => (assignedCount.get(a.nodeId) || 0) - (assignedCount.get(b.nodeId) || 0));
            const globalMinNode = [...sortedWorkers].sort((a, b) => (assignedCount.get(a.nodeId) || 0) - (assignedCount.get(b.nodeId) || 0))[0];
            const chosen = (assignedCount.get(ranked[0].nodeId) || 0) > (assignedCount.get(globalMinNode.nodeId) || 0) + 1
              ? globalMinNode
              : (ranked[0] || sortedWorkers[index % sortedWorkers.length]);
            assignedCount.set(chosen.nodeId, (assignedCount.get(chosen.nodeId) || 0) + 1);
            return chosen;
          };
          const assignedWorkers = dec.parts.map((part, idx) => workerForPart(part, idx));
          const workerForIndex = (index) => assignedWorkers[index] || sortedWorkers[index % sortedWorkers.length];
          const mr = await runMapReduce({
            tasks: dec.parts,
            concurrency: mapReduceConcurrency(),
            taskTimeoutMs: Math.max(30000, Number(process.env.TUNLINK_MAP_REDUCE_TASK_TIMEOUT_MS) || 180000),
            onProgress: (ev) => {
              if (ev?.type !== 'done' && ev?.type !== 'failed') return;
              const ok = ev.type === 'done';
              this.pushJobStep(
                job,
                `map-${ev.task.id}`,
                `${ok ? '✅' : '⚠️'} ${ev.task.title}`,
                ok ? 'done' : 'warning',
                `${Math.round((ev.durationMs || 0) / 1000)}s`
              );
            },
            runTask: async (part, index, { signal: taskSignal } = {}) => {
              const worker = workerForIndex(index) || roster[0] || { nodeId: cfg.nodeId, nodeName: cfg.nodeName, models: [] };
              const effSignal = taskSignal || jobAbort?.signal || null;
              const useAuto = canUseApiMr;
              const workerDet = (Array.isArray(worker.detected_engines) ? worker.detected_engines : [])
                .find((e) => e && e.running && Array.isArray(e.active_models) && e.active_models.length > 0 && ['splash', 'omlx', 'lmstudio'].includes(String(e.type || '').toLowerCase()));
              const workerEng = useAuto ? 'auto' : (workerDet && !worker.ollamaAvailable ? String(workerDet.type).toLowerCase() : 'local-ai');
              const gpuLimit = Math.max(1, Number(workerDet?.max_concurrency || worker.ollamaNumParallel || process.env.OLLAMA_NUM_PARALLEL || 1));
              const invoke = () => this.callNodeAi({
                targetNodeId: worker.nodeId,
                engine: workerEng,
                model: useAuto ? '' : (workerDet?.active_models?.[0] || worker.activeModel || worker.models?.[0] || ''),
                wantsLocalPrivacy: Boolean(job.intent?.wantsLocalPrivacy),
                signal: effSignal,
                onDelta: () => this.touchJobActivity(job),
                messages: [
                  { role: 'system', content: 'Bạn là worker trong swarm TunLink. Chỉ xử lý phần được giao, trả lời tiếng Việt, súc tích và nêu rõ kết luận.' },
                  { role: 'user', content: part.instruction }
                ],
                prompt: part.instruction
              });
              try {
                const res = useAuto
                  ? await invoke()
                  : await this.engineSlots.run(
                      { nodeId: worker.nodeId, engineType: workerEng, endpoint: String(workerDet?.base_url || ''), limit: gpuLimit },
                      invoke,
                      { signal: effSignal }
                    );
                return {
                  output: String(res?.reply || ''),
                  failoverTrail: res?.failoverTrail || '',
                  nodeName: res?.nodeName || worker.nodeName,
                  engine: res?.engine || (useAuto ? 'auto' : 'local-ai'),
                  model: res?.model || ''
                };
              } catch (err) {
                if (err && typeof err === 'object' && !err.failoverTrail) {
                  err.failoverTrail = formatFailoverTrail([
                    useAuto ? 'API[err]' : `Local[${worker.nodeName}:err]`
                  ]);
                }
                throw err;
              }
            }
          });

          const partials = mr.results.filter((r) => r.ok).map((r) => `### ${r.task.title}\n${r.output}`).join('\n\n');
          const mrEvidenceItems = mr.results.map((r) => ({
            id: r.task.id,
            title: r.task.title,
            targetNodeName: r.nodeName || '',
            engine: r.engine || (canUseApiMr ? 'auto' : 'local-ai'),
            model: r.model || '',
            status: r.ok ? 'done' : 'error',
            exitCode: r.ok ? 0 : 1,
            stdout: r.ok ? String(r.output || '') : '',
            stderr: String(r.error || ''),
            output: String(r.output || ''),
            error: String(r.error || '')
          }));
          const mrGate = evaluateSynthesisHardFailGate(mrEvidenceItems, { instruction: job.instruction });
          let finalText = mr.summary;
          if (mrGate.blocked) {
            finalText = mrGate.report;
          } else if (mr.succeeded > 0) {
            try {
              const lead = job.leadAi;
              const mrTelemetry = isSystemOrSwarmStatusPrompt(job.instruction)
                ? buildHubLiveTelemetrySnapshot({
                    nodes: Array.isArray(rawNodes) ? rawNodes : [],
                    roster,
                    matrixSnapshot: this.matrix?.getSnapshot?.() || null,
                    activeJobs: (this.jobs || []).filter((j) => ['planning', 'running', 'reviewing', 'syncing', 'verifying'].includes(j?.status))
                  })
                : '';
              const mrMsgs = buildStrictEvidenceSynthesisMessages({
                instruction: job.instruction,
                upstreamSubs: mrEvidenceItems,
                telemetrySnapshot: mrTelemetry
              });
              const synth = await this.callNodeAi({
                targetNodeId: lead.nodeId,
                engine: lead.engine,
                model: lead.model,
                temperature: SYSTEM_TOOL_AND_SYNTHESIS_TEMPERATURE,
                signal: jobAbort?.signal || null,
                onDelta: () => this.touchJobActivity(job),
                messages: mrMsgs,
                prompt: mrMsgs[1].content
              });
              if (synth?.reply) finalText = synth.reply;
            } catch {}
          }
          void partials;

          const mrAllFailed = mr.total > 0 && mr.failed >= mr.total;
          const mrFinalStatus = mrAllFailed ? 'error' : (mr.failed > 0 ? 'warning' : 'done');
          const honestMr = enforceHonestPartialFailureSummary({
            summary: mrAllFailed ? '' : finalText,
            failedParts: mr.failures,
            totalParts: mr.total
          });
          job.status = mrFinalStatus;
          job.planSummary = dec.reason;
          job.subtasks = mr.results.map((r) => {
            const worker = workerForIndex(r.index) || { nodeId: '', nodeName: '', activeModel: '', models: [] };
            return {
              id: r.task.id,
              title: r.task.title,
              role: 'map',
              status: r.ok ? 'done' : 'error',
              nodeId: worker.nodeId,
              nodeName: r.nodeName || worker.nodeName,
              engine: r.engine || (canUseApiMr ? 'auto' : 'local-ai'),
              model: r.model || worker.activeModel || worker.models?.[0] || '',
              output: String(r.output || '').slice(0, 4000),
              error: r.error || '',
              ...(r.failoverTrail ? { failoverTrail: r.failoverTrail } : {}),
              durationMs: r.durationMs
            };
          });
          job.finalSummary = mr.failed > 0 ? honestMr.summary : finalText;
          job.executedSubtasks = countExecutedSubtasks(job.subtasks);
          job.finishedAt = new Date().toISOString();
          this._setWorkflowStage(job, 'execute', mrAllFailed ? 'error' : 'done');
          this._setWorkflowStage(job, 'sync', 'skipped');
          this._setWorkflowStage(job, 'verify', 'skipped');
          this._setWorkflowStage(job, 'done', mrFinalStatus === 'error' ? 'error' : 'done');
          this.saveJobs();
          this.updateChatByJobId(job.id, { text: job.finalSummary, meta: { status: mrFinalStatus, executedSubtasks: job.executedSubtasks, steps: job.progressSteps } });
          this.scheduleAutoTitleConversation(job.conversationId, { leadAi: job.leadAi, roster });
          try { this.onJobFinished?.(job); } catch {}
          return;
        }
      } catch (err) {
        try { this.postBusMessage({ from: 'orchestrator', content: `⚠️ Map-reduce bỏ qua: ${err.message}` }); } catch {}
      }
    }

    const rosterSummary = roster
      .map((r) => {
        if (r.deviceType === 'mobile' || r.platform === 'android') {
          return `- [📱 ANDROID] nodeId="${r.nodeId}" name="${r.nodeName}" OS=android capabilities=[${(r.capabilities || []).join(',')}] | engine="android-agent" (mở app, bấm UI, vuốt, nhập chữ, mở web, đọc thông báo trên điện thoại)`;
        }
        const modelsStr = r.models.length > 0 ? `Ollama models=[${r.models.join(', ')}] (active=${r.activeModel})` : 'Ollama=off';
        const clisStr = r.clis.length > 0 ? `CLIs=[${r.clis.join(', ')}]` : 'CLIs=none';
        const extraEng = ['computer-control'];
        if (r.engines.includes('external-api')) extraEng.push('external-api');
        if (r.engines.includes('auto-rotate')) extraEng.push('auto-rotate');
        if (r.engines.includes('web-ai')) extraEng.push('web-ai');
        return `- [💻 PC] nodeId="${r.nodeId}" name="${r.nodeName}" OS=${r.platform} role=${r.aiRole} GPU="${r.gpu}" (${r.vramGb}GB VRAM, ${r.ramGb}GB RAM) | ${modelsStr} | ${clisStr} | engines=[${extraEng.join(', ')}]`;
      })
      .join('\n');

    const ecoState = this.ecosystem ? await this.ecosystem.getPublicState().catch(() => null) : null;
    const ecoLines = [];
    if (ecoState) {
      for (const b of ecoState.builtins || []) {
        if (b.installed || b.running || b.gatewayOnline) {
          ecoLines.push(`- engine="ecosystem:${b.id}" (${b.name}: ${b.running ? 'đang chạy' : 'đã cài'}, ${b.description})`);
        }
      }
      for (const c of ecoState.customAgents || []) {
        if (c.enabled !== false) {
          ecoLines.push(`- engine="ecosystem:${c.id}" (${c.name} [${c.mode}])`);
        }
      }
    }
    const cloudHint = this.cloudHub
      ? this.cloudHub.getSummaryForAiPrompt({
          nodeId: job.leadAi.nodeId,
          nodeName: job.leadAi.nodeName,
          engine: job.leadAi.engine,
          model: job.leadAi.model
        })
      : '';
    const quotaGraph = this.aiPool && typeof this.aiPool.buildCliQuotaGraph === 'function'
      ? this.aiPool.buildCliQuotaGraph({ nodes: rawNodes || roster, ecosystemState: ecoState })
      : null;
    const quotaHint = this.aiPool && typeof this.aiPool.getQuotaSummaryForAiPrompt === 'function'
      ? this.aiPool.getQuotaSummaryForAiPrompt({ nodes: rawNodes || roster, ecosystemState: ecoState })
      : '';

    const vmOverview = this.getVmClusterOverview ? await this.getVmClusterOverview().catch(() => null) : null;
    const vmHint = buildVmSummaryForAiPrompt(vmOverview);
    const toolsStatus = this.getToolsStatus ? await this.getToolsStatus().catch(() => null) : null;
    const toolsHint = buildInstalledToolsPromptBlock(toolsStatus);
    const toolBenchHint = (() => {
      try {
        return buildToolRecommendationsPromptBlock();
      } catch {
        return '';
      }
    })();
    const onlineDesktopCount = roster.filter((r) => r.online !== false && r.deviceType !== 'mobile' && r.platform !== 'android').length;
    const cooperativeSwarmRule = onlineDesktopCount >= 2
      ? `9. **CHIA TẢI ĐA MÁY BẮT BUỘC (${onlineDesktopCount} máy online)**: Luôn tận dụng TẤT CẢ máy đang online cùng làm việc song song để giảm tải — giao việc nặng/kiến trúc/code dài cho máy GPU mạnh nhất, đồng thời tách việc nhẹ (nghiên cứu, review, viết test, tài liệu, tóm tắt, hoặc CLI \`agy\`) sang các máy phụ đang rảnh.`
      : '';
    const preferLocalOnly = job.leadAi?.engine === 'local-ai' && !job.intent?.explicitCli && !job.intent?.wantsOnlineModel;

    const dateTimeCtx = formatCurrentDateTimeContext();
    const plannerSystem = [
      'Bạn là AI Điều phối trưởng TỰ ĐỘNG (Autonomous Lead Orchestrator) của hệ sinh thái TunLink (PC + Điện thoại Android + Máy ảo Sandbox + Trình duyệt + Cloud + Agents).',
      dateTimeCtx.promptLine,
      'Nhiệm vụ: đọc yêu cầu người dùng và tự quyết định chiến lược TỐI ƯU NHẤT (dùng Local AI, External API, Xoay vòng API/CLI, Máy ảo Sandbox, Phần mềm/Agent, Điều khiển máy tính/Trình duyệt, Điện thoại Android, hay Cloud):',
      '',
      'Quy tắc chọn engine thông minh:',
      '1. Câu hỏi trò chuyện đơn giản hoặc hỏi ngày/thứ/giờ hiện tại (trả lời thẳng từ `current_datetime`, KHÔNG tạo shell subtask) → trả về JSON: {"mode":"answer_only","directReply":"câu trả lời tiếng Việt chi tiết"}. CẤM trả về {"mode":"direct"}; nếu người dùng yêu cầu kiểm tra thực tế trên máy/node hoặc chạy lệnh (df -h, nvidia-smi, free -h, ollama list, git, shell, ổ đĩa/GPU/RAM/thư mục/tiến trình) → BẮT BUỘC trả {"mode":"delegate"} với subtask engine="shell" nhắm đúng node đó.',
      '2. Tác vụ nhanh, riêng tư, miễn phí, Daily Task hoặc khi máy có GPU/Ollama đang rảnh → ưu tiên dùng engine="local-ai" để tận dụng Local AI GPU không tốn quota.',
      preferLocalOnly
        ? `3. QUAN TRỌNG — Người dùng đã chọn Lead AI = local-ai (tiết kiệm 100% quota cloud): mọi bước phân tích, viết code, tích hợp API/UI, viết test và phát hành PHẢI dùng engine="local-ai" trên máy GPU (${job.leadAi.nodeId || job.hostNodeId || 'node có Ollama'}, chọn model coding mạnh nhất như qwen2.5-coder:14b / qwen4:35b-a3b). KHÔNG giao cho claude/codex/gemini/agy trừ khi người dùng nêu tên rõ ràng; KHÔNG dùng engine="shell" cho hướng dẫn bằng văn xuôi.`
        : '3. Tác vụ suy luận sâu / phát triển code nhiều file / sửa bug dự án → ưu tiên chọn CLI trên máy host dự án (`auto-rotate`, `claude`, `codex`, `gemini`, `agy`, `opencode`) hoặc `external-api` (đã tích hợp **Git Worktree cô lập + Vòng tự test & tự sửa Harness bắt buộc** trước khi merge vào code chính!). Kiểm tra Bảng Quota CLI trước, TRÁNH CLI đang 0% quota / cooldown; nhớ điền `verifyCommand` nếu cần chạy test cụ thể.',
      '4. Mở/đọc trình duyệt web (DOM, điền form, bấm nút trên web), điều khiển chuột/bàn phím/cửa sổ Desktop, tự bấm Enter/điền OTP cho CLI (không cần bấm tay), hoặc kiểm tra máy/chụp màn hình → dùng engine="computer-control" (có thể để actions=[] để AI tự chạy vòng lặp Quan sát -> Suy luận -> Thực thi nhiều bước hoặc truyền mảng "actions": browser_open, browser_read, browser_click, browser_fill, browser_key, browser_scroll, open_url, browser_search, fetch_web, launch_app, click, dblclick, type, paste, key, drag, list_windows, focus_window, read_otp, cli_run, clipboard_get, clipboard_set, telemetry, processes, screenshot, power, shell).',
      '5. Bất kỳ việc nào cần làm trên ĐIỆN THOẠI ANDROID (mở app, đọc thông báo, vuốt/bấm màn hình, mở link trên ĐT, dùng môi trường Android) → dùng engine="android-agent" và chọn nodeId của máy [📱 ANDROID] đang online. Nếu muốn hỏi/tận dụng ứng dụng Gemini trên điện thoại → dùng engine="android-gemini".',
      '5B. Khi người dùng yêu cầu TẠO ẢNH / VẼ ẢNH (text-to-image) → dùng engine="image-gen".',
      '5C. Khi người dùng yêu cầu TẠO / DỰNG / GHÉP VIDEO, lồng tiếng AI (TTS), tạo phụ đề .srt, dựng motion graphics hoặc render bằng ComfyUI → kiểm tra danh sách [CÔNG CỤ TẠO VIDEO & MEDIA CỤC BỘ] bên dưới. Nếu công cụ cần thiết đã có (installed: true), lập kế hoạch subtasks (dùng engine="shell" hoặc kết hợp local-ai/external-api viết kịch bản + shell chạy ffmpeg/edge-tts/remotion/playwright/comfyui). Nếu thiếu công cụ (installed: false), nêu rõ tên công cụ còn thiếu và nhắc người dùng vào Tab ⚙️ Cài đặt & Bảo mật (/tools hoặc /security) → "1-Click Tool Installer" bấm nút "Cài đặt".',
      '6. Việc chuyên biệt cho phần mềm/Agent ngoài (NOD, Unsloth, OpenClaw, Hermes hoặc Agent tùy chỉnh) → dùng engine="ecosystem:<id>".',
      '7. Backup thiết bị lên Google Drive/OneDrive hoặc thao tác Cloud/GitHub → dùng engine="cloud-action".',
      '8. Khi cần tạo/bật/tắt/kiểm tra máy ảo hoặc chạy thử nghiệm code/lệnh trong môi trường cô lập (sandbox/VM) → dùng engine="vm-agent" kèm mảng "actions" (op: "list"|"create"|"start"|"stop"|"restart"|"exec", hostNodeId, name, engine, template, command).',
      cooperativeSwarmRule,
      toolsHint ? `\n${toolsHint}` : '',
      toolBenchHint ? `\n${toolBenchHint}` : '',
      '',
      'Khi cần thực thi/chia việc, trả về DUY NHẤT 1 JSON hợp lệ:',
      '{',
      '  "mode": "delegate",',
      '  "planSummary": "Tóm tắt ngắn gọn kế hoạch & lý do chọn công cụ bằng tiếng Việt",',
      '  "subtasks": [',
      '    {',
      '      "id": "sub-1",',
      '      "title": "Tên việc con ngắn gọn",',
      '      "type": "code_edit | shell_command | media_gen | text_qa",',
      '      "role": "researcher | coder | reviewer | tester",',
      '      "deps": [],',
      '      "targetNodeId": "đúng nodeId trong danh sách (PC hoặc Android)",',
      '      "engine": "local-ai | external-api | auto-rotate | web-ai | image-gen | computer-control | vm-agent | android-agent | android-gemini | cloud-action | ecosystem:<id> | agy | claude | codex | gemini | opencode | openclaw | hermes | shell",',
      '      "model": "tên model Ollama nếu engine=local-ai",',
      '      "actions": [{"action":"open_url","url":"https://..."}],',
      '      "readFiles": [],',
      '      "targetFiles": [],',
      '      "command": "<CHỈ điền khi engine=shell: lệnh shell thuần túy, TUYỆT ĐỐI không ghi văn xuôi tiếng Việt/Anh>",',
      '      "description": "Mô tả dễ hiểu bằng tiếng Việt cho con người/UI",',
      '      "instruction": "Hướng dẫn chi tiết, cụ thể để thực thi (với engine=shell đặt lệnh thuần ở command)"',
      '    }',
      '  ],',
      '  "verifyCommand": ""',
      '}',
      'Lưu ý: Chỉ chọn nodeId & engine có sẵn. Với engine="shell", bắt buộc tách riêng lệnh thực thi thuần vào "command" và mô tả vào "description". Dùng "deps": ["sub-1"] khi việc sau phụ thuộc kết quả việc trước; giữ targetFiles tách biệt giữa các việc chạy song song. Trả về DUY NHẤT JSON.'
    ].join('\n');

    const targetConvId = job.conversationId || DEFAULT_CONVERSATION_ID;
    const recentTurns = this.getActiveContextMessages(targetConvId, { excludeJobId: job.id, excludeMessageId: job.userMessageId || '', limit: Math.min(10, historyWindow) })
      .map((m) => `${m.role === 'user' ? 'User' : 'AI'} (${m.sender}): ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 320)}`);

    const catalogHint = this.modelCatalog && typeof this.modelCatalog.getPromptSummaryForAgents === 'function'
      ? this.modelCatalog.getPromptSummaryForAgents(18)
      : '';
    // Optional Secure Alliance Advisory Support in Auto/Swarm Mode:
    // NEVER dispatch media jobs to external Alliance or Friend Group peers!
    let allianceAdvisoryHint = '';
    const hasPlannerMedia = (Array.isArray(job.attachments) && job.attachments.length > 0) || (Array.isArray(job.imageParts) && job.imageParts.length > 0);
    if (job.allianceRequest?.requested && hasPlannerMedia) {
      this.postBusMessage({
        from: 'alliance',
        content: '🛡️ Bỏ qua Liên minh Swarm vì yêu cầu có đính kèm ảnh/video nội bộ.'
      });
    } else if (job.allianceRequest?.requested && this.swarmAlliance) {
      const workspaceKey = makeWorkspaceKey(job.hostNodeId, job.projectId);
      const allyRes = await this.swarmAlliance.requestProjectAssistance({
        workspaceKey,
        projectName: job.projectName || '',
        projectPath: job.projectPath || '',
        prompt: `Hỗ trợ phân tích kỹ thuật & đề xuất giải pháp ngắn gọn cho yêu cầu sau (không cần truy cập file hệ thống):\n\n${job.instruction}`,
        scope: job.allianceRequest.scope || '',
        groupId: job.allianceRequest.groupId || ''
      });
      if (allyRes.ok) {
        job.allianceReport = allyRes;
        this.postBusMessage({
          from: 'alliance',
          content: `🤝 Máy Liên minh ${allyRes.peerName} (${allyRes.networkLabel}) đã gửi phân tích hỗ trợ (🛡️ đã ẩn ${allyRes.redactedCount || 0} chuỗi nhạy cảm).`
        });
        allianceAdvisoryHint = `\nÝ kiến tham khảo từ máy AI Liên minh (${allyRes.peerName} • ${allyRes.networkLabel}, đã lọc bảo mật):\n${String(allyRes.output || '').slice(0, 3500)}`;
      } else {
        this.postBusMessage({
          from: 'alliance',
          content: `ℹ️ Bỏ qua hỗ trợ Liên minh: ${allyRes.error}`
        });
      }
    }

    const wfStageHints = (wf.stagesConfig || [])
      .filter((st) => st && st.enabled)
      .map((st) => `- Stage "${st.id}" (${st.label}): node=${st.preferredNodeId || 'auto'}, engine=${st.preferredEngine || 'auto'}${st.preferredModel ? `, model=${st.preferredModel}` : ''}`)
      .join('\n');

    const plannerProjectContextHint = this._getProjectContextBlock(job, 2800);
    const plannerLiveTelemetry = isSystemOrSwarmStatusPrompt(job.instruction)
      ? buildHubLiveTelemetrySnapshot({
          nodes: Array.isArray(rawNodes) ? rawNodes : [],
          roster,
          matrixSnapshot: this.matrix?.getSnapshot?.() || null,
          activeJobs: (this.jobs || []).filter((j) => ['planning', 'running', 'reviewing', 'syncing', 'verifying'].includes(j?.status))
        })
      : '';
    const plannerUser = [
      `Yêu cầu của người dùng:\n${job.instruction}`,
      plannerLiveTelemetry ? `\n${plannerLiveTelemetry}` : '',
      plannerProjectContextHint ? `\n${plannerProjectContextHint}` : '',
      recentTurns.length > 0 ? `\nNgữ cảnh hội thoại gần nhất (${recentTurns.length} tin):\n${recentTurns.join('\n')}` : '',
      `\nWorkflow áp dụng: ${wf.presetName} (mode=${wf.hardwarePolicy?.mode || 'auto'}, maxParallel=${wf.hardwarePolicy?.maxParallelTotal || 4}, maxPerGpu=${wf.hardwarePolicy?.maxParallelPerGpuNode || 1}, fileLocking=${wf.fileLocking !== false})`,
      wfStageHints ? `Cấu hình các bước Workflow của dự án:\n${wfStageHints}` : '',
      wf.customInstructions ? `Chỉ dẫn riêng của dự án:\n${wf.customInstructions}` : '',
      skillsRulesHint ? `\n${skillsRulesHint}` : '',
      buildWorklogIncidentPromptBlock(this.worklog),
      `\nChiến lược gợi ý tự động: ${job.routingReason || 'Tự động chọn'} (worker gợi ý: ${job.recommendedWorkerEngine || 'local-ai'})`,
      `\nDanh sách máy tính & điện thoại Android đang online:\n${rosterSummary}`,
      quotaHint ? `\n${quotaHint}` : '',
      catalogHint ? `\n${catalogHint}` : '',
      ecoLines.length > 0 ? `\nPhần mềm AI & Agents liên kết sẵn:\n${ecoLines.join('\n')}` : '',
      cloudHint ? `\n${cloudHint}` : '',
      vmHint ? `\n${vmHint}` : '',
      nasHydrated ? `\n${buildNasContextPromptBlock(nasHydrated)}` : '',
      (() => {
        try {
          const obsHint = this.obsidianVault?.buildAiMemoryContext(job.instruction, { projectName: job.projectName || '' });
          return obsHint ? `\n${obsHint}` : '';
        } catch {
          return '';
        }
      })(),
      allianceAdvisoryHint,
      job.projectName
        ? `\nDự án đích đang host tại: ${job.projectName} (hostNodeId=${job.hostNodeId}, projectId=${job.projectId})\nCấu trúc file dự án:\n${projectTree.slice(0, 120).join('\n')}`
        : '\n(Không gắn dự án code cố định — tự do chọn AI, Trình duyệt, Điều khiển PC, Điện thoại Android, Agents hoặc Cloud theo nhu cầu!)'
    ].filter(Boolean).join('\n');

    const poolPub = this.aiPool ? this.aiPool.getPublicState() : null;
    const hasOnlineApiForPlan = Boolean(
      this.callMeshExternalApi &&
      ((poolPub?.apiProviders || []).some((p) => p.enabled && !p.inCooldown && p.provider !== 'strata' && (p.hasKey || p.provider === 'custom')) ||
        roster.some((r) => (r.engines || []).includes('external-api')))
    );
    const hasCliForPlan = Boolean(
      (poolPub?.cliQuotaGraph?.items || []).some((it) => {
        if (it.status === 'exhausted' || it.remainingPct <= 5) return false;
        const st = this.telemetry?.getSummary?.(`node:${job.leadAi?.nodeId}:${it.id}`);
        return !(st && st.calls >= 3 && st.successRate === 0);
      }) ||
      roster.some((r) => (r.clis || []).some((cliId) => {
        const cbState = getSharedCircuitBreakers().state(nodeEngineKey(r.nodeId, cliId)).state;
        if (cbState === 'open') return false;
        const st = this.telemetry?.getSummary?.(`node:${r.nodeId}:${cliId}`);
        return !(st && st.calls >= 3 && st.successRate === 0);
      }))
    );
    const planEscDecision = shouldEscalatePlanner({
      instruction: job.instruction,
      projectTree,
      projectPath: job.projectPath,
      wantsLocalPrivacy: job.intent?.wantsLocalPrivacy,
      explicitPin: Boolean(job.explicitPin),
      leadAi: job.leadAi,
      hasOnlineApi: hasOnlineApiForPlan,
      hasCli: hasCliForPlan
    });

    const planFlow = this.matrix?.beginFlow({
      fromNodeId: job.leadAi.nodeId,
      fromNodeName: job.leadAi.nodeName,
      toNodeId: job.leadAi.nodeId,
      toNodeName: job.leadAi.nodeName,
      actionType: 'plan',
      sourceType: job.sourceType || 'chat_ai',
      taskLabel: job.taskLabel || job.instruction.slice(0, 64),
      actionLabel: planEscDecision.escalate
        ? 'Local AI gom ngữ cảnh → Nâng cấp Lập kế hoạch lên API/CLI mạnh'
        : 'AI Lead đang lập kế hoạch & chia việc',
      engine: job.leadAi.engine,
      model: job.leadAi.model,
      detail: job.instruction.slice(0, 100)
    });
    let planResp = null;
    if (planEscDecision.escalate) {
      const origPlanLead = `${job.leadAi.nodeName} (${job.leadAi.model || job.leadAi.engine})`;
      this.updateChatByJobId(job.id, {
        text: `🧠 ${planEscDecision.reason} (**${planEscDecision.preferredEngine}**)...`,
        meta: { status: 'planning' }
      });
      try {
        const smartPlanEsc = await this.escalateFromLocalAi({
          job,
          roster,
          messages: [
            { role: 'system', content: plannerSystem },
            { role: 'user', content: plannerUser }
          ],
          prompt: plannerUser,
          reason: planEscDecision.reason,
          failedEngine: job.leadAi.engine,
          bridgeOnly: true,
          temperature: SYSTEM_TOOL_AND_SYNTHESIS_TEMPERATURE
        });
        if (smartPlanEsc.escalated && smartPlanEsc.res && extractJsonObject(smartPlanEsc.res.reply || '')) {
          job.plannerEscalated = {
            from: origPlanLead,
            to: smartPlanEsc.res.model || smartPlanEsc.res.engine,
            reason: planEscDecision.reason
          };
          job.leadAi = {
            nodeId: smartPlanEsc.res.nodeId,
            nodeName: smartPlanEsc.res.nodeName,
            engine: smartPlanEsc.res.engine,
            model: smartPlanEsc.res.model
          };
          planResp = smartPlanEsc.res;
          this.matrix?.endFlow(planFlow, { status: 'done', model: planResp.model || job.leadAi.model });
        }
      } catch {}
    }

    if (!planResp) {
      let lastPlanDeltaAt = 0;
      const emitPlanDelta = (d) => {
        const now = Date.now();
        if (now - lastPlanDeltaAt < 1200) return;
        lastPlanDeltaAt = now;
        const chars = (d?.content?.length || 0) + (d?.thinking?.length || 0);
        if (chars > 0) {
          this.pushJobStep(job, 'plan', '🧠 Phân tích & Lập kế hoạch', 'running', `${job.leadAi.model} (${chars} ký tự)`);
          this.updateChatByJobId(job.id, {
            text: `🧭 *${job.routingReason || 'Đang điều phối'}*\n🧠 **${job.leadAi.nodeName} (${job.leadAi.model})** đang phân tích & lập kế hoạch (${chars} ký tự)...`,
            meta: { status: 'planning', steps: job.progressSteps }
          });
        }
      };
      try {
        const jobImageParts = Array.isArray(job.imageParts) ? job.imageParts : [];
        const jobImages = jobImageParts.map((p) => p?.base64).filter(Boolean);
        planResp = await this.callNodeAi({
          targetNodeId: job.leadAi.nodeId,
          engine: job.leadAi.engine,
          model: job.leadAi.model,
          pinEngine: Boolean(job.explicitPin),
          wantsLocalPrivacy: Boolean(job.intent?.wantsLocalPrivacy),
          images: jobImages,
          imageParts: jobImageParts,
          temperature: SYSTEM_TOOL_AND_SYNTHESIS_TEMPERATURE,
          signal: jobAbort?.signal || null,
          onDelta: emitPlanDelta,
          messages: [
            { role: 'system', content: plannerSystem },
            { role: 'user', content: plannerUser }
          ]
        });
        this.matrix?.endFlow(planFlow, { status: 'done', model: planResp.model || job.leadAi.model });
      } catch (err) {
        this.matrix?.endFlow(planFlow, { status: 'error', detail: err.message });
        // Auto-fallback across External API <-> CLI Rotation <-> Healthy Local AI <-> Web AI so chat never dies!
        const escPlan = await this.escalateFromLocalAi({
          job,
          roster,
          messages: [
            { role: 'system', content: plannerSystem },
            { role: 'user', content: plannerUser }
          ],
          prompt: plannerUser,
          images: Array.isArray(job.imageParts) ? job.imageParts.map((p) => p?.base64).filter(Boolean) : [],
          imageParts: Array.isArray(job.imageParts) ? job.imageParts : [],
          reason: err.message,
          failedEngine: job.leadAi.engine,
          bridgeOnly: true,
          temperature: SYSTEM_TOOL_AND_SYNTHESIS_TEMPERATURE,
          signal: jobAbort?.signal || null,
          onDelta: () => this.touchJobActivity(job)
        });
        if (escPlan.escalated && escPlan.res) {
          this.updateChatByJobId(job.id, {
            text: `⚠️ Lead ${job.leadAi.engine} gặp lỗi (${err.message}).\n⚡ Tự động đẩy lập kế hoạch sang **${escPlan.res.nodeName} (${escPlan.res.model})**...`,
            meta: { status: 'planning' }
          });
          job.leadAi = { nodeId: escPlan.res.nodeId, nodeName: escPlan.res.nodeName, engine: escPlan.res.engine, model: escPlan.res.model };
          planResp = escPlan.res;
        } else {
          const scoreFbNode = (r) => {
            const eng = r.splashAvailable ? 'splash' : (r.omlxAvailable ? 'omlx' : (r.ollamaAvailable ? 'local-ai' : (r.lmstudioAvailable ? 'lmstudio' : 'local-ai')));
            const mdl = (eng === 'splash' ? r.splashModels?.[0] : eng === 'omlx' ? r.omlxModels?.[0] : '') || r.activeModel || r.models?.[0] || '';
            const bonus = (eng === 'splash' || eng === 'omlx') ? 18 : 0;
            return { r, engine: eng, model: mdl, score: estimateModelTierScore(mdl) + bonus + (Number(r.vramGb) || 0) * 0.2 };
          };
          const fbCandidates = [...roster]
            .filter((r) => isLocalCapableRosterNode(r) && (r.nodeId !== job.leadAi.nodeId || !['local-ai', 'splash', 'omlx'].includes(job.leadAi.engine)))
            .map(scoreFbNode)
            .sort((a, b) => (b.score - a.score) || (Number(Boolean(!b.r.busy)) - Number(Boolean(!a.r.busy))));
          const bestFb = fbCandidates[0] || null;
          const fallbackNode = bestFb?.r || null;
          const fbEngine = bestFb?.engine || 'local-ai';
          const canFallbackLocal = Boolean(fallbackNode && (fallbackNode.nodeId !== job.leadAi.nodeId || job.leadAi.engine !== fbEngine));
          if (canFallbackLocal) {
            const fbModel = bestFb.model || fallbackNode.activeModel || fallbackNode.models?.[0] || 'auto';
            this.updateChatByJobId(job.id, {
              text: `⚠️ Lead ${job.leadAi.nodeName} gặp lỗi (${err.message}).\n🔄 Tự động chuyển dự phòng sang **${fallbackNode.nodeName} (${fbModel})** để tiếp tục phân bổ...`,
              meta: { status: 'planning' }
            });
            job.leadAi = { nodeId: fallbackNode.nodeId, nodeName: fallbackNode.nodeName, engine: fbEngine, model: fbModel };
            planResp = await this.callNodeAi({
              targetNodeId: fallbackNode.nodeId,
              engine: fbEngine,
              model: fbModel,
              temperature: SYSTEM_TOOL_AND_SYNTHESIS_TEMPERATURE,
              messages: [
                { role: 'system', content: plannerSystem },
                { role: 'user', content: plannerUser }
              ]
            });
          } else {
            throw err;
          }
        }
      }
    }

    if (job.leadAi.engine === 'local-ai' && !extractJsonObject(planResp?.reply || '')) {
      const planCheck = isLocalAiFailureOrInadequate(planResp?.reply || '');
      if (planCheck.inadequate || /^\s*\{\s*"mode"\s*:\s*"delegate"/i.test(String(planResp?.reply || ''))) {
        const escPlan2 = await this.escalateFromLocalAi({
          job,
          roster,
          messages: [
            { role: 'system', content: plannerSystem },
            { role: 'user', content: plannerUser }
          ],
          prompt: plannerUser,
          reason: planCheck.reason || 'Kế hoạch JSON từ Local AI bị cắt',
          bridgeOnly: true,
          temperature: SYSTEM_TOOL_AND_SYNTHESIS_TEMPERATURE
        });
        if (escPlan2.escalated && escPlan2.res?.reply) {
          job.leadAi = { nodeId: escPlan2.res.nodeId, nodeName: escPlan2.res.nodeName, engine: escPlan2.res.engine, model: escPlan2.res.model };
          planResp = escPlan2.res;
        }
      }
    }

    if (this.cancelledJobs.has(job.id) || job.status === 'cancelled' || job.error) {
      return;
    }

    let plan = extractJsonObject(planResp.reply);
    const forceCheck = job.forceDelegate
      ? {
          forceDelegate: true,
          reason: job.forcedShellPlan?.planSummary || 'Yêu cầu kiểm tra thực tế/chạy lệnh trên node — bắt buộc mode="delegate" với engine="shell".',
          suggestedSubtasks: job.forcedShellPlan?.subtasks || evaluateForceDelegateGuard(job.instruction, { roster }).suggestedSubtasks
        }
      : evaluateForceDelegateGuard(job.instruction, { roster });
    const planWantsDirect = !plan || plan.mode === 'answer_only' || plan.mode === 'direct' || !Array.isArray(plan.subtasks) || plan.subtasks.length === 0;
    const planMissingShellForForced = forceCheck.forceDelegate && (planWantsDirect || !plan.subtasks.some((s) => isShellEngine(s)));
    if (planMissingShellForForced && Array.isArray(forceCheck.suggestedSubtasks) && forceCheck.suggestedSubtasks.length > 0) {
      plan = {
        mode: 'delegate',
        planSummary: (plan && plan.planSummary) || forceCheck.reason || 'Thực thi lệnh kiểm tra thực tế trên node mục tiêu',
        subtasks: forceCheck.suggestedSubtasks,
        verifyCommand: ''
      };
    }

    // Site A: If Lead AI responded to an action/audit prompt with 0 subtasks & hollow ack, nudge ONCE to execute real tools.
    if ((!plan || plan.mode === 'answer_only' || plan.mode === 'direct' || !Array.isArray(plan.subtasks) || plan.subtasks.length === 0) && !job._zeroToolNudgeTried) {
      const firstAns = String(plan?.directReply || planResp.reply || '').trim();
      if (shouldNudgeZeroToolActionReply({ instruction: job.instruction, reply: firstAns, toolCallCount: 0 })) {
        job._zeroToolNudgeTried = true;
        this.pushJobStep(job, 'nudge-tool', '🔁 0 tool call — nhắc Lead AI gọi tool thật (1/1)', 'running');
        try {
          const nudgeResp = await this.callNodeAi({
            targetNodeId: job.leadAi.nodeId,
            engine: job.leadAi.engine,
            model: job.leadAi.model,
            temperature: SYSTEM_TOOL_AND_SYNTHESIS_TEMPERATURE,
            signal: jobAbort?.signal || null,
            messages: [
              { role: 'system', content: plannerSystem },
              { role: 'user', content: plannerUser },
              { role: 'assistant', content: String(planResp.reply || '').slice(0, 1500) },
              { role: 'user', content: ZERO_TOOL_NUDGE_PROMPT }
            ]
          });
          if (nudgeResp?.reply) {
            planResp = nudgeResp;
            plan = extractJsonObject(nudgeResp.reply);
          }
        } catch {}
        this.pushJobStep(job, 'nudge-tool', '🔁 Đã nhắc Lead AI gọi tool thật (1/1)', Array.isArray(plan?.subtasks) && plan.subtasks.length > 0 ? 'done' : 'warning');
      }
    }

    // If Lead AI answered directly or returned prose instead of delegation plan
    if (!plan || plan.mode === 'answer_only' || plan.mode === 'direct' || !Array.isArray(plan.subtasks) || plan.subtasks.length === 0) {
      const answer = String(plan?.directReply || planResp.reply || '').trim();
      const looksBrokenJson = !plan && /^\s*\{\s*"mode"\s*:\s*"delegate"/i.test(answer);
      const stillHollowAfterNudge = Boolean(job._zeroToolNudgeTried) && shouldNudgeZeroToolActionReply({ instruction: job.instruction, reply: answer, toolCallCount: 0 });
      const rawAnswerSummary = looksBrokenJson
        ? `⚠️ Lead AI trả về kế hoạch JSON chưa hoàn chỉnh (có thể do hết ngữ cảnh/timeout):\n\n${answer}`
        : (stillHollowAfterNudge
          ? enforceHonestPartialFailureSummary({
              summary: answer,
              failedParts: [{ title: 'Thực thi tool', error: 'AI trả về 0 tool call sau 1 lần nhắc bắt buộc gọi tool thật' }],
              totalParts: 1
            }).summary
          : answer);
      const zeroGuardPlan = guardZeroSubtaskReply({
        reply: rawAnswerSummary,
        executedSubtasks: 0,
        hasLiveTelemetry: Boolean(plannerLiveTelemetry),
        instruction: job.instruction,
        mode: job.mode || 'direct'
      });
      const finalSt = (looksBrokenJson || stillHollowAfterNudge || zeroGuardPlan.blocked) ? 'warning' : 'done';
      job.status = finalSt;
      job.executedSubtasks = 0;
      job.finalSummary = zeroGuardPlan.blocked ? zeroGuardPlan.reply : rawAnswerSummary;
      job.finishedAt = new Date().toISOString();
      this._setWorkflowStage(job, 'plan', looksBrokenJson ? 'error' : 'done');
      this._setWorkflowStage(job, 'execute', 'skipped');
      this._setWorkflowStage(job, 'sync', 'skipped');
      this._setWorkflowStage(job, 'verify', 'skipped');
      this._setWorkflowStage(job, 'done', finalSt);
      this.saveJobs();
      this.updateChatByJobId(job.id, {
        text: job.finalSummary,
        meta: {
          status: finalSt,
          executedSubtasks: 0,
          noCommandExecuted: true,
          ...(zeroGuardPlan.blocked ? { simulatedReportBlocked: true } : {})
        }
      });
      this.scheduleAutoTitleConversation(job.conversationId, { leadAi: job.leadAi, roster });
      try { this.onJobFinished?.(job); } catch {}
      return;
    }

    // Normalize & validate planned subtasks against live roster + hardware-aware allocator
    const androidNodes = roster.filter((r) => r.deviceType === 'mobile' || r.platform === 'android');
    const desktopNodes = roster.filter((r) => r.deviceType !== 'mobile' && r.platform !== 'android');
    const selfNode = desktopNodes.find((r) => r.isSelf) || desktopNodes[0] || roster[0];
    const hwNodeList = Array.isArray(rawNodes) && rawNodes.length > 0 ? rawNodes : roster;
    const hwNodeById = new Map(hwNodeList.map((n) => [n.nodeId, n]));
    const activeLoadByWave = new Map();
    const rawSubs = plan.subtasks.slice(0, 10);
    const rawSubById = new Map(rawSubs.map((s, i) => [s.id || `sub-${i + 1}`, s]));
    const waveDepthMemo = new Map();
    const getSubWaveDepth = (subId, visiting = new Set()) => {
      if (waveDepthMemo.has(subId)) return waveDepthMemo.get(subId);
      if (visiting.has(subId)) return 0;
      visiting.add(subId);
      const item = rawSubById.get(subId);
      const deps = Array.isArray(item?.deps) ? item.deps : [];
      let d = 0;
      for (const depId of deps) {
        if (rawSubById.has(String(depId))) {
          d = Math.max(d, getSubWaveDepth(String(depId), visiting) + 1);
        }
      }
      visiting.delete(subId);
      waveDepthMemo.set(subId, d);
      return d;
    };
    const isTinyOnlyNode = (node) => {
      const ms = Array.isArray(node?.models) ? node.models : [];
      return ms.length > 0 && !ms.some((m) => /(12b|14b|20b|24b|27b|30b|32b|35b|70b|72b|qwen4|qwen3\.5)/i.test(String(m)));
    };
    const hwPolicy = wf.hardwarePolicy || {};
    const quotaById = new Map((quotaGraph?.items || []).map((it) => [it.id, it]));
    const stagesCfg = Array.isArray(wf.stagesConfig) ? wf.stagesConfig : [];
    const findStagePin = (role) => {
      const r = String(role || '').toLowerCase();
      if (r.includes('research')) return stagesCfg.find((st) => st.id === 'researcher');
      if (r.includes('review')) return stagesCfg.find((st) => st.id === 'reviewer');
      if (r.includes('test') || r.includes('verify')) return stagesCfg.find((st) => st.id === 'tester');
      return stagesCfg.find((st) => st.id === 'coder');
    };

    const LOCAL_LLM_ENGINES = new Set(['local-ai', 'splash', 'omlx', 'lmstudio', 'unsloth', 'strata', 'basalt', 'magnitude', 'gpt4all']);
    const mergedDesktopNodes = desktopNodes.map((d) => {
      const raw = hwNodeById.get(d.nodeId) || {};
      const splashModels = (Array.isArray(d.splashModels) && d.splashModels.length > 0) ? d.splashModels : (Array.isArray(raw.splashModels) ? raw.splashModels : []);
      const omlxModels = (Array.isArray(d.omlxModels) && d.omlxModels.length > 0) ? d.omlxModels : (Array.isArray(raw.omlxModels) ? raw.omlxModels : []);
      const models = (Array.isArray(d.models) && d.models.length > 0) ? d.models : (Array.isArray(raw.models) ? raw.models : []);
      const mergedActive = Math.max(
        Number(raw.activeWorkCount ?? raw.active_work?.count ?? 0) || 0,
        Number(d.activeWorkCount ?? d.active_work?.count ?? 0) || 0
      );
      return {
        ...raw,
        ...d,
        splashAvailable: Boolean(d.splashAvailable || raw.splashAvailable || splashModels.length > 0),
        splashModels,
        omlxAvailable: Boolean(d.omlxAvailable || raw.omlxAvailable || omlxModels.length > 0),
        omlxModels,
        models,
        activeWorkCount: mergedActive,
        maxConcurrency: Number(d.maxConcurrency ?? d.max_concurrency ?? raw.maxConcurrency ?? raw.max_concurrency ?? 4) || 4
      };
    });

    job.planSummary = plan.planSummary || `Đã chia thành ${plan.subtasks.length} công việc con.`;
    job.subtasks = rawSubs.map((s, idx) => {
      const subId = s.id || `sub-${idx + 1}`;
      const waveDepth = getSubWaveDepth(subId);
      if (!activeLoadByWave.has(waveDepth)) activeLoadByWave.set(waveDepth, {});
      const activeLoadByNode = activeLoadByWave.get(waveDepth);
      let targetNode = roster.find((r) => r.nodeId === s.targetNodeId) || selfNode || roster[0];
      let eng = normalizePlannedEngine(s.engine || job.recommendedWorkerEngine || 'local-ai', targetNode);
      let preferredSynthModel = '';
      let hwScore = null;
      let hwReason = '';

      // Apply user-configured stage pin (if enabled and set)
      const stagePin = findStagePin(s.role);
      if (stagePin?.enabled) {
        if (stagePin.preferredNodeId && stagePin.preferredNodeId !== 'auto') {
          const pinnedNode = roster.find((r) => r.nodeId === stagePin.preferredNodeId);
          if (pinnedNode) targetNode = pinnedNode;
        }
        if (stagePin.preferredEngine && stagePin.preferredEngine !== 'auto') {
          eng = stagePin.preferredEngine;
        }
      }

      // Quota guard for CLI engines: avoid exhausted CLIs (<= 5% or all accounts in cooldown)
      if (['agy', 'opencode', 'claude', 'codex', 'gemini', 'openclaw', 'hermes'].includes(eng)) {
        const qInfo = quotaById.get(eng);
        if (qInfo && (qInfo.status === 'exhausted' || qInfo.remainingPct <= 5)) {
          const bestHealthyCli = (quotaGraph?.items || []).find((x) => x.kind === 'cli' && x.installed && x.status !== 'exhausted' && x.remainingPct > 5);
          if (bestHealthyCli) {
            hwReason = `${eng} hết quota → chuyển ${bestHealthyCli.id} (${bestHealthyCli.remainingPct}%)`;
            eng = bestHealthyCli.id;
          } else if (desktopNodes.some((d) => isLocalCapableRosterNode(d))) {
            hwReason = `${eng} hết quota → chuyển Local AI`;
            eng = 'local-ai';
          }
        }
      }

      const isSynthOrAnalysis = isSynthesisOrAnalysisSubtask({ ...s, engine: eng }, rawSubs);
      const pinnedLeadNode = job.explicitPin && LOCAL_LLM_ENGINES.has(job.leadAi?.engine)
        ? desktopNodes.find((d) => d.nodeId === job.leadAi.nodeId && isLocalCapableRosterNode(d))
        : null;
      let pickedSynth = null;
      if (!stagePin?.enabled && !pinnedLeadNode && hwPolicy.mode !== 'manual' && LOCAL_LLM_ENGINES.has(eng) && isSynthOrAnalysis) {
        pickedSynth = selectStrongestSynthesisWorker(mergedDesktopNodes, {
          activeLoadByNode,
          poolKey: 'synthesis-w2',
          scoreTolerance: 10,
          advanceCursor: true
        });
        if (pickedSynth) {
          targetNode = roster.find((r) => r.nodeId === pickedSynth.nodeId) || pickedSynth.node;
          eng = pickedSynth.engine;
          preferredSynthModel = pickedSynth.model;
          hwScore = pickedSynth.score;
          hwReason = pickedSynth.reason;
        }
      }

      if (pickedSynth) {
        // Already assigned strongest available synthesis worker
      } else if (eng === 'android-agent' || eng === 'android-gemini') {
        if (targetNode.deviceType !== 'mobile' && targetNode.platform !== 'android' && androidNodes.length > 0) {
          targetNode = androidNodes[0];
        }
      } else if (eng === 'computer-control' || eng === 'browser-control' || eng === 'vm-agent' || eng === 'cloud-action' || eng.startsWith('ecosystem:')) {
        if (targetNode.deviceType === 'mobile' || targetNode.platform === 'android') {
          targetNode = selfNode || targetNode;
        }
      } else if (eng === 'external-api' || eng === 'auto-rotate' || eng === 'web-ai' || eng === 'image-gen' || eng === 'splash' || eng === 'omlx' || eng === 'lmstudio' || eng === 'unsloth' || eng === 'strata' || eng === 'basalt' || eng === 'magnitude' || eng === 'shell') {
        if (eng === 'shell' && job.hostNodeId && (!s.targetNodeId || targetNode.deviceType === 'mobile')) {
          const hostNode = roster.find((r) => r.nodeId === job.hostNodeId && r.online !== false && r.deviceType !== 'mobile');
          if (hostNode) targetNode = hostNode;
        } else if (targetNode.deviceType === 'mobile' && eng !== 'shell') {
          targetNode = selfNode || targetNode;
        }
      } else if (eng === 'local-ai') {
        if (pinnedLeadNode) {
          targetNode = pinnedLeadNode;
          hwReason = `Giữ nguyên máy & model đã chọn (${pinnedLeadNode.nodeName})`;
        } else if (hwPolicy.mode !== 'manual' && desktopNodes.length > 0) {
          const leadHasLarge = Boolean(job.leadAi?.model && /(12b|14b|20b|24b|27b|30b|32b|35b|70b|72b|qwen4|qwen3\.5)/i.test(String(job.leadAi.model)));
          const allOllamaNodes = desktopNodes.filter((d) => isLocalCapableRosterNode(d));
          const capablePool = leadHasLarge
            ? allOllamaNodes.filter((d) => !isTinyOnlyNode(d))
            : allOllamaNodes;
          const poolToScore = capablePool.length > 0 ? capablePool : allOllamaNodes;
          const candidates = poolToScore
            .map((d) => {
              const mergedNode = { ...(hwNodeById.get(d.nodeId) || {}), ...d };
              const sc = scoreNodeForSubtask(mergedNode, { ...s, engine: 'local-ai' }, hwPolicy, activeLoadByNode);
              return { rosterNode: d, ...sc };
            })
            .sort((a, b) => b.score - a.score);
          if (candidates.length > 0) {
            const picked = candidates[0];
            targetNode = picked.rosterNode;
            hwScore = picked.score;
            hwReason = picked.reason;
          }
        }
        if (!isLocalCapableRosterNode(targetNode)) {
          const fallbackLocal = desktopNodes.find((r) => isLocalCapableRosterNode(r));
          if (fallbackLocal) targetNode = fallbackLocal;
          else eng = targetNode.engines.includes('external-api') ? 'external-api' : (targetNode.clis[0] || 'shell');
        }
        if (eng === 'local-ai' && !targetNode.ollamaAvailable && isLocalCapableRosterNode(targetNode)) {
          eng = targetNode.splashAvailable ? 'splash' : (targetNode.omlxAvailable ? 'omlx' : (targetNode.lmstudioAvailable ? 'lmstudio' : (targetNode.unslothAvailable ? 'unsloth' : 'local-ai')));
        }
      } else if (!targetNode.clis.includes(eng)) {
        const cliHolder = desktopNodes.find((r) => r.clis.includes(eng));
        if (cliHolder) targetNode = cliHolder;
        else eng = isLocalCapableRosterNode(targetNode) ? (targetNode.ollamaAvailable ? 'local-ai' : (targetNode.splashAvailable ? 'splash' : (targetNode.omlxAvailable ? 'omlx' : 'local-ai'))) : (targetNode.engines.includes('external-api') ? 'external-api' : (targetNode.clis[0] || 'shell'));
      }

      if (targetNode?.nodeId) {
        activeLoadByNode[targetNode.nodeId] = (activeLoadByNode[targetNode.nodeId] || 0) + 1;
      }

      const preferredPinnedMod = job.explicitPin && job.leadAi?.engine === 'local-ai' && targetNode.nodeId === job.leadAi?.nodeId && job.leadAi?.model && targetNode.models.includes(job.leadAi.model)
        ? job.leadAi.model
        : '';
      const subtaskType = classifySubtaskType({ ...s, engine: eng }, job.instruction);
      // Never route tool-requiring subtasks (shell_command / code_edit) to text-only Cloud APIs
      if (isTextOnlyCloudApiEngine(eng) && requiresNodeToolExecution({ ...s, engine: eng, subtaskType })) {
        const cliHolder = desktopNodes.find((r) => Array.isArray(r.clis) && r.clis.length > 0);
        const localHolder = desktopNodes
          .filter((r) => isLocalCapableRosterNode(r))
          .sort((a, b) => {
            const sa = estimateModelTierScore(a.splashModels?.[0] || a.omlxModels?.[0] || a.activeModel || a.models?.[0] || '') + ((a.splashAvailable || a.omlxAvailable) ? 18 : 0);
            const sb = estimateModelTierScore(b.splashModels?.[0] || b.omlxModels?.[0] || b.activeModel || b.models?.[0] || '') + ((b.splashAvailable || b.omlxAvailable) ? 18 : 0);
            return sb - sa;
          })[0] || null;
        if (cliHolder && subtaskType === 'code_edit') {
          targetNode = cliHolder;
          eng = 'auto-rotate';
          hwReason = 'Tác vụ cần công cụ file/shell → chuyển sang CLI node thay vì Cloud API text-only';
        } else if (localHolder) {
          targetNode = localHolder;
          eng = subtaskType === 'shell_command'
            ? 'shell'
            : (localHolder.splashAvailable ? 'splash' : (localHolder.omlxAvailable ? 'omlx' : 'local-ai'));
          hwReason = 'Tác vụ cần công cụ file/shell → chuyển về node local mạnh nhất thay vì Cloud API text-only';
        }
      }
      const mod = preferredSynthModel
        ? preferredSynthModel
        : (LOCAL_LLM_ENGINES.has(eng)
          ? (preferredPinnedMod
            || (eng === 'splash' ? (targetNode.splashModels?.[0] || targetNode.activeModel || targetNode.models?.[0])
              : eng === 'omlx' ? (targetNode.omlxModels?.[0] || targetNode.activeModel || targetNode.models?.[0])
                : eng === 'strata' ? (targetNode.strataModels?.[0] || targetNode.activeModel || targetNode.models?.[0])
                  : eng === 'basalt' ? (targetNode.basaltModels?.[0] || targetNode.activeModel || targetNode.models?.[0])
                    : eng === 'magnitude' ? (targetNode.magnitudeModels?.[0] || targetNode.activeModel || targetNode.models?.[0])
                      : eng === 'lmstudio' ? (targetNode.lmstudioModels?.[0] || targetNode.activeModel || targetNode.models?.[0])
                        : eng === 'unsloth' ? (targetNode.unslothModels?.[0] || targetNode.activeModel || targetNode.models?.[0])
                          : (targetNode.activeModel || (s.model && targetNode.models?.includes(s.model) ? s.model : '') || targetNode.models?.[0]))
            || eng)
          : (s.model || eng));

      const rawCommand = typeof s.command === 'string'
        ? s.command.trim()
        : (typeof s.cmd === 'string' ? s.cmd.trim() : '');
      const rawDescription = typeof s.description === 'string'
        ? s.description.trim()
        : (typeof s.prompt === 'string'
          ? s.prompt.trim()
          : (rawCommand && typeof s.instruction === 'string' && s.instruction.trim() !== rawCommand ? s.instruction.trim() : ''));
      const subInstruction = isShellEngine(eng)
        ? (rawCommand || (typeof s.instruction === 'string' ? s.instruction.trim() : ''))
        : (s.instruction || job.instruction);

      return {
        id: s.id || `sub-${idx + 1}`,
        title: s.title || `Việc con #${idx + 1}`,
        role: String(s.role || (subtaskType === 'code_edit' ? 'coder' : 'researcher')).trim(),
        subtaskType,
        bypassCodeEditGate: false,
        selfHealAttempts: 0,
        selfHealHistory: [],
        selfHealSummary: '',
        deps: Array.isArray(s.deps) ? s.deps.map((d) => String(d)) : [],
        targetNodeId: targetNode.nodeId,
        targetNodeName: targetNode.nodeName,
        engine: eng,
        model: mod,
        hardwareScore: hwScore,
        hardwareReason: hwReason,
        waveIndex: 1,
        actions: Array.isArray(s.actions) ? s.actions : null,
        readFiles: Array.isArray(s.readFiles) ? s.readFiles : [],
        targetFiles: Array.isArray(s.targetFiles) ? s.targetFiles : [],
        command: rawCommand,
        description: rawDescription,
        instruction: subInstruction,
        status: 'pending',
        exitCode: null,
        stdout: '',
        stderr: '',
        output: '',
        patchesCount: 0,
        modifiedFiles: [],
        durationMs: 0,
        retriedFrom: null,
        error: null
      };
    });

    // Build DAG execution waves (zero-conflict file locks + GPU concurrency cap)
    const defaultPerGpu = (cfg.parallelLocalEngines !== false && hwPolicy.mode !== 'resource-saver') ? 2 : 1;
    const waves = buildExecutionWaves(job.subtasks, {
      fileLocking: wf.fileLocking !== false,
      maxParallelTotal: hwPolicy.maxParallelTotal || 4,
      maxParallelPerGpuNode: hwPolicy.maxParallelPerGpuNode || defaultPerGpu
    });
    const subById = new Map(job.subtasks.map((s) => [s.id, s]));
    const allLockedFiles = new Set();
    if (job.workflow) {
      job.workflow.waves = waves.map((w) => {
        for (const subItem of w.subtasks) {
          const liveSub = subById.get(subItem.id);
          if (liveSub) liveSub.waveIndex = w.waveIndex;
        }
        for (const f of w.fileLocks || []) allLockedFiles.add(f);
        return {
          waveIndex: w.waveIndex,
          subtaskIds: w.subtaskIds,
          fileLocks: w.fileLocks || []
        };
      });
      job.workflow.fileLocks = Array.from(allLockedFiles);
    }

    this._setWorkflowStage(job, 'plan', 'done', `${waves.length} wave`);
    this._setWorkflowStage(job, 'execute', 'running', `Wave 1/${waves.length}`);
    this.pushJobStep(job, 'plan', '🧠 Lập kế hoạch công việc', 'done', job.planSummary || `${job.subtasks.length} bước`);
    for (const sub of job.subtasks) {
      this.pushJobStep(job, `sub:${sub.id}`, sub.title, 'pending', sub.targetNodeName);
    }
    job.status = 'running';
    this.saveJobs();
    this.postBusMessage({
      from: `${job.leadAi.nodeName} (${job.leadAi.model})`,
      to: 'all',
      channel: job.id,
      content: `Kế hoạch (${wf.presetName}): ${job.planSummary} (${job.subtasks.length} việc con / ${waves.length} Wave)`
    });
    const renderLiveProgressText = (note = '') => {
      const doneSteps = job.subtasks.filter((s) => s.status === 'done' || s.status === 'warning').length;
      const stepLines = job.subtasks.map((s, i) => {
        const ic = s.status === 'done' ? '✅' : s.status === 'warning' ? '⚠️' : s.status === 'error' ? '❌' : s.status === 'running' ? '⏳' : '🕒';
        const base = `${ic} **Bước ${i + 1}: ${s.title}** (*${s.targetNodeName} • ${s.model || s.engine}*)`;
        if (s.status === 'done' || s.status === 'warning') {
          const preview = String(s.handoffNote || s.output || '').replace(/\s+/g, ' ').trim().slice(0, 320);
          return preview ? `${base}\n   → ${preview}` : base;
        }
        if (s.status === 'error' && s.error) {
          return `${base}\n   → ❌ ${String(s.error).slice(0, 220)}`;
        }
        return base;
      });
      return [
        `📋 **Kế hoạch thực hiện:** ${job.planSummary}`,
        note ? `🔄 *${note}* (${doneSteps}/${job.subtasks.length} bước hoàn tất)` : '',
        '',
        ...stepLines
      ].filter(Boolean).join('\n');
    };
    this.updateChatByJobId(job.id, {
      text: renderLiveProgressText('Bắt đầu thực hiện bước đầu tiên'),
      meta: { status: 'running', steps: job.progressSteps, downloads: job.downloads || [] }
    });

    // 3. Execute DAG waves sequentially; subtasks inside each wave run in parallel!
    const allPatches = [];
    const maxRetries = Math.max(0, Math.min(3, Number(wf.maxRetries ?? 1) || 0));

    for (const wave of waves) {
      if (this.cancelledJobs.has(job.id) || job.workflow?.cancelled) {
        for (const sub of job.subtasks) {
          if (sub.status === 'pending') {
            sub.status = 'cancelled';
            sub.error = 'Đã dừng theo yêu cầu người dùng';
          }
        }
        job.status = 'cancelled';
        this._setWorkflowStage(job, 'execute', 'cancelled');
        this._setWorkflowStage(job, 'done', 'cancelled');
        job.finishedAt = new Date().toISOString();
        this.saveJobs();
        return;
      }

      this._setWorkflowStage(job, 'execute', 'running', `Wave ${wave.waveIndex}/${waves.length}`);
      this.saveJobs();

      await Promise.all(
        wave.subtaskIds.map(async (subId) => {
          const sub = subById.get(subId);
          if (!sub || this.cancelledJobs.has(job.id) || jobAbort?.signal?.aborted) return;
          sub.status = 'running';
          this.pushJobStep(job, `sub:${sub.id}`, sub.title, 'running', sub.targetNodeName);
          this.saveJobs();
          this.updateChatByJobId(job.id, {
            text: renderLiveProgressText(`Đang làm: ${sub.title}`),
            meta: { status: 'running', steps: job.progressSteps }
          });

          // For engine=shell, bypass ALL prompt/rule/harness/memory/handoff injection strictly.
          const isShellSub = isShellEngine(sub);
          const interAiBlock = isShellSub ? '' : buildInterAiHandoffBlock(job, sub, subById, roster);
          let obsWorkerHint = '';
          if (!isShellSub) {
            try {
              obsWorkerHint = this.obsidianVault?.buildAiMemoryContext(`${sub.title} ${sub.instruction}`, { projectName: job.projectName || '', maxChars: 1400 }) || '';
            } catch {}
          }
          const workerProjectCtx = isShellSub ? '' : this._getProjectContextBlock(job, 2200);
          const preparedInput = prepareSubtaskExecutionInput(sub, {
            workerProjectCtx,
            interAiBlock,
            obsWorkerHint,
            skillsRulesHint,
            harness: effectiveHarness,
            localMemory: this.localMemory
          });
          let effectiveInstruction = preparedInput.instruction;
          const subHarness = preparedInput.harness;
          const baseInstruction = effectiveInstruction;

          if (preparedInput.isShell && !preparedInput.ok) {
            sub.status = 'error';
            sub.exitCode = 2;
            sub.stdout = '';
            sub.stderr = preparedInput.error;
            sub.error = preparedInput.error;
            sub.errorCode = preparedInput.errorCode;
            sub.output = preparedInput.error;
            sub.commandOutputs = [{
              command: sub.command || '',
              exitCode: 2,
              stdout: '',
              stderr: preparedInput.error,
              output: preparedInput.error,
              blocked: true,
              blockCode: preparedInput.errorCode
            }];
            this.saveJobs();
            if (!this.cancelledJobs.has(job.id) && !jobAbort?.signal?.aborted) {
              this.pushJobStep(job, `sub:${sub.id}`, sub.title, 'error', `Chặn shell: ${String(sub.error).slice(0, 60)}`);
              this.updateChatByJobId(job.id, {
                text: renderLiveProgressText(`Gặp lỗi ở bước: ${sub.title}`),
                meta: { status: 'running', steps: job.progressSteps, downloads: job.downloads || [] }
              });
            }
            return;
          }

          let attempt = 0;
          const triedNodeIds = new Set();
          // Error-aware self-healing retry loop: max_self_heal = 2 default, every retry MUST change strategy/node/model
          let healRound = 0;
          const MAX_HEAL_ROUNDS = Math.max(0, Math.min(10, Number(wf.maxSelfHeal ?? wf.maxHealRounds ?? DEFAULT_MAX_SELF_HEAL)));
          const triedStrategies = new Set();
          const healNodesTried = new Set(sub.targetNodeId ? [sub.targetNodeId] : []);
          const healAttemptedSteps = [
            'Đã tra MCP Memory / Local Memory / Project Context trước khi thực thi'
          ];
          const tryHeal = async (reasonRaw, { workerRes = null, rawOutput = '' } = {}) => {
            if (this.cancelledJobs.has(job.id) || job.status === 'cancelled' || job.workflow?.cancelled || jobAbort?.signal?.aborted) return false;
            const errorCode = classifySubtaskFailure(reasonRaw, { sub, workerRes });
            sub.errorCode = errorCode;
            const planHeal = planSelfHealRecovery({
              errorCode,
              reasonRaw,
              sub,
              roster,
              hostNodeId: job.hostNodeId || '',
              triedStrategies,
              triedNodes: healNodesTried,
              healRound,
              maxSelfHeal: MAX_HEAL_ROUNDS,
              checkpointNote: sub.handoffNote || ''
            });
            if (planHeal.acceptExistingOutputIfValid && rawOutput && !/^(Lỗi:|🚫)/i.test(String(rawOutput).trim())) {
              sub.subtaskType = planHeal.nextSubtaskType || 'text_qa';
              sub.bypassCodeEditGate = true;
              sub.output = rawOutput;
              sub.error = '';
              sub.blockedByVerify = false;
              sub.dishonestCompletionBlocked = false;
              sub.status = 'done';
              sub.selfHealAttempts = healRound + 1;
              sub.selfHealHistory = Array.isArray(sub.selfHealHistory) ? sub.selfHealHistory : [];
              sub.selfHealHistory.push({ round: healRound + 1, errorCode, strategy: planHeal.strategy, detail: planHeal.detail });
              if (Array.isArray(job.blockedVerifySubtasks)) {
                job.blockedVerifySubtasks = job.blockedVerifySubtasks.filter((b) => b.id !== sub.id);
              }
              try {
                this.postBusMessage({
                  from: 'orchestrator',
                  channel: job.id,
                  content: `✅ Tự khắc phục [${errorCode}]: "${sub.title}" được phân loại lại sang ${sub.subtaskType} (read-only) — bỏ chặn anti-cheat.`
                });
              } catch {}
              this.saveJobs();
              return 'recovered-in-place';
            }
            if (!planHeal.canRetry) {
              sub.selfHealSummary = planHeal.summary || '';
              healAttemptedSteps.push(`Circuit breaker [${errorCode}]: ${planHeal.summary}`);
              await this._escalateToHelpRequest(job, sub, reasonRaw, { final: true, attemptedSteps: healAttemptedSteps });
              return false;
            }
            triedStrategies.add(planHeal.strategyKey);
            if (planHeal.nextNodeId) healNodesTried.add(planHeal.nextNodeId);
            healRound++;
            sub.selfHealAttempts = healRound;
            sub.selfHealHistory = Array.isArray(sub.selfHealHistory) ? sub.selfHealHistory : [];
            sub.selfHealHistory.push({ round: healRound, errorCode, strategy: planHeal.strategy, detail: planHeal.detail });
            healAttemptedSteps.push(`Vòng ${healRound}/${MAX_HEAL_ROUNDS} [${errorCode} • ${planHeal.strategy}]: ${planHeal.detail}`);
            await this._escalateToHelpRequest(job, sub, reasonRaw, { final: false, attemptedSteps: healAttemptedSteps });
            attempt = 0;
            triedNodeIds.clear();
            if (planHeal.nextSubtaskType) sub.subtaskType = planHeal.nextSubtaskType;
            if (typeof planHeal.bypassCodeEditGate === 'boolean') sub.bypassCodeEditGate = planHeal.bypassCodeEditGate;
            if (!isShellExecutionSubtask(sub)) {
              if (planHeal.nextNodeId && planHeal.nextNodeId !== sub.targetNodeId) {
                sub.retriedFrom = sub.retriedFrom || `${sub.targetNodeName} (${sub.engine})`;
                sub.targetNodeId = planHeal.nextNodeId;
                sub.targetNodeName = planHeal.nextNodeName || planHeal.nextNodeId;
              }
              if (planHeal.nextEngine && planHeal.nextEngine !== sub.engine) {
                sub.retriedFrom = sub.retriedFrom || `${sub.targetNodeName} (${sub.engine})`;
                sub.engine = planHeal.nextEngine;
              }
            }
            if (planHeal.nextModel) {
              sub.model = planHeal.nextModel;
            }
            if (isShellEngine(sub)) {
              effectiveInstruction = baseInstruction;
            } else {
              effectiveInstruction = `${baseInstruction}\n\n${planHeal.repairPromptNote || `[TỰ KHẮC PHỤC vòng ${healRound}/${MAX_HEAL_ROUNDS}] ${String(reasonRaw || '').slice(0, 400)}`}`;
            }
            sub.status = 'running';
            sub.error = '';
            try {
              this.pushJobStep(job, `sub:${sub.id}`, sub.title, 'running', `🔁 Tự khắc phục vòng ${healRound}/${MAX_HEAL_ROUNDS}: ${planHeal.detail.slice(0, 80)}`);
              this.updateChatByJobId(job.id, {
                text: renderLiveProgressText(`🔁 Tự khắc phục [${errorCode}] vòng ${healRound}/${MAX_HEAL_ROUNDS}: ${sub.title}`),
                meta: { status: 'running', steps: job.progressSteps, downloads: job.downloads || [] }
              });
              this.postBusMessage({
                from: 'orchestrator',
                channel: job.id,
                content: `🔁 "${sub.title}" [${errorCode}] → ${planHeal.detail} (vòng ${healRound}/${MAX_HEAL_ROUNDS})`
              });
            } catch {}
            this.saveJobs();
            await new Promise((r) => setTimeout(r, Math.min(200 * healRound, 1000)));
            return !(this.cancelledJobs.has(job.id) || jobAbort?.signal?.aborted);
          };
          while (attempt <= maxRetries) {
            triedNodeIds.add(sub.targetNodeId);
            let workerFlow = null;
            let filesContext = [];
            let seedPatchesForSub = [];
            const subVerifyCmd = String(plan.verifyCommand || wf.verifyCommand || '').trim();
            const subMaxRepairs = effectiveHarness?.maxRepairRounds ?? 2;
            try {
              const contextPaths = Array.from(new Set([...(sub.readFiles || []), ...(sub.targetFiles || [])]));
              if (job.hostNodeId && job.projectId && contextPaths.length > 0) {
                const readFlow = this.matrix?.beginFlow({
                  fromNodeId: sub.targetNodeId,
                  fromNodeName: sub.targetNodeName,
                  toNodeId: job.hostNodeId,
                  toNodeName: job.projectName || 'Host',
                  actionType: 'fetch-data',
                  actionLabel: `Lấy ${contextPaths.length} file ngữ cảnh`,
                  engine: sub.engine,
                  model: sub.model || sub.engine,
                  detail: contextPaths.slice(0, 3).join(', ')
                });
                try {
                  filesContext = await this.hostReadFiles(job.hostNodeId, job.projectId, contextPaths);
                  this.matrix?.endFlow(readFlow, { status: 'done', detail: `Đã nhận ${filesContext.length} file` });
                } finally {
                  this.matrix?.endFlow(readFlow, { status: 'error', detail: 'Đọc file ngữ cảnh kết thúc bất thường' });
                }
              }
              if (nasHydrated?.filesContext?.length > 0) {
                const existing = new Set(filesContext.map((f) => f.path));
                const fromNas = contextPaths.length > 0
                  ? nasHydrated.filesContext.filter((nf) => contextPaths.includes(nf.path))
                  : nasHydrated.filesContext.slice(0, 12);
                for (const nf of (fromNas.length > 0 ? fromNas : nasHydrated.filesContext.slice(0, 8))) {
                  if (!existing.has(nf.path)) {
                    filesContext.push(nf);
                    existing.add(nf.path);
                  }
                }
              }
              // Overlay upstream wave patches onto filesContext so downstream steps see latest edits immediately
              seedPatchesForSub = effectiveHarness?.seedUpstreamPatches !== false ? [...allPatches] : [];
              if (seedPatchesForSub.length > 0 && contextPaths.length > 0) {
                const patchMap = new Map(seedPatchesForSub.map((p) => [p.path, p.content]));
                for (const ctxPath of contextPaths) {
                  if (!patchMap.has(ctxPath)) continue;
                  const existingIdx = filesContext.findIndex((f) => f.path === ctxPath);
                  if (existingIdx >= 0) filesContext[existingIdx] = { path: ctxPath, content: patchMap.get(ctxPath) };
                  else filesContext.push({ path: ctxPath, content: patchMap.get(ctxPath) });
                }
              }

              const subProjectPath = (sub.targetNodeId === job.hostNodeId || (!job.hostNodeId && cfg.nodeId === sub.targetNodeId)) ? (job.projectPath || '') : '';
              const depIdSet = new Set(Array.isArray(sub.deps) ? sub.deps.map((d) => String(d)) : []);
              const upstreamStatusSet = FINISHED_OR_INTERRUPTED_UPSTREAM_STATUSES;
              const completedUpstreamSubs = (job.subtasks || []).filter((u) => (
                u && u.id !== sub.id
                && upstreamStatusSet.has(String(u.status || '').toLowerCase())
                && (depIdSet.has(String(u.id)) || (u.waveIndex || 1) < (sub.waveIndex || 1))
              ));
              const isSynthExec = isPureSynthesisSubtask(sub, completedUpstreamSubs) || isSynthesisReportingSubtask(sub, completedUpstreamSubs);
              if (isSynthExec && !job.explicitPin && !isVerbatimShellSynthesis(sub, completedUpstreamSubs)) {
                const liveById = new Map();
                for (const n of Array.isArray(rawNodes) ? rawNodes : []) {
                  if (n?.nodeId) liveById.set(n.nodeId, { ...n });
                }
                for (const r of Array.isArray(roster) ? roster : []) {
                  if (!r?.nodeId) continue;
                  const raw = liveById.get(r.nodeId) || {};
                  const splashModels = (Array.isArray(r.splashModels) && r.splashModels.length > 0) ? r.splashModels : (Array.isArray(raw.splashModels) ? raw.splashModels : []);
                  const omlxModels = (Array.isArray(r.omlxModels) && r.omlxModels.length > 0) ? r.omlxModels : (Array.isArray(raw.omlxModels) ? raw.omlxModels : []);
                  const models = (Array.isArray(r.models) && r.models.length > 0) ? r.models : (Array.isArray(raw.models) ? raw.models : []);
                  const mergedActive = Math.max(
                    Number(raw.activeWorkCount ?? raw.active_work?.count ?? 0) || 0,
                    Number(r.activeWorkCount ?? r.active_work?.count ?? 0) || 0
                  );
                  liveById.set(r.nodeId, {
                    ...raw,
                    ...r,
                    splashAvailable: Boolean(r.splashAvailable || raw.splashAvailable || splashModels.length > 0),
                    splashModels,
                    omlxAvailable: Boolean(r.omlxAvailable || raw.omlxAvailable || omlxModels.length > 0),
                    omlxModels,
                    models,
                    activeWorkCount: mergedActive,
                    maxConcurrency: Number(r.maxConcurrency ?? r.max_concurrency ?? raw.maxConcurrency ?? raw.max_concurrency ?? 4) || 4
                  });
                }
                const liveSynthPick = selectStrongestSynthesisWorker([...liveById.values()], {
                  poolKey: 'synthesis-exec',
                  scoreTolerance: 10,
                  advanceCursor: true
                });
                if (liveSynthPick) {
                  sub.targetNodeId = liveSynthPick.nodeId;
                  sub.targetNodeName = liveSynthPick.nodeName;
                  sub.engine = liveSynthPick.engine;
                  sub.model = liveSynthPick.model;
                  sub.hardwareReason = liveSynthPick.reason;
                }
              }

              workerFlow = this.matrix?.beginFlow({
                fromNodeId: job.leadAi.nodeId,
                fromNodeName: job.leadAi.nodeName,
                toNodeId: sub.targetNodeId,
                toNodeName: sub.targetNodeName,
                actionType: sub.engine === 'external-api' ? 'api-call' : (sub.engine === 'auto-rotate' ? 'cli-rotate' : 'ai-work'),
                sourceType: job.sourceType || 'chat_ai',
                taskLabel: job.taskLabel || sub.title,
                actionLabel: `Wave ${wave.waveIndex}: ${sub.title}`,
                engine: sub.engine,
                model: sub.model || sub.engine,
                detail: sub.instruction.slice(0, 100),
                signal: jobAbort?.signal || null
              });

              let workerRes;
              if (isVerbatimShellSynthesis(sub, completedUpstreamSubs)) {
                workerRes = {
                  ok: true,
                  output: buildVerbatimShellSynthesis(completedUpstreamSubs),
                  model: 'direct-shell-synthesis',
                  patches: [],
                  commandOutputs: [],
                  durationMs: 1
                };
              } else if (isSynthExec) {
                workerRes = await this._runBoundedSynthesis({
                  job,
                  sub,
                  roster,
                  rawNodes,
                  upstreamSubs: completedUpstreamSubs,
                  effectiveInstruction,
                  timeoutMs: Number(process.env.TUNLINK_SYNTHESIS_TIMEOUT_MS) || 55_000,
                  signal: jobAbort?.signal || null
                });
              } else {
                workerRes = await this.dispatchWorkerSubtask({
                targetNodeId: sub.targetNodeId,
                engine: sub.engine,
                model: sub.model,
                command: isShellSub ? preparedInput.command : (sub.command || ''),
                instruction: effectiveInstruction,
                projectTree,
                filesContext,
                targetFiles: sub.targetFiles,
                seedPatches: seedPatchesForSub,
                actions: sub.actions || null,
                leadAi: job.leadAi,
                nasTaskDir: nasHydrated?.localDir || '',
                projectId: sub.targetNodeId === job.hostNodeId ? (job.projectId || '') : '',
                projectPath: subProjectPath,
                harness: subHarness,
                verifyCommand: isShellSub ? '' : subVerifyCmd,
                maxRepairRounds: subMaxRepairs,
                images: (Array.isArray(job.imageParts) ? job.imageParts.map((p) => p?.base64).filter(Boolean) : []),
                imageParts: Array.isArray(job.imageParts) ? job.imageParts : [],
                onProgress: (msg) => {
                  if (!this.cancelledJobs.has(job.id) && !jobAbort?.signal?.aborted) {
                    this.pushJobStep(job, `sub:${sub.id}`, sub.title, 'running', msg);
                    this.updateChatByJobId(job.id, {
                      text: renderLiveProgressText(msg),
                      meta: { status: 'running', steps: job.progressSteps, downloads: job.downloads || [] }
                    });
                  }
                },
                onDownload: (dl) => {
                  if (!this.cancelledJobs.has(job.id) && !jobAbort?.signal?.aborted) {
                    this.upsertJobDownload(job, dl);
                  }
                }
                });
              }

              if (!workerRes?.hardFailGate && sub.engine !== 'local-ai' && !isShellExecutionSubtask(sub) && isCliOrShellFailoverEligible(sub.engine, workerRes)) {
                const prevEngine = sub.engine;
                const failReason = String(workerRes?.error || workerRes?.output || 'CLI hết quota/lỗi').slice(0, 160);
                const recovered = await this._failoverWorkerSubtask({
                  job,
                  sub,
                  roster,
                  effectiveInstruction,
                  projectTree,
                  filesContext,
                  seedPatchesForSub,
                  nasHydrated,
                  effectiveHarness,
                  subVerifyCmd,
                  subMaxRepairs,
                  jobAbort,
                  renderLiveProgressText,
                  triedNodeIds,
                  prevEngine,
                  failReason
                });
                if (recovered.recovered && recovered.result) {
                  workerRes = recovered.result;
                }
              }

              if (!workerRes?.hardFailGate && sub.engine === 'local-ai') {
                const subCheck = isLocalAiFailureOrInadequate(workerRes?.output || '', null, { instruction: effectiveInstruction });
                const needsEsc = workerRes.ok === false || subCheck.inadequate || hasPlaceholderOrMissingTool(workerRes?.output || '');
                if (needsEsc && !job.intent?.wantsLocalPrivacy && this.aiPool?.vault?.rotation?.autoEscalateLocalToApi !== false) {
                  const needsTools = requiresNodeToolExecution(sub);
                  const hasExt = !needsTools && (roster.some((r) => (r.engines || []).includes('external-api')) || (this.aiPool?.getPublicState?.().activeApiCount || 0) > 0);
                  const cliHost = roster.find((r) => r.deviceType !== 'mobile' && r.platform !== 'android' && (r.clis?.length || 0) > 0);
                  const escEngine = hasExt ? 'external-api' : (cliHost ? 'auto-rotate' : '');
                  if (escEngine) {
                    const escNodeId = escEngine === 'auto-rotate' ? cliHost.nodeId : sub.targetNodeId;
                    const escRes = await this.dispatchWorkerSubtask({
                      targetNodeId: escNodeId,
                      engine: escEngine,
                      model: '',
                      instruction: effectiveInstruction,
                      projectTree,
                      filesContext,
                      targetFiles: sub.targetFiles,
                      actions: null,
                      leadAi: job.leadAi,
                      nasTaskDir: nasHydrated?.localDir || '',
                      projectId: escNodeId === job.hostNodeId ? (job.projectId || '') : '',
                      projectPath: escNodeId === job.hostNodeId ? (job.projectPath || '') : '',
                      harness: effectiveHarness,
                      verifyCommand: subVerifyCmd,
                      maxRepairRounds: 2
                    }).catch(() => null);
                    if (escRes && escRes.ok !== false && !hasPlaceholderOrMissingTool(escRes.output || '')) {
                      sub.engine = escEngine;
                      sub.model = escRes.model || escEngine;
                      workerRes = {
                        ...escRes,
                        output: `⚡ *(Local AI không xử lý được → Đã đẩy sang ${sub.model})*\n\n${escRes.output || ''}`
                      };
                    }
                  }
                }
              }

              sub.output = workerRes.output || '(Hoàn tất)';
              if (workerRes.hardFailGate) {
                sub.model = workerRes.model || 'hard-fail-gate';
                sub.errorCode = workerRes.errorCode || 'SYNTHESIS_HARD_FAIL_GATE';
                sub.hardFailGate = true;
              }
              sub.commandOutputs = Array.isArray(workerRes.commandOutputs) ? workerRes.commandOutputs : [];
              sub.exitCode = typeof workerRes.exitCode === 'number'
                ? workerRes.exitCode
                : (sub.commandOutputs.length > 0 && typeof sub.commandOutputs[sub.commandOutputs.length - 1]?.exitCode === 'number'
                  ? sub.commandOutputs[sub.commandOutputs.length - 1].exitCode
                  : (workerRes.ok === false ? 1 : 0));
              sub.stdout = typeof workerRes.stdout === 'string'
                ? workerRes.stdout
                : sub.commandOutputs.map((c) => c?.stdout || '').filter(Boolean).join('\n');
              sub.stderr = typeof workerRes.stderr === 'string'
                ? workerRes.stderr
                : sub.commandOutputs.map((c) => c?.stderr || '').filter(Boolean).join('\n');
              if (workerRes.ok === false && !sub.error) {
                sub.error = String(workerRes.error || sub.stderr || sub.output || `exit ${sub.exitCode}`).slice(0, 1200);
              }
              // Site B: If worker returned 0 tool calls & hollow acknowledgment for an action subtask, nudge ONCE.
              if (
                !sub._zeroToolNudgeTried &&
                workerRes.ok !== false &&
                sub.commandOutputs.length === 0 &&
                (!Array.isArray(workerRes.patches) || workerRes.patches.length === 0) &&
                shouldNudgeZeroToolActionReply({ instruction: sub.instruction || job.instruction, reply: sub.output, toolCallCount: 0 })
              ) {
                sub._zeroToolNudgeTried = true;
                try {
                  const nudged = await this.dispatchWorkerSubtask({
                    targetNodeId: sub.targetNodeId,
                    engine: sub.engine,
                    model: sub.model,
                    instruction: `${sub.instruction}\n\n${ZERO_TOOL_NUDGE_PROMPT}`,
                    projectPath: subProjectPath,
                    projectTree,
                    filesContext,
                    seedPatches: seedPatchesForSub,
                    nasTaskDir: nasHydrated?.nasTaskDir || '',
                    signal: jobAbort?.signal || null
                  });
                  if (nudged && nudged.ok !== false) {
                    workerRes = nudged;
                    sub.output = nudged.output || sub.output;
                    if (Array.isArray(nudged.commandOutputs)) sub.commandOutputs = nudged.commandOutputs;
                  }
                } catch {}
              }
              sub.handoffNote = workerRes.handoffNote || '';
              if (Array.isArray(workerRes.downloads) && workerRes.downloads.length > 0) {
                sub.downloads = workerRes.downloads;
                for (const dlItem of workerRes.downloads) {
                  this.upsertJobDownload(job, {
                    ...dlItem,
                    nodeName: sub.targetNodeName,
                    percent: dlItem.status === 'done' ? 100 : null
                  });
                }
              }
              sub.durationMs = workerRes.durationMs || 0;
              sub.worktreeMode = workerRes.worktreeMode || 'stage-dir';
              sub.verification = workerRes.verification || null;
              sub.gitDiff = workerRes.gitDiff || '';
              const verifyBlocked = Boolean(workerRes.verification && workerRes.verification.ok === false);
              const rawOutputBeforeGate = sub.output;
              const isCodeOrFixSub = shouldApplyCodeEditAntiCheatGate(sub);
              let dishonestBlocked = false;
              let dishonestReason = '';
              if (!verifyBlocked && workerRes.ok !== false && isCodeOrFixSub) {
                const modPatches = Array.isArray(workerRes.patches) ? workerRes.patches.map((p) => p.path) : [];
                const execCmds = Array.isArray(workerRes.executedCommands) ? workerRes.executedCommands : [];
                const noOp = detectDishonestNoOpClaim({
                  taskKind: 'code-fix',
                  modifiedFiles: modPatches,
                  executedCommands: execCmds,
                  gitDiff: workerRes.gitDiff || '',
                  output: sub.output
                });
                if (noOp) {
                  dishonestBlocked = true;
                  dishonestReason = 'ANTI_CHEAT_NO_DIFF: Bị chặn chống gian dối: subtask code_edit báo hoàn thành nhưng không có diff/patch hay lệnh kiểm chứng nào thành công.';
                } else if (workerRes.verification && Array.isArray(workerRes.verification.checks) && workerRes.verification.checks.length > 0) {
                  const gate = enforceNoLiesGate({
                    taskKind: 'code-fix',
                    modifiedFiles: modPatches,
                    executedCommands: execCmds,
                    verifyResult: workerRes.verification,
                    gitDiff: workerRes.gitDiff || ''
                  });
                  if (!gate.passed) {
                    dishonestBlocked = true;
                    dishonestReason = `ANTI_CHEAT_NO_DIFF: Bị chặn chống gian dối (Harness): ${gate.reasons.join(' | ')}`;
                  }
                }
              }
              const isWarnWorker = !verifyBlocked && !dishonestBlocked && workerRes.ok !== false && (Boolean(workerRes.warning) || hasPlaceholderOrMissingTool(sub.output));
              sub.status = (verifyBlocked || dishonestBlocked || workerRes.ok === false) ? 'error' : (isWarnWorker ? 'warning' : 'done');
              sub.blockedByVerify = verifyBlocked || dishonestBlocked;
              sub.dishonestCompletionBlocked = dishonestBlocked;
              if (dishonestBlocked) {
                sub.errorCode = 'ANTI_CHEAT_NO_DIFF';
                sub.error = dishonestReason;
                sub.output = `🚫 ${dishonestReason}\n\n${rawOutputBeforeGate}`;
              }

              if (verifyBlocked || dishonestBlocked) {
                job.blockedVerifySubtasks = job.blockedVerifySubtasks || [];
                job.blockedVerifySubtasks.push({
                  id: sub.id,
                  title: sub.title,
                  repairRounds: workerRes.verification?.repairRounds || 0,
                  failureSummary: dishonestReason || workerRes.verification?.failureSummary || '',
                  dishonestCompletionBlocked: dishonestBlocked
                });
              } else if (Array.isArray(workerRes.patches) && workerRes.patches.length > 0) {
                sub.patchesCount = workerRes.patches.length;
                sub.modifiedFiles = workerRes.patches.map((p) => p.path);
                for (const p of workerRes.patches) {
                  const existIdx = allPatches.findIndex((ap) => ap.path === p.path);
                  if (existIdx !== -1) {
                    allPatches[existIdx] = p;
                  } else {
                    allPatches.push(p);
                  }
                }
              }
              this.matrix?.endFlow(workerFlow, {
                status: sub.status === 'error' ? 'error' : 'done',
                model: workerRes.model || sub.model || sub.engine,
                detail: sub.patchesCount ? `Tạo ${sub.patchesCount} patch` : sub.title
              });

              this.postBusMessage({
                from: `${sub.targetNodeName} (${sub.model || sub.engine})`,
                to: job.leadAi.nodeName,
                channel: job.id,
                content: `[Wave ${wave.waveIndex} • ${sub.title}] ${sub.output.slice(0, 600)}`,
                metadata: { modifiedFiles: sub.modifiedFiles }
              });

              try {
                this.worklog?.addReport({
                  nodeId: sub.targetNodeId,
                  nodeName: sub.targetNodeName,
                  agent: sub.model || sub.engine,
                  engine: sub.engine,
                  model: sub.model || '',
                  title: sub.title,
                  report: sub.output || '(Hoàn tất)',
                  status: sub.status === 'error' ? 'error' : (sub.status === 'warning' ? 'warning' : 'done'),
                  projectName: job.projectName || '',
                  durationMs: sub.durationMs || 0,
                  modifiedFiles: sub.modifiedFiles || [],
                  source: 'swarm-worker'
                });
              } catch {}
              if (sub.status === 'error' && !workerRes?.hardFailGate) {
                const healOutcome = await tryHeal(sub.error || sub.output || workerRes?.error, { workerRes, rawOutput: rawOutputBeforeGate });
                if (healOutcome === true) continue;
              }
              break;
            } catch (err) {
              if (workerFlow) this.matrix?.endFlow(workerFlow, { status: 'error', detail: err.message });
              if (sub.engine !== 'local-ai' && !isShellExecutionSubtask(sub) && isCliOrShellFailoverEligible(sub.engine, { ok: false, error: err.message })) {
                const prevEngine = sub.engine;
                const recovered = await this._failoverWorkerSubtask({
                  job,
                  sub,
                  roster,
                  effectiveInstruction,
                  projectTree,
                  filesContext,
                  seedPatchesForSub,
                  nasHydrated,
                  effectiveHarness,
                  subVerifyCmd,
                  subMaxRepairs,
                  jobAbort,
                  renderLiveProgressText,
                  triedNodeIds,
                  prevEngine,
                  failReason: err.message
                }).catch(() => ({ recovered: false, result: null }));
                if (recovered.recovered && recovered.result) {
                  const recRes = recovered.result;
                  sub.output = recRes.output || '(Hoàn tất)';
                  if (Array.isArray(recRes.commandOutputs)) sub.commandOutputs = recRes.commandOutputs;
                  sub.handoffNote = recRes.handoffNote || '';
                  sub.durationMs = recRes.durationMs || 0;
                  sub.worktreeMode = recRes.worktreeMode || 'stage-dir';
                  sub.verification = recRes.verification || null;
                  sub.gitDiff = recRes.gitDiff || '';
                  const verifyBlocked = Boolean(recRes.verification && recRes.verification.ok === false);
                  sub.status = (verifyBlocked || recRes.ok === false) ? 'error' : 'done';
                  sub.blockedByVerify = verifyBlocked;
                  if (!verifyBlocked && Array.isArray(recRes.patches) && recRes.patches.length > 0) {
                    sub.patchesCount = recRes.patches.length;
                    sub.modifiedFiles = recRes.patches.map((p) => p.path);
                    for (const p of recRes.patches) {
                      const existIdx = allPatches.findIndex((ap) => ap.path === p.path);
                      if (existIdx !== -1) allPatches[existIdx] = p;
                      else allPatches.push(p);
                    }
                  }
                  if (sub.status === 'done') break;
                }
              }
              if ((sub.engine === 'computer-control' || sub.engine === 'browser-control') && attempt < maxRetries) {
                const localNode = roster.find((r) => r.nodeId === sub.targetNodeId && isLocalCapableRosterNode(r))
                  || desktopNodes
                    .filter((d) => isLocalCapableRosterNode(d))
                    .sort((a, b) => {
                      const sa = estimateModelTierScore(a.splashModels?.[0] || a.omlxModels?.[0] || a.activeModel || a.models?.[0] || '') + ((a.splashAvailable || a.omlxAvailable) ? 18 : 0);
                      const sb = estimateModelTierScore(b.splashModels?.[0] || b.omlxModels?.[0] || b.activeModel || b.models?.[0] || '') + ((b.splashAvailable || b.omlxAvailable) ? 18 : 0);
                      return sb - sa;
                    })[0];
                if (localNode) {
                  sub.retriedFrom = sub.retriedFrom || `${sub.targetNodeName} (${sub.engine})`;
                  sub.engine = localNode.splashAvailable ? 'splash' : (localNode.omlxAvailable ? 'omlx' : 'local-ai');
                  sub.targetNodeId = localNode.nodeId;
                  sub.targetNodeName = localNode.nodeName;
                  sub.model = (sub.engine === 'splash' ? localNode.splashModels?.[0] : sub.engine === 'omlx' ? localNode.omlxModels?.[0] : '') || localNode.activeModel || localNode.models?.[0] || sub.model;
                  effectiveInstruction = `${effectiveInstruction}\n\nLưu ý sửa lỗi bước trước (${err.message}): hãy chuyển thành JSON commands/downloads/summary hợp lệ để thực thi thật.`;
                  attempt++;
                  this.postBusMessage({
                    from: 'orchestrator',
                    channel: job.id,
                    content: `🔄 ${sub.engine} lỗi (${err.message}) → Chuyển cho Local AI ${localNode.nodeName} (${sub.model}) xử lý tiếp`
                  });
                  this.saveJobs();
                  continue;
                }
              }
              const canRetry = attempt < maxRetries && !isShellExecutionSubtask(sub) && sub.engine !== 'android-agent' && sub.engine !== 'computer-control' && sub.engine !== 'vm-agent';
              if (canRetry) {
                const fallbackCands = desktopNodes
                  .filter((d) => !triedNodeIds.has(d.nodeId) && (sub.engine !== 'local-ai' || isLocalCapableRosterNode(d)))
                  .map((d) => {
                    const merged = { ...(hwNodeById.get(d.nodeId) || {}), ...d };
                    return { rosterNode: d, ...scoreNodeForSubtask(merged, sub, hwPolicy, {}) };
                  })
                  .sort((a, b) => b.score - a.score);
                let nextNode = fallbackCands[0]?.rosterNode || (selfNode && !triedNodeIds.has(selfNode.nodeId) ? selfNode : null);
                if (sub.engine !== 'local-ai' && !isShellExecutionSubtask(sub) && isCliOrShellFailoverEligible(sub.engine, { ok: false, error: err.message })) {
                  const localCandidates = (roster || [])
                    .filter((r) => isLocalCapableRosterNode(r))
                    .sort((a, b) => {
                      const aHost = a.nodeId === (job.hostNodeId || job.leadAi?.nodeId) ? 1 : 0;
                      const bHost = b.nodeId === (job.hostNodeId || job.leadAi?.nodeId) ? 1 : 0;
                      if (bHost !== aHost) return bHost - aHost;
                      return (b.vramGb || 0) - (a.vramGb || 0);
                    });
                  if (localCandidates[0]) {
                    nextNode = localCandidates[0];
                    sub.engine = 'local-ai';
                  }
                }
                if (nextNode) {
                  sub.retriedFrom = sub.retriedFrom || sub.targetNodeName;
                  sub.targetNodeId = nextNode.nodeId;
                  sub.targetNodeName = nextNode.nodeName;
                  if (sub.engine === 'local-ai') {
                    const pickedRetry = Array.isArray(nextNode.models) && nextNode.models.length > 0
                      ? pickBestModelForTask(effectiveInstruction, nextNode.models, nextNode.activeModel)
                      : null;
                    sub.model = nextNode.activeModel || pickedRetry?.recommendedModel || nextNode.models?.[0] || sub.model;
                  }
                  if (job.workflow) job.workflow.retriesCount = (job.workflow.retriesCount || 0) + 1;
                  attempt++;
                  this.postBusMessage({
                    from: 'orchestrator',
                    channel: job.id,
                    content: `🔄 Thử lại "${sub.title}" sang máy ${nextNode.nodeName} (lỗi máy cũ: ${err.message})`
                  });
                  this.saveJobs();
                  continue;
                }
              }

              if (attempt < maxRetries && sub.engine === 'local-ai' && !job.intent?.wantsLocalPrivacy && this.aiPool?.vault?.rotation?.autoEscalateLocalToApi !== false) {
                const needsTools = requiresNodeToolExecution(sub);
                const hasExt = !needsTools && (roster.some((r) => (r.engines || []).includes('external-api')) || (this.aiPool?.getPublicState?.().activeApiCount || 0) > 0);
                const cliHost = desktopNodes.find((r) => (r.clis?.length || 0) > 0);
                const escEngine = hasExt ? 'external-api' : (cliHost ? 'auto-rotate' : '');
                if (escEngine) {
                  sub.retriedFrom = sub.retriedFrom || `${sub.targetNodeName} (local-ai)`;
                  sub.engine = escEngine;
                  sub.model = escEngine;
                  if (escEngine === 'auto-rotate' && cliHost) {
                    sub.targetNodeId = cliHost.nodeId;
                    sub.targetNodeName = cliHost.nodeName;
                  }
                  if (job.workflow) job.workflow.retriesCount = (job.workflow.retriesCount || 0) + 1;
                  attempt++;
                  this.postBusMessage({
                    from: 'orchestrator',
                    channel: job.id,
                    content: `⚡ Local AI lỗi (${err.message}) → Tự đẩy "${sub.title}" sang ${escEngine}`
                  });
                  this.saveJobs();
                  continue;
                }
              }

              const isInterruptedErr = err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || err?.code === 'JOB_CANCELLED' || err?.code === 'SUBTASK_INTERRUPTED';
              sub.status = isInterruptedErr ? 'interrupted' : 'error';
              if (isInterruptedErr) sub.interrupted = true;
              sub.exitCode = typeof err.exitCode === 'number' ? err.exitCode : (typeof sub.exitCode === 'number' && sub.exitCode !== 0 ? sub.exitCode : 1);
              sub.stdout = sub.stdout || String(err.stdout || '');
              sub.stderr = sub.stderr || String(err.stderr || err.message || '');
              sub.error = err.message;
              sub.output = sub.output || `Lỗi: ${err.message}`;
              if (isShellSub && (!Array.isArray(sub.commandOutputs) || sub.commandOutputs.length === 0)) {
                sub.commandOutputs = [{
                  command: preparedInput.command || sub.command || '',
                  exitCode: sub.exitCode,
                  stdout: sub.stdout,
                  stderr: sub.stderr,
                  output: [sub.stdout, sub.stderr].filter(Boolean).join('\n--- STDERR ---\n') || err.message
                }];
              }
              try {
                this.worklog?.addReport({
                  nodeId: sub.targetNodeId,
                  nodeName: sub.targetNodeName,
                  agent: sub.model || sub.engine,
                  engine: sub.engine,
                  model: sub.model || '',
                  title: sub.title,
                  report: `Lỗi khi thực thi: ${err.message}`,
                  status: 'error',
                  projectName: job.projectName || '',
                  source: 'swarm-worker'
                });
              } catch {}
              if (await tryHeal(err.message)) { sub.status = 'running'; continue; }
              break;
            }
          }
          if (sub.status === 'running' || sub.status === 'pending') {
            sub.status = 'error';
            sub.error = sub.error || 'Tất cả lượt thử & tự khắc phục đều không thành công.';
            sub.output = sub.output || `Lỗi: ${sub.error}`;
          }
          this.saveJobs();
          if (!this.cancelledJobs.has(job.id) && !jobAbort?.signal?.aborted) {
            const doneSummary = sub.status === 'error'
              ? `Gặp lỗi: ${String(sub.error || '').slice(0, 60)}`
              : (sub.modifiedFiles?.length ? `${sub.modifiedFiles.length} file` : (String(sub.handoffNote || sub.output || 'Xong').replace(/\s+/g, ' ').slice(0, 70)));
            this.pushJobStep(job, `sub:${sub.id}`, sub.title, sub.status, doneSummary);
            this.updateChatByJobId(job.id, {
              text: renderLiveProgressText(sub.status === 'error' ? `Gặp lỗi ở bước: ${sub.title}` : `Đã xong: ${sub.title}`),
              meta: { status: 'running', steps: job.progressSteps, downloads: job.downloads || [] }
            });
          }
        })
      );
    }

    this._setWorkflowStage(job, 'execute', job.subtasks.some((s) => s.status === 'done') ? 'done' : 'error');

    // 3B. Optional Review Stage before Sync
    if (wf.autoReviewStage && allPatches.length > 0 && !this.cancelledJobs.has(job.id)) {
      job.status = 'reviewing';
      this._setWorkflowStage(job, 'review', 'running');
      this.saveJobs();
      try {
        const patchSummary = allPatches
          .slice(0, 8)
          .map((p) => `--- ${p.path} ---\n${String(p.content || '').slice(0, 2200)}`)
          .join('\n\n');
        const reviewResp = await this.callNodeAi({
          targetNodeId: job.leadAi.nodeId,
          engine: job.leadAi.engine,
          model: job.leadAi.model,
          temperature: SYSTEM_TOOL_AND_SYNTHESIS_TEMPERATURE,
          messages: [
            {
              role: 'system',
              content: 'Bạn là Reviewer kỹ thuật. Kiểm tra nhanh các thay đổi code dưới đây xem có bug nghiêm trọng, thiếu import hay lộ secret nào không. Trả lời ngắn gọn bằng tiếng Việt (tối đa 5 gạch đầu dòng).'
            },
            {
              role: 'user',
              content: `Yêu cầu gốc: ${job.instruction}\n\nCác file vừa tạo/sửa:\n${patchSummary}`
            }
          ]
        });
        job.reviewSummary = String(reviewResp.reply || '').trim().slice(0, 1500);
        this._setWorkflowStage(job, 'review', 'done');
      } catch (err) {
        job.reviewSummary = `Không chạy được bước Review: ${err.message}`;
        this._setWorkflowStage(job, 'review', 'error', err.message);
      }
      this.saveJobs();
    } else if (wf.autoReviewStage) {
      this._setWorkflowStage(job, 'review', 'skipped');
    }

    // 4. Sync all produced code/files straight back to the Host Project and/or NAS _ai-output!
    if (job.hostNodeId && job.projectId && allPatches.length > 0) {
      job.status = 'syncing';
      this._setWorkflowStage(job, 'sync', 'running', `${allPatches.length} file`);
      this.saveJobs();
      const syncFlow = this.matrix?.beginFlow({
        fromNodeId: job.leadAi.nodeId,
        fromNodeName: job.leadAi.nodeName,
        toNodeId: job.hostNodeId,
        toNodeName: job.projectName || 'Host',
        actionType: 'send-file',
        actionLabel: `Gửi & đồng bộ ${allPatches.length} file về Host`,
        engine: 'swarm-sync',
        model: job.projectName || 'Host',
        detail: allPatches.map((p) => p.path).slice(0, 4).join(', ')
      });
      const applyRes = await (async () => {
        try {
          return await this.hostApplyPatches(job.hostNodeId, job.projectId, allPatches);
        } catch (syncErr) {
          this.matrix?.endFlow(syncFlow, { status: 'error', detail: syncErr.message });
          throw syncErr;
        }
      })();
      job.appliedFiles = applyRes.applied || [];
      job.rejectedPatches = applyRes.rejected || [];
      job.fileChanges = Array.isArray(applyRes.fileChanges) && applyRes.fileChanges.length > 0
        ? applyRes.fileChanges
        : job.appliedFiles.map((fp) => ({ path: fp, status: 'modified', added: 0, removed: 0 }));
      if (Array.isArray(applyRes.fileDiffs) && applyRes.fileDiffs.length > 0) {
        if (this._jobFileDiffs.size >= 50) {
          const oldest = this._jobFileDiffs.keys().next().value;
          if (oldest !== undefined) this._jobFileDiffs.delete(oldest);
        }
        this._jobFileDiffs.set(job.id, applyRes.fileDiffs);
      }
      job.git = applyRes.git || null;
      this.matrix?.endFlow(syncFlow, { status: 'done', detail: `Đã ghi ${job.appliedFiles.length} file` });
      this._setWorkflowStage(job, 'sync', 'done', `${job.appliedFiles.length} file`);
    } else {
      this._setWorkflowStage(job, 'sync', 'skipped');
    }

    if (nasHydrated && allPatches.length > 0 && this.cloudHub && typeof this.cloudHub.uploadNasTaskOutputs === 'function') {
      try {
        const upRes = await this.cloudHub.uploadNasTaskOutputs({
          driveId: nasHydrated.driveId,
          nasFolderPath: nasHydrated.nasFolderPath,
          patches: allPatches
        });
        job.nasOutputInfo = upRes;
        if (this._setWorkflowStage) {
          this._setWorkflowStage(job, 'sync', 'done', `${upRes.uploadedFiles.length} file → NAS`);
        }
      } catch (err) {
        this.postBusMessage({ from: 'orchestrator', content: `⚠️ Không thể đẩy kết quả lên NAS: ${err.message}` });
      }
    }

    // 5. Optional Verification Command on Host Machine
    let verifyFailed = false;
    const effectiveVerifyCmd = sanitizeVerifyCommand(String(plan.verifyCommand || wf.verifyCommand || '').trim(), job.projectPath || '');
    if (wf.autoVerify !== false && job.hostNodeId && job.projectId && (effectiveVerifyCmd || allPatches.length > 0)) {
      job.status = 'verifying';
      this._setWorkflowStage(job, 'verify', 'running');
      this.saveJobs();
      const vRes = await this.hostVerify(job.hostNodeId, job.projectId, effectiveVerifyCmd);
      if (vRes.verifyResult) {
        verifyFailed = Number(vRes.verifyResult.exitCode) !== 0;
        job.verifyOutput = [vRes.verifyResult.stdout, vRes.verifyResult.stderr].filter(Boolean).join('\n').slice(0, 2000);
      }
      if (vRes.git) job.git = vRes.git;
      this._setWorkflowStage(job, 'verify', verifyFailed ? 'error' : 'done');
    } else if (wf.autoVerify !== false) {
      this._setWorkflowStage(job, 'verify', 'skipped');
    }

    // 6. Final Summary
    if (this.cancelledJobs.has(job.id) || job.status === 'cancelled') {
      return;
    }

    const isFailOrInt = (st) => ['error', 'failed', 'interrupted', 'cancelled', 'canceled', 'aborted', 'timeout', 'timed_out'].includes(String(st || '').toLowerCase());
    const doneCount = job.subtasks.filter((s) => s.status === 'done').length;
    const warnCount = job.subtasks.filter((s) => s.status === 'warning').length;
    const errCount = job.subtasks.filter((s) => isFailOrInt(s?.status)).length;
    const hasAllFailed = job.subtasks.length > 0 && doneCount === 0 && warnCount === 0;
    const hasPartialOrWarn = errCount > 0 || warnCount > 0 || verifyFailed || (job.blockedVerifySubtasks?.length > 0) || (Array.isArray(job.rejectedPatches) && job.rejectedPatches.length > 0);
    const finalStatus = hasAllFailed ? 'error' : (hasPartialOrWarn ? 'warning' : 'done');
    const leadHeader = finalStatus === 'error'
      ? `❌ **Điều phối thất bại (${wf.presetName} • ${waves.length} Wave):** ${job.planSummary}`
      : (finalStatus === 'warning'
        ? `⚠️ **Hoàn thành một phần (có lỗi/cảnh báo • ${wf.presetName} • ${waves.length} Wave):** ${job.planSummary}`
        : `✅ **Hoàn thành điều phối (${wf.presetName} • ${waves.length} Wave):** ${job.planSummary}`);

    const lines = [leadHeader, ''];
    if (job.plannerEscalated) {
      lines.push(`🧠 *Nâng cấp Lập kế hoạch thông minh:* ${job.plannerEscalated.from} → **${job.plannerEscalated.to}**`, '');
    }
    const completedDesc = job.subtasks.length > 0
      ? (finalStatus === 'error'
        ? `Chưa hoàn thành được bước nào (0/${job.subtasks.length} bước xong, ${errCount} bước lỗi) cho yêu cầu **"${job.planSummary || job.instruction.slice(0, 80)}"**. Chi tiết lỗi từng bước bên dưới:`
        : (finalStatus === 'warning'
          ? `Mới hoàn thành ${doneCount}/${job.subtasks.length} bước (${errCount} lỗi, ${warnCount} cảnh báo) cho yêu cầu **"${job.planSummary || job.instruction.slice(0, 80)}"**${job.appliedFiles?.length ? ` và cập nhật ${job.appliedFiles.length} file (${job.appliedFiles.map((f) => `\`${f}\``).join(', ')})` : ''}. Chi tiết từng bước bên dưới:`
          : `Em đã hoàn tất ${doneCount}/${job.subtasks.length} bước cho yêu cầu **"${job.planSummary || job.instruction.slice(0, 80)}"**${job.appliedFiles?.length ? ` và cập nhật ${job.appliedFiles.length} file (${job.appliedFiles.map((f) => `\`${f}\``).join(', ')})` : ''}. Chi tiết từng bước bên dưới:`))
      : (job.planSummary || 'Đã hoàn thành công việc.');
    lines.push(completedDesc, '');
    const subCount = job.subtasks.length;
    const perSubLimit = subCount <= 1 ? 60000 : Math.max(1500, Math.floor(12000 / subCount));
    const quoteOutput = (text, limit) => {
      const str = String(text || '').trim();
      const cut = str.length > limit
        ? `${str.slice(0, limit).trimEnd()}…\n\n*(Đã rút gọn ${str.length - limit} ký tự — xem đầy đủ trong chi tiết job)*`
        : str;
      return `> ${cut.replace(/\n/g, '\n> ')}`;
    };
    for (const sub of job.subtasks) {
      const icon = sub.status === 'done' ? '✅' : (sub.status === 'warning' ? '⚠️' : '❌');
      const filesTag = sub.modifiedFiles.length > 0 ? ` — Đã cập nhật: \`${sub.modifiedFiles.join(', ')}\`` : '';
      const retryTag = sub.retriedFrom ? ` *(đã tự chuyển từ ${sub.retriedFrom})*` : '';
      const wtTag = sub.worktreeMode === 'git-worktree' ? ' • 🌿 Worktree' : (sub.worktreeMode === 'dir-mirror' ? ' • 📁 Mirror' : '');
      const vTag = sub.verification
        ? (sub.verification.ok
          ? (sub.verification.skipped ? '' : ` • 🧪 Harness PASS${sub.verification.repairRounds > 0 ? ` (${sub.verification.repairRounds} vòng sửa)` : ''}`)
          : ` • 🛡️ Harness FAIL (đã chặn ghi đè)`)
        : '';
      lines.push(`${icon} **[W${sub.waveIndex || 1}] ${sub.title}** (*${sub.targetNodeName} • ${sub.model || sub.engine}${wtTag}${vTag}*)${retryTag}${filesTag}`);
      if (sub.status === 'error' && sub.selfHealSummary) {
        lines.push(quoteOutput(`🛠️ ${sub.selfHealSummary}`, 800));
      } else if (sub.output) {
        if (subCount === 1 && sub.status === 'done' && sub.modifiedFiles.length === 0) {
          lines.push('', String(sub.output).trim());
        } else {
          lines.push(quoteOutput(sub.output, perSubLimit));
        }
      }
    }
    if (job.blockedVerifySubtasks?.length > 0) {
      lines.push('', '🛡️ **Verify Gate đã chặn code lỗi trước khi ghi về nhánh chính:**');
      for (const b of job.blockedVerifySubtasks) {
        lines.push(`- **${b.title}** (sau ${b.repairRounds} vòng tự sửa):\n\`\`\`\n${String(b.failureSummary || '').slice(0, 700)}\n\`\`\``);
      }
    }
    if (job.reviewSummary) {
      lines.push('', `🛡️ **Kết quả Review:**\n${quoteOutput(job.reviewSummary, 1500)}`);
    }
    if (job.appliedFiles.length > 0) {
      lines.push('', `📦 **Đã đồng bộ ${job.appliedFiles.length} file về dự án host (${job.projectName}):** \`${job.appliedFiles.join(', ')}\``);
    }
    if (job.nasOutputInfo?.uploadedFiles?.length > 0) {
      lines.push('', `🗄️ **Đã lưu ${job.nasOutputInfo.uploadedFiles.length} file kết quả lên NAS (\`${job.nasOutputInfo.nasOutputPath}\`):** \`${job.nasOutputInfo.uploadedFiles.join(', ')}\``);
    } else if (job.nasContext?.nasFolderPath) {
      lines.push('', `🗄️ **Nguồn NAS đã xử lý:** \`${job.nasContext.nasFolderPath}\` (${job.nasContext.totalFiles} file)`);
    }
    if (job.verifyOutput) {
      lines.push('', `🧪 **Kiểm tra:**\n\`\`\`\n${job.verifyOutput.slice(0, 800)}\n\`\`\``);
    }

    const failedSubs = (job.subtasks || []).filter((s) => s && ['error', 'failed', 'interrupted', 'cancelled', 'canceled', 'aborted', 'timeout', 'timed_out'].includes(String(s.status || '').toLowerCase()));
    const failedCmds = (job.subtasks || []).flatMap((s) => (
      Array.isArray(s?.commandOutputs)
        ? s.commandOutputs.filter((c) => c && Number(c.exitCode) !== 0).map((c) => ({ command: c.command, exitCode: c.exitCode, output: c.output }))
        : []
    ));
    const rawWaveSummary = lines.join('\n');
    const honestWave = enforceHonestPartialFailureSummary({
      summary: rawWaveSummary,
      failedParts: failedSubs.map((s) => ({ title: s.title, id: s.id, error: s.error || s.selfHealSummary || 'failed', failoverTrail: s.failoverTrail || '' })),
      failedCommands: failedCmds,
      totalParts: (job.subtasks || []).length
    });
    const executedSubtasks = countExecutedSubtasks(job.subtasks);
    job.executedSubtasks = executedSubtasks;
    job.status = (failedSubs.length > 0 || failedCmds.length > 0) && finalStatus === 'done' ? 'warning' : finalStatus;
    job.finalSummary = honestWave.enforced ? honestWave.summary : rawWaveSummary;
    job.finishedAt = new Date().toISOString();
    this._setWorkflowStage(job, 'done', finalStatus === 'error' ? 'error' : 'done');
    this.saveJobs();
    this.updateChatByJobId(job.id, {
      text: job.finalSummary,
      meta: {
        status: job.status,
        executedSubtasks,
        steps: job.progressSteps || [],
        downloads: job.downloads || [],
        appliedFiles: job.appliedFiles,
        fileChanges: job.fileChanges || (job.appliedFiles || []).map((fp) => ({ path: fp, status: 'modified', added: 0, removed: 0 })),
        hostNodeId: job.hostNodeId || '',
        projectId: job.projectId || '',
        projectName: job.projectName || ''
      }
    });
    this.scheduleAutoTitleConversation(job.conversationId, { leadAi: job.leadAi, roster });
    try {
      this.learningSignals?.recordInteraction({
        conversationId: job.conversationId,
        messageId: job.assistantMessageId || '',
        nodeId: job.leadAi?.nodeId || '',
        engine: job.leadAi?.engine || 'local-ai',
        model: job.leadAi?.model || '',
        numCtx: Number(cfg.ollamaNumCtx) || 0,
        latencyMs: Math.max(0, Date.now() - new Date(job.startedAt).getTime()),
        escalated: Boolean(job.plannerEscalated),
        error: finalStatus === 'error' ? (job.error || 'Swarm error') : null,
        promptExcerpt: job.instruction,
        replyExcerpt: job.finalSummary
      });
    } catch {}
    try { this.obsidianVault?.recordSwarmJob(job); } catch {}
    this._recordProjectContextAfterJob(job);
    try { this.onJobFinished?.(job); } catch {}
    try {
      this.worklog?.addReport({
        nodeId: job.leadAi.nodeId,
        nodeName: job.leadAi.nodeName,
        agent: `Lead: ${job.leadAi.model || job.leadAi.engine}`,
        engine: job.leadAi.engine,
        model: job.leadAi.model || '',
        title: `Swarm: ${job.planSummary || job.instruction.slice(0, 80)}`,
        report: job.finalSummary.slice(0, 3000),
        status: finalStatus,
        projectName: job.projectName || '',
        durationMs: Math.max(0, Date.now() - new Date(job.startedAt).getTime()),
        modifiedFiles: job.appliedFiles || [],
        source: 'swarm-lead'
      });
    } catch {}
  }
}
