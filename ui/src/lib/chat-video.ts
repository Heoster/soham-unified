/**
 * Video playback in the chat.
 *
 * SOHAM's backend answers a "play …" request with a video search: the one it
 * picked plus four backups, and it says so *before* the model has finished
 * writing, so the player can appear straight away instead of after a minute of
 * narration. This file turns that payload into something the UI can render,
 * and keeps the rules that make an embed trustworthy:
 *
 *   • an embed URL is always built here, never trusted from raw input
 *   • every card keeps a visible "Open on YouTube" link, because a blocked
 *     embed fails silently — no error event is fired cross-origin, so a link
 *     out is the only reliable fallback
 *   • an oEmbed check can be run first, so a video YouTube will refuse never
 *     leaves a dead frame in the chat
 *
 * Shapes handled (the backend may send a single video or a candidate list):
 *
 *   {type: 'play', ok: true,  query, video: {...}, candidates: [...]}
 *   {type: 'play', ok: false, query, message?}
 *   {type: 'done', toolsUsed: [{tool: 'play_video', ok, output, data}]}
 *
 * Plain TypeScript, no React — the same helpers serve the stream handler, the
 * message renderer and storage.
 */

import type {MessageVideo} from './types';

// ── Types ─────────────────────────────────────────────────────────────────────

/** One video the backend found. Only `videoId` is required. */
export interface VideoCandidate {
  videoId?: string;
  url?: string;
  watchUrl?: string;
  embedUrl?: string;
  title?: string;
  channel?: string;
  channelTitle?: string;
  author?: string;
  thumbnailUrl?: string;
  thumbnail?: string;
  duration?: string;
  description?: string;
  viewCount?: string | number;
}

/** The card as it is stored on a message and rendered in the chat. */
export interface VideoPlayback {
  /** The backend's search text, shown while the video is found. */
  query: string;
  /** False when nothing could be found or played. */
  ok: boolean;
  /** What was picked, if anything. */
  video: VideoCandidate | null;
  /** Backups, in the order the backend ranked them (0 = the pick). */
  candidates: VideoCandidate[];
  /** Index into `candidates` of the one on screen. */
  index: number;
  /** A human-readable reason for `ok: false`. */
  message?: string;
  /** When the card was created (ms), for "found in 6s" style hints. */
  at: number;
}

/** Anything the backend might send. Kept loose on purpose. */
export type RawVideoPayload = Record<string, unknown> | null | undefined;

// ── Building an embed URL ─────────────────────────────────────────────────────

const YOUTUBE_HOSTS = /^(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;

/** Pulls the 11-character id out of any YouTube URL form. */
export function videoIdFromUrl(url: string): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (!YOUTUBE_HOSTS.test(parsed.hostname)) return null;

  const host = parsed.hostname.replace(/^www\./i, '');
  if (host === 'youtu.be') {
    const id = parsed.pathname.split('/').filter(Boolean)[0];
    return isVideoId(id) ? id : null;
  }

  const fromQuery = parsed.searchParams.get('v');
  if (isVideoId(fromQuery)) return fromQuery;

  const segments = parsed.pathname.split('/').filter(Boolean);
  // /embed/<id>, /shorts/<id>, /live/<id>, /v/<id>
  if (segments.length >= 2 && ['embed', 'shorts', 'live', 'v', 'e'].includes(segments[0])) {
    return isVideoId(segments[1]) ? segments[1] : null;
  }
  return isVideoId(segments[0]) ? segments[0] : null;
}

export function isVideoId(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{11}$/.test(value);
}

