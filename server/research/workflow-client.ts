/**
 * Talking to the research workflow service.
 *
 * ── The shape of this file ──────────────────────────────────────────────────
 *
 * Three things, in order:
 *
 *   1. **Capability.** Is this deployment wired to a workflow service at all? A
 *      missing `RENDER_API_KEY` or `RESEARCH_WORKFLOW_SLUG` is a *configuration*
 *      fact, not an outage, and the routes say so with their own code instead of
 *      pretending a request failed.
 *   2. **Runs.** Start one, read its status, and translate Render's vocabulary
 *      into the four states a client can act on.
 *   3. **Handles.** A signed reference to a run that a browser can poll with only
 *      the run id. The signature binds the run to one account, so a leaked or
 *      guessed run id cannot read someone else's report.
 *
 * ── Why the Render SDK and not raw HTTP ─────────────────────────────────────
 *
 * `@renderinc/sdk` is the same client Render documents, and it keeps the slug
 * format, the idempotency semantics and the status vocabulary in one place. The
 * cost is a dependency in the backend; the alternative is a hand-rolled client that
 * drifts the first time the API changes a field name.
 */

import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { Render } from '@renderinc/sdk';
import { logger } from '../utils/logger';

/* ─── Configuration ──────────────────────────────────────────────────────── */

export interface ResearchConfig {
  /** Render API key with *Workflows > Read* and *Run workflow tasks > Run*. */
  apiKey?: string;
  /** The workflow service's name on Render, e.g. `soham-research`. */
  slug: string;
  /** The flow inside that service, e.g. `deepResearch`. */
  flowName: string;
  /** Signs run handles. Falls back to the API key so a deployment needs no extra secret. */
  handleSecret?: string;
}

export function researchConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ResearchConfig {
  const apiKey = (env.RENDER_API_KEY ?? '').trim();
  const handleSecret = (env.RESEARCH_HANDLE_SECRET ?? env.SOHAM_API_KEY ?? '').trim();

  return {
    ...(apiKey ? { apiKey } : {}),
    slug: (env.RESEARCH_WORKFLOW_SLUG ?? 'soham-research').trim(),
    flowName: (env.RESEARCH_FLOW_NAME ?? 'deepResearch').trim(),
    ...(handleSecret ? { handleSecret } : {}),
  };
}

export interface ResearchCapability {
  enabled: boolean;
  /** Public: the fully qualified flow slug, so an operator can see what would run. */
  flowSlug: string;
  /** Why it is disabled. Null when enabled. */
  reason: string | null;
  /** The response code the routes answer with when disabled. */
  code: string | null;
}

/**
 * Whether research can run here, and what to fix if it cannot.
 *
 * Returning this instead of a boolean is the whole point: `POST /api/research` on a
 * deployment without a Render key answers `501 RESEARCH_NOT_CONFIGURED` with the
 * variable name, rather than a 500 from a client constructed with an empty token.
 */
export function researchCapability(config: ResearchConfig): ResearchCapability {
  const flowSlug = `${config.slug}/${config.flowName}`;

  if (!config.apiKey) {
    return {
      enabled: false,
      flowSlug,
      reason:
        'This deployment has no RENDER_API_KEY, so it cannot start research runs. Set RENDER_API_KEY (Workflows > Read, Run workflow tasks > Run) and RESEARCH_WORKFLOW_SLUG to the workflow service name.',
      code: 'RESEARCH_NOT_CONFIGURED',
    };
  }

  if (!config.slug) {
    return {
      enabled: false,
      flowSlug,
      reason: 'RESEARCH_WORKFLOW_SLUG is empty, so there is no workflow service to call.',
      code: 'RESEARCH_NOT_CONFIGURED',
    };
  }

  if (!config.handleSecret) {
    return {
      enabled: false,
      flowSlug,
      reason: 'Neither RESEARCH_HANDLE_SECRET nor SOHAM_API_KEY is set, so run handles could not be signed.',
      code: 'RESEARCH_NOT_CONFIGURED',
    };
  }

  return { enabled: true, flowSlug, reason: null, code: null };
}

/* ─── The runner, narrowed for testability ───────────────────────────────── */

/** The two Render calls this file needs. Narrowed so a test can fake them. */
export interface FlowRunner {
  startFlow(slug: string, input: unknown[], options?: { idempotencyKey?: string }): Promise<{ id: string; status: string }>;
  cancelFlowRun?(id: string): Promise<void>;
  getFlowRun(id: string): Promise<{
    id: string;
    status: string;
    results?: unknown[];
    error?: string;
    errorDetails?: unknown;
    startedAt?: string;
    completedAt?: string;
    attempts?: unknown[];
  }>;
}

