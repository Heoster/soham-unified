# Preview UI — the ink surface

A second, deliberately incomplete chat surface at `/preview`, built to show what
SOHAM looks like when it is assembled from **Astryx's component anatomy** and
**Tegaki's handwriting engine**, wired to the real backend.

It is a preview, and it is built so that it stays one:

| | production (`/chat`) | preview (`/preview`) |
|---|---|---|
| transport | `/api/soham/chat/stream` | **the same** |
| identity | verified Firebase token, or anonymous | anonymous |
| widgets | clock, timer, code, chart, news, events | none |
| memory | server-scoped + device bucket | none written, none read |
| history storage | Supabase + IndexedDB | none — held in React state for the tab's lifetime |
| URL in the sitemap | yes | `noindex` |

Nothing in the backend, the proxy or the production routes is aware that the
preview exists.

## Files

```
ui/src/app/preview/layout.tsx        thin shell (root layout already has theme + probes)
ui/src/app/preview/page.tsx          landing: hero, app window, feature cards
ui/src/app/preview/chat/page.tsx     the conversation surface
ui/src/components/preview/chat-composer.tsx   the Astryx-shaped composer
ui/src/components/preview/preview-chat.tsx    messages + streaming
ui/src/components/preview/ink-line.tsx        Tegaki handwriting, with a text fallback
ui/src/components/preview/landing-composer.tsx  composer on the landing page
ui/src/lib/preview-chat.ts           SSE transport (POST /chat/stream, anonymous)
ui/src/lib/preview-chat.test.ts      frame parsing, error frames, abort
```

## ChatComposer: the anatomy, not the package

Astryx publishes `@astryxdesign/core`, and its `ChatComposer`
([docs](https://astryx.atmeta.com/components/ChatComposer)) is what this
component mirrors. The package is **not** installed, for two concrete reasons:

1. `@astryxdesign/core@0.7.29` declares `react >= 19` as a peer. This app is on
   React 18.3 / Next 14.2; installing it means either a broken tree or a
   framework upgrade hidden inside a UI preview.
2. It styles with StyleX (`@stylexjs/stylex`), which needs its own build
   pipeline. Adding that plugin to the production Next config to render one
   preview page is a bad trade.

So `chat-composer.tsx` reproduces the **contract** slot for slot:

| Astryx slot | here |
|---|---|
| composer frame | `data-slot="frame"` — groups body + status |
| composer body | `data-slot="body"` — rounded, elevated, focus ring |
| header | `headerStart` / `headerEnd` props |
| input | autogrowing textarea, `maxLength`, IME-safe |
| footer | `footerStart` prop + the primary action |
| send / stop action | one button that becomes Stop while streaming |
| status message | `status` prop, one line under the body |

When the app moves to React 19 this file is the only thing that changes.

## Tegaki: text that is drawn

`ink-line.tsx` renders `<TegakiRenderer font={caveat}>` from
[tegaki](https://tegaki.ink/), which draws a font's real stroke data on a canvas
over the same DOM text — so the words stay selectable and readable to a screen
reader. Three rules keep it from becoming a liability:

- **dynamically imported** after mount, so the stroke data and canvas engine
  never enter the first-load bundle for a page the visitor may not scroll;
- **the plain text renders first**, so server HTML, no-JavaScript visitors and a
  failed import all show the sentence;
- **failure is silent** — a decorative effect must not be able to break the page
  under it.

## The trio

The mark is three arcs — orange, lime, sky — so those are the brand, and they are
tokens rather than hex codes scattered through components:

| token | light | dark | used for |
|---|---|---|---|
| `--brand-orange` | `#FF7A00` | `#FF9433` | rings, ink, gradients, the first chart series |
| `--brand-lime` | `#A8E400` | `#C3E836` | secondary surfaces, the second series |
| `--brand-blue` | `#75C6DD` | `#8FD3E6` | accents, the third series |
| `--primary` | deep orange `#C45B0D` | `#FA9430` | buttons, links, focus |

`--primary` is the orange **darkened for text**: `#FF7A00` at full brightness is
2.6:1 against white, which is unusable for a label. At 41% lightness the same hue
clears 4.6:1, so the button stays legible while the true brand colour survives in
gradients, rings and the handwritten ink, where nothing is read on top of it. In
dark mode the orange can sit at full brightness because its label goes dark.

The old `--brand-violet` is gone: the login glow and the gradient buttons now run
orange → lime → sky, which is the mark.

## Routing the preview chat

```ts
streamPreview({ message, history, onToken, onStatus, signal })
```

posts the same body the product sends (`message`, `history`, `settings`) to
`/chat/stream` through `sohamFetch` with `requireUser: false`, then parses the
SSE frames it renders (`token`, `status`, `meta`, `error`). Everything else the
backend emits — `sources`, `news`, `image`, `video` — is ignored on purpose:
appearing in the preview would mean shipping a second widget pipeline.

An abort is reported as `{ok: true, aborted: true}`; a stop is not a failure and
must not paint a red line under a half-answer.

## Verification

```bash
cd ui && npm run verify && npm run build     # typecheck, lint, 725 tests, build
```

`/preview` and `/preview/chat` are in the build's route list, both `noindex`.
