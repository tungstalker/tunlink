export {
  LAYER1_FROZEN_KERNEL,
  LAYER1_SECURITY_FILES,
  PROTECTED_DEV_PATH_RE,
  MODULAR_DOMAIN_DIRS,
  normalizeRepoPath,
  isDomainModulePath,
  classifyFileTier,
  classifyEvolutionTier,
  evaluateChangedFilesPolicy
} from './tier-policy.mjs';

export {
  DOMAIN_MAX_LOC,
  checkDomainFileSizeGuard,
  runBoundariesStrictCheck,
  runSmokeAndTargetedTests,
  runEvolutionAutoGate
} from './auto-gate.mjs';

export {
  EvolutionStrikeTracker,
  stripEscalationTitlePrefixes,
  buildEscalationTopicDedupeKey,
  buildEvolutionEscalationPayload,
  findMatchingPendingEscalation,
  upsertEvolutionEscalation
} from './escalation-bridge.mjs';

export {
  buildAutonomousResearchQuery,
  shouldTriggerAutonomousDevelop,
  migrateLegacySelfEvolveSettings,
  selectHealthyFailoverPeersForRequeue,
  SWARM_CONTINUOUS_MISSION_BRIEF,
  buildSwarmResearchFanOutSubtasks,
  shouldEscalateNodeOffline,
  pickStrongestAiNodeForEvolution,
  pickStrongestAiNodesForEvolution
} from './autonomous-rnd.mjs';

export {
  normalizeProposalTitle,
  extractTopicTokens,
  isSemanticallyDuplicateProposal,
  filterAndDedupRoadmapProposals,
  findUndefinedAddedCallsInDiff,
  validateNewModuleFilePolicy
} from './evolve-quality-guards.mjs';

export {
  scanRelativeImportSpecifiers,
  precheckTestRelativeImports,
  validateNewWorktreeFile,
  classifyPatchFailureReason,
  formatZeroAppliedEditsReport
} from './worktree-patch-guards.mjs';

export {
  MIN_DISK_HEADROOM_GB,
  DISCRETE_GPU_VRAM_RATIO,
  UNIFIED_RAM_VRAM_RATIO,
  HITL_AUTO_APPROVE_MAX_GB,
  DEFAULT_HF_ORG_WHITELIST,
  ALLOWED_ACTIONS,
  isRegistryWhitelisted,
  checkDiskGuard,
  checkVramGuard,
  evaluateHitlGate,
  validateProvisionPlan
} from './provision-guardrails.mjs';

export {
  PROVISION_PLAN_KEYS,
  DEFAULT_TIER1_MODEL,
  MAX_PROVISION_RETRIES,
  buildProvisionPrompt,
  parseStrictProvisionJson,
  buildCloudFallbackPlan,
  createTier1SwarmCaller,
  planCapabilityProvision
} from './ai-provisioner.mjs';

export {
  PROVISION_COMMAND,
  PROVISION_API_PATH,
  MAX_PULLS_PER_HOUR_PER_NODE,
  MAX_CONSECUTIVE_PULL_FAILURES,
  PULL_FAILURE_COOLDOWN_MS,
  MIN_SMOKE_TOK_PER_SEC,
  SAFE_ENGINE_ALLOWLIST,
  ProvisionRateLimiter,
  dispatchProvisionCommand,
  executeSafeModelPull,
  microSmokeTest,
  executeProvisionPlan,
  selectProvisionEngine
} from './provision-executor.mjs';

export {
  OVERNIGHT_DAILY_TASK_ID,
  VALID_RUN_CONDITIONS,
  DEFAULT_OVERNIGHT_DAILY_CONFIG,
  formatLocalDateKey,
  normalizeOvernightDailyConfig,
  isWithinOvernightSchedule,
  evaluateOvernightRunGate,
  shouldPublishOvernightReport,
  OvernightDailyController
} from './overnight-daily-bridge.mjs';

export {
  CUSTOM_MODULES_DIR_NAME,
  VALID_CUSTOM_MODULE_KINDS,
  validateCustomModuleManifest,
  assertInsideCustomModulesDir,
  evaluateEvolutionWriteAccess,
  CustomModuleManager
} from './custom-modules.mjs';

export {
  CONTRIBUTOR_PROPOSALS_FILENAME,
  CONTRIBUTOR_REVIEW_ENDPOINT,
  CORE_SENSITIVE_PATH_RE,
  classifyCoreSecuritySensitivity,
  buildContributorAiReviewDirective,
  containsLikelySecret,
  ContributorReviewQueue
} from './contributor-review-queue.mjs';

export {
  computeIssueFingerprint,
  scanStaticUiIssues,
  scanWindowsShellBugs,
  auditProject,
  auditProjectAsync,
  pickTopReliableIssue
} from './project-audit-scanner.mjs';

export {
  BRANCH_PROPOSALS_FILENAME,
  buildSlug,
  ProjectSelfHealer
} from './project-self-healer.mjs';

export {
  HEAL_QUEUE_FILENAME,
  DEFAULT_MAX_RETRIES,
  DEFAULT_MAX_PENDING_PROPOSALS,
  DEFAULT_COOLDOWN_MS,
  DEFAULT_INFRA_FAIL_LIMIT,
  isInfraFailureReason,
  ProjectHealQueue
} from './project-heal-queue.mjs';

export {
  FORBIDDEN_RELEASE_PATH_RE,
  validateAutoReleaseSafety,
  autoReleaseMergedProject
} from './project-auto-release.mjs';

export {
  SWARM_24X7_STATE_FILENAME,
  DEFAULT_INTER_TASK_MS,
  DEFAULT_INTER_CYCLE_MS,
  DEFAULT_INFRA_BACKOFF_MS,
  resolveBrainNodes,
  selectDiscoveryBatch,
  parseDiscoveredIssuesJson,
  SwarmContinuousOrchestrator
} from './swarm-continuous-orchestrator.mjs';
