/**
 * Machine callers: the research workflow service, and nothing else.
 *
 * ── Why this exists ─────────────────────────────────────────────────────────
 *
 * The workflow service runs on Render, outside this API, and needs three things:
 * search results, page text, and model completions. It authenticates with the same
 * shared `SOHAM_API_KEY` every client uses — which is exactly the problem. That key
 * opens every `/api` route, including the ones `access-policy.ts` marks
 * identity-only. Handing it to a second service would quietly hand that service the
 * whole private surface.
 *
 * So a second credential: `WORKFLOW_SERVICE_TOKEN`, sent as `x-workflow-token`.
 * Presenting it does two things:
 *
 *   1. It identifies the caller as the workflow service, which exempts it from the
 *      per-IP anonymous allowance (a research run makes dozens of calls from one
 *      IP and would exhaust a human's daily budget in a single report — and it
 *      would do so as "anonymous", which is a lie about who spent the money).
 *   2. It restricts the caller to an allowlist of routes. A workflow token cannot
 *      reach `/api/memory/*`, `/api/documents/*`, or anything else that touches
 *      stored data, even though the shared API key would allow it.
 *
 * ── What it does not do ─────────────────────────────────────────────────────
 *
 * It does not replace the API key. Both are required: the key says "a client of
 * this service", the token says "the workflow service specifically". Requiring
 * both means a leaked API key is not enough to impersonate the workflow, and a
 * leaked service token is not enough to reach any route on its own.
 *
 * If `WORKFLOW_SERVICE_TOKEN` is unset, the header is refused with a 503 that names
 * the variable — an unconfigured deployment must not fail open.
 */

import type { Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'crypto';
import { logger } from '../utils/logger';
// Pulls in the `requestId` augmentation on Express's Request; without it this file
// only typechecks when something else in the build imports it first.
import './request-id';

declare global {
  namespace Express {
    interface Request {
      /** Set only when a valid workflow service token was presented. */
      serviceCaller?: 'workflow';
    }
  }
}

/**
 * What the workflow service may call.
 *
 * Deliberately the three capabilities a research run needs and no more. `/agent/model`
 * is the model-completion route; `/ai/search` returns ranked sources; `/ai/read-page`
 * reads one URL through the guarded reader.
 *
 * Kept in step with the workflow service's `src/backend.ts` — if a route is renamed
 * there and not here, the run fails with `SERVICE_ROUTE_FORBIDDEN`, which says which
 * route was refused.
 */
export const SERVICE_ALLOWED_PREFIXES: readonly string[] = ['/ai/search', '/ai/read-page', '/agent/model'];

export interface ServiceCallerOptions {
  /** Test hook; defaults to `process.env.WORKFLOW_SERVICE_TOKEN`. */
  token?: string;
  allowedPrefixes?: readonly string[];
}

/** Constant-time comparison that tolerates different lengths without leaking them. */
export function tokensMatch(presented: string, expected: string): boolean {
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    // Still do the work, so timing does not reveal the length mismatch.
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

function matchesAny(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some(prefix => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(prefix));
}

export function workflowServiceMiddleware(options: ServiceCallerOptions = {}) {
  const configured = options.token ?? process.env.WORKFLOW_SERVICE_TOKEN ?? '';
  const allowed = options.allowedPrefixes ?? SERVICE_ALLOWED_PREFIXES;

  return (req: Request, res: Response, next: NextFunction): void => {
    const presented = req.headers['x-workflow-token'];

    // No header: an ordinary client. Leave it alone; every other check applies.
    if (typeof presented !== 'string' || presented.length === 0) {
      next();
      return;
    }

    if (!configured) {
      logger.error('Workflow service token presented but WORKFLOW_SERVICE_TOKEN is not set', {
        path: req.originalUrl,
        requestId: req.requestId,
      });
      res.status(503).json({
        error: 'SERVICE_CALLS_NOT_CONFIGURED',
        code: 'SERVICE_CALLS_NOT_CONFIGURED',
        message:
          'This server has no WORKFLOW_SERVICE_TOKEN, so it cannot accept calls from the research workflow service. Set it on both services to the same value.',
        requestId: req.requestId,
      });
      return;
    }

    if (!tokensMatch(presented, configured)) {
      logger.warn('Invalid workflow service token', { path: req.originalUrl, requestId: req.requestId });
      res.status(401).json({
        error: 'INVALID_SERVICE_TOKEN',
        code: 'INVALID_SERVICE_TOKEN',
        message: 'The x-workflow-token header did not match this server\'s WORKFLOW_SERVICE_TOKEN.',
        requestId: req.requestId,
      });
      return;
    }

    /*
     * The token is genuine, but it is not a skeleton key. `req.path` is already
     * stripped of the `/api` mount prefix by Express, so the allowlist is written
     * the way the router sees it.
     */
    if (!matchesAny(req.path, allowed)) {
      logger.warn('Workflow service token used on a route outside its allowlist', {
        path: req.originalUrl,
        requestId: req.requestId,
      });
      res.status(403).json({
        error: 'SERVICE_ROUTE_FORBIDDEN',
        code: 'SERVICE_ROUTE_FORBIDDEN',
        message: `The workflow service token may only call ${allowed.map(prefix => `/api${prefix}`).join(', ')}; ${req.method} /api${req.path} is outside that list.`,
        requestId: req.requestId,
      });
      return;
    }

    req.serviceCaller = 'workflow';
    next();
  };
}
