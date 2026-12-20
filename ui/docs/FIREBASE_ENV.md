# Firebase environment, both halves

One rule decides whether sign-in works end to end:

> `FIREBASE_PROJECT_ID` (backend, Render) **must be the same string** as
> `NEXT_PUBLIC_FIREBASE_PROJECT_ID` (frontend, Vercel).

Everything else here is plumbing around that one equality. When the two
disagree, the browser signs in happily, the backend refuses every token, chat
keeps working as an anonymous visitor, and nothing looks broken — which is why
`/api/whoami`, the boot log and the health probe all name the project.

> **This file carries placeholders, never values.** This repository is public:
> whatever is typed here is indexed within minutes and stays in the git history.
> Real values live in the Vercel and Render dashboards only. `npm test` enforces
> it (`src/lib/no-secrets-in-docs.test.ts`).

---

## 1. Browser half — Vercel → Settings → Environment Variables

Take the values from **Firebase console → Project settings → Your apps → SDK
setup and configuration**, and paste them into the dashboard (not into this
file):

```
NEXT_PUBLIC_FIREBASE_API_KEY=<apiKey>
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=<project>.firebaseapp.com
NEXT_PUBLIC_FIREBASE_PROJECT_ID=<project>
NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=<project>.firebasestorage.app
NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=<sender id>
NEXT_PUBLIC_FIREBASE_APP_ID=<app id>
NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID=G-XXXXXXXXXX
```

Optional, only for web push (Settings → Alerts), from
**Project settings → Cloud Messaging → Web Push certificates**:

```
NEXT_PUBLIC_FIREBASE_VAPID_KEY=<public key>
```

About the `apiKey`: it is not a credential. It ships inside the JavaScript
bundle of every page, by design — a visitor can read it with View Source. That
also means it cannot be "leaked" in the usual sense, but it still does not
belong in a repository, and it is not what protects the project:

- Firebase **Authorized domains** (Authentication → Settings) — add the
  deployment domain and `localhost`;
- Google Cloud → **API key restrictions** — limit the key to the Identity
  Toolkit APIs and to your HTTP referrers;
- **App Check**, if you want attestation on top.

## 2. Backend half — Render → Environment

The complete list:

```
USER_AUTH_PROVIDER=firebase
FIREBASE_PROJECT_ID=<same value as NEXT_PUBLIC_FIREBASE_PROJECT_ID>
```

That is not a simplification. The backend verifies ID tokens itself:

- keys are Google's published ID-token keys —
  `https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com`
  (`server/middleware/user-identity.ts:72`), cached in memory;
- the signature is checked with Node's built-in `crypto.verify`, so there is
  **no SDK and no new dependency**;
- `aud` must equal `FIREBASE_PROJECT_ID`, `iss` must equal
  `https://securetoken.google.com/<project>`, and `exp` / `iat` / `auth_time` /
  `sub` are all checked (`user-identity.ts:368–389`).

So the backend needs **no `firebase` package and no `firebase-admin`**. Those
would be a browser SDK and a service-account credential respectively, and
neither is used to verify a token:

| Value | Where it belongs | Why |
|---|---|---|
| `apiKey` | browser | identifies the project to Identity Toolkit; already in the JS bundle |
| `authDomain`, `storageBucket`, `appId`, `messagingSenderId` | browser | SDK configuration only |
| `measurementId` | browser | Google Analytics |
| service-account JSON (`client_email` / `private_key`) | nowhere, for this app | only needed for Admin-SDK work such as Firestore or token revocation, neither of which the backend does |

If a future feature ever needs the Admin SDK, its credential is a **real
secret**: add it in the Render dashboard as a single-line
`FIREBASE_SERVICE_ACCOUNT_JSON`, never in the repo and never in a chat message.

## 3. Verify it took effect

1. **Render log at boot** — env changes need a restart/redeploy:

   ```json
   {"level":"info","message":"Identity verification ready","provider":"firebase","project":"<project>"}
   ```

   A misconfiguration logs `Identity is misconfigured — signed-in users will be
   served anonymously` instead, with the reason and a hint
   (`server/middleware/user-identity.ts:288`).

2. **Ask the backend directly**, with a real ID token from the browser console
   (`await firebase.auth().currentUser.getIdToken()`):

   ```bash
   curl -s https://soham-backend-dwpp.onrender.com/api/whoami \
     -H "Authorization: Bearer $SOHAM_API_KEY" \
     -H "X-User-Token: $FIREBASE_ID_TOKEN" | jq .
   ```

   Expect `{"verified": true, "provider": "firebase", "project": "<project>"}`.
   `code` names the failure when it is not: `PROJECT_MISMATCH`,
   `ISSUER_MISMATCH`, `UNKNOWN_KEY`, `BAD_SIGNATURE`, `TOKEN_EXPIRED`,
   `KEY_SET_UNAVAILABLE`, `PROVIDER_MISCONFIGURED`.

3. **Health probe**: `GET /api/health` carries an `identity` block
   (`{provider, ready, project, mismatch}`), and the site's own console prints
   `identity via firebase` on the collapsed health line, or warns
   `[SOHAM] the backend cannot verify sign-ins: …` when it is broken.

## 4. Traps this pair has already produced

- **`PROJECT_MISMATCH`** — the two project ids differ, or the backend still has
  an old value from a previous project. Most common by far.
- **`UNKNOWN_KEY`** — the token was minted by another project, so its signing
  key is not in this project's published set. Same root cause, different symptom;
  the code was added precisely to stop this being read as "invalid signature".
- **`KEY_SET_UNAVAILABLE`** — the backend could not reach Google's key endpoint
  (cold start, blocked egress). Chat still answers, anonymously, and says so.
- **Sign-in popup closed / `auth/unauthorized-domain`** — the deployment's
  domain is missing from Firebase → Authentication → Settings → Authorized
  domains. Fix in the console, not in an env var.

## 5. If a value ever does reach the repository

Removing it from the last commit is not enough — it stays in the history and in
any pull-request diff that showed it. Treat the value as public and act on it:

1. Restrict or delete it at the source (for a Firebase browser key: Google
   Cloud → APIs & Services → Credentials → your key → HTTP referrers, API
   restrictions; deleting it and issuing a replacement invalidates the old one
   immediately);
2. Put the replacement in the dashboard, redeploy, confirm sign-in;
3. Only then clean the file. Cleaning first just hides the evidence.
