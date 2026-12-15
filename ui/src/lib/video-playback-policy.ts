/**
 * Playback policy — the rules that decide whether a video actually starts.
 *
 * ── The bug these exist for ──────────────────────────────────────────────────
 *
 * "The YT player does not play the video, it only shows the thumbnail."
 *
 * The card started a live (tap-started) request UNMUTED:
 *
 *   muted = !userGesture  →  false
 *   embedUrlFor(video, {autoplay: true, mute: false})
 *
 * Unmuted autoplay is the one thing browsers refuse to do without a user
 * gesture *on the frame itself*. The `?autoplay=1&mute=0` embed therefore
 * loaded, declined to play, and painted YouTube's poster frame — a normal,
 * valid-looking YouTube screen. The card's own thumbnail had already faded out
 * because `onLoad` fired, so what the user saw was a static picture and no
 * player. Nothing errored, which is why it looked like "it only shows the
 * thumbnail".
 *
 * Every browser allows muted autoplay, so the start state must always be muted,
 * and sound becomes an explicit upgrade. That is the whole policy below —
 * kept in one pure place so no call site can get it wrong differently from its
 * neighbour.
 */

/** Where playback is starting from. */
export type PlaybackOrigin =
  /** A live card for the reply being written — the video may autostart. */
  | 'live'
  /** A card restored from history — it must never start on its own. */
  | 'history';

export interface StartConditions {
  /** The request came from a tap (a chip, a voice button). */
  userGesture: boolean;
  /** The card is allowed to mount its player immediately. */
  autoPlay: boolean;
}

export interface StartState {
  /** Whether the iframe renders at all. */
  started: boolean;
  /**
   * Whether the player starts muted.
   *
   * False only when the browser has confirmed — through
   * `navigator.getAutoplayPolicy` — that audible autoplay will actually be
   * permitted. Guessing wrong here is what produced a video that never played,
   * so this is never decided on hope.
   */
  muted: boolean;
}

/**
 * What the browser says about audible autoplay, right now.
 *
 * `'allowed'` is a promise that unmuted playback will start. `'allowed-muted'`
 * is the normal state on a fresh mobile page: only muted playback will start.
 * `'unknown'` means the browser does not expose the policy (Safari and Firefox
 * do not), so we must assume the strict case.
 */
export type AutoplayPermission = 'allowed' | 'allowed-muted' | 'unknown';

/**
 * Ask the browser whether audible autoplay is permitted for media ON THIS PAGE.
 *
 * ── What this answer does NOT tell you ──────────────────────────────────────
 *
 * This is the mistake that kept the bug alive after the first fix, so it is
 * written out here rather than left as a comment on a call site.
 *
 * `getAutoplayPolicy('mediaelement')` answers a question about `<video>` and
 * `<audio>` elements **belonging to the top-level document** — our own page. The
 * SOHAM video card does not play a media element on our page. It mounts a
 * YouTube `<iframe>`, which is a **separate, cross-origin browsing context**
 * with its own autoplay gate that this API says nothing about.
 *
 * So when Chromium answers `'allowed'` — which it does as soon as the user has
 * interacted with our page at all — treating that as permission to drop `mute=1`
 * from the embed URL produces exactly the original failure: the frame loads,
 * YouTube declines to autoplay with sound, and the user gets a poster. No error,
 * no console warning, just a still picture. The probe created false confidence
 * in a permission it cannot observe.
 *
 * ── What the caller should do with it ───────────────────────────────────────
 *
 * For a cross-origin embed, the answer is only safe to use in the negative
 * direction: `'allowed-muted'` or `'unknown'` confirms a muted start is needed.
 * It must never be used to justify an unmuted one. `initialPlaybackState` below
 * enforces that.
 *
 * The check is still made at mount time rather than at start-up, because the
 * negative answer does change as the user interacts.
 */
