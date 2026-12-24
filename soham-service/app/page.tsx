import Link from 'next/link';

/**
 * The landing page.
 *
 * The background is the shader you specified, embedded exactly as given — an aurora
 * preset with the four palette colours, at 0.26 speed. It is an <iframe> over a
 * canvas we do not control, so it is treated as scenery: `aria-hidden`, no pointer
 * events, and a gradient wash over it so text never depends on what the shader
 * happens to be doing at that moment.
 *
 * Everything else here is deliberately plain. The shader is the loudest thing on the
 * page and should stay that way.
 */

const SHADER_SRC =
  'https://www.colorsandfonts.com/shaders-builder/embed?preset=aurora&c0=%23b27c25&c1=%23a9dd50&c2=%236bd2d9&c3=%23f4efe6&speed=0.26&scale=1.15&intensity=0.88&grain=0.1&engine=paper';

const FEATURES = [
  {
    title: 'One deployment',
    body: 'Pages and API routes are the same Next app. There is no second service to host, no CORS, no shared secret between two hosts.',
  },
  {
    title: 'Real streaming',
    body: 'Token by token over SSE, with tool calls reported as they happen and an abort that actually cancels the upstream request.',
  },
  {
    title: 'Written by hand',
    body: 'The assistant’s text is drawn stroke by stroke while it streams, then settles into text you can select and copy.',
  },
];

export default function LandingPage() {
  return (
    <main className="relative min-h-dvh overflow-hidden">
      {/* ── The shader ─────────────────────────────────────────────────── */}
      <div className="pointer-events-none fixed inset-0 -z-10" aria-hidden="true">
        <iframe
          src={SHADER_SRC}
          title="Shader Maker"
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
          className="h-full w-full border-0"
        />
        {/* Legibility layer: the shader is bright and moving, so the page sits on a
            scrim tied to the palette rather than on the shader directly. */}
        <div className="absolute inset-0 bg-bg/55 backdrop-blur-[2px]" />
        <div className="absolute inset-0 bg-gradient-to-b from-bg/70 via-bg/35 to-bg" />
      </div>

      <div className="mx-auto flex min-h-dvh w-full max-w-6xl flex-col px-6 sm:px-10">
        <header className="flex items-center justify-between py-7">
          <Link href="/" className="flex items-center gap-2.5 text-sm font-semibold tracking-[0.22em]">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-primary shadow-[0_0_18px_rgb(var(--glow)/0.9)]" />
            SOHAM
          </Link>
          <nav className="flex items-center gap-1 text-sm">
            <Link href="/themes" className="rounded-full px-3.5 py-2 text-muted transition hover:text-ink">
              Themes
            </Link>
            <Link
              href="/chat"
              className="rounded-full bg-ink px-4 py-2 font-medium text-bg transition hover:opacity-90"
            >
              Open chat
            </Link>
          </nav>
        </header>

        <section className="flex flex-1 flex-col justify-center py-16 sm:py-24">
          <p className="mb-5 inline-flex w-fit items-center gap-2 rounded-full border border-line bg-surface/70 px-3 py-1.5 text-xs font-medium tracking-wide text-muted backdrop-blur">
            <span className="h-1.5 w-1.5 rounded-full bg-primary animate-breathe" />
            Next.js · one Vercel deployment
          </p>

          <h1 className="max-w-3xl text-balance text-5xl font-semibold leading-[1.03] tracking-tight sm:text-7xl">
            The whole assistant,
            <br />
            <span className="text-accent">in one URL.</span>
          </h1>

          <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">
            Chat, streaming and tools rebuilt as a single app: the frontend and the backend it calls ship
            together, so there is nothing else to deploy, wire up, or keep alive.
          </p>

          <div className="mt-9 flex flex-wrap items-center gap-3">
            <Link
              href="/chat"
              className="rounded-full bg-primary px-6 py-3 text-sm font-semibold text-on-primary transition hover:brightness-105"
            >
              Start a conversation
            </Link>
            <Link
              href="/themes"
              className="rounded-full border border-line bg-surface/70 px-6 py-3 text-sm font-medium backdrop-blur transition hover:border-muted/50"
            >
              Preview the palettes
            </Link>
          </div>

          <dl className="mt-16 grid max-w-4xl gap-px overflow-hidden rounded-2xl border border-line bg-line sm:grid-cols-3">
            {FEATURES.map(feature => (
              <div key={feature.title} className="bg-surface/85 p-5 backdrop-blur">
                <dt className="text-sm font-semibold">{feature.title}</dt>
                <dd className="mt-2 text-sm leading-relaxed text-muted">{feature.body}</dd>
              </div>
            ))}
          </dl>
        </section>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-6 text-xs text-muted">
          <span>SOHAM · soham-service</span>
          <span>Background: aurora shader, four palette colours.</span>
        </footer>
      </div>
    </main>
  );
}
