# SOHAM — Unified Monorepo

**SOHAM** — *Self Organising Hyper Adaptive Machine* — is an AI assistant platform consisting of a Node/Express intelligence backend and a Next.js web frontend. This repository unifies both subprojects, previously developed as separate repositories, into a single monorepo with two roots: `server/` (backend) and `ui/` (frontend).

## Live deployments

| Component | Platform | URL |
| :-- | :-- | :-- |
| **UI (frontend)** | Vercel (free tier) | https://soham-ai.vercel.app/ |
| **Server (backend API)** | Render (free tier) | https://soham-backend-dwpp.onrender.com/ |
| **Research workflows** | Render Workflows (paid per active second — see below) | deployed from `workflows/`, triggered by the backend |

Free-tier notes:

- The Render free web service runs a single instance and spins down after idle periods, so the first request after inactivity can hit a cold start while the service wakes.
- The Vercel free deployment serves the Next.js frontend; its server-side API routes proxy to the Render backend using server-side environment variables, so the browser never talks to Render directly or holds backend secrets.
- **Deep research needs a paid Render product.** Render Workflows has no free plan: it bills per active second (Flex plan, $0.20/CPU-hour + $0.05/GB-hour) and a run is not billed while it is suspended between steps. The optional workflow service in `workflows/` is therefore off by default — with no `RENDER_API_KEY` the backend answers `501 RESEARCH_NOT_CONFIGURED` and everything else keeps working.

---

## Repository layout

```
soham-unified/
├── README.md               ← this file
├── workflows/              ← Render Workflows service: deep research jobs (own package)
├── n8n/                    ← self-hosted n8n: scheduled automations, cron wiring
├── server/                 ← SOHAM backend (Express + TypeScript)
│   ├── adapters/           ← provider clients (Google, OpenRouter, Groq, Cloudflare)
│   ├── core/               ← agent orchestrator and planner loop
│   ├── routing/            ← model registry, auto-router, smart fallback, token budget
│   ├── memory/             ← Supabase + Pinecone memory/RAG services
│   ├── routes/             ← chat, AI tools, image, voice, documents, memory, health
│   ├── tools/              ← search, live data, news, YouTube, agent tools
│   ├── middleware/         ← auth, rate limiting, security headers, user identity
│   ├── supabase/           ← SQL migrations (incl. private-memory lockdown)
│   ├── docs/               ← architecture and operations documents
│   ├── scripts/            ← offline test suites and setup checks
│   ├── Dockerfile, render.yaml, docker-compose.yml
│   └── package.json
└── ui/                     ← CodeEx AI frontend (Next.js 14 App Router)
    ├── src/app/            ← pages, API routes, PWA and push artifacts
    ├── src/components/     ← chat, landing, account, ads, settings components
    ├── src/hooks/          ← React hooks (documents, memory, voice, server calls)
    ├── src/lib/            ← server client, chat/files/PDF/vision utils, SEO, tests
    ├── src/ai/             ← Genkit flows and multi-provider adapters (direct routes)
    ├── docs/               ← feature and deployment documentation
    ├── scripts/            ← smoke and feature test scripts
    ├── supabase/           ← frontend-side database migrations
    └── package.json
```

Each subproject keeps its own `package.json`, lockfile, and test suites, so either side can still be built, tested, and reasoned about in isolation. CI runs from the repository root — `.github/workflows/server.yml`, `ui.yml` and `workflows.yml`, each path-filtered to its own subtree — because GitHub Actions only reads `.github/workflows/` at the root. The older per-project copies (`server/.github/workflows/ci.yml`, `ui/.github/workflows/ci.yml`) are kept for a future standalone split and are marked as not executed.

---

## SOHAM Server (`server/`)

A stateless Node.js/Express backend that owns everything intelligent: chat orchestration, multi-provider model routing, tool planning and execution, search, live data, vector memory/RAG, documents, image generation, and voice endpoints. Full details live in `server/README.md`, `server/HOW_TO_RUN.md`, and `server/docs/`.

### The agent loop

A chat request is not a single model prompt. The pipeline is plan → ground → execute → synthesize → complete:

