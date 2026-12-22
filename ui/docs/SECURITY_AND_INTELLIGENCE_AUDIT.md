# Security and capability audit

**Date:** 2026-12-15 · **Scope:** `ui/` (Next app, proxy, middleware), `server/` (Express API, tools, memory, auth), dependencies, deployment config.

**Method:** code reading, with `file:line` for every claim, plus `npm audit --omit=dev` in both packages. No exploit was run against production — there is no network path from the audit environment to the Render backend, so nothing here is reported as "confirmed exploited". Each item states what the code does, why it matters, what it costs, and what happened to it.

Items marked **Fixed** changed in this branch. Items marked **Decide** are a product/infra call, not a bug to quietly patch.

---

## 1. Findings, ranked by (exploitability × cost)

### 1. Untrusted URLs handed to third-party readers — **Fixed**

*Correction to the first version of this audit:* it said the backend fetched
user-supplied URLs itself. Re-reading the call path, it does not. `web_read`
goes to Jina Reader (`https://r.jina.ai/<url>`) and falls back to Firecrawl, and
both fetch from *their* network. So there was no direct SSRF against this
process — which also means the first assessment overstated what was reachable
from here, and it is worth saying so plainly.

What was still wrong: we were handing arbitrary URLs — private hosts, `file:`,
metadata endpoints — to a paid third party with our key, and injecting whatever
came back into a prompt as trusted page text. That lends the key to an SSRF proxy
and launders intranet content into an answer.

**Fix:** `server/tools/url-safety.ts` validates before anything leaves the process
— http/https only, no credentials in the URL, ports 80/443, literal and
resolved addresses refused in loopback / `10/8` / `172.16/12` / `192.168/16` /
CGNAT / link-local / ULA ranges, `*.internal` and `*.local` refused by name, a
`RESOLUTION_FAILED` refusal when DNS says nothing. Applied in `page-reader`,
`firecrawl` and the YouTube reader; responses are read through a byte cap
(`readTextCapped`) so a hostile "page" cannot be a memory DoS. `fetchPublicUrl()`
exists for the day a direct fetch is added: it re-validates every redirect hop.
`ALLOW_PRIVATE_URL_FETCH`-style opt-in is deliberately not exposed on the reader
path; the option exists for self-hosted callers.

The UI already had the equivalent guard (`ui/src/lib/agent-web.ts`) for
`/api/agent/fetch`, including DNS resolution and a private-range table.

### 2. Anonymous access to every paid route — **Fixed**

It was worse than the first version said. The proxy was only half of it: a scan of
`ui/src/app/api/**` found routes that called models *directly*, with no token and
no limit —

| route | what it allowed |
|---|---|
| `/api/web-search` | model call, `Access-Control-Allow-Origin: *` — usable from any page on the internet |
| `/api/ai/summarize` | model call, unauthenticated |
| `/api/ai/image-solver` | model call, 20 MB body, 120 s budget |
| `/api/ai/pdf-analyzer` | same |
| `/api/generate-image` | service key forwarded, owner taken from the request body |
| `/api/profile?userId=` | **any** user's profile and memories, anonymous, CORS `*` |
| `/api/storage/cleanup` | authorised by a hardcoded default token |
| `/api/admin/refresh-models` | no auth at all |

**Fix, in three layers:**
1. `ui/src/lib/api-auth.ts` verifies identity through the backend's own
   `/api/whoami` (one verifier, cached five minutes by token hash) and every
   expensive route now requires it. `/api/profile` scopes to the verified uid and
   answers 403 `USER_ID_MISMATCH` otherwise; `/api/generate-image` takes the owner
   from the token; the operator endpoints require `ADMIN_TOKEN` /
   `STORAGE_CLEANUP_TOKEN` and are *disabled* when unset.
2. `server/middleware/access-policy.ts` refuses anonymous callers on
   identity-only routes and meters the rest — a daily allowance per IP while
   anonymous, a per-minute allowance per account once signed in. Refusals name
   themselves: `AUTH_REQUIRED`, `ANONYMOUS_QUOTA_EXHAUSTED`, `USER_RATE_LIMITED`.
3. The proxy refuses the same routes before spending the hop.

### 3. Client IP is spoofable, so the limiter has no floor — **Fixed**

`ui/src/lib/rate-limiter.ts` read `cf-connecting-ip` first. Vercel does not write that header, and nothing validates it, so `cf-connecting-ip: <random>` per request produced a fresh bucket every time. The same function took the *first* `x-forwarded-for` entry, which is the one a client prepends.

