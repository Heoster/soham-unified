/**
 * What the chat is allowed to say about playback.
 * ════════════════════════════════════════════════════════════════════════════
 *
 * An exported conversation ("play my fav song", 2026-12-21) shows why this file
 * exists. The plan was `play_video`; the YouTube lookup failed; the tool result
 * said, in as many words, "Playback did NOT start — say so plainly, never write
 * 'Playing …' and never invent a title". The model replied:
 *
 *     **Playing your favorite song**
 *     🎵 **Title:** *Sapphire*
 *     🎤 **Artist:** (the song you identified as your favorite)
 *     [Play "Sapphire" on YouTube](https://www.youtube.com/watch?v=YOUR_VIDEO_ID)
 *
 * Three fabrications in four lines — a title nobody gave, a playback that never
 * happened, and a literal `YOUR_VIDEO_ID` placeholder shipped as a link — and
 * the same failure again on the next turn, from a different model, after an
 * upstream `HTTP 504` fell back to a weaker one.
 *
 * The lesson is not "write a firmer prompt". The instruction was already as
 * firm as prose gets, and the third and fourth turns of that same conversation
 * show the honest wording is easy to produce once something *makes* the answer
 * deterministic. So the failure path no longer reaches a model at all
 * (`chat-stream.ts` answers a failed play directly from here), and these
 * functions also exist to audit an answer that did come from one.
 *
 * Everything in this module is pure: no network, no model, no clock.
 */

/** Words that mean "the song you already know about", not a title to search. */
const REFERENCE_ONLY = [
  // my fav song / our favourite track / my best tune
  /^(?:(?:my|our)\s+)?(?:fav|fave|favorite|favourite|best|top)\s+(?:song|songs|track|tune|music|video)$/,
  // my song / our track
  /^(?:my|our)\s+(?:song|track|tune|music|video)$/,
  // that song / this one / the track
  /^(?:that|this|the)\s+(?:song|track|tune|video|one)$/,
  // the song i like / that track you mentioned / the one you recommended
  /^(?:the|that|this)\s+(?:song|track|tune|video|one)\s+(?:that\s+)?(?:i|you)\s+(?:like|liked|love|loved|mentioned|recommended|sent|shared)$/,
  // meri favourite song / mera pasandida gaana
  /^(?:mer[ai])\s+(?:favou?rite|pasandi?da)\s+(?:song|gaana|gana|video)$/,
  // favourite song (no possessive, still a reference)
  /^(?:my\s+)?(?:favou?rite)\s+(?:song|track|tune|music)$/,
];

/**
 * Is this a *reference* to a song rather than a title?
 *
 * "Play my fav song" is not a search query: there is no title in it. Scraping
 * YouTube for the literal string returns noise, and the model handed that noise
 * invents a name. Asking which song it is, is the only honest answer — and it
 * costs nothing, because the search would have failed anyway.
 *
 * Deliberately narrow: a band, a genre or a mood ("play lofi", "play coldplay")
 * is a perfectly good query and must keep working.
 */
export function isUntitledReference(query: string): boolean {
  const normalized = query
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u2018\u2019']/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return false;
  return REFERENCE_ONLY.some(re => re.test(normalized));
}

/** The YouTube search URL for a query — what a failed play offers instead. */
export function searchUrlFor(query: string): string {
  const q = query.trim();
  return q
    ? `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`
    : 'https://www.youtube.com/results';
}

export interface PlayFailureInput {
  /** What was actually searched for (cleaned). Empty when nothing was. */
  query: string;
  /** Search URL to offer; defaults to the one for `query`. */
  searchUrl?: string;
  /** True when the request was a reference, not a title. */
  needsTitle?: boolean;
}

/**
 * The answer for "play X" when X could not be resolved.
 *
 * Matches the wording the third and fourth turns of the exported conversation
 * produced on their own, and is the only text a failed play is allowed to
 * carry: no title, no artist, no playback claim, no watch link.
 */
export function buildPlayFailureAnswer(input: PlayFailureInput): string {
  const query = input.query.trim();
  const searchUrl = input.searchUrl?.trim() || searchUrlFor(query);
  const label = query ? `“${query}”` : 'that';

  return (
    `I couldn’t resolve a playable video for ${label} just now, so playback didn’t start.\n\n` +
    `You can pick the right one here: [YouTube search for ${label}](${searchUrl})`
  );
}

/**
 * The answer for "play my fav song" when nothing has told us which song that is.
 *
 * No search, no guess, no invented title: one question, and a way out of it.
 * The user's own next message ("play sapphire") is exactly the information this
 * asks for.
 */
export function buildPlayClarifyingAnswer(input: PlayFailureInput): string {
  const query = input.query.trim();
  const quoted = query ? `“${query}”` : 'that';
  return (
    `I don’t know which song that is yet — ${quoted} is a reference, not a title, ` +
    `and I won’t guess. Tell me the song name (or paste a YouTube link) and I’ll play it.`
  );
}

