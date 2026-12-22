/**
 * POST /api/research, GET /api/research/:handle, DELETE /api/research/:handle
 * ════════════════════════════════════════════════════════════════════════════
 * Deep research, as three cheap HTTP calls around one expensive run.
 *
 * ── Why it is a job and not a request ───────────────────────────────────────
 *
 * A deep research run plans, searches, reads ten pages and makes a dozen model
 * calls. That is minutes, not seconds, and it must survive a page timing out
 * halfway through. So the backend does not do the work: it asks Render to start a
 * flow, hands back a handle, and answers status polls until the run finishes.
 *
 * ── Identity is required, and binds the run ─────────────────────────────────
 *
 * Every run costs real model and search budget, so an anonymous caller cannot start
 * one. The handle returned at start is an HMAC over `uid:runId`, which means:
 *
 *   - only the account that started the run can read it, even if the run id leaks
 *     (run ids appear in logs and in the Render dashboard);
 *   - a browser can poll without re-sending its token on every call, while still
 *     being unable to read a different account's report.
 *
 * ── What each failure means ─────────────────────────────────────────────────
 *
 *   401 AUTH_REQUIRED              no verified identity
 *   403 RESEARCH_HANDLE_MISMATCH   the handle was not signed for this account
 *   404 RESEARCH_RUN_NOT_FOUND     Render does not know that run
 *   429 RESEARCH_RATE_LIMITED      Render's root-run rate limit
 *   501 RESEARCH_NOT_CONFIGURED    this deployment has no workflow service wired
 *   502 RESEARCH_AUTH_FAILED       RENDER_API_KEY lacks the Workflows scope
 *   502 RESEARCH_UNAVAILABLE       Render could not be reached
 *
 * Every one of them names its cause. A generic 500 here would be indistinguishable
 * from a bug in this file.
 */

import type { Request, Response } from 'express';
import { logger } from '../utils/logger';
import '../middleware/request-id';
import {
  ResearchWorkflowError,
  createResearchClient,
  researchConfigFromEnv,
  verifyRunHandle,
  type ResearchClient,
  type ResearchRunStatus,
} from '../research/workflow-client';

/** The question is the whole input; a run on a vague one wastes real money. */
const MIN_QUESTION_CHARS = 8;
const MAX_QUESTION_CHARS = 1_000;
const DEPTHS = new Set(['quick', 'standard', 'deep']);

/** How long a client should wait between polls, per state. */
const POLL_AFTER_RUNNING_MS = 4_000;
const POLL_AFTER_QUEUED_MS = 2_000;

let cachedClient: ResearchClient | null = null;

/** Test-only override, set through `__setResearchClientForTests`. */
let injectedClient: ResearchClient | null = null;

/**
 * One research client for the whole process.
 *
 * Shared with `routes/jobs.ts`: the cron trigger starts the same kind of run, and a
 * second memoised client would read a second configuration and drift.
 */
export function getResearchClient(): ResearchClient {
  const injected = injectedClient;
  if (injected) return injected;

  const existing = cachedClient;
  if (existing) return existing;

  const built = createResearchClient(researchConfigFromEnv());
  cachedClient = built;
  return built;
}

/** Test hook: drop the memoised client so the next call re-reads the environment. */
export function __resetResearchClientForTests(): void {
  cachedClient = null;
  injectedClient = null;
}

/** Test hook: drive the routes with a fake runner instead of Render. */
export function __setResearchClientForTests(client: ResearchClient | null): void {
  injectedClient = client;
  cachedClient = null;
}

const client = getResearchClient;

function requireIdentity(req: Request, res: Response): string | null {
  const uid = req.verifiedUserId;
  if (!uid) {
    res.status(401).json({
      error: 'AUTH_REQUIRED',
      code: 'AUTH_REQUIRED',
      message:
        'Deep research spends model and search budget on your behalf, so it needs a signed-in account. Sign in and try again.',
      requestId: req.requestId,
    });
    return null;
  }
  return uid;
}

function fail(req: Request, res: Response, error: unknown): void {
  if (error instanceof ResearchWorkflowError) {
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
  logger.error('Research route failed', { message, requestId: req.requestId });
  res.status(500).json({
    error: 'RESEARCH_FAILED',
    code: 'RESEARCH_FAILED',
    message,
    requestId: req.requestId,
  });
}

/** Shape of a status response, in one place so start and poll agree. */
function statusPayload(status: ResearchRunStatus, flowSlug: string) {
  return {
    success: true,
    runId: status.runId,
    state: status.state,
    rawStatus: status.rawStatus,
    flow: flowSlug,
    report: status.report,
    error: status.error,
    startedAt: status.startedAt,
    completedAt: status.completedAt,
    attempts: status.attempts,
    pollAfterMs:
      status.state === 'queued'
        ? POLL_AFTER_QUEUED_MS
        : status.state === 'running'
          ? POLL_AFTER_RUNNING_MS
          : 0,
  };
}

/* ─── GET /api/research ───────────────────────────────────────────────────── */

/**
 * Is research available here, and what would it call?
 *
 * Cheap, public to any holder of the API key, and useful to the UI: it decides
 * whether to show the feature at all, and it tells an operator which variable is
 * missing instead of making them read a 501 from a POST.
 */
export async function researchCapabilityHandler(_req: Request, res: Response): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const capability = client().capability();

  res.json({
    success: true,
    available: capability.enabled,
    flow: capability.flowSlug,
    reason: capability.reason,
    code: capability.code,
    depthOptions: ['quick', 'standard', 'deep'],
  });
}

