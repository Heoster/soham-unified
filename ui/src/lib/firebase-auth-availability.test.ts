/**
 * A missing Firebase configuration must not be able to crash the app.
 *
 * What happened: `getAuth()` validates the API key and throws
 * `auth/invalid-api-key`. It was called in a component body and inside
 * `AuthProvider`'s effect, so an unset environment variable replaced the entire
 * site with "Something went wrong — we encountered an unexpected error".
 *
 * These tests pin the contract that fixes it: importing the module never
 * throws, an unconfigured build still produces a constructible Auth instance,
 * and `getFirebaseAuth()` reports "no auth" instead of raising.
 */

import { deleteApp, getApps } from 'firebase/app';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const FIREBASE_ENV = [
  'NEXT_PUBLIC_FIREBASE_API_KEY',
  'NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN',
  'NEXT_PUBLIC_FIREBASE_PROJECT_ID',
  'NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET',
  'NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID',
  'NEXT_PUBLIC_FIREBASE_APP_ID',
] as const;

const saved: Record<string, string | undefined> = {};

/**
 * The SDK keeps its own global registry of initialised apps, which
 * `vi.resetModules()` does not touch. Each case has to start with an empty one,
 * otherwise the app built by the previous case wins and the environment under
 * test is never read.
 */
async function clearFirebaseApps() {
  await Promise.all(getApps().map(app => deleteApp(app)));
}

beforeEach(async () => {
  for (const key of FIREBASE_ENV) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  await clearFirebaseApps();
  vi.resetModules();
});

afterEach(() => {
  for (const key of FIREBASE_ENV) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  vi.resetModules();
});

describe('firebase without configuration', () => {
  it('imports without throwing and reports itself unconfigured', async () => {
    const firebaseModule = await import('./firebase');

    expect(firebaseModule.firebaseConfigured).toBe(false);
  });

  it('still initialises an app, so getAuth cannot reject the key', async () => {
    const firebaseModule = await import('./firebase');

    // A placeholder keeps the SDK constructible; without one, the key check
    // throws at `getAuth()` — which is what took the app down.
    expect(firebaseModule.app.options.apiKey).toBeTruthy();
    expect(firebaseModule.app.options.apiKey).not.toBe(undefined);
  });

  it('returns an auth handle or null, but never throws', async () => {
    const firebaseModule = await import('./firebase');

    expect(() => firebaseModule.getFirebaseAuth()).not.toThrow();
    const auth = firebaseModule.getFirebaseAuth();
    expect(auth === null || typeof auth === 'object').toBe(true);
  });

  it('memoises the handle so a failure is attempted once', async () => {
    const firebaseModule = await import('./firebase');

    expect(firebaseModule.getFirebaseAuth()).toBe(firebaseModule.getFirebaseAuth());
  });
});

describe('firebase with configuration', () => {
  beforeEach(async () => {
    await clearFirebaseApps();
    vi.resetModules();
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY = 'real-key-for-tests';
    process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN = 'soham-test.firebaseapp.com';
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = 'soham-test';
    process.env.NEXT_PUBLIC_FIREBASE_APP_ID = '1:1:web:1';
  });

  it('reports itself configured and uses the real key', async () => {
    const firebaseModule = await import('./firebase');

    expect(firebaseModule.firebaseConfigured).toBe(true);
    expect(firebaseModule.app.options.apiKey).toBe('real-key-for-tests');
  });
});
