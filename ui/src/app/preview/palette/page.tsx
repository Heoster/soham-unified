import type { Metadata } from 'next';
import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';

import { BRAND_PALETTES, contrastRatio, weakestPair, type BrandPalette } from '@/lib/brand-palettes';
import { ThemeToggle } from '@/components/theme-toggle';

export const metadata: Metadata = {
  title: 'Brand palettes · SOHAM preview',
  robots: { index: false, follow: false },
};

/** The palette that was in the app before the trio. Shown for comparison. */
const OLD = [
  { label: 'White / slate surfaces', hex: '#FFFFFF', share: 72 },
  { label: 'Slate text & borders', hex: '#0F1729', share: 17 },
  { label: 'Blue primary', hex: '#2A6DF4', share: 7 },
  { label: 'Violet gradient partner', hex: '#7C3BED', share: 3 },
  { label: 'Status & data series', hex: '#F04242', share: 1 },
];

function SwatchRow({ hex, label, share, note }: { hex: string; label: string; share: number; note?: string }) {
  return (
    <div className="flex items-start gap-3 py-1.5">
      <span
        className="mt-0.5 h-7 w-7 shrink-0 rounded-lg border border-black/10 shadow-sm dark:border-white/15"
        style={{ background: hex }}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate text-[13px] font-medium text-foreground">{label}</span>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
            {hex} · {share}%
          </span>
        </div>
        {note && <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{note}</p>}
      </div>
    </div>
  );
}

function ShareBar({ palette }: { palette: BrandPalette }) {
  return (
    <div className="flex h-2 w-full overflow-hidden rounded-full border border-black/5 dark:border-white/10">
      {palette.roles.map(role => (
        <span
          key={role.role}
          title={`${role.role} · ${role.share}%`}
          style={{ background: role.hex, width: `${role.share}%` }}
        />
      ))}
    </div>
  );
}

function PaletteCard({ palette }: { palette: BrandPalette }) {
  const roles = Object.fromEntries(palette.roles.map(role => [role.role, role.hex]));
  const worst = weakestPair(palette);

  return (
    <article className="flex flex-col gap-4 rounded-2xl border border-border/70 bg-card/70 p-4 shadow-sm">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-foreground">{palette.name}</h2>
          <p className="mt-1 text-[12px] leading-5 text-muted-foreground">{palette.story}</p>
        </div>
        <span className="shrink-0 rounded-full border border-border/70 px-2 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">
          {palette.mode}
        </span>
      </header>

      <ShareBar palette={palette} />

      {/* A real fragment of interface, painted with the palette itself. */}
      <div
        className="rounded-xl border p-3"
        style={{ background: roles.surface, borderColor: `${roles.ink}1f` }}
      >
        <div className="flex items-center justify-between gap-2">
          <span style={{ color: roles.ink, fontSize: 13, fontWeight: 600 }}>Ask SOHAM</span>
          <span
            className="rounded-full px-2 py-0.5 text-[10px] font-medium"
            style={{ background: roles.accent, color: contrastRatio('#FFFFFF', roles.accent) >= 4.5 ? '#FFFFFF' : '#101010' }}
          >
            live
          </span>
        </div>
        <p style={{ color: roles.muted, fontSize: 11, marginTop: 4 }}>
          Muted captions must stay readable on the tinted panel.
        </p>
        <div className="mt-3 flex items-center gap-2">
          <span
            className="rounded-lg px-3 py-1.5 text-[11px] font-semibold"
            style={{
              background: roles.primary,
              color: contrastRatio('#FFFFFF', roles.primary) >= 4.5 ? '#FFFFFF' : '#101010',
            }}
          >
            Send
          </span>
          <span
            className="rounded-md px-2 py-1 text-[11px]"
            style={{ background: roles['surface-alt'], color: roles.ink }}
          >
            secondary
          </span>
          <span className="ml-auto inline-flex items-center gap-1.5 text-[10px]" style={{ color: roles.muted }}>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: roles.signal }} />
            signal
          </span>
        </div>
      </div>

      <div className="divide-y divide-border/50">
        {palette.roles.map(role => (
          <SwatchRow key={role.role} hex={role.hex} label={role.role} share={role.share} note={role.note} />
        ))}
      </div>

      <footer className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-3 text-[11px] text-muted-foreground">
        {palette.pairs.map(pair => {
          const ratio = contrastRatio(pair.fg, pair.bg);
          return (
            <span key={pair.label} className="inline-flex items-center gap-1">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ background: ratio >= pair.min ? roles.signal : roles.signal }}
              />
              {pair.label}: <span className="font-mono text-foreground">{ratio.toFixed(2)}</span>
            </span>
          );
        })}
        <span className="ml-auto font-mono">
          weakest {worst.ratio.toFixed(2)} (min {worst.min})
        </span>
      </footer>
    </article>
  );
}

export default function PalettePreviewPage() {
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
      <div className="mb-6 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Link
            href="/preview"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition hover:bg-muted hover:text-foreground"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Preview
          </Link>
          <span className="h-4 w-px bg-border" aria-hidden="true" />
          <h1 className="text-sm font-medium">Brand palettes</h1>
        </div>
        <ThemeToggle />
      </div>

      <p className="max-w-2xl text-[13px] leading-6 text-muted-foreground">
        Ten complete colour systems, each with the shares it would occupy on a real screen. Every pair below is
        asserted at build time — <span className="font-mono text-[12px]">brand-palettes.test.ts</span> fails if any
        label drops under 4.5:1, and every palette is required to be dominated by a surface rather than an accent.
      </p>

      <section className="mt-6 rounded-2xl border border-border/70 bg-muted/30 p-4">
        <h2 className="text-xs uppercase tracking-wider text-muted-foreground">Before — the palette that shipped</h2>
        <div className="mt-3 flex overflow-hidden rounded-lg border border-black/5 dark:border-white/10">
          {OLD.map(item => (
            <span key={item.label} title={`${item.label} · ${item.share}%`} style={{ background: item.hex, width: `${item.share}%` }} className="h-6" />
          ))}
        </div>
        <div className="mt-3 grid gap-x-6 gap-y-1 sm:grid-cols-2">
          {OLD.map(item => (
            <div key={item.label} className="flex items-baseline justify-between gap-2 text-[12px]">
              <span className="text-foreground">{item.label}</span>
              <span className="font-mono text-[11px] text-muted-foreground">
                {item.hex} · {item.share}%
              </span>
            </div>
          ))}
        </div>
      </section>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        {BRAND_PALETTES.map(palette => (
          <PaletteCard key={palette.id} palette={palette} />
        ))}
      </div>
    </main>
  );
}