Now: platform-written headers only (`x-vercel-forwarded-for`, then `x-real-ip`, then the **last** forwarded hop), and `cf-connecting-ip` only when `TRUST_CF_HEADERS=1` says we are actually behind Cloudflare. Covered by `ui/src/lib/client-ip.test.ts` (5 cases, including the exact bypass).

### 4. Proxy buffered the body before any limit applied — **Fixed**

`await request.arrayBuffer()` with no cap meant a client could make the function
hold an arbitrarily large body before the backend's parsers ever saw it. The
proxy now checks `Content-Length` and answers 413 without forwarding, then streams
the body through a counting reader that aborts past the cap (1 MB, 20 MB on the
three file routes) — so the limit is enforced on bytes, not on a header the
caller can understate.

### 5. Rate-limit table drift — **Fixed**

Three numbers described the same route: proxy 30/min, backend 20/min, and "60" in
the backend's own doc comment. `shared/api-limits.json` is now the single written
policy, and `server/scripts/test-limit-parity.ts` +
`ui/src/lib/rate-limit-parity.test.ts` fail CI if either side drifts.

A related bug surfaced while fixing it: the backend keyed limits on `req.ip`,
which behind the proxy is **the proxy** — one bucket for every visitor in the
world, so `20/min` on chat was a global ceiling and everyone would have started
seeing 429 together under load. The proxy now signs the client's address
(HMAC-SHA256 with the service key) and the backend's
`middleware/client-ip.ts` verifies it, falling back to the socket address. An
unsigned `X-Client-IP` cannot buy a fresh bucket.

Still true and documented rather than fixed: without `UPSTASH_REDIS_*` the
counters are per-process, so N instances multiply the allowance by N.

### 6. A secret under a `NEXT_PUBLIC_` name — **Fixed**

`ui/src/lib/env-config.ts` read `NEXT_PUBLIC_ELEVENLABS_API_KEY`. Nothing consumed it, so nothing leaked — but `NEXT_PUBLIC_*` is inlined into the browser bundle at build time, so setting that variable would ship a billable provider key to every visitor, cached on a CDN and unrecallable. Removed. `public-env-secrets.test.ts` now fails the build if any `process.env.NEXT_PUBLIC_*` read is not on a short, documented allow-list of values that are public by design (Firebase web config, Supabase anon key, site URL…).

The same module dereferences `SUPABASE_SERVICE_ROLE_KEY` and `UPSTASH_VECTOR_REST_TOKEN`, and is imported from the client-reachable `ui/src/ai/flows/generate-answer-from-context.ts:299`. Today that is safe only because non-public variables are `undefined` in the browser. One refactor — one `use client`, one accidental re-export — and a service-role key is in the bundle. The allow-list test covers variable *names*; splitting server-only config out of a module reachable from client code is the structural fix and should follow.

### 7. Internal error text returned to clients — **Fixed**

`server/routes/memory/extract.ts:44` and `server/routes/memory/device-extract.ts:106` returned `details: error.message`. That is internal error text (provider URLs, table names, SQL fragments) to any signed-in caller. Both now log the reason and tell the client only that the step was skipped — which is also more honest, since extraction failure is designed not to cost the user their reply.

### 8. Dependency debt — **Fixed (one residual, documented)**

`npm audit --omit=dev`: **`server/` is clean (0 advisories)**. `ui/` reports 44 (1 critical, 11 high, 28 moderate, 4 low), all transitively through four direct dependencies:

| package | now | fix requires |
|---|---|---|
| `next` | 14.2.35 | 16.5.3 (major) |
| `firebase` | ^10.7.1 | 13.5.1 (major) |
| `zod` | ^3.22.4 | 4.6.7 (major) |
| `@ducanh2912/next-pwa` | — | 8.3.0 |

The critical ones were Next's **unauthenticated remote code execution in the image
optimizer** (AVIF, then SVG) — live against any deployment serving `/_next/image`,
including this one. That is what made this the one item not worth scheduling.