/** The canonical watch page for a candidate. */
export function watchUrlFor(video: VideoCandidate | null | undefined): string | null {
  if (!video) return null;
  const explicit = (video.watchUrl ?? video.url ?? '').trim();
  if (explicit && /^https?:\/\//i.test(explicit)) return explicit;
  const id = video.videoId ?? videoIdFromUrl(explicit);
  return isVideoId(id) ? `https://www.youtube.com/watch?v=${id}` : null;
}

/**
 * The privacy-friendly embed URL, with the parameters the player needs:
 * autoplay, inline playback on phones, no related-video wall at the end.
 *
 * `origin` is passed when known so YouTube can attribute the embed.
 */
export function embedUrlFor(
  video: VideoCandidate | null | undefined,
  options: {autoplay?: boolean; mute?: boolean; origin?: string} = {},
): string | null {
  if (!video) return null;

  const id =
    (isVideoId(video.videoId) ? video.videoId : null) ??
    videoIdFromUrl(video.embedUrl ?? '') ??
    videoIdFromUrl(video.watchUrl ?? video.url ?? '');
  if (!isVideoId(id)) return null;

  /*
   * The parameter order is fixed and the origin is dropped, both on purpose.
   *
   * This string is the iframe's `key` (see video-card.tsx). React destroys and
   * re-creates a keyed element when the key changes — and the YouTube player's
   * position lives inside the iframe, so "the key changed" is the user watching
   * the video jump back to 0:00.
   *
   * `origin` made that happen for free. The card computes it from
   * `window.location.origin` on first render, which is `undefined` while server
   * rendering and a real string once hydrated, so the key changed as soon as the
   * page mounted. It buys nothing here: `youtube-nocookie.com` does not need an
   * `origin` parameter to embed, and it is already deprecated for the postMessage
   * API this card does not use. Dropping it leaves one less way for the key to
   * churn.
   *
   * Autoplay stays out too. It is a load-time instruction, not something that
   * should be re-issued: a video already playing must never be reloaded to be
   * told to autoplay.
   */
  const params: Array<[string, string]> = [
    ['autoplay', '1'],
    ['playsinline', '1'],
    ['rel', '0'],
    ['modestbranding', '1'],
    /*
     * Lets the card talk to the player with postMessage — specifically to
     * unmute without reloading the frame.
     *
     * Re-loading to change the mute state used to destroy the iframe, and
     * playback position lives inside the frame, so "turn on sound" silently
     * restarted the video from 0:00. With this flag the card can send the
     * `unMute` command instead and the video keeps playing where it is.
     */
    ['enablejsapi', '1'],
  ];
  // Muted autoplay is the one kind every browser allows without a gesture.
  if (options.mute) params.push(['mute', '1']);

  return `https://www.youtube-nocookie.com/embed/${id}?${params
    .map(([key, value]) => `${key}=${value}`)
    .join('&')}`;
}

/** A thumbnail, derived from the id when the backend did not send one. */
export function thumbnailUrlFor(video: VideoCandidate | null | undefined): string | null {
  if (!video) return null;
  const explicit = (video.thumbnailUrl ?? video.thumbnail ?? '').trim();
  if (explicit && /^https?:\/\//i.test(explicit)) return explicit;
  const id =
    (isVideoId(video.videoId) ? video.videoId : null) ??
    videoIdFromUrl(video.watchUrl ?? video.url ?? '');
  return isVideoId(id) ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null;
}

export function videoTitleFor(video: VideoCandidate | null | undefined): string {
  const title = (video?.title ?? '').trim();
  return title || 'Untitled video';
}

export function channelFor(video: VideoCandidate | null | undefined): string | null {
  const channel = (video?.channel ?? video?.channelTitle ?? video?.author ?? '').trim();
  return channel || null;
}

/** A YouTube search page, used when the pick is wrong or nothing was found. */
export function youtubeSearchUrl(query: string): string {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query.trim())}`;
}

/** The "watch on the phone's YouTube app" deep link. Falls back to the web. */
export function nativeYouTubeUrl(video: VideoCandidate | null | undefined): string | null {
  const watch = watchUrlFor(video);
  if (!watch) return null;
  const id = video?.videoId ?? videoIdFromUrl(watch);
  return isVideoId(id) ? `vnd.youtube://watch?v=${id}` : watch;
}