1. **Plan** (`core/soham-agent.ts`): a planner model turns the message into a JSON tool plan, validated with zod against a known capability manifest (max 6 tools, deduplicated, 3.5s cap; garbage or timeout falls back to the legacy regex tool path). A planner-worthiness gate skips model planning entirely for pure greetings/acknowledgements.
2. **Ground** (`core/evidence-policy.ts`): "may this be answered from memory?" is decided in **code**, not by a model — statistics, rankings, classifications/statuses, current office holders, prices and anything time-sensitive get a lookup even when the planner (or a planner failure) produced no tool. Tool choice is model work; the floor under it is not.
3. **Execute** (`tools/agent-tools.ts`): tools run in parallel with per-tool 30s caps and bounded output; any tool failure returns `ok:false` instead of killing the request.
4. **Synthesize**: the existing chat path streams the final answer over grounded tool context plus RAG (documents, memories, profile), live-data context, and authenticated server-side history.
5. **Complete** (`core/answer-completion.ts`): a drawn chart must arrive with its numbers — if the reply omits the table, it is appended verbatim from the tool result.

None of this depends on provider-native function calling: the planner is plain JSON, so models that cannot emit tool calls still get tools, and the evidence policy makes the routing deterministic underneath them.

Available planner tools include `web_search`, `web_read`, `wikipedia`, `news_search`, weather/sports/finance lookups, skill tools (fact-check, dictionary, translate, sentiment, grammar, quiz, recipe, joke, summarize), `play_video`, `image_generate`, and deterministic `chart`. `SOHAM_AGENT_DISABLED=1` bypasses the planner; `SOHAM_EVIDENCE_POLICY_DISABLED=1` bypasses only the evidence policy. Details: `server/docs/SOHAM_AGENT_LOOP.md`.

### Model routing and fallback

- **Adapters** for Google Gemini, OpenRouter, Groq, and Cloudflare Workers AI (`adapters/`).
- **Model registry** (`routing/model-registry.ts`): curated catalog gated by which provider credentials exist.
- **Auto-router** (`routing/auto-router.ts`): intent-aware model preferences generated from the live registry.
- **Smart fallback** (`routing/smart-fallback.ts`): cross-provider fallback chains with circuit breakers, safe pre-stream failover, and **per-model quota isolation** — a 429 on one model's token bucket benches that model, not the whole provider, so sibling models with remaining quota still serve the request (see `docs/FALLBACK_CHAIN_QUOTA.md` in the ui repo's patch record and `routing/token-budget.ts`).
- Free-tier discipline: chat routes prefer free Google Gemini and OpenRouter's `openrouter/free` dynamic router; Groq and Cloudflare chat are explicit opt-ins (`GROQ_FREE_PLAN_ONLY`, `ENABLE_CLOUDFLARE_TEXT_AI`). There is no paid-model fallback.

### Search and live data

Search is a six-step pipeline (query analysis → source selection → parallel fetch with deep extraction → merge/rank → synthesis → citations). Sources are tiered:

- **Primary/keyed:** Tavily, Firecrawl, Brave, SerpApi, Jina, You.com.
- **Domain:** GNews, NewsAPI.org, CricketData (cricket), Alpha Vantage (stocks).
- **Free, always-available fallbacks:** Google News RSS, DuckDuckGo, Wikipedia, Open-Meteo (weather), CoinGecko (crypto).

Live-data behavior is deliberately conservative (`docs/LIVE_DATA_RESILIENCE.md`): follow-up questions resolve against the verified user's recent subject, expired feeds are never served as live, ambiguous lookups ask for clarification instead of guessing, and fallback web results are labelled unverified. Weather uses Open-Meteo's public non-commercial endpoint (7-day forecast, geocoded, no silent default location).

### Memory, documents, and user isolation

- **Vector storage is Pinecone** (`docs/PINECONE_SETUP.md`): private chat memory, document chunks, public knowledge, and cached live results all live in one dense cosine index (recommended 768-dim with `gemini-embedding-001`; a deterministic hash embedding exists as a non-semantic fallback). The earlier Upstash Vector store is no longer used.
- **Supabase Postgres** holds history and registries; **Upstash Redis** (optional) provides distributed rate limiting across instances.
- **Document RAG:** upload → extract (PDF/DOCX/TXT/MD/CSV/JSON/XML/HTML/RTF/YAML, up to 10 MB) → chunk → embed → store; every chat turn retrieves the best passages scoped to the user and injects them as grounded context. Layer failures surface as degraded-layer notices rather than silent loss.
- **Cross-user containment** (`docs/USER_DATA_ISOLATION.md`): the shared `SOHAM_API_KEY` authenticates the application, not a person. Private features additionally require `X-User-Token` — a verified Firebase ID token or Supabase access token; `userId` is derived only from the verified token, conflicting IDs return 403, anonymous chat is stateless, chat history is loaded from server storage scoped to the verified user, and shared/public knowledge stores are quarantined. The `supabase/migrations/202611180001_private_memory_lockdown.sql` migration removes the over-permissive policy and denies browser-role access to private tables.

