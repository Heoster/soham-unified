'use client';

/**
 * VideoCard — SOHAM playing a video inside the chat.
 *
 * Built for the fact that a YouTube embed can fail without telling anyone: an
 * embedding-disabled video shows "Video unavailable" inside the frame and no
 * event fires on this side. So the card is designed around a visible way out:
 *
 *   • a thumbnail behind the player while it loads, so it never looks broken
 *   • the video title and channel under the player
 *   • an always-visible "Open on YouTube" button — the real fallback
 *   • "Not this one? Next" swaps to the next of the five candidates the
 *     backend already found, with no extra request
 *   • a candidate strip for picking any of them in one tap
 *
 * Unmuted autoplay is blocked without a user gesture on every browser, so when
 * the request did not come from a tap the card shows a play overlay that
 * starts playback on one click instead of pretending to play.
 */

import {useEffect, useMemo, useRef, useState} from 'react';
import {
  ExternalLink,
  Loader2,
  Play,
  RotateCcw,
  Search,
  SkipForward,
  Volume2,
  AlertTriangle,
  ChevronDown,
} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';
import {
  activeVideo,
  canEmbed,
  channelFor,
  embedUrlFor,
  formatDuration,
  formatViewCount,
  thumbnailUrlFor,
  videoTitleFor,
  watchUrlFor,
  youtubeSearchUrl,
  type VideoPlayback,
} from '@/lib/chat-video';
import {isVaguePlayQuery} from '@/lib/chat-video-query';
import {playbackIdentity, shouldResetCard} from '@/lib/video-playback-identity';
import {
  initialPlaybackState,
  requestUnmute,
  shouldAdoptSound,
  hasStickyActivation,
  shouldOfferSound,
} from '@/lib/video-playback-policy';

export type VideoCardState = 'loading' | 'ready' | 'failed';

interface VideoCardProps {
  playback: VideoPlayback | null;
  /** Searching for the video — no result yet. */
  state: VideoCardState;
  /** The search text, shown while loading and in the failure state. */
  query: string;
  /**
   * The request came from a tap (a suggestion chip, a voice button). A tap is
   * the user gesture that lets the browser autoplay with sound.
   */
  userGesture?: boolean;
  /** Failure state retry. */
  onRetry?: () => void;
  /** The retry is in flight. */
  retrying?: boolean;
  /**
   * Mount the player straight away.
   *
   * True for the card of a reply that was just asked for — the user is
   * waiting for it. False for a card read back from history: a video should
   * never start on its own while scrolling an old conversation, so the poster
   * waits for one tap, and that tap also carries sound permission.
   */
  autoPlay?: boolean;
  className?: string;
}