// ── Reading the backend's payload ─────────────────────────────────────────────

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Accepts a candidate object in any of the backend's shapes. */
export function normalizeCandidate(raw: unknown): VideoCandidate | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;

  const videoId =
    str(item.videoId) ??
    str(item.video_id) ??
    str(item.id) ??
    videoIdFromUrl(str(item.embedUrl) ?? str(item.embed_url) ?? '') ??
    videoIdFromUrl(str(item.watchUrl) ?? str(item.watch_url) ?? str(item.url) ?? '');

  const watchUrl = str(item.watchUrl) ?? str(item.watch_url) ?? str(item.url);
  const embedUrl = str(item.embedUrl) ?? str(item.embed_url);

  const candidate: VideoCandidate = {
    videoId: isVideoId(videoId) ? videoId : undefined,
    watchUrl,
    embedUrl,
    title: str(item.title) ?? str(item.name),
    channel: str(item.channel) ?? str(item.channelTitle) ?? str(item.author),
    thumbnailUrl: str(item.thumbnailUrl) ?? str(item.thumbnail_url) ?? str(item.thumbnail),
    duration: str(item.duration),
    description: str(item.description),
    viewCount:
      typeof item.viewCount === 'number' || typeof item.viewCount === 'string'
        ? (item.viewCount as number | string)
        : undefined,
  };

  // A candidate with no usable identity is not a candidate.
  if (!candidate.videoId && !watchUrlFor(candidate)) return null;
  return candidate;
}

function candidateList(raw: unknown): VideoCandidate[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(normalizeCandidate).filter((item): item is VideoCandidate => item !== null);
}

/**
 * Reads a `play` event (or a `play_video` tool result) into a VideoPlayback.
 * Returns null when the payload is not about video at all.
 */
/**
 * A tool result, as an object.
 *
 * Tool runners are free to hand back a plain object, a JSON string, or nothing,
 * and the difference is invisible until a video fails to appear. Spreading a
 * STRING is the trap: `{...'{"a":1}'}` yields `{0:'{',1:'"',…}` — one key per
 * character — so every real field is silently dropped.
 *
 * Returns null for anything that is not an object once unwrapped, so callers can
 * `?? {}` rather than guarding twice.
 */
