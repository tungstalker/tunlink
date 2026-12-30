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