- **Device memory** (`ui/docs/DEVICE_MEMORY.md`): a person's memory lives in their browser and travels to the backend as bounded, structured data — `memory: [{content, category}]` on the chat request, plus `/api/device/memory/{recall,turn,session}` — instead of a `USER_MEMORY` text trailer that the backend stripped before the prompt (which is why the assistant used to answer "I don't keep anything about you"). The server sanitises, ranks and frames every fact and stores none of it; two sessions never see each other's list, and a `userId` in the body reaches nothing.
- **AdSense in the AI** (`ui/docs/ADSENSE.md`): the CSP now allows what Auto Ads actually fetches (`adservice.google.com`, `*.googlesyndication.com`, `*.doubleclick.net`), and the in-conversation unit (`components/chat/chat-ad-break.tsx`) requests nothing while an answer streams, nothing until the reader scrolls to it, and holds no space when unfilled.
### Security and production hardening (`docs/PRODUCTION.md`)

- Security headers (CSP, HSTS in production, nosniff, DENY framing) on every response.
- Constant-time Bearer comparison (SHA-256 pre-hash + `timingSafeEqual`); production boot fails fast without `SOHAM_API_KEY`; CORS fails closed in production unless `ALLOWED_ORIGINS` is set.
- Per-IP, per-route-tier rate limiting (in-memory, or Upstash Redis sliding window for multi-instance), body-size caps, per-tier timeouts (SSE exempt), zod input validation, output sanitizer.
- Structured JSON logs with request IDs, graceful shutdown with connection drain, gzip/deflate compression.
- Minimal unauthenticated health probes (`/api/health/live`, `/api/health/ready`); the full health report requires the API key. Deep probes are quota-aware.
- Multi-stage non-root Dockerfile with built-in health check, `docker-compose.yml`, and a Render blueprint (`render.yaml`) with CI-gated auto-deploy.

### Main endpoints

| Method | Path | Purpose |
| :-- | :-- | :-- |
| GET | `/api/health`, `/api/health/live`, `/api/health/ready`, `/api/health/services` | Health and inventory reports |
| POST | `/api/chat`, `/api/chat/stream` | Chat with orchestration, memory, and SSE streaming |
| POST | `/api/ai/search` | Tiered web search with synthesis and citations (`sourcesOnly: true` skips synthesis) |
| POST | `/api/ai/read-page` | Readable text of one URL, through the SSRF-guarded reader |
| GET/POST | `/api/research`, `/api/research/:handle` | Deep research runs on the workflow service (signed-in only) |
| POST | `/api/jobs/research-digest` | Scheduler-facing research trigger (`x-cron-secret` + API key, interval-guarded, idempotent) |
| GET | `/api/jobs/research-digest/:runId` | Read a scheduled run back without a signed-in account |
| GET | `/api/automations` | Whether n8n is wired up, and where (never a secret) |
| POST | `/api/automations/:slug/run` | Start an n8n workflow through its production webhook (signed-in only) |
| POST | `/api/ai/play-video` | YouTube play resolver returning embed/watch URLs |
| POST | `/api/ai/solve`, `/summarize`, `/translate`, `/quiz`, `/recipe`, `/joke`, `/dictionary`, `/fact-check`, `/sentiment`, `/grammar`, `/classify` | Skill tools |
| POST | `/api/ai/pdf-analyzer`, `/api/ai/image-solver` | Multimodal PDF/image analysis |
| POST | `/api/documents`, `/api/documents/upload`, DELETE `/api/documents/:id` | Document RAG registry and ingestion |
| POST | `/api/image/generate`, `/api/image/generate-cf` | Image generation (Cloudflare opt-in, Pollinations fallback) |
| POST | `/api/voice/tts`, `/api/voice/transcribe` | Voice endpoints |
| POST | `/api/memory/*` | Memory extraction, knowledge, profile (token-scoped) |
| POST | `/api/push/register`, `/api/push/unregister` | Web-push token registry for frontend notifications |

