# Firebase environment, both halves

One rule decides whether sign-in works end to end:

> `FIREBASE_PROJECT_ID` (backend, Render) **must be the same string** as
> `NEXT_PUBLIC_FIREBASE_PROJECT_ID` (frontend, Vercel).

Everything else here is plumbing around that one equality. When the two
disagree, the browser signs in happily, the backend refuses every token, chat
keeps working as an anonymous visitor, and nothing looks broken — which is why
`/api/whoami`, the boot log and the health probe all name the project.

---

## 1. Browser half — Vercel → Settings → Environment Variables

Copy as-is (replace nothing; these are this project's values):

```
NEXT_PUBLIC_FIREBASE_API_KEY=AIzaSyD1SBGxcHy_UM7NktX1eUTkBExVhZLlCJM
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=codeex-ai-v3.firebaseapp.com
NEXT_PUBLIC_FIREBASE_PROJECT_ID=codeex-ai-v3
NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=codeex-ai-v3.firebasestorage.app
NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=180880740597
NEXT_PUBLIC_FIREBASE_APP_ID=1:180880740597:web:173b246eb8b8e773b7f5bc
NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID=G-SW0F3R68ZH
```

Optional, only for web push (Settings → Alerts):

```
NEXT_PUBLIC_FIREBASE_VAPID_KEY=<Web Push certificate public key>
```

About `apiKey`: it is **not** a secret. Every visitor downloads it inside the
JavaScript bundle — that is what it is for. What actually protects the project
is Firebase **Authorized domains** (Authentication → Settings → Authorized
domains: add `soham-ai.vercel.app` and `localhost`) plus, if you want more, API
key restrictions and App Check in Google Cloud.

## 2. Backend half — Render → Environment

The complete list:

```
USER_AUTH_PROVIDER=firebase
FIREBASE_PROJECT_ID=codeex-ai-v3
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

### If you still want the whole set on the backend

Harmless, and useful if you would rather keep both halves in one dashboard — but
the backend does not read any of these, and none of them can verify a token:

```
USER_AUTH_PROVIDER=firebase
FIREBASE_PROJECT_ID=codeex-ai-v3

# Browser-only values, kept here for convenience. Inert on the server.
FIREBASE_API_KEY=AIzaSyD1SBGxcHy_UM7NktX1eUTkBExVhZLlCJM
FIREBASE_AUTH_DOMAIN=codeex-ai-v3.firebaseapp.com
FIREBASE_STORAGE_BUCKET=codeex-ai-v3.firebasestorage.app
FIREBASE_MESSAGING_SENDER_ID=180880740597
FIREBASE_APP_ID=1:180880740597:web:173b246eb8b8e773b7f5bc
FIREBASE_MEASUREMENT_ID=G-SW0F3R68ZH
```

If a future feature ever needs the Admin SDK, its credential is a **real
secret** (unlike the apiKey): add it in the Render dashboard as a single-line
`FIREBASE_SERVICE_ACCOUNT_JSON`, never in the repo and never in a chat message.

## 3. Verify it took effect

1. **Render log at boot** — env changes need a restart/redeploy:

   ```json
   {"level":"info","message":"Identity verification ready","provider":"firebase","project":"codeex-ai-v3"}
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

   Expect `{"verified": true, "provider": "firebase", "project": "codeex-ai-v3"}`.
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
