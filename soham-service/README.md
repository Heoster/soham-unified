# soham-service

SOHAM, rebuilt as **one deployable**: a Next.js app where the pages and the API they
call ship together, and the whole thing is hosted on Vercel. There is no second
service, no proxy, no shared secret between two hosts, and no database.

```
soham-service/
├── app/
│   ├── page.tsx              landing page — shader background, links into the app
│   ├── chat/page.tsx         the chat surface
│   ├── themes/page.tsx       palette chooser (four themes, applied to a real message)
│   ├── api/chat/route.ts     POST → text/event-stream; the entire backend
│   ├── api/health/route.ts   GET → what this deployment is and whether it can answer
│   ├── layout.tsx            theme boot script (no flash of the wrong palette)
│   └── globals.css           four palettes as CSS variables
├── components/
│   ├── chat/                 ChatShell · Composer · Message · ToolCard · InkText
│   └── themes/ThemePreview.tsx
└── lib/
    ├── chat/answer.ts        provider resolution + the scripted demo
    ├── chat/stream.ts        SSE framing, upstream parsing, the browser client
    ├── chat/types.ts         the wire contract, shared by both ends
    └── palettes.ts           the palettes as data, for the chooser
```

## Run it

```bash
npm install
npm run dev          # http://localhost:3000
npm run typecheck
npm run build && npm start
```

No environment variables are required. With none set, `/api/chat` answers from a
script in `lib/chat/answer.ts` — it still streams, still calls tools, still animates
the handwriting, and every such reply is labelled `demo` in its metadata line. Set
the key and the same request goes to a real model:

| Variable        | Default                     | Purpose                                  |
| --------------- | --------------------------- | ---------------------------------------- |
| `MODEL_API_KEY` | —                           | Enables the live path.                   |
| `MODEL_BASE_URL`| `https://api.openai.com/v1` | Any OpenAI-compatible endpoint.          |
| `MODEL_NAME`    | `gpt-4o-mini`               | Model to ask for.                        |

## Deploy to Vercel

```bash
npm i -g vercel
vercel            # preview
vercel --prod     # production
```

Root directory `soham-service/` if you import the repository as a whole; Vercel
detects Next.js, so there is no `vercel.json` to maintain. Add `MODEL_API_KEY` in
Project → Settings → Environment Variables if you want a real model.

## The three things worth looking at

**SSE that behaves.** `POST /api/chat` returns `text/event-stream` and writes named
frames: `meta` (who will answer), `tool` (work starting and finishing), `token` (the
text), `done` (timings), `error`. The response sets `X-Accel-Buffering: no`; without
it the edge buffers the stream and hands it over in one lump at the end, which makes
the handwriting look broken for reasons unrelated to the handwriting. The client
speaks exactly this format whether a model or the demo answered.

**Handwriting is the chat's typeface, not an effect.** Every message body, the
composer and the palette previews are set in Caveat — the same font file the pen draws
from, registered once in `<head>` from the font bundle (`app/layout.tsx`) so the DOM
and the canvas cannot drift apart. While a reply streams,
`components/chat/Handwritten.tsx` wraps [tegaki](https://tegaki.ink/) in a canvas over
that real, selectable text and traces glyph centrelines in stroke order, with `catchUp`
so the pen closes the gap instead of falling behind. The engine is loaded with
`ssr: false` (browser-only); if it fails, an error boundary renders the same text in the
same font, unanimated. Finished messages are plain DOM text — the look is the font's
job, so nothing keeps a canvas alive to reproduce it.

**Chat is in Caveat, everywhere.** If you want it plainer — a handwriting face is
charming for a sentence and demanding for a page of documentation — swap the `font-ink`
classes back to `font-sans`: the reasoning is confined to `INK_TEXT_CLASS` in
`components/chat/InkText.tsx`, the composer, and the user bubble.

**Themes as data.** Eleven tokens, written four times in `app/globals.css`, selected
by one `data-theme` attribute on `<html>` and applied by an inline script before first
paint. `Aurora` is the default; `Ember` is the supplied palette unchanged, and `Nocturne`
and `Paper` re-light it. `/themes` shows each one applied to a real message, because a palette is
judged on a paragraph, not on five squares.

## Known limits

- **The shader does not render in a sandboxed preview** without network access. There
  is a gradient scrim behind it, so the landing page still reads; on Vercel the iframe
  loads normally.
- **The demo is scripted.** It is honest about it in the UI, but it is not a model and
  will not answer a question its script does not cover.
- **No persistence.** Reload and the thread is gone. That is deliberate for now:
  storing messages needs a database, and a database is the first thing that turns one
  deployable back into two.
- **Ink is per-message work.** Only the message currently streaming runs an engine;
  finished messages render as text.
