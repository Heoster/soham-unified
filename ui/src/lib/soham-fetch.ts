/**
 * Authenticated requests to the SOHAM backend.
 *
 * ── Why this file exists ──────────────────────────────────────────────────────
 *
 * The backend now requires *verified* identity for anything personal:
 *
 *   401 USER_AUTH_REQUIRED   no token was sent
 *   401 INVALID_USER_TOKEN   the token was rejected
 *   403 USER_ID_MISMATCH     the token is valid but is not the user named
 *
 * A `userId` in a body or a query string is **not** authentication — it is a
 * claim the caller can type. The only thing the backend trusts is the Firebase
 * ID token, and it derives the identity from that token itself.
 *
 * So every authenticated call must carry `X-User-Token`. Putting that in
 * individual screens means one forgotten call site is a broken feature, so all
 * of them go through `sohamFetch` here.
 *
 * ── Two headers, two jobs ─────────────────────────────────────────────────────
 *
 *   Authorization: Bearer <SOHAM_API_KEY>   authenticates the APPLICATION
 *   X-User-Token:  <firebase ID token>      authenticates the USER
 *
 * The API key is never needed in the browser: the Next.js proxy adds it
 * server-side from a non-public env var. This module therefore never sees it and
 * cannot leak it.
 */

import { getAuth, onAuthStateChanged, type User } from 'firebase/auth';

import { app } from './firebase';

/** Prefix for the same-origin proxy. Never the backend's address directly. */
const PROXY_PREFIX = '/api/soham';

/** Header the backend reads. Exported so tests and the proxy agree on the name. */
export const USER_TOKEN_HEADER = 'X-User-Token';

/**
 * A failed backend call, with the parts of the response worth showing.
 *
 * `code` is the backend's machine-readable error (`USER_AUTH_REQUIRED`,
 * `SHARED_KNOWLEDGE_QUARANTINED`, …). It is deliberately kept separate from
 * `message`, because the UI branches on the code and shows the message.
 */
export class SohamApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SohamApiError';
  }

  /** The token is missing, expired or rejected — the fix is to sign in again. */
  get isAuthError(): boolean {
    return this.status === 401;
  }

  /** The session is valid but is being used for someone else's data. */
  get isOwnerMismatch(): boolean {
    return this.status === 403 && this.code === 'USER_ID_MISMATCH';
  }
}

/** Firebase auth, or null where the SDK is unavailable (server render, tests). */
function currentUser(): User | null {
  try {
    return getAuth(app).currentUser;
  } catch {
    // `getAuth` throws before Firebase is configured. That is not an error
    // worth surfacing: an unconfigured app simply has no signed-in user.
    return null;
  }
}

/**
 * Resolves once Firebase has finished restoring the session.
 *
 * ── The bug this fixes ────────────────────────────────────────────────────────
 *
 * `getAuth().currentUser` is a *synchronous snapshot*, and on the first render
 * after a reload it is **null even for a signed-in user**: Firebase restores the
 * session from IndexedDB asynchronously and only then populates `currentUser`.
 *
 * Treating that moment as "signed out" meant the very first requests of a page
 * load went out with no `X-User-Token`, the backend correctly answered
 * `401 USER_AUTH_REQUIRED`, and the UI showed a signed-in user an empty
 * conversation with no documents. Nothing was wrong with their session — the
 * token simply had not been minted yet.
 *
 * `onAuthStateChanged` fires its first callback precisely when restoration
 * finishes, so it is the only reliable "auth is ready" signal. `currentUser` can
 * also be null after that, and that null is trustworthy: Firebase has looked and
 * there is genuinely no session.
 *
 * Bounded so a broken or blocked Firebase does not hang every request: after
 * `AUTH_READY_TIMEOUT_MS` the call proceeds with whatever state there is, and a
 * missing token produces an honest 401 instead of a request that never settles.
 */
const AUTH_READY_TIMEOUT_MS = 3000;

let authReady: Promise<void> | null = null;

/**
 * Test seam: forget that restoration already finished.
 *
 * In production the promise resolves once and is reused for the life of the
 * page — restoration genuinely happens once. A test that simulates a second
 * page load needs to be able to undo that, so the cache is resettable by a
 * named export rather than by reaching into module internals.
 */
