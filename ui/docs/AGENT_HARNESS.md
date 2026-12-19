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
| Agent profiles, routing, custom agents | `src/lib/agent/agents.ts` |
| Exam data (CBSE 12, JEE/NEET) | `src/lib/agent/curriculum.ts` |
| Time, date, coarse location | `src/lib/agent/ambient.ts` |
| Video resolution, playlists | `src/lib/agent/media.ts` |
| Page reading (client) | `src/lib/agent/web-client.ts` |
| Page reading + IP geolocation (server) | `src/lib/agent-web.ts` |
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
| Page-read endpoint | `src/app/api/agent/fetch/route.ts` |
| Geolocation endpoint | `src/app/api/agent/geo/route.ts` |
| Player | `src/components/agent/media-embed.tsx` |
| Agents shelf | `src/components/agent/agents-panel.tsx` |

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

## Agents

A profile is data, not a prompt rewrite: trigger phrases, a planning brief for the
lead model, a voice for the workers, an optional tool allow-list, and optionally a
curriculum. `routeAgent` is deterministic string matching — no model call, no cost,
and the trace can show *why* a profile was chosen.

- **Fourteen built-ins**: Class 12 Board Coach, Entrance Coach (JEE/NEET), Builder,
  Fixer, Field Researcher, Analyst, Editor, Socratic Tutor, Localizer (Hindi and
  Indian languages), Career Desk, Scheduler, Media Desk, Document Reader, Generalist.
- **Anchors win on their own.** A weak word ("plan") needs corroboration; a
  decisive one ("timetable", "cbse", "traceback") scores like a phrase. Matching is
  always on word boundaries, so "boardsomething" is not "boards".
- **A pin outranks the matcher**, and the console says which agent will run before
  you press Run.
- **Custom agents** are written by the person (name, triggers, voice), stored in
  `soham.agent.agents.v1`, and routed by the same matcher with a small weight bonus
  so a deliberate profile beats a built-in that only matched a generic word.
- **A profile can never widen permissions.** The harness intersects the profile's
  list with the role's list; the profile can only subtract.

### Curriculum data

`curriculum.ts` holds the CBSE Class 12 subject and unit lists (Science, Commerce,
Humanities, core subjects) plus the exam pattern and the study/answer strategy, and
a shorter JEE/NEET section. Two rules:

1. The planner sees only the subjects the goal mentions, plus the pattern and the
   strategy — a whole curriculum would be ~6 KB of irrelevant prose every turn.
2. Nothing is presented as final. `verify` travels with the data and every answer
   must confirm specifics with `web_search`. A study plan built on a stale chapter
   list is worse than no plan, because it looks authoritative.

## Tools beyond the basics

| Tool | What it does | Guard |
| --- | --- | --- |
| `web_search` | Search + numbered sources | backend search |
| `web_read` | Read a URL as text (title, final URL, head/tail preview) | SSRF guard, 9 s, 400 KB, text-only |
| `youtube` | Play one video, or build a playlist across queries | server resolver, valid 11-char ids only |
| `time_now` | Fresh date, time, weekday and zone | local, no network |
| `location` | Approximate city from the request IP | city-level only, never stored |

Every tool degrades: with no capability injected it returns a refusal the model can
read ("page reading is not available in this run"), never an exception.

### SSRF posture for `web_read`

A model-supplied URL is fetched from *our* network position, which is more
privileged than the caller's. `guardUrl` therefore: allows only http/https, refuses
credentials in the URL and any port but 80/443, refuses literal private, loopback,
link-local and CGNAT addresses, resolves names first and refuses if *any* answer is
private, and rejects `.local` / `.internal` / metadata hosts. Responses are capped in
time and bytes and must be text-ish. `readPage` wraps the guard so a refusal is a
value (`{ok:false, error}`), which is what the model reads next.

### Location privacy

Only the server sees the request IP. `/api/agent/geo` resolves a city through two
keyless providers, caches per IP in process memory for 20 minutes, returns no
coordinates, and stores nothing. The prompt says "around", and when the IP is private
or unresolvable it says the location is unknown and tells the model to ask rather
than guess.

### Playlists

A playlist is an artifact (`kind: 'playlist'`), not a list in a message, so it
survives the run and exports as data. Building one is round-robin across the queries
so a themed queue alternates instead of concatenating; duplicate ids are dropped;
the cap is 12. The player never autoplays and every embed carries an "Open on
YouTube" link, because a blocked embed fails silently.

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

`npx vitest run src/lib/agent/` — 207 tests across eleven files, plus 37 for the
server helpers in `src/lib/agent-web.test.ts`, all node-env (no jsdom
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
