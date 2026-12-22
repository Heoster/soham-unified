/**
 * POST /api/jobs/research-digest, GET /api/jobs/research-digest/:runId
 * ════════════════════════════════════════════════════════════════════════════
 * A scheduled trigger for deep research, designed for an external cron.
 *
 * ── Why this exists at all ──────────────────────────────────────────────────
 *
 * Render has no free cron tier: the smallest cron job is billed per minute of
 * execution. An external scheduler — cron-job.org, a GitHub Action, n8n, a
 * laptop's `crontab` — costs nothing and does one thing: make an HTTP request on a
 * schedule. This endpoint is the cheapest useful thing to point it at.
 *
 * ── Two credentials, on purpose ─────────────────────────────────────────────
 *
 * The route already sits behind the shared API key (`Authorization: Bearer …`),
 * which every client has. That key alone would let any holder start research runs
 * with `POST /api/research` — so `CRON_SECRET` is not a substitute for it, it is a
 * second, narrower requirement that says "this caller is a scheduler".
 *
 * ── The mistake this is built to prevent ────────────────────────────────────
 *
 * A cron configured for every minute, or a retry storm, would start a paid
 * workflow run every minute: 1,440 runs a day of real model and search spend. So
 * three guards, in order of how often they save you:
 *
 *   1. **A minimum interval per topic** (`RESEARCH_CRON_MIN_INTERVAL_MINUTES`,
 *      default 60). A second call for the same topic inside the window gets
 *      `429 CRON_TOO_FREQUENT` with the seconds to wait — no run is started.
 *   2. **Idempotency keyed on the interval bucket + topic.** A retried request in
 *      the same bucket returns the run that is already going, because Render
 *      honours the key for 24 hours.
 *   3. **The slot is reserved before the start call is awaited**, so two requests
 *      arriving together cannot both pass the interval check.
 *
 * ── What these guards are not ───────────────────────────────────────────────
 *
 * The interval map lives in process memory. On the free plan the service spins
 * down after 15 minutes idle, which clears it — so the guard protects against a
 * misconfigured cron hammering a *running* service, not against a determined
 * attacker. A determined attacker still needs the API key and the cron secret, and
 * then the only cost is money; that is why both are separate from each other.
 */

import type { Request, Response } from 'express';
import { timingSafeEqual, createHash } from 'crypto';
import { logger } from '../utils/logger';
import '../middleware/request-id';
import { ResearchWorkflowError } from '../research/workflow-client';
import { getResearchClient } from './research';

const MIN_QUESTION_CHARS = 8;
const MAX_QUESTION_CHARS = 1_000;
const DEPTHS = new Set(['quick', 'standard', 'deep']);

/** Default window between runs of the same topic. */
const DEFAULT_MIN_INTERVAL_MINUTES = 60;

/** How many topics the in-memory guard remembers before it forgets the oldest. */
const MAX_TRACKED_TOPICS = 200;

const RESERVED_TOPICS = new Map<string, number>();

/** Test hook: forget the interval map. */
export function __resetCronGuardForTests(): void {
  RESERVED_TOPICS.clear();
}

export function cronMinIntervalMinutes(): number {
  const configured = Number(process.env.RESEARCH_CRON_MIN_INTERVAL_MINUTES);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_MIN_INTERVAL_MINUTES;
}

/**
 * Constant-time comparison for the cron secret.
 *
 * Same reasoning as the workflow service token: this is a bearer credential for a
 * route that spends money, and `===` leaks how much of a guess was right.
 */
export function secretsMatch(presented: string, expected: string): boolean {
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

function requireCronSecret(req: Request, res: Response): boolean {
  const expected = (process.env.CRON_SECRET ?? '').trim();
  const presented = req.headers['x-cron-secret'];

  if (!expected) {
    logger.error('Cron trigger called but CRON_SECRET is not set', { requestId: req.requestId });
    res.status(503).json({
      error: 'CRON_NOT_CONFIGURED',
      code: 'CRON_NOT_CONFIGURED',
      message:
        'This server has no CRON_SECRET, so the scheduled trigger is disabled. Set CRON_SECRET on the backend and send the same value as the x-cron-secret header.',
      requestId: req.requestId,
    });
    return false;
  }

  if (typeof presented !== 'string' || !secretsMatch(presented, expected)) {
    logger.warn('Invalid cron secret', { requestId: req.requestId });
    res.status(401).json({
      error: 'INVALID_CRON_SECRET',
      code: 'INVALID_CRON_SECRET',
      message: 'The x-cron-secret header did not match this server\'s CRON_SECRET.',
      requestId: req.requestId,
    });
    return false;
  }

  return true;
}

/** Stable short key for a topic, so the map never grows with question length. */
function topicKey(question: string): string {
  return createHash('sha256').update(question.toLowerCase()).digest('hex').slice(0, 16);
}

function reserve(question: string, now: number, windowMs: number): { ok: true } | { ok: false; retryAfterSeconds: number } {
  const key = topicKey(question);
  const previous = RESERVED_TOPICS.get(key);

  if (previous !== undefined && now - previous < windowMs) {
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (now - previous)) / 1000)) };
  }

  // Reserve before the start call is awaited: two simultaneous requests must not
  // both believe the slot was free.
  if (RESERVED_TOPICS.size >= MAX_TRACKED_TOPICS && !RESERVED_TOPICS.has(key)) {
    const oldest = RESERVED_TOPICS.keys().next().value;
    if (oldest !== undefined) RESERVED_TOPICS.delete(oldest);
  }
  RESERVED_TOPICS.set(key, now);
  return { ok: true };
}

