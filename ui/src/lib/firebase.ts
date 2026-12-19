'use client';

import {initializeApp, getApps, getApp, type FirebaseApp} from 'firebase/app';
import {GoogleAuthProvider, getAuth, type Auth} from 'firebase/auth';
import type {AppCheck} from 'firebase/app-check';

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  measurementId: process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID,
};

// Comprehensive validation to ensure Firebase config is loaded
const requiredFields = ['apiKey', 'authDomain', 'projectId', 'appId'] as const;
const missingFields = requiredFields.filter(field => 
  !firebaseConfig[field] || 
  String(firebaseConfig[field]).startsWith('YOUR_') ||
  String(firebaseConfig[field]).length < 5
);

/**
 * True when the deployment has a complete Firebase configuration.
 *
 * Exported so screens can be honest about it *before* someone types a password
 * into a form that cannot possibly work.
 */
export const firebaseConfigured = missingFields.length === 0;

if (!firebaseConfigured) {
  console.warn(
    `⚠️ Firebase configuration incomplete. Missing or invalid fields: ${missingFields.join(', ')}. ` +
    'Sign-in is unavailable; the app runs as an anonymous visitor. Set the NEXT_PUBLIC_FIREBASE_* ' +
    'environment variables to enable accounts.'
  );
}

/*
 * An unconfigured deployment still gets a syntactically valid config.
 *
 * ── Why this exists ──────────────────────────────────────────────────────────
 *
 * `getAuth()` validates the API key and throws `auth/invalid-api-key` when one
 * is missing. That throw happened inside render (`getAuth()` in a component
 * body) and inside an effect (`AuthProvider`), so a missing environment
 * variable took down the entire application behind the error boundary — a
 * configuration problem presented to every visitor as a crash.
 *
 * A missing key is not a runtime emergency: it means "this build has no
 * accounts". Filling in a placeholder makes the SDK construct an instance that
 * simply has no session, which is exactly the state the app already knows how
 * to run in (anonymous chat is a supported mode). Sign-in attempts fail with
 * the provider's own error and are surfaced by the screens that offer them.
 */
const UNCONFIGURED = {
  apiKey: 'unconfigured-soham',
  authDomain: 'soham-unconfigured.firebaseapp.com',
  projectId: 'soham-unconfigured',
  appId: '1:0:web:0',
} as const;

// Initialize Firebase — never throws, whatever the environment says.
const app: FirebaseApp = !getApps().length
  ? initializeApp({
      ...firebaseConfig,
      ...(firebaseConfigured
        ? {}
        : {
            apiKey: UNCONFIGURED.apiKey,
            authDomain: UNCONFIGURED.authDomain,
            projectId: UNCONFIGURED.projectId,
            appId: UNCONFIGURED.appId,
          }),
    })
  : getApp();

/** Memoised so a `getAuth` failure is attempted once, not on every render. */
let authInstance: Auth | null | undefined;

/**
 * The Firebase `Auth` instance, or `null` when the SDK cannot provide one.
 *
 * Use this anywhere the answer may be "no auth here" — it cannot throw, so a
 * screen can degrade to its anonymous state instead of unmounting to an error
 * page. Call sites that genuinely require a session (`signIn…`, `signOut`) get
 * the same instance and fail with a readable provider error if the deployment
 * is unconfigured.
 */
export function getFirebaseAuth(): Auth | null {
  if (authInstance !== undefined) return authInstance;

  try {
    authInstance = getAuth(app);
  } catch (error) {
    console.error(
      'Firebase auth is unavailable in this build; continuing as an anonymous visitor.',
      error,
    );
    authInstance = null;
  }

  return authInstance;
}

// App Check is disabled - it's optional and was causing ReCAPTCHA errors
// Firebase Security Rules provide sufficient protection
let appCheckInstance: AppCheck | undefined;

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: 'select_account',
});

export {app, googleProvider, appCheckInstance};
