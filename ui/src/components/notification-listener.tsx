'use client';

/**
 * NotificationListener — shows a push that arrived in this tab.
 * ─────────────────────────────────────────────────────────────────────────────
 * A web push reaches the page by exactly one of two routes, and until now SOHAM
 * only ever handled the first:
 *
 *   1. Tab visible  → the service worker hands the payload to onMessage().
 *   2. Tab hidden   → the worker shows an OS notification. Nothing reaches the
 *                     page, so a message that arrives while the user is in
 *                     another tab, or during the second before they switch back,
 *                     is invisible inside SOHAM.
 *
 * The worker therefore also posts every push to /api/push/relay, which fans it
 * out over an EventSource. This component listens to both routes and de-dupes
 * them: whichever carries the same title+body inside a short window is shown
 * once. If both arrive, the foreground copy wins because it is rendered from a
 * richer payload.
 *
 * Mounted once, in the root layout, inside AuthProvider so it can tell whether
 * there is a signed-in user to notify. It renders nothing.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import {useEffect, useRef} from 'react';
import {toast} from 'sonner';
import {useAuth} from '@/hooks/use-auth';
import {onForegroundMessage, getPushCapability} from '@/lib/firebase-messaging';

interface PushNotice {
  title: string;
  body: string;
  link?: string;
}

/** How long a payload stays "already shown" for de-duplication. */
const DEDUPE_WINDOW_MS = 2000;

/**
 * A push can arrive while the app is open in several tabs. Loud toasts in every
 * one of them would be worse than the OS notification they replace.
 */
function isThisTabForeground(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus();
}

export function NotificationListener() {
  const {user, loading} = useAuth();
  const seenRef = useRef(new Map<string, number>());

  useEffect(() => {
    if (loading || !user) return;

    const show = (notice: PushNotice) => {
      if (!notice.title && !notice.body) return;

      const key = `${notice.title}\u0000${notice.body}`;
      const now = Date.now();
      const seen = seenRef.current;

      // Forget entries past the window so the map cannot grow for a long session.
      for (const [k, at] of seen) {
        if (now - at > DEDUPE_WINDOW_MS) seen.delete(k);
      }

      // The relayed copy is the fallback: it exists precisely for the case where
      // the foreground copy never came. Either way, show it once.
      if (seen.has(key)) return;
      seen.set(key, now);

      toast(notice.title || 'SOHAM', {
        description: notice.body || undefined,
        // Only interactive when the sender supplied a destination.
        ...(notice.link
          ? {
              action: {
                label: 'Open',
                onClick: () => {
                  window.location.assign(notice.link as string);
                },
              },
            }
          : {}),
        duration: 8000,
      });
    };

    // ── 1. Foreground: the SDK's own path ──────────────────────────────────
    let unsubscribeMessage: (() => void) | null = null;
    let cancelled = false;

    void getPushCapability().then(capability => {
      if (cancelled || capability !== 'granted') return;
      unsubscribeMessage = onForegroundMessage(payload => {
        show(
          {
            title: payload.notification?.title ?? '',
            body: payload.notification?.body ?? '',
            link: payload.fcmOptions?.link ?? undefined,
          }
        );
      });
    });

    // ── 2. Background, relayed back by the worker ──────────────────────────
    // Opened only for a signed-in user with permission granted; an EventSource
    // holds a connection open and there is no reason to for an anonymous visit.
    let source: EventSource | null = null;

    void getPushCapability().then(capability => {
      if (cancelled || capability !== 'granted') return;

      try {
        source = new EventSource('/api/push/relay');

        source.addEventListener('push', event => {
          try {
            const notice = JSON.parse((event as MessageEvent<string>).data) as PushNotice;
            if (isThisTabForeground()) show(notice);
          } catch {
            /* malformed frame — ignore rather than surface a raw parse error */
          }
        });

        // EventSource reconnects on its own after an error. Nothing to do, and
        // deliberately no console noise: a serverless deployment will drop this
        // stream routinely and that is not a user-visible problem.
        source.addEventListener('error', () => {});
      } catch {
        /* EventSource unsupported — the OS notification still works */
      }
    });

    return () => {
      cancelled = true;
      unsubscribeMessage?.();
      source?.close();
    };
  }, [user, loading]);

  return null;
}

export default NotificationListener;