**Done:** `next` 15.5.31 (every Next advisory in range cleared — the audit's "fix
requires 16" was where the package range ended, not where the CVEs did), React 19,
`firebase` 13.5.1, `zod` 4.6.7, plus `@radix-ui/react-select` and `lucide-react`
bumped to versions whose peer ranges accept React 19, and a
`serialize-javascript` override (7.1.3) for the workbox build-time chain.
Production advisories: **44 → 29**, critical **1 → 0**, high **11 → 5**.

**Residual, and why it is acceptable:** the five remaining highs are genkit's own
`zod` copy (the advisory needs an attacker-controlled *schema*; every schema here
is written in code), two `@opentelemetry` packages (exporter code paths we do not
expose), Next's bundled `postcss` (build-time; the top-level postcss is 8.5.35),
and `serialize-javascript`'s remaining low/moderate entries behind workbox. None
sits in a runtime path reachable with attacker input. `server/` is clean.

### 9. Weakened CSP — **Partially fixed, deliberately**

`ui/src/middleware.ts` ships `script-src 'self' 'unsafe-inline' 'unsafe-eval'` plus
ad-network hosts. The markdown path itself is properly defended — `rehypeRaw` feeds
`rehypeSanitize` with `chatSanitizeSchema`, which strips
`script`/`style`/`iframe`/`object`/`embed`/`form`/`link`/`meta` — so this is
defence-in-depth erosion, not an open XSS.

**Added:** `frame-ancestors 'self'` (the modern counterpart to the
`X-Frame-Options` already sent), `upgrade-insecure-requests` in production, and a
`base-uri`/`form-action` pair that was already correct and is now documented as
load-bearing.

**Deliberately not done:** the nonce migration. `'unsafe-eval'` is required by one
feature — the code runner executes user JavaScript in a Worker via `new Function`,
and a Worker inherits the document policy — and `'unsafe-inline'` is used by Next's
inline bootstrap and by AdSense's injected loader. Moving to
`'nonce-…' 'strict-dynamic'` is the right destination, but it has to be verified in
a browser against ads, the PWA worker and the Firebase messaging worker. Shipping
it unverified in the same change as everything else would risk a blank page, which
is worse than the directive it would remove. The reasoning is now a comment in
`middleware.ts` next to the line someone would edit.

### 10. Health endpoint disclosed key inventory — **Fixed**

`/api/health*` was deliberately unauthenticated — the exemption matched
`/health*`, so `/api/health/services` (every provider, whether its key is
configured, which are failing) answered anyone. Now only `/health`,
`/health/live` and `/health/ready` are public: an uptime monitor needs those and
they disclose nothing. `/health/services` requires the service key.

### 11. A dead keyless door — **Fixed**

`ui/next.config.js` rewrote `/server-api/:path*` → `${SERVER_URL}/api/:path*`. It could only ever 401 (a rewrite forwards the browser's headers; the browser has no service key), so it was an unused second entrance that invited the wrong fix — moving `SOHAM_API_KEY` into a rewrite. Removed.

---

## 2. What is already right (do not "improve" these)

- **The service key never leaves the server.** One route handler adds it; no `NEXT_PUBLIC_` path to it; `debug/errors` 403s in production.
- **Streaming, not buffering, on the way back.** SSE passes through with `AbortSignal` propagation, `Cache-Control: no-store`, and `redirect: 'manual'`.
- **Identity is verified, then named.** `server/middleware/user-identity.ts` fails closed and returns a code (`PROVIDER_MISMATCH`, `KEY_SET_UNAVAILABLE`) instead of a shrug.
- **Playback honesty is deterministic** in `server/core/playback-answer.ts`, not a prompt — the class of bug that regresses silently when a model changes.
- **Markdown is sanitised by schema**, not by escaping.
- **Grounding has a policy layer**: `server/core/evidence-policy.ts` decides when evidence is required *before* generation, rather than asking the model to police itself.

---

## 3. The capability gap (what actually limits how smart this is)

Security findings protect the machine. These limit it. Each is measured against what the code does today, not against a wish list.

### 3.1 Long sessions forget, silently

`server/core/orchestrator.ts:391-396` clamps the context at `MAX_CONTEXT_CHARS` and appends `[context truncated]`. Past that point the earliest turns — often the constraints ("in Hindi", "I'm on the free tier", "my project id is …") — are gone, and nothing tells the model they existed. Answer quality degrades in exactly the situations users care about most: long, working conversations.

**Fix, in order:** (a) keep a rolling summary of dropped turns, (b) retrieve the dropped span by similarity instead of discarding it, (c) truncate at turn boundaries and pin the first N user constraints permanently. (a) alone removes most of the damage for a day's work.

### 3.2 Recall is lexical where it matters most

`server/memory/client-memory.ts:298` ranks profile facts by lexical overlap — a deliberate, documented choice (≤40 short strings, hot path, no remote embedding call). The consequence is that "what did I say about my thesis?" misses a fact stored as "dissertation deadline". Embeddings already exist in this repo (`server/memory/embeddings.ts`, dimension-pinned, hash fallback); the profile just does not use them.

**Fix:** embed the ≤40 facts once per write, keep the vector alongside, score `0.6·cosine + 0.4·lexical`. Local, cheap, no new service.

### 3.3 Nothing checks the answer against the evidence

`evidence-policy.ts` decides *whether* evidence is required. Nothing, post-generation, checks that the claims in the answer actually appear in the retrieved evidence. So the grounding layer can be satisfied and the answer still drift — the failure mode users report as "it made that up" while every log line says the tools succeeded.

**Fix:** extract numbers, names and dates from the answer, check each against the tool payloads and context (string/numeric match, not another model call), and if any claim is unsupported, append a one-line provenance note or regenerate that sentence. Deterministic, testable, and it makes the honest-failure behaviour from PR #19 systematic instead of per-feature.

### 3.4 Routing is not learning

`server/routing/model-config.ts` routes on capability and token budget. Outcomes are recorded (that is how the ask-#23 thrash was visible at all), but nothing routes on them: a model that keeps failing a given intent keeps being chosen for it.

**Fix:** a rolling `(intent, model) → success/latency/cost` table in the existing store, and route on measured success first, cost second. This is the single highest-leverage change on this list, because it converts every production failure into a routing improvement without a human reading logs.

### 3.5 There is no way to prove it got smarter

There is an intent-detector eval (`server/scripts/eval-intent-detector.ts`) and 13 behavioural suites. There is no answer-quality corpus.

**Fix:** 60 questions with expected properties — must cite, must refuse, must not invent a video id, must answer in the requested language — run in CI, score printed on every PR. Until that exists, every claim about intelligence is a feeling.

### 3.6 The tool menu is static

`server/tools/agent-tools.ts` exposes a fixed registry with hand-written descriptions. Tool choice is the model's guess from prose; there is no measurement of which description produced which successful call.

**Fix, later:** log `(tool, intent, succeeded)` and rewrite descriptions from the data. Cheap version: A/B two phrasings of the three most-used tools.

---

## 4. If the goal is "better than anything built"

Not a bigger model — the model is rented, and everyone rents the same one. The differentiators available here, in the order they pay off:

1. **It knows when it does not know.** Evidence binding (3.3) plus honest failure paths (already started in PR #19) means every answer is either grounded or labelled. Most systems, including expensive ones, are confidently wrong; this is the cheapest way to be visibly better.
2. **It remembers what matters and cites it.** Vector + graph over the user's own documents and past answers, with a citation the user can click back to (3.1, 3.2, and `document-rag.ts` already has the retrieval half).
3. **It improves without being touched.** Outcome telemetry → routing (3.4) → eval score (3.5). A system whose accuracy is a number that goes up is a different category of product from one whose accuracy is a vibe.
4. **It is fast and honest under failure.** Timeouts that name their cause, fallbacks that say they fell back, no "Playing" on a video that does not exist.

Items 1 and 3 are weeks, not quarters, and they are the ones that show up in user-visible quality per hour of work.

---

## 5. Status summary

| # | Finding | Status |
|---|---|---|
| 1 | Untrusted URLs handed to Jina/Firecrawl | **fixed** + tests |
| 2 | Anonymous paid routes (8 edge routes, incl. one IDOR) | **fixed** + tests |
| 3 | Spoofable client IP | **fixed** + tests |
| 4 | Proxy body buffering | **fixed** + tests |
| 5 | Rate-limit drift + one global bucket | **fixed** + parity tests |
| 6 | `NEXT_PUBLIC_` secret pattern | **fixed** + guard test |
| 7 | Error text to clients | **fixed** |
| 8 | Dependencies (1 critical, 11 high) | **fixed** — 0 critical, 5 high, none runtime-reachable |
| 9 | Weak CSP | directives added; nonce migration documented, not shipped |
| 10 | Health disclosed inventory | **fixed** |
| 11 | Dead keyless rewrite | **fixed** |

### What the fixes cost, and what they did not fix

- **A signed-in user is now required** for image generation, voice, document and
  PDF processing, memory, and the private agent surface. Anonymous visitors keep
  chat and the AI tools, up to 60 requests a day per IP, and the refusal says to
  sign in.
- **The counters are per process.** One instance is exact; N instances multiply
  the allowance by N. `UPSTASH_REDIS_*` is the fix and it already exists for the
  rate limiter.
- **The CSP nonce migration** is the one audit item left open on purpose, with the
  reason written next to the line in `middleware.ts`.