export function autoplayPermission(): AutoplayPermission {
  if (typeof navigator === 'undefined') return 'unknown';
  const nav = navigator as Navigator & {
    getAutoplayPolicy?: (type: string) => string;
  };
  if (typeof nav.getAutoplayPolicy !== 'function') return 'unknown';
  try {
    const policy = nav.getAutoplayPolicy('mediaelement');
    if (policy === 'allowed') return 'allowed';
    if (policy === 'allowed-muted') return 'allowed-muted';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * The state a card should begin in.
 *
 * ── Sound first, without repeating the old bug ──────────────────────────────
 *
 * `userGesture` is still not used to decide muting on its own: a tap that
 * requested the video is not a tap on the player, and assuming it was is exactly
 * the bug that made videos sit on a frozen poster.
 *
 * What replaced the guess is a real question to the browser. If
 * `getAutoplayPolicy()` says audible playback is allowed, the player starts with
 * sound. Otherwise it starts muted — which every browser permits, so the video
 * plays — and the card unmutes itself on the user's first interaction with the
 * page (see `shouldAdoptSound`), so sound arrives without hunting for a button.
 */
export function initialPlaybackState(
  {autoPlay}: StartConditions,
  permission: AutoplayPermission = 'unknown',
): StartState {
  /*
   * `muted` is always true, and `permission` deliberately does not appear on the
   * right-hand side.
   *
   * This is not an oversight and not a retreat from "audio always on" — it is
   * the only way that promise can actually be kept. The player lives in a
   * cross-origin iframe, so the browser's autoplay permission for it is decided
   * by YouTube, inside a document we cannot read. `permission` here describes
   * *our* page's media elements and is therefore not evidence about the frame.
   * An unmuted embed URL on that false evidence is precisely how the video came
   * to sit on a frozen poster in the first place.
   *
   * Muted autoplay is the one form every browser permits, so the video starts
   * immediately and visibly plays. Sound is then raised *in place* over
   * postMessage — by `shouldAdoptSound` on the first interaction, and by the
   * sound button — without reloading the frame. The user still ends up with
   * audio on; the difference is that it arrives a moment later instead of not at
   * all.
   *
   * `permission` stays in the signature because callers legitimately have it and
   * because a future player that really does render a media element on our own
   * page would be able to use it. It is documented as not-a-permission below.
   */
  void permission;
  return {started: autoPlay, muted: true};
}

/**
 * Should a muted player adopt sound, because the user just interacted elsewhere?
 *
 * This is the mechanism behind "audio always on": the browser will not let a
 * video start audibly behind the user's back, but the moment the user touches
 * the page — types in the composer, taps a chip, scrolls the list — the
 * permission exists and the player can be unmuted mid-playback.
 *
 * Deliberately NOT applied to a history card that the user has not started:
 * those must stay silent until they are explicitly played, or scrolling an old
 * conversation would produce a sound out of nowhere.
 */
export function shouldAdoptSound(muted: boolean, started: boolean): boolean {
  /*
   * `frameLoaded` used to be a required condition and is now gone.
   *
   * It looked harmless — only unmute once the frame has loaded — but it made the
   * auto-unmute depend on an event that arrives at an unpredictable time. The
   * `onLoad` handler sets it, and React re-runs the effect that attaches the
   * one-shot listeners only when a dependency changes. A user who typed their
   * question, pressed Enter and then never touched the page again had already
   * spent their only interaction before the frame finished loading, so the
   * listeners were attached afterwards and no further event ever came. The video
   * played, silently, forever.
   *
   * Unmuting before the frame exists is not a problem: `requestUnmute` is a
   * no-op on a null frame, the effect re-runs when the ref is populated, and
   * postMessage to a frame that has not finished loading is queued by the
   * player. The question that matters is simply "is this a started, muted
   * video?" — not "has an event fired yet".
   */
  return muted && started;
}

/**
 * Whether the "Tap for sound" affordance should be offered.
 *
 * Only once the frame has actually loaded. Before that there is nothing playing
 * to unmute, and offering the button over a loading poster is noise.
 */
export function shouldOfferSound(muted: boolean, frameLoaded: boolean): boolean {
  return muted && frameLoaded;
}

/**
 * The `mute` parameter for the embed URL.
 *
 * Autoplay is always requested; this is the part browsers actually gate on.
 */
export function embedMuteParam(muted: boolean): boolean {
  return muted;
}

/**
 * Ask the YouTube player inside `frame` to unmute, without reloading it.
 *
 * ── Why postMessage and not a new URL ────────────────────────────────────────
 *
 * The mute state is part of the embed URL, and that URL is the iframe's React
 * key. Changing it therefore destroys the frame — and playback position lives
 * inside the frame, so "Tap for sound" used to restart the video from 0:00 while
 * appearing to do something much smaller.
 *
 * The YouTube IFrame API accepts JSON commands over postMessage when the embed
 * was loaded with `enablejsapi=1` (see `embedUrlFor`). `unMute` changes the audio
 * state in place, so the video keeps playing.
 *
 * Best-effort by design: a cross-origin frame cannot be inspected, so there is
 * no acknowledgement to wait for. If the message is ignored — an ancient
 * browser, or YouTube changing the protocol — the mute button in the player's
 * own control bar still works, which is why both exist.
 */
export function requestUnmute(frame: HTMLIFrameElement | null): void {
  if (!frame || typeof window === 'undefined') return;
  const target = frame.contentWindow;
  if (!target) return;

  const YT_ORIGIN = 'https://www.youtube-nocookie.com';

  const send = (payload: Record<string, unknown>) => {
    try {
      target.postMessage(JSON.stringify(payload), YT_ORIGIN);
    } catch {
      // Cross-origin refusal. The in-player control bar remains the fallback.
    }
  };

  /*
   * ── Why this is a sequence, not one call ──────────────────────────────────
   *
   * A single fire-and-forget `unMute` is the second half of why videos played
   * silently. Two things quietly swallow it:
   *
   *   1. **The handshake.** The IFrame API expects the embedding page to
   *      announce itself with a `listening` event before it treats the channel
   *      as live. Without it, commands are delivered to a player that is not
   *      subscribed to them.
   *   2. **Timing.** Commands sent before the player reports ready are dropped
   *      with no error and no acknowledgement — there is no way to observe the
   *      frame to know when that is. So the only reliable strategy is to repeat
   *      the command across the window in which the player might become ready.
   *
   * Four attempts over ~1.4s covers a cold YouTube load on a slow connection.
   * Repeating `unMute` is idempotent — unmuting an already-unmuted player does
   * nothing — so the cost of an extra attempt is a no-op, while the cost of a
   * missed one is a video the user cannot hear.
   *
   * `setTimeout` rather than `requestAnimationFrame`: this must still run when
   * the tab is backgrounded, which is common right after sending a message.
   */
  send({event: 'listening', id: 1, channel: 'widget'});

  const ATTEMPTS_MS = [0, 250, 700, 1400];
  for (const delay of ATTEMPTS_MS) {
    if (delay === 0) {
      send({event: 'command', func: 'unMute', args: []});
      continue;
    }
    setTimeout(() => send({event: 'command', func: 'unMute', args: []}), delay);
  }
}

/**
 * Has this page had a user activation that is still valid?
 *
 * ── Why this is the right question, and `getAutoplayPolicy` is not ──────────
 *
 * Autoplay permission for an embedded frame is granted to the *embedding page*
 * when the user activates it. Browsers call this "sticky activation": after the
 * first real click, tap or keypress, the page keeps that permission for its
 * lifetime. It is not scoped to a particular element, which is why typing in the
 * composer two seconds before a video mounts does grant that video the right to
 * play with sound.
 *
 * `hasBeenActive` reports exactly that, and unlike `getAutoplayPolicy` it is
 * widely available (Chrome, Edge, Safari 16.4+, Firefox 110+). So it answers the
 * question the card actually needs: "may I ask the player to unmute right now?"
 *
 * Returning false is not proof of refusal — the API may be missing — so callers
 * must fall back to asking on interaction rather than assuming a hard no.
 */
export function hasStickyActivation(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & {userActivation?: {hasBeenActive?: boolean}};
  return nav.userActivation?.hasBeenActive === true;
}