export function __resetAuthReadyForTests(): void {
  authReady = null;
}

function waitForAuthReady(): Promise<void> {
  if (authReady) return authReady;

  authReady = new Promise<void>(resolve => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };

    const timer = setTimeout(finish, AUTH_READY_TIMEOUT_MS);

    try {
      const unsubscribe = onAuthStateChanged(
        getAuth(app),
        () => {
          // The first callback means restoration is done. Later ones are real
          // sign-in/sign-out events and are handled by `useAccountScope`.
          unsubscribe();
          finish();
        },
        () => {
          unsubscribe();
          finish();
        },
      );
    } catch {
      // Firebase unconfigured: there is no session to wait for.
      finish();
    }
  });

  return authReady;
}

export interface SohamFetchOptions {
  /**
   * Whether this call needs a signed-in user. Default true.
   *
   * Anonymous chat sets this false: it sends no `userId` and no user token, and
   * the backend treats it as stateless — no profile, documents, memory or
   * server-side history. Set it false *only* for genuinely public endpoints.
   */
  requireUser?: boolean;
  /**
   * Whether a `503 IDENTITY_UNAVAILABLE` is worth retrying once. Default true.
   *
   * Set it false for fire-and-forget writes (memory extraction): a retry cannot
   * succeed while the verifier is misconfigured, and it doubles both the failed
   * requests in the console and the noise in the backend log.
   */
  retryIdentityOutage?: boolean;
}

/**
 * Call the backend through the proxy, with the signed-in user's ID token.
 *
 * On a `401` the token is refreshed exactly once and the request retried. It is
 * never retried by dropping authentication: a private request that fails as an
 * authenticated call must not silently become an anonymous one.
 */
export async function sohamFetch(
  path: string,
  init: RequestInit = {},
  options: SohamFetchOptions = {},
): Promise<Response> {
  const requireUser = options.requireUser ?? true;
  /*
   * The identity-outage retry is right for a *read* the user is waiting on and
   * wrong for a fire-and-forget write: retrying there doubles the failed
   * requests in the console and in the backend's log without changing anything,
   * because the outage lasts as long as the misconfiguration does.
   */
  const retryIdentityOutage = options.retryIdentityOutage ?? true;

  const send = async (forceRefresh: boolean): Promise<Response> => {
    /*
     * Wait for restoration before deciding whether there is a user. Skipping
     * this is what produced 401s for signed-in visitors on first load — see
     * `waitForAuthReady` for the full story.
     */
    if (requireUser) await waitForAuthReady();

    const user = currentUser();

    if (requireUser && !user) {
      throw new SohamApiError(401, 'SIGN_IN_REQUIRED', 'Please sign in to use this feature.');
    }

    const headers = new Headers(init.headers);

    if (user) {
      const token = await user.getIdToken(forceRefresh);

      /*
       * Re-read the user after the await.
       *
       * `getIdToken` is asynchronous and can resolve after the user has signed
       * out or switched accounts. In that window the token belongs to the
       * *previous* account, so sending it would act on the wrong person's data.
       * Comparing uids costs nothing and closes that hole.
       */
      if (currentUser()?.uid !== user.uid) {
        throw new SohamApiError(401, 'SIGN_IN_REQUIRED', 'Account changed. Please try again.');
      }

      headers.set(USER_TOKEN_HEADER, token);
    } else {
      // An anonymous call must not carry a stale token from a previous session.
      headers.delete(USER_TOKEN_HEADER);
    }

    return fetch(`${PROXY_PREFIX}${path}`, {
      ...init,
      headers,
      // Every one of these responses is per-user; a cached copy would be a
      // privacy bug, not just a stale screen.
      cache: 'no-store',
    });
  };

  let response = await send(false);

  // One refresh, only if there is still a user to refresh for.
  if (response.status === 401 && currentUser()) {
    response = await send(true);
  }

  /*
   * One retry for an identity *outage*, which is not a bad session.
   *
   * `503 IDENTITY_UNAVAILABLE` means the backend could not reach the identity
   * provider to check a perfectly good token — a cold container whose signing-key
   * fetch timed out is the usual cause. Reporting that as `401` is what made a
   * healthy session look signed-out, so the status was split server-side; here,
   * retrying after a beat is what the user would otherwise have to do by hand.
   * Only that exact code is retried: a 503 from anything else is a real outage.
   */
  if (retryIdentityOutage && response.status === 503 && (await isIdentityOutage(response))) {
    await new Promise(resolve => setTimeout(resolve, IDENTITY_RETRY_DELAY_MS));
    response = await send(false);
  }

  if (!response.ok) {
    throw await toApiError(response);
  }

  return response;
}

