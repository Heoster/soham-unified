/**
 * POST /api/automations/:slug/run, GET /api/automations
 * ════════════════════════════════════════════════════════════════════════════
 * The backend asking n8n to do something, when something asks the backend to.
 *
 * ── What this is not ────────────────────────────────────────────────────────
 *
 * It is not a proxy. n8n is a separate Render service with its own hostname and its
 * own login; it serves its editor at `https://<n8n-host>/workflow` because that is
 * how it is configured (`N8N_PATH=/workflow/`). Nobody reaches it *through* this
 * process, and this process going down does not take the editor with it.
 *
 * What happens here is one direction of traffic, on demand: an authenticated caller
 * says "run this automation", and the server makes an HTTPS request to n8n's
 * production webhook. The browser never gets n8n's session, the webhook secret never
 * leaves the server, and n8n's API key is never handed to a client.
 *
 * ── Why the slug is validated so hard ───────────────────────────────────────
 *
 * The slug is concatenated into the webhook URL. Left raw, `../../api/v1/workflows`
 * would turn "run a webhook" into "call any n8n endpoint with the server's
 * credentials", which is a much larger permission than this route is meant to
 * grant. So: one path segment, lowercase, no dots, no slashes — and the same
 * allow-list n8n itself uses for webhook paths.
 */

import type { Request, Response } from 'express';

import '../middleware/request-id';
import '../middleware/user-identity';
import { logger } from '../utils/logger';
import { n8nCapability, n8nConfig, N8nError, triggerN8nWebhook } from '../n8n/client';

/** One URL segment: what n8n accepts as a webhook path, and nothing else. */
const SLUG = /^[a-z0-9](?:[a-z0-9_-]{0,63})$/;

/** Test hook: drive the routes with a fake fetch instead of the network. */
let injectedFetch: typeof fetch | null = null;
export function __setN8nFetchForTests(fetchImpl: typeof fetch | null): void {
  injectedFetch = fetchImpl;
}

function fail(req: Request, res: Response, error: unknown): void {
  if (error instanceof N8nError) {
    res.status(error.status).json({
      error: error.code,
      code: error.code,
      message: error.message,
      ...error.details,
      requestId: req.requestId,
    });
    return;
  }

  const message = error instanceof Error ? error.message : String(error);
  logger.error('Automation route failed', { message, requestId: req.requestId });
  res.status(500).json({
    error: 'AUTOMATION_FAILED',
    code: 'AUTOMATION_FAILED',
    message,
    requestId: req.requestId,
  });
}

/**
 * GET /api/automations — is n8n configured, and where.
 *
 * Exists so a client can tell "this deployment has no automations" from "the
 * automation you asked for failed", which are otherwise the same 502 in a log.
 */
export function automationsCapabilityHandler(req: Request, res: Response): void {
  try {
    const config = n8nConfig();
    res.json({ success: true, n8n: n8nCapability(config), requestId: req.requestId });
  } catch (error) {
    fail(req, res, error);
  }
}

/**
 * POST /api/automations/:slug/run — start one workflow through its webhook.
 *
 * The body is passed through to n8n unchanged: a webhook payload is the workflow's
 * own contract, and rewriting it here would mean maintaining that contract twice.
 */
export async function runAutomationHandler(req: Request, res: Response): Promise<void> {
  const uid = req.verifiedUserId;
  if (!uid) {
    res.status(401).json({
      error: 'AUTH_REQUIRED',
      code: 'AUTH_REQUIRED',
      message: 'Starting an automation spends real work on your behalf, so it needs a signed-in account.',
      requestId: req.requestId,
    });
    return;
  }

  const slug = String(req.params.slug ?? '');
  if (!SLUG.test(slug)) {
    res.status(400).json({
      error: 'INVALID_WEBHOOK',
      code: 'INVALID_WEBHOOK',
      message: 'A webhook path is one lowercase segment: letters, digits, dash or underscore. It is joined onto n8n\'s URL, so it cannot be a path.',
      requestId: req.requestId,
    });
    return;
  }

  try {
    const config = n8nConfig();
    if (!config) {
      res.status(503).json({
        error: 'N8N_NOT_CONFIGURED',
        code: 'N8N_NOT_CONFIGURED',
        message:
          'This deployment has no n8n. Set N8N_BASE_URL to its host and prefix (for example https://soham-n8n.onrender.com/workflow) to enable automations.',
        requestId: req.requestId,
      });
      return;
    }

    const payload = req.body && typeof req.body === 'object' ? req.body : {};
    const started = await triggerN8nWebhook(config, slug, payload, { fetchImpl: injectedFetch ?? undefined });

    logger.info('Automation started', { slug, userId: uid, requestId: req.requestId, status: started.status });

    res.status(202).json({
      success: true,
      automation: slug,
      upstreamStatus: started.status,
      // n8n answers whatever the workflow's Webhook node response mode says. Passing
      // it through is honest: a caller that asked for "respond immediately" gets the
      // body n8n chose, not one invented here.
      response: started.body,
      requestId: req.requestId,
    });
  } catch (error) {
    fail(req, res, error);
  }
}