export function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function readVideoPayload(raw: RawVideoPayload): VideoPlayback | null {
  if (!raw || typeof raw !== 'object') return null;
  const payload = raw as Record<string, unknown>;

  /*
   * Some backends nest the payload under `data` / `result`, and some serialise
   * it to a JSON string first. A string is parsed here rather than at every call
   * site, because a tool result that arrives as `"{\"video\":{…}}"` otherwise
   * reaches `normalizeCandidate` as a string, fails the object check, and renders
   * a failed card for a successful tool call.
   */
  const nested = asRecord(payload.data ?? payload.result);

  /*
   * Does THIS object carry a video of its own?
   *
   * The old test was `payload.video || payload.candidates || payload.query`, and
   * it had a bug that only showed up in the common case: **an empty array is
   * truthy**. A tool result of the shape
   *
   *   { ok: true, query: '', video: null, candidates: [], result: '{…}' }
   *
   * — which is exactly what the chat panel builds for a `play_video` tool entry —
   * therefore counted as "has its own video", so the serialised `result` was
   * never unwrapped. `video` was null, `candidates` was empty, and the card
   * reported that no video could be found for a tool call that had succeeded.
   *
   * The check now asks the question it always meant: is there a non-empty list
   * or an actual video object here?
   */
  const hasOwnVideo = Boolean(
    payload.video ||
      payload.videoId ||
      payload.embedUrl ||
      (Array.isArray(payload.candidates) && payload.candidates.length > 0),
  );
  const hasOwnQuery = Boolean(str(payload.query));

  /*
   * When there is no nested object to unwrap, the payload IS the source.
   *
   * This used to fall through to `{}`. A tool result of the shape
   * `{ok: true, watchUrl: '…', message: 'Playing'}` — flat, no wrapper — then
   * had its own `watchUrl` discarded and produced no candidate at all: a failed
   * card for a tool that returned a perfectly playable link.
   */
  const hasNestedShape =
    nested !== null &&
    typeof nested === 'object' &&
    Object.keys(nested as Record<string, unknown>).length > 0;

  const source = (
    hasOwnVideo || hasOwnQuery || !hasNestedShape ? payload : nested
  ) as Record<string, unknown>;

  const query = str(source.query) ?? str(payload.query) ?? '';
  const hasVideoShape = Boolean(source.video ?? source.candidates ?? source.videoId ?? source.embedUrl);
  if (!hasVideoShape && !query) return null;

  /*
   * ── The shape that produced an unplayable card ────────────────────────────
   *
   * A tool result can report the video in three different places:
   *
   *   { video: {...} }                       — nested, the documented shape
   *   { videoId: '...', title: '...' }       — flattened at the top level
   *   { data: JSON.stringify({...}) }        — serialised by the tool runner
   *
   * Only the first was handled. The second passed the `hasVideoShape` check —
   * `source.videoId` is truthy — but then `normalizeCandidate(source.video)`
   * received `undefined`, produced no candidate, and the payload came back with
   * `ok: false`. The card rendered its "could not find a video" state for a tool
   * that had in fact succeeded and returned a perfectly good video id.
   *
   * So when there is no nested video object, the source itself is the candidate.
   * `normalizeCandidate` already ignores everything it does not recognise, and
   * returns null when there is no usable id, so handing it the whole object is
   * safe.
   */
  const nestedVideo = source.video ?? source.picked ?? (source.result as unknown);
  const primary = normalizeCandidate(nestedVideo ?? source);
  const candidates = dedupe(
    [primary, ...candidateList(source.candidates ?? source.results ?? source.videos)].filter(
      (item): item is VideoCandidate => item !== null,
    ),
  );

  const okRaw = source.ok ?? payload.ok;
  const ok = typeof okRaw === 'boolean' ? okRaw : candidates.length > 0;

  return {
    query,
    ok: ok && candidates.length > 0,
    video: candidates[0] ?? null,
    candidates,
    index: 0,
    message: str(source.message) ?? str(source.error) ?? str(source.reason),
    at: Date.now(),
  };
}

