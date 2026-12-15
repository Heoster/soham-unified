/**
 * The embed URL doubles as the iframe `key` in video-card.tsx, so a URL that
 * changes when nothing about the video changed is a video that restarts.
 *
 * These pin the two properties that matters:
 *   • the same video always yields the same string
 *   • the string does not depend on anything ambient (page origin, hydration)
 */

import {describe, expect, it} from 'vitest';
import {embedUrlFor} from './chat-video';

const video = {videoId: 'BddP6PYo2gs', title: 'Kesariya', watchUrl: 'https://youtu.be/BddP6PYo2gs'};

describe('embedUrlFor', () => {
  it('builds a youtube-nocookie embed', () => {
    expect(embedUrlFor(video)).toContain('https://www.youtube-nocookie.com/embed/BddP6PYo2gs');
  });

  it('is byte-identical for the same video', () => {
    // Identity, not just equality: this is compared as a React key.
    expect(embedUrlFor(video)).toBe(embedUrlFor({...video}));
  });

  it('does not vary with an origin argument', () => {
    // The origin used to be a parameter. The card computed it from
    // `window.location.origin`, which is undefined while rendering on the
    // server and a real string after hydration — so the key changed on mount
    // and the player reloaded. The parameter is accepted for compatibility and
    // must not affect the output.
    const bare = embedUrlFor(video);
    const withOrigin = embedUrlFor(video, {origin: 'https://soham.example'});
    expect(withOrigin).toBe(bare);
  });

  it('always asks for autoplay, even when muted', () => {
    // Autoplay describes load time. Dropping it for the muted case used to mean
    // a video that had been unmuted would reload paused when mute came back.
    expect(embedUrlFor(video, {mute: true})).toContain('autoplay=1');
    expect(embedUrlFor(video, {mute: true})).toContain('mute=1');
  });

  it('is unchanged by an autoplay:true option', () => {
    expect(embedUrlFor(video, {autoplay: true})).toBe(embedUrlFor(video));
  });

  it('differs only by the mute parameter when muted', () => {
    // `muted` is a real user choice, so a key change there is expected: the
    // frame is rebuilt to honour it.
    const loud = embedUrlFor(video, {mute: false});
    const quiet = embedUrlFor(video, {mute: true});
    expect(quiet).not.toBe(loud);
    expect(quiet.replace('&mute=1', '')).toBe(loud);
  });

  it('gives different videos different urls', () => {
    expect(embedUrlFor({videoId: 'dQw4w9WgXcQ'})).not.toBe(embedUrlFor(video));
  });

  it('returns null without a usable id', () => {
    expect(embedUrlFor(null)).toBeNull();
    expect(embedUrlFor({videoId: 'nope'})).toBeNull();
    expect(embedUrlFor({})).toBeNull();
  });

  it('recovers an id from a watch url', () => {
    expect(embedUrlFor({watchUrl: 'https://www.youtube.com/watch?v=BddP6PYo2gs'})).toContain(
      'BddP6PYo2gs',
    );
  });

  it('enables the js api so sound can change without a reload', () => {
    // `unMute` is sent over postMessage, and the YouTube player only accepts it
    // when the embed was loaded with enablejsapi=1. Without this the "Tap for
    // sound" button would do nothing at all.
    expect(embedUrlFor(video)).toContain('enablejsapi=1');
    expect(embedUrlFor(video, {mute: true})).toContain('enablejsapi=1');
  });

  it('is stable across a stored round trip', () => {
    // What the message holds after `toStoredVideo` has fewer fields than the
    // live candidate — the URL must not change because of that.
    const stored = {videoId: 'BddP6PYo2gs', watchUrl: 'https://youtu.be/BddP6PYo2gs'};
    expect(embedUrlFor(stored)).toBe(embedUrlFor(video));
  });
});