Everything except the unauthenticated health probes requires `Authorization: Bearer <SOHAM_API_KEY>`; private features additionally require `X-User-Token`.

### Server quick start

```bash
cd server
npm install                 # postinstall compiles TypeScript
cp env.example .env         # then fill in provider keys and SOHAM_API_KEY
npm run dev                 # http://localhost:8080
# production
npm run build && npm start
```

Useful scripts: `npm run typecheck`, plus the offline regression suites `npm run test:agent` (planner/executor, plan completion, grounding rules), `test:grounding` (evidence policy corpus, chart-table completion), `test:youtube` (playback query extraction and resolution), `test:token-fallback`, `test:pinecone`, `test:user-isolation`, `test:live-data`, `test:news-learning`, `test:sanitizer`, `test:cloudflare`, `test:cron` (the scheduled-research trigger), `test:n8n` (the outbound client for automations), and `npm run health`. All of them run in CI (`.github/workflows/server.yml`). Request examples for every endpoint are in `server/HOW_TO_RUN.md`.

---

## Research workflows (`workflows/`)

Deep research is the wrong shape for a request handler: it plans, fans out several searches, reads up to ten pages, cross-checks the claims, and writes a cited report — minutes of wall clock across many third-party calls, where any one of them may fail alone. So it runs as its own **Render Workflows** service, in its own package, with its own deploy and its own failure domain.

The backend starts a run and polls it; the work happens there:

```
POST   /api/research            → start a flow run, return a signed handle
GET    /api/research/:handle    → state: queued | running | succeeded | failed | canceled
DELETE /api/research/:handle    → stop a run that is costing money
GET    /api/research            → is this deployment wired for research, and what would it call
```

**The rule that makes the output worth reading:** a claim reaches the report only if the quote attached to it appears in the page that is cited. That is enforced in code after the model speaks (`workflows/src/research/evidence.ts`), not asked for in a prompt. Citations are numbered from claim ids at render time, so the model never writes a link; claims resting on a single source are labelled as such, and disagreements between sources are marked rather than resolved. `workflows/` asserts this end to end: every citation in a produced report must be a URL the run actually read.

Cost, honestly: **there is no free Render Workflows tier.** Flex bills $0.20/CPU-hour and $0.05/GB-hour for active seconds only, and suspended runs are free, so a run that spends its time waiting on searches and model calls costs a fraction of a cent in compute — the model and search calls are the real cost, which is why the depth budgets cap them (`quick` 5 model calls, `deep` 14). Deployment steps, the local runner and the limits are in `workflows/README.md`.

Without `RENDER_API_KEY` and `RESEARCH_WORKFLOW_SLUG` on the backend, `POST /api/research` answers `501 RESEARCH_NOT_CONFIGURED` naming the missing variable, and `POST /api/ai/search` remains the honest shallow option.

---

## Scheduling automations (`n8n/`)

`n8n/` holds a Dockerised n8n Community instance — a visual workflow editor for the
"when this happens, do that" jobs that would otherwise be one-off scripts: a daily
digest, a webhook that fans out to three APIs, a Slack post when a research run finds
something.

It is deliberately separate from `workflows/`. That service does the research and
owns the durability of a run; n8n only decides *when* to start one and *where the
result goes*, calling the backend over HTTPS like any other client.

**Scheduled research needs no n8n at all.** `POST /api/jobs/research-digest` is a
plain, guarded HTTP trigger for an external scheduler — cron-job.org, a GitHub Action,
a laptop crontab, or n8n if you already run it:

```
POST /api/jobs/research-digest          Authorization: Bearer <SOHAM_API_KEY>
     { "topic": "...", "depth": "standard" }   x-cron-secret: <CRON_SECRET>
→ 202 { runId, state, statusUrl }        → 429 CRON_TOO_FREQUENT (per-topic interval)
```

Two credentials on purpose: the API key is held by every client and must not, by
itself, be enough to start paid runs on a schedule. A topic cannot be started twice
inside `RESEARCH_CRON_MIN_INTERVAL_MINUTES` (default 60), and a retry inside one
window carries the same idempotency key, so a cron that fires twice starts one run.
The in-memory interval guard resets when Render spins the service down — it stops a
misconfigured cron while the service is up, not deterministically across restarts;
the idempotency key is what covers that gap.

