import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildPlaylist,
  embedSrc,
  parseMediaArtifact,
  parseVideoResolution,
  playlistArtifactInput,
  resolveVideo,
  thumbnailUrl,
  toVideoItem,
  videoArtifactInput,
  watchUrl,
} from './media';
import type { Artifact, VideoItem, VideoResolution } from './types';

const item = (videoId: string, title = `Video ${videoId}`): VideoItem => ({
  videoId,
  title,
  watchUrl: watchUrl(videoId),
  embedUrl: embedSrc(videoId),
  thumbnailUrl: thumbnailUrl(videoId),
});

describe('toVideoItem', () => {
  it('accepts a real eleven-character id', () => {
    expect(toVideoItem({ videoId: 'dQw4w9WgXcQ', title: 'Never' })?.videoId).toBe('dQw4w9WgXcQ');
  });

  it('refuses an id of the wrong shape rather than making a broken player', () => {
    expect(toVideoItem({ videoId: 'short', title: 'x' })).toBeUndefined();
    expect(toVideoItem({ videoId: 'dQw4w9WgXcQ!' })).toBeUndefined();
    expect(toVideoItem({ title: 'no id at all' })).toBeUndefined();
    expect(toVideoItem(null)).toBeUndefined();
  });

  it('fills the URLs it can derive', () => {
    const parsed = toVideoItem({ videoId: 'dQw4w9WgXcQ' });
    expect(parsed?.embedUrl).toContain('youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(parsed?.thumbnailUrl).toContain('i.ytimg.com');
    expect(parsed?.title).toContain('dQw4w9WgXcQ');
  });
});

describe('parseVideoResolution', () => {
  it('takes the chosen video from the top level', () => {
    const parsed = parseVideoResolution(
      { ok: true, videoId: 'aaaaaaaaaaa', title: 'Lofi', candidates: [{ videoId: 'bbbbbbbbbbb', title: 'Other' }] },
      'lofi',
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.best?.videoId).toBe('aaaaaaaaaaa');
    expect(parsed.candidates.map(candidate => candidate.videoId)).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb']);
  });

  it('deduplicates the chosen video out of the candidate list', () => {
    const parsed = parseVideoResolution(
      {
        ok: true,
        candidates: [
          { videoId: 'ccccccccccc', title: 'One' },
          { videoId: 'ccccccccccc', title: 'One again' },
        ],
      },
      'query',
    );
    expect(parsed.candidates).toHaveLength(1);
  });

  it('reports failure with the service message', () => {
    const parsed = parseVideoResolution({ ok: false, error: 'nothing found' }, 'query');
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toBe('nothing found');
    expect(parsed.candidates).toEqual([]);
  });

  it('is defensive about junk', () => {
    expect(parseVideoResolution(null, 'query').ok).toBe(false);
    expect(parseVideoResolution('text', 'query').ok).toBe(false);
  });
});

describe('resolveVideo', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('does not call the network for an empty query', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const result = await resolveVideo('   ');
    expect(result.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('passes the query and parses the answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ ok: true, videoId: 'aaaaaaaaaaa', title: 'Focus lofi' }), { status: 200 }),
      ),
    );
    const result = await resolveVideo('focus lofi');
    expect(result.best?.title).toBe('Focus lofi');
  });

  it('turns an HTTP failure into a readable error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 502 })));
    const result = await resolveVideo('focus');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('502');
  });
});

describe('buildPlaylist', () => {
  const resolver = (map: Record<string, VideoItem[]>) =>
    vi.fn(async (query: string): Promise<VideoResolution> => ({
      ok: true,
      query,
      best: map[query]?.[0],
      candidates: map[query] ?? [],
    }));

  it('interleaves the queries in round-robin order', async () => {
    const resolve = resolver({
      hindi: [item('aaaaaaaaaaa'), item('bbbbbbbbbbb')],
      english: [item('ccccccccccc'), item('ddddddddddd')],
    });
    const playlist = await buildPlaylist({ title: 'Focus', queries: ['hindi', 'english'], resolve });
    expect(playlist.items.map(entry => entry.videoId)).toEqual([
      'aaaaaaaaaaa',
      'ccccccccccc',
      'bbbbbbbbbbb',
      'ddddddddddd',
    ]);
  });

  it('drops duplicates across queries', async () => {
    const shared = item('aaaaaaaaaaa');
    const resolve = resolver({ one: [shared], two: [shared, item('bbbbbbbbbbb')] });
    const playlist = await buildPlaylist({ title: 'Mix', queries: ['one', 'two'], resolve });
    expect(playlist.items).toHaveLength(2);
  });

  it('respects the limit and the hard cap', async () => {
    const many = Array.from({ length: 10 }, (_, index) => item(`aaaaaaaaa${String(index).padStart(2, '0')}`));
    const resolve = resolver({ big: many });
    expect((await buildPlaylist({ title: 'Big', queries: ['big'], limit: 3, resolve })).items).toHaveLength(3);
    expect((await buildPlaylist({ title: 'Big', queries: ['big'], limit: 999, resolve })).items.length).toBeLessThanOrEqual(12);
  });

  it('says which queries found nothing', async () => {
    const resolve = resolver({ good: [item('aaaaaaaaaaa')] });
    const playlist = await buildPlaylist({ title: 'Half', queries: ['good', 'missing'], resolve });
    expect(playlist.misses).toEqual(['missing']);
  });

  it('survives one query failing', async () => {
    const resolve = vi.fn(async (query: string) => {
      if (query === 'boom') throw new Error('network');
      return { ok: true, query, best: item('aaaaaaaaaaa'), candidates: [item('aaaaaaaaaaa')] } as VideoResolution;
    });
    const playlist = await buildPlaylist({ title: 'Mixed', queries: ['boom', 'fine'], resolve });
    expect(playlist.items).toHaveLength(1);
  });

  it('is empty, not broken, with no queries', async () => {
    const playlist = await buildPlaylist({ title: 'Nothing', queries: [], resolve: vi.fn() });
    expect(playlist.items).toEqual([]);
  });
});

describe('artifacts', () => {
  const artifact = (kind: Artifact['kind'], content: string): Pick<Artifact, 'kind' | 'content'> => ({ kind, content });

  it('names a video artifact after its title', () => {
    const input = videoArtifactInput(item('aaaaaaaaaaa', 'Lo-Fi Beats — Study'), 'lofi study');
    expect(input.kind).toBe('video');
    expect(input.name).toBe('video/lo-fi-beats-study.json');
    expect(JSON.parse(input.content).item.videoId).toBe('aaaaaaaaaaa');
  });

  it('round-trips a playlist', () => {
    const input = playlistArtifactInput('Morning Focus', [item('aaaaaaaaaaa'), item('bbbbbbbbbbb')]);
    const parsed = parseMediaArtifact({ kind: 'playlist', content: input.content });
    expect(parsed?.type).toBe('playlist');
    if (parsed?.type === 'playlist') expect(parsed.items).toHaveLength(2);
  });

  it('reads a video back', () => {
    const parsed = parseMediaArtifact(artifact('video', JSON.stringify({ type: 'video', item: item('aaaaaaaaaaa') })));
    expect(parsed?.type).toBe('video');
  });

  it('returns null for text artifacts and broken JSON', () => {
    expect(parseMediaArtifact(artifact('note', 'hello'))).toBeNull();
    expect(parseMediaArtifact(artifact('video', '{not json'))).toBeNull();
    expect(parseMediaArtifact(artifact('playlist', JSON.stringify({ items: [] })))).toBeNull();
  });
});
