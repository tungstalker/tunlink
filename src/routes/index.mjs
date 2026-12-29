/**
 * TunLink `routes` domain — single public dispatcher entrypoint.
 * External callers must import only from `src/routes/index.mjs`.
 */
import { handleHealthRoutes } from './health-routes.mjs';
import { handleArchRoutes } from './arch-routes.mjs';
import { handleHelpRoutes } from './help-routes.mjs';

export const MODULAR_ROUTE_HANDLERS = Object.freeze([
  handleHealthRoutes,
  handleArchRoutes,
  handleHelpRoutes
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
