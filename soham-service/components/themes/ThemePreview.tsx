'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

import { DEFAULT_THEME, PALETTES, THEME_STORAGE_KEY, type ThemeId } from '@/lib/palettes';

/**
 * The palette chooser.
 *
 * Each palette is shown applied to the same message, not to five squares — a
 * palette is judged on a paragraph, a border and a button together, and swatches
 * flatter every one of them. The card you click becomes the theme of the app,
 * remembered in localStorage and applied by the boot script in the root layout
 * before the first paint.
 */
export function ThemePreview() {
  const [active, setActive] = useState<ThemeId>(DEFAULT_THEME);
  const [saved, setSaved] = useState<ThemeId | null>(null);

  useEffect(() => {
    const stored = document.documentElement.dataset.theme;
    if (stored) setActive(stored as ThemeId);
    try {
      const chosen = localStorage.getItem(THEME_STORAGE_KEY);
      if (chosen) setSaved(chosen as ThemeId);
    } catch {
      // Private mode with storage disabled: the page still works, it just forgets.
    }
  }, []);

  function choose(id: ThemeId) {
    setActive(id);
    setSaved(id);
    document.documentElement.dataset.theme = id;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, id);
    } catch {
      // As above: the choice still applies for this page view.
    }
  }

  return (
    <main className="mx-auto w-full max-w-6xl px-6 py-10 sm:px-10">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Pick a palette</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
            The same eleven tokens, written four times. Each card is a real message with its border,
            metadata and button — that is where a palette shows its manners. Your choice is remembered in
            this browser.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="rounded-full border border-line bg-surface/70 px-3 py-1.5">
            active: <span className="font-medium">{PALETTES.find(p => p.id === active)?.name ?? active}</span>
          </span>
          <Link
            href="/chat"
            className="rounded-full bg-primary px-3.5 py-1.5 font-semibold text-on-primary transition hover:brightness-105"
          >
            Try it in chat
          </Link>
        </div>
      </header>

      <div className="mt-8 grid gap-5 lg:grid-cols-2">
        {PALETTES.map(palette => {
          const isActive = palette.id === active;
          return (
            <section
              key={palette.id}
              data-theme={palette.id}
              className={`overflow-hidden rounded-2xl border bg-bg text-ink transition ${
                isActive ? 'border-primary shadow-[0_0_0_1px_rgb(var(--primary)/0.5)]' : 'border-line'
              }`}
            >
              <div className="flex items-start justify-between gap-4 px-5 pt-5">
                <div>
                  <h2 className="flex items-center gap-2 text-base font-semibold">
                    {palette.name}
                    {palette.isDefault && (
                      <span className="rounded-full border border-primary/40 bg-primary/15 px-2 py-px text-[10px] font-medium text-ink">
                        default
                      </span>
                    )}
                    {palette.supplied && (
                      <span className="rounded-full border border-line px-2 py-px text-[10px] font-medium text-muted">
                        supplied
                      </span>
                    )}
                  </h2>
                  <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-muted">{palette.note}</p>
                </div>
                <button
                  type="button"
                  onClick={() => choose(palette.id)}
                  aria-pressed={isActive}
                  className={`shrink-0 rounded-full px-4 py-2 text-xs font-semibold transition ${
                    isActive
                      ? 'bg-primary text-on-primary'
                      : 'border border-line bg-surface text-ink hover:border-muted/50'
                  }`}
                >
                  {isActive ? 'In use' : 'Use this'}
                </button>
              </div>

              {/* The preview: a real message, with the real components' classes. */}
              <div className="mt-4 border-t border-line bg-surface px-5 py-4">
                <div className="mb-1.5 flex items-center gap-2 text-[11px] text-muted">
                  <span className="grid h-5 w-5 place-items-center rounded-full border border-line bg-raised text-[9px] font-semibold">
                    S
                  </span>
                  <span className="font-medium text-ink">SOHAM</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{palette.id === 'ember' ? '312' : '248'} ms</span>
                  <span className="rounded-full border border-accent/40 bg-accent/10 px-1.5 py-px text-[10px] text-accent">
                    demo
                  </span>
                </div>

                <div className="my-2 flex items-center gap-2.5 rounded-xl border border-line bg-bg/60 px-3 py-2 text-xs">
                  <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                  <span className="font-mono text-[11px]">theme.read</span>
                  <span className="truncate text-muted">Loaded 4 palettes.</span>
                  <span className="ml-auto tabular-nums text-muted/80">8 ms</span>
                </div>

                <p className="font-ink text-[1.3rem] leading-[1.5]">
                  Four themes ship with this build, and they are the same eleven tokens written four times.
                </p>

                <div className="mt-3 flex items-center gap-2">
                  <span className="rounded-full bg-primary px-3 py-1 text-[11px] font-semibold text-on-primary">
                    Primary
                  </span>
                  <span className="rounded-full border border-secondary/50 bg-secondary/10 px-3 py-1 text-[11px]">
                    Secondary
                  </span>
                  <span className="rounded-full border border-accent/50 bg-accent/10 px-3 py-1 text-[11px]">
                    Accent
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5 border-t border-line px-5 py-3">
                {palette.swatches.map(swatch => (
                  <span
                    key={swatch.token}
                    className="flex items-center gap-1.5 rounded-full border border-line px-2 py-1 text-[10px] text-muted"
                    title={`${swatch.token} ${swatch.hex}`}
                  >
                    <span
                      className="h-3 w-3 rounded-full border border-black/10"
                      style={{ background: swatch.hex }}
                    />
                    <span className="font-mono">{swatch.hex}</span>
                  </span>
                ))}
              </div>
            </section>
          );
        })}
      </div>

      <p className="mt-8 text-xs text-muted">
        Applied as <code className="rounded bg-surface px-1.5 py-0.5 font-mono">data-theme</code> on{' '}
        <code className="rounded bg-surface px-1.5 py-0.5 font-mono">&lt;html&gt;</code>
        {saved ? ` · saved: ${saved}` : ' · nothing saved yet'} ·{' '}
        <Link href="/" className="underline decoration-line underline-offset-2 hover:text-ink">
          back to the landing page
        </Link>
      </p>
    </main>
  );
}
