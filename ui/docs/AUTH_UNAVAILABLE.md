# When the deployment has no Firebase configuration

`auth/invalid-api-key` used to be a **whole-site crash**. `getAuth()` validates the
API key and throws; it was being called in a component body (`chat-layout`) and
inside `AuthProvider`'s effect, so a missing environment variable replaced every
page with:

> Something went wrong — We encountered an unexpected error.

with the stack pointing at `AuthProvider`. Nothing was wrong with the visitor's
data, the network, or the build: one variable was unset.

## The contract now

| entry point | behaviour |
|---|---|
| `firebaseConfigured` | `false` when any of `apiKey`, `authDomain`, `projectId`, `appId` is missing or a placeholder |
| `app` | always a real `FirebaseApp`; an unconfigured build gets a syntactically valid placeholder config so the SDK cannot reject it |
| `getFirebaseAuth()` | returns `Auth`, or `null` — **never throws**, memoised so a failure is attempted once |
| `useAuth()` | `user: null`, `loading: false`, `authAvailable: false`; subscribes only when an instance exists, and treats an error callback as "signed out" |
| `/login` | renders an honest "Accounts aren't configured" card with a link into anonymous chat, instead of a form whose every action throws |
| `/account` | renders "Accounts unavailable" if it is ever reached without an instance |
| `FirebaseAuthService` | resolves the instance per call and answers with a sentence (`success: false, message: …`) instead of throwing at construction |

A missing key means **this build has no accounts**, which is a state the app
already supports: anonymous chat, device-scoped memory, and every read-only page.
No visitor sees a crash page because of an operator's environment variable.

## When the *backend* cannot verify a token

A different failure, same symptoms from the outside: the browser has a signed-in
user, the request carries `X-User-Token`, and `server/middleware/user-identity.ts`
still cannot confirm it. Chat keeps working (that is the rule — see
`DEVICE_MEMORY.md` §5.1), but every answer is written anonymously, so the account's
stored memory and history are missing.

`degradedLayers: ['identity']` on the reply, plus `identityIssue`, says this
happened; the server logs one line naming the reason:

```
Identity not verified — serving the request anonymously { path: '/api/chat/stream', reason: … }
```

The fastest way to see it: send the browser's own token to **`GET /api/whoami`**
(it returns only that caller's uid, the public project id, and the reason). The
same `code` is written to each reply as `identityCode` and to `GET /api/health`
as an `identity` block.

What to check, in order:

1. **`USER_AUTH_PROVIDER` / `FIREBASE_PROJECT_ID`.** The verifier is chosen as
   `USER_AUTH_PROVIDER || (FIREBASE_PROJECT_ID ? 'firebase' : 'supabase')`, and the
   browser sends a **Firebase** ID token. A backend with no `FIREBASE_PROJECT_ID`
   falls through to Supabase and hands that Firebase JWT to `/auth/v1/user`, which
   answers 401 every time — a permanent, 100 % degradation that looks exactly like
   the transcripts from December 2026 (`reason: 'Invalid identity'`).
2. **Project mismatch.** `iss` and `aud` must both name `FIREBASE_PROJECT_ID`
   (`reason: 'Invalid claims'`).
3. **Clock.** Claims allow 60 s of `iat`/`auth_time` drift. The client warns in the
   console when its own clock is more than 30 s from the server's
   (`lib/soham-time.ts`), and records the offset on each reply as `clockSync`.
4. **Key set reachability.** `IdentityUnavailableError` means Google's JWK endpoint
   could not be read; cached keys are reused for up to 24 h, so a brief outage is
   usually invisible.

A client-side self-heal runs alongside this: after a degraded turn the panel asks
Firebase for a fresh token once (throttled to five minutes), which fixes the stale
token case without pretending the outage did not happen.

## Tests

`src/lib/firebase-auth-availability.test.ts` pins it: importing the module with no
Firebase env never throws, the app is still constructible, `getFirebaseAuth()`
returns a handle or null, the handle is memoised, and a configured build really
does use the configured key.
