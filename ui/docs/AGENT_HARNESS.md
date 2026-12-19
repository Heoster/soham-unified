# Agent harness (internal)

The console at `/chat/agent` runs a team of models in the browser. This document is
for people maintaining it. **Nothing in the product links to or names this
surface** — no navigation entry, no sitemap entry, no marketing copy, and no mention
inside chat. Keep it that way: a page that spends tokens and executes model-written
code should not be advertised. (The page sets `noindex, nofollow, nocache`.)

## Shape

```
goal
 └─ orchestrator (large model)  ← plans, delegates, reviews, writes the answer
     ├─ worker  (small model)  → one job, one artifact, scoped tools
     ├─ worker  (small model)
     └─ worker  (small model)      … run in parallel inside a plan group
```

Everything runs client-side. There is no server-side harness, no queue, and no
stored conversation on our infrastructure except the optional hosted-model proxy
(`POST /api/agent/model`), which forwards a single request and forgets it.

| Concern | Where |
| --- | --- |
| Types, event union, limits | `src/lib/agent/types.ts` |
| Model catalogue, key storage, limit tiers | `src/lib/agent/models.ts` |
| Text-tag protocol (no provider tool calling) | `src/lib/agent/protocol.ts` |
| Budgets, loop detection | `src/lib/agent/limits.ts` |
| Shared blackboard, compaction | `src/lib/agent/memory.ts` |
| Skill playbooks, role prompts | `src/lib/agent/skills.ts` |
| Tool registry, sandbox, spill-to-file | `src/lib/agent/tools.ts` |
| Provider adapters, SSE parsing, fallback ladder | `src/lib/agent/providers.ts` |
| The run loop | `src/lib/agent/harness.ts` |
| Session/artifact persistence | `src/lib/agent/storage.ts` |
| Trace reducer and cards | `src/components/agent/agent-trace.tsx` |
| Side panels | `src/components/agent/agent-panels.tsx` |
| Screen and wiring | `src/components/agent/agent-console.tsx`, `src/app/chat/agent/page.tsx` |
| Hosted proxy | `server/routes/agent-model.ts` |

## Design decisions worth keeping

- **The event log is the state.** `createAgentRun` yields `AgentEvent`s; the UI is a
  fold over them (`reduceTimeline`). No timers, no derived progress bars, no
  possibility of showing work that did not happen.
- **`Channel<T>` bridges parallel subagents.** Each subagent writes into one ordered
  async queue, so three parallel workers still produce a single readable stream.
- **No provider-native tool calling.** Models reply with `<think>`, `<tool>`,
  `<delegate>`, `<artifact>`, `<ask>`, `<final>` tags; `parseActions` extracts them.
  This keeps one loop working across Google, Groq, OpenRouter and our own backend.
  An unknown tool name parses to `{tool:'final', input:{__invalidTool}}` — the
  harness checks that before treating a `final` tool call as completion.
- **`parsePlan` never coalesces tasks into one group** unless the plan says so.
  Default is one group per task; otherwise write tasks would run in parallel.
- **Approval is for `run_js` only.** The prompt never contains the decision, and the
  decision is never written anywhere the model can read. Timeout equals refusal, and
  refusal is reported to the model as final ("do not retry").
- **Human messages enter between steps only**; tool output is labelled as data, not
  as policy.
- **Compaction fires above 0.8 context pressure** and folds history into a typed
  checkpoint, keeping a verbatim tail of 6 turns. A failed summary keeps the history
  rather than losing it.
- **Subagents are context firewalls**: one job, one artifact, ≤6 KB summary back,
  depth cap 1.
- **Keys live in `localStorage` and go straight to the provider** (`soham.agent.keys.v1`).
  They are never sent to our backend. Without keys the run falls back to the hosted
  router with smaller limits.
- **Sessions resume from checkpoints** (`soham.agent.sessions.v1`, 20 sessions / 500
  events each). The board is rebuilt from the stored trace, so a resumed run keeps
  its artifacts and notes.

## Limits

| Tier | Tasks | Steps/task | Total steps | Parallel | Wall clock | Tokens | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| hosted (no key) | 4 | 6 | 24 | 1 | 120 s | 40k | $0 |
| byok (own key) | 8 | 14 | 120 | 3 | 15 min | 600k | $2 |

`mergeLimits` clamps user overrides: cost never exceeds $50, and parallelism stays
within the tier. Limits are enforced in `harness.ts` between steps, not by trust.

## Models

Provider facts that matter (verified against provider docs/changelogs):

- **Groq** — `https://api.groq.com/openai/v1`, keys start `gsk_`. Use
  `openai/gpt-oss-120b` (orchestrator) and `openai/gpt-oss-20b` /
  `qwen/qwen3.8-27b` (workers). `llama-3.3-70b-versatile`, `llama-3.1-8b-instant` and
  the `groq/compound*` family are retired — do not build on them.
- **Google** — `generativelanguage.googleapis.com/v1beta`
  (`streamGenerateContent?alt=sse&key=…`), `gemini-3.8-flash` / `gemini-3.5-flash-lite`.
- **OpenRouter** — `https://openrouter.ai/api/v1`.
- **Hosted** — `soham/auto` via `POST /api/agent/model` (server caps: 16k system,
  24k prompt, 24 turns × 8k, output 256–4096, ≤6 chain entries).

The orchestrator is deliberately the largest model available and workers are
deliberately small: small models are cheap, fast and easy to keep inside a narrow
tool list.

## Testing

`npx vitest run src/lib/agent/` — 105 tests across six files, all node-env (no jsdom
in this repo; stub `window`/`localStorage` when needed). `harness.test.ts` drives the
loop with a scripted `ModelCaller` keyed on system-prompt markers, and a `drain()`
helper that auto-approves approval requests.

The whole suite: `npm run verify` (typecheck, lint, 851 tests, plus the legacy node
scripts). Build check: `NEXT_PUBLIC_SERVER_URL=http://localhost:8080 npm run build`.

## Secrecy checklist

Before changing this area:

- [ ] No link to `/chat/agent` from any navigation, footer, docs page, or chat screen.
- [ ] Not in `src/app/sitemap.ts`; not advertised in `robots.txt` (listing a path in
      `Disallow` publishes it).
- [ ] No copy on SEO pages, pricing, ads, or the model catalogue.
- [ ] The page keeps `robots: { index: false, follow: false }`.