**n8n is its own service at its own `/workflow`** — `https://soham-n8n.onrender.com/workflow`,
served by n8n itself (`N8N_PATH=/workflow/`). It is not part of the API server and
nothing is proxied through it: separate host, separate login, separate failure
domain. The backend reaches it over HTTPS when a caller asks it to —
`POST /api/automations/:slug/run` calls n8n's production webhook, `GET
/api/automations` reports the connection without disclosing a secret — using
`N8N_BASE_URL=https://soham-n8n.onrender.com/workflow` (prefix included), plus
`N8N_API_KEY` for the REST API and an optional `N8N_WEBHOOK_SECRET`. Unset
`N8N_BASE_URL` and automations answer `503 N8N_NOT_CONFIGURED`; n8n being down is a
different answer (`502 N8N_UNREACHABLE`).

The honest limits of the free plan are in `n8n/README.md`: two always-on free web
services exceed the 750 instance hours a month, 512 MB is below n8n's comfortable
size, and an ephemeral filesystem means n8n's database must live in Supabase
Postgres.

---

## CodeEx AI UI (`ui/`)

The frontend is a Next.js 14 (App Router) application with React 18, TypeScript, Tailwind CSS, Radix/shadcn components, KaTeX math rendering, and PWA support via `next-pwa`. Full detail lives in `ui/README.md` and `ui/docs/`.

### User-facing features

