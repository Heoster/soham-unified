/**
 * Media: turning "play something" into a player, and a theme into a running order.
 *
 * ── The split ─────────────────────────────────────────────────────────────
 *
 * Resolution happens on the server (`/api/ai/play-video` already knows how to
 * search YouTube through a reader proxy and enrich titles with oEmbed). This
 * module is the browser half: it validates what comes back, decides what a
 * playlist *is*, and stores it as an artifact so it survives the run.
 *
 * ── Why a playlist is an artifact ─────────────────────────────────────────
 *
 * An answer with five videos in it should still be a player after the tab is
 * closed. So a playlist is not "a list in a message": it is an artifact with a
 * typed payload, which the console renders as a queue and the export carries as
 * data. That also keeps it out of the model's context after it is made — the model
 * gets "saved playlist X with 6 videos", not six JSON blobs.
 *
 * ── The one hard rule ─────────────────────────────────────────────────────
 *
 * Never construct a player from a title. A video needs an eleven-character id,
 * and inventing one produces a broken embed with no error event (YouTube iframes
 * fail silently cross-origin). If the id is not valid, there is no video.
 */

import type { Artifact, VideoItem, VideoResolution } from './types';

const PLAY_ENDPOINT = '/api/soham/ai/play-video';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const MAX_PLAYLIST_ITEMS = 12;

export function embedSrc(videoId: string): string {
  return `https://www.youtube-nocookie.com/embed/${videoId}?rel=0&modestbranding=1`;
}

export function thumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

export function watchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** One candidate from the backend, or nothing. Never a half-built item. */
export function toVideoItem(value: unknown): VideoItem | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const videoId = asString(raw.videoId);
  if (!videoId || !VIDEO_ID.test(videoId)) return undefined;

  return {
    videoId,
    title: asString(raw.title) ?? `YouTube video ${videoId}`,
    channel: asString(raw.channel),
    watchUrl: asString(raw.watchUrl) ?? watchUrl(videoId),
    embedUrl: asString(raw.embedUrl) ?? embedSrc(videoId),
    thumbnailUrl: asString(raw.thumbnailUrl) ?? thumbnailUrl(videoId),
  };
}

/** Parse the resolution endpoint's body into something the UI can trust. */
export function parseVideoResolution(body: unknown, query: string): VideoResolution {
  if (!body || typeof body !== 'object') {
    return { ok: false, query, candidates: [], error: 'The video service returned nothing usable.' };
  }

  const raw = body as Record<string, unknown>;
  const candidates = Array.isArray(raw.candidates)
    ? raw.candidates.map(toVideoItem).filter((item): item is VideoItem => Boolean(item))
    : [];

  // The chosen video is sometimes top-level rather than the first candidate.
  const best = toVideoItem(raw) ?? candidates[0];

  if (!best) {
    return {
      ok: false,
      query,
      candidates,
      error: asString(raw.error) ?? `No playable video found for "${query}".`,
    };
  }

  const deduped = [best, ...candidates.filter(item => item.videoId !== best.videoId)];
  return { ok: true, query, best, candidates: deduped.slice(0, 8) };
}

/** Resolve one query to a player. Throws only on a transport failure. */
export async function resolveVideo(query: string, signal?: AbortSignal): Promise<VideoResolution> {
  const trimmed = query.trim().slice(0, 200);
  if (!trimmed) return { ok: false, query: '', candidates: [], error: 'Nothing to play.' };

  const response = await fetch(PLAY_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: trimmed }),
    signal,
  });

  if (!response.ok) {
    return { ok: false, query: trimmed, candidates: [], error: `The video service answered HTTP ${response.status}.` };
  }

  return parseVideoResolution(await response.json(), trimmed);
}

export interface PlaylistBuildOptions {
  /** The theme, used for the artifact name and the queue title. */
  title: string;
  /** One query per block of the playlist, in running order. */
  queries: string[];
  limit?: number;
  signal?: AbortSignal;
  /** Injectable for tests. */
  resolve?: (query: string, signal?: AbortSignal) => Promise<VideoResolution>;
}

export interface PlaylistBuildResult {
  title: string;
  items: VideoItem[];
  /** Queries that produced nothing, so the agent can say what is missing. */
  misses: string[];
}

/**
 * Build a running order.
 *
 * Round-robin across the queries rather than "all of query 1, then all of query
 * 2": a playlist for "Hindi study lofi, then English focus" should alternate, not
 * concatenate. Duplicate ids are dropped so a repeated query cannot repeat a
 * track, and the per-query best always comes before that query's alternatives.
 */
export async function buildPlaylist(options: PlaylistBuildOptions): Promise<PlaylistBuildResult> {
  const resolve = options.resolve ?? resolveVideo;
  const limit = Math.min(options.limit ?? 8, MAX_PLAYLIST_ITEMS);
  const title = options.title.trim().slice(0, 80) || 'Playlist';
  const queries = options.queries.map(query => query.trim()).filter(Boolean).slice(0, 6);

  if (queries.length === 0) return { title, items: [], misses: [] };

  const results = await Promise.all(
    queries.map(async query => {
      try {
        return await resolve(query, options.signal);
      } catch {
        return { ok: false, query, candidates: [], error: 'request failed' } as VideoResolution;
      }
    }),
  );

  const seen = new Set<string>();
  const items: VideoItem[] = [];
  const misses: string[] = [];

  for (let round = 0; round < 8 && items.length < limit; round += 1) {
    let added = 0;
    for (const result of results) {
      if (items.length >= limit) break;
      const item = result.candidates[round];
      if (!item) continue;
      if (seen.has(item.videoId)) continue;
      seen.add(item.videoId);
      items.push(item);
      added += 1;
    }
    if (added === 0) break;
  }

  for (const result of results) {
    if (result.candidates.length === 0) misses.push(result.query);
  }

  return { title, items, misses };
}

/* ─── Artifacts ──────────────────────────────────────────────────────────── */

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'media';
}

export interface MediaArtifactInput {
  name: string;
  kind: Artifact['kind'];
  content: string;
  language?: string;
}

export function videoArtifactInput(item: VideoItem, query: string): MediaArtifactInput {
  return {
    name: `video/${slug(item.title)}.json`,
    kind: 'video',
    language: 'json',
    content: JSON.stringify({ type: 'video', query, item }, null, 2),
  };
}

export function playlistArtifactInput(title: string, items: VideoItem[]): MediaArtifactInput {
  return {
    name: `playlist/${slug(title)}.json`,
    kind: 'playlist',
    language: 'json',
    content: JSON.stringify({ type: 'playlist', title, items }, null, 2),
  };
}

export type ParsedMedia =
  | { type: 'video'; item: VideoItem; query?: string }
  | { type: 'playlist'; title: string; items: VideoItem[] };

/** Read a media artifact back, tolerating edits and older versions. */
export function parseMediaArtifact(artifact: Pick<Artifact, 'kind' | 'content'>): ParsedMedia | null {
  if (artifact.kind !== 'video' && artifact.kind !== 'playlist') return null;

  let raw: unknown;
  try {
    raw = JSON.parse(artifact.content);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;

  if (artifact.kind === 'video') {
    const item = toVideoItem(record.item ?? record);
    return item ? { type: 'video', item, query: asString(record.query) } : null;
  }

  const items = Array.isArray(record.items)
    ? record.items.map(toVideoItem).filter((item): item is VideoItem => Boolean(item))
    : [];
  if (items.length === 0) return null;
  return { type: 'playlist', title: asString(record.title) ?? 'Playlist', items };
}
