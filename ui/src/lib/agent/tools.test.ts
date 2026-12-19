import { describe, expect, it, vi } from 'vitest';

import { Blackboard } from './memory';
import { TOOL_SPECS, executeTool, toolsFor, type ToolContext } from './tools';
import { TOOL_NAMES, parseActions } from './protocol';
import type { AmbientContext, Artifact, PageRead, ToolName, VideoItem } from './types';

const AMBIENT: AmbientContext = {
  capturedAt: 1_766_000_000_000,
  localISO: '2026-12-15T19:35:00.000+05:30',
  timeZone: 'Asia/Kolkata',
  locale: 'en-IN',
  utcOffsetMinutes: 330,
  weekday: 'Tuesday',
  dateLong: '15 December 2026',
  timeShort: '7:35 pm',
  partOfDay: 'evening',
};

function context(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    board: new Blackboard(),
    signal: new AbortController().signal,
    role: 'researcher',
    approve: async () => true,
    ask: async () => '',
    search: async () => ({ answer: 'an answer', sources: [] }),
    clock: () => AMBIENT,
    ...overrides,
  };
}

const page = (text: string): PageRead => ({ ok: true, url: 'https://example.com/a', title: 'A page', text });

const video: VideoItem = {
  videoId: 'dQw4w9WgXcQ',
  title: 'A video',
  watchUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
  thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
};

describe('tool gating', () => {
  it('refuses a tool the role does not have', async () => {
    const result = await executeTool('run_js', { code: 'return 1' }, context({ role: 'writer' }));
    expect(result.ok).toBe(false);
    expect(result.content).toContain('not available to the writer role');
  });

  it('refuses a tool the agent narrowed away', async () => {
    const allowed: ToolName[] = ['web_search', 'final'];
    const result = await executeTool('web_read', { url: 'https://example.com' }, context({ allowed }));
    expect(result.ok).toBe(false);
    expect(result.content).toContain('not enabled for this agent');
  });

  it('teaches the parser every tool the registry can offer', () => {
    // Drift here is silent and expensive: an unknown name parses as a refusal,
    // so a new tool would look broken without any error appearing anywhere.
    const missing = TOOL_SPECS.map(spec => spec.name).filter(name => !TOOL_NAMES.includes(name));
    expect(missing).toEqual([]);
  });

  it('parses a tag for each new tool', () => {
    for (const name of ['web_read', 'youtube', 'time_now', 'location'] as const) {
      const actions = parseActions(`<tool name="${name}">{"query":"x","url":"https://example.com"}</tool>`);
      expect(actions[0]?.kind).toBe('tool');
      if (actions[0]?.kind === 'tool') {
        expect(actions[0].tool).toBe(name);
        expect(actions[0].input.__invalidTool).toBeUndefined();
      }
    }
  });

  it('lists every new tool for the general researcher', () => {
    const names = toolsFor('researcher').map(spec => spec.name);
    expect(names).toEqual(expect.arrayContaining(['web_search', 'web_read', 'youtube', 'time_now', 'location']));
  });
});