export class ResearchWorkflowError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Record<string, unknown>;

  constructor(code: string, message: string, status: number, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ResearchWorkflowError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/** The real runner, built only when a key exists. */
export function createRenderFlowRunner(apiKey: string): FlowRunner {
  const render = new Render({ token: apiKey });

  return {
    async startFlow(slug, input, options) {
      const run = await render.workflows.startFlow(slug, input as never, options);
      return { id: run.id, status: run.status };
    },
    async getFlowRun(id) {
      return render.workflows.getFlowRun(id);
    },
    async cancelFlowRun(id) {
      await render.workflows.cancelFlowRun(id);
    },
  };
}

/* ─── Translation from Render's vocabulary ───────────────────────────────── */

/**
 * Four states a client can act on.
 *
 * Render's `paused`, `suspended` and `sleeping` all mean the same thing to a
 * caller: the run is alive and will continue. Collapsing them is not dishonesty —
 * `rawStatus` still carries the exact word, and the point of this field is to
 * answer "should I keep polling?".
 */
export type ResearchRunState = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';

export interface ResearchRunStatus {
  runId: string;
  state: ResearchRunState;
  rawStatus: string;
  /** The flow's return value, present only when the run succeeded. */
  report: unknown | null;
  /** Why it failed, in the workflow service's own words. */
  error: string | null;
  startedAt: string | null;
  completedAt: string | null;
  attempts: number;
}

const RUNNING_STATUSES = new Set(['pending', 'running', 'paused', 'suspended', 'sleeping']);

export function mapRunState(rawStatus: string): ResearchRunState {
  const status = String(rawStatus ?? '').toLowerCase();
  if (status === 'succeeded' || status === 'completed') return 'succeeded';
  if (status === 'failed') return 'failed';
  if (status === 'canceled' || status === 'cancelled') return 'canceled';
  if (status === 'pending') return 'queued';
  // Unknown statuses are treated as in-flight rather than failed: guessing "failed"
  // would tell a caller to give up on a run that is still working.
  return RUNNING_STATUSES.has(status) ? 'running' : 'running';
}

/* ─── Handles ────────────────────────────────────────────────────────────── */

/** A run id is passed back to Render, so it is validated before it is used. */
const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{4,80}$/;

export function signRunHandle(runId: string, userId: string, secret: string): string {
  const mac = createHmac('sha256', secret).update(`${userId}:${runId}`).digest('base64url').slice(0, 32);
  return `${runId}.${mac}`;
}

/**
 * The run id inside a handle, or null when the handle is malformed or was not
 * signed for this user.
 *
 * Timing-safe on the signature: a handle is a bearer token for a report, and
 * comparing it with `===` leaks how much of a guess was right.
 */
export function verifyRunHandle(handle: string, userId: string, secret: string): string | null {
  if (typeof handle !== 'string' || !handle.includes('.')) return null;

  const at = handle.lastIndexOf('.');
  const runId = handle.slice(0, at);
  const presented = handle.slice(at + 1);

  if (!RUN_ID_PATTERN.test(runId) || presented.length === 0) return null;

  const expected = createHmac('sha256', secret).update(`${userId}:${runId}`).digest('base64url').slice(0, 32);
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return null;
  return timingSafeEqual(a, b) ? runId : null;
}

/* ─── The client ─────────────────────────────────────────────────────────── */

export interface StartResearchInput {
  question: string;
  depth: 'quick' | 'standard' | 'deep';
  language?: string;
  timeframe?: string;
  /** Required: a handle is always scoped to the account that started the run. */
  userId: string;
  /** Reused across retries of the same HTTP request so a run cannot double-start. */
  idempotencyKey?: string;
}

export interface StartedResearchRun {
  runId: string;
  handle: string;
  flowSlug: string;
  state: ResearchRunState;
  rawStatus: string;
}

export interface ResearchClient {
  capability(): ResearchCapability;
  start(input: StartResearchInput): Promise<StartedResearchRun>;
  status(runId: string): Promise<ResearchRunStatus>;
  /**
   * Stop a run.
   *
   * Present because a `deep` run costs money: a question asked twice by accident,
   * or one that turns out to be about the wrong thing, should be stoppable rather
   * than waited out. Render cancels the run and its in-flight chained tasks.
   */
  cancel(runId: string): Promise<void>;
}

export function createResearchClient(config: ResearchConfig, runner?: FlowRunner): ResearchClient {
  const capability = researchCapability(config);

  const requireRunner = (): FlowRunner => {
    if (!capability.enabled) {
      throw new ResearchWorkflowError(capability.code ?? 'RESEARCH_NOT_CONFIGURED', capability.reason ?? 'Research is not configured.', 501);
    }
    if (runner) return runner;
    return createRenderFlowRunner(config.apiKey as string);
  };

  return {
    capability: () => capability,

    async start(input) {
      const flow = requireRunner();
      const flowSlug = capability.flowSlug;

      const payload: Record<string, unknown> = { question: input.question, depth: input.depth };
      if (input.language) payload.language = input.language;
      if (input.timeframe) payload.timeframe = input.timeframe;

      try {
        const run = await flow.startFlow(flowSlug, [payload], {
          idempotencyKey: (input.idempotencyKey ?? randomUUID()).slice(0, 200),
        });

        logger.info('Research run started', { runId: run.id, flowSlug, depth: input.depth });

        return {
          runId: run.id,
          handle: signRunHandle(run.id, input.userId, config.handleSecret as string),
          flowSlug,
          state: mapRunState(run.status),
          rawStatus: run.status,
        };
      } catch (error) {
        throw translateRenderError(error, flowSlug);
      }
    },

    async status(runId) {
      const flow = requireRunner();
      if (!RUN_ID_PATTERN.test(runId)) {
        throw new ResearchWorkflowError('RESEARCH_RUN_NOT_FOUND', 'That is not a valid research run id.', 404);
      }

      let details;
      try {
        details = await flow.getFlowRun(runId);
      } catch (error) {
        throw translateRenderError(error, capability.flowSlug);
      }

      const state = mapRunState(details.status);
      const results = Array.isArray(details.results) ? details.results : [];

      return {
        runId: details.id,
        state,
        rawStatus: details.status,
        // A flow returns its value as a single-element results array; anything else
        // is a shape this client does not understand and must not invent.
        report: state === 'succeeded' ? (results.length === 1 ? results[0] : results.length === 0 ? null : results) : null,
        error: state === 'failed' || state === 'canceled' ? describeRunFailure(details) : null,
        startedAt: details.startedAt ?? null,
        completedAt: details.completedAt ?? null,
        attempts: Array.isArray(details.attempts) ? details.attempts.length : 1,
      };
    },

    async cancel(runId) {
      const flow = requireRunner();
      if (!RUN_ID_PATTERN.test(runId)) {
        throw new ResearchWorkflowError('RESEARCH_RUN_NOT_FOUND', 'That is not a valid research run id.', 404);
      }
      if (!flow.cancelFlowRun) {
        throw new ResearchWorkflowError('RESEARCH_CANCEL_UNSUPPORTED', 'This deployment cannot cancel runs.', 501);
      }

      try {
        await flow.cancelFlowRun(runId);
        logger.info('Research run canceled', { runId });
      } catch (error) {
        throw translateRenderError(error, capability.flowSlug);
      }
    },
  };
}

/** A failure message a person can act on, from Render's error fields. */
export function describeRunFailure(details: { error?: string; errorDetails?: unknown; status: string }): string {
  const base = details.error?.trim();
  const extra = extractDetailMessage(details.errorDetails);

  if (base && extra && !base.includes(extra)) return `${base} (${extra})`;
  if (base) return base;
  if (extra) return extra;
  return `The run ended as ${details.status} without an error message. Check the workflow's logs on Render for the step that failed.`;
}

function extractDetailMessage(details: unknown): string | null {
  if (!details || typeof details !== 'object') return null;
  const record = details as Record<string, unknown>;
  for (const key of ['message', 'error', 'reason', 'type']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 300);
  }
  return null;
}

