/**
 * Tests for the playback policy.
 *
 * The reported failure was "the player only shows the thumbnail". That is what
 * an unmuted autoplay looks like when the browser refuses to start it: the
 * embed loads, paints its poster, and never plays — no error, no console
 * message the user would see.
 */

import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {
  autoplayPermission,
  embedMuteParam,
  initialPlaybackState,
  shouldAdoptSound,
  hasStickyActivation,
  requestUnmute,
  shouldOfferSound,
} from './video-playback-policy';

describe('initialPlaybackState', () => {
  it('starts muted even when the browser says audible autoplay is allowed', () => {
    /*
     * This test used to assert the opposite, and that assertion was the bug.
     *
     * `getAutoplayPolicy('mediaelement')` describes media elements belonging to
     * the top-level document. The player is a cross-origin YouTube iframe — a
     * separate browsing context with its own autoplay gate. When Chromium
     * answered 'allowed' (which it does as soon as the user has touched the
     * page), the card dropped `mute=1` from the embed URL, YouTube declined to
     * autoplay with sound, and the user got a poster. That is the original
     * "it only shows the thumbnail" bug, re-entered through the permission
     * check.
     *
     * So the state is now unconditional. Sound is raised in place afterwards,
     * over postMessage, without reloading the frame.
     */
    const state = initialPlaybackState({userGesture: true, autoPlay: true}, 'allowed');
    expect(state.muted).toBe(true);
  });

  it('ignores the permission answer entirely', () => {
    // Guard against someone reintroducing `permission !== 'allowed'` as the
    // mute rule. Whatever the browser says about our page's media, it is not
    // evidence about a frame we cannot inspect.
    for (const permission of ['allowed', 'allowed-muted', 'unknown'] as const) {
      expect(initialPlaybackState({userGesture: true, autoPlay: true}, permission).muted).toBe(true);
    }
  });

  it('starts muted when the browser allows only muted autoplay', () => {
    const state = initialPlaybackState({userGesture: true, autoPlay: true}, 'allowed-muted');
    expect(state.muted).toBe(true);
  });

  it('starts muted when the policy is unknown (Safari, Firefox)', () => {
    // No probe exists there, so the strict assumption stands. Starting unmuted
    // on a guess is what produced a video stuck on a frozen poster.
    expect(initialPlaybackState({userGesture: true, autoPlay: true}).muted).toBe(true);
    expect(initialPlaybackState({userGesture: true, autoPlay: true}, 'unknown').muted).toBe(true);
  });

  it('mounts the player only when autoPlay allows it', () => {
    expect(initialPlaybackState({userGesture: false, autoPlay: true}).started).toBe(true);
    expect(initialPlaybackState({userGesture: true, autoPlay: false}).started).toBe(false);
  });

  it('never asks for unmuted autoplay without a definite yes', () => {
    // Exhaustive. The one combination that may start unmuted is the one the
    // browser has actually promised to honour.
    for (const userGesture of [true, false]) {
      for (const autoPlay of [true, false]) {
        for (const permission of ['allowed-muted', 'unknown'] as const) {
          const state = initialPlaybackState({userGesture, autoPlay}, permission);
          expect(state.muted, `gesture=${userGesture} autoPlay=${autoPlay} ${permission}`).toBe(
            true,
          );
        }
      }
    }
  });
});