describe('web_read', () => {
  it('reads a page and gives the model its title and text', async () => {
    const fetchPage = vi.fn(async () => page('The article body.'));
    const result = await executeTool('web_read', { url: 'https://example.com/a' }, context({ fetchPage }));
    expect(result.ok).toBe(true);
    expect(result.content).toContain('# A page');
    expect(result.content).toContain('The article body.');
  });

  it('refuses a non-http URL without calling the fetcher', async () => {
    const fetchPage = vi.fn();
    const result = await executeTool('web_read', { url: 'file:///etc/passwd' }, context({ fetchPage }));
    expect(result.ok).toBe(false);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it('explains a refusal from the reader', async () => {
    const fetchPage = async () => ({ ok: false, url: 'https://x.test', text: '', error: 'Private and link-local addresses are refused.' });
    const result = await executeTool('web_read', { url: 'https://x.test' }, context({ fetchPage }));
    expect(result.ok).toBe(false);
    expect(result.content).toContain('Private and link-local addresses are refused');
  });

  it('treats an empty page as a failure with advice', async () => {
    const result = await executeTool('web_read', { url: 'https://x.test' }, context({ fetchPage: async () => page('   ') }));
    expect(result.ok).toBe(false);
    expect(result.content).toContain('no readable text');
  });

  it('degrades honestly when page reading is not wired up', async () => {
    const result = await executeTool('web_read', { url: 'https://example.com' }, context());
    expect(result.ok).toBe(false);
    expect(result.content).toContain('not available in this run');
  });

  it('spills a long page to an artifact and says so', async () => {
    const published: Artifact[] = [];
    const long = 'x'.repeat(5_000);
    const result = await executeTool(
      'web_read',
      { url: 'https://example.com/a' },
      context({ fetchPage: async () => page(long), inlineLimit: 500, publish: artifact => published.push(artifact) }),
    );
    expect(result.ok).toBe(true);
    expect(result.spilledTo).toBeDefined();
    expect(result.content).toContain('this is a preview');
    expect(published).toHaveLength(1);
  });
});

describe('youtube', () => {
  it('plays one video and publishes the artifact', async () => {
    const published: Artifact[] = [];
    const ctx = context({
      publish: artifact => published.push(artifact),
      resolveVideo: async () => ({ ok: true, query: 'lofi', best: video, candidates: [video] }),
    });

    const result = await executeTool('youtube', { action: 'play', query: 'lofi' }, ctx);
    expect(result.ok).toBe(true);
    expect(result.content).toContain('Now playing');
    expect(result.content).toContain('Do not paste the URL');
    expect(published[0].kind).toBe('video');
    expect(ctx.board.allArtifacts()[0].kind).toBe('video');
  });

  it('explains a miss instead of inventing a video', async () => {
    const result = await executeTool(
      'youtube',
      { query: 'a song that does not exist' },
      context({ resolveVideo: async () => ({ ok: false, query: 'x', candidates: [], error: 'No playable video found.' }) }),
    );
    expect(result.ok).toBe(false);
    expect(result.content).toContain('No playable video found');
  });

  it('builds a playlist from several queries', async () => {
    const published: Artifact[] = [];
    const buildPlaylistFn = vi.fn(async (input: { title: string; queries: string[] }) => ({
      title: input.title,
      items: [video, { ...video, videoId: 'aaaaaaaaaaa', title: 'Second' }],
      misses: [] as string[],
    }));

    const result = await executeTool(
      'youtube',
      { action: 'playlist', title: 'Focus', queries: ['hindi lofi', 'english focus'] },
      context({ publish: artifact => published.push(artifact), buildPlaylist: buildPlaylistFn }),
    );

    expect(buildPlaylistFn).toHaveBeenCalledOnce();
    expect(result.ok).toBe(true);
    expect(result.content).toContain('2 videos');
    expect(result.content).toContain('Do not repeat the video list');
    expect(published[0].kind).toBe('playlist');
  });

  it('reports the queries that found nothing', async () => {
    const result = await executeTool(
      'youtube',
      { action: 'playlist', queries: ['good', 'bad'] },
      context({
        buildPlaylist: async () => ({ title: 'T', items: [video], misses: ['bad'] }),
      }),
    );
    expect(result.content).toContain('Nothing found for: bad');
  });

  it('refuses an empty playlist request', async () => {
    const result = await executeTool('youtube', { action: 'playlist' }, context({ buildPlaylist: vi.fn() as never }));
    expect(result.ok).toBe(false);
    expect(result.content).toContain('needs "queries"');
  });
});

describe('time_now and location', () => {
  it('reads the fresh clock', async () => {
    const result = await executeTool('time_now', {}, context());
    expect(result.ok).toBe(true);
    expect(result.content).toContain('Tuesday, 15 December 2026');
    expect(result.content).toContain('Asia/Kolkata');
    expect(result.content).toContain('UTC+05:30');
  });

  it('says the clock is unavailable rather than inventing a date', async () => {
    const result = await executeTool('time_now', {}, context({ clock: undefined }));
    expect(result.ok).toBe(false);
  });

  it('returns the coarse place with a caveat', async () => {
    const result = await executeTool(
      'location',
      {},
      context({ geo: () => ({ city: 'Mawana', region: 'Uttar Pradesh', country: 'India', approximate: true, source: 'ip' }) }),
    );
    expect(result.ok).toBe(true);
    expect(result.content).toContain('Mawana, Uttar Pradesh, India');
    expect(result.content).toContain('say "around"');
  });

  it('tells the model to ask when the place is unknown', async () => {
    const result = await executeTool('location', {}, context());
    expect(result.ok).toBe(false);
    expect(result.content).toContain('Ask them');
  });
});

describe('the older tools still behave', () => {
  it('saves and reads a note', async () => {
    const ctx = context();
    await executeTool('memory_write', { key: 'decision:db', value: 'Postgres' }, ctx);
    const read = await executeTool('memory_read', { key: 'decision:db' }, ctx);
    expect(read.content).toContain('Postgres');
  });

  it('writes and reads an artifact', async () => {
    const ctx = context();
    await executeTool('artifact_write', { name: 'notes.md', kind: 'note', content: 'hello' }, ctx);
    const read = await executeTool('artifact_read', { name: 'notes.md' }, ctx);
    expect(read.content).toContain('hello');
  });

  it('refuses artifact_write without content', async () => {
    const result = await executeTool('artifact_write', { name: 'x.md' }, context());
    expect(result.ok).toBe(false);
  });

  it('does not run code the person declined', async () => {
    const result = await executeTool('run_js', { code: 'return 1' }, context({ role: 'coder', approve: async () => false }));
    expect(result.ok).toBe(false);
    expect(result.content).toContain('Do not retry');
  });
});
