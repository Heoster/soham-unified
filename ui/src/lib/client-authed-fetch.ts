/**
 * `fetch` with the signed-in user's token attached.
 *
 * ── Why this exists beside `sohamFetch` ─────────────────────────────────────
 *
 * `sohamFetch` talks to the backend through `/api/soham/*` and handles token
 * refresh, 401 retries and auth-ready waiting. This is the same idea for the
 * Next.js routes that live at `/api/ai/*`, `/api/tts`, `/api/transcribe`,
 * `/api/upload-image` — they are not behind the proxy, so they need the header
 * attached at the call site.
 *
 * Those routes now require a verified user (they call models on the deployment's
 * key), which means every caller has to send `X-User-Token`. Doing that by hand
 * in each component is how one forgotten call site becomes "feature silently
 * broken for signed-in users", so it lives here.
 *
 * ── What it deliberately does not do ────────────────────────────────────────
 *
 * It never throws when nobody is signed in. The request goes out without a
 * token, the route answers 401 `SIGN_IN_REQUIRED`, and the caller decides what
 * to show. A helper that threw would need every call site to know about auth.
 */

import { getAuth, onAuthStateChanged } from 'firebase/auth';

import { app } from './firebase';

/** Header the API routes read. Mirrors `USER_TOKEN_HEADER` in the proxy. */
export const USER_TOKEN_HEADER = 'X-User-Token';

/** Firebase restoration is local and fast; this is a ceiling, not a delay. */
const AUTH_READY_TIMEOUT_MS = 3_000;

let authReady: Promise<void> | undefined;

/**
 * Wait for Firebase to finish restoring the session.
 *
 * Without this, the first call after a reload goes out with no token and the
 * user sees "please sign in" while already signed in — the same first-paint bug
 * `sohamFetch` documents, in the other half of the app.
 */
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

/** Test hook: forget that auth settled. */
export function __resetClientAuthReadyForTests(): void {
  authReady = undefined;
}

/**
 * `fetch` with `X-User-Token` when there is a user.
 *
 * A missing or expired token is not guessed at here: the route refuses and says
 * why, which is the only place that can be authoritative about it.
 */
export async function authedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  await waitForAuthReady();

  const headers = new Headers(init.headers);

  try {
    const user = getAuth(app).currentUser;
    if (user) {
      const token = await user.getIdToken();
      // The account may have changed while the token was being fetched.
      if (getAuth(app).currentUser?.uid === user.uid) {
        headers.set(USER_TOKEN_HEADER, token);
      }
    } else {
      headers.delete(USER_TOKEN_HEADER);
    }
  } catch {
    // No Firebase, or it threw during restoration: send the request anonymously
    // and let the route answer 401 — that is a state the UI already handles.
  }

  return fetch(input, { ...init, headers });
}
