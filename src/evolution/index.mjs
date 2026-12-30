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