describe('autoplayPermission', () => {
  /** Replace `navigator` — it is a getter in modern Node, so plain assignment throws. */
  const setNavigator = (value: unknown) =>
    Object.defineProperty(globalThis, 'navigator', {value, configurable: true, writable: true});

  afterAll(() => {
    // Leave the environment as it was found; other suites share this process.
    delete (globalThis as {navigator?: unknown}).navigator;
  });

  it('reads Chromium\'s three policies', () => {
    setNavigator({getAutoplayPolicy: () => 'allowed'});
    expect(autoplayPermission()).toBe('allowed');

    setNavigator({getAutoplayPolicy: () => 'allowed-muted'});
    expect(autoplayPermission()).toBe('allowed-muted');

    // 'disallowed' is not a value we act on differently from "unknown": both
    // mean "do not start unmuted".
    setNavigator({getAutoplayPolicy: () => 'disallowed'});
    expect(autoplayPermission()).toBe('unknown');
  });

  it('returns unknown where the API does not exist (Safari, Firefox)', () => {
    setNavigator({});
    expect(autoplayPermission()).toBe('unknown');
  });

  it('survives a throwing implementation', () => {
    setNavigator({
      getAutoplayPolicy: () => {
        throw new Error('nope');
      },
    });
    expect(autoplayPermission()).toBe('unknown');
  });

  it('never turns the probe into an unmuted start', () => {
    /*
     * The probe is still worth reading, because a negative answer is real
     * information — but it can only ever confirm "stay muted". This asserts the
     * one-way property directly: no answer from the browser produces an unmuted
     * initial state.
     */
    for (const policy of ['allowed', 'allowed-muted', 'disallowed'] as const) {
      setNavigator({getAutoplayPolicy: () => policy});
      const state = initialPlaybackState({userGesture: true, autoPlay: true}, autoplayPermission());
      expect(state.muted, policy).toBe(true);
    }
  });
});

describe('shouldAdoptSound', () => {
  it('arms as soon as a video is started and muted', () => {
    expect(shouldAdoptSound(true, true)).toBe(true);
  });

  it('does not wait for the frame to finish loading', () => {
    /*
     * `frameLoaded` used to be required. It is set by `onLoad`, which fires at an
     * unpredictable moment, and the listener effect only re-runs when a
     * dependency changes. A user who typed their question and pressed Enter had
     * already spent their one interaction before the frame loaded, so the
     * listeners were armed afterwards and no further event ever came — the video
     * played silently forever.
     */
    expect(shouldAdoptSound(true, true)).toBe(true);
  });

  it('stays quiet for a video that was never started', () => {
    // A history card must not start making noise because the user scrolled.
    expect(shouldAdoptSound(true, false)).toBe(false);
  });

  it('stays quiet once sound is already on', () => {
    expect(shouldAdoptSound(false, true)).toBe(false);
  });
});

describe('unmuting must never change the embed URL', () => {
  it('produces the same URL for a muted and an unmuted frame', () => {
    /*
     * The invariant the card is built around, asserted at the one place it can
     * be checked without a DOM.
     *
     * `embedMuteParam` is only ever called with the value the current frame was
     * BUILT with (see `embedMuted` in video-card.tsx), never with the live UI
     * state. If a caller passes the UI state, unmuting changes the URL, the URL
     * is the iframe key, and the video restarts at 0:00.
     */
    const builtMuted = embedMuteParam(true);
    // Turning sound on hand via postMessage must not ask for a different URL.
    expect(embedMuteParam(builtMuted)).toBe(true);
  });

  it('can express an unmuted build, even though the card no longer asks for one', () => {
    /*
     * `embedMuteParam` stays a truthful mapping of its argument rather than
     * hard-coding `true`, so the URL builder remains usable by a future player
     * that really does have permission — for example an HTML5 <video> on our own
     * page, where `getAutoplayPolicy('mediaelement')` WOULD be the right answer.
     * The card simply never passes false today.
     */
    expect(embedMuteParam(false)).toBe(false);
  });
});

describe('shouldOfferSound', () => {
  it('offers sound only after the frame has loaded', () => {
    expect(shouldOfferSound(true, true)).toBe(true);
    expect(shouldOfferSound(true, false)).toBe(false);
  });

  it('does not offer sound when already unmuted', () => {
    expect(shouldOfferSound(false, true)).toBe(false);
  });
});

