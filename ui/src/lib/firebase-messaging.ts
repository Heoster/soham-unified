/**
 * firebase-messaging.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Firebase Cloud Messaging for the browser side of SOHAM.
 *
 * This module is deliberately thin. It answers one question — "can this browser
 * hold a push token for this user, and what is it?" — and leaves the UI, the
 * permission prompt and the persistence to callers. Token registration is here
 * because it needs the signed-in uid; the Settings surface is in
 * components/settings-dialog.tsx.
 *
 * The pieces that are easy to get wrong, all handled below:
 *
 *   • Support. `isSupported()` must be awaited before `getMessaging()`. On an
 *     unsupported browser (iOS Safari before 16.4, any WebView, a http:// origin
 *     other than localhost) the SDK throws a raw FirebaseError that is useless
 *     to show a person.
 *   • The VAPID key. Required, and read here rather than at module load so a
 *     build without it still ships; a missing key is reported as a configuration
 *     problem, not as a browser failure.
 *   • The service worker. `getToken()` registers /firebase-messaging-sw.js on its
 *     own. This module never registers it by hand — doing so at a different
 *     scope would make the SDK's registration the losing one.
 *   • Permission. `Notification.requestPermission()` must be called from a real
 *     gesture. Nothing in this file prompts; callers do, from a click.
 *
 * Background delivery lives in src/app/firebase-messaging-sw.js/route.ts.
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use client';

import {getMessaging, getToken, deleteToken, onMessage, isSupported} from 'firebase/messaging';
import type {Messaging, MessagePayload} from 'firebase/messaging';
import {app} from '@/lib/firebase';
import {idbGet, idbSet, idbRemove} from '@/lib/indexed-db';

export type PushCapability =
  | 'unsupported'   // browser has no Push API / service worker
  | 'unconfigured'  // app built without a VAPID key
  | 'blocked'       // user denied, or dismissed twice (Chrome)
  | 'denied'
  | 'default'       // never asked
  | 'granted';

export type PushOutcome =
  | {ok: true; token: string}
  | {
      ok: false;
      /**
       * `unsupported` and `unconfigured` are fixed conditions. `failed` is a
       * runtime failure — a refused subscription, a worker that did not
       * register, a backend that did not accept the token — and is the one
       * case worth retrying.
       */
      reason: Exclude<PushCapability, 'granted'> | 'failed';
      message: string;
    };

/**
 * The token we most recently obtained for a given user, so a re-enable reuses
 * the live one instead of churning the push subscription.
 *
 * Scoped per user on purpose. The token itself is per browser install — two
 * accounts sharing a browser get the same FCM token — but "is this device
 * registered" is a claim about one account. A single global key made the switch
 * read as On for a second user who had never asked, and let them revoke the
 * first user's registration.
 */
const tokenKey = (userId: string) => `soham:push-token:${userId}`;

const VAPID_KEY = process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY;

/** Human-readable reason for each non-usable state. */
export const PUSH_MESSAGES: Record<Exclude<PushCapability, 'granted'>, string> = {
  unsupported:
    'This browser cannot receive notifications. On iPhone and iPad, add SOHAM to your Home Screen first — Safari only allows web push for installed apps.',
  unconfigured:
    'Notifications are not configured for this deployment. A NEXT_PUBLIC_FIREBASE_VAPID_KEY is required from the Firebase console (Project settings → Cloud Messaging → Web Push certificates).',
  blocked:
    'Notifications are blocked for this site. Re-enable them in your browser’s site settings, then reload SOHAM.',
  denied: 'Notifications are blocked for this site in your browser settings.',
  default: 'Notifications have not been enabled yet.',
};

let messagingPromise: Promise<Messaging | null> | null = null;

/**
 * Resolve the Messaging instance once, or null when the browser cannot support
 * it. Cached because `isSupported()` and `getMessaging()` both do real work and
 * this is called from several places.
 */
function getMessagingInstance(): Promise<Messaging | null> {
  if (!messagingPromise) {
    messagingPromise = (async () => {
      try {
        if (!(await isSupported())) return null;
        return getMessaging(app);
      } catch {
        return null;
      }
    })();
  }
  return messagingPromise;
}

/**
 * What this browser + this build can do right now.
 *
 * Note the difference between `blocked` and `denied`: Chrome reports `denied`
 * both for a user who chose "Block" and for one who dismissed the prompt twice,
 * so the two are distinguished only by the fact that a dismissal is
 * recoverable and a block is not. Both are told plainly rather than being
 * re-prompted, because the browser will not show the prompt again.
 */
export async function getPushCapability(): Promise<PushCapability> {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  if (!(await getMessagingInstance())) return 'unsupported';
  if (!VAPID_KEY) return 'unconfigured';

  const permission = Notification.permission;
  if (permission === 'granted') return 'granted';
  if (permission === 'denied') return 'blocked';
  return 'default';
}

/**
 * Ask for permission. MUST be called from a click or keypress handler — Safari
 * and Chrome both refuse the prompt otherwise, and Chrome permanently records a
 * refusal as a block.
 */
