/**
 * The authenticated request helper.
 *
 * Firebase is mocked because the point of these tests is what the helper does
 * with a token, not that Firebase can mint one — and a real token needs a
 * project, a network and a browser.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * `vi.mock` is hoisted above these declarations, so the factory cannot close
 * over anything initialised below it — it must read through `vi.hoisted`.
 */
const h = vi.hoisted(() => {
  const state = {
    uid: 'user-a' as string | null,
    issued: [] as boolean[],
    /** Simulates Firebase still restoring the session when a request starts. */
    readyDelayMs: 0,
    /** False until restoration finishes; mirrors `currentUser` being null. */
    restored: true,
  };
  const userObjects = new Map<string, {uid: string; getIdToken: (forceRefresh: boolean) => Promise<string>}>();
  return {state, userObjects};
});

vi.mock('firebase/auth', () => ({
  getAuth: () => ({
    get currentUser() {
      const uid = h.state.uid;
      if (!uid) return null;
      /*
       * Before restoration completes, Firebase's `currentUser` is null even
       * though a session exists. Without this the mock hands out a user
       * immediately and the readiness gate can never be observed — which is
       * exactly how the production 401 hid from these tests.
       */
      if (!h.state.restored) return null;
      /*
       * The same object for a given uid, as Firebase does. A fresh object per
       * access would fail the helper's identity guard, which detects an account
       * switch by comparing the user it started with to the current one.
       */
      if (!h.userObjects.has(uid)) {
        h.userObjects.set(uid, {
          uid,
          getIdToken: async (forceRefresh: boolean) => {
            h.state.issued.push(forceRefresh);
            return forceRefresh ? 'refreshed-token' : 'fresh-token';
          },
        });
      }
      return h.userObjects.get(uid)!;
    },
  }),
  /*
   * Fires its first callback on a microtask, as Firebase does once session
   * restoration completes. `h.state.readyDelayMs` lets a test hold auth in the
   * "still restoring" state and prove the helper waits.
   */
  onAuthStateChanged: (_auth: unknown, next: (user: unknown) => void, error?: (e: unknown) => void) => {
    let cancelled = false;
    const fire = () => {
      if (cancelled) return;
      h.state.restored = true;
      try {
        next(h.state.uid ? {uid: h.state.uid} : null);
      } catch (e) {
        error?.(e);
      }
    };
    if (h.state.readyDelayMs > 0) {
      h.state.restored = false;
      setTimeout(fire, h.state.readyDelayMs);
    }
    else queueMicrotask(fire);
    return () => {
      cancelled = true;
    };
  },
}));

vi.mock('./firebase', () => ({ app: {} }));

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

import {
  SohamApiError,
  USER_TOKEN_HEADER,
  __resetAuthReadyForTests,
  currentUid,
  defaultMessageFor,
  sohamFetch,
  userMessageFor,
} from './soham-fetch';

function ok(body: unknown = { success: true }): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fail(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * The headers of the nth fetch call, as a plain object.
 *
 * Keys come back **lower-cased**: `Headers` normalises names, so looking up
 * `X-User-Token` on the result silently misses. Comparisons go through
 * `USER_TOKEN_HEADER.toLowerCase()`.
 */
function sentHeaders(call = 0): Record<string, string> {
  const init = fetchMock.mock.calls[call][1] as RequestInit;
  return Object.fromEntries(new Headers(init.headers).entries());
}

const TOKEN_KEY = USER_TOKEN_HEADER.toLowerCase();

beforeEach(() => {
  h.state.uid = 'user-a';
  /*
   * Clear the identity cache too. The account-switch test replaces the `user-a`
   * object with one that flips the uid, and without this that replacement
   * survives into every later test — making each of them look like a switch.
   */
  h.userObjects.clear();
  h.state.readyDelayMs = 0;
  h.state.restored = true;
  // Each test is a fresh page load as far as restoration is concerned.
  __resetAuthReadyForTests();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(ok());
  h.state.issued.length = 0;
});

describe('sohamFetch — the token', () => {
  it('sends the Firebase ID token as X-User-Token', async () => {
    await sohamFetch('/chat/stream', { method: 'POST' });

    expect(sentHeaders()[TOKEN_KEY]).toBe('fresh-token');
  });

  it('never puts the token in a query string', async () => {
    // A token in a URL ends up in history, logs and Referer headers.
    await sohamFetch('/memory/profile?userId=user-a');

    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).not.toContain('fresh-token');
  });

  it('never sends the application API key from the browser', async () => {
    // The proxy adds it server-side; it must not be reachable from here.
    await sohamFetch('/chat');

    expect(sentHeaders().authorization).toBeUndefined();
  });

  it('routes through the same-origin proxy, never the backend host', async () => {
    await sohamFetch('/chat');

    expect(String(fetchMock.mock.calls[0][0])).toBe('/api/soham/chat');
  });

  it('asks the browser not to cache the response', async () => {
    // A cached per-user response replayed to another account is a privacy bug.
    await sohamFetch('/documents');

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.cache).toBe('no-store');
  });
});