function release(question: string): void {
  RESERVED_TOPICS.delete(topicKey(question));
}

/* ─── POST /api/jobs/research-digest ──────────────────────────────────────── */

export async function startScheduledResearchHandler(req: Request, res: Response): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if (!requireCronSecret(req, res)) return;

  const body = (req.body ?? {}) as Record<string, unknown>;

  // `topic` is accepted as an alias: a scheduled digest usually has a standing
  // subject rather than a question, and both words are obvious at the call site.
  const raw = typeof body.question === 'string' ? body.question : typeof body.topic === 'string' ? body.topic : '';
  const question = raw.replace(/\s+/g, ' ').trim();

  if (question.length < MIN_QUESTION_CHARS) {
    res.status(400).json({
      error: 'QUESTION_TOO_SHORT',
      code: 'QUESTION_TOO_SHORT',
      message: `A scheduled topic needs at least ${MIN_QUESTION_CHARS} characters.`,
      requestId: req.requestId,
    });
    return;
  }

  if (question.length > MAX_QUESTION_CHARS) {
    res.status(400).json({
      error: 'QUESTION_TOO_LONG',
      code: 'QUESTION_TOO_LONG',
      message: `The topic is ${question.length} characters; the limit is ${MAX_QUESTION_CHARS}.`,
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

  const intervalMinutes = cronMinIntervalMinutes();
  const windowMs = intervalMinutes * 60_000;
  const now = Date.now();

  const slot = reserve(question, now, windowMs);
  if (!slot.ok) {
    res.setHeader('Retry-After', String(slot.retryAfterSeconds));
    res.status(429).json({
      error: 'CRON_TOO_FREQUENT',
      code: 'CRON_TOO_FREQUENT',
      message: `This topic already ran a scheduled research run in the last ${intervalMinutes} minute(s). Wait ${slot.retryAfterSeconds} second(s), or raise RESEARCH_CRON_MIN_INTERVAL_MINUTES if the schedule is genuinely this frequent.`,
      retryAfterSeconds: slot.retryAfterSeconds,
      requestId: req.requestId,
    });
    return;
  }

  /*
   * Idempotency: the bucket is derived from the interval window, so every retry of
   * the same scheduled slot maps to one run. Render returns the existing run for 24
   * hours rather than starting a second one.
   */
  const bucket = Math.floor(now / windowMs);
  const idempotencyKey = `cron:${topicKey(question)}:${bucket}`;

  try {
    const started = await getResearchClient().start({
      question,
      depth,
      ...(language ? { language } : {}),
      // No account owns a scheduled run; the handle it returns is unusable by
      // design, which is why it is not part of the response.
      userId: 'cron',
      idempotencyKey,
    });

    logger.info('Scheduled research run started', { runId: started.runId, depth, intervalMinutes });

    res.status(202).json({
      success: true,
      runId: started.runId,
      state: started.state,
      flow: started.flowSlug,
      question,
      depth,
      intervalMinutes,
      statusUrl: `/api/jobs/research-digest/${started.runId}`,
      message:
        'The run has started. Poll statusUrl with the same credentials until state is succeeded, failed or canceled.',
      requestId: req.requestId,
    });
  } catch (error) {
    // The slot is released so a transient failure does not block the next attempt
    // for a full interval — a failed start is not a run that happened.
    release(question);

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
    logger.error('Scheduled research failed to start', { message, requestId: req.requestId });
    res.status(500).json({ error: 'RESEARCH_FAILED', code: 'RESEARCH_FAILED', message, requestId: req.requestId });
  }
}

/* ─── GET /api/jobs/research-digest/:runId ────────────────────────────────── */

/**
 * Read a scheduled run.
 *
 * Guarded by the cron secret rather than a user handle: a scheduled run has no
 * account to bind a handle to, and the scheduler needs some way to fetch the
 * report it paid for. The secret is already full-power on this surface, so this
 * adds no reach.
 */
export async function getScheduledResearchHandler(req: Request, res: Response): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if (!requireCronSecret(req, res)) return;

  const runId = String(req.params.runId ?? '');

  try {
    const status = await getResearchClient().status(runId);

    res.json({
      success: true,
      runId: status.runId,
      state: status.state,
      rawStatus: status.rawStatus,
      report: status.report,
      error: status.error,
      startedAt: status.startedAt,
      completedAt: status.completedAt,
      attempts: status.attempts,
      pollAfterMs: status.state === 'succeeded' || status.state === 'failed' || status.state === 'canceled' ? 0 : 4_000,
    });
  } catch (error) {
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
    logger.error('Scheduled research status failed', { message, requestId: req.requestId });
    res.status(500).json({ error: 'RESEARCH_FAILED', code: 'RESEARCH_FAILED', message, requestId: req.requestId });
  }
}
