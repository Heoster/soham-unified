'use client';

/**
 * SourcesList — the citations under an answer.
 *
 * Collapsed by default: a slim "Sources · 3" line with a chevron. Research
 * answers are read for their prose, and a permanent wall of links competes with
 * it. Expanding gives a numbered list, one line per source, each row a real
 * anchor.
 *
 * Notes on the details:
 *   • rows are `<a>` with `rel="noopener noreferrer"` — every outbound link
 *     leaves the app, so nothing may reach back through `window.opener`
 *   • the favicon is decoration; it is `alt=""` and a failed load falls back to
 *     a letter avatar, so a blocked favicon never leaves a gap
 *   • the count in the toggle is the number of *citable* sources, which is not
 *     necessarily what the message carries — `play_video` rows are filtered out
 *     because the video card already represents them
 */

import {useMemo, useState} from 'react';
import {ChevronDown, ExternalLink} from 'lucide-react';
import {cn} from '@/lib/utils';
import {citableSources, faviconUrl, hostOf, sourceInitial} from '@/lib/chat-sources';
import type {MessageSource} from '@/lib/types';

interface SourcesListProps {
  sources: MessageSource[] | undefined;
  className?: string;
}

function Favicon({url}: {url: string}) {
  const [failed, setFailed] = useState(false);
  const src = faviconUrl(url);
  const initial = sourceInitial(url);

  if (!src || failed) {
    return (
      <span
        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] bg-muted text-[9px] font-bold uppercase text-muted-foreground"
        aria-hidden="true"
      >
        {initial}
      </span>
    );
  }

  return (
    // A plain img, not next/image: these are 16px third-party icons that Next
    // would proxy and cache for no benefit.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      width={16}
      height={16}
      loading="lazy"
      decoding="async"
      className="h-4 w-4 shrink-0 rounded-[4px]"
      onError={() => setFailed(true)}
    />
  );
}

export function SourcesList({sources, className}: SourcesListProps) {
  const rows = useMemo(() => citableSources(sources), [sources]);
  const [open, setOpen] = useState(false);

  if (rows.length === 0) return null;

  return (
    <div className={cn('not-prose mt-4', className)}>
      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        aria-expanded={open}
        className="group/sources flex min-h-[44px] items-center gap-1.5 rounded-md py-1 font-mono text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:min-h-0"
      >
        <ChevronDown
          className={cn('h-3.5 w-3.5 transition-transform duration-[160ms]', open && 'rotate-180')}
          aria-hidden="true"
        />
        Sources
        <span className="text-muted-foreground/70">· {rows.length}</span>
      </button>

      {open && (
        <ol className="mt-2 space-y-1">
          {rows.map((source, index) => {
            const host = hostOf(source.url);
            return (
              <li key={`${source.url}-${index}`}>
                <a
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group/row flex min-h-[44px] items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-accent-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background sm:min-h-0"
                >
                  <span
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft font-mono text-[10px] font-semibold text-primary"
                    aria-hidden="true"
                  >
                    {index + 1}
                  </span>
                  <Favicon url={source.url} />
                  <span className="min-w-0 flex-1 truncate text-[13px] text-foreground/90 group-hover/row:text-foreground">
                    {source.title}
                  </span>
                  <span className="hidden shrink-0 font-mono text-[11px] text-muted-foreground sm:inline">
                    {host}
                  </span>
                  <ExternalLink
                    className="h-3 w-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100"
                    aria-hidden="true"
                  />
                </a>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
