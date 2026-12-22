# SOHAM research workflow service

A separate **Render Workflows** service that runs the jobs the request/response
backend cannot: deep research, source digests, and side-by-side comparisons. It is
its own Render service with its own repo directory, its own deploy, and its own
failure domain — nothing here runs inside `server/`.

```
 Next.js UI ──► backend (server/) ──► this service ──► flow run ──► tasks
                     │   startFlow()        │                       │
                     └── getFlowRun() ◄─────┘                       │
                                                                    ▼
                                              backend /api/ai/search, /api/ai/read-page, /api/agent/model
```

The backend starts a run and reads its status. The work happens here. The only
things this service talks to are three backend routes, so the search keys, model
routing and SSRF-guarded page reader stay in one place.

## What it runs

| Flow | Does | Typical cost |
| --- | --- | --- |
| `deepResearch` | plan → search (per angle) → read (per page) → extract with verified quotes → cross-check → write a cited report | seconds of active compute |
| `sourceDigest` | one URL → a brief built only from quotes that appear on that page | one page read + one model call |
| `compareOptions` | 2–5 options researched as child workflows, laid side by side | one deep run per option |

| Task | Called by | Why it is a task |
| --- | --- | --- |
| `searchSources` | `deepResearch` | one provider call per angle; retried alone |
| `readSource` | both flows | a slow page should not hold the flow's instance |
| `extractClaims` | both flows | a model call that can fail without losing the pages already read |

## The rule that makes the output worth reading

A claim reaches the report only if **the quote attached to it appears in the page
that is cited**. That is checked in `src/research/evidence.ts`, after the model has
spoken, not asked for in a prompt:

- `admitClaim()` drops any claim whose quote is not in the fetched text.
- Citations are numbered from claim ids at render time, so the model cannot
  introduce a link — it never writes one.
- Claims made by one source are labelled single-source; claims where two sources
  disagree on a number are labelled disputed, not resolved.
- The report's "Where this is weak" section and the count of discarded claims are
  generated from what happened, not from what the model felt.

The test suite asserts this end to end: every citation in a produced report must
be a URL the run actually read, and a fabricated quote must be dropped and counted.

## Cost, honestly

**Render Workflows has no free plan.** There is no equivalent of the 750 free
instance hours that apply to free *web services*. Billing is per active second of
compute:

- **Flex plan** (the default, up to 1 CPU / 4 GB): $0.20 per CPU-hour and $0.05
  per GB-hour, minimum 1 second.
- **Suspended runs are not billed.** A flow waiting on a chained task, a sleep or a
  signal costs nothing while it waits. Research is mostly waiting, which is why this
  shape is cheap: a run that takes two minutes of wall clock typically bills a few
  seconds of compute.
- Step/run state retention (30 days) is billed separately at $0.25 per GB-month, and
  a report of a few hundred kilobytes is a rounding error.

What actually costs money per run is the *model and search calls*, not this
service. The depth budgets in `src/research/types.ts` are the dial: `quick` is 5
model calls, `deep` is at most 14. A retried task re-runs its model call, which is
why `extractClaims` is capped at one retry instead of Render's default three.

If you need this to cost literally zero, the honest answer is: don't deploy it and
use the backend's `/api/ai/search` for shallow answers. The workflow service is
what buys durability, retries and fan-out, and Render charges for it.

## Local development

```bash
cd workflows
npm install
npm run build
npm test                    # 67 assertions, no network, no Render account

# Run the real pipeline in-process against the real backend:
SOHAM_BACKEND_URL=https://soham-backend-dwpp.onrender.com \
SOHAM_API_KEY=… npm run research -- "How does Render Workflows pricing work?" --depth quick

# One page:
npm run research -- --url https://render.com/docs/workflows
```

`npm run research` has no durability and no retries — a transient 502 ends the run.
That is deliberate for development.

To exercise the real durable runner locally, use the Render CLI (≥ 2.42.0):

```bash
render workflows dev -- npm start        # local runner on :8120
RENDER_USE_LOCAL_DEV=true RENDER_LOCAL_DEV_URL=http://localhost:8120 npm start
```

The local runner serves **task runs only** (`startTask`), not flow runs, so trigger
`searchSources` / `readSource` / `extractClaims` directly rather than `deepResearch`.

`npm start` with no `RENDER_SDK_SOCKET_PATH` prints a hint and exits: there is no
HTTP server in this service by design.

## Deploying on Render

A workflow service is created either from the dashboard or from a Blueprint. Both
need the same four things:

- **Root directory:** `workflows`
- **Build command:** `npm ci && npm run build`
- **Start command:** `npm start`
- **Region:** required by Render for workflows (`oregon` matches the backend)

Dashboard: *New → Workflow*, point it at this repository, set the fields above, then
add the environment variables from `env.example`. `RENDER_API_KEY` is **not** needed
here — that key is for whoever triggers runs, i.e. the backend.

Blueprint: `render.yaml` in this directory is the block to copy, with `rootDir:
workflows` for a Blueprint at the repo root. Note that a workflow service has **no
`plan` field**; compute size is set per flow and task in code, and defaults to Flex.

Trigger a run (from anywhere with a `RENDER_API_KEY` that has *Workflows > Read* and
*Run workflow tasks > Run*):

```ts
import { Render } from '@renderinc/sdk';

const render = new Render({ token: process.env.RENDER_API_KEY });
const run = await render.workflows.startFlow('soham-research/deepResearch', [
  { question: 'Did regional emissions fall in 2026?', depth: 'standard' },
], { idempotencyKey: requestId });

const final = await render.workflows.getFlowRun(run.flowRunId);
```

Arguments are positional: one object in, one report out. `idempotencyKey` is honoured
for 24 hours and scoped to the workflow, so a retried trigger cannot double a run.

## Limits worth designing around

- 4 MB for the combined arguments of a run, and 4 MB for any step's return value. The
  depth budgets keep a report far below that.
- 10,000 steps per flow run, 100 attempts per step, 500 definitions per service.
- 2-hour default timeout per attempt, 24 hours maximum (this service sets 30 minutes
  for `deepResearch`).
- **Hobby workspaces: 50 root runs per minute** (Pro: 150/s). Fine for research; not
  a pipeline.
- The workflow service is separate from the API service, so it is not affected by
  the backend's own request limits.

## Security notes

- No public HTTP surface. Runs are started through Render's API with a workspace API
  key, and the results are read the same way.
- The service authenticates to the backend with `SOHAM_API_KEY` plus
  `WORKFLOW_SERVICE_TOKEN`; the backend restricts the service token to a small
  route allowlist so it cannot be used to reach an arbitrary admin route.
- Page fetching stays in `server/tools/page-reader.ts` and `server/tools/url-safety.ts`.
  This service never fetches a URL itself, so there is exactly one SSRF guard.
- A run's arguments come from the backend and are validated again here
  (`normaliseRequest`): length caps, depth enum, language tag shape.

## Layout

```
src/
  index.ts            entry point (no HTTP server)
  definitions.ts      flow/task registration, retry and timeout policy
  backend.ts          the three backend calls, typed errors, timeouts
  errors.ts           ResearchError with a stable code and a retryable flag
  research/
    types.ts          the vocabulary; depth budgets live here
    text.ts           quote matching, number extraction, JSON recovery
    evidence.ts       claim admission, source ranking, corroboration
    prompts.ts        the three prompts
    parse.ts          tolerant parsing of model replies
    phases.ts         the pipeline as plain functions
    flow.ts           durable orchestration + digest + compare
    report.ts         markdown rendering; the only place citations are created
  local.ts            in-process runner for development
  tests/              harness, fakes, 67 assertions
```