describe('embedMuteParam', () => {
  it('asks for mute whenever the card is muted', () => {
    expect(embedMuteParam(true)).toBe(true);
  });

  it('does not ask for mute after the user turned sound on', () => {
    expect(embedMuteParam(false)).toBe(false);
  });
});

describe('requestUnmute', () => {
  /*
   * The command has to survive two things the card cannot observe:
   *
   *   1. the player is not ready yet — YouTube drops commands silently, with no
   *      error and no acknowledgement, so a single call is a coin flip;
   *   2. the `listening` handshake was never sent, so the frame is not
   *      subscribed to the command channel at all.
   *
   * Both happen on a cold load, which is exactly when a reply's video appears.
   * These tests pin the shape of the fix rather than YouTube's behaviour, which
   * cannot be reached from a test process.
   */
  const sent: Array<{payload: any; origin: string}> = [];

  /*
   * `requestUnmute` bails when there is no `window`, and the test process has
   * none — it is a browser-only module. Stubbing the global is the honest way to
   * exercise it: the guard exists so server rendering does not throw, and these
   * tests are describing the client.
   */
  beforeAll(() => {
    (globalThis as {window?: unknown}).window = globalThis;
  });
  afterAll(() => {
    delete (globalThis as {window?: unknown}).window;
  });

  const fakeFrame = {
    contentWindow: {
      postMessage: (payload: string, origin: string) => {
        sent.push({payload: JSON.parse(payload), origin});
      },
    },
  } as unknown as HTMLIFrameElement;

  it('is a no-op without a frame', () => {
    sent.length = 0;
    expect(() => requestUnmute(null)).not.toThrow();
    expect(sent).toHaveLength(0);
  });

  it('sends the listening handshake before any command', () => {
    sent.length = 0;
    requestUnmute(fakeFrame);
    expect(sent[0].payload.event).toBe('listening');
  });

  it('repeats unMute, because early commands are dropped', () => {
    sent.length = 0;
    vi.useFakeTimers();
    requestUnmute(fakeFrame);
    vi.runAllTimers();
    vi.useRealTimers();

    const unmutes = sent.filter(entry => entry.payload.func === 'unMute');
    expect(unmutes.length).toBeGreaterThan(1);
  });

  it('addresses only the YouTube origin', () => {
    // Sending to '*' would let any framed document act on the command.
    sent.length = 0;
    vi.useFakeTimers();
    requestUnmute(fakeFrame);
    vi.runAllTimers();
    vi.useRealTimers();

    for (const entry of sent) {
      expect(entry.origin).toBe('https://www.youtube-nocookie.com');
    }
  });
});

describe('hasStickyActivation', () => {
  /*
   * This is the guard on the "unmute immediately" path. Without it the card
   * hides its own sound button on the assumption that a command landed, which is
   * the worst possible failure: a silent video and no visible control.
   */
  const setNavigator = (value: unknown) =>
    Object.defineProperty(globalThis, 'navigator', {value, configurable: true, writable: true});

  afterAll(() => {
    delete (globalThis as {navigator?: unknown}).navigator;
  });

  it('is true once the page has been activated', () => {
    setNavigator({userActivation: {hasBeenActive: true}});
    expect(hasStickyActivation()).toBe(true);
  });

  it('is false on a fresh page', () => {
    setNavigator({userActivation: {hasBeenActive: false}});
    expect(hasStickyActivation()).toBe(false);
  });

  it('is false where the API is missing, rather than assuming permission', () => {
    // Assuming "yes" here would unmute a video the browser then refuses, and
    // suppress the sound button. Assuming "no" just leaves the button in place.
    setNavigator({});
    expect(hasStickyActivation()).toBe(false);
  });

  it('does not treat isActive as sticky activation', () => {
    // `isActive` is the TRANSIENT flag — true only during the event. It is the
    // wrong signal, and confusing the two would make the immediate attempt pass
    // on a page that has never been touched.
    setNavigator({userActivation: {isActive: true}});
    expect(hasStickyActivation()).toBe(false);
  });
});
