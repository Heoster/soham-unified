/**
 * Device memory sync: what leaves the browser, and what refuses to.
 *
 * The tests care about two things, because they are the two ways this feature
 * can hurt someone: sending facts it should not (cross-owner, disabled,
 * duplicated), and treating a failed sync as "delete everything".
 */

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {
  MAX_PAYLOAD_ITEM_CHARS,
  MAX_PAYLOAD_MEMORIES,
  SESSION_KEY_HEADER,
  buildMemoryPayload,
  forgetDeviceSession,
  getSessionKey,
  sessionHeaders,
  syncFinishedTurn,
} from '@/lib/device-memory-sync';

type Entry = {
  content: string;
  category: 'preference' | 'fact' | 'context' | 'skill';
  enabled: boolean;
};

const entry = (content: string, overrides: Partial<Entry> = {}): Entry => ({
  content,
  category: 'fact',
  enabled: true,
  ...overrides,
});

/**
 * A stand-in for `window.sessionStorage`.
 *
 * The suite runs in the node environment, so there is no DOM to borrow. Posting
 * a fake `window` is cheaper than adding jsdom for six tests, and `blockReads`
 * is how the "storage is denied" branch gets exercised at all.
 */
function installWindow(options: {blockReads?: boolean} = {}) {
  const store = new Map<string, string>();
  const sessionStorage = {
    getItem(key: string) {
      if (options.blockReads) throw new Error('denied');
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };
  vi.stubGlobal('window', {sessionStorage});
  return {store, sessionStorage};
}

beforeEach(() => {
  installWindow();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('buildMemoryPayload', () => {
  it('sends only enabled entries, as text and category', () => {
    const payload = buildMemoryPayload([
      entry('Prefers short answers', { category: 'preference' }),
      entry('Retired preference', { enabled: false }),
      entry('Lives in Mawana'),
    ]);

    expect(payload).toEqual([
      {content: 'Prefers short answers', category: 'preference'},
      {content: 'Lives in Mawana', category: 'fact'},
    ]);
    // The owner never travels: the backend has no use for it and every use of it
    // would be a chance to pair a fact with the wrong person.
    expect(JSON.stringify(payload)).not.toContain('user');
  });

  it('trims, drops empties and de-duplicates case-insensitively', () => {
    const payload = buildMemoryPayload([
      entry('  Trains at 6am  '),
      entry('trains at 6am'),
      entry('   '),
    ]);

    expect(payload).toEqual([{content: 'Trains at 6am', category: 'fact'}]);
  });

  it('caps both the count and the length of each fact', () => {
    const many = buildMemoryPayload(
      Array.from({length: MAX_PAYLOAD_MEMORIES + 25}, (_, index) => entry(`fact ${index}`)),
    );
    expect(many).toHaveLength(MAX_PAYLOAD_MEMORIES);

    const long = buildMemoryPayload([entry('x'.repeat(MAX_PAYLOAD_ITEM_CHARS + 100))]);
    expect(long[0].content).toHaveLength(MAX_PAYLOAD_ITEM_CHARS);
  });

  it('falls back to a known category rather than forwarding a strange one', () => {
    const payload = buildMemoryPayload([
      {...entry('Something'), category: 'root-access' as never},
    ]);
    expect(payload[0].category).toBe('fact');
  });
});

describe('session key', () => {
  it('is stable within a tab and long enough to be unguessable', () => {
    const first = getSessionKey();
    const second = getSessionKey();

    expect(first).toBeTruthy();
    expect(first).toBe(second);
    expect(first!.length).toBeGreaterThanOrEqual(16);
    expect(first).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('replaces a stored value that does not look like a key', () => {
    window.sessionStorage.setItem('soham.session.key', 'bad key!');
    const key = getSessionKey();
    expect(key).toBeTruthy();
    expect(key).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('expresses itself as a header, and as nothing when storage is blocked', () => {
    expect(sessionHeaders()).toEqual({[SESSION_KEY_HEADER]: getSessionKey()});

    installWindow({blockReads: true});
    expect(getSessionKey()).toBeUndefined();
    expect(sessionHeaders()).toEqual({});
  });

  it('is absent on the server, where there is no window at all', async () => {
    vi.unstubAllGlobals();
    const {getSessionKey: fresh} = await import('@/lib/device-memory-sync');
    expect(fresh()).toBeUndefined();
    expect(fresh.name).toBe('getSessionKey');
  });
});

describe('syncFinishedTurn', () => {
  const memories = [{content: 'Prefers short answers', category: 'preference' as const}];

  it('returns the merged list the service produced', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          memories: [
            {content: 'Prefers short answers', category: 'preference'},
            {content: 'Lives in Mawana', category: 'fact'},
          ],
        }),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const merged = await syncFinishedTurn({
      userMessage: 'I live in Mawana',
      assistantResponse: 'Noted.',
      memories,
    });

    expect(merged).toEqual([
      {content: 'Prefers short answers', category: 'preference'},
      {content: 'Lives in Mawana', category: 'fact'},
    ]);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/soham/device/memory/turn');
    expect((init.headers as Record<string, string>)[SESSION_KEY_HEADER]).toBeTruthy();
    expect(JSON.parse(init.body as string)).toMatchObject({
      userMessage: 'I live in Mawana',
      assistantResponse: 'Noted.',
    });
  });

  it('returns null on a failed request so the caller keeps what it has', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nope', {status: 502})));
    expect(
      await syncFinishedTurn({userMessage: 'a', assistantResponse: 'b', memories}),
    ).toBeNull();
  });

  it('returns null when the network throws, rather than rejecting into the turn', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect(
      await syncFinishedTurn({userMessage: 'a', assistantResponse: 'b', memories}),
    ).toBeNull();
  });

  it('ignores a response that is not a list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({success: true, memories: 'all of them'}), {status: 200}),
      ),
    );
    expect(
      await syncFinishedTurn({userMessage: 'a', assistantResponse: 'b', memories}),
    ).toBeNull();
  });
});

describe('forgetDeviceSession', () => {
  it('sends the session key so the server can drop its scratchpad', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', {status: 200}));
    vi.stubGlobal('fetch', fetchMock);

    await forgetDeviceSession();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/soham/device/memory/session');
    expect(init.method).toBe('DELETE');
    expect((init.headers as Record<string, string>)[SESSION_KEY_HEADER]).toBeTruthy();
  });

  it('never throws when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    await expect(forgetDeviceSession()).resolves.toBeUndefined();
  });
});
