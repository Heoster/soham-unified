import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, Boxes, Hand, Layers, ShieldCheck, Sparkles, Zap } from 'lucide-react';

import { ThemeToggle } from '@/components/theme-toggle';
import { InkLine } from '@/components/preview/ink-line';
import { LandingComposer } from '@/components/preview/landing-composer';

export const metadata: Metadata = {
  // Kept short to satisfy the site-wide title budget (see lib/seo-pages.test.ts)
  // even though a noindex page is never the one competing for a SERP slot.
  title: 'SOHAM preview — ink and Astryx',
  description:
    'A preview of the next SOHAM interface: Astryx-shaped components, hand-drawn type and a live connection to the SOHAM backend.',
  // A preview is for looking at, not for ranking. Kept out of the index on
  // purpose so it can never compete with the real product pages.
  robots: { index: false, follow: false },
};

/** The capabilities shown as cards. Each one is a real backend behaviour. */
const FEATURES = [
  {
    icon: Zap,
    arc: 'var(--brand-orange)',
    title: 'Streamed answers',
    body: 'Tokens arrive over SSE from the same /chat/stream endpoint the product uses. The first word appears before the last is generated.',
  },
  {
    icon: Layers,
    arc: 'var(--brand-lime)',
    title: 'Astryx anatomy',
    body: 'Frame, body, header, input, footer, send/stop — the ChatComposer contract, reproduced slot for slot on this app\'s own tokens.',
  },
  {
    icon: ShieldCheck,
    arc: 'var(--brand-blue)',
    title: 'Honest identity',
    body: 'Signed out, the request goes anonymous and the backend degrades that turn instead of refusing it. The header says so.',
  },
  {
    icon: Hand,
    arc: 'var(--brand-orange)',
    title: 'Written by hand',
    body: 'Headline type is drawn stroke by stroke with Tegaki over real, selectable text — and it stays readable if the script never loads.',
  },
];

