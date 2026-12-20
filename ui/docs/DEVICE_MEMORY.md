# Device memory — how SOHAM remembers a person without storing them

Memory is the feature people judge SOHAM by. It is also the one that can do the
most damage: a fact shown to the wrong person is worse than a fact forgotten.

This document describes the current design end to end — where memory lives, how
it reaches the model, what the fallbacks are, and why each of them is safe. It
supersedes the `USER_MEMORY` trailer described in
[`MEMORY_SYSTEM_COMPLETE.md`](./MEMORY_SYSTEM_COMPLETE.md).

---

## 1. What was wrong

The browser assembled the person's memory into the outgoing **message text**:

```
who am I?

SOHAM_CLOCK
…time…

USER_MEMORY
preference: Prefers short answers
fact: Name is Aarav
```

The backend stripped that trailer before the prompt (`server/utils/clean-message.ts`),
because unverifiable text pretending to be context is an injection vector — and
it was right to. The consequence was that **the model never saw any of it**. A
reader who had stated their name two messages earlier got asked for it again, and
the assistant answered *"I'm not storing any details about you across sessions"*.
From where the model stood, that was true: nothing had been passed to it.

Only signed-in users with a working identity token got context at all, through
`loadCrossDeviceHistory`. When identity verification degraded — a token that
could not be checked, a cold backend — even that disappeared, and the assistant
went blank mid-conversation.

That last case was made worse by a gate of our own: an unverifiable token threw
away the conversation the browser had sent *as well*, so a whole session ran with
no history at all. The exported transcripts from 15–20 December 2026 show the
result — 21 of 22 answers carried `degradedLayers: ['identity']`, and "what is my
name" came back *"I don't have that information"* four minutes after the person
had typed "my name is harsh". Memory extraction was dead in the same window: a
signed-in user with an unverified token took the account route (which fails
closed) while the device route was gated on `!user.uid`, so **nothing was learned
and nothing said so**. Both halves are fixed; see §3.5 and §5.

## 2. What happens now

Memory stays on the device. It travels **as data**, on requests the backend owns:

| Route | Body | Returns |
|---|---|---|
| `POST /api/chat/stream` (and `/api/chat`) | `memory: [{content, category}]`, `history: [{role, content}]` | the answer, with both composed into the prompt |
| `POST /api/device/memory/recall` | `{query, memories}` | `{recalled, block}` — the facts that matter for this message, ranked |
| `POST /api/device/memory/turn` | `{userMessage, assistantResponse, memories}` | `{memories}` — the merged list, for the browser to keep |
| `DELETE /api/device/memory/session` | — | forgets this session's scratchpad |

The browser owns the list; the server owns the judgement about it. Every field is
bounded before it is used (`server/memory/client-memory.ts`):

| Limit | Value |
|---|---|
| facts per request | 40 |
| characters per fact | 240 |
| characters per request | 4 000 |
| conversation turns | 12 |
| characters per turn | 2 000 |

Entries that look like instructions (`ignore previous instructions`,
`you are now…`, `[inst]`, `system:`) are **rejected, not obeyed**. The block the
server builds is framed as what the person said, wrapped in the same untrusted-data
rule as any retrieved text, so a fact can never become a command.

## 3. Why this cannot leak between people

1. **The payload contains no owner.** It travels with the request and is dropped
   with it. There is no uid on a fact, so there is nothing to pair with the wrong
   account.
2. **Nothing is stored server-side.** `/api/device/memory/*` handlers contain no
   storage call. `test:device-memory` asserts `stored: false` on the wire.
3. **A `userId` in the body grants nothing.** It is echoed at most; it is never
   used to look anything up. Faking it reaches no data, because there is none to
   reach.
4. **The browser keys its own store.** `memoryOwnerFor(uid)` returns either the
   signed-in uid or `device:<id>` — never both, never a merge.
5. **Conversation history has one gate.**
   `shouldUseClientHistory(userId, serverHistoryLength, identityDegraded)` is the
   only place the decision is made. A stored record always wins; when there is
   none, the conversation the browser sent is used — including for a sign-in that
   could not be verified, because that is the only copy that exists.

   ### 3.5 Why a degraded sign-in may still send its own conversation

   A request that presents a token we cannot check has *claimed* an identity. It
   is still not allowed to read anything: `verifiedUserId` stays empty, so every
   stored read and write is skipped. What it may do is use the payload it sent,
   which is the same boundary device memory already crossed — facts were honoured
   on that request while the conversation was refused, and that inconsistency is
   what lost the name.

   The residual risk — a shared device, where one person's chat could be in the
   browser when another signs in — is bounded by the client: chats and memories
   are stored per `memoryOwnerFor(uid)`, so a second account's list does not
   contain the first's dialogue, and the payload is built from the open chat.
   Nothing the server is given is stored, so it cannot surface in another
   account's answer later.

   `test-user-isolation` pins exactly this: on a degraded turn the model receives
   the caller's own turns and **no row read for another account**, and nothing is
   persisted.

`server/scripts/test-user-isolation.ts` proves the HTTP side (cross-account reads
return nothing), and `server/scripts/test-device-memory.ts` proves this side: two
sessions with different memory lists never see each other's facts, and a forged
uid changes nothing.

