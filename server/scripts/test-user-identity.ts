/**
 * Identity, proved at the level that matters: does a request by X reach X, and
 * can it ever reach Y?
 *
 * ── Why this suite exists ──────────────────────────────────────────────────
 *
 * `test-user-isolation` replaces the verifier with a fake that returns whatever
 * token string it was handed. That proves the *routing* respects a uid, but it
 * cannot prove the uid was ever real — which is exactly how the December 2026
 * outage hid: every token was refused, so every answer was anonymous, and no
 * test failed.
 *
 * This suite signs real RS256 JWTs against a real RSA key pair, publishes the
 * public half as a JWK set on the URL the verifier fetches, and then drives the
 * real `verifyUserToken` and the real middleware:
 *
 *   1. X's token verifies, and names X.
 *   2. Y's token names Y — never X, whatever the request body claims.
 *   3. A token signed with a different key is refused (`BAD_SIGNATURE`).
 *   4. Editing the payload under a valid signature is refused (same code).
 *   5. A token for another project is refused with `PROJECT_MISMATCH`, which is
 *      the code that would have named the outage in one line.
 *   6. Expired, not-yet-valid, and unknown-key tokens are each refused with
 *      their own code.
 *   7. A misconfigured server refuses with `PROVIDER_MISCONFIGURED`, and says
 *      why — rather than reporting "invalid token" and blaming the browser.
 *   8. Over HTTP: `/memory/profile/:userId` for someone else is 403; for
 *      yourself is 200; with no token is 401; a stateless route degrades to
 *      anonymous but labels itself.
 *   9. `GET /api/whoami` answers "is this browser verified?" in one request.
 *
 * Run: npm run test:identity
 */

import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'http';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

const envKeys = ['FIREBASE_PROJECT_ID', 'USER_AUTH_PROVIDER', 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'] as const;
const savedEnv = new Map(envKeys.map(key => [key, process.env[key]]));
const originalFetch = globalThis.fetch;

const PROJECT = 'soham-identity-test';
const OTHER_PROJECT = 'some-other-project';
const NOW = Math.floor(Date.now() / 1000);

interface KeyPair {
  privateKey: KeyObject;
  jwk: Record<string, unknown>;
  kid: string;
}

function makeKeyPair(kid: string): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
  return { privateKey, jwk: { ...jwk, kid, alg: 'RS256', use: 'sig' }, kid };
}

const signingKey = makeKeyPair('key-under-test');
const foreignKey = makeKeyPair('key-from-elsewhere');

const base64url = (value: string | Buffer): string => Buffer.from(value).toString('base64url');

/** Build a signed JWT. `overrides` lets a case break exactly one claim. */
function mint(
  key: KeyPair,
  overrides: Record<string, unknown> = {},
  headerOverrides: Record<string, unknown> = {},
): string {
  const header = { alg: 'RS256', typ: 'JWT', kid: key.kid, ...headerOverrides };
  const claims = {
    aud: PROJECT,
    iss: `https://securetoken.google.com/${PROJECT}`,
    sub: 'user-x',
    iat: NOW,
    auth_time: NOW,
    exp: NOW + 3600,
    user_id: 'user-x',
    ...overrides,
  };
  const body = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  return `${body}.${sign('RSA-SHA256', Buffer.from(body), key.privateKey).toString('base64url')}`;
}