export default function PreviewLandingPage() {
  return (
    <main className="relative overflow-hidden">
      {/* Paper-ish wash behind everything; theme tokens do the real work. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_top,hsl(var(--brand-orange)/0.12),transparent_58%),radial-gradient(ellipse_at_80%_20%,hsl(var(--brand-lime)/0.10),transparent_52%),radial-gradient(ellipse_at_bottom_right,hsl(var(--brand-blue)/0.14),transparent_58%)]"
      />

      <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-5 py-5">
        <div className="flex items-center gap-2">
          <span className="grid h-7 w-7 place-items-center rounded-lg border border-border/80 bg-card text-[11px] font-semibold">
            S
          </span>
          <span className="text-sm font-semibold tracking-tight">SOHAM</span>
          <span className="rounded-full border border-border/80 px-2 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">
            preview
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <Link
            href="/"
            className="rounded-md px-2 py-1 text-xs text-muted-foreground transition hover:text-foreground"
          >
            Back to SOHAM
          </Link>
          <ThemeToggle />
        </div>
      </header>

      <section className="mx-auto w-full max-w-5xl px-5 pb-6 pt-10 sm:pt-16">
        <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-border/70 bg-card/60 px-3 py-1 text-[11px] text-muted-foreground">
          <Sparkles className="h-3 w-3" />
          UI preview · production backend untouched
        </p>

        <h1 className="max-w-3xl text-[clamp(2.6rem,7vw,4.6rem)] font-semibold leading-[1.02] tracking-tight">
          <span className="block text-foreground/90">Think, then</span>
          <InkLine
            text="write it by hand."
            label="write it by hand"
            className="mt-1 block text-primary"
            style={{ fontSize: 'clamp(3rem, 8vw, 5.4rem)', lineHeight: 1.15 }}
          />
        </h1>

        <p className="mt-6 max-w-xl text-[15px] leading-7 text-muted-foreground">
          A rebuilt SOHAM surface, assembled from Meta&apos;s Astryx component anatomy and Tegaki&apos;s handwriting
          engine — and wired to the real API, so everything you type below is answered by the production backend.
        </p>

        <div className="mt-8 max-w-xl">
          <LandingComposer />
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Link
            href="/preview/chat"
            className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground transition hover:opacity-90"
          >
            Open the preview chat
            <ArrowRight className="h-4 w-4" />
          </Link>
          <Link
            href="/preview/palette"
            className="inline-flex items-center gap-2 rounded-xl border border-border/80 px-4 py-2.5 text-sm text-foreground transition hover:bg-muted"
          >
            <Sparkles className="h-4 w-4" />
            Ten brand palettes
          </Link>
          <a
            href="https://astryx.atmeta.com/components/ChatComposer"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 rounded-xl border border-border/80 px-4 py-2.5 text-sm text-foreground transition hover:bg-muted"
          >
            <Boxes className="h-4 w-4" />
            The component being mirrored
          </a>
        </div>
      </section>

      {/* App window — the surface as an application, not a web page. */}
      <section className="mx-auto w-full max-w-5xl px-5 pb-16">
        <div className="overflow-hidden rounded-2xl border border-border/80 bg-card/70 shadow-[0_24px_80px_-40px_rgba(15,23,42,0.55)] backdrop-blur">
          <div className="flex items-center gap-2 border-b border-border/70 px-4 py-2.5">
            <span className="flex gap-1.5" aria-hidden="true">
              <span className="h-2.5 w-2.5 rounded-full bg-red-400/80" />
              <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
            </span>
            <span className="ml-2 flex-1 truncate rounded-md bg-muted/70 px-2 py-1 text-[11px] text-muted-foreground">
              soham — preview chat
            </span>
          </div>

          <div className="grid gap-0 sm:grid-cols-[168px_1fr]">
            <aside className="hidden border-r border-border/70 p-3 sm:block">
              <p className="px-1 pb-2 text-[10px] uppercase tracking-wider text-muted-foreground">Today</p>
              {['Ink and handwriting', 'What the backend does', 'Anonymous memory'].map((item, index) => (
                <div
                  key={item}
                  className={`mb-1 truncate rounded-lg px-2 py-1.5 text-xs ${
                    index === 0 ? 'bg-muted text-foreground' : 'text-muted-foreground'
                  }`}
                >
                  {item}
                </div>
              ))}
              <p className="mt-4 px-1 text-[10px] leading-relaxed text-muted-foreground/70">
                A static sketch of the shell — the live conversation lives one click away.
              </p>
            </aside>

            <div className="flex min-h-[280px] flex-col justify-between bg-background/60">
              <div className="space-y-4 p-5">
                <div className="flex justify-end">
                  <div className="max-w-[80%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm text-primary-foreground">
                    Can you write like a person?
                  </div>
                </div>
                <div className="max-w-[92%] text-sm leading-6 text-foreground">
                  I can write in ink — every stroke below was drawn, not typed. Ask me something and I&apos;ll answer
                  with the real backend behind it.
                  <div className="mt-3">
                    <InkLine
                      text="like this."
                      label="like this"
                      className="block text-primary"
                      style={{ fontSize: '2rem', lineHeight: 1.3 }}
                    />
                  </div>
                </div>
              </div>
              <div className="border-t border-border/60 px-5 py-4">
                <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-card/70 px-3 py-2 text-xs text-muted-foreground">
                  <span className="flex-1">Ask SOHAM anything…</span>
                  <span className="grid h-6 w-6 place-items-center rounded-full bg-primary/90 text-primary-foreground">
                    <ArrowRight className="h-3 w-3" />
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
        <p className="mt-3 text-center text-[11px] text-muted-foreground">
          Rendered from the same components as the live chat — the sidebar is a sketch, the composer is real.
        </p>
      </section>

      <section className="mx-auto w-full max-w-5xl px-5 pb-20">
        <div className="grid gap-3 sm:grid-cols-2">
          {FEATURES.map(({ icon: Icon, arc, title, body }) => (
            <div
              key={title}
              className="group relative overflow-hidden rounded-2xl border border-border/70 bg-card/60 p-5 transition hover:border-primary/30"
            >
              {/* One arc of the mark per card: orange, lime, sky. */}
              <span
                aria-hidden="true"
                className="absolute inset-x-0 top-0 h-[3px] transition-opacity group-hover:opacity-100"
                style={{ background: `linear-gradient(90deg, hsl(${arc}), transparent)` }}
              />
              <Icon className="mb-3 h-4 w-4 text-foreground" />
              <h2 className="text-sm font-semibold">{title}</h2>
              <p className="mt-1.5 text-[13px] leading-6 text-muted-foreground">{body}</p>
            </div>
          ))}
        </div>

        <div className="mt-8 rounded-2xl border border-border/70 bg-muted/30 p-5">
          <h2 className="text-sm font-semibold">What this preview does not do</h2>
          <ul className="mt-2 space-y-1.5 text-[13px] leading-6 text-muted-foreground">
            <li>· It stores no conversation and writes no memory — the device-memory path lives in the real chat.</li>
            <li>· It renders no widgets, so news, charts and video cards appear only in production.</li>
            <li>· It changes nothing in the backend, the proxy or the production routes.</li>
          </ul>
        </div>
      </section>
    </main>
  );
}
