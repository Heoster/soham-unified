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
   only place the decision is made, and it is false whenever an owner is known or
   a token was presented that could not be verified. A signed-in user reads the
   authoritative record; a request that *claimed* an identity it could not prove
   gets memory but not conversation.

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

## 6. Debugging

- Reply metadata carries `degradedLayers: ['identity']` when the token could not
  be verified. Memory still applies; conversation history does not.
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
