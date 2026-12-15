# Fallback chain: per-model quota isolation

Fixes the production failure where one throttled model took the whole chain
down. The code lives in `Heoster/SOHAM-backend`; this document records the
diagnosis and ships the patch, because the change could not be pushed there
from this session (see *Applying*).

## The failure

```
[Stream] Attempting Gemini 3.6 Flash (gemini-3.6-flash)...
[Stream] Failed with Gemini 3.6 Flash (google/gemini-3.6-flash):
         provider stalled before the first token (20s)
{"level":"error","msg":"[Stream] Fatal error","error":"Request timeout -
 exceeded maximum processing time — attempted groq/openai/gpt-oss-20b:
 API error: 429 - Rate limit reached for model `openai/gpt-oss-20b`
 ... tokens per minute (TPM): Limit 8000, Used 3223, Requested 5591"}
```

Two models attempted, both failed, request dead — while two other Groq models
sat idle with headroom.

## Cause 1 — a 429 benched the whole provider

`recordProviderFailure()` in `routing/smart-fallback.ts`:

```ts
} else if (error.code === 'RATE_LIMIT' || error.code === 'NETWORK_ERROR') {
  providerCooldowns.set(provider, Date.now() + PROVIDER_COOLDOWN_MS);  // whole provider
}
```

A Groq 429 is scoped to **one model's token bucket**:

```
Rate limit reached for model `openai/gpt-oss-20b` in organization `org_x`
service tier `on_demand` on tokens per minute (TPM): Limit 8000, Used 3223,
Requested 5591.
```

`qwen/qwen3.8-27b` and `openai/gpt-oss-120b` have their own buckets. But the
provider-level cooldown made `isProviderCoolingDown('groq')` true for 30s, so
every Groq model was skipped. Both Google models then stalled, and the chain
had nothing left.

**The log proves it.** Reproduced locally with stubbed adapters:

```
[Stream] Attempting GPT-OSS 20B (Groq)...  429
[Fallback] Skipping groq — provider unavailable or cooling down   ← qwen
[Fallback] Skipping groq — provider unavailable or cooling down   ← 120b
[Stream] Attempting Gemini 3.5 Flash-Lite...
```

### Fix

Classify a failure by its **scope**:

| Code | Scope | Reason |
|---|---|---|
| `RATE_LIMIT` | model only | each model has its own token bucket |
| `AUTH_ERROR` | provider | one bad key breaks every model |
| `NETWORK_ERROR` | provider | the path or the service is failing |
| stall / empty stream | provider | accepted the request, then hung |

## Cause 2 — the 120B model was classified as the cheapest

`costTier()` in `routing/token-budget.ts`:

```ts
if (mid.includes('20b'))  return 0;   // "cheapest"
```

`"openai/gpt-oss-120b".includes('20b')` is **true**. The 120B model scored
tier 0 and the cost-ordered chain sent routine traffic to the most expensive
model in the catalogue **first** — the exact opposite of the function's purpose.

| Model | Before | After |
|---|---|---|
| `openai/gpt-oss-20b` | 0 | 0 |
| `openai/gpt-oss-120b` | **0** | 2 |
| `qwen/qwen3.8-27b` | 1 | 1 |

### Fix

Match on a numeric boundary: `/(\d+)b\b/` → ≤20 : 0, ≤27 : 1, ≤120 : 2.

```
before  gpt-oss-20b (0) → gpt-oss-120b (0) → qwen-27b (1)
after   gpt-oss-20b (0) → qwen-27b   (1) → gpt-oss-120b (2)
```

## Adding qwen to the chain

Qwen was already in the chain (`groq-qwen3.8-27b` sits in every
`routing/auto-router.ts` policy). It never ran **because of cause 1** — not
because it was missing. Nothing needed adding; the model needed to stop being
skipped.

## `routing/quota-ledger.ts` (new)

Learns each model's real limits from the provider instead of guessing:

- parses `Limit` / `Used` / `Requested` / `try again in 6.105s` out of a 429
- cools a model down for the provider's own retry-after, not a flat 30s
- adopts the provider's `Used` figure as a **floor**, never adds it again —
  treating it as additive double-counted every 429 and made a model look
  exhausted while it still had room (`used=7223` for a 4000-token spend)
- `headroomScore()` feeds a bounded (≤0.15) tie-break in chain ordering, so a
  model with spare quota floats above one the provider just throttled, without
  ever outranking a cheaper model that has room

All models here are free-tier, so "cost" is **quota**, not dollars. Spreading
load across models that still have headroom is what keeps the free tiers alive.
Cloudflare stays last: Workers AI shares billable account quota.

## Applying

The session's GitHub connection is read-only for `SOHAM-backend`
(`Resource not accessible by integration`), so the patch ships as a file:

```bash
git clone https://github.com/Heoster/SOHAM-backend
cd SOHAM-backend
git apply docs/patches/per-model-quota-fallback.patch   # path adjusted per location
npm install
npm run test:cost       # 25 assertions
npm run test:fallback    #  6 assertions
npx tsc --noEmit
```

Verified against a fresh clone of `main`: the patch applies cleanly, both
suites pass, `tsc --noEmit` exits 0.

Commit: `243e422` on `fix/per-model-quota-fallback`.

## Tests

| Suite | Assertions | Covers |
|---|---|---|
| `npm run test:cost` | 25 | the 120b/20b bug, 429 parsing, per-model isolation, headroom maths, ordering |
| `npm run test:fallback` | 6 | the reported failure end to end, plus a real auth failure still benching the provider |

Both stub the adapters, so they open no sockets. Existing suites still pass:
`test:auto-router`, `test:intent` (19/20), `test:sanitizer`.

## Known limit

The ledger is in-process. On N replicas each learns independently. That is fine
for narrowing a choice — the provider stays the authority and a wrong guess
costs one failed attempt — but it is **not** a distributed rate limiter, and the
code comments say so rather than implying otherwise.

## Related, not fixed

These are visible in the same code path and worth a follow-up:

- `MAX_TOTAL_TIME` is 55s in `streamWithSmartFallback`, while the first-token
  watchdog alone allows 20s per model. Three stalling providers exceed the
  budget before a healthy fourth can be tried. A per-attempt deadline derived
  from the remaining budget would fix it properly.
- The client-facing error for this case is "SOHAM took too long to answer this
  one — the model providers were too slow", which is true but does not tell the
  user that retrying will probably work, because the cooldown is only seconds.
