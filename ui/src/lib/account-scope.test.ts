/**
 * Account isolation in the browser.
 *
 * These are security properties, so each test names the leak it prevents rather
 * than describing a function signature.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  abortAllForUser,
  inFlightCount,
  trackRequest,
  withAccountScope,
} from './account-scope';

afterEach(() => {
  abortAllForUser();
  vi.restoreAllMocks();
});

describe('trackRequest', () => {
  it('aborts a tracked request when the account changes', () => {
    const controller = new AbortController();
    trackRequest(controller);

    abortAllForUser();

    expect(controller.signal.aborted).toBe(true);
  });

  it('aborts every in-flight request, not just the newest', () => {
    // A chat stream and a document upload can be open at once; leaving either
    // running after an account switch writes the wrong user's data.
    const a = new AbortController();
    const b = new AbortController();
    const c = new AbortController();
    trackRequest(a);
    trackRequest(b);
    trackRequest(c);

    abortAllForUser();

    expect([a, b, c].every(controller => controller.signal.aborted)).toBe(true);
  });

  it('stops tracking once the request settles', () => {
    // Without this the set grows for the life of the tab, and a long session
    // aborts thousands of dead controllers on sign-out.
    const controller = new AbortController();
    const untrack = trackRequest(controller);

    expect(inFlightCount()).toBe(1);
    untrack();
    expect(inFlightCount()).toBe(0);

    abortAllForUser();
    expect(controller.signal.aborted).toBe(false);
  });

  it('unregistering twice is harmless', () => {
    const controller = new AbortController();
    const untrack = trackRequest(controller);
    untrack();
    expect(() => untrack()).not.toThrow();
    expect(inFlightCount()).toBe(0);
  });

  it('aborting an already-aborted controller does not throw', () => {
    // The sign-out handler runs unconditionally; a settled controller must not
    // break the loop that aborts the rest.
    const settled = new AbortController();
    const live = new AbortController();
    settled.abort();
    trackRequest(settled);
    trackRequest(live);

    expect(() => abortAllForUser()).not.toThrow();
    expect(live.signal.aborted).toBe(true);
  });

  it('clears the registry after aborting', () => {
    trackRequest(new AbortController());
    trackRequest(new AbortController());

    abortAllForUser();

    expect(inFlightCount()).toBe(0);
  });
});

describe('withAccountScope', () => {
  /*
   * `currentScope()` reads Firebase, which is not configured in tests, so it
   * returns undefined. That is exactly the signed-out generation — which makes
   * "signed-out result is dropped after a switch" and "result for the live
   * generation applies" both testable without mocking the SDK.
   */

  it('applies a result that belongs to the live account', () => {
    const apply = vi.fn();
    const scoped = withAccountScope(undefined, apply);

    scoped('documents for the current user');

    expect(apply).toHaveBeenCalledWith('documents for the current user');
  });

  it('drops a result from a previous account', () => {
    // This is the headline case: A's in-flight response must not populate B.
    const apply = vi.fn();
    const scoped = withAccountScope('user-a', apply);

    scoped('user A documents');

    expect(apply).not.toHaveBeenCalled();
  });

  it('drops a result that arrives after sign-out', () => {
    const apply = vi.fn();
    const scoped = withAccountScope('user-a', apply);

    // No assertion on Firebase state: signed out is simply a different scope.
    scoped('late response');

    expect(apply).not.toHaveBeenCalled();
  });

  it('does not call the applier for a null payload from a stale scope', () => {
    // `use-documents` passes the parsed body through; a null body from the wrong
    // account must not reach `setDocuments` either.
    const apply = vi.fn();
    withAccountScope('user-a', apply)(null);

    expect(apply).not.toHaveBeenCalled();
  });
});
