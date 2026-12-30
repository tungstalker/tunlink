/**
 * TunLink `engines` domain — single public entrypoint.
 * External callers must import only from `src/engines/index.mjs`.
 */
export {
  ENGINE_DEFAULT_PORTS,
  ENGINE_DEFAULT_CONCURRENCY,
  ALLOWED_ENGINES,
  SAFE_MODEL_ID_RE,
  sanitizeModelId,
  resolveEnginePort,
  resolveEngineConcurrency,
  fingerprintEngineEndpoint,
  isTailscaleIp,
  isPrivateLanIp,
  isTailscaleMagicDns,
  isBlockedSsrfHost,
  validateAndPinRemoteEndpoint,
  enforcePinnedHostForHeartbeat,
  formatApiKeyState,
  redactAuthHeaders,
  sanitizeEnginePublicView
} from './engine-policy.mjs';

export { createEngineOpQueue } from './op-queue.mjs';
export { createRemoteEngineRegistry } from './remote-engine-registry.mjs';
export {
  FULL_OS_GRACE_TIMEOUT_SEC,
  LIGHT_CONTAINER_GRACE_TIMEOUT_SEC,
  resolveGraceTimeoutSec,
  computeShutdownPhaseAndProgress,
  createVmShutdownTracker,
  vmShutdownTracker
} from './vm-shutdown-tracker.mjs';
export {
  MOBILE_RUNNER_DEFAULT_PORT,
  MOBILE_RUNNER_STUDIO_PROXY_PREFIX,
  MOBILE_RUNNER_INSTALL_CMD,
  getMobileRunnerOsRole,
  parseAdbDevicesOutput,
  parseX86SimOutput,
  createMobileRunnerAdapter
} from './mobile-runner-adapter.mjs';
export {
  DEFAULT_UPSCALE_MODELS,
  DEFAULT_DETAIL_REFINE_CONFIG,
  classifyResolutionBadge,
  normalizeResolutionTier,
  parseMediaResolutionAndAspect,
  readImageDimensionsFromBuffer,
  computeTargetDimsFromSource,
  findInstalledUpscaleModel,
  appendUpscaleNodesToWorkflow,
  buildStandaloneUpscaleWorkflow,
  buildWan22I2vWorkflow,
  resolveFfmpegBinary,
  upscaleImageCpuSafe,
  transcodeVideoBrowserSafe,
  planDualGpuMediaExecution
} from './media-pipeline.mjs';
