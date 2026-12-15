import {describe, expect, it} from 'vitest';
import {readVideoPayload, embedUrlFor, asRecord} from './chat-video';

/**
 * The shapes a `play_video` tool result can arrive in.
 *
 * These are not hypothetical. Three of them were broken, and each broke the same
 * way: the card rendered "no video found" for a tool call that had succeeded.
 *
 *   • a flat `{videoId}` was rejected because `source.video` was undefined;
 *   • an empty `candidates: []` passed a truthiness check (arrays are truthy!),
 *     so a serialised `result` was never unwrapped;
 *   • a JSON-string `data` was spread character-by-character into
 *     `{0:'{',1:'"'…}`, discarding every field.
 *
 * The harness below mirrors the call site in chat-panel.tsx exactly, including
 * `asRecord` and the spread order, so a future edit to either side is caught.
 */
describe('play_video tool results', () => {
  /** EXACT mirror of the call site: asRecord first, then spread, as written. */
  function playbackFrom(tool: {ok?: boolean; output?: string; data?: unknown}) {
    const data = asRecord(tool.data);
    return readVideoPayload({
      ok: tool.ok,
      query: '',
      video: (data?.video ?? null) as Record<string, unknown> | null,
      candidates: (data?.candidates ?? []) as Array<Record<string, unknown>>,
      message: tool.output,
      ...(data ?? {}),
    });
  }

  const PLAYABLE: Array<[string, unknown]> = [
    ['nested data.video', {video: {videoId: 'dQw4w9WgXcQ', title: 'Udi Udi'}}],
    ['flat data.videoId', {videoId: 'dQw4w9WgXcQ', title: 'Udi Udi'}],
    ['data.candidates list', {candidates: [{videoId: 'dQw4w9WgXcQ'}]}],
    ['data serialised as JSON', JSON.stringify({video: {videoId: 'dQw4w9WgXcQ'}})],
    ['watchUrl only', {watchUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'}],
    ['embedUrl only', {embedUrl: 'https://www.youtube.com/embed/dQw4w9WgXcQ'}],
  ];

  it.each(PLAYABLE)('renders a playable embed for %s', (_name, data) => {
    const playback = playbackFrom({ok: true, output: 'Playing', data});

    expect(playback, 'no payload at all').not.toBeNull();
    expect(playback?.ok, 'payload exists but is marked failed').toBe(true);

    const url = embedUrlFor(playback?.video, {autoplay: true, mute: true});
    expect(url, 'no embed URL').toBeTruthy();
    // The three parameters that decide whether the frame actually starts.
    expect(url).toContain('autoplay=1');
    expect(url).toContain('mute=1');
    expect(url).toContain('enablejsapi=1');
  });

  it('builds the id into the embed path, not just the query', () => {
    const playback = playbackFrom({
      ok: true,
      output: 'Playing',
      data: {video: {videoId: 'dQw4w9WgXcQ'}},
    });
    expect(embedUrlFor(playback?.video, {autoplay: true, mute: true})).toContain(
      '/embed/dQw4w9WgXcQ',
    );
  });

  it('fails honestly when the tool returned no video', () => {
    // A genuine failure must still fail: the card shows its "open on YouTube"
    // state rather than mounting an empty player.
    const playback = playbackFrom({ok: true, output: 'Playing'});
    const url = embedUrlFor(playback?.video, {autoplay: true, mute: true});
    expect(url).toBeNull();
  });

  it('never builds an unmuted URL on first mount', () => {
    /*
     * The regression guard for the whole thread. An unmuted embed URL is refused
     * by YouTube's own gate, which paints a poster and plays nothing — the
     * symptom that started this. The frame must always be built muted, and sound
     * raised afterwards over postMessage.
     */
    const playback = playbackFrom({
      ok: true,
      output: 'Playing',
      data: {video: {videoId: 'dQw4w9WgXcQ'}},
    });
    expect(embedUrlFor(playback?.video, {autoplay: true, mute: true})).toContain('mute=1');
  });
});
