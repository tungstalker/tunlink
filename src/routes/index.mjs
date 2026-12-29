/**
 * TunLink `routes` domain — single public dispatcher entrypoint.
 * External callers must import only from `src/routes/index.mjs`.
 */
import { handleHealthRoutes } from './health-routes.mjs';
import { handleArchRoutes } from './arch-routes.mjs';
import { handleHelpRoutes } from './help-routes.mjs';
import { handleExtApiStateRoutes } from './ext-api-state-routes.mjs';
import { handleExtApiKeysRoutes } from './ext-api-keys-routes.mjs';
import { handleMemoryProfilesRoutes } from './memory-profiles-routes.mjs';
import { handleMemoryEntriesRoutes } from './memory-entries-routes.mjs';
import { handleVmRoutes } from './vm-routes.mjs';

export const MODULAR_ROUTE_HANDLERS = Object.freeze([
  handleHealthRoutes,
  handleArchRoutes,
  handleHelpRoutes,
  handleExtApiStateRoutes,
  handleExtApiKeysRoutes,
  handleMemoryProfilesRoutes,
  handleMemoryEntriesRoutes,
  handleVmRoutes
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
