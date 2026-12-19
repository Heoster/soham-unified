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

## Tests

`src/lib/firebase-auth-availability.test.ts` pins it: importing the module with no
Firebase env never throws, the app is still constructible, `getFirebaseAuth()`
returns a handle or null, the handle is memoised, and a configured build really
does use the configured key.
