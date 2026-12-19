'use client';

/**
 * The player.
 *
 * ── Two things this component refuses to do ───────────────────────────────
 *
 * 1. **Autoplay.** Browsers block it, and a run that suddenly makes noise is a
 *    bug from the person's side. The player is ready; pressing play is the
 *    person's decision.
 * 2. **Hide the escape hatch.** A YouTube iframe whose owner disabled embedding
 *    fails *silently* — no error event, just a black rectangle. So every embed
 *    carries a visible "Open on YouTube" link, and the thumbnail link is there
 *    before the iframe even loads.
 *
 * ── Why `youtube-nocookie` ────────────────────────────────────────────────
 *
 * The privacy-enhanced host sets no tracking cookie until playback starts. On a
 * surface that may be handed a lecture or a lullaby, that difference is worth
 * the extra couple of characters in the URL.
 */

import { useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, ListVideo, Play, SkipForward } from 'lucide-react';

import { cn } from '@/lib/utils';
import type { VideoItem } from '@/lib/agent/types';
import { embedSrc } from '@/lib/agent/media';

function Stop({ onStop }: { onStop?: () => void }) {
  if (!onStop) return null;
  return (
    <button
      type="button"
      onClick={onStop}
      className="rounded p-1 text-white/35 transition-colors hover:bg-white/10 hover:text-white/80"
      title="Clear the player"
    >
      <SkipForward className="size-3" />
    </button>
  );
}

/** One video: a thumbnail until asked, then the iframe. */
export function VideoEmbed({
  item,
  compact = false,
  onClose,
}: {
  item: VideoItem;
  compact?: boolean;
  onClose?: () => void;
}) {
  const [playing, setPlaying] = useState(!compact);
  const [loaded, setLoaded] = useState(false);

  return (
    <div className="overflow-hidden rounded-lg border border-white/10 bg-black/40">
      <div className="relative aspect-video w-full bg-black">
        {playing ? (
          <>
            <iframe
              key={item.videoId}
              src={embedSrc(item.videoId)}
              title={item.title}
              allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
              onLoad={() => setLoaded(true)}
              className="absolute inset-0 size-full border-0"
            />
            {!loaded ? (
              <div className="pointer-events-none absolute inset-0 grid place-items-center text-[10.5px] text-white/35">
                loading player…
              </div>
            ) : null}
          </>
        ) : (
          <button
            type="button"
            onClick={() => setPlaying(true)}
            className="group absolute inset-0 grid place-items-center"
            title={`Play ${item.title}`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- remote thumbnail, fixed size, no optimisation needed */}
            <img
              src={item.thumbnailUrl}
              alt=""
              className="absolute inset-0 size-full object-cover opacity-70 transition-opacity group-hover:opacity-90"
            />
            <span className="relative grid size-12 place-items-center rounded-full bg-black/60 ring-1 ring-white/25">
              <Play className="size-5 translate-x-[1px] text-white" />
            </span>
          </button>
        )}
      </div>

      <div className="flex items-start gap-2 px-2.5 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[11.5px] font-medium text-white/85">{item.title}</p>
          <p className="truncate text-[10px] text-white/35">{item.channel ?? 'YouTube'}</p>
        </div>
        <a
          href={item.watchUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-0.5 shrink-0 rounded p-1 text-white/35 transition-colors hover:bg-white/10 hover:text-white/80"
          title="Open on YouTube (use this if the player stays black)"
        >
          <ExternalLink className="size-3.5" />
        </a>
        <Stop onStop={onClose} />
      </div>
    </div>
  );
}

/**
 * A playlist: a running order with one video on screen.
 *
 * The queue is a list of choices, not a promise of gapless playback — YouTube's
 * iframe cannot tell us when a video ends without the JS API, and adding that API
 * to a page behind our CSP buys a whole category of bugs for a feature the person
 * can get by pressing Next. So "Next" is a button, and the reason each entry is in
 * the queue stays visible while it plays.
 */
export function PlaylistPlayer({
  title,
  items,
  onClose,
}: {
  title: string;
  items: VideoItem[];
  onClose?: () => void;
}) {
  const [index, setIndex] = useState(0);
  const current = items[Math.min(index, items.length - 1)];

  if (!current) return <p className="text-[11.5px] text-white/35">This playlist is empty.</p>;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5">
        <ListVideo className="size-3.5 text-fuchsia-300" />
        <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-white/80">{title}</span>
        <span className="shrink-0 font-mono text-[10px] text-white/30">
          {index + 1}/{items.length}
        </span>
        {onClose ? <Stop onStop={onClose} /> : null}
      </div>

      <VideoEmbed item={current} />

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setIndex(value => Math.max(0, value - 1))}
          disabled={index === 0}
          className="rounded border border-white/10 p-1 text-white/50 transition-colors hover:text-white/90 disabled:opacity-30"
          title="Previous"
        >
          <ChevronLeft className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setIndex(value => Math.min(items.length - 1, value + 1))}
          disabled={index >= items.length - 1}
          className="flex items-center gap-1 rounded border border-white/10 px-2 py-1 text-[10.5px] text-white/60 transition-colors hover:border-fuchsia-400/30 hover:text-white/90 disabled:opacity-30"
        >
          Next <ChevronRight className="size-3" />
        </button>
        <span className="ml-auto truncate text-[9.5px] text-white/25">{items.length} in the queue</span>
      </div>

      <ol className="max-h-44 space-y-0.5 overflow-auto">
        {items.map((item, position) => (
          <li key={item.videoId}>
            <button
              type="button"
              onClick={() => setIndex(position)}
              className={cn(
                'flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-[10.5px] transition-colors',
                position === index ? 'bg-white/8 text-white/85' : 'text-white/45 hover:bg-white/5',
              )}
            >
              <span className="w-4 shrink-0 text-right font-mono text-[9.5px] text-white/25">{position + 1}</span>
              <span className="min-w-0 flex-1 truncate">{item.title}</span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
