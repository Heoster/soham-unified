/**
 * Tests for playback identity.
 *
 * The failure these guard against is "the video restarted by itself": it played
 * in the composer dock while the answer streamed, then jumped back to 0:00 the
 * moment the card moved into the finished message.
 *
 * A YouTube player cannot be interrogated from here — its position lives inside
 * a cross-origin iframe. So the invariant is tested one level down, at the
 * decision that destroys it: an identity that has not changed must not reset
 * the card.
 */

import {describe, expect, it} from 'vitest';
import {playbackIdentity, shouldResetCard} from './video-playback-identity';

const kesariya = {
  query: 'Kesariya',
  video: {videoId: 'BddP6PYo2gs', watchUrl: 'https://www.youtube.com/watch?v=BddP6PYo2gs'},
  at: 1_700_000_000_000,
};

describe('playbackIdentity', () => {
  it('is empty for no playback', () => {
    expect(playbackIdentity(null)).toBe('');
    expect(playbackIdentity(undefined)).toBe('');
  });

  it('identifies a video by its id', () => {
    expect(playbackIdentity(kesariya)).toContain('BddP6PYo2gs');
  });

  it('is stable across a live-to-stored round trip', () => {
    // The exact handoff that caused the restart: the same video, now stored.
    const stored = {...kesariya, at: undefined};
    expect(playbackIdentity(stored)).toBe(playbackIdentity(kesariya));

    // A fresh `at` — what `fromStoredVideo` supplies when the field is missing —
    // must not read as a new video.
    const restamped = {...kesariya, at: Date.now()};
    expect(playbackIdentity(restamped)).toBe(playbackIdentity(kesariya));
  });

  it('changes when a different video is picked', () => {
    const other = {
      ...kesariya,
      video: {videoId: 'dQw4w9WgXcQ', watchUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'},
    };
    expect(playbackIdentity(other)).not.toBe(playbackIdentity(kesariya));
  });

  it('changes when a retry searches different words', () => {
    expect(playbackIdentity({...kesariya, query: 'Kesariya Brahmastra'})).not.toBe(
      playbackIdentity(kesariya),
    );
  });

  it('falls back to the URL when the id is missing', () => {
    const byUrl = {query: 'q', video: {videoId: null, watchUrl: 'https://youtu.be/abc12345678'}};
    expect(playbackIdentity(byUrl)).toContain('https://youtu.be/abc12345678');
  });

  it('ignores surrounding whitespace', () => {
    const padded = {
      query: '  Kesariya  ',
      video: {videoId: ' BddP6PYo2gs '},
    };
    expect(playbackIdentity(padded)).toBe('BddP6PYo2gs|Kesariya');
  });

  it('identifies a still-loading search by its query alone', () => {
    expect(playbackIdentity({query: 'Kesariya', video: null})).toBe('|Kesariya');
  });

  it('treats junk as empty rather than throwing', () => {
    expect(playbackIdentity({} as never)).toBe('');
    expect(playbackIdentity({query: 42 as never})).toBe('');
  });
});

describe('shouldResetCard', () => {
  it('does not reset when the identity is unchanged', () => {
    // This is the bug. Before the fix, this reset fired on the handoff, which
    // unmounted `started` back to the poster and rebuilt the iframe.
    expect(shouldResetCard('BddP6PYo2gs|Kesariya', 'BddP6PYo2gs|Kesariya')).toBe(false);
  });

  it('resets when the video changes', () => {
    expect(shouldResetCard('a|x', 'b|x')).toBe(true);
  });

  it('resets when a search lands for the first time', () => {
    expect(shouldResetCard('', 'BddP6PYo2gs|Kesariya')).toBe(true);
  });
});