/* ─── POST /api/research ──────────────────────────────────────────────────── */

export async function startResearchHandler(req: Request, res: Response): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const uid = requireIdentity(req, res);
  if (!uid) return;

  const body = (req.body ?? {}) as Record<string, unknown>;
  const question = typeof body.question === 'string' ? body.question.replace(/\s+/g, ' ').trim() : '';

  if (question.length < MIN_QUESTION_CHARS) {
    res.status(400).json({
      error: 'QUESTION_TOO_SHORT',
      code: 'QUESTION_TOO_SHORT',
      message: `A research question needs at least ${MIN_QUESTION_CHARS} characters. Ask something specific: "Did regional emissions fall in 2026?" rather than "emissions".`,
      requestId: req.requestId,
    });
    return;
  }

  if (question.length > MAX_QUESTION_CHARS) {
    res.status(400).json({
      error: 'QUESTION_TOO_LONG',
      code: 'QUESTION_TOO_LONG',
      message: `The question is ${question.length} characters; the limit is ${MAX_QUESTION_CHARS}.`,
      requestId: req.requestId,
    });
    return;
  }

  const depthRaw = typeof body.depth === 'string' ? body.depth.toLowerCase() : 'standard';
  const depth = DEPTHS.has(depthRaw) ? (depthRaw as 'quick' | 'standard' | 'deep') : 'standard';

  const language =
    typeof body.language === 'string' && /^[a-zA-Z]{2}(-[a-zA-Z]{2,4})?$/.test(body.language)
      ? body.language.toLowerCase()
      : undefined;

  const timeframe = typeof body.timeframe === 'string' ? body.timeframe.trim().slice(0, 100) : undefined;

  try {
    const research = client();
    const started = await research.start({
      question,
      depth,
      ...(language ? { language } : {}),
      ...(timeframe ? { timeframe } : {}),
      userId: uid,
      /*
       * The request id doubles as the idempotency key: if the browser retries this
       * POST because the first response was slow, Render returns the run that is
       * already going instead of starting a second one and charging for both.
       */
      idempotencyKey: req.requestId ?? undefined,
    });

    res.status(202).json({
      success: true,
      runId: started.runId,
      handle: started.handle,
      state: started.state,
      rawStatus: started.rawStatus,
      flow: started.flowSlug,
      pollAfterMs: POLL_AFTER_QUEUED_MS,
      message: 'The research run has started. Poll GET /api/research/:handle until state is terminal.',
      requestId: req.requestId,
    });
  } catch (error) {
    fail(req, res, error);
  }
}

/* ─── GET /api/research/:handle ───────────────────────────────────────────── */

export async function getResearchHandler(req: Request, res: Response): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const uid = requireIdentity(req, res);
  if (!uid) return;

  const research = client();
  const handle = String(req.params.handle ?? '');
  const capability = research.capability();
  const secret = researchConfigFromEnv().handleSecret;

  if (!capability.enabled || !secret) {
    res.status(501).json({
      error: capability.code ?? 'RESEARCH_NOT_CONFIGURED',
      code: capability.code ?? 'RESEARCH_NOT_CONFIGURED',
      message: capability.reason ?? 'Research is not configured on this deployment.',
      requestId: req.requestId,
    });
    return;
  }

  const runId = verifyRunHandle(handle, uid, secret);

  if (!runId) {
    logger.warn('Research handle rejected', { requestId: req.requestId });
    res.status(403).json({
      error: 'RESEARCH_HANDLE_MISMATCH',
      code: 'RESEARCH_HANDLE_MISMATCH',
      message: 'That research handle was not issued to this account. Start a new run instead of reusing one.',
      requestId: req.requestId,
    });
    return;
  }

  try {
    const status = await research.status(runId);
    res.json(statusPayload(status, capability.flowSlug));
  } catch (error) {
    fail(req, res, error);
  }
}

/* ─── DELETE /api/research/:handle ────────────────────────────────────────── */

export async function cancelResearchHandler(req: Request, res: Response): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const uid = requireIdentity(req, res);
  if (!uid) return;

  const research = client();
  const capability = research.capability();
  const secret = researchConfigFromEnv().handleSecret;

  if (!capability.enabled || !secret) {
    res.status(501).json({
      error: capability.code ?? 'RESEARCH_NOT_CONFIGURED',
      code: capability.code ?? 'RESEARCH_NOT_CONFIGURED',
      message: capability.reason ?? 'Research is not configured on this deployment.',
      requestId: req.requestId,
    });
    return;
  }

  const runId = verifyRunHandle(String(req.params.handle ?? ''), uid, secret);

  if (!runId) {
    res.status(403).json({
      error: 'RESEARCH_HANDLE_MISMATCH',
      code: 'RESEARCH_HANDLE_MISMATCH',
      message: 'That research handle was not issued to this account.',
      requestId: req.requestId,
    });
    return;
  }

  try {
    await research.cancel(runId);
    res.json({ success: true, runId, state: 'canceled', message: 'The run was asked to stop; Render cancels its in-flight tasks.' });
  } catch (error) {
    fail(req, res, error);
  }
}