export async function requestPushPermission(): Promise<NotificationPermission> {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'denied';
  if (Notification.permission !== 'default') return Notification.permission;

  try {
    return await Notification.requestPermission();
  } catch {
    // Safari < 16 used a callback signature that rejects a promise-style call.
    return new Promise<NotificationPermission>(resolve => {
      Notification.requestPermission(resolve);
    });
  }
}

/**
 * Get a token for the signed-in user and hand it to `register`.
 *
 * Returns the token so callers can show it (useful when diagnosing a delivery
 * problem) and so the registration hook can key its effect on it.
 *
 * A token is per browser install, not per user: signing out and in as someone
 * else on a shared machine would otherwise leave the previous account receiving
 * notifications. The caller is responsible for pairing the token with the uid
 * it registered for, and `releasePushToken` for undoing it.
 */
export async function enablePush(
  userId: string,
  register: (token: string, platform: string) => Promise<void>
): Promise<PushOutcome> {
  const capability = await getPushCapability();

  if (capability !== 'granted') {
    return {
      ok: false,
      reason: capability as Exclude<PushCapability, 'granted'>,
      message: PUSH_MESSAGES[capability as Exclude<PushCapability, 'granted'>],
    };
  }

  const messaging = await getMessagingInstance();
  if (!messaging) {
    return {ok: false, reason: 'unsupported', message: PUSH_MESSAGES.unsupported};
  }

  let token: string;
  try {
    token = await getToken(messaging, {vapidKey: VAPID_KEY});
  } catch (error) {
    return {
      ok: false,
      reason: 'failed',
      message: describeTokenError(error),
    };
  }

  try {
    await register(token, detectPlatform());
  } catch {
    // The browser has a perfectly good token but our record of it failed. Keep
    // the token: the next registration attempt can reuse it, and a transient
    // backend failure should not cost the user their permission.
    return {
      ok: false,
      reason: 'failed',
      message:
        'The browser accepted notifications, but SOHAM could not save the subscription. Check your connection and try again.',
    };
  }

  await idbSet(tokenKey(userId), token);
  return {ok: true, token};
}

/**
 * Turn off push for this browser: remove the server-side record via
 * `unregister`, delete the FCM token, and forget it locally.
 *
 * Order matters. `deleteToken` first would invalidate the token before the
 * server learns which one to drop, leaving a row that FCM can no longer deliver
 * to — harmless, but it accumulates. So the server is told first.
 */
export async function disablePush(
  userId: string,
  unregister: (token: string) => Promise<void>
): Promise<void> {
  const known = await idbGet<string>(tokenKey(userId));

  if (known) {
    try {
      await unregister(known);
    } catch {
      // Still delete the token below: a stale server row is better than a
      // browser that keeps receiving notifications the user asked to stop.
    }
  }

  const messaging = await getMessagingInstance();
  if (messaging) {
    try {
      await deleteToken(messaging);
    } catch {
      /* token already gone, or blocked — nothing left to revoke */
    }
  }

  await idbRemove(tokenKey(userId));
}

/** The token this user last registered on this browser, if any. */
export function getStoredPushToken(userId: string): Promise<string | undefined> {
  return idbGet<string>(tokenKey(userId));
}

/**
 * Foreground messages. Returns an unsubscribe function.
 *
 * When a tab is visible the browser shows no notification — the service worker
 * hands the push to this handler instead — so anything the user should see has
 * to be rendered by the app. That is what NotificationListener does.
 */
export function onForegroundMessage(handler: (payload: MessagePayload) => void): () => void {
  let unsubscribe: (() => void) | null = null;
  let cancelled = false;

  void (async () => {
    const messaging = await getMessagingInstance();
    if (!messaging || cancelled) return;
    unsubscribe = onMessage(messaging, handler);
  })();

  return () => {
    cancelled = true;
    unsubscribe?.();
  };
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function detectPlatform(): string {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua)) return 'ios';
  if (window.matchMedia('(display-mode: standalone)').matches) return 'pwa';
  return 'web';
}

/**
 * Firebase's token errors are named, not phrased. Translate the ones a real
 * user hits into something actionable and keep the rest as a pointer to the
 * console rather than pasting a code into the UI.
 */
function describeTokenError(error: unknown): string {
  const code =
    typeof error === 'object' && error && 'code' in error
      ? String((error as {code: unknown}).code)
      : '';
  const detail =
    typeof error === 'object' && error && 'message' in error
      ? String((error as {message: unknown}).message)
      : '';

  if (code.includes('failed-service-worker-registration')) {
    return 'SOHAM could not install its notification worker. Reload the page and try again — if it keeps failing, clear this site’s data.';
  }
  if (code.includes('token-subscribe-failed') || /push service|registration failed/i.test(detail)) {
    return 'The browser’s push service refused the subscription. This usually means notifications are blocked by an extension or by the operating system.';
  }
  if (code.includes('invalid-vapid-key') || /vapid/i.test(detail)) {
    return 'The notification key configured for this deployment is not valid. It must be the public Web Push certificate from the Firebase console.';
  }
  if (code.includes('sw-registration-failed')) {
    return 'SOHAM could not register its notification worker. A hard reload usually fixes this.';
  }
  return `Notifications could not be enabled${code ? ` (${code})` : ''}. The browser console has the details.`;
}
