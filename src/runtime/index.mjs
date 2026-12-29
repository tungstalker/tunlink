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