- **Chat:** streamed responses with model attribution (which model answered, auto-routing badge, selection reasoning), multi-chat sessions with searchable history, markdown with syntax highlighting and LaTeX, image and PDF attachments, camera capture, voice input/output, message export and sharing, and slash commands (`/solve`, `/search`, …).
- **Documents (RAG):** a dedicated `/documents` workspace and sidebar entry where users upload files (10 MB, matching the backend limit), watch per-file state (`Indexing`, `Searchable` with passage count, `Failed` with the backend's reason), and delete files (registry entry and vectors together). A document counts as searchable only when it is ready **and** has chunks — the invariant pinned by `scripts/test-documents.mjs`. Chat answers grounded in the user's documents state when the documents layer degraded instead of guessing.
- **Accounts and memory:** Firebase authentication, account settings, a memory panel over the backend's long-term memory system (extraction, categorization, importance scoring, recall injected into prompts), and per-user chat history continuity. **Anonymous visitors get memory too:** with no verifiable identity the backend extracts and returns candidates without storing anything, and the browser keeps them in IndexedDB under a device-scoped key — on that phone, never in Supabase, never shared (`server/routes/memory/device-extract.ts`, `ui/src/lib/device-memory.ts`).
- **Brand palettes:** ten complete colour systems with their share spreads, held as data in `ui/src/lib/brand-palettes.ts` and asserted in `brand-palettes.test.ts` (no label under 4.5:1, no palette dominated by an accent). `ui/docs/BRAND_PALETTES.md` also measures what the previous blue/violet UI was actually painted with, in percentages.
- **Brand:** the mark is three arcs — orange, lime, sky — and they stay exactly that, in the logo, the handwritten ink and the printed documents. The *interface* around them is the blue-and-violet palette the app was built on: `--primary` is `hsl(220 90% 56%)`, the gradients pair it with `--brand-violet`, charts run blue → magenta → amber → teal → violet, and dark mode lifts each one. The trio is the logo, not the theme.
- **A missing Firebase config is not a crash:** `getFirebaseAuth()` never throws, `firebaseConfigured` says whether accounts exist, `/login` explains it instead of offering a form that cannot work, and the app stays anonymous. `ui/docs/AUTH_UNAVAILABLE.md`.
- **Chat widgets:** answers carry the thing you can use instead of only prose — an IST clock, a startable timer, generated code with a live preview and download, a chart drawn from the reply's table, and (new) **News** cards with publisher and age plus an **Events** agenda of the dates the reply states. Decided in `ui/src/lib/chat-widgets.ts`, catalogued in `ui/docs/CHAT_WIDGETS.md`.
- **Notifications:** web push via Firebase Cloud Messaging — per-device Alerts switch in Settings, a build-time-generated service worker route, a foreground toast/notification split, and a push relay route bridging worker to open tab (`ui/docs/NOTIFICATIONS.md`).
- **Model selection:** desktop dropdown and mobile bottom-sheet selector, or Auto mode which classifies the query (coding, math, conversation, multimodal, general) and routes accordingly.
- **Video, vision, PDF tooling:** embeddable video cards with playback policy, image-equation solving, and PDF analysis wired through the backend's multimodal endpoints.
- **Site platform:** landing pages, 20+ documentation pages, blog/FAQ/terms/privacy, SEO infrastructure (`robots.ts`, `sitemap.ts`, structured data, SEO entity/page registries), AdSense components with consent handling, and PWA installability.

### Frontend ↔ backend integration

The browser only calls same-origin Next.js routes; secrets never reach the client.

- `/api/soham/[...path]` proxy routes forward requests to the Express backend using the server-side `SERVER_URL` and attach the shared `Authorization: Bearer <SOHAM_API_KEY>` header.
- `src/lib/server-client.ts` is the typed client used by components and hooks (`useServer()` gives call/loading/error ergonomics).
- Signed user identity flows to private endpoints as `X-User-Token` (Firebase ID token), which the backend verifies before touching any per-user data.
- Some routes (chat-direct, TTS, image generation) call AI providers directly through Genkit flows without the Express hop.

### UI quick start

```bash
cd ui
npm install
cp .env.local.example .env.local   # set SERVER_URL, Firebase vars, SOHAM_API_KEY
npm run dev                        # http://localhost:3000
npm run build && npm start        # production
```

Verification: `npm run verify` runs typecheck, lint, vitest unit suites, markdown-sanitize tests, documents tests, and the video play-query test; `npm run smoke` exercises the deployed surface. The frontend targets Node 26 (see `.nvmrc`).

Legacy note: `package.json` still carries `server:*` scripts from an older layout where a nested `server/` folder lived inside the ui repo. In this unified repository the backend is the sibling `server/` directory; run backend commands from there directly.

---

## Configuration

Environment templates ship with each subproject — copy, fill, and never commit the filled files:

- Backend: `server/env.example` → `server/.env`
- Frontend: `ui/.env.local.example` → `ui/.env.local`

Key backend groups: AI provider keys (Google, OpenRouter, optional Groq/Cloudflare opt-ins), Pinecone + Supabase + Google embeddings, search/data API keys, `SOHAM_API_KEY`, `ALLOWED_ORIGINS`, `PORT`, optional Upstash Redis, and `USER_AUTH_PROVIDER` (+ `FIREBASE_PROJECT_ID` when firebase). Key frontend groups: `SERVER_URL` (server-side pointer at Render), Firebase web config incl. the VAPID key for push, provider keys for direct Genkit routes, and the same shared `SOHAM_API_KEY`. Provider availability is derived from which credentials are configured — absent keys disable the corresponding routes/features rather than crashing.

Secrets handling: `SUPABASE_SERVICE_ROLE_KEY`, provider keys, and the shared API key belong only in platform environment settings (Render/Vercel) or local env files. The `.gitignore` files in both subprojects and the root exclude `.env*`, build output, dependencies, logs, and local agent artifacts from version control.

## CI/CD and deployment

- **Backend:** GitHub Actions runs `npm ci`, typecheck, production build, and the offline test suites (plus the RLS lockdown migration against a real Postgres service) for any change under `server/**` — `.github/workflows/server.yml`. The Render blueprint sets `autoDeployTrigger: checksPass`, so the linked Render service deploys only after those checks pass on `main`. Health checks use `/api/health/live`.
- **Frontend:** Vercel builds the Next.js app from `main` (`.github/workflows/ui.yml` gates `ui/**` changes: typecheck, lint, vitest, markdown-safety, documents, play-query, production build, and a demo-backend chat e2e); server-side proxy routes use `SERVER_URL` pointing at `https://soham-backend-dwpp.onrender.com`. A Netlify build path also exists (`netlify.toml`, `scripts/netlify-build.js`) if that host is preferred.
- **Local production-like run:** `docker compose` in `server/`, or `npm run dev:full`-style separate processes (frontend on :3000, backend on :8080).

## History

This repository was formed by unifying two previously separate repositories — the SOHAM backend and the CodeEx AI frontend — at their latest `main` commits. The subproject histories remain available from their original remotes; this unified history begins from a single snapshot commit of both trees.
