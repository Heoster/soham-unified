# Security and capability audit

**Date:** 2026-12-15 · **Scope:** `ui/` (Next app, proxy, middleware), `server/` (Express API, tools, memory, auth), dependencies, deployment config.

**Method:** code reading, with `file:line` for every claim, plus `npm audit --omit=dev` in both packages. No exploit was run against production — there is no network path from the audit environment to the Render backend, so nothing here is reported as "confirmed exploited". Each item states what the code does, why it matters, what it costs, and what happened to it.

Items marked **Fixed** changed in this branch. Items marked **Decide** are a product/infra call, not a bug to quietly patch.

---

## 1. Findings, ranked by (exploitability × cost)

### 1. SSRF through URL-reading tools — *Decide (needs allow-list design)*

`server/tools/agent-tools.ts:252` calls `await fetch(url)` on a URL that arrives from the model and from chat history (`:240`, `:649`). `server/tools/page-reader.ts:53` only checks that the string starts with `http://` or `https://`. There is no DNS resolution, no private-range check, and no `redirect` policy, so:

- `http://169.254.169.254/latest/meta-data/iam/security-credentials/` on a cloud host returns instance credentials;
- `http://localhost:8080/api/health` reaches the backend from inside its own network namespace;
- an attacker-controlled public URL can 302 to either of the above, because redirects are followed by default.

**Cost:** total. On any host with a metadata service this is credential theft; on Render it is at minimum an authenticated-looking probe of the backend's own surface.

**Fix:** one shared `assertPublicUrl()` — resolve the host, reject loopback / `10/8` / `172.16/12` / `192.168/16` / `169.254/16` / `::1` / `fc00::/7` / `*.internal` / bare IPs in those ranges, then `fetch(..., { redirect: 'manual' })` and re-validate on every hop (max 3). Also cap response size and decompressed bytes. Not done in this PR because the allow-list belongs with the tool contract (some tools legitimately read intranet hosts in self-hosted installs) — it needs a decision, not a patch.

### 2. Anonymous access to every paid route — *Decide (product decision)*

`ui/src/app/api/soham/[...path]/route.ts` attaches `SOHAM_API_KEY` to every proxied request and never requires `X-User-Token`. The backend gate (`server/server.ts ~208`) is that single shared bearer for all of `/api`. So an unauthenticated visitor gets chat, image generation and TTS at the project's expense, bounded only by the IP limiter — which item 4 shows is trivially rotated.

**Cost:** the provider bill. Unbounded in principle, per-IP-limited in practice.

**Fix:** two tiers. Keep `/api/chat/stream` reachable anonymously but with a hard per-IP daily cap and no tools; require a verified user token for image, voice, and anything that writes. Per-user quotas then become real, because the identity is verified rather than asserted (`server/middleware/user-identity.ts` already knows how).

### 3. Client IP is spoofable, so the limiter has no floor — **Fixed**

`ui/src/lib/rate-limiter.ts` read `cf-connecting-ip` first. Vercel does not write that header, and nothing validates it, so `cf-connecting-ip: <random>` per request produced a fresh bucket every time. The same function took the *first* `x-forwarded-for` entry, which is the one a client prepends.

Now: platform-written headers only (`x-vercel-forwarded-for`, then `x-real-ip`, then the **last** forwarded hop), and `cf-connecting-ip` only when `TRUST_CF_HEADERS=1` says we are actually behind Cloudflare. Covered by `ui/src/lib/client-ip.test.ts` (5 cases, including the exact bypass).

### 4. Proxy buffers the body before any limit applies — *Decide*

`route.ts` does `await request.arrayBuffer()` with no size cap, so a client can make the Next runtime hold arbitrarily large bodies in memory before the backend's 1 mb / 20 mb parsers ever see them. Streaming the body straight through, with a `Content-Length` precheck and a per-route cap, removes the amplification.

### 5. Rate-limit table drift — *Decide (small)*

Three numbers describe the same route: proxy `chat 30/min`, backend `/chat 20/min`, and the backend module doc still says 60 (`server/middleware/rate-limit.ts`). With no `UPSTASH_REDIS_*` configured the counter is per-process, so on a multi-instance deploy every limit multiplies by instance count and resets on restart. One table, imported by both sides, with the Redis requirement stated in the error message when it is absent.