async function main(): Promise<void> {
  process.env.FIREBASE_PROJECT_ID = PROJECT;
  process.env.USER_AUTH_PROVIDER = 'firebase';
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  /*
   * Stand in for Google's key endpoint. Only the *transport* is faked: the
   * signature, the claim checks and the uid extraction below are the real code
   * paths (`verifyUserToken`).
   */
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    const target = String(url);
    if (target.includes('securetoken@system.gserviceaccount.com')) {
      return Response.json({ keys: [signingKey.jwk] });
    }
    throw new Error(`Unexpected fetch in identity test: ${target}`);
  }) as typeof fetch;

  const { verifyUserToken, describeIdentityConfig, __resetIdentityCacheForTests } = await import('../middleware/user-identity');
  __resetIdentityCacheForTests();

  const codeOf = async (run: () => Promise<unknown>): Promise<string> => {
    try {
      await run();
      return 'OK';
    } catch (error) {
      const code = (error as { code?: string }).code;
      return code ?? (error as Error).name;
    }
  };

  /* ── 1. A real token names the real uid ─────────────────────────────────── */

  assert.equal(await verifyUserToken(mint(signingKey, { sub: 'user-x', user_id: 'user-x' })), 'user-x');
  assert.equal(await verifyUserToken(mint(signingKey, { sub: 'user-y', user_id: 'user-y' })), 'user-y');
  console.log('✓ a signed token resolves to its own uid');

  /* ── 2. Every way a token can be wrong has its own code ─────────────────── */

  // Signed by a key this project does not publish.
  assert.equal(
    await codeOf(() => verifyUserToken(mint(foreignKey))),
    'UNKNOWN_KEY',
    'a token from another project names an unknown key, not a mystery failure',
  );

  // Valid signature, payload edited underneath it.
  const [head, , tail] = mint(signingKey, { sub: 'user-x' }).split('.');
  const forgedPayload = base64url(JSON.stringify({
    aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`,
    sub: 'user-y', iat: NOW, auth_time: NOW, exp: NOW + 3600,
  }));
  assert.equal(await codeOf(() => verifyUserToken(`${head}.${forgedPayload}.${tail}`)), 'BAD_SIGNATURE');

  // A signature this project can check, but for a different project.
  assert.equal(await codeOf(() => verifyUserToken(mint(signingKey, { aud: OTHER_PROJECT }))), 'PROJECT_MISMATCH');
  assert.equal(
    await codeOf(() => verifyUserToken(mint(signingKey, { iss: `https://securetoken.google.com/${OTHER_PROJECT}` }))),
    'ISSUER_MISMATCH',
  );

  assert.equal(await codeOf(() => verifyUserToken(mint(signingKey, { exp: NOW - 10 }))), 'TOKEN_EXPIRED');
  assert.equal(await codeOf(() => verifyUserToken(mint(signingKey, { iat: NOW + 600, auth_time: NOW + 600 }))), 'TOKEN_NOT_YET_VALID');

  assert.equal(await codeOf(() => verifyUserToken('not-a-jwt')), 'MALFORMED_TOKEN');
  // A signature that is not there at all is still a signature failure.
  assert.equal(await codeOf(() => verifyUserToken(`${head}.${base64url('{}')}.`)), 'BAD_SIGNATURE');
  console.log('✓ malformed, forged, expired, future, foreign and cross-project tokens each have a distinct code');

  /* ── 3. A misconfigured server blames itself, not the browser ───────────── */

  {
    // The December 2026 shape: Firebase keys present (the UI has accounts), the
    // verifier pointed at Supabase.
    process.env.USER_AUTH_PROVIDER = 'supabase';
    const description = describeIdentityConfig();
    assert.equal(description.mismatch, true, 'a Firebase project with a Supabase verifier is a mismatch');
    assert.match(description.problem ?? '', /verifies tokens with Supabase/);
    assert.match(description.hint ?? '', /USER_AUTH_PROVIDER=firebase/);
    assert.equal(
      await codeOf(() => verifyUserToken(mint(signingKey))),
      'PROVIDER_MISCONFIGURED',
      'the server says its own configuration is wrong',
    );

    // And the honest-absence case: nothing configured at all.
    delete process.env.FIREBASE_PROJECT_ID;
    process.env.USER_AUTH_PROVIDER = 'firebase';
    const unset = describeIdentityConfig();
    assert.equal(unset.ready, false);
    assert.match(unset.problem ?? '', /FIREBASE_PROJECT_ID is not set/);
    assert.equal(await codeOf(() => verifyUserToken(mint(signingKey))), 'PROVIDER_MISCONFIGURED');

    process.env.FIREBASE_PROJECT_ID = PROJECT;
    process.env.USER_AUTH_PROVIDER = 'firebase';
    __resetIdentityCacheForTests();
  }
  console.log('✓ a misconfigured verifier reports the configuration, not the token');

  /* ── 3b. The wrong provider names itself ────────────────────────────────── */

  {
    /*
     * The Render log of 2026-12-21, as a test: `FIREBASE_PROJECT_ID` was never
     * set on the backend, so `resolveProvider()` fell back to Supabase and every
     * request logged
     *
     *   KEY_SET_UNAVAILABLE — Identity provider fetch failed: fetch failed
     *
     * while the browser was signing in with Firebase. The token's own (unverified)
     * issuer says which authority minted it, so the failure can name the fix
     * instead of blaming the network.
     */
    delete process.env.FIREBASE_PROJECT_ID;
    process.env.USER_AUTH_PROVIDER = 'supabase';
    process.env.SUPABASE_URL = 'https://abcdefghijklmnop.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    __resetIdentityCacheForTests();

    let fetches = 0;
    const countingFetch = globalThis.fetch;
    globalThis.fetch = (async (url: RequestInfo | URL) => {
      fetches += 1;
      return countingFetch(url);
    }) as typeof fetch;

    try {
      const firebaseToken = mint(signingKey);
      const code = await codeOf(() => verifyUserToken(firebaseToken));
      assert.equal(code, 'PROVIDER_MISMATCH', 'a Firebase token at a Supabase verifier is a provider mismatch');
      assert.equal(fetches, 0, 'no request is made to an authority that cannot possibly accept the token');

      const message = await verifyUserToken(firebaseToken).then(() => '', (error: Error) => error.message);
      assert.match(message, new RegExp(PROJECT), 'the message names the Firebase project to configure');
      assert.match(message, /USER_AUTH_PROVIDER=firebase/, 'and the variable to change');
      assert.match(message, /FIREBASE_PROJECT_ID=/, 'and the other variable');
    } finally {
      globalThis.fetch = countingFetch;
    }

    // The reverse: a Supabase token at a Firebase verifier.
    process.env.FIREBASE_PROJECT_ID = PROJECT;
    process.env.USER_AUTH_PROVIDER = 'firebase';
    __resetIdentityCacheForTests();
    const supabaseToken = mint(signingKey, {
      iss: 'https://abcdefghijklmnop.supabase.co/auth/v1',
      aud: 'authenticated',
    });
    assert.equal(
      await codeOf(() => verifyUserToken(supabaseToken)),
      'PROVIDER_MISMATCH',
      'a Supabase token at a Firebase verifier is a provider mismatch, not a bad audience',
    );

    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    __resetIdentityCacheForTests();
  }
  console.log('✓ the wrong provider is named as such, without a doomed fetch');

  /* ── 4. Over HTTP: X reaches X, and only X ──────────────────────────────── */

  {
    const app = express();
    app.use(express.json());

    const { userIdentityMiddleware, requireOwnedUser } = await import('../middleware/user-identity');
    const { whoamiHandler } = await import('../routes/whoami');

    app.use('/api', userIdentityMiddleware((token: string) => verifyUserToken(token)));
    app.get('/api/whoami', whoamiHandler);
    app.get('/api/memory/profile/:userId', (req, res) => {
      const uid = requireOwnedUser(req, res);
      if (!uid) return;
      res.json({ uid, content: `profile of ${uid}` });
    });
    app.post('/api/chat/stream', (req, res) => {
      res.json({ uid: req.verifiedUserId ?? null, degraded: req.identityDegraded ?? null, code: req.identityCode ?? null });
    });

    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    // The suite's own HTTP client: `globalThis.fetch` is standing in for
    // Google's key endpoint, so the real one is kept aside for this.
    const call = (path: string, token?: string, body?: unknown, method = 'GET') =>
      originalFetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'X-User-Token': token } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

    try {
      const tokenX = mint(signingKey, { sub: 'user-x', user_id: 'user-x' });
      const tokenY = mint(signingKey, { sub: 'user-y', user_id: 'user-y' });

      // X asking for X's own data.
      const own = await call('/api/memory/profile/user-x', tokenX);
      assert.equal(own.status, 200, 'a user may read their own record');
      assert.equal((await own.json() as any).uid, 'user-x');

      // X asking for Y's data, with X's real token.
      const other = await call('/api/memory/profile/user-y', tokenX);
      assert.equal(other.status, 403, "one user's token cannot open another's record");
      assert.equal((await other.json() as any).error, 'USER_ID_MISMATCH');

      // Y's token with a body that claims to be X.
      const claimed = await call('/api/chat/stream', tokenY, { userId: 'user-x', message: 'hi' }, 'POST');
      assert.equal(claimed.status, 403, 'a claim that contradicts the token is refused, not silently honoured');
      assert.equal((await claimed.json() as any).error, 'USER_ID_MISMATCH');

      // X's token, no claim: the answer is attributed to X.
      const stateless = await call('/api/chat/stream', tokenX, { message: 'hi' }, 'POST');
      assert.equal(stateless.status, 200);
      const statelessBody = await stateless.json() as any;
      assert.equal(statelessBody.uid, 'user-x', 'the verified uid is the only identity the route sees');
      assert.equal(statelessBody.degraded, null);

      // No token at all: private data is closed, chat stays open and says so.
      assert.equal((await call('/api/memory/profile/user-x')).status, 401);
      const anonymous = await call('/api/chat/stream', undefined, { message: 'hi' }, 'POST');
      assert.equal(anonymous.status, 200, 'anonymous chat still works');
      assert.equal((await anonymous.json() as any).uid, null, 'and carries no identity');

      // A token this server cannot verify: anonymous, labelled, with the reason.
      const foreign = await call('/api/chat/stream', mint(signingKey, { aud: OTHER_PROJECT }), { message: 'hi' }, 'POST');
      assert.equal(foreign.status, 200, 'an unverifiable sign-in must not take chat down');
      const foreignBody = await foreign.json() as any;
      assert.equal(foreignBody.uid, null);
      assert.equal(foreignBody.degraded, 'invalid');
      assert.equal(foreignBody.code, 'PROJECT_MISMATCH', 'the transcript records why');

      /* ── 5. /api/whoami answers in one request ─────────────────────────── */

      const whoX = await call('/api/whoami', tokenX);
      assert.equal(whoX.status, 200);
      const whoXBody = await whoX.json() as any;
      assert.equal(whoXBody.verified, true);
      assert.equal(whoXBody.uid, 'user-x');
      assert.equal(whoXBody.provider, 'firebase');
      assert.equal(whoXBody.project, PROJECT);
      assert.equal(whoXBody.config.ready, true);

      const whoBad = await call('/api/whoami', mint(signingKey, { exp: NOW - 10 }));
      const whoBadBody = await whoBad.json() as any;
      assert.equal(whoBad.status, 200, 'a presented token is answered, not thrown');
      assert.equal(whoBadBody.verified, false);
      assert.equal(whoBadBody.code, 'TOKEN_EXPIRED');
      assert.equal(whoBadBody.reason, 'invalid');

      const whoNone = await call('/api/whoami');
      assert.equal(whoNone.status, 401, 'no token means no identity, and the endpoint says which');
      assert.equal((await whoNone.json() as any).code, 'NO_TOKEN');
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }
  console.log('✓ over HTTP: X reaches X, a claim of Y is refused, and whoami names the reason');

  console.log('Identity checks passed: real signatures, real codes, one uid per request');
}

main()
  .catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
