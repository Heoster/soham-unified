/**
 * Account isolation for the browser.
 *
 * ── The problem this solves ───────────────────────────────────────────────────
 *
 * Backend authorisation decides what a *request* may read. It cannot remove
 * another account's data that is already on screen, in memory or in IndexedDB.
 * When user A signs out and B signs in on the same device, every one of these is
 * a leak path:
 *
 *   • A's messages still mounted in the chat list;
 *   • A's documents still in a `useState`;
 *   • an in-flight request for A that resolves *after* B signed in, writing A's
 *     answer into B's conversation;
 *   • a fetch that was never aborted, still streaming tokens to a screen that is
 *     now B's.
 *
 * ── The two mechanisms ───────────────────────────────────────────────────────
 *
 * 1. `useAccountScope(uid)` is a token that changes whenever the account does.
 *    Async code captures it before awaiting and compares after; a mismatch means
 *    "this result belongs to someone else — drop it".
 *
 * 2. `abortAllForUser()` aborts every in-flight stream. This is the part that
 *    stops the *next* token rather than merely ignoring it, which matters for
 *    streaming where a stale write can land between renders.
 *
 * Both are deliberately dependency-free so they can be called from anywhere,
 * including a sign-out handler that runs before React has re-rendered.
 */

'use client';

import { useEffect, useRef } from 'react';

/** Every abort controller registered for the current period of possession. */
const inFlight = new Set<AbortController>();

/**
 * Register a controller so it is aborted when the account changes.
 *
 * Returns a cleanup that unregisters it, to be called when the request settles
 * normally — otherwise the set grows forever in a long-lived tab.
 */
export function trackRequest(controller: AbortController): () => void {
  inFlight.add(controller);
  return () => {
    inFlight.delete(controller);
  };
}

/**
 * Abort everything in flight.
 *
 * Called on sign-out, sign-in and account switch. Aborting is idempotent, so a
 * controller that already finished is harmless.
 */
export function abortAllForUser(): void {
  for (const controller of inFlight) {
    try {
      controller.abort();
    } catch {
      // A controller that throws on abort is already settled; nothing to do.
    }
  }
  inFlight.clear();
}

/** Exposed for tests. Reading it in app code would couple screens to timing. */
export function inFlightCount(): number {
  return inFlight.size;
}

/**
 * A value that changes when the signed-in account changes.
 *
 * `undefined` while signed out — distinct from any uid, so "signed out" is its
 * own generation rather than an empty string that might match a real one.
 */
export function useAccountScope(uid: string | undefined): string | undefined {
  const previous = useRef<string | undefined>(uid);

  useEffect(() => {
    if (previous.current === uid) return;

    /*
     * The account changed. Anything still running was started for the previous
     * user, so it is aborted here rather than left to finish against a screen
     * that no longer belongs to it.
     *
     * This runs on the transition to signed-out too, which is the case that
     * matters most: a stream that keeps writing after sign-out would paint A's
     * answer over the signed-out screen.
     */
    abortAllForUser();
    previous.current = uid;
  }, [uid]);

  return uid;
}

/**
 * Wrap an async result so it only applies to the account that asked for it.
 *
 * ```ts
 * const scope = useAccountScope(user?.uid);
 * const load = withAccountScope(scope, data => setDocuments(data));
 * ```
 *
 * The returned function reads the *live* uid at call time rather than at
 * closure time, so it is still correct for a component that has re-rendered
 * since the request began.
 */
export function withAccountScope<T>(
  scope: string | undefined,
  apply: (value: T) => void,
): (value: T) => void {
  return (value: T) => {
    if (currentScope() !== scope) return;
    apply(value);
  };
}

/**
 * The uid as Firebase reports it *right now*.
 *
 * Imported lazily so this module stays usable in tests and during server render,
 * where the Firebase SDK has no auth instance.
 */
function currentScope(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    /*
     * `require` rather than a top-level import: this module is pulled in by
     * plain functions as well as hooks, and a static import of the Firebase SDK
     * would drag it into any bundle that touches account scoping — including the
     * server-rendered chunks, where there is no auth instance to ask.
     */
    const {getAuth} = require('firebase/auth') as typeof import('firebase/auth');
    const {app} = require('./firebase') as typeof import('./firebase');
    return getAuth(app).currentUser?.uid;
  } catch {
    return undefined;
  }
}
