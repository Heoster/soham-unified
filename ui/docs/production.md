# Production checklist — Vercel (UI) + Render (backend)

Everything in this branch is ready to deploy. This file is the list of what to
set, what to send to the backend, and what to check after the first deploy.

---

## 1. Vercel — environment variables

Set these in **Project → Settings → Environment Variables** (Production and
Preview). `.env.local` is git-ignored and never deployed, so the values must
exist in Vercel.

### Required

| Variable | Notes |
| --- | --- |
| `NEXT_PUBLIC_SERVER_URL` | The Render URL, e.g. `https://soham-backend-xxxx.onrender.com`. Used server-side by the proxy routes and in the CSP origin list. |
| `SERVER_URL` | Same value. The API routes read whichever is set. |
| `SOHAM_API_KEY` | Must equal the backend's value — every proxy route sends it as `Authorization: Bearer …`. |
| `NEXT_PUBLIC_APP_URL` | Public app URL, e.g. `https://soham-ai.vercel.app`. Used in middleware's allowed origins and metadata. |
| `NEXT_PUBLIC_SITE_URL` | Same public URL. |
| `NEXT_PUBLIC_FIREBASE_*` | All six Firebase web config values (api key, auth domain, project id, storage bucket, sender id, app id). |
| `GROQ_API_KEY`, `GOOGLE_API_KEY` (or `GOOGLE_GENAI_API_KEY`), `OPENROUTER_API_KEY`, `CEREBRAS_API_KEY`, `HUGGINGFACE_API_KEY` | Shared by the Next.js API routes. Any that are missing just disable that provider — the startup log lists them. |

### Must be **absent** or `false`

| Variable | Why |
| --- | --- |
| `SKIP_ENV_VALIDATION` | When `true` it also sets `typescript.ignoreBuildErrors` and `eslint.ignoreDuringBuilds`. Leave it unset so the deploy fails loudly on a type error instead of shipping one. |
| `CHAT_DEMO` | Turns on `/api/chat-demo`. The route refuses in production anyway, but do not set it. |
| `NEXT_PUBLIC_CHAT_DEMO` | Points the chat at the demo route. Ignored in a production build, still: do not set it. |
| `NEXT_PUBLIC_DEV_FAKE_AUTH` | Signs in as "Preview User" without Firebase. Ignored in a production build, still: do not set it. |

### Don't add a second region to `vercel.json`

`vercel.json` keeps **one** region — `bom1` (Mumbai), chosen because the
audience is in India. This project is on the Vercel **Hobby** plan, which runs
functions in a single region; listing two fails the deployment with
*"Deploying Serverless Functions to multiple regions is restricted to the Pro
and Enterprise plans"*. Multiple regions are a Pro/Enterprise feature.

So: one region only, and it stays `bom1`. If the plan is upgraded later, the
array can hold more than one entry again. If you ever need to move it, change
this one string — do not add a second entry alongside it.

### Timezone — read this before touching `vercel.json`

**Do not add `TZ` to `vercel.json`.** Vercel reserves the name and refuses the
whole deployment with:

> The following environment variables can not be configured: TZ

The app does not need it. `src/lib/soham-time.ts` formats every time and date
with an explicit `timeZone: 'Asia/Kolkata'`, so IST is correct whatever the
process timezone is — verified by rendering the same instant under `TZ=UTC`,
`America/New_York`, `Asia/Tokyo` and unset, all producing an identical
`05:30 PM IST`.

`next.config.js` still sets `process.env.TZ` as a *default* for local `dev`,
`build` and self-hosted `start`, so logs read IST. To make Vercel's own runtime
logs read IST, set `TZ = Asia/Kolkata` in **Project → Settings → Environment
Variables** (the dashboard accepts it; the file does not). Purely cosmetic.

### Firebase

- **Authentication → Settings → Authorized domains**: add the Vercel domain
  (and `*.vercel.app` preview domain if previews must sign in).
- **Authentication → Sign-in method**: keep Google + Email enabled.

---

## 2. Render — what the backend must provide

The UI is finished; these are the contracts it calls. Full shapes are in
[`docs/video-playback.md`](./video-playback.md).

1. **`POST /api/chat/stream`** — must emit the `play` SSE event
   (`{type:'play', ok, query, video, candidates}`) **as soon as the video
   search resolves**, not at the end of the stream. Everything else in that
   stream is unchanged.
2. **`POST /api/ai/play-video`** — new, `{query, limit}` →
   `{ok, query, video, candidates}`. Used by the Retry button and history.
3. **`POST /api/chat`** (non-streaming) — add
   `{tool:'play_video', ok, output, data:{video, candidates}}` to `toolsUsed[]`.
