/**
 * One video search against the backend.
 *
 * Lifted out of the chat panel so both places that can start a search — the
 * composer card while an answer streams, and the stored card inside a finished
 * message — run the same request and read it with the same parser. Before this
 * existed the stored card had no retry at all, because the function that knows
 * how to search lived inside the panel and the panel only ever passed the
 * *result* down.
 */

import {readVideoPayload, type VideoPlayback} from './chat-video';

/** The endpoint that resolves a phrase to a playable YouTube video. */
export const PLAY_VIDEO_ENDPOINT = '/api/ai/play-video';

/**
 * How many candidates to ask for. Five is what the candidate strip can show
 * without scrolling, and the backend caps the search cost either way.
 */
export const PLAY_VIDEO_LIMIT = 5;

/**
 * Resolve `query` to a playback.
 *
 * Never throws: a request that fails becomes an `ok: false` playback with a
 * readable reason, because every caller renders it as a card and a thrown error
 * would leave the card stuck on its search skeleton forever.
 */
export async function searchVideo(
  query: string,
  signal?: AbortSignal,
): Promise<VideoPlayback> {
  const text = query.trim();
  if (!text) {
    return readVideoPayload({
      ok: false,
      query: text,
      message: 'A search query is required.',
    })!;
  }

  try {
    const response = await fetch(PLAY_VIDEO_ENDPOINT, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({query: text, limit: PLAY_VIDEO_LIMIT}),
      signal,
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return (
      readVideoPayload({...data, query: text}) ??
      readVideoPayload({ok: false, query: text, message: 'The search returned nothing.'})!
    );
  } catch (error) {
    // An abort is the caller going away, not a failed search — let it surface
    // so a stale result is never written over a newer one.
    if ((error as Error)?.name === 'AbortError') throw error;
    return readVideoPayload({
      ok: false,
      query: text,
      message: 'The search could not be reached.',
    })!;
  }
}
