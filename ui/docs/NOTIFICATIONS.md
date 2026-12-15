# Notifications (Firebase Cloud Messaging)

Web push for SOHAM, built on Firebase Cloud Messaging (FCM). This covers what is
in the repository and what has to be switched on outside it.

## What a user sees

Settings → **Alerts** holds one switch, per device:

- **Off** → the switch asks the browser for permission, gets an FCM token, and
  registers it against the signed-in user.
- **On** → the switch unregisters the token server-side and deletes it locally.

Once on, a long task that finishes while the tab is in the background produces an
OS notification. A message that arrives while the tab is visible produces an
in-app toast instead, from the same payload.

The switch is disabled in three states, each with its own sentence rather than a
generic failure:

| State | Why the switch cannot be flipped | What the tab says |
| --- | --- | --- |
| `unsupported` | No Push API — WebView, or Safari on iOS before 16.4 | Install to the Home Screen first |
| `unconfigured` | Build has no `NEXT_PUBLIC_FIREBASE_VAPID_KEY` | Points at the Firebase console |
| `blocked` | The browser refused, and will not prompt again | Where to re-allow it |

## Setup

1. **VAPID key.** Firebase console → Project settings → Cloud Messaging → *Web
   Push certificates* → generate a key pair → copy the **public** key into
   `NEXT_PUBLIC_FIREBASE_VAPID_KEY`. This is a build-time variable: a deployment
   that adds it later must be rebuilt, not just restarted.
2. **Backend endpoints.** Two routes have to exist on the Express server, because
   the browser posts through `/api/server-proxy/…`:

   ```
   POST /api/push/register     { userId, token, platform }  → { success }
   POST /api/push/unregister   { userId, token }            → { success }
   ```

   `register` must be idempotent on `(userId, token)` — the app re-registers
   freely, and a duplicate row means the same notification twice.
3. **HTTPS.** Push requires a secure origin. `localhost` is exempt.

Nothing else: the service worker renders itself at build time, and the manifest,
icons and PWA registration already exist.

## How it fits together

```
src/app/firebase-messaging-sw.js/route.ts   background worker, generated per build
src/lib/firebase-messaging.ts               capability check, token, foreground hook
src/components/notification-listener.tsx    in-app toast for foreground + relayed
src/app/api/push/relay/route.ts             worker → open tab bridge
src/components/settings-dialog.tsx          the Alerts tab
```

### Why the worker is a route, not a file in `public/`

`public/` cannot read environment variables at build time, and the worker must
call `initializeApp()` with the same project config as the app. Rendering it from
a route keeps a single source of truth for `NEXT_PUBLIC_FIREBASE_*`.

The route folder is literally named `firebase-messaging-sw.js` (dots included),
which makes Next.js serve it at that exact path — the path the messaging SDK
registers by default. A different name means `getToken()` fails with
`failed-service-worker-registration`.

### Two service workers, two scopes

| Worker | Path | Scope |
| --- | --- | --- |
| PWA (next-pwa) | `/sw.js` | `/` |
| FCM | `/firebase-messaging-sw.js` | `/firebase-cloud-messaging-push-scope` |

The messaging SDK chooses the narrower scope deliberately. Two workers on the
same scope would evict each other, so do not force the FCM worker onto `/`.
`Service-Worker-Allowed: /` is sent anyway because FCM sends push payloads for
navigations that can sit outside `/firebase-cloud-messaging-push-scope/`.

Both paths are excluded from `src/middleware.ts`. They are fetched by the
browser's worker machinery rather than by a page: rate limiting them per IP
would let a shared connection 429 the worker and leave a device with no push,
and a worker inherits CSP, which would block the gstatic `importScripts` call.

### Foreground vs background

FCM delivers a push to **exactly one** of two places, decided by the SDK inside
the worker:

- any tab `visible` → the payload goes to the page (`onMessage`), no OS
  notification;
- otherwise → the worker displays an OS notification and the page hears nothing.

So a payload that arrives while the tab is open but *unfocused* lands in the
first branch and would never be shown in-app. The worker therefore also POSTs
every push to `/api/push/relay`, which fans it out over SSE to open tabs. Both
routes are de-duplicated on title+body within a 2-second window.

The relay is best-effort by design. A serverless deployment gives each request
its own instance, so a POST and an SSE connection from the same browser can land
on different instances; the in-app toast then does not appear and the OS
notification still does. Under `next start` it works as intended.

### Why no `onBackgroundMessage`

Adding one does not replace the SDK's default `showNotification` — it adds a
second notification on top of it. The SDK only skips its own display when a
client is visible, and in that case it has already routed the payload to the page
instead. The default behaviour is correct; a handler would only duplicate it.

## Testing by hand

1. Build with the VAPID key set and deploy over HTTPS.
2. Visit Settings → Alerts. Grant permission. Confirm the switch is on and the
   browser's own site settings show notifications allowed.
3. Send a message with the Firebase console composer, or:

   ```bash
   curl -X POST https://fcm.googleapis.com/v1/projects/<project>/messages:send \
     -H "Authorization: Bearer $(gcloud auth print-access-token)" \
     -H 'Content-Type: application/json' \
     -d '{"message":{"token":"<device token>","notification":{"title":"Done","body":"Your analysis is ready"}}}'
   ```

4. Background the tab → OS notification. Focus the tab → in-app toast.
5. Turn the switch off, send again, confirm nothing arrives.

## Known limits

- **iOS** requires the app to be installed to the Home Screen; before that,
  `'Notification' in window` is false and the tab says so.
- **Permission is per browser install, registration is per account.** Two users
  on a shared browser get the same FCM token, but each has their own record
  (`soham:push-token:<uid>` locally, a row keyed by uid+token on the server), so
  the switch reflects *that* user's registration. Signing out does not revoke
  the token — the next account must turn the switch on itself, and disabling it
  there removes only its own row.
- **Tokens rotate.** `getToken()` is idempotent and the app re-registers on each
  enable, but a token that FCM quietly replaces while the app is closed leaves a
  dead row until the user toggles the switch.
- **No analytics.** Delivery metrics to BigQuery are off, so there is no data on
  whether a notification was displayed.