/**
 * Turn a Render failure into a code this API can promise.
 *
 * 404 and 403 are the two that will actually happen: the run id is wrong or from
 * another environment, or the API key lacks *Workflows > Read*. Naming them is the
 * difference between "something failed" and "grant the key the Workflows scope".
 */
export function translateRenderError(error: unknown, flowSlug: string): ResearchWorkflowError {
  if (error instanceof ResearchWorkflowError) return error;

  const message = error instanceof Error ? error.message : String(error);
  const status = extractStatus(error);
  const lower = message.toLowerCase();

  if (status === 404 || lower.includes('not found') || lower.includes('404')) {
    return new ResearchWorkflowError(
      'RESEARCH_RUN_NOT_FOUND',
      `Render does not know that run, or ${flowSlug} does not exist on that workflow service.`,
      404,
      { flowSlug },
    );
  }

  if (status === 401 || status === 403 || lower.includes('unauthor') || lower.includes('forbidden')) {
    return new ResearchWorkflowError(
      'RESEARCH_AUTH_FAILED',
      `Render rejected RENDER_API_KEY for ${flowSlug}. The key needs *Workflows > Read* and *Run workflow tasks > Run* on this workspace.`,
      502,
      { flowSlug },
    );
  }

  if (status === 429) {
    return new ResearchWorkflowError(
      'RESEARCH_RATE_LIMITED',
      'Render rate-limited the request to start or read the run (Hobby workspaces allow 50 root runs per minute).',
      429,
      { flowSlug },
    );
  }

  return new ResearchWorkflowError('RESEARCH_UNAVAILABLE', `The workflow service could not be reached: ${message}`, 502, {
    flowSlug,
  });
}

/** Pull an HTTP status out of whatever shape the SDK threw. */
function extractStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;

  const record = error as Record<string, unknown>;
  for (const key of ['status', 'statusCode', 'code']) {
    const value = record[key];
    if (typeof value === 'number' && value >= 100 && value < 600) return value;
  }
  const response = record.response;
  if (response && typeof response === 'object') {
    const status = (response as Record<string, unknown>).status;
    if (typeof status === 'number') return status;
  }
  return null;
}