describe('sohamFetch — signed out', () => {
  beforeEach(() => {
    h.state.uid = null;
  });

  it('refuses a private call rather than sending it anonymously', async () => {
    /*
     * The dangerous alternative is silently downgrading to anonymous: the user
     * sees an empty chat and assumes their data is gone.
     */
    await expect(sohamFetch('/documents')).rejects.toMatchObject({
      code: 'SIGN_IN_REQUIRED',
      status: 401,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows an explicitly anonymous call', async () => {
    // Anonymous chat is a feature, not an error state.
    await sohamFetch('/chat', { method: 'POST' }, { requireUser: false });

    expect(fetchMock).toHaveBeenCalled();
    expect(sentHeaders()[TOKEN_KEY]).toBeUndefined();
  });

  it('strips a stale token on an anonymous call', async () => {
    // A previous session's token must not ride along.
    await sohamFetch(
      '/chat',
      { headers: { [USER_TOKEN_HEADER]: 'leftover-token' } },
      { requireUser: false },
    );

    expect(sentHeaders()[TOKEN_KEY]).toBeUndefined();
  });
});

describe('sohamFetch — auth readiness', () => {
  /*
   * The 401s seen in production.
   *
   * Firebase restores the session asynchronously. Between the first render and
   * that moment, `currentUser` is null even for a signed-in user — so a request
   * made then carries no token and the backend answers 401 USER_AUTH_REQUIRED.
   * Nothing is wrong with the session; the token just has not been minted.
   */

  it('waits for session restoration before deciding there is no user', async () => {
    h.state.readyDelayMs = 40;
    h.state.restored = false;
    fetchMock.mockImplementation(async () => {
      // By the time the request goes out, restoration has completed.
      expect(h.userObjects.size).toBeGreaterThan(0);
      return ok();
    });

    await sohamFetch('/documents');

    expect(sentHeaders()[TOKEN_KEY]).toBe('fresh-token');
  });

  it('does not issue the request during the restoring window', async () => {
    /*
     * The regression guard, and the only assertion that actually catches the
     * bug: with no readiness gate the fetch happens immediately — while
     * `currentUser` is still null — so the header is absent and the backend
     * answers 401. Asserting on timing is what distinguishes the two.
     */
    h.state.readyDelayMs = 50;
    // Passed the moment the page loads: a session exists but `currentUser` is
    // still null. This is the state production was in when it 401'd.
    h.state.restored = false;

    let fetchedWhileRestoring = false;
    fetchMock.mockImplementation(async () => {
      if (!h.state.restored) fetchedWhileRestoring = true;
      return ok();
    });

    await sohamFetch('/documents');

    expect(fetchedWhileRestoring).toBe(false);
    expect(sentHeaders()[TOKEN_KEY]).toBe('fresh-token');
  });

  it('treats a null user after restoration as genuinely signed out', async () => {
    // This null is trustworthy: Firebase has looked and found no session.
    h.state.uid = null;

    await expect(sohamFetch('/documents')).rejects.toMatchObject({code: 'SIGN_IN_REQUIRED'});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not wait for auth on an anonymous call', async () => {
    // Anonymous chat must not be delayed by a session lookup it cannot use.
    h.state.readyDelayMs = 5000;

    await sohamFetch('/chat', {method: 'POST'}, {requireUser: false});

    expect(fetchMock).toHaveBeenCalled();
  });
});

describe('sohamFetch — refresh and retry', () => {
  it('refreshes the token once on 401 and retries', async () => {
    fetchMock.mockResolvedValueOnce(fail(401, { error: 'INVALID_USER_TOKEN' })).mockResolvedValueOnce(ok());

    await sohamFetch('/chat');

    expect(h.state.issued).toEqual([false, true]);
    
    expect(sentHeaders(1)[TOKEN_KEY]).toBe('refreshed-token');
  });

  it('gives up after one refresh rather than looping', async () => {
    fetchMock.mockResolvedValue(fail(401, { error: 'INVALID_USER_TOKEN' }));

    await expect(sohamFetch('/chat')).rejects.toBeInstanceOf(SohamApiError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry by dropping authentication', async () => {
    // Falling back to an unauthenticated retry would turn a 401 into silent
    // anonymous access to a private endpoint.
    fetchMock.mockResolvedValue(fail(401, { error: 'USER_AUTH_REQUIRED' }));

    await expect(sohamFetch('/documents')).rejects.toMatchObject({ status: 401 });
    for (let i = 0; i < fetchMock.mock.calls.length; i += 1) {
      expect(sentHeaders(i)[TOKEN_KEY]).toBeTruthy();
    }
  });

  it('does not refresh when signed out mid-request', async () => {
    fetchMock.mockImplementation(async () => {
      h.state.uid = null; // signed out while the request was in flight
      return fail(401, { error: 'USER_AUTH_REQUIRED' });
    });

    await expect(sohamFetch('/documents')).rejects.toBeInstanceOf(SohamApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('abandons a request when the account changes during token retrieval', async () => {
    /*
     * `getIdToken` is async. If the user switches accounts while it resolves,
     * the token belongs to the old account — sending it would act on the wrong
     * person's data.
     */
    h.userObjects.set('user-a', {
      uid: 'user-a',
      getIdToken: async () => {
        h.state.uid = 'user-b';
        return 'token-for-user-a';
      },
    });

    await expect(sohamFetch('/documents')).rejects.toMatchObject({ code: 'SIGN_IN_REQUIRED' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('sohamFetch — identity outage', () => {
  /*
   * `503 IDENTITY_UNAVAILABLE` is the backend saying "I could not reach the
   * identity provider to check your token". A cold container whose signing-key
   * fetch timed out does this, and it used to be reported as `401` — which made
   * a healthy session look signed-out and produced a refresh-and-reject loop.
   * The retry here is the difference between a blip the user never sees and a
   * "please sign in again" that cannot help.
   */
  it('retries once when identity could not be checked', async () => {
    fetchMock
      .mockResolvedValueOnce(fail(503, { error: 'IDENTITY_UNAVAILABLE', retryable: true }))
      .mockResolvedValueOnce(ok());

    const response = await sohamFetch('/chat/stream', { method: 'POST' });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // The token was never the problem, so it must not be needlessly refreshed.
    expect(h.state.issued).toEqual([false, false]);
  });

  it('gives up after one retry rather than looping on an outage', async () => {
    fetchMock.mockResolvedValue(fail(503, { error: 'IDENTITY_UNAVAILABLE', retryable: true }));

    await expect(sohamFetch('/chat')).rejects.toMatchObject({
      status: 503,
      code: 'IDENTITY_UNAVAILABLE',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('can be told not to retry a write that cannot succeed', async () => {
    /*
     * Fire-and-forget writes (memory extraction) opt out. A retry cannot fix a
     * misconfigured verifier, and it made the console show each such write
     * twice — three failed extracts became six identical 503s.
     */
    fetchMock.mockResolvedValue(fail(503, { error: 'IDENTITY_UNAVAILABLE', retryable: true }));

    await expect(
      sohamFetch('/memory/extract', { method: 'POST' }, { retryIdentityOutage: false }),
    ).rejects.toMatchObject({ status: 503, code: 'IDENTITY_UNAVAILABLE' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry a 503 that is not an identity outage', async () => {
    fetchMock.mockResolvedValue(fail(503, { error: 'SERVICE_UNAVAILABLE' }));

    await expect(sohamFetch('/chat')).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never asks an outage to sign in again', () => {
    const outage = new SohamApiError(
      503,
      'IDENTITY_UNAVAILABLE',
      'Sign-in could not be verified right now. Please retry — you do not need to sign in again.',
    );

    const message = userMessageFor(outage);

    expect(message).toMatch(/retry/i);
    // Not the 401 wording: there is nothing wrong with this session.
    expect(message).not.toContain(defaultMessageFor(401));
  });
});

describe('sohamFetch — errors', () => {
  it('surfaces the backend error code', async () => {
    fetchMock.mockResolvedValue(fail(403, { error: 'USER_ID_MISMATCH' }));

    await expect(sohamFetch('/documents')).rejects.toMatchObject({
      status: 403,
      code: 'USER_ID_MISMATCH',
    });
  });

  it('preserves 403 rather than flattening it', async () => {
    fetchMock.mockResolvedValue(fail(403, { error: 'SHARED_KNOWLEDGE_QUARANTINED' }));

    const error = await sohamFetch('/knowledge').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SohamApiError);
    expect((error as SohamApiError).code).toBe('SHARED_KNOWLEDGE_QUARANTINED');
  });

  it('does not throw while reading a non-JSON error body', async () => {
    // A proxy timeout returns HTML; `.json()` on that would throw inside the
    // error path and hide the real status.
    fetchMock.mockResolvedValue(new Response('<html>Bad Gateway</html>', { status: 502 }));

    await expect(sohamFetch('/chat')).rejects.toMatchObject({ status: 502 });
  });

  it('names the auth errors as auth errors', async () => {
    fetchMock.mockResolvedValue(fail(401, { error: 'USER_AUTH_REQUIRED' }));
    const error = (await sohamFetch('/chat').catch(e => e)) as SohamApiError;

    expect(error.isAuthError).toBe(true);
    expect(error.isOwnerMismatch).toBe(false);
  });

  it('flags an owner mismatch distinctly from a generic 403', async () => {
    fetchMock.mockResolvedValue(fail(403, { error: 'USER_ID_MISMATCH' }));
    const error = (await sohamFetch('/chat').catch(e => e)) as SohamApiError;

    expect(error.isOwnerMismatch).toBe(true);
  });
});

describe('user-facing messages', () => {
  it('never shows raw backend JSON as the reply', () => {
    const error = new SohamApiError(500, 'INTERNAL', '{"stack":"at /srv/app.js:12"}');
    // The UI is expected to use the code, not the payload.
    expect(userMessageFor(error)).not.toContain('{');
  });

  it('asks the user to sign in for USER_AUTH_REQUIRED', () => {
    expect(userMessageFor(new SohamApiError(401, 'USER_AUTH_REQUIRED', ''))).toMatch(/sign in/i);
  });

  it('explains an account mismatch without blaming the user', () => {
    expect(userMessageFor(new SohamApiError(403, 'USER_ID_MISMATCH', ''))).toMatch(/different account/i);
  });

  it('reports quarantined knowledge as unavailable', () => {
    expect(userMessageFor(new SohamApiError(403, 'SHARED_KNOWLEDGE_QUARANTINED', ''))).toMatch(
      /temporarily unavailable/i,
    );
  });

  it('falls back for an unknown error', () => {
    expect(userMessageFor(new Error('boom'))).toMatch(/could not complete/i);
    expect(userMessageFor('a string')).toMatch(/could not complete/i);
  });

  it('offers a retry for server failures', () => {
    expect(defaultMessageFor(503)).toMatch(/try again/i);
  });

  it('has a message for every status class', () => {
    for (const status of [401, 403, 404, 429, 500, 418]) {
      expect(defaultMessageFor(status).length).toBeGreaterThan(0);
    }
  });
});

describe('currentUid', () => {
  it('reports the live account, for cache scoping', () => {
    expect(currentUid()).toBe('user-a');
    h.state.uid = 'user-b';
    expect(currentUid()).toBe('user-b');
  });

  it('is null when signed out', () => {
    h.state.uid = null;
    expect(currentUid()).toBeNull();
  });
});