### 6. A secret under a `NEXT_PUBLIC_` name — **Fixed**

`ui/src/lib/env-config.ts` read `NEXT_PUBLIC_ELEVENLABS_API_KEY`. Nothing consumed it, so nothing leaked — but `NEXT_PUBLIC_*` is inlined into the browser bundle at build time, so setting that variable would ship a billable provider key to every visitor, cached on a CDN and unrecallable. Removed. `public-env-secrets.test.ts` now fails the build if any `process.env.NEXT_PUBLIC_*` read is not on a short, documented allow-list of values that are public by design (Firebase web config, Supabase anon key, site URL…).

The same module dereferences `SUPABASE_SERVICE_ROLE_KEY` and `UPSTASH_VECTOR_REST_TOKEN`, and is imported from the client-reachable `ui/src/ai/flows/generate-answer-from-context.ts:299`. Today that is safe only because non-public variables are `undefined` in the browser. One refactor — one `use client`, one accidental re-export — and a service-role key is in the bundle. The allow-list test covers variable *names*; splitting server-only config out of a module reachable from client code is the structural fix and should follow.

### 7. Internal error text returned to clients — **Fixed**

`server/routes/memory/extract.ts:44` and `server/routes/memory/device-extract.ts:106` returned `details: error.message`. That is internal error text (provider URLs, table names, SQL fragments) to any signed-in caller. Both now log the reason and tell the client only that the step was skipped — which is also more honest, since extraction failure is designed not to cost the user their reply.

### 8. Dependency debt — *Decide (scheduled upgrade)*

`npm audit --omit=dev`: **`server/` is clean (0 advisories)**. `ui/` reports 44 (1 critical, 11 high, 28 moderate, 4 low), all transitively through four direct dependencies:

| package | now | fix requires |
|---|---|---|
| `next` | 14.2.35 | 16.5.3 (major) |
| `firebase` | ^10.7.1 | 13.5.1 (major) |
| `zod` | ^3.22.4 | 4.6.7 (major) |
| `@ducanh2912/next-pwa` | — | 8.3.0 |

The `undici` advisories matter more than their label: unbounded decompression on outbound `fetch` is a memory DoS reachable through item 1. Node's built-in `fetch` is not affected by the npm `undici` entry, but any explicit `undici`/`@grpc` use is.

Nothing here is urgent enough to rush a framework major mid-flight; it is urgent enough to schedule with a date.

### 9. Weakened CSP — *Decide*

`ui/src/middleware.ts` ships `script-src 'self' 'unsafe-inline' 'unsafe-eval'` plus ad-network hosts. The markdown path itself is properly defended — `rehypeRaw` feeds `rehypeSanitize` with `chatSanitizeSchema` (`ui/src/lib/markdown-sanitize.ts:125`), which strips `script`/`style`/`iframe`/`object`/`embed`/`form`/`link`/`meta` and keeps `clobber`. So this is defence-in-depth erosion, not an open XSS. A nonce-based `script-src` would restore the second line of defence.

### 10. Health endpoint discloses key inventory — *Decide (low)*

`/api/health*` is deliberately unauthenticated (`server/server.ts` exempts it) and reports per-provider probe status. Useful for the dashboard, also a free map of which keys exist and which are failing. Split into a cheap public liveness response and a detailed one behind the bearer.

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
| 1 | SSRF in URL tools | open — needs allow-list decision |
| 2 | Anonymous paid routes | open — product decision |
| 3 | Spoofable client IP | **fixed** + tests |
| 4 | Proxy body buffering | open — small |
| 5 | Rate-limit drift | open — small |
| 6 | `NEXT_PUBLIC_` secret pattern | **fixed** + guard test |
| 7 | Error text to clients | **fixed** |
| 8 | Dependency debt (ui) | open — scheduled; server clean |
| 9 | Weak CSP | open — nonce migration |
| 10 | Health discloses inventory | open — low |
| 11 | Dead keyless rewrite | **fixed** |
