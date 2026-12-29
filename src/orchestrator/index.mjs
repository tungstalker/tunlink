export {
  buildDirectSystemPrompt,
  estimateTextTokens,
  buildGuideContextForAiPrompt,
  extractFeedbackTagsFromReply,
  extractOtpRequestsFromReply,
  extractPhoneVerifyRequestsFromReply,
  buildAuthOtpPromptBlock,
  buildWorklogIncidentPromptBlock
} from './prompt-builder.mjs';

export {
  extractRosterNodeMaxContext,
  inferContextWindowForLead,
  makeWorkspaceKey,
  isGenericConversationTitle,
  isLowInfoTitle,
  buildCleanHeuristicTitle,
  sanitizeGeneratedTitle
} from './context-and-titles.mjs';

export {
  filterFallbackRoster,
  buildAiRoster,
  normalizePlannedEngine,
  PARALLEL_LOCAL_ENGINES,
  localEngineToggleValue,
  localEngineRuntimeAvailable,
  localEngineModelFor,
  listEnabledLocalEngines
} from './roster-helpers.mjs';

export {
  buildInterAiHandoffBlock,
  prepareSubtaskExecutionInput,
  isShellEngine,
  resolvePureShellCommand,
  CLI_ENGINE_SET,
  CLI_OR_SHELL_ERROR_RE,
  isThirdPartyAuthError,
  isLocalCapableRosterNode,
  isCliOrShellFailoverEligible
} from './handoff-and-failover.mjs';

export {
  extractPreferredQuantFromText,
  MAX_AUTO_CONTINUATIONS,
  detectTruncatedReply,
  stitchContinuationText,
  parseDirectOllamaPullIntent
} from './hf-pull-intent.mjs';

export {
  validateAndNormalizeHuggingFacePullRef,
  searchHuggingFaceGgufModels
} from './hf-model-resolver.mjs';

export {
  getHostProjectTree,
  readHostProjectFiles,
  buildUnifiedFileDiff,
  countDiffStats,
  applyHostProjectPatches,
  getHostProjectFileDiff,
  verifyHostProject
} from './host-project-ops.mjs';
