'use client';

/**
 * NewsWidget — the headlines behind a news answer, as cards.
 *
 * A news reply is a summary, and a summary is hard to act on: what a reader
 * wants next is the list itself — what was published, by whom, how long ago,
 * and a way to open it. The backend sends that list as structured data (see
 * `server/core/news-digest.ts` and `lib/chat-news.ts`), so this component only
 * lays it out.
 *
 * Details that matter:
 *   • undated items show no time at all — "just now" on a story with an unknown
 *     date is a lie the reader cannot check
 *   • every row is a real anchor with `rel="noopener noreferrer"`; the whole
 *     card is the link, so the tap target is the card, not a 12px favicon
 *   • the favicon is decoration (`alt=""`), and a blocked one falls back to a
 *     letter avatar, exactly like the citations list
 */

// React is imported explicitly: the widget is rendered in vitest's classic JSX
// transform too (see news-events-widget.test.tsx).
import React, {useMemo, useState} from 'react';
import {Newspaper} from 'lucide-react';
import {cn} from '@/lib/utils';
import {faviconUrl, hostOf, sourceInitial} from '@/lib/chat-sources';
import {newsAge} from '@/lib/chat-news';
import type {MessageNewsItem} from '@/lib/types';

interface NewsWidgetProps {
  items: MessageNewsItem[];
  /** The query the headlines were found for, when known. */
  query?: string;
  /** When the digest was built, so ages stay honest on a re-render. */
  fetchedAt?: string;
  className?: string;
}

function PublisherMark({url}: {url: string}) {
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
    // A 16px third-party icon: next/image would proxy and cache it for no gain.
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

export function NewsWidget({items, query, fetchedAt, className}: NewsWidgetProps) {
  // Ages are measured from when the digest was fetched, not from every render:
  // a reopened chat should say "3h ago" about the story, not about itself.
  const asOf = useMemo(() => {
    const parsed = fetchedAt ? Date.parse(fetchedAt) : NaN;
    return Number.isFinite(parsed) ? parsed : Date.now();
  }, [fetchedAt]);

  if (!items?.length) return null;

  return (
    <section
      className={cn(
        'news-widget not-prose my-3 overflow-hidden rounded-2xl border border-border/70 bg-card/70 shadow-sm',
        className,
      )}
      aria-label="News headlines"
    >
      <header className="flex items-center gap-2 border-b border-border/60 px-4 py-2.5">
        <Newspaper className="h-4 w-4 text-primary" aria-hidden="true" />
        <p className="text-xs font-semibold text-foreground">News</p>
        <span className="text-[11px] text-muted-foreground">
          {items.length} {items.length === 1 ? 'headline' : 'headlines'}
          {query ? ` · ${query.length > 48 ? `${query.slice(0, 48)}…` : query}` : ''}
        </span>
      </header>

      <ul className="divide-y divide-border/50">
        {items.map(item => {
          const age = newsAge(item.publishedAt, asOf);
          const publisher = item.publisher || hostOf(item.url);
          return (
            <li key={item.url}>
              <a
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                className="group flex items-start gap-3 px-4 py-2.5 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="mt-0.5">
                  <PublisherMark url={item.url} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium leading-snug text-foreground group-hover:underline">
                    {item.title}
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-muted-foreground">
                    <span className="truncate">{publisher}</span>
                    {age ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{age}</span>
                      </>
                    ) : null}
                  </span>
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