4. **CORS** — nothing to add while the browser only talks to the Next.js
   proxies. If the backend is ever called directly, allow the Vercel domain.
5. **`SOHAM_API_KEY`** — same value as Vercel.

---

## 3. What was changed for production readiness

- **Dev-only routes are closed in production** (verified with a production
  build): `/api/debug/providers` 403, `/api/debug/errors` 403,
  `/api/test-chat` 403, `/api/chat-demo` 404. Demo mode and the fake-auth
  branch additionally require `NODE_ENV !== 'production'` at the call site, so
  a stray env var on a production build changes nothing.
- **No internal details leak**: `/api/health` no longer publishes the Render
  URL or the backend's own health payload, and returns a real 503 when the
  backend is down. Backend errors reach the user as a sentence
  ("SOHAM's server could not be reached") instead of `fetch failed`.
- **Timeouts**: `chat-stream` and `ai/play-video` are 60 s in `vercel.json`
  (the previous wildcard gave them 30 s, which cuts long replies).
- **The build now type-checks and lints** in Vercel (previously skipped via
  `SKIP_ENV_VALIDATION`); the branch is clean under both.
- **Chat screen height** is `100dvh` with a `vh`/`svh` fallback and a
  `min-height: 0` reset, so older Safari does not get a collapsed or
  double-scrolling chat.
- **Attachments are size-budgeted** (~900 KB per message) before they reach
  IndexedDB, so a chat full of photos still saves and reloads.
- **PWA page cache** matches any same-origin page instead of only
  `soham-ai.vercel.app`, so offline caching works on whatever domain is used.

---

## 4. After the first deploy — smoke test

```bash
BASE=https://<your-app>

curl -s -o /dev/null -w '%{http_code}\n' $BASE/chat                 # 200
curl -s $BASE/api/health                                            # {"status":"ok",...}
curl -s -o /dev/null -w '%{http_code}\n' $BASE/api/debug/providers   # 403
curl -s -o /dev/null -w '%{http_code}\n' -X POST $BASE/api/test-chat \
  -H 'Content-Type: application/json' -d '{"message":"hi"}'          # 403
curl -s -o /dev/null -w '%{http_code}\n' -X POST $BASE/api/chat-demo \
  -H 'Content-Type: application/json' -d '{"message":"hi"}'          # 404
curl -s $BASE/api/time | head -c 80                                 # IST fields
```

In the browser, signed in:

1. **Time**: ask "what time is it?" → clock widget, IST, matches
   `/api/time`.
2. **Code**: "create an HTML page with a digital clock" → card compiles,
   preview runs, Download saves `index.html`.
3. **Chart**: ask for a comparison → table becomes a bar chart.
4. **Timer**: "5 minute timer" → start/pause/reset.
5. **Attachment**: paperclip → image → send → thumbnail under your message,
   still there after a reload.
6. **Video**: "play <something>" → searching card, then the player with the
   title and "Open on YouTube"; "Next" switches candidates; the card is still
   there after a reload (it does not autoplay from history — one tap plays it).
7. **Streaming**: the reply types in; Stop keeps the text so far.
8. **Offline**: reload with the network off after one visit → the chat shell
   still opens.

---

## 5. Known limitations (not blockers)

- **Rate limiting is per instance.** `src/lib/rate-limiter.ts` keeps counters
  in memory, so on Vercel each serverless instance has its own window. It
  still stops a single hot client, but a distributed flood is not capped. If
  that matters, move the counter to Upstash Redis (already a dependency of the
  backend) and keep the same `checkRateLimit` signature.
- **`/api/debug/providers` is 403 in production** by design; use the Render
  logs to check provider keys.
- **The video player needs the backend's `play` event.** Until Render sends it,
  a "play …" request is answered by the model as an ordinary chat message and
  no card appears.
- **`TZ` cannot live in `vercel.json`.** It was there in an earlier revision and
  failed the build with *"The following environment variables can not be
  configured: TZ"*. It is removed; see the Timezone section above before
  re-adding any reserved name to that file.
- **Security headers live in `src/middleware.ts`, not in `vercel.json`.** The
  `vercel.json` catch-all used to send `X-Frame-Options: DENY` while the
  middleware sent `SAMEORIGIN`. A browser honours the stricter of the two, so
  the site was effectively frame-blocked despite the middleware. The duplicate
  is gone. If you add a header to one place, do not also add it to the other —
  verify with `curl -sI https://<domain>/ | grep -i x-frame`.
- **Only one function region on Hobby.** A second region in `vercel.json`
  fails the deployment. Both of these were found by the Vercel check on the
  previous PR, not locally — `next build` cannot catch platform config rules.