/**
 * Does this text claim that playback started?
 *
 * Covers the shapes models actually produce, including a heading line
 * (`**Playing your favorite song**`) and the "here's your song" opener. The
 * honest wording must not match: "playback didn't start" contains "playback"
 * and "start" but never the phrase asserted below.
 */
export function claimsPlayback(text: string): boolean {
  if (!text) return false;
  const patterns = [
    /\bnow playing\b/i,
    /\bplaying your\b/i,
    /^\W{0,4}playing\b/im,
    /\bplaying\s*["“”'‘’]/i,
    /\bhere'?s your (?:song|video|track|music)\b/i,
    /\bhere is your (?:song|video|track|music)\b/i,
    /\b(?:i(?:'ve| have) started|starting) (?:playing|the (?:song|video|track))\b/i,
    /\benjoy the (?:song|music|video|track)\b/i,
  ];
  return patterns.some(re => re.test(text));
}

/** A watch/embed link's video id, wherever it appears in the text. */
export function youtubeIdsIn(text: string): string[] {
  if (!text) return [];
  const ids: string[] = [];
  const patterns = [
    /youtube\.com\/watch\?(?:[^\s)]*&)?v=([A-Za-z0-9_-]{5,})/gi,
    /youtu\.be\/([A-Za-z0-9_-]{5,})/gi,
    /youtube\.com\/embed\/([A-Za-z0-9_-]{5,})/gi,
  ];
  for (const re of patterns) {
    for (const match of text.matchAll(re)) {
      const id = match[1];
      if (id) ids.push(id);
    }
  }
  return [...new Set(ids)];
}

/**
 * Is this id a placeholder rather than a video?
 *
 * `YOUR_VIDEO_ID` is the one that reached a user. The rest are the forms models
 * reach for when they mean "put an id here": a run of `x`s or zeroes, `abc123`,
 * `<VIDEO_ID>`, `YOUR_VIDEO_ID`.
 */
export function isPlaceholderId(id: string): boolean {
  const value = id.trim();
  if (!value) return true;
  if (/^[xX]+$/.test(value) || /^0+$/.test(value)) return true;
  if (/^(?:abc123|video_?id|your_?video_?id|some_?video_?id|my_?video_?id)$/i.test(value)) return true;
  if (/^[<\[]?[\w-]{0,4}video_?id[\w>-]*[>\]]?$/i.test(value)) return true;
  return false;
}

export type HonestyReason =
  | 'playback-claim'
  | 'unresolved-watch-link'
  | 'placeholder-link'
  | 'needs-title';

export interface HonestyInput {
  /** The assistant's (or draft) answer. */
  text: string;
  /** Whether the play tool resolved a real video. */
  ok: boolean;
  /** The video id that *was* resolved, when ok. */
  videoId?: string;
  query: string;
  searchUrl?: string;
  needsTitle?: boolean;
}

export interface HonestyVerdict {
  /** The text that may be shown: the answer itself when it was honest. */
  text: string;
  rewritten: boolean;
  reasons: HonestyReason[];
}

/**
 * Audit (and, when needed, replace) an answer about playback.
 *
 * A failed play may not contain a playback claim or any watch link — there is
 * no video, so every id in it is invented. A resolved play may not point at a
 * different video from the one that was resolved. When either rule is broken the
 * deterministic answer replaces the text wholesale, because a half-corrected
 * answer ("Playing … [real link]") still asserts something untrue.
 *
 * The caller decides what to do with `rewritten`: the chat route already
 * streamed its tokens, so it logs; the same function is what the short-circuit
 * uses to build the text in the first place, and what tests assert on.
 */
export function enforcePlaybackHonesty(input: HonestyInput): HonestyVerdict {
  const text = input.text ?? '';
  const reasons: HonestyReason[] = [];

  const ids = youtubeIdsIn(text);
  if (!input.ok) {
    if (ids.length > 0) reasons.push('unresolved-watch-link');
    if (claimsPlayback(text)) reasons.push('playback-claim');
  } else {
    if (ids.some(id => isPlaceholderId(id))) reasons.push('placeholder-link');
    const allowed = input.videoId?.trim();
    if (allowed && ids.some(id => id !== allowed)) reasons.push('unresolved-watch-link');
  }
  if (input.needsTitle) reasons.push('needs-title');

  if (reasons.length === 0) return { text, rewritten: false, reasons };

  const replacement = input.needsTitle
    ? buildPlayClarifyingAnswer({ query: input.query, searchUrl: input.searchUrl })
    : input.ok && input.videoId
      ? honestForResolvedPlay(input)
      : buildPlayFailureAnswer({ query: input.query, searchUrl: input.searchUrl });

  return { text: replacement, rewritten: true, reasons: [...new Set(reasons)] };
}

/**
 * Rewrite for the case where a video *was* resolved but the text pointed
 * elsewhere: keep the resolved link, drop the invented claim.
 */
function honestForResolvedPlay(input: HonestyInput): string {
  const watchUrl = `https://www.youtube.com/watch?v=${input.videoId}`;
  const query = input.query.trim();
  const label = query ? `“${query}”` : 'that video';
  return `Here’s the video for ${label}: [Watch on YouTube](${watchUrl})`;
}