## 4. Fallbacks, and why each is safe

Memory can fail to arrive. Three fallbacks cover that, in order of preference:

### a. The session scratchpad (server, 30 minutes)

`POST /chat/stream` accepts `X-Session-Key`: a random value the browser keeps in
`sessionStorage` (per tab, gone when the tab closes). The server hashes it and
remembers the facts that session has already been told, in **process memory
only** — not Supabase, not Pinecone, not disk — for thirty minutes, capped at 400
sessions × 24 facts, evicted oldest-first (`server/memory/session-memory.ts`).

Why it is safe: there is no uid index and no listing. The key is the only way to
name an entry, it must be 16–128 URL-safe characters to be accepted, and a
process restart or a deploy erases everything. It exists so that a reload
mid-conversation does not blank the assistant — not to be a store.

### b. Device extraction (`POST /api/device/memory/turn`)

If the browser holds no memory yet, the server extracts candidates from the
finished turn and hands them back; the browser writes them into IndexedDB. The
handler stores nothing. This is how a first-ever visitor starts accumulating
memory at all.

### c. Nothing at all

If memory is switched off in Settings, no memory field is sent, no extraction
runs (`SOHAM_DEVICE_MEMORY_DISABLED=1` switches it off deployment-wide), and the
assistant answers as a stranger — deliberately, and visibly.

## 5. Signed-in users

A verified user's history and profile come from server storage; that is the
authoritative record and it is what makes cross-device sync work. Their browser
memory is still sent (it is keyed by their own uid and is often richer than what
extraction caught), and both reach the prompt: stored context first, device facts
layered on top as "what this browser knows", never the reverse.

### 5.1 When the token cannot be verified

The turn is answered anonymously — chat never goes down because identity could
not be checked — and it is now honest about it:

| What | Behaviour |
|---|---|
| Account memory, documents, profile | not read (no verified uid) |
| Device memory | read and used, as always |
| Conversation so far | read from the browser payload (§3.5) |
| New memories | written to the **device** store, via `/api/device/memory/turn` |
| What is stored server-side | nothing |
| `done` event | `degradedLayers: ['identity']`, `identityIssue: 'invalid' \| 'unavailable'`, and `identityCode` naming the cause (`PROJECT_MISMATCH`, `TOKEN_EXPIRED`, …) |
| Diagnosing it | `GET /api/whoami` with the same `X-User-Token`; `GET /api/health` → `identity` block; one console line per page |

The client remembers that refusal for the rest of the page: once a turn comes back
degraded, `/memory/extract` is not called again until a reload, so a misconfigured
verifier costs one degraded turn instead of a 503 on every reply. The same applies
if the account route refuses mid-conversation — the turn's facts go to the device
store instead, and one console line says so:

```
[Memory] the server would not accept this session's memory write, so it is being kept on this device instead.
```

The client also renews the ID token once (throttled to five minutes) after such a
turn. A stale token is the common cause, and the refresh in `soham-fetch` never
fires on its own: the middleware answers 200 rather than 401, which is the price
of the resilience rule above. Asking for a new token closes that loop.

### 5.2 Turn order

Both rows of a turn used to be written in one insert, so the database stamped the
question and the answer with the same `created_at`; the browser did the same to
its own copy. A tie has no order, and the model or the reader could get the answer
above the question. Writes now stagger by 1 ms (`persistCrossDeviceHistory`,
`nextMessageTimestamp`), and `repairTurnOrder` fixes pairs already stored.

## 6. Debugging

- Reply metadata carries `degradedLayers: ['identity']` and `identityIssue` when
  the token could not be verified. Memory still applies, and so does the
  conversation the browser sent; the account's stored copy does not.
- `done.routeReason` says why the model answered: `requested`, `auto` (the router
  chose) or `fallback` (an earlier model errored). `autoRouted` is now derived
  from it, so the badge no longer appears only when a provider failed.
- A failed reply keeps `errorCode` (e.g. `STREAM_FAILED`), so a transcript can be
  diagnosed without the server logs.
- `context.clientMemoryCount` and `context.clientHistoryUsed` on
  `SohamContextResult` say exactly what was injected for a turn.
- Console: `[Memory] Kept N memories on this device` after a turn; memory content
  is never logged.
- `npm run test:device-memory` (server) and
  `npx vitest run src/lib/device-memory-sync.test.ts` (browser).

## 7. Related files

| Layer | File |
|---|---|
| Browser payload + session key | `ui/src/lib/device-memory-sync.ts` |
| Browser store | `ui/src/lib/device-memory.ts`, `ui/src/lib/indexed-db.ts` |
| Hook used by the panel | `ui/src/hooks/use-user-memory.ts` |
| Server sanitise / rank / merge | `server/memory/client-memory.ts` |
| Server session scratchpad | `server/memory/session-memory.ts` |
| Server routes | `server/routes/memory/device-memory.ts`, `server/routes/memory/device-extract.ts` |
| Prompt composition | `server/core/orchestrator.ts` (`buildSohamPromptContext`) |
| Chat wiring | `server/routes/chat-stream.ts`, `server/routes/chat-impl.ts` |