export function VideoCard({
  playback,
  state,
  query,
  userGesture = false,
  onRetry,
  retrying = false,
  autoPlay = true,
  className,
}: VideoCardProps) {
  const [index, setIndex] = useState(0);
  /**
   * Sound, on by default wherever the browser will allow it.
   *
   * The rule that matters is the browser's, not ours: audible autoplay is
   * blocked unless the page has permission. So instead of guessing — which is
   * what once produced a video stuck on a frozen poster — the card asks
   * `navigator.getAutoplayPolicy()` and starts with sound only when the answer
   * is a definite yes.
   *
   * That covers Chromium, where the policy is readable. On Safari and Firefox it
   * is not, so the card starts muted (playback guaranteed) and unmutes itself on
   * the user's first interaction with the page. Either way the user ends up
   * hearing the video without hunting for a button; the difference is only
   * whether sound is there from the first frame.
   *
   * Initialised lazily rather than in an effect: the embed URL is built from
   * this value on the very first render, and correcting it afterwards would
   * change the iframe key and reload the player.
   */
  /*
   * Always starts `true`, and no longer consults `autoplayPermission()`.
   *
   * The probe answers for media elements on OUR page; this player is a
   * cross-origin YouTube iframe whose autoplay gate it cannot see. Using it to
   * start unmuted is what put a still poster in the chat, so the initial state
   * is now the one thing that is certainly true: the frame starts muted, plays,
   * and has its sound raised in place a moment later.
   */
  const [muted, setMuted] = useState(true);
  /**
   * The mute flag the current frame was BUILT with.
   *
   * Distinct from `muted` on purpose, and the distinction is load-bearing:
   * `muted` drives the UI and may change at any time, but the embed URL is the
   * iframe's React key — so letting `muted` reach the URL means every unmute
   * rebuilds the player and jumps playback back to 0:00. That is exactly the
   * restart bug this card was fixed for, and the auto-unmute below would have
   * reintroduced it.
   *
   * So the URL is built from this value only, and it changes only when a new
   * video (or a deliberate re-mute) means a new frame is wanted anyway.
   */
  const [embedMuted, setEmbedMuted] = useState(muted);
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [showAll, setShowAll] = useState(false);
  /**
   * The oEmbed pre-check. `null` = still checking. A video YouTube refuses to
   * embed (private, age-restricted, embedding off) is skipped entirely, so a
   * dead frame never sits in the chat. It is only a pre-check: the check can
   * pass and the browser still block the frame, which is exactly why the
   * "Open on YouTube" button is always visible.
   */
  const [embedAllowed, setEmbedAllowed] = useState<boolean | null>(null);
  /** A history card starts on its poster; the first tap starts playback. */
  const [started, setStarted] = useState(autoPlay);

  /**
   * Reset only when the VIDEO changes.
   *
   * This effect used to also depend on `userGesture` and `autoPlay`. Both flip
   * on their own: `autoPlay` goes false once the card stops being "live", and
   * both are recomputed when the same video is handed from the composer dock
   * to the finished message. Every one of those flips ran this reset, which set
   * `started` back to `autoPlay` and changed the iframe — killing a playing
   * video and starting it again at 0:00.
   *
   * The dependency is now the playback identity (the video id, plus the search
   * that produced it) held in a ref, so a prop change is not a video change.
   * See `lib/video-playback-identity.ts` for why `at` stays out of the key.
   */
  const identity = playbackIdentity(playback);
  const previousIdentity = useRef(identity);
  /** The player, so sound can be turned on without rebuilding the frame. */
  const frameRef = useRef<HTMLIFrameElement>(null);
  /**
   * The frame fired `onLoad` but has been sitting there without a press.
   *
   * `onLoad` on a cross-origin iframe means the document started loading — not
   * that a video is playing. A frame that YouTube refuses to play (embedding
   * restricted for this referrer, an age gate, a network filter) also fires
   * `onLoad` and then shows its own poster, which is a static picture. There is
   * no way to ask it what happened, so this only tracks "has not been touched",
   * and the card states the way out instead of pretending.
   */
  const [idleSinceLoad, setIdleSinceLoad] = useState(false);
  useEffect(() => {
    if (!shouldResetCard(previousIdentity.current, identity)) return;
    previousIdentity.current = identity;
    /*
     * No permission argument: `initialPlaybackState` always starts muted now,
     * because the browser's answer is about our page's media elements and says
     * nothing about the cross-origin frame that actually plays. See
     * lib/video-playback-policy.ts.
     */
    const start = initialPlaybackState({userGesture, autoPlay});
    setIndex(0);
    setFrameLoaded(false);
    setMuted(start.muted);
    setEmbedMuted(start.muted);
    setStarted(start.started);
    // `userGesture` and `autoPlay` are read but deliberately not depended on:
    // they describe the current card, not a new video.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity]);

  /**
   * Turn sound on.
   *
   * Deliberately does NOT change `muted` unless the frame is unavailable: that
   * state is in the embed URL, so flipping it would rebuild the iframe and
   * restart the video. The live player is unmuted over postMessage instead, and
   * `muted` is only updated when there is no frame to talk to — a history card
   * that has not started yet, where the next frame is created anyway.
   */
  const enableSound = () => {
    // The frame, if there is one, needs telling directly — it is a separate
    // document and does not read React state. `setMuted` afterwards is safe now
    // that `muted` no longer feeds the embed URL: it only updates the UI and
    // hides the sound affordance, and never rebuilds the player.
    if (frameRef.current) requestUnmute(frameRef.current);
    setMuted(false);
  };

  /**
   * Adopt sound as soon as the browser will permit it.
   *
   * This is what makes the audio "always on" in practice. A muted player is
   * unmuted the first time the user interacts with the page — typing in the
   * composer, tapping a suggestion, scrolling the list — because that
   * interaction is what grants the permission the browser was withholding.
   *
   * The listeners are passive and one-shot, and they are removed as soon as
   * sound is on. `pointerdown` and `keydown` cover mouse, touch and keyboard;
   * a scroll counts too, since momentum scrolling is a user gesture on mobile.
   *
   * Not attached for a history card that has not been started: silently
   * unmuting a video the user never asked to play, just because they scrolled an
   * old conversation, would be a worse bug than the one this fixes.
   */
  useEffect(() => {
    if (!shouldAdoptSound(muted, started)) return;
    /*
     * No early return on a missing frame.
     *
     * The listener must be armed as soon as the video is started and muted,
     * whether or not the iframe has mounted yet. Returning here when
     * `frameRef.current` was null is what left the video silent for anyone who
     * had already used their one interaction before the frame appeared: the
     * effect ran once, bailed, and no event ever fired again to re-run it.
     *
     * `adopt` re-reads the ref at the moment it runs, so it talks to whatever
     * frame exists by then.
     */
    const adopt = () => {
      if (!frameRef.current) return;
      requestUnmute(frameRef.current);
      setMuted(false);
    };

    /*
     * ── Try immediately, then keep trying on interaction ─────────────────────
     *
     * Asking straight away is the "sound on by default" part. The request that
     * produced this video — a typed question, a chip, a voice command — is
     * already a user activation on this page, and Chromium's sticky activation
     * survives across the async gap while the search runs. So by the time the
     * frame mounts there is often permission already, and no interaction is
     * needed to take the audio.
     *
     * If there is no permission yet, YouTube's frame simply stays muted and the
     * command is ignored. The listeners below then cover the other case: the
     * first thing the user does anywhere on the page grants it, and that same
     * touch unmutes a video already playing.
     *
     * The attempt is deferred by one frame so the iframe has actually mounted and
     * `frameRef.current` is populated — an effect that ran first would see null.
     */
    let cancelled = false;
    const raf = requestAnimationFrame(() => {
      if (cancelled) return;
      /*
       * Only attempt this when the page genuinely has sticky activation.
       *
       * Calling `setMuted(false)` on a hope would hide the "Tap for sound"
       * affordance the moment the frame mounted, when in the common case
       * YouTube ignored the command — leaving a silent video with no visible way
       * to fix it. That is worse than the bug it would be fixing.
       *
       * With activation confirmed, the attempt is very likely to land, and if it
       * somehow does not, the in-player volume control and the figcaption button
       * are both still there.
       */
      if (!hasStickyActivation()) return;
      adopt();
    });

    const events: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'touchstart',
      'wheel',
    ];
    for (const event of events) {
      window.addEventListener(event, adopt, {once: true, passive: true});
    }
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      for (const event of events) window.removeEventListener(event, adopt);
    };
  }, [muted, started]);

  /**
   * Move to another candidate and play it.
   *
   * Muted, for the same reason as everywhere else: this creates a new frame, and
   * a new frame that asks to autoplay with sound is refused. The user can raise
   * the volume from the corner button once it is playing.
   */
  const pick = (nextIndex: number) => {
    setFrameLoaded(false);
    setIndex(nextIndex);
    setMuted(false);
    setEmbedMuted(true);
    setStarted(true);
  };

  const candidates = useMemo(() => playback?.candidates ?? [], [playback]);
  const video = useMemo(
    () => candidates[index] ?? activeVideo(playback) ?? null,
    [candidates, index, playback],
  );

  const watchUrl = watchUrlFor(video);
  const thumbnail = thumbnailUrlFor(video);
  const title = videoTitleFor(video);
  const channel = channelFor(video);
  const duration = formatDuration(video?.duration);
  const views = formatViewCount(video?.viewCount);
  /*
   * No `origin`: it is `undefined` on the server and a real string after
   * hydration, so including it changed the iframe key the moment the page
   * mounted. See `embedUrlFor` — this string is the key, and a key change is a
   * video that starts over.
   *
   * `muted` also stays in the URL, but it now only ever describes the START
   * state (always muted). Turning sound ON goes through postMessage — see
   * `enableSound` — because a URL change would rebuild the frame and restart
   * the video from the beginning.
   */
  const embedUrl = useMemo(
    () => (video ? embedUrlFor(video, {autoplay: true, mute: embedMuted}) : null),
    [video, embedMuted],
  );

  // Ask YouTube whether this one can be embedded, once per video.
  useEffect(() => {
    if (state !== 'ready' || !video) {
      setEmbedAllowed(null);
      return;
    }
    const watch = watchUrlFor(video);
    if (!watch) {
      setEmbedAllowed(null);
      return;
    }
    const controller = new AbortController();
    setEmbedAllowed(null);
    void canEmbed(watch, controller.signal).then(allowed => {
      if (!controller.signal.aborted) setEmbedAllowed(allowed);
    });
    return () => controller.abort();
  }, [state, video]);

  // ── Loading: the search is still running (3–15 s is normal) ────────────────
  if (state === 'loading') {
    return (
      <div className={cn('video-card not-prose my-3 overflow-hidden rounded-2xl border border-border/70 bg-card/70 shadow-sm', className)}>
        <div className="relative aspect-video w-full overflow-hidden bg-muted/50">
          <div className="video-card-skeleton absolute inset-0" aria-hidden="true" />
          <div className="relative flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-background/80 shadow-sm">
              <Search className="h-5 w-5 animate-pulse text-primary" aria-hidden="true" />
            </span>
            <p className="text-sm font-semibold text-foreground">
              Finding: <span className="text-primary">{query || 'a video'}</span>…
            </p>
            <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              Searching YouTube and checking the best match
            </p>
          </div>
        </div>
      </div>
    );
  }

  // ── Failure: nothing playable ──────────────────────────────────────────────
  if (state === 'failed' || !playback?.ok || (!embedUrl && !watchUrl)) {
    return (
      <div
        className={cn(
          'video-card not-prose my-3 overflow-hidden rounded-2xl border border-amber-500/30 bg-amber-500/[0.06] shadow-sm',
          className,
        )}
        role="status"
      >
        <div className="flex items-start gap-3 p-4">
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-foreground">
              {playback?.message ||
                (query.trim() ? `Couldn't load “${query}” here` : 'No video to show')}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {/* Only claim the search "came back empty" when it actually ran.
                  Without a query there was no search to blame.

                  A vague reference is worth naming as such. "Couldn't load my
                  favorite song" is not a bug the user can retry their way out
                  of — YouTube has no video for that phrase, and it never will.
                  Telling them where to save the answer is the actual fix. */}
              {isVaguePlayQuery(query)
                ? 'A phrase like this can only be searched literally. Save it under Settings → Memory as “favourite song is …”, and SOHAM will look up the right one.'
                : query.trim()
                  ? 'This video could not be loaded inside the chat. You can retry, or open it on YouTube.'
                  : 'A video was not loaded for this reply. You can search YouTube directly.'}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {onRetry && query.trim() && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="h-11 gap-1.5 touch-manipulation sm:h-8"
                  onClick={onRetry}
                  disabled={retrying}
                >
                  {retrying ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {retrying ? 'Searching…' : 'Retry'}
                </Button>
              )}
              <Button asChild size="sm" variant="outline" className="h-11 gap-1.5 touch-manipulation sm:h-8">
                <a
                  href={youtubeSearchUrl(query.trim() || 'video')}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                  Search on YouTube
                </a>
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ── Ready: the player ─────────────────────────────────────────────────────
  const hasMore = candidates.length > 1;
  /*
   * Offer sound only once something is playing. Before the frame loads there is
   * nothing to unmute, and a button over a loading poster is just noise.
   */
  const needsTap = shouldOfferSound(muted, frameLoaded);

  return (
    <figure
      className={cn(
        'video-card not-prose my-3 w-full overflow-hidden rounded-2xl border border-border/70 bg-card/80 shadow-sm',
        className,
      )}
    >
      <div className="relative aspect-video w-full bg-black">
        {/* Poster behind the frame: while the player loads, and forever if the
            browser refuses the embed, the card still shows the video. */}
        {thumbnail && !frameLoaded && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={thumbnail}
            alt=""
            aria-hidden="true"
            className="absolute inset-0 h-full w-full scale-105 object-cover blur-[1px]"
            referrerPolicy="no-referrer"
          />
        )}

        {embedAllowed === false ? (
          <button
            type="button"
            onClick={() =>
              window.open(watchUrl ?? youtubeSearchUrl(query), '_blank', 'noopener,noreferrer')
            }
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/70 text-white"
          >
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/90 text-black">
              <Play className="ml-1 h-6 w-6 fill-current" aria-hidden="true" />
            </span>
            <span className="px-6 text-center text-sm font-semibold">
              This video can&apos;t be embedded — open it on YouTube
            </span>
          </button>
        ) : embedUrl && started ? (
          <iframe
            ref={frameRef}
            key={embedUrl}
            src={embedUrl}
            title={title}
            className={cn('absolute inset-0 h-full w-full', frameLoaded ? 'opacity-100' : 'opacity-0')}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            loading="lazy"
            onLoad={() => {
              setFrameLoaded(true);
              setIdleSinceLoad(true);
            }}
            onPointerDown={() => setIdleSinceLoad(false)}
          />
        ) : (
          thumbnail && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={thumbnail} alt={title} className="absolute inset-0 h-full w-full object-cover" />
          )
        )}

        {/* Muted autoplay always starts — it is the only kind browsers allow.
            Sound is raised afterwards, either through the corner button or the
            player's own controls, so the video is never hidden behind a
            full-frame curtain asking for permission to make noise. */}
        {/* A card from history: the video is here, one tap starts it. */}
        {!started && embedAllowed !== false && (
          <button
            type="button"
            onClick={() => {
              /*
               * Start muted, then let the user raise the volume.
               *
               * Tapping a poster is a gesture, but it is a gesture on THIS page,
               * not on the player that does not exist yet — the frame is created
               * by this very click. Browsers scope autoplay permission to the
               * latter, so asking for sound here produces a frame that loads and
               * refuses to play: a still poster, which is the bug this card is
               * being fixed for.
               */
              setStarted(true);
            }}
            className="group absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/25 transition-colors hover:bg-black/35"
            aria-label={`Play ${title}`}
          >
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-white/90 text-black shadow-lg transition-transform group-hover:scale-105">
              <Play className="ml-1 h-7 w-7 fill-current" aria-hidden="true" />
            </span>
            <span className="rounded-full bg-black/60 px-3 py-1 text-xs font-medium text-white">
              Play · {duration ? `${duration} · ` : ''}YouTube
            </span>
          </button>
        )}

        {/*
          * The frame loaded and nobody has interacted with it. That is either a
          * video that is about to play, or one YouTube has silently declined to
          * play — indistinguishable from out here. Rather than leave the user
          * looking at a picture and wondering, the "Open on YouTube" route is
          * surfaced IN the frame area, where they are already looking.
          */}
        {idleSinceLoad && embedAllowed !== false && started && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-end p-2">
            <a
              href={watchUrl ?? youtubeSearchUrl(query)}
              target="_blank"
              rel="noopener noreferrer"
              className="pointer-events-auto flex items-center gap-1.5 rounded-full bg-black/70 px-3 py-1.5 text-[11px] font-semibold text-white shadow-lg transition-colors hover:bg-black/85"
            >
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
              Not playing? Open on YouTube
            </a>
          </div>
        )}

        {needsTap && frameLoaded && embedAllowed !== false && (
          <button
            type="button"
            onClick={enableSound}
            className="absolute bottom-3 left-3 z-10 flex items-center gap-1.5 rounded-full bg-black/70 px-3 py-1.5 text-xs font-semibold text-white shadow-lg transition-colors hover:bg-black/85"
            aria-label={`Turn on sound for ${title}`}
          >
            <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
            Tap for sound
          </button>
        )}
      </div>

      {/* Title, channel, and the way out of a silently blocked embed. */}
      <figcaption className="space-y-2 border-t border-border/50 px-3 py-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="line-clamp-2 text-sm font-semibold leading-snug text-foreground">{title}</p>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
              {channel && <span className="truncate">{channel}</span>}
              {duration && <span>· {duration}</span>}
              {views && <span>· {views}</span>}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              asChild
              size="sm"
              variant="secondary"
              className="h-11 gap-1.5 px-2.5 text-xs touch-manipulation sm:h-8"
            >
              <a
                href={watchUrl ?? youtubeSearchUrl(query)}
                target="_blank"
                rel="noopener noreferrer"
                title="Watch on YouTube — use this if the player does not start"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Open on YouTube</span>
                <span className="sm:hidden">YouTube</span>
              </a>
            </Button>
          </div>
        </div>

        {(hasMore || muted) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {needsTap && frameLoaded && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 gap-1.5 px-2 text-[11px]"
                onClick={enableSound}
              >
                <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                Sound on
              </Button>
            )}
            {hasMore && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 gap-1.5 px-2 text-[11px]"
                  onClick={() => pick((index + 1) % candidates.length)}
                >
                  <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                  Not this one? Next
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 gap-1.5 px-2 text-[11px]"
                  onClick={() => setShowAll(previous => !previous)}
                  aria-expanded={showAll}
                >
                  <ChevronDown
                    className={cn('h-3.5 w-3.5 transition-transform', showAll && 'rotate-180')}
                    aria-hidden="true"
                  />
                  {candidates.length - 1} more
                </Button>
                <span className="ml-auto text-[10px] tabular-nums text-muted-foreground">
                  {index + 1} / {candidates.length}
                </span>
              </>
            )}
          </div>
        )}

        {/* One-tap switching to any candidate the backend found. */}
        {showAll && hasMore && (
          <ul className="grid grid-cols-2 gap-1.5 pt-1 sm:grid-cols-4">
            {candidates.map((candidate, position) => {
              const thumb = thumbnailUrlFor(candidate);
              return (
                <li key={candidate.videoId ?? `${candidate.title}-${position}`}>
                  <button
                    type="button"
                    onClick={() => pick(position)}
                    className={cn(
                      'group block w-full overflow-hidden rounded-lg border text-left transition-colors',
                      position === index
                        ? 'border-primary/60 ring-1 ring-primary/30'
                        : 'border-border/60 hover:border-primary/40',
                    )}
                    aria-pressed={position === index}
                    title={videoTitleFor(candidate)}
                  >
                    <span className="relative block aspect-video w-full overflow-hidden bg-muted">
                      {thumb ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={thumb}
                          alt=""
                          className="h-full w-full object-cover transition-transform group-hover:scale-105"
                          loading="lazy"
                          referrerPolicy="no-referrer"
                        />
                      ) : null}
                      <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-1.5 pb-1 pt-3 text-[9px] font-medium leading-tight text-white line-clamp-2">
                        {videoTitleFor(candidate)}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </figcaption>
    </figure>
  );
}

export default VideoCard;