/** Same video twice (the pick repeated in the list) is one choice. */
function dedupe(candidates: VideoCandidate[]): VideoCandidate[] {
  const seen = new Set<string>();
  const out: VideoCandidate[] = [];
  for (const candidate of candidates) {
    const key = candidate.videoId ?? watchUrlFor(candidate) ?? videoTitleFor(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
  }
  return out;
}

/** The video on screen for a playback (null while searching or on failure). */
export function activeVideo(playback: VideoPlayback | null | undefined): VideoCandidate | null {
  if (!playback?.ok) return null;
  return playback.candidates[playback.index] ?? playback.video ?? null;
}

// ── Storing it on a message ───────────────────────────────────────────────────

/** Keeps a message small: ids and text only, no long descriptions. */
export function toStoredVideo(
  playback: VideoPlayback | null | undefined,
): MessageVideo | undefined {
  if (!playback) return undefined;
  return {
    query: playback.query.slice(0, 200),
    ok: playback.ok,
    video: playback.video ? trimCandidate(playback.video) : null,
    candidates: playback.candidates.slice(0, 5).map(trimCandidate),
    index: playback.index,
    message: playback.message?.slice(0, 300),
    at: playback.at,
  };
}

function trimCandidate(video: VideoCandidate): VideoCandidate {
  return {
    videoId: video.videoId,
    watchUrl: video.watchUrl,
    title: video.title?.slice(0, 200),
    channel: video.channel?.slice(0, 120),
    thumbnailUrl: video.thumbnailUrl,
    duration: video.duration,
  };
}

/** Reads a stored video back, discarding anything malformed. */
export function fromStoredVideo(value: unknown): VideoPlayback | null {
  if (!value || typeof value !== 'object') return null;
  const stored = value as Partial<VideoPlayback>;
  const candidates = candidateList(stored.candidates);
  const video = normalizeCandidate(stored.video);
  const list = dedupe([video, ...candidates].filter((item): item is VideoCandidate => item !== null));
  if (list.length === 0 && stored.ok !== false) return null;

  return {
    query: typeof stored.query === 'string' ? stored.query : '',
    ok: Boolean(stored.ok) && list.length > 0,
    video: list[0] ?? null,
    candidates: list,
    index: Math.min(Math.max(0, Number(stored.index) || 0), Math.max(0, list.length - 1)),
    message: typeof stored.message === 'string' ? stored.message : undefined,
    at: Number(stored.at) || Date.now(),
  };
}

// ── Asking the backend whether a video can be embedded ────────────────────────

/**
 * YouTube's oEmbed endpoint answers 200 for a public, embeddable video and
 * 4xx for private, deleted, age-restricted or embedding-disabled ones.
 *
 * It is a pre-check, not a promise: it can succeed and the embed still be
 * blocked by the browser. So it is only used to skip a frame that is certain
 * to fail — never as the fallback trigger. The "Open on YouTube" button is.
 */
export async function canEmbed(
  watchUrl: string,
  signal?: AbortSignal,
  timeoutMs = 2500,
): Promise<boolean> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const endpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`;
    const response = await fetch(endpoint, {signal: controller.signal, mode: 'cors'});
    return response.ok;
  } catch {
    // No network, CORS refusal or timeout: assume it can be tried — the
    // "Open on YouTube" button is the real fallback either way.
    return true;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

// ── Small UI helpers ──────────────────────────────────────────────────────────

export function formatDuration(value?: string): string | null {
  if (!value) return null;
  // ISO-8601 (PT4M13S) → 4:13
  const iso = value.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (iso) {
    const [, h, m, s] = iso;
    return [h ? Number(h) : null, String(Number(m ?? 0)).padStart(2, '0'), String(Number(s ?? 0)).padStart(2, '0')]
      .filter(part => part !== null)
      .join(':');
  }
  return value;
}

export function formatViewCount(value?: string | number): string | null {
  if (value === undefined || value === null || value === '') return null;
  const numeric = typeof value === 'number' ? value : Number(String(value).replace(/[^\d]/g, ''));
  if (!Number.isFinite(numeric) || numeric <= 0) return typeof value === 'string' ? value : null;
  if (numeric >= 1_000_000_000) return `${(numeric / 1_000_000_000).toFixed(1)}B views`;
  if (numeric >= 1_000_000) return `${(numeric / 1_000_000).toFixed(1)}M views`;
  if (numeric >= 1_000) return `${(numeric / 1_000).toFixed(1)}K views`;
  return `${numeric} views`;
}

/**
 * Is this message asking SOHAM to play something? Used to show the
 * "Finding: …" skeleton the instant the request leaves, before the backend
 * has answered, because a Jina + YouTube search takes seconds.
 */
export function playQueryFromMessage(message: string): string | null {
  const text = message.trim();
  if (!text) return null;
  const match = text.match(
    /^(?:\/play\s+|(?:hey\s+soham[,!]?\s*)?(?:please\s+)?(?:play|put on|start playing|stream)\s+(?:me\s+)?(?:the\s+)?(?:video\s+|song\s+|music\s+|track\s+)?)(.+)$/i,
  );
  const query = match?.[1]?.replace(/[.?!]+$/, '').trim();
  if (!query || query.length < 2) return null;
  // "play a game" is not a video request; the backend decides for real.
  if (/^(chess|a game|with me)\b/i.test(query)) return null;
  return query;
}
