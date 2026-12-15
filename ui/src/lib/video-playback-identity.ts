/**
 * Playback identity — what makes a video "the same video" across a re-render.
 *
 * Why this exists:
 *
 * A playing YouTube video lives in an <iframe>. The iframe belongs to the
 * browser, not to React: the moment the component that renders it unmounts, or
 * the iframe's `key` changes, the element is destroyed and a new one is
 * created. The new frame starts at 0:00, because playback position is iframe
 * state, not something this app can read back and restore.
 *
 * So any code path that remounts the card looks to the user like "the video
 * restarted by itself". Two paths did exactly that:
 *
 *   1. The card was rendered in the composer dock while the reply streamed,
 *      then destroyed at finalise time and re-created inside the message.
 *      Two render slots = two component instances = two iframes.
 *
 *   2. The card's reset effect depended on `autoPlay` and `userGesture` as
 *      well as the playback. Those props flip when a live card becomes a
 *      stored one, so the effect fired, reset `started`, and swapped the
 *      iframe out from under a playing video.
 *
 * The fix rests on one rule: a card only resets when the VIDEO changes — not
 * when a prop changes, and not when the same video is handed from the live slot
 * to the stored one. This module computes the key that decision is made on, and
 * it is deliberately free of React and the DOM so it can be tested directly.
 */

export interface IdentityPlayback {
  /** The search text, as shown while loading. */
  query?: string | null;
  /** The chosen candidate. Its id is the video's durable identity. */
  video?: {videoId?: string | null; watchUrl?: string | null} | null;
  /** Stable per-search stamp. Not part of the identity — see below. */
  at?: number | null;
}

/**
 * The identity of a playback: the video, plus the search that produced it.
 *
 * `at` is deliberately NOT included. It is a per-search timestamp, and it is
 * the one field most likely to differ when a live playback is written to
 * storage and read back — `toStoredVideo` carries it, but a legacy or
 * hand-built message may not, and `fromStoredVideo` fills in `Date.now()` when
 * it is missing. If `at` were part of the identity, exactly the handoff this
 * module exists to protect would look like a brand-new video and restart.
 *
 * The video id is the real identity: if the id is the same, the user is
 * watching the same video, and there is no reason to touch the frame. A retry
 * that finds a different video gets a different id and does reset, which is
 * correct.
 */
export function playbackIdentity(playback: IdentityPlayback | null | undefined): string {
  if (!playback) return '';

  const videoId = str(playback.video?.videoId);
  const watchUrl = str(playback.video?.watchUrl);
  const query = str(playback.query);

  // An id-less candidate can still identify itself by its URL.
  const media = videoId || watchUrl || '';
  if (!media && !query) return '';

  return `${media}|${query}`;
}

/**
 * Should the card reset its internal state (candidate index, `started`, mute)?
 *
 * Only when the video itself changed. A prop that flipped — `autoPlay` going
 * false because the card is no longer "live", `userGesture` arriving with the
 * same values as before — must not restart playback.
 */
export function shouldResetCard(previousIdentity: string, nextIdentity: string): boolean {
  return previousIdentity !== nextIdentity;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