/** How long to wait before retrying a request the backend could not verify. */
const IDENTITY_RETRY_DELAY_MS = 400;

/**
 * Whether a response says "identity could not be checked", rather than any
 * other 503.
 *
 * The body is read through `clone()` so the original response is still intact
 * for `toApiError` when it is not the code we retry.
 */
async function isIdentityOutage(response: Response): Promise<boolean> {
  try {
    const body: unknown = await response.clone().json();
    return (body as {error?: unknown} | null)?.error === 'IDENTITY_UNAVAILABLE';
  } catch {
    return false;
  }
}

/**
 * Turn a non-2xx response into an error without assuming JSON.
 *
 * A proxy timeout or a crashed backend returns HTML or plain text; calling
 * `.json()` on that throws inside the error path and hides the real status.
 */
async function toApiError(response: Response): Promise<SohamApiError> {
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await response.json();
    if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
  } catch {
    // Non-JSON error body: the status alone has to carry the meaning.
  }

  const code =
    (typeof body.error === 'string' && body.error) ||
    (typeof body.code === 'string' && body.code) ||
    `HTTP_${response.status}`;

  const message =
    (typeof body.message === 'string' && body.message) ||
    (typeof body.error === 'string' && body.error) ||
    defaultMessageFor(response.status);

  return new SohamApiError(response.status, code, message);
}

/**
 * A sentence a person can act on.
 *
 * Raw backend JSON is never shown as a chat reply — it names internal services
 * and tells the user nothing to do.
 */
export function defaultMessageFor(status: number): string {
  if (status === 401) return 'Please sign in again to continue.';
  if (status === 403) return 'You do not have access to this.';
  if (status === 404) return 'That was not found.';
  if (status === 429) return 'Too many requests — please wait a moment.';
  if (status >= 500) return 'SOHAM could not complete that request. Please try again.';
  return 'The request could not be completed.';
}

/**
 * The message to show for a failed call.
 *
 * Keeps the backend's own wording when it wrote one for humans, and falls back
 * to the status otherwise. Never returns a stack trace or raw JSON.
 */
export function userMessageFor(error: unknown): string {
  if (error instanceof SohamApiError) {
    switch (error.code) {
      case 'USER_AUTH_REQUIRED':
      case 'INVALID_USER_TOKEN':
        return 'Please sign in again to continue.';
      case 'USER_ID_MISMATCH':
        return 'That data belongs to a different account. Please sign in again.';
      case 'SHARED_KNOWLEDGE_QUARANTINED':
        return 'Shared knowledge is temporarily unavailable.';
      default:
        /*
         * Only pass the backend's wording through if it reads like a sentence.
         *
         * A `message` field is usually written for a human, but not always: some
         * error paths forward a stringified object or a stack frame. Showing
         * `{"stack":"at /srv/app.js:12"}` in the chat transcript leaks internal
         * paths and tells the user nothing to act on.
         */
        return looksLikeProse(error.message) ? error.message : defaultMessageFor(error.status);
    }
  }
  return 'SOHAM could not complete that request. Please try again.';
}

/**
 * Whether a string is a human sentence rather than a serialised object, a stack
 * trace or a bare identifier.
 */
function looksLikeProse(value: string): boolean {
  const text = value.trim();
  if (text.length < 8 || text.length > 300) return false;
  // JSON, HTML, or a stack frame.
  if (/^[[{<]/.test(text)) return false;
  if (/\b(at |Error:)/.test(text) && text.includes(':')) return false;
  // Must contain a space — a bare code like INTERNAL is not a message.
  return /\s/.test(text);
}

/** Just the identity of the signed-in user, for scoping caches. */
export function currentUid(): string | null {
  return currentUser()?.uid ?? null;
}
