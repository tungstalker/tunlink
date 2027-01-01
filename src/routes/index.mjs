/**
 * TunLink `routes` domain — single public dispatcher entrypoint.
 * External callers must import only from `src/routes/index.mjs`.
 */
import { handleHealthRoutes } from './health-routes.mjs';
import { handleArchRoutes } from './arch-routes.mjs';
import {
  handleHelpRoutes,
  HELP_RESPONSE_MAX_CHARS,
  normalizeHelpResponseText,
  respondToHelpRequest
} from './help-routes.mjs';
import { handleExtApiStateRoutes } from './ext-api-state-routes.mjs';
import { handleExtApiKeysRoutes } from './ext-api-keys-routes.mjs';
import { handleMemoryProfilesRoutes } from './memory-profiles-routes.mjs';
import { handleMemoryEntriesRoutes } from './memory-entries-routes.mjs';
import { handleStudioCatalogRoutes } from './studio-catalog-routes.mjs';
import { handleStudioTasksChatRoutes } from './studio-tasks-chat-routes.mjs';
import { handleStudioWorkflowsRoutes } from './studio-workflows-routes.mjs';
import { handleVmRoutes } from './vm-routes.mjs';
import { handlePeerAiModelsRoutes } from './peer-ai-models-routes.mjs';
import { handlePeerAiEnginesRoutes } from './peer-ai-engines-routes.mjs';
import { handlePeerAiProjectsRoutes } from './peer-ai-projects-routes.mjs';
import { handlePeerAiMemoryRoutes } from './peer-ai-memory-routes.mjs';
import { handlePeerAiModelLabRoutes } from './peer-ai-modellab-routes.mjs';
import { handleMacosRemoteRoutes, handleMacosVncBridgeUpgrade } from './macos-remote-routes.mjs';
import { handleEngineControlRoutes, validateEngineSetupPayload, validateAssignModelPayload } from './engine-control-routes.mjs';
import { handleRemoteEnginesRoutes } from './remote-engines-routes.mjs';
import {
  handleMobileRunnerRoutes,
  handleMobileRunnerStudioUpgrade,
  MOBILE_RUNNER_API_PREFIX,
  MOBILE_RUNNER_STUDIO_PREFIX
} from './mobile-runner-routes.mjs';
import {
  handleProductsCanvixRoutes,
  probeCanvixHealth,
  CANVIX_HEALTH_PATH,
  CANVIX_CONFIG_PATH,
  CANVIX_HEALTH_TIMEOUT_MS
} from './products-canvix-routes.mjs';
import { handleProvisionRoutes } from './provision-routes.mjs';
import { handleNodeAliasRoutes } from './node-alias-routes.mjs';
import { handleOrchestratorRoutingRoutes } from './orchestrator-routing-routes.mjs';
import { handleOvernightDailyRoutes } from './overnight-daily-routes.mjs';
import { handleProfileSettingsRoutes } from './profile-settings-routes.mjs';
import { handleUnifiedProjectsRoutes, buildUnifiedProjectsList } from './unified-projects.mjs';
import { handleImageMediaRoutes, resolveSourceImageBuffer } from './image-media-routes.mjs';
import { FileBridgeOutbox, handleBridgeSyncRoutes } from './bridge-sync-routes.mjs';
import { fetchTunLinkDevSummary, handleTunLinkDevSummaryRoute } from './tunlink-dev-summary.mjs';

export {
  handleHelpRoutes,
  HELP_RESPONSE_MAX_CHARS,
  normalizeHelpResponseText,
  respondToHelpRequest,
  handleMacosRemoteRoutes,
  handleMacosVncBridgeUpgrade,
  handleEngineControlRoutes,
  handleRemoteEnginesRoutes,
  handleMobileRunnerRoutes,
  handleMobileRunnerStudioUpgrade,
  MOBILE_RUNNER_API_PREFIX,
  MOBILE_RUNNER_STUDIO_PREFIX,
  handleProductsCanvixRoutes,
  probeCanvixHealth,
  CANVIX_HEALTH_PATH,
  CANVIX_CONFIG_PATH,
  CANVIX_HEALTH_TIMEOUT_MS,
  validateEngineSetupPayload,
  validateAssignModelPayload,
  handleProvisionRoutes,
  handleNodeAliasRoutes,
  handleOrchestratorRoutingRoutes,
  handleOvernightDailyRoutes,
  handleProfileSettingsRoutes,
  handleUnifiedProjectsRoutes,
  buildUnifiedProjectsList,
  handleImageMediaRoutes,
  resolveSourceImageBuffer,
  FileBridgeOutbox,
  handleBridgeSyncRoutes,
  fetchTunLinkDevSummary,
  handleTunLinkDevSummaryRoute
};

export const MODULAR_ROUTE_HANDLERS = Object.freeze([
  handleHealthRoutes,
  handleArchRoutes,
  handleHelpRoutes,
  handleExtApiStateRoutes,
  handleExtApiKeysRoutes,
  handleMemoryProfilesRoutes,
  handleMemoryEntriesRoutes,
  handleStudioCatalogRoutes,
  handleStudioTasksChatRoutes,
  handleStudioWorkflowsRoutes,
  handleVmRoutes,
  handlePeerAiModelsRoutes,
  handlePeerAiEnginesRoutes,
  handlePeerAiProjectsRoutes,
  handlePeerAiMemoryRoutes,
  handlePeerAiModelLabRoutes,
  handleMacosRemoteRoutes,
  handleEngineControlRoutes,
  handleRemoteEnginesRoutes,
  handleMobileRunnerRoutes,
  handleProductsCanvixRoutes,
  handleProvisionRoutes,
  handleNodeAliasRoutes,
  handleOrchestratorRoutingRoutes,
  handleOvernightDailyRoutes,
  handleProfileSettingsRoutes,
  handleUnifiedProjectsRoutes,
  handleImageMediaRoutes,
  handleBridgeSyncRoutes,
  handleTunLinkDevSummaryRoute
]);

/**
 * Dispatch an incoming HTTP request through registered modular route handlers.
 * Returns `true` when a handler matched and finished the response, `false` otherwise.
 */
export async function dispatchModularRoutes(req, res, ctx = {}) {
  for (const handler of MODULAR_ROUTE_HANDLERS) {
    if (await handler(req, res, ctx)) return true;
  }
  return false;
}
