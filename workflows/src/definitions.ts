/**
 * What this service offers, and how Render should run each piece.
 *
 * ── Registration must be synchronous ───────────────────────────────────────
 *
 * The SDK starts its task server once every synchronously-defined task is
 * registered. A definition created inside an `async` callback or a `.then()` is
 * registered too late and is never served — the run simply never starts and the
 * dashboard shows a task that "does not exist". Everything below is therefore
 * module top-level.
 *
 * ── Retry policy, chosen per task ──────────────────────────────────────────
 *
 * Tasks are retried by Render; flows are not (a flow recovers by replaying its
 * recorded steps instead). Render's default is three retries, which is right for a
 * cheap function and wrong for one that spends money or loads someone's server:
 *
 *   searchSources  2 retries, 1.5s doubling   — providers rate-limit
 *   readSource     2 retries, 2s doubling     — sites time out under load
 *   extractClaims  1 retry,  3s               — a model call, and a retry re-runs
 *                                               the model, so exactly once
 *
 * A `deep` run makes at most ~16 of these, so the worst case is a few minutes of
 * retries, not an hour.
 *
 * ── Compute plan ───────────────────────────────────────────────────────────
 *
 * No `plan` is set below, which means every run uses Render's default *Flex* plan
 * (up to 1 CPU, 4 GB). That is the correct size for this service: nothing here is
 * CPU-bound, and Flex is billed only for the seconds a run is actually active.
 * `starter` and `standard` are legacy aliases for `flex`; `2c-4g` and above exist
 * for compute-heavy work this service does not do.
 */

import { flow, task } from '@renderinc/sdk/workflows';
import type { FlowContext, TaskContext } from '@renderinc/sdk/workflows';
import { SERVICE_NAME } from './config';
import { backendConfigFromEnv, createDeps } from './backend';
import type { ResearchDeps } from './research/types';
import {
  runCompare,
  runDeepResearch,
  runSourceDigest,
  type CompareInput,
  type CompareResult,
  type DigestInput,
  type DigestResult,
  type DurableContext,
  type ExtractTaskInput,
  type ReadTaskInput,
  type ResearchTasks,
  type SearchTaskInput,
} from './research/flow';
import { extractPhase, readPhase, searchPhase, type ExtractResult, type ReadResult, type SearchResult } from './research/phases';
import type { ResearchReport } from './research/types';

/* ─── Dependencies, built lazily ─────────────────────────────────────────── */

let cached: ResearchDeps | null = null;

/**
 * Build the dependency bundle on first use, not at import.
 *
 * A missing or malformed configuration should fail a *run* with a message that
 * names the variable, not crash the service on boot into a restart loop where the
 * only clue is a log line repeated every thirty seconds.
 */
function deps(): ResearchDeps {
  const existing = cached;
  if (existing) return existing;

  const built = createDeps(backendConfigFromEnv());
  cached = built;
  return built;
}

/**
 * `FlowContext` satisfies the two calls the orchestration needs; narrowing it to
 * those two in `research/flow.ts` is what makes the flow testable without Render.
 */
function durable(ctx: FlowContext): DurableContext {
  return ctx as unknown as DurableContext;
}

/* ─── Tasks ──────────────────────────────────────────────────────────────── */

export const searchSourcesTask = task<[SearchTaskInput], SearchResult>(
  {
    name: 'searchSources',
    timeoutSeconds: 120,
    retry: { maxRetries: 2, waitDurationMs: 1_500, backoffScaling: 2 },
  },
  async (_ctx: TaskContext, input: SearchTaskInput) => searchPhase(input, deps()),
);

export const readSourceTask = task<[ReadTaskInput], ReadResult>(
  {
    name: 'readSource',
    timeoutSeconds: 120,
    retry: { maxRetries: 2, waitDurationMs: 2_000, backoffScaling: 2 },
  },
  async (_ctx: TaskContext, input: ReadTaskInput) => readPhase(input, deps()),
);

export const extractClaimsTask = task<[ExtractTaskInput], ExtractResult>(
  {
    name: 'extractClaims',
    timeoutSeconds: 180,
    retry: { maxRetries: 1, waitDurationMs: 3_000, backoffScaling: 2 },
  },
  async (_ctx: TaskContext, input: ExtractTaskInput) => extractPhase(input, deps()),
);

const tasks: ResearchTasks = {
  search: searchSourcesTask,
  read: readSourceTask,
  extract: extractClaimsTask,
};

/* ─── Flows ──────────────────────────────────────────────────────────────── */

/**
 * Deep research. The headline flow: plan, search, read, verify, write.
 *
 * 30-minute timeout: a deep run reads ten pages and makes a dozen model calls, and
 * the slowest honest case observed is a few minutes. Anything past half an hour is
 * a hung dependency, and failing is better than billing for a stall.
 */
export const deepResearchFlow = flow<[unknown], ResearchReport>(
  { name: 'deepResearch', timeoutSeconds: 1_800 },
  async (ctx, input) => runDeepResearch(durable(ctx), tasks, deps(), input),
);

/** One page, one brief. Cheap enough to call from a chat turn. */
export const sourceDigestFlow = flow<[DigestInput], DigestResult>(
  { name: 'sourceDigest', timeoutSeconds: 600 },
  async (ctx, input) => runSourceDigest(durable(ctx), { read: readSourceTask, extract: extractClaimsTask }, deps(), input),
);

/** Several options researched side by side. */
export const compareOptionsFlow = flow<[CompareInput], CompareResult>(
  { name: 'compareOptions', timeoutSeconds: 2_400 },
  async (ctx, input) => runCompare(durable(ctx), deepResearchFlow, deps(), input),
);

/* ─── What is registered, for the boot log and for the backend's discovery ── */

export const REGISTERED = {
  service: SERVICE_NAME,
  flows: ['deepResearch', 'sourceDigest', 'compareOptions'],
  tasks: ['searchSources', 'readSource', 'extractClaims'],
} as const;
