/**
 * What this service is, in one paragraph.
 *
 * A Render Workflows service. It is not a web server and it serves no HTTP
 * routes of its own: Render gives each run its own instance, and the only things
 * that execute here are the flows and tasks registered in `definitions.ts`.
 *
 * ── Why a separate service instead of another endpoint ─────────────────────
 *
 * The backend answers in under a minute and holds a request open while it does.
 * Research is the opposite shape: fan out six searches, read twelve pages,
 * cross-check claims, write a report — minutes of wall-clock time across many
 * slow third-party calls, where any single failure should be retried on its own
 * without redoing the previous hour of work.
 *
 * Render Workflows is built for exactly that: durable steps (a finished step is
 * replayed from its recorded result, not re-executed), per-task retries with
 * backoff, and fan-out onto separate instances. The backend stays a request/
 * response server; this service does the waiting.
 *
 * ── Why it is not free, and what that actually costs ───────────────────────
 *
 * Render has no free Workflows plan. Billing is per active second on the *Flex*
 * plan — $0.20 per CPU-hour and $0.05 per GB-hour, with up to 1 CPU and 4 GB per
 * run — and a run is **not billed while it is suspended** between steps. A
 * research run that spends two minutes of wall clock on 0.1 CPU therefore costs a
 * fraction of a cent; the real cost of a run is the model and search calls it
 * makes, not the compute.
 *
 * Two consequences worth knowing before changing anything here:
 *
 *  - A workflow service has no `plan` field on Render. Compute size is set per
 *    flow and per task **in code** (`plan` in the options below), and the default
 *    is Flex — which is what this service wants, because every task here is
 *    waiting on a network call, not doing arithmetic.
 *  - Because suspended time is free, the expensive mistake is *repeating* work:
 *    a task retried three times re-runs three model calls. The retry policies in
 *    `definitions.ts` are deliberately tighter than Render's defaults for that
 *    reason.
 */

/** Identity of this workflow service. Used in slugs and run metadata only. */
export const SERVICE_NAME = 'soham-research';
