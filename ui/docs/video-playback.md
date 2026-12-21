# Video playback — what the SOHAM backend needs to send

The frontend now plays videos inside the chat. Everything is done; the backend
has to emit one event and expose one endpoint. The UI is on **Vercel**, the
backend on **Render**, and they talk through the Next.js proxy routes, so the
backend never calls the browser directly.

Frontend files that consume this:

| Frontend | Backend | Purpose |
| --- | --- | --- |
| `src/app/api/chat-stream/route.ts` (proxy) | `POST /api/chat/stream` | SSE stream, must carry `play` |
| `src/app/api/ai/play-video/route.ts` (new proxy) | `POST /api/ai/play-video` (new) | retry / history re-search |
| `src/lib/chat-video.ts` | — | parses both payloads |
| `src/components/chat/widgets/video-card.tsx` | — | the player card |

---

## 1. The `play` SSE event (required)

On `POST /api/chat/stream`, the moment the video search finishes — **before**
the model starts (or finishes) writing — send one event:

```jsonc
data: {"type":"play","ok":true,"query":"kesariya",
       "video":{"videoId":"Sv2Q0IkTs2Y","title":"Kesariya","channel":"Sony Music India","duration":"4:28"},
       "candidates":[ { ...video }, { ...video }, { ...video }, { ...video }, { ...video } ] }
```

- `type` must be `"play"`; the frontend already listens for it.
- `ok` — `true` when a playable video was found, `false` when not.
- `query` — the search text the user asked for (shown on the loading/failure card).
- `video` — the pick. Only `videoId` is strictly required; `title`, `channel`
  (`channelTitle` and `author` also work), `thumbnailUrl`, `duration` and
  `viewCount` are shown when present.
- `candidates` — up to 5, **best first**, the pick included at index 0. The UI's
  "Not this one? Next" and the thumbnail strip use this with zero extra
  requests, so sending the full list is the single biggest quality win here.
- Failure:

```jsonc
data: {"type":"play","ok":false,"query":"kesariya","candidates":[],
       "message":"No playable video found for that search."}
```

Request `embedUrl` / `watchUrl` are optional — the frontend builds
`https://www.youtube-nocookie.com/embed/<videoId>?autoplay=1&playsinline=1&rel=0`
and `https://www.youtube.com/watch?v=<videoId>` itself, which keeps the
attribution and the watch link intact. If you do send `watchUrl`, it is used
for the "Open on YouTube" button.

Timing matters: emit `play` as soon as the search resolves, not at the end of
the stream. The card mounts on the event — that is what makes a 3–15 s Jina
fetch feel fast instead of dead.

## 1b. What the chat is allowed to say when playback fails

A `play` event with `ok: false` is a fact, and the prose around it used to be
left to a model told "never write *Playing …*, never invent a title". An
exported conversation shows two models ignoring that in a row, after the wiki
lookup failed:

```
**Playing your favorite song**
🎵 **Title:** *Sapphire*
🎤 **Artist:** (the song you identified as your favorite)
[Play "Sapphire" on YouTube](https://www.youtube.com/watch?v=YOUR_VIDEO_ID)
```

A title nobody gave, a playback that never happened, and a literal placeholder
shipped as a link. Since a firm instruction is not enforcement, the failure path
no longer reaches a model at all:

- `server/core/playback-answer.ts` builds the answer for a failed play (and for
  the "which song?" case), and `enforcePlaybackHonesty()` audits any answer that
  did come from one. It is pure and covered by
  `npm run test:playback` in CI.
- `chat-stream.ts` answers a failed single-tool play deterministically — same
  wording the honest turns produced on their own, no model, no latency, no way
  to fabricate.
- A query that is a *reference* rather than a title ("my fav song", "meri
  favourite song", "that song you mentioned") is not searched at all: there is
  nothing to search for, so the reply asks for the name. `isUntitledReference()`
  keeps "coldplay", "lofi", "kesariya" and full URLs working.

Mixed plans (play + image, play + search) still need the model's prose; those are
audited after the stream and a violation is logged with the reason, because a
streamed token cannot be retracted.

## 2. `POST /api/ai/play-video` (required for retry)

New endpoint, called by the Next.js proxy `src/app/api/ai/play-video/route.ts`.
The proxy already adds `Authorization: Bearer ${SOHAM_API_KEY}` and forwards
`{query, limit}` (`limit` ≤ 10, default 5).

```jsonc
// 200
{ "ok": true, "query": "kesariya",
  "video": { "videoId": "...", "title": "...", "channel": "...", "duration": "4:28" },
  "candidates": [ ... up to 5, best first ... ] }

// 200, nothing found
{ "ok": false, "query": "kesariya", "message": "No playable video found." }
```

Any 4xx/5xx is turned into the failure card, so a plain error body is fine.

## 3. Non-streaming `POST /api/chat` (optional)

If the same backend answers the non-streaming route, add the tool to
`toolsUsed[]` and the frontend renders the identical card:

```jsonc
{ "content": "...", "toolsUsed": [
  { "tool": "play_video", "ok": true, "output": "Playing Kesariya",
    "data": { "query": "kesariya", "video": {...}, "candidates": [...] } }
]}
```

The tool name must be exactly `play_video`, and `data` must hold `video` /
`candidates` in the shape above.

## 4. CORS / headers (nothing to do if you use the proxy)

The browser calls only same-origin Next.js routes, so Render needs no CORS
change. The content-security policy on Vercel already allows frames from
`www.youtube-nocookie.com` and `www.youtube.com`, images from `i.ytimg.com`,
and the oEmbed pre-check to `www.youtube.com` — the frontend change is already in
`src/middleware.ts`.

If the deep-link / mobile flow is added later and the browser calls Render
directly, add `https://soham-ai.vercel.app` (or the preview domain) to the CORS
allow-list.

## 5. What the frontend already guarantees

- **Blocked embeds**: every card keeps a visible "Open on YouTube" link. It is
  never hidden — a cross-origin iframe cannot report an embed block.
- **Bad videos are skipped**: an oEmbed `GET https://www.youtube.com/oembed?...`
  pre-check (2.5 s timeout) runs before the frame mounts; a 4xx shows "This
  video can't be embedded — open it on YouTube" instead of a dead player.
- **Autoplay**: muted autoplay when the request did not come from a tap,
  unmuted when it did; a one-click "Tap for sound" control covers the rest.
  History cards start on their poster and never autoplay while scrolling.
- **Failure**: "Couldn't find/play that", a **Retry** (re-POSTs
  `/api/ai/play-video`, result saved on the message), and a **Search on
  YouTube** link.
- **Storage**: the pick and its candidates are stored with the message in
  IndexedDB, so a reloaded chat still shows the player. No server-side watch
  history is written without consent.

## 6. Local demo

With `CHAT_DEMO=true` in `.env.local` (development only), `/api/chat-demo`
answers `play …` with the event above using real public video ids, and
`/api/ai/play-video` returns the same demo list — so the whole flow, including
retry, can be tested without the Render backend. `play broken` returns the
failure shape.
