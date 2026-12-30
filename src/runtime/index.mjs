/**
 * TunLink `runtime` domain — public entrypoint.
 * External callers must import only from `src/runtime/index.mjs`.
 */
export {
  discoverMacosEngines,
  resolveEngineConcurrency,
  resolveEnginePort,
  parseSplashListOutput,
  parseOllamaTagsPayload,
  parseOllamaPsPayload,
  parseOpenAiModelsPayload,
  distinguishSplashVsOmlx
} from './macos-engine-discovery.mjs';

export {
  SAFE_MODEL_ID_RE,
  ALLOWED_MANAGED_ENGINES,
  createMacEngineLifecycleManager
} from './splash-lifecycle.mjs';

export {
  FACT_SHEET_SCHEMA_VERSION,
  normalizeHostState,
  parseNvidiaSmiGpus,
  parseDfOutput,
  parseWindowsDiskOutput,
  parseMacSysctl,
  buildComputeSlots,
  clearFactSheetCache,
  probeNodeFactSheet
} from './probe-node.mjs';

export {
  DEFAULT_AUDIT_MAX_ENTRIES,
  DEFAULT_LOOP_WINDOW_MS,
  DEFAULT_MAX_RUNS_PER_HOUR,
  configureShieldAudit,
  recordShieldEvent,
  getShieldAuditLog,
  clearShieldAuditLog,
  checkPathAllowed,
  redactSecrets,
  validateServiceBind,
  checkLoopBreaker,
  isTaskQuarantined,
  resetLoopBreaker,
  getLoopBreakerSnapshot,
  parseListeningServices,
  auditListeningBinds
} from './swarm-shield.mjs';

export {
  SHIELD_ACTIVE_GUARDS,
  collectUnsafeBindsFromNodes,
  getSwarmShieldTelemetry,
  guardBoundaryPayload
} from './swarm-shield-telemetry.mjs';

export {
  BUILTIN_ENGINE_ID,
  DEFAULT_BUILTIN_HOST,
  DEFAULT_BUILTIN_PORT,
  DEFAULT_STOP_GRACE_MS,
  SPECIALIZED_ENGINES,
  ENGINE_PREFERENCE_MODES,
  resolveBuiltinBinaryPath,
  detectBuiltinBackend,
  detectMacMlxAdapter,
  getAllowedModelRootsFromStorage,
  validateBuiltinModelPath,
  buildLlamaServerArgs,
  selectPreferredEngine,
  probeBuiltinEngineStatus,
  BuiltinEngineManager
} from './builtin-engine.mjs';

export {
  AGY_ACTIVITY_TTL_MS,
  AGY_ACTIVE_RECENT_WINDOW_MS,
  maskAccountEmail,
  probeAgyStatus,
  AgyActivityTracker
} from './agy-status.mjs';
